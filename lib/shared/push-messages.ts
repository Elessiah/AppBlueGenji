/**
 * Ce que dit chaque notification push — un rédacteur par sujet de
 * `PUSH_TOPICS`, **dans la langue du destinataire** (lot 9-3 : espace
 * `pushMessages`, `bg_users.locale`).
 *
 * Une notification push n'est pas un message Discord raccourci : elle s'affiche
 * sur un écran verrouillé, en deux lignes, parfois sous les yeux d'un autre. Les
 * règles sont donc les mêmes partout :
 *
 * - le **titre** dit l'évènement, le **corps** ce qu'il faut faire ou savoir ;
 * - **aucun pseudo de joueur**, même règle que les journaux Discord
 *   (`lib/shared/log-privacy.ts`) : les noms d'équipe restent, ils sont publics ;
 * - le **lien** est un chemin du site, qui ouvre la page où agir — dans la
 *   langue du destinataire quand la page est traduite (`localeHref`).
 *
 * Chaque rédacteur prend la langue en dernier argument (français par défaut,
 * texte inchangé) ; `notifyUsers` / `notifyStaff` n'acceptent qu'une
 * notification à rédiger par langue (`LocalizedPushContent`). Les messages
 * privés Discord suivent la même langue (`docs/features/BOT_DM_LANGUAGE.md`) ;
 * les messages de salon restent en français (D6).
 *
 * Module pur : chaque rédacteur se teste sans réseau. **Serveur seulement**
 * malgré son dossier : il embarque les deux langues et les catégories des deux
 * `reports.json` — aucun module client ne doit l'atteindre, même par un détour
 * (`tests/lib/shared/push-messages-server-side.test.ts`).
 */
import enPush from "@/messages/en/pushMessages.json";
import frPush from "@/messages/fr/pushMessages.json";
import enReports from "@/messages/en/reports.json";
import enGeti from "@/messages/en/geti.json";
import frGeti from "@/messages/fr/geti.json";
import frReports from "@/messages/fr/reports.json";
import {
  CHECK_IN_INVITE_URL,
  CHECK_IN_OPENS_MINUTES_BEFORE,
  CHECK_IN_REMINDER_KEY,
  FIRST_SCHEDULE,
  formatMatchStart,
  type MatchReminderOffsetKey,
  type ScheduleAnnouncement,
} from "./discord-notifications";
import { isEndurancePlayoffRound, PLAYOFF_ROUND_OFFSET } from "./bg-survie/rounds";
import { CHECK_IN_PATH } from "./discord";
import { matchPageHref, tournamentHref, tournamentMatchHref } from "./match-anchor";
import { reportConcernedHref, type ReportCategory } from "./content-reports";
import { cached } from "./intl-cache";
import { DEFAULT_LOCALE, INTL_LOCALE, localeHref, type Locale } from "./locales";
import { scopedText, type Leaves, type ScopedText } from "./scoped-text";
import { clipPushText, PUSH_BODY_MAX, type PushContent } from "./push-notifications";
import { castReleasedHref, castReleaseReasonKey, type CastReleasedMatch } from "./cast-notices";
import { prodNoticeHref, type ProdNoticeMatch } from "./match-prod";
import { lobbyBriefNames, neutralizeQuotes, type LobbyBriefSide } from "./lobby-brief";
import { visibleText, withoutInvisibles } from "./visible-text";
import { discordQuoted } from "./discord-text";
import { getiCategoryPath } from "./geti/page";
import type { GetiCategory } from "./geti/types";
import { teamInviteNoticePath, type TeamInviteNoticeKind } from "./team-invite-notice";
import { PLANNING_PATH } from "./planning";
import type { DeadlineNotice } from "./schedule-deadline-notices";
import {
  planningNoticeTime,
  type PlanningCastLinkNotice,
  type PlanningNoticeAssignment,
  type PlanningNoticeEntry,
  type PlanningWithdrawalNotice,
  type WithdrawalOutcome,
  withdrawalOutcome,
} from "./planning-notices";

type PushText = ScopedText<Leaves<typeof frPush>>;

const TEXT: Readonly<Record<Locale, PushText>> = { fr: scopedText("fr", frPush), en: scopedText("en", enPush) };
/**
 * Nom saisi (équipe, tournoi) tel qu'une notification le montre : NFKC, sans
 * contrôle, invisible ni commande de direction, espaces resserrés
 * (`visibleText`, `UNTRUSTED_NAMES.md`) — la forme du message privé
 * (`discordInline`). Un nom ancien gardant U+202E retournerait sinon la ligne
 * entière. **Tout** rédacteur passe ses noms par ici.
 */
function shown(name: string): string {
  return visibleText(name);
}

/** {@link shown}, ou `fallback` (« TBD ») pour une place encore vide. */
function shownOr(name: string | null, fallback: string): string {
  return name === null ? fallback : shown(name);
}

const CATEGORY_LABELS: Readonly<Record<Locale, Readonly<Record<ReportCategory, { label: string }>>>> = {
  fr: frReports.categories,
  en: enReports.categories,
};

type MatchSide = {
  tournamentId: number;
  tournamentName: string;
  matchId: number;
  teamName: string;
  opponentName: string;
  /**
   * Tournoi individuel : le nom d'un engagé y **est** le pseudo d'un joueur.
   * La notification dit alors « ton match », sans nommer personne — elle
   * s'affiche sur un écran verrouillé, et la règle ne connaît pas d'exception.
   */
  solo?: boolean;
};

/** « Renards contre Nova », ou « Ton match » quand les engagés sont des joueurs. */
function pairing(side: MatchSide, text: PushText): string {
  return side.solo
    ? text.t("pairingSolo")
    : // Sans contrôle ni commande de direction : un nom ancien gardant U+202E
      // (laissé par `cleanStoredNames`) retournerait sinon la ligne entière.
      text.t("pairing", { team: shown(side.teamName), opponent: shown(side.opponentName) });
}

/** Étiquette d'un match : les notifications d'un même match se remplacent. */
function matchTag(matchId: number): string {
  return `rencontre-${matchId}`;
}

/**
 * Départ d'un match : il entre en lancement (`LOBBY`, les « Prêt » sont
 * attendus) ou il vient d'être lancé sans être passé par là (lancement forcé
 * par l'arbitrage). Même étiquette pour les deux : l'annonce du départ
 * remplace l'appel aux « Prêt » au lieu de s'y empiler.
 */
export function matchStartPush(
  side: MatchSide,
  phase: "LOBBY" | "LAUNCHED",
  locale: Locale = DEFAULT_LOCALE,
  party: "ENTRANT" | "CASTER" = "ENTRANT",
): PushContent {
  const text = TEXT[locale];
  const values = { pairing: pairing(side, text), tournament: shown(side.tournamentName) };
  // Une engagée pas prête à l'échéance perd par forfait (`LAUNCH_FORFEIT.md`) ;
  // un caster, jamais : le match part sans lui.
  let lobbyBody = text.t("matchStart.bodyLobby", values);
  if (party === "CASTER") lobbyBody = text.t("matchStart.bodyLobbyCaster", values);
  else if (side.solo) lobbyBody = text.t("matchStart.bodyLobbySolo", values);
  return {
    title: phase === "LOBBY" ? text.t("matchStart.titleLobby") : text.t("matchStart.titleLaunched"),
    body: phase === "LOBBY" ? lobbyBody : text.t("matchStart.bodyLaunched", values),
    url: localeHref(tournamentMatchHref(side.tournamentId, side.matchId), locale),
    tag: matchTag(side.matchId),
  };
}

/**
 * Brief du salon (`MATCH_LOBBY_BRIEF`, `./lobby-brief`) : les réglages de la
 * partie, vus de l'engagée du destinataire. Aucun BattleTag ni tag Discord ;
 * en tournoi individuel, « toi » et « ton adversaire » plutôt que des pseudos.
 * Sa propre étiquette : il ne remplace pas l'appel aux « Prêt » du même match.
 */
