import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import { POST } from "@/app/api/auth/discord/request/route";
import { resolveDiscordUser, sendDiscordLoginCode } from "@/lib/server/bot-integration";
import {
  createDiscordLoginChallenge,
  decoyDiscordChallenge,
  discardDiscordChallenge,
  type DiscordChallenge,
} from "@/lib/server/users/discord-challenges";
import { resetRateLimit } from "@/lib/server/rate-limit";
import { DISCORD_CODE_REQUEST_IP_RULE, DISCORD_CODE_REQUEST_RULE } from "@/lib/server/api-guard";
import { accountLocaleForDiscordId } from "@/lib/server/users/account-locale";
import { alertLoginCodeVolume } from "@/lib/server/users/discord-code-alert";
import { DISCORD_CODE_REPLY_FLOOR_MS, DISCORD_CODE_REPLY_JITTER_MS, holdReplyUntil } from "@/lib/server/uniform-reply";

jest.mock("@/lib/server/bot-integration", () => ({
  resolveDiscordUser: jest.fn(),
  sendDiscordLoginCode: jest.fn(),
}));

jest.mock("@/lib/server/users/account-locale", () => ({
  ...jest.requireActual<typeof import("@/lib/server/users/account-locale")>("@/lib/server/users/account-locale"),
  accountLocaleForDiscordId: jest.fn(async () => null),
}));

jest.mock("@/lib/server/users/discord-challenges", () => ({
  createDiscordLoginChallenge: jest.fn(),
  decoyDiscordChallenge: jest.fn(),
  discardDiscordChallenge: jest.fn(),
}));

jest.mock("@/lib/server/users/discord-code-alert", () => ({ alertLoginCodeVolume: jest.fn() }));

// La durée plancher est vérifiée par l'appel, pas en attendant deux secondes.
jest.mock("@/lib/server/uniform-reply", () => ({
  ...jest.requireActual<typeof import("@/lib/server/uniform-reply")>("@/lib/server/uniform-reply"),
  holdReplyUntil: jest.fn(async () => undefined),
}));

/**
 * **Une seule réponse pour tout tag (D117).** Membre du serveur ou non,
 * message privé fermé ou non, plafonné ou non : `200`, un jeton de défi et une
 * expiration, à la même durée. Seuls les refus qui ne disent rien du compte
 * visé (plafond par IP, bot injoignable, plafond du site) restent visibles.
 */

const EXPIRES = new Date("2030-01-01T10:00:00.000Z");
const DECOY = { challengeToken: "d".repeat(32), expiresAt: EXPIRES };

function challenge(overrides: Partial<DiscordChallenge> = {}): DiscordChallenge {
  return { challengeId: 1, challengeToken: "t1", siteLoginCodesToday: 1, code: "7K3QX9MD", expiresAt: EXPIRES, ...overrides };
}

