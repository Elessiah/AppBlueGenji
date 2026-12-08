import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";

jest.mock("next/headers", () => ({ cookies: jest.fn() }));

import { cookies } from "next/headers";
import { consumeOAuthState, saveOAuthState } from "@/lib/server/oauth-state";
import { TERMS_VERSION } from "@/lib/shared/terms-of-use";
import { fakeCookieStore } from "../../helpers/cookie-store";

/**
 * **Le cookie qui traverse un aller-retour OAuth.**
 *
 * Il n'est **pas signé** — c'est assumé —, si bien que rien de ce qu'il porte ne
 * fait foi : le `state` ne vaut que par son égalité avec celui de l'URL, la
 * destination est refiltrée à la sortie, et l'`intent` est le seul champ qui n'a
 * nulle part ailleurs où être lu. D'où la seule chose que ce module doit
 * garantir : **ce qu'on en tire est du type attendu, ou rien**.
 *
 * Et la seconde : il se consomme, toujours. Un état qui ne sert pas est un état
 * qui a échoué, et le laisser en place le rendrait rejouable dix minutes durant.
 */

const originalEnv = { ...process.env };

type CookieStore = {
  get: jest.Mock;
  set: jest.Mock;
};

function fakeCookies(stored?: string): CookieStore {
  const store: CookieStore = {
    get: jest.fn(() => (stored === undefined ? undefined : { value: stored })),
    set: jest.fn(),
  };
  jest.mocked(cookies).mockResolvedValue(fakeCookieStore(store));
  return store;
}

const encode = (payload: unknown) => Buffer.from(JSON.stringify(payload)).toString("base64url");

beforeEach(() => {
  process.env = { ...originalEnv };
  jest.clearAllMocks();
});

afterEach(() => {
  process.env = originalEnv;
});

describe("saveOAuthState", () => {
  it("écrit un cookie httpOnly, borné à dix minutes", () => {
    // Dix minutes : le temps de l'écran de consentement, pas une seconde de
    // plus.
    const store = fakeCookies();

    return saveOAuthState({
      provider: "DISCORD",
      state: "abc",
      redirectTo: "/tournois",
      intent: "LINK",
      termsAccepted: false,
      termsAcceptedNow: false,
      localeFromPage: true,
      codeVerifier: null,
    }).then(() => {
      const [name, value, options] = store.set.mock.calls[0] as [
        string,
        string,
        Record<string, unknown>,
      ];
      expect(name).toBe("bg_oauth");
      expect(JSON.parse(Buffer.from(value, "base64url").toString("utf8"))).toEqual({
        provider: "DISCORD",
        state: "abc",
        redirectTo: "/tournois",
        intent: "LINK",
        termsAccepted: false,
        termsAcceptedNow: false,
        localeFromPage: true,
        codeVerifier: null,
      });
      expect(options.httpOnly).toBe(true);
      expect(options.sameSite).toBe("lax");
      expect(options.maxAge).toBe(600);
    });
  });

  it("pose `secure` en production, et pas en développement", async () => {
    (process.env as Record<string, string | undefined>).NODE_ENV = "production";
    let store = fakeCookies();
    await saveOAuthState({ provider: "GOOGLE", state: "a", redirectTo: "/", intent: "LOGIN", termsAccepted: false, termsAcceptedNow: false, localeFromPage: false, codeVerifier: null });
    expect((store.set.mock.calls[0][2] as Record<string, unknown>).secure).toBe(true);

    (process.env as Record<string, string | undefined>).NODE_ENV = "development";
    store = fakeCookies();
    await saveOAuthState({ provider: "GOOGLE", state: "a", redirectTo: "/", intent: "LOGIN", termsAccepted: false, termsAcceptedNow: false, localeFromPage: false, codeVerifier: null });
    expect((store.set.mock.calls[0][2] as Record<string, unknown>).secure).toBe(false);
  });
});

describe("conditions d'utilisation scellées à leur version", () => {
  it("scelle la version en vigueur avec l'acceptation, et la relit au retour", async () => {
    const store = fakeCookies();
    await saveOAuthState({ provider: "GOOGLE", state: "a", redirectTo: "/", intent: "LOGIN", termsAccepted: true, termsAcceptedNow: true, localeFromPage: true, codeVerifier: null });
    const value = store.set.mock.calls[0][1] as string;
    expect(JSON.parse(Buffer.from(value, "base64url").toString("utf8"))).toEqual(expect.objectContaining({ termsVersion: TERMS_VERSION }));
    fakeCookies(value);
    await expect(consumeOAuthState()).resolves.toEqual(expect.objectContaining({ termsAccepted: true, termsAcceptedNow: true }));
  });

  it("n'accepte rien d'un aller parti avant une nouvelle version (mise en ligne pendant l'aller-retour)", async () => {
    for (const termsVersion of [undefined, TERMS_VERSION - 1, String(TERMS_VERSION)]) {
      fakeCookies(encode({ provider: "GOOGLE", state: "a", redirectTo: "/", intent: "LOGIN", termsAccepted: true, termsAcceptedNow: true, termsVersion }));
      await expect(consumeOAuthState()).resolves.toEqual(expect.objectContaining({ termsAccepted: false, termsAcceptedNow: false }));
    }
  });
});

