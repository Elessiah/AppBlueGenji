import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";

jest.mock("@/lib/server/auth");
jest.mock("@/lib/server/teams/directory");
jest.mock("@/lib/server/teams/identity");
jest.mock("@/lib/server/teams/roster");
jest.mock("@/lib/server/ghost-teams-service");
jest.mock("@/lib/server/users/roles");

import { POST as createTeamRoute } from "@/app/api/teams/route";
import { POST as claimRoute } from "@/app/api/teams/[id]/claim/route";
import { getCurrentUser } from "@/lib/server/auth";
import { createTeam } from "@/lib/server/teams/identity";
import { claimGhostTeam, createGhostTeam } from "@/lib/server/ghost-teams-service";
import { getUserIdByPseudo } from "@/lib/server/users/roles";
import { authUser } from "../../../helpers/auth-user";
import { TERMS_VERSION } from "@/lib/shared/terms-of-use";
import { ACCOUNT_WRITE_RULE, STAFF_WRITE_RULE } from "@/lib/server/api-guard";
import { checkRateLimit, consumeRateLimit, resetRateLimit } from "@/lib/server/rate-limit";

const player = authUser({ id: 2, isAdmin: false, roles: [] });
const arbitre = authUser({ id: 3, isAdmin: false, roles: ["ARBITRE"] });
const admin = authUser({ id: 1, isAdmin: true, roles: ["ADMIN"] });

function jsonReq(body: unknown, url = "http://localhost/api/teams") {
  return new Request(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

const params = (id: string) => ({ params: Promise.resolve({ id }) });

describe("POST /api/teams — création d'équipe fantôme", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it("refuse un joueur sans permission tournois avec 403", async () => {
    jest.mocked(getCurrentUser).mockResolvedValue(player);

    const res = await createTeamRoute(jsonReq({ name: "Fantômes", ghost: true }));

    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "FORBIDDEN" });
    expect(createGhostTeam).not.toHaveBeenCalled();
    expect(createTeam).not.toHaveBeenCalled();
  });

  it("crée l'équipe fantôme pour un arbitre, sans en faire son équipe", async () => {
    jest.mocked(getCurrentUser).mockResolvedValue(arbitre);
    jest.mocked(createGhostTeam).mockResolvedValue(42);

    const res = await createTeamRoute(jsonReq({ name: "Fantômes", description: null, ghost: true }));

    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ teamId: 42, ghost: true });
    expect(createGhostTeam).toHaveBeenCalledWith("Fantômes", null, null);
    // Aucune équipe « réelle » créée : l'arbitre garde son équipe active.
    expect(createTeam).not.toHaveBeenCalled();
  });

  it("laisse le flux normal intact quand ghost n'est pas demandé", async () => {
    jest.mocked(getCurrentUser).mockResolvedValue(player);
    jest.mocked(createTeam).mockResolvedValue(11);

    const res = await createTeamRoute(jsonReq({ name: "Vraie équipe", acceptTerms: true, termsVersion: TERMS_VERSION }));

    expect(res.status).toBe(201);
    expect(createTeam).toHaveBeenCalledWith(2, "Vraie équipe", null, null);
    expect(createGhostTeam).not.toHaveBeenCalled();
  });

  it("valide le nom avant de regarder la permission", async () => {
    jest.mocked(getCurrentUser).mockResolvedValue(admin);

    const res = await createTeamRoute(jsonReq({ name: "ab", ghost: true }));

    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "INVALID_TEAM_NAME" });
    expect(createGhostTeam).not.toHaveBeenCalled();
  });
});

