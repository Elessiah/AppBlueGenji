# Mode « Tournoi annuel » (`BG_SURVIE`)

Format de tournoi en deux temps : une phase qualificative où chaque équipe use
un **capital d'endurance**, puis une phase éliminatoire à huit dont le tableau
est imposé.

> **Nom.** Le mode s'affichait « BlueGenji Survie » ; il se dit désormais
> « Tournoi annuel » (« Annual Tournament » en anglais). Seuls les identifiants
> internes gardent l'ancien nom : `BG_SURVIE`, les dossiers `bg-survie/`, ce
> fichier. L'ancienne adresse `/regles/bluegenji-survie` redirige (308) vers
> `/regles/tournoi-annuel`, en français comme sous `/en` (`next.config.ts`,
> `OLD_RULES_REDIRECTS`), comme son image d'aperçu `/og/<langue>/rules-….png`
> (`OLD_RULES_IMAGE_REDIRECTS`).
>
> **Ancien format `SURVIVAL`** (« Survie par coupes ») : supprimé. `/regles/survie`
> redirige (308) vers `/regles`. Sa migration
> (`lib/server/database/recent-schema-changes.ts`) est gardée : elle ne s'applique
> que si aucun tournoi ni aucune phase n'est encore à ce format ; sinon le filet
> `schema-check.ts` le signale au démarrage (`docs/DATABASE_SCHEMA.md`).

## Phase qualificative — l'endurance

| Réglage | Défaut | Colonne |
| --- | --- | --- |
| Capital de départ | 9 | `bg_tournaments.endurance_start_points` |
| Gain par map gagnée | +1 | `endurance_win_delta` |
| Perte par map perdue | −1 | `endurance_loss_delta` |
| Effectif des play-offs | 8 | `endurance_playoff_size` |
| Manches maximum | aucune | `endurance_max_rounds` (`NULL` = aucune) |

### Progression sur la carte de tournoi

Avec un plafond de manches qualificatives, la progression de la carte compte
les manches jouées sur ce plafond, puis les tours de play-offs prévisibles à
partir de l'effectif configuré. Si les qualifications s'arrêtent plus tôt parce
que l'effectif cible est atteint, les manches restantes sont comptées comme
sautées. Le tour en cours avance selon ses matchs terminés. Sans plafond, la
carte conserve la mesure fondée sur les équipes sorties.

- Le barème se compte **map par map**, dans les deux sens : un 3-0 rapporte
  trois points au vainqueur et en coûte trois au perdant, un 3-2 n'en déplace
  qu'un. Ce n'est pas un point par match gagné.
- Une équipe dont le capital atteint **0 est éliminée sur-le-champ** — vainqueur
  du match compris, si le barème fait peser une map perdue plus lourd qu'une map
  gagnée.
- Le classement est relu avant chaque manche : endurance décroissante, puis —
  à égalité — **l'ordre du classement précédent**.
- Appariement par couples adjacents (1 vs 2, 3 vs 4…), la mieux classée du
  couple à **gauche** (`team1`).
- Effectif impair : la dernière du classement **ne joue pas** et son capital
  reste intact. Contrairement à la Ronde suisse, aucune victoire d'office.
- La phase s'arrête dès que l'effectif actif retombe à `endurance_playoff_size`,
  ou — si le tournoi fixe un plafond — à la manche `endurance_max_rounds`, au
  premier des deux. Sans plafond (`NULL`, le comportement de tous les
  tournois antérieurs), c'est l'endurance seule qui fait le tri. Le formulaire
  de création propose **5 manches** (`DEFAULT_ENDURANCE_MAX_ROUNDS`) et coche
  d'office « Égalités autorisées en qualification » ; 0 reste « aucun
  plafond », et l'édition d'un tournoi sans plafond le garde sans plafond.

### Le départage n'est pas le seed

« En cas d'égalité, l'ordre du classement précédent est conservé » n'équivaut
pas à « départage par le classement de départ » : deux équipes qui se croisent
en cours de route gardent leur ordre relatif **du moment**. Le rejeu recalcule
donc l'ordre manche après manche et le reporte en entrée de la suivante
(`previousRank`).

## Le match nul en qualification

Overwatch et Marvel Rivals connaissent la **map nulle** : un BO5 peut donc
s'arrêter sur 2-2 sans que personne n'atteigne les trois manches. Le tournoi peut
ouvrir cette possibilité sur sa phase qualificative — c'est un réglage du format
de match (`drawsAllowed`), pas du mode.

Le capital n'a besoin d'aucune règle supplémentaire, et c'est le mérite du barème
map par map : un 2-2 rapporte deux points à chacune et leur en retire deux, donc
rien au barème par défaut. Le rejeu porte une branche dédiée, et le classement
une colonne `draws` — un nul n'est ni une victoire ni une défaite, mais c'est un
match joué.

**L'arbre final, lui, n'accepte jamais d'égalité** : il lui faut savoir qui joue
le tour suivant. Le mode est donc le seul du projet à jouer **deux formats de
match**, la qualification et les play-offs
(`endurance_playoff_format_type` / `_value`, `NULL` = celui du tournoi, égalités
fermées). La règle tient dans `tournamentMatchFormat` (`lib/shared/bg-survie/rounds.ts`),
partagée par le serveur et l'interface.

Tout le détail — plafond de maps, propagation au classement du site et aux
fiches — est dans [MATCH_DRAWS.md](./MATCH_DRAWS.md).