export function lobbyBriefPush(side: LobbyBriefSide, locale: Locale = DEFAULT_LOCALE): PushContent {
  const text = TEXT[locale];
  // Les places et l'ordre des bans du message privé (`lobbyBriefNames`) ; les
  // noms d'équipe entre guillemets, comme dans le message privé : un nom qui
  // contient « · » ne se confond pas avec le séparateur.
  // Sans contrôle ni commande de direction (`shown`) : un nom
  // ancien gardant U+202E retournerait sinon la ligne. En individuel,
  // `lobbyBriefNames` écrit « toi » / « ton adversaire ».
  // Les guillemets d'un nom deviennent des « " » droits : ils ne ferment pas la citation.
  const quote = (name: string) => text.t("lobbyBrief.quoted", { name: neutralizeQuotes(shown(name)) });
  const names = lobbyBriefNames(side, locale, quote);
  // Ni l'appariement ni la manche : gauche et droite nomment déjà les deux
  // engagées ; le « 1er ban » se pose sur le côté que la règle du tournoi
  // désigne (`ROUND_MAPS.md` : la droite, qui n'héberge pas, par défaut), donc
  // aucun nom n'est répété. La carte (texte libre, nettoyée comme les noms)
  // vient en dernier, sans sa ponctuation finale : le gabarit pose son point.
  const values = {
    left: names.left,
    right: names.right,
    // Une carte vide ou faite d'invisibles retombe sur « pas encore fixée ».
    map: (side.firstMap === null ? "" : pushMapName(side.firstMap)) || text.t("lobbyBrief.noMap"),
  };
  const hostBans = side.banFirst === side.hosting;
  const plain = text.t(hostBans ? "lobbyBrief.bodyHostBans" : "lobbyBrief.body", values);
  const withCast = text.t(hostBans ? "lobbyBrief.bodyCastHostBans" : "lobbyBrief.bodyCast", values);
  // Le rappel du tri par rôle cède sa place quand le corps dépasserait la
  // borne : la coupe retirerait sinon la carte sans le dire (le message privé
  // et la page du match portent le rappel).
  const body = side.cast && charCount(withCast) <= PUSH_BODY_MAX ? withCast : plain;
  return {
    title: text.t(side.launched ? "lobbyBrief.titleLaunched" : "lobbyBrief.title"),
    body,
    url: localeHref(matchPageHref(side.tournamentId, side.matchId), locale),
    tag: `${matchTag(side.matchId)}-salon`,
  };
}

/** Carte du push : sans invisible ni ponctuation finale (une carte faite de ponctuation seule reste écrite). */
function pushMapName(map: string): string {
  const shown = withoutInvisibles(map);
  // Boucle plutôt qu'une expression `[…]+$` (retour arrière quadratique).
  let end = shown.length;
  while (end > 0 && TRAILING_MAP_PUNCTUATION.has(shown[end - 1])) end -= 1;
  // Une carte blanche (espaces seuls) n'est pas une carte : le repli « pas encore fixée » la remplace.
  return shown.slice(0, end) || (shown.trim() === "" ? "" : shown);
}

const TRAILING_MAP_PUNCTUATION = new Set([" ", "\t", "\n", "\u00a0", ".", "!", "?", "…", "。"]);

/** Palier d'un rappel (`MATCH_REMINDER_OFFSETS`), par sa clé. */
export type { MatchReminderOffsetKey } from "./discord-notifications";

/**
 * Libellé d'une manche (`matchRoundLabel`, français du journal Discord) dans
 * la langue du texte ; le français égale `matchRoundLabel` (testé).
 */
export function pushRoundLabel(
  bracket: string,
  roundNumber: number,
  locale: Locale = DEFAULT_LOCALE,
  swiss = false,
): string {
  const text = TEXT[locale];
  if (isEndurancePlayoffRound(roundNumber) && bracket !== "THIRD_PLACE") {
    return text.t("round.playoff", { round: roundNumber - PLAYOFF_ROUND_OFFSET + 1 });
  }
  switch (bracket) {
    case "LOWER":
      return text.t("round.lower", { round: roundNumber });
    case "GRAND":
      return text.t("round.grand");
    case "THIRD_PLACE":
      return text.t("round.thirdPlace");
    case "GROUP_TIEBREAK":
      return text.t("round.groupTiebreak", { round: roundNumber });
    default:
      return text.t(swiss ? "round.swiss" : "round.default", { round: roundNumber });
  }
}

const MATCH_START_FORMATS = new Map<Locale, Intl.DateTimeFormat>();

/** Coup d'envoi d'un match, heure de Paris, dans la langue du texte (24 h dans les deux). */
function pushMatchStart(startAt: string | Date, locale: Locale): string {
  if (locale === "fr") return formatMatchStart(startAt);
  const date = startAt instanceof Date ? startAt : new Date(startAt);
  // Un formateur par langue (`cached`) : un balayage de rappels en rédige un par engagé.
  return cached(MATCH_START_FORMATS, locale, (code) =>
    new Intl.DateTimeFormat(INTL_LOCALE[code], {
      weekday: "long",
      day: "numeric",
      month: "long",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
      timeZone: "Europe/Paris",
    }),
  ).format(date);
}

type ScheduledMatchSide = MatchSide & {
  bracket: string;
  roundNumber: number;
  swiss?: boolean;
  startAt: string | Date;
  /**
   * Le rappel porte le check-in (`CHECK_IN_INVITE_URL`) : par défaut, le
   * rappel de 10 h ; aussi l'annonce qui a consommé son palier.
   */
  checkIn?: boolean;
  /** Le salon de check-in est déjà ouvert (coup d'envoi à moins de 15 min) : « déjà ouvert ». */
  checkInOpen?: boolean;
  /**
   * Rencontre vers laquelle mène le lien, quand ce n'est pas `matchId` (qui
   * reste l'étiquette) : la nouvelle rencontre d'une ronde réappariée, ou
   * `null` — la page du tournoi — pour une rencontre supprimée.
   */
  linkMatchId?: number | null;
};

/** Lien d'un avis : la rencontre qui existe, ou la page du tournoi. */
function sideHref(side: ScheduledMatchSide, locale: Locale): string {
  const linked = side.linkMatchId === undefined ? side.matchId : side.linkMatchId;
  return localeHref(tournamentMatchHref(side.tournamentId, linked), locale);
}

export type { ScheduleAnnouncement } from "./discord-notifications";


function announcementTitle(offset: MatchReminderOffsetKey | null, rescheduled: boolean, text: PushText): string {
  if (offset) return text.t("matchReminder.title", { offset: text.t(`matchReminder.offset.${offset}`) });
  return rescheduled ? text.t("matchReminder.titleRescheduled") : text.t("matchReminder.titleScheduled");
}

/** Corps « qui · où · quand », avec l'ancienne date sur une reprogrammation. */
function scheduleBody(
  values: { pairing: string; tournament: string; round: string; startAt: string | Date },
  announcement: ScheduleAnnouncement,
  locale: Locale,
): string {
  const text = TEXT[locale];
  const base = {
    pairing: values.pairing,
    tournament: values.tournament,
    round: values.round,
    start: pushMatchStart(values.startAt, locale),
  };
  const previous = announcement.rescheduled ? announcement.previousStartAt : null;
  return previous
    ? text.t("matchReminder.bodyRescheduled", { ...base, previous: pushMatchStart(previous, locale) })
    : text.t("matchReminder.body", base);
}

/**
 * Rappel d'un match programmé (`offset` : son palier), ou annonce de son
 * horaire (`null`) — « reprogrammé », avec l'ancienne date, quand elle en
 * remplace une autre.
 */
export function matchReminderPush(
  side: ScheduledMatchSide,
  offset: MatchReminderOffsetKey | null,
  locale: Locale = DEFAULT_LOCALE,
  announcement: ScheduleAnnouncement = FIRST_SCHEDULE,
): PushContent {
  const text = TEXT[locale];
  const change = offset ? FIRST_SCHEDULE : announcement;
  const body = scheduleBody(
    {
      pairing: pairing(side, text),
      tournament: shown(side.tournamentName),
      round: pushRoundLabel(side.bracket, side.roundNumber, locale, side.swiss),
      startAt: side.startAt,
    },
    change,
    locale,
  );
  const checkIn = side.checkIn ?? offset === CHECK_IN_REMINDER_KEY;
  return {
    title: announcementTitle(offset, change.rescheduled, text),
    body: checkIn ? withTail(body, checkInText(text, side.checkInOpen === true)) : body,
    // L'adresse écrite dans le texte ne se touche pas : le push du check-in
    // ouvre l'invitation (par le site, seule origine qu'une notification ouvre).
    url: checkIn ? CHECK_IN_PATH : localeHref(tournamentMatchHref(side.tournamentId, side.matchId), locale),
    tag: `${matchTag(side.matchId)}-reminder`,
    // Un rappel remplace l'annonce (ou le rappel 24 h) **en sonnant** : le
    // rappel 10 h porte le check-in, il ne doit pas passer inaperçu.
    ...(offset ? { renotify: true } : {}),
  };
}

/** Un match dont les deux engagées viennent d'être connues (`NEW_MATCH`). */
export type NewMatchSide = MatchSide & {
  bracket: string;
  roundNumber: number;
  swiss?: boolean;
  /** Horaire posé, `null` sinon. */
  startAt: string | Date | null;
};

/**
 * Nouveau match (`NEW_MATCH`, `lib/server/tournaments/new-match-notices.ts`) :
 * une manche s'est jouée et l'adversaire du prochain match est connu. Noms
 * d'équipe seulement ; en tournoi individuel, « Ton match ». Le lien ouvre la
 * page du match, dans la langue du destinataire. Étiquette propre : il ne
 * remplace ni l'appel aux « Prêt », ni l'annonce d'un horaire.
 */
