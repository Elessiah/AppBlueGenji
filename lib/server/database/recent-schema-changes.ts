import type { Pool, RowDataPacket } from "mysql2/promise";
import { isContentionError, isSchemaNoOpError } from "@/lib/server/mysql-errors";
import { ANONYMOUS_PSEUDOS } from "@/lib/shared/anonymous-pseudos";
import { ROUND_NUMBER_MAX } from "@/lib/shared/round-maps";
import { reportSchemaFailure } from "./report-schema-failure";

/**
 * Un changement de schéma : une instruction seule, ou un **groupe** de pas
 * dépendants, joués dans l'ordre et arrêtés au premier échec réel (un no-op —
 * colonne ou index déjà là, déjà parti — n'arrête rien : le pas suivant est
 * idempotent). `when`, s'il est donné, est une lecture (`information_schema`)
 * qui doit rendre au moins une ligne pour que le groupe joue : une conversion
 * qui coûterait une copie de table à chaque démarrage ne part qu'une fois.
 */
export type SchemaChange = string | { readonly when?: string; readonly steps: readonly string[] };

/** Migrations : les changements trop récents pour être repliés (`RECENT_SCHEMA_CHANGES`). */
export async function applyRecentSchemaChanges(db: Pool): Promise<void> {
  // Ce que les `CREATE TABLE` ci-dessus ne font **pas** sur une base qui existe
  // déjà : un `CREATE TABLE IF NOT EXISTS` n'ajoute aucune colonne à une table
  // présente, il ne fait rien du tout. C'est la seconde moitié de la règle des
  // deux endroits (`docs/DATABASE_SCHEMA.md`), et la seule que voie la
  // production.
  //
  // **Ce qui est replié, et ce qui ne l'est pas.** Replier un `ALTER` dans son
  // `CREATE TABLE` n'est sans danger que si toute base vivante l'a déjà joué.
  // Les soixante-trois anciens remplissent cette condition. Les colonnes
  // ci-dessous sont les **récentes** — celles dont on ne peut pas affirmer que
  // le serveur les a vues passer —, et elles restent donc écrites aux deux
  // endroits. Le coût est nul : chaque entrée retombe en silence quand la
  // colonne est là, et le bloc ne fait rien sur une base neuve.
  //
  // La liste est faite pour **rétrécir** : une colonne dont un déploiement a
  // confirmé le passage se retire d'ici, sa définition restant dans la table.
  // Ce qu'il ne faut pas faire, c'est la retirer *par anticipation* — la panne
  // n'apparaît qu'au redémarrage, sur une requête qui nomme la colonne, et il
  // est alors trop tard pour la reposer sans interruption.
  // La liste porte des **instructions entières**, et non un triplet
  // table/colonne/définition. Un triplet ne sait dire qu'`ADD COLUMN`, si bien
  // que la règle des deux endroits ne pouvait pas s'appliquer à tout le reste :
  // élargir un `ENUM`, poser un index, recomposer une clé primaire, remplir une
  // colonne neuve. La prochaine valeur de `format` n'aurait existé que dans le
  // `CREATE TABLE`, et la base qui tourne aurait rendu « Data truncated for
  // column 'format' » sur le premier tournoi créé.
  const RECENT_SCHEMA_CHANGES: readonly SchemaChange[] = [
    // DB-SCHEMA-LOT — colonnes et énumérations repliées dans les `CREATE
    // TABLE` sans que toute base vivante les ait jouées : une base de dev
    // restée en arrière (et le seed) s'arrêtait sur « Unknown column
    // 'endurance_max_rounds' ». Rattrapées ici, en tête (les `AFTER` plus bas
    // s'appuient dessus) ; partout ailleurs, des no-op.
    `ALTER TABLE bg_teams ADD COLUMN tag VARCHAR(4) NULL`,
    `ALTER TABLE bg_teams ADD UNIQUE KEY uniq_bg_teams_tag (tag)`,
    `ALTER TABLE bg_endurance_standings ADD COLUMN draws INT NOT NULL DEFAULT 0`,
    {
      when: columnTypeContains("bg_endurance_standings", "status", "NOT LIKE '%''OUT_OF_CONTENTION''%'"),
      steps: [
        `ALTER TABLE bg_endurance_standings MODIFY COLUMN status
           ENUM('ACTIVE', 'ELIMINATED', 'OUT_OF_CONTENTION', 'FORFEIT') NOT NULL DEFAULT 'ACTIVE'`,
      ],
    },
    `ALTER TABLE bg_tournaments ADD COLUMN match_format_max_maps INT NULL`,
    `ALTER TABLE bg_tournaments ADD COLUMN match_format_draws TINYINT(1) NOT NULL DEFAULT 0`,
    `ALTER TABLE bg_tournaments ADD COLUMN endurance_max_rounds INT NULL`,
    `ALTER TABLE bg_tournaments ADD COLUMN endurance_playoff_format_type ENUM('BO', 'FT') NULL`,
    `ALTER TABLE bg_tournaments ADD COLUMN endurance_playoff_format_value INT NULL`,
    // `game` resté en `ENUM('OW2','MR')` : élargi, converti, puis resserré —
    // une seule fois (la lecture ne trouve plus `'OW2'` ensuite).
    {
      when: columnTypeContains("bg_tournaments", "game", "LIKE '%''OW2''%'"),
      steps: [
        `ALTER TABLE bg_tournaments MODIFY COLUMN game ENUM('OW2', 'OW', 'MR') NOT NULL DEFAULT 'OW'`,
        `UPDATE bg_tournaments SET game = 'OW' WHERE game = 'OW2'`,
        `ALTER TABLE bg_tournaments MODIFY COLUMN game ENUM('OW', 'MR') NOT NULL DEFAULT 'OW'`,
      ],
    },
    // PR #135 — certification du tag Discord.
    `ALTER TABLE bg_discord_login_challenges ADD COLUMN handle VARCHAR(64) NULL`,
    `ALTER TABLE bg_users ADD COLUMN discord_verified_at DATETIME NULL`,
    // PR #135 — conditions d'inscription.
    `ALTER TABLE bg_tournaments ADD COLUMN registration_discord_requirement
       ENUM('NONE', 'ANY_PLAYER', 'ALL_PLAYERS') NOT NULL DEFAULT 'ANY_PLAYER'`,
    `ALTER TABLE bg_tournaments ADD COLUMN registration_min_players INT NOT NULL DEFAULT 5`,
    // PR #136 — troisième porte d'entrée. `UNIQUE` posé avec la colonne : c'est
    // l'index qui tranche la course entre deux comptes rattachant le même
    // Battle.net, le `SELECT` préalable ne donnant que le refus lisible.
    `ALTER TABLE bg_users ADD COLUMN blizzard_sub VARCHAR(191) NULL UNIQUE`,
    // PR #137 — condition d'inscription « compte Blizzard ». Le défaut `NONE`
    // n'est pas une prudence de migration : c'est le défaut du réglage, la
    // moitié du site jouant à Marvel Rivals, où un compte Battle.net ne veut
    // rien dire.
    `ALTER TABLE bg_tournaments ADD COLUMN registration_blizzard_requirement
       ENUM('NONE', 'ANY_PLAYER', 'ALL_PLAYERS') NOT NULL DEFAULT 'NONE'`,
    // Double forfait : les deux engagées d'une rencontre déclarent forfait. Une
    // colonne à part plutôt qu'une valeur de `forfeit_team_id`, qui ne sait
    // nommer qu'une équipe (`lib/shared/double-forfeit.ts`).
    `ALTER TABLE bg_matches ADD COLUMN double_forfeit BOOLEAN NOT NULL DEFAULT FALSE
       AFTER forfeit_team_id`,
    // Illustration ou logo d'un tournoi, facultatif.
    `ALTER TABLE bg_tournaments ADD COLUMN image_url VARCHAR(255) NULL`,
    `ALTER TABLE bg_tournaments ADD COLUMN image_fit ENUM('COVER', 'CONTAIN') NOT NULL DEFAULT 'COVER'`,
    `ALTER TABLE bg_tournaments ADD COLUMN image_focus_x TINYINT UNSIGNED NOT NULL DEFAULT 50`,
    `ALTER TABLE bg_tournaments ADD COLUMN image_focus_y TINYINT UNSIGNED NOT NULL DEFAULT 50`,
    // Rôles portés par une invitation : le formulaire d'invitation les
    // demandait, le serveur les jetait et le joueur arrivait toujours en DPS.
    `ALTER TABLE bg_team_invitations ADD COLUMN roles_json JSON NULL`,
    // Visites sans lien vers le compte : seul reste le fait qu'il y en avait un.
    // Le retrait de `user_id` suit, plus bas, avec les autres `DROP COLUMN`.
    `ALTER TABLE bg_site_visits ADD COLUMN authenticated TINYINT(1) NOT NULL DEFAULT 0
       AFTER visitor_key`,
    // Sur quoi repose le rattachement Discord : le bouton (OAuth) ou le code en
    // message privé. `NULL` par défaut, et **aucun remplissage** — les
    // rattachements existants ne portent aucune trace de leur porte, et leur en
    // attribuer une serait affirmer ce qu'on ignore.
    `ALTER TABLE bg_users ADD COLUMN discord_link_method ENUM('DM_CODE', 'OAUTH') NULL
       AFTER discord_verified_at`,
    // Lancement d'un match (`lib/shared/match-launch.ts`) : équipe hôte, caster
    // inscrit et les trois « Prêt ». Colonne et clé étrangère dans **une seule**
    // instruction : rejouée sur une base qui les porte, elle bute d'abord sur la
    // colonne (`ER_DUP_FIELDNAME`, toléré) au lieu de journaliser une contrainte
    // en double à chaque démarrage. `launched_at` suit plus bas, à part : elle
    // demande un remplissage.
    `ALTER TABLE bg_matches ADD COLUMN host_team_id BIGINT NULL AFTER live_started_at,
       ADD CONSTRAINT fk_bg_matches_host_team FOREIGN KEY (host_team_id)
         REFERENCES bg_teams(id) ON DELETE SET NULL`,
    `ALTER TABLE bg_matches ADD COLUMN caster_user_id BIGINT NULL AFTER host_team_id,
       ADD INDEX idx_bg_matches_caster (caster_user_id),
       ADD CONSTRAINT fk_bg_matches_caster FOREIGN KEY (caster_user_id)
         REFERENCES bg_users(id) ON DELETE SET NULL`,
    `ALTER TABLE bg_matches ADD COLUMN lobby_opened_at DATETIME NULL AFTER caster_user_id`,
    // Appariement auquel l'état de lancement se rapporte (`launchPairingKey`) :
    // un match réécrit sur place ne doit pas hériter des « Prêt » d'avant.
    `ALTER TABLE bg_matches ADD COLUMN launch_pairing VARCHAR(48) NULL AFTER lobby_opened_at`,
    `ALTER TABLE bg_matches ADD COLUMN team1_ready_at DATETIME NULL AFTER lobby_opened_at`,
    `ALTER TABLE bg_matches ADD COLUMN team2_ready_at DATETIME NULL AFTER team1_ready_at`,
    `ALTER TABLE bg_matches ADD COLUMN caster_ready_at DATETIME NULL AFTER team2_ready_at`,
    // Lien YouTube de la rediff d'un match terminé (`lib/shared/match-replay.ts`).
    `ALTER TABLE bg_matches ADD COLUMN replay_url VARCHAR(255) NULL AFTER live_started_at`,
    // Bandeau d'une carte partenaire (`lib/shared/sponsor-card.ts`), facultatif.
    `ALTER TABLE bg_sponsors ADD COLUMN banner_url VARCHAR(255) NULL AFTER logo_url`,
    // Statut d'importance d'une annonce de recrutement, qui remplace la mise en
    // avant `highlight` (report et retrait de l'ancienne colonne plus bas).
    `ALTER TABLE bg_recruitment_ads ADD COLUMN priority
       ENUM('PRIORITY', 'IMPORTANT', 'OPTIONAL') NOT NULL DEFAULT 'OPTIONAL'
       AFTER contact_preferred`,
    // Tag Discord visible des autres joueurs (`canViewDiscordTag`). Défaut `0` :
    // l'exposition est un choix du joueur, et le tag d'un compte existant garde
    // le public sous lequel il a été saisi.
    `ALTER TABLE bg_users ADD COLUMN visible_discord TINYINT(1) NOT NULL DEFAULT 0
       AFTER visible_major`,
    // Conditions d'utilisation : dernière version acceptée par le compte
    // (`lib/shared/terms-of-use.ts`). `NULL` = jamais acceptées, et **aucun
    // remplissage** — on n'attribue pas une acceptation que personne n'a donnée.
    `ALTER TABLE bg_users ADD COLUMN terms_version INT NULL AFTER platform_roles_json`,
    `ALTER TABLE bg_users ADD COLUMN terms_accepted_at DATETIME NULL AFTER terms_version`,
    // Même type que `bg_teams.logo_url`, dont la colonne recopie la valeur : en
    // `VARCHAR(255)`, supprimer un ancien logo à l'adresse longue échouait
    // (`ER_DATA_TOO_LONG`) et le laissait en ligne. Sans effet sur une base qui
    // la porte déjà en `TEXT`.
    `ALTER TABLE bg_logo_quarantines MODIFY logo_url TEXT NOT NULL`,
    // Quarantaine des avatars, à côté de celle des logos d'équipe — même table,
    // même cycle (masquage, contestation, rétablissement ou suppression), un
    // second pointeur mutuellement exclusif du premier plutôt qu'une colonne
    // « type » (voir le commentaire du `CREATE TABLE`). `team_id` devient
    // nullable pour laisser la place à une ligne qui ne désigne qu'un joueur.
    `ALTER TABLE bg_logo_quarantines MODIFY team_id BIGINT NULL`,
    `ALTER TABLE bg_logo_quarantines ADD COLUMN user_id BIGINT NULL AFTER team_id`,
    `ALTER TABLE bg_logo_quarantines ADD INDEX idx_bg_logo_quarantines_user (user_id)`,
    `ALTER TABLE bg_logo_quarantines
       ADD CONSTRAINT fk_bg_logo_quarantines_quarantined_user FOREIGN KEY (user_id)
         REFERENCES bg_users(id) ON DELETE CASCADE`,    // Catégories « RGPD » et « Hébergeur » du formulaire de signalement, qui
    // remplacent l'adresse électronique de contact que le site ne publie plus
    // (`lib/shared/legal-contact.ts`). Un `MODIFY` qui ne fait qu'élargir
    // l'ENUM : rejoué sur une base qui le porte déjà, il ne change rien.
    `ALTER TABLE bg_reports MODIFY category
       ENUM('COPYRIGHT', 'MODERATION', 'BUG', 'RGPD', 'HOSTING', 'OTHER', 'CONTEST') NOT NULL`,
    // Jeton d'un défi de connexion Discord, **haché** : la demande de code ne
    // rend plus l'identifiant Discord (c'était un oracle anonyme), et désigner
    // le défi par son numéro de ligne, séquentiel, laissait brûler les codes de
    // tout le site. `NULL` pour les lignes d'avant, qui expirent en dix minutes.
    // Colonne et index dans **une seule** instruction : rejouée, elle bute
    // d'abord sur la colonne (`ER_DUP_FIELDNAME`, toléré).
    `ALTER TABLE bg_discord_login_challenges ADD COLUMN lookup_hash CHAR(64) NULL AFTER discord_id,
       ADD UNIQUE INDEX uniq_bg_challenges_lookup (lookup_hash)`,
    // EF-14 — usage d'un code (connexion ou rattachement d'un tag) : un code
    // de certification ne connecte pas, un code de connexion ne certifie pas.
    // `NULL` le temps de la migration : les défis d'avant sont marqués consommés
    // juste après (le joueur redemande un code). Les bases neuves la créent `NOT NULL`.
    // Les trois pas forment un groupe : une colonne non posée (verrou) n'est
    // ni remplie ni resserrée.
    {
      steps: [
        `ALTER TABLE bg_discord_login_challenges ADD COLUMN purpose ENUM('LOGIN', 'HANDLE') NULL AFTER handle`,
    // Puis `NOT NULL`, comme sur une base neuve : sous le `sql_mode` strict par
    // défaut de MySQL 8 et de MariaDB, une insertion qui oublierait l'usage
    // échoue partout, au lieu d'émettre en production un code refusé de tous.
    // Les défis d'avant sont **marqués consommés**, jamais supprimés : ils
    // comptent encore dans les plafonds de codes du compte (une suppression les
    // remettrait à zéro au déploiement, doublant le budget du jour). Le
    // redémarrage pm2 arrête l'ancien processus avant de lancer le neuf : aucune
    // insertion sans usage ne suit le `MODIFY`. **Retour arrière** : une version
    // d'avant EF-14 n'écrit pas l'usage et n'émet plus aucun code sur cette base
    // (`docs/DEPLOYMENT.md`). Rejouées, les deux ne changent rien.
        `UPDATE bg_discord_login_challenges SET purpose = 'LOGIN', consumed_at = COALESCE(consumed_at, NOW())
           WHERE purpose IS NULL`,
        `ALTER TABLE bg_discord_login_challenges MODIFY purpose ENUM('LOGIN', 'HANDLE') NOT NULL`,
      ],
    },
    // Cible d'un signalement réellement prévenue : le délai de reprévenance et
    // le plafond de l'auteur ne comptent plus que les messages partis. `NULL`
    // pour les lignes d'avant, **sans remplissage** — on ne sait pas lesquelles
    // ont reçu un message.
    `ALTER TABLE bg_report_targets ADD COLUMN notified_at DATETIME NULL AFTER label_snapshot`,
    // Origine du tag Discord : la connexion n'en certifie plus aucun, elle
    // l'enregistre, et un compte rattaché certifie d'un clic — un pseudo
    // **nommé par Discord** seulement. `0` par défaut et **aucun remplissage** :
    // on ne sait pas quels tags anciens ont été tapés à la main. Un tag déjà
    // certifié n'a de toute façon plus rien à certifier.
    `ALTER TABLE bg_users ADD COLUMN discord_pseudo_from_discord TINYINT(1) NOT NULL DEFAULT 0
       AFTER discord_link_method`,
    // Signalements traités par obligation légale (RGPD, droit d'auteur,
    // hébergeur, contestation) : plus de case d'accord, donc pas de date de
    // consentement. Idempotent, rejouable.
    `ALTER TABLE bg_reports MODIFY COLUMN consent_at DATETIME NULL`,
    // Contestation ouverte à l'auteur du signalement : qui conteste est écrit
    // avec la contestation, la purge des images masquées ne comptant que celle
    // d'une personne visée. Aucun remplissage : avant la colonne, seules les
    // personnes visées pouvaient contester, et `NULL` se lit ainsi.
    `ALTER TABLE bg_reports ADD COLUMN contest_role ENUM('TARGET', 'NOTIFIER') NULL AFTER parent_report_id`,
    // Empreintes de visiteur bornées à `SITE_VISITOR_RETENTION_MONTHS` depuis la
    // dernière visite. Aucun remplissage : la dernière visite d'une empreinte
    // déjà repliée n'est écrite nulle part, et le défaut (l'instant de l'ajout)
    // fait courir sa durée depuis le déploiement — la lecture prudente, qui
    // n'efface rien sur une date inventée. Le repli rajeunit ensuite celles
    // dont le détail est encore là.
    `ALTER TABLE bg_site_visitors ADD COLUMN last_seen_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP`,
    `ALTER TABLE bg_site_visitors ADD INDEX idx_bg_site_visitors_last_seen (last_seen_at)`,
    // Suspensions de compte : une **table neuve** n'a pas d'`ALTER` à jouer — son
    // `CREATE TABLE IF NOT EXISTS`, plus haut, *est* sa migration sur une base
    // qui tourne. L'entrée ci-dessous ne fait que tenir la règle des deux
    // endroits pour l'index que lisent la session et la connexion : sans effet
    // (erreur tolérée) quand la table vient d'être créée avec lui.
    `ALTER TABLE bg_account_suspensions ADD INDEX idx_bg_account_suspensions_user (user_id, lifted_at)`,
    // Matchs planifiés par l'arbitrage : option éteinte par défaut, donc aucun
    // tournoi existant ne change de comportement.
    `ALTER TABLE bg_tournaments ADD COLUMN referee_scheduling TINYINT(1) NOT NULL DEFAULT 0
       AFTER registration_min_players`,
    // Détail map par map (`docs/features/MAP_SCORES.md`) : table neuve, son
    // `CREATE TABLE IF NOT EXISTS` est sa migration — rien à rejouer ici.
    // i18n lot 5b — l'anglais des contenus saisis par le staff sur les pages de
    // l'association (`lib/shared/staff-translation.ts`). `NULL` = pas encore
    // traduit : la ligne n'est pas rendue sous `/en` jusqu'au rattrapage.
    `ALTER TABLE bg_bureau_members ADD COLUMN role_en VARCHAR(120) NULL AFTER role`,
    `ALTER TABLE bg_about_stats ADD COLUMN label_en VARCHAR(60) NULL AFTER label`,
    `ALTER TABLE bg_about_pillars ADD COLUMN title_en VARCHAR(60) NULL AFTER text`,
    `ALTER TABLE bg_about_pillars ADD COLUMN text_en VARCHAR(240) NULL AFTER title_en`,
    `ALTER TABLE bg_sponsors ADD COLUMN description_en TEXT NULL AFTER description`,
    `ALTER TABLE bg_benevoles ADD COLUMN category_en VARCHAR(120) NULL AFTER category`,
    `ALTER TABLE bg_recruitment_ads ADD COLUMN title_en VARCHAR(140) NULL AFTER title`,
    `ALTER TABLE bg_recruitment_ads ADD COLUMN roles_en VARCHAR(200) NULL AFTER roles`,
    `ALTER TABLE bg_recruitment_ads ADD COLUMN body_en TEXT NULL AFTER body`,
    // Tournoi annuel — sortie « hors course » anticipée devenue une option,
    // décochée par défaut : le défaut 0 l'éteint sur tout tournoi existant,
    // sans autre migration. Décision de l'utilisateur (2026-10-12) : aucune
    // équipe n'était encore « hors course » en production au déploiement.
    `ALTER TABLE bg_tournaments ADD COLUMN endurance_early_exit TINYINT(1) NOT NULL DEFAULT 0
       AFTER endurance_max_rounds`,
    // i18n lot 9-3 — langue du compte (`lib/server/users/account-locale.ts`) :
    // celle de la dernière connexion, modifiable dans « Mon profil » ; elle
    // choisit la langue des notifications push. Défaut `fr` : tout compte
    // existant garde le français jusqu'à sa prochaine connexion.
    `ALTER TABLE bg_users ADD COLUMN locale ENUM('fr', 'en') NOT NULL DEFAULT 'fr' AFTER terms_accepted_at`,
    // Messages privés de match (`lib/server/users/match-dm-preference.ts`) :
    // l'opposition du joueur aux messages privés Discord de ses matchs. Défaut
    // `1` : tout compte existant les reçoit comme avant.
    `ALTER TABLE bg_users ADD COLUMN match_dm_enabled TINYINT(1) NOT NULL DEFAULT 1 AFTER locale`,
    // PR #441 — la marque `TOLD` retient l'horaire reçu par les joueurs : c'est
    // lui que cite « au lieu du … » et que retire « Horaire du match retiré ».
    `ALTER TABLE bg_match_reminders ADD COLUMN start_at DATETIME NULL AFTER sent_at`,
    // PR #441 — le balayage des rappels lit les manches par leur horaire (dans
    // les 48 heures) à chaque lecture de `/tournois`, une fois par minute au plus :
    // sans index, toute l'histoire des matchs était relue à chaque passage.
    `ALTER TABLE bg_matches ADD INDEX idx_bg_matches_start_at (start_at)`,
    // EF-07 — le bandeau de l'accueil lit les trois derniers matchs terminés
    // (`WHERE status = 'COMPLETED' ORDER BY updated_at DESC LIMIT 3`) à chaque
    // recalcul de son cache : avec le seul index sur `status`, tout l'historique
    // terminé était lu puis trié pour en garder trois.
    // EF-24 — `idx_bg_matches_status (status)` est un préfixe strict de
    // `idx_bg_matches_status_updated` : tenu à chaque écriture de match sans
    // servir une lecture de plus (aucune requête ne le force). Retiré **après**
    // la pose du composé, dans le même groupe : une pose en échec réel
    // (verrou, disque) le garde, et aucune lecture par statut ne reste sans
    // index ; composé déjà là (`ER_DUP_KEYNAME`) ou ancien déjà parti
    // (`ER_CANT_DROP_FIELD_OR_KEY`) : des no-op.
    {
      steps: [
        `ALTER TABLE bg_matches ADD INDEX idx_bg_matches_status_updated (status, updated_at)`,
        `ALTER TABLE bg_matches DROP INDEX idx_bg_matches_status`,
      ],
    },
    // EF-24 — compteur « Équipes actives » de l'accueil (`loadSiteCounts` :
    // `solo_user_id IS NULL AND deleted_at IS NULL`) lu dans l'index seul, sans
    // parcourir chaque ligne d'équipe à chaque reconstruction des statistiques.
    `ALTER TABLE bg_teams ADD INDEX idx_bg_teams_solo_deleted (solo_user_id, deleted_at)`,
    // Phase de lancement des matchs devenue une option du tournoi
    // (`docs/features/MATCH_LAUNCH.md`). Décision de l'utilisateur
    // (2026-10-13) : défaut 0, si bien que tout tournoi existant passe sans
    // lancement — un match part dès son heure, sans « Prêt » ni modale.
    `ALTER TABLE bg_tournaments ADD COLUMN match_launch_phase TINYINT(1) NOT NULL DEFAULT 0
       AFTER referee_scheduling`,
    // PR #441 — marque `TOLD` (un horaire reçu, `lib/shared/discord-notifications.ts`).
    // Données seulement, rejouées à chaque démarrage sans effet une seconde fois.
    // 1. Un palier posé par l'ancien code l'était toujours avec un message :
    //    il prouve un horaire reçu. `P7D` et `PT1H` n'existent plus — le nouveau
    //    code ne les écrit jamais. `P1D` n'est pas lu : le nouveau code le
    //    réserve avant l'envoi, et l'ancien ne le posait jamais sans `P7D`
    //    (consommé avec lui, ou envoyé avant lui). L'horaire reçu est celui de
    //    la manche : l'ancien code effaçait ses paliers à chaque changement de
    //    date. Une marque sans horaire ne signifie ainsi qu'une chose — un
    //    retrait remis aux joueurs, qui ne tiennent plus d'horaire.
    `INSERT IGNORE INTO bg_match_reminders (match_id, offset_key, start_at)
       SELECT DISTINCT r.match_id, 'TOLD', m.start_at FROM bg_match_reminders r
         JOIN bg_matches m ON m.id = r.match_id
        WHERE r.offset_key IN ('P7D', 'PT1H')`,
    // 2. Une marque d'observation seule, posée en silence par l'ancien balayage
    //    (sept à huit jours avant, dans l'attente du palier « une semaine »
    //    retiré) : sans elle, la manche sera annoncée par le nouveau balayage.
    //    Bornée par la date (un `DELETE` ne peut relire sa table) : jusque-là,
    //    une marque seule du nouveau code (annonce partie vers personne) est
    //    effacée au redémarrage, et l'annonce simplement retentée. Les marques
    //    des arbitres (`STAFF`, horaire poussé ; `REFS`, citation au programme
    //    d'arbitrage) ne disent rien des joueurs : elles ne comptent pas.
    `DELETE r FROM bg_match_reminders r
       JOIN bg_matches m ON m.id = r.match_id
       LEFT JOIN bg_match_reminders o ON o.match_id = r.match_id AND o.offset_key NOT IN ('SEEN', 'STAFF', 'REFS')
      WHERE r.offset_key = 'SEEN' AND o.match_id IS NULL
        AND r.sent_at < '2026-10-31' AND m.start_at > NOW()`,
    // Conditions v6 — acceptation dans la fenêtre bloquante par un compte
    // qui ne gère aucune équipe (`SIGNED_IN`).
    `ALTER TABLE bg_terms_acceptances MODIFY COLUMN context
       ENUM('SIGNUP', 'LOGIN', 'TEAM_CREATION', 'TEAM_MANAGEMENT', 'SIGNED_IN') NOT NULL`,
    // Soirées #live — message parti sans mention : ses modifications n'en
    // écrivent pas (bases de dev créées avant la colonne).
    `ALTER TABLE bg_live_evenings ADD COLUMN silent BOOLEAN NOT NULL DEFAULT FALSE`,
    // Soirées #live — envoi qui notifie parti (issue incertaine comprise) : le
    // match suivant ne notifie pas une seconde fois.
    `ALTER TABLE bg_live_evenings ADD COLUMN notified BOOLEAN NOT NULL DEFAULT FALSE`,
    // Annonces #live refusées (rien n'est parti, jamais réessayées) : hors des
    // soirées, sans fausser leur date.
    `ALTER TABLE bg_live_announcements ADD COLUMN refused BOOLEAN NOT NULL DEFAULT FALSE`,
    // Soirées #live — message supprimé de #live : la soirée se ferme, rien ne
    // le republie.
    `ALTER TABLE bg_live_evenings ADD COLUMN closed BOOLEAN NOT NULL DEFAULT FALSE`,
    // « Ne plus afficher » sur la modale d'arrivée du recrutement, gardé sur le
    // compte (`docs/features/RECRUITMENT.md` § Ne plus afficher).
    `ALTER TABLE bg_users ADD COLUMN recruitment_modal_off TINYINT(1) NOT NULL DEFAULT 0`,
    // Validation d'office suspendue par un « Enregistrer » de l'arbitrage sur
    // un report seul (`docs/features/SCORE_DISPUTE_LOCK.md` § Arbitre et report seul).
    `ALTER TABLE bg_matches ADD COLUMN score_validation_paused_at DATETIME NULL`,
    // Fenêtre « Certifier ton tag Discord » proposée à la connexion
    // (`docs/features/DISCORD_CERTIFY_PROMPT.md`) : « Ne plus voir » sur le
    // compte, et la proposition due sur la session ouverte par Discord ou Blizzard.
    `ALTER TABLE bg_users ADD COLUMN discord_certify_prompt_dismissed_at DATETIME NULL`,
    `ALTER TABLE bg_user_sessions ADD COLUMN certify_prompt_due TINYINT(1) NOT NULL DEFAULT 0`,
    // Chiffres clés « L'association » — valeur anglaise facultative
    // (`docs/features/ABOUT_STATS_MANAGEMENT.md`) : `NULL` = la valeur
    // française est reprise sous `/en`, donc rien à rattraper.
    `ALTER TABLE bg_about_stats ADD COLUMN value_en VARCHAR(40) NULL AFTER value`,
    // Co-casters et streams multiples (`docs/features/MATCH_LAUNCH.md`
    // § Casters et streams) : le lien et le caster unique de `bg_matches`
    // passent dans `bg_match_streams` / `bg_match_casters`, créées plus haut.
    // 0. Le stream du staff (`staff_owned`), sur une table créée avant la
    //    colonne ; là où la table naît avec, `ER_DUP_FIELDNAME` est toléré.
    `ALTER TABLE bg_match_streams ADD COLUMN staff_owned TINYINT(1) NOT NULL DEFAULT 0 AFTER live_url`,
    //    Le compte qui a fourni le lien d'un stream de caster (`link_user_id`),
    //    que l'effacement de ce compte retire (`withdrawUserCasts`).
    `ALTER TABLE bg_match_streams ADD COLUMN link_user_id BIGINT NULL AFTER staff_owned`,
    `ALTER TABLE bg_match_streams ADD INDEX idx_bg_match_streams_link_user (link_user_id)`,
    // 1. Un stream par match qui avait un lien ou un caster — jamais deux : un
    //    match qui a déjà le sien est sauté. Avant les co-casters, seul le staff
    //    posait un lien : un stream qui en a un est celui du staff.
    `INSERT INTO bg_match_streams (match_id, live_url, staff_owned)
       SELECT m.id, m.live_url, m.live_url IS NOT NULL FROM bg_matches m
        WHERE (m.live_url IS NOT NULL OR m.caster_user_id IS NOT NULL)
          AND NOT EXISTS (SELECT 1 FROM bg_match_streams s WHERE s.match_id = m.id)`,
    // 2. Le caster rejoint ce stream, avec son « Prêt ».
    `INSERT IGNORE INTO bg_match_casters (match_id, user_id, stream_id, ready_at)
       SELECT m.id, m.caster_user_id,
              (SELECT MIN(s.id) FROM bg_match_streams s WHERE s.match_id = m.id),
              m.caster_ready_at
         FROM bg_matches m
        WHERE m.caster_user_id IS NOT NULL
          AND EXISTS (SELECT 1 FROM bg_match_streams s WHERE s.match_id = m.id)`,
    // 2 bis. Un stream de caster ouvert avant `link_user_id` : son lien est
    //    rattaché à son caster quand il n'en a qu'un **et** que ce caster l'a
    //    ouvert (inscrit dans la seconde de sa création, `claimMatchCast`) —
    //    sans ambiguïté : un co-caster resté seul après le départ de celui
    //    qui l'avait ouvert ne reçoit pas un lien qui n'est pas le sien. Le
    //    lien déjà rattaché n'est jamais réécrit : un second passage ne
    //    change rien.
    `UPDATE bg_match_streams s
        SET s.link_user_id = (SELECT MIN(c.user_id) FROM bg_match_casters c
                               WHERE c.match_id = s.match_id AND c.stream_id = s.id)
      WHERE s.staff_owned = 0 AND s.live_url IS NOT NULL AND s.link_user_id IS NULL
        AND (SELECT COUNT(*) FROM bg_match_casters c
              WHERE c.match_id = s.match_id AND c.stream_id = s.id
                AND c.created_at <= s.created_at + INTERVAL 1 SECOND) = 1
        AND (SELECT COUNT(*) FROM bg_match_casters c
              WHERE c.match_id = s.match_id AND c.stream_id = s.id) = 1`,
    // 2 ter. Le lien rattaché à un compte **supprimé** (anonymisé, ou effacé :
    //    `link_user_id` n'a pas de clé étrangère) avant ce rattrapage :
    //    la suppression d'aujourd'hui l'aurait retiré (`withdrawUserCasts`),
    //    celle d'hier ne savait pas le trouver. Idempotent : ne touche que des
    //    liens d'un compte supprimé, qui n'en garde aucun.
    `UPDATE bg_match_streams s
        LEFT JOIN bg_users u ON u.id = s.link_user_id
        SET s.live_url = NULL, s.link_user_id = NULL
      WHERE s.link_user_id IS NOT NULL AND (u.id IS NULL OR u.is_deleted = 1)`,
    // 2 quater. Un stream que plus rien ne justifie — ni lien, ni caster qui
    //    le tienne (souvent celui que 2 ter vient de vider) — s'efface, comme
    //    le ferait le ménage du match (`orphanStreamIds`). Idempotent ; la
    //    sous-requête lit une autre table (MariaDB).
    `DELETE FROM bg_match_streams
      WHERE live_url IS NULL
        AND NOT EXISTS (SELECT 1 FROM bg_match_casters c WHERE c.stream_id = bg_match_streams.id)`,
    // 3. Les anciennes colonnes sont vidées — plus rien ne les écrit : un
    //    redémarrage ne recopie rien, et rien de périmé ne revient. Seulement
    //    ce qui est **arrivé** dans les nouvelles tables : si 1 ou 2 a échoué,
    //    la donnée reste en place et la copie se retente au démarrage suivant.
    `UPDATE bg_matches m SET m.live_url = NULL, m.caster_user_id = NULL, m.caster_ready_at = NULL
      WHERE (m.live_url IS NOT NULL OR m.caster_user_id IS NOT NULL OR m.caster_ready_at IS NOT NULL)
        AND (m.live_url IS NULL
             OR EXISTS (SELECT 1 FROM bg_match_streams s WHERE s.match_id = m.id))
        AND (m.caster_user_id IS NULL
             OR EXISTS (SELECT 1 FROM bg_match_casters c WHERE c.match_id = m.id AND c.user_id = m.caster_user_id))`,
    // Arbitre désigné, autogestion et première carte d'un match
    // (`docs/features/MATCH_REFEREE.md`). Colonne, index et clé étrangère en
    // une instruction : sur une base qui a déjà la colonne, tout retombe
    // ensemble (`ER_DUP_FIELDNAME`), rien n'est posé à moitié.
    `ALTER TABLE bg_matches ADD COLUMN referee_user_id BIGINT NULL AFTER host_team_id,
       ADD INDEX idx_bg_matches_referee (referee_user_id),
       ADD CONSTRAINT fk_bg_matches_referee FOREIGN KEY (referee_user_id)
         REFERENCES bg_users(id) ON DELETE SET NULL`,
    `ALTER TABLE bg_matches ADD COLUMN referee_ready_at DATETIME NULL AFTER referee_user_id`,
    `ALTER TABLE bg_matches ADD COLUMN self_managed TINYINT(1) NOT NULL DEFAULT 0 AFTER referee_ready_at`,
    `ALTER TABLE bg_matches ADD COLUMN first_map VARCHAR(64) NULL AFTER self_managed`,
    // « Ne plus voir » de l'invitation à certifier de la fiche tournoi, gardé
    // sur le compte et non plus dans le navigateur (`CERTIFICATION_PROMPT.md`).
    `ALTER TABLE bg_users ADD COLUMN certification_prompt_dismissed_at DATETIME NULL`,
    // Cartes par manche et règles de ban (`docs/features/ROUND_MAPS.md`) ; la
    // table `bg_tournament_round_maps` est neuve, son `CREATE TABLE` suffit.
    `ALTER TABLE bg_matches ADD COLUMN map_picks TEXT NULL AFTER first_map`,
    `ALTER TABLE bg_tournaments ADD COLUMN first_ban_rule ENUM('NON_HOST', 'HOST') NOT NULL DEFAULT 'NON_HOST'`,
    `ALTER TABLE bg_tournaments ADD COLUMN next_ban_rule ENUM('LOSER', 'WINNER') NOT NULL DEFAULT 'LOSER'`,
    `ALTER TABLE bg_tournaments ADD COLUMN next_pick_rule ENUM('LOSER', 'FREE') NOT NULL DEFAULT 'LOSER'`,
    // Opposition retenue d'un arbitre (`docs/features/MATCH_REFEREE.md`) : plus
    // aucun arbitrage tant qu'elle n'est pas levée.
    `ALTER TABLE bg_users ADD COLUMN referee_objection_at DATETIME NULL`,
    // Origine du BattleTag (`lib/server/battletag-origin.ts`) : un BattleTag
    // tapé est gardé sous un Battle.net qui n'en donne aucun, sans passer pour
    // vérifié. `0` et **aucun remplissage** : les tags antérieurs gardent la
    // règle d'avant jusqu'à la prochaine connexion Battle.net.
    `ALTER TABLE bg_users ADD COLUMN overwatch_battletag_typed TINYINT(1) NOT NULL DEFAULT 0
       AFTER overwatch_battletag`,
    // Annonces GETI (`docs/features/GETI_INFO.md`) : la table `bg_geti_posts` est
    // neuve, son `CREATE TABLE` (`schema/geti.ts`) suffit ; seule la colonne
    // `source` (annonce directe ou relais de GETI Bot) est venue après une
    // première création de la table sur les bases de développement.
    `ALTER TABLE bg_geti_posts ADD COLUMN source VARCHAR(8) NOT NULL DEFAULT 'relay' AFTER category`,
    // Oppositions GETI (`lib/server/geti/objections.ts`) : retirer et écarter les
    // annonces d'un auteur lit `author_id` ; déjà là (`ER_DUP_KEYNAME`) : toléré.
    `ALTER TABLE bg_geti_posts ADD INDEX idx_bg_geti_posts_author (author_id)`,
    // Traces d'alertes GETI (`lib/server/geti/alerts.ts`) : elles partent avec
    // l'annonce (registre T21 : rien n'est gardé d'une annonce retirée). Sur une
    // base de développement qui a déjà la table sans la clé : les traces sans
    // annonce partent d'abord (sinon la clé est refusée), puis la clé est posée.
    // Joué seulement tant que la clé manque (`foreignKeyMissing`) : rejouer le
    // `DELETE` parcourrait toute la table à chaque démarrage (sans rien retirer
    // une fois la clé posée) — l'`ADD CONSTRAINT` rejoué, lui, serait toléré
    // (clé en double, `isSchemaNoOpError`). Une base neuve l'a par son
    // `CREATE TABLE`. À retirer une fois jouée partout.
    {
      when: foreignKeyMissing("bg_geti_alert_hits", "fk_bg_geti_alert_hits_post"),
      steps: [
        `DELETE h FROM bg_geti_alert_hits h
           LEFT JOIN bg_geti_posts p ON p.message_id = h.message_id
          WHERE p.id IS NULL`,
        `ALTER TABLE bg_geti_alert_hits
           ADD CONSTRAINT fk_bg_geti_alert_hits_post FOREIGN KEY (message_id)
             REFERENCES bg_geti_posts(message_id) ON DELETE CASCADE`,
      ],
    },
    // Map de départage d'un tour de play-offs à format défini (`ROUND_MAPS.md`).
    `ALTER TABLE bg_tournament_round_maps ADD COLUMN tiebreak_map VARCHAR(64) NULL AFTER slots_json`,
    // Salons vocaux d'équipe (`docs/features/MATCH_VOICE.md`) : option éteinte par
    // défaut ; la table `bg_match_voice_channels` est créée par son `CREATE TABLE`,
    // puis allégée plus bas (`DROP COLUMN members, counted_at`) sur les bases où une
    // version précédente l'avait créée avec ces colonnes.
    `ALTER TABLE bg_tournaments ADD COLUMN team_voice_channels TINYINT(1) NOT NULL DEFAULT 0
       AFTER match_launch_phase`,
    // Suppression de compte réversible 30 jours (`docs/features/ACCOUNT_DELETION.md`) ;
    // les tables `bg_account_reactivation_tickets`, `bg_account_deletion_holds` et
    // `bg_blocked_image_hashes` sont neuves, leur `CREATE TABLE` suffit.
    `ALTER TABLE bg_users ADD COLUMN deletion_requested_at DATETIME NULL AFTER is_deleted`,
    `ALTER TABLE bg_users ADD INDEX idx_bg_users_deletion_requested (deletion_requested_at)`,
    // EF-15 — la manche entre dans l'index de phase : les lectures verrouillantes
    // des manches postérieures (`laterRoundsHaveScoreInput`) et le `DELETE … AND
    // round_number = ?` du réappariement ne verrouillent plus que leurs manches,
    // et non toute la phase et ses intervalles. `idx_bg_matches_phase`, préfixe
    // strict du nouvel index, part **dans la même instruction** : un `ALTER`
    // est atomique, l'ancien index ne tombe donc jamais sans que le nouveau
    // soit posé (pose refusée — verrou, disque — : les deux restent ; déjà
    // jouée, ou base neuve sans l'ancien index : `ER_CANT_DROP_FIELD_OR_KEY`,
    // les listes de retrait étant vérifiées d'abord — un no-op, la pose seule
    // ci-dessous garantit le nouvel index).
    `ALTER TABLE bg_matches ADD INDEX idx_bg_matches_phase_round (tournament_id, phase_id, round_number),
       DROP INDEX idx_bg_matches_phase`,
    // Base où l'ancien index manquait : l'échange tombe sur son `DROP`
    // (`ER_CANT_DROP_FIELD_OR_KEY`, toléré) et ne pose rien — la pose seule le
    // rattrape. Partout ailleurs, `ER_DUP_KEYNAME`, un no-op.
    // DB-SCHEMA-LOT — `idx_bg_matches_tournament (tournament_id)` est un
    // préfixe strict de `idx_bg_matches_phase_round` : un B-tree de plus à
    // chaque écriture de match. Retiré dans le groupe de la pose, jamais sans
    // elle (la clé étrangère `tournament_id` garde ainsi toujours un index).
    {
      steps: [
        `ALTER TABLE bg_matches ADD INDEX idx_bg_matches_phase_round (tournament_id, phase_id, round_number)`,
        `ALTER TABLE bg_matches DROP INDEX idx_bg_matches_tournament`,
      ],
    },
    // EF-16 — la visibilité (`start_visibility_at <= ?`, ou `> ?` pour les
    // invisibles du staff) borne toutes les lectures de la liste des tournois,
    // du décompte des terminés et du sous-ensemble des plus récents : sans
    // index, chaque reconstruction de la liste parcourait toute la table.
    `ALTER TABLE bg_tournaments ADD INDEX idx_bg_tournaments_start_visibility (start_visibility_at)`,
    // ERASURE-D2 — le rattrapage de démarrage et le passage horaire ne relèvent que
    // les comptes supprimés (une poignée) : sans index, chaque démarrage de chaque
    // processus parcourait toute la table des comptes.
    `ALTER TABLE bg_users ADD INDEX idx_bg_users_is_deleted (is_deleted)`,
    // CAST-SETTINGS — BattleTag donné pour un cast précis
    // (`docs/features/CAST_SETTINGS.md`) : nul partout au départ, donc aucun
    // remplissage — un cast sans tag propre montre celui du compte, comme avant.
    `ALTER TABLE bg_match_casters ADD COLUMN cast_battletag VARCHAR(64) NULL AFTER ready_at`,
    // EF-43 — le lancement ne dépend plus des salons vocaux d'équipe
    // (`docs/features/MATCH_VOICE.md`) : le site ne compte plus personne, le
    // nombre et sa date partent. Déjà jouée ou base neuve :
    // `ER_CANT_DROP_FIELD_OR_KEY`, ignoré comme toute instruction déjà passée.
    // `ALGORITHM=COPY` : la table est reconstruite, les nombres quittent ses pages
    // (un retrait « instantané » de MariaDB les y laisserait jusqu'à la réécriture).
    `ALTER TABLE bg_match_voice_channels DROP COLUMN members, DROP COLUMN counted_at, ALGORITHM=COPY`,
    // MATCH-VOICE — dernier échec de rendu dû à une panne du bot entier
    // (`docs/features/MATCH_VOICE.md`) : `0` partout au départ, aucun remplissage —
    // une ligne déjà en échec garde la règle d'avant jusqu'à son prochain essai.
    `ALTER TABLE bg_match_voice_channels ADD COLUMN failed_wide TINYINT(1) NOT NULL DEFAULT 0 AFTER failed_at`,
    // CAST-FOLLOWUP — le caster qui a posé le mode d'antenne
    // (`docs/features/CAST_SETTINGS.md` § Qui règle le mode d'antenne) : nul
    // partout au départ — un mode déjà posé reste au staff `tournaments`.
    `ALTER TABLE bg_matches ADD COLUMN live_trigger_user_id BIGINT NULL AFTER live_trigger`,
    // Son index, à part : l'export (`match-roles-export.ts`) et la suppression
    // d'un compte le cherchent par ce compte.
    `ALTER TABLE bg_matches ADD INDEX idx_bg_matches_live_trigger_user (live_trigger_user_id)`,
    // ACCOUNT-DELETION (#571, décisions D18, D22, D23) — issue de la
    // contestation d'une image modérée et empreinte de l'avatar supprimé : nulles
    // partout au départ (issue inconnue, comportement d'avant).
    `ALTER TABLE bg_logo_quarantines ADD COLUMN contest_outcome ENUM('UPHELD', 'OVERTURNED') NULL AFTER closed_at`,
    `ALTER TABLE bg_logo_quarantines ADD COLUMN image_sha256 CHAR(64) NULL AFTER contest_outcome`,
    `ALTER TABLE bg_logo_quarantines ADD INDEX idx_bg_logo_quarantines_sha (image_sha256)`,
    // Revue sécurité #571 (D18) : seule une décision qui a bloqué justifie le
    // blocage, et seul un blocage tracé se lève. 0 partout au départ : rien
    // de déjà posé ne devient levable.
    `ALTER TABLE bg_logo_quarantines ADD COLUMN hash_blocked TINYINT(1) NOT NULL DEFAULT 0 AFTER image_sha256`,
    `ALTER TABLE bg_blocked_image_hashes ADD COLUMN liftable TINYINT(1) NOT NULL DEFAULT 0 AFTER sha256`,
    // Revue juridique #571 (D31) : les empreintes posées avant cette version
    // portent l'instant exact de leur pose (celui d'un effacement de compte,
    // rapprochable du journal des suppressions) — ramenées au jour. Idempotent.
    `UPDATE bg_blocked_image_hashes SET created_at = DATE(created_at) WHERE created_at <> DATE(created_at)`,
    // REFEREE-LOT-1 — un arbitre effacé avant EF-21 (#526) a laissé son « Prêt »
    // sur le match : la clé étrangère n'a nulé que `referee_user_id`. Idempotent.
    `UPDATE bg_matches SET referee_ready_at = NULL WHERE referee_user_id IS NULL AND referee_ready_at IS NOT NULL`,
    // REFEREE-LOT-1 — cartes d'un tour au-delà de la borne `ROUND_NUMBER_MAX`
    // (la constante même : une borne relevée ne purge pas des réglages devenus
    // valides), permises avant #514 : la copie « à tous les tours » les reprenait
    // et chaque lot était refusé (`INVALID_ROUND`), sans moyen de les retirer.
    `DELETE FROM bg_tournament_round_maps WHERE round_number > ${ROUND_NUMBER_MAX}`,
    // DB-SCHEMA-LOT — marques de rappel sur leur clé naturelle : plus de
    // compteur AUTO-INC, donc plus de verrou de table pris par l'`INSERT …
    // SELECT` des marques (ER_AUTOINC_READ_FAILED). Jouée une fois : ensuite
    // `id` n'existe plus et l'erreur est tolérée.
    `ALTER TABLE bg_match_reminders DROP COLUMN id, DROP INDEX uniq_bg_match_reminders,
       ADD PRIMARY KEY (match_id, offset_key)`,
    // VOICE-NOTIFS-LOT — le plafond des avis d'invitation compte par auteur
    // (`created_by`) : index nommé, qui prend le relais de l'index implicite
    // de la clé étrangère `fk_bg_team_inv_creator` (même colonne).
    `ALTER TABLE bg_team_invitations ADD INDEX idx_bg_team_inv_creator (created_by)`,
    // EF-60 — la lecture directe des pseudos d'arbitre d'un tournoi
    // (`loadLiveRefereeNames` : matchs à jouer arbitrés) ne parcourt plus tous
    // les matchs du tournoi : `tournament_id` puis les seuls matchs arbitrés.
    `ALTER TABLE bg_matches ADD INDEX idx_bg_matches_tournament_referee (tournament_id, referee_user_id, status)`,
    // DUEL-ARCADE — points par carte du format Duel / Arcade, au tournoi et
    // par tour (`docs/features/DUEL_ARCADE.md`).
    `ALTER TABLE bg_tournaments ADD COLUMN map_point_target TINYINT UNSIGNED NULL AFTER match_format_draws`,
    `ALTER TABLE bg_tournament_round_maps ADD COLUMN map_point_target TINYINT UNSIGNED NULL AFTER tiebreak_map`,
    // DUEL-MAP-POINTS — points par carte réglés carte par carte sur un tour
    // (JSON, `docs/features/DUEL_ARCADE.md`).
    `ALTER TABLE bg_tournament_round_maps ADD COLUMN map_point_targets VARCHAR(128) NULL AFTER map_point_target`,
    // NO-CHECKIN — check-in des matchs (message H-15 et rappel 10 h) : allumé
    // partout au départ (comportement d'avant), et l'instant de son dernier
    // arrêt, nul (`docs/features/MATCH_CHECK_IN_SETTING.md`).
    `ALTER TABLE bg_tournaments ADD COLUMN match_check_in TINYINT(1) NOT NULL DEFAULT 1 AFTER team_voice_channels`,
    `ALTER TABLE bg_tournaments ADD COLUMN match_check_in_paused_at DATETIME NULL AFTER match_check_in`,
    // EF-65 / D99 — les pseudos d'emprunt reçoivent un suffixe aléatoire
    // (`pickAnonymousPseudo`, « AlphaFX-7f3k2q ») : nus, ils venaient d'une
    // liste publique de mille et se devinaient. Les comptes déjà anonymisés ou
    // en attente de suppression (`is_deleted = 1`) sous un nom tiré de la liste
    // — nu, ou suivi des 3 à 5 chiffres de l'ancien tirage de secours
    // (« AlphaFX4821 », liste épuisée) — reçoivent le leur ici : six
    // caractères base 36 tirés d'une empreinte `SHA2` de `RANDOM_BYTES(16)`
    // (MySQL 8 et MariaDB ≥ 10.10) et de l'identifiant. L'identifiant garantit
    // un suffixe propre à chaque ligne même si le moteur ne tirait l'aléa
    // qu'une fois par instruction ; l'aléa, jamais écrit, le rend indevinable.
    // Forme **historique** à six caractères de `SUFFIXED_ANONYMOUS_PSEUDO`
    // (qui accepte aussi les dix d'aujourd'hui) : ce rattrapage ne vise que
    // les anciens pseudos, ne pas réutiliser ce motif pour les actuels. Idempotent : un pseudo
    // suffixé n'est plus un nom de la liste. Les noms de la liste ne portent
    // que `[A-Za-z0-9_]` (test de la liste), d'où leur écriture en clair.
    // L'ancien `compte_supprime_<id>` est laissé au rattrapage du démarrage
    // (`reconcileDeletedAccounts`), qui le ré-anonymise sous un pseudo
    // suffixé. `IGNORE` : une collision sur l'index unique (improbable) ne
    // laisse de côté que sa ligne, reprise au démarrage suivant avec un autre
    // tirage, au lieu d'annuler toute l'instruction — d'où, avant de retirer
    // ce pas, la vérification en production qu'il n'a laissé aucune ligne
    // (requête dans `docs/features/ACCOUNT_DELETION.md`) : rien d'autre ne
    // suffixe un compte déjà anonymisé.
    // Puis le nom des entrées solo de ces comptes suit le pseudo, comme le
    // ferait `syncSoloEntryIdentityOn` : le pseudo, sinon « <pseudo> #<id> » —
    // jamais « Joueur #<id> », déductible de l'identifiant ; une entrée
    // restée sous un autre nom n'est pas lue comme nom du jour
    // (`computeProfilelessDirectory`). `IGNORE` ici aussi : un doublon de nom
    // d'équipe ne retient que sa ligne. Le motif du suffixe est confronté sous
    // collation binaire (la colonne est sans casse). Sur une base neuve, rien
    // ne correspond. Se retire une fois joué en production.
    {
      steps: [
        `UPDATE IGNORE bg_users
            SET pseudo = CONCAT(pseudo, '-', LOWER(LPAD(RIGHT(CONV(LEFT(SHA2(CONCAT(HEX(RANDOM_BYTES(16)), '-', id), 256), 15), 16, 36), 6), 6, '0')))
          WHERE is_deleted = 1
            AND (
              pseudo IN (${ANONYMOUS_PSEUDO_LITERALS})
              OR (
                pseudo REGEXP '[0-9]{3}$'
                AND (
                  LEFT(pseudo, CHAR_LENGTH(pseudo) - 3) IN (${ANONYMOUS_PSEUDO_LITERALS})
                  OR LEFT(pseudo, CHAR_LENGTH(pseudo) - 4) IN (${ANONYMOUS_PSEUDO_LITERALS})
                  OR LEFT(pseudo, CHAR_LENGTH(pseudo) - 5) IN (${ANONYMOUS_PSEUDO_LITERALS})
                )
              )
            )`,
        ...[`u.pseudo`, `CONCAT(u.pseudo, ' #', u.id)`].map(
          (name) => `UPDATE IGNORE bg_teams s
           JOIN bg_users u ON u.id = s.solo_user_id
            SET s.name = ${name}
          WHERE u.is_deleted = 1
            AND u.pseudo COLLATE utf8mb4_bin REGEXP '-[0-9a-z]{6}$'
            AND s.name <> u.pseudo
            AND s.name <> CONCAT(u.pseudo, ' #', u.id)`,
        ),
      ],
    },
    // EF-72 / D17 — empreinte perceptuelle des avatars bloqués
    // (`docs/features/BLOCKED_IMAGE_PHASH.md`), à côté du SHA-256 : nulle
    // partout au départ, **aucun remplissage possible** — le fichier d'un
    // avatar déjà bloqué est parti, ces lignes restent bloquées par leurs
    // seuls octets.
    `ALTER TABLE bg_blocked_image_hashes ADD COLUMN phash BIGINT UNSIGNED NULL AFTER sha256`,
    `ALTER TABLE bg_logo_quarantines ADD COLUMN image_phash BIGINT UNSIGNED NULL AFTER image_sha256`,
    // « Vue joueur » du staff, par session (`docs/features/ADMIN_ROLE_IMPERSONATION.md`).
    `ALTER TABLE bg_user_sessions ADD COLUMN player_view_until DATETIME NULL`,
    // Désistements du planning (`docs/features/CAST_PLANNING.md` § Désistement).
    {
      when: columnTypeContains("bg_planning_events", "kind", "NOT LIKE '%''WITHDRAWN''%'"),
      steps: [
        `ALTER TABLE bg_planning_events MODIFY COLUMN kind
           ENUM('ASSIGNED', 'CONFIRMED', 'REMOVED', 'WITHDRAWN') NOT NULL`,
      ],
    },
    `ALTER TABLE bg_planning_events ADD COLUMN reason VARCHAR(300) NULL AFTER actor_user_id`,
    `ALTER TABLE bg_planning_events ADD COLUMN late TINYINT(1) NOT NULL DEFAULT 0 AFTER reason`,
    // Date butoir de planification d'un match (`docs/features/SCHEDULE_DEADLINE.md`).
    `ALTER TABLE bg_matches ADD COLUMN schedule_deadline_at DATETIME NULL AFTER start_at`,
    `ALTER TABLE bg_matches ADD INDEX idx_bg_matches_schedule_deadline (schedule_deadline_at)`,
    // Rôles incarnés par une session d'administrateur (`docs/features/ADMIN_ROLE_IMPERSONATION.md`).
    `ALTER TABLE bg_user_sessions ADD COLUMN impersonated_roles_json VARCHAR(255) NULL AFTER player_view_until`,
    // Balayage des incarnations au démarrage (`liftStrayImpersonations`) : lit les seules sessions en incarnation.
    `ALTER TABLE bg_user_sessions ADD INDEX idx_bg_sessions_player_view (player_view_until)`,
    // Casters et prods invités, hors du planning (`docs/features/CAST_PLANNING.md` § Invités).
    `ALTER TABLE bg_users ADD COLUMN is_guest_staff TINYINT(1) NOT NULL DEFAULT 0 AFTER platform_roles_json`,
    // Sortie d'un invité marquée sur son désistement : ne dépend pas de l'auteur, que sa suppression efface.
    `ALTER TABLE bg_planning_events ADD COLUMN staff_release TINYINT(1) NOT NULL DEFAULT 0 AFTER late`,
    // Prod d'un match (`docs/features/MATCH_PROD.md`) : colonne, index et clé
    // étrangère en une instruction, comme l'arbitre désigné.
    `ALTER TABLE bg_matches ADD COLUMN prod_user_id BIGINT NULL AFTER referee_user_id,
       ADD INDEX idx_bg_matches_prod (prod_user_id),
       ADD CONSTRAINT fk_bg_matches_prod FOREIGN KEY (prod_user_id)
         REFERENCES bg_users(id) ON DELETE SET NULL`,
    // Inscription de cast posée par le planning (`lib/server/planning/cast-placement.ts`) :
    // l'attribution quittée la retire, une inscription du caster lui-même reste.
    `ALTER TABLE bg_match_casters ADD COLUMN planned TINYINT(1) NOT NULL DEFAULT 0 AFTER cast_battletag`,
    // Prod placée par le planning : l'attribution quittée la retire, une prod prise ou posée autrement reste.
    `ALTER TABLE bg_matches ADD COLUMN prod_planned TINYINT(1) NOT NULL DEFAULT 0 AFTER prod_user_id`,
    // Tirage au sort de l'ordre de départ, à la clôture des inscriptions
    // (`docs/features/RANDOM_SEEDING.md`) : éteint partout au départ.
    `ALTER TABLE bg_tournaments ADD COLUMN random_seeding TINYINT(1) NOT NULL DEFAULT 0 AFTER manual_seeding`,
    `ALTER TABLE bg_tournaments ADD COLUMN random_seeding_drawn_at DATETIME NULL AFTER random_seeding`,
    // Plafond du site des codes de connexion (`siteLoginCodesPaused`), lu à
    // chaque demande anonyme : un index couvrant plutôt qu'un balayage.
    `ALTER TABLE bg_discord_login_challenges
       ADD INDEX idx_bg_challenges_purpose_created (purpose, created_at, discord_id)`,
    // Audit PQ m17 — le sel du jour de la mesure d'audience ne vit plus qu'en
    // mémoire (`dailySalt`) : gardé en base, il partait dans chaque sauvegarde
    // à côté des empreintes qu'il permet de recalculer. La table, retirée du
    // `CREATE TABLE`, est effacée des bases qui tournent ; no-op ailleurs.
    `DROP TABLE IF EXISTS bg_audience_salts`,
    // Mode « Survie par coupes » supprimé : sa valeur de `format`, ses
    // colonnes et son classement partent — **seulement** si aucun tournoi ni
    // aucune phase ne le porte encore (`survivalLeftoverUnused`), sans quoi
    // l'`ENUM` resserré viderait leur format. Un `ALTER` par table, d'un bloc :
    // tout part, ou rien, et le passage se rejoue. `GROUPS` y figure déjà : une
    // base qui a connu les poules avant ce retrait peut en porter des lignes.
    ...["bg_tournaments", "bg_tournament_phases"].map((table) => ({
      when: survivalLeftoverUnused(columnTypeContains(table, "format", "LIKE '%''SURVIVAL''%'")),
      steps: [
        `ALTER TABLE ${table}
           MODIFY COLUMN format ${table === "bg_tournaments" ? "ENUM('SINGLE', 'DOUBLE', 'SWISS', 'MULTI', 'BG_SURVIE')" : "ENUM('SINGLE', 'DOUBLE', 'SWISS', 'GROUPS')"} NOT NULL,
           DROP COLUMN survival_rounds_before_first_cut,
           DROP COLUMN survival_rounds_per_cut,
           DROP COLUMN survival_current_round,
           DROP COLUMN survival_barrage_rounds`,
      ],
    })),
    {
      when: survivalLeftoverUnused(
        `SELECT 1 FROM information_schema.TABLES
          WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'bg_survival_standings'`,
      ),
      steps: [`DROP TABLE IF EXISTS bg_survival_standings`],
    },
    // Poules d'un multi-phases (`docs/features/GROUP_STAGE.md`) : format de
    // phase, ses deux réglages, le tableau des barrages, le tirage et les
    // abandons. Formats de match propres à une phase et à sa finale : nuls
    // partout au départ, le format du tournoi continue de valoir.
    //
    // `SURVIVAL` n'est gardé que s'il est encore là, c'est-à-dire si une ligne le
    // porte (le passage ci-dessus l'a laissé) : jamais rétabli sur une base qui
    // l'a déjà perdu.
    ...[
      { survival: "NOT LIKE", kept: "" },
      { survival: "LIKE", kept: "'SURVIVAL', " },
    ].map(({ survival, kept }) => ({
      when: `${columnTypeContains("bg_tournament_phases", "format", "NOT LIKE '%''GROUPS''%'")}
      AND COLUMN_TYPE ${survival} '%''SURVIVAL''%'`,
      steps: [
        `ALTER TABLE bg_tournament_phases MODIFY COLUMN format
           ENUM('SINGLE', 'DOUBLE', 'SWISS', ${kept}'GROUPS') NOT NULL`,
      ],
    })),
    {
      when: columnTypeContains("bg_matches", "bracket", "NOT LIKE '%''GROUP_TIEBREAK''%'"),
      steps: [
        `ALTER TABLE bg_matches MODIFY COLUMN bracket
           ENUM('UPPER', 'LOWER', 'GRAND', 'THIRD_PLACE', 'GROUP_TIEBREAK') NOT NULL`,
      ],
    },
    `ALTER TABLE bg_tournament_phases ADD COLUMN group_count INT NULL AFTER swiss_current_round`,
    `ALTER TABLE bg_tournament_phases ADD COLUMN group_qualifiers INT NULL AFTER group_count`,
    `ALTER TABLE bg_tournament_phases ADD COLUMN match_format_type ENUM('BO', 'FT') NULL AFTER group_qualifiers`,
    `ALTER TABLE bg_tournament_phases ADD COLUMN match_format_value INT NULL AFTER match_format_type`,
    `ALTER TABLE bg_tournament_phases ADD COLUMN match_format_max_maps INT NULL AFTER match_format_value`,
    `ALTER TABLE bg_tournament_phases ADD COLUMN match_format_draws TINYINT(1) NOT NULL DEFAULT 0 AFTER match_format_max_maps`,
    `ALTER TABLE bg_tournament_phases ADD COLUMN final_format_type ENUM('BO', 'FT') NULL AFTER match_format_draws`,
    `ALTER TABLE bg_tournament_phases ADD COLUMN final_format_value INT NULL AFTER final_format_type`,
    `ALTER TABLE bg_tournament_phase_teams ADD COLUMN group_index INT NULL AFTER qualified`,
    `ALTER TABLE bg_tournament_phase_teams ADD COLUMN status ENUM('ACTIVE', 'FORFEIT') NOT NULL DEFAULT 'ACTIVE' AFTER group_index`,
    `ALTER TABLE bg_tournament_phase_teams ADD COLUMN forfeit_match_ids TEXT NULL AFTER status`,
  ];

  for (const change of RECENT_SCHEMA_CHANGES) await applySchemaChange(db, change);
}

