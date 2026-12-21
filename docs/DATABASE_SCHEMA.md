# Le schéma MySQL

> **`lib/server/database/` décrit le schéma tel qu'il est, pas l'histoire de la
> façon dont on y est arrivé.**

## Où vit quoi

| Fichier | Rôle |
|---|---|
| `lib/server/database.ts` | Pool MySQL (`getDatabase`, `withConnection`, `SqlParams`) et porte d'entrée : joue la passe une fois par processus, sous verrou (`MIGRATION_LOCK.md`). |
| `lib/server/database/run-migrations.ts` | La passe, **dans l'ordre** : tables, migrations, rattrapages, filet. Cet ordre est celui des instructions émises (empreinte figée par `database-migrations-run.test.ts`). |
| `lib/server/database/schema/*.ts` | Les `CREATE TABLE`, un fichier par domaine : `accounts`, `teams`, `tournaments`, `standings`, `phases`, `notifications`, `showcase`, `compliance` (journaux, visites, RGPD, signalements, modération). |
| `lib/server/database/declared-tables.ts` | `createTable` retient chaque `CREATE TABLE` joué ; `declaredColumns` en lit les colonnes pour le filet. |
| `lib/server/database/recent-schema-changes.ts` | `RECENT_SCHEMA_CHANGES`, la seconde moitié de la règle des deux endroits. |
| `lib/server/database/data-migrations.ts` | Migrations de données ponctuelles et `DROP COLUMN`. |
| `lib/server/database/catch-ups.ts` | Rattrapages permanents, rejoués à chaque démarrage. |
| `lib/server/database/schema-check.ts` | `warnIfSchemaIsBehind`, le filet qui dit qu'une base est en retard. |

Les tests qui relisent le schéma passent par `readDatabaseSource()`
(`tests/helpers/read-source.ts`), qui lit ces fichiers dans l'ordre de la passe.

## Ce que ce fichier était

Une poignée de `CREATE TABLE` d'origine, puis **soixante-trois `ALTER TABLE`**
empilés au fil des fonctionnalités — chacun dans son `try {} catch {}`, parce
qu'il devait retomber en silence sur une base qui l'avait déjà subi.

Le coût n'était pas théorique :

- **On ne pouvait plus lire une table.** La définition de `bg_tournaments`
  s'étalait sur mille lignes, entre le `CREATE` d'origine (six colonnes) et une
  vingtaine d'`ALTER` disséminés. Pour savoir si une colonne existait, il fallait
  parcourir le fichier entier.
- **L'ordre des colonnes n'avait plus de sens.** Il racontait la chronologie des
  fonctionnalités, jamais la structure de l'objet.
- **Chaque démarrage rejouait le passé.** Conversions d'ENUM, backfills,
  `UPDATE` de rattrapage et créations d'index — sans objet depuis des mois, mais
  relus à chaque redémarrage, certains en balayage de table complète.
- **Les échecs étaient muets par construction.** Un `ALTER` dans un `catch {}`
  vide ne distingue pas « déjà appliqué » de « a échoué pour une autre raison ».

## Ce qu'il est

Un `CREATE TABLE` par table, à son état final, groupé par domaine : comptes,
équipes, tournois, classements des moteurs à rejeu, multi-phases, notifications
envoyées, vitrine. Les colonnes y sont rangées par famille et commentées là où
leur nom ne suffit pas. Le groupe le plus long, la vitrine, est une liste
(`SHOWCASE_TABLES`) jouée dans l'ordre plutôt qu'une suite d'appels
`createTable` identiques. Les contenus de la vitrine saisis par le staff portent
leur anglais dans une colonne `<colonne>_en` nullable (lot 5b de l'i18n,
`lib/shared/staff-translation.ts`). Les instructions émises sont figées par une empreinte
(`database-migrations-run.test.ts`) : une réécriture du fichier doit la laisser
intacte, un changement de schéma voulu la met à jour (`-u`).

## La contrepartie, à connaître avant de toucher au fichier

> Sur une base qui existe déjà, **`CREATE TABLE IF NOT EXISTS` ne fait rien**.
> Il ne rattrape ni une colonne ni un index manquants.

