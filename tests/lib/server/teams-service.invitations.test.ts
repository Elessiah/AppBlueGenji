import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import type { TeamRole } from "@/lib/shared/types";

jest.mock("@/lib/server/terms-acceptance", () =>
  jest.requireActual<typeof import("../../helpers/terms-acceptance-double")>("../../helpers/terms-acceptance-double").termsAcceptanceDouble(),
);
jest.mock("@/lib/server/database");
jest.mock("@/lib/server/team-invite-notifications");
jest.mock("@/lib/server/session-streams");
jest.mock("@/lib/server/ranking-cache");
jest.mock("@/lib/server/users/roles", () => {
  const actual = jest.requireActual("@/lib/server/users/roles") as Record<string, unknown>;
  return { ...actual, getUserIdByPseudo: jest.fn() };
});

import {
  cancelInvitation,
  inviteToTeam,
  listTeamPendingInvitations,
  requestToJoinTeam,
  respondToInvitation,
} from "@/lib/server/teams/invitations";
import { getDatabase } from "@/lib/server/database";
import { getUserIdByPseudo } from "@/lib/server/users/roles";
import { notifyTeamInviteInBackground } from "@/lib/server/team-invite-notifications";
import { reconnectUserStreams } from "@/lib/server/session-streams";
import { invalidateTeamIdentityViews } from "@/lib/server/ranking-cache";
import { type SqlMock, fakePool } from "../../helpers/sql-double";
import {
  cachedCertificationPrompt,
  forgetCertificationPrompts,
  peekCertificationPrompt,
} from "@/lib/server/tournaments/certification-prompt-cache";

/**
 * Circuit des invitations : les rôles choisis voyagent jusqu'à l'arrivée du
 * joueur, l'acceptation est atomique, et une invitation se retire.
 *
 * Base factice **à état** : les requêtes sont reconnues par leur texte et
 * jouées sur des tableaux en mémoire, si bien qu'un test lit ce que la
 * précédente écriture a réellement laissé — et non une réponse posée d'avance
 * dans le bon ordre, qui ne dirait rien d'un ordre d'instructions changé.
 */

type Invitation = {
  id: number;
  team_id: number;
  user_id: number;
  kind: "INVITE" | "REQUEST";
  status: "PENDING" | "ACCEPTED" | "DECLINED" | "CANCELLED";
  roles_json: string[] | null;
  /** Auteur (`NULL` : compte supprimé) — ses droits sont relus à l'arrivée. */
  created_by: number | null;
  created_at: Date;
};

type State = {
  /** Appartenances actives : `team_id`, `user_id`, rôles. */
  members: { team_id: number; user_id: number; roles: string[] }[];
  invitations: Invitation[];
  deletedUsers: Set<number>;
  teams: Record<number, { deleted_at: Date | null; is_ghost: 0 | 1; solo_user_id: number | null }>;
  /**
   * Appartenances que seule la **transaction** voit : ce que la lecture
   * préalable sur le pool a manqué — une acceptation concurrente commitée entre
   * les deux.
   */
  lateMembers: { team_id: number; user_id: number; roles: string[] }[];
  /** Équipes qui ont déjà eu au moins une inscription à un tournoi. */
  registeredTeams: Set<number>;
};

function freshState(): State {
  return {
    members: [{ team_id: 7, user_id: 1, roles: ["OWNER"] }],
    invitations: [],
    deletedUsers: new Set(),
    teams: { 7: { deleted_at: null, is_ghost: 0, solo_user_id: null } },
    lateMembers: [],
    registeredTeams: new Set(),
  };
}

let state: State;
let nextId = 100;
const connection = {
  beginTransaction: jest.fn(async () => undefined),
  commit: jest.fn(async () => undefined),
  rollback: jest.fn(async () => undefined),
  release: jest.fn(() => undefined),
  execute: jest.fn(),
};

function run(sql: string, params: unknown[], inTransaction: boolean): unknown {
  const text = sql.replace(/\s+/g, " ");
  const members = inTransaction ? [...state.members, ...state.lateMembers] : state.members;
  const result =
    readMembers(text, params, members) ??
    readInvitationsAndTeams(text, params) ??
    insertRow(text, params) ??
    updateRows(text, params);
  if (result === undefined) throw new Error(`Requête non simulée : ${text}`);
  return result;
}

function readInvitationWithActingRoles(text: string, params: unknown[], members: State["members"]): unknown {
  // Invitation lue avec les rôles de l'appelant dans son équipe, en une seule
  // requête (pas d'oracle de temps, audit PQ m13) : (appelant, invitation).
  if (/AS acting_roles_json(?:, \(SELECT t\.is_ghost = 1 AND t\.deleted_at IS NULL FROM bg_teams t WHERE t\.id = i\.team_id LIMIT 1\) AS team_is_live_ghost)? FROM bg_team_invitations i WHERE i\.id = \?/.test(text)) {
    const [actingUserId, id] = params as number[];
    const inv = state.invitations.find((i) => i.id === id);
    if (!inv) return [[]];
    const member = members.find((m) => m.team_id === inv.team_id && m.user_id === actingUserId);
    // État fantôme de l'équipe lu dans la même requête (`cancelInvitation`,
    // revue de sécurité PQ-2) : pas de seconde requête qui trahirait l'existence.
    const team = state.teams[inv.team_id];
    const liveGhost = team ? Number(team.is_ghost === 1 && team.deleted_at === null) : null;
    return [[{ ...inv, acting_roles_json: member ? JSON.stringify(member.roles) : null, team_is_live_ghost: liveGhost }]];
  }
  return undefined;
}

