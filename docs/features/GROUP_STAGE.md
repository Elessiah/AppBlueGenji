# Poules (phase `GROUPS`)

> Règles validées par l'utilisateur le 2026-12-21, implémentées telles quelles :
> aucune ne change sans sa décision. Les lectures retenues là où elles se
> taisaient sont listées sous « Précisions d'implémentation ».

Cas de référence, le Short Strike 1 : 8 équipes, 2 poules de 4, un match par
semaine en FT3 (nul possible), puis arbre à 4 — demies et petite finale en FT2,
finale en FT3 — avec 1A–2B et 1B–2A.

## Place dans le moteur

`GROUPS` est un **format de phase** d'un tournoi `MULTI`, à côté de `SWISS`,
`SINGLE`, `DOUBLE`. Ce n'est **pas** un format de tournoi autonome,
et il ne peut pas être la dernière phase. Comme les autres modes à classement,
tout est **rejoué** depuis l'historique des matchs ; seuls le tirage (poule,
rang de départ) et les abandons sont stockés en entrée. Logique pure dans
`lib/shared/`, orchestration dans `lib/server/tournaments/`.

## Règles

1. **Réglages** : nombre de poules (2 à 16) et qualifiées **par poule** (1 au
   moins). La cible totale de la phase est leur produit : une seule source, pas
   deux valeurs qui pourraient se contredire.
2. **Répartition** : en serpentin sur l'ordre de départ de la phase (A B B A…).
   L'option « Tirage au sort » existante rend donc la répartition aléatoire.
   Elle est figée au lancement. Effectifs égaux à une équipe près.
3. **Matchs** : toutes les rencontres de toutes les poules sont créées **au
   lancement de la phase**, numérotées en rounds (méthode du cercle). Poule
   impaire : une équipe se repose par round, sans match ni point d'office.
4. **Points** : +1 par map gagnée, −1 par map perdue. Un nul ne déplace que ses
   maps (2-2 = 0). Forfait : score plein du format de la phase (FT3 → 3-0).
   Double forfait : chacune perd le score plein (−3 en FT3).
5. **Nuls** : acceptés dans une phase `GROUPS` si son réglage le permet, jamais
   dans une phase à élimination ni dans un barrage.
6. **Abandon** : les matchs restants de l'équipe sont perdus par forfait au score
   plein ; ceux déjà joués sont gardés. Une équipe qui a abandonné est classée
   dernière de sa poule, ne joue aucun barrage et n'est jamais qualifiée.
7. **Classement d'une poule** : points, puis issue des barrages, puis critères de
   dernier recours (règle 9).
8. **Barrages** : tous les matchs de poule joués, un groupe d'équipes à égalité de
   points qui touche une place **qualificative** (rang ≤ qualifiées par poule, y
   compris 1ʳᵉ/2ᵉ : elle décide du croisement) se départage en **FT1**, chacune
   contre chacune. Une égalité entièrement sous la ligne ne donne aucun barrage.
   Les barrages ne changent pas les points de poule.
9. **Égalité persistante** après les barrages (cycle A > B > C > A) : confrontation
   directe entre les équipes à égalité (points de maps de leurs matchs de poule),
   maps gagnées, puis ordre de départ. Jamais de seconde série. Les mêmes critères
   rangent les égalités qui n'ont pas de barrage.
10. **Correction** d'un score de poule : barrages recalculés ; ceux qui ne sont plus
    dus sont supprimés, ceux qui manquent créés. Un barrage qui porte une saisie
    verrouille les matchs de **sa** poule. Les rounds d'une même phase ne se
    verrouillent **pas** entre eux (les affiches sont fixes). Une phase ultérieure
    entamée verrouille tout, comme ailleurs.
11. **Phase suivante** : qualifiées semées par place puis par poule (1A, 1B, 2A,
    2B…). Un arbre de 4 donne 1A–2B et 1B–2A.
12. **Rang final** des non-qualifiées : par place dans leur poule, puis points.
13. **Tournoi sous-rempli** : la phase est sautée si l'effectif ne dépasse pas la
    cible (`NO_CUT`). Une poule ne descend jamais sous 2 équipes ni sous ses
    qualifiées : moins de poules sont alors formées, sans dépasser la cible totale ;
    le nombre réel de poules se déduit de l'effectif, par une seule fonction pure.

