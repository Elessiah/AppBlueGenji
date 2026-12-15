# Sauvegardes et protection des données

Les sauvegardes sont faites par le dépôt du bot (`blueGenjiBot/scripts/`,
documentées dans `blueGenjiBot/doc/backup-onedrive.md` — nom historique, le
contenu ne dépend d'aucun fournisseur). Ce document dit ce que
le **site** doit en savoir, et pourquoi elles sont réglées ainsi : chacune
garde une copie de données personnelles, donc chacune est un traitement.

## Ce qui est sauvegardé

| Quoi | Comment | Durée |
| --- | --- | --- |
| Base MySQL du site (+ SQLite du bot) | Archive chiffrée (`age`) deux fois par semaine, dimanche et mardi à 23 h 49 (heure de Paris), et à la demande du titulaire du bot (`/backup-now`, qui remplace l'archive du jour), déposée sur le stockage distant (Hetzner) | 30 jours (`BACKUP_RETENTION_DAYS`) |
| Images téléversées (`public/uploads`) | Miroir horaire chiffré (`rclone crypt`) | Tant que l'image existe sur le site, **plus une heure au plus** |
| Journal des suppressions (`data/account-deletions.jsonl`) | Copié chiffré avec les images, chaque heure | 60 jours par ligne (`ACCOUNT_DELETION_JOURNAL_RETENTION_DAYS`) |

La purge des archives est refaite **chaque heure** par le cron des images, et
pas seulement par les sauvegardes (dimanche et mardi) : seules, elles laisseraient
une archive dépasser 30 jours dès qu'une sauvegarde est ratée ou échoue avant
sa purge, ou qu'un écart de transfert de plus d'une heure décale l'archive
au-delà du seuil de la sauvegarde qui devait l'effacer — et `/rgpd` annonce
30 jours au plus. Les deux purges effacent les archives âgées d'au moins
`RETENTION_DAYS × 24 − 1` heures (719 h, `--min-age` en heures, bot
`scripts/sync-uploads-onedrive.sh` et `scripts/backup-onedrive.sh`) : passant
chaque heure, la purge horaire efface une archive entre 29 j 23 h et 30 j
d'âge — sauf passage manqué (verrou tenu plus de 10 min, serveur arrêté),
rattrapé au suivant ; un `--min-age 30d` la laissait vivre jusqu'à 30 j 59 min.

Les suppressions côté stockage distant doivent être **définitives** : une
corbeille ou un historique de versions garderait sinon tout ce qu'on efface au
delà de la durée annoncée. Sur OneDrive, les scripts le font eux-mêmes
(`--onedrive-hard-delete`, `--onedrive-no-versions`, passés seulement quand le
remote mène à OneDrive). Sur le Nextcloud de Hetzner (Storage Share), aucune
option `rclone` n'y peut rien : **action requise en production** — désactiver
les applications « Deleted files » et « Versions » du Nextcloud (ou leur
rétention à zéro), et vider ce qu'elles ont déjà accumulé
(`blueGenjiBot/doc/backup-onedrive.md`, « Suppression définitive »).

## Le problème que règle le journal

Une archive chiffrée ne se corrige pas personne par personne. Un compte
supprimé survit donc dans les archives jusqu'à leur purge — c'est admis, **à
condition** que la suppression soit rejouée si l'une d'elles est restaurée.
Sans cela, restaurer la sauvegarde d'il y a dix jours ferait revenir tous les
comptes supprimés depuis, identités de connexion et tag Discord compris.

La base restaurée ne peut pas dire ce qui a été supprimé depuis elle ; d'où un
journal **hors de la base** (`lib/shared/account-deletion-journal.ts` pur,
`lib/server/account-deletion-journal.ts` pour le fichier) :

- **Une ligne par suppression** : `userId`, `accountCreatedAt`, `deletedAt`. Rien
  qui désigne une personne, et pas le mode — il se redécide au rejeu sur les
  traces de la base restaurée, qui ne sont pas celles du jour de la suppression.
- **Écrite après le commit**, jamais avant : une ligne pour une suppression
  annulée ferait effacer à la restauration un compte que personne n'a voulu
  supprimer. Un échec d'écriture est journalisé et avalé — la suppression a eu
  lieu.
- **`accountCreatedAt` rend le rejeu sûr** : après une restauration, le compteur
  `AUTO_INCREMENT` repart de sa valeur ancienne et un compte neuf peut recevoir
  l'identifiant d'un compte supprimé entre-temps. Le rejeu ne touche qu'une
  ligne dont la date de création correspond (`replayDecision` → `OTHER_ACCOUNT`
  sinon).
- **Élagué** à chaque écriture, **et** au plus une fois par heure sans
  suppression nouvelle (`scheduleAccountDeletionJournalPrune`, entraîné par le
  trafic depuis `app/layout.tsx`, comme la purge des signalements) : au-delà de
  deux fois la rétention des sauvegardes, aucune archive ne contient plus le
  compte, et garder la ligne reviendrait à tenir la liste des comptes partis.
  Élaguer à l'écriture seulement laissait une ligne — et sa copie distante —
  survivre à la durée annoncée tant que personne d'autre ne supprimait son
  compte. L'élagage passe par la même file que les écritures (une suppression
  simultanée n'est pas perdue) et ne réécrit le fichier que s'il y a une ligne
  à retirer.
- **Écrit par renommage** (fichier temporaire puis `rename`) : la copie horaire
  du bot ne peut pas le surprendre à moitié écrit. Les écritures d'un processus
  sont sérialisées ; le site tourne en un seul processus pm2.
- **Hors de `public/`** : tout ce qui est sous `public/uploads` est servi par
  `/api/uploads/...`. Le dossier `data/` est ignoré par git.

Limite assumée : une suppression faite dans l'heure qui précède la perte **de la
machine** n'a pas encore été copiée sur le stockage distant. Sur une simple corruption de
la base, le journal local est intact et rien ne manque.

## Restaurer une sauvegarde

**Machine perdue** (bot et site à reconstruire ensemble) : suivre
`blueGenjiBot/doc/disaster-recovery.md` (publié pour le staff sur
`/bot/docs/reprise-apres-sinistre`), résumé côté site dans `docs/DEPLOYMENT.md`
(« Reprise après perte de la machine »). Les étapes ci-dessous en sont la partie
« suppressions de compte ».

1. Restaurer le dump (`blueGenjiBot/doc/backup-onedrive.md`) **sans** remettre le
   site en service.
2. Si la machine a été perdue, récupérer le journal sur le stockage distant,
   par le remote chiffré (`UPLOADS_RCLONE_REMOTE` de la configuration du bot) :
   `rclone copy <remote-crypt>:deletions/account-deletions.jsonl data/`.
3. Simuler, puis rejouer — **avec `NODE_ENV=production`**, sans quoi le script
   lit `.env` au lieu de `.env.production` et meurt sur `DB_HOST` (le shell du
   serveur n'exporte pas `NODE_ENV`, seul pm2 le pose) :

   ```bash
   NODE_ENV=production npm run replay:deletions -- --dry-run data/account-deletions.jsonl
   NODE_ENV=production npm run replay:deletions -- data/account-deletions.jsonl
   ```

   Le chemin en argument n'est pas décoratif quand `ACCOUNT_DELETION_JOURNAL_PATH`
   est défini : le script lirait ce chemin-là, un fichier absent y vaut un journal
   vide, et le rejeu annoncerait `0 suppression(s)` sans erreur. Recopier alors
   aussi le journal à ce chemin, où le site écrira et où la synchronisation
   horaire le cherche.

4. Redémarrer le site.

Le rejeu passe par `deleteOwnAccount`, donc tout part comme au premier jour
(avatar, identités, défis de connexion), et il est sans danger à relancer : un
compte déjà supprimé est reconnu et laissé tel quel. Sortie non nulle si une
suppression a échoué.

## Registre des traitements

Le registre est désormais **publié par le site** (`/rgpd/registre`, fiche
`T09`, et son export `/rgpd/registre.csv`) — voir
`docs/features/PROCESSING_REGISTER.md`. La fiche ci-dessous en est l'origine :

- **Traitement** : sauvegarde de la plateforme BlueGenji (base de données,
  images téléversées).
- **Finalité** : reprise d'activité après panne, corruption ou erreur de
  manipulation.
- **Base légale** : intérêt légitime (continuité du service).
- **Données** : l'ensemble des données de la plateforme (profils pseudonymes,
  identifiants de connexion, résultats de tournois, avatars et logos).
- **Destinataires** : le responsable technique de l'association, Keryan
  Houssin (`SITE_HOST`) — qui est aussi l'hébergeur du site, sur sa propre
  machine et pour le compte de l'association : aucun prestataire
  d'hébergement, donc ni sous-traitant ni contrat de l'article 28
  (`HOST_ARRANGEMENT`, décision de l'association de novembre 2026) —,
  **seul détenteur des clés de déchiffrement**. `/rgpd` le dit ainsi plutôt que « une clé que seule
  l'association détient », formule qui masquait que le détenteur est aussi
  l'hébergeur.
- **Hébergement** : depuis le **1er octobre 2026**, Hetzner Storage Share
  (Nextcloud géré), exploité par **Hetzner Online GmbH**, Allemagne. Hetzner y agit
  comme **sous-traitant** ; le responsable technique de l'association a souscrit
  le service et **accepté le contrat de traitement des données de Hetzner
  (Data Processing Agreement, version 1.2) le 1er octobre 2026**. Traitement
  **exclusivement dans l'Union européenne / l'EEE** (§ 3 de ce contrat) :
  **aucun transfert hors de l'Union**. Le contrat signé est confidentiel et
  **n'est pas versé au dépôt** (pas plus que l'adresse de l'instance,
  l'identifiant du compte ou le numéro de client). Les sauvegardes étaient
  auparavant sur le OneDrive personnel de l'hébergeur, sans contrat de
  sous-traitance et sans lieu de stockage garanti : ce stockage est abandonné,
  et ses copies sont à effacer définitivement (action requise en production,
  ci-dessous).
- **Sécurité** : les données sont **chiffrées sur le Raspberry Pi avant tout
  envoi** — `age` pour les archives (clé publique sur le serveur, clé privée
  hors du serveur), `rclone crypt` pour les images, les logos masqués et le
  journal (mot de passe dans la configuration rclone du serveur, copie de
  secours hors du serveur). Les clés sont détenues par l'hébergeur, Keryan
  Houssin, et ne partent jamais chez Hetzner, qui stocke sans pouvoir lire. Le
  script des images **refuse** un remote qui n'est pas de type `crypt`, sans
  exception : aucun réglage ne permet d'envoyer en clair (remote `crypt` vérifié
  en production le 30 septembre 2026, maintenu au passage à Hetzner). Le
  transport HTTPS/TLS s'y ajoute. Le chiffrement est une mesure de sécurité
  (art. 32) : il ne tient pas lieu de contrat de sous-traitance (art. 28), que
  le contrat de Hetzner fournit. L'hébergeur n'étant pas un prestataire
  (`HOST_ARRANGEMENT`), aucun contrat n'est à signer avec lui.
- **Actions requises en production** (non vérifiables depuis le dépôt) :
  désactiver la corbeille et les versions du Nextcloud (voir plus haut) ; une
  fois une restauration depuis Hetzner vérifiée, **effacer définitivement les
  copies restées sur l'ancien OneDrive** (corbeille comprise) et retirer ses
  remotes de la configuration `rclone`.
- **Durée** : archives 30 jours ; images le temps de leur présence sur le site ;
  journal des suppressions 60 jours par entrée.
- **Mesures** : chiffrement, suppression définitive (sans corbeille), clé privée
  conservée hors du serveur, rejeu des **suppressions de compte** à toute
  restauration. Le journal ne porte que celles-là : tout autre effacement
  postérieur à l'archive (tag ou BattleTag retiré, moyen de connexion détaché,
  réglage modifié, signalement purgé, opposition à la recopie des annonces GETI
  (`bg_geti_objections`, à enregistrer de nouveau après une restauration)…)
  reviendrait avec elle, et `/rgpd` le dit.

## Ce que dit `/rgpd`

La ligne « Copies de sauvegarde » du tableau (`DONNEE_SAUVEGARDES`) et la note
sous le tableau. La durée vient de `BACKUP_RETENTION_DAYS` : **si
`RETENTION_DAYS` change côté bot, la constante doit changer avec** — la page
annoncerait sinon une durée fausse, ce qu'elle a fait longtemps (« quelques
jours » pour des archives gardées six mois).

