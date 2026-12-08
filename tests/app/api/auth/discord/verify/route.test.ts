import { beforeEach, describe, expect, it, jest } from "@jest/globals";

jest.mock("@/lib/server/auth");
jest.mock("@/lib/server/account-suspensions", () => {
  const actual = jest.requireActual<typeof import("@/lib/server/account-suspensions")>(
    "@/lib/server/account-suspensions",
  );
  return { ...actual, assertIdentityNotSuspended: jest.fn(async () => undefined) };
});
jest.mock("@/lib/server/users/discord-challenges", () => {
  const actual = jest.requireActual<typeof import("@/lib/server/users/discord-challenges")>(
    "@/lib/server/users/discord-challenges",
  );
  return {
    consumeDiscordLoginChallenge: jest.fn(),
    // La forme du jeton est la vraie règle : la simuler la rendrait décorative.
    isDiscordChallengeToken: actual.isDiscordChallengeToken,
  };
});
// Le plancher du refus est vérifié par l'appel, pas en attendant.
jest.mock("@/lib/server/uniform-reply", () => ({
  ...jest.requireActual<typeof import("@/lib/server/uniform-reply")>("@/lib/server/uniform-reply"),
  holdReplyUntil: jest.fn(async () => undefined),
}));
jest.mock("@/lib/server/users/sign-in", () => ({ createOrGetDiscordUser: jest.fn() }));
jest.mock("@/lib/server/users/account-locale", () => ({ recordLoginLocale: jest.fn(async () => undefined) }));

import { POST } from "@/app/api/auth/discord/verify/route";
import { createSession } from "@/lib/server/auth";
import { consumeDiscordLoginChallenge } from "@/lib/server/users/discord-challenges";
import { createOrGetDiscordUser } from "@/lib/server/users/sign-in";
import { DISCORD_CODE_VERIFY_RULE } from "@/lib/server/api-guard";
import { resetRateLimit } from "@/lib/server/rate-limit";
import { AccountSuspendedError, assertIdentityNotSuspended } from "@/lib/server/account-suspensions";
import { recordLoginLocale } from "@/lib/server/users/account-locale";
import { AccountDeletedError } from "@/lib/server/users/account-reactivation";
import { DISCORD_CODE_VERIFY_FLOOR_MS, DISCORD_CODE_VERIFY_JITTER_MS, holdReplyUntil } from "@/lib/server/uniform-reply";
import { TERMS_VERSION } from "@/lib/shared/terms-of-use";

/**
 * Le plafond de vérification, et **l'axe sur lequel il est posé**.
 *
 * La route est anonyme : un plafond porté sur le seul défi (ou compte) visé
 * désigne la **victime**, et dix codes bidon suffisent à lui fermer sa propre
 * connexion pour un quart d'heure. La clé est le couple (défi visé, IP
 * appelante) — l'attaquant ne ferme la porte qu'à lui-même. Voir
 * `docs/AUTHORIZATION_RULES.md` §1.1.
 *
 * Le défi est désigné par **un jeton imprévisible** : la demande de code ne
 * publie plus l'identifiant Discord (c'était un oracle), que la route relit du
 * défi une fois le code juste — et un numéro de ligne, séquentiel, se serait
 * deviné pour brûler les codes d'autrui.
 */

const verifyMock = jest.mocked(consumeDiscordLoginChallenge);
const createUserMock = jest.mocked(createOrGetDiscordUser);
const createSessionMock = jest.mocked(createSession);

const VICTIM_CHALLENGE = "v".repeat(32);
const OTHER_CHALLENGE = "o".repeat(32);
const VICTIM_DISCORD = "999888777666555444";
const ATTACKER_IP = "203.0.113.7";
const VICTIM_IP = "198.51.100.42";

function request(body: unknown, headers: Record<string, string> = {}) {
  return POST(
    new Request("http://localhost:3000/api/auth/discord/verify", {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: typeof body === "string" ? body : JSON.stringify(body),
    }),
  );
}

function attempt(challenge: unknown, code: string, ip: string | null = ATTACKER_IP) {
  return request({ challenge, code }, ip === null ? {} : { "x-forwarded-for": ip });
}

const exhaust = async (challenge: string, ip: string) => {
  for (let i = 0; i < DISCORD_CODE_VERIFY_RULE.limit; i += 1) {
    await attempt(challenge, "00000000", ip);
  }
};

