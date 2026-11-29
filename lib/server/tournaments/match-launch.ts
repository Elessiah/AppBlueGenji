/**
 * Lancement d'un match : « Prêt » des parties, lancement forcé ou d'office,
 * inscription des casters (co-cast d'un stream ou stream à part) et
 * désignation de l'équipe hôte.
 *
 * Toute la règle vit dans le module pur `lib/shared/match-launch.ts` ; ce
 * fichier l'applique à la base, sous le verrou de la ligne du match, et publie
 * l'événement qui réveille les pages ouvertes — les « Prêt » voyagent ensuite
 * dans l'instantané du flux SSE, comme le reste du plateau.
 *
 * Voir `docs/features/MATCH_LAUNCH.md`.
 */
import type { PoolConnection, ResultSetHeader, RowDataPacket } from "mysql2/promise";
import { cached } from "@/lib/server/cache";
import { withConnection } from "@/lib/server/database";
import { parseRoles, toIso } from "@/lib/server/serialization";
import {
  allPartiesReady,
  canDeclareTeamReady,
  castBeforeLaunch,
  castBlockReason,
  currentLaunchState,
  isAutoLaunchDue,
  launchPairingKey,
  launchReadiness,
  launchedForCurrentPairing,
  launchStateIsCurrent,
  matchLaunchPhase,
  unreadyTeamsAtDeadline,
  type CastBlock,
  type CasterIdentity,
  type LaunchViewerRole,
  type MatchLaunchInput,
} from "@/lib/shared/match-launch";
import { isMatchCastable, parseStreamUrlInput, type MatchLiveTrigger } from "@/lib/shared/live-streams";
import { parseCastBattletagInput } from "@/lib/shared/cast-settings";
import {
  groupNoRefereeAlerts,
  normalizeFirstMap,
  refereeBlockReason,
  refereeDecision,
  type NoRefereeCandidate,
} from "@/lib/shared/match-referee";
import { formatRoundSelfManagementLog } from "@/lib/shared/bot-logs";
import { matchRoundLabel } from "@/lib/shared/discord-notifications";
import { sendBotLog } from "@/lib/server/bot-integration";
import type { MatchStatus, TeamRole, TournamentGame } from "@/lib/shared/types";
import {
  casterIdentityOf,
  loadCastEligibility,
  loadCastBlocks,
  loadEligibleCasterIds,
  loadRefereeStanding,
  refereeObjectionUpheld,
  type CasterIdentityRow,
  type RefereeStanding,
} from "./cast-eligibility";
import { announceCastChange, queueCastChange, type CastPairing } from "./cast-notices";
import { queueProdChange } from "./prod-notices";
import { heldPlanningRowSql, PROD_ROLE_SQL } from "./prod-sql";
import { announceStaffMatchAction } from "./staff-action-logs";
import { actingUserId, applyCastSettings, PLAIN_CAST_ACCESS, type CastAccess, type SessionActor, type CastSettings, type CastSettingsOutcome } from "./cast-settings";
import { sessionHolds, type SessionRights } from "@/lib/shared/player-view";
import {
  lockMatchCasters,
  lockMatchStreams,
  pruneMatchStreams,
  unmarkUncastMatches,
  type MatchCasterLink,
  type MatchStreamRow,
} from "./match-casters";
import { retryOnDeadlock } from "./deadlock-retry";
import { withShortLockWait } from "./lock-wait";
import { lockTournamentRow, lockTournamentRowShared } from "./registration";
import { isTransactionAbortedOn } from "@/lib/server/mysql-errors";
import { activeMemberSql } from "./match-players";
import { announceRefereeChange, announceRefereeChanges, queueRefereeChange, type RefereeChange } from "./referee-notices";
import { loadMatchLogRow, matchLogSubject } from "./match-log-subject";
import { noRefereeAlertKey, queueRefereeAlert, queueRoundNoRefereeAlert } from "./bot-logs";
import { sqlPlaceholders } from "@/lib/server/sql-placeholders";
import { publishMatchUpdatedEvent } from "./notifications";
import { loadRoundSlots } from "./round-map-slots";
import { inTransaction, transact } from "./transaction";
import { nullableId } from "@/lib/shared/nullable-id";
import { failureDiagnostic } from "@/lib/server/failure-reason";
import { lockedSuspendedUserIds, userSuspendedSql } from "@/lib/server/suspension-sql";
import type { ProdNoticeKind } from "@/lib/shared/match-prod";
import { isTournamentPublished } from "@/lib/shared/tournament-visibility";

/** La ligne d'un match telle que le lancement la lit, sans ses casters. */
export type LaunchMatchBaseRow = RowDataPacket & {
  id: number;
  tournament_id: number;
  tournament_state: string;
  /**
   * Date de publication du tournoi (`start_visibility_at`), lue avec le
   * contexte du lancement (`readLaunchContext`) ; absente quand la ligne vient
   * d'ailleurs — {@link assertCastTournamentVisible} la relit alors.
   */
  tournament_visible_at?: Date | string | null;
  /** Jeu du tournoi : la condition de cast et d'arbitrage en dépend (Battle.net en Overwatch seulement). */
  tournament_game: TournamentGame;
  /** Option du tournoi : matchs planifiés par l'arbitrage (1). */
  referee_scheduling: number | null;
  /** Option du tournoi : phase de lancement (« Prêt », modale) allumée (1). */
  match_launch_phase: number | null;
  /** Clôture par forfait, lue pour refuser un « Prêt » tardif (`MATCH_LAUNCH_FORFEITED`). */
  forfeit_team_id?: number | null;
  double_forfeit?: number | null;
  status: MatchStatus;
  is_bye: number;
  team1_id: number | null;
  team2_id: number | null;
  team1_is_ghost: number | null;
  team2_is_ghost: number | null;
  start_at: Date | string | null;
  lobby_opened_at: Date | string | null;
  launch_pairing: string | null;
  launched_at: Date | string | null;
  team1_ready_at: Date | string | null;
  team2_ready_at: Date | string | null;
  host_team_id: number | null;
  /** Arbitre désigné (`docs/features/MATCH_REFEREE.md`), son « Prêt », l'autogestion. */
  referee_user_id: number | null;
  referee_ready_at: Date | string | null;
  self_managed: number | null;
  /** Prod du match (`docs/features/MATCH_PROD.md`) : jamais caster du même match. */
  prod_user_id?: number | null;
  /**
   * Diffusion du match (`lib/shared/live-streams.ts`) : lues sous le verrou
   * parce qu'un caster règle le mode d'antenne en s'inscrivant, et dans la même
   * transaction (`docs/features/CAST_SETTINGS.md`).
   */
  live_trigger: MatchLiveTrigger | null;
  /** Le caster qui a posé le mode d'antenne (`lib/shared/live-trigger-owner.ts`), `null` : le staff. */
  live_trigger_user_id: number | null;
  live_started_at: Date | string | null;
  /** La manche du match : l'alerte « sans arbitre » d'un match sans horaire est groupée par manche. */
  phase_id?: number | null;
  bracket?: string | null;
  round_number?: number | null;
};

/**
 * La ligne d'un match avec ses casters (`bg_match_casters`), relus avec elle :
 * sous verrou par `lockLaunchMatch`, par lot pour la modale.
 */
export type LaunchMatchRow = LaunchMatchBaseRow & {
  casters: MatchCasterLink[];
  /**
   * L'arbitre désigné remplit-il encore la condition d'arbitrage
   * (`refereeEligibilityBlock`) ? Faux sans arbitre. Un arbitre devenu
   * inéligible n'est plus une partie : son « Prêt » n'est pas attendu.
   */
  refereeEligible: boolean;
  /**
   * Ce que le verrou a lu de l'arbitre désigné (`lockLaunchMatch`) : sa
   * condition, son opposition, et s'il joue le match (`null` : non calculé, match
   * déjà lancé ou arbitre déjà écarté). Absent hors verrou (lecture par lot de la
   * modale) : les gestes qui en ont besoin le relisent.
   */
  refereeStanding?: (RefereeStanding & { plays: boolean | null }) | null;
};

const LAUNCH_MATCH_COLUMNS = `
  m.id, m.tournament_id, t.state AS tournament_state, t.game AS tournament_game, t.referee_scheduling, t.match_launch_phase,
  m.status, m.is_bye,
  m.team1_id, m.team2_id, t1.is_ghost AS team1_is_ghost, t2.is_ghost AS team2_is_ghost,
  m.start_at, m.lobby_opened_at, m.launch_pairing, m.launched_at, m.team1_ready_at,
  m.team2_ready_at, m.host_team_id, m.referee_user_id, m.referee_ready_at, m.self_managed,
  m.prod_user_id, m.live_trigger, m.live_trigger_user_id, m.live_started_at,
  m.phase_id, m.bracket, m.round_number, m.forfeit_team_id, m.double_forfeit`;

const LAUNCH_MATCH_FROM = `
  FROM bg_matches m
  JOIN bg_tournaments t ON t.id = m.tournament_id
  LEFT JOIN bg_teams t1 ON t1.id = m.team1_id
  LEFT JOIN bg_teams t2 ON t2.id = m.team2_id`;

/**
 * L'état de lancement de la ligne **valable pour son appariement courant**
 * (`currentLaunchState`) : ce qui a été posé pour une paire d'équipes que le
 * moteur a depuis remplacée sur place ne compte pas.
 */
export function rowLaunchState(row: LaunchMatchBaseRow) {
  return currentLaunchState(
    {
      launchPairing: row.launch_pairing ?? null,
      lobbyOpenedAt: toIso(row.lobby_opened_at),
      launchedAt: toIso(row.launched_at),
      team1ReadyAt: toIso(row.team1_ready_at),
      team2ReadyAt: toIso(row.team2_ready_at),
    },
    nullableId(row.team1_id),
    nullableId(row.team2_id),
  );
}

export function toLaunchInput(row: LaunchMatchBaseRow): MatchLaunchInput {
  return {
    status: row.status,
    team1Id: nullableId(row.team1_id),
    team2Id: nullableId(row.team2_id),
    startAt: toIso(row.start_at),
    launchedAt: rowLaunchState(row).launchedAt,
    refereeScheduling: Number(row.referee_scheduling ?? 0) === 1,
    launchPhase: Number(row.match_launch_phase ?? 0) === 1,
  };
}

/** Colonne « prêt » de chaque partie de la ligne du match (les casters ont la leur, `bg_match_casters.ready_at`). */
const READY_AT_COLUMNS: Record<
  Exclude<LaunchViewerRole, "CASTER">,
  "team1_ready_at" | "team2_ready_at" | "referee_ready_at"
> = {
  TEAM1: "team1_ready_at",
  TEAM2: "team2_ready_at",
  MATCH_REFEREE: "referee_ready_at",
};

/**
 * Les « Prêt » de la ligne. `casters` remplace ceux de la ligne quand
 * l'appelant les a filtrés (la modale tait un caster inéligible).
 */
export function rowReadiness(row: LaunchMatchRow, casters: readonly MatchCasterLink[] = row.casters) {
  const launch = rowLaunchState(row);
  const current = launchStateIsCurrent(row.launch_pairing ?? null, nullableId(row.team1_id), nullableId(row.team2_id));
  return launchReadiness({
    team1ReadyAt: launch.team1ReadyAt,
    team2ReadyAt: launch.team2ReadyAt,
    team1IsGhost: Number(row.team1_is_ghost ?? 0) === 1,
    team2IsGhost: Number(row.team2_is_ghost ?? 0) === 1,
    casters: casters.map((caster) => ({
      userId: caster.userId,
      readyAt: current ? toIso(caster.readyAt) : null,
    })),
    // Sans arbitre — ou arbitre devenu inéligible —, rien n'est attendu de ce côté.
    referee:
      row.referee_user_id !== null && row.refereeEligible
        ? { readyAt: current ? toIso(row.referee_ready_at) : null, userId: Number(row.referee_user_id) }
        : null,
  });
}

/**
 * Rattache l'état de lancement de la ligne à son appariement courant avant
 * toute écriture : si l'empreinte stockée décrit une autre paire d'équipes, les
 * « Prêt », l'ouverture et le lancement qu'elle portait sont effacés en base,
 * puis l'empreinte est réécrite. Sans ce ménage, un « Prêt » posé maintenant
 * côtoierait en base celui de l'équipe d'avant, que la lecture rejetterait
 * pourtant — et l'empreinte neuve le ressusciterait.
 */
async function adoptCurrentPairing(
  connection: PoolConnection,
  row: LaunchMatchRow,
  currentRead = false,
  prodAccounts?: ReadonlyMap<number, ProdAccount>,
  prodPlayers?: ReadonlySet<number>,
): Promise<boolean> {
  const { reset, players } = await resetForNewPairing(connection, row, currentRead);
  // Après la remise à zéro : un appariement neuf n'est pas encore lancé.
  // `prodPlayers` : la réponse déjà lue pour tous les matchs de l'entretien
  // (`prodPlayersByMatch`), reprise quand la remise à zéro n'a rien relu.
  const prodReleased = await releaseUnfitProd(connection, row, currentRead, {
    accounts: prodAccounts,
    players: players ?? prodPlayers ?? null,
  });
  return reset || prodReleased;
}

/** Ce que le lancement relit du compte de la prod (`docs/features/MATCH_PROD.md`). */
type ProdAccount = { deleted: boolean; holdsProd: boolean; suspended: boolean };

type ProdAccountRow = RowDataPacket & { id: number; is_deleted: number | null; holds_prod: number | null; suspended?: number | null };

/**
 * Les comptes des prods `ids`, en **une** lecture. `currentRead` (un
 * instantané a précédé le verrou du match) : lecture courante, verrouillée en
 * partage, puis la suspension relue de même (`lockedSuspendedUserIds`, après
 * les comptes — l'ordre de `suspendAccount`) ; la sous-requête `EXISTS` d'une
 * lecture verrouillée lirait, elle, l'instantané. Sinon une lecture ordinaire,
 * suspension comprise, toute de la même vue.
 */
async function loadProdAccounts(
  connection: PoolConnection,
  ids: readonly number[],
  currentRead: boolean,
): Promise<Map<number, ProdAccount>> {
  const users = [...new Set(ids)].sort((a, b) => a - b);
  if (users.length === 0) return new Map();
  const suspendedColumn = currentRead ? "" : `, ${userSuspendedSql("u.id")} AS suspended`;
  const [rows] = await connection.execute<ProdAccountRow[]>(
    `SELECT u.id, u.is_deleted, ${PROD_ROLE_SQL} AS holds_prod${suspendedColumn}
       FROM bg_users u WHERE u.id IN (${sqlPlaceholders(users.length)})${currentRead ? " LOCK IN SHARE MODE" : ""}`,
    users,
  );
  const suspended = currentRead ? await lockedSuspendedUserIds(connection, users) : null;
  return new Map(
    rows.map((account) => [
      Number(account.id),
      {
        deleted: Number(account.is_deleted ?? 0) === 1,
        holdsProd: Number(account.holds_prod ?? 0) === 1,
        suspended: suspended ? suspended.has(Number(account.id)) : Number(account.suspended ?? 0) === 1,
      },
    ]),
  );
}

/** Pourquoi la prod quitte sa place : un avis de {@link ProdNoticeKind}, ou son compte effacé (`DELETED`, sans avis). */
type ProdUnfitness = Exclude<ProdNoticeKind, "ASSIGNED" | "PLANNED" | "RELEASED"> | "DELETED";

/**
 * Pourquoi la prod du match n'en est plus une : compte effacé (`DELETED`),
 * suspendu (`UNAVAILABLE`, sans dire pourquoi), permission `prod` perdue
 * (`INELIGIBLE`), ou elle joue désormais le match — son équipe vient d'y être
 * placée, ou elle a rejoint une des deux équipes (`JOINED_TEAM`, lu par
 * `plays` seulement si le compte convient). `null` : elle le reste.
 */
async function prodUnfitness(account: ProdAccount | undefined, plays: () => Promise<boolean>): Promise<ProdUnfitness | null> {
  if (!account || account.deleted) return "DELETED";
  if (account.suspended) return "UNAVAILABLE";
  if (!account.holdsProd) return "INELIGIBLE";
  return (await plays()) ? "JOINED_TEAM" : null;
}

/** Ce que {@link releaseUnfitProd} lit et réécrit de la ligne du match (verrouillée). */
export type ProdReleaseRow = Pick<LaunchMatchBaseRow, "id" | "team1_id" | "team2_id" | "launched_at"> & {
  status: string;
  prod_user_id?: number | null;
};

/** Le match peut-il encore perdre sa prod d'office (ni lancé, ni joué) ? */
function holdsReleasableProd(row: ProdReleaseRow): boolean {
  return nullableId(row.prod_user_id ?? null) !== null && row.launched_at === null && row.status !== "COMPLETED";
}

/**
 * La prod qui ne peut plus l'être ({@link prodUnfitness}) quitte sa place
 * d'office, sous le verrou du match, **avant** tout lancement : tant que le
 * match n'est ni lancé ni joué — un direct en cours n'est pas coupé, comme un
 * caster (`releaseIneligibleCasters`). Annoncé après le commit
 * (`queueProdChange` : journal du staff sans nom, avis au compte — aucun à un
 * compte effacé).
 *
 * Aussi appelée par « Faire la prod » (`claimMatchProd`) : une prod tue à
 * l'affichage ne doit pas tenir la place contre celle qui la prend.
 *
 * `known.accounts` : comptes déjà relus (entretien, une lecture par passe) ;
 * `known.players` : les joueurs du match parmi casters et prod, déjà relus par
 * la remise à zéro (`null` : non relus).
 *
 * Rend `true` quand la place a été rendue.
 */