function readMembers(text: string, params: unknown[], members: State["members"]): unknown {
  const invitationWithRoles = readInvitationWithActingRoles(text, params, members);
  if (invitationWithRoles !== undefined) return invitationWithRoles;
  if (/SELECT roles_json FROM bg_team_members/.test(text)) {
    const [teamId, userId] = params as number[];
    const row = members.find((m) => m.team_id === teamId && m.user_id === userId);
    return [row ? [{ roles_json: JSON.stringify(row.roles) }] : []];
  }
  if (/SELECT id FROM bg_team_members WHERE user_id = \?/.test(text)) {
    const [userId] = params as number[];
    return [members.filter((m) => m.user_id === userId).map((_, i) => ({ id: i + 1 }))];
  }
  if (/SELECT user_id FROM bg_team_members WHERE team_id = \? AND left_at IS NULL/.test(text)) {
    const [teamId] = params as number[];
    return [members.filter((m) => m.team_id === teamId).map((m) => ({ user_id: m.user_id }))];
  }
  if (/UNION SELECT id FROM bg_tournaments/.test(text)) return [[{ id: 40 }]];
  if (/SELECT 1 FROM bg_tournament_registrations WHERE team_id = \? LIMIT 1/.test(text)) {
    const [teamId] = params as number[];
    return [state.registeredTeams.has(teamId) ? [{ 1: 1 }] : []];
  }
  if (/SELECT is_deleted FROM bg_users WHERE id = \? FOR UPDATE/.test(text)) {
    const [userId] = params as number[];
    return [[{ is_deleted: state.deletedUsers.has(userId) ? 1 : 0 }]];
  }
  return undefined;
}

function readInvitationsAndTeams(text: string, params: unknown[]): unknown {
  if (/SELECT id, kind, roles_json, created_by FROM bg_team_invitations/.test(text)) {
    const [teamId, userId] = params as number[];
    const inv = state.invitations
      .filter((i) => i.team_id === teamId && i.user_id === userId && i.status === "PENDING")
      .at(-1);
    return [inv ? [{ id: inv.id, kind: inv.kind, roles_json: inv.roles_json, created_by: inv.created_by }] : []];
  }
  if (/FROM bg_team_invitations WHERE id = \?/.test(text)) {
    const [id] = params as number[];
    const inv = state.invitations.find((i) => i.id === id);
    return [inv ? [{ ...inv }] : []];
  }
  if (/FROM bg_team_invitations i/.test(text)) {
    const [teamId] = params as number[];
    return [
      state.invitations
        .filter((i) => i.team_id === teamId && i.status === "PENDING")
        .map((i) => ({ ...i, pseudo: `joueur${i.user_id}` })),
    ];
  }
  if (/SELECT is_ghost, deleted_at FROM bg_teams WHERE id = \?/.test(text)) {
    const [teamId] = params as number[];
    const team = state.teams[teamId];
    return [team ? [{ is_ghost: team.is_ghost, deleted_at: team.deleted_at }] : []];
  }
  if (/SELECT id, deleted_at, is_ghost, solo_user_id FROM bg_teams/.test(text)) {
    const [teamId] = params as number[];
    const team = state.teams[teamId];
    return [team ? [{ id: teamId, ...team }] : []];
  }
  return undefined;
}

function insertRow(text: string, params: unknown[]): unknown {
  if (/INSERT INTO bg_team_invitations/.test(text)) {
    const kind = /'INVITE'/.test(text) ? "INVITE" : "REQUEST";
    const [teamId, userId, createdBy, roles] = params as [number, number, number, string | undefined];
    state.invitations.push({
      id: nextId++,
      team_id: teamId,
      user_id: userId,
      kind,
      status: "PENDING",
      roles_json: roles ? JSON.parse(roles) : null,
      created_by: createdBy,
      created_at: new Date("2026-09-23T10:00:00Z"),
    });
    return [{ affectedRows: 1 }];
  }
  if (/INSERT INTO bg_team_members/.test(text)) {
    const [teamId, userId, roles] = params as [number, number, string];
    state.members.push({ team_id: teamId, user_id: userId, roles: JSON.parse(roles) });
    return [{ affectedRows: 1 }];
  }
  return undefined;
}

/** Annule les invitations en attente que `matches` désigne ; rend leur nombre. */
function cancelPending(matches: (inv: Invitation) => boolean): number {
  const pending = state.invitations.filter((inv) => inv.status === "PENDING" && matches(inv));
  for (const inv of pending) inv.status = "CANCELLED";
  return pending.length;
}

