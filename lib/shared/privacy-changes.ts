/**
 * Changements du traitement des données personnelles, et ce dont chaque compte
 * a déjà pris connaissance.
 *
 * **Ajouter une entrée à `PRIVACY_CHANGES` est le seul geste à faire** quand
 * une modification change ce que le site collecte, qui le lit, combien de temps
 * il le garde ou ce qu'une suppression emporte. Rien d'autre n'est à brancher :
 *
 * - la modale `PrivacyChangesModal` (montée par `app/layout.tsx`) la présente à
 *   chaque compte **une seule fois**, à partir de sa date de publication, avec
 *   un seul bouton : « J'ai pris connaissance » ;
 * - les changements **se cumulent** — un joueur revenu après trois entrées les
 *   voit toutes les trois dans la même modale, et un clic les acquitte
 *   ensemble (`bg_privacy_acknowledgments`, une ligne par changement) ;
 * - chaque compte joignable sur Discord qui n'en a pas pris connaissance sur
 *   le site en reçoit un résumé en message privé, une fois par changement tant qu'il a moins de 60 jours
 *   (`PRIVACY_DM_WINDOW_DAYS` ; refait, push compris, si le bot n'a pas pu le
 *   remettre ; jamais relancé pour un membre introuvable ou aux messages
 *   privés fermés), pas avant qu'une semaine
 *   ait passé depuis le plus ancien dû et au plus un message par mois — les
 *   changements rapprochés partent ensemble
 *   (`lib/server/privacy-change-notifications.ts`) ;
 * - la mention « Dernière mise à jour » de `/rgpd` suit la dernière entrée.
 *
 * Une entrée peut ne viser qu'une partie des comptes (`audience`) et porter des
 * liens vers l'écran où agir (`links`) : c'est ainsi qu'une information due à
 * un sous-ensemble de comptes passe par le même mécanisme.
 *
 * **La modale informe, elle ne demande jamais d'accepter** (RGPD, art. 12 à
 * 14). Un traitement fondé sur l'intérêt légitime ou sur l'exécution du service
 * ne se soumet pas à l'accord du joueur : sa contrepartie est le droit
 * d'opposition (art. 21), que la politique de confidentialité décrit — jamais
 * la suppression du compte. Un traitement fondé sur le **consentement** ne se
 * recueille pas ici non plus : un accord dont le refus coûterait le compte ne
 * serait pas libre (art. 7.4). Il passe par un réglage du site, refusable sans
 * rien perdre d'autre (case décochée par défaut, geste réversible), et l'entrée
 * qui l'annonce nomme ce réglage. Un changement qui élargirait un traitement
 * fondé sur le consentement **sans** réglage pour le refuser n'est pas
 * publiable en l'état : il faut d'abord le réglage.
 *
 * Module **pur** : le registre, la décision « qu'est-ce que ce compte n'a pas
 * encore vu ? » et la rédaction du message Discord se testent sans base.
 *
 * Voir `docs/features/PRIVACY_CHANGES_CONSENT.md`.
 */

import { PLANNING_RETENTION_DAYS } from "@/lib/shared/planning";
import { BOT_LOGIN_CODES_PER_RECIPIENT, LOGIN_CODE_TARGET_WINDOW_HOURS, MAX_LOGIN_CODE_RESENDS_PER_REQUEST, MAX_LOGIN_CODE_TARGETS_PER_NETWORK } from "@/lib/shared/discord-code";
import { GETI_RETENTION_DAYS, GETI_RETENTION_MAX_DAYS } from "@/lib/shared/geti/ingest";
import { DM_TEST_HOURLY_LIMIT } from "@/lib/shared/discord-dm-test";
import { PLAYER_VIEW_MAX_HOURS } from "@/lib/shared/player-view";
import { ACCOUNT_REACTIVATION_DAYS } from "@/lib/shared/account-deletion";
import { AUDIENCE_MAX_ENGAGED_MINUTES, AUDIENCE_MIN_VISITORS, AUDIENCE_RAW_RETENTION_MONTHS } from "@/lib/shared/audience";
import {
  VOICE_BOT_RELEASED_MAX_HOURS,
  VOICE_BOT_UNRELEASED_MAX_HOURS,
  VOICE_CHANNEL_LATE_HOURS,
  VOICE_CHANNEL_LEAD_MINUTES,
  VOICE_ROW_RETENTION_DAYS,
} from "@/lib/shared/match-voice";
import { REPORT_RETENTION_DAYS_AFTER_RESOLUTION } from "@/lib/shared/content-reports";
import { LOGO_QUARANTINE_MONTHS } from "@/lib/shared/logo-quarantine";
import { SUSPENSION_RETENTION_MONTHS } from "@/lib/shared/account-suspension";
import { TEAM_JOIN_REQUEST_NOTICE_COOLDOWN_HOURS } from "@/lib/shared/team-join-request-notice";
import {
  TEAM_INVITE_NOTICE_COOLDOWN_HOURS,
  TEAM_INVITE_NOTICES_DAILY_CAP,
  TEAM_INVITE_NOTICES_PER_PLAYER_CAP,
  TEAM_NOTICE_DMS_HOURLY_CAP,
} from "@/lib/shared/team-invite-notice";
import { PUSH_SUBSCRIPTION_RETENTION_DAYS } from "@/lib/shared/push-notifications";
import { CONNECTION_LOG_RETENTION_DAYS } from "@/lib/shared/connection-logs";
import { SITE_VISITOR_RETENTION_MONTHS, SITE_VISIT_DETAIL_RETENTION_DAYS } from "@/lib/shared/site-visits";
import { DATA_CONTACT_NAME, DATA_CONTACT_ROLE, REPORT_FORM_NAME } from "@/lib/shared/legal-contact";
// Constantes seules : ce module est chargé sur chaque page par la modale des
// changements, il ne doit tirer ni le registre ni les conditions d'utilisation.
import {
  BOT_FEED_EVENT_RETENTION_DAYS,
  BOT_STAFF_LOG_RETENTION_DAYS,
  SITE_MINIMUM_AGE,
  SUPPORT_TICKET_RETENTION_MONTHS,
  WEB_ACCESS_LOG_FIELDS,
  WEB_ACCESS_LOG_RETENTION_DAYS,
} from "@/lib/shared/legal-durations";
import {
  ACCOUNT_DELETION_JOURNAL_RETENTION_DAYS,
  BACKUP_RETENTION_DAYS,
} from "@/lib/shared/account-deletion-journal";

/** Un changement du traitement des données, tel qu'il est présenté au joueur. */
export type PrivacyChange = {
  /**
   * Identifiant **stable** : c'est lui qu'on enregistre à la prise de connaissance. Le
   * renommer ferait réapparaître le changement à tous ceux qui l'ont lu.
   * Minuscules, chiffres et tirets (`PRIVACY_CHANGE_ID_PATTERN`).
   */
  id: string;
  /**
   * Date de publication, `AAAA-MM-JJ`, jour de Paris. Un compte **créé ce
   * jour-là ou après** ne voit pas le changement : il s'est inscrit sous la
   * politique déjà à jour. Poser la date de mise en production prévue : une
   * entrée datée du futur reste muette jusqu'à ce jour-là
   * (`publishedPrivacyChanges`) — annoncée plus tôt, elle décrirait une règle
   * qui ne s'applique pas encore.
   */
  publishedAt: string;
  /** Titre court, affiché en tête du changement et dans le message Discord. */
  title: string;
  /** Une ou deux phrases qui disent l'essentiel — reprises dans le message Discord. */
  summary: string;
  /** Le détail, une puce par règle. */
  details: readonly string[];
  /**
   * Les comptes concernés, quand ce ne sont pas **tous** ceux créés avant la
   * publication (`PrivacyAudience`). Absent : tout compte antérieur.
   */
  audience?: PrivacyAudience;
  /**
   * Liens vers les écrans où agir, rendus sous le détail par la modale. Le
   * message Discord ne les porte pas : il renvoie déjà au site.
   */
  links?: readonly PrivacyChangeLink[];
  /**
   * L'entrée annonce une version des conditions d'utilisation **à accepter**
   * (`TERMS_VERSION`) : le message privé qui la porte ne dit alors plus
   * « aucun accord » sans exception (`PRIVACY_DM_FRAME`).
   */
  asksTermsAcceptance?: true;
};

/** Un lien d'une entrée : chemin du site et libellé. */
export type PrivacyChangeLink = { href: string; label: string };

/**
 * Sous-ensemble de comptes auquel une entrée s'adresse, en plus de la date de
 * création. `GOOGLE_LINKED` : un compte qui porte une identité Google
 * (`bg_users.google_sub`). Le site ne sait pas par quelle porte un compte est
 * **né** — il ne garde que les identités rattachées —, si bien qu'un compte né
 * par Discord puis rattaché à Google est compté : une entrée ciblée ainsi doit
 * donc se rédiger au conditionnel (« a pu »). L'inverse échappe à la cible :
 * un compte né par Google puis détaché de Google (`google_sub` remis à `NULL`)
 * n'en garde aucune trace en base, et n'est donc pas compté — limite assumée,
 * faute d'un fait qui la lèverait sans nouvelle collecte.
 *
 * `LIVE_STAFF` : un compte qui peut s'inscrire comme caster — permission `live`
 * (administrateur, arbitre, caster), relue en base à chaque lecture : un compte
 * créé avant la publication qui la reçoit plus tard est alors informé ; un
 * compte qui la perd avant d'avoir lu ne l'est plus — il ne peut plus caster.
 * Un compte créé après la publication ne l'est jamais, comme pour toute entrée.
 */
export type PrivacyAudience = "GOOGLE_LINKED" | "LIVE_STAFF";

/**
 * Ce qu'on sait d'un compte pour décider des entrées ciblées. Un fait absent
 * vaut **faux** : dans le doute, une entrée ciblée se tait plutôt que d'être
 * montrée à qui elle ne parle pas.
 */
export type PrivacyAccountFacts = { googleLinked?: boolean; liveStaff?: boolean };

/** Une entrée s'adresse-t-elle à ce compte (date de création mise à part) ? */
export function privacyChangeReachesAccount(change: PrivacyChange, facts: PrivacyAccountFacts): boolean {
  switch (change.audience) {
    case undefined:
      return true;
    case "GOOGLE_LINKED":
      return facts.googleLinked === true;
    case "LIVE_STAFF":
      return facts.liveStaff === true;
    default:
      return false;
  }
}

/**
 * Pour chaque public, l'entrée est-elle une version de la politique ? Une table
 * complète : un public ajouté demain ne compile pas sans que la question soit
 * tranchée.
 */
const AUDIENCE_IS_POLICY_VERSION: Record<PrivacyAudience, boolean> = {
  GOOGLE_LINKED: false,
  LIVE_STAFF: true,
};

/**
 * L'entrée est-elle une **version de la politique** — publiée dans l'historique
 * de `/rgpd` et dans la date qui le coiffe ? Oui, sauf l'avis personnel
 * `GOOGLE_LINKED` : le reliquat d'une règle passée, qui ne change pas la
 * politique. Une entrée `LIVE_STAFF` en est une : la politique change pour
 * tous, seuls ceux qu'elle concerne sont avertis.
 */
export function isPrivacyPolicyVersion(change: PrivacyChange): boolean {
  return change.audience === undefined || AUDIENCE_IS_POLICY_VERSION[change.audience];
}

/**
 * Événement de fenêtre émis quand le joueur a pris connaissance des
 * changements présentés. Les autres modales de la mise en page racine (lancement d'un match)
 * attendent ce signal pour s'ouvrir : deux modales ouvertes ensemble se
 * disputeraient le piège de focus, et celle du dessous le gagnerait.
 */
export const PRIVACY_CHANGES_ANSWERED_EVENT = "bg:privacy-changes-answered";

/**
 * L'événement {@link PRIVACY_CHANGES_ANSWERED_EVENT}, dont `detail` dit si la
 * modale s'est fermée sur un **lien d'action** (le lecteur part agir sur
 * l'écran visé, qu'aucune autre fenêtre ne doit couvrir).
 */
export function privacyAnsweredEvent(followedLink: boolean): CustomEvent<{ followedLink: boolean }> {
  return new CustomEvent(PRIVACY_CHANGES_ANSWERED_EVENT, { detail: { followedLink } });
}

/** La modale de confidentialité s'est-elle fermée sur un lien d'action ? */
export function privacyFollowedLink(event: Event): boolean {
  const detail = (event as CustomEvent<{ followedLink?: unknown } | null>).detail;
  return detail?.followedLink === true;
}

/** Forme d'un identifiant de changement. */
export const PRIVACY_CHANGE_ID_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** Longueur maximale d'un identifiant — la colonne `change_id` est un `VARCHAR(80)`. */
export const PRIVACY_CHANGE_ID_MAX_LENGTH = 80;

/** Lien vers le paragraphe « Messages privés Discord de match » de `/rgpd`, cité par plusieurs entrées. */
const MATCH_DM_PARAGRAPH_LINK: PrivacyChangeLink = {
  href: "/rgpd#messages-de-match",
  label: "Lire le paragraphe « Messages privés Discord de match »",
};

/** Lien vers la section « Données collectées » de `/rgpd`, cité par plusieurs entrées. */
const DATA_COLLECTED_SECTION_LINK: PrivacyChangeLink = {
  href: "/rgpd#donnees-collectees",
  label: "Lire la section « Données collectées »",
};

/** Lien vers la section « Cookies & traceurs » de `/rgpd`. */
const COOKIES_SECTION_LINK: PrivacyChangeLink = {
  href: "/rgpd#cookies",
  label: "Lire la section « Cookies & traceurs »",
};

/**
 * Le registre, **dans l'ordre de publication** et en ajout seul : une entrée
 * publiée ne se retire ni ne se renomme (son identifiant est en base chez
 * chaque compte qui l'a lue), et son texte ne se modifie plus : qui l'a
 * acceptée ne la reverrait jamais, la correction n'atteindrait que ceux qui
 * ne l'ont pas encore lue. Un changement du traitement est une **nouvelle**
 * entrée ; une **information inexacte** sur un traitement resté le même
 * aussi — une entrée rectificative, qui dit ce qui était faux et ce qui est
 * vrai (`2026-10-rectificatifs-information`). Plusieurs rectifications prêtes
 * ensemble partent dans une seule entrée, donc une seule modale.
 */