## Plafond de manches et sorties « hors course »

Un gros capital fait durer la phase : à neuf points et ±1 par map, trente
équipes peuvent enchaîner les manches sans que l'effectif retombe à huit. Le
réglage **Manches maximum** (`endurance_max_rounds`) borne la phase.

Deux conséquences, portées par la même fonction pure
(`enduranceEliminationCut`) et appliquées **dans le rejeu**, à la fin de chaque
manche close :

1. **À la dernière manche** (`remainingRounds === 0`) — les
   `endurance_playoff_size` premières du classement sont qualifiées, **toutes
   les autres sortent**, quel que soit leur capital. Sans ce trait, la phase
   s'arrêterait en laissant trente équipes « en lice » dont huit seulement
   disputent l'arbre.
2. **Avant la fin** (`remainingRounds > 0`) — une équipe qui ne peut plus
   **mathématiquement** rejoindre le plateau est écartée sans attendre —
   **seulement si le tournoi a coché l'option** (voir ci-dessous).

### L'option « sortie anticipée » — décochée par défaut

La sortie avant la fin (point 2) est une **option du tournoi**,
`bg_tournaments.endurance_early_exit` (`TINYINT(1) NOT NULL DEFAULT 0`), lue en
`EnduranceConfig.earlyExit`. Case « Sortie anticipée « hors course » » (même
nom que la ligne des réglages et la liste des champs modifiés) du formulaire de
création / d'édition (Tournoi annuel seulement), **décochée par défaut**.

- **Décochée** : aucune équipe n'est « hors course » avant la dernière manche.
  La phase s'arrête comme avant sur un capital à zéro, un effectif retombé à la
  cible, ou le plafond — où le trait sous la cible (point 1) tombe, option ou
  non : sans lui la phase n'aurait pas de fin. Avant la dernière manche,
  le rejeu n'appelle même pas la coupe (ni copie ni tri du classement à chaque
  manche close, flux comme REST). La règle « trait final toujours, coupe
  anticipée option cochée seulement » n'est écrite qu'une fois,
  `roundCutMayFire` (`config.ts`), lue par le rejeu, `enduranceEliminationCut`
  et l'aperçu de la manche suivante (`withEliminationCut`).
- **Cochée** : comportement d'origine, à l'identique (critère mathématique et
  règle de parité ci-dessous). L'instantané de caractérisation du moteur
  (`engine-characterisation.test.ts`) tourne option cochée et n'a pas bougé.
- **Sans plafond, ou en saisie de score libre** (aucun format de match, donc
  aucune élimination mathématiquement acquise), l'option n'a aucun effet :
  `earlyExitApplies` (`lib/shared/bg-survie/config.ts`) le décide pour tous. La
  case est alors grisée et montrée décochée (comme « Égalités » ; la valeur
  enregistrée reste), et la raison **remplace** l'aide en nommant le réglage à
  changer (« dernière manche », « trait » n'y voudraient rien dire) — sauf si ce
  réglage ou la case sont figés, le verrou disant déjà pourquoi. Le
  panneau des règles (`?tournoi=`) n'affiche la ligne « Sortie anticipée « hors
  course » » (Oui / Non) que lorsqu'elle peut jouer.
- **Migration** : le défaut `0` de l'`ALTER` tolérant éteint l'option sur
  **tous** les tournois existants, en cours comme terminés — décision de
  l'utilisateur : aucune équipe n'était encore « hors course » en production,
  rien à remplir ni à rejouer.
- **Modifiable** comme le reste du barème d'endurance : dans la seule fenêtre
  `FULL` (tournoi encore invisible), figée dès la publication. Le rejeu la
  relisant à chaque passage, une bascule en base (ou un futur déverrouillage en
  cours de qualification) se rejouerait d'elle-même — la coupe apparaît ou se
  défait, le capital ne bouge pas.
- La valeur est un **booléen strict** côté API (`INVALID_ENDURANCE_EARLY_EXIT`,
  rattaché à la case) ; hors Tournoi annuel elle est écrite à `0`.
- L'aperçu de la manche suivante (`withEliminationCut`,
  `lib/shared/endurance-next-round/outcomes.ts`) suit la même option.

### Le critère mathématique

Une manche déplace au plus `winDelta × maps` points vers le haut et
`lossDelta × maps` vers le bas, où `maps` est le nombre de manches à gagner du
**format de match** du tournoi (FT3 → 3). Un tournoi en **saisie libre** n'a pas
de plafond de maps : plus rien n'y est arithmétiquement acquis, et aucune équipe
n'est donc jamais écartée d'avance.

Une équipe sort quand au moins `playoffSize` autres la devancent **quoi qu'il
arrive** : leur **plancher** (elles perdent tout ce qui reste) dépasse
strictement son **plafond** (elle gagne tout ce qui reste). Le critère est
volontairement conservateur — mieux vaut garder une manche de trop une équipe
condamnée que d'en sortir une qui pouvait encore revenir. Il se vérifie au
passage qu'une adversaire ainsi « acquise » ne peut pas tomber à zéro en route :
son plancher dépasse un plafond positif, donc elle reste en lice.

Conséquence arithmétique : la coupe ne peut jamais tomber avant la **seconde
moitié** de la phase — l'écart accumulé en `k` manches ne dépasse celui qui
reste rattrapable en `R` manches que si `k > R`.

### Parité — on ne pénalise pas une équipe en course

