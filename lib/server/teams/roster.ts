import type { PoolConnection, RowDataPacket } from "mysql2/promise";
import { getDatabase } from "@/lib/server/database";
import { requestCache } from "@/lib/server/request-cache";
import { parseRoles } from "@/lib/server/serialization";
import type { TeamRole } from "@/lib/shared/types";
import { withoutInvisibles } from "@/lib/shared/visible-text";
import { sanitizeRoles } from "@/lib/server/users/roles";
import { SELF_ASSIGNABLE_ROLES, hasTeamManagementRole, withOwnGameRoles } from "@/lib/shared/team-roles";
import { sortTeamRoles } from "@/lib/shared/team-role-display";
import { assertTermsAccepted } from "@/lib/server/terms-acceptance";
import { reconnectUserStreams } from "@/lib/server/session-streams";
import { forgetCertificationPromptsOfTeam } from "@/lib/server/tournaments/certification-prompt-cache";
import {
  findActiveMemberRowId,
  lockMemberRoles,
  lockMemberRowById,
  withMemberRowLock,
  withTeamRosterLock,
  writeActiveMembership,
  writeMemberRowRoles,
} from "./access";
import { notifyTeamInviteInBackground } from "@/lib/server/team-invite-notifications";

/**
 * Tournois dont le flux lit l'équipe `teamId` dans le contexte du lecteur :
 * ceux où elle est engagée et qui ne sont pas terminés, et ceux qui ne sont
 * pas commencés (inscription possible). Les autres — dont tout l'historique
 * terminé de l'équipe, où aucune invitation à certifier ni aucun geste ne
 * dépend plus de son roster — ne changent pas d'un geste de roster.
 *
 * À lire sous le verrou de l'équipe : l'inscription le prend aussi
 * (`tournaments/registration.ts`), et une inscription ne vise qu'un tournoi
 * pas commencé, que la seconde branche compte de toute façon.
 */
export async function teamStreamTournamentIds(
  connection: Pick<PoolConnection, "execute">,
  teamId: number,
): Promise<Set<number>> {
  const [rows] = await connection.execute<(RowDataPacket & { id: number })[]>(
    `SELECT r.tournament_id AS id
       FROM bg_tournament_registrations r
       JOIN bg_tournaments t ON t.id = r.tournament_id
      WHERE r.team_id = ? AND t.state <> 'FINISHED'
     UNION
     SELECT id FROM bg_tournaments WHERE state IN ('UPCOMING', 'REGISTRATION')`,
    [teamId],
  );
  return new Set(rows.map((row) => Number(row.id)));
}

/** Qui rafraîchir après un geste de roster, et sur quels tournois. */
export type TeamViewerScope = { userIds: number[]; tournamentIds: Set<number> };

/**
 * Les comptes dont le contexte de tournoi dépend de l'équipe — **tous** ses
 * membres en cours, plus `alsoUserIds` (qui vient de la quitter) — et les
 * tournois concernés ({@link teamStreamTournamentIds}). À lire sous le verrou
 * de l'équipe, après l'écriture : un membre arrivé ou parti y est compté.
 *
 * Tous les membres, et pas seulement l'auteur ou la cible du geste :
 * l'invitation à certifier (« équipe sans contact », celle du meneur) se juge
 * sur la composition de l'équipe, et le flux d'un coéquipier ouvert gardait
 * celle reçue à son ouverture jusqu'à sa reconnexion.
 */
export async function teamViewerScope(
  connection: Pick<PoolConnection, "execute">,
  teamId: number,
  alsoUserIds: readonly number[] = [],
): Promise<TeamViewerScope> {
  const [members] = await connection.execute<(RowDataPacket & { user_id: number })[]>(
    `SELECT user_id FROM bg_team_members WHERE team_id = ? AND left_at IS NULL`,
    [teamId],
  );
  const userIds = new Set<number>(alsoUserIds);
  for (const member of members) userIds.add(Number(member.user_id));
  return { userIds: [...userIds], tournamentIds: await teamStreamTournamentIds(connection, teamId) };
}