/**
 * Les mille noms de la liste des pseudos d'emprunt, en littéraux SQL (D99).
 * Écrits en clair : ils ne portent que `[A-Za-z0-9_]` (test de la liste).
 */
const ANONYMOUS_PSEUDO_LITERALS = ANONYMOUS_PSEUDOS.map((pseudo) => "'" + pseudo + "'").join(", ");

/** Tentatives d'une instruction en échec passager (verrou, interblocage). */
const TRANSIENT_ATTEMPTS = 3;

/**
 * Un délai de verrou dépassé a déjà attendu 50 s — `innodb_lock_wait_timeout`
 * pour une ligne, `lock_wait_timeout` borné à la connexion pour le verrou de
 * métadonnées d'un `ALTER` (`METADATA_LOCK_WAIT_SECONDS`, `database.ts`) :
 * le rejouer trois fois gèlerait le démarrage (`getDatabase()` attend la passe)
 * jusqu'à 150 s par instruction. Une seule reprise ; l'interblocage et le
 * refus d'instantané, rendus aussitôt, gardent {@link TRANSIENT_ATTEMPTS}.
 */
const LOCK_WAIT_ATTEMPTS = 2;

const isLockWaitTimeout = (error: unknown) =>
  typeof error === "object" &&
  error !== null &&
  ((error as { code?: unknown }).code === "ER_LOCK_WAIT_TIMEOUT" || (error as { errno?: unknown }).errno === 1205);

