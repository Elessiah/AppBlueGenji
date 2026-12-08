import { afterEach, describe, expect, it, jest } from "@jest/globals";
import {
  OAUTH_PROVIDER_PAUSE_DEFAULT_MS,
  OAUTH_PROVIDER_PAUSE_MAX_MS,
  OAUTH_PROVIDER_PAUSE_MIN_MS,
  OAuthCodeRejectedError,
  OAuthProviderThrottledError,
  isOAuthCodeRejected,
  isOAuthProviderPaused,
  pauseOAuthProvider,
  resetOAuthProviderPauses,
  retryAfterMsOf,
  tokenExchangeFailure,
} from "@/lib/server/oauth-errors";

/** Réponse d'un échange de jeton refusé. */
const answer = (status: number, body = "{}", headers: Record<string, string> = {}) =>
  new Response(body, { status, headers });

/**
 * Seul un code refusé par le fournisseur compte comme un retour OAuth en échec
 * (revue de sécurité PQ-2, cycles 4 et 5) : une panne, un 429, une erreur
 * réseau ou la configuration du site ne doivent pas fermer la connexion à une
 * salle entière.
 */
describe("tokenExchangeFailure", () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it("tokenExchangeFailure_status400InvalidGrant_returnsCodeRejectedError", async () => {
    const error = await tokenExchangeFailure("GOOGLE", answer(400, '{"error":"invalid_grant"}'));

    expect(error).toBeInstanceOf(OAuthCodeRejectedError);
    expect(error.message).toBe("GOOGLE_TOKEN_EXCHANGE_FAILED");
    expect(isOAuthCodeRejected(error)).toBe(true);
  });

  it("tokenExchangeFailure_status400UnreadableBody_returnsCodeRejectedError", async () => {
    const error = await tokenExchangeFailure("DISCORD", answer(400, "<html>bad request</html>"));

    expect(isOAuthCodeRejected(error)).toBe(true);
  });

  it("tokenExchangeFailure_status400InvalidClient_returnsPlainErrorAndLogs", async () => {
    const logged = jest.spyOn(console, "error").mockImplementation(() => undefined);

    const error = await tokenExchangeFailure("DISCORD", answer(400, '{"error":"invalid_client"}'));

    expect(error.message).toBe("DISCORD_TOKEN_EXCHANGE_FAILED");
    expect(isOAuthCodeRejected(error)).toBe(false);
    expect(String(logged.mock.calls[0][0])).toContain("DISCORD");
  });

  it("tokenExchangeFailure_status400UnauthorizedClient_returnsPlainError", async () => {
    jest.spyOn(console, "error").mockImplementation(() => undefined);

    const error = await tokenExchangeFailure("BLIZZARD", answer(400, '{"error":"unauthorized_client"}'));

    expect(isOAuthCodeRejected(error)).toBe(false);
  });

  it("tokenExchangeFailure_status401InvalidGrant_returnsCodeRejectedError", async () => {
    // Un 401 qui nomme une autre erreur que celle de la configuration refuse
    // bien le code (revue PQ-2, cycle 6) : sinon un fournisseur qui répond 401
    // aux codes forgés les ferait échapper aux seaux d'échecs.
    const error = await tokenExchangeFailure("BLIZZARD", answer(401, '{"error":"invalid_grant"}'));

    expect(isOAuthCodeRejected(error)).toBe(true);
  });

  it("tokenExchangeFailure_status401UnreadableBody_returnsPlainError", async () => {
    const error = await tokenExchangeFailure("DISCORD", answer(401, "<html>unauthorized</html>"));

    expect(isOAuthCodeRejected(error)).toBe(false);
  });

  it("tokenExchangeFailure_status401InvalidClient_returnsPlainErrorAndLogs", async () => {
    const logged = jest.spyOn(console, "error").mockImplementation(() => undefined);

    const error = await tokenExchangeFailure("GOOGLE", answer(401, '{"error":"invalid_client"}'));

    expect(isOAuthCodeRejected(error)).toBe(false);
    expect(logged).toHaveBeenCalledTimes(1);
  });

  it("tokenExchangeFailure_status403Html_returnsPlainError", async () => {
    // Pare-feu devant le fournisseur qui bloque l'adresse du serveur : rien à
    // reprocher au code, ne pas fermer la connexion aux salles (cycle 6).
    const error = await tokenExchangeFailure("DISCORD", answer(403, "<html>Access denied</html>"));

    expect(isOAuthCodeRejected(error)).toBe(false);
    expect(error).not.toBeInstanceOf(OAuthProviderThrottledError);
  });

  it("tokenExchangeFailure_status429_returnsThrottledErrorWithRetryAfter", async () => {
    const error = await tokenExchangeFailure("DISCORD", answer(429, "{}", { "retry-after": "30" }));

    expect(error).toBeInstanceOf(OAuthProviderThrottledError);
    expect((error as OAuthProviderThrottledError).retryAfterMs).toBe(30_000);
    expect(isOAuthCodeRejected(error)).toBe(false);
  });

  it("tokenExchangeFailure_status503_returnsPlainError", async () => {
    const error = await tokenExchangeFailure("BLIZZARD", answer(503));

    expect(error.message).toBe("BLIZZARD_TOKEN_EXCHANGE_FAILED");
    expect(isOAuthCodeRejected(error)).toBe(false);
    expect(error).not.toBeInstanceOf(OAuthProviderThrottledError);
  });
});

