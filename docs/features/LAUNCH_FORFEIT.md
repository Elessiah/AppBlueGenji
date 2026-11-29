# Forfait à l'échéance du lancement

Décision de l'utilisateur (2026-11-29) : sur un tournoi à **phase de lancement**
(`MATCH_LAUNCH.md`), un match ne part plus d'office au bout de
`LAUNCH_AUTO_DELAY_MINUTES` (15 min) quand une engagée n'a pas cliqué « Prêt ».
Celle qui ne l'a pas fait **perd le match par forfait**.

## La règle (`unreadyTeamsAtDeadline`, `lib/shared/match-launch.ts`)

À l'échéance (15 min après l'ouverture du lancement, `lobby_opened_at`) :

| Équipe 1 | Équipe 2 | Issue |
|---|---|---|
| prête | prête | le match **part**, même si un caster ou l'arbitre désigné n'a pas cliqué |
| pas prête | prête | **forfait** de l'équipe 1 (`forfeitTeamId`, score plein du format) |
| prête | pas prête | **forfait** de l'équipe 2 |
| pas prête | pas prête | **double forfait** (`DOUBLE_FORFEIT.md`) |

- « Engagée » = l'équipe, ou le joueur d'un tournoi individuel (entrée solo).
- Une **fantôme** est prête d'office : jamais forfaitée.
- C'est un forfait **sur le match**, pas un abandon du tournoi : l'engagée
  reste en lice là où le format le permet.
