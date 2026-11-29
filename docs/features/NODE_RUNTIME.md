# Version de Node.js

Le site **et** le bot tournent sous **Node.js 24 LTS** (maintenu jusqu'en avril 2028). Node 20 est en fin de vie depuis le 30 avril 2026 ; la production tournait sous Node 22, le CI sous Node 20 — trois versions pour un même code.

## Où la version est fixée

| Endroit | Valeur | Rôle |
|---|---|---|
| `package.json` → `engines.node` | `>=24` | annonce la version minimale ; `npm ci` avertit (sans échouer, `engine-strict` n'est posé nulle part) sous un Node plus ancien |
| `package.json` → `@types/node` | `^24` | les types décrivent l'API de Node 24, ni plus ancienne ni plus récente |
| `.github/actions/setup/action.yml` | `node-version: '24'`, clé de cache `node24-…` | les jobs du CI qui installent les dépendances (`CI.md`) ; la clé change avec la version majeure, et l'empreinte des dépendances (`scripts/ci-deps-hash.cjs`) en tient compte pour les clés ESLint, Next et Jest : aucun cache d'une autre version n'est jamais repris |
| `.github/workflows/version-bump.yml` | `node-version: '24'` | le bump à la fusion (`VERSIONING.md`) |
| `.github/workflows/ci.yml`, job `changes` | `node-version: '24'` | le tri des fichiers modifiés, qui n'installe rien et ne passe donc pas par l'action commune |
| `README.md` | « Node.js 24+ » | prérequis du poste de développement |

Le bot suit la même règle dans son dépôt (`engines`, `ci.yml`, `version-bump.yml`).

`tests/scripts/node-runtime.test.ts` garde ces endroits d'accord : `engines` et `@types/node` sur la même version majeure que le CI, aucun `node-version` resté en arrière (tout workflow `.yml`/`.yaml`, toute action de `.github/actions/`), le prérequis du `README.md`. `engines` (`>=24`) n'est qu'un minimum : la seule version éprouvée est la 24 LTS. Les actions GitHub elles-mêmes sont épinglées par SHA sur une version qui tourne sous Node 24 (`runs.using: node24`) : le test tient la liste de ces SHA, et refuse `node-version-file`, qui échapperait au contrôle de `node-version`. Monter de version, c'est changer **tous** ces endroits ensemble, puis le serveur.

## Le serveur

Node 24 vient du dépôt APT NodeSource (`/usr/bin/node`), pour pm2, le site et le bot ; les applications ne passent à la nouvelle version qu'au `pm2 update` qui suit le `npm ci`. Procédure, `sudo` compris, et retour arrière vers Node 22 : `docs/DEPLOYMENT.md` § « Version de Node.js sur le serveur ». npm 11 (celui de Node 24) exécute par défaut un script d'installation non couvert par `allowScripts`, là où npm 12 le bloquait : le `.npmrc` des deux dépôts pose `strict-allow-scripts=true`, qui fait échouer l'installation à la place (§ « `npm ci` : scripts d'installation »).
