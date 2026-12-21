/**
 * Combien d'équipes une phase laisse passer. À part de `./tournament-phases`
 * (réglages et refus) et de `./group-stage` (moteur des poules) : la fiche d'un
 * tournoi, quel que soit son format, ne charge que ceci.
 *
 * Module pur : aucune dépendance base de données.
 */
import type { PhaseConfig } from "./tournament-phases";
import type { PhaseFormat, PhaseQualifierMode } from "./types";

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

/**
 * Qualification d'une phase, telle que le moteur la lit. Pour des poules, elle
 * se **déduit** des deux réglages (`groupPhaseTarget`) : la valeur stockée ou
 * envoyée à côté n'est jamais crue, les deux pourraient se contredire.
 */
export function phaseQualification(phase: {
  format: PhaseFormat;
  qualifierMode: PhaseQualifierMode;
  qualifierValue: number;
  groupCount?: number | null;
  groupQualifiers?: number | null;
}): { qualifierMode: PhaseQualifierMode; qualifierValue: number } {
  if (phase.format !== "GROUPS") {
    return { qualifierMode: phase.qualifierMode, qualifierValue: phase.qualifierValue };
  }
  return {
    qualifierMode: "COUNT",
    qualifierValue: groupPhaseTarget(phase.groupCount ?? 0, phase.groupQualifiers ?? 0),
  };
}

/**
 * Calcule la plus grande puissance de deux strictement inférieure ou égale à n.
 *
 * Exemples :
 * - previousPowerOfTwo(128) = 128
 * - previousPowerOfTwo(100) = 64
 * - previousPowerOfTwo(1) = 1
 * - previousPowerOfTwo(0) = 1
 *
 * Utilisé pour ajuster les qualifiants des phases d'élimination simple : un bracket
 * tronqué ne peut laisser qu'une puissance de deux survivantes.
 */
export function previousPowerOfTwo(n: number): number {
  if (n <= 0) return 1;
  let power = 1;
  while (power * 2 <= n) {
    power *= 2;
  }
  return power;
}

/**
 * Déduit le nombre d'équipes qualifiées d'une phase, selon son mode de qualification.
 *
 * Règles :
 * - Dernière phase : toujours 1 (couronne la championne).
 * - COUNT : renvoie {@link PhaseConfig.qualifierValue}, clamé en [1, entrants].
 * - PERCENT : renvoie ⌈entrants × qualifierValue / 100⌉, clamé en [1, entrants].
 * - SINGLE (non-dernière) : le nombre est ensuite ajusté à la baisse jusqu'à une
 *   puissance de deux (un bracket tronqué ne laisse qu'une puissance de deux).
 *   Jamais en dessous de 1.
 * - GROUPS : poules **réellement** formées × qualifiées par poule.
 *
 * @param entrants Nombre d'équipes dans la phase.
 * @param phase Configuration de la phase.
 * @param isLast Vrai si c'est la dernière phase du tournoi.
 * @returns Nombre d'équipes qualifiées.
 */
export function resolvePhaseQualifiers(
  entrants: number,
  phase: PhaseConfig,
  isLast: boolean,
): number {
  if (isLast) return 1;

  const target = rawQualifierTarget(entrants, phase);

  if (phase.format === "GROUPS" && target < entrants) {
    const perGroup = phase.groupQualifiers ?? 1;
    return Math.max(1, resolveGroupCount(entrants, phase.groupCount ?? 1, perGroup) * perGroup);
  }

  // Le snap est une contrainte du **format**, pas du mode de qualification : un
  // bracket tronqué ne peut laisser qu'une puissance de deux, que la cible ait
  // été exprimée en nombre ou en pourcentage. On ne l'applique pas quand aucune
  // équipe n'est éliminée (cible = entrants) : la phase laisse alors tout passer.
  if (phase.format === "SINGLE" && target < entrants) {
    return Math.max(1, previousPowerOfTwo(target));
  }

  return Math.max(1, target);
}

/**
 * Cible **demandée** par l'organisateur, clamée en [1, entrants] mais sans
 * l'ajustement puissance de deux.
 *
 * C'est cette valeur — et non la cible ajustée — qui décide du saut d'une phase :
 * si l'organisateur réclame 100 qualifiées et que 50 équipes se présentent, la
 * phase n'élimine personne et doit être sautée. Décider après l'ajustement
 * rendrait une phase d'élimination simple insautable (64 → 32 « coupe »
 * toujours quelque chose).
 */
export function rawQualifierTarget(entrants: number, phase: PhaseConfig): number {
  const { qualifierMode, qualifierValue } = phaseQualification(phase);
  if (qualifierMode === "COUNT") {
    return Math.max(1, Math.min(qualifierValue, entrants));
  }
  return Math.max(1, Math.min(Math.ceil((entrants * qualifierValue) / 100), entrants));
}
