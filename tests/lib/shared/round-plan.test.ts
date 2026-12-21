import { describe, expect, it } from "@jest/globals";
import { PLAYOFF_ROUND_OFFSET } from "@/lib/shared/bg-survie/rounds";
import { ROUND_MAP_SLOTS_MAX, type RoundKey } from "@/lib/shared/round-maps";
import {
  indexBuiltRounds,
  plannedRoundKeys,
  roundMaxMaps,
  roundWithinBuiltBracket,
  withoutUnbuiltRounds,
  type RoundPlanInput,
} from "@/lib/shared/round-plan";
import type { TournamentPhase } from "@/lib/shared/types";

/** Tours proposés par la fenêtre « Cartes et bans » (`docs/features/ROUND_MAPS.md`). */

function planInput(overrides: Partial<RoundPlanInput> = {}): RoundPlanInput {
  return {
    format: "SINGLE",
    state: "REGISTRATION",
    maxTeams: 8,
    registeredTeams: 3,
    hasThirdPlaceMatch: false,
    swissTotalRounds: null,
    enduranceMaxRounds: null,
    endurancePlayoffSize: null,
    phases: null,
    ...overrides,
  };
}

function phase(overrides: Partial<TournamentPhase> = {}): TournamentPhase {
  return {
    id: 11,
    position: 1,
    name: "Poules",
    format: "SWISS",
    qualifierMode: "COUNT",
    qualifierValue: 4,
    hasThirdPlaceMatch: false,
    swissTotalRounds: 3,
    survivalRoundsBeforeFirstCut: null,
    survivalRoundsPerCut: null,
    state: "PENDING",
    entrants: null,
    qualifiers: null,
    maxRounds: null,
    startedAt: null,
    finishedAt: null,
    ...overrides,
  };
}

const upper = (roundNumber: number, phaseId = 0): RoundKey => ({ phaseId, bracket: "UPPER", roundNumber });

