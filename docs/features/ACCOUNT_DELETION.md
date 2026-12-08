# Suppression d'un compte

> **On efface ce qui ne laisse rien, on anonymise le reste.**
> `lib/shared/account-deletion.ts` (pur) + `deleteOwnAccount`
> (`lib/server/users/account-deletion.ts`).

## Le manque

La suppression n'avait qu'un seul geste : **anonymiser**. Le pseudo devenait
`compte_supprime_<id>` (c'est aujourd'hui un pseudo d'emprunt, voir plus bas), les identités (`google_sub`, `discord_id`,
`blizzard_sub`), les coordonnées de jeu et la certification partent, la ligne
reste avec `is_deleted = 1`.

C'est la bonne réponse pour un joueur qui a **joué**. Ses matchs, son palmarès
et le bilan de ses équipes se lisent sur des lignes qui le référencent : le
classement du site se rejoue depuis `bg_matches`, une équipe perdrait des
adversaires, une manche perdrait un engagé. L'effacer réécrirait l'histoire de
gens qui ne l'ont pas demandé.

Ce n'était pas la bonne réponse pour un compte **qui n'a rien laissé**. Un joueur
inscrit un soir, jamais engagé nulle part, repartait en laissant à l'annuaire une
ligne « compte_supprime_412 » pour toujours : rien à préserver, et une trace de
son passage qu'il venait précisément de demander d'effacer. Sur `/joueurs`, ces
lignes s'accumulaient en fin de liste — l'ordre est `is_deleted ASC, pseudo ASC` —
et comptaient dans « Profils référencés ».

## La règle

Un seul critère : **reste-t-il quelque chose qui référence ce compte et qui doit
survivre ?** Quatre traces le disent, et aucune n'est décorative.

| Trace | Pourquoi elle retient la ligne |
| --- | --- |
| `playedMatches` | Il a **joué** : un match compté (`playedMatchSql` — ni exemption, ni match fantôme, ni double forfait) d'une équipe dont il était membre pendant le tournoi (la fenêtre d'appartenance des statistiques), ou de son entrée solo. C'est la trace qui porte des statistiques, donc la seule qui justifie de garder la ligne sous un faux nom. Être au roster d'une équipe engagée ne suffit plus. |
| `soloRegistrations` | Son **entrée solo est engagée** dans un tournoi déjà commencé ou terminé : son nom d'engagé est le pseudo du joueur, l'effacement la laisserait nommer quelqu'un qui n'existe plus. Depuis la décision D12 (2026-11-02), une inscription à un tournoi **pas encore commencé** (`entrantRemovalBlockReason` nul), sans aucune ligne `bg_matches`, ne retient plus la ligne : elle est **retirée** avec le compte (`withdrawableSoloRegistrations`, `loadAccountDeletionFacts`) — mais seulement si **toutes** les inscriptions solo du compte le sont, sinon il est anonymisé comme avant. Trace à part de `playedMatches` parce que sa phrase l'est : une inscription jamais jouée ne laisse aucune statistique, la confirmation (motif `SOLO_REGISTRATIONS`) n'en promet donc pas. |
| `organizedTournaments` | Il a **créé** un tournoi. `bg_tournaments.organizer_user_id` est `NOT NULL` en `ON DELETE RESTRICT` : la base refuserait l'effacement, et un tournoi sans organisateur n'aurait plus de titulaire. |
| `ownedTeams` | Il est `OWNER` d'une équipe vivante. `bg_team_members` s'efface en cascade : l'effacer laisserait une équipe que personne ne peut plus renommer, dissoudre ni engager. |

Les deux dernières ne figuraient pas dans la demande et ne l'élargissent pas :
ce sont les cas où « effacer complètement » ne veut rien dire — la base refuse,
ou casse quelque chose d'autre.

La décision est **conservatrice** : dans le doute on anonymise, parce que les
deux erreurs ne se valent pas. Anonymiser à tort laisse une ligne de plus à
l'annuaire ; effacer à tort détruit ce que d'autres lisent, et rien ne le défait.

## L'effacement

Les cascades déjà déclarées font l'essentiel — sessions (`bg_user_sessions`),
appartenances (`bg_team_members`), invitations (`bg_team_invitations`, des deux
côtés) — et `bg_endurance_penalties.created_by` passe à `NULL`, la sanction
restant due.

Une chose demande un geste, parce qu'aucune clé étrangère ne la couvre.

**`bg_site_visits`**, qui en demandait un autrefois, n'est plus concernée : la
table ne garde aucun lien vers un compte (`docs/features/RGPD_LOGS_AND_VISITS.md`),
il n'y a donc rien à détacher.

**Le fichier de l'avatar** ne vit pas en base : `avatar_url` ne fait que le
désigner. Or les photos des fournisseurs OAuth sont **copiées** chez nous à la
connexion (`lib/server/user-avatar-import.ts`), si bien que presque tout compte
effaçable — inscrit, jamais engagé — en possède un sous
`public/uploads/avatars/`. La ligne partie, son chemin est perdu pour toujours
et l'image reste servie par `/api/uploads/avatars/…` : une donnée personnelle
publique que plus rien ne désigne, exactement le contraire de ce que la phrase
de succès promet. Le chemin est donc relevé **avant** l'écriture et le fichier
supprimé **après le commit** — un `unlink` ne se défait pas, et une transaction
annulée rendrait un compte vivant sans sa photo. Même geste à l'anonymisation,
qui met `avatar_url` à `NULL` : le fichier n'y survit pas davantage.

