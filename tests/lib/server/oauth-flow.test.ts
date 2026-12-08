import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";

jest.mock("@/lib/server/tournaments/certification-prompt", () => ({ forgetCertificationPromptsAround: jest.fn(async () => undefined) }));
jest.mock("@/lib/server/auth");
jest.mock("@/lib/server/oauth-state");
jest.mock("@/lib/server/account-identities");
jest.mock("@/lib/server/google-oauth");
jest.mock("@/lib/server/discord-oauth");
jest.mock("@/lib/server/blizzard-oauth");
jest.mock("@/lib/server/users/account-locale", () => ({ recordLoginLocale: jest.fn(async () => undefined) }));

import crypto from "node:crypto";
import { NextRequest } from "next/server";
import { completeOAuth, createPkceVerifier, oauthStateMatches, pkceChallenge, startOAuth } from "@/lib/server/oauth-flow";
import { TERMS_VERSION } from "@/lib/shared/terms-of-use";
import { createSession, getCurrentUser } from "@/lib/server/auth";
import { consumeOAuthState, saveOAuthState } from "@/lib/server/oauth-state";
import { createOrGetOAuthUser, linkOAuthIdentity } from "@/lib/server/account-identities";
import { buildGoogleAuthorizationUrl, fetchGoogleUser, getAppBaseUrl } from "@/lib/server/google-oauth";
import {
  buildDiscordAuthorizationUrl,
  discordAvatarUrl,
  fetchDiscordUser,
} from "@/lib/server/discord-oauth";
import { buildBlizzardAuthorizationUrl, fetchBlizzardUser } from "@/lib/server/blizzard-oauth";
import type { OAuthProvider } from "@/lib/shared/oauth-providers";
import { AccountSuspendedError } from "@/lib/server/account-suspensions";
import { AccountDeletedError } from "@/lib/server/users/account-reactivation";
import { SUSPENSION_NOTICE_COOKIE, parseSuspensionNotice } from "@/lib/shared/account-suspension";
import { recordLoginLocale } from "@/lib/server/users/account-locale";
import { authUser } from "../../helpers/auth-user";
import {
  OAUTH_CALLBACK_FAILED_NETWORK_RULE,
  OAUTH_CALLBACK_FAILED_RULE,
  OAUTH_CALLBACK_RULE,
  OAUTH_LINK_START_RULE,
} from "@/lib/server/api-guard";
import {
  OAuthCodeRejectedError,
  OAuthProviderThrottledError,
  isOAuthProviderPaused,
  pauseOAuthProvider,
  resetOAuthProviderPauses,
} from "@/lib/server/oauth-errors";
import { LOGIN_CODE_PEPPER_NOT_CONFIGURED } from "@/lib/server/secrets";
import { consumeRateLimit, resetRateLimit, type RateLimitRule } from "@/lib/server/rate-limit";

/**
 * **L'aller-retour OAuth, écrit une fois pour trois portes.**
 *
 * Ce qui est vérifié ici n'est pas « Google marche » mais que les trois portes
 * partagent la même mécanique — donc les mêmes garde-fous. Trois copies
 * auraient divergé sur le seul point où la divergence ne se voit pas : le
 * contrôle du `state`, la vérification que l'état a bien été émis pour *cette*
 * porte, le refiltrage de la destination à la sortie du cookie, et la
 * différence entre ouvrir une session et rattacher.
 *
 * Le piège que ferme le contrôle du fournisseur : un seul cookie d'état sert les
 * trois portes (on n'en ouvre qu'une à la fois). Sans ce contrôle, un état
 * obtenu sur la porte Google serait recevable sur le rappel de Blizzard, donc un
 * code d'autorisation Blizzard échangé sur une intention Google.
 */

const STATE = "01".repeat(24);

const request = (url: string) => new NextRequest(url);

beforeEach(() => {
  jest.clearAllMocks();
  jest.spyOn(crypto, "randomBytes").mockImplementation(() => Buffer.alloc(24, 1));
  jest.mocked(getAppBaseUrl).mockReturnValue("http://localhost:3000");
  jest.mocked(buildGoogleAuthorizationUrl).mockReturnValue("https://accounts.google.test/auth");
  jest.mocked(buildDiscordAuthorizationUrl).mockReturnValue("https://discord.test/auth");
  jest.mocked(buildBlizzardAuthorizationUrl).mockReturnValue("https://blizzard.test/auth");
  jest.mocked(saveOAuthState).mockResolvedValue(undefined);
  jest.mocked(createSession).mockResolvedValue(undefined);
  jest.mocked(createOrGetOAuthUser).mockResolvedValue(7);
  jest.mocked(linkOAuthIdentity).mockResolvedValue("LINKED");
  jest.mocked(getCurrentUser).mockResolvedValue(null);
  jest.mocked(discordAvatarUrl).mockReturnValue("https://cdn.discord.test/a.png");
});

