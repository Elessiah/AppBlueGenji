import { beforeEach, describe, expect, it, jest } from "@jest/globals";

jest.mock("@/lib/server/auth");
jest.mock("@/lib/server/users/account-deletion-request");
jest.mock("@/lib/server/users/full-profile");
jest.mock("@/lib/server/users/profile-update");

import { GET } from "@/app/api/profile/deletion/route";
import { DELETE } from "@/app/api/profile/route";
import { getCurrentUser } from "@/lib/server/auth";
import { clearSession, currentTokenHash, expireSessionCookies } from "@/lib/server/auth";
import { ACCOUNT_WRITE_RULE } from "@/lib/server/api-guard";
import { consumeRateLimit, resetRateLimit } from "@/lib/server/rate-limit";
import { requestAccountDeletion, getAccountDeletionRequestPlan } from "@/lib/server/users/account-deletion-request";
import { authUser } from "../../../helpers/auth-user";

/** La date de suppression définitive que rend la demande. */
const FINAL_AT = "2026-12-05T10:00:00.000Z";

/**
 * Les deux bouts du geste : la route qui **annonce** ce que la suppression
 * ferait, et celle qui la fait et **rend le plan appliqué**.
 *
 * Le second n'est pas une redite du premier : rien n'interdit qu'un tournoi
 * soit créé entre l'annonce et le clic, et c'est l'écriture qui fait foi — d'où
 * un plan renvoyé par la réponse plutôt que repris de l'aperçu.
 *
 * Les deux rendent le **motif** avec le mode : « anonymisé » ne dit pas au
 * joueur ce qui retient sa ligne, et la phrase qu'il lira en dépend.
 */
const modeMock = getAccountDeletionRequestPlan as jest.MockedFunction<typeof getAccountDeletionRequestPlan>;
const deleteMock = requestAccountDeletion as jest.MockedFunction<typeof requestAccountDeletion>;

/** Le DELETE de la modale : son corps porte le motif que la confirmation a annoncé. */
function deleteRequest(body?: unknown): Request {
  if (body === undefined) return new Request("http://localhost/api/profile", { method: "DELETE" });
  return new Request("http://localhost/api/profile", {
    method: "DELETE",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  jest.clearAllMocks();
  resetRateLimit();
  jest.mocked(currentTokenHash).mockResolvedValue("victim-session");
  jest.mocked(getCurrentUser).mockResolvedValue(authUser({ id: 7, roles: [] }));
  jest.mocked(clearSession).mockResolvedValue(undefined);
});

describe("GET /api/profile/deletion", () => {
  it("annonce l'effacement complet, sans motif de conservation", async () => {
    modeMock.mockResolvedValue({ mode: "ERASE", reason: null });

    const response = await GET();

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ mode: "ERASE", reason: null });
  });

  it("annonce l'anonymisation **et** ce qui retient la ligne", async () => {
    modeMock.mockResolvedValue({ mode: "ANONYMIZE", reason: "OWNED_TEAMS" });

    expect(await GET().then((r) => r.json())).toMatchObject({
      mode: "ANONYMIZE",
      reason: "OWNED_TEAMS",
    });
  });

  it("refuse l'appel anonyme sans rien interroger", async () => {
    jest.mocked(getCurrentUser).mockResolvedValue(null);

    expect((await GET()).status).toBe(401);
    expect(modeMock).not.toHaveBeenCalled();
  });
});

