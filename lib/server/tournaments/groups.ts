/**
 * Phase de poules d'un tournoi multi-phases (`docs/features/GROUP_STAGE.md`) :
 * tirage et calendrier au lancement, barrages, abandon et son annulation.
 *
 * Les règles vivent dans `lib/shared/group-stage.ts` (pur) ; ce module lit les
 * matchs, rejoue ces règles et écrit ce qu'elles disent. Rien n'est accumulé :
 * seuls le tirage (`group_index`, `seed`) et les abandons (`status`,
 * `forfeit_match_ids`) sont stockés, dans `bg_tournament_phase_teams`.
 *
 * Tous les appelants tiennent déjà le verrou du tournoi (`reconcilePhases`,
 * abandon, annulation).
 */
import type { PoolConnection, RowDataPacket } from "mysql2/promise";
import { sqlPlaceholders } from "@/lib/server/sql-placeholders";
import { forfeitMapCount, type MatchFormat } from "@/lib/shared/match-format";
import {
  computeGroupStandings,
  GROUP_TIEBREAK_BRACKET,
  groupFixtures,
  planGroupTiebreaks,
  rankGroupPhase,
  resolveGroupCount,
  serpentineGroups,
  type GroupMatch,
  type GroupPair,
  type GroupTable,
  type GroupTeam,
  type RankedGroupTeam,
  groupForfeitCancellable,
} from "@/lib/shared/group-stage";
import type { PhaseRow } from "./_internal";
import { withShortLockWait } from "./lock-wait";
import { ALL_MAP_SOURCES, clearMapSets } from "./match-maps";
import { loadTournamentMatchFormat } from "./repository";

type GroupPhase = Pick<PhaseRow, "id" | "group_count" | "group_qualifiers">;

/** Match de la phase tel que lu ici : la vue du classement, et s'il porte une saisie. */
type StoredGroupMatch = GroupMatch & { roundNumber: number; matchNumber: number; hasInput: boolean };

type StoredGroupTeam = GroupTeam & { forfeitMatchIds: number[] };

const qualifiersPerGroup = (phase: GroupPhase): number => Math.max(1, Number(phase.group_qualifiers ?? 1));

const orNull = (value: number | null): number | null => (value === null ? null : Number(value));

/** Matchs insérés par instruction au lancement. */
const INSERT_CHUNK = 200;

/** Insère des rencontres prêtes à jouer, en lots. */
async function insertReadyMatches(
  conn: PoolConnection,
  tournamentId: number,
  phaseId: number,
  bracket: "UPPER" | typeof GROUP_TIEBREAK_BRACKET,
  fixtures: readonly (GroupPair & { matchNumber: number })[],
): Promise<void> {
  for (let start = 0; start < fixtures.length; start += INSERT_CHUNK) {
    const chunk = fixtures.slice(start, start + INSERT_CHUNK);
    await conn.execute(
      `INSERT INTO bg_matches
         (tournament_id, phase_id, bracket, round_number, match_number, team1_id, team2_id, status)
       VALUES ${chunk.map(() => "(?, ?, ?, ?, ?, ?, ?, 'READY')").join(", ")}`,
      chunk.flatMap((fixture) => [
        tournamentId,
        phaseId,
        bracket,
        fixture.roundNumber,
        fixture.matchNumber,
        fixture.team1Id,
        fixture.team2Id,
      ]),
    );
  }
}

/**
 * Lance la phase : répartit les équipes en serpentin sur leur ordre de départ,
 * fige ce tirage et crée **tous** les matchs de poule.
 */
export async function startGroupPhase(
  conn: PoolConnection,
  tournamentId: number,
  phase: GroupPhase,
  teamIds: readonly number[],
): Promise<void> {
  const phaseId = Number(phase.id);
  const count = resolveGroupCount(teamIds.length, Number(phase.group_count ?? 1), qualifiersPerGroup(phase));
  const indexes = serpentineGroups(teamIds.length, count);
  await conn.execute(
    `UPDATE bg_tournament_phase_teams
        SET group_index = CASE team_id ${teamIds.map(() => "WHEN ? THEN ?").join(" ")} ELSE group_index END
      WHERE phase_id = ?`,
    [...teamIds.flatMap((teamId, index) => [teamId, indexes[index]]), phaseId],
  );
  const groups: number[][] = Array.from({ length: count }, () => []);
  teamIds.forEach((teamId, index) => groups[indexes[index]].push(teamId));
  await insertReadyMatches(conn, tournamentId, phaseId, "UPPER", groupFixtures(groups));
}