export function newMatchPush(side: NewMatchSide, locale: Locale = DEFAULT_LOCALE): PushContent {
  const text = TEXT[locale];
  const values = {
    pairing: pairing(side, text),
    tournament: shown(side.tournamentName),
    round: pushRoundLabel(side.bracket, side.roundNumber, locale, side.swiss),
  };
  const unscheduledKey = side.solo ? "newMatch.bodyUnscheduledSolo" : "newMatch.bodyUnscheduled";
  const body =
    side.startAt === null
      ? text.t(unscheduledKey, values)
      : text.t("newMatch.body", { ...values, start: pushMatchStart(side.startAt, locale) });
  return {
    title: text.t("newMatch.title"),
    body: clipPushText(body, PUSH_BODY_MAX),
    url: localeHref(matchPageHref(side.tournamentId, side.matchId), locale),
    tag: `${matchTag(side.matchId)}-new`,
  };
}

/**
 * Horaire retiré par l'arbitrage : `side.startAt` porte l'horaire qui ne vaut
 * plus. Même étiquette que l'annonce, qu'il remplace sur l'appareil.
 */
export function matchScheduleClearedPush(side: ScheduledMatchSide, locale: Locale = DEFAULT_LOCALE): PushContent {
  const text = TEXT[locale];
  return {
    title: text.t("matchReminder.titleCleared"),
    body: text.t("matchReminder.bodyCleared", {
      pairing: pairing(side, text),
      tournament: shown(side.tournamentName),
      round: pushRoundLabel(side.bracket, side.roundNumber, locale, side.swiss),
      previous: pushMatchStart(side.startAt, locale),
    }),
    url: sideHref(side, locale),
    tag: `${matchTag(side.matchId)}-reminder`,
  };
}

/**
 * Engagée retirée d'une manche par un changement du tournoi : `side.startAt`
 * porte l'horaire qu'elle avait reçu et qui ne la concerne plus. Même
 * étiquette que l'annonce, qu'il remplace sur l'appareil.
 */
export function matchWithdrawnPush(side: ScheduledMatchSide, locale: Locale = DEFAULT_LOCALE): PushContent {
  const text = TEXT[locale];
  return {
    title: text.t("matchReminder.titleWithdrawn"),
    body: text.t("matchReminder.bodyWithdrawn", {
      pairing: pairing(side, text),
      tournament: shown(side.tournamentName),
      round: pushRoundLabel(side.bracket, side.roundNumber, locale, side.swiss),
      previous: pushMatchStart(side.startAt, locale),
    }),
    url: sideHref(side, locale),
    tag: `${matchTag(side.matchId)}-reminder`,
  };
}

/**
 * Match programmé ou reprogrammé, pour l'arbitrage (`MATCH_SCHEDULED`) — mêmes
 * titre et corps que l'annonce aux joueurs.
 *
 * Les deux engagées sont nommées quand ce sont des équipes ; en tournoi
 * individuel, leurs noms sont des pseudos et la notification dit « Un match »
 * (même règle que pour les joueurs). Une place encore vide se lit « TBD »,
 * comme sur le plateau et au journal.
 */
type StaffScheduleInput = {
  tournamentId: number;
  tournamentName: string;
  matchId: number;
  team1Name: string | null;
  team2Name: string | null;
  solo: boolean;
  bracket: string;
  roundNumber: number;
  swiss?: boolean;
  startAt: string | Date;
  /** Rencontre du lien quand ce n'est pas `matchId` : `null` — la page du tournoi — pour une rencontre supprimée. */
  linkMatchId?: number | null;
};

/** « A contre B » pour l'arbitrage : « Un match » en solo, « TBD » pour une place vide. */
function staffPairing(input: StaffScheduleInput, text: PushText): string {
  const tbd = text.t("matchScheduled.tbd");
  return input.solo
    ? text.t("matchScheduled.pairingSolo")
    : text.t("pairing", { team: shownOr(input.team1Name, tbd), opponent: shownOr(input.team2Name, tbd) });
}

export function matchScheduledStaffPush(
  input: StaffScheduleInput,
  announcement: ScheduleAnnouncement,
  locale: Locale = DEFAULT_LOCALE,
): PushContent {
  const text = TEXT[locale];
  const pairingText = staffPairing(input, text);
  return {
    title: announcementTitle(null, announcement.rescheduled, text),
    body: scheduleBody(
      {
        pairing: pairingText,
        tournament: shown(input.tournamentName),
        round: pushRoundLabel(input.bracket, input.roundNumber, locale, input.swiss),
        startAt: input.startAt,
      },
      announcement,
      locale,
    ),
    url: localeHref(tournamentMatchHref(input.tournamentId, input.matchId), locale),
    // Étiquette distincte de l'annonce aux joueurs : un arbitre engagé dans le
    // match garde les deux, plutôt que de voir sa version joueur (« Ton
    // match ») remplacée par la version arbitre (« Un match »).
    tag: `${matchTag(input.matchId)}-schedule`,
  };
}

/**
 * Horaire retiré, pour l'arbitrage (`MATCH_SCHEDULED`) : `input.startAt` porte
 * l'horaire qui ne vaut plus. Même étiquette que l'avis « programmé » qu'il
 * remplace sur l'appareil.
 */
export function matchScheduleClearedStaffPush(input: StaffScheduleInput, locale: Locale = DEFAULT_LOCALE): PushContent {
  const text = TEXT[locale];
  return {
    title: text.t("matchReminder.titleCleared"),
    body: text.t("matchScheduled.bodyCleared", {
      previous: pushMatchStart(input.startAt, locale),
      pairing: staffPairing(input, text),
      tournament: shown(input.tournamentName),
      round: pushRoundLabel(input.bracket, input.roundNumber, locale, input.swiss),
    }),
    url: localeHref(
      tournamentMatchHref(input.tournamentId, input.linkMatchId === undefined ? input.matchId : input.linkMatchId),
      locale,
    ),
    tag: `${matchTag(input.matchId)}-schedule`,
  };
}

/** Longueur affichée (par caractère, comme la borne du push). */
function charCount(text: string): number {
  return Array.from(text).length;
}

/**
 * `body` suivi de `tail`, dans la borne du corps d'un push : c'est `body` qui
 * se raccourcit — une reprogrammation aux noms longs, suivie de la phrase du
 * check-in, dépasse la borne, et la coupe finale tronquerait l'invitation.
 */
function withTail(body: string, tail: string): string {
  const room = PUSH_BODY_MAX - charCount(tail) - 1;
  return `${clipPushText(body, Math.max(room, 1))} ${tail}`;
}

/**
 * Empreinte courte (FNV-1a 32 bits, base 36) d'une liste d'identifiants :
 * l'étiquette d'un push est bornée à 64 caractères, une liste écrite en
 * entier y serait coupée — et deux programmes au même début confondus.
 */
