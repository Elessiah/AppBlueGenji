import { beforeEach, describe, expect, it, jest } from "@jest/globals";

jest.mock("@/lib/server/auth");
jest.mock("@/lib/server/account-identities");

import { currentTokenHash, getCurrentUser, revokeOtherSessions } from "@/lib/server/auth";
import { ACCOUNT_WRITE_RULE } from "@/lib/server/api-guard";
import { consumeRateLimit, resetRateLimit } from "@/lib/server/rate-limit";
import { listAccountConnections, unlinkOAuthIdentity } from "@/lib/server/account-identities";
import { GET } from "@/app/api/profile/connections/route";
import { DELETE } from "@/app/api/profile/connections/[provider]/route";
import { authUser } from "../../../helpers/auth-user";

/**
 * **La route dit la même chose que le bouton.**
 *
 * Le refus qui compte — « c'est ton dernier moyen de connexion » — est décidé
 * par le module pur, celui-là même qui met une phrase à la place du bouton sur
 * `/profil`. Ce qui reste à la route : garder l'accès, refuser un segment d'URL
 * inconnu, et traduire en HTTP. Le **409** de `LAST_CONNECTION` n'est pas un
 * détail : la demande est légitime et l'appelant est chez lui (un 403 dirait le
 * contraire), c'est l'état du compte qui s'y oppose.
 */

const params = (provider: string) => ({ params: Promise.resolve({ provider }) });

beforeEach(() => {
  jest.clearAllMocks();
  resetRateLimit();
  jest.mocked(currentTokenHash).mockResolvedValue("victim-session");
  jest.mocked(getCurrentUser).mockResolvedValue(authUser({ id: 7 }));
  jest.mocked(listAccountConnections).mockResolvedValue([]);
  jest.mocked(unlinkOAuthIdentity).mockResolvedValue(undefined);
  jest.mocked(revokeOtherSessions).mockResolvedValue(2);
});

describe("GET /api/profile/connections", () => {
  it("refuse un visiteur sans session", async () => {
    jest.mocked(getCurrentUser).mockResolvedValue(null);

    const response = await GET();

    expect(response.status).toBe(401);
    expect(listAccountConnections).not.toHaveBeenCalled();
  });

  it("rend la liste du compte connecté", async () => {
    jest.mocked(listAccountConnections).mockResolvedValue([
      { provider: "DISCORD", linked: true, handle: "nova", method: "OAUTH" },
    ]);

    const response = await GET();

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      connections: [{ provider: "DISCORD", linked: true, handle: "nova", method: "OAUTH" }],
    });
    expect(listAccountConnections).toHaveBeenCalledWith(7);
  });

  it("rend 404 sur un compte introuvable", async () => {
    jest.mocked(listAccountConnections).mockRejectedValue(new Error("PROFILE_NOT_FOUND"));

    const response = await GET();

    expect(response.status).toBe(404);
  });
});

