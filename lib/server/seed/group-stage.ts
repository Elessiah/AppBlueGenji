/**
 * Tournois à poules du jeu de test (`docs/features/GROUP_STAGE.md`) : joués par
 * l'orchestration réelle sur le scénario de `group-stage-script.ts`, puis
 * comparés à la base aux classements, barrage et croisements attendus.
 */
import type { Pool, PoolConnection, RowDataPacket } from "mysql2/promise";
import { GROUP_TIEBREAK_BRACKET } from "@/lib/shared/group-stage";
import { forfeitGroupTeam } from "../tournaments/groups";
import { initializeMultiTournament, reconcilePhases } from "../tournaments/phases";
import { loadPhases } from "../tournaments/phases-repository";
import { getMatchRows } from "../tournaments/repository";
import { finalizeMatch } from "../tournaments/scoring";
import { SEED_TOURNAMENT_PREFIX, TOURNAMENTS } from "./cases";
import { scriptedScore, SHORT_STRIKE_EXPECTED, type SeedGroupScript, type SeedStage } from "./group-stage-script";
import { readyMatches, type MatchRowLike } from "./match-play";

type SeedOrder = Map<number, number>;

/** Ordre de départ de la phase de poules, par équipe. */
async function loadSeedOrder(connection: PoolConnection, phaseId: number): Promise<SeedOrder> {
  const [rows] = await connection.execute<(RowDataPacket & { team_id: number; seed: number })[]>(
    `SELECT team_id, seed FROM bg_tournament_phase_teams WHERE phase_id = ? ORDER BY seed ASC`,
    [phaseId],
  );
  return new Map(rows.map((row, index) => [Number(row.team_id), index + 1]));
}

const seedOf = (order: SeedOrder, teamId: number | null): number => order.get(Number(teamId)) ?? 0;

function stageOf(match: MatchRowLike, groupPhaseId: number): SeedStage {
  if (Number(match.phase_id) !== groupPhaseId) return "BRACKET";
  return match.bracket === GROUP_TIEBREAK_BRACKET ? "TIEBREAK" : "POOL";
}

/** Ce que chaque arrêt laisse jouer ; en poules, la première manche seulement. */
function playable(match: MatchRowLike, stage: SeedStage, script: SeedGroupScript): boolean {
  if (script.stop === "POOLS") return stage === "POOL" && Number(match.round_number) === 1;
  if (script.stop === "TIEBREAK") return stage === "POOL";
  if (script.stop === "BRACKET") return stage !== "BRACKET";
  return true;
}

async function playScripted(
  connection: PoolConnection,
  tournamentId: number,
  match: MatchRowLike,
  stage: SeedStage,
  order: SeedOrder,
): Promise<void> {
  const [team1Score, team2Score] = scriptedScore(stage, seedOf(order, match.team1_id), seedOf(order, match.team2_id));
  const drawn = team1Score === team2Score;
  const [winner, loser] = team1Score > team2Score ? [match.team1_id, match.team2_id] : [match.team2_id, match.team1_id];
  await finalizeMatch(connection, tournamentId, match, {
    team1Score,
    team2Score,
    winnerTeamId: drawn ? null : Number(winner),
    loserTeamId: drawn ? null : Number(loser),
  });
  await reconcilePhases(tournamentId, connection);
}

/** Lance le tournoi (phases déjà écrites) et le joue jusqu'à l'arrêt demandé. */
export async function generateGroupStageTournament(
  connection: PoolConnection,
  tournamentId: number,
  script: SeedGroupScript,
): Promise<void> {
  await initializeMultiTournament(tournamentId, connection);
  await reconcilePhases(tournamentId, connection);
  const phaseId = Number((await loadPhases(connection, tournamentId))[0].id);
  const order = await loadSeedOrder(connection, phaseId);

  let played = 0;
  for (;;) {
    const next = readyMatches(await getMatchRows(connection, tournamentId)).find((match) =>
      playable(match, stageOf(match, phaseId), script),
    );
    if (!next) break;
    await playScripted(connection, tournamentId, next, stageOf(next, phaseId), order);
    played++;
  }

  if (script.forfeitSeed !== undefined) {
    const teamId = [...order].find(([, seed]) => seed === script.forfeitSeed)?.[0];
    await forfeitGroupTeam(connection, phaseId, Number(teamId));
    await reconcilePhases(tournamentId, connection);
  }
  console.log(`    ↳ poules : ${played} matchs simulés`);
}