describe("startOAuth", () => {
  // Le vérificateur PKCE vient du même `randomBytes` simulé (24 octets à 1).
  const VERIFIER = Buffer.alloc(24, 1).toString("base64url");
  it.each<[OAuthProvider, string, string | null]>([
    ["GOOGLE", "https://accounts.google.test/auth", VERIFIER],
    ["DISCORD", "https://discord.test/auth", VERIFIER],
    // Blizzard ne documente pas PKCE : pas de vérificateur.
    ["BLIZZARD", "https://blizzard.test/auth", null],
  ])("envoie chez %s et scelle l'état", async (provider, expected, codeVerifier) => {
    const response = await startOAuth(
      request("http://localhost:3000/api/auth/x/start?redirect=%2Ftournois"),
      provider,
    );

    expect(response.headers.get("location")).toBe(expected);
    expect(saveOAuthState).toHaveBeenCalledWith({
      provider,
      state: STATE,
      redirectTo: "/tournois",
      intent: "LOGIN",
      termsAccepted: false,
      termsAcceptedNow: false,
      localeFromPage: false,
      codeVerifier,
    });
  });

  it("scelle l'acceptation des conditions d'utilisation, et seulement à la version en vigueur", async () => {
    const fromPage = (url: string) => new NextRequest(url, { headers: { "sec-fetch-site": "same-origin", "sec-fetch-mode": "navigate", "sec-fetch-dest": "document" } });
    await startOAuth(fromPage(`http://localhost:3000/api/auth/x/start?terms=${TERMS_VERSION}`), "GOOGLE");
    expect(saveOAuthState).toHaveBeenLastCalledWith(expect.objectContaining({ termsAccepted: true, termsAcceptedNow: false }));

    await startOAuth(fromPage(`http://localhost:3000/api/auth/x/start?terms=${TERMS_VERSION}&termsNow=1`), "GOOGLE");
    expect(saveOAuthState).toHaveBeenLastCalledWith(expect.objectContaining({ termsAccepted: true, termsAcceptedNow: true }));

    await startOAuth(fromPage("http://localhost:3000/api/auth/x/start?terms=true"), "GOOGLE");
    expect(saveOAuthState).toHaveBeenLastCalledWith(expect.objectContaining({ termsAccepted: false }));
  });

  it("refuse l'acceptation d'une version antérieure (onglet de `/connexion` chargé avant la nouvelle)", async () => {
    // Le paquet d'avant le changement envoyait `terms=1` ; une page restée sur
    // la version précédente envoie son numéro : ni l'un ni l'autre n'accepte
    // une version qu'il n'a pas montrée, même avec `termsNow`.
    const fromPage = (url: string) => new NextRequest(url, { headers: { "sec-fetch-site": "same-origin", "sec-fetch-mode": "navigate", "sec-fetch-dest": "document" } });
    for (const stale of ["1", String(TERMS_VERSION - 1), `${TERMS_VERSION}0`, ""]) {
      await startOAuth(fromPage(`http://localhost:3000/api/auth/x/start?terms=${stale}&termsNow=1`), "GOOGLE");
      expect(saveOAuthState).toHaveBeenLastCalledWith(expect.objectContaining({ termsAccepted: false, termsAcceptedNow: false }));
    }
  });

  it("filtre la destination avant de l'écrire dans le cookie", async () => {
    // Une redirection ouverte est l'appât classique du hameçonnage : le lien
    // porte le vrai domaine, la vraie page de connexion, et n'emmène ailleurs
    // qu'une fois la confiance acquise.
    await startOAuth(
      request("http://localhost:3000/api/auth/x/start?redirect=https%3A%2F%2Fexemple.invalid"),
      "DISCORD",
    );

    expect(saveOAuthState).toHaveBeenCalledWith(
      expect.objectContaining({ redirectTo: "/tournois" }),
    );
  });

  it("refuse un rattachement sans session, sans promener personne chez le fournisseur", async () => {
    const response = await startOAuth(
      request("http://localhost:3000/api/auth/x/start?intent=link"),
      "DISCORD",
    );

    expect(saveOAuthState).not.toHaveBeenCalled();
    expect(response.headers.get("location")).toBe(
      "http://localhost:3000/connexion?error=session&provider=discord",
    );
  });

  it("scelle l'intention de rattachement quand la session est là", async () => {
    jest.mocked(getCurrentUser).mockResolvedValue(authUser({ id: 7 }));

    await startOAuth(request("http://localhost:3000/api/auth/x/start?intent=link"), "BLIZZARD");

    expect(saveOAuthState).toHaveBeenCalledWith(expect.objectContaining({ intent: "LINK" }));
  });

  it("ramène un **rattachement** raté au profil, pas à la page de connexion", async () => {
    // Celui qui clique « Rattacher » est connecté et vient de la page de son
    // compte : l'envoyer sur `/connexion` lui ferait croire que sa session a
    // sauté, et lui ferait perdre l'écran où il était.
    jest.mocked(getCurrentUser).mockResolvedValue(authUser({ id: 7 }));
    jest.mocked(buildBlizzardAuthorizationUrl).mockImplementation(() => {
      throw new Error("Missing BLIZZARD_CLIENT_ID");
    });

    const response = await startOAuth(
      request("http://localhost:3000/api/auth/x/start?intent=link"),
      "BLIZZARD",
    );

    expect(response.headers.get("location")).toBe(
      "http://localhost:3000/profil?connection_error=NOT_CONFIGURED&provider=blizzard",
    );

    // Parti de la page anglaise : retour sur `/en/profil` (lot 9-2).
    const english = await startOAuth(
      request("http://localhost:3000/api/auth/x/start?intent=link&lang=en"),
      "BLIZZARD",
    );
    expect(english.headers.get("location")).toBe(
      "http://localhost:3000/en/profil?connection_error=NOT_CONFIGURED&provider=blizzard",
    );
  });

  it("nomme la configuration manquante plutôt que d'inviter à réessayer", async () => {
    // Rien à réessayer : le bouton ne marchera pas tant que le `.env` n'est pas
    // rempli, et dire « réessaie » serait mentir.
    jest.mocked(buildDiscordAuthorizationUrl).mockImplementation(() => {
      throw new Error("Missing DISCORD_CLIENT_SECRET");
    });

    const response = await startOAuth(request("http://localhost:3000/api/auth/x/start"), "DISCORD");

    expect(response.headers.get("location")).toBe(
      "http://localhost:3000/connexion?error=not_configured&provider=discord",
    );
    expect(saveOAuthState).not.toHaveBeenCalled();
  });
});

describe("completeOAuth — contrôles d'état", () => {
  const callback = (provider: "GOOGLE" | "DISCORD" | "BLIZZARD", query = `?code=abc&state=${STATE}`) =>
    completeOAuth(request(`http://localhost:3000/api/auth/x/callback${query}`), provider);

  it("refuse un rappel sans code ni état", async () => {
    jest.mocked(consumeOAuthState).mockResolvedValue(null);

    const response = await callback("GOOGLE", "");

    expect(response.headers.get("location")).toBe(
      "http://localhost:3000/connexion?error=params&provider=google",
    );
  });

  it("refuse un état qui ne correspond pas", async () => {
    jest.mocked(consumeOAuthState).mockResolvedValue({
      provider: "GOOGLE",
      state: "un-autre-etat",
      redirectTo: "/tournois",
      intent: "LOGIN",
      termsAccepted: true,
      termsAcceptedNow: false,
      localeFromPage: true,
      codeVerifier: null,
    });

    const response = await callback("GOOGLE");

    expect(response.headers.get("location")).toBe(
      "http://localhost:3000/connexion?error=state&provider=google",
    );
    expect(createSession).not.toHaveBeenCalled();
  });

  it("refuse un état émis pour **une autre porte**", async () => {
    // Le cookie est unique pour les trois fournisseurs : c'est ce contrôle-ci,
    // et lui seul, qui empêche de les confondre.
    jest.mocked(consumeOAuthState).mockResolvedValue({
      provider: "GOOGLE",
      state: STATE,
      redirectTo: "/tournois",
      intent: "LOGIN",
      termsAccepted: true,
      termsAcceptedNow: false,
      localeFromPage: true,
      codeVerifier: null,
    });

    const response = await callback("BLIZZARD");

    expect(response.headers.get("location")).toBe(
      "http://localhost:3000/connexion?error=state&provider=blizzard",
    );
    expect(fetchBlizzardUser).not.toHaveBeenCalled();
  });

  const linkState = (provider: OAuthProvider, state = STATE) => ({
    provider,
    state,
    redirectTo: "/profil",
    intent: "LINK" as const,
    termsAccepted: false,
    termsAcceptedNow: false,
    localeFromPage: true,
    codeVerifier: null,
  });

  it("ramène au profil un **rattachement** annulé chez le fournisseur", async () => {
    // Rappel sans `code` : le joueur a refusé l'autorisation. Il était sur
    // `/profil`, il y revient — pas sur `/connexion`.
    jest.mocked(consumeOAuthState).mockResolvedValue(linkState("DISCORD"));

    const response = await callback("DISCORD", `?error=access_denied&state=${STATE}`);

    expect(response.headers.get("location")).toBe(
      "http://localhost:3000/profil?connection_error=LINK_CANCELLED&provider=discord",
    );
    expect(linkOAuthIdentity).not.toHaveBeenCalled();
  });

  it("ramène au profil un rattachement revenu avec un autre état que celui émis", async () => {
    jest.mocked(consumeOAuthState).mockResolvedValue(linkState("DISCORD", "un-autre-etat"));

    const response = await callback("DISCORD");

    expect(response.headers.get("location")).toBe(
      "http://localhost:3000/profil?connection_error=LINK_STATE_MISMATCH&provider=discord",
    );
    expect(linkOAuthIdentity).not.toHaveBeenCalled();
  });

  it("ne tient pas pour un rattachement l'état émis pour une autre porte", async () => {
    // L'intention n'est crue que sur la porte qui l'a émise.
    jest.mocked(consumeOAuthState).mockResolvedValue(linkState("GOOGLE"));

    const response = await callback("BLIZZARD", "");

    expect(response.headers.get("location")).toBe(
      "http://localhost:3000/connexion?error=params&provider=blizzard",
    );
  });

  it("consomme le cookie même quand le rappel est inexploitable", async () => {
    // Un état qui a échoué ne doit pas rester rejouable dix minutes durant.
    jest.mocked(consumeOAuthState).mockResolvedValue(null);

    await callback("GOOGLE", "");

    expect(consumeOAuthState).toHaveBeenCalledTimes(1);
  });
});