Un effectif impair fait chômer une équipe à chaque manche. La coupe mathématique
est donc **abandonnée** si elle laisse un nombre impair d'équipes *à qui il
reste des manches à jouer* : les condamnées jouent une manche de plus, elles le
resteront à la suivante. Le cas ne se pose pas quand la coupe ramène pile à
`playoffSize` — plus personne ne dispute de manche qualificative derrière, donc
personne n'est privé de rien.

### `OUT_OF_CONTENTION` n'est pas `ELIMINATED`

Le statut du classement (`bg_endurance_standings.status`) distingue les deux, et
ce n'est pas cosmétique : une équipe écartée **garde son capital**. Afficher
« Éliminée » à côté de neuf points restants serait un contresens ; la vue affiche
« Hors course ». Le capital n'est pas remis à zéro — c'est l'horizon qui manque,
pas les points.

### Tout reste dérivé

La coupe vit dans `replayEndurance`, jamais dans une écriture à part : corriger
un score la défait comme il défait une élimination, et retirer le plafond la
fait disparaître entièrement. Elle n'est appliquée qu'à la fin d'une manche
**close** (tous ses matchs joués) — sur une manche entamée, une équipe qui n'a
pas encore disputé la sienne serait jugée sur un capital amputé de ses gains à
venir.

Côté orchestration, le plafond n'a **aucune branche à lui** dans
`reconcileEndurance` : le rejeu ayant déjà ramené l'effectif à `playoffSize` à
la dernière manche, la bascule en play-offs se déclenche par le chemin habituel.
`generateEnduranceRound` porte une garde (`roundLimitReached`) pour qu'aucun
chemin — réappariement après correction compris — ne pose une manche de trop.

## Phase éliminatoire

Arbre à élimination directe entre les huit qualifiées, avec un tableau **fixe**
et non le seeding classique :

| Match | Affrontement |
| --- | --- |
| 1 | 8ᵉ contre 4ᵉ |
| 2 | 6ᵉ contre 2ᵉ |
| 3 | 1ʳᵉ contre 5ᵉ |
| 4 | 3ᵉ contre 7ᵉ |

L'équipe du haut prend le side gauche — à chaque tour, ordre de l'arbre et non du classement : le vainqueur du match 1 joue à gauche de sa demi-finale (`MATCH_REFEREE.md` § Hôte et premier ban). Une **petite finale** départage la 3ᵉ
place en parallèle de la finale — à l'écran, une carte sous la finale, annoncée
dès l'ouverture des play-offs (`ENDURANCE_ROUND_PANELS.md`).

Les manches de play-offs sont numérotées à partir de `1000`
(`PLAYOFF_ROUND_OFFSET`) pour rester distinguables des manches d'endurance dans
l'historique des matchs, sans table supplémentaire.

Un plateau autre que huit (tournoi sous-rempli, ou `endurance_playoff_size`
réglé autrement) retombe sur un appariement classique haut contre bas — le
tableau du règlement n'est défini que pour huit. Sur un effectif qui n'est pas
une puissance de deux, un tour peut compter un nombre impair de vainqueurs :
le dernier **passe le tour** (bye) au lieu d'être écarté.

Le plateau **peut** passer sous huit en une seule manche, et c'est le barème par
map qui le rend ordinaire : un 3-0 retirant trois points d'un coup, plusieurs
équipes proches de zéro sortent ensemble. `selectQualifiedTeamIds` ne retient
donc que les équipes **encore en lice** — `assignRanks` rangeant les sorties
juste après les actives, une tranche des `playoffSize` premières compléterait
sinon l'arbre avec des éliminées à 0 point.

### La bascule attend la fin de la manche

`reconcileEndurance` ne décide **rien au milieu d'une manche**. Le contrôle
d'achèvement (`roundIsComplete`) précède aussi bien la bascule en play-offs que
l'appariement de la manche suivante.

Il le précédait pour la seconde, pas pour la première, et l'ordre importait : un
seul score reporté peut faire tomber l'effectif actif sur
`endurance_playoff_size` alors que les autres rencontres de la manche sont
encore `READY`. L'arbre partait alors sur-le-champ, et ces matchs restaient
ouverts à jamais — `reconcileEndurance` repartant ensuite par la branche
`playoffsStarted`, plus rien ne les regardait.

Le retrait d'une équipe ne bloque pas cette attente : `forfeitEnduranceTeam`
clôt la rencontre en cours de l'équipe partie avant de réconcilier, précisément
pour que la manche puisse se terminer.

Une **manche périmée** — posée mais jamais jouée, dont une correction de score en
amont a réécrit les appariements — est défaite, comme en Ronde
suisse. Elle ne fait pas sortir pour autant : elle n'a jamais été jouée, la
décision qui suit est donc celle d'après une manche terminée, prise sur la
manche précédente. La défaire puis sortir laissait le tournoi **sans manche et
sans arbre** dès que la correction achevait la qualification
(`generateEnduranceRound` sortant alors sur `qualificationComplete` sans rien
créer) — et rien ne l'aurait repris, `reconcileEndurance` n'étant atteignable
que depuis un report de score alors qu'il ne restait plus un match à jouer.

### L'arbre se relit avant de s'enchaîner

Corriger le vainqueur d'un quart de finale ne changeait **rien** aux
demi-finales. `finalizePlayoffsIfDone` ne sait que *poser* le tour suivant : une
fois les demies créées, plus rien ne les relisait, et elles continuaient
d'annoncer une équipe qui venait de perdre son quart.