function parseMatchIds(raw: string | null): number[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((id): id is number => Number.isInteger(id)) : [];
  } catch {
    return [];
  }
}

/** Équipes de la phase, tirage et abandon compris. Lecture verrouillante : voir {@link loadGroupMatches}. */
async function loadGroupTeams(conn: PoolConnection, phaseId: number): Promise<StoredGroupTeam[]> {
  const [rows] = await conn.execute<
    (RowDataPacket & {
      team_id: number;
      seed: number;
      group_index: number | null;
      status: string;
      forfeit_match_ids: string | null;
    })[]
  >(
    `SELECT team_id, seed, group_index, status, forfeit_match_ids
       FROM bg_tournament_phase_teams WHERE phase_id = ? ORDER BY seed ASC FOR UPDATE`,
    [phaseId],
  );
  return rows
    .filter((row) => row.group_index !== null)
    .map((row) => ({
      teamId: Number(row.team_id),
      groupIndex: Number(row.group_index),
      seed: Number(row.seed),
      forfeited: row.status === "FORFEIT",
      forfeitMatchIds: parseMatchIds(row.forfeit_match_ids),
    }));
}

/**
 * Matchs de la phase, relus **sous verrou**. Les rounds de poule se jouent en
 * parallèle : deux derniers scores validés ensemble ne se verraient pas dans
 * l'image de leur transaction, aucun des deux ne trouverait la poule finie, et
 * plus rien ne la relirait. La lecture verrouillante voit le score commité, ou
 * forme avec lui un interblocage que `retryOnDeadlock` rejoue. Les écritures de
 * score prennent le tournoi d'abord (`beginMatchWrite`, `./index`) : entre elles,
 * ce croisement n'arrive pas.
 *
 * `FORCE INDEX` : dès que la phase pèse lourd dans la table, l'optimiseur
 * parcourt la clé primaire, et une lecture verrouillante verrouille **tout ce
 * qu'elle parcourt** — les matchs de tous les autres tournois.
 */
async function loadGroupMatches(
  conn: PoolConnection,
  tournamentId: number,
  phaseId: number,
): Promise<StoredGroupMatch[]> {
  type Row = RowDataPacket & {
    id: number;
    bracket: string;
    round_number: number;
    match_number: number;
    status: string;
    team1_id: number | null;
    team2_id: number | null;
    team1_score: number | null;
    team2_score: number | null;
    winner_team_id: number | null;
    forfeit_team_id: number | null;
    double_forfeit: number | null;
    team1_reported_at: unknown;
    team2_reported_at: unknown;
  };
  const [rows] = await withShortLockWait(conn, () =>
    conn.execute<Row[]>(
      `SELECT id, bracket, round_number, match_number, status, team1_id, team2_id, team1_score, team2_score,
              winner_team_id, forfeit_team_id, double_forfeit, team1_reported_at, team2_reported_at
         FROM bg_matches FORCE INDEX (idx_bg_matches_phase_round)
        WHERE tournament_id = ? AND phase_id = ?
        ORDER BY id FOR UPDATE`,
      [tournamentId, phaseId],
    ),
  );
  return rows.map((row) => {
    const decided = row.status === "COMPLETED";
    return {
      id: Number(row.id),
      bracket: row.bracket,
      roundNumber: Number(row.round_number),
      matchNumber: Number(row.match_number),
      team1Id: orNull(row.team1_id),
      team2Id: orNull(row.team2_id),
      team1Score: orNull(row.team1_score),
      team2Score: orNull(row.team2_score),
      winnerTeamId: orNull(row.winner_team_id),
      forfeitTeamId: orNull(row.forfeit_team_id),
      doubleForfeit: decided && Number(row.double_forfeit ?? 0) === 1,
      decided,
      hasInput:
        decided ||
        row.team1_score !== null ||
        row.team2_score !== null ||
        row.team1_reported_at !== null ||
        row.team2_reported_at !== null,
    };
  });
}