describe("retryAfterMsOf", () => {
  it("retryAfterMsOf_missingOrGarbage_returnsDefault", () => {
    expect(retryAfterMsOf(null)).toBe(OAUTH_PROVIDER_PAUSE_DEFAULT_MS);
    expect(retryAfterMsOf("soon")).toBe(OAUTH_PROVIDER_PAUSE_DEFAULT_MS);
  });

  it("retryAfterMsOf_missing_returnsFiveSecondDefault", () => {
    expect(retryAfterMsOf(null)).toBe(5_000);
  });

  it("retryAfterMsOf_httpDate_returnsDelta", () => {
    const now = Date.parse("2026-12-08T10:00:00Z");

    expect(retryAfterMsOf("Tue, 08 Dec 2026 10:02:00 GMT", now)).toBe(120_000);
  });

  it("retryAfterMsOf_outOfBounds_clampedToMinMax", () => {
    expect(retryAfterMsOf("0")).toBe(OAUTH_PROVIDER_PAUSE_MIN_MS);
    expect(retryAfterMsOf("99999")).toBe(OAUTH_PROVIDER_PAUSE_MAX_MS);
  });
});

describe("pauseOAuthProvider", () => {
  afterEach(() => resetOAuthProviderPauses());

  it("isOAuthProviderPaused_withinPause_trueThenFalseAfterExpiry", () => {
    pauseOAuthProvider("DISCORD", 30_000, 1_000);

    expect(isOAuthProviderPaused("DISCORD", 30_999)).toBe(true);
    expect(isOAuthProviderPaused("DISCORD", 31_000)).toBe(false);
  });

  it("pauseOAuthProvider_shorterPause_doesNotShortenCurrent", () => {
    pauseOAuthProvider("GOOGLE", 60_000, 0);
    pauseOAuthProvider("GOOGLE", 1_000, 0);

    expect(isOAuthProviderPaused("GOOGLE", 59_000)).toBe(true);
  });

  it("isOAuthProviderPaused_otherProvider_false", () => {
    pauseOAuthProvider("DISCORD", 60_000, 0);

    expect(isOAuthProviderPaused("GOOGLE", 1_000)).toBe(false);
  });
});

describe("isOAuthCodeRejected", () => {
  it("isOAuthCodeRejected_plainErrorOrNonError_false", () => {
    expect(isOAuthCodeRejected(new Error("GOOGLE_USERINFO_FAILED"))).toBe(false);
    expect(isOAuthCodeRejected(new TypeError("fetch failed"))).toBe(false);
    expect(isOAuthCodeRejected("GOOGLE_TOKEN_EXCHANGE_FAILED")).toBe(false);
  });
});
