/**
 * Poules d'un tournoi multi-phases (`docs/features/GROUP_STAGE.md`) : tirage en
 * serpentin, calendrier, classement rejoué depuis les matchs, barrages dus et
 * ordre des qualifiées.
 *
 * Rien n'est accumulé : le serveur (qui crée et supprime les barrages, puis clôt
 * la phase) et la fiche (qui affiche le classement) rejouent **la même**
 * fonction, {@link computeGroupStandings}, sur les mêmes matchs.
 *
 * Module pur : aucune dépendance base de données.
 */
import { forfeitMapCount, type MatchFormat } from "./match-format";
import { GROUP_TIEBREAK_BRACKET } from "./match-format-resolution";

export { GROUP_TIEBREAK_BRACKET } from "./match-format-resolution";

/** Bornes des réglages, partagées par le formulaire et le serveur. */
export const GROUP_COUNT_BOUNDS = { min: 2, max: 16 } as const;
export const GROUP_QUALIFIERS_BOUNDS = { min: 1, max: 15 } as const;

/**
 * Plafond technique d'une poule : 16 équipes font déjà 15 rounds et 120 matchs,
 * tous créés d'un coup. Une poule de 128 en demanderait 8 128.
 */
export const GROUP_SIZE_MAX = 16;

/** Cible totale d'une phase de poules : le produit des deux réglages, seule source. */
export function groupPhaseTarget(groupCount: number, groupQualifiers: number): number {
  return groupCount * groupQualifiers;
}

/**
 * Nombre **réel** de poules pour un effectif : celui demandé, ou moins si une
 * poule devait tomber sous deux équipes ou sous ses qualifiées. Il ne monte
 * jamais, la cible totale n'est donc jamais dépassée.
 */
export function resolveGroupCount(entrants: number, groupCount: number, groupQualifiers: number): number {
  const floor = Math.max(2, groupQualifiers);
  return Math.max(1, Math.min(groupCount, Math.floor(entrants / floor)));
}

/** Équipes de la plus grande poule, pour un effectif donné. */
export function largestGroupSize(entrants: number, groupCount: number, groupQualifiers: number): number {
  return Math.ceil(entrants / resolveGroupCount(entrants, groupCount, groupQualifiers));
}

/** Rounds d'une poule de `size` équipes : une de repos à chaque round si l'effectif est impair. */
export function groupRoundCount(size: number): number {
  if (size < 2) return 0;
  return size % 2 === 0 ? size - 1 : size;
}

/** Rounds de la phase entière, toutes poules confondues. */
export function groupPhaseRoundCount(entrants: number, groupCount: number, groupQualifiers: number): number {
  const groups = resolveGroupCount(entrants, groupCount, groupQualifiers);
  return Math.max(groupRoundCount(Math.ceil(entrants / groups)), groupRoundCount(Math.floor(entrants / groups)));
}

/** « A », « B »… : seize poules au plus tiennent dans l'alphabet. */
export function groupLetter(groupIndex: number): string {
  return String.fromCodePoint(65 + groupIndex);
}

/**
 * Serpentin sur l'ordre de départ : A B B A A B B A… Rend, pour chaque rang de
 * départ, l'index de sa poule. Les effectifs sont égaux à une équipe près.
 */
export function serpentineGroups(entrants: number, groups: number): number[] {
  return Array.from({ length: entrants }, (_, index) => {
    const row = Math.floor(index / groups);
    const column = index % groups;
    return row % 2 === 0 ? column : groups - 1 - column;
  });
}

/**
 * Calendrier « chacune contre chacune » par la méthode du cercle : une ligne par
 * round, aucune affiche deux fois. Effectif impair : l'équipe tirée face à la
 * place vide se repose, sans match.
 */