`repairPlayoffBracket` est le pendant exact de la manche périmée en
qualification, appliqué à l'arbre. À chaque réconciliation, les tours de
play-off sont parcourus **du premier au dernier** :

| Tour | Ce qui le décrit |
| --- | --- |
| Premier (`1000`) | le **classement** : `selectQualifiedTeamIds` puis `planPlayoffFirstRound` |
| Suivants | les **vainqueurs** du tour amont : `planNextPlayoffRound` |

Au premier tour qui ne correspond plus à ce qu'il décrit, celui-ci est réécrit et
**tout ce qui en descendait est supprimé** : le tour réécrit n'est plus joué, il
ne qualifie donc plus personne. Ce qu'il faut reposer le sera par le chemin
ordinaire, une fois ce tour terminé — aucun deuxième tirage à tenir à jour.

Trois précisions qui ne sont pas des détails :

- **Le tirage est décrit une seule fois.** Poser l'arbre et le réparer passent
  par les mêmes fonctions pures (`planPlayoffFirstRound`, `planNextPlayoffRound`)
  et par le même écrivain (`writePlayoffRound`). Une réparation ne peut donc pas
  produire un autre tableau que celui qu'un lancement aurait produit.
- **Les rencontres sont réécrites sur place** quand le plan garde la même forme.
  L'identifiant d'un match est une adresse publique — lien profond
  (`match-anchor.ts`), état de diffusion, horaire annoncé — et on ne la jette pas
  pour un changement d'engagée. Les **rappels Discord** sont en revanche effacés
  — mais seulement sur les rencontres dont l'engagée change : ils nommaient les
  anciennes, et le cycle doit réannoncer (même raisonnement qu'une manche
  reprogrammée). Un tour périmé n'en compte souvent qu'une, et effacer ceux du
  tour entier renverrait le même message privé aux joueurs d'une demi-finale que
  la correction n'a pas touchée.
- **Un tour déjà entamé n'est jamais réécrit.** Le cas ne devrait pas se
  présenter — `checkDownstreamMatchesHaveNoScores` refuse la correction en amont
  —, mais entre un arbre périmé, qui se corrige, et un score attribué à une
  équipe qui ne l'a pas disputé, qui ne se voit plus, le choix est fait.

Ce dernier garde-fou manquait côté serveur : `checkDownstreamMatchesHaveNoScores`
rangeait `SWISS` avec les formats sans liens de bracket, mais pas
`BG_SURVIE` — qui retombait donc sur les liens `next_winner_match_id` /
`next_loser_match_id`, que son moteur ne renseigne jamais, et n'opposait
**aucun** verrou. L'interface, elle, masquait bien le bouton d'édition
(`lib/shared/match-lock.ts` classe les deux formats ensemble) : la règle
existait à l'écran et pas en base.

## Classement de départ

Il vient du **classement du site** (la cote Elo, par le chargeur unique
`loadEntrantsBySiteRanking`), comme en Ronde suisse : seed 1 =
meilleure cote au lancement. Si l'arbitre a **réordonné** les inscrites
(`manual_seeding = 1`, voir `SEEDING_ORDER.md`), son ordre prime.

Le mode partait auparavant de l'ordre d'inscription quand personne n'avait
réordonné : le règlement veut un classement décidé en amont, mais l'ordre
d'arrivée n'en est pas un — c'était un tirage que personne n'avait choisi.
`seedingSource` (`lib/shared/seeding.ts`) rend désormais `RANKING` pour ce
format, si bien que l'aperçu du plateau, la mention sous les flèches de seeding
et la carte du direct de l'accueil (qui tait un seed qui n'est pas le tirage)
suivent sans code propre.

## Architecture

| Élément | Emplacement |
| --- | --- |
| Logique pure | `lib/shared/bg-survie/` — voir « Où vit quoi » |
| Orchestration | `lib/server/tournaments/bg-survie/` — voir « Où vit quoi » |
| Classement | table `bg_endurance_standings` |
| Vue | `app/(secured)/tournois/[id]/_components/EnduranceView.tsx` |
| Volets de manche + arbre des play-offs | `ENDURANCE_ROUND_PANELS.md` |
| Verrouillage | `lib/shared/match-lock.ts` (format traité comme la Ronde suisse) |
| Chiffre d'un forfait | `lib/shared/match-format.ts` (`forfeitMapCount`) |
| Plafond de manches | `enduranceEliminationCut` / `roundLimitReached` (`lib/shared/bg-survie/qualification.ts`) |
| Relecture de l'arbre | `repairPlayoffBracket` (`lib/server/tournaments/bg-survie/playoffs.ts`) |
| Pénalités d'arbitrage | `ENDURANCE_PENALTIES.md` (`lib/shared/endurance-penalty.ts`, table `bg_endurance_penalties`) |
| Aperçu de la manche suivante (arbitrage) | `ENDURANCE_NEXT_ROUND_PREVIEW.md` (`lib/shared/endurance-next-round/`) |
| Lecture d'un match en résultat rejouable | `enduranceMatchOutcome` (`lib/shared/bg-survie/match-outcome.ts`) |
| Règles publiques | `/regles/tournoi-annuel` |

### Où vit quoi

Logique pure, `lib/shared/bg-survie/` (aucune dépendance base de données) :