export async function releaseUnfitProd(
  connection: PoolConnection,
  row: ProdReleaseRow,
  currentRead: boolean,
  known: { accounts?: ReadonlyMap<number, ProdAccount>; players: ReadonlySet<number> | null } = { players: null },
): Promise<boolean> {
  if (!holdsReleasableProd(row)) return false;
  const prodId = Number(row.prod_user_id);
  const account = known.accounts?.has(prodId)
    ? known.accounts.get(prodId)
    : (await loadProdAccounts(connection, [prodId], currentRead)).get(prodId);
  const reason = await prodUnfitness(account, async () =>
    (known.players ?? (await playingUserIds(connection, row, [prodId], currentRead))).has(prodId),
  );
  if (reason === null) return false;
  await connection.execute(`UPDATE bg_matches SET prod_user_id = NULL, prod_planned = 0 WHERE id = ? AND prod_user_id = ?`, [row.id, prodId]);
  row.prod_user_id = null;
  queueProdChange(connection, {
    matchId: Number(row.id),
    log: reason === "DELETED" ? "ACCOUNT_DELETION" : reason,
    notices: reason === "DELETED" ? [] : [{ userId: prodId, kind: reason }],
    pairing: castPairingOf(row),
  });
  return true;
}

/**
 * La remise à zéro de {@link adoptCurrentPairing}. `reset` : un caster a été
 * retiré ; `players` : les joueurs du match parmi casters et prod, relus une
 * fois pour les deux contrôles (`null` : rien relu). `currentRead` : lectures
 * courantes, verrouillées en partage, comme celles de la prod.
 */
async function resetForNewPairing(
  connection: PoolConnection,
  row: LaunchMatchRow,
  currentRead: boolean,
): Promise<{ reset: boolean; players: ReadonlySet<number> | null }> {
  const key = launchPairingKey(nullableId(row.team1_id), nullableId(row.team2_id));
  if (key === null || row.launch_pairing === key) return { reset: false, players: null };
  await connection.execute(
    `UPDATE bg_matches
     SET launch_pairing = ?, lobby_opened_at = NULL, launched_at = NULL,
         team1_ready_at = NULL, team2_ready_at = NULL, referee_ready_at = NULL
     WHERE id = ?`,
    [key, row.id],
  );
  // Les réservations des annonces (« Prêt », départ, brief du salon,
  // `bg_match_start_notices`) suivent le lancement remis à zéro : un
  // appariement qui revient (A:B → A:C → A:B après deux corrections de score)
  // retrouverait sinon les siennes, et ni l'appel aux « Prêt » ni le brief ne
  // repartiraient à la réouverture — comme pour un lancement défait.
  // Première adoption (empreinte vide) : aucune réservation n'a pu être posée,
  // et le DELETE prendrait un verrou d'intervalle inutile sous le verrou du match.
  // Le check-in (`LOBBY\_BRIEF%`, `./lobby-brief`) reste réservé : réservé par
  // engagée, il ne part qu'une fois par match, réappariement compris — celle
  // qui arrive reçoit le sien, celle qui reste n'est pas rebriefée.
  if (row.launch_pairing !== null) {
    await connection.execute(
      `DELETE FROM bg_match_start_notices WHERE match_id = ? AND phase NOT LIKE 'LOBBY\\_BRIEF%'`,
      [row.id],
    );
  }
  row.launch_pairing = key;
  row.lobby_opened_at = null;
  row.launched_at = null;
  row.team1_ready_at = null;
  row.team2_ready_at = null;
  row.referee_ready_at = null;
  // L'arbitre désigné qui joue l'appariement qui arrive ne peut plus l'arbitrer.
  // Le verrou vient de poser la même question sur les mêmes équipes : sa
  // réponse est reprise (relue seulement quand il ne l'a pas calculée).
  if (row.referee_user_id !== null && (await refereePlaysMatch(connection, row))) {
    const refereeId = Number(row.referee_user_id);
    await connection.execute(`UPDATE bg_matches SET referee_user_id = NULL WHERE id = ?`, [row.id]);
    row.referee_user_id = null;
    row.refereeEligible = false;
    queueRefereeChange(connection, { kind: "AUTO_RELEASED", matchId: Number(row.id), refereeId, reason: "JOINED_TEAM" });
  }
  // Un caster ou la prod peut s'inscrire sur un match dont les créneaux sont
  // encore vides — l'inscription ne peut alors rien vérifier. Si l'appariement
  // qui arrive compte son équipe, il joue ce match : il ne peut plus le caster
  // ni en faire la prod. Deux lectures pour casters et prod ensemble, sous le
  // verrou du match (et non deux par compte).
  const prodId = holdsReleasableProd(row) ? Number(row.prod_user_id) : null;
  const asked = [...row.casters.map((caster) => caster.userId), ...(prodId === null ? [] : [prodId])];
  if (asked.length === 0) return { reset: false, players: null };
  const players = await playingUserIds(connection, row, asked, currentRead);
  if (row.casters.length === 0) return { reset: false, players };
  await connection.execute(`UPDATE bg_match_casters SET ready_at = NULL WHERE match_id = ?`, [row.id]);
  for (const caster of row.casters) caster.readyAt = null;

  const playing = row.casters.map((caster) => caster.userId).filter((id) => players.has(id));
  if (playing.length === 0) return { reset: false, players };
  await connection.execute(
    `DELETE FROM bg_match_casters WHERE match_id = ? AND user_id IN (${playing.map(() => "?").join(", ")})`,
    [row.id, ...playing],
  );
  row.casters = row.casters.filter((caster) => !playing.includes(caster.userId));
  await dropTriggerOwner(connection, row, playing);
  await pruneMatchStreams(connection, Number(row.id), { casters: row.casters });
  await unmarkIfUncast(connection, row);
  for (const casterId of playing) {
    // Annoncé comme tout retrait d'office (journal du staff, avis au caster),
    // après le commit de la transaction appelante : `inTransaction` ici,
    // `flushBotLogs` pour l'entretien.
    queueCastChange(connection, {
      kind: "AUTO_RELEASED",
      matchId: Number(row.id),
      casterId,
      reason: "JOINED_TEAM",
      pairing: castPairingOf(row),
    });
  }
  return { reset: true, players };
}

/**
 * Un caster retiré d'office qui avait posé le mode d'antenne n'en est plus le
 * propriétaire : le mode reste au match, sans maître
 * (`lib/shared/live-trigger-owner.ts`), comme au départ volontaire
 * (`releaseMatchCast`). Sans quoi le staff et les co-casters resteraient
 * refusés (`LIVE_TRIGGER_NOT_OWNED`) au nom d'un caster parti.
 */
async function dropTriggerOwner(
  connection: PoolConnection,
  row: LaunchMatchRow,
  leaving: readonly number[],
): Promise<void> {
  const owner = nullableId(row.live_trigger_user_id);
  if (owner === null || !leaving.includes(owner)) return;
  await connection.execute(`UPDATE bg_matches SET live_trigger_user_id = NULL WHERE id = ?`, [row.id]);
  row.live_trigger_user_id = null;
}

/**
 * Après un retrait de caster et le ménage de ses streams : le match resté sans
 * caster, ni stream, n'est plus casté (`unmarkUncastMatches`) — la règle du
 * départ volontaire (`releaseMatchCast`), pour tous les retraits d'office.
 * Rend `true` quand le match a été démarqué.
 */
async function unmarkIfUncast(connection: PoolConnection, row: LaunchMatchRow): Promise<boolean> {
  if (row.casters.length > 0 || (row.live_trigger ?? null) === null) return false;
  if ((await unmarkUncastMatches(connection, [Number(row.id)])) === 0) return false;
  row.live_trigger = null;
  row.live_trigger_user_id = null;
  row.live_started_at = null;
  return true;
}

/** L'arbitre désigné joue-t-il le match ? Réponse du verrou quand il l'a calculée. */
async function refereePlaysMatch(connection: PoolConnection, row: LaunchMatchRow): Promise<boolean> {
  const known = row.refereeStanding?.plays;
  if (known !== undefined && known !== null) return known;
  return (await resolveTeamParty(connection, row, Number(row.referee_user_id))) !== null;
}

/** Colonnes propres à la ligne du match, relues sous verrou par `lockLaunchMatch`. */
const LAUNCH_MATCH_OWN_COLUMNS = `
  m.id, m.tournament_id, m.status, m.is_bye, m.team1_id, m.team2_id,
  m.start_at, m.lobby_opened_at, m.launch_pairing, m.launched_at, m.team1_ready_at,
  m.team2_ready_at, m.host_team_id, m.referee_user_id, m.referee_ready_at, m.self_managed,
  m.prod_user_id, m.live_trigger, m.live_trigger_user_id, m.live_started_at,
  m.phase_id, m.bracket, m.round_number`;

/**
 * L'arbitre peut-il encore « jouer le match » ? Avant un lancement **de cet
 * appariement** (un lancement d'avant un réappariement ne compte pas) — la
 * règle de `castBeforeLaunch` et de `KEPT_REFEREE_SQL`, sans exclure un match
 * joué, dont la lecture ne change pas.
 */
function refereePlayCounts(base: LaunchMatchBaseRow): boolean {
  // Empreinte absente de la ligne = aucun appariement lancé connu (`null`).
  return !launchedForCurrentPairing({ ...base, launch_pairing: base.launch_pairing ?? null });
}

/**
 * Relit le match **sous verrou** de sa seule ligne : les tables jointes ne sont
 * que lues, et verrouiller la ligne du tournoi ferait attendre tout le moteur
 * derrière un clic sur « Prêt ».
 *
 * Deux requêtes et non une jointure en `FOR UPDATE OF m` : la production tourne
 * sous **MariaDB**, qui ne connaît pas la clause `OF` (erreur de syntaxe, qui
 * faisait échouer tout lancement anticipé de tournoi), et un `FOR UPDATE` nu
 * sur la jointure verrouillerait aussi le tournoi et les deux équipes. La ligne
 * du match est donc lue seule sous verrou — lecture *courante*, jamais
 * périmée —, puis l'état du tournoi et le statut fantôme des engagées par une
 * lecture ordinaire : le premier est verrouillé par le moteur quand il compte
 * (la transaction qui le modifie le voit), le second ne change pas.
 *
 * Ses casters sont relus ensuite (`lockMatchCasters`, table seule). Verrou du
 * match pris en **première instruction** de la transaction : toute écriture sur
 * un caster passe par lui, l'instantané se prend après (la lecture du contexte,
 * ci-dessous), et une lecture ordinaire suffit — pas de `FOR UPDATE` sur un
 * intervalle vide, que partagent tous les matchs voisins sans caster (deux
 * inscriptions simultanées s'interbloquaient). Quand un instantané a précédé
 * le verrou (`snapshotBeforeLock` : l'entretien des lancements et l'autogestion
 * d'une manche lisent d'abord leurs candidats), seule la lecture verrouillante
 * est *courante* et elle est gardée.
 *
 * `known` : la ligne du même match déjà lue **dans cette transaction** par une
 * lecture ordinaire (l'entretien lit ses candidats avec tournoi et équipes
 * joints). Son contexte vient du même instantané que la lecture ci-dessous :
 * il la remplace tant que l'appariement relu sous verrou est le sien — un
 * aller-retour de moins par candidat, sous verrou.
 */
async function lockLaunchMatch(
  connection: PoolConnection,
  matchId: number,
  snapshotBeforeLock = false,
  known?: LaunchMatchBaseRow,
): Promise<LaunchMatchRow | null> {
  const [rows] = await connection.execute<LaunchMatchBaseRow[]>(
    `SELECT ${LAUNCH_MATCH_OWN_COLUMNS} FROM bg_matches m WHERE m.id = ? LIMIT 1 FOR UPDATE`,
    [matchId],
  );
  const base = rows[0];
  if (!base) return null;

  const context = sameLaunchContext(known, base) ? known : (await readLaunchContext(connection, base))[0];
  // Même effet que l'ancienne jointure interne : un match dont le tournoi a
  // disparu n'est pas un match à lancer.
  const tournamentState = context?.tournament_state ?? null;
  if (!context || tournamentState === null) return null;
  return finishLaunchRow(connection, matchId, base, context, tournamentState, snapshotBeforeLock);
}

/** Tournoi et engagées de la ligne : ceux d'une lecture ordinaire, hors verrou. */
type LaunchContextRow = RowDataPacket & {
  tournament_state: string | null;
  tournament_visible_at?: Date | string | null;
  tournament_game: TournamentGame | null;
  referee_scheduling: number | null;
  match_launch_phase: number | null;
  team1_is_ghost: number | null;
  team2_is_ghost: number | null;
};

/** La ligne déjà lue décrit-elle le même match, au même appariement, que la ligne verrouillée ? */
function sameLaunchContext(
  known: LaunchMatchBaseRow | undefined,
  base: LaunchMatchBaseRow,
): known is LaunchMatchBaseRow {
  return (
    known !== undefined &&
    Number(known.id) === Number(base.id) &&
    Number(known.tournament_id) === Number(base.tournament_id) &&
    nullableId(known.team1_id) === nullableId(base.team1_id) &&
    nullableId(known.team2_id) === nullableId(base.team2_id)
  );
}

async function readLaunchContext(connection: PoolConnection, base: LaunchMatchBaseRow): Promise<LaunchContextRow[]> {
  // Une seule lecture du tournoi (jointure externe : un tournoi disparu rend
  // une ligne au `tournament_state` nul, comme les sous-requêtes d'avant).
  const [context] = await connection.execute<LaunchContextRow[]>(
    `SELECT
       t.state AS tournament_state,
       t.game AS tournament_game,
       t.referee_scheduling AS referee_scheduling,
       t.match_launch_phase AS match_launch_phase,
       t.start_visibility_at AS tournament_visible_at,
       (SELECT is_ghost FROM bg_teams WHERE id = ?) AS team1_is_ghost,
       (SELECT is_ghost FROM bg_teams WHERE id = ?) AS team2_is_ghost
     FROM (SELECT 1 AS one) AS anchor
     LEFT JOIN bg_tournaments t ON t.id = ?`,
    [nullableId(base.team1_id), nullableId(base.team2_id), base.tournament_id],
  );
  return context;
}

async function finishLaunchRow(
  connection: PoolConnection,
  matchId: number,
  base: LaunchMatchBaseRow,
  context: Pick<
    LaunchContextRow,
    "tournament_visible_at" | "tournament_game" | "referee_scheduling" | "match_launch_phase" | "team1_is_ghost" | "team2_is_ghost"
  >,
  tournamentState: string,
  snapshotBeforeLock: boolean,
): Promise<LaunchMatchRow> {
  // Le jeu, lu ici et jamais ailleurs : la condition de cast et d'arbitrage en
  // dépend (Battle.net en Overwatch seulement). Posé **avant** de juger
  // l'arbitre ; un jeu illisible retombe sur Overwatch, la règle la plus stricte.
  base.tournament_game = context.tournament_game ?? "OW";
  // Avant le départ, un arbitre qui joue désormais le match (roster rejoint
  // sans changer d'appariement) ne compte plus : sinon le lancement attendrait
  // un « Prêt » d'arbitre qu'il ne peut plus donner (il clique en joueur).
  //
  // Condition et opposition se lisent en une seule requête sur sa ligne
  // (`loadRefereeStanding`). Une opposition retenue ferme l'arbitrage : un
  // arbitre que le balayage n'aurait pas retiré (échec en cours de route) ne
  // compte plus, comme un inéligible — le lancement ne l'attend pas, un autre
  // peut prendre le match.
  const refereeId = nullableId(base.referee_user_id);
  let refereeStanding: LaunchMatchRow["refereeStanding"] = null;
  if (refereeId !== null) {
    const standing = await loadRefereeStanding(connection, refereeId, base.tournament_game);
    const plays =
      standing.block === null && !standing.objection && refereePlayCounts(base)
        ? (await resolveTeamParty(connection, base, refereeId)) !== null
        : null;
    refereeStanding = { ...standing, plays };
  }
  const refereeEligible =
    refereeStanding !== null &&
    refereeStanding.block === null &&
    !refereeStanding.objection &&
    refereeStanding.plays !== true;
  const row: LaunchMatchRow = Object.assign(base, {
    casters: await lockMatchCasters(connection, matchId, !snapshotBeforeLock),
    refereeEligible,
    refereeStanding,
  });
  row.tournament_state = tournamentState;
  if (context.tournament_visible_at !== undefined) row.tournament_visible_at = context.tournament_visible_at;
  row.referee_scheduling = context.referee_scheduling ?? 0;
  row.match_launch_phase = context.match_launch_phase ?? 0;
  row.team1_is_ghost = context.team1_is_ghost ?? null;
  row.team2_is_ghost = context.team2_is_ghost ?? null;
  return row;
}

