import { describe, expect, it } from "@jest/globals";
import { TOURNAMENTS } from "@/lib/server/seed/cases";
import { scriptedScore, SHORT_STRIKE_EXPECTED, SHORT_STRIKE_POOL_FORMAT } from "@/lib/server/seed/group-stage-script";
import {
  computeGroupStandings,
  GROUP_TIEBREAK_BRACKET,
  groupFixtures,
  rankGroupPhase,
  serpentineGroups,
  type GroupMatch,
} from "@/lib/shared/group-stage";
import { naturalMaxMaps } from "@/lib/shared/match-format";
import { normalizePhaseConfigs, phasePlanError } from "@/lib/shared/tournament-phases";

/** Scénario des poules du jeu de test (`docs/seed/SEED_RULES.md`). */

function result(id: number, bracket: string, team1Id: number, team2Id: number): GroupMatch {
  const [team1Score, team2Score] = scriptedScore(bracket === "UPPER" ? "POOL" : "TIEBREAK", team1Id, team2Id);
  let winnerTeamId: number | null = null;
  if (team1Score !== team2Score) winnerTeamId = team1Score > team2Score ? team1Id : team2Id;
  return { id, bracket, team1Id, team2Id, team1Score, team2Score, winnerTeamId, forfeitTeamId: null, doubleForfeit: false, decided: true };
}

describe("seed — scénario des poules", () => {
  const seeds = [1, 2, 3, 4, 5, 6, 7, 8];
  const drawn = serpentineGroups(8, 2);
  const pools = [0, 1].map((group) => seeds.filter((_, index) => drawn[index] === group));

  it("tire les poules attendues", () => {
    expect(pools).toEqual(SHORT_STRIKE_EXPECTED.pools);
  });

  it("chaque affiche a un score jouable au format des poules", () => {
    for (const fixture of groupFixtures(pools)) {
      const scores = scriptedScore("POOL", fixture.team1Id, fixture.team2Id);
      expect(Math.max(...scores)).toBeLessThanOrEqual(3);
      expect(scores[0] + scores[1]).toBeLessThanOrEqual(SHORT_STRIKE_POOL_FORMAT.maxMaps ?? naturalMaxMaps(SHORT_STRIKE_POOL_FORMAT));
    }
    expect(() => scriptedScore("POOL", 1, 2)).toThrow("imprévue");
  });

  it("mène au classement attendu, barrage compris", () => {
    const teams = seeds.map((teamId, index) => ({ teamId, seed: teamId, groupIndex: drawn[index], forfeited: false }));
    const matches = groupFixtures(pools).map((fixture, index) => result(index + 1, "UPPER", fixture.team1Id, fixture.team2Id));
    matches.push(result(99, GROUP_TIEBREAK_BRACKET, 1, 4));
    const ranked = rankGroupPhase(computeGroupStandings(teams, matches, 2, SHORT_STRIKE_POOL_FORMAT), 2);
    expect(ranked.map((row) => row.teamId)).toEqual(SHORT_STRIKE_EXPECTED.phaseRanking);
  });

  it("couvre chaque état, un effectif impair et un abandon, avec des plans valides", () => {
    const cases = TOURNAMENTS.filter((def) => def.phases?.some((phase) => phase.format === "GROUPS"));
    expect(new Set(cases.map((def) => def.groupScript?.stop))).toEqual(
      new Set(["POOLS", "TIEBREAK", "BRACKET", "FINISHED", undefined]),
    );
    expect(cases.some((def) => def.teamCount % 2 === 1 && def.groupScript?.forfeitSeed !== undefined)).toBe(true);
    for (const def of cases) {
      const plan = normalizePhaseConfigs(def.phases ?? []);
      const context = { maxTeams: def.maxTeams, launchPhase: def.launchPhase === true, refereeScheduling: def.refereeScheduling === true };
      expect(phasePlanError(plan, context)).toBeNull();
    }
  });
});
