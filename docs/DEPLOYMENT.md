# Déploiement

La production sert le site avec `next start` derrière nginx, sous pm2. Le bot
vit dans son propre dépôt et son propre processus pm2 — sur **la même
machine** : un Raspberry Pi, à Caen. C'est ce qu'annoncent les mentions
légales et le registre des traitements, qui le lisent tous deux dans
`lib/shared/site-host.ts` : changer d'hébergement, c'est d'abord mettre ce
module à jour.

En production, on déploie **toujours** par le script du serveur, sans `sudo` :

```bash
~/apps/updateBlueGenji.sh              # bot + site, seulement ce qui a changé
~/apps/updateBlueGenji.sh bot          # le bot seul
~/apps/updateBlueGenji.sh site         # le site seul
~/apps/updateBlueGenji.sh --force      # reconstruit même sans nouveau commit
~/apps/updateBlueGenji.sh --dry-run    # montre ce qui arriverait, ne touche à rien
```

Il met à jour **le bot d'abord, puis le site** : le site appelle le bot, et une
nouvelle version du site peut dépendre d'une route que seul le nouveau bot
expose ; si le bot échoue, le site n'est pas touché. Un composant sans nouveau
commit n'est ni reconstruit ni redémarré (relancer le bot pour rien le
déconnecte de Discord). Avant de toucher quoi que ce soit, il contrôle les deux
dépôts (branche `main`, aucun fichier suivi modifié sur le serveur, historique
non divergé) et refuse une seconde mise à jour concurrente (verrou). Le journal
complet de chaque passage est gardé dans `~/apps/logs/updates/` (20 derniers).

Le site n'y est pas redéployé par une copie de la procédure : le script appelle
le `./update.sh` de ce dépôt, qui fait foi — et qu'on ne lance plus directement
en production :

```bash
./update.sh          # git pull --ff-only → npm ci --ignore-scripts → build → restart → contrôle HTTP
```

`update.sh` s'arrête à la première erreur et **vérifie que le site répond** avant
de se déclarer fini. Un déploiement qui ne contrôle rien annonce un succès
qu'il n'a pas constaté : c'est ainsi qu'une panne reste invisible jusqu'au
premier visiteur.

## Reprise après perte de la machine

Le guide complet — bot **et** site, dans l'ordre — vit dans le dépôt du bot :
`blueGenjiBot/doc/disaster-recovery.md`, publié pour le staff sur
`/bot/docs/reprise-apres-sinistre`. Les sauvegardes elles-mêmes sont décrites
par `docs/features/BACKUP_DATA_PROTECTION.md`. Ce qui concerne le site, en bref :

1. **Avant la panne** : `.env.production` gardé hors de la machine, avec la clé
   `age` et `rclone.conf` du bot. Les clés VAPID doivent revenir **à
   l'identique** (voir plus bas), et `BOT_INTERNAL_TOKEN` rester égal à
   `INTERNAL_API_TOKEN` du bot.
2. **Base** : MariaDB **11.8** (une version plus ancienne refuse la collation du
   dump), base et compte de `DB_DATABASE` / `DB_USER` créés à la main — le dump
   est fait sans `--databases` —, puis import de `appbluegenji.sql` tiré de **la
   même archive** que celle restaurée côté bot.
3. **Code** : clone, `.env.production` en `600`, `npm ci` **sans**
   `NODE_ENV=production` (`tsx`, qui sert au rejeu, est une dépendance de
   développement), `npm run build`.
4. **Images et quarantaine** : `rclone copy` du remote chiffré **vers**
   `public/uploads` et `data/quarantine` — jamais `rclone sync`, qui dans le
   mauvais sens effacerait la seule copie.
5. **Suppressions de compte**, avant toute ouverture : journal recopié dans
   `data/`, puis `replay:deletions` avec le chemin du journal **en argument**
   (`docs/features/BACKUP_DATA_PROTECTION.md`).
6. **Démarrage** : la première fois, l'entrée pm2 se crée à la main (commande de
   « Se remettre d'une entrée perdue », plus bas) suivie de `pm2 save` —
   `./update.sh` (appelé par `~/apps/updateBlueGenji.sh`) ne fait que
   `pm2 restart bluegenji`, il échoue sans entrée. Les déploiements suivants
   passent par `~/apps/updateBlueGenji.sh`.
