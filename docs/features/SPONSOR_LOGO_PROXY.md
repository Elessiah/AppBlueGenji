# 🖼️ Logos de partenaires servis depuis notre origine

## Le constat

Google a passé l'accueil au crible (PageSpeed Insights, poste de bureau). Trois
notes sur quatre étaient au maximum ; la quatrième, **« Bonnes pratiques », était
à 78**, et l'écart tenait entièrement à un seul endroit de la page : la vitrine
des partenaires.

Un logo de partenaire se pose de deux façons — **importé** (fichier téléversé,
normalisé en WebP 600×200 sous `public/uploads/sponsors`, servi par
`/api/uploads/...`) ou **collé**, une URL quelconque saisie dans le champ
« … ou colle une URL » de la modale d'édition. Les seconds étaient rendus tels
quels, dans un `<img>` pointant sur le serveur d'autrui. Quatre partenaires,
quatre CDN étrangers, sur la page la plus vue du site :

| Audit                     | Constat                                                        |
| ------------------------- | -------------------------------------------------------------- |
| `third-party-cookies`     | `__cf_bm` et `_cfuvid` posés par Cloudflare au chargement       |
| `inspector-issues`        | le même dépôt de cookie, remonté par le panneau *Issues*        |
| `uses-responsive-images`  | 40 Kio — images à leur taille d'origine dans un cadre de 400 px |
| `modern-image-formats`    | 25 Kio — un PNG là où un WebP suffisait                         |
| `offscreen-images`        | 70 Kio (mobile) — chargées alors qu'elles sont hors écran       |
| `uses-long-cache-ttl`     | durée de cache décidée par le CDN du tiers                      |

Aucun de ces six points n'était réparable sur place : **tout venait de ce que
l'image n'était pas la nôtre**. On ne choisit ni son format, ni sa taille, ni sa
durée de cache, ni ce que son serveur dépose dans le navigateur du visiteur.

## La règle

**Le `src` d'un logo de partenaire est toujours une adresse du site.**

`sponsorLogoSrc` (`lib/shared/sponsor-logo.ts`, pur) est la porte unique :

- logo **importé** → le chemin d'upload (`/api/uploads/...`) ;
- logo **collé** → le chemin du relais
  (`/api/landing/sponsors/<id>/logo?v=<empreinte de l'URL>`).

Dans les deux cas l'image devient une image du site, donc une image que
`next/image` sait redimensionner (`srcset` complet), convertir en WebP et mettre
en cache pour vingt-quatre heures — et qui ne fait plus aucune requête vers un
tiers. Les six audits passent d'un coup, et la note « Bonnes pratiques » passe de
**78 à 100**.

## Le relais — `GET /api/landing/sponsors/[id]/logo`

Public, plafonné par `LANDING_READ_RULE` comme les autres lectures de la vitrine.

Ce n'est **pas un relais d'images ouvert** : la route ne prend qu'un identifiant
de partenaire et **relit l'URL en base**. L'espace des adresses atteignables est
exactement celui des lignes que le staff `showcase` a créées **et publiées**
(`active = 1`, la borne de la liste : un partenaire en préparation ne se voit
pas en énumérant les identifiants) — on ne peut pas lui
faire chercher une image arbitraire en lui passant une URL.

Garde-fous, tous rendus en **404** (jamais 500, jamais 403 : pour le navigateur,
« cette ligne n'a pas d'URL exploitable » et « cet identifiant n'existe pas » sont
le même fait — il n'y a pas d'image à cette adresse) :

- identifiant entier strictement positif ;
- logo **importé** → 404 aussi : `/api/uploads/...` le sert déjà, le relais n'a
  rien à faire d'un fichier à nous, et `sponsorLogoSrc` n'y renvoie jamais ;
- **`https` seulement** — une image en clair déclencherait de toute façon un
  avertissement de contenu mixte, et le relais n'a pas à aller chercher en clair
  ce que le site sert en chiffré ;
- **hôte refusé** s'il désigne la machine ou son réseau (`localhost`, `.local`,
  `.internal`, `.home.arpa`, IPv4 privées et lien-local — dont `169.254.169.254`,
  l'adresse des services de métadonnées cloud —, CGNAT, multicast, bouclage et
  adresses uniques locales IPv6, **formes développées comprises** :
  `0:0:0:0:0:0:0:1` ne s'écrit pas `::1` et passerait sinon).
  Une adresse IPv6 est **analysée** en ses huit groupes, jamais reconnue à sa
  forme écrite : le parseur d'URL réécrit `[::ffff:127.0.0.1]` en
  `[::ffff:7f00:1]`, que l'ancienne regex laissait passer. Sont jugées aussi
  l'IPv4 « compatible » (`::/96`), NAT64 (`64:ff9b::/96`, sur l'IPv4 traduite, et
  `64:ff9b:1::/48`), 6to4 (`2002::/16`), site-local (`fec0::/10`), multicast
  IPv6, et `localhost.` avec son point final ;