export function roundRobin(teamIds: readonly number[]): [number, number][][] {
  if (teamIds.length < 2) return [];
  const circle: (number | null)[] = [...teamIds];
  if (circle.length % 2 === 1) circle.push(null);
  const size = circle.length;
  const rounds: [number, number][][] = [];
  for (let round = 0; round < size - 1; round++) {
    const pairs: [number, number][] = [];
    for (let i = 0; i < size / 2; i++) {
      const home = circle[i];
      const away = circle[size - 1 - i];
      if (home !== null && away !== null) pairs.push([home, away]);
    }
    rounds.push(pairs);
    // La première place est fixe, les autres tournent d'un cran.
    circle.splice(1, 0, circle.pop() as number | null);
  }
  return rounds;
}

export type GroupFixture = { roundNumber: number; matchNumber: number; team1Id: number; team2Id: number };

/** Tous les matchs de toutes les poules, numérotés à la suite dans chaque round. */
export function groupFixtures(groups: readonly (readonly number[])[]): GroupFixture[] {
  const schedules = groups.map((teams) => roundRobin(teams));
  const rounds = Math.max(0, ...schedules.map((schedule) => schedule.length));
  const fixtures: GroupFixture[] = [];
  for (let round = 0; round < rounds; round++) {
    let matchNumber = 1;
    for (const schedule of schedules) {
      for (const [team1Id, team2Id] of schedule[round] ?? []) {
        fixtures.push({ roundNumber: round + 1, matchNumber, team1Id, team2Id });
        matchNumber += 1;
      }
    }
  }
  return fixtures;
}

/** Équipe d'une phase de poules, telle que tirée au lancement. */
export type GroupTeam = { teamId: number; groupIndex: number; seed: number; forfeited: boolean };

/** Ce que le classement lit d'un match de la phase. */
export type GroupMatch = {
  id: number;
  bracket: string;
  team1Id: number | null;
  team2Id: number | null;
  team1Score: number | null;
  team2Score: number | null;
  winnerTeamId: number | null;
  forfeitTeamId: number | null;
  doubleForfeit?: boolean;
  /** Tranché (`COMPLETED`), nul et double forfait compris. */
  decided: boolean;
};

/**
 * Situation d'une équipe : acquise (`QUALIFIED`, `ELIMINATED`, `FORFEIT`), en
 * barrage (`TIEBREAK`), ou provisoire tant que sa poule se joue (`IN`, `OUT`).
 */
export type GroupOutcome = "QUALIFIED" | "ELIMINATED" | "FORFEIT" | "TIEBREAK" | "IN" | "OUT";

export type GroupStandingRow = {
  teamId: number;
  groupIndex: number;
  seed: number;
  /** Place dans la poule, 1 en tête. */
  place: number;
  points: number;
  played: number;
  wins: number;
  draws: number;
  losses: number;
  mapsWon: number;
  mapsLost: number;
  outcome: GroupOutcome;
};

export type GroupPair = { roundNumber: number; team1Id: number; team2Id: number };

export type GroupTable = {
  groupIndex: number;
  rows: GroupStandingRow[];
  /** Tous les matchs de poule sont joués. */
  complete: boolean;
  /** Affiches de barrage dues, qu'elles existent déjà ou non. */
  tiebreaks: GroupPair[];
  /** Poule jouée, barrages dus tous tranchés : son classement est acquis. */
  settled: boolean;
};

type Tally = {
  points: number;
  played: number;
  wins: number;
  draws: number;
  losses: number;
  mapsWon: number;
  mapsLost: number;
};

const emptyTally = (): Tally => ({
  points: 0,
  played: 0,
  wins: 0,
  draws: 0,
  losses: 0,
  mapsWon: 0,
  mapsLost: 0,
});

type Side = { mapsWon: number; mapsLost: number; result: "win" | "draw" | "loss" };

/**
 * Les deux côtés d'un match tranché. Un forfait vaut le score plein du format,
 * quoi que portent les colonnes ; un double forfait est perdu au score plein par
 * **chacune** — personne ne gagne de map.
 */
