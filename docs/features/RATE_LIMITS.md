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
| `OAUTH_START_RULE` | réseau | 600 / 15 min | Une salle de LAN (jusqu'à 300 joueurs × 2 essais) se connecte d'un coup derrière une adresse ; 120 aurait fermé la porte au 121e. Plus large que `DISCORD_CODE_REQUEST_IP_RULE` (120), qui borne un appel sortant vers le bot. |
| `OAUTH_CALLBACK_RULE` | réseau | 600 / 15 min | Chaque retour suit un départ ; borne la boucle qui ferait appeler Google, Discord ou Blizzard sans fin. Compté **après** le contrôle de l'état : un retour sans cookie d'état ou à l'état discordant (lien périmé, onglet rouvert) ne coûte rien. Le cookie d'état n'étant pas signé, un client qui fabrique le sien compte comme un vrai retour. |
| `ACCOUNT_REACTIVATE_RULE` | réseau | 20 / 15 min | Écran vu une fois après une connexion ; laisse une salle réessayer après une panne. Le ticket tient par ses 256 bits. |
| `RECRUITMENT_HIGHLIGHT_RULE` | réseau | 60 / min | Réponse en cache public une minute, plus appelée par aucune page : ne borne qu'une boucle. |
| `LANDING_READ_RULE` (étendue) | réseau | 180 / min | Pages de l'association, des bénévoles, du recrutement, textes du site : même plafond que l'accueil. |
| `UPLOAD_READ_RULE` | réseau | seau de 1 500 jetons, 40 / s | Un plateau de 64 engagés et l'annuaire ouverts par une salle tiennent dans la réserve ; l'optimiseur d'images et le cache `immutable` d'un an relisent rarement. La lecture interne de l'optimiseur (`/_next/image`) n'a pas d'adresse : elle n'est **pas** plafonnée par ce seau, seules les lectures directes de `/api/uploads/…` le sont. |
| `ACCOUNT_READ_RULE` | compte | 120 / min | « Mon profil », la page la plus chargée, fait six lectures : vingt chargements complets par minute. |
| `ACCOUNT_WRITE_RULE` | compte | 60 / 5 min | Une équipe se gère en quelques gestes, un match en demande un ou deux ; borne une boucle « rejoindre → quitter » (verrous, messages privés). |
| `STAFF_WRITE_RULE` | compte | 600 / 5 min, un seul seau (aussi les gestes de cast `caster` et de prod `prod` d'un match : un caster sur trente matchs dépasserait les 60 d'un joueur) | Une double élimination à 64 compte 126 manches lancées, saisies et validées (≈ 400 gestes), plus fantômes et seeding : un plateau saisi d'une traite tient dessous. |
| `ACCOUNT_SECURITY_RULE` | compte **et session** (`throttleAccountSecurity`) | 20 / 15 min | Fermer ses autres sessions, retirer un moyen de connexion, demander la suppression : hors du seau commun, qu'une session volée épuisait pour empêcher la victime de la fermer. Chaque session a son seau. |
| `ACCOUNT_SECURITY_ACCOUNT_RULE` | compte (toutes sessions) | 100 / 15 min | Plafond du compte sur ces mêmes gestes, pris après celui de la session : sans lui, vingt gestes par session ouverte. Une session volée seule (vingt au plus) ne l'épuise jamais. |
| `DATA_EXPORT_RULE` | compte | 3 / heure, réservé | La lecture la plus lourde qu'un compte puisse commander ; seul un export servi compte (`reserveRateLimit`, une panne rend sa place). Réponse d'échec : le seul code `EXPORT_FAILED` (500), la cause va au journal serveur. |
| `DATA_EXPORT_ATTEMPT_RULE` | compte | 10 / heure, jamais rendu | Tentatives d'export : une panne rend sa place au quota des trois exports, pas à celui-ci, qui borne un script relançant un export que la base surchargée fait échouer. |

**Déconnexion jamais plafonnée** : elle n'efface que la session de l'appelant
(une suppression indexée, le coût de la lecture de session de toute route
connectée) ; un plafond par réseau laissait un seul client d'une salle garder
ouvertes les sessions de tous. Les plafonds par réseau restants (départ OAuth,
réactivation) peuvent être épuisés par un client de la même salle, comme le
plafond réseau du code Discord : compromis assumé, la fenêtre est d'un quart
d'heure. `LANDING_READ_RULE` se compte par réseau dans **toutes** ses routes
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