## Formats de match

- Chaque phase peut porter son **propre format** (type, valeur, et pour `GROUPS` :
  égalités, plafond de maps). Absent, elle garde celui du tournoi, égalités fermées.
- La dernière phase, à élimination, peut porter un **format de la finale**, qui ne
  vaut que pour la finale (grande finale en double élimination), jamais pour la
  petite finale.
- Barrage de poule : toujours FT1.
- **Une seule** résolution du format d'un match (phase, tableau, round), partagée
  par le serveur et l'interface : saisie, forfait, cartes par tour, map de départage,
  check-in, accueil, instantané, réglages affichés
  (`lib/shared/match-format-resolution.ts`, `resolveMatchFormat`). Une copie
  oubliée se verrait en 400 sur un formulaire qui s'annonce valide.

## Planification

- La pose en masse d'une date butoir accepte un **round** (phase et numéro) ; sans
  round, comportement actuel.
- **La planification par l'arbitrage est obligatoire** (décision de l'utilisateur,
  2026-12-22) sur tout tournoi qui a une phase `GROUPS`, phase de lancement ou non :
  tous ses matchs naissent au départ et s'ouvriraient sinon d'un coup. Elle vaut pour
  le tournoi entier, play-offs et barrages compris. Refusée sans elle : création,
  édition, extinction de l'option (`GROUPS_NEED_SCHEDULING`).
- Formulaire : la case est cochée et verrouillée tant que le plan a des poules
  (`requiresRefereeScheduling`) ; la valeur est **dérivée**, le choix d'avant revient
  si les poules sont retirées. Fiche : « Désactiver la planification » n'est pas offert.

## Écrans

- **Création / édition** : « Poules » parmi les formats de phase, ses réglages, le
  format de match par phase, le format de la finale, l'aperçu du plan.
- **Fiche** : un classement par poule (points, V, N, D, maps, statut de
  qualification), les matchs par round, les barrages à part ; phase close comme en
  cours. Vue spectateur `/suivre` comprise. Chaque poule s'ouvre sur le **round qui
  se joue** (`currentPoolRound`), pas sur le dernier ; sous 720 px, le statut passe
  sous le nom. L'en-tête annonce le format de **chaque phase** et de la finale dès
  que l'un diffère de celui du tournoi (`_lib/header-meta.ts`).
  Un score verrouillé, un double forfait et le titre d'un barrage y ont leurs propres
  phrases (`useIsGroupStageMatch`) : celles d'un tableau seraient fausses en poule.
- **Règles publiques** : page des poules, FR et EN.

## Hors périmètre

Planification par les équipes, loserpick automatique, saisie des bans, contrôle de
l'Elo et des remplaçants.

## Précisions d'implémentation

- **Bornes** : 2 à 16 poules, 1 à 15 qualifiées par poule, **16 équipes par poule
  au plus** (`GROUP_SIZE_MAX`), jugées sur le plus grand effectif que la phase peut
  recevoir : au-delà, `PHASE_GROUP_TOO_LARGE`. Ce n'est pas toujours celui d'un
  tournoi plein : à effectif réduit, une phase d'avant peut n'éliminer personne.
- **Classement des non-qualifiées** (règle 12) : place, points, puis maps gagnées
  et ordre de départ, dans l'ordre de la règle 9.
- **Abandon** : l'équipe passe dernière, les autres remontent ; si une poule n'a
  plus assez d'équipes en lice, la place vacante ne revient à personne. Un forfait
  déjà prononcé reste tel quel quand l'adversaire abandonne à son tour ; un match
  encore ouvert entre deux équipes parties est un double forfait.
- **Annuler un abandon** rouvre exactement les matchs qu'il a clos
  (`forfeit_match_ids`), jamais ceux joués avant. Refusé
  (`FORFEIT_ROUND_PASSED`, « Figé » sur la fiche) dès qu'un barrage de la poule
  porte une saisie.
