import { beforeEach, describe, expect, it } from "@jest/globals";
import {
  computeGroupStandings,
  groupForfeitCancellable,
  GROUP_TIEBREAK_BRACKET,
  groupFixtures,
  groupLetter,
  groupPhaseRoundCount,
  groupRoundCount,
  largestGroupSize,
  planGroupTiebreaks,
  rankGroupPhase,
  resolveGroupCount,
  roundRobin,
  serpentineGroups,
  type GroupMatch,
  type GroupTable,
  type GroupTeam,
} from "@/lib/shared/group-stage";
import type { MatchFormat } from "@/lib/shared/match-format";
import { isAbandonForfeit } from "@/lib/shared/tournament-rollback";

const FT3: MatchFormat = { type: "FT", value: 3, maxMaps: 4, drawsAllowed: true };

let nextId = 1;
beforeEach(() => {
  nextId = 1;
});

const team = (teamId: number, groupIndex = 0, forfeited = false): GroupTeam => ({
  teamId,
  groupIndex,
  seed: teamId,
  forfeited,
});

function played(team1Id: number, team2Id: number, team1Score: number, team2Score: number, bracket = "UPPER"): GroupMatch {
  let winnerTeamId: number | null = null;
  if (team1Score !== team2Score) winnerTeamId = team1Score > team2Score ? team1Id : team2Id;
  return {
    id: nextId++,
    bracket,
    team1Id,
    team2Id,
    team1Score,
    team2Score,
    winnerTeamId,
    forfeitTeamId: null,
    doubleForfeit: false,
    decided: true,
  };
}

const open = (team1Id: number, team2Id: number, bracket = "UPPER"): GroupMatch => ({
  ...played(team1Id, team2Id, 0, 0, bracket),
  team1Score: null,
  team2Score: null,
  decided: false,
});

const barrage = (winner: number, loser: number): GroupMatch => played(winner, loser, 1, 0, GROUP_TIEBREAK_BRACKET);

const forfeit = (loser: number, winner: number): GroupMatch => ({
  ...played(loser, winner, 0, 3),
  winnerTeamId: winner,
  forfeitTeamId: loser,
});

function single(teams: GroupTeam[], matches: GroupMatch[], qualifiers = 2, format: MatchFormat | null = FT3): GroupTable {
  return computeGroupStandings(teams, matches, qualifiers, format)[0];
}

const order = (table: GroupTable) => table.rows.map((row) => row.teamId);
const outcomes = (table: GroupTable) => Object.fromEntries(table.rows.map((row) => [row.teamId, row.outcome]));
const points = (table: GroupTable) => Object.fromEntries(table.rows.map((row) => [row.teamId, row.points]));
const four = [team(1), team(2), team(3), team(4)];

describe("resolveGroupCount", () => {
  it.each([
    [8, 2, 2, 2],
    [5, 4, 1, 2],
    [3, 2, 1, 1],
    [9, 2, 4, 2],
    [64, 16, 1, 16],
  ])("%i équipes, %i poules demandées, %i qualifiées → %i poules", (entrants, count, qualifiers, expected) => {
    expect(resolveGroupCount(entrants, count, qualifiers)).toBe(expected);
  });

  it("ne descend jamais sous deux équipes ni sous les qualifiées, sans dépasser la cible", () => {
    for (let count = 2; count <= 16; count++) {
      for (let qualifiers = 1; qualifiers <= 6; qualifiers++) {
        for (let entrants = count * qualifiers + 1; entrants <= count * qualifiers + 40; entrants++) {
          const real = resolveGroupCount(entrants, count, qualifiers);
          expect(Math.floor(entrants / real)).toBeGreaterThanOrEqual(Math.max(2, qualifiers));
          expect(real * qualifiers).toBeLessThanOrEqual(count * qualifiers);
        }
      }
    }
  });
});

