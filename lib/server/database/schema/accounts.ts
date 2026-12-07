import type { Pool } from "mysql2/promise";
import { createTable } from "../declared-tables";

/** Comptes : `bg_users` et les tables qui en dépendent directement. */
export async function createAccountTables(db: Pool): Promise<void> {
  // Les trois portes d'entrée du site (`google_sub`, `discord_id`,
  // `blizzard_sub`) sont des colonnes **uniques** de cette table plutôt qu'une
  // table d'identités : un compte n'a qu'une identité par fournisseur, et c'est
  // l'unicité qui tranche la course entre deux comptes qui rattacheraient la
  // même identité au même instant (le `SELECT` préalable ne donne que le refus
  // lisible). Aucune adresse e-mail : le site n'en demande plus à personne.
  //
  // `discord_verified_at` ne dit pas « ce compte a un Discord » — `discord_id`
  // le dit — mais « le tag de `discord_pseudo` a été prouvé par son titulaire »,
  // ce qui se perd à chaque modification du tag.
  //
  // `discord_link_method` dit une **troisième** chose, et la seule des trois qui
  // parle du fournisseur plutôt que du compte : sur quoi le rattachement repose
  // — un aller-retour OAuth, qui laisse une autorisation d'application chez
  // Discord, ou le code reçu en message privé, qui n'en laisse aucune. `NULL`
  // sur les rattachements antérieurs à la colonne : ils ne se classent pas après
  // coup (`lib/shared/account-connections.ts`).
  //
  // `discord_pseudo_from_discord` dit d'où vient `discord_pseudo` : `1` quand
  // Discord l'a nommé (connexion, rattachement, code reçu), `0` pour une saisie.
  // C'est la condition de la certification **en un clic** d'un compte rattaché
  // (`certifyLinkedDiscordTag`) : on n'y certifie jamais ce qu'un joueur a tapé.
  //
  // `overwatch_battletag_typed` dit d'où vient `overwatch_battletag` : `1` pour
  // une saisie gardée sous un Battle.net qui n'en donne aucun, jamais tenue
  // pour vérifiée (`lib/server/battletag-origin.ts`).
  //
  // `visible_pseudo` survit sans lecteur : le pseudo n'est plus masquable (c'est
  // l'identité de base du joueur : brackets, rosters, feuilles de match), la
  // colonne est conservée pour ne pas casser les installs.
  await createTable(db, `
      CREATE TABLE IF NOT EXISTS bg_users (
      id BIGINT AUTO_INCREMENT PRIMARY KEY,
      pseudo VARCHAR(40) NOT NULL UNIQUE,
      avatar_url TEXT NULL,
      discord_id VARCHAR(40) NULL UNIQUE,
      discord_pseudo VARCHAR(64) NULL,
      discord_verified_at DATETIME NULL,
      discord_link_method ENUM('DM_CODE', 'OAUTH') NULL,
      discord_pseudo_from_discord TINYINT(1) NOT NULL DEFAULT 0,
      google_sub VARCHAR(191) NULL UNIQUE,
      blizzard_sub VARCHAR(191) NULL UNIQUE,
      is_adult TINYINT(1) NULL DEFAULT NULL,
      overwatch_battletag VARCHAR(64) NULL,
      overwatch_battletag_typed TINYINT(1) NOT NULL DEFAULT 0,
      marvel_rivals_tag VARCHAR(64) NULL,
      visible_avatar TINYINT(1) NOT NULL DEFAULT 1,
      visible_pseudo TINYINT(1) NOT NULL DEFAULT 1,
      visible_overwatch TINYINT(1) NOT NULL DEFAULT 0,
      visible_marvel TINYINT(1) NOT NULL DEFAULT 0,
      visible_major TINYINT(1) NOT NULL DEFAULT 0,
      visible_discord TINYINT(1) NOT NULL DEFAULT 0,
      open_to_recruitment TINYINT(1) NOT NULL DEFAULT 0,
      platform_roles_json JSON NULL,
      -- Caster ou prod invité (PLANNING-GUESTS, CAST_PLANNING.md § Invités) :
      -- garde ses droits de diffusion, hors du planning. Posé par le staff (roles).
      is_guest_staff TINYINT(1) NOT NULL DEFAULT 0,
      terms_version INT NULL,
      terms_accepted_at DATETIME NULL,
      locale ENUM('fr', 'en') NOT NULL DEFAULT 'fr',
      match_dm_enabled TINYINT(1) NOT NULL DEFAULT 1,
      recruitment_modal_off TINYINT(1) NOT NULL DEFAULT 0,
      discord_certify_prompt_dismissed_at DATETIME NULL,
      certification_prompt_dismissed_at DATETIME NULL,
      referee_objection_at DATETIME NULL,
      is_admin TINYINT(1) NOT NULL DEFAULT 0,
      is_deleted TINYINT(1) NOT NULL DEFAULT 0,
      -- Suppression demandée, réversible 30 jours (ACCOUNT_DELETION.md) :
      -- posée avec is_deleted = 1, remise à NULL à la réactivation comme à
      -- l'effacement ou l'anonymisation définitifs.
      deletion_requested_at DATETIME NULL,
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      INDEX idx_bg_users_deletion_requested (deletion_requested_at),
      INDEX idx_bg_users_is_deleted (is_deleted)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
  `);

  await createTable(db, `
      CREATE TABLE IF NOT EXISTS bg_user_sessions (
      id BIGINT AUTO_INCREMENT PRIMARY KEY,
      token_hash CHAR(64) NOT NULL UNIQUE,
      user_id BIGINT NOT NULL,
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      expires_at DATETIME NOT NULL,
      certify_prompt_due TINYINT(1) NOT NULL DEFAULT 0,
      -- Incarnation d'un rôle (ADMIN_ROLE_IMPERSONATION.md) : tant que
      -- l'échéance n'est pas passée, la session ne porte que les rôles incarnés
      -- (JSON, aucun : vue joueur).
      player_view_until DATETIME NULL,
      impersonated_roles_json VARCHAR(255) NULL,
      INDEX idx_bg_sessions_user_id (user_id),
      INDEX idx_bg_sessions_expires_at (expires_at),
      INDEX idx_bg_sessions_player_view (player_view_until),
      CONSTRAINT fk_bg_sessions_user FOREIGN KEY (user_id)
        REFERENCES bg_users(id) ON DELETE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
  `);

  // `handle` retient le **tag** saisi à la demande du code : la certification
  // enregistre celui qui a servi à la résolution, et non celui que le client
  // renvoie à la confirmation — c'est la ligne du défi qui porte la preuve.
  // `NULL` sur une demande faite par identifiant numérique.
  await createTable(db, `
      CREATE TABLE IF NOT EXISTS bg_discord_login_challenges (
      id BIGINT AUTO_INCREMENT PRIMARY KEY,
      discord_id VARCHAR(40) NOT NULL,
      lookup_hash CHAR(64) NULL,
      handle VARCHAR(64) NULL,
      purpose ENUM('LOGIN', 'HANDLE') NOT NULL,
      code_hash CHAR(64) NOT NULL,
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      expires_at DATETIME NOT NULL,
      consumed_at DATETIME NULL,
      attempts INT NOT NULL DEFAULT 0,
      INDEX idx_bg_challenges_discord_id (discord_id),
      INDEX idx_bg_challenges_expires_at (expires_at),
      INDEX idx_bg_challenges_purpose_created (purpose, created_at, discord_id),
      UNIQUE INDEX uniq_bg_challenges_lookup (lookup_hash)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
  `);

  // Billets de réactivation (`ACCOUNT_DELETION.md`, « Les 30 jours ») : une
  // connexion sur un compte dont la suppression est demandée n'ouvre pas de
  // session, elle pose ce billet (cookie `httpOnly`, jeton haché ici) que seul
  // le bouton « Réactiver mon compte » consomme. Courte durée, purgé à chaque
  // émission.
  await createTable(db, `
      CREATE TABLE IF NOT EXISTS bg_account_reactivation_tickets (
      token_hash CHAR(64) PRIMARY KEY,
      user_id BIGINT NOT NULL,
      login_event VARCHAR(40) NOT NULL,
      expires_at DATETIME NOT NULL,
      INDEX idx_bg_reactivation_user (user_id),
      INDEX idx_bg_reactivation_expires (expires_at),
      CONSTRAINT fk_bg_reactivation_user FOREIGN KEY (user_id)
        REFERENCES bg_users(id) ON DELETE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
  `);

  // Ce que la demande de suppression masque dès le premier jour (pseudo et
  // avatar remplacés sur `bg_users`, décision du 2026-11-04) et que la
  // réactivation rend : une ligne par compte en attente, effacée à la
  // réactivation, et à la suppression définitive (cascade, ou anonymisation).
  // `pseudo` unique : le nom reste réservé à son titulaire pendant les trente
  // jours (`pseudoReservedSql`).
  await createTable(db, `
      CREATE TABLE IF NOT EXISTS bg_account_deletion_holds (
      user_id BIGINT PRIMARY KEY,
      pseudo VARCHAR(40) NOT NULL,
      avatar_url TEXT NULL,
      UNIQUE KEY uq_bg_deletion_holds_pseudo (pseudo),
      CONSTRAINT fk_bg_deletion_holds_user FOREIGN KEY (user_id)
        REFERENCES bg_users(id) ON DELETE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
  `);
}
