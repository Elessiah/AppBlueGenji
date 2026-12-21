# Alertes au rôle arbitre

Le canal de logs Discord reçoit **une ligne par fait accompli** d'un tournoi :
création, inscription, abandon, coup d'envoi, fin de manche avec son score,
clôture (`docs/features/BOT_ACTIVITY_LOG.md`). C'est ce qu'on attend d'un
journal, et son volume est de l'ordre du nombre de matchs — un tournoi à 64
équipes en produit une centaine.

C'est aussi ce qui le rend inutilisable pour arbitrer. L'arbitre suit dix
plateaux depuis son téléphone ; la seule ligne qui l'attend est noyée entre
quarante fins de manche dont personne n'a rien à faire. Il y a donc désormais
**deux canaux**, alimentés par le même moteur : le journal complet, et un canal
arbitre qui ne porte que ce qui appelle une intervention.

## Le tri

Un seul critère, appliqué à chaque évènement :

> **Un arbitre doit-il faire quelque chose en lisant cette ligne ?**

Si la réponse est non, la ligne reste au journal. Ce n'est pas une question
d'importance — la clôture d'un tournoi est un évènement majeur, et elle n'appelle
aucun geste. C'est une question de **tâche** : une ligne qui n'attend rien de
personne n'a pas à faire vibrer un téléphone.

### Ce qui part au canal arbitre

| Évènement | Ce que l'arbitre a à faire |
| --- | --- |
| **Conflit de score** | Trancher. Les deux engagées annoncent des scores contradictoires ; le moteur ne peut pas départager deux affirmations opposées, et la rencontre est bloquée jusqu'à un arbitrage. |
| **Report expiré, toujours pas tranché** | Trancher, en retard. Le délai de report est passé et le conflit dure : c'est le seul cas où l'expiration ne débloque rien. |
| **Signalement d'un problème** | Répondre. Un engagé appelle à l'aide depuis la page du tournoi ou d'un match (`docs/features/DISCORD_NOTIFICATIONS.md`). |

Les trois ont la même forme : **une rencontre ou un tournoi est immobilisé, et
rien ne le débloquera sans un humain.** C'est ce qui les sépare du reste, et
non leur gravité.

### Ce qui reste au journal, et pourquoi

- **Création, inscription, coup d'envoi, clôture.** Des faits d'organisation. Les
  lire est utile, les recevoir en message privé ne l'est pas.
- **Fin de manche ordinaire.** C'est précisément le cas où *personne* n'a eu à
  intervenir : les deux engagées se sont accordées, ou le délai a tranché. C'est
  aussi l'évènement de loin le plus nombreux — l'y router ferait du canal
  arbitre une copie du journal, et le bot démarcherait tous les membres du rôle
  à chaque manche. La borne de 25 messages privés par serveur, côté bot, dit
  assez que ce canal n'est pas dimensionné pour ça.
- **Abandon.** Le moteur le traite seul : rejeu du classement, réappariement de
  la manche suivante. L'arbitre n'a rien à valider.
- **Clôture faute d'adversaires.** Un incident d'organisation, constaté après
  coup. Il n'y a plus rien à sauver le soir même ; la ligne du journal suffit à
  en parler le lendemain.
- **Suppression d'un tournoi.** Un geste d'administrateur, déjà accompli.

## Match sans arbitre ni autogestion

`match_no_referee` (`MATCH_REFEREE.md`) : un match qui entre en lancement
sans arbitre désigné ni autogestion est signalé au canal des arbitres (et en
push `REFEREE_ALERT`) — un **avertissement** : rien ne bascule d'office.
Chaque match est réservé une fois par appariement (`NO_REFEREE:<appariement>`,
sur sa ligne) ; un match planifié a son alerte, les matchs sans horaire d'une
manche entrés ensemble en lancement partagent une alerte qui les liste
(`queueRoundNoRefereeAlert`) — un retardataire part en alerte de suite. Relu
sans verrou à chaque passe de l'entretien.

## Une règle unique et pure

Le tri vit dans `lib/shared/referee-alerts.ts`, sous la forme d'un `Record`
**exhaustif** sur `BotEventKind` (le vocabulaire des évènements, déclaré dans
`lib/shared/bot-logs.ts`) :

```ts
export const BOT_EVENT_CHANNELS: Record<BotEventKind, BotEventChannel> = {
  tournament_created: "JOURNAL",
  …
  score_conflict: "REFEREE",
  score_report_stalled: "REFEREE",
  match_no_referee: "REFEREE",
};
```

