# Règles fondamentales d'autorisation

Ce document est la **référence unique** de ce qu'un utilisateur peut et ne peut
pas faire sur BlueGenji Esport, selon son identité et ses rôles. Il sert de
grille de lecture à la passe de sécurité (tâche 21 de `TODO.md`) : **toute
divergence entre ce document et le code est un bug**. Là où la formulation du
TODO est plus large que le code, la règle retenue est écrite ici, avec son
motif, dans la section du domaine concerné.

Deux systèmes de rôles **indépendants** cohabitent, et rien ne les mélange :

- les **rôles de plateforme** (`PlatformRole`) — staff du site : `ADMIN`,
  `ARBITRE`, `CASTER`, `COMMUNITY_MANAGER`, `RECRUTEUR`, `DEV` ;
- les **rôles d'équipe** (`TeamRole`) — position dans un roster : `OWNER`,
  `CAPITAINE`, `MANAGER`, `COACH`, `TANK`, `DPS`, `HEAL`.

Un `ADMIN` n'a **aucun** pouvoir sur la gestion d'une équipe dont il n'est pas
membre. Deux exceptions, et deux seulement : les équipes fantômes (§5), et le
**retrait d'un logo** au titre de la modération (§6.1) — un geste d'hébergeur sur
un contenu publié, qui ne touche ni au roster, ni au nom, ni aux inscriptions.
Un `OWNER` d'équipe n'a **aucun** pouvoir sur la plateforme.

---

## 1. Le socle

### 1.1 Authentification

- L'accès à tout l'espace `/(secured)/*` (`tournois`, `equipes`, `joueurs`,
  `profil`) et à quasiment toutes les routes `/api/*` exige une session.
- Sans session, la garde de `app/(secured)/layout.tsx` **ne redirige pas** :
  elle rend une carte « Connexion requise » en `200`, sans rendre ses enfants —
  aucun contenu protégé n'atteint la réponse.
- Une route API sans session répond `401 UNAUTHORIZED`, jamais 403 : le refus
  d'authentification et le refus de droits ne se confondent pas.
- La destination d'après connexion (`?redirect=`) n'accepte qu'un **chemin du
  site** (`lib/shared/safe-redirect.ts`) : pas de redirection ouverte vers un
  domaine tiers.
- `DEV_AUTH_USER_ID` court-circuite la session **uniquement** si
  `NODE_ENV === "development"`. Jamais en production, en test ni en staging.
- **Le code Discord se compte, et il se compte en base.** Six chiffres ne sont
  un secret que si les essais sont bornés : `bg_discord_login_challenges.attempts`
  existait sans être jamais relu, et rien ne plafonnait
  `/api/auth/discord/verify` — un tiers connaissant le pseudo Discord d'un joueur
  (public sur n'importe quel serveur) pouvait énumérer le million de
  combinaisons jusqu'à ouvrir sa session.

  Trois bornes tiennent désormais le secret, **toutes en base** :
  `MAX_DISCORD_CODE_ATTEMPTS` (5 essais par code, après quoi il est **brûlé**,
  correct ou non), `MAX_DISCORD_CODES_PER_WINDOW` (5 codes par compte et par
  quart d'heure) et `MAX_DISCORD_CODES_PER_DAY` (10 codes par compte et par
  jour, refus `TOO_MANY_CODE_REQUESTS_TODAY`), comptés **par usage** (connexion
  ou certification de tag : la connexion anonyme ne ferme pas la certification).
  Cette dernière tient la force
  brute **lente** : à l'échelle du seul quart d'heure, vingt-cinq essais rejoués
  sans relâche prenaient la session d'un joueur nommé avec ≈ 60 % de chances
  sur un an ; cinquante essais par jour ramènent ce risque à ≈ 2 %, au prix de
  dix messages privés quotidiens chez la victime. La rétention des codes
  expirés n'est jamais plus courte que cette journée, sans quoi la purge
  effacerait ce que le plafond doit compter.

  **Les deux se réservent, elles ne se relisent pas.** L'essai tient en une seule
  instruction — `UPDATE … SET attempts = attempts + 1 WHERE id = ? AND
  attempts < ?`, puis `affectedRows` — et non en une lecture suivie d'une
  écriture : séparées par un `await`, dix vérifications lancées de front lisaient
  toutes `attempts = 0` et comparaient toutes une combinaison. L'émission d'un
  code avait exactement la même forme (`SELECT COUNT(*)`, `await`, `INSERT`), sur
  la borne que ce document présente comme *celle qui tient réellement la force
  brute* : comptage et insertion vivent donc sous un **verrou nommé** porté par
  le compte visé (`lib/server/named-lock.ts`), ce qui fait attendre toute demande
  concurrente visant ce même compte — et aucune autre.

  Le remède évident, une transaction à `SELECT … FOR UPDATE`, **ne convient pas
  ici**, et il a fallu une vraie base pour le voir : sur la plage vide d'un
  compte sans ligne, chaque transaction pose un verrou d'intervalle sur la même
  plage puis demande, pour insérer, une intention qui entre en conflit avec celui
  des autres. Douze demandes lancées de front rendaient onze `ER_LOCK_DEADLOCK`
  et **un** code, là où cinq étaient attendus. C'est la raison d'être de la règle
  de travail « valider aussi en conditions réelles » : aucun test à base simulée
  ne pouvait montrer cela.

  Les plafonds de débit (`DISCORD_CODE_VERIFY_RULE`, `DISCORD_CODE_REQUEST_RULE`,
  `DISCORD_CODE_REQUEST_IP_RULE`) sont une première ligne gratuite, **pas** la
  garantie : ils vivent dans une `Map` d'un seul processus dont le seau se vide
  entièrement dès qu'on lui fabrique dix mille clés (`rate-limit.ts`), et la clé
  est justement un identifiant que l'appelant choisit. Celui par IP a un rôle
  propre : il est posé **avant** la résolution du pseudo, seul moyen de borner
  l'appel sortant vers le bot que cette route anonyme déclenche — et il est
  **large**, une IP n'étant pas une personne (un tournoi en réseau local sort
  tout entier par la même).

  **L'axe d'un plafond dit qui il refuse.** Celui de la *demande* porte sur le
  compte visé, à dessein : ce qu'il protège est le téléphone de la victime, que
  chaque appel fait vibrer. Celui de la *vérification* a été posé sur le même
  axe, et s'est retourné contre elle — la route est anonyme, et dix codes
  bidon fermaient la connexion d'un joueur nommé pour un quart d'heure. Sa clé
  est donc le **couple (défi visé, IP appelante)** : l'attaquant ne plafonne que
  lui-même, et le
  décompte des essais reste, lui, porté par le code en base — changer d'IP n'en
  donne pas un de plus.

  Un code neuf **rend le précédent du même usage inatteignable par sa seule
  existence** : `consumeDiscordLoginChallenge` refuse un défi qu'un plus récent
  du même usage (`purpose`) a remplacé. Rien n'est écrit, donc
  rien ne peut échouer à mi-chemin — et le geste symétrique est ce qui compte :
  un envoi raté **supprime** sa ligne (`discardDiscordChallenge`), sans quoi la
  mort-née resterait la dernière et masquerait le code que le joueur tient de sa
  demande précédente, refusé comme invalide en lui brûlant ses cinq essais. Rien
  n'est invalidé *avant* l'envoi, pour la même raison inverse : l'ancien tué et
  le neuf jamais reçu laissaient le joueur sans rien du tout.

  **La demande de code n'est pas un oracle.** Elle rendait, à tout appelant
  anonyme et pour n'importe quel pseudo, l'identifiant Discord résolu et
  `isNewAccount` — c'est-à-dire si la personne a un compte BlueGenji —, alors
  que l'annuaire est derrière une connexion et que le flux public du bot masque
  ces identifiants comme des coordonnées. Elle ne rend plus que le **jeton du
  défi**, qui ne désigne personne, sous la même forme que le compte existe ou
  non. La vérification désigne le défi par ce jeton et relit l'identifiant
  **de la ligne** une fois le code juste (`consumeDiscordLoginChallenge`) ; un
  défi que suit un défi plus récent pour le même compte est refusé, comme la
  lecture par compte ne le verrait jamais. Le jeton est **imprévisible**
  (24 octets aléatoires, seule son empreinte en base,
  `bg_discord_login_challenges.lookup_hash`) : le numéro de ligne, séquentiel,
  se devinait, et cinq codes faux sur chacun des derniers numéros auraient
  brûlé tous les codes en vol du site sans connaître personne.

  **La certification du tag non plus.** `POST /api/profile/discord` (et
  « Mettre à jour mon pseudo », `POST /api/profile/discord/handle`) rejouait
  cet oracle pour tout membre connecté sans `discord_id` : pour n'importe quel
  pseudo, `DISCORD_ALREADY_LINKED` disait — **avant** tout message privé, donc
  sans trace chez l'intéressé — que ce Discord avait un compte BlueGenji, et
  `CODE_SENT` rendait l'identifiant résolu. La demande répond désormais de la
  même façon que le Discord soit rattaché ailleurs ou non, et ne rend que le
  **jeton du défi** (`challenge`) ; la confirmation désigne le défi par ce jeton
  (`consumeDiscordLoginChallenge`, comme la connexion) et relit l'identifiant
  sur la ligne. Le refus `DISCORD_ALREADY_LINKED` n'est plus rendu qu'à la
  **confirmation**, par l'index unique de `bg_users.discord_id`, donc à qui
  détient le code — c'est-à-dire le Discord. Contrepartie assumée : un code
  part vers un Discord déjà rattaché ailleurs, comme la page de connexion en
  envoie déjà à n'importe quel pseudo ; le plafond par compte visé
  (`DISCORD_CODE_REQUEST_RULE`) et les deux bornes en base s'appliquent.

