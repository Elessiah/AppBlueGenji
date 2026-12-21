# Poules (phase `GROUPS`)

> **Spécification validée par l'utilisateur le 2026-12-21**, avant développement.
> L'implémentation remplace ce chapeau et complète le document (fichiers, routes,
> schéma, tests) ; une règle ci-dessous ne change pas sans décision de
> l'utilisateur.

Cas de référence, le Short Strike 1 : 8 équipes, 2 poules de 4, un match par
semaine en FT3 (nul possible), puis arbre à 4 — demies et petite finale en FT2,
finale en FT3 — avec 1A–2B et 1B–2A.

## Place dans le moteur

`GROUPS` est un **format de phase** d'un tournoi `MULTI`, à côté de `SWISS`,
`SURVIVAL`, `SINGLE`, `DOUBLE`. Ce n'est **pas** un format de tournoi autonome,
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
  check-in, accueil, instantané, réglages affichés. Aujourd'hui elle ne lit que le
  numéro de round : chaque appelant est à reprendre, une copie oubliée se verrait
  en 400 sur un formulaire qui s'annonce valide.

## Planification

- La pose en masse d'une date butoir accepte un **round** (phase et numéro) ; sans
  round, comportement actuel.
- « Phase de lancement » allumée **sans** planification par l'arbitrage est refusée
  (création, édition, bascule de l'option) sur un tournoi qui a une phase `GROUPS` :
  tous ses matchs sans horaire finiraient en forfait 15 minutes après le lancement.

## Écrans

- **Création / édition** : « Poules » parmi les formats de phase, ses réglages, le
  format de match par phase, le format de la finale, l'aperçu du plan.
- **Fiche** : un classement par poule (points, V, N, D, maps, statut de
  qualification), les matchs par round, les barrages à part ; phase close comme en
  cours. Vue spectateur `/suivre` comprise.
- **Règles publiques** : page des poules, FR et EN.

## Hors périmètre

Planification par les équipes, loserpick automatique, saisie des bans, contrôle de
l'Elo et des remplaçants.

## Contraintes

- Aucun tournoi existant ne change de comportement.
- Production sous MariaDB 11.8 ; schéma écrit à deux endroits (`CREATE TABLE` et
  `RECENT_SCHEMA_CHANGES`), `ENUM` élargi compris.
- Seed : un tournoi calqué sur le Short Strike par état utile (poules en cours,
  barrage dû, arbre lancé, terminé).