describe("POST /api/teams/[id]/claim", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it("rejette un visiteur anonyme avec 401", async () => {
    jest.mocked(getCurrentUser).mockResolvedValue(null);

    const res = await claimRoute(jsonReq({ pseudo: "Kery" }), params("3"));

    expect(res.status).toBe(401);
    expect(claimGhostTeam).not.toHaveBeenCalled();
  });

  it("rejette un joueur sans permission tournois avec 403", async () => {
    jest.mocked(getCurrentUser).mockResolvedValue(player);

    const res = await claimRoute(jsonReq({ pseudo: "Kery" }), params("3"));

    expect(res.status).toBe(403);
    expect(claimGhostTeam).not.toHaveBeenCalled();
  });

  it("propose l'équipe au joueur résolu par son pseudo, au nom du staff qui agit", async () => {
    jest.mocked(getCurrentUser).mockResolvedValue(admin);
    jest.mocked(getUserIdByPseudo).mockResolvedValue(9);
    jest.mocked(claimGhostTeam).mockResolvedValue("INVITED");

    const res = await claimRoute(jsonReq({ pseudo: "  Kery  " }), params("3"));

    expect(res.status).toBe(200);
    // Une invitation, pas une attribution : la réponse ne nomme pas de
    // propriétaire, le joueur n'en est un qu'une fois qu'il a accepté.
    expect(await res.json()).toEqual({ success: true, invitedUserId: 9 });
    expect(getUserIdByPseudo).toHaveBeenCalledWith("Kery");
    expect(claimGhostTeam).toHaveBeenCalledWith(3, 9, admin.id);
  });

  it("renvoie 409 si une reprise attend déjà la réponse de ce joueur", async () => {
    jest.mocked(getCurrentUser).mockResolvedValue(arbitre);
    jest.mocked(getUserIdByPseudo).mockResolvedValue(9);
    jest.mocked(claimGhostTeam).mockRejectedValue(new Error("GHOST_CLAIM_ALREADY_PROPOSED"));

    const res = await claimRoute(jsonReq({ pseudo: "Kery" }), params("3"));

    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "GHOST_CLAIM_ALREADY_PROPOSED" });
  });

  it("renvoie 404 pour un pseudo inconnu", async () => {
    jest.mocked(getCurrentUser).mockResolvedValue(admin);
    jest.mocked(getUserIdByPseudo).mockResolvedValue(null);

    const res = await claimRoute(jsonReq({ pseudo: "Inconnu" }), params("3"));

    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "USER_NOT_FOUND" });
  });

  it("renvoie 409 si l'équipe n'est pas fantôme", async () => {
    jest.mocked(getCurrentUser).mockResolvedValue(admin);
    jest.mocked(getUserIdByPseudo).mockResolvedValue(9);
    jest.mocked(claimGhostTeam).mockRejectedValue(new Error("NOT_A_GHOST_TEAM"));

    const res = await claimRoute(jsonReq({ pseudo: "Kery" }), params("3"));

    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "NOT_A_GHOST_TEAM" });
  });

  it("renvoie 409 si le joueur a déjà une équipe", async () => {
    jest.mocked(getCurrentUser).mockResolvedValue(admin);
    jest.mocked(getUserIdByPseudo).mockResolvedValue(9);
    jest.mocked(claimGhostTeam).mockRejectedValue(new Error("USER_ALREADY_IN_TEAM"));

    const res = await claimRoute(jsonReq({ pseudo: "Kery" }), params("3"));

    expect(res.status).toBe(409);
  });

  it("rejette un identifiant d'équipe invalide avec 400", async () => {
    jest.mocked(getCurrentUser).mockResolvedValue(admin);

    const res = await claimRoute(jsonReq({ pseudo: "Kery" }), params("abc"));

    expect(res.status).toBe(400);
    expect(claimGhostTeam).not.toHaveBeenCalled();
  });
});

describe("POST /api/teams/[id]/claim — seau du staff et refus codés (revue de sécurité PQ-2)", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    resetRateLimit();
  });
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it("POST_claim_nonStaff_403WithoutChargingQuota", async () => {
    jest.mocked(getCurrentUser).mockResolvedValue(player);

    await claimRoute(jsonReq({ pseudo: "Kery" }), params("3"));

    expect(checkRateLimit(STAFF_WRITE_RULE, String(player.id)).remaining).toBe(STAFF_WRITE_RULE.limit);
  });

  it("POST_claim_playerBucketExhausted_staffStillAllowed", async () => {
    jest.mocked(getCurrentUser).mockResolvedValue(arbitre);
    jest.mocked(getUserIdByPseudo).mockResolvedValue(9);
    jest.mocked(claimGhostTeam).mockResolvedValue("INVITED");
    for (let i = 0; i < ACCOUNT_WRITE_RULE.limit; i += 1) consumeRateLimit(ACCOUNT_WRITE_RULE, String(arbitre.id));

    const res = await claimRoute(jsonReq({ pseudo: "Kery" }), params("3"));

    expect(res.status).toBe(200);
  });

  it("POST_claim_staffOverStaffWriteRule_429", async () => {
    jest.mocked(getCurrentUser).mockResolvedValue(arbitre);
    for (let i = 0; i < STAFF_WRITE_RULE.limit; i += 1) consumeRateLimit(STAFF_WRITE_RULE, String(arbitre.id));

    const res = await claimRoute(jsonReq({ pseudo: "Kery" }), params("3"));

    expect(res.status).toBe(429);
    expect(claimGhostTeam).not.toHaveBeenCalled();
  });

  it("POST_claim_invalidJson_400InvalidBody", async () => {
    jest.mocked(getCurrentUser).mockResolvedValue(admin);
    const req = new Request("http://localhost/api/teams/3/claim", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{not json",
    });

    const res = await claimRoute(req, params("3"));

    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "INVALID_BODY" });
  });

  it("POST_claim_pseudoNotString_400InvalidPseudo", async () => {
    jest.mocked(getCurrentUser).mockResolvedValue(admin);

    const res = await claimRoute(jsonReq({ pseudo: 42 }), params("3"));

    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "INVALID_PSEUDO" });
  });

  it("POST_claim_unexpectedError_500TeamClaimFailedWithoutDriverMessage", async () => {
    jest.spyOn(console, "error").mockImplementation(() => undefined);
    jest.mocked(getCurrentUser).mockResolvedValue(admin);
    jest.mocked(getUserIdByPseudo).mockResolvedValue(9);
    jest.mocked(claimGhostTeam).mockRejectedValue(new Error("Duplicate entry 'x' for key 'PRIMARY'"));

    const res = await claimRoute(jsonReq({ pseudo: "Kery" }), params("3"));

    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: "TEAM_CLAIM_FAILED" });
  });
});
