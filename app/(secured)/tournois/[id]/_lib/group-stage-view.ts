/**
 * Ce qu'affiche la vue des poules (`docs/features/GROUP_STAGE.md`), décidé hors
 * du composant : la règle se teste sans rendu.
 *
 * Le classement n'arrive pas du serveur : il se **rejoue** ici, par la fonction
 * même qui y crée les barrages et clôt la phase (`computeGroupStandings`), sur
 * les matchs déjà dans l'instantané. La vue dit donc toujours ce que disent les
 * scores affichés à côté, phase en cours comme phase close, page sans compte
 * comprise.
 */
import {
  computeGroupStandings,
  GROUP_TIEBREAK_BRACKET,
  groupForfeitCancellable,
  type GroupStandingRow,
  type GroupTeam,
} from "@/lib/shared/group-stage";
import type { MatchFormat } from "@/lib/shared/match-format";
import { phaseMatchFormat } from "@/lib/shared/match-format-resolution";
import { fromBracketMatch, hasScoreInput } from "@/lib/shared/match-lock";
import type { BracketMatch, TournamentPhase, TournamentPhaseStanding } from "@/lib/shared/types";

export type PoolRow = GroupStandingRow & {
  teamName: string;
  /** Abandon qui ne s'annule plus : un barrage de la poule porte une saisie. */
  frozenForfeit: boolean;
};

export type PoolView = {
  groupIndex: number;
  rows: PoolRow[];
  /** Un match au moins est joué : avant, aucune place ne veut rien dire. */
  started: boolean;
  /** Un match au moins reste à jouer : les places sont provisoires. */
  settled: boolean;
  matches: BracketMatch[];
  tiebreaks: BracketMatch[];
  /** Round → équipe au repos (poule impaire). */
  resting: Map<number, { teamId: number; teamName: string }>;
};

/** Équipe sans match à chaque round d'une poule impaire. */
function restingTeams(
  teams: readonly { teamId: number; teamName: string }[],
  matches: readonly BracketMatch[],
): PoolView["resting"] {
  const resting: PoolView["resting"] = new Map();
  if (teams.length % 2 === 0) return resting;
  for (const round of new Set(matches.map((match) => match.roundNumber))) {
    const playing = new Set(
      matches.filter((match) => match.roundNumber === round).flatMap((match) => [match.team1Id, match.team2Id]),
    );
    const free = teams.find((team) => !playing.has(team.teamId));
    if (free) resting.set(round, { teamId: free.teamId, teamName: free.teamName });
  }
  return resting;
}

/**
 * Les poules d'une phase, dans l'ordre. Vide tant que la phase n'est pas lancée
 * (aucun tirage).
 */
export function groupStageView(
  phase: Pick<TournamentPhase, "format" | "groupQualifiers" | "matchFormat" | "state">,
  standings: readonly TournamentPhaseStanding[],
  matches: readonly BracketMatch[],
  tournamentFormat: MatchFormat | null,
): PoolView[] {
  const drawn = standings.filter((row) => row.groupIndex !== null && row.groupIndex !== undefined);
  const names = new Map(drawn.map((row) => [row.teamId, row.teamName]));
  const teams = drawn.map(
    (row): GroupTeam => ({
      teamId: row.teamId,
      groupIndex: row.groupIndex ?? 0,
      seed: row.seed,
      forfeited: row.forfeited === true,
    }),
  );
  const tables = computeGroupStandings(
    teams,
    matches.map((match) => ({ ...match, decided: match.status === "COMPLETED" })),
    Math.max(1, phase.groupQualifiers ?? 1),
    phaseMatchFormat(phase, tournamentFormat),
    phase.state === "FINISHED",
  );
  return tables.map((table) => {
    const ids = new Set(table.rows.map((row) => row.teamId));
    const own = matches.filter((match) => match.team1Id !== null && ids.has(match.team1Id));
    const poolMatches = own.filter((match) => match.bracket !== GROUP_TIEBREAK_BRACKET);
    const tiebreaks = own.filter((match) => match.bracket === GROUP_TIEBREAK_BRACKET);
    const barrages = tiebreaks.map((match) => ({
      team1Id: match.team1Id,
      hasInput: hasScoreInput(fromBracketMatch(match)),
    }));
    const rows = table.rows.map((row) => ({
      ...row,
      teamName: names.get(row.teamId) ?? "",
      frozenForfeit: row.outcome === "FORFEIT" && !groupForfeitCancellable(row.teamId, teams, barrages),
    }));
    return {
      groupIndex: table.groupIndex,
      rows,
      started: poolMatches.some((match) => match.status === "COMPLETED"),
      settled: table.settled,
      matches: poolMatches,
      tiebreaks,
      resting: restingTeams(rows, poolMatches),
    };
  });
}

/**
 * Manche qui se joue : la première à porter un match non tranché, `null` une
 * fois tout joué. Les manches d'une poule existent toutes dès le lancement, la
 * dernière est la plus lointaine.
 */
export function currentPoolRound(matches: readonly Pick<BracketMatch, "roundNumber" | "status">[]): number | null {
  const open = matches.filter((match) => match.status !== "COMPLETED").map((match) => match.roundNumber);
  return open.length > 0 ? Math.min(...open) : null;
}

/** Points signés (« +3 », « −2 », « 0 ») : un total négatif est courant ici. */
export function signedPoints(points: number): string {
  if (points === 0) return "0";
  return points > 0 ? `+${points}` : `−${Math.abs(points)}`;
}
