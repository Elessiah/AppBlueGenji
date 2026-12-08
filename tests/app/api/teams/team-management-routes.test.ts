import { beforeEach, describe, expect, it, jest } from "@jest/globals";

jest.mock("@/lib/server/auth");
jest.mock("@/lib/server/teams/detail");
jest.mock("@/lib/server/teams/directory");
jest.mock("@/lib/server/teams/dissolution");
jest.mock("@/lib/server/teams/identity");
jest.mock("@/lib/server/teams/invitations");
jest.mock("@/lib/server/teams/roster");
jest.mock("@/lib/server/ghost-teams-service");
jest.mock("@/lib/server/solo-entries-service");
jest.mock("@/lib/server/api-guard", () => {
  const actual = jest.requireActual<typeof import("@/lib/server/api-guard")>("@/lib/server/api-guard");
  return { ...actual, enforceRateLimit: jest.fn(actual.enforceRateLimit) };
});

import { POST as membersPost, DELETE as membersDelete, PATCH as membersPatch } from "@/app/api/teams/[id]/members/route";
import { GET as invitationsGet, POST as invitationsPost } from "@/app/api/teams/[id]/invitations/route";
import { DELETE as invitationDelete } from "@/app/api/invitations/[id]/route";
import { PATCH as teamPatch } from "@/app/api/teams/[id]/route";
import { POST as teamCreate } from "@/app/api/teams/route";
import { POST as transferPost } from "@/app/api/teams/[id]/transfer-ownership/route";
import { PUT as myRolesPut } from "@/app/api/teams/[id]/my-roles/route";
import { POST as leavePost } from "@/app/api/teams/[id]/leave/route";
import { NextResponse } from "next/server";
import { ACCOUNT_WRITE_RULE, STAFF_WRITE_RULE, TEAM_OWN_ROLES_WRITE_RULE, enforceRateLimit } from "@/lib/server/api-guard";
import { consumeRateLimit, resetRateLimit } from "@/lib/server/rate-limit";
import { getCurrentUser } from "@/lib/server/auth";
import { getTeamDetail } from "@/lib/server/teams/detail";
import { createTeam, updateTeamMeta } from "@/lib/server/teams/identity";
import { cancelInvitation, inviteToTeam, listTeamPendingInvitations } from "@/lib/server/teams/invitations";
import { leaveTeam, removeTeamMember, transferTeamOwnership, updateOwnGameRoles, updateTeamMemberRoles } from "@/lib/server/teams/roster";
import { authUser } from "../../../helpers/auth-user";
import { teamDetailResponse } from "../../../helpers/team-detail";
import { TERMS_ACCEPTANCE_REQUIRED, TERMS_VERSION } from "@/lib/shared/terms-of-use";

/**
 * Routes de la fiche d'équipe en mode gestion : ce qu'elles transmettent au
 * service, et le statut HTTP de chaque refus qu'elles connaissent.
 */

const player = authUser({ id: 2, isAdmin: false, roles: [] });

const params = (id: string) => ({ params: Promise.resolve({ id }) });