function buildRequest(body: Record<string, unknown>, headers: Record<string, string> = {}): Request {
  return new Request("http://localhost:3000/api/auth/discord/request", {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
}

/** Le message privé part après la réponse : laisse finir la tâche de fond. */
async function flushBackground(): Promise<void> {
  for (let i = 0; i < 5; i += 1) await new Promise((resolve) => setImmediate(resolve));
}

const commonReply = (token: string) => ({ success: true, challenge: token, expiresAt: EXPIRES.toISOString() });

describe("POST /api/auth/discord/request", () => {
  beforeEach(() => {
    jest.mocked(resolveDiscordUser).mockReset();
    jest.mocked(sendDiscordLoginCode).mockReset();
    jest.mocked(createDiscordLoginChallenge).mockReset();
    jest.mocked(discardDiscordChallenge).mockReset();
    jest.mocked(discardDiscordChallenge).mockResolvedValue();
    jest.mocked(decoyDiscordChallenge).mockReset();
    jest.mocked(decoyDiscordChallenge).mockReturnValue(DECOY);
    jest.mocked(alertLoginCodeVolume).mockReset();
    jest.mocked(holdReplyUntil).mockClear();
    jest.mocked(accountLocaleForDiscordId).mockClear();
    resetRateLimit(DISCORD_CODE_REQUEST_RULE.name);
    resetRateLimit(DISCORD_CODE_REQUEST_IP_RULE.name);
    jest.mocked(resolveDiscordUser).mockImplementation(async (handle: string) => handle);
    jest.mocked(sendDiscordLoginCode).mockResolvedValue();
  });

  it("returns 400 for an empty handle", async () => {
    const response = await POST(buildRequest({ handle: "   " }));

    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "INVALID_DISCORD_HANDLE" });
    expect(resolveDiscordUser).not.toHaveBeenCalled();
  });

  it("POST_memberHandle_returnsChallengeAndSendsInBackground", async () => {
    jest.mocked(createDiscordLoginChallenge).mockResolvedValue(challenge());

    const response = await POST(buildRequest({ discordId: "123456789012345678" }));
    await flushBackground();

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(commonReply("t1"));
    // Aucun compte rattaché à ce Discord : langue inconnue, message bilingue.
    expect(sendDiscordLoginCode).toHaveBeenCalledWith("123456789012345678", "7K3QX9MD", null, "login");
  });

  it("écrit le code dans la langue du compte déjà rattaché à ce Discord", async () => {
    jest.mocked(accountLocaleForDiscordId).mockResolvedValueOnce("en");
    jest.mocked(resolveDiscordUser).mockResolvedValue("123456789012345670");
    jest.mocked(createDiscordLoginChallenge).mockResolvedValue(challenge({ challengeToken: "t-en", code: "2223QQQQ" }));

    const response = await POST(buildRequest({ handle: "anglophone" }));
    await flushBackground();

    expect(await response.json()).toEqual(commonReply("t-en"));
    expect(sendDiscordLoginCode).toHaveBeenCalledWith("123456789012345670", "2223QQQQ", "en", "login");
  });

  it("resolves a discord tag to an id and binds the tag to the challenge", async () => {
    jest.mocked(resolveDiscordUser).mockResolvedValue("999888777666555444");
    jest.mocked(createDiscordLoginChallenge).mockResolvedValue(challenge());

    await POST(buildRequest({ handle: "keryan" }));

    expect(resolveDiscordUser).toHaveBeenCalledWith("keryan");
    expect(createDiscordLoginChallenge).toHaveBeenCalledWith("999888777666555444", "keryan", "login");
  });

  it("POST_unknownHandle_returnsDecoyWithSameShape", async () => {
    jest.mocked(resolveDiscordUser).mockRejectedValue(new Error("DISCORD_USER_NOT_FOUND"));

    const response = await POST(buildRequest({ handle: "unknown_tag" }));

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(commonReply(DECOY.challengeToken));
    expect(createDiscordLoginChallenge).not.toHaveBeenCalled();
    expect(sendDiscordLoginCode).not.toHaveBeenCalled();
  });

  it("POST_dmFails_stillReturns200AndDiscardsChallenge", async () => {
    // Le message privé fermé ne se lit pas dans la réponse ; la ligne mort-née
    // disparaît pour rendre au code d'une demande précédente sa place de dernier.
    jest.mocked(createDiscordLoginChallenge).mockResolvedValue(challenge({ challengeId: 42, challengeToken: "t42" }));
    jest.mocked(sendDiscordLoginCode).mockRejectedValue(new Error("DISCORD_DM_FAILED"));

    const response = await POST(buildRequest({ discordId: "123456789012345678" }));
    await flushBackground();

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(commonReply("t42"));
    expect(discardDiscordChallenge).toHaveBeenCalledWith(42);
  });

  it("POST_dmAndCleanupFail_noUnhandledRejection", async () => {
    jest.mocked(createDiscordLoginChallenge).mockResolvedValue(challenge({ challengeId: 42 }));
    jest.mocked(sendDiscordLoginCode).mockRejectedValue(new Error("BOT_INTERNAL_UNREACHABLE"));
    jest.mocked(discardDiscordChallenge).mockRejectedValue(new Error("ER_LOCK_WAIT_TIMEOUT"));

    const response = await POST(buildRequest({ discordId: "123456789012345678" }));
    await flushBackground();

    expect(response.status).toBe(200);
  });

  it("laisse vivre le code dont le message privé est bien parti", async () => {
    jest.mocked(createDiscordLoginChallenge).mockResolvedValue(challenge());

    await POST(buildRequest({ discordId: "123456789012345678" }));
    await flushBackground();

    expect(discardDiscordChallenge).not.toHaveBeenCalled();
  });

  it("POST_accountThrottled_returnsDecoy200NotCreated", async () => {
    jest.mocked(createDiscordLoginChallenge).mockResolvedValue(challenge());
    for (let i = 0; i < DISCORD_CODE_REQUEST_RULE.limit; i += 1) {
      await POST(buildRequest({ discordId: "123456789012345678" }));
    }

    const throttled = await POST(buildRequest({ discordId: "123456789012345678" }));

    expect(throttled.status).toBe(200);
    expect(await throttled.json()).toEqual(commonReply(DECOY.challengeToken));
    expect(createDiscordLoginChallenge).toHaveBeenCalledTimes(DISCORD_CODE_REQUEST_RULE.limit);
  });

  it("ne plafonne pas un second compte au passage", async () => {
    jest.mocked(createDiscordLoginChallenge).mockResolvedValue(challenge());
    for (let i = 0; i < DISCORD_CODE_REQUEST_RULE.limit; i += 1) {
      await POST(buildRequest({ discordId: "123456789012345678" }));
    }

    await POST(buildRequest({ discordId: "111222333444555666" }));

    expect(createDiscordLoginChallenge).toHaveBeenLastCalledWith("111222333444555666", "111222333444555666", "login");
  });

  it.each(["TOO_MANY_CODE_REQUESTS", "TOO_MANY_CODE_REQUESTS_TODAY"])(
    "POST_accountQuotaRefused_%s_returnsDecoy200",
    async (code) => {
      jest.mocked(createDiscordLoginChallenge).mockRejectedValue(new Error(code));

      const response = await POST(buildRequest({ handle: "keryan" }));

      expect(response.status).toBe(200);
      expect(await response.json()).toEqual(commonReply(DECOY.challengeToken));
      expect(sendDiscordLoginCode).not.toHaveBeenCalled();
    },
  );

  it("POST_codeQuotaRefused_accountLocaleNotRead", async () => {
    // Un refus ne doit pas dépendre de l'existence d'un compte rattaché (EF-14).
    jest.mocked(createDiscordLoginChallenge).mockRejectedValue(new Error("TOO_MANY_CODE_REQUESTS"));

    await POST(buildRequest({ discordId: "123456789012345678" }));
    await flushBackground();

    expect(accountLocaleForDiscordId).not.toHaveBeenCalled();
  });

  it("POST_sitePaused_returns503AndAlertsPaused", async () => {
    // Le plafond du site ne dit rien d'un compte : il se dit, et les boutons
    // OAuth restent ouverts.
    jest.mocked(createDiscordLoginChallenge).mockRejectedValue(new Error("DISCORD_LOGIN_CODES_PAUSED"));

    const response = await POST(buildRequest({ handle: "keryan" }));

    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: "DISCORD_LOGIN_CODES_PAUSED" });
    expect(alertLoginCodeVolume).toHaveBeenCalledWith(0, true);
  });

  it("POST_codeIssued_reportsSiteVolumeToAlert", async () => {
    jest.mocked(createDiscordLoginChallenge).mockResolvedValue(challenge({ siteLoginCodesToday: 137 }));

    await POST(buildRequest({ handle: "keryan" }));

    expect(alertLoginCodeVolume).toHaveBeenCalledWith(137, false);
  });

  it("POST_anyHandle_holdsReplyToFloor", async () => {
    jest.mocked(resolveDiscordUser).mockRejectedValue(new Error("DISCORD_USER_NOT_FOUND"));

    await POST(buildRequest({ handle: "unknown_tag" }));

    expect(holdReplyUntil).toHaveBeenCalledWith(expect.any(Number), DISCORD_CODE_REPLY_FLOOR_MS, DISCORD_CODE_REPLY_JITTER_MS);
  });

  it("POST_memberAndStranger_identicalBodies", async () => {
    jest.mocked(createDiscordLoginChallenge).mockResolvedValue(challenge({ challengeToken: DECOY.challengeToken }));
    const member = await POST(buildRequest({ handle: "membre" }));
    jest.mocked(resolveDiscordUser).mockRejectedValue(new Error("DISCORD_USER_NOT_FOUND"));
    const stranger = await POST(buildRequest({ handle: "inconnu" }));

    expect(await member.text()).toBe(await stranger.text());
  });

  it("POST_botUnreachableOnResolve_returns503", async () => {
    jest.mocked(resolveDiscordUser).mockRejectedValue(new Error("BOT_INTERNAL_UNREACHABLE"));

    const response = await POST(buildRequest({ handle: "keryan" }));

    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: "BOT_INTERNAL_UNREACHABLE" });
  });

  it("maps BOT_RESOLVE_TIMEOUT to 504", async () => {
    jest.mocked(resolveDiscordUser).mockRejectedValue(new Error("BOT_RESOLVE_TIMEOUT"));

    const response = await POST(buildRequest({ discordId: "keryan" }));

    expect(response.status).toBe(504);
    expect(await response.json()).toEqual({ error: "BOT_RESOLVE_TIMEOUT" });
  });

  it("plafonne par IP **avant** de résoudre le pseudo auprès du bot", async () => {
    jest.mocked(createDiscordLoginChallenge).mockResolvedValue(challenge());
    const fromSameIp = (handle: string) => POST(buildRequest({ handle }, { "x-forwarded-for": "203.0.113.7" }));
    // Composés en chaîne : un identifiant Discord dépasse 2^53.
    for (let i = 0; i < DISCORD_CODE_REQUEST_IP_RULE.limit; i += 1) {
      await fromSameIp(`100000000000000${String(i).padStart(3, "0")}`);
    }
    jest.mocked(resolveDiscordUser).mockClear();

    const blocked = await fromSameIp("999888777666555444");

    expect(blocked.status).toBe(429);
    expect(resolveDiscordUser).not.toHaveBeenCalled();
  });

  it("ne dit ni l'identifiant Discord ni l'existence d'un compte : pas d'oracle", async () => {
    jest.mocked(resolveDiscordUser).mockResolvedValue("123456789012345678");
    jest.mocked(createDiscordLoginChallenge).mockResolvedValue(challenge({ challengeToken: "t3" }));

    const text = await (await POST(buildRequest({ handle: "keryan" }))).text();

    expect(Object.keys(JSON.parse(text)).sort()).toEqual(["challenge", "expiresAt", "success"]);
    expect(text).not.toContain("123456789012345678");
  });

  it("refuse un formulaire venu d'un autre site, avant d'écrire à qui que ce soit", async () => {
    const response = await POST(
      new Request("http://localhost:3000/api/auth/discord/request", {
        method: "POST",
        headers: { "content-type": "text/plain", "sec-fetch-site": "cross-site" },
        body: '{"handle":"victime","x":"="}',
      }),
    );

    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ error: "CROSS_SITE_REQUEST" });
    expect(resolveDiscordUser).not.toHaveBeenCalled();
  });

  it("refuse un corps qui n'est pas déclaré en JSON", async () => {
    const response = await POST(
      new Request("http://localhost:3000/api/auth/discord/request", {
        method: "POST",
        headers: { "content-type": "text/plain" },
        body: JSON.stringify({ handle: "keryan" }),
      }),
    );

    expect(response.status).toBe(415);
    expect(resolveDiscordUser).not.toHaveBeenCalled();
  });
});
