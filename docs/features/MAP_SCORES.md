# Scores map par map (codes de replay)

Demande du 2026-10-05 : « pour chaque point, exiger un code de map et un score
de map », en liste verticale bornée par la limite de la manche (BO5 → 5 maps).
« Code de map » = **code de replay** de la partie, texte libre vérifiable par
l'arbitrage.

**Correction de l'utilisateur (même jour), qui borne tout le reste** : le
système de matchs nuls et la mécanique vainqueur / perdant **ne changent pas**
— moteurs, classements, cote, plateaux, sections de manche, notifications.
Seule la **saisie** devient plus précise : des lignes de maps, dont le score du
match se **dérive** et part dans le circuit existant, inchangé. Une map nulle ne
rapporte de point à personne. Aucun état « nul » nouveau, aucun libellé
« Match nul / Non terminé » de plus que ceux qui existent
([MATCH_DRAWS.md](./MATCH_DRAWS.md)).

**Demande du 2026-10-08 — l'ancien système disparaît.** La saisie map par map
est désormais la **seule** : plus aucun score posé à la main, arbitrage compris
(steppers et `ScoreStepper` retirés, routes d'arbitrage refusant un corps
`team1Score` / `team2Score` sans maps en `MAP_LIST_EMPTY`). **Décision de
l'utilisateur** : l'arbitrage peut laisser le code de replay vide
(`requireReplayCode: false`) ; la map s'affiche alors « Pas de code de replay ».
Tous les matchs en production étant saisis map par map, les chemins de lecture
d'un score « d'avant les maps » sont retirés : `mapsMatchStoredScore`,
`dropStaleFinalMaps`, la concordance « au seul score » avec une proposition sans
détail, l'ajout « Ajouter une map » d'une liste vide (`minRows = 0`).

## Plan (écrit avant l'exécution, tenu à jour)

1. Module pur `lib/shared/match-maps.ts` : dérivation du score, plafond de
   lignes, contrôle d'une liste (`checkMapList`), lecture du corps de route.
   Le score dérivé passe par `checkMatchScores` **tel quel**.
2. Table `bg_match_maps` (son `CREATE TABLE IF NOT EXISTS` est sa migration :
   table neuve, rien à rejouer dans `RECENT_SCHEMA_CHANGES` ; la clé unique
   `(match_id, source, map_number)` sert aussi les lectures par match), stockage
   `lib/server/tournaments/match-maps.ts`.
3. Report d'équipe : `POST …/report` prend `{ maps }` ; arbitrage : `maps`
   facultatif sur `PATCH …/scores` et `POST …/resolve`.
4. Instantané commun (flux SSE **et** REST de secours) : `BracketMatch.maps`,
   `MatchScoreReport.maps`.
