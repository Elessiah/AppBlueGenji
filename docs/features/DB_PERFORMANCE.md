# Performance des requêtes de la base

Mesure des requêtes SQL par route, ce qui a été changé, et les règles à suivre
pour une nouvelle requête. Base : MySQL 8.0 en local, **MariaDB 11.8 en
production** — aucune syntaxe propre à MySQL (`tests/lib/server/mariadb-sql-compat.test.ts`).

## Méthode

1. **Inventaire** des lectures par route : requêtes par appel, N+1, lectures
   répétées dans un même rendu, sous-requêtes dépendantes, `await` en série.
2. **Mesure** sur une build de production (`next start`), sur la matrice du seed
   gonflée ×10 par un script jetable non commité (995 tournois, 16 000 matchs,
   12 000 inscriptions, 2 200 comptes, 50 000 vues d'audience, 5 000 annonces
   GETI) : 20 appels par route après chauffe, médiane et p95, et deltas de
   `performance_schema` par appel — requêtes, `Created_tmp_tables`, `Select_scan`,
   `Select_full_join`, lignes examinées. Les requêtes préparées (`execute`) ne
   figurent **pas** dans `events_statements_summary_by_digest` : les compter par
   `prepared_statements_instances`.
3. **Un changement à la fois**, remesuré ; on ne garde que ce qui se mesure.
   Toute réécriture garde **exactement** les mêmes lignes, contrôlé sur la vraie
   base par le seed (`lib/server/seed/sql-checks.ts`).

Les routes en cache (`cached()`, instantané SSE, vitrine) coûtent 0 à 3 requêtes
par appel : la charge vient des sondages par joueur et des rendus de page. Une
première ouverture d'un tournoi déclenche son entretien (lancement, avancées de
tableau) : ces passes ne sont pas le coût de la route et ne s'additionnent pas.

## Avant / après (×10, build de production, 20 appels)

| Route | Requêtes | Médiane (ms) | Tables temporaires |
|---|---|---|---|
| `/api/me/match-launches` (joueur, sondé toutes les 8 à 60 s) | 2 → 2 | 6 → 7 | **2 → 0** |
| `/api/me/match-launches` (admin) | 2 → 2 | 7 → 6 | **2 → 0** |
| `/` (connecté) | **4 → 3** | 36 → 32 | 0 |
| `/tournois` | **5 → 4** | 24 → 22 | 0 |
| page d'un tournoi | **6 → 5** | 21 → 33 (bruit) | 0 |
| `/equipes`, `/joueurs`, `/classement` | **5 → 4** | 44/31/60 → 29/24/45 | 0 |
| `/equipes/[id]`, `/joueurs/[id]` | **6 → 5** | 24/26 → 22/21 | 0 |

Requête seule (A/B, 300 exécutions, 2 201 comptes comparés, 0 écart) : médiane
2,9 → 2,4 ms, p95 4,2 → 3,1 ms ; par exécution `Created_tmp_tables` 2 → 0,
`Select_scan` 2 → 0, `Handler_read_rnd_next` 165 → 0.

## Changements gardés

- **Matchs du lecteur** (`VIEWER_PARTY_SQL`, `lib/server/tournaments/match-launch-info.ts`) :
  `m.team1_id IN (SELECT … UNION SELECT …) OR m.team2_id IN (…)` devient deux
  `EXISTS` indexés (`idx_bg_team_members_user_id`, `uniq_bg_teams_solo_user`) sur
  `team_id IN (m.team1_id, m.team2_id)`. La réunion dépendante matérialisait une
  table temporaire par côté et par match candidat. Le seed rejoue les deux formes
  pour chaque compte du jeu de test, sur les matchs de ses tournois
  (`checkLaunchPartyEquivalence`) : membres actuels, entrées solo, casters,
  arbitres, fantômes, plus deux membres **partis** posés le temps du contrôle
  (l'un parti de l'équipe 1 d'un match lançable, l'autre parti de l'équipe 1
  puis entré dans l'équipe 2), dans une transaction annulée. Les paramètres
  viennent de `viewerPartyParams` (un par `?` du texte). La partie « joueur » est
  `playsMatchSql` (`match-players.ts`), seule écriture de la règle.
- **Portée des contrôles du seed** : comptes `Test_…` et tournois `Test - …`
  seulement, par un motif lié `LIKE ? ESCAPE '!'` (`seedPrefixLike`, jamais de
  barre oblique inverse, sans effet sous `NO_BACKSLASH_ESCAPES`) ; un contrôle
  sans compte ni engagée de test échoue au lieu de passer à vide ; les comptes
  posés partis sont **libres** (non supprimés, sans équipe active ni entrée solo).
- **Équipe active de la barre de navigation** (`getRequestActiveTeam`,
  `lib/server/teams/roster.ts`) : `SiteShell` et `PublicHeader` la lisaient
  chacun, deux fois la même requête par rendu ; elle passe par `requestCache`.
  Les appelants qui tiennent une connexion de transaction gardent `getUserActiveTeam`.

- **Joueurs des engagées** (`teamPlayersSql`, `lib/server/tournaments/match-players.ts`,
  lu par `loadTeamPlayers` et `loadEntrantPlayerIds` de `lib/server/notify.ts`) :
  `membres UNION solos` devient une jointure `bg_teams LEFT JOIN bg_team_members`
  dédoublonnée en mémoire. La réunion dédoublonnée créait **une table temporaire
  par appel**, sur les deux moteurs, et balayait `bg_team_members` dès une
  quinzaine d'engagées. C'est la lecture des notifications de match (rappels,
  nouvelles manches, forfaits de lancement, poussées) : **un appel par manche
  notifiée**, en rafale le jour d'un tournoi (20 appels pour une passe de
  forfaits de lancement qui en solde 7). Requête seule (300 exécutions) : 2
  engagées, médiane 0,34 → 0,27 ms ; 16 engagées, 0,43 → 0,35 ms ; par appel
  `Created_tmp_tables` 1 → 0, `Select_scan` 1–2 → 0, `Handler_read_rnd_next`
  13–269 → 0. Chaque membre a sa ligne d'équipe (clé étrangère en cascade) :
  aucune paire perdue. Le seed compare les deux formes sur toutes les engagées
  des tournois de test, membres partis posés compris (`checkTeamPlayersEquivalence`).