- **Barrage qui n'est plus dû** : supprimé, sauf s'il porte une saisie (il reste
  affiché, le classement l'ignore) ; celui d'une équipe qui abandonne part
  toujours s'il n'est pas tranché.
- **Poule corrigée après la clôture** : tant que la phase suivante est lancée mais
  **vierge**, une correction qui change l'issue (qualifiées, ordre, barrage dû) la
  défait et la reforme (`reopenCorrectedGroupPhase`).
- **Tournoi clos sur ses poules** (une seule qualifiée en tout, plus d'arbre à
  jouer) : l'abandon et son annulation sont refusés (`TOURNAMENT_NOT_RUNNING`). Une
  correction de score y reclasse sans créer ni supprimer de barrage, que personne ne
  jouerait : une égalité s'y tranche par la règle 9, une série déjà jouée compte.
- **Retour en arrière** : les barrages d'une phase forment **un** stade, défait
  avant les manches ; les matchs perdus par abandon ne comptent pas comme joués
  (`isAbandonForfeit`), ils se reposeraient aussitôt.
- **Nuls hors poules** : retirés sans refus du format d'une autre phase
  (`withoutDraws`).
- **Nom de phase** : nettoyé (`visibleText`) et coupé à 60 caractères
  (`PHASE_NAME_MAX`), à la création comme à l'édition.
- **Date butoir** : la route accepte aussi `bracket` (barrages) ; la fenêtre garde
  « tous les matchs » par défaut.
- **Vocabulaire** : « Manche N » pour les rounds de poule ; en anglais *Group
  stage*, *Group A*, *Round N*, *Group tiebreaker*.

## Fichiers

| Fichier | Rôle |
|---|---|
| `lib/shared/group-stage.ts` | Règles pures : tirage, calendrier, points, classement, barrages, qualification, abandon |
| `lib/shared/match-format-resolution.ts` | Format d'un match (phase, tableau, round), forfaits compris |
| `lib/shared/tournament-phases.ts` | Réglages, bornes et refus (`findPhaseIssue`, `findOversizedGroups`, `phasePlanError`, `requiresRefereeScheduling`) |
| `lib/shared/phase-qualifiers.ts`, `tournament-format-source.ts` | Qualifiées et effectif prévu d'une phase, seule part des poules que **toute** fiche de tournoi charge : ne pas y importer `group-stage` ni `round-plan` (chargés avec leurs écrans) |
| `lib/shared/match-lock.ts`, `tournament-rollback.ts` | Verrous et retour en arrière |
| `lib/server/tournaments/groups.ts` | Lancement, réconciliation, abandon et son annulation |
| `lib/server/tournaments/phases.ts` | Clôture de la phase, qualification par poule, réouverture après correction |
| `app/(secured)/tournois/creer/PhaseFormatFields.tsx` | Champs du formulaire : poules, format de phase, finale |
| `app/(secured)/tournois/[id]/_components/GroupStageView.tsx` | Fiche ; le classement s'y **rejoue** des matchs affichés (`_lib/group-stage-view.ts`), phase close et `/suivre` compris |
| `lib/server/seed/group-stage-script.ts`, `group-stage.ts` | Scénario du jeu de test, et son contrôle en base |

## Schéma

- `bg_tournament_phases` : `format` + `GROUPS`, `group_count`, `group_qualifiers`,
  `match_format_type` / `_value` / `_max_maps` / `_draws`, `final_format_type` /
  `_value` (nuls : le format du tournoi s'applique).
- `bg_tournament_phase_teams` : `group_index` (0 = A), `status`
  (`ACTIVE`/`FORFEIT`), `forfeit_match_ids` (JSON des matchs clos par l'abandon).
- `bg_matches.bracket` + `GROUP_TIEBREAK`. Matchs de poule : `UPPER`.

L'`ENUM` `format` finit à `SINGLE, DOUBLE, SWISS, GROUPS` sur toute base : le
retrait de `SURVIVAL` (joué d'abord) garde `GROUPS`, l'ajout de `GROUPS` ne rétablit
jamais `SURVIVAL`. Seule exception, provisoire : une base où un tournoi ou une phase
est encore à ce format retiré le garde **avec** `GROUPS`, jusqu'au démarrage qui suit
sa suppression.

## Verrous

- **Relecture sous verrou** des matchs et du tirage de la phase (`FOR UPDATE`, table
  seule) : deux derniers scores validés ensemble ne se verraient pas dans l'image de
  leur transaction, et aucun ne clorait la poule.
- **Tournoi d'abord, puis les matchs de la phase** (`beginMatchWrite`,
  `lockGroupPhaseMatches`), avant toute lecture ordinaire, pour tout résultat d'un
  match d'une phase `GROUPS`. Les matchs s'y jouent en parallèle : le match d'abord,
  chaque paire de scores simultanés s'interbloquait, et dès 8 saisies ensemble une sur
  quatre échouait malgré les trois essais de `retryOnDeadlock`. Les matchs verrouillés
  plus tard, un « Prêt » validé pendant la saisie la faisait refuser (`ER_CHECKREAD`).
  Une demande de joueur vouée au refus (match déjà tranché, équipe étrangère au match,
  rôle insuffisant pour ce geste) ne prend pas ces verrous ; le droit se rejuge dans la
  transaction. Les scores d'une même phase passent donc un par un (20 ms environ chacun), et un
  « Prêt » attend la saisie en cours ; les autres tournois n'attendent pas.
- **L'entretien passif suit le même ordre** pendant une phase de poules (instantané et
  balayage, `CURRENT_GROUP_PHASE_SQL`) : la validation d'office d'un report prenait le
  match d'abord. L'avis de date butoir aussi (tournoi en partage, puis match). Les
  autres formats, et la phase qui suit les poules, gardent leur ordre : une correction
  de poule qui y croise un score s'interbloque une fois, puis se rejoue.
- **`FORCE INDEX (idx_bg_matches_phase_round)`** sur les lectures verrouillantes d'une
  phase ou d'un tournoi entier : quand il pèse lourd dans `bg_matches`, l'optimiseur
  parcourt la clé primaire, et InnoDB verrouille tout ce qu'il parcourt — les matchs
  de **tous** les tournois.

## Refus

| Code | Statut | Cas |
|---|---|---|
| `GROUPS_CANNOT_BE_LAST_PHASE` | 400 | Poules en dernière phase |
| `INVALID_PHASE_GROUP_COUNT`, `INVALID_PHASE_GROUP_QUALIFIERS` | 400 | Hors bornes |
| `PHASE_GROUP_TOO_LARGE` | 400 | Une poule pourrait recevoir plus de 16 équipes |
| `INVALID_PHASE_MATCH_FORMAT`, `INVALID_PHASE_FINAL_FORMAT` | 400 | Format de phase ou de finale |
| `GROUPS_NEED_SCHEDULING` | 400 ; 409 par la bascule | Poules sans planification par l'arbitrage |
| `INVALID_ROUND` | 400 | Tour d'une date butoir illisible |

La page d'édition envoie la planification **avant** les champs dès que le plan a
des poules (`planningGoesFirst`), sans se fier à la valeur lue à l'ouverture :
l'ordre habituel serait refusé (`saveFieldsAfterPlanning` : refusée, les champs ne partent pas ; enregistrée, elle
est confirmée même si les champs sont refusés ensuite).

## Tests

`tests/lib/shared/group-stage.test.ts`, `group-stage-plan.test.ts`,
`match-format-resolution.test.ts` (règles) ·
`tests/lib/server/tournaments/groups.test.ts` (moteur, base en mémoire) ·
`tests/tournois/group-stage-view.test.tsx`, `phase-format-fields.test.tsx`,
`phase-form.test.ts`, `header-phase-formats.test.ts` (écrans) · `tests/lib/server/seed/group-stage-script.test.ts`.
`npm run seed` rejoue quatre tournois calqués sur le Short Strike et **échoue** si
tirage, barrage, demi-finales ou classements diffèrent de l'attendu écrit à la main.

## Contraintes

- Aucun tournoi existant ne change de comportement.
- Production sous MariaDB 11.8 ; schéma écrit à deux endroits (`CREATE TABLE` et
  `RECENT_SCHEMA_CHANGES`), `ENUM` élargi compris.
- Seed : un tournoi calqué sur le Short Strike par état utile (poules en cours,
  barrage dû, arbre lancé, terminé).
