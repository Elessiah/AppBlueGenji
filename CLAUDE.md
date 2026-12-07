# CLAUDE.md

Chargé à chaque session : règles transverses seulement. Chaque fonctionnalité a son document dans `docs/features/`, listé par domaine dans **`docs/features/INDEX.md`** — le lire avant de toucher une fonctionnalité (`X.md` seul = `docs/features/X.md`).

## Project Overview

Tournois amateurs Marvel Rivals / Overwatch (équipes, joueurs), liés à un bot Discord.

## Commands

```bash
npm run dev  # Dev server (Turbopack)
npm run build  # Production build
npm run lint  # ESLint
npm run typecheck  # TypeScript 7 sur l'app et tests/ (tsconfig.typecheck.json) — CI
npm run typecheck:ts5  # même contrôle avec TypeScript 5 (celui de Next, ts-jest, ESLint)
npm test  # Jest
npm run seed  # Matrice de données de test (docs/seed/SEED_RULES.md)
~/apps/updateBlueGenji.sh [bot|site] [--force|--dry-run]  # Déploiement prod, sans sudo ; scripts de production → docs/DEPLOYMENT.md (ne jamais effacer les journaux pm2)
npx jest tests/path/to/file.test.ts  # un seul fichier
```

## Architecture

### Stack
- **Next.js 15** (App Router), React 18, TypeScript strict.
- **MySQL 8+** via `mysql2` — **aucun ORM**, SQL brut, schéma joué à la première requête (`lib/server/database.ts`).
- **La production tourne sous MariaDB 11.8**, pas MySQL : une syntaxe propre à MySQL ne casse qu'en production. Deux l'ont fait — `FOR UPDATE OF m` et `FOR SHARE` : verrouiller une seule table par une requête **sans jointure**, et écrire `LOCK IN SHARE MODE`. `tests/lib/server/mariadb-sql-compat.test.ts` balaie les sources ; y ajouter tout nouveau motif découvert.
- **CSS Modules + `app/globals.css`** (aucun framework utilitaire), Radix UI Slot, Lucide.
- Types partagés : `lib/shared/types.ts` (à lire en premier). Alias `@/*` → racine.

### Routes
- `/` vitrine · `/connexion` connexion sans mot de passe · `/regles` + `/regles/[slug]` règles par mode.
- `/(secured)/*` : `tournois`, `equipes`, `joueurs`, `profil`, `signalements` — sans session : carte « Connexion requise » en 200.
- `/api/*` : REST uniquement (ni tRPC ni server actions).

### Auth (`lib/server/auth.ts`) → `AUTH_SYSTEM.md`
Sessions `bg_user_sessions` (30 j, cookie `__Host-bg_session` en prod, `bg_session` en dev). **Aucun mot de passe** : OAuth Google/Discord/Blizzard, code Discord par message privé, Google One Tap. Un quota se **réserve en une instruction** (`UPDATE … WHERE attempts < ?` + `affectedRows`), jamais lu puis écrit après un `await`. Écritures `/api/` : provenance vérifiée (403 `CROSS_SITE_REQUEST`). Une réponse d'erreur ne porte **qu'un code** (`fail`), jamais une phrase. Un geste qui change la barre de navigation appelle `router.refresh()`.

### Database (`lib/server/database.ts`, schéma sous `lib/server/database/`) → `docs/DATABASE_SCHEMA.md`
**Un changement de schéma s'écrit à deux endroits** : dans le `CREATE TABLE` (`database/schema/`, bases neuves) **et** en `ALTER TABLE` tolérant dans `RECENT_SCHEMA_CHANGES` (bases existantes, où `CREATE TABLE IF NOT EXISTS` ne fait rien) — la seconde entrée se retire une fois jouée partout.