function req(method: string, body?: unknown) {
  return new Request("http://localhost/api/x", {
    method,
    headers: { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

async function errorOf(res: Response) {
  return ((await res.json()) as { error?: string }).error;
}

beforeEach(() => {
  jest.clearAllMocks();
  resetRateLimit();
  jest.mocked(getCurrentUser).mockResolvedValue(player);
  jest.mocked(getTeamDetail).mockResolvedValue(teamDetailResponse());
});

describe.each([
  ["POST /api/teams/[id]/members", membersPost],
  ["POST /api/teams/[id]/invitations", invitationsPost],
])("%s — rôles d'invitation", (_label, route) => {
  it("transmet les rôles choisis au service", async () => {
    jest.mocked(inviteToTeam).mockResolvedValue("INVITED");

    const res = await route(req("POST", { pseudo: " Nova ", roles: ["TANK", "MANAGER"] }), params("7"));

    expect(res.status).toBe(200);
    expect(inviteToTeam).toHaveBeenCalledWith(2, 7, "Nova", ["TANK", "MANAGER"]);
  });

  it("laisse le service poser son défaut quand le corps ne dit rien", async () => {
    jest.mocked(inviteToTeam).mockResolvedValue("INVITED");

    await route(req("POST", { pseudo: "Nova" }), params("7"));

    expect(inviteToTeam).toHaveBeenCalledWith(2, 7, "Nova", undefined);
  });

  it.each(["INVITATION_NOT_PENDING", "TEAM_DELETED", "TEAM_NOT_JOINABLE", "PLAYER_ACCOUNT_DELETED"])(
    "rend %s — un état changé pendant l'arrivée — en 409",
    async (code) => {
      jest.mocked(inviteToTeam).mockRejectedValue(new Error(code));
      const res = await route(req("POST", { pseudo: "Nova" }), params("7"));
      expect(res.status).toBe(409);
    },
  );

  it("rend INVALID_ROLES en 400 sur une liste malformée, sans inviter", async () => {
    const res = await route(req("POST", { pseudo: "Nova", roles: "DPS" }), params("7"));

    expect(res.status).toBe(400);
    expect(await errorOf(res)).toBe("INVALID_ROLES");
    expect(inviteToTeam).not.toHaveBeenCalled();
  });

  it("transmet une liste vide : invitation sans rôle (D71)", async () => {
    jest.mocked(inviteToTeam).mockResolvedValue("INVITED");

    const res = await route(req("POST", { pseudo: "Nova", roles: [] }), params("7"));

    expect(res.status).toBe(200);
    expect(inviteToTeam).toHaveBeenCalledWith(expect.any(Number), 7, "Nova", []);
  });
});

describe("GET /api/teams/[id]/invitations", () => {
  it("rend les demandes reçues et les invitations envoyées", async () => {
    const pending = {
      requests: [{ id: 1, userId: 3, pseudo: "Candidat", createdAt: "2026-01-01T00:00:00.000Z" }],
      invitations: [
        {
          id: 2,
          userId: 4,
          pseudo: "Invité",
          roles: ["DPS" as const],
          createdAt: "2026-01-01T00:00:00.000Z",
        },
      ],
    };
    jest.mocked(listTeamPendingInvitations).mockResolvedValue(pending);

    const res = await invitationsGet(req("GET"), params("7"));

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(pending);
    expect(listTeamPendingInvitations).toHaveBeenCalledWith(7, 2, false);
  });

  it("transmet au service la dérogation fantôme du staff `tournaments`", async () => {
    jest.mocked(getCurrentUser).mockResolvedValue(authUser({ id: 3, isAdmin: false, roles: ["ARBITRE"] }));
    jest.mocked(listTeamPendingInvitations).mockResolvedValue({ requests: [], invitations: [] });

    await invitationsGet(req("GET"), params("9"));

    expect(listTeamPendingInvitations).toHaveBeenCalledWith(9, 3, true);
  });

  it("refuse en 403 qui ne gère pas l'équipe", async () => {
    jest.mocked(listTeamPendingInvitations).mockRejectedValue(new Error("FORBIDDEN"));

    const res = await invitationsGet(req("GET"), params("7"));

    expect(res.status).toBe(403);
  });
});

describe("DELETE /api/invitations/[id]", () => {
  it("rejette un visiteur anonyme", async () => {
    jest.mocked(getCurrentUser).mockResolvedValue(null);
    const res = await invitationDelete(req("DELETE"), params("5"));
    expect(res.status).toBe(401);
    expect(cancelInvitation).not.toHaveBeenCalled();
  });

  it.each(["0", "-1", "abc"])("rejette un identifiant invalide (%s)", async (id) => {
    const res = await invitationDelete(req("DELETE"), params(id));
    expect(res.status).toBe(400);
    expect(await errorOf(res)).toBe("INVALID_INVITATION_ID");
  });

  it("retire l'invitation au nom de l'appelant", async () => {
    jest.mocked(cancelInvitation).mockResolvedValue(undefined);
    const res = await invitationDelete(req("DELETE"), params("5"));
    expect(res.status).toBe(200);
    expect(cancelInvitation).toHaveBeenCalledWith(2, 5, false);
  });

  it("ouvre au staff `tournaments` le retrait d'une reprise de fantôme", async () => {
    jest.mocked(getCurrentUser).mockResolvedValue(authUser({ id: 3, isAdmin: false, roles: ["ARBITRE"] }));
    jest.mocked(cancelInvitation).mockResolvedValue(undefined);
    const res = await invitationDelete(req("DELETE"), params("5"));
    expect(res.status).toBe(200);
    expect(cancelInvitation).toHaveBeenCalledWith(3, 5, true);
  });

  it("invitationDelete_accountWriteQuotaExhausted_returns429BeforeService", async () => {
    // Le quota se compte avant le service : une boucle sur des identifiants
    // étrangers s'arrête au plafond, et ne lit rien (audit PQ m13).
    for (let i = 0; i < ACCOUNT_WRITE_RULE.limit; i += 1) consumeRateLimit(ACCOUNT_WRITE_RULE, "2");

    const res = await invitationDelete(req("DELETE"), params("5"));

    expect(res.status).toBe(429);
    expect(await errorOf(res)).toBe("TOO_MANY_REQUESTS");
    expect(cancelInvitation).not.toHaveBeenCalled();
  });

  it("invitationDelete_tournamentsStaff_usesStaffBucket", async () => {
    // Revue de sécurité PQ-2 : le staff retire ses reprises de fantôme sous
    // son propre seau, comme il les propose.
    jest.mocked(getCurrentUser).mockResolvedValue(authUser({ id: 3, isAdmin: false, roles: ["ARBITRE"] }));
    jest.mocked(cancelInvitation).mockResolvedValue(undefined);
    for (let i = 0; i < ACCOUNT_WRITE_RULE.limit; i += 1) consumeRateLimit(ACCOUNT_WRITE_RULE, "3");

    const res = await invitationDelete(req("DELETE"), params("5"));

    expect(res.status).toBe(200);
  });

  it("invitationDelete_tournamentsStaffOverStaffWriteRule_returns429", async () => {
    jest.mocked(getCurrentUser).mockResolvedValue(authUser({ id: 3, isAdmin: false, roles: ["ARBITRE"] }));
    for (let i = 0; i < STAFF_WRITE_RULE.limit; i += 1) consumeRateLimit(STAFF_WRITE_RULE, "3");

    const res = await invitationDelete(req("DELETE"), params("5"));

    expect(res.status).toBe(429);
    expect(cancelInvitation).not.toHaveBeenCalled();
  });

  it.each([
    ["FORBIDDEN", 403],
    ["INVITATION_NOT_FOUND", 404],
    ["INVITATION_NOT_PENDING", 409],
  ])("rend %s en %i", async (code, status) => {
    jest.mocked(cancelInvitation).mockRejectedValue(new Error(code));
    const res = await invitationDelete(req("DELETE"), params("5"));
    expect(res.status).toBe(status);
    expect(await errorOf(res)).toBe(code);
  });
});

describe("PATCH /api/teams/[id] — nom", () => {
  it.each([
    ["INVALID_TEAM_NAME", 400],
    ["TEAM_NAME_ALREADY_USED", 409],
  ])("rend %s en %i", async (code, status) => {
    jest.mocked(updateTeamMeta).mockRejectedValue(new Error(code));
    const res = await teamPatch(req("PATCH", { name: "x" }), params("7"));
    expect(res.status).toBe(status);
    expect(await errorOf(res)).toBe(code);
  });
});

describe("POST /api/teams — mêmes bornes qu'au renommage", () => {
  it("refuse un nom de deux caractères sans rien créer", async () => {
    const res = await teamCreate(req("POST", { name: "ab" }));
    expect(res.status).toBe(400);
    expect(await errorOf(res)).toBe("INVALID_TEAM_NAME");
    expect(createTeam).not.toHaveBeenCalled();
  });

  it("compte un emoji pour un caractère, comme la colonne", async () => {
    jest.mocked(createTeam).mockResolvedValue(11);
    const name = "🐉".repeat(60);
    const res = await teamCreate(req("POST", { name, acceptTerms: true, termsVersion: TERMS_VERSION }));
    expect(res.status).toBe(201);
    expect(createTeam).toHaveBeenCalledWith(2, name, null, null);
  });

  it("refuse la création sans l'acceptation des conditions d'utilisation, avant toute écriture", async () => {
    for (const body of [{ name: "Rolex" }, { name: "Rolex", acceptTerms: false }, { name: "Rolex", acceptTerms: "true" }]) {
      const res = await teamCreate(req("POST", body));
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ error: "TERMS_REQUIRED" });
    }
    expect(createTeam).not.toHaveBeenCalled();
  });

  it("refuse une acceptation d'une autre version que celle en vigueur (formulaire chargé avant la nouvelle)", async () => {
    // `createTeam` enregistre `TERMS_VERSION` : un formulaire qui en a montré une
    // autre — ou un client d'avant le champ — n'accepte pas un texte non présenté.
    for (const termsVersion of [TERMS_VERSION - 1, String(TERMS_VERSION), null]) {
      const res = await teamCreate(req("POST", { name: "Rolex", acceptTerms: true, termsVersion }));
      expect(res.status).toBe(409);
      expect(await res.json()).toEqual({ error: "TERMS_VERSION_MISMATCH" });
    }
    // Sans version du tout (page d'avant le champ) : le refus que ces pages savent traduire.
    const res = await teamCreate(req("POST", { name: "Rolex", acceptTerms: true }));
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "TERMS_REQUIRED" });
    expect(createTeam).not.toHaveBeenCalled();
  });
});