function matchSides(match: GroupMatch, format: MatchFormat | null): [Side, Side] {
  const full = forfeitMapCount(format);
  const lost: Side = { mapsWon: 0, mapsLost: full, result: "loss" };
  const won: Side = { mapsWon: full, mapsLost: 0, result: "win" };
  if (match.doubleForfeit) return [lost, lost];
  if (match.forfeitTeamId !== null) return match.forfeitTeamId === match.team1Id ? [lost, won] : [won, lost];

  const score1 = match.team1Score ?? 0;
  const score2 = match.team2Score ?? 0;
  const result = (teamId: number | null): Side["result"] => {
    if (match.winnerTeamId === null) return "draw";
    return match.winnerTeamId === teamId ? "win" : "loss";
  };
  return [
    { mapsWon: score1, mapsLost: score2, result: result(match.team1Id) },
    { mapsWon: score2, mapsLost: score1, result: result(match.team2Id) },
  ];
}

function addSide(tally: Tally, side: Side): void {
  tally.played += 1;
  tally.mapsWon += side.mapsWon;
  tally.mapsLost += side.mapsLost;
  tally.points += side.mapsWon - side.mapsLost;
  if (side.result === "win") tally.wins += 1;
  else if (side.result === "draw") tally.draws += 1;
  else tally.losses += 1;
}

/** Bilan de chaque équipe de `teamIds` sur les seuls matchs qui les opposent entre elles. */
function tallyAmong(
  teamIds: ReadonlySet<number>,
  matches: readonly GroupMatch[],
  format: MatchFormat | null,
): Map<number, Tally> {
  const tallies = new Map([...teamIds].map((teamId) => [teamId, emptyTally()]));
  for (const match of matches) {
    if (!match.decided || match.team1Id === null || match.team2Id === null) continue;
    const tally1 = tallies.get(match.team1Id);
    const tally2 = tallies.get(match.team2Id);
    if (!tally1 || !tally2) continue;
    const [side1, side2] = matchSides(match, format);
    addSide(tally1, side1);
    addSide(tally2, side2);
  }
  return tallies;
}

/** Découpe une liste **déjà triée** en paquets de même valeur. */
function clustersBy<T>(sorted: readonly T[], value: (item: T) => number): T[][] {
  const clusters: T[][] = [];
  for (const item of sorted) {
    const last = clusters.at(-1);
    if (last && value(last[0]) === value(item)) last.push(item);
    else clusters.push([item]);
  }
  return clusters;
}

function pairKey(teamA: number, teamB: number): string {
  return teamA < teamB ? `${teamA}:${teamB}` : `${teamB}:${teamA}`;
}

type Entry = { team: GroupTeam; tally: Tally };

/**
 * Dernier recours (règle 9) : points de maps des matchs de poule entre les
 * équipes encore à égalité, maps gagnées, ordre de départ.
 */
function orderByLastResort(
  tied: readonly Entry[],
  poolMatches: readonly GroupMatch[],
  format: MatchFormat | null,
): Entry[] {
  if (tied.length < 2) return [...tied];
  const direct = tallyAmong(new Set(tied.map((entry) => entry.team.teamId)), poolMatches, format);
  const points = (entry: Entry) => direct.get(entry.team.teamId)?.points ?? 0;
  return [...tied].sort(
    (a, b) => points(b) - points(a) || b.tally.mapsWon - a.tally.mapsWon || a.team.seed - b.team.seed,
  );
}

/** Classe une égalité de points : barrages d'abord s'il en est dû, puis dernier recours. */
function orderTied(
  tied: readonly Entry[],
  due: boolean,
  poolMatches: readonly GroupMatch[],
  tiebreakMatches: readonly GroupMatch[],
  format: MatchFormat | null,
): Entry[] {
  if (!due) return orderByLastResort(tied, poolMatches, format);
  const barrage = tallyAmong(
    new Set(tied.map((entry) => entry.team.teamId)),
    tiebreakMatches,
    // Forfait de barrage : le score plein d'un FT1.
    { type: "FT", value: 1 },
  );
  const points = (entry: Entry) => barrage.get(entry.team.teamId)?.points ?? 0;
  const sorted = [...tied].sort((a, b) => points(b) - points(a));
  return clustersBy(sorted, points).flatMap((cluster) => orderByLastResort(cluster, poolMatches, format));
}

