/**
 * Validation d'une saisie de tournoi — création comme édition.
 *
 * Sortie de la route `POST /api/tournaments` pour être partagée avec
 * `PATCH /api/tournaments/[id]/edit`. Sans ce partage, les deux jeux de règles
 * divergent au premier format ajouté : la création accepte ce que l'édition
 * refuse, ou l'inverse.
 *
 * Le module ne connaît pas HTTP : il rend un **code d'erreur**, que l'appelant
 * traduit en statut (`fail(code, 400)`) ou en exception.
 */
import { GROUP_COUNT_BOUNDS, GROUP_QUALIFIERS_BOUNDS, groupPhaseTarget } from "@/lib/shared/group-stage";
import {
  isValidMatchFormat,
  isValidMatchMaxMaps,
  matchMaxMapsNeedsDraws,
  type MatchFormat,
} from "@/lib/shared/match-format";
import { isValidMapPointTarget } from "@/lib/shared/map-points";
import { isParticipantType, type ParticipantType } from "@/lib/shared/participants";
import {
  DEFAULT_REGISTRATION_FILTERS,
  isPlayerRequirement,
  validateRegistrationFilters,
  type RegistrationFilters,
} from "@/lib/shared/registration-filters";
import { DEFAULT_SWISS_POINTS } from "@/lib/shared/swiss";
import type { PhaseConfig } from "@/lib/shared/tournament-phases";
import type { TournamentFormat, TournamentGame } from "@/lib/shared/types";
import { withoutInvisibles } from "@/lib/shared/visible-text";

/** Phase telle qu'envoyée par le client, avant normalisation. */
type RawPhase = {
  format?: string;
  name?: string | null;
  qualifierMode?: string;
  qualifierValue?: number;
  hasThirdPlaceMatch?: boolean;
  swissTotalRounds?: number | null;
  survivalRoundsBeforeFirstCut?: number | null;
  survivalRoundsPerCut?: number | null;
  groupCount?: number | null;
  groupQualifiers?: number | null;
  matchFormat?: unknown;
  finalFormat?: unknown;
};

const PHASE_FORMATS = new Set(["SINGLE", "DOUBLE", "SWISS", "SURVIVAL", "GROUPS"]);

/**
 * Format de match propre à une phase (ou à sa finale), tel qu'envoyé : absent,
 * ou un objet `{ type, value, maxMaps?, drawsAllowed? }`. Les égalités et le
 * plafond ne se jugent que là où ils seront lus : dans des poules.
 */
function isValidPhaseFormat(raw: unknown, withDraws: boolean): boolean {
  if (raw === undefined || raw === null) return true;
  if (typeof raw !== "object") return false;
  const { type, value, maxMaps, drawsAllowed } = raw as Partial<Record<keyof MatchFormat, unknown>>;
  if (!isValidMatchFormat(type, value)) return false;
  if (!withDraws) return true;
  if (drawsAllowed !== undefined && drawsAllowed !== null && typeof drawsAllowed !== "boolean") return false;
  if (maxMaps === undefined || maxMaps === null) return true;
  const format: MatchFormat = { type: type as MatchFormat["type"], value: Number(value), drawsAllowed: drawsAllowed === true };
  return isValidMatchMaxMaps(format, maxMaps) && !matchMaxMapsNeedsDraws(format, maxMaps);
}

/** Réglages de poules d'une phase brute, ou ses deux formats de match, hors bornes. */
function rawPhaseFormatError(phase: RawPhase): string | null {
  const groups = phase.format === "GROUPS";
  if (groups && !withinBounds(phase.groupCount, GROUP_COUNT_BOUNDS)) return "INVALID_PHASE_GROUP_COUNT";
  if (groups && !withinBounds(phase.groupQualifiers, GROUP_QUALIFIERS_BOUNDS)) return "INVALID_PHASE_GROUP_QUALIFIERS";
  if (!isValidPhaseFormat(phase.matchFormat, groups)) return "INVALID_PHASE_MATCH_FORMAT";
  if (!isValidPhaseFormat(phase.finalFormat, false)) return "INVALID_PHASE_FINAL_FORMAT";
  return null;
}

function withinBounds(value: unknown, bounds: { min: number; max: number }): boolean {
  return typeof value === "number" && Number.isInteger(value) && value >= bounds.min && value <= bounds.max;
}

function isPositiveInt(value: unknown): boolean {
  return Number.isInteger(Number(value)) && Number(value) >= 1;
}

/**
 * Valide le tableau de phases reçu du client et renvoie un code d'erreur, ou
 * null si tout est correct.
 *
 * L'ordre des contrôles est significatif : on refuse d'abord ce qui rend la
 * phase illisible (format, cible de qualification), puis la cohérence du plan
 * dans son ensemble, et seulement ensuite les réglages propres à un format. Un
 * plan dont les qualifications montent doit être signalé comme tel même si une
 * cadence de survie manque par ailleurs — c'est l'erreur la plus parlante.
 */
