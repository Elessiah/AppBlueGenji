/**
 * Logique pure de conception des tournois multi-mode (multi-phase).
 *
 * Les phases se font suite : chaque phase qualifie un certain nombre d'équipes
 * à la phase suivante. Le mode de qualification peut être un nombre fixe (COUNT)
 * ou un pourcentage (PERCENT). La dernière phase toujours couronne 1 championne.
 *
 * Ce module ne dépend d'aucune base de données : il est entièrement testable.
 */

import {
  GROUP_COUNT_BOUNDS,
  GROUP_QUALIFIERS_BOUNDS,
  GROUP_SIZE_MAX,
  groupPhaseTarget,
  largestGroupSize,
  resolveGroupCount,
} from "./group-stage";
import { withoutDraws, type MatchFormat, isValidMatchFormat } from "./match-format";
import type { PhaseFormat, PhaseQualifierMode } from "./types";

export const MIN_PHASES = 2;
export const MAX_PHASES = 8;

/**
 * Forme d'entrée pour créer une phase. Contient la configuration de base,
 * sans les champs déduits (entrants, qualifiants, état).
 */
export type PhaseConfig = {
  position: number;
  format: PhaseFormat;
  name: string | null;
  qualifierMode: PhaseQualifierMode;
  qualifierValue: number;
  hasThirdPlaceMatch: boolean;
  swissTotalRounds: number | null;
  survivalRoundsBeforeFirstCut: number | null;
  survivalRoundsPerCut: number | null;
  /** Poules : nombre demandé et qualifiées **par poule** (`GROUP_STAGE.md`). */
  groupCount?: number | null;
  groupQualifiers?: number | null;
  /** Format de match propre à la phase ; absent = celui du tournoi. */
  matchFormat?: MatchFormat | null;
  /** Format de la seule finale, sur une dernière phase à élimination. */
  finalFormat?: MatchFormat | null;
};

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
 * Phase résolue après déduction des effectifs et des qualifications.
 * Contient tous les champs de {@link PhaseConfig} plus les champs d'exécution.
 */
export type ResolvedPhase = PhaseConfig & {
  /** Nombre d'équipes entrant dans la phase. */
  entrants: number;
  /** Nombre d'équipes qualifiées pour la phase suivante (ou championnes si c'est la dernière). */
  qualifiers: number;
  /** Vrai si la phase doit être ignorée (pas assez d'équipes ou pas de cut effectif). */
  skipped: boolean;
  /** Raison du saut : "TOO_FEW_TEAMS" (≤1 équipes) ou "NO_CUT" (cut supérieur aux entrants). */
  skipReason: "TOO_FEW_TEAMS" | "NO_CUT" | null;
  /**
   * Nombre de rounds pour éliminer jusqu'aux qualifiants, en élimination simple.
   * Null pour format non-SINGLE, pour la dernière phase, ou si la phase est sautée.
   */
  maxRounds: number | null;
};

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
 * Calcule la plus petite puissance de deux strictement supérieure ou égale à n.
 * Utilisée en interne pour calculer le nombre de rounds maximal d'une phase.
 */
