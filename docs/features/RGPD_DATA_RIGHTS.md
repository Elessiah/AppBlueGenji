# 🔐 RGPD — Données, consentement & droits utilisateur

## Overview

La plateforme expose une politique de confidentialité (`/rgpd`) alignée sur le
comportement réel du code (aucune affirmation non tenue), un consentement
explicite avant toute création de compte, et un export self-service des données
personnelles. Ce document décrit ces trois briques.

## 1. Politique de confidentialité (`/rgpd`)

La page est alimentée par `lib/shared/rgpd-policy.ts` (source unique des données
affichées dans le tableau « Données collectées ») :

- **`DONNEES_PROFIL`** — une ligne par donnée de profil, chacune avec **sa**
  base légale (exécution du contrat ou consentement) ; durée « Durée du
  compte », sauf la certification du tag, qui tombe aussi au retrait ou au
  changement du tag :
  - Pseudo site, Pseudo Overwatch (BattleTag), Pseudo Discord, **Certification
    du pseudo Discord**, Pseudo Marvel Rivals, Majorité déclarée, Avatar ;
  - les trois **identifiants de connexion** — ID Discord, identifiant Google,
    identifiant Blizzard —, chacun stocké **seulement** si le fournisseur est
    rattaché au compte, et retirable depuis `/profil` tant qu'il en reste un
    autre. L'ID Discord sert aussi au bot pour écrire en message privé (rappels
    de match, demandes d'adhésion). Le compte ne demande ni ne garde aucune
    adresse électronique.
  - Les pseudos Overwatch / Marvel Rivals servent **seulement** à la mise en
    relation entre joueurs (s'ajouter en jeu), **jamais** à des statistiques.
- **`DONNEE_TOURNOIS`** — résultats de tournois, base légale *Intérêt légitime*,
  conservation indéfinie (palmarès sportif).

### Affirmations alignées sur le code

- **Session** : le cookie `__Host-bg_session` (`bg_session` hors production) expire **30 jours après la connexion**
  (TTL absolu fixé dans `createSession`, jamais rafraîchi) — et non « après
  30 jours d'inactivité ».
- **Suppression de compte** : deux gestes, décidés par `deleteOwnAccount`
  (`lib/server/users/account-deletion.ts`, règle pure `lib/shared/account-deletion.ts`)
  selon ce que le compte laisse derrière lui. Un compte qui n'a **joué aucun
  match**, n'a aucune **entrée solo inscrite** à un tournoi, n'**organise** aucun
  tournoi et ne **possède** aucune équipe vivante est **effacé** : sa ligne
  `bg_users` part, avec elle ses identités, ses sessions et le fichier de son
  avatar. Sinon il est **anonymisé** immédiatement — pseudo remplacé par un
  **pseudo d'emprunt** (`lib/shared/anonymous-pseudos.ts`), identités,
  coordonnées, avatar, rôles de plateforme et consentements effacés, langue du
  compte remise au défaut (`DEFAULT_LOCALE`, `fr`), la ligne restant pour que le palmarès des
  équipes adverses tienne debout. Dans les deux cas c'est immédiat, jamais un
  job différé. Les copies de sauvegarde chiffrées gardent le compte **30 jours au
  plus**, et une restauration rejoue les suppressions **de compte** intervenues
  depuis — et elles seules : un autre effacement postérieur à l'archive (tag
  retiré, réglage modifié…) reviendrait avec elle. Voir
  `docs/features/ACCOUNT_DELETION.md` et `docs/features/BACKUP_DATA_PROTECTION.md`.
- **Aucune mention de SIRET / SIREN / RNA** sur le site : l'association n'en publie pas, et l'hébergeur, particulier bénévole, n'en a pas.

## 2. Consentement à l'inscription

`components/cyber/RgpdConsentModal.tsx`, monté sur `/connexion` :

- S'affiche **avant toute action de connexion** tant que le consentement n'a pas
  été accordé (clé `localStorage` `bg_rgpd_consent`).
- Présente l'usage des données et renvoie vers `/rgpd`.
- **Refus = retour en arrière total** : aucune requête d'authentification n'est
  déclenchée, donc **aucune donnée n'est enregistrée** (retour à l'accueil).
- Acceptation mémorisée pour ne pas re-solliciter à chaque visite.

## 3. Export des données (droit à la portabilité, art. 20)

- **Route** : `GET /api/profile/export` — réservée au **propriétaire** du compte
  (`getCurrentUser`). N'exporte jamais les données d'un tiers. Trois exports par
  heure et par compte (`DATA_EXPORT_RULE`, `RATE_LIMITS.md`) : au-delà, 429
  `TOO_MANY_REQUESTS` avec `Retry-After`.
- **Bouton** (« Mon profil ») : un `<button>` qui télécharge par `fetch`
  (`useDataExport`, `app/(secured)/profil/useDataExport.ts`) — plus un lien
  `download`, dont l'échec (429 compris) ne se voyait pas : un refus s'annonce
  par toast (`account.exportTooMany`, `account.exportFailed`, FR + EN), le nom
  de fichier vient de `Content-Disposition`.