- **Toute écriture sous `/api/` vérifie sa provenance.** `SameSite=Lax` ne
  protège les routes authentifiées qu'à moitié : il refuse le cookie de session
  à un site **tiers**, pas à un **sous-domaine voisin** du même domaine, dont
  la requête est *same-site*. Un tel sous-domaine — compromis, ou confié à un
  tiers — faisait donc agir la session d'un membre ou du staff sur n'importe
  quelle route authentifiée, routes d'administration comprises (§7), et
  plusieurs n'ont même pas de corps (inscription, adhésion, départ d'équipe,
  forfait, avancée d'un tournoi, lancement forcé). Le middleware
  (`middleware.ts`, `apiWriteNeedsProvenance`) passe donc toute requête
  `POST`/`PUT`/`PATCH`/`DELETE` sous `/api/` par `rejectCrossSiteRequest`
  (`lib/server/request-origin.ts`) : **403** `CROSS_SITE_REQUEST` sauf
  `Sec-Fetch-Site: same-origin` (ou `none`), sinon un `Origin` qui est l'un des
  hôtes du site ; une requête qui ne porte ni l'un ni l'autre passe — aucun
  navigateur ne les omet tous deux sur une écriture inter-sites, et un client
  hors navigateur n'a pas de cookie de victime. Posé là, le contrôle couvre la
  route ajoutée demain. Les lectures (`GET`, `HEAD`, `OPTIONS` : rappels OAuth,
  flux SSE, images) ne sont pas regardées, et deux écritures **anonymes** sont
  exemptées, faute de session à faire agir : `/api/csp-report` (rapports émis
  par le navigateur lui-même) et `/api/visits`.

  **Le type du corps, là où il est lu.** `readJsonBody` refuse
  (`UNSUPPORTED_CONTENT_TYPE`, rendu en **415** par `fail` quel que soit le
  statut que la route demande) un corps qui n'est pas **déclaré** JSON

  (`application/json`, un type `+json`, `application/csp-report`), sans rien
  lire : un formulaire HTML ne sait envoyer que `text/plain`,
  `application/x-www-form-urlencoded` ou `multipart/form-data`. C'est une
  seconde ligne — le contrôle de provenance ferme déjà ce formulaire.