function updateRows(text: string, params: unknown[]): unknown {
  if (/UPDATE bg_team_invitations SET status = '(\w+)'.* WHERE id = \? AND status = 'PENDING'/.test(text)) {
    const status = text.match(/SET status = '(\w+)'/)![1] as Invitation["status"];
    const [id] = params as number[];
    const inv = state.invitations.find((i) => i.id === id && i.status === "PENDING");
    if (!inv) return [{ affectedRows: 0 }];
    inv.status = status;
    return [{ affectedRows: 1 }];
  }
  if (/UPDATE bg_team_invitations SET status = 'CANCELLED'.* WHERE user_id = \? AND status = 'PENDING'/.test(text)) {
    const [userId] = params as number[];
    return [{ affectedRows: cancelPending((inv) => inv.user_id === userId) }];
  }
  if (/UPDATE bg_team_invitations SET status = 'CANCELLED'.* WHERE team_id = \? AND status = 'PENDING'/.test(text)) {
    const [teamId] = params as number[];
    return [{ affectedRows: cancelPending((inv) => inv.team_id === teamId) }];
  }
  if (/UPDATE bg_teams SET is_ghost = 0 WHERE id = \?/.test(text)) {
    const [teamId] = params as number[];
    const team = state.teams[teamId];
    if (team) team.is_ghost = 0;
    return [{ affectedRows: team ? 1 : 0 }];
  }
  if (/UPDATE bg_team_invitations SET status = 'DECLINED'.* WHERE id = \?/.test(text)) {
    const [id] = params as number[];
    const inv = state.invitations.find((i) => i.id === id);
    if (inv) inv.status = "DECLINED";
    return [{ affectedRows: inv ? 1 : 0 }];
  }
  return undefined;
}

beforeEach(() => {
  jest.clearAllMocks();
  state = freshState();
  nextId = 100;
  const execute = jest.fn(async (sql: unknown, params: unknown) => run(String(sql), (params ?? []) as unknown[], false));
  connection.execute.mockImplementation((async (sql: unknown, params: unknown) =>
    run(String(sql), (params ?? []) as unknown[], true)));
  jest.mocked(getDatabase).mockResolvedValue(fakePool({
    execute,
    getConnection: jest.fn(async () => connection),
  }));
  jest.mocked(getUserIdByPseudo).mockResolvedValue(42);
});

const invite = (overrides: Partial<Invitation> = {}): Invitation => {
  const inv: Invitation = {
    id: nextId++,
    team_id: 7,
    user_id: 42,
    kind: "INVITE",
    status: "PENDING",
    roles_json: null,
    created_by: 1,
    created_at: new Date("2026-09-22T10:00:00Z"),
    ...overrides,
  };
  state.invitations.push(inv);
  return inv;
};

const rolesOf = (userId: number) => state.members.find((m) => m.user_id === userId)?.roles;

describe("inviteToTeam — les rôles choisis voyagent avec l'invitation", () => {
  it("enregistre les rôles demandés", async () => {
    await expect(inviteToTeam(1, 7, "Nova", ["TANK", "MANAGER"])).resolves.toBe("INVITED");
    expect(state.invitations[0]).toMatchObject({ kind: "INVITE", roles_json: ["TANK", "MANAGER"] });
  });

  it("pose DPS quand l'appelant ne dit rien — le comportement d'origine", async () => {
    await inviteToTeam(1, 7, "Nova");
    expect(state.invitations[0].roles_json).toEqual(["DPS"]);
  });

  it("n'accorde jamais OWNER par une invitation", async () => {
    await inviteToTeam(1, 7, "Nova", ["OWNER", "HEAL"]);
    expect(state.invitations[0].roles_json).toEqual(["HEAL"]);
  });

  it.each<[string, string[]]>([
    ["vide", []],
    ["réduite à OWNER", ["OWNER"]],
    ["faite de codes inconnus", ["PILOTE"]],
  ])("invite sans rôle sur une liste %s (D71), jamais en DPS d'office", async (_label, roles) => {
    await expect(inviteToTeam(1, 7, "Nova", roles as TeamRole[])).resolves.toBe("INVITED");
    expect(state.invitations[0].roles_json).toEqual([]);
  });

  it("refuse avant tout un demandeur qui ne gère pas l'équipe", async () => {
    await expect(inviteToTeam(9, 7, "Nova", ["DPS"])).rejects.toThrow("FORBIDDEN");
  });

  it("valide une demande en attente en posant les rôles choisis", async () => {
    invite({ kind: "REQUEST" });

    await expect(inviteToTeam(1, 7, "Nova", ["COACH"])).resolves.toBe("JOINED");

    expect(rolesOf(42)).toEqual(["COACH"]);
    expect(state.invitations[0].status).toBe("ACCEPTED");
    expect(connection.commit).toHaveBeenCalled();
  });

  it("inviteToTeam_invited_notifiesInviteeAfterWrite (TEAM-INVITE-NOTIFY)", async () => {
    await inviteToTeam(1, 7, "Nova", ["DPS"]);

    expect(state.invitations).toHaveLength(1);
    expect(notifyTeamInviteInBackground).toHaveBeenCalledWith("INVITE", 7, 42, 1);
  });

  it("inviteToTeam_pendingRequestJoined_doesNotNotify (TEAM-INVITE-NOTIFY)", async () => {
    invite({ kind: "REQUEST" });

    await inviteToTeam(1, 7, "Nova", ["DPS"]);

    expect(notifyTeamInviteInBackground).not.toHaveBeenCalled();
  });

  it("inviteToTeam_refused_doesNotNotify (TEAM-INVITE-NOTIFY)", async () => {
    await expect(inviteToTeam(9, 7, "Nova", ["DPS"])).rejects.toThrow("FORBIDDEN");

    expect(notifyTeamInviteInBackground).not.toHaveBeenCalled();
  });
});

