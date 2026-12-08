import type { ReactNode } from "react";
import { PLANNING_HISTORY_WEEKS, PLANNING_RETENTION_DAYS } from "@/lib/shared/planning";
import { DM_TEST_HOURLY_LIMIT } from "@/lib/shared/discord-dm-test";
import { STAFF_MESSAGE_SENDS_PER_WINDOW, STAFF_MESSAGE_WINDOW_MINUTES } from "@/lib/shared/tournament-staff-message";
import { PLAYER_VIEW_MAX_HOURS } from "@/lib/shared/player-view";
import { CyberButton } from "@/components/cyber";
import { LocaleLink } from "@/components/i18n/locale-navigation";
import { TranslationNotice } from "@/components/legal/TranslationNotice";
import { EnglishLegalLink } from "@/components/legal/EnglishLegalLink";
import { EnglishLegalText } from "@/components/legal/EnglishLegalText";
import { AudienceOptOutControl } from "@/components/privacy/AudienceOptOutControl";
import { AUDIENCE_MAX_ENGAGED_MINUTES, AUDIENCE_MIN_VISITORS, AUDIENCE_PAGE_PATH, AUDIENCE_RAW_RETENTION_MONTHS } from "@/lib/shared/audience";
import {
  TEAM_INVITE_NOTICE_COOLDOWN_HOURS,
  TEAM_INVITE_NOTICES_DAILY_CAP,
  TEAM_INVITE_NOTICES_PER_PLAYER_CAP,
  TEAM_NOTICE_DMS_HOURLY_CAP,
} from "@/lib/shared/team-invite-notice";
import { ReportProblemButton } from "@/components/reports/ReportProblemButton";
import { ProtectedContact } from "@/components/ui/protected-contact";
import { messagesFor } from "@/lib/server/i18n-messages";
import { ACCOUNT_DELETION_JOURNAL_RETENTION_DAYS, BACKUP_RETENTION_DAYS } from "@/lib/shared/account-deletion-journal";
import { ACCOUNT_REACTIVATION_DAYS, REACTIVATION_TICKET_MINUTES } from "@/lib/shared/account-deletion";
import { SUSPENSION_RETENTION_MONTHS } from "@/lib/shared/account-suspension";
import { CONNECTION_LOG_RETENTION_DAYS } from "@/lib/shared/connection-logs";
import {
  MODERATION_SUPPORT_PORTAL_URL,
  REPORT_RETENTION_DAYS_AFTER_RESOLUTION,
  REPORT_TARGET_NOTICE_COOLDOWN_HOURS,
} from "@/lib/shared/content-reports";
import { ASSOCIATION_NAME, ASSOCIATION_SEAT, DATA_CONTACT_NAME } from "@/lib/shared/legal-contact";
import { SUPPORT_TICKET_RETENTION_MONTHS, WEB_ACCESS_LOG_RETENTION_DAYS } from "@/lib/shared/legal-durations";
import {
  DATA_CONTACT_ROLE_EN,
  NOTIFIER_FOLLOW_UP_EN,
  REPORT_FORM_NAME_EN,
  STREAM_NOTICE_SERVICE_EN,
  STREAM_NOTICE_SHOWN_EN,
  WEB_ACCESS_LOG_FIELDS_EN,
  copyrightNoticeElementsTextEn,
  monthsEn,
} from "@/lib/shared/legal-text-en";
import { LOGO_QUARANTINE_MONTHS } from "@/lib/shared/logo-quarantine";
import {
  ASSOCIATION_EMAIL_ENCODED,
  ASSOCIATION_PHONE_ENCODED,
  DATA_CONTACT_EMAIL_ENCODED,
  DATA_CONTACT_PHONE_ENCODED,
} from "@/lib/shared/obfuscated-contact";
import { formatPrivacyChangeDateIn, type PrivacyChange } from "@/lib/shared/privacy-changes";
import { ALL_TRANSFER_RECIPIENTS } from "@/lib/shared/processing-register";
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
  HETZNER_BACKUP_FRAMEWORK_EN,
  PROCESSING_ACTIVITIES_EN,
  REGISTER_SCOPE_DETAIL_EN,
  REGISTER_SCOPE_EN,
  SPICEWORKS_PROCESSOR_FRAMEWORK_EN,
  SPICEWORKS_SCC_FALLBACK_EN,
  transferBasisEn,
} from "@/lib/shared/processing-register-en";
import { PUSH_SUBSCRIPTION_RETENTION_DAYS } from "@/lib/shared/push-notifications";
import { groupedExtraBases, type DonneEntry } from "@/lib/shared/rgpd-policy";
import {
  DONNEES_PROFIL_EN,
  DONNEE_CONNEXIONS_EN,
  DONNEE_SAUVEGARDES_EN,
  DONNEE_TOURNOIS_EN,
  DROITS_EN,
  LEGAL_BASE_EN,
} from "@/lib/shared/rgpd-policy-en";
import {
  AUDIENCE_OPT_OUT_MAX_AGE_DAYS,
  SITE_VISITOR_RETENTION_MONTHS,
  SITE_VISIT_DETAIL_RETENTION_DAYS,
  SITE_VISIT_WINDOW_MINUTES,
  type AudienceOptOutReason,
} from "@/lib/shared/site-visits";
import { SITE_MINIMUM_AGE, TERMS_PATH } from "@/lib/shared/terms-of-use";
import {
  GETI_ALERT_COOLDOWN_MINUTES,
  GETI_ALERT_HIT_RETENTION_DAYS,
  GETI_ALERT_MAX_PER_USER,
} from "@/lib/shared/geti/alerts";
import { GETI_RETENTION_DAYS, GETI_RETENTION_MAX_DAYS } from "@/lib/shared/geti/ingest";
import { LOGIN_CODE_TARGET_WINDOW_HOURS, MAX_LOGIN_CODE_RESENDS_PER_REQUEST, MAX_LOGIN_CODE_TARGETS_PER_NETWORK } from "@/lib/shared/discord-code";
import { ExtraScopes } from "./ExtraScopes";
import styles from "./page.module.css";

/** Column headings of the data table, repeated by each mobile card. */
const DATA_COLUMNS = ["Data", "Purpose", "Legal basis", "Retention"] as const;

/** A cell of the data table (same markup as the French page). */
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

function DataRow({ entry, accent = false, mark = "" }: Readonly<{ entry: DonneEntry; accent?: boolean; mark?: string }>) {
  return (
    <tr role="row">
      <DataCell column={0}>{entry.donnee}</DataCell>
      <DataCell column={1}>
        <EnglishLegalText text={entry.finalite} />
      </DataCell>
      <DataCell column={2}>
        <span className={accent ? `${styles.badge} ${styles.badgeAccent}` : styles.badge}>{LEGAL_BASE_EN[entry.base]}</span>
        {/* Scopes in a row under the same basis: one badge (`groupedExtraBases`, cf. page FR). */}
        {groupedExtraBases(entry.extraBases).map((group) => (
          <div key={group.scopes.join("|")} className={styles.extraBase}>
            {/* Même base que la principale : pas de second badge identique, mais « including » (cf. page FR). */}
            {group.base === entry.base ? "including: " : <><span className={styles.badge}>{LEGAL_BASE_EN[group.base]}</span> </>}
            <ExtraScopes scopes={group.scopes} />
          </div>
        ))}
      </DataCell>
      <DataCell column={3}>
        {entry.duree}
        {mark}
      </DataCell>
    </tr>
  );
}

/** `2026-09-23` → `September 23, 2026`. */
const englishDay = (iso: string) => formatPrivacyChangeDateIn(iso, "en");

const NOTE_STYLE = { fontSize: 13, color: "var(--ink-dim)", fontFamily: "var(--font-mono)", letterSpacing: "0.03em" } as const;

/**
 * The privacy policy in English (lot 7b-2, D1): a translation of the French
 * page, which prevails — the notice says so and links to it. Same sections,
 * same anchors (`#audience`, `#signalements`, `#exercer-vos-droits`…), same
 * constants for every duration; the history lists the published changes with
 * their English titles.
 */