- **Les routes qui ouvrent ou ferment une session le reposent elles-mêmes.**
  Elles n'ont besoin d'aucun cookie pour agir, `SameSite` ne les protège donc
  de rien : un formulaire `enctype=text/plain` d'un site tiers, dont le nom de
  champ reconstitue un JSON, connectait la victime au compte de l'attaquant
  (code Discord de l'attaquant), ou la déconnectait. `rejectCrossSiteRequest`
  est appelé en première instruction des trois `POST` de `/api/auth/*`, avec
  en plus un refus en **415** d'un corps qui n'est pas exactement
  `application/json` — sans dépendre du périmètre du middleware.


- **Une réponse d'erreur ne porte qu'un code.** `fail` ne publie que ce qui a
  la forme d'un code (`lib/shared/api-error-code.ts`) : un message d'exception
  imprévu — mysql2, réseau, lecture du corps — devient `INTERNAL_ERROR` ou
  `INVALID_REQUEST`, et n'est lisible que dans les journaux du serveur.

- **Trois portes, et aucune ne se revendique par une adresse.** Le compte n'a
  pas de mot de passe : il s'ouvre par une identité OAuth rattachée — `google_sub`,
  `discord_id`, `blizzard_sub` — et, pour Discord, par le code reçu en message
  privé, qui passe par le *même* `discord_id`. Chaque colonne est donc une porte
  d'entrée, et `lib/server/account-identities.ts` en porte les deux règles.

  **On ne déplace jamais une porte.** Un compte dont l'identité d'un fournisseur
  est posée la garde : y rattacher une autre identité du même fournisseur est
  refusé (`PROVIDER_ALREADY_LINKED`), plutôt que de faire glisser l'identité de
  connexion d'un compte à un autre. C'est la règle que la certification Discord
  appliquait déjà sous le nom `DISCORD_ID_MISMATCH`, énoncée pour les trois.
  Symétriquement, une identité déjà détenue par un autre compte du site est
  refusée (`IDENTITY_ALREADY_LINKED`) : le `SELECT` donne le refus lisible,
  l'index unique de la colonne tranche la course.

  **On ne mure jamais la dernière.** Détacher le seul moyen de connexion ne
  délie pas un compte, il le **ferme** — définitivement, le site n'ayant aucune
  récupération par courriel. Le refus vit dans le module pur
  (`lib/shared/account-connections.ts`), partagé par l'écran qui met une phrase à
  la place du bouton et par la route qui répond **409** (et non 403 : la demande
  est légitime, c'est l'état du compte qui s'y oppose).

  **Ce que cela remplace.** La connexion Google rattachait une identité neuve
  (`google_sub` inconnu) à un compte du site sur la seule **égalité de chaîne**
  de l'adresse e-mail. Contrôler `email_verified` avait rendu ce rattachement
  honnête — sans lui, obtenir une identité Google affirmant l'adresse d'un membre
  ouvrait sa session en un clic, sans code ni plafond, le chemin d'entrée le plus
  court du site. Il restait que le site décidait qu'une adresse *est* une
  personne, sur la foi d'un fournisseur dont il n'est pas l'émetteur.

  Le geste que ce rattachement rendait — « j'entre par Discord, je veux aussi
  entrer par Google » — se fait désormais là où il se prouve tout seul :
  `/profil`, section « Applications connectées », où le joueur est **déjà
  connecté** quand il rattache, ce qui vaut mieux qu'une adresse. Une identité
  inconnue ouvre donc un compte neuf, et rien d'autre.

  **Corollaire : le site ne collecte plus d'adresse.** Le scope `email` a
  disparu de la demande faite à Google, et `bg_users.email` n'a plus aucun
  lecteur. Privée de son unique usage, une colonne d'adresses ne pesait plus que
  d'un côté — c'est ce qu'une fuite fait le plus regretter. Discord est demandé
  en `identify` seul, Blizzard en `openid` seul : ni adresse, ni liste de
  serveurs. Les lignes écrites avant cette règle gardaient leur adresse ;
  la colonne a depuis été retirée, ce qui les a effacées du même geste (voir
  `docs/DATABASE_SCHEMA.md`).

  **L'intention d'un aller-retour est scellée à l'aller.** `LOGIN` ouvre une
  session, `LINK` rattache au compte connecté ; la valeur vit dans le cookie
  d'état, jamais dans l'URL du rappel — lue là, elle serait choisie par
  l'appelant, et un `intent` retourné en `LOGIN` transformerait un rattachement
  en changement de session. La session est relue **au retour** aussi : dix
  minutes séparent les deux, et rattacher sur la seule foi du cookie poserait une
  porte d'entrée sur un compte que plus rien ne prouve être celui de l'appelant.
  Le cookie porte aussi le **fournisseur** : unique pour les trois portes, c'est
  le seul contrôle qui empêche un état obtenu sur l'une d'être reçu sur une
  autre.

  **Le revers du plafonnement, assumé :** qui connaît le pseudo Discord d'un
  joueur peut brûler ses codes et épuiser ses quotas, donc le tenir hors du
  chemin « code par message privé » par fenêtres d'un quart d'heure. C'est le
  prix de tout plafonnement d'un code à usage unique, très inférieur à celui
  d'une session ouverte par énumération — et il s'est allégé : un compte né par
  Discord garde désormais la porte **OAuth Discord**, qui ne dépend ni du bot ni
  d'un message privé. Chaque demande laisse par ailleurs une trace chez la
  victime, qui reçoit le message.

### 1.2 Les huit permissions

| Permission    | Domaine                                                          |
| ------------- | ---------------------------------------------------------------- |
| `tournaments` | Créer et gérer les tournois, arbitrer les matchs                  |
| `casting`     | **Lecture seule** de l'aperçu du plateau avant lancement          |
| `live`        | **Écriture** de l'état de diffusion d'un match (antenne, chaîne, rediff) |
| `showcase`    | Site vitrine + association                                        |
| `recruitment` | Annonces de recrutement                                           |
| `roles`       | Attribution des rôles de plateforme                               |
| `moderation`  | Signalements, retrait et quarantaine d'un logo ou d'un avatar (§6.1) |
| `dev`         | **Lecture seule** de la documentation développeur `/devdoc` (site et bot) |

### 1.3 Qui a quoi

| Rôle                | `tournaments` | `casting` | `live` | `showcase` | `recruitment` | `roles` | `moderation` | `dev` |
| ------------------- | :-----------: | :-------: | :----: | :--------: | :-----------: | :-----: | :----------: | :---: |
| `ADMIN`             | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ |
| `ARBITRE`           | ✅ | ✅ | ✅ | ❌ | ❌ | ❌ | ❌ | ❌ |
| `CASTER`            | ❌ | ✅ | ✅ | ❌ | ❌ | ❌ | ❌ | ❌ |
| `COMMUNITY_MANAGER` | ❌ | ❌ | ❌ | ✅ | ❌ | ❌ | ❌ | ❌ |
| `RECRUTEUR`         | ❌ | ❌ | ❌ | ❌ | ✅ | ❌ | ❌ | ❌ |
| `DEV`               | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ | ✅ |
| *(aucun rôle)*      | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ |

Les rôles sont **cumulables** : un compte `ARBITRE` + `RECRUTEUR` obtient
l'union des deux lignes. `ADMIN` est un super-rôle — `can()` lui rend `true` sur
toute permission, quel que soit le contenu de `roles`.

### 1.4 La règle d'écriture d'une garde

Un domaine scopé se protège **toujours** par `can(user, "<permission>")`, jamais
par un test direct de `user.isAdmin` — sinon l'arbitre, le caster ou le CM
perdent le droit qu'on vient de leur donner.

```ts
const user = await getCurrentUser();
if (!user) return fail("UNAUTHORIZED", 401);
if (!can(user, "tournaments")) return fail("FORBIDDEN", 403);
```

**Deux exceptions dans tout le projet** : la suppression définitive d'un
tournoi (§4.6) et l'annulation d'un abandon (§4.7) testent
`user.isAdmin === true`. L'attribution des rôles (§7) est
elle aussi réservée à `ADMIN`, mais elle l'exprime par sa permission —
`can(user, "roles")`, que seul `ADMIN` porte : même public, même règle
d'écriture que partout ailleurs.

---

## 2. Compte et profil

### 2.1 Ce qu'un utilisateur peut faire sur son propre compte

- Modifier son pseudo, ses tags de jeu, son pseudo Discord, sa majorité, ses
  réglages de visibilité, son ouverture au recrutement (`PATCH /api/profile`).
- Téléverser ou retirer son avatar (`POST` / `DELETE /api/profile/avatar`).
- Exporter toutes ses données personnelles (`GET /api/profile/export`, RGPD
  art. 20).
- Supprimer son compte (`DELETE /api/profile`, aperçu en lecture seule par
  `GET /api/profile/deletion`) — **effacé** s'il n'a laissé aucune trace
  (aucun match joué ni entrée solo inscrite, aucun tournoi organisé, aucune
  équipe vivante possédée),
  **anonymisé** sinon ; la session est détruite dans la foulée. Voir
  `docs/features/ACCOUNT_DELETION.md`.

Toutes ces routes agissent sur `user.id` **pris de la session**, jamais sur un
identifiant fourni par le corps de la requête : il n'existe aucun chemin pour
modifier le profil d'autrui.

### 2.2 Ce qu'il ne peut pas faire

- ❌ Modifier le profil, l'avatar ou les réglages d'un autre compte — aucune
  route ne l'expose, **pas même pour un `ADMIN`**. Seule exception : la
  modération (`moderation`, `ADMIN` seul) peut **retirer** l'avatar d'un joueur
  (`DELETE /api/admin/users/[id]/avatar`, ou depuis un signalement), sans rien
  pouvoir y mettre à la place (§6.1).
- ❌ Se donner des rôles : `POST /api/admin/users/[id]/roles` refuse en
  `400 CANNOT_MODIFY_SELF` quand la cible est l'appelant. Un compte sans `ADMIN`
  est de toute façon refusé en `403` avant d'y arriver. Seule exception : un
  administrateur règle ses propres rôles cumulables, sans jamais se retirer
  `ADMIN` (§7).
- ❌ Lire les champs qu'un autre a masqués (§2.3).

### 2.3 Informations privées d'un profil

`applyVisibility` masque, pour tout viewer qui n'est pas le propriétaire :

| Champ                       | Masquable | Réglage                      |
| --------------------------- | :-------: | ---------------------------- |
| Avatar                      | ✅        | `visible_avatar`             |
| Battletag Overwatch         | ✅        | `visible_overwatch`          |
| Tag Marvel Rivals           | ✅        | `visible_marvel`             |
| Majorité (`isAdult`)        | ✅        | `visible_major`              |
| Pseudo Discord              | ✅        | `visible_discord`, **certifié seulement** — et en plus une règle propre : certifié → administration et arbitrage ; non certifié → personne (§2.4) |
| Pseudo                      | ❌        | jamais masqué — il identifie le joueur en bracket, roster et feuille de match |

Le masquage est appliqué **côté serveur, à la source** : le champ masqué vaut
`null` dans la réponse, il n'est pas seulement caché à l'affichage.

**L'avatar masqué a un lecteur de plus : la modération.** Dans le panneau des
signalements (`listReports`, `GET /api/admin/reports`, permission `moderation`),
l'aperçu d'un joueur visé montre son avatar même masqué (`isModerator`,
`lib/server/content-reports.ts`) — sans quoi masquer son avatar masquait du même
geste le bouton qui permet de le retirer sur signalement. Le sélecteur de cibles
ouvert à tout membre qui rédige un signalement, lui, applique `visibleAvatarUrl`
comme partout ailleurs.

**Le BattleTag masqué d'un joueur présenté comme contact ne se lit que dans la fenêtre « Contacts » d'un match et
dans sa fenêtre de lancement** (celui d'un caster ou de l'arbitre désigné, aussi sur la page du match), qui la reprend au départ du match pour les
équipes et le caster (décision de l'utilisateur, 2026-10-19) ; la page du match
(`docs/features/MATCH_PAGE.md`) reprend celui de l'arbitre désigné et des casters
par la même lecture, aux mêmes lecteurs et aux mêmes moments. Masqué, il quitte la fiche, l'annuaire
et les rosters **pour tous**, arbitres et administrateurs compris : la fiche
(`getFullProfile`) ne le repose plus pour personne. `canViewBattletag`
(`lib/shared/battletag-visibility.ts`) ne l'ouvre qu'avec `sharesLiveMatch`, que
seul `lib/server/tournaments/match-launch-info.ts` pose en présentant les
contacts d'un match — aux mêmes durées que la fenêtre elle-même. Cette lecture
repose sur l'exécution du service — section « Contacts de match » des
conditions d'utilisation (v6) —, pas sur le consentement ; l'avertissement est
dit là où le BattleTag se renseigne et se masque (liste `HIDDEN_BATTLETAG_AUDIENCE` derrière le « i »,
`battletagNotice.warning`, notes Blizzard de `/connexion` et du profil).


| Lecteur                                                                     | Voit un BattleTag masqué |
| --------------------------------------------------------------------------- | :----------------------: |
| Le propriétaire du compte                                                   | ✅                        |
| Membre d'une des deux équipes, fenêtre « Contacts » (deux adversaires connus → fin du match), contact présenté | ✅ |
| **Caster inscrit**, fenêtre « Contacts », en lancement ou lancé              | ✅ (le temps du match seulement) |
| **Arbitre / administrateur** (permission `tournaments`), fenêtre « Contacts » de la carte, dès que les deux adversaires sont connus et jusqu'à la fin du match — ceux des équipes comme celui du caster (un arbitre qui joue le match lit en joueur) | ✅ |
| Arbitre, administrateur, `casting`, joueur, visiteur — partout ailleurs     | ❌                        |

**L'arbitre lit les contacts comme un joueur du match** (décision de
l'utilisateur, 2026-10-19) : la carte lui offre le bouton « Contacts » aux mêmes
phases (dès « À planifier », les deux adversaires connus — `launchStripControls`,
`canSchedule`), et `loadViewerMatchContacts` lui rend la même présentation, rôle
`REFEREE`, sans « Prêt » ; la modale de lancement ne lui présente rien — sauf
à l'**arbitre désigné** du match, une partie à part entière (rôle
`MATCH_REFEREE`, avec son « Prêt », `MATCH_REFEREE.md`). Les
contacts du caster lui sont rendus dès que les deux adversaires sont connus
(décision de l'utilisateur, 2026-10-21), quand les équipes ne les lisent que le
temps du match. Un arbitre qui joue le match lit en joueur (rôle `TEAM1`/`TEAM2`).

**Arbitre désigné** (`MATCH_REFEREE.md`) : le prendre exige la permission
`tournaments`, un tag Discord certifié et un compte Battle.net rattaché, et ne
pas jouer le match ; le confier, le retirer, l'autogestion (par match ou par
manche) et la première carte passent par `can(user, "tournaments")`. Son
pseudo et son BattleTag (même masqué, `sharesLiveMatch`, aux moments des
contacts du match) ne vont qu'aux deux équipes, aux casters du match et au
staff — jamais dans l'instantané.

Les contacts **du caster** (tag Discord certifié, BattleTag) ne sont présentés
aux équipes que le temps du match, symétriquement ; avant, la carte montre les
contacts des équipes sans les siens.

**Le caster d'un match est une partie du match, pas un titulaire de
`casting`.** La modale de lancement (`GET /api/me/match-launches`,
`lib/server/tournaments/match-launch-info.ts`) présente à **chaque partie** —
les deux équipes et le caster inscrit — les contacts des autres, BattleTag
masqué compris, et le BattleTag du caster aux deux équipes : c'est par lui
qu'on s'ajoute en jeu. L'exposition est voulue et déclarée
(`PRIVACY_CHANGES`, `2026-09-lancement-des-matchs` : « un nouveau public (le
caster) pour le BattleTag » ; registre T04) ; elle se limite à un ou deux
contacts par équipe, à chaque partie le temps du match (la modale ne s'ouvre
qu'au départ du match) ; la fenêtre « Contacts » de la carte les ouvre plus tôt
aux équipes et aux arbitres (tableau ci-dessus). Le ❌ de `casting`
ci-dessus vaut pour la fiche d'un joueur, pas pour cette modale. Voir
`docs/features/MATCH_LAUNCH.md`.

« Vivant » = tout état sauf `FINISHED`, la borne de
`tournamentGrantsContactAccess` : le besoin naît du tournoi et s'éteint avec
lui. L'administrateur n'a **pas** de passe-droit, à l'inverse du tag Discord
(§2.4) : le BattleTag a un réglage que le joueur garde en main. L'annuaire
(`listPlayers`) reste masqué — c'est la liste publique, et la question du match
y serait posée pour chaque ligne.

« À la source » veut dire **partout où le champ est lu**, et pas seulement dans
les deux lectures de profil. L'avatar en donne la mesure : `getFullProfile` et
`listPlayers` le masquaient bien, mais trois autres lectures allaient chercher
`bg_users.avatar_url` sans consulter le réglage — le roster d'une carte
d'annuaire (`listTeams`), celui d'une fiche d'équipe (`getTeamDetail`), et le
**logo d'une entrée solo**, recopié dans `bg_teams` puis servi jusqu'à la carte
du match en direct de l'accueil, que lit un visiteur sans compte. La règle est
donc écrite une seule fois, `visibleAvatarUrl` (`lib/shared/avatar.ts`), et les
cinq lectures y passent — les quatre du site et celle du jeu de test, qui
reproduisait la fuite à chaque exécution. Le propriétaire continue de voir la
sienne ; l'entrée solo, elle, est une valeur **stockée** servie à tout le monde,
elle n'a pas de lecteur à qui faire exception.

Une valeur stockée demande un **rattrapage**, et pas seulement une règle à
l'écriture : les entrées solo créées avant cette passe portaient déjà la copie,
et rien ne les aurait réécrites avant la prochaine inscription ou la prochaine
édition de profil de leur joueur. `lib/server/database/catch-ups.ts` vide donc ces
logos-là au démarrage, en une écriture idempotente rejouée à chaque fois — un
filet, pas une migration à cocher. Le chemin inverse (l'avatar redevient public)
est tenu par `syncSoloEntryIdentity`, appelé sur la bascule du réglage.

Retirer l'URL des réponses ne suffisait pas : le **fichier** restait sous
`public/uploads/avatars`, servi sans session par `/api/uploads/avatars/…` et par
le serveur statique, à la même adresse — quiconque l'avait vue avant le masquage
gardait l'image. La bascule visible → masqué **renomme** donc le fichier sous un
nouveau nom aléatoire (`rotateHiddenAvatarFile`, `lib/server/avatar-rotation.ts`,
appelé par `updateOwnProfile`) : l'ancienne adresse rend 404 partout, et seul le
titulaire, à qui sa fiche rend l'URL même masquée, apprend la nouvelle. Fichier
renommé avant l'écriture, remis en place si elle n'aboutit pas ; l'`UPDATE`
porte l'ancienne URL dans son `WHERE`, un téléversement concurrent n'est jamais
écrasé. Un fichier qu'une autre ligne désigne (logo de partenaire ou d'équipe
collé depuis l'adresse de l'avatar) est **copié** plutôt que renommé : cette
publication-là n'est pas celle du joueur, et la casser sans bruit n'est pas le
rôle de son réglage. Les variantes que l'optimiseur de `next/image` garde dans
`.next/cache/images` (servies par `/_next/image?url=<ancienne adresse>`, et
conservées par Next même quand la source répond 404) sont purgées au passage,
reconnues à l'empreinte de la source. Une écriture perdue contre un
téléversement concurrent **supprime** le fichier renommé au lieu de le remettre
en place, sans quoi l'ancien avatar reviendrait servi sans que rien ne le
désigne. Les avatars masqués **avant** cette règle se rattrapent une fois par
`NODE_ENV=production npm run rotate:hidden-avatars`. Seule limite, que rien ne
rattrape : la copie déjà gardée dans le cache d'un navigateur qui l'a affichée. `UserAvatar` retombe sur
l'initiale quand l'ancienne adresse ne répond plus (barre de navigation rendue
avant le masquage).

Deux points volontaires, à ne pas prendre pour des fuites :

- Les **badges de jeu** (OW / MR) restent affichés même quand le tag exact est
  masqué. « Joue à Overwatch » est une information d'appariement ; le battletag
  exact, qui permet de contacter le joueur hors du site, est une donnée de
  contact. Le réglage protège le second, pas le premier.
- Les **titres staff** (`displayRoles`) sont publics : un arbitre ou un caster
  doit être reconnaissable, c'est ce qui rend l'arbitrage opposable. En revanche
  `isAdmin` et le champ `roles` (celui qui sert à l'édition) ne sont renseignés
  **que pour un viewer administrateur**.

Ni le `google_sub`, ni le `discord_id`, ni le `blizzard_sub` ne sortent jamais
d'un profil consulté par un tiers ; ils n'apparaissent que dans l'export RGPD du
propriétaire. Aucune adresse électronique n'est plus stockée : la colonne
`bg_users.email` a été supprimée (`docs/DATABASE_SCHEMA.md`).

### 2.4 Le tag Discord — un public, et un réglage qui ne vaut que certifié

Le tag Discord a un public, décidé par `canViewDiscordTag`
(`lib/shared/discord-identity.ts`), et l'ordre des cas *est* la règle. La
certification l'ouvre à l'**organisation**, jamais aux autres joueurs : ceux-là
ne le lisent que si le propriétaire coche « Tag Discord » parmi ses réglages de
visibilité (`bg_users.visible_discord`, décochée par défaut). La case ne vaut
que pour un tag **certifié** — publier un tag que personne n'a prouvé ferait
écrire à un inconnu au nom d'un autre — et jamais pour un visiteur sans compte.

| Lecteur                              | Voit le tag                                    |
| ------------------------------------ | ---------------------------------------------- |
| Le propriétaire du compte            | Toujours, certifié ou non                      |
| N'importe qui, tag **non certifié**  | **Jamais**, administrateur compris              |
| Partie d'un même match (`sharesMatchLobby`) | Joueurs des deux engagées : dès que les deux adversaires sont connus, jusqu'à la fin ; caster inscrit, et équipes pour le caster : le temps du match ; arbitres (`tournaments`), par la carte, contacts des équipes comme du caster : dès que les deux adversaires sont connus, jusqu'à la fin |
| Administrateur                       | Toujours (tag certifié)                         |
| Permission `tournaments`             | Si le joueur est engagé dans un tournoi vivant  |
| Joueur connecté quelconque           | Si le propriétaire a coché « Tag Discord » (`visible_discord`) |
| `casting`, joueur (case décochée), visiteur sans compte | Jamais |

La clause « non certifié » passe **avant** les rôles, et ce n'est pas un détail
d'écriture : c'est elle qui protège les comptes qui ont saisi leur tag sous le
régime « visible de moi seul », et placée après elle serait oubliée au premier
rôle ajouté. La certification est facultative et porte le consentement à
l'exposition (`docs/features/DISCORD_VERIFICATION.md`) : elle ne s'obtient **que**
par un geste distinct sur `/profil` — un clic pour un compte relié à Discord, qui
certifie le pseudo que Discord a nommé, un code en message privé sinon. **Se
connecter par Discord ne certifie pas** : la connexion enregistre le pseudo, non
certifié, donc invisible de tous. Elle se perd à toute modification du tag, et se
retire en retirant son tag.

« Tournoi vivant » = tout état sauf `FINISHED` : le besoin de joindre un joueur
naît du tournoi et s'éteint avec lui. Le fait est **global**, pas relatif au
lecteur — un arbitre arbitre le site, pas un tournoi en particulier.

**Le tag et la certification sont deux faits distincts.** Le tableau ci-dessus ne
porte que sur le **tag** — la coordonnée, qui dit *comment* joindre. La
**certification** dit seulement *que le joueur est joignable* par l'organisation,
ne nomme personne, et s'annonce donc à tout lecteur d'une fiche
(`canSeeDiscordVerification`) : d'où l'affichage « Masqué ✅ ». Elle manquait au
capitaine dont le tournoi exige « tous les Discord vérifiés », qui lisait un refus
sans savoir qui de son roster devait encore certifier.

Le filtrage est posé **à la sortie** (`visibleDiscordTag`), comme celui de
l'avatar : un écran ajouté demain n'a rien à afficher plutôt qu'à se souvenir
d'une règle. Trois lectures y passent — `getFullProfile` (fiche d'un joueur, et
profil du titulaire lu par `GET /api/profile`), le panneau de contacts
d'un tournoi (`GET /api/admin/tournaments/[id]/contacts`, qui n'a plus que la
certification à appliquer, en SQL, puisque tout joueur listé est engagé dans *ce*
tournoi) et la modale de lancement d'un match (`GET /api/me/match-launches`, qui
seule établit `sharesMatchLobby` — lecteur partie du match aux durées du tableau
ci-dessus : équipes et arbitres dès que les deux adversaires sont connus, caster le
temps du match, contacts du caster aux équipes le temps du match et aux arbitres dès
que les adversaires sont connus). Rien de tout cela n'entre dans
`TournamentSnapshot`, qui est diffusé tel quel à tous les abonnés du flux.

---

## 3. Équipes

### 3.1 Rôles d'équipe et pouvoirs

| Action                                | `OWNER` | `MANAGER` | Autre membre | Non-membre |
| ------------------------------------- | :-----: | :-------: | :----------: | :--------: |
| Modifier nom / description / sigle    | ✅ | ❌   | ❌ | ❌ |
| Modifier / retirer le logo            | ✅ | ✅   | ❌ | ❌ |
| Inviter un joueur                     | ✅ | ✅   | ❌ | ❌ |
| Répondre à une demande d'adhésion     | ✅ | ✅   | ❌ | ❌ |
| Retirer une invitation envoyée        | ✅ | ✅   | ❌ | ❌ |
| Changer les rôles d'un membre         | ✅ | ✅ \* | ❌ | ❌ |
| Exclure un membre                     | ✅ | ✅   | ❌ | ❌ |
| **Inscrire l'équipe à un tournoi**    | ✅ | ✅   | ❌ | ❌ |
| Transférer la propriété               | ✅ | ❌   | ❌ | ❌ |
| Dissoudre l'équipe                    | ✅ | ❌   | ❌ | ❌ |
| **Retirer l'équipe d'un tournoi**      | ✅ | ✅   | ❌ | ❌ |
| Quitter l'équipe                      | ❌ \*\* | ✅ | ✅ | — |
| Demander à rejoindre                  | — | —     | —  | ✅ |
| Retirer sa propre demande             | — | —     | —  | ✅ |

\* Un `MANAGER` ne peut pas toucher aux rôles de l'`OWNER`
(`targetIsOwner && !requesterIsOwner` → `FORBIDDEN`).
\*\* L'`OWNER` doit d'abord transférer la propriété (`OWNER_MUST_TRANSFER`) ; il
ne peut pas non plus être exclu (`CANNOT_KICK_OWNER`).

La gestion d'une équipe n'est pas monolithique. La ligne de partage n'est pas
« propriétaire ou pas » mais **identité, propriété et existence d'un côté,
conduite de l'équipe de l'autre** : ce qui touche au nom, au sigle, à la
propriété ou à l'existence de l'équipe est `OWNER` seul ; ce qui relève de sa
conduite au quotidien — logo, membres, rôles, invitations, **et l'engagement en
tournoi** (§4.2) — est ouvert au `MANAGER`, c'est précisément le métier du rôle.
La règle se lit donc « **pas de gestion sans rôle de gestion** », et non
« `OWNER` seul partout ».

Règles structurelles qui tiennent quel que soit le rôle :

- Le rôle `OWNER` ne s'attribue **jamais** par la route des rôles : il est filtré
  de toute liste soumise (`filter(role => role !== "OWNER")`). Il ne se déplace
  que par `POST /api/teams/[id]/transfer-ownership`, appelé par l'`OWNER`
  lui-même, vers un membre existant, et jamais vers soi-même — ni vers un
  compte **supprimé** (`MEMBER_ACCOUNT_DELETED`) : l'anonymisation ne détache pas
  de l'équipe, et l'équipe n'aurait plus personne capable de la conduire.
- Un membre peut n'avoir **aucun** rôle (invitation sans rôle, rôles retirés) ;
  il choisit lui-même ses rôles de jeu (`COACH`, `TANK`, `DPS`, `HEAL`) par
  `PUT /api/teams/[id]/my-roles` (`updateOwnGameRoles` : soi seul, rôles de jeu
  seuls — `ROLE_NOT_SELF_ASSIGNABLE` sinon, `NOT_A_MEMBER` hors roster ; ses
  rôles de direction ne bougent pas). `MANAGER` et `CAPITAINE` restent donnés
  par l'`OWNER` ou un `MANAGER` (`TEAM_MEMBERS_UX.md`).
- Un utilisateur n'appartient qu'à **une** équipe active à la fois
  (`USER_ALREADY_IN_TEAM`) — contrôlé à la création, à l'invitation, à la
  demande d'adhésion et à l'acceptation. L'acceptation est **atomique**
  (`acceptIntoTeam`) : verrou sur la ligne du joueur, puis invitation réservée
  par un `UPDATE … WHERE status = 'PENDING'` — deux acceptations simultanées ne
  peuvent plus toutes deux passer. La **création** (`createTeam`) prend le même
  verrou, en toute première instruction de sa transaction, et y relit
  l'appartenance : lue sur le pool, deux créations lancées ensemble (deux
  onglets) — ou une création et une acceptation — passaient toutes deux.