function expectSame(tournament: string, what: string, actual: unknown, expected: unknown): void {
  if (JSON.stringify(actual) === JSON.stringify(expected)) return;
  throw new Error(
    `Contrôle des poules — ${tournament} : ${what} ${JSON.stringify(actual)}, attendu ${JSON.stringify(expected)}`,
  );
}

const pairOf = (match: MatchRowLike, order: SeedOrder): number[] =>
  [seedOf(order, match.team1_id), seedOf(order, match.team2_id)].sort((a, b) => a - b);

/** Compare un tournoi calqué sur le Short Strike à ce que son scénario doit donner. */
async function checkShortStrike(connection: PoolConnection, name: string, tournamentId: number, script: SeedGroupScript) {
  const phases = await loadPhases(connection, tournamentId);
  const phaseId = Number(phases[0].id);
  const order = await loadSeedOrder(connection, phaseId);
  const matches = await getMatchRows(connection, tournamentId);

  const [teams] = await connection.execute<
    (RowDataPacket & { team_id: number; group_index: number; rank: number | null; qualified: number })[]
  >(
    "SELECT team_id, group_index, `rank`, qualified FROM bg_tournament_phase_teams WHERE phase_id = ? ORDER BY seed ASC",
    [phaseId],
  );
  const pools = [0, 1].map((group) =>
    teams.filter((row) => Number(row.group_index) === group).map((row) => seedOf(order, row.team_id)),
  );
  expectSame(name, "poules", pools, SHORT_STRIKE_EXPECTED.pools);

  const tiebreaks = matches.filter((match) => stageOf(match, phaseId) === "TIEBREAK").map((match) => pairOf(match, order));
  expectSame(name, "barrages", tiebreaks, script.stop === "POOLS" ? [] : [SHORT_STRIKE_EXPECTED.tiebreak]);
  if (script.stop === "POOLS" || script.stop === "TIEBREAK") {
    expectSame(name, "phase de poules", phases[0].state, "RUNNING");
    return;
  }

  const ranking = [...teams].sort((a, b) => Number(a.rank) - Number(b.rank));
  expectSame(name, "classement des poules", ranking.map((row) => seedOf(order, row.team_id)), SHORT_STRIKE_EXPECTED.phaseRanking);
  expectSame(name, "qualifiées", ranking.filter((row) => Number(row.qualified) === 1).length, 4);
  const semifinals = matches
    .filter((match) => stageOf(match, phaseId) === "BRACKET" && match.bracket === "UPPER" && Number(match.round_number) === 1)
    .sort((a, b) => Number(a.match_number) - Number(b.match_number))
    .map((match) => pairOf(match, order));
  expectSame(name, "demi-finales", semifinals, SHORT_STRIKE_EXPECTED.semifinals);
  if (script.stop !== "FINISHED") return;

  const [registrations] = await connection.execute<(RowDataPacket & { team_id: number })[]>(
    `SELECT team_id FROM bg_tournament_registrations WHERE tournament_id = ? ORDER BY final_rank ASC`,
    [tournamentId],
  );
  expectSame(name, "classement final", registrations.map((row) => seedOf(order, row.team_id)), SHORT_STRIKE_EXPECTED.finalRanking);
}

/** Contrôle, dans la vraie base, les tournois à poules que le seed vient de jouer. */
export async function checkGroupStages(db: Pool): Promise<void> {
  const connection = await db.getConnection();
  try {
    let checked = 0;
    for (const def of TOURNAMENTS) {
      if (!def.groupScript || def.teamCount !== 8) continue;
      const [rows] = await connection.execute<(RowDataPacket & { id: number })[]>(
        `SELECT id FROM bg_tournaments WHERE name = ? ORDER BY id DESC LIMIT 1`,
        [`${SEED_TOURNAMENT_PREFIX}${def.name}`],
      );
      await checkShortStrike(connection, def.name, Number(rows[0].id), def.groupScript);
      checked++;
    }
    console.log(`🔎 Poules : ${checked} tournois conformes (tirage, barrages, croisements, classements)`);
  } finally {
    connection.release();
  }
}
