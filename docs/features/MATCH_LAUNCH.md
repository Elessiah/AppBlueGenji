# Lancement d'un match — état « LANCEMENT », trois « Prêt », modale globale

## Ce que ça change

Un match jouable ne se joue plus d'emblée. À son **heure de début** — ou dès
qu'il devient jouable s'il n'a pas d'horaire — il entre en **lancement** :

- une **modale** s'ouvre d'elle-même, sur **n'importe quelle page du site**,
  pour les joueurs des deux engagées et le caster inscrit ;
- elle présente la rencontre (« Équipe 1 VS Équipe 2 », nom du tournoi),
  **met en avant l'équipe hôte** (« crée le salon » ; sur un match arbitré,
  « côté gauche en jeu », la fiche de l'arbitre disant qu'il crée la partie), et donne les contacts d'un ou
  deux joueurs par équipe et ceux du caster ;
- chaque partie — les deux équipes, et le caster s'il y en a un — clique
  **« Prêt »** (avec confirmation ; un second clic l'annule) ;
- le match est **lancé** quand toutes les parties attendues sont prêtes ou
  quand l'arbitrage le force ; après **15 minutes**, il part si ses deux
  engagées sont prêtes, sinon celle qui ne l'est pas perd par forfait
  (`LAUNCH_FORFEIT.md`).

Tant qu'il n'est pas lancé, les engagés ne peuvent pas y reporter de score
(`MATCH_NOT_LAUNCHED` → 409). L'arbitrage garde la main (forfait d'une partie
absente, correction) : son chemin n'est pas concerné.

## Option du tournoi — éteinte par défaut

Décision de l'utilisateur (2026-10-13) : la phase de lancement est une **option
du tournoi**, `bg_tournaments.match_launch_phase` (`TINYINT(1)`, défaut `0`).
Le défaut **est** la migration : tout tournoi existant passe sans lancement.
Sur un tournoi qui a une phase de poules, elle exige la planification par
l'arbitrage (`LAUNCH_PHASE_NEEDS_SCHEDULING`, `GROUP_STAGE.md`) : tous ses matchs
s'ouvriraient sinon en même temps.

- **Éteinte** : un match jouable dont l'heure est atteinte (ou sans heure, hors
  planification par l'arbitrage) est **lancé** d'emblée. La règle pure le dit
  (`matchLaunchPhase` rend `LAUNCHED` là où elle rendait `LOBBY`, champ
  `launchPhase` de `MatchLaunchInput`), et l'entretien l'écrit :
  `maintainMatchLaunches` juge la phase « comme si l'option était allumée » et,
  sur un tournoi qui l'a éteinte, pose `launched_at` (et `lobby_opened_at`) à la
  première passe, comme un lancement d'office sans délai. Rien d'autre ne
  change : diffusions `AUTO`, annonces `#live`, notifications de départ
  (`player-pushes`, phase `LAUNCHED`), rappels et flux SSE lisent `launched_at`
  comme avant ; le balayage passif (`DUE_LAUNCH_SQL`) et le réveil de la salle à
  l'heure de départ rattrapent le match sans lecteur. Pas de modale (la lecture
  `GET /api/me/match-launches` ne présente que les tournois à `1`), pas de
  pastille ni de section « Lancement », pas de « Prêt » (`MATCH_ALREADY_LAUNCHED`),
  pas d'« Infos du match » (`showOpen`). Le report d'un score s'ouvre dès
  l'heure. Les textes qui parlaient de « Prêt » ont leur variante sans
  lancement (FR + EN) : avis de la modale de score avant l'heure
  (`score.player.closed.scheduled*Direct`), aide de la modale d'horaire
  (`schedule.hint*Direct`), confirmation de « Forcer le lancement »
  (`forceConfirm.bodyDirect` — forcer n'y avance que l'heure), et `/regles`
  précise que la phase dépend du tournoi. L'heure passée avant la mise à jour
  du flux, la modale de score dit « le match démarre » (`startingDirect`). La
  page passe la planification à `canPlayersReportScore` : option éteinte, un
  match sans date d'un tournoi planifié par l'arbitrage reste « À planifier »,
  sans score offert. Sur un match déjà lancé, l'aide de la modale d'horaire dit
  qu'une date ne le relance pas (`schedule.hintLaunched`, les deux options).
  Exception propre à l'option éteinte : le départ n'y tient qu'à l'horaire, donc
  un match lancé d'office **sans score noté** que l'arbitre reporte dans le
  futur (ou rend à planifier) quitte le lancement — `launched_at` effacé
  (`leavesLaunch`, `match-schedule.ts`), sans quoi un score se saisirait avant
  la nouvelle heure. Il suffit que la date **change** (`dateMoved`) : forcé ou
  non, la nouvelle heure est la décision la plus récente ; la même date
  réenregistrée ne défait rien. De même, allumer la planification par l'arbitrage
  rend à planifier les matchs sans date lancés d'office, sans score
  (`setRefereeScheduling`). « Forcer le lancement » et le retrait d'un caster
  inéligible jugent la phase allumée (lancé = `launched_at` posé) : à l'heure
  passée, avant la passe de l'entretien, forcer enregistre le lancement au lieu
  de le refuser, et une lecture (modale, « Contacts ») retire encore le caster
  devenu inéligible (`revokeIneligibleCasters` juge la phase allumée, comme
  `releaseIneligibleCast`, pas la phase affichée). Un caster **devenu joueur** du
  match (roster rejoint après l'inscription, `CASTER_IS_PLAYER` n'étant contrôlé
  qu'à l'inscription) est traité de même **avant le lancement**, dès qu'une
  lecture le constate (la sienne, les rosters lus pour les contacts, ou — match arbitré
  dont les contacts ne sortent pas encore — la seule appartenance de l'arbitre et des
  casters aux deux équipes, `loadMemberships`, sans les effectifs entiers) : tu,
  inscription retirée (`casterPlays`, rejoué sous verrou par
  `releaseIneligibleCast`) — son « Prêt » de caster ne viendrait jamais. Lancé,
  il garde sa place (`viewer.isCaster` le dit caster malgré son rôle de joueur).
  Comme pour un caster inéligible, le retrait n'est notifié à personne. Un report de score refusé faute de `launched_at` (horloge de
  l'appareil en avance) rend `MATCH_NOT_STARTED` (« le match n'a pas encore
  commencé », FR + EN), jamais la phrase des « Prêt » (`MATCH_NOT_LAUNCHED`).
- **Allumée** : exactement le comportement décrit ci-dessous.
- **Absente** d'un appel (`launchPhase` non passé) : allumée — la règle
  d'origine ; au pire un instant de « Lancement » affiché, que l'entretien
  referme en posant `launched_at`.

