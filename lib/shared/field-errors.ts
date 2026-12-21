/**
 * Erreurs de saisie rattachées à leur champ (WCAG 3.3.1 / 3.3.3).
 *
 * Toute erreur du site passe par une notification — c'est la convention, et
 * elle reste. Mais une notification ne dit pas **où** est la faute : un lecteur
 * d'écran entend « Ce pseudo est déjà pris », puis retrouve un formulaire dont
 * aucun champ ne se signale, et doit deviner lequel reprendre. Le refus est donc
 * aussi posé sur le champ fautif : `aria-invalid="true"`, et un
 * `aria-describedby` qui lit la phrase du refus **puis** l'aide existante (la
 * règle à respecter). Le focus y est ramené, si bien que la consigne et
 * l'endroit arrivent ensemble.
 *
 * La phrase n'est **pas** réécrite sous le champ : elle vit dans un texte réservé
 * aux technologies d'assistance (`FieldErrorText`). Le voyant a la notification
 * et le liseré rouge du champ, et l'interface ne gagne aucun second message.
 *
 * Ce module est pur : il dit **quel champ** un code désigne, et quels attributs
 * poser. L'état (le champ fautif du moment, le focus) vit dans
 * `lib/shared/hooks/useFieldErrors.ts`.
 */

import { TEAM_NAME_ALREADY_USED, INVALID_TEAM_NAME } from "@/lib/shared/team-name";
import { TEAM_TAG_ALREADY_USED } from "@/lib/shared/team-tag";

/**
 * Table « code de refus → champ » d'un formulaire.
 *
 * Un code absent n'est rattaché à rien — c'est le cas de tous les refus qui ne
 * tiennent pas à une saisie (session expirée, réseau, droits) : aucun champ n'y
 * peut rien, et en marquer un enverrait corriger ce qui est juste.
 */
export type FieldErrorMap<F extends string> = Readonly<Partial<Record<string, F>>>;

/** Champ désigné par un code de refus, ou `null` s'il n'en désigne aucun. */
export function fieldForError<F extends string>(
  code: string | null | undefined,
  map: FieldErrorMap<F>,
): F | null {
  if (!code) return null;
  // `hasOwn` et non un simple accès : un code comme `constructor` ou `toString`
  // lirait sinon une propriété héritée de `Object.prototype`.
  return Object.hasOwn(map, code) ? (map[code] ?? null) : null;
}

/** Champ signalé, et la phrase du refus qui le vise. */
export type FlaggedField<F extends string> = { field: F; message: string };

/**
 * Signalement qu'un refus produit : le champ qu'il désigne, ou `null` — et
 * `null` **efface** le signalement précédent, qui décrivait un envoi qui n'est
 * plus le dernier.
 */
export function flagFromCode<F extends string>(
  code: string | null | undefined,
  message: string,
  map: FieldErrorMap<F>,
): FlaggedField<F> | null {
  const field = fieldForError(code, map);
  return field ? { field, message } : null;
}

/**
 * Signalement après une levée : `field` omis lève tout ; donné, il ne lève que
 * ce champ — saisir dans le nom n'efface pas le refus qui vise le sigle.
 */
export function clearFlag<F extends string>(
  current: FlaggedField<F> | null,
  field?: F,
): FlaggedField<F> | null {
  if (!current) return null;
  if (field !== undefined && current.field !== field) return current;
  return null;
}

/** Identifiant du texte d'erreur rattaché à un champ. */
export function fieldErrorId(fieldId: string): string {
  return `${fieldId}-error`;
}

/**
 * Valeur d'`aria-describedby` : les identifiants donnés, dans l'ordre, sans
 * doublon ni vide. `undefined` quand il n'en reste aucun — un attribut vide
 * ne décrirait rien et encombrerait l'arbre d'accessibilité.
 */