describe("DELETE /api/profile", () => {
  it("rend le plan que l'écriture a réellement appliqué", async () => {
    deleteMock.mockResolvedValue({ mode: "ERASE", reason: null, finalAt: FINAL_AT });

    const payload = await DELETE(deleteRequest()).then((r) => r.json());

    expect(payload).toMatchObject({ deleted: true, mode: "ERASE", reason: null });
  });

  it("rend le motif quand la ligne est retenue", async () => {
    deleteMock.mockResolvedValue({ mode: "ANONYMIZE", reason: "ORGANIZED_TOURNAMENTS", finalAt: FINAL_AT });

    const payload = await DELETE(deleteRequest()).then((r) => r.json());

    expect(payload).toMatchObject({ mode: "ANONYMIZE", reason: "ORGANIZED_TOURNAMENTS" });
  });

  it("ferme la session dans les deux cas", async () => {
    deleteMock.mockResolvedValue({ mode: "ANONYMIZE", reason: "TOURNAMENTS", finalAt: FINAL_AT });

    await DELETE(deleteRequest());

    expect(clearSession).toHaveBeenCalled();
    // `clearSession` expire déjà le cookie : pas de second Set-Cookie.
    expect(expireSessionCookies).not.toHaveBeenCalled();
  });

  it("une panne en fermant la session après coup ne change pas la suppression faite en échec", async () => {
    const log = jest.spyOn(console, "error").mockImplementation(() => undefined);
    deleteMock.mockResolvedValue({ mode: "ERASE", reason: null, finalAt: FINAL_AT });
    jest.mocked(clearSession).mockRejectedValue(new Error("Connection lost: The server closed the connection."));

    const res = await DELETE(deleteRequest());

    expect(res.status).toBe(200);
    const payload = await res.json();
    expect(payload).toEqual({ deleted: true, mode: "ERASE", reason: null, finalAt: FINAL_AT });
    // Le message interne reste au journal, jamais dans la réponse.
    expect(JSON.stringify(payload)).not.toContain("Connection lost");
    expect(log).toHaveBeenCalled();
    // Le cookie part quand même : seule l'écriture en base a échoué.
    expect(expireSessionCookies).toHaveBeenCalledTimes(1);
    log.mockRestore();
  });

  it("refuse l'appel anonyme sans rien écrire", async () => {
    jest.mocked(getCurrentUser).mockResolvedValue(null);

    expect((await DELETE(deleteRequest())).status).toBe(401);
    expect(deleteMock).not.toHaveBeenCalled();
  });
});

describe("DELETE /api/profile — aucun message interne ne sort", () => {
  it.each(["ACCOUNT_STILL_REFERENCED", "LAST_ADMIN_ACCOUNT", "USER_NOT_FOUND"])("rend le refus nommé %s tel quel", async (code) => {
    jest.mocked(getCurrentUser).mockResolvedValue(authUser({ id: 42 }));
    jest.mocked(requestAccountDeletion).mockRejectedValue(new Error(code));
    const res = await DELETE(deleteRequest());
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: code });
  });

  it("remplace le message d'une panne par le code générique", async () => {
    const log = jest.spyOn(console, "error").mockImplementation(() => undefined);
    jest.mocked(getCurrentUser).mockResolvedValue(authUser({ id: 42 }));
    jest.mocked(requestAccountDeletion).mockRejectedValue(
      new Error("Deadlock found when trying to get lock; try restarting transaction"),
    );
    const res = await DELETE(deleteRequest());
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "ACCOUNT_DELETE_FAILED" });
    expect(log).toHaveBeenCalled();
    log.mockRestore();
  });
});

describe("DELETE /api/profile — motif confirmé par la modale (EF-62)", () => {
  it("DELETE_planChanged_returns409Code", async () => {
    deleteMock.mockRejectedValue(new Error("ACCOUNT_DELETION_PLAN_CHANGED"));

    const res = await DELETE(deleteRequest({ confirmedReason: null }));

    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "ACCOUNT_DELETION_PLAN_CHANGED" });
    expect(clearSession).not.toHaveBeenCalled();
  });

  it("DELETE_bodyWithReason_passesConfirmedReason", async () => {
    deleteMock.mockResolvedValue({ mode: "ANONYMIZE", reason: "OWNED_TEAMS", finalAt: FINAL_AT });

    await DELETE(deleteRequest({ confirmedReason: "OWNED_TEAMS" }));

    expect(deleteMock).toHaveBeenCalledWith(7, { confirmedReason: "OWNED_TEAMS" });
  });

  it("DELETE_bodyWithUnknownReason_passesNoOption", async () => {
    deleteMock.mockResolvedValue({ mode: "ERASE", reason: null, finalAt: FINAL_AT });

    await DELETE(deleteRequest({ confirmedReason: "X" }));

    expect(deleteMock).toHaveBeenCalledWith(7, {});
  });
});

describe("DELETE /api/profile — hors du seau commun (revue PQ-2)", () => {
  it("profileDelete_accountWriteExhausted_stillRequestsDeletion", async () => {
    for (let i = 0; i < ACCOUNT_WRITE_RULE.limit; i += 1) consumeRateLimit(ACCOUNT_WRITE_RULE, "7");
    deleteMock.mockResolvedValue({ mode: "ERASE", reason: null, finalAt: FINAL_AT });

    const response = await DELETE(deleteRequest());

    expect(response.status).toBe(200);
    expect(deleteMock).toHaveBeenCalledWith(7, {});
  });
});