- Tournoi **sans** phase de lancement : rien ne change (départ à l'heure).
- Avant l'échéance, rien ne change : un « Prêt » donné (même en retard, tant que
  le forfait n'est pas prononcé) est relu sous verrou et le match part. Après le
  forfait, un « Prêt » est refusé par `MATCH_LAUNCH_FORFEITED` (409, « Le match
  est clos par forfait : le « Prêt » n'est plus possible. », FR + EN).
- L'échéance se juge, sous verrou, à l'horloge de la **base** (`NOW()`, celle
  qui a posé `lobby_opened_at`, colonne `deadline_passed` de la relecture) :
  un écart d'horloge avec l'application n'avance jamais le forfait.
- Un lot que le verrou rejuge entièrement « pas dû » se valide sans la chaîne
  (`NOTHING_WRITTEN` de `runPlayerMatchWrite`) : ni réconciliation ni
  publication pour rien.
- L'arbitrage garde « Forcer le lancement » et le forfait manuel.

## Où elle s'applique

- `maintainMatchLaunches` (`match-launch.ts`) ne lance plus à l'échéance un
  match dont une engagée n'est pas prête : il reste en lancement. Aucun forfait
  n'y est prononcé — la synchronisation passive est empruntée par d'autres
  écritures (report de score, inscription), qui n'ont pas à trancher un autre
  match au milieu de la leur.
- `lib/server/tournaments/launch-forfeit.ts` :
  - `sweepLaunchForfeits`, horloge de **30 s** (`startLaunchForfeitClock`,
    lancée par `instrumentation.ts`), verrou nommé `bg_launch_forfeits` pris
    sans attendre ; relève au plus 50 matchs par passage (`DUE_FORFEIT_SQL` :
    tournoi `RUNNING` à phase de lancement, match `READY` non lancé, lancement
    ouvert pour l'appariement courant depuis 15 min, une engagée non fantôme
    sans « Prêt »).
  - `forfeitLaunchesIfDue` : le geste commun au balayage et à la relève de la
    modale — ne lève jamais. Un échec (résultat d'aval déjà saisi après une
    correction, interblocage épuisé…) **écarte le match 10 min**
    (`FAILED_FORFEIT_PARK_MS`, par processus) : il sort du relevé (il ne
    bloque pas les 50 places) et son échec ne se journalise qu'une fois par
    mise à l'écart. Le staff garde « Forcer le lancement » et le forfait manuel.
  - `forfeitUnreadyLaunchesPublic` (`index.ts`) : **un lot par tournoi** —
    contrôle sans verrou de chaque match, puis une seule chaîne d'un forfait
    d'arbitrage pour tout le lot (un verrou du tournoi, une réconciliation, une
    publication : une manche entière qui atteint son échéance ne rejoue pas le
    tournoi match par match). Un lot se découpe en transactions de 10 matchs
    au plus (`FORFEIT_CHUNK_SIZE`), dans le même vol : le verrou du tournoi
    n'est jamais tenu au-delà de l'attente courte d'un geste de joueur. Un lot
    en échec par **contention** (après `retryOnDeadlock`) est écarté en entier ;
    par un échec propre à un match, il est repris match par match. La
    chaîne (`runPlayerMatchWrite`, `"resolved"` :
    réconciliations des modes à classement et des phases, clôture, plateau
    publié), rejouée sur interblocage.
  - `forfeitUnreadyLaunch` : verrou du tournoi **en première instruction**,
    puis de la ligne du match — l'ordre inverse des gestes des joueurs, comme
    le forfait d'une date butoir : un interblocage se rejoue
    (`retryOnDeadlock`), puis le match est écarté ; tout se rejuge (`launchForfeitVerdict` :
    option, état du tournoi, appariement, phase `LOBBY`, échéance, « Prêt »),
    puis `adminResolveMatch`. L'ouverture du lancement (`lobby_opened_at`)
    est effacée : une rencontre rendue « à jouer » par un retour en arrière
    repart d'un lancement neuf, au lieu d'être reforfaitée au passage suivant.
- La relève de la modale (`maintainIfDue`, `match-launch-info.ts`) classe
  chaque match (`launchNeed`) : à l'échéance, une engagée pas prête n'y
  déclenche plus l'entretien (il n'aurait rien à faire) mais le forfait,
  aussitôt, sans attendre le balayage — **après** que la lecture a rendu sa
  connexion (`withConnection`), jamais en tenant deux connexions du pool. Un
  seul lot est en vol par tournoi dans un processus (`forfeitLaunchesIfDue` :
  les relèves concurrentes le rejoignent), si bien qu'une rafale de lecteurs
  n'empile pas des transactions — ni des connexions — sur le verrou du
  tournoi. Un appel qui rejoint un lot en vol n'en tire que ce lot : ses
  autres matchs attendent le passage suivant (30 s au plus) — de la latence,
  pas de charge. La lecture n'attend pas le forfait : la relève suivante de la
  modale (toutes les 8 s) montre le match clos. `launchNeed` et
  `launchForfeitVerdict` jugent la même phase (`matchLaunchPhase`, un match à
  planifier n'est ni l'un ni l'autre), comme le relevé SQL du balayage. De même, `DUE_LAUNCH_SQL`
  (`sync-scope.ts`) ne tient un lancement échu pour dû que si ses deux
  engagées sont prêtes : la synchronisation passive ne se relance pas en
  boucle sur un match qui attend son forfait.
- Journal Discord : la ligne « Match terminé » finit par « — « Prêt » manquant
  à la fin du lancement » (`markLaunchForfeit`). Noms d'équipe seulement, comme
  toute ligne de résultat.

## Interface

- Modale de lancement : l'échéance se lit selon le lecteur
  (`launchDeadlineNotice`, puis `deadlineNoticeKey` pour l'équipe ou le joueur) —
  deux engagées prêtes : « départ au plus tard à HH:MM » ; sa propre équipe pas
  prête : « forfait si ton équipe n'est pas prête à HH:MM » (« si tu n'es pas
  prêt » en individuel) ; sinon (équipe prête, caster, arbitre) : « forfait de
  l'équipe pas prête à HH:MM » (« du joueur pas prêt ») ; l'heure passée sans
  départ : « forfait imminent faute de « Prêt » — échéance passée à HH:MM »
  (FR + EN), à la place de « lancement automatique à ».
- Push « Départ de match » (`MATCH_START`, phase `LOBBY`) : « Ton équipe doit
  se déclarer prête, sinon forfait à la fin du lancement. » (en individuel :
  « Déclare-toi prêt, sinon forfait… », `bodyLobbySolo`) — sans durée chiffrée,
  le push pouvant partir quelques minutes après l'ouverture ; aux casters, que
  le forfait ne concerne pas, « Déclare-toi prêt. » (`bodyLobbyCaster`). Aucun
  sujet de notification nouveau.
- `/regles` (section « Lancement d'un match ») et l'aide de la case « Phase de
  lancement des matchs » du formulaire le disent (FR + EN).

## Tests

`tests/lib/shared/match-launch.test.ts` (règle pure),
`tests/lib/server/tournaments/launch-forfeit.test.ts` (verdict, verrous,
forfait nominatif / double, balayage), `launch-forfeit-wiring.test.ts`
(chaîne, journal, horloge), `tests/lib/server/match-launch.test.ts`
(l'entretien ne lance plus une engagée absente).
