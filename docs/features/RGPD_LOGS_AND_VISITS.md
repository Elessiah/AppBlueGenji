# Journaux Discord et mesure d'audience sans données nominatives

Deux traitements gardaient plus que ce dont ils avaient besoin.

## Mesure d'audience — une empreinte qui ne remonte à personne

`bg_site_visits` rangeait `user_id` à côté de chaque visite d'un compte
connecté : qui avait vu quelle page, et à quelle heure, tant que le compte
vivait. La mesure d'audience n'en a jamais eu besoin — elle compte des
visiteurs **uniques**, pas des personnes.

- **La colonne `user_id` disparaît.** Seul reste `authenticated` (0/1) : « cette
  visite venait d'un compte connecté », sans dire lequel. `identifiedVisitors`
  se compte désormais sur les empreintes marquées connectées.
- **L'empreinte** est un HMAC-SHA-256 de la source (`u:<id>` pour un compte,
  `a:<ip>|<navigateur>` sinon) sous une sous-clé HKDF du sel
  (`hashVisitorIdentity`, étiquette `VISITOR_KEY_LABEL` ; audit PQ m5 — c'était
  un SHA-256 de `sel:source`) : même empreinte pour le même visiteur, d'où
  l'unicité. **C'est la clé qui la rend irréversible**, pas le hachage : un
  identifiant de compte se devine en quelques milliers d'essais, une IPv4 en
  quatre milliards. Le sel (`VISIT_HASH_SALT`, sans repli : absent, rien n'est compté) est
  un secret du serveur, absent de la base **et de ses sauvegardes** : une table
  lue ailleurs ne se rapproche d'aucune personne.
- **Sans secret en production, on ne compte pas** (`visitHashSalt` rend `null`,
  une erreur est journalisée une fois) plutôt que de compter avec la constante de
  repli, que n'importe qui pourrait renverser.
- **Migration** (`lib/server/database/data-migrations.ts`) : `authenticated` est ajoutée, reportée
  depuis `user_id IS NOT NULL`, puis `user_id` est retirée. Si le `DROP` est
  refusé, la colonne est **vidée** — c'est l'effacement qui est urgent.
- **La suppression de compte** n'a plus rien à détacher : les visites ne
  désignent aucun compte.

Limite connue : qui détient à la fois la base **et** le secret du serveur peut
encore retrouver un compte par énumération des identifiants. C'est la borne de
tout comptage d'uniques déterministe ; le secret ne quitte pas le serveur.

## Journaux Discord — aucun joueur, aucun membre du staff nommé

Le canal de logs, les alertes arbitre et les signalements partent dans un salon
Discord : un tiers, hébergé hors de l'Union européenne, dont le bot ne purge
ses messages qu'au bout d'un an (`BOT_STAFF_LOG_RETENTION_DAYS`). Règle, écrite une fois dans `lib/shared/log-privacy.ts` :

| Qui | Sur Discord | Dans pm2 |
| --- | --- | --- |
| Une **équipe** | son nom | — |
| Un **joueur** | « un joueur » — ni pseudo, ni `#id` (qui mène à `/joueurs/<id>`) | — |
| Un engagé de **tournoi individuel** | « un joueur » : son nom *est* un pseudo | — |
| Un membre du **staff** | « le staff » | `[staff-audit] <ligne Discord> — auteur : <pseudo> (#<id>)` |

**Seule exception — l'annonce #live d'un tournoi individuel** (décision de
l'utilisateur, 2026-10-14) : l'annonce publique d'un match diffusé
(`lib/shared/live-announcements.ts`, `LIVE_STREAMS.md`) nomme le joueur d'une
entrée individuelle par son **pseudo public BlueGenji** (`bg_users.pseudo`, lu
par `solo_user_id`, compte supprimé, invité sans compte d'un tournoi `SOLO` ou
inscription antérieure à la publication du changement qui l'annonce →
« un joueur »), passé par
`discordInline` — le pseudo de la fiche tel quel (pseudo Discord, BattleTag,
voire nom Google d'un compte Google d'avant le 30 septembre 2026 s'il n'a pas
été changé, ce que les textes disent), jamais un `#id`, comme un diffuseur nomme les
joueurs à l'antenne. Un match d'équipes n'y nomme que les équipes. Base :
exécution du service (l'annonce fait partie du tournoi individuel, registre T16), sans case à cocher ; la mention
d'inscription l'annonce, `/rgpd` et `PRIVACY_CHANGES` le déclarent. Journaux,
alertes, programme d'arbitrage et tout autre message Discord gardent « un joueur » —
y compris la citation d'une annonce échouée au canal de logs du bot, faite sur
la version sans pseudo que le site joint (`logMessage`) — dès que le bot déployé
la lit ; avant, la citation porte les pseudos (annonces #live coupées en
production tant que `LIVE_ANNOUNCEMENTS_ENABLED` n'est pas posée).
Depuis 2026-10-20, l'annonce est **un message par soirée** (`LIVE_STREAMS.md`) :
un match programmé de la soirée y figure, pseudo compris, avant son passage à
l'antenne, et chaque modification du message reprend le pseudo du moment
(entrée `2026-10-annonces-live-par-soiree` de `PRIVACY_CHANGES`). Le site ne
garde de la soirée que l'identifiant du message (`bg_live_evenings`, pas son
texte, effacée un jour après la fin de la soirée).

- **Un rédacteur ne reçoit jamais un nom nu** : les formateurs prennent un
  `LogEntrant` (`{ name, participantType }`) et le rendent par `entrantLabel`.
  C'est ce qui empêche une ligne ajoutée demain de publier un pseudo par mégarde
  — y compris par un libellé de match « A vs B » en tournoi individuel.
- **Inscription d'un joueur** : « 👋 Nouveau joueur — compte créé via Google. »,
  sans pseudo ni identifiant.
- **Signalements** : l'auteur est « un joueur de l'équipe X » (« un joueur » en
  individuel) ; la requête ne lit même plus `bg_users`.
- **Gestes du staff** (retrait d'un engagé, retour en arrière, suppression d'un
  tournoi, création d'un tournoi) : « par le staff » sur Discord, et la même
  ligne avec l'auteur sur la sortie standard, que pm2 range dans ses journaux —
  `publishStaffAction` (`lib/server/staff-audit.ts`) écrit l'audit **avant**
  l'envoi, qui reste au meilleur effort. Pour la modération :

  ```bash
  pm2 logs bluegenji --lines 1000 | grep staff-audit
  ```

- **Arbitre qui joue la manche** (litige tranché, résultat corrigé, abandon
  imposé à l'adversaire, validation automatique suspendue — décision du
  2026-10-20) : Discord ne reçoit que le tournoi et la nature du geste, staff
  anonyme — « ⚠️ Litige tranché par un membre du staff qui joue ce match ·
  « tournoi ». » (de même « Résultat corrigé », « Abandon imposé à son
  adversaire », « Validation automatique suspendue ») —, **ni manche, ni issue,
  ni nom d'engagé**. La ligne détaillée (manche, et sauf pour une suspension issue et noms d'équipe,
  aucun en individuel) et l'auteur ne vont que dans pm2 (`publishStaffAction(discord,
  actor, auditLine)`, `dispute-self-resolution.ts`). Avant de savoir si l'auteur
  joue la manche, chacun de ces quatre gestes (abandon imposé : une trace par
  manche qu'il clôt face à un adversaire connu, quelle que soit l'équipe retirée) laisse dans pm2 une trace courte
  — numéro du match et auteur nommé (`auditStaffAction`), **que l'arbitre joue
  ou non** ; un échec ensuite s'y dit avec l'auteur par son seul identifiant
  (« auteur #id »). Registre T05, entrée `2026-10-arbitre-qui-joue-le-match`.

- **Casts** (décision du 2026-10-27) : inscription, reprise et retrait d'un
  caster partent au journal sans **aucun** nom — « un caster », « le staff » —
  et sans ligne pm2 (`sendBotLog` seul, pas `publishStaffAction`) ; le caster
  retiré par un autre que lui reçoit le motif en message privé et en push
  (`CAST_NOTICES.md`).

- **Arbitrage désigné** (MR-2) : prise, désignation, retrait (par le staff, d'office
  ou sur opposition) et passage en autogestion partent au journal sans nom (« un arbitre », « le staff ») et
  sans ligne pm2 (`sendBotLog` seul). Seule exception : l'opposition à un
  arbitre (`/api/admin/referees/[userId]/objection`) nomme son auteur dans pm2
  par `publishStaffAction` (`MATCH_REFEREE.md`).

- **Check-in du match** (MATCH-CHECKIN, ex-MR-4) : message privé et push à
  **tous les joueurs** des deux engagées, avec les seuls noms d'équipe — ni
  BattleTag, ni tag Discord, ni pseudo ; « toi » / « ton adversaire » en
  tournoi individuel. pm2 n'en garde qu'un compte des non-remis quand le bot
  est injoignable (`MATCH_LOBBY_BRIEF.md`).

- **Autres gestes du staff** (même décision) : résultat validé, score
  enregistré, lancement forcé, hôte, diffusion, édition d'un
  tournoi, têtes de série, étape avancée, équipes fantômes, image et lien de
  diffusion — une ligne « par le staff » au journal, sans ligne pm2
  nominative (si la ligne ne peut être rédigée, pm2 garde `[staff-log]`, le
  geste et le numéro du match ou du tournoi, sans auteur — `STAFF_ACTION_LOGS.md`).
  Un litige tranché, un résultat corrigé ou une validation automatique
  suspendue garde en plus la trace nominative courte de
  `dispute-self-resolution.ts` ; un score qui suspend la validation n'écrit
  au journal que le tournoi (comme l'alerte ⚠️), pas le match.

- **Rediffusion et caster autonome** (NOTIFY-SOLO-REDIFF) : une rediff posée,
  changée ou retirée part au journal d'arbitrage (match, noms d'équipe, « un
  joueur » en solo, lien réduit à la vidéo et à son instant de départ) sans
  auteur — « le staff » ou « un caster » — et **nomme son auteur dans pm2**
  (trace courte `auditStaffAction` dès le commit, puis `publishStaffAction`), caster compris : ce
  n'est pas un geste d'inscription de cast (exception « Casts » ci-dessus),
  mais une publication sur la fiche d'un match (`MATCH_REPLAYS.md`). Le statut
  de caster autonome d'un autre membre changé par le staff part au journal
  (catégorie casts) sans nommer personne ; pm2 nomme l'auteur et le numéro du
  compte visé (`CAST_PLANNING.md`).

- Le **motif d'une pénalité** est saisi librement par l'arbitre et repris tel
  quel : il ne doit pas nommer de joueur.

L'historique du salon, écrit avant cette règle, est vidé à la main par
l'association.

## Suppression d'un compte

La demande écrit « 🗑️ Compte supprimé — suppression demandée, définitive sous
30 jours » (catégorie `signups`), sans pseudo ni identifiant ; chaque inscription
retirée ou forfait qu'elle entraîne écrit une ligne « un joueur supprime son
compte » (`registrations`) → `ACCOUNT_DELETION.md` § Suppression différée.

## Ailleurs

Le registre des traitements (`/rgpd/registre`, fiches T05 et T06) et le
récapitulatif présenté aux joueurs (`lib/shared/privacy-changes.ts`) disent la
nouvelle règle.

## Notes reprises de CLAUDE.md

Texte déplacé tel quel depuis `CLAUDE.md` (allègement du fichier chargé à chaque session).

- **Journaux Discord et visites sans données nominatives** (`lib/shared/log-privacy.ts` pur + `lib/server/staff-audit.ts`) : **règle pour toute feature future** — un message Discord (journal, alerte arbitre, signalement) ne porte **aucun pseudo de joueur** ni `#id` de joueur (« un joueur », y compris en tournoi individuel, où le nom d'un engagé *est* un pseudo — seule exception : l'annonce publique #live d'un tournoi individuel, qui porte le pseudo public), les **noms d'équipe** restent, et un **membre du staff** y est « le staff » tandis que son geste part nominatif dans pm2 (`publishStaffAction` → `[staff-audit] … — auteur : <pseudo> (#id)`). Les formateurs ne prennent jamais un nom nu mais un `LogEntrant` rendu par `entrantLabel`. Côté audience, `bg_site_visits` ne garde plus `user_id` (remplacée par `authenticated`) : l'empreinte salée rend un visiteur unique sans remonter à lui, et sans secret en production on ne compte pas. Voir `docs/features/RGPD_LOGS_AND_VISITS.md`.