Deux conséquences, et c'est tout l'intérêt de la forme :

- **Un évènement ajouté demain ne compile pas tant qu'il n'est pas classé.** Le
  choix du canal ne peut donc pas rester implicite, ni se décider deux fois
  différemment.
- **Aucun appelant ne connaît le tri.** Le moteur réserve un évènement comme
  avant (`queueBotLog`) ; c'est la file qui choisit son transport au moment de
  l'envoi. Router un nouvel évènement vers les arbitres ne demande de toucher
  ni au moteur, ni aux routes.

Une garde de compilation dans `lib/server/tournaments/bot-logs.ts` lie les deux
côtés : les natures d'entrée de la file sont **exactement** celles que le tri
connaît, dans les deux sens.

## Le canal côté bot : celui qui existait déjà

Aucune route nouvelle n'a été demandée au bot. Le canal arbitre est
`POST /internal/notify/referees`, celui que le signalement d'un problème utilise
depuis toujours (`lib/server/tournaments/issue-reports.ts`). Il fait deux choses
en un appel :

1. il poste le message dans le canal de logs ;
2. il l'envoie en privé à chaque membre du rôle arbitre configuré serveur par
   serveur (`/set-referee-role`), plafonné à 25 par serveur.

Le sens des appels reste **app → bot** : le site rédige, le bot distribue, et le
bot n'appelle jamais le site en retour.

### Pas de doublon, par construction

Le point d'entrée arbitre écrivant **déjà** dans le canal de logs, un évènement
qui partirait à la fois par `sendBotLog` et par `pushRefereeAlert` s'afficherait
deux fois dans le même salon. D'où la règle : **chaque évènement part par
exactement un transport.** Un conflit de score n'a donc plus de ligne de journal
distincte — le canal de logs en garde une trace, posée par le bot, dans la
rédaction courte de l'alerte.

### Le rôle est nommé, pas mentionné

Les alertes disent « Arbitrage requis » ; elles ne portent pas de mention
Discord (`<@&identifiant>`). Le site ne connaît pas l'identifiant du rôle — il se
configure côté bot, serveur par serveur, et diffère de l'un à l'autre. C'est le
bot qui résout le rôle et écrit à ses membres.

## Le format

Une alerte tient sur **une ligne**, comme les lignes du journal, et se limite à
ce qui permet d'agir :

```
⚠️ Arbitrage requis — « Coupe BlueGenji » (#12) · Manche 2 : Les Renards vs Team Nova (match #31) — reports de score contradictoires. https://…/tournois/12
⏱️ Arbitrage requis — « Coupe BlueGenji » (#12) · Manche 2 : Les Renards vs Team Nova (match #31) — litige toujours pas tranché, délai dépassé depuis plus de 10 minutes — saisie verrouillée. https://…/tournois/12
```

Nature de l'intervention en tête, tournoi et identifiant, manche, les deux
engagées, l'identifiant du match, le lien. Pas de score, pas d'effectif, pas
d'historique : tout cela se lit sur la page, que l'arbitre va ouvrir de toute
façon. Le lien disparaît si `APP_URL` n'est pas réglée — le site ne sait alors
pas sous quel nom il est servi, et un lien inventé vaut moins que pas de lien.

Les deux alertes partagent une seule rédaction (`alertLine`) : elles désignent la
même rencontre au même arbitre, et deux formulations parallèles rendraient
l'escalade plus difficile à rapprocher du conflit qui l'a précédée.

## L'escalade : un délai expiré qui ne débloque rien

Le délai de report (`SCORE_REPORT_TIMEOUT_MINUTES`) tranche une manche à **un
seul** report : le silence de l'adversaire vaut accord. Sur une manche où les
**deux** engagées ont reporté des scores contradictoires, il ne peut rien —
départager deux affirmations opposées n'est pas une règle, c'est une décision.
Ces manches restent `AWAITING_CONFIRMATION` indéfiniment.

`resolveExpiredScoreReports` les repère : ce sont exactement celles que ses deux
branches d'auto-résolution laissent passer. Elle y pose une seconde alerte,
distincte du conflit lui-même — la première part au moment du désaccord, celle-ci
constate qu'un délai de report plus tard personne n'a tranché. Un canal chargé un
soir de tournoi avale la première ; la seconde arrive quand le match est
vraiment en souffrance.

