/** Poules : plan de phases, verrou de score, retour en arrière, tours, aperçu. */
import { describe, expect, it } from "@jest/globals";
import { dependentMatches, isScoreEditLocked, lockedScoreMatchIds, type MatchScoreState } from "@/lib/shared/match-lock";
import { groupFixtures } from "@/lib/shared/group-stage";
import { computeRunningRatio } from "@/lib/shared/tournament-progress";
import { buildTournamentPreview } from "@/lib/shared/tournament-preview";
import { phasesWithEntrants, plannedRoundKeys, roundMaxMaps } from "@/lib/shared/round-plan";
import {
  GROUP_TIEBREAK_STAGE,
  planRoundRollback,
  rollbackStageLabelWithArticle,
  type RollbackMatch,
} from "@/lib/shared/tournament-rollback";
import {
  describePhasePlan,
  findOversizedGroups,
  findPhaseIssue,
  normalizePhaseConfigs,
  phasePlanError,
  requiresRefereeScheduling,
  resolvePhasePlan,
  type PhaseConfig,
} from "@/lib/shared/tournament-phases";
import type { TournamentPhase } from "@/lib/shared/types";

const shortStrike = (groups: Partial<PhaseConfig> = {}, last: Partial<PhaseConfig> = {}): PhaseConfig[] =>
  normalizePhaseConfigs([
    {
      format: "GROUPS",
      groupCount: 2,
      groupQualifiers: 2,
      matchFormat: { type: "FT", value: 3, maxMaps: 4, drawsAllowed: true },
      ...groups,
    },
    {
      format: "SINGLE",
      hasThirdPlaceMatch: true,
      matchFormat: { type: "FT", value: 2 },
      finalFormat: { type: "FT", value: 3 },
      ...last,
    },
  ]);

describe("planification par l'arbitrage imposée par les poules", () => {
  it("refuse un plan à poules sans elle, l'accepte avec", () => {
    expect(phasePlanError(shortStrike(), { maxTeams: 8, refereeScheduling: false })).toBe("GROUPS_NEED_SCHEDULING");
    expect(phasePlanError(shortStrike(), { maxTeams: 8, refereeScheduling: true })).toBeNull();
  });

  it("ne demande rien à un plan sans poules", () => {
    const phases = normalizePhaseConfigs([{ format: "SWISS", qualifierMode: "COUNT", qualifierValue: 8 }, { format: "SINGLE" }]);
    expect(phasePlanError(phases, { maxTeams: 16, refereeScheduling: false })).toBeNull();
    expect(requiresRefereeScheduling({ format: "MULTI", phases })).toBe(false);
  });

  it("ignore des poules gardées en mémoire par un autre format, et un plan absent", () => {
    expect(requiresRefereeScheduling({ format: "MULTI", phases: shortStrike() })).toBe(true);
    expect(requiresRefereeScheduling({ format: "SINGLE", phases: shortStrike() })).toBe(false);
    expect(requiresRefereeScheduling({ format: "MULTI", phases: null })).toBe(false);
  });
});