describe("consumeOAuthState", () => {
  it("rend l'état et l'efface dans le même geste", async () => {
    const store = fakeCookies(
      encode({ provider: "BLIZZARD", state: "abc", redirectTo: "/tournois", intent: "LOGIN" }),
    );

    await expect(consumeOAuthState()).resolves.toEqual({
      provider: "BLIZZARD",
      state: "abc",
      redirectTo: "/tournois",
      intent: "LOGIN",
      termsAccepted: false,
      termsAcceptedNow: false,
      localeFromPage: false,
      codeVerifier: null,
    });
    expect(store.set).toHaveBeenCalledWith(
      "bg_oauth",
      "",
      expect.objectContaining({ maxAge: 0 }),
    );
  });

  it("efface le cookie même quand il est inexploitable", async () => {
    const store = fakeCookies("pas-du-base64-json");

    await expect(consumeOAuthState()).resolves.toBeNull();
    expect(store.set).toHaveBeenCalledWith("bg_oauth", "", expect.objectContaining({ maxAge: 0 }));
  });

  it("rend `null` quand il n'y a pas de cookie", async () => {
    fakeCookies();
    await expect(consumeOAuthState()).resolves.toBeNull();
  });

  it.each([
    ["fournisseur inconnu", { provider: "FACEBOOK", state: "a", redirectTo: "/", intent: "LOGIN" }],
    ["fournisseur absent", { state: "a", redirectTo: "/", intent: "LOGIN" }],
    ["état vide", { provider: "GOOGLE", state: "", redirectTo: "/", intent: "LOGIN" }],
    ["état non textuel", { provider: "GOOGLE", state: 42, redirectTo: "/", intent: "LOGIN" }],
    ["destination absente", { provider: "GOOGLE", state: "a", intent: "LOGIN" }],
  ])("refuse un contenu trafiqué : %s", async (_label, payload) => {
    fakeCookies(encode(payload));
    await expect(consumeOAuthState()).resolves.toBeNull();
  });

  it("rend l'acceptation des conditions scellée à l'aller, et seulement un `true` strict", async () => {
    // Scellée dans le cookie comme l'intention : lue dans l'URL du rappel, elle
    // serait choisie par l'appelant — et c'est elle qui autorise la création
    // d'un compte.
    fakeCookies(encode({ provider: "GOOGLE", state: "a", redirectTo: "/", intent: "LOGIN", termsAccepted: true, termsVersion: TERMS_VERSION }));
    await expect(consumeOAuthState()).resolves.toEqual(expect.objectContaining({ termsAccepted: true }));

    fakeCookies(encode({ provider: "GOOGLE", state: "a", redirectTo: "/", intent: "LOGIN", termsAccepted: "1" }));
    await expect(consumeOAuthState()).resolves.toEqual(expect.objectContaining({ termsAccepted: false }));

    // « Acceptées dans la page » n'a de sens qu'avec l'acceptation elle-même.
    fakeCookies(encode({ provider: "GOOGLE", state: "a", redirectTo: "/", intent: "LOGIN", termsAccepted: true, termsVersion: TERMS_VERSION, termsAcceptedNow: true }));
    await expect(consumeOAuthState()).resolves.toEqual(expect.objectContaining({ termsAccepted: true, termsAcceptedNow: true }));
    fakeCookies(encode({ provider: "GOOGLE", state: "a", redirectTo: "/", intent: "LOGIN", termsAccepted: false, termsAcceptedNow: true }));
    await expect(consumeOAuthState()).resolves.toEqual(expect.objectContaining({ termsAccepted: false, termsAcceptedNow: false }));
    fakeCookies(encode({ provider: "GOOGLE", state: "a", redirectTo: "/", intent: "LOGIN", termsAccepted: true, termsVersion: TERMS_VERSION, termsAcceptedNow: "1" }));
    await expect(consumeOAuthState()).resolves.toEqual(expect.objectContaining({ termsAcceptedNow: false }));
  });

  it("rend la provenance du départ (lot 9-3) : seulement un `true` strict, absente d'un cookie d'avant = non", async () => {
    fakeCookies(encode({ provider: "GOOGLE", state: "a", redirectTo: "/en", intent: "LOGIN", localeFromPage: true }));
    await expect(consumeOAuthState()).resolves.toEqual(expect.objectContaining({ localeFromPage: true }));

    fakeCookies(encode({ provider: "GOOGLE", state: "a", redirectTo: "/en", intent: "LOGIN", localeFromPage: "true" }));
    await expect(consumeOAuthState()).resolves.toEqual(expect.objectContaining({ localeFromPage: false }));

    fakeCookies(encode({ provider: "GOOGLE", state: "a", redirectTo: "/en", intent: "LOGIN" }));
    await expect(consumeOAuthState()).resolves.toEqual(expect.objectContaining({ localeFromPage: false }));
  });

  it("retombe sur `LOGIN` devant une intention inconnue", async () => {
    // Le repli doit être le **moins** puissant des deux : `LINK` écrit une porte
    // d'entrée sur un compte, `LOGIN` ne fait qu'ouvrir une session pour
    // l'identité qu'on vient de prouver.
    fakeCookies(encode({ provider: "GOOGLE", state: "a", redirectTo: "/", intent: "ADMIN" }));

    await expect(consumeOAuthState()).resolves.toEqual(
      expect.objectContaining({ intent: "LOGIN" }),
    );
  });
});