describe("arrivée du joueur — les rôles de l'invitation sont posés", () => {
  it("le joueur qui accepte arrive avec les rôles proposés", async () => {
    const inv = invite({ roles_json: ["TANK", "MANAGER"] });

    await respondToInvitation(42, inv.id, true);

    expect(rolesOf(42)).toEqual(["TANK", "MANAGER"]);
    expect(inv.status).toBe("ACCEPTED");
  });

  it("une invitation d'avant la colonne fait arriver le joueur en DPS", async () => {
    const inv = invite({ roles_json: null });
    await respondToInvitation(42, inv.id, true);
    expect(rolesOf(42)).toEqual(["DPS"]);
  });

  it("respondToInvitation_storedListOfUnknownCodesOnly_landsDps", async () => {
    // Un rôle retiré depuis (ou une valeur écrite à la main) n'est pas le
    // choix « sans rôle » de D71 : le défaut d'origine tient.
    const inv = invite({ roles_json: ["PILOTE"] });

    await respondToInvitation(42, inv.id, true);

    expect(rolesOf(42)).toEqual(["DPS"]);
  });

  it("respondToInvitation_storedEmptyList_landsWithoutRole", async () => {
    const inv = invite({ roles_json: [] });

    await respondToInvitation(42, inv.id, true);

    expect(rolesOf(42)).toEqual([]);
  });

  it("une demande acceptée par la gestion fait arriver le joueur en DPS", async () => {
    const inv = invite({ kind: "REQUEST" });
    await respondToInvitation(1, inv.id, true);
    expect(rolesOf(42)).toEqual(["DPS"]);
  });

  it("une demande qui croise une invitation reprend les rôles de l'invitation", async () => {
    invite({ roles_json: ["CAPITAINE", "HEAL"] });

    await expect(requestToJoinTeam(42, 7)).resolves.toBe("JOINED");

    expect(rolesOf(42)).toEqual(["CAPITAINE", "HEAL"]);
  });

  it("ne fait jamais d'un invité l'OWNER d'une équipe réelle, même si l'invitation le porte", async () => {
    // `OWNER` sur une invitation est la marque d'une reprise de fantôme : sur
    // une équipe réelle, elle ne peut venir que d'une ligne altérée, et le refus
    // vaut mieux qu'une arrivée silencieuse sous un autre rôle.
    const inv = invite({ roles_json: ["OWNER", "DPS"] });
    await expect(respondToInvitation(42, inv.id, true)).rejects.toThrow("NOT_A_GHOST_TEAM");
    expect(rolesOf(42)).toBeUndefined();
    expect(inv.status).toBe("PENDING");
    expect(connection.rollback).toHaveBeenCalledTimes(1);
  });

  it("rend caduques les autres invitations du joueur", async () => {
    const other = invite({ team_id: 8 });
    const inv = invite();

    await respondToInvitation(42, inv.id, true);

    expect(other.status).toBe("CANCELLED");
  });

  it("respondToInvitation_accepted_forgetsTheTeamsCertificationPrompts (EF-23)", async () => {
    // « Équipe sans contact » change pour tous à l'arrivée d'un joueur certifié.
    forgetCertificationPrompts();
    await cachedCertificationPrompt("1:7:1:1", async () => null);
    await cachedCertificationPrompt("5:8:1:1", async () => null);
    const inv = invite({ team_id: 7 });

    await respondToInvitation(42, inv.id, true);

    expect(peekCertificationPrompt("1:7:1:1")).toBeUndefined();
    expect(peekCertificationPrompt("5:8:1:1")).toEqual({ prompt: null });
    forgetCertificationPrompts();
  });

  it("respondToInvitation_accepted_reconnectsWholeTeamStreams", async () => {
    const inv = invite({ team_id: 7 });

    await respondToInvitation(42, inv.id, true);

    // Le propriétaire déjà là et le joueur qui arrive, sur les tournois de l'équipe.
    expect(jest.mocked(reconnectUserStreams).mock.calls).toEqual([[[1, 42], { tournamentIds: new Set([40]) }]]);
  });

  it("respondToInvitation_declineAfterConcurrentAccept_throwsNotPendingAndKeepsAccepted", async () => {
    const inv = invite();
    // L'invitation est lue en attente, puis acceptée (autre onglet) avant le refus.
    const execute = jest.fn(async (sql: unknown, params: unknown) => {
      const result = run(String(sql), (params ?? []) as unknown[], false);
      if (/SELECT i\.team_id, i\.user_id, i\.kind, i\.status/.test(String(sql))) inv.status = "ACCEPTED";
      return result;
    });
    jest.mocked(getDatabase).mockResolvedValue(fakePool({ execute, getConnection: jest.fn(async () => connection) }));

    await expect(respondToInvitation(42, inv.id, false)).rejects.toThrow("INVITATION_NOT_PENDING");

    expect(inv.status).toBe("ACCEPTED");
  });

  it("décliner n'écrit aucune appartenance", async () => {
    const inv = invite();
    await respondToInvitation(42, inv.id, false);
    expect(inv.status).toBe("DECLINED");
    expect(rolesOf(42)).toBeUndefined();
  });
});