describe("DELETE /api/profile/connections/[provider]", () => {
  it("refuse un visiteur sans session", async () => {
    jest.mocked(getCurrentUser).mockResolvedValue(null);

    const response = await DELETE(new Request("http://x"), params("discord"));

    expect(response.status).toBe(401);
    expect(unlinkOAuthIdentity).not.toHaveBeenCalled();
  });

  it("refuse un segment d'URL inconnu, sans rien toucher", async () => {
    const response = await DELETE(new Request("http://x"), params("facebook"));

    expect(response.status).toBe(404);
    await expect(response.json()).resolves.toEqual({ error: "UNKNOWN_PROVIDER" });
    expect(unlinkOAuthIdentity).not.toHaveBeenCalled();
  });

  it("traduit le segment en fournisseur et détache", async () => {
    const response = await DELETE(new Request("http://x"), params("blizzard"));

    expect(response.status).toBe(200);
    expect(unlinkOAuthIdentity).toHaveBeenCalledWith(7, "BLIZZARD");
  });

  it("ferme les autres sessions du compte une fois la porte détachée", async () => {
    const response = await DELETE(new Request("http://x"), params("google"));

    expect(response.status).toBe(200);
    expect(revokeOtherSessions).toHaveBeenCalledWith(7);
    expect(jest.mocked(revokeOtherSessions).mock.invocationCallOrder[0]).toBeGreaterThan(
      jest.mocked(unlinkOAuthIdentity).mock.invocationCallOrder[0],
    );
    await expect(response.json()).resolves.toEqual({ success: true, revokedSessions: 2 });
  });

  it("ne ferme aucune session quand le retrait est refusé", async () => {
    jest.mocked(unlinkOAuthIdentity).mockRejectedValue(new Error("LAST_CONNECTION"));

    await DELETE(new Request("http://x"), params("discord"));

    expect(revokeOtherSessions).not.toHaveBeenCalled();
  });

  it("n'annonce pas raté un retrait acquis quand la fermeture des sessions échoue", async () => {
    jest.mocked(revokeOtherSessions).mockRejectedValue(new Error("ECONNRESET"));
    const spy = jest.spyOn(console, "error").mockImplementation(() => undefined);

    const response = await DELETE(new Request("http://x"), params("google"));

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ success: true, revokedSessions: null });
    spy.mockRestore();
  });

  it("rend **409** sur le dernier moyen de connexion", async () => {
    jest.mocked(unlinkOAuthIdentity).mockRejectedValue(new Error("LAST_CONNECTION"));

    const response = await DELETE(new Request("http://x"), params("discord"));

    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toEqual({ error: "LAST_CONNECTION" });
  });

  it("rend 404 sur une porte qui n'était pas rattachée", async () => {
    jest.mocked(unlinkOAuthIdentity).mockRejectedValue(new Error("NOT_LINKED"));

    const response = await DELETE(new Request("http://x"), params("google"));

    expect(response.status).toBe(404);
  });

  it("rend 500 sur une panne inattendue", async () => {
    jest.mocked(unlinkOAuthIdentity).mockRejectedValue(new Error("ER_LOCK_DEADLOCK"));

    const response = await DELETE(new Request("http://x"), params("google"));

    expect(response.status).toBe(500);
  });
});

describe("connexions — erreurs du service réduites à un code", () => {
  beforeEach(() => {
    jest.spyOn(console, "error").mockImplementation(() => {});
    jest.spyOn(console, "warn").mockImplementation(() => {});
  });

  it("GET_driverSentence_returnsFallbackCode500", async () => {
    jest.mocked(listAccountConnections).mockRejectedValue(new Error("connect ECONNREFUSED 127.0.0.1:3306"));

    const response = await GET();

    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: "CONNECTIONS_LOAD_FAILED" });
  });

  it("DELETE_driverSentence_returnsFallbackCode500", async () => {
    jest.mocked(unlinkOAuthIdentity).mockRejectedValue(new Error("Duplicate entry 'x' for key 'y'"));

    const response = await DELETE(new Request("http://localhost/api/profile/connections/google"), params("google"));

    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: "CONNECTION_UNLINK_FAILED" });
  });

  it("DELETE_deadlock_returnsConcurrentUpdateRetry409", async () => {
    jest.mocked(unlinkOAuthIdentity).mockRejectedValue(
      new Error("Deadlock found when trying to get lock; try restarting transaction"),
    );

    const response = await DELETE(new Request("http://localhost/api/profile/connections/google"), params("google"));

    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: "CONCURRENT_UPDATE_RETRY" });
  });
});

describe("DELETE /api/profile/connections/[provider] — hors du seau commun (revue PQ-2)", () => {
  it("connectionsDelete_accountWriteExhausted_stillUnlinks", async () => {
    for (let i = 0; i < ACCOUNT_WRITE_RULE.limit; i += 1) consumeRateLimit(ACCOUNT_WRITE_RULE, "7");

    const response = await DELETE(new Request("http://localhost/api/profile/connections/discord", { method: "DELETE" }), params("discord"));

    expect(response.status).toBe(200);
    expect(unlinkOAuthIdentity).toHaveBeenCalledWith(7, "DISCORD");
  });
});