- **adresses résolues refusées de même** : avant chaque saut, le nom est résolu
  (`hostResolvesPublicly`) et **toutes** les adresses rendues passent par le même
  prédicat — un domaine public qui pointe vers `127.0.0.1` passait le seul filtre
  d'écriture. Une résolution qui échoue est un refus ;
- **adresse de connexion fixée** (`lib/server/pinned-https.ts`) : le `fetch`
  intégré résolvait le nom **une seconde fois** en se connectant, et un DNS
  hostile à durée de vie nulle pouvait rendre une adresse publique au contrôle
  puis `127.0.0.1` à la connexion (*rebinding*). La requête passe désormais par
  `node:https`, dont l'option `lookup` résout, juge chaque adresse et rend au
  socket celle qu'elle vient d'accepter — il n'y a plus de seconde résolution,
  et aucune dépendance (`undici`) n'a été ajoutée. Le certificat reste vérifié
  contre le nom.
  La requête part **depuis le serveur**, là où le
  navigateur la faisait depuis le poste du visiteur : une adresse interne devient
  joignable, ce qu'elle n'était pas. L'URL vient du staff, mais la confiance qu'on
  lui accorde porte sur la vitrine, pas sur le réseau de la machine ;
- **redirections suivies à la main**, trois au plus, l'hôte étant revalidé à
  chaque saut — `fetch` les suit sinon jusqu'à n'importe quelle destination, ce
  qui rendrait le filtre d'hôte contournable par une simple redirection ;
- **type d'image en liste blanche** : PNG, JPEG, WebP, GIF, AVIF. **SVG en est
  volontairement absent** — un SVG est un document scriptable, et le servir depuis
  notre origine reviendrait à laisser un tiers exécuter du script sur
  `bluegenji-esport.fr`. Le format n'est pas accepté à l'import non plus
  (`lib/server/image-upload.ts`) ;
- **5 Mio au plus** (même plafond qu'à l'import), refusé avant lecture quand le
  serveur annonce la taille, et revérifié après — un `Content-Length` peut être
  absent ou menteur ;
- **5 s de délai**, au-delà desquels la requête est abandonnée.

La réponse porte `X-Content-Type-Options: nosniff` et
`Content-Security-Policy: default-src 'none'; sandbox` : l'octet vient d'un
tiers, le navigateur ne doit ni deviner un type plus permissif que celui qu'on
annonce, ni accorder le moindre droit à la ressource si elle était ouverte
directement.

### La durée de cache n'est pas décorative — le `?v=` non plus

Le relais annonce `public, max-age=86400`. L'optimiseur d'images de Next la
respecte : **un logo distant n'est rechargé qu'une fois par jour et par
variante**, et non à chaque visite — sans quoi le relais aurait remplacé quatre
requêtes du navigateur par quatre requêtes du serveur, à chaque page vue.

Mais une durée de cache posée sur une adresse qui ne bouge pas retarde aussi les
**éditions** : un chemin bâti sur le seul identifiant reste le même quand le
staff change l'URL du logo, et la page montrerait l'ancienne image pendant une
journée — alors que la liste, elle, est rafraîchie sur-le-champ
(`invalidateShowcase`). Le rendu direct d'avant n'avait pas ce défaut :
l'adresse *était* le logo.

D'où le `?v=`, une empreinte FNV-1a 32 bits de l'URL stockée (`logoVersion`,
courte et en base 36). Aucune propriété cryptographique n'est demandée : deux URL
différentes doivent seulement donner deux adresses différentes, et une collision
se paierait d'un logo périmé pendant une journée, jamais d'une fuite. L'optimiseur
et le navigateur le lisent, tous deux mettant en cache par URL ; **la route
l'exige, seul et exact** (revue de sécurité PQ-2, cycles 2 et 3) : toute requête
autre que `?v=<empreinte du logo actuel>` (adresse rognée) — `v` absent ou faux,
paramètre en plus comme `?n=1` ou `?v=…&n=2` — est un 404 `no-store`. Acceptée,
chaque valeur neuve faisait retélécharger le logo chez le tiers, le réencoder et
écrire un fichier de cache de plus. L'optimiseur ne relaie d'ailleurs que les adresses de
`images.localPatterns` (`next.config.ts`).

## Partenaires de secours

`FALLBACK_SPONSORS` (identifiants **négatifs**) n'est pas en base : le relais ne
saurait rien y relire. `sponsorLogoSrc` rend donc `null`, et la case retombe sur
la plaque hachurée portant le nom — ce que font déjà les six.

Rendre l'URL brute aurait été la solution évidente, et c'est un piège : elle
serait passée à `next/image`, qui **lève** au rendu faute de `remotePatterns`.
Donner un logo à un partenaire de secours ressemble à une édition d'une ligne
dans une constante, sans danger ; elle aurait emporté l'accueil entier. Le `null`
rend au passage l'invariant du module vrai sur **toutes** les branches : la
fonction ne produit jamais une origine étrangère.

## Ce que le relais ne fait pas

Il ne **recopie pas** l'image chez nous. On y a pensé — normaliser à
l'enregistrement, comme le fait l'import de fichier — mais cela n'aurait rien
réparé pour les lignes déjà en base : il aurait fallu que le staff rouvre et
réenregistre chaque partenaire pour que la page cesse d'appeler des CDN
étrangers. Le relais, lui, vaut pour l'existant sans qu'on touche à une ligne.