/** Le lecteur est-il l'arbitre désigné du match, et le reste-t-il (`refereeEligible`) ? */
function isEligibleReferee(
  row: { referee_user_id?: number | null; refereeEligible?: boolean },
  userId: number,
): boolean {
  return row.refereeEligible === true && nullableId(row.referee_user_id ?? null) === userId;
}

/** Partie que le lecteur représente dans ce match, et sa qualité à y agir. */
export type MatchParty = { role: LaunchViewerRole; canDeclareReady: boolean };

/** Le match tel que le juge `resolveMatchParty`. */
type PartyMatch = {
  team1_id: number | null;
  team2_id: number | null;
  casters: readonly Pick<MatchCasterLink, "userId">[];
  referee_user_id?: number | null;
  refereeEligible?: boolean;
  /**
   * Jeu du tournoi, requis : un appelant qui l'oublie ne compile pas. `null`
   * (sans casters à juger) retombe sur Overwatch, la règle la plus stricte.
   */
  tournament_game: TournamentGame | null;
};

/**
 * Ce que la **session** permet au lecteur, au-delà de son compte : pendant
 * une incarnation (`ADMIN_ROLE_IMPERSONATION.md`), ses casts et arbitrages
 * désignés ne comptent que si les rôles incarnés ouvrent `live` /
 * `tournaments` (vue joueur : ni l'un ni l'autre) — l'éligibilité se lit en
 * base (`is_admin`, rôles), que l'incarnation ne change pas. Requis : un
 * appelant qui l'oublie ne compile pas ; des rôles absents valent « aucun ».
 */
export type PartySession = SessionRights;

/**
 * Le lecteur est-il partie de ce match — joueur d'une des deux engagées
 * (appartenance **en cours**, ou entrée solo), un de ses casters, ou son
 * arbitre désigné ? En vue joueur, seul le rôle de joueur compte.
 */
export async function resolveMatchParty(
  connection: PoolConnection,
  match: PartyMatch,
  userId: number,
  session: PartySession,
): Promise<MatchParty | null> {
  const party = await resolvePartyOrRefusal(connection, match, userId, session);
  return typeof party === "string" ? null : party;
}

/**
 * `resolveMatchParty`, ou le motif du refus : un caster inscrit devenu
 * inéligible reçoit le code de blocage du cast (`CastBlock`), qui lui dit quoi
 * régler, plutôt qu'un `NOT_MATCH_PARTY` muet — sans relire son éligibilité.
 */
async function resolvePartyOrRefusal(
  connection: PoolConnection,
  match: PartyMatch,
  userId: number,
  session: PartySession,
): Promise<MatchParty | string> {
  // Le rôle de joueur prime : qui joue le match ne le caste pas, même si une
  // inscription faite avant que son équipe n'arrive est encore en base.
  const team = await resolveTeamParty(connection, match, userId);
  if (team) return team;
  // Incarnation : casts et arbitrages restent en base, la session ne tient que
  // ceux que les rôles incarnés ouvrent.
  let refusal = "NOT_MATCH_PARTY";
  if (sessionHolds(session, "live") && match.casters.some((caster) => caster.userId === userId)) {
    // Une inscription ne vaut que tant que son titulaire remplit la condition
    // du cast : un compte privé de `live` ou d'identité ne déclare plus rien.
    const block = await loadCastEligibility(connection, userId, match.tournament_game ?? "OW");
    if (block === null) return { role: "CASTER", canDeclareReady: true };
    refusal = block;
  }
  // L'arbitre désigné, tant qu'il remplit la condition d'arbitrage. Un arbitre
  // qui caste aussi lit en caster : un seul « Prêt » vaut pour les deux.
  if (sessionHolds(session, "tournaments") && isEligibleReferee(match, userId)) {
    return { role: "MATCH_REFEREE", canDeclareReady: true };
  }
  return refusal;
}

/**
 * Un tournoi pas encore publié (`start_visibility_at` à venir) n'existe pas
 * pour qui ne gère pas les tournois (`MATCH_NOT_FOUND`, comme sa page) : sans
 * quoi un geste de bénévole (s'inscrire au cast, se placer comme prod)
 * l'annoncerait, noms d'équipe compris, au journal du staff. La règle de la
 * fiche (`isTournamentPublished`, horloge du serveur d'application), jamais
 * une seconde définition en SQL. Une date absente ferme la porte.
 */
function assertTournamentVisible(visibleAt: Date | string | null | undefined, manages: boolean): void {
  if (manages) return;
  if (visibleAt == null || !isTournamentPublished({ startVisibilityAt: visibleAt })) throw new Error("MATCH_NOT_FOUND");
}

/**
 * Le tournoi du match est-il ouvert au geste d'un bénévole ?
 * Publication : {@link assertTournamentVisible}. `requireRunning` : le tournoi
 * doit être en cours (`MATCH_NOT_LAUNCHABLE`) — jugé **après** la publication,
 * pour qu'un tournoi caché ne se trahisse par aucun autre refus.
 */
export async function assertMatchTournamentOpen(
  connection: Pick<PoolConnection, "execute">,
  tournamentId: number,
  manages: boolean,
  requireRunning = false,
): Promise<void> {
  const [rows] = await connection.execute<(RowDataPacket & { state: string; start_visibility_at: Date | string | null })[]>(
    `SELECT state, start_visibility_at FROM bg_tournaments WHERE id = ? LIMIT 1`,
    [tournamentId],
  );
  const tournament = rows[0];
  if (!tournament) throw new Error("MATCH_NOT_FOUND");
  assertTournamentVisible(tournament.start_visibility_at, manages);
  if (requireRunning && tournament.state !== "RUNNING") throw new Error("MATCH_NOT_LAUNCHABLE");
}

/**
 * La publication du tournoi d'une ligne verrouillée par `lockLaunchMatch` :
 * la date lue avec le contexte du lancement, sans seconde lecture du tournoi
 * sous le verrou du match ; relue seulement si la ligne ne la porte pas.
 */
async function assertCastTournamentVisible(
  connection: Pick<PoolConnection, "execute">,
  row: Pick<LaunchMatchBaseRow, "tournament_id" | "tournament_visible_at">,
  manages: boolean,
): Promise<void> {
  if (manages) return;
  if (row.tournament_visible_at !== undefined) {
    assertTournamentVisible(row.tournament_visible_at, manages);
    return;
  }
  await assertMatchTournamentOpen(connection, Number(row.tournament_id), manages);
}

/** Le lecteur joue-t-il ce match — appartenance en cours, ou entrée solo ? */
export async function resolveTeamParty(
  connection: PoolConnection,
  match: { team1_id: number | null; team2_id: number | null },
  userId: number,
): Promise<MatchParty | null> {
  const team1Id = nullableId(match.team1_id);
  const team2Id = nullableId(match.team2_id);
  const teamIds = [team1Id, team2Id].filter((id): id is number => id !== null);
  if (teamIds.length === 0) return null;
  const placeholders = teamIds.map(() => "?").join(", ");

  const [solo] = await connection.execute<(RowDataPacket & { id: number })[]>(
    `SELECT id FROM bg_teams WHERE solo_user_id = ? AND id IN (${placeholders}) LIMIT 1`,
    [userId, ...teamIds],
  );
  if (solo.length > 0) {
    return { role: Number(solo[0].id) === team1Id ? "TEAM1" : "TEAM2", canDeclareReady: true };
  }

  const [members] = await connection.execute<
    (RowDataPacket & { team_id: number; roles_json: unknown })[]
  >(
    `SELECT team_id, roles_json FROM bg_team_members tm
     WHERE tm.user_id = ? AND ${activeMemberSql("tm")} AND tm.team_id IN (${placeholders})
     LIMIT 1`,
    [userId, ...teamIds],
  );
  if (members.length === 0) return null;
  const roles: TeamRole[] = parseRoles(members[0].roles_json);
  return {
    role: Number(members[0].team_id) === team1Id ? "TEAM1" : "TEAM2",
    canDeclareReady: canDeclareTeamReady(roles),
  };
}

/**
 * Parmi `userIds`, ceux qui jouent ce match (entrée solo ou membre en cours
 * d'une des deux équipes) — `resolveTeamParty` pour plusieurs comptes, en deux
 * lectures quel que soit leur nombre.
 */
export async function playingUserIds(
  connection: PoolConnection,
  match: { team1_id: number | null; team2_id: number | null },
  userIds: readonly number[],
  currentRead = false,
): Promise<Set<number>> {
  const lock = currentRead ? " LOCK IN SHARE MODE" : "";
  const teamIds = [nullableId(match.team1_id), nullableId(match.team2_id)].filter((id): id is number => id !== null);
  const users = [...new Set(userIds)];
  if (teamIds.length === 0 || users.length === 0) return new Set();
  const teams = sqlPlaceholders(teamIds.length);
  const asked = sqlPlaceholders(users.length);
  const [solo] = await connection.execute<(RowDataPacket & { user_id: number })[]>(
    `SELECT solo_user_id AS user_id FROM bg_teams WHERE solo_user_id IN (${asked}) AND id IN (${teams})${lock}`,
    [...users, ...teamIds],
  );
  const [members] = await connection.execute<(RowDataPacket & { user_id: number })[]>(
    `SELECT DISTINCT tm.user_id FROM bg_team_members tm
     WHERE tm.user_id IN (${asked}) AND ${activeMemberSql("tm")} AND tm.team_id IN (${teams})${lock}`,
    [...users, ...teamIds],
  );
  return new Set([...solo, ...members].map((entry) => Number(entry.user_id)));
}

/**
 * Pour chaque match de l'entretien dont la prod tient son compte (ni effacé,
 * ni suspendu, permission gardée), les prods qui jouent ce match — **deux**
 * lectures courantes pour tous les matchs ensemble, au lieu de deux par match
 * (`playingUserIds`). Un match dont la prod est déjà inéligible n'y figure
 * pas : il la perd sans cette lecture.
 */
async function prodPlayersByMatch(
  connection: PoolConnection,
  rows: readonly LaunchMatchRow[],
  accounts: ReadonlyMap<number, ProdAccount>,
): Promise<Map<number, Set<number>>> {
  const asked = rows.filter((row) => {
    if (!holdsReleasableProd(row)) return false;
    const account = accounts.get(Number(row.prod_user_id));
    return account !== undefined && !account.deleted && !account.suspended && account.holdsProd;
  });
  const result = new Map<number, Set<number>>();
  if (asked.length === 0) return result;
  const users = [...new Set(asked.map((row) => Number(row.prod_user_id)))].sort((a, b) => a - b);
  const teams = [
    ...new Set(asked.flatMap((row) => [nullableId(row.team1_id), nullableId(row.team2_id)]).filter((id): id is number => id !== null)),
  ].sort((a, b) => a - b);
  if (teams.length === 0) return result;
  const askedUsers = sqlPlaceholders(users.length);
  const askedTeams = sqlPlaceholders(teams.length);
  const [solo] = await connection.execute<(RowDataPacket & { user_id: number; team_id: number })[]>(
    `SELECT solo_user_id AS user_id, id AS team_id FROM bg_teams WHERE solo_user_id IN (${askedUsers}) AND id IN (${askedTeams}) LOCK IN SHARE MODE`,
    [...users, ...teams],
  );
  const [members] = await connection.execute<(RowDataPacket & { user_id: number; team_id: number })[]>(
    `SELECT DISTINCT tm.user_id, tm.team_id FROM bg_team_members tm
     WHERE tm.user_id IN (${askedUsers}) AND ${activeMemberSql("tm")} AND tm.team_id IN (${askedTeams}) LOCK IN SHARE MODE`,
    [...users, ...teams],
  );
  const pairs = new Set([...solo, ...members].map((entry) => `${Number(entry.user_id)}:${Number(entry.team_id)}`));
  for (const row of asked) {
    const prodId = Number(row.prod_user_id);
    const plays = [nullableId(row.team1_id), nullableId(row.team2_id)].some((team) => team !== null && pairs.has(`${prodId}:${team}`));
    result.set(Number(row.id), new Set(plays ? [prodId] : []));
  }
  return result;
}

/**
 * Lance le match si toutes les parties attendues sont prêtes. Appelée après
 * chaque écriture qui peut compléter la liste (un « Prêt », le départ d'un caster).
 *
 * `snapshotBeforeLock` : la transaction a lu avant le verrou du match
 * (autogestion d'une manche) — casters et éligibilité se relisent alors en
 * lecture courante, sinon un caster inscrit depuis l'instantané ne serait pas
 * attendu (`lockLaunchMatch`, `releaseIneligibleCasters`).
 *
 * `locked` : la ligne que l'appelant tient déjà sous verrou, à jour de ce qu'il
 * vient d'écrire (`setMatchReady`) — elle n'est pas verrouillée une seconde fois.
 *
 * Un match qui part ainsi sans arbitre ni autogestion — l'arbitre vient d'être
 * retiré, par exemple — avertit le staff comme un départ de l'entretien
 * (`queueNoRefereeAlerts`, une seule alerte par appariement). `undecided` :
 * un retrait en série (opposition, lecture des contacts) y recueille ces
 * matchs pour les signaler **ensemble** à la fin (`queueDeferredNoRefereeAlerts`),
 * regroupés par manche, plutôt qu'une alerte par match.
 */
async function launchIfAllReady(
  connection: PoolConnection,
  matchId: number,
  snapshotBeforeLock = false,
  locked?: LaunchMatchRow,
  undecided?: NoRefereeCandidate[],
): Promise<boolean> {
  const row = locked ?? (await lockLaunchMatch(connection, matchId, snapshotBeforeLock));
  if (!row) return false;
  if (!locked) await adoptCurrentPairing(connection, row, snapshotBeforeLock);
  if (matchLaunchPhase(toLaunchInput(row), Date.now()) !== "LOBBY") return false;
  // Un caster devenu inéligible ne donnera plus son « Prêt » : il est retiré
  // avant le décompte, sinon le match l'attendrait jusqu'au lancement d'office.
  await releaseIneligibleCasters(connection, row, snapshotBeforeLock);
  if (!allPartiesReady(rowReadiness(row))) return false;
  await connection.execute(`UPDATE bg_matches SET launched_at = NOW() WHERE id = ?`, [matchId]);
  const candidate = undecidedCandidate(row);
  if (candidate && undecided) undecided.push(candidate);
  else if (candidate) await queueNoRefereeAlerts(connection, [candidate]);
  return true;
}

/**
 * Signale ensemble, après coup, les matchs partis sans arbitre lors d'un
 * retrait en série (`launchIfAllReady`, paramètre `undecided`) : une
 * transaction à part, regroupée par manche ; les réservations par appariement
 * écartent ce qui serait déjà signalé. Ne lève jamais.
 */
export async function queueDeferredNoRefereeAlerts(candidates: readonly NoRefereeCandidate[]): Promise<void> {
  if (candidates.length === 0) return;
  try {
    await retryOnDeadlock(() => inTransaction((connection) => queueNoRefereeAlerts(connection, candidates)));
  } catch (error) {
    console.error(`[match-launch] alerte « sans arbitre » non réservée : ${failureDiagnostic(error)}`);
  }
}

/**
 * « Prêt » d'un caster : le sien seul change. L'arbitre désigné qui caste
 * aussi le match donne les deux d'un clic — seulement si la session tient
 * l'arbitrage (`tournaments`) : une incarnation du seul rôle de caster ne
 * déclare jamais l'arbitre prêt (`ADMIN_ROLE_IMPERSONATION.md`).
 */
async function writeCasterReady(
  connection: PoolConnection,
  row: LaunchMatchRow,
  userId: number,
  ready: boolean,
  session: PartySession,
): Promise<void> {
  const stamp = ready ? "NOW()" : "NULL";
  await connection.execute(`UPDATE bg_match_casters SET ready_at = ${stamp} WHERE match_id = ? AND user_id = ?`, [
    Number(row.id),
    userId,
  ]);
  const readyAt = ready ? new Date() : null;
  for (const caster of row.casters) if (caster.userId === userId) caster.readyAt = readyAt;
  const alsoReferee = sessionHolds(session, "tournaments") && isEligibleReferee(row, userId);
  if (alsoReferee) row.referee_ready_at = readyAt;
  const refereeReady = alsoReferee ? `, referee_ready_at = ${stamp}` : "";
  await connection.execute(
    `UPDATE bg_matches SET lobby_opened_at = COALESCE(lobby_opened_at, NOW())${refereeReady} WHERE id = ?`,
    [Number(row.id)],
  );
}

/**
 * Déclare (ou retire) le « Prêt » de la partie du lecteur. Le retrait n'est
 * possible que tant que le match n'est pas lancé : une fois parti, il l'est.
 *
 * @throws `MATCH_NOT_FOUND` | `TOURNAMENT_NOT_RUNNING` | `MATCH_ALREADY_LAUNCHED`
 *   | `MATCH_NOT_IN_LOBBY` | `NOT_MATCH_PARTY` | `NOT_TEAM_READY_ROLE`
 *   | `CastBlock` (caster inscrit devenu inéligible)
 */
/** Le match a-t-il été clos par forfait sans jamais être parti (`LAUNCH_FORFEIT.md`) ? */
function closedByForfeitBeforeLaunch(row: LaunchMatchRow): boolean {
  if (row.status !== "COMPLETED" || row.launched_at !== null) return false;
  return nullableId(row.forfeit_team_id ?? null) !== null || Number(row.double_forfeit ?? 0) === 1;
}