| Module | Rôle |
| --- | --- |
| `rounds.ts` | `PLAYOFF_ROUND_OFFSET`, `isEndurancePlayoffRound`, format de match d'une manche (`enduranceMatchFormat`, `tournamentMatchFormat`). |
| `config.ts` | Barème (`EnduranceConfig`, `DEFAULT_ENDURANCE_CONFIG`, `resolveEnduranceConfig`). |
| `standings.ts` | Lignes du classement, ordre (`compareEndurance`, `rankActiveTeams`, `assignRanks`), appariement d'une manche (`planEnduranceRound`). |
| `qualification.ts` | Fin de la qualification : `qualificationComplete`, `roundLimitReached`, `enduranceRoundSwing`, `enduranceEliminationCut`, `selectQualifiedTeamIds`. |
| `match-outcome.ts` | Lecture d'un match en résultat rejouable (`enduranceMatchOutcome`, `enduranceMatchMaps`). |
| `replay.ts` | Le rejeu (`replayEndurance`, `replayEnduranceDetailed`) et ses entrées (abandons, pénalités, cases du tableau). |
| `replay-steps.ts` | Gestes élémentaires du rejeu : un match (décisif, nul, double forfait), pénalités, abandons, coupe. |
| `playoffs.ts` | Tirage de l'arbre final (`planPlayoffFirstRound`, `planNextPlayoffRound`, tableau imposé, repli). |
| `pairing-staleness.ts` | Appariements posés encore conformes au tirage (`pairingsAreStale`, `playoffRoundIsStale`). |

Orchestration, `lib/server/tournaments/bg-survie/` (lecture et écriture de la base) :

| Module | Rôle |
| --- | --- |
| `tournament-row.ts` | Ligne du tournoi, barème et format qu'elle porte. |
| `standings-store.ts` | Lecture et écriture de `bg_endurance_standings`. |
| `replay-inputs.ts` | Ce que le rejeu lit : matchs de qualification, pénalités, abandons. |
| `round-progress.ts` | Avancement des manches : saisies portées, manche close, appariements périmés. |
| `qualification.ts` | `initializeEnduranceTournament`, `generateEnduranceRound`. |
| `playoff-rounds.ts` | Tours d'arbre posés en base : lecture, écriture conforme à un plan. |
| `playoffs.ts` | `startEndurancePlayoffs`, `repairPlayoffBracket`, `finalizePlayoffsIfDone`. |
| `finalization.ts` | Classement final et clôture. |
| `reconcile.ts` | `reconcileEndurance`, l'entretien après chaque saisie. |
| `forfeit.ts` | `forfeitEnduranceTeam`, abandon pour le reste du tournoi. |
| `penalties.ts` | `applyEndurancePenalty`, `liftEndurancePenalty`. |
| `meta.ts` | `loadEnduranceMeta` : barème, classement, historique, journal des sanctions. |

Comme la Ronde suisse, **tout est rejoué** depuis l'historique des
matchs (`replayEndurance`) : endurance, éliminations et classement sont dérivés,
jamais accumulés. Corriger un score défait donc l'élimination qu'il avait
provoquée. Seules les **décisions humaines** sont stockées en entrée : le
classement initial, les abandons et les **pénalités d'endurance**
(`ENDURANCE_PENALTIES.md`) — retirer une pénalité défait ainsi la sanction *et*
ce qu'elle avait entraîné, exactement comme une correction de score.

`reconcileEndurance` est idempotent et appelé après chaque saisie de score
(report joueur, sauvegarde admin, résolution admin) : il persiste le classement,
puis enchaîne la manche suivante ou bascule en play-offs. Le classement part en
**une** instruction (`INSERT` multi-lignes à `ON DUPLICATE KEY UPDATE`, par lots
de 500 équipes) et non une par équipe : la réconciliation tourne dans la
transaction du score, et 128 allers-retours y tenaient les verrous d'autant.

Si une correction de score change le classement alors que la manche courante est
posée mais **pas encore entamée**, ses appariements sont périmés : ils sont
détruits et reformés depuis le classement rejoué — comme le fait déjà la
Ronde suisse. La même relecture vaut pour l'arbre final
(`repairPlayoffBracket`, voir plus haut). Au-delà, `match-lock` interdit la
correction : toute manche ultérieure portant une saisie verrouille les
précédentes, play-offs compris.

## Forfait : un score plein, pas un match blanc

Un forfait — déclaré par l'arbitrage sur un match (`forfeit_team_id`) ou entraîné
par un retrait — vaut le **score maximal du format du tournoi** :

| Format du tournoi | Score compté | Endurance |
| --- | --- | --- |
| FT3 / BO5 | 3-0 | −3 pour l'équipe forfait, +3 pour l'adversaire |
| FT2 / BO3 | 2-0 | −2 / +2 |
| Score libre (aucun format) | 1-0 | −1 / +1 |

C'est `forfeitMapCount(format)` (`lib/shared/match-format.ts`) qui pose ce
nombre, depuis `matchWinsRequired` — la seule définition de l'objectif d'un
format. Il vivait dans `bg-survie.ts` tant que le mode était seul à s'en servir ;
il appartient au **format de match**, pas au mode, maintenant que le score plein
s'écrit en base pour tous les formats.