const transientAttempts = (error: unknown) => (isLockWaitTimeout(error) ? LOCK_WAIT_ATTEMPTS : TRANSIENT_ATTEMPTS);

/** Attente entre deux tentatives d'une instruction en échec passager. */
const TRANSIENT_PAUSE_MS = 250;

const oneLine = (sql: string) => sql.replace(/\s+/g, " ").trim();

/**
 * Joue une instruction : rejouée sur un échec **passager** (attente de verrou
 * dépassée au déploiement, interblocage), qui sinon laissait le code écrire
 * dans une colonne absente jusqu'au redémarrage suivant ; tout autre échec est
 * journalisé (`reportSchemaFailure`), jamais relancé.
 *
 * @returns `true` si le schéma est là où l'instruction le voulait (jouée, ou
 *          no-op) — un groupe peut poursuivre.
 */
async function runSchemaStatement(db: Pool, statement: string): Promise<boolean> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      await db.execute(statement);
      return true;
    } catch (error) {
      if (isContentionError(error) && attempt < transientAttempts(error)) {
        await new Promise((resolve) => setTimeout(resolve, TRANSIENT_PAUSE_MS));
        continue;
      }
      reportSchemaFailure(error, oneLine(statement));
      return isSchemaNoOpError(error, statement);
    }
  }
}

