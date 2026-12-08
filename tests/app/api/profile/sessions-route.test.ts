import { beforeEach, describe, expect, it, jest } from "@jest/globals";

jest.mock("@/lib/server/auth");

import { DELETE, GET } from "@/app/api/profile/sessions/route";
import { countOtherSessions, currentTokenHash, getCurrentUser, revokeOtherSessions } from "@/lib/server/auth";
import { ACCOUNT_SECURITY_RULE, ACCOUNT_WRITE_RULE } from "@/lib/server/api-guard";
import { consumeRateLimit, resetRateLimit } from "@/lib/server/rate-limit";
import { authUser } from "../../../helpers/auth-user";

beforeEach(() => {
  jest.clearAllMocks();
  resetRateLimit();
  jest.mocked(currentTokenHash).mockResolvedValue("victim-session");
  jest.mocked(getCurrentUser).mockResolvedValue(authUser({ id: 7 }));
  jest.mocked(countOtherSessions).mockResolvedValue(3);
  jest.mocked(revokeOtherSessions).mockResolvedValue(3);
});

describe("/api/profile/sessions", () => {
  it("exige une session", async () => {
    jest.mocked(getCurrentUser).mockResolvedValue(null);
    expect((await GET()).status).toBe(401);
    expect((await DELETE()).status).toBe(401);
    expect(countOtherSessions).not.toHaveBeenCalled();
    expect(revokeOtherSessions).not.toHaveBeenCalled();
  });

  it("compte les autres sessions du compte connecté", async () => {
    const response = await GET();
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ otherSessions: 3 });
    expect(countOtherSessions).toHaveBeenCalledWith(7);
  });

  it("ferme les autres sessions du compte connecté", async () => {
    const response = await DELETE();
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ revoked: 3 });
    expect(revokeOtherSessions).toHaveBeenCalledWith(7);
  });

  it("rend un code nommé, jamais le message brut, sur une panne", async () => {
    const spy = jest.spyOn(console, "error").mockImplementation(() => undefined);
    jest.mocked(countOtherSessions).mockRejectedValue(new Error("Table 'x.bg_user_sessions' doesn't exist"));
    jest.mocked(revokeOtherSessions).mockRejectedValue(new Error("connect ECONNREFUSED"));

    const read = await GET();
    expect(read.status).toBe(500);
    await expect(read.json()).resolves.toEqual({ error: "SESSIONS_READ_FAILED" });
    const revoke = await DELETE();
    expect(revoke.status).toBe(500);
    await expect(revoke.json()).resolves.toEqual({ error: "SESSIONS_REVOKE_FAILED" });
    spy.mockRestore();
  });
});

describe("/api/profile/sessions — plafond par session (revue PQ-2)", () => {
  it("sessionsDelete_accountWriteExhaustedByOtherSession_stillRevokes", async () => {
    for (let i = 0; i < ACCOUNT_WRITE_RULE.limit; i += 1) consumeRateLimit(ACCOUNT_WRITE_RULE, "7");
    for (let i = 0; i < ACCOUNT_SECURITY_RULE.limit; i += 1) consumeRateLimit(ACCOUNT_SECURITY_RULE, "7:stolen-session");

    const response = await DELETE();

    expect(response.status).toBe(200);
    expect(revokeOtherSessions).toHaveBeenCalledWith(7);
  });

  it("sessionsDelete_ownSessionBucketExhausted_returns429", async () => {
    for (let i = 0; i < ACCOUNT_SECURITY_RULE.limit; i += 1) consumeRateLimit(ACCOUNT_SECURITY_RULE, "7:victim-session");

    const response = await DELETE();

    expect(response.status).toBe(429);
    expect(revokeOtherSessions).not.toHaveBeenCalled();
  });
});
