# Plafonds de débit

`lib/server/rate-limit.ts` (compteurs en mémoire d'un seul processus) et
`lib/server/api-guard.ts` (règles nommées, `enforceRateLimit`, `throttleNetwork`,
`takeRateToken`). Un refus est un **429 `TOO_MANY_REQUESTS`** avec `Retry-After`,
jamais une phrase ; l'interface l'annonce par toast (FR + EN). Une route OAuth
renvoie vers la page de connexion (`?error=rate_limited`), jamais du JSON.

## Seau borné (audit PQ m8)

Chaque règle tient au plus `maxKeys` clés (10 000 par défaut). Plein, le seau
**oublie sa plus ancienne fenêtre** (`overflow: "evict"`, défaut) au lieu de se
vider d'un coup : le vider rendait ses plafonds à tous, l'attaquant compris
(dix mille réseaux fabriqués suffisaient). `"refuse"` reste pour un registre
« déjà vu » où une clé nouvelle ne doit jamais passer avant une ancienne. La
réservation se fait en une instruction synchrone (`consumeRateLimit`), jamais
lue puis écrite après un `await`. Une clé épuisée se balaie en 30 s au plus.

## Clés

- **Réseau** (`throttleNetwork`, `clientNetworkKey`) : l'adresse IPv4, ou le
  réseau /64 en IPv6 (un appareil IPv6 change d'adresse dans son /64 à volonté).
  Requête sans adresse (appel interne) : non plafonnée.
- **Compte** (`enforceRateLimit(rule, user.id)`) : l'identifiant du compte,
  même pour un refus (chaque appel prend une place).

## Règles ajoutées par l'audit PQ (m9, m10, m11) et leurs nombres

| Règle | Clé | Plafond | Pourquoi ce nombre |
| --- | --- | --- | --- |
| `OAUTH_CALLBACK_RULE` | réseau (`reserveOAuthCallback` : IPv4, ou `/64` en IPv6), tous les retours | 600 / 15 min | Une salle de LAN (jusqu'à 300 joueurs × 2 essais) derrière une adresse ; borne la boucle de retours forgés (le cookie d'état n'est pas signé) qui ferait appeler Google, Discord ou Blizzard sans fin. Les **départs** d'une connexion ne sont pas plafonnés (un cookie et une redirection, ni base ni appel sortant, comme une page) : un seau par réseau laissait un client d'une adresse partagée (CGNAT, école) fermer la connexion à tous. |
| `OAUTH_CALLBACK_FAILED_NETWORK_RULE` | `/64` IPv6, **échecs seuls** | 60 / 15 min | Un seul `/64` (un foyer, un téléphone) qui forge des retours ne remplit qu'un dixième du seau d'échecs de son `/56` : chez un opérateur qui range un téléphone par `/64` dans un `/56` partagé, il faut dix abonnés hostiles pour fermer la connexion aux voisins (revue de sécurité PQ-2, cycle 3). Rendu comme les deux suivants. **Seul un code refusé par le fournisseur** (réponse 4xx autre que 429 à l'échange, `OAuthCodeRejectedError`, `lib/server/oauth-errors.ts`) compte comme échec : panne (5xx), étranglement (429), erreur réseau, `userinfo` en échec ou configuration absente sont rendus — une panne passagère pendant la rafale d'une salle derrière un seul `/64` ne ferme plus la connexion une fois le fournisseur rétabli (cycle 4). Le défaut de **configuration du site** n'est pas compté non plus (`invalid_client`, `unauthorized_client` lus dans le corps du refus, journalisés ; 401 au corps illisible) : un secret changé chez le fournisseur sans le `.env` ne laisse plus une salle fermée un quart d'heure après la réparation. Seuls 400 et 401 peuvent compter : un 400 au corps illisible compte, un 401 qui nomme `invalid_grant` aussi ; un autre 4xx (403 d'un pare-feu qui bloque l'adresse du serveur) ne compte pas (cycle 6). Un **429 du fournisseur met la porte en pause** (`pauseOAuthProvider`, durée de son `Retry-After`, 1 s à 10 min, 5 s sans valeur lisible) : le site ne l'appelle plus, le départ comme le retour rendent `unavailable` — qui propose un autre moyen de connexion — (rattachement : `OAUTH_FAILED`) sans rien compter ; la requête qui reçoit le 429 rend aussi `unavailable`. La pause vaut pour tous : des codes forgés en nombre peuvent la déclencher, mais elle ne fait que suivre l'étranglement que le fournisseur impose déjà au site, et un seau d'échanges commun, refusé une fois plein, serait une porte plus facile à fermer (cycle 6) — sinon des codes forgés, rendus, continuaient d'aller au fournisseur qui étranglait déjà le site, jusqu'à faire bannir l'adresse que le bot partage (cycle 5). |
| `OAUTH_CALLBACK_FAILED_RULE` / `OAUTH_CALLBACK_FAILED_WIDE_RULE` | `/56` / `/48` IPv6, **échecs seuls** | 600 / 2 400 par 15 min | Un abonné tient 256 `/64` (256 seaux du réseau) : ses retours forgés sont bornés par son `/56`, puis son `/48`. Réservés avant l'échange, **rendus** quand le fournisseur accepte le code : des voisins d'un même `/56` (opérateur mobile, un `/64` par téléphone) ne s'y partagent que leurs échecs. Un `/56` entier ne remplit qu'un quart de son `/48`. Limite assumée : dix `/64` (ou un `/56` et trois autres, pour le `/48`) qui forgent des retours ferment la connexion par fournisseur à leur `/56` (à leur `/48`) le temps de la fenêtre ; en IPv4, une adresse partagée ne se découpe pas : 600 retours forgés la ferment — le prix de la protection du fournisseur ; la connexion par code Discord reste ouverte. |
| `OAUTH_CALLBACK_SUBNET_RULE` / `OAUTH_CALLBACK_SUBNET_WIDE_RULE` | `/56` / `/48` IPv6, **tous** les retours | 3 000 / 12 000 par 15 min | Un retour réussi est rendu aux seaux d'échecs : un client qui enchaîne de vrais codes (son propre compte chez le fournisseur, autorisation déjà donnée) ne compterait sinon nulle part au-delà de son `/64`. Bien au-delà d'une soirée de tournoi. |
| `OAUTH_LINK_START_RULE` | compte **et session** | 60 / 15 min | Départ d'un **rattachement** (`intent=link`), compté après la lecture de la session (il faut la session pour la clé) : borne les rattachements lancés par une session, pas cette lecture (la même que toute page connectée). Par session, qu'aucune autre session ne peut épuiser. |
| `ACCOUNT_REACTIVATE_RULE` | **ticket** (empreinte, `reactivationThrottleKey`) | 20 / 15 min | Écran vu une fois après une connexion. Par ticket et non par réseau : un voisin d'adresse partagée ne peut plus fermer l'écran à la victime jusqu'à l'expiration de son ticket. Le ticket porte un sceau HMAC-SHA-256 (sous-clé de `LOGIN_CODE_PEPPER`, `isAuthenticReactivationToken`) : un cookie mal formé ou inventé est refusé sans lire la base ni ouvrir de seau — l'écran `/connexion/reactivation` aussi. Plus de seau par réseau des tickets introuvables (cycle 2) : un voisin d'adresse partagée le remplissait et fermait l'écran au vrai titulaire (cycle 3). |
| `RECRUITMENT_HIGHLIGHT_RULE` | réseau | 60 / min | Réponse en cache public une minute, plus appelée par aucune page : ne borne qu'une boucle. |
| `LANDING_READ_RULE` (étendue) | réseau | 180 / min | Pages de l'association, des bénévoles, du recrutement, textes du site : même plafond que l'accueil. |
| `UPLOAD_READ_RULE` | réseau | seau de 1 500 jetons, 40 / s | Un plateau de 64 engagés et l'annuaire ouverts par une salle tiennent dans la réserve ; l'optimiseur d'images et le cache `immutable` d'un an relisent rarement. La lecture interne de l'optimiseur (`/_next/image`) n'a pas d'adresse : n'importe quel client peut la provoquer et ce seau ne la borne **pas** (seules les lectures directes de `/api/uploads/…` le sont). Elle reste bornée autrement : l'optimiseur ne relaie que les adresses de `images.localPatterns` (`next.config.ts` : fichiers téléversés et images de `public/` **sans requête**, relais du logo d'un partenaire dont la route ne sert que la requête exacte `?v=<version du logo actuel>` : `v` absent ou faux, ou tout autre paramètre, est un 404), une seule qualité (`images.qualities: [75]`) ; un nom absent (128 bits, indevinable) ne coûte qu'une ouverture ratée, un nom présent un réencodage par largeur, puis le cache. Aucune route d'API n'est atteignable par l'optimiseur. |
| `QUARANTINE_IMAGE_READ_RULE` | compte (modération seulement ; un compte sans le droit reste sur `ACCOUNT_READ_RULE` avant son 403) | seau de 300 jetons, 5 / s | Aperçus des logos en quarantaine (`/api/admin/logo-quarantines/:id/image`), une image par carte de la liste des signalements : à part de `ACCOUNT_READ_RULE`, que ces images épuisaient avec les autres lectures du staff ; plusieurs rechargements d'une longue liste tiennent dans la réserve. Identifiant gardé une minute et demie au plus après la dernière requête (registre T17). |
| `ACCOUNT_READ_RULE` | compte | 120 / min | « Mon profil », la page la plus chargée, fait six lectures : vingt chargements complets par minute. |
| `ACCOUNT_WRITE_RULE` | compte | 60 / 5 min | Une équipe se gère en quelques gestes, un match en demande un ou deux ; borne une boucle « rejoindre → quitter » (verrous, messages privés). |
| `STAFF_WRITE_RULE` | compte | 600 / 5 min, un seul seau (aussi les gestes de cast `caster` et de prod `prod` d'un match : un caster sur trente matchs dépasserait les 60 d'un joueur ; la proposition d'une équipe fantôme et le retrait d'une invitation par le staff `tournaments`) | Une double élimination à 64 compte 126 manches lancées, saisies et validées (≈ 400 gestes), plus fantômes et seeding : un plateau saisi d'une traite tient dessous. |
| `ACCOUNT_SECURITY_RULE` | compte **et session** (`throttleAccountSecurity`) | 20 / 15 min | Fermer ses autres sessions, retirer un moyen de connexion, demander la suppression : hors du seau commun, qu'une session volée épuisait pour empêcher la victime de la fermer. Chaque session a son seau, **seul** plafond de la fermeture des sessions et du retrait d'un moyen de connexion. Sans plafond du compte, à dessein : un plafond commun se remplit par les sessions de l'attaquant et refuse à la victime le geste de reprise ; le total est borné par l'ouverture des sessions (plafonds des retours OAuth et du code Discord), et un geste refusé par l'état du compte (rien à retirer) ne coûte qu'une lecture. |
| `ACCOUNT_SECURITY_ACCOUNT_RULE` | compte (toutes sessions) | 100 / 15 min | **Demande de suppression seule** (`throttleAccountDeletion`, transaction lourde), pris après le seau de la session. Jamais sur la fermeture des sessions ni le retrait d'un moyen de connexion : une session volée qui rattache le compte de l'attaquant ouvre autant de sessions qu'elle veut, et cinq suffisaient à refuser à la victime le geste qui les ferme. |
| `DATA_EXPORT_RULE` | compte | 3 / heure, réservé | La lecture la plus lourde qu'un compte puisse commander ; seul un export servi compte (`reserveRateLimit`, une panne rend sa place). Réponse d'échec : le seul code `EXPORT_FAILED` (500), la cause va au journal serveur. |
| `DATA_EXPORT_ATTEMPT_RULE` | compte | 10 / heure, jamais rendu | Tentatives d'export : une panne rend sa place au quota des trois exports, pas à celui-ci, qui borne un script relançant un export que la base surchargée fait échouer. |

**Déconnexion jamais plafonnée** : elle n'efface que la session de l'appelant
(une suppression indexée, le coût de la lecture de session de toute route
connectée) ; un plafond par réseau laissait un seul client d'une salle garder
ouvertes les sessions de tous. Le retour OAuth reste plafonné par réseau : un client d'une même adresse
IPv4 partagée qui forge six cents retours en un quart d'heure peut l'épuiser,
comme le plafond réseau du code Discord — compromis assumé (il protège le
site d'un étranglement par le fournisseur), la fenêtre est d'un quart d'heure. `LANDING_READ_RULE` se compte par réseau dans **toutes** ses routes
(`throttleNetwork`), accueil compris.

Les règles plus étroites déjà posées (code Discord, signalement sans compte,
choix de cartes, scores, lectures de match…) gardent leur plafond propre.
Les appels du bot vers le site (`SITE_INTERNAL_TOKEN`)
et le seed (écritures directes en base) ne passent par aucune de ces règles.

## Invitations d'équipe (audit PQ m13)

`respondToInvitation` et `cancelInvitation` vérifient que l'appelant est
concerné **avant** de lire l'état : une invitation d'un autre répond
`INVITATION_NOT_FOUND` qu'elle soit en attente, acceptée ou inconnue — plus
d'oracle sur des identifiants étrangers. Les rôles de l'appelant dans l'équipe
se lisent **dans la même requête** que l'invitation : une lecture de plus pour
les seules demandes (REQUEST) les aurait distinguées des absents au temps de
réponse. Le plafond (`ACCOUNT_WRITE_RULE`)
vient ensuite, à la route.

## Données

Les clés ne vivent qu'en mémoire, jamais en base ni dans un journal : réseau
deux minutes au plus pour les fenêtres d'une minute, seize pour les fenêtres
d'un quart d'heure ; compte (et empreinte de session pour les gestes de
sécurité), au plus une heure et une minute (export), vingt-quatre heures et une
minute pour le plafond quotidien des signalements de problème. Registre
T17, `/rgpd` § journaux, entrée `2026-12-empreintes-sel-et-plafonds`.