/** Issue d'un forfait à écrire : l'équipe 1, l'équipe 2, ou les deux. */
type ForfeitSide = "team1" | "team2" | "both";

/** Clôt des rencontres par forfait, au score plein de `format`. */
async function closeByForfeit(
  conn: PoolConnection,
  matchIds: readonly number[],
  side: ForfeitSide,
  format: MatchFormat | null,
): Promise<void> {
  if (matchIds.length === 0) return;
  const maps = forfeitMapCount(format);
  const outcome = {
    team1: "winner_team_id = team2_id, loser_team_id = team1_id, forfeit_team_id = team1_id, double_forfeit = 0",
    team2: "winner_team_id = team1_id, loser_team_id = team2_id, forfeit_team_id = team2_id, double_forfeit = 0",
    both: "winner_team_id = NULL, loser_team_id = NULL, forfeit_team_id = NULL, double_forfeit = 1",
  }[side];
  const scores = { team1: [0, maps], team2: [maps, 0], both: [null, null] }[side];
  await conn.execute(
    `UPDATE bg_matches SET
       status = 'COMPLETED', ${outcome}, team1_score = ?, team2_score = ?,
       team1_report_score = NULL, team1_report_opponent_score = NULL, team1_reported_at = NULL,
       team2_report_score = NULL, team2_report_opponent_score = NULL, team2_reported_at = NULL,
       score_deadline_at = NULL
     WHERE id IN (${sqlPlaceholders(matchIds.length)})`,
    [...scores, ...matchIds],
  );
  // Le détail map par map, proposé ou noté, ne décrit pas un forfait.
  await clearMapSets(conn, matchIds, ALL_MAP_SOURCES);
}

function forfeitSideOf(match: GroupMatch, gone: ReadonlySet<number>): ForfeitSide | null {
  const team1Gone = match.team1Id !== null && gone.has(match.team1Id);
  const team2Gone = match.team2Id !== null && gone.has(match.team2Id);
  if (team1Gone && team2Gone) return "both";
  if (team1Gone) return "team1";
  return team2Gone ? "team2" : null;
}

async function saveForfeitMatchIds(conn: PoolConnection, phaseId: number, team: StoredGroupTeam): Promise<void> {
  await conn.execute(
    `UPDATE bg_tournament_phase_teams SET forfeit_match_ids = ? WHERE phase_id = ? AND team_id = ?`,
    [team.forfeitMatchIds.length > 0 ? JSON.stringify(team.forfeitMatchIds) : null, phaseId, team.teamId],
  );
}

/**
 * Règle 6 : les matchs de poule restants d'une équipe qui a abandonné sont
 * perdus au score plein. Leurs identifiants sont gardés sur l'équipe, pour que
 * l'annulation ne rouvre qu'eux. Rejoué à chaque réconciliation : un retour en
 * arrière peut rendre « à jouer » un match qu'une équipe partie avait joué.
 *
 * @returns `true` si des rencontres ont été closes (les matchs sont à relire).
 */
async function closeAbandonedMatches(
  conn: PoolConnection,
  phaseId: number,
  teams: readonly StoredGroupTeam[],
  matches: readonly StoredGroupMatch[],
  format: MatchFormat | null,
): Promise<boolean> {
  const gone = new Map(teams.filter((team) => team.forfeited).map((team) => [team.teamId, team]));
  if (gone.size === 0) return false;
  const goneIds = new Set(gone.keys());
  const closing = matches
    .filter((match) => !match.decided && match.bracket !== GROUP_TIEBREAK_BRACKET)
    .map((match) => ({ match, side: forfeitSideOf(match, goneIds) }))
    .filter((entry) => entry.side !== null);
  if (closing.length === 0) return false;
  for (const side of ["team1", "team2", "both"] as const) {
    const ids = closing.filter((entry) => entry.side === side).map((entry) => entry.match.id);
    await closeByForfeit(conn, ids, side, format);
  }
  for (const team of gone.values()) {
    const lost = closing
      .filter(({ match }) => match.team1Id === team.teamId || match.team2Id === team.teamId)
      .map((entry) => entry.match.id);
    if (lost.length === 0) continue;
    team.forfeitMatchIds = [...new Set([...team.forfeitMatchIds, ...lost])];
    await saveForfeitMatchIds(conn, phaseId, team);
  }
  return true;
}

