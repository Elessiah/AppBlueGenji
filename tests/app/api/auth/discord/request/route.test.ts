import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { POST } from "@/app/api/auth/discord/request/route";
import {
  BotDeliveryUnknownError,
  assertBotReadyForLoginCode,
  resetBotReadyCache,
  resolveDiscordUser,
  sendDiscordLoginCode,
} from "@/lib/server/bot-integration";
import {
  createDiscordLoginChallenge,
  discardDiscordChallenge,
  newLoginChallengeTicket,
  siteLoginCodesPaused,
  type DiscordChallenge,
} from "@/lib/server/users/discord-challenges";
import { resetRateLimit } from "@/lib/server/rate-limit";
import {
  DISCORD_CODE_ISSUE_NETWORK_RULE,
  DISCORD_CODE_REQUEST_IP_RULE,
  DISCORD_CODE_REQUEST_RULE,
  DISCORD_CODE_TAG_SEARCH_RULE,
} from "@/lib/server/api-guard";
import {
  LOGIN_CODE_TARGET_WINDOW_MS,
  MAX_LOGIN_CODE_TARGETS_PER_NETWORK,
  admitLoginCodeTarget,
  resetLoginCodeTargets,
} from "@/lib/server/users/login-code-network-targets";
import { accountLocaleForDiscordId } from "@/lib/server/users/account-locale";
import { alertLoginCodeVolume } from "@/lib/server/users/discord-code-alert";
import { LOGIN_CODE_PEPPER_NOT_CONFIGURED, loginCodePepper } from "@/lib/server/secrets";
import { DISCORD_CODE_ISSUE_WARNING } from "@/lib/server/throttled-warning";
import { DISCORD_HANDLE_MAX_LENGTH } from "@/lib/shared/discord-code";
import {
  DISCORD_CODE_ISSUE_DB_CONCURRENCY,
  DISCORD_CODE_ISSUE_SLOT_FLOOR_MS,
  DISCORD_CODE_REPLY_FLOOR_MS,
  DISCORD_CODE_REPLY_JITTER_MS,
  holdReplyUntil,
} from "@/lib/server/uniform-reply";

jest.mock("@/lib/server/bot-integration", () => ({
  BotDeliveryUnknownError: jest.requireActual<typeof import("@/lib/server/bot-integration")>("@/lib/server/bot-integration")
    .BotDeliveryUnknownError,
  BOT_LOGIN_FETCH_TIMEOUT_MS: 3000,
  isDiscordIdHandle: jest.requireActual<typeof import("@/lib/server/bot-integration")>("@/lib/server/bot-integration")
    .isDiscordIdHandle,
  assertBotReadyForLoginCode: jest.fn(),
  resetBotReadyCache: jest.fn(),
  resolveDiscordUser: jest.fn(),
  sendDiscordLoginCode: jest.fn(),
}));

jest.mock("@/lib/server/users/account-locale", () => ({
  ...jest.requireActual<typeof import("@/lib/server/users/account-locale")>("@/lib/server/users/account-locale"),
  accountLocaleForDiscordId: jest.fn(async () => null),
}));

jest.mock("@/lib/server/users/discord-challenges", () => ({
  isDiscordChallengeToken: jest.requireActual<typeof import("@/lib/server/users/discord-challenges")>(
    "@/lib/server/users/discord-challenges",
  ).isDiscordChallengeToken,
  createDiscordLoginChallenge: jest.fn(),
  discardDiscordChallenge: jest.fn(),
  newLoginChallengeTicket: jest.fn(),
  siteLoginCodesPaused: jest.fn(),
}));

jest.mock("@/lib/server/users/discord-code-alert", () => ({ alertLoginCodeVolume: jest.fn() }));

jest.mock("@/lib/server/secrets", () => ({
  ...jest.requireActual<typeof import("@/lib/server/secrets")>("@/lib/server/secrets"),
  loginCodePepper: jest.fn(() => "p".repeat(64)),
}));

// La durée plancher est vérifiée par l'appel, pas en attendant.
jest.mock("@/lib/server/uniform-reply", () => ({
  ...jest.requireActual<typeof import("@/lib/server/uniform-reply")>("@/lib/server/uniform-reply"),
  holdReplyUntil: jest.fn(async () => undefined),
}));

/**
 * **Une seule réponse pour tout tag (D117).** La route répond avec un ticket
 * tiré d'avance, puis résout le tag après la réponse : membre du serveur ou
 * non, recherche expirée, message privé fermé ou plafonné, le statut, le corps
 * et la durée sont les mêmes. Seuls les refus qui ne disent rien du compte visé
 * (plafond par IP, poivre absent, plafond du site, bot injoignable) se voient —
 * et un bot injoignable n'est jamais annoncé « code envoyé ».
 */

const EXPIRES = new Date("2030-01-01T10:00:00.000Z");
const TICKET = { challengeToken: "k".repeat(32), expiresAt: EXPIRES };
const DISCORD_ID = "123456789012345678";

function challenge(overrides: Partial<DiscordChallenge> = {}): DiscordChallenge {
  return { challengeId: 1, challengeToken: TICKET.challengeToken, siteLoginAccountsToday: 1, code: "7K3QX9MD", expiresAt: EXPIRES, ...overrides };
}

