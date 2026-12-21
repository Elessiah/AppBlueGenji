/**
 * Scénario des tournois à poules du jeu de test, calqué sur le Short Strike
 * (`docs/features/GROUP_STAGE.md`) : résultats écrits à la main, désignés par
 * l'ordre de départ, et classements attendus **posés à la main** eux aussi — le
 * seed les compare à la base (`checkGroupStages`). Aucun accès base ici.
 */
import type { MatchFormat } from "@/lib/shared/match-format";

/** Où s'arrête la simulation. */
export type SeedGroupStop = "POOLS" | "TIEBREAK" | "BRACKET" | "FINISHED";

export interface SeedGroupScript {
  stop: SeedGroupStop;
  /** Ordre de départ de l'équipe qui abandonne après la première manche. */
  forfeitSeed?: number;
}

export const SHORT_STRIKE_POOL_FORMAT: MatchFormat = { type: "FT", value: 3, maxMaps: 4, drawsAllowed: true };

/** Un résultat : ordres de départ, puis scores dans le même sens. */
type ScriptedScore = readonly [seedA: number, seedB: number, scoreA: number, scoreB: number];

/** Poule A : 1, 4, 5, 8 (1 et 4 à égalité en tête) ; poule B : 2, 3, 6, 7. */
const POOL_SCORES: readonly ScriptedScore[] = [
  [1, 4, 2, 2],
  [1, 5, 3, 0],
  [1, 8, 3, 1],
  [4, 5, 3, 1],
  [4, 8, 3, 0],
  [5, 8, 3, 0],
  [2, 3, 3, 1],
  [2, 6, 3, 1],
  [2, 7, 3, 0],
  [3, 6, 3, 1],
  [3, 7, 2, 2],
  [6, 7, 3, 1],
];

const TIEBREAK_SCORES: readonly ScriptedScore[] = [[4, 1, 1, 0]];

/** Demi-finales 4–3 et 2–1 (FT2), petite finale 2–3 (FT2), finale 4–1 (FT3). */
const BRACKET_SCORES: readonly ScriptedScore[] = [
  [4, 3, 2, 1],
  [1, 2, 2, 0],
  [2, 3, 2, 1],
  [4, 1, 3, 2],
];

export type SeedStage = "POOL" | "TIEBREAK" | "BRACKET";

const SCORES: Record<SeedStage, readonly ScriptedScore[]> = {
  POOL: POOL_SCORES,
  TIEBREAK: TIEBREAK_SCORES,
  BRACKET: BRACKET_SCORES,
};

/**
 * Score du match, dans le sens où le calendrier a posé les deux équipes.
 *
 * @throws si le scénario ne prévoit pas l'affiche : le moteur a croisé autrement.
 */
export function scriptedScore(stage: SeedStage, seed1: number, seed2: number): [number, number] {
  for (const [a, b, scoreA, scoreB] of SCORES[stage]) {
    if (a === seed1 && b === seed2) return [scoreA, scoreB];
    if (a === seed2 && b === seed1) return [scoreB, scoreA];
  }
  throw new Error(`Seed des poules : affiche ${seed1}–${seed2} imprévue (${stage})`);
}

/** Ordres de départ attendus : poules de quatre, barrage, demi-finales, classement final. */
export const SHORT_STRIKE_EXPECTED = {
  pools: [
    [1, 4, 5, 8],
    [2, 3, 6, 7],
  ],
  tiebreak: [1, 4],
  /**
   * Rang de la phase : 1A, 1B, 2A, 2B, puis les 3ᵉˢ et 4ᵉˢ par points. Les deux 3ᵉˢ sont
   * à −2 : la 6 passe devant la 5 par ses maps gagnées (5 contre 4).
   */
  phaseRanking: [4, 2, 1, 3, 6, 5, 7, 8],
  semifinals: [
    [3, 4],
    [1, 2],
  ],
  finalRanking: [4, 1, 2, 3, 6, 5, 7, 8],
} as const;