L'escalade attend **un délai de plus** après `score_deadline_at`, et le jalon
n'est pas choisi au hasard : cette colonne est posée au premier report, puis
seulement **rapprochée** — ramenée à « maintenant + délai » si elle était plus
lointaine — quand l'adversaire reporte à son tour : un conflit se mesure donc
depuis sa naissance et non depuis la fin de série plausible du premier report,
et rien ne peut la faire reculer. Les horodatages de
report, eux, se repoussent à chaque saisie — une engagée qui resaisirait son
score juste avant chaque échéance repousserait indéfiniment sa propre escalade,
et le blocage qu'elle entretient ne serait jamais signalé.

Aucune durée n'est citée en dur ici, et l'exemple ci-dessus vaut pour la valeur
du jour : la seule source est `SCORE_REPORT_TIMEOUT_MINUTES`
(`lib/shared/constants.ts`), que le message reprend telle quelle. L'escalade part
donc au plus **deux délais** après la naissance du conflit — un pour
l'expiration, un pour la souffrance constatée — quelle que soit la valeur
réglée.

La comparaison est faite en SQL (`score_deadline_at <= DATE_SUB(NOW(), INTERVAL
… MINUTE)`), dans le même référentiel que celui qui a écrit la colonne :
comparer côté Node demanderait de faire confiance à l'alignement de son horloge
et de son fuseau avec ceux du serveur. Et le message dit « depuis plus de N
minutes » : une borne basse, la seule chose qu'il puisse promettre sans mentir.

Reste un cas où les deux alertes tomberaient dans la même seconde : un second
report contradictoire qui arrive très tard crée le conflit *et* remplit la
condition d'escalade, dans la même transaction. L'escalade se tait alors — le
téléphone de l'arbitre est déjà en train de sonner — et elle repassera au
prochain balayage si rien n'a bougé.

La règle est posée dans `flushBotLogs`, **sur la file entière**, et non chez
celui qui réserve : `resolveExpiredScoreReports` est appelée *deux fois* par
report de score — une fois avant la mise en file du conflit (via
`syncTournamentState`) et une fois après —, si bien qu'une garde posée à la
réservation ne verrait qu'un des deux ordres. La file, elle, les voit tous les
deux.

L'escalade part donc **en dernier**, et ne se tait que si le conflit de sa manche
a été *effectivement remis*. Se taire sur la seule présence du conflit dans la
file ne suffirait pas : s'il n'était finalement pas remis — bot qui bat de
l'aile, manche réappariée entre-temps —, l'arbitre n'aurait rien reçu du tout, et
l'escalade aurait gardé une réservation qui l'empêcherait de repartir un jour.
L'escalade réellement écartée, elle, **garde** sa réservation : la rendre la
ferait repartir au balayage suivant, soit le doublon qu'on vient d'éviter.

Le même appel peut aussi **clore** la manche : le report reçu concorde avec
celui de l'adversaire, alors qu'un entretien venait de réserver son escalade.
`finalizeMatch` retire donc de la file — en mémoire, sans une écriture — les
alertes de la manche qu'il tranche, sans quoi le commit annoncerait aux arbitres
qu'une rencontre déjà `COMPLETED` « n'est toujours pas tranchée ».

### Pourquoi une table

Cette alerte ne naît pas d'une écriture mais d'un **constat**, refait à chaque
passage d'entretien — donc à chaque lecture de la page du tournoi. Sans marque,
l'arbitre recevrait le même message toutes les quelques secondes.

`bg_referee_alerts (match_id, alert_key)` porte une clé unique, et seule
l'insertion qui gagne réserve l'envoi (`claimRefereeAlert`) — même motif que
`bg_match_reminders`, à une différence près : la réservation est écrite sur **la
connexion de la transaction**, pas sur le pool. Réservation et évènement sont
donc validés ou annulés ensemble, et un rollback ne consomme pas l'alerte. La
table suit la manche (`ON DELETE CASCADE`) : un plateau régénéré — réappariement
d'une ronde suisse, correction de score en Tournoi annuel — efface ses matchs, donc ses
réservations.

### Le conflit est réservé lui aussi

Le conflit de score naît d'une écriture, pas d'un constat — mais rien n'interdit
de refaire cette écriture : tant que la manche n'est pas tranchée, les deux
engagées peuvent resaisir leur score autant de fois qu'elles veulent, et chaque
désaccord ferait sonner le téléphone de tous les arbitres. Une ligne de journal
supportait cette répétition ; un message privé, non.

Il porte donc sa propre clé (`SCORE_CONFLICT`), posée par le même
`claimRefereeAlert`. La réservation est **temporaire** : les lignes d'une manche
tranchée sont effacées, si bien qu'un désaccord qui renaît après un arbitrage —
correction de score sur une archive — alerte de nouveau.