L'équipe active de la barre est bien lue deux fois sans le cache : remesuré
(compteur temporaire sur `next dev`), `/equipes`, `/tournois`, `/classement`
appellent `SiteShell` **et** `PublicHeader` dans la même requête, `/` deux fois
`PublicHeader` ; une seule lecture avec `getRequestActiveTeam`.

## Rafales de tables temporaires (cycle de performance)

Mesuré par requête (`performance_schema`) sur la base gonflée (45 000 vues
d'audience, 5 000 annonces GETI) :

| Chemin | Requêtes | Tables temporaires (MySQL) |
|---|---|---|
| Entretien de l'audience (cumul de la nuit) | 367 | 0 |
| Purges (planning, quotas, GETI, comptes à supprimer) | 3 à 16 chacune | 0 |
| Instantané d'un tournoi, par format | 7 à 16 | 0 |
| Contexte du lecteur | 1 | 0 |
| Horloges au repos (une minute) | ~24 | 0 |
| Passe de forfaits de lancement (7 manches soldées) | 349 | 31, dont **20** de la réunion ci-dessus (0 par appel après) |
| Balayage des rappels | 55 | 4 (une requête de balayage, deux cumuls de visites) |

Le démarrage (schéma, `information_schema`) en crée une dizaine par processus.
Ce qui reste dépend du moteur : MariaDB matérialise davantage (`UNION ALL`,
`information_schema`, `SHOW STATUS`) et ne se mesure qu'en rejouant ces
chemins sur MariaDB 11.8.

## Examiné, laissé tel quel

- **Index** : aucun ajouté. Les balayages relevés (`bg_matches` par statut, tournois
  du planning, flux, cartes) utilisent déjà un index ou portent sur des tables
  minuscules où l'optimiseur préfère le balayage ; aucun gain mesurable.
- **Mes tournois** (`my-tournaments.ts`) : sa réunion (une table temporaire par
  appel) remplace une lecture par tournoi ; route non sondée.
- **Insertion des visites** (`site-visits-service.ts`) : table dérivée voulue
  (`INSERT … SELECT … WHERE NOT EXISTS`), une ligne.
- **Production** (`Created_tmp_tables` ≈ 69 % des requêtes, 0,43 requête/s) :
  **non expliqué**, et pas par les sondages de lancement — leur lecture ne part
  que si un tournoi `RUNNING` a la phase de lancement (`hasRunningTournament`),
  rare en production. Mesuré en local (MySQL 8, `status_by_thread` et
  `prepared_statements_instances` des seules connexions du site) : au repos, les
  **horloges de fond** (forfaits de lancement toutes les 30 s ; confirmations
  d'office, nouvelles entrées du planning, dates butoir, audience chaque minute,
  chacune entre `GET_LOCK` et `RELEASE_LOCK`) font l'essentiel des requêtes — de
  l'ordre de 0,3 requête/s à vide, l'essentiel des 0,43 de la production —, mais
  moins de 4 % d'entre elles créent une table temporaire sous MySQL ; un sondage
  de lancement en crée 0. L'écart tient donc au moteur (MariaDB matérialise
  davantage : `UNION ALL`, sous-requêtes `IN`/`EXISTS` converties, insertion qui
  relit sa propre table) et ne se tranche qu'en rejouant ces requêtes sur
  MariaDB 11.8 (`SHOW SESSION STATUS LIKE 'Created_tmp%'` avant et après
  chacune). Seule source sûre aux deux moteurs : l'insertion d'une visite
  (`site-visits-service.ts`, table dérivée `recent`), une table temporaire par
  visite comptée — gardée, voir plus haut.

## Règles pour une nouvelle requête

- Une route **sondée** (toutes les quelques secondes, par joueur connecté) se
  mesure : pas de sous-requête dépendante avec `UNION`, `GROUP BY` ou `DISTINCT`
  évaluée par ligne — préférer `EXISTS` sur une colonne indexée.
- Une lecture faite par plusieurs composants serveur d'un même rendu passe par
  `requestCache` (arguments primitifs), jamais par un cache à durée : un cache
  périmé n'est permis que là où `REALTIME_REFRESH.md` l'admet déjà.
- Une réécriture « équivalente » a son contrôle sur la vraie base dans
  `lib/server/seed/sql-checks.ts`, appelé par le seed.
- Un index s'écrit aux **deux** endroits (`CREATE TABLE` et `RECENT_SCHEMA_CHANGES`),
  et seulement avec un gain mesuré.
- Aucun verrou, quota ni contrôle ne s'affaiblit pour gagner du temps.