describe("arrivée du joueur — l'auteur doit encore pouvoir donner les rôles de direction", () => {
  const MANAGER_ID = 5;

  it("respondToInvitation_inviterStillManager_keepsLeadingRoles", async () => {
    state.members.push({ team_id: 7, user_id: MANAGER_ID, roles: ["MANAGER"] });
    const inv = invite({ roles_json: ["MANAGER", "TANK"], created_by: MANAGER_ID });

    await respondToInvitation(42, inv.id, true);

    expect(rolesOf(42)).toEqual(["MANAGER", "TANK"]);
  });

  it("respondToInvitation_inviterDemoted_stripsLeadingRoles", async () => {
    state.members.push({ team_id: 7, user_id: MANAGER_ID, roles: ["DPS"] });
    const inv = invite({ roles_json: ["MANAGER", "CAPITAINE", "TANK"], created_by: MANAGER_ID });

    await respondToInvitation(42, inv.id, true);

    expect(rolesOf(42)).toEqual(["TANK"]);
    expect(inv.status).toBe("ACCEPTED");
  });

  it("respondToInvitation_inviterLeftTeam_stripsLeadingRoles", async () => {
    const inv = invite({ roles_json: ["MANAGER", "HEAL"], created_by: MANAGER_ID });

    await respondToInvitation(42, inv.id, true);

    expect(rolesOf(42)).toEqual(["HEAL"]);
  });

  it("respondToInvitation_inviterAccountDeleted_stripsLeadingRoles", async () => {
    const inv = invite({ roles_json: ["CAPITAINE", "DPS"], created_by: null });

    await respondToInvitation(42, inv.id, true);

    expect(rolesOf(42)).toEqual(["DPS"]);
  });

  it("respondToInvitation_gameRolesOnly_skipsGrantorCheck", async () => {
    const inv = invite({ roles_json: ["TANK"], created_by: null });

    await respondToInvitation(42, inv.id, true);

    expect(rolesOf(42)).toEqual(["TANK"]);
    const sqls = connection.execute.mock.calls.map(([sql]) => String(sql));
    expect(sqls.some((sql) => /LOCK IN SHARE MODE/.test(sql) && /bg_team_members/.test(sql))).toBe(false);
  });

  it("respondToInvitation_leadingRoles_readsGrantorUnderSharedLock", async () => {
    state.members.push({ team_id: 7, user_id: MANAGER_ID, roles: ["MANAGER"] });
    const inv = invite({ roles_json: ["MANAGER"], created_by: MANAGER_ID });

    await respondToInvitation(42, inv.id, true);

    const read = connection.execute.mock.calls.find(([sql]) => /FROM bg_team_members[\s\S]*LOCK IN SHARE MODE/.test(String(sql)));
    expect(read?.[1]).toEqual([7, MANAGER_ID]);
  });

  it("requestToJoinTeam_pendingInviteFromDemotedManager_stripsLeadingRoles", async () => {
    state.members.push({ team_id: 7, user_id: MANAGER_ID, roles: ["COACH"] });
    invite({ roles_json: ["MANAGER", "COACH"], created_by: MANAGER_ID });

    await expect(requestToJoinTeam(42, 7)).resolves.toBe("JOINED");

    expect(rolesOf(42)).toEqual(["COACH"]);
  });

  it("inviteToTeam_requestPendingAndInviterManager_keepsLeadingRoles", async () => {
    invite({ kind: "REQUEST", created_by: 42 });

    await expect(inviteToTeam(1, 7, "Nova", ["CAPITAINE"])).resolves.toBe("JOINED");

    expect(rolesOf(42)).toEqual(["CAPITAINE"]);
  });
});