function validateRawPhases(phases: unknown): string | null {
  if (!Array.isArray(phases) || phases.length === 0) return "MISSING_PHASES";

  const raw = phases as RawPhase[];

  if (raw.some((phase) => !phase || !PHASE_FORMATS.has(String(phase.format)))) {
    return "INVALID_PHASE_FORMAT";
  }
  if (raw.at(-1)?.format === "GROUPS") return "GROUPS_CANNOT_BE_LAST_PHASE";
  for (const phase of raw) {
    const formatError = rawPhaseFormatError(phase);
    if (formatError) return formatError;
  }
  // Poules : la cible de qualification est le produit de leurs deux réglages.
  const list = raw.map(
    (phase): RawPhase =>
      phase.format === "GROUPS"
        ? {
            ...phase,
            qualifierMode: "COUNT",
            qualifierValue: groupPhaseTarget(Number(phase.groupCount), Number(phase.groupQualifiers)),
          }
        : phase,
  );
  if (list.some((phase, i) => phase.format === "DOUBLE" && i !== list.length - 1)) {
    return "DOUBLE_MUST_BE_LAST_PHASE";
  }
  if (list.some((phase) => !isValidQualifierValue(phase))) return "INVALID_QUALIFIER_VALUE";
  if (hasNonDecreasingQualifierCounts(list)) return "INVALID_QUALIFIER_COUNT";

  for (const phase of list) {
    const settingsError = rawPhaseSettingsError(phase);
    if (settingsError) return settingsError;
  }

  return null;
}

/** Cible de qualification lisible : pourcentage entier de 1 à 100, ou nombre ≥ 1. */
function isValidQualifierValue(phase: RawPhase): boolean {
  const value = Number(phase.qualifierValue);
  if (phase.qualifierMode === "PERCENT") {
    return Number.isInteger(value) && value >= 1 && value <= 100;
  }
  return isPositiveInt(value);
}

function hasNonDecreasingQualifierCounts(list: readonly RawPhase[]): boolean {
  // Décroissance stricte des COUNT consécutifs, sur les seules phases
  // non-terminales : la **dernière** phase couronne toujours une seule
  // championne (sa valeur de qualification n'est jamais lue, voir
  // `resolvePhasePlan`), la comparer produirait un refus sur un plan pourtant
  // valide (« 64 qualifiées puis finale »). Le pourcentage n'entre pas dans la
  // comparaison : il s'applique à l'effectif de la phase, qui rétrécit d'une
  // phase à l'autre, si bien qu'une hausse de pourcentage ne dit rien du
  // nombre absolu de qualifiées (80 % d'un effectif déjà réduit de moitié
  // qualifie moins d'équipes que 50 % de l'effectif de départ). Borne et règle
  // reprises de `validatePhases` (`lib/shared/tournament-phases.ts`) : les
  // deux contrôles doivent rester identiques.
  for (let i = 0; i + 2 < list.length; i += 1) {
    const current = list[i];
    const next = list[i + 1];
    if (
      current.qualifierMode === "COUNT" &&
      next.qualifierMode === "COUNT" &&
      Number(current.qualifierValue) <= Number(next.qualifierValue)
    ) {
      return true;
    }
  }
  return false;
}

/** Réglages propres au format d'une phase (cadence de survie, rondes suisses). */
function rawPhaseSettingsError(phase: RawPhase): string | null {
  if (phase.format === "SURVIVAL") {
    if (!isPositiveInt(phase.survivalRoundsPerCut)) return "INVALID_SURVIVAL_ROUNDS";
    if (
      phase.survivalRoundsBeforeFirstCut !== undefined &&
      phase.survivalRoundsBeforeFirstCut !== null &&
      !isPositiveInt(phase.survivalRoundsBeforeFirstCut)
    ) {
      return "INVALID_SURVIVAL_ROUNDS";
    }
  }
  if (phase.format === "SWISS" && !isPositiveInt(phase.swissTotalRounds)) {
    return "INVALID_SWISS_ROUNDS";
  }
  return null;
}

/**
 * Codes d'erreur relatifs aux phases (format MULTI), toutes origines
 * confondues : le contrôle « ami » de {@link validateRawPhases} (repris ici)
 * et le contrôle strict de `validatePhases` (`lib/shared/tournament-phases.ts`),
 * appliqué plus tard par `createTournament` sur le plan normalisé. Le `catch`
 * de la route les traite indifféremment comme des 400.
 */