`adminResolveMatch` **écrit** ce score dans `bg_matches` au lieu de laisser les
colonnes à `NULL`. La différence n'est pas cosmétique : la manche s'affiche
« 3 – FF » au lieu de « - – FF », le bilan de maps des fiches compte les trois
maps, et le rejeu d'endurance lit la même chose que tout le monde. Un forfait
enregistré **avant** cette règle porte encore des colonnes vides : le rejeu
(`enduranceMatchMaps`) et le bilan de maps (`forfeitAwareMapScore`) le
rechiffrent alors depuis le format, si bien qu'aucune reprise de données n'est
nécessaire.

Un forfait compte comme une victoire au bilan V/D de son bénéficiaire, et comme
une défaite pour l'équipe partie : la rencontre a bien un vainqueur. Les fiches
équipe et joueur l'isolent en plus dans leur compteur « forfaits donnés /
reçus », sans le retirer du bilan.

## Les deux forfaits, et pourquoi ils ne se confondent pas

Le règlement en connaît deux, et l'interface doit les distinguer : sinon
l'arbitre qui veut sanctionner une absence sur **une** rencontre sort l'équipe du
tournoi entier.

| | Forfait sur une manche | Forfait sur tout le reste du tournoi |
| --- | --- | --- |
| Geste | dialogue de score → « Déclarer un forfait sur cette manche » | classement → bouton « Forfait » (« Abandonner » pour son propre engagé) |
| Route | `POST /api/admin/matches/[matchId]/resolve` | `POST /api/tournaments/[id]/forfeit` |
| Écrit | `forfeit_team_id` + score plein sur **ce** match | statut `FORFEIT`, capital à 0, match en cours clos |
| Suite | l'équipe reste en lice et joue la manche suivante | l'équipe n'est plus appariée |
| Au classement | capital amputé du score plein | « Forfait (Mn) », et « Forfait — retirée » dans la colonne « MANCHE n » |

Le premier est ouvert à tous les formats de tournoi ; le second n'a de sens que
là où l'on reste en lice sans être éliminé par une défaite (Ronde
suisse, Tournoi annuel — `FORMATS_WITH_FORFEIT`).

## Cases manche par manche — la source des vues du classement

`replayEnduranceDetailed` produit, dans le même parcours que le classement, une
case par équipe et par manche (`EnduranceRoundCell`). Trois natures, et non une
seule valeur numérique tolérant les trous :

| Case | Sens |
| --- | --- |
| `POINTS` | capital à l'issue de la manche (0 compris : la manche qui vide le capital affiche ce zéro) |
| `FORFEIT` | manche couverte par un forfait de tournoi — de la manche du retrait jusqu'à la fin |
| `OUT` | l'équipe était déjà éliminée, elle n'a pas disputé cette manche |

Chaque case porte aussi, depuis la refonte du plateau, le **rang** de l'équipe
à l'issue de la manche (ordre de `assignRanks` : actives par `compareEndurance`,
puis sorties) et son **bilan cumulé** (`wins` / `losses` / `draws`). Ces champs
sont facultatifs : un instantané antérieur n'en porte pas, et la vue retombe
alors sur le capital. Ils alimentent les vues « Classement après la manche n »
(`ENDURANCE_RANKING_VIEWS.md`) sans second départage côté client.

L'historique n'est **pas stocké** : une correction de score le refait comme elle
refait tout le reste, sans colonne ni migration. Le statut de chaque case est lu
**au moment où la manche se referme** : une équipe éliminée à la manche 5 a bien
un capital à montrer pour les manches 1 à 4. La dernière case est celle de la
manche **en cours** et bouge à mesure que les scores tombent.

### Affichage

Le tableau « manche par manche » a été **retiré** : il doublait les vues du
classement, qui disent la même chose manche par manche avec le rang, les ▲▼ et
la rencontre de chaque équipe. Ses deux signaux y ont migré — le forfait se lit
au statut (« Forfait (M3) ») et dans la colonne « MANCHE n » (« Forfait —
retirée »), la pénalité au badge ambre à côté de l'endurance (cumul jusqu'à la
manche de la vue). L'en-tête, le bandeau de la manche en cours et les vues sont
décrits dans `ENDURANCE_RANKING_VIEWS.md` ; l'ordre et l'ouverture des volets de
manche dans `ENDURANCE_ROUND_PANELS.md`.

Le volet « Évolution de l'endurance » (replié, chargé au dépliage) trace ces
mêmes cases en courbes, du départ à la manche choisie : une case `FORFEIT` y
devient « FF » à côté d'une tête creuse, une case `OUT` ou un match à jouer une
tête creuse. Pour les lecteurs d'écran, il porte un tableau `sr-only` engagé ×
manche (`ENDURANCE_RANKING_VIEWS.md`, § Graphique).

## Retrait du tournoi (abandon / forfait général)

Pris en charge comme en Ronde suisse : le capital tombe à 0,
l'équipe sort, le classement est rejoué et la manche suivante réappariée.

Le match en cours de l'équipe partie est **clos** au passage, attribué à son
adversaire avec `forfeit_team_id` et le score plein du format — sans quoi la
manche ne pourrait jamais se terminer et la suivante ne serait jamais appariée.

Le score plein peut vider le capital de l'équipe partie **dans la même manche**
que son retrait. Le rejeu applique alors les matchs *avant* les abandons, puis
laisse l'abandon écraser l'élimination qu'il vient de provoquer : au classement,
la décision humaine (`FORFEIT`) prime sur la conséquence mécanique
(`ELIMINATED`).