function computeTable(
  groupIndex: number,
  teams: readonly GroupTeam[],
  matches: readonly GroupMatch[],
  qualifiers: number,
  format: MatchFormat | null,
): GroupTable {
  const ids = new Set(teams.map((team) => team.teamId));
  const own = matches.filter(
    (match) => match.team1Id !== null && match.team2Id !== null && ids.has(match.team1Id) && ids.has(match.team2Id),
  );
  const poolMatches = own.filter((match) => match.bracket !== GROUP_TIEBREAK_BRACKET);
  const tiebreakMatches = own.filter((match) => match.bracket === GROUP_TIEBREAK_BRACKET);
  const complete = poolMatches.every((match) => match.decided);

  const tallies = tallyAmong(ids, poolMatches, format);
  const entries = teams.map((team): Entry => ({ team, tally: tallies.get(team.teamId) ?? emptyTally() }));
  const byPoints = (a: Entry, b: Entry) => b.tally.points - a.tally.points;
  const active = entries.filter((entry) => !entry.team.forfeited).sort(byPoints);
  const gone = entries
    .filter((entry) => entry.team.forfeited)
    .sort((a, b) => byPoints(a, b) || b.tally.mapsWon - a.tally.mapsWon || a.team.seed - b.team.seed);

  const decidedPairs = new Set(
    tiebreakMatches
      .filter((match) => match.decided)
      .map((match) => pairKey(match.team1Id as number, match.team2Id as number)),
  );
  const tiebreaks: GroupPair[] = [];
  const open = new Set<number>();
  const ordered: Entry[] = [];
  for (const cluster of clustersBy(active, (entry) => entry.tally.points)) {
    // Le groupe touche-t-il une place qualificative ? Sa meilleure place suffit
    // à le dire : 1ʳᵉ et 2ᵉ comptent aussi, elles décident du croisement.
    const due = complete && cluster.length > 1 && ordered.length + 1 <= qualifiers;
    if (due) {
      const bySeed = [...cluster].sort((a, b) => a.team.seed - b.team.seed).map((entry) => entry.team.teamId);
      const pairs = roundRobin(bySeed).flatMap((round, index) =>
        round.map(([team1Id, team2Id]): GroupPair => ({ roundNumber: index + 1, team1Id, team2Id })),
      );
      tiebreaks.push(...pairs);
      if (pairs.some((pair) => !decidedPairs.has(pairKey(pair.team1Id, pair.team2Id)))) {
        for (const teamId of bySeed) open.add(teamId);
      }
    }
    ordered.push(...orderTied(cluster, due, poolMatches, tiebreakMatches, format));
  }

  const outcome = (entry: Entry, place: number): GroupOutcome => {
    if (entry.team.forfeited) return "FORFEIT";
    if (open.has(entry.team.teamId)) return "TIEBREAK";
    const inside = place <= qualifiers;
    if (complete) return inside ? "QUALIFIED" : "ELIMINATED";
    return inside ? "IN" : "OUT";
  };
  const rows = [...ordered, ...gone].map((entry, index): GroupStandingRow => ({
    teamId: entry.team.teamId,
    groupIndex,
    seed: entry.team.seed,
    place: index + 1,
    ...entry.tally,
    outcome: outcome(entry, index + 1),
  }));

  return { groupIndex, rows, complete, tiebreaks, settled: complete && open.size === 0 };
}

/**
 * Classement de chaque poule, rejoué depuis les matchs de la phase.
 *
 * @param format format de match **de la phase** (score plein d'un forfait).
 */
export function computeGroupStandings(
  teams: readonly GroupTeam[],
  matches: readonly GroupMatch[],
  qualifiers: number,
  format: MatchFormat | null,
): GroupTable[] {
  const byGroup = new Map<number, GroupTeam[]>();
  for (const team of teams) {
    const list = byGroup.get(team.groupIndex);
    if (list) list.push(team);
    else byGroup.set(team.groupIndex, [team]);
  }
  return [...byGroup.entries()]
    .sort(([a], [b]) => a - b)
    .map(([groupIndex, members]) => computeTable(groupIndex, members, matches, qualifiers, format));
}