describe("POST /api/auth/discord/verify — plafond d'énumération", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    resetRateLimit(DISCORD_CODE_VERIFY_RULE.name);
    verifyMock.mockResolvedValue(null);
    createUserMock.mockResolvedValue(42);
    createSessionMock.mockResolvedValue(undefined);
  });

  it("refuse un code faux en 401, puis coupe court en 429", async () => {
    for (let i = 0; i < DISCORD_CODE_VERIFY_RULE.limit; i += 1) {
      expect((await attempt(VICTIM_CHALLENGE, "00000000")).status).toBe(401);
    }

    const blocked = await attempt(VICTIM_CHALLENGE, "00000000");
    expect(blocked.status).toBe(429);
    expect(blocked.headers.get("Retry-After")).toBeTruthy();
  });

  it("verify_wrongCode_holdsRefusalToFloor", async () => {
    // Un jeton avec ligne se refuse après une réservation d'essai et un
    // hachage : le plancher le confond avec un jeton sans ligne.
    const res = await attempt(VICTIM_CHALLENGE, "00000000");

    expect(res.status).toBe(401);
    expect(holdReplyUntil).toHaveBeenCalledWith(expect.any(Number), DISCORD_CODE_VERIFY_FLOOR_MS, DISCORD_CODE_VERIFY_JITTER_MS);
  });

  it("verify_rightCode_doesNotHold", async () => {
    verifyMock.mockResolvedValue({ discordId: VICTIM_DISCORD, handle: "keryan" });

    await attempt(VICTIM_CHALLENGE, "4K4K4K4K");

    expect(holdReplyUntil).not.toHaveBeenCalled();
  });

  it("ne consulte plus la base une fois le plafond atteint", async () => {
    await exhaust(VICTIM_CHALLENGE, ATTACKER_IP);
    verifyMock.mockClear();

    await attempt(VICTIM_CHALLENGE, "00000000");
    expect(verifyMock).not.toHaveBeenCalled();
  });

  it("laisse la victime se connecter pendant qu'un tiers épuise son quota", async () => {
    // **Le cœur de la règle.** Sur l'axe du seul défi visé, cette ligne
    // rendait 429 : l'attaquant fermait la connexion de quelqu'un d'autre avec
    // dix requêtes non authentifiées, sans jamais rien tenter de plausible.
    await exhaust(VICTIM_CHALLENGE, ATTACKER_IP);
    verifyMock.mockResolvedValue({ discordId: VICTIM_DISCORD, handle: "keryan" });

    const res = await attempt(VICTIM_CHALLENGE, "4K4K4K4K", VICTIM_IP);

    expect(res.status).toBe(200);
    expect(createSessionMock).toHaveBeenCalledWith(42, "LOGIN_DISCORD_CODE");
  });

  it("ne rend pas un essai de plus à l'attaquant qui change de défi", async () => {
    await exhaust(VICTIM_CHALLENGE, ATTACKER_IP);

    expect((await attempt(OTHER_CHALLENGE, "00000000", ATTACKER_IP)).status).toBe(401);
    expect((await attempt(VICTIM_CHALLENGE, "00000000", ATTACKER_IP)).status).toBe(429);
  });

  it("ne plafonne pas du tout quand aucune IP n'est lisible", async () => {
    // Règle de la maison (`enforceRateLimit`) : une identité absente n'est pas
    // plafonnée. Le quota d'essais du code, lui, reste en base et ne dépend
    // d'aucun en-tête.
    for (let i = 0; i < DISCORD_CODE_VERIFY_RULE.limit * 2; i += 1) {
      expect((await attempt(VICTIM_CHALLENGE, "00000000", null)).status).toBe(401);
    }
  });

  it("laisse passer le bon code tant que le plafond n'est pas atteint", async () => {
    verifyMock.mockResolvedValue({ discordId: VICTIM_DISCORD, handle: "keryan" });
    const res = await attempt(VICTIM_CHALLENGE, "4K4K4K4K");

    expect(res.status).toBe(200);
    expect(verifyMock).toHaveBeenCalledWith(VICTIM_CHALLENGE, "4K4K4K4K", "login");
    expect(createSessionMock).toHaveBeenCalledWith(42, "LOGIN_DISCORD_CODE");
    // Sans langue envoyée (page d'avant le lot) : rien d'écrit, le compte garde la sienne (lot 9-3).
    expect(recordLoginLocale).not.toHaveBeenCalled();
  });

  it("retient la langue de la page de connexion, et n'écrit rien pour une valeur inconnue (lot 9-3)", async () => {
    verifyMock.mockResolvedValue({ discordId: VICTIM_DISCORD, handle: "keryan" });
    expect((await request({ challenge: VICTIM_CHALLENGE, code: "4K4K4K4K", locale: "en" })).status).toBe(200);
    expect(recordLoginLocale).toHaveBeenLastCalledWith(42, "en");
    expect(recordLoginLocale).toHaveBeenCalledTimes(1);
    expect((await request({ challenge: VICTIM_CHALLENGE, code: "4K4K4K4K", locale: "de" })).status).toBe(200);
    expect(recordLoginLocale).toHaveBeenCalledTimes(1);
  });

  it("ouvre le compte **du défi** et transmet le tag prouvé", async () => {
    // L'identifiant vient de la ligne du défi, jamais du client : un
    // `discordId` glissé dans le corps n'a plus aucun effet.
    verifyMock.mockResolvedValue({ discordId: VICTIM_DISCORD, handle: "keryan" });

    await request(
      { challenge: VICTIM_CHALLENGE, code: "4K4K4K4K", discordId: "111111111111111111" },
      { "x-forwarded-for": ATTACKER_IP },
    );

    // Et la porte est nommée : ce chemin-ci ne laisse **aucune** autorisation
    // d'application chez Discord, à la différence du bouton.
    expect(createUserMock).toHaveBeenCalledWith(VICTIM_DISCORD, undefined, "keryan", {
      method: "DM_CODE",
      // Aucune case cochée dans ce corps : un compte existant se connecte, un
      // compte neuf serait refusé par le service (`TERMS_REQUIRED`).
      termsAccepted: false,
      acceptedNow: false,
    });
  });

  it("ne retient l'acceptation qu'à la version en vigueur, et « dans la page » qu'avec elle", async () => {
    verifyMock.mockResolvedValue({ discordId: VICTIM_DISCORD, handle: "keryan" });
    const door = (termsAccepted: boolean, acceptedNow: boolean) => ({ method: "DM_CODE" as const, termsAccepted, acceptedNow });
    const call = (extra: Record<string, unknown>) => request({ challenge: VICTIM_CHALLENGE, code: "4K4K4K4K", ...extra });

    await call({ termsAccepted: true, termsVersion: TERMS_VERSION, termsAcceptedNow: true });
    expect(createUserMock).toHaveBeenLastCalledWith(VICTIM_DISCORD, undefined, "keryan", door(true, true));
    await call({ termsAccepted: true, termsVersion: TERMS_VERSION });
    expect(createUserMock).toHaveBeenLastCalledWith(VICTIM_DISCORD, undefined, "keryan", door(true, false));
    // Page chargée avant la nouvelle version (sans numéro, ou l'ancien) : rien n'est accepté.
    for (const stale of [{}, { termsVersion: TERMS_VERSION - 1 }, { termsVersion: String(TERMS_VERSION) }]) {
      await call({ termsAccepted: true, termsAcceptedNow: true, ...stale });
      expect(createUserMock).toHaveBeenLastCalledWith(VICTIM_DISCORD, undefined, "keryan", door(false, false));
    }
  });

  it("plafonne après la validation de forme, pas avant", async () => {
    // Un corps mal formé ne doit pas consommer le quota : sinon n'importe qui
    // épuiserait les essais d'autrui sans même tenter un code.
    for (let i = 0; i < DISCORD_CODE_VERIFY_RULE.limit * 2; i += 1) {
      expect((await attempt(VICTIM_CHALLENGE, "12")).status).toBe(400);
    }

    expect((await attempt(VICTIM_CHALLENGE, "00000000")).status).toBe(401);
  });

  it.each<[string, unknown]>([
    ["absent", undefined],
    ["numérique (l'ancien numéro de ligne)", 7],
    ["trop court", "abc"],
    ["trop long", "a".repeat(33)],
    ["hors alphabet base64url", "+".repeat(32)],
  ])("refuse un jeton de défi %s en 400, sans rien consulter", async (_label, challenge) => {
    const res = await attempt(challenge, "4K4K4K4K");

    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "INVALID_CHALLENGE" });
    expect(verifyMock).not.toHaveBeenCalled();
  });

});

