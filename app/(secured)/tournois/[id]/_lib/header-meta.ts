import { FORMAT_LABELS, GAME_LABELS } from "@/lib/shared/tournament-labels";
import type { MatchFormat } from "@/lib/shared/match-format";
import { phaseMatchFormat } from "@/lib/shared/match-format-resolution";
import { isSoloTournament } from "@/lib/shared/participants";
import { MIN_PLAYERS_BOUNDS, type RegistrationFilters } from "@/lib/shared/registration-filters";
import { FR_TOURNAMENTS_TEXT, tournamentLabel, type TournamentsText } from "@/lib/shared/tournaments-text";
import {
  FR_TOURNAMENT_PAGE_TEXT,
  matchFormatDescriptionText,
  matchFormatText,
  participantText,
  type TournamentPageText,
} from "@/lib/shared/tournament-page-text";
import type {
  TournamentCard,
  TournamentPhase,
  TournamentState,
} from "@/lib/shared/types";
import { phaseFormatLabel } from "./phases";

/**
 * Identité d'un tournoi, mise en fiche plutôt qu'en guirlande de pastilles.
 *
 * L'en-tête alignait huit pastilles bleues identiques — témoin de flux, jeu,
 * état, format, mode, format de match, effectif, rôle du lecteur — sur une même
 * ligne, sans hiérarchie ni étiquette : on ne savait plus lequel de « Double
 * élim. » et « Tournoi annuel » disait le format (c'était le second, le
 * premier était un doublon fautif d'un `switch` oublié). Chaque fait porte
 * désormais son intitulé, et le doublon disparaît avec {@link FORMAT_LABELS},
 * source unique.
 *
 * Module **pur** : il ne décide que de *ce qui* est affiché et dans quel ordre.
 * Le rendu — grille, dates localisées, jauge d'effectif — vit dans
 * `_components/TournamentHeader.tsx`.
 */

// Les libellés eux-mêmes vivent dans `lib/shared/tournament-labels.ts` : le
// serveur les emploie aussi pour rédiger le journal Discord. Réexportés ici,
// où le reste de l'en-tête (et ses tests) les lit depuis toujours.
export { FORMAT_LABELS, GAME_LABELS };

/**
 * Libellés d'état, et **ton** qui les habille.
 *
 * Aucun n'est rouge : le rouge (`pill-live`) est réservé à ce qui est
 * réellement à l'antenne. Un tournoi « en cours » n'est pas une diffusion — la
 * confusion des trois sens de « live » est justement ce que ces libellés
 * évitent (voir CLAUDE.md).
 *
 * Les tons sont les variantes sémantiques des pastilles (`DESIGN_SYSTEM.md`),
 * les mêmes que les cartes de `/tournois` : `accent` (violet) à venir,
 * `highlight` (rose) inscriptions ouvertes, `info` (glacier) en cours,
 * `success` (turquoise) terminé — aucun état n'est un gris.
 */
export const STATE_META: Record<TournamentState, { label: string; tone: HeaderTone }> = {
  UPCOMING: { label: "Prochainement", tone: "accent" },
  REGISTRATION: { label: "Inscriptions ouvertes", tone: "highlight" },
  RUNNING: { label: "En cours", tone: "info" },
  FINISHED: { label: "Terminé", tone: "success" },
};

export type HeaderTone = "accent" | "highlight" | "info" | "success";

export type HeaderMetaItem = {
  key: string;
  /** Intitulé du fait : c'est lui qui rend la valeur lisible sans deviner. */
  label: string;
  /**
   * Valeur affichable, ou date ISO quand `kind === "date"` — la mise en forme
   * d'une date dépend du fuseau du lecteur, elle n'a rien à faire ici.
   */
  value: string;
  kind: "text" | "count" | "date";
  /** Explication au survol, quand la valeur est une notation (« FT3 »). */
  hint?: string;
  /** Avancement 0–1 d'une jauge sous la valeur (effectif rempli). */
  ratio?: number;
};

/**
 * Les faits de l'en-tête, dans l'ordre de lecture : ce que c'est, comment ça se
 * joue, avec combien de monde, et quand.
 *
 * Les faits absents ne laissent pas de case vide : un tournoi sans format de
 * match, sans petite finale ou sans phase n'affiche rien de ces lignes plutôt
 * qu'un tiret à interpréter.
 */