- Les gestes qui réécrivent un roster existant — rôles
  (`updateTeamMemberRoles`), transfert de propriété, exclusion, départ — se
  jouent dans une transaction qui verrouille **la ligne de l'équipe**
  (`withTeamRosterLock`), après la ligne du destinataire pour un transfert
  (ordre d'`acceptIntoTeam` : joueur, puis équipe), et relisent les rôles sous
  ce verrou. Chaque écriture doit apparier exactement une appartenance en cours,
  sans quoi tout est défait (`MEMBER_NOT_FOUND`). Lus avant, les rôles
  laissaient une équipe **sans `OWNER`** (destinataire parti entre la lecture
  et l'écriture, ou rôles réécrits sans `OWNER` au moment même où il le
  recevait, ou nouveau propriétaire exclu ou parti), ou **avec deux** (deux
  transferts simultanés) — et le staff n'a aucun droit pour réparer une équipe
  réelle (§3.2). La **dissolution** (`softDeleteTeam`) prend la même ligne
  d'équipe et y **rejuge** son droit : `OWNER` relu sous verrou, ou fantôme
  relue fantôme pour le staff — sans quoi un vieil onglet de l'ancien
  propriétaire dissolvait l'équipe qu'il venait de transférer.
- Retirer une invitation ou une demande en attente (`cancelInvitation`,
  `DELETE /api/invitations/[id]`) revient à qui l'a émise, au sens de l'acte :
  la **gestion** de l'équipe pour une invitation, le **joueur** pour sa demande.
  Le destinataire, lui, répond (`respondToInvitation`).
- Une équipe dissoute (`deleted_at`) n'est plus gérable : son nom et son sigle
  sont libérés, ses membres détachés, mais son historique de matchs demeure.
- Il n'existe **aucun ajout direct** d'un membre : on invite, et l'invité
  accepte (`inviteToTeam`) — sauf si une demande de sa part était déjà en
  attente, que l'invitation valide alors sur-le-champ. Une fonction d'ajout
  forcé subsistait dans le service, sans route ni appelant, avec une règle qui
  n'était plus celle du document ; elle a été retirée plutôt que réparée.
- Ni une **équipe fantôme** ni une **entrée solo** ne se rejoint
  (`TEAM_NOT_JOINABLE`, 409) : ni l'une ni l'autre n'a de membre, donc personne
  n'a qualité pour répondre — la demande restait en attente à jamais et son
  auteur se voyait refuser toute autre équipe par `ALREADY_REQUESTED`. Une
  fantôme se reprend sur proposition du staff, `POST /api/teams/[id]/claim` (§5).

### 3.2 Ce qu'un joueur ne peut pas faire

- ❌ Modifier une équipe dont il n'est pas membre — `getMemberRoles` rend `null`,
  toutes les fonctions de gestion lèvent `FORBIDDEN`.
- ❌ Modifier une autre équipe que la sienne, même s'il est `OWNER` de la sienne :
  les droits se lisent **sur la ligne d'appartenance à l'équipe visée**, jamais
  sur un statut global.
- ❌ Se hisser `OWNER` d'une équipe où il est `MANAGER`.
- ❌ Toucher à quoi que ce soit en tant qu'`ADMIN` du site : les rôles de
  plateforme n'ouvrent aucun droit de gestion sur une équipe **réelle**. La seule
  dérogation vise les équipes fantômes (§5) ; le retrait ou la mise en
  quarantaine d'un **logo** par la modération (§6.1) n'est pas de la gestion,
  c'est le geste d'hébergeur sur un contenu signalé.

---

## 4. Tournois et matchs

### 4.1 Lire un tournoi

| Situation                                     | Sans rôle | `casting` | `tournaments` |
| --------------------------------------------- | :-------: | :-------: | :-----------: |
| Tournoi publié (`start_visibility_at` passé)   | ✅ | ✅ | ✅ |
| Tournoi **non publié**                         | ❌ 404 | ❌ 404 | ✅ |
| Liste `?scope=hidden`                          | ❌ 403 | ❌ 403 | ✅ |
| Aperçu du plateau avant lancement (`preview`)  | ❌ `null` | ✅ | ✅ |

Un tournoi non publié se refuse en **404, jamais 403** : sur un identifiant
consécutif et devinable, un « interdit » confirmerait l'existence qu'on protège.
La règle est posée à un seul endroit, `getVisibleTournamentSnapshot`, et
s'applique aux **deux** portes de lecture — le flux SSE (chemin nominal) et la
lecture REST de secours — ainsi qu'à la route d'image d'aperçu, servie hors des
mises en page.

Les routes d'écriture des joueurs (`register`, `report-issue`, `forfeit`,
`matches/.../report`, `matches/.../forfeit`) n'ont pas à contrôler l'**action** —
`validateDateOrder` garantit `startVisibilityAt <= registrationOpenAt`, donc un
tournoi caché est toujours `UPCOMING` et rien n'y est faisable —, mais elles
contrôlent la **visibilité** avant tout autre refus (`canActOnTournament`,
`lib/server/tournaments/write-visibility.ts`) : sans quoi leurs codes d'erreur
(`TOURNAMENT_NOT_FOUND` pour un identifiant inexistant, `REGISTRATION_CLOSED`,
`NOT_REGISTERED`… pour un tournoi en préparation) servaient d'oracle
d'existence. Même règle, même 404. Le compteur public de la vitrine
(`GET /api/landing/stats`) ne compte, lui aussi, que les tournois publiés.