describe("completeOAuth — connexion", () => {
  const login = (provider: "GOOGLE" | "DISCORD" | "BLIZZARD") => {
    jest.mocked(consumeOAuthState).mockResolvedValue({
      provider,
      state: STATE,
      redirectTo: "/tournois",
      intent: "LOGIN",
      termsAccepted: true,
      termsAcceptedNow: false,
      localeFromPage: true,
      codeVerifier: null,
    });
    return completeOAuth(
      request(`http://localhost:3000/api/auth/x/callback?code=abc&state=${STATE}`),
      provider,
    );
  };

  it("ouvre la session Google et suit la destination", async () => {
    jest.mocked(fetchGoogleUser).mockResolvedValue({
      sub: "sub-1",
      picture: "https://exemple.test/a.png",
    });

    const response = await login("GOOGLE");

    expect(createOrGetOAuthUser).toHaveBeenCalledWith(
      {
        provider: "GOOGLE",
        subject: "sub-1",
        handle: null,
        avatarUrl: "https://exemple.test/a.png",
      },
      { termsAccepted: true, acceptedNow: false },
    );
    expect(createSession).toHaveBeenCalledWith(7, "LOGIN_GOOGLE");
    expect(response.headers.get("location")).toBe("http://localhost:3000/tournois");
    // Langue du compte : celle de la page de départ (lot 9-3).
    expect(recordLoginLocale).toHaveBeenCalledWith(7, "fr");
  });

  it("retient l'anglais comme langue du compte pour une connexion partie de /en (lot 9-3)", async () => {
    jest.mocked(fetchGoogleUser).mockResolvedValue({ sub: "sub-1" });
    jest.mocked(consumeOAuthState).mockResolvedValue({
      provider: "GOOGLE",
      state: STATE,
      redirectTo: "/en/tournois",
      intent: "LOGIN",
      termsAccepted: true,
      termsAcceptedNow: false,
      localeFromPage: true,
      codeVerifier: null,
    });
    await completeOAuth(request(`http://localhost:3000/api/auth/x/callback?code=abc&state=${STATE}`), "GOOGLE");
    expect(recordLoginLocale).toHaveBeenCalledWith(7, "en");
    expect(jest.mocked(recordLoginLocale).mock.invocationCallOrder[0]).toBeGreaterThan(
      jest.mocked(createSession).mock.invocationCallOrder[0],
    );
  });

  it.each([
    ["un lien d'un autre site", "cross-site"],
    ["un sous-domaine", "same-site"],
    ["un favori ou une adresse tapée", "none"],
  ])("ne scelle pas la langue d'un départ venu par %s (lot 9-3)", async (_label, site) => {
    await startOAuth(
      new NextRequest("http://localhost:3000/api/auth/x/start?lang=en", { headers: { "sec-fetch-site": site, "sec-fetch-mode": "navigate", "sec-fetch-dest": "document" } }),
      "DISCORD",
    );
    expect(saveOAuthState).toHaveBeenLastCalledWith(expect.objectContaining({ redirectTo: "/en/tournois", localeFromPage: false }));
  });

  it("scelle la langue d'un départ cliqué sur une page du site", async () => {
    await startOAuth(
      new NextRequest("http://localhost:3000/api/auth/x/start?lang=en", { headers: { "sec-fetch-site": "same-origin", "sec-fetch-mode": "navigate", "sec-fetch-dest": "document" } }),
      "GOOGLE",
    );
    expect(saveOAuthState).toHaveBeenLastCalledWith(expect.objectContaining({ localeFromPage: true }));
  });

  it.each<[string, Record<string, string>]>([
    ["sans aucun en-tête de provenance", {}],
    ["d'un navigateur ancien, même avec un Referer du site (une page peut le taire, un hôte n'en dit pas le schéma)", { referer: "http://localhost:3000/en/connexion" }],
  ])("ne scelle pas la langue d'un départ %s", async (_label, headers) => {
    await startOAuth(new NextRequest("http://localhost:3000/api/auth/x/start?lang=en", { headers }), "GOOGLE");
    expect(saveOAuthState).toHaveBeenLastCalledWith(expect.objectContaining({ localeFromPage: false }));
  });

  it.each<[string, Record<string, string>, boolean]>([
    ["un autre site", { "sec-fetch-site": "cross-site" }, false],
    ["un sous-domaine", { "sec-fetch-site": "same-site" }, false],
    ["un favori ou une adresse tapée", { "sec-fetch-site": "none" }, false],
    ["un navigateur sans en-tête, Referer tu", {}, false],
    ["une image du site", { "sec-fetch-site": "same-origin", "sec-fetch-mode": "no-cors", "sec-fetch-dest": "image" }, false],
    ["une page du site", { "sec-fetch-site": "same-origin", "sec-fetch-mode": "navigate", "sec-fetch-dest": "document" }, true],
  ])("conditions acceptées (`terms=<version>`) depuis %s : retenues = %s", async (_label, headers, expected) => {
    await startOAuth(new NextRequest(`http://localhost:3000/api/auth/x/start?terms=${TERMS_VERSION}&termsNow=1`, { headers }), "DISCORD");
    expect(saveOAuthState).toHaveBeenLastCalledWith(expect.objectContaining({ termsAccepted: expected, termsAcceptedNow: expected }));
  });

  it("une connexion partie d'ailleurs que d'une page du site ouvre la session sans toucher à la langue du compte", async () => {
    jest.mocked(fetchGoogleUser).mockResolvedValue({ sub: "sub-1" });
    jest.mocked(consumeOAuthState).mockResolvedValue({
      provider: "GOOGLE",
      state: STATE,
      redirectTo: "/en/tournois",
      intent: "LOGIN",
      termsAccepted: true,
      termsAcceptedNow: false,
      localeFromPage: false,
      codeVerifier: null,
    });
    const response = await completeOAuth(request(`http://localhost:3000/api/auth/x/callback?code=abc&state=${STATE}`), "GOOGLE");
    expect(createSession).toHaveBeenCalledWith(7, "LOGIN_GOOGLE");
    expect(response.headers.get("location")).toBe("http://localhost:3000/en/tournois");
    expect(recordLoginLocale).not.toHaveBeenCalled();
  });

  it("retient le **pseudo** Discord, pas son nom d'affichage", async () => {
    // `username` est le tag stable par lequel on retrouve quelqu'un, et c'est
    // lui que la certification publie à l'arbitrage. `global_name` est un
    // libellé décoratif que deux comptes peuvent partager.
    jest.mocked(fetchDiscordUser).mockResolvedValue({
      id: "123456789012345678",
      username: "nova",
      global_name: "Nova la Grande",
      avatar: "abc",
    });

    await login("DISCORD");

    expect(createOrGetOAuthUser).toHaveBeenCalledWith(
      expect.objectContaining({ provider: "DISCORD", subject: "123456789012345678", handle: "nova" }),
      { termsAccepted: true, acceptedNow: false },
    );
  });

  it("retient le BattleTag de Blizzard", async () => {
    jest.mocked(fetchBlizzardUser).mockResolvedValue({
      sub: "blizz-1",
      battletag: "Nova#2143",
    });

    await login("BLIZZARD");

    expect(createOrGetOAuthUser).toHaveBeenCalledWith(
      expect.objectContaining({ provider: "BLIZZARD", subject: "blizz-1", handle: "Nova#2143" }),
      { termsAccepted: true, acceptedNow: false },
    );
  });

  it("renvoie sur la connexion avec `error=terms` quand un compte neuf arrive sans les conditions", async () => {
    jest.mocked(fetchGoogleUser).mockResolvedValue({ sub: "sub-neuf" });
    jest.mocked(createOrGetOAuthUser).mockRejectedValueOnce(new Error("TERMS_REQUIRED"));

    const response = await login("GOOGLE");

    expect(response.headers.get("location")).toBe(
      "http://localhost:3000/connexion?error=terms&provider=google",
    );
    expect(createSession).not.toHaveBeenCalled();
  });

  it("renvoie un compte suspendu sur la connexion, l'exposé dans un cookie httpOnly et jamais dans l'URL", async () => {
    jest.mocked(fetchGoogleUser).mockResolvedValue({ sub: "sub-1" });
    const notice = {
      reference: "S-12",
      reason: "Triche avérée pendant la finale",
      ground: "BEHAVIOR" as const,
      endsAt: "2026-10-15T08:00:00.000Z",
    };
    jest.mocked(createSession).mockRejectedValueOnce(new AccountSuspendedError(notice));

    const response = await login("GOOGLE");

    const location = response.headers.get("location") ?? "";
    expect(location).toBe("http://localhost:3000/connexion?error=suspended&provider=google");
    expect(location).not.toContain("Triche");
    const cookie = response.cookies.get(SUSPENSION_NOTICE_COOKIE);
    expect(cookie).toBeDefined();
    expect(cookie?.httpOnly).toBe(true);
    // `/` pour atteindre aussi `/en/connexion` ; le middleware borne sa lecture.
    expect(cookie?.path).toBe("/");
    expect(cookie?.maxAge).toBe(600);
    expect(parseSuspensionNotice(cookie?.value)).toEqual(notice);
  });

  it("completeOAuth_reactivationWithoutPepper_redirectsReactivationUnavailableAndLogs", async () => {
    // Production sans LOGIN_CODE_PEPPER : le ticket de réactivation ne se
    // scelle pas, par aucune porte. Le joueur lit « réactivation
    // indisponible » (pas « essaie un autre moyen »), le journal nomme la cause.
    jest.mocked(fetchGoogleUser).mockResolvedValue({ sub: "sub-1" });
    jest.mocked(createSession).mockRejectedValueOnce(new Error(LOGIN_CODE_PEPPER_NOT_CONFIGURED));
    const logged = jest.spyOn(console, "error").mockImplementation(() => undefined);

    const response = await completeOAuth(request(`http://localhost:3000/api/auth/x/callback?code=abc&state=${STATE}`), "GOOGLE");

    expect(response.headers.get("location")).toBe(
      "http://localhost:3000/connexion?error=reactivation_unavailable&provider=google",
    );
    expect(String(logged.mock.calls[0][0])).toContain("LOGIN_CODE_PEPPER");
    logged.mockRestore();
  });

  it("n'écrit aucun cookie d'exposé pour un autre refus", async () => {
    jest.mocked(fetchGoogleUser).mockResolvedValue({ sub: "sub-1" });
    jest.mocked(createSession).mockRejectedValueOnce(new Error("ACCOUNT_SUSPENDED"));

    const response = await login("GOOGLE");

    // Seule l'erreur typée porte un exposé : un message homonyme n'en invente pas.
    expect(response.headers.get("location")).toBe("http://localhost:3000/connexion?error=oauth&provider=google");
    expect(response.cookies.get(SUSPENSION_NOTICE_COOKIE)).toBeUndefined();
  });

  it("completeOAuth_reactivationWindowClosed_redirectsWithDeletedError", async () => {
    jest.mocked(fetchGoogleUser).mockResolvedValue({ sub: "sub-1" });
    jest.mocked(createSession).mockRejectedValueOnce(new AccountDeletedError());

    const response = await login("GOOGLE");

    expect(response.headers.get("location")).toBe("http://localhost:3000/connexion?error=deleted&provider=google");
  });

  it("refiltre la destination à la sortie du cookie, qui n'est pas signé", async () => {
    jest.mocked(fetchGoogleUser).mockResolvedValue({ sub: "sub-1" });
    jest.mocked(consumeOAuthState).mockResolvedValue({
      provider: "GOOGLE",
      state: STATE,
      redirectTo: "https://exemple.invalid/phishing",
      intent: "LOGIN",
      termsAccepted: true,
      termsAcceptedNow: false,
      localeFromPage: true,
      codeVerifier: null,
    });

    const response = await completeOAuth(
      request(`http://localhost:3000/api/auth/x/callback?code=abc&state=${STATE}`),
      "GOOGLE",
    );

    expect(response.headers.get("location")).toBe("http://localhost:3000/tournois");
  });

  it("n'ouvre pas de session quand la création échoue", async () => {
    jest.mocked(fetchGoogleUser).mockResolvedValue({ sub: "sub-1" });
    jest.mocked(createOrGetOAuthUser).mockRejectedValue(new Error("ER_DUP_ENTRY"));

    const response = await login("GOOGLE");

    expect(createSession).not.toHaveBeenCalled();
    expect(response.headers.get("location")).toBe(
      "http://localhost:3000/connexion?error=oauth&provider=google",
    );
  });
});

