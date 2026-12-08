# Local Upload Urls

Texte déplacé tel quel depuis `CLAUDE.md` (allègement du fichier chargé à chaque session).

- **Une image servie par le site vient du site** (`localUploadUrl`, `lib/shared/uploads.ts`) : trois colonnes se remplissent à partir d'une saisie — `bg_teams.logo_url` (téléversé **ou collé**), `bg_users.avatar_url` et `bg_benevoles.photo_url`, cette dernière étant simplement « trimmée » depuis le corps de la requête. Chacune atteignait un `<Image>`, et les quatre rendus concernés portaient `unoptimized` — **le drapeau qui désarme `remotePatterns`**, celui-là même qui avait masqué la fuite des avatars Google. Le cas était réel et reproductible : le seed (`lib/server/seed/teams.ts`) écrivait `https://placehold.co/128x128/...` pour toute équipe à logo. Le prédicat est **unique** (`localAvatarUrl` y délègue) et posé **à la sortie**, aux **onze** points qui sérialisent une de ces colonnes : une colonne se remplit par des chemins qu'on oublie d'énumérer (un import, un seed, une migration, une copie d'une autre colonne), alors qu'elle ne se lit que par les fonctions qui la rendent — et une garde à l'écriture ne dirait rien des lignes **déjà** écrites. Une origine étrangère rend `null`, l'écran retombe sur l'initiale. Corollaires : `unoptimized` a disparu des quatre rendus et la prop morte a été retirée de `LogoWithGlow` — l'échappatoire n'existe plus ; et le seed **fabrique un vrai fichier** (`ensureSeedTeamLogo`) plutôt que d'écrire `NULL`, pour que le cas « équipe avec logo » de la matrice reste couvert **tel qu'il se présente en production**. Le filtre est volontairement strict (un téléversement, pas « un chemin du site ») : ces colonnes ne portent que cela.

## Noms de fichier et lecture (audit PQ m12)

Un fichier téléversé porte un nom de **128 bits** aléatoires
(`UPLOAD_NAME_RANDOM_BYTES = 16`, `crypto.randomBytes`, 32 caractères
hexadécimaux) : l'URL d'une image masquée ou retirée ne se devine plus. Les
anciens noms (64 bits) restent servis tels quels, rien n'est renommé. La
lecture (`GET /api/uploads/…`) est plafonnée par réseau (`UPLOAD_READ_RULE`,
`RATE_LIMITS.md`).