/** Ce que la base doit changer pour que les barrages existants soient ceux dus. */
export type GroupTiebreakPlan = {
  create: GroupPair[];
  /** Barrages qui ne sont plus dus, candidats à la suppression. */
  removeIds: number[];
};

/**
 * Écart entre barrages dus et barrages existants. Une affiche due et déjà créée
 * est gardée telle quelle ; un barrage **tranché** qui n'est plus dû l'est aussi
 * (le classement l'ignore) : un résultat joué ne s'efface pas.
 */
export function planGroupTiebreaks(
  tables: readonly GroupTable[],
  matches: readonly GroupMatch[],
): GroupTiebreakPlan {
  const due = new Map(
    tables.flatMap((table) => table.tiebreaks.map((pair) => [pairKey(pair.team1Id, pair.team2Id), pair] as const)),
  );
  const removeIds: number[] = [];
  for (const match of matches) {
    if (match.bracket !== GROUP_TIEBREAK_BRACKET || match.team1Id === null || match.team2Id === null) continue;
    const wasDue = due.delete(pairKey(match.team1Id, match.team2Id));
    if (!wasDue && !match.decided) removeIds.push(match.id);
  }
  return { create: [...due.values()], removeIds };
}

export type RankedGroupTeam = { teamId: number; rank: number; qualified: boolean };

/**
 * Classement de la **phase** : les qualifiées par place puis par poule (1A, 1B,
 * 2A, 2B…, l'ordre de départ de la phase suivante), puis les autres par place
 * dans leur poule et par points. Une équipe qui a abandonné n'est jamais
 * qualifiée, et sa place ne revient à personne.
 */
export function rankGroupPhase(tables: readonly GroupTable[], qualifiers: number): RankedGroupTeam[] {
  const rows = tables.flatMap((table) => table.rows);
  const isQualified = (row: GroupStandingRow) => row.outcome !== "FORFEIT" && row.place <= qualifiers;
  const through = rows
    .filter(isQualified)
    .sort((a, b) => a.place - b.place || a.groupIndex - b.groupIndex);
  const out = rows
    .filter((row) => !isQualified(row))
    .sort(
      (a, b) => a.place - b.place || b.points - a.points || b.mapsWon - a.mapsWon || a.seed - b.seed,
    );
  return [
    ...through.map((row, index) => ({ teamId: row.teamId, rank: index + 1, qualified: true })),
    ...out.map((row, index) => ({ teamId: row.teamId, rank: through.length + index + 1, qualified: false })),
  ];
}

/**
 * Rencontre que l'**abandon** d'une équipe a close (ou reclora) : le retour en
 * arrière ne la compte pas comme jouée et ne la rouvre pas. Un forfait isolé
 * prononcé par l'arbitrage contre une équipe toujours en lice n'en est pas un.
 */
export function isAbandonForfeit(
  match: Pick<GroupMatch, "team1Id" | "team2Id" | "forfeitTeamId" | "doubleForfeit" | "decided">,
  hasAbandoned: (teamId: number) => boolean,
): boolean {
  if (!match.decided) return false;
  if (match.forfeitTeamId !== null) return hasAbandoned(match.forfeitTeamId);
  if (!match.doubleForfeit || match.team1Id === null || match.team2Id === null) return false;
  return hasAbandoned(match.team1Id) && hasAbandoned(match.team2Id);
}

/**
 * L'abandon de cette équipe s'annule-t-il encore ? Plus dès qu'un barrage de sa
 * poule porte une saisie : il se joue sur un classement où elle n'est plus.
 */
export function groupForfeitCancellable(
  teamId: number,
  teams: readonly GroupTeam[],
  tiebreaks: readonly { team1Id: number | null; hasInput: boolean }[],
): boolean {
  const own = teams.find((team) => team.teamId === teamId);
  if (!own?.forfeited) return false;
  const pool = new Set(teams.filter((team) => team.groupIndex === own.groupIndex).map((team) => team.teamId));
  return !tiebreaks.some((match) => match.hasInput && match.team1Id !== null && pool.has(match.team1Id));
}