describe("refus de gestion traduits en statuts", () => {
  it("DELETE members : CANNOT_KICK_OWNER en 409", async () => {
    jest.mocked(removeTeamMember).mockRejectedValue(new Error("CANNOT_KICK_OWNER"));
    const res = await membersDelete(req("DELETE", { userId: 3 }), params("7"));
    expect(res.status).toBe(409);
  });

  it("transfert vers un compte supprimé : MEMBER_ACCOUNT_DELETED en 409", async () => {
    jest.mocked(transferTeamOwnership).mockRejectedValue(new Error("MEMBER_ACCOUNT_DELETED"));
    const res = await transferPost(req("POST", { newOwnerUserId: 3 }), params("7"));
    expect(res.status).toBe(409);
    expect(await errorOf(res)).toBe("MEMBER_ACCOUNT_DELETED");
  });
});

describe("champs d'équipe non textuels", () => {
  it.each([
    [{ name: "Rolex", description: 5 }],
    [{ name: "Rolex", tag: 5 }],
    [{ name: 123 }],
  ])("PATCH refuse %p par un code nommé, sans atteindre le service", async (body) => {
    const res = await teamPatch(req("PATCH", body), params("7"));
    expect(res.status).toBe(400);
    expect(await errorOf(res)).toBe("INVALID_TEAM_FIELDS");
    expect(updateTeamMeta).not.toHaveBeenCalled();
  });

  it("POST refuse une description numérique sans rien créer", async () => {
    const res = await teamCreate(req("POST", { name: "Rolex", description: 5 }));
    expect(res.status).toBe(400);
    expect(await errorOf(res)).toBe("INVALID_TEAM_FIELDS");
    expect(createTeam).not.toHaveBeenCalled();
  });

  it("laisse passer null — qui vaut « retirer » — et l'absence", async () => {
    jest.mocked(updateTeamMeta).mockResolvedValue(undefined);
    const res = await teamPatch(req("PATCH", { name: "Rolex", tag: null }), params("7"));
    expect(res.status).toBe(200);
  });
});

