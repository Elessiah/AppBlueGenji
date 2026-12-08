import { describe, expect, it } from "@jest/globals";
import { OAuthCodeRejectedError, isOAuthCodeRejected, tokenExchangeFailure } from "@/lib/server/oauth-errors";

/**
 * Seul un code refusé par le fournisseur compte comme un retour OAuth en échec
 * (revue de sécurité PQ-2, cycle 4) : une panne, un 429 ou une erreur réseau
 * ne doivent pas fermer la connexion à une salle entière.
 */
describe("tokenExchangeFailure", () => {
  it("tokenExchangeFailure_status400_returnsCodeRejectedError", () => {
    const error = tokenExchangeFailure("GOOGLE", 400);

    expect(error).toBeInstanceOf(OAuthCodeRejectedError);
    expect(error.message).toBe("GOOGLE_TOKEN_EXCHANGE_FAILED");
    expect(isOAuthCodeRejected(error)).toBe(true);
  });

  it("tokenExchangeFailure_status401_returnsCodeRejectedError", () => {
    expect(isOAuthCodeRejected(tokenExchangeFailure("DISCORD", 401))).toBe(true);
  });

  it("tokenExchangeFailure_status429_returnsPlainError", () => {
    const error = tokenExchangeFailure("DISCORD", 429);

    expect(error.message).toBe("DISCORD_TOKEN_EXCHANGE_FAILED");
    expect(isOAuthCodeRejected(error)).toBe(false);
  });

  it("tokenExchangeFailure_status500_returnsPlainError", () => {
    const error = tokenExchangeFailure("BLIZZARD", 503);

    expect(error.message).toBe("BLIZZARD_TOKEN_EXCHANGE_FAILED");
    expect(isOAuthCodeRejected(error)).toBe(false);
  });
});

describe("isOAuthCodeRejected", () => {
  it("isOAuthCodeRejected_plainErrorOrNonError_false", () => {
    expect(isOAuthCodeRejected(new Error("GOOGLE_USERINFO_FAILED"))).toBe(false);
    expect(isOAuthCodeRejected(new TypeError("fetch failed"))).toBe(false);
    expect(isOAuthCodeRejected("GOOGLE_TOKEN_EXCHANGE_FAILED")).toBe(false);
  });
});