export function headerMetaItems(
  card: TournamentCard,
  phases: TournamentPhase[] | null,
  currentPhaseId: number | null,
  now: number = Date.now(),
  /** Langue de la page (lot 8a-2) ; sans elle, le français. */
  text: TournamentPageText = FR_TOURNAMENT_PAGE_TEXT,
  /** Libellés de domaine (espace `labels`) dans la même langue. */
  labels: TournamentsText = FR_TOURNAMENTS_TEXT,
): HeaderMetaItem[] {
  const { t } = text;
  const items: HeaderMetaItem[] = [];

  items.push({
    key: "format",
    label: t("header.meta.format"),
    value: tournamentLabel(labels, "format", card.format),
    kind: "text",
  });

  // Repère utile seulement pendant que le tournoi tourne : avant le coup
  // d'envoi, « Phase 0/3 » ne dirait rien, et `current_phase_id` **n'est pas
  // remis à zéro à la clôture** — sans la garde d'état, un multi-phases terminé
  // afficherait pour toujours « Phase en cours 3/3 ».
  if (
    card.format === "MULTI" &&
    card.state === "RUNNING" &&
    phases &&
    phases.length > 0 &&
    currentPhaseId !== null
  ) {
    const index = phases.findIndex((phase) => phase.id === currentPhaseId);
    if (index >= 0) {
      items.push({
        key: "phase",
        label: t("header.meta.currentPhase"),
        value: `${index + 1}/${phases.length}`,
        kind: "count",
      });
    }
  }

  // « Tournoi annuel » est le seul mode à jouer **deux** formats de match : sa
  // qualification peut clore une rencontre sans vainqueur, son arbre final non
  // (`lib/shared/bg-survie/rounds.ts`). Une case unique intitulée « Format des matchs »
  // affirmerait donc du tournoi entier ce qui n'est vrai que de sa première
  // phase — une équipe qui prépare sa demi-finale y lirait le plafond de maps de
  // la qualification, et l'infobulle lui promettrait une égalité impossible.
  //
  // Les deux cases n'apparaissent donc **qu'ensemble**, et le libellé de gauche
  // se précise quand la seconde est là : seul, « Format des matchs » se lit très
  // bien ; à côté d'un « Format des play-offs », il faut qu'il dise laquelle des
  // deux phases il décrit.
  //
  // Même règle pour un multi-phases dont une phase, ou la finale, a son propre
  // format : une case par phase, jamais le format du tournoi pour toutes.
  items.push(...matchFormatItems(card, phases, text));

  if (card.hasThirdPlaceMatch) {
    items.push({
      key: "third-place",
      label: t("header.meta.thirdPlace"),
      value: t("header.meta.thirdPlaceMatch"),
      kind: "text",
    });
  }

  // Un effectif se lit d'un coup d'œil : la jauge dit le remplissage sans avoir
  // à diviser de tête. `maxTeams` nul n'existe pas en base, mais un ratio
  // infini traverserait toute la mise en page — on s'en garde.
  items.push({
    key: "entrants",
    label: participantText(text, card.participantType, "manyParticipating"),
    value: `${card.registeredTeams}/${card.maxTeams}`,
    kind: "count",
    ratio: card.maxTeams > 0 ? Math.min(1, card.registeredTeams / card.maxTeams) : 0,
  });

  // Conditions d'inscription, tant qu'elles peuvent encore servir à quelqu'un :
  // elles ne disent pas comment le tournoi se joue mais qui a le droit d'y
  // entrer, et une fois le plateau lancé plus personne n'entre. Les garder
  // affichées sur un tournoi terminé transformerait une condition d'accès en
  // trait de palmarès.
  if (card.state === "UPCOMING" || card.state === "REGISTRATION") {
    const conditions = registrationConditionsText(
      text,
      card.registrationFilters,
      isSoloTournament(card.participantType),
    );
    if (conditions) {
      items.push({
        key: "registration-conditions",
        label: t("header.meta.conditions"),
        value: conditions,
        kind: "text",
        hint: t("header.meta.conditionsHint"),
      });
    }
  }

  const registration = registrationDateItem(card, now, text);
  if (registration) items.push(registration);

  items.push({
    key: "start",
    label: card.state === "FINISHED" ? t("header.meta.playedOn") : t("header.meta.start"),
    value: card.startAt,
    kind: "date",
  });

  return items;
}