export const PHASE_ERROR_CODES: ReadonlySet<string> = new Set([
  "MISSING_PHASES",
  "INVALID_PHASE_FORMAT",
  "DOUBLE_MUST_BE_LAST_PHASE",
  "INVALID_QUALIFIER_VALUE",
  "INVALID_QUALIFIER_COUNT",
  "INVALID_SURVIVAL_ROUNDS",
  "INVALID_SWISS_ROUNDS",
  "INVALID_PHASE_COUNT",
  "INVALID_PHASE_POSITIONS",
  "INVALID_PHASE_QUALIFIER",
  "NON_DECREASING_PHASE_QUALIFIERS",
  "INVALID_PHASE_SWISS_ROUNDS",
  "INVALID_PHASE_SURVIVAL_ROUNDS",
  "GROUPS_CANNOT_BE_LAST_PHASE",
  "INVALID_PHASE_GROUP_COUNT",
  "INVALID_PHASE_GROUP_QUALIFIERS",
  "PHASE_GROUP_TOO_LARGE",
  "INVALID_PHASE_MATCH_FORMAT",
  "INVALID_PHASE_FINAL_FORMAT",
  "LAUNCH_PHASE_NEEDS_SCHEDULING",
]);

export type TournamentInputBody = {
  name?: string;
  description?: string | null;
  format?: TournamentFormat;
  game?: TournamentGame;
  participantType?: ParticipantType;
  maxTeams?: number;
  hasThirdPlaceMatch?: boolean;
  survivalRoundsBeforeFirstCut?: number;
  survivalRoundsPerCut?: number;
  phases?: unknown;
  swissTotalRounds?: number;
  swissPointsWin?: number;
  swissPointsDraw?: number;
  swissPointsLoss?: number;
  endurancePoints?: number;
  enduranceWinDelta?: number;
  enduranceLossDelta?: number;
  endurancePlayoffSize?: number;
  enduranceMaxRounds?: number;
  /** Sortie « hors course » anticipée (BG Survie) ; absente = option éteinte. */
  enduranceEarlyExit?: boolean | null;
  matchFormatType?: string | null;
  matchFormatValue?: number | null;
  matchFormatMaxMaps?: number | null;
  matchFormatDraws?: boolean | null;
  endurancePlayoffFormatType?: string | null;
  endurancePlayoffFormatValue?: number | null;
  /** Conditions d'inscription ; absentes = les défauts du module partagé. */
  registrationDiscordRequirement?: string | null;
  registrationBlizzardRequirement?: string | null;
  registrationMinPlayers?: number | null;
  /** Matchs planifiés par l'arbitrage ; absent = option éteinte. */
  refereeScheduling?: boolean | null;
  /** Phase de lancement des matchs ; absente = option éteinte (le défaut). */
  launchPhase?: boolean | null;
  /** Tirage au sort de l'ordre de départ (`docs/features/RANDOM_SEEDING.md`) ; absent = éteint. */
  randomSeeding?: boolean | null;
  /** Salons vocaux d'équipe (`docs/features/MATCH_VOICE.md`) ; absent = éteint. */
  teamVoiceChannels?: boolean | null;
  /** Check-in des matchs (`docs/features/MATCH_CHECK_IN_SETTING.md`) ; absent = allumé. */
  matchCheckIn?: boolean | null;
  /**
   * Format Duel / Arcade (`docs/features/DUEL_ARCADE.md`) : points qui gagnent
   * une carte ; absent ou `null` = format éteint.
   */
  mapPointTarget?: number | null;
};

export type ValidatedTournamentInput = {
  name: string;
  description: string | null;
  format: TournamentFormat;
  game: TournamentGame;
  participantType: ParticipantType;
  maxTeams: number;
  hasThirdPlaceMatch: boolean;
  survivalRoundsBeforeFirstCut: number | null;
  survivalRoundsPerCut: number | null;
  swissTotalRounds: number | null;
  swissPointsWin: number | null;
  swissPointsDraw: number | null;
  swissPointsLoss: number | null;
  endurancePoints: number | null;
  enduranceWinDelta: number | null;
  enduranceLossDelta: number | null;
  endurancePlayoffSize: number | null;
  enduranceMaxRounds: number | null;
  /**
   * Sortie « hors course » anticipée — BG Survie seulement, `false` ailleurs
   * (`EnduranceConfig.earlyExit`).
   */
  enduranceEarlyExit: boolean;
  matchFormat: MatchFormat | null;
  /**
   * Format de l'arbre final en « BlueGenji Survie » (`null` = celui du
   * tournoi). Jamais d'égalité : la qualification peut clore un match sans
   * vainqueur, l'arbre a besoin de savoir qui joue le tour suivant.
   */
  endurancePlayoffFormat: MatchFormat | null;
  /**
   * Phases du format MULTI, **brutes** (telles que reçues du client) : non
   * normalisées — `position`, `name`, `hasThirdPlaceMatch`… peuvent être
   * absents. C'est exactement le type accepté par `normalizePhaseConfigs`
   * (`lib/shared/tournament-phases.ts`), qui doit être appelé — puis
   * `validatePhases` — avant de lire un champ ou d'insérer quoi que ce soit ;
   * `createTournament` s'en charge, `updateTournament` devra faire de même.
   * `null` hors format MULTI.
   */
  phases: readonly Partial<PhaseConfig>[] | null;
  /**
   * Conditions d'inscription. **Jamais `null`** : les colonnes sont `NOT NULL`,
   * et un tournoi sans condition est un tournoi dont les conditions ne refusent
   * rien (`NONE` + un joueur), pas un tournoi dont on ignore les conditions.
   */
  registrationFilters: RegistrationFilters;
  /** Matchs planifiés par l'arbitrage (`lib/shared/match-planning.ts`). */
  refereeScheduling: boolean;
  /** Phase de lancement des matchs — « Prêt », modale (`docs/features/MATCH_LAUNCH.md`). */
  launchPhase: boolean;
  /** Tirage au sort de l'ordre de départ à la clôture des inscriptions (`docs/features/RANDOM_SEEDING.md`). */
  randomSeeding: boolean;
  /** Salons vocaux d'équipe avant chaque match (`docs/features/MATCH_VOICE.md`). */
  teamVoiceChannels: boolean;
  /** Check-in des matchs à H-15 et rappel 10 h (`docs/features/MATCH_CHECK_IN_SETTING.md`). */
  matchCheckIn: boolean;
  /** Points par carte du format Duel / Arcade ; `null` = format éteint. */
  mapPointTarget: number | null;
};