/**
 * Après un geste de roster commité : un flux de tournoi ne lit l'équipe du
 * lecteur (et ses rôles) qu'à son ouverture. Ceux de ces comptes, sur les
 * tournois concernés, sont fermés pour se reconnecter, et les invitations à
 * certifier de toute l'équipe sont oubliées (« équipe sans contact »,
 * invitation du meneur) — `session-streams.ts`, `certification-prompt-cache.ts`.
 * Les comptes et tournois viennent de {@link teamViewerScope}.
 */
export function refreshTeamViewers(
  teamId: number,
  userIds: Iterable<number>,
  tournamentIds: ReadonlySet<number>,
): void {
  forgetCertificationPromptsOfTeam(teamId);
  reconnectUserStreams(userIds, { tournamentIds });
}

/*
 * Roster d'une équipe en place : rôles des membres, exclusion, départ,
 * transfert de propriété, et l'équipe active d'un joueur.
 */

/**
 * Change les rôles d'un membre. Autorisé aux rôles de gestion (OWNER ou
 * MANAGER) ; un MANAGER ne touche pas aux rôles de l'OWNER.
 *
 * Rôles du demandeur **et** de la cible relus sous le verrou de l'équipe
 * (`withTeamRosterLock`) : lu avant, un `targetIsOwner` périmé réécrivait sans
 * `OWNER` les rôles d'un membre qui venait de recevoir la propriété, et
 * l'équipe restait sans propriétaire.
 */
export async function updateTeamMemberRoles(
  requesterId: number,
  teamId: number,
  memberUserId: number,
  roles: TeamRole[],
): Promise<void> {
  const scope = await withTeamRosterLock(teamId, async (connection) => {
    const requesterRoles = await lockMemberRoles(connection, teamId, requesterId);
    if (!requesterRoles) throw new Error("FORBIDDEN");
    if (!hasTeamManagementRole(requesterRoles)) throw new Error("FORBIDDEN");
    const requesterIsOwner = requesterRoles.includes("OWNER");
    await assertTermsAccepted(requesterId, connection);

    const targetRoles = await lockMemberRoles(connection, teamId, memberUserId);
    if (!targetRoles) throw new Error("MEMBER_NOT_FOUND");
    const targetIsOwner = targetRoles.includes("OWNER");

    if (targetIsOwner && !requesterIsOwner) {
      throw new Error("FORBIDDEN");
    }

    // Une liste vide est permise : un membre peut n'avoir aucun rôle (il arrive
    // ainsi d'une invitation sans rôle, et choisit lui-même ses rôles de jeu —
    // décision D71). Le propriétaire garde toujours `OWNER`.
    const filteredRoles = sanitizeRoles(roles).filter((role) => role !== "OWNER");

    const finalRoles = targetIsOwner
      ? (["OWNER", ...filteredRoles] as TeamRole[])
      : filteredRoles;

    await writeActiveMembership(
      connection,
      "roles_json = ?",
      [JSON.stringify(finalRoles)],
      teamId,
      memberUserId,
    );
    return teamViewerScope(connection, teamId);
  });
  // Rôle changé : un MANAGER rétrogradé gardait l'invitation du meneur (et les
  // gestes de gestion) jusqu'à sa reconnexion, un promu ne la recevait pas — et
  // ses coéquipiers, celle d'une « équipe sans contact » qui n'en est plus une.
  refreshTeamViewers(teamId, scope.userIds, scope.tournamentIds);
}