describe("completeOAuth — rattachement", () => {
  const link = (provider: "GOOGLE" | "DISCORD" = "DISCORD") => {
    jest.mocked(consumeOAuthState).mockResolvedValue({
      provider,
      state: STATE,
      redirectTo: "/tournois",
      intent: "LINK",
      termsAccepted: true,
      termsAcceptedNow: false,
      localeFromPage: true,
      codeVerifier: null,
    });
    return completeOAuth(
      request(`http://localhost:3000/api/auth/x/callback?code=abc&state=${STATE}`),
      provider,
    );
  };

  beforeEach(() => {
    jest.mocked(fetchDiscordUser).mockResolvedValue({
      id: "123456789012345678",
      username: "nova",
      avatar: null,
    });
    jest.mocked(fetchGoogleUser).mockResolvedValue({ sub: "sub-1" });
  });

  it("rattache au compte connecté sans toucher à la session", async () => {
    jest.mocked(getCurrentUser).mockResolvedValue(authUser({ id: 7 }));

    const response = await link();

    expect(linkOAuthIdentity).toHaveBeenCalledWith(7, expect.objectContaining({ provider: "DISCORD" }));
    expect(createSession).not.toHaveBeenCalled();
    expect(createOrGetOAuthUser).not.toHaveBeenCalled();
    expect(response.headers.get("location")).toBe("http://localhost:3000/profil?connected=discord");
  });

  it("dit au profil qu'une identité déjà rattachée a été **relue**, pas ajoutée", async () => {
    // C'est le chemin de certification d'un compte déjà relié à Discord :
    // annoncer « rattaché » décrirait un changement qui n'a pas eu lieu.
    jest.mocked(getCurrentUser).mockResolvedValue(authUser({ id: 7 }));
    jest.mocked(linkOAuthIdentity).mockResolvedValue("REFRESHED");

    const response = await link();

    expect(response.headers.get("location")).toBe(
      "http://localhost:3000/profil?connected=discord&refreshed=1",
    );
  });

  it("revient sur /en/profil pour un rattachement parti de la page anglaise (lot 9-2)", async () => {
    jest.mocked(getCurrentUser).mockResolvedValue(authUser({ id: 7 }));
    jest.mocked(consumeOAuthState).mockResolvedValue({
      provider: "DISCORD",
      state: STATE,
      redirectTo: "/en/tournois",
      intent: "LINK",
      termsAccepted: true,
      termsAcceptedNow: false,
      localeFromPage: true,
      codeVerifier: null,
    });
    const response = await completeOAuth(
      request(`http://localhost:3000/api/auth/x/callback?code=abc&state=${STATE}`),
      "DISCORD",
    );
    expect(response.headers.get("location")).toBe("http://localhost:3000/en/profil?connected=discord");

    jest.mocked(consumeOAuthState).mockResolvedValue({
      provider: "DISCORD",
      state: STATE,
      redirectTo: "/en/tournois",
      intent: "LINK",
      termsAccepted: true,
      termsAcceptedNow: false,
      localeFromPage: true,
      codeVerifier: null,
    });
    const cancelled = await completeOAuth(
      request(`http://localhost:3000/api/auth/x/callback?error=access_denied&state=${STATE}`),
      "DISCORD",
    );
    expect(cancelled.headers.get("location")).toBe(
      "http://localhost:3000/en/profil?connection_error=LINK_CANCELLED&provider=discord",
    );
  });

  it("refuse quand la session a expiré pendant l'aller-retour", async () => {
    // Dix minutes séparent l'aller du retour. Rattacher sur la seule foi du
    // cookie d'état poserait une porte d'entrée sur un compte que plus rien ne
    // prouve être celui de l'appelant.
    jest.mocked(getCurrentUser).mockResolvedValue(null);

    const response = await link();

    expect(linkOAuthIdentity).not.toHaveBeenCalled();
    expect(response.headers.get("location")).toBe(
      "http://localhost:3000/connexion?error=session&provider=discord",
    );
  });

  it("renvoie le refus du service au profil, jamais à la connexion", async () => {
    jest.mocked(getCurrentUser).mockResolvedValue(authUser({ id: 7 }));
    jest.mocked(linkOAuthIdentity).mockRejectedValue(
      new Error("IDENTITY_ALREADY_LINKED"),
    );

    const response = await link();

    expect(response.headers.get("location")).toBe(
      "http://localhost:3000/profil?connection_error=IDENTITY_ALREADY_LINKED&provider=discord",
    );
  });

  it("ramène au profil quand l'échange échoue, et n'ouvre aucune session", async () => {
    jest.mocked(getCurrentUser).mockResolvedValue(authUser({ id: 7 }));
    jest.mocked(fetchGoogleUser).mockRejectedValue(new Error("GOOGLE_USERINFO_FAILED"));

    const response = await link("GOOGLE");

    expect(createSession).not.toHaveBeenCalled();
    expect(response.headers.get("location")).toBe(
      "http://localhost:3000/profil?connection_error=OAUTH_FAILED&provider=google",
    );
  });

  it("ne laisse **pas** le message d'une panne partir dans l'URL", async () => {
    // `linkOAuthIdentity` ne lève pas que ses refus nommés : ce que `mysql2`
    // fait remonter le traverse. Recopié tel quel, ce message finissait dans la
    // barre d'adresse, l'historique et le `Referer` — sans que rien ne le
    // signale à l'écran, le registre français retombant sur sa phrase générique.
    jest.mocked(getCurrentUser).mockResolvedValue(authUser({ id: 7 }));
    jest.mocked(linkOAuthIdentity).mockRejectedValue(
      new Error("ER_LOCK_DEADLOCK: Deadlock found when trying to get lock"),
    );

    const response = await link();
    const location = response.headers.get("location") ?? "";

    expect(location).toBe("http://localhost:3000/profil?connection_error=LINK_FAILED&provider=discord");
    expect(location).not.toContain("Deadlock");
  });

  it("distingue la configuration manquante de la panne, jusque sur le retour", async () => {
    jest.mocked(getCurrentUser).mockResolvedValue(authUser({ id: 7 }));
    jest.mocked(fetchGoogleUser).mockRejectedValue(new Error("Missing GOOGLE_CLIENT_SECRET"));

    const response = await link("GOOGLE");

    expect(response.headers.get("location")).toBe(
      "http://localhost:3000/profil?connection_error=NOT_CONFIGURED&provider=google",
    );
  });
});