describe("plan de phases avec des poules", () => {
  it("déduit la cible des deux réglages, jamais de la valeur envoyée", () => {
    const [groups] = shortStrike({ qualifierMode: "PERCENT", qualifierValue: 50 });
    expect(groups).toMatchObject({ qualifierMode: "COUNT", qualifierValue: 4, groupCount: 2, groupQualifiers: 2 });
    expect(findPhaseIssue(shortStrike())).toBeNull();
  });

  it("8 équipes → 4 qualifiées ; 4 ou moins : phase sautée", () => {
    const plan = resolvePhasePlan(8, shortStrike());
    expect(plan.map((phase) => [phase.entrants, phase.qualifiers, phase.skipped])).toEqual([[8, 4, false], [4, 1, false]]);
    expect(describePhasePlan(plan)[0]).toBe("Phase 1 — Poules : 8 équipes en 2 poules → 4 qualifiées");
    expect(resolvePhasePlan(4, shortStrike())[0]).toMatchObject({ skipped: true, skipReason: "NO_CUT", qualifiers: 4 });
  });

  it("effectif réduit : moins de poules, moins de qualifiées", () => {
    const plan = resolvePhasePlan(5, shortStrike({ groupCount: 4, groupQualifiers: 1 }));
    expect(plan[0]).toMatchObject({ skipped: false, qualifiers: 2 });
  });

  it("retire les réglages qui ne seraient jamais lus", () => {
    const [swiss, groups, single] = normalizePhaseConfigs([
      { format: "SWISS", groupCount: 4, groupQualifiers: 2, qualifierValue: 16, matchFormat: { type: "FT", value: 3, drawsAllowed: true } },
      { format: "GROUPS", groupCount: 2, groupQualifiers: 2, finalFormat: { type: "FT", value: 3 } },
      { format: "SINGLE", finalFormat: { type: "FT", value: 3 } },
    ]);
    expect(swiss).toMatchObject({ groupCount: null, groupQualifiers: null, qualifierValue: 16, finalFormat: null });
    expect(swiss.matchFormat?.drawsAllowed).toBeUndefined();
    expect(groups.finalFormat).toBeNull();
    expect(single.finalFormat).toEqual({ type: "FT", value: 3 });
  });

  it.each([
    [{ groupCount: 1 }, "INVALID_PHASE_GROUP_COUNT", "groupCount"],
    [{ groupCount: 17 }, "INVALID_PHASE_GROUP_COUNT", "groupCount"],
    [{ groupCount: 2.5 }, "INVALID_PHASE_GROUP_COUNT", "groupCount"],
    [{ groupCount: Number.NaN }, "INVALID_PHASE_GROUP_COUNT", "groupCount"],
    [{ groupQualifiers: 0 }, "INVALID_PHASE_GROUP_QUALIFIERS", "groupQualifiers"],
    [{ groupQualifiers: 16 }, "INVALID_PHASE_GROUP_QUALIFIERS", "groupQualifiers"],
  ])("refuse %o", (settings, code, field) => {
    expect(findPhaseIssue(shortStrike(settings))).toEqual({ code, phaseIndex: 0, field });
  });

  it("refuse des poules en dernière phase, et des poules de plus de 16", () => {
    expect(findPhaseIssue([...shortStrike()].reverse().map((phase, i) => ({ ...phase, position: i + 1, qualifierValue: 4 })))).toMatchObject({
      code: "GROUPS_CANNOT_BE_LAST_PHASE",
      phaseIndex: 1,
    });
    expect(findOversizedGroups(32, shortStrike())).toBeNull();
    expect(findOversizedGroups(33, shortStrike())).toMatchObject({ code: "PHASE_GROUP_TOO_LARGE", phaseIndex: 0 });
  });

  it("poules après un arbre : compte aussi l'effectif où l'arbre est sauté", () => {
    // 128 équipes : l'arbre en rend 64 (16 par poule). 100 équipes : il n'élimine
    // personne, est sauté, et les poules en recevraient 25 chacune.
    const plan = (qualifierValue: number) =>
      normalizePhaseConfigs([
        { format: "SINGLE", qualifierValue },
        { format: "GROUPS", groupCount: 4, groupQualifiers: 2 },
        { format: "SINGLE" },
      ]);
    expect(findOversizedGroups(128, plan(100))).toMatchObject({ code: "PHASE_GROUP_TOO_LARGE", phaseIndex: 1 });
    expect(findOversizedGroups(128, plan(64))).toBeNull();
    // Une phase de poules toujours sautée (cible atteinte par l'effectif) ne se juge pas.
    expect(findOversizedGroups(8, plan(100))).toBeNull();
  });

  it("poules après un arbre en pourcentage : compte aussi l'effectif où l'arrondi n'élimine personne", () => {
    // 99 % de 128 : 127, ramené à 64 (16 par poule). 99 % de 99 : 99, personne ne sort, poules de 25.
    const plan = (qualifierValue: number) =>
      normalizePhaseConfigs([
        { format: "SINGLE", qualifierMode: "PERCENT", qualifierValue },
        { format: "GROUPS", groupCount: 4, groupQualifiers: 2 },
        { format: "SINGLE" },
      ]);
    expect(findOversizedGroups(128, plan(99))).toMatchObject({ code: "PHASE_GROUP_TOO_LARGE", phaseIndex: 1 });
    // 98 % : personne n'est éliminé jusqu'à 49 équipes, l'arbre rend 64 au plus.
    expect(findOversizedGroups(128, plan(98))).toBeNull();
    expect(findOversizedGroups(64, plan(99))).toBeNull();
    expect(findOversizedGroups(65, plan(99))).toMatchObject({ code: "PHASE_GROUP_TOO_LARGE" });
  });

  it("nettoie et borne le nom d'une phase, et oublie les rondes suisses hors ronde suisse", () => {
    // Un appel direct envoie n'importe quoi : ni « [object Object] » en base, ni 500 sur une colonne trop courte.
    const name = (value: unknown) =>
      normalizePhaseConfigs([{ format: "GROUPS", groupCount: 2, groupQualifiers: 2, name: value as string }])[0].name;
    expect(name({ a: 1 })).toBeNull();
    expect(name("  Poules\u202e  du soir ")).toBe("Poules du soir");
    expect(name("\u200b")).toBeNull();
    expect(name("n".repeat(5000))).toHaveLength(60);

    const rounds = (format: "GROUPS" | "SWISS") => normalizePhaseConfigs([{ format, swissTotalRounds: 5 }])[0].swissTotalRounds;
    expect(rounds("GROUPS")).toBeNull();
    expect(rounds("SWISS")).toBe(5);
  });

  it("désigne le nombre de poules quand deux phases ne décroissent pas", () => {
    const phases = normalizePhaseConfigs([
      { format: "SWISS", qualifierValue: 4, swissTotalRounds: 3 },
      { format: "GROUPS", groupCount: 2, groupQualifiers: 2 },
      { format: "SINGLE" },
    ]);
    expect(findPhaseIssue(phases)).toEqual({ code: "NON_DECREASING_PHASE_QUALIFIERS", phaseIndex: 1, field: "groupCount" });
  });
});