describe("serpentin et calendrier", () => {
  it("répartit A B B A A B B A", () => {
    expect(serpentineGroups(8, 2)).toEqual([0, 1, 1, 0, 0, 1, 1, 0]);
    expect(serpentineGroups(7, 3)).toEqual([0, 1, 2, 2, 1, 0, 0]);
  });

  it("donne des effectifs égaux à une équipe près", () => {
    for (let entrants = 4; entrants <= 40; entrants++) {
      for (let groups = 1; groups <= Math.floor(entrants / 2); groups++) {
        const sizes = new Array(groups).fill(0);
        for (const index of serpentineGroups(entrants, groups)) sizes[index] += 1;
        expect(Math.max(...sizes) - Math.min(...sizes)).toBeLessThanOrEqual(1);
      }
    }
  });

  it.each([2, 3, 4, 5, 6, 7, 16])("poule de %i : chaque affiche une fois, une rencontre au plus par round", (size) => {
    const ids = Array.from({ length: size }, (_, index) => index + 1);
    const rounds = roundRobin(ids);
    expect(rounds).toHaveLength(groupRoundCount(size));
    const seen = new Set<string>();
    for (const round of rounds) {
      const busy = round.flat();
      expect(new Set(busy).size).toBe(busy.length);
      // Impair : exactement une équipe au repos.
      expect(size - busy.length).toBe(size % 2);
      for (const pair of round) seen.add([...pair].sort((a, b) => a - b).join("-"));
    }
    expect(seen.size).toBe((size * (size - 1)) / 2);
    expect(rounds.flat()).toHaveLength(seen.size);
  });

  it("ne programme rien pour une équipe seule", () => {
    expect(roundRobin([1])).toEqual([]);
    expect(groupRoundCount(1)).toBe(0);
  });

  it("numérote les matchs à la suite, toutes poules confondues", () => {
    const fixtures = groupFixtures([[1, 4, 5, 8], [2, 3, 6]]);
    expect(fixtures).toHaveLength(9);
    for (const round of [1, 2, 3]) {
      expect(fixtures.filter((f) => f.roundNumber === round).map((f) => f.matchNumber)).toEqual([1, 2, 3]);
    }
  });

  it("compte les rounds de la plus longue poule", () => {
    expect(groupPhaseRoundCount(8, 2, 2)).toBe(3);
    // 5 et 6 équipes : cinq rounds chacune ; 5 et 4 : cinq, celle de quatre finit avant.
    expect(groupPhaseRoundCount(11, 2, 2)).toBe(5);
    expect(groupPhaseRoundCount(9, 2, 2)).toBe(5);
    expect(largestGroupSize(9, 2, 2)).toBe(5);
    expect(groupLetter(0) + groupLetter(15)).toBe("AP");
  });
});

describe("points de poule", () => {
  it("+1 par map gagnée, −1 par map perdue ; un nul ne déplace que ses maps", () => {
    const table = single(four, [played(1, 2, 3, 1), played(3, 4, 2, 2), open(1, 3)]);
    expect(points(table)).toEqual({ 1: 2, 2: -2, 3: 0, 4: 0 });
    expect(table.rows.find((row) => row.teamId === 3)).toMatchObject({ draws: 1, played: 1, mapsWon: 2, mapsLost: 2 });
    expect(table.complete).toBe(false);
  });

  it("un 2-1 clos sans atteindre l'objectif garde son vainqueur", () => {
    expect(single(four, [played(1, 2, 2, 1)]).rows[0]).toMatchObject({ teamId: 1, points: 1, wins: 1 });
  });

  it("forfait au score plein du format, même sans score en colonnes", () => {
    const table = single(four, [{ ...forfeit(1, 2), team1Score: null, team2Score: null }]);
    expect(points(table)).toMatchObject({ 1: -3, 2: 3 });
  });

  it("double forfait : chacune perd le score plein, personne ne gagne de map", () => {
    const match = { ...open(1, 2), doubleForfeit: true, decided: true };
    const table = single(four, [match]);
    for (const teamId of [1, 2]) {
      expect(table.rows.find((row) => row.teamId === teamId)).toMatchObject({ points: -3, losses: 1, mapsWon: 0, mapsLost: 3 });
    }
  });

  it("score libre : un forfait vaut 1-0", () => {
    expect(points(single(four, [forfeit(1, 2)], 2, null))).toMatchObject({ 1: -1, 2: 1 });
  });

  it("situation provisoire tant que la poule se joue", () => {
    const table = single(four, [played(1, 2, 3, 0), open(3, 4)]);
    expect(outcomes(table)).toEqual({ 1: "IN", 3: "IN", 4: "OUT", 2: "OUT" });
    expect(table.tiebreaks).toEqual([]);
  });
});