export async function setMatchReady(
  matchId: number,
  userId: number,
  ready: boolean,
  session: PartySession,
): Promise<{ launched: boolean }> {
  const { tournamentId, launched, quiet } = await inTransaction(async (connection) => {
    const row = await lockLaunchMatch(connection, matchId);
    if (!row) throw new Error("MATCH_NOT_FOUND");
    if (row.tournament_state !== "RUNNING") throw new Error("TOURNAMENT_NOT_RUNNING");
    const phase = matchLaunchPhase(toLaunchInput(row), Date.now());
    if (phase === "LAUNCHED") throw new Error("MATCH_ALREADY_LAUNCHED");
    // Un « Prêt » arrivé après le forfait (forfait de lancement, ou d'arbitrage
    // avant le départ) : le dire, plutôt qu'un « pas en lancement » obscur.
    if (closedByForfeitBeforeLaunch(row)) throw new Error("MATCH_LAUNCH_FORFEITED");
    if (phase !== "LOBBY") throw new Error("MATCH_NOT_IN_LOBBY");

    const adopted = await adoptCurrentPairing(connection, row);
    // Lu après l'adoption, qui peut défaire l'ouverture d'un autre appariement.
    const lobbyWasOpen = row.lobby_opened_at !== null;
    const party = await resolvePartyOrRefusal(connection, row, userId, session);
    if (typeof party === "string") throw new Error(party);
    if (!party.canDeclareReady) throw new Error("NOT_TEAM_READY_ROLE");

    if (party.role === "CASTER") {
      await writeCasterReady(connection, row, userId, ready, session);
    } else {
      // Nom de colonne tiré d'une table fermée, jamais de l'entrée.
      const column = READY_AT_COLUMNS[party.role];
      await connection.execute(
        `UPDATE bg_matches
         SET ${column} = ${ready ? "NOW()" : "NULL"},
             lobby_opened_at = COALESCE(lobby_opened_at, NOW())
         WHERE id = ?`,
        [matchId],
      );
      row[column] = ready ? new Date() : null;
    }
    row.lobby_opened_at ??= new Date();
    // La ligne est tenue sous verrou depuis le début et à jour de l'écriture :
    // le décompte la reprend sans la reverrouiller.
    const launchedNow = ready ? await launchIfAllReady(connection, matchId, false, row) : false;
    // Le « Prêt » du seul arbitre n'est pas dans l'instantané (décision 47) :
    // rien à publier tant qu'il ne lance ni n'ouvre le lobby.
    // Une adoption qui retire un caster ou la prod change ce que voient les lecteurs : publiée.
    const quietReferee = party.role === "MATCH_REFEREE" && !launchedNow && lobbyWasOpen && !adopted;
    return { tournamentId: Number(row.tournament_id), launched: launchedNow, quiet: quietReferee };
  });
  if (!quiet) publishMatchUpdatedEvent(tournamentId, { landingLive: true });
  return { launched };
}

/**
 * Lance le match sans attendre les « Prêt » manquants (arbitrage). Possible
 * dès que le match est jouable, heure de début atteinte ou non — et même **à
 * planifier** : forcer est un geste d'arbitrage, il vaut planification.
 *
 * @throws `MATCH_NOT_FOUND` | `TOURNAMENT_NOT_RUNNING` | `MATCH_ALREADY_LAUNCHED`
 *   | `MATCH_NOT_LAUNCHABLE`
 */
export async function forceLaunchMatch(matchId: number): Promise<void> {
  const tournamentId = await inTransaction(async (connection) => {
    const row = await lockLaunchMatch(connection, matchId);
    if (!row) throw new Error("MATCH_NOT_FOUND");
    if (row.tournament_state !== "RUNNING") throw new Error("TOURNAMENT_NOT_RUNNING");
    // Jugé phase **allumée** : « déjà lancé » veut dire `launched_at` posé. Sur
    // un tournoi sans lancement, un match à l'heure passée que l'entretien n'a
    // pas encore écrit serait sinon refusé (`MATCH_ALREADY_LAUNCHED`) sans que
    // rien ne soit enregistré ; forcer l'enregistre.
    const phase = matchLaunchPhase({ ...toLaunchInput(row), launchPhase: true }, Date.now());
    if (phase === "LAUNCHED") throw new Error("MATCH_ALREADY_LAUNCHED");
    if (phase === "NONE") throw new Error("MATCH_NOT_LAUNCHABLE");
    await adoptCurrentPairing(connection, row);
    await releaseIneligibleCasters(connection, row);
    await connection.execute(
      `UPDATE bg_matches
       SET launched_at = NOW(), lobby_opened_at = COALESCE(lobby_opened_at, NOW())
       WHERE id = ?`,
      [matchId],
    );
    return Number(row.tournament_id);
  });
  publishMatchUpdatedEvent(tournamentId, { landingLive: true });
}

/**
 * Identité d'un caster telle que la règle de `castBlockReason` la lit.
 * `lock` : lecture verrouillée (partagée) de la ligne du compte, pour une
 * inscription — la suppression du compte la tient en exclusif : ou bien
 * l'inscription attend qu'elle soit validée et lit le compte supprimé, ou bien
 * la suppression attend l'inscription et la retire (`withdrawUserCasts`).
 */
export async function loadCasterIdentity(
  connection: PoolConnection,
  userId: number,
  lock = false,
): Promise<CasterIdentity> {
  const [rows] = await connection.execute<CasterIdentityRow[]>(
    `SELECT discord_verified_at, discord_pseudo, blizzard_sub, overwatch_battletag, overwatch_battletag_typed, is_deleted
     FROM bg_users WHERE id = ? LIMIT 1${lock ? " LOCK IN SHARE MODE" : ""}`,
    [userId],
  );
  return casterIdentityOf(rows[0]);
}

/** Identité d'un lecteur dont on n'a rien lu : aucun refus ne s'y lève. */
const NO_CASTER_IDENTITY: CasterIdentity = { discordVerified: false, blizzardLinked: false };

/**
 * Ce que le contexte du lecteur tire de son identité, **en une lecture** sur la
 * connexion déjà tenue (`connection`) : son refus de caster (`castBlock`,
 * permission `live`) et s'il remplit la condition d'arbitrage
 * (`refereeEligible`, permission `tournaments` + identité, `refereeBlockReason`).
 * L'identité n'est lue que si l'une des deux permissions peut la rendre utile
 * (sans elles, `connection` peut être `null` : rien n'est lu).
 */
export async function loadViewerIdentityBlocks(
  connection: PoolConnection | null,
  userId: number,
  rights: { hasLivePermission: boolean; hasTournamentsPermission: boolean },
  game: TournamentGame,
): Promise<{ castBlock: CastBlock | null; refereeEligible: boolean }> {
  const { hasLivePermission, hasTournamentsPermission } = rights;
  const identity =
    connection !== null && (hasLivePermission || hasTournamentsPermission)
      ? await loadCasterIdentity(connection, userId)
      : NO_CASTER_IDENTITY;
  return {
    castBlock: castBlockReason(hasLivePermission, identity, game),
    refereeEligible: refereeBlockReason(hasTournamentsPermission, identity, game) === null,
  };
}

/**
 * Le lecteur remplit-il **en ce moment** la condition d'arbitrage du jeu
 * (`refereeBlockReason`) ? Sans la permission `tournaments`, non sans rien lire.
 */
export async function loadViewerRefereeEligible(
  userId: number,
  hasTournamentsPermission: boolean,
  game: TournamentGame,
): Promise<boolean> {
  if (!hasTournamentsPermission) return false;
  // Gardée quelques secondes par lecteur et jeu : un arbitre aux onglets
  // multiples qui relit ses pseudos ne relit pas son identité à chaque appel
  // (la condition d'arbitrage se relit au contexte suivant, jamais décidée ici).
  return cached(`referee-eligible:${userId}:${game}`, VIEWER_REFEREE_ELIGIBLE_TTL_MS, async () => {
    const identity = await withConnection((connection) => loadCasterIdentity(connection, userId));
    return refereeBlockReason(true, identity, game) === null;
  });
}

/** Durée de garde de {@link loadViewerRefereeEligible}. */
const VIEWER_REFEREE_ELIGIBLE_TTL_MS = 10_000;

/**
 * Où un caster s'inscrit : **co-cast** d'un stream existant du match
 * (`streamId`, aucun lien de plus), ou stream **à part** (`liveUrl`, le lien de
 * sa chaîne, **obligatoire** depuis `docs/features/CAST_SETTINGS.md` : un stream
 * sans lien ne paraissait nulle part et n'annonçait donc rien).
 */
export type CastTarget = { streamId: number } | { liveUrl: string };

/**
 * Le stream est-il montré ? La règle de `shownStreams` (celle de `mapMatch`) :
 * celui du staff l'est toujours, celui d'un match lancé tant qu'un caster le
 * tient ; avant le lancement, celui qu'aucun caster éligible ne tient est tu — le rejoindre
 * ferait réapparaître la chaîne d'un caster que le site ne montre plus. Les
 * casters sont ceux relus avec le match ; leur éligibilité se relit **en une
 * lecture courante** (`LOCK IN SHARE MODE`) : une permission retirée pendant
 * l'attente du verrou du match est vue.
 */
async function streamShown(connection: PoolConnection, row: LaunchMatchRow, stream: MatchStreamRow): Promise<boolean> {
  // Lancé sur **cet** appariement seulement, comme l'instantané (`castBeforeLaunch`).
  // La règle de `shownStreams`, pour un seul stream : `staff || (tenu && (settled || held))`.
  if (stream.staff) return true;
  const holders = row.casters.filter((caster) => caster.streamId === stream.id).map((caster) => caster.userId);
  if (holders.length === 0) return false;
  if (!castBeforeLaunch(row)) return true;
  return (await loadEligibleCasterIds(connection, holders, row.tournament_game, true)).size > 0;
}

/** Le match a-t-il des casters que la condition du cast pourrait retirer (ni lancé, ni joué) ? */
function holdsReleasableCasters(row: LaunchMatchRow): boolean {
  return row.casters.length > 0 && row.launched_at === null && row.status !== "COMPLETED";
}

/**
 * La condition du cast des casters de tous les matchs verrouillés de
 * l'entretien, en **une** lecture courante par jeu (`LOCK IN SHARE MODE`,
 * comme `releaseIneligibleCasters` en `currentRead`) : un tournoi n'a qu'un
 * jeu, donc une lecture `bg_users` par passe au lieu d'une par candidat.
 */
async function loadMaintenanceCastBlocks(
  connection: PoolConnection,
  rows: readonly LaunchMatchRow[],
): Promise<Map<TournamentGame, Map<number, CastBlock | null>>> {
  const idsByGame = new Map<TournamentGame, number[]>();
  for (const row of rows) {
    if (!holdsReleasableCasters(row)) continue;
    const ids = idsByGame.get(row.tournament_game) ?? [];
    ids.push(...row.casters.map((caster) => caster.userId));
    idsByGame.set(row.tournament_game, ids);
  }
  // Par jeu : la condition du cast d'un même compte diffère d'un jeu à l'autre.
  const blocks = new Map<TournamentGame, Map<number, CastBlock | null>>();
  for (const [game, ids] of idsByGame) blocks.set(game, await loadCastBlocks(connection, ids, game, true));
  return blocks;
}

/**
 * Retire les inscriptions des casters qui ne remplissent plus la condition du
 * cast (`castEligibilityBlock`, relue en une lecture), avec les streams qu'ils
 * étaient seuls à tenir — avant un décompte de « Prêt » ou un lancement, dans la
 * transaction qui le décide : sans cela le match attend un « Prêt » qui ne
 * viendra pas, ou, lancé d'office, redonne aux vues publiques le pseudo et le
 * lien d'un caster que le site taisait. Un match déjà lancé garde ses casters
 * (on ne retire pas un caster en pleine diffusion). Chaque retrait s'annonce
 * après le commit, comme tout retrait d'office (`queueCastChange`).
 *
 * `currentRead` : un instantané a précédé le verrou du match (entretien des
 * lancements) — l'éligibilité se relit alors en lecture *courante*, sinon une
 * permission retirée depuis l'instantané ne serait pas vue et le lancement
 * rendrait public le caster.
 *
 * `known` : la condition déjà relue (même lecture courante) pour les casters
 * de tous les candidats de l'entretien (`maintainMatchLaunches`) — une
 * lecture `bg_users` par passe au lieu d'une par match.
 *
 * Rend `true` quand au moins un caster a été retiré.
 */
async function releaseIneligibleCasters(
  connection: PoolConnection,
  row: LaunchMatchRow,
  currentRead = false,
  known?: ReadonlyMap<number, CastBlock | null>,
): Promise<boolean> {
  if (!holdsReleasableCasters(row)) return false;
  // Un caster absent de `known` (inscrit après sa lecture) se relit : jamais
  // retiré faute d'avoir été lu.
  const unread = row.casters.filter((caster) => known?.has(caster.userId) !== true).map((caster) => caster.userId);
  const blocks = new Map(known);
  if (unread.length > 0) {
    for (const [id, block] of await loadCastBlocks(connection, unread, row.tournament_game, currentRead)) blocks.set(id, block);
  }
  const leaving = row.casters.filter((caster) => blocks.get(caster.userId) !== null);
  if (leaving.length === 0) return false;
  await connection.execute(
    `DELETE FROM bg_match_casters WHERE match_id = ? AND user_id IN (${leaving.map(() => "?").join(", ")})`,
    [row.id, ...leaving.map((caster) => caster.userId)],
  );
  row.casters = row.casters.filter((caster) => blocks.get(caster.userId) === null);
  await dropTriggerOwner(
    connection,
    row,
    leaving.map((caster) => caster.userId),
  );
  await pruneMatchStreams(connection, Number(row.id), { casters: row.casters });
  await unmarkIfUncast(connection, row);
  for (const caster of leaving) {
    queueCastChange(connection, {
      kind: "AUTO_RELEASED",
      matchId: Number(row.id),
      casterId: caster.userId,
      reason: "INELIGIBLE",
      block: blocks.get(caster.userId) ?? null,
      pairing: castPairingOf(row),
    });
  }
  return true;
}

/**
 * Inscrit le lecteur comme caster du match, sans plafond : sur un stream
 * existant (co-cast) ou sur un stream qu'il ouvre (`target`, avec le lien de sa
 * chaîne — obligatoire). `hasLivePermission` est la permission `live`, établie
 * par la route. Un caster déjà inscrit sur le match n'est pas réinscrit (rien
 * ne change, pas même son stream : il se retire d'abord pour en changer).
 *
 * `settings` : ce que la fenêtre d'inscription règle du même geste et dans la
 * même transaction (`docs/features/CAST_SETTINGS.md`) — mode de passage à
 * l'antenne du match, BattleTag donné pour ce cast. Une inscription déjà
 * acquise n'en réécrit rien.
 *
 * @throws `NOT_CASTER` | `CASTER_IDENTITY_REQUIRED` | `MATCH_NOT_FOUND`
 *   | `MATCH_CAST_CLOSED` | `MATCH_NOT_LAUNCHABLE` | `CASTER_IS_PLAYER` | `CASTER_IS_PROD`
 *   | `CASTER_IS_PLANNED_PROD`
 *   | `STREAM_NOT_FOUND` | `INVALID_STREAM_URL` | `STREAM_URL_REQUIRED`
 *   | `INVALID_LIVE_TRIGGER` | `MATCH_NOT_CASTABLE` | `MATCH_START_AT_REQUIRED`
 *   | `INVALID_CAST_BATTLETAG` | `LIVE_TRIGGER_NOT_OWNED`
 *
 * `access` (admin, permission `tournaments`) décide s'il peut changer un mode
 * d'antenne déjà posé par un autre (`mayChangeLiveTrigger`). Un mode qu'un
 * autre a posé pendant que la fenêtre était ouverte ne refuse pas
 * l'inscription : il reste tel quel, et le résultat le dit (`triggerSkipped`).
 */