describe("plannedRoundKeys", () => {
  it("plannedRoundKeys_singleBeforeStart_usesCapacity", () => {
    expect(plannedRoundKeys(planInput(), [], [])).toEqual([upper(1), upper(2), upper(3)]);
  });

  it("plannedRoundKeys_singleRunning_usesRegisteredTeams", () => {
    const input = planInput({ state: "RUNNING", registeredTeams: 4 });
    expect(plannedRoundKeys(input, [], [])).toEqual([upper(1), upper(2)]);
  });

  it("plannedRoundKeys_singleWithThirdPlace_addsThirdPlaceRound", () => {
    const keys = plannedRoundKeys(planInput({ hasThirdPlaceMatch: true }), [], []);
    expect(keys).toContainEqual({ phaseId: 0, bracket: "THIRD_PLACE", roundNumber: 1 });
  });

  it("plannedRoundKeys_singleUnderTwoEntrants_returnsEmpty", () => {
    const input = planInput({ state: "RUNNING", registeredTeams: 1 });
    expect(plannedRoundKeys(input, [], [])).toEqual([]);
  });

  it("plannedRoundKeys_doubleEightTeams_listsUpperLowerAndGrand", () => {
    const keys = plannedRoundKeys(planInput({ format: "DOUBLE" }), [], []);
    expect(keys.filter((key) => key.bracket === "UPPER")).toHaveLength(3);
    expect(keys.filter((key) => key.bracket === "LOWER")).toHaveLength(4);
    expect(keys.filter((key) => key.bracket === "GRAND")).toEqual([{ phaseId: 0, bracket: "GRAND", roundNumber: 1 }]);
  });

  it("plannedRoundKeys_doubleTwoTeams_hasNoLowerBracket", () => {
    const input = planInput({ format: "DOUBLE", state: "RUNNING", registeredTeams: 2 });
    const keys = plannedRoundKeys(input, [], []);
    expect(keys.filter((key) => key.bracket === "LOWER")).toEqual([]);
  });

  it("plannedRoundKeys_swiss_listsAnnouncedRounds", () => {
    const input = planInput({ format: "SWISS", swissTotalRounds: 4 });
    expect(plannedRoundKeys(input, [], [])).toEqual([upper(1), upper(2), upper(3), upper(4)]);
  });

  it("plannedRoundKeys_swissWithoutTotal_usesRecommendedRounds", () => {
    const input = planInput({ format: "SWISS", swissTotalRounds: null });
    expect(plannedRoundKeys(input, [], [])).toEqual([upper(1), upper(2), upper(3), upper(4)]);
  });

  it("plannedRoundKeys_swissTotalZero_usesRecommendedRounds", () => {
    const input = planInput({ format: "SWISS", swissTotalRounds: 0 });
    expect(plannedRoundKeys(input, [], [])).toHaveLength(4);
  });

  it("plannedRoundKeys_survival_offersGeneratedAndNextRound", () => {
    const input = planInput({ format: "SURVIVAL", state: "RUNNING" });
    expect(plannedRoundKeys(input, [upper(1), upper(2)], [])).toEqual([upper(1), upper(2), upper(3)]);
  });

  it("plannedRoundKeys_survivalBeforeAnyMatch_offersRoundOne", () => {
    expect(plannedRoundKeys(planInput({ format: "SURVIVAL" }), [], [])).toEqual([upper(1)]);
  });

  it("plannedRoundKeys_survivalFinished_offersNoNextRound", () => {
    const input = planInput({ format: "SURVIVAL", state: "FINISHED" });
    expect(plannedRoundKeys(input, [upper(1)], [])).toEqual([upper(1)]);
  });

  it("plannedRoundKeys_enduranceWithCapAndPlayoffs_listsQualifiersThenPlayoffs", () => {
    const input = planInput({ format: "BG_SURVIE", enduranceMaxRounds: 2, endurancePlayoffSize: 4 });
    const keys = plannedRoundKeys(input, [], []);
    expect(keys).toHaveLength(5);
    expect(keys).toEqual(
      expect.arrayContaining([
        upper(1),
        upper(2),
        upper(PLAYOFF_ROUND_OFFSET),
        upper(PLAYOFF_ROUND_OFFSET + 1),
        { phaseId: 0, bracket: "THIRD_PLACE", roundNumber: PLAYOFF_ROUND_OFFSET + 1 },
      ]),
    );
  });

  it("plannedRoundKeys_enduranceWithoutCap_offersNextQualifierRound", () => {
    const input = planInput({ format: "BG_SURVIE", state: "RUNNING" });
    expect(plannedRoundKeys(input, [upper(1)], [])).toEqual([upper(1), upper(2)]);
  });

  it("plannedRoundKeys_multiPhase_feedsQualifiersToNextPhase", () => {
    const phases = [phase({ qualifiers: 4 }), phase({ id: 12, position: 2, format: "SINGLE", swissTotalRounds: null })];
    const keys = plannedRoundKeys(planInput({ format: "MULTI", phases }), [], []);
    expect(keys).toHaveLength(5);
    expect(keys).toEqual(expect.arrayContaining([upper(1, 11), upper(2, 11), upper(3, 11), upper(1, 12), upper(2, 12)]));
  });

  it("plannedRoundKeys_configuredRoundOutsidePlan_staysListed", () => {
    expect(plannedRoundKeys(planInput(), [], [upper(7)])).toContainEqual(upper(7));
  });

  it("plannedRoundKeys_generatedRoundOutsidePlan_staysListed", () => {
    const input = planInput({ state: "RUNNING", registeredTeams: 2 });
    expect(plannedRoundKeys(input, [upper(2)], [])).toEqual([upper(1), upper(2)]);
  });

  it("plannedRoundKeys_absurdSwissCount_cappedAtFifty", () => {
    const input = planInput({ format: "SWISS", swissTotalRounds: 500 });
    expect(plannedRoundKeys(input, [], [])).toHaveLength(50);
  });
});

describe("roundMaxMaps", () => {
  const UPPER_1 = { phaseId: 0, bracket: "UPPER", roundNumber: 1 };
  const single = { format: "SINGLE" as const, endurancePlayoffFormat: null };

  it("roundMaxMaps_ft3_returnsFive", () => {
    expect(roundMaxMaps({ ...single, matchFormat: { type: "FT", value: 3 } }, UPPER_1)).toBe(5);
  });

  it("roundMaxMaps_freeScore_returnsNull", () => {
    expect(roundMaxMaps({ ...single, matchFormat: null }, UPPER_1)).toBeNull();
  });

  it("roundMaxMaps_longFormat_cappedAtSlotsMax", () => {
    expect(roundMaxMaps({ ...single, matchFormat: { type: "FT", value: 7 } }, UPPER_1)).toBe(ROUND_MAP_SLOTS_MAX);
  });

  it("roundMaxMaps_endurancePlayoffRound_readsPlayoffFormat", () => {
    const endurance = {
      format: "BG_SURVIE" as const,
      matchFormat: { type: "BO" as const, value: 1 },
      endurancePlayoffFormat: { type: "FT" as const, value: 2 },
    };
    expect(roundMaxMaps(endurance, UPPER_1)).toBe(1);
    expect(roundMaxMaps(endurance, { ...UPPER_1, roundNumber: PLAYOFF_ROUND_OFFSET })).toBe(3);
  });
});