/** Poule de 4 dont les points finaux se lisent dans les scores donnés. */
function fullPool(scores: Record<string, [number, number]>): GroupMatch[] {
  return Object.entries(scores).map(([pair, [a, b]]) => {
    const [x, y] = pair.split("-").map(Number);
    return played(x, y, a, b);
  });
}

// 1 et 2 à +4, 3 à −1, 4 à −7.
const tieForFirst = () =>
  fullPool({ "1-2": [2, 2], "1-3": [2, 1], "1-4": [3, 0], "2-3": [2, 1], "2-4": [3, 0], "3-4": [2, 1] });
// 1 à +9, 2 et 3 à −1, 4 à −7 : égalité à cheval sur la ligne (deux qualifiées).
const tieAcrossLine = () =>
  fullPool({ "1-2": [3, 0], "1-3": [3, 0], "1-4": [3, 0], "2-3": [2, 2], "2-4": [2, 0], "3-4": [2, 0] });

describe("barrages", () => {
  it("1ʳᵉ et 2ᵉ à égalité : un FT1, il décide du croisement", () => {
    const matches = tieForFirst();
    const table = single(four, matches);
    expect(table.tiebreaks).toEqual([{ roundNumber: 1, team1Id: 1, team2Id: 2 }]);
    expect(outcomes(table)).toEqual({ 1: "TIEBREAK", 2: "TIEBREAK", 3: "ELIMINATED", 4: "ELIMINATED" });
    expect(table.settled).toBe(false);

    const done = single(four, [...matches, barrage(2, 1)]);
    expect(order(done)).toEqual([2, 1, 3, 4]);
    expect(done.settled).toBe(true);
    // Le barrage ne change pas les points de poule.
    expect(points(done)).toEqual(points(table));
    expect(done.rows[0]).toMatchObject({ played: 3, outcome: "QUALIFIED" });
  });

  it("égalité à cheval sur la ligne : barrage", () => {
    const table = single(four, tieAcrossLine());
    expect(table.tiebreaks).toEqual([{ roundNumber: 1, team1Id: 2, team2Id: 3 }]);
    expect(outcomes(table)).toMatchObject({ 1: "QUALIFIED", 2: "TIEBREAK", 3: "TIEBREAK", 4: "ELIMINATED" });
  });

  it("égalité entièrement sous la ligne : aucun barrage", () => {
    const table = single(four, tieAcrossLine(), 1);
    expect(table.tiebreaks).toEqual([]);
    expect(table.settled).toBe(true);
  });

  it("égalité à trois : chacune contre chacune, l'ordre suit les victoires", () => {
    // 1, 2, 3 à +3 ; 4 à −9.
    const matches = fullPool({ "1-2": [2, 2], "1-3": [2, 2], "2-3": [2, 2], "1-4": [3, 0], "2-4": [3, 0], "3-4": [3, 0] });
    const table = single(four, matches);
    expect(table.tiebreaks).toHaveLength(3);
    expect(new Set(table.tiebreaks.map((pair) => pair.roundNumber)).size).toBe(3);
    const partial = single(four, [...matches, barrage(3, 1), barrage(3, 2)]);
    expect(partial.settled).toBe(false);
    expect(order(single(four, [...matches, barrage(3, 1), barrage(3, 2), barrage(2, 1)]))).toEqual([3, 2, 1, 4]);
  });

  it("égalité à quatre : six barrages, deux par round", () => {
    const matches = fullPool({ "1-2": [2, 2], "1-3": [2, 2], "2-3": [2, 2], "1-4": [2, 2], "2-4": [2, 2], "3-4": [2, 2] });
    const { tiebreaks } = single(four, matches);
    expect(tiebreaks).toHaveLength(6);
    expect(tiebreaks.filter((pair) => pair.roundNumber === 1)).toHaveLength(2);
  });

  it("cycle persistant : confrontation directe, maps gagnées, puis ordre de départ — jamais de seconde série", () => {
    // 1, 2, 3 à +2 : 1 bat 2 (3-0), 2 bat 3 (3-0), 3 bat 1 (3-0) → direct nul partout.
    const even = fullPool({ "1-2": [3, 0], "2-3": [3, 0], "3-1": [3, 0], "1-4": [2, 0], "2-4": [2, 0], "3-4": [2, 0] });
    const cycle = [barrage(1, 2), barrage(2, 3), barrage(3, 1)];
    const table = single(four, [...even, ...cycle]);
    expect(table.settled).toBe(true);
    expect(order(table)).toEqual([1, 2, 3, 4]);

    // Mêmes points (+2), confrontations directes inégales : 3 (+2), 1 (0), 2 (−2).
    const uneven = fullPool({ "1-2": [2, 0], "2-3": [1, 1], "3-1": [2, 0], "1-4": [2, 0], "2-4": [4, 0], "3-4": [1, 1] });
    expect(points(single(four, uneven))).toMatchObject({ 1: 2, 2: 2, 3: 2 });
    expect(order(single(four, [...uneven, ...cycle]))).toEqual([3, 1, 2, 4]);
  });

  it("maps gagnées avant l'ordre de départ, sans barrage dû", () => {
    // 3 et 4 à égalité sous la ligne, nul entre elles ; 4 a gagné plus de maps.
    const matches = fullPool({ "1-2": [3, 0], "1-3": [3, 0], "1-4": [3, 1], "2-3": [3, 0], "2-4": [3, 1], "3-4": [2, 2] });
    // 3 : −6 ; 4 : −4 → pas d'égalité. On l'égalise par un 3-0 contre 4.
    const tied = matches.map((match) => (match.team1Id === 1 && match.team2Id === 4 ? played(1, 4, 3, 0) : match));
    const even = tied.map((match) => (match.team1Id === 2 && match.team2Id === 4 ? played(2, 4, 4, 1) : match));
    const table = single(four, even);
    expect(points(table)).toMatchObject({ 3: -6, 4: -6 });
    expect(order(table).slice(2)).toEqual([4, 3]);
  });

  it("double forfait d'un barrage : tranché, départagé au dernier recours", () => {
    const matches = tieForFirst();
    const both: GroupMatch = { ...open(1, 2, GROUP_TIEBREAK_BRACKET), doubleForfeit: true, decided: true };
    const table = single(four, [...matches, both]);
    expect(table.settled).toBe(true);
    expect(order(table)).toEqual([1, 2, 3, 4]);
  });

  it("une correction déplace l'égalité : barrage à créer, barrage à supprimer", () => {
    const pending = open(1, 2, GROUP_TIEBREAK_BRACKET);
    const matches = [...tieAcrossLine(), pending];
    const plan = planGroupTiebreaks([single(four, matches)], matches);
    expect(plan).toEqual({ create: [{ roundNumber: 1, team1Id: 2, team2Id: 3 }], removeIds: [pending.id] });
  });

  it("garde un barrage dû et un barrage déjà tranché", () => {
    const due = open(2, 1, GROUP_TIEBREAK_BRACKET);
    const decided = barrage(3, 4);
    const matches = [...tieForFirst(), due, decided];
    expect(planGroupTiebreaks([single(four, matches)], matches)).toEqual({ create: [], removeIds: [] });
  });
});