describe("POST /api/auth/discord/verify — CSRF de connexion", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    resetRateLimit(DISCORD_CODE_VERIFY_RULE.name);
    verifyMock.mockResolvedValue({ discordId: VICTIM_DISCORD, handle: "keryan" });
    createUserMock.mockResolvedValue(42);
    createSessionMock.mockResolvedValue(undefined);
  });

  it("refuse le formulaire `text/plain` d'un autre site, sans ouvrir de session", async () => {
    // Le nom de champ reconstitue un JSON valide : `req.json()` l'acceptait, et
    // la victime se retrouvait connectée au compte de l'attaquant.
    const res = await request(`{"challenge":"${VICTIM_CHALLENGE}","code":"4K4K4K4K","x":"="}`, {
      "content-type": "text/plain",
      "sec-fetch-site": "cross-site",
      origin: "https://attaquant.example",
    });

    expect(res.status).toBe(403);
    expect(verifyMock).not.toHaveBeenCalled();
    expect(createSessionMock).not.toHaveBeenCalled();
  });

  it("refuse le même formulaire sur un navigateur qui ne pose aucun en-tête de provenance", async () => {
    const res = await request(`{"challenge":"${VICTIM_CHALLENGE}","code":"4K4K4K4K","x":"="}`, {
      "content-type": "text/plain",
    });

    expect(res.status).toBe(415);
    expect(createSessionMock).not.toHaveBeenCalled();
  });

  it("laisse passer la page de connexion du site", async () => {
    const res = await request(
      { challenge: VICTIM_CHALLENGE, code: "4K4K4K4K" },
      { "sec-fetch-site": "same-origin", origin: "http://localhost:3000" },
    );

    expect(res.status).toBe(200);
    expect(createSessionMock).toHaveBeenCalledWith(42, "LOGIN_DISCORD_CODE");
  });
});