/**
 * Un membre choisit **ses propres rôles de jeu** (`COACH`, `TANK`, `DPS`,
 * `HEAL` — {@link SELF_ASSIGNABLE_ROLES}, décision D71). Ouvert à tout membre
 * en cours de l'équipe, pour lui seul ; ses rôles de direction (`OWNER`,
 * `MANAGER`, `CAPITAINE`) restent ceux que la gestion lui a donnés — aucun
 * chemin ne s'en sert pour se hisser.
 *
 * L'appartenance se juge **d'abord** ({@link findActiveMemberRowId}, sans
 * verrou) : un compte hors de l'équipe reçoit `NOT_A_MEMBER` quel que soit le
 * corps, sans ouvrir de transaction. Puis un code de direction ou inconnu dans
 * `roles` est **refusé** (`ROLE_NOT_SELF_ASSIGNABLE`) plutôt qu'ignoré : un
 * client qui croirait pouvoir se nommer capitaine doit l'apprendre. Enfin, sous
 * le verrou de **sa ligne de membre** seulement, prise par sa clé primaire
 * (`withMemberRowLock`, `lockMemberRowById`) : relus avant, les rôles de
 * direction réécrits par une modale de la gestion au même instant seraient
 * perdus, mais la ligne de l'équipe, elle, n'a pas à attendre un choix
 * cosmétique.
 *
 * Aucun flux n'est rafraîchi : un rôle de jeu ne change ni les gestes du
 * lecteur (`canDeclareTeamReady`, `hasTeamManagementRole` ne lisent que des
 * rôles de direction) ni l'invitation à certifier — aucun champ de
 * `TournamentViewerContext` ni de l'instantané ne lit `COACH`, `TANK`, `DPS`
 * ou `HEAL`. La fiche d'équipe n'a pas de flux : ses autres lecteurs la
 * relisent à leur prochain chargement, comme après tout geste du roster.
 *
 * @returns les rôles enregistrés.
 * @throws NOT_A_MEMBER, ROLE_NOT_SELF_ASSIGNABLE, TERMS_ACCEPTANCE_REQUIRED
 */
export async function updateOwnGameRoles(userId: number, teamId: number, roles: readonly string[]): Promise<TeamRole[]> {
  const memberRowId = await findActiveMemberRowId(teamId, userId);
  if (memberRowId === null) throw new Error("NOT_A_MEMBER");
  if (roles.some((role) => !SELF_ASSIGNABLE_ROLES.includes(role as TeamRole))) {
    throw new Error("ROLE_NOT_SELF_ASSIGNABLE");
  }
  // Dédoublonné avant tout verrou : au plus `SELF_ASSIGNABLE_ROLES.length` codes.
  const chosen = Array.from(new Set(roles)) as TeamRole[];
  return withMemberRowLock(async (connection) => {
    const current = await lockMemberRowById(connection, memberRowId);
    if (!current) throw new Error("NOT_A_MEMBER");
    await assertTermsAccepted(userId, connection);
    const finalRoles = sortTeamRoles(withOwnGameRoles(current, chosen));
    // Rien à changer : pas d'écriture (un double clic, un onglet périmé).
    if (JSON.stringify(finalRoles) !== JSON.stringify(current)) {
      if (!(await writeMemberRowRoles(connection, memberRowId, finalRoles))) throw new Error("NOT_A_MEMBER");
    }
    return finalRoles;
  });
}

/**
 * Exclut (kick) un membre. Autorisé aux rôles de gestion (OWNER ou MANAGER).
 * Le propriétaire ne peut pas être exclu, et nul ne peut s'exclure soi-même
 * via ce chemin (utiliser `leaveTeam`).
 *
 * Sous le verrou de l'équipe, comme le transfert : lu avant, un membre qui
 * recevait la propriété entre la lecture et l'écriture était exclu malgré
 * `CANNOT_KICK_OWNER`, emportant le seul `OWNER` de l'équipe.
 */
export async function removeTeamMember(requesterId: number, teamId: number, memberUserId: number): Promise<void> {
  const scope = await withTeamRosterLock(teamId, async (connection) => {
    const requesterRoles = await lockMemberRoles(connection, teamId, requesterId);
    if (!requesterRoles) throw new Error("FORBIDDEN");
    if (!hasTeamManagementRole(requesterRoles)) throw new Error("FORBIDDEN");
    await assertTermsAccepted(requesterId, connection);

    if (memberUserId === requesterId) {
      throw new Error("OWNER_CANNOT_LEAVE");
    }

    const targetRoles = await lockMemberRoles(connection, teamId, memberUserId);
    if (!targetRoles) throw new Error("MEMBER_NOT_FOUND");
    if (targetRoles.includes("OWNER")) {
      throw new Error("CANNOT_KICK_OWNER");
    }

    await writeActiveMembership(connection, "left_at = NOW()", [], teamId, memberUserId);
    return teamViewerScope(connection, teamId, [memberUserId]);
  });
  // Un flux de tournoi ne lit l'équipe du lecteur qu'à son ouverture : exclu,
  // il gardait l'invitation à certifier de son ancienne équipe (et son
  // engagement) jusqu'à la reconnexion. Le fermer fait reconnecter le client,
  // et la route recalcule le contexte (`session-streams.ts`) ; ses anciens
  // coéquipiers relisent le leur (composition changée).
  refreshTeamViewers(teamId, scope.userIds, scope.tournamentIds);
}