L'**entrée solo** compte comme un engagement *par elle-même* : `bg_teams
.solo_user_id` n'a volontairement pas de clé étrangère (une cascade effacerait
l'engagé, et avec lui l'historique des matchs), donc l'effacement du compte la
laisserait pendre sur un identifiant disparu.

Les trois questions sont posées en **une** requête, trois `EXISTS` indexés. Les
poser séparément laisserait un `await` entre elles : un tournoi créé entre la
deuxième et la troisième, et la ligne partirait quand même — sur une base qui la
refuse.

## La transaction, et le verrou

Lecture des traces et écriture vivent dans **une seule transaction**, ouverte par
un verrou sur la ligne du compte (`SELECT … FOR UPDATE`, en **toute première
instruction** : sous `REPEATABLE READ`, c'est la première lecture *ordinaire* qui
fige l'instantané, donc une trace lue avant le verrou daterait d'avant
l'attente).

Elle répond à deux choses distinctes.

D'abord à l'**état intermédiaire** : les écritures de la suppression (autrefois
le détachement des visites, aujourd'hui la purge des défis de connexion) et le
`DELETE` étaient des instructions autocommitées, si bien qu'un `DELETE` refusé
(verrou expiré, `RESTRICT`) laissait un compte à moitié défait.

Ensuite à la **course**, et c'est là que le verrou sert. Une partie des traces
est tenue par des clés étrangères — `organizer_user_id` est en `RESTRICT`, la
base tranche alors toute seule et bruyamment. Deux ne le sont pas, et il faut
les distinguer.

**L'inscription d'une équipe n'est pas couverte, et c'est assumé** : elle n'écrit
que `bg_tournament_registrations`, qui ne référence que l'équipe, sans jamais
toucher `bg_team_members` — aucune clé étrangère n'arbitre donc cette
course-là. Un membre qui supprime son compte à l'instant où sa capitaine engage
l'équipe est effacé alors qu'il figurait au roster engagé. Rien ne pend (son
appartenance part en cascade), l'équipe garde son inscription et ses matchs, et
ce qu'il perd est son propre historique — ce qu'il venait de demander. La fermer
coûterait un verrou sur la ligne de **chaque** membre à chaque inscription.

**L'entrée solo, elle, est fermée** : rien n'empêcherait d'en créer une
pour un compte que la transaction voisine vient d'effacer, et elle pendrait alors
sur un identifiant disparu — tout `JOIN bg_users` la laisserait silencieusement
de côté, nom et logo figés à jamais. `ensureSoloEntry` pose donc **le même
verrou** sur la ligne du compte avant de créer l'entrée : ou bien l'inscription
passe la première et la suppression *voit* l'entrée solo (donc anonymise), ou
bien la suppression passe la première et l'inscription ne trouve plus personne
(`USER_NOT_FOUND`).

**Le retrait d'une inscription solo (D12) prend d'abord les tournois.**
`deleteOwnAccount` relève, hors transaction, les tournois où l'entrée solo est
inscrite (`listSoloRegistrationTournamentIds`), puis ouvre la transaction par
`lockTournamentRow` sur chacun, dans l'ordre des identifiants, **avant** le
verrou du compte : c'est l'ordre de l'inscription solo
(`registerCurrentUserTeam` prend le tournoi puis la ligne `bg_users`, jamais
l'équipe en individuel), donc pas d'interblocage.
Une inscription apparue entre le relevé et les verrous porte sur un tournoi non
tenu : elle n'est pas retirée et le compte est anonymisé (conservateur). Le
retrait supprime la ligne `bg_tournament_registrations`, renumérote les têtes de
série (`resequenceSeeds`) puis laisse l'effacement emporter l'entrée solo ;
après le `COMMIT` seulement, `publishUpdatedEvent` prévient chaque tournoi
touché et `invalidateTeamIdentityViews` vide classements et accueil. Aucune
annonce Discord : la suppression d'un compte reste silencieuse. Le rattrapage
des comptes déjà supprimés garde, lui, la règle conservatrice (inscription solo
= anonymisation).

## Ce que le joueur lit

La confirmation **décrit ce qui va se passer**. Une phrase unique servait aux deux
cas et promettait la conservation des statistiques à des comptes qui n'en ont
aucune ; le joueur qui n'a jamais joué a droit à la vraie réponse — il ne restera
rien de son compte ni de son profil.

« Rien » s'arrête là, et la phrase le dit. Elle affirmait « sans laisser de trace
sur le site » (et « il ne reste aucune trace de ton passage » après coup), ce qui
était faux : restent les sauvegardes chiffrées (`BACKUP_RETENTION_DAYS`), la
ligne du journal des suppressions (`ACCOUNT_DELETION_JOURNAL_RETENTION_DAYS`),
l'empreinte de mesure d'audience `u:<id>` (détail des visites
`SITE_VISIT_DETAIL_RETENTION_DAYS` jours, empreinte seule sans limite dans
`bg_site_visitors`, recalculable par l'association qui détient le sel) et, pour
un membre du staff, les lignes `[staff-audit]` des journaux pm2. Les durées sont
citées depuis leurs constantes ; le message de succès, plus court, renvoie à la
politique de confidentialité et à son registre.

Le **mode ne suffit pas** à la rédiger. « Tes statistiques de tournoi resteront
conservées — elles appartiennent aussi aux équipes que tu as affrontées » est
vrai d'un joueur qui a joué, et faux de celui dont la ligne n'est retenue que par
une inscription solo jamais jouée, une équipe qu'il possède ou un tournoi qu'il a organisé : il n'a aucune
statistique et n'a affronté personne. Le plan porte donc le **motif**
(`AccountRetentionReason`), une phrase par motif, et celle du propriétaire
d'équipe nomme **le geste qui lèverait la conservation** — transférer ou
dissoudre l'équipe. Refuser un effacement complet sans dire ce qui l'ouvrirait
serait le plus désagréable des deux refus. Mode et motif sont construits par
`accountDeletionPlan` et par lui seul : calculés séparément, ils pourraient se
contredire dans une même réponse.

`GET /api/profile/deletion` rend le mode sans rien écrire, appelé **sur le chemin
de la suppression** et jamais au chargement du profil : la réponse ne change pas
quand la fiche change, et trois `EXISTS` à chaque visite pour une question que
presque personne ne pose seraient du gaspillage. Ce n'est pas une promesse :
`DELETE /api/profile` repose la question sur son propre instantané et **rend le
plan appliqué**, que le message de succès reprend — le `mode` servant de témoin
de réponse, un motif `null` étant une réponse (« rien ne retient la ligne ») et
non une absence. Un aperçu injoignable retombe
sur la phrase la plus prudente, celle qui promet le moins d'effacement.

Le bouton se ferme **avant** l'aller-retour d'aperçu, et non après la
confirmation : `window.confirm` bloquait à lui seul le second clic tant qu'il
était la première instruction du gestionnaire, mais un `await` posé devant lui
rouvre la fenêtre — deux clics, deux confirmations, deux `DELETE`, dont le second
échoue en 400 et affiche une erreur juste après le succès. Une annulation le
rouvre.

### Deux écrans, une seule suppression

Le geste vit dans `components/account/use-account-deletion.tsx`
(`useAccountDeletion` : aperçu `previewAccountDeletion`, confirmation
`ConfirmActionDialog`, `requestAccountDeletion` sur `DELETE /api/profile` — qui
ferme la session —, toast puis accueil rechargé dans la langue de la page). Deux
écrans l'offrent, sans copie :

- **« Mon profil »**, section « Compte » ;
- la **fenêtre bloquante des conditions d'utilisation** (« Supprimer mon
  compte », `TERMS_OF_USE.md`) : qui refuse les conditions, ou doute de la
  gestion de ses données, se retire d'ici sans les accepter. La partie de
  l'écran (`components/legal/TermsAccountDeletion.tsx`) se charge **au clic**
  (sans préchargement au survol ni au focus : le bouton précède « J'accepte », chaque
  lecteur qui accepte l'aurait téléchargée ; `onceLoader`, pas `next/dynamic` +
  `orReload`, qui n'aurait jamais rechargé sous une fenêtre toujours modale et
  aurait gardé un composant vide : un code introuvable se dit aussitôt par le
  toast ci-dessous, le clic suivant retente ; sous `/en`, textes anglais et code
  partent ensemble, avec l'aperçu — lancé par la fenêtre au clic
  (`components/account/account-deletion-preview.ts`, sans le code de la
  suppression) et repris en vol par `useAccountDeletion().start(preview)` ; le chargeur `englishProfile` vit seul dans
  `components/i18n/english-loader-profile.ts`, réexporté par `english-loaders-account.ts`,
  pour que la fenêtre ne tire pas les autres chargeurs)
  — ses textes sont ceux de l'espace `profile` (`deletion.*`), chargés sous
  `/en` à ce moment —, et sa confirmation s'empile sur la fenêtre
  (`layer="overBlocking"` de `ConfirmActionDialog`, z-index 1270 contre 1260) :
  Échap et « Annuler » ne ferment que la confirmation, le focus revient au
  bouton. Pendant la préparation (code, textes, aperçu), le bouton dit
  « Préparation… » / "Preparing…" (`termsModal.deleting`, les deux libellés
  dans la même case : sa largeur ne bouge pas) ; au survol il reste rouge (sa
  règle l'emporte sur le survol bleu de `CyberButton` ghost), halo au seul
  pointeur fin. La préparation entière est bornée
  (`TERMS_DELETION_PREPARE_TIMEOUT_MS`, 20 s — au-delà des 8 s de l'aperçu, — morceau disparu après un
  déploiement, réseau figé) : la fenêtre retrouve ses issues, un toast
  (`termsModal.deletionUnavailable`) dit de recharger. Une fenêtre qui se tait
  (`/rgpd`, `/profil`…) abandonne la préparation : rouverte, elle ne relance
  pas seule la confirmation. La minuterie est levée **avant la peinture** de
  la confirmation (`onReady` joué en `useLayoutEffect`) : jamais une
  confirmation affichée puis retirée par le délai.

Seule la réponse de la route fait foi : un succès est un 2xx **avec**
`deleted: true` (`requestAccountDeletion`) — un 200 étranger (portail captif,
proxy) ou un corps illisible reste un échec, jamais une suppression annoncée à
tort. Une réponse perdue après une suppression faite se rattrape au nouvel
essai : la session est fermée, la route répond `UNAUTHORIZED` (ou
`USER_NOT_FOUND`), et l'écran dit « Ta session est fermée : soit ton compte
vient d'être supprimé, soit ta session a expiré… » / "Your session has ended:
either your account has just been deleted, or your session expired…"
(`deletion.errors.sessionGone`, `SESSION_GONE_CODES`) puis recharge l'accueil,
au lieu de redire « échec » sous la fenêtre des conditions. Un 401 ne
distingue pas une suppression faite d'une session expirée ou révoquée : la
phrase ne promet donc pas l'effacement, et ne dit **pas** « reconnecte-toi pour
vérifier » — après une suppression, les identifiants Google/Discord/Blizzard
sont partis, et une connexion **crée un nouveau compte** (et recollecte les
données du fournisseur) ; elle le dit. Côté serveur, une panne de
`clearSession()` **après** la suppression (sessions déjà parties avec la
transaction) est journalisée sans changer la réponse (`deleted: true`), et le
cookie expire quand même (`expireSessionCookies`, sans la base) : le cookie de session
(`__Host-bg_session` en production) ne reste pas sur l'appareil.

Depuis la fenêtre des conditions, le conseil du motif `OWNED_TEAMS`
(« transfère-la ou dissous-la d'abord pour un effacement complet ») n'est pas
réalisable sans accepter : la fenêtre bloque `/equipes` (seule barrière de la
dissolution, que le serveur ne lie pas aux conditions), et le transfert exige
en plus les conditions (`TERMS_ACCEPTANCE_REQUIRED`). La confirmation y ajoute donc
`deletion.ownedTeamsFromTerms` (FR + EN, `useAccountDeletion({ fromTerms: true })`
→ `deletionConsequencesText(…, fromTerms)`) : il faut d'abord accepter, sinon
demander l'effacement complet à l'association (« Exercer vos droits »). « Mon
profil » ne change pas. `/rgpd` (« Droit à l'effacement », FR + EN) dit que la
suppression se fait aussi soi-même, dans Mon profil ou depuis cette fenêtre,
comme le registre (T01, FR + EN). La liste des codes vit une fois, dans `lib/shared/account-deletion.ts`,
lue par l'écran et par `deletionErrorText`.

L'aperçu est **borné** (`ACCOUNT_DELETION_PREVIEW_TIMEOUT_MS`, 8 s,
`AbortController` + minuterie, pas `AbortSignal.timeout` absent avant Safari 16 : chaque essai y laissait une requête ouverte, assez pour épuiser les connexions HTTP/1.1 du site) : un aperçu qui ne répond jamais laissait la fenêtre
bloquante sans issue ; passé le délai, la confirmation s'ouvre sur la phrase de
l'incertitude. Sous `/en`, des textes `profile` retombés sur le français font
déclarer la confirmation française (`contentLang="fr"`, coquille comprise).
En vol, ses boutons passent en `aria-disabled` + `aria-busy` (plus de
`disabled` natif) : après un refus, le focus reste sur « Supprimer mon compte »
et le geste se retente au clavier — vrai de toutes les confirmations
(`ConfirmActionDialog`, qui les éteint : ni soulèvement au survol, « Annuler »
grisé, curseur d'attente). Ses toasts portent la même langue (`lang="fr"`) que
la confirmation retombée sur le français. Le bouton de la fenêtre n'est
`aria-busy` que pendant la préparation, annoncée par un `<output>` caché (rôle `status`)
(le libellé d'un bouton focalisé qui change n'est pas lu). Les boutons en vol
de la confirmation ne s'éclairent plus au survol (`.btn:hover` de
`globals.css` exclut tout bouton désarmé, `:where()` gardant sa spécificité),
passent au gris système en contraste élevé (`forced-colors`), et l'attente
(`pendingLabel`) est annoncée par un `<output aria-live="polite">` caché. Un bouton
non armé (`disabled` natif : texte à recopier) y est éteint — bordure
pointillée (rouge pour un geste destructeur, jamais plus vive qu'armée), fond
vide —, curseur interdit, gris système en contraste élevé (règle en fin de feuille) ;
le texte à recopier est figé (`readOnly`) pendant l'envoi ;
les règles de survol désarmé que `/profil`, `ScoreDialog` et
`GhostRegistrationDialog` recopiaient sont retirées. La fenêtre des conditions
passe ses gestes désarmés (« J'accepte » en vol compris) au gris système en
contraste élevé, où « te déconnecter » prend la couleur système des liens. Le délai de
préparation ne rend le focus au bouton que s'il s'est perdu sur `<body>`.

Aucune des routes du geste (`GET /api/profile/deletion`, `DELETE /api/profile`,
ni `GET /api/profile/export` pour l'art. 15) ne consulte l'acceptation des
conditions (`deletion-without-terms.test.ts`).

## Le pseudo d'emprunt

Un compte conservé l'est **sous un faux nom** : c'est le droit à l'oubli tel
qu'un historique partagé le permet — les statistiques restent, plus rien ne
remonte à la personne. Le faux nom est un nom tiré au hasard dans une liste de
mille (`lib/shared/anonymous-pseudos.ts`, pur), **suivi d'un suffixe aléatoire**
de dix caractères base 36 (« AlphaFX-7f3k2q9x1m », `pickAnonymousPseudo`, aléa
cryptographique `crypto.getRandomValues` tiré sans biais de modulo,
`cryptoUniformIndex` — six caractères avant le lot PQ-2, audit m15 ; les
pseudos déjà posés les gardent et restent reconnus par `SUFFIXED_ANONYMOUS_PSEUDO`) : `compte_supprime_412` portait
l'identifiant du compte et se lisait comme une erreur dans un plateau, et le nom
nu de la liste, publique, se devinait (décision D99, revue sécurité EF-65 : en
essayant les mille noms pour un identifiant, on finissait par savoir s'il était
celui d'un compte supprimé). Le suffixe donne 36^10, plus de trois millions de
milliards de valeurs par nom (≈ 52 bits ; six caractères n'en donnaient que
deux milliards) ; le nom de la liste garde le pseudo lisible dans un plateau. Sa forme
(« nom-10 caractères », ou 6 avant PQ-2) désigne un compte supprimé ou en attente pour qui la
connaît, comme sa fiche le dit déjà : la suppression n'est pas un secret, et le
changement de nom à la demande se voyait déjà avant D99. Ce qui reste caché,
c'est la personne derrière, et quels identifiants n'ont plus de fiche.

- **Libre au moment du tirage** : `bg_users.pseudo` est unique et sa collation
  l'est sans casse. Aucun pseudo porté n'est relu (le suffixe rend la collision
  improbable) : l'écriture est tentée, et une collision est départagée par
  l'index unique — le perdant tire de nouveau (cinq fois au plus). Une collision avec un vrai pseudo mis de côté par un compte en attente
  ne coûterait à ce dernier, au pire, que le suffixe « OG » de la réactivation.
- **Comptes anonymisés avant D99** : un pas de `RECENT_SCHEMA_CHANGES` suffixe
  au démarrage le pseudo de tout compte `is_deleted = 1` qui porte encore un
  nom de la liste — nu, ou suivi des 3 à 5 chiffres de l'ancien tirage de
  secours (« AlphaFX4821 », liste épuisée) —, anonymisé ou en attente. Le
  suffixe vient d'une empreinte `SHA2` de `RANDOM_BYTES(16)` et de
  l'identifiant : propre à chaque ligne même si le moteur ne tirait l'aléa
  qu'une fois par instruction, indevinable puisque l'aléa n'est écrit nulle
  part. `UPDATE IGNORE` : une collision (improbable) ne laisse de côté que sa
  ligne, reprise au démarrage suivant. Puis le nom de l'entrée solo suit — le
  pseudo, sinon « <pseudo> #<id> », jamais « Joueur #<id> » (déductible de
  l'identifiant), `IGNORE` aussi. Idempotent (un pseudo suffixé n'est plus un
  nom de la liste), sans effet sur une base neuve. Un compte en attente qui
  porterait encore un nom nu au jour 30 en reçoit un neuf au lieu de le
  garder. **Avant de retirer ce pas** de `RECENT_SCHEMA_CHANGES`, vérifier en
  production qu'il n'a laissé personne : aucune ligne `is_deleted = 1` dont le
  pseudo, sous collation binaire, ne finit pas par `-[0-9a-z]{6}` et n'est pas
  `compte_supprime_<id>` (rattrapage du démarrage) — une ligne laissée par
  `IGNORE` n'aurait plus rien pour la suffixer, et `/rgpd` promet le suffixe à
  tout pseudo d'emprunt.
- **Posé dans la même instruction** que tout le reste (`is_deleted = 1`
  compris) : le balayage de `tests/lib/server/deleted-account-write-guards.test.ts`
  exige que toute écriture de `bg_users` porte `is_deleted = 0`, sauf celle qui
  pose le drapeau.
- **Tout ce qui désigne la personne part avec** : tags Discord et de jeu,
  identités de connexion, avatar, majorité, **rôles de plateforme** (un titre de
  staff est public, il désignerait la personne aussi sûrement que son nom),
  consentements (`bg_privacy_acknowledgments`,
  `bg_privacy_change_notifications`).

Le nom reste lisible, et c'est voulu : un plateau l'affiche sans contexte. Sa
forme (« nom-10 caractères », 6 avant PQ-2, D99) trahit la suppression pour qui la connaît —
`/rgpd` le dit, la suppression n'est pas un secret, l'identité derrière l'est ;
c'est **la fiche** qui l'annonce à tous.

## La fiche d'un compte supprimé

`getFullProfile` rend `isDeleted`, et `/joueurs/[id]` l'annonce au premier
regard : l'en-tête quitte le bleu de la marque pour le gris, en tirets et
hachures ; l'avatar est remplacé par une pastille barrée (`UserX`) ; une
étiquette « Compte supprimé » précède le pseudo ; une phrase explique ce qui
reste et pourquoi. Le bloc « Informations » disparaît (quatre « Masqué »
laisseraient croire à un joueur actif), la gestion des rôles aussi (la route
refuse un compte supprimé). `displayRoles` est vide, même pour un compte
supprimé avant la règle qui aurait gardé ses rôles. Aucune teinte chaude : un
compte supprimé n'est pas une alerte.

**La fiche n'est gardée que s'il a joué (décision D13, 2026-11-02).** Un compte
supprimé sans match compté (`accountTraceSql().played`, la trace
`playedMatches`) n'a plus de fiche : `getFullProfile` et `getPlayerPageIdentity`
rendent `null` (lus dans la liste mise en cache `loadProfilelessPlayerIds`, `lib/server/users/profileless-players.ts`, celle qui décide des liens),
donc `/api/players/[id]` répond `404 PLAYER_NOT_FOUND` et la page la carte
« introuvable » (FR et EN), titre neutre compris. Ses statistiques n'existent
pas ; celles d'un compte qui a joué appartiennent aussi à ses adversaires.

Son nom, lui, reste un **nom sans lien** partout où il s'affiche :
`loadProfilelessPlayerIds` (cache de classement `list:profileless-players`,
vidé à chaque score et à chaque suppression par `invalidateTeamIdentityViews`)
n'est **plus envoyé entier** dans chaque page (D86) : chaque `PlayerLink` /
`EntrantLink` monté inscrit son compte **avec le nom qu'il affiche** auprès de
`ProfilelessPlayersProvider` (`useHasPlayerPage` ; `playerName` / `entrantName`
quand le contenu n'est pas ce texte, comme l'avatar d'une carte d'équipe), qui
pose une seule question par rendu (`POST /api/players/profileless`, corps
`{ players: [{ id, name }] }`, connecté seulement, origine vérifiée, au plus 100
couples par question et 3 noms par compte — un compte montré sous son pseudo
et sous le nom de son entrée solo part avec les deux, `lib/shared/profileless-lookup.ts`, seau propre
`PROFILELESS_LOOKUP_RULE` de 60 questions par minute, distinct de l'annuaire) ;
la route ne répond que ceux des comptes demandés qui sont sans fiche **et dont
le nom envoyé est le nom d'aujourd'hui** — pseudo, ou nom de l'entrée solo
quand il suit le pseudo (le pseudo même ou « <pseudo> #<id> »,
`soloNameFollowsPseudo`), casse et invisibles ignorés (`profilelessAmong`) —, ou 503
(`PROFILELESS_UNAVAILABLE`) si la liste ne se lit pas — jamais une réponse vide
que les liens prendraient pour « tous ont une fiche ». Le pseudo d'emprunt d'un
compte supprimé ne se lit que sur une page qui montre ce joueur : balayer des
identifiants au hasard ne reconstitue donc ni la liste des comptes supprimés,
ni l'instant d'une demande de suppression en attente (revue sécurité EF-65).
Les pseudos d'emprunt ayant longtemps été des noms nus d'une liste publique de
mille, les noms essayés sont bornés **par compte demandé, tous visiteurs confondus**
(`admitProfilelessName`, `profileless-guess-budget.ts`, revue sécurité EF-65,
cycle 3) : 4 noms faux distincts par compte de la liste et par 24 h ; le nom
juste ne compte pas. Borne atteinte, **plus aucun nom** de ce compte n'est
jugé jusqu'à la fenêtre suivante, le nom juste compris (cycle 4 : un nom juste
encore jugé après la borne laissait balayer les mille pseudos jusqu'à lui) ;
un nom hors borne est **tu** (traité comme un compte qui a sa fiche), jamais
refusé. Multiplier les comptes ou les sessions n'ajoute aucun essai, et le
serveur ne garde rien, par visiteur, des joueurs qui lui ont été montrés : la
mémoire ne suit que les comptes de la liste, au plus quatre noms faux chacun,
**jamais en clair** (empreinte HMAC sous une clé tirée au démarrage, jamais
écrite : l'ancien pseudo d'un compte supprimé, envoyé par un onglet resté
ouvert, n'y reste pas lisible) ; chaque nouvelle liste oublie les comptes qui
en sont sortis et les fenêtres échues, et un redémarrage remet tout à zéro.
Limite assumée : qui épuise la borne d'un compte laisse son nom en lien
(fiche 404) jusqu'à la fenêtre suivante, pour tous — gêne d'affichage, sans
rien apprendre. La borne ne faisait que ralentir la devinette (4 essais par
jour et par redémarrage, contre mille noms) : c'est le **suffixe aléatoire** du
pseudo d'emprunt (D99, ci-dessus) qui la rend vaine — elle reste, en défense en
profondeur. Déclarée comme traitement (revue juridique EF-65) :
registre T01 (catégorie et durée — en mémoire, 24 h au plus, jamais écrite),
`/rgpd` § Historique de tournois & palmarès (FR et EN, limite du lien 404
comprise) et entrée `2026-11-pseudo-emprunt-suffixe` de `PRIVACY_CHANGES`. Les noms d'aujourd'hui sont lus **avec** la liste et
gardés avec elle (une seule requête, `LEFT JOIN` des entrées solo) : aucune
requête ni aucun 503 ne dépend du compte demandé, et le travail d'une question
n'en dépend que de quelques accès à une table (revue sécurité EF-65, cycles 2
et 4). Les noms
partent dans le corps, jamais dans l'adresse : les journaux d'accès ne gardent
pas, par visiteur, les joueurs qui lui ont été montrés. Un nom d'entrée solo
qui ne suit pas le pseudo n'est jamais un nom du jour (revue sécurité EF-65,
cycle 5) : « Joueur #<id> », dernier recours du renommage, se déduit de
l'identifiant, et un nom resté d'avant peut être un nom nu de la liste
publique — l'accepter dirait, pour qui l'essaie, qu'un identifiant est celui
d'un compte supprimé ; un tel nom reste en lien (fiche 404). Un lien sans nom
lisible n'est pas demandé, et un nom périmé (page ouverte avant un renommage)
laisse au pire un lien vers la fiche 404. Un compte dit sans fiche rend `<span class="entity-name">`. Les liens se rendant
côté client, les deux portes du direct (flux SSE et REST de secours) sont
couvertes sans toucher au `TournamentSnapshot`. La carte du direct de l'accueil
(`entrantHrefFor`) nulle aussi le lien d'une entrée solo sans fiche. La mise en
page racine ne pose plus la liste : le rendu serveur (premier affichage, ou
JavaScript bloqué) montre donc chaque nom en lien, jusqu'à la réponse
(regroupée en 50 ms, `PROFILELESS_BATCH_MS`, plus un aller-retour) — compromis
de D86. Tant que la réponse n'est pas là (ou en panne), le nom reste un lien ; un
compte affiché est redemandé à la navigation client au plus une fois par
minute (`PROFILELESS_REFRESH_MS`) ; après un échec (hors ligne, 429, 503), une
minuterie unique (réarmée sur le prochain essai dû, annulée quand plus aucun lien n'est affiché) redemande d'elle-même tant que le compte reste affiché (15 s,
doublé à chaque échec de suite, plafonné à 2 min : une page de direct reste
ouverte sans navigation), et une question sans réponse est coupée au bout de
10 s (`PROFILELESS_TIMEOUT_MS`). Les questions partent par salves de 4 paquets au plus (`PROFILELESS_CHUNKS_PER_BURST`), dix secondes entre deux (`PROFILELESS_BURST_GAP_MS`), 24 par minute et par onglet, deux onglets sous la borne de 60 ; un compte retiré de l'écran avant son tour n'est pas demandé. Seuls des identifiants entiers positifs sont
posés (un seul invalide ferait refuser le paquet entier). Les réponses d'un
compte qui n'est plus affiché sont oubliées une fenêtre plus tard. Au pire,
un lien mène à la page introuvable. Le passage de lien à texte au premier
affichage est le compromis de D86 : l'un et l'autre se lisent pareil au repos
(`.entity-link` ne se distingue qu'au survol et au focus).

## Les comptes déjà supprimés

La règle a changé sous des comptes qui l'avaient déjà subie, et un joueur parti
ne redemandera pas sa suppression. `reconcileDeletedAccounts` lui applique donc
la règle du jour, **une fois par processus**, en tâche de fond après les
migrations (`getDatabase` → `scheduleDeletedAccountsReconciliation`) :

- un compte supprimé **sans match** (ni tournoi organisé, ni équipe possédée) est
  **effacé** ;
- un compte conservé qui porte encore `compte_supprime_<id>` ou des rôles de
  plateforme est **ré-anonymisé** sous un pseudo d'emprunt ;
- les autres ne sont pas touchés — c'est le cas nominal, une suppression faite
  sous la règle actuelle ne laisse rien à rattraper — à une exception près :
  la dernière acceptation des conditions d'utilisation (`terms_version`,
  `terms_accepted_at`), que l'anonymisation efface désormais, est effacée sur
  tous les comptes supprimés par **une** instruction, sans ré-anonymisation (qui
  leur tirerait un autre pseudo d'emprunt).

Chaque compte a sa transaction, sous le verrou de sa ligne et après relecture de
`is_deleted` : deux processus qui démarrent ensemble ne se marchent pas dessus,
et l'échec de l'un ne bloque pas les autres (il est reporté au redémarrage
suivant). Rien n'est écrit au journal des suppressions : ces comptes y figurent
depuis leur suppression, et le rejeu redécide déjà le mode avec la règle du
jour. Le rattrapage ne tourne que dans le serveur du site (`NEXT_RUNTIME`) :
un script ferme son pool en fin de course, et le seed réécrit justement les
comptes de test qu'il parcourt. C'est par lui que les comptes supprimés de la
production sans match joué sont effacés au déploiement.

## Les comptes anonymisés à l'annuaire

`/joueurs` les masque **par défaut**, derrière une **icône seule** (`UserX`), en
retrait au bout de la rangée de tri, rendue seulement s'il y en a. Un libellé
« Comptes supprimés (3) » en tête d'annuaire invitait au clic et emmenait le
lecteur loin des joueurs qu'il cherchait : l'icône existe pour qui la cherche.
Son nom accessible (`aria-label`, `aria-pressed`) et son infobulle disent ce
qu'elle fait ; son cadre n'apparaît qu'au survol, au focus et une fois
activée. La bascule n'est pas un
filtre de plus : tout ce que la page montre ou compte descend de la même liste,
sans quoi elle changerait les cartes sans changer les compteurs qui les
surmontent.

Un compte supprimé n'y porte **ni identifiant ni date de création**
(`DirectoryPlayer`, `directoryIdentity` — décision 11, EF-21) : l'identifiant
est l'adresse de sa fiche, qu'un ancien lien suffisait à rapprocher de la
ligne anonymisée. Sa carte n'ouvre donc aucune fiche (pas de plaque
`.cardOverlay`), et « Plus récents » le range en fin de liste, par pseudo
(`compareNewestFirst`). La fiche `/joueurs/<id>` elle-même ne répond plus que
pour un compte supprimé qui a joué (brackets et feuilles de match y mènent) ;
sans match, elle est introuvable (voir « La fiche d'un compte supprimé »).

## Matchs d'un compte supprimé

`withdrawUserCasts` (`match-casters.ts`) retire en une passe ses casts, les
liens de chaîne qu'il a fournis et ses arbitrages (avec `referee_ready_at`,
que la clé étrangère de l'effacement laisserait seul) : les matchs touchés
sont verrouillés **en une liste triée par id**, puis chaque écriture vaut pour
tous. Les listes de départ sont des lectures ordinaires : `claimMatchCast`
verrouille d'abord la ligne du compte (`LOCK IN SHARE MODE`), que la
suppression tient en exclusif — une inscription lancée pendant la suppression
lit le compte supprimé ou est vue par elle. Une désignation d'arbitre
(`writeReferee`, « Je prends ce match » ou staff) relit de même la condition
d'arbitrage sous ce verrou partagé : lancée pendant la suppression, elle
attend puis refuse le compte supprimé (`REFEREE_IDENTITY_REQUIRED`) au lieu
de poser comme arbitre un compte anonymisé. Après le commit, chaque tournoi
touché reçoit `publishMatchUpdatedEvent` : les instantanés ouverts perdent le
caster, son lien ou l'arbitre, et le message #live de la soirée est remis à
jour sans le lien. Seule une soirée encore en cours qui garde un autre lien
est sûre de l'être : une soirée sans plus aucun lien n'est pas modifiée
(`refreshEvening` rend `unchanged`), ni une soirée finie dont le processus n'a
pas publié le texte (redémarrage) — les textes légaux le disent. Même chose au rattrapage
`reconcileDeletedAccounts`.

Ils ne sont pas **retirés** de la réponse : c'est le seul moyen de retrouver un
adversaire d'un tournoi passé, et la ligne ne porte plus rien de personnel.
`listPlayers` rend donc `isDeleted`, et le filtre est côté client comme les
autres de cet écran. Seul un compte supprimé **sans fiche** (D13 : rien joué,
`loadProfilelessPlayerIds`) est retiré dès le serveur : il n'a pas
d'adversaire à retrouver, et son nom menait à une fiche introuvable.

La carte d'un compte anonymisé est **en retrait** et porte la mention « Compte
supprimé ». Le retrait est posé sur les décorations une par une, jamais sur la
carte entière : `opacity` se multiplie de parent à enfant et aucun enfant ne peut
la défaire, si bien qu'une carte assombrie rendait illisible la mention qui
explique justement pourquoi elle l'est — et le survol qui la relevait n'existe
pas au doigt.

Un bloc y échappe, et pas par exception décorative : **`.plTeam`**, le seul en
retrait qui contienne un lien. `opacity < 1` comme `filter` créent un **contexte
d'empilement**, et le `z-index: 2` d'`.aboveOverlay` — posé pour faire repasser
le nom de l'équipe **au-dessus** de la plaque `.cardOverlay` (`z-index: 1`) — s'y
résoudrait alors *à l'intérieur* de `.plTeam`, qui repasserait entier sous la
plaque. Le nom de l'équipe mènerait à la fiche du joueur, sans qu'aucune règle
ne paraisse en cause. Son retrait se fait donc par la **couleur**, qui ne crée
aucun contexte. Les deux propriétés sont gardées par
`tests/app/deleted-player-card.test.ts` : leurs pannes sont muettes, ni erreur ni
image cassée.

## Ce qui arrive après, et ce qui reste atteignable

Le verrou ferme la transaction, il ne ferme pas ce qui la suit. Deux écritures
du profil étaient **déjà parties** quand la suppression a commencé : elles
attendent le verrou, et reprennent **après** son commit, sur une ligne qu'elles
croient encore vivante. Le téléversement d'un avatar y reposait une photo
personnelle toute neuve, servie à tout le site par `/api/uploads/avatars/…` ; la
sauvegarde du profil y reposait l'identité entière — pseudo réel, BattleTag, tag
Marvel, tag Discord — puis `syncSoloEntryIdentity` la republiait jusque dans les
brackets et sur la carte de match en direct de la vitrine, que lit un visiteur
sans compte.

Le remède est le même des deux côtés, et il tient dans la clause `WHERE` :
`updateUserAvatar` et `updateOwnProfile` écrivent `WHERE id = ? AND
is_deleted = 0`, puis relisent `affectedRows`. Le nombre est lisible parce que
mysql2 pose `FOUND_ROWS` : il compte les lignes **appariées**, pas celles qui ont
changé — zéro ne dit donc pas « rien à modifier » mais « aucune ligne vivante ».
L'avatar rend alors un booléen, que la route traduit en ménage (le fichier est
déjà sur le disque, il faut le reprendre) ; le profil lève `ACCOUNT_DELETED`, que
la route rend en **409** — la saisie était bonne, c'est l'état de la ligne qui a
changé sous elle — et que le registre de `/profil`
(`app/(secured)/profil/profile-errors.ts`) met en français dans la
notification, par la phrase `ACCOUNT_DELETED_WRITE_MESSAGE`. Ni l'un ni l'autre n'atteint la resynchronisation de l'entrée solo,
qui est la moitié la plus visible du dégât.

Les mêmes secondes séparent le contrôle de l'écriture sur deux chemins plus
lourds, et ceux-là reposent une **porte d'entrée**. `writeVerifiedTag`
(certification du tag Discord) écrit `discord_id`, et `linkOAuthIdentity` écrit
`google_sub`, `discord_id` ou `blizzard_sub` : ce sont exactement les colonnes
par lesquelles `createOrGetDiscordUser` et ses sœurs retrouvent un compte à la
connexion, et que l'anonymisation met à `NULL`. Une certification lancée avant la
suppression — un message privé, une saisie — ou un aller-retour OAuth de
plusieurs secondes reprenait après le commit et rouvrait la porte, tag personnel
certifié compris, republié à l'arbitrage par `canViewDiscordTag`. Les cinq
variantes d'écriture portent donc `AND is_deleted = 0`, comme le **détachement**
d'une identité le faisait déjà, et `loadDiscordRow` filtre lui aussi : leur
`affectedRows = 0` retombe sur `PROFILE_NOT_FOUND`, qui est la vérité.

La plus longue de ces courses n'est pas une écriture de profil mais
`adoptRemoteAvatar` : entre sa lecture de `avatar_url` et son écriture, elle
**télécharge** l'image chez le fournisseur et la retraite. La photo repartait
donc sur la ligne anonymisée, servie publiquement par `/api/uploads/avatars/…`.
La condition ne suffit pas ici : le fichier est sur le disque avant l'écriture,
et sur un compte **effacé** plus aucune ligne ne le désigne — l'écriture refusée
reprend donc ce qu'elle vient de poser, faute de quoi une photo personnelle
orpheline survivait au compte.

Une ligne anonymisée reste par ailleurs **atteignable par son pseudo**
(`compte_supprime_412` est un pseudo comme un autre), et c'est par là qu'on la
rattachait encore à une équipe vivante. `getUserIdByPseudo` — l'unique traduction
« pseudo → compte à rattacher », partagée par l'invitation dans une équipe et par
la reprise d'une fantôme — filtre donc `is_deleted = 0`. Ses deux appelants
traitaient déjà le `null` en `USER_NOT_FOUND`, ce qu'un compte supprimé doit
précisément être pour eux : sans le filtre, une invitation partait vers un compte
qui n'a plus aucun moyen d'ouvrir une session pour l'accepter, une demande
d'adhésion déposée *avant* la suppression le faisait **rejoindre** le roster
séance tenante, et la reprise d'une fantôme en faisait un `OWNER` sans titulaire.
L'autocomplétion d'ajout de membre applique le même écart côté écran
(`!p.isDeleted`), non pour garder le secret mais pour ne pas proposer un nom qui
ne mène qu'à un refus.

Le pseudo n'est cependant pas le seul chemin vers un roster, et c'est le dernier
qui restait ouvert : une **demande d'adhésion** (`kind = 'REQUEST'`) déposée
avant la suppression reste `PENDING` — `bg_team_invitations` n'est purgée que par
la cascade du mode « effacement » — et le gérant de l'équipe la voit comme une
autre. L'accepter passe par `respondToInvitation`, qui travaille sur un
**identifiant**, jamais sur un pseudo : aucun filtre de résolution ne l'atteint,
et le compte supprimé rejoignait le roster séance tenante, réapparaissant sur la
fiche d'équipe et « avec équipe » à l'annuaire. `anonymizeAccount` passe donc en
`CANCELLED`, dans sa transaction, tout ce qui pend au nom du compte — demandes
comme invitations, ces dernières n'ayant plus personne pour les accepter une fois
les sessions et les identités parties. `CANCELLED` plutôt qu'un `DELETE` : la
ligne ne nomme plus personne, et l'équipe garde la trace d'un échange qui a eu
lieu.

## Ce que l'effacement réveille

L'anonymisation n'a jamais fait partir une ligne `bg_users`. L'effacement, lui,
la fait partir — et il réveille du même coup **toutes les cascades** que
personne n'avait vues s'exécuter. Deux d'entre elles demandaient une réponse.

`bg_team_invitations.created_by` était `NOT NULL` en `ON DELETE CASCADE` : un
gérant d'équipe qui n'a jamais joué supprime son compte, et les invitations
qu'il avait envoyées disparaissent de la boîte de trois joueurs sans que
personne ne les ait retirées — alors que la même situation sur un compte à
historique les laisse intactes, puisqu'il est anonymisé. Or une invitation est
l'acte de **l'équipe** (seule sa gestion peut l'émettre), la colonne n'est lue
nulle part, et le projet tranche déjà ce cas ailleurs de la même façon :
`bg_endurance_penalties.created_by` passe à `NULL`, la sanction restant due. La
colonne devient donc nullable et sa clé `ON DELETE SET NULL` — une manœuvre en
trois temps sur une base peuplée (clé retirée, colonne élargie, clé reposée :
une colonne référencée ne change pas de nullabilité tant qu'une contrainte
s'appuie dessus), gardée par une lecture d'`information_schema` sans laquelle
chaque démarrage détruirait et reposerait la clé.

`bg_discord_login_challenges` pose le problème inverse : elle n'a **aucune** clé
étrangère — elle est indexée sur un identifiant Discord, pas sur un compte du
site —, donc rien ne la couvre. Son seul ménage est la purge des lignes expirées
depuis un jour, déclenchée par la demande de code d'un *autre* joueur : un soir
calme, l'identifiant Discord d'un compte effacé reste en base indéfiniment, et
c'est la même coordonnée que le tag. La suppression efface donc ces lignes dans
sa transaction, l'identifiant étant relevé **sous le verrou**, en même temps que
le chemin de l'avatar — une seconde lecture ne le trouverait plus, la ligne
étant partie ou vidée de son `discord_id`.

## La phrase qu'on ne sait pas encore écrire

La confirmation décrit le sort du compte, et elle le demande au serveur
(`GET /api/profile/deletion`). Cette requête peut échouer. L'écran partait alors
d'une hypothèse — celle du joueur qui a joué — et la gardait : « tes informations
personnelles seront effacées (le compte devient anonyme), mais tes statistiques
de tournoi resteront conservées ». Le commentaire disait « la phrase la plus
prudente, celle qui promet le moins d'effacement », et c'est là que le
raisonnement se renverse : le serveur **re-décide** sur son propre instantané et
peut effacer entièrement. Le joueur avait consenti à devenir anonyme.

Le repli n'est donc ni l'une ni l'autre des deux phrases, mais une troisième, qui
ne promet rien : « le site n'a pas pu dire ce qu'il en restera ; selon ce que tu
as laissé, il sera rendu anonyme ou effacé entièrement ». Refuser de confirmer
n'était pas une option — supprimer son compte est un droit, et un aperçu en échec
n'a pas à le suspendre. `RETENTION_UNKNOWN` n'est pas un motif de conservation de
plus : c'est l'absence de réponse, et elle porte le `default` du `switch` — une
valeur inattendue doit mener à la description la plus prudente, pas à la plus
définitive des quatre.

## Quand la base refuse quand même

Les contrôles de clé étrangère lisent la **dernière version commitée**, et non
l'instantané de la transaction : un tournoi créé entre la lecture des traces et
le `DELETE` retient la ligne que les traces disaient libre, et
`fk_bg_tournaments_organizer` (`ON DELETE RESTRICT`) refuse. Le verrou du compte
ne ferme pas ce cas — l'organisateur d'un tournoi n'est pas tenu d'être celui qui
le crée.

Le message brut de MySQL nomme la base, la table et la contrainte, et
`DELETE /api/profile` rend le message de l'erreur : il partirait tel quel dans la
notification du joueur. `isReferencedRowError` (`lib/server/mysql-errors.ts`) le
traduit donc en `ACCOUNT_STILL_REFERENCED`, et `accountDeletionErrorMessage` en
une phrase française qui nomme la suite : **réessayer**, le second passage lisant
la trace neuve et anonymisant. Tout code inconnu retombe sur la phrase générique
— une notification est lue par un joueur, jamais par qui a nommé le code.

## Les sauvegardes

Une suppression ne peut pas atteindre les archives chiffrées déjà envoyées sur le
stockage distant : le compte y survit jusqu'à leur purge (30 jours). Pour qu'une
restauration ne le fasse pas revenir, `deleteOwnAccount` consigne chaque
suppression **après le commit** dans un journal hors de la base
(`recordAccountDeletion`), que `npm run replay:deletions` rejoue sur la base
restaurée. Voir `docs/features/BACKUP_DATA_PROTECTION.md`.

## Suppression différée de trente jours (ERASURE-D2)

> `requestAccountDeletion` (`lib/server/users/account-deletion-request.ts`),
> `account-reactivation.ts`, `deleted-solo-entries.ts`,
> `finalizeAccountDeletion` / `finalizeDueAccountDeletions`, `blocked-images.ts`.

`DELETE /api/profile` **ne détruit plus rien** : le compte passe en attente
(`is_deleted = 1` + `deletion_requested_at`), ce qui réutilise toutes les gardes
`is_deleted = 0` existantes (session, notifications, annuaire, invitations par
pseudo). La fiche joueur répond 404 même s'il a joué, et il compte parmi les
joueurs sans fiche (`profileless-players`). Les sessions sont supprimées dans
la transaction.

**Une seule horloge, celle de la base (D67).** La demande s'écrit
`deletion_requested_at = NOW()` et chaque décision « fenêtre ouverte / échue »
se prend en SQL contre ce même `NOW()` (`lib/server/users/reactivation-window.ts` :
`reactivationWindowOpenSql` — écran de réactivation, ticket, réactivation sous
verrou — et `deletionDueSql` — relevé horaire et relecture sous le verrou de
la finalisation). Node et MariaDB n'ont plus à partager un fuseau pour
s'accorder sur l'échéance. Seul le **rejeu** du journal écrit une date (celle
d'origine, brute quand le journal la garde) et juge sa fenêtre sur l'instant
ISO du journal (`isReactivationWindowOpen`, hors ligne) ; l'échéance montrée
(`finalAt`) reste l'instant de la demande + 30 jours.

### Anonyme dès la demande (décision du 2026-11-04)

> `lib/server/users/account-deletion-hold.ts`, table `bg_account_deletion_holds`.

Dès la demande, le compte est **montré anonyme partout** — résultats passés,
classements, effectifs, pages de tournoi, entrée solo. Plutôt que de filtrer
chaque lecture, `holdAccountIdentity` met le vrai pseudo et le chemin de
l'avatar de côté (`bg_account_deletion_holds`, une ligne par compte) et pose
sur `bg_users` un pseudo d'emprunt (`pickAnonymousPseudo`, nom de la liste
suffixé d'un aléa, sans relecture des pseudos portés : l'index unique départage
une collision) et `avatar_url = NULL` **dans l'instruction même** qui
pose `is_deleted = 1` (le balayage des gardes d'écriture n'en dispense qu'elle),
puis renomme l'entrée solo (`syncSoloEntryIdentityOn`). Toute lecture qui joint
`bg_users` montre donc déjà le faux nom, sans lien de fiche.

- **Pseudo réservé** : `isPseudoHeldByOther` le refuse au renommage
  (`PSEUDO_ALREADY_USED`) et `pseudoExists` à l'inscription. Décision D39
  (2026-11-10) : la réservation reste, mais le refus est **indiscernable** de
  celui d'un pseudo porté par un compte — même code, même statut 409, même
  champ, même texte FR/EN, les deux lectures toujours jouées (ni branche ni
  durée propre) ; l'inscription, elle, suffixe en silence dans les deux cas.
  Aucun code dédié ne doit jamais dire qu'un pseudo attend une réactivation.
- **Réactivation** : `restoreAccountIdentity` relève la demande et rend pseudo et
  avatar en une instruction, efface le masque et renomme l'entrée solo. Un
  conflit (course avec un renommage, sauvegarde restaurée) rend le pseudo suivi
  de « OG » (`reactivationPseudoCandidate` : « PseudoOG », puis « PseudoOG2 »…
  jusqu'à « PseudoOG10 », en sautant les pseudos réservés par un masque ; début
  raccourci pour tenir dans 40 caractères), modifiable dans Mon profil
  (décision R3 du 2026-11-04, dite sur l'écran de réactivation FR + EN) ; ces
  dix essais épuisés, le compte revit sous son pseudo d'emprunt.
- **Journal à la réactivation** (décision R1) : `recordAccountReactivation`
  remplace la ligne en attente par une ligne de réactivation, écrite
  `{userId, accountCreatedAt, reactivatedAt, undoneRequestAt}` **sans**
  `deletedAt` (`undoneRequestAt` : `deletion_requested_at` défait, tel que la
  base le rend, comparé texte à texte — ni fuseau ni arrondi) : une version
  antérieure du site (retour arrière) l'écarte comme illisible au lieu d'y lire
  une suppression définitive (même rétention que les autres). Au rejeu,
  `replayDecision` rend `REACTIVATE` si le compte est revenu en attente avec la
  sauvegarde **sur une demande égale ou antérieure à celle défaite** (une
  demande refaite après tient : `ALREADY_DELETED` ; revérifié sous verrou,
  avec la date de création) —
  `replayAccountReactivation` le réactive (même écriture, sans ticket ni
  fenêtre, sans réécrire le journal) — et `ALREADY_ACTIVE` s'il est vivant.
  Entre demande et réactivation d'un même compte, la ligne la plus récente
  l'emporte ; une suppression définitive les rend caduques. Une ligne en
  attente dont le compte revient **en attente** avec la sauvegarde (demande
  défaite puis refaite) rend `REDATE` : `deletion_requested_at` reprend la date
  du journal, pour que l'ancienne demande n'abrège pas la nouvelle fenêtre —
  **vers l'avant seulement** (`deletion_requested_at < ?`, date tronquée à la
  seconde), et la suppression définitive suit aussitôt si la fenêtre du journal
  est close (`finalizeAccountDeletion`, qui revérifie sous verrou la date de
  création du compte). Le rapport du rejeu distingue
  `superseded` (réactivation non rejouée, une demande postérieure tient, relue
  sous verrou : `replayAccountReactivation` rend `REACTIVATED`,
  `ALREADY_ACTIVE`, `SUPERSEDED`, `GONE` — déjà supprimé, compté
  `alreadyDeleted` —, `ABSENT` ou `OTHER_ACCOUNT` — identifiant réattribué,
  compté `otherAccount`) et `alreadyPending` (demande déjà à jour, partagée de
  même en simulation : une seule règle, `redatePlan`, sert le vrai passage et la
  simulation — la plus récente des deux demandes tient, et la suppression
  définitive suit si **sa** fenêtre est close). Une réactivation dont la base
  restaurée porte une demande postérieure rend `SUPERSEDED` dès la lecture
  (compté `superseded`, jamais « déjà supprimé »). Le chemin `REPLAY` passe aussi `accountCreatedAt` à
  `requestAccountDeletion` et `deleteOwnAccount` : sous le verrou, une autre
  ligne lève `ACCOUNT_REASSIGNED`, comptée `otherAccount`, sans rien écrire ; la simulation compte les réactivations « au plus ». Une ligne de réactivation
  ne remplace que les lignes en attente **antérieures ou simultanées** du compte
  (`withReactivationEntry`), et `undoneRequestAt` n'est lu que sous la forme
  rendue par la base (`AAAA-MM-JJ HH:MM:SS`), toute autre ligne étant écartée.
  Écartée du rejeu, une ligne JSON entière et **datée** (`deletedAt` ou
  `reactivatedAt`) qu'on ne sait pas lire est pourtant **recopiée telle
  quelle** à chaque réécriture du fichier, jusqu'à son échéance
  (`ParsedJournal.preserved`, `prunePreservedLines`) : un élagage ne perd pas
  la réactivation d'une version voisine ; une ligne tronquée, sans date sûre,
  part. Seule survit une ligne aux **seuls champs du journal** (aucun pseudo ni
  autre donnée ne s'y glisse), datée d'un instant ISO complet, et jamais au-delà
  de maintenant (une date future ne viendrait jamais à échéance). Revue sécurité #571, cycle 3 : une réactivation dont la demande est là
  mais le masque manque lève `REACTIVATION_NOT_RESTORED` (rien d'écrit,
  compté `failed`, jamais `superseded`) ; une redate qui n'écrit rien relit la
  ligne — identifiant réattribué entre-temps : `otherAccount`, ligne disparue :
  `absent`, réactivée : `alreadyActive`, supprimée pour de bon :
  `alreadyDeleted` —, et `finalizeAccountDeletion` avec une autre date de création lève
  `ACCOUNT_REASSIGNED` (compté `otherAccount`) au lieu de rendre `null`.
- **Jour 30** : l'effacement supprime aussi le fichier d'avatar mis de côté ;
  l'anonymisation efface le masque (cascade sur l'effacement).
- **Organisateur sans repreneur** : même règle, anonyme dès la demande.
- Un **forfait ou un retrait ordinaire** n'anonymise jamais personne
  (`forfeit-never-anonymises.test.ts`).

**Journal de rejeu** : la demande y entre en ligne `pending: true` (identifiant,
date de création, date de la demande). Une restauration la rejoue comme une
demande (`requestAccountDeletion(id, { requestedAt })`, trente jours comptés
depuis l'origine) si la fenêtre est encore ouverte, sinon comme une suppression
définitive. La réactivation la remplace par une ligne de réactivation
(`recordAccountReactivation`, décision R1 ci-dessus), rejouée par
`replayAccountReactivation` puis `restoreAccountIdentity` ; à l'élagage, une
ligne définitive remplace la ligne en attente du même compte.

**Ce qui touche les autres se fait tout de suite, et la réactivation ne le
défait pas** — une seule transaction, verrous dans l'ordre tournois
(`lockTournamentRow`, id croissant) → compte (`FOR UPDATE`) → équipes :

- **E3 — équipes.** Le compte quitte chaque équipe. Propriétaire : la propriété
  reste à un autre `OWNER` s'il y en a, sinon passe au `MANAGER`, sinon au
  `CAPITAINE`, sinon au membre le plus ancien
  (`pickTeamSuccessor`, départage par l'id d'appartenance), avec l'avis
  `OWNERSHIP` — aucun avis ni écriture quand un autre `OWNER` **actif** la
  garde ; un compte sous suspension en cours, copropriétaire compris, n'hérite
  qu'à défaut de tout membre actif (un `MANAGER` actif reçoit la propriété
  plutôt qu'un copropriétaire suspendu, qui garde la sienne). Si **tous** les
  membres restants sont suspendus, le meilleur d'entre eux hérite quand même :
  une suspension se lève et la propriété se reprend alors, une dissolution ne
  se défait pas (choix assumé, revue sécurité #571). Seul joueur — **quel que
  soit son rôle** depuis ACCOUNT-DELETION-3 (dernier membre vivant) : équipe **fantôme** si elle est inscrite à un tournoi
  `UPCOMING`/`REGISTRATION`/`RUNNING`, sinon **dissoute** (`dissolveTeamOn`,
  « Équipe dissoute #id »). Les candidats ne sont pas verrouillés côté compte
  (inversion d'ordre évitée) ; seuls les comptes vivants héritent.
- **Tournois organisés** : au compte vivant le plus ancien qui tient la
  permission `tournaments` par un rôle, sinon à un administrateur — jamais à un
  compte suspendu, qui ne se connecte pas. Seuls les tournois verrouillés en tête
  de transaction changent de main (`WHERE … AND id IN (…)`) : un tournoi confié
  entre le relevé et l'écriture reste à l'organisateur. Personne :
  rien ne change ; le compte est anonyme dès la demande, puis anonymisé au jour 30.
  Le repreneur se cherche **avant** les verrous (balayage de `bg_users`) ; la
  transaction ne le relit que par sa clé, et ne rebalaie que s'il ne convient plus.
- **E1 — inscriptions solo.** Celles d'un tournoi pas encore commencé, sans
  match, sont retirées (`withdrawSoloRegistrationsOn`). L'entrée d'un tournoi
  `RUNNING` **jamais jouée** perd ses matchs restants par forfait **après** le
  commit (`forfeitSoloEntriesAfterCommit` : `forfeitTournamentTeam` pour
  SURVIVAL/SWISS/BG_SURVIE — une entrée déjà hors course ou absente du
  classement n'est pas une erreur : un match déjà apparié qui l'attend encore
  est tranché match par match, comme dans un arbre —,
  sinon `forfeitDeletedEntryMatch` match par match : sous `lockTournamentRow`
  puis le verrou du match, il relit tournoi `RUNNING`, compte en suppression,
  entrée jamais jouée et match encore ouvert, puis tranche par
  `adminResolveMatch` — un relevé hors verrou aurait pu « corriger » en forfait
  un résultat que l'arbitre venait de saisir). Si l'adversaire est lui aussi
  une entrée en suppression jamais jouée, le match est un **double forfait** :
  aucun compte supprimé ne monte au palmarès. Un relevé sans verrou
  (`hasOpenDeletedEntryMatch`) évite la transaction quand plus rien n'est
  ouvert, et le geste publie `score_resolved` (rien à confirmer, aucune
  notification « score à confirmer »). « Jamais jouée » se lit **dans ce tournoi** (`pm.tournament_id`) :
  l'entrée solo est unique pour tous les tournois du compte. Chaque forfait
  relit d'abord `is_deleted` : un compte réactivé entre-temps garde ses matchs.
  Cette relecture se fait **sur la transaction du forfait**, après le verrou du
  tournoi, la ligne du compte prise `FOR UPDATE` (`lockDeletedSoloEntryStillForfeitable`,
  passée à `forfeitTournamentTeam` comme `stillDue` — faux : `FORFEIT_NO_LONGER_DUE`,
  rien n'est abandonné) : une réactivation qui arrive pendant attend le commit.
  Le masque (`bg_account_deletion_holds`) s'écrit par une insertion simple après
  retrait de l'ancien : un pseudo déjà mis de côté par un autre compte fait
  échouer la demande au lieu de réécrire le masque de cet autre compte.
  Un échec, ou un match d'aval dont l'adversaire n'est pas encore connu, est
  repris par `settleDeletedSoloEntries`, relancé chaque heure avant les
  suppressions définitives (et au rattrapage de démarrage).
  Chaque entrée se forfaite derrière son verrou nommé (`bg_solo_forfeit_<id>`,
  sans attente) : la demande et le passage horaire lancés ensemble ne posent
  pas deux forfaits, ni deux lignes au journal — le second passe son tour.
- Casts et arbitrages à venir retirés, invitations du compte annulées.
- Après le commit, chaque tournoi de l'entrée solo est rediffusé (son nom
  d'engagé vient de passer au pseudo d'emprunt) ; la réactivation rediffuse les
  mêmes au retour du vrai pseudo, et efface dans sa transaction toutes les
  sessions du compte (une connexion en cours au moment de la demande aurait
  laissé une session qui revivrait avec lui). Une équipe propriétaire seule
  devient fantôme ou dissoute selon ses inscriptions lues **verrouillantes**
  (`LOCK IN SHARE MODE`, table seule) : une inscription validée pendant
  l'attente du verrou de l'équipe est vue.

**E5 / alerte.** Le journal Discord écrit « 🗑️ Compte supprimé » (catégorie
`signups`, sans pseudo ni id) puis **une seule** ligne par tournoi retiré ou
forfaité (`registrations`, « un joueur ») : le forfait d'une suppression passe
`skipForfeitLog` à `forfeitTournamentTeam`, qui tait sa propre ligne de forfait.

**E4 — réactivation.** Se reconnecter dans les trente jours n'ouvre pas de
session : `createSession` (porte unique de toutes les connexions) pose un ticket
`__Host-bg_reactivation` en production (`reactivationCookieName`, nom nu en développement ; jeton de 32 octets aléatoires suivis de leur sceau HMAC-SHA-256 sous une sous-clé de `LOGIN_CODE_PEPPER` — un cookie inventé est refusé sans lire la base, `isAuthenticReactivationToken` ; empreinte SHA-256 dans
`bg_account_reactivation_tickets`, quinze minutes) et lève
`AccountPendingDeletionError` ; le rappel OAuth et le code Discord renvoient vers
`/connexion/reactivation`, qui dit ce qui n'est pas rendu. La connexion Discord
(`createOrGetDiscordUser`) rend l'id d'une ligne en attente qui porte encore ce
Discord, sans rien y écrire, pour atteindre ce point. Seul le clic
« Réactiver mon compte » (`POST /api/auth/reactivate`) consomme le ticket, relit
la fenêtre sous verrou et remet `is_deleted = 0`. **Un compte suspendu se
réactive aussi** (décision du 2026-11-04) : `createSession` lit la demande en
attente avant la suspension, la réactivation se fait, puis la session est
refusée (`403 ACCOUNT_SUSPENDED` avec `reactivated: true`) ; l'écran dit la
réactivation, puis la suspension. Au-delà de trente jours, la connexion est
refusée (`AccountDeletedError`, code `ACCOUNT_DELETED` : 410 au code Discord,
`?error=deleted` au retour OAuth, une phrase FR/EN sur `/connexion`). Depuis ACCOUNT-DELETION-3 : plusieurs tickets
valides par compte (une seconde connexion ne périme pas l'écran ouvert) ; tous
partent à la réactivation, à « Ne pas réactiver » (`DELETE /api/auth/reactivate`,
qui retire aussi le cookie — `/rgpd` le dit, FR + EN) et à toute nouvelle
demande de suppression.

**Jour 30.** `finalizeDueAccountDeletions` (horaire, paresseux, lancé par
`getDatabase` sous `NEXT_RUNTIME`) appelle `finalizeAccountDeletion`, qui relit
la fenêtre sous le verrou et retombe dans la règle habituelle (effacer ou
anonymiser). Idempotent : un compte réactivé ou déjà traité rend `null`.
L'anonymisation remet `deletion_requested_at` à `NULL`.

**Coût et ordre des verrous (revue perf).** Le passage horaire (forfaits, puis
suppressions définitives) tourne derrière le verrou nommé
`bg_due_account_deletions` (`GET_LOCK`, sans attente) : un seul processus pm2 à
la fois, les autres passent leur tour. Ses candidats sont filtrés en SQL (une
inscription à retirer, ou une entrée en cours jamais jouée à forfaiter) et
bornés à `SETTLE_BATCH_SIZE` ; `bg_users.is_deleted` est indexé. La demande et
la suppression prennent `lockTournamentRow` **en premier**, par id croissant,
sur tous les tournois qu'elles touchent — inscriptions solo **à un tournoi pas
encore commencé** (depuis ACCOUNT-DELETION-3 ; un tournoi en cours ou terminé
n'est plus verrouillé pour elles), tournois organisés
(demande), matchs castés, liés ou arbitrés (`listCastTournamentIds`) — avant le
compte, puis les équipes ; les fichiers des avatars en quarantaine sont relevés
sous le verrou du compte, sans lecture de fichier (rien n'est haché, D6).
L'effacement tient le compte **avant** ses lignes de quarantaine
(`retireAccountQuarantinesOn`) ; une issue de contestation, un rétablissement
ou une purge d'avatar prennent donc eux aussi le compte visé **d'abord**
(`lockQuarantineUserFirst`, compte lu par le pool hors transaction), puis la
ligne de quarantaine : un seul ordre, pas d'interblocage.

**E2 — rattrapage.** `reconcileDeletedAccounts` commence par
`settleDeletedSoloEntries` : les comptes déjà supprimés gardant une inscription
à un tournoi actif voient la règle E1 rejouée (retrait ou forfait), sans effet
au second passage. Le reste du rattrapage ignore les comptes en attente.

**E6 — avatar supprimé par la modération (revu par D6, 2026-11-09).**
L'empreinte SHA-256 d'un avatar entre dans `bg_blocked_image_hashes` (aucune
colonne de compte) **quand la modération le supprime** — sans délai depuis un
signalement (`deleteUserAvatarForReport`), depuis la fiche
(`DELETE /api/admin/users/[id]/avatar`), ou à la fin de sa quarantaine
(`purgeQuarantinedLogo` : contestation rejetée, ou échéance passée **sans
contestation** — la purge d'office relit échéance et contestation **sous
verrou** (signalement d'origine verrouillé comme le fait `createContest`) : une
contestation déposée entre-temps arrête la purge, et un avatar contesté suit
l'issue écrite de sa contestation, § Issue écrite ci-dessous) —, dans la
transaction qui décide et avant que le fichier ne
parte (`removeModeratedAvatarFile` / `blockRemovedImageFiles`, ne lèvent
jamais ; toute adresse du dossier `avatars/`, ancien nom de fichier compris ;
l'insertion est retentée une fois, puis les empreintes sont consignées dans
pm2 pour être posées à la main, le fichier partant juste après ; un fichier
déjà absent — course avec une rotation — est dit dans pm2, rien n'étant
bloqué). L'empreinte est toujours bloquée, mais le fichier n'est effacé que si
**plus aucune ligne** ne le désigne (`isUploadReferenced` puis `deleteUnreferencedUpload` : un autre
compte, une quarantaine masquée, ou le masque d'un compte en attente —
`bg_account_deletion_holds` compte parmi les références) ; un fichier gardé
reste servi, et pm2 le dit (« fichier gardé et servi ») pour qu'un exploitant
retire l'autre usage. La relecture sous verrou de la purge d'office tient en
deux instructions (verrou du signalement, puis contestations lues en **lecture
courante**, `LOCK IN SHARE MODE` sans sous-requête, jugées par
`targetContestPending`, même règle que la relève) : une contestation commitée
pendant l'attente du verrou est vue ; sans signalement d'origine, rien n'est
relu. **Compte en attente de suppression** (revue sécurité #571, cycle 3) : sa
ligne est anonyme, mais son avatar attend la réactivation dans le masque,
sous une adresse que seul le masque connaît (`rotateHeldAvatarFile`,
ci-dessous) — la modération l'atteint par `readModeratableAvatar` : elle
l'y supprime (depuis la fiche comme depuis un signalement), l'y **masque** et
l'y **rétablit** (`setHeldAvatar`, sans écriture sur `bg_users` ni entrée solo
à resynchroniser ; revue sécurité #571, cycle 4), puis le bloque et l'efface
comme ailleurs ; un masque sans avatar répond `USER_HAS_NO_AVATAR`, un compte
anonymisé (sans masque) reste introuvable. L'effacement au jour 30 bloque
l'avatar qu'il emporte si une quarantaine `PURGED` dont l'issue n'est pas
`OVERTURNED` le désigne sous l'une ou l'autre forme de l'adresse (servie
`/api/uploads/…` ou disque `/uploads/…`), jamais un avatar seulement masqué
(levable ou définitif selon le mode, § Issue écrite). Le blocage
vaut aussi pour la copie d'un avatar de fournisseur (OAuth) : une image
retirée ne revient pas par la connexion suivante ; une copie importée naît
masquée, un refus y laisse la pastille à initiale. Un avatar seulement **masqué** (`HIDDEN`) se conteste encore : il n'est
pas bloqué, et l'effacement d'un compte n'en bloque plus aucun — il relève ses
fichiers en quarantaine **sous le verrou du compte** et les supprime après le
commit. Un avatar ou un logo dont l'image traitée **ou le fichier téléversé tel
quel** figure à la table est refusé (`IMAGE_BLOCKED`) — le fichier brut compte,
la copie exacte d'un avatar servi étant réencodée en d'autres octets. Un logo
d'équipe supprimé n'est pas bloqué.

**Pseudo d'emprunt gardé au jour 30.** `anonymizeAccount` reprend le pseudo
d'emprunt d'un compte en attente (`is_deleted = 1`, `deletion_requested_at`
posé) au lieu d'en tirer un second : ses adversaires le voient sous ce nom
depuis la demande. Un doublon (course) retombe sur un tirage.

## Issue écrite d'une contestation (D18, D21, D22, D23 — 2026-11-10)

- **Issue écrite** (D22) : `bg_logo_quarantines.contest_outcome`
  (`UPHELD` / `OVERTURNED`, `NULL` tant que rien n'est tranché), posée par la
  modération depuis le signalement (`POST /api/admin/logo-quarantines/[id]/contest-outcome`,
  permission `moderation` ; boutons « Contestation rejetée » / « Contestation
  acceptée » de `/admin/signalements`). Un rétablissement réussi l'écrit
  `OVERTURNED` ; un rétablissement refusé parce que la cible a déjà une autre
  image (`USER_HAS_NEW_AVATAR`, `TEAM_HAS_NEW_LOGO`) aussi (D23).
- **La purge suit l'issue** (`removalBlocksHash`) : `UPHELD` → empreinte
  bloquée, `OVERTURNED` → jamais, qu'elle vienne du staff ou de la passe
  d'office ; sans issue, comme avant (le staff bloque ; la passe d'office ne
  bloque pas un avatar contesté). Le blocage se pose **dans la transaction**
  qui décide (purge, suppression sans délai), plus après le commit.
- **Levée du blocage** (D18) : l'empreinte d'un avatar supprimé est gardée sur
  sa ligne (`image_sha256`, liée au compte jusqu'à la cascade) ; une
  contestation acceptée **après** la suppression la retire de
  `bg_blocked_image_hashes`, sauf si une autre suppression qui l'a bloquée
  (`PURGED`, `hash_blocked = 1`) porte la même empreinte, et jamais un blocage
  **non levable** (`liftable = 0`) : posé sans ligne qui le justifie (fiche du
  joueur, effacement d'un compte), ou rendu tel par l'effacement d'un compte,
  qui emporte ses lignes de quarantaine (`pinAccountBlockedHashesOn`). Une
  ligne antérieure sans empreinte ne peut rien lever (`hashUnknown`, dit au
  staff). L'effacement au jour 30 ignore les suppressions `OVERTURNED` ; il
  bloque l'avatar emporté **levable** si le compte est anonymisé (sa ligne
  reste), **définitif** s'il est effacé. Tout effacement (`eraseAccount`,
  rattrapage au démarrage compris) bloque d'abord, définitivement, les
  empreintes gardées des suppressions du compte dont l'issue est nulle ou
  maintenue (`pinAccountBlockedHashesOn`) — une contestation en attente ne
  pourra plus être tranchée. Un rétablissement refusé (D23) est journalisé au
  staff une fois, comme une issue écrite.
- **Acceptation d'une image encore masquée** : elle se rétablit ; la route
  d'issue la refuse (`QUARANTINE_STILL_HIDDEN`, 409). Un rétablissement refusé
  (D23) écrit `OVERTURNED` sous le verrou de la ligne, et le commite.
- **Journal** (D21) : une ligne `pending` garde aussi `requestedAt`, la date de
  la demande **telle que la base l'a écrite** (`AAAA-MM-JJ HH:MM:SS`, relue
  dans la transaction) ; le rejeu la réécrit telle quelle et la compare texte
  à texte, quel que soit le fuseau du shell. Les anciennes lignes, sans ce
  champ, se rejouent comme avant (date ISO).
- **Seul l'avatar supprimé par la modération est bloqué** (D30, D6) : ni la
  demande du joueur, ni l'anonymisation ou l'effacement au jour 30, ni le
  rattrapage au démarrage ne bloquent un avatar qui n'a pas été supprimé par
  la modération (ligne `PURGED`) — signalé puis seulement masqué, ou jamais
  signalé, il part sans que son empreinte soit gardée.
- **Lien vers le compte** (D31) : l'empreinte reste liée au compte (ligne de
  quarantaine) tant qu'il existe, pour les contestations ; à l'effacement,
  `eraseAccount` bloque définitivement puis efface ces lignes dans la même
  transaction (`retireAccountQuarantinesOn`) — `bg_blocked_image_hashes` n'a
  aucune colonne de compte, et son `created_at` est posé au **jour** près
  (jour de la suppression la plus ancienne — sa purge, à défaut son masquage
  — pour un blocage figé à l'effacement, et pour l'avatar emporté par
  l'effacement : `avatarRemovedByModeration` rend ce jour, passé à
  `blockRemovedImageFiles` par l'option `day`) : l'instant d'un effacement,
  rapproché du journal des suppressions, relierait l'empreinte au compte. Les
  empreintes posées avant la version 10 (alors à l'instant exact, et aussi
  pour un avatar seulement masqué) sont ramenées au jour par
  `RECENT_SCHEMA_CHANGES` et restent bloquées — dit dans T01, `/rgpd` et
  `PRIVACY_CHANGES` (revue juridique #571, cycle 1), comme la suppression
  d'office en attente d'issue que l'effacement fige. Anonymisé, l'avatar emporté
  n'est bloqué que si une suppression le bloquait déjà ou a été maintenue
  (`settledDay`, jour de ces seules suppressions) : une purge d'office en
  attente d'issue ne le bloque pas (revue juridique #571, cycle 2). Le
  blocage est alors déjà posé côté quarantaine (`blockImageHashOn`, issue
  maintenue) ; l'appel de l'effacement ne compte que si le fichier vivant se
  lit encore — retirer le blocage côté quarantaine en ferait un trou.
- **Risque accepté** (D29) : un compte anonymisé garde un blocage levable
  posé à l'effacement sans ligne qui l'enregistre (ligne d'avant les
  empreintes, ou fichier réécrit) ; une contestation acceptée sur une autre
  suppression de la même image peut le lever. Non corrigé, par décision.
- **Gardé tel quel** : un avatar seulement masqué que l'effacement emporte
  n'est pas bloqué (D19, D6) ; l'avatar par défaut d'un fournisseur n'a pas
  d'exclusion — la modération ne le supprime pas (D20). L'empreinte
  perceptuelle (D17) est gardée à côté du SHA-256 depuis EF-72
  (`BLOCKED_IMAGE_PHASH.md`).

## Solde ERREUR.txt (ACCOUNT-DELETION-2, 2026-11-10)

- **Dernier administrateur** : la demande d'un administrateur est refusée (`LAST_ADMIN_ACCOUNT`, FR+EN dans `deletion.errors`) s'il ne reste aucun autre administrateur vivant et non suspendu (un suspendu ne peut ouvrir de session). Les autres administrateurs se relèvent sans verrou, puis le premier se verrouille par sa clé et se relit (une recherche verrouillée sans index sur `is_admin` verrouillerait toute la table). Le rejeu d'une demande journalisée n'est pas refusé. Revue sécurité #579 : sous ce verrou, la suspension de l'autre administrateur se relit en lecture verrouillante (`LOCK IN SHARE MODE`, donc courante) ; la réactivation se rejoue sur interblocage (`retryOnDeadlock`, suites d'après commit dehors) ; une annonce qui échoue après le commit de la demande ne la fait plus passer pour un échec ; l'export lit le nom d'une colonne absente quelle que soit la langue du serveur.
- **Interblocage** : la transaction de la demande (`requestAccountDeletion`) et celle de la suppression définitive (`deleteAccountNow`) se rejouent entières par `retryOnDeadlock` (une désignation d'arbitre verrouille le match puis le compte, la suppression l'inverse).
- **Arbitrages et casts retirés** : les matchs non joués que le compte arbitrait sont annoncés au staff (ligne anonyme « Arbitre retiré d'office — l'arbitre n'est plus disponible », `ACCOUNT_WITHDRAWN`, aucun avis au compte) ; ceux-là et ceux dont son cast est retiré partent, tournoi en cours, s'ils n'attendaient plus que lui (`relaunchAfterRefereeWithdrawal`, listes rendues sous verrou par `withdrawUserCasts`, casters relus en lecture courante). Annonces envoyées au commit (`flushBotLogs`), jetées sur annulation ; rien de tout cela au rejeu d'une restauration.
- **Réactivation** : le ticket se lit hors transaction, puis le compte se verrouille avant de consommer le ticket (même ordre que la suppression définitive, instantané pris après le verrou).
- **Contacts de match** : un compte en attente de suppression n'y figure plus (`u.is_deleted = 0`).
- **Tolérance de schéma** : `deletion_requested_at` absente → connexion et annuaire ne tombent pas ; `bg_account_deletion_holds` absente → inscription et renommage ne tombent pas ; l'export des rôles de match retire seule la colonne récente refusée (lue `NULL`).
- **Ménage** : les tickets de réactivation échus partent à chaque passe horaire, et tous ceux du compte à toute anonymisation (`anonymizeAccount`) ; le rattrapage au démarrage efface les fichiers d'avatar masqués du compte effacé, après le commit.

## Solde ERREUR.txt (ACCOUNT-DELETION-3, 2026-11-10)

- **Avatar mis de côté, adresse morte** : après le commit de la demande,
  `rotateHeldAvatarFile` (`lib/server/avatar-rotation.ts`) renomme le fichier
  de l'avatar gardé par le masque sous un nom aléatoire et réécrit le masque
  (`… WHERE user_id = ? AND avatar_url = ?`) : l'ancienne adresse, connue de
  qui l'avait vue, rend 404, et les variantes de l'optimiseur d'images sont
  purgées — même réponse que pour un avatar masqué (`rotateHiddenAvatarFile`).
  La réactivation rend l'avatar sous sa nouvelle adresse. Un fichier qu'une
  autre ligne désigne est copié, pas renommé (`isUploadReferenced` avec
  `exceptHoldOf`). Écriture perdue : le fichier est remis en place si le masque
  ou la ligne du compte (réactivation entre-temps) désigne encore l'ancienne
  adresse — ou si une autre ligne la désigne (quarantaine `HIDDEN` d'un avatar
  masqué entre-temps) —, supprimé sinon. Un échec est dit dans pm2, la demande
  est faite.
  Seule limite : la copie déjà gardée par un navigateur. Comptes en attente
  **avant** ce lot : `NODE_ENV=production npm run rotate:held-avatars`, une fois.
- **Jeu de verrous** : seuls les tournois **pas encore commencés** de l'entrée
  solo sont verrouillés (`listSoloRegistrationTournamentIds(…, true)`) — une
  inscription à un tournoi en cours ou terminé ne se retire jamais. Sous le
  verrou du compte, la demande et la suppression relisent cette liste
  (`assertSoloLockSetFresh`) : une inscription prise entre le relevé et le
  verrou fait rejouer la transaction avec un relevé frais
  (`retryOnStaleLockSet`, trois essais ; au dernier, l'issue prudente d'avant).
  Le rattrapage de démarrage verrouille lui aussi les tournois des casts et
  arbitrages **avant** le compte, et tourne derrière le verrou nommé du passage
  horaire (`bg_due_account_deletions`) : un seul processus à la fois, celui
  qui passe son tour le dit (`console.info`).
- **Accueil et #live** : `withdrawUserCasts` rend `liveTournamentIds` (tournois
  dont un match touché n'est pas terminé) ; seuls ceux-là sont publiés avec
  `landingLive` — un arbitre ou un lien retiré d'un match joué ne vide plus le
  cache de l'accueil. Le message #live, lui, est **toujours** redemandé
  (`publishMatchUpdatedEvent` → `scheduleLiveEveningRefresh`) : il pouvait
  porter le lien d'un caster, qui part « matchs joués compris » (T04) — à
  garder.
- **Passage horaire** : un compte « dû » pour SQL mais que la finalisation
  laisse tel quel (horloge de Node, réactivation à l'instant) est écarté le
  temps d'un passage (90 minutes ; six heures pour un échec), au lieu d'occuper
  une des cent places du relevé.
- **Forfaits en tâche de fond** : la réponse de la demande n'attend plus les
  forfaits de l'entrée solo ; la passe horaire reprend ce qui n'aboutit pas.
- **Rejeu silencieux** : une demande rejouée après restauration n'envoie ni
  alerte Discord, ni ligne de retrait ou de forfait, ni avis de propriété ; les
  lecteurs et les caches sont rafraîchis, les forfaits attendus (le script
  ferme son pool).
- **Seul joueur, quel que soit le rôle** : le dernier membre vivant d'une
  équipe dont le propriétaire est déjà anonymisé la rend fantôme (tournoi pas
  terminé) ou la dissout, comme le ferait un propriétaire.
- **Pseudo déjà mis de côté par un autre compte** (course de la réactivation) :
  la demande n'échoue plus (500) — le masque garde le pseudo suivi de « OG »
  (`insertDeletionHold`), celui que la réactivation aurait rendu (R3), sans
  rien révéler de l'autre demande. `reactivationPseudoCandidate` coupe entre
  deux graphèmes (ni liant ni signe combinant orphelin avant « OG »).
- **Réactivation** : une seconde connexion ne périme plus le ticket d'un écran
  déjà ouvert (tous partent à la réactivation) ; le cookie n'est retiré que
  réactivation faite ou ticket périmé — une panne passagère laisse réessayer ;
  session impossible après réactivation → `REACTIVATED_LOGIN_REQUIRED` (503),
  l'écran dit la réactivation et renvoie à la connexion ; `pseudoChanged` (sur
  chaque issue où le compte revit) ajoute une notification : le pseudo d'avant
  n'a pas pu être rendu ; « Ne pas
  réactiver » (`DELETE /api/auth/reactivate`) retire le cookie et **tous** les
  tickets du compte (autres postes compris) et dit que la suppression suit son
  cours ; sans cookie, l'écran ne parle plus de
  « lien expiré » ; un refus non enregistré (réseau, délai de 8 s) est dit et
  rend la main ; après un échec le focus revient au bouton du geste ; la
  connexion par code garde son formulaire fermé pendant le renvoi.
- **Textes** : aperçu `UNKNOWN`, `reactivation.notUndone` (FR + EN), registre
  T01 (« déjà commencé ou terminé ») ; `/rgpd` lit la durée du ticket dans
  `REACTIVATION_TICKET_MINUTES`.
- **Revue indépendante (2026-11-10)** : un avatar que la modération
  **rétablit** pendant l'attente revient dans le masque à son adresse
  d'origine — `announceImageRestored` rejoue donc `rotateHeldAvatarFile` ;
  l'équipe devenue **fantôme** ferme les appartenances encore ouvertes (comptes
  déjà supprimés : une fantôme n'a aucun membre) ; la passe horaire ne
  verrouille plus que les tournois pas encore commencés ; le masque ne prend
  pas un « PseudoOG » qu'un autre compte porte ; « Ne pas réactiver » borne
  son attente par `AbortController` (pas `AbortSignal.timeout`).
- **Déjà réglés, entrées retirées** : rejeu sur interblocage de la demande,
  ordre tournois organisés → compte, rejeu d'une ligne finale sur un compte
  restauré vivant (il repasse par la demande), lignes illisibles du journal
  gardées à la réécriture.

## Solde ERREUR.txt (EF-62, 2026-11-13)

- **Tournois synchronisés avant le retrait** : la demande, la suppression
  définitive et la passe horaire (`settleDeletedSoloEntries`) appliquent
  d'abord `syncTournamentState` aux tournois solo ouverts du compte
  (`syncOpenSoloTournamentsOn`, sous leurs verrous). Un tournoi resté
  `REGISTRATION` en base après son heure de départ démarre alors dans la même
  transaction : son entrée se forfaite au lieu d'être retirée d'un tirage déjà
  dû. Les journaux du bot de ce démarrage partent après le commit
  (`flushBotLogs`), sont jetés sur un échec (`discardBotLogs`) ; les tournois
  démarrés sont rediffusés.
- **Retrait d'une inscription, un seul chemin** : `withdrawRegistrationOn`
  (`tournaments/registration-removal.ts`) — DELETE puis `resequenceSeeds` —
  sert au retrait par le staff, à la demande et à l'effacement (`eraseAccount`).
- **Forfait sans match ouvert** : une entrée est forfaitable si elle a un match
  `PENDING`/`READY` dont **les deux** places sont prises, ou un classement
  `ACTIVE` (suisse et survie à la phase courante — `current_phase_id` en
  `MULTI` —, BG Survie avant ses phases finales) : l'abandon la retire d'une
  ronde qui n'est pas encore tirée. La passe horaire met de côté (30 min, doublé à chaque échec, 6 h au plus)
  (`SETTLE_IDLE_MS`, au plus mille comptes en mémoire) un compte dont le
  passage n'a rien fait, ou a échoué.
- **Aperçu confirmé** : le DELETE de la modale envoie le motif qu'elle a
  annoncé (`confirmedReason`). S'il ne correspond plus à l'aperçu relu juste
  avant l'écriture, hors verrous (une partie jouée entre-temps, un tournoi
  créé), le serveur répond 409 `ACCOUNT_DELETION_PLAN_CHANGED` sans rien
  faire, et la modale se recharge avec le nouvel aperçu. Corps absent ou
  illisible : rien n'est comparé. Un changement survenu entre cette relecture
  et les verrous (le successeur d'un tournoi organisé suspendu entre-temps)
  n'est pas refusé : la demande aboutit et sa réponse porte le motif réel,
  que la notification de succès décrit.
- **Rediffusion des tournois qui le nomment** : demande et réactivation
  republient tout tournoi non terminé qui nomme le compte
  (`listNamingTournamentIds` : inscription solo ou d'équipe, cast, lien de
  diffusion, arbitre, déclencheur du live), pas seulement ceux de son entrée
  solo.
- **Rattrapage moins coûteux** : la branche « compte sans trace » de
  `reconcileDeletedAccounts` (balayage complet) ne tourne qu'une fois par jour
  (`deleted_accounts_full_scan_at` dans `bg_settings`, posé seulement sans
  échec) ; l'anonymisation remet ses colonnes facultatives en une seule
  instruction (`resetOptionalColumns`, colonne par colonne en repli si une
  colonne manque).
- **Comptes sans fiche** : la liste (`loadProfilelessPlayerIds`) vit sous sa
  propre clé (dix minutes, vidée par `invalidateTeamIdentityViews` et par une
  suppression de tournoi, `invalidateTeamRanking`), plus sous le préfixe du
  classement que chaque score vide. La fiche lit la même liste
  (`anonymizedAccountHasNoPage`) ; liste illisible, elle interroge le seul
  compte en base (jamais une fiche rouverte par une panne). Les liens affichés
  la questionnent par identifiant et nom affiché (`POST /api/players/profileless`, D86, nom exigé depuis la revue sécurité EF-65) ;
  `/rgpd` dit qu'une page déjà ouverte garde son lien jusqu'au rechargement.
- **Revue standard cycle 1** : les traces du plan rendu se lisent après le
  journal et les suites, et une panne ne fait plus passer la demande pour un
  échec (plan confirmé ou aperçu gardé) ; le rejeu d'une restauration ne
  synchronise pas les tournois (ni lancement ni annonce) ; la suppression
  définitive ne rediffuse que les tournois passés en cours ; une annonce en
  échec après le commit de la passe horaire n'annule plus ses suites ;
  `listNamingTournamentIds` borne l'effectif d'équipe au coup d'envoi ; textes
  du délai tirés de `ACCOUNT_REACTIVATION_DAYS` (FR + EN).
- **Revue standard cycle 2** : `npm run replay:deletions` coupe tout envoi
  sortant du processus (`muteOutboundForProcess`, `lib/server/outbound-mute.ts` :
  bot Discord dégradé comme injoignable, push sans envoi), forfaits et retraits
  rejoués compris ; la suppression définitive rejouée ne synchronise pas non
  plus les tournois (la passe horaire les lance ensuite) ; une équipe que la
  demande vient de quitter fait rediffuser ses tournois pas terminés
  (`listNamingTournamentIds(…, leftTeamIds)`) ; une double panne de lecture
  ferme la fiche (404) au lieu de lever ; un écouteur qui lève après le commit
  de la passe horaire n'annule plus ses suites ; description de la page de
  réactivation par `formatMessage`.
- **Revue standard cycle 3** : envois coupés, aucun balayage de notifications
  ne part (`throttledSweep` : départs de match, nouveaux matchs, brief du
  salon) — il réserverait chaque notification avant un envoi impossible, qui
  serait perdue au retour du site — ni la mise à jour des soirées #live ; le
  rejeu se dit par l'option `replay: true` (demande, suppression, finalisation),
  `accountCreatedAt` ne vérifiant plus que l'identité du compte ; la passe
  horaire garde ses forfaits et le compte dans le lot quand la rediffusion
  d'un retrait commis lève ; la liste des comptes sans fiche se lit par
  dichotomie (triée par id). Gardé : la double panne de lecture rend 404
  (décision du cycle 2).
- **Revue standard cycle 4** : le balayage des annonces de confidentialité
  (`dispatchPrivacyChangeNotifications`, son propre étranglement) ne part pas
  non plus envois coupés, et `throttledSweep.schedule` n'arme aucun minuteur
  quand sa garde est fausse. Tout nouveau balayage qui **réserve avant
  d'envoyer** lit `outboundMuted()` (ou passe par `throttledSweep`). La passe
  horaire rediffuse et journalise chaque retrait commis dans deux `try`
  distincts ; la liste des comptes sans fiche est triée dans le code (pas
  seulement par `ORDER BY`) et se lit par `sortedIdsInclude`
  (`lib/shared/sorted-ids.ts`), route d'équipe comprise.
- **Écrans** : la confirmation liste ce que la demande transmet ou retire
  (`deletionDialogContent`), les restes après la fin du délai derrière un
  « i » ; la page de réactivation dit ce qui revient en une phrase (détail
  derrière un « i ») et liste ce qui n'est pas défait. Pas de liens vers
  équipes ou tournois : la page s'affiche avant toute session.
- **Rejeu d'une sauvegarde** : `/rgpd` et le registre (T01) disent qu'une
  demande encore en attente dans la sauvegarde restaurée reprend la date du
  journal (`REDATE`).
- **Obsolètes** : `hasMatch` du retrait solo (déjà borné au tournoi, et un
  match n'existe qu'après le départ, désormais synchronisé) ; relecture des
  entrées jouées par la passe horaire (filtrée par les candidats).

## Décisions requises (ouvertes)

- Même avatar mis de côté : masqué ou supprimé par la modération, le joueur
  en attente n'en reçoit **aucun avis** (`userRecipient` écarte
  `is_deleted = 1`), alors que `/rgpd` § Signalements promet motifs et voies de
  recours (DSA art. 17) — prévenir à la réactivation, ou le dire dans les
  textes ?
- Revue juridique #571, cycle 3 (non relu) : le blocage de l'empreinte n'est
  pas garanti en cas d'échec (fichier déjà absent, insertion qui échoue deux
  fois : consigné dans pm2 seulement ; adresse hors `avatars/` : rien) — faut-il
  différer l'effacement du fichier jusqu'au blocage réussi ? La règle « fichier
  gardé s'il sert ailleurs » ne vaut que pour la suppression sans délai (purge
  et masquage ne la vérifient pas) — l'étendre ?

**Textes légaux (D6).** Registre T01 (finalité, base légale, catégorie
« Empreintes … des avatars supprimés par la modération », conservation dès la
suppression — y compris par le staff qui rejette une contestation, pas à la
purge d'office d'un avatar contesté —, avatar masqué exclu, fichier gardé s'il
sert ailleurs ; la modération atteint l'avatar mis de côté
d'un compte en attente), `/rgpd` FR+EN (§ Suppression du compte et
§ Signalements) et l'entrée `2026-11-empreinte-avatar-supprime` de
`PRIVACY_CHANGES` (FR+EN), testés dans `account-deletion-d2-texts.test.ts`.
Complétés pour D22, D30, D31 : l'empreinte est dite gardée dans une liste qui
ne désigne aucun compte (datée au jour près) **et**, tant que le compte existe
(anonymisé compris), sur la décision de suppression avec l'issue de sa
contestation (T01, T11 — durée de cette décision —, `/rgpd` § Signalements) ;
un avatar jamais supprimé par la modération ne laisse aucune empreinte.
**Conditions v10** (D12) : `TERMS_OF_USE.md` § Versions, entrée
`2026-11-conditions-v10-avatar-et-succession` (FR+EN) ; ces deux « décisions
requises » (avatar mis de côté, conditions v9) sont ainsi soldées.

## Voir aussi

- `docs/AUTHORIZATION_RULES.md` — qui peut supprimer quoi.
- `docs/features/SOLO_TOURNAMENTS.md` — pourquoi l'entrée solo survit à son joueur.

## Notes reprises de CLAUDE.md

Texte déplacé tel quel depuis `CLAUDE.md` (allègement du fichier chargé à chaque session).

- **Suppression d'un compte** (`lib/shared/account-deletion.ts` pur + `deleteOwnAccount`) : la suppression n'avait qu'un geste — **anonymiser** —, juste pour un joueur qui a joué (ses matchs, son palmarès et le bilan de ses équipes se lisent sur des lignes qui le référencent : l'effacer réécrirait l'histoire de gens qui ne l'ont pas demandé), faux pour un compte qui n'a **rien laissé** : un joueur inscrit un soir et jamais engagé repartait en laissant « compte_supprime_412 » à l'annuaire pour toujours. Un seul critère, quatre traces : **a joué un match** (un match compté — `playedMatchSql` — d'une équipe dont il était membre pendant le tournoi, fenêtre d'appartenance des statistiques, ou de son entrée solo ; être au roster d'une équipe engagée ne suffit pas), **entrée solo inscrite**, jouée ou non (son nom d'engagé est son pseudo et `bg_teams.solo_user_id` n'a volontairement aucune clé étrangère ; trace et motif `SOLO_REGISTRATIONS` à part, sa phrase ne promettant aucune statistique ; une entrée solo jamais inscrite part avec le compte), **organisateur** d'un tournoi (`organizer_user_id` est `NOT NULL` en `ON DELETE RESTRICT`, la base refuserait) et **`OWNER`** d'une équipe vivante (`bg_team_members` cascade, l'équipe resterait sans titulaire). Les deux dernières n'élargissent rien : ce sont les cas où « effacer » ne veut rien dire. Décision **conservatrice** — dans le doute on anonymise, les deux erreurs ne se valant pas. Les cascades font l'effacement ; ce qu'aucune clé étrangère ne couvre demande un geste — les visites, elles, n'ont rien à détacher : `bg_site_visits` ne garde aucun lien vers un compte, seulement une empreinte salée. D'abord le **fichier de l'avatar**, que `avatar_url` ne fait que désigner : les photos OAuth étant **copiées** chez nous à la connexion, presque tout compte effaçable en a un, et la ligne partie son chemin est perdu tandis que l'image reste servie par `/api/uploads/avatars/…` — chemin relevé **avant** l'écriture, fichier supprimé **après le commit** (un `unlink` ne se défait pas), à l'anonymisation comme à l'effacement. Traces et écriture vivent dans **une seule transaction**, ouverte par un `SELECT … FOR UPDATE` sur la ligne du compte en toute première instruction (même piège `REPEATABLE READ` qu'ailleurs) : elle ferme l'état intermédiaire des deux écritures *et* la seule course qu'aucune clé étrangère ne tranche — l'**entrée solo**, `ensureSoloEntry` posant le **même** verrou avant d'en créer une. Les trois questions tiennent en **une** requête : un `await` entre elles laisserait créer un tournoi entre la deuxième et la troisième. La confirmation **décrit ce qui va se passer** (`GET /api/profile/deletion`, lecture seule, appelée sur le chemin de la suppression et jamais au chargement du profil) et `DELETE /api/profile` **rend le plan appliqué**, l'écriture reposant la question sur son propre instantané. Le **mode ne suffit pas** à rédiger la phrase : « tes statistiques resteront, elles appartiennent aussi aux équipes que tu as affrontées » est faux de qui n'est retenu que par une équipe possédée ou un tournoi organisé — d'où un **motif** (`AccountRetentionReason`), une phrase par motif, et celle du propriétaire d'équipe qui nomme le geste levant la conservation (transférer ou dissoudre). `accountDeletionPlan` construit mode et motif **ensemble**, deux calculs séparés pouvant se contredire dans une même réponse. Le bouton se ferme **avant** l'aperçu : `window.confirm` ne bloque le second clic que tant qu'il est la première instruction, un `await` devant lui rouvrant la fenêtre du double envoi. Une clé étrangère peut refuser **malgré** le verrou (ses contrôles lisent la dernière version commitée, pas l'instantané) : `isReferencedRowError` traduit le message brut de MySQL — qui nomme base, table et contrainte, et partirait tel quel dans la notification — en `ACCOUNT_STILL_REFERENCED`, rendu en français par `accountDeletionErrorMessage`, qui nomme la suite (réessayer, le second passage anonymise). **Le compte conservé l'est sous un pseudo d'emprunt** (`lib/shared/anonymous-pseudos.ts`, un nom de la liste de mille suivi d'un suffixe aléatoire de six caractères — D99 —, sans relecture des pseudos portés, départagé par l'index unique en cas de collision, posé dans la même instruction que `is_deleted = 1`) et perd aussi ses rôles de plateforme et ses consentements ; `getFullProfile` rend `isDeleted` et la fiche l'annonce (en-tête gris en tirets, avatar barré, étiquette « Compte supprimé »). `reconcileDeletedAccounts` applique la règle du jour aux comptes **déjà** supprimés, une fois par processus du serveur (`NEXT_RUNTIME`), en tâche de fond après les migrations : sans match → effacés, ancien `compte_supprime_<id>` ou rôles restants → ré-anonymisés. Côté annuaire, `/joueurs` masque les comptes anonymisés **par défaut** derrière une **icône seule**, volontairement discrète (`UserX`, `aria-pressed`), qui remplace la case qui les comptait, sans jamais les retirer de la réponse — c'est le seul moyen de retrouver un adversaire d'un tournoi passé ; leur carte est en retrait, mais **jamais** par une opacité posée sur la carte (elle emporterait la mention qui l'explique) ni sur `.plTeam` (un contexte d'empilement y ferait passer le lien d'équipe sous la plaque `.cardOverlay`, menant à la fiche du joueur). Le verrou ne couvre pas ce qui **reprend après lui** : une sauvegarde de profil ou un téléversement d'avatar déjà partis attendent le commit puis reposaient l'identité réelle sur la ligne anonymisée (et, par `syncSoloEntryIdentity`, jusque sur la carte de match en direct de la vitrine) — d'où un `AND is_deleted = 0` sur les deux écritures, relu sur `affectedRows` (mysql2 pose `FOUND_ROWS`, le nombre compte les lignes **appariées**) : l'avatar rend un booléen que la route traduit en ménage du fichier déjà écrit, le profil lève `ACCOUNT_DELETED` → **409**, rendu en français par le registre de `/profil` (`ACCOUNT_DELETED_WRITE_MESSAGE`). Et une ligne anonymisée garde un pseudo : `getUserIdByPseudo`, unique traduction « pseudo → compte à rattacher » (invitation dans une équipe, reprise d'une fantôme), filtre `is_deleted = 0` — sans quoi une demande d'adhésion déposée avant la suppression faisait **rejoindre** le roster à un compte qui ne peut plus ouvrir de session. La même seconde d'écart vaut pour ce qui repose une **porte d'entrée** : `writeVerifiedTag` et les cinq écritures de `linkOAuthIdentity` (`discord_id`, `google_sub`, `blizzard_sub` — les colonnes mêmes par lesquelles on se connecte) portent la condition, comme le **détachement** l'avait déjà ; sans elle, un compte « supprimé de façon irréversible » redevenait joignable par OAuth, tag certifié republié à l'arbitrage. Dernier chemin refermé, celui qui ne passe par aucun pseudo : une **demande d'adhésion** restée `PENDING` s'accepte sur un identifiant, et faisait rejoindre un roster vivant à un compte supprimé — `anonymizeAccount` passe donc en `CANCELLED`, dans sa transaction, tout ce qui pend au nom du compte (le mode « effacement » n'a rien à faire, la cascade l'emporte). `adoptRemoteAvatar` est la plus longue de ces courses (un téléchargement sortant sépare sa lecture de son écriture) et la seule qui laisse un **fichier** derrière elle : l'écriture refusée reprend donc la photo qu'elle vient de poser. Enfin la confirmation ne part plus d'une hypothèse : l'aperçu injoignable donnait la phrase de `TOURNAMENTS` (« le compte devient anonyme, tes statistiques restent ») quand le serveur, qui re-décide sur son instantané, pouvait **effacer entièrement** — d'où `RETENTION_UNKNOWN`, une troisième phrase qui ne promet ni conservation ni effacement, et qui porte le `default` du `switch` (une valeur inattendue doit mener à la description la plus prudente, pas à la plus définitive). **L'effacement réveille des cascades que l'anonymisation n'exécutait jamais** : `bg_team_invitations.created_by` était `NOT NULL ON DELETE CASCADE`, si bien qu'un gérant sans historique emportait en partant les invitations encore en attente chez des tiers — la colonne devient nullable en `SET NULL` (l'invitation est l'acte de l'**équipe**, la colonne n'est lue nulle part, et `bg_endurance_penalties.created_by` tranche déjà ainsi) ; à l'inverse `bg_discord_login_challenges` n'a **aucune** clé étrangère (elle est indexée sur un identifiant Discord) et n'est purgée que par la demande d'un autre joueur — ses lignes sont donc effacées dans la transaction, l'identifiant relevé **sous le verrou** avec le chemin de l'avatar. Enfin la suppression d'avatar écrit **la base avant le fichier** et refuse en 409 comme le téléversement : l'ordre inverse laissait `avatar_url` pointer sur un fichier disparu quand l'écriture échouait. Voir `docs/features/ACCOUNT_DELETION.md`.

## Alertes AutoMod d'un compte supprimé (D56b)

La ligne « Suppression de compte demandée » du journal du staff sur Discord
(`formatAccountDeletionLog`) se prolonge, pour un compte annoncé dans #live en
tournoi individuel ou programmé (`START_TIME`) sur un match casté, des soirées
#live où il a pu paraître — tournoi, jour, une heure
(`listLiveAnnouncementsForDeletionLog`) : les modérateurs suppriment **à la
main** toutes les alertes AutoMod des messages de ces soirées (la ligne ne dit pas
lesquelles citent le compte),
avant comme après l'heure citée (le message d'une soirée liste à l'avance les
matchs programmés et reprend ceux déjà annoncés), que ni le site ni le bot ne savent
retrouver. Jamais un pseudo ni un identifiant ; cinq soirées citées, les
autres comptées puis citées par des lignes de suite, cinq par ligne
(`formatAccountDeletionFollowUpLogs` ; « et d'autres, plus anciennes » au-delà de 500 lignes lues, un match programmé en comptant deux) ;
lecture en échec → « vérifier le salon d'alertes ». Détail :
`LIVE_STREAMS.md` § Information des joueurs.

## Revue performance (EF-62, cycle 1)

- **Liste des comptes sans fiche** : une lecture en échec n'est pas gardée par
  le cache ; pendant `PROFILELESS_FAILURE_BACKOFF_MS` (15 s) la dernière liste
  connue (conservée une heure) est servie, ou rien n'est demandé (une ligne de
  journal par panne). La clé de cache est déclarée en tête
  de `ranking-cache.ts`. Côté client, un essai en échec attend
  `PROFILELESS_RETRY_MS` (15 s) au lieu de repartir à chaque page.
- **Coup d'envoi tardif** : `startDueTournaments` (`tournament-start-sync.ts`)
  remet à l'heure, avant la transaction et sous le seul verrou du tournoi, ceux
  dont l'état stocké est en retard — plus sous le verrou du compte. Le passage
  horaire ne relit un tournoi qu'une fois par passe ; la synchronisation de la
  transaction de suppression reste le filet.
- **Passage horaire** : mise à l'écart d'un compte sans effet de 30 min,
  doublée à chaque échec de suite jusqu'à 6 h (`SETTLE_IDLE_MS`,
  `SETTLE_IDLE_MAX_MS`) ; la requête des candidats garde un texte fixe (lecture
  de `SETTLE_BATCH_SIZE + 1000` lignes, mises à l'écart retranchées en code, au
  lieu d'un `NOT IN` à mille paramètres). Les existences de classement
  (`bg_*_standings`) se lisent par clé primaire.
- **Relevé complet** (`reconcileStaleFullScan`) : mené aussi par le passage
  horaire quand le marqueur du jour est périmé, au plus une tentative par jour
  et par processus.
- **Demande et réactivation** : le relevé des tournois qui nomment le compte part
  en parallèle de la suite ; la réactivation lit ses deux listes ensemble.

## Revue sécurité (EF-62, cycle 1)

- **Liste sans fiche** : cache d'un seul processus (le site tourne en un
  processus pm2). Sa copie tronquée envoyée au navigateur a disparu avec D86
  (EF-65) : seuls les identifiants affichés sont questionnés.
- **Motif rendu par la demande** : les traces se relisent après le commit et le
  journal mais **avant** les suites, dont les forfaits en tâche de fond
  compteraient comme des matchs joués.
- **Aperçu confirmé** : une panne de sa relecture ne suspend pas la demande (la
  comparaison est sautée) ; le repreneur qu'il a trouvé sert d'indice à la
  transaction (un seul balayage de `bg_users`).
- `syncOpenSoloTournamentsOn` vit dans `tournament-start-sync.ts`, partagé par
  la demande et la suppression définitive ; `listNamingTournamentIds` lit les
  équipes quittées par une requête de forme fixe par équipe ; le relevé complet
  horaire ne relit pas son marqueur ; une réponse qui ne change rien ne
  re-rend pas les liens.
- La liste compte aussi les comptes en attente (leur fiche répond 404 pendant
  les trente jours) ; depuis D86, seule la réponse pour les comptes affichés
  part au navigateur.

## Revue juridique (EF-62, cycle 1)

- **Forfait d'une entrée solo, dit exactement** : `/rgpd` (FR et EN), le
  registre (T01), la modale (`deletion.handoverList.forfeit`, `handover`,
  `ACCOUNT_DELETION_HANDOVER`) et la page de réactivation disent qu'un tournoi
  à classement pose un abandon du classement, et qu'un match d'arbre qui attend
  encore son adversaire n'est perdu qu'une fois celui-ci connu, au passage
  horaire qui suit. À la réactivation : les matchs déjà perdus le restent.
- **Correction d'arbitrage** : `adminResolveMatchPublic` oublie la liste des
  comptes sans fiche (`invalidateProfilelessPlayers`) quand l'issue d'un match
  clos change — la fiche d'un compte anonymisé privé de son seul match joué
  tombe aussitôt. Un score ordinaire ne la vide toujours pas.
- **Réactivation** : `keptLead` nomme l'avatar masqué **ou supprimé** et dit à
  part qu'un compte suspendu revient suspendu ; `kept` (derrière le « i »)
  tient en deux phrases.
- **Requête staff des pseudos laissés tels quels** (`UNTRUSTED_NAMES.md`) :
  barres obliques inverses doublées et classe alignée sur
  `withoutInvisiblesKeepingSpaces`.
- `REGISTER_UPDATED_AT` avancé (texte de T01 changé). Aucune entrée
  `PRIVACY_CHANGES` : rien de collecté, lu, gardé ni effacé ne change, seules
  des précisions.