export function describedBy(...ids: ReadonlyArray<string | null | undefined | false>): string | undefined {
  const kept: string[] = [];
  for (const id of ids) {
    if (!id) continue;
    for (const part of id.split(/\s+/)) {
      if (part && !kept.includes(part)) kept.push(part);
    }
  }
  return kept.length > 0 ? kept.join(" ") : undefined;
}

export type FieldAria = {
  "aria-invalid"?: true;
  "aria-describedby"?: string;
};

/**
 * Attributs ARIA d'un champ.
 *
 * Invalide, le champ est décrit d'abord par la phrase du refus, puis par ses
 * aides : c'est l'ordre dans lequel on a besoin de les entendre (ce qui ne va
 * pas, puis la règle). Valide, il garde ses seules aides, et `aria-invalid`
 * est **absent** plutôt qu'à `false` — un champ n'est pas « valide » tant
 * qu'on ne l'a pas contrôlé, il est seulement non signalé.
 */
export function fieldAria(
  fieldId: string,
  invalid: boolean,
  ...helpIds: ReadonlyArray<string | null | undefined | false>
): FieldAria {
  const describedby = describedBy(invalid && fieldErrorId(fieldId), ...helpIds);
  return {
    ...(invalid ? { "aria-invalid": true as const } : {}),
    ...(describedby ? { "aria-describedby": describedby } : {}),
  };
}

/**
 * Premier jalon mal placé d'une suite qui doit rester chronologique : illisible,
 * ou antérieur au précédent. `null` si la suite est en ordre.
 *
 * Le serveur ne rend qu'un code pour les quatre dates d'un tournoi
 * (`INVALID_DATES`, `INVALID_DATE_ORDER`) : c'est cette lecture qui en tire le
 * champ à reprendre, sur les valeurs que le formulaire vient d'envoyer. Même
 * comparaison que `parseTournamentDates` (égalité permise), pour ne jamais
 * désigner un champ que le serveur accepte.
 */
export function firstMisplacedDate<F extends string>(
  dates: ReadonlyArray<readonly [F, string]>,
): F | null {
  let previous: number | null = null;
  for (const [field, raw] of dates) {
    const time = new Date(raw).getTime();
    if (Number.isNaN(time)) return field;
    if (previous !== null && time < previous) return field;
    previous = time;
  }
  return null;
}

/**
 * Attribut posé sur un champ **le temps** que le rattachement d'un refus y
 * ramène le focus (`focusFlaggedField`).
 *
 * Un contrôle qui réagit à son focus — la liste de pseudos s'ouvre dès qu'on
 * entre dans le champ — le lit pour ne pas confondre ce retour avec un geste
 * du joueur : sinon, le lecteur d'écran entendrait s'ouvrir des suggestions
 * par-dessus la phrase du refus, qui est pourtant ce qu'il est venu chercher.
 */
export const FIELD_ERROR_FOCUS_ATTRIBUTE = "data-field-error-focus";

/** Ce focus vient-il du rattachement d'un refus, et non du joueur ? */
export function isFieldErrorFocus(element: Element | null | undefined): boolean {
  return element?.hasAttribute(FIELD_ERROR_FOCUS_ATTRIBUTE) ?? false;
}

/**
 * Ramène le focus sur un champ signalé, marqué pendant l'appel.
 *
 * `focus()` déclenche ses évènements **pendant** l'appel (React les écoute par
 * `focusin`, synchrone lui aussi) : la marque est donc lisible par le
 * gestionnaire, et retirée juste après — le prochain focus, celui du joueur,
 * n'en porte aucune.
 */
export function focusFlaggedField(element: HTMLElement | null | undefined): void {
  if (!element) return;
  element.setAttribute(FIELD_ERROR_FOCUS_ATTRIBUTE, "");
  try {
    element.focus();
  } finally {
    element.removeAttribute(FIELD_ERROR_FOCUS_ATTRIBUTE);
  }
}

// ── Tables des formulaires ────────────────────────────────────────────────

/** Identité d'une équipe : création, équipe fantôme, fiche en mode gestion. */
export type TeamIdentityField = "name" | "tag";