/**
 * Un membre quitte volontairement son équipe. Le propriétaire doit d'abord
 * transférer la propriété (`transferTeamOwnership`).
 *
 * Sous le verrou de l'équipe : lu avant, un membre qui recevait la propriété
 * pendant son départ partait avec, et l'équipe restait sans propriétaire.
 */
export async function leaveTeam(userId: number, teamId: number): Promise<void> {
  const scope = await withTeamRosterLock(teamId, async (connection) => {
    const roles = await lockMemberRoles(connection, teamId, userId);
    if (!roles) throw new Error("NOT_A_MEMBER");
    if (roles.includes("OWNER")) throw new Error("OWNER_MUST_TRANSFER");

    await writeActiveMembership(connection, "left_at = NOW()", [], teamId, userId);
    return teamViewerScope(connection, teamId, [userId]);
  });
  // Parti : ses flux de tournoi et ceux de l'équipe recalculent leur contexte
  // (voir `removeTeamMember`).
  refreshTeamViewers(teamId, scope.userIds, scope.tournamentIds);
}

/**
 * Équipe active d'un joueur (une seule, invariant du projet), **avec les rôles
 * qu'il y porte**.
 *
 * Les rôles voyagent avec l'équipe, et pas par un second appel : ils vivent sur
 * la ligne d'appartenance déjà lue, et l'appelant qui en a besoin est justement
 * celui qui ne peut pas se permettre une requête de plus — l'inscription les lit
 * sous le verrou du tournoi (voir `connection` ci-dessous).
 *
 * @param connection Connexion sur laquelle lire. **À fournir dès que l'appelant
 *   est dans une transaction** : sans elle, la fonction emprunte une *seconde*
 *   place du pool (25) alors que la première est retenue par la transaction. Un
 *   appelant qui tient en plus un verrou de ligne — l'inscription retient celle
 *   du tournoi — arme alors un convoi : le porteur du verrou attend une
 *   connexion que les transactions bloquées sur son verrou ne rendront pas, et
 *   rien ne se dénoue avant `innodb_lock_wait_timeout`.
 */
export async function getUserActiveTeam(
  userId: number,
  connection?: Pick<PoolConnection, "execute">,
): Promise<{ teamId: number; teamName: string; roles: TeamRole[] } | null> {
  const db = connection ?? (await getDatabase());
  const [rows] = await db.execute<
    (RowDataPacket & { team_id: number; team_name: string; roles_json: string })[]
  >(
    `SELECT tm.team_id, t.name AS team_name, tm.roles_json
     FROM bg_team_members tm
     JOIN bg_teams t ON t.id = tm.team_id
     WHERE tm.user_id = ?
       AND tm.left_at IS NULL
     LIMIT 1`,
    [userId],
  );

  if (rows.length === 0) return null;

  return {
    teamId: Number(rows[0].team_id),
    // Sans invisibles (`UNTRUSTED_NAMES.md`), éventuellement vide : le menu du
    // compte la montre et en fait son nom accessible.
    teamName: withoutInvisibles(String(rows[0].team_name)),
    roles: parseRoles(rows[0].roles_json),
  };
}

/**
 * {@link getUserActiveTeam} lue **une fois par rendu** (`requestCache`) : la
 * barre de navigation (`SiteShell`, `PublicHeader`) et les autres lecteurs d'un
 * même rendu serveur partagent la lecture au lieu d'en émettre une chacun
 * (`docs/features/DB_PERFORMANCE.md`). Hors transaction seulement — un appelant
 * qui tient une connexion passe par `getUserActiveTeam(userId, connection)`.
 */