5. Interface : `MapScoreList` (modale joueur, dialogue d'arbitrage),
   `MatchMapDetails` (carte de match : le bouton résumé seul, la modale
   `MapDetailsDialog` chargée au clic par `dynamic()` — son CSS et ses crochets
   ne partent pas avec la page), `MapResultList` (liste partagée).
6. RGPD (codes de replay), seed, tests.

## Règles

### Score dérivé

Une map gagnée vaut **un point** au camp qui l'emporte (score de map plus haut),
une map nulle (scores égaux) n'en vaut à personne. Le couple obtenu est écrit
dans `bg_matches.team1_score` / `team2_score` exactement comme un score saisi
d'un bloc avant cette fonctionnalité : `checkMatchScores`, `matchWinnerSide`,
`finalizeMatch`, les rejeux de classement et la cote ne voient aucune
différence. Si le score dérivé est refusé ou traité d'une certaine façon par les
règles actuelles (2-2 en BO5 sans égalités → `SCORE_BELOW_MATCH_FORMAT`, 1-1 en
score libre → `DRAW_NOT_ALLOWED`, 2-2 en qualification du Tournoi annuel → nul existant),
c'est ce comportement qui s'applique.

### Combien de lignes (BO / FT → maps)

`matchMaxMaps(format)` (`MATCH_FORMAT.md`) borne les maps **décisives** :
`2 × objectif − 1`, soit 5 pour BO5 comme pour FT3. Le plafond de **lignes**
(`mapListLimit`) en découle :

| Format | Lignes au plus |
|---|---|
| Égalités ouvertes (sans tiebreaker) | `matchMaxMaps` — la map nulle consomme une map du BO |
| Vainqueur exigé | `matchMaxMaps + 2` — la map nulle se rejoue (`DRAWN_MAP_REPLAY_ALLOWANCE`) |
| Score libre | 9 (`FREE_FORMAT_MAP_LIMIT`) |

**Décision de l'utilisateur (2026-10-06)** : la marge de deux maps nulles
rejouées sur un format qui exige un vainqueur est gardée comme marge de sécurité
(le cas ne devrait pas se produire) ; au-delà, l'arbitrage pose le score à la
main.

**Décision de l'utilisateur (2026-10-06)** : là où les égalités sont ouvertes,
une map nulle **consomme** une map du BO. Un match clos sans vainqueur doit donc
avoir joué toutes ses maps : un 2-2 en BO5 n'est accepté qu'avec une cinquième
map nulle, sinon `MAP_LIST_INCOMPLETE` (contrôle décisif seulement — un
enregistrement intermédiaire de l'arbitrage reste libre).

**Map de départage** (`ROUND_MAPS.md`) : sur un tour de play-offs à format défini
(tout BO / FT, égalités toujours fermées en play-offs), la première ligne jouée
au-delà des N maps régulières (N = `matchMaxMaps`) alors que la série est à
égalité à une map de l'objectif (1-1 en BO 3, 2-2 en BO 5) est libellée « Map de
départage : {nom} » (`tiebreakRowIndex`). Ce n'est qu'un libellé : les plafonds
(la ligne N + 1 tient dans `DRAWN_MAP_REPLAY_ALLOWANCE`) et le score dérivé
ci-dessus ne changent pas, le vainqueur doit toujours atteindre l'objectif.

Une ligne après la fin acquise (un camp a atteint l'objectif, ou toutes les maps
d'un BO sans tiebreaker sont jouées) est refusée (`MAP_AFTER_DECISION`) : elle
n'a pas eu lieu. L'affichage progressif n'ouvre plus de ligne à ce moment-là.

### Codes de replay

Normalisés (espaces retirés, majuscules), uniques dans un match. Obligatoires
pour un engagé ; **facultatifs pour l'arbitrage** (`MapEntryRules`,
`requireReplayCode: false` dans `checkMapList`, `isMapComplete`,
`progressiveMapRows`) — un code vide est stocké `''` (`replay_code` reste
`NOT NULL`, aucun changement de schéma), un code saisi suit le motif et
l'unicité.

| Jeu | Motif |
|---|---|
| Overwatch (`OW`) | 6 caractères alphanumériques (`^[A-Z0-9]{6}$`) |
| Marvel Rivals (`MR`), jeu inconnu | permissif : `^[A-Z0-9-]{4,32}$` — aucun format public documenté |

Le jeu se lit avec le format, dans la même requête
(`loadTournamentMatchRules`, `lib/server/tournaments/repository.ts`).

### Refus (400, code seul)

| Code | Cause |
|---|---|
| `MAP_LIST_EMPTY` | report ou saisie d'arbitrage sans map (y compris les anciens corps `myScore` / `opponentScore` et `team1Score` / `team2Score`) |
| `INVALID_MAPS` | corps mal formé |
| `MAP_COUNT_EXCEEDED` | plus de lignes que le plafond |
| `MAP_REPLAY_CODE_REQUIRED` / `_INVALID` / `_DUPLICATE` | code manquant, hors motif, en double |
| `MAP_SCORE_INVALID` | score de map non entier, négatif ou > 99 |
| `MAP_POINTS_INVALID` | format Duel / Arcade : carte où le vainqueur n'a pas exactement N points ou l'autre en a N ou plus (`DUEL_ARCADE.md`) |
| `MAP_AFTER_DECISION` | map après la fin acquise |
| `MAP_LIST_INCOMPLETE` | égalités ouvertes : match sans vainqueur clos avant d'avoir joué toutes ses maps |
| `SCORE_EXCEEDS_MATCH_FORMAT`, `SCORE_BELOW_MATCH_FORMAT`, `DRAW_NOT_ALLOWED` | score dérivé refusé par les règles existantes |

L'interface rejoue le même contrôle avant l'envoi et rattache le refus à son
champ (`useFieldErrors`, `FieldErrorText`), en plus de la notification ; un
refus du serveur, qui ne rend qu'un code, retrouve son champ par le même calcul.

## Données

```sql
bg_match_maps (
  match_id, source ENUM('TEAM1','TEAM2','FINAL'), map_number,
  replay_code VARCHAR(32), team1_score, team2_score,
  submitted_by_user_id NULL (ON DELETE SET NULL), submitted_at
)
```

- `TEAM1` / `TEAM2` : la proposition de chaque engagée, à côté de ses colonnes
  `teamN_report_*` — et effacée **avec** elles (`clearMapSets`) : clôture
  (`finalizeMatch`, après promotion de celle qui fait foi) ; un abandon en
  Ronde suisse / Tournoi annuel et un retour en arrière emportent aussi `FINAL`. Un code n'est
  gardé qu'avec le résultat qu'il documente.
- Lectures **verrouillantes** (`FOR UPDATE`, table seule) avant d'effacer et
  pour comparer deux propositions : une lecture cohérente verrait l'instantané
  pris avant le verrou du match et manquerait la proposition qu'un report
  concurrent vient de valider (clé unique heurtée, ou désaccord pris à tort). Sur un intervalle vide, elles posent un verrou
  d'intervalle : deux reports simultanés sur des matchs voisins peuvent
  s'interbloquer, et `reportMatchScorePublic` rejoue alors la transaction
  annulée (3 essais), comme les deux écritures d'arbitrage et le forfait déclaré
  par une engagée (`retryOnDeadlock`). Le cas courant n'en pose plus : au
  **premier** report d'une engagée (ses colonnes de report vides sur la ligne du
  match verrouillée), ses lignes n'existent pas — `replaceMatchMaps(…,
  { knownEmpty: true })` insère sans lecture verrouillante (verrous d'intention
  d'insertion, compatibles entre eux), en `ON DUPLICATE KEY UPDATE` pour qu'un
  reste éventuel n'aboutisse pas en 500. Retirer une map rend le focus à la ligne
  suivante (ou au code de la ligne vierge qui la remplace).
  Les chemins qui ne rejouent pas leur transaction (clôture d'un match,
  abandons, retour en arrière, entretien des reports expirés) lisent **sans
  verrou** avant d'effacer (`clearMapSets`) ; l'entretien verrouille et relit
  d'abord le match (`stillSingleReport` : statut et reports relus sous verrou, scores du report relu), ce qui ferme la double
  clôture d'un même report expiré.
- `FINAL` : le détail retenu. Promu depuis la proposition qui fait foi (accord
  des deux engagées — celle qui confirme —, ou report seul à l'échéance), ou
  écrit par l'arbitrage. Un forfait l'efface toujours (arbitrage ou engagée :
  son score plein pourrait sinon coïncider avec un détail noté plus tôt) ; une
  saisie d'arbitrage le remplace par ses maps ; un tour d'arbre final du Tournoi annuel
  réécrit sur place (`writePlayoffRound`, résultat remis à zéro) l'efface — le
  détail n'est plus filtré sur le score à l'affichage, il doit donc partir avec
  le résultat qu'il documente.
- Le dialogue d'arbitrage compte les maps dans « saisie en cours » : corriger
  un code ou ajouter une map nulle, qui ne changent pas le score, n'est pas
  écrasé par une proposition arrivée par le flux.
- Scores toujours dans l'orientation du plateau ; les rejeux ne lisent jamais
  cette table.

### Circuit inchangé

Deux reports concordent quand le score dérivé **et** le détail concordent
(codes normalisés, scores de map) : deux 2-1 aux codes différents ne décrivent
pas la même série, et les codes sont ce que l'arbitrage vérifie. Un désaccord
sur les maps suit le chemin de tout désaccord (arbitrage alerté) — la mécanique
vainqueur / perdant ne change pas. Une proposition sans maps ne concorde avec
rien (`reportsConcord`, `PROPOSAL_STALE` à la confirmation). La modale de l'adversaire s'ouvre sur la proposition
(maps comprises) : confirmer d'un clic renvoie le même détail. Corriger un code
à score égal reste une nouvelle proposition (le bouton ne se bloque pas sur
« déjà envoyé »). **Décision de l'utilisateur (2026-10-06)** : un désaccord sur
les maps à score égal est un conflit, tranché par l'arbitrage — on ne clôt pas
sur le seul score.

### « Confirmer » la proposition adverse (demande du 2026-10-06)

La seconde équipe ne ressaisit rien :

- **Pré-remplissage.** La modale s'ouvre sur la proposition adverse : chaque
  ligne reprend son code de replay et son score de map
  (`playerReportInitialMaps` sur le match complété par `withProposalMaps`).
- **« Confirmer le score »** (action principale, `confirmsAsIs` ; pas « Confirmer »
  seul, que le forfait déclaré emploie aussi) : visible tant que les
  lignes sont celles de l'adversaire, à l'identique. Le corps porte
  `confirm: { reportedAt }` — l'instant de dépôt lu dans la modale — et passe
  par **le même chemin** que tout report (`reportMatchScore`, mêmes contrôles,
  même concordance, même `finalizeMatch`) : vainqueur, perdant et nul ne
  changent en rien.
- **Retouche = contre-proposition.** Dès qu'un champ change, le bouton redevient
  « Envoyer le score » et l'envoi suit le désaccord ordinaire (arbitrage alerté).
- **Péremption.** Le serveur relit le report adverse sous le verrou du match :
  autre instant de dépôt, report retiré ou expiré, ou maps qui ne sont plus
  celles envoyées → `409 PROPOSAL_STALE`, rien d'écrit. La modale se réaligne
  sur la version à jour : apportée par le flux quand il est ouvert (l'écriture
  qui a causé le refus y passe, contexte du lecteur compris), relue en REST
  seulement flux coupé (`refreshUnlessLive`) — de même pour un litige verrouillé
  ou un match déjà clos. Le détail map par map, que le flux ne porte jamais, se
  relit dans tous les cas par la route légère du match s'il manque encore
  (`reload` de `useProposalMaps`) : des relectures épuisées ne laissent pas le
  joueur renvoyer en vain les mêmes maps.
- **Détail introuvable** (resté illisible après trois relectures) : la modale
  s'ouvre vide et la phrase d'état dit d'actualiser la page pour confirmer, au
  lieu de « Confirme-le » ; un score saisi à la place est une contre-proposition.
  Tant que le détail est **en lecture** (proposition arrivée par le flux), la
  phrase le dit, pour que le joueur ne ressaisisse pas ce qui va pré-remplir le
  formulaire.
- **Détail adverse à part** : en désaccord, et aussi quand une proposition
  adverse arrive **pendant** une saisie (le formulaire ne la reprend pas) — pas
  dès qu'une retouche écarte le formulaire du pré-remplissage, le bloc ferait
  sauter le champ saisi.
- **Champs de map** : emblème de l'engagé devant chaque nom de colonne, pavé
  numérique (`inputMode="numeric"`), état désactivé par les couleurs ;
  `Entrée` dans un champ de map ne soumet pas le formulaire.
- **Code de replay** saisi brut (majuscules par la CSS, normalisé à la
  validation et au serveur) : le curseur reste en place pendant une correction.

### Proposition adverse arrivée pendant la saisie (demande du 2026-11-12)

Cas visé : l'équipe B remplit la modale quand l'équipe A envoie sa déclaration.

**Avant ce lot.** La modale de B se réalignait déjà sur le flux : tant que B
n'avait rien touché, la proposition de A remplissait les champs ; une saisie
commencée n'était jamais écrasée, et le détail de A s'affichait à part. Mais un
envoi de B après celui de A clôt le match si scores **et** maps concordent, et
**ouvre un litige** à la moindre différence (arbitre alerté, saisie
verrouillée, `SCORE_DISPUTE_LOCK.md`) — y compris quand la modale de B, ouverte
avant le report de A et privée de flux (hors ligne, veille), ne l'avait jamais
montré.

**Maintenant.**

- **Temps réel, deux portes.** La modale lit le match rafraîchi par le flux SSE
  (`TournamentSnapshot`, ou la lecture REST de secours) et le détail par
  `TournamentViewerContext.matchProposals` / `useProposalMaps` : la même
  arrivée, quelle que soit la porte. Une saisie commencée n'est jamais
  écrasée ; l'arrivée est notée (`arrivedDuringEntry`).
- **Saisie identique** : bandeau « L'équipe adverse a déclaré le même score. »,
  le bouton principal devient « Confirmer le score » (corps
  `confirm: { reportedAt }`, `PROPOSAL_STALE` géré). Rien ne se clôt d'office.
- **Saisie différente** (détail adverse connu) : la liste des différences map
  par map (`mapListDifferences` : vainqueur, score, code de replay, map absente
  d'un côté — mêmes règles que `sameMapLists`), un « i » qui explique le choix,
  et « Confirmer la déclaration adverse » — qui envoie ses maps telles quelles
  d'un clic, **sans toucher la saisie** (refusé, l'envoi laisse la version du
  lecteur intacte). Ce bouton s'offre aussi pour une saisie
  encore incomplète (`entryComparison`).
- **Maintenir sa version** : « Envoyer le score » ouvre une confirmation
  (`ConfirmActionDialog` : litige, saisie verrouillée, arbitre alerté), puis
  l'envoi passe par le chemin ordinaire du désaccord.
- **Modale périmée — contrat serveur.** Tout envoi simple — litige confirmé
  compris, même règle (`seenOpponentReportAt()`, `lib/shared/player-score-report.ts`)
  — porte `seenOpponentReportAt` : l'instant de dépôt de la déclaration adverse
  que la modale montrait, quand la saisie s'y est vraiment comparée (détail
  connu, `opponentDetailKnown()`, ou **score** déjà différent). `null` sinon :
  aucune déclaration, ou un score identique au détail pas encore lu — qui ne
  vaut pas « vue » ; le refus relit la vue REST, détail compris
  (`matchProposals`). **Absent vaut `null`** ; un report sans instant se lit
  `""` des deux côtés (et compte comme report : ses maps sont effacées avant
  les nouvelles). Sous le verrou du
  match (table seule, première lecture verrouillante — MariaDB),
  `assertOpponentReportSeen` compare avec le report adverse en base : même
  dépôt, ou aucun report adverse → chemin ordinaire ; autre dépôt et version
  **concordante** → le match se clôt (rien à craindre, détail adverse déjà lu
  réutilisé par `reportsConcord`) ; autre dépôt et version **différente** →
  `409 PROPOSAL_ARRIVED`, rien d'écrit — sauf report adverse **sans détail**
  (déposé avant les scores map par map) : rien n'a jamais été à montrer, le
  refus bouclerait ; l'envoi suit le chemin ordinaire (`reportsConcord`).
  La modale relit alors le contexte du
  lecteur et montre la comparaison ; « maintenir » renvoie cette fois le bon
  dépôt et ouvre le litige. « Confirmer » (`confirm`) garde sa propre garde
  (`PROPOSAL_STALE`) et ignore ce champ. Un appel interne sans ce paramètre
  (`undefined`) n'est pas contrôlé.
- **Un dépôt, un instant.** `teamN_reported_at` est à la seconde : chaque
  report s'écrit `GREATEST(NOW(), ancien + 1 s)` (`reportedAtAssignment`), si
  bien qu'une retouche dans la même seconde change quand même l'instant que
  les deux gardes comparent. L'avance sur l'horloge reste bornée (une seconde
  par retouche dans la même seconde, recalée sur `NOW()` ensuite ; vingt
  reports par minute et par compte au plus, `SCORE_REPORT_WRITE_RULE`, refus
  compris → `429`) et aucun
  délai n'en dépend (échéances calculées depuis `NOW()`).
- **Réponse.** `200 { success, completed }` : `completed` dit que l'envoi a
  clos le match (versions concordantes) — la modale annonce alors « score
  confirmé », pas « en attente de l'adversaire » (`reportClosedMatch()` : seul
  `completed: true` compte).

**Lisibilité de la saisie.** Le compteur « Maps jouées (n/N) » annonce le format
(BO3 → 3) ; les maps nulles rejouables au-delà sont dites dans l'aide et ne
l'avancent que lorsqu'elles servent. La liste passe sur deux lignes selon **sa
propre largeur** (requête de conteneur, 560 px), pour que le code de replay
reste lisible dans la modale. Côté arbitrage, un bouton laissé actionnable sur
une map refusée affiche ce refus en infobulle (`mapsRefused` porte le motif).

**Qui voit le détail d'une proposition.** Jamais l'instantané diffusé : les
propositions y gardent `maps: []`. Le détail voyage dans
`TournamentViewerContext.matchProposals`, calculé par `loadViewerProposals`
dans `getTournamentViewerContext` — porte commune du **flux SSE** et de la
**lecture REST de secours** —, pour les seuls matchs de l'engagé du lecteur
**s'il mène le match** (`canCreateReportsForTeamIds` : capitaine, manager,
propriétaire, ou le joueur en individuel), et pour l'arbitrage (permission
`tournaments`, qui en a besoin pour trancher un désaccord). Une requête au plus,
aucune quand rien n'attend. Le contexte du lecteur n'arrivant qu'à la connexion
au flux, une proposition déposée depuis se repère à son `reportedAt` (porté par
l'instantané) et déclenche une relecture du **seul** match
(`GET /api/tournaments/[id]/matches/[matchId]/proposals`, `useProposalMaps`,
`proposalsNeedRefresh`) — mêmes conditions que la lecture REST du détail, même
règle de lecture (`getViewerMatchProposals`, qui partage `viewerProposalScope`
avec le contexte du lecteur), au plus trois essais : chacun part **après** la
réponse du précédent (jamais deux lectures en vol sur un serveur lent), 4 s plus
tard, ou au `Retry-After` d'un 429 s'il est plus long (`proposalRetryDelayMs`) ;
un 4xx hors 429 arrête les essais, comme toute réponse lue — même une
proposition plus récente que l'instantané, dont la diffusion relancera la
lecture. Les essais finis sans détail, l'attente se lève (`detailPending`) :
les dialogues de score rendent la main (« proposition sans détail ») au lieu
de garder leurs boutons figés jusqu'au prochain report. Engagés,
statut et reports du match y sont **relus avec les maps**, en une instruction
(`loadFreshMatchProposals`, `bg_matches` joint à `bg_match_maps` — jointure
limitée aux matchs des engagés du lecteur, aucune map pour un lecteur étranger
au match, qui ne fait remonter que la ligne du match) : l'instantané
en cache peut précéder un report, un retrait ou un changement d'engagé
(correction d'arbitrage). La règle de lecture se juge sur cet état relu — une
équipe sortie du match n'en lit plus les propositions, un report déposé depuis
l'instantané est servi avec sa date. La route a son propre plafond (`MATCH_PROPOSALS_READ_RULE`, 60 par minute et
par compte), distinct de la lecture REST du détail, que ses relectures
n'entament donc pas. Toute la relecture tient **une** place du
pool : visibilité du tournoi (sa seule ligne, `participant_type` et
`start_visibility_at` — ni l'instantané, rebâti à chaque relecture sur un cache
vidé par les scores, ni l'agrégat des inscrites de la carte), engagé du lecteur
(équipe active ou entrée solo) puis match et maps ; un lecteur sans engagé ne
lit pas le match. Le match se lit par son id **et** son tournoi, sans passer par
l'instantané : une manche posée depuis s'y lit déjà. Elle relisait le tournoi
entier (instantané et contexte du lecteur) pour les maps d'un match. Une
réponse `proposals: null` (rien de lisible sur l'état relu) arrête les essais :
c'est une réponse, pas un échec. Une panne de la lecture rend un code seul :
`409 CONCURRENT_UPDATE_RETRY` pour une contention, reconnue par le code de
l'erreur (`isContentionError`, l'erreur gardée au journal), `500 INTERNAL_ERROR`
sinon — jamais le 500 nu de Next.
La réponse ne complète un côté que si elle décrit la proposition affichée
(`mergeMatchProposals`) : une réponse en retard n'écrase rien, et le contexte
qui décrit déjà ce report l'emporte (relu après un rafraîchissement complet, il
est plus récent qu'une relecture du même instant).

Un forfait n'affiche jamais de détail, quel que soit le chemin qui l'a posé
(arbitrage, abandon en Ronde suisse / Tournoi annuel) : `attachMatchMaps`
le tait.

### Affichage

- `attachMatchMaps` pose le détail **retenu ou noté par l'arbitrage** (une sauvegarde
  « Enregistrer » en cours de série est publique, comme son score) sur l'instantané commun : **une
  seule porte de données**, servie à l'identique par le flux SSE et par le REST
  de secours (le détail des propositions, lui, passe par le contexte du
  lecteur — voir ci-dessus).
  Le détail retenu s'affiche tel quel, sauf sur un forfait.
- **Match sur une seule carte** (BO1 / FT1, tout format, Duel ou non) : l'arbre,
  la carte du match (`/suivre` compris) et l'en-tête de la page du match
  montrent le **score de la carte** (5–3), pas celui du match (1–0).
  `singleMapDisplayScore` (`lib/shared/map-points.ts`) le pose en
  `BracketMatch.displayScore` dans l'instantané commun (`attachDisplayScores`,
  flux SSE et REST de secours), lu par `matchSideViews`. Rien sans détail d'une
  seule carte (vainqueur seul, carte nulle rejouée), ni sur un forfait : 1–0
  reste affiché. **Affichage seul** — `team1Score` / `team2Score` restent les
  cartes gagnées, que comptent Suisse, Tournoi annuel, classements et
  départages. La carte de l'accueil ne montre jamais de match joué.
- Carte de match : bouton « Détail des maps (N) » qui ouvre une **modale** (un volet déplié dans la carte grandissait chaque créneau de l'arbre), score de chaque map et code
  copiable — « Pas de code de replay » (sans bouton de copie) pour une map
  posée sans code par l'arbitrage. **Décision de l'utilisateur (2026-10-06)** : les codes retenus
  (`FINAL`) ou enregistrés par l'arbitrage sont visibles de tout membre connecté
  (les pages de tournoi exigent une session), pour qu'un match diffusé en direct
  et un match qui ne l'est pas offrent les mêmes informations ; les propositions
  en attente restent réservées aux deux équipes et à l'arbitrage.
- Format Duel / Arcade (`DUEL_ARCADE.md`) : `BracketMatch.mapPointTarget` porte le N
  effectif ; le bouton de détail montre alors les points (« Points : 5–3 ») et la
  modale rappelle « Premier à N points ». La concordance des propositions
  compare déjà les points de chaque carte.
- Discord : aucun code n'y part. Si un jour un code y est cité, il passe par
  `discordInline` (`UNTRUSTED_NAMES.md`).

## Saisie

- **Engagé** (`PlayerScoreDialog`) : une
  ligne par map (« Map N », ou « Map N : <nom> » quand la carte de la manche
  est connue — `matchMapNames` de `round-maps.ts`, cartes imposées ou première
  carte, noms par `visibleText` ; même libellé dans `AdminScoreDialog` —, code, score de chaque équipe en `<NumberInput>`,
  retrait), score du match dérivé en direct.
- **Lignes progressives** (demande du 2026-10-06, `progressiveMapRows`) : la
  modale s'ouvre sur **une** ligne vierge. Quand la dernière ligne est complète
  (code valable et deux scores valables), la suivante n'apparaît que si le match
  n'est pas acquis selon le format — même dérivation que le serveur (map gagnée
  = 1 point, map nulle = rien, objectif FT/BO, égalités ouvertes) — et sous le
  plafond `mapListLimit` (maps nulles rejouées comprises). FT2 : 2-0 → deux
  lignes ; 1-1 → une troisième. BO5 : arrêt à 3-0 ; à égalités ouvertes, 2-2
  ouvre la cinquième (la map nulle consomme une map du BO). Une retouche qui
  tranche plus tôt retire les lignes **vierges** de fin ; une ligne renseignée
  reste et la validation la refuse sur son champ (`MAP_AFTER_DECISION`) — rien
  ne se perd en silence. Ce qui se valide et part en retire la ligne vierge de
  fin (`trimTrailingBlankMaps`, jamais la seule ligne). Une ligne ajoutée
  s'annonce poliment (`aria-live`) sans déplacer le focus — seulement quand
  l'affichage progressif l'ajoute, pas sur une liste reçue déjà remplie. Une
  ligne vierge n'a pas de « Retirer » (elle reviendrait aussitôt), et le
  compteur « Maps jouées » ne la compte pas (ni le « Score du match », absent
  tant qu'aucune map n'est renseignée). Un refus qui dit qu'il manque des maps
  (score incomplet, match inachevé) désigne le code de la ligne ouverte
  (`refusalFieldOnRows`), pas le score de la dernière map jouée. En confirmation,
  la modale montre exactement les lignes adverses, puis le même comportement si
  l'engagé les retouche. L'arbitrage partage la liste (`MapScoreList`) et le
  même comportement (une ligne vierge d'emblée), code de replay facultatif
  (`replayCodeOptional` : « Code de replay (facultatif) », aide qui le dit).
- **Arbitrage** (`AdminScoreDialog`) : la même liste, seule saisie du score
  (plus de steppers ni de score à la main — 2026-10-08) ; sans map renseignée,
  les deux actions sur un score sont refusées (« Saisis au moins une map
  jouée »). La confirmation de correction d'un résultat validé (#381) est inchangée.
  En désaccord (deux propositions), le dialogue montre le détail des deux,
  codes de replay compris (`MapResultList`). Tant que le détail de la
  proposition est en lecture (`proposalsNeedRefresh`, formulaire sans map ni
  forfait), « Enregistrer » et « Valider » attendent, avec une phrase visible :
  le détail va pré-remplir la liste, l'arbitre n'a pas à le ressaisir. Une seule phrase sous les boutons, dans l'ordre de
  l'infobulle : détail en lecture, map refusée (une fois une map renseignée),
  puis blocage du score. Sous un forfait ou une saisie fermée, la liste masquée ne refuse plus rien
  (ses maps ne partent pas) ; un refus qui désigne une ligne vierge ajoutée
  n'affiche aucune phrase (`refusalOnTouchedRow`, les deux modales), et toute
  saisie dans la liste lève les refus affichés. Un refus de map ne rouvre
  jamais un bouton fermé pour une autre raison (résultat déjà tranché, double
  forfait, saisie fermée) : c'est cette raison qui s'affiche.
  Les champs d'une ligne s'alignent en haut : une erreur sous un champ n'allonge
  que sa colonne. Sur un résultat déjà validé, une map refusée se désigne
  **avant** la confirmation de correction, qui couvrirait sinon le champ.

## RGPD

Un code de replay mène aux identifiants de jeu des joueurs présents (BattleTag
masqué sur le site compris) : traité comme donnée personnelle. Une correction
d'arbitrage remplace le détail retenu par le sien ; un code omis par l'arbitrage
n'est pas collecté (précisé sur `/rgpd`, au registre et dans l'entrée
`2026-10-code-replay-facultatif-arbitrage` de `PRIVACY_CHANGES`, 2026-10-08) ;
l'export RGPD rend les maps saisies par le titulaire
(`mapEntries`, `lib/server/match-map-entries.ts`). La suppression d'un compte
délie la saisie mais garde les codes (la partie est conservée par l'éditeur du
jeu) — dit sur `/rgpd`, dans l'entrée `PRIVACY_CHANGES` (datée du 2026-10-06,
jour de mise en ligne) et au registre. Entrée `2026-10-scores-map-par-map` en fin de
`PRIVACY_CHANGES`, paragraphe sur `/rgpd` (section 03), catégorie et durée
ajoutées à la fiche T03 du registre (`REGISTER_UPDATED_AT` avancé).
Depuis la décision D74 (`SHARE_EMBEDS.md`), le code de replay d'une map **jouée
et retenue** est public : page sans compte `/suivre/`, aperçu d'un lien de
match partagé (image et description). Jamais avant la saisie ; une proposition
en attente reste aux membres. Déclaré sur `/rgpd`, au registre (T03) et dans
l'entrée `2026-11-apercus-partage-codes-replay` de `PRIVACY_CHANGES`.

## Seed

`mapDetails: true` (`lib/server/seed/cases.ts`) sur « Live Auto » (OW) et
« Tournoi Annuel Égalités » : détail retenu sur les matchs joués, une map nulle
rejouée un match sur trois (`applyMatchMapDetails`).

## Fichiers

| Rôle | Fichier |
|---|---|
| Règles pures | `lib/shared/match-maps.ts` |
| Stockage | `lib/server/tournaments/match-maps.ts`, `lib/server/database/schema/tournaments.ts` |
| Report / expiration | `lib/server/tournaments/scoring.ts`, `finalization.ts` |
| Arbitrage | `lib/server/tournaments/admin.ts`, `lib/shared/admin-score-body.ts` |
| Instantané | `lib/server/tournaments/_internal.ts` (`attachMatchMaps`), `snapshot.ts` |
| Interface | `_components/MapScoreList.tsx`, `MatchMapDetails.tsx`, `MapDetailsDialog.tsx`, `MapResultList.tsx`, `PlayerScoreDialog.tsx`, `AdminScoreDialog.tsx`, `_hooks/useScoreForm.ts`, `_hooks/useProposalMaps.ts` |
| Relecture d'un match | `app/api/tournaments/[id]/matches/[matchId]/proposals/route.ts`, `getViewerMatchProposals` (`tournaments/index.ts`) |

### Accessibilité de la comparaison

L'arrivée est annoncée dans une région `aria-live="polite"` **toujours montée**
(`ArrivalStatus`, vide puis remplie : un bandeau monté déjà rempli n'est pas lu),
sans toucher au focus. La zone de comparaison est un `<fieldset>` nommé par son
titre (qui dit les écarts, ou la déclaration adverse quand aucun écart n'est
montré) ; « Confirmer la déclaration adverse » s'y rattache et prend
`aria-busy` / « Envoi… » en vol. Chaque écart tient sur deux lignes (map et nature
de l'écart, puis les deux versions) ; la confirmation du litige rappelle ces
écarts. Même vocabulaire partout : « Envoyer le score ».

## Tests

`tests/lib/shared/match-maps.test.ts`, `tests/lib/server/match-maps.test.ts`,
`tests/app/api/admin/map-scores-routes.test.ts`,
`tests/app/api/tournaments/report-score.test.ts`,
`tests/app/api/tournaments/match-proposals.test.ts`, `tests/tournois/viewer-match-proposals.test.ts`,
`tests/tournois/proposal-maps-hook.test.ts`,
`tests/lib/server/match-format-report.test.ts`, `score-report-stalled.test.ts`,
`tournaments-service.matches.test.ts` (dont `PROPOSAL_ARRIVED`) ;
`tests/lib/shared/player-score-report.test.ts` (`mapListDifferences`,
`entryComparison`) ; `tests/app/tournament-actions-i18n.test.tsx` (bandeau,
comparaison, confirmation du litige, FR + EN) ;
`tests/tournois/score-arrival-announcement.test.ts` (annonce, titre de la zone).