Cet effacement se fait **après le commit**, sur le pool. Pas dans la transaction
du moteur : `finalizeMatch` est le point de passage de **tous** les matchs
tranchés, et y poser un `DELETE` de plus ferait tenir un verrou de plus jusqu'au
commit, sur son chemin le plus chaud — jusqu'à l'interblocage avec le balayage
qui, lui, réserve.

Ce que `finalizeMatch` laisse derrière lui est donc une simple **marque en
mémoire** (`markMatchResolved`), tenue à part de la file de journal. À part, et
non sur la ligne `match_finished` qu'il met en file juste avant : cette file est
plafonnée à 32 entrées par transaction, et un balayage chargé abandonne les
dernières. Perdre une ligne de journal coûte une ligne d'historique ; perdre le
ménage laisserait la clé `SCORE_CONFLICT` posée pour la vie du plateau, et plus
aucun désaccord né après cet arbitrage n'alerterait quiconque. Le nettoyage ne
dépend pas du sort d'une ligne d'affichage.

Cette liste n'a donc pas de plafond non plus, et l'effacement se fait **par
lots** : `syncVisibleTournaments` ouvre une seule transaction pour tous les
tournois non terminés, et un balayage qui tranche deux cents manches doit coûter
quelques requêtes, pas deux cents allers-retours au pool — d'autant qu'en régime
normal la quasi-totalité de ces manches n'a jamais rien réservé.

### Une réservation se rend quand rien n'est parti

Réserver avant d'envoyer protège du doublon, et expose au silence : c'est le
compromis assumé des rappels de match, où un palier manqué se rattrape au
suivant. Ici il n'y a pas de palier suivant — l'escalade ne se répète pas — et
le silence serait donc définitif. La réservation est par conséquent **rendue**
dans les deux cas où l'alerte n'est pas partie :

- **La file de journal a refusé l'entrée.** Elle est plafonnée à 32 par
  transaction, et `syncVisibleTournaments` en ouvre une seule pour tous les
  tournois d'un balayage : une escalade vue en fin de boucle pouvait être
  réservée sans jamais être mise en file. `queueBotLog` rend désormais un
  booléen, et un `false` fait rendre la réservation **dans la même
  transaction**.
- **L'entrée ne s'est pas résolue.** Ligne effacée entre-temps, engagé sans nom,
  erreur MySQL passagère : la ligne n'atteint jamais le transport. `flushBotLogs`
  compare donc ce qu'il a **remis** à ce qu'il avait en file, et rend tout le
  reste — c'est la file qui fait foi, pas la liste des messages rédigés.
- **Le bot n'a rien reçu.** `pushRefereeAlert` rend `null` — bot éteint,
  coupe-circuit ouvert, réseau coupé — ou rejette : `flushBotLogs` efface alors
  la ligne sur le pool, et le prochain balayage réessaie. C'est le bon sens du
  risque : pour une alerte qui ne se répète pas d'elle-même, un doublon vaut
  mieux qu'un silence.

« Remis » veut dire *le bot a accepté et posté*, pas *un arbitre a lu*. Le point
d'entrée écrit d'abord dans le canal de logs, puis démarche le rôle : un bilan à
`sent: 0` — rôle non configuré, messages privés fermés — décrit une trace bel et
bien posée, la seule qui soit durable. Rejouer sur ce critère reposterait cette
trace à chaque balayage, pour toujours.

La ligne est effacée **par son identifiant**, jamais par sa paire
`(match_id, alert_key)` : la libération peut arriver trente secondes après la
réservation — la fenêtre que s'accorde le bot pour lire les membres du rôle —,
et un autre balayage a pu, entre-temps, reposer la même paire puis remettre son
alerte. Effacer « la réservation de cette manche » emporterait alors celle d'un
autre, qui, lui, avait bel et bien alerté.