Réglée dans le formulaire de création et d'édition (case « Phase de lancement
des matchs », FR + EN), montrée dans les réglages du tournoi (« Oui » / « Non »).
**Modifiable jusqu'au départ, figée ensuite** : un champ de `RESTRICTED_FIELDS`,
refusé dans la fenêtre `LOCKED` (tournoi en cours ou terminé). La basculer en
plein tournoi ferait rentrer en lancement des matchs que la règle tenait déjà
pour lancés (score ouvert, puis refermé), ou l'inverse ; avant le départ, aucun
match n'existe, rien n'est à défaire. Refus d'une valeur non booléenne :
`INVALID_LAUNCH_PHASE`, rattaché à la case.

## Bouton « Contacts » de la carte de match

Action **« Contacts »** (FR et EN) du pied de carte (`MatchCardActions`),
offerte aux **parties du match** (`launchStripControls().showContacts`), que
l'option soit allumée ou non : aux **joueurs des deux engagées** dès que ses deux
adversaires sont connus — **à planifier** (`TO_PLAN`), **programmé**
(`SCHEDULED`), en lancement ou lancé — ; au **caster inscrit**, **le temps du
match** seulement — en lancement (`LOBBY`) ou lancé (`LAUNCHED`), jusqu'à la fin
(décision de l'utilisateur, 2026-10-19 : il n'a rien à organiser avec les équipes
avant l'heure) ; aux **arbitres** (permission `tournaments`, administrateurs
compris : `canSchedule` de la carte) aux mêmes phases que les joueurs
(décision de l'utilisateur, 2026-10-19). Action principale d'un joueur qui n'a
ni score à saisir ni lancement à suivre.

**Arbitre** : `readViewerLaunches` pose `referee` (`can(viewer, "tournaments")`)
pour la seule lecture d'une carte ; la requête du match lève alors la clause
« partie du match » (`1 = 1 OR …`), `exposesMatchContacts` le traite comme un joueur,
et `viewerRole` lui rend le rôle `REFEREE` (`MatchLaunchViewerRole`), sans
« Prêt ». La modale de lancement ne lui présente rien — ni l'indice « le
capitaine, un manager ou le propriétaire de ton équipe la déclare prête »
(`notLeader`), réservé au joueur d'une engagée sans ce droit
(`showsNotLeaderHint`), dans une région d'état montée hors de la barre
d'actions et remontée à chaque match (`NotLeaderHintRegion`, `key`). Un droit de
« Prêt » perdu pendant la confirmation la referme (`showsReadyConfirmation`) :
pas de « Confirmer » voué au refus 403. Les contacts du caster
lui sont rendus dès que les deux adversaires sont connus (décision de
l'utilisateur, 2026-10-21 : `exposesCaster` ouvert au rôle `REFEREE`,
`CasterCard` côté modales, sans relecture à l'heure de départ). Un arbitre
qui **joue** le match lit en joueur (rôle `TEAM1`/`TEAM2`) : pour lui, comme pour
les équipes, la modale « Contacts » dit avant le départ « Ses contacts
s'afficheront au départ du match » (`contacts.casterLater`) au lieu de deux « — ».

**Arbitre désigné qui caste aussi le match** (décision de l'utilisateur,
2026-11-11) : `viewerRole` lui garde le rôle `CASTER` (ordre joueur, caster,
arbitre désigné — son « Prêt » et ses notes de caster), mais `exposesCaster` se
décide pour lui avec le rôle `MATCH_REFEREE` (`casterContactsRole`,
`match-launch-info.ts`) : par la carte, il lit les contacts de ses co-casters
dès que les deux adversaires sont connus, comme l'arbitre désigné sans cast —
rien de plus (`exposes` reste sa borne ; la modale de lancement n'ouvre rien
avant le départ). Seul le rôle `CASTER` est relevé : un joueur reste joueur,
et un arbitre qui joue n'est plus éligible avant le départ
(`keepEligibleReferees`). Un membre du staff qui caste **sans** être l'arbitre
désigné attend le départ, comme tout caster. Dans la modale de lancement, la note
des contacts tus d'un caster renvoie l'arbitre désigné (qu'il caste ou non) à
l'action « Contacts » de la carte, sur la page du tournoi, qui les lui ouvre
déjà (la modale est montée sur toutes les pages : la note dit où la trouver,
menu « Plus d'actions » compris)
(`launchCastersLaterText`, clé `casterContactsAtLaunchOrNow`).
Les deux modales rendent `CasterCard` sur la décision du serveur
(`LaunchCaster.contactsShown`, issu d'`exposesCaster`), jamais recalculée côté
client ; la note ne s'adresse jamais au caster lui-même (`viewerIsCaster`,
`lib/shared/match-launch.ts`). Les fiches des engagées font de même
(`LaunchSide.contactsShown`, issu d'`exposes`, faux pour une fantôme) ; tues, leur note renvoie à
l'action « Contacts » quand elle ouvre déjà quelque chose au lecteur
(`viewer.earlyContacts` : joueur du match, ou arbitre même inscrit comme
caster) — sinon, au seul caster, la note courte (`contactsAtLaunchForCaster`). La modale de lancement d'un match programmé
montre donc aux équipes la note du caster sous celles des engagées, dans leurs
mots (`casterContactsAtLaunch`, « au lancement ») ; la modale « Contacts », ouverte à
tout tournoi, lancement ou non, garde « au départ du match » (`contacts.casterLater`).

Quand la relecture de l'heure de départ remplace la note par les contacts, la
modale « Contacts » (seule, `announceArrival`) l'annonce par une phrase courte
dans une région polie hors flux (`contacts.casterShown`, `<output>` `sr-only`) —
pas les boutons « Copier ». L'annonce ne vient qu'au passage « en attente →
montrés » d'un même caster (`useCasterArrival`, dans `CasterArrivalStatus`, monté
seulement avec `announceArrival` et un caster inscrit) — sans contact, elle le dit
(`contacts.casterShownEmpty` ; à l'écran, `noContact` plutôt que deux « — »,
sauf au caster lui-même) —,
jamais à l'ouverture, et se vide après dix secondes. La modale de lancement
s'en passe : ce passage y coïncide avec son propre statut, déjà annoncé.
Déclaré : `PRIVACY_CHANGES` `2026-10-contacts-du-caster-aux-arbitres`, `/rgpd`,
le registre (T04) et les conditions (v6 retouchée, sans nouvelle version).

Elle ouvre `MatchContactsDialog` (portail `document.body`,
`useDialogBehavior`, `useBackdropDismiss`, `ScrollArea`, focus sur « Fermer »),
qui lit `GET /api/matches/[id]/contacts` et rend les mêmes fiches que la modale
de lancement (`LaunchContactCards` : équipes, hôte, contacts, caster). La
lecture est **celle de la modale** (`loadViewerMatchContacts` →
`readViewerLaunches` de `match-launch-info.ts`) restreinte à un match : mêmes
destinataires (`viewerRole`, éligibilité du caster rejouée), mêmes contacts
(`pickLaunchContacts`, `canViewDiscordTag` / `canViewBattletag`), sans la
fenêtre d'une heure ni le filtre de l'option. Une différence, voulue : pour un
**joueur** du match, les contacts y sortent **dès que les deux adversaires du
match sont connus** — à planifier (décision de l'utilisateur, 2026-10-19),
programmé, en lancement ou lancé —, et plus seulement au lancement : les parties
s'organisent avant l'heure, surtout sans phase de lancement. Le **caster**, lui,
garde la borne de la modale — en lancement ou lancé (`exposesMatchContacts`, lu avec
`viewerPlaysMatch`) — : avant, la route le traite comme un tiers. Symétrie :
les équipes ne reçoivent les contacts **du caster** que le temps du match
(`exposesCaster`) ; avant, la carte montre leurs contacts sans les siens (un
arbitre, lui, les reçoit dès que les adversaires sont connus). Qui
n'est pas partie du match, le caster d'un match pas encore parti (sauf s'il
est aussi arbitre : il lit alors en arbitre, dès que les adversaires sont connus), ou
un match sans contacts (adversaire inconnu, terminé), reçoit `MATCH_CONTACTS_UNAVAILABLE` (404), un seul code :
la réponse ne dit pas qui joue quoi. La carte décide du bouton à l'horloge du
navigateur, le serveur à la sienne : un caster dont l'horloge avance verrait
sinon un refus à l'heure du départ. Ce refus est donc relu **une fois**
(`readMatchContacts`) quand le match n'est pas lancé et que l'heure du serveur
(en-tête `Date` du refus) précède son départ d'au plus 30 s
(`contactsRetryDelay`, `CONTACTS_RETRY_MAX_WAIT_MS`), à l'heure du départ plus
une seconde ; tout autre refus (match terminé, sans heure, tiers) part aussitôt.
Fermer la modale coupe l'attente et la lecture (`AbortSignal`). Ouverte avant
le départ sur un match qui a un caster (`casterContactsPending`, `lib/shared/match-launch.ts`, la règle de la note de `CasterCard`),
ou, pour un lecteur caster, dont l'arbitre désigné a un contact que le départ
lui ouvrira (`refereeContactsPending` : drapeau `LaunchReferee.contactsPending`
posé par le serveur — tag Discord certifié lu par la carte, BattleTag en
Overwatch ; un arbitre sans aucun contact à ouvrir n'arme rien), la modale
relit à l'heure de départ **du serveur** (en-tête `Date` de sa réponse, plus une
seconde ; une réponse « programmé » dont l'en-tête est déjà à l'heure est
relue une seconde plus tard — `casterRereadDelay`), et quand la carte reçoit
une écriture qui touche ce qu'elle montre (lancement forcé, match reprogrammé
ou remis à planifier, caster qui s'inscrit ou se retire, adversaire corrigé,
hôte changé, « Prêt » — empreinte `contactsCardKey`, `rereadOnCardChange`), une
lecture par écriture — sauf le `launched_at` posé après l'heure sur un match que
la lecture disait déjà lancé (tournoi sans phase de lancement) —, jamais à
l'horloge du navigateur : les contacts du
caster remplacent alors sa note d'attente, ou sont de nouveau masqués, pour le
caster du moment. Leur affichage suit la phase **du serveur** à la lecture.
Sans caster, ou pour le caster lui-même (arbitre qui caste), rien n'est relu.
Une relecture qui échoue passagèrement (réseau, 5xx, quota) garde ce qui est
affiché, sans notification, et se retente jusqu'à 3 fois toutes les 10 s
(`shouldRetryReread`, compteur remis à zéro par chaque nouvelle relecture ;
jamais avant l'attente qu'un refus de quota demande, `Retry-After`) ; un échec
passager de la première lecture est retenté de même : la modale reste en
chargement le temps de la première nouvelle tentative, puis notifie l'échec
(« Contacts non affichés ») si elle échoue aussi, les suivantes continuant sans
bruit ; un refus définitif (`isFinalRefusal` : plus partie du
match, déconnecté) retire les contacts affichés. Un refus part en notification ; le corps
reste neutre (« Contacts non affichés », pas « aucun contact »). Chargée à la
demande (`next/dynamic`) : ses textes FR + EN ne pèsent pas sur la page de
tournoi. Sa fermeture fait relire la modale de lancement
(`MATCH_LAUNCH_REFRESH_EVENT`), sauf pour un arbitre, à qui elle ne présente
rien. Dans l'ordre de l'action principale, « Contacts » vient **après** les
gestes d'arbitrage (`PRIMARY_ORDER`). Noms cliquables **dans cette modale
seulement** (`linkNames`) : équipe par `TeamLink`, entrée solo par `PlayerLink`
(son unique contact), contacts et caster par `PlayerLink` ; la modale de
lancement, qui survit à la navigation, garde des noms simples. Elle **ne s'ouvre
pas d'office par-dessus** une autre modale (`anotherModalOpen`), sauf une qui
cède sa place (l'invitation à certifier, qui se ferme) : elle guette sa fermeture par un observateur
du DOM (`watchModalsClosed`, relectures espacées d'une seconde) tant que l'onglet est visible (`useClientPower`), et
« Contacts » demande en plus une relève à sa fermeture. Option éteinte, les
avertissements de la planification par l'arbitrage ont leur variante sans
« Prêt » (`form.referee.warningDirect`, `planning.confirm.consequenceDirect`). Dans la modale de
lancement, un match programmé renvoie au bouton « Contacts » (`contactsAtLaunch`).
Déclaré : `PRIVACY_CHANGES`
`2026-10-contacts-de-match-avant-le-depart`, `/rgpd` et le registre (T04).

## L'état n'est pas un statut

`bg_matches.status` garde ses quatre valeurs (`PENDING → READY →
AWAITING_CONFIRMATION → COMPLETED`). Une douzaine de chemins du moteur écrivent
`READY` ; un statut de plus les aurait tous obligés à choisir entre deux valeurs
pour « jouable ». La phase de lancement se **dérive**, comme l'état d'antenne
d'une diffusion (`matchLaunchPhase`, `lib/shared/match-launch.ts`) :

| Phase | Condition |
|---|---|
| `NONE` | `PENDING`, `COMPLETED`, ou une case vide (exemption) |
| `TO_PLAN` (« À planifier ») | `READY`, **aucune** heure, et le tournoi fait planifier ses matchs par l'arbitrage (`referee_scheduling`, voir `MATCH_PLANNING.md`) |
| `SCHEDULED` (« En attente de départ ») | `READY`, heure de début dans le futur |
| `LOBBY` (« Lancement ») | `READY`, heure atteinte ou absente (option éteinte), `launched_at` vide |
| `LAUNCHED` | `launched_at` posé, ou report déjà en attente (`AWAITING_CONFIRMATION`) |

Le passage `SCHEDULED → LOBBY` ne tient qu'à l'horloge : `useMatchLaunchPhase`
pose un unique `setTimeout` sur l'heure de début, et la modale globale se relit à
la seconde dite. Toutes les autres bascules sont des écritures, que le flux SSE
annonce — la sortie de `TO_PLAN` comprise, qui n'arrive que par la date que
l'arbitrage pose.

**Aucun score avant le lancement**, arbitrage compris : `TO_PLAN` et `SCHEDULED`
ferment la saisie d'un score (`isScoreEntryOpen`, `MATCH_NOT_IN_LAUNCH` → 409
côté arbitrage) ; le forfait reste ouvert. Voir `MATCH_PLANNING.md`.

## Colonnes

`bg_matches` : `host_team_id`, `lobby_opened_at`, `launch_pairing`,
`launched_at`, `team1_ready_at`, `team2_ready_at`. Les casters et leurs
« Prêt » vivent dans `bg_match_casters`, les streams dans `bg_match_streams`
(§ Casters et streams) ; les anciennes colonnes `caster_user_id`,
`caster_ready_at` et `live_url` de `bg_matches` ne sont plus écrites.

- **`launch_pairing` rattache l'état à un appariement** (`"team1:team2"`,
  `launchPairingKey`). Le moteur réécrit parfois les équipes d'un match **sur
  place** — arbre de play-offs d'un Tournoi annuel réparé après une correction,
  créneau d'élimination vidé puis regarni. Sans empreinte, la nouvelle équipe
  héritait du « Prêt » de l'ancienne, et un match lancé d'office sans saisie
  restait lancé pour un appariement qui n'avait jamais été appelé. À la lecture,
  `currentLaunchState` ignore tout état posé pour une autre paire ; à l'écriture,
  `adoptCurrentPairing` l'efface en base avant d'écrire l'empreinte neuve. Le
  caster, lui, reste : il s'est inscrit sur le match, pas sur un appariement.

- `host_team_id` `NULL` = équipe 1 (en Tournoi annuel, phase finale aussi :
  ordre de l'arbre) ; une valeur qui ne désigne plus une des deux engagées (appariement
  corrigé) retombe sur cette même règle (`matchHostTeamId`,
  `lib/shared/match-referee.ts`).
- `lobby_opened_at` est posé à la **première observation** du lancement
  (entretien du tournoi, premier « Prêt », ou lecture de la modale) : c'est
  l'origine du délai de lancement d'office.
- Au déploiement, les matchs déjà jouables — sans horaire ou à l'horaire
  passé, et ceux dont un report attend — sont posés **lancés** : une rencontre
  en cours ne doit pas se voir refuser son score. Un match programmé plus tard
  n'est pas touché et passera par son lancement à l'heure dite. Le remplissage ne
  suit que l'ajout effectif de la colonne (`docs/DATABASE_SCHEMA.md`).

## Qui clique « Prêt »

- **Équipe** : un membre en cours portant `CAPITAINE`, `MANAGER` ou `OWNER`
  (`canDeclareTeamReady`). Les autres joueurs voient la modale et l'attente.
- **Entrée solo** : le joueur lui-même.
- **Caster** : chaque caster inscrit, pour lui-même (`bg_match_casters.ready_at`).
- **Fantôme** : prête d'office — personne ne cliquerait pour elle.
- **Arbitre désigné** : lui-même (`referee_ready_at`, rôle `MATCH_REFEREE`) —
  sans arbitre, rien n'est attendu de plus (`MATCH_REFEREE.md`).

Sans caster inscrit, les deux équipes suffisent ; avec plusieurs, le lancement
attend chacun d'eux (ou le délai d'office). Le « Prêt » se retire tant que
le match n'est pas lancé ; une fois parti, il l'est.

## Échéance du lancement (départ ou forfait)

`maintainMatchLaunches` (appelé par `syncTournamentState` pour tout tournoi en
cours, et par la lecture de la modale) pose `lobby_opened_at`, lance les matchs
dont toutes les parties sont prêtes — deux fantômes le sont d'office — et ceux
dont le délai de 15 minutes (`LAUNCH_AUTO_DELAY_MINUTES`) est écoulé **si leurs
deux engagées sont prêtes** (caster ou arbitre manquant : il part quand même).
Une engagée pas prête à l'échéance perd par forfait, prononcé à part par le
balayage de `launch-forfeit.ts` (`LAUNCH_FORFEIT.md`) ; le match reste en
lancement d'ici là.
`sync-scope.ts` en fait une tâche due (`EXISTS` sur un lancement non ouvert ou
échu), si bien que le balayage passif le rattrape même sans lecteur — jamais un
match à planifier, qui n'a rien à entretenir. La salle du flux SSE se réveille
d'elle-même à l'heure de départ d'un match en attente et à son lancement
d'office (`nextRoomWakeAt`), au lieu d'attendre son filet de cinq minutes.
L'entretien lancé par la lecture de la modale (`maintainIfDue`) rejoue la
transaction d'un tournoi sur interblocage (`retryOnDeadlock`) : la relecture
d'éligibilité verrouille le compte après le match, à l'inverse de la
suppression de compte, et la passe n'est plus perdue jusqu'au balayage suivant.
Chaque candidat est relu sous verrou de sa seule ligne ; le contexte (tournoi,
fantômes) vient de la lecture des candidats, même instantané, tant que la ligne
verrouillée garde ses deux engagées — sinon il est relu (`lockLaunchMatch`,
`known`).

L'ouverture du salon (`lobby_opened_at`) déclenche aussi, après coup, le
**check-in du match** quand il n'a pas d'horaire — avec un horaire, il est
déjà parti 15 minutes avant le coup d'envoi (`MATCH_LOBBY_BRIEF.md`).

## S'inscrire pour caster

Bouton **« 🎙 Caster »** sur la carte d'un match, pour la permission `live`.
Trois conditions de plus que la permission :

- tag Discord **certifié** **et** compte Battle.net **rattaché**
  (`castBlockReason` — refus `CASTER_IDENTITY_REQUIRED` ; en Marvel Rivals, tag
  Discord seul, refus `CASTER_DISCORD_REQUIRED`) : le caster se présente
  aux deux équipes, un tag saisi à la main ne dirait rien de qui l'on invite
  dans son salon. Le bouton reste visible mais annonce ce qui manque, plutôt que
  de mener à un 409 ;
- un joueur du match ne le caste pas (`CASTER_IS_PLAYER`) ; seul **jouer** le
  match ferme le cast (`resolveTeamParty`) : l'arbitre désigné peut le caster ;
  inscrit sans « Prêt », son clic suivant donne les deux. L'inscription se
  fait aussi sur un match aux créneaux encore vides, où rien ne peut être
  vérifié : quand l'appariement arrive et compte l'équipe du caster, son
  inscription est retirée (`adoptCurrentPairing`), et d'ici là le rôle de joueur
  prime partout (`resolveMatchParty`) ;
- **aucun nombre maximal** de casters : le premier ouvre un stream, les suivants
  rejoignent un stream existant (co-cast) ou ouvrent le leur (§ Casters et
  streams). Un caster qui ne remplit plus la condition du cast n'est plus
  « repris » par un nouvel inscrit : le nouveau s'ajoute, et l'ancien est
  retiré par `releaseIneligibleCast` à la prochaine lecture des contacts.
  L'instantané du plateau le tait déjà (`casterWithdrawn`, sur la condition
  relue par la même jointure que son pseudo).

Rien d'autre n'est exigé : tout porteur de `live` peut caster n'importe quel
match non terminé et en recevoir les contacts — droit de diffusion
confié par le staff, exposition déclarée (`PRIVACY_CHANGES`
`2026-09-lancement-des-matchs`, registre T04). La condition vaut **tant que
dure l'inscription**, pas seulement à l'inscription : un caster qui perd `live`,
décertifie son tag, détache Battle.net ou supprime son compte ne reçoit plus
aucun contact. `GET /api/me/match-launches` la rejoue à chaque lecture
(`castEligibilityBlock`, sur les rôles et l'identité **relus en base**) — qu'il
la fasse lui-même ou qu'un joueur du match la fasse : le caster disparaît de la
réponse, et son inscription est ensuite retirée (`releaseIneligibleCast`, sous
verrou et après relecture — un compte redevenu éligible entre-temps garde la
sienne), si bien que le lancement n'attend plus son « Prêt ». Sur un match
**déjà lancé**, rien n'attend plus : l'inscription reste (on ne retire pas un
caster en pleine diffusion pour un tag retouché), seuls ses contacts sont tus. Les deux autres
chemins d'un caster suivent la même règle (`lib/server/tournaments/cast-eligibility.ts`) :
son « Prêt » est refusé avec le motif du blocage (`resolvePartyOrRefusal` → `NOT_CASTER` / `CASTER_IDENTITY_REQUIRED` / `CASTER_DISCORD_REQUIRED`, mêmes statuts que la route `…/caster`) et le
balayage des notifications ne l'appelle plus au départ du match. Voir
`docs/AUTHORIZATION_RULES.md` §4.5.

Le motif voyage dans `TournamentViewerContext.castBlock`, par les deux portes
(flux et lecture REST). L'ancien libellé « ＋ Caster » du bandeau de diffusion,
qui ouvrait la configuration du stream, devient « ＋ Live » (aujourd'hui « Diffuser ce match ») : deux boutons
« Caster » sur la même carte auraient désigné deux gestes différents.

Un compte supprimé (anonymisé) perd son inscription sur les matchs non terminés ;
l'effacement complet la retire de tous ses matchs (`withdrawUserCasts`, matchs
verrouillés en une liste triée, puis la clé étrangère `CASCADE` ; voir
`ACCOUNT_DELETION.md` § Matchs d'un compte supprimé), avec le stream qu'il était seul à tenir — même celui
qui porte le premier lien du match, puisque c'est le lien de sa chaîne.
Dans les deux cas, **chaque lien qu'il a fourni** (`bg_match_streams.link_user_id`,
posé à l'ouverture de son stream, ou dans la configuration du direct par un
compte sans la permission `tournaments` — un caster à la seule permission
`live` —, ou par un membre de l'organisation qui laisse **décochée** « Ce lien est celui de
l'organisation », valeur par défaut : sa propre chaîne) est retiré, matchs joués compris et même d'un stream qu'un co-caster
tient encore : le stream reste à ce co-caster, sans lien. Le lien de
l'organisation (`link_user_id` nul : posé par un membre de l'organisation avec la
case cochée) n'est jamais touché, **même si ce membre caste le
match** : la provenance se *dit* (`MatchLiveSetter.asOrganisation`, champ
`organisationLink` du PUT de la configuration du direct, 403 `STAFF_STREAM_FORBIDDEN` sans la permission
`tournaments` ; jamais dite par un caster, 403 `STAFF_STREAM_FORBIDDEN` sur
`…/caster`, décision D7 du 2026-11-09), elle ne se déduit
plus de l'inscription (décision 48, EF-29). Un réglage du direct
réenregistré avec le même lien ne change pas son fournisseur — sauf quand
**son fournisseur lui-même** le dit désormais de l'organisation (case cochée) :
seul le rattachement tombe (`planStaffStreamUrl`, plan `origin`), le lien ne
partira plus avec son compte ; un autre membre qui coche la case sur ce lien
inchangé est refusé (409 `ORGANISATION_LINK_NOT_PROVIDER`, jamais ignoré derrière
un succès) ; l'inverse passe par un lien neuf. Un lien neuf
prend celui que dit celui qui le pose. Limite : un lien posé avant
`link_user_id` (ancien `live_url`, migré en stream du staff) n'a pas de
fournisseur connu — impossible à retrouver — et reste comme lien de
l'organisation. Les liens posés avant EF-29 par un membre qui castait le match
gardent le fournisseur que l'ancienne règle leur avait donné.

## Casters et streams

Un match a **une liste de streams** (`bg_match_streams` : un lien chacun,
obligatoire pour le stream qu'ouvre un caster, facultatif pour celui de la
configuration du direct) et **une liste de casters** (`bg_match_casters` : un compte, le stream
qu'il tient, son « Prêt »). Code : `lib/server/tournaments/match-casters.ts`.
L'instantané lit les streams puis les casters ; un caster lu sur un stream que
la première lecture n'a pas vu (ouvert entre les deux) fait relire les streams
une fois (`castersOnUnreadStream`), jamais rendu sur un stream absent.

- **S'inscrire** : `POST /api/matches/[id]/caster`, corps `{ streamId }` pour
  rejoindre un stream du match (co-cast), `{ liveUrl }` pour ouvrir le sien —
  le lien est **obligatoire** depuis `CAST_SETTINGS.md` (`STREAM_URL_REQUIRED`,
  400 : un stream sans lien n'apparaissait nulle part), et le corps porte en
  plus les réglages du même geste (`trigger`, `battletag` ; `organisationLink`
  est refusé, 403 `STAFF_STREAM_FORBIDDEN`).
  Les deux cibles à la fois, aucune, un identifiant mal formé ou un lien qui
  n'est pas du texte : `INVALID_CAST_TARGET` (400) ; un stream d'un autre match,
  disparu, ou tu (avant le lancement, aucun de ses casters ne remplit plus la
  condition du cast) : `STREAM_NOT_FOUND` (409) ; un lien hors
  Twitch/YouTube/Kick : `INVALID_STREAM_URL`. Déjà inscrit : rien ne change,
  réglages compris.
- **Interface** : « 🎙 Caster » ouvre toujours `CastClaimDialog` (une seule règle,
  `castClaimChoices`, décide des choix) : sans stream, seul « Ouvrir mon propre
  stream » est offert, où le premier caster peut donner sa chaîne ; sinon elle fait choisir — un bouton radio par stream (ses casters, sa
  plateforme ou « sans lien »), puis « Ouvrir mon propre stream » avec son champ
  de lien. Un co-cast se fait aussi sur un match déjà lancé.
  L'aide du champ dit que le lien est obligatoire et où il paraît ; « ouvrir mon
  propre stream » porte en plus le mode de passage à l'antenne du match et, pour
  la permission `tournaments`, l'origine du lien, et la fenêtre offre le
  BattleTag du cast (Overwatch) quel que soit le choix → `CAST_SETTINGS.md`.
  Seul le stream du staff s'offre sans caster (« Rejoindre le stream du match ») ;
  le stream d'un caster que la lecture tait (retiré d'office avant le lancement)
  n'est pas proposé.
  Un stream choisi qui disparaît pendant que la fenêtre est ouverte n'est pas
  remplacé par un autre : plus rien n'est coché, l'envoi est désarmé, un toast d'erreur (règle des erreurs) et une annonce
  (`aria-live`) le dit et le focus passe au premier choix restant. Le focus
  d'ouverture va à « Annuler » (un Entrée réflexe sur une radio n'inscrit
  personne) ; les casters d'un stream se joignent par `Intl.ListFormat`. Inscrit,
  le focus passe à « Configurer ma diffusion » (sinon « Plus d'actions »).
  Le drapeau qui l'arme se lève avant l'envoi (le flux peut retirer « Caster »
  avant la réponse) et se baisse sur un refus.
  Le retrait par le staff nomme le caster prévenu ; un caster choisi qui part
  pendant le choix ferme la fenêtre par un toast ; les radios sont figées
  (`aria-disabled`) pendant l'envoi. La carte n'offre ce retrait qu'à
  l'arbitrage et sur un **autre** caster : « Ne plus caster » vit dans
  « Configurer ma diffusion » (`CAST_SETTINGS.md`).
- **Se retirer** : `DELETE /api/matches/[id]/caster` retire le lecteur ;
  `?userId=` désigne un autre caster et demande la permission `tournaments` (le staff
  choisit sur la carte, quand le match a plusieurs casters). Refus :
  `INVALID_USER_ID` (400), `NOT_MATCH_CASTER` (403).
  Le caster visé est fixé à l'ouverture de la confirmation (le premier, puis
  le choix) ; s'il part entre-temps, la fenêtre se ferme plutôt que de viser
  un autre caster, qui recevrait l'avis du staff (`useReleaseConfirm`). Le focus
  s'ouvre sur « Annuler » (pas sur les boutons radio : un Entrée réflexe y
  enverrait le formulaire).
  Chaque fiche de caster des modales de lancement et « Contacts » est une
  région nommée « Caster <pseudo> ».
- **Premier lien** : `firstStreamUrlSql` — le lien du staff s'il y en a un (même
  posé après celui d'un caster), à défaut le plus petit stream qui a un lien.
  Avant le lancement, un stream de caster ne compte que si l'un de ses casters
  remplit encore la condition du cast (`castEligibilityBlock` : compte actif,
  tag Discord certifié, Battle.net lié, permission `live`) ; sinon son lien est
  tu partout (carte, bandeau, ticker, annonce #live), comme son caster
  (`casterWithdrawn`). Le stream du staff compte toujours.
  C'est lui que montrent les vues compactes (carte, ticker, annonce #live,
  détection « à l'antenne ») ; le bandeau de diffusion (`MatchLiveStrip`) de la
  carte ne garde que ce premier lien, suivi de « +N » vers la page du match
  (`MATCH_PAGE.md`), qui montre tous les streams avec leurs casters.
- **Stream du staff** (`staff_owned = 1`, `staffStream`) : celui dont la
  configuration du direct règle le lien — le stream marqué, sinon le premier
  stream sans lien (un caster déjà inscrit sans chaîne), qui devient celui du
  staff ; sinon un stream neuf. Le lien qu'un caster a ouvert n'est **jamais**
  écrasé par le staff. « Pas de cast » efface le seul lien du staff, les
  casters gardent le leur.
- **Ménage** (`pruneMatchStreams`, sous verrou, chaque table seule) : un stream
  que plus aucun caster ne tient part, avec son lien — qu'il se retire, soit
  retiré ou que son compte soit effacé —, sauf le stream du staff tant qu'il
  porte un lien (gardé au match). Le lien d'un stream de caster est rattaché à
  qui l'a fourni (`link_user_id`) : la suppression de son compte le retire
  (`withdrawUserCasts`), même quand un co-caster garde le stream.
- **Lancement** : un caster qui ne remplit plus la condition du cast est retiré, avec le
  stream qu'il était seul à tenir, **dans la transaction qui décide du décompte des « Prêt » ou
  du lancement** (`releaseIneligibleCasters` : « Prêt » d'un autre, lancement forcé, entretien) —
  le match n'attend plus un « Prêt » qui ne viendra pas, et un lancement d'office ne rend pas
  publics son pseudo ni le lien de sa chaîne. Un retrait par l'entretien publie avec
  `landingLive` : l'accueil et #live perdent le lien tout de suite, sans attendre leur cache.
  L'entretien verrouille d'abord tous ses candidats (par id croissant), puis relit la condition
  du cast de **tous** leurs casters en une lecture courante (`loadMaintenanceCastBlocks`) — une
  lecture `bg_users` par passe, non plus une par match en lobby.
  Un caster devenu joueur de l'appariement qui arrive se repère en deux lectures pour tous les
  casters du match (`playingUserIds`). Un match déjà lancé garde ses casters. Retirer un
  caster d'un match **joué** est refusé (`MATCH_CAST_CLOSED`, 409, comme l'inscription et les réglages) ; une inscription déjà acquise (double clic) ou un retrait qui ne
  retire rien ne publie rien. L'éligibilité des co-casters se relit, à l'inscription, en une
  lecture courante par lot (`LOCK IN SHARE MODE`).
- **Règle « stream montré »** : `shownStreams` / `firstStreamUrl` (`lib/shared/live-streams.ts`)
  sont lus par l'instantané (`mapMatch`, premier lien tiré des streams — plus de sous-requête par
  match dans `getMatchRows`) et par l'inscription ; l'accueil et l'annonce #live la rejouent en
  SQL (`firstStreamUrlSql`, `CAST_ELIGIBLE_SQL`), un test garde les conditions alignées.
  Montrés : le stream du staff (lien de l'organisation) ; avant le lancement, celui d'un caster
  éligible ; un match lancé ou joué, celui que tient encore un caster, éligible ou non. Le stream
  **orphelin** — que plus aucun caster ne tient — est tu partout, même sur un match joué (D25) :
  sa chaîne ne devient jamais le lien du match (carte, flux, REST, accueil, annonce #live).
- **Verrous** : le verrou du match, pris en première instruction, rend la lecture ordinaire des
  casters et des streams suffisante (`lockLaunchMatch`, `held`) — pas de `FOR UPDATE` sur un
  intervalle vide partagé par les matchs voisins ; l'entretien et l'autogestion d'une manche, qui
  lisent avant le verrou, gardent la lecture verrouillante. `pruneMatchStreams` ne relit pas ce
  que l'appelant tient déjà. `PUT /api/admin/matches/:id/live` applique `canConfigureLive` côté
  serveur (`MATCH_NOT_CASTABLE`, 409) ; déjà marqué, il ne peut plus qu'être démarqué
  (`trigger: null`) — ni son mode ni son lien ne se changent sur un match joué.
- **Interblocages** : inscription, retrait et retrait d'office se rejouent sur
  un interblocage d'InnoDB (`retryOnDeadlock`) ; tout geste qui touche les
  casters verrouille d'abord la ligne du match (`setRefereeScheduling` compris).
- **Contacts** : chaque caster reçoit ceux des équipes, et ceux des autres
  casters du match, le temps du match (`PRIVACY_CHANGES`
  `2026-10-plusieurs-casters-par-match`, registre T04).
- **Lecteur** : la liste voyage dans `TournamentSnapshot` (`match.streams`,
  `match.casters`) par les deux portes ; la vue spectateur masque les comptes
  des casters (identifiants négatifs) et garde les pseudos.
- **Migration** (`RECENT_SCHEMA_CHANGES`, rejouable) : un stream par match qui
  avait un lien ou un caster, le caster posé dessus avec son « Prêt », puis les
  anciennes colonnes remises à `NULL` une fois les deux tables garnies.

## Les contacts présentés

`pickLaunchContacts` choisit, par équipe :

1. un joueur dont le tag Discord **ou** le BattleTag est vérifié passe devant
   tous les autres, **quel que soit le rôle** ;
2. puis le rôle : capitaine, manager, propriétaire, un joueur ;
3. si le premier n'a qu'**une** des deux vérifications, un second joueur porteur
   de l'autre est ajouté — pour avoir à la fois le contact et le profil de jeu ;
4. sans aucune vérification dans le roster, le premier par rôle est présenté
   avec son BattleTag marqué « non vérifié ». Un tag Discord **non certifié**
   n'est jamais montré (`canViewDiscordTag`).

**Hors Overwatch** (Marvel Rivals, décision de l'utilisateur 38, 2026-10-28 ;
`sideContacts`, `match-launch-info.ts`) : le BattleTag ne joint personne. Le
choix lit les candidats sans BattleTag ni Battle.net — seul le tag Discord
certifié fait passer devant, comme `teamHasContact` de l'invitation à
certifier — et le contact sort **sans** les champs `battletag` /
`battletagVerified` (`withGameBattletag`, type `LaunchSideContact`) : la fiche
n'en dessine pas la ligne.

Une fantôme n'a pas de contact. Dans la modale de lancement, un match
`SCHEDULED` n'expose encore rien ; le bouton « Contacts » de la carte, lui,
les expose dès cette phase, et même « À planifier » (voir plus haut).

## Exposition

Les contacts ne sortent que par `GET /api/me/match-launches` et
`GET /api/matches/[id]/contacts`, pour les seules parties du match, et
seulement **en lancement ou lancé** — programmé aussi, pour la seconde : c'est la clause
`sharesMatchLobby` de `canViewDiscordTag` (ajoutée pour l'occasion, après
« non certifié → personne ») et `sharesLiveMatch` de `canViewBattletag`, que
seul ce module établit. Rien n'entre dans `TournamentSnapshot`, diffusé à tous
les abonnés du flux : l'instantané ne porte que les « Prêt », l'hôte et le
**pseudo** du caster, publics comme tout pseudo du site.

Le caster compte parmi les parties : il reçoit le BattleTag **masqué** des
contacts, et les équipes le sien, dans les deux sens **le temps du match
seulement** (`exposesCaster`, lancement ouvert ou lancé) ; avant, la carte
montre aux équipes leurs contacts sans ceux du caster. Tout cela en Overwatch
seulement : hors Overwatch, le BattleTag d'un caster, de l'arbitre désigné
(décision 35) et des contacts des équipes (décision 38) n'est pas envoyé du
tout (`withGameBattletag`). Les arbitres lisent ceux
du caster, comme ceux des équipes, dès que les deux adversaires sont connus
(2026-10-21). Hors de la fenêtre « Contacts », un BattleTag masqué n'est lisible
de personne, arbitres et administrateurs compris (`battletag-visibility.ts`). `docs/AUTHORIZATION_RULES.md` §2.3 l'écrit
comme une ligne à part, distincte de la permission `casting`, qui n'ouvre
rien sur la fiche d'un joueur.

Changement déclaré dans `PRIVACY_CHANGES` (`2026-09-lancement-des-matchs`),
`/rgpd` et le registre des traitements (T04).

## Interface

- **Modale globale** — `components/match-launch/MatchLaunchCenter.tsx`, montée
  par `app/layout.tsx` pour tout compte connecté, chargée à la demande
  (`MatchLaunchCenterLazy`, sans rendu serveur : elle ne montre rien avant sa
  première lecture) ; textes dans l'espace `launchModal` (`launch-text.ts`). Interrogation à 8 s pendant un
  lancement, 30 s pendant un match, 60 s sinon ; suspendue onglet caché
  (`useClientPower().clocks`). Sur la fiche d'un tournoi, elle n'attend pas sa
  relève : le flux signale chaque changement d'une rencontre du lecteur —
  joueur **ou** caster ; lobby, « Prêt », lancement — par
  `MATCH_LAUNCH_REFRESH_EVENT` (`viewerLaunchChanged`,
  `lib/shared/viewer-alerts.ts`), regroupé à 300 ms en une lecture. Une réponse
  plus ancienne que celle déjà affichée est ignorée (numéro de séquence), et un
  changement de cadence ne relance plus de lecture en double. Elle s'ouvre d'office au lancement puis au départ
  (annonce, dix minutes), une fois par phase et par session ; fermée, elle laisse
  une pastille pour la rouvrir. Au-dessus du recrutement (1200), sous les
  changements de confidentialité (1300) — et **elle attend** qu'un choix de
  confidentialité dû soit fait (`launchModalWaits`, signal
  `PRIVACY_CHANGES_ANSWERED_EVENT`) : ouvertes ensemble, la modale de lancement,
  empilée en dernier, prenait le piège de focus sous l'autre. Sur téléphone,
  la barre d'actions (« Prêt », « Page du match » — la page du match,
  `MATCH_PAGE.md` —, « Fermer ») et la
  confirmation restent **au bas** de la modale, hors de la zone qui défile (une
  `ScrollArea` porte en-tête, fiches et notifications) : les fiches contacts la
  poussaient sous la ligne de flottaison. Pas de `position: sticky` — collée,
  la barre masquait l'élément focalisé au clavier, et la compenser par un
  `scroll-padding` faisait défiler la modale à l'ouverture. Le focus d'ouverture va au « Prêt » qui **ouvre la confirmation**
  (`data-autofocus`) — jamais à « Prêt — annuler » ni à un lien : la modale
  s'ouvre d'elle-même, parfois pendant une saisie, et un Entrée égaré ne doit
  rien déclencher. Les noms d'équipe des fiches passent à la ligne au lieu
  d'être rognés.
- **Carte de match** — `MatchLaunchStrip` : « Lancement · N/M prêts », hôte,
  caster ; pour les parties, un bouton qui ouvre la modale
  (`MATCH_LAUNCH_OPEN_EVENT`) ; pour l'arbitrage, « Changer l'équipe hôte » et « Forcer le lancement » (menu « Plus d'actions », `MATCH_CARD_LAYOUT.md`).

## Routes

| Route | Qui | Effet |
|---|---|---|
| `GET /api/me/match-launches` | connecté | matchs du lecteur à présenter (voir coût ci-dessous) — tournois à phase de lancement seulement |
| `GET /api/matches/[id]/contacts` | partie du match | fiches et contacts d'un match aux deux adversaires connus (à planifier, programmé, en lancement ou lancé) |
| `POST /api/matches/[id]/ready` | partie du match | `{ ready }` |
| `POST /api/matches/[id]/caster` | `live` + identité vérifiée | s'inscrire |
| `DELETE /api/matches/[id]/caster` | le caster, ou `tournaments` | se retirer / retirer |
| `POST /api/admin/matches/[id]/launch` | `tournaments` | lancer sans attendre |
| `PUT /api/admin/matches/[id]/host` | `tournaments` | `{ teamId \| null }` |

### Coût de l'interrogation

La modale interroge `GET /api/me/match-launches` toutes les minutes sur chaque
onglet visible d'un compte connecté. Chaque appel faisait trois lectures
(appartenances, entrée solo, matchs candidats), même quand aucun tournoi ne se
jouait sur le site. Désormais :

- **aucun tournoi en cours** → aucune lecture propre au lecteur : le drapeau
  « un tournoi est-il en cours ? » est mutualisé avec les listes de tournois
  (`cachedTournamentList("running-exists")`) et vidé avec elles à chaque
  écriture sur un tournoi — un tournoi qui démarre est donc vu aussitôt. La
  modale ne compte que les tournois qui ont la **phase de lancement**
  (`cachedTournamentList("running-launch-phase-exists")`) : l'option étant
  désactivée par défaut, un tournoi en cours sans elle ne coûte rien de plus ;
  le bouton « Contacts » d'une carte garde le drapeau sans filtre ;
- **tournois en cours, lecteur sans match** — le cas courant → **une** lecture :
  ses équipes sont lues dans la requête des matchs candidats, et ses rôles ne
  sont relus que s'il en a un.

La cadence d'interrogation, elle, n'a pas changé : l'espacer pour les non-engagés
retarderait la modale au moment précis où un tournoi démarre, et l'appel à vide
ne coûte plus qu'une lecture de session.

## Salons vocaux d'équipe

Avec l'option « Salons vocaux d'équipe » (`MATCH_VOICE.md`), le lancement n'en
dépend pas (EF-43, décision du 2026-11-04) : « Prêt », le départ ou le forfait à
l'échéance des 15 min et le lancement forcé se jouent comme dans tout autre tournoi, que les salons
soient pleins ou non ; le site ne compte personne.

## Notes reprises de CLAUDE.md

Texte déplacé tel quel depuis `CLAUDE.md` (allègement du fichier chargé à chaque session).

- **Lancement d'un match — état « LANCEMENT » et trois « Prêt »** (`lib/shared/match-launch.ts` pur + `lib/server/tournaments/match-launch.ts` / `match-launch-info.ts` + `components/match-launch/MatchLaunchCenter.tsx`) : un match jouable ne se joue plus d'emblée. À son heure de début (dès qu'il est jouable s'il n'en a pas), il entre en **lancement** et une **modale s'ouvre sur n'importe quelle page du site** pour les joueurs des deux engagées et le caster inscrit — « Équipe 1 VS Équipe 2 », tournoi, **équipe hôte mise en avant** (`host_team_id`, `NULL` = équipe 1, modifiable par l'arbitrage), contacts d'un ou deux joueurs par équipe et du caster. Chaque partie clique **« Prêt »** (confirmation ; second clic = annulation) : capitaine, manager ou propriétaire pour une équipe, le joueur en individuel, le caster s'il y en a un ; une **fantôme est prête d'office**. Le match est **lancé** quand toutes les parties attendues le sont, quand l'arbitrage le force, ou après 15 min si ses deux engagées sont prêtes — sinon forfait de l'absente, `LAUNCH_FORFEIT.md` (`maintainMatchLaunches`, branché sur `syncTournamentState` et `sync-scope.ts`) ; **avant, les engagés ne reportent aucun score** (`MATCH_NOT_LAUNCHED` → 409). **L'état n'est pas une valeur de `status`** — l'ENUM est écrit par une douzaine de chemins — mais se dérive (`matchLaunchPhase` : `NONE` / `SCHEDULED` / `LOBBY` / `LAUNCHED`) de `READY`, de l'horaire et de `launched_at` ; au déploiement, les matchs déjà jouables sont posés lancés (remplissage lié à l'ajout effectif de la colonne). Choix des contacts (`pickLaunchContacts`) : un joueur vérifié (Discord **ou** BattleTag) passe devant le rôle, puis capitaine > manager > propriétaire > joueur, et un second joueur est ajouté si le premier n'a qu'une des deux vérifications ; un tag Discord non certifié ne sort jamais, un BattleTag non vérifié sort marqué comme tel. Les contacts ne passent **que** par `GET /api/me/match-launches` (clause `sharesMatchLobby` de `canViewDiscordTag`), jamais par l'instantané. **S'inscrire pour caster** (bouton « 🎙 Caster » de la carte, permission `live`) exige un tag Discord certifié **et** un compte Battle.net rattaché (`castBlockReason`, `CASTER_IDENTITY_REQUIRED` → 409) ; le bouton de configuration de diffusion s'appelle désormais « ＋ Live ». Déclaré dans `PRIVACY_CHANGES`. Voir `docs/features/MATCH_LAUNCH.md`.