export async function claimMatchCast(
  matchId: number,
  actor: SessionActor,
  hasLivePermission: boolean,
  target: CastTarget,
  settings: CastSettings = {},
  access: CastAccess = PLAIN_CAST_ACCESS,
): Promise<{ triggerSkipped: boolean }> {
  const userId = actingUserId(actor, "live");
  const castTarget: CastTarget = target;
  // Le lien est jugé avant toute lecture : un refus ne coûte rien. Un stream
  // ouvert sans lien n'apparaissait sur aucune vue et n'annonçait rien : le
  // lien est exigé ici comme la fenêtre l'exige (`STREAM_URL_REQUIRED`).
  let liveUrl: string | null = null;
  if ("liveUrl" in castTarget) {
    liveUrl = parseStreamUrlInput(castTarget.liveUrl);
    if (liveUrl === null) throw new Error("STREAM_URL_REQUIRED");
  }
  // Le BattleTag de cast aussi : une saisie illisible se refuse sans rien lire.
  if (settings.battletag !== undefined) parseCastBattletagInput(settings.battletag);
  // Deux inscriptions simultanées se croisent sur les verrous d'intervalle
  // d'InnoDB : l'interblocage se rejoue.
  const { tournamentId, claimed, triggerSkipped, pairing, triggerChange } = await retryOnDeadlock(() =>
    inTransaction(async (connection) => {
      // Ligne du compte verrouillée en première instruction, avant le match —
      // l'ordre de la suppression de compte (compte, puis ses matchs).
      const identity = await loadCasterIdentity(connection, userId, true);

      // Le jeu vient du match verrouillé : aucune lecture avant son verrou (elle figerait l'instantané).
      const row = await lockLaunchMatch(connection, matchId);
      if (!row) throw new Error("MATCH_NOT_FOUND");
      await assertCastTournamentVisible(connection, row, access.manages);
      const block = castBlockReason(hasLivePermission, identity, row.tournament_game);
      if (block) throw new Error(block);
      if (row.status === "COMPLETED") throw new Error("MATCH_CAST_CLOSED");
      if (Number(row.is_bye) === 1) throw new Error("MATCH_NOT_LAUNCHABLE");
      if (row.casters.some((caster) => caster.userId === userId)) {
        // S'inscrire soi-même sur la place que le planning a posée la fait sienne : quitter le planning ne l'en retire plus.
        await connection.execute("UPDATE bg_match_casters SET planned = 0 WHERE match_id = ? AND user_id = ? AND planned = 1", [
          matchId,
          userId,
        ]);
        return {
          tournamentId: Number(row.tournament_id),
          claimed: false,
          triggerSkipped: false,
          pairing: castPairingOf(row),
          triggerChange: null,
        };
      }
      // Seul **jouer** le match ferme le cast : l'arbitre désigné peut le
      // caster (`resolveMatchParty` le rendrait `MATCH_REFEREE`, à tort refusé).
      if (await resolveTeamParty(connection, row, userId)) throw new Error("CASTER_IS_PLAYER");
      // La prod du match n'en est pas caster (`docs/features/MATCH_PROD.md`).
      // Une place de prod qu'il ne peut plus tenir (tue à l'affichage) est rendue
      // d'abord : rien à l'écran ne lui permettrait de la quitter. Son compte est
      // déjà verrouillé : lectures courantes.
      if (nullableId(row.prod_user_id ?? null) === userId) await releaseUnfitProd(connection, row, true);
      if (nullableId(row.prod_user_id ?? null) === userId) throw new Error("CASTER_IS_PROD");
      // … ni la prod que le planning lui tient sur ce match (ligne PROD confirmée
      // ou posée par le staff) — le pendant de `assertProdFree` : lecture
      // courante et verrouillée, comme celle d'une prise de prod. Son propre
      // refus : le compte n'est pas placé sur le match, seul le planning le tient.
      const [plannedProd] = await connection.execute<RowDataPacket[]>(
        `SELECT 1 FROM bg_planning_assignments
          WHERE match_id = ? AND user_id = ? AND role = 'PROD' AND ${heldPlanningRowSql()}
          LIMIT 1 LOCK IN SHARE MODE`,
        [matchId, userId],
      );
      if (plannedProd.length > 0) throw new Error("CASTER_IS_PLANNED_PROD");

      let streamId: number;
      if ("streamId" in castTarget) {
        const streams = await lockMatchStreams(connection, matchId, true);
        const stream = streams.find((candidate) => candidate.id === castTarget.streamId);
        if (!stream || !(await streamShown(connection, row, stream))) throw new Error("STREAM_NOT_FOUND");
        streamId = castTarget.streamId;
      } else {
        // Le lien est rattaché à celui qui le fournit : son effacement de
        // compte le retire (`withdrawUserCasts`). Un caster ne dit jamais un
        // lien « de l'organisation » (décision du 2026-11-09).
        const [created] = await connection.execute<ResultSetHeader>(
          `INSERT INTO bg_match_streams (match_id, live_url, link_user_id) VALUES (?, ?, ?)`,
          [matchId, liveUrl, liveUrl === null ? null : userId],
        );
        streamId = Number(created.insertId);
      }
      // Inscrit sans « Prêt », arbitre désigné compris : un « Prêt » d'arbitre
      // peut dater d'un cycle de lancement révolu (report, appariement). Son
      // clic suivant, en caster, donne les deux (`writeCasterReady`).
      await connection.execute(
        `INSERT INTO bg_match_casters (match_id, user_id, stream_id, ready_at) VALUES (?, ?, ?, NULL)`,
        [matchId, userId, streamId],
      );
      // Réglages du même geste (mode d'antenne, BattleTag du cast) : le lien,
      // lui, vient d'être posé avec le stream (`target`) — le repasser ici le
      // réécrirait, et la route ne l'envoie pas.
      // Le mode d'antenne ne s'écrit que s'il change, et sur un match encore
      // castable : la fenêtre envoie toujours celui qu'elle montre (celui du
      // match par défaut), et un match dont le score attend sa confirmation
      // s'inscrit toujours — seul son mode ne bouge plus (`isMatchCastable`).
      const castable = isMatchCastable({
        status: row.status,
        liveTrigger: row.live_trigger ?? null,
        liveStartedAt: row.live_started_at ?? null,
        launchedAt: null,
      });
      const { trigger, staleSkipped } = claimTrigger(settings, row.live_trigger ?? null, castable);
      const outcome = await applyCastSettings(
        connection,
        row,
        userId,
        streamId,
        // Le lien est déjà posé avec le stream neuf (ci-dessus).
        { ...settings, trigger, expectedTrigger: undefined, liveUrl: undefined, skipLockedTrigger: true },
        access,
      );
      return {
        tournamentId: Number(row.tournament_id),
        claimed: true,
        triggerSkipped: outcome.triggerSkipped || staleSkipped,
        pairing: castPairingOf(row),
        triggerChange: outcome.triggerChange,
      };
    }),
  );
  // Une inscription change ce que montrent l'accueil et ses bandeaux (un
  // lien neuf, ou un co-caster éligible dont le stream jusque-là tu devient
  // visible) ; une inscription déjà acquise (double clic) ne change rien.
  if (claimed) publishMatchUpdatedEvent(tournamentId, { landingLive: true });
  // Après le commit : journal du staff. Aucune place n'est reprise à personne.
  if (claimed) announceCastChange({ kind: "CLAIMED", matchId, casterId: userId, replacedCasterId: null, pairing });
  announceCastTrigger(matchId, triggerChange, access);
  return { triggerSkipped };
}

/**
 * Le mode d'antenne qu'une inscription écrit : celui qu'elle envoie, s'il
 * change celui du match (`current`) sur un match encore castable.
 *
 * `staleSkipped` : le mode que la fenêtre montrait (`expectedTrigger`) n'est
 * plus celui du match — un autre l'a changé entre-temps. La valeur périmée du
 * caster ne l'écrase pas (ni ne referme son antenne) : l'inscription se fait,
 * le mode reste (`triggerSkipped`), comme un mode pris entre-temps.
 */
function claimTrigger(
  settings: CastSettings,
  current: MatchLiveTrigger | null,
  castable: boolean,
): { trigger: MatchLiveTrigger | null | undefined; staleSkipped: boolean } {
  if (settings.trigger === undefined || settings.trigger === current || !castable) {
    return { trigger: undefined, staleSkipped: false };
  }
  const stale = settings.expectedTrigger !== undefined && settings.expectedTrigger !== current;
  return stale ? { trigger: undefined, staleSkipped: true } : { trigger: settings.trigger, staleSkipped: false };
}

/**
 * Enregistre les réglages de **son** cast, pour un caster inscrit sur le match
 * (fenêtre « Configurer ma diffusion », `docs/features/CAST_SETTINGS.md`) : mode
 * de passage à l'antenne du match, lien de son stream, BattleTag donné pour ce
 * cast. Chaque champ absent n'est pas touché.
 *
 * `hasLivePermission` est la permission `live`, établie par la route : un compte
 * qui l'a perdue n'a plus rien à régler — son inscription part d'office
 * (`releaseIneligibleCast`) et son stream est déjà tu.
 *
 * Tout passe par le verrou de la ligne du match, pris en **première
 * instruction** comme pour l'inscription : les streams et les casters ne
 * s'écrivent que sous lui.
 *
 * @throws `NOT_CASTER` | `MATCH_NOT_FOUND` | `NOT_MATCH_CASTER`
 *   | `CASTER_IDENTITY_REQUIRED` | `CASTER_DISCORD_REQUIRED` | `CASTER_IS_PLAYER`
 *   | `MATCH_CAST_CLOSED` | `INVALID_LIVE_TRIGGER` | `MATCH_NOT_CASTABLE`
 *   | `MATCH_START_AT_REQUIRED` | `INVALID_STREAM_URL` | `CAST_STREAM_NOT_OWNED`
 *   | `INVALID_CAST_BATTLETAG` | `STREAM_NOT_FOUND` | `LIVE_TRIGGER_NOT_OWNED`
 *   | `LIVE_TRIGGER_CHANGED`
 */
export async function setCastSettings(
  matchId: number,
  actor: SessionActor,
  hasLivePermission: boolean,
  settings: CastSettings,
  access: CastAccess = PLAIN_CAST_ACCESS,
): Promise<void> {
  const userId = actingUserId(actor, "live");
  if (!hasLivePermission) throw new Error("NOT_CASTER");
  // Le lien et le BattleTag sont jugés avant toute lecture : un refus ne coûte rien.
  if (settings.liveUrl !== undefined) parseStreamUrlInput(settings.liveUrl);
  if (settings.battletag !== undefined) parseCastBattletagInput(settings.battletag);

  const { tournamentId, triggerChange } = await retryOnDeadlock(() =>
    inTransaction(async (connection) => {
      // Les conditions de l'inscription se rejouent (`claimMatchCast`), dans
      // son ordre : la ligne du compte d'abord, en partage, puis le match.
      const identity = await loadCasterIdentity(connection, userId, true);
      const row = await lockLaunchMatch(connection, matchId);
      if (!row) throw new Error("MATCH_NOT_FOUND");
      const caster = row.casters.find((entry) => entry.userId === userId);
      if (!caster) throw new Error("NOT_MATCH_CASTER");
      // Un match joué est de l'histoire : son mode, son lien et le BattleTag
      // qui a servi restent tels quels (l'inscription et le retrait refusent de
      // même de le réécrire). Sa rediff, elle, a sa propre route.
      if (row.status === "COMPLETED") throw new Error("MATCH_CAST_CLOSED");
      // Identité perdue, ou passé dans une équipe du match : l'inscription
      // serait refusée, ses réglages le sont aussi.
      const block = castBlockReason(hasLivePermission, identity, row.tournament_game);
      if (block) throw new Error(block);
      if (await resolveTeamParty(connection, row, userId)) throw new Error("CASTER_IS_PLAYER");
      const outcome = await applyCastSettings(connection, row, userId, caster.streamId, settings, access);
      return { tournamentId: Number(row.tournament_id), triggerChange: outcome.triggerChange };
    }),
  );
  // Un mode, un lien ou un stream retiré change ce que montrent l'accueil, ses
  // bandeaux et l'annonce #live : même éviction qu'une configuration du staff.
  // Le seul BattleTag (absent de l'instantané) ou un corps vide n'y change
  // rien : ni reconstruction de l'instantané, ni poussée aux lecteurs.
  if (settings.trigger !== undefined || settings.liveUrl !== undefined) {
    publishMatchUpdatedEvent(tournamentId, { landingLive: true });
  }
  announceCastTrigger(matchId, triggerChange, access);
}

/**
 * Un mode d'antenne écrit par un caster (inscription, « Configurer ma
 * diffusion ») entre au journal du staff comme la même écriture par la route
 * du staff (`LIVE_CONFIGURED` / `LIVE_REMOVED`), après le commit. L'auteur
 * n'y est qu'un rôle (staff anonymisé sur Discord).
 */
function announceCastTrigger(matchId: number, change: CastSettingsOutcome["triggerChange"], access: CastAccess): void {
  if (change === null) return;
  announceStaffMatchAction(matchId, change === "REMOVED" ? "LIVE_REMOVED" : "LIVE_CONFIGURED", access.manages ? "STAFF" : "CASTER");
}

/**
 * Retire un caster du match (`casterId`, par défaut le lecteur) — le sien, ou
 * n'importe lequel pour l'arbitrage (`canManage`, permission `tournaments`).
 * Un stream que plus personne ne tient disparaît avec lui (`pruneMatchStreams`).
 * Si toutes les autres parties étaient prêtes et n'attendaient que lui, le
 * match part.
 *
 * @throws `MATCH_NOT_FOUND` | `NOT_MATCH_CASTER` | `MATCH_CAST_CLOSED`
 */
export async function releaseMatchCast(
  matchId: number,
  actor: SessionActor,
  canManage: boolean,
  target?: number,
): Promise<void> {
  const userId = actingUserId(actor, "live");
  const casterId = target ?? userId;
  const { tournamentId, releasedCasterId, pairing } = await retryOnDeadlock(() =>
    inTransaction(async (connection) => {
      const row = await lockLaunchMatch(connection, matchId);
      if (!row) throw new Error("MATCH_NOT_FOUND");
      if (casterId !== userId && !canManage) throw new Error("NOT_MATCH_CASTER");
      if (!row.casters.some((caster) => caster.userId === casterId)) {
        return { tournamentId: Number(row.tournament_id), releasedCasterId: null, pairing: castPairingOf(row) };
      }
      // Un match joué est de l'histoire : l'inscription, son stream et son lien
      // restent (l'inscription et l'anonymisation refusent de même de le réécrire).
      if (row.status === "COMPLETED") throw new Error("MATCH_CAST_CLOSED");

      await dropCasterSignup(connection, row, casterId);
      return { tournamentId: Number(row.tournament_id), releasedCasterId: casterId, pairing: castPairingOf(row) };
    }),
  );
  // Un retrait qui ne retire rien (double clic, carte périmée) ne vide pas le
  // cache de l'accueil et ne pousse rien aux lecteurs.
  if (releasedCasterId !== null) publishMatchUpdatedEvent(tournamentId, { landingLive: true });
  if (releasedCasterId !== null) {
    announceCastChange({
      kind: "RELEASED",
      matchId,
      casterId: releasedCasterId,
      byStaff: releasedCasterId !== userId,
      pairing,
    });
  }
}

/**
 * Le retrait d'une inscription, sous le verrou du match (`lockLaunchMatch`) :
 * l'inscription, les streams que plus personne ne tient, la marque « casté »
 * du dernier caster parti, le mode d'antenne resté sans maître, et le départ
 * d'un match qui n'attendait plus que lui. Commun à {@link releaseMatchCast}
 * et à {@link releasePlannedMatchCast}. `plannedOnly` : seule une inscription
 * posée par le planning (`planned`) part ; rend faux si rien n'a été retiré.
 */
async function dropCasterSignup(
  connection: PoolConnection,
  row: LaunchMatchRow,
  casterId: number,
  plannedOnly = false,
): Promise<boolean> {
  const matchId = Number(row.id);
  const [deleted] = await connection.execute<ResultSetHeader>(
    `DELETE FROM bg_match_casters WHERE match_id = ? AND user_id = ?${plannedOnly ? " AND planned = 1" : ""}`,
    [matchId, casterId],
  );
  if (deleted.affectedRows === 0) return false;
  row.casters = row.casters.filter((caster) => caster.userId !== casterId);
  await pruneMatchStreams(connection, matchId, { casters: row.casters });
  // L'inscription marque le match casté (`CAST_SETTINGS.md`) : le dernier
  // caster parti sans qu'aucun stream reste (ni celui du staff avec son
  // lien), le match n'est plus casté — sans quoi il passerait « En direct »
  // à son lancement sans que personne ne diffuse.
  const unmarked = await unmarkIfUncast(connection, row);
  // Le caster qui avait posé le mode s'en va, le mode reste (d'autres
  // streams tiennent) : il n'a plus de propriétaire et reste sans maître
  // (`lib/shared/live-trigger-owner.ts`).
  if (!unmarked && Number(row.live_trigger_user_id ?? 0) === casterId) {
    await connection.execute(`UPDATE bg_matches SET live_trigger_user_id = NULL WHERE id = ?`, [matchId]);
  }
  if (row.tournament_state === "RUNNING") await launchIfAllReady(connection, matchId);
  return true;
}

/**
 * Retire l'inscription que le planning a posée (`bg_match_casters.planned`,
 * `lib/server/planning/cast-placement.ts`) au caster qui quitte son
 * attribution au planning (désistement, retrait à la main par le staff)
 * : ce que le planning a placé, le planning le retire. Une inscription
 * faite par le caster lui-même reste (il s'en retire depuis le match), comme
 * celle d'un match joué. Une ligne anonyme au journal du staff (`UNPLANNED`) ;
 * le caster que le staff retire (`byStaff`) est prévenu comme d'un retrait par
 * le staff (motif `STAFF`).
 *
 * @returns vrai si l'inscription a été retirée.
 */
export async function releasePlannedMatchCast(matchId: number, casterId: number, byStaff: boolean): Promise<boolean> {
  const result = await retryOnDeadlock(() =>
    inTransaction(async (connection) => {
      const row = await lockLaunchMatch(connection, matchId);
      if (!row?.casters.some((caster) => caster.userId === casterId) || row.status === "COMPLETED") return null;
      if (!(await dropCasterSignup(connection, row, casterId, true))) return null;
      return { tournamentId: Number(row.tournament_id), pairing: castPairingOf(row) };
    }),
  );
  if (result === null) return false;
  publishMatchUpdatedEvent(result.tournamentId, { landingLive: true });
  announceCastChange({ kind: "UNPLANNED", matchId, casterId, byStaff, pairing: result.pairing });
  return true;
}