describe("PATCH /api/teams/[id]/members — rôles d'un membre", () => {
  it.each([
    ["unknownCode", ["PILOTE"]],
    ["numberItem", [3]],
    ["absentList", undefined],
  ])("PATCH_%s_returns400InvalidRolesWithoutWriting", async (_label, roles) => {
    // Filtrée en silence, la liste devenait vide — et effaçait les rôles du membre.
    const res = await membersPatch(req("PATCH", { userId: 3, roles }), params("7"));

    expect(res.status).toBe(400);
    expect(await errorOf(res)).toBe("INVALID_ROLES");
    expect(updateTeamMemberRoles).not.toHaveBeenCalled();
  });

  it("PATCH_emptyList_passesEmptyListToService", async () => {
    jest.mocked(updateTeamMemberRoles).mockResolvedValue(undefined);

    const res = await membersPatch(req("PATCH", { userId: 3, roles: [] }), params("7"));

    expect(res.status).toBe(200);
    expect(updateTeamMemberRoles).toHaveBeenCalledWith(2, 7, 3, []);
  });

  it("PATCH_success_doesNotBuildTheTeamDetail", async () => {
    jest.mocked(updateTeamMemberRoles).mockResolvedValue(undefined);

    const res = await membersPatch(req("PATCH", { userId: 3, roles: ["TANK"] }), params("7"));

    expect(res.status).toBe(200);
    expect(getTeamDetail).not.toHaveBeenCalled();
  });
});