export const PRIVACY_CHANGES: readonly PrivacyChange[] = [
  {
    id: "2026-09-recapitulatif-rgpd",
    publishedAt: "2026-09-23",
    title: "Récapitulatif des règles en vigueur",
    summary:
      "Nous avons revu la façon dont BlueGenji traite tes données. Voici, en une fois, les règles qui s'appliquent aujourd'hui à ton compte.",
    details: [
      "Aucune adresse e-mail n'est plus demandée ni conservée : celles collectées auparavant ont été supprimées. Ton compte ne tient qu'à des pseudonymes et aux identifiants techniques des services par lesquels tu te connectes (Google, Discord, Blizzard).",
      "Un compte ne se rattache plus à un autre par son adresse : c'est toi qui ajoutes ou retires un moyen de connexion, depuis « Applications connectées » dans Mon profil. Le dernier ne peut pas être retiré, sans quoi plus personne ne pourrait entrer.",
      "Ton tag Discord reste invisible de tous tant qu'il n'est pas certifié. Une fois certifié (par un code, ou en te connectant avec Discord), l'organisation peut le lire pour te joindre pendant un tournoi : les administrateurs en permanence, les arbitres tant que tu es engagé dans un tournoi en cours. Jamais le public.",
      "Si tu rattaches ton compte Battle.net, Blizzard renseigne ton BattleTag et le remplace à chaque connexion. Sa visibilité sur ton profil ne change pas.",
      "Ta photo de profil est copiée sur nos serveurs à la connexion : aucune page du site ne fait plus appel à Google pour l'afficher, et un avatar que tu masques l'est partout, accueil compris.",
      "Supprimer ton compte l'efface entièrement s'il n'a laissé aucune trace. S'il a joué ou organisé un tournoi, ou s'il possède une équipe, il est anonymisé et seul le palmarès sportif reste. Tu peux exporter tes données à tout moment depuis Mon profil.",
      "Seuls des cookies techniques sont déposés. La fréquentation du site est mesurée par une empreinte salée d'un secret que seule l'association détient : ni ton adresse IP ni ton compte ne sont enregistrés tels quels avec tes visites. Le flux d'activité public du bot n'affiche aucun identifiant Discord.",
      "Le journal d'activité que le staff suit sur Discord ne nomme aucun joueur : il parle d'équipes et écrit « un joueur », y compris en tournoi individuel.",
    ],
  },
  // Durées lues sur les constantes que `/rgpd` affiche déjà : la modale ne peut
  // pas annoncer une autre durée que la politique. Les changer est en soi un
  // changement du traitement — il appelle une **nouvelle** entrée.
  {
    id: "2026-09-sauvegardes-chiffrees",
    publishedAt: "2026-09-23",
    title: "Sauvegardes chiffrées et suppressions garanties",
    summary:
      `La plateforme est sauvegardée dans des archives chiffrées gardées ${BACKUP_RETENTION_DAYS} jours, et une suppression de compte reste acquise même si une sauvegarde est restaurée.`,
    details: [
      `La base de données est sauvegardée chaque semaine dans une archive chiffrée avant envoi, avec une clé que seule l'association détient, puis hébergée chez Microsoft (OneDrive), qui la stocke sans pouvoir la lire. Chaque archive est détruite au bout de ${BACKUP_RETENTION_DAYS} jours, sans passer par une corbeille.`,
      "Les images téléversées (avatars, logos) sont copiées, chiffrées, chaque heure. Une image retirée du site disparaît de la sauvegarde dans l'heure.",
      `Une donnée supprimée peut donc subsister jusqu'à ${BACKUP_RETENTION_DAYS} jours dans ces archives, qu'on ne peut pas corriger une à une. Pour qu'elle ne revienne jamais, chaque suppression de compte est notée dans un journal — numéro et date de création du compte, date de suppression, rien d'autre — gardé ${ACCOUNT_DELETION_JOURNAL_RETENTION_DAYS} jours : si une sauvegarde devait être restaurée, les suppressions intervenues depuis sont réappliquées avant la remise en service.`,
    ],
  },
  // Le masquage du BattleTag ne valait jusqu'ici pour personne d'autre que son
  // titulaire, alors que la modale de `/profil` annonçait déjà l'exception :
  // c'est l'**application** de la règle qui élargit qui le lit.
  {
    id: "2026-09-battletag-masque-matchs",
    publishedAt: "2026-09-24",
    title: "BattleTag masqué : lisible là où il sert à jouer",
    summary:
      "Un BattleTag masqué reste hors de ta fiche publique et de l'annuaire, mais les joueurs de tes matchs et l'arbitrage peuvent le lire tant que le tournoi n'est pas terminé.",
    details: [
      "Les autres joueurs d'un match que tu disputes (adversaires et coéquipiers) lisent ton BattleTag sur ta fiche, même masqué : c'est par lui qu'on s'ajoute en jeu pour lancer la partie.",
      "Les arbitres et les administrateurs le lisent aussi tant que tu es engagé dans un tournoi qui n'est pas terminé. En dehors, un administrateur ne voit pas un BattleTag masqué.",
      "Ces accès s'éteignent à la fin du tournoi. Pour ne plus communiquer ton BattleTag du tout, efface-le depuis Mon profil.",
    ],
  },
  // L'invite Google One Tap était chargée sur chaque page pour tout visiteur
  // sans session : Google était sollicité sans que personne l'ait demandé. Le
  // changement restreint qui lit la donnée — c'en est un quand même.
  {
    id: "2026-09-google-one-tap-connexion",
    publishedAt: "2026-09-24",
    title: "Google sollicité sur la seule page de connexion",
    summary:
      "L'invite « Continuer avec Google » ne se charge plus sur tout le site : seulement sur la page de connexion, et après que tu as accepté la politique de confidentialité.",
    details: [
      "Auparavant, tout visiteur non connecté chargeait l'invite de connexion de Google (Google One Tap) sur chaque page : Google recevait son adresse IP et la page consultée.",
      "Désormais, aucune page du site ne fait appel à Google, sauf la page de connexion, une fois la politique acceptée. Google peut y déposer un cookie « g_state » pour retenir que tu as fermé l'invite.",
      "Rien ne change pour ton compte : les moyens de connexion et les données conservées restent les mêmes.",
    ],
  },
  // Lancement des matchs : la modale présente à chaque partie d'un match les
  // contacts des autres — c'est un public de plus pour le tag Discord certifié,
  // et un nouveau public (le caster) pour le BattleTag.
  {
    id: "2026-09-lancement-des-matchs",
    publishedAt: "2026-09-25",
    title: "Lancement des matchs : tes contacts présentés à ton adversaire et au caster",
    summary:
      "Au lancement d'un match, les deux équipes et le caster voient le tag Discord certifié et le BattleTag d'un ou deux joueurs de chaque équipe.",
    details: [
      "Pour chaque équipe, le site présente le capitaine, un manager ou le propriétaire — en priorité un joueur dont le tag Discord ou le BattleTag est vérifié —, et un second joueur si c'est le seul moyen d'avoir à la fois un contact Discord et un BattleTag.",
      "Un tag Discord non certifié n'est jamais montré. Un BattleTag l'est même non vérifié, avec la mention « non vérifié » : c'est par lui qu'on s'ajoute en jeu.",
      "Le caster inscrit sur un match se présente de la même façon aux deux équipes, et voit leurs contacts : s'inscrire pour caster exige un tag Discord certifié et un compte Battle.net rattaché.",
      "Ces informations ne sont visibles qu'entre les parties du match, à partir de son lancement et jusqu'à ce qu'il soit terminé. Le site garde aussi l'heure à laquelle chaque partie s'est déclarée prête, avec le match.",
    ],
  },
  // La suppression change ce qu'elle emporte : l'effacement complet s'étend à
  // tout compte qui n'a joué aucun match, et le compte conservé perd son
  // pseudo au profit d'un pseudo d'emprunt, ses rôles et ses consentements.
  {
    id: "2026-09-suppression-pseudo-emprunt",
    publishedAt: "2026-09-25",
    title: "Suppression de compte : effacement élargi, pseudo de remplacement",
    summary:
      "Un compte supprimé qui n'a joué aucun match est désormais effacé entièrement. Un compte qui a joué garde ses résultats sous un pseudo d'emprunt.",
    details: [
      "Si tu n'as disputé aucun match (et que tu n'as organisé aucun tournoi, ne possèdes aucune équipe ni n'es inscrit à un tournoi individuel), la suppression efface ton compte entièrement — y compris si ton équipe avait été inscrite à un tournoi sans que tu joues.",
      "Si tu as joué, tes résultats restent, parce qu'ils appartiennent aussi aux équipes que tu as affrontées. Ton pseudo est alors remplacé par un pseudo d'emprunt tiré au hasard, et ta fiche indique clairement que le compte a été supprimé.",
      "Tout ce qui te désigne est effacé : tags Discord et de jeu, comptes de connexion, avatar, majorité, rôles sur le site et historique de tes consentements.",
      "Les comptes déjà supprimés suivent la même règle : ceux sans match sont effacés, les autres reçoivent un pseudo d'emprunt.",
    ],
  },
  // Un public de plus pour le tag Discord certifié — les autres joueurs —, sur
  // choix du joueur seulement : la case naît décochée.
  {
    id: "2026-09-tag-discord-visible-joueurs",
    publishedAt: "2026-09-25",
    title: "Tag Discord : visible des autres joueurs, si tu le choisis",
    summary: "Une case de Mon profil peut montrer ton tag Discord certifié aux autres joueurs ; elle naît décochée.",
    details: [
      "Cochée, elle rend ton tag Discord lisible sur ta fiche par tout joueur connecté, pour qu'on puisse t'ajouter sans passer par l'organisation. Un visiteur sans compte ne le voit jamais.",
      "Elle ne vaut que pour un tag certifié : un tag que tu n'as pas prouvé reste masqué de tous, case cochée ou non.",
      "La certification ne change pas : elle ouvre ton tag aux administrateurs, et aux arbitres pendant un tournoi — pas aux autres joueurs.",
    ],
  },
  // Trois traitements nouveaux d'un coup : les signalements (et ce qu'on en dit
  // aux personnes visées), le masquage d'un logo, et la trace de l'acceptation
  // des conditions d'utilisation. Durées lues sur les constantes du code.
  {
    id: "2026-09-signalements-conditions",
    publishedAt: "2026-09-25",
    title: "Signalements et contestation",
    summary: "Tu es prévenu d'un signalement qui te vise, et tu peux le contester.",
    details: [
      "Un signalement garde sa catégorie, sa description, les joueurs, équipes ou tournois désignés, le compte de son auteur et, s'il les indique, son nom et son adresse. Il est lu par les administrateurs, puis effacé " +
        `${REPORT_RETENTION_DAYS_AFTER_RESOLUTION} jours après son archivage — plus tard si un logo a été masqué ou supprimé à sa suite, jusqu'à l'échéance de la contestation.`,
      "Si un signalement te vise, toi ou une équipe dont tu es membre, tu reçois un message privé Discord (si ton compte Discord est rattaché ou ton tag certifié). Tu lis ce qui est reproché — jamais qui l'a signalé — et tu peux le contester ; une contestation rouvre un signalement archivé.",
      `Un logo d'équipe signalé peut être masqué : il n'est plus en ligne, et il est supprimé définitivement au bout de ${LOGO_QUARANTINE_MONTHS} mois sans contestation, ou rétabli si la contestation aboutit. Tes coéquipiers et toi en êtes prévenus.`,
      "L'acceptation des conditions d'utilisation (à la création du compte, d'une équipe, ou en recevant la gestion d'une équipe) est enregistrée avec sa date et sa version ; elle figure dans l'export de tes données.",
    ],
  },
  // Un usage nouveau de l'identifiant Discord (ou du tag certifié) : prévenir la
  // gestion d'une équipe qu'un joueur demande à la rejoindre.
  {
    id: "2026-09-demande-adhesion-discord",
    publishedAt: "2026-09-28",
    title: "Demandes pour rejoindre ton équipe annoncées sur Discord",
    summary: "Si tu gères une équipe, le bot te prévient en message privé quand un joueur demande à la rejoindre.",
    details: [
      "Le propriétaire et les managers d'une équipe reçoivent un message privé Discord à chaque demande d'adhésion, s'ils ont rattaché leur compte Discord ou certifié leur tag. Les autres membres ne reçoivent rien.",
      `Le message ne nomme pas le joueur : il renvoie à la fiche de l'équipe, où la demande s'accepte ou se refuse. Une même personne ne fait écrire le bot à une même équipe qu'une fois toutes les ${TEAM_JOIN_REQUEST_NOTICE_COOLDOWN_HOURS} heures.`,
    ],
  },  // Un traitement nouveau : l'abonnement d'un appareil aux notifications push,
  // et les sujets qu'un compte coupe. Durée lue sur la constante du code.
  {
    id: "2026-09-notifications-push",
    publishedAt: "2026-09-29",
    title: "Notifications push, si tu les actives",
    summary:
      "Tu peux être prévenu sur ton téléphone ou ton ordinateur du départ de tes matchs et de ce qui te concerne sur le site. Rien ne part sans ton accord.",
    details: [
      "Les notifications ne s'activent que sur ton geste, appareil par appareil, depuis « Mon profil » ; tu choisis les sujets, et tu les désactives quand tu veux.",
      "Le site garde l'adresse d'abonnement que ton navigateur lui donne et ses clés de chiffrement. Le message passe par le service de push de ton navigateur (Google, Mozilla, Apple ou Microsoft), chiffré pour ton seul appareil : ce service ne peut pas le lire.",
      `Un abonnement est effacé à sa désactivation, quand ton navigateur le révoque, avec ton compte, ou au bout de ${PUSH_SUBSCRIPTION_RETENTION_DAYS} jours sans notification remise. Aucune notification ne porte le pseudo d'un joueur.`,
    ],
  },
  // Une durée de conservation raccourcie : le détail de la mesure d'audience,
  // gardé jusqu'ici sans limite, est effacé après report en compteurs.
  {
    id: "2026-09-mesure-audience-duree",
    publishedAt: "2026-09-30",
    title: `Fréquentation du site : le détail des visites gardé ${SITE_VISIT_DETAIL_RETENTION_DAYS} jours`,
    summary: `Le détail des visites du site (page vue, date) est désormais effacé au bout de ${SITE_VISIT_DETAIL_RETENTION_DAYS} jours.`,
    details: [
      `Chaque visite gardait jusqu'ici, sans limite de durée, une empreinte salée du visiteur, la page vue et la date. Ce détail est maintenant effacé au bout de ${SITE_VISIT_DETAIL_RETENTION_DAYS} jours, après avoir été reporté dans un compteur par jour qui ne garde que le nombre de visites.`,
      "Pour compter les visiteurs uniques depuis la mise en service, le site garde une seule empreinte par visiteur, sans page ni date, avec la seule mention « connecté ou non ». Sans le secret du serveur, elle ne se rattache à personne ; l'association, qui le détient, peut la recalculer. Ni ton adresse IP ni ton compte ne sont enregistrés tels quels.",
    ],
  },
  // La connexion par Discord ne certifie plus le tag : l'exposition à
  // l'organisation ne naît plus que d'un geste distinct. Les certifications
  // déjà acquises à la connexion sont **gardées** — les défaire en silence
  // fermerait des inscriptions et couperait l'arbitrage en plein tournoi —,
  // et cette entrée est ce qui les signale à leur titulaire, avec le geste qui
  // les retire.
  {
    id: "2026-09-certification-discord-volontaire",
    publishedAt: "2026-09-30",
    title: "Tag Discord : la certification n'est plus automatique",
    summary:
      "Se connecter par Discord n'ouvre plus ton tag à l'organisation : tu le certifies toi-même, d'un clic, depuis ton profil.",
    details: [
      "Jusqu'ici, te connecter par Discord (bouton ou code en message privé) certifiait ton tag Discord, donc le rendait lisible des administrateurs, des arbitres pendant tes tournois, et des joueurs et du caster de tes matchs. Désormais, la connexion enregistre seulement ton pseudo Discord, invisible de tous ; c'est le bouton « Certifier mon tag » de « Mon profil » qui l'ouvre à l'organisation.",
      "Si ton tag a été certifié automatiquement, il le reste : l'organisation peut toujours te joindre pendant un tournoi. Pour retirer cette exposition, retire ton tag dans « Mon profil » : ta prochaine connexion par Discord le réenregistrera sans le certifier.",
      "Le pseudo, les identifiants de connexion et le compte reposent sur l'exécution du service que tu demandes, et non plus sur un consentement : la politique de confidentialité le précise. L'invite Google One Tap de la page de connexion ne s'affiche plus que si tu la demandes, par une case décochée par défaut.",
    ],
  },
  // L'invite Google One Tap est retirée : plus aucune page ne fait appel à
  // Google dans le navigateur. La même mise à jour nomme enfin, sur `/rgpd`,
  // les destinataires et les transferts hors UE qui existaient déjà.
  {
    id: "2026-10-retrait-google-one-tap",
    // Mergé le 2026-09-29 après-midi (#278), comme les deux entrées
    // précédentes (#272, mesure d'audience), et mis en ligne ensuite : daté,
    // comme elles, du **lendemain**. Un compte né le 29 avant le déploiement
    // s'est inscrit sous l'ancienne politique — dater du 29 le priverait pour
    // toujours de ces changements (dont la certification automatique de son
    // tag) ; dater du 30 ne montre au pire qu'un changement déjà en vigueur.
    // Octobre n'avait pas de raison d'être. L'identifiant, déjà publié, garde
    // son « 2026-10 ».
    publishedAt: "2026-09-30",
    title: "Plus d'invite Google, destinataires nommés",
    summary:
      "L'invite « Continuer avec Google » de la page de connexion est retirée : aucune page du site ne fait plus appel à Google dans ton navigateur. La politique de confidentialité nomme désormais chaque destinataire de tes données et les transferts hors de l'Union.",
    details: [
      "La case « Google One Tap » disparaît. Le cookie « g_state » que Google pouvait déposer n'est plus posé, et celui qui resterait est effacé à ta prochaine visite du site. Se connecter par Google passe toujours par le bouton de la page de connexion.",
      "Le site et le bot sont hébergés en France (à Caen). Une nouvelle section « Destinataires et transferts » de la politique de confidentialité dit ce qui part chez Discord, Google, Blizzard, le service de push de ton navigateur et Microsoft (sauvegardes chiffrées), et sur quel fondement un transfert vers les États-Unis repose.",
      "Rien ne change pour ton compte : les moyens de connexion (hors l'invite) et les données conservées restent les mêmes.",
    ],
  },  // Le reliquat de la connexion Google sans nom réel (#269) : la règle vaut
  // depuis le 30 septembre 2026, et les comptes créés avant gardent le pseudo
  // et la photo que Google leur a donnés. Décision : **rien n'est modifié
  // d'office** — ni renommage, ni masquage —, le titulaire est informé une
  // fois et invité à les changer. Ciblée sur les comptes qui portent une
  // identité Google (`GOOGLE_LINKED`) : le site ne sait pas par quelle porte
  // un compte est né, d'où le conditionnel. La date est celle de la règle, pas
  // celle du déploiement de cette entrée : c'est elle qui sépare les comptes
  // concernés des autres (`publishedAt` borne la création).
  {
    id: "2026-09-comptes-google-anterieurs",
    publishedAt: "2026-09-30",
    audience: "GOOGLE_LINKED",
    title: "Ton pseudo et ta photo ont pu venir de Google",
    summary:
      "Ton compte, créé avant le 30 septembre 2026, est relié à Google : son pseudo et sa photo ont pu venir de ton profil Google. Rien n'a été changé à ta place : vérifie-les dans « Mon profil ».",
    details: [
      "Jusqu'au 30 septembre 2026, un compte créé par une connexion Google recevait pour pseudo le nom de ce compte Google, souvent un prénom et un nom réels, et sa photo Google était copiée sur le site et affichée aux autres membres. Depuis, un compte créé par Google reçoit un pseudo neutre, et la photo importée reste masquée tant que tu ne choisis pas de l'afficher.",
      "Rien n'a été modifié sur ton compte. Si ton pseudo est ton nom réel, remplace-le. Si ta photo vient de Google et que tu ne veux pas la montrer, change-la, supprime-la, ou décoche « Avatar » dans la section « Confidentialité » pour la masquer.",
      "Si ton compte a été créé autrement (Discord, Blizzard) ou si tu as déjà changé ton pseudo et ta photo, tu n'as rien à faire.",
    ],
    links: [
      { href: "/profil#identite", label: "Changer mon pseudo ou mon avatar" },
      { href: "/profil#confidentialite", label: "Masquer mon avatar" },
    ],
  },
  // La base légale des signalements change pour cinq catégories : une
  // demande RGPD, une notification de droit d'auteur ou de modération, une
  // demande à l'hébergeur et une contestation reposent sur l'obligation légale, plus sur
  // un consentement qui n'était pas libre — le droit de le retirer disparaît
  // donc pour elles, et une adresse devient exigée d'un compte sans Discord
  // prouvé (RGPD, hébergeur). Daté du lendemain du déploiement, comme les
  // entrées précédentes : un compte né le jour même, avant la mise en ligne,
  // s'est inscrit sous l'ancienne politique.
  {
    id: "2026-10-signalements-base-legale",
    publishedAt: "2026-10-01",
    title: "Signalements : plus de case d'accord pour exercer un droit",
    summary:
      "Une demande RGPD, un signalement de droit d'auteur, un contenu signalé en modération, une demande à l'hébergeur ou une contestation n'exigent plus de cocher une case d'accord : l'association est tenue de les traiter. Pour les autres signalements, rien ne change.",
    details: [
      "Ces catégories reposent désormais sur l'obligation légale de l'association (RGPD, art. 12 ; règlement européen sur les services numériques, art. 11, 16 et 20), et non plus sur ton consentement : il n'y a donc plus de consentement à retirer pour elles, mais ta demande est toujours traitée. Tu gardes tes droits d'accès et de rectification ; l'effacement attend que la demande soit traitée, l'association étant tenue de la traiter (RGPD, art. 17.3.b).",
      "Une demande RGPD, une demande à l'hébergeur ou une contestation demande une adresse électronique si ton tag Discord n'est pas certifié : le site n'envoie aucun courriel, et sans elle l'association ne pourrait pas te répondre.",
      "L'auteur d'un signalement de droit d'auteur reçoit un accusé de réception, puis la décision prise et les voies de recours, à l'adresse qu'il indique.",
    ],
    links: [{ href: "/rgpd#signalements", label: "Lire la section « Signalements »" }],
  },
  // L'auteur d'un signalement de contenu peut contester la décision prise (DSA
  // art. 20.1) : son signalement est donc gardé le temps de ce délai, au lieu
  // de trente jours après l'archivage — une durée de conservation qui change.
  {
    id: "2026-10-signalements-contestation-auteur",
    publishedAt: "2026-10-01",
    title: "Signalements : l'auteur peut contester la décision",
    summary: `Si tu signales un contenu (droit d'auteur, modération) depuis ton compte, tu peux désormais contester la décision prise, y compris celle de ne pas agir. Ton signalement est gardé ${LOGO_QUARANTINE_MONTHS} mois après sa résolution, au lieu de 30 jours, le temps de ce délai.`,
    details: [
      "La contestation se fait par la catégorie « Contestation » du formulaire « Signaler un problème », une fois le signalement archivé. Elle est lue par les administrateurs de l'association ; les personnes visées n'en sont pas informées.",
      `Un signalement de bug, une demande RGPD ou à l'hébergeur, ou un signalement envoyé sans compte, est toujours effacé ${REPORT_RETENTION_DAYS_AFTER_RESOLUTION} jours après son archivage — plus tard si un logo ou un avatar a été masqué ou supprimé à sa suite.`,
    ],
    links: [{ href: "/rgpd#signalements", label: "Lire la section « Signalements »" }],
  },
  // Ce qu'une suppression emporte change : l'anonymisation effaçait le détail
  // des acceptations des conditions d'utilisation mais gardait, sans limite,
  // la dernière version acceptée et sa date sur le compte anonymisé.
  {
    id: "2026-10-anonymisation-conditions",
    publishedAt: "2026-10-01",
    title: "Suppression du compte : l'acceptation des conditions part aussi",
    summary:
      "Quand un compte supprimé est gardé sous un pseudo d'emprunt (parce qu'il a joué des matchs), la dernière version des conditions d'utilisation qu'il avait acceptée et sa date sont désormais effacées, comme le détail de ses acceptations l'était déjà.",
    details: [
      "Rien ne change tant que ton compte existe : l'acceptation des conditions reste conservée pour la durée du compte.",
    ],
  },
  // Une collecte nouvelle, et une durée qui survit à la suppression du compte :
  // l'adresse IP de chaque connexion, gardée un an au titre de l'obligation
  // légale de l'hébergeur (LCEN art. 6) — le registre disait « jamais écrite ».
  {
    id: "2026-10-journal-connexions",
    publishedAt: "2026-10-01",
    title: `Connexions : adresse IP gardée ${CONNECTION_LOG_RETENTION_DAYS} jours`,
    summary: `À chaque connexion, le site note désormais ton adresse IP, la date et l'heure, et le moyen de connexion utilisé. Ces données sont gardées ${CONNECTION_LOG_RETENTION_DAYS} jours (un an), même si tu supprimes ton compte : la loi l'impose à l'association, qui héberge les contenus publiés par ses membres.`,
    details: [
      "Elles ne servent à rien d'autre : aucun écran du site ne les affiche, et elles ne sont communiquées qu'à une autorité judiciaire qui les requiert (loi pour la confiance dans l'économie numérique, art. 6).",
      "Tu les retrouves dans l'export de tes données, depuis « Mon profil », tant que ton compte existe.",
    ],
    links: [{ href: "/rgpd#donnees-connexion", label: "Lire la politique de confidentialité" }],
  },
  // Entrée **d'information** : aucun traitement ne change. Trois annonces
  // publiées disaient inexactement un traitement resté le même — les
  // sauvegardes (`2026-09-sauvegardes-chiffrees` : détenteur de la clé, portée
  // du rejeu), la lecture du tag certifié par l'arbitrage
  // (`2026-09-recapitulatif-rgpd` : « tournoi en cours » là où
  // `isInActiveTournament` dit « non terminé ») et l'empreinte de mesure
  // d'audience (pseudonymisée, pas anonyme). Une entrée publiée ne se réécrit
  // pas : ses lecteurs ne la reverraient jamais. Regroupées ici pour ne
  // présenter qu'une modale.
  {
    id: "2026-10-rectificatifs-information",
    publishedAt: "2026-10-01",
    title: "Trois précisions sur nos annonces précédentes",
    summary:
      "Trois informations données dans nos annonces précédentes étaient inexactes : les voici corrigées. Rien ne change dans le traitement de tes données.",
    details: [
      `Sauvegardes : la clé de chiffrement n'est pas détenue par « l'association » en général, mais par le seul responsable technique de l'association, qui est aussi l'hébergeur du site ; elle n'est jamais transmise à Microsoft. Et si une sauvegarde devait être restaurée, seules les suppressions de compte intervenues depuis sont réappliquées : un autre effacement postérieur à l'archive (tag ou BattleTag retiré, moyen de connexion détaché, réglage de visibilité modifié…) reviendrait avec elle (une archive est gardée ${BACKUP_RETENTION_DAYS} jours au plus).`,
      "Tag Discord certifié : les arbitres peuvent le lire dès que tu es engagé (seul ou avec ton équipe) dans un tournoi qui n'est pas terminé — y compris pendant les inscriptions —, et non seulement pendant un tournoi en cours.",
      "Mesure d'audience : l'empreinte enregistrée à chaque visite est une donnée pseudonymisée, pas anonyme. Sans le secret du serveur, elle ne se rattache à personne ; mais l'association, qui le détient, peut recalculer l'empreinte d'un compte, ou d'une adresse IP associée à un navigateur, et retrouver les visites correspondantes.",
    ],
    links: [
      { href: "/rgpd#audience", label: "Lire la section « Mesure d'audience »" },
      { href: "/rgpd#destinataires", label: "Lire la section « Destinataires et transferts »" },
    ],
  },
  // Le traitement T06 change : un droit d'opposition appliqué par le site
  // (GPC, DNT, bouton) et une durée de conservation des empreintes, jusque-là
  // illimitée. Entrée distincte de la précédente — qui annonce « rien ne
  // change dans le traitement » — mais datée du même jour, pour paraître dans
  // la même modale.
  {
    id: "2026-10-mesure-audience-opposition",
    publishedAt: "2026-10-01",
    title: "Mesure d'audience : opposition et durée limitée",
    summary: `Tu peux désormais t'opposer à la mesure d'audience depuis la page RGPD, et le site respecte les signaux Global Privacy Control et Do Not Track de ton navigateur : une visite refusée n'est pas enregistrée (le serveur relit ces signaux lui-même). L'empreinte gardée pour compter les visiteurs uniques est effacée ${SITE_VISITOR_RETENTION_MONTHS} mois après ta dernière visite, au lieu d'être gardée sans limite.`,
    details: [
      "Ton choix est retenu dans ton navigateur par un cookie qui ne contient que la valeur « 1 », jamais d'identifiant ; il se défait par le même bouton. Un signal du navigateur se règle, lui, dans le navigateur.",
      `Les empreintes enregistrées avant ce changement sont datées de sa mise en place : leur dernière visite n'avait pas été conservée. Le détail des visites reste effacé au bout de ${SITE_VISIT_DETAIL_RETENTION_DAYS} jours, comme avant.`,
    ],
    links: [{ href: "/rgpd#audience", label: "Lire la section « Mesure d'audience »" }],
  },
  // Une personne est désormais chargée des demandes relatives aux données :
  // l'hébergeur technique du site, là où la politique disait qu'aucune n'était
  // désignée. Le moyen d'exercer ses droits change, et avec lui un
  // destinataire : un courriel arrive dans une messagerie hébergée par
  // Microsoft (registre, T11) — c'est une information due à chaque compte. Entrée à part plutôt que
  // quatrième point de `2026-10-rectificatifs-information`, qui annonce des
  // corrections d'annonces passées : même date, donc même modale. Le message
  // privé, lui, peut la reporter au suivant si les entrées du jour dépassent
  // ensemble `PRIVACY_DM_MAX_LENGTH` (`privacyChangesForOneMessage`) — c'est
  // la règle commune de la file, pas une exception à celle-ci. Le résumé, seul
  // champ repris dans le message privé Discord, ne nomme personne
  // (`lib/shared/log-privacy.ts`) : le nom ne figure que dans le détail,
  // affiché par la modale du site.
  {
    id: "2026-10-contact-donnees",
    publishedAt: "2026-10-01",
    title: "Une personne à contacter pour tes données",
    summary: `Pour exercer tes droits sur tes données ou poser une question à leur sujet, tu peux maintenant t'adresser directement à la personne que l'association a chargée de ces demandes, l'${DATA_CONTACT_ROLE}, par courriel ou par téléphone. Le formulaire du site reste ouvert.`,
    details: [
      `Cette personne est ${DATA_CONTACT_NAME}. Ses coordonnées se lisent dans la politique de confidentialité et les mentions légales du site. Le formulaire « ${REPORT_FORM_NAME} », catégorie RGPD, et les coordonnées de l'association restent ouverts.`,
      `Un courriel que tu lui envoies, et la réponse qu'il t'adresse par courriel, passent par sa messagerie personnelle, hébergée par Microsoft (Outlook.com, possibles transferts vers les États-Unis), qui peut les lire ; un appel, un SMS ou un message vocal passe par son opérateur téléphonique. Ta demande et la réponse — courriel, SMS, message vocal ou trace d'appel — sont gardées le temps de la traiter, puis ${REPORT_RETENTION_DAYS_AFTER_RESOLUTION} jours après sa clôture, comme une demande RGPD faite depuis le formulaire.`,
      "Ce n'est pas un délégué à la protection des données au sens du RGPD : l'association reste responsable du traitement de tes données et de la réponse à tes demandes.",
    ],
    links: [{ href: "/rgpd#exercer-vos-droits", label: "Lire la section « Exercer vos droits »" }],
  },
  // Un traitement nouveau : la suspension d'un compte, qui garde une décision
  // (faits retenus, clause, dates) sur le compte visé. Et une base légale
  // désormais dite pour toute la modération des contenus contraires aux
  // règles — l'intérêt légitime, contre lequel s'exerce le droit d'opposition.
  // Le résumé, repris en message privé Discord, ne nomme personne.
  {
    id: "2026-10-suspension-comptes",
    publishedAt: "2026-10-01",
    title: "Suspension d'un compte par la modération",
    summary: `La modération peut désormais suspendre un compte contraire aux conditions d'utilisation : ses sessions sont fermées et la connexion refusée tant que la suspension court. La décision (faits retenus, clause invoquée, dates) est gardée le temps de la suspension, puis ${SUSPENSION_RETENTION_MONTHS} mois pour pouvoir la contester.`,
    details: [
      "Le titulaire reçoit la décision et ses motifs en message privé Discord si son compte y est rattaché, et à chaque tentative de connexion pendant la suspension. Il la conteste sans se connecter, par « Signaler un problème » (catégorie « Autre »), puis, le cas échéant, devant le juge.",
      "La modération des contenus et des comptes contraires aux conditions d'utilisation — masquage ou retrait d'une image, suspension — repose sur l'intérêt légitime de l'association à faire respecter ses règles. Une image retirée hors de tout signalement l'est désormais sur un motif écrit, envoyé avec la décision.",
      "Une suspension figure dans l'export de tes données, et disparaît avec ton compte ou à son anonymisation.",
    ],
    links: [{ href: "/rgpd#signalements", label: "Lire la section « Signalements »" }],
  },
  // Le registre couvre désormais ce que l'association faisait déjà sans le
  // déclarer : portail de support, retransmission des matchs, journaux du
  // serveur web, courriel Gmail de l'association (Google, destinataire jamais
  // nommé) ; et l'âge minimum, annoncé sur `/rgpd` sans entrée jusqu'ici.
  // Mêmes date et modale que les entrées du 1er octobre, pas encore publiées
  // au moment de l'écrire. Le résumé, repris en message privé Discord, reste
  // court et ne nomme personne.
  {
    id: "2026-10-registre-complete",
    publishedAt: "2026-10-01",
    title: "Support, retransmissions et courriel de l'association",
    summary:
      "La politique de confidentialité décrit désormais le portail de support, la retransmission des matchs, les journaux techniques du serveur web et le courriel de l'association. Elle précise aussi l'âge minimum pour créer un compte.",
    details: [
      `Portail de support (Spiceworks) : un ticket y est gardé le temps de son traitement, puis ${SUPPORT_TICKET_RETENTION_MONTHS} mois après sa clôture.`,
      "Retransmission des matchs (YouTube, Twitch ou Kick) : ton pseudo et le nom de ton équipe peuvent apparaître à l'écran, et le lien de la rediffusion reste avec le match. Tu peux t'y opposer par « Signaler un problème », catégorie RGPD.",
      `Serveur web : chaque requête (${WEB_ACCESS_LOG_FIELDS}) est notée dans un journal technique gardé ${WEB_ACCESS_LOG_RETENTION_DAYS} jours au plus, pour la sécurité du site.`,
      `Courriel de l'association : c'est une messagerie Gmail, que Google héberge et peut lire (possibles transferts vers les États-Unis). Une demande reçue par ce courriel ou par le téléphone de l'association est gardée le temps de la traiter, puis ${REPORT_RETENTION_DAYS_AFTER_RESOLUTION} jours après sa clôture.`,
      `Âge minimum : il faut avoir au moins ${SITE_MINIMUM_AGE} ans pour créer un compte. Le site ne demande pas de date de naissance et ne vérifie pas l'âge.`,
      `Données de connexion : le journal légal des connexions ne note que les ouvertures de session (sans port source), et les informations fournies à la création de ton compte partent avec lui (hors les copies de sauvegarde chiffrées, effacées au bout de ${BACKUP_RETENTION_DAYS} jours, et la mention de ta suppression au journal qui la rejoue après une restauration, gardée ${ACCOUNT_DELETION_JOURNAL_RETENTION_DAYS} jours ; le reste de ce qui subsiste est détaillé au registre).`,
    ],
    links: [
      { href: "/rgpd#destinataires", label: "Lire la section « Destinataires et transferts »" },
      { href: "/rgpd#age-minimum", label: "Lire le paragraphe « Âge minimum »" },
    ],
  },
  // Changement de sous-traitant et de lieu : les sauvegardes quittent le
  // OneDrive personnel de l'hébergeur (lieu non garanti, transfert possible
  // vers les États-Unis) pour Hetzner, en Allemagne, le 1er octobre 2026 en
  // production. Daté du lendemain de la mise en ligne de cette entrée, comme
  // les précédentes. Les précisions du même lot (Spiceworks sous-traitant,
  // retransmission sans transfert par le site) y sont jointes.
  {
    id: "2026-10-sauvegardes-hetzner",
    publishedAt: "2026-10-02",
    title: "Sauvegardes hébergées en Allemagne",
    summary:
      "Depuis le 1er octobre 2026, les sauvegardes chiffrées du site et du bot sont envoyées chez Hetzner, en Allemagne, et non plus chez Microsoft (OneDrive) : elles restent dans l'Union européenne.",
    details: [
      "Hetzner Online GmbH stocke les copies de sauvegarde dans l'Union européenne, comme sous-traitant, et ne peut pas les lire : elles sont chiffrées avant envoi, avec des clés que seul l'hébergeur du site détient. Les durées de conservation ne changent pas.",
      "Microsoft ne reçoit plus de nouvelle sauvegarde. Il reste destinataire de la messagerie de la personne à contacter pour tes demandes relatives à tes données.",
      "Portail de support : Spiceworks y agit comme sous-traitant de l'association, et ses transferts vers les États-Unis reposent sur le Data Privacy Framework.",
      "Retransmission des matchs : seuls ton pseudo, le nom de ton équipe et tes résultats en jeu apparaissent, jamais de webcam ni de chat vocal ; le site ne transmet rien aux plateformes de diffusion. Tu peux t'y opposer et apparaître sous un nom neutre.",
    ],
    links: [
      { href: "/rgpd#destinataires", label: "Lire la section « Destinataires et transferts »" },
      { href: "/rgpd#retransmission", label: "Lire le paragraphe « Retransmission des matchs »" },
    ],
  },
  // Durées nouvelles côté bot (blueGenjiBot, ménage de nuit) : fil d'activité,
  // journal privé du staff, messages d'une exclusion levée, copie laissée par
  // une restauration, désormais faite sans passer par Discord. Daté du
  // lendemain de la mise en ligne, comme les précédentes.
  {
    id: "2026-10-bot-durees-journaux",
    publishedAt: "2026-10-02",
    title: "Bot Discord : journaux et fil d'activité limités dans le temps",
    summary:
      "Le bot Discord BlueGenji efface désormais son fil d'activité et son journal du staff au bout d'une durée fixe, et les messages d'une exclusion prononcée désormais dès qu'elle est levée.",
    details: [
      `Fil d'activité public de la page du bot (heure, serveur, niveau ou rôle de chaque annonce) : ${BOT_FEED_EVENT_RETENTION_DAYS} jours, puis supprimé.`,
      `Journal privé du staff, et messages privés du bot à son titulaire : un an (${BOT_STAFF_LOG_RETENTION_DAYS} jours), puis supprimés.`,
      "Exclusion du relais prononcée à partir de maintenant : son avis et son motif sont supprimés, du journal comme des messages privés, dès qu'elle est levée.",
      "Commandes /scrim et /recrute : le niveau et le rôle se choisissent maintenant dans une liste, plus de texte libre pour les nouvelles annonces.",
      `Restauration d'une sauvegarde du bot : elle se fait sur la machine du bot, la base ne transite plus par Discord ; la copie de la base précédente est supprimée au plus tard après ${BACKUP_RETENTION_DAYS} jours.`,
    ],
    links: [{ href: "/privacy-policy-bot", label: "Lire la politique de confidentialité du bot" }],
  },
  {
    id: "2026-10-scores-map-par-map",
    publishedAt: "2026-10-06",
    title: "Scores de match : le détail map par map et les codes de replay",
    summary:
      "Un score de match se saisit désormais map par map, chaque map avec le code de replay de la partie.",
    details: [
      "Chaque map d'un match porte son score et son code de replay ; le score du match en découle.",
      "Un code de replay permet de revoir la partie en jeu, et d'y lire les identifiants de jeu des joueurs présents, y compris un BattleTag masqué sur le site.",
      "Les codes enregistrés par l'arbitrage ou retenus comme résultat sont visibles des membres connectés sur la fiche du tournoi, pour qu'un match diffusé en direct et un match qui ne l'est pas offrent les mêmes informations ; ceux d'une proposition d'équipe en attente, des seules deux équipes du match et de l'arbitrage. Ils sont gardés avec le résultat qu'ils documentent.",
      "Le site retient quel compte a saisi le détail ; ce lien est effacé à la suppression du compte, et figure dans l'export de vos données.",
      "Un détail qui n'explique plus le résultat retenu (score corrigé par l'arbitrage) est effacé. La partie reste conservée par l'éditeur du jeu : supprimer son compte n'efface pas ses identifiants d'un replay, et les codes restent attachés au résultat.",
    ],
    links: [{ href: "/rgpd", label: "Lire la politique de confidentialité" }],
  },
  {
    id: "2026-10-code-replay-facultatif-arbitrage",
    publishedAt: "2026-10-08",
    title: "Scores de match : code de replay facultatif pour l'arbitrage",
    summary:
      "Un score ne se saisit plus que map par map ; l'arbitrage peut enregistrer une map sans son code de replay.",
    details: [
      "Le score d'un match ne se saisit plus que map par map, arbitrage compris : il n'existe plus de score posé à la main.",
      "Quand le replay d'une partie est perdu, l'arbitrage peut enregistrer la map sans code de replay : elle s'affiche « Pas de code de replay », et aucun code n'est alors collecté.",
      "Les équipes fournissent toujours le code de replay de chaque map qu'elles déclarent.",
    ],
    links: [{ href: "/rgpd", label: "Lire la politique de confidentialité" }],
  },
  // Qui lit la fiche d'un tournoi : plus seulement les membres connectés, tout
  // visiteur (`/suivre/tournois/[id]`, docs/features/SPECTATOR_VIEW.md). Daté
  // du lendemain de la mise en ligne, comme les précédentes.
  {
    id: "2026-10-suivi-tournoi-sans-compte",
    publishedAt: "2026-10-09",
    title: "Tournois : la fiche se suit aussi sans compte",
    summary:
      "La fiche d'un tournoi publié se consulte désormais sans se connecter : plateau, scores, classements, noms des équipes et pseudos des joueurs engagés.",
    details: [
      "Un visiteur sans compte suit le tournoi à l'adresse /suivre/tournois/… : il y lit ce que les retransmissions et Discord montrent déjà — noms des équipes, pseudos des joueurs engagés, scores, classements, pseudo du caster d'un match —, ainsi que les logos des équipes et, pour un tournoi individuel, l'avatar de chaque joueur engagé (sauf s'il l'a masqué) et son numéro de compte interne, qui porte sa marque du podium, ainsi que les pénalités d'une BlueGenji Survie (engagé, manche, points), sans leur motif ni l'arbitre qui les a posées.",
      "Les codes de replay n'y figurent pas : ils restent réservés aux membres connectés.",
      "La page est servie depuis une copie partagée, renouvelée au plus tard toutes les deux minutes et demie : un changement de pseudo, un avatar masqué ou une suppression de compte peut y apparaître avec ce délai.",
      "La page est exclue des moteurs de recherche et n'ouvre aucune session. Comme toute page du site, sa visite est comptée par la mesure d'audience, sauf opposition ; l'adresse IP du visiteur n'y sert par ailleurs qu'à limiter le nombre de lectures, en mémoire.",
      "Tu peux t'opposer à l'affichage de ton pseudo, comme pour la retransmission des matchs.",
    ],
    links: [{ href: "/rgpd#suivi-sans-compte", label: "Lire le paragraphe « Suivre un tournoi sans compte »" }],
  },
  // Lot i18n 9-3 : la langue du compte (`bg_users.locale`) choisit celle des
  // notifications push. `publishedAt` : lendemain de la mise en ligne
  // (fusion et déploiement le 13 octobre 2026).
  {
    id: "2026-10-langue-du-compte",
    publishedAt: "2026-10-14",
    title: "Notifications : dans la langue de ton compte",
    summary:
      "Ton compte retient désormais une langue, français ou anglais : les notifications push te parviennent dans cette langue.",
    details: [
      "La langue du compte est celle de la page du site d'où tu t'es connecté la dernière fois (une connexion lancée d'ailleurs, par un lien ou un favori, ne la change pas, ni une connexion par le bouton Google, Discord ou Blizzard depuis un navigateur qui ne l'indique pas (trop ancien, ou qui retire cette indication) ; le français par défaut, notamment pour un compte qui ne s'est pas reconnecté depuis ce changement) ; tu peux la changer dans « Mon profil », section Notifications — ce choix vaut jusqu'à ta prochaine connexion faite dans l'autre langue.",
      "Le site ne garde que ce choix (français ou anglais), le temps du compte. Il figure dans l'export de tes données et revient au français si le compte est anonymisé.",
      "Les messages Discord, eux, restent en français.",
    ],
    links: [{ href: "/rgpd#notifications", label: "Lire la section « Notifications push »" }],
  },
  // PR #441 : l'horaire d'un match annoncé dès qu'il est posé, changé ou
  // retiré (et l'engagée retirée d'un match prévenue), un seul rappel dans
  // les 24 h qui précèdent le coup d'envoi, un nouveau sujet push pour le staff des tournois. `publishedAt` :
  // lendemain de la mise en ligne.
  {
    id: "2026-10-horaires-de-match",
    publishedAt: "2026-10-15",
    title: "Horaires de match annoncés, changés ou retirés",
    summary:
      "Quand l'arbitrage pose, change ou retire l'horaire d'un de tes matchs, tu en es prévenu ; un seul rappel reste, dans les 24 h qui précèdent le coup d'envoi.",
    details: [
      "L'annonce part aux membres des deux équipes du match (coachs et managers compris ; aux deux joueurs en tournoi individuel) — dès que l'horaire est posé si les deux camps sont connus, sinon à l'approche du match (dans les 48 h qui précèdent) —, en message privé Discord et en notification push si tu les as activées (sujet « Horaires et rappels de match »). Tu es aussi prévenu quand une mise à jour du tournoi te retire, toi ou ton équipe, d'un match dont tu avais reçu l'horaire. Dans un tournoi dont l'arbitrage ne planifie pas les matchs, un horaire retiré n'est pas annoncé : sans horaire, le match part en lancement dès qu'il est jouable.",
      "Le sujet « Horaires et rappels de match » de « Mon profil » ne règle que les notifications push, pas ces messages privés.",
      "Les rappels une semaine et une heure avant le match disparaissent.",
      "Ces messages ne portent aucun pseudo de joueur : des noms d'équipe, ou « Ton match » en tournoi individuel.",
      "Le site garde, avec le match, l'horaire qui a été annoncé, pour te dire « au lieu du … » s'il change ; il ne garde pas le texte des messages.",
      "Si tu fais partie du staff des tournois et que tu as activé les notifications push, tu es aussi prévenu quand un autre membre planifie un match, ou en change ou en retire l'horaire, et quand une mise à jour du tournoi supprime un match planifié (sujet « Matchs planifiés », que tu peux couper dans « Mon profil »). Chaque horaire posé, changé ou retiré par l'arbitrage est consigné au journal d'activité du staff : sans nom sur Discord, avec le pseudo et l'identifiant de compte de son auteur dans les journaux du serveur.",
    ],
    links: [
      { href: "/rgpd#notifications", label: "Lire la section « Notifications push »" },
      { href: "/rgpd#exercer-vos-droits", label: "Lire la section « Exercer vos droits »" },
    ],
  },
  // PR #442 : le début d'un match diffusé annoncé à tout le serveur Discord
  // de l'association (#live, @everyone), avec les noms d'équipe — nouveaux
  // destinataires et transfert vers Discord (registre, T16). `publishedAt` :
  // lendemain de la mise en ligne prévue.
  {
    id: "2026-10-annonce-des-matchs-diffuses",
    publishedAt: "2026-10-15",
    title: "Matchs diffusés annoncés sur Discord",
    summary:
      "Au début d'un match diffusé en direct, le bot l'annonce à tout le serveur Discord de l'association, avec le nom des deux équipes.",
    details: [
      "L'annonce part dans le salon #live du serveur Discord de l'association, avec une mention @everyone : le nom des deux équipes, celui du tournoi et le lien de la diffusion.",
      "Elle ne porte aucun pseudo de joueur : en tournoi individuel, chaque engagé s'écrit « un joueur ».",
      "Le site ne garde qu'une trace de l'annonce (le match, les identifiants de ses deux engagés et sa date), effacée avec le match. Le message reste dans le salon, chez Discord (États-Unis), jusqu'à sa suppression par l'association.",
    ],
    links: [
      { href: "/rgpd#retransmission", label: "Lire le paragraphe « Retransmission des matchs »" },
      { href: "/rgpd#destinataires", label: "Lire la section « Destinataires et transferts »" },
    ],
  },
  // LEGAL-FOLLOWUP-444 : base légale du pseudo solo dans #live (exécution du
  // service, décision du 2026-10-14), alerte AutoMod (T16), conservation du
  // choix des messages de match (intérêt légitime du joueur) et ligne de fin
  // de ces messages. Datée du jour de la mise en ligne (décision du 2026-10-15 :
  // la date de déploiement), d'où sa place avant les entrées du 16 octobre. Elle porte
  // aussi l'annonce des conditions d'utilisation en version 4 (même règle) :
  // la modale et le message privé de ce registre sont le seul canal qui touche
  // **chaque** compte une fois — la modale des conditions ne s'ouvre d'elle-même
  // qu'aux gérants d'équipe, et celle de `/connexion` qu'à un navigateur qui ne les a
  // pas encore acceptées.
  {
    id: "2026-10-base-pseudo-live-et-automod",
    title: "Ton pseudo dans #live : base légale précisée, conditions d'utilisation mises à jour",
    publishedAt: "2026-10-15",
    summary:
      "En tournoi individuel, ton pseudo dans l'annonce #live repose sur l'exécution du service auquel tu t'inscris, et non sur l'intérêt légitime ; un blocage ou un signalement AutoMod peut en faire parvenir le texte aux modérateurs du serveur Discord. Les conditions d'utilisation passent en version 4 pour le dire.",
    details: [
      "Annonce #live d'un tournoi individuel : ton pseudo public y figure au titre de l'exécution du service — l'annonce fait partie du tournoi auquel tu t'inscris —, et non plus de l'intérêt légitime. Rien ne change dans les faits : pas de nom neutre pour cette annonce, ne pas t'inscrire reste le moyen de ne pas y être nommé, et une annonce passée est supprimée sur demande (« Signaler un problème », catégorie RGPD).",
      "Si une règle AutoMod de Discord bloque ou signale une annonce #live, son texte (ton pseudo compris en tournoi individuel) peut parvenir au salon d'alertes des modérateurs du serveur Discord de l'association, où il reste jusqu'à sa suppression par les modérateurs ou sur demande (« Signaler un problème », catégorie RGPD).",
      "Messages privés de match : chacun se termine désormais par une ligne qui dit où les couper (« Mon profil », section Notifications). Le site garde ton choix dans ton intérêt légitime : c'est ce qui lui permet de l'honorer.",
      "Conditions d'utilisation : la version 4, en vigueur depuis le 14 octobre 2026, reprend cette règle de l'annonce #live. Relis-les : la page de connexion te les présente de nouveau tant qu'elles n'ont pas été acceptées dans ton navigateur et, si tu gères une équipe sans les avoir déjà acceptées, avant ton prochain geste de gestion. À la connexion, ton compte n'enregistre plus une acceptation seulement gardée par ton navigateur (peut-être celle d'une autre personne) : seule compte celle que tu viens de faire sur la page de connexion, si tu lances la connexion depuis cette page (ou y saisis le code Discord) dans les dix minutes.",
    ],
    links: [
      { href: "/rgpd#retransmission", label: "Lire le paragraphe « Retransmission des matchs »" },
      MATCH_DM_PARAGRAPH_LINK,
      { href: "/conditions-utilisation", label: "Lire les conditions d'utilisation" },
    ],
  },
  // PR #443 : un second rappel de match 10 h avant le coup d'envoi, avec
  // l'invitation au serveur Discord du check-in, et le programme d'arbitrage
  // (journal Discord du staff, push) — l'entrée « 2026-10-horaires-de-match »
  // disait qu'un seul rappel restait. `publishedAt` : lendemain de la mise en
  // ligne prévue.
  {
    id: "2026-10-rappel-de-check-in",
    publishedAt: "2026-10-16",
    title: "Rappel de check-in 10 h avant le match",
    summary:
      "Un second rappel de match part 10 h avant le coup d'envoi, avec le lien du serveur Discord où le check-in ouvre 15 minutes avant le match ; les arbitres reçoivent le programme des matchs à venir.",
    details: [
      "Le rappel des 24 h reste. Celui de 10 h — ou, pour un match programmé moins de 10 h avant, l'annonce de son horaire — ajoute le lien d'invitation au serveur Discord du check-in. Il part aux mêmes personnes et par les mêmes canaux (message privé Discord, notification push du sujet « Horaires et rappels de match »), sans pseudo de joueur.",
      "Si tu fais partie du staff des tournois, un programme d'arbitrage liste environ 10 h à l'avance les matchs à venir (horaires, tournois, manches et noms d'équipe ; « un joueur » en tournoi individuel) : au journal d'activité du staff sur Discord, et en notification push si tu les as activées (sujet « Programme d'arbitrage », que tu peux couper dans « Mon profil »).",
      "Aucune donnée nouvelle n'est collectée : le site garde seulement, avec le match, la trace du rappel et du programme envoyés pour son horaire.",
    ],
    links: [
      { href: "/rgpd#notifications", label: "Lire la section « Notifications push »" },
      { href: "/rgpd#exercer-vos-droits", label: "Lire la section « Exercer vos droits »" },
    ],
  },
  // RGPD-DM-SWITCH : pseudo solo dans #live (T16), interrupteur des messages
  // privés de match et bases légales (T04). Publiée le lendemain de la mise en ligne.
  {
    id: "2026-10-pseudo-live-et-messages-de-match",
    title: "Ton pseudo dans les annonces #live, et les messages privés de match à ton choix",
    publishedAt: "2026-10-16",
    summary:
      "En tournoi individuel, l'annonce d'un match diffusé dans le salon #live nomme désormais les joueurs par leur pseudo ; tu peux couper les messages privés Discord de tes matchs depuis « Mon profil ».",
    details: [
      "Annonce #live, tournoi individuel : ton pseudo public BlueGenji remplace « un joueur » (le pseudo de ta fiche, modifiable dans Mon profil, sans effet sur une annonce déjà publiée : sans changement, ton pseudo Discord ou ton BattleTag repris à la création du compte, voire le nom de ton compte Google pour un compte Google créé avant le 30 septembre 2026 ; jamais ton identifiant Discord numérique). Un match d'équipes ne nomme toujours que les équipes. Les autres messages Discord du site restent sans pseudo de joueur. Le nom neutre obtenu par opposition ne vaut que pour la diffusion : pour ne pas être nommé dans #live, ne t'inscris pas. Une inscription faite avant cette date reste « un joueur ».",
      "Ces annonces restent dans le salon tant qu'il existe, même après la suppression de ton compte ; l'équipe ou le joueur concerné peut en demander la suppression (« Signaler un problème », catégorie RGPD).",
      "Messages privés de match (horaire posé, changé ou retiré, rappels, « Match retiré ») : intérêt légitime, avec un droit d'opposition. Décoche « Messages privés Discord de mes matchs » dans « Mon profil », section Notifications, pour ne plus les recevoir ; tes notifications push gardent leurs propres réglages. Le site garde ce choix le temps du compte, dans l'export de tes données.",
      "Les alertes et le programme d'arbitrage, adressés aux arbitres et administrateurs, relèvent de l'exécution du service et ne se coupent pas ainsi.",
    ],
    links: [
      { href: "/rgpd#retransmission", label: "Lire le paragraphe « Retransmission des matchs »" },
      MATCH_DM_PARAGRAPH_LINK,
    ],
  },
  // DM-CERTIFIED-ONLY : les messages privés de match ne partent plus qu'aux
  // tags Discord certifiés (décision du 2026-10-15, contre le spam). Le
  // destinataire Discord reçoit moins de données — mais un joueur au tag saisi
  // cesse de recevoir ces messages : il doit le savoir pour certifier son tag.
  // Datée du jour de la fusion et de la mise en ligne (19 octobre 2026).
  {
    id: "2026-10-messages-de-match-tags-certifies",
    title: "Messages privés de match : seulement avec un tag Discord certifié",
    publishedAt: "2026-10-19",
    summary:
      "Pour éviter le spam, le bot n'envoie plus les messages privés de tes matchs qu'aux comptes dont le tag Discord est certifié ; tes notifications push ne changent pas.",
    links: [
      { href: "/profil#comptes", label: "Voir mon tag Discord" },
      MATCH_DM_PARAGRAPH_LINK,
    ],
    details: [
      "Horaire posé, changé ou retiré, rappels (24 h et 10 h avant) et « Match retiré » : ces messages privés Discord ne partent plus qu'à un tag Discord certifié dans « Mon profil ». Un tag non certifié n'en reçoit plus aucun, qu'il soit saisi à la main ou rattaché par la connexion Discord — un tag saisi peut désigner par erreur le compte Discord de quelqu'un d'autre, et seule la certification confirme que tu acceptes d'y être joint.",
      "Si ton tag est déjà certifié, rien ne change pour toi ; sinon, certifie-le dans « Mon profil », section Discord, pour les recevoir. Tes notifications push, la case « Messages privés Discord de mes matchs » et les messages du staff (arbitres, administration) ne changent pas.",
      "Aucune donnée nouvelle n'est collectée : moins de pseudos et d'identifiants Discord sont transmis au bot.",
    ],
  },
  // LAUNCH-OPTION : le bouton « Contacts » d'une carte de match montre les
  // contacts du lancement (`2026-09-lancement-des-matchs`) dès que ses deux
  // adversaires sont connus (à planifier compris), et plus seulement à son lancement — mêmes destinataires (les
  // parties du match), mêmes données, mais **plus tôt** : un changement de
  // « quand », à annoncer. La phase de lancement devient aussi une option du
  // tournoi : sans elle, aucun « Prêt » n'est plus enregistré.
  {
    id: "2026-10-contacts-de-match-avant-le-depart",
    title: "Contacts de ton match : visibles dès que tes adversaires sont connus",
    publishedAt: "2026-10-19",
    summary:
      "Les membres des deux équipes et le caster de ton match peuvent voir les contacts présentés au lancement dès que les deux adversaires du match sont connus, avant même que son horaire soit fixé, par le bouton « Contacts » de la carte du match.",
    details: [
      "Ce sont les mêmes informations qu'au lancement d'un match — le tag Discord certifié et le BattleTag, même masqué, d'un ou deux membres par équipe (joueur, coach, manager ou propriétaire), et ceux du caster inscrit, avec le rôle d'équipe et l'indication d'un BattleTag tiré d'un compte Battle.net rattaché —, montrées aux mêmes personnes : les seules parties du match (membres des deux équipes et caster inscrit). Nos textes disaient « les joueurs » : ce sont en fait, comme jusqu'ici, tous les membres en cours des deux équipes, coachs, managers et propriétaires compris — ce qui vaut aussi pour le BattleTag masqué lu sur une fiche pendant le tournoi.",
      "Ce qui change, c'est le moment : dès que le match a ses deux adversaires, horaire fixé ou non, et non plus seulement à son lancement, pour pouvoir s'organiser avant l'heure. Elles cessent d'être visibles quand le match est terminé.",
      "La phase de lancement (« Prêt » et fenêtre de lancement) devient une option de chaque tournoi, éteinte par défaut : sans elle, un match part à son heure et aucun « Prêt » n'est enregistré.",
    ],
  },
  // CONTACTS-FOLLOWUP (décisions de l'utilisateur du 2026-10-19) : le caster
  // inscrit ne reçoit plus les contacts d'un match que le temps du match (moins
  // tôt qu'annoncé par l'entrée précédente, publiée le même jour et désormais
  // figée) ; BattleTag masqué lu par les parties d'un match = exécution du
  // service, plus le consentement ; conditions d'utilisation en version 5
  // (section « Contacts de match »). Annoncées une fois à tous par ce registre,
  // comme la version 4 (`2026-10-base-pseudo-live-et-automod`). Datée du jour
  // de la fusion prévue.
  {
    id: "2026-10-contacts-de-match-caster-et-conditions-v5",
    title: "Contacts de match : le caster seulement pendant le match, conditions d'utilisation mises à jour",
    publishedAt: "2026-10-19",
    summary:
      "Le caster inscrit d'un match ne voit plus ses contacts que le temps du match, de son départ à sa fin, et les équipes les siens sur ce même temps ; ton BattleTag masqué ne se lit plus que dans la fenêtre « Contacts » de tes matchs, que les arbitres et les administrateurs ouvrent aux mêmes moments que les équipes. Les conditions d'utilisation passent en version 5 pour le dire.",
    details: [
      "Caster : il ne voit le tag Discord certifié, le BattleTag (même masqué) et le rôle d'équipe des contacts d'un match que le temps du match — dès son départ (fenêtre de lancement ouverte, ou match lancé) et jusqu'à sa fin —, et plus dès que les deux adversaires sont connus. Symétriquement, les membres des deux équipes ne voient plus les contacts du caster que le temps du match ; ils gardent ceux des équipes dès que les deux adversaires sont connus, « À planifier » compris.",
      "BattleTag masqué : il n'est plus lisible sur ta fiche par les joueurs de tes matchs, ni par les arbitres et les administrateurs pendant un tournoi. Il ne se lit plus que dans la fenêtre « Contacts » d'un match où tu es présenté comme contact — par les deux équipes et par les arbitres et les administrateurs dès que les deux adversaires sont connus, par le caster le temps du match. Si tu ne veux pas qu'ils le voient, retire-le de ton profil (s'il vient de Battle.net, détache d'abord ton compte Battle.net — après avoir ajouté un autre moyen de connexion si c'est le seul). Cette lecture repose sur l'exécution du service — l'organisation du tournoi —, et non sur ton consentement.",
      "Conditions d'utilisation : la version 5, en vigueur depuis le 19 octobre 2026, ajoute la section « Contacts de match », qui prévoit ce partage. Relis-les : la page de connexion te les présente de nouveau tant qu'elles n'ont pas été acceptées dans ton navigateur et, si tu gères une équipe sans les avoir déjà acceptées, avant ton prochain geste de gestion.",
    ],
    links: [
      { href: "/conditions-utilisation#contacts-de-match", label: "Lire la section « Contacts de match »" },
      DATA_COLLECTED_SECTION_LINK,
    ],
  },
  // CONTACTS-FOLLOWUP-2 (décision de l'utilisateur du 2026-10-19) : l'entrée
  // précédente (conditions v5) est déjà en ligne et ne se réécrit pas. Celle-ci
  // annonce la version 6 : acceptation demandée à tout compte connecté dans une
  // fenêtre bloquante (contexte `SIGNED_IN`, plus de cookie `bg_terms_later`),
  // et BattleTag masqué lisible aussi dans la fenêtre de lancement du match.
  // Datée du jour de la fusion prévue.
  {
    id: "2026-10-conditions-v6-acceptation-pour-tous",
    title: "Conditions d'utilisation : version 6, à accepter par chaque compte",
    publishedAt: "2026-10-19",
    summary:
      "Les conditions d'utilisation passent en version 6 : chaque compte connecté doit désormais les accepter pour continuer à utiliser le site, plus seulement les gérants d'équipe. Elles précisent aussi que ton BattleTag masqué se lit dans la fenêtre « Contacts » d'un match et dans sa fenêtre de lancement.",
    details: [
      "Acceptation : tant que tu n'as pas accepté la version en vigueur, une fenêtre te les présente à chaque page, que tu gères une équipe ou non. Elle ne se reporte plus : le bouton « Plus tard » et son cookie bg_terms_later disparaissent. Sans accepter, tu peux te déconnecter, lire cette politique, les mentions légales, la déclaration d'accessibilité, les pages légales du bot et les règles des tournois, suivre ou contester tes signalements depuis leur page, signaler un contenu par le bouton « Signaler un problème » de ces pages, et ouvrir ton profil, notamment pour exporter tes données ou supprimer ton compte. Refuser ne te retire ni de tes équipes ni de tes inscriptions : tes contacts restent communiqués aux parties de tes matchs et les messages de match continuent, sauf si tu supprimes ton compte. Ton acceptation est enregistrée avec la version, la date et l'endroit où tu l'as donnée (cette fenêtre, si tu ne gères aucune équipe).",
      "BattleTag masqué : il reste visible pour tes adversaires, les admins et les arbitres pendant un match de tournoi, ainsi que pour son caster, dans la fenêtre « Contacts » du match et dans sa fenêtre de lancement, si tu fais partie des contacts présentés. La fenêtre de lancement, qui reprend ces contacts au départ du match, ne s'ouvre qu'aux deux équipes et au caster. Mêmes données, mêmes durées, même base : l'exécution du service.",
      "Conditions d'utilisation : la version 6, en vigueur depuis le 19 octobre 2026, le dit dans ses sections « Acceptation » et « Contacts de match ».",
    ],
    links: [
      { href: "/conditions-utilisation#acceptation", label: "Lire la section « Acceptation »" },
      { href: "/conditions-utilisation#contacts-de-match", label: "Lire la section « Contacts de match »" },
    ],
  },
  // Annonces #live regroupées par soirée : mêmes noms (équipes, ou pseudo
  // public en tournoi individuel), mais un match programmé y figure **avant**
  // son passage à l'antenne, et le message est modifié au fil de la soirée —
  // un changement de « quand », à annoncer. La notification change aussi de
  // destinataires (rôle StreamViewer hors chaîne officielle).
  {
    id: "2026-10-annonces-live-par-soiree",
    title: "Annonces #live : un message par soirée",
    publishedAt: "2026-10-20",
    summary:
      "Les annonces des matchs diffusés dans le salon #live sont regroupées en un message par soirée, qui liste à leur heure les matchs déjà en direct, ceux programmés d'ici la fin de la soirée (quatre heures après le premier direct) et ceux terminés, marqués « Terminé » avec leur score, et qui est modifié à chaque début et à chaque fin de match.",
    details: [
      "Les noms ne changent pas : le nom des équipes, ou, en tournoi individuel, ton pseudo public BlueGenji. Ce qui change, c'est le moment : un match diffusé programmé dans la soirée figure dans le message avant même de commencer, avec son heure.",
      "Le message de la soirée est modifié quand un autre match commence ou se termine, et reprend alors le pseudo public du moment : un pseudo changé avant cette modification y apparaît à la place de l'ancien. Ces modifications se poursuivent jusqu'à quatre heures après la fin de la soirée ; quand le message ne peut plus être modifié, un nouveau message sans mention prend le relais, et l'ancien reste dans le salon.",
      "Seule une diffusion sur la chaîne officielle BlueGenji notifie tout le serveur (@everyone) ; une autre chaîne ne notifie que les membres qui ont le rôle StreamViewer. Le message reste lisible par tous les membres du salon, comme avant.",
      "Le site garde l'identifiant du message de la soirée (pas son texte), effacé un jour après la fin de la soirée. Sur la trace de l'annonce d'un match, il note en plus si son passage à l'antenne n'a pas été annoncé (refus du bot ou d'AutoMod, ou soirée close après suppression de son message ; le match a pu figurer avant dans le message comme programmé) : cette trace est gardée, sans nouvel essai, jusqu'à l'effacement du match, et figure dans l'export de tes données.",
    ],
  },
  // MODAL-DISMISS : « Ne plus afficher » sur la fenêtre des annonces de
  // recrutement urgentes — un choix nouveau gardé sur le compte (et un cookie
  // nouveau sur le navigateur), reporté du navigateur au compte à la connexion.
  {
    id: "2026-10-recrutement-ne-plus-afficher",
    title: "Fenêtre de recrutement : « Ne plus afficher »",
    publishedAt: "2026-10-20",
    summary:
      "La fenêtre des annonces de recrutement urgentes qui s'ouvre d'elle-même porte un bouton « Ne plus afficher ». Le site garde ce choix pour ne plus te l'ouvrir : sur ce navigateur et, si tu es connecté, sur ton compte. Tu peux revenir dessus dans « Mon profil ».",
    details: [
      "Sur le navigateur, le choix tient dans le cookie bg_recr_off (valeur « 1 », sans identifiant de personne), gardé un an ; décocher la case de « Mon profil » le pose aussi.",
      "Sur le compte, il suit tes autres appareils. Fait avant la connexion (ou pas enregistré sur-le-champ), il est reporté sur ton compte à ta connexion suivante ou à ta prochaine visite connecté. Il est gardé le temps du compte, figure dans l'export de tes données et revient au défaut à la suppression du compte.",
      "Tu peux revenir sur ce choix dans « Mon profil » : ton compte note alors que tu as réaffiché la fenêtre (mention gardée jusqu'à un nouveau « Ne plus afficher », présente dans l'export) et le cookie de ce navigateur est effacé. Dès lors, plus aucun cookie n'est reporté sur ton compte : un navigateur qui le garde (posé avant, hors connexion, ou faute d'avoir pu être enregistré sur ton compte) n'y tait la fenêtre que chez lui ; seul un nouveau « Ne plus afficher » fait connecté, ou la case de « Mon profil », la coupe de nouveau sur ton compte.",
      "Les annonces restent sur la page Recrutement et dans la banderole ; « Plus tard » ne change pas : la fenêtre revient pour une annonce urgente que tu n'as pas encore vue.",
    ],
  },
  // DISPUTE-FOLLOWUP (PR #456) : finalité nouvelle (registre T04) — avertir les
  // autres membres du staff quand un arbitre qui joue la manche tranche son
  // litige, corrige son résultat, impose l'abandon de son adversaire ou en
  // suspend la validation automatique — et gestes nouveaux au journal du staff
  // (T05), nominatifs dans pm2. Même forme que `2026-10-horaires-de-match`.
  {
    id: "2026-10-arbitre-qui-joue-le-match",
    title: "Arbitre qui joue le match : le reste du staff averti",
    publishedAt: "2026-10-20",
    summary:
      "Quand un membre du staff qui joue un match en tranche le litige de score, en corrige le résultat, impose l'abandon de son adversaire ou en suspend la validation automatique, les autres membres du staff en sont avertis, et le geste est consigné au journal d'activité du staff.",
    details: [
      "Pour le savoir, le site vérifie, à chacun de ces gestes, si son auteur est membre d'une des deux équipes du match, ou l'a quittée depuis le lancement du match, son premier report ou, à défaut, sa création (ou s'il en est le joueur, en tournoi individuel) ; pour un abandon imposé, seule l'équipe adverse de l'équipe retirée est regardée.",
      "L'alerte part en notification push aux autres arbitres et administrateurs abonnés aux notifications push (sujet « Arbitrage par un joueur du staff », actif par défaut, que tu peux couper dans « Mon profil »), jamais à l'auteur. Elle dit le tournoi, la manche et, sauf pour une suspension, l'issue retenue avec les noms d'équipe (aucun en tournoi individuel), sans le pseudo de l'auteur ni d'aucun joueur.",
      "Le journal d'activité du staff ne dit sur Discord que le tournoi et la nature du geste, sans nom ; les journaux du serveur gardent en plus la manche, l'issue et les noms d'équipe (ni l'une ni les autres pour une suspension, aucun nom en tournoi individuel), et le pseudo et l'identifiant de compte de son auteur.",
      "Chacun de ces quatre gestes (tout abandon imposé par l'arbitrage qui clôt une manche compris, une trace par manche close face à un adversaire connu, quelle que soit l'équipe retirée), que son auteur joue le match ou non, laisse aussi dans les journaux du serveur une trace courte : le numéro du match, et le pseudo et l'identifiant de compte de son auteur.",
    ],
    links: [
      { href: "/rgpd#notifications", label: "Lire la section « Notifications push »" },
      { href: "/rgpd#exercer-vos-droits", label: "Lire la section « Exercer vos droits »" },
    ],
  },
  // PROFILE-BATTLETAG-BADGE : donnée nouvellement montrée (registre T01) — la
  // fiche d'un joueur montre à tout lecteur connecté si son BattleTag vient
  // d'un compte Battle.net rattaché, BattleTag masqué compris (comme la
  // pastille du tag Discord certifié). Le BattleTag masqué reste caché.
  {
    id: "2026-10-pastille-battletag-fiche",
    publishedAt: "2026-10-21",
    title: "Fiche joueur : pastille « BattleTag vérifié »",
    links: [
      DATA_COLLECTED_SECTION_LINK,
      { href: "/rgpd#exercer-vos-droits", label: "Lire la section « Exercer vos droits »" },
    ],
    summary:
      "Si ton BattleTag vient d'un compte Battle.net rattaché, ta fiche joueur affiche une pastille « BattleTag vérifié » à tout joueur connecté qui la consulte — y compris quand ton BattleTag est masqué : la fiche dit alors « Masqué » avec la pastille, sans jamais montrer le BattleTag.",
    details: [
      "La pastille dit seulement que ton BattleTag a été prouvé par Battle.net, comme celle du tag Discord certifié dit que ton tag a été prouvé : elle ne nomme ni ton BattleTag ni ton compte Battle.net, dont l'identifiant ne quitte jamais nos serveurs.",
      "Elle repose sur notre intérêt légitime (savoir qui a prouvé son identité de jeu). Tu peux t'y opposer par le formulaire de signalement (catégorie RGPD), ou la faire disparaître en détachant ton compte Battle.net dans « Mon profil » (Applications connectées) — après avoir ajouté un autre moyen de connexion si c'est le seul. Aucune donnée nouvelle n'est collectée.",
      "La pastille du tag Discord certifié suit la même règle : elle se lit sur ta fiche par tout joueur connecté, même si ton tag n'est pas visible des autres joueurs. Elle repose sur le même intérêt légitime, tu peux t'y opposer de la même façon, et elle disparaît si tu retires ton tag.",
    ],
  },
  // CERTIFY-PROMPT : choix nouveau gardé sur le compte (« Ne plus voir »,
  // registre T01) et marque nouvelle sur la session (fenêtre encore à
  // proposer). La certification elle-même ne change pas : toujours un geste.
  {
    id: "2026-10-proposition-certification-discord",
    publishedAt: "2026-10-21",
    title: "Certification du tag Discord proposée à la connexion",
    links: [DATA_COLLECTED_SECTION_LINK],
    summary:
      "Après une connexion par Discord ou par Blizzard (Battle.net), une fenêtre te propose, une fois, de certifier ton tag Discord s'il ne l'est pas encore (ou de l'ajouter, si tu n'en as pas), avec un tableau de ce que la certification change. Se connecter ne certifie toujours rien : seule ta confirmation explicite le fait.",
    details: [
      "« Plus tard » (ou fermer la fenêtre) ne garde rien sur ton compte : ta session de connexion note seulement que la fenêtre n'est plus à proposer, et cette marque part avec la session. La fenêtre revient à ta prochaine connexion par Discord ou Blizzard.",
      "« Ne plus voir » est gardé sur ton compte, avec sa date : la fenêtre ne s'ouvre plus, sur aucun appareil. Ce choix dure le temps du compte, figure dans l'export de tes données et est effacé si le compte est anonymisé. La certification reste possible à tout moment dans « Mon profil ».",
      "Une connexion par Google n'ouvre pas cette fenêtre.",
    ],
  },
  {
    // CASTER-CONTACTS-REFEREES (décision de l'utilisateur du 2026-10-21) : les
    // arbitres (administrateurs compris) lisent les contacts du caster dès que
    // les deux adversaires sont connus, et plus seulement le temps du match — un
    // changement de « quand », à annoncer. Conditions d'utilisation retouchées
    // sans nouvelle version (seuls les casters, membres du staff, sont
    // concernés) — et l'entrée ne s'adresse qu'à eux, d'où le public en tête.
    audience: "LIVE_STAFF",
    id: "2026-10-contacts-du-caster-aux-arbitres",
    title: "Contacts du caster : visibles des arbitres et des administrateurs avant le match",
    publishedAt: "2026-10-21",
    summary:
      "Si tu castes un match, les arbitres et les administrateurs voient tes contacts dès que ses deux adversaires sont connus, et plus seulement le temps du match (pour les administrateurs, seul ton BattleTag est concerné : ils voyaient déjà ton tag Discord certifié) ; ses deux équipes ne les voient toujours que le temps du match.",
    details: [
      "Ce sont les mêmes informations qu'avant — ton tag Discord certifié et ton BattleTag, même masqué —, dans la même fenêtre « Contacts » du match, jusqu'à sa fin. Seul le moment change pour les arbitres : ils peuvent te joindre pour organiser la diffusion avant l'heure. Les administrateurs voyaient déjà ton tag Discord certifié à tout moment : pour eux, seul ton BattleTag est concerné.",
      "Rien ne change pour les joueurs : leurs contacts restent visibles des arbitres dès que les deux adversaires sont connus, et du caster le temps du match seulement.",
      "Cette lecture repose, comme avant, sur l'exécution du service — l'organisation du tournoi. Les conditions d'utilisation (section « Contacts de match ») le disent, sans nouvelle version à accepter.",
    ],
    links: [
      { href: "/conditions-utilisation#contacts-de-match", label: "Lire la section « Contacts de match »" },
      DATA_COLLECTED_SECTION_LINK,
    ],
  },
  {
    // BOT-NOTIF-LANG : la langue du compte sert aussi aux messages privés
    // Discord, et part au bot avec le code de connexion — un nouvel usage et un
    // nouveau destinataire de la donnée, à annoncer.
    id: "2026-10-messages-discord-dans-ta-langue",
    publishedAt: "2026-10-27",
    title: "Messages privés Discord dans la langue de ton compte",
    links: [{ href: "/rgpd#notifications", label: "Lire la section « Notifications push »" }],
    summary:
      "Les messages privés que le site t'envoie sur Discord (rappels et horaires de match, avis de modération, demandes d'adhésion à ton équipe, informations sur les données, code de connexion) sont désormais rédigés dans la langue de ton compte, français ou anglais — la même que celle de tes notifications push.",
    details: [
      "Pour le code envoyé par message privé Discord (connexion, certification ou changement du tag), le site transmet au bot de l'association la langue du compte déjà rattaché à ce compte Discord, et le bot rédige le code dans cette langue sans la garder. Les autres messages sont rédigés par le site, comme avant.",
      "Quand la langue ne peut pas être lue (compte inconnu, panne), le message part une seule fois, en français puis en anglais — en français seul si les deux ne tiennent pas dans un message. Les messages publiés dans les salons Discord restent en français.",
      "Aucune donnée nouvelle n'est collectée : c'est la langue déjà gardée avec ton compte, que tu changes dans « Mon profil ».",
    ],
  },
  {
    // LEGAL-OPTOUT-BASIS : la conservation du choix des messages privés de match
    // passe de « l'intérêt légitime du joueur » (qui n'est pas celui du
    // responsable ni d'un tiers, art. 6.1.f et 4.10) à l'obligation légale
    // (art. 6.1.c) d'honorer son opposition (art. 21). Changement de base
    // légale, à déclarer ; l'entrée du 15 octobre, publiée, reste telle quelle.
    id: "2026-10-base-du-choix-des-messages-de-match",
    publishedAt: "2026-10-27",
    title: "Ton choix des messages privés de match : base légale précisée",
    links: [MATCH_DM_PARAGRAPH_LINK],
    summary:
      "Le site garde ton choix des messages privés Discord de tes matchs au titre d'une obligation légale — continuer d'honorer ton opposition —, et non plus dans ton intérêt légitime.",
    details: [
      "Rien ne change dans les faits : la case « Messages privés Discord de mes matchs » de « Mon profil » et ce qu'elle coupe (horaire, rappels, « Match retiré ») restent les mêmes, et le choix est gardé le temps du compte, seulement pour être respecté.",
      "Les messages eux-mêmes reposent toujours sur l'intérêt légitime de l'association, avec ton droit d'opposition.",
    ],
  },
  {
    // BACKUP-SCHEDULE : entrée rectificative. L'entrée du 23 septembre, publiée,
    // dit « chaque semaine » ; le cron tourne désormais le dimanche et le mardi
    // à 23 h 49. Contenu, chiffrement et durée inchangés.
    id: "2026-10-sauvegardes-deux-fois-par-semaine",
    publishedAt: "2026-10-27",
    title: "Sauvegardes deux fois par semaine",
    summary:
      "Les sauvegardes chiffrées des bases du site et du bot sont désormais faites deux fois par semaine, le dimanche et le mardi soir, et non plus une fois par semaine comme l'annonçait l'information du 23 septembre 2026.",
    details: [
      `Ce qui est sauvegardé, le chiffrement et la durée de conservation ne changent pas : chaque archive est détruite au bout de ${BACKUP_RETENTION_DAYS} jours au plus.`,
    ],
  },
  {
    // LOGS-NOTIFS (PR ln-1) : un nouveau message (privé Discord et push) aux
    // casters dont l'inscription est retirée par un autre qu'eux, et une
    // nouvelle ligne, anonyme, au journal du staff sur Discord. Seuls les
    // casters sont concernés — d'où le public.
    // Daté du lendemain de la mise en ligne prévue (nuit du 27 au 28 octobre),
    // l'heure du déploiement n'étant pas connue (§ Dates corrigées).
    audience: "LIVE_STAFF",
    id: "2026-10-avis-de-retrait-du-cast",
    publishedAt: "2026-10-29",
    title: "Cast retiré : tu es prévenu, avec le motif",
    links: [MATCH_DM_PARAGRAPH_LINK],
    summary:
      "Si tu castes un match et que ton inscription est retirée par le staff, d'office (conditions du cast plus remplies, ou tu joues désormais le match) ou parce qu'un autre caster prend ta place, le site te prévient en message privé Discord et en notification push, avec le motif.",
    details: [
      "Le message nomme le match (noms d'équipe, « un match » en tournoi individuel), son tournoi et sa manche, jamais qui a retiré l'inscription. Le message privé ne part qu'à un tag Discord certifié et se coupe, comme les autres messages de match, par la case « Messages privés Discord de mes matchs » de « Mon profil » ; la notification push, qui ne part que si tu détiens encore la permission de diffusion, a son propre réglage, « Cast retiré ».",
      "L'inscription d'un caster sur un match, sa reprise par un autre caster et son retrait (avec le motif d'une reprise ou d'un retrait d'office) sont aussi notés au journal du staff sur Discord, sans nommer personne (« un caster », « le staff »).",
    ],
  },
  {
    // MATCH-REFEREE MR-1 : plusieurs casters par match, chacun sur un stream
    // existant (co-cast) ou sur le sien, avec son lien. Nouveaux destinataires
    // — les contacts d'un caster vont aussi aux autres casters du match, ceux
    // des équipes à chaque caster — et ce qu'emporte le départ d'un caster (son
    // stream à part et son lien). Joueurs comme casters concernés : pas de
    // public. Daté comme l'entrée précédente (mise en ligne groupée, heure
    // inconnue — § Dates corrigées). Un caster n'en remplace plus un autre :
    // l'entrée du cast retiré, datée avant, n'est pas réécrite.
    id: "2026-10-plusieurs-casters-par-match",
    publishedAt: "2026-10-29",
    title: "Plusieurs casters par match",
    links: [{ href: "/rgpd#retransmission", label: "Lire le paragraphe « Retransmission des matchs »" }],
    summary:
      "Un match peut désormais avoir plusieurs casters : chacun rejoint un stream du match (co-cast) ou ouvre le sien, avec son propre lien. Les contacts de match présentés au caster le temps du match le sont à chaque caster inscrit, et ceux de chaque caster aussi aux autres casters du match.",
    details: [
      "Ce qui est montré et le moment ne changent pas : tag Discord certifié et BattleTag (même masqué), dans les fenêtres « Contacts » et de lancement du match, le temps du match seulement (aux arbitres, dès que ses deux adversaires sont connus), au titre de l'exécution du service.",
      "Si tu castes : ton pseudo est montré avec le stream que tu rejoins. Le lien du stream que tu ouvres à part est publié avec le match ; ce stream part, avec son lien, quand plus aucun caster ne le tient — que tu le quittes ou que ton compte soit supprimé ; seul le lien posé dans la configuration du direct du match reste au match. À la suppression de ton compte, le lien que tu as fourni — en ouvrant ton stream ou dans cette configuration — part aussi, matchs joués compris, même si un autre caster tient encore ce stream. Membre de l'organisation, la chaîne que tu poses dans cette configuration sur un match que tu castes déjà compte comme la tienne (posée avant ton inscription comme caster ou après l'avoir quitté, elle reste le lien de l'organisation ; réenregistrer un lien déjà posé n'en change pas l'auteur) ; un lien posé avant que le site n'enregistre qui le fournit n'a pas d'auteur connu et reste au match.",
      "Un caster n'en remplace plus un autre : une nouvelle inscription s'ajoute sans retirer personne. Une inscription n'est plus retirée que par le caster lui-même, par le staff ou d'office.",
    ],
  },
  {
    // MATCH-REFEREE MR-2 : arbitre désigné d'un match, nommé aux parties du
    // match (pseudo et BattleTag, même masqué), « Prêt » attendu, avis push du
    // retrait de son arbitrage, journal anonyme. Joueurs (qui le lisent) comme
    // arbitres (dont les données sont présentées) concernés : pas de public.
    // Daté comme les entrées MR-1 (mise en ligne groupée, heure inconnue —
    // § Dates corrigées).
    id: "2026-10-arbitre-designe-des-matchs",
    publishedAt: "2026-10-29",
    title: "Arbitre désigné des matchs",
    links: [{ href: "/rgpd#arbitre-designe", label: "Lire le paragraphe « Arbitre désigné d'un match »" }],
    summary:
      "Un membre du staff peut désormais arbitrer un match : il le prend, ou le staff le lui confie. Les deux équipes et les arbitres voient son pseudo et son BattleTag dès que les deux adversaires sont connus, les casters du match le temps du match ; le public ne lit que « Arbitre désigné ».",
    details: [
      "Si tu joues ou castes un match : son arbitre désigné t'est présenté dans les fenêtres « Contacts » et de lancement du match, aux mêmes moments que les contacts du match (dès que tes deux adversaires sont connus si tu joues, le temps du match si tu castes) — son pseudo et son BattleTag, même masqué, jamais son tag Discord à ce titre (s'il caste aussi le match, ses contacts de caster suivent la règle des casters) ; son pseudo seul y paraît dès que la fenêtre de lancement montre le match. La fenêtre de lancement s'ouvre aussi à lui : il y lit les contacts du match, BattleTag masqué compris, qu'il lit déjà comme arbitre dans la fenêtre « Contacts ». Rien d'autre ne change pour tes propres données.",
      "Si tu arbitres : ton pseudo et ton BattleTag (même masqué) sont présentés ainsi aux parties de tes matchs, au titre de l'intérêt légitime (qu'elles sachent qui arbitre) : tu t'y opposes par le formulaire de signalement (catégorie RGPD) — retenue, ton opposition fait que le staff ne te confie plus de match, ceux que tu tiens déjà te restant — et tu peux te retirer d'un match à tout moment, le staff pouvant sinon te confier de nouveau ce match, sans avis ; ton « Prêt » est attendu avant le lancement. Si l'arbitrage t'est retiré par le staff (retrait, match confié à un autre arbitre ou passé en autogestion) ou d'office (conditions plus remplies, ou tu joues désormais le match), tu es prévenu en notification push seulement, avec le motif, tant que tu détiens la permission d'arbitrage — réglage « Arbitrage retiré ». À la suppression de ton compte, tu es retiré de tous tes matchs.",
      "La prise d'un match, la désignation ou le remplacement de son arbitre par le staff, le retrait de l'arbitrage, l'autogestion, la première carte et les cartes choisies dans le pool de la manche sont notés au journal du staff sur Discord sans nommer personne ; un match qui entre en lancement sans arbitre ni autogestion est signalé aux arbitres, sans rien basculer d'office.",
    ],
  },
  {
    // MATCH-REFEREE MR-4 : brief du salon — nouveau message privé de match et
    // nouveau sujet push, adressés à ceux qui gèrent les engagées (propriétaires,
    // managers, joueur d'une entrée solo). Joueurs concernés : pas de public.
    // Daté du lendemain de la mise en ligne groupée du 28 octobre
    // (§ Dates corrigées), comme l'entrée des conditions v7.
    id: "2026-10-reglages-du-salon-aux-managers",
    publishedAt: "2026-10-29",
    title: "Réglages du salon envoyés aux managers",
    links: [MATCH_DM_PARAGRAPH_LINK],
    summary:
      "Si tu gères une équipe engagée (propriétaire ou manager) ou joues un tournoi individuel, le site t'envoie, à l'ouverture du salon d'un match, les réglages de la partie en message privé Discord et en notification push.",
    details: [
      "Le message dit qui joue à gauche (l'hôte) et à droite, la première carte, le premier ban, le rappel de trier les joueurs par rôle si le match est casté, et s'il a un arbitre désigné ou passe en autogestion, avec les noms d'équipe, le tournoi, la manche et le lien de la page du match. Il ne contient ni BattleTag, ni tag Discord, ni pseudo de joueur : en tournoi individuel, il dit « toi » et « ton adversaire ». Il part à l'ouverture du salon, et de nouveau s'il rouvre, par exemple après un changement d'horaire.",
      "Le message privé ne part qu'à un tag Discord certifié et se coupe, comme les autres messages de match, par la case « Messages privés Discord de mes matchs » de « Mon profil » ; la notification push a son propre sujet, « Réglages du salon », actif par défaut pour qui a activé les notifications push, que tu peux couper dans « Mon profil ».",
    ],
  },
  {
    // TERMS v7 : les conditions passent en version 7 (`TERMS_VERSION`) —
    // « Contacts de match » (casters au pluriel, arbitre désigné, page du
    // match), « Retransmission des matchs » (message #live de la soirée, avant
    // et après le match) et « Acceptation » (suppression du compte depuis la
    // fenêtre d'acceptation). La présentation de l'arbitre désigné passe de
    // l'intérêt légitime à l'exécution du service (décision de l'utilisateur
    // du 2026-10-27) dès que cet arbitre accepte la version 7 — jusque-là,
    // l'intérêt légitime et l'opposition restent : un changement de base, à
    // annoncer. La page du match
    // (MR-3), nouveau lieu des contacts des casters et du BattleTag de
    // l'arbitre, est annoncée ici (l'entrée de l'arbitre ne nomme que les deux
    // fenêtres). Pour tous les comptes : pas de public. Daté du lendemain de la
    // mise en ligne groupée du 28 octobre (§ Dates
    // corrigées).
    id: "2026-10-conditions-v7-casters-et-arbitre",
    publishedAt: "2026-10-29",
    title: "Conditions d'utilisation : version 7 (casters, arbitre désigné, page du match)",
    links: [
      { href: "/conditions-utilisation#contacts-de-match", label: "Lire la section « Contacts de match »" },
      { href: "/conditions-utilisation#retransmission", label: "Lire la section « Retransmission des matchs »" },
      { href: "/rgpd#arbitre-designe", label: "Lire le paragraphe « Arbitre désigné d'un match »" },
    ],
    summary:
      "Les conditions d'utilisation passent en version 7 : leur section « Contacts de match » prévoit plusieurs casters par match, l'arbitre désigné et la page du match, et la présentation de l'arbitre désigné repose désormais sur l'exécution du service, et non plus sur l'intérêt légitime, dès que cet arbitre a accepté cette version. Elle est à accepter : une fenêtre te la présente tant que tu ne l'as pas acceptée.",
    asksTermsAcceptance: true,
    details: [
      "Contacts de match : les contacts d'un match vont à chacun de ses casters le temps du match, et ceux de chaque caster aussi aux autres casters du match. L'arbitre désigné y est présenté — son pseudo et son BattleTag, même masqué, jamais son tag Discord à ce titre (s'il caste aussi le match, ses contacts de caster suivent la règle des casters) — aux deux équipes et aux arbitres dès que les deux adversaires sont connus et jusqu'à la fin du match, et aux casters le temps du match.",
      "Page du match : elle reprend les contacts des casters (tag Discord certifié et BattleTag, même masqué) et le pseudo et le BattleTag, même masqué, de l'arbitre désigné, aux mêmes personnes et aux mêmes moments que la fenêtre « Contacts » du match ; les contacts des équipes restent dans les fenêtres « Contacts » et de lancement. Un BattleTag masqué ne se lit nulle part ailleurs sur le site.",
      "Si tu arbitres : dès que tu as accepté la version 7, la présentation de ton pseudo et de ton BattleTag aux parties de tes matchs repose sur l'exécution du service — les conditions d'utilisation la prévoient —, et non plus sur l'intérêt légitime : l'opposition par le formulaire de signalement ne s'y applique plus, et une opposition déjà retenue continue de valoir (le staff ne te confie plus de match ; ceux que tu tiens déjà te restent). Tant que tu ne l'as pas acceptée, elle reste fondée sur l'intérêt légitime, et tu peux t'y opposer par le formulaire de signalement (catégorie RGPD) ; la fenêtre d'acceptation couvrant alors les pages des tournois, tu te retires d'un match en le demandant par ce même formulaire. Tu peux toujours te retirer d'un match à tout moment, le staff pouvant te le confier de nouveau ; si tu ne remplis plus les conditions pour arbitrer (permission d'arbitrage, tag Discord certifié, compte Battle.net rattaché), ou si tu deviens joueur du match avant son lancement, tu n'es plus présenté.",
      "Retransmission : les conditions disent maintenant que le message #live de la soirée nomme les équipes et, en tournoi individuel, les joueurs par leur pseudo public avant le début d'un match programmé dans la soirée (un match dont la diffusion doit s'ouvrir à son heure de début) et une fois le match terminé, pas seulement à son départ. La présence d'un match dans ce message avant son passage à l'antenne ne laisse aucune trace sur le site.",
      "Acceptation : sans accepter les conditions, tu peux supprimer ton compte directement depuis la fenêtre qui te les présente, comme depuis ton profil.",
      "Conditions d'utilisation : la version 7, en vigueur depuis le 29 octobre 2026, le dit dans ses sections « Contacts de match », « Retransmission des matchs » et « Acceptation ». Une fenêtre te la présente tant que tu ne l'as pas acceptée : l'accepter permet de continuer à utiliser le site.",
    ],
  },
  {
    // ERREUR-FIX EF-04 : le « Ne plus voir » de l'invitation à certifier
    // (fiche d'un tournoi) quitte le stockage local du navigateur pour le
    // compte (bg_users.certification_prompt_dismissed_at, exportée, effacée à
    // l'anonymisation). Une donnée de plus sur le serveur : à annoncer. Joueurs
    // invités concernés : pas de public. Daté comme l'entrée précédente.
    id: "2026-10-ne-plus-voir-invitation-certification-sur-le-compte",
    publishedAt: "2026-10-29",
    title: "« Ne plus voir » de l'invitation à certifier : retenu sur le compte",
    links: [COOKIES_SECTION_LINK],
    summary:
      "Le choix « Ne plus voir » de la fenêtre qui t'invite, sur la fiche d'un tournoi, à certifier ton tag Discord (et ton BattleTag, selon le jeu et le compte) est désormais gardé sur ton compte, et non plus dans le navigateur : il vaut dans tous tes navigateurs, et ne s'applique plus aux autres comptes utilisés dans le même navigateur.",
    details: [
      "Ce qui est gardé : la date du choix, sur ton compte. Elle figure dans l'export de tes données et est effacée à l'anonymisation du compte.",
      "Un « Ne plus voir » coché avant ce changement, gardé dans le navigateur, n'est pas repris sur ton compte : la fenêtre peut revenir une fois, à cocher de nouveau. Cette ancienne valeur du stockage local n'est plus lue, et elle est effacée à l'ouverture de la fiche d'un tournoi.",
      "La fermeture simple de la fenêtre reste retenue pour l'onglet seulement (stockage de session, jamais transmise au serveur).",
    ],
  },
  {
    // ERREUR-FIX EF-05 : entrée rectificative. Celle du 21 octobre, publiée,
    // décrit la marque de session comme posée par « Plus tard » (« plus à
    // proposer ») ; le code la pose à chaque connexion Discord ou Blizzard
    // d'un compte non certifié sans « Ne plus voir » (`createSession`) et la
    // lève à la première réponse. Rien ne change dans le code : la description
    // s'aligne sur /rgpd et le registre (T01). Datée comme l'entrée précédente.
    id: "2026-10-proposition-certification-discord-marque-de-session",
    publishedAt: "2026-10-29",
    title: "Proposition de certification du tag Discord : ce que note ta session",
    links: [DATA_COLLECTED_SECTION_LINK],
    summary:
      "Précision sur l'information du 21 octobre 2026 : à chaque connexion par Discord ou Blizzard, tant que ton tag Discord n'est pas certifié et que tu n'as pas choisi « Ne plus voir », ta session de connexion note que la fenêtre de certification reste à te proposer, une fois par connexion.",
    details: [
      "L'information du 21 octobre disait l'inverse : que la session note, après « Plus tard », que la fenêtre n'est plus à proposer. En fait, la marque est posée à la connexion et levée à ta première réponse (« Plus tard », la fermeture de la fenêtre ou son bouton vers « Mon profil », « Ne plus voir » — qui la lève sur toutes tes sessions —, ou la certification, réussie ou refusée parce que ton tag Discord ne peut plus être certifié depuis cette fenêtre), ou dès qu'il n'y a plus rien à te proposer. Une réponse qui ne parvient pas au site, ou qu'il refuse parce qu'un autre compte s'est connecté depuis dans ce navigateur ou que ton compte est introuvable, ne la lève pas : la fenêtre peut revenir au chargement suivant.",
      "Cette marque ne contient rien d'autre, part avec la session et ne figure pas dans l'export de tes données. Rien d'autre ne change : « Ne plus voir » reste gardé sur ton compte, avec sa date.",
    ],
  },
  {
    // Décisions de l'utilisateur 35 et 38 (2026-10-28) : le BattleTag ne sert,
    // dans un match, qu'à s'inviter dans une partie Overwatch. Hors Overwatch,
    // la lecture des contacts ne l'envoie plus — ni celui des casters et de
    // l'arbitre désigné, ni celui des contacts des équipes (`withGameBattletag`,
    // `sideContacts`, `match-launch-info.ts`) : moins de lecteurs. Datée du
    // lendemain de la mise en ligne prévue (nuit du 28 au 29 octobre). Les
    // conditions d'utilisation v7, publiées, ne changent pas.
    id: "2026-10-battletag-des-matchs-overwatch-seulement",
    publishedAt: "2026-10-30",
    title: "BattleTag dans les matchs : en Overwatch seulement",
    links: [
      DATA_COLLECTED_SECTION_LINK,
      { href: "/rgpd#arbitre-designe", label: "Lire le paragraphe « Arbitre désigné d'un match »" },
    ],
    summary:
      "Dans un tournoi Marvel Rivals, aucun BattleTag n'est plus présenté dans les fenêtres d'un match ni sur sa page — ni celui des contacts des équipes, ni celui des casters, ni celui de l'arbitre désigné : on ne s'y invite pas par BattleTag. En Overwatch, rien ne change.",
    details: [
      "Marvel Rivals : la fenêtre « Contacts » du match, sa fenêtre de lancement et la page du match ne montrent plus le BattleTag des contacts des équipes, d'un caster ni de l'arbitre désigné, ni s'il est vérifié, et le site ne l'envoie plus du tout à ces fenêtres. Un caster y garde son tag Discord certifié, l'arbitre désigné son pseudo ; la page du match n'y porte plus la consigne « À inviter ».",
      "Une équipe n'y présente plus qu'un seul contact, qui se choisit alors sur le seul tag Discord certifié : un BattleTag vérifié ne fait plus passer devant ni présenter un second membre. Une équipe dont aucun membre n'a certifié son tag Discord est présentée par le pseudo et le rôle d'équipe d'un de ses membres (capitaine, manager, propriétaire, puis un joueur), sans autre identifiant.",
    ],
  },
  {
    // REFEREE-OBJECTION (décision 42b du 2026-10-28) : une opposition d'arbitre
    // retenue le retire désormais de tous ses matchs non terminés et lui ferme
    // l'arbitrage ; sa date est gardée sur le compte. Rectifie, sans les
    // réécrire (publiées), les entrées du 2026-10-29 qui disaient « ceux que tu
    // tiens déjà te restent ». Joueurs (qui voient l'arbitre changer) comme
    // arbitres concernés : pas de public. Datée du jour de la mise en ligne
    // prévue (déploiement de la nuit du 29 au 30 octobre) ; fusionnée après le
    // 29 octobre à 01 h 30 (Paris), elle passe au 31.
    id: "2026-10-opposition-arbitre-retrait-des-matchs",
    publishedAt: "2026-10-30",
    title: "Opposition d'un arbitre : retrait de ses matchs en cours",
    links: [{ href: "/rgpd#arbitre-designe", label: "Lire le paragraphe « Arbitre désigné d'un match »" }],
    summary:
      "Quand le staff retient l'opposition d'un arbitre à être présenté aux parties de ses matchs, cet arbitre est désormais retiré de tous ses matchs non terminés et ne peut plus arbitrer — ni prendre un match, ni s'en voir confier un — tant qu'elle n'est pas levée. Jusqu'ici, les matchs qu'il tenait déjà lui restaient.",
    details: [
      "Si tu arbitres : retenue, ton opposition (formulaire de signalement, catégorie RGPD) te retire de tous tes matchs non terminés, lancés compris — tu en es prévenu par notification push, match par match — et le staff en désigne un autre ; tes matchs terminés gardent leur arbitre. Tu ne peux plus prendre un match ni t'en voir confier un tant que le staff ne l'a pas levée, ce qu'il ne fait qu'à ta demande (même formulaire) ; elle continue de valoir une fois la version 7 des conditions acceptée.",
      "La date à laquelle ton opposition a été retenue est gardée sur ton compte jusqu'à sa levée ou la suppression du compte, et figure dans l'export de tes données. Le journal du staff sur Discord note le geste et sa levée sans nommer personne ni les matchs retirés ; le membre du staff qui l'a fait, l'identifiant de ton compte et le nombre de matchs retirés ne figurent que dans les journaux du serveur.",
      "Si tu joues ou castes un match : son arbitre peut ainsi changer avant ou pendant le match ; le nouvel arbitre t'est présenté comme le précédent.",
    ],
  },
  {
    id: "2026-10-pseudo-arbitre-aux-membres",
    publishedAt: "2026-10-31",
    title: "Le pseudo de l'arbitre d'un match se lit par tous les membres connectés",
    links: [{ href: "/rgpd#arbitre-designe", label: "Lire le paragraphe « Arbitre désigné d'un match »" }],
    summary:
      "Sur la carte et la page d'un match, jusqu'à la déclaration de son score ou la fin du tournoi, tout membre connecté lit désormais le pseudo de son arbitre désigné à la place de « Arbitre désigné ». Les visiteurs sans compte et la page de suivi public lisent toujours « Arbitre désigné ». Le « Prêt » de l'arbitre ne se lit plus que par les parties du match et les arbitres.",
    details: [
      "Si tu arbitres : ton pseudo seul — jamais ton BattleTag ni ton tag Discord — se lit par tout membre connecté sur la carte et la page des matchs que tu arbitres, jusqu'à la déclaration de leur score ou la fin du tournoi. Cet affichage relève de l'intérêt légitime (que les membres sachent qui arbitre un match) : tu peux t'y opposer par le formulaire de signalement (catégorie RGPD), avec le même effet qu'une opposition à ta présentation aux parties — retenue, elle te retire de tes matchs non terminés.",
      "Ton « Prêt » d'arbitre n'est plus envoyé à tout le public du tournoi : seuls les parties du match et les arbitres le lisent, dans les fenêtres « Contacts » et de lancement. Le journal du staff sur Discord ne nomme toujours personne.",
    ],
  },
  {
    // ADMIN-SELF-ROLES (2026-10-28) : un administrateur règle ses propres rôles
    // de plateforme depuis « Mon profil », sans se retirer l'administration, et
    // tout enregistrement de rôles — le sien comme celui d'un autre compte —
    // est désormais noté au journal du staff (`publishRolesChange`). N'importe
    // quel compte peut recevoir un rôle : pas de public. Datée du 31 octobre
    // (déploiement de la nuit du 29 au 30 au plus tôt).
    id: "2026-10-roles-de-plateforme-journal-du-staff",
    publishedAt: "2026-10-31",
    title: "Rôles de plateforme : notés au journal du staff",
    summary:
      "Quand un administrateur attribue ou retire un rôle de plateforme (administrateur, arbitre, caster, community manager, recruteur) — y compris sur son propre compte, depuis « Mon profil » —, le geste est désormais noté au journal du staff, sans nommer personne sur Discord.",
    details: [
      "Sur Discord, le journal privé du staff dit seulement que les rôles d'un compte ont été modifiés par le staff : ni ton pseudo, ni celui de l'administrateur, ni les rôles.",
      "Dans les journaux du serveur, la ligne garde le pseudo et l'identifiant de l'administrateur qui l'a fait, l'identifiant du compte visé et les rôles enregistrés, selon leur rotation automatique.",
      "Un administrateur peut désormais régler ses propres rôles depuis « Mon profil », mais jamais s'y retirer l'administration : seul un autre administrateur le peut.",
    ],
    links: [{ href: "/rgpd/registre#t05", label: "Lire la fiche T05 du registre" }],
  },
  {
    // ERREUR-FIX EF-23 (2026-10-29, décision D3) : un Battle.net qui ne donne
    // aucun BattleTag gardait celui tapé à la main, ensuite tenu pour
    // « vérifié ». Il reste, mais n'est plus jamais vérifié
    // (`overwatch_battletag_typed`). Remplace l'entrée d'EF-09 (effacement),
    // jamais publiée. Datée du 31 octobre (déploiement de la nuit du 29 au 30
    // au plus tôt).
    id: "2026-10-battletag-tape-garde-non-verifie",
    publishedAt: "2026-10-31",
    title: "BattleTag tapé : gardé, jamais « vérifié »",
    summary:
      "Quand tu rattaches Battle.net ou te connectes par lui et que Blizzard ne donne aucun BattleTag, celui que tu avais saisi à la main reste sur ta fiche, mais n'est plus tenu pour vérifié : ni pastille « vérifié », ni contact certifié de ton équipe, ni identité suffisante pour caster ou arbitrer un match. Avant, il passait pour vérifié sans que Blizzard l'ait confirmé.",
    details: [
      "Quand Blizzard donne un BattleTag, il remplace toujours le tien, et lui seul est vérifié.",
      "Un BattleTag tapé reste modifiable depuis « Mon profil », même avec Battle.net rattaché.",
      "Si ton Battle.net était déjà rattaché avec un BattleTag, la règle s'applique à ta prochaine connexion par Battle.net : jusque-là, ton BattleTag garde son état actuel.",
    ],
    links: [{ href: "/rgpd#donnees-collectees", label: "Lire « Données collectées »" }],
  },
  {
    // ERREUR-FIX EF-20 (décision de l'utilisateur D2, 2026-10-29) : les
    // conditions passent en version 8 (`TERMS_VERSION`), la version 7 disant
    // encore des règles changées depuis — pseudo de l'arbitre aux membres
    // (#507, intérêt légitime confirmé par la décision D1), condition
    // d'arbitrage (BattleTag tiré de Battle.net, EF-23), BattleTag tapé gardé
    // (D3). Rien de neuf n'est collecté ni lu : la version met le texte
    // accepté au niveau du site. Les précisions de /rgpd et du registre du
    // même lot (EF-20) suivent, sans rien changer à ce que fait le site. Pour
    // tous les comptes : pas de public. Datée du lendemain de la mise en ligne
    // (déploiement de la nuit du 29 au 30 au plus tôt).
    id: "2026-10-conditions-v8-arbitre-et-battletag",
    publishedAt: "2026-10-31",
    title: "Conditions d'utilisation : version 8 (arbitre désigné, BattleTag tapé)",
    links: [
      { href: "/conditions-utilisation#contacts-de-match", label: "Lire la section « Contacts de match »" },
      { href: "/conditions-utilisation#contenus", label: "Lire la section « Contenus publiés par les utilisateurs »" },
    ],
    summary:
      "Les conditions d'utilisation passent en version 8 : elles disent désormais que tout membre connecté lit le pseudo de l'arbitre désigné d'un match, qu'arbitrer demande un BattleTag tiré d'un compte Battle.net rattaché, et qu'un BattleTag tapé à la main est gardé sans être tenu pour vérifié. Elle est à accepter : une fenêtre te la présente tant que tu ne l'as pas acceptée.",
    asksTermsAcceptance: true,
    details: [
      "Arbitre désigné : son pseudo seul — jamais son BattleTag ni son tag Discord — se lit par tout membre connecté sur la carte et la page du match, jusqu'à la déclaration de son score ou la fin du tournoi, au titre de l'intérêt légitime (savoir qui arbitre) ; il peut s'y opposer par le formulaire de signalement (catégorie RGPD). Les visiteurs sans compte lisent toujours « Arbitre désigné ». Pour arbitrer, il faut la permission d'arbitrage, un tag Discord certifié et un BattleTag tiré d'un compte Battle.net rattaché : un BattleTag tapé à la main ne suffit pas.",
      "BattleTag : quand Battle.net n'en donne aucun, celui que tu as tapé à la main reste sur ton profil, modifiable et effaçable depuis « Mon profil », sans être tenu pour vérifié ; un BattleTag reçu de Battle.net ne s'efface toujours qu'une fois Battle.net détaché.",
      "Politique de confidentialité : elle précise aussi, sans rien changer à ce que fait le site, que chaque caster inscrit reçoit en push l'avis du départ du match qu'il caste, que le staff qui gère les tournois lit dans la fenêtre « Arbitrage » d'un match le pseudo de son arbitre et des comptes qui peuvent arbitrer, que le tag Discord certifié d'un caster se lit aussi dans la fenêtre de lancement du match, par ses deux équipes, ses autres casters et son arbitre désigné le temps du match, et que l'avis push du retrait d'un arbitrage relève de ton accord aux notifications push.",
      "Conditions d'utilisation : la version 8, en vigueur depuis le 31 octobre 2026, le dit dans ses sections « Contacts de match » et « Contenus publiés par les utilisateurs ». Une fenêtre te la présente tant que tu ne l'as pas acceptée : l'accepter permet de continuer à utiliser le site.",
    ],
  },
  {
    // EF-21 (2026-10-29) : suppression de compte et export. L'annuaire ne rend
    // plus l'identifiant ni la date de création d'un compte supprimé (décision
    // 11) ; la suppression d'un caster remet à jour le message #live de la
    // soirée sans le lien de sa chaîne ; l'export rend casts, liens fournis,
    // arbitrages et l'origine du BattleTag. Pour tous les comptes : pas de
    // public. Datée du lendemain de la mise en ligne (déploiement de la nuit
    // du 29 au 30 au plus tôt).
    id: "2026-10-suppression-compte-et-export",
    publishedAt: "2026-10-31",
    title: "Suppression de compte et export : annuaire, message #live, casts et arbitrages",
    links: [{ href: "/rgpd#retransmission", label: "Lire le paragraphe « Retransmission des matchs »" }],
    summary:
      "L'annuaire des joueurs ne montre plus l'identifiant ni la date de création d'un compte supprimé, la suppression du compte d'un caster retire le lien de sa chaîne du message #live d'une soirée encore en cours qui garde un autre lien, et l'export de tes données rend désormais tes casts, les liens de chaîne que tu as fournis, tes arbitrages et l'origine de ton BattleTag.",
    details: [
      "Annuaire des joueurs : un compte supprimé y garde son pseudo d'emprunt, son équipe et son bilan, mais plus son identifiant ni sa date de création ; sa carte n'ouvre plus de fiche, et le tri « Plus récents » le range en fin de liste.",
      "Message #live de la soirée : à la suppression du compte d'un caster, le message d'une soirée encore en cours est remis à jour sans le lien de sa chaîne s'il garde un autre lien ; sinon, ou une fois la soirée finie, il le garde, et le caster concerné peut, comme l'équipe ou le joueur, en demander la suppression par le formulaire de signalement (catégorie RGPD).",
      "Export de tes données : il rend aussi tes inscriptions de caster (avec ton « Prêt »), les liens de chaîne que tu as fournis sur un match, les matchs dont tu es l'arbitre désigné (avec ton « Prêt ») et si ton BattleTag vient de Battle.net ou a été tapé à la main.",
    ],
  },
  {
    // EF-29 (2026-10-29), décision 48 : le lien posé dans la configuration du
    // direct d'un match n'est plus rattaché à un membre de l'organisation parce
    // qu'il caste ce match : il dit, par une case de la fenêtre, si le lien est
    // celui de l'organisation ou sa propre chaîne. Ce que la suppression du
    // compte emporte change pour ces membres. Pour tous les comptes : pas de
    // public. Datée du lendemain de la mise en ligne (déploiement de la nuit
    // du 29 au 30 au plus tôt) ; l'entrée `2026-10-plusieurs-casters-par-match`,
    // publiée, n'est pas réécrite.
    id: "2026-10-lien-organisation-choix-explicite",
    publishedAt: "2026-10-31",
    // Seuls ceux qui règlent la diffusion d'un match (permission `live`) font
    // ce choix ou voient leur lien concerné : les autres comptes ne sont pas
    // avertis, la politique change pour tous (`isPrivacyPolicyVersion`).
    audience: "LIVE_STAFF",
    title: "Retransmission : le lien de l'organisation se choisit, il ne se déduit plus",
    links: [{ href: "/rgpd#retransmission", label: "Lire le paragraphe « Retransmission des matchs »" }],
    summary:
      "Un membre de l'organisation qui règle la diffusion d'un match indique désormais, par une case, si le lien posé est celui de l'organisation ou sa propre chaîne, au lieu que le site le déduise de ce qu'il caste : seule sa propre chaîne part avec son compte.",
    details: [
      "Ce qui change : dans la fenêtre de diffusion d'un match, un membre de l'organisation (permission de gérer les tournois) coche « Ce lien est celui de l'organisation » — décoché par défaut — pour dire que le lien est celui de l'organisation, ou le laisse décoché si c'est sa propre chaîne. Coché, le lien reste au match quoi qu'il arrive à son compte, même s'il caste ce match ; décoché, il lui est rattaché et part à la suppression de son compte, matchs joués compris, comme celui d'un caster. Un compte sans cette permission pose toujours sa propre chaîne.",
      "Ce qui ne change pas : un lien déjà enregistré garde son auteur d'alors ; réenregistrer le même lien n'en change pas l'auteur ; le lien qu'un caster ouvre à part et celui posé avant que le site n'enregistre qui le fournit sont traités comme avant.",
    ],
  },
  {
    // MATCH-PAGE-CONNECT (2026-11-02, demande de l'utilisateur) : la page du
    // match montre aux seules parties du match (joueurs des deux équipes,
    // casters, arbitre désigné) les infos de connexion — les contacts des deux
    // équipes, jusqu'ici dans la seule fenêtre « Contacts » —, et le tag
    // Discord certifié de l'arbitre désigné, nouveau lecteur (intérêt
    // légitime : les conditions v8 ne le prévoient pas). Pour tous les
    // comptes : pas de public. Datée du lendemain de la mise en ligne
    // (déploiement de la nuit du 2 au 3 novembre au plus tôt).
    id: "2026-11-page-du-match-infos-de-connexion",
    publishedAt: "2026-11-04",
    title: "Page du match : infos de connexion et tag Discord de l'arbitre",
    links: [{ href: "/rgpd#arbitre-designe", label: "Lire le paragraphe « Arbitre désigné d'un match »" }],
    summary:
      "La page d'un match montre désormais à ses seules parties — joueurs des deux équipes, casters, arbitre désigné — les contacts des deux équipes, comme la fenêtre « Contacts », et le tag Discord certifié de l'arbitre désigné, pour qu'on puisse le joindre.",
    details: [
      "Infos de connexion : les contacts présentés de chaque équipe (tag Discord certifié et, en Overwatch, BattleTag, même masqué, avec le rôle d'équipe) paraissent aussi sur la page du match, aux mêmes moments que dans la fenêtre « Contacts » — dès que les deux adversaires sont connus si tu joues ou arbitres ce match (ou si, arbitre du site, tu le castes), le temps du match si tu castes —, et seulement aux parties du match : ni aux autres membres, ni aux visiteurs, ni aux arbitres sans rôle sur ce match (qui gardent la fenêtre « Contacts »).",
      "Arbitre désigné : son tag Discord certifié est maintenant présenté, dans la fenêtre « Contacts » et sur la page du match, à ses deux équipes et à ses casters, aux mêmes moments que son BattleTag — jamais dans la fenêtre de lancement ni aux arbitres sans rôle sur ce match ; s'il caste aussi le match, son tag et son BattleTag suivent la règle des casters : ses parties ne les lisent que le temps du match, fenêtre de lancement comprise, les autres arbitres dès que ses deux adversaires sont connus. Les conditions d'utilisation ne le prévoyant pas, c'est au titre de l'intérêt légitime (que les parties puissent joindre leur arbitre) : l'arbitre peut s'y opposer par le formulaire de signalement (catégorie RGPD), avec le même effet qu'une opposition à sa présentation aux parties (retrait de ses matchs non terminés).",
      "Ce qui ne change pas : rien de nouveau n'est collecté, et rien de cela n'entre dans ce que le site diffuse à tous les spectateurs d'un tournoi.",
    ],
  },
  {
    // MATCH-VOICE (2026-11-02, demande de l'utilisateur) : salons vocaux
    // d'équipe ouverts par le bot avant un match, lancement retenu tant
    // qu'ils ne sont pas pleins (intérêt légitime, registre T18). Pour tous
    // les comptes. Datée du lendemain de la mise en ligne : fusion le
    // 2026-11-02 avant la fenêtre de déploiement de la nuit, en ligne le
    // 2026-11-03 au plus tôt — à avancer si le déploiement glisse.
    id: "2026-11-salons-vocaux-equipe",
    publishedAt: "2026-11-04",
    title: "Salons vocaux d'équipe avant les matchs",
    links: [{ href: "/rgpd#salons-vocaux", label: "Lire le paragraphe « Salons vocaux d'équipe »" }],
    summary:
      "Un tournoi peut désormais ouvrir, à partir d'un quart d'heure avant chaque match, un salon vocal Discord de 5 places par équipe, et n'en lancer le match qu'une fois les deux salons pleins : le bot compte les personnes présentes, et le site garde le salon, son nombre et ses heures, jamais qui.",
    details: [
      "Ce qui change : dans un tournoi qui a l'option « Salons vocaux d'équipe » (éteinte par défaut), le bot de l'association crée un salon vocal au nom de chaque équipe d'un match, à partir de 15 minutes avant son heure — jamais pour une entrée en tournoi individuel ni pour un match contre une équipe fantôme. Le match attend que les deux salons soient pleins (l'arbitrage peut le forcer ; si le bot ne répond pas, il n'attend pas), et sa page montre « Salon vocal : 3/5 » à ses équipes, à ses casters et au staff (tout membre connecté peut aussi lire ce nombre ; un visiteur sans compte voit seulement si le match attend ses salons).",
      "Ce qui est traité : pour compter, le bot tient en mémoire en permanence (option allumée ou non), sans jamais l'enregistrer, l'état vocal (identifiant Discord du membre et de sa session vocale, salon où il se trouve, micro ou son coupés par lui ou par la modération, partage d'écran ou caméra actifs, demande de parole et mise en sourdine de scène), avec la fiche de membre que Discord y joint, des membres du serveur Discord de l'association, et garde de chaque salon une fiche sans nom (identifiant, numéros du match et de l'équipe, heures) ; le site ne reçoit et ne garde que l'identifiant du salon, les numéros du match et de l'équipe, ce nombre et les heures du comptage (ou d'une panne du bot), de création et de rendu, effacés une semaine après que le salon a été rendu (match terminé, score validé, annulé, retombé en attente ou sorti du programme, équipe sortie de l'appariement, tournoi terminé ou option éteinte). Le bot supprime le salon dès qu'il se vide une fois rendu, au plus tard 24 heures et demie après (bot en marche, sauf si Discord l'en empêche : il réessaie à chaque balayage). C'est au titre de l'intérêt légitime (bon déroulement des tournois) ; rejoindre un salon reste un choix, mais tant que les deux ne sont pas pleins, le match attend que l'arbitrage force son lancement. Vous pouvez vous opposer à ce traitement (section « Vos droits » de la page RGPD).",
    ],
  },
  {
    // ERASURE-FOLLOWUP (2026-11-02, décisions D12 et D13 de l'utilisateur) :
    // une inscription à un tournoi individuel pas encore commencé, sans match,
    // ne retient plus le compte (effacement complet, inscription retirée), et
    // la fiche d'un compte supprimé n'est gardée que s'il a joué. Pour tous les
    // comptes. Datée du lendemain de la mise en ligne (fusion le 2026-11-02 au soir,
    // déploiement la nuit même).
    id: "2026-11-suppression-inscription-solo-et-fiche",
    publishedAt: "2026-11-04",
    title: "Suppression du compte : inscriptions individuelles à venir et fiche du joueur",
    links: [{ href: "/rgpd#donnees-connexion", label: "Lire ce que la suppression emporte" }],
    summary:
      "Si rien d'autre ne le retient, supprimer ton compte l'efface désormais entièrement même si tu es inscrit à un tournoi individuel qui n'a pas encore commencé : l'inscription est retirée avec lui. Et la fiche d'un compte supprimé ne reste visible que s'il a joué au moins un match.",
    details: [
      "Inscriptions individuelles : une inscription à un tournoi individuel pas encore commencé, où tu n'as disputé aucun match, ne garde plus ton compte sous un pseudo d'emprunt — si rien d'autre ne le retient (match joué, équipe possédée, tournoi organisé, engagement dans un tournoi individuel déjà commencé ou terminé), il est effacé entièrement et l'inscription retirée du tournoi ; sinon, l'inscription reste, sous un pseudo d'emprunt. Une fois le tournoi commencé ou terminé, l'engagé reste, sous un pseudo d'emprunt, comme avant.",
      "Fiche du joueur : la fiche d'un compte supprimé, sous son pseudo d'emprunt, n'est plus gardée que s'il a joué au moins un match (ses statistiques appartiennent aussi à ses adversaires) ; sinon la page est introuvable, et son nom s'affiche sans lien.",
      "Ce qui ne change pas : rien de nouveau n'est collecté ; les traces qui restent après toute suppression (notamment sauvegardes chiffrées, journal des suppressions, données de connexion, mesure d'audience) sont les mêmes.",
    ],
  },
  {
    // TEAM-INVITE-NOTIFY (demande de l'utilisateur du 2026-10-28, reprise de
    // fantôme confirmée le 2026-11-03) : le joueur invité, celui à qui le staff
    // propose une reprise et le nouveau propriétaire sont prévenus (push, sujet
    // `TEAM_INVITATION`, et message privé Discord). Pour tous les comptes.
    // Datée du lendemain de la nuit de déploiement suivant la fusion prévue le
    // 2026-11-03 — à avancer si la fusion glisse.
    id: "2026-11-invitations-equipe-notifiees",
    publishedAt: "2026-11-05",
    title: "Invitations d'équipe annoncées en push et sur Discord",
    links: [{ href: "/rgpd#notifications", label: "Lire la section « Notifications push »" }],
    summary:
      "Quand une équipe t'invite, quand le staff te propose de reprendre une équipe fantôme, ou quand la propriété de ton équipe t'est transférée, le site te prévient désormais en notification push et par un message privé du bot Discord.",
    details: [
      `Ce qui change : la notification push (sujet « Invitations d'équipe », que tu peux couper depuis Mon profil) et le message privé Discord (si tu as rattaché ton compte Discord ou certifié ton tag) ne nomment que l'équipe — jamais qui t'invite, te propose la reprise ou te transfère l'équipe — et renvoient à Mon profil, où l'invitation s'accepte ou se refuse, ou à la fiche de l'équipe. Pour une invitation ordinaire, une même équipe ne fait prévenir le même joueur qu'une fois toutes les ${TEAM_INVITE_NOTICE_COOLDOWN_HOURS} heures, une équipe ou une même personne ${TEAM_INVITE_NOTICES_DAILY_CAP} joueurs au plus dans ce délai, et un joueur ne reçoit l'invitation que de ${TEAM_INVITE_NOTICES_PER_PLAYER_CAP} équipes au plus dans ce délai ; une reprise proposée par le staff n'est annoncée qu'une fois par équipe et par joueur dans ce délai ; une propriété transférée prévient à chaque transfert ; l'invitation, elle, est toujours enregistrée.`,
      "Ce qui ne change pas : rien de nouveau n'est collecté ni conservé ; rien ne part à un compte suspendu ou supprimé, ni à l'auteur du geste. Le message privé relève de l'organisation des compétitions (intérêt légitime, registre T03), auquel tu peux t'opposer (section « Vos droits » de la page RGPD) ; la notification push, de ton accord (registre T12).",
    ],
  },
  {
    // MATCH-REFEREE-FINISH (décision de l'utilisateur du 2026-11-03) : en
    // Marvel Rivals, caster ou arbitrer ne demande plus de compte Battle.net
    // rattaché (le BattleTag n'y sert à rien, décision 35) ; Overwatch garde
    // la condition. Public : les comptes pouvant caster (permission `live`).
    // Datée du lendemain de la nuit de déploiement — à avancer si la fusion glisse.
    id: "2026-11-battlenet-requis-overwatch-seulement",
    publishedAt: "2026-11-05",
    audience: "LIVE_STAFF",
    title: "Caster ou arbitrer : Battle.net demandé en Overwatch seulement",
    links: [
      { href: "/rgpd#donnees-collectees", label: "Lire les conditions pour caster un match" },
      { href: "/rgpd#arbitre-designe", label: "Lire le paragraphe « Arbitre désigné d'un match »" },
    ],
    summary:
      "Pour caster ou arbitrer un match Marvel Rivals, le compte Battle.net rattaché n'est plus demandé : le tag Discord certifié suffit, avec la permission de diffusion ou d'arbitrage. Pour un match Overwatch, rien ne change.",
    details: [
      "Ce qui change : le site ne vérifie plus, pour un match Marvel Rivals, que ton compte Battle.net est rattaché ni que ton BattleTag en vient ; il n'en tient plus compte pour ces matchs. Pour un match Overwatch, la condition reste : tag Discord certifié et BattleTag tiré d'un compte Battle.net rattaché. Les conditions d'utilisation, qui ne demandent Battle.net qu'aux arbitres, le diront à leur prochaine version.",
      "Ce qui ne change pas : rien de nouveau n'est collecté ni conservé, et un caster ou un arbitre est présenté aux parties de son match comme avant ; seul un membre du staff sans Battle.net, qui ne pouvait pas caster ou arbitrer un match Marvel Rivals, peut désormais le faire et y être présenté (pseudo et tag Discord certifié).",
    ],
  },
  {
    id: "2026-11-tag-discord-arbitre-execution-du-service",
    // Même date que l'entrée précédente et que « 5 novembre 2026 » dans /rgpd
    // (FR + EN) et le registre T04 — tout avancer ensemble si la fusion glisse.
    publishedAt: "2026-11-05",
    audience: "LIVE_STAFF",
    title: "Arbitre désigné : la base de la présentation de ton tag Discord",
    links: [{ href: "/rgpd#arbitre-designe", label: "Lire le paragraphe « Arbitre désigné d'un match »" }],
    summary:
      "Si tu arbitres un match, la présentation de ton tag Discord certifié à ses deux équipes et à ses casters repose désormais, une fois la version 7 des conditions ou une suivante acceptée, sur l'exécution du service, et non plus sur l'intérêt légitime : sans lui, les parties du match ne peuvent pas te joindre.",
    details: [
      "Ce qui change : la base juridique de cette présentation, jugée strictement nécessaire au fonctionnement minimum du service, une fois la version 7 des conditions ou une suivante acceptée (avant cette acceptation, l'intérêt légitime, avec le même droit d'opposition) ; une fois cette version acceptée, elle n'a plus d'opposition propre.",
      "Ce qui ne change pas : rien de nouveau n'est collecté ni montré, aux mêmes personnes et aux mêmes moments ; ton opposition d'arbitre (formulaire de signalement, catégorie RGPD) — à ta présentation avant la version 7, ou à l'affichage de ton pseudo aux membres —, retenue, te retire toujours de tes matchs non terminés, ce tag compris.",
    ],
  },
  {
    id: "2026-11-tag-discord-arbitre-version-9",
    // Décision 11 du 2026-11-04 : la bascule du tag Discord de l'arbitre suit la
    // version 9, pas la version 7 qu'annonçait l'entrée publiée
    // `2026-11-tag-discord-arbitre-execution-du-service` (laissée telle quelle).
    // Même date que la version 9 (`TERMS_UPDATED_AT`) et que « 6 novembre 2026 »
    // dans /rgpd (FR + EN) et le registre T04 — tout avancer ensemble si la fusion glisse.
    publishedAt: "2026-11-06",
    audience: "LIVE_STAFF",
    title: "Arbitre désigné : la base de ton tag Discord suit la version 9",
    links: [{ href: "/rgpd#arbitre-designe", label: "Lire le paragraphe « Arbitre désigné d'un match »" }],
    summary:
      "Si tu arbitres un match, la présentation de ton tag Discord certifié à ses deux équipes et à ses casters repose désormais, une fois la version 9 des conditions ou une suivante acceptée, sur l'exécution du service, et non plus sur l'intérêt légitime : sans lui, les parties du match ne peuvent pas te joindre.",
    details: [
      "Ce qui change : la base juridique de cette présentation, jugée strictement nécessaire au fonctionnement minimum du service, une fois la version 9 des conditions ou une suivante acceptée — et non la version 7, comme l'annonçait l'avis du 5 novembre 2026 (avant cette acceptation, l'intérêt légitime, avec le même droit d'opposition) ; une fois cette version acceptée, elle n'a plus d'opposition propre.",
      "Ce qui ne change pas : rien de nouveau n'est collecté ni montré, aux mêmes personnes et aux mêmes moments ; ton opposition d'arbitre (formulaire de signalement, catégorie RGPD) — à ta présentation avant la version 7 (avant la version 9 pour ce tag), ou à l'affichage de ton pseudo aux membres —, retenue, te retire toujours de tes matchs non terminés, ce tag compris.",
    ],
  },
  {
    // ERASURE-D2 + MATCH-REFEREE-FINISH (décisions de l'utilisateur du
    // 2026-11-03, T1 à T3, R4b : une seule version 9 pour les deux lots ;
    // décisions du 2026-11-04 : anonyme dès la demande, réactivation d'un
    // compte suspendu, salons vocaux sur l'intérêt légitime, correction de
    // l'annonce de la version 6 reprise ici — l'entrée publiée n'est pas
    // retouchée) : conditions d'utilisation, version 9. Pour tous les comptes.
    // Même date que `TERMS_UPDATED_AT` — tout avancer ensemble si la fusion glisse.
    id: "2026-11-conditions-v9-contacts-et-suppression",
    publishedAt: "2026-11-06",
    title: "Conditions d'utilisation : version 9 (contacts de match, salons vocaux, suppression du compte)",
    links: [
      { href: "/conditions-utilisation#contacts-de-match", label: "Lire la section « Contacts de match »" },
      { href: "/conditions-utilisation#compte", label: "Lire la section « Compte »" },
    ],
    summary:
      "Les conditions d'utilisation passent en version 9 : elles disent désormais ce que la page d'un match montre à ses parties, que Battle.net n'est demandé qu'à l'arbitre d'un match Overwatch, ce que sont les salons vocaux d'équipe, et ce que la suppression d'un compte emporte. Elle est à accepter : une fenêtre te la présente tant que tu ne l'as pas acceptée.",
    asksTermsAcceptance: true,
    details: [
      "Contacts de match : la page du match montre, aux seules parties du match (membres de ses deux équipes, ses casters, son arbitre désigné), les contacts des deux équipes et le tag Discord certifié de l'arbitre désigné, aux mêmes moments que la fenêtre « Contacts » — ce partage étant strictement nécessaire au fonctionnement minimum du service ; la fenêtre de lancement ne montre jamais le tag Discord de l'arbitre désigné, sauf s'il caste aussi le match, et les autres arbitres ne lisent ces contacts que dans la fenêtre « Contacts ». Le BattleTag n'est présenté que dans un tournoi Overwatch, et arbitrer un match ne demande un BattleTag tiré d'un compte Battle.net rattaché que pour un match Overwatch.",
      "Salons vocaux d'équipe : dans un tournoi qui a l'option, le bot ouvre un salon vocal à chaque équipe avant ses matchs ; le lancement du match n'en dépend pas et personne n'y est compté (la page du match dit seulement si chaque salon est ouvert) ; ces salons reposent sur l'intérêt légitime de l'association (bon déroulement des tournois).",
      "Suppression du compte : elle ne devient définitive qu'au bout de 30 jours, pendant lesquels se reconnecter permet de réactiver le compte (par une confirmation explicite ; un compte suspendu peut aussi être réactivé, et revient suspendu) ; dès la demande, le compte est montré anonyme partout (pseudo d'emprunt, sans avatar ni fiche, dans les résultats, classements, effectifs et pages de tournoi) — la réactivation lui rend son pseudo et son avatar, que personne d'autre ne peut prendre d'ici là (pris malgré tout, le pseudo revient, raccourci au besoin, suivi de « OG » — ou « OG2 », « OG3 »… jusqu'à « OG10 » si ceux-là le sont aussi, à défaut le pseudo d'emprunt —, à changer dans le profil) —, le compte quitte ses équipes (propriété transmise à un copropriétaire, un gérant, un capitaine ou un autre membre ; équipe fantôme ou dissoute s'il en était le seul joueur), ses tournois organisés passent à un autre membre du staff quand quelqu'un peut les reprendre, ses inscriptions à un tournoi individuel pas encore commencé sont retirées, ses casts de matchs pas encore terminés, ses désignations d'arbitre et ses invitations et demandes d'adhésion d'équipe en attente sont retirés et ses matchs restants d'un tournoi individuel en cours où il n'a jamais joué sont perdus par forfait — sans retour à la réactivation.",
      "Côté données : pendant les 30 jours, le vrai pseudo et l'avatar sont gardés à part, pour la seule réactivation, puis effacés ; la demande est notée au journal hors base qui rejoue les suppressions après la restauration d'une sauvegarde (identifiant et date de création du compte, date de la demande), et remplacée dans ce journal, à la réactivation, par une ligne qui porte la date de celle-ci et celle de la demande défaite (pour qu'une sauvegarde restaurée ne ramène pas le compte en attente de suppression) ; se connecter à un compte en attente de suppression crée un ticket de réactivation de 15 minutes (compte, moyen de connexion, échéance et empreinte du jeton) et le cookie strictement nécessaire qui le porte (`__Host-bg_reactivation`) ; à l'effacement d'un compte, l'empreinte (SHA-256) d'un avatar retiré par la modération est gardée, sans lien avec aucun compte, pour en refuser la remise en ligne ; le journal du staff sur Discord note les suppressions demandées et leurs réactivations, ainsi que les retraits ou forfaits qu'elles entraînent, en une ligne par tournoi pour ceux-ci, sans nommer le joueur (« un joueur »).",
      "Correction : le message privé qui annonçait la version 6 des conditions d'utilisation disait « Aucun accord ne t'est demandé », alors que les conditions, elles, demandent ton accord : c'est la fenêtre d'acceptation qui le recueille, et elle te présente la version 9 tant que tu ne l'as pas acceptée.",
      `Conditions d'utilisation : la version 9, en vigueur depuis le 6 novembre 2026, le dit dans ses sections « Compte » et « Contacts de match ». Une fenêtre te la présente tant que tu ne l'as pas acceptée : l'accepter permet de continuer à utiliser le site.`,
    ],
  },
  {
    // EF-43 (décisions de l'utilisateur du 2026-11-04 : décision 22 et suites
    // 1+2 de D2) : les salons vocaux ne retiennent plus le lancement du match,
    // le nombre de présents n'est plus demandé au bot ni gardé (colonnes
    // `members` et `counted_at` retirées). Pour tous les comptes. Les entrées
    // publiées (`2026-11-salons-vocaux-equipe`) ne sont pas retouchées ; celle de la
    // version 9, pas encore en ligne, est reformulée sur place (ni attente ni comptage).
    id: "2026-11-salons-vocaux-sans-comptage",
    publishedAt: "2026-11-06",
    title: "Salons vocaux d'équipe : plus de comptage, plus d'attente",
    links: [{ href: "/rgpd#salons-vocaux", label: "Lire le paragraphe « Salons vocaux d'équipe »" }],
    summary:
      "Les salons vocaux d'équipe ne retiennent plus le lancement d'un match, et le bot ne compte plus les personnes présentes : le site ne garde, pour chaque salon, que son identifiant et ses horaires — ni qui s'y trouve, ni combien.",
    details: [
      `Ce qui change : un match qui a ses salons se lance comme dans tout autre tournoi, qu'ils soient pleins ou non ; sa page dit seulement si chaque salon est ouvert. Le nombre de personnes présentes n'est plus demandé au bot, et celui déjà gardé est effacé avec sa colonne (hors les copies de sauvegarde chiffrées, ${BACKUP_RETENTION_DAYS} jours au plus). Les salons s'ouvrent désormais aussi pour un match déjà lancé ou dont le score attend sa confirmation. Le salon est désormais aussi rendu quand une entrée en tournoi individuel ou une équipe fantôme entre dans le match, quand le tournoi est de nouveau masqué ou ramené avant son départ, ou quand le match reste sans score validé ${VOICE_CHANNEL_LATE_HOURS} heures après son horaire ; tant qu'il est ouvert et dès ${VOICE_CHANNEL_LEAD_MINUTES} minutes avant l'horaire du match, le site le redemande au bot, au nom de l'équipe, environ une fois par minute, pour en rouvrir un s'il a été supprimé.`,
      "Ce qui reste : pour savoir si un salon est vide et le supprimer, le bot tient toujours en mémoire, sans l'enregistrer, l'état vocal des membres du serveur Discord de l'association ; rien de nouveau n'est collecté. C'est toujours au titre de l'intérêt légitime (bon déroulement des tournois).",
    ],
  },
  {
    // MATCH-CHECKIN (décisions de l'utilisateur du 2026-11-04) : le brief du
    // salon et le rappel des règles de l'autogestion fusionnent en un seul
    // message, le « check-in du match », envoyé 15 minutes avant le coup
    // d'envoi (à défaut d'horaire, à l'ouverture du salon) et à **tous les
    // joueurs** des deux engagées, et non plus aux seuls gestionnaires : les
    // destinataires s'élargissent et le moment change, donc à annoncer.
    id: "2026-11-check-in-du-match",
    publishedAt: "2026-11-06",
    title: "Check-in du match : un seul message, 15 minutes avant, à tous les membres des engagées",
    links: [MATCH_DM_PARAGRAPH_LINK],
    summary:
      "Le message des réglages du salon devient le « check-in du match » : il part désormais 15 minutes avant le coup d'envoi, et à tous les membres des deux engagées — plus seulement à qui gère une équipe.",
    details: [
      "Ce qui change : le moment (15 minutes avant le coup d'envoi, au lieu de l'ouverture du salon — sauf si le salon ouvre plus tôt, et pour un match sans horaire, qui gardent l'ouverture du salon) et les destinataires (tous les membres des deux engagées — joueurs, coachs et managers compris —, et plus seulement leurs propriétaires et managers). Le message dit aussi de rejoindre le salon vocal de son équipe et le salon de check-in, les paramètres de partie, le déroulé des maps, le lien de diffusion du match s'il est public, le rappel de saisir les scores et à qui signaler un problème.",
      "Ce qui ne change pas : il ne contient toujours ni BattleTag, ni tag Discord, ni pseudo de joueur (en tournoi individuel, il dit « toi » et « ton adversaire ») ; le message privé ne part qu'à un tag Discord certifié et se coupe, comme les autres messages de match, par la case « Messages privés Discord de mes matchs » de « Mon profil » ; le sujet de la notification push, « Réglages du salon », devient « Check-in du match » : actif par défaut sur un appareil abonné, il se coupe dans « Mon profil ».",
    ],
  },
  {
    // CAST-SETTINGS (demande de l'utilisateur du 2026-11-04) : un caster peut
    // donner, pour un cast précis, un BattleTag autre que celui de son compte
    // (`bg_match_casters.cast_battletag`). Donnée nouvelle, montrée aux mêmes
    // personnes et aux mêmes moments que celui du compte — seuls les casters
    // sont concernés, d'où le public. Publiée le lendemain de la mise en ligne
    // prévue, l'heure du déploiement n'étant pas connue (§ Dates corrigées).
    audience: "LIVE_STAFF",
    id: "2026-11-battletag-de-cast",
    publishedAt: "2026-11-06",
    title: "Un BattleTag propre à un cast",
    links: [{ href: "/rgpd#retransmission", label: "Lire le paragraphe « Retransmission des matchs »" }],
    summary:
      "Si tu castes un match, tu peux donner, en t'inscrivant ou dans « Configurer ma diffusion », un BattleTag propre à ce cast : c'est lui, et non celui de ton profil, qui est montré aux parties du match et aux arbitres. Laissé vide, rien ne change. Ouvrir ton propre stream demande désormais le lien de ta chaîne.",
    details: [
      "Ce que le site garde : le BattleTag que tu tapes pour ce cast, avec ton inscription de caster sur ce match ; il part avec elle (retrait du cast, suppression de ton compte) et n'est jamais recopié sur ton profil ; il figure dans l'export de tes données, avec cette inscription.",
      "À qui il est montré, et quand : exactement comme le BattleTag de ton profil l'était — dans les fenêtres « Contacts » et de lancement et sur la page du match, aux membres de ses deux équipes et à ses autres casters le temps du match seulement, à son arbitre désigné et aux arbitres (permission « tournois ») dès que ses deux adversaires sont connus, dans un tournoi Overwatch seulement, au titre de l'exécution du service. Personne ne le vérifie : il n'est jamais présenté comme un BattleTag prouvé, et le réglage « BattleTag OW » de ton profil ne le masque pas — c'est toi qui le donnes, pour ce match.",
      "Le lien de ta chaîne devient obligatoire pour ouvrir ton propre stream sur un match (il était facultatif) : il est publié avec le match, comme avant, et part comme avant (paragraphe « Retransmission des matchs »). Rejoindre un stream existant n'en demande pas.",
      "Un membre de l'organisation qui caste peut aussi indiquer, en ouvrant son propre stream ou dans « Configurer ma diffusion », que son lien est celui de l'organisation : ce lien ne part alors pas avec son compte, mais avec ce stream quand plus aucun caster ne le tient.",
    ],
  },
  {
    // CAST-FOLLOWUP (décision de l'utilisateur du 2026-11-05) : le check-in du
    // match ne part plus qu'en autogestion et à ceux qui gèrent les engagées,
    // une seule fois par match. Destinataires restreints : à annoncer.
    // L'entrée « 2026-11-check-in-du-match »,
    // publiée, ne se réécrit pas — celle-ci la complète.
    id: "2026-11-check-in-aux-gerants",
    publishedAt: "2026-11-06",
    title: "Check-in du match : en autogestion seulement, à ceux qui gèrent l'équipe",
    links: [MATCH_DM_PARAGRAPH_LINK],
    summary:
      "Le check-in du match ne part plus que pour un match en autogestion, et seulement au propriétaire et aux managers de chaque équipe (ou au joueur d'un tournoi individuel), une seule fois par match.",
    details: [
      "Ce qui change pour le check-in : un match arbitré ou sans décision d'arbitrage n'en reçoit plus ; joueurs et coachs d'une équipe n'en reçoivent plus, seuls son propriétaire et ses managers. Il ne part qu'une fois par match et par engagée : ni un changement d'horaire, ni un lancement annulé, ni un réappariement ne le renvoient. Le site garde la trace de cet envoi (le match, sa place dans le tournoi et l'engagée) avec le tournoi : même un retour arrière qui efface puis recrée le match ne le renvoie pas ; elle part avec le tournoi ou l'engagée.",
      "Ce qui ne change pas : le contenu du check-in (sans BattleTag, tag Discord ni pseudo de joueur), le message privé réservé à un tag Discord certifié, et la case « Messages privés Discord de mes matchs » de « Mon profil » pour s'y opposer.",
    ],
  },
  {
    // CAST-FOLLOWUP : le compte du caster qui pose le mode d'antenne
    // (`bg_matches.live_trigger_user_id`) est gardé, et l'arbitre désigné
    // règle la diffusion de son match. Seuls casters et arbitres sont concernés.
    audience: "LIVE_STAFF",
    id: "2026-11-mode-d-antenne-et-arbitre",
    publishedAt: "2026-11-06",
    title: "Mode d'antenne : réservé à qui l'a posé, et l'arbitre désigné règle la diffusion",
    links: [{ href: "/rgpd#retransmission", label: "Lire le paragraphe « Retransmission des matchs »" }],
    summary:
      "Le mode d'antenne d'un match ne se change plus que par le caster qui l'a posé, l'arbitre désigné du match ou un administrateur. L'arbitre désigné peut aussi modifier les liens des casters de son match et configurer la diffusion de l'organisation.",
    details: [
      "Ce que le site garde : le compte du caster qui a posé le mode d'antenne, avec le match ; il est effacé quand ce caster quitte le match ou ne remplit plus la condition pour le caster, que le mode est retiré, ou que son compte est supprimé — l'arbitre désigné ou un administrateur qui change le mode le lui laisse —, et figure dans l'export de tes données.",
      "Qui règle quoi : un mode posé par le staff reste au staff ; un co-caster ne peut plus changer celui d'un autre. L'arbitre désigné d'un match, pour ce seul match, voit et modifie les liens de ses casters et la configuration de la diffusion de l'organisation — l'arbitre d'un autre match, non.",
    ],
  },
  {
    // NEW-MATCH-NOTIF (demande de l'utilisateur du 2026-11-09) : annonce d'un
    // nouveau match aux membres des deux équipes (push `NEW_MATCH`, actif
    // d'office sur les appareils abonnés — décision D5 —, et message privé de
    // match). Pour tous les comptes. Datée du déploiement prévu (2026-11-10).
    id: "2026-11-annonce-nouveau-match",
    publishedAt: "2026-11-10",
    title: "Annonce d'un nouveau match",
    links: [MATCH_DM_PARAGRAPH_LINK, { href: "/rgpd#notifications", label: "Lire la section « Notifications push »" }],
    summary:
      "Dès que les deux adversaires d'un de tes matchs sont connus, première manche comprise, tu es prévenu : l'équipe adverse, l'horaire s'il est posé et le lien de la page du match, en message privé Discord et en notification push.",
    details: [
      "Qui est prévenu : tous les membres des deux équipes (ou le joueur d'un tournoi individuel, sans que le message nomme son adversaire) — personne pour une équipe fantôme, et rien pour un match dont une équipe est dissoute —, une seule fois par match et par affiche, dès que les deux adversaires sont connus, première manche comprise ; si l'horaire est déjà posé, l'annonce le donne et « Match programmé » ne part pas en plus. Aucun pseudo, BattleTag ni tag Discord n'y figure, seulement des noms d'équipe.",
      "Notifications push : ce nouveau sujet, « Nouveau match », est actif d'office sur les appareils déjà abonnés, comme tout sujet ; tu peux le couper dans « Mon profil » — l'horaire déjà posé à l'appariement ne part qu'avec lui, et seuls les rappels le redonnent alors. Message privé Discord : seulement si ton tag est certifié, au titre de l'intérêt légitime (bon déroulement des tournois) ; la case « Messages privés Discord de mes matchs » de « Mon profil » le coupe avec les autres.",
      "Ce que le site garde, avec le tournoi et effacé avec lui ou avec l'une des deux engagées une fois supprimée (une équipe dissoute reste au tournoi, et la trace avec elle) : pour chaque match annoncé, sa place dans le tournoi, les numéros des deux engagées, l'horaire annoncé et la date de la trace — ou la marque qu'il n'a pas été annoncé (match déjà apparié à la mise en service, équipe dissoute, envoi échoué trois fois) —, pour ne l'annoncer qu'une fois par affiche ; en tournoi individuel, le numéro d'une entrée renvoie à son joueur, qui n'y est plus reconnaissable une fois son compte anonymisé. Rien de nouveau n'est collecté sur ton compte.",
      "Le registre précise aussi ce que le site gardait déjà sans le dire : les traces d'envoi des départs de match (match, affiche et phase de l'annonce, avec leur date), conservées avec le match.",
    ],
  },
  {
    // CAST-3 (décision D7 de l'utilisateur du 2026-11-09) : la case « Ce lien
    // est celui de l'organisation » quitte les fenêtres du caster (inscription,
    // « Configurer ma diffusion ») ; seule la configuration du direct la garde.
    // Seuls casters et arbitres sont concernés.
    audience: "LIVE_STAFF",
    id: "2026-11-lien-de-l-organisation-hors-du-cast",
    publishedAt: "2026-11-10",
    title: "Le lien de l'organisation ne se dit plus en castant",
    links: [{ href: "/rgpd#retransmission", label: "Lire le paragraphe « Retransmission des matchs »" }],
    summary:
      "En ouvrant ton propre stream ou dans « Configurer ma diffusion », tu ne peux plus dire que ton lien est celui de l'organisation : il est toujours le tien, et part avec ton compte s'il est supprimé.",
    details: [
      "Seule la configuration du direct du match (staff de l'organisation, arbitre désigné) dit encore si un lien est celui de l'organisation ; ce qu'elle garde ne change pas.",
      "Un lien qu'un caster avait dit de l'organisation avant ce changement garde ce statut : il ne part pas avec son compte, mais avec ce stream quand plus aucun caster ne le tient.",
    ],
  },
  {
    // CAST-FOLLOWUP-REVIEW (#575, revue juridique de #560) : l'entrée publiée
    // « 2026-11-mode-d-antenne-et-arbitre » disait « un administrateur » (c'est
    // le staff `tournaments` + `live`, `castOverseer`), « un mode posé par le
    // staff reste au staff » (un caster qui change un mode sans maître en
    // devient le maître) et l'effacement du compte du maître devenu inéligible
    // (vrai avant le lancement seulement). Elle ne se réécrit pas : celle-ci la
    // corrige. Casters et arbitres seulement ; datée de la mise en ligne de
    // la nuit du 10 au 11 novembre 2026, comme les entrées voisines (D32).
    audience: "LIVE_STAFF",
    id: "2026-11-mode-d-antenne-precisions",
    publishedAt: "2026-11-11",
    title: "Mode d'antenne : qui le règle, et quand le compte du caster est effacé",
    links: [{ href: "/rgpd#retransmission", label: "Lire le paragraphe « Retransmission des matchs »" }],
    summary:
      "Précisions sur le mode d'antenne d'un match : le staff qui a les permissions d'arbitrage et de diffusion le règle, administrateur ou non ; un caster qui change un mode sans maître en devient le maître (sauf quand le match porte le lien de l'organisation) ; le compte du caster qui le tient reste avec le match après son lancement, même s'il ne remplit plus la condition pour le caster.",
    details: [
      "Qui le règle : là où l'annonce du 6 novembre 2026 disait « un administrateur », c'est tout membre du staff qui a à la fois la permission d'arbitrage et celle de diffusion, administrateur ou non. Avec l'arbitre désigné du match, il change ou retire le mode de tout caster.",
      "Un mode sans maître — posé par qui ne caste pas le match (staff, arbitre), ou dont le caster qui le tenait est parti ou, avant le lancement, ne remplit plus la condition — ne reste pas au staff : un caster du match qui le change en devient le maître (sauf quand le match porte le lien de l'organisation : seuls ce staff et l'arbitre désigné le changent alors), et le site garde alors son compte avec le match, comme celui du caster qui l'a posé. Seuls ce staff et l'arbitre désigné retirent un mode sans maître ; il part aussi quand le dernier caster quitte le match, ou que le staff l'en retire, sans qu'aucun stream reste.",
      "Quand ce compte est effacé : quand le caster quitte le match ou en est retiré avant son lancement (condition du cast plus remplie, ou devenu joueur du match), que le mode est retiré, ou que son compte est supprimé. Avant le lancement, un caster qui ne remplit plus la condition n'est plus tenu pour le maître : le premier changement qu'un autre fait au mode efface son compte (ou le remplace par celui du caster qui le change). Une fois le match lancé, le caster reste inscrit et garde le mode, même s'il ne remplit plus la condition : son compte reste avec le match, contrairement à ce que disait l'annonce du 6 novembre 2026.",
      "Ce qui ne change pas : rien de nouveau n'est collecté ; ce compte figure toujours dans l'export de tes données.",
    ],
  },
  {
    // CAST-FOLLOWUP-REVIEW (#575, revue juridique de #560) : l'entrée publiée
    // « 2026-11-check-in-aux-gerants » disait la trace faite du match, de sa
    // place et de l'engagée, effacée avec le tournoi ou l'engagée seulement ;
    // la table garde la place, l'engagée et la date de l'envoi, et la
    // reconstruction du plateau l'efface (`forgetLobbyBriefMarks`). La
    // consigne du vocal ne part que pour un match suivi (`voice_tracked`).
    // Pour tous les comptes ; datée de la mise en ligne du 11 novembre 2026 (D32).
    id: "2026-11-check-in-trace-precisions",
    publishedAt: "2026-11-11",
    title: "Check-in du match : sa trace d'envoi et la consigne du vocal précisées",
    links: [MATCH_DM_PARAGRAPH_LINK],
    summary:
      "Précisions sur le check-in du match : la trace de son envoi porte sa date et part aussi quand le tableau est reconstruit, et la consigne de rejoindre le salon vocal de ton équipe n'y figure que dans un tournoi qui a des salons vocaux d'équipe.",
    details: [
      "Ce que le site garde : pour chaque check-in envoyé, la place du match dans le tournoi (phase, tableau, manche, numéro), l'engagée et la date de l'envoi — pas le numéro du match, que l'annonce du 6 novembre 2026 citait. Cette trace part avec le tournoi ou l'engagée, et aussi quand le tableau à élimination de la phase (ou du tournoi) est reconstruit parce que le nombre d'engagées a changé : ses nouvelles rencontres reçoivent alors leur propre check-in. Un retour arrière, lui, la garde.",
      "Contenu : la consigne de rejoindre le salon vocal de ton équipe n'y figure que dans un tournoi qui a l'option « Salons vocaux d'équipe », pour un match qui a un horaire, jamais en tournoi individuel ni contre une équipe fantôme.",
      "Ce qui ne change pas : les destinataires, le message privé réservé à un tag Discord certifié, et la case « Messages privés Discord de mes matchs » de « Mon profil » pour s'y opposer.",
    ],
  },
  {
    // ACCOUNT-DELETION (#571, décision D6 de l'utilisateur du 2026-11-09) :
    // l'empreinte d'un avatar est gardée quand la modération le SUPPRIME (plus
    // à l'effacement d'un compte, plus pour un avatar seulement masqué), et la
    // modération atteint l'avatar mis de côté d'un compte en attente de
    // suppression. Complétée par D22 (issue de la contestation gardée), D30
    // (avatar jamais supprimé par la modération : jamais bloqué) et D31
    // (empreinte liée au compte tant qu'il existe, seule à l'effacement).
    // Pour tous les comptes. Datée du jour de la mise en ligne (D32, choix
    // de l'utilisateur), comme `TERMS_UPDATED_AT`.
    id: "2026-11-empreinte-avatar-supprime",
    publishedAt: "2026-11-11",
    title: "Avatar supprimé par la modération : son empreinte est gardée dès la suppression",
    links: [
      { href: "/rgpd#signalements", label: "Lire la section « Signalements »" },
      { href: "/rgpd#suppression-du-compte", label: "Lire le paragraphe « Suppression du compte »" },
    ],
    summary:
      "L'empreinte d'un avatar que la modération supprime est désormais gardée dès cette suppression, et non plus à l'effacement du compte, pour en refuser la remise en ligne. Un avatar seulement masqué n'en laisse plus aucune tant qu'il n'est pas supprimé.",
    details: [
      "Ce que le site garde : l'empreinte (SHA-256) de l'image, sans limite de durée, dans une liste d'images bloquées qui ne désigne aucun compte et ne date un blocage qu'au jour près, quand la modération supprime un avatar — sans délai, sur signalement ou depuis la fiche du joueur, par le staff après un masquage (contestation rejetée, ou avant l'échéance), ou d'office au terme d'un masquage sans contestation —, que le compte soit actif ou en attente de suppression. Elle sert seulement à refuser la remise en ligne de la même image, comme avatar ou comme logo d'équipe  ; supprimé sans délai, son fichier n'est effacé que si rien d'autre sur le site ne le désigne.",
      "Tant que le compte existe (anonymisé compris), l'empreinte est aussi gardée sur la décision de suppression prise sur un signalement ou après un masquage, avec l'issue de sa contestation, que la modération y note : maintenue, le blocage reste ; acceptée, il est levé, sauf si une autre suppression de la même image le justifie encore. À l'effacement du compte, ces décisions sont effacées et le blocage devient définitif : seule l'empreinte reste, sans lien avec aucun compte. Une suppression d'office faite alors que sa contestation attendait encore son issue ne bloque l'image qu'une fois maintenue, ou à l'effacement du compte s'il vient avant, alors définitivement.",
      "À l'effacement d'un compte, seule est prise ou gardée l'empreinte d'un avatar que la modération avait déjà supprimé ; l'avatar seulement masqué part avec le compte, sans laisser d'empreinte, comme un avatar que la modération n'a jamais supprimé — à la demande de suppression, à l'anonymisation ou à l'effacement. Un logo d'équipe supprimé ne laisse pas d'empreinte non plus.",
      "Pendant les 30 jours d'une suppression demandée, la modération peut masquer, rétablir ou supprimer l'avatar mis de côté pour la réactivation, comme celui d'un compte actif ; masqué ou supprimé, il n'est pas rendu à la réactivation.",
      "Les empreintes posées à l'effacement d'un compte avant le 11 novembre 2026 — alors aussi celles d'un avatar seulement masqué — restent bloquées, datées du jour de leur pose, qui peut être celui de l'effacement : toute empreinte posée avant cette date est ramenée au jour près.",
    ],
  },
  {
    // ACCOUNT-DELETION (#571, décisions de l'utilisateur D12 du 2026-11-10 et
    // D10 du 2026-11-09) : conditions d'utilisation, version 10. Pour tous les
    // comptes. Même date que `TERMS_UPDATED_AT` — tout avancer ensemble si la
    // mise en ligne glisse.
    id: "2026-11-conditions-v10-avatar-et-succession",
    publishedAt: "2026-11-11",
    title: "Conditions d'utilisation : version 10 (avatar supprimé, reprise d'équipe, annonce #live, salons vocaux)",
    links: [
      { href: "/conditions-utilisation#compte", label: "Lire la section « Compte »" },
      { href: "/conditions-utilisation#signalement", label: "Lire la section « Signalement et modération »" },
      { href: "/conditions-utilisation#retransmission", label: "Lire la section « Retransmission des matchs »" },
      { href: "/conditions-utilisation#contacts-de-match", label: "Lire la section « Contacts de match »" },
    ],
    summary:
      "Les conditions d'utilisation passent en version 10 : elles disent désormais que seul un avatar supprimé par la modération reste bloqué, et comment une contestation acceptée lève ce blocage, qu'un joueur suspendu ne reprend une équipe qu'après tous les autres, quand l'annonce #live précède un match, et ce que le bot lit des salons vocaux d'équipe et qui peut les vider. Elle est à accepter : une fenêtre te la présente tant que tu ne l'as pas acceptée.",
    asksTermsAcceptance: true,
    details: [
      "Signalement et modération : quand la modération supprime un avatar, l'empreinte de l'image est gardée pour en refuser la remise en ligne, comme avatar ou comme logo d'équipe, y compris après la suppression du compte ; un avatar seulement masqué n'est pas bloqué. Supprimé d'office au terme d'un masquage alors que sa contestation attend encore son issue, il n'est bloqué qu'une fois la suppression maintenue, ou à l'effacement du compte s'il vient avant. L'issue d'une contestation est gardée avec la décision : maintenue, le blocage reste ; acceptée après une suppression décidée sur un signalement ou après un masquage, il est levé, sauf si une autre suppression de la même image le justifie encore ou si le compte a été effacé entre-temps.",
      "Compte : pendant les 30 jours d'une suppression demandée, la modération peut masquer, rétablir ou supprimer l'avatar mis de côté, qui n'est rendu à la réactivation que s'il n'est alors ni masqué ni supprimé ; un joueur suspendu ne reprend une équipe qu'après tous les autres ; au terme du délai, seul un avatar que la modération a supprimé ne peut plus être reposé — un avatar seulement masqué, ou que la modération n'a jamais supprimé, part sans que son empreinte soit gardée.",
      "Retransmission des matchs : le message #live de la soirée ne liste un match avant son début que si sa diffusion doit s'ouvrir à son heure de début dans la soirée ; les autres n'y paraissent qu'à leur passage à l'antenne.",
      "Contacts de match : le passage des salons vocaux d'équipe dit désormais ce que le bot lit de l'état vocal du serveur, sans l'enregistrer, et qui peut vider un salon — l'arbitrage, ou l'équipe pour son propre salon (détail dans les annonces « Salons vocaux d'équipe » du même jour).",
      `Conditions d'utilisation : la version 10, en vigueur depuis le 11 novembre 2026, le dit dans ses sections « Compte », « Signalement et modération », « Retransmission des matchs » et « Contacts de match ». Une fenêtre te la présente tant que tu ne l'as pas acceptée : l'accepter permet de continuer à utiliser le site.`,
    ],
  },
  {
    // MATCH-VOICE (#572, décisions de l'utilisateur D13 à D15 du 2026-11-09) :
    // vidage d'un salon par l'arbitrage (D13), salons d'un match reporté rendus
    // (D14), ligne du site jamais close tant que le salon peut exister. Aucune
    // donnée d'utilisateur gardée (D15). Pour tous les comptes ; même mise en
    // ligne que les entrées du 11 novembre 2026.
    id: "2026-11-salons-vocaux-vidage-et-report",
    publishedAt: "2026-11-11",
    title: "Salons vocaux d'équipe : vidage par l'arbitrage, match reporté",
    links: [{ href: "/rgpd#salons-vocaux", label: "Lire le paragraphe « Salons vocaux d'équipe »" }],
    summary:
      "L'arbitrage peut désormais vider le salon vocal d'une équipe, ouvert à qui voit la catégorie des matchs ; un match reporté rend ses salons, rouverts avant sa nouvelle heure. Le site ne garde ni qui se trouve dans un salon, ni combien, et le bot ne l'enregistre pas.",
    details: [
      "Vidage : un arbitre ou un administrateur qui ne joue pas le match peut vider le salon ouvert d'une équipe ; le bot en déconnecte tous les occupants, qu'il lit dans l'état vocal qu'il tient déjà en mémoire, sans rien en garder, en journaliser ni en dire au site, et le salon reste ouvert. Le journal d'activité du staff sur Discord le note sans nommer son auteur ; les journaux du serveur nomment cet auteur (pseudo et numéro de compte), avec le match et l'issue, sauf s'il est l'arbitre désigné du match, jamais nommé. Le journal d'audit de Discord garde les déconnexions (leur nombre et le motif du vidage, tels que Discord les y inscrit).",
      `Match reporté : un match dont l'horaire repasse à plus de ${VOICE_CHANNEL_LEAD_MINUTES} minutes rend ses salons au bot, qui les supprime une fois vides ; de nouveaux salons s'ouvrent ${VOICE_CHANNEL_LEAD_MINUTES} minutes avant sa nouvelle heure.`,
      `Ligne du site : elle n'est plus close ${VOICE_BOT_UNRELEASED_MAX_HOURS} heures après la création du salon si le bot ne l'a pas repris ; sans réponse du bot qui le reprend ou dit ne plus le suivre, la ligne reste : un rendu refusé est redemandé une fois par heure passé ce délai, un bot indisponible au fil de l'activité du site, au plus environ une fois par minute ; la ligne est effacée ${VOICE_ROW_RETENTION_DAYS} jours après cette réponse. Elle ne tient toujours que des numéros de match et d'équipe, l'identifiant du salon et des heures (dont celle d'une panne, et si elle touchait tout le bot) : aucune donnée d'utilisateur.`,
      "Ce qui ne change pas : aucune donnée de joueur n'est collectée ; c'est toujours au titre de l'intérêt légitime (bon déroulement des tournois).",
    ],
  },
  {
    // VOICE-CLEAR-TEAM (décision de l'utilisateur D36 du 2026-11-10) : le vidage
    // d'un salon vocal s'ouvre aussi au propriétaire, à un manager et au capitaine
    // de l'équipe, pour son propre salon. Rien de plus n'est gardé (D15). Pour
    // tous les comptes.
    id: "2026-11-salons-vocaux-vidage-par-l-equipe",
    publishedAt: "2026-11-11",
    title: "Salons vocaux d'équipe : vidage par l'équipe",
    links: [{ href: "/rgpd#salons-vocaux", label: "Lire le paragraphe « Salons vocaux d'équipe »" }],
    summary:
      "Le propriétaire, un manager ou le capitaine d'une équipe peut désormais vider le salon vocal de son équipe, comme l'arbitrage. Rien de plus n'est gardé.",
    details: [
      "Vidage par l'équipe : le propriétaire, un manager ou le capitaine d'une équipe peut vider le salon ouvert de sa propre équipe, jamais celui de l'adversaire ; le bot en déconnecte tous les occupants, comme pour un vidage par l'arbitrage, et le salon reste ouvert. Le site lit seulement son équipe et ses rôles pour le vérifier, sans rien en garder : ce vidage n'est noté ni dans les journaux du serveur ni dans le journal d'activité du staff sur Discord. Le journal d'audit de Discord garde les déconnexions, comme pour tout vidage.",
      "Ce qui ne change pas : aucune donnée de joueur n'est collectée ; le vidage par l'arbitrage reste tel quel ; c'est toujours au titre de l'intérêt légitime (bon déroulement des tournois).",
    ],
  },
  {
    // REF-CASTER-CONTACTS (décision de l'utilisateur D45 du 2026-11-11) :
    // l'arbitre désigné qui caste aussi le match lit ses co-casters en arbitre,
    // dès que les deux adversaires sont connus (`casterContactsRole`) ; les
    // textes du tag Discord d'un caster réservaient à tort l'arbitre désigné au
    // temps du match. Seuls les casters sont concernés : public `LIVE_STAFF`.
    audience: "LIVE_STAFF",
    id: "2026-11-contacts-du-caster-arbitre-designe",
    publishedAt: "2026-11-12",
    title: "Contacts du caster : lus par l'arbitre désigné avant le match, même s'il caste aussi",
    summary:
      "Si tu castes un match, son arbitre désigné voit tes contacts dès que ses deux adversaires sont connus, désormais même quand il caste lui-même le match (il ne les voyait alors que le temps du match). Ses deux équipes et ses autres casters ne les voient toujours que le temps du match.",
    details: [
      "Ce qui change : l'arbitre désigné d'un match qui le caste aussi lisait jusqu'ici les contacts de ses co-casters le temps du match seulement, comme un caster ; il les lit maintenant en arbitre, dans la fenêtre « Contacts » du match et sur sa page, dès que ses deux adversaires sont connus et jusqu'à sa fin. Ce sont les mêmes informations qu'avant : ton tag Discord certifié et, dans un tournoi Overwatch seulement, ton BattleTag, même masqué.",
      "Textes corrigés : la politique de confidentialité et les avis sur le tag Discord (profil, connexion) disaient que l'arbitre désigné d'un match ne lisait le tag Discord certifié de ses casters que le temps du match ; il le lit, comme les arbitres qui ne castent pas le match, dès que les deux adversaires sont connus. Ces textes le disent maintenant, et précisent qu'un autre arbitre qui joue ou caste ce match ne lit tes contacts que le temps du match.",
      "Ce qui ne change pas : les deux équipes et les autres casters du match ne lisent tes contacts que le temps du match ; la fenêtre de lancement ne montre les contacts qu'au départ du match ; rien ne change pour les joueurs. Cette lecture repose, comme avant, sur l'exécution du service — l'organisation du tournoi (conditions d'utilisation, section « Contacts de match », sans nouvelle version à accepter).",
    ],
    links: [
      { href: "/conditions-utilisation#contacts-de-match", label: "Lire la section « Contacts de match »" },
      DATA_COLLECTED_SECTION_LINK,
    ],
  },
  {
    // LEGAL-LOT-1 (décisions de l'utilisateur D1, D2 et D5 du 2026-11-09) :
    // rectificatif. Aucun prestataire d'hébergement (D1 : le registre parlait
    // d'un contrat de sous-traitance en attente de signature), courriel de
    // l'association en cours de passage à Google Workspace (D2), nouveau sujet
    // push actif d'office sur un appareil déjà abonné (D5), et précisions de
    // textes alignés sur le code. Pour tous les comptes.
    id: "2026-11-rectificatifs-hebergement-courriel-push",
    publishedAt: "2026-11-13",
    title: "Hébergement, courriel de l'association et notifications push : précisions",
    summary:
      "Le site et le bot n'ont pas d'hébergeur prestataire : le responsable technique de l'association les fait tourner sur sa propre machine, sans contrat de sous-traitance. Le courriel de l'association est en cours de passage à Google Workspace. Un nouveau sujet de notification push est actif d'office sur un appareil déjà abonné.",
    details: [
      "Hébergement : le registre disait qu'un contrat de sous-traitance avec l'hébergeur du site était rédigé et attendait sa signature. Il n'y a pas de prestataire d'hébergement : le responsable technique de l'association fait tourner le site et le bot sur sa propre machine, pour le compte de l'association ; il n'est pas sous-traitant, et aucun contrat de sous-traitance n'est requis. Hetzner, qui stocke dans l'Union européenne les sauvegardes chiffrées, agit comme sous-traitant, dans le cadre du contrat de traitement des données de Hetzner que le responsable technique de l'association a accepté — et non comme « sous-traitant ultérieur, par l'hébergeur », l'hébergeur n'étant pas sous-traitant. Rien ne change dans ce qui est collecté ni dans qui le lit.",
      "Courriel de l'association : sa messagerie Gmail est en cours de passage à Google Workspace. Google reste le destinataire de ce que tu y écris ; la politique de confidentialité et le registre en diront le cadre une fois le passage fait.",
      "Notifications push : un sujet ajouté après l'activation des notifications sur un appareil — ainsi « Invitations et propriété d'équipe » — y est actif d'office, comme les autres ; tu peux le couper dans « Mon profil », sujet par sujet, ou couper les notifications de l'appareil. La notification d'une invitation, d'une reprise ou d'une propriété d'équipe suit les mêmes plafonds que le message privé Discord et ne nomme que l'équipe.",
      "Autres précisions, sans changement du traitement : l'annonce de la soirée dans le salon #live ne liste à l'avance que les matchs dont la diffusion doit s'ouvrir à leur heure de début ; le salon vocal d'une équipe est aussi rendu au bot quand le match ou le tournoi est supprimé, et un salon jamais rendu et occupé n'est supprimé qu'une fois vide ; la page du match dit d'un salon s'il est ouvert, bientôt ouvert ou indisponible ; le journal du staff sur Discord note aussi les cartes de manche et les règles de ban modifiées, sans nommer personne.",
    ],
    links: [
      { href: "/rgpd#destinataires", label: "Lire la section « Destinataires et transferts »" },
      { href: "/rgpd#notifications", label: "Lire la section « Notifications push »" },
    ],
  },
  {
    // TERMS-V11 (décisions de l'utilisateur D50 et D51 du 2026-11-11, avec D44
    // et D47) : conditions d'utilisation, version 11. Être diffusé et
    // enregistré sous son pseudo passe de l'intérêt légitime (opposition par
    // « nom neutre ») à l'exécution du service. Pour tous les comptes. Même
    // date que `TERMS_UPDATED_AT` — tout avancer ensemble si la mise en ligne
    // glisse.
    id: "2026-11-conditions-v11-diffusion-sous-le-pseudo",
    publishedAt: "2026-11-13",
    title: "Conditions d'utilisation : version 11 (diffusion des matchs sous ton pseudo, précisions)",
    links: [
      { href: "/conditions-utilisation#retransmission", label: "Lire la section « Retransmission des matchs »" },
      { href: "/conditions-utilisation#compte", label: "Lire la section « Compte »" },
      { href: "/conditions-utilisation#contacts-de-match", label: "Lire la section « Contacts de match »" },
      { href: "/rgpd#retransmission", label: "Lire le paragraphe « Retransmission des matchs » de la politique" },
    ],
    summary:
      "Les conditions d'utilisation passent en version 11 : être diffusé et enregistré sous ton pseudo pendant un match de tournoi fait désormais partie du tournoi (exécution du service), et il n'est plus possible de s'y opposer pour apparaître sous un nom neutre ; ce qui touche les casters, les liens de diffusion publiés et l'alerte AutoMod d'une annonce #live passe à la même base, cette alerte n'étant plus supprimée sur demande. Elles précisent aussi la reprise d'une équipe à la suppression d'un compte, le BattleTag tapé à la main, l'arbitre désigné et les salons vocaux d'équipe. Elle est à accepter : une fenêtre te la présente tant que tu ne l'as pas acceptée.",
    asksTermsAcceptance: true,
    details: [
      "Retransmission des matchs — ce qui change : jusqu'ici, la diffusion en direct et l'enregistrement d'un match (ton pseudo, le nom de ton équipe, tes résultats et performances en jeu — jamais de webcam ni de chat vocal) reposaient sur l'intérêt légitime de l'association, et tu pouvais t'y opposer pour apparaître sous un nom neutre. Ils font désormais partie du tournoi auquel tu participes, au titre de l'exécution du service, comme l'annonce #live d'un tournoi individuel : ne pas y paraître revient à ne pas participer au tournoi. Les mentions affichées à l'inscription à un tournoi, la politique de confidentialité et le registre (T16) le disent.",
      "Casters, liens et alerte AutoMod : la voix, le pseudo et le lien de chaîne d'un caster, son réglage du passage à l'antenne, les liens de diffusion et de rediffusion publiés sur le site, et la copie d'une annonce #live bloquée ou signalée par AutoMod dans le salon d'alertes des modérateurs reposaient sur l'intérêt légitime, avec un droit d'opposition ; ils relèvent désormais eux aussi de l'exécution du service, que la section « Retransmission des matchs » prévoit. L'alerte n'est plus supprimée sur demande : quand le compte du joueur est supprimé, les modérateurs suppriment à la main les alertes qu'ils parviennent à identifier, sans garantie de toutes les retrouver. Dès la demande de suppression, le site en avertit le staff dans son journal d'activité sur Discord, sans nommer le joueur : seuls y figurent le tournoi, le jour et une heure de chaque soirée #live d'un tournoi individuel où il a pu paraître, pour retrouver ces alertes.",
      `Retransmission des matchs — ce qui ne change pas : ce qui apparaît à l'écran ; le site ne transmet toujours rien aux plateformes de diffusion ; une annonce #live est toujours supprimée sur demande (bouton « ${REPORT_FORM_NAME} », catégorie RGPD). La version 11 s'applique dès sa mise en ligne, sans régime transitoire.`,
      `Compte : à la suppression d'un compte, la propriété d'une équipe passe à un copropriétaire, sinon à un gérant, sinon à un capitaine, sinon à un autre membre de l'équipe (pas seulement un joueur : un coach, par exemple), un membre dont la suppression du compte est elle-même demandée n'étant pas compté ; l'équipe devient fantôme ou est dissoute quand il ne reste aucun autre membre. C'est ce que le site faisait déjà : seul le texte est corrigé. La suppression d'un compte se « demande » depuis le profil : elle ne devient définitive qu'au bout de ${ACCOUNT_REACTIVATION_DAYS} jours.`,
      "Contenus et contacts de match : un BattleTag enregistré avant que le site n'en note l'origine, fin octobre 2026, sur un compte auquel Battle.net est rattaché, est tenu pour reçu de Battle.net jusqu'à la prochaine connexion Battle.net, même s'il avait été tapé. Le tag Discord certifié de l'arbitre désigné n'est lu que par les autres parties du match (ses deux équipes, ses casters), jamais par les arbitres sans rôle sur ce match (sauf si l'arbitre désigné caste aussi ce match, son tag suivant alors la règle des casters) : les conditions le disent maintenant dans une phrase à part, sans changement du traitement.",
      `Salons vocaux d'équipe : seuls les matchs programmés (ceux qui ont un horaire) ont des salons ; le bot les supprime une fois que le site les lui a rendus et qu'ils sont vides, au plus tard environ ${VOICE_BOT_RELEASED_MAX_HOURS} heures après ce rendu même occupés, un salon jamais rendu étant supprimé dès qu'il est vide passé ${VOICE_BOT_UNRELEASED_MAX_HOURS} heures après sa création ou sa reprise, et restant tant qu'il est occupé, et une erreur de Discord pouvant retarder une suppression sans limite ; la page du match dit si chaque salon est ouvert, bientôt ouvert ou indisponible. Rien ne change dans le traitement : les conditions le disent maintenant comme la politique de confidentialité. Contrairement à ce que disait l'entrée « Salons vocaux d'équipe : plus de comptage, plus d'attente », le site garde, pour chaque salon, son identifiant, les numéros du match et de l'équipe, ses horaires (création, rendu, panne du bot ou rendu refusé) et si une panne touchait tout le bot, comme le disent les conditions, la politique et le registre.`,
      "Bot Discord : sa politique de confidentialité dit désormais, comme notre politique, que le caster concerné peut, comme l'équipe ou le joueur, demander la suppression d'une annonce #live.",
      "Conditions d'utilisation : la version 11, en vigueur depuis le 13 novembre 2026, le dit dans ses sections « Retransmission des matchs », « Compte », « Contenus publiés par les utilisateurs » et « Contacts de match ». Une fenêtre te la présente tant que tu ne l'as pas acceptée : l'accepter permet de continuer à utiliser le site.",
    ],
  },
  {
    // VOICE-NOTIFS-LOT (#595), revue juridique. La reprise d'équipe ne dit plus
    // « un admin » (décision D4) ; plafonds des avis de reprise et de propriété ;
    // et, rectificatif, la fiche de membre que le bot tient en mémoire (T08) et
    // ses messages au journal privé du staff sur les salons vocaux (T18), que ni
    // la politique du bot ni la nôtre ne disaient. Pour tous les comptes ; même
    // date que la mise en ligne des entrées qui précèdent.
    id: "2026-11-reprise-d-equipe-et-fiche-de-membre-du-bot",
    publishedAt: "2026-11-13",
    title: "Reprise et propriété d'équipe, bot Discord : précisions",
    summary:
      "Le message privé et la notification d'une reprise d'équipe fantôme ne disent plus « un admin » : ils ne nomment que l'équipe. Les avis de reprise et de propriété d'équipe ont désormais des plafonds. Le bot Discord tient en mémoire la fiche des membres de ses serveurs : sa politique et le registre le disent maintenant.",
    details: [
      `Reprise d'une équipe fantôme : le message privé Discord et la notification push ne disent plus « un admin » ; comme pour une invitation, ils ne nomment que l'équipe, jamais personne. Ils ont maintenant des plafonds : en ${TEAM_INVITE_NOTICE_COOLDOWN_HOURS} heures, une même personne du staff ne fait prévenir que ${TEAM_INVITE_NOTICES_DAILY_CAP} joueurs au plus, et un joueur n'est prévenu que de ${TEAM_INVITE_NOTICES_PER_PLAYER_CAP} reprises au plus ; au-delà, la proposition reste visible dans « Mon profil ».`,
      `Propriété d'équipe transférée : contrairement à ce que disait l'entrée « Invitations d'équipe annoncées en push et sur Discord », elle ne prévient plus à chaque transfert, mais une fois par équipe et par joueur toutes les ${TEAM_INVITE_NOTICE_COOLDOWN_HOURS} heures (un redémarrage du site, ou plus de mille transferts dans ce délai, peut en laisser partir une de plus). Le sujet de notification s'appelle désormais « Invitations et propriété d'équipe » ; le couper ne coupe que la notification, pas le message privé Discord.`,
      "Bot Discord : pour lire les membres de ses serveurs (adhésions, rôle d'arbitrage, commandes, remise des messages privés du site, recherche du compte Discord à qui envoyer un code), le bot tient en mémoire la fiche de membre que Discord lui transmet (pseudo, surnom, avatar, rôles, dates d'arrivée et de boost, exclusion temporaire), à jour de Discord, jamais enregistrée, perdue à son arrêt. C'était déjà le cas : sa politique de confidentialité et le registre (T08) le disent maintenant.",
      "Salons vocaux d'équipe : le bot écrit au salon de journal privé du staff des messages techniques sur les salons (identifiant d'un salon et erreur de Discord quand sa suppression ou son suivi échoue, bilan ou échec d'un balayage, alerte de permission manquante), sans donnée de joueur, gardés un an. C'était déjà le cas : la politique et le registre (T18) le disent maintenant.",
    ],
    links: [
      { href: "/rgpd#salons-vocaux", label: "Lire le paragraphe « Salons vocaux d'équipe »" },
      { href: "/rgpd/registre#t08", label: "Lire le traitement T08 du registre" },
    ],
  },
  {
    // TEAMS-LOT (ERREUR.txt, entrées sur les avis d'équipe) : délai compté sur
    // les avis partis, ancienne équipe exemptée du plafond par joueur (lecture
    // de l'historique d'appartenance), plafond horaire du site, et la
    // politique décrit enfin ces messages et leur base (T03). Pour tous les
    // comptes ; même date que la mise en ligne des entrées qui précèdent.
    id: "2026-11-avis-d-equipe-plafonds-et-base",
    publishedAt: "2026-11-13",
    title: "Messages d'équipe sur Discord : plafonds et base légale",
    summary:
      "Les messages privés Discord d'équipe (invitation, reprise, propriété, demande d'adhésion) sont maintenant décrits dans la politique, avec leur base : l'intérêt légitime de l'association à la constitution des équipes. Leurs plafonds changent un peu : seul un message réellement parti compte pour le délai, l'équipe dont tu as été membre n'entre plus dans le plafond par joueur, et le site entier a un plafond par heure.",
    details: [
      `Délai : une même équipe ne t'écrit toujours qu'une fois par sorte de message toutes les ${TEAM_INVITE_NOTICE_COOLDOWN_HOURS} heures, mais seul un message réellement parti compte désormais — une invitation restée muette (compte suspendu, plafond atteint) ne retient plus la suivante. Ce délai est compté en mémoire : un redémarrage du site, ou plus de mille messages dans ce délai, peut en laisser partir un de plus.`,
      `Ancienne équipe : tu ne reçois toujours l'invitation que de ${TEAM_INVITE_NOTICES_PER_PLAYER_CAP} équipes au plus en ${TEAM_INVITE_NOTICE_COOLDOWN_HOURS} heures, mais une équipe dont tu as été membre n'entre plus dans ce compte. Pour le savoir, le site relit, à chaque invitation ou reprise, si tu as fait partie de l'équipe qui t'invite (l'historique des équipes qu'il garde déjà).`,
      `Plafond du site : au-delà de ${TEAM_NOTICE_DMS_HOURLY_CAP} invitations, reprises ou propriétés annoncées par message privé en une heure, tous comptes confondus, l'avis ne part qu'en notification push ; l'invitation reste dans « Mon profil ».`,
      "Base légale : ces messages reposent sur l'intérêt légitime de l'association à la constitution des équipes (registre, T03). C'était déjà le cas : la politique le dit maintenant, près des messages privés de match. Pour t'y opposer, décoche « Messages privés Discord de mes matchs et de mes équipes » dans « Mon profil ».",
    ],
    links: [
      { href: "/rgpd#messages-d-equipe", label: "Lire le paragraphe « Messages privés Discord d'équipe »" },
      { href: "/rgpd/registre#t03", label: "Lire le traitement T03 du registre" },
      { href: "/profil#notifications", label: "Ouvrir le réglage dans « Mon profil »" },
    ],
  },
  {
    // TEAM-DM-OPTOUT (décision de l'utilisateur D68) : la case des messages
    // privés de match coupe aussi les messages privés d'équipe — l'opposition
    // (art. 21) devient un réglage. Pour tous les comptes ; datée du lendemain
    // de la nuit de déploiement.
    id: "2026-11-messages-d-equipe-reglage-du-profil",
    publishedAt: "2026-11-13",
    title: "Messages privés d'équipe : une case pour les couper",
    summary:
      "La case « Messages privés Discord de mes matchs » de « Mon profil » devient « Messages privés Discord de mes matchs et de mes équipes » : décochée, elle coupe aussi les messages privés Discord d'équipe (invitation, reprise d'équipe fantôme proposée, propriété transférée, demande d'adhésion à une équipe que tu gères).",
    details: [
      "Ce qui change : avant chaque message privé d'équipe, le site relit ce choix ; case décochée, seule la notification push part, avec ses propres réglages. Si tu avais déjà décoché la case, tes messages privés d'équipe s'arrêtent aussi. Chaque message privé d'équipe se termine désormais par le lien de ce réglage.",
      "Ce qui ne change pas : rien de nouveau n'est collecté ; c'est le même choix, gardé le temps du compte (obligation légale : c'est ce qui permet de continuer d'honorer ton opposition) et repris dans l'export de tes données. Ces messages reposent toujours sur l'intérêt légitime de l'association à la constitution des équipes (registre, T03).",
    ],
    links: [
      { href: "/profil#notifications", label: "Ouvrir le réglage dans « Mon profil »" },
      { href: "/rgpd#messages-d-equipe", label: "Lire le paragraphe « Messages privés Discord d'équipe »" },
    ],
  },
  {
    // BOT-LOT (ERREUR.txt), rectificatif : l'avis d'exclusion que le bot envoie
    // en message privé à l'exclu, et ce qu'il en garde, que ni la politique du
    // bot ni le registre (T08) ne disaient. Rien de nouveau n'est collecté. Pour
    // tous les comptes ; datée du lendemain de la nuit de déploiement.
    id: "2026-11-bot-avis-d-exclusion",
    publishedAt: "2026-11-13",
    title: "Bot Discord : l'avis envoyé à un membre exclu",
    summary:
      "Quand un membre exclu du réseau publie une annonce dans un salon relayé, le bot lui recopie le motif de son exclusion en message privé. C'était déjà le cas : la politique du bot et le registre le disent maintenant, avec ce que le bot en garde ; la levée de l'exclusion réessaie aussi, désormais, d'effacer sur-le-champ dix au plus des avis remplacés restés en file.",
    details: [
      "Ce que fait le bot : au plus une fois par jour, il recopie à l'exclu le motif de son exclusion en message privé ; un nouvel avis remplace le précédent, que le bot supprime s'il le peut. Il garde l'identifiant de ce message et l'heure du dernier essai d'envoi.",
      "À la levée de l'exclusion, l'avis est supprimé avec le reste. Si Discord est momentanément injoignable, l'identifiant de l'exclu, celui du message et l'heure de sa mise en file sont gardés pour réessayer lors du ménage du bot (chaque nuit, et à son redémarrage ou après une restauration ; un nombre limité d'avis à chaque passage), 30 jours au plus, même après la levée ; nouveau : à la levée, dix au plus de ces avis remplacés restés en file sont aussi réessayés sur-le-champ, les autres au ménage suivant. Si la levée échoue (base du bot indisponible), l'avis en cours peut être supprimé lors d'un ménage alors que l'exclusion court toujours. Un avis que Discord refuse de supprimer pour de bon (conversation ou accès fermé), ou toujours là au bout de ces 30 jours, n'est plus réessayé : le bot oublie son identifiant et l'avis reste dans la conversation privée de l'exclu avec le bot, comme un avis envoyé avant que le bot ne garde son identifiant. Si la base du bot est indisponible juste après un envoi, ou que la réponse de Discord se perd, un avis peut aussi rester sans que le bot en garde l'identifiant ; de même, après une restauration de la base du bot depuis une sauvegarde, pour un avis envoyé depuis cette sauvegarde.",
    ],
    links: [
      { href: "/privacy-policy-bot", label: "Lire la politique de confidentialité du bot" },
      { href: "/rgpd/registre#t08", label: "Lire le traitement T08 du registre" },
    ],
  },
  {
    // EF-63 (ERREUR.txt, revue EF-19 #501), rectificatif de l'entrée publiée
    // `2026-10-proposition-certification-discord-marque-de-session` : une réponse
    // refusée (autre compte connecté depuis, compte introuvable, échec du site)
    // ne lève pas la marque, et la fenêtre peut revenir **tant que la session
    // dure** — pas seulement « au chargement suivant », et sans liste fermée de
    // refus ; seule la certification refusée parce que le tag ne peut plus être
    // certifié la lève, par le « Plus tard » que la fenêtre envoie d'elle-même
    // (`closeForSession`, `DiscordCertifyPrompt`) — s'il parvient au site et n'y est
    // pas refusé (toute réponse d'erreur de la route certify-prompt : autre compte,
    // session absente, action invalide, panne — liste non fermée), et la
    // marque n'est posée qu'à une connexion par Discord ou Blizzard
    // (`createSession`) ; elle est propre à chaque session (un refus « autre compte »
    // dans un navigateur laisse celle des autres appareils). /rgpd (rgpd-policy) le
    // dit depuis ce lot. Deux autres précisions (revue juridique EF-63), déjà vraies
    // avant ce lot : un caster qui est aussi arbitre du site lit les contacts des
    // équipes de son match dès que les deux adversaires sont connus (fenêtre
    // « Contacts » de la carte et « Infos de connexion » de la page du match) ; le
    // relevé du « Prêt » de l'arbitre désigné s'affiche aussi à ses parties, aux
    // arbitres et aux administrateurs du site sur la page du match, et l'état public du lancement peut le laisser deviner. Rien ne change dans le
    // code. Pour tous les comptes ; datée du lendemain de la nuit de déploiement
    // (comme `REGISTER_UPDATED_AT`) — avancer ensemble si la mise en ligne glisse.
    id: "2026-11-marque-de-session-rectificatif",
    publishedAt: "2026-11-15",
    title: "Proposition de certification du tag Discord : quand la fenêtre revient (et deux autres précisions)",
    links: [DATA_COLLECTED_SECTION_LINK],
    summary:
      "Précision sur l'information du 29 octobre 2026 : quand le site ne reçoit pas ta réponse à la fenêtre de certification du tag Discord, ou la refuse, la marque de ta session reste, et la fenêtre peut revenir tant que cette session dure — pas seulement au chargement suivant. Seule exception : la certification refusée parce que ton tag ne peut plus être certifié, où la fenêtre répond d'elle-même « Plus tard », qui ne lève la marque que si le site le reçoit sans le refuser. Deux précisions aussi sur les contacts de match et le « Prêt » de l'arbitre.",
    details: [
      "L'information du 29 octobre ne nommait que deux refus (un autre compte connecté depuis dans ce navigateur, ou ton compte introuvable) et disait que la fenêtre pouvait revenir au chargement suivant. En fait, toute réponse qui ne parvient pas au site, ou qu'il refuse (une panne du site comprise), laisse la marque sur ta session — sauf, comme elle le disait, la certification refusée parce que ton tag Discord ne peut plus être certifié depuis cette fenêtre : la fenêtre répond alors d'elle-même « Plus tard », qui la lève à son tour s'il parvient au site sans y être refusé. La fenêtre peut alors revenir tant que cette session dure ; quand le refus vient d'un autre compte connecté depuis dans ce navigateur, elle n'y revient sur ton compte qu'à une nouvelle connexion par Discord ou Blizzard — chacune de tes sessions a sa propre marque, que gardent tes autres appareils.",
      "Contacts de match : un caster qui est aussi arbitre du site lit les contacts des équipes de son match (tag Discord certifié et, dans un tournoi Overwatch, BattleTag, même masqué) dans la fenêtre « Contacts » de la carte du match et dans les « Infos de connexion » de la page du match, dès que ses deux adversaires sont connus, comme les autres arbitres — et pas seulement le temps du match, comme les autres casters.",
      "« Prêt » de l'arbitre désigné : son relevé s'affiche aussi à ses parties, aux arbitres et aux administrateurs du site sur la page du match, et pas seulement dans les fenêtres « Contacts » et de lancement ; l'état du lancement, public, peut en outre laisser deviner s'il est prêt.",
      "Rien d'autre ne change : la marque ne contient rien d'autre, part avec la session et ne figure pas dans l'export de tes données ; « Ne plus voir » reste gardé sur ton compte, avec sa date.",
    ],
  },
  {
    // EF-65 (ERREUR.txt, revue juridique #539, décision D88) : l'entrée publiée
    // `2026-11-suppression-inscription-solo-et-fiche` renvoyait à la note des
    // données de connexion (`#donnees-connexion`), pas aux passages qu'elle
    // annonçait. Publiée, elle ne se corrige pas : cette entrée pointe sur les
    // ancres posées par ce lot. Rien ne change dans le traitement.
    id: "2026-11-suppression-du-compte-bons-passages",
    publishedAt: "2026-11-18",
    title: "Suppression du compte : les bons passages de la page RGPD",
    links: [
      { href: "/rgpd#effacement-complet", label: "Lire quand un compte est effacé entièrement" },
      { href: "/rgpd#suppression-et-palmares", label: "Lire ce que devient la fiche du joueur" },
    ],
    summary:
      "L'information du 4 novembre 2026 sur la suppression du compte (inscriptions individuelles à venir et fiche du joueur) renvoyait à la note sur les données de connexion de la page RGPD, et non aux passages qu'elle annonçait. Les voici.",
    details: [
      "Le premier lien mène à la note qui dit quand un compte est effacé entièrement ; le second, au passage « Historique de tournois & palmarès », qui dit ce que devient la fiche d'un compte supprimé et ses liens.",
      "Rien ne change : ni ce qui est collecté, ni ce que la suppression emporte ; seul le renvoi est corrigé.",
    ],
  },
  {
    // EF-65 (ERREUR.txt, revue juridique #571, décision D87) : une ligne de
    // `bg_logo_quarantines` close (image rétablie ou supprimée) n'avait aucune
    // purge ; elle part désormais avec son signalement (`purgeClosedQuarantines`,
    // à la suite de `purgeExpiredReports`). Registre T01 et T11, /rgpd
    // § Signalements (FR et EN). Pour tous les comptes ; datée du lendemain de
    // la nuit de déploiement (comme `REGISTER_UPDATED_AT`).
    id: "2026-11-decisions-sur-image-et-signalement",
    publishedAt: "2026-11-18",
    title: "Logos et avatars modérés : la décision part avec son signalement",
    links: [{ href: "/rgpd#signalements", label: "Lire la section « Signalements »" }],
    summary:
      "La décision prise sur un logo d'équipe ou un avatar signalé (masquage, rétablissement ou suppression) n'avait pas de durée de garde propre. Une fois l'image rétablie ou supprimée, elle est désormais effacée avec le signalement qui l'a motivée, au terme de la durée de garde de celui-ci.",
    details: [
      "Ce qui part : la décision elle-même — le membre de la modération qui l'a prise, ses dates, l'issue de sa contestation et, pour un avatar supprimé, son empreinte (SHA-256). Le signalement n'est effacé qu'une fois la décision impossible à contester (voir la section « Signalements ») ; l'effacement du compte emporte toujours ses décisions plus tôt.",
      "Pour un avatar dont la suppression a bloqué l'image, l'empreinte ne reste alors que dans la liste des images bloquées, sans lien avec aucun compte, et le blocage devient définitif, comme à l'effacement du compte.",
      "Ce qui ne change pas : rien de nouveau n'est collecté — le membre de la modération qui a pris la décision y figurait déjà, et le registre des traitements (T11) le cite désormais ; un logo ou un avatar encore masqué garde sa décision tant qu'il l'est.",
    ],
  },
  {
    // EF-65 (revue juridique, cycle 1) : D99 suffixe les pseudos d'emprunt
    // (`pickAnonymousPseudo`, migration des comptes déjà supprimés dans
    // `RECENT_SCHEMA_CHANGES`) et D86 fait demander par chaque page, noms
    // affichés à l'appui, quels comptes n'ont plus de fiche, les noms faux
    // étant bornés en mémoire (`profileless-guess-budget.ts`). Registre T01,
    // /rgpd § Historique de tournois & palmarès (FR et EN). Pour tous les
    // comptes ; datée du lendemain de la nuit de déploiement.
    id: "2026-11-pseudo-emprunt-suffixe",
    publishedAt: "2026-11-18",
    title: "Comptes supprimés : un pseudo d'emprunt indevinable",
    links: [{ href: "/rgpd#suppression-et-palmares", label: "Lire ce que devient un compte supprimé" }],
    summary:
      "Le pseudo d'emprunt qui remplace celui d'un compte supprimé est désormais un nom suivi de six caractères aléatoires (par exemple « AlphaFX-7f3k2q »), et non plus un nom nu d'une liste publique : il ne se devine plus. Les comptes déjà supprimés reçoivent le leur, et le nom de leur inscription individuelle suit.",
    details: [
      "Ce que la forme dit : à qui la connaît, qu'un compte a été supprimé — comme le disait déjà sa fiche ; rien sur la personne.",
      "Pour qu'un lien vers la fiche disparue d'un compte supprimé devienne du texte, la page soumet au site les noms qu'elle affiche, et le site ne répond que pour le nom du jour. Contre qui voudrait deviner quels comptes sont dans ce cas, il retient, en mémoire seulement et au plus 24 heures, une empreinte jamais écrite des noms erronés soumis pour un tel compte ; passé quatre, le lien demeure, vers la page introuvable, jusqu'à la fin de ce délai.",
      "Ce qui ne change pas : rien de plus n'est collecté sur toi, et ce que la suppression emporte reste le même.",
    ],
  },
  {
    // Bouton « Partager » et aperçus riches (`SHARE_EMBEDS.md`, décisions D73
    // et D74) : les codes de replay des maps jouées deviennent publics, sur la
    // page sans compte et dans l'aperçu d'un lien partagé. /rgpd § « Suivre un
    // tournoi sans compte » et paragraphe des scores map par map (FR et EN),
    // registre T03. Pour tous les comptes ; datée du lendemain de la nuit de
    // déploiement prévue.
    id: "2026-11-apercus-partage-codes-replay",
    publishedAt: "2026-11-18",
    title: "Liens partagés : un aperçu, et des codes de replay publics",
    links: [
      { href: "/rgpd#suivi-sans-compte", label: "Lire ce que montre la page sans compte" },
      { href: "/rgpd#vos-droits", label: "Lire tes droits, dont l'opposition" },
    ],
    summary:
      "Un bouton « Partager » donne le lien public d'un tournoi ou d'un match, avec un aperçu (image et texte) sous le lien. Le code de replay de chaque map, jusqu'ici réservé aux membres connectés, est désormais public dès que l'arbitrage enregistre la map jouée ou que le résultat est retenu, matchs déjà joués compris.",
    details: [
      "L'aperçu d'un tournoi montre son nom, son jeu, son format, son état, ses dates, son effectif et l'équipe en tête ou victorieuse, à défaut sa description publiée par l'organisation ; celui d'un match, la manche, les noms et logos des équipes, le score ou le forfait et chaque map jouée avec son nom, son score et son code de replay (le score de chaque map était déjà public sur la page sans compte).",
      "Jamais de pseudo de joueur tiré de son compte dans un aperçu : dans un tournoi individuel, les engagés y sont « Joueur 1 » et « Joueur 2 », sans avatar. Un tournoi non publié n'a pas d'aperçu.",
      "Un code de replay permet de revoir la partie en jeu, où apparaissent les identifiants de jeu des joueurs présents, BattleTag masqué sur le site compris. Il devient public map par map, dès que l'arbitrage enregistre la map ou que le résultat est retenu, avant même la fin du match ; une proposition de score en attente reste aux deux équipes du match et à l'arbitrage. Les codes déjà enregistrés deviennent publics eux aussi : tu peux t'opposer à la publication du code d'un match auquel tu as pris part (lien « Lire tes droits »), l'association examine la demande et, si elle l'accepte, retire le code.",
      "L'adresse IP de qui lit la page sans compte ou les règles d'un tournoi (/regles/…?tournoi=…), ou fait produire une image d'aperçu, connecté ou non, service d'aperçu compris (son réseau /64 en IPv6), sert à plafonner ces lectures et ces images, et à mesurer la charge du serveur sans qu'un seul réseau puisse la fausser ; elle est gardée en mémoire seulement, deux minutes au plus après sa dernière requête. /rgpd et son registre n'annonçaient jusqu'ici que le visiteur sans compte de cette page, pour une minute, alors que l'adresse restait en mémoire plus longtemps : elle s'efface désormais dans ce délai.",
      "Les autres plafonds du site par adresse IP, en mémoire seulement, sont désormais décrits eux aussi (registre, T17) : deux minutes au plus après la dernière requête pour les données de la page d'accueil, la page du bot et les rapports de sécurité du navigateur ; trente et une minutes pour un signalement sans compte ; seize pour un code de connexion Discord ; et en outre tant que le direct de la page du bot reste ouvert.",
      "Le service qui affiche l'aperçu (Discord, X, une messagerie) en garde une copie selon ses propres règles.",
      "Ce qui ne change pas : rien de nouveau n'est écrit sur toi en base ni dans un journal, et ce que la suppression emporte reste le même.",
    ],
  },
  {
    // STATS-PAGE — statistiques de fréquentation détaillées (registre T19) :
    // mesure sans cookie à empreinte du jour, chiffres agrégés publiés sur une
    // page non référencée pour les partenaires. /rgpd § « Mesure d'audience »
    // (sous-partie « Statistiques de fréquentation détaillées », FR et EN),
    // registre T19 et T17. Pour tous les comptes.
    id: "2026-11-statistiques-frequentation-detaillees",
    publishedAt: "2026-11-18",
    title: "Statistiques de fréquentation détaillées, sans cookie",
    links: [
      { href: "/rgpd#audience-detaillee", label: "Lire ce que mesurent les statistiques détaillées" },
      { href: "/rgpd#audience", label: "T'opposer à la mesure d'audience" },
    ],
    summary:
      "Le site mesure désormais sa fréquentation page par page (pages vues, visites, temps passé, jours et heures de visite) pour la présenter, en chiffres agrégés seulement, aux partenaires et annonceurs de l'association, sur une page publique non référencée. Aucun cookie, aucun outil tiers, aucun lien avec ton compte.",
    details: [
      `À chaque page affichée, ton navigateur note le type de la page (accueil, fiche d'un tournoi…), jamais son adresse précise, un numéro ni un nom ; le temps passé onglet visible, envoyé par tranches, chacune plafonnée à ${AUDIENCE_MAX_ENGAGED_MINUTES} minutes ; la classe de ton appareil (mobile, tablette, ordinateur) ; et, pour la première page d'une visite, le site d'où tu viens, que le serveur réduit aussitôt à une famille (accès direct, moteur de recherche, Discord, réseau social, plateforme vidéo, autre site).`,
      `Le serveur y joint une empreinte du jour de ton adresse IP (réduite à son réseau /64 en IPv6) et de ton navigateur, calculée avec un sel aléatoire tiré pour la journée et effacé le lendemain, dès la journée comptée : passé ce moment, plus personne, l'association comprise, ne peut te reconnaître (hors une copie de sauvegarde chiffrée faite entre-temps, ${BACKUP_RETENTION_DAYS} jours au plus). Ta session n'est pas lue : la mesure ignore si tu es connecté.`,
      `Ces pages vues détaillées sont effacées au bout de ${AUDIENCE_RAW_RETENTION_MONTHS} mois (hors copies de sauvegarde chiffrées) ; les chiffres agrégés par jour, sans empreinte, sont gardés sans limite. Ton adresse IP (et, en IPv6, ses réseaux /64 et /48) et un condensé court de ton navigateur ne sont gardés qu'en mémoire, deux minutes au plus après ta dernière requête, pour plafonner les envois de chaque réseau. Les pages d'administration (dont la création et la modification d'un tournoi) et de signalements ne sont pas mesurées.`,
      `La page des statistiques (/frequentation) est publique mais absente des moteurs de recherche et des menus : elle ne montre que des totaux, sans répartition de moins de ${AUDIENCE_MIN_VISITORS} visiteurs d'une même journée (seuls les totaux de chaque jour sont donnés tels quels), avec le nombre de tournois joués, de matchs disputés, d'équipes et de comptes du site.`,
      "Mesure dispensée de consentement (art. 82 de la loi Informatique et Libertés, conditions de la CNIL pour la mesure d'audience). Tu peux t'y opposer comme à la mesure d'audience existante : les signaux Global Privacy Control et Do Not Track de ton navigateur, ou le bouton d'opposition de /rgpd, arrêtent les deux mesures.",
      "Ce qui ne change pas : rien de nouveau n'est rattaché à ton compte, et ce que sa suppression emporte reste le même (ces mesures, qui ne s'y rattachent pas, n'en dépendent pas).",
    ],
  },
  {
    // EF-72 / D17 — empreinte perceptuelle des avatars supprimés par la
    // modération, gardée à côté du SHA-256 (docs/features/BLOCKED_IMAGE_PHASH.md).
    // /rgpd § « Signalements » (FR et EN), registre T01 et T11. Pour tous les
    // comptes. Mise en ligne prévue la nuit du 2026-11-18 ; datée du lendemain
    // (2026-11-19), comme `REGISTER_UPDATED_AT` — tout avancer ensemble si elle
    // glisse. Aucun texte ne date l'empreinte au jour près (« novembre 2026 »).
    id: "2026-11-empreinte-perceptuelle-avatar",
    publishedAt: "2026-11-19",
    title: "Avatar supprimé par la modération : une empreinte perceptuelle s'ajoute",
    links: [{ href: "/rgpd#signalements", label: "Lire la section « Signalements »" }],
    summary:
      "Quand la modération supprime un avatar, le site garde désormais, à côté de son empreinte SHA-256, une empreinte perceptuelle de l'image : elle refuse aussi la remise en ligne de la même image légèrement recadrée, redimensionnée, assombrie ou éclaircie, réencodée ou dans un autre format.",
    details: [
      "Ce que c'est : un résumé de 64 bits de l'allure de l'image (ses grandes zones claires et sombres), calculé sur le site, sans service tiers. Il ne permet pas de reconstituer l'image et ne désigne aucun compte. Une image téléversée comme avatar ou comme logo d'équipe est refusée si son empreinte est très proche de l'une des empreintes perceptuelles des 2 000 images bloquées le plus récemment (date du blocage) ; les plus anciennes restent gardées mais ne sont plus comparées.",
      "Où et combien de temps : exactement là où l'empreinte SHA-256 est gardée, et aussi longtemps qu'elle — dans la liste des images bloquées, sans limite de durée et sans lien avec aucun compte, et sur la décision de suppression tant que celle-ci est gardée. Une contestation acceptée qui lève le blocage retire les deux empreintes ensemble de la liste des images bloquées.",
      "Un avatar supprimé avant ce changement reste bloqué par sa seule empreinte SHA-256 ; une empreinte perceptuelle ne s'y ajoute que si la même image est de nouveau bloquée alors que le site en garde encore le fichier (nouvelle suppression, effacement d'un compte, purge d'un avatar masqué), la ligne gardant la date de son premier blocage. Une image trop simple — presque unie, dégradé, motif symétrique, ou faite surtout d'un fond uni, comme un pseudo ou un emblème sur un aplat — ou que le site ne parvient pas à décoder n'a pas d'empreinte perceptuelle : elle n'est bloquée que par son empreinte SHA-256.",
      "Ce qui ne change pas : un avatar seulement masqué, ou que la modération n'a jamais supprimé, ne laisse aucune empreinte ; ce que la suppression d'un compte emporte reste le même.",
    ],
  },
  {
    // DM-TEST-BUTTON — « Tester mes MP » dans « Mon profil » : un message privé de
    // test, à la demande, vers le Discord rattaché du joueur
    // (docs/features/DISCORD_DM_TEST.md). /rgpd § « Messages privés Discord de
    // match » (paragraphe #test-messages-prives, FR et EN), registre T04. Pour
    // tous les comptes. Datée du lendemain de la mise en ligne prévue, comme
    // `REGISTER_UPDATED_AT` — tout avancer ensemble si elle glisse.
    id: "2026-11-test-messages-prives",
    publishedAt: "2026-11-20",
    title: "« Tester mes MP » : un message privé de test, à ta demande",
    links: [{ href: "/rgpd#test-messages-prives", label: "Lire le paragraphe « Tester mes MP »" }],
    summary:
      "Depuis « Mon profil », le bouton « Tester mes MP » demande au bot BlueGenji de t'envoyer un court message privé de test sur ton compte Discord lié, pour vérifier qu'il peut te joindre. Rien ne part sans ton clic.",
    details: [
      `Le message part seulement à ton propre compte Discord rattaché, et seulement si ton tag est certifié ; il ne contient ni lien ni nom de personne. La case « Messages privés Discord de mes matchs et de mes équipes » ne s'applique pas à ce test, que tu demandes toi-même, et un test remis ne la recoche pas. Le site te dit le résultat (message remis, messages privés fermés, absent des serveurs BlueGenji, bot injoignable) et ne l'enregistre pas. Normalement au plus ${DM_TEST_HOURLY_LIMIT} essais par heure : ce plafond vit en mémoire et repart de zéro quand le site redémarre. Ton numéro de compte et l'heure de chacun de tes essais y sont gardés, soixante et une minutes au plus après ton dernier clic sur le bouton, pour les plafonds d'essais.`,
      "Un message non remis (messages privés fermés ou absent des serveurs) laisse au journal du staff sur Discord une ligne qui en donne l'issue en nombres (remis, introuvables, injoignables), et un envoi que le bot ne parvient pas à faire, une ligne qui donne l'erreur — sans nommer personne. Base : l'exécution du service que tu demandes.",
      "Ce qui ne change pas : rien de nouveau n'est écrit sur toi en base, et ce que la suppression du compte emporte reste le même.",
    ],
  },  {
    // DEVDOC-PAGE — rôle de plateforme « développeur » (lecture de /devdoc) et
    // rectification : les titres de rôle de plateforme sont affichés sur la
    // fiche du joueur à tout membre connecté, ce que /rgpd et le registre (T01,
    // destinataires « seules les données que le joueur rend visibles ») ne
    // disaient pas. /rgpd, paragraphe des rôles de plateforme (FR et EN),
    // registre T01 et T05. Pour tous les comptes. Datée du lendemain de la mise
    // en ligne prévue, comme `REGISTER_UPDATED_AT` — tout avancer ensemble si
    // elle glisse.
    id: "2026-11-roles-de-plateforme-fiche",
    publishedAt: "2026-11-20",
    title: "Rôles de plateforme : un titre sur la fiche, un rôle développeur",
    links: [{ href: "/rgpd/registre#t01", label: "Lire la fiche T01 du registre" }],
    summary:
      "Rectification : un rôle de plateforme (administrateur, arbitre, caster, community manager, recruteur) s'affiche comme un titre sur la fiche du joueur, que lit tout membre connecté, quels que soient ses réglages de visibilité — /rgpd ne le disait pas. Un nouveau rôle, développeur, n'y paraît pas.",
    details: [
      "Ce qui était inexact : le registre ne citait, comme public de la fiche, que les données que le joueur rend visibles. Or le titre d'un rôle de plateforme y paraît toujours, pour tout membre connecté. Il disparaît quand le rôle est retiré, et avec l'anonymisation d'un compte supprimé.",
      "Le rôle développeur, nouveau, n'ouvre que la lecture de la documentation technique du site et du bot (publiée sur GitHub) : il ne donne accès à aucune donnée de membre, ne fait pas partie du staff et ne paraît pas sur la fiche. Son attribution ou son retrait est noté comme celui des autres rôles : au journal du staff sur Discord sans nommer personne, avec son auteur, le compte visé et les rôles enregistrés dans les journaux du serveur.",
      "Ce qui ne change pas : rien de nouveau n'est collecté sur toi, et ce que la suppression du compte emporte reste le même.",
    ],
  },
  {
    // ADMIN-VIEW-TOGGLE — « vue joueur » : un titulaire de rôle de plateforme
    // (staff ou développeur) suspend ses droits sur une session, 12 h au plus ;
    // l'échéance vit sur la session (`bg_user_sessions.player_view_until`),
    // chaque bascule laisse une ligne nominative dans pm2 (`auditStaffAction`),
    // rien sur Discord. Une nouvelle trace nommée du staff : déclarée comme
    // celle des rôles de plateforme, pour tous les comptes (n'importe quel
    // compte peut recevoir un rôle). Registre T01 et T05, /rgpd (FR et EN).
    // Datée du lendemain de la mise en ligne prévue, comme
    // `REGISTER_UPDATED_AT` — tout avancer ensemble si elle glisse.
    id: "2026-11-vue-joueur-du-staff",
    publishedAt: "2026-11-20",
    title: "Vue joueur : le staff peut voir le site comme un joueur",
    links: [{ href: "/rgpd/registre#t05", label: "Lire la fiche T05 du registre" }],
    summary: `Un compte qui porte un rôle de plateforme (membre du staff ou développeur) peut suspendre ses droits sur une de ses sessions pour voir le site comme un joueur, ${PLAYER_VIEW_MAX_HOURS} heures au plus. Chaque bascule est notée, à son nom, dans les journaux du serveur.`,
    details: [
      "Rien n'en est dit sur Discord. Dans les journaux du serveur, chaque bascule (activée ou quittée) laisse une ligne avec le pseudo et l'identifiant de son auteur, selon leur rotation automatique ; base : l'intérêt légitime (administration de la plateforme), auquel la personne concernée peut s'opposer.",
      "L'échéance de la vue joueur est notée sur la session de connexion et s'efface avec elle (déconnexion, fin de la session ou suppression du compte). Le temps de la bascule, le serveur garde en mémoire seulement, jamais écrits, le numéro du compte, l'heure des bascules et l'empreinte de la session.",
      "Ce qui ne change pas : pour un joueur sans rôle de plateforme, rien de nouveau n'est collecté, et ce que la suppression du compte emporte reste le même.",
    ],
  },
  {
    // CAST-PLANNING — planning des casts et arbitres (`docs/features/CAST_PLANNING.md`) :
    // disponibilités, préférences, attributions (provisoires puis confirmées),
    // leur historique et le réglage « caster autonome », pour les arbitres,
    // casters et prods (nouveau rôle). Registre T20, /rgpd (FR et EN). Pour
    // tous les comptes, comme les rôles de plateforme : n'importe quel compte
    // peut recevoir un rôle. Datée du lendemain de la mise en ligne prévue,
    // comme `REGISTER_UPDATED_AT` — tout avancer ensemble si elle glisse.
    id: "2026-11-planning-casts-arbitres",
    publishedAt: "2026-11-20",
    title: "Planning des casts et arbitres",
    links: [{ href: "/rgpd/registre#t20", label: "Lire la fiche T20 du registre" }],
    summary: `Les arbitres, casters et prods (nouveau rôle de plateforme) disposent d'une page « Planning » : ils y donnent leurs disponibilités et leurs préférences, créneau par créneau, et le staff des tournois y attribue qui couvre chaque match. Ces données sont gardées ${PLANNING_RETENTION_DAYS} jours après le début du créneau ; le réglage « caster autonome », tant que le compte tient le rôle caster.`,
    details: [
      "Ce qui est gardé : pour chaque créneau et chaque rôle tenu, la disponibilité donnée et la préférence ; les attributions (qui tient quel rôle, proposée par le calcul ou choisie par le staff, provisoire ou confirmée, avec le compte du staff qui l'a posée) et leur historique (avec le compte qui a agi par le planning, sans compte quand le site aligne le planning sur le match) ; le réglage « caster autonome ». Base : intérêt légitime de l'association (organiser ses bénévoles), avec droit d'opposition.",
      "Qui le lit : les arbitres, casters, prods et administrateurs voient les attributions de chaque créneau (le motif d'une proposition du calcul — préférence, charge — n'y paraît, hors le staff des tournois et la personne concernée, que comme « Calcul ») ; seul le staff des tournois (arbitres et administrateurs) voit les disponibilités et préférences de tous.",
      "Par le planning, confirmer ou désigner l'arbitre d'un match, ou retirer son arbitre désigné, agit sur le match lui-même, comme un geste du staff (registre, T04 et T05) : le journal du staff sur Discord note chaque changement d'arbitre du match sans nommer personne, et l'arbitre retiré par un autre que lui en est prévenu par notification. Rien d'autre du planning n'est publié sur Discord.",
      "La suppression du compte emporte tout ce qui le concerne dans le planning (les gestes qu'il a faits comme staff restent, sans le désigner) ; l'export de tes données le contient, gestes faits comme staff compris.",
      "Le titre « prod » rejoint les titres de rôle de plateforme affichés sur la fiche du joueur à tout membre connecté.",
      "Ce qui ne change pas : pour un joueur sans rôle de plateforme, rien de nouveau n'est collecté.",
    ],
  },
  {
    // CAST-PLANNING-NOTIFY — notifications et désistements du planning
    // (`docs/features/CAST_PLANNING.md` § Notifications, § Désistement) :
    // messages privés Discord et push aux arbitres, casters et prods, motif et
    // retard d'un désistement. Registre T20 et T12, /rgpd (FR et EN). Pour tous
    // les comptes, comme l'entrée du planning. Datée du lendemain de la mise
    // en ligne prévue, comme `REGISTER_UPDATED_AT` — tout avancer ensemble si
    // elle glisse.
    id: "2026-11-planning-notifications-desistements",
    publishedAt: "2026-11-20",
    title: "Planning : notifications et désistements",
    links: [{ href: "/rgpd/registre#t20", label: "Lire la fiche T20 du registre" }],
    summary: "Les arbitres, casters et prods sont désormais prévenus en message privé Discord et en notification push des nouveaux créneaux du planning, de leurs affectations et des désistements qui les concernent ; chacun peut se désister d'une attribution, avec un motif facultatif lu par le seul staff des tournois.",
    details: [
      "Ce qui est envoyé : un récapitulatif des nouveaux créneaux où l'on peut tenir un rôle (un par vague de planification), l'annonce d'une affectation confirmée ou posée à la main (jamais d'une simple proposition), l'annonce du désistement d'une attribution confirmée sur un créneau où l'on est soi-même affecté et confirmé, et, au staff des tournois, une place restée à pourvoir (ligne sans nom au journal du staff sur Discord ; le rôle paraît aussi « à pourvoir » sur le planning quand plus personne n'y est confirmé, sans le motif). Aucun de ces messages ne nomme un joueur ni un membre du staff : « un caster s'est désisté ».",
      "Chacun de ces quatre sujets se coupe dans les réglages de notifications de « Mon profil » ; le couper coupe aussi son message privé Discord (droit d'opposition, art. 21). Discord achemine ces messages privés (États-Unis, registre T20).",
      "Ce qui est gardé du désistement : le rôle et le créneau quittés, la date, le motif facultatif (300 caractères au plus), s'il est tardif (moins de 24 h avant le début) et si l'attribution était confirmée — mêmes durées que le reste du planning, dans l'export de tes données ; le motif n'est lu que par le staff des tournois. Le planning note aussi, sans personne, quels créneaux ont déjà été annoncés.",
      "Compte suspendu : le planning lit désormais si une suspension court, et un compte suspendu est écarté des propositions, confirmations, désignations, remplacements et avis du planning (nouveaux créneaux, affectations, désistements, places à pourvoir) ; ce qui lui était déjà confirmé ou désigné reste jusqu'à son retrait ; le staff des tournois et les autres membres du planning peuvent seulement en déduire que le planning ne le retient plus, sans voir la suspension ni ses motifs ; rien de plus n'est gardé.",
      "Ce qui ne change pas : pour un joueur sans rôle de plateforme, rien de nouveau n'est collecté ni envoyé.",
    ],
  },
  {
    // SCHEDULE-DEADLINE — date butoir de planification des matchs
    // (`docs/features/SCHEDULE_DEADLINE.md`) : annonce, rappels et avis de
    // double forfait aux meneurs des engagées, confirmation d'office du
    // planning. Registre T04, T08, T12 et T20, /rgpd (FR et EN). Datée du
    // lendemain de la mise en ligne prévue, comme `REGISTER_UPDATED_AT` — tout
    // avancer ensemble si elle glisse.
    id: "2026-11-date-butoir-planification",
    publishedAt: "2026-11-21",
    title: "Matchs : date butoir de planification",
    links: [{ href: "/rgpd/registre#t04", label: "Lire la fiche T04 du registre" }],
    summary: "Le staff des tournois peut fixer à un match une date butoir avant laquelle ses équipes doivent convenir d'un horaire ; ceux qui les mènent en match en sont prévenus, puis rappelés, et, faute d'horaire, le match peut être clos en double forfait.",
    details: [
      "Ce qui est envoyé, en message privé Discord et en notification push, à ceux qui mènent chaque engagée en match (propriétaire, managers, capitaine — ou au joueur d'une entrée individuelle) : l'annonce de la date butoir, un rappel 24 h et 3 h avant, et l'avis du double forfait si elle passe sans horaire. Noms d'équipe seulement, aucun pseudo ; base : intérêt légitime (bon déroulement des tournois).",
      "Le nouveau sujet « Date butoir de planification », qui coupe aussi ces messages privés, se coupe dans les réglages de notifications de « Mon profil », et l'interrupteur des messages privés de match y coupe aussi ces messages privés (droit d'opposition, art. 21).",
      "Ce qui est gardé : la date butoir avec le match, et la trace de chaque avis envoyé (match et affiche, palier, date butoir annoncée, date d'envoi, remis ou non, sans le texte), effacée quand la date butoir change ou part, sinon avec le tournoi.",
      "Planning des casts et arbitres (T20) : chaque créneau s'y confirme désormais d'office à l'approche de son début (délai réglé par le staff, 24 h au moins), ou plus tôt à la date butoir de son match ; les affectés en sont prévenus comme d'une confirmation par le staff, et le planning note, sans personne, quels créneaux ont été confirmés d'office (mêmes durées que le reste du planning).",
      "Staff : une date butoir posée, changée ou retirée est notée au journal du staff sur Discord sans nommer son auteur ; les journaux du serveur gardent son auteur (T05).",
    ],
  },
  {
    // ROLE-IMPERSONATE — « Incarner un rôle » (`docs/features/ADMIN_ROLE_IMPERSONATION.md`)
    // remplace la vue joueur : réservée aux administrateurs, rôles incarnés
    // notés sur la session et dans la ligne pm2. Registre T01, T05 et T20
    // (mesure de sécurité du planning), `REGISTER_UPDATED_AT`, /rgpd (FR et EN). Pour tous les comptes, comme l'entrée de la vue joueur.
    // Datée du lendemain de la mise en ligne prévue, comme
    // `REGISTER_UPDATED_AT` — tout avancer ensemble si elle glisse.
    id: "2026-11-incarner-un-role",
    publishedAt: "2026-11-21",
    title: "Vue joueur : remplacée par « Incarner un rôle », réservé aux administrateurs",
    links: [
      { href: "/rgpd/registre#t01", label: "Lire la fiche T01 du registre" },
      { href: "/rgpd/registre#t05", label: "Lire la fiche T05 du registre" },
    ],
    summary: `Seul un administrateur peut désormais réduire ses droits sur une de ses sessions, aux rôles de plateforme qu'il choisit (aucun : vue joueur), ${PLAYER_VIEW_MAX_HOURS} heures au plus. Chaque bascule est notée à son nom dans les journaux du serveur, l'entrée avec les rôles incarnés ; un retour imposé par le retrait de son administration peut l'être au nom de l'administrateur qui l'a retirée.`,
    details: [
      "Ce qui est gardé en plus : les rôles incarnés, sur la session de connexion avec l'échéance, sans effet après le retour, l'échéance ou le retrait de l'administration, effacés au retour fait avant l'échéance, sinon au plus tard avec la session (déconnexion, fin de la session ou suppression du compte), et dans la ligne des journaux du serveur, selon leur rotation ; un retour imposé par le retrait de l'administration peut nommer l'administrateur qui l'a retirée, avec l'identifiant du compte et le nombre de sessions ; base : l'intérêt légitime (administration de la plateforme), auquel la personne concernée peut s'opposer. Rien n'en est dit sur Discord.",
      "Ce qui ne change pas : pour un compte qui n'a jamais été administrateur, rien de nouveau n'est collecté ; les bascules en vue joueur faites jusqu'ici par les autres titulaires d'un rôle de plateforme restent dans les journaux du serveur, selon leur rotation.",
    ],
  },
  {
    // PLANNING-GUESTS — casters et prods invités, hors du planning
    // (`docs/features/CAST_PLANNING.md` § Invités) : une marque posée sur le
    // compte par le staff des rôles. Registre T20, /rgpd (FR et EN). Pour tous
    // les comptes, comme l'entrée du planning. Datée du lendemain de la mise en
    // ligne prévue, comme `REGISTER_UPDATED_AT` — tout avancer ensemble si elle glisse.
    id: "2026-11-planning-invites",
    publishedAt: "2026-11-21",
    title: "Planning : casters et prods invités",
    links: [{ href: "/rgpd/registre#t20", label: "Lire la fiche T20 du registre" }],
    summary: "Le staff qui attribue les rôles peut marquer un caster ou un prod comme « invité » : il garde ses autres droits sur le site, mais ne fait plus partie du planning des casts et arbitres.",
    details: [
      "Ce qui est gardé : la marque « invité » sur le compte, tant que le staff la laisse et que le compte est caster ou prod ; elle est dans l'export de tes données, s'affiche sur « Mon profil » et part avec la suppression du compte. Base : intérêt légitime de l'association (organiser ses bénévoles), avec droit d'opposition.",
      "Ce qu'elle change : seul le planning est retiré, rôle d'arbitre compris pour qui le tient aussi ; un invité n'est plus proposé, désigné ni prévenu par le planning, et n'en lit plus la page ; sa marque quitte les attributions à venir que lui donnait le planning comme un désistement (un remplaçant est cherché comme d'habitude), sans avis à l'invité, et efface ses disponibilités à venir ; ce qui est passé reste.",
      "Qui la voit : le staff qui attribue les rôles, et l'invité sur « Mon profil ». Le staff des tournois voit, dans l'historique du planning, chaque attribution quittée comme une sortie par le staff, le temps de garde de cet historique (T20), qui garde aussi le compte de son auteur sans le montrer ; les autres membres du planning ne voient pas la marque, et ceux affectés au même créneau apprennent seulement qu'un membre en a été retiré. Chaque geste sur la marque est noté au journal du staff sur Discord sans nommer personne ; les journaux du serveur gardent son auteur et le compte visé (T05). L'historique figure dans l'export des données de l'invité, sans l'auteur, et dans celui de l'auteur.",
      "Ce qui ne change pas : pour un compte non marqué, rien de nouveau n'est collecté.",
    ],
  },
  {
    // NOTIFY-SOLO-REDIFF — caster autonome réglé par le staff (avis au caster,
    // sujet `PLANNING_SOLO_CASTER`) et rediffusion au journal du staff (arbitrage), avec
    // son lien (`docs/features/CAST_PLANNING.md`, `MATCH_REPLAYS.md`). Registre
    // T05 et T20, /rgpd (FR et EN). Datée du lendemain de la mise en ligne
    // prévue, comme `REGISTER_UPDATED_AT` — tout avancer ensemble si elle glisse.
    id: "2026-11-caster-autonome-rediff",
    publishedAt: "2026-11-21",
    title: "Staff : caster autonome et rediffusions au journal",
    audience: "LIVE_STAFF",
    links: [
      { href: "/rgpd/registre#t05", label: "Lire la fiche T05 du registre" },
      { href: "/rgpd/registre#t20", label: "Lire la fiche T20 du registre" },
    ],
    summary: "Un caster est prévenu quand le staff change son statut de caster autonome, et l'ajout, la modification ou le retrait d'une rediffusion est noté au journal du staff, avec le lien.",
    details: [
      "Avis au caster : en message privé Discord (seulement si son tag Discord est certifié) et en notification push (sur ses appareils abonnés), sans nommer le staff ; le nouveau sujet « Caster autonome » se coupe dans les réglages de notifications de « Mon profil », message privé compris.",
      "Journaux : ces deux gestes sont notés sur Discord sans nommer leur auteur ni le caster — une rediffusion (le match, ses noms d'équipe et le lien de la vidéo, publique, qui montre la chaîne qui l'a diffusée, sans ses autres paramètres) et le statut de caster autonome, tous deux au journal du staff ; les journaux du serveur gardent leur auteur et, pour le statut, le compte visé, selon leur rotation. Base : intérêt légitime (organisation et contrôle des tournois).",
    ],
  },
  {
    // MATCH-CAST-PROD — la prod d'un match (`docs/features/MATCH_PROD.md`) :
    // registre T16 (et T03, T04, T05), /rgpd (FR et EN). Datée comme `REGISTER_UPDATED_AT` — tout
    // avancer ensemble si la mise en ligne glisse.
    id: "2026-11-prod-match",
    publishedAt: "2026-11-21",
    title: "Matchs : la prod du direct",
    links: [
      { href: "/rgpd/registre#t16", label: "Lire la fiche T16 du registre" },
      { href: "/rgpd/registre#t04", label: "Lire la fiche T04 du registre" },
      { href: "/rgpd/registre#t05", label: "Lire la fiche T05 du registre" },
      { href: "/rgpd/registre#t03", label: "Lire la fiche T03 du registre" },
    ],
    summary: "Un match peut avoir une prod, qui assure la production de son direct : elle s'y place elle-même ou y est placée par le staff, et son pseudo est montré avec le match, comme celui des casters.",
    details: [
      "Ce qui est gardé : le compte de la prod avec le match, tant que le match existe ; il est retiré des matchs pas encore lancés si le compte perd ce rôle, est suspendu ou joue désormais le match, et des matchs pas encore joués s'il est supprimé (avant le lancement, une prod qui ne remplit plus ces conditions n'est plus montrée), et figure dans l'export de ses données. Base : intérêt légitime (organiser les bénévoles qui diffusent les tournois), comme le planning ; la prod peut quitter un match pas encore joué et s'y opposer par le formulaire de signalement (catégorie RGPD).",
      "Qui le voit : comme pour les casters, les lecteurs du tournoi et du match, y compris sans compte. La prod est prévenue (message privé Discord, qui se coupe avec ses autres messages privés de match, et notification push, qui se coupe par son sujet, depuis « Mon profil ») quand un autre qu'elle la place ou l'en retire, par le staff ou d'office ; sa place prise ou quittée et ces gestes sont notés au journal du staff sur Discord sans nommer personne, et les journaux du serveur gardent l'auteur d'un geste du staff et le compte visé, selon leur rotation.",
    ],
  },
  {
    // PLANNING-AUTO-CAST — le planning place casters et prod sur un match sans cast
    // (`docs/features/CAST_PLANNING.md` § Placement sur le match) : registre T16 et
    // T20, /rgpd (FR et EN). Datée comme `REGISTER_UPDATED_AT` — tout avancer
    // ensemble si la mise en ligne glisse.
    id: "2026-11-planning-place-le-cast",
    publishedAt: "2026-11-21",
    title: "Planning : casters et prod placés sur leur match",
    links: [
      { href: "/rgpd/registre#t20", label: "Lire la fiche T20 du registre" },
      { href: "/rgpd/registre#t16", label: "Lire la fiche T16 du registre" },
    ],
    summary: "Quand personne ne tient encore le cast d'un match (caster ou prod) en dehors du planning, les casters et la prod que le planning y tient (attribution confirmée ou posée à la main) y sont placés : leur pseudo est alors montré avec le match, comme une inscription de cast ou une prod placée.",
    details: [
      "Ce qui change : le site pose l'inscription de cast ou la place de prod lui-même, sur une attribution confirmée ou posée à la main, si la personne remplit les conditions du cast ou de la prod et ne joue pas le match ; il garde que l'inscription ou la place vient du planning, pour la retirer quand la personne quitte son attribution (désistement, retrait à la main par le staff), sauf sur un match joué ; cette marque part aussi à la suppression du compte. Une inscription faite par le caster lui-même, ou une prod prise par la personne ou posée par le staff depuis le match, n'est jamais touchée.",
      "Qui le voit et qui est prévenu : comme toute inscription de cast ou prod, les lecteurs du tournoi et du match, y compris sans compte. La prod reçoit l'avis d'une prod placée, sauf quand le geste est le sien ; un caster placé sur une diffusion encore sans lien est invité à donner celui de sa chaîne ; la personne que le staff retire en est prévenue. Ces gestes sont notés au journal du staff sur Discord sans nommer personne, l'auteur d'un geste du staff et les comptes visés dans les journaux du serveur. Base : l'intérêt légitime de l'association, comme pour le planning, avec droit d'opposition.",
    ],
  },
  {
    // TOURNAMENT-DM — message du staff d'un tournoi à ses participants, depuis la
    // page du tournoi ou la commande Discord /message-tournoi
    // (`docs/features/TOURNAMENT_STAFF_MESSAGE.md`) : registre T04 et T08, /rgpd
    // (FR et EN), pages légales du bot. Datée comme `REGISTER_UPDATED_AT` — tout
    // avancer ensemble si la mise en ligne glisse.
    id: "2026-11-message-du-staff-tournoi",
    publishedAt: "2026-11-26",
    title: "Tournois : messages du staff aux participants",
    links: [
      { href: "/rgpd/registre#t04", label: "Lire la fiche T04 du registre" },
      { href: "/rgpd/registre#t08", label: "Lire la fiche T08 du registre" },
    ],
    summary: "Le staff d'un tournoi peut écrire à ses participants, depuis la page du tournoi ou depuis Discord : le message arrive en message privé Discord et en notification push, signé « le staff du tournoi ». Un nouveau sujet, « Messages du staff des tournois », le coupe dans « Mon profil ».",
    details: [
      "Qui reçoit quoi : pendant les inscriptions ou le tournoi en cours, les membres actuels des équipes inscrites, selon les catégories choisies par le staff (joueurs, managers, capitaines, propriétaires, tous), et les joueurs d'un tournoi individuel ; une équipe qui a abandonné n'est plus visée. Le message part en message privé Discord (identifiant rattaché ou tag certifié) et en notification push, dans votre langue. Le membre du staff ne voit que des nombres (dont combien n'ont pas de Discord ou ont coupé le sujet), jamais vos noms. Base : l'intérêt légitime de l'association au bon déroulement des tournois ; vous vous y opposez en coupant le sujet, ce qui coupe aussi le message privé.",
      "Ce qui est gardé : rien du texte, ni par le site ni par le bot (il reste dans les messages reçus) ; seul un compteur des envois de chaque membre du staff par tournoi, effacé au plus tard un quart d'heure après la fin de sa fenêtre d'une heure, borne leur nombre. L'envoi est noté au journal du staff sur Discord, gardé un an, sans nommer son auteur ni citer le texte ; les journaux du serveur gardent son auteur et la longueur du texte, selon leur rotation. Depuis Discord, le bot transmet au site l'identifiant Discord de qui lance la commande et son message, sans les garder ; le site garde cet identifiant (ou, depuis sa page, le numéro du compte) en mémoire seulement, onze minutes au plus, pour plafonner les appels.",
    ],
  },
  {
    // GETI-INGEST — annonces de recrutement Overwatch des salons d'annonces du
    // serveur Discord recopiées par le site (`docs/features/GETI_INFO.md`) :
    // registre T21 (et T08), /rgpd (FR et EN), politique du bot. Datée comme
    // `REGISTER_UPDATED_AT` — tout avancer ensemble si la mise en ligne glisse.
    // GETI-TUNE, avant publication : niveau de division, dates visées et annonce
    // close ajoutés aux critères lus.
    id: "2026-11-annonces-de-recrutement-overwatch",
    publishedAt: "2026-11-29",
    title: "Annonces de recrutement Overwatch recopiées sur le site",
    links: [
      { href: "/rgpd/registre#t21", label: "Lire la fiche T21 du registre" },
      { href: "/rgpd#annonces-geti", label: "Lire le paragraphe « Annonces de recrutement Overwatch »" },
    ],
    summary: `Le site recopie les annonces de recrutement Overwatch publiées dans les salons d'annonces du serveur Discord de l'association — écrites sur place, ou relayées par GETI Bot depuis les serveurs abonnés à son réseau —, pour les réunir sur une page de recherche. Une recherche de scrim y est gardée ${GETI_RETENTION_DAYS.lfs} jours, les autres annonces ${GETI_RETENTION_DAYS.lfp} jours.`,
    details: [
      "Ce qui est recopié : le texte de l'annonce, le pseudo et l'identifiant Discord de son auteur, le serveur d'origine d'une annonce relayée, les dates, et les critères lus automatiquement dans le texte (rang, niveau de division, rôle, région, plateforme, langue, disponibilités et dates visées, âge minimal annoncé, nom d'équipe, annonce close) pour filtrer les annonces, ainsi que le message tel que le bot l'a transmis, pour refaire cette lecture quand elle s'améliore. Rien n'est rattaché à un compte du site, et le bot de l'association, qui lit ces salons pour le site, n'en enregistre rien (il ne les tient qu'en mémoire : la lecture de l'historique des salons, sa file d'envoi, et le cache de messages de Discord, effacés à son redémarrage). Base : l'intérêt légitime de l'association à aider joueurs et équipes à se trouver, pour des annonces déjà publiques.",
      `Combien de temps, et comment retirer une annonce : ${GETI_RETENTION_DAYS.lfs} jours après sa publication dans le salon de l'association (pour une annonce relayée, celle de son relais) pour une recherche de scrim, ${GETI_RETENTION_DAYS.lfp} jours pour les autres, puis un effacement automatique. Supprimer l'annonce du salon la retire du site aussitôt, la modifier remplace l'ancienne version — pour une annonce relayée, quand GETI Bot supprime ou modifie son relais, ce que l'association ne maîtrise pas. Une suppression faite pendant un arrêt du bot n'est vue qu'à sa relecture suivante des salons, dans la limite des 5 000 derniers messages de chaque salon, de même qu'un message effacé par le bannissement de son auteur du serveur Discord, dont Discord ne prévient pas le bot ; à défaut, ou si le salon est supprimé ou fermé au bot, l'annonce part au terme de sa garde. Hors les copies de sauvegarde chiffrées (${BACKUP_RETENTION_DAYS} jours au plus) et l'identifiant d'une annonce visée par une opposition, rien n'est gardé d'une annonce retirée ni de son ancienne version. Son auteur, y compris celui d'une annonce relayée depuis un autre serveur, peut aussi s'y opposer et en demander le retrait à l'association (formulaire de signalement, catégorie RGPD) : ses annonces sont alors retirées et ne sont plus recopiées, l'association ne gardant pour cela que son identifiant Discord (ou celui de l'annonce visée), tant que l'opposition tient (${GETI_RETENTION_MAX_DAYS} jours pour une seule annonce). Une sauvegarde restaurée ne connaîtrait pas une opposition enregistrée après elle, qu'il faudrait alors enregistrer de nouveau.`,
    ],
  },
  {
    // GETI-ALERTS — alertes sur une recherche d'annonces
    // (`docs/features/GETI_INFO.md` § Alertes) : registre T22, T21, T12 et T08,
    // /rgpd (FR et EN). Datée comme `REGISTER_UPDATED_AT` — tout avancer
    // ensemble si la mise en ligne glisse.
    id: "2026-11-alertes-d-annonces-geti",
    publishedAt: "2026-11-29",
    title: "Alertes sur une recherche d'annonces de recrutement",
    links: [
      { href: "/rgpd/registre#t22", label: "Lire la fiche T22 du registre" },
      { href: "/rgpd#alertes-geti", label: "Lire le paragraphe « Alertes d'annonces »" },
      { href: "/rgpd/registre#t21", label: "Lire la fiche T21 du registre" },
      { href: "/rgpd/registre#t12", label: "Lire la fiche T12 du registre" },
    ],
    summary: "Sur la page des annonces de recrutement Overwatch, un compte connecté peut créer des alertes : le site garde la catégorie et les filtres choisis, et le prévient quand une nouvelle annonce y correspond.",
    details: [
      "Ce qui est gardé : pour chaque alerte, la catégorie et les filtres choisis, un nom facultatif, son état (active ou en pause), sa date de création et celle de la dernière notification, ainsi qu'une trace technique des annonces déjà signalées par chaque alerte (l'identifiant du message Discord), pour qu'une alerte ne prévienne pas deux fois de la même annonce tant que celle-ci reste sur le site. Dix alertes au plus par compte. Rien n'est créé sans ton geste : l'alerte est un service que tu demandes.",
      "Comment tu es prévenu : par notification push sur les appareils où tu l'as activée, et par message privé Discord, remis par le bot de l'association, si ton compte Discord est certifié — au plus une fois toutes les 10 minutes par alerte. Le message ne porte que le nom de ton alerte et un lien vers la page filtrée comme elle (le lien reprend donc ses filtres), ouverte sur l'annonce signalée — ni pseudo ni texte de l'annonce. Un compte suspendu garde ses alertes mais n'est plus prévenu. Ta propre annonce ne te prévient pas quand elle porte l'identifiant Discord de son auteur : l'identifiant Discord lié à ton compte y est comparé, sans rien garder de plus. Le sujet « Alertes d'annonces GETI » de « Mon profil » coupe les deux.",
      "Combien de temps : jusqu'à ce que tu supprimes l'alerte (ou la mettes en pause, ce qui la garde sans te prévenir) ; l'effacement de ton compte emporte toutes tes alertes. La trace d'une annonce déjà signalée part avec l'annonce dès qu'elle quitte le site (par exemple supprimée ou vidée de son texte, retirée sur opposition ou au terme de sa garde) — une annonce qui revient ensuite compte comme nouvelle, et peut donc prévenir de nouveau —, et au plus tard au bout de 15 jours. Tes alertes et leurs traces figurent dans l'export de tes données.",
      "Au passage, la politique de confidentialité du bot, ses conditions d'utilisation et la fiche T08 du registre citent aussi des messages privés que le site faisait déjà remettre par le bot (dates butoirs de planification, nouveau match, avis de prod, avis du planning des casts et arbitres, messages du staff d'un tournoi, avis de logo rétabli). Pour ces messages déjà remis, une seule chose change dans ce qui est envoyé : les messages de date butoir de planification ne partent plus qu'aux comptes dont le tag Discord est certifié, comme les autres messages de match et comme le disait déjà le paragraphe « Messages privés Discord de match ». La fiche T21 du registre cite aussi la comparaison des annonces aux alertes, et les titulaires d'une alerte parmi ses destinataires ; la fiche T12 (notifications push) compte le sujet « Alertes d'annonces de recrutement » parmi ses finalités.",
    ],
  },
  {
    // PQ-BOT-1 — `/ban-list` du bot réservée au staff de l'association
    // (blueGenjiBot, `commandsHandlers/ban/banlist.ts`), /unban réservée au
    // même staff (`commandsHandlers/ban/unban.ts`) : registre T08, politique
    // du bot et conditions du bot (article « Modération du relais »). /rgpd ne
    // décrit pas les lecteurs de la liste. Datée comme `PRIVACY_LAST_UPDATED_*`
    // et `LAST_UPDATED_*` (bot-legal-content.ts) — les avancer ensemble si la
    // mise en ligne glisse. `REGISTER_UPDATED_AT` a suivi depuis une
    // modification plus récente du registre (PQ-1) : il porte la date de la
    // dernière, plus celle-ci.
    id: "2026-12-liste-des-exclusions-du-bot-restreinte",
    publishedAt: "2026-12-08",
    title: "Bot Discord : liste et levée des exclusions, rappels d'adhésion réservés au staff",
    links: [
      { href: "/rgpd/registre#t08", label: "Lire la fiche T08 du registre" },
      { href: "/privacy-policy-bot", label: "Lire la politique de confidentialité du bot" },
      { href: "/terms-of-service-bot", label: "Lire les conditions d'utilisation du bot" },
    ],
    summary: "La liste des exclusions du réseau du bot Discord (/ban-list : pseudos, identifiant de l'exclu, modérateur, motif, date) n'est plus lisible par les administrateurs de tout serveur où le bot est installé, mais seulement par le staff de l'association, seul aussi désormais à lever une exclusion (/unban).",
    details: [
      "Qui la lit désormais : le titulaire du bot et la présidence de l'association, depuis tout serveur où le bot est installé, et les administrateurs (ou titulaires du rôle d'administration du bot) des serveurs de l'association, depuis ces serveurs. Les administrateurs (et titulaires du rôle d'administration du bot) des autres serveurs d'au moins 50 membres prononcent toujours les exclusions, mais ne lisent plus la liste et ne lèvent plus d'exclusion : ils le demandent au staff de l'association.",
      "Rappels d'adhésion programmés (qui est visé, texte, cadence, prochain envoi ; l'auteur n'y est pas affiché) : jusqu'ici lisibles par tout membre d'un serveur de l'association (/show-rappel-adhesion), ils ne sont plus lus et supprimés que par le staff du serveur où ils ont été enregistrés, et par le titulaire du bot et la présidence de l'association pour tous les serveurs.",
      "Quand le staff fait écrire le bot à d'autres (en message privé : /adhesion-perimee, même avec son texte par défaut, tout envoi de /get-adhesion à un membre ou à un rôle, /adhesion-valide avec un texte personnalisé ou une pièce jointe ; aux administrateurs d'un serveur : /contact-admin-server ; dans tous les salons partenaires : /broadcast), le bot garde en mémoire l'identifiant Discord de l'auteur et l'heure de ses envois et essais d'envoi, jusqu'à une heure après son dernier envoi ou essai d'envoi, pour les limiter (10 envois remis et 20 essais par heure ; un envoi à un rôle, 50 membres au plus, aux administrateurs d'un serveur ou à tous les salons partenaires compte pour un ; le texte de péremption personnalisé de /adhesion-valide part plus tard avec le rappel, hors quota) ; rien n'est enregistré. Les recherches /scrim et /recrute déjà enregistrées (auteur, date) servent aussi à limiter chaque auteur à une recherche toutes les dix minutes par commande, et les rappels d'adhésion déjà enregistrés (auteur, cadence) à limiter chaque auteur à 5 rappels récurrents (quels que soient leur texte et leur cible), tous serveurs confondus. Ces limites reposent sur l'intérêt légitime de l'association (sécurité du service, prévention des envois abusifs au nom du bot).",
      "Par ailleurs, quand un compte lance sans en avoir le droit une commande d'adhésion réservée au staff, /ban-list, /unban ou /load-adhesion-files, son identifiant Discord est écrit dans les seuls journaux du serveur (gardés selon leur rotation automatique), au plus une ligne par compte et par commande chaque minute (le bot tient pour cela cet identifiant en mémoire une minute) : le salon de journal privé du staff n'en reçoit, au plus, qu'une mention sans identifiant, une par commande toutes les dix minutes. L'identifiant du membre du staff qui change un lien de tournoi (/set-tournoi-lien), jusqu'ici écrit dans ce salon, ne va plus que dans les journaux du serveur. Les messages du salon antérieurs à ce changement peuvent encore citer ces identifiants, jusqu'à leur suppression avec le reste du salon (un an). Rien d'autre n'est enregistré, et aucune durée de conservation ne change.",
    ],
  },
  {
    // PQ-1 (revue de sécurité) : part de demandes par réseau pour la
    // demande de code Discord (`login-code-network-targets.ts`), registre T02
    // et T17, /rgpd § journaux. Datée comme `REGISTER_UPDATED_AT` (mise en
    // ligne) : les avancer ensemble si le déploiement glisse.
    id: "2026-12-code-discord-part-par-reseau",
    publishedAt: "2026-12-09",
    title: "Code de connexion Discord : demandes par réseau et code renforcé",
    links: [
      { href: "/rgpd/registre#t02", label: "Lire la fiche T02 du registre" },
      { href: "/privacy-policy-bot", label: "Lire la politique de confidentialité du bot" },
    ],
    summary: `Pour qu'un seul appelant ne puisse pas fermer la connexion par code à tout le site, le site limite à ${MAX_LOGIN_CODE_TARGETS_PER_NETWORK} le nombre de demandes de code qu'un même réseau peut faire partir en ${LOGIN_CODE_TARGET_WINDOW_HOURS} heures (le renvoi d'un code par qui l'a demandé, ${MAX_LOGIN_CODE_RESENDS_PER_REQUEST} fois au plus par demande, ne compte pas).`,
    details: [
      `Pour cela, il garde en mémoire seulement, jamais en base ni dans un journal, le réseau de qui demande un code (l'adresse IPv4, ou le préfixe /56 en IPv6) et, pour chaque demande partie, une empreinte du tag ou identifiant Discord demandé et du jeton de défi rendu (HMAC-SHA-256 sous une clé tirée au démarrage du site, qui ne quitte pas sa mémoire), ${LOGIN_CODE_TARGET_WINDOW_HOURS} heures au plus après la première demande ; un redémarrage du site efface tout. Les plafonds de débit de cette demande se comptent désormais aussi par réseau (l'adresse IPv4, ou le préfixe /56 en IPv6) ; l'adresse IP qu'ils tiennent reste gardée seize minutes au plus, comme jusqu'ici. Base légale : l'intérêt légitime de l'association à la sécurité et à la disponibilité du service.`,
      `La même mise à jour renforce le code lui-même : il compte désormais huit caractères (chiffres et lettres) au lieu de six chiffres, et le site n'en garde qu'une empreinte HMAC-SHA-256 sous un secret du serveur, au lieu d'une empreinte simple ; la connexion par Google et par Discord ajoute une preuve PKCE (S256), dont le vérificateur, aléatoire et à usage unique, est gardé le temps de la connexion dans le cookie __Host-bg_oauth. Un plafond journalier, sur tout le site, du nombre de comptes à qui un code est envoyé ferme la connexion par code une fois atteint ; l'équipe technique est prévenue par une notification qui ne porte qu'un nombre de comptes, aucun nom. Le bot, pour sa part, ne fait pas partir plus de ${BOT_LOGIN_CODES_PER_RECIPIENT} codes par quart d'heure vers un même compte Discord : il tient pour cela en mémoire l'identifiant Discord du destinataire et l'heure de chaque envoi, jusqu'à quinze minutes après le dernier (politique de confidentialité du bot). Aucune autre donnée n'est collectée, et aucune autre durée de conservation ne change.`,
    ],
  },
  {
    // PQ-2 (audit de sécurité) : empreinte des visites en HMAC-SHA-256 (m5),
    // sel de la mesure d'audience en mémoire seulement (m17), plafonds de
    // débit étendus (m9, m10), pseudo d'emprunt plus long (m15) ; registre
    // T06, T17, T19, /rgpd. Datée comme `REGISTER_UPDATED_AT` (lendemain de la
    // mise en ligne supposée le 9 décembre) : les avancer ensemble si le
    // déploiement glisse.
    id: "2026-12-empreintes-sel-et-plafonds",
    publishedAt: "2026-12-09",
    title: "Empreintes des visites, sel de la mesure d'audience et plafonds de débit",
    links: [
      { href: "/rgpd/registre#t06", label: "Lire la fiche T06 du registre" },
      { href: "/rgpd/registre#t17", label: "Lire la fiche T17 du registre" },
      { href: "/rgpd/registre#t19", label: "Lire la fiche T19 du registre" },
    ],
    summary: "Le sel du jour de la mesure d'audience ne quitte plus la mémoire du site : il n'est plus écrit en base, donc plus dans les nouvelles copies de sauvegarde. L'empreinte des visites devient une empreinte HMAC-SHA-256, et le site plafonne davantage de routes.",
    details: [
      "Mesure d'audience détaillée (T19) : le sel tiré chaque jour pour calculer l'empreinte d'un visiteur n'est plus gardé en base mais en mémoire seulement ; il n'entre donc plus dans les copies de sauvegarde, et il est oublié le lendemain dès la journée comptée, ou plus tôt si le site redémarre (un visiteur revenu après un redémarrage peut alors compter deux fois ce jour-là). Les sels déjà en base sont effacés à la mise en ligne ; les copies de sauvegarde chiffrées faites avant peuvent encore en contenir un, avec les pages vues de ce jour-là, jusqu'à leur suppression (30 jours au plus).",
      "Compteur de visites (T06) : l'empreinte d'une visite se calcule désormais en HMAC-SHA-256 sous une clé dérivée du secret du serveur, au lieu d'une empreinte SHA-256 mêlée à ce secret ; rien d'autre n'est enregistré. Les empreintes changent donc à la mise en ligne : un visiteur déjà vu compte comme nouveau à son retour, même s'il venait déjà de compter comme nouveau après un renouvellement de ce secret.",
      "Plafonds de débit (T17) : le site plafonne aussi, en mémoire seulement, les requêtes de chaque adresse IP sur le retour d'une connexion par Google, Discord ou Battle.net (l'adresse IPv4, ou les réseaux /64, /56 et /48 en IPv6, seize minutes au plus), sur le comptage des visites (l'adresse IPv4, ou les réseaux /64, /56 et /48 en IPv6, deux minutes au plus), sur les données des pages de l'association, des bénévoles et du recrutement, la mise en avant des annonces de recrutement et les images publiées (l'adresse IPv4, ou le réseau /64 en IPv6, deux minutes au plus), les essais de réactivation d'un compte en cours de suppression, ticket par ticket (l'empreinte du ticket, seize minutes au plus ; un ticket inventé est refusé sans rien garder), et les gestes de chaque compte connecté, dont l'export de ses données, limité à trois par heure (l'identifiant du compte, une heure et une minute au plus — vingt-quatre heures et une minute pour le plafond quotidien des signalements de match, inchangé ; une minute et demie au plus après la dernière requête pour les aperçus des logos en quarantaine, réservés à la modération ; pour fermer ses autres sessions, rattacher un moyen de connexion en passant par la page de connexion de Google, Discord ou Battle.net, en retirer un ou demander la suppression du compte, aussi l'empreinte de la session qui agit, pour qu'une session volée ne puisse pas empêcher ces gestes, seize minutes au plus). Rien n'en est écrit en base ni dans un journal. Base légale : l'intérêt légitime de l'association à la sécurité et à la disponibilité du service.",
      "Le pseudo d'emprunt qui remplace celui d'un compte supprimé compte désormais dix caractères aléatoires après le nom, au lieu de six ; ceux déjà attribués ne changent pas. Aucune autre donnée n'est collectée, et aucune autre durée de conservation ne change.",
    ],
  },
  {
    id: "2026-12-purge-des-relais-du-bot",
    publishedAt: "2026-12-15",
    title: "Bot Discord : des traces de relais gardées trop longtemps sont effacées",
    links: [
      { href: "/rgpd/registre#t08", label: "Lire la fiche T08 du registre" },
      { href: "/privacy-policy-bot", label: "Lire la politique de confidentialité du bot" },
    ],
    summary: "Le bot Discord gardait, au-delà des durées annoncées, deux sortes de lignes que plus rien ne rattachait. Il les efface désormais chaque nuit, et le stock existant part à la mise en ligne (les copies de sauvegarde chiffrées faites avant le gardent 30 jours au plus, et la copie non chiffrée de la base écrite avant une restauration jusqu'à la restauration réussie suivante, au plus tard la nuit qui suit ses 30 jours).",
    details: [
      "Annonces relayées nulle part (aucun salon partenaire servi) : le bot gardait sans limite l'identifiant du message et le service visé, que la purge à 7 jours n'atteignait pas. Ils ne sont plus enregistrés pour une annonce qui n'a été relayée nulle part, et ceux déjà gardés sont effacés.",
      "Filtres de rang d'un salon pas encore relayé : quand le salon était supprimé, ou le bot retiré de son serveur, ils restaient en base. Ils partent désormais au départ du bot du serveur (un départ survenu pendant une interruption du bot ou une panne signalée par Discord est rattrapé à son redémarrage ou, au plus tard, au premier ménage de nuit sans panne qui suit), ou dans la nuit qui suit la suppression du salon — dans ces deux rattrapages, une erreur de Discord, ou plus de 1 000 salons à vérifier, reporte ce ménage aux nuits suivantes. Le filtre d'un salon qui existe toujours, et que le bot peut lire, reste jusqu'à ce que les administrateurs le changent : il peut précéder la mise en relais du salon.",
      "Rien de nouveau n'est collecté, personne d'autre ne lit ces données, et les durées annoncées ne changent pas : elles sont maintenant tenues.",
    ],
  },
];