### Tournament Engine (`lib/server/tournaments-service.ts`) → `INDEX.md` § Moteur
Formats `SINGLE`, `DOUBLE`, `SWISS`, `SURVIVAL`, `MULTI`, `BG_SURVIE`. États `UPCOMING → REGISTRATION → RUNNING → FINISHED` ; matchs `PENDING → READY → AWAITING_CONFIRMATION → COMPLETED` ; positions `UPPER`/`LOWER`/`GRAND`. Les modes à classement **rejouent** tout depuis l'historique des matchs (rien n'est accumulé). Une transaction qui lit puis écrit les inscrites prend `lockTournamentRow` **en toute première instruction** (sous `REPEATABLE READ`, une lecture avant le verrou fige un état périmé).

### Live Updates → `REALTIME_REFRESH.md`
SSE : `TournamentSnapshot` (commun) + `TournamentViewerContext` (lecteur) — **tout droit du lecteur se câble sur les deux portes** (flux et REST de secours). **Toute animation infinie lit `var(--deco-anim-state)`**, toute boucle JS lit `useClientPower()`/`useClock()` (`CLIENT_POWER_MODES.md`).

### Bot → `BOT_INTEGRATION.md`
Appels toujours app → bot, dégradation si injoignable — deux exceptions bot → site (`SITE_INTERNAL_TOKEN`, boucle locale) : `/message-tournoi` → `TOURNAMENT_STAFF_MESSAGE.md`, annonces GETI (`/api/internal/geti/*`) → `GETI_INFO.md`.

## Environnement, dev, seed
- Variables → `docs/ENVIRONMENT.md`.
- `DEV_AUTH_USER_ID` court-circuite la session en `NODE_ENV=development` seulement — **ne JAMAIS la définir en prod** → `DEV_AUTH_BYPASS.md`.
- `npm run seed` écrase les données `Test_` et régénère la matrice ; refuse la production → `docs/seed/SEED_RULES.md`.

## Key Conventions (règles transverses)