## Notes reprises de CLAUDE.md

Texte déplacé tel quel depuis `CLAUDE.md` (allègement du fichier chargé à chaque session).

- **Sauvegardes et journal des suppressions** (`lib/shared/account-deletion-journal.ts` pur + `lib/server/account-deletion-journal.ts` + `npm run replay:deletions`) : les sauvegardes (dépôt du bot) sont des archives chiffrées gardées **30 jours** (`BACKUP_RETENTION_DAYS`, qui doit suivre `RETENTION_DAYS` côté bot : `/rgpd` l'affiche) et un miroir horaire chiffré des images, supprimé sans corbeille. Une archive ne se corrige pas compte par compte, donc restaurer ferait **revenir** les comptes supprimés depuis : `deleteOwnAccount` consigne chaque suppression **après le commit** (une ligne pour une suppression annulée ferait effacer un innocent à la restauration) dans `data/account-deletions.jsonl`, hors de la base et hors de `public/`, copié, chiffré, chaque heure sur le stockage distant (Hetzner, Allemagne — DPA accepté par l'hébergeur, qui détient seul les clés ; les noms `*-onedrive.*` des scripts du bot sont historiques), et le script la rejoue par le chemin ordinaire. Une ligne porte l'identifiant **et la date de création** du compte — le compteur d'identifiants reculant avec la restauration, l'identifiant seul peut désigner un compte neuf —, jamais le mode, redécidé sur la base restaurée. Voir `docs/features/BACKUP_DATA_PROTECTION.md`.