/** Supprime des barrages qui ne sont plus dus. */
async function deleteTiebreaks(conn: PoolConnection, matchIds: readonly number[]): Promise<void> {
  if (matchIds.length === 0) return;
  // Annonces, rappels et avis de départ compris : le même ménage que le retour en arrière.
  const { deleteMatches } = await import("./rollback");
  await deleteMatches(conn, matchIds);
}

/** Barrages à créer, numérotés à la suite de ceux qui existent dans leur tour. */
function numberedTiebreaks(
  pairs: readonly GroupPair[],
  kept: readonly StoredGroupMatch[],
): (GroupPair & { matchNumber: number })[] {
  const last = new Map<number, number>();
  for (const match of kept) {
    if (match.bracket !== GROUP_TIEBREAK_BRACKET) continue;
    last.set(match.roundNumber, Math.max(last.get(match.roundNumber) ?? 0, match.matchNumber));
  }
  return pairs.map((pair) => {
    const matchNumber = (last.get(pair.roundNumber) ?? 0) + 1;
    last.set(pair.roundNumber, matchNumber);
    return { ...pair, matchNumber };
  });
}

/** Aligne les barrages en base sur ceux que le classement demande (règles 8 et 10). */
async function syncTiebreaks(
  conn: PoolConnection,
  tournamentId: number,
  phaseId: number,
  teams: readonly StoredGroupTeam[],
  matches: readonly StoredGroupMatch[],
  tables: readonly GroupTable[],
): Promise<void> {
  const plan = planGroupTiebreaks(tables, matches);
  if (plan.create.length === 0 && plan.removeIds.length === 0) return;
  const gone = new Set(teams.filter((team) => team.forfeited).map((team) => team.teamId));
  const candidates = new Set(plan.removeIds);
  // Une saisie en cours ne s'efface pas : le verrou de score interdit déjà de
  // corriger la poule sous elle. Seul un abandon rend son barrage sans objet.
  const removed = matches
    .filter((match) => candidates.has(match.id) && (!match.hasInput || forfeitSideOf(match, gone) !== null))
    .map((match) => match.id);
  await deleteTiebreaks(conn, removed);
  const kept = matches.filter((match) => !removed.includes(match.id));
  await insertReadyMatches(
    conn,
    tournamentId,
    phaseId,
    GROUP_TIEBREAK_BRACKET,
    numberedTiebreaks(plan.create, kept),
  );
}

/** Format des matchs de poule de la phase, celui des barrages excepté. */
function loadPoolFormat(conn: PoolConnection, tournamentId: number, phaseId: number): Promise<MatchFormat | null> {
  return loadTournamentMatchFormat(conn, tournamentId, { phaseId, bracket: "UPPER", roundNumber: 1 });
}

/**
 * Rejoue la phase : clôt ce qu'un abandon laisse ouvert, aligne les barrages
 * dus, et rend son classement quand toutes les poules sont tranchées.
 *
 * `finished` : tournoi clos sur cette phase (une seule qualifiée, plus d'arbre à
 * jouer). Une correction y rejoue le classement sans créer ni effacer de
 * barrage : personne ne pourrait plus le jouer.
 *
 * @returns le classement de la phase, ou `null` tant qu'une poule n'est pas tranchée.
 */
export async function reconcileGroupPhase(
  conn: PoolConnection,
  tournamentId: number,
  phase: GroupPhase,
  finished = false,
): Promise<RankedGroupTeam[] | null> {
  const phaseId = Number(phase.id);
  const qualifiers = qualifiersPerGroup(phase);
  const format = await loadPoolFormat(conn, tournamentId, phaseId);
  const teams = await loadGroupTeams(conn, phaseId);
  let matches = await loadGroupMatches(conn, tournamentId, phaseId);
  if (await closeAbandonedMatches(conn, phaseId, teams, matches, format)) {
    matches = await loadGroupMatches(conn, tournamentId, phaseId);
  }
  const tables = computeGroupStandings(teams, matches, qualifiers, format, finished);
  if (!finished) await syncTiebreaks(conn, tournamentId, phaseId, teams, matches, tables);
  return tables.every((table) => table.settled) ? rankGroupPhase(tables, qualifiers) : null;
}

