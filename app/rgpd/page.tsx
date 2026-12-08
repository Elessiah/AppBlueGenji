import type { Metadata } from "next";
import { PLANNING_HISTORY_WEEKS, PLANNING_RETENTION_DAYS } from "@/lib/shared/planning";
import type { ReactNode } from "react";
import Link from "next/link";
import { ACCOUNT_REACTIVATION_DAYS, REACTIVATION_TICKET_MINUTES } from "@/lib/shared/account-deletion";
import { CyberButton } from "@/components/cyber";
import { pageMetadata } from "@/lib/shared/page-metadata";
import { PublicPageShell } from "@/components/cyber/landing/PublicPageShell";
import {
  DONNEES_PROFIL,
  DONNEE_CONNEXIONS,
  DONNEE_SAUVEGARDES,
  DONNEE_TOURNOIS,
  DROITS,
  groupedExtraBases,
} from "@/lib/shared/rgpd-policy";
import {
  ASSOCIATION_NAME,
  ASSOCIATION_SEAT,
  DATA_CONTACT_LABEL,
  DATA_CONTACT_NAME,
  DATA_CONTACT_ROLE,
  REPORT_FORM_NAME,
} from "@/lib/shared/legal-contact";
import {
  ASSOCIATION_EMAIL_ENCODED,
  ASSOCIATION_PHONE_ENCODED,
  DATA_CONTACT_EMAIL_ENCODED,
  DATA_CONTACT_PHONE_ENCODED,
} from "@/lib/shared/obfuscated-contact";
import { ProtectedContact } from "@/components/ui/protected-contact";
import { ReportProblemButton } from "@/components/reports/ReportProblemButton";
import { getCurrentUser } from "@/lib/server/auth";
import {
  ACCOUNT_DELETION_JOURNAL_RETENTION_DAYS,
  BACKUP_RETENTION_DAYS,
} from "@/lib/shared/account-deletion-journal";
import { CONNECTION_LOG_RETENTION_DAYS } from "@/lib/shared/connection-logs";
import {
  VOICE_BOT_ABANDONED_MAX_HOURS,
  VOICE_BOT_RECREATE_MAX,
  VOICE_BOT_RECREATE_WINDOW_MINUTES,
  VOICE_BOT_RELEASED_MAX_HOURS,
  VOICE_BOT_SWEEP_MINUTES,
  VOICE_BOT_UNRELEASED_MAX_HOURS,
  VOICE_CHANNEL_CAPACITY,
  VOICE_CHANNEL_LEAD_MINUTES,
  VOICE_CHANNEL_LATE_HOURS,
  VOICE_ROW_RETENTION_DAYS,
} from "@/lib/shared/match-voice";
import {
  ALL_TRANSFER_RECIPIENTS,
  HETZNER_BACKUP_FRAMEWORK,
  SPICEWORKS_PROCESSOR_FRAMEWORK,
  SPICEWORKS_SCC_FALLBACK,
  PROCESSING_ACTIVITIES,
  REGISTER_SCOPE_DETAIL,
  REGISTER_SCOPE,
  SUPPORT_TICKET_RETENTION_MONTHS,
  WEB_ACCESS_LOG_RETENTION_DAYS,
  transferBasis,
} from "@/lib/shared/processing-register";
import { WEB_ACCESS_LOG_FIELDS } from "@/lib/shared/legal-durations";
import {
  privacyChangeDay,
  privacyPolicyUpdatedLabel,
  privacyPolicyUpdatedLabelIn,
  isPrivacyPolicyVersion,
  publishedPrivacyChanges,
  type PrivacyChange,
} from "@/lib/shared/privacy-changes";
import { localizedPrivacyChanges } from "@/lib/shared/privacy-changes-en";
import { messagesFor } from "@/lib/server/i18n-messages";
import { requestLocale } from "@/lib/server/request-locale";
import { RgpdEn } from "./RgpdEn";
import { DM_TEST_HOURLY_LIMIT } from "@/lib/shared/discord-dm-test";
import { STAFF_MESSAGE_SENDS_PER_WINDOW, STAFF_MESSAGE_WINDOW_MINUTES } from "@/lib/shared/tournament-staff-message";
import { PLAYER_VIEW_MAX_HOURS } from "@/lib/shared/player-view";
import {
  MODERATION_SUPPORT_PORTAL_URL,
  NOTIFIER_FOLLOW_UP,
  REPORT_RETENTION_DAYS_AFTER_RESOLUTION,
  REPORT_TARGET_NOTICE_COOLDOWN_HOURS,
  copyrightNoticeElementsText,
} from "@/lib/shared/content-reports";
import { LOGO_QUARANTINE_MONTHS } from "@/lib/shared/logo-quarantine";
import { STREAM_NOTICE_SERVICE, STREAM_NOTICE_SHOWN } from "@/lib/shared/stream-notice";
import { SUSPENSION_RETENTION_MONTHS } from "@/lib/shared/account-suspension";
import { SITE_MINIMUM_AGE, TERMS_PATH } from "@/lib/shared/terms-of-use";
import { PUSH_SUBSCRIPTION_RETENTION_DAYS } from "@/lib/shared/push-notifications";
import {
  AUDIENCE_OPT_OUT_MAX_AGE_DAYS,
  SITE_VISITOR_RETENTION_MONTHS,
  SITE_VISIT_DETAIL_RETENTION_DAYS,
  SITE_VISIT_WINDOW_MINUTES,
  audienceOptOutFromHeaders,
} from "@/lib/shared/site-visits";
import { headers } from "next/headers";
import { AudienceOptOutControl } from "@/components/privacy/AudienceOptOutControl";
import { AUDIENCE_MAX_ENGAGED_MINUTES, AUDIENCE_MIN_VISITORS, AUDIENCE_PAGE_PATH, AUDIENCE_RAW_RETENTION_MONTHS } from "@/lib/shared/audience";
import {
  TEAM_INVITE_NOTICE_COOLDOWN_HOURS,
  TEAM_INVITE_NOTICES_DAILY_CAP,
  TEAM_INVITE_NOTICES_PER_PLAYER_CAP,
  TEAM_NOTICE_DMS_HOURLY_CAP,
} from "@/lib/shared/team-invite-notice";
import {
  GETI_ALERT_COOLDOWN_MINUTES,
  GETI_ALERT_HIT_RETENTION_DAYS,
  GETI_ALERT_MAX_PER_USER,
} from "@/lib/shared/geti/alerts";
import { GETI_RETENTION_DAYS, GETI_RETENTION_MAX_DAYS } from "@/lib/shared/geti/ingest";
import { LOGIN_CODE_TARGET_WINDOW_HOURS, MAX_LOGIN_CODE_RESENDS_PER_REQUEST, MAX_LOGIN_CODE_TARGETS_PER_NETWORK } from "@/lib/shared/discord-code";
import { ExtraScopes } from "./ExtraScopes";
import styles from "./page.module.css";

/**
 * Une langue par adresse (lot 7b-2) : `/rgpd` en français, le texte qui fait
 * foi ; `/en/rgpd` sa traduction (`RgpdEn`).
 */
export async function generateMetadata(): Promise<Metadata> {
  const locale = await requestLocale();
  const meta = messagesFor(locale).legal.pages.privacy;
  return pageMetadata({
    title: meta.title,
    description: meta.description,
    path: "/rgpd",
    shareCard: "privacy",
    locale,
  });
}

/** Intitulés des colonnes du tableau des données, repris par chaque fiche mobile. */
const DATA_COLUMNS = ["Donnée", "Finalité", "Base légale", "Conservation"] as const;

/**
 * Cellule du tableau des données. Son intitulé n'est affiché qu'en fiche
 * (sous 640 px) et reste masqué des technologies d'assistance, qui lisent
 * déjà l'en-tête de colonne.
 */
function DataCell({ column, children }: Readonly<{ column: 0 | 1 | 2 | 3; children: ReactNode }>) {
  return (
    <td role="cell">{/* NOSONAR S6843 — cellule de tableau de données, non de grille : `display: block` retire la sémantique */}
      <span className={styles.cellLabel} aria-hidden="true">
        {DATA_COLUMNS[column]}
      </span>
      {children}
    </td>
  );
}

/** `2026-09-23` → `23/09/2026`. */
function frenchDay(iso: string): string {
  const [y, m, d] = iso.split("-");
  return `${d}/${m}/${y}`;
}

export default async function RgpdPage() {
  const locale = await requestLocale();
  // Le formulaire laisse un membre connecté désigner son compte ; un visiteur
  // l'ouvre aussi, sans cela.
  const user = await getCurrentUser().catch(() => null);
  // État de l'opposition à la mesure d'audience, lu sur la requête (GPC, DNT,
  // cookie du choix) pour que la phrase soit juste dès le premier affichage.
  const audienceOptOut = audienceOptOutFromHeaders(await headers());
  // La date suit le dernier changement présenté aux joueurs
  // (`lib/shared/privacy-changes.ts`) : écrite à la main, elle restait en juin
  // pendant que la politique changeait.
  const today = privacyChangeDay(new Date());
  // L'historique des versions : chaque changement publié, présenté aux joueurs
  // à sa date. « Applicable depuis la création de la plateforme » disait le
  // contraire d'une politique qui a changé plusieurs fois.
  // Un avis personnel (`GOOGLE_LINKED`) n'est pas une version de la politique :
  // il ne paraît pas dans l'historique public, ni dans la date qui le coiffe —
  // les deux lisent la même liste. Une entrée seulement *annoncée* à une partie
  // des comptes (`LIVE_STAFF`) y paraît (`isPrivacyPolicyVersion`).
  const history = publishedPrivacyChanges(today).filter(isPrivacyPolicyVersion);
  if (locale === "en") {
    return (
      <PublicPageShell>
        <RgpdEn
          authenticated={Boolean(user)}
          audienceOptOut={audienceOptOut}
          updatedLabel={privacyPolicyUpdatedLabelIn(today, "en", history) ?? "September 2026"}
          history={localizedPrivacyChanges(history, "en")}
        />
      </PublicPageShell>
    );
  }
  const updatedLabel = privacyPolicyUpdatedLabel(today, history) ?? "septembre 2026";
  return (
    <PublicPageShell>
      <RgpdFr user={user} audienceOptOut={audienceOptOut} updatedLabel={updatedLabel} history={history} />
    </PublicPageShell>
  );
}

/**
 * La politique en français, qui fait foi : inchangée par le lot 7b-2, à
 * l'octet près (`tests/app/site-legal-i18n.test.tsx`).
 */
