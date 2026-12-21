import { isValidMatchMaxMaps, MATCH_FORMAT_BOUNDS, type MatchFormat, type MatchFormatType } from "@/lib/shared/match-format";
import {
  PHASE_ERROR_MESSAGES,
  type PhaseConfig,
  type PhaseIssue,
  type PhaseIssueField,
} from "@/lib/shared/tournament-phases";
import type { PhaseFormat } from "@/lib/shared/types";

export function createDefaultPhase(position: number, format: PhaseFormat): PhaseConfig {
  return {
    position,
    format,
    name: null,
    qualifierMode: "PERCENT",
    qualifierValue: format === "SURVIVAL" ? 100 : 50,
    hasThirdPlaceMatch: false,
    swissTotalRounds: null,
    survivalRoundsBeforeFirstCut: 3,
    survivalRoundsPerCut: 3,
    groupCount: format === "GROUPS" ? DEFAULT_GROUP_COUNT : null,
    groupQualifiers: format === "GROUPS" ? DEFAULT_GROUP_QUALIFIERS : null,
    matchFormat: null,
    finalFormat: null,
  };
}

/** Réglages proposés d'une phase de poules : deux poules, deux qualifiées chacune. */
const DEFAULT_GROUP_COUNT = 2;
const DEFAULT_GROUP_QUALIFIERS = 2;

/** Change le format d'une phase ; les poules arrivent avec leurs réglages, qui restent en mémoire ensuite. */
export function switchPhase(phase: PhaseConfig, format: PhaseFormat): PhaseConfig {
  if (format !== "GROUPS") return { ...phase, format };
  return {
    ...phase,
    format,
    groupCount: phase.groupCount ?? DEFAULT_GROUP_COUNT,
    groupQualifiers: phase.groupQualifiers ?? DEFAULT_GROUP_QUALIFIERS,
  };
}

/**
 * Passe un format de phase en `BO` ou `FT` : la valeur héritée est ramenée dans
 * les bornes et la parité du nouveau type, plutôt que laissée à corriger.
 */
export function switchPhaseFormat(format: MatchFormat | null, type: MatchFormatType): MatchFormat {
  const bounds = MATCH_FORMAT_BOUNDS[type];
  let value = Math.min(Math.max(format?.value ?? DEFAULT_PHASE_FORMAT_VALUE, bounds.min), bounds.max);
  if (type === "BO" && value % 2 === 0) value -= 1;
  return patchPhaseFormat(format ?? { type, value }, { type, value });
}

const DEFAULT_PHASE_FORMAT_VALUE = 3;

/**
 * Modifie un format sans perdre ses réglages voisins. Le plafond de maps est la
 * fenêtre du nul : il tombe avec lui, et quand le nouveau format le met hors
 * bornes — le serveur refuserait un champ que le formulaire a masqué.
 */
export function patchPhaseFormat(format: MatchFormat, patch: Partial<MatchFormat>): MatchFormat {
  const next: MatchFormat = { ...format, ...patch };
  if (!next.drawsAllowed || !isValidMatchMaxMaps(next, next.maxMaps)) next.maxMaps = null;
  return next;
}

export function movePhase(
  phases: PhaseConfig[],
  index: number,
  direction: -1 | 1,
): PhaseConfig[] {
  const newIndex = index + direction;
  if (newIndex < 0 || newIndex >= phases.length) return phases;

  const moved = [...phases];
  [moved[index], moved[newIndex]] = [moved[newIndex], moved[index]];

  // Renumber positions
  return moved.map((p, i) => ({ ...p, position: i + 1 }));
}

export function removePhase(phases: PhaseConfig[], index: number): PhaseConfig[] {
  const removed = phases.filter((_, i) => i !== index);
  return removed.map((p, i) => ({ ...p, position: i + 1 }));
}

export function addPhase(phases: PhaseConfig[], format: PhaseFormat): PhaseConfig[] {
  const nextPosition = phases.length + 1;
  return [...phases, createDefaultPhase(nextPosition, format)];
}

export function phaseFormatLabel(format: PhaseFormat): string {
  switch (format) {
    case "SINGLE":
      return "Élimination simple";
    case "DOUBLE":
      return "Double élimination";
    case "SWISS":
      return "Ronde suisse";
    case "SURVIVAL":
      return "Survie par coupes";
    case "GROUPS":
      return "Poules";
    default: {
      const _: never = format;
      return _;
    }
  }
}

/** Réglages de poules d'une phase, défauts compris. */
export function groupSettings(phase: PhaseConfig): { groupCount: number; groupQualifiers: number } {
  return {
    groupCount: phase.groupCount ?? DEFAULT_GROUP_COUNT,
    groupQualifiers: phase.groupQualifiers ?? DEFAULT_GROUP_QUALIFIERS,
  };
}

export function phaseSummary(phase: PhaseConfig, isLast: boolean): string {
  const formatLabel = phaseFormatLabel(phase.format);

  if (isLast) {
    return `${formatLabel} — phase finale`;
  }

  if (phase.format === "GROUPS") {
    const { groupCount, groupQualifiers } = groupSettings(phase);
    return `${formatLabel} — ${groupCount} poule${groupCount > 1 ? "s" : ""}, ${groupQualifiers} qualifiée${groupQualifiers > 1 ? "s" : ""} par poule`;
  }

  if (phase.qualifierMode === "COUNT") {
    return `${formatLabel} — ${phase.qualifierValue} équipe${phase.qualifierValue > 1 ? "s" : ""}`;
  }

  return `${formatLabel} — ${phase.qualifierValue} % qualifiées`;
}

/**
 * Phrase d'un refus du plan de phases. La table est partagée avec la
 * notification des refus serveur (`PHASE_ERROR_MESSAGES`).
 */
export function phaseErrorMessage(code: string): string {
  return Object.hasOwn(PHASE_ERROR_MESSAGES, code)
    ? PHASE_ERROR_MESSAGES[code]
    : "Erreur de configuration des phases.";
}

/**
 * Préfixe de l'`id` de chaque réglage d'une phase, suffixé par sa position.
 *
 * Écrit une fois pour deux lecteurs : `PhaseCard`, qui pose les `id`, et le
 * rattachement d'un refus à son champ (`PhaseBuilder`), qui les focalise — un
 * `id` recopié à la main dériverait, et le focus partirait nulle part sans
 * erreur.
 */
const PHASE_FIELD_ID_PREFIX: Record<PhaseIssueField, string> = {
  format: "phase-format",
  qualifierValue: "phase-qualifier",
  swissTotalRounds: "phase-swiss",
  survivalRoundsBeforeFirstCut: "phase-survival-before",
  survivalRoundsPerCut: "phase-survival-per",
  groupCount: "phase-group-count",
  groupQualifiers: "phase-group-qualifiers",
  matchFormat: "phase-match-format",
  finalFormat: "phase-final-format",
};

/** `id` du contrôle d'un réglage de la phase `position` (1..n). */
export function phaseFieldId(position: number, field: PhaseIssueField): string {
  return `${PHASE_FIELD_ID_PREFIX[field]}-${position}`;
}

/**
 * Phrase d'un défaut du plan, **située** : « Phase 2 — … ». La phrase seule ne
 * disait pas laquelle reprendre, sur un plan qui peut en compter huit.
 */
export function phaseIssueMessage(issue: PhaseIssue): string {
  const message = phaseErrorMessage(issue.code);
  return issue.phaseIndex === null ? message : `Phase ${issue.phaseIndex + 1} — ${message}`;
}