7. **nginx** : la configuration n'est pas versionnée ; la reconstruire d'après
   les sections de ce document (plafonds de débit, `proxy_buffering off` sur
   `/api/`, `client_max_body_size 6m`, journaux d'accès à 14 jours), plus le
   TLS et `Strict-Transport-Security`. Si la machine change d'hébergement,
   mettre d'abord à jour `lib/shared/site-host.ts`.
8. **Crons de sauvegarde en dernier** : la synchronisation horaire est un
   miroir, et elle supprime la copie distante du journal des suppressions
   quand il manque sur la machine.

## `npm ci` : scripts d'installation et paquets dépréciés

Le serveur tourne sous le **npm 11** livré avec Node 24 (il a eu npm 12
jusqu'au 2026-11-29). npm 11 lit `allowScripts` (`npm install-scripts` existe)
mais, par défaut, **exécute** un script non couvert et le signale seulement ;
npm 12 le bloquait. Le `.npmrc` du dépôt (et celui du bot) pose donc
**`strict-allow-scripts=true`** : un paquet à script absent d'`allowScripts`
fait échouer `npm ci` / `npm install` (`ESTRICTALLOWSCRIPTS`), sur un poste
comme sur le serveur, au lieu de tourner. Le champ `allowScripts` de
`package.json` **refuse explicitement** (`false`) les scripts ci-dessous, ce
qui suffit à les tenir hors d'exécution sans rien casser.

| Paquet | Script | Pourquoi on s'en passe |
|---|---|---|
| `esbuild` (via `tsx`) | vérifie le binaire, remplace le lanceur JS | le binaire arrive par la dépendance optionnelle `@esbuild/<plateforme>` — vérifié en prod : `tsx` et `esbuild` fonctionnent sans lui |
| `unrs-resolver` (ESLint, Jest) | repli si la liaison native manque | idem, `@unrs/resolver-binding-<plateforme>` |
| `@parcel/watcher` (Jest, `next-intl`) | compilation depuis les sources si aucun binaire | idem, et ne sert qu'au mode `--watch` et à l'extracteur de messages de `next-intl`, inutilisé |
| `@swc/core` (via `next-intl`) | vérifie le binaire, repli WebAssembly | ne sert qu'à l'extracteur et au greffon de `next-intl`, que le site n'importe pas (`next.config.ts`, `docs/features/I18N.md`) |

`./update.sh` et le CI vont plus loin : `npm ci --ignore-scripts` n'exécute
**aucun** script d'installation, approuvé ou non. `sharp` (0.35) n'en a pas —
son binaire vient de `@img/sharp-<plateforme>` —, si bien que rien ne change
aujourd'hui.

Un nouveau paquet à script fera échouer l'installation (`ESTRICTALLOWSCRIPTS`) : le
relire (`npm install-scripts ls`), puis le refuser (`npm install-scripts deny
<pkg>`) ou, s'il en a réellement besoin, l'approuver (`npm install-scripts
approve <pkg>`, épinglé à la version relue) **et** ajouter `npm rebuild <pkg>`
juste après `npm ci --ignore-scripts` dans `update.sh` et le CI.

Les avertissements `deprecated` de `glob@7`/`inflight` venaient de Jest 29 ;
Jest 30 et l'override `test-exclude@^8` (le dernier à tirer `glob@10`, lui
aussi déprécié) les ont fait disparaître.

## Version de Node.js sur le serveur

Les deux dépôts exigent **Node 24** (`engines`, CI — `docs/features/NODE_RUNTIME.md`).
Node vient du dépôt APT **NodeSource** (`/etc/apt/sources.list.d/nodesource.sources`,
épinglé en priorité 600 par `/etc/apt/preferences.d/nodejs`) : un seul Node,
`/usr/bin/node`, pour pm2, le site et le bot. pm2 7 est installé globalement
dans `/usr/lib/node_modules`.

**Passage de Node 22 à Node 24 (fait le 2026-11-29)** — `sudo` requis. Le
paquet ne touche pas aux processus en marche, mais le déploiement qui suit
**redémarre deux fois** le site et le bot (le script, puis `pm2 update`) : deux
courtes coupures, flux SSE réinitialisés — à placer dans la fenêtre de nuit
(01 h–05 h, heure de Paris) :

```bash
sudo sed -i 's/node_22\.x/node_24\.x/' /etc/apt/sources.list.d/nodesource.sources
sudo apt-get update && sudo apt-get install --only-upgrade nodejs
node -v && npm -v                           # v24.x, npm 11 (celui de Node 24)
```

Le paquet remplace `/usr/bin/node` et le npm livré avec lui (l'ancien npm
global disparaît) ; pm2, dans `/usr/lib/node_modules`, reste en place.
**Les processus déjà lancés gardent l'ancien Node en mémoire.** Une
application lancée par l'interprète `node` (résolu par le `PATH` du démon) passe
à Node 24 dès son prochain `pm2 restart` ; le démon pm2 lui-même, et ce qu'il
n'a pas relancé (`pm2-logrotate`), n'y passent qu'au `pm2 update`. D'où
l'ordre, au déploiement suivant :

1. `~/apps/updateBlueGenji.sh --force` — `npm ci` et build des deux dépôts sous
   Node 24 (bot d'abord) ; son `pm2 restart` relance déjà les deux applications
   sous Node 24. Les liaisons natives (`sqlite3` du bot, `sharp` du
   site) sont en N-API, stables d'une version de Node à l'autre ; elles ont été
   vérifiées chargées sous Node 24 sur place.
2. `pm2 update` — sauvegarde la liste, relance le démon sous `/usr/bin/node`
   (désormais Node 24) et ressuscite les applications, `pm2-logrotate` compris. Les fichiers de journal sont rouverts
   **à la suite** : rien n'est effacé, jamais `rm` ni `pm2 flush` pour l'occasion.
   **Ne pas l'enfermer dans un `timeout`** et vérifier aussitôt `pm2 ls` : le
   2026-11-29, un `pm2 update` lancé sous `timeout 120` a laissé un démon neuf
   avec le seul `pm2-logrotate` — site et bot arrêtés environ 2 min. Si une
   application manque : `pm2 resurrect` (relit `~/.pm2/dump.pm2`, écrit par
   `pm2 update` juste avant), contrôle, puis `pm2 save`.
3. Contrôle, processus par processus : `"/proc/$(pm2 pid bluegenji)/exe" -v`
   (même chose pour `bluegenjibot` et `pm2-logrotate`) exécute le binaire
   **réellement chargé** et doit répondre `v24.x` — un `ls -l` du même lien
   finissant par `(deleted)` trahit un processus resté sur l'ancien Node.
   `pm2 describe … | grep -i 'node.js version'` ne vaut pas preuve : il donne la
   version du démon au lancement de l'application, pas celle de son processus.
   Puis le site répond 200 et les journaux d'erreur des deux processus sont
   relus.

L'unité systemd de `pm2 startup` lance `/usr/lib/node_modules/pm2` par
`/usr/bin/node` : un redémarrage de la machine reste sous Node 24, sans la
régénérer. `~/apps/updateBlueGenji.sh` (non versionné) et `./update.sh`
appellent `npm` et `pm2` par le `PATH` : aucun chemin de Node n'y est écrit.

**Retour arrière** — `sudo` requis. On revient à la **dernière 22.x** du dépôt
NodeSource signé (ses correctifs de sécurité compris), installée par apt, qui
vérifie la signature du dépôt — aucun fichier venu d'un dossier de
l'utilisateur ne passe par `root` :

```bash
sudo sed -i 's/node_24\.x/node_22\.x/' /etc/apt/sources.list.d/nodesource.sources
sudo apt-get update
apt-cache madison nodejs | grep ' 22\.'      # la plus récente en tête
sudo apt-get install --allow-downgrades nodejs=<version 22.x relevée>
node -v                                     # v22.x
sudo npm install -g npm@11.19.1             # garde allowScripts et strict-allow-scripts
~/apps/updateBlueGenji.sh --force           # réinstallation sous Node 22
pm2 update                                  # démon et applications sous Node 22
```

Le paquet de Node 22 ramène **son** npm, le 10.x, qui ignore `allowScripts`
et `strict-allow-scripts` : il exécuterait tous les scripts d'installation du
bot au `npm ci`. D'où le npm 11 réinstallé **avant** le script de
déploiement — jamais `updateBlueGenji.sh` sous npm 10.

Les paquets `.deb` gardés au passage dans `~/apps/rollback-node22/` ne servent
que si le dépôt ne sert plus aucune 22.x. Ce dossier appartient à l'utilisateur
qui fait tourner le site et le bot : ne jamais l'installer tel quel en `root`.
Le déplacer d'abord hors de sa portée (`sudo mv ~/apps/rollback-node22
/root/ && sudo chown -R root:root /root/rollback-node22 && sudo chmod 700
/root/rollback-node22`), puis comparer `sha256sum` de chaque `.deb` à la somme
`SHA256` publiée par l'index signé (`apt-cache show nodejs=<version>`, tant que
le dépôt la liste) ; une somme qui diffère, ou qu'on ne peut plus vérifier,
écarte le paquet.

Le code n'a pas à revenir en arrière : `engines` ne fait qu'avertir
(`engine-strict` n'est posé nulle part), et aucune API propre à Node 24 n'est
exigée (le bot teste `Error.isError` avant de s'en servir).

## Les journaux : `pm2 flush`, jamais `rm`

**C'est le piège qui a mis le site à terre le 16/09/2026**, et il ne ressemble
pas à un piège.

pm2, en mode `fork`, **ouvre les fichiers de journal avant de lancer le
processus**. Effacer ces fichiers ne libère pas la place tant que pm2 les tient
— et surtout, au redémarrage suivant, l'ouverture échoue :

```
PM2 error: [Error: ENOENT: no such file or directory,
            open '/home/elessiah/apps/logs/bluegenji-out-0.log']
```

Le lancement avorte. L'entrée reste dans `pm2 list`, en `stopped`, mais son
identifiant n'existe plus pour le démon — d'où le symptôme déroutant :

```
$ pm2 restart bluegenji
[PM2] Applying action restartProcessId on app [bluegenji](ids: [ 1 ])
[PM2][ERROR] Process 1 not found      ← alors que `pm2 list` l'affiche
```

`pm2 start 1`, `pm2 restart 1`, `pm2 restart bluegenji` échouent tous pareil :
ils visent un identifiant que le démon a perdu.

**Purger correctement :**

```bash
pm2 flush                # vide les journaux en place, descripteurs intacts
pm2 flush bluegenji      # un seul processus
```

`pm2-logrotate` est installé et fait déjà tourner les fichiers ; une purge
manuelle ne devrait presque jamais être nécessaire.

**Se remettre d'une entrée perdue** — supprimer puis recréer à l'identique,
`pm2 describe <nom>` donnant les valeurs exactes :

```bash
pm2 delete bluegenji
pm2 start /chemin/vers/node_modules/next/dist/bin/next \
  --name bluegenji --cwd /chemin/vers/AppBlueGenji --interpreter node \
  --output /chemin/vers/logs/bluegenji-out-0.log \
  --error  /chemin/vers/logs/bluegenji-err-0.log \
  -- start -H 127.0.0.1 -p 3000
pm2 save                 # sans ça, un reboot restaure l'ancienne entrée cassée
```

Le `pm2 save` n'est pas optionnel : il fige l'entrée réparée dans
`~/.pm2/dump.pm2`, que `pm2 resurrect` relit au démarrage de la machine.

**Hôte d'écoute `127.0.0.1` et mandataire TLS** — Next rédige l'origine interne
d'une requête avec cet hôte et le protocole de `X-Forwarded-Proto` (`https`
derrière nginx), mais remet au middleware une adresse où `127.0.0.1` est devenu
`localhost`. Toute réécriture **de middleware** (`NextResponse.rewrite`) y est
donc jugée externe et relayée en HTTPS vers le serveur HTTP : 500 et `EPROTO`
dans le journal d'erreurs (incident du 2026-10-06, toutes les pages `/en`). Les
réécritures du site passent par `next.config.ts` (`docs/features/I18N.md`) ; un
`Failed to proxy https://localhost:3000/…` dans le journal signale qu'une
réécriture de middleware est revenue.

## Notifications push : les clés VAPID

Le push est éteint tant que `VAPID_PUBLIC_KEY` et `VAPID_PRIVATE_KEY` manquent
(`docs/features/PUSH_NOTIFICATIONS.md`). Pour l'allumer :

```bash
npm run push:keys
```

puis recopier les deux lignes (et un `VAPID_SUBJECT` en `mailto:`) dans
`.env.production`, et redémarrer. **Une seule fois** : la clé publique est
gravée dans chaque abonnement d'appareil, et changer la paire rend tous les
abonnements existants muets — chaque joueur devrait réactiver les
notifications sur chacun de ses appareils. La clé privée se sauvegarde avec le
reste de la configuration, hors du dépôt.

## Secrets de connexion : à contrôler avant de déployer

Le démarrage **journalise** les secrets absents, courts (moins de 64 caractères) ou réemployés
(`reportSecretsAtBoot`, `docs/ENVIRONMENT.md`), il n'arrête rien : une valeur
fautive coupe seulement la fonction qui la lit. Avant un déploiement qui introduit
ou durcit une de ces exigences (lot « connexion et secrets ») :

```bash
awk -F= '/^(BOT_INTERNAL_TOKEN|SITE_INTERNAL_TOKEN|VISIT_HASH_SALT|LOGIN_CODE_PEPPER|INTERNAL_API_TOKEN)=/{print $1, length($2)}' .env
```

dans le `.env` du site **et** celui du bot : chaque longueur doit être d'au moins 64,
les valeurs distinctes entre elles, et `LOGIN_CODE_PEPPER` ajouté (`openssl rand -hex 32`).
Un `SITE_INTERNAL_TOKEN` de 32 à 63 caractères ferme `/message-tournoi` et les routes
GETI (503) ; un poivre absent ferme la connexion par code (503) ; un `VISIT_HASH_SALT`
absent arrête le comptage des visites. Ordre : corriger les deux `.env`, **bot d'abord**,
puis le site, puis relire les journaux pm2 du site au premier démarrage.

## Ce que `start.sh` ne fait pas

`start.sh` démarre le serveur, et rien d'autre. Il a longtemps enchaîné
`git pull`, `npm run build`, `npm run test`, `npm run seed` puis `next start` —
c'est-à-dire qu'un simple redémarrage changeait la version servie, pouvait
échouer sur un test instable, et **aurait écrit le jeu de test dans la base de
production**. pm2 ne passe pas par ce fichier (il lance le binaire de Next
directement), si bien que le piège ne se serait déclenché que sur un `npm start`
tapé à la main — ce qui le rendait d'autant plus dangereux.

`tests/scripts/deploy-scripts.test.ts` garde ces deux fichiers à la source :
rien n'y est exécuté, c'est leur **forme** qui est tenue.

## Plafond de débit des pages (nginx)

**Rien, dans l'application, ne plafonne le rechargement d'une page.** Les
plafonds de `lib/server/api-guard.ts` ne couvrent que les routes `/api/*`, et
depuis que la politique de sécurité du contenu pose un nonce par requête
(`app/layout.tsx`, `await headers()`), aucune page n'est plus prérendue : chaque
F5 refait un rendu serveur complet, et le serveur le termine même quand le
navigateur l'a abandonné pour le suivant. Les lectures coûteuses sont en cache
(vitrine, liste des tournois, instantanés, statistiques — `lib/server/stats-cache.ts`),
si bien qu'un humain qui martèle F5 ne coûte presque que du processeur ; un
script, lui, peut saturer le Raspberry Pi à coups de rendus.

Le plafond des documents se pose donc **au proxy**, seul endroit qui voie toutes
les requêtes avant qu'elles coûtent quoi que ce soit, et qui compte pour tous les
processus. La configuration nginx n'est pas versionnée ici (elle est partagée
avec un autre site) : le bloc ci-dessous est à reporter à la main.

```nginx
# Contexte http {} — noms préfixés : la configuration est partagée.
#
# Deux zones, parce que deux sortes de requêtes arrivent sur `location /`. En
# production, Next **précharge** chaque lien qui entre à l'écran
# (`next-router-prefetch: 1`) : une page de trente cartes en envoie trente d'un
# coup, que le visiteur n'a pas demandées. Comptées avec les pages, elles
# videraient la rafale d'une salle de joueurs en quelques secondes. Elles ont
# donc leur seau, plus large — et non une exemption : l'en-tête est forgeable,
# un script le poserait pour échapper à tout plafond.
#
# Une clé vide n'est comptée dans aucune zone : chaque requête ne tombe que
# dans l'une des deux.
map $http_next_router_prefetch $bluegenji_page_key {
    ""      $binary_remote_addr;
    default "";
}
map $http_next_router_prefetch $bluegenji_prefetch_key {
    ""      "";
    default $binary_remote_addr;
}
limit_req_zone $bluegenji_page_key     zone=bluegenji_pages:10m    rate=5r/s;
limit_req_zone $bluegenji_prefetch_key zone=bluegenji_prefetch:10m rate=30r/s;
limit_req_status 429;

server {
    # … server_name, certificats, etc.

    # En-têtes du proxy : **ici, au niveau du server, et nulle part dans une
    # location**. nginx hérite de `proxy_set_header` en tout ou rien — une
    # location qui en déclare un seul perd tous ceux du server, si bien qu'y
    # ajouter X-Forwarded-For retirerait Host et le schéma à cette location-là.
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;

    # Fichiers de build et images optimisées : une page en demande des
    # dizaines, les compter ferait refuser la page suivante à une salle entière.
    # L'optimiseur garde son résultat sur disque : il ne recalcule pas.
    location /_next/ {
        proxy_pass http://127.0.0.1:3000;
    }

    # Fichiers de `public/` (pastilles, icônes) et images téléversées : même
    # raison. Une location regex l'emporte sur un préfixe : `/api/uploads/…`
    # passe ici, pas par `/api/`.
    location ~* \.(?:png|jpe?g|gif|webp|avif|svg|ico|txt|xml|woff2?)$ {
        proxy_pass http://127.0.0.1:3000;
    }

    # API : l'application plafonne elle-même, route par route et par compte.
    # Le flux SSE ne doit ni être plafonné ni mis en tampon.
    location /api/ {
        proxy_pass http://127.0.0.1:3000;
        proxy_buffering off;
    }

    # Pages (documents HTML et navigations du routeur) : 5 par seconde et par
    # IP, rafale de 50 servie sans attente. Préchargements : 30 par seconde,
    # rafale de 300.
    location / {
        limit_req zone=bluegenji_pages burst=50 nodelay;
        limit_req zone=bluegenji_prefetch burst=300 nodelay;
        proxy_pass http://127.0.0.1:3000;
    }
}
```

Trois points à ne pas perdre en l'adaptant :

- **Le plafond est par IP, et une IP n'est pas une personne.** Un tournoi en
  réseau local sort tout entier par la même adresse : 5 pages par seconde et une
  rafale de 50 laissent naviguer une salle de joueurs, et ne bornent qu'un
  script. Ne pas descendre en dessous sans l'avoir mesuré.
- **`X-Forwarded-For` doit rester posé**, et au niveau du `server` : c'est de lui que
  l'application tire l'IP de ses propres plafonds (`TRUSTED_PROXY_HOPS`, défaut
  1 = ce nginx). Sans lui, une identité absente n'est volontairement **pas**
  plafonnée (`enforceRateLimit`), et tous les plafonds par IP tombent. Si la
  configuration en place pose déjà ses en-têtes dans chaque location, y
  reporter les trois lignes plutôt que de n'en ajouter qu'une.
- **Essayer d'abord à blanc** : `limit_req_dry_run on;` (nginx ≥ 1.17.1) dans
  `location /` journalise les refus sans les appliquer (les deux zones). Une soirée de tournoi
  sans ligne `limiting requests, dry run` dans `error.log`, puis on retire la
  directive.

Vérification, depuis une autre machine, une fois la configuration rechargée
(`sudo nginx -t && sudo systemctl reload nginx`) :

```bash
for i in $(seq 1 80); do curl -s -o /dev/null -w "%{http_code}\n" https://<domaine>/; done | sort | uniq -c
```

Une cinquantaine de `200`, puis des `429`.

## Taille des corps de requête (nginx)

L'application borne elle-même ce qu'elle lit (`lib/server/request-body.ts`) :
256 Kio pour un corps JSON, 32 Kio sur les routes anonymes (connexion, visites,
rapports CSP, signalements), 5 Mio + 256 Kio pour un téléversement d'image — la
lecture s'arrête en flux au-delà, et un `Content-Length` excessif est refusé
sans rien lire. nginx doit donc laisser passer **au moins** la borne des images :

```nginx
client_max_body_size 6m;
```

Plus bas, un logo ou un avatar de 5 Mo serait refusé par nginx (413) avant
d'atteindre l'application, qui l'annonce pourtant accepté. Plus haut ne coûte
rien de plus au Raspberry Pi : c'est l'application qui ne lit pas au-delà.

## Journaux d'accès nginx : 14 jours

Le registre des traitements déclare les journaux d'accès du
serveur web (fiche **T17**, `WEB_ACCESS_LOG_RETENTION_DAYS` et `WEB_ACCESS_LOG_FIELDS` dans
`lib/shared/legal-durations.ts`) : adresse IP, date et heure, page demandée, code de
réponse, taille de la réponse, page d'origine et navigateur — le format `combined` par défaut —,
gardés **14 jours au plus**, pour la sécurité du service. La configuration
nginx n'est pas versionnée ici (elle est partagée avec un autre site) : la
durée se tient sur le serveur — **en place depuis le 2026-10-01**.

**Ce qui est en place** :

1. `/etc/logrotate.d/nginx` tourne en `daily` avec `rotate 13`, le reste étant
   le défaut du paquet Debian (`compress`, `delaycompress`, `notifempty`,
   `prerotate`/`postrotate` compris). Le défaut `rotate 14` gardait le journal
   courant **plus** quatorze archives, donc jusqu'à quinze jours de requêtes ;
   treize archives et le courant font les quatorze jours annoncés. La version
   d'avant est sauvegardée sous `/var/backups/` — jamais dans
   `/etc/logrotate.d`, que logrotate lit en entier : une copie y serait jouée
   comme une seconde règle. Les archives `.14.gz` qui dépassaient la durée ont
   été supprimées au passage.

   `rotate` ne doit **pas** dépasser 13 (et la fréquence rester `daily`) : une
   valeur plus haute dépasserait la durée annoncée, `weekly` garderait des mois
   de journaux. Une mise à jour du paquet nginx peut proposer de réécrire ce
   fichier : garder la version locale.
2. BlueGenji écrit dans les journaux par défaut (`access.log`, `error.log`), et
   **la règle `/var/log/nginx/*.log` est commune aux deux sites** : l'autre site
   garde donc lui aussi quatorze jours (un de moins qu'avant). Pour donner un
   jour une durée distincte à l'un d'eux, lui donner ses propres fichiers
   (`access_log` / `error_log` dans son bloc `server`) et une règle logrotate
   qui ne vise qu'eux, retirés du motif général.
3. Ne rien ajouter au format : pas de `$remote_port`, pas de corps de requête,
   pas de cookie. Le site ne garde pas le port source (décision de
   l'association, journal `bg_connection_logs` compris), et le journal n'a pas
   à en savoir plus que le format par défaut.

**Contrôle** : `sudo logrotate -d /etc/logrotate.d/nginx` (essai à blanc, ne
fait tourner aucun journal) doit annoncer `(13 rotations)`, et
`ls /var/log/nginx/` ne montrer que quatorze fichiers au plus par journal (le
courant et treize archives).

Si la durée change, `WEB_ACCESS_LOG_RETENTION_DAYS` change avec elle, et le
registre avance (`REGISTER_UPDATED_AT`).

## Base de données

**Retour arrière sous EF-14 : impossible sans geste sur la base.** Depuis EF-14,
`bg_discord_login_challenges.purpose` est `NOT NULL` sans valeur par défaut : une
version antérieure, qui n'écrit pas l'usage, voit chaque demande de code Discord
refusée par la base (connexion par code et certification du tag en 500). Avant de
revenir en deçà, rendre la colonne facultative :
`ALTER TABLE bg_discord_login_challenges MODIFY purpose ENUM('LOGIN', 'HANDLE') NULL`.

**Retour arrière sous DB-SCHEMA-LOT : geste sur la base.** `bg_match_reminders`
n'a plus de colonne `id` (clé primaire `(match_id, offset_key)`) ; une version
antérieure la lit (marque `STAFF`, marque `TOLD`). Avant de revenir en deçà :
`ALTER TABLE bg_match_reminders DROP PRIMARY KEY, ADD COLUMN id BIGINT AUTO_INCREMENT PRIMARY KEY FIRST, ADD UNIQUE KEY uniq_bg_match_reminders (match_id, offset_key)`.

**Retrait du format `SURVIVAL` : contrôle avant, geste sur la base au retour.**
Avant de déployer, vérifier qu'aucun tournoi ni aucune phase n'est à ce format
(les supprimer sinon : le moteur ne sait plus les jouer ni les afficher) :
`SELECT id, 'tournoi' FROM bg_tournaments WHERE format = 'SURVIVAL' UNION ALL SELECT id, 'phase' FROM bg_tournament_phases WHERE format = 'SURVIVAL'`.
Une version antérieure lit les colonnes `survival_*` dans la liste et la fiche de
**tous** les tournois. Avant de revenir en deçà, les rendre aux deux tables (la
table `bg_survival_standings`, elle, est recréée au démarrage de cette version).
`GROUPS` reste dans l'`ENUM` des phases : l'en retirer viderait le format des
phases de poules déjà jouées :

```sql
ALTER TABLE bg_tournaments
  MODIFY COLUMN format ENUM('SINGLE', 'DOUBLE', 'SWISS', 'SURVIVAL', 'MULTI', 'BG_SURVIE') NOT NULL,
  ADD COLUMN survival_rounds_before_first_cut INT NULL,
  ADD COLUMN survival_rounds_per_cut INT NULL,
  ADD COLUMN survival_current_round INT NOT NULL DEFAULT 0,
  ADD COLUMN survival_barrage_rounds INT NOT NULL DEFAULT 0;
ALTER TABLE bg_tournament_phases
  MODIFY COLUMN format ENUM('SINGLE', 'DOUBLE', 'SWISS', 'SURVIVAL', 'GROUPS') NOT NULL,
  ADD COLUMN survival_rounds_before_first_cut INT NULL,
  ADD COLUMN survival_rounds_per_cut INT NULL,
  ADD COLUMN survival_current_round INT NOT NULL DEFAULT 0,
  ADD COLUMN survival_barrage_rounds INT NOT NULL DEFAULT 0;
```

**Messages du serveur en anglais.** Chaque connexion du pool règle
`lc_messages = 'en_US'` (`lib/server/database.ts`) : `fail()` reconnaît
l'interblocage et le délai de verrou sur le texte anglais du moteur, et rend
alors 409 `CONCURRENT_UPDATE_RETRY` plutôt que 500, quelle que soit la langue
réglée sur le serveur.

Le seed ne se pose jamais sur la production : `npm run seed` refuse de tourner
quand `NODE_ENV=production`, avant toute connexion. Le refus porte sur
`NODE_ENV` et non sur `DB_HOST` — la base écoute sur `127.0.0.1` des deux côtés.

Pour rapatrier les photos de profil restées chez leur hébergeur d'origine :

```bash
NODE_ENV=production npm run backfill:avatars     # conçu pour tourner en production, idempotent
```

Une fois après le déploiement qui l'introduit, renommer les avatars déjà masqués
(détail : `docs/AUTHORIZATION_RULES.md`) :

```bash
NODE_ENV=production npm run rotate:hidden-avatars
```

De même, une fois après le déploiement qui l'introduit, renommer les avatars
mis de côté par une demande de suppression encore en attente (détail :
`docs/features/ACCOUNT_DELETION.md` § Solde ACCOUNT-DELETION-3) :

```bash
NODE_ENV=production npm run rotate:held-avatars
```

`NODE_ENV=production` n'est pas décoratif : les scripts `tsx` choisissent leurs
fichiers d'environnement d'après lui (`lib/server/script-env.ts`), et le shell du
serveur ne l'exporte pas — seul pm2 le pose. Sans lui, `.env.production` n'est
pas lu et le script meurt sur `Missing required environment variable DB_HOST` ;
il affiche désormais juste avant la commande à relancer. Même règle pour
`npm run replay:deletions`.