### 4.2 S'engager

- Un joueur inscrit **son engagé** — son équipe active, ou lui-même en tournoi
  individuel (`resolveUserEntrantTeamId`). Il ne peut désigner personne d'autre :
  la route `POST /api/tournaments/[id]/register` ne prend aucun corps.
- **Engager une équipe demande d'en avoir la charge** : `OWNER` ou `MANAGER`
  (`hasTeamManagementRole`, `lib/shared/team-roles.ts`). Un joueur du roster est
  refusé en `403 NOT_TEAM_MANAGER`. Une inscription vaut promesse de se
  présenter : elle expose l'équipe entière à un forfait et occupe une place que
  d'autres attendent — c'est un acte qui engage l'équipe, au même titre
  qu'inviter ou exclure. Les rôles sont relus **dans la transaction**, sur la
  ligne d'appartenance : le droit se juge à l'instant de l'écriture, pas à celui
  où la page a été rendue.
- En **tournoi individuel**, la question ne se pose pas : le joueur n'engage que
  lui-même, par une entrée solo qui n'a ni membre ni rôle.
- Côté interface, la règle voyage dans le contexte du lecteur
  (`TournamentViewerContext.canRegisterEntrant`) : le bouton ne s'affiche pas là
  où le serveur refuserait, et une phrase prend sa place plutôt qu'un vide
  (`_lib/register-entry.ts`).
- Le staff `tournaments` inscrit des **équipes fantômes** en lot
  (`POST /api/admin/tournaments/[id]/ghost-registrations`), et rien d'autre : une
  équipe réelle ou une entrée solo se fait refuser par `NOT_A_GHOST_TEAM`.
- **Le tournoi peut poser des conditions** (`lib/shared/registration-filters.ts`) :
  un effectif minimal, une exigence de tag Discord **certifié** et une exigence
  de compte Battle.net **rattaché** (lue sur `blizzard_sub`, jamais sur le
  BattleTag saisi), ces deux dernières en `NONE` / `ANY_PLAYER` / `ALL_PLAYERS`.
  Cinq refus distincts (`REGISTRATION_FILTER_ERRORS`), en **409** — la saisie
  est bonne, c'est l'état de l'équipe qui ne convient pas, et il se corrige.
  L'effectif minimal ne s'applique pas en tournoi individuel. Deux portées à retenir : les **équipes fantômes** n'y sont pas soumises
  (le contrôle vit dans `registerCurrentUserTeam`, jamais dans le tronc commun),
  et une inscription **déjà enregistrée** n'est jamais relue. Voir
  `docs/features/REGISTRATION_FILTERS.md`.
- Signaler un problème (`POST .../report-issue`) est réservé aux **engagés** du
  tournoi (`NOT_REGISTERED` → 403), revérifié côté serveur.

### 4.3 Reporter un score (côté joueur)

`POST /api/tournaments/[id]/matches/[matchId]/report` n'accepte que ceci :

- ✅ le tournoi est `RUNNING` (`TOURNAMENT_NOT_RUNNING` sinon) ;
- ✅ l'appelant a un engagé dans ce tournoi (`NO_ACTIVE_TEAM` sinon) ;
- ✅ il **mène le match** au nom de cet engagé — `CAPITAINE`, `MANAGER` ou
  `OWNER`, les rôles qui le déclarent prêt (`canDeclareTeamReady`), le joueur
  lui-même en individuel (`NOT_TEAM_MATCH_LEADER` → 403). Reporter 0-3 contre
  soi est un forfait, et un report seul finit par faire foi : le geste n'est
  pas ouvert à une simple place au roster. Le capitaine en est, parce qu'il
  mène l'équipe dans la rencontre et doit pouvoir en dire le résultat (le
  check-in, hôte et réglages de la partie, va au propriétaire et aux
  managers) ; il reste
  exclu du forfait sur la manche et de l'abandon, qui engagent l'équipe hors
  de tout match joué ;
- ✅ **cet engagé est l'une des deux équipes du match** — sinon `NOT_IN_MATCH`.
  Le score est écrit dans la colonne de *son* camp (`team1_report_*` ou
  `team2_report_*`), déduite du match, jamais du corps de la requête ;
- ✅ le match n'est pas déjà tranché (`MATCH_ALREADY_COMPLETED`) et a bien deux
  engagées (`MATCH_NOT_READY`). « Tranché » se lit sur le **statut**
  (`isMatchPlayed`, `lib/shared/match-outcome.ts`), jamais sur la présence d'un
  vainqueur : un match nul n'en a pas et est pourtant terminé. Lu sur
  `winner_team_id`, ce refus laissait rouvrir toute rencontre close par une
  égalité — le statut repassait en `AWAITING_CONFIRMATION`, deux reports
  concordants réécrivaient le score, et le verrou de manche n'y opposait rien
  puisqu'il ne vit que du côté de l'arbitrage ;
- ✅ le match est **lancé** (`MATCH_NOT_LAUNCHED` → 409) : les parties se sont
  déclarées prêtes, l'arbitrage l'a forcé, ou le délai l'a fait partir
  (`lib/shared/match-launch.ts`, §4.9) — un match **à planifier** ou **en
  attente de départ** ne l'est jamais (§4.10) ;
- ✅ le score constitue un **résultat final** au format de la manche
  (`checkMatchScores`).

Deux reports concordants closent la rencontre, deux reports contradictoires
ouvrent un **conflit** qui part au canal arbitre. Un report **seul** fait foi à
l'échéance de `score_deadline_at` — mais cette échéance ne court qu'après une
**fin de série plausible** : `max(maintenant, lancement + 15 min × plafond de
maps du format — BO5 en saisie libre)` plus `SCORE_REPORT_TIMEOUT_MINUTES`
(`lib/shared/score-report-deadline.ts`), posée une fois au premier report. Elle
se lit sur le **format**, jamais sur le score déclaré : lue sur le score, un
« 1-0 » l'abrégeait et un « 99-98 » la repoussait de deux jours.
Sans ce plancher, un « 3-0 pour nous » déclaré à la seconde du lancement
l'emportait dix minutes plus tard, pendant que l'adversaire jouait encore sa
série. Un joueur ne peut donc en aucun cas :