export const TEAM_IDENTITY_FIELD_ERRORS: FieldErrorMap<TeamIdentityField> = {
  [INVALID_TEAM_NAME]: "name",
  [TEAM_NAME_ALREADY_USED]: "name",
  TEAM_TAG_TOO_SHORT: "tag",
  TEAM_TAG_TOO_LONG: "tag",
  TEAM_TAG_NOT_ALPHANUMERIC: "tag",
  [TEAM_TAG_ALREADY_USED]: "tag",
};

/** Création d'une équipe (`/equipes/creer`) : l'identité, plus la case des conditions. */
export type TeamCreationField = TeamIdentityField | "terms";

export const TEAM_CREATION_FIELD_ERRORS: FieldErrorMap<TeamCreationField> = {
  ...TEAM_IDENTITY_FIELD_ERRORS,
  TERMS_REQUIRED: "terms",
  // Page chargée avant une nouvelle version : la case est à recocher après rechargement.
  TERMS_VERSION_MISMATCH: "terms",
};

/** Profil du joueur (`/profil`). */
export type ProfileField = "pseudo" | "battletag" | "discord";

export const PROFILE_FIELD_ERRORS: FieldErrorMap<ProfileField> = {
  INVALID_PSEUDO: "pseudo",
  PSEUDO_EMPTY: "pseudo",
  PSEUDO_TOO_LONG: "pseudo",
  PSEUDO_ALREADY_USED: "pseudo",
  INVALID_OVERWATCH_BATTLETAG: "battletag",
  BATTLETAG_LOCKED: "battletag",
  INVALID_DISCORD_PSEUDO: "discord",
  DISCORD_TAG_LOCKED: "discord",
};

/**
 * Ses propres rôles de plateforme (`/profil`, ADMIN-SELF-ROLES) : le refus de
 * se retirer l'administration désigne la case « Administrateur ».
 */
export type SelfRolesField = "admin";

export const SELF_ROLES_FIELD_ERRORS: FieldErrorMap<SelfRolesField> = {
  CANNOT_REMOVE_OWN_ADMIN: "admin",
};

/**
 * Connexion par code Discord (`/connexion`). Le pseudo de première connexion
 * n'y figure pas : la route n'en refuse aucun, elle départage elle-même un
 * pseudo déjà pris.
 */
export type LoginField = "handle" | "code";

export const LOGIN_FIELD_ERRORS: FieldErrorMap<LoginField> = {
  INVALID_DISCORD_HANDLE: "handle",
  DISCORD_USER_NOT_FOUND: "handle",
  INVALID_CODE: "code",
  CODE_INVALID_OR_EXPIRED: "code",
};

/**
 * Désignation d'un joueur par son pseudo : invitation dans une équipe et
 * attribution d'une fantôme (`PlayerPseudoCombobox`). Les deux routes rendent
 * les mêmes refus sur le pseudo — personne ne le porte, compte supprimé, joueur
 * déjà dans une équipe ou déjà invité : dans chaque cas, c'est un autre pseudo
 * qu'il faut saisir.
 */
export type PlayerPseudoField = "pseudo";

export const PLAYER_PSEUDO_FIELD_ERRORS: FieldErrorMap<PlayerPseudoField> = {
  MISSING_PSEUDO: "pseudo",
  INVALID_PSEUDO: "pseudo",
  USER_NOT_FOUND: "pseudo",
  USER_ALREADY_IN_TEAM: "pseudo",
  ALREADY_INVITED: "pseudo",
  GHOST_CLAIM_ALREADY_PROPOSED: "pseudo",
  PLAYER_ACCOUNT_DELETED: "pseudo",
};

/**
 * Certification du tag Discord (`DiscordVerificationDialog`). Hors table : les
 * refus du bot (injoignable, délai dépassé — celui-ci peut tenir au tag comme à
 * la charge du bot, la phrase dit les deux) et les plafonds de débit, qu'aucune
 * saisie ne lève.
 */