describe("abandon", () => {
  const withGone = [team(1, 0, true), team(2), team(3), team(4)];

  it("dernière de sa poule malgré ses points, jamais qualifiée", () => {
    const table = single(withGone, tieAcrossLine());
    expect(order(table)[3]).toBe(1);
    expect(outcomes(table)[1]).toBe("FORFEIT");
  });

  it("ne joue aucun barrage : l'égalité se réduit aux équipes en lice", () => {
    const table = single(withGone, tieForFirst());
    expect(table.tiebreaks).toEqual([]);
    expect(order(table)).toEqual([2, 3, 4, 1]);
  });

  it("pendant un barrage à trois, le sien non joué part, les autres restent", () => {
    const base = fullPool({ "1-2": [2, 2], "1-3": [2, 2], "2-3": [2, 2], "1-4": [3, 0], "2-4": [3, 0], "3-4": [3, 0] });
    const mine = open(1, 2, GROUP_TIEBREAK_BRACKET);
    const lost = barrage(3, 1);
    const other = open(2, 3, GROUP_TIEBREAK_BRACKET);
    const matches = [...base, mine, lost, other];
    const table = single(withGone, matches);
    expect(table.tiebreaks).toEqual([{ roundNumber: 1, team1Id: 2, team2Id: 3 }]);
    expect(planGroupTiebreaks([table], matches)).toEqual({ create: [], removeIds: [mine.id] });
    // La victoire de 3 sur l'équipe partie ne la départage pas de 2.
    expect(outcomes(table)).toMatchObject({ 2: "TIEBREAK", 3: "TIEBREAK" });
  });

  it("toute la poule a abandonné : aucune qualifiée, poule close", () => {
    const all = [1, 2, 3, 4].map((id) => team(id, 0, true));
    const table = single(all, tieForFirst());
    expect(table.settled).toBe(true);
    expect(rankGroupPhase([table], 2).some((row) => row.qualified)).toBe(false);
  });
});