/**
 * Retire l'inscription d'un caster qui ne remplit plus la condition de
 * `castBlockReason` (permission `live` retirée, tag décertifié, Battle.net
 * détaché, compte supprimé). Tout est **relu sous verrou** : si l'inscription a
 * changé de titulaire, si le match a été lancé ou joué, ou si le compte est redevenu
 * éligible entre la lecture et l'écriture, rien n'est fait. Comme au retrait volontaire, un match qui
 * n'attendait plus que ce caster part.
 *
 * @returns vrai si l'inscription a été retirée.
 */
export async function releaseIneligibleCast(matchId: number, casterId: number): Promise<boolean> {
  let tournamentId: number | null = null;
  let reason: "INELIGIBLE" | "JOINED_TEAM" = "INELIGIBLE";
  let block: CastBlock | null = null;
  let pairing: CastPairing | undefined;
  await retryOnDeadlock(() =>
    inTransaction(async (connection) => {
      // Un nouvel essai (interblocage) relit tout : rien ne reste de l'essai précédent.
      reason = "INELIGIBLE";
      block = null;
      tournamentId = null;
      const row = await lockLaunchMatch(connection, matchId);
      if (!row?.casters.some((caster) => caster.userId === casterId)) return;
      // Seul un match qui attend encore son lancement est concerné. Un match
      // lancé n'attend plus aucun « Prêt » (l'inscription y reste, la lecture
      // des contacts la tait) ; un match joué entre la lecture et ce verrou est
      // de l'histoire, qu'on ne réécrit pas.
      if (row.status === "COMPLETED") return;
      // Phase allumée : lancé = `launched_at` posé, y compris sans phase de
      // lancement (heure passée, entretien pas encore passé : pas encore lancé).
      const phase = matchLaunchPhase({ ...toLaunchInput(row), launchPhase: true }, Date.now());
      if (phase !== "TO_PLAN" && phase !== "SCHEDULED" && phase !== "LOBBY") return;
      // Un caster devenu joueur du match (équipe rejointe après l'inscription,
      // que `CASTER_IS_PLAYER` ne contrôle qu'à l'inscription) ne donnera jamais
      // son « Prêt » de caster : son inscription bloquerait le départ jusqu'au
      // lancement d'office.
      // Le motif dit au caster : les conditions du cast d'abord, l'équipe ensuite.
      block = await loadCastEligibility(connection, casterId, row.tournament_game);
      if (block === null) {
        if ((await resolveTeamParty(connection, row, casterId)) === null) return;
        reason = "JOINED_TEAM";
      }

      await connection.execute(`DELETE FROM bg_match_casters WHERE match_id = ? AND user_id = ?`, [matchId, casterId]);
      await dropTriggerOwner(connection, row, [casterId]);
      row.casters = row.casters.filter((caster) => caster.userId !== casterId);
      await pruneMatchStreams(connection, matchId, { casters: row.casters });
      // Même démarquage qu'au départ volontaire (`releaseMatchCast`).
      await unmarkIfUncast(connection, row);
      if (row.tournament_state === "RUNNING") await launchIfAllReady(connection, matchId);
      tournamentId = Number(row.tournament_id);
      pairing = castPairingOf(row);
    }),
  );
  if (tournamentId === null) return false;
  publishMatchUpdatedEvent(tournamentId, { landingLive: true });
  announceCastChange({ kind: "AUTO_RELEASED", matchId, casterId, reason, block, pairing });
  return true;
}

/**
 * Désigne l'équipe qui héberge la partie ; `null` rend la main au défaut
 * (équipe 1). Aucune garde d'état : c'est une information d'organisation.
 *
 * @returns `true` quand l'hôte a changé — renvoyer le même hôte ne change rien,
 *   et le journal du staff ne le note pas.
 * @throws `MATCH_NOT_FOUND` | `INVALID_HOST_TEAM`
 */
export async function setMatchHost(matchId: number, teamId: number | null): Promise<boolean> {
  const { tournamentId, changed } = await inTransaction(async (connection) => {
    const row = await lockLaunchMatch(connection, matchId);
    if (!row) throw new Error("MATCH_NOT_FOUND");
    if (
      teamId !== null &&
      teamId !== nullableId(row.team1_id) &&
      teamId !== nullableId(row.team2_id)
    ) {
      throw new Error("INVALID_HOST_TEAM");
    }
    // Verrou du match tenu : `changed` est exact. Même hôte = ni écriture ni
    // événement (chaque événement reconstruit l'instantané de tous les lecteurs).
    const changed = nullableId(row.host_team_id) !== teamId;
    if (changed) {
      await connection.execute(`UPDATE bg_matches SET host_team_id = ? WHERE id = ?`, [teamId, matchId]);
    }
    return { tournamentId: Number(row.tournament_id), changed };
  });
  if (changed) publishMatchUpdatedEvent(tournamentId);
  return changed;
}

/**
 * Le match entre-t-il en lancement **sans arbitre ni autogestion** ? Rend sa
 * candidature à l'alerte du staff, `null` s'il a une décision (ou pas encore
 * ses deux engagées). Rien d'autre : le match part comme avant, jamais
 * d'autogestion d'office (décision de l'utilisateur, 2026-10-26).
 */
function undecidedCandidate(row: LaunchMatchRow): NoRefereeCandidate | null {
  // Sans phase de lancement, le match part à la passe qui le verrait : personne
  // n'aurait le temps de désigner un arbitre, et l'alerte ne ferait que remplir
  // la file. Contre une fantôme, il n'y a rien à arbitrer.
  if (Number(row.match_launch_phase ?? 0) !== 1) return null;
  if (Number(row.team1_is_ghost ?? 0) === 1 || Number(row.team2_is_ghost ?? 0) === 1) return null;
  const decision = refereeDecision({
    refereeAssigned: row.referee_user_id !== null && row.refereeEligible,
    selfManaged: Number(row.self_managed ?? 0) === 1,
  });
  const pairing = launchPairingKey(nullableId(row.team1_id), nullableId(row.team2_id));
  if (decision !== "UNDECIDED" || pairing === null) return null;
  return {
    matchId: Number(row.id),
    pairing,
    scheduled: row.start_at !== null,
    phaseId: Number(row.phase_id ?? 0),
    bracket: String(row.bracket ?? ""),
    roundNumber: Number(row.round_number ?? 0),
  };
}

/**
 * Avertit le staff des matchs entrés en lancement sans décision, dans la
 * transaction de l'entretien (alerte d'arbitrage `match_no_referee`) —
 * décision de l'utilisateur du 2026-10-27 :
 *
 * - un match **planifié** (heure posée) : une alerte par match, réservée par
 *   appariement (`NO_REFEREE:<appariement>`), comme avant ;
 * - des matchs **sans horaire** : une alerte par manche, qui liste ceux qui
 *   entrent en lancement ensemble ; chaque match y garde sa réservation par
 *   appariement (`queueRoundNoRefereeAlert`) — un match de la manche entré plus
 *   tard part dans une alerte de suite qui ne liste que lui.
 *
 * Une seule clé par appariement dans les deux cas : un match dont l'heure est
 * posée ou retirée n'est pas signalé deux fois.
 */
export async function queueNoRefereeAlerts(
  connection: PoolConnection,
  candidates: readonly NoRefereeCandidate[],
): Promise<void> {
  const fresh = await withoutReservedAlerts(connection, candidates);
  const { perMatch, perRound } = groupNoRefereeAlerts(fresh);
  for (const match of perMatch) {
    await queueRefereeAlert(connection, { kind: "match_no_referee", matchId: match.matchId, pairing: match.pairing });
  }
  for (const round of perRound) await queueRoundNoRefereeAlert(connection, round.matches);
}

/**
 * Écarte, en **une** lecture, les candidats dont l'alerte est déjà réservée :
 * un match resté en lancement sans décision est revu à chaque passe de
 * l'entretien, et sa réservation ne se relit plus match par match. Simple
 * filtre : la réservation elle-même (`claimRefereeAlert`) tranche toujours une
 * course entre deux passes.
 */
async function withoutReservedAlerts(
  connection: PoolConnection,
  candidates: readonly NoRefereeCandidate[],
): Promise<NoRefereeCandidate[]> {
  if (candidates.length === 0) return [];
  const ids = [...new Set(candidates.map((candidate) => candidate.matchId))];
  let rows: (RowDataPacket & { match_id: number; alert_key: string })[];
  try {
    [rows] = await connection.execute<(RowDataPacket & { match_id: number; alert_key: string })[]>(
      `SELECT match_id, alert_key FROM bg_referee_alerts WHERE match_id IN (${sqlPlaceholders(ids.length)})`,
      ids,
    );
  } catch (error) {
    // Comme la réservation (`queueRefereeAlert`) : table absente ou verrou
    // dépassé ne défont pas le geste de l'appelant — la réservation tranche.
    if (await isTransactionAbortedOn(connection, error)) throw error;
    return [...candidates];
  }
  const reserved = new Set(rows.map((row) => `${Number(row.match_id)}:${row.alert_key}`));
  return candidates.filter((candidate) => !reserved.has(`${candidate.matchId}:${noRefereeAlertKey(candidate.pairing)}`));
}

/**
 * Le match a-t-il atteint son lancement (heure passée ou absente, pas encore
 * lancé) ? Jugé phase de lancement **allumée**, quelle que soit l'option du
 * tournoi : c'est le moment où un tournoi sans lancement part d'office.
 */
function enteredLaunch(row: LaunchMatchBaseRow, now: number): boolean {
  return matchLaunchPhase({ ...toLaunchInput(row), launchPhase: true }, now) === "LOBBY";
}

/**
 * L'entretien lance-t-il ce match maintenant ? Sans phase de lancement,
 * toujours ; sinon quand toutes ses parties sont prêtes, ou à l'échéance si
 * ses deux engagées le sont (caster ou arbitre manquant : il part quand même).
 * Une engagée pas prête à l'échéance le laisse en lancement : le balayage des
 * forfaits (`./launch-forfeit`) prononce son forfait — jamais ici, au milieu
 * d'une synchronisation que d'autres écritures empruntent.
 */
function launchesNow(row: LaunchMatchRow, now: number): boolean {
  if (Number(row.match_launch_phase ?? 0) !== 1) return true;
  const readiness = rowReadiness(row);
  if (allPartiesReady(readiness)) return true;
  return isAutoLaunchDue(toIso(row.lobby_opened_at), now) && unreadyTeamsAtDeadline(readiness) === null;
}

/**
 * L'entretien, ses matchs tous verrouillés : les comptes de leurs prods se
 * relisent en **une** lecture courante, puis chaque match adopte son
 * appariement (`adoptCurrentPairing`, la prod qui ne peut plus l'être rendue).
 */
async function adoptLockedPairings(
  connection: PoolConnection,
  locked: readonly { row: LaunchMatchRow; stale: boolean }[],
): Promise<{ row: LaunchMatchRow; stale: boolean; adopted: boolean }[]> {
  const prodIds = locked.flatMap(({ row }) => {
    const prodId = nullableId(row.prod_user_id ?? null);
    return prodId === null || row.status === "COMPLETED" ? [] : [prodId];
  });
  const prodAccounts = await loadProdAccounts(connection, prodIds, true);
  // Un appariement périmé relit déjà ses joueurs (`resetForNewPairing`, casters
  // et prod ensemble) : seuls les matchs inchangés passent par la lecture groupée.
  const prodPlayers = await prodPlayersByMatch(
    connection,
    locked.filter(({ stale }) => !stale).map(({ row }) => row),
    prodAccounts,
  );
  const adopted: { row: LaunchMatchRow; stale: boolean; adopted: boolean }[] = [];
  for (const { row, stale } of locked) {
    adopted.push({
      row,
      stale,
      adopted: await adoptCurrentPairing(connection, row, true, prodAccounts, prodPlayers.get(Number(row.id))),
    });
  }
  return adopted;
}

/**
 * Entretien du lancement d'un tournoi en cours, appelé par la synchronisation
 * passive (`syncTournamentState`) dans **sa** transaction :
 *
 * - pose `lobby_opened_at` sur les matchs qui viennent d'entrer en lancement
 *   (c'est l'origine du délai de lancement d'office) ;
 * - lance ceux dont toutes les parties sont prêtes — deux fantômes le sont
 *   d'office, et personne ne cliquerait pour elles ;
 * - à l'échéance, lance ceux dont les deux engagées sont prêtes (un caster ou
 *   l'arbitre manquant n'y fait rien) ; une engagée pas prête y perd par
 *   forfait, prononcé à part (`./launch-forfeit`) ;
 * - sur un tournoi **sans phase de lancement** (`match_launch_phase = 0`),
 *   lance aussitôt tout match qui atteint son heure (ou jouable sans heure).
 *
 * La phase est décidée en mémoire par le module pur, jamais réécrite en SQL :
 * la requête ne fait que réduire les candidats.
 *
 * `report.castCrewReleased` : levé quand un caster ou la prod a été retiré
 * d'office (inéligible, indisponible, ou devenu joueur de l'appariement qui arrive).
 *
 * @returns le nombre de matchs modifiés.
 */
export async function maintainMatchLaunches(
  connection: PoolConnection,
  tournamentId: number,
  report?: { castCrewReleased: boolean },
): Promise<number> {
  const [rows] = await connection.execute<LaunchMatchBaseRow[]>(
    `SELECT ${LAUNCH_MATCH_COLUMNS} ${LAUNCH_MATCH_FROM}
     WHERE m.tournament_id = ? AND m.status = 'READY'
       AND m.team1_id IS NOT NULL AND m.team2_id IS NOT NULL
       -- Un match à planifier n'a rien à entretenir (\`TO_PLAN\`) : l'écarter ici
       -- évite de le relire, puis de l'écarter en mémoire, à chaque passe.
       AND (m.start_at IS NOT NULL OR t.referee_scheduling = 0)
       AND (m.launched_at IS NULL
            OR NOT (m.launch_pairing <=> CONCAT(m.team1_id, ':', m.team2_id)))
     ORDER BY m.id`,
    [tournamentId],
  );
  const now = Date.now();
  let changed = 0;
  const undecided: NoRefereeCandidate[] = [];
  const locked: { row: LaunchMatchRow; stale: boolean }[] = [];
  for (const candidate of rows) {
    // Les candidats sont parcourus par identifiant croissant (`ORDER BY`) : deux
    // entretiens du même tournoi — balayage passif et relève de la modale —
    // prennent ainsi leurs verrous dans le même ordre, sans interblocage.
    //
    // Premier tri sur la lecture ordinaire, puis **relecture sous verrou**
    // avant toute écriture : un « Prêt » validé entre les deux serait sinon
    // effacé par la remise à zéro d'un appariement lu périmé, ou un lancement
    // décidé sur un « Prêt » tout juste retiré.
    //
    // La phase est jugée **comme si le lancement était allumé** : sur un
    // tournoi qui l'a éteint, le match que la règle dit déjà « lancé » n'a pas
    // encore son `launched_at` — c'est ici qu'il le reçoit, à la première
    // passe, comme un lancement d'office sans délai. Diffusions, annonces et
    // notifications, qui lisent `launched_at`, partent ainsi à l'identique.
    if (!enteredLaunch(candidate, now)) continue;
    const row = await lockLaunchMatch(connection, Number(candidate.id), true, candidate);
    if (row?.status !== "READY" || !enteredLaunch(row, now)) continue;
    const stale = row.launch_pairing !== launchPairingKey(nullableId(row.team1_id), nullableId(row.team2_id));
    locked.push({ row, stale });
  }
  // Tous les candidats sont verrouillés (par id croissant) avant toute lecture
  // de compte ou d'équipe ; la condition du cast des casters se relit, de
  // même, en une lecture par jeu — toujours l'ordre match puis compte.
  const adoptedRows = await adoptLockedPairings(connection, locked);
  const castBlocks = await loadMaintenanceCastBlocks(
    connection,
    locked.map((entry) => entry.row),
  );
  for (const { row, stale, adopted } of adoptedRows) {
    // Ni le décompte des « Prêt » ni le lancement (qui rend publics le pseudo
    // et le lien du stream) ne comptent un caster devenu inéligible.
    // Un retrait change ce que voient les lecteurs : il compte comme un
    // changement à publier, même sans lancement.
    const released = await releaseIneligibleCasters(connection, row, true, castBlocks.get(row.tournament_game));
    // Un caster retiré emporte son lien de l'accueil et de #live : l'appelant
    // qui publie le dit (`landingLive`).
    if (report && (adopted || released)) report.castCrewReleased = true;
    const undecidedMatch = undecidedCandidate(row);
    if (undecidedMatch) undecided.push(undecidedMatch);
    if (launchesNow(row, now)) {
      await connection.execute(
        `UPDATE bg_matches
         SET launched_at = NOW(), lobby_opened_at = COALESCE(lobby_opened_at, NOW())
         WHERE id = ? AND launched_at IS NULL`,
        [row.id],
      );
      changed += 1;
    } else if (row.lobby_opened_at === null) {
      await connection.execute(
        `UPDATE bg_matches SET lobby_opened_at = NOW() WHERE id = ? AND lobby_opened_at IS NULL`,
        [row.id],
      );
      changed += 1;
    } else if (stale || released || adopted) {
      changed += 1;
    }
  }
  await queueNoRefereeAlerts(connection, undecided);
  return changed;
}