describe("PUT /api/teams/[id]/my-roles", () => {
  it("PUT_anonymous_returns401", async () => {
    jest.mocked(getCurrentUser).mockResolvedValue(null);

    const res = await myRolesPut(req("PUT", { roles: ["DPS"] }), params("7"));

    expect(res.status).toBe(401);
    expect(updateOwnGameRoles).not.toHaveBeenCalled();
  });

  it("PUT_rateLimited_returns429TooManyRequestsWithoutWriting", async () => {
    jest.mocked(enforceRateLimit).mockReturnValueOnce(
      NextResponse.json({ error: "TOO_MANY_REQUESTS" }, { status: 429 }),
    );

    const res = await myRolesPut(req("PUT", { roles: ["DPS"] }), params("7"));

    expect(res.status).toBe(429);
    expect(await errorOf(res)).toBe("TOO_MANY_REQUESTS");
    expect(enforceRateLimit).toHaveBeenCalledWith(TEAM_OWN_ROLES_WRITE_RULE, 2);
    expect(updateOwnGameRoles).not.toHaveBeenCalled();
  });

  it("PUT_invalidTeamId_returns400", async () => {
    const res = await myRolesPut(req("PUT", { roles: ["DPS"] }), params("abc"));

    expect(res.status).toBe(400);
    expect(await errorOf(res)).toBe("INVALID_TEAM_ID");
  });

  it("PUT_rolesNotArray_returns400InvalidRoles", async () => {
    const res = await myRolesPut(req("PUT", { roles: "DPS" }), params("7"));

    expect(res.status).toBe(400);
    expect(await errorOf(res)).toBe("INVALID_ROLES");
    expect(updateOwnGameRoles).not.toHaveBeenCalled();
  });

  it("PUT_validList_passesViewerIdAndReturnsSavedRolesOnly", async () => {
    jest.mocked(updateOwnGameRoles).mockResolvedValue(["CAPITAINE", "TANK"]);

    const res = await myRolesPut(req("PUT", { roles: ["TANK"] }), params("7"));

    expect(res.status).toBe(200);
    expect(updateOwnGameRoles).toHaveBeenCalledWith(2, 7, ["TANK"]);
    expect(await res.json()).toEqual({ roles: ["CAPITAINE", "TANK"] });
    // La fiche n'est pas reconstruite pour une réponse que le client jette.
    expect(getTeamDetail).not.toHaveBeenCalled();
  });

  it("PUT_unknownRoleCode_returns400InvalidRolesWithoutWriting", async () => {
    const res = await myRolesPut(req("PUT", { roles: ["PILOTE"] }), params("7"));

    expect(res.status).toBe(400);
    expect(await errorOf(res)).toBe("INVALID_ROLES");
    expect(updateOwnGameRoles).not.toHaveBeenCalled();
  });

  it.each([
    ["NOT_A_MEMBER", 403],
    ["ROLE_NOT_SELF_ASSIGNABLE", 400],
    [TERMS_ACCEPTANCE_REQUIRED, 409],
    ["SOMETHING_ELSE", 400],
  ])("PUT_serviceRefuses%s_returns%s", async (code, status) => {
    jest.mocked(updateOwnGameRoles).mockRejectedValue(new Error(code));

    const res = await myRolesPut(req("PUT", { roles: ["DPS"] }), params("7"));

    expect(res.status).toBe(status);
    expect(await errorOf(res)).toBe(code);
  });
});

describe("POST /api/teams/[id]/leave", () => {
  it("POST_notAMember_returns403", async () => {
    jest.mocked(leaveTeam).mockRejectedValue(new Error("NOT_A_MEMBER"));

    const res = await leavePost(req("POST"), params("7"));

    expect(res.status).toBe(403);
    expect(await errorOf(res)).toBe("NOT_A_MEMBER");
  });
});