describe("reprise d'une équipe fantôme — le joueur accepte", () => {
  beforeEach(() => {
    state.teams[9] = { deleted_at: null, is_ghost: 1, solo_user_id: null };
  });

  const claimInvite = (overrides: Partial<Invitation> = {}) =>
    invite({ team_id: 9, roles_json: ["OWNER"], ...overrides });

  it("accepter la proposition fait du joueur l'OWNER et rend l'équipe ordinaire", async () => {
    const inv = claimInvite();

    await respondToInvitation(42, inv.id, true);

    expect(rolesOf(42)).toEqual(["OWNER"]);
    expect(state.teams[9].is_ghost).toBe(0);
    expect(inv.status).toBe("ACCEPTED");
    expect(connection.commit).toHaveBeenCalledTimes(1);
  });

  it("respondToInvitation_ghostClaimNeverRegistered_invalidatesNothing", async () => {
    const inv = claimInvite();

    await respondToInvitation(42, inv.id, true);

    expect(invalidateTeamIdentityViews).not.toHaveBeenCalled();
  });

  it("respondToInvitation_ghostClaimRegistered_invalidatesIdentityViews", async () => {
    state.registeredTeams.add(9);
    const inv = claimInvite();

    await respondToInvitation(42, inv.id, true);

    expect(invalidateTeamIdentityViews).toHaveBeenCalledTimes(1);
  });

  it("verrouille la fantôme en exclusif, puisqu'elle va l'écrire", async () => {
    const inv = claimInvite();
    await respondToInvitation(42, inv.id, true);

    const teamRead = connection.execute.mock.calls
      .map(([sql]) => String(sql).replace(/\s+/g, " "))
      .find((sql) => /FROM bg_teams WHERE id = \?/.test(sql));
    expect(teamRead).toMatch(/FOR UPDATE/);
  });

  it("annule les reprises proposées à d'autres joueurs sur la même fantôme", async () => {
    const other = claimInvite({ user_id: 43 });
    const inv = claimInvite();

    await respondToInvitation(42, inv.id, true);

    expect(other.status).toBe("CANCELLED");
  });

  it("décliner laisse la fantôme telle quelle, sans membre", async () => {
    const inv = claimInvite();

    await respondToInvitation(42, inv.id, false);

    expect(inv.status).toBe("DECLINED");
    expect(state.teams[9].is_ghost).toBe(1);
    expect(rolesOf(42)).toBeUndefined();
  });

  it("refuse une reprise dont la fantôme a déjà trouvé propriétaire", async () => {
    const inv = claimInvite();
    state.teams[9].is_ghost = 0;

    await expect(respondToInvitation(42, inv.id, true)).rejects.toThrow("NOT_A_GHOST_TEAM");
    expect(rolesOf(42)).toBeUndefined();
    expect(inv.status).toBe("PENDING");
  });

  it("une invitation sans OWNER ne fait entrer personne dans une fantôme", async () => {
    const inv = invite({ team_id: 9, roles_json: ["DPS"] });

    await expect(respondToInvitation(42, inv.id, true)).rejects.toThrow("TEAM_NOT_JOINABLE");
    expect(state.teams[9].is_ghost).toBe(1);
  });

  it("« Rejoindre » sur la fiche de la fantôme accepte la proposition", async () => {
    claimInvite();

    await expect(requestToJoinTeam(42, 9)).resolves.toBe("JOINED");
    expect(rolesOf(42)).toEqual(["OWNER"]);
    expect(state.teams[9].is_ghost).toBe(0);
  });

  it("le staff `tournaments` retire une reprise proposée sur une fantôme", async () => {
    const inv = claimInvite();

    await cancelInvitation(3, inv.id, true);

    expect(inv.status).toBe("CANCELLED");
  });

  it("sans la dérogation, personne ne retire une reprise : une fantôme n'a aucun gérant", async () => {
    const inv = claimInvite();

    await expect(cancelInvitation(3, inv.id, false)).rejects.toThrow("INVITATION_NOT_FOUND");
    expect(inv.status).toBe("PENDING");
  });

  it("le staff lit les reprises en attente d'une fantôme", async () => {
    claimInvite();

    const pending = await listTeamPendingInvitations(9, 3, true);

    expect(pending.invitations).toHaveLength(1);
    expect(pending.invitations[0]).toMatchObject({ userId: 42, roles: ["OWNER"] });
  });

  it("la dérogation fantôme ne vaut rien sur une équipe réelle", async () => {
    await expect(listTeamPendingInvitations(7, 3, true)).rejects.toThrow("FORBIDDEN");
  });

  it("sans proposition, une fantôme reste impossible à rejoindre", async () => {
    await expect(requestToJoinTeam(42, 9)).rejects.toThrow("TEAM_NOT_JOINABLE");
    expect(state.invitations).toHaveLength(0);
  });
});

describe("acceptation atomique", () => {
  it("s'ouvre sur le verrou du joueur, avant toute lecture ordinaire", async () => {
    const inv = invite();
    await respondToInvitation(42, inv.id, true);

    const first = String(connection.execute.mock.calls[0][0]);
    expect(first).toMatch(/SELECT is_deleted FROM bg_users WHERE id = \? FOR UPDATE/);
    expect(connection.beginTransaction).toHaveBeenCalledTimes(1);
    expect(connection.commit).toHaveBeenCalledTimes(1);
    expect(connection.release).toHaveBeenCalledTimes(1);
  });

  it("refuse et défait tout si une autre équipe l'a accueilli entre-temps", async () => {
    // La lecture préalable sur le pool ne voit rien ; la transaction, elle, voit
    // l'appartenance qu'une acceptation concurrente vient de commiter.
    const inv = invite();
    state.lateMembers.push({ team_id: 8, user_id: 42, roles: ["DPS"] });

    await expect(respondToInvitation(42, inv.id, true)).rejects.toThrow("USER_ALREADY_IN_TEAM");

    expect(connection.rollback).toHaveBeenCalled();
    expect(connection.commit).not.toHaveBeenCalled();
    expect(state.members.some((m) => m.team_id === 7 && m.user_id === 42)).toBe(false);
    expect(connection.release).toHaveBeenCalled();
  });

  it("refuse une invitation qu'une autre réponse a déjà tranchée", async () => {
    const inv = invite();
    // Lue `PENDING` par l'appelant, tranchée avant la réservation.
    const originalExecute = connection.execute.getMockImplementation()!;
    connection.execute.mockImplementationOnce((async (sql: unknown, params: unknown) => {
      inv.status = "DECLINED";
      return (originalExecute as (a: unknown, b: unknown) => unknown)(sql, params);
    }));

    await expect(respondToInvitation(42, inv.id, true)).rejects.toThrow("INVITATION_NOT_PENDING");
    expect(rolesOf(42)).toBeUndefined();
    expect(connection.rollback).toHaveBeenCalled();
  });

  it("refuse de rattacher un compte supprimé", async () => {
    const inv = invite();
    state.deletedUsers.add(42);

    await expect(respondToInvitation(42, inv.id, true)).rejects.toThrow("PLAYER_ACCOUNT_DELETED");
    expect(rolesOf(42)).toBeUndefined();
    expect(inv.status).toBe("PENDING");
  });
});

