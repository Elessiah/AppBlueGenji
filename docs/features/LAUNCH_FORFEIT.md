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
  le forfait n'est pas prononcé) est relu sous verrou et le match part.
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
    sans « Prêt »). Un échec n'emporte pas les suivants.
  - `forfeitUnreadyLaunchPublic` (`index.ts`) : contrôle sans verrou, puis la
    chaîne d'un forfait d'arbitrage (`runPlayerMatchWrite`, `"resolved"` :
    réconciliations des modes à classement et des phases, clôture, plateau
    publié), rejouée sur interblocage.
  - `forfeitUnreadyLaunch` : verrou du tournoi **en première instruction**,
    puis de la ligne du match ; tout se rejuge (`launchForfeitVerdict` :
    option, état du tournoi, appariement, phase `LOBBY`, échéance, « Prêt »),
    puis `adminResolveMatch`. L'ouverture du lancement (`lobby_opened_at`)
    est effacée : une rencontre rendue « à jouer » par un retour en arrière
    repart d'un lancement neuf, au lieu d'être reforfaitée au passage suivant.
- Journal Discord : la ligne « Match terminé » finit par « — « Prêt » manquant
  à la fin du lancement » (`markLaunchForfeit`). Noms d'équipe seulement, comme
  toute ligne de résultat.

## Interface

- Modale de lancement : « forfait si pas prêt à HH:MM » (FR) / « forfeit if not
  ready at HH:MM » (EN), à la place de « lancement automatique à ».
- `/regles` (section « Lancement d'un match ») et l'aide de la case « Phase de
  lancement des matchs » du formulaire le disent (FR + EN).

## Tests

`tests/lib/shared/match-launch.test.ts` (règle pure),
`tests/lib/server/tournaments/launch-forfeit.test.ts` (verdict, verrous,
forfait nominatif / double, balayage), `launch-forfeit-wiring.test.ts`
(chaîne, journal, horloge), `tests/lib/server/match-launch.test.ts`
(l'entretien ne lance plus une engagée absente).