/** Issue d'un contrôle : un code d'erreur, ou la valeur validée. */
type Checked<T> = { error: string } | { value: T };

const TOURNAMENT_FORMATS: ReadonlySet<string> = new Set([
  "SINGLE",
  "DOUBLE",
  "SURVIVAL",
  "SWISS",
  "MULTI",
  "BG_SURVIE",
]);

function isTournamentFormat(format: TournamentFormat | undefined): format is TournamentFormat {
  return TOURNAMENT_FORMATS.has(String(format));
}

/** Longueur maximale du nom d'un tournoi, en caractères : `bg_tournaments.name` est un `VARCHAR(120)`. */
export const TOURNAMENT_NAME_MAX_LENGTH = 120;

export function validateTournamentInput(
  body: TournamentInputBody,
): { error: string } | { value: ValidatedTournamentInput } {
  // Sans invisibles ni commandes de direction (`UNTRUSTED_NAMES.md`) : le nom
  // s'affiche sur l'accueil sans compte et part vers Discord. Sans NFKC : la
  // typographie d'un titre (« ™ », « ½ ») est voulue, et une modification de
  // dates ne doit pas réécrire le nom. Réduit à rien, il est absent.
  const name = typeof body.name === "string" ? withoutInvisibles(body.name) : "";
  if (!name) return { error: "MISSING_NAME" };
  // Compté en points de code, comme la colonne : au-delà, la base lèverait « Data too long ».
  if (Array.from(name).length > TOURNAMENT_NAME_MAX_LENGTH) return { error: "NAME_TOO_LONG" };
  if (!isTournamentFormat(body.format)) return { error: "INVALID_FORMAT" };

  const shapeError = tournamentShapeError(body);
  if (shapeError) return { error: shapeError };

  const maxTeams = Number(body.maxTeams ?? 0);
  if (!Number.isInteger(maxTeams) || maxTeams < 2 || maxTeams > 256) {
    return { error: "INVALID_MAX_TEAMS" };
  }

  const matchFormat = validateMatchFormat(body);
  if ("error" in matchFormat) return matchFormat;
  const endurancePlayoffFormat = validateEndurancePlayoffFormat(body);
  if ("error" in endurancePlayoffFormat) return endurancePlayoffFormat;
  const registration = validateRegistrationSettings(body);
  if ("error" in registration) return registration;
  const survival = validateSurvivalSettings(body);
  if ("error" in survival) return survival;
  const endurance = validateEnduranceSettings(body);
  if ("error" in endurance) return endurance;
  const swiss = validateSwissSettings(body);
  if ("error" in swiss) return swiss;
  const mapPointTarget = validateMapPointTarget(body);
  if ("error" in mapPointTarget) return mapPointTarget;

  return {
    value: {
      name,
      description: body.description ?? null,
      format: body.format,
      game: body.game ?? "OW",
      participantType: body.participantType ?? "TEAM",
      maxTeams,
      // La petite finale n'a de sens qu'en élimination simple : on la neutralise
      // ailleurs plutôt que de la stocker telle quelle. `createTournament`
      // portait seule cette règle, si bien qu'une **édition** basculant un
      // tournoi de `SINGLE` à `DOUBLE` laissait la case cochée en base là où sa
      // création l'aurait mise à zéro : le formulaire la rouvrait cochée au
      // retour vers `SINGLE`, activant une petite finale que personne n'avait
      // redemandée. (`rankEliminationPhase` lit bien la colonne quel que soit le
      // format, mais ne s'en sert que dans sa branche `SINGLE`.)
      hasThirdPlaceMatch: body.format === "SINGLE" && Boolean(body.hasThirdPlaceMatch),
      ...survival.value,
      ...swiss.value,
      ...endurance.value,
      matchFormat: matchFormat.value,
      endurancePlayoffFormat: endurancePlayoffFormat.value,
      registrationFilters: registration.value,
      refereeScheduling: body.refereeScheduling === true,
      launchPhase: body.launchPhase === true,
      randomSeeding: body.randomSeeding === true,
      teamVoiceChannels: body.teamVoiceChannels === true,
      // Allumé sauf refus explicite : le défaut est le comportement d'avant.
      matchCheckIn: body.matchCheckIn !== false,
      mapPointTarget: mapPointTarget.value,
      // Les phases ne concernent que le format MULTI : on ne les transmet pas
      // aux autres formats, même si le client en a envoyé. Voir le
      // commentaire du champ `phases` de `ValidatedTournamentInput` ci-dessus :
      // elles restent brutes ici, à normaliser par l'appelant.
      phases: body.format === "MULTI" ? (body.phases as Partial<PhaseConfig>[]) : null,
    },
  };
}