/**
 * Lot 6 : la page de connexion existe sous `/en/connexion`. La langue du départ
 * (`?lang=en`, posé par les boutons) se scelle dans la destination du cookie
 * d'état (`/en/…`) et se relit au retour — l'adresse de rappel, enregistrée
 * chez le fournisseur, ne change pas.
 */
describe("aller-retour OAuth — la langue du départ", () => {
  const callback = (provider: OAuthProvider, query = `?code=abc&state=${STATE}`) =>
    completeOAuth(request(`http://localhost:3000/api/auth/x/callback${query}`), provider);
  const sealed = (redirectTo: string, provider: OAuthProvider = "GOOGLE") =>
    jest.mocked(consumeOAuthState).mockResolvedValue({ provider, state: STATE, redirectTo, intent: "LOGIN", termsAccepted: true, termsAcceptedNow: false, localeFromPage: true, codeVerifier: null });

  it("scelle la destination dans la langue du départ, même vers une route pas encore traduite", async () => {
    await startOAuth(request("http://localhost:3000/api/auth/x/start?redirect=%2Ftournois%2F4&lang=en"), "DISCORD");
    expect(saveOAuthState).toHaveBeenLastCalledWith(expect.objectContaining({ redirectTo: "/en/tournois/4" }));

    await startOAuth(request("http://localhost:3000/api/auth/x/start?redirect=%2Fen%2Fregles&lang=en"), "DISCORD");
    expect(saveOAuthState).toHaveBeenLastCalledWith(expect.objectContaining({ redirectTo: "/en/regles" }));
  });

  it("ne scelle aucune langue pour un départ français, ni pour une langue inconnue", async () => {
    await startOAuth(request("http://localhost:3000/api/auth/x/start?redirect=%2Fen%2Fregles"), "GOOGLE");
    expect(saveOAuthState).toHaveBeenLastCalledWith(expect.objectContaining({ redirectTo: "/regles" }));

    await startOAuth(request("http://localhost:3000/api/auth/x/start?redirect=%2Fregles&lang=de"), "GOOGLE");
    expect(saveOAuthState).toHaveBeenLastCalledWith(expect.objectContaining({ redirectTo: "/regles" }));
  });

  it("n'ajoute au cookie d'état que la provenance du départ, jamais la langue à part", async () => {
    await startOAuth(request("http://localhost:3000/api/auth/x/start?lang=en"), "GOOGLE");
    expect(Object.keys(jest.mocked(saveOAuthState).mock.calls[0][0]).sort()).toEqual(
      ["codeVerifier", "intent", "localeFromPage", "provider", "redirectTo", "state", "termsAccepted", "termsAcceptedNow"],
    );
  });

  it.each([
    "https%3A%2F%2Fexemple.invalid",
    "%2F%2Fexemple.invalid",
    "%2Fen%2F%2Fexemple.invalid",
    "%2Fen%2F%5Cexemple.invalid",
  ])("garde la destination dans le site sous /en (%s)", async (redirect) => {
    await startOAuth(request(`http://localhost:3000/api/auth/x/start?redirect=${redirect}&lang=en`), "GOOGLE");
    expect(saveOAuthState).toHaveBeenLastCalledWith(expect.objectContaining({ redirectTo: "/en/tournois" }));
  });

  it("ramène un refus au départ sur /en/connexion", async () => {
    jest.mocked(buildGoogleAuthorizationUrl).mockImplementation(() => {
      throw new Error("Missing GOOGLE_CLIENT_ID");
    });
    const response = await startOAuth(request("http://localhost:3000/api/auth/x/start?lang=en"), "GOOGLE");
    expect(response.headers.get("location")).toBe("http://localhost:3000/en/connexion?error=not_configured&provider=google");
  });

  it("ramène un rattachement sans session sur /en/connexion", async () => {
    const response = await startOAuth(request("http://localhost:3000/api/auth/x/start?intent=link&lang=en"), "DISCORD");
    expect(response.headers.get("location")).toBe("http://localhost:3000/en/connexion?error=session&provider=discord");
  });

  it.each([
    // Départ anglais vers une page traduite : la page anglaise.
    ["/en/regles/simple?x=1", "/en/regles/simple?x=1"],
    // Départ anglais vers une route pas encore traduite : la française.
    ["/en/admin/signalements", "/admin/signalements"],
    // Départ anglais vers une fiche d'équipe (traduite au lot 9) : l'anglaise.
    ["/en/equipes/4", "/en/equipes/4"],
    // Départ français : français.
    ["/regles", "/regles"],
    // Destination trafiquée dans le cookie : refiltrée.
    ["/en//exemple.invalid", "/tournois"],
  ])("ouvre la session et suit la destination scellée %s", async (redirectTo, expected) => {
    jest.mocked(fetchGoogleUser).mockResolvedValue({ sub: "sub-1" });
    sealed(redirectTo);
    const response = await callback("GOOGLE");
    expect(response.headers.get("location")).toBe(`http://localhost:3000${expected}`);
  });

  it.each([
    ["params", "?state=x"],
    ["state", "?code=abc&state=autre"],
  ])("ramène un refus (%s) sur /en/connexion", async (kind, query) => {
    sealed("/en/tournois");
    const response = await callback("GOOGLE", query);
    expect(response.headers.get("location")).toBe(`http://localhost:3000/en/connexion?error=${kind}&provider=google`);
  });

  it("ramène un échec de l'échange sur /en/connexion", async () => {
    jest.mocked(fetchDiscordUser).mockRejectedValue(new Error("boom"));
    sealed("/en/tournois", "DISCORD");
    const response = await callback("DISCORD");
    expect(response.headers.get("location")).toBe("http://localhost:3000/en/connexion?error=oauth&provider=discord");
  });

  it("ramène un compte suspendu sur /en/connexion, l'exposé dans le même cookie", async () => {
    jest.mocked(fetchGoogleUser).mockResolvedValue({ sub: "sub-1" });
    const notice = { reference: "S-3", reason: "Faits", ground: "ACCOUNT" as const, endsAt: null };
    jest.mocked(createSession).mockRejectedValueOnce(new AccountSuspendedError(notice));
    sealed("/en/tournois");
    const response = await callback("GOOGLE");
    expect(response.headers.get("location")).toBe("http://localhost:3000/en/connexion?error=suspended&provider=google");
    expect(response.cookies.get(SUSPENSION_NOTICE_COOKIE)?.path).toBe("/");
  });

  it("sans cookie d'état, la langue n'est plus connue : le français", async () => {
    jest.mocked(consumeOAuthState).mockResolvedValue(null);
    const response = await callback("GOOGLE");
    expect(response.headers.get("location")).toBe("http://localhost:3000/connexion?error=state&provider=google");
  });
});