export function RgpdEn({
  authenticated,
  audienceOptOut,
  updatedLabel,
  history,
}: Readonly<{
  authenticated: boolean;
  audienceOptOut: AudienceOptOutReason | null;
  updatedLabel: string;
  history: readonly PrivacyChange[];
}>) {
  const { audience } = messagesFor("en").legal;
  return (
    <>
      {/* HERO */}
      <section className={`${styles.section} ${styles.heroSection}`}>
        <div className="fabric" />
        <span className="eyebrow">DATA PROTECTION · GDPR</span>
        <h1 className="display" style={{ marginTop: 16, maxWidth: 600 }}>
          Privacy<br /><span className="text-gradient">policy</span>
        </h1>
        <p style={{ marginTop: 20, fontSize: 15, color: "var(--ink-mute)", lineHeight: 1.7, maxWidth: 560 }}>
          BlueGenji only collects the data needed to run the platform and to measure how much it is visited.
          No resale of data, no advertising tracker, no third-party analytics tool, no targeted advertising.
          Site traffic is measured by the site itself: see <a href="#audience">Audience measurement</a>.
        </p>
        <TranslationNotice frenchHref="/rgpd" />
      </section>

      {/* SECTION 01 — CONTROLLER */}
      <section className={styles.section}>
        <header className={styles.head}>
          <div>
            <span className="eyebrow">SECTION 01</span>
            <h2 className={styles.sectionTitle}>Data controller</h2>
          </div>
          <span className={styles.meta}>WHO PROCESSES YOUR DATA</span>
        </header>
        <div className={styles.prose}>
          <p>
            The <strong>{ASSOCIATION_NAME}</strong> association — a French nonprofit (law of 1901),
            registered office: <span lang="fr">{ASSOCIATION_SEAT}</span>.
          </p>
          <p>
            Email: <ProtectedContact encoded={ASSOCIATION_EMAIL_ENCODED} kind="email" owner="of the association" />
            {" · "}Phone: <ProtectedContact encoded={ASSOCIATION_PHONE_ENCODED} kind="phone" owner="of the association" />
          </p>
          <p>
            Person to contact for your requests regarding your data: <strong>{DATA_CONTACT_NAME}</strong>,{" "}
            {DATA_CONTACT_ROLE_EN}. Email:{" "}
            <ProtectedContact encoded={DATA_CONTACT_EMAIL_ENCODED} kind="email" owner={`of ${DATA_CONTACT_NAME}`} />
            {" · "}Phone:{" "}
            <ProtectedContact encoded={DATA_CONTACT_PHONE_ENCODED} kind="phone" owner={`of ${DATA_CONTACT_NAME}`} />
          </p>
          <p>
            He is not a data protection officer within the meaning of Article 37 of the GDPR: the association
            remains the data controller. You can also make a request by the means given in section&nbsp;11.
          </p>
        </div>
      </section>

      {/* SECTION 02 — DATA COLLECTED */}
      <section id="donnees-collectees" className={styles.section}>
        <header className={styles.head}>
          <div>
            <span className="eyebrow">SECTION 02</span>
            <h2 className={styles.sectionTitle}>Data collected</h2>
          </div>
          <span className={styles.meta}>WHAT WE STORE</span>
        </header>
        <div className={styles.prose}>
          <p>
            The player account asks for no real name, no phone number, no postal address: it relies on game
            usernames. Three exceptions, outside the account: a copyright report states its author&apos;s name; a
            request regarding your data sent by email or by phone carries its sender&apos;s address or number,
            and often their name; and the board members and volunteers presented on the site appear there under
            their name, with their agreement (register, T07 and T11). Google sends the name of your account with
            your picture: since September 30, 2026, it is neither used nor kept, an account created through
            Google receives a neutral username that you replace in My profile, and the picture copied from
            Google or Discord stays hidden until you choose to show it. An account created through Google
            before that date may have received the name of that account as its username, and its Google picture
            may have been copied and displayed: nothing was changed there automatically. Each account linked to
            Google and created before that date is informed of this once at its next visit, and can change its
            username and picture, or hide the latter, in My profile.
          </p>
          <p>
            <strong>Mandatory and optional data.</strong> To exist, an account only needs a means of logging in
            — the Google, Discord or Blizzard identifier of the chosen provider — and a site username, assigned
            automatically at creation. It also keeps a language, French or English (French by default), set at
            login or chosen in My profile, used to write your push notifications and the site&apos;s Discord direct
            messages to you (messages in Discord channels stay in French): it is not optional, but you can change it in My profile (until you next log in from a page
            in the other language). Without a means of logging in, no account can be created: public pages
            remain readable, but you can neither join a team nor register for a tournament. The provider also
            sends what the table describes for it, which comes with the login: the Discord username from
            Discord, the BattleTag from Blizzard (kept up to date at each login as long as the Battle.net
            account is linked; if it gives none, a BattleTag typed in by hand stays, without being treated as
            verified — for a Battle.net account already linked with a BattleTag before this change (October 31, 2026), from your next login with Battle.net), the picture from Google or Discord (copied, and hidden until you show it). What
            you fill in yourself (game usernames entered, certification of the Discord tag, uploaded avatar,
            adulthood) is optional, and the account works without it, with three limits: a tournament may require,
            to register, a certified Discord tag or a linked Battle.net account, and a member of the streaming
            staff cannot register as the caster of a match without a certified Discord tag or, in an Overwatch match, without a linked Battle.net account (a BattleTag taken from that Battle.net account, not typed in by hand); lastly, without a certified Discord tag,
            no match Discord direct message is sent to you.
          </p>
          <p id="donnees-salons-vocaux">
            <strong>Team voice channels.</strong> In a tournament with that option, the association&apos;s Discord bot
            opens a voice channel for each team of a match; the site never records who is in them (only a clearing
            of a channel by the referees or administrators can name its author, in the server logs). What it keeps,
            what the bot holds in memory and for how long: paragraph{" "}
            <a href="#salons-vocaux">“Team voice channels”</a>.
          </p>
          <p id="annonces-geti">
            <strong>Overwatch recruitment posts.</strong> The site copies, to gather them on a search page, the public
            posts of the announcement channels of the association&apos;s Discord server (looking for a player, a team, a
            substitute, staff, a scrim, a cast): those a member writes there, and those GETI Bot — the bot of a
            third-party announcement network, which sends each post to every subscribed Discord server — relays there.
            What is kept: the post&apos;s text, its author&apos;s Discord username and identifier, the server of origin of a
            relayed post, the dates and the criteria read automatically in the text (rank, division level, role, region, platform,
            language, availability and target dates, stated minimum age, team name, closed post), as well as the message as the bot passed it (to redo that reading when it improves), with no link to an account of the site — whether the author has one or not. A
            scrim search is kept {GETI_RETENTION_DAYS.lfs} days after its publication in the association&apos;s channel
            (for a relayed post, that of its relay), the other posts {GETI_RETENTION_DAYS.lfp} days. Deleting the post
            from the channel removes it from the site at once, editing it replaces the previous version — for a relayed
            post, when GETI Bot deletes or edits its relay, which the association does not control. A deletion made
            while the bot is stopped is only seen at its next reading of the channels, within the last 5,000 messages of
            each channel, and so is a message erased by its author&apos;s ban from the Discord server, which Discord does
            not report to the bot; failing that, or if the channel is deleted or closed to the bot, the post leaves at the end of its retention period (an encrypted backup
            copy may keep the removed post or its previous version for {BACKUP_RETENTION_DAYS} days at most). A
            post&apos;s text may mention other people (a teammate, a contact): like the author, they can exercise their rights over the post that mentions them and obtain its removal.
            Basis: the association&apos;s legitimate interest (helping players and teams find each other), for posts that
            are already public; their author — including the author of a post relayed from another server, who cannot
            delete it here — can object and ask for removal (see{" "}
            <a href="#exercer-vos-droits">“Exercising your rights”</a>): their posts are then removed and no longer copied, the association keeping for that only the author&apos;s Discord identifier (or that of the targeted post), as long as the objection stands ({GETI_RETENTION_MAX_DAYS} days for a single post). Register of processing activities: record T21.
          </p>
          <p id="alertes-geti">
            <strong>Post alerts.</strong> On the posts page, a signed-in account can create alerts (
            {GETI_ALERT_MAX_PER_USER} at most): the site keeps the chosen category and filters, an optional name, the
            alert&apos;s state (active or paused — a paused alert is kept without notifying), its creation date and the
            date of the last notification, and a technical record of the posts already reported by each alert (the
            Discord message identifier), so that an alert does not notify twice of the same post while it stays on the site. When a new post
            matches, the account is notified by push notification on its subscribed devices and, if its Discord account
            is certified, by a Discord direct message delivered by the association&apos;s bot — at most once every{" "}
            {GETI_ALERT_COOLDOWN_MINUTES} minutes per alert, with neither a username nor the post&apos;s text: the
            alert&apos;s name and a link to the page filtered like it (the link therefore carries its filters), opened on
            the reported post. Its own post does not notify it when the post carries its author&apos;s Discord identifier
            (the Discord identifier linked to the account is compared with it, and nothing more is kept). A suspended
            account keeps its alerts but is no longer notified. The “GETI post alerts” topic in “My profile” turns both
            off. An alert is kept until the account deletes it; erasing the account removes all its alerts. The record
            of a post already reported leaves with the post as soon as it leaves the site (for instance deleted or emptied of
            its text, removed on objection or at the end of its retention period) — a post that comes back afterwards
            counts as new, and may therefore notify again —, at the latest after {GETI_ALERT_HIT_RETENTION_DAYS} days. The alerts and their records
            are included in the export of the account&apos;s data. Basis: performance of the service the account asked
            for. Register of processing activities: record T22.
          </p>
          <p id="age-minimum">
            <strong>Minimum age.</strong> You must be at least {SITE_MINIMUM_AGE} years old to create an account
            (<LocaleLink href={`${TERMS_PATH}#compte`}>terms of use</LocaleLink>). This is the association&apos;s
            choice: it uses the threshold below which a minor cannot consent alone to processing based on their
            consent for an online service (article 45 of the French Data Protection Act,{" "}
            <span lang="fr">loi Informatique et Libertés</span>), which is the case of the optional profile data;
            the account itself is based on the performance of the terms of use. The site does not ask for a date
            of birth and does not check age; adulthood, which is optional, remains a mere declaration. Membership
            of the association, separate from the account, follows the age requirement of its bylaws.
          </p>
        </div>
        <table role="table" className={styles.dataTable} style={{ marginTop: 24 }}>
          <thead role="rowgroup">{/* NOSONAR S6822 — `display: block` retire la sémantique de tableau */}
            <tr role="row">
              {DATA_COLUMNS.map((column) => (
                <th key={column} role="columnheader" scope="col">
                  {column}
                </th>
              ))}
            </tr>
          </thead>
          <tbody role="rowgroup">{/* NOSONAR S6822 — `display: block` retire la sémantique de tableau */}
            {DONNEES_PROFIL_EN.map((entry) => (
              <DataRow key={entry.donnee} entry={entry} />
            ))}
            <DataRow entry={DONNEE_TOURNOIS_EN} accent />
            <DataRow entry={DONNEE_SAUVEGARDES_EN} accent mark=" **" />
            <DataRow entry={DONNEE_CONNEXIONS_EN} accent mark=" ***" />
          </tbody>
        </table>
        <p id="effacement-complet" style={{ marginTop: 16, ...NOTE_STYLE }}>
          * An account that has played no match, is an entrant in no solo tournament that has started and organized no tournament that no one on the staff could take over is{" "}
          <strong>entirely erased</strong> at the end of the {ACCOUNT_REACTIVATION_DAYS} days following its deletion request, apart from
          connection data (***); its registrations for solo tournaments that have not started yet are withdrawn as soon as it is
          requested. Otherwise, at the same point, its profile data is erased and its username replaced by a borrowed
          username. Sessions (<code>__Host-bg_session</code> cookie) expire 30 days after login.
        </p>
        <p style={{ marginTop: 8, ...NOTE_STYLE }}>
          ** Deleted data remains for up to {BACKUP_RETENTION_DAYS} days in the encrypted backup copies, which
          cannot be edited one by one. If one of them ever had to be restored, the <strong>account
          deletions</strong> made since are applied again before the service resumes; other erasures after the
          archive (a tag or BattleTag removed, a means of logging in unlinked, a visibility or notification
          setting changed, a report purged, an objection to the copying of recruitment posts…) are not, and would come back with it. Uploaded images (avatar,
          logo) are removed from the backup within the hour.
        </p>
        <p id="donnees-connexion" style={{ marginTop: 8, ...NOTE_STYLE }}>
          *** At each login, the site notes the IP address retained by its proxy server, the date and time, and
          the means of logging in used. This data is kept for {CONNECTION_LOG_RETENTION_DAYS} days,{" "}
          <strong>even after the account is deleted</strong>, then erased: the association keeps it as the
          hosting provider of the content its members publish (logos, avatars, team names). No screen of the
          site displays it; it is only disclosed to a judicial authority that requests it. You find it in the
          export of your data as long as your account exists. Only logins are recorded: neither the source port
          of the connection, nor the creation or modification of content. The information provided when the
          account was created (username, provider identifiers) leaves with it; apart from this log, only the
          anonymized account (borrowed username) survives, with its tournament and team history, if it has one
          — subject to the encrypted backup copies (**), which erase themselves after {BACKUP_RETENTION_DAYS}{" "}
          days, to the record of the deletion in the log that replays it after a restoration (account number and
          creation date, {ACCOUNT_DELETION_JOURNAL_RETENTION_DAYS} days), and to the reports you sent, detached
          from your account but kept until their own deadline (section <a href="#signalements">“Reports”</a>), and to
          the #live announcements of a solo tournament, which keep your username in the Discord channel until they
          are deleted on request, and to the moderation alert for such an announcement blocked or flagged by AutoMod, which keeps your username — the staff is told of your request without you being named, and the moderators delete by hand the alerts they can identify, with no guarantee that all are found (<a href="#retransmission">“Match streaming”</a>);
          for a staff member, their refereeing actions and the platform roles they granted or removed, and, for an administrator, their impersonations of a role (and, until “Impersonate a role” arrived, for any holder of a platform role, developer included, their switches into and out of player view), remain named in the server logs, according to their
          rotation (<LocaleLink href="/rgpd/registre#t05">register, T05</LocaleLink>). The web server also keeps,
          for {WEB_ACCESS_LOG_RETENTION_DAYS} days at most, a technical log of each request (
          {WEB_ACCESS_LOG_FIELDS_EN}), for its security (<LocaleLink href="/rgpd/registre#t17">register, T17</LocaleLink>
          ).
          The site also keeps, in memory only, never in the database or in a log, the IP address of
          whoever calls its routes open without an account or before logging in (home page data and that of the association, volunteers and recruitment pages, the bot
          page and its live feed, the browser&apos;s security reports, report without an account, Discord
          login code, return from a login through Google, Discord or Battle.net — for that return, its IPv6 /64, /56 and /48 networks —, visit counter — for that counter, its IPv6 /64, /56 and /48 networks —, highlighted
          recruitment posts, published images, submission of the detailed audience statistics — for that submission, also its IPv6 /64 and
          /48 networks and a short digest of the browser), to cap their requests: two minutes at most after its last request, thirty-one
          minutes for a report without an account, sixteen for a Discord code and the return from a provider login (and, so that a single network — IPv4 address, or /56 prefix in IPv6 — sends at most {MAX_LOGIN_CODE_TARGETS_PER_NETWORK} code
          requests every {LOGIN_CODE_TARGET_WINDOW_HOURS} hours, not counting a code resent to whoever requested it, at most {MAX_LOGIN_CODE_RESENDS_PER_REQUEST} times per request, that network and a digest of each Discord tag or ID requested and of the token returned, {LOGIN_CODE_TARGET_WINDOW_HOURS} hours at most after the first request), and also as long as the
          bot page&apos;s live feed stays open (same register, T17). It likewise caps the actions of each
          logged-in account (including the export of its data, three per hour), with the account
          identifier kept in memory only — and, to sign out its other sessions, link a login method through the Google, Discord or Battle.net sign-in page, unlink one
          or request the account&apos;s deletion, the hash of the session acting, so that a stolen
          session cannot block these actions; for the reactivation of an account being deleted, the hash
          of its ticket, sixteen minutes at most —, one hour and one minute at most (one and a half minutes at most after the last request for previews of quarantined logos, reserved for moderation), twenty-four hours and
          one minute for the daily cap on match issue reports (same register, T17).
        </p>
        <p id="suppression-du-compte" style={{ marginTop: 8, ...NOTE_STYLE }}>
          <strong>Account deletion.</strong> Requested from “My profile”, it only becomes final after{" "}
          {ACCOUNT_REACTIVATION_DAYS} days. During that time, the account stays in the database but is no
          longer visible (its page answers “not found”), its sessions are closed and it can no longer be
          invited, registered or notified; signing in again lets you reactivate it, through an explicit
          confirmation (a suspended account can be reactivated too: it comes back suspended). As soon as it is
          requested, it is shown as anonymous wherever it appeared (borrowed username, no avatar or player-page
          link: past results, rankings, rosters, tournament pages); its real username, which stays reserved for
          it, and its avatar are kept apart for reactivation only, which gives them back (the username, shortened if needed, followed by “OG” if it was taken all the same — “OG2”, “OG3”… up to “OG10” if those are taken too, failing that the borrowed username; the avatar, unless moderation hid or deleted it in the meantime), and erased at the end
          of that time — a hidden avatar follows the reports rule instead. The request is also recorded in the off-database log that replays deletions after a
          backup is restored (account identifier and creation date, date of the request), and replaced, on
          reactivation, by a line carrying the date of the reactivation and that of the undone request (kept like the other lines), so that a restored backup does not
          bring the account back as pending deletion; a request still pending in the restored backup takes back the date recorded in the log (the period runs from the latest request). As soon as it is requested, and without being undone by reactivation, it leaves its
          teams (ownership goes to a co-owner, else a manager, else a captain, else another member, a suspended member coming only after all the others and a member whose own account deletion has been requested not being counted; a team left with
          no other member becomes a ghost team if it is entered in a tournament that hasn&apos;t finished, and is
          disbanded otherwise), its organised tournaments go to another staff member when someone can take them over, its registrations for a solo tournament that hasn&apos;t started yet are withdrawn, its casts of matches not yet completed, its referee assignments and its pending team invitations and join requests are withdrawn and its remaining matches in a running solo
          tournament where it never played are lost by forfeit (withdrawal from the standings in a standings-based tournament; a match still waiting for its opponent is lost once that opponent is known, at the following hourly pass). At the end of that time, the account is erased
          if it left nothing behind, anonymized (borrowed username) otherwise. During that time, moderation can
          still hide, restore or delete the avatar kept apart, like that of an active account; erasure only keeps
          the hash of an avatar moderation had already deleted (section <a href="#signalements">“Reports”</a>); an
          avatar moderation never deleted goes without leaving any hash. The staff log on Discord records the request, its reactivation and each registration withdrawal or forfeit it causes (one line per tournament for those), without
          naming the player (“a player”); for an account that may have appeared in #live in a solo tournament, the lines of the request also quote the tournament, the day and a time of each evening concerned, so that the moderators delete by hand the AutoMod alerts they can identify, with no guarantee that all are found (<a href="#retransmission">“Match streaming”</a>;{" "}<LocaleLink href="/rgpd/registre#t05">register, T05</LocaleLink>).
        </p>
      </section>

      {/* SECTION 03 — HISTORY & ACHIEVEMENTS */}
      <section id="suppression-et-palmares" className={styles.section}>
        <header className={styles.head}>
          <div>
            <span className="eyebrow">SECTION 03</span>
            <h2 className={styles.sectionTitle}>Tournament history & achievements</h2>
          </div>
          <span className={styles.meta}>LEGITIMATE INTEREST</span>
        </header>
        <div className={styles.prose}>
          <p>
            Competition results (scores, rankings, brackets) form a <strong>sporting record</strong>. As such,
            keeping them indefinitely is based on the association&apos;s <strong>legitimate interest</strong> and
            the collective memory of the French-speaking esports scene.
          </p>
          <p>
            Since October 2026, a score is entered <strong>map by map</strong>: each map carries the{" "}
            <strong>replay code</strong> of the game (the referees may do without it when the replay is lost), which
            makes it possible to watch it again in game — and so
            to read there the in-game identifiers of the players present, including a BattleTag hidden on the
            site. Since November 2026, these codes are <strong>public</strong>, map by map, as soon as the
            referees record the map played or the result is retained — even before the match ends, and for
            matches already played too: visible to everyone on the tournament page, on its page
            without an account and in the preview of a shared match link (see below), so that a match streamed
            live and one that is not offer the same information — never before: while a team proposal is
            pending, only the two teams of the match and the referees can read it —, and kept with the result they document (a detail that no longer explains
            it is erased); the account that entered them is only linked internally, and that link disappears
            when the account is deleted. The game itself is kept by the game&apos;s publisher: deleting your
            account here does not erase your in-game identifiers from a replay, and the codes remain attached to
            the result they document. The maps you entered appear in the export of your data. You can object to
            the publication of the replay code of a match you took part in (see “Your rights”): the association
            examines the request and, if it accepts it, removes the code from the result.
          </p>
          <p id="suivi-sans-compte">
            <strong>Following a tournament without an account.</strong> Since October 2026, the page of a
            published tournament can also be viewed without logging in, at <code>/suivre/tournois/…</code>:
            bracket, scores, rankings, names of the teams and usernames of the players taking part, usernames of a
            match&apos;s casters — what streams already show — and of its prod, as well as team logos and, for a solo
            tournament, the avatar of each player taking part (unless they hid it) and their internal account
            number, which carries their podium mark, and BlueGenji Survival penalties (entrant, round, points),
            without their reason or the referee who imposed them. The score of each map is shown there, and since
            November 2026 its replay code too (see above). Each match has its own page there
            (<code>/suivre/tournois/…/matchs/…</code>), and the “Share” button of a tournament or a match gives
            the link to its page without an account. Its <strong>preview</strong> — the image and text that
            Discord, X or a messaging app display under the link — shows the tournament&apos;s name, game,
            format, state, dates and number of entrants and the leading or winning team, otherwise its
            description published by the organizers; for a match, the round, the teams&apos; names and logos,
            the score or the forfeit and each map played with its name, score and replay code. It{" "}
            <strong>never takes a player&apos;s username</strong> from their account: in a solo tournament, the entrants are “Player 1” and “Player 2”,
            with no avatar. An unpublished tournament has no preview. The service that displays the preview
            keeps a copy of it under its own rules. The page is served from a shared copy, renewed at
            least every two and a half minutes: a username change, a hidden avatar or an account deletion
            may show up there with that delay. This page is excluded from search engines (<code>noindex</code>)
            and opens no session. Like any page of the site, its visit is counted by the audience measurement,
            unless you object (see “Audience measurement”); beyond that, the IP address of whoever reads it,
            signed in or not (its /64 network in IPv6) — like that of whoever reads a tournament&apos;s rules
            (<code>/regles/…?tournoi=…</code>) or causes a preview image to be rendered, preview services
            included — is only used there to limit the number of reads and of preview images rendered, and to
            measure the server&apos;s load without a single network being able to skew it; it stays in memory
            only, two minutes at most after its last request. You can object to your username being displayed (see
            “Your rights”).
          </p>
        </div>
        <div className={styles.highlight} style={{ marginTop: 20 }}>
          <strong>What this means in practice:</strong> statistics (number of tournaments played, scores,
          placements) are not erased when the account is deleted. On the other hand, everything that identifies
          the person is erased (Discord and game tags, login accounts, avatar, adulthood, roles — the only
          exception being the replay codes described above) and the username is replaced by a randomly drawn{" "}
          <strong>borrowed username</strong> (a name followed by ten random characters — six for some accounts whose deletion was requested before 10 December 2026 —, for example “AlphaFX-7f3k2q9x1m” — a form that marks a deleted account, without saying anything about the person): the record remains under this false name, and the player&apos;s
          page, kept only if they played at least one match, states that the account has been deleted; with no
          match played, the page is gone (page not found) and the links that led to it become plain text as you browse (a page already open keeps its link until it is reloaded). To do so, the page submits the names it displays to the site; against anyone trying to guess which accounts are in that case, the site keeps, in memory only and for 24 hours at most, a never-written fingerprint of the wrong names submitted for such an account: past four, its link stays, to the page not found, until the end of that period. An account that has never played a match has no record
          to preserve: it is erased entirely, with no remaining row — with two exceptions, where its row remains because it is the holder of something that survives: if it has <strong>organized</strong> a
          tournament that no one on the staff could take over, or if it is an entrant in a{" "}
          <strong>solo tournament</strong> that has already started or ended, whose entry bears its name. Its teams no longer keep the row:
          it leaves them as soon as deletion is requested. Its registrations for a solo tournament that has not started yet, where it played
          no match, are withdrawn as soon as deletion is requested.
        </div>
        <div className={styles.prose} style={{ marginTop: 20 }}>
          <p>
            <strong>Why legitimate interest.</strong> The interest pursued is to keep accurate the results,
            rankings and achievements, which also belong to the teams and players who competed for them: erasing a
            player&apos;s matches would rewrite the record of their teammates and opponents. What you should know:
          </p>
          <ul>
            <li>
              <strong>Pseudonymization, not anonymization:</strong> a username, a BattleTag or a Discord tag are
              personal data (online identifiers). The borrowed username replaces yours, but the record kept remains
              attached to rosters and to a team history through which you can, sometimes, still be recognized.
            </li>
            <li>
              <strong>Period:</strong> no retention period is defined for these results: they remain as long as the
              site exists. When an account is deleted, they are anonymized — the borrowed username described above
              replaces yours.
            </li>
            <li>
              <strong>Prior information:</strong> this policy informs users before any registration.
            </li>
            <li>
              <strong>Right to object:</strong> you can object to this retention by contacting us. Each request is
              examined in the light of article 21 of the GDPR: retention stops, unless there are compelling
              legitimate grounds that override your interests, rights and freedoms.
            </li>
          </ul>
        </div>
      </section>

      {/* SECTION 04 — YOUR RIGHTS */}
      <section id="vos-droits" className={styles.section}>
        <header className={styles.head}>
          <div>
            <span className="eyebrow">SECTION 04</span>
            <h2 className={styles.sectionTitle}>Your rights</h2>
          </div>
          <span className={styles.meta}>GDPR ART. 7.3, 15–21 · FRENCH DATA PROTECTION ACT ART. 85</span>
        </header>
        <ul className={styles.rightsList}>
          {DROITS_EN.map((droit, i) => (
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
            <h2 className={styles.sectionTitle}>Cookies & trackers</h2>
          </div>
          <span className={styles.meta}>NO THIRD-PARTY COOKIES</span>
        </header>
        <div className={styles.prose}>
          <p>
            BlueGenji uses <strong>no advertising cookie, no third-party analytics tracker</strong> (Google
            Analytics, Meta Pixel, etc.). The site&apos;s audience measurement sets no measurement cookie (only
            your possible objection is remembered by a cookie): it is described <a href="#audience">below</a>.
          </p>
          <p>
            Here is the list of everything the site sets or reads in your browser (cookies, local storage, session
            storage, cache):
          </p>
          <ul>
            <li>
              <strong>__Host-bg_session</strong> — httpOnly, sameSite=lax session cookie, lasting 30 days, set{" "}
              <strong>at login</strong>. It only contains a random token, which says nothing about you and allows
              you to be recognized on the platform; our servers only keep its hash (SHA-256), never the token
              itself, with the session it opens (including, for an administrator impersonating a role, the deadline of the impersonation and the roles impersonated; a past deadline, even one of the former player view, or one on an account that is no longer an administrator, may stay there, with no effect). It is deleted at logout. It replaces <strong>bg_session</strong>, which the site deletes if it
              still finds it.
            </li>
            <li>
              <strong>__Host-bg_reactivation</strong> — httpOnly, sameSite=lax cookie, set <strong>only</strong> when you log in
              again to an account whose deletion was requested, and deleted when you reactivate the account or choose not to reactivate it; otherwise it expires on its own. It lasts {REACTIVATION_TICKET_MINUTES} minutes at most and only contains a single-use random token followed by its
              seal (HMAC-SHA-256 under a server key, which makes an invented token be refused), of which our
              servers only keep the hash (SHA-256).
            </li>
            <li>
              <strong>__Host-bg_oauth</strong> — set <strong>for the duration of a login</strong> through Google, Discord
              or Blizzard, and deleted on return. It lasts ten minutes at most and only contains a single-use random
              token (anti-CSRF protection), for Google and Discord a single-use random PKCE verifier, the provider&apos;s name, the page to bring you back to, the purpose of
              the login (logging in or linking an account), whether you accepted the terms of use (with the version
              accepted, and whether you have just accepted them on the login page) and whether the
              login was started from a page of the site (otherwise neither the account language nor the acceptance of
              the terms is recorded). No personal identifier. It replaces <strong>bg_oauth</strong>, deleted in the same way.
            </li>
            <li>
              <strong>bg_suspension_notice</strong> — set only <strong>if a login is refused because your account
              is suspended</strong>, to display the decision on the login page, which erases it as soon as it is
              first read (ten minutes at most if it is never read). It only contains the reference of the decision,
              the facts relied on, the clause invoked and the expiry; it is readable only by the server (httpOnly).
            </li>
            <li>
              <strong>bg_recr_modal</strong> and <strong>bg_recr_banner</strong> — set only{" "}
              <strong>when the window of urgent recruitment announcements is shown to you</strong> (the first) or{" "}
              <strong>if you close the recruitment banner</strong> (the second), so as not to show them to you
              again. They only contain the numbers of the announcements concerned, never a personal identifier:
              they allow neither recognizing you nor following you from one site to another (sameSite=lax). The
              first lasts seven days, the second the duration of your visit.
            </li>
            <li>
              <strong>bg_recr_off</strong> — set only <strong>if you choose “Don&apos;t show again”</strong> in the
              window of urgent recruitment announcements (or if you untick the “My profile” box that controls it), so that it no longer opens on its own on this browser. It
              only contains the value “1”, never a personal identifier (sameSite=lax), and lasts one year. When
              you are logged in, the same choice is kept on your account, for your other devices; if it was made
              before logging in (or could not be saved to it right away), it is carried over to the account at login
              or on your next visit while logged in. On the account, it lasts as long as the
              account, is included in the export of your data and returns to the default when the account is
              deleted. You can undo this choice in “My profile”: the account then records that you turned the window
              back on (a mark kept until a new “Don&apos;t show again”, included in the export) and the cookie of
              that browser is deleted. From then on, no cookie is carried over to the account any more: a browser
              that holds it (set earlier, while logged out, or because it could not be saved to the account) only keeps the window closed there; only a new
              “Don&apos;t show again” made while logged in, or the “My profile” box, turns it off again on the
              account.
            </li>
            <li>
              <strong>bg_terms_later</strong> — <strong>no longer set</strong> since version 6 of the terms of use: accepting
              them can no longer be postponed. A cookie set earlier (value “1”, never a
              personal identifier) expires twelve hours at most after it was set, and is cleared earlier at login or
              logout.
            </li>
            <li>
              <strong>bg_a11y</strong> — set only <strong>if you turn on an accessibility setting</strong> (button
              on the left edge of the screen: contrast, font, focus…), to apply it as soon as the following pages
              are displayed. It only contains the list of chosen settings, never a personal identifier, lasts one
              year and disappears when you turn them all off.
            </li>
            <li>
              <strong>bg_match_focus</strong> and <strong>bg_power_ignore_perf</strong> — two values of your
              browser&apos;s local storage, <strong>never sent</strong> to the server. The first lightens the
              site&apos;s other tabs during your match (a randomly drawn tab number and a deadline of twenty minutes
              at most); the second remembers your choice to ignore the eco mode&apos;s performance detection.
            </li>
            <li>
              <strong>bg:last-visit-ping</strong> — a session storage value, erased when the tab is closed: the time
              of the last visit report, so as not to count the same load twice. It identifies no one and is never
              sent; what the server receives from a visit is described under{" "}
              <a href="#audience">Audience measurement</a>.
            </li>
            <li>
              <strong>Detailed audience statistics</strong> — nothing is stored in your browser: this
              measurement&apos;s script only reads there, on each page, the window&apos;s width (device class),
              on the first page of a visit the address of the site you came from (referrer), the Global
              Privacy Control and Do Not Track signals and the objection cookie below; what is sent to the server is described under{" "}
              <a href="#audience-detaillee">Detailed audience statistics</a>.
            </li>
            <li>
              <strong>bg_audience_optout</strong> — set only <strong>if you object to audience
              measurement</strong> (button of the <a href="#audience">Audience measurement</a> section), so as to
              stop reporting and recording your visits, and your page views for the detailed statistics. It only contains the value “1”, never a personal
              identifier, lasts {AUDIENCE_OPT_OUT_MAX_AGE_DAYS} days (thirteen months) and disappears if you turn
              measurement back on.
            </li>
            <li>
              <strong>bg_match_launch_dismissed</strong> — a session storage value, erased when the tab is closed,
              set <strong>if you close the launch window of a match</strong>: the match number and the step of its
              launch, so as not to reopen it in that tab. Never sent to the server.
            </li>
            <li>
              <strong>bg_cert_prompt_closed</strong> — a session storage value, erased when the tab is closed, set
              only <strong>if you close the window inviting you to verify your Discord tag (and your BattleTag, depending on the game and the account)</strong>{" "}
              (tournament page), so as not to reopen it in that tab. It only contains the value “1”, never an
              identifier of a person, and is never sent to the server. If you tick “Don&apos;t show again” — also
              kept if the window steps aside for another one (a match launch) —, that choice is not kept in the
              browser but on your account (date of the choice, included in the export, erased on anonymisation): it
              silences the invitation on every tournament and in all your browsers. The former local storage value{" "}
              <strong>bg_cert_prompt_off</strong> is no longer set: one left by an earlier visit is erased when a
              tournament page opens.
            </li>
            <li>
              <strong>bg_lazy_chunk_reload_at</strong> — a session storage value, erased when the tab is closed,
              set only <strong>if part of a tournament page could not load</strong> (after an update of the site):
              the time of the automatic reload that followed, so as not to reload more than once a minute. Never
              sent to the server.
            </li>
            <li>
              <strong>bg_rgpd_consent</strong> and <strong>bg_terms_consent</strong> — two local storage values,
              set on the login page <strong>when you continue</strong> after reading the information about your
              data and accepting the terms of use, so as not to present them to you again. They only contain a
              version number: a new version presents them to you again. The acceptance of the terms is also kept
              on our servers, with its version number, its date and where you gave it, when you accept them: when your account or a team is created,
              to manage a team, in the acceptance window shown to any logged-in account that has not accepted
              the version in force, or at a login started from the login page (click on Google, Discord or Blizzard, or
              submission of the code received on Discord) within ten minutes of accepting them
              there (an acceptance only kept by the browser, possibly another person&apos;s, is not carried
              over to an existing account).
            </li>
            <li>
              <strong>Service worker and “bg-offline” cache</strong> — the site installs in your browser,{" "}
              <strong>for every visitor</strong>, a small program (
              {/* NOSONAR S6772 — accolé voulu : « (/push-sw.js) » */}
              <code>/push-sw.js</code>) that caches a single page, the site&apos;s “offline” page, displayed instead
              of the browser&apos;s error when the network is down. This cache only contains that page, identical
              for everyone: no data about you. The same program receives notifications, only if you turn them on
              (see <a href="#notifications">Notifications</a>). It remains until you clear the site&apos;s data in
              your browser.
            </li>
          </ul>
          <p>
            <strong>bg:last-visit-ping</strong> and the reading done by the detailed audience statistics are part
            of audience measurement, whose conditions are described below: they fall within the exemption provided by the CNIL (the French data protection authority) for
            audience measurement trackers (guidelines of September 17, 2020), which requires a means of objecting
            and limited retention periods — both are described below. The other items do not require your
            consent: article 82 of the French Data Protection Act (<span lang="fr">loi Informatique et
            Libertés</span>) exempts trackers that are strictly necessary for the service you request, or whose
            sole purpose is to enable it. None of them is used for advertising or for tracking from one site to
            another.
          </p>
          <p>
            <strong>No third-party service is loaded in your browser</strong>, and no third-party cookie is set.
            Logging in through Google, Discord or Blizzard takes you to the provider&apos;s page, which brings you
            back here: the exchange that follows takes place between our server and theirs.
          </p>
        </div>
      </section>

      {/* AUDIENCE MEASUREMENT — register T06 */}
      <section id="audience" className={styles.section}>
        <header className={styles.head}>
          <div>
            <span className="eyebrow">SECTION 06 · AUDIENCE MEASUREMENT</span>
            <h2 className={styles.sectionTitle}>Audience measurement</h2>
          </div>
          <span className={styles.meta}>REGISTER T06 · T19</span>
        </header>
        <div className={styles.prose}>
          <p>
            <strong>Purpose.</strong> Knowing how much the site is visited: number of visits over 24 hours, 7
            days, 30 days and since the launch, and of unique visitors over 24 hours, 7 days, 30 days and{" "}
            {monthsEn(SITE_VISITOR_RETENTION_MONTHS)}. No third-party tool is used, and none of it is used for
            advertising.
          </p>
          <p>
            <strong>What is sent.</strong> When you arrive on the site, through any page (including the login
            page, before any account is created), your browser reports the path of that page to the server,
            without its parameters. Navigating from one page to another does not do so, and the same tab normally
            does not do it again for {SITE_VISIT_WINDOW_MINUTES} minutes; on the server side, several arrivals within{" "}
            {SITE_VISIT_WINDOW_MINUTES} minutes count as a single visit.
          </p>
          <p>
            <strong>What is recorded.</strong> The server computes a hash (HMAC-SHA-256, under a key derived from a
            secret that only it holds): it is derived from your account if you are logged in, otherwise from your IP address and your
            browser (user-agent). It records this hash, the page, the date and a “logged-in visitor” indicator (yes
            or no). Your IP address, your browser and your account identifier are never recorded as such; to cap the number of visits counted, the IP address (or its IPv6 /64, /56 and /48 networks) is kept in memory only, two minutes at most (register, T17).
          </p>
          <p>
            <strong>Pseudonymized data, not anonymous.</strong> Without the secret, no one can link a hash to a
            person. But the association holds it: it can recompute the hash of an account, or of an IP address
            combined with a browser, and find the corresponding visits. These hashes are therefore personal data
            within the meaning of the GDPR.
          </p>
          <p>
            <strong>Legal basis.</strong> The association&apos;s legitimate interest in knowing how much its site is
            visited (art. 6.1.f of the GDPR).
          </p>
          <p>
            <strong>Retention period.</strong> Visit details (hash, page, date) are erased after{" "}
            {SITE_VISIT_DETAIL_RETENTION_DAYS} days, after being added to a daily counter that only keeps the number
            of visits. To count unique visitors, the site also keeps one hash per visitor, without page but with the
            “logged-in visitor” indicator and the date of the last visit: it is erased{" "}
            <strong>{monthsEn(SITE_VISITOR_RETENTION_MONTHS)} after that last visit</strong> — including after an
            account is deleted, which does not erase it sooner. Hashes recorded before this rule are dated from when
            it was introduced, as their last visit had not been kept.
          </p>
          <p>
            <strong>Recipients.</strong> The association&apos;s staff. The totals (numbers of visits and visitors,
            without any hash) are also displayed by the Discord bot&apos;s <code>/stats-site</code> command, open to
            any member of a server where the bot is installed.
          </p>
          <p>
            <strong>Your right to object.</strong> You can object to this measurement (art. 21 of the GDPR) without
            having to ask. The site respects your browser&apos;s <strong>Global Privacy Control</strong> and{" "}
            <strong>Do Not Track</strong> signals, and the button below remembers your choice in this browser
            (<strong>bg_audience_optout</strong> cookie). A refused visit is not recorded: the server reads these
            signals itself. It is not even reported to the server when your browser exposes them to the page, as
            most do (an extension that only adds the header lets the report go, which the server then discards
            without computing anything). The objection applies to your future visits; for visits already recorded,
            the right is exercised like your other rights, by the means given in the{" "}
            <a href="#exercer-vos-droits">“Exercising your rights”</a> section.
          </p>
          <AudienceOptOutControl initialReason={audienceOptOut} text={audience} />
          <h3 id="audience-detaillee">Detailed audience statistics (register T19)</h3>
          <p>
            <strong>Purpose.</strong> Measuring the site&apos;s traffic page by page — page views,
            visits, each day&apos;s visitors, time spent, days and hours of visit — to present it, as
            aggregate figures only, to the association&apos;s partners and advertisers, on an unlisted
            public page ({AUDIENCE_PAGE_PATH}, absent from search engines and from the site&apos;s
            menus). That page also shows the number of tournaments played, matches played, teams and
            accounts on the site: totals, no person. No third-party tool is used.
          </p>
          <p>
            <strong>What is sent.</strong> For each page shown, your browser notes the type of page
            (home, a tournament&apos;s page…), never its exact address, a number or a name, the time
            spent with the tab visible (sent in slices, each capped at{" "}
            {AUDIENCE_MAX_ENGAGED_MINUTES} minutes), your device class (mobile, tablet,
            computer, from the window&apos;s width) and, for the first page of a visit, the name of
            the site you came from. These notes are sent to the server in batches. No cookie is set,
            nothing is kept in the browser, and your session is not read: the measurement does not
            know whether you are logged in.
          </p>
          <p>
            <strong>What is recorded.</strong> The server computes a daily hash (HMAC-SHA256) of your
            IP address (reduced to its /64 network in IPv6) and your browser, with a random salt drawn for the day (Paris time), kept in
            memory only (never in the database or in a log) and forgotten the next day, as
            soon as the day is counted (from 1:15 a.m.), or earlier if the site restarts: after that, no
            one, the association included, can recompute your hash (apart from an encrypted backup copy made
            before 10 December 2026, when the salt was still in the database, {BACKUP_RETENTION_DAYS} days at most), and you are only recognised for one
            day at most.
            It records
            this hash with the type of page, its language, the date and hour, the device class, the
            time spent and a referral family (direct access, search engine, Discord, social network,
            video platform, other website); never the page&apos;s exact address, nor the referring
            site, nor your IP address or browser as such. Known bots are not counted, and the
            administration pages (including creating and editing a tournament) and the report pages
            are not measured.
          </p>
          <p>
            <strong>Legal basis and consent exemption.</strong> The association&apos;s legitimate
            interest in making its audience known to its partners (art. 6.1.f GDPR). This measurement
            is exempt from consent (art. 82 of the French Data Protection Act): it is limited to
            measuring the site&apos;s audience, only produces aggregate figures, does not follow you
            from one site to another and is linked neither to your account nor to any other processing,
            conditions set by the CNIL; its detailed data are only kept{" "}
            {monthsEn(AUDIENCE_RAW_RETENTION_MONTHS)}, a period chosen by the association, below the 25
            months the CNIL allows.
          </p>
          <p>
            <strong>Retention period.</strong> Detailed page views are erased after{" "}
            <strong>{monthsEn(AUDIENCE_RAW_RETENTION_MONTHS)}</strong> (apart from the encrypted
            backup copies, {BACKUP_RETENTION_DAYS} days at most). Aggregate figures per day, without
            any hash, are kept with no limit: they no longer concern anyone. The daily salt is only
            kept in memory, never in the database or in a log, and no longer enters the backup copies
            (those made before 10 December 2026, when it was still in the database, may contain it with
            your page views of that day, {BACKUP_RETENTION_DAYS} days at most); it is forgotten the
            next day, as soon as the day is counted (from 1:15 a.m., Paris time), or earlier if the
            site restarts. Your IP address (and, in IPv6, its /64
            and /48 networks) and a short digest of your browser are only kept in memory, to cap each
            network&apos;s submissions: two minutes at most after your last request.
          </p>
          <p>
            <strong>Recipients.</strong> Anyone who has the link to the {AUDIENCE_PAGE_PATH} page, for
            the aggregate figures only (no breakdown there shows a group of fewer than{" "}
            {AUDIENCE_MIN_VISITORS} visitors from the same day; only each day&apos;s totals are given as
            they are); the association&apos;s technical manager, who hosts the site,
            for the database.
          </p>
          <p>
            <strong>Your right to object.</strong> The same as for the measurement above: your
            browser&apos;s Global Privacy Control and Do Not Track signals, or the button above, also
            stop this measurement — a browser that exposes these signals, or carries the objection
            cookie, sends nothing, and the server, which reads the signals it receives and that cookie
            again, records nothing. For page views already recorded, the daily hash can no
            longer lead back to you once the day is over; the right is exercised like your other
            rights (section <a href="#exercer-vos-droits">“Exercising your rights”</a>).
          </p>
        </div>
      </section>

      {/* REPORTS — copyright, appeals, hiding a logo or an avatar */}
      <section id="signalements" className={styles.section}>
        <header className={styles.head}>
          <div>
            <span className="eyebrow">SECTION 07 · REPORTS</span>
            <h2 className={styles.sectionTitle}>Reports, copyright and appeals</h2>
          </div>
          <span className={styles.meta}>DSA ART. 16 AND 20</span>
        </header>
        <div className={styles.prose}>
          <h3>1. Reporting a problem</h3>
          <p>
            The <strong>“{REPORT_FORM_NAME_EN}”</strong> button, at the bottom of every page, is open to{" "}
            <strong>everyone</strong>, with or without an account. You choose a category — “Copyright”, “Moderation”, “Bug”, “GDPR”, “Host” or “Other” — describe the problem and, when logged in, designate the players, teams or
            tournaments concerned. A <strong>copyright</strong> report states {copyrightNoticeElementsTextEn()}: this
            is what the EU Digital Services Act requires of a notice of illegal content (art. 16).{" "}
            <EnglishLegalText text={NOTIFIER_FOLLOW_UP_EN} /> <strong>In-game behavior</strong> (insults, cheating, unsportsmanlike play, dispute on
            Discord) is not reported through this form but on the{" "}
            <a href={MODERATION_SUPPORT_PORTAL_URL} target="_blank" rel="noopener noreferrer">
              association&apos;s support portal
            </a>{" "}
            (hosted by Spiceworks): the site sends nothing there, it is reached through a simple link. A ticket is
            kept there for as long as it takes to handle it, then {monthsEn(SUPPORT_TICKET_RETENTION_MONTHS)} after
            it is closed (<LocaleLink href="/rgpd/registre#t15">register, T15</LocaleLink>).
          </p>
          <ul>
            <li>
              <strong>Data</strong>: the category, the description, the items designated, the page the report comes
              from, the reporter&apos;s account if they are logged in, and the name and email address they provide.
            </li>
            <li>
              <strong>Legal basis</strong>: <strong>legal obligation</strong> for a request to exercise rights (GDPR
              category — GDPR, art. 6.1.c and 12), a notice of illegal content (copyright or moderation of content on
              the site — EU Digital Services Act, art. 16), a request sent to the hosting provider (art. 11 and 16) and an appeal
              (art. 20): no agreement box is asked for, the request is handled. For the other categories (bug,
              other), <strong>consent</strong>, collected by a box when sending and withdrawable through the GDPR
              category. The moderation decisions that follow on content or an account contrary to the terms of use
              (hiding, removal, suspension) are based, for their part, on the association&apos;s{" "}
              <strong>legitimate interest</strong> in enforcing its rules.
            </li>
            <li>
              <strong>Reply</strong>: a GDPR request, a request sent to the hosting provider, or an appeal requires an email
              address, except from an account whose Discord tag is certified — the site sends no email, the reply
              comes from the association, to the address provided or on Discord.
            </li>
            <li>
              <strong>Recipients</strong>: the association&apos;s administrators. An alert goes out on Discord (staff
              channel, direct message to the owner and the president) without the reporter&apos;s name, address or
              description, and without any player&apos;s username.
            </li>
            <li>
              <strong>Period</strong>: the time it takes to handle it, then {REPORT_RETENTION_DAYS_AFTER_RESOLUTION}{" "}
              days after archiving — extended as long as a logo or avatar hidden or deleted on the basis of the report
              can still be contested by its team or player, and raised to {LOGO_QUARANTINE_MONTHS} calendar months
              after archiving for a copyright or moderation report sent from an account, so that its author can
              contest the decision. A deleted account does not leave its username there. Once the logo or avatar is restored or deleted, the decision taken on it (point 4: moderation member who took it, outcome of its challenge) is erased with the report that prompted it, at the end of that report's retention period.
            </li>
          </ul>

          <h3>2. The persons targeted are notified</h3>
          <p>
            The players designated and the members of the teams designated receive a{" "}
            <strong>Discord direct message</strong> (if they have linked their Discord account or certified their
            tag) that leads to the report&apos;s page. There they read the reason and the description —{" "}
            <strong>never the reporter&apos;s identity</strong> (neither account, nor name, nor email address) — and only
            the items that concern them. So that repeated sending does not make the bot write in a loop, a person
            already targeted by another report less than {REPORT_TARGET_NOTICE_COOLDOWN_HOURS} hours earlier is not
            notified a second time: the new report remains viewable and can be contested through the form (“Appeal”
            category).
          </p>

          <h3>3. The right to contest</h3>
          <p>
            A person targeted can contest — a designated player, or a current member of a designated team —, from
            the report&apos;s page or through the <strong>“Appeal”</strong> category of the same form. The author of a copyright or moderation report
            can, for their part, contest the decision taken — including a decision not to act — through the same
            category, once the report has been archived, if they sent it from their account. The appeal is filed
            under the original report and read by the administrators, who are notified of it on Discord. Contesting
            an <strong>already archived report reopens it</strong>. Neither the author of the report nor the persons
            targeted are informed of the appeal; it is kept and erased with the report it concerns.
          </p>

          <h3>4. A reported logo or avatar: hidden, then restored or deleted</h3>
          <p>
            Rather than immediately deleting a reported team logo or player avatar, the association can{" "}
            <strong>hide</strong> it: it immediately stops being online (the file leaves the folder served by the
            site), and it is kept separately, offline. The team members, or the player, receive a direct message
            setting out the reasons for the decision (reason, facts relied on, clause of the terms of use invoked),
            the means of redress and the <strong>date of permanent deletion</strong>.
          </p>
          <ul>
            <li>
              <strong>Period</strong>: {LOGO_QUARANTINE_MONTHS} calendar months, counted from the hiding — the period
              for contesting a moderation decision that the EU Digital Services Act sets for online platforms (art.
              20.1), and that the association applies.
            </li>
            <li>
              <strong>Without a challenge</strong>, the image is permanently deleted when the period ends, from the
              site as from its backups.
            </li>
            <li>
              <strong>If contested</strong>, it is never deleted automatically: it awaits the association&apos;s
              decision. If the challenge succeeds, it is <strong>restored</strong> as it was and the person
              concerned is notified.
            </li>
            <li>
              <strong>Manifestly illegal</strong> content can be deleted without a hiding period. The team or the
              player is notified in the same way and can contest the decision within the same period; if the
              challenge succeeds, the image can be uploaded again.
            </li>
            <li>
              When moderation <strong>deletes</strong> an avatar — immediately, on a report or from the
              player&apos;s page, by
              the staff after a hiding (challenge rejected, or before the deadline), or automatically at the end of
              a hiding without a challenge —, whether the
              account is active or pending deletion, the hash (SHA-256) of the image — and its perceptual
              hash, a 64-bit summary of what it looks like that cannot be used to rebuild it but also recognises the image slightly cropped, resized, darkened or lightened, re-encoded or in another format, by comparing the uploaded image with the perceptual hashes of the 2,000 most recently blocked images (older ones stay stored but are no longer compared); an image that is too simple (nearly plain, a gradient, a symmetric pattern, or mostly a plain background, such as a name or an emblem on a flat colour) or that the site cannot decode has none, and an avatar deleted before this hash was added, in November 2026, only gets one if the same image is blocked again while the site still keeps its file (a new deletion, an account erasure, the purge of a hidden avatar), the row keeping the date of its first block
              — is kept without time limit in
              the list of blocked images, which designates no account and only dates a block to the day, to refuse
              it being uploaded again, as an avatar or as a team logo; when deleted immediately, its file is only
              erased if nothing else on the site points to it. As long as the deletion decision taken on a report or after a hiding is kept, these hashes are also kept on it, with the
              outcome of its challenge: upheld, the block stays; accepted, it is lifted, unless another deletion of
              the same image still justifies it. Those decisions are erased with the report that prompted them, at the end of its retention period (point 1), or earlier when the account is erased (anonymized, it keeps them until then); the block then becomes permanent: only the hashes remain, with no link to any account. An automatic deletion
              made while its challenge was still awaiting its outcome only blocks the image once upheld, or on the erasure of
              the account if that comes first, then permanently. Hashes set on the erasure of an account before
              November 11, 2026 — then also those of an avatar that was only hidden — stay blocked, dated to the
              day they were set, which may be that of the erasure; any hash set before that date is brought back to the day. An avatar that is only
              hidden leaves none as long as it is not deleted, nor does an avatar moderation never deleted; neither
              does a deleted team logo.
            </li>
          </ul>
          <p>
            When removed from a team&apos;s or a player&apos;s page, outside any report, an image is removed on a{" "}
            <strong>reason entered</strong> by moderation: it is sent to the team or the player with the decision,
            and the site does not keep it.
          </p>

          <h3>5. Suspending an account</h3>
          <p>
            A member of moderation can <strong>suspend an account</strong> contrary to the terms of use, for a fixed
            or indefinite period: all its sessions are closed and no login is possible while the suspension runs;
            if it referees, casts or produces, it is left out of the schedule&apos;s proposals, confirmations,
            appointments, replacements and notices (new slots, assignments, withdrawals, open slots, lost streams, solo caster status) and can no longer be made a solo caster there; what was already
            confirmed or appointed for it stays until removed; the tournament staff and the other schedule members can
            only infer that the schedule no longer retains it, without seeing the suspension or its reasons (<LocaleLink href="/rgpd/registre#t20">register, T20</LocaleLink>).
          </p>
          <ul>
            <li>
              <strong>Data</strong>: the account targeted, the facts relied on, the clause invoked, the dates of
              start, expiry and lifting, and the member of moderation who imposed or lifted it.
            </li>
            <li>
              <strong>Legal basis</strong>: the association&apos;s <strong>legitimate interest</strong> in
              enforcing its terms of use.
            </li>
            <li>
              <strong>Information</strong>: the holder receives the decision, the facts relied on, the clause
              invoked and the means of contesting it, by Discord direct message if their account is linked to it,
              and at each login attempt during the suspension. They contest it without logging in, through “
              {REPORT_FORM_NAME_EN}” (“Other” category), quoting the reference of
              the decision; the association reviews it, and the matter can then be brought before the competent court. The staff&apos;s
              log on Discord carries neither their username nor the reason.
            </li>
            <li>
              <strong>Period</strong>: while it runs, then {monthsEn(SUSPENSION_RETENTION_MONTHS)} after it is lifted or
              expires — the period for contesting —, before being erased at the first login to the site after that
              period; also erased with the account, or when it is anonymized. It appears in the export of your data,
              without the name of who imposed it.
            </li>
          </ul>
          <p>
            These rules also apply under the{" "}
            <LocaleLink href="/conditions-utilisation#signalement">terms of use</LocaleLink>, which everyone accepts
            when creating an account or a team.
          </p>
        </div>
      </section>

      <section id="notifications" className={styles.section}>
        <header className={styles.head}>
          <div>
            <span className="eyebrow">SECTION 08 · WITH YOUR AGREEMENT</span>
            <h2 className={styles.sectionTitle}>Push notifications</h2>
          </div>
        </header>
        <div className={styles.prose}>
          <p>
            You can be notified on your phone or computer of the start of your matches, of a score to confirm or confirmed automatically without an answer, of a
            tournament&apos;s kickoff, of a message from the staff of a tournament you take part in, of a new match whose two opponents have just become known (first round included; a time already set comes with it alone: turning “New match” off silences it too, the reminders give it again), of the scheduling deadline of a match you lead (captain, manager or owner, or player of a solo tournament) — its announcement, its reminders 24 h and 3 h before and the double forfeit that may follow if it passes with no time —, of your match times (set, changed or removed) and their reminders (24 h before; also 10 h before if the tournament has check-in), of the check-in of a self-managed match of a team you manage (owner or manager) or of your solo tournament, in a tournament that has check-in, of a team invitation, of the takeover of a ghost team the staff offers you or of the ownership of your team being transferred to you (the team&apos;s name only, never who invites, offers or transfers), of a new GETI post that matches one of your{" "}
            <a href="#alertes-geti">alerts</a>, and of what
            concerns your account or your team; a staff member, also of the alerts of their role (referee alerts, disputes settled, results corrected,
            opponents&apos; withdrawals imposed or automatic confirmations paused by a staff member who plays in the match, scheduled matches, refereeing schedule, incoming reports); a caster, of the start of the match they cast and of the removal of their registration for a match by someone else, with the reason, as long as they hold the streaming permission; an assigned referee, of the removal of their refereeing by someone else or automatically, with the reason, as long as they hold the refereeing permission; a prod, of their place as a match&apos;s prod given or removed by someone other than themselves, by the staff or automatically, with the reason, as long as they hold the prod permission; a referee, caster or prod, of the schedule (new slots where they can hold a role, their assignments, withdrawals from confirmed assignments on their confirmed slots, and, for a caster, their solo caster status changed by the staff) and, tournament staff, of open slots and lost streams.{" "}
            <strong>Nothing is sent to a device you have not subscribed</strong>: notifications are turned on device by device,
            from <EnglishLegalLink href="/profil#notifications">My profile</EnglishLegalLink>, where you also choose the topics. A
            topic added since you subscribed (such as “New match”) is on by default on your devices already
            subscribed, like every topic: it is turned off in the same place.
          </p>
          <ul>
            <li>
              <strong>What the site keeps</strong>: the subscription address your browser gives it, its encryption
              keys, the date of subscription and of the last notification delivered, and the topics you have turned
              off.
            </li>
            <li>
              <strong>Where the message goes</strong>: your browser&apos;s push service (Google, Mozilla, Apple or
              Microsoft), which receives it <strong>encrypted for your device only</strong> and cannot read it. No
              notification carries a player&apos;s username.
            </li>
            <li>
              <strong>For how long</strong>: until you turn them off, your browser revokes the subscription or you
              delete your account — and at most {PUSH_SUBSCRIPTION_RETENTION_DAYS} days without a notification
              delivered.
            </li>
            <li>
              <strong>In which language</strong>: your account&apos;s, French or English — the language of the site
              page you last logged in from (a login started elsewhere, from a link or a bookmark, does not change it, nor does a login through the Google, Discord or Blizzard button from a browser that does not tell (too old, or one that strips this information);
              French by default, in particular for an account that has not logged in again since this setting arrived), or the
              one you choose in <EnglishLegalLink href="/profil#notifications">My profile</EnglishLegalLink>,
              until you next log in from a page in the other language. This point does not depend on your agreement: the
              site keeps this single choice with every account, subscribed or not, for the lifetime of the account, to
              write to you in your language (performance of the service,{" "}
              <LocaleLink href="/rgpd/registre#t01">register, T01</LocaleLink>); it appears in the export of your data and goes back to French if the
              account is anonymized. The direct messages the site sends you on Discord follow the same language
              (French then English when it cannot be read, and for alerts sent to staff — referees, leadership —, whose recipients the site does not know; French
              alone when both do not fit in one message); the code sent by Discord direct message (login, certification
              or change of the tag) is written by the bot, to which the site sends for that purpose the language of the
              account already linked to that Discord account — French then English when there is none.
              Messages posted in Discord channels stay in French.
            </li>
          </ul>
          <p id="messages-de-match">
            <strong>Match Discord direct messages.</strong> The bot also writes to you privately, in your account&apos;s
            language, when
            the time of one of your matches is set, changed or removed, for its reminders (24 h and 10 h before; 24 h only in a tournament without check-in), if you lead an entrant in matches (captain, manager or owner) or play a solo tournament, when the tournament staff gives its match a scheduling deadline, for its reminders (24 h and 3 h before) and for the double forfeit that may be declared if it passes with no agreed time — the site keeps the deadline with the match and the record of each notice (match and pairing, step, announced deadline, date sent, whether it was delivered, without the text), erased when the deadline changes or goes, otherwise with the tournament; the “Scheduling deadline” push topic also turns these direct messages off —,
            when you are removed from a match, when a new match
            awaits you (both opponents of a match of your team or of your solo tournament have just become known, first
            round included: opponent, time if already set — with no “Match scheduled” on top — and the match page link, once per match and pairing) and, if you cast, when your caster registration for a match is removed
            by the staff or automatically (with the reason) and, if you manage an entered team (owner or manager) or play
            a solo tournament, for a self-managed match only (none for a refereed match or one with no refereeing decision, nor in a tournament without check-in), 15 minutes before it kicks off — or when its lobby opens,
            if that comes earlier or the match has no time —, once per match, the match check-in (joining your team&apos;s voice channel — in a tournament with the “Team voice channels” option, for a match that has a time, never in a solo tournament nor against a ghost team — and the check-in channel, team on the left — the host — and on the right, game settings, map order and
            ban order, sorting the players by role if the match is cast, self-management, the match&apos;s stream link when it is public,
            the reminder to enter the scores and who to report a problem to), with the team names, the tournament, the round and the link to the match page, without any BattleTag,
            Discord tag or player username (in a solo tournament, the message names neither you nor your opponent) — only if your Discord tag is <strong>certified</strong>: an
            uncertified tag, even one linked by signing in with Discord, receives none, to avoid spam (your push notifications are still sent). These messages
            are based on the association&apos;s{" "}
            <strong>legitimate interest</strong> in the smooth running of tournaments; you can object at any time by
            unticking “Discord direct messages about my matches and teams” in{" "}
            <EnglishLegalLink href="/profil#notifications">My profile</EnglishLegalLink> — your push notifications
            keep their own settings. The site keeps this choice for the lifetime of the account, under a{" "}
            <strong>legal obligation</strong> (that is what lets it keep honouring your objection — this keeping is therefore not subject to the right to object); it appears in the
            export of your data. Referee alerts and the refereeing schedule sent to referees and administrators fall
            under <strong>performance of the service</strong> and are not turned off this way (
            <LocaleLink href="/rgpd/registre#t04">register, T04</LocaleLink>). When a staff member settles a
            dispute, corrects a decided result, imposes a withdrawal or pauses an automatic confirmation, the site
            checks whether they are a member of one of the match&apos;s teams, or left it since the match was launched, its first report or, failing these, its creation (for a withdrawal, of the opponent of the
            team they withdraw) and, if they play in it, warns their
            colleagues: this check rests on the association&apos;s <strong>legitimate interest</strong> in impartial
            refereeing, and this staff member may object to it (section{" "}
            <a href="#exercer-vos-droits">“Exercising your rights”</a>). A caster&apos;s registration for a match
            and its removal (with the reason for an automatic removal)
            are noted in the staff log on Discord without naming anyone (“a caster”, “the staff”); so are the
            staff&apos;s other actions on a match or a tournament (result confirmed, score saved, forced launch, host,
            broadcast, tournament edited, round maps and ban rules, seeding, stage brought forward, ghost teams, image), with the match&apos;s team names (“a player” in a
            solo tournament), without naming their author (“the staff”, or “a caster” for broadcasting); this line adds nothing to the server logs, where a dispute
            settled, a result corrected or a confirmation paused keeps its named trace (<LocaleLink href="/rgpd/registre#t05">register,
            T05</LocaleLink>), except, when it could not be composed, the action and the match or tournament number, without its author.
            A replay set, changed or removed is noted in the staff log on Discord (the match, its team
            names, “a player” in a solo tournament, and the link to the video, which is public and shows the channel that streamed it) without naming its author; a schedule
            member&apos;s solo caster status changed by the staff is noted in the staff log on Discord without naming anyone; the
            server logs keep the author of both actions and, for the second, the account concerned (<LocaleLink href="/rgpd/registre#t05">register, T05</LocaleLink>).
            A scheduling deadline set, changed or removed by the staff is noted in the staff log on Discord
            (the tournament and the match) without naming its author; the server logs keep its author, as for a match time (<LocaleLink href="/rgpd/registre#t05">register, T05</LocaleLink>).
            When an administrator grants or removes a platform role (administrator, referee, caster, prod, community
            manager, recruiter, developer), including on their own account, where they cannot remove their own administration, the
            staff log on Discord notes it without naming anyone; the server logs keep its author, the identifier of the
            account concerned and the roles saved, on the basis of legitimate interest (administration of the
            platform), to which the person concerned may object (section{" "}
            <a href="#exercer-vos-droits">“Exercising your rights”</a>; <LocaleLink href="/rgpd/registre#t05">register, T05</LocaleLink>).
            An administrator can narrow their rights on one of their sessions to the platform roles they choose
            (“Impersonate a role”; no role: “player view”, the site seen as a player), for {PLAYER_VIEW_MAX_HOURS} hours at most: nothing is said about it on
            Discord; the server logs keep their username, their identifier, the direction of the switch (in or back) and, on entry, the roles impersonated
            — a return forced by the removal of their administration may name the administrator who removed it, with the
            identifier of the account and the number of sessions —, according to their rotation, on the basis of legitimate interest (administration of the platform), to which
            they may object; the deadline and the roles impersonated are noted on the session, stop having any effect after the return,
            the deadline or the removal of administration, and are erased on a return made before the deadline, otherwise at the latest with the session
            (<LocaleLink href="/rgpd/registre#t05">register, T05</LocaleLink>).
            A platform role is also shown as a title (administrator, referee…) on your player page, which any logged-in
            member reads, whatever your visibility settings; the developer role, which only opens reading the technical
            documentation of the site and the bot (published on GitHub), does not appear there (<LocaleLink href="/rgpd/registre#t01">register, T01</LocaleLink>).
          </p>
          <p id="messages-d-equipe">
            <strong>Team Discord direct messages.</strong> The bot also writes to you privately, in your account&apos;s
            language and without naming who acts (the team&apos;s name only), when a team invites you, when the staff
            offers you to take over a ghost team, when the ownership of your team is transferred to you and, if you
            manage a team (owner or manager), when a player asks to join it (without naming them) — only to a linked
            Discord identifier or a certified tag, otherwise as a push notification only. The same team writes to you
            only once per kind of message every {TEAM_INVITE_NOTICE_COOLDOWN_HOURS} h; a team or an account makes the
            bot write to {TEAM_INVITE_NOTICES_DAILY_CAP} players at most, and you receive the notice from{" "}
            {TEAM_INVITE_NOTICES_PER_PLAYER_CAP} teams at most within that time (a team you were a member of does not
            count); beyond {TEAM_NOTICE_DMS_HOURLY_CAP} invitations, takeovers or ownerships announced per hour for
            the whole site, the notice is sent as a push notification only. The invitation itself stays in{" "}
            <EnglishLegalLink href="/profil#invitations">My profile</EnglishLegalLink>. These messages are based on
            the association&apos;s <strong>legitimate interest</strong> in forming teams; you can object at any time
            by unticking “Discord direct messages about my matches and teams” in{" "}
            <EnglishLegalLink href="/profil#notifications">My profile</EnglishLegalLink> — push notifications keep
            their own settings (<LocaleLink href="/rgpd/registre#t03">register, T03</LocaleLink>).
          </p>
          <p id="message-du-staff">
            <strong>Tournament staff messages.</strong> During registration or while the tournament is running, the
            staff who manages tournaments can write to a tournament&apos;s participants, from its page or from
            Discord (/message-tournoi command): the current members of the registered teams according to the
            categories it picks (players, managers, captains, owners, everyone) and the players of a solo tournament
            — a team that withdrew is no longer targeted. The message reaches you by Discord direct message (linked
            identifier or certified tag) and by push notification, in your account&apos;s language, signed “the
            tournament staff”; the author only sees numbers (including how many have no Discord or turned these
            messages off), never your names. The text is kept by neither the site
            nor the bot; only a counter caps each staff member at {STAFF_MESSAGE_SENDS_PER_WINDOW} sendings per
            tournament over {STAFF_MESSAGE_WINDOW_MINUTES} minutes, and is then erased. The sending is noted in the
            staff log on Discord, kept for a year, without naming its author or quoting the text; the server logs keep its author and
            the length of the text, according to their rotation. Basis: the association&apos;s{" "}
            <strong>legitimate interest</strong> in the smooth running of tournaments; you object to it by turning
            off the “Tournament staff messages” topic in{" "}
            <EnglishLegalLink href="/profil#notifications">My profile</EnglishLegalLink>, which also turns off the
            direct message (<LocaleLink href="/rgpd/registre#t04">register, T04</LocaleLink>;{" "}
            <LocaleLink href="/rgpd/registre#t05">T05</LocaleLink>;{" "}
            <LocaleLink href="/rgpd/registre#t08">T08</LocaleLink>).
          </p>
          <p id="test-messages-prives">
            <strong>“Test my DMs”.</strong> From <EnglishLegalLink href="/profil#comptes">My profile</EnglishLegalLink>,
            this button asks the bot to send you a short test direct message, in your account&apos;s language, to
            check that it can reach you — only to your own linked Discord account, and only if your tag is
            certified; the message carries neither a link nor anyone&apos;s name. The “Discord direct messages about my
            matches and teams” box does not apply to this test, which you request yourself, and a delivered test does
            not tick it again. The result (message delivered, direct messages closed, not on any BlueGenji server, bot
            unreachable) is shown to you only and the site does not record it; a message not delivered (direct
            messages closed or not on any of the servers) leaves a line giving its outcome as counts (delivered,
            not found, unreachable) in the staff log on Discord, and a sending the bot cannot carry out, a line
            giving the error — without naming anyone (<LocaleLink href="/rgpd/registre#t05">register, T05</LocaleLink>).
            Normally at most {DM_TEST_HOURLY_LIMIT} tries per hour: this cap lives in memory and starts again from
            zero when the site restarts. Your account number and the time of each of your tries are kept there
            only, sixty-one minutes at most after your last click on the button, for the caps on tries. Basis:{" "}
            <strong>performance of the service</strong> you request (
            <LocaleLink href="/rgpd/registre#t04">register, T04</LocaleLink>).
          </p>
          <p id="arbitre-designe">
            <strong>Assigned referee of a match.</strong> A staff member who can referee (refereeing permission,
            certified Discord tag and, for an Overwatch match, a BattleTag taken from a linked Battle.net account — a hand-typed BattleTag is not enough) takes a match, or the staff assigns it to them.
            Their username and, in an Overwatch tournament only (in Marvel Rivals, players don&apos;t invite each other by
            BattleTag), their BattleTag (even when hidden) are then presented in the
            match&apos;s “Contacts” and launch windows and on the match page (which also repeats, for the parties to the match alone — never referees with no role in that match —, the teams&apos; contacts), to the same parties and at the same times as the match
            contacts: to both teams and to the referees as soon as both its opponents are known until its end, to
            its casters while the match is being played; the username alone appears there as soon as the launch
            window shows the match. Their certified Discord tag is also presented, in the “Contacts” window and on the match page, to the parties to the match alone — to both its teams as soon as both its opponents are known until its end, to its casters while the match is being played — never to referees with no role in that match nor in the launch window (if they also
            cast the match, their tag and BattleTag follow the casters&apos; rule: its parties read them only while the match is being played, launch window included, the other referees from the moment both its opponents are known). The staff who manage tournaments read at any time, in a match&apos;s “Refereeing” window, the username of its assigned referee and of the accounts that can referee. Any signed-in member also reads their username alone (never their BattleTag) on the card and
            page of a match, until its score is reported or the tournament ends; visitors without an account only read “Referee assigned”. Their “Ready” is
            expected like those of the teams and casters; only the parties to the match and the referees read the record of it, in the
            “Contacts” and launch windows and on the match page — the state of the launch, which is public, may still let one guess whether they are ready. If they no longer meet these requirements or become
            a player of the match before its launch, they are no longer shown (and are removed from it before the launch); the refereeing of a
            deleted account is removed from all its matches. When someone else removes it from them (the staff,
            another referee the match is assigned to, self-management, their upheld objection) or it is removed automatically, they are
            notified by push notification only, with the reason. These actions (except a removal on objection, see below), a match&apos;s self-management,
            its first map and the maps picked from the round&apos;s pool (by the staff or, in self-management, by a team of the match) are noted in the staff log on Discord without naming anyone, and a match that enters its
            launch with neither a referee nor self-management is flagged to the referees. Their presentation to
            the parties to the match falls under <strong>performance of the service</strong> once they have
            accepted version 7 or a later version of the terms of use, which provide for it (“Match contacts” section); its aim is that the
            parties know who referees and, in Overwatch, can add them in game; until they accept it, it falls under{" "}
            <strong>legitimate interest</strong> (same aim), and they may object to it through the report form
            (GDPR category). Showing their username to any signed-in member falls under <strong>legitimate interest</strong>{" "}
            (members knowing who referees a match), with the same right to object; presenting their certified Discord tag to the parties to the match falls, since 6 November 2026, under <strong>performance of the service</strong>, strictly necessary for its minimum functioning (without it, the parties cannot reach their referee), once the referee has accepted version 9 of the terms or a later one (before that acceptance, legitimate interest, with the same right to object) — once that version is accepted, this tag has no objection of its own; once upheld, their referee objection (to their presentation before version 7 — before version 9 for their Discord tag —, or to the display of their username to members) removes them from all their unfinished matches (the staff assigns another referee; their finished matches keep their referee) and stops them taking or being assigned one until it is lifted (at their request only, through that same form), and still stands once version 7 or a later one is accepted; the date it was upheld is kept on their account, so that it keeps being honoured (<strong>legal obligation</strong>), and included in their data export, until the staff lifts it or the account is deleted; the staff log on Discord only notes the action and its lifting, naming neither anyone nor their matches, and the server logs the author of the action and the referee&apos;s account identifier (when upheld, with the number of matches they are removed from). They can withdraw from a match at any time, the staff being able to assign that match to them again (unless an objection is upheld), without notice; until they have accepted version 7 or a later one, as the acceptance window
            covers the tournament pages, they withdraw by asking for it through that same form. Collecting their “Ready” also falls under performance of the service,
            the referees acting for the association (<LocaleLink href="/rgpd/registre#t04">register, T04</LocaleLink>); the removal notice, sent as a push notification, falls under the consent given by turning them on (<LocaleLink href="/rgpd/registre#t12">register, T12</LocaleLink>).
          </p>
          <p id="salons-vocaux">
            <strong>Team voice channels.</strong> In a tournament with the “Team voice channels” option (off by default), the
            association&apos;s Discord bot opens, from {VOICE_CHANNEL_LEAD_MINUTES} minutes before a match&apos;s time (on the site&apos;s first pass within that
            window, the tournament running and published, the match scheduled, and ready or with its score awaiting confirmation, both its teams known), a {VOICE_CHANNEL_CAPACITY}-seat voice channel for each of its two teams, named after the team — never for a solo
            entry, whose name would be a username, nor for a match against a ghost team. The match&apos;s launch doesn&apos;t depend on them: it launches as in any other tournament. To know whether a channel is empty, the bot holds in memory, at all times (option on or not), without ever recording it, the voice state (Discord identifier of the member and of their voice session, channel they are in, microphone or sound muted by them or by moderation, screen sharing or camera on, request to speak and stage suppression), with the member profile Discord attaches to it (their profile on the server, including username, nickname, avatar, roles, join and boost dates, timeout), of the members of the association&apos;s Discord server, as Discord sends it — that of the other servers it is
            on reaches it too, but it does not keep it (the attached member profile, it does: in memory, kept up to date by Discord, lost when the bot stops); the site only receives and keeps the channel&apos;s identifier, the numbers of the match and team, the times of creation and of hand-back (or of a bot outage, and whether it hit the whole bot, or of a refused hand-back) — no user data: never who is in a channel, nor how many; the match page only tells its parties and staff whether each channel is open, opening soon or unavailable, which any signed-in member can read; a visitor without an account sees none of it. The channels are open to whoever sees the match category; referees (referees and administrators, never someone playing the match) can clear a team&apos;s open channel, and a team&apos;s owner, a manager or its captain can clear their own team&apos;s channel, never the opponent&apos;s (the site then reads their team and roles to check it, without keeping anything): the bot disconnects all its occupants, read from the voice state held in memory, without keeping, logging or telling the site anything about them, and the channel stays open; for a clearing by the referees, the staff activity log on Discord notes it without naming its author, the server logs name that author (username and account number), with the match and the outcome, unless they are the match&apos;s assigned referee, never named; a clearing by the team is noted neither in those logs nor on Discord; in both cases, Discord&apos;s audit log keeps the disconnections (their number and the clearing&apos;s reason, as Discord records them). The channel is handed back to the bot when the match or the tournament is deleted, when the match is finished (score confirmed),
            back to waiting, taken off the schedule or left without a confirmed score {VOICE_CHANNEL_LATE_HOURS} hours after its time, when the team leaves the pairing, when a solo entry or a ghost team enters the match, or when the tournament is no longer running (finished, or moved back before its start), is hidden again or turns the option off, or when the match is rescheduled to more than {VOICE_CHANNEL_LEAD_MINUTES} minutes away (its channels reopen {VOICE_CHANNEL_LEAD_MINUTES} minutes before its new time); the bot deletes it as soon as it is
            empty (within {VOICE_BOT_RELEASED_MAX_HOURS} hours and {VOICE_BOT_SWEEP_MINUTES} minutes of being handed back at the latest, even if occupied, while the bot is running; if Discord prevents it, it retries at every sweep, and if it can no longer read the channel{" "}
            {VOICE_BOT_ABANDONED_MAX_HOURS} hours after its creation or its reuse, it forgets it: the channel then stays until the
            server&apos;s moderation deletes it; a channel never handed back is deleted if it is empty {VOICE_BOT_UNRELEASED_MAX_HOURS} hours
            after its creation or its reuse — occupied, it stays for as long as it is, and the bot deletes it at the first sweep that finds it empty; moved out of the match category, the bot stops tracking it without deleting it
            and it falls to the server&apos;s moderation — as after a deletion by moderation or the bot forgetting it, a new channel is then opened for the team if its match
            has no confirmed score yet, is less than {VOICE_CHANNEL_LEAD_MINUTES} minutes from its time or past it, and is not more than {VOICE_CHANNEL_LATE_HOURS} hours past its time; a channel deleted by moderation before being handed back to the bot is instead recreated at once by the bot, without these conditions, under the name it had (the team&apos;s, unless moderation renamed it), then handed back and deleted like any other channel (each recreation restarts the bot&apos;s periods, and the site&apos;s from its next recheck), unless more than {VOICE_BOT_UNRELEASED_MAX_HOURS} hours have passed since its creation, its reuse or its last recreation, or it has already been recreated {VOICE_BOT_RECREATE_MAX} times within {VOICE_BOT_RECREATE_WINDOW_MINUTES} minutes (a count the bot holds in memory, which starts again from zero when it restarts) — failing that (bot stopped, recreation failed or ruled out), the site reopens one under the conditions above; if the bot restarts, or forgets the old identifier, before the site learns the recreated channel&apos;s identifier (at its next recheck), a hand-back under the old identifier may close the site&apos;s record without handing that channel back, and a clearing under the old identifier disconnects no one from it; the bot then treats it as a channel never handed back: deleted if it is empty {VOICE_BOT_UNRELEASED_MAX_HOURS} hours after its recreation, kept for as long as it is occupied), and the site erases its record {VOICE_ROW_RETENTION_DAYS} days after the bot has taken the channel back or said it no longer tracks it (channel already deleted, moved out of the category or forgotten) (apart from the encrypted backup
            copies); without that answer from the bot, the record is never closed: if it refuses to take the channel back, the site hands it back again about once a minute, then once an hour from {VOICE_BOT_UNRELEASED_MAX_HOURS} hours after the current channel was created, with no limit; if it is unavailable, as the site is used (at most about once a minute) for as long as it is — except a channel the bot says it can never track (invalid identifier or key), whose record is closed at once. Apart from a clearing, the server logs only keep technical lines about the channels (match number, channel identifier, error code), without any player data; the bot also writes to the staff&apos;s private log channel, read by staff, technical messages about the channels (identifier of a channel and Discord&apos;s error when its deletion, recreation or tracking fails, sweep report or failure, missing-permission alert), without any player data, kept for one year. The bot keeps for each channel a record with no name (channel identifier, numbers of the match and team, creation
            and hand-back times), erased with the channel (a recreation moves it to the new channel, with a new creation time) or when it forgets it — kept with no limit while the channel, never handed back, stays occupied, or while it reads it without being able to delete
            it or while Discord answers it with another error — (apart from the encrypted backup copies and the unencrypted copy of the bot&apos;s database kept before a restoration). Its other periods
            hold to within one sweep (at most {VOICE_BOT_SWEEP_MINUTES} minutes more). Discord&apos;s audit log keeps the creation and
            deletion of each channel, with its name, and the disconnections of a clearing (their number and reason, as Discord records them), readable by the server&apos;s administration, for the period Discord sets. These channels rest on the association&apos;s <strong>legitimate interest</strong> (smooth running of tournaments: gathering each
            team before its match); joining a channel remains a choice, with no effect on the match&apos;s launch (<LocaleLink href="/rgpd/registre#t18">register, T18</LocaleLink>).
          </p>
        </div>
      </section>

      {/* RECIPIENTS AND TRANSFERS — art. 13.1.e and f */}
      <section id="destinataires" className={styles.section}>
        <header className={styles.head}>
          <div>
            <span className="eyebrow">SECTION 09 · GDPR · ARTICLES 13 AND 44 TO 46</span>
            <h2 className={styles.sectionTitle}>Recipients and transfers</h2>
          </div>
        </header>
        <div className={styles.prose}>
          <p>
            The association&apos;s site and Discord bot are hosted <strong>in France</strong>, on a Raspberry Pi
            installed in Caen, by a volunteer of the association (see the{" "}
            <LocaleLink href="/mentions-legales#hebergement">legal notice</LocaleLink>), and their encrypted backups
            are stored <strong>in Germany</strong>. Your data only leaves them for the following recipients — the
            last three only see what you exchange yourself, by email or by phone, with the association or with the
            person to contact for your requests regarding your data, without going through the site:
          </p>
          <ul>
            <li>
              <strong>Discord</strong> (United States): the bot&apos;s direct messages (login code, match times and
              reminders, notifications), the staff-only channels and the announcement of streamed matches in the #live
              channel, which carry no player username — except that announcement in a solo tournament, which names
              the players by their public username, and the AutoMod alert it may send to the moderators&apos; alert
              channel; the team voice channels of a match, named after the team, in tournaments with that option; and logging in through Discord, if you choose it.
            </li>
            <li>
              <strong>Google and Blizzard</strong> (United States): only if you log in through one of them, which
              authenticates you as the controller of its own processing.
            </li>
            <li>
              <strong>Your browser&apos;s push service</strong> (Google, Mozilla, Apple or Microsoft): only if you
              turn on notifications, and it only receives encrypted messages it cannot read.
            </li>
            <li>
              <strong>Hetzner</strong> (Germany): the backups, <strong>encrypted before upload</strong> with keys
              Hetzner does not hold — Hetzner stores them without being able to read them, in the European Union.
            </li>
            <li>
              <strong>Spiceworks</strong> (United States): the association&apos;s support portal, only if you open
              a ticket there or are named in one. Spiceworks is {SPICEWORKS_PROCESSOR_FRAMEWORK_EN} (
              <LocaleLink href="/rgpd/registre#t15">register, T15</LocaleLink>).
            </li>
            <li>
              <strong>Microsoft</strong> (Outlook.com): the personal mailbox of the person to contact for your
              requests regarding your data is hosted by Microsoft on a personal account, without a processing
              agreement. An email you send to {DATA_CONTACT_NAME}, and the reply he sends you by email, go through it
              without encryption of the association&apos;s own: Microsoft can therefore read them (period: section{" "}
              <a href="#exercer-vos-droits">“Exercising your rights”</a>).
            </li>
            <li>
              <strong>Google</strong> (Gmail): the association&apos;s email is a Gmail mailbox, currently moving to Google Workspace. An email you send it,
              and its reply, go through it without encryption of the association&apos;s own: Google can therefore
              read them (period: section <a href="#exercer-vos-droits">“Exercising your rights”</a>).
            </li>
            <li>
              <strong>The telephone operators</strong> of the person to contact and of the association: only if you
              call them or leave them a text or a voice message.
            </li>
          </ul>
          <p>
            <strong>Safeguards for transfers.</strong> Among these services, those that may process or host data in
            the United States — not the telephone operators — do so on the following basis:{" "}
            {transferBasisEn(ALL_TRANSFER_RECIPIENTS)}; for Spiceworks, {SPICEWORKS_SCC_FALLBACK_EN}. As for the
            streaming platforms, the site only links to their channels: it sends them nothing and embeds none of
            their players (“Match streaming” paragraph below).
          </p>
          <p>
            <strong>Backups.</strong> They are stored with {HETZNER_BACKUP_FRAMEWORK_EN}:{" "}
            <strong>no transfer outside the Union</strong>. Database archives, images, hidden logos and the deletion
            log are moreover <strong>encrypted on the Raspberry Pi before any upload</strong>, with keys held only
            by the site&apos;s host, {DATA_CONTACT_NAME}, and never sent to Hetzner; the upload is encrypted in
            transit (HTTPS/TLS).
          </p>
          <p id="retransmission">
            <strong>Match streaming.</strong> A tournament match may be streamed live and recorded on{" "}
            <strong>YouTube, Twitch or Kick</strong>, on the association&apos;s channel or that of one or more
            casters: each caster joins a stream of the match or opens their own, with their channel link (required to open it themselves),
            published with the match; the channel name, read from that link (often the caster&apos;s username), is its visible text. That stream goes, with its link, once no caster holds it any more; only the link
            set in the match&apos;s live configuration, by a member of the organizers, stays with the match when its casters leave. The link a
            caster provided when opening their stream or in “Configure my broadcast” also goes when their account is deleted, played
            matches included, even if another caster still holds that stream; a member of the organizers states, when
            setting the link, whether it is the organizers&apos; link — it then stays with the match, even if that
            member casts it — or their own channel, which goes with their account. A caster never states it when opening their own
            stream or in “Configure my broadcast”: that link always goes with their account (a link a caster had
            called the organizers&apos; before 10 November 2026 goes with that stream once no caster holds it any
            more). A link set in that configuration before the site recorded who provided it has no
            known author and stays with the match. Saving again a link already set does not change its author.{" "}
            When a match goes live (“live mode”) belongs to the match&apos;s caster who sets it, or who changes a mode with no
            holder: only they, the match&apos;s assigned referee and the staff who hold both the refereeing and the streaming
            permissions change or remove it afterwards. The site keeps that caster&apos;s account with the match, erases it when
            they leave the match or are removed from it before it launches (casting requirements no longer met, or having become
            one of its players), when the mode is removed, or when their account is deleted, and leaves it with them when the
            assigned referee or the staff change the mode, or after launch, even if they no longer meet the requirements; before
            launch, a caster who no longer meets the requirements is no longer treated as the holder, and the first change someone
            else makes to the mode erases their account. A mode set by someone who does not cast the match (staff, referee), or
            whose holder has left or, before launch, no longer meets the requirements, has no holder: those staff, the assigned
            referee and the match&apos;s casters change it (the casters, unless the match carries the organisation&apos;s
            link), and only those staff and the referee remove it (it also goes when the last caster leaves the match, or is
            removed from it by the staff, with no stream left). The assigned referee of a match can also, for that match only, edit or remove a caster&apos;s
            link and configure the organizers&apos; broadcast.{" "}
            A match may also have a <strong>prod</strong>, who handles the production of its live stream: a
            member holding that role takes the match or is placed on it by the staff or the schedule; their username is shown with
            the match like the casters&apos; (before the launch, as long as they meet the requirements), kept with the match and
            removed from matches not yet launched if their account loses that role, is suspended or now plays in the match,
            and from matches not yet played if it is deleted; the prod is notified (can be turned off in “My profile”) when someone other than themselves places or removes them, by the staff, the schedule or automatically; their place taken or left and these
            actions are noted without a name in the staff log on Discord, and the author of a staff action and the account concerned in the server logs; basis: legitimate interest, the prod
            being able to leave a match not yet played and object through the report form (<LocaleLink href="/rgpd/registre#t16">register, T16</LocaleLink>).{" "}
            A caster may also give, for one cast, a <strong>BattleTag of its own for that match</strong>, which
            then replaces their profile one wherever the latter was shown (“Contacts” and launch windows, match
            page: to the same people at the same times — parties to the match, its other casters and referees —, in an Overwatch tournament only): it is kept with their caster
            registration, goes with it and when the account is deleted, is never copied onto their profile nor presented as proven, and the “OW
            BattleTag” setting of the profile does not hide it — the caster is the one giving it, for this match,
            as part of the performance of the service (<LocaleLink href="/rgpd/registre#t04">register, T04</LocaleLink>).{" "}
            {STREAM_NOTICE_SHOWN_EN} {STREAM_NOTICE_SERVICE_EN} Since version 11 of the terms of use
            (section “Match streaming”), this streaming therefore falls under <strong>performance of the
            service</strong>, and no longer under legitimate interest: there is no longer an objection through a
            “neutral name”. What concerns the casters (voice, username, link to their channel, live mode) and the
            stream and replay links published on the site falls under the same basis, which the same section
            of the terms provides for (a caster the schedule places: legitimate interest, like the prod).
            Viewers, for their part, watch the stream on the platform, which processes their data as the controller
            of its own processing (<LocaleLink href="/rgpd/registre#t16">register, T16</LocaleLink>). When a
            streamed match starts, the bot announces it in the #live channel of the association&apos;s Discord
            server, in one message per evening (four hours from the first live stream) that lists with their times
            the matches live, those scheduled until the end of the evening whose broadcast is set to open at their start time and those finished (“<span lang="fr">Terminé</span>”, with
            their score), and that is edited at each match start and end, up to four hours after the evening ends (when it can no longer be edited, a new message without a mention takes over; the old one stays in the channel); it mentions @everyone for the association&apos;s official channel, only the StreamViewer role for
            any other channel. It gives the names of both teams (never their players&apos; usernames) or, in a
            solo tournament, the <strong>public BlueGenji username</strong> of both players (the username on their page, editable in My profile, with no effect on an evening message that is no longer edited: unless changed, the Discord username or BattleTag
            taken when the account was created, or even the Google account name for a Google account created before
            September 30, 2026; never the numeric Discord identifier; “a player” for an entry without an account, a deleted account or a
            registration made before 16 October 2026), the tournament&apos;s name and the stream link. This username rests on{" "}
            <strong>performance of the service</strong> too: the announcement is part of the solo
            tournament the player registers for — a player who does
            not want their username in that announcement does not register for the solo tournament. If a Discord
            AutoMod rule blocks or flags an announcement, its text (including the username in a solo tournament) may reach the
            server moderators&apos; alert channel, where the alert stays. When the player&apos;s account is deleted, the moderators delete by hand
            the alerts they can identify, with no guarantee that all are found: as soon as deletion is requested, the site tells the
            staff in its activity log on Discord, without naming the player (only the tournament, the day and a time of each #live
            evening of a solo tournament in which they may have appeared are given). The alert is not deleted on request
            otherwise; it also falls under
            performance of the service since version 11 of the terms. A
            match listed in that message before it goes on air, scheduled that evening for a broadcast opening at its start time, leaves no trace on the
            site: the site only keeps the trace of a match&apos;s announcement when it goes on air
            (<LocaleLink href="/rgpd/registre#t16">register, T16</LocaleLink>), which appears, in a solo tournament,
            in the export of your data — neither the text of the message nor the list of scheduled matches it gives. Your
            caster registrations (with your “Ready” and the BattleTag you gave for that cast, and the mark of those the schedule placed), your prod places (with the same mark), the channel links you provided, the matches you are the assigned
            referee of and those whose live mode you set also appear in the export of your data. These
            announcements stay in the channel as long as the #live channel exists; when a caster&apos;s account is deleted,
            the message of an evening still under way is updated without their channel link if it keeps another link —
            otherwise, or once the evening has ended, it keeps it. The team, player or caster concerned can
            ask for these announcements to be deleted
            through the “Report a problem” button, GDPR category.
          </p>
          <p id="planning">
            <strong>Cast and referee schedule.</strong> Referees, casters and prods (“prod”: a platform role
            that organises the production of a live stream) have a “Schedule” page: for each slot (a
            scheduled match, or a whole tournament when its matches are not scheduled) and each role they
            hold, they give their availability (available, away, maybe) and their preference there; a caster
            also says whether they stream alone (“solo caster”), which the tournament staff can set for
            them, letting them know. A calculation proposes the assignments from these answers and everyone&apos;s load (current
            week and the {PLANNING_HISTORY_WEEKS} previous weeks); its proposals stay provisional until confirmed, by an administrator or automatically by the site; the tournament staff can still assign or remove someone by hand, an assignment by hand being firm at once. The site keeps,
            with each assignment, who set it and its history (set, confirmed, removed, with the account that
            acted through the schedule, none when the site acts on its own). Assignments and the “solo caster” setting are read by logged-in referees, casters,
            prods and administrators, the reason for a calculated proposal (preference, load) only
            appearing there as “Calculation”, except to the tournament staff and the person concerned;
            everyone&apos;s availability and preferences by the tournament staff only (referees and
            administrators). Through the schedule, confirming or assigning a match&apos;s referee, or removing
            its assigned referee, acts on the match itself, like the staff does: the staff log on Discord
            notes each change of the match&apos;s referee without naming anyone and a referee removed by someone else is notified by push, none of this when a guest (a mark described below) leaves the schedule (<LocaleLink href="/rgpd/registre#t04">register,
            T04</LocaleLink> and <LocaleLink href="/rgpd/registre#t05">T05</LocaleLink>). Likewise, when nobody
            holds a match&apos;s cast (caster or prod) yet outside the schedule, the casters and the prod that an assignment confirmed or set by hand names for it
            are placed on it, if they meet the cast or prod requirements and do not play the match: their
            username then shows with the match like a cast signup or a placed prod (<LocaleLink href="/rgpd/registre#t16">register, T16</LocaleLink>), a caster placed on a stream with no link yet is asked to add their channel&apos;s, and
            leaving the assignment (withdrawal, removal by hand by the staff) takes them off it, except on a
            played match; a signup made by the caster themselves, or a prod taken by the person or set by the staff from the match, stays; these actions are noted without names in the staff log on Discord, the author of a staff action and the accounts concerned in the server logs. Referees, casters
            and prods are notified by Discord direct message and push notification of new slots where they
            can hold a role (one summary per wave), of their assignments confirmed or set by hand, and of the
            withdrawal from a confirmed assignment on a slot where their own assignment is confirmed, a caster
            also of their solo caster status changed by the staff; the
            tournament staff, of a slot left open or a stream lost for want of a replacement (a line naming no one in the staff log on Discord, except for a slot left by a guest; the role
            also appears “open” on the schedule when no one is confirmed in it any more, without the reason). None of these messages names a player or a staff
            member; each of these topics can be turned off in the notification settings of “My profile”,
            which also turns off its direct message. Everyone can withdraw from an assignment until the slot
            starts, with an optional reason read by the tournament staff only; the site keeps the withdrawal
            (role, date, reason, whether it is late — less than 24 h before) with the history, and looks for
            a replacement automatically (a slot has two casters at most: when one of them leaves and the other
            stays, the slot is not necessarily open). Each schedule slot is confirmed automatically as its start draws near (a lead time set by an administrator, 24 h at least), or earlier at its match&apos;s scheduling deadline; its assignees are notified as for a confirmation by an administrator, and the site records, with no person, which slots were confirmed automatically. The staff who assigns roles can mark a caster or a prod as a “guest”: they keep their other rights but leave the schedule, the referee role included if they also hold it (the schedule no longer proposes, assigns or notifies them, and they no longer read its page); the mark leaves the upcoming assignments the schedule had given them as a withdrawal would (a place already set on a match staying), without notifying the guest, recorded in the schedule history, which the tournament staff sees, as a removal by staff (the history keeps its author&apos;s account, without showing it), and erases their upcoming availability, the past staying; it stays on the account as long as the staff leaves it and the account is a caster or a prod, is shown on “My profile”, is part of the export of your data and goes with the account&apos;s deletion; each action on the mark is noted naming no one in the staff log on Discord, its author in the server logs. Everything is erased <strong>{PLANNING_RETENTION_DAYS} days after the start
            of the slot</strong> (daily purge), the “solo caster” setting when the account no longer holds the
            caster role; deleting the account removes everything about it (the actions it took as staff
            remain, without naming it), and the export of your data contains it, actions taken as staff
            on assignments included. Basis: the association&apos;s legitimate interest (organising its volunteers), with a
            right to object (<LocaleLink href="/rgpd/registre#t20">register, T20</LocaleLink>).
          </p>
          <p>The details, processing activity by processing activity, are given in the register below.</p>
        </div>
      </section>

      {/* REGISTER — public, without having to ask */}
      <section className={styles.section}>
        <header className={styles.head}>
          <div>
            <span className="eyebrow">SECTION 10 · GDPR · ARTICLE 30</span>
            <h2 className={styles.sectionTitle}>Record of processing activities</h2>
          </div>
          <span className={styles.meta}>{PROCESSING_ACTIVITIES_EN.length} PROCESSING ACTIVITIES</span>
        </header>
        <div className={styles.prose}>
          <p>
            {REGISTER_SCOPE_EN}: purposes, data, retention periods, recipients, transfers and security measures. It
            is <strong>public</strong> — viewable and downloadable by anyone, without an account or a request. Here
            is each of its processing activities, with its legal basis and retention period; the details are in the
            register.
          </p>
          <p>{REGISTER_SCOPE_DETAIL_EN}</p>
          <ul className={styles.registerSummary}>
            {PROCESSING_ACTIVITIES_EN.map((activity) => (
              <li key={activity.ref}>
                <LocaleLink href={`/rgpd/registre#${activity.ref.toLowerCase()}`}>
                  <strong>
                    {activity.ref} — {activity.name}
                  </strong>
                </LocaleLink>
                : {activity.purpose}. <em>Legal basis</em>: <EnglishLegalText text={activity.legalBasis} />. <em>Retention</em>:{" "}
                <EnglishLegalText text={activity.retention.join("; ")} />.
              </li>
            ))}
          </ul>
        </div>
        <div className={styles.registerActions}>
          <CyberButton asChild variant="primary">
            <a href="/rgpd/registre.csv" download hrefLang="fr">
              Download the register (CSV spreadsheet, in French)
            </a>
          </CyberButton>
          <LocaleLink className={styles.registerBack} href="/rgpd/registre">
            View online →
          </LocaleLink>
        </div>
      </section>

      {/* SECTION 11 — CONTACT */}
      <section id="exercer-vos-droits" className={styles.section}>
        <header className={styles.head}>
          <div>
            <span className="eyebrow">SECTION 11</span>
            <h2 className={styles.sectionTitle}>Exercising your rights</h2>
          </div>
          <span className={styles.meta}>LEGAL DEADLINE: 1 MONTH</span>
        </header>
        <div className={styles.prose}>
          <p>
            To exercise one of your rights or ask a question about the processing of your data, write to or phone
            the person the association has appointed for these requests, <strong>{DATA_CONTACT_NAME}</strong>,{" "}
            {DATA_CONTACT_ROLE_EN} (contact details below). The “{REPORT_FORM_NAME_EN}” form, at the bottom of every
            page, <strong>GDPR</strong> category, and the association&apos;s contact details (section&nbsp;01) also
            remain open. We answer within <strong>one month</strong> at most (art. 12 GDPR).
          </p>
          <p>
            A request received by email or by phone (call, text, voicemail) — its content, your address or your
            number, and often your name —, as well as the reply sent by email or by text, are kept for as long as it
            takes to handle it, then {REPORT_RETENTION_DAYS_AFTER_RESOLUTION} days after it is closed, before being
            deleted from the mailbox or phone of the person to contact (register, T11). The same applies to a request
            sent to the association&apos;s email (Gmail) or phone: kept for as long as it takes to handle it, then{" "}
            {REPORT_RETENTION_DAYS_AFTER_RESOLUTION} days after it is closed. A request made through the form follows
            the rule of the <a href="#signalements">“Reports”</a> section.
          </p>
          <p>
            This person is not a data protection officer within the meaning of Article 37 of the GDPR: the
            association remains the data controller and responsible for the answer given to your request.
          </p>
        </div>
        <div className={styles.contactBlock} style={{ marginTop: 24 }}>
          <span className={styles.contactLabel}>Person to contact for your requests regarding your data</span>
          <span className={styles.contactValue}>
            {DATA_CONTACT_NAME}, {DATA_CONTACT_ROLE_EN}
          </span>
          <span className={styles.contactSub}>
            Email:{" "}
            <ProtectedContact encoded={DATA_CONTACT_EMAIL_ENCODED} kind="email" owner={`of ${DATA_CONTACT_NAME}`} />
            {" · "}Phone:{" "}
            <ProtectedContact encoded={DATA_CONTACT_PHONE_ENCODED} kind="phone" owner={`of ${DATA_CONTACT_NAME}`} />
          </span>
          <span className={styles.contactSub}>Or the “{REPORT_FORM_NAME_EN}” form, “GDPR” category:</span>
          <div style={{ marginTop: 12 }}>
            <ReportProblemButton authenticated={authenticated} initialCategory="RGPD" label="Make a GDPR request" cyber />
          </div>
        </div>
        <div className={styles.prose} style={{ marginTop: 20 }}>
          <p>
            You can at any time, without first contacting us, lodge a complaint with the <strong>CNIL</strong> (
            <span lang="fr">Commission Nationale de l&apos;Informatique et des Libertés</span>, the French data
            protection authority) at{" "}
            <a
              href="https://www.cnil.fr"
              target="_blank"
              rel="noreferrer"
              hrefLang="fr"
              style={{ color: "var(--blue-300)", textDecoration: "underline", textDecorationColor: "rgba(90,200,255,0.3)" }}
            >
              cnil.fr
            </a>
            {/* NOSONAR S6772 — le point final suit le lien sans espace */}
            .
          </p>
          <p>
            <strong>When this policy changes</strong>, every user registered before the change is informed at their
            next visit, by a window that summarizes what changes, and, if they do not come back, by Discord direct
            message or by push notification if they have turned them on. This is information, and reading it does not take
            away any of the rights described above: no agreement is requested — except, for a new version of the terms of use, the one the site asks for if you have not accepted it yet. What is based on your
            consent is set in “My profile”, without losing your account.
          </p>
        </div>
        <div className={styles.updateLine}>Last updated: {updatedLabel}</div>
        {history.length > 0 && (
          <details className={styles.history}>
            <summary>Version history ({history.length} changes)</summary>
            <ul>
              {history.map((change) => (
                <li key={change.id}>
                  <time dateTime={change.publishedAt}>{englishDay(change.publishedAt)}</time> — {change.title}
                </li>
              ))}
            </ul>
          </details>
        )}
      </section>
    </>
  );
}