function idsFingerprint(ids: readonly number[]): string {
  let hash = 0x811c9dc5;
  for (const char of ids.join(",")) {
    hash ^= char.charCodeAt(0);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(36);
}

/** Phrase du check-in : quand le salon ouvre, ou qu'il l'est déjà. */
function checkInText(text: PushText, open: boolean): string {
  return open
    ? text.t("matchReminder.checkInOpen", { invite: CHECK_IN_INVITE_URL })
    : text.t("matchReminder.checkIn", { invite: CHECK_IN_INVITE_URL, minutes: CHECK_IN_OPENS_MINUTES_BEFORE });
}

/** Une manche du programme d'arbitrage (`REFEREE_DIGEST`). */
export type RefereeDigestMatch = {
  matchId: number;
  tournamentId: number;
  tournamentName: string;
  bracket: string;
  roundNumber: number;
  swiss?: boolean;
  team1Name: string;
  team2Name: string;
  solo: boolean;
  startAt: string | Date;
};

/** Lignes du programme poussées au plus : le reste se dit « … et N autres ». */
export const REFEREE_DIGEST_PUSH_LINES = 5;

const DIGEST_TIME_FORMATS = new Map<Locale, Intl.DateTimeFormat>();

/** « mer. 20:00 » / « Wed 20:00 », heure de Paris : le programme tient sur une demi-journée. */
function digestTime(startAt: string | Date, locale: Locale): string {
  const date = startAt instanceof Date ? startAt : new Date(startAt);
  return cached(DIGEST_TIME_FORMATS, locale, (code) =>
    new Intl.DateTimeFormat(INTL_LOCALE[code], {
      weekday: "short",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
      timeZone: "Europe/Paris",
    }),
  ).format(date);
}

/**
 * Programme d'arbitrage (`REFEREE_DIGEST`) : les matchs à venir (ceux des
 * 10 prochaines heures et la marge de regroupement), un par ligne (heure de
 * Paris, affiche, tournoi et manche), dans l'ordre du coup d'envoi, puis une
 * dernière ligne « Heure de Paris » (un arbitre à l'étranger lirait sinon son
 * heure locale ; en dernier, parce qu'une notification repliée ne montre que
 * la première ligne, qui doit être un match). Équipes nommées ; en tournoi individuel, aucun pseudo de
 * joueur (comme partout) : les matchs d'un même créneau, tournoi et manche
 * tiennent en une ligne « 5 matchs » plutôt qu'en cinq lignes identiques
 * « Un match ». Le lien mène au tournoi
 * quand le programme n'en cite qu'un, à la liste des tournois sinon.
 * Le corps garde ses lignes (`clipPushText`) et tient dans `PUSH_BODY_MAX` :
 * les matchs qui n'y entrent pas se disent « … et N autres ».
 * L'étiquette porte une empreinte de toutes les manches citées (bornée à
 * 64 caractères) : un programme suivant, qui en cite d'autres, ne remplace
 * jamais le précédent sur l'appareil.
 */
export function refereeDigestPush(matches: readonly RefereeDigestMatch[], locale: Locale = DEFAULT_LOCALE): PushContent {
  const text = TEXT[locale];
  const tournaments = new Set(matches.map((match) => match.tournamentId));
  const [onlyTournament] = tournaments;
  return {
    title: text.t("refereeDigest.title", { count: matches.length }),
    body: fitDigestBody(digestLines(matches, text, locale), matches.length, text),
    multiline: true,
    url: localeHref(tournaments.size === 1 ? tournamentHref(onlyTournament) : "/tournois", locale),
    tag: `referee-digest-${matches[0]?.matchId ?? 0}-${matches.length}-${idsFingerprint(matches.map((match) => match.matchId))}`,
  };
}

/** Une ligne du programme mise en forme, et le nombre de matchs qu'elle dit. */
type DigestLine = { text: string; count: number };

/**
 * Lignes du programme : une par match ; en solo, une par créneau, tournoi et
 * manche (suites). Au-delà des lignes affichables, rien n'est mis en forme : le
 * reste ne se dit qu'en nombre (« … et N autres »), compté sur les matchs.
 */
function digestLines(matches: readonly RefereeDigestMatch[], text: PushText, locale: Locale): DigestLine[] {
  const lines: {
    start: string;
    tournamentId: number;
    tournament: string;
    round: string;
    pairing: string | null;
    count: number;
  }[] = [];
  for (const match of matches) {
    const start = digestTime(match.startAt, locale);
    const round = pushRoundLabel(match.bracket, match.roundNumber, locale, match.swiss);
    const last = lines.at(-1);
    const sameSlot =
      // Par identifiant : deux tournois homonymes ne se fondent pas en une ligne.
      match.solo &&
      last?.pairing === null &&
      last.start === start &&
      last.tournamentId === match.tournamentId &&
      last.round === round;
    if (sameSlot) {
      last.count += 1;
      continue;
    }
    if (lines.length === REFEREE_DIGEST_PUSH_LINES) break;
    const pairing = match.solo ? null : text.t("pairing", { team: shown(match.team1Name), opponent: shown(match.team2Name) });
    lines.push({ start, tournamentId: match.tournamentId, tournament: shown(match.tournamentName), round, pairing, count: 1 });
  }
  return lines.map((line) => ({
    count: line.count,
    // Une ligne par match : un nom ne doit pas en ouvrir une autre.
    text: text
      .t("refereeDigest.line", {
        start: line.start,
        pairing: line.pairing ?? text.t("refereeDigest.pairingSolo", { count: line.count }),
        tournament: line.tournament,
        round: line.round,
      })
      .replace(/\s+/g, " "),
  }));
}

/**
 * Corps du programme : lignes gardées tant que le tout — « … et N autres » et
 * « Heure de Paris » compris — tient dans la borne du corps (`PUSH_BODY_MAX`) :
 * coupé au-delà, le push perdrait ces deux lignes, et l'arbitre croirait la
 * liste complète. La première ligne reste, raccourcie s'il le faut.
 */
function fitDigestBody(lines: readonly DigestLine[], total: number, text: PushText): string {
  const timeZone = text.t("refereeDigest.timeZone");
  const footer = (hidden: number) =>
    hidden > 0 ? [text.t("refereeDigest.more", { count: hidden }), timeZone] : [timeZone];
  const shown: string[] = [];
  let listed = 0;
  for (const line of lines) {
    const next = [...shown, line.text, ...footer(total - listed - line.count)];
    if (shown.length > 0 && charCount(next.join("\n")) > PUSH_BODY_MAX) break;
    shown.push(line.text);
    listed += line.count;
  }
  const tail = footer(total - listed);
  const room = PUSH_BODY_MAX - charCount(tail.join("\n")) - 1;
  if (shown.length === 1 && charCount(shown[0]) > room) shown[0] = clipPushText(shown[0], Math.max(room, 1));
  return [...shown, ...tail].join("\n");
}

/** L'adversaire a saisi un score : à confirmer, ou à contester. */
export function scoreToConfirmPush(
  side: MatchSide & { autoValidationPaused?: boolean },
  locale: Locale = DEFAULT_LOCALE,
): PushContent {
  const text = TEXT[locale];
  return {
    title: text.t("scoreToConfirm.title"),
    // Validation d'office suspendue par l'arbitrage (resaisie du déclarant
    // après un « Enregistrer » d'arbitre) : ne pas promettre une validation
    // qui n'aura pas lieu (`SCORE_DISPUTE_LOCK.md`).
    body: text.t(side.autoValidationPaused ? "scoreToConfirm.bodyPaused" : "scoreToConfirm.body", {
      opponent: side.solo ? text.t("scoreToConfirm.soloOpponent") : shown(side.opponentName),
      tournament: shown(side.tournamentName),
    }),
    url: localeHref(tournamentMatchHref(side.tournamentId, side.matchId), locale),
    tag: `${matchTag(side.matchId)}-score`,
  };
}

/**
 * Le score saisi par une seule équipe a été validé d'office, l'autre n'ayant
 * rien répondu en deux heures (`docs/features/SCORE_DISPUTE_LOCK.md`). Envoyé
 * aux deux équipes ; ne nomme personne (écran verrouillé, tournoi individuel).
 */
export function scoreAutoValidatedPush(
  input: { tournamentId: number; tournamentName: string; matchId: number },
  locale: Locale = DEFAULT_LOCALE,
): PushContent {
  const text = TEXT[locale];
  return {
    title: text.t("scoreAutoValidated.title"),
    body: text.t("scoreAutoValidated.body", { tournament: shown(input.tournamentName) }),
    url: localeHref(tournamentMatchHref(input.tournamentId, input.matchId), locale),
    tag: `${matchTag(input.matchId)}-score`,
  };
}

/** Un tournoi où l'équipe du joueur est engagée vient d'être lancé. */
export function tournamentStartPush(
  input: { tournamentId: number; tournamentName: string },
  locale: Locale = DEFAULT_LOCALE,
): PushContent {
  const text = TEXT[locale];
  return {
    title: text.t("tournamentStart.title"),
    body: text.t("tournamentStart.body", { tournament: shown(input.tournamentName) }),
    url: localeHref(`/tournois/${input.tournamentId}`, locale),
    tag: `tournament-${input.tournamentId}-start`,
  };
}

/**
 * Le staff d'un tournoi écrit à ses engagés (`/message-tournoi`,
 * `TOURNAMENT_STAFF_MESSAGE.md`) : le nom du tournoi et le début du texte du
 * staff, sans nommer qui l'écrit ; le corps est borné par `buildPushPayload`.
 * L'étiquette porte l'heure d'envoi : deux messages ne se remplacent pas.
 */
export function tournamentStaffMessagePush(
  input: { tournamentId: number; tournamentName: string; message: string; sentAt: number },
  locale: Locale = DEFAULT_LOCALE,
): PushContent {
  const text = TEXT[locale];
  return {
    title: text.t("tournamentStaffMessage.title"),
    body: clipPushText(
      text.t("tournamentStaffMessage.body", { tournament: shown(input.tournamentName), message: shown(input.message) }),
      PUSH_BODY_MAX,
    ),
    url: localeHref(`/tournois/${input.tournamentId}`, locale),
    tag: `tournament-${input.tournamentId}-staff-${input.sentAt}`,
  };
}

/** Un joueur demande à rejoindre une équipe que le destinataire gère. */
export function teamJoinRequestPush(input: { teamId: number; teamName: string }, locale: Locale = DEFAULT_LOCALE): PushContent {
  const text = TEXT[locale];
  return {
    title: text.t("teamJoinRequest.title"),
    body: text.t("teamJoinRequest.body", { team: shown(input.teamName) }),
    url: localeHref(`/equipes/${input.teamId}`, locale),
    tag: `team-${input.teamId}-join`,
  };
}

/**
 * Ce qui attend le destinataire d'une équipe : une invitation ordinaire, une
 * reprise de fantôme proposée par le staff (l'invitation porte `OWNER`), ou la
 * propriété de son équipe qui vient de lui être transférée. Le nom de l'équipe
 * seul — jamais celui de qui invite ou transfère.
 */
export type TeamInvitationPushKind = TeamInviteNoticeKind;

/**
 * Suffixe d'étiquette par genre : une reprise proposée ne remplace pas une
 * invitation de la même équipe encore affichée (ni l'inverse).
 */
const TEAM_INVITATION_TAGS = {
  INVITE: "invite",
  GHOST_CLAIM: "ghost",
  OWNERSHIP: "owner",
} as const satisfies Record<TeamInvitationPushKind, string>;

const TEAM_INVITATION_KEYS = {
  INVITE: "teamInvitation",
  GHOST_CLAIM: "ghostTeamClaim",
  OWNERSHIP: "teamOwnershipTransfer",
} as const satisfies Record<TeamInvitationPushKind, string>;

/**
 * Invitation, reprise proposée ou propriété reçue. Les deux premières ouvrent
 * « Mon profil », où l'invitation s'accepte ; la troisième la fiche de l'équipe.
 */
export function teamInvitationPush(
  input: { kind: TeamInvitationPushKind; teamId: number; teamName: string },
  locale: Locale = DEFAULT_LOCALE,
): PushContent {
  const text = TEAM_INVITATION_KEYS[input.kind];
  const t = TEXT[locale];
  return {
    title: t.t(`${text}.title`),
    // Entre guillemets, comme le message privé : ceux du nom deviennent droits.
    body: t.t(`${text}.body`, { team: neutralizeQuotes(shown(input.teamName)) }),
    url: localeHref(teamInviteNoticePath(input.kind, input.teamId), locale),
    tag: `team-${input.teamId}-${TEAM_INVITATION_TAGS[input.kind]}`,
  };
}

/** Un signalement vise le destinataire ou son équipe. */
export function contentReportPush(
  input: { reportId: number; category: ReportCategory },
  locale: Locale = DEFAULT_LOCALE,
): PushContent {
  const text = TEXT[locale];
  return {
    title: text.t("contentReport.title"),
    body: text.t("contentReport.body", { category: CATEGORY_LABELS[locale][input.category].label }),
    url: localeHref(reportConcernedHref(input.reportId), locale),
    tag: `report-${input.reportId}`,
  };
}

export type ModerationPushKind = "HIDDEN" | "REMOVED" | "RESTORED";

/**
 * Décision de modération sur une image : le logo d'une équipe (`teamName`) ou
 * l'avatar du destinataire (`teamName` absent). Le lien mène au signalement
 * quand il y en a un — c'est là qu'on conteste.
 */
export function moderationPush(
  input: {
    kind: ModerationPushKind;
    teamName?: string | null;
    teamId?: number | null;
    reportId: number | null;
  },
  locale: Locale = DEFAULT_LOCALE,
): PushContent {
  const text = TEXT[locale];
  const decision = input.teamName
    ? text.t(`moderation.logo.${input.kind}`, { team: shown(input.teamName) })
    : text.t(`moderation.avatar.${input.kind}`);
  const fallback = input.teamId ? `/equipes/${input.teamId}` : "/profil";
  return {
    title: text.t("moderation.title"),
    body: `${decision} ${moderationNextStep(text, input.kind, input.reportId)}`,
    url: localeHref(input.reportId !== null ? reportConcernedHref(input.reportId) : fallback, locale),
    tag: input.teamId ? `moderation-team-${input.teamId}` : "moderation-avatar",
  };
}

/** Ce qui reste à faire après une décision de modération. */
function moderationNextStep(text: PushText, kind: ModerationPushKind, reportId: number | null): string {
  if (kind === "RESTORED") return text.t("moderation.next.restored");
  return reportId !== null ? text.t("moderation.next.contest") : text.t("moderation.next.writeUs");
}

/**
 * Suspension du compte du destinataire, ou sa levée. Ni motif ni clause : la
 * notification s'affiche sur un écran que d'autres peuvent voir, et l'exposé
 * complet est donné en message privé Discord et à la tentative de connexion
 * suivante — seul endroit où le lecteur a prouvé être le titulaire.
 */
export function suspensionPush(kind: "SUSPENDED" | "LIFTED", locale: Locale = DEFAULT_LOCALE): PushContent {
  const text = TEXT[locale];
  return {
    title: text.t("moderation.title"),
    body: kind === "SUSPENDED" ? text.t("suspension.suspended") : text.t("suspension.lifted"),
    url: localeHref("/connexion", locale),
    tag: "moderation-suspension",
  };
}

/**
 * Des changements du traitement des données sont à lire — une information,
 * aucun accord n'est demandé, hors des conditions d'utilisation qu'une entrée
 * annonce à accepter (fenêtre des conditions). `titles` : les titres **dans la langue du
 * destinataire** (`localizedPrivacyChanges`). `later` : les changements encore
 * dus après ce lot, comptés comme dans le message privé du même envoi.
 */
export function privacyChangePush(
  titles: readonly string[],
  locale: Locale = DEFAULT_LOCALE,
  later = 0,
): PushContent {
  const text = TEXT[locale];
  const first = titles[0] ?? text.t("privacyChange.fallback");
  const others = Math.max(0, titles.length - 1) + Math.max(0, later);
  return {
    title: text.t("privacyChange.title"),
    body: others > 0 ? text.t("privacyChange.bodyMore", { first, others }) : text.t("privacyChange.body", { first }),
    url: localeHref("/rgpd", locale),
    tag: "privacy-change",
  };
}

/** Nature d'une alerte d'arbitrage, pour la rédiger sans le texte Discord (français, D6). */
export type RefereeAlertKind =
  | "score_conflict"
  | "score_report_stalled"
  | "match_no_referee"
  | "match_no_referee_round"
  | "other";

/** La manche en cause, quand l'alerte en a une : de quoi la nommer et y mener. */
export type RefereeAlertMatch = {
  tournamentId: number;
  tournamentName: string;
  matchId: number;
  bracket: string;
  roundNumber: number;
  /** Ronde suisse : « Ronde N » (`swissRoundSql`). */
  swiss?: boolean;
  /** Alerte groupée d'une manche sans horaire : nombre de matchs listés. */
  matchCount?: number;
};

/**
 * Alerte d'arbitrage. En français, le texte Discord porte déjà l'essentiel en
 * une ligne : le push en reprend la phrase, sans la mise en forme Markdown
 * qu'une notification afficherait telle quelle. Dans une autre langue, ce
 * texte (français, D6) n'est pas repris : une phrase de la nature de l'alerte
 * le remplace, avec le tournoi et la manche quand l'alerte en a une — deux
 * alertes de deux tournois ne se lisent pas pareil.
 *
 * Le lien mène à la manche (`match`) dans la langue du destinataire. Sans
 * manche, il mène à la liste des tournois, **dans toutes les langues** : il
 * n'est jamais lu dans la ligne, dont une URL peut venir d'un nom de tournoi
 * ou d'équipe — même ramenée à un chemin du site, elle mènerait où l'auteur
 * du nom l'a voulu (`/connexion?redirect=…`, une route d'API…).
 *
 * `name` met en forme le nom du tournoi : {@link shown} par défaut ; le
 * message privé Discord passe `discordInline` — ses espaces de largeur nulle
 * (mentions, adresses nues) ne doivent pas être retirées par un second
 * `visibleText` (`UNTRUSTED_NAMES.md`).
 */
export function refereeAlertPush(
  message: string,
  key: string,
  locale: Locale = DEFAULT_LOCALE,
  kind: RefereeAlertKind = "other",
  match: RefereeAlertMatch | null = null,
  name: (value: string) => string = shown,
): PushContent {
  const text = TEXT[locale];
  const url = localeHref(match ? tournamentMatchHref(match.tournamentId, match.matchId) : "/tournois", locale);
  let body: string;
  if (locale === "fr") body = stripMarkdown(message);
  else if (match) {
    body = text.t(`refereeAlert.${kind}Match`, {
      tournament: name(match.tournamentName),
      round: pushRoundLabel(match.bracket, match.roundNumber, locale, match.swiss),
      count: match.matchCount ?? 1,
    });
  } else body = text.t(`refereeAlert.${kind}`);
  return {
    title: text.t("refereeAlert.title"),
    body,
    url,
    // Une étiquette **par alerte** (nature et manche) : deux conflits d'un même
    // tournoi ne se remplacent pas, et une même alerte renvoyée après un échec
    // du bot remplace la précédente sans resonner.
    tag: `referee-${key}`,
  };
}

/**
 * Problème signalé par un engagé pendant un match (`issue-reports.ts`).
 * `name` : comme {@link refereeAlertPush}.
 */
export function issueReportPush(
  input: { tournamentId: number; tournamentName: string; match: { id: number; bracket: string; roundNumber: number; swiss?: boolean } | null },
  locale: Locale = DEFAULT_LOCALE,
  name: (value: string) => string = shown,
): PushContent {
  const text = TEXT[locale];
  return {
    title: text.t("refereeAlert.title"),
    body: input.match
      ? text.t("issueReport.bodyRound", {
          tournament: name(input.tournamentName),
          round: pushRoundLabel(input.match.bracket, input.match.roundNumber, locale, input.match.swiss),
        })
      : text.t("issueReport.body", { tournament: name(input.tournamentName) }),
    url: localeHref(tournamentMatchHref(input.tournamentId, input.match?.id ?? null), locale),
    tag: `issue-${input.tournamentId}-${input.match?.id ?? 0}`,
  };
}

/** Issue retenue par l'arbitrage d'un litige (`SCORE_DISPUTE_LOCK.md` § Arbitre qui joue). */
export type SelfResolvedOutcome =
  | { kind: "score"; team1Score: number; team2Score: number }
  | { kind: "forfeit"; forfeitSide: 1 | 2 }
  | { kind: "doubleForfeit" };

/** Litige tranché par un membre du staff qui joue la manche. */
export type SelfResolvedDispute = RefereeAlertMatch & {
  team1Name: string;
  team2Name: string;
  /** Tournoi individuel : aucun nom d'engagé n'est cité (ce serait un pseudo). */
  solo: boolean;
  outcome: SelfResolvedOutcome;
};

/**
 * L'issue en quelques mots, dans la langue voulue. `name` met en forme un nom
 * d'équipe (le journal Discord le neutralise, `discordInline`) ; en tournoi
 * individuel, aucun nom : un nom d'engagé y serait un pseudo de joueur.
 */
export function selfResolvedOutcomeText(
  input: Pick<SelfResolvedDispute, "team1Name" | "team2Name" | "solo" | "outcome">,
  locale: Locale = DEFAULT_LOCALE,
  name: (value: string) => string = shown,
): string {
  const text = TEXT[locale];
  const { outcome } = input;
  if (outcome.kind === "doubleForfeit") return text.t("selfResolved.doubleForfeit");
  if (outcome.kind === "forfeit") {
    if (input.solo) return text.t("selfResolved.forfeitSolo");
    return text.t("selfResolved.forfeit", { team: name(outcome.forfeitSide === 1 ? input.team1Name : input.team2Name) });
  }
  const scores = { score1: outcome.team1Score, score2: outcome.team2Score };
  if (input.solo) return text.t("selfResolved.scoreSolo", scores);
  return text.t("selfResolved.score", { ...scores, team1: name(input.team1Name), team2: name(input.team2Name) });
}

/**
 * Alerte aux **autres** membres du staff (`REFEREE_SELF_RESOLUTION`) : un des
 * leurs, qui joue la manche, vient d'en trancher le litige. Ni son pseudo ni
 * celui d'un joueur : le tournoi, la manche et l'issue suffisent à aller voir.
 */
export function selfResolvedDisputePush(input: SelfResolvedDispute, locale: Locale = DEFAULT_LOCALE): PushContent {
  const text = TEXT[locale];
  return {
    title: text.t("selfResolved.title"),
    body: text.t("selfResolved.body", {
      tournament: shown(input.tournamentName),
      round: pushRoundLabel(input.bracket, input.roundNumber, locale, input.swiss),
      outcome: selfResolvedOutcomeText(input, locale),
    }),
    url: localeHref(tournamentMatchHref(input.tournamentId, input.matchId), locale),
    tag: `self-resolved-${input.matchId}`,
  };
}

/**
 * Alerte aux **autres** membres du staff (`REFEREE_SELF_RESOLUTION`) : un des
 * leurs, qui joue la manche, vient d'en **corriger** le résultat déjà acquis.
 */
export function selfCorrectedResultPush(input: SelfResolvedDispute, locale: Locale = DEFAULT_LOCALE): PushContent {
  const text = TEXT[locale];
  return {
    title: text.t("selfCorrected.title"),
    body: text.t("selfCorrected.body", {
      tournament: shown(input.tournamentName),
      round: pushRoundLabel(input.bracket, input.roundNumber, locale, input.swiss),
      outcome: selfResolvedOutcomeText(input, locale),
    }),
    url: localeHref(tournamentMatchHref(input.tournamentId, input.matchId), locale),
    tag: `self-corrected-${input.matchId}`,
  };
}

/**
 * Alerte aux **autres** membres du staff (`REFEREE_SELF_RESOLUTION`) : un des
 * leurs, qui joue la manche, vient de la clore en imposant l'abandon de son
 * adversaire (route d'abandon, chemin arbitrage).
 */
export function selfImposedForfeitPush(input: SelfResolvedDispute, locale: Locale = DEFAULT_LOCALE): PushContent {
  const text = TEXT[locale];
  return {
    title: text.t("selfForfeit.title"),
    body: text.t("selfForfeit.body", {
      tournament: shown(input.tournamentName),
      round: pushRoundLabel(input.bracket, input.roundNumber, locale, input.swiss),
      outcome: selfResolvedOutcomeText(input, locale),
    }),
    url: localeHref(tournamentMatchHref(input.tournamentId, input.matchId), locale),
    tag: `self-forfeit-${input.matchId}`,
  };
}

/**
 * Alerte aux **autres** membres du staff (`REFEREE_SELF_RESOLUTION`) : un des
 * leurs, qui joue la manche, vient d'en suspendre la validation automatique
 * (« Enregistrer » sur un report seul). Ni pseudo ni nom d'engagé.
 */
export function selfPausedValidationPush(input: RefereeAlertMatch, locale: Locale = DEFAULT_LOCALE): PushContent {
  const text = TEXT[locale];
  return {
    title: text.t("selfPaused.title"),
    body: text.t("selfPaused.body", {
      tournament: shown(input.tournamentName),
      round: pushRoundLabel(input.bracket, input.roundNumber, locale, input.swiss),
    }),
    url: localeHref(tournamentMatchHref(input.tournamentId, input.matchId), locale),
    tag: `self-paused-${input.matchId}`,
  };
}

/**
 * Au caster dont l'inscription sur un match vient d'être retirée par un autre
 * que lui (`CAST_RELEASED`), avec le motif. Les deux engagées sont nommées
 * quand ce sont des équipes ; en tournoi individuel, « Un match » (leurs noms
 * sont des pseudos). Une place encore vide se lit « TBD ».
 */
export function castReleasedPush(input: CastReleasedMatch, locale: Locale = DEFAULT_LOCALE): PushContent {
  const text = TEXT[locale];
  const tbd = text.t("matchScheduled.tbd");
  const pairingText = input.solo
    ? text.t("castReleased.pairingSolo")
    : text.t("pairing", { team: shownOr(input.team1Name, tbd), opponent: shownOr(input.team2Name, tbd) });
  return {
    title: text.t("castReleased.title"),
    body: text.t("castReleased.body", {
      reason: text.t(`castReleased.reason.${castReleaseReasonKey(input)}`),
      pairing: pairingText,
      tournament: shown(input.tournamentName),
      round: pushRoundLabel(input.bracket, input.roundNumber, locale, input.swiss),
    }),
    url: localeHref(castReleasedHref(input), locale),
    tag: `${matchTag(input.matchId)}-cast`,
  };
}

/**
 * À la prod d'un match que le staff place ou retire (`MATCH_PROD`,
 * `docs/features/MATCH_PROD.md`). Mêmes noms que l'avis de cast : les équipes
 * nommées, « Un match » en tournoi individuel.
 */
export function matchProdPush(input: ProdNoticeMatch, locale: Locale = DEFAULT_LOCALE): PushContent {
  const text = TEXT[locale];
  const tbd = text.t("matchScheduled.tbd");
  const pairingText = input.solo
    ? text.t("castReleased.pairingSolo")
    : text.t("pairing", { team: shownOr(input.team1Name, tbd), opponent: shownOr(input.team2Name, tbd) });
  return {
    title: text.t(`matchProd.title.${input.kind}`),
    body: text.t(`matchProd.body.${input.kind}`, {
      pairing: pairingText,
      tournament: shown(input.tournamentName),
      round: pushRoundLabel(input.bracket, input.roundNumber, locale, input.swiss),
    }),
    url: localeHref(prodNoticeHref(input), locale),
    tag: `${matchTag(input.matchId)}-prod`,
  };
}

/** Motif du retrait d'un arbitre désigné (`REFEREE_RELEASED`). */
export type RefereeReleaseReason = "STAFF" | "REPLACED" | "SELF_MANAGED" | "OBJECTION" | "INELIGIBLE" | "JOINED_TEAM";

/** Le match dont l'arbitrage est retiré, et pourquoi. */
export type RefereeReleasedMatch = {
  tournamentId: number;
  tournamentName: string;
  matchId: number;
  bracket: string;
  roundNumber: number;
  swiss?: boolean;
  team1Name: string | null;
  team2Name: string | null;
  /** Tournoi individuel : aucun nom d'engagé (ce serait un pseudo). */
  solo: boolean;
  reason: RefereeReleaseReason;
};

/** L'arbitrage d'un match est retiré à son arbitre désigné par un autre que lui. */
export function refereeReleasedPush(input: RefereeReleasedMatch, locale: Locale = DEFAULT_LOCALE): PushContent {
  const text = TEXT[locale];
  const tbd = text.t("matchScheduled.tbd");
  const pairingText = input.solo
    ? text.t("castReleased.pairingSolo")
    : text.t("pairing", { team: shownOr(input.team1Name, tbd), opponent: shownOr(input.team2Name, tbd) });
  return {
    title: text.t("refereeReleased.title"),
    body: text.t("refereeReleased.body", {
      reason: text.t(`refereeReleased.reason.${input.reason}`),
      pairing: pairingText,
      tournament: shown(input.tournamentName),
      round: pushRoundLabel(input.bracket, input.roundNumber, locale, input.swiss),
    }),
    url: localeHref(tournamentMatchHref(input.tournamentId, input.matchId), locale),
    tag: `${matchTag(input.matchId)}-referee`,
  };
}

/**
 * Récapitulatif à l'arbitre dont l'opposition vient d'être retenue : **un**
 * avis pour tous les matchs dont il est retiré (`referee-objection.ts`), au
 * lieu d'un par match. Aucun nom d'engagé ni de tournoi : le nombre suffit, la
 * page du tournoi (un seul) ou la liste des tournois (plusieurs) détaille.
 */
export function refereeObjectionReleasedPush(
  input: { count: number; tournamentIds: readonly number[] },
  locale: Locale = DEFAULT_LOCALE,
): PushContent {
  const text = TEXT[locale];
  const only = input.tournamentIds.length === 1 ? input.tournamentIds[0] : null;
  return {
    title: text.t("refereeObjectionReleased.title"),
    body: text.t("refereeObjectionReleased.body", { count: input.count }),
    url: localeHref(only !== null ? tournamentHref(only) : "/tournois", locale),
    tag: "referee-objection-released",
  };
}

/** Nouveau signalement, ou contestation, reçu par la modération. */
export function staffReportPush(input: { reportId: number; contest: boolean }, locale: Locale = DEFAULT_LOCALE): PushContent {
  const text = TEXT[locale];
  return {
    title: input.contest ? text.t("staffReport.titleContest") : text.t("staffReport.titleReport"),
    body: input.contest ? text.t("staffReport.bodyContest") : text.t("staffReport.bodyReport"),
    // Le panneau de modération reste français (D4) : même adresse dans les deux langues.
    url: `/admin/signalements`,
    tag: `staff-report-${input.reportId}`,
  };
}

/** Afflux de signalements : les suivants arrivent au panneau sans alerte. */
export function staffReportSaturatedPush(locale: Locale = DEFAULT_LOCALE): PushContent {
  const text = TEXT[locale];
  return {
    title: text.t("staffReport.titleSaturated"),
    body: text.t("staffReport.bodySaturated"),
    url: `/admin/signalements`,
    tag: "staff-report-saturated",
  };
}

/**
 * Volume anormal de codes de connexion Discord sur le site
 * (`discord-code-alert.ts`) : seuil d'alerte franchi, ou plafond atteint (la
 * connexion par code est alors fermée). Aucun compte n'est nommé.
 */
export function loginCodeAlertPush(
  input: { kind: "THRESHOLD" | "PAUSED"; count: number },
  locale: Locale = DEFAULT_LOCALE,
): PushContent {
  const text = TEXT[locale];
  const paused = input.kind === "PAUSED";
  return {
    title: paused ? text.t("loginCodeAlert.titlePaused") : text.t("loginCodeAlert.titleThreshold"),
    body: paused
      ? text.t("loginCodeAlert.bodyPaused", { count: input.count })
      : text.t("loginCodeAlert.bodyThreshold", { count: input.count }),
    url: "/",
    tag: paused ? "login-code-paused" : "login-code-threshold",
  };
}

/** Une entrée du planning en une ligne de push, sans pseudo (« Un match » en individuel). */
function planningEntryText(entry: PlanningNoticeEntry, text: PushText): string {
  const tournament = shown(entry.tournamentName);
  if (entry.kind === "TOURNAMENT") return text.t("planning.entryEvent", { tournament });
  if (entry.solo) return text.t("planning.entrySolo", { tournament });
  const tbd = text.t("matchScheduled.tbd");
  const pairingText = text.t("pairing", { team: shownOr(entry.team1Name, tbd), opponent: shownOr(entry.team2Name, tbd) });
  return text.t("planning.entryMatch", { pairing: pairingText, tournament }).replace(/\s+/g, " ");
}

/** Lignes d'une liste du planning, bornées comme le programme d'arbitrage (`fitDigestBody`). */
function planningLines(lines: readonly string[]): DigestLine[] {
  return lines.slice(0, REFEREE_DIGEST_PUSH_LINES).map((line) => ({ text: line.replace(/\s+/g, " "), count: 1 }));
}

/**
 * Nouvelles entrées au planning (`PLANNING_NEW_ENTRIES`) : un récapitulatif
 * par vague, une ligne par entrée (heure de Paris, affiche), pour poser ses
 * disponibilités. L'étiquette porte l'empreinte des entrées citées.
 */
export function planningNewEntriesPush(entries: readonly PlanningNoticeEntry[], locale: Locale = DEFAULT_LOCALE): PushContent {
  const text = TEXT[locale];
  const lines = entries.map((entry) =>
    text.t("planning.newEntries.line", { start: planningNoticeTime(entry.startAt, locale), entry: planningEntryText(entry, text) }),
  );
  return {
    title: text.t("planning.newEntries.title", { count: entries.length }),
    body: fitDigestBody(planningLines(lines), entries.length, text),
    multiline: true,
    url: localeHref(PLANNING_PATH, locale),
    tag: `planning-new-${idsFingerprint(entries.map((entry) => entryKeyNumber(entry.key)))}`,
  };
}

/** Clé d'entrée (`m:12`, `t:3`) en nombre stable pour l'empreinte : `t:` décalé pour ne pas croiser `m:`. */
function entryKeyNumber(key: string): number {
  const id = Number(key.slice(2));
  return key.startsWith("t:") ? -id : id;
}

/**
 * Affectation au planning (`PLANNING_ASSIGNED`) : confirmée, manuelle, ou
 * remplacement d'un désistement. Une ligne par affectation (heure, rôle,
 * affiche) ; aucun autre membre du staff n'est nommé.
 */
export function planningAssignedPush(
  assignments: readonly PlanningNoticeAssignment[],
  locale: Locale = DEFAULT_LOCALE,
  replacement = false,
): PushContent {
  const text = TEXT[locale];
  const lines = assignments.map((item) =>
    text.t("planning.assigned.line", {
      start: planningNoticeTime(item.startAt, locale),
      role: text.t(`planning.roles.${item.role}`),
      entry: planningEntryText(item, text),
    }),
  );
  return {
    title: replacement
      ? text.t("planning.assigned.titleReplacement")
      : text.t("planning.assigned.title", { count: assignments.length }),
    body: fitDigestBody(planningLines(lines), assignments.length, text),
    multiline: true,
    url: localeHref(PLANNING_PATH, locale),
    tag: `planning-assigned-${idsFingerprint(assignments.map((item) => entryKeyNumber(item.key)))}`,
  };
}

/**
 * Caster placé par le planning sur des matchs dont la diffusion n'a pas encore
 * de lien (`PLANNING_ASSIGNED`) : donner celui de sa chaîne. Un match : ouvre sa
 * fiche ; plusieurs : un seul avis, qui ouvre le planning.
 */
export function planningCastLinkPush(notices: readonly PlanningCastLinkNotice[], locale: Locale = DEFAULT_LOCALE): PushContent {
  const text = TEXT[locale];
  if (notices.length > 1) {
    return {
      title: text.t("planning.castLink.title"),
      body: text.t("planning.castLink.bodyMany", { count: notices.length }),
      url: localeHref(PLANNING_PATH, locale),
      tag: `planning-cast-link-${idsFingerprint(notices.map((notice) => notice.matchId))}`,
    };
  }
  const notice = notices[0];
  return {
    title: text.t("planning.castLink.title"),
    body: text.t("planning.castLink.body", {
      start: planningNoticeTime(notice.startAt, locale),
      entry: planningEntryText(notice, text),
    }),
    url: localeHref(tournamentMatchHref(notice.tournamentId, notice.matchId), locale),
    tag: `planning-cast-link-${notice.matchId}`,
  };
}

/**
 * Statut de caster autonome réglé par le staff (`PLANNING_SOLO_CASTER`) : le
 * staff n'est pas nommé, et l'auteur d'un réglage sur son propre compte n'est
 * jamais prévenu (la route en juge).
 */
export function planningSoloCasterPush(solo: boolean, locale: Locale = DEFAULT_LOCALE): PushContent {
  const text = TEXT[locale];
  return {
    title: text.t(solo ? "planning.soloCaster.titleOn" : "planning.soloCaster.titleOff"),
    body: text.t(solo ? "planning.soloCaster.bodyOn" : "planning.soloCaster.bodyOff"),
    url: localeHref(PLANNING_PATH, locale),
    // Un réglage suivant remplace le précédent sur l'appareil.
    tag: "planning-solo-caster",
  };
}

/**
 * Désistement sur une entrée où le destinataire est affecté
 * (`PLANNING_WITHDRAWAL`) : « un caster », jamais son pseudo ; remplaçant
 * affecté, ou place à pourvoir.
 */
export function planningWithdrawalPush(notice: PlanningWithdrawalNotice, locale: Locale = DEFAULT_LOCALE): PushContent {
  const text = TEXT[locale];
  const values = {
    role: text.t(`planning.roles.${notice.role}`),
    entry: planningEntryText(notice, text),
    start: planningNoticeTime(notice.startAt, locale),
  };
  return {
    title: text.t(notice.released === true ? "planning.withdrawal.released.title" : "planning.withdrawal.title"),
    body: text.t(withdrawalBody(notice), values),
    url: localeHref(PLANNING_PATH, locale),
    tag: `planning-withdrawal-${notice.key}-${notice.role}`,
  };
}

/** Clé du texte de chaque issue d'un désistement ({@link withdrawalOutcome}, partagée avec le message privé). */
const WITHDRAWAL_BODY_KEYS = {
  replaced: "planning.withdrawal.bodyReplaced",
  selfHeld: "planning.withdrawal.bodySelfHeld",
  stillHeld: "planning.withdrawal.bodyStillHeld",
  streamLost: "planning.withdrawal.bodyStreamLost",
  open: "planning.withdrawal.bodyOpen",
} as const satisfies Record<WithdrawalOutcome, string>;

/** Les mêmes issues, pour un invité que le staff a sorti du planning (« retiré du planning »). */
const RELEASED_BODY_KEYS = {
  replaced: "planning.withdrawal.released.bodyReplaced",
  selfHeld: "planning.withdrawal.released.bodySelfHeld",
  stillHeld: "planning.withdrawal.released.bodyStillHeld",
  streamLost: "planning.withdrawal.released.bodyStreamLost",
  open: "planning.withdrawal.released.bodyOpen",
} as const satisfies Record<WithdrawalOutcome, string>;

/** Texte d'un désistement : remplaçant affecté, autre caster encore affecté (ou le destinataire lui-même), ou place à pourvoir. */
function withdrawalBody(
  notice: PlanningWithdrawalNotice,
): (typeof WITHDRAWAL_BODY_KEYS)[WithdrawalOutcome] | (typeof RELEASED_BODY_KEYS)[WithdrawalOutcome] {
  return (notice.released === true ? RELEASED_BODY_KEYS : WITHDRAWAL_BODY_KEYS)[withdrawalOutcome(notice)];
}

/** Texte d'une place à pourvoir : tardive ou non, diffusion perdue (départ d'un caster autonome) ou non. */
function unfilledBody(
  notice: PlanningWithdrawalNotice,
):
  | "planning.unfilled.body"
  | "planning.unfilled.bodyLate"
  | "planning.unfilled.bodyStreamLost"
  | "planning.unfilled.bodyStreamLostLate"
  | "planning.unfilled.released.body"
  | "planning.unfilled.released.bodyStreamLost" {
  // Sortie d'un invité par le staff : jamais tardive.
  if (notice.released === true) return notice.streamLost === true ? "planning.unfilled.released.bodyStreamLost" : "planning.unfilled.released.body";
  if (notice.streamLost === true) return notice.late ? "planning.unfilled.bodyStreamLostLate" : "planning.unfilled.bodyStreamLost";
  return notice.late ? "planning.unfilled.bodyLate" : "planning.unfilled.body";
}

/** Place à pourvoir après un désistement sans remplaçant (`PLANNING_UNFILLED`, staff des tournois). */
export function planningUnfilledPush(notice: PlanningWithdrawalNotice, locale: Locale = DEFAULT_LOCALE): PushContent {
  const text = TEXT[locale];
  const values = {
    role: text.t(`planning.roles.${notice.role}`),
    entry: planningEntryText(notice, text),
    start: planningNoticeTime(notice.startAt, locale),
  };
  return {
    title: text.t("planning.unfilled.title"),
    body: text.t(unfilledBody(notice), values),
    url: localeHref(PLANNING_PATH, locale),
    tag: `planning-unfilled-${notice.key}-${notice.role}`,
  };
}

/** Retire gras, italique, liens nus et chevrons de mention d'un texte Discord. */
export function stripMarkdown(text: string): string {
  return text
    .replace(/https?:\/\/\S+/g, "")
    .replace(/[*_`~>]+/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Date butoir de planification (`SCHEDULE_DEADLINE`, `SCHEDULE_DEADLINE.md`) :
 * l'annonce, un rappel (24 h, 3 h), ou le double forfait prononcé. Aucun pseudo
 * (« Ton match » en individuel) ; même étiquette pour tous les avis d'un match,
 * le plus récent remplace les autres sur l'appareil.
 */
export function scheduleDeadlinePush(notice: DeadlineNotice, locale: Locale = DEFAULT_LOCALE): PushContent {
  const text = TEXT[locale];
  const values = {
    pairing: pairing(notice, text),
    tournament: shown(notice.tournamentName),
    deadline: planningNoticeTime(notice.deadlineAt, locale),
  };
  let title = text.t("scheduleDeadline.titleReminder");
  let body = text.t("scheduleDeadline.bodyReminder", values);
  if (notice.key === "FORFEIT") {
    title = text.t("scheduleDeadline.titleForfeit");
    body = text.t("scheduleDeadline.bodyForfeit", values);
  } else if (notice.key === "SET") {
    title = text.t("scheduleDeadline.titleSet");
    body = text.t("scheduleDeadline.bodySet", values);
  }
  return {
    title,
    body,
    url: localeHref(tournamentMatchHref(notice.tournamentId, notice.matchId), locale),
    tag: `${matchTag(notice.matchId)}-deadline`,
  };
}

/** Une alerte d'annonces GETI touchée par une nouvelle annonce (`GETI_ALERT`, `GETI_INFO.md` § Alertes). */
export type GetiAlertNotice = {
  alertId: number;
  category: GetiCategory;
  /** Nom donné par le compte ; `null` : la catégorie sert de nom. */
  name: string | null;
  /** Filtres gardés (`?role=tank`), repris dans le lien. */
  search: string;
  /** Message Discord de l'annonce : l'ancre de sa carte sur la page. */
  messageId: string;
};

const GETI_CATEGORY_TITLES: Readonly<Record<Locale, Readonly<Record<GetiCategory, { title: string }>>>> = {
  fr: frGeti.categories,
  en: enGeti.categories,
};

/** Le nom montré d'une alerte : celui du compte, sinon le titre de sa catégorie. */
function getiAlertLabel(notice: GetiAlertNotice, locale: Locale): string {
  return notice.name === null ? GETI_CATEGORY_TITLES[locale][notice.category].title : shown(notice.name);
}

/** Chemin (sans préfixe de langue) de la page filtrée comme l'alerte, sur la carte de l'annonce. */
export function getiAlertPath(notice: GetiAlertNotice): string {
  return `${getiCategoryPath(notice.category)}${notice.search}#post-${notice.messageId}`;
}

/**
 * Nouvelle annonce qui correspond à une alerte (`GETI_ALERT`). Ni pseudo ni
 * texte de l'annonce : le nom de l'alerte (écrit par son propriétaire, seul à
 * le lire) et le lien. Une étiquette par alerte : la plus récente remplace la
 * précédente sur l'appareil.
 */
export function getiAlertPush(notice: GetiAlertNotice, locale: Locale = DEFAULT_LOCALE): PushContent {
  const text = TEXT[locale];
  return {
    title: text.t("getiAlert.title"),
    body: text.t("getiAlert.body", { alert: getiAlertLabel(notice, locale) }),
    url: localeHref(getiAlertPath(notice), locale),
    tag: `geti-alert-${notice.alertId}`,
  };
}

/**
 * Le message privé Discord de la même alerte : une phrase et le lien, sans
 * pseudo ni extrait de l'annonce. `siteBase` : racine absolue du site.
 */
export function getiAlertDm(notice: GetiAlertNotice, siteBase: string, locale: Locale = DEFAULT_LOCALE): string {
  return TEXT[locale].t("getiAlert.dm", {
    alert: discordQuoted(getiAlertLabel(notice, locale), locale),
    link: `${siteBase}${localeHref(getiAlertPath(notice), locale)}`,
  });
}
