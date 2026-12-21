# Index des fonctionnalités

Une ligne par document de `docs/features/`, rangée par domaine. Lire le document pointé avant de toucher la fonctionnalité ; une fonctionnalité nouvelle ajoute ici sa ligne dans la PR qui crée son document.

## Moteur de tournoi (`lib/server/tournaments-service.ts`)

- `SURVIVAL_MODE.md` — Survie (`SURVIVAL`) : groupe unique, coupes des 2 derniers, rejeu complet depuis les matchs.
- `SWISS_MODE.md` — Ronde suisse : rondes fixes, appariement par retour sur trace, départages.
- `MULTI_PHASE_TOURNAMENTS.md` — Multi-phases (`MULTI`) : 2 à 8 phases, qualification fixe ou en pourcentage, plan re-résolu à chaque fin de phase.
- `GROUP_STAGE.md` — Poules (phase `GROUPS` d’un `MULTI`) : tous les matchs créés au lancement, points par map, nuls, barrages FT1, format de match par phase et de la finale ; date butoir par tour, correction, abandon annulable.
- `BG_SURVIE_MODE.md` — BlueGenji Survie (`BG_SURVIE`) : capital d'endurance, plafond de manches, sortie « hors course » anticipée en option (décochée par défaut), arbre final imposé.
- `ENDURANCE_NEXT_ROUND_PREVIEW.md` — BG Survie : aperçu, pour l'arbitrage, des rencontres de la manche suivante acquises quel que soit le score.
- `ENDURANCE_PENALTIES.md` — BG Survie : pénalités, entrées du rejeu, qui se **retirent** (jamais une pénalité inverse).
- `ENDURANCE_RANKING_VIEWS.md` — BG Survie : en-tête, bandeau de la manche en cours, vues du classement manche par manche (▲▼, colonne « MANCHE n », zone play-offs), gestes dans « Général » seulement, graphique « Évolution de l'endurance » (replié, chargé au dépliage).
- `ENDURANCE_ROUND_PANELS.md` — BG Survie : un volet par manche (en cours d'abord, closes repliées), vrai arbre des play-offs (vainqueurs projetés, petite finale sous la finale).
- `ROUND_MATCH_SECTIONS.md` — Matchs d'une manche (BG Survie, Survie, suisse) rangés en cinq sections d'état séparées par un filet, triés par date puis tête de série.
- `SOLO_TOURNAMENTS.md` — Tournoi individuel (`SOLO`) : entrée solo par joueur, `resolveUserEntrantTeamId`.
- `MATCH_FORMAT.md` — Format de match BO/FT, `checkMatchScores` unique client/serveur.
- `MATCH_DRAWS.md` — Matchs nuls et plafond de maps : `isMatchPlayed`, `isMatchDrawn`, `matchWinnerSide`.
- `REGISTRATION_FILTERS.md` — Conditions d'inscription : effectif minimal, Discord certifié, compte Blizzard.
- `UNDERFILLED_TOURNAMENTS.md` — Tournoi sans adversaires : 0 ou 1 engagée au coup d'envoi → clos.
- `MATCH_LAUNCH.md` — Lancement d'un match : lobby, trois « Prêt », contacts, inscription du caster ; option du tournoi (éteinte par défaut) et bouton « Contacts » de la carte.
- `LAUNCH_FORFEIT.md` — Forfait à l'échéance du lancement (15 min) : une engagée (équipe ou joueur) sans « Prêt » perd le match par forfait, double forfait si aucune ; balayage de 30 s, chaîne d'un forfait d'arbitrage.
- `MATCH_VOICE.md` — Salons vocaux d'équipe : option du tournoi (éteinte par défaut), salons Discord de 5 places ouverts 15 min avant le match, sans effet sur son lancement, état « Salon vocal : ouvert » (ni qui s'y trouve, ni combien : rien n'est compté).
- `MATCH_REFEREE.md` — Arbitre désigné d'un match (4e « Prêt », nommé aux seules parties du match), autogestion par match ou par manche, première carte, hôte à gauche et premier ban ; avertissement « sans arbitre » au staff, jamais d'autogestion d'office ; opposition d'un arbitre retenue par le staff (retrait de ses matchs non terminés, arbitrage fermé).
- `MATCH_CHECK_IN_SETTING.md` — Option « Check-in des matchs » (cochée par défaut, modifiable jusqu'à la clôture, même en cours) : décochée, ni check-in 15 min avant, ni rappel 10 h, ni ligne de check-in ; lue à l'envoi, rallumée sans rattrapage.
- `MATCH_LOBBY_BRIEF.md` — Check-in d'un match en autogestion : 15 min avant le coup d'envoi (à défaut d'horaire, à l'ouverture du salon), au propriétaire et aux managers des deux engagées en DM + push `MATCH_LOBBY_BRIEF` — vocal d'équipe et salon de check-in, gauche/hôte et droite, qui crée la partie, paramètres de partie, déroulé des maps, cast et lien du live, saisie des scores, rôle @Arbitre ; sans BattleTag, tag Discord ni pseudo. Les paramètres de partie figurent aussi sur la page du match.
- `ROUND_MAPS.md` — Cartes par tour du tournoi (une carte = imposée, plusieurs = pool choisi par l'arbitrage ou l'équipe en autogestion ; liste Overwatch, tours à venir, copie vers tous les tours, verrou d'échelle sur la carte du match et réinitialisation) et règles de ban du tournoi, réglables à tout moment par le staff ; fenêtre allégée (segments radio, cartes en ligne, liste défilante).
- `NEW_MATCH_NOTICE.md` — Annonce d'un nouveau match (deux engagées connues, première manche comprise ; horaire déjà posé inclus, sans « Match programmé » en double) à tous les membres des deux équipes : DM de match + push `NEW_MATCH`, adversaire, horaire, lien du match ; balayage après commit, une fois par place et affiche.
- `MATCH_PROD.md` — Prod d'un match (une au plus, distincte des casters) : se placer / se retirer (permission `prod`), placée par le staff, journal anonyme, avis et push `MATCH_PROD`, ligne tenue au planning.
- `CAST_NOTICES.md` — Casts : journal anonyme du staff (inscription, reprise, retrait) et avis au caster retiré (DM + push `CAST_RELEASED`, avec le motif).
- `CAST_SETTINGS.md` — Cast d'un match par son caster : un seul bouton (« Caster ce match » → « Configurer ma diffusion »), lien de chaîne obligatoire, mode d'antenne, antenne, rediff, « Ne plus caster » et BattleTag propre à un cast.
- `STAFF_ACTION_LOGS.md` — Gestes du staff sans trace (résultat validé, lancement forcé, hôte, diffusion, édition, seeding, fantômes, image) : une ligne anonyme au journal Discord, rien dans pm2.
- `CERTIFICATION_PROMPT.md` — Fiche tournoi : modale d'office invitant à certifier Discord et BattleTag (manager à qui il en manque un, joueur d'une équipe sans contact), tableau fait / ne fait pas, « Ne plus voir ».
- `MATCH_PLANNING.md` — Planification des matchs par l'arbitrage (`TO_PLAN`).
- `SCHEDULE_DEADLINE.md` — Date butoir de planification d'un match (défaut 21:00 Paris, deux jours après) : avis 24 h / 3 h aux meneurs, double forfait si passée sans horaire, confirmation d'office du planning à `min(date butoir, début − délai)`.
- `SCORE_EDIT_LOCK.md` — Verrouillage d'un score dès que la manche suivante porte une saisie, **y compris pour un admin**.
- `DOUBLE_FORFEIT.md` — Double forfait et ses cascades dans un arbre.
- `FORFEIT_CANCELLATION.md` — Annuler l'abandon d'un engagé (administrateur strict) : remis en lice, le match perdu par forfait reste perdu.
- `FINISHED_TOURNAMENT_RECONCILIATION.md` — Corriger un tournoi terminé : le classement se rejoue, le tournoi ne se rouvre pas.
- `SCORE_EDIT_DIALOG.md` — Dialogue d'arbitrage : « Enregistrer » (avancement) vs « Valider le résultat » (propagation).
- `PLAYER_SCORE_ENTRY.md` — Saisie, confirmation et contestation du score par un joueur ; forfait sur la manche.
- `SCORE_DISPUTE_LOCK.md` — Litige de score : saisie verrouillée pour les deux équipes jusqu'à l'arbitrage (arbitre qui joue : autres membres du staff avertis) ; score seul validé d'office après 2 h de silence (un `UPDATE` conditionnel), suspendu par un « Enregistrer » d'arbitrage.
- `MAP_SCORES.md` — Saisie du score map par map, seule saisie (arbitrage compris, code de replay facultatif pour lui), score du match dérivé dans le circuit existant.
- `DUEL_ARCADE.md` — Format Duel / Arcade : chaque carte au premier à N points (tournoi, remplaçable par tour puis carte par carte), contrôlé à chaque saisie de score, figé dès qu'un match concerné porte un score ; points affichés partout.
- `TOURNAMENT_PREVIEW.md` — Aperçu du plateau pendant les inscriptions (staff et cast), sans écriture.
- `SEEDING_ORDER.md` — Ordre de seeding aux flèches ↑ / ↓, figé au coup d'envoi.
- `RANDOM_SEEDING.md` — Option « Tirage au sort de l'ordre de départ » (décochée par défaut, modifiable jusqu'au coup d'envoi) : ordre tiré au sort (`crypto.randomInt`) à la clôture des inscriptions, aucun aperçu du premier tour avant le tirage, flèches retirées.
- `ENTRANT_REMOVAL.md` — Retrait d'un engagé, jusqu'au coup d'envoi seulement.
- `SELF_WITHDRAWAL.md` — Désinscription par le joueur (propriétaire/manager, ou lui-même en individuel) jusqu'au coup d'envoi : bouton saumon « Se désinscrire » de l'en-tête, `DELETE /api/tournaments/[id]/register`.
- `TOURNAMENT_EDITING.md` — Édition après création : fenêtres `FULL` / `RESTRICTED` / `LOCKED`.
- `EARLY_TOURNAMENT_LAUNCH.md` — Avancer le tournoi d'une étape : on ne fait jamais avancer une date, seulement la reculer.
- `ROUND_ROLLBACK.md` — Retour en arrière d'un stade, répétable, tous formats.
- `TOURNAMENT_DELETION.md` — Suppression définitive : seul contrôle sur `user.isAdmin`.
- `HIDDEN_TOURNAMENTS_SECTION.md` — Section « Tournois invisibles » de `/tournois`, réservée à `tournaments`.
- `TOURNAMENT_VISIBILITY_ACCESS.md` — Fiche d'un tournoi non publié : 404 hors permission `tournaments`.
- `BYE_FUNCTIONALITY.md` — Exemptions (byes) des effectifs non puissances de deux.
- `VARIABLE_SIZE_TOURNAMENTS.md` — Taille variable des arbres.
- `TOURNAMENT_SYNC_SCOPE.md` — Entretien de fond : seuls les tournois qui ont quelque chose à faire, une transaction par tournoi.
- `REALTIME_REFRESH.md` — Flux SSE, instantané commun + contexte du lecteur, paliers de fraîcheur, caches.

## Pages et interface des tournois

- `TOURNAMENT_HEADER.md` — En-tête de la fiche : outils du lecteur, identité, faits, actions.
- `TOURNAMENT_PAGE_PATH.md` — Arrivée, retour et confirmations de la fiche tournoi.
- `MATCH_PAGE.md` — Page d'un match (`/tournois/[id]/matchs/[matchId]`) : hôte, première map, arbitrage ou autogestion, paramètres de partie (section lue par tous, tous jeux), tous les streams et leurs casters ; BattleTag (contacts des équipes, casters, arbitre) en Overwatch seulement.
- `MATCH_PAGE_CONNECT.md` — Infos de connexion de la page du match (contacts des deux équipes, tag Discord certifié de l'arbitre désigné avec « Copier », BattleTag de l'arbitre « À ajouter en ami ») aux seules parties du match — joueurs, casters, arbitre désigné —, jamais à un arbitre sans rôle sur le match.
- `SHARE_EMBEDS.md` — Bouton « Partager » (lien public `/suivre/`) et aperçus riches d'un tournoi ou d'un match (image par langue, aucun pseudo, codes de replay publics D74).
- `SPECTATOR_VIEW.md` — Suivi d'un tournoi sans compte (`/suivre/tournois/[id]`) : redirections entre espaces, fiche commune, relecture réglée par la charge du serveur, prix des reconstructions (seau à jetons par réseau, copie périmée bornée).
- `ADMIN_CONFIRMATIONS.md` — Audit des gestes du staff qui défont quelque chose, et quand ils se font confirmer.
- `TOURNAMENT_PROGRESS.md` — Frise de progression, de masqué à terminé.
- `TOURNAMENT_LIST_CARDS.md` — Cartes de la liste `/tournois`.
- `TOURNAMENT_LIST_TOOLBAR.md` — Recherche, filtres et sections de `/tournois`.
- `TOURNOIS_LIST_EMPTY_LOOK.md` — `/tournois` vide ou presque : états vides (aucun tournoi, filtre, rien à venir) et voiles `.fabric` qui s'éteignent sur leurs bords (aussi `/equipes`, `/joueurs`).
- `MY_TOURNAMENTS_SECTION.md` — « Mes tournois » en tête de `/tournois`, sommaire.
- `TOURNAMENT_IMAGE.md` — Illustration ou logo d'un tournoi, cadrage au rendu.
- `TOURNAMENT_ENTRANT_LOGOS.md` — Logos des engagés, rendus par `EntrantName`.
- `TOURNAMENT_MATCH_CARD_STYLES.md` — Carte de match et fiche de tournoi sur les jetons.
- `MATCH_CARD_LAYOUT.md` — Carte de match lisible : engagés et score d'abord, zone d'état, une action principale + « Plus d'actions » (inventaire par public).
- `TOURNAMENT_RULES_SETTINGS.md` — Réglages d'un tournoi affichés sur sa page de règles.
- `RULES_PAGE_LAYOUT.md` — Mise en page des pages de règles `/regles/[slug]` ; teinte de chaque mode (carte, page, schémas).
- `BRACKET_SECTIONS.md` — Sections repliables de l'arbre.
- `BRACKET_SLOT_HEIGHT.md` — Hauteur des créneaux de l'arbre à élimination.
- `LANDING_ANIMATIONS.md` — Animations de l'accueil (apparition au défilement, décompte, éclats, reflet, pastille d'attente) sous la porte unique du régime de charge ; plan des lots de couleur suivants.
- `FEATURED_MATCH_LINK.md` — Match mis en avant sur l'accueil (choix, jamais « À planifier »), carrousel chronologique des matchs, et lien profond vers un match (`#match-<id>`).

## Authentification et comptes

- `AUTH_SYSTEM.md` — Sessions (cookies `__Host-` en production), portes d'entrée sans mot de passe, code Discord (8 caractères, HMAC, plafond du site, réponse uniforme), PKCE, secrets, provenance des écritures.
- `RATE_LIMITS.md` — Plafonds de débit : seau borné (éviction de la plus ancienne fenêtre), clés réseau (/64) ou compte, 429 `TOO_MANY_REQUESTS` + `Retry-After`, chaque nombre justifié.
- `OAUTH_PROVIDERS.md` — OAuth Google / Discord / Blizzard, une seule mécanique ; rattachement depuis le profil ; pastille « BattleTag vérifié » de la fiche.
- `BATTLETAG_ORIGIN.md` — Origine du BattleTag (`overwatch_battletag_typed`) : un BattleTag tapé gardé sous un Battle.net muet, jamais vérifié, champ ouvert.
- `DISCORD_VERIFICATION.md` — Certification du tag Discord, visibilité du tag.
- `DISCORD_CERTIFY_PROMPT.md` — Fenêtre qui propose la certification après une connexion Discord ou Blizzard, « Ne plus voir ».
- `DISCORD_DM_TEST.md` — « Tester mes MP » (`/profil`) : un message privé de test du bot vers son Discord rattaché, issue en notification (remis, MP fermés, hors du serveur, bot injoignable), modale « Certifier mon tag » sans tag certifié, 3 essais par heure.
- `SESSION_REVOCATION.md` — Fermer ses autres sessions.
- `SAFE_LOGIN_REDIRECT.md` — Destination d'après connexion : chemin du site seulement.
- `SECURITY_HEADERS_CSP.md` — En-têtes de sécurité et CSP en application (page cassée : lire `/api/csp-report`).
- `DEV_AUTH_BYPASS.md` — `DEV_AUTH_USER_ID`, en développement seulement.
- `PERMISSION_ROLES.md` — Rôles de plateforme cumulables et permissions `can(user, …)` ; un administrateur règle les siens depuis « Mon profil », sans se retirer `ADMIN`.
- `ADMIN_ROLE_IMPERSONATION.md` — « Incarner un rôle » : un administrateur réduit sa session aux rôles de plateforme choisis (aucun : vue joueur), 12 h au plus, bannière de retour sur toutes les pages.
- `PROFILE_SCREEN.md` — Écran « Mon profil ».
- `ACCOUNT_MENU.md` — Menu du compte, hauteur des barres de navigation.
- `ACCOUNT_DELETION.md` — Suppression d'un compte : demande réversible 30 jours (réactivation, départ des équipes, forfaits), puis effacement ou anonymisation.
- `ACCOUNT_SUSPENSION.md` — Suspension d'un compte.
- `USER_AVATAR_IMPORT.md` — Photos OAuth copiées chez nous, jamais relayées.
- `USER_AVATAR_DISPLAY.md` — `<UserAvatar>`, repli à initiale, `visibleAvatarUrl`.
- `PLAYER_ROSTER_STATUS.md` — Statut d'appartenance d'un joueur (`ROSTER`, `FREE_AGENT`, `UNAFFILIATED`) ; filtres « Free agents » / « Sans équipe » (rôles inertes, explication) et tri « Plus récents » de `/joueurs`.

## Équipes

- `TEAM_MANAGEMENT_PAGE.md` — Fiche d'équipe en mode gestion, invitations, rôles.
- `TEAM_MEMBERS_UX.md` — Membres d'une équipe : invitation en deux temps (pseudo, puis modale des rôles, aucun coché), « Mes rôles » (chaque membre choisit ses rôles de jeu), tableau de tous les rôles avec ce que chacun permet.
- `TEAM_TAG.md` — Sigle d'équipe unique, facultatif.
- `TEAM_DIRECTORY_LOGOS.md` — Logos dans l'annuaire `/equipes`.
- `TEAM_JOIN_REQUEST_NOTIFICATION.md` — Demande d'adhésion annoncée à la gestion sur Discord.
- `TEAM_INVITATION_NOTIFICATION.md` — Invitation d'équipe, reprise de fantôme proposée et propriété transférée annoncées au joueur (push et message privé Discord).
- `GHOST_TEAMS.md` — Équipes fantômes et inscription en lot.
- `ENTITY_LINKS.md` — Noms cliquables : `TeamLink`, `PlayerLink`, `EntrantLink`.

## Classements et statistiques

- `DEEP_STATS.md` — Statistiques approfondies des fiches équipe et joueur.
- `TEAM_RANKING_POINTS.md` — Points d'équipe : une seule source, `loadTeamRanking`.
- `ELO_RANKING.md` — Cote de type Elo, rejouée depuis les matchs.
- `RANKING_PAGE.md` — Page `/classement` (titre éditable, podium et effets de nom par marche, tableau, filtres par jeu, en-tête selon la session), règle d'ordre du classement et masquage des équipes sans match (filtre unique `isRankedTeam`).
- `PODIUM_TIERS.md` — Marches du podium (top 3 « Général ») sur chaque nom d'équipe et, adoucies, de ses membres, partout sur le site.
- `TOURNAMENT_PLACEMENT_POINTS.md` — Points de parcours selon le rang final.
- `STATS_PAGE.md` — Page `/frequentation` des partenaires : non référencée, blanche, graphiques Chart.js chargés à la demande.

## RGPD, légal et modération

- `RGPD_DATA_RIGHTS.md` — Données, consentement et droits des utilisateurs.
- `PRIVACY_CHANGES_CONSENT.md` — `PRIVACY_CHANGES` : annoncer tout changement de traitement.
- `PROCESSING_REGISTER.md` — Registre des traitements publié (`/rgpd/registre`).
- `RGPD_LOGS_AND_VISITS.md` — Journaux Discord et visites sans données nominatives.
- `CONNECTION_LOGS.md` — Journal des données de connexion (LCEN).
- `BACKUP_DATA_PROTECTION.md` — Sauvegardes chiffrées et journal des suppressions.
- `SITE_VISIT_STATS.md` — Fréquentation du site, empreintes salées.
- `AUDIENCE_MEASUREMENT.md` — Statistiques de fréquentation détaillées (T19) : mesure sans cookie, empreinte du jour, agrégats, 13 mois.
- `CONTENT_REPORTS.md` — Signalements, contestations, panneau de modération.
- `LOGO_QUARANTINE.md` — Quarantaine des images signalées.
- `BLOCKED_IMAGE_PHASH.md` — Empreinte perceptuelle (pHash) des avatars bloqués, à côté du SHA-256 (D17).
- `TERMS_OF_USE.md` — Conditions d'utilisation et leur acceptation.
- `LEGAL_PAGE.md` — Mentions légales, coordonnées protégées (`ProtectedContact`).
- `BOT_LEGAL_PAGES.md` — Pages légales bilingues du bot.
- `LEGAL_DATA_FILES.md` — Textes juridiques FR/EN écrits une fois (`frEn`), sans duplication Sonar.
- `LICENSE_SOURCE_CODE.md` — Licence AGPL et lien « Code source ».
- `UNTRUSTED_NAMES.md` — Noms saisis (`visibleText`) et textes vers Discord (`discordInline`, `discordQuote`).

## Interface et accessibilité

- `DESIGN_SYSTEM.md` — « Cyber minimal » : jetons, primitives `components/cyber/`.
- `BACKGROUND_NEON_REFRESH.md` — Fonds noirs à éclats bleutés, néon de navigation.
- `TYPOGRAPHY.md` — Polices hébergées, plancher de taille.
- `RESPONSIVE_TABLES.md` — Tableaux `.table-row` libellés par `data-label`.
- `WIDE_SCREEN_LAYOUT.md` — Annuaires élargis sur grand écran (`.page-wide`, `.controls`), colonnes du tableau /rgpd.
- `MODAL_DIALOGS.md` — Modales : portail, `useDialogBehavior`, `useBackdropDismiss`.
- `INFO_HINTS.md` — Textes explicatifs derrière le bouton « i » (`<InfoHint>`) : 1–2 phrases, information en couches, listes « qui le voit » partagées.
- `NUMBER_INPUT.md` — `<NumberInput>`.
- `DISCLOSURE.md` — Section repliable (`<Disclosure>`) : bouton dans le titre, repliée par défaut, choix gardé par lecteur (`localStorage`), sans écart d'hydratation.
- `CHECKBOX_STYLES.md` — Cases à cocher et radios.
- `TAP_SELECTION.md` — Sélection de texte au toucher, `data-tap-zone`.
- `IMAGE_CROP.md` — Recadrage manuel de toute image importée.
- `LOCAL_UPLOAD_URLS.md` — Une image servie vient du site (`localUploadUrl`).
- `CLIENT_POWER_MODES.md` — Régime de charge du navigateur, `--deco-anim-state`.
- `SYNC_MODE_BADGE.md` — Pastille « Mode prioritaire / standard / match / éco / veille / relecture » de la fiche tournoi.
- `ACCESSIBILITY_MENU.md` — Menu d'accessibilité et pauses.
- `ACCESSIBILITY_QUICK_WINS.md` — Lien d'évitement, titres, langue, page courante.
- `ACCESSIBILITY_LANDMARKS_FOCUS.md` — Repères des pages vitrine, focus des champs.
- `ACCESSIBILITY_FORM_ERRORS_STATEMENT.md` — Erreurs rattachées aux champs, déclaration d'accessibilité.
- `ACCESSIBILITY_SCROLL_AREA_FOCUS.md` — `<ScrollArea>` focalisable seulement quand elle défile.
- `ACCESSIBILITY_ARIA_AND_ENTITY_TITLES.md` — Rôles ARIA de la fiche tournoi, titres des fiches.
- `ACCESSIBILITY_RECRUITMENT_BANNER_LINK.md` — Lien « Voir » de la banderole de recrutement.
- `BUSY_BUTTONS.md` — Boutons pendant une requête : `aria-disabled` + `aria-busy`, garde synchrone.
- `ERROR_PAGES_AND_ANCHORS.md` — Pages d'erreur, ancres sous l'en-tête collant.
- `PUBLIC_NAVIGATION.md` — Menu burger et pied de page de la vitrine.
- `CARD_REORDERING.md` — Réordonnancement des cartes (bureau, association, partenaires).

## Vitrine

- `EDITABLE_SITE_COPY.md` — Textes éditables (`site-copy.ts`, `<EditableCopy>`), bilingues (anglais obligatoire) et rattrapage de l’anglais.
- `LANDING_HERO_FOLD.md` — Accueil en desktop : l'appel principal au premier écran ; bf-cache de `/` volontairement non restauré (`no-store`).
- `LANDING_MOBILE_LAYOUT.md` — Accueil en mobile.
- `LANDING_LEADERBOARD.md` — Classement de l'accueil.
- `TICKER_RESULTS.md` — Bandeau défilant : résultats habillés par camp (vainqueur `--teal-400` + « ✓ », perdant encre de défaite + « ✕ », forfait et nul neutres, score en avant, issue en texte masqué FR / EN), issue lue sur le résultat enregistré et calculée au chargement.
- `LANDING_CALENDAR_LINKS.md` — Événements de l'accueil cliquables.
- `LANDING_TOURNAMENT_BOARD.md` — Tableau des tournois de l'accueil.
- `ABOUT_PILLARS_MANAGEMENT.md` — Piliers de « L'association ».
- `ABOUT_STATS_MANAGEMENT.md` — Cartes chiffrées de « L'association ».
- `BUREAU_MANAGEMENT.md` — Gestion du bureau.
- `BENEVOLES_MANAGEMENT.md` — Gestion des bénévoles.
- `SPONSOR_MANAGEMENT.md` — Gestion des partenaires.
- `SPONSOR_LOGO_PROXY.md` — Logos de partenaires servis depuis notre origine.
- `SPONSOR_CARDS.md` — Cartes partenaires.
- `DISCORD_COMMUNITY.md` — Invitation Discord unique et compteur de membres.
- `RECRUITMENT.md` — Annonces de recrutement et statut d'importance ; « Ne plus afficher » de la modale d'arrivée (compte ou navigateur), réaffichable depuis « Mon profil ».
- `SEO.md` — `robots.txt`, sitemap, JSON-LD.
- `SHARE_METADATA.md` — Aperçu des liens partagés (image néon : halos, pastille d'état, logo ; une carte par page et par langue, podium de `/classement`, carte nominative d'une équipe).
- `WEB_APP_MANIFEST.md` — Manifeste, `minimal-ui`, écrans de lancement iOS.

## Bot, Discord et diffusion

- `BOT_INTEGRATION.md` — Appels app → bot, flux d'activité anonymisé.
- `TOURNAMENT_STAFF_MESSAGE.md` — Message du staff aux participants d'un tournoi (`/message-tournoi` ou bouton de la fiche) : catégories, nombres seuls, MP + push signés « le staff », plafond par staff et tournoi ; seul appel bot → site (`SITE_INTERNAL_TOKEN`).
- `GETI_INFO.md` — Annonces de recrutement Overwatch (GETI) : salons sources, analyse d'une annonce (`parseGetiPost` : rangs, rôles, région, plateforme, langues, disponibilités), dates relatives résolues depuis la publication, scrims passés masqués et fuseaux convertis à l'heure de Paris, filtre (`matchesGetiFilter`), décision bot → site ; récupération (routes `/api/internal/geti/*`, table `bg_geti_posts`, annonces directes et relais de GETI Bot, garde 7 jours pour les scrims et 14 pour le reste, purge horaire, `listGetiPosts`) ; page publique `/geti-info` (une adresse par catégorie, filtres dans l'adresse, pseudo à copier, étiquettes mises en avant, carte du serveur GETI, sélecteur de catégorie à icônes et compteurs, scrims par défaut, fenêtre « Publier » en deux options, aperçu de lien par catégorie) ; navigation (entrée en tête du menu burger, encart `GetiSpotlight` de l'accueil) ; alertes sur une recherche (`bg_geti_alerts`, routes `/api/geti/alerts`, sujet `GETI_ALERT`, push et message privé Discord, compte requis).
- `LOG_BATCHING.md` — Journal Discord par lots : 5 min de silence relancées par chaque ligne, envoi immédiat à 5 lignes, un message par lot (salon, tournoi, catégorie de geste ; `kind` log ou alert sur chaque appel) ; arrêt propre qui vide les lots.
- `BOT_DM_LANGUAGE.md` — Langue des messages privés Discord : celle du compte, sinon un message bilingue (FR puis EN) ; salons en français.
- `BOT_PAGE.md` — Pages `/bot` et `/bot/docs`.
- `BOT_FEATURES_NEEDED.md` — Fonctionnalités à développer côté bot.
- `DISCORD_NOTIFICATIONS.md` — Rappels de match (H-24, H-10 avec le check-in), programme d'arbitrage, annonce d'un horaire posé, changé ou retiré (joueurs, arbitres, journal), interrupteur des messages privés de match (`/profil`) et signalement d'un problème.
- `BOT_ACTIVITY_LOG.md` — Journal d'activité : une ligne par fait accompli.
- `REFEREE_ALERTS.md` — Alertes au rôle arbitre.
- `PUSH_NOTIFICATIONS.md` — Notifications push, registre `PUSH_TOPICS`, `notifyUsers` / `notifyStaff`.
- `CAST_PLANNING.md` — Planning des casts, prods et arbitres (`/planning`) : disponibilités et préférences par créneau et par rôle, calcul par lot (provisoire puis confirmé, choix manuels verrouillés, charge répartie, pas de chevauchement), niveaux de couverture, deux casters au plus par créneau (le second en renfort), casters et prod confirmés placés sur un match sans cast, tournoi sans planification = une entrée, conservation 90 jours ; matchs passés et « calcul et confirmation » repliés par défaut, nom du tour de la fiche sur les cartes ; notifications (récapitulatif des nouvelles entrées, affectation, désistement, place à pourvoir, caster autonome réglé par le staff) et désistement avec remplacement automatique ; casters et prods invités (hors planning, case « Invité » de la fiche).
- `LIVE_STREAMS.md` — Diffusion en direct, vocabulaire « En cours » / « En direct », annonce des lives sur Discord (#live, un message par soirée, `@everyone` pour la chaîne officielle, rôle StreamViewer sinon).
- `MATCH_START_DATES.md` — Dates de début des matchs (saisie jour/mois/quart d'heure, mois courant et 21:00 par défaut, année déduite).
- `MATCH_REPLAYS.md` — Rediff YouTube d'un match terminé ; pose, changement ou retrait au journal d'arbitrage avec le lien (auteur dans pm2).

## Infra et outillage

- `DEVDOC.md` — Documentation développeur `/devdoc` (permission `dev`, rôle `DEV`) : Markdown du site et du bot relus à chaud par liste blanche, arborescence, recherche, liens entre documents réécrits.
- `MIGRATION_LOCK.md` — Migrations sous verrou nommé.
- `DB_PERFORMANCE.md` — Performance des requêtes de la base : méthode de mesure (build de production, données ×10, `performance_schema`), avant/après par route, rafales de tables temporaires (tâches de nuit, tournoi), réécritures contrôlées par le seed, règles pour une nouvelle requête.
- `VERSIONING.md` — Bump, tag et release automatiques à la fusion.
- `NODE_RUNTIME.md` — Node.js 24 LTS partout (engines, `@types/node`, CI, serveur NodeSource) : où la version est fixée, test de cohérence, passage et retour arrière du serveur.
- `CI.md` — CI GitHub Actions : jobs joués selon les fichiers modifiés, caches (node_modules, ESLint, Next, Jest, Chromium) remplis depuis `main`, tests répartis sur deux machines.
- `DEPENDENCY_RISKS.md` — Avis npm audit restants (`braces`, `deepmerge`), surcharges (`uri-js`, `sprintf-js`) et règle du lockfile Windows.
- `I18N.md` — Site bilingue : réécriture `/en` du middleware, liste blanche des routes traduites, `next-intl` sans routage, `LocaleLink`, sélecteur, `hreflang`/sitemap, garde-fous, glossaire ; textes de la fiche tournoi chargés par morceau (EF-17).
- `I18N_MIGRATION_PLAN.md` — Site bilingue FR/EN (`/en/...`) : mesure, choix technique, lots et décisions prises (lots 0 à 8 livrés).