/** Cases « format des matchs » : par phase, sinon celle du tournoi et, à côté, celle des play-offs. */
function matchFormatItems(
  card: TournamentCard,
  phases: TournamentPhase[] | null,
  text: TournamentPageText,
): HeaderMetaItem[] {
  const byPhase = phaseFormatItems(card, phases, text);
  if (byPhase.length > 0) return byPhase;
  const { t } = text;
  const playoffFormat = card.endurancePlayoffFormat;
  const items: HeaderMetaItem[] = [];
  if (card.matchFormat) {
    const label = playoffFormat ? t("header.meta.qualifierFormat") : t("header.meta.matchFormat");
    items.push(formatItem(text, "match-format", label, card.matchFormat));
  }
  if (playoffFormat) {
    items.push(formatItem(text, "playoff-match-format", t("header.meta.playoffFormat"), playoffFormat));
  }
  return items;
}

/** Une case de format : sa notation, et sa phrase d'aide. */
function formatItem(text: TournamentPageText, key: string, label: string, format: MatchFormat | null): HeaderMetaItem {
  return { key, label, value: matchFormatText(text, format), kind: "text", hint: matchFormatDescriptionText(text, format) };
}

/** Format de chaque phase, puis de la finale ; vide quand toutes jouent celui du tournoi. */
function phaseFormatItems(
  card: TournamentCard,
  phases: TournamentPhase[] | null,
  text: TournamentPageText,
): HeaderMetaItem[] {
  if (card.format !== "MULTI" || !phases?.some((phase) => phase.matchFormat || phase.finalFormat)) return [];
  return phases.flatMap((phase) => {
    const name = phase.name || phaseFormatLabel(phase.format, text);
    const own = formatItem(
      text,
      `match-format-${phase.position}`,
      text.t("header.meta.phaseFormat", { phase: name }),
      phaseMatchFormat(phase, card.matchFormat),
    );
    if (!phase.finalFormat) return [own];
    return [own, formatItem(text, `final-format-${phase.position}`, text.t("header.meta.finalFormat"), phase.finalFormat)];
  });
}

/**
 * La date d'inscription qui compte **maintenant** : l'ouverture tant qu'elle est
 * à venir, la clôture ensuite. Une fois le tournoi lancé, plus aucune : elle
 * n'apprendrait rien et pousserait la date de début hors de vue.
 */
function registrationDateItem(card: TournamentCard, now: number, text: TournamentPageText): HeaderMetaItem | null {
  if (card.state === "RUNNING" || card.state === "FINISHED") return null;

  const opensAt = Date.parse(card.registrationOpenAt);

  if (Number.isFinite(opensAt) && now < opensAt) {
    return {
      key: "registration-open",
      label: text.t("header.meta.registrationOpens"),
      value: card.registrationOpenAt,
      kind: "date",
    };
  }

  return {
    key: "registration-close",
    label: text.t("header.meta.registrationCloses"),
    value: card.registrationCloseAt,
    kind: "date",
  };
}

/** Sous-titre d'identité : « Overwatch · Individuel ». */
export function headerIdentityLine(
  card: TournamentCard,
  text: TournamentPageText = FR_TOURNAMENT_PAGE_TEXT,
  labels: TournamentsText = FR_TOURNAMENTS_TEXT,
): string {
  const badge = isSoloTournament(card.participantType) ? text.t("participants.soloBadge") : null;
  return [tournamentLabel(labels, "game", card.game), badge].filter(Boolean).join(" · ");
}

/**
 * Conditions d'inscription en une ligne (`registrationFiltersSummary`, dans la
 * langue de la page ; le français l'égale mot pour mot, testé).
 */
export function registrationConditionsText(
  text: TournamentPageText,
  filters: RegistrationFilters,
  soloEntry = false,
): string | null {
  const { t } = text;
  const parts: string[] = [];
  if (!soloEntry && filters.minPlayers > MIN_PLAYERS_BOUNDS.min) {
    parts.push(t("header.filters.minPlayers", { count: filters.minPlayers }));
  }
  if (filters.discordRequirement === "ANY_PLAYER") {
    parts.push(soloEntry ? t("header.filters.discordSolo") : t("header.filters.discordAny"));
  }
  if (filters.discordRequirement === "ALL_PLAYERS") {
    parts.push(soloEntry ? t("header.filters.discordSolo") : t("header.filters.discordAll"));
  }
  if (filters.blizzardRequirement === "ANY_PLAYER") {
    parts.push(soloEntry ? t("header.filters.blizzardSolo") : t("header.filters.blizzardAny"));
  }
  if (filters.blizzardRequirement === "ALL_PLAYERS") {
    parts.push(soloEntry ? t("header.filters.blizzardSolo") : t("header.filters.blizzardAll"));
  }
  return parts.length === 0 ? null : parts.join(" · ");
}