Un seul point d'entrée pose tout cela pour le moteur : `queueRefereeAlert`
réserve, met en file, et rend la réservation si l'un des deux échoue. Il ne lève
que sur ce qui a **déjà défait la transaction** — un interblocage, qu'InnoDB
règle en annulant la transaction entière : l'avaler laisserait le moteur
poursuivre et commiter sur une écriture qui n'existe plus, et rendre un 200 pour
un report de score disparu (`lib/server/mysql-errors.ts`). Tout le reste — table
absente parce que la migration de `database/schema/notifications.ts` avale ses erreurs, verrou dépassé
(qui n'annule que la requête) — est absorbé : cela ne doit pas faire échouer le
report de score ni le balayage qui l'a appelé. Le **conflit** part alors quand
même, sans marque : c'est une alerte par report, donc une par action d'un joueur,
comme avant que ce canal n'existe. L'**escalade**, née d'un constat refait à
chaque entretien, se tait : sans marque, elle partirait en boucle.

Et il ne réserve rien quand la manche a **déjà** sa ligne. Le constat qui produit
l'escalade se refait à chaque entretien, donc à chaque reconstruction
d'instantané tant que la rencontre est bloquée : rejouer l'`INSERT IGNORE` y
serait sans effet, mais prendrait une intention de verrou sur l'index unique et
consommerait un `AUTO_INCREMENT` à chaque passage, dans la transaction du moteur.
Une lecture préalable écarte ce cas nominal sans rien verrouiller. Elle ne
*garantit* rien — deux transactions simultanées peuvent toutes deux ne rien voir
—, et n'a pas à le faire : c'est l'index unique qui tranche la course, comme
avant.

Et il ne réserve rien tant que le **coupe-circuit** est ouvert. Réserver ce qu'on
sait ne pas pouvoir envoyer, puis rendre la réservation au flush, ferait tourner
une pompe d'`INSERT`/`DELETE` pendant toute la panne — le constat se refaisant à
chaque lecture de la page. Le coupe-circuit se referme au bout de sa
temporisation, et le balayage suivant réserve pour de bon.

## Dégradation

Rien de tout cela ne peut faire échouer une transaction du moteur.

- Les alertes suivent le cycle habituel du journal :
  `queueBotLog` / `flushBotLogs` / `discardBotLogs` en `finally`. Une transaction
  annulée n'envoie rien.
- `flushBotLogs` ne s'attend pas et ne lève jamais. Une entrée qui ne se résout
  pas (match effacé entre-temps, engagé manquant) est ignorée.
- `pushRefereeAlert` rend `null` quand le bot est injoignable : c'est un
  résultat, pas une exception — et un résultat **lu**, qui fait rendre la
  réservation de l'escalade (voir ci-dessus) **sauf si le push a joint au moins
  un arbitre** (`report.pushed > 0`) : l'alerte est alors remise, la réservation
  gardée. Sans quoi, bot éteint, l'escalade d'un litige — qui, la saisie étant
  verrouillée (`SCORE_DISPUTE_LOCK.md`), dure jusqu'à l'arbitrage — repartait à
  chaque passage d'entretien, un push à chaque arbitre à chaque fois.
- **Rôle arbitre non configuré** : le bot répond quand même 200 et se contente du
  log. Le site n'a rien de particulier à prévoir — et c'est bien la trace de
  l'incident qui compte, plus que le message privé.
- Le **coupe-circuit** de `bot-integration` est **respecté** sur ce chemin,
  contrairement au signalement d'un problème. La distinction est celle de
  l'attente : un signalement est une action utilisateur, à qui l'on doit une
  tentative et une réponse honnête ; une alerte du moteur part en arrière-plan,
  et laisser chaque envoi de fond patienter sur la fenêtre de 30 s qu'impose la
  lecture des membres du rôle ne servirait personne.

## Modules

| Rôle | Fichier |
| --- | --- |
| Tri (pur) et rédaction des alertes | `lib/shared/referee-alerts.ts` |
| Vocabulaire des évènements (pur) | `lib/shared/bot-logs.ts` (`BotEventKind`) |
| File par transaction, routage, réservation | `lib/server/tournaments/bot-logs.ts` |
| Détection du report expiré non tranché | `lib/server/tournaments/finalization.ts` |
| Réservation du conflit, effacement à l'arbitrage | `lib/server/tournaments/scoring.ts` |
| Transport vers le bot | `lib/server/bot-integration.ts` (`pushRefereeAlert`) |
| Lien vers la page d'un tournoi | `lib/server/tournaments/app-url.ts` |
| Table de réservation | `bg_referee_alerts` (`lib/server/database/schema/notifications.ts`) |
| Effacement à la suppression d'un tournoi | `lib/server/tournaments/deletion.ts` |
| Erreurs MySQL qu'on a le droit d'ignorer | `lib/server/mysql-errors.ts` |

Côté bot (`blueGenjiBot`), rien à ajouter : `POST /internal/notify/referees` et
`/set-referee-role` existent déjà, documentés dans `doc/internal-api.md`.

## Notes reprises de CLAUDE.md

Texte déplacé tel quel depuis `CLAUDE.md` (allègement du fichier chargé à chaque session).

- **Alertes au rôle arbitre** (`lib/shared/referee-alerts.ts` pur) : le journal complet est trop bavard pour arbitrer — un tournoi à 64 équipes y écrit une centaine de lignes, et la seule qui attend un geste s'y noie. Un **second canal** ne porte donc que ce qui appelle une intervention humaine, sous un critère unique : **un arbitre doit-il faire quelque chose en le lisant ?** Trois évènements le passent — **conflit de score** (le moteur ne départage pas deux reports contradictoires), **report expiré non tranché** (le délai ne clôt qu'une manche à *un seul* report : sur un conflit, il ne débloque rien) et **signalement d'un problème** (déjà sur ce canal). Restent au journal l'inscription, le coup d'envoi, la **fin de manche ordinaire** — c'est justement le cas où personne n'a eu à intervenir, et le plus nombreux —, l'abandon, la clôture (y compris faute d'adversaires) et la suppression. Le tri est un `Record` **exhaustif** sur `BotEventKind` : un évènement ajouté demain ne compile pas tant qu'il n'est pas classé, et **aucun appelant ne le connaît** — le moteur réserve comme avant (`queueBotLog`), c'est la file qui choisit le transport à l'envoi. Canal côté bot : `POST /internal/notify/referees`, **celui du signalement**, aucune route nouvelle — il poste au canal de logs *et* écrit en privé aux membres du rôle `/set-referee-role`. D'où l'invariant anti-doublon : **un évènement, un seul transport** (un conflit n'a plus de ligne de journal distincte, le bot en pose la trace lui-même). Messages d'**une ligne**, sans score ni effectif, avec le lien du tournoi ; le rôle est *nommé* (« Arbitrage requis »), pas mentionné — le site ne connaît pas son identifiant, qui se configure serveur par serveur. Les **deux** alertes sont réservées dans `bg_referee_alerts (match_id, alert_key)`, sur **la connexion de la transaction** (un rollback ne les consomme donc pas, contrairement aux rappels de match) : l'escalade parce qu'elle naît d'un **constat** refait à chaque entretien, le conflit parce que rien n'interdit aux engagées de resaisir leur score en boucle — `finalizeMatch` efface les réservations de la manche qu'il tranche, donc un désaccord qui renaît après arbitrage alerte de nouveau. Une réservation est **rendue** dès que l'alerte n'est pas partie (file pleine, entrée non résolue, bot injoignable) : sans palier suivant pour rattraper, un doublon vaut mieux qu'un silence définitif. Une réservation s'efface **par son identifiant de ligne**, jamais par sa paire de clés : la libération arrive jusqu'à 30 s plus tard, et un autre balayage a pu reposer la même paire entre-temps. Point d'entrée unique `queueRefereeAlert`, qui **ne lève jamais** et **ne réserve rien tant que le coupe-circuit est ouvert** (sinon la panne ferait tourner une pompe d'`INSERT`/`DELETE`, le constat se refaisant à chaque lecture) : réservation inaccessible → le conflit part quand même sans marque (une par action d'un joueur, comme avant ce canal), l'escalade se tait (elle partirait en boucle). `finalizeMatch` retire de la **file en mémoire** (sans écriture) les alertes de la manche qu'il tranche — le même appel peut réserver une escalade puis clore la manche, et le commit annoncerait sinon qu'un match `COMPLETED` n'est pas tranché ; l'effacement des lignes suit le commit, sur le pool, pour ne pas poser un verrou de plus sur le chemin le plus chaud du moteur. Seule exception au « ne lève jamais » : ce qui a **déjà défait la transaction** (interblocage) est **relancé** — l'avaler ferait commiter sur une écriture disparue (`lib/server/mysql-errors.ts`). Le délai de l'escalade court depuis `score_deadline_at` (posé au premier report, seulement rapproché — `LEAST` — quand l'adversaire reporte, donc non repoussable par une resaisie) plus un délai, et `flushBotLogs` écarte l'escalade quand le conflit part dans la même file — règle posée sur la file entière, `resolveExpiredScoreReports` étant appelée deux fois par report, avant *et* après la mise en file du conflit. Dégradation : bot injoignable → `null`, rôle non configuré → le bot répond 200 et se contente du log, et le **coupe-circuit est respecté** ici (à l'inverse du signalement, action utilisateur à qui l'on doit une tentative). Voir `docs/features/REFEREE_ALERTS.md`.