describe("POST /api/auth/discord/verify — compte suspendu", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    resetRateLimit(DISCORD_CODE_VERIFY_RULE.name);
    verifyMock.mockResolvedValue({ discordId: VICTIM_DISCORD, handle: "keryan" });
    createUserMock.mockResolvedValue(42);
  });

  it("refuse en 403 et rend l'exposé de la décision dans le corps", async () => {
    // Le lecteur vient de prouver être le titulaire : l'exposé complet lui est
    // dû, seul canal qui joigne un compte sans Discord rattaché.
    const notice = { reference: "S-3", reason: "Propos haineux en match", ground: "BEHAVIOR" as const, endsAt: null };
    createSessionMock.mockRejectedValueOnce(new AccountSuspendedError(notice));

    const res = await attempt(VICTIM_CHALLENGE, "4K4K4K4K");

    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "ACCOUNT_SUSPENDED", suspension: notice });
  });

  it("refuse avant d'écrire le tag du compte suspendu", async () => {
    const notice = { reference: "S-3", reason: "Propos haineux en match", ground: "BEHAVIOR" as const, endsAt: null };
    jest.mocked(assertIdentityNotSuspended).mockRejectedValueOnce(new AccountSuspendedError(notice));

    const res = await attempt(VICTIM_CHALLENGE, "4K4K4K4K");

    expect(res.status).toBe(403);
    expect(assertIdentityNotSuspended).toHaveBeenCalledWith("DISCORD", VICTIM_DISCORD);
    expect(createUserMock).not.toHaveBeenCalled();
    expect(createSessionMock).not.toHaveBeenCalled();
  });
});

describe("POST /api/auth/discord/verify — erreur interne", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    resetRateLimit(DISCORD_CODE_VERIFY_RULE.name);
    verifyMock.mockResolvedValue({ discordId: VICTIM_DISCORD, handle: "keryan" });
    createUserMock.mockResolvedValue(42);
    jest.spyOn(console, "error").mockImplementation(() => {});
  });

  it("POST_sqlErrorSentence_returnsDiscordAuthFailed500", async () => {
    createSessionMock.mockRejectedValueOnce(new Error("connect ECONNREFUSED 127.0.0.1:3306"));

    const res = await attempt(VICTIM_CHALLENGE, "4K4K4K4K");

    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: "DISCORD_AUTH_FAILED" });
  });

  it("POST_lockWaitTimeout_returnsConcurrentUpdateRetry409", async () => {
    jest.spyOn(console, "warn").mockImplementation(() => {});
    createSessionMock.mockRejectedValueOnce(new Error("Lock wait timeout exceeded; try restarting transaction"));

    const res = await attempt(VICTIM_CHALLENGE, "4K4K4K4K");

    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "CONCURRENT_UPDATE_RETRY" });
  });

  it("POST_pepperMissing_returns503LoginUnavailable", async () => {
    verifyMock.mockRejectedValueOnce(new Error("LOGIN_CODE_PEPPER_NOT_CONFIGURED"));

    const res = await attempt(VICTIM_CHALLENGE, "4K4K4K4K");

    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: "DISCORD_LOGIN_UNAVAILABLE" });
  });

  it("POST_codeLikeError_passesCodeThrough500", async () => {
    createSessionMock.mockRejectedValueOnce(new Error("SOME_STORE_FAILURE"));

    const res = await attempt(VICTIM_CHALLENGE, "4K4K4K4K");

    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: "SOME_STORE_FAILURE" });
  });

  it("POST_reactivationWindowClosed_answers410AccountDeleted", async () => {
    createSessionMock.mockRejectedValueOnce(new AccountDeletedError());

    const res = await attempt(VICTIM_CHALLENGE, "4K4K4K4K");

    expect(res.status).toBe(410);
    expect(await res.json()).toEqual({ error: "ACCOUNT_DELETED" });
  });
});