L'**aperçu** de la modale d'édition, lui, reste un `<img>` brut sur l'URL saisie :
il montre une adresse que personne n'a encore enregistrée, donc qu'aucun
identifiant ne désigne. Il n'est visible que du staff, et jamais dans la page
publique.

## Fichiers

| Fichier                                       | Rôle                                    |
| --------------------------------------------- | --------------------------------------- |
| `lib/shared/sponsor-logo.ts`                   | pur — choix du `src` ; réexporte les filtres |
| `lib/shared/remote-image.ts`                   | pur — filtres d'URL, d'hôte et de type   |
| `lib/server/remote-image-fetch.ts`             | le téléchargement durci                  |
| `app/api/landing/sponsors/[id]/logo/route.ts`  | le relais                                |
| `components/cyber/landing/SponsorsGrid.tsx`    | `<Image fill sizes=…>` sur ce `src`      |
| `tests/lib/shared/sponsor-logo.test.ts`        | logique pure                             |
| `tests/app/api/landing/sponsor-logo-proxy.test.ts` | la route, refus compris              |

Les filtres et le téléchargement ne vivent plus dans ce périmètre : l'import de
la photo de profil d'un compte Google pose exactement les mêmes questions —
cette URL est-elle exploitable, cet hôte est-il le nôtre, ce type est-il bien
une image — et deux copies auraient divergé du côté où une garde manque. Ils
sont donc dans `lib/shared/remote-image.ts` et
`lib/server/remote-image-fetch.ts`, sous des noms qui parlent d'images
distantes ; `sponsor-logo.ts` les réexporte sous ses anciens noms, si bien que
le vocabulaire du relais est inchangé.

Voir aussi [SPONSOR_MANAGEMENT.md](SPONSOR_MANAGEMENT.md) et
[USER_AVATAR_IMPORT.md](USER_AVATAR_IMPORT.md), qui explique pourquoi les
avatars sont **copiés** là où les logos sont **relayés**.

## Notes reprises de CLAUDE.md

Texte déplacé tel quel depuis `CLAUDE.md` (allègement du fichier chargé à chaque session).

- **Logos de partenaires servis depuis notre origine** (`lib/shared/sponsor-logo.ts` pur + `app/api/landing/sponsors/[id]/logo/route.ts`) : un logo se pose de deux façons — **importé** (WebP 600×200 sous `public/uploads/sponsors`, servi par `/api/uploads/...`) ou **collé**, une URL quelconque saisie par le staff `showcase`. Les seconds étaient rendus tels quels : quatre `<img>` vers quatre CDN étrangers sur la page la plus vue du site, ce qui tenait à lui seul la note « Bonnes pratiques » de l'accueil à **78** — cookies tiers posés au passage (`__cf_bm`, `_cfuvid` de Cloudflare), images à leur taille d'origine dans un cadre de 400 px, format et durée de cache décidés par autrui. Aucun de ces points n'était réparable sur place : **tout venait de ce que l'image n'était pas la nôtre**. D'où une règle unique — **le `src` d'un logo est toujours une adresse du site** —, tenue par `sponsorLogoSrc` : chemin d'upload pour un logo importé, chemin du relais pour un logo collé. L'image devient alors une image du site, donc redimensionnée (`srcset`), convertie en WebP et mise en cache par `next/image` ; six audits passent d'un coup et la note monte à **100**. Le relais **n'est pas un relais d'images ouvert** : il ne prend qu'un identifiant de partenaire et **relit l'URL en base**, si bien que l'espace des adresses atteignables est exactement celui des lignes que le staff a créées. Il refuse en **404** (jamais 500 : « pas d'URL exploitable » et « identifiant inconnu » sont le même fait pour un navigateur) tout ce qui n'est pas `https`, tout hôte désignant la machine ou son réseau (dont `169.254.169.254`), plus de trois redirections — **suivies à la main**, l'hôte revalidé à chaque saut, `fetch` les suivant sinon jusqu'à n'importe quelle destination —, tout type hors PNG/JPEG/WebP/GIF/AVIF (**SVG volontairement absent** : un document scriptable servi depuis notre origine), et plus de 5 Mio. La durée de cache annoncée (24 h) n'est pas décorative : l'optimiseur la respecte, sans quoi le relais aurait remplacé quatre requêtes du navigateur par quatre requêtes du serveur à chaque page vue — et le **`?v=`** du chemin non plus, empreinte de l'URL stockée : sans lui, une adresse bâtie sur le seul identifiant ne bougerait pas quand le staff change le logo, qui resterait donc périmé une journée alors que la liste, elle, est rafraîchie sur-le-champ (la route, elle, ignore le paramètre). L'aperçu de la modale d'édition reste un `<img>` brut — il montre une URL que personne n'a encore enregistrée, donc qu'aucun identifiant ne désigne. Voir `docs/features/SPONSOR_LOGO_PROXY.md`.