/** Deux poules (1, 4, 5, 8 et 2, 3, 6, 7), phase 1 ; un arbre de quatre, phase 2. */
function board(): MatchScoreState[] {
  const base = {
    team1Score: null,
    team2Score: null,
    winnerTeamId: null,
    forfeitTeamId: null,
    decided: false,
    hasPendingReport: false,
    nextWinnerMatchId: null,
    nextLoserMatchId: null,
  };
  return groupFixtures([[1, 4, 5, 8], [2, 3, 6, 7]]).map((fixture, index) => ({
    ...base,
    id: index + 1,
    bracket: "UPPER",
    roundNumber: fixture.roundNumber,
    team1Id: fixture.team1Id,
    team2Id: fixture.team2Id,
    phaseId: 10,
    phasePosition: 1,
  }));
}
const play = (match: MatchScoreState): MatchScoreState => ({ ...match, team1Score: 3, team2Score: 0, winnerTeamId: match.team1Id, decided: true });
const tiebreak = (id: number, team1Id: number, team2Id: number): MatchScoreState => ({
  ...board()[0], id, bracket: "GROUP_TIEBREAK", roundNumber: 1, team1Id, team2Id,
});

describe("verrou de score en poules", () => {
  it("les rounds d'une même phase ne se verrouillent pas entre eux", () => {
    const all = board().map(play);
    expect(lockedScoreMatchIds(all, "MULTI", "GROUPS").size).toBe(0);
    expect(isScoreEditLocked(all[0], all, "MULTI", "GROUPS")).toBe(false);
    // Le même plateau en ronde suisse verrouillerait les deux premiers rounds.
    expect(lockedScoreMatchIds(all, "MULTI", "SWISS").size).toBe(8);
  });

  it("un barrage saisi verrouille les matchs de sa poule, et d'elle seule", () => {
    const pools = board().map(play);
    const pending = [...pools, tiebreak(50, 1, 4)];
    expect(lockedScoreMatchIds(pending, "MULTI", "GROUPS").size).toBe(0);

    const all = [...pools, { ...tiebreak(50, 1, 4), hasPendingReport: true }];
    const locked = lockedScoreMatchIds(all, "MULTI", "GROUPS");
    const poolA = pools.filter((match) => [1, 4, 5, 8].includes(match.team1Id ?? 0)).map((match) => match.id);
    expect([...locked].sort((a, b) => a - b)).toEqual(poolA);
    for (const match of all) expect(isScoreEditLocked(match, all, "MULTI", "GROUPS")).toBe(locked.has(match.id));
  });

  it("un barrage tranché reste corrigeable tant que la phase suivante n'a rien", () => {
    const done = play(tiebreak(50, 1, 4));
    const later = { ...board()[0], id: 90, phaseId: 11, phasePosition: 2 };
    const all = [...board().map(play), done, later];
    expect(isScoreEditLocked(done, all, "MULTI", "GROUPS")).toBe(false);
    expect(dependentMatches(done, all, "MULTI", "GROUPS")).toEqual([later]);
    const started = [...all.slice(0, -1), { ...later, hasPendingReport: true }];
    expect(lockedScoreMatchIds(started, "MULTI", "GROUPS").size).toBe(13);
  });
});

