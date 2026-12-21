import type { Pool } from "mysql2/promise";
import { createTable } from "../declared-tables";

/** Tournois : réglages, inscriptions et matchs. */
export async function createTournamentTables(db: Pool): Promise<void> {
  // Les réglages sont groupés par famille et non par date d'ajout : général,
  // inscriptions, format de match, puis un bloc par moteur (suisse, survie,
  // endurance). Un tournoi ne renseigne jamais que le bloc de son format.
  //
  // `organizer_user_id` est en `ON DELETE RESTRICT` : un tournoi sans
  // organisateur n'aurait plus de titulaire, et c'est cette contrainte qui
  // interdit d'effacer un compte organisateur (cf. `accountDeletionMode`).
  //
  // Les deux colonnes `match_format_*` vont **par paire** : tant que l'une est
  // `NULL`, la saisie des scores reste libre. `match_format_max_maps` borne les
  // maps *décisives* et n'a de sens qu'avec `match_format_draws`.
  await createTable(db, `
      CREATE TABLE IF NOT EXISTS bg_tournaments (
      id BIGINT AUTO_INCREMENT PRIMARY KEY,
      organizer_user_id BIGINT NOT NULL,
      name VARCHAR(120) NOT NULL,
      description TEXT NULL,
      game ENUM('OW', 'MR') NOT NULL DEFAULT 'OW',
      format ENUM('SINGLE', 'DOUBLE', 'SWISS', 'SURVIVAL', 'MULTI', 'BG_SURVIE') NOT NULL,
      participant_type ENUM('TEAM', 'SOLO') NOT NULL DEFAULT 'TEAM',
      max_teams INT NOT NULL,
      bracket_size INT NULL,
      state ENUM('UPCOMING', 'REGISTRATION', 'RUNNING', 'FINISHED') NOT NULL DEFAULT 'UPCOMING',
      has_third_place_match TINYINT(1) NOT NULL DEFAULT 0,
      manual_seeding TINYINT(1) NOT NULL DEFAULT 0,
      -- Tirage au sort de l'ordre de départ à la clôture des inscriptions ;
      -- \`random_seeding_drawn_at\` = instant du tirage, valable s'il suit la
      -- clôture (\`docs/features/RANDOM_SEEDING.md\`).
      random_seeding TINYINT(1) NOT NULL DEFAULT 0,
      random_seeding_drawn_at DATETIME NULL,
      registration_discord_requirement
        ENUM('NONE', 'ANY_PLAYER', 'ALL_PLAYERS') NOT NULL DEFAULT 'ANY_PLAYER',
      -- Le défaut \`NONE\` de la condition Blizzard n'est pas une prudence de
      -- migration : c'est le défaut du réglage lui-même, la moitié du site
      -- jouant à Marvel Rivals, où un compte Battle.net ne veut rien dire.
      registration_blizzard_requirement
        ENUM('NONE', 'ANY_PLAYER', 'ALL_PLAYERS') NOT NULL DEFAULT 'NONE',
      registration_min_players INT NOT NULL DEFAULT 5,
      -- Matchs planifiés par l'arbitrage (\`lib/shared/match-planning.ts\`).
      referee_scheduling TINYINT(1) NOT NULL DEFAULT 0,
      -- Phase de lancement des matchs (« Prêt », modale) : option éteinte par
      -- défaut (\`docs/features/MATCH_LAUNCH.md\`).
      match_launch_phase TINYINT(1) NOT NULL DEFAULT 0,
      -- Salons vocaux d'équipe créés par le bot avant chaque match, et lancement
      -- tenu à leur remplissage : option éteinte par défaut (\`docs/features/MATCH_VOICE.md\`).
      team_voice_channels TINYINT(1) NOT NULL DEFAULT 0,
      -- Check-in des matchs (message H-15, rappel 10 h) : allumé par défaut ;
      -- \`match_check_in_paused_at\` = dernier arrêt : ce qui devient dû
      -- pendant l'arrêt ne part pas, la remise en marche le réserve sans
      -- message (\`docs/features/MATCH_CHECK_IN_SETTING.md\`).
      match_check_in TINYINT(1) NOT NULL DEFAULT 1,
      match_check_in_paused_at DATETIME NULL,
      match_format_type ENUM('BO', 'FT') NULL,
      match_format_value INT NULL,
      match_format_max_maps INT NULL,
      match_format_draws TINYINT(1) NOT NULL DEFAULT 0,
      -- Format Duel / Arcade (\`docs/features/DUEL_ARCADE.md\`) : chaque carte se
      -- gagne au premier à N points ; \`NULL\` = format éteint.
      map_point_target TINYINT UNSIGNED NULL,
      swiss_total_rounds INT NULL,
      swiss_current_round INT NOT NULL DEFAULT 0,
      swiss_points_win INT NOT NULL DEFAULT 3,
      swiss_points_draw INT NOT NULL DEFAULT 1,
      swiss_points_loss INT NOT NULL DEFAULT 0,
      swiss_points_bye INT NOT NULL DEFAULT 3,
      swiss_tiebreakers_json JSON NULL,
      survival_rounds_before_first_cut INT NULL,
      survival_rounds_per_cut INT NULL,
      survival_current_round INT NOT NULL DEFAULT 0,
      survival_barrage_rounds INT NOT NULL DEFAULT 0,
      endurance_start_points INT NULL,
      endurance_win_delta INT NULL,
      endurance_loss_delta INT NULL,
      endurance_playoff_size INT NULL,
      endurance_max_rounds INT NULL,
      -- Sortie « hors course » anticipée sous plafond de manches : option
      -- décochée par défaut (\`docs/features/BG_SURVIE_MODE.md\`).
      endurance_early_exit TINYINT(1) NOT NULL DEFAULT 0,
      endurance_current_round INT NOT NULL DEFAULT 0,
      endurance_playoffs_started TINYINT(1) NOT NULL DEFAULT 0,
      endurance_playoff_format_type ENUM('BO', 'FT') NULL,
      endurance_playoff_format_value INT NULL,
      current_phase_id BIGINT NULL,
      -- Règles de ban et de choix du tournoi (\`docs/features/ROUND_MAPS.md\`) :
      -- qui bannit sur la carte 1, puis sur les suivantes, et qui choisit une
      -- carte de pool dès la carte 2. Défauts = le règlement de l'association.
      first_ban_rule ENUM('NON_HOST', 'HOST') NOT NULL DEFAULT 'NON_HOST',
      next_ban_rule ENUM('LOSER', 'WINNER') NOT NULL DEFAULT 'LOSER',
      next_pick_rule ENUM('LOSER', 'FREE') NOT NULL DEFAULT 'LOSER',
      live_url VARCHAR(255) NULL,
      -- Illustration ou logo, facultatif (\`lib/shared/tournament-image.ts\`) :
      -- fichier stocké sans recadrage, cadrage décidé au rendu.
      image_url VARCHAR(255) NULL,
      image_fit ENUM('COVER', 'CONTAIN') NOT NULL DEFAULT 'COVER',
      image_focus_x TINYINT UNSIGNED NOT NULL DEFAULT 50,
      image_focus_y TINYINT UNSIGNED NOT NULL DEFAULT 50,
      start_visibility_at DATETIME NOT NULL,
      registration_open_at DATETIME NOT NULL,
      registration_close_at DATETIME NOT NULL,
      start_at DATETIME NOT NULL,
      finished_at DATETIME NULL,
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      INDEX idx_bg_tournaments_state (state),
      INDEX idx_bg_tournaments_start_at (start_at),
      INDEX idx_bg_tournaments_start_visibility (start_visibility_at),
      CONSTRAINT fk_bg_tournaments_organizer FOREIGN KEY (organizer_user_id)
        REFERENCES bg_users(id) ON DELETE RESTRICT
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
  `);

  await createTable(db, `
      CREATE TABLE IF NOT EXISTS bg_tournament_registrations (
      id BIGINT AUTO_INCREMENT PRIMARY KEY,
      tournament_id BIGINT NOT NULL,
      team_id BIGINT NOT NULL,
      seed INT NULL,
      final_rank INT NULL,
      registered_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      UNIQUE KEY uniq_bg_registration (tournament_id, team_id),
      INDEX idx_bg_registration_tournament (tournament_id),
      INDEX idx_bg_registration_team (team_id),
      CONSTRAINT fk_bg_registration_tournament FOREIGN KEY (tournament_id)
        REFERENCES bg_tournaments(id) ON DELETE CASCADE,
      CONSTRAINT fk_bg_registration_team FOREIGN KEY (team_id)
        REFERENCES bg_teams(id) ON DELETE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
  `);

  // `phase_id = 0` désigne un tournoi **sans phases**, ce qui laisse tous les
  // formats non multi-phases inchangés.
  //
  // `live_trigger IS NULL` est le marqueur « ce match n'est pas casté » ; un
  // match ne recopie jamais la chaîne de son tournoi (un streamer indépendant
  // peut le caster). L'index `idx_bg_matches_live` porte le balayage du bouton
  // « Regarder le live » de l'accueil, qui lirait sinon toute la table à chaque
  // chargement.
  await createTable(db, `
      CREATE TABLE IF NOT EXISTS bg_matches (
      id BIGINT AUTO_INCREMENT PRIMARY KEY,
      tournament_id BIGINT NOT NULL,
      phase_id BIGINT NOT NULL DEFAULT 0,
      bracket ENUM('UPPER', 'LOWER', 'GRAND', 'THIRD_PLACE', 'GROUP_TIEBREAK') NOT NULL,
      round_number INT NOT NULL,
      match_number INT NOT NULL,
      swiss_round INT NULL,
      is_bye BOOLEAN NOT NULL DEFAULT FALSE,
      team1_id BIGINT NULL,
      team2_id BIGINT NULL,
      team1_placeholder VARCHAR(255) NULL,
      team2_placeholder VARCHAR(255) NULL,
      team1_score INT NULL,
      team2_score INT NULL,
      status ENUM('PENDING', 'READY', 'AWAITING_CONFIRMATION', 'COMPLETED') NOT NULL DEFAULT 'PENDING',
      winner_team_id BIGINT NULL,
      loser_team_id BIGINT NULL,
      forfeit_team_id BIGINT NULL,
      double_forfeit BOOLEAN NOT NULL DEFAULT FALSE,
      next_winner_match_id BIGINT NULL,
      next_winner_slot TINYINT NULL,
      next_loser_match_id BIGINT NULL,
      next_loser_slot TINYINT NULL,
      team1_report_score INT NULL,
      team1_report_opponent_score INT NULL,
      team1_reported_at DATETIME NULL,
      team2_report_score INT NULL,
      team2_report_opponent_score INT NULL,
      team2_reported_at DATETIME NULL,
      score_deadline_at DATETIME NULL,
      score_validation_paused_at DATETIME NULL,
      start_at DATETIME NULL,
      -- Date butoir de planification (docs/features/SCHEDULE_DEADLINE.md) :
      -- sans horaire à cette date, le match est clos en double forfait.
      schedule_deadline_at DATETIME NULL,
      live_trigger ENUM('AUTO', 'START_TIME', 'MANUAL') NULL,
      -- Caster qui a posé le mode d'antenne (docs/features/CAST_SETTINGS.md) :
      -- lui seul, l'arbitre désigné ou un admin le changent ensuite.
      live_trigger_user_id BIGINT NULL,
      live_url VARCHAR(255) NULL,
      live_started_at DATETIME NULL,
      host_team_id BIGINT NULL,
      -- Arbitre désigné du match (docs/features/MATCH_REFEREE.md), son
      -- « Prêt », l'autogestion (exclusive de l'arbitre) et la première carte.
      referee_user_id BIGINT NULL,
      -- Prod du match (docs/features/MATCH_PROD.md) : une seule par match.
      prod_user_id BIGINT NULL,
      -- Prod placée par le planning (lib/server/planning/cast-placement.ts) : l'attribution quittée la retire.
      prod_planned TINYINT(1) NOT NULL DEFAULT 0,
      referee_ready_at DATETIME NULL,
      self_managed TINYINT(1) NOT NULL DEFAULT 0,
      first_map VARCHAR(64) NULL,
      -- Cartes choisies dans un pool, au-delà de la première (JSON {"2":"Ilios"}) —
      -- la carte 1 reste \`first_map\` (\`docs/features/ROUND_MAPS.md\`).
      map_picks TEXT NULL,
      caster_user_id BIGINT NULL,
      lobby_opened_at DATETIME NULL,
      launch_pairing VARCHAR(48) NULL,
      launched_at DATETIME NULL,
      team1_ready_at DATETIME NULL,
      team2_ready_at DATETIME NULL,
      caster_ready_at DATETIME NULL,
      replay_url VARCHAR(255) NULL,
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      INDEX idx_bg_matches_status_updated (status, updated_at),
      INDEX idx_bg_matches_round (round_number),
      INDEX idx_bg_matches_phase_round (tournament_id, phase_id, round_number),
      INDEX idx_bg_matches_live (live_trigger, status),
      INDEX idx_bg_matches_caster (caster_user_id),
      INDEX idx_bg_matches_referee (referee_user_id),
      INDEX idx_bg_matches_prod (prod_user_id),
      INDEX idx_bg_matches_tournament_referee (tournament_id, referee_user_id, status),
      INDEX idx_bg_matches_live_trigger_user (live_trigger_user_id),
      INDEX idx_bg_matches_start_at (start_at),
      INDEX idx_bg_matches_schedule_deadline (schedule_deadline_at),
      CONSTRAINT fk_bg_matches_tournament FOREIGN KEY (tournament_id)
        REFERENCES bg_tournaments(id) ON DELETE CASCADE,
      CONSTRAINT fk_bg_matches_team1 FOREIGN KEY (team1_id)
        REFERENCES bg_teams(id) ON DELETE SET NULL,
      CONSTRAINT fk_bg_matches_team2 FOREIGN KEY (team2_id)
        REFERENCES bg_teams(id) ON DELETE SET NULL,
      CONSTRAINT fk_bg_matches_winner FOREIGN KEY (winner_team_id)
        REFERENCES bg_teams(id) ON DELETE SET NULL,
      CONSTRAINT fk_bg_matches_loser FOREIGN KEY (loser_team_id)
        REFERENCES bg_teams(id) ON DELETE SET NULL,
      CONSTRAINT fk_bg_matches_next_winner FOREIGN KEY (next_winner_match_id)
        REFERENCES bg_matches(id) ON DELETE SET NULL,
      CONSTRAINT fk_bg_matches_next_loser FOREIGN KEY (next_loser_match_id)
        REFERENCES bg_matches(id) ON DELETE SET NULL,
      CONSTRAINT fk_bg_matches_host_team FOREIGN KEY (host_team_id)
        REFERENCES bg_teams(id) ON DELETE SET NULL,
      CONSTRAINT fk_bg_matches_caster FOREIGN KEY (caster_user_id)
        REFERENCES bg_users(id) ON DELETE SET NULL,
      CONSTRAINT fk_bg_matches_referee FOREIGN KEY (referee_user_id)
        REFERENCES bg_users(id) ON DELETE SET NULL,
      CONSTRAINT fk_bg_matches_prod FOREIGN KEY (prod_user_id)
        REFERENCES bg_users(id) ON DELETE SET NULL
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
  `);

  // Streams d'un match et leurs casters (`docs/features/MATCH_LAUNCH.md`
  // § Casters et streams). Un match peut avoir plusieurs streams, chacun avec
  // son lien (`NULL` = pas encore de lien public) ; un caster rejoint un stream
  // existant (co-cast) ou en ouvre un à part. Le moment de l'antenne reste au
  // match (`bg_matches.live_trigger` / `live_started_at`), commun à ses streams.
  // `bg_matches.live_url`, `caster_user_id` et `caster_ready_at` ne sont plus
  // écrits : la migration les recopie ici puis les vide, et une PR de ménage les
  // retirera une fois jouée partout.
  //
  // La clé `(match_id, id)` porte la clé étrangère composée des casters : un
  // caster ne peut rejoindre qu'un stream **de son match**. `staff_owned` = 1 :
  // le stream du match, dont la configuration du direct règle le lien et qui le
  // garde quand ses casters s'en vont ; 0 : un stream qu'un caster a ouvert,
  // effacé avec son dernier caster. `link_user_id` : le compte qui a fourni le
  // lien — en ouvrant son stream, ou dans la configuration du direct quand il le
  // dit sa propre chaîne (`NULL` pour le lien de l'organisation, choisi par une
  // case de la fenêtre, jamais déduit de ce que le poseur caste) ; la suppression
  // de ce compte retire le lien, même d'un stream qu'un co-caster tient encore.
  await createTable(db, `
      CREATE TABLE IF NOT EXISTS bg_match_streams (
      id BIGINT AUTO_INCREMENT PRIMARY KEY,
      match_id BIGINT NOT NULL,
      live_url VARCHAR(255) NULL,
      staff_owned TINYINT(1) NOT NULL DEFAULT 0,
      link_user_id BIGINT NULL,
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      UNIQUE KEY uq_bg_match_streams_match (match_id, id),
      INDEX idx_bg_match_streams_link_user (link_user_id),
      CONSTRAINT fk_bg_match_streams_match FOREIGN KEY (match_id)
        REFERENCES bg_matches(id) ON DELETE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
  `);

  // Salons vocaux d'équipe d'un match (`docs/features/MATCH_VOICE.md`) : une
  // ligne par (match, équipe), l'identifiant du salon que le bot a créé —
  // jamais qui s'y trouve, ni combien. `failed_at` : le dernier appel au bot
  // pour ce salon a échoué (redemandé une minute plus tard) ; `failed_wide` : cet
  // échec était une panne du bot entier (l'attente reste courte passé 48 h) ; `released_at` :
  // le salon a été rendu au bot. Sans clé
  // étrangère : un match effacé laisse sa ligne, que le balayage rend au bot
  // (sinon le salon resterait sur Discord jusqu'au filet de 48 h du bot).
  await createTable(db, `
      CREATE TABLE IF NOT EXISTS bg_match_voice_channels (
      match_id BIGINT NOT NULL,
      team_id BIGINT NOT NULL,
      channel_id VARCHAR(32) NULL,
      failed_at DATETIME NULL,
      failed_wide TINYINT(1) NOT NULL DEFAULT 0,
      released_at DATETIME NULL,
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (match_id, team_id),
      INDEX idx_bg_match_voice_channels_open (released_at)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
  `);

  // Un caster par ligne, au plus une fois par match (clé primaire) ; son
  // « Prêt » (`ready_at`) lui est propre. Aucun plafond par match.
  // `cast_battletag` : le BattleTag que **ce** caster donne pour **ce** cast
  // (`docs/features/CAST_SETTINGS.md`), jamais vérifié ; nul = celui de son
  // compte, comme avant.
  await createTable(db, `
      CREATE TABLE IF NOT EXISTS bg_match_casters (
      match_id BIGINT NOT NULL,
      user_id BIGINT NOT NULL,
      stream_id BIGINT NOT NULL,
      ready_at DATETIME NULL,
      cast_battletag VARCHAR(64) NULL,
      planned TINYINT(1) NOT NULL DEFAULT 0,
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (match_id, user_id),
      INDEX idx_bg_match_casters_user (user_id),
      INDEX idx_bg_match_casters_stream (match_id, stream_id),
      CONSTRAINT fk_bg_match_casters_stream FOREIGN KEY (match_id, stream_id)
        REFERENCES bg_match_streams(match_id, id) ON DELETE CASCADE,
      CONSTRAINT fk_bg_match_casters_user FOREIGN KEY (user_id)
        REFERENCES bg_users(id) ON DELETE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
  `);

  // Détail map par map d'un match (`docs/features/MAP_SCORES.md`). `source`
  // sépare la proposition de chaque engagée (`TEAM1`, `TEAM2`) du résultat
  // retenu (`FINAL`) ; les scores sont toujours dans l'orientation du plateau.
  // Le score du match reste écrit dans `bg_matches` (dérivé des maps) : un
  // match sans ligne ici — tous ceux d'avant — se lit exactement comme avant.
  // `submitted_by_user_id` passe à NULL quand le compte est supprimé.
  await createTable(db, `
      CREATE TABLE IF NOT EXISTS bg_match_maps (
      id BIGINT AUTO_INCREMENT PRIMARY KEY,
      match_id BIGINT NOT NULL,
      source ENUM('TEAM1', 'TEAM2', 'FINAL') NOT NULL,
      map_number TINYINT UNSIGNED NOT NULL,
      replay_code VARCHAR(32) NOT NULL,
      team1_score TINYINT UNSIGNED NOT NULL,
      team2_score TINYINT UNSIGNED NOT NULL,
      submitted_by_user_id BIGINT NULL,
      submitted_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      -- Sert aussi toutes les lectures par (match_id, source) : préfixe de la clé.
      UNIQUE KEY uq_bg_match_maps_slot (match_id, source, map_number),
      CONSTRAINT fk_bg_match_maps_match FOREIGN KEY (match_id)
        REFERENCES bg_matches(id) ON DELETE CASCADE,
      CONSTRAINT fk_bg_match_maps_user FOREIGN KEY (submitted_by_user_id)
        REFERENCES bg_users(id) ON DELETE SET NULL
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
  `);

  // Cartes d'une manche (`docs/features/ROUND_MAPS.md`) : liste ordonnée de
  // créneaux, chacun une liste de cartes candidates (une seule = imposée,
  // plusieurs = pool où l'on choisit). Manche = (phase, tableau, numéro), comme
  // l'autogestion groupée ; posable avant que ses matchs existent.
  // `tiebreak_map` : map de départage d'un tour de play-offs à format défini
  // (une ligne qui ne porte qu'elle a `slots_json = '[]'`).
  // `map_point_target` : points par carte propres au tour, en format Duel /
  // Arcade (`docs/features/DUEL_ARCADE.md`) ; même règle de ligne.
  // `map_point_targets` : ces points carte par carte (JSON `[5, null, 7]`,
  // `null` = la carte suit le tour) ; même règle de ligne.
  await createTable(db, `
      CREATE TABLE IF NOT EXISTS bg_tournament_round_maps (
      id BIGINT AUTO_INCREMENT PRIMARY KEY,
      tournament_id BIGINT NOT NULL,
      phase_id BIGINT NOT NULL DEFAULT 0,
      bracket VARCHAR(16) NOT NULL,
      round_number INT NOT NULL,
      slots_json TEXT NOT NULL,
      tiebreak_map VARCHAR(64) NULL,
      map_point_target TINYINT UNSIGNED NULL,
      map_point_targets VARCHAR(128) NULL,
      updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      UNIQUE KEY uq_bg_round_maps_round (tournament_id, phase_id, bracket, round_number),
      CONSTRAINT fk_bg_round_maps_tournament FOREIGN KEY (tournament_id)
        REFERENCES bg_tournaments(id) ON DELETE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
  `);
  // Annonce Discord en attente des cartes de manche : une ligne par tournoi,
  // envoyée quand plus rien ne change (`round-maps-notice.ts`).
  await createTable(db, `
    CREATE TABLE IF NOT EXISTS bg_round_maps_notices (
      tournament_id BIGINT NOT NULL PRIMARY KEY,
      rounds_json TEXT NOT NULL,
      changes INT NOT NULL DEFAULT 1,
      send_after DATETIME NOT NULL,
      CONSTRAINT fk_bg_round_maps_notice_tournament FOREIGN KEY (tournament_id)
        REFERENCES bg_tournaments(id) ON DELETE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
  `);
}