/** Plan de phases (MULTI), jeu et type de participant. */
function tournamentShapeError(body: TournamentInputBody): string | null {
  if (body.format === "MULTI") {
    const phaseError = validateRawPhases(body.phases);
    if (phaseError) return phaseError;
  }
  if (body.game && body.game !== "OW" && body.game !== "MR") return "INVALID_GAME";
  // Type de participant : équipes (défaut) ou joueurs inscrits individuellement.
  if (body.participantType !== undefined && !isParticipantType(body.participantType)) {
    return "INVALID_PARTICIPANT_TYPE";
  }
  return null;
}

function validateMatchFormat(body: TournamentInputBody): Checked<MatchFormat | null> {
  // Format des matchs (BO5, FT3…) — commun à tous les formats de tournoi.
  // Les deux champs vont ensemble : omettre les deux laisse la saisie libre,
  // n'en envoyer qu'un est une erreur du client plutôt qu'un demi-réglage.
  let matchFormat: MatchFormat | null = null;
  const hasMatchFormatType = body.matchFormatType != null;
  const hasMatchFormatValue = body.matchFormatValue != null;
  if (hasMatchFormatType !== hasMatchFormatValue) {
    return { error: "INVALID_MATCH_FORMAT" };
  }
  if (hasMatchFormatType && hasMatchFormatValue) {
    if (!isValidMatchFormat(body.matchFormatType, body.matchFormatValue)) {
      return { error: "INVALID_MATCH_FORMAT" };
    }
    matchFormat = {
      type: body.matchFormatType as MatchFormat["type"],
      value: Number(body.matchFormatValue),
    };
  }

  // Égalités : réservées à « BlueGenji Survie », dont le capital se compte map
  // par map et absorbe un match nul. Ailleurs, un match sans vainqueur laisse
  // le moteur sans qualifiée à propager.
  //
  // Hors de ce format, le réglage est **neutralisé**, pas refusé — même choix
  // que `hasThirdPlaceMatch` hors `SINGLE`, et pour la même raison : une
  // édition qui bascule le format d'un tournoi ne doit pas échouer sur un
  // réglage que le nouveau format ne relira même pas. `updateTournament`
  // fusionne le patch sur les valeurs courantes, si bien qu'un
  // `PATCH { format: "SINGLE" }` seul aurait sinon été refusé sans qu'aucun
  // champ du corps ne le laisse deviner.
  //
  // Le refus subsiste dans le seul cas où le client se contredit : demander
  // l'égalité sans format de match, alors que c'est lui qui borne la rencontre.
  if (body.matchFormatDraws && body.format === "BG_SURVIE") {
    if (!matchFormat) return { error: "INVALID_MATCH_FORMAT" };
    matchFormat.drawsAllowed = true;
  }

  // Plafond de maps décisives. Il se lit **après** les égalités, et pas par
  // commodité : les deux réglages ne se valident pas séparément — abaisser le
  // plafond, c'est ouvrir la fenêtre du nul, et l'un sans l'autre laisserait des
  // rencontres sans issue légale (`matchMaxMapsNeedsDraws`).
  //
  // Hors d'un format qui propose les égalités, il tombe donc **avec** elles, en
  // silence : même neutralisation qu'au-dessus, même raison — une édition qui
  // bascule le format ne doit pas échouer sur un réglage que le nouveau format
  // ne relit pas, d'autant que le formulaire vient d'en masquer le champ (il ne
  // s'affiche qu'avec la case des égalités). C'est aussi ce que fait
  // `withoutDraws` au repli de l'arbre final.
  //
  // Le refus ne subsiste donc que là où les égalités étaient **offertes et
  // déclinées** : le client se contredit alors pour de bon, et sa rencontre
  // arrivée à égalité n'aurait aucun score enregistrable.
  if (matchFormat && body.matchFormatMaxMaps != null && body.format === "BG_SURVIE") {
    if (!isValidMatchMaxMaps(matchFormat, body.matchFormatMaxMaps)) {
      return { error: "INVALID_MATCH_FORMAT_MAX_MAPS" };
    }
    if (matchMaxMapsNeedsDraws(matchFormat, body.matchFormatMaxMaps)) {
      return { error: "MATCH_FORMAT_MAX_MAPS_REQUIRES_DRAWS" };
    }
    matchFormat.maxMaps = Number(body.matchFormatMaxMaps);
  }
  return { value: matchFormat };
}