/*
 * ── Arbitre désigné, autogestion, première carte ───────────────────────────
 * `docs/features/MATCH_REFEREE.md`. Toutes les écritures passent par le verrou
 * du match (`lockLaunchMatch`), comme celles des casters ; les annonces
 * (journal du staff, avis à l'arbitre retiré) partent après le commit.
 */

/** Refus communs à toute désignation : match absent, joué, ou exemption. */
function assertRefereeable(row: LaunchMatchRow | null): asserts row is LaunchMatchRow {
  assertOpenMatch(row ?? undefined);
}

/**
 * Refus communs aux gestes du staff sur un match (désignation, première carte) :
 * match absent, joué, ou exemption — qui n'a ni lancement ni carte.
 */
function assertOpenMatch(row: { status: string; is_bye: number } | undefined): void {
  if (!row) throw new Error("MATCH_NOT_FOUND");
  if (row.status === "COMPLETED") throw new Error("MATCH_ALREADY_COMPLETED");
  if (Number(row.is_bye) === 1) throw new Error("MATCH_NOT_LAUNCHABLE");
}

/**
 * Pose `refereeId` comme arbitre du match verrouillé : sa condition relue en
 * base (rôles compris, jamais ceux d'une session), le match qu'il joue refusé.
 * Éteint l'autogestion et remet son « Prêt » à zéro — sauf pour un caster du
 * match déjà prêt : un seul « Prêt » vaut pour les deux (`writeCasterReady`),
 * sa modale le montre prêt, le lancement ne doit pas l'attendre une seconde fois.
 */
async function writeReferee(
  connection: PoolConnection,
  row: LaunchMatchRow,
  refereeId: number,
  refuseSuspended = false,
): Promise<void> {
  // Lecture verrouillée : une suppression du compte en cours (verrou exclusif
  // sur sa ligne) est attendue puis lue, sans quoi l'arbitre désigné serait le
  // compte anonymisé, sur un match que son retrait n'avait pas vu. Condition
  // et opposition dans **la même** lecture (`loadRefereeStanding`).
  const standing = await loadRefereeStanding(connection, refereeId, row.tournament_game, true);
  if (standing.block) throw new Error(standing.block);
  // Opposition retenue : plus aucun arbitrage. La lecture verrouillée
  // (partagée) de la ligne du compte la sérialise : retenir l'opposition
  // l'écrit en exclusif, donc ou bien elle attend que ce geste soit validé et
  // son balayage le voit, ou bien ce geste attend qu'elle le soit et la lit
  // (`referee-objection.ts`).
  if (standing.objection) throw new Error("REFEREE_OBJECTION");
  if (refuseSuspended && (await refereeSuspended(connection, refereeId))) throw new Error("REFEREE_UNAVAILABLE");
  if (await resolveTeamParty(connection, row, refereeId)) throw new Error("REFEREE_IS_PLAYER");
  const casterReadyAt = row.casters.find((caster) => caster.userId === refereeId)?.readyAt ?? null;
  await connection.execute(
    `UPDATE bg_matches SET referee_user_id = ?, referee_ready_at = ?, self_managed = 0 WHERE id = ?`,
    [refereeId, casterReadyAt, row.id],
  );
}

/**
 * Une suspension court-elle sur ce compte ? Lecture courante (verrouillante)
 * d'**un seul** compte, dans la transaction de la désignation, **après** la
 * ligne du compte (tenue en partage par `loadRefereeStanding`) — l'ordre de
 * `suspendAccount`, qui tient le compte en exclusif jusqu'à sa validation :
 * une suspension posée pendant le geste est attendue puis lue, jamais
 * contournée entre un contrôle et l'écriture.
 */
async function refereeSuspended(connection: PoolConnection, refereeId: number): Promise<boolean> {
  return (await lockedSuspendedUserIds(connection, [refereeId])).has(refereeId);
}

/**
 * L'avis à l'arbitre qu'un autre reprend : le motif lu par le verrou, dans
 * l'ordre de `releaseIneligibleReferee` — une opposition retenue (motif
 * `OBJECTION` à l'arbitre, ligne du match au motif générique `INELIGIBLE`), puis la condition d'arbitrage, puis
 * l'équipe rejointe.
 */
function takenOverChange(row: LaunchMatchRow, matchId: number, refereeId: number): RefereeChange {
  if (row.refereeStanding?.objection) return { kind: "OBJECTION_RELEASED", matchId, refereeId, takenOver: true };
  const reason = row.refereeStanding?.block === null && row.refereeStanding.plays === true ? "JOINED_TEAM" : "INELIGIBLE";
  return { kind: "AUTO_RELEASED", matchId, refereeId, reason };
}

/**
 * « Je prends ce match » : le lecteur devient l'arbitre désigné. Un match qui
 * a déjà un arbitre éligible est refusé ; celui d'un arbitre devenu
 * inéligible est repris (l'ancien est prévenu, retrait d'office).
 *
 * @throws `NOT_REFEREE` | `REFEREE_IDENTITY_REQUIRED` | `REFEREE_OBJECTION`
 *   | `MATCH_NOT_FOUND` | `MATCH_ALREADY_COMPLETED` | `MATCH_NOT_LAUNCHABLE`
 *   | `REFEREE_IS_PLAYER` | `MATCH_ALREADY_REFEREED`
 */
export async function takeMatchReferee(matchId: number, actor: SessionActor): Promise<void> {
  const userId = actingUserId(actor, "tournaments");
  const tournamentId = await retryOnDeadlock(() =>
    inTransaction(async (connection) => {
      const row = await lockLaunchMatch(connection, matchId);
      assertRefereeable(row);
      const current = nullableId(row.referee_user_id);
      if (current === userId) {
        if (await refereeObjectionUpheld(connection, userId, true)) throw new Error("REFEREE_OBJECTION");
        return null;
      }
      if (current !== null && row.refereeEligible) throw new Error("MATCH_ALREADY_REFEREED");
      await writeReferee(connection, row, userId);
      if (current !== null) queueRefereeChange(connection, takenOverChange(row, matchId, current));
      queueRefereeChange(connection, { kind: "TAKEN", matchId, ...(current !== null ? { afterRemoval: true as const } : {}) });
      return Number(row.tournament_id);
    }),
  );
  if (tournamentId !== null) publishMatchUpdatedEvent(tournamentId);
}

/**
 * Le retrait lui-même, commun aux trois chemins (volontaire ou staff, retrait
 * d'office, opposition retenue) : l'arbitre et son « Prêt » remis à `NULL` sur
 * le match verrouillé, puis, tournoi en cours, le départ d'un match qui
 * n'attendait plus que lui. `undecided` reçoit les matchs partis sans
 * arbitre (comme `launchIfAllReady`).
 */
async function clearMatchReferee(
  connection: PoolConnection,
  row: Pick<LaunchMatchBaseRow, "tournament_state">,
  matchId: number,
  undecided?: NoRefereeCandidate[],
): Promise<void> {
  await connection.execute(`UPDATE bg_matches SET referee_user_id = NULL, referee_ready_at = NULL WHERE id = ?`, [matchId]);
  if (row.tournament_state === "RUNNING") {
    await launchIfAllReady(connection, matchId, false, undefined, undecided);
  }
}

/**
 * Retire l'arbitre désigné : le sien pour l'arbitre lui-même, n'importe lequel
 * pour le staff (`canManage`, permission `tournaments`). Sans arbitre, rien ne
 * change. Si toutes les autres parties étaient prêtes, le match part.
 *
 * Un match joué ou exempt garde son arbitre : l'histoire ne se réécrit pas.
 *
 * `expected` (staff) : l'arbitre que la fenêtre montrait ; s'il a changé
 * depuis, rien n'est retiré (`REFEREE_CHANGED`).
 *
 * `actor` porte l'état de la session : en vue joueur, refus
 * (`PLAYER_VIEW_ACTIVE`), même pour un arbitre désigné.
 *
 * @throws `MATCH_NOT_FOUND` | `MATCH_ALREADY_COMPLETED` | `MATCH_NOT_LAUNCHABLE`
 *   | `NOT_MATCH_REFEREE` | `REFEREE_CHANGED` | `PLAYER_VIEW_ACTIVE`
 */
export async function releaseMatchReferee(
  matchId: number,
  actor: SessionActor,
  canManage: boolean,
  expected?: number | null,
): Promise<void> {
  await releaseReferee(matchId, actingUserId(actor, "tournaments"), canManage, { expected });
}

/**
 * Le retrait lui-même, commun au départ de l'arbitre ({@link releaseMatchReferee},
 * vue joueur refusée) et au retrait par le staff ({@link assignMatchReferee},
 * route d'administration gardée par `can()`, que la vue joueur voit sans droit).
 */
async function releaseReferee(
  matchId: number,
  userId: number | null,
  canManage: boolean,
  { expected, guestRelease = false }: { expected?: number | null; guestRelease?: boolean } = {},
): Promise<void> {
  const tournamentId = await retryOnDeadlock(() =>
    inTransaction(async (connection) => {
      const row = await lockLaunchMatch(connection, matchId);
      assertRefereeable(row);
      const current = nullableId(row.referee_user_id);
      if (current !== userId && !canManage) throw new Error("NOT_MATCH_REFEREE");
      assertExpectedReferee(current, expected);
      if (current === null) return null;
      await clearMatchReferee(connection, row, matchId);
      queueRefereeChange(connection, {
        kind: "RELEASED",
        matchId,
        refereeId: current,
        byStaff: current !== userId,
        ...(guestRelease ? { guestRelease: true as const } : {}),
      });
      return Number(row.tournament_id);
    }),
  );
  if (tournamentId !== null) publishMatchUpdatedEvent(tournamentId);
}

/**
 * La fenêtre du staff n'est relue qu'à l'ouverture et après ses propres gestes :
 * un geste qui dit quel arbitre il croyait remplacer (`expected`, `null` pour
 * aucun) est refusé si un autre membre du staff l'a changé entre-temps, sans
 * quoi il remplacerait sans le savoir l'arbitre tout juste désigné.
 * `undefined` : pas de contrôle (appel sans fenêtre).
 */
function assertExpectedReferee(current: number | null, expected: number | null | undefined): void {
  if (expected !== undefined && expected !== current) throw new Error("REFEREE_CHANGED");
}

/**
 * Le staff désigne l'arbitre du match (`refereeId`), en remplace un, ou le
 * retire (`null`). Désigner éteint l'autogestion ; l'arbitre remplacé est
 * prévenu — sauf s'il est l'auteur du geste (`staffUserId`).
 *
 * @throws `MATCH_NOT_FOUND` | `MATCH_ALREADY_COMPLETED` | `MATCH_NOT_LAUNCHABLE`
 *   | `NOT_REFEREE` | `REFEREE_IDENTITY_REQUIRED` | `REFEREE_OBJECTION` | `REFEREE_IS_PLAYER`
 *   | `REFEREE_CHANGED` | `REFEREE_UNAVAILABLE` (`refuseSuspended` : compte suspendu)
 *
 * `options.refuseSuspended` (planning) : un compte suspendu n'est pas désigné,
 * contrôle fait **dans** la transaction qui écrit le match (`refereeSuspended`).
 * `options.guestRelease` : geste de la sortie d'un invité du planning — retrait
 * de l'invité ou pose de son remplaçant —, sans ligne de journal par match
 * (`RefereeChange` `RELEASED`/`ASSIGNED`) ni avis à l'invité retiré.
 */
export async function assignMatchReferee(
  matchId: number,
  staffUserId: number | null,
  refereeId: number | null,
  expected?: number | null,
  options: { refuseSuspended?: boolean; guestRelease?: boolean } = {},
): Promise<void> {
  if (refereeId === null) {
    await releaseReferee(matchId, staffUserId, true, { expected, guestRelease: options.guestRelease === true });
    return;
  }
  const tournamentId = await retryOnDeadlock(() =>
    inTransaction(async (connection) => {
      const row = await lockLaunchMatch(connection, matchId);
      assertRefereeable(row);
      const current = nullableId(row.referee_user_id);
      if (current === refereeId) {
        if (await refereeObjectionUpheld(connection, refereeId, true)) throw new Error("REFEREE_OBJECTION");
        return null;
      }
      assertExpectedReferee(current, expected);
      await writeReferee(connection, row, refereeId, options.refuseSuspended === true);
      queueRefereeChange(connection, {
        kind: "ASSIGNED",
        matchId,
        replacedRefereeId: current,
        actorId: staffUserId ?? undefined,
        ...(options.guestRelease === true ? { guestRelease: true as const } : {}),
      });
      return Number(row.tournament_id);
    }),
  );
  if (tournamentId !== null) publishMatchUpdatedEvent(tournamentId);
}

/** Ce que l'autogestion lit du match verrouillé. */
type SelfManagedRow = Pick<LaunchMatchBaseRow, "id" | "self_managed" | "referee_user_id" | "tournament_state">;

/**
 * Autogestion du match verrouillé : l'allumer retire l'arbitre (rendu à
 * l'appelant pour qu'il le prévienne), l'éteindre ne fait que l'éteindre.
 * Rend `undefined` quand rien ne change. `snapshotBeforeLock` : comme pour
 * `launchIfAllReady`, que l'appelant a lu avant le verrou du match.
 */
async function writeSelfManaged(
  connection: PoolConnection,
  row: SelfManagedRow,
  enabled: boolean,
  snapshotBeforeLock = false,
): Promise<{ replacedRefereeId: number | null } | undefined> {
  if ((Number(row.self_managed ?? 0) === 1) === enabled) return undefined;
  const replacedRefereeId = enabled ? nullableId(row.referee_user_id) : null;
  await connection.execute(
    enabled
      ? `UPDATE bg_matches SET self_managed = 1, referee_user_id = NULL, referee_ready_at = NULL WHERE id = ?`
      : `UPDATE bg_matches SET self_managed = 0 WHERE id = ?`,
    [row.id],
  );
  if (enabled && replacedRefereeId !== null && row.tournament_state === "RUNNING") {
    await launchIfAllReady(connection, Number(row.id), snapshotBeforeLock);
  }
  return { replacedRefereeId };
}

/**
 * Le staff passe un match en autogestion, ou l'en sort. Jamais d'office : sans
 * arbitre ni autogestion, le staff est seulement averti au lancement.
 * `actorId` : l'auteur du geste — l'arbitre qui s'écarte lui-même n'est pas prévenu.
 *
 * @throws `MATCH_NOT_FOUND` | `MATCH_ALREADY_COMPLETED` | `MATCH_NOT_LAUNCHABLE`
 */
export async function setMatchSelfManaged(matchId: number, enabled: boolean, actorId?: number): Promise<void> {
  const tournamentId = await retryOnDeadlock(() =>
    inTransaction(async (connection) => {
      const row = await lockLaunchMatch(connection, matchId);
      assertRefereeable(row);
      const written = await writeSelfManaged(connection, row, enabled);
      if (!written) return null;
      queueRefereeChange(connection, {
        kind: "SELF_MANAGED",
        matchId,
        enabled,
        replacedRefereeId: written.replacedRefereeId,
        actorId,
      });
      return Number(row.tournament_id);
    }),
  );
  if (tournamentId !== null) publishMatchUpdatedEvent(tournamentId);
}

/** Une manche du plateau : phase, numéro, et tableau (tous si `null`). */
export type RoundSelector = { phaseId: number; roundNumber: number; bracket: string | null };

/**
 * Autogestion de toute une manche, d'un geste. Le tournoi est verrouillé en
 * **première instruction** (une lecture ordinaire avant les verrous figeait
 * l'instantané `REPEATABLE READ` de la transaction), puis les matchs encore à
 * jouer de la manche (exemptions exclues) en **une** lecture verrouillante,
 * par identifiant croissant — l'ordre de l'entretien —, réduite aux colonnes
 * que l'autogestion lit ; chacun est écrit comme par `setMatchSelfManaged`.
 * Une seule ligne au journal pour la manche ; chaque arbitre retiré est
 * prévenu — sauf l'auteur du geste (`actorId`) —, les avis l'un après l'autre.
 *
 * @returns le nombre de matchs changés.
 * @throws `TOURNAMENT_NOT_FOUND`
 */