function RgpdFr({
  user,
  audienceOptOut,
  updatedLabel,
  history,
}: Readonly<{
  user: unknown;
  audienceOptOut: ReturnType<typeof audienceOptOutFromHeaders>;
  updatedLabel: string;
  history: readonly PrivacyChange[];
}>) {
  return (
    <>
      {/* HERO */}
      <section className={`${styles.section} ${styles.heroSection}`}>
        <div className="fabric" />
        <span className="eyebrow">PROTECTION DES DONNÉES · RGPD</span>
        <h1 className="display" style={{ marginTop: 16, maxWidth: 600 }}>
          Politique de<br /><span className="text-gradient">confidentialité</span>
        </h1>
        <p style={{ marginTop: 20, fontSize: 15, color: "var(--ink-mute)", lineHeight: 1.7, maxWidth: 560 }}>
          BlueGenji ne collecte que les données nécessaires au fonctionnement de la
          plateforme et à la mesure de sa fréquentation. Aucune revente de données, aucun traceur publicitaire, aucun
          outil d&apos;analyse tiers, aucune publicité ciblée. La fréquentation du site est
          mesurée par le site lui-même : voir{" "}
          <Link href="#audience">Mesure d&apos;audience</Link>.
        </p>
      </section>

      {/* SECTION 01 — RESPONSABLE */}
      <section className={styles.section}>
        <header className={styles.head}>
          <div>
            <span className="eyebrow">SECTION 01</span>
            <h2 className={styles.sectionTitle}>Responsable du traitement</h2>
          </div>
          <span className={styles.meta}>QUI TRAITE VOS DONNÉES</span>
        </header>
        <div className={styles.prose}>
          <p>
            L&apos;association <strong>{ASSOCIATION_NAME}</strong> — association loi 1901, siège
            social : {ASSOCIATION_SEAT}.
          </p>
          <p>
            Courriel :{" "}
            <ProtectedContact encoded={ASSOCIATION_EMAIL_ENCODED} kind="email" owner="de l'association" />
            {" · "}Téléphone :{" "}
            <ProtectedContact encoded={ASSOCIATION_PHONE_ENCODED} kind="phone" owner="de l'association" />
          </p>
          <p>
            {DATA_CONTACT_LABEL} : <strong>{DATA_CONTACT_NAME}</strong>, {DATA_CONTACT_ROLE}.
            Courriel :{" "}
            <ProtectedContact encoded={DATA_CONTACT_EMAIL_ENCODED} kind="email" owner={`de ${DATA_CONTACT_NAME}`} />
            {" · "}Téléphone :{" "}
            <ProtectedContact encoded={DATA_CONTACT_PHONE_ENCODED} kind="phone" owner={`de ${DATA_CONTACT_NAME}`} />
          </p>
          <p>
            Il n&apos;est pas délégué à la protection des données au sens de l&apos;article 37 du
            RGPD : l&apos;association reste responsable du traitement. Vous pouvez aussi faire
            une demande par les moyens indiqués en section&nbsp;11.
          </p>
        </div>
      </section>

      {/* SECTION 02 — DONNÉES COLLECTÉES */}
      <section id="donnees-collectees" className={styles.section}>
        <header className={styles.head}>
          <div>
            <span className="eyebrow">SECTION 02</span>
            <h2 className={styles.sectionTitle}>Données collectées</h2>
          </div>
          <span className={styles.meta}>CE QUE NOUS STOCKONS</span>
        </header>
        <div className={styles.prose}>
          <p>
            Le compte joueur ne demande aucun nom réel, aucun numéro de téléphone, aucune
            adresse postale : il repose sur des pseudonymes de jeu. Trois exceptions, hors du
            compte : un signalement de droit d&apos;auteur indique le nom de son auteur ; une
            demande relative à vos données envoyée par courriel ou par téléphone porte
            l&apos;adresse ou le numéro de son expéditeur, et souvent son nom ; et les membres
            du bureau et les bénévoles présentés sur le site y figurent sous leur nom, avec leur
            accord (registre, T07 et T11).
            Google transmet le nom de votre compte avec votre photo : depuis le 30 septembre
            2026, il n&apos;est ni repris ni conservé, un compte créé par Google reçoit un
            pseudo neutre que vous remplacez dans Mon profil, et la photo copiée depuis
            Google ou Discord reste masquée tant que vous ne choisissez pas de l&apos;afficher.
            Un compte créé par Google avant cette date a pu recevoir le nom de ce compte
            pour pseudo, et sa photo Google a pu être copiée et affichée : rien n&apos;y a
            été changé d&apos;office. Chaque compte relié à Google et créé avant cette date
            en est informé une fois à sa prochaine visite, et peut changer son pseudo et
            sa photo, ou masquer celle-ci, dans Mon profil.
          </p>
          <p>
            <strong>Données obligatoires et facultatives.</strong> Un compte n&apos;a besoin,
            pour exister, que d&apos;un moyen de connexion — l&apos;identifiant Google, Discord
            ou Blizzard du fournisseur choisi — et d&apos;un pseudo site, attribué d&apos;office à
            la création. Il garde aussi une langue, français ou anglais (le français par défaut),
            posée à la connexion ou choisie dans Mon profil, qui sert à vous écrire vos
            notifications push et les messages privés Discord du site (les messages des salons Discord
            restent en français) : elle n&apos;est pas
            facultative, mais vous la changez dans Mon profil (jusqu&apos;à votre prochaine connexion
            faite dans l&apos;autre langue). Sans moyen de connexion, aucun compte ne peut être créé : les pages
            publiques restent lisibles, mais on ne peut ni rejoindre une équipe ni
            s&apos;inscrire à un tournoi. Le fournisseur transmet en outre ce que le tableau
            décrit pour lui, qui vient avec la connexion : le pseudo Discord par Discord, le
            BattleTag par Blizzard (tenu à jour à chaque connexion tant que le compte
            Battle.net est rattaché ; s&apos;il n&apos;en donne aucun, le BattleTag saisi à la main reste,
            sans être tenu pour vérifié — pour un Battle.net déjà rattaché avec un BattleTag avant ce changement (31 octobre 2026), à partir de votre prochaine connexion par Battle.net), la photo par Google ou Discord (copiée, et masquée
            tant que vous ne l&apos;affichez pas). Ce que vous renseignez vous-même (pseudos de jeu
            saisis, certification du tag Discord, avatar téléversé, majorité) est facultatif,
            et le compte fonctionne sans, à trois limites près : un tournoi peut exiger, pour s&apos;y inscrire, un tag Discord certifié ou un
            compte Battle.net rattaché, et un membre du staff de diffusion ne peut
            s&apos;inscrire comme caster d&apos;un match sans tag Discord certifié ni, dans un match Overwatch, de compte Battle.net rattaché (un BattleTag tiré de ce compte Battle.net, pas saisi à la main) ; sans tag Discord certifié, enfin,
            aucun message privé Discord de match ne vous est envoyé.
          </p>
          <p id="donnees-salons-vocaux">
            <strong>Salons vocaux d&apos;équipe.</strong> Dans un tournoi qui a cette option, le bot Discord de
            l&apos;association ouvre un salon vocal à chaque équipe d&apos;un match ; le site n&apos;enregistre jamais qui s&apos;y trouve
            (seul le vidage d&apos;un salon par l&apos;arbitrage peut nommer son auteur, dans les journaux du serveur). Ce qu&apos;il garde, ce que le bot tient en mémoire et pour combien de temps : paragraphe{" "}
            <a href="#salons-vocaux">« Salons vocaux d&apos;équipe »</a>.
          </p>
          <p id="annonces-geti">
            <strong>Annonces de recrutement Overwatch.</strong> Le site recopie, pour les réunir sur une page de
            recherche, les annonces publiques des salons d&apos;annonces du serveur Discord de l&apos;association
            (recherche de joueur, d&apos;équipe, de remplaçant, de staff, de scrim, de cast) : celles qu&apos;un membre y
            écrit, et celles que GETI Bot — le bot d&apos;un réseau tiers d&apos;annonces, qui diffuse chaque annonce à tous les
            serveurs Discord abonnés — y relaie. Sont gardés le texte de l&apos;annonce, le pseudo et l&apos;identifiant
            Discord de son auteur, le serveur d&apos;origine d&apos;une annonce relayée, les dates et les critères lus
            automatiquement dans le texte (rang, niveau de division, rôle, région, plateforme, langue, disponibilités et dates visées, âge minimal annoncé, nom d&apos;équipe, annonce close), ainsi que le message tel que le bot l&apos;a transmis (pour refaire cette lecture quand elle s&apos;améliore), sans lien avec un
            compte du site — que l&apos;auteur en ait un ou non. Une recherche de scrim est gardée{" "}
            {GETI_RETENTION_DAYS.lfs} jours après sa publication dans le salon de l&apos;association (pour une annonce
            relayée, celle de son relais), les autres annonces {GETI_RETENTION_DAYS.lfp} jours. Supprimer l&apos;annonce du
            salon la retire du site aussitôt, la modifier remplace l&apos;ancienne version — pour une annonce relayée, quand
            GETI Bot supprime ou modifie son relais, ce que l&apos;association ne maîtrise pas. Une suppression faite
            pendant un arrêt du bot n&apos;est vue qu&apos;à sa relecture suivante des salons, dans la limite des 5 000 derniers
            messages de chaque salon, de même qu&apos;un message effacé par le bannissement de son auteur du serveur
            Discord, dont Discord ne prévient pas le bot ; à défaut, ou si le salon est supprimé ou fermé au bot, l&apos;annonce part au terme de sa garde (une copie de
            sauvegarde chiffrée peut garder l&apos;annonce retirée ou son ancienne version {BACKUP_RETENTION_DAYS} jours au
            plus). Le texte d&apos;une annonce peut citer d&apos;autres personnes (coéquipier, contact) : elles peuvent, comme
            lui, exercer leurs droits sur l&apos;annonce qui les cite et en obtenir le retrait. Base : l&apos;intérêt légitime de l&apos;association (aider joueurs et équipes à se
            trouver), pour des annonces déjà publiques ; leur auteur — y compris celui d&apos;une annonce relayée depuis un
            autre serveur, qui ne peut pas la supprimer ici — peut s&apos;y opposer et en demander le retrait (voir{" "}
            <a href="#exercer-vos-droits">« Exercer vos droits »</a>) : ses annonces sont alors retirées et ne sont plus recopiées, l&apos;association ne gardant pour cela que l&apos;identifiant Discord de l&apos;auteur (ou celui de l&apos;annonce visée), tant que l&apos;opposition tient ({GETI_RETENTION_MAX_DAYS} jours pour une seule annonce). Registre des traitements : fiche T21.
          </p>
          <p id="alertes-geti">
            <strong>Alertes d&apos;annonces.</strong> Sur la page des annonces, un compte connecté peut créer des alertes
            ({GETI_ALERT_MAX_PER_USER} au plus) : le site garde la catégorie et les filtres choisis, un nom facultatif,
            l&apos;état de l&apos;alerte (active ou en pause — une alerte en pause est gardée sans prévenir), sa date de
            création et celle de la dernière notification, et une trace technique des annonces déjà signalées par chaque
            alerte (l&apos;identifiant du message Discord), pour qu&apos;une alerte ne prévienne pas deux fois de la même
            annonce tant que celle-ci reste sur le site. Quand une nouvelle annonce correspond, le compte est prévenu par notification push sur ses appareils
            abonnés et, si son compte Discord est certifié, par message privé Discord remis par le bot de l&apos;association —
            au plus une fois toutes les {GETI_ALERT_COOLDOWN_MINUTES} minutes par alerte, sans pseudo ni texte de
            l&apos;annonce : le nom de l&apos;alerte et un lien vers la page filtrée comme elle (le lien reprend donc ses
            filtres), ouverte sur l&apos;annonce signalée. Sa propre annonce ne le prévient pas quand elle porte
            l&apos;identifiant Discord de son auteur (l&apos;identifiant Discord lié au compte y est comparé, sans rien garder
            de plus). Un compte suspendu garde ses alertes mais n&apos;est plus prévenu. Le sujet « Alertes d&apos;annonces
            GETI » de « Mon profil » coupe les deux. Une alerte est gardée jusqu&apos;à sa suppression par le compte ;
            l&apos;effacement du compte emporte toutes ses alertes. La trace d&apos;une annonce déjà signalée part avec
            l&apos;annonce dès qu&apos;elle quitte le site (par exemple supprimée ou vidée de son texte, retirée sur opposition
            ou au terme de sa garde) — une annonce qui revient ensuite compte comme nouvelle, et peut donc prévenir de nouveau —, au plus tard au bout de{" "}
            {GETI_ALERT_HIT_RETENTION_DAYS} jours. Les alertes et leurs traces figurent dans l&apos;export des données du
            compte. Base : l&apos;exécution du service demandé par le compte. Registre des traitements : fiche T22.
          </p>
          <p id="age-minimum">
            <strong>Âge minimum.</strong> Il faut avoir au moins {SITE_MINIMUM_AGE} ans pour
            créer un compte (<Link href={`${TERMS_PATH}#compte`}>conditions d&apos;utilisation</Link>).
            C&apos;est un choix de l&apos;association : il reprend
            le seuil en dessous duquel un mineur ne peut consentir seul à un traitement fondé sur
            son consentement pour un service en ligne (article 45 de la loi Informatique et
            Libertés), ce qui est le cas des données de profil facultatives ; le compte
            lui-même repose sur l&apos;exécution des conditions d&apos;utilisation. Le site ne
            demande pas de date de naissance et ne vérifie pas l&apos;âge ; la majorité,
            facultative, reste une simple déclaration. L&apos;adhésion à l&apos;association, distincte du
            compte, obéit à la condition d&apos;âge de ses statuts.
          </p>
        </div>
        {/* Sous 640 px, chaque ligne devient une fiche : les cellules s'empilent
            et portent leur intitulé (`DataCell`), rien n'est masqué et la page
            ne défile plus en largeur. Les rôles explicites gardent la sémantique
            de tableau que `display: block` retire dans certains navigateurs. */}
        <table role="table" className={styles.dataTable} style={{ marginTop: 24 }}>
          <thead role="rowgroup">{/* NOSONAR S6822 — `display: block` retire la sémantique de tableau, voir plus haut */}
            <tr role="row">
              {DATA_COLUMNS.map((column) => (
                <th key={column} role="columnheader" scope="col">
                  {column}
                </th>
              ))}
            </tr>
          </thead>
          <tbody role="rowgroup">{/* NOSONAR S6822 — `display: block` retire la sémantique de tableau, voir plus haut */}
            {DONNEES_PROFIL.map((d) => (
              <tr key={d.donnee} role="row">
                <DataCell column={0}>{d.donnee}</DataCell>
                <DataCell column={1}>{d.finalite}</DataCell>
                <DataCell column={2}>
                  <span className={styles.badge}>{d.base}</span>
                  {/* Portées qui se suivent sous la même base : une seule pastille (`groupedExtraBases`). */}
                  {groupedExtraBases(d.extraBases).map((group) => (
                    <div key={group.scopes.join("|")} className={styles.extraBase}>
                      {/* Même base que la principale (pseudo dans #live) : pas de second badge identique, mais
                          « y compris » — seule sous le badge, la portée semblerait restreindre la base principale. */}
                      {group.base === d.base ? "y compris : " : <><span className={styles.badge}>{group.base}</span> </>}
                      <ExtraScopes scopes={group.scopes} />
                    </div>
                  ))}
                </DataCell>
                <DataCell column={3}>{d.duree}</DataCell>
              </tr>
            ))}
            <tr role="row">
              <DataCell column={0}>{DONNEE_TOURNOIS.donnee}</DataCell>
              <DataCell column={1}>{DONNEE_TOURNOIS.finalite}</DataCell>
              <DataCell column={2}>
                <span className={`${styles.badge} ${styles.badgeAccent}`}>{DONNEE_TOURNOIS.base}</span>
              </DataCell>
              <DataCell column={3}>{DONNEE_TOURNOIS.duree}</DataCell>
            </tr>
            <tr role="row">
              <DataCell column={0}>{DONNEE_SAUVEGARDES.donnee}</DataCell>
              <DataCell column={1}>{DONNEE_SAUVEGARDES.finalite}</DataCell>
              <DataCell column={2}>
                <span className={`${styles.badge} ${styles.badgeAccent}`}>{DONNEE_SAUVEGARDES.base}</span>
              </DataCell>
              <DataCell column={3}>{DONNEE_SAUVEGARDES.duree} **</DataCell>
            </tr>
            <tr role="row">
              <DataCell column={0}>{DONNEE_CONNEXIONS.donnee}</DataCell>
              <DataCell column={1}>{DONNEE_CONNEXIONS.finalite}</DataCell>
              <DataCell column={2}>
                <span className={`${styles.badge} ${styles.badgeAccent}`}>{DONNEE_CONNEXIONS.base}</span>
              </DataCell>
              <DataCell column={3}>{DONNEE_CONNEXIONS.duree} ***</DataCell>
            </tr>
          </tbody>
        </table>
        <p id="effacement-complet" style={{ marginTop: 16, fontSize: 13, color: "var(--ink-dim)", fontFamily: "var(--font-mono)", letterSpacing: "0.03em" }}>
          * Un compte qui n'a joué aucun match, n'est engagé dans aucun tournoi individuel commencé et n'a organisé aucun tournoi que personne au staff n'a pu reprendre est{" "}
          <strong>entièrement effacé</strong> au terme des {ACCOUNT_REACTIVATION_DAYS} jours qui suivent sa demande de suppression, hors données de connexion (***) ;
          ses inscriptions à des tournois individuels pas encore commencés sont retirées dès la demande.
          Sinon, au même terme, ses données de profil sont effacées et son pseudo remplacé par un
          pseudo d'emprunt. Les sessions
          (cookie <code>__Host-bg_session</code>) expirent 30 jours après la connexion.
        </p>
        <p style={{ marginTop: 8, fontSize: 13, color: "var(--ink-dim)", fontFamily: "var(--font-mono)", letterSpacing: "0.03em" }}>
          ** Une donnée supprimée subsiste jusqu'à {BACKUP_RETENTION_DAYS} jours dans les copies
          de sauvegarde chiffrées, qu'on ne peut pas modifier une à une. Si l'une d'elles devait
          être restaurée, les <strong>suppressions de compte</strong> intervenues depuis sont
          réappliquées avant la remise en service ; les autres effacements postérieurs à
          l'archive (un tag ou un BattleTag retiré, un moyen de connexion détaché, un réglage de
          visibilité ou de notification modifié, un signalement purgé, une opposition à la recopie des annonces de recrutement…) ne le sont pas, et
          reviendraient avec elle. Les images téléversées (avatar, logo) sont retirées de la sauvegarde dans
          l'heure.
        </p>
        <p id="donnees-connexion" style={{ marginTop: 8, fontSize: 13, color: "var(--ink-dim)", fontFamily: "var(--font-mono)", letterSpacing: "0.03em" }}>
          *** À chaque connexion, le site note l&apos;adresse IP retenue par son serveur mandataire, la
          date et l&apos;heure, et le moyen de connexion utilisé. Ces données sont gardées{" "}
          {CONNECTION_LOG_RETENTION_DAYS} jours, <strong>même après la suppression du compte</strong>,
          puis effacées : l&apos;association les conserve en tant qu&apos;hébergeur des contenus que
          ses membres publient (logos, avatars, noms d&apos;équipe). Aucun écran du site ne les
          affiche ; elles ne sont communiquées qu&apos;à une autorité judiciaire qui les requiert.
          Vous les retrouvez dans l&apos;export de vos données tant que votre compte existe. Seules
          les ouvertures de session sont consignées : ni le port source de la connexion, ni la
          création ou la modification d&apos;un contenu. Les informations fournies à la création
          du compte (pseudo, identifiants de fournisseur) partent avec lui ; hors ce journal, seul le compte
          anonymisé (pseudo d&apos;emprunt) survit, avec son historique de tournois et d&apos;équipes, s&apos;il en a un — sous réserve des
          copies de sauvegarde chiffrées (**), qui s&apos;effacent d&apos;elles-mêmes au bout de{" "}
          {BACKUP_RETENTION_DAYS} jours, et de la mention de la suppression au journal qui la rejoue
          après une restauration (numéro et date de création du compte,{" "}
          {ACCOUNT_DELETION_JOURNAL_RETENTION_DAYS} jours), et des signalements que vous avez
          envoyés, détachés de votre compte mais gardés jusqu&apos;à leur propre échéance (section{" "}
          <a href="#signalements">« Signalements »</a>), et des annonces #live d&apos;un tournoi
          individuel, qui gardent votre pseudo dans le salon Discord jusqu&apos;à leur suppression sur
          demande, et de l&apos;alerte de modération d&apos;une telle annonce bloquée ou signalée par AutoMod, qui garde votre pseudo — le staff est averti de votre demande sans que vous soyez nommé, et les modérateurs suppriment à la main les alertes qu&apos;ils parviennent à identifier, sans garantie de toutes les retrouver (<a href="#retransmission">« Retransmission des matchs »</a>) ; pour un membre du staff, ses gestes
          d&apos;arbitrage et les rôles de plateforme qu&apos;il a attribués ou retirés, et, pour un administrateur, ses incarnations d&apos;un rôle (et, avant l&apos;arrivée d&apos;« Incarner un rôle », pour tout titulaire d&apos;un rôle de plateforme, développeur compris, ses bascules vers et depuis la vue joueur), restent nommés dans les journaux du serveur, selon leur rotation
          (<Link href="/rgpd/registre#t05">registre, T05</Link>). Le serveur web
          garde en outre, {WEB_ACCESS_LOG_RETENTION_DAYS} jours au plus, un journal technique de
          chaque requête ({WEB_ACCESS_LOG_FIELDS}), pour sa sécurité (<Link href="/rgpd/registre#t17">registre,
          T17</Link>).
          Le site garde aussi, en mémoire seulement, jamais en base ni dans un journal, l&apos;adresse IP
          de qui appelle ses routes ouvertes sans compte ou avant la connexion (données de la page
          d&apos;accueil et des pages de l&apos;association, des bénévoles et du recrutement, page du bot et son direct, rapports de sécurité du navigateur, signalement sans
          compte, code de connexion Discord, retour d&apos;une connexion par Google, Discord ou Battle.net — pour ce
          retour, ses réseaux IPv6 /64, /56 et /48 —, compteur de visites — pour ce compteur, ses réseaux IPv6 /64, /56 et /48 —, mise en avant des annonces de recrutement, images publiées, envoi des statistiques de fréquentation détaillées — pour cet envoi, aussi ses réseaux
          IPv6 /64 et /48 et un condensé court du navigateur), pour en plafonner les requêtes : deux minutes au plus
          après sa dernière requête, trente et une minutes pour un signalement sans compte, seize pour
          un code Discord et le retour d&apos;une connexion par fournisseur (et, pour qu&apos;un même réseau — adresse IPv4, ou préfixe /56 en IPv6 — ne fasse partir que {MAX_LOGIN_CODE_TARGETS_PER_NETWORK} demandes de code au
          plus par période de {LOGIN_CODE_TARGET_WINDOW_HOURS} heures, sans compter les renvois d&apos;un code par qui l&apos;a demandé, {MAX_LOGIN_CODE_RESENDS_PER_REQUEST} au plus par demande, ce réseau et une empreinte de chaque tag ou identifiant Discord demandé et du jeton rendu, {LOGIN_CODE_TARGET_WINDOW_HOURS} heures au plus après la première demande), et en outre tant que le direct de la page du bot reste ouvert (même
          registre, T17). Il plafonne de même les gestes de chaque compte connecté (dont l&apos;export
          de ses données, trois par heure), avec l&apos;identifiant du compte gardé en mémoire seulement
          — et, pour fermer ses autres sessions, rattacher un moyen de connexion en passant par la page de connexion de Google, Discord ou Battle.net, en retirer un ou demander la
          suppression du compte, l&apos;empreinte de la session qui agit, pour qu&apos;une session volée ne
          puisse pas empêcher ces gestes ; pour la réactivation d&apos;un compte en cours de suppression,
          l&apos;empreinte de son ticket, seize minutes au plus —, une heure et une minute au plus (une minute et demie au plus après la dernière requête pour les aperçus des logos en quarantaine, réservés à la modération), vingt-quatre heures et
          une minute pour le plafond quotidien des signalements d&apos;un problème de match (même
          registre, T17).
        </p>
        <p id="suppression-du-compte" style={{ marginTop: 8, fontSize: 13, color: "var(--ink-dim)", fontFamily: "var(--font-mono)", letterSpacing: "0.03em" }}>
          <strong>Suppression du compte.</strong> Demandée depuis « Mon profil », elle ne devient définitive
          qu&apos;au bout de {ACCOUNT_REACTIVATION_DAYS} jours. Pendant ce délai, le compte reste en base mais
          n&apos;est plus visible (sa fiche répond « introuvable »), ses sessions sont fermées et il ne peut
          plus être invité, inscrit ni notifié ; se reconnecter permet de le réactiver, par une confirmation
          explicite (un compte suspendu peut aussi être réactivé : il revient suspendu). Dès la demande, il est
          montré anonyme partout où il paraissait (pseudo d&apos;emprunt, sans avatar ni lien de fiche : résultats
          passés, classements, effectifs, pages de tournoi) ; son vrai pseudo, qui lui reste réservé, et son avatar
          sont gardés à part pour la seule réactivation, qui les lui rend (le pseudo, raccourci au besoin, suivi de « OG » s&apos;il a tout de même été pris — « OG2 », « OG3 »… jusqu&apos;à « OG10 » si ceux-là le sont aussi, à défaut le pseudo d&apos;emprunt ; l&apos;avatar, sauf si la modération l&apos;a masqué ou supprimé entre-temps), et effacés au terme du délai — un avatar masqué suit, lui, la règle des signalements. La demande
          est aussi notée au journal hors base qui rejoue les suppressions après la restauration d&apos;une
          sauvegarde (identifiant et date de création du compte, date de la demande), et y est remplacée, à la
          réactivation, par une ligne qui porte la date de celle-ci et celle de la demande défaite (gardée comme les autres lignes), pour qu&apos;une sauvegarde restaurée ne
          ramène pas le compte en attente de suppression ; une demande encore en attente dans la sauvegarde restaurée y reprend la date notée au journal (le délai court de la dernière demande). Dès la demande, et sans retour à la réactivation, il quitte ses équipes (la propriété
          passe à un copropriétaire, sinon à un gérant, sinon à un capitaine, sinon à un autre membre, un membre suspendu ne passant qu&apos;après tous les autres et un membre dont la suppression du compte est elle-même demandée n&apos;étant pas compté ; une équipe où il ne reste aucun autre
          membre devient une équipe fantôme si elle est engagée dans un tournoi non terminé, et est dissoute
          sinon), ses tournois organisés passent à un autre membre du staff quand quelqu&apos;un peut les reprendre, ses inscriptions à un tournoi individuel pas encore commencé sont retirées, ses casts de matchs pas encore terminés, ses désignations d&apos;arbitre et ses invitations et demandes d&apos;adhésion d&apos;équipe en attente sont retirés et ses matchs restants d&apos;un tournoi individuel en
          cours où il n&apos;a jamais joué sont perdus par forfait (abandon du classement dans un tournoi à classement ; un match qui attend encore son adversaire est perdu une fois celui-ci connu, au passage horaire qui suit). Au terme du délai, le compte est effacé
          s&apos;il n&apos;a rien laissé, anonymisé (pseudo d&apos;emprunt) sinon. Pendant le délai, la
          modération peut encore masquer, rétablir ou supprimer l&apos;avatar gardé à part, comme celui
          d&apos;un compte actif ; l&apos;effacement ne garde que l&apos;empreinte d&apos;un avatar que la
          modération avait déjà supprimé (section <a href="#signalements">« Signalements »</a>) ; un
          avatar que la modération n&apos;a jamais supprimé part sans laisser d&apos;empreinte. Le journal du staff sur Discord note la demande,
          sa réactivation et chaque retrait d&apos;inscription ou forfait qu&apos;elle entraîne (une ligne par tournoi pour ceux-ci), sans nommer le joueur (« un joueur ») ; pour un compte qui a pu paraître dans #live en tournoi individuel, les lignes de la demande citent aussi le tournoi, le jour et une heure de chaque soirée concernée, pour que les modérateurs suppriment à la main les alertes AutoMod qu&apos;ils parviennent à identifier, sans garantie de toutes les retrouver (<a href="#retransmission">« Retransmission des matchs »</a> ;{" "}
          <Link href="/rgpd/registre#t05">registre, T05</Link>).
        </p>
      </section>

      {/* SECTION 03 — HISTORIQUE & PALMARÈS */}
      <section id="suppression-et-palmares" className={styles.section}>
        <header className={styles.head}>
          <div>
            <span className="eyebrow">SECTION 03</span>
            <h2 className={styles.sectionTitle}>Historique de tournois & palmarès</h2>
          </div>
          <span className={styles.meta}>INTÉRÊT LÉGITIME</span>
        </header>
        <div className={styles.prose}>
          <p>
            Les résultats de compétitions (scores, classements, brackets) constituent
            un <strong>palmarès sportif</strong>. À ce titre, leur conservation indéfinie
            est fondée sur l'<strong>intérêt légitime</strong> de l'association et la
            mémoire collective de la scène esport francophone.
          </p>
          <p>
            Depuis octobre 2026, un score se saisit <strong>map par map</strong> : chaque map
            porte le <strong>code de replay</strong> de la partie (l'arbitrage peut s'en passer
            quand le replay est perdu), qui permet de la revoir en
            jeu — et donc d'y lire les identifiants de jeu des joueurs présents, y compris un
            BattleTag masqué sur le site. Depuis novembre 2026, ces codes sont{" "}
            <strong>publics</strong>, map par map, dès que l'arbitrage enregistre la map jouée
            ou que le résultat est retenu — avant même la fin du match, et pour les matchs déjà
            joués aussi : visibles de tous sur la fiche du tournoi, sur sa page sans
            compte et dans l&apos;aperçu d&apos;un lien de match partagé (voir ci-dessous), pour qu'un match diffusé en
            direct et un match qui ne l'est pas offrent les mêmes informations — jamais avant :
            tant qu'une proposition d'équipe attend, seules les deux équipes du match
            et l'arbitrage la lisent —, et gardés avec le
            résultat qu'ils documentent (un détail qui ne l'explique plus est effacé) ; le
            compte qui les a saisis n'est lié qu'en interne, et ce lien disparaît à la
            suppression du compte. La partie elle-même est conservée par l'éditeur du jeu :
            supprimer votre compte ici n'efface pas vos identifiants de jeu d'un replay, et
            les codes restent attachés au résultat qu'ils documentent. Les maps que vous avez
            saisies figurent dans l'export de vos données. Vous pouvez vous opposer à la
            publication du code de replay d&apos;un match auquel vous avez pris part (voir « Vos
            droits ») : l&apos;association examine la demande et, si elle l&apos;accepte, retire le
            code du résultat.
          </p>
          <p id="suivi-sans-compte">
            <strong>Suivre un tournoi sans compte.</strong> Depuis octobre 2026, la fiche d&apos;un
            tournoi publié se consulte aussi sans se connecter, à l&apos;adresse{" "}
            <code>/suivre/tournois/…</code> : plateau, scores, classements, noms des équipes et
            pseudos des joueurs engagés, pseudos des casters d&apos;un match — ce que les retransmissions
            montrent déjà — et de sa prod, ainsi que les logos des équipes et, pour un tournoi individuel,
            l&apos;avatar de chaque joueur engagé (sauf s&apos;il l&apos;a masqué) et son numéro de compte
            interne, qui porte sa marque du podium, et les pénalités d&apos;une BlueGenji Survie (engagé, manche,
            points), sans leur motif ni l&apos;arbitre qui les a posées. Le score de chaque map y
            figure, et depuis novembre 2026 son code de replay aussi (voir ci-dessus). Chaque
            match y a sa propre page (<code>/suivre/tournois/…/matchs/…</code>), et le bouton
            « Partager » d&apos;un tournoi ou d&apos;un match donne le lien de sa page sans compte. Son{" "}
            <strong>aperçu</strong> — l&apos;image et le texte qu&apos;affichent Discord, X ou une
            messagerie sous le lien — reprend le nom, le jeu, le format, l&apos;état, les dates et
            l&apos;effectif du tournoi et l&apos;équipe en tête ou victorieuse, à défaut sa
            description publiée par l&apos;organisation ; pour un match, la manche, les noms et
            logos des équipes, le score ou le forfait et chaque map jouée avec son nom, son score
            et son code de replay. Il ne reprend <strong>jamais le pseudo d&apos;un joueur</strong>{" "}
            depuis son compte : dans un
            tournoi individuel, les engagés y sont « Joueur 1 » et « Joueur 2 », sans avatar. Un
            tournoi non publié n&apos;a pas d&apos;aperçu. Le service qui affiche l&apos;aperçu en
            garde une copie selon ses propres règles. La page est servie depuis une copie partagée, renouvelée au plus
            tard toutes les deux minutes et demie : un changement de pseudo, un avatar masqué ou une
            suppression de compte peut y apparaître avec ce délai. Cette page est exclue des moteurs de recherche (<code>noindex</code>)
            et n&apos;ouvre aucune session. Comme toute page du site, sa visite est comptée par la
            mesure d&apos;audience, sauf opposition (voir « Mesure d&apos;audience ») ; l&apos;adresse IP
            de qui la lit, connecté ou non (son réseau /64 en IPv6) — comme celle de qui lit les
            règles d&apos;un tournoi (<code>/regles/…?tournoi=…</code>) ou fait produire une image
            d&apos;aperçu, service d&apos;aperçu compris — n&apos;y sert par ailleurs qu&apos;à limiter
            le nombre de lectures et d&apos;images d&apos;aperçu produites, et à mesurer la charge du
            serveur sans qu&apos;un seul réseau puisse la fausser ; elle reste en mémoire seulement,
            deux minutes au plus après sa dernière requête.
            Vous pouvez vous opposer à l&apos;affichage de votre pseudo (voir « Vos droits »).
          </p>
        </div>
        <div className={styles.highlight} style={{ marginTop: 20 }}>
          <strong>Ce que cela signifie concrètement :</strong> les statistiques
          (nombre de tournois joués, scores, placements) ne sont pas effacées lors de
          la suppression du compte. En revanche, tout ce qui désigne la personne est effacé
          (tags Discord et de jeu, comptes de connexion, avatar, majorité, rôles — seule réserve,
          les codes de replay décrits ci-dessus) et le pseudo
          est remplacé par un <strong>pseudo d'emprunt</strong> tiré au hasard (un nom suivi de dix caractères aléatoires — six pour certains comptes dont la suppression a été demandée avant le 10 décembre 2026 —, par exemple « AlphaFX-7f3k2q9x1m » — une forme qui signale un compte supprimé, sans rien dire de la personne) : le palmarès
          subsiste sous ce faux nom, et la fiche du joueur, gardée seulement s&apos;il a joué au moins un
          match, indique que le compte a été supprimé ; sans match joué, la fiche disparaît (page
          introuvable) et les liens qui y menaient deviennent du texte simple au fil de la navigation (une page déjà ouverte garde le sien jusqu&apos;à son rechargement). Pour cela, la page soumet au site les noms qu&apos;elle affiche ; contre qui voudrait deviner quels comptes sont dans ce cas, le site retient, en mémoire seulement et au plus 24 heures, une empreinte jamais écrite des noms erronés soumis pour un tel compte : passé quatre, son lien demeure, vers la page introuvable, jusqu&apos;à la fin de ce délai.
          Un compte qui n'a jamais disputé de match n'a, lui, aucun palmarès à préserver : il est effacé entièrement, sans ligne résiduelle — à deux réserves près, où sa ligne reste parce qu'elle est le titulaire de quelque chose qui survit : s'il a{" "}
          <strong>organisé</strong> un tournoi que personne au staff n'a pu reprendre, ou s'il est
          engagé dans un <strong>tournoi individuel</strong> déjà commencé ou terminé, dont l'engagé
          porte son nom. Ses équipes ne retiennent plus la ligne : il les quitte dès la demande de
          suppression. Ses inscriptions à un tournoi individuel qui n'a pas encore commencé, et où il
          n'a disputé aucun match, sont retirées dès la demande.
        </div>
        <div className={styles.prose} style={{ marginTop: 20 }}>
          <p>
            <strong>Pourquoi l&apos;intérêt légitime.</strong> L&apos;intérêt
            poursuivi est de garder exacts les résultats, classements et palmarès, qui appartiennent
            aussi aux équipes et aux joueurs qui les ont disputés : effacer les matchs d&apos;un
            joueur réécrirait le bilan de ses coéquipiers et de ses adversaires. Ce qu&apos;il faut en
            savoir :
          </p>
          <ul>
            <li>
              <strong>Pseudonymisation, pas anonymisation :</strong> un pseudo, un BattleTag ou un
              tag Discord sont des données personnelles (des identifiants en ligne). Le pseudo
              d&apos;emprunt remplace le vôtre, mais le palmarès conservé reste rattaché à des
              rosters et à un historique d&apos;équipe par lesquels on peut, parfois, encore vous
              reconnaître.
            </li>
            <li>
              <strong>Durée :</strong> aucune durée de conservation n&apos;est définie pour ces
              résultats : ils restent tant que le site existe. À la suppression d&apos;un compte,
              ils sont anonymisés — le pseudo d&apos;emprunt décrit ci-dessus remplace le vôtre.
            </li>
            <li>
              <strong>Information préalable :</strong> la présente politique informe les
              utilisateurs avant toute inscription.
            </li>
            <li>
              <strong>Droit d&apos;opposition :</strong> vous pouvez vous opposer à cette
              conservation en nous contactant. Chaque demande est examinée au regard de
              l&apos;article 21 du RGPD : la conservation cesse, sauf motifs légitimes et
              impérieux qui prévaudraient sur vos intérêts, droits et libertés.
            </li>
          </ul>
        </div>
      </section>

      {/* SECTION 04 — VOS DROITS */}
      <section id="vos-droits" className={styles.section}>
        <header className={styles.head}>
          <div>
            <span className="eyebrow">SECTION 04</span>
            <h2 className={styles.sectionTitle}>Vos droits</h2>
          </div>
          <span className={styles.meta}>RGPD ART. 7.3, 15–21 · LOI I&amp;L ART. 85</span>
        </header>
        <ul className={styles.rightsList}>
          {DROITS.map((droit, i) => (
            <li key={droit.title} className={styles.rightItem}>
              <span className={styles.rightNum}>{String(i + 1).padStart(2, "0")}</span>
              <div>
                <h3 className={styles.rightTitle}>{droit.title}</h3>
                <p className={styles.rightText}>{droit.text}</p>
              </div>
            </li>
          ))}
        </ul>
      </section>

      {/* SECTION 05 — COOKIES */}
      <section id="cookies" className={styles.section}>
        <header className={styles.head}>
          <div>
            <span className="eyebrow">SECTION 05</span>
            <h2 className={styles.sectionTitle}>Cookies & traceurs</h2>
          </div>
          <span className={styles.meta}>AUCUN COOKIE TIERS</span>
        </header>
        <div className={styles.prose}>
          <p>
            BlueGenji n'utilise <strong>aucun cookie publicitaire, aucun traceur
            analytique tiers</strong> (Google Analytics, Meta Pixel, etc.). La mesure
            d&apos;audience du site ne dépose aucun cookie de mesure (seule votre éventuelle
            opposition est retenue par un cookie) : elle est décrite{" "}
            <Link href="#audience">plus bas</Link>.
          </p>
          <p>
            Voici la liste de tout ce que le site dépose ou lit dans votre navigateur
            (cookies, stockage local, stockage de session, cache) :
          </p>
          <ul>
            <li>
              <strong>__Host-bg_session</strong> — cookie de session httpOnly, sameSite=lax,
              durée 30 jours, déposé <strong>à la connexion</strong>. Il contient
              uniquement un jeton aléatoire, qui ne dit rien de vous et permet de vous
              reconnaître sur la plateforme ; nos serveurs n&apos;en gardent que
              l&apos;empreinte (SHA-256), jamais le jeton lui-même, avec la session qu&apos;il ouvre (dont,
              pour un administrateur qui incarne un rôle, l&apos;échéance de l&apos;incarnation et les rôles incarnés ; une échéance passée, même d&apos;une ancienne vue joueur, ou celle d&apos;un compte qui n&apos;est plus administrateur, peut y rester, sans effet). Il est supprimé à la
              déconnexion. Il remplace <strong>bg_session</strong>, que le site efface
              s&apos;il le trouve encore.
            </li>
            <li>
              <strong>__Host-bg_reactivation</strong> — cookie httpOnly, sameSite=lax, déposé{" "}
              <strong>seulement</strong> quand vous vous reconnectez à un compte dont la suppression est
              demandée, et supprimé quand vous réactivez le compte ou choisissez de ne pas le réactiver ; sinon il expire de lui-même. Il dure{" "}
              {REACTIVATION_TICKET_MINUTES} minutes au plus et ne contient qu&apos;un jeton aléatoire à usage unique, suivi de son sceau
              (HMAC-SHA-256 sous une clé du serveur, qui fait refuser un jeton inventé), dont nos serveurs
              ne gardent que l&apos;empreinte (SHA-256).
            </li>
            <li>
              <strong>__Host-bg_oauth</strong> — déposé <strong>le temps d&apos;une connexion</strong>{" "}
              par Google, Discord ou Blizzard, et supprimé dès le retour. Il dure dix minutes
              au plus et ne contient qu&apos;un jeton aléatoire à usage unique (protection
              anti-CSRF), pour Google et Discord un vérificateur PKCE aléatoire à usage unique, le nom du fournisseur, la page où vous ramener, l&apos;objet de la
              connexion (se connecter ou rattacher un compte), si vous avez accepté les conditions
              d&apos;utilisation (avec la version acceptée, et si vous venez de les accepter sur la page de
              connexion) et si la connexion a été lancée depuis une page du site (sans
              quoi ni la langue du compte ni l&apos;acceptation des conditions ne sont retenues).
              Aucun identifiant de personne. Il remplace <strong>bg_oauth</strong>, effacé de même.
            </li>
            <li>
              <strong>bg_suspension_notice</strong> — déposé uniquement <strong>si une connexion
              est refusée parce que votre compte est suspendu</strong>, pour afficher la décision
              sur la page de connexion, qui l&apos;efface dès sa première lecture (dix minutes au
              plus s&apos;il n&apos;est jamais lu). Il ne contient que la
              référence de la décision, les faits retenus, la clause invoquée et l&apos;échéance ;
              il n&apos;est lisible que du serveur (httpOnly).
            </li>
            <li>
              <strong>bg_recr_modal</strong> et <strong>bg_recr_banner</strong> — déposés
              uniquement <strong>quand la fenêtre des annonces de recrutement urgentes vous
              est montrée</strong> (le premier) ou <strong>si vous fermez la banderole de
              recrutement</strong> (le second), pour ne pas vous les réafficher. Ils ne
              contiennent que les numéros des annonces concernées, jamais d'identifiant de
              personne : ils ne permettent ni de vous reconnaître, ni de vous suivre d'un site
              à l'autre (sameSite=lax). Le premier dure sept jours, le second le temps de
              votre visite.
            </li>
            <li>
              <strong>bg_recr_off</strong> — déposé uniquement <strong>si vous choisissez « Ne plus
              afficher »</strong> dans la fenêtre des annonces de recrutement urgentes (ou si vous
              décochez la case de « Mon profil » qui la commande), pour
              qu&apos;elle ne s&apos;ouvre plus d&apos;elle-même sur ce navigateur. Il ne contient que
              la valeur « 1 », jamais d&apos;identifiant de personne (sameSite=lax), et dure un an.
              Connecté, le même choix est gardé sur votre compte, pour vos autres appareils ; s&apos;il
              a été fait avant la connexion (ou n&apos;a pas pu y être enregistré sur-le-champ), il y est
              reporté à la connexion ou à votre prochaine visite connectée. Sur le compte, il dure
              autant que lui, figure dans l&apos;export de vos données et revient au défaut à la
              suppression du compte. Vous pouvez revenir sur ce choix dans « Mon profil » : le
              compte note alors que vous avez réaffiché la fenêtre (mention gardée jusqu&apos;à un
              nouveau « Ne plus afficher », présente dans l&apos;export) et le cookie de ce navigateur est effacé. Dès lors, plus aucun
              cookie n&apos;est reporté sur le compte : un navigateur qui le garde (posé avant, hors connexion, ou faute
              d&apos;avoir pu être enregistré sur le compte) n&apos;y tait la fenêtre que chez lui ; seul un nouveau « Ne plus afficher »
              fait connecté, ou la case de « Mon profil », la coupe de nouveau sur le compte.
            </li>
            <li>
              <strong>bg_terms_later</strong> — <strong>n&apos;est plus déposé</strong> depuis la
              version 6 des conditions d&apos;utilisation : leur acceptation ne se reporte
              plus. Un cookie déposé auparavant (valeur « 1 », jamais d&apos;identifiant de
              personne) expire au plus douze heures après son dépôt, et est effacé plus tôt à la
              connexion ou à la déconnexion.
            </li>
            <li>
              <strong>bg_a11y</strong> — déposé uniquement <strong>si vous activez un réglage
              d&apos;accessibilité</strong> (bouton au bord gauche de l&apos;écran : contraste, police, focus…),
              pour l&apos;appliquer dès l&apos;affichage des pages suivantes. Il ne contient que la
              liste des réglages choisis, jamais d&apos;identifiant de personne, dure un an et
              disparaît quand vous les désactivez tous.
            </li>
            <li>
              <strong>bg_match_focus</strong> et <strong>bg_power_ignore_perf</strong> — deux
              valeurs du stockage local de votre navigateur, <strong>jamais transmises</strong> au
              serveur. La première allège les autres onglets du site pendant votre match (un
              numéro d&apos;onglet tiré au hasard et une échéance de vingt minutes au plus) ; la
              seconde retient votre choix d&apos;ignorer la détection de performances du mode éco.
            </li>
            <li>
              <strong>bg:last-visit-ping</strong> — une valeur du stockage de session, effacée à la
              fermeture de l&apos;onglet : l&apos;heure du dernier signalement de visite, pour ne pas
              compter deux fois le même chargement. Elle n&apos;identifie personne et
              n&apos;est jamais transmise ; ce que le serveur reçoit d&apos;une visite est
              décrit sous <Link href="#audience">Mesure d&apos;audience</Link>.
            </li>
            <li>
              <strong>Statistiques de fréquentation détaillées</strong> — rien n&apos;est déposé
              dans votre navigateur : le script de cette mesure y lit seulement, à chaque page, la
              largeur de la fenêtre (classe d&apos;appareil), à la première page d&apos;une visite
              l&apos;adresse du site d&apos;où vous venez (référent), les signaux Global Privacy
              Control et Do Not Track et le cookie d&apos;opposition ci-dessous ; ce qui part au serveur est décrit sous{" "}
              <Link href="#audience-detaillee">Statistiques de fréquentation détaillées</Link>.
            </li>
            <li>
              <strong>bg_audience_optout</strong> — déposé uniquement <strong>si vous vous
              opposez à la mesure d&apos;audience</strong> (bouton de la section{" "}
              <Link href="#audience">Mesure d&apos;audience</Link>), pour ne plus signaler ni
              enregistrer vos visites, ni vos pages vues des statistiques détaillées. Il ne contient que la valeur « 1 », jamais
              d&apos;identifiant de personne, dure {AUDIENCE_OPT_OUT_MAX_AGE_DAYS} jours (treize
              mois) et disparaît si vous réactivez la mesure.
            </li>
            <li>
              <strong>bg_match_launch_dismissed</strong> — une valeur du stockage de session,
              effacée à la fermeture de l&apos;onglet, posée <strong>si vous fermez la fenêtre de
              lancement d&apos;un match</strong> : le numéro du match et l&apos;étape de son
              lancement, pour ne pas vous la rouvrir dans cet onglet. Jamais transmise au
              serveur.
            </li>
            <li>
              <strong>bg_cert_prompt_closed</strong> — une valeur du stockage de session, effacée à la
              fermeture de l&apos;onglet, posée seulement <strong>si vous fermez la fenêtre qui vous invite
              à certifier votre tag Discord (et votre BattleTag, selon le jeu et le compte)</strong> (fiche d&apos;un tournoi), pour ne
              pas vous la rouvrir dans cet onglet. Elle ne contient que la valeur « 1 », jamais
              d&apos;identifiant de personne, et n&apos;est jamais transmise au serveur. Si vous cochez
              « Ne plus voir » — retenu aussi si la fenêtre s&apos;efface devant une autre (lancement
              d&apos;un match) —, ce choix n&apos;est pas gardé dans le navigateur mais sur votre compte
              (date du choix, comprise dans l&apos;export, effacée à l&apos;anonymisation) : il tait
              l&apos;invitation sur tous les tournois et dans tous vos navigateurs. L&apos;ancienne valeur
              du stockage local <strong>bg_cert_prompt_off</strong> n&apos;est plus posée : celle qu&apos;un
              passage antérieur aurait laissée est effacée à l&apos;ouverture de la fiche d&apos;un tournoi.
            </li>
            <li>
              <strong>bg_lazy_chunk_reload_at</strong> — une valeur du stockage de session,
              effacée à la fermeture de l&apos;onglet, posée seulement <strong>si une partie
              de la page d&apos;un tournoi n&apos;a pas pu se charger</strong> (après une mise à
              jour du site) : l&apos;heure du rechargement automatique qui a suivi, pour ne pas
              recharger plus d&apos;une fois par minute. Jamais transmise au serveur.
            </li>
            <li>
              <strong>bg_rgpd_consent</strong> et <strong>bg_terms_consent</strong> — deux valeurs
              du stockage local, posées sur la page de connexion <strong>quand vous continuez</strong>{" "}
              après avoir lu l&apos;information sur vos données et accepté les conditions
              d&apos;utilisation, pour ne pas vous les représenter. Elles ne contiennent qu&apos;un
              numéro de version : une nouvelle version vous les présente de nouveau.
              L&apos;acceptation des conditions est aussi conservée sur nos serveurs, avec son
              numéro de version, sa date et l&apos;endroit où vous l&apos;avez donnée, quand vous les acceptez : à la création de votre compte ou d&apos;une
              équipe, pour gérer une équipe, dans la fenêtre d&apos;acceptation présentée à tout
              compte connecté qui n&apos;a pas accepté la version en vigueur, ou à une connexion lancée depuis la page de connexion
              (clic sur Google, Discord ou Blizzard, ou envoi du code reçu sur Discord) dans les dix
              minutes où vous les y avez acceptées (une acceptation seulement gardée par le navigateur,
              peut-être celle d&apos;une autre personne, n&apos;est pas reportée sur un compte existant).
            </li>
            <li>
              <strong>Service worker et cache « bg-offline »</strong> — le site installe dans
              votre navigateur, <strong>pour tout visiteur</strong>, un petit programme (
              {/* NOSONAR S6772 — accolé voulu : « (/push-sw.js) » */}
              <code>/push-sw.js</code>) qui met en cache une seule page, la page « hors
              ligne » du site, affichée à la place de l&apos;erreur du navigateur quand le réseau
              manque. Ce cache ne contient que cette page, identique pour tous : aucune donnée
              vous concernant. Le même programme reçoit les notifications, seulement si vous
              les activez (voir <Link href="#notifications">Notifications</Link>). Il reste
              jusqu&apos;à ce que vous effaciez les données du site dans votre navigateur.
            </li>
          </ul>
          <p>
            <strong>bg:last-visit-ping</strong> et la lecture faite par les statistiques de
            fréquentation détaillées relèvent de la mesure d&apos;audience, dont les
            conditions sont décrites ci-dessous : elles entrent dans la dispense prévue par la
            CNIL pour les traceurs de mesure d&apos;audience (lignes directrices du 17 septembre
            2020), qui suppose un moyen de s&apos;y opposer et des durées de conservation
            limitées — les deux sont décrits ci-dessous. Les autres éléments ne demandent pas votre
            consentement : l&apos;article 82 de la loi
            Informatique et Libertés en dispense les traceurs qui sont strictement nécessaires
            au service que vous demandez, ou qui ont pour seule finalité de le permettre. Aucun
            d&apos;entre eux ne sert à la publicité ni au suivi d&apos;un site à l&apos;autre.
          </p>
          <p>
            <strong>Aucun service tiers n&apos;est chargé dans votre navigateur</strong>, et aucun
            cookie tiers n&apos;est déposé. Se connecter par Google, Discord ou Blizzard vous mène
            sur la page du fournisseur, qui vous ramène ici : l&apos;échange qui suit se fait entre
            notre serveur et le sien.
          </p>
        </div>
      </section>

      {/* MESURE D'AUDIENCE — registre T06 */}
      <section id="audience" className={styles.section}>
        <header className={styles.head}>
          <div>
            <span className="eyebrow">SECTION 06 · MESURE D&apos;AUDIENCE</span>
            <h2 className={styles.sectionTitle}>Mesure d&apos;audience</h2>
          </div>
          <span className={styles.meta}>REGISTRE T06 · T19</span>
        </header>
        <div className={styles.prose}>
          <p>
            <strong>Finalité.</strong> Connaître la fréquentation du site : nombre de visites
            sur 24 heures, 7 jours, 30 jours et depuis la mise en service, et de visiteurs
            uniques sur 24 heures, 7 jours, 30 jours et {SITE_VISITOR_RETENTION_MONTHS} mois. Aucun outil tiers n&apos;est employé, et rien n&apos;en sert à la publicité.
          </p>
          <p>
            <strong>Ce qui est transmis.</strong> Quand vous arrivez sur le site, par
            n&apos;importe quelle page (y compris la page de connexion, avant toute création de
            compte), votre navigateur signale au serveur le chemin de cette page, sans ses
            paramètres. La navigation d&apos;une page à l&apos;autre ne le fait pas, et un même
            onglet ne le refait normalement pas avant {SITE_VISIT_WINDOW_MINUTES} minutes ; côté serveur,
            plusieurs arrivées en {SITE_VISIT_WINDOW_MINUTES} minutes ne comptent qu&apos;une
            visite.
          </p>
          <p>
            <strong>Ce qui est enregistré.</strong> Le serveur calcule une empreinte
            (HMAC-SHA-256, sous une clé dérivée d&apos;un secret qu&apos;il est seul à détenir) : elle est dérivée de
            votre compte si vous êtes connecté, sinon de votre adresse IP et de votre
            navigateur (user-agent). Il enregistre cette empreinte, la page, la date et un
            indicateur « visiteur connecté » (oui ou non). Votre adresse IP, votre navigateur
            et l&apos;identifiant de votre compte ne sont jamais enregistrés tels quels ; pour plafonner le nombre de visites comptées, l&apos;adresse IP (ou ses réseaux IPv6 /64, /56 et /48) est gardée en mémoire seulement, deux minutes au plus (registre, T17).
          </p>
          <p>
            <strong>Une donnée pseudonymisée, pas anonyme.</strong> Sans le secret, personne
            ne peut rattacher une empreinte à une personne. Mais l&apos;association le détient :
            elle peut recalculer l&apos;empreinte d&apos;un compte, ou d&apos;une adresse IP
            associée à un navigateur, et retrouver les visites correspondantes. Ces
            empreintes sont donc des données personnelles au sens du RGPD.
          </p>
          <p>
            <strong>Base légale.</strong> L&apos;intérêt légitime de l&apos;association à
            connaître la fréquentation de son site (art. 6.1.f du RGPD).
          </p>
          <p>
            <strong>Durée de conservation.</strong> Le détail des visites (empreinte, page,
            date) est effacé au bout de {SITE_VISIT_DETAIL_RETENTION_DAYS} jours, après avoir
            été reporté dans un compteur par jour qui ne garde que le nombre de visites. Pour
            compter les visiteurs uniques, le site garde en outre une empreinte par visiteur,
            sans page mais avec l&apos;indicateur « visiteur connecté » et la date de la
            dernière visite : elle est effacée{" "}
            <strong>{SITE_VISITOR_RETENTION_MONTHS} mois après cette dernière visite</strong>{" "}
            — y compris après la suppression d&apos;un compte, qui ne l&apos;efface pas plus
            tôt. Les empreintes enregistrées avant cette règle sont datées de sa mise en
            place, leur dernière visite n&apos;ayant pas été conservée.
          </p>
          <p>
            <strong>Destinataires.</strong> Le staff de l&apos;association. Les totaux
            (nombres de visites et de visiteurs, sans aucune empreinte) sont aussi affichés
            par la commande <code>/stats-site</code> du bot Discord, ouverte à tout membre d&apos;un serveur où le bot est installé.
          </p>
          <p>
            <strong>Votre droit d&apos;opposition.</strong> Vous pouvez vous opposer à cette
            mesure (art. 21 du RGPD) sans avoir à le demander. Le site respecte les signaux{" "}
            <strong>Global Privacy Control</strong> et <strong>Do Not Track</strong> de votre
            navigateur, et le bouton ci-dessous retient votre choix dans ce navigateur (cookie{" "}
            <strong>bg_audience_optout</strong>). Une visite refusée n&apos;est pas enregistrée :
            le serveur relit lui-même ces signaux. Elle n&apos;est même pas signalée au serveur
            quand votre navigateur les expose à la page, ce que font la plupart (une extension
            qui n&apos;ajoute que l&apos;en-tête laisse partir le signalement, que le serveur
            écarte alors sans rien calculer). L&apos;opposition vaut
            pour vos visites à venir ; pour les visites déjà enregistrées, le droit
            s&apos;exerce comme vos autres droits, par les moyens indiqués à la section{" "}
            <a href="#exercer-vos-droits">« Exercer vos droits »</a>.
          </p>
          <AudienceOptOutControl initialReason={audienceOptOut} />
          <h3 id="audience-detaillee">Statistiques de fréquentation détaillées (registre T19)</h3>
          <p>
            <strong>Finalité.</strong> Mesurer la fréquentation du site page par page — pages vues,
            visites, visiteurs de chaque jour, temps passé, jours et heures de visite — pour la
            présenter, en chiffres agrégés seulement, aux partenaires et annonceurs de
            l&apos;association, sur une page publique non référencée ({AUDIENCE_PAGE_PATH}, absente
            des moteurs de recherche et des menus du site). Cette page montre aussi le nombre de
            tournois joués, de matchs disputés, d&apos;équipes et de comptes du site : des totaux,
            aucune personne. Aucun outil tiers n&apos;est employé.
          </p>
          <p>
            <strong>Ce qui est transmis.</strong> À chaque page affichée, votre navigateur note le
            type de la page (accueil, fiche d&apos;un tournoi…), jamais son adresse précise, un numéro
            ni un nom, le temps passé onglet visible (envoyé par tranches, chacune plafonnée à{" "}
            {AUDIENCE_MAX_ENGAGED_MINUTES} minutes), la classe de votre
            appareil (mobile, tablette, ordinateur, d&apos;après la largeur de la fenêtre) et, pour la
            première page d&apos;une visite, le nom du site d&apos;où vous venez. Ces notes partent
            par lots vers le serveur. Aucun cookie n&apos;est déposé, rien n&apos;est gardé dans le
            navigateur, et votre session n&apos;est pas lue : la mesure ignore si vous êtes connecté.
          </p>
          <p>
            <strong>Ce qui est enregistré.</strong> Le serveur calcule une empreinte du jour
            (HMAC-SHA256) de votre adresse IP (réduite à son réseau /64 en IPv6) et de votre navigateur, avec un sel aléatoire tiré pour la
            journée (heure de Paris), gardé en mémoire seulement (jamais en base ni dans un journal) et oublié le lendemain, dès la journée comptée (à partir de 1 h 15),
            ou plus tôt si le site redémarre : passé ce moment, plus personne, l&apos;association
            comprise, ne peut recalculer votre empreinte (hors une copie de sauvegarde chiffrée faite avant le 10 décembre
            2026, quand le sel était encore en base, {BACKUP_RETENTION_DAYS} jours au plus), et vous n&apos;êtes reconnu que le temps
            d&apos;une journée au plus. Il enregistre cette empreinte avec
            le type de page, sa langue, la date et l&apos;heure, la classe d&apos;appareil, le temps
            passé et une famille de provenance (accès direct, moteur de recherche, Discord, réseau
            social, plateforme vidéo, autre site) ; jamais l&apos;adresse précise de la page, ni le
            site d&apos;origine, ni votre adresse IP ou votre navigateur tels quels. Les robots connus
            ne sont pas comptés, et les pages d&apos;administration (dont la création et la
            modification d&apos;un tournoi) et de signalements ne sont pas mesurées.
          </p>
          <p>
            <strong>Base légale et dispense de consentement.</strong> L&apos;intérêt légitime de
            l&apos;association à faire connaître son audience à ses partenaires (art. 6.1.f du RGPD).
            Cette mesure est dispensée de consentement (art. 82 de la loi Informatique et Libertés) :
            elle se limite à la mesure d&apos;audience du site, ne produit que des chiffres agrégés,
            ne vous suit pas d&apos;un site à l&apos;autre et n&apos;est rapprochée ni de votre compte ni
            d&apos;aucun autre traitement, conditions posées par la CNIL ; ses données détaillées ne
            sont gardées que {AUDIENCE_RAW_RETENTION_MONTHS} mois, durée choisie par
            l&apos;association, en deçà des 25 mois que la CNIL admet.
          </p>
          <p>
            <strong>Durée de conservation.</strong> Les pages vues détaillées sont effacées au bout de{" "}
            <strong>{AUDIENCE_RAW_RETENTION_MONTHS} mois</strong> (hors les copies de sauvegarde
            chiffrées, {BACKUP_RETENTION_DAYS} jours au plus). Les chiffres agrégés par jour, sans
            empreinte, sont gardés sans limite : ils ne concernent plus personne. Le sel du jour
            n&apos;est gardé qu&apos;en mémoire, jamais en base ni dans un journal, et n&apos;entre plus dans les copies de
            sauvegarde (celles faites avant le 10 décembre 2026, quand il était encore en base, peuvent
            le contenir avec vos pages vues de ce jour-là, {BACKUP_RETENTION_DAYS} jours au plus) ; il est oublié le lendemain, dès la journée comptée (à partir de 1 h 15, heure
            de Paris), ou plus tôt si le site redémarre. Votre
            adresse IP (et, en IPv6, ses réseaux /64 et /48) et un condensé court de votre navigateur ne
            sont gardés qu&apos;en mémoire, pour plafonner les envois de chaque réseau : deux minutes au
            plus après votre dernière requête.
          </p>
          <p>
            <strong>Destinataires.</strong> Toute personne qui a le lien de la page{" "}
            {AUDIENCE_PAGE_PATH}, pour les seuls chiffres agrégés (aucune répartition n&apos;y montre un
            groupe de moins de {AUDIENCE_MIN_VISITORS} visiteurs d&apos;une même journée ; seuls les
            totaux de chaque jour y sont donnés tels quels) ; le responsable technique de
            l&apos;association, hébergeur du site, pour la base de données.
          </p>
          <p>
            <strong>Votre droit d&apos;opposition.</strong> Le même que pour la mesure ci-dessus : les
            signaux Global Privacy Control et Do Not Track de votre navigateur, ou le bouton
            ci-dessus, arrêtent aussi cette mesure-ci — un navigateur qui expose ces signaux, ou qui
            porte le cookie d&apos;opposition, n&apos;envoie rien, et le serveur, qui relit les signaux
            reçus et ce cookie, n&apos;enregistre rien. Pour les pages vues déjà
            enregistrées, l&apos;empreinte du jour ne permet plus de vous retrouver une fois la
            journée passée ; le droit s&apos;exerce comme vos autres droits (section{" "}
            <a href="#exercer-vos-droits">« Exercer vos droits »</a>).
          </p>
        </div>
      </section>

      {/* SIGNALEMENTS — droit d'auteur, contestation, masquage d'un logo ou d'un avatar */}
      <section id="signalements" className={styles.section}>
        <header className={styles.head}>
          <div>
            <span className="eyebrow">SECTION 07 · SIGNALEMENTS</span>
            <h2 className={styles.sectionTitle}>Signalements, droit d&apos;auteur et contestation</h2>
          </div>
          <span className={styles.meta}>DSA ART. 16 ET 20</span>
        </header>
        <div className={styles.prose}>
          <h3>1. Signaler un problème</h3>
          <p>
            Le bouton <strong>« Signaler un problème »</strong>, en bas de chaque page, est ouvert à{" "}
            <strong>tous</strong>, avec ou sans compte. On y choisit une catégorie — droit
            d&apos;auteur, modération, bug, RGPD, hébergeur, autre —, on décrit le problème et, connecté, on désigne les
            joueurs, équipes ou tournois concernés. Un signalement de <strong>droit d&apos;auteur</strong>{" "}
            indique {copyrightNoticeElementsText()} : c&apos;est ce que le règlement européen sur les
            services numériques demande à une notification de contenu illicite (art. 16).{" "}
            {NOTIFIER_FOLLOW_UP} Un <strong>comportement en jeu</strong> (insulte, triche, anti-jeu, litige sur
            Discord) ne se signale pas par ce formulaire mais sur le{" "}
            <a href={MODERATION_SUPPORT_PORTAL_URL} target="_blank" rel="noopener noreferrer">
              portail de support de l&apos;association
            </a>{" "}
            (hébergé par Spiceworks) : le site n&apos;y transmet rien, on le rejoint par un simple lien.
            Un ticket y est gardé le temps de son traitement, puis{" "}
            {SUPPORT_TICKET_RETENTION_MONTHS} mois après sa clôture (<Link href="/rgpd/registre#t15">registre, T15</Link>).
          </p>
          <ul>
            <li>
              <strong>Données</strong> : la catégorie, la description, les éléments désignés, la page
              d&apos;où part le signalement, le compte du signalant s&apos;il est connecté, et le nom et
              l&apos;adresse qu&apos;il indique.
            </li>
            <li>
              <strong>Base légale</strong> : l&apos;<strong>obligation légale</strong> pour une demande
              d&apos;exercice des droits (catégorie RGPD — RGPD, art. 6.1.c et 12), une notification de
              contenu illicite (droit d&apos;auteur ou modération d&apos;un contenu du site — règlement
              européen sur les services numériques, art. 16), une demande adressée à l&apos;hébergeur (art. 11 et 16) et une contestation
              (art. 20) : aucune case d&apos;accord n&apos;y est demandée, la demande est traitée. Pour
              les autres catégories (bug, autre), le <strong>consentement</strong>,
              recueilli par une case à l&apos;envoi et retirable par la catégorie RGPD. Les
              décisions de modération qui en découlent sur un contenu ou un compte contraire aux
              conditions d&apos;utilisation (masquage, retrait, suspension) reposent, elles, sur
              l&apos;<strong>intérêt légitime</strong> de l&apos;association à faire respecter ses
              règles.
            </li>
            <li>
              <strong>Réponse</strong> : une demande RGPD, adressée à l&apos;hébergeur, ou une contestation exige une
              adresse électronique, sauf d&apos;un compte dont le tag Discord est certifié — le site n&apos;envoie aucun courriel, la réponse part de l&apos;association,
              à l&apos;adresse indiquée ou sur Discord.
            </li>
            <li>
              <strong>Destinataires</strong> : les administrateurs de l&apos;association. Une alerte
              part sur Discord (salon du staff, message privé au propriétaire et au président) sans le
              nom, l&apos;adresse ni la description du signalant, et sans le pseudo d&apos;aucun joueur.
            </li>
            <li>
              <strong>Durée</strong> : le temps du traitement, puis{" "}
              {REPORT_RETENTION_DAYS_AFTER_RESOLUTION} jours après l&apos;archivage — prolongée tant
              qu&apos;un logo ou un avatar masqué ou supprimé au titre du signalement peut encore être
              contesté par son équipe ou son joueur, et portée à {LOGO_QUARANTINE_MONTHS} mois civils
              après l&apos;archivage pour un signalement de droit d&apos;auteur ou de modération envoyé
              depuis un compte, le temps que son auteur puisse contester la décision. Un compte supprimé n&apos;y laisse pas son pseudo. Une fois le logo ou l&apos;avatar rétabli ou supprimé, la décision prise sur lui (point 4 : membre de la modération qui l&apos;a prise, issue de sa contestation) est effacée avec le signalement qui l&apos;a motivée, au terme de la durée de garde de celui-ci.
            </li>
          </ul>

          <h3>2. Les personnes visées sont prévenues</h3>
          <p>
            Les joueurs désignés et les membres des équipes désignées reçoivent un{" "}
            <strong>message privé Discord</strong> (s&apos;ils ont rattaché leur compte Discord ou
            certifié leur tag) qui mène à la page du signalement. Ils y lisent le motif et la
            description — <strong>jamais l&apos;identité du signalant</strong> (ni compte, ni nom, ni
            adresse) — et seulement les éléments qui les concernent. Pour qu&apos;un envoi répété ne
            fasse pas écrire le bot en boucle, une personne déjà visée par un autre signalement depuis
            moins de {REPORT_TARGET_NOTICE_COOLDOWN_HOURS} heures n&apos;est pas prévenue une seconde
            fois : le nouveau signalement reste consultable et contestable depuis le formulaire
            (catégorie « Contestation »).
          </p>

          <h3>3. Le droit de contestation</h3>
          <p>
            Une personne visée peut contester — un joueur désigné, ou un membre actuel d&apos;une
            équipe désignée —, depuis la page du signalement ou par la catégorie{" "}
            <strong>« Contestation »</strong> du même formulaire. L&apos;auteur d&apos;un signalement
            de droit d&apos;auteur ou de modération peut, lui, contester la décision prise — y compris
            celle de ne pas agir — par la même catégorie, une fois le signalement archivé, s&apos;il
            l&apos;a envoyé depuis son compte. La contestation est rangée sous le
            signalement d&apos;origine et lue par les administrateurs, qui en sont prévenus sur Discord.
            Contester un signalement <strong>déjà archivé le rouvre</strong>. Ni l&apos;auteur du
            signalement ni les personnes visées ne sont informés de la contestation ; elle est conservée et effacée avec
            le signalement qu&apos;elle vise.
          </p>

          <h3>4. Un logo ou un avatar signalé : masqué, puis rétabli ou supprimé</h3>
          <p>
            Plutôt que de supprimer tout de suite un logo d&apos;équipe ou un avatar de joueur signalé,
            l&apos;association peut le <strong>masquer</strong> : il cesse aussitôt d&apos;être en ligne
            (le fichier quitte le dossier servi par le site), et il est gardé à part, hors ligne. Les
            membres de l&apos;équipe, ou le joueur, reçoivent un message privé qui expose les motifs de
            la décision (motif, faits retenus, clause des conditions d&apos;utilisation invoquée), les
            voies de recours et la <strong>date de suppression définitive</strong>.
          </p>
          <ul>
            <li>
              <strong>Délai</strong> : {LOGO_QUARANTINE_MONTHS} mois civils, comptés du masquage — le
              délai de contestation d&apos;une décision de modération que le règlement européen sur les
              services numériques fixe aux plateformes en ligne (art. 20.1), et que l&apos;association
              applique.
            </li>
            <li>
              <strong>Sans contestation</strong>, l&apos;image est supprimée définitivement à
              l&apos;échéance, du site comme de ses sauvegardes.
            </li>
            <li>
              <strong>Contestée</strong>, elle n&apos;est jamais supprimée d&apos;office : elle attend la
              décision de l&apos;association. Si la contestation aboutit, elle est{" "}
              <strong>rétablie</strong> telle quelle et la personne concernée en est prévenue.
            </li>
            <li>
              Un contenu <strong>manifestement illicite</strong> peut être supprimé sans délai de
              masquage. L&apos;équipe ou le joueur en est prévenu de la même façon et peut contester la
              décision pendant le même délai ; si elle aboutit, l&apos;image peut être renvoyée.
            </li>
            <li>
              Quand la modération <strong>supprime</strong> un avatar — sans délai, sur signalement ou
              depuis la fiche du joueur, par le staff après un masquage (contestation rejetée, ou avant l&apos;échéance), ou
              d&apos;office au terme d&apos;un masquage sans contestation —, que le compte soit actif ou en attente de suppression, l&apos;empreinte
              (SHA-256) de l&apos;image — et son empreinte perceptuelle, un résumé de 64 bits de son
              allure qui ne permet pas de la reconstituer mais reconnaît aussi l&apos;image légèrement recadrée, redimensionnée, assombrie ou éclaircie, réencodée ou dans un autre format, en comparant l&apos;image téléversée aux empreintes perceptuelles des 2 000 images bloquées le plus récemment (les plus anciennes restent gardées mais ne sont plus comparées) ; une image trop simple (presque unie, dégradé, motif symétrique, ou faite surtout d&apos;un fond uni, comme un pseudo ou un emblème sur un aplat) ou que le site ne parvient pas à décoder n&apos;en a pas, et un avatar supprimé avant l&apos;ajout de cette empreinte, en novembre 2026, n&apos;en reçoit une que si la même image est de nouveau bloquée alors que le site en garde encore le fichier (nouvelle suppression, effacement d&apos;un compte, purge d&apos;un avatar masqué), la ligne gardant la date de son premier blocage
              — est gardée sans limite de durée dans la liste des images bloquées, qui ne
              désigne aucun compte et ne date un blocage qu&apos;au jour près, pour en refuser la remise en ligne,
              comme avatar ou comme logo d&apos;équipe ; supprimé sans délai, son fichier n&apos;est effacé que si
              rien d&apos;autre sur le site ne le désigne. Tant que la décision de suppression prise sur un signalement ou après un masquage est gardée, ces empreintes le sont aussi sur elle, avec l&apos;issue de sa contestation : maintenue, le blocage reste ; acceptée, il
              est levé, sauf si une autre suppression de la même image le justifie encore. Ces décisions sont effacées avec le signalement qui les a motivées, au terme de sa durée de garde (point 1), ou plus tôt à l&apos;effacement du compte (anonymisé, il les garde jusque-là) ; le blocage devient alors définitif : seules les empreintes restent, sans lien avec aucun compte. Une suppression d&apos;office faite alors que sa contestation attendait
              encore son issue ne bloque l&apos;image qu&apos;une fois maintenue, ou à l&apos;effacement du compte s&apos;il
              vient avant, alors définitivement. Les empreintes posées à l&apos;effacement d&apos;un compte avant le
              11 novembre 2026 — alors aussi celles d&apos;un avatar seulement masqué — restent bloquées, datées
              du jour de leur pose, qui peut être celui de l&apos;effacement ; toute empreinte posée avant cette date est ramenée au jour près. Un avatar seulement masqué n&apos;en laisse aucune tant qu&apos;il
              n&apos;est pas supprimé, ni un avatar que la modération n&apos;a jamais supprimé ; un logo
              d&apos;équipe supprimé non plus.
            </li>
          </ul>
          <p>
            Retirée depuis la fiche d&apos;une équipe ou d&apos;un joueur, hors de tout signalement,
            une image l&apos;est sur un <strong>motif saisi</strong> par la modération : il est envoyé à
            l&apos;équipe ou au joueur avec la décision, et le site ne le conserve pas.
          </p>

          <h3>5. La suspension d&apos;un compte</h3>
          <p>
            Un membre de la modération peut <strong>suspendre un compte</strong> contraire aux
            conditions d&apos;utilisation, pour une durée déterminée ou indéterminée : toutes ses
            sessions sont fermées et aucune connexion n&apos;est possible tant que la suspension court ;
            s&apos;il arbitre, caste ou produit, il est écarté des propositions, confirmations, désignations,
            remplacements et avis du planning (nouveaux créneaux, affectations, désistements, places à pourvoir, diffusions perdues, statut de caster autonome) et ne peut plus y être dit caster autonome ; ce
            qui lui était déjà confirmé ou désigné reste jusqu&apos;à son retrait ; le staff des tournois et les autres
            membres du planning peuvent seulement en déduire que le planning ne le retient plus, sans voir la suspension
            ni ses motifs (<Link href="/rgpd/registre#t20">registre, T20</Link>).
          </p>
          <ul>
            <li>
              <strong>Données</strong> : le compte visé, les faits retenus, la clause invoquée, les
              dates de début, d&apos;échéance et de levée, et le membre de la modération qui l&apos;a
              prononcée ou levée.
            </li>
            <li>
              <strong>Base légale</strong> : l&apos;<strong>intérêt légitime</strong> de
              l&apos;association à faire respecter ses conditions d&apos;utilisation.
            </li>
            <li>
              <strong>Information</strong> : le titulaire reçoit la décision, les faits retenus, la clause
              invoquée et le moyen de la contester, en message privé Discord si son compte y est
              rattaché, et à chaque tentative de connexion pendant la suspension. Il la conteste sans se
              connecter, par « Signaler un problème » (catégorie « Autre »), en citant la référence de la
              décision ; l&apos;association la réexamine, et le juge compétent peut ensuite être saisi. Le
              journal du staff sur Discord ne porte ni son pseudo ni le motif.
            </li>
            <li>
              <strong>Durée</strong> : tant qu&apos;elle court, puis {SUSPENSION_RETENTION_MONTHS} mois
              après sa levée ou son échéance — le délai de contestation —, avant effacement lors de la
              première connexion au site qui suit ce délai ; effacée aussi avec le compte, ou à son
              anonymisation. Elle figure dans l&apos;export de vos données, sans le nom de qui l&apos;a
              prononcée.
            </li>
          </ul>
          <p>
            Ces règles s&apos;appliquent aussi au regard des{" "}
            <Link href="/conditions-utilisation#signalement">conditions d&apos;utilisation</Link>, que
            chacun accepte en créant un compte ou une équipe.
          </p>
        </div>
      </section>

      <section id="notifications" className={styles.section}>
        <header className={styles.head}>
          <div>
            <span className="eyebrow">SECTION 08 · SUR VOTRE ACCORD</span>
            <h2 className={styles.sectionTitle}>Notifications push</h2>
          </div>
        </header>
        <div className={styles.prose}>
          <p>
            Vous pouvez être prévenu sur votre téléphone ou votre ordinateur du départ de vos matchs, d&apos;un
            score à confirmer ou validé automatiquement faute de réponse, du coup d&apos;envoi d&apos;un tournoi, d&apos;un message du staff d&apos;un tournoi auquel vous participez, d&apos;un nouveau match dont les deux adversaires viennent d&apos;être connus (première manche comprise ; un horaire déjà posé part avec lui seul : couper « Nouveau match » le tait aussi, les rappels le redonnent), de la date butoir de planification d&apos;un match que vous menez (capitaine, manager ou propriétaire, ou joueur d&apos;un tournoi individuel) — son annonce, ses rappels 24 h et 3 h avant et le double forfait qui peut la suivre si elle passe sans horaire —, de l&apos;horaire de vos matchs (posé,
            changé ou retiré) et de ses rappels (24 h avant ; aussi 10 h avant si le tournoi a un check-in), du check-in d&apos;un match en autogestion d&apos;une équipe que vous gérez (propriétaire ou manager) ou de votre tournoi individuel, dans un tournoi qui a un check-in, d&apos;une invitation d&apos;équipe, d&apos;une reprise d&apos;équipe fantôme que le staff vous propose ou de la propriété de votre équipe qui vous est transférée (le nom de l&apos;équipe seul, jamais celui de qui invite, propose ou transfère), d&apos;une nouvelle annonce GETI qui correspond à l&apos;une de vos{" "}
            <a href="#alertes-geti">alertes</a>, et de ce qui concerne votre compte ou votre équipe ; un membre du staff, aussi des
            alertes de son rôle (alertes d&apos;arbitrage, litiges tranchés, résultats corrigés, abandons imposés à l&apos;adversaire ou validations automatiques suspendues par un membre du staff qui joue le match, matchs planifiés, programme d&apos;arbitrage, signalements reçus) ; un caster, du départ du match qu&apos;il caste et du retrait de son inscription sur un match par un autre que lui, avec le motif, tant qu&apos;il détient la permission de diffusion ; un arbitre désigné, du retrait de son arbitrage par un autre que lui ou d&apos;office, avec le motif, tant qu&apos;il détient la permission d&apos;arbitrage ; une prod, de sa place de prod d&apos;un match donnée ou retirée par un autre qu&apos;elle, par le staff ou d&apos;office, avec le motif, tant qu&apos;elle détient la permission de prod ; un arbitre, caster ou prod, du planning (nouveaux créneaux où il peut tenir un rôle, ses affectations, les désistements d&apos;attributions confirmées sur ses créneaux confirmés, et, caster, son statut de caster autonome changé par le staff) et, staff des tournois, des places à pourvoir et des diffusions perdues. <strong>Rien ne part vers un appareil que vous n&apos;avez pas abonné</strong> :
            les notifications s&apos;activent appareil par appareil, depuis{" "}
            <Link href="/profil#notifications">Mon profil</Link>, où vous choisissez aussi les sujets. Un
            sujet ajouté depuis votre abonnement (ainsi « Nouveau match ») est actif d&apos;office sur vos appareils
            déjà abonnés, comme tous les sujets : il se coupe au même endroit.
          </p>
          <ul>
            <li>
              <strong>Ce que le site garde</strong> : l&apos;adresse d&apos;abonnement que votre
              navigateur lui donne, ses clés de chiffrement, la date d&apos;abonnement et de la
              dernière notification remise, et les sujets que vous avez coupés.
            </li>
            <li>
              <strong>Par où passe le message</strong> : le service de push de votre navigateur
              (Google, Mozilla, Apple ou Microsoft), qui le reçoit{" "}
              <strong>chiffré pour votre seul appareil</strong> et ne peut pas le lire. Aucune
              notification ne porte le pseudo d&apos;un joueur.
            </li>
            <li>
              <strong>Combien de temps</strong> : jusqu&apos;à ce que vous les désactiviez, que votre
              navigateur révoque l&apos;abonnement ou que vous supprimiez votre compte — et au plus{" "}
              {PUSH_SUBSCRIPTION_RETENTION_DAYS} jours sans notification remise.
            </li>
            <li>
              <strong>Dans quelle langue</strong> : celle de votre compte, français ou anglais — la
              langue de la page du site d&apos;où vous vous êtes connecté la dernière fois (une connexion
              lancée d&apos;ailleurs, par un lien ou un favori, ne la change pas, ni une connexion par le bouton
              Google, Discord ou Blizzard depuis un navigateur qui ne l&apos;indique pas (trop ancien, ou qui retire cette indication) ; le français par défaut,
              notamment pour un compte qui ne s&apos;est pas reconnecté depuis l&apos;arrivée de ce réglage), ou celle que vous choisissez dans{" "}
              <Link href="/profil#notifications">Mon profil</Link>, jusqu&apos;à votre prochaine connexion
              faite dans l&apos;autre langue. Ce point ne dépend pas de votre accord : le site garde ce seul
              choix avec tout compte, abonné ou non, le temps du compte, pour vous écrire dans votre langue
              (exécution du service, <Link href="/rgpd/registre#t01">registre, T01</Link>) ; il figure dans l&apos;export de vos données et revient au français si le compte
              est anonymisé. Les messages privés que le site vous envoie sur Discord suivent la même langue
              (en français puis en anglais quand elle ne peut pas être lue, et pour les alertes adressées au staff — arbitres,
              direction —, dont le site ne connaît pas les destinataires ; en français seul si les deux ne tiennent pas dans un message) ; le code
              envoyé par message privé Discord (connexion, certification ou changement du tag) est rédigé par le
              bot, à qui le site transmet pour cela la langue du compte déjà rattaché à ce compte Discord — en
              français puis en anglais s&apos;il n&apos;y en a pas. Les messages publiés dans les salons Discord restent en
              français.
            </li>
          </ul>
          <p id="messages-de-match">
            <strong>Messages privés Discord de match.</strong> Le bot vous écrit aussi en privé, dans la
            langue de votre compte, quand l&apos;horaire d&apos;un de vos matchs est posé, changé ou retiré, pour ses
            rappels (24 h et 10 h avant ; 24 h seulement dans un tournoi sans check-in), si vous menez une engagée en match (capitaine, manager ou propriétaire) ou jouez un tournoi individuel, quand le staff des tournois fixe à son match une date butoir de planification, pour ses rappels (24 h et 3 h avant) et pour le double forfait qui peut être prononcé si elle passe sans horaire convenu — le site garde la date butoir avec le match et la trace de chaque avis (match et affiche, palier, date butoir annoncée, date d&apos;envoi, remis ou non, sans le texte), effacée quand la date butoir change ou part, sinon avec le tournoi ; le sujet push « Date butoir de planification » coupe aussi ces messages privés —, quand vous êtes retiré d&apos;un match, quand un
            nouveau match vous attend (les deux adversaires d&apos;un match de votre équipe ou de votre tournoi individuel
            viennent d&apos;être connus, première manche comprise : adversaire, horaire s&apos;il est déjà
            posé — sans « Match programmé » en plus — et lien de la page du match, une seule fois par match et par affiche) et, si vous castez, quand votre
            inscription de caster sur un match est retirée par le staff ou d&apos;office (avec le motif) et, si vous gérez une équipe engagée (propriétaire ou manager) ou jouez un tournoi individuel, pour un match en autogestion seulement
            (aucun pour un match arbitré ou sans décision d&apos;arbitrage, ni dans un tournoi sans check-in), 15 minutes avant son coup d&apos;envoi
            — ou à l&apos;ouverture de son salon si elle vient plus tôt ou si le match n&apos;a pas d&apos;horaire —, une seule fois par match, le check-in du match
            (rejoindre le salon vocal de votre équipe — dans un tournoi qui a l&apos;option « Salons vocaux d&apos;équipe », pour un match
            qui a un horaire, jamais en tournoi individuel ni contre une équipe fantôme — et le salon de check-in, équipe à gauche — l&apos;hôte — et à droite, paramètres de partie, déroulé
            des maps et ordre des bans, tri des joueurs par rôle si le match est casté, autogestion, lien de diffusion du match s&apos;il est
            public, rappel de saisir les scores et à qui signaler un problème), avec les noms
            d&apos;équipe, le tournoi, la manche et le lien de la page du match, sans BattleTag, tag Discord ni pseudo de joueur (en tournoi
            individuel, le message ne nomme ni vous ni votre adversaire) — seulement si votre tag
            Discord est <strong>certifié</strong> : un tag non certifié, même rattaché par la connexion Discord,
            n&apos;en reçoit aucun, pour
            éviter le spam (vos notifications push, elles, partent quand même). Ces messages reposent
            sur l&apos;<strong>intérêt légitime</strong> de l&apos;association au bon déroulement des
            tournois ; vous pouvez vous y opposer à tout moment en décochant « Messages privés Discord de
            mes matchs et de mes équipes » dans <Link href="/profil#notifications">Mon profil</Link> — vos notifications push
            gardent leurs propres réglages. Le site garde ce choix le temps du compte, au titre d&apos;une{" "}
            <strong>obligation légale</strong> (c&apos;est ce qui lui permet de continuer d&apos;honorer votre opposition — cette conservation ne relève donc pas du droit d&apos;opposition) ; il figure dans
            l&apos;export de vos données. Les alertes et le programme d&apos;arbitrage adressés aux
            arbitres et administrateurs relèvent de l&apos;<strong>exécution du service</strong> et ne
            se coupent pas ainsi (<Link href="/rgpd/registre#t04">registre, T04</Link>). Quand un membre du
            staff tranche un litige, corrige un résultat acquis, impose un abandon ou suspend une validation
            automatique, le site vérifie s&apos;il est membre d&apos;une des équipes du match, ou l&apos;a quittée depuis son lancement, son premier report ou, à défaut, sa création (pour un abandon, de
            l&apos;équipe adverse de celle qu&apos;il retire) et, s&apos;il le joue, en
            avertit ses collègues : ce contrôle repose sur l&apos;<strong>intérêt légitime</strong> de
            l&apos;association à l&apos;impartialité de l&apos;arbitrage, et ce membre du staff peut s&apos;y opposer
            (section <a href="#exercer-vos-droits">« Exercer vos droits »</a>). L&apos;inscription d&apos;un caster
            sur un match et son retrait (avec le motif d&apos;un retrait
            d&apos;office) sont notés au journal du staff sur Discord sans nommer personne (« un caster », « le staff ») ;
            les autres gestes du staff sur un match ou un tournoi (résultat validé, score enregistré, lancement forcé, hôte,
            diffusion, modification du tournoi, cartes de manche et règles de ban, têtes de série, étape avancée, équipes fantômes, image) aussi, avec les noms
            d&apos;équipe du match (« un joueur » en tournoi individuel), sans nommer leur auteur (« le staff », ou
            « un caster » pour la diffusion) ; cette ligne n&apos;ajoute rien aux journaux du serveur, où un litige tranché,
            un résultat corrigé ou une validation suspendue garde sa trace nominative (<Link href="/rgpd/registre#t05">registre,
            T05</Link>), sauf, quand elle n&apos;a pu être rédigée, le geste et le numéro du match ou du tournoi, sans auteur.
            Une rediffusion posée, changée ou retirée est notée au journal du staff sur Discord (le match,
            ses noms d&apos;équipe, « un joueur » en tournoi individuel, et le lien de la vidéo, publique, qui montre la chaîne qui l&apos;a diffusée) sans nommer son auteur ; le
            statut de caster autonome d&apos;un membre du planning changé par le staff est noté au journal du staff sur Discord sans nommer
            personne ; les journaux du serveur gardent l&apos;auteur de ces deux gestes et, pour le second, le compte visé (<Link href="/rgpd/registre#t05">registre, T05</Link>).
            Une date butoir de planification posée, changée ou retirée par le staff est notée au journal du staff sur Discord
            (le tournoi et le match) sans nommer son auteur ; les journaux du serveur gardent son auteur, comme pour un horaire de match (<Link href="/rgpd/registre#t05">registre, T05</Link>).
            Quand un administrateur attribue ou retire un rôle de plateforme (administrateur, arbitre, caster, prod, community
            manager, recruteur, développeur), y compris sur son propre compte, où il ne peut pas se retirer l&apos;administration, le
            journal du staff sur Discord le note sans nommer personne ; les journaux du serveur gardent son auteur,
            l&apos;identifiant du compte visé et les rôles enregistrés, au titre de l&apos;intérêt légitime
            (administration de la plateforme), auquel la personne concernée peut s&apos;opposer (section{" "}
            <a href="#exercer-vos-droits">« Exercer vos droits »</a> ; <Link href="/rgpd/registre#t05">registre, T05</Link>).
            Un administrateur peut réduire ses droits sur une de ses sessions aux rôles de plateforme qu&apos;il choisit
            (« Incarner un rôle » ; aucun rôle : « vue joueur », le site vu comme un joueur), {PLAYER_VIEW_MAX_HOURS} heures au plus : rien n&apos;en est dit
            sur Discord ; les journaux du serveur gardent son pseudo, son identifiant, le sens de la bascule (entrée ou
            retour) et, à l&apos;entrée, les rôles incarnés — un retour imposé par le retrait de son administration peut nommer l&apos;administrateur qui l&apos;a retirée, avec
            l&apos;identifiant du compte et le nombre de sessions —, selon leur rotation, au titre de l&apos;intérêt légitime (administration de la plateforme), auquel il
            peut s&apos;opposer ; l&apos;échéance et les rôles incarnés sont notés sur la session, n&apos;agissent plus après le retour,
            l&apos;échéance ou le retrait de l&apos;administration, et s&apos;effacent au retour fait avant l&apos;échéance, sinon au plus tard avec la session
            (<Link href="/rgpd/registre#t05">registre, T05</Link>).
            Un rôle de plateforme s&apos;affiche aussi comme un titre (administrateur, arbitre…) sur votre fiche de joueur,
            que lit tout membre connecté, quels que soient vos réglages de visibilité ; le rôle développeur, qui
            n&apos;ouvre que la lecture de la documentation technique du site et du bot (publiée sur GitHub), n&apos;y
            paraît pas (<Link href="/rgpd/registre#t01">registre, T01</Link>).
          </p>
          <p id="messages-d-equipe">
            <strong>Messages privés Discord d&apos;équipe.</strong> Le bot vous écrit aussi en privé, dans la langue
            de votre compte et sans nommer qui agit (le nom de l&apos;équipe seul), quand une équipe vous invite, quand
            le staff vous propose de reprendre une équipe fantôme, quand la propriété de votre équipe vous est
            transférée et, si vous gérez une équipe (propriétaire ou manager), quand un joueur demande à la rejoindre
            (sans le nommer) — seulement à un identifiant Discord rattaché ou à un tag certifié, sinon la
            notification push seule. Une même équipe ne vous écrit qu&apos;une fois par sorte de message toutes les{" "}
            {TEAM_INVITE_NOTICE_COOLDOWN_HOURS} h ; une équipe ou un compte ne fait écrire qu&apos;à{" "}
            {TEAM_INVITE_NOTICES_DAILY_CAP} joueurs, et vous ne recevez l&apos;avis que de{" "}
            {TEAM_INVITE_NOTICES_PER_PLAYER_CAP} équipes dans ce délai (une équipe dont vous avez été membre n&apos;y
            entre pas) ; au-delà de {TEAM_NOTICE_DMS_HOURLY_CAP} invitations, reprises ou propriétés annoncées par
            heure pour tout le site, l&apos;avis ne part qu&apos;en notification push. L&apos;invitation, elle, reste
            dans <Link href="/profil#invitations">Mon profil</Link>. Ces messages reposent sur l&apos;
            <strong>intérêt légitime</strong> de l&apos;association à la constitution des équipes ; vous pouvez
            vous y opposer à tout moment en décochant « Messages privés Discord de mes matchs et de mes équipes »
            dans <Link href="/profil#notifications">Mon profil</Link> — la notification push garde ses propres
            réglages (<Link href="/rgpd/registre#t03">registre, T03</Link>).
          </p>
          <p id="message-du-staff">
            <strong>Messages du staff d&apos;un tournoi.</strong> Pendant les inscriptions ou le tournoi en cours, le
            staff qui gère les tournois peut écrire aux participants d&apos;un tournoi, depuis sa page ou depuis
            Discord (commande /message-tournoi) : les membres actuels des équipes inscrites selon les catégories
            qu&apos;il choisit (joueurs, managers, capitaines, propriétaires, tous) et les joueurs d&apos;un tournoi
            individuel — une équipe qui a abandonné n&apos;est plus visée. Le message vous arrive en message privé
            Discord (identifiant rattaché ou tag certifié) et en notification push, dans la langue de votre compte,
            signé « le staff du tournoi » ; l&apos;auteur ne voit que des nombres (dont combien n&apos;ont pas de
            Discord ou ont coupé ces messages), jamais vos noms. Le texte
            n&apos;est gardé ni par le site ni par le bot ; seul un compteur borne chaque membre du staff à{" "}
            {STAFF_MESSAGE_SENDS_PER_WINDOW} envois par tournoi sur {STAFF_MESSAGE_WINDOW_MINUTES} minutes, et
            s&apos;efface ensuite. L&apos;envoi est noté au journal du staff sur Discord, gardé un an, sans nommer
            son auteur ni citer le texte ; les journaux du serveur gardent son auteur et la longueur du texte, selon leur
            rotation. Base : l&apos;<strong>intérêt légitime</strong> de l&apos;association au bon déroulement des
            tournois ; vous vous y opposez en coupant le sujet « Messages du staff des tournois » dans{" "}
            <Link href="/profil#notifications">Mon profil</Link>, ce qui coupe aussi le message privé
            (<Link href="/rgpd/registre#t04">registre, T04</Link> ; <Link href="/rgpd/registre#t05">T05</Link> ;{" "}
            <Link href="/rgpd/registre#t08">T08</Link>).
          </p>
          <p id="test-messages-prives">
            <strong>« Tester mes MP ».</strong> Depuis <Link href="/profil#comptes">Mon profil</Link>, ce bouton
            demande au bot de vous envoyer un court message privé de test, dans la langue de votre compte, pour
            vérifier qu&apos;il peut vous joindre — seulement à votre propre compte Discord rattaché, et seulement si
            votre tag est certifié ; le message ne porte ni lien ni nom de personne. La case « Messages privés Discord
            de mes matchs et de mes équipes » ne s&apos;applique pas à ce test, que vous demandez vous-même, et un
            test remis ne la recoche pas. Le résultat (message remis, messages privés fermés, absent des serveurs
            BlueGenji, bot injoignable) ne s&apos;affiche qu&apos;à vous et le site ne l&apos;enregistre pas ; un
            message non remis (messages privés fermés ou absent des serveurs) laisse au journal du staff sur Discord
            une ligne qui en donne l&apos;issue en nombres (remis, introuvables, injoignables), et un envoi que le bot
            ne parvient pas à faire, une ligne qui donne l&apos;erreur — sans nommer personne (
            <Link href="/rgpd/registre#t05">registre, T05</Link>). Normalement au plus {DM_TEST_HOURLY_LIMIT} essais
            par heure : ce plafond vit en mémoire et repart de zéro quand le site redémarre. Le numéro de votre compte
            et l&apos;heure de chacun de vos essais y sont gardés seulement, soixante et une minutes au plus après
            votre dernier clic sur le bouton, pour les plafonds d&apos;essais. Base : l&apos;
            <strong>exécution du service</strong> que vous demandez (<Link href="/rgpd/registre#t04">registre, T04</Link>).
          </p>
          <p id="arbitre-designe">
            <strong>Arbitre désigné d&apos;un match.</strong> Un membre du staff qui peut arbitrer (permission
            d&apos;arbitrage, tag Discord certifié et, pour un match Overwatch, BattleTag tiré d&apos;un compte Battle.net rattaché — un BattleTag tapé à la main n&apos;y suffit pas) prend un match, ou le staff le lui
            confie. Son pseudo et, dans un tournoi Overwatch seulement (en Marvel Rivals, on ne s&apos;invite pas par
            BattleTag), son BattleTag (même masqué) sont alors présentés dans
            les fenêtres « Contacts » et de lancement du match et sur la page du match (qui reprend aussi, aux seules parties du match — jamais aux arbitres sans rôle sur ce match —, les contacts des équipes), aux mêmes parties et aux mêmes moments que les
            contacts du match : aux deux équipes et aux arbitres dès que ses deux adversaires sont connus et
            jusqu&apos;à sa fin, à ses casters le temps du match ; le pseudo seul y paraît dès que la fenêtre de
            lancement montre le match. Son tag Discord certifié est aussi présenté, dans la fenêtre « Contacts » et sur la page du match, aux seules parties du match — à ses deux équipes dès que ses deux adversaires sont connus et jusqu&apos;à sa fin, à ses casters le temps du match — jamais aux arbitres sans rôle sur ce match ni dans la fenêtre de lancement (s&apos;il caste aussi le
            match, son tag et son BattleTag suivent la règle des casters : ses parties ne les lisent que le temps du match, fenêtre de lancement comprise, les autres arbitres dès que ses deux adversaires sont connus). Le staff qui gère les tournois lit à tout moment, dans la fenêtre « Arbitrage » d&apos;un match, le pseudo de son arbitre désigné et des comptes qui peuvent arbitrer. Tout membre connecté lit aussi son pseudo seul (jamais son BattleTag) sur la carte et la page
            d&apos;un match, jusqu&apos;à la déclaration de son score ou la fin du tournoi ; les visiteurs sans compte ne lisent que « Arbitre désigné ». Son
            « Prêt » est attendu comme celui des équipes et des casters ; seuls les parties du match et les arbitres en lisent le relevé, dans les
            fenêtres « Contacts » et de lancement et sur la page du match — l&apos;état du lancement, public, peut toutefois laisser deviner s&apos;il est prêt. S&apos;il ne remplit plus ces conditions ou
            devient joueur du match avant son lancement, il n&apos;est plus montré (et en est retiré avant le lancement) ; l&apos;arbitrage
            d&apos;un compte supprimé est retiré de tous ses matchs. Quand un autre que lui le lui retire (le staff,
            un autre arbitre à qui le match est confié, l&apos;autogestion, son opposition retenue) ou qu&apos;il lui est retiré d&apos;office, il
            en est prévenu en notification push seulement, avec le motif. Ces gestes (hors retrait sur opposition, voir ci-dessous), l&apos;autogestion d&apos;un match,
            sa première carte et les cartes choisies dans le pool de la manche (par le staff ou, en autogestion, par une équipe du match) sont notés au journal du staff sur Discord sans nommer personne, et un match qui
            entre en lancement sans arbitre ni autogestion est signalé aux arbitres. Sa présentation aux parties
            du match relève de l&apos;<strong>exécution du service</strong> dès qu&apos;il a accepté la version 7 ou une suivante
            des conditions d&apos;utilisation, qui la prévoient (section « Contacts de match ») ; son but est que les
            parties sachent qui arbitre et, en Overwatch, puissent l&apos;ajouter en jeu ; tant qu&apos;il ne l&apos;a pas
            acceptée, elle relève de l&apos;<strong>intérêt légitime</strong> (même but), et il peut s&apos;y
            opposer par le formulaire de signalement (catégorie RGPD). L&apos;affichage de son pseudo à tout membre connecté relève de
            l&apos;<strong>intérêt légitime</strong> (que les membres sachent qui arbitre un match), avec le même droit d&apos;opposition ; la présentation de son tag Discord certifié aux parties du match relève, depuis le 6 novembre 2026, de l&apos;<strong>exécution du service</strong>, strictement nécessaire à son fonctionnement minimum (sans lui, les parties ne peuvent pas joindre leur arbitre), une fois la version 9 des conditions ou une suivante acceptée par l&apos;arbitre (avant cette acceptation, l&apos;intérêt légitime, avec le même droit d&apos;opposition) — une fois cette version acceptée, ce tag n&apos;a pas d&apos;opposition propre ; retenue, son opposition d&apos;arbitre (à sa présentation avant la version 7 — avant la version 9 pour son tag Discord —, ou à l&apos;affichage de son pseudo aux membres) le retire de tous ses matchs non terminés (le staff en désigne un autre ; ses matchs terminés gardent leur arbitre) et l&apos;empêche d'en prendre un ou de s&apos;en voir confier un tant qu&apos;elle n'est pas levée (à sa seule demande, par ce même formulaire), et continue de valoir une fois la version 7 ou une suivante acceptée ; la date à laquelle elle est retenue reste sur son compte, pour continuer de l&apos;honorer (<strong>obligation légale</strong>), et figure dans l&apos;export de ses données, jusqu&apos;à sa levée par le staff ou la suppression du compte ; le journal du staff sur Discord n&apos;en note que le geste et sa levée, sans nommer personne ni ses matchs, et les journaux du serveur l&apos;auteur du geste et l&apos;identifiant du compte de l&apos;arbitre (retenue, avec le nombre de matchs dont il est retiré). Il peut se retirer d&apos;un match à tout moment, le staff
            pouvant lui confier de nouveau ce match (sauf opposition retenue), sans avis ; tant qu&apos;il n&apos;a pas accepté la version 7 ou une suivante, la fenêtre
            d&apos;acceptation couvrant les pages des tournois, il s&apos;en retire en le demandant par ce même formulaire. Le recueil de son « Prêt » relève aussi de l&apos;exécution
            du service, les arbitres agissant pour l&apos;association (<Link href="/rgpd/registre#t04">registre, T04</Link>) ; l&apos;avis du retrait, envoyé en notification push, relève du consentement donné en les activant (<Link href="/rgpd/registre#t12">registre, T12</Link>).
          </p>
          <p id="salons-vocaux">
            <strong>Salons vocaux d&apos;équipe.</strong> Dans un tournoi qui a l&apos;option « Salons vocaux d&apos;équipe »
            (éteinte par défaut), le bot Discord de l&apos;association ouvre, à partir de {VOICE_CHANNEL_LEAD_MINUTES} minutes avant l&apos;heure d&apos;un
            match (au premier passage du site dans ce délai, le tournoi en cours et publié, le match programmé, prêt ou dont le score attend sa confirmation, ses deux équipes connues), un salon vocal de {VOICE_CHANNEL_CAPACITY} places pour chacune de ses deux
            équipes, au nom de l&apos;équipe — jamais pour une entrée en tournoi individuel, dont le nom serait un pseudo, ni pour un
            match contre une équipe fantôme. Le lancement du match n&apos;en dépend pas : il se lance comme dans tout autre tournoi. Pour savoir si un salon est vide, le bot tient
            en mémoire, en permanence (option allumée ou non), sans jamais l&apos;enregistrer, l&apos;état vocal (identifiant Discord du membre et de sa session vocale, salon où il se trouve, micro ou son coupés par lui ou par la modération, partage d&apos;écran ou caméra actifs, demande de parole et mise en sourdine de scène), avec la fiche de membre que Discord y joint (sa fiche sur le serveur, dont pseudo, surnom, avatar, rôles, dates d&apos;arrivée et de boost, exclusion temporaire), des membres du serveur Discord de
            l&apos;association, tel que Discord le lui transmet — celui des autres serveurs où il est présent lui parvient aussi, mais il
            ne le garde pas (la fiche de membre jointe, si : en mémoire, à jour de Discord, perdue à l&apos;arrêt du bot) ; le site ne reçoit et ne garde que l&apos;identifiant du salon, les numéros du match et de l&apos;équipe, les heures de création et de rendu (ou d&apos;une panne du bot, et si elle touchait tout le bot, ou d&apos;un rendu refusé) — aucune donnée d&apos;utilisateur : jamais qui se trouve dans un salon, ni combien ; la page du match dit seulement à ses parties et au staff si chaque salon est ouvert, bientôt ouvert ou indisponible, ce que tout membre connecté peut lire ; un visiteur sans compte n&apos;en voit rien. Les salons sont ouverts à qui voit la catégorie des matchs ; l&apos;arbitrage (arbitres et administrateurs, jamais qui joue le match) peut vider le salon ouvert d&apos;une équipe, et le propriétaire, un manager ou le capitaine d&apos;une équipe le salon de sa propre équipe, jamais celui de l&apos;adversaire (le site lit alors son équipe et ses rôles pour le vérifier, sans rien en garder) : le bot en déconnecte tous les occupants, qu&apos;il lit dans l&apos;état vocal tenu en mémoire, sans rien en garder, en journaliser ni en dire au site, et le salon reste ouvert ; pour un vidage par l&apos;arbitrage, le journal d&apos;activité du staff sur Discord le note sans nommer son auteur, les journaux du serveur nomment cet auteur (pseudo et numéro de compte), avec le match et l&apos;issue, sauf s&apos;il est l&apos;arbitre désigné du match, jamais nommé ; un vidage par l&apos;équipe n&apos;est noté ni dans ces journaux ni sur Discord ; dans les deux cas, le journal d&apos;audit de Discord garde les déconnexions (leur nombre et le motif du vidage, tels que Discord les y inscrit). Le salon est rendu au bot quand le match ou le tournoi est supprimé, quand le match est terminé (score validé),
            retombé en attente, sorti du programme ou resté sans score validé {VOICE_CHANNEL_LATE_HOURS} heures après son horaire, quand l&apos;équipe sort de l&apos;appariement, quand une entrée en tournoi individuel ou une équipe fantôme entre dans le match, ou quand le tournoi n&apos;est plus en cours (terminé, ou ramené avant son départ), est de nouveau masqué ou éteint
            l&apos;option, ou quand le match est reporté à plus de {VOICE_CHANNEL_LEAD_MINUTES} minutes (ses salons rouvrent {VOICE_CHANNEL_LEAD_MINUTES} minutes avant sa nouvelle heure) ; le bot le supprime dès qu&apos;il est vide (au plus tard {VOICE_BOT_RELEASED_MAX_HOURS} heures et {VOICE_BOT_SWEEP_MINUTES} minutes après son rendu, même occupé, bot en marche ; si Discord l&apos;en empêche, il réessaie à chaque balayage, et s&apos;il ne peut plus lire le salon{" "}
            {VOICE_BOT_ABANDONED_MAX_HOURS} heures après sa création ou sa reprise, il l&apos;oublie : le salon reste alors jusqu&apos;à ce que la
            modération du serveur le supprime ; un salon jamais rendu est supprimé s&apos;il est vide {VOICE_BOT_UNRELEASED_MAX_HOURS} heures
            après sa création ou sa reprise — occupé, il reste tant qu&apos;il l&apos;est, et le bot le supprime au premier balayage qui le trouve vide ; déplacé hors de la catégorie des matchs, le bot cesse de le
            suivre sans le supprimer et il relève de la modération du serveur — comme après une suppression par la modération ou un oubli par le bot, un nouveau salon est alors ouvert à
            l&apos;équipe si son match n&apos;a pas encore de score validé, est à moins de {VOICE_CHANNEL_LEAD_MINUTES} minutes de son horaire ou l&apos;a passé, et n&apos;a pas dépassé son horaire de plus de {VOICE_CHANNEL_LATE_HOURS} heures ; un salon supprimé par la modération avant d&apos;être rendu au bot est, lui, recréé aussitôt par le bot sans ces conditions, sous le nom qu&apos;il portait (celui de l&apos;équipe, sauf si la modération l&apos;a renommé), puis rendu et supprimé comme tout autre salon (chaque recréation fait repartir les délais du bot, et ceux du site dès sa revérification suivante), sauf si plus de {VOICE_BOT_UNRELEASED_MAX_HOURS} heures ont passé depuis sa création, sa reprise ou sa dernière recréation, ou s&apos;il a déjà été recréé {VOICE_BOT_RECREATE_MAX} fois en {VOICE_BOT_RECREATE_WINDOW_MINUTES} minutes (compte tenu en mémoire par le bot, qui repart de zéro à son redémarrage) — à défaut (bot arrêté, recréation en échec ou écartée), le site en rouvre un aux conditions ci-dessus ; si le bot redémarre, ou oublie l&apos;ancien identifiant, avant que le site n&apos;apprenne celui du salon recréé (à sa revérification suivante), un rendu par l&apos;ancien identifiant peut clore la ligne du site sans rendre ce salon, et un vidage par l&apos;ancien identifiant n&apos;en déconnecte personne ; le bot le traite alors comme un salon jamais rendu : supprimé s&apos;il est vide {VOICE_BOT_UNRELEASED_MAX_HOURS} heures après sa recréation, gardé tant qu&apos;il est occupé), et le site efface sa ligne {VOICE_ROW_RETENTION_DAYS} jours après que le bot a repris le salon ou a dit ne plus le suivre (salon déjà supprimé, sorti de la catégorie ou oublié) (hors les
            copies de sauvegarde chiffrées) ; sans cette réponse du bot, la ligne n&apos;est jamais close : s&apos;il refuse de reprendre le salon, le site le lui rend de nouveau environ une fois par minute, puis une fois par heure passé {VOICE_BOT_UNRELEASED_MAX_HOURS} heures après la création du salon actuel, sans limite ; s&apos;il est indisponible, au fil de l&apos;activité du site (au plus environ une fois par minute) tant qu&apos;il l&apos;est — sauf un salon que le bot dit ne jamais pouvoir suivre (identifiant ou clé invalides), dont la ligne est close aussitôt. Hors vidage, les journaux du serveur ne gardent des salons que des lignes techniques (numéro du match, identifiant du salon, code d&apos;erreur), sans donnée de joueur ; le bot écrit aussi au salon de journal privé du staff, que lit le staff, des messages techniques sur les salons (identifiant d&apos;un salon et erreur de Discord quand sa suppression, sa recréation ou son suivi échouent, bilan ou échec d&apos;un balayage, alerte de permission manquante), sans donnée de joueur, gardés un an. Le bot garde de chaque salon une fiche sans nom (identifiant du salon, numéros du match et de
            l&apos;équipe, heures de création et de rendu), effacée avec le salon (une recréation la reporte sur le salon neuf, avec une nouvelle heure de création) ou quand il l&apos;oublie — gardée sans limite tant que le salon, jamais rendu, reste occupé, qu&apos;il le lit sans pouvoir le supprimer ou que
            Discord lui répond par une autre erreur — (hors les copies de sauvegarde chiffrées et la copie non chiffrée de la base du bot gardée avant une restauration). Ses autres délais s&apos;entendent à un
            balayage près (au plus {VOICE_BOT_SWEEP_MINUTES} minutes de plus). Le journal d&apos;audit de Discord garde la création et la
            suppression de chaque salon, avec son nom, et les déconnexions d&apos;un vidage (leur nombre et leur motif, tels que Discord les y inscrit), lisible par l&apos;administration du serveur, pour la durée que Discord fixe. Ces salons relèvent de l&apos;<strong>intérêt légitime</strong> de l&apos;association (bon déroulement des tournois : réunir chaque
            équipe avant son match) ; rejoindre un salon reste un choix, sans effet sur le lancement du match (<Link href="/rgpd/registre#t18">registre, T18</Link>).
          </p>
        </div>
      </section>

      {/* DESTINATAIRES ET TRANSFERTS — art. 13.1.e et f */}
      <section id="destinataires" className={styles.section}>
        <header className={styles.head}>
          <div>
            <span className="eyebrow">SECTION 09 · RGPD · ARTICLES 13 ET 44 À 46</span>
            <h2 className={styles.sectionTitle}>Destinataires et transferts</h2>
          </div>
        </header>
        <div className={styles.prose}>
          <p>
            Le site et le bot Discord de l&apos;association sont hébergés{" "}
            <strong>en France</strong>, sur un Raspberry Pi installé à Caen, par un bénévole de
            l&apos;association (voir les{" "}
            <Link href="/mentions-legales#hebergement">mentions légales</Link>), et leurs
            sauvegardes chiffrées sont stockées <strong>en Allemagne</strong>. Vos données
            n&apos;en sortent que vers les destinataires suivants — les trois derniers ne
            voient passer que ce que vous échangez vous-même, par courriel ou par téléphone, avec
            l&apos;association ou avec la personne à contacter pour vos demandes relatives à vos
            données, sans passer par le site :
          </p>
          <ul>
            <li>
              <strong>Discord</strong> (États-Unis) : les messages privés du bot (code de
              connexion, horaires et rappels de match, notifications), les salons réservés au staff et
              l&apos;annonce des matchs diffusés dans le salon #live, qui ne portent aucun pseudo de joueur
              — sauf cette annonce en tournoi individuel, qui nomme les joueurs par leur pseudo public, et
              l&apos;alerte AutoMod qu&apos;elle peut faire parvenir au salon d&apos;alertes des modérateurs ;
              les salons vocaux d&apos;équipe d&apos;un match, au nom de l&apos;équipe, dans les tournois qui en ont l&apos;option ;
              et la connexion par Discord, si vous la choisissez.
            </li>
            <li>
              <strong>Google et Blizzard</strong> (États-Unis) : seulement si vous vous connectez
              par l&apos;un d&apos;eux, qui vous authentifie en responsable de son propre traitement.
            </li>
            <li>
              <strong>Le service de push de votre navigateur</strong> (Google, Mozilla, Apple ou
              Microsoft) : seulement si vous activez les notifications, et il ne reçoit que des
              messages chiffrés qu&apos;il ne peut pas lire.
            </li>
            <li>
              <strong>Hetzner</strong> (Allemagne) : les sauvegardes, <strong>chiffrées avant
              envoi</strong> avec des clés que Hetzner ne détient pas — Hetzner les stocke sans
              pouvoir les lire, dans l&apos;Union européenne.
            </li>
            <li>
              <strong>Spiceworks</strong> (États-Unis) : le portail de support de l&apos;association,
              seulement si vous y ouvrez un ticket ou y êtes désigné. Spiceworks est{" "}
              {SPICEWORKS_PROCESSOR_FRAMEWORK} (<Link href="/rgpd/registre#t15">registre, T15</Link>).
            </li>
            <li>
              <strong>Microsoft</strong> (Outlook.com) : la messagerie personnelle de la personne à
              contacter pour vos demandes relatives à vos données est hébergée par Microsoft sur un
              compte personnel, sans contrat de sous-traitance. Un courriel que vous envoyez à{" "}
              {DATA_CONTACT_NAME}, et la réponse qu&apos;il vous adresse par courriel, y passent sans chiffrement propre
              à l&apos;association : Microsoft peut donc les lire (durée : section{" "}
              <a href="#exercer-vos-droits">« Exercer vos droits »</a>).
            </li>
            <li>
              <strong>Google</strong> (Gmail) : le courriel de l&apos;association est une messagerie
              Gmail, en cours de passage à Google Workspace. Un courriel que vous lui envoyez, et sa réponse, y passent sans chiffrement
              propre à l&apos;association : Google peut donc les lire (durée : section{" "}
              <a href="#exercer-vos-droits">« Exercer vos droits »</a>).
            </li>
            <li>
              <strong>Les opérateurs téléphoniques</strong> de la personne à contacter et de
              l&apos;association : seulement si vous les appelez ou leur laissez un SMS ou un
              message vocal.
            </li>
          </ul>
          <p>
            <strong>Encadrement des transferts.</strong> Parmi ces services, ceux qui peuvent
            traiter ou héberger des données aux États-Unis — pas les opérateurs téléphoniques —
            le font sur le fondement suivant :{" "}
            {transferBasis(ALL_TRANSFER_RECIPIENTS)} ; pour Spiceworks, {SPICEWORKS_SCC_FALLBACK}.
            Quant aux plateformes de diffusion, le site ne fait que lier leurs chaînes : il ne leur
            transmet rien et n&apos;intègre aucun de leurs lecteurs (paragraphe « Retransmission
            des matchs » ci-dessous).
          </p>
          <p>
            <strong>Sauvegardes.</strong> Elles sont stockées chez{" "}
            {HETZNER_BACKUP_FRAMEWORK} : <strong>aucun transfert hors de l&apos;Union</strong>.
            Archives de la base, images, logos masqués et journal des suppressions sont en outre{" "}
            <strong>chiffrés sur le Raspberry Pi avant tout envoi</strong>, avec des clés que
            détient le seul hébergeur du site, {DATA_CONTACT_NAME}, et qui ne sont jamais
            transmises à Hetzner ; l&apos;envoi est chiffré en transit (HTTPS/TLS).
          </p>
          <p id="retransmission">
            <strong>Retransmission des matchs.</strong> Un match de tournoi peut être diffusé en
            direct et enregistré sur <strong>YouTube, Twitch ou Kick</strong>, par la chaîne de l&apos;association
            ou d&apos;un ou plusieurs casters : chaque caster rejoint un stream du match ou ouvre le sien,
            avec le lien de sa chaîne (obligatoire pour l&apos;ouvrir lui-même), publié avec le match ; le nom de la chaîne, lu dans ce lien (souvent le pseudo du caster), en est le texte visible. Ce stream part, avec son lien, quand
            plus aucun caster ne le tient ; seul le lien posé dans la configuration du direct du
            match, par un membre de l&apos;organisation, reste au match quand ses casters s&apos;en vont. Le lien qu&apos;un caster a fourni en ouvrant
            son stream ou dans « Configurer ma diffusion » part aussi à la suppression de son compte, matchs joués compris, même si un autre caster
            tient encore ce stream ; un membre de l&apos;organisation y indique, en posant le lien, s&apos;il est celui de
            l&apos;organisation — il reste alors au match, même si ce membre le caste — ou sa propre chaîne,
            qui part avec son compte. Un caster ne l&apos;indique jamais en ouvrant son propre stream ni dans
            « Configurer ma diffusion » : ce lien-là part toujours avec son compte (un lien qu&apos;un caster avait
            dit de l&apos;organisation avant le 10 novembre 2026 part avec ce stream quand plus aucun caster ne le
            tient). Un lien
            posé dans cette configuration avant que le site n&apos;enregistre qui le fournit n&apos;a pas d&apos;auteur
            connu et reste au match. Réenregistrer un lien déjà posé n&apos;en change pas l&apos;auteur.{" "}
            Le moment où un match passe à l&apos;antenne (« mode d&apos;antenne ») appartient au caster du match qui le pose,
            ou qui change un mode sans maître : seuls lui, l&apos;arbitre désigné du match et le staff qui a à la fois la
            permission d&apos;arbitrage et celle de diffusion le changent ou le retirent ensuite. Le site garde le compte de ce caster
            avec le match, l&apos;efface quand il quitte le match ou en est retiré avant son lancement (condition du cast plus
            remplie, ou devenu joueur du match), que le mode est retiré, ou que son compte est supprimé, et le lui laisse quand
            l&apos;arbitre désigné ou le staff change le mode, ou après le lancement, même s&apos;il ne remplit plus la condition ;
            avant le lancement, un caster qui ne remplit plus la condition n&apos;est plus tenu pour le maître, et le premier
            changement qu&apos;un autre fait au mode efface son compte. Un mode posé par qui ne caste pas le match (staff, arbitre), ou
            dont le maître est parti ou, avant le lancement, ne remplit plus la condition, n&apos;a pas de maître : ce staff,
            l&apos;arbitre désigné et les casters du match le changent (les casters, sauf quand le match porte le lien de
            l&apos;organisation), et seuls ce staff et l&apos;arbitre le retirent (il part aussi quand le dernier caster quitte le match,
            ou que le staff l&apos;en retire, sans qu&apos;aucun stream reste). L&apos;arbitre désigné d&apos;un match peut aussi, pour ce
            seul match, modifier ou retirer le lien d&apos;un caster et configurer la diffusion de l&apos;organisation.{" "}
            Un match peut aussi avoir une <strong>prod</strong>, qui assure la production de son direct :
            un membre qui a ce rôle s&apos;y place ou y est placé par le staff ou le planning ; son pseudo est montré avec le
            match comme celui des casters (avant le lancement, tant qu&apos;il remplit les conditions), gardé avec le match et
            retiré des matchs pas encore lancés si son compte perd ce rôle, est suspendu ou joue désormais le match,
            et des matchs pas encore joués s&apos;il est supprimé ; la prod est prévenue (réglable dans « Mon profil ») quand un autre qu&apos;elle la place ou l&apos;en retire, par le staff, le planning ou d&apos;office ; sa place prise ou quittée et ces gestes sont
            notés sans nom au journal du staff sur Discord, l&apos;auteur d&apos;un geste du staff et le compte visé dans les journaux du serveur ; base : intérêt légitime, la prod
            pouvant quitter un match pas encore joué et s&apos;y opposer par le formulaire de signalement (<Link href="/rgpd/registre#t16">registre, T16</Link>).{" "}
            Un caster peut aussi donner, pour un cast précis, un <strong>BattleTag propre à ce
            match</strong>, qui remplace alors celui de son profil là où ce dernier était montré (fenêtres
            « Contacts » et de lancement, page du match : aux mêmes personnes et aux mêmes moments — parties
            du match, ses autres casters et arbitres —, dans un tournoi Overwatch seulement) : il est gardé avec son inscription de caster, part avec elle et à la suppression du compte, n&apos;est jamais
            recopié sur son profil ni présenté comme prouvé, et le réglage « BattleTag OW » du profil ne le
            masque pas — c&apos;est le caster qui le donne, pour ce match, au titre de l&apos;exécution du
            service (<Link href="/rgpd/registre#t04">registre, T04</Link>).{" "}
            {STREAM_NOTICE_SHOWN} {STREAM_NOTICE_SERVICE} Depuis la version 11 des conditions
            d&apos;utilisation (section « Retransmission des matchs »), cette diffusion relève ainsi de
            l&apos;<strong>exécution du service</strong>, et non plus de l&apos;intérêt légitime : il n&apos;y a
            plus d&apos;opposition par « nom neutre ». Ce qui touche les casters (voix, pseudo, lien de leur
            chaîne, mode d&apos;antenne) et les liens de diffusion et de rediffusion publiés sur le site relève
            de la même base, que la même section des conditions prévoit (le caster que le planning place : intérêt légitime, comme la prod).
            Les spectateurs, eux, voient la diffusion sur la plateforme, qui traite leurs données en
            responsable de son propre traitement (<Link href="/rgpd/registre#t16">registre, T16</Link>). Au
            début d&apos;un match diffusé, le bot l&apos;annonce dans le salon #live du serveur Discord de
            l&apos;association, en un message par soirée (quatre heures depuis le premier direct) qui liste à
            leur heure les matchs en direct, ceux programmés d&apos;ici la fin de la soirée dont la diffusion doit s&apos;ouvrir à leur heure de début et ceux terminés
            (« Terminé », avec leur score), et qui est modifié à chaque début et à chaque fin de match, jusqu&apos;à quatre heures après la fin de la soirée (quand il ne peut plus être modifié, un nouveau message sans mention prend le relais ; l&apos;ancien reste dans le salon) ; il mentionne @everyone pour la chaîne officielle de
            l&apos;association, le seul rôle StreamViewer pour toute autre chaîne. Il donne le nom des deux équipes (jamais le pseudo
            de leurs joueurs) ou, en tournoi individuel, le <strong>pseudo public BlueGenji</strong> des
            deux joueurs (le pseudo de sa fiche, modifiable dans Mon profil, sans effet sur un message de soirée qui n'est plus modifié : sans changement, le pseudo Discord ou le
            BattleTag repris à la création du compte, voire le nom du compte Google pour un compte Google créé avant
            le 30 septembre 2026 ; jamais l&apos;identifiant Discord numérique ; « un joueur » pour une
            entrée sans compte, un compte supprimé ou une inscription antérieure au 16 octobre 2026), celui du tournoi et le
            lien de la diffusion. Ce pseudo repose lui aussi sur
            l&apos;<strong>exécution du service</strong> : l&apos;annonce fait partie du tournoi individuel
            auquel le joueur s&apos;inscrit — un joueur qui
            ne veut pas voir son pseudo dans cette annonce ne s&apos;inscrit pas au tournoi individuel. Si
            une règle AutoMod de Discord bloque ou signale une annonce, son texte (pseudo compris en tournoi
            individuel) peut parvenir au salon d&apos;alertes des modérateurs du serveur, où l&apos;alerte
            reste. À la suppression du compte du joueur, les modérateurs suppriment à la main les alertes qu&apos;ils
            parviennent à identifier, sans garantie de toutes les retrouver : dès la demande de suppression, le site en
            avertit le staff dans son journal d&apos;activité sur Discord, sans nommer le joueur (seuls y figurent le tournoi,
            le jour et une heure de chaque soirée #live d&apos;un tournoi individuel où il a pu paraître). L&apos;alerte n&apos;est
            pas supprimée sur demande autrement ; elle relève, elle aussi, de
            l&apos;exécution du service depuis la version 11 des conditions. Un match listé dans
            ce message avant son passage à l&apos;antenne, programmé dans la soirée pour une diffusion ouverte à son heure de début, ne laisse aucune trace sur
            le site : le site ne garde que la trace de l&apos;annonce d&apos;un match à son passage à l&apos;antenne
            (<Link href="/rgpd/registre#t16">registre, T16</Link>), qui figure, en tournoi individuel, dans
            l&apos;export de vos données — ni le texte du message, ni la liste des matchs programmés qu&apos;il donne. Vos
            inscriptions de caster (avec votre « Prêt » et le BattleTag que vous avez donné pour ce cast, et la marque de celles que le planning a posées), vos places de prod (avec la même marque), les liens de chaîne que vous avez fournis, les matchs dont vous
            êtes l&apos;arbitre désigné et ceux dont vous avez posé le mode d&apos;antenne figurent aussi dans l&apos;export de vos données. Ces annonces restent dans le salon tant
            que le salon #live existe ; à la suppression du compte d&apos;un caster, le message d&apos;une soirée encore en
            cours est remis à jour sans le lien de sa chaîne s&apos;il garde un autre lien — sinon, ou une fois la soirée
            finie, il le garde. L&apos;équipe, le joueur ou le caster concerné peut demander la
            suppression de ces annonces par le bouton « Signaler
            un problème », catégorie RGPD.
          </p>
          <p id="planning">
            <strong>Planning des casts et arbitres.</strong> Les arbitres, casters et prods (rôle de
            plateforme qui organise la production d&apos;un direct) ont une page « Planning » : pour chaque
            créneau (un match planifié, ou un tournoi entier quand ses matchs ne sont pas planifiés) et
            chaque rôle qu&apos;ils tiennent, ils y donnent leur disponibilité (disponible, absent, à voir) et
            leur préférence ; un caster y dit aussi s&apos;il diffuse seul (« caster autonome »), ce que le staff
            des tournois peut régler pour lui, en l&apos;en prévenant. Un calcul propose les attributions selon ces réponses et
            la charge de chacun (semaine en cours et {PLANNING_HISTORY_WEEKS} semaines précédentes) ; ses
            propositions restent provisoires jusqu&apos;à leur confirmation, par un administrateur ou d&apos;office par le site ; le staff des tournois peut, lui, désigner ou retirer quelqu&apos;un à la main, une désignation à la main étant ferme d&apos;emblée. Le site garde, avec chaque attribution, qui l&apos;a
            posée et son historique (pose, confirmation, retrait, avec le compte qui a agi par le planning, sans compte quand le site agit de lui-même). Les attributions et
            le réglage « caster autonome » se lisent par les arbitres, casters, prods et administrateurs
            connectés, le motif d&apos;une proposition du calcul (préférence, charge) n&apos;y paraissant, hors le
            staff des tournois et la personne concernée, que comme « Calcul » ; les disponibilités et
            préférences de tous, par le seul staff des tournois (arbitres et administrateurs). Par le
            planning, confirmer ou désigner l&apos;arbitre d&apos;un match, ou retirer son arbitre désigné, agit
            sur le match lui-même, comme un geste du staff : le journal du staff sur Discord note chaque
            changement d&apos;arbitre du match sans nommer personne et l&apos;arbitre
            retiré par un autre que lui en est prévenu par notification, rien de cela quand un invité (marque décrite plus bas) quitte le planning (<Link href="/rgpd/registre#t04">registre, T04</Link> et{" "}
            <Link href="/rgpd/registre#t05">T05</Link>). De même, quand personne ne tient encore le cast d&apos;un match (caster ou prod) en dehors du planning, les
            casters et la prod qu&apos;une attribution confirmée ou posée à la main y désigne y sont placés,
            s&apos;ils remplissent les conditions du cast ou de la prod et ne jouent pas le match : leur pseudo
            paraît alors avec le match comme une inscription de cast ou une prod placée (<Link href="/rgpd/registre#t16">registre, T16</Link>), un caster placé sur une diffusion encore sans lien est invité à donner celui de sa chaîne,
            et quitter l&apos;attribution (désistement, retrait à la main par le staff) les en retire, sauf sur un
            match joué ; une inscription faite par le caster lui-même, ou une prod prise par la personne ou posée par le staff depuis le match, reste ; ces gestes sont notés sans nom au journal du staff sur Discord, l&apos;auteur d&apos;un geste du staff et les comptes visés dans les journaux du serveur. Les arbitres, casters et prods sont prévenus en
            message privé Discord et en notification push des nouveaux créneaux où ils peuvent tenir un rôle
            (un récapitulatif par vague), de leurs affectations confirmées ou posées à la main, et du
            désistement d&apos;une attribution confirmée sur un créneau où leur propre attribution est
            confirmée, un caster aussi de son statut de caster autonome changé par le staff ; le staff des tournois, d&apos;une place restée à pourvoir ou d&apos;une diffusion perdue faute de remplaçant (ligne sans nom au journal
            du staff sur Discord, sauf pour une place laissée par un invité ; le rôle paraît aussi « à pourvoir » sur le planning quand plus personne n&apos;y est confirmé, sans le motif). Aucun de ces messages ne nomme un
            joueur ni un membre du staff ; chacun de ces sujets se coupe dans les réglages de notifications
            de « Mon profil », ce qui coupe aussi son message privé. Chacun peut se désister d&apos;une
            attribution jusqu&apos;au début du créneau, avec un motif facultatif lu par le seul staff des
            tournois ; le site garde le désistement (rôle, date, motif, s&apos;il est tardif — moins de 24 h
            avant) avec l&apos;historique, et cherche automatiquement un remplaçant (un créneau compte au plus deux
            casters : quand l&apos;un d&apos;eux part et que l&apos;autre reste, la place n&apos;est pas forcément à pourvoir). Chaque créneau du planning se confirme d&apos;office à l&apos;approche de son début (délai réglé par un administrateur, 24 h au moins), ou plus tôt à la date butoir de planification de son match ; ses affectés en sont prévenus comme d&apos;une confirmation par un administrateur, et le site note, sans personne, quels créneaux ont été confirmés d&apos;office. Le staff qui attribue les rôles peut marquer un caster ou un prod comme « invité » : il garde ses autres droits mais sort du planning, rôle d&apos;arbitre compris s&apos;il le tient aussi (le planning ne le propose, ne le désigne ni ne le prévient plus, et il n&apos;en lit plus la page) ; la marque quitte les attributions à venir que lui donnait le planning comme un désistement (sa place déjà posée sur un match restant), sans avis à l&apos;invité, noté dans l&apos;historique du planning, que voit le staff des tournois, comme une sortie par le staff (l&apos;historique garde le compte de son auteur, sans le montrer), et efface ses disponibilités à venir, le passé restant ; elle reste sur le compte tant que le staff la laisse et que le compte est caster ou prod, s&apos;affiche sur « Mon profil », figure dans l&apos;export de vos données et part avec la suppression du compte ; chaque geste sur la marque est noté sans nom au journal du staff sur Discord, son auteur dans les journaux du serveur. Tout est effacé <strong>{PLANNING_RETENTION_DAYS} jours après le début du
            créneau</strong> (purge quotidienne), le réglage « caster autonome » quand le compte ne tient plus
            le rôle caster ; la suppression du compte emporte tout ce qui le concerne (les gestes faits comme
            staff restent, sans le désigner), l&apos;export de vos données le contient, gestes faits comme staff
            sur les attributions compris. Base : intérêt légitime de l&apos;association (organiser ses bénévoles),
            avec droit d&apos;opposition (<Link href="/rgpd/registre#t20">registre, T20</Link>).
          </p>
          <p>Le détail, par traitement, figure au registre ci-dessous.</p>
        </div>
      </section>

      {/* REGISTRE — public, sans demande à faire */}
      <section className={styles.section}>
        <header className={styles.head}>
          <div>
            <span className="eyebrow">SECTION 10 · RGPD · ARTICLE 30</span>
            <h2 className={styles.sectionTitle}>Registre des traitements</h2>
          </div>
          <span className={styles.meta}>{PROCESSING_ACTIVITIES.length} TRAITEMENTS</span>
        </header>
        <div className={styles.prose}>
          <p>
            {REGISTER_SCOPE} : finalités, données, durées de conservation, destinataires,
            transferts et mesures de sécurité. Il est <strong>public</strong> — consultable et
            téléchargeable par tous, sans compte ni demande. Voici chacun de ses traitements,
            avec sa base légale et sa durée de conservation ; le détail est au registre.
          </p>
          <p>{REGISTER_SCOPE_DETAIL}</p>
          {/* Lu du registre, jamais recopié : une fiche ajoutée y paraît d'elle-même. */}
          <ul className={styles.registerSummary}>
            {PROCESSING_ACTIVITIES.map((activity) => (
              <li key={activity.ref}>
                <Link href={`/rgpd/registre#${activity.ref.toLowerCase()}`}>
                  <strong>
                    {activity.ref} — {activity.name}
                  </strong>
                </Link>{" "}
                : {activity.purpose}. <em>Base légale</em> : {activity.legalBasis}.{" "}
                <em>Conservation</em> : {activity.retention.join(" ; ")}.
              </li>
            ))}
          </ul>
        </div>
        <div className={styles.registerActions}>
          <CyberButton asChild variant="primary">
            <a href="/rgpd/registre.csv" download>
              Télécharger le registre (tableur CSV)
            </a>
          </CyberButton>
          <Link className={styles.registerBack} href="/rgpd/registre">
            Consulter en ligne →
          </Link>
        </div>
      </section>

      {/* SECTION 11 — CONTACT */}
      <section id="exercer-vos-droits" className={styles.section}>
        <header className={styles.head}>
          <div>
            <span className="eyebrow">SECTION 11</span>
            <h2 className={styles.sectionTitle}>Exercer vos droits</h2>
          </div>
          <span className={styles.meta}>DÉLAI LÉGAL : 1 MOIS</span>
        </header>
        <div className={styles.prose}>
          <p>
            Pour exercer l'un de vos droits ou poser une question relative au
            traitement de vos données, écrivez ou téléphonez à la personne que
            l&apos;association a chargée de ces demandes, <strong>{DATA_CONTACT_NAME}</strong>,{" "}
            {DATA_CONTACT_ROLE} (coordonnées ci-dessous). Le formulaire
            « {REPORT_FORM_NAME} », présent en bas de chaque page, catégorie{" "}
            <strong>RGPD</strong>, et les coordonnées de l&apos;association (section&nbsp;01)
            restent aussi ouverts. Nous répondons dans un délai maximum
            d'<strong>un mois</strong> (art. 12 RGPD).
          </p>
          <p>
            Une demande reçue par courriel ou par téléphone (appel, SMS, messagerie vocale) —
            son contenu, votre adresse ou votre numéro, et souvent votre nom —, ainsi que la
            réponse envoyée par courriel ou par SMS, sont conservées le temps de la traiter, puis{" "}
            {REPORT_RETENTION_DAYS_AFTER_RESOLUTION} jours après sa clôture, avant d&apos;être
            supprimées de la messagerie ou du téléphone de la personne à contacter (registre,
            T11). Il en va de même d&apos;une demande adressée au courriel (Gmail) ou au téléphone
            de l&apos;association : conservée le temps de la traiter, puis{" "}
            {REPORT_RETENTION_DAYS_AFTER_RESOLUTION} jours après sa clôture. Une demande faite
            depuis le formulaire suit la règle de la section{" "}
            <a href="#signalements">« Signalements »</a>.
          </p>
          <p>
            Cette personne n&apos;est pas un délégué à la protection des données au sens de
            l&apos;article 37 du RGPD : l&apos;association reste responsable du traitement et
            de la réponse apportée à votre demande.
          </p>
        </div>
        <div className={styles.contactBlock} style={{ marginTop: 24 }}>
          <span className={styles.contactLabel}>{DATA_CONTACT_LABEL}</span>
          <span className={styles.contactValue}>
            {DATA_CONTACT_NAME}, {DATA_CONTACT_ROLE}
          </span>
          <span className={styles.contactSub}>
            Courriel :{" "}
            <ProtectedContact encoded={DATA_CONTACT_EMAIL_ENCODED} kind="email" owner={`de ${DATA_CONTACT_NAME}`} />
            {" · "}Téléphone :{" "}
            <ProtectedContact encoded={DATA_CONTACT_PHONE_ENCODED} kind="phone" owner={`de ${DATA_CONTACT_NAME}`} />
          </span>
          <span className={styles.contactSub}>
            Ou formulaire « {REPORT_FORM_NAME} », catégorie RGPD :
          </span>
          <div style={{ marginTop: 12 }}>
            <ReportProblemButton
              authenticated={Boolean(user)}
              initialCategory="RGPD"
              label="Faire une demande RGPD"
              cyber
            />
          </div>
        </div>
        <div className={styles.prose} style={{ marginTop: 20 }}>
          <p>
            Vous pouvez à tout moment, sans démarche préalable auprès de nous,
            introduire une réclamation auprès de la <strong>CNIL</strong> (Commission Nationale
            de l'Informatique et des Libertés) sur{" "}
            <a
              href="https://www.cnil.fr"
              target="_blank"
              rel="noreferrer"
              style={{ color: "var(--blue-300)", textDecoration: "underline", textDecorationColor: "rgba(90,200,255,0.3)" }}
            >
              cnil.fr
            </a>
            {/* NOSONAR S6772 — le point final suit le lien sans espace */}
            .
          </p>
          <p>
            <strong>Quand cette politique change</strong>, chaque utilisateur inscrit
            avant le changement en est informé à sa visite suivante, par une
            fenêtre qui résume ce qui change, et, s&apos;il ne revient pas, en message
            privé Discord ou par notification push s&apos;il les a activées. C&apos;est une information, dont la lecture ne retire aucun des droits
            décrits ci-dessus : aucun accord n&apos;est demandé — sauf, pour une nouvelle version des conditions d&apos;utilisation, celui que le site demande si vous ne l&apos;avez pas encore acceptée. Ce qui repose sur votre
            consentement se règle dans « Mon profil », sans perdre votre compte.
          </p>
        </div>
        <div className={styles.updateLine}>
          Dernière mise à jour : {updatedLabel}
        </div>
        {history.length > 0 && (
          <details className={styles.history}>
            <summary>Historique des versions ({history.length} changements)</summary>
            <ul>
              {history.map((change) => (
                <li key={change.id}>
                  <time dateTime={change.publishedAt}>{frenchDay(change.publishedAt)}</time> —{" "}
                  {change.title}
                </li>
              ))}
            </ul>
          </details>
        )}
      </section>
    </>
  );
}