function validateEndurancePlayoffFormat(body: TournamentInputBody): Checked<MatchFormat | null> {
  // Format de l'arbre final (BG Survie). Même règle de paire que le format du
  // tournoi ; les égalités n'y sont pas proposées, donc pas non plus lues.
  let endurancePlayoffFormat: MatchFormat | null = null;
  const hasPlayoffType = body.endurancePlayoffFormatType != null;
  const hasPlayoffValue = body.endurancePlayoffFormatValue != null;
  if (hasPlayoffType !== hasPlayoffValue) {
    return { error: "INVALID_ENDURANCE_PLAYOFF_FORMAT" };
  }
  // Même neutralisation hors du mode : c'est un réglage sans objet ailleurs, pas
  // une erreur du client. La **paire incomplète**, elle, en reste une (plus
  // haut) : elle décrit un format à moitié défini, quel que soit le mode.
  if (hasPlayoffType && hasPlayoffValue && body.format === "BG_SURVIE") {
    if (!isValidMatchFormat(body.endurancePlayoffFormatType, body.endurancePlayoffFormatValue)) {
      return { error: "INVALID_ENDURANCE_PLAYOFF_FORMAT" };
    }
    endurancePlayoffFormat = {
      type: body.endurancePlayoffFormatType as MatchFormat["type"],
      value: Number(body.endurancePlayoffFormatValue),
    };
  }
  return { value: endurancePlayoffFormat };
}

function validateRegistrationSettings(body: TournamentInputBody): Checked<RegistrationFilters> {
  // Conditions d'inscription. Contrairement aux réglages de format, elles ne
  // sont **pas** propres à un format : elles portent sur qui a le droit
  // d'entrer, question que les six formats posent à l'identique. Rien n'est donc
  // neutralisé ici.
  //
  // L'effectif minimal reste enregistré sur un tournoi **individuel**, où il ne
  // s'applique pas (`checkRegistrationFilters`) : le neutraliser ferait perdre
  // le réglage au premier aller-retour par `SOLO`, alors qu'il n'a coûté qu'une
  // colonne. Ce qui compte est que personne ne le *lise* en individuel.
  const filterError = validateRegistrationFilters(
    body.registrationDiscordRequirement,
    body.registrationMinPlayers,
    body.registrationBlizzardRequirement,
  );
  if (filterError) return { error: filterError };
  // Un booléen strict : « "false" » ou « 0 » venus d'un client mal écrit ne
  // doivent pas allumer une option qui change tout le déroulement des matchs.
  if (
    body.refereeScheduling !== undefined &&
    body.refereeScheduling !== null &&
    typeof body.refereeScheduling !== "boolean"
  ) {
    return { error: "INVALID_REFEREE_SCHEDULING" };
  }
  if (body.launchPhase !== undefined && body.launchPhase !== null && typeof body.launchPhase !== "boolean") {
    return { error: "INVALID_LAUNCH_PHASE" };
  }
  if (body.randomSeeding !== undefined && body.randomSeeding !== null && typeof body.randomSeeding !== "boolean") {
    return { error: "INVALID_RANDOM_SEEDING" };
  }
  if (
    body.teamVoiceChannels !== undefined &&
    body.teamVoiceChannels !== null &&
    typeof body.teamVoiceChannels !== "boolean"
  ) {
    return { error: "INVALID_TEAM_VOICE_CHANNELS" };
  }
  if (body.matchCheckIn !== undefined && body.matchCheckIn !== null && typeof body.matchCheckIn !== "boolean") {
    return { error: "INVALID_MATCH_CHECK_IN" };
  }
  const registrationFilters: RegistrationFilters = {
    discordRequirement: isPlayerRequirement(body.registrationDiscordRequirement)
      ? body.registrationDiscordRequirement
      : DEFAULT_REGISTRATION_FILTERS.discordRequirement,
    blizzardRequirement: isPlayerRequirement(body.registrationBlizzardRequirement)
      ? body.registrationBlizzardRequirement
      : DEFAULT_REGISTRATION_FILTERS.blizzardRequirement,
    minPlayers:
      body.registrationMinPlayers == null
        ? DEFAULT_REGISTRATION_FILTERS.minPlayers
        : Number(body.registrationMinPlayers),
  };
  return { value: registrationFilters };
}