describe("retour en arrière en poules", () => {
  const rollback = (match: MatchScoreState, abandonForfeit = false): RollbackMatch => ({
    ...match,
    bracket: match.bracket === "GROUP_TIEBREAK" ? "GROUP_TIEBREAK" : "UPPER",
    phaseFormat: "GROUPS",
    abandonForfeit,
  });

  it("efface le dernier round joué et garde les affiches suivantes", () => {
    const matches = board().map((match) => rollback(match.roundNumber <= 2 ? play(match) : match));
    expect(planRoundRollback(matches)).toMatchObject({ roundNumber: 2, clearedMatchIds: [5, 6, 7, 8], deletedMatchIds: [], detachedMatchIds: [] });
  });

  it("défait les barrages d'abord, puis les supprime avec le dernier round", () => {
    const pools = board().map((match) => rollback(play(match)));
    const plan = planRoundRollback([...pools, rollback(play(tiebreak(50, 1, 4)))]);
    if (typeof plan === "string") throw new Error(plan);
    expect(plan).toMatchObject({ stage: { index: GROUP_TIEBREAK_STAGE }, tiebreakStage: true, clearedMatchIds: [50] });
    expect(rollbackStageLabelWithArticle(plan)).toBe("la série des barrages de poule de la phase 1");

    expect(planRoundRollback([...pools, rollback(tiebreak(50, 1, 4))])).toMatchObject({
      clearedMatchIds: [9, 10, 11, 12],
      deletedMatchIds: [50],
    });
  });

  it("ignore les matchs perdus par abandon : ils se reposeraient aussitôt", () => {
    const matches = board().map((match) => {
      if (match.roundNumber === 1) return rollback(play(match));
      const gone = match.team1Id === 8 || match.team2Id === 8;
      return gone ? rollback({ ...play(match), forfeitTeamId: 8 }, true) : rollback(match);
    });
    expect(planRoundRollback(matches)).toMatchObject({ roundNumber: 1, clearedMatchIds: [1, 2, 3, 4], deletedMatchIds: [] });
  });
});

describe("tours annoncés, avancement, aperçu", () => {
  const phases = shortStrike().map((phase, index): TournamentPhase => ({
    ...phase,
    id: 10 + index,
    state: "PENDING",
    entrants: null,
    qualifiers: null,
    maxRounds: null,
    startedAt: null,
    finishedAt: null,
  }));

  it("annonce les trois manches, un tour de barrage, puis l'arbre", () => {
    const keys = plannedRoundKeys(
      {
        format: "MULTI", state: "REGISTRATION", maxTeams: 8, registeredTeams: 3, hasThirdPlaceMatch: false,
        swissTotalRounds: null, enduranceMaxRounds: null, endurancePlayoffSize: null, phases,
      },
      [],
      [],
    );
    expect(keys.map((key) => `${key.phaseId}:${key.bracket}:${key.roundNumber}`)).toEqual([
      "10:UPPER:1", "10:UPPER:2", "10:UPPER:3", "10:GROUP_TIEBREAK:1", "11:UPPER:1", "11:UPPER:2", "11:THIRD_PLACE:1",
    ]);
  });

  it("borne les cartes d'un tour sur son propre format, finale comprise", () => {
    const source = { format: "MULTI" as const, matchFormat: null, endurancePlayoffFormat: null, phases: phasesWithEntrants(phases, 8) };
    const max = (phaseId: number, bracket: string, roundNumber: number) => roundMaxMaps(source, { phaseId, bracket, roundNumber });
    expect([max(10, "UPPER", 1), max(10, "GROUP_TIEBREAK", 1), max(11, "UPPER", 1), max(11, "THIRD_PLACE", 1), max(11, "UPPER", 2)]).toEqual([4, 1, 3, 3, 5]);
  });

  it("avance au rythme des matchs joués", () => {
    const matches = board().map((match, index) => ({ status: index < 6 ? ("COMPLETED" as const) : ("READY" as const), roundNumber: match.roundNumber, phaseId: 10 }));
    expect(computeRunningRatio({ format: "MULTI", matches, phases, currentPhaseId: 10 })).toBe(0.25);
  });

  it("montre la composition des poules avant le lancement", () => {
    const entrants = Array.from({ length: 8 }, (_, index) => ({ teamId: index + 1, teamName: `T${index + 1}`, seed: index + 1 }));
    const preview = buildTournamentPreview({ format: "MULTI", entrants, seedingSource: "MANUAL", phases: shortStrike() });
    expect(preview.format).toBe("GROUPS");
    expect(preview.pairings).toHaveLength(4);
    expect(preview.notes).toContain("Poule A : T1, T4, T5, T8.");
    expect(preview.notes).toContain("Poule B : T2, T3, T6, T7.");
    expect(preview.rounds).toBe(3);
  });
});