describe("rankGroupPhase", () => {
  it("1A, 1B, 2A, 2B, puis les autres par place et par points", () => {
    const teams = [1, 4, 5, 8].map((id) => team(id, 0)).concat([2, 3, 6, 7].map((id) => team(id, 1)));
    const matches = [
      ...fullPool({ "1-4": [3, 0], "1-5": [3, 0], "1-8": [3, 0], "4-5": [3, 0], "4-8": [3, 0], "5-8": [3, 1] }),
      ...fullPool({ "2-3": [3, 0], "2-6": [3, 0], "2-7": [3, 0], "3-6": [3, 0], "3-7": [3, 0], "6-7": [3, 0] }),
    ];
    const ranked = rankGroupPhase(computeGroupStandings(teams, matches, 2, FT3), 2);
    // 3ᵉˢ : 5 (−4) après 6 (−3) ; 4ᵉˢ : 8 (−8) devant 7 (−9).
    expect(ranked.map((row) => row.teamId)).toEqual([1, 2, 4, 3, 6, 5, 8, 7]);
    expect(ranked.map((row) => row.rank)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    expect(ranked.filter((row) => row.qualified)).toHaveLength(4);
  });

  it("une place laissée par un abandon ne revient à personne", () => {
    const teams = [team(1), team(2, 0, true), team(3, 0, true)];
    const matches = fullPool({ "1-2": [3, 0], "1-3": [3, 0], "2-3": [3, 0] });
    const ranked = rankGroupPhase(computeGroupStandings(teams, matches, 2, FT3), 2);
    expect(ranked.filter((row) => row.qualified).map((row) => row.teamId)).toEqual([1]);
  });
});

describe("abandon — retour en arrière et annulation", () => {
  const gone = (id: number) => id === 1;
  const lost = { team1Id: 1, team2Id: 2, forfeitTeamId: 1, doubleForfeit: false, decided: true };

  it.each([
    ["forfait de l'équipe partie", lost, true],
    ["forfait prononcé contre une équipe en lice", { ...lost, forfeitTeamId: 2 }, false],
    ["double forfait avec une équipe en lice", { ...lost, forfeitTeamId: null, doubleForfeit: true }, false],
    ["match joué", { ...lost, forfeitTeamId: null }, false],
    ["match pas encore clos", { ...lost, decided: false }, false],
  ])("%s", (_label, match, expected) => {
    expect(isAbandonForfeit(match, gone)).toBe(expected);
  });

  it("double forfait de deux équipes parties : dû à l'abandon", () => {
    expect(isAbandonForfeit({ ...lost, forfeitTeamId: null, doubleForfeit: true }, () => true)).toBe(true);
  });

  it("l'annulation se ferme sur un barrage saisi de la même poule seulement", () => {
    const teams = [team(1, 0, true), team(2), team(3, 1), team(4, 1)];
    expect(groupForfeitCancellable(1, teams, [{ team1Id: 3, hasInput: true }])).toBe(true);
    expect(groupForfeitCancellable(1, teams, [{ team1Id: 2, hasInput: false }])).toBe(true);
    expect(groupForfeitCancellable(1, teams, [{ team1Id: 2, hasInput: true }])).toBe(false);
    expect(groupForfeitCancellable(2, teams, [])).toBe(false);
  });
});