function validateSurvivalSettings(
  body: TournamentInputBody,
): Checked<Pick<ValidatedTournamentInput, "survivalRoundsPerCut" | "survivalRoundsBeforeFirstCut">> {
  let survivalRoundsPerCut: number | null = null;
  let survivalRoundsBeforeFirstCut: number | null = null;
  if (body.format === "SURVIVAL") {
    survivalRoundsPerCut = Number(body.survivalRoundsPerCut ?? 0);
    if (!Number.isInteger(survivalRoundsPerCut) || survivalRoundsPerCut < 1 || survivalRoundsPerCut > 50) {
      return { error: "INVALID_SURVIVAL_ROUNDS" };
    }
    // Non fourni : la première coupe tombe au bout d'un intervalle standard.
    survivalRoundsBeforeFirstCut = Number(
      body.survivalRoundsBeforeFirstCut ?? survivalRoundsPerCut,
    );
    if (
      !Number.isInteger(survivalRoundsBeforeFirstCut) ||
      survivalRoundsBeforeFirstCut < 1 ||
      survivalRoundsBeforeFirstCut > 50
    ) {
      return { error: "INVALID_SURVIVAL_FIRST_CUT" };
    }
  }
  return { value: { survivalRoundsPerCut, survivalRoundsBeforeFirstCut } };
}

function validateEnduranceSettings(
  body: TournamentInputBody,
): Checked<
  Pick<
    ValidatedTournamentInput,
    | "endurancePoints"
    | "enduranceWinDelta"
    | "enduranceLossDelta"
    | "endurancePlayoffSize"
    | "enduranceMaxRounds"
    | "enduranceEarlyExit"
  >
> {
  // BlueGenji Survie : barème d'endurance. Tout est facultatif — le moteur
  // retombe sur 9 points, ±1 et des play-offs à 8.
  let endurancePoints: number | null = null;
  let enduranceWinDelta: number | null = null;
  let enduranceLossDelta: number | null = null;
  let endurancePlayoffSize: number | null = null;
  // `null` = phase à durée libre : elle s'arrête sur l'effectif, jamais sur le
  // calendrier. C'est le comportement d'origine du mode, et il reste le défaut.
  let enduranceMaxRounds: number | null = null;
  if (body.format === "BG_SURVIE") {
    // Un booléen strict, comme la planification : « "true" » ou « 1 » venus d'un
    // client mal écrit n'allument pas une règle qui sort des équipes du tournoi.
    // Hors BG Survie, ignorée comme le reste du barème (éteinte plus bas).
    if (
      body.enduranceEarlyExit !== undefined &&
      body.enduranceEarlyExit !== null &&
      typeof body.enduranceEarlyExit !== "boolean"
    ) {
      return { error: "INVALID_ENDURANCE_EARLY_EXIT" };
    }
    const settings: [unknown, number, number, (v: number) => void][] = [
      [body.endurancePoints, 1, 99, (v) => (endurancePoints = v)],
      [body.enduranceWinDelta, 1, 20, (v) => (enduranceWinDelta = v)],
      [body.enduranceLossDelta, 1, 20, (v) => (enduranceLossDelta = v)],
      [body.endurancePlayoffSize, 2, 32, (v) => (endurancePlayoffSize = v)],
      [body.enduranceMaxRounds, 1, 50, (v) => (enduranceMaxRounds = v)],
    ];

    for (const [raw, min, max, assign] of settings) {
      if (raw == null) continue;
      const value = Number(raw);
      if (!Number.isInteger(value) || value < min || value > max) {
        return { error: "INVALID_ENDURANCE_SETTINGS" };
      }
      assign(value);
    }
  }
  return {
    value: {
      endurancePoints,
      enduranceWinDelta,
      enduranceLossDelta,
      endurancePlayoffSize,
      enduranceMaxRounds,
      // Hors BG Survie, l'option ne veut rien dire : elle est éteinte.
      enduranceEarlyExit: body.format === "BG_SURVIE" && body.enduranceEarlyExit === true,
    },
  };
}

/** Format Duel / Arcade : un entier de 1 à 99, ou rien (format éteint). */
function validateMapPointTarget(body: TournamentInputBody): Checked<number | null> {
  const target = body.mapPointTarget ?? null;
  if (target !== null && !isValidMapPointTarget(target)) return { error: "INVALID_MAP_POINT_TARGET" };
  return { value: target };
}

function validateSwissSettings(
  body: TournamentInputBody,
): Checked<
  Pick<ValidatedTournamentInput, "swissTotalRounds" | "swissPointsWin" | "swissPointsDraw" | "swissPointsLoss">