Replier les anciens `ALTER` dans les `CREATE` n'est donc sans danger que parce
que **la production porte déjà le schéma complet** : elle a joué tous ces
`ALTER`, un par un, avant cette consolidation. Une base restée à une version
antérieure n'est **pas** rattrapée par ce fichier et doit être migrée à la main —
sauf le dernier lot replié (sigle d'équipe, nuls et « hors course » de
l'endurance, formats de match et de play-offs, `game` en `('OW','MR')`), remis
en tête de `RECENT_SCHEMA_CHANGES` (DB-SCHEMA-LOT) : une base de dev restée
avant lui arrêtait le seed sur « Unknown column 'endurance_max_rounds' ».

## La règle pour la suite — inchangée

Un changement de schéma s'écrit **à deux endroits** :

1. dans le `CREATE TABLE`, pour les bases neuves ;
2. en `ALTER TABLE` tolérant parmi les migrations (`lib/server/database/recent-schema-changes.ts`), pour celles qui
   tournent déjà.

Une migration qu'on sait jouée partout peut ensuite être retirée de cette
section — c'est ce qui a été fait pour les soixante-trois anciennes.

### Ce qui est replié, et ce qui ne l'est pas

Replier un `ALTER` dans son `CREATE TABLE` n'est sans danger que si **toute base
vivante l'a déjà joué**. Les soixante-trois anciens remplissent cette condition.
Les changements **récents** — ceux dont on ne peut pas affirmer que le serveur
les a vus passer — restent donc écrits aux deux endroits, dans la liste
`RECENT_SCHEMA_CHANGES` de `lib/server/database/recent-schema-changes.ts`. Elle porte des
**instructions entières** et non des triplets table/colonne/type : un triplet ne
sait dire qu'`ADD COLUMN`, si bien que la règle n'aurait couvert ni un `ENUM`
élargi, ni un index posé, ni une clé primaire recomposée — la prochaine valeur de
`format` n'aurait existé que dans le `CREATE TABLE`, et la base qui tourne aurait
rendu « Data truncated for column 'format' » sur le premier tournoi créé.

Une entrée est une instruction, ou un **groupe** de pas dépendants
(`SchemaChange` : `{ steps, when? }`), joués dans l'ordre et arrêtés au premier
échec réel — un no-op (colonne ou index déjà là, déjà parti) n'arrête rien. Une
pose suivie du retrait de l'index qu'elle remplace, ou un ajout suivi de son
remplissage et de son resserrement, s'écrivent ainsi : un retrait ne part
jamais sans la pose. `when`, une lecture d'`information_schema`, garde une
conversion d'`ENUM` qui copierait la table à chaque démarrage. Une instruction
en échec **passager** (attente de verrou au déploiement, interblocage) est
rejouée deux fois avant d'être journalisée.

Ce qu'elle contient aujourd'hui :

| PR | Table | Colonne |
|---|---|---|
| #135 | `bg_discord_login_challenges` | `handle` |
| #135 | `bg_users` | `discord_verified_at` |
| #135 | `bg_tournaments` | `registration_discord_requirement` |
| #135 | `bg_tournaments` | `registration_min_players` |
| #136 | `bg_users` | `blizzard_sub` |
| #137 | `bg_tournaments` | `registration_blizzard_requirement` |
| — (image de tournoi) | `bg_tournaments` | `image_url` |
| — (image de tournoi) | `bg_tournaments` | `image_fit` |
| — (image de tournoi) | `bg_tournaments` | `image_focus_x` |
| — (image de tournoi) | `bg_tournaments` | `image_focus_y` |
| — (fiche d'équipe) | `bg_team_invitations` | `roles_json` — rôles proposés avec une invitation, posés à l'arrivée du joueur (`NULL` sur une demande, et sur les invitations d'avant la colonne : DPS) |
| — (litige, validation d'office) | `bg_matches` | `score_validation_paused_at` — « Enregistrer » d'arbitrage sur un report seul : validation d'office suspendue (`SCORE_DISPUTE_LOCK.md`) |
| — (PLANNING-AUTO-CAST) | `bg_match_casters` | `planned` (`TINYINT(1)`, 0 par défaut) — inscription posée par le planning (`CAST_PLANNING.md` § Placement sur le match) : l'attribution quittée la retire, une inscription du caster lui-même reste |
| — (PLANNING-AUTO-CAST) | `bg_matches` | `prod_planned` (`TINYINT(1)`, 0 par défaut) — prod placée par le planning : l'attribution quittée la retire ; toute autre écriture de la prod la remet à 0 |
| — (MATCH-CAST-PROD) | `bg_matches` | `prod_user_id` (+ index `idx_bg_matches_prod` et clé étrangère `SET NULL`) — la prod du match, une au plus (`MATCH_PROD.md`) |
| — (arbitre désigné) | `bg_matches` | `referee_user_id` (+ index et clé étrangère `SET NULL`), `referee_ready_at`, `self_managed`, `first_map` — arbitre désigné, son « Prêt », autogestion, première carte (`MATCH_REFEREE.md`) |
| — (lancement des matchs) | `bg_matches` | `host_team_id` (+ clé étrangère `SET NULL`) — équipe hôte désignée par l'arbitrage, `NULL` = équipe 1 |
| — (lancement des matchs) | `bg_matches` | `caster_user_id` (+ index et clé étrangère `SET NULL`) — caster inscrit ; **plus écrite** depuis les casters multiples (ligne MR-1) |
| — (lancement des matchs) | `bg_matches` | `lobby_opened_at`, `launch_pairing`, `team1_ready_at`, `team2_ready_at`, `caster_ready_at` (ce dernier plus écrit depuis MR-1) |
| — (MR-1, casters multiples) | `bg_match_streams`, `bg_match_casters` | tables neuves : les streams d'un match (`live_url` facultatif ; `staff_owned` = stream de la configuration du staff, que le ménage garde tant qu'il a un lien ; `link_user_id` = compte qui a fourni le lien (en ouvrant son stream, ou dans la configuration du direct sans la permission `tournaments`, ou avec elle quand le poseur décoche « lien de l'organisation » — jamais déduit de ce qu'il caste), indexé, `NULL` pour le lien de l'organisation — la suppression de ce compte retire le lien ; clé unique `(match_id, id)`, `CASCADE` avec le match) et ses casters (`(match_id, user_id)`, `stream_id` par clé étrangère composée vers le stream du **même** match, `ready_at` ; `CASCADE` avec le compte et le stream). Migration rejouable : un stream par match qui avait `live_url` ou `caster_user_id` (`staff_owned` = 1 s'il porte l'ancien `live_url`, posé par le staff), le caster posé sur le premier stream avec son `caster_ready_at`, `link_user_id` rattrapé sur un stream de caster à lien tenu par un seul caster (jamais réécrit une fois posé ; tenu par plusieurs, il reste `NULL`), le lien d'un compte supprimé retiré, puis tout stream sans lien ni caster effacé (le ménage du match), puis `bg_matches.caster_user_id` / `caster_ready_at` / `live_url` remis à `NULL` une fois les deux tables garnies (`docs/features/MATCH_LAUNCH.md` § Casters et streams) |
| — (scores map par map) | `bg_match_maps` | table neuve (son `CREATE TABLE` est sa migration ; la clé unique sert les lectures par match) — détail map par map, voir `docs/features/MAP_SCORES.md` |
| — (phase de lancement optionnelle) | `bg_tournaments` | `match_launch_phase` — phase de lancement des matchs (« Prêt », modale), `0` par défaut : éteinte sur tout tournoi existant, sans remplissage — un match y part dès son heure (`docs/features/MATCH_LAUNCH.md`) |
| — (Tournoi annuel, sortie anticipée) | `bg_tournaments` | `endurance_early_exit` — option « hors course » avant la fin, `0` par défaut : éteinte sur tout tournoi existant, sans remplissage (`docs/features/BG_SURVIE_MODE.md`) |
| — (certification Discord volontaire) | `bg_users` | `discord_pseudo_from_discord` — `1` quand Discord a nommé le tag (connexion, rattachement, code), condition de la certification en un clic ; `0` sans remplissage pour les tags antérieurs |
| — (origine du BattleTag, EF-23) | `bg_users` | `overwatch_battletag_typed` — `1` pour un BattleTag tapé gardé sous un Battle.net qui n'en donne aucun, jamais vérifié (`BATTLETAG_ORIGIN.md`) ; `0` sans remplissage pour les tags antérieurs |
| — (i18n lot 9-3) | `bg_users` | `locale` — `ENUM('fr','en')`, défaut `fr` : langue des notifications push, posée par une connexion par code Discord (langue de la page), par une connexion Google / Discord / Blizzard dont le départ est prouvé cliqué sur une page du site (`startedOnSitePage`), et depuis `/profil` — inchangée sinon (`lib/server/users/account-locale.ts`) ; remise à `fr` à l'anonymisation, exportée |
| — (RGPD-DM-SWITCH) | `bg_users` | `match_dm_enabled` — `TINYINT(1)`, défaut `1` : messages privés Discord de match et d'équipe du joueur (droit d'opposition, `/profil`) ; lu par `loadNotificationRecipients(…, { matchDm: true })` et `withoutOptedOutDiscord` (`lib/server/users/match-dm-preference.ts`) ; remis à `1` à l'anonymisation, exporté |
| — (MODAL-DISMISS) | `bg_users` | `recruitment_modal_off` — `TINYINT(1)`, défaut `0` (jamais choisi) ; `1` « Ne plus afficher » sur la modale d'arrivée du recrutement, `2` réaffichée depuis « Mon profil » (`DELETE /api/recruitment/modal-dismiss`) ; lu avec la session (`getCurrentUser`), posé par `POST /api/recruitment/modal-dismiss` ou reporté du cookie `bg_recr_off` à la connexion (sur un compte à `0` seulement) (`lib/server/users/recruitment-modal-preference.ts`) ; remis à `0` à l'anonymisation, exporté |
| — (CERTIFY-PROMPT) | `bg_users` | `discord_certify_prompt_dismissed_at` — `DATETIME NULL` : « Ne plus voir » sur la fenêtre qui propose la certification du tag Discord (date du premier choix) ; posé par `POST /api/profile/discord/certify-prompt`, remis à `NULL` à l'anonymisation, exporté (`docs/features/DISCORD_CERTIFY_PROMPT.md`) |
| — (EF-04) | `bg_users` | `certification_prompt_dismissed_at` — `DATETIME NULL` : « Ne plus voir » de l'invitation à certifier de la fiche tournoi (date du premier choix) ; posé par `POST /api/profile/certification-prompt`, remis à `NULL` à l'anonymisation, exporté (`docs/features/CERTIFICATION_PROMPT.md`) |
| PLANNING-GUESTS | `bg_users` | `is_guest_staff` — `TINYINT(1) NOT NULL DEFAULT 0` : caster ou prod **invité**, hors du planning (`can(user, "planning")` faux sauf administrateur, `PLANNING_MEMBER_SQL` l'écarte) ; posé et retiré par `PUT /api/admin/users/[id]/planning-guest` (permission `roles`), remis à `0` à l'anonymisation, exporté (`docs/features/CAST_PLANNING.md` § Invités) |
| PLANNING-GUESTS | `bg_planning_events` | `staff_release` — `TINYINT(1) NOT NULL DEFAULT 0` : désistement `WITHDRAWN` posé par le staff qui sort un invité du planning (`releaseGuestPlanning`) ; il n'écarte pas le compte des calculs suivants (`removals`), le tableau le montre « Sorti par le staff », l'export le dit ; indépendant de `actor_user_id`, que la suppression du compte du staff efface (`docs/features/CAST_PLANNING.md` § Invités) |
| #506 (opposition d'un arbitre) | `bg_users` | `referee_objection_at` — `DATETIME NULL` : date à laquelle le staff a retenu l'opposition d'un arbitre à être présenté aux parties de ses matchs ; posée et levée par `PUT /api/admin/referees/[userId]/objection` (`referee-objection.ts`), remise à `NULL` à l'anonymisation, exportée (`docs/features/MATCH_REFEREE.md`) |
| — (CERTIFY-PROMPT) | `bg_user_sessions` | `certify_prompt_due` — `TINYINT(1)`, défaut `0` ; `1` posé par `createSession` pour une porte Discord ou Blizzard, levé par la première réponse à la fenêtre ; lu avec la session (`getCurrentUser`) |
| #441 (horaires de match) | `bg_match_reminders` | `start_at` — sur `TOLD`, l'horaire que les joueurs ont reçu (cité par « au lieu du … » et l'avis de retrait ; `NULL` : un retrait remis) ; sur l'observation et un palier, l'horaire pour lequel la marque est prise (seul son envoi la rend) ; sur `STAFF` (clé ajoutée sans changement de schéma), l'horaire poussé aux arbitres, seul retiré chez eux — `docs/features/DISCORD_NOTIFICATIONS.md` |
| #441 (horaires de match) | `bg_matches` | index `idx_bg_matches_start_at` — fenêtre de lecture du balayage des rappels (`lib/server/tournaments/match-reminders.ts`), sans lequel chaque passage relisait toute l'histoire des matchs |
| VOICE-NOTIFS-LOT | `bg_team_invitations` | index `idx_bg_team_inv_creator` — plafond des avis d'invitation compté par auteur (`created_by`) ; nommé, il prend le relais de l'index implicite de la clé étrangère `fk_bg_team_inv_creator` |
| — (EF-07) | `bg_matches` | index `idx_bg_matches_status_updated` `(status, updated_at)` — les trois derniers matchs terminés du bandeau de l'accueil (`loadLandingTicker`), lus sans trier tout l'historique terminé |
| — (EF-24) | `bg_matches` | retrait de l'index `idx_bg_matches_status (status)`, préfixe strict de `idx_bg_matches_status_updated` (tenu à chaque écriture sans gain de lecture) — `DROP INDEX` tolérant, dans le groupe de la pose du composé (jamais sans elle) |
| — (DB-SCHEMA-LOT) | `bg_matches` | retrait de l'index `idx_bg_matches_tournament (tournament_id)`, préfixe strict de `idx_bg_matches_phase_round` — `DROP INDEX` tolérant, dans le groupe de la pose de ce dernier |
| — (EF-14) | `bg_discord_login_challenges` | `purpose` — `ENUM('LOGIN','HANDLE') NOT NULL` (une base existante y passe après avoir marqué consommés les défis d'avant, qui comptent encore dans les plafonds) : usage du code (connexion, ou certification / changement de tag) ; un défi d'un autre usage est refusé ; un code plus récent n'annule que ceux du même usage (`BOT_DM_LANGUAGE.md`) |
| — (EF-24) | `bg_teams` | index `idx_bg_teams_solo_deleted` `(solo_user_id, deleted_at)` — compteur « Équipes actives » de l'accueil (`loadSiteCounts`) lu dans l'index seul |
| — (EF-15) | `bg_matches` | index `idx_bg_matches_phase_round` `(tournament_id, phase_id, round_number)` à la place de `idx_bg_matches_phase (tournament_id, phase_id)`, son préfixe strict : les lectures verrouillantes des manches postérieures (`laterRoundsHaveScoreInput`) et le `DELETE … AND round_number = ?` du réappariement suisse ne verrouillent que leurs manches, plus toute la phase et ses intervalles — pose et retrait dans **un** `ALTER` (atomique : une pose refusée ne laisse jamais la phase sans index), suivis d'une pose seule tolérante pour une base où l'ancien index manquait |
| — (EF-60) | `bg_matches` | index `idx_bg_matches_tournament_referee` `(tournament_id, referee_user_id, status)` — la lecture directe des pseudos d'arbitre d'un tournoi (`loadLiveRefereeNames`, à chaque écriture du tournoi) ne parcourt que les matchs arbitrés du tournoi |
| — (DB-SCHEMA-LOT) | `bg_match_reminders` | clé primaire `(match_id, offset_key)` à la place de `id` (AUTO-INC) et de l'unique `uniq_bg_match_reminders` : sans compteur, l'`INSERT … SELECT` des marques ne prend plus le verrou de table qui rendait les réservations concurrentes en `ER_AUTOINC_READ_FAILED` (1467) — `docs/features/DISCORD_NOTIFICATIONS.md` |
| — (cartes par manche) | `bg_tournaments`, `bg_matches` | `first_ban_rule` (`NON_HOST`/`HOST`), `next_ban_rule` (`LOSER`/`WINNER`), `next_pick_rule` (`LOSER`/`FREE`) ; `bg_matches.map_picks` (JSON des cartes choisies au-delà de la 1re). Table neuve `bg_tournament_round_maps` (créée par son seul `CREATE TABLE`) : créneaux d'une manche, clé unique `(tournament_id, phase_id, bracket, round_number)` (`ROUND_MAPS.md`). Table neuve `bg_round_maps_notices` : annonce Discord en attente, une ligne par tournoi (`tournament_id`, `rounds_json`, `changes`, `send_after`) |
| — (MATCH-VOICE) | `bg_tournaments`, `bg_match_voice_channels` | `team_voice_channels` (`TINYINT`, 0 par défaut) — option « Salons vocaux d'équipe ». Table neuve `bg_match_voice_channels` (créée par son seul `CREATE TABLE`) : une ligne par (match, équipe), clé primaire `(match_id, team_id)`, `channel_id`, `failed_at`, `released_at` ; effacée 7 jours après `released_at` (`MATCH_VOICE.md`) |
| — (EF-43) | `bg_match_voice_channels` | `DROP COLUMN members, DROP COLUMN counted_at, ALGORITHM=COPY` (table reconstruite) — le nombre de présents n'est plus gardé (`MATCH_VOICE.md`) |
| — (MATCH-VOICE) | `bg_match_voice_channels` | `failed_wide` (`TINYINT(1)`, 0 par défaut) — le dernier échec de rendu était une panne du bot entier : l'attente reste courte passé 48 h (`MATCH_VOICE.md`) |
| — (CAST-FOLLOWUP) | `bg_matches` | `live_trigger_user_id` (`BIGINT NULL`, index `idx_bg_matches_live_trigger_user`) — caster qui a posé le mode d'antenne (`CAST_SETTINGS.md`) |
| — (BO3-TIEBREAK) | `bg_tournament_round_maps` | `tiebreak_map` — `VARCHAR(64) NULL` : map de départage d'un tour de play-offs (tout format défini depuis TIEBREAK-ALL), jouée en map N + 1 seulement sur une série à égalité ; une ligne qui ne porte qu'elle a `slots_json = '[]'` (`ROUND_MAPS.md`) |
| — (DUEL-ARCADE) | `bg_tournaments`, `bg_tournament_round_maps` | `map_point_target` — `TINYINT UNSIGNED NULL` sur les deux : points qui gagnent une carte en format Duel / Arcade (`NULL` = éteint sur le tournoi, suit le tournoi sur un tour) ; une ligne de tour qui ne porte qu'eux a `slots_json = '[]'` (`DUEL_ARCADE.md`) |
| — (DUEL-MAP-POINTS) | `bg_tournament_round_maps` | `map_point_targets` — `VARCHAR(128) NULL` : points carte par carte du tour, JSON (`[null,3,7]`, carte 1 en tête, `null` = suit le tour ; `NULL` = aucun réglage) ; une ligne qui ne porte qu'eux a `slots_json = '[]'` (`DUEL_ARCADE.md`) |
| — (CAST-SETTINGS) | `bg_match_casters` | `cast_battletag` — `VARCHAR(64) NULL` : BattleTag qu'un caster donne pour **ce** cast, montré à la place de celui de son compte (Overwatch seulement), jamais vérifié ni recopié sur le profil ; part avec l'inscription, remis à `NULL` sur un cast gardé à l'anonymisation, rendu dans l'export (`CAST_SETTINGS.md`, registre T04) |
| — (NO-CHECKIN) | `bg_tournaments` | `match_check_in` (`TINYINT(1)`, 1 par défaut) — option « Check-in des matchs » ; `match_check_in_paused_at` (`DATETIME NULL`) — dernier arrêt : rien de ce qui devient dû pendant l'arrêt ne part, la remise en marche le réserve sans message (`MATCH_CHECK_IN_SETTING.md`) |
| — (SCHEDULE-DEADLINE) | `bg_matches` | `schedule_deadline_at` (`DATETIME NULL`) et index `idx_bg_matches_schedule_deadline` — date butoir de planification ; tables `bg_schedule_deadline_notices` (paliers d'avis réservés, avec la paire `pairing` à l'envoi) et `bg_planning_auto_confirms` (confirmations d'office du planning, avec le début confirmé `start_at` et les propositions provisoires comptées par rôle `pending_roles`) — `docs/features/SCHEDULE_DEADLINE.md` |
| — (ROLE-IMPERSONATE) | `bg_user_sessions` | `impersonated_roles_json` (`VARCHAR(255) NULL`) — rôles incarnés par une session d'administrateur, avec l'échéance `player_view_until` ; index `idx_bg_sessions_player_view (player_view_until)` — balayage des incarnations au démarrage (`liftStrayImpersonations`) sans parcourir toutes les sessions — `docs/features/ADMIN_ROLE_IMPERSONATION.md` |
| — (PQ-1) | `bg_discord_login_challenges` | index `idx_bg_challenges_purpose_created` `(purpose, created_at, discord_id)` — plafond du site des codes de connexion (`siteLoginCodesPaused`, comptes distincts sur 24 h) lu dans l'index seul à chaque demande |
| — (format `SURVIVAL` supprimé) | `bg_tournaments`, `bg_tournament_phases`, `bg_survival_standings` | valeur `'SURVIVAL'` retirée de l'`ENUM` `format`, quatre colonnes `survival_*` supprimées, table `bg_survival_standings` supprimée — migration **gardée**, voir ci-dessous |
| — (GROUP-STAGE) | `bg_tournament_phases`, `bg_tournament_phase_teams`, `bg_matches` | `format` + `GROUPS`, `group_count`, `group_qualifiers`, format de match propre à la phase (`match_format_*`) et à sa finale (`final_format_*`) ; `group_index`, `status` (`ACTIVE`/`FORFEIT`), `forfeit_match_ids` ; `bracket` + `GROUP_TIEBREAK`. Les deux `ENUM` ne s'élargissent que si la valeur manque, `format` sans jamais rétablir `SURVIVAL` (`GROUP_STAGE.md`) |

**Retrait du format `SURVIVAL`** (« Survie par coupes ») — ses trois entrées ne
s'appliquent que si **aucun tournoi ni aucune phase** n'est encore à ce format
(`survivalLeftoverUnused`) : resserrer l'`ENUM` viderait sinon leur `format`. Un
`ALTER` par table, d'un bloc : tout part, ou rien. S'il en reste, rien n'est
touché, et le filet ci-dessous le signale à chaque démarrage (colonne qui devait
partir) ; une fois ces tournois supprimés, le démarrage suivant joue la
migration. Le moteur ne connaît plus ce format (il ne clôt ni ne classe un tournoi
ou une phase qui y serait resté) : contrôle à faire **avant** le
déploiement, et retour arrière, dans `docs/DEPLOYMENT.md` § Base de données.

`bg_matches.launched_at` n'est **pas** dans la liste, et c'est volontaire : son
ajout s'accompagne d'un **remplissage** (les matchs déjà jouables au déploiement
sont posés lancés, sans quoi une rencontre en cours se verrait refuser son score).
Rejoué à chaque démarrage, ce remplissage lancerait d'office tout match devenu
jouable depuis ; il ne suit donc que l'ajout **effectif** de la colonne, dans un
bloc à part qui passe par le même `reportSchemaFailure`. Voir
`docs/features/MATCH_LAUNCH.md`.

Le coût est nul : chaque entrée retombe en silence quand la colonne est là, et le
bloc ne fait rien sur une base neuve. **La liste est faite pour rétrécir** — une
colonne dont un déploiement a confirmé le passage se retire d'ici, sa définition
restant dans la table. Ce qu'il ne faut pas faire, c'est la retirer *par
anticipation* : la panne n'apparaît qu'au redémarrage, sur une requête qui nomme
la colonne, et il est alors trop tard pour la reposer sans interruption.

### Le filet : dire qu'une base est en retard

La prémisse de tout ce fichier — « la production porte déjà les soixante-trois
`ALTER` » — était **affirmée et jamais vérifiée**. Si elle est fausse d'une seule
version, la base démarre sans bruit (`CREATE TABLE IF NOT EXISTS` ne fait rien)
et la panne se découvre en production sur la première requête qui nomme une
colonne absente.

`warnIfSchemaIsBehind` lit `information_schema` une fois au démarrage et
journalise les écarts. Il en surveille **cinq classes**, parce qu'un simple
contrôle de présence n'en voit qu'une :

| Classe | Témoin | Ce qui arriverait sans le filet |
|---|---|---|
| Colonne **absente** | `bg_matches.phase_id` | « Unknown column » sur la première requête qui la nomme |
| Colonne présente mais du **mauvais type** | `bg_tournaments.game` doit contenir `'OW'` et **plus** `'OW2'` | Une base restée avant la conversion `ENUM('OW2','MR')` → `ENUM('OW','MR')` porte bien la colonne, et rend « Data truncated for column 'game' » au premier tournoi écrit |
| Colonne qui devait **partir** | `bg_users.email` (la colonne, pas ses valeurs : le filet ne lit qu'`information_schema`, c'est le repli ci-dessous qui compte les adresses) ; `survival_rounds_per_cut` sur `bg_tournaments` et `bg_tournament_phases` (format `SURVIVAL` supprimé, voir plus bas) | Le `DROP` est best-effort, jamais rejoué dans le processus (la porte mémorise une passe qui se résout toujours), et `anonymizeAccount` (appelée par `deleteOwnAccount`) a perdu son `email = NULL` dans la même version : les adresses resteraient, sans que rien ne les efface |
| **Index** absent | `uniq_bg_teams_tag`, `uniq_bg_teams_solo_user` | La plus silencieuse de toutes : un index unique manquant ne fait *rien* tomber, il cesse seulement de trancher la course qu'il existe pour trancher — deux équipes créées au même instant prendraient le même sigle, et `mapTeamTagConflict` traduirait un `ER_DUP_ENTRY` qui n'arrive plus jamais |
| **Clé primaire** restée trop étroite | `bg_swiss_standings` doit porter 3 colonnes | `phase_id` présent mais la clé restée à `(tournament_id, team_id)` : le classement de la phase 2 d'un tournoi `MULTI` **écrase** la ligne de la phase 1 pour la même équipe au lieu de lever |

#### Les témoins de présence ne sont plus choisis à la main

La première version listait **cinq** colonnes témoins, prises dans le dernier
lot replié, sur l'argument que les migrations sont jouées dans l'ordre : une
base à jour sur le dernier lot l'est sur les précédents. L'argument est juste
pour une base qui n'a jamais raté une version, et faux pour toutes les autres —
c'est justement la population que le filet existe pour voir. Cinq témoins sur
~70 `ALTER` repliés, cela laissait soixante-cinq façons d'être en retard sans
que rien ne le dise.

La liste est donc **dérivée du fichier lui-même**. `createTable` retient chaque
DDL qu'il exécute (`DECLARED_TABLES`), et `declaredColumns` en lit les colonnes :
**25 tables, ~250 colonnes**, exactes par construction et qui suivent une table
modifiée sans qu'on y pense. Une seule requête ramène toutes les colonnes de la
base, et l'écart se lit par différence d'ensembles.

Une **table entièrement absente** n'est pas comptée : les `CREATE TABLE` viennent
de passer, et le filet ne signale que les colonnes manquantes d'une table
**présente**.

`declaredColumns` découpe le corps du `CREATE` sur ses virgules de **premier
niveau**, jamais sur ses lignes, et trois pièges l'ont imposé — chacun ayant
produit une fausse alerte sur une base saine, vérifiée contre MariaDB :

- une `FOREIGN KEY` écrite sur deux lignes laisse une ligne de continuation
  (`REFERENCES bg_users(id) …`) que la lecture ligne à ligne prenait pour une
  colonne nommée « REFERENCES » (30 entrées fantaisistes au premier essai) ;
- un commentaire `--` glissé entre deux colonnes se lisait comme une définition
  de plus (`bg_tournaments.la`) ;
- une virgule dans un `DEFAULT 'a, b'` fabriquerait une colonne à partir du
  fragment de droite, d'où un découpage qui connaît les apostrophes.

Un filet qui crie au loup est un filet qu'on éteint : la propriété qui compte
est le **silence sur une base saine**, et c'est celle-là qui a été vérifiée en
premier, avant de contrôler qu'une base volontairement abîmée (une colonne
supprimée, une clé primaire rétrécie) nomme **exactement** ces deux défauts et
rien d'autre.

Le témoin de type porte sur les **deux** faits : une base à demi convertie
affiche `enum('OW2','MR','OW')`, qui contient bien `'OW'` et passerait un filet
qui ne guetterait que la valeur neuve. Ce qui distingue une base à jour est
l'absence de l'ancienne.

Index et clés primaires se lisent dans `information_schema.STATISTICS` et non
dans `COLUMNS`, d'où des requêtes supplémentaires — dans leur **propre** `try` : partageant celui des
colonnes, son échec jetait les constats déjà établis, dont le signal sur les
adresses. Le rapport vit en dehors des deux et dit ce qu'on sait, même
partiellement. L'argument « les migrations sont jouées dans l'ordre »
ne les couvre pas : chaque ancien `ALTER` était tolérant **indépendamment**, et
celui-là pouvait échouer de façon déterministe sur des données (des doublons de
sigle à libérer d'abord) pendant que les suivants passaient.

Elle **ne répare rien** et ne fait échouer personne. Une base en retard se migre
à la main ; interrompre le démarrage remplacerait un site dégradé par un site
éteint, et une base qui refuse `information_schema` reste servie comme avant.

### Si le retrait des adresses échoue

Le `DROP COLUMN email` est le **seul effaceur restant** : `anonymizeAccount`
a perdu son `email = NULL` dans la même version, cette ligne n'ayant plus
d'objet. Un `ALTER` refusé — droit manquant, verrou de métadonnées tenace —
laisserait donc les adresses en place indéfiniment, y compris pour les comptes
qui ont demandé leur suppression.

D'où un repli qui ne demande **aucun DDL** : `UPDATE bg_users SET email = NULL`.
Il n'obtient pas le même résultat — la colonne survit, et il restera à la retirer
à la main — mais il obtient le seul qui soit urgent, et il se rejoue à chaque
démarrage tant que le `DROP` ne passe pas. Les deux issues sont journalisées.

### Avant de déployer

Le retrait de `bg_users.email` part dans **la même version** que celle qui retire
ses lecteurs. C'est voulu — une colonne d'adresses qui survit à son dernier
lecteur est une fuite en attente —, mais cela a une conséquence à connaître :
**un retour en arrière de la version applicative après ce déploiement casse les
lectures de session**, l'ancien `getCurrentUser()` demandant `u.email` à une
table qui ne l'a plus. Le retour en arrière passe alors par une restauration de
la colonne, pas par un simple `git revert` du déploiement.

### Ce qu'un `catch` a le droit d'avaler

Dans cette section, **un seul cas** : « la colonne est déjà là » (ou déjà
partie), le cas nominal d'une migration rejouée à chaque démarrage. C'est ce que
reconnaît `isSchemaNoOpError` (`lib/server/mysql-errors.ts`).

**Le même code ne dit pas la même chose selon l'instruction**, d'où le second
paramètre du prédicat. `ER_DUP_KEYNAME` en est l'exemple entier :

- sur `ADD COLUMN blizzard_sub … UNIQUE`, c'est une **anomalie**. MySQL voit la
  colonne avant l'index et aurait rendu `ER_DUP_FIELDNAME` si elle était là ;
  recevoir celui-ci dit donc que la colonne n'a *pas* été ajoutée.
- sur `ADD UNIQUE INDEX uniq_bg_teams_tag …`, c'est le **cas nominal** — l'index
  est déjà là, à chaque démarrage. Le traiter en anomalie poserait une fausse
  ligne d'échec à chaque redémarrage, et une alerte permanente cesse d'être lue :
  ce serait éroder le signal même qu'on a posé pour protéger le retrait des
  adresses.

`ER_MULTIPLE_PRI_KEY` suit la même règle sur un `ADD PRIMARY KEY`. Tout autre
échec —
droit `ALTER` manquant, verrou de métadonnées sur une table chaude — laisse le
schéma **en arrière du code** : la base démarre, et la panne se lit plus tard sur
une requête qui nomme la colonne.

Il est donc **journalisé**, et le démarrage se poursuit. Les trois issues
possibles ne se valent pas :

| | Effet |
|---|---|
| **Avaler** (`catch {}`) | Aucune trace. Pour le retrait de l'adresse, les adresses restent et plus rien ne les efface. |
| **Relancer** | 500 sur **toute** requête : `createOnceGate` n'a pas de mémoire de l'échec, la passe entière se rejoue à chaque appel sans recul, et les autres processus expirent sur le verrou nommé. Un dépassement de délai de verrou sur `bg_users` — la table la plus chaude du site — suffit à y entrer, et il est transitoire. |
| **Journaliser et poursuivre** | Le site reste debout, la migration se rejoue au prochain démarrage, et la panne est lisible là où on la cherche (`pm2 logs`, cf. `docs/DEPLOYMENT.md`). |

C'est `reportSchemaFailure` qui l'applique, aux deux migrations. Le cas nominal
ne journalise rien : il se produit à chaque démarrage, et une ligne par entrée
noierait la seule qui compte.

**Quatorze `CREATE TABLE` ne suivent pas cette règle**, et ce n'est pas un oubli :
`bg_geti_posts` et `bg_geti_objections` (annonces GETI et oppositions, `docs/features/GETI_INFO.md` : table absente = routes du bot en `503`), `bg_geti_alerts` et `bg_geti_alert_hits` (alertes d'annonces, même document : table absente = page sans alertes),
`bg_tournament_staff_message_quota` (plafond des messages du staff, `docs/features/TOURNAMENT_STAFF_MESSAGE.md` : table absente = `503`), `bg_match_reminders`, `bg_referee_alerts`, `bg_endurance_penalties`, les trois
tables des notifications push (`bg_push_subscriptions`, `bg_push_topic_optouts`,
`bg_match_start_notices` — `docs/features/PUSH_NOTIFICATIONS.md`) et les
annonces de live (`bg_live_announcements`, `bg_live_evenings` — `docs/features/LIVE_STREAMS.md`) et les
marques durables du check-in (`bg_lobby_brief_marks` — `docs/features/MATCH_LOBBY_BRIEF.md`) gardent un
`catch` muet, parce que c'est le contrat qu'`isMissingTableError` décrit et sur
lequel s'appuient les chemins de notification, `tournaments/deletion.ts`,
`tournaments/rollback.ts` et les lectures des sanctions de `tournaments/bg-survie/` (`replay-inputs.ts`, `meta.ts`, `penalties.ts`)
(`rowsOrEmptyIfMissingTable` : une table absente se lit vide) — une base où leur
création a échoué reste debout, et un rappel, une alerte ou une sanction perdus
valent mieux qu'un report de score en erreur. Les autres tables ne sont pas tolérées : le site n'a rien à servir
sans elles.

### Ce qui ne pouvait pas être replié

Un **retrait** de colonne n'a aucune contrepartie dans un `CREATE TABLE` : la
colonne y est simplement absente, si bien qu'une table neuve ne la porte jamais
et qu'une base existante la garde pour toujours. Les deux `ALTER … DROP COLUMN`
restent donc parmi les migrations (`lib/server/database/recent-schema-changes.ts`) quoi qu'il arrive, et ils disent la
même chose — une adresse que plus personne ne lit :

- `bg_recruitment_ads.contact_email`, qui a perdu son lecteur quand le contact
  d'une annonce est passé en « AUTO / DISCORD / LIEN » ;
- `bg_users.email`, détaillé ci-dessous.

S'y ajoute `bg_recruitment_ads.highlight`, pour une autre raison : la mise en
avant d'une annonce est devenue un **statut d'importance** (`priority`, voir
`docs/features/RECRUITMENT.md`). Son retrait est précédé d'un report
(`MODAL` → `PRIORITY`, `BANNER` → `IMPORTANT`) qui **consomme sa source** dans la
même instruction, et il n'est tenté que si ce report a réussi : un `DROP` refusé
ne laisse donc rien que le démarrage suivant pourrait réécrire par-dessus un
statut choisi depuis.

La distinction n'est pas de la coquetterie sur le `DROP COLUMN email`, elle y est
même plus forte : ce `DROP` **est** l'effacement des adresses. Rien ne lit plus la
colonne, donc la base démarrerait parfaitement sans lui, et `anonymizeAccount`
ne met plus l'adresse à `NULL` — cette ligne n'ayant plus d'objet. Un `ALTER`
refusé et avalé garderait donc les adresses **indéfiniment et en silence**, y
compris sur les comptes qui ont demandé leur suppression.

## Le retrait de `bg_users.email`

La colonne n'avait plus **aucun lecteur** : le scope `email` a disparu de la
demande faite à Google, et un compte ne se revendique plus par son adresse (voir
`docs/features/OAUTH_PROVIDERS.md`). Elle restait pourtant, avec les adresses
collectées avant la règle — garder une donnée que plus personne ne lit n'est pas
de la prudence, c'est une fuite en attente.

Elle part donc de la table, ce qui efface les valeurs du même geste. Ont suivi :
`AuthUser.email`, la lecture de session, l'anonymisation (`email = NULL` n'a plus
d'objet), l'export RGPD (`PersonalDataExport.account.email`) et le jeu de test.

**Le geste est irréversible et s'applique au prochain redémarrage.** Un retour en
arrière de la *version applicative* après ce déploiement casserait les lectures
de session : l'ancien code demande une colonne qui n'existe plus.

## Les rattrapages qui restent

Deux, et ce sont des **filets**, pas des migrations à cocher : leur cause peut se
reproduire, et ils sont donc volontairement rejoués à chaque démarrage. Tous deux
sont idempotents et ne trouvent rien à faire dans le cas nominal.

- **L'invitation Discord périmée** en pied de page (`bg_settings
  .contact_discord_url`). C'est une donnée que le staff peut modifier, donc
  corriger le dépôt ne la corrige pas ; et la panne serait muette, une invitation
  périmée menant toujours quelque part. Seules les adresses **périmées connues**
  sont remplacées — une invitation que le staff a saisie lui appartient.
- **Le logo d'une entrée solo** qui republierait un avatar masqué. Le masquage
  posé dans `solo-entries-service` ne vaut que pour les écritures à venir ; une
  ligne déjà écrite continuerait de servir l'image jusque sur la carte « match en
  direct » de l'accueil, que lit un visiteur sans compte.

Ceux qui ont disparu ne préparaient qu'une contrainte que le schéma porte
désormais (la mise en majuscules et la libération des doublons de sigles avant la
création de l'index unique), ou réparaient un défaut corrigé depuis (backfill du
seed suisse, `forfeit_team_id` invalides, `visible_pseudo` forcé à 1, conversion
`OW2` → `OW`, renommage `game` → `domain`).

## Tables des signalements et des conditions d'utilisation

Tables déclarées par `CREATE TABLE` seulement — aucune base ne les portait
quand elles ont été écrites, la production les porte depuis : `bg_reports` (dont `parent_report_id`, contestation rattachée à
son signalement, `ON DELETE CASCADE`), `bg_report_targets` (sans clé étrangère
vers la cible), `bg_logo_quarantines` (logo masqué, `report_id` en
`SET NULL`), `bg_terms_acceptances`. Les deux colonnes ajoutées à une table
existante, `bg_users.terms_version` et `terms_accepted_at`, sont écrites aux
**deux** endroits (`CREATE TABLE` et `RECENT_SCHEMA_CHANGES`), sans remplissage :
on n'attribue pas une acceptation que personne n'a donnée.
`bg_logo_quarantines.contest_outcome` (`UPHELD` / `OVERTURNED`, issue écrite
d'une contestation) et `image_sha256` (empreinte d'un avatar supprimé, pour
lever son blocage, index `idx_bg_logo_quarantines_sha`), `hash_blocked` (la
décision a bloqué l'empreinte) et `bg_blocked_image_hashes.liftable` (blocage
qu'une contestation acceptée peut lever ; 0 par défaut) : aux deux endroits
aussi, sans remplissage (`ACCOUNT_DELETION.md` § Issue écrite).
`bg_blocked_image_hashes.phash` et `bg_logo_quarantines.image_phash`
(`BIGINT UNSIGNED NULL`, empreinte perceptuelle d'un avatar bloqué, D17) : aux
deux endroits, sans remplissage possible — le fichier d'un avatar déjà bloqué
est parti (`docs/features/BLOCKED_IMAGE_PHASH.md`).

`bg_account_suspensions` (suspension d'un compte par la modération,
`lib/shared/account-suspension.ts`) : `ends_at` à `NULL` = durée
indéterminée, `lifted_at` = levée avant terme ; `user_id` en `CASCADE`,
`created_by` / `lifted_by` en `SET NULL`. Table neuve, donc déclarée par son
seul `CREATE TABLE IF NOT EXISTS` — c'est sa migration sur une base qui tourne ;
`RECENT_SCHEMA_CHANGES` ne porte que son index `(user_id, lifted_at)`, que lisent
la session de chaque requête et le refus d'une connexion. Effacée à
l'anonymisation d'un compte, et six mois après sa fin (purge entraînée par
`createSession`).

`bg_report_targets.notified_at` (instant où la cible a été prévenue, `NULL` si
rien ne lui a été envoyé) est venue ensuite, aux deux endroits elle aussi, sans
remplissage : on ne sait pas quelles lignes antérieures ont reçu un message.
C'est elle que relisent le délai de reprévenance et le plafond quotidien de
l'auteur — compter une cible seulement *désignée* laissait un compte neuf,
retenu par son plafond, rendre muet le signalement d'un autre.

## Voir aussi

- `lib/server/migration-lock.ts` — la porte à passage unique et le verrou nommé
  qui empêchent deux processus de jouer le schéma en même temps.
- `docs/features/OAUTH_PROVIDERS.md` — pourquoi le site ne collecte plus
  d'adresse.

## Notes reprises de CLAUDE.md

Texte déplacé tel quel depuis `CLAUDE.md` (allègement du fichier chargé à chaque session).

### Database (`lib/server/database.ts` + `lib/server/database/`)
Direct MySQL2 pool. Le schéma est joué automatiquement à la première requête. Tables : `bg_users`, `bg_teams`, `bg_team_members`, `bg_tournaments`, `bg_tournament_registrations`, `bg_matches`, `bg_user_sessions`, et une par moteur ou fonctionnalité (classements, phases, notifications envoyées, vitrine).

**Le fichier décrit le schéma tel qu'il est, pas l'histoire de la façon dont on y est arrivé.** Soixante-trois `ALTER TABLE` s'y étaient empilés, chacun dans un `catch {}` vide pour retomber en silence sur une base qui l'avait déjà subi : on ne pouvait plus lire la définition d'une table sans parcourir mille lignes, l'ordre des colonnes racontait la chronologie des fonctionnalités plutôt que la structure de l'objet, et chaque démarrage rejouait des conversions d'ENUM et des backfills sans objet depuis des mois — certains en balayage de table complète. Ils sont désormais repliés dans les `CREATE TABLE`, groupés par domaine.

**La contrepartie est à connaître avant de toucher au fichier** : sur une base qui existe déjà, `CREATE TABLE IF NOT EXISTS` ne fait **rien** — il ne rattrape ni une colonne ni un index. Le repli n'est sans danger que parce que la production porte déjà le schéma complet ; une base restée à une version antérieure doit être migrée à la main. **La règle pour la suite est donc inchangée** : un changement de schéma s'écrit à **deux** endroits — dans le `CREATE TABLE` (bases neuves) *et* en `ALTER TABLE` tolérant parmi les migrations (`lib/server/database/recent-schema-changes.ts`) (bases qui tournent) —, cette seconde entrée pouvant être retirée une fois qu'on la sait jouée partout. Seuls trois **rattrapages permanents** subsistent, dont la cause peut se reproduire : l'invitation Discord périmée du pied de page, le faux courriel qu'un ancien défaut y avait écrit (`SUPERSEDED_CONTACT_EMAILS`, vidé) et le logo d'une entrée solo qui republierait un avatar masqué.

**`bg_users.email` n'existe plus.** La colonne n'avait plus aucun lecteur (le scope `email` a disparu de la demande faite à Google, un compte ne se revendique plus par son adresse) et gardait pourtant les adresses collectées avant la règle : garder une donnée que plus personne ne lit n'est pas de la prudence, c'est une fuite en attente. Le `DROP COLUMN` est l'un des trois chemins d'`ALTER` que le fichier porte encore, avec le retrait de `bg_recruitment_ads.contact_email` et la liste `RECENT_SCHEMA_CHANGES` (les changements trop récents pour qu'on sache la production passée dessus — des instructions entières, pour que la règle couvre aussi un `ENUM` élargi ou un index posé) ; il est **irréversible** et s'applique au prochain redémarrage — un retour en arrière de la version applicative après ce déploiement casserait les lectures de session. `AuthUser.email`, l'anonymisation, l'export RGPD et le jeu de test l'ont suivi. Voir `docs/DATABASE_SCHEMA.md`.