Le retrait se déclare depuis le classement de la vue du mode
(`EnduranceView`) : un représentant de l'engagé pour sa propre équipe — le bouton
dit alors « Abandonner » —, l'arbitrage (`can(user, "tournaments")`) pour
n'importe laquelle — le bouton dit « Forfait ». Mêmes règles que la
Ronde suisse, portées par `_lib/forfeit.ts` et
`POST /api/tournaments/[id]/forfeit`.

### Le retrait s'arrête à la phase qualificative

`forfeitEnduranceTeam` ne sait clore qu'un match de la **manche courante**
(`endurance_current_round`) : l'arbre final vit à partir de
`PLAYOFF_ROUND_OFFSET` (1000), hors de sa portée. Un abandon accepté en
play-offs marquerait l'équipe `FORFEIT` au classement tout en la laissant
engagée dans un match ouvert que rien ne viendrait jamais clore — et le rejeu
daterait son abandon d'une manche qualificative qu'elle avait en réalité jouée
et gagnée, puisque `eliminated_round` vaut alors la dernière manche générée.

Le refus est posé aux deux bouts : `EnduranceView` masque le bouton dès
`endurance.playoffsStarted`, et `forfeitEnduranceTeam` lève
`ENDURANCE_PLAYOFFS_STARTED` (→ 400) pour qui appellerait la route directement.

Un forfait de play-off se tranche donc **sur le match lui-même**, par
l'arbitrage (`adminResolveMatch` avec `forfeitTeamId`) : c'est le seul chemin
qui fasse avancer l'arbre.

### Et à un tournoi en cours