/** Joue un changement : instruction seule, ou groupe (voir {@link SchemaChange}). */
export async function applySchemaChange(db: Pool, change: SchemaChange): Promise<void> {
  if (typeof change === "string") {
    await runSchemaStatement(db, change);
    return;
  }
  if (change.when !== undefined) {
    try {
      const [rows] = await db.execute<RowDataPacket[]>(change.when);
      if (rows.length === 0) return;
    } catch (error) {
      reportSchemaFailure(error, oneLine(change.when));
      return;
    }
  }
  for (const step of change.steps) {
    if (!(await runSchemaStatement(db, step))) return;
  }
}

/** Lecture `when` : la colonne `table.column` porte encore `fragment` dans son type. */
const columnTypeContains = (table: string, column: string, fragment: string) =>
  `SELECT 1 FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = '${table}' AND COLUMN_NAME = '${column}'
      AND COLUMN_TYPE ${fragment}`;

/**
 * Lecture `when` : `leftover` rend une ligne **et** plus aucun tournoi ni
 * aucune phase n'est au format « Survie par coupes ».
 */
const survivalLeftoverUnused = (leftover: string) =>
  `${leftover}
      AND NOT EXISTS (SELECT 1 FROM bg_tournaments WHERE format = 'SURVIVAL')
      AND NOT EXISTS (SELECT 1 FROM bg_tournament_phases WHERE format = 'SURVIVAL')`;

/** Lecture `when` : la table `table` existe et n'a pas (encore) la clé étrangère `constraint`. */
const foreignKeyMissing = (table: string, constraint: string) =>
  `SELECT 1 FROM information_schema.TABLES t
    WHERE t.TABLE_SCHEMA = DATABASE() AND t.TABLE_NAME = '${table}'
      AND NOT EXISTS (SELECT 1 FROM information_schema.REFERENTIAL_CONSTRAINTS r
        WHERE r.CONSTRAINT_SCHEMA = DATABASE() AND r.TABLE_NAME = '${table}'
          AND r.CONSTRAINT_NAME = '${constraint}')`;