/** Réglages par tour sans les tours jamais créés (`docs/features/ROUND_MAPS.md`). */
describe("withoutUnbuiltRounds", () => {
  it("withoutUnbuiltRounds_noMatchYet_keepsEverything", () => {
    const kept = withoutUnbuiltRounds([upper(1), upper(4)], { format: "SINGLE", phases: null }, indexBuiltRounds([]));
    expect(kept).toEqual([upper(1), upper(4)]);
  });

  it("withoutUnbuiltRounds_single_dropsRoundsBeyondBuiltMax", () => {
    const items = [upper(1), upper(2), upper(3), upper(4)];
    const kept = withoutUnbuiltRounds(items, { format: "SINGLE", phases: null }, indexBuiltRounds([upper(1), upper(2)]));
    expect(kept).toEqual([upper(1), upper(2)]);
  });

  it("withoutUnbuiltRounds_double_dropsLowerRoundBeyondBuiltLower", () => {
    const lowerFour: RoundKey = { phaseId: 0, bracket: "LOWER", roundNumber: 4 };
    const lowerFive: RoundKey = { phaseId: 0, bracket: "LOWER", roundNumber: 5 };
    const index = indexBuiltRounds([upper(1), { phaseId: 0, bracket: "LOWER", roundNumber: 1 }, lowerFour]);
    const kept = withoutUnbuiltRounds([lowerFour, lowerFive], { format: "DOUBLE", phases: null }, index);
    expect(kept).toEqual([lowerFour]);
  });

  // Revue standard EF-61 cycle 2 : l'arbre d'une phase se crée d'un coup — un
  // tableau sans match (petite finale retirée) n'aura jamais de tour.
  it("withoutUnbuiltRounds_bracketWithoutMatchInBuiltPhase_dropsItsRounds", () => {
    const third: RoundKey = { phaseId: 0, bracket: "THIRD_PLACE", roundNumber: 1 };
    const kept = withoutUnbuiltRounds([third, upper(2)], { format: "SINGLE", phases: null }, indexBuiltRounds([upper(1), upper(2)]));
    expect(kept).toEqual([upper(2)]);
  });

  it("withoutUnbuiltRounds_swiss_keepsFutureRounds", () => {
    const kept = withoutUnbuiltRounds([upper(5)], { format: "SWISS", phases: null }, indexBuiltRounds([upper(1)]));
    expect(kept).toEqual([upper(5)]);
  });

  it("withoutUnbuiltRounds_multiEliminationPhaseNotOpened_keepsItsRounds", () => {
    const phases = [phase({ id: 11, format: "SWISS" }), phase({ id: 12, format: "SINGLE" })];
    const kept = withoutUnbuiltRounds([upper(3, 12)], { format: "MULTI", phases }, indexBuiltRounds([upper(1, 11)]));
    expect(kept).toEqual([upper(3, 12)]);
  });

  it("withoutUnbuiltRounds_multiOpenedEliminationPhase_dropsItsUnbuiltRounds", () => {
    const phases = [phase({ id: 11, format: "SWISS" }), phase({ id: 12, format: "SINGLE" })];
    const kept = withoutUnbuiltRounds(
      [upper(1, 12), upper(3, 12)],
      { format: "MULTI", phases },
      indexBuiltRounds([upper(1, 11), upper(1, 12)]),
    );
    expect(kept).toEqual([upper(1, 12)]);
  });

  it("withoutUnbuiltRounds_multiUnknownPhase_keepsItem", () => {
    const phases = [phase({ id: 11, format: "SINGLE" })];
    const kept = withoutUnbuiltRounds([upper(4, 99)], { format: "MULTI", phases }, indexBuiltRounds([upper(1, 99)]));
    expect(kept).toEqual([upper(4, 99)]);
  });
});

describe("indexBuiltRounds", () => {
  it("indexBuiltRounds_rounds_recordsBracketMaxAndPhases", () => {
    const index = indexBuiltRounds([upper(1), upper(3), upper(2), upper(1, 12)]);
    expect(index.brackets).toEqual(new Map([["0:UPPER", 3], ["12:UPPER", 1]]));
    expect(index.phases).toEqual(new Set([0, 12]));
  });
});

describe("roundWithinBuiltBracket", () => {
  it("roundWithinBuiltBracket_roundAtBuiltMax_returnsTrue", () => {
    expect(roundWithinBuiltBracket(upper(3), "SINGLE", indexBuiltRounds([upper(1), upper(3)]))).toBe(true);
  });

  it("roundWithinBuiltBracket_roundOverBuiltMax_returnsFalse", () => {
    expect(roundWithinBuiltBracket(upper(4), "DOUBLE", indexBuiltRounds([upper(3)]))).toBe(false);
  });

  it("roundWithinBuiltBracket_phaseWithoutMatch_returnsTrue", () => {
    expect(roundWithinBuiltBracket(upper(4, 12), "SINGLE", indexBuiltRounds([upper(1, 11)]))).toBe(true);
  });

  it("roundWithinBuiltBracket_unknownFormat_returnsTrue", () => {
    expect(roundWithinBuiltBracket(upper(9), undefined, indexBuiltRounds([upper(1)]))).toBe(true);
  });
});