describe("acceptation — l'équipe doit encore exister", () => {
  it("refuse une équipe dissoute pendant l'attente, sans consommer l'invitation", async () => {
    const inv = invite();
    state.teams[7].deleted_at = new Date();

    await expect(respondToInvitation(42, inv.id, true)).rejects.toThrow("TEAM_DELETED");

    expect(rolesOf(42)).toBeUndefined();
    expect(inv.status).toBe("PENDING");
    expect(connection.rollback).toHaveBeenCalled();
  });

  it("refuse une équipe devenue fantôme", async () => {
    const inv = invite();
    state.teams[7].is_ghost = 1;
    await expect(respondToInvitation(42, inv.id, true)).rejects.toThrow("TEAM_NOT_JOINABLE");
  });

  it("verrouille dans l'ordre de la dissolution : joueur, équipe, puis invitation", async () => {
    // `softDeleteTeam` écrit l'équipe puis ses invitations ; prendre
    // l'invitation avant l'équipe ouvrirait un interblocage avec elle.
    const inv = invite();
    await respondToInvitation(42, inv.id, true);

    const sqls = connection.execute.mock.calls.map(([sql]) => String(sql).replace(/\s+/g, " "));
    const user = sqls.findIndex((q) => /FROM bg_users WHERE id = \? FOR UPDATE/.test(q));
    const team = sqls.findIndex((q) => /FROM bg_teams WHERE id = \? LOCK IN SHARE MODE/.test(q));
    const claim = sqls.findIndex((q) => /SET status = 'ACCEPTED'/.test(q));
    expect(user).toBe(0);
    expect(team).toBeGreaterThan(user);
    expect(claim).toBeGreaterThan(team);
  });
});

describe("cancelInvitation", () => {
  it("laisse la gestion retirer une invitation de l'équipe", async () => {
    const inv = invite();
    await cancelInvitation(1, inv.id);
    expect(inv.status).toBe("CANCELLED");
  });

  it("refuse au destinataire de « retirer » une invitation : il la décline", async () => {
    const inv = invite();
    await expect(cancelInvitation(42, inv.id)).rejects.toThrow("INVITATION_NOT_FOUND");
    expect(inv.status).toBe("PENDING");
  });

  it("laisse un joueur retirer sa propre demande", async () => {
    const inv = invite({ kind: "REQUEST" });
    await cancelInvitation(42, inv.id);
    expect(inv.status).toBe("CANCELLED");
  });

  it("refuse à la gestion de retirer la demande d'un joueur : elle la refuse", async () => {
    const inv = invite({ kind: "REQUEST" });
    await expect(cancelInvitation(1, inv.id)).rejects.toThrow("INVITATION_NOT_FOUND");
  });

  it("refuse un inconnu", async () => {
    const inv = invite();
    await expect(cancelInvitation(99, inv.id)).rejects.toThrow("INVITATION_NOT_FOUND");
  });

  it("rend INVITATION_NOT_FOUND sur un identifiant inconnu", async () => {
    await expect(cancelInvitation(1, 12345)).rejects.toThrow("INVITATION_NOT_FOUND");
  });

  it("refuse une invitation déjà tranchée", async () => {
    const inv = invite({ status: "ACCEPTED" });
    await expect(cancelInvitation(1, inv.id)).rejects.toThrow("INVITATION_NOT_PENDING");
    expect(inv.status).toBe("ACCEPTED");
  });

  it("ne réécrit pas une invitation acceptée pendant l'annulation", async () => {
    // L'écriture est conditionnée à PENDING : la réponse arrivée entre la
    // lecture et l'écriture l'emporte.
    const inv = invite();
    const db = (await getDatabase()) as unknown as { execute: SqlMock };
    const original = db.execute.getMockImplementation()!;
    db.execute.mockImplementation((async (sql: unknown, params: unknown) => {
      if (/UPDATE bg_team_invitations/.test(String(sql))) inv.status = "ACCEPTED";
      return (original as (a: unknown, b: unknown) => unknown)(sql, params);
    }));

    await expect(cancelInvitation(1, inv.id)).rejects.toThrow("INVITATION_NOT_PENDING");
    expect(inv.status).toBe("ACCEPTED");
  });
});

