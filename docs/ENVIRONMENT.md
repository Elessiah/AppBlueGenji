# Variables d'environnement

Bloc complet, commenté, déplacé depuis `CLAUDE.md`.

```env
DB_HOST=
DB_USER=
DB_PASSWORD=
DB_DATABASE=
APP_URL=http://localhost:3000
GOOGLE_CLIENT_ID=
GOOGLE_CLIENT_SECRET=
GOOGLE_REDIRECT_URI=http://localhost:3000/api/auth/google/callback
DISCORD_AUTH_CLIENT_ID=  # app Discord de connexion — défaut: DISCORD_BOT_CLIENT_ID (même app en pratique)
DISCORD_CLIENT_SECRET=  # connexion OAuth Discord
DISCORD_REDIRECT_URI=  # optional — défaut: <APP_URL>/api/auth/discord/callback
BLIZZARD_CLIENT_ID=  # connexion OAuth Blizzard (develop.battle.net)
BLIZZARD_CLIENT_SECRET=
BLIZZARD_REDIRECT_URI=  # optional — défaut: <APP_URL>/api/auth/blizzard/callback
BLIZZARD_REGION=  # optional — « cn » seulement, sinon origine mondiale
BOT_INTERNAL_URL=http://127.0.0.1:4400  # optional
BOT_INTERNAL_TOKEN=  # must match bot's INTERNAL_API_TOKEN ; 64 caractères au moins (`openssl rand -hex 32`), jamais réemployé comme clé de hachage
SITE_INTERNAL_TOKEN=  # jeton du bot vers le site (`/message-tournoi` et annonces GETI, `/api/internal/geti/*`), même valeur que SITE_INTERNAL_TOKEN du bot ; absent, de moins de 64 caractères ou égal à BOT_INTERNAL_TOKEN = route refusée (503) ; à générer par `openssl rand -hex 32` ; un appel passé par nginx est refusé (403) — `docs/features/TOURNAMENT_STAFF_MESSAGE.md`
DEV_AUTH_USER_ID=  # optional — bypass auth in dev (see `docs/features/DEV_AUTH_BYPASS.md`)
BOT_DOCS_PATH=  # optional — chemin du projet blueGenjiBot (défaut: ../blueGenjiBot)
VISIT_HASH_SALT=  # requis en production, 64 caractères au moins (`openssl rand -hex 32`) — sel des empreintes de visiteur (plus aucun repli sur BOT_INTERNAL_TOKEN : absent en production, les visites ne sont pas comptées) ; le secret des empreintes d'arbitre en est une sous-clé HKDF-SHA-256 (`refereeKeySecret`, étiquette `bg-referee-key:v2` ; absent, secret aléatoire à chaque démarrage, signalé en production)
LOGIN_CODE_PEPPER=  # requis en production, 64 caractères au moins (`openssl rand -hex 32`) — secret maître dont dérivent (HKDF-SHA-256, une étiquette par usage) la clé HMAC-SHA-256 des empreintes de codes Discord (`code_hash`, `lib/server/secrets.ts`) et celle du sceau des tickets de réactivation ; absente ou courte en production, la demande de code répond `503 DISCORD_LOGIN_UNAVAILABLE` pour tout tag (`LOGIN_CODE_PEPPER_NOT_CONFIGURED` côté serveur) ; hors production, constante de repli. Absente en production, un compte en attente de suppression ne peut pas non plus se reconnecter (`/connexion?error=reactivation_unavailable` — « réactivation momentanément indisponible », sans renvoyer vers une autre porte qui échouerait pareil —, cause nommée dans le journal). La changer invalide seulement les codes en vol (10 min) et les tickets de réactivation en vol (15 min)
TRUSTED_PROXY_HOPS=1  # optional — proxys de confiance devant l'app (X-Forwarded-For)
TRUSTED_PROXY_REAL_IP=false  # optional — n'accepter `X-Real-IP` que si le proxy le pose seul
VAPID_PUBLIC_KEY=  # optional — notifications push (`npm run push:keys`) ; absent = push éteint
VAPID_PRIVATE_KEY=  # à ne jamais changer une fois en production (clé gravée dans chaque abonnement)
VAPID_SUBJECT=  # optional — `mailto:` ou `https:` ; défaut : APP_URL si elle est en https
LIVE_ANNOUNCEMENTS_ENABLED=  # production seulement — `1` : annonces @everyone des matchs diffusés dans #live (docs/features/LIVE_STREAMS.md) ; jamais sur un poste
```

**Secrets au démarrage** (`instrumentation.ts` → `reportSecretsAtBoot`, `lib/server/secrets.ts`) : `LOGIN_CODE_PEPPER`, `VISIT_HASH_SALT`, `BOT_INTERNAL_TOKEN` et `SITE_INTERNAL_TOKEN` absents (production), de moins de 64 caractères ou identiques entre eux sont signalés — `console.error` en production, `console.warn` ailleurs. Un secret, un usage : une clé de hachage n'est jamais un jeton d'authentification. Contrôle des longueurs sans afficher les valeurs : `awk -F= '/^(BOT_INTERNAL_TOKEN|SITE_INTERNAL_TOKEN|VISIT_HASH_SALT|LOGIN_CODE_PEPPER)=/{print $1, length($2)}' .env`. **L'audit ne bloque rien, il journalise** : ce contrôle se fait sur le serveur **avant** tout déploiement qui introduit ou durcit une de ces exigences — une valeur absente ou courte coupe sinon la fonction qui la lit (connexion par code, visites, routes du bot vers le site).