describe("PKCE et comparaison de l'état", () => {
  it("pkceChallenge_rfc7636Vector_matchesSpec", () => {
    // RFC 7636, annexe B.
    expect(pkceChallenge("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk")).toBe("E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM");
  });

  it("createPkceVerifier_called_returns43CharBase64url", () => {
    jest.mocked(crypto.randomBytes).mockRestore();

    expect(createPkceVerifier()).toMatch(/^[A-Za-z0-9_-]{43}$/);
  });

  it("oauthStateMatches_equal_returnsTrue", () => {
    expect(oauthStateMatches(STATE, STATE)).toBe(true);
  });

  it("oauthStateMatches_sameLengthDifferent_returnsFalse", () => {
    expect(oauthStateMatches("02".repeat(24), STATE)).toBe(false);
  });

  it("oauthStateMatches_differentLength_returnsFalse", () => {
    expect(oauthStateMatches(STATE.slice(1), STATE)).toBe(false);
  });

  it("oauthStateMatches_empty_returnsFalse", () => {
    expect(oauthStateMatches("", "")).toBe(false);
  });

  it("startOAuth_google_passesS256ChallengeOfSavedVerifier", async () => {
    await startOAuth(request("http://localhost:3000/api/auth/x/start"), "GOOGLE");

    const verifier = Buffer.alloc(24, 1).toString("base64url");
    expect(buildGoogleAuthorizationUrl).toHaveBeenCalledWith(STATE, pkceChallenge(verifier));
  });

  it("startOAuth_blizzard_sendsNoChallenge", async () => {
    await startOAuth(request("http://localhost:3000/api/auth/x/start"), "BLIZZARD");

    expect(buildBlizzardAuthorizationUrl).toHaveBeenCalledWith(STATE);
  });

  it("completeOAuth_savedVerifier_passedToFetchIdentity", async () => {
    jest.mocked(fetchDiscordUser).mockRejectedValue(new Error("stop"));
    jest.mocked(consumeOAuthState).mockResolvedValue({
      provider: "DISCORD",
      state: STATE,
      redirectTo: "/tournois",
      intent: "LOGIN",
      termsAccepted: true,
      termsAcceptedNow: false,
      localeFromPage: true,
      codeVerifier: "v".repeat(43),
    });

    await completeOAuth(request(`http://localhost:3000/api/auth/x/callback?code=abc&state=${STATE}`), "DISCORD");

    expect(fetchDiscordUser).toHaveBeenCalledWith("abc", "v".repeat(43));
  });
});

describe("aller-retour OAuth — quota par réseau (audit PQ m9)", () => {
  // Chaque départ écrit un cookie d'état et promène chez le fournisseur ;
  // chaque rappel échange un code contre un appel sortant. Un réseau qui boucle
  // dessus est arrêté, et renvoyé sur une page — jamais sur du JSON.
  const IP = "203.0.113.7";
  const fromIp = (url: string) => new NextRequest(url, { headers: { "x-forwarded-for": IP } });
  const exhaust = (rule: RateLimitRule) => {
    for (let i = 0; i < rule.limit; i += 1) consumeRateLimit(rule, IP);
  };

  afterEach(() => resetRateLimit());

  it("startOAuth_manyStartsSameNetwork_neverRateLimited", async () => {
    // Aucun plafond au départ (revue de sécurité PQ-2) : un client d'une
    // adresse partagée ne ferme plus la connexion à ses voisins.
    for (let i = 0; i < 700; i += 1) {
      await startOAuth(fromIp("http://localhost:3000/api/auth/x/start"), "GOOGLE");
    }

    const response = await startOAuth(fromIp("http://localhost:3000/api/auth/x/start"), "GOOGLE");

    expect(response.headers.get("location")).toBe("https://accounts.google.test/auth");
  });

  it("startOAuth_underNetworkQuota_sendsToProvider", async () => {
    const response = await startOAuth(fromIp("http://localhost:3000/api/auth/x/start"), "GOOGLE");

    expect(response.headers.get("location")).toBe("https://accounts.google.test/auth");
  });

  it("completeOAuth_networkQuotaExhausted_redirectsWithoutExchangingCode", async () => {
    exhaust(OAUTH_CALLBACK_RULE);
    jest.mocked(consumeOAuthState).mockResolvedValue({
      provider: "GOOGLE",
      state: STATE,
      redirectTo: "/tournois",
      intent: "LOGIN",
      termsAccepted: true,
      termsAcceptedNow: false,
      localeFromPage: true,
      codeVerifier: null,
    });

    const response = await completeOAuth(
      fromIp(`http://localhost:3000/api/auth/x/callback?code=abc&state=${STATE}`),
      "GOOGLE",
    );

    expect(fetchGoogleUser).not.toHaveBeenCalled();
    expect(createSession).not.toHaveBeenCalled();
    expect(response.headers.get("location")).toBe(
      "http://localhost:3000/connexion?error=rate_limited&provider=google",
    );
  });
  it("completeOAuth_callbacksWithoutStateCookie_doNotConsumeQuota", async () => {
    // Un retour sans cookie d'état ne coûte rien : il ne prend aucune place à
    // la salle qui partage l'adresse (revue PQ-2). Un cookie fabriqué, lui,
    // compte : voir le test suivant.
    jest.mocked(consumeOAuthState).mockResolvedValue(null);
    for (let i = 0; i < OAUTH_CALLBACK_RULE.limit; i += 1) {
      await completeOAuth(fromIp(`http://localhost:3000/api/auth/x/callback?code=abc&state=${STATE}`), "GOOGLE");
    }
    jest.mocked(consumeOAuthState).mockResolvedValue({
      provider: "GOOGLE",
      state: STATE,
      redirectTo: "/tournois",
      intent: "LOGIN",
      termsAccepted: true,
      termsAcceptedNow: false,
      localeFromPage: true,
      codeVerifier: null,
    });
    jest.mocked(fetchGoogleUser).mockRejectedValue(new OAuthCodeRejectedError("GOOGLE_TOKEN_EXCHANGE_FAILED"));

    const response = await completeOAuth(
      fromIp(`http://localhost:3000/api/auth/x/callback?code=abc&state=${STATE}`),
      "GOOGLE",
    );

    expect(fetchGoogleUser).toHaveBeenCalledTimes(1);
    expect(response.headers.get("location")).not.toContain("rate_limited");
  });
  it("completeOAuth_selfMadeStateCookie_countsLikeRealCallback", async () => {
    // Le cookie d'état n'est pas signé : un retour dont l'état correspond
    // compte, même fabriqué — c'est ce qui borne ses appels au fournisseur.
    jest.mocked(consumeOAuthState).mockResolvedValue({
      provider: "GOOGLE",
      state: STATE,
      redirectTo: "/",
      intent: "LOGIN",
      termsAccepted: false,
      termsAcceptedNow: false,
      localeFromPage: false,
      codeVerifier: null,
    });
    jest.mocked(fetchGoogleUser).mockRejectedValue(new OAuthCodeRejectedError("GOOGLE_TOKEN_EXCHANGE_FAILED"));
    for (let i = 0; i < OAUTH_CALLBACK_RULE.limit; i += 1) {
      await completeOAuth(fromIp(`http://localhost:3000/api/auth/x/callback?code=junk&state=${STATE}`), "GOOGLE");
    }
    jest.mocked(fetchGoogleUser).mockClear();

    const response = await completeOAuth(
      fromIp(`http://localhost:3000/api/auth/x/callback?code=junk&state=${STATE}`),
      "GOOGLE",
    );

    expect(fetchGoogleUser).not.toHaveBeenCalled();
    expect(response.headers.get("location")).toContain("rate_limited");
  });
});