export const getRequestActiveTeam: (userId: number) => ReturnType<typeof getUserActiveTeam> = requestCache(
  (userId: number) => getUserActiveTeam(userId),
);

/**
 * Transfère la propriété (`OWNER`) à un autre membre en cours de l'équipe.
 *
 * Tout se joue dans une transaction : compte du destinataire verrouillé en
 * toute première instruction (le verrou que prend la suppression de compte),
 * puis la ligne de l'équipe (`withTeamRosterLock`), puis les rôles des deux
 * membres **relus** sous ces verrous. Lus sur le pool, ils laissaient deux
 * issues : un destinataire parti entre la lecture et l'écriture ne recevait
 * rien pendant que l'ancien propriétaire perdait le rôle (équipe sans
 * `OWNER`, que le staff ne peut pas réparer sur une équipe réelle), et deux
 * transferts simultanés vers deux membres laissaient deux `OWNER`. Chaque
 * écriture doit en outre apparier exactement une ligne, sans quoi tout est
 * défait.
 */
export async function transferTeamOwnership(
  requesterId: number,
  teamId: number,
  newOwnerUserId: number,
): Promise<void> {
  if (requesterId === newOwnerUserId) {
    throw new Error("TRANSFER_TO_SELF");
  }

  let targetDeleted = false;
  const scope = await withTeamRosterLock(
    teamId,
    async (connection) => {
      const requesterRoles = await lockMemberRoles(connection, teamId, requesterId);
      if (!requesterRoles?.includes("OWNER")) {
        throw new Error("FORBIDDEN");
      }
      await assertTermsAccepted(requesterId, connection);

      const targetRoles = await lockMemberRoles(connection, teamId, newOwnerUserId);
      if (!targetRoles) {
        throw new Error("MEMBER_NOT_FOUND");
      }
      // Un compte anonymisé garde sa ligne d'appartenance : lui confier
      // l'équipe la laisserait sans personne capable d'ouvrir une session pour
      // la conduire, et l'état serait définitif — seul le propriétaire
      // transfère ou dissout, et il ne peut être ni exclu ni partir.
      if (targetDeleted) throw new Error("MEMBER_ACCOUNT_DELETED");

      const newOwnerRoles: TeamRole[] = ["OWNER", ...targetRoles.filter((r) => r !== "OWNER")];
      // Sans autre rôle, l'ancien propriétaire reste sans rôle : un membre peut
      // n'en avoir aucun et choisit ses rôles de jeu lui-même (D71) — lui poser
      // `DPS` lui donnait un rôle que personne n'a choisi.
      const oldOwnerRoles: TeamRole[] = requesterRoles.filter((r) => r !== "OWNER");

      await writeActiveMembership(
        connection,
        "roles_json = ?",
        [JSON.stringify(oldOwnerRoles)],
        teamId,
        requesterId,
      );
      await writeActiveMembership(
        connection,
        "roles_json = ?",
        [JSON.stringify(newOwnerRoles)],
        teamId,
        newOwnerUserId,
      );
      return teamViewerScope(connection, teamId);
    },
    async (connection) => {
      const [targetAccount] = await connection.execute<(RowDataPacket & { is_deleted: 0 | 1 })[]>(
        `SELECT is_deleted FROM bg_users WHERE id = ? FOR UPDATE`,
        [newOwnerUserId],
      );
      targetDeleted = targetAccount.length === 0 || targetAccount[0].is_deleted === 1;
    },
  );
  // Les deux rôles ont changé : les contextes de l'équipe se relisent.
  refreshTeamViewers(teamId, scope.userIds, scope.tournamentIds);
  // Transaction validée (`withTeamRosterLock` lève sinon) : le nouveau
  // propriétaire est prévenu, sans attendre.
  notifyTeamInviteInBackground("OWNERSHIP", teamId, newOwnerUserId, requesterId);
}