- **Service** : `exportOwnData(userId)` dans `lib/server/users/data-export.ts`.
  Rassemble le compte et ses identifiants bruts (ID Discord et méthode de
  rattachement, tag et date de certification, identifiants Google et Blizzard,
  langue du compte `account.locale`, choix des messages privés de match
  `account.matchDmEnabled`, « Ne plus afficher » de la modale du recrutement
  `account.recruitmentModalOff`, `account.recruitmentModalBackOn`, « Ne plus voir »
  de la proposition de certification du tag Discord
  `account.discordCertifyPromptDismissedAt` et de l'invitation à certifier de la
  fiche tournoi `account.certificationPromptDismissedAt`, date de l'opposition
  d'arbitre retenue par le staff `account.refereeObjectionAt` — la marque de session
  `certify_prompt_due` n'y est pas, l'export ne rendant aucune session), les traces d'annonce #live des matchs de ses
  entrées en tournoi individuel (`liveAnnouncements` : match, tournoi, date —
  `live-announcement-export.ts` ; une trace = une annonce tentée, nommant le
  joueur seulement pour une inscription faite depuis le 16 octobre 2026 ; la
  trace part avec le match, le message Discord reste), ses **rôles de match**
  (`match-roles-export.ts`, EF-21) — inscriptions de caster (`casts` : match,
  tournoi, stream, « Prêt », date, `castBattletag` : BattleTag donné pour ce
  cast), liens de chaîne fournis
  (`providedStreamLinks`, `bg_match_streams.link_user_id`) et arbitrages
  désignés (`refereeAssignments`, avec le « Prêt »), places de prod
  (`prodAssignments`, `MATCH_PROD.md`), chacune avec `planned` (posée par le
  planning, T16) —, l'origine du BattleTag
  (`account.overwatchBattletagTyped`, `profile.battletagFromBlizzard`),
  le profil et ses réglages de visibilité, les statistiques, l'historique
  d'équipes, le palmarès, les changements de traitement dont le joueur a pris
  connaissance, ses **acceptations des conditions d'utilisation**, les
  **signalements et contestations** envoyés depuis le compte, et ses
  **notifications push** (appareils abonnés, sujets coupés) — type
  `PersonalDataExport` (`lib/shared/types.ts`). Le compte ne porte plus
  d'adresse électronique ; seule celle qu'un signalement a pu laisser pour la
  réponse y figure, avec ce signalement.
- **Colonnes récentes** : les colonnes du compte encore dans
  `RECENT_SCHEMA_CHANGES` (`OPTIONAL_ACCOUNT_COLUMNS`) sont lues dans **la**
  lecture du compte ; une colonne refusée (`ALTER` échoué) en est retirée seule
  — celle que nomme l'erreur, à défaut la plus récente — et garde sa valeur
  par défaut, sans faire taire les autres. Les lectures des rôles de match
  tolèrent de même une table ou une colonne absente.
- **Format** : JSON téléchargeable (`Content-Disposition: attachment`,
  `bluegenji-donnees-<id>.json`).
- **UI** : bouton « Exporter mes données » sur `/profil`.

## 4. Changements du traitement — information des comptes existants

Quand la politique change, chaque compte existant voit, à partir de la date de
publication, une modale qui **cumule** les changements dont il n'a pas encore
pris connaissance, avec un seul bouton : « J'ai pris connaissance ». Elle
informe (art. 12 à 14) et ne demande aucun accord : ce qui repose sur
l'intérêt légitime ou le service se discute par le droit d'opposition, ce qui
repose sur le consentement se refuse par son réglage, et jamais par la
suppression du compte. Les comptes joignables sur Discord en reçoivent
aussi un résumé en message privé. Déclencher = ajouter une entrée à
`PRIVACY_CHANGES` (`lib/shared/privacy-changes.ts`). Voir
`docs/features/PRIVACY_CHANGES_CONSENT.md`.

## Fichiers concernés

| Fichier | Rôle |
| --- | --- |
| `lib/shared/rgpd-policy.ts` | Source des données affichées sur `/rgpd` |
| `app/rgpd/page.tsx` | Page politique de confidentialité |
| `components/cyber/RgpdConsentModal.tsx` | Popup de consentement |
| `app/connexion/_components/LoginForm.tsx` | Montage de l'information d'entrée et des conditions d'utilisation avant login |
| `app/api/profile/export/route.ts` | Endpoint d'export RGPD |
| `lib/server/users/data-export.ts`, `users/account-deletion.ts` | `exportOwnData()` / `deleteOwnAccount()` |
| `app/(secured)/profil/page.tsx` | Bouton d'export + mentions OW/Marvel |
| `lib/shared/privacy-changes.ts` | Registre des changements du traitement |
| `components/privacy/PrivacyChangesModal.tsx` | Modale d'information sur les changements |
| `app/api/profile/privacy-changes/route.ts` | Enregistrement de l'acceptation |