export type DiscordVerificationField = "handle" | "code";

export const DISCORD_VERIFICATION_FIELD_ERRORS: FieldErrorMap<DiscordVerificationField> = {
  INVALID_DISCORD_HANDLE: "handle",
  DISCORD_USER_NOT_FOUND: "handle",
  DISCORD_ID_MISMATCH: "handle",
  INVALID_CODE: "code",
  CODE_INVALID_OR_EXPIRED: "code",
};

/**
 * Formulaire de tournoi (création et édition). Les deux codes de date ne
 * désignent pas un champ à eux seuls : `DATE_ORDER_CODES` renvoie à
 * `firstMisplacedDate`.
 */
export type TournamentFormField =
  | "name"
  | "maxTeams"
  | "matchFormatValue"
  | "startVisibilityAt"
  | "registrationOpenAt"
  | "registrationCloseAt"
  | "startAt"
  | "enduranceEarlyExit"
  | "launchPhase"
  | "randomSeeding"
  | "mapPointTarget";

export const TOURNAMENT_FIELD_ERRORS: FieldErrorMap<TournamentFormField> = {
  MISSING_NAME: "name",
  NAME_TOO_LONG: "name",
  INVALID_MAX_TEAMS: "maxTeams",
  INVALID_MATCH_FORMAT: "matchFormatValue",
  INVALID_ENDURANCE_EARLY_EXIT: "enduranceEarlyExit",
  INVALID_LAUNCH_PHASE: "launchPhase",
  LAUNCH_PHASE_NEEDS_SCHEDULING: "launchPhase",
  INVALID_RANDOM_SEEDING: "randomSeeding",
  INVALID_MAP_POINT_TARGET: "mapPointTarget",
  MAP_POINTS_LOCKED: "mapPointTarget",
};

/**
 * Date de début d'un match (`MatchScheduleDialog`) : saisie en jour, mois et
 * heure. Un refus du serveur désigne la date entière, rattachée au premier
 * champ, le jour.
 */
export type MatchScheduleField = "day" | "month" | "time";

export const MATCH_SCHEDULE_FIELD_ERRORS: FieldErrorMap<MatchScheduleField> = {
  INVALID_MATCH_START_AT: "day",
  // Refus de lecture du corps (`bodyReadRefusal`) : rattachés au champ de date.
  PAYLOAD_TOO_LARGE: "day",
  UNSUPPORTED_CONTENT_TYPE: "day",
};

/** Refus de date du serveur, rattachés au premier jalon mal placé. */
export const DATE_ORDER_CODES: ReadonlySet<string> = new Set(["INVALID_DATES", "INVALID_DATE_ORDER"]);

/**
 * Erreur qui garde son **code** à côté de la phrase affichée.
 *
 * Les formulaires traduisent le refus avant de le lever (la notification lit
 * `message`) ; sans le code, le `catch` ne saurait plus quel champ il désigne.
 */
export class CodedError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "CodedError";
  }
}

/** Code porté par une erreur levée, s'il y en a un. */
export function errorCode(error: unknown): string | null {
  return error instanceof CodedError ? error.code : null;
}

/** Champs de la date butoir de planification (`ScheduleDeadlineDialog`). */
export type ScheduleDeadlineField = "day" | "hour";

/** Refus de la date butoir : « trop proche » à l'heure, le reste au jour (`SCHEDULE_DEADLINE.md`). */
export const SCHEDULE_DEADLINE_FIELD_ERRORS: FieldErrorMap<ScheduleDeadlineField> = {
  INVALID_SCHEDULE_DEADLINE: "day",
  SCHEDULE_DEADLINE_TOO_SOON: "hour",
  SCHEDULE_DEADLINE_TOO_FAR: "day",
  PAYLOAD_TOO_LARGE: "day",
  UNSUPPORTED_CONTENT_TYPE: "day",
};