> {
  // Ronde suisse : nombre de rondes et barème. `null` laisse le moteur retomber
  // sur la recommandation ⌈log₂(N)⌉ + 1, calculée au démarrage sur l'effectif
  // réellement inscrit plutôt que sur la capacité annoncée.
  let swissTotalRounds: number | null = null;
  let swissPointsWin: number | null = null;
  let swissPointsDraw: number | null = null;
  let swissPointsLoss: number | null = null;
  const settings = () => ({ swissTotalRounds, swissPointsWin, swissPointsDraw, swissPointsLoss });
  if (body.format !== "SWISS") return { value: settings() };

  if (body.swissTotalRounds != null) {
    swissTotalRounds = Number(body.swissTotalRounds);
    if (!Number.isInteger(swissTotalRounds) || swissTotalRounds < 1 || swissTotalRounds > 20) {
      return { error: "INVALID_SWISS_ROUNDS" };
    }
  }

  const points: [number | undefined, number, (v: number | null) => void][] = [
    [body.swissPointsWin, DEFAULT_SWISS_POINTS.win, (v) => (swissPointsWin = v)],
    [body.swissPointsDraw, DEFAULT_SWISS_POINTS.draw, (v) => (swissPointsDraw = v)],
    [body.swissPointsLoss, DEFAULT_SWISS_POINTS.loss, (v) => (swissPointsLoss = v)],
  ];

  // Valeurs **effectives** : un champ omis n'est pas « pas de contrainte »,
  // c'est le défaut que `createTournament` appliquera derrière. Valider les
  // valeurs brutes laissait passer `{swissPointsWin: 0}` seul, qui produit
  // un barème victoire = défaite = 0.
  const effective: number[] = [];
  for (const [raw, fallback, assign] of points) {
    if (raw == null) {
      effective.push(fallback);
      assign(null);
      continue;
    }
    const value = Number(raw);
    if (!Number.isInteger(value) || value < 0 || value > 99) {
      return { error: "INVALID_SWISS_POINTS" };
    }
    effective.push(value);
    assign(value);
  }

  const [win, draw, loss] = effective;
  // Le barème doit rester monotone : un nul ne peut pas rapporter plus
  // qu'une victoire ni moins qu'une défaite, et une victoire doit valoir
  // strictement plus qu'une défaite. Sinon le classement — et donc les
  // appariements par groupe de points — n'a plus de sens.
  if (win <= loss || draw > win || draw < loss) {
    return { error: "INVALID_SWISS_POINTS" };
  }
  return { value: settings() };
}

/** Les quatre jalons d'un tournoi, en ISO. */
export type TournamentDateStrings = {
  startVisibilityAt: string;
  registrationOpenAt: string;
  registrationCloseAt: string;
  startAt: string;
};

/** Les mêmes, une fois analysés. */
export type TournamentDates = Record<keyof TournamentDateStrings, Date>;

export type DateOrderError = "INVALID_DATES" | "INVALID_DATE_ORDER";

/**
 * Analyse les quatre jalons **et** vérifie leur ordre chronologique.
 *
 * Rend les `Date` construites au passage : l'appelant qui va les insérer n'a pas
 * à les reconstruire, ce que faisait `createTournament` — quatre `new Date` sur
 * des chaînes que cette fonction venait d'analyser, avec le risque qu'un jour
 * les deux analyses ne portent plus sur les mêmes valeurs.
 *
 * L'ordre `startVisibilityAt <= registrationOpenAt` n'est pas décoratif : c'est
 * lui qui garantit qu'un tournoi encore invisible est toujours `UPCOMING`, et
 * donc que les routes d'écriture n'ont pas à connaître la visibilité
 * (`docs/features/TOURNAMENT_VISIBILITY_ACCESS.md`).
 */
export function parseTournamentDates(
  dates: TournamentDateStrings,
): { error: DateOrderError; value?: never } | { error?: never; value: TournamentDates } {
  const startVisibilityAt = new Date(dates.startVisibilityAt);
  const registrationOpenAt = new Date(dates.registrationOpenAt);
  const registrationCloseAt = new Date(dates.registrationCloseAt);
  const startAt = new Date(dates.startAt);

  if (
    Number.isNaN(startVisibilityAt.getTime()) ||
    Number.isNaN(registrationOpenAt.getTime()) ||
    Number.isNaN(registrationCloseAt.getTime()) ||
    Number.isNaN(startAt.getTime())
  ) {
    return { error: "INVALID_DATES" };
  }

  if (
    !(
      startVisibilityAt <= registrationOpenAt &&
      registrationOpenAt <= registrationCloseAt &&
      registrationCloseAt <= startAt
    )
  ) {
    return { error: "INVALID_DATE_ORDER" };
  }

  return { value: { startVisibilityAt, registrationOpenAt, registrationCloseAt, startAt } };
}

/**
 * Ordre chronologique des quatre jalons, sans les valeurs analysées.
 *
 * Déplacé depuis `createTournament` pour que l'édition applique la même règle
 * sur les valeurs **résultantes** — champs modifiés et champs conservés mêlés.
 */
export function validateDateOrder(dates: TournamentDateStrings): DateOrderError | null {
  return parseTournamentDates(dates).error ?? null;
}