/**
 * Une correction a-t-elle changé l'issue d'une phase de poules **déjà close** ?
 * Règle 10 : tant que la phase suivante est vierge, elle se repose. Lecture
 * seule, comparée au classement enregistré à la clôture.
 */
export async function groupPhaseOutcomeChanged(
  conn: PoolConnection,
  tournamentId: number,
  phase: GroupPhase,
): Promise<boolean> {
  const phaseId = Number(phase.id);
  const [stored] = await conn.execute<
    (RowDataPacket & { team_id: number; rank: number | null; qualified: number })[]
  >("SELECT team_id, `rank`, qualified FROM bg_tournament_phase_teams WHERE phase_id = ?", [phaseId]);
  const teams = await loadGroupTeams(conn, phaseId);
  const matches = await loadGroupMatches(conn, tournamentId, phaseId);
  const qualifiers = qualifiersPerGroup(phase);
  const tables = computeGroupStandings(
    teams,
    matches,
    qualifiers,
    await loadPoolFormat(conn, tournamentId, phaseId),
  );
  if (tables.some((table) => !table.settled)) return true;
  const before = new Map(stored.map((row) => [Number(row.team_id), row]));
  return rankGroupPhase(tables, qualifiers).some((entry) => {
    const row = before.get(entry.teamId);
    return !row || Number(row.rank) !== entry.rank || (Number(row.qualified) === 1) !== entry.qualified;
  });
}

/**
 * Abandon pendant une phase de poules : l'équipe est marquée `FORFEIT` ; la
 * réconciliation qui suit clôt ses matchs restants et retire ses barrages.
 *
 * @throws `TEAM_NOT_IN_TOURNAMENT` | `TEAM_ALREADY_OUT`
 */
export async function forfeitGroupTeam(conn: PoolConnection, phaseId: number, teamId: number): Promise<void> {
  const team = (await loadGroupTeams(conn, phaseId)).find((entry) => entry.teamId === teamId);
  if (!team) throw new Error("TEAM_NOT_IN_TOURNAMENT");
  if (team.forfeited) throw new Error("TEAM_ALREADY_OUT");
  await conn.execute(
    `UPDATE bg_tournament_phase_teams SET status = 'FORFEIT' WHERE phase_id = ? AND team_id = ?`,
    [phaseId, teamId],
  );
}

/**
 * Annule un abandon : rouvre les matchs que **lui** a clos, et eux seuls. Un
 * match qu'une adversaire a perdu en partant à son tour reste perdu par elle.
 * Refusé dès qu'un barrage de la poule porte une saisie : il a été joué sur un
 * classement où l'équipe n'était plus.
 *
 * @throws `TEAM_NOT_IN_TOURNAMENT` | `TEAM_NOT_FORFEITED` | `FORFEIT_ROUND_PASSED`
 */
export async function cancelGroupForfeit(
  conn: PoolConnection,
  tournamentId: number,
  phaseId: number,
  teamId: number,
): Promise<void> {
  const teams = await loadGroupTeams(conn, phaseId);
  const team = teams.find((entry) => entry.teamId === teamId);
  if (!team) throw new Error("TEAM_NOT_IN_TOURNAMENT");
  if (!team.forfeited) throw new Error("TEAM_NOT_FORFEITED");

  const matches = await loadGroupMatches(conn, tournamentId, phaseId);
  const tiebreaks = matches.filter((match) => match.bracket === GROUP_TIEBREAK_BRACKET);
  if (!groupForfeitCancellable(teamId, teams, tiebreaks)) throw new Error("FORFEIT_ROUND_PASSED");

  const closed = new Set(team.forfeitMatchIds);
  const reopened = matches.filter(
    (match) => closed.has(match.id) && match.decided && (match.forfeitTeamId === teamId || match.doubleForfeit),
  );
  const { clearMatchResults } = await import("./rollback");
  await clearMatchResults(conn, reopened.map((match) => match.id));
  await conn.execute(
    `UPDATE bg_tournament_phase_teams SET status = 'ACTIVE', forfeit_match_ids = NULL
      WHERE phase_id = ? AND team_id = ?`,
    [phaseId, teamId],
  );
}