- ❌ saisir le score d'un match où son équipe ne joue pas ;
- ❌ saisir un score pour l'équipe adverse ;
- ❌ écraser un résultat déjà validé.

### 4.4 Arbitrer (permission `tournaments`)

Réservé à `ADMIN` et `ARBITRE` :

- créer un tournoi (`POST /api/tournaments`) ;
- l'éditer (`PATCH /api/tournaments/[id]/edit`) — dans la fenêtre autorisée :
  tout tant qu'il est caché, huit champs une fois annoncé (`RESTRICTED_FIELDS` :
  nom, description, clôture des inscriptions, début, effectif maximal et les
  trois conditions d'inscription de §4.2), **rien** une fois lancé ou terminé ;
- l'avancer d'une étape par anticipation — ouverture des inscriptions, clôture,
  coup d'envoi (`POST /api/admin/tournaments/[id]/advance`) ;
- réordonner le seeding (`PATCH .../seeding`), jusqu'à la première saisie de
  score — borne jugée **sous verrou** (ligne du tournoi puis matchs, en toute
  première instruction ; rejouée sur interblocage), sans quoi un report concurrent était effacé par le
  plateau régénéré ;
- **retirer un engagé du plateau**
  (`DELETE /api/admin/tournaments/[id]/registrations/[teamId]`), jusqu'au début
  du tournoi (§4.8) ;
- enregistrer un score en cours de rencontre
  (`PATCH /api/admin/matches/[id]/scores`) et **valider un résultat**
  (`POST /api/admin/matches/[id]/resolve`), forfait d'une manche compris —
  **jamais un score avant le lancement** (§4.10) ;
- programmer l'heure d'un match (`PUT /api/admin/matches/[id]/schedule`) — c'est
  aussi **planifier** un match à planifier (§4.10) ;
- allumer ou éteindre la **planification des matchs par l'arbitrage**
  (`PUT /api/admin/tournaments/[id]/referee-scheduling`), à tout moment avant la
  clôture (§4.10), sauf l'éteindre sur un tournoi à poules ;
- désigner l'équipe hôte d'un match (`PUT /api/admin/matches/[id]/host`), le
  **lancer** sans attendre les « Prêt » (`POST /api/admin/matches/[id]/launch`)
  et retirer le caster inscrit (`DELETE /api/matches/[id]/caster`) — §4.9 ;
- poser et retirer une pénalité d'endurance (`POST` / `DELETE .../penalties`) ;
- forcer le forfait de n'importe quel engagé (`POST .../forfeit` avec `teamId`) ;
- reculer d'un stade (`POST /api/admin/tournaments/[id]/rollback`) ;
- fixer la chaîne officielle du tournoi (`PUT /api/admin/tournaments/[id]/live`) ;
- inscrire et gérer les équipes fantômes (§5).

Un `CASTER` n'a **aucun** de ces droits.

### 4.5 Diffuser (permission `live`)

`ADMIN`, `ARBITRE` et `CASTER` — et eux seuls — écrivent l'état de diffusion d'un
**match** : `PUT` / `POST /api/admin/matches/[matchId]/live` (chaîne,
déclencheur `AUTO` / `MANUAL` / `START_TIME`, ouverture de l'antenne). La
chaîne qu'y pose un compte reste rattachée à lui (retirée à la suppression du
compte), sauf celle d'un membre de l'organisation (`tournaments`) qui ne caste
pas déjà ce match quand il la pose : c'est le lien de l'organisation.

La **chaîne officielle du tournoi** est un autre droit : elle passe par
`PUT /api/admin/tournaments/[id]/live`, protégé par `tournaments`. Un `CASTER`
ouvre l'antenne d'un match, il ne décide pas de la chaîne du tournoi.

`live` ouvre aussi l'**inscription comme caster** d'un match
(`POST /api/matches/[matchId]/caster`), à une condition de plus que la
permission : un tag Discord **certifié** et un compte Battle.net **rattaché**
(`castBlockReason`, refus `CASTER_IDENTITY_REQUIRED` → 409 ; Battle.net en
Overwatch seulement : en Marvel Rivals, le tag Discord seul, refus
`CASTER_DISCORD_REQUIRED` → 409). Un joueur du match
ne peut pas le caster (`CASTER_IS_PLAYER`). Un match n'a **pas de nombre
maximal** de casters : chacun rejoint un stream du match ou ouvre le sien, et
les casters d'un même match reçoivent les contacts les uns des autres le temps
du match. On se retire soi-même (`DELETE`) ; l'arbitrage (`tournaments`) retire
n'importe quel caster en le désignant (`DELETE …?userId=`, sinon
`NOT_MATCH_CASTER` → 403). Voir `docs/features/MATCH_LAUNCH.md` § Casters et
streams.

**Aucun lien avec le match n'est exigé, et c'est une décision.** Tout porteur
de `live` peut s'inscrire sur n'importe quel match non terminé, et
reçoit alors les contacts de la modale de lancement (§2.3 : un ou deux joueurs
par équipe, BattleTag masqué compris). Ni assignation par l'arbitrage, ni
tournoi désigné, ni plafond de matchs simultanés : `live` est un droit de
diffusion **confié par le staff** (rôles `ADMIN`, `ARBITRE`, `CASTER`, attribués
par `roles`), et joindre les équipes du match qu'on diffuse fait partie de ce
métier. L'exposition est déclarée aux joueurs (`PRIVACY_CHANGES`
`2026-09-lancement-des-matchs`) et au registre (T04). La condition se
**rejoue à la lecture** : `GET /api/me/match-launches` relit en base les rôles
et l'identité de chaque caster inscrit (`castEligibilityBlock`, même règle que
`castBlockReason`) — un compte privé de `live`, au tag décertifié, sans
Battle.net ou supprimé ne reçoit plus de contacts, n'est plus présenté aux
joueurs, et, tant que le match n'est pas lancé, son inscription est retirée (`releaseIneligibleCast`, sous verrou et
après relecture), ce qui libère le lancement qui attendait son « Prêt ». La
même règle refuse son « Prêt » (`NOT_MATCH_PARTY`) et le tient hors de la
notification de départ. Le retrait volontaire (`DELETE`) et celui de
l'arbitrage (§4.9) restent inchangés.

`live` ouvre enfin la **rediff** d'un match terminé
(`PUT /api/admin/matches/[matchId]/replay`, lien YouTube posé seulement sur une
rencontre réellement disputée — `canHaveReplay`). Voir
`docs/features/MATCH_REPLAYS.md`.

`live` n'ouvre **rien d'autre** : ni score, ni horaire, ni seeding, ni édition.

### 4.6 Supprimer un tournoi

`DELETE /api/admin/tournaments/[id]` teste `user.isAdmin === true`. C'est l'un
des **deux** points du projet où le contrôle n'est pas une permission scopée
(l'autre : annuler un abandon, §4.7) : un arbitre gère un tournoi, il ne
l'efface pas. Le champ
`TournamentDetail.canDelete` transporte ce droit, distinct de `canManage`, par
les deux portes (flux + REST).

Aucune équipe ni aucun joueur n'est supprimé au passage — seules les lignes
portant un `tournament_id`, plus les rappels de match.

### 4.7 Abandonner

`POST /api/tournaments/[id]/forfeit` :

- un joueur ne peut forfaiter **que son propre engagé** — passer un `teamId`
  différent du sien est refusé en `403 FORBIDDEN` ;
- **et il lui faut la charge de l'équipe** (`OWNER` ou `MANAGER`,
  `hasTeamManagementRole`) : un joueur du roster est refusé en
  `403 NOT_TEAM_MANAGER`, exactement comme à l'inscription (§4.2). C'est la même
  règle parce que c'est le même engagement : retirer une équipe d'un tournoi la
  condamne — capital à zéro en Tournoi annuel, éliminée ailleurs — et rien ne le
  défait. Un `DPS` ne pouvait pas engager son équipe mais pouvait la désengager :
  le geste le plus lourd des deux était le moins gardé. En **tournoi individuel**
  la question ne se pose pas, l'engagé est le joueur lui-même ;
- le staff `tournaments` peut forfaiter n'importe quel engagé, sans cette
  qualité ;
- dans tous les cas, refusé hors `RUNNING`, et dès les play-offs d'endurance
  lancés.

**Annuler un abandon** — `DELETE /api/admin/tournaments/[id]/forfeits/[teamId]`
— teste `user.isAdmin === true` : décision du propriétaire du site, l'arbitre
déclare un abandon mais ne remet pas en lice. Champ `canCancelForfeit` du
contexte du lecteur, par les deux portes. Voir
`docs/features/FORFEIT_CANCELLATION.md`.

### 4.8 Retirer un engagé (avant le coup d'envoi)

`DELETE /api/admin/tournaments/[id]/registrations/[teamId]`, permission
`tournaments` : n'importe quel engagé. L'inscription est effacée, la place
rendue.