describe("aller-retour OAuth — échecs par /56 et départs de rattachement (revue de sécurité PQ-2, cycle 2)", () => {
  const LOGIN_STATE = {
    provider: "GOOGLE" as const,
    state: STATE,
    redirectTo: "/tournois",
    intent: "LOGIN" as const,
    termsAccepted: true,
    termsAcceptedNow: false,
    localeFromPage: true,
    codeVerifier: null,
  };
  /** Un voisin du même /56 : un /64 par appel (opérateur mobile, un /64 par téléphone). */
  const neighbour = (i: number) =>
    new NextRequest(`http://localhost:3000/api/auth/x/callback?code=abc&state=${STATE}`, {
      headers: { "x-forwarded-for": `2001:db8:0:${(i % 256).toString(16)}:${Math.floor(i / 256) + 1}::1` },
    });

  beforeEach(() => {
    jest.mocked(consumeOAuthState).mockResolvedValue(LOGIN_STATE);
  });
  afterEach(() => resetRateLimit());

  it("completeOAuth_successfulExchangesSameSlash56_notRateLimited", async () => {
    jest.mocked(fetchGoogleUser).mockResolvedValue({ sub: "sub-1" });
    for (let i = 0; i < OAUTH_CALLBACK_FAILED_RULE.limit; i += 1) await completeOAuth(neighbour(i), "GOOGLE");

    const response = await completeOAuth(neighbour(OAUTH_CALLBACK_FAILED_RULE.limit), "GOOGLE");

    expect(response.headers.get("location")).not.toContain("rate_limited");
  });

  it("completeOAuth_failedExchangesSameSlash56_rateLimitedAfterLimit", async () => {
    jest.mocked(fetchGoogleUser).mockRejectedValue(new OAuthCodeRejectedError("GOOGLE_TOKEN_EXCHANGE_FAILED"));
    for (let i = 0; i < OAUTH_CALLBACK_FAILED_RULE.limit; i += 1) await completeOAuth(neighbour(i), "GOOGLE");
    jest.mocked(fetchGoogleUser).mockClear();

    const response = await completeOAuth(neighbour(OAUTH_CALLBACK_FAILED_RULE.limit), "GOOGLE");

    expect(fetchGoogleUser).not.toHaveBeenCalled();
    expect(response.headers.get("location")).toContain("rate_limited");
  });

  it("completeOAuth_missingConfiguration_doesNotCountAsFailure", async () => {
    jest.mocked(fetchGoogleUser).mockRejectedValue(new Error("Missing GOOGLE_CLIENT_SECRET"));
    for (let i = 0; i < OAUTH_CALLBACK_FAILED_RULE.limit; i += 1) await completeOAuth(neighbour(i), "GOOGLE");

    const response = await completeOAuth(neighbour(OAUTH_CALLBACK_FAILED_RULE.limit), "GOOGLE");

    expect(response.headers.get("location")).toBe("http://localhost:3000/connexion?error=not_configured&provider=google");
  });

  it("startOAuth_linkOverSessionLimit_redirectsWithTooManyRequests", async () => {
    jest.mocked(getCurrentUser).mockResolvedValue(authUser({ id: 7 }));
    for (let i = 0; i < OAUTH_LINK_START_RULE.limit; i += 1) {
      await startOAuth(new NextRequest("http://localhost:3000/api/auth/x/start?intent=link"), "GOOGLE");
    }
    jest.mocked(saveOAuthState).mockClear();

    const response = await startOAuth(new NextRequest("http://localhost:3000/api/auth/x/start?intent=link"), "GOOGLE");

    expect(saveOAuthState).not.toHaveBeenCalled();
    expect(response.headers.get("location")).toBe(
      "http://localhost:3000/profil?connection_error=TOO_MANY_REQUESTS&provider=google",
    );
  });

  it("startOAuth_linkUnderSessionLimit_sendsToProvider", async () => {
    jest.mocked(getCurrentUser).mockResolvedValue(authUser({ id: 7 }));

    const response = await startOAuth(new NextRequest("http://localhost:3000/api/auth/x/start?intent=link"), "GOOGLE");

    expect(response.headers.get("location")).toBe("https://accounts.google.test/auth");
  });
});