/** Fuseau des dates de publication : celui de l'association. */
export const PRIVACY_CHANGE_TIME_ZONE = "Europe/Paris";

const PARIS_DAY = new Intl.DateTimeFormat("en-CA", {
  timeZone: PRIVACY_CHANGE_TIME_ZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

/**
 * Le jour de Paris à l'instant `now`, `AAAA-MM-JJ` — celui auquel se comparent
 * les dates de publication. Pas le jour UTC : entre minuit et deux heures, ce
 * serait encore la veille, et un changement publié « aujourd'hui » attendrait.
 */
export function privacyChangeDay(now: Date): string {
  const parts = Object.fromEntries(PARIS_DAY.formatToParts(now).map((part) => [part.type, part.value]));
  return `${parts.year}-${parts.month}-${parts.day}`;
}

/**
 * Les changements déjà publiés le jour `today` (`publishedAt <= today`), dans
 * l'ordre du registre. Une entrée datée du lendemain n'existe pas encore pour
 * les joueurs : ni modale, ni message Discord, ni date de mise à jour de
 * `/rgpd`, ni prise de connaissance enregistrée par la route.
 */
export function publishedPrivacyChanges(
  today: string,
  changes: readonly PrivacyChange[] = PRIVACY_CHANGES,
): PrivacyChange[] {
  return changes.filter((change) => change.publishedAt <= today);
}

/**
 * Les changements publiés dont un compte n'a pas encore pris connaissance, dans
 * l'ordre du registre.
 *
 * Un changement publié **avant** la création du compte le concerne ; publié le
 * jour même ou après, non — le compte s'est inscrit sous la politique déjà à
 * jour. Un changement pas encore publié (après `today`) ne concerne personne.
 * La comparaison se fait sur le **jour** (`AAAA-MM-JJ`, donc en chaînes) :
 * `created_at` arrive de MySQL en `dateStrings`, au fuseau du serveur de base
 * (hébergé en France, donc le jour de Paris ; aucun fuseau n'est posé sur le
 * pool). Sur une base en UTC, un compte né entre minuit et deux heures (Paris)
 * serait daté de la veille et verrait un changement du jour même — un
 * changement déjà en vigueur, donc sans dommage ; l'erreur inverse, taire un
 * changement dû, est impossible par ce biais.
 *
 * @param accountCreatedAt `created_at` du compte (`AAAA-MM-JJ HH:MM:SS` ou ISO),
 *   `null` si inconnu — auquel cas tout ce qui n'est pas acquitté est dû.
 * @param acknowledged Identifiants déjà acquittés par ce compte.
 * @param today Jour de Paris (`privacyChangeDay`).
 * @param facts Ce qu'on sait du compte, pour les entrées ciblées (`audience`).
 */
export function pendingPrivacyChanges(
  accountCreatedAt: string | null,
  acknowledged: Iterable<string>,
  today: string,
  changes: readonly PrivacyChange[] = PRIVACY_CHANGES,
  facts: PrivacyAccountFacts = {},
): PrivacyChange[] {
  const done = new Set(acknowledged);
  const createdDay = accountCreatedAt ? accountCreatedAt.slice(0, 10) : null;
  return publishedPrivacyChanges(today, changes).filter(
    (change) =>
      !done.has(change.id) &&
      (createdDay === null || createdDay < change.publishedAt) &&
      privacyChangeReachesAccount(change, facts),
  );
}

/** Refus d'une demande de prise de connaissance mal formée. */
export const INVALID_PRIVACY_CHANGES = "INVALID_PRIVACY_CHANGES";
/**
 * Refus d'une prise de connaissance qui nomme un changement absent du registre,
 * ou pas encore publié — qu'aucune modale n'a donc pu montrer.
 */
export const UNKNOWN_PRIVACY_CHANGE = "UNKNOWN_PRIVACY_CHANGE";

export type PrivacyAcknowledgementCheck =
  | { ok: true; ids: string[] }
  | { ok: false; error: typeof INVALID_PRIVACY_CHANGES | typeof UNKNOWN_PRIVACY_CHANGE };

/**
 * Valide les identifiants envoyés à la prise de connaissance.
 *
 * L'écran envoie **ce qu'il a montré**, jamais « tout ce qui est dû » : un
 * changement publié entre l'affichage de la modale et le clic ne doit pas être
 * acquitté par un joueur qui ne l'a pas lu. Le serveur se contente donc de
 * vérifier que chaque identifiant est publié — un identifiant inconnu ou daté
 * du futur est refusé plutôt qu'ignoré, sans quoi une faute de frappe côté
 * client enregistrerait un acquittement partiel en répondant « c'est fait ».
 *
 * @param today Jour de Paris (`privacyChangeDay`).
 */
export function checkPrivacyAcknowledgement(
  requested: unknown,
  today: string,
  changes: readonly PrivacyChange[] = PRIVACY_CHANGES,
): PrivacyAcknowledgementCheck {
  if (!Array.isArray(requested) || requested.length === 0 || requested.length > changes.length) {
    return { ok: false, error: INVALID_PRIVACY_CHANGES };
  }
  if (!requested.every((id): id is string => typeof id === "string")) {
    return { ok: false, error: INVALID_PRIVACY_CHANGES };
  }
  const known = new Set(publishedPrivacyChanges(today, changes).map((change) => change.id));
  if (!requested.every((id) => known.has(id))) {
    return { ok: false, error: UNKNOWN_PRIVACY_CHANGE };
  }
  return { ok: true, ids: [...new Set(requested)] };
}

const MONTHS = [
  "janvier",
  "février",
  "mars",
  "avril",
  "mai",
  "juin",
  "juillet",
  "août",
  "septembre",
  "octobre",
  "novembre",
  "décembre",
];

/** `2026-09-23` → `23 septembre 2026`. Écrit à la main : aucun fuseau n'entre en jeu. */
export function formatPrivacyChangeDate(day: string): string {
  const [year, month, date] = day.split("-").map(Number);
  return `${date} ${MONTHS[month - 1]} ${year}`;
}

const MONTHS_EN = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

/**
 * `formatPrivacyChangeDate` dans une langue (lot 7b-2) : le français inchangé,
 * `2026-09-23` → `September 23, 2026` en anglais.
 */
export function formatPrivacyChangeDateIn(day: string, locale: "fr" | "en"): string {
  if (locale === "fr") return formatPrivacyChangeDate(day);
  const [year, month, date] = day.split("-").map(Number);
  return `${MONTHS_EN[month - 1]} ${date}, ${year}`;
}

/** `privacyPolicyUpdatedLabel` dans une langue : « septembre 2026 » / « September 2026 ». */
export function privacyPolicyUpdatedLabelIn(
  today: string,
  locale: "fr" | "en",
  changes: readonly PrivacyChange[] = PRIVACY_CHANGES,
): string | null {
  if (locale === "fr") return privacyPolicyUpdatedLabel(today, changes);
  const last = publishedPrivacyChanges(today, changes).at(-1);
  if (!last) return null;
  const [year, month] = last.publishedAt.split("-").map(Number);
  return `${MONTHS_EN[month - 1]} ${year}`;
}

/**
 * Le mois de la dernière mise à jour de la politique, pour `/rgpd`
 * (« septembre 2026 ») — dérivé du registre, pour que la page ne puisse plus
 * annoncer une date antérieure au dernier changement présenté aux joueurs — ni
 * postérieure au jour où on la lit.
 *
 * @param today Jour de Paris (`privacyChangeDay`).
 */
export function privacyPolicyUpdatedLabel(
  today: string,
  changes: readonly PrivacyChange[] = PRIVACY_CHANGES,
): string | null {
  const last = publishedPrivacyChanges(today, changes).at(-1);
  if (!last) return null;
  const [year, month] = last.publishedAt.split("-").map(Number);
  return `${MONTHS[month - 1]} ${year}`;
}

/** Titre de la modale, qui compte les changements. */
export function privacyChangesHeading(count: number): string {
  return count <= 1
    ? "Nos règles de confidentialité ont changé"
    : `${count} changements de nos règles de confidentialité`;
}

/** Plafond d'un message privé côté bot (`MAX_MESSAGE_LENGTH`, `blueGenjiBot/src/notifications`). */
export const PRIVACY_DM_MAX_LENGTH = 1800;

/**
 * Le message privé Discord qui annonce des changements.
 *
 * Un **résumé**, pas le texte complet : le détail vit sur le site, où le
 * joueur est connecté. Aucun accord n'est demandé, ni ici ni là-bas, hors des
 * conditions d'utilisation qu'une entrée annonce à accepter (`asksTermsAcceptance`,
 * dit par le pied). Le message nomme chaque changement par son titre et son
 * résumé, puis dit où décider. Quand les résumés ne tiennent pas tous sous le
 * plafond du bot, il ne donne plus que les **titres** (`titlesOnly` du cadre) :
 * un compte en retard apprend ses changements d'un coup plutôt que deux par
 * mois. Au-delà, les derniers changements sont comptés plutôt que coupés au
 * milieu d'une phrase.
 *
 * @param changes Changements **déjà dans la langue du message**
 *   (`localizedPrivacyChanges` pour l'anglais).
 * @param siteUrl Adresse absolue du site, `null` si elle n'est pas configurée.
 * @param locale Langue du message (langue du compte destinataire).
 * @param later Changements dus au compte mais gardés pour un message suivant
 *   (`privacyChangesForOneMessage`) : seulement comptés ici, nommés au suivant.
 */
export function buildPrivacyChangesMessage(
  changes: readonly PrivacyChange[],
  siteUrl: string | null,
  locale: "fr" | "en" = "fr",
  later = 0,
): string {
  return layoutPrivacyChangesMessage(changes, siteUrl, locale, later).text;
}

/** En-tête, pied et ligne de reste d'un message privé, par langue. */
const PRIVACY_DM_FRAME: Record<
  "fr" | "en",
  {
    header: (count: number) => string;
    titlesOnly: string;
    footer: (siteUrl: string | null, asksTerms: boolean) => string;
    omitted: (count: number) => string;
  }
> = {
  fr: {
    header: (count) =>
      count > 1
        ? `🔐 **BlueGenji — ${count} changements de nos règles de confidentialité**`
        : "🔐 **BlueGenji — nos règles de confidentialité ont changé**",
    titlesOnly: "Trop de changements pour les résumer ici : voici leurs titres, le résumé de chacun t'attend sur le site.",
    footer: (siteUrl, asksTerms) =>
      `Le détail t'attend à ta prochaine visite${siteUrl ? " sur " + siteUrl : " sur le site"}. ` +
      (asksTerms ? "Seules les nouvelles conditions d'utilisation demandent ton accord, si tu ne les as pas encore acceptées ; pour le reste, aucun accord ne t'est demandé : " : "Aucun accord ne t'est demandé : ") +
      "la politique de confidentialité dit comment t'opposer à un traitement ou exercer tes autres droits. Politique complète : " +
      (siteUrl ? `${siteUrl.replace(/\/$/, "")}/rgpd` : "page « RGPD » du site") +
      ".",
    omitted: (count) => `• … et ${count} autre(s) changement(s).`,
  },
  en: {
    header: (count) =>
      count > 1
        ? `🔐 **BlueGenji — ${count} changes to our privacy rules**`
        : "🔐 **BlueGenji — our privacy rules have changed**",
    titlesOnly: "Too many changes to summarise here: here are their titles, and each one's summary awaits you on the site.",
    footer: (siteUrl, asksTerms) =>
      `The details are waiting for you on your next visit${siteUrl ? " to " + siteUrl : " to the site"}. ` +
      (asksTerms ? "Only the new terms of use need your agreement, if you haven't accepted them yet; for the rest, no consent is asked of you: " : "No consent is asked of you: ") +
      "the privacy policy explains how to object to a processing or exercise your other rights. Full policy: " +
      (siteUrl ? `${siteUrl.replace(/\/$/, "")}/en/rgpd` : "the site's “GDPR” page") +
      ".",
    omitted: (count) => `• … and ${count} other change(s).`,
  },
};

/**
 * Le message **et** le nombre de changements qu'il nomme, sortis de la même
 * mise en page : `privacyChangesForOneMessage` décide sur ce nombre, jamais en
 * cherchant un titre dans le texte, qui dépendrait du format de ligne. Résumés
 * d'abord ; titres seuls quand les résumés ne nomment pas tout **et** que les
 * titres en nomment davantage.
 */
function layoutPrivacyChangesMessage(
  changes: readonly PrivacyChange[],
  siteUrl: string | null,
  locale: "fr" | "en" = "fr",
  later = 0,
): { text: string; named: number } {
  const full = layoutPrivacyChangesLines(changes, siteUrl, locale, later, false);
  if (full.named === changes.length) return full;
  // Titres seuls seulement s'ils nomment **plus** : leur phrase d'introduction
  // peut, avec des résumés courts, en nommer moins que les résumés.
  const titles = layoutPrivacyChangesLines(changes, siteUrl, locale, later, true);
  return titles.named > full.named ? titles : full;
}

function layoutPrivacyChangesLines(
  changes: readonly PrivacyChange[],
  siteUrl: string | null,
  locale: "fr" | "en",
  later: number,
  titlesOnly: boolean,
): { text: string; named: number } {
  const frame = PRIVACY_DM_FRAME[locale];
  // L'en-tête compte aussi ce qui part plus tard : le joueur apprend combien de
  // changements l'attendent, pas seulement combien ce message en nomme.
  const header = frame.header(changes.length + later);
  // Des conditions à accepter parmi les changements dus, nommés ou seulement
  // comptés : le pied ne dit plus « aucun accord » sans exception.
  const footer = frame.footer(siteUrl, changes.some((change) => change.asksTermsAcceptance === true));
  const omittedLine = frame.omitted;
  const intro = titlesOnly ? [frame.titlesOnly] : [];
  // Titres seuls : une ligne chacun, sans ligne vide entre eux, pour en nommer plus.
  const block = (lines: string[]) => (titlesOnly && lines.length > 0 ? [lines.join("\n")] : lines);
  const assemble = (lines: string[], omitted: number) =>
    [header, ...intro, ...block(lines), ...(omitted > 0 ? [omittedLine(omitted)] : []), footer].join("\n\n");

  // Chaque changement n'est gardé que si le message **complet** — y compris la
  // mention de ceux qui ne tiendraient plus après lui — reste sous le plafond.
  const lines: string[] = [];
  for (const [index, change] of changes.entries()) {
    const head = `• **${change.title}** (${formatPrivacyChangeDateIn(change.publishedAt, locale)})`;
    const line = titlesOnly ? head : `${head} — ${change.summary}`;
    if (assemble([...lines, line], changes.length - index - 1 + later).length > PRIVACY_DM_MAX_LENGTH) {
      return { text: assemble(lines, changes.length - index + later), named: lines.length };
    }
    lines.push(line);
  }
  return { text: assemble(lines, later), named: lines.length };
}

/**
 * Les changements qu'**un** message privé peut nommer tous, dans l'ordre du
 * registre.
 *
 * Le registre entier ne tient plus sous le plafond du bot, et le repli de
 * `buildPrivacyChangesMessage` — compter ce qui ne tient pas — convient à un
 * aperçu, pas à l'envoi : le balayage réserve chaque changement **avant**
 * l'envoi, si bien qu'un changement seulement compté était marqué annoncé sans
 * que son titre ait jamais été écrit. Le balayage n'envoie donc que ce lot ; le
 * reste est compté dans ce message (`later`) et nommé au suivant.
 *
 * Le lot donne les résumés quand ils tiennent tous, sinon les titres seuls
 * (#587 : un compte en retard d'une trentaine d'entrées n'en apprenait que deux
 * par mois, et les plus récentes sortaient de la fenêtre d'annonce sans jamais
 * partir).
 *
 * Au moins un changement quand il y en a : une entrée seule tient dans un
 * message, même suivie de la ligne « … et N autre(s) » (le registre le
 * vérifie) ; sinon le lot est vide, plutôt qu'un changement réservé sans être
 * nommé.
 *
 * Des conditions d'utilisation à accepter (`asksTermsAcceptance`) sont toujours
 * du lot : son pied dit qu'elles demandent l'accord — jamais un « aucun
 * accord » sans exception alors que leur fenêtre attend sur le site, ni leur
 * annonce repoussée d'un mois. Elles gardent leur place dans l'ordre, et ce
 * qu'elles évincent est le **plus récent** des autres changements, qui a le plus
 * de fenêtre d'annonce devant lui — jamais un plus ancien, qui en sortirait
 * (revue EF-19 #501).
 */
export function privacyChangesForOneMessage(
  changes: readonly PrivacyChange[],
  siteUrl: string | null,
  english?: readonly PrivacyChange[],
): PrivacyChange[] {
  // Le lot se cherche en retirant par la fin de l'ordre de choix : l'en-tête et
  // le pied dépendent du nombre de changements, un lot plus court n'est pas
  // seulement un préfixe du message plus long. Avec `english` (les mêmes
  // changements, dans le même ordre, en anglais), le lot doit tenir **dans les
  // deux langues** : chaque compte le reçoit dans la sienne (BOT-NOTIF-LANG).
  // Un seul choix, tiré des entrées françaises, appliqué aux deux langues.
  const priority = termsFirst(changes.map((change, index) => ({ change, index })));
  const fitting = (indexes: readonly number[]): PrivacyChange[] | null => {
    const kept = new Set(indexes);
    const pick = (list: readonly PrivacyChange[]) => list.filter((_, index) => kept.has(index));
    const count = kept.size;
    const later = changes.length - count;
    const fits = layoutPrivacyChangesMessage(pick(changes), siteUrl, "fr", later).named === count;
    if (fits && (!english || layoutPrivacyChangesMessage(pick(english), siteUrl, "en", later).named === count)) {
      return pick(changes);
    }
    return null;
  };
  for (let count = priority.length; count >= 1; count -= 1) {
    const batch = fitting(priority.slice(0, count).map(({ index }) => index));
    if (batch) return batch;
  }
  // Un changement ne tient pas même seul : les autres, ensemble, peuvent tenir —
  // les nommer plutôt que tout bloquer derrière lui (le registre vérifie que
  // chacun tient ; garde-fou seulement). Le lot se recherche alors sur ceux qui
  // tiennent seuls, dans le même ordre : plusieurs à la fois, pas un par mois,
  // pour qu'aucun ne sorte de la fenêtre d'annonce sans avoir été nommé.
  // Des conditions d'utilisation qui ne tiennent pas : rien — leur acceptation
  // reste due, et le pied d'un message qui ne les nommerait pas dirait
  // qu'aucun accord n'est demandé.
  const alone = priority.filter(({ index }) => fitting([index]) !== null);
  if (alone.length < priority.length) {
    const kept = new Set(alone.map(({ index }) => index));
    if (priority.some(({ change, index }) => change.asksTermsAcceptance && !kept.has(index))) return [];
    for (let count = alone.length; count >= 1; count -= 1) {
      const batch = fitting(alone.slice(0, count).map(({ index }) => index));
      if (batch) return batch;
    }
  }
  // Pas même un changement nommé, « … et N autre(s) » compris : rien n'est
  // réservé — mieux vaut attendre qu'annoncer sans nommer.
  return [];
}

/** L'ordre de **choix** du lot : les conditions à accepter d'abord, le reste dans son ordre (tri stable). */
function termsFirst<T extends { change: PrivacyChange }>(items: readonly T[]): T[] {
  return [...items.filter(({ change }) => change.asksTermsAcceptance), ...items.filter(({ change }) => !change.asksTermsAcceptance)];
}

/**
 * Au-delà de cette ancienneté, un changement ne s'annonce plus sur Discord.
 *
 * Le message privé n'est qu'un relais : la modale présente le changement sur
 * le site, sans limite de temps. Un compte qui rattache Discord un an après un
 * changement n'a pas à recevoir une nouvelle vieille d'un an ; et la borne
 * garde la requête de balayage courte, le registre ne faisant que grandir.
 */
export const PRIVACY_DM_WINDOW_DAYS = 60;

/**
 * Délai laissé à la modale avant d'écrire sur Discord.
 *
 * Discord est le seul canal de l'association : un message de plus sur la
 * confidentialité à chaque déploiement apprend aux joueurs à rendre le bot
 * muet, et le jour où il annonce un match, personne ne le lit plus. Or la
 * modale informe déjà tout joueur qui revient sur le site — le message privé
 * ne sert qu'à celui qui ne revient pas. On lui laisse donc une semaine : un
 * joueur actif lit la modale et ne reçoit **rien**, et les changements
 * publiés en rafale pendant ce délai partent dans **un** message.
 */
export const PRIVACY_DM_SETTLE_DAYS = 7;

/**
 * Intervalle minimal entre deux messages de confidentialité à un même compte.
 *
 * Un changement publié le lendemain d'un message attend le suivant, au plus un
 * mois, et s'y ajoute ; la modale, elle, le présente dès la prochaine visite.
 * La somme avec {@link PRIVACY_DM_SETTLE_DAYS} reste sous
 * {@link PRIVACY_DM_WINDOW_DAYS}, sans quoi un changement retenu sortirait de
 * la fenêtre sans jamais avoir été annoncé.
 */
export const PRIVACY_DM_MIN_INTERVAL_DAYS = 30;

/**
 * `now − days`, au jour (`AAAA-MM-JJ`, UTC). Pas le jour de Paris de
 * `privacyChangeDay` : ces bornes ne règlent que le calendrier des messages
 * Discord (délai d'une semaine, fenêtre de 60 jours), où deux heures d'écart
 * n'ont pas d'effet ; ce qui décide si un changement est publié reste
 * `publishedPrivacyChanges`.
 */
function dayBefore(now: Date, days: number): string {
  return new Date(now.getTime() - days * 86_400_000).toISOString().slice(0, 10);
}

/** Les changements encore à annoncer sur Discord à l'instant `now`. */
export function announceablePrivacyChanges(
  now: Date,
  changes: readonly PrivacyChange[] = PRIVACY_CHANGES,
): PrivacyChange[] {
  const cutoff = dayBefore(now, PRIVACY_DM_WINDOW_DAYS);
  return changes.filter((change) => change.publishedAt >= cutoff);
}

/**
 * Les changements publiés depuis au moins {@link PRIVACY_DM_SETTLE_DAYS} jours :
 * ceux dont l'attente autorise à écrire. Un compte n'est prévenu que s'il en a
 * au moins un en souffrance — et le message porte alors **aussi** les plus
 * récents (`privacyDmBatch`).
 */
export function settledPrivacyChanges(
  now: Date,
  changes: readonly PrivacyChange[] = PRIVACY_CHANGES,
): PrivacyChange[] {
  const cutoff = dayBefore(now, PRIVACY_DM_SETTLE_DAYS);
  return changes.filter((change) => change.publishedAt <= cutoff);
}

/**
 * Ce qu'un compte doit recevoir maintenant : **tous** ses changements dus dès
 * que l'un d'eux a passé le délai de la modale, rien sinon.
 *
 * Tout ou rien, et c'est ce qui regroupe : attendre que chaque changement ait
 * son propre délai enverrait un message par jour de publication. Un joueur qui
 * n'a pas ouvert le site depuis une semaine ne l'ouvrira pas davantage pour le
 * changement d'hier, autant qu'il l'apprenne dans le même message.
 *
 * L'intervalle entre deux messages ({@link PRIVACY_DM_MIN_INTERVAL_DAYS}) se
 * juge en base, sur la date des annonces déjà faites : le balayage doit écarter
 * ces comptes **avant** sa limite de lot, sous peine de ne plus voir les autres.
 *
 * @param due Changements dus au compte (`pendingPrivacyChanges`, déjà annoncés exclus).
 */
export function privacyDmBatch(due: readonly PrivacyChange[], now: Date): PrivacyChange[] {
  const cutoff = dayBefore(now, PRIVACY_DM_SETTLE_DAYS);
  return due.some((change) => change.publishedAt <= cutoff) ? [...due] : [];
}