export async function setRoundSelfManaged(
  tournamentId: number,
  round: RoundSelector,
  enabled: boolean,
  actorId?: number,
): Promise<number> {
  const changed = await retryOnDeadlock(() =>
    inTransaction(async (connection) => {
      // Le tournoi d'abord, comme la première carte (`setMatchFirstMap`).
      await lockTournamentRow(connection, tournamentId);
      const [tournament] = await connection.execute<(RowDataPacket & { state: string })[]>(
        `SELECT state FROM bg_tournaments WHERE id = ?`,
        [tournamentId],
      );
      if (tournament.length === 0) throw new Error("TOURNAMENT_NOT_FOUND");
      const tournamentState = String(tournament[0].state);
      const rows = await lockRoundMatches(connection, tournamentId, round);
      const written: { matchId: number; bracket: string; replacedRefereeId: number | null }[] = [];
      for (const row of rows) {
        const result = await writeSelfManaged(connection, { ...row, tournament_state: tournamentState }, enabled, true);
        if (result) {
          written.push({ matchId: Number(row.id), bracket: String(row.bracket), replacedRefereeId: result.replacedRefereeId });
        }
      }
      return written;
    }),
  );
  if (changed.length === 0) return 0;
  publishMatchUpdatedEvent(tournamentId);
  void announceRoundSelfManagement(
    changed[0].matchId,
    enabled,
    changed.length,
    changed.some((entry) => entry.replacedRefereeId !== null),
    new Set(changed.map((entry) => entry.bracket)).size > 1,
  );
  const notices: RefereeChange[] = changed.flatMap((entry) =>
    entry.replacedRefereeId === null
      ? []
      : [{ kind: "SELF_MANAGED", matchId: entry.matchId, enabled, replacedRefereeId: entry.replacedRefereeId, actorId }],
  );
  announceRefereeChanges(notices, { log: false });
  return changed.length;
}

type RoundMatchRow = RowDataPacket & {
  id: number;
  bracket: string;
  self_managed: number | null;
  referee_user_id: number | null;
  status: string;
  is_bye: number;
};

/**
 * Matchs à jouer de la manche, verrouillés **par clé primaire** : leurs
 * identifiants sont lus d'abord sans verrou, puis seules ces lignes sont
 * verrouillées, en une requête sans jointure (MariaDB). Un verrou posé par le
 * filtre de la manche aurait pris aussi les intervalles de l'index du tournoi
 * — les « Prêt » des autres manches attendaient le geste. Statut relu sous
 * verrou.
 */
async function lockRoundMatches(
  connection: PoolConnection,
  tournamentId: number,
  round: RoundSelector,
): Promise<RoundMatchRow[]> {
  const bracketFilter = round.bracket === null ? "" : "AND bracket = ?";
  const [candidates] = await connection.execute<(RowDataPacket & { id: number })[]>(
    `SELECT id FROM bg_matches
      WHERE tournament_id = ? AND phase_id = ? AND round_number = ? ${bracketFilter}
        AND status <> 'COMPLETED' AND is_bye = 0`,
    round.bracket === null
      ? [tournamentId, round.phaseId, round.roundNumber]
      : [tournamentId, round.phaseId, round.roundNumber, round.bracket],
  );
  if (candidates.length === 0) return [];
  const ids = candidates.map((row) => Number(row.id));
  const [rows] = await connection.execute<RoundMatchRow[]>(
    `SELECT id, bracket, self_managed, referee_user_id, status, is_bye FROM bg_matches
      WHERE id IN (${sqlPlaceholders(ids.length)})
      ORDER BY id
      FOR UPDATE`,
    ids,
  );
  return rows.filter((row) => row.status !== "COMPLETED" && Number(row.is_bye) === 0);
}

/**
 * La ligne du journal d'une manche passée (ou sortie) en autogestion. Ne lève
 * jamais. `mixedBrackets` : plusieurs tableaux changés (tous les tableaux de la
 * manche) — la ligne dit « Manche N » sans nommer le tableau du premier match.
 */
async function announceRoundSelfManagement(
  sampleMatchId: number,
  enabled: boolean,
  count: number,
  removedReferee: boolean,
  mixedBrackets: boolean,
): Promise<void> {
  try {
    const row = await loadMatchLogRow(sampleMatchId);
    if (!row) return;
    const match = matchLogSubject(row);
    sendBotLog(
      formatRoundSelfManagementLog({
        tournament: match.tournament,
        roundLabel: matchRoundLabel(mixedBrackets ? "" : match.bracket, match.roundNumber, match.swiss),
        enabled,
        count,
      }),
      // Un arbitre écarté par le geste : retrait, donc alerte.
      { tournamentId: match.tournament.id, category: removedReferee ? "staff-removal" : "referees" },
    );
  } catch (error) {
    console.error(`[referee] autogestion de manche non annoncée : ${failureDiagnostic(error)}`);
  }
}

type FirstMapRow = RowDataPacket & {
  tournament_id: number;
  status: MatchStatus;
  is_bye: number;
  first_map: string | null;
  phase_id: number;
  bracket: string;
  round_number: number;
};

const FIRST_MAP_SELECT = `SELECT tournament_id, status, is_bye, first_map, phase_id, bracket, round_number FROM bg_matches WHERE id = ? LIMIT 1`;

/** Refus de la première carte : match absent, joué, ou exemption. */
function assertFirstMapSettable(row: FirstMapRow | undefined): asserts row is FirstMapRow {
  assertOpenMatch(row);
}

/**
 * Première carte du match, saisie par le staff ; `null` (ou vide) la retire.
 *
 * **Échelle** (`ROUND_MAPS.md`) : dès que la manche du match porte des cartes
 * réglées au tour, la saisie par match est fermée (`ROUND_MAPS_SET`) — une carte
 * de pool se choisit par `pickMatchMap`, et réinitialiser la manche rouvre la
 * saisie. Le tournoi est verrouillé en première instruction, en **partagé**
 * (`lockTournamentRowShared`, comme `pickMatchMap`) : la saisie ne passe pas à
 * côté d'un réglage posé au même instant (verrou exclusif de `setRoundMaps`),
 * sans attendre la première carte d'un autre match. Le match est lu avant, hors
 * transaction (lecture autonome) et sur la même connexion, pour connaître son
 * tournoi ; tout est relu sous verrou.
 *
 * Une exemption n'a pas de carte : refusée (`MATCH_NOT_LAUNCHABLE`) comme par
 * tout autre geste d'arbitrage (`assertRefereeable`).
 *
 * @throws `INVALID_FIRST_MAP` | `ROUND_MAPS_SET` | `MATCH_NOT_FOUND` | `MATCH_ALREADY_COMPLETED`
 *   | `MATCH_NOT_LAUNCHABLE`
 */
export async function setMatchFirstMap(matchId: number, rawMap: unknown): Promise<void> {
  const typed = normalizeFirstMap(rawMap);
  // Rejouée sur interblocage : le verrou tournoi puis match croise les
  // écritures d'arbitrage qui prennent le match puis le tournoi. **Une**
  // connexion par essai : la lecture du tournoi du match se fait avant la
  // transaction (lecture autonome, aucune image figée avant le verrou), sur
  // la connexion qui la porte ensuite. `withConnection` la rend par
  // `releaseWithServerLockWait` : jamais au pool sous le délai de verrou court.
  const tournamentId = await retryOnDeadlock(() =>
    withConnection(async (connection) => {
      const [pre] = await connection.execute<FirstMapRow[]>(FIRST_MAP_SELECT, [matchId]);
      assertFirstMapSettable(pre[0]);
      const ownerId = Number(pre[0].tournament_id);
      // `await` : le `finally` ne rend la connexion qu'une fois la transaction close.
      return await transact(connection, async () => {
        // Verrou **partagé** du tournoi, comme un choix dans le pool
        // (`pickMatchMap`) : il attend un remplacement des cartes du tour
        // (verrou exclusif) sans mettre en file les premières cartes des
        // autres matchs. Attente bornée (`withShortLockWait`) : passé le délai
        // court, `ER_LOCK_WAIT_TIMEOUT` rend 409 `CONCURRENT_UPDATE_RETRY`
        // au lieu de garder la connexion jusqu'à `innodb_lock_wait_timeout`.
        await withShortLockWait(connection, () => lockTournamentRowShared(connection, ownerId));
        const [rows] = await connection.execute<FirstMapRow[]>(`${FIRST_MAP_SELECT} FOR UPDATE`, [matchId]);
        const row = rows[0];
        assertFirstMapSettable(row);
        const slots = await loadRoundSlots(connection, ownerId, {
          phaseId: Number(row.phase_id),
          bracket: String(row.bracket),
          roundNumber: Number(row.round_number),
        });
        if (slots.length > 0) throw new Error("ROUND_MAPS_SET");
        if ((row.first_map ?? null) === typed) return null;
        await connection.execute(`UPDATE bg_matches SET first_map = ? WHERE id = ?`, [typed, matchId]);
        queueRefereeChange(connection, { kind: "FIRST_MAP", matchId, set: typed !== null });
        return ownerId;
      });
    }),
  );
  if (tournamentId !== null) publishMatchUpdatedEvent(tournamentId);
}

/**
 * Retire d'office l'arbitre désigné qui ne remplit plus la condition
 * d'arbitrage, ou qui joue désormais le match. Tout est relu sous verrou ; un
 * match lancé ou joué garde son arbitre (seulement tu tant qu'il est
 * inéligible). Comme au retrait volontaire, un match qui n'attendait plus que
 * lui part.
 *
 * @returns vrai si l'arbitre a été retiré.
 */
export async function releaseIneligibleReferee(
  matchId: number,
  refereeId: number,
  undecided?: NoRefereeCandidate[],
): Promise<boolean> {
  let tournamentId: number | null = null;
  let change: RefereeChange | null = null;
  // Matchs partis sans arbitre dans **cette** tentative : remis à l'appelant
  // seulement une fois la transaction validée — un lancement défait (tentative
  // rejouée, échec) ne doit pas être signalé.
  let launched: NoRefereeCandidate[] = [];
  await retryOnDeadlock(() =>
    inTransaction(async (connection) => {
      // Une tentative rejouée après un interblocage repart de zéro.
      tournamentId = null;
      change = null;
      launched = [];
      const row = await lockLaunchMatch(connection, matchId);
      if (!row || nullableId(row.referee_user_id) !== refereeId || row.status === "COMPLETED") return;
      const phase = matchLaunchPhase({ ...toLaunchInput(row), launchPhase: true }, Date.now());
      if (phase !== "TO_PLAN" && phase !== "SCHEDULED" && phase !== "LOBBY") return;
      // `lockLaunchMatch` compte déjà inéligible un arbitre qui joue le match
      // avant le départ : rien à faire tant qu'il compte. Le motif dit
      // d'abord les conditions d'arbitrage, l'équipe ensuite.
      if (row.refereeEligible) return;
      // Le motif réel : opposition retenue, équipe rejointe, ou condition perdue.
      change = takenOverChange(row, matchId, refereeId);
      await clearMatchReferee(connection, row, matchId, undecided ? launched : undefined);
      tournamentId = Number(row.tournament_id);
    }),
  );
  undecided?.push(...launched);
  if (tournamentId === null || change === null) return false;
  publishMatchUpdatedEvent(tournamentId);
  announceRefereeChange(change);
  return true;
}

/**
 * Après le retrait de l'arbitre et des casts d'un compte dont la suppression
 * est demandée (`withdrawUserCasts`, sur la transaction de la demande) : chaque
 * match non joué qu'il arbitrait est annoncé au staff (ligne anonyme), et tout
 * match touché, tournoi en cours, part s'il n'attendait plus que lui — comme
 * `releaseObjectingReferee`. Les annonces partent au commit de l'appelant
 * (`flushBotLogs`). La transaction a lu bien avant ces verrous : le match et
 * ses casters se relisent en lecture courante (`snapshotBeforeLock`) ; le
 * reste du contexte (éligibilité d'un autre arbitre, effectifs) vient de
 * l'instantané — un changement des dernières millisecondes est rattrapé par
 * le prochain geste ou balayage du match, comme pour tout lancement.
 */
export async function relaunchAfterRefereeWithdrawal(
  connection: PoolConnection,
  refereeMatchIds: readonly number[],
  castMatchIds: readonly number[] = [],
): Promise<void> {
  const refereed = new Set(refereeMatchIds);
  const matchIds = [...new Set([...refereeMatchIds, ...castMatchIds])].sort((a, b) => a - b);
  for (const matchId of matchIds) {
    const row = await lockLaunchMatch(connection, matchId, true);
    if (!row || row.status === "COMPLETED") continue;
    if (refereed.has(matchId)) queueRefereeChange(connection, { kind: "ACCOUNT_WITHDRAWN", matchId });
    if (row.tournament_state !== "RUNNING") continue;
    await adoptCurrentPairing(connection, row, true);
    await launchIfAllReady(connection, matchId, true, row);
  }
}

/** Ligne de match lue par le retrait sur opposition (`releaseObjectingReferee`). */
type ObjectionMatchRow = RowDataPacket & { tournament_id: number; status: string; referee_user_id: number | null };

const OBJECTION_MATCH_SELECT = `SELECT m.tournament_id, m.status, m.referee_user_id FROM bg_matches m WHERE m.id = ?`;

/** Le match a-t-il encore cet arbitre, sans être joué ? */
function objectionReleasable(row: ObjectionMatchRow | undefined, refereeId: number): row is ObjectionMatchRow {
  return row !== undefined && nullableId(row.referee_user_id) === refereeId && row.status !== "COMPLETED";
}

/**
 * Retire de ce match l'arbitre dont l'opposition vient d'être retenue
 * (`referee-objection.ts`) — **quel que soit l'état du match tant qu'il n'est
 * pas joué**, lancé compris, contrairement au retrait d'office. Relu sous le
 * verrou du match ; s'il n'en est plus l'arbitre ou que le match est joué,
 * rien ne change, de même si l'opposition a été levée entre-temps. Un match qui n'attendait plus que lui part ; l'arbitre est
 * prévenu (motif `OBJECTION`), le journal dit « retiré par le staff ».
 *
 * `batch` (balayage d'une opposition, `referee-objection.ts`) : ni avis ni
 * `match_updated` ici — le tournoi du match retiré y est ajouté après
 * validation, l'appelant rediffuse chaque tournoi **une** fois et envoie un avis
 * récapitulatif (`announceObjectionReleases`).
 *
 * @returns vrai si l'arbitre a été retiré.
 */
export async function releaseObjectingReferee(
  matchId: number,
  refereeId: number,
  undecided?: NoRefereeCandidate[],
  batch?: { tournamentIds: Set<number> },
): Promise<boolean> {
  // Comme `releaseIneligibleReferee` : remis à l'appelant après validation seulement.
  let launched: NoRefereeCandidate[] = [];
  const tournamentId = await retryOnDeadlock(() =>
    withConnection(async (connection) => {
      launched = [];
      // Le tournoi du match lu **avant** la transaction (lecture autonome, sur
      // la connexion qui la porte ensuite) : le verrou du tournoi se prend
      // ainsi **avant** celui du match, dans l'ordre du moteur
      // (`lockTournamentRow` puis `lockLaunchMatch`) — l'inverse croiserait
      // un avancement qui tient le tournoi et attend ce match. Un match déjà
      // sans cet arbitre ou joué ne prend aucun verrou.
      const [pre] = await connection.execute<ObjectionMatchRow[]>(`${OBJECTION_MATCH_SELECT} LIMIT 1`, [matchId]);
      if (!objectionReleasable(pre[0], refereeId)) return null;
      const ownerId = Number(pre[0].tournament_id);
      return await transact(connection, async () => {
        launched = [];
        // État du tournoi en lecture **partagée**, en première instruction (une
        // table, sans jointure — règle MariaDB) : un passage RUNNING → FINISHED
        // (verrou exclusif) attend ce retrait, et le lancement qu'il déclenche
        // ne se décide pas sur un état périmé. Tournoi disparu : rien n'est
        // retiré ni compté.
        const [tournament] = await connection.execute<(RowDataPacket & { state: string })[]>(
          `SELECT state FROM bg_tournaments WHERE id = ? LIMIT 1 LOCK IN SHARE MODE`,
          [ownerId],
        );
        if (!tournament[0]) return null;
        // Verrou **allégé** : la seule ligne du match, sans le contexte complet
        // de `lockLaunchMatch` (condition de l'arbitre, équipes, casters) —
        // inutile pour un retrait, et relu par `launchIfAllReady` une fois
        // l'arbitre ôté, s'il y a lieu de lancer. Puis le compte, comme
        // `lockLaunchMatch` puis `writeReferee` : match, puis compte.
        const [rows] = await connection.execute<ObjectionMatchRow[]>(`${OBJECTION_MATCH_SELECT} LIMIT 1 FOR UPDATE`, [
          matchId,
        ]);
        const row = rows[0];
        if (!objectionReleasable(row, refereeId) || Number(row.tournament_id) !== ownerId) return null;
        // Relue sous le verrou du match : levée entre-temps, l'opposition ne
        // retire plus rien.
        if (!(await refereeObjectionUpheld(connection, refereeId, true))) return null;
        await clearMatchReferee(
          connection,
          { tournament_state: tournament[0].state },
          matchId,
          undecided ? launched : undefined,
        );
        if (!batch) queueRefereeChange(connection, { kind: "OBJECTION_RELEASED", matchId, refereeId });
        return ownerId;
      });
    }),
  );
  undecided?.push(...launched);
  if (tournamentId === null) return false;
  if (batch) batch.tournamentIds.add(tournamentId);
  else publishMatchUpdatedEvent(tournamentId);
  return true;
}

/** L'appariement lu sous verrou, porté par l'annonce d'un changement de caster (`CastPairing`). */
function castPairingOf(row: { team1_id?: number | null; team2_id?: number | null }): CastPairing {
  return { team1Id: nullableId(row.team1_id ?? null), team2Id: nullableId(row.team2_id ?? null) };
}