describe("invitations d'un autre — aucun oracle sur l'identifiant (audit PQ m13)", () => {
  // Les identifiants se suivent : en lisant 404 / 409 / 403, un compte
  // quelconque apprenait lesquels existent et lesquels attendent encore.
  // Le droit se juge avant l'état, et ce qui n'est pas à l'appelant est
  // introuvable, quel que soit son état.

  it("respondToInvitation_foreignPendingInvite_throwsNotFound", async () => {
    const inv = invite();

    await expect(respondToInvitation(99, inv.id, true)).rejects.toThrow("INVITATION_NOT_FOUND");
    expect(inv.status).toBe("PENDING");
  });

  it("respondToInvitation_foreignAnsweredInvite_throwsNotFoundNotNotPending", async () => {
    const inv = invite({ status: "ACCEPTED" });

    await expect(respondToInvitation(99, inv.id, false)).rejects.toThrow("INVITATION_NOT_FOUND");
  });

  it("respondToInvitation_foreignRequestNonManager_throwsNotFound", async () => {
    const inv = invite({ kind: "REQUEST" });

    await expect(respondToInvitation(99, inv.id, true)).rejects.toThrow("INVITATION_NOT_FOUND");
    expect(inv.status).toBe("PENDING");
  });

  it("respondToInvitation_ownAnsweredInvite_throwsNotPending", async () => {
    const inv = invite({ status: "DECLINED" });

    await expect(respondToInvitation(42, inv.id, true)).rejects.toThrow("INVITATION_NOT_PENDING");
  });

  it("cancelInvitation_foreignAnsweredInvite_throwsNotFound", async () => {
    const inv = invite({ status: "ACCEPTED" });

    await expect(cancelInvitation(99, inv.id)).rejects.toThrow("INVITATION_NOT_FOUND");
  });

  // Pas d'oracle de temps non plus : un refus coûte une seule requête, que
  // l'identifiant soit une demande, une invitation ou absent (revue PQ-2).
  const executeCalls = async () => jest.mocked((await getDatabase()).execute);

  it("respondToInvitation_foreignRequest_singleQueryBeforeRefusal", async () => {
    const inv = invite({ kind: "REQUEST" });
    const execute = await executeCalls();
    execute.mockClear();

    await expect(respondToInvitation(99, inv.id, true)).rejects.toThrow("INVITATION_NOT_FOUND");

    expect(execute).toHaveBeenCalledTimes(1);
  });

  it("cancelInvitation_foreignInvite_singleQueryBeforeRefusal", async () => {
    const inv = invite();
    const execute = await executeCalls();
    execute.mockClear();

    await expect(cancelInvitation(99, inv.id)).rejects.toThrow("INVITATION_NOT_FOUND");

    expect(execute).toHaveBeenCalledTimes(1);
  });

  it("cancelInvitation_staffForeignInviteNonGhost_singleQueryThenNotFound", async () => {
    // Revue de sécurité PQ-2 : la dérogation du staff ne relit plus l'équipe
    // à part — une requête de plus distinguait une invitation existante.
    const inv = invite();
    const execute = await executeCalls();
    execute.mockClear();

    await expect(cancelInvitation(99, inv.id, true)).rejects.toThrow("INVITATION_NOT_FOUND");

    expect(execute).toHaveBeenCalledTimes(1);
  });

  it("cancelInvitation_staffUnknownId_singleQueryThenNotFound", async () => {
    const execute = await executeCalls();
    execute.mockClear();

    await expect(cancelInvitation(99, 12345, true)).rejects.toThrow("INVITATION_NOT_FOUND");

    expect(execute).toHaveBeenCalledTimes(1);
  });

  it("cancelInvitation_staffDeletedGhost_notFound", async () => {
    state.teams[9] = { deleted_at: new Date("2026-09-22T10:00:00Z"), is_ghost: 1, solo_user_id: null };
    const inv = invite({ team_id: 9 });

    await expect(cancelInvitation(3, inv.id, true)).rejects.toThrow("INVITATION_NOT_FOUND");
    expect(inv.status).toBe("PENDING");
  });
});

describe("listTeamPendingInvitations", () => {
  it("sépare demandes reçues et invitations envoyées, rôles compris", async () => {
    invite({ roles_json: ["TANK"] });
    invite({ user_id: 43, roles_json: null });
    invite({ user_id: 44, status: "DECLINED" });
    invite({ user_id: 45, kind: "REQUEST" });

    const { requests, invitations } = await listTeamPendingInvitations(7, 1);

    expect(invitations.map((i) => [i.userId, i.roles])).toEqual([
      [42, ["TANK"]],
      // Invitation d'avant la colonne : le joueur arrivera en DPS, on le dit.
      [43, ["DPS"]],
    ]);
    expect(invitations[0].createdAt).toBe("2026-09-22T10:00:00.000Z");
    expect(requests).toEqual([
      { id: expect.any(Number), userId: 45, pseudo: "joueur45", createdAt: "2026-09-22T10:00:00.000Z" },
    ]);
  });

  it("ne contrôle les droits qu'une fois et ne lit qu'une fois", async () => {
    const db = (await getDatabase()) as unknown as { execute: SqlMock };
    await listTeamPendingInvitations(7, 1);
    expect(db.execute).toHaveBeenCalledTimes(2);
  });

  it("est réservée à la gestion", async () => {
    await expect(listTeamPendingInvitations(7, 42)).rejects.toThrow("FORBIDDEN");
  });
});