function nextPowerOfTwo(n: number): number {
  if (n <= 1) return 1;
  let power = 1;
  while (power < n) {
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
function rawQualifierTarget(entrants: number, phase: PhaseConfig): number {
  const { qualifierMode, qualifierValue } = phaseQualification(phase);
  if (qualifierMode === "COUNT") {
    return Math.max(1, Math.min(qualifierValue, entrants));
  }
  return Math.max(1, Math.min(Math.ceil((entrants * qualifierValue) / 100), entrants));
}

/**
 * Parcourt les phases et déduit les effectifs et qualifications pour chacune.
 *
 * Algorithme :
 * - Effectifs : la phase 1 reçoit {@link participantCount} équipes, la phase i > 1
 *   reçoit les qualifiants de la phase i-1.
 * - Saut : une phase est ignorée si elle n'a ≤1 équipe ou pas de cut effectif
 *   (qualifiants ≥ entrants).
 * - maxRounds : calculé uniquement pour une phase SINGLE, non-sautée, non-dernière.
 *
 * @param participantCount Nombre total d'équipes au départ.
 * @param phases Configurations des phases dans l'ordre (triées par position).
 * @returns Phases résolues avec leurs effectifs et qualifications déduits.
 */
export function resolvePhasePlan(
  participantCount: number,
  phases: PhaseConfig[],
): ResolvedPhase[] {
  const resolved: ResolvedPhase[] = [];
  let currentEntrants = participantCount;

  for (let i = 0; i < phases.length; i++) {
    const phase = phases[i];
    const outcome = resolvePhaseOutcome(currentEntrants, phase, i === phases.length - 1);

    resolved.push({ ...phase, entrants: currentEntrants, ...outcome });

    // Préparer l'effectif de la phase suivante.
    currentEntrants = outcome.qualifiers;
  }

  return resolved;
}

type PhaseOutcome = Pick<ResolvedPhase, "qualifiers" | "skipped" | "skipReason" | "maxRounds">;

/** Qualifiées, saut et profondeur d'une phase, pour l'effectif qui l'aborde. */
function resolvePhaseOutcome(currentEntrants: number, phase: PhaseConfig, isLast: boolean): PhaseOutcome {
  // Pas assez d'équipes.
  if (currentEntrants <= 1) {
    return { qualifiers: currentEntrants, skipped: true, skipReason: "TOO_FEW_TEAMS", maxRounds: null };
  }

  // Phase finale : qualifiants = 1.
  if (isLast) return { qualifiers: 1, skipped: false, skipReason: null, maxRounds: null };

  // Phase non-finale. Le saut se décide sur la cible **demandée**, avant tout
  // ajustement puissance de deux (cf. rawQualifierTarget).
  const requested = rawQualifierTarget(currentEntrants, phase);

  if (requested >= currentEntrants) {
    // La phase n'éliminerait personne.
    //
    // En mode COUNT, c'est le comportement attendu par l'organisateur : la
    // cible fixe est un seuil, et un tournoi sous-rempli saute purement et
    // simplement le mode. En mode PERCENT au contraire, la cible s'adapte
    // toujours à l'effectif réel — on ne saute pas, on laisse passer tout le
    // monde (cas limite : 100 %, que `validatePhases` refuse déjà à la
    // création).
    const skipped = phase.qualifierMode === "COUNT";
    return { qualifiers: currentEntrants, skipped, skipReason: skipped ? "NO_CUT" : null, maxRounds: null };
  }

  const qualifiers = resolvePhaseQualifiers(currentEntrants, phase, false);
  // maxRounds n'a de sens que pour un bracket tronqué d'élimination simple.
  const maxRounds =
    phase.format === "SINGLE" ? Math.round(Math.log2(nextPowerOfTwo(currentEntrants) / qualifiers)) : null;
  return { qualifiers, skipped: false, skipReason: null, maxRounds };
}

/**
 * Complète des phases brutes (payload HTTP, jeu de test) en {@link PhaseConfig}.
 *
 * La **position** est déduite du rang dans le tableau : c'est l'ordre du tableau
 * qui porte le déroulé du tournoi, et le client n'a donc pas à la renseigner —
 * ce qui évite qu'une position erronée contredise l'ordre affiché à l'écran.
 */
export function normalizePhaseConfigs(raw: readonly Partial<PhaseConfig>[]): PhaseConfig[] {
  return raw.map((phase, index) => ({
    position: index + 1,
    format: (phase.format ?? "SINGLE") as PhaseFormat,
    name: phase.name ?? null,
    ...normalizedQualification(phase),
    ...normalizedPhaseFormats(phase, index === raw.length - 1),
    hasThirdPlaceMatch: Boolean(phase.hasThirdPlaceMatch),
    swissTotalRounds: phase.swissTotalRounds ?? null,
    survivalRoundsBeforeFirstCut:
      phase.survivalRoundsBeforeFirstCut ?? phase.survivalRoundsPerCut ?? null,
    survivalRoundsPerCut: phase.survivalRoundsPerCut ?? null,
  }));
}

/** Qualification et réglages de poules : ceux-ci ne survivent que sur une phase `GROUPS`. */
function normalizedQualification(
  phase: Partial<PhaseConfig>,
): Pick<PhaseConfig, "qualifierMode" | "qualifierValue" | "groupCount" | "groupQualifiers"> {
  const groups = phase.format === "GROUPS";
  const groupCount = groups ? Number(phase.groupCount ?? 0) : null;
  const groupQualifiers = groups ? Number(phase.groupQualifiers ?? 0) : null;
  return {
    ...phaseQualification({
      format: (phase.format ?? "SINGLE") as PhaseFormat,
      qualifierMode: (phase.qualifierMode ?? "COUNT") as PhaseQualifierMode,
      qualifierValue: Number(phase.qualifierValue ?? 0),
      groupCount,
      groupQualifiers,
    }),
    groupCount,
    groupQualifiers,
  };
}

/** La phase joue-t-elle une finale qui puisse avoir son propre format ? */
export function phaseHasFinal(format: PhaseFormat, isLast: boolean): boolean {
  return isLast && (format === "SINGLE" || format === "DOUBLE");
}

/**
 * Formats de match d'une phase : les égalités ne vivent qu'en poules, le format
 * de la finale que sur une dernière phase à élimination. Un réglage resté d'un
 * format de phase changé depuis tombe ici, il ne serait jamais lu.
 */
function normalizedPhaseFormats(
  phase: Partial<PhaseConfig>,
  isLast: boolean,
): Pick<PhaseConfig, "matchFormat" | "finalFormat"> {
  const format = (phase.format ?? "SINGLE") as PhaseFormat;
  const matchFormat = phase.matchFormat ?? null;
  return {
    matchFormat: format === "GROUPS" ? matchFormat : withoutDraws(matchFormat),
    finalFormat: phaseHasFinal(format, isLast) ? withoutDraws(phase.finalFormat ?? null) : null,
  };
}

/** Bornes de la qualification, communes au contrôle local et au contrôle serveur. */
const QUALIFIER_BOUNDS_MESSAGE =
  "Qualification invalide : au moins une équipe en nombre fixe, ou de 1 à 99 % en pourcentage.";

// Les deux contrôles (« ami » du serveur, strict côté client) portent la même
// règle : seul le nombre fixe est comparé entre deux phases non-terminales —
// jamais le pourcentage, dont l'assiette rétrécit d'une phase à l'autre (une
// hausse ne dit rien du nombre absolu de qualifiées), ni la dernière phase,
// dont la cible n'est jamais lue.
const NON_DECREASING_QUALIFIER_MESSAGE = "Les qualifications en nombre fixe doivent décroître entre les phases.";

/**
 * Phrases des refus d'un plan de phases, **toutes origines confondues** : le
 * contrôle strict ({@link validatePhases}) et le contrôle « ami » du serveur
 * (`validateRawPhases`, `lib/server/tournaments/validation.ts`). Une seule
 * table, lue par le formulaire (`phaseErrorMessage`) comme par la notification
 * d'un refus serveur (`mapError`) : deux listes auraient laissé un code traduit
 * d'un côté et affiché brut de l'autre.
 *
 * `INVALID_SURVIVAL_ROUNDS` et `INVALID_SWISS_ROUNDS` n'y figurent pas : le
 * serveur les emploie aussi pour un tournoi sans phases, leur phrase vit donc
 * dans le registre des refus de la page de tournoi, formulée pour les deux cas.
 */
export const PHASE_ERROR_MESSAGES: Readonly<Record<string, string>> = {
  MISSING_PHASES: "Un tournoi multi-phases doit décrire ses phases.",
  INVALID_PHASE_COUNT: "Nombre de phases invalide : 2 à 8 phases attendues.",
  INVALID_PHASE_POSITIONS: "Positions des phases invalides.",
  INVALID_PHASE_FORMAT: "Format de phase invalide.",
  DOUBLE_MUST_BE_LAST_PHASE: "La double élimination ne peut être que la dernière phase.",
  INVALID_PHASE_QUALIFIER: QUALIFIER_BOUNDS_MESSAGE,
  INVALID_QUALIFIER_VALUE: QUALIFIER_BOUNDS_MESSAGE,
  INVALID_QUALIFIER_COUNT: NON_DECREASING_QUALIFIER_MESSAGE,
  NON_DECREASING_PHASE_QUALIFIERS: NON_DECREASING_QUALIFIER_MESSAGE,
  INVALID_PHASE_SWISS_ROUNDS: "Nombre de manches ronde suisse invalide : 1 à 20 attendues.",
  INVALID_PHASE_SURVIVAL_ROUNDS: "Cadence de Survie par coupes invalide : 1 à 50 attendues.",
  GROUPS_CANNOT_BE_LAST_PHASE: "Une phase de poules ne peut pas être la dernière.",
  INVALID_PHASE_GROUP_COUNT: "Nombre de poules invalide : 2 à 16 attendues.",
  INVALID_PHASE_GROUP_QUALIFIERS: "Qualifiées par poule invalides : 1 à 15 attendues.",
  PHASE_GROUP_TOO_LARGE: "Poules trop grandes : 16 équipes au plus par poule. Ajoute des poules.",
  INVALID_PHASE_MATCH_FORMAT: "Format de match de la phase invalide.",
  INVALID_PHASE_FINAL_FORMAT: "Format de la finale invalide.",
};

/** Réglage d'une phase qu'un refus de `findPhaseIssue` peut désigner. */
export type PhaseIssueField =
  | "format"
  | "qualifierValue"
  | "swissTotalRounds"
  | "survivalRoundsBeforeFirstCut"
  | "survivalRoundsPerCut"
  | "groupCount"
  | "groupQualifiers"
  | "matchFormat"
  | "finalFormat";

/**
 * Premier défaut d'un plan de phases : son code, la phase en cause (index dans
 * le tableau) et le réglage à reprendre. `phaseIndex` et `field` sont `null`
 * quand le défaut tient au plan entier (nombre ou numérotation des phases) —
 * aucun champ n'y peut rien, en signaler un enverrait corriger ce qui est juste.
 */
export type PhaseIssue = {
  code: string;
  phaseIndex: number | null;
  field: PhaseIssueField | null;
};

function issue(code: string, phaseIndex: number | null = null, field: PhaseIssueField | null = null): PhaseIssue {
  return { code, phaseIndex, field };
}

/**
 * Valide une liste de configurations de phases et **situe** le premier défaut.
 *
 * Unique implémentation de la règle : `validatePhases` n'en rend que le code
 * (serveur, contrôle d'envoi), le formulaire s'en sert pour rattacher le refus
 * au réglage fautif (WCAG 3.3.1) — deux lectures qui ne peuvent pas diverger.
 *
 * Codes d'erreur (SCREAMING_SNAKE) :
 * - `INVALID_PHASE_COUNT` : < MIN_PHASES ou > MAX_PHASES.
 * - `INVALID_PHASE_POSITIONS` : positions non exactement 1..n après tri.
 * - `INVALID_PHASE_FORMAT` : format invalide.
 * - `DOUBLE_MUST_BE_LAST_PHASE` : DOUBLE n'est pas la dernière.
 * - `INVALID_PHASE_QUALIFIER` : COUNT < 1, PERCENT hors 1..99, ou valeur non
 *   finie (`NaN` d'une saisie non numérique, `Infinity`).
 * - `NON_DECREASING_PHASE_QUALIFIERS` : deux COUNT consécutives non-décroissantes
 *   — la **seconde** est désignée : c'est elle qui devait être plus petite.
 * - `GROUPS_CANNOT_BE_LAST_PHASE`, `INVALID_PHASE_GROUP_COUNT`,
 *   `INVALID_PHASE_GROUP_QUALIFIERS` : poules en dernière phase, ou réglages hors bornes.
 * - `INVALID_PHASE_SWISS_ROUNDS` : SWISS sans rounds en 1..20 (non fini compris).
 * - `INVALID_PHASE_SURVIVAL_ROUNDS` : SURVIVAL avec cadence hors 1..50 (non finie
 *   comprise).
 *
 * @param phases Configurations des phases à valider.
 * @returns Le premier défaut, ou `null` si le plan est valide.
 */
export function findPhaseIssue(phases: PhaseConfig[]): PhaseIssue | null {
  // Nombre de phases.
  if (phases.length < MIN_PHASES || phases.length > MAX_PHASES) {
    return issue("INVALID_PHASE_COUNT");
  }

  // Positions : exactement 1..n **dans l'ordre du tableau**. On ne trie pas, car
  // l'ordre du tableau porte déjà le déroulé du tournoi (c'est lui qui décide
  // quelle phase est la dernière) : accepter un tableau désordonné laisserait
  // deux sources de vérité contradictoires.
  if (phases.some((phase, i) => phase.position !== i + 1)) {
    return issue("INVALID_PHASE_POSITIONS");
  }

  // Valider chaque phase.
  for (let i = 0; i < phases.length; i++) {
    const found = findSinglePhaseIssue(phases[i], i, i === phases.length - 1);
    if (found) return found;
  }

  return findNonDecreasingQualifiers(phases);
}

const PHASE_FORMATS: ReadonlySet<string> = new Set(["SINGLE", "DOUBLE", "SWISS", "SURVIVAL", "GROUPS"]);

/** Premier défaut d'une phase prise isolément (format, qualification, cadences). */
function findSinglePhaseIssue(phase: PhaseConfig, i: number, isLast: boolean): PhaseIssue | null {
  // Format.
  if (!PHASE_FORMATS.has(phase.format)) {
    return issue("INVALID_PHASE_FORMAT", i, "format");
  }

  // DOUBLE doit être la dernière phase.
  if (phase.format === "DOUBLE" && !isLast) {
    return issue("DOUBLE_MUST_BE_LAST_PHASE", i, "format");
  }

  const badFormat = findPhaseFormatIssue(phase, i);
  if (badFormat) return badFormat;

  if (phase.format === "GROUPS") return findGroupPhaseIssue(phase, i, isLast);

  // Qualifiants.
  if (!isLast && qualifierOutOfBounds(phase)) {
    return issue("INVALID_PHASE_QUALIFIER", i, "qualifierValue");
  }

  return findRoundCountIssue(phase, i);
}

/** Formats de match propres à la phase, quand elle en a. */
function findPhaseFormatIssue(phase: PhaseConfig, i: number): PhaseIssue | null {
  const invalid = (format: MatchFormat | null | undefined) =>
    Boolean(format) && !isValidMatchFormat(format?.type, format?.value);
  if (invalid(phase.matchFormat)) return issue("INVALID_PHASE_MATCH_FORMAT", i, "matchFormat");
  if (invalid(phase.finalFormat)) return issue("INVALID_PHASE_FINAL_FORMAT", i, "finalFormat");
  return null;
}

/** Poules : jamais en dernier, et deux réglages dans leurs bornes. */
function findGroupPhaseIssue(phase: PhaseConfig, i: number, isLast: boolean): PhaseIssue | null {
  if (isLast) return issue("GROUPS_CANNOT_BE_LAST_PHASE", i, "format");
  if (outOfBounds(phase.groupCount, GROUP_COUNT_BOUNDS)) return issue("INVALID_PHASE_GROUP_COUNT", i, "groupCount");
  if (outOfBounds(phase.groupQualifiers, GROUP_QUALIFIERS_BOUNDS)) {
    return issue("INVALID_PHASE_GROUP_QUALIFIERS", i, "groupQualifiers");
  }
  return null;
}

/** Nombre de rondes d'une suisse, cadences d'une survie. */
function findRoundCountIssue(phase: PhaseConfig, i: number): PhaseIssue | null {
  // Manches SWISS.
  if (phase.format === "SWISS" && roundsOutOfRange(phase.swissTotalRounds, 20)) {
    return issue("INVALID_PHASE_SWISS_ROUNDS", i, "swissTotalRounds");
  }

  // Cadences SURVIE.
  if (phase.format === "SURVIVAL") {
    if (roundsOutOfRange(phase.survivalRoundsBeforeFirstCut, 50)) {
      return issue("INVALID_PHASE_SURVIVAL_ROUNDS", i, "survivalRoundsBeforeFirstCut");
    }
    if (roundsOutOfRange(phase.survivalRoundsPerCut, 50)) {
      return issue("INVALID_PHASE_SURVIVAL_ROUNDS", i, "survivalRoundsPerCut");
    }
  }

  return null;
}

/**
 * Vrai sur une qualification **hors bornes** : COUNT < 1, PERCENT hors 1..99.
 * Un autre mode n'est pas contrôlé ici.
 *
 * Le nombre non fini se refuse en premier : `normalizePhaseConfigs` convertit
 * la saisie par `Number(...)`, qui rend `NaN` sur un texte, et toute
 * comparaison avec `NaN` étant fausse, aucune borne ne l'aurait arrêté.
 */
function qualifierOutOfBounds(phase: PhaseConfig): boolean {
  const value = phase.qualifierValue;
  if (phase.qualifierMode === "COUNT") return !Number.isFinite(value) || value < 1;
  if (phase.qualifierMode === "PERCENT") return !Number.isFinite(value) || value < 1 || value > 99;
  return false;
}

/** Vrai sur un réglage de poules absent, non entier ou hors bornes. */
function outOfBounds(value: number | null | undefined, bounds: { min: number; max: number }): boolean {
  return !Number.isInteger(value) || Number(value) < bounds.min || Number(value) > bounds.max;
}

/** Vrai sur une cadence renseignée qui n'est pas un nombre fini de 1..max. */
function roundsOutOfRange(value: number | null, max: number): boolean {
  return value !== null && (!Number.isFinite(value) || value < 1 || value > max);
}

/**
 * Décroissance stricte des COUNT consécutifs. La **dernière** phase est exclue :
 * sa valeur de qualification n'est jamais lue (elle couronne toujours une seule
 * championne), donc la comparer produirait un refus sur un plan parfaitement
 * valide comme « 64 qualifiées puis finale ».
 */
function findNonDecreasingQualifiers(phases: PhaseConfig[]): PhaseIssue | null {
  for (let i = 0; i + 2 < phases.length; i++) {
    const current = phases[i];
    const next = phases[i + 1];
    // Lue par la règle commune : le formulaire garde sous des poules la
    // qualification du format qu'elles ont remplacé.
    const target = phaseQualification(current);
    const nextTarget = phaseQualification(next);
    if (
      target.qualifierMode === "COUNT" &&
      nextTarget.qualifierMode === "COUNT" &&
      target.qualifierValue <= nextTarget.qualifierValue
    ) {
      // Des poules n'ont pas de champ « qualifiées au total » : leur nombre le fixe.
      return issue("NON_DECREASING_PHASE_QUALIFIERS", i + 1, next.format === "GROUPS" ? "groupCount" : "qualifierValue");
    }
  }
  return null;
}

/**
 * Valide une liste de configurations de phases : le code du premier défaut
 * (voir `findPhaseIssue`), ou `null` si le plan est valide.
 */
export function validatePhases(phases: PhaseConfig[]): string | null {
  return findPhaseIssue(phases)?.code ?? null;
}

/**
 * Première phase dont une poule dépasserait {@link GROUP_SIZE_MAX}, tournoi
 * plein. À part de {@link findPhaseIssue} : elle seule dépend de la capacité.
 */
export function findOversizedGroups(maxTeams: number, phases: PhaseConfig[]): PhaseIssue | null {
  const oversized = resolvePhasePlan(maxTeams, phases).findIndex(
    (phase) =>
      phase.format === "GROUPS" &&
      !phase.skipped &&
      largestGroupSize(phase.entrants, phase.groupCount ?? 1, phase.groupQualifiers ?? 1) > GROUP_SIZE_MAX,
  );
  return oversized === -1 ? null : issue("PHASE_GROUP_TOO_LARGE", oversized, "groupCount");
}

/** Ce qu'il faut du tournoi pour juger son plan de phases dans son ensemble. */
export type PhasePlanContext = { maxTeams: number; launchPhase: boolean; refereeScheduling: boolean };

/**
 * La phase de lancement sans horaires posés par l'arbitrage ouvrirait d'un coup
 * tous les rounds de poule, tous créés au départ, et la même équipe serait
 * attendue dans trois salons à la fois (`docs/features/GROUP_STAGE.md`).
 */
export function launchPhaseNeedsScheduling(
  phases: readonly { format: string }[] | null | undefined,
  context: Pick<PhasePlanContext, "launchPhase" | "refereeScheduling">,
): boolean {
  return context.launchPhase && !context.refereeScheduling && hasGroupPhase(phases);
}

/**
 * Contrôle complet d'un plan normalisé, création et édition : le plan lui-même,
 * la taille des poules tournoi plein, puis la phase de lancement.
 */
export function phasePlanError(phases: PhaseConfig[], context: PhasePlanContext): string | null {
  const code = validatePhases(phases) ?? findOversizedGroups(context.maxTeams, phases)?.code ?? null;
  if (code !== null) return code;
  return launchPhaseNeedsScheduling(phases, context) ? "LAUNCH_PHASE_NEEDS_SCHEDULING" : null;
}

/** Le plan a-t-il une phase de poules ? (phase de lancement, dates butoir) */
export function hasGroupPhase(phases: readonly { format: string }[] | null | undefined): boolean {
  return phases?.some((phase) => phase.format === "GROUPS") ?? false;
}

/**
 * Génère des descriptions FRANÇAIS lisibles d'un plan de phases.
 *
 * Exemples :
 * - "Phase 1 — Ronde suisse : 128 équipes → 64 qualifiées"
 * - "Phase 2 — Survie : ignorée (effectif déjà ≤ 1)"
 * - "Phase 3 — Finale — Double : 8 équipes"
 *
 * @param plan Phases résolues (résultat de {@link resolvePhasePlan}).
 * @returns Tableau de descriptions, une par phase.
 */
export function describePhasePlan(plan: ResolvedPhase[]): string[] {
  const formatName = (format: PhaseFormat): string => {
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
    }
  };

  const teamsText = (count: number) => `${count} équipe${count > 1 ? "s" : ""}`;
  const groupPart = (phase: ResolvedPhase): string => {
    if (phase.format !== "GROUPS") return "";
    const groups = resolveGroupCount(phase.entrants, phase.groupCount ?? 1, phase.groupQualifiers ?? 1);
    return ` en ${groups} poule${groups > 1 ? "s" : ""}`;
  };

  return plan.map((phase, idx) => {
    const phaseLabel = `Phase ${phase.position}`;

    if (phase.skipped) {
      let reason = "";
      if (phase.skipReason === "TOO_FEW_TEAMS") {
        reason = "effectif insuffisant";
      } else if (phase.skipReason === "NO_CUT") {
        reason = "pas d'élimination";
      }
      return `${phaseLabel} — ${formatName(phase.format)} : ${teamsText(phase.entrants)} — ignorée (${reason})`;
    }

    const isLast = idx === plan.length - 1;
    const phaseTitle = isLast ? "Finale" : null;
    const formatStr = formatName(phase.format);
    const titlePart = phaseTitle ? ` — ${phaseTitle}` : "";

    if (isLast) {
      return `${phaseLabel}${titlePart} — ${formatStr} : ${teamsText(phase.entrants)}`;
    }

    return `${phaseLabel} — ${formatStr} : ${teamsText(phase.entrants)}${groupPart(phase)} → ${phase.qualifiers} qualifiée${phase.qualifiers > 1 ? "s" : ""}`;
  });
}