`forfeitSwissTeam` refuse un tournoi qui
n'est pas `RUNNING` ; la garde manquait au seul mode endurance. Le contrôle des
play-offs ci-dessus ne la remplace pas : un tournoi **clos faute de qualifiées**
garde `endurance_playoffs_started` à 0 (`startEndurancePlayoffs` le finit sur
place quand la qualification n'en rend pas deux), et l'abandon passait donc.

Il s'écrivait alors sur une archive — statut `FORFEIT`, capital à 0, manche
courante close — pour un tournoi que plus personne ne joue. L'interface refusait
déjà (`canForfeitTeam` exige `RUNNING`) : il n'y avait que le serveur à
convaincre, pour qui appelle la route directement.

Le contrôle d'état passe **avant** celui des play-offs : sur un tournoi terminé — qui a presque toujours son arbre lancé —
« le tournoi n'est pas en cours » est le vrai motif, et c'est celui que
l'interface affiche (`TOURNAMENT_NOT_RUNNING` → 400).

La ligne du tournoi est lue **sous verrou** (`FOR UPDATE`), comme en Ronde
suisse : une lecture ordinaire sert l'instantané de la transaction, qui
peut dater d'avant la clôture du tournoi par une transaction voisine — le
capitaine qui abandonne pendant que le dernier score se valide passerait la
garde. Une lecture verrouillante rend la dernière version validée et fait
attendre l'écrivain concurrent. Les deux gestes de **pénalité**, gardés par le
même état, la prennent aussi.

## Tests

- `tests/tournois/bg-survie.test.ts` — logique pure : barème, endurance,
  élimination immédiate, idempotence du rejeu, correction de score qui annule
  une élimination, départage par le classement précédent, tableau des play-offs.
- `tests/tournois/bg-survie-service.test.ts` — orchestration : seeding initial,
  génération des manches, tableau imposé, réconciliation, abandon, historique
  manche par manche exposé par `loadEnduranceMeta`.
- `tests/tournois/bg-survie-forfeit.test.ts` — les deux forfaits : score plein
  écrit sur un forfait ponctuel, cases « FF » du tableau, bilan de maps des
  fiches.
- `tests/tournois/bg-survie-playoff-repair.test.ts` — la relecture de l'arbre :
  tirage d'un tour, réécriture d'une demi-finale après correction d'un quart,
  suppression de ce qui en descendait, et refus de toucher à un tour entamé.
- `tests/tournois/bg-survie-playoff-timing.test.ts` — la bascule en play-offs
  attend la fin de la manche, l'abandon ne la bloque pas, et une manche périmée
  défaite ouvre l'arbre au lieu d'immobiliser le tournoi.

## Interactions avec le reste du moteur

- **Verrouillage des scores** — `dependentMatches` range `BG_SURVIE` avec la
  Ronde suisse : sans lien de bracket, toute manche ultérieure
  dépend des précédentes.
- **Finalisation générique** — `finalizeTournamentIfDone` ignore ce format, qui
  écrit lui-même son podium ; sinon un instant où tous les matchs sont terminés
  (entre deux manches) clôturerait le tournoi avec un classement d'élimination.
- **Réordonnancement du seeding** — figé au coup d'envoi (`SEEDING_ORDER.md`) :
  l'ordre est donc toujours posé avant que `bg_endurance_standings` ne soit
  semé, et l'amorçage le lit tel quel.
- **Pénalités d'endurance** — une entrée du rejeu au même titre qu'un abandon,
  posée sur la manche courante et refusée dès les play-offs lancés, dans les deux
  sens (poser comme retirer). Voir `ENDURANCE_PENALTIES.md`.

## Notes reprises de CLAUDE.md

Texte déplacé tel quel depuis `CLAUDE.md` (allègement du fichier chargé à chaque session).

- **Mode `BG_SURVIE` (« Tournoi annuel »)** : capital d'**endurance** (9 par défaut, réglable) — +1 par map gagnée, −1 par map perdue (un 3-0 déplace donc trois points, un 3-2 un seul : le barème n'est **pas** par match), **élimination immédiate à 0**. Un **forfait** vaut le score plein du format du tournoi (FT3 → 3-0, `forfeitMapCount`), et non un match blanc : les colonnes de score étant `NULL` sur un forfait arbitré, le barème se dérive du format. L'abandon se déclare depuis le classement d'`EnduranceView`, par un représentant de l'engagé ou par `can(user, "tournaments")`. Classement relu avant chaque manche (endurance puis **ordre du classement précédent**, pas le seed), appariement par couples adjacents, la mieux classée à gauche ; effectif impair → la dernière ne joue pas (aucune victoire d'office). La phase qualificative s'arrête à 8 équipes — ou, si le tournoi fixe un **plafond de manches** (`endurance_max_rounds`, `NULL` = aucun, comportement d'origine), à la manche dite : les 8 premières du classement sont alors qualifiées, **toutes les autres sortent**, capital en poche. Sous plafond, et **si le tournoi coche l'option** `endurance_early_exit` (décochée par défaut, éteinte sur les tournois d'avant), une équipe qui ne peut plus **mathématiquement** rejoindre le plateau est écartée sans attendre — critère volontairement conservateur (le **plancher** de `playoffSize` adversaires doit dépasser strictement son **plafond**, plafond de maps tiré du format de match ; en **saisie libre**, rien n'est acquis et personne n'est jamais écarté d'avance), et **abandonné** s'il laisserait un effectif impair *à qui il reste des manches* — un effectif impair fait chômer une équipe, et on ne prive pas une équipe en course pour sortir des condamnées qui le resteront la manche suivante. D'où un statut à part, `OUT_OF_CONTENTION` (« Hors course ») : l'écartée **garde son capital**, et « Éliminée » à côté de neuf points serait un contresens. Tout cela vit dans `replayEndurance` (`enduranceEliminationCut`), donc se défait avec une correction de score ou le retrait du plafond ; `reconcileEndurance` n'a **aucune branche** pour le plafond (le rejeu ayant ramené l'effectif à la cible, la bascule habituelle suffit), seul `generateEnduranceRound` garde un `roundLimitReached` pour qu'aucun chemin ne pose une manche de trop. Puis arbre imposé **8v4 / 6v2 / 1v5 / 3v7** + petite finale (manches numérotées à partir de 1000). Classement de départ = **classement du site** (cote Elo, `loadEntrantsBySiteRanking`) comme la Ronde suisse, sauf si le staff a réordonné les inscrites (`manual_seeding`). `reconcileEndurance` ne décide **rien au milieu d'une manche** : la fin de la manche courante (`roundIsComplete`) conditionne aussi bien l'appariement de la suivante que la bascule en play-offs — un seul score faisant tomber l'effectif actif sur la cible lançait sinon l'arbre en laissant les autres rencontres de la manche ouvertes à jamais. Une manche **périmée** (posée, jamais jouée, aux appariements réécrits par une correction en amont) est défaite puis *retombe sur cette même décision* : la défaire et sortir laissait le tournoi sans manche et sans arbre dès que la correction achevait la qualification. **L'arbre final se relit de la même façon** (`repairPlayoffBracket`) : `finalizePlayoffsIfDone` ne sait que *poser* le tour suivant, si bien qu'une fois les demies créées, corriger le vainqueur d'un quart n'en changeait plus les participantes — elles continuaient d'annoncer une équipe qui venait de perdre. Les tours de play-off sont donc parcourus du premier au dernier, chacun confronté à ce qui le décrit (le **classement** pour le premier via `planPlayoffFirstRound`, les **vainqueurs du tour amont** pour les suivants via `planNextPlayoffRound`) ; le premier tour périmé est réécrit — **sur place** quand le plan garde la même forme, un identifiant de match étant une adresse publique (lien profond, diffusion, horaire) — et tout ce qui en descendait est supprimé, faute de base. Un tour portant la moindre saisie n'est **jamais** réécrit. Poser l'arbre et le réparer passent par les mêmes fonctions pures et le même écrivain (`writePlayoffRound`) : une réparation ne peut pas produire un autre tableau qu'un lancement. Logique pure `lib/shared/bg-survie/`, orchestration `lib/server/tournaments/bg-survie/`, table `bg_endurance_standings`, rejeu complet comme la Ronde suisse. **Deux forfaits à ne pas confondre** : sur **une manche** (arbitrage, depuis le dialogue de score — l'équipe reste en lice, la manche est comptée au score plein du format par `forfeitMapCount`, désormais **écrit en base** par `adminResolveMatch` et non laissé à `NULL`) et sur **tout le reste du tournoi** (`POST /api/tournaments/[id]/forfeit` — capital à 0, plus jamais appariée ; refusé hors `RUNNING` comme en Ronde suisse, et le contrôle d'état passe **avant** celui des play-offs — un tournoi clos faute de qualifiées garde `endurance_playoffs_started` à 0, si bien que l'abandon s'écrivait sur une archive). Le classement se lit aussi **manche par manche** (`replayEnduranceDetailed`, jamais stocké, rang et bilan par manche compris) dans les vues du classement (`ENDURANCE_RANKING_VIEWS.md`) : une équipe retirée y porte « Forfait — retirée » à la place d'une rencontre. Voir `docs/features/BG_SURVIE_MODE.md`.