Le joueur se **désinscrit lui-même** par `DELETE /api/tournaments/[id]/register`,
dans la même fenêtre : son engagé seulement, avec la qualité qu'exige
l'inscription — `OWNER` ou `MANAGER` de son équipe active (`403
NOT_TEAM_MANAGER` sinon ; un capitaine ne retire pas son équipe), toujours en
individuel. Rôles relus sous le verrou de l'équipe. Voir
`docs/features/SELF_WITHDRAWAL.md`.

La fenêtre s'arrête **au début du tournoi**, bornes comprises
(`lib/shared/entrant-removal.ts`) : au coup d'envoi le tirage est fait, et retirer
une inscrite laisserait un match sans adversaire. Après, la seule sortie est
l'abandon (§4.7) — d'où deux gestes qui ne se recouvrent jamais, l'un avant et
l'autre après la même borne.

L'état est lu **deux fois**, stocké et calculé : le premier rattrape un tournoi
lancé par anticipation ou clos à la main, le second un tournoi dont l'heure de
début est passée sans que la colonne ait été recalée. Refus en `409`.

Aucune équipe ni aucun joueur n'est supprimé : ni la fantôme retirée du plateau,
ni l'entrée solo d'un joueur. Voir `docs/features/ENTRANT_REMOVAL.md`.

---

### 4.9 Lancer un match — les trois « Prêt »

Un match jouable entre en **lancement** à son heure de début (dès qu'il est
jouable s'il n'en a pas — sauf si le tournoi fait planifier ses matchs par
l'arbitrage, §4.10) et ne se joue qu'une fois **lancé**
(`lib/shared/match-launch.ts`, `docs/features/MATCH_LAUNCH.md`).
`POST /api/matches/[matchId]/ready` (`{ ready: boolean }`) accepte :

- ✅ le **caster inscrit** sur ce match ;
- ✅ pour une équipe, un membre **en cours** portant `CAPITAINE`, `MANAGER` ou
  `OWNER` (`canDeclareTeamReady`) — un autre joueur du roster voit la modale sans
  le bouton (`NOT_TEAM_READY_ROLE` → 403) ;
- ✅ en individuel, le joueur de l'entrée solo ;
- ❌ toute autre personne (`NOT_MATCH_PARTY` → 403) ;
- ❌ hors lancement (`MATCH_NOT_IN_LOBBY`) ou après lancement
  (`MATCH_ALREADY_LAUNCHED`), tous deux en 409 — un « Prêt » ne se retire plus
  une fois le match parti.

Une fantôme est prête d'office. Le match part quand toutes les parties attendues
sont prêtes (le caster seulement s'il y en a un), quand l'arbitrage le force, ou
d'office passé quinze minutes.

### 4.10 Planification par l'arbitrage — et aucun score avant le lancement

Option de tournoi `bg_tournaments.referee_scheduling`
(`lib/shared/match-planning.ts`, `docs/features/MATCH_PLANNING.md`). Allumée, un
match jouable sans horaire est **à planifier** (`TO_PLAN`) au lieu d'entrer en
lancement ; une date posée le fait passer **en attente de départ**
(`SCHEDULED`), puis en **lancement** à l'heure dite.

**Qui écrit quoi.**

| Geste | Route | Garde |
|---|---|---|
| Choisir l'option à la création | `POST /api/tournaments` (`refereeScheduling`, booléen strict — `INVALID_REFEREE_SCHEDULING` → 400 ; éteinte avec des poules : `GROUPS_NEED_SCHEDULING` → 400) | `tournaments` |
| Allumer / éteindre l'option | `PUT /api/admin/tournaments/[id]/referee-scheduling` (`{ enabled: boolean }`) | `tournaments` ; refusé sur un tournoi `FINISHED` (`TOURNAMENT_FINISHED` → 409), et à l'extinction sur un tournoi à poules (`GROUPS_NEED_SCHEDULING` → 409) ; **permis en cours** |
| Planifier (poser, déplacer, effacer la date) | `PUT /api/admin/matches/[id]/schedule` | `tournaments` — un `CASTER` (`live`) ne planifie **pas** |
| Lancer un match à planifier sans lui donner d'heure | `POST /api/admin/matches/[id]/launch` | `tournaments` — forcer vaut planification |

L'option **n'est pas** dans la liste blanche de l'édition
(`PATCH /api/tournaments/[id]/edit`) : une seule porte l'écrit sur un tournoi
existant, celle qui sait défaire les lancements — le formulaire « Modifier le
tournoi » qui porte la case l'appelle, sous la même permission. Elle se lit par tous sur la carte
du tournoi (`TournamentCard.refereeScheduling`) — c'est une règle du tournoi que
les engagés doivent connaître, comme ses conditions d'inscription.

**Effets de la bascule, sous verrou de la ligne du tournoi** (première
instruction) : allumer défait l'état de lancement (ouverture, « Prêt ») des matchs
jouables, **non lancés et sans date**, qui repassent à planifier ; les matchs déjà
**lancés** ne sont jamais touchés, et les manches à venir naissent à planifier. Un
match en lancement qui porte **déjà un score noté** par l'arbitrage s'est joué : il
est tenu pour lancé, jamais renvoyé à planifier (un score ne reste pas en base sur
un match où plus personne ne peut le saisir). Même règle pour la date. La bascule
n'est journalisée que si elle change réellement la valeur.
Éteindre ne réécrit rien : la phase se dérive, les matchs sans date entrent en
lancement. Poser une date qui fait **quitter le lancement** (date reportée dans
le futur, ou effacée option allumée) défait de même l'ouverture et les « Prêt »
posés pour l'horaire d'avant, sous verrou de la ligne du match — sans quoi le
délai de quinze minutes, déjà écoulé, lancerait le match d'office à sa nouvelle
heure.

**Aucun score avant le lancement — pour tout le monde, quelle que soit
l'option.** `SCORE_ENTRY_CLOSED_PHASES` (`TO_PLAN`, `SCHEDULED`) ferme la saisie
d'un **score** :

- ❌ joueurs : déjà refusés tant que le match n'est pas **lancé**
  (`MATCH_NOT_LAUNCHED`, §4.3) ;
- ❌ arbitrage (`PATCH .../scores`, `POST .../resolve` avec scores) :
  `MATCH_NOT_IN_LAUNCH` → 409. L'option du tournoi est relue en base par le
  service, jamais prise dans le corps ;
- ✅ un **forfait** (simple ou double, par l'arbitrage ; sur la manche, par un
  engagé qui mène le match) reste possible à toute phase : une équipe qui se sait
  absente n'a pas à attendre l'heure pour le dire ;
- ✅ la **correction** d'un match terminé reste possible (sa phase est `NONE`),
  sous le verrou de manche habituel (`match-lock`).

Côté interface, le dialogue d'arbitrage ferme les champs de score et déplie le
forfait sur un match qui n'est pas encore en lancement ; le serveur reste le
juge.

### 4.11 Vider un salon vocal d'équipe

Deux portes (`docs/features/MATCH_VOICE.md`, décisions D13 et D36) :

- **l'arbitrage** (`POST /api/admin/matches/[matchId]/voice/clear`) : permission
  `tournaments`, n'importe quel salon ouvert du match, jamais pour qui joue ce
  match (`VOICE_CLEAR_IS_PLAYER` → 403) ;
- **l'équipe** (`POST /api/matches/[matchId]/voice/clear`) : `OWNER`, `MANAGER`
  ou `CAPITAINE` (`canDeclareTeamReady` — le capitaine en est, contrairement à
  `hasTeamManagementRole`) de l'équipe visée (membre en cours), pour le seul
  salon de cette équipe ; rôle et salon lus en une instruction. Non-membre, membre sans ces rôles, équipe adverse, entrée solo :
  `VOICE_CLEAR_NOT_TEAM_LEADER` → 403, avant toute lecture du salon. Un membre du
  staff qui joue le match passe par cette porte pour son équipe.

Le bouton « Vider » de la page du match n'apparaît que là où le serveur
accepterait (`voiceClearRoute`), droits lus du contexte du lecteur
(`myTeamId`, `canCreateReportsForTeamIds`), servi par le flux comme par la
lecture REST.

## 5. Équipes fantômes et entrées solo

Une **équipe fantôme** (`bg_teams.is_ghost`) est une équipe sans joueur, créée
par le staff `tournaments` pour remplir un plateau ou inviter une structure.
C'est la seule dérogation d'administration sur une équipe, portée par le
paramètre `viewerManagesGhostTeams` des fonctions de `lib/server/teams/` :

- ✅ le staff `tournaments` crée, renomme, logote, inscrit en lot et dissout une
  équipe **fantôme** sans en être membre ;
- ✅ il peut la **proposer** à un joueur réel (`POST /api/teams/[id]/claim`) :
  une invitation portant `OWNER`, que le joueur **accepte** ou refuse. S'il
  accepte, il en devient `OWNER` — l'équipe cesse alors d'être fantôme, et la
  dérogation s'éteint avec elle ;
- ❌ il ne peut **pas** faire d'un joueur le propriétaire d'une fantôme sans son
  accord : engagé malgré lui dans un tournoi vivant, le joueur verrait son tag
  Discord certifié ouvert à l'arbitrage (§2.3) ;
- ❌ la dérogation ne s'applique **jamais** à une équipe réelle : le même staff
  n'a aucun droit sur une équipe qui a des membres (le retrait d'un logo par la
  modération, §6.1, relève d'une autre permission et d'un autre geste).

Une **entrée solo** (`bg_teams.solo_user_id`) représente un joueur dans un
tournoi individuel. Ce n'est pas une équipe : elle naît avec `is_ghost = 0`, se
fait refuser par `NOT_A_GHOST_TEAM` comme une équipe réelle, et reste exclue de
`/equipes`, du classement du site et du compteur d'équipes.

---

## 6. Vitrine, association, recrutement

| Domaine                                                         | Permission    | Rôles                        |
| --------------------------------------------------------------- | ------------- | ---------------------------- |
| Sponsors (`/api/landing/sponsors/*`)                             | `showcase`    | `ADMIN`, `COMMUNITY_MANAGER` |
| Association : bureau, piliers, stats, contact                    | `showcase`    | idem                         |
| Bénévoles (`/api/benevoles/*`)                                   | `showcase`    | idem                         |
| Textes éditables de la vitrine (`PATCH` / `DELETE /api/site-copy`) | `showcase`  | idem                         |
| Annonces de recrutement (`/api/recruitment/*`)                   | `recruitment` | `ADMIN`, `RECRUTEUR`         |

En **lecture**, ces contenus sont publics (`GET` sans garde) — c'est leur raison
d'être. Une seule nuance : `GET /api/recruitment` ne renvoie les annonces
masquées qu'à un porteur de `recruitment`.
Le relais de logo des partenaires (`GET /api/landing/sponsors/[id]/logo`) suit
la même borne que la liste : il ne relit que les partenaires **publiés**
(`active = 1`). Un brouillon énuméré par identifiant rend 404, et le serveur ne
télécharge pas l'image distante d'une ligne que personne n'a publiée.

Un `ARBITRE` ou un `CASTER` **ne peut pas** modifier le site vitrine, et un
`COMMUNITY_MANAGER` ne peut pas toucher aux tournois.

### 6.1 Modération (permission `moderation`, `ADMIN` seul)

L'association est **hébergeur** des contenus de ses membres : retirer le contenu
d'un tiers engage sa responsabilité, ce n'est ni un geste d'arbitrage ni un geste
de vitrine — d'où une permission propre, que seul `ADMIN` porte. Elle ouvre :

- le panneau des signalements (`GET /api/admin/reports`,
  `PATCH /api/admin/reports/[id]` : prise en charge, archivage, réouverture) ;
- la **quarantaine** (`POST /api/admin/reports/[id]/logo-quarantine`) et le
  **retrait immédiat** (`POST /api/admin/reports/[id]/logo-removal`) du logo
  d'une équipe ou de l'avatar d'un joueur **visés par le signalement** — refus
  `TEAM_NOT_TARGETED` / `USER_NOT_TARGETED` sinon ;
- le retrait direct, hors signalement, du logo d'une équipe
  (`DELETE /api/admin/teams/[id]/logo`) ou de l'avatar d'un joueur
  (`DELETE /api/admin/users/[id]/avatar`) ;
- la gestion des quarantaines (`/api/admin/logo-quarantines/[id]` : aperçu du
  fichier masqué, rétablissement, suppression définitive avant échéance) ;
- la lecture de l'avatar **masqué** d'un joueur visé, dans l'aperçu des cibles
  d'un signalement listé au panneau (§2.3).

Ces gestes **retirent**, ils ne remplacent jamais : la modération ne pose ni logo
ni avatar, ne touche ni au roster, ni au nom, ni aux inscriptions. L'équipe ou
le joueur est prévenu en message privé — avec le lien pour contester quand le
geste part d'un signalement, sans lien quand c'est un retrait direct. Voir
`docs/features/CONTENT_REPORTS.md` et `docs/features/LOGO_QUARANTINE.md`.

Côté membres, **signaler** n'exige aucun rôle (§8), **désigner des cibles** exige
un compte, et seules les personnes visées lisent le dossier
(`GET /api/reports/[id]`, sans jamais l'identité du signalant — **404**
`REPORT_NOT_FOUND` pour tout autre lecteur, comme pour un dossier inexistant :
un « interdit » confirmerait son existence) et le contestent (`POST /api/reports`,
`REPORT_NOT_CONCERNED` → 403 sinon).

---

## 7. Attribution des rôles

`POST /api/admin/users/[id]/roles` — **`ADMIN` strict** :

- ❌ un non-admin est refusé en `403`, quel que soit son cumul de rôles : aucun
  chemin ne permet de s'accorder ou d'accorder un privilège qu'on n'a pas ;
- ✅ un administrateur (colonne `is_admin`) règle **ses propres** rôles
  cumulables depuis « Mon profil », mais ne se retire jamais `ADMIN`
  (`CANNOT_REMOVE_OWN_ADMIN`, 400) — garde anti-auto-verrouillage ; l'écriture
  ne touche pas `is_admin` et échoue si l'administration lui a été retirée entre
  temps (`403`) ; tout autre compte reste refusé sur lui-même
  (`CANNOT_MODIFY_SELF`, 400) — `PERMISSION_ROLES.md` ;
- ✅ le corps est validé rôle par rôle (`isPlatformRole`) puis normalisé
  (`sanitizePlatformRoles`) : une valeur inconnue est écartée, jamais persistée ;
- l'appel **remplace** l'ensemble des rôles de la cible ; `ADMIN` est stocké dans
  `bg_users.is_admin`, les autres dans `platform_roles_json`.

Un administrateur **peut** promouvoir un autre compte `ADMIN` : c'est le seul
chemin de promotion, et il exige déjà `ADMIN`. Il n'existe donc aucune élévation
depuis un rang inférieur, et donc aucune escalade de privilège — `ADMIN` est le
sommet, la confiance qu'on lui accorde est totale par construction. La seule
garde utile à ce niveau est l'interdiction de se modifier soi-même, qui protège
de l'auto-verrouillage, pas de l'abus.

---

## 8. Ce qui n'est protégé par aucun rôle

Volontairement ouvert, à connaître pour ne pas le confondre avec un trou :

- `GET /api/landing/*` (stats, live, leaderboard, calendrier, ticker),
  `GET /api/association/*`, `GET /api/benevoles`, `GET /api/site-copy`,
  `GET /api/recruitment/highlight`, `GET /api/bot/*` — la vitrine publique.
- `POST /api/visits` — la mesure de fréquentation : anonyme par construction,
  seule une empreinte HMAC-SHA-256 est stockée, jamais l'IP. Bornée par un
  plafond de 30 insertions par IP et par minute.
- `GET /api/uploads/[...path]` — sert `public/uploads/`, avec refus de toute
  remontée de dossier et liste blanche d'extensions.
- `GET /api/landing/sponsors/[id]/logo` — relais du logo d'un partenaire
  **publié**, qui relit l'URL en base et ne prend qu'un identifiant (§6).
- `POST /api/reports` — signaler un problème, **sans compte** : plafonné par
  compte ou, à défaut, par IP (5 par demi-heure) — sans IP lisible (proxy qui
  ne pose pas `X-Forwarded-For`), pas de plafond, règle de `enforceRateLimit`.
  Désigner des cibles ou
  contester exige une session (401 sinon) — chaque cible reçoit un message
  privé, et un formulaire anonyme ferait écrire le bot à qui l'on veut.
- `POST /api/csp-report` — le collecteur des violations de la politique de
  sécurité du contenu, que le navigateur appelle sans session : plafonné par IP,
  journalisé une fois par cause et par heure, rien n'est stocké.
- Les routes d'authentification (`/api/auth/*`), par nature — ouvertes, mais
  **plafonnées** : voir §1.1 pour le code Discord, qui est un secret et se
  compte comme tel.

Ouvertes à **tout compte connecté**, sans rôle :

- `/api/push/*` — la clé publique et les sujets proposés au lecteur
  (`GET /api/push`), ses abonnements (`POST` / `DELETE /api/push/subscriptions`)
  et ses sujets (`PUT /api/push/topics`), toujours sur `user.id` pris de la
  session.

En revanche, l'annuaire des joueurs (`/api/players`) et celui des équipes
(`/api/teams`) **exigent une session** : ce sont des données de membres.

---

## 9. Les gardes qui ne sont pas des rôles

Des refus légitimes ne relèvent pas des permissions, et ne doivent pas être
« corrigés » en ajoutant un rôle :

- **Verrou de score** (`lib/shared/match-lock.ts`) — un score n'est plus
  modifiable, **y compris par un administrateur**, dès que la manche suivante
  porte la moindre saisie. La sortie est le retour en arrière (§4.4), pas un
  privilège. Le verrou ne se déclenche que sur un match **tranché**, et là aussi
  « tranché » se lit sur le statut : `checkDownstreamMatchesHaveNoScores`
  sortait sur `winner_team_id === null`, donc n'opposait **rien** à la réécriture
  d'un match nul — l'interface, elle, le donnait pour verrouillé
  (`isScoreEditLocked` juge sur `decided`), et c'était l'interface qui avait
  raison.
- **Fenêtres d'édition d'un tournoi** — `FULL` / `RESTRICTED` / `LOCKED` : aucun
  rôle n'ouvre `LOCKED`.
- **États du tournoi** — abandon et pénalités sont refusés hors `RUNNING` ; la
  correction d'un score, elle, reste permise sur un tournoi terminé (le
  classement se rejoue, le tournoi ne se rouvre pas).
- **Plafonds de débit** (`lib/server/rate-limit.ts`, réglages dans
  `lib/server/api-guard.ts`) — indépendants des rôles. Deux d'entre eux ne sont
  pas de simples garde-fous de charge mais des **contrôles d'accès** : ceux du
  code de connexion Discord (§1.1). Celui de la **demande** porte sur le compte
  visé et non sur l'appelant, précisément parce qu'une identité d'appelant se
  renouvelle ; celui de la **vérification** porte sur le couple (défi visé, IP
  appelante), sans quoi dix codes bidon fermeraient la connexion d'un joueur
  nommé. La borne qui tient réellement la force brute reste en base (§1.1).

---

## Voir aussi

- [`docs/features/PERMISSION_ROLES.md`](features/PERMISSION_ROLES.md) — le système de rôles
- [`docs/features/TOURNAMENT_VISIBILITY_ACCESS.md`](features/TOURNAMENT_VISIBILITY_ACCESS.md) — accès à un tournoi non publié
- [`docs/features/GHOST_TEAMS.md`](features/GHOST_TEAMS.md) — équipes fantômes
- [`docs/features/SOLO_TOURNAMENTS.md`](features/SOLO_TOURNAMENTS.md) — entrées solo
- [`docs/features/LIVE_STREAMS.md`](features/LIVE_STREAMS.md) — `live` vs `casting`
- [`docs/features/TOURNAMENT_DELETION.md`](features/TOURNAMENT_DELETION.md) — l'un des deux `isAdmin` du projet
- [`docs/features/FORFEIT_CANCELLATION.md`](features/FORFEIT_CANCELLATION.md) — l'autre
- [`docs/features/SAFE_LOGIN_REDIRECT.md`](features/SAFE_LOGIN_REDIRECT.md) — redirection d'après connexion
- [`docs/features/RGPD_DATA_RIGHTS.md`](features/RGPD_DATA_RIGHTS.md) — export et anonymisation
- [`docs/features/CONTENT_REPORTS.md`](features/CONTENT_REPORTS.md) — signalements et modération (§6.1)

## Notes reprises de CLAUDE.md

Texte déplacé tel quel depuis `CLAUDE.md` (allègement du fichier chargé à chaque session).

- **Rôles de gestion d'une équipe** (`lib/shared/team-roles.ts`, pur) : sur les sept rôles d'équipe, deux seulement donnent la main — `OWNER` et `MANAGER`. Les cinq autres sont **sportifs** : ils décrivent une place dans le roster, pas un pouvoir. La ligne de partage n'est donc pas « propriétaire ou pas » mais **identité, propriété et existence de l'équipe** d'un côté (nom, sigle, transfert, dissolution — `OWNER` seul) et **conduite de l'équipe** de l'autre (logo, membres, rôles, invitations, **l'inscription à un tournoi et le retrait du tournoi** — la paire). Engager une équipe vaut promesse de se présenter : cela l'expose entière à un forfait et occupe une place que d'autres attendent, d'où le même rang qu'inviter ou exclure — un `DPS` est refusé en `403 NOT_TEAM_MANAGER`. **L'abandon relève de la même qualité, et pour une raison plus forte encore** : il retire l'équipe du tournoi séance tenante — capital à zéro en Tournoi annuel, éliminée ailleurs — et rien ne le défait, alors qu'une inscription se défait justement par un abandon. Le geste le plus lourd des deux était pourtant le moins gardé : n'importe quel membre du roster pouvait désengager une équipe qu'il n'avait pas le droit d'engager. `hasTeamManagementRole` est l'**unique** implémentation, partagée par `userCanManageTeam` (gestion du roster), `registerCurrentUserTeam` (écriture, rôles relus **dans la transaction** avec l'équipe active : le droit se juge à l'instant de l'écriture), `resolveUserEntrant` (qui rend l'engagé **et** la qualité d'agir en son nom, sur la même ligne d'appartenance — un second appel les lirait dans deux états différents ; c'est par lui que passe l'abandon) et `canUserRegister` (qui ferme le bouton plutôt que de l'annoncer pour rien). Le **tournoi individuel** échappe à la règle : le joueur n'engage que lui-même, par une entrée solo qui n'a ni membre ni rôle. Côté interface, la qualité voyage dans `TournamentViewerContext.canRegisterEntrant` — elle tient à la personne, pas au plateau, donc le client la rejoue d'un instantané à l'autre au lieu de la recalculer — et `registerBlockedNotice` met une phrase là où le bouton aurait été, ce refus étant le seul qui ne se lise pas tout seul sur la page. Voir `docs/AUTHORIZATION_RULES.md` §3 et §4.2.