function buildRequest(body: Record<string, unknown>, headers: Record<string, string> = {}): Request {
  return new Request("http://localhost:3000/api/auth/discord/request", {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
}

/** Le travail qui dépend du tag suit la réponse : laisse finir la tâche de fond. */
async function flushBackground(): Promise<void> {
  for (let i = 0; i < 8; i += 1) await new Promise((resolve) => setImmediate(resolve));
}

/**
 * Tient les places de la file d'émission (plancher d'emplacement) jusqu'à
 * l'appel du `release` rendu : la place se rend à l'échéance, pas à la fin de
 * la tâche.
 */
function holdIssueSlots(): () => void {
  let release: () => void = () => undefined;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  jest.mocked(holdReplyUntil).mockImplementation(async (_startedAt, floorMs) => {
    if (floorMs === DISCORD_CODE_ISSUE_SLOT_FLOOR_MS) await held;
  });
  return release;
}

/** File d'émission : places et attente (`route.ts`). */
const QUEUE_RUNNING = 16;
const QUEUE_WAITING = 32;

const COMMON_REPLY = { success: true, challenge: TICKET.challengeToken, expiresAt: EXPIRES.toISOString() };

describe("POST /api/auth/discord/request", () => {
  beforeEach(() => {
    jest.mocked(assertBotReadyForLoginCode).mockReset();
    jest.mocked(assertBotReadyForLoginCode).mockResolvedValue();
    jest.mocked(resolveDiscordUser).mockReset();
    jest.mocked(resolveDiscordUser).mockResolvedValue(DISCORD_ID);
    jest.mocked(sendDiscordLoginCode).mockReset();
    jest.mocked(sendDiscordLoginCode).mockResolvedValue();
    jest.mocked(createDiscordLoginChallenge).mockReset();
    jest.mocked(createDiscordLoginChallenge).mockResolvedValue(challenge());
    jest.mocked(discardDiscordChallenge).mockReset();
    jest.mocked(discardDiscordChallenge).mockResolvedValue();
    jest.mocked(newLoginChallengeTicket).mockReset();
    jest.mocked(newLoginChallengeTicket).mockReturnValue(TICKET);
    jest.mocked(siteLoginCodesPaused).mockReset();
    jest.mocked(siteLoginCodesPaused).mockResolvedValue(false);
    jest.mocked(loginCodePepper).mockClear();
    jest.mocked(alertLoginCodeVolume).mockReset();
    jest.mocked(holdReplyUntil).mockReset();
    jest.mocked(holdReplyUntil).mockResolvedValue();
    jest.mocked(accountLocaleForDiscordId).mockClear();
    resetRateLimit(DISCORD_CODE_REQUEST_RULE.name);
    resetRateLimit(DISCORD_CODE_REQUEST_IP_RULE.name);
    resetRateLimit(DISCORD_CODE_ISSUE_NETWORK_RULE.name);
    resetRateLimit(DISCORD_CODE_TAG_SEARCH_RULE.name);
    resetLoginCodeTargets();
    DISCORD_CODE_ISSUE_WARNING.reset();
  });

  it("POST_emptyHandle_returns400", async () => {
    const response = await POST(buildRequest({ handle: "   " }));

    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "INVALID_DISCORD_HANDLE" });
    expect(assertBotReadyForLoginCode).not.toHaveBeenCalled();
    expect(resolveDiscordUser).not.toHaveBeenCalled();
  });

  it("POST_handleAtMaxLength_accepted", async () => {
    const response = await POST(buildRequest({ handle: "a".repeat(DISCORD_HANDLE_MAX_LENGTH) }));

    expect(response.status).toBe(200);
  });

  it("POST_handleOverMaxLength_returns400NotSentToBot", async () => {
    const response = await POST(buildRequest({ handle: "a".repeat(DISCORD_HANDLE_MAX_LENGTH + 1) }));

    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "INVALID_DISCORD_HANDLE" });
    expect(assertBotReadyForLoginCode).not.toHaveBeenCalled();
  });

  it("POST_anyHandle_repliesTicketBeforeResolving", async () => {
    const response = await POST(buildRequest({ handle: "keryan" }));

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(COMMON_REPLY);
  });

  it("POST_memberHandle_createsChallengeUnderTicketToken", async () => {
    await POST(buildRequest({ handle: "keryan" }));
    await flushBackground();

    expect(resolveDiscordUser).toHaveBeenCalledWith("keryan");
    expect(createDiscordLoginChallenge).toHaveBeenCalledWith(DISCORD_ID, "keryan", "login", undefined, TICKET.challengeToken);
  });

  it("POST_memberHandle_sendsCodeBilingualWithoutAccount", async () => {
    await POST(buildRequest({ discordId: DISCORD_ID }));
    await flushBackground();

    expect(sendDiscordLoginCode).toHaveBeenCalledWith(DISCORD_ID, "7K3QX9MD", null, "login");
  });

  it("POST_linkedAccount_sendsCodeInAccountLanguage", async () => {
    jest.mocked(accountLocaleForDiscordId).mockResolvedValueOnce("en");

    await POST(buildRequest({ handle: "anglophone" }));
    await flushBackground();

    expect(sendDiscordLoginCode).toHaveBeenCalledWith(DISCORD_ID, "7K3QX9MD", "en", "login");
  });

  it("POST_unknownHandle_sameReplyNoChallenge", async () => {
    jest.mocked(resolveDiscordUser).mockRejectedValue(new Error("DISCORD_USER_NOT_FOUND"));

    const response = await POST(buildRequest({ handle: "unknown_tag" }));
    await flushBackground();

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(COMMON_REPLY);
    expect(createDiscordLoginChallenge).not.toHaveBeenCalled();
    expect(sendDiscordLoginCode).not.toHaveBeenCalled();
  });

  it("POST_resolveTimeout_sameReply200", async () => {
    // Un tag absent fait balayer tous les serveurs : l'échéance tombait surtout
    // sur lui. Elle ne se voit plus dans la réponse.
    jest.mocked(resolveDiscordUser).mockRejectedValue(new Error("BOT_RESOLVE_TIMEOUT"));

    const response = await POST(buildRequest({ handle: "slow_tag" }));
    await flushBackground();

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(COMMON_REPLY);
  });

  it("POST_dmFails_discardsChallenge", async () => {
    jest.mocked(createDiscordLoginChallenge).mockResolvedValue(challenge({ challengeId: 42 }));
    jest.mocked(sendDiscordLoginCode).mockRejectedValue(new Error("DISCORD_DM_FAILED"));

    const response = await POST(buildRequest({ discordId: DISCORD_ID }));
    await flushBackground();

    expect(response.status).toBe(200);
    expect(discardDiscordChallenge).toHaveBeenCalledWith(42);
  });

  it("POST_dmAndCleanupFail_noUnhandledRejection", async () => {
    jest.mocked(sendDiscordLoginCode).mockRejectedValue(new Error("BOT_INTERNAL_UNREACHABLE"));
    jest.mocked(discardDiscordChallenge).mockRejectedValue(new Error("ER_LOCK_WAIT_TIMEOUT"));
    const warn = jest.spyOn(console, "warn").mockImplementation(() => undefined);

    const response = await POST(buildRequest({ discordId: DISCORD_ID }));
    await flushBackground();

    expect(response.status).toBe(200);
    expect(warn).toHaveBeenCalledWith("[discord-code] code de connexion non émis : BOT_INTERNAL_UNREACHABLE");
    warn.mockRestore();
  });

  it("POST_sendBotUnreachable_forgetsBotReadyCache", async () => {
    jest.mocked(resetBotReadyCache).mockClear();
    jest.mocked(sendDiscordLoginCode).mockRejectedValue(new Error("BOT_INTERNAL_UNREACHABLE"));
    const warn = jest.spyOn(console, "warn").mockImplementation(() => undefined);

    await POST(buildRequest({ discordId: DISCORD_ID }));
    await flushBackground();

    expect(resetBotReadyCache).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });

  it("POST_sendDeliveryUnknownConnectionCut_forgetsBotReadyCache", async () => {
    jest.mocked(resetBotReadyCache).mockClear();
    jest.mocked(sendDiscordLoginCode).mockRejectedValue(new BotDeliveryUnknownError(false));
    const warn = jest.spyOn(console, "warn").mockImplementation(() => undefined);

    await POST(buildRequest({ discordId: DISCORD_ID }));
    await flushBackground();

    expect(resetBotReadyCache).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });

  it("POST_sendDeliveryUnknownTimedOut_keepsBotReadyCache", async () => {
    // Un envoi lent ne frappe qu'un membre : l'oubli trahirait son tag.
    jest.mocked(resetBotReadyCache).mockClear();
    jest.mocked(sendDiscordLoginCode).mockRejectedValue(new BotDeliveryUnknownError(true));
    const warn = jest.spyOn(console, "warn").mockImplementation(() => undefined);

    await POST(buildRequest({ discordId: DISCORD_ID }));
    await flushBackground();

    expect(resetBotReadyCache).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  it("POST_resolveTimeoutCode_keepsBotReadyCache", async () => {
    jest.mocked(resetBotReadyCache).mockClear();
    jest.mocked(resolveDiscordUser).mockRejectedValue(new Error("BOT_RESOLVE_TIMEOUT"));
    const warn = jest.spyOn(console, "warn").mockImplementation(() => undefined);

    await POST(buildRequest({ handle: "slow_tag" }));
    await flushBackground();

    expect(resetBotReadyCache).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  it("POST_dmFailed_keepsBotReadyCache", async () => {
    jest.mocked(resetBotReadyCache).mockClear();
    jest.mocked(sendDiscordLoginCode).mockRejectedValue(new Error("DISCORD_DM_FAILED"));

    await POST(buildRequest({ discordId: DISCORD_ID }));
    await flushBackground();

    expect(resetBotReadyCache).not.toHaveBeenCalled();
  });

  it("POST_dmSent_keepsChallenge", async () => {
    await POST(buildRequest({ discordId: DISCORD_ID }));
    await flushBackground();

    expect(discardDiscordChallenge).not.toHaveBeenCalled();
  });

  it("POST_accountThrottled_sameReplyNoChallenge", async () => {
    for (let i = 0; i < DISCORD_CODE_REQUEST_RULE.limit; i += 1) {
      await POST(buildRequest({ discordId: DISCORD_ID }));
    }
    await flushBackground();

    const throttled = await POST(buildRequest({ discordId: DISCORD_ID }));
    await flushBackground();

    expect(throttled.status).toBe(200);
    expect(await throttled.json()).toEqual(COMMON_REPLY);
    expect(createDiscordLoginChallenge).toHaveBeenCalledTimes(DISCORD_CODE_REQUEST_RULE.limit);
  });

  it.each(["TOO_MANY_CODE_REQUESTS", "TOO_MANY_CODE_REQUESTS_TODAY"])(
    "POST_accountQuotaRefused_%s_sameReplyNoSend",
    async (code) => {
      jest.mocked(createDiscordLoginChallenge).mockRejectedValue(new Error(code));

      const response = await POST(buildRequest({ handle: "keryan" }));
      await flushBackground();

      expect(response.status).toBe(200);
      expect(await response.json()).toEqual(COMMON_REPLY);
      expect(sendDiscordLoginCode).not.toHaveBeenCalled();
    },
  );

  it("POST_accountQuotaRefused_accountLocaleNotRead", async () => {
    jest.mocked(createDiscordLoginChallenge).mockRejectedValue(new Error("TOO_MANY_CODE_REQUESTS"));

    await POST(buildRequest({ discordId: DISCORD_ID }));
    await flushBackground();

    expect(accountLocaleForDiscordId).not.toHaveBeenCalled();
  });

  it("POST_capReachedUnderLock_sameReplyAndAlertsPaused", async () => {
    jest.mocked(createDiscordLoginChallenge).mockRejectedValue(new Error("DISCORD_LOGIN_CODES_PAUSED"));

    const response = await POST(buildRequest({ handle: "keryan" }));
    await flushBackground();

    expect(response.status).toBe(200);
    expect(alertLoginCodeVolume).toHaveBeenCalledWith(0, true);
  });

  it("POST_codeIssued_reportsSiteAccountsToAlert", async () => {
    jest.mocked(createDiscordLoginChallenge).mockResolvedValue(challenge({ siteLoginAccountsToday: 137 }));

    await POST(buildRequest({ handle: "keryan" }));
    await flushBackground();

    expect(alertLoginCodeVolume).toHaveBeenCalledWith(137, false);
  });

  it("POST_sitePaused_returns503BeforeAskingBot", async () => {
    jest.mocked(siteLoginCodesPaused).mockResolvedValue(true);

    const response = await POST(buildRequest({ handle: "keryan" }));

    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: "DISCORD_LOGIN_CODES_PAUSED" });
    expect(alertLoginCodeVolume).toHaveBeenCalledWith(0, true);
    expect(assertBotReadyForLoginCode).not.toHaveBeenCalled();
    expect(resolveDiscordUser).not.toHaveBeenCalled();
  });

  it("POST_pepperMissing_returns503Unavailable", async () => {
    jest.mocked(loginCodePepper).mockImplementationOnce(() => {
      throw new Error(LOGIN_CODE_PEPPER_NOT_CONFIGURED);
    });

    const response = await POST(buildRequest({ handle: "keryan" }));

    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: "DISCORD_LOGIN_UNAVAILABLE" });
    expect(resolveDiscordUser).not.toHaveBeenCalled();
  });

  it("POST_botUnreachable_returns503NotSent", async () => {
    jest.mocked(assertBotReadyForLoginCode).mockRejectedValue(new Error("BOT_INTERNAL_UNREACHABLE"));

    const response = await POST(buildRequest({ handle: "keryan" }));
    await flushBackground();

    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: "BOT_INTERNAL_UNREACHABLE" });
    expect(resolveDiscordUser).not.toHaveBeenCalled();
  });

  it("POST_numericIdBotDown_returns503NotSent", async () => {
    // Un identifiant numérique ne passait pas par le bot avant la réponse :
    // bot arrêté, l'écran disait « envoyé ».
    jest.mocked(assertBotReadyForLoginCode).mockRejectedValue(new Error("BOT_INTERNAL_UNREACHABLE"));

    const response = await POST(buildRequest({ discordId: DISCORD_ID }));

    expect(response.status).toBe(503);
    expect(createDiscordLoginChallenge).not.toHaveBeenCalled();
  });

  it("POST_botRefusesToken_returns500", async () => {
    jest.mocked(assertBotReadyForLoginCode).mockRejectedValue(new Error("BOT_INTERNAL_UNAUTHORIZED"));

    const response = await POST(buildRequest({ handle: "keryan" }));

    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: "BOT_INTERNAL_UNAUTHORIZED" });
  });

  it("POST_memberAndStranger_identicalReplies", async () => {
    const member = await POST(buildRequest({ handle: "membre" }));
    jest.mocked(resolveDiscordUser).mockRejectedValue(new Error("DISCORD_USER_NOT_FOUND"));
    const stranger = await POST(buildRequest({ handle: "inconnu" }));
    await flushBackground();

    expect(stranger.status).toBe(member.status);
    expect(await member.text()).toBe(await stranger.text());
  });

  it("POST_anyHandle_holdsReplyToFloor", async () => {
    await POST(buildRequest({ handle: "keryan" }));

    expect(holdReplyUntil).toHaveBeenCalledWith(expect.any(Number), DISCORD_CODE_REPLY_FLOOR_MS, DISCORD_CODE_REPLY_JITTER_MS);
  });

  it("POST_ipThrottled_returns429BeforeAskingBot", async () => {
    const fromSameIp = (handle: string) => POST(buildRequest({ handle }, { "x-forwarded-for": "203.0.113.7" }));
    // Composés en chaîne : un identifiant Discord dépasse 2^53.
    for (let i = 0; i < DISCORD_CODE_REQUEST_IP_RULE.limit; i += 1) {
      await fromSameIp(`100000000000000${String(i).padStart(3, "0")}`);
    }
    await flushBackground();
    jest.mocked(assertBotReadyForLoginCode).mockClear();
    jest.mocked(resolveDiscordUser).mockClear();

    const blocked = await fromSameIp("999888777666555444");

    expect(blocked.status).toBe(429);
    expect(assertBotReadyForLoginCode).not.toHaveBeenCalled();
    expect(resolveDiscordUser).not.toHaveBeenCalled();
  });

  it("POST_reply_carriesNoDiscordId", async () => {
    const text = await (await POST(buildRequest({ handle: "keryan" }))).text();
    await flushBackground();

    expect(Object.keys(JSON.parse(text)).sort()).toEqual(["challenge", "expiresAt", "success"]);
    expect(text).not.toContain(DISCORD_ID);
  });

  it("POST_crossSiteForm_returns403", async () => {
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

  it("POST_nonJsonBody_returns415", async () => {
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
  it("POST_sendTimesOut_keepsChallengeAndLogsSendTimeout", async () => {
    // Le bot a pu écrire puis répondre trop tard : effacer le défi ferait
    // refuser le code que le joueur a peut-être reçu.
    jest.mocked(createDiscordLoginChallenge).mockResolvedValue(challenge({ challengeId: 42 }));
    jest.mocked(sendDiscordLoginCode).mockRejectedValue(new BotDeliveryUnknownError());
    const warn = jest.spyOn(console, "warn").mockImplementation(() => undefined);

    const response = await POST(buildRequest({ discordId: DISCORD_ID }));
    await flushBackground();

    expect(response.status).toBe(200);
    expect(discardDiscordChallenge).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledWith("[discord-code] code de connexion non émis : BOT_SEND_TIMEOUT");
    warn.mockRestore();
  });

  it("POST_resolveTimeout_loggedWithoutHandle", async () => {
    jest.mocked(resolveDiscordUser).mockRejectedValue(new Error("BOT_RESOLVE_TIMEOUT"));
    const warn = jest.spyOn(console, "warn").mockImplementation(() => undefined);

    await POST(buildRequest({ handle: "slow_tag" }));
    await flushBackground();

    expect(warn).toHaveBeenCalledWith("[discord-code] code de connexion non émis : BOT_RESOLVE_TIMEOUT");
    expect(warn.mock.calls.flat().join(" ")).not.toContain("slow_tag");
    warn.mockRestore();
  });

  it("POST_issueQueueFull_returns503BusyAndLogsOnce", async () => {
    // Seize émissions en cours, trente-deux en attente : la suivante n'est
    // pas lancée, et le dire (503, même code pour tout tag) plutôt
    // qu'« envoyé » ; la ligne de journal n'est écrite qu'une fois par minute.
    const release = holdIssueSlots();
    const warn = jest.spyOn(console, "warn").mockImplementation(() => undefined);
    // Identifiants numériques : la file se remplit sans toucher au budget de
    // recherches par tag (DISCORD_CODE_TAG_SEARCH_RULE).
    for (let i = 0; i < QUEUE_RUNNING + QUEUE_WAITING; i += 1) {
      await POST(buildRequest({ handle: `${100_000 + i}` }, { "x-forwarded-for": `198.51.100.${i + 1}` }));
    }
    await flushBackground();

    const overflow = await POST(buildRequest({ handle: "de_trop" }, { "x-forwarded-for": "198.51.100.200" }));
    const overflowUnknown = await POST(buildRequest({ handle: "inconnu_total" }, { "x-forwarded-for": "198.51.100.201" }));

    expect(overflow.status).toBe(503);
    expect(await overflow.json()).toEqual({ error: "DISCORD_LOGIN_BUSY" });
    expect(overflowUnknown.status).toBe(503);
    expect(await overflowUnknown.json()).toEqual({ error: "DISCORD_LOGIN_BUSY" });
    expect(warn).toHaveBeenCalledWith("[discord-code] code de connexion non émis : ISSUE_QUEUE_FULL");
    expect(warn.mock.calls.filter(([line]) => String(line).includes("ISSUE_QUEUE_FULL"))).toHaveLength(1);
    expect(resolveDiscordUser).not.toHaveBeenCalledWith("de_trop");
    release();
    for (let i = 0; i < 20; i += 1) await flushBackground();
    warn.mockRestore();
  });

  it("POST_networkShareExhausted_returns429BusyWithRetryAfter", async () => {
    // Douze émissions admises par réseau et par minute : la treizième est
    // refusée (429, ne dépend que de l'appelant), une autre adresse reste servie.
    const fromIp = (handle: string, ip: string) => POST(buildRequest({ handle }, { "x-forwarded-for": ip }));
    for (let i = 0; i < DISCORD_CODE_ISSUE_NETWORK_RULE.limit; i += 1) {
      expect((await fromIp(`tag_${i}`, "203.0.113.50")).status).toBe(200);
    }

    const refused = await fromIp("tag_12", "203.0.113.50");
    const otherIp = await fromIp("tag_13", "203.0.113.51");

    expect(refused.status).toBe(429);
    expect(await refused.json()).toEqual({ error: "DISCORD_LOGIN_BUSY" });
    expect(Number(refused.headers.get("Retry-After"))).toBeGreaterThanOrEqual(1);
    expect(refused.headers.get("Cache-Control")).toBe("no-store");
    expect(otherIp.status).toBe(200);
    await flushBackground();
  });

  it("POST_networkShare_notFreedWhenTasksFinish", async () => {
    // Comptée dans le temps, la part ne se libère pas à la fin des tâches :
    // l'instant de la libération dirait si le tag visé était membre (D117).
    for (let i = 0; i < DISCORD_CODE_ISSUE_NETWORK_RULE.limit; i += 1) {
      await POST(buildRequest({ handle: `tag_${i}` }, { "x-forwarded-for": "203.0.113.60" }));
    }
    for (let i = 0; i < 20; i += 1) await flushBackground();

    const afterTasks = await POST(buildRequest({ handle: "tag_12" }, { "x-forwarded-for": "203.0.113.60" }));

    expect(afterTasks.status).toBe(429);
    expect(await afterTasks.json()).toEqual({ error: "DISCORD_LOGIN_BUSY" });
  });

  it("POST_networkShare_rotatingIpv6Addresses_countedTogether", async () => {
    // Un hôte IPv6 tire une adresse neuve à chaque requête dans son /64 :
    // toutes comptent pour la même part.
    for (let i = 0; i < DISCORD_CODE_ISSUE_NETWORK_RULE.limit; i += 1) {
      expect((await POST(buildRequest({ handle: `v6_${i}` }, { "x-forwarded-for": `2001:db8:5:6::${i + 1}` }))).status).toBe(200);
    }

    const rotated = await POST(buildRequest({ handle: "v6_12" }, { "x-forwarded-for": "2001:db8:5:6::ffff" }));

    expect(rotated.status).toBe(429);
    expect(await rotated.json()).toEqual({ error: "DISCORD_LOGIN_BUSY" });
    await flushBackground();
  });

  it("POST_ipv6SameSlash64_sharesIpRule429", async () => {
    // Le plafond par IP lui aussi porte sur le /64 : changer d'adresse dans
    // son préfixe ne rouvre rien.
    for (let i = 0; i < DISCORD_CODE_REQUEST_IP_RULE.limit; i += 1) {
      await POST(buildRequest({ handle: `v6ip_${i}` }, { "x-forwarded-for": `2001:db8:9:9::${(i + 1).toString(16)}` }));
    }
    await flushBackground();
    jest.mocked(assertBotReadyForLoginCode).mockClear();

    const rotated = await POST(buildRequest({ handle: "v6ip_last" }, { "x-forwarded-for": "2001:db8:9:9:abcd::1" }));

    expect(rotated.status).toBe(429);
    expect(await rotated.json()).toEqual({ error: "TOO_MANY_REQUESTS" });
    expect(assertBotReadyForLoginCode).not.toHaveBeenCalled();
  });

  it("POST_noReadableIp_sharesOneNetworkShare", async () => {
    // Sans adresse lisible, toutes les demandes partagent une seule part : un
    // appelant seul ne remplit pas la file commune.
    for (let i = 0; i < DISCORD_CODE_ISSUE_NETWORK_RULE.limit; i += 1) {
      expect((await POST(buildRequest({ handle: `anon_${i}` }))).status).toBe(200);
    }

    const refused = await POST(buildRequest({ handle: "anon_12" }));

    expect(refused.status).toBe(429);
    expect(await refused.json()).toEqual({ error: "DISCORD_LOGIN_BUSY" });
    await flushBackground();
  });

  it("POST_queueFull_refundsNetworkShare", async () => {
    // Une demande refusée faute de place dans la file commune ne coûte rien
    // à la part de son réseau.
    const release = holdIssueSlots();
    const warn = jest.spyOn(console, "warn").mockImplementation(() => undefined);
    // Identifiants numériques : la file se remplit sans toucher au budget de
    // recherches par tag (DISCORD_CODE_TAG_SEARCH_RULE).
    for (let i = 0; i < QUEUE_RUNNING + QUEUE_WAITING; i += 1) {
      await POST(buildRequest({ handle: `${100_000 + i}` }, { "x-forwarded-for": `198.51.100.${i + 1}` }));
    }
    await flushBackground();
    const busy = await POST(buildRequest({ handle: "refuse" }, { "x-forwarded-for": "192.0.2.9" }));
    release();
    for (let i = 0; i < 40; i += 1) await flushBackground();

    const statuses: number[] = [];
    for (let i = 0; i < DISCORD_CODE_ISSUE_NETWORK_RULE.limit; i += 1) {
      statuses.push((await POST(buildRequest({ handle: `ensuite_${i}` }, { "x-forwarded-for": "192.0.2.9" }))).status);
    }

    expect(busy.status).toBe(503);
    expect(statuses).toEqual(Array.from({ length: DISCORD_CODE_ISSUE_NETWORK_RULE.limit }, () => 200));
    await flushBackground();
    warn.mockRestore();
  });

  it("POST_backgroundTask_holdsSlotToFloor", async () => {
    await POST(buildRequest({ handle: "keryan" }));
    await flushBackground();

    expect(holdReplyUntil).toHaveBeenCalledWith(expect.any(Number), DISCORD_CODE_ISSUE_SLOT_FLOOR_MS);
  });

  it("POST_networkTargetsExceeded_returns429NetworkLimitBeforeResolving", async () => {
    // Part de cibles du réseau pleine : refus dit tel quel (ne dépend que de
    // l'appelant), avant toute résolution — rien n'est demandé au bot.
    for (let i = 0; i < MAX_LOGIN_CODE_TARGETS_PER_NETWORK; i += 1) admitLoginCodeTarget("203.0.113.70", `tag_${i}`);

    const response = await POST(buildRequest({ handle: "victime_46" }, { "x-forwarded-for": "203.0.113.70" }));
    await flushBackground();

    expect(response.status).toBe(429);
    expect(await response.json()).toEqual({ error: "DISCORD_LOGIN_NETWORK_LIMIT" });
    expect(Number(response.headers.get("Retry-After"))).toBeGreaterThan(LOGIN_CODE_TARGET_WINDOW_MS / 1000 - 60);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(resolveDiscordUser).not.toHaveBeenCalled();
  });

  it("POST_networkTargetsExceeded_refundsIssueShare", async () => {
    // Refusée par la part de demandes, la demande ne coûte rien à la part
    // d'émissions par minute du réseau : un renvoi passe encore ensuite.
    const first = await POST(buildRequest({ handle: "keryan" }, { "x-forwarded-for": "203.0.113.72" }));
    const { challenge: previousChallenge } = (await first.json()) as { challenge: string };
    for (let i = 1; i < MAX_LOGIN_CODE_TARGETS_PER_NETWORK; i += 1) admitLoginCodeTarget("203.0.113.72", `tag_${i}`);
    for (let i = 0; i < DISCORD_CODE_ISSUE_NETWORK_RULE.limit; i += 1) {
      await POST(buildRequest({ handle: `nouveau_${i}` }, { "x-forwarded-for": "203.0.113.72" }));
    }

    const resend = await POST(buildRequest({ handle: "keryan", previousChallenge }, { "x-forwarded-for": "203.0.113.72" }));

    expect(resend.status).toBe(200);
    await flushBackground();
  });

  it("POST_unknownHandle_consumesTargetShareLikeMember", async () => {
    // Un tag inconnu coûte une place comme un membre : le remplissage de la
    // part ne dit rien de l'appartenance (D117).
    jest.mocked(resolveDiscordUser).mockRejectedValue(new Error("DISCORD_USER_NOT_FOUND"));
    for (let i = 0; i < MAX_LOGIN_CODE_TARGETS_PER_NETWORK - 1; i += 1) admitLoginCodeTarget("203.0.113.73", `tag_${i}`);
    await POST(buildRequest({ handle: "inconnu" }, { "x-forwarded-for": "203.0.113.73" }));
    await flushBackground();

    const next = await POST(buildRequest({ handle: "membre" }, { "x-forwarded-for": "203.0.113.73" }));

    expect(next.status).toBe(429);
    expect(await next.json()).toEqual({ error: "DISCORD_LOGIN_NETWORK_LIMIT" });
  });

  it("POST_sameHandleAgainWithoutChallengeWhenFull_returns429", async () => {
    // Pas d'exemption pour un tag déjà demandé depuis ce réseau : un voisin
    // ne lit pas, part pleine, quels tags ont été demandés.
    await POST(buildRequest({ handle: "keryan" }, { "x-forwarded-for": "203.0.113.71" }));
    for (let i = 1; i < MAX_LOGIN_CODE_TARGETS_PER_NETWORK; i += 1) admitLoginCodeTarget("203.0.113.71", `tag_${i}`);

    const response = await POST(buildRequest({ handle: "@Keryan" }, { "x-forwarded-for": "203.0.113.71" }));
    await flushBackground();

    expect(response.status).toBe(429);
    expect(await response.json()).toEqual({ error: "DISCORD_LOGIN_NETWORK_LIMIT" });
  });

  it("POST_resendWithPreviousChallengeWhenFull_served", async () => {
    // Le renvoi par qui a demandé le code (jeton rendu à l'appui) reprend sa place.
    const first = await POST(buildRequest({ handle: "keryan" }, { "x-forwarded-for": "203.0.113.74" }));
    const { challenge: previousChallenge } = (await first.json()) as { challenge: string };
    for (let i = 1; i < MAX_LOGIN_CODE_TARGETS_PER_NETWORK; i += 1) admitLoginCodeTarget("203.0.113.74", `tag_${i}`);

    const response = await POST(buildRequest({ handle: "@Keryan", previousChallenge }, { "x-forwarded-for": "203.0.113.74" }));
    await flushBackground();

    expect(response.status).toBe(200);
    expect(createDiscordLoginChallenge).toHaveBeenCalledWith(DISCORD_ID, "@Keryan", "login", undefined, TICKET.challengeToken);
  });

  it("POST_malformedPreviousChallenge_takesNewPlace", async () => {
    for (let i = 0; i < MAX_LOGIN_CODE_TARGETS_PER_NETWORK; i += 1) admitLoginCodeTarget("203.0.113.75", `tag_${i}`);

    const response = await POST(buildRequest({ handle: "tag_0", previousChallenge: 42 }, { "x-forwarded-for": "203.0.113.75" }));

    expect(response.status).toBe(429);
  });

  it("POST_queueFull_releasesTargetPlace", async () => {
    // Une demande refusée faute de place dans la file ne coûte pas de cible.
    const release = holdIssueSlots();
    const warn = jest.spyOn(console, "warn").mockImplementation(() => undefined);
    // Identifiants numériques : la file se remplit sans toucher au budget de
    // recherches par tag (DISCORD_CODE_TAG_SEARCH_RULE).
    for (let i = 0; i < QUEUE_RUNNING + QUEUE_WAITING; i += 1) {
      await POST(buildRequest({ handle: `${100_000 + i}` }, { "x-forwarded-for": `198.51.100.${i + 1}` }));
    }
    for (let i = 0; i < MAX_LOGIN_CODE_TARGETS_PER_NETWORK - 1; i += 1) admitLoginCodeTarget("192.0.2.10", `tag_${i}`);
    const busy = await POST(buildRequest({ handle: "refuse" }, { "x-forwarded-for": "192.0.2.10" }));
    release();
    for (let i = 0; i < 40; i += 1) await flushBackground();

    const after = await POST(buildRequest({ handle: "autre" }, { "x-forwarded-for": "192.0.2.10" }));

    expect(busy.status).toBe(503);
    expect(after.status).toBe(200);
    await flushBackground();
    warn.mockRestore();
  });

  it("POST_ipv6OtherSlash64SameSlash56_sharesIpRule429", async () => {
    // Un abonné reçoit un /56 : changer de /64 dans son préfixe ne rouvre rien.
    for (let i = 0; i < DISCORD_CODE_REQUEST_IP_RULE.limit; i += 1) {
      await POST(buildRequest({ handle: `v6_${i}` }, { "x-forwarded-for": `2001:db8:7:4${(i % 256).toString(16).padStart(2, "0")}::1` }));
    }
    await flushBackground();

    const rotated = await POST(buildRequest({ handle: "v6_last" }, { "x-forwarded-for": "2001:db8:7:4ff::abcd" }));
    const otherSubscriber = await POST(buildRequest({ handle: "v6_other" }, { "x-forwarded-for": "2001:db8:7:500::1" }));

    expect(rotated.status).toBe(429);
    expect(await rotated.json()).toEqual({ error: "TOO_MANY_REQUESTS" });
    expect(otherSubscriber.status).toBe(200);
    await flushBackground();
  });

  it("POST_slotHeldToFloor_evenWhileTaskStillRunning", async () => {
    // La place se rend à l'échéance, pas à la fin de la tâche : une recherche
    // encore en cours ne la retient pas au-delà (D117).
    let finish: (id: string) => void = (_id: string) => undefined;
    jest.mocked(resolveDiscordUser).mockReturnValue(
      new Promise<string>((resolve) => {
        finish = resolve;
      }),
    );

    await POST(buildRequest({ handle: "lent" }));
    await flushBackground();

    expect(holdReplyUntil).toHaveBeenCalledWith(expect.any(Number), DISCORD_CODE_ISSUE_SLOT_FLOOR_MS);
    // Laisse finir la tâche : elle ne reste pas comptée hors file.
    finish(DISCORD_ID);
    await flushBackground();
  });

  it("POST_noReadableIpInProduction_returns503UnavailableAndLogs", async () => {
    // Relais mal réglé : une part commune fermerait la porte à tous sous un
    // message faux ; la demande est refusée telle quelle, sans résolution.
    const env = process.env as Record<string, string | undefined>;
    const previous = env.NODE_ENV;
    env.NODE_ENV = "production";
    const warn = jest.spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      const response = await POST(buildRequest({ handle: "sans_adresse" }));
      await flushBackground();

      expect(response.status).toBe(503);
      expect(await response.json()).toEqual({ error: "DISCORD_LOGIN_UNAVAILABLE" });
      expect(resolveDiscordUser).not.toHaveBeenCalled();
      expect(warn).toHaveBeenCalledWith("[discord-code] code de connexion non émis : UNATTRIBUTED_NETWORK");
    } finally {
      env.NODE_ENV = previous;
      warn.mockRestore();
    }
  });

  it("POST_noReadableIpOutsideProduction_noUnattributedLine", async () => {
    const warn = jest.spyOn(console, "warn").mockImplementation(() => undefined);

    await POST(buildRequest({ handle: "sans_adresse" }));
    await flushBackground();

    expect(warn.mock.calls.flat().join(" ")).not.toContain("UNATTRIBUTED_NETWORK");
    warn.mockRestore();
  });

  it("POST_unexpectedIssueFailure_writesOnlyTheThrottledLine", async () => {
    // Un échec imprévu de l'émission ne laisse **pas** une ligne par demande :
    // seule celle, plafonnée, d'ISSUE_WARNING, avec le code technique.
    jest.mocked(resolveDiscordUser).mockRejectedValue(Object.assign(new Error("connect failed"), { code: "ECONNREFUSED" }));
    const warn = jest.spyOn(console, "warn").mockImplementation(() => undefined);
    const error = jest.spyOn(console, "error").mockImplementation(() => undefined);

    for (let i = 0; i < 3; i += 1) {
      await POST(buildRequest({ handle: `panne_${i}` }));
      await flushBackground();
    }

    expect(error).not.toHaveBeenCalled();
    expect(warn.mock.calls.filter(([line]) => String(line).includes("FAILED_TO_SEND_CODE (ECONNREFUSED)"))).toHaveLength(1);
    expect(warn.mock.calls.flat().join(" ")).not.toContain("panne_");
    warn.mockRestore();
    error.mockRestore();
  });

  describe("budget de recherches par tag du site (DISCORD_CODE_TAG_SEARCH_RULE)", () => {
    /** Épuise le budget de la minute, chaque tag venu d'un réseau distinct. */
    async function exhaustTagSearches(): Promise<void> {
      for (let i = 0; i < DISCORD_CODE_TAG_SEARCH_RULE.limit; i += 1) {
        await POST(buildRequest({ handle: `tag_${i}` }, { "x-forwarded-for": `198.51.102.${i + 1}` }));
      }
      await flushBackground();
    }

    it("POST_tagSearchBudgetExhausted_returns503BusyWithoutQueueing", async () => {
      const warn = jest.spyOn(console, "warn").mockImplementation(() => undefined);
      await exhaustTagSearches();

      const refused = await POST(buildRequest({ handle: "un_de_trop" }, { "x-forwarded-for": "192.0.2.30" }));
      await flushBackground();

      expect(refused.status).toBe(503);
      expect(await refused.json()).toEqual({ error: "DISCORD_LOGIN_BUSY" });
      expect(resolveDiscordUser).not.toHaveBeenCalledWith("un_de_trop");
      expect(warn).toHaveBeenCalledWith("[discord-code] code de connexion non émis : TAG_SEARCH_BUDGET_FULL");
      warn.mockRestore();
    });

    it("POST_tagSearchBudgetExhausted_refundsNetworkShareAndTarget", async () => {
      const warn = jest.spyOn(console, "warn").mockImplementation(() => undefined);
      await exhaustTagSearches();
      await POST(buildRequest({ handle: "un_de_trop" }, { "x-forwarded-for": "192.0.2.31" }));
      resetRateLimit(DISCORD_CODE_TAG_SEARCH_RULE.name);

      const statuses: number[] = [];
      for (let i = 0; i < DISCORD_CODE_ISSUE_NETWORK_RULE.limit; i += 1) {
        statuses.push((await POST(buildRequest({ handle: `ensuite_${i}` }, { "x-forwarded-for": "192.0.2.31" }))).status);
      }
      await flushBackground();

      expect(statuses).toEqual(Array.from({ length: DISCORD_CODE_ISSUE_NETWORK_RULE.limit }, () => 200));
      warn.mockRestore();
    });

    it("POST_tagSearchBudgetExhausted_numericIdStillAccepted", async () => {
      const warn = jest.spyOn(console, "warn").mockImplementation(() => undefined);
      await exhaustTagSearches();

      const response = await POST(buildRequest({ handle: DISCORD_ID }, { "x-forwarded-for": "192.0.2.32" }));
      await flushBackground();

      expect(response.status).toBe(200);
      expect(await response.json()).toEqual(COMMON_REPLY);
      warn.mockRestore();
    });
  });

  describe("travail en base des émissions (DISCORD_CODE_ISSUE_DB_CONCURRENCY)", () => {
    /** Un identifiant Discord distinct par demande : le plafond par compte ne s'en mêle pas. */
    function distinctAccounts(): void {
      jest.mocked(resolveDiscordUser).mockImplementation(async (handle: string) => `9000000000000${handle.replace(/\D/g, "").padStart(5, "0")}`);
    }

    /** Une demande par réseau distinct, tâche de fond comprise. */
    async function requestFromNetwork(i: number): Promise<Response> {
      // Identifiant numérique : hors du budget de recherches par tag.
      const response = await POST(buildRequest({ handle: `${10_000 + i}` }, { "x-forwarded-for": `198.51.101.${i + 1}` }));
      await flushBackground();
      return response;
    }

    /** Travail bloqué jusqu'à la fin du test : la borne du module ne reste pas prise d'un test à l'autre. */
    let unblock: () => void = () => undefined;
    function blocked<T>(): Promise<T> {
      return new Promise<T>((_resolve, reject) => {
        const previous = unblock;
        unblock = () => {
          previous();
          reject(new Error("TEST_UNBLOCKED"));
        };
      });
    }

    afterEach(async () => {
      jest.useRealTimers();
      unblock();
      unblock = () => undefined;
      const warn = jest.spyOn(console, "warn").mockImplementation(() => undefined);
      for (let i = 0; i < 4; i += 1) await flushBackground();
      warn.mockRestore();
    });

    it("POST_slowTasks_neverRefusedForTag", async () => {
      // Des émissions bloquées en base ne font refuser aucune demande : le
      // statut ne dépend pas de ce que les tâches précédentes ont touché.
      distinctAccounts();
      jest.mocked(createDiscordLoginChallenge).mockReturnValue(blocked<DiscordChallenge>());
      const warn = jest.spyOn(console, "warn").mockImplementation(() => undefined);
      for (let i = 0; i < 40; i += 1) await requestFromNetwork(i);

      const next = await POST(buildRequest({ handle: "suivant" }, { "x-forwarded-for": "192.0.2.50" }));

      expect(next.status).toBe(200);
      expect(await next.json()).toEqual(COMMON_REPLY);
      warn.mockRestore();
    });

    it("POST_dbGateFullPastDeadline_warnsStalledWritesNothing", async () => {
      jest.useFakeTimers({ doNotFake: ["setImmediate", "nextTick"] });
      distinctAccounts();
      jest.mocked(createDiscordLoginChallenge).mockReturnValue(blocked<DiscordChallenge>());
      const warn = jest.spyOn(console, "warn").mockImplementation(() => undefined);
      for (let i = 0; i <= DISCORD_CODE_ISSUE_DB_CONCURRENCY; i += 1) await requestFromNetwork(i);

      jest.advanceTimersByTime(DISCORD_CODE_ISSUE_SLOT_FLOOR_MS);
      await flushBackground();

      expect(createDiscordLoginChallenge).toHaveBeenCalledTimes(DISCORD_CODE_ISSUE_DB_CONCURRENCY);
      expect(sendDiscordLoginCode).not.toHaveBeenCalled();
      expect(warn.mock.calls.flat().join(" ")).toContain("ISSUE_DB_STALLED");
      warn.mockRestore();
    });

    it("POST_dbGateFullUntilSendWouldOverrunSlot_warnsStalled", async () => {
      // La place en base doit laisser le temps d'un envoi dans l'emplacement :
      // l'échéance de la borne tombe 3 s (BOT_LOGIN_FETCH_TIMEOUT_MS) avant lui.
      jest.useFakeTimers({ doNotFake: ["setImmediate", "nextTick"] });
      distinctAccounts();
      jest.mocked(createDiscordLoginChallenge).mockReturnValue(blocked<DiscordChallenge>());
      const warn = jest.spyOn(console, "warn").mockImplementation(() => undefined);
      for (let i = 0; i <= DISCORD_CODE_ISSUE_DB_CONCURRENCY; i += 1) await requestFromNetwork(i);

      jest.advanceTimersByTime(DISCORD_CODE_ISSUE_SLOT_FLOOR_MS - 3000);
      await flushBackground();

      expect(warn.mock.calls.flat().join(" ")).toContain("ISSUE_DB_STALLED");
      warn.mockRestore();
    });

    it("POST_dbGateStalled_refundsAccountQuota", async () => {
      // Rien n'est parti : la demande n'use pas le quota du compte visé, qui
      // reçoit ensuite ses DISCORD_CODE_REQUEST_RULE.limit codes.
      jest.useFakeTimers({ doNotFake: ["setImmediate", "nextTick"] });
      jest.mocked(resolveDiscordUser).mockResolvedValue(DISCORD_ID);
      jest.mocked(createDiscordLoginChallenge).mockReturnValue(blocked<DiscordChallenge>());
      const warn = jest.spyOn(console, "warn").mockImplementation(() => undefined);
      for (let i = 0; i < DISCORD_CODE_ISSUE_DB_CONCURRENCY; i += 1) {
        await POST(buildRequest({ handle: `${20_000 + i}` }, { "x-forwarded-for": `198.51.103.${i + 1}` }));
        await flushBackground();
        resetRateLimit(DISCORD_CODE_REQUEST_RULE.name);
      }
      await requestFromNetwork(99);
      jest.advanceTimersByTime(DISCORD_CODE_ISSUE_SLOT_FLOOR_MS);
      await flushBackground();
      unblock();
      for (let i = 0; i < 4; i += 1) await flushBackground();
      jest.mocked(createDiscordLoginChallenge).mockReset().mockResolvedValue(challenge());

      for (let i = 0; i < DISCORD_CODE_REQUEST_RULE.limit; i += 1) await requestFromNetwork(100 + i);

      expect(warn.mock.calls.flat().join(" ")).toContain("ISSUE_DB_STALLED");
      expect(createDiscordLoginChallenge).toHaveBeenCalledTimes(DISCORD_CODE_REQUEST_RULE.limit);
      warn.mockRestore();
    });

    it("POST_challengeCreationThrows_gateReleased", async () => {
      distinctAccounts();
      jest.mocked(createDiscordLoginChallenge).mockRejectedValue(new Error("ER_LOCK_WAIT_TIMEOUT"));
      const warn = jest.spyOn(console, "warn").mockImplementation(() => undefined);

      for (let i = 0; i <= DISCORD_CODE_ISSUE_DB_CONCURRENCY; i += 1) await requestFromNetwork(i);

      expect(createDiscordLoginChallenge).toHaveBeenCalledTimes(DISCORD_CODE_ISSUE_DB_CONCURRENCY + 1);
      warn.mockRestore();
    });

    it("POST_sendSlow_doesNotHoldDbGate", async () => {
      distinctAccounts();
      jest.mocked(sendDiscordLoginCode).mockReturnValue(blocked<void>());

      for (let i = 0; i <= DISCORD_CODE_ISSUE_DB_CONCURRENCY; i += 1) await requestFromNetwork(i);

      expect(createDiscordLoginChallenge).toHaveBeenCalledTimes(DISCORD_CODE_ISSUE_DB_CONCURRENCY + 1);
      expect(sendDiscordLoginCode).toHaveBeenCalledTimes(DISCORD_CODE_ISSUE_DB_CONCURRENCY + 1);
    });
  });
});