- **Langues** (FR sans préfixe, EN sous `/en`) : tout texte UI d'un dossier migré passe par une clé de traduction (`getTranslations` / `useTranslations`) présente en `fr` **et** `en` ; un lien interne y passe par `LocaleLink` / `useLocaleRouter` (chemin sans préfixe) ; seule l'URL dit la langue → `I18N.md`.
- Interface rédigée en **français** d'abord (l'anglais suit, route par route). Licence AGPL : lien « Code source » dans les pieds de page → `LICENSE_SOURCE_CODE.md`.
- **Erreurs et succès** : toujours en notification bas-gauche via `useToast()` (`@/components/ui/toast` : `showError`, `showSuccess`, `showInfo` neutre), jamais en ligne.
- `lib/server/*` : serveur seulement, jamais importé côté client. `lib/shared/*` : importable partout (logique pure).
- Helpers obligatoires : `normalizePseudo()` / `slugifyPseudo()`, `toIso()`, `parseRoles()`. Noms saisis via `visibleText` → `UNTRUSTED_NAMES.md`.
- **Permissions de plateforme** : protéger une route par `can(user, "<permission>")` / `canAny` (`@/lib/shared/permissions` : `tournaments`, `casting`, `live`, `planning`, `prod`, `showcase`, `recruitment`, `roles`, `moderation`, `dev`), jamais `user.isAdmin` pour un domaine scopé (seules exceptions : suppression d'un tournoi, annulation d'un abandon, calcul du planning `canComputePlanning`) → `PERMISSION_ROLES.md`. Routes admin sous `app/api/admin/`.
- **Rôles d'équipe** (JSON cumulatif : `OWNER`, `CAPITAINE`, `MANAGER`, `COACH`, `TANK`, `DPS`, `HEAL`) : `OWNER`/`MANAGER` gèrent (inscription, abandon) via `hasTeamManagementRole` ; nom, sigle, transfert, dissolution : `OWNER` seul → `docs/AUTHORIZATION_RULES.md`.
- **Entrées solo** (`bg_teams.solo_user_id`) : ne jamais compter `bg_teams` sans filtrer `solo_user_id IS NULL`. Équipes fantômes (`is_ghost`) → `GHOST_TEAMS.md`.
- **Noms cliquables** : un nom d'équipe/joueur passe par `TeamLink` / `PlayerLink` / `EntrantLink` (jamais un chemin écrit à la main — une entrée solo n'a pas de fiche d'équipe) ; un écran de tournoi rend un engagé par `EntrantName` → `ENTITY_LINKS.md`, `TOURNAMENT_ENTRANT_LOGOS.md`.
- **Modales** : portées dans `document.body`, `useDialogBehavior`, `useBackdropDismiss` → `MODAL_DIALOGS.md`. Gestes sans retour par `ConfirmActionDialog`, jamais `window.confirm`.
- **Textes explicatifs** : derrière `<InfoHint>` (bouton « i »), 1–2 phrases, jamais en paragraphe permanent → `INFO_HINTS.md`.
- **Champs numériques** : `<NumberInput>`, jamais `Number(e.target.value)` → `NUMBER_INPUT.md`.
- **Zones défilantes** : toujours `<ScrollArea>` avec `ariaLabel`, jamais `overflow: auto` à la main → `ACCESSIBILITY_SCROLL_AREA_FOCUS.md`.
- **Cases à cocher / radios** : style posé sur l'élément dans `globals.css` ; une règle sur un `input` nu exclut `[type="checkbox"]`/`[type="radio"]`, pas de style en ligne, état désactivé par couleurs (jamais `opacity`) → `CHECKBOX_STYLES.md`.
- **Sélection au toucher** : contrôles non sélectionnables ; groupes tapés en rafale portent `data-tap-zone` → `TAP_SELECTION.md`.
- **Typographie** : police par défaut Inter, **plancher 11 px** (12 px texte courant ; seul le texte en unités SVG d'un schéma mis à l'échelle y échappe), polices hébergées dans le dépôt, jamais `next/font/google` → `TYPOGRAPHY.md`. Tableaux `.table-row` : cellules libellées par `data-label` → `RESPONSIVE_TABLES.md`.
- **Accessibilité** : tout réglage qui change l'apparence est désactivé par défaut et vit dans le menu d'accessibilité (`data-a11y`) → `ACCESSIBILITY_MENU.md`. Nom accessible d'un lien = contient son texte visible. Pages vitrine par `<PublicPageShell>` → `ACCESSIBILITY_LANDMARKS_FOCUS.md`. Un refus qui désigne un champ y est **aussi** rattaché (`useFieldErrors`, `fieldErrors.aria`, `<FieldErrorText>`, `CodedError`) ; régler une limite de `KNOWN_ISSUES` la retire et avance `ACCESSIBILITY_STATEMENT_DATE` → `ACCESSIBILITY_FORM_ERRORS_STATEMENT.md`. Couleur de texte par jeton.
- **Images** : tout import passe par la modale de recadrage (`useImageCropper`, `appendCroppedImage`, `parseImageCropField`) → `IMAGE_CROP.md`. Une image servie vient du site : `localUploadUrl` **à la sortie**, jamais `unoptimized` → `LOCAL_UPLOAD_URLS.md`. Avatar : repli à initiale, `visibleAvatarUrl` partout où l'image est lue → `USER_AVATAR_DISPLAY.md`.
- **RGPD — à déclarer, toujours** : une PR qui change ce qui est collecté, qui le lit, sa durée de garde ou ce qu'une suppression emporte **ajoute une entrée en fin de `PRIVACY_CHANGES`** (et son anglais, `privacy-changes-en.ts`) et met `/rgpd` à jour (FR et EN) → `PRIVACY_CHANGES_CONSENT.md`. Tout nouveau traitement s'ajoute au **registre** (`lib/shared/processing-register.ts`, avancer `REGISTER_UPDATED_AT` ; chaque texte en `frEn(fr, en)` → `LEGAL_DATA_FILES.md`) dans la même PR → `PROCESSING_REGISTER.md`.
- **Discord — vie privée** : aucun pseudo ni `#id` de joueur dans un message Discord (« un joueur » ; noms d'équipe permis ; seule exception : l'annonce #live d'un tournoi individuel, pseudo public ; staff anonymisé sur Discord, nommé dans pm2 via `publishStaffAction`, sauf inscriptions de cast et arbitrage désigné : aucun nom, hors opposition à un arbitre) → `RGPD_LOGS_AND_VISITS.md`. Texte utilisateur vers Discord : `discordInline` / `discordQuote` → `UNTRUSTED_NAMES.md`.
- **Notifications** : toute notification future = un sujet de `PUSH_TOPICS` + un rédacteur dans `push-messages.ts` + `notifyUsers` / `notifyStaff` (`lib/server/notify.ts`) → `PUSH_NOTIFICATIONS.md`.
- **Conditions d'utilisation** : avancer `TERMS_VERSION` redemande l'acceptation → `TERMS_OF_USE.md`.
- **« Live » / « Direct »** : « En cours » = état d'un tournoi ; « En direct » / « le live » = vraie diffusion ; « À jour » / « Reconnexion… » / « Hors ligne » = témoin de flux. Le rouge (`pill-live`) ne sert qu'à ce qui est réellement à l'antenne → `LIVE_STREAMS.md`.
- **Sécurité post-quantique, sinon post-IA au minimum** (toute fonctionnalité) : cryptographie post-quantique quand une option existe (ML-KEM, ML-DSA, hybrides type X25519MLKEM768) ; sinon classique à marge maximale — clés et empreintes symétriques de 256 bits (AES-256-GCM, SHA-256/512, HMAC-SHA-256), `crypto.randomBytes`/`randomUUID` seulement, comparaison de secrets en temps constant (`timingSafeEqual`), jamais RSA, SHA-1, MD5 ni crypto maison. **Et** une conception qui tient face aux attaques automatisées par IA : identifiants et codes non devinables, assez longs contre la devinette de masse, quotas sur toute route exposée, pas de liste énumérable sans droit.
- Coordonnées (courriel, téléphone) jamais en clair : encodées, révélées au clic par `ProtectedContact` (`legal-contact.test.ts`) → `LEGAL_PAGE.md`.

## Design System — « Cyber minimal » → `docs/features/DESIGN_SYSTEM.md`
Noir profond, bleu glacier `#5ac8ff`, jetons `--cyber-*` / `--ink*` / `--blue-*`, primitives `components/cyber/`. **Jamais tout gris** : texte secondaire teinté bleu, pastille/étiquette par variante sémantique (`.pill-*`/`.cy-tag-*`), néons froids seulement — **ambre (`--amber`) = avertissement uniquement** (`admin-bright-ui.test.ts`), texte ≥ 4,5:1.

## Communication Style

- **Exécute sans détailler** : ne décris pas ce que tu vas faire, fais-le.
- **Court résumé à la fin** des changements effectués et des problèmes rencontrés.
- **Arrête les previews** : à la fin de chaque prompt, arrête tous les serveurs (`npm run dev`, tests…).

## Règles de travail → détail dans `docs/WORKFLOW.md`

- **Documentation** : le détail d'une fonctionnalité va dans `docs/features/<NOM>.md` (créé ou complété dans la PR), avec **une ligne dans `docs/features/INDEX.md`** sous son domaine. `CLAUDE.md` ne reçoit **que** des règles transverses, jamais un simple pointeur, et reste aussi léger que possible (plafond : 20 480 octets).
- **Tests** : toute feature a ses tests (nominal, limites, erreurs), sinon elle n'est pas terminée.
- **Deux TypeScript** : `typescript` 5.x (Next, ts-jest, ESLint) et `typescript-native` (7, pour `npm run typecheck`) — les scripts désignent leur `tsc` **par chemin**, jamais `npx tsc`.
- **Les tests sont type-vérifiés** : fabriques complètes de `tests/helpers/`, `jest.mocked(fn)`, doubles SQL `jest.fn<SqlQuery>()` ; jamais `x as never` sur une valeur simulée ni `it.each([...] as const)`.
- **Branches** : `feature/<nom-kebab>`. **PR** vers `main`, avec l'étiquette de version qui convient (`release:major` / `release:minor` / aucune = patch / `release:skip`) ; CI (lint + typecheck → build → tests) : corriger dans cet ordre, ne jamais merger rouge.
- **Versionnage** — bump, tag et release automatiques à la fusion → `docs/features/VERSIONING.md`.
- **`ERREUR.txt`** : toute erreur **préexistante** hors de la zone touchée (dans la zone touchée, tout finding de revue, majeur ou mineur, se corrige et ne s'y consigne jamais) s'y consigne s'il s'agit d'un vrai problème, pas d'une préférence (une entrée, à la fin : `- [AAAA-MM-JJ] <zone> — <symptôme> — <piste> — (rencontré sur : <branche>)`), sans élargir la tâche ; vérifier les doublons ; retirer l'entrée dans le commit qui la règle.
- **Accessibilité (`ACCESSIBILITE.md`)** : tout problème d'accessibilité non réglé s'y consigne (titre, Critère, Constat, À faire). **Choisir ou ajouter une tâche se pousse sur `main` sur-le-champ**, par un commit qui ne touche que ce fichier, **avant** tout code (procédure : `docs/WORKFLOW.md`).
- **Complexité** : demande importante → plan écrit puis exécution dans la session, sans pipeline externe.
- **Dépôt voisin `blueGenjiBot`** : sa doc Markdown (`doc/*.md`, `help.md`, `helpfr.md`) est servie à chaud sur `/bot/docs` — la corriger avec toute commande touchée ; la référence JSDoc (`docs/`) se régénère (vider puis `npm run docs`) dans la même PR que le code, commitée à part.

## Pipeline Git (workflow de livraison) → détail dans `docs/WORKFLOW.md`

**Co-Authored-By** : **tous** les commits portent `--trailer 'Co-authored-by: <modèle> <noreply@anthropic.com>'`, `<modèle>` étant **celui qui écrit réellement le commit**, jamais une valeur recopiée.

Enchaîner sans s'arrêter :
1. `git checkout -b feature/<short-name>`
2. Commits libres (message ≤ 5 mots, impératif minuscule) ; la PR contient le code, ses tests et sa doc (`docs/features/`, JSDoc)
3. `git push -u origin feature/<short-name>`
4. Revue `/code-review` en boucle **sur la branche, sans PR** (CI en local à chaque cycle : test, lint, typecheck, seed, build, E2E — les Actions ne tournent que sur une PR, ne pas les user pour rien), puis cycles **thématiques** UI/UX (si un écran change), performance, sécurité (texte légal seul : un cycle juridique ; doc de processus ou renommage : boucle standard seule) — un agent neuf par **cycle**, sécurité en dernier des thèmes (juridique après elle s'il y a lieu). **Majeur** = faille de sécurité ou RGPD exploitable, perte ou corruption de données, résultat faux dans un parcours normal, plantage, texte légal rendu faux — chacun avec un scénario concret ; le reste est mineur. Cycle 1 sur toute la PR, cycles suivants sur le **seul diff depuis le cycle précédent** ; tout finding est corrigé, mineurs compris (sauf s'il l'est déjà) ; un cycle **sans majeur** clôt la boucle (sans nouveau cycle, puis fusion) ; **4 cycles max** par type, au-delà on remonte à l'utilisateur ; ne jamais défaire une correction ni une décision antérieure. Lots de correction d'`ERREUR.txt` : ~20–30 entrées par PR → `docs/REVIEW_CYCLES.md`. **`gh pr create` seulement après le dernier cycle**, puis CI et **SonarCloud** sur la PR (`gh pr checks`) corrigés avant fusion, une correction de pure forme ne relance pas de revue ; jamais `npm run sonar` dans la pipeline. Ne rendre la main qu'avec `npm test`, `npm run lint`, `npm run typecheck` verts **et** `npm run seed` exécuté (seul contrôle réel du SQL).