describe("aller-retour OAuth — pannes du fournisseur sur un /64 partagé (revue de sécurité PQ-2, cycle 4)", () => {
  // Une salle de LAN ou un campus derrière un seul /64 : une panne du
  // fournisseur pendant la rafale de connexions ne doit pas fermer la porte à
  // toute la salle une fois le fournisseur rétabli.
  const LOGIN_STATE = {
    provider: "GOOGLE" as const,
    state: STATE,
    redirectTo: "/tournois",
    intent: "LOGIN" as const,
    termsAccepted: true,
    termsAcceptedNow: false,
    localeFromPage: true,
    codeVerifier: null,
  };
  const sameRoom = (i: number) =>
    new NextRequest(`http://localhost:3000/api/auth/x/callback?code=abc&state=${STATE}`, {
      headers: { "x-forwarded-for": `2001:db8:0:1::${(i + 1).toString(16)}` },
    });

  beforeEach(() => {
    jest.mocked(consumeOAuthState).mockResolvedValue(LOGIN_STATE);
  });
  afterEach(() => resetRateLimit());

  it("completeOAuth_providerUnavailableSameSlash64_notRateLimited", async () => {
    jest.mocked(fetchGoogleUser).mockRejectedValue(new Error("GOOGLE_TOKEN_EXCHANGE_FAILED"));
    for (let i = 0; i < OAUTH_CALLBACK_FAILED_NETWORK_RULE.limit + 20; i += 1) await completeOAuth(sameRoom(i), "GOOGLE");
    jest.mocked(fetchGoogleUser).mockResolvedValue({ sub: "sub-1" });

    const response = await completeOAuth(sameRoom(999), "GOOGLE");

    expect(response.headers.get("location")).not.toContain("rate_limited");
    expect(createSession).toHaveBeenCalled();
  });

  it("completeOAuth_networkErrorSameSlash64_notRateLimited", async () => {
    jest.mocked(fetchGoogleUser).mockRejectedValue(new TypeError("fetch failed"));
    for (let i = 0; i < OAUTH_CALLBACK_FAILED_NETWORK_RULE.limit + 20; i += 1) await completeOAuth(sameRoom(i), "GOOGLE");

    const response = await completeOAuth(sameRoom(999), "GOOGLE");

    expect(response.headers.get("location")).toBe("http://localhost:3000/connexion?error=oauth&provider=google");
  });

  it("completeOAuth_codeRejectedSameSlash64_rateLimitedAfterLimit", async () => {
    jest.mocked(fetchGoogleUser).mockRejectedValue(new OAuthCodeRejectedError("GOOGLE_TOKEN_EXCHANGE_FAILED"));
    for (let i = 0; i < OAUTH_CALLBACK_FAILED_NETWORK_RULE.limit; i += 1) await completeOAuth(sameRoom(i), "GOOGLE");
    jest.mocked(fetchGoogleUser).mockClear();

    const response = await completeOAuth(sameRoom(999), "GOOGLE");

    expect(fetchGoogleUser).not.toHaveBeenCalled();
    expect(response.headers.get("location")).toContain("rate_limited");
  });
});

describe("aller-retour OAuth — fournisseur qui étrangle le site (revue de sécurité PQ-2, cycle 5)", () => {
  // Un 429 du fournisseur n'est pas compté comme un échec (aucune salle
  // fermée), mais le site cesse de l'appeler le temps de son Retry-After :
  // sinon des codes forgés, rendus, continuaient d'aller au fournisseur.
  const callback = (intent: "LOGIN" | "LINK" = "LOGIN") => {
    jest.mocked(consumeOAuthState).mockResolvedValue({
      provider: "DISCORD",
      state: STATE,
      redirectTo: "/tournois",
      intent,
      termsAccepted: true,
      termsAcceptedNow: false,
      localeFromPage: true,
      codeVerifier: null,
    });
    return completeOAuth(
      new NextRequest(`http://localhost:3000/api/auth/x/callback?code=abc&state=${STATE}`, {
        headers: { "x-forwarded-for": "2001:db8:0:1::1" },
      }),
      "DISCORD",
    );
  };

  afterEach(() => {
    resetOAuthProviderPauses();
    resetRateLimit();
  });

  it("completeOAuth_provider429_pausesProviderWithoutCalling", async () => {
    jest.mocked(fetchDiscordUser).mockRejectedValue(new OAuthProviderThrottledError("DISCORD_TOKEN_EXCHANGE_FAILED", 60_000));
    await callback();
    jest.mocked(fetchDiscordUser).mockClear();

    const response = await callback();

    expect(isOAuthProviderPaused("DISCORD")).toBe(true);
    expect(fetchDiscordUser).not.toHaveBeenCalled();
    expect(response.headers.get("location")).toBe("http://localhost:3000/connexion?error=unavailable&provider=discord");
  });

  it("completeOAuth_provider429_refundsFailureBuckets", async () => {
    jest.mocked(fetchDiscordUser).mockRejectedValue(new OAuthProviderThrottledError("DISCORD_TOKEN_EXCHANGE_FAILED", 1_000));
    await callback();

    expect(isOAuthProviderPaused("DISCORD")).toBe(true);
    expect(isOAuthProviderPaused("GOOGLE")).toBe(false);
    for (let i = 0; i < OAUTH_CALLBACK_FAILED_NETWORK_RULE.limit; i += 1) {
      expect(consumeRateLimit(OAUTH_CALLBACK_FAILED_NETWORK_RULE, "2001:db8:0:1::/64").allowed).toBe(true);
    }
  });

  it("completeOAuth_linkWhilePaused_redirectsProfileOauthFailed", async () => {
    jest.mocked(fetchDiscordUser).mockRejectedValue(new OAuthProviderThrottledError("DISCORD_TOKEN_EXCHANGE_FAILED", 60_000));
    await callback();
    jest.mocked(fetchDiscordUser).mockClear();

    const response = await callback("LINK");

    expect(fetchDiscordUser).not.toHaveBeenCalled();
    expect(response.headers.get("location")).toBe(
      "http://localhost:3000/profil?connection_error=OAUTH_FAILED&provider=discord",
    );
  });
});

describe("aller-retour OAuth — pause du fournisseur au départ (revue de sécurité PQ-2, cycle 6)", () => {
  afterEach(() => {
    resetOAuthProviderPauses();
    resetRateLimit();
  });

  it("startOAuth_providerPaused_redirectsUnavailableWithoutState", async () => {
    pauseOAuthProvider("DISCORD", 60_000);

    const response = await startOAuth(request("http://localhost:3000/api/auth/x/start"), "DISCORD");

    expect(response.headers.get("location")).toBe("http://localhost:3000/connexion?error=unavailable&provider=discord");
    expect(saveOAuthState).not.toHaveBeenCalled();
  });

  it("startOAuth_linkWhileProviderPaused_redirectsProfileOauthFailed", async () => {
    jest.mocked(getCurrentUser).mockResolvedValue(authUser({ id: 7 }));
    pauseOAuthProvider("DISCORD", 60_000);

    const response = await startOAuth(request("http://localhost:3000/api/auth/x/start?intent=link"), "DISCORD");

    expect(response.headers.get("location")).toBe(
      "http://localhost:3000/profil?connection_error=OAUTH_FAILED&provider=discord",
    );
    expect(saveOAuthState).not.toHaveBeenCalled();
  });

  it("startOAuth_otherProviderPaused_redirectsToProvider", async () => {
    pauseOAuthProvider("DISCORD", 60_000);

    const response = await startOAuth(request("http://localhost:3000/api/auth/x/start"), "GOOGLE");

    expect(response.headers.get("location")).toBe("https://accounts.google.test/auth");
  });

  it("completeOAuth_provider429OnLogin_redirectsUnavailable", async () => {
    // La requête qui reçoit le 429 annonce la même indisponibilité que la
    // pause qui suit, pas « oauth » (qui accuse le navigateur).
    jest.mocked(consumeOAuthState).mockResolvedValue({
      provider: "DISCORD",
      state: STATE,
      redirectTo: "/tournois",
      intent: "LOGIN",
      termsAccepted: true,
      termsAcceptedNow: false,
      localeFromPage: true,
      codeVerifier: null,
    });
    jest.mocked(fetchDiscordUser).mockRejectedValue(new OAuthProviderThrottledError("DISCORD_TOKEN_EXCHANGE_FAILED", 60_000));

    const response = await completeOAuth(
      request(`http://localhost:3000/api/auth/x/callback?code=abc&state=${STATE}`),
      "DISCORD",
    );

    expect(response.headers.get("location")).toBe("http://localhost:3000/connexion?error=unavailable&provider=discord");
  });
});
