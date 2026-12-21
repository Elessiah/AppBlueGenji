import type { MatchMapResult } from "./match-maps";
import type { EnduranceRoundCell } from "./bg-survie/replay";
import type { EnduranceStatus } from "./bg-survie/standings";
import type { AccountSuspensionView } from "./account-suspension";
import type { ConnectionMethod } from "./account-connections";
import type { MatchFormat } from "./match-format";
import type { MatchLiveTrigger } from "./live-streams";
import type { CastBlock } from "./match-launch";
import type { MatchVoiceInfo } from "./match-voice";
import type { CertificationPrompt } from "./certification-prompt";
import type { ParticipantType } from "./participants";
import type { TournamentMapRules } from "./round-maps";
import type { DisplayScore } from "./map-points";
import type {
  RegistrationFilterError,
  RegistrationFilters,
} from "./registration-filters";
import type { PlatformRole } from "./permissions";
import type { Locale } from "./locales";
import type { TournamentPreview } from "./tournament-preview";
import type { TournamentImage } from "./tournament-image";
import type { DeepStats, TeamRankingPosition } from "./stats";

export type TournamentFormat =
  | "SINGLE"
  | "DOUBLE"
  | "SWISS"
  | "SURVIVAL"
  | "MULTI"
  /** « BlueGenji Survie » : endurance puis play-offs à 8 (`docs/features/BG_SURVIE_MODE.md`). */
  | "BG_SURVIE";

/** `GROUPS` (poules, `docs/features/GROUP_STAGE.md`) : format de phase seulement, jamais de tournoi. */
export type PhaseFormat = "SINGLE" | "DOUBLE" | "SWISS" | "SURVIVAL" | "GROUPS";
export type PhaseQualifierMode = "COUNT" | "PERCENT";
export type PhaseState = "PENDING" | "RUNNING" | "FINISHED" | "SKIPPED";

export type TournamentPhase = {
  id: number;
  position: number;
  name: string | null;
  format: PhaseFormat;
  qualifierMode: PhaseQualifierMode;
  qualifierValue: number;
  hasThirdPlaceMatch: boolean;
  swissTotalRounds: number | null;
  survivalRoundsBeforeFirstCut: number | null;
  survivalRoundsPerCut: number | null;
  /** Poules demandées ; le nombre réel se déduit de l'effectif (`resolveGroupCount`). */
  groupCount?: number | null;
  /** Qualifiées **par poule**. */
  groupQualifiers?: number | null;
  /** Format de match propre à la phase ; absent = celui du tournoi, égalités fermées. */
  matchFormat?: MatchFormat | null;
  /** Dernière phase à élimination : format de la seule finale. */
  finalFormat?: MatchFormat | null;
  state: PhaseState;
  entrants: number | null;
  qualifiers: number | null;
  maxRounds: number | null;
  startedAt: string | null;
  finishedAt: string | null;
};

export type TournamentPhaseStanding = {
  teamId: number;
  teamName: string;
  logoUrl: string | null;
  seed: number;
  rank: number | null;
  qualified: boolean;
  /** Phase de poules : poule de l'engagé (0 = A), `null` pour les autres formats. */
  groupIndex?: number | null;
  /** Phase de poules : l'engagé a abandonné. */
  forfeited?: boolean;
};

export type SurvivalStandingRow = {
  teamId: number;
  teamName: string;
  logoUrl: string | null;
  seed: number;
  wins: number;
  losses: number;
  status: "ACTIVE" | "ELIMINATED" | "FORFEIT";
  eliminatedRound: number | null;
  rank: number;
};

export type SurvivalMeta = {
  /** Manches jouées avant la première coupe. */
  roundsBeforeFirstCut: number;
  /** Manches entre deux coupes suivantes. */
  roundsPerCut: number;
  currentRound: number;
  /**
   * Nombre de rounds de barrage d'équilibrage joués (0 ou 1). Un barrage précède
   * le premier round complet quand les inscriptions sont en nombre impair ; il
   * ne compte pas dans la cadence des coupes.
   */
  barrageRounds: number;
  standings: SurvivalStandingRow[];
  /**
   * Engagés `FORFEIT` dont l'abandon s'annule encore (aucune manche postérieure
   * saisie) : sans eux, « Annuler l'abandon » laisse place à « 🔒 ».
   */
  cancellableForfeitTeamIds: number[];
};

/** Ligne du classement d'endurance (mode « BlueGenji Survie »). */
export type EnduranceStandingRow = {
  teamId: number;
  teamName: string;
  logoUrl: string | null;
  /** Rang de départ, fixé par l'ordre de seeding. */
  seed: number;
  /** Capital d'endurance restant. */
  points: number;
  wins: number;
  losses: number;
  /** Manches closes sans vainqueur (map nulle). */
  draws: number;
  status: EnduranceStatus;
  eliminatedRound: number | null;
  rank: number;
  /**
   * Capital manche par manche, aligné sur `EnduranceMeta.rounds` — la lecture
   * « feuille de calcul » du mode. Une équipe déclarée forfait y porte « FF »
   * sur la manche de sa sortie et sur toutes les suivantes.
   */
  rounds: EnduranceRoundCell[];
  /**
   * Points retirés par pénalité d'arbitrage, cumulés — `0` si l'engagé n'a
   * jamais été sanctionné. C'est la **baisse réelle** du capital : une sanction
   * visant une équipe déjà sortie n'ampute rien, et une sanction plus lourde
   * que le capital n'en retire que ce qu'il restait.
   */
  penaltyPoints: number;
};

/**
 * Pénalité d'endurance telle qu'elle s'affiche (`lib/shared/endurance-penalty.ts`).
 *
 * Le motif et l'auteur ne sont pas décoratifs : une sanction se conteste, et
 * « −3 » sans un mot ni un nom n'est adressable à personne.
 */
export type EndurancePenaltyRow = {
  id: number;
  teamId: number;
  teamName: string;
  /** Manche à laquelle la sanction a été prononcée. */
  round: number;
  /** Points retirés. */
  points: number;
  reason: string;
  /** Arbitre qui l'a prononcée, `null` si son compte a été supprimé. */
  authorPseudo: string | null;
  createdAt: string | null;
  /**
   * La sanction peut-elle encore être retirée ?
   *
   * Faux dès qu'une manche **postérieure** porte une saisie : lui rendre ses
   * points remettrait alors en lice une équipe qui n'a pas joué les manches
   * écoulées depuis, et le moteur ne réapparie que la manche courante. C'est la
   * règle de `lib/shared/match-lock.ts`, décidée par le serveur — le drapeau
   * n'existe que pour ne pas proposer un bouton voué au refus.
   */
  removable: boolean;
};

export type EnduranceMeta = {
  /** Capital de départ (défaut 9). */
  startPoints: number;
  /** Points gagnés par map gagnée. */
  winDelta: number;
  /** Points perdus par map perdue. */
  lossDelta: number;
  /**
   * Maps portées au vainqueur d'un forfait : le score plein du format du
   * tournoi (FT3 → 3), 1 en saisie libre.
   */
  forfeitMaps: number;
  /** Effectif de la phase éliminatoire (8 par le règlement). */
  playoffSize: number;
  /**
   * Plafond de manches qualificatives, `null` s'il n'y en a pas — la phase
   * s'arrête alors sur le seul effectif.
   */
  maxRounds: number | null;
  /**
   * Sortie « hors course » anticipée activée (option du tournoi, décochée par
   * défaut) — sans effet sans plafond de manches.
   */
  earlyExit: boolean;
  /** Dernière manche générée en phase qualificative. */
  currentRound: number;
  /** Vrai dès que l'arbre des play-offs a été construit. */
  playoffsStarted: boolean;
  /** Manches qualificatives jouées, dans l'ordre : colonnes du tableau. */
  rounds: number[];
  /**
   * Pénalités infligées, de la plus ancienne manche à la plus récente. Vide
   * dans l'immense majorité des tournois : une sanction reste l'exception.
   */
  penalties: EndurancePenaltyRow[];
  standings: EnduranceStandingRow[];
  /**
   * Engagés `FORFEIT` dont l'abandon s'annule encore (aucune manche postérieure
   * saisie) : sans eux, « Annuler l'abandon » laisse place à « 🔒 ».
   */
  cancellableForfeitTeamIds: number[];
};

export type SwissTiebreaker = "buchholz" | "sonneborn-berger" | "opponent-mwp" | "head-to-head";

export type SwissStandingRow = {
  teamId: number;
  teamName: string;
  logoUrl: string | null;
  /** Seed initial (1 = meilleure équipe au classement du site). */
  seed: number;
  points: number;
  wins: number;
  draws: number;
  losses: number;
  /** Victoires d'office reçues (effectif impair). */
  byes: number;
  /** Départage principal : somme des points des adversaires rencontrés. */
  buchholz: number;
  status: "ACTIVE" | "FORFEIT";
  rank: number;
};

export type SwissMeta = {
  /** Nombre de rondes prévues, fixé au lancement. */
  totalRounds: number;
  currentRound: number;
  pointsForWin: number;
  pointsForDraw: number;
  pointsForLoss: number;
  pointsForBye: number;
  /** Ordre des départages appliqués à points égaux. */
  tiebreakers: SwissTiebreaker[];
  standings: SwissStandingRow[];
  /**
   * Engagés `FORFEIT` dont l'abandon s'annule encore (aucune manche postérieure
   * saisie) : sans eux, « Annuler l'abandon » laisse place à « 🔒 ».
   */
  cancellableForfeitTeamIds: number[];
};

export type TournamentState = "UPCOMING" | "REGISTRATION" | "RUNNING" | "FINISHED";

export type TournamentGame = "OW" | "MR";

export type BracketType = "UPPER" | "LOWER" | "GRAND" | "THIRD_PLACE" | "GROUP_TIEBREAK";

export type MatchStatus = "PENDING" | "READY" | "AWAITING_CONFIRMATION" | "COMPLETED";

export type TeamRole =
  | "COACH"
  | "TANK"
  | "DPS"
  | "HEAL"
  | "CAPITAINE"
  | "MANAGER"
  | "OWNER";

/**
 * Réglages de confidentialité d'un profil.
 *
 * Le **pseudo n'y figure pas** : c'est l'identité de base du joueur sur la
 * plateforme (brackets, rosters, feuilles de match), il reste toujours visible.
 * Seules les données de contact et d'état civil peuvent être masquées.
 */
export type VisibilitySettings = {
  avatar: boolean;
  overwatch: boolean;
  marvel: boolean;
  major: boolean;
  /**
   * Tag Discord visible des autres joueurs connectés. **Seulement s'il est
   * certifié** : le réglage ne publie jamais un tag que personne n'a prouvé
   * (`canViewDiscordTag`). Indépendant de la certification, qui ouvre le tag à
   * l'organisation et pas aux joueurs.
   */
  discord: boolean;
};

// eslint-disable-next-line sonarjs/redundant-type-aliases -- voir le NOSONAR ci-dessous
export type PlayerRole = TeamRole; // NOSONAR typescript:S6564 — alias de domaine (rôle vu depuis le joueur), importé par plusieurs modules

export type PublicUserProfile = {
  id: number;
  pseudo: string;
  avatarUrl: string | null;
  overwatchBattletag: string | null;
  marvelRivalsTag: string | null;
  isAdult: boolean | null;
  visibility: VisibilitySettings;
  /**
   * Ouvert au recrutement : le joueur accepte d'être démarché par les équipes.
   * À `false`, il n'apparaît plus dans le filtre « Free agents » de `/joueurs`
   * même s'il n'a pas d'équipe.
   */
  openToRecruitment: boolean;
  createdAt: string;
  /**
   * Tag Discord, **filtré à la sortie** par `visibleDiscordTag`
   * (`lib/shared/discord-identity.ts`) : le propriétaire du compte, les
   * administrateurs si le tag est certifié, l'arbitrage si le joueur est en plus
   * engagé dans un tournoi vivant, tout joueur connecté si le titulaire l'a
   * rendu visible (`visibility.discord`). `null` partout ailleurs.
   */
  discordPseudo?: string | null;
  /**
   * Le tag a-t-il été prouvé par son titulaire ?
   *
   * **Ne suit pas `discordPseudo`**, et c'est délibéré : le tag dit *comment*
   * joindre le joueur (coordonnée, filtrée), la certification dit seulement
   * *qu'il est joignable* par l'organisation — un fait qui ne nomme personne.
   * D'où « Masqué ✅ » sur une fiche dont le tag est filtré, et la possibilité
   * pour un capitaine de voir qui de son roster remplit la condition
   * d'inscription. Voir `canSeeDiscordVerification`.
   */
  discordVerified?: boolean;
  /**
   * Le BattleTag a-t-il été prouvé par un compte Battle.net rattaché ?
   *
   * Comme `discordVerified`, **ne suit pas `overwatchBattletag`** : masqué, le
   * tag est effacé de la fiche mais la pastille reste (« Masqué ✅ »). Voir
   * `canSeeBattletagVerification`.
   */
  battletagVerified?: boolean;
  /** Profil du lecteur seulement : le BattleTag enregistré vient de Blizzard (verrou du champ). */
  battletagFromBlizzard?: boolean;
  // Enriched fields for /joueurs listing
  /**
   * Compte anonymisé (`bg_users.is_deleted`).
   *
   * Rendu par `listPlayers`, dont l'annuaire masque ces lignes **par défaut**
   * derrière un bouton discret — la ligne restant nécessaire à qui remonte un
   * ancien match —, et par `getFullProfile`, dont la fiche doit **annoncer** le
   * compte supprimé : son pseudo d'emprunt (`lib/shared/anonymous-pseudos.ts`)
   * ne le trahit que par sa forme, pour qui la connaît.
   *
   * Absent de `getUserById`, qui ne filtre pas `is_deleted`.
   */
  isDeleted?: boolean;
  team?: {
    id: number;
    name: string;
    colorIndex: number;
  } | null;
  roles?: PlayerRole[];
  games?: ("OW" | "MR")[];
  tournamentsCount?: number;
  wins?: number;
  losses?: number;
};

/**
 * Ligne de l'annuaire `/joueurs` (`listPlayers`, `GET /api/players`).
 *
 * Un compte supprimé n'y porte **ni identifiant ni date de création** (décision
 * 11) : l'identifiant est l'adresse de sa fiche (`/joueurs/<id>`), qu'un ancien
 * lien suffisait à rapprocher de la ligne anonymisée, et la date à la seconde
 * l'aurait rapprochée d'un compte connu. Sa carte n'ouvre donc aucune fiche,
 * et le tri « Plus récents » le range en fin de liste. La fiche elle-même
 * (`/joueurs/<id>`) reste servie à qui en garde l'adresse : l'annuaire seul
 * cesse de la donner.
 */
export type DirectoryPlayer = Omit<PublicUserProfile, "id" | "createdAt" | "isDeleted"> &
  ({ isDeleted: false; id: number; createdAt: string } | { isDeleted: true; id: null; createdAt: null });

export type TeamListItem = {
  id: number;
  name: string;
  /**
   * Sigle de l'équipe (2 à 4 caractères alphanumériques, majuscules), unique
   * sur tout le site. `null` tant que l'équipe n'en a pas choisi : l'affichage
   * retombe alors sur les initiales du nom (`displayTeamTag`).
   */
  tag: string | null;
  logoUrl: string | null;
  membersCount: number;
  createdAt: string;
  /**
   * Place au classement du site (`/classement`) ; `null` pour une équipe sans
   * match compté, masquée du classement (`isRankedTeam`) — elle reste à
   * l'annuaire, sans rang.
   */
  rank: number | null;
  points: number;
  wins: number;
  losses: number;
  /** Matchs nuls comptés (`TeamRankingRow.draws`) : une équipe classée sur un seul nul a un bilan. */
  draws: number;
  form: ("w" | "l" | "d")[];
  games: ("OW" | "MR")[];
  rosterPreview: { userId: number; pseudo: string; avatarUrl: string | null }[];
  region: string | null;
  /** Équipe fantôme : créée par le staff, sans joueur rattaché. */
  isGhost: boolean;
};

export type TeamMember = {
  membershipId: number;
  userId: number;
  pseudo: string;
  avatarUrl: string | null;
  roles: TeamRole[];
  joinedAt: string;
  /**
   * Compte anonymisé : l'anonymisation ne détache pas de l'équipe. Il reste au
   * roster (l'historique en dépend), mais ne peut plus recevoir la propriété.
   */
  isDeleted: boolean;
};

export type TeamHistoryRow = {
  tournamentId: number;
  tournamentName: string;
  state: TournamentState;
  finalRank: number | null;
  wins: number;
  losses: number;
  playedAt: string;
};

/**
 * D'où vient l'ordre qui décidera du tirage — la même distinction que la colonne
 * `bg_tournaments.manual_seeding` :
 *
 * - `MANUAL` — ordre fixé à la main par le staff, il fait autorité partout ;
 * - `RANKING` — classement du site (survie, ronde suisse, BG Survie, multi-phases) ;
 * - `REGISTRATION` — ordre d'arrivée des inscriptions (formats à plateau) ;
 * - `RANDOM` — tirage au sort à la clôture des inscriptions (`random_seeding`),
 *   prioritaire sur tout le reste.
 *
 * La règle qui le calcule vit dans `lib/shared/seeding.ts` ; le type est ici
 * parce que l'instantané du tournoi le transporte.
 */
export type SeedingSource = "MANUAL" | "RANKING" | "REGISTRATION" | "RANDOM";

export type TournamentCard = {
  id: number;
  name: string;
  description: string | null;
  format: TournamentFormat;
  game: TournamentGame;
  /** `SOLO` = tournoi individuel : les joueurs s'inscrivent sans équipe. */
  participantType: ParticipantType;
  maxTeams: number;
  registeredTeams: number;
  state: TournamentState;
  startVisibilityAt: string;
  registrationOpenAt: string;
  registrationCloseAt: string;
  startAt: string;
  hasThirdPlaceMatch: boolean;
  /** Mode Survie : nombre de rounds joués avant la première coupe. */
  survivalRoundsBeforeFirstCut: number | null;
  /** Mode Survie : nombre de rounds joués entre les coupes suivantes. */
  survivalRoundsPerCut: number | null;
  /** Phases du tournoi multi-mode (null pour les tournois mono-mode). */
  phases: TournamentPhase[] | null;
  /**
   * Format des matchs (BO5, FT3…) appliqué à la saisie des scores. `null` =
   * score libre, comme les tournois créés avant cette fonctionnalité.
   */
  matchFormat: MatchFormat | null;
  /**
   * « BlueGenji Survie » : format de l'**arbre final**, quand il diffère de
   * celui de la qualification. `null` = celui du tournoi, égalités fermées.
   *
   * Le mode est le seul à en jouer deux : sa qualification peut clore un match
   * sans vainqueur (map nulle), pas son élimination directe. Voir
   * `tournamentMatchFormat` (`lib/shared/bg-survie/rounds.ts`), qui tranche pour les
   * deux côtés.
   */
  endurancePlayoffFormat: MatchFormat | null;
  /**
   * Conditions d'inscription (`lib/shared/registration-filters.ts`) : effectif
   * minimal, exigence de tag Discord certifié et de compte Blizzard rattaché.
   *
   * Sur la carte, donc **publiques** : ce sont des conditions d'accès, elles
   * doivent se lire avant de tenter une inscription, et non se découvrir dans un
   * refus. Les équipes fantômes n'y sont pas soumises.
   */
  registrationFilters: RegistrationFilters;
  /**
   * Matchs planifiés par l'arbitrage (`lib/shared/match-planning.ts`) : un
   * match sans horaire est « à planifier » plutôt qu'en lancement. Public,
   * comme les conditions d'inscription : c'est une règle du tournoi que les
   * engagés doivent connaître.
   */
  refereeScheduling: boolean;
  /**
   * Phase de lancement des matchs (`docs/features/MATCH_LAUNCH.md`) : allumée,
   * un match jouable attend les « Prêt » de ses parties ; éteinte (le défaut),
   * il part dès son heure. Public : c'est une règle du tournoi.
   */
  launchPhase: boolean;
  /**
   * Format Duel / Arcade (`docs/features/DUEL_ARCADE.md`) : chaque carte se
   * gagne au premier à N points (N ici, remplaçable par tour —
   * `mapRules.pointTargets`). `null` / absent : format éteint. Public : c'est
   * une règle du tournoi.
   */
  mapPointTarget?: number | null;
  /**
   * Salons vocaux d'équipe (`docs/features/MATCH_VOICE.md`) : allumée, le bot
   * crée un salon par équipe un quart d'heure avant chaque match et le
   * lancement attend qu'ils soient pleins. Éteinte par défaut ; publique.
   */
  teamVoiceChannels: boolean;
  /**
   * Check-in des matchs (`docs/features/MATCH_CHECK_IN_SETTING.md`) : éteint,
   * ni check-in à H-15 ni rappel 10 h. Allumé par défaut ; modifiable à tout
   * moment jusqu'à la clôture.
   */
  matchCheckIn: boolean;
  /**
   * Tirage au sort de l'ordre de départ à la clôture des inscriptions
   * (`docs/features/RANDOM_SEEDING.md`). Éteint par défaut ; modifiable jusqu'au
   * coup d'envoi. Public : c'est une règle du tournoi.
   */
  randomSeeding: boolean;
  /** Instant du dernier tirage (`randomDrawStatus` dit s'il vaut encore). */
  randomSeedingDrawnAt: string | null;
  /**
   * Chaîne officielle du tournoi (Twitch, YouTube, Kick). `null` = pas de
   * diffusion annoncée. Les matchs n'en héritent jamais (`lib/shared/live-streams.ts`).
   */
  liveUrl: string | null;
  /**
   * Illustration ou logo du tournoi, **facultatif** (`null` = aucune image).
   * Toujours un fichier du site ; le cadrage (mode, point focal) voyage avec
   * lui — voir `lib/shared/tournament-image.ts`.
   */
  image: TournamentImage | null;
  /**
   * Instant de clôture (`bg_tournaments.finished_at`), `null` tant que le
   * tournoi n'est pas terminé. Distinct de `startAt` : une carte « terminé »
   * datait sinon la fin d'un tournoi par son coup d'envoi.
   */
  finishedAt: string | null;
  /**
   * Vainqueur d'un tournoi **terminé** — l'unique engagé classé premier
   * (`pickChampion`, `lib/shared/tournament-card-summary.ts`). `null` hors
   * `FINISHED`, et aussi quand le classement final n'en désigne pas un seul
   * (finale en double forfait, ex æquo).
   */
  champion: TournamentChampion | null;
  /**
   * Avancement interne d'un tournoi **en cours**, de 0 à 1 : la mesure de
   * `computeRunningRatio` (`lib/shared/tournament-progress.ts`), propre à
   * chaque famille de formats. `null` hors `RUNNING`, ou quand rien ne permet
   * encore de situer le déroulement.
   *
   * Dans la liste, il suit la durée de vie du cache (15 s) et non chaque
   * score : un score ne vide pas les listes, par choix (`notifications.ts`).
   */
  runningProgress: number | null;
};

/** Vainqueur annoncé sur la carte d'un tournoi terminé. */
export type TournamentChampion = {
  teamId: number;
  /** Nom de l'engagé : une équipe, ou le pseudo d'un joueur en individuel. */
  name: string;
};

export type TournamentBuckets = {
  upcoming: TournamentCard[];
  registration: TournamentCard[];
  running: TournamentCard[];
  finished: TournamentCard[];
  /**
   * Présent **seulement** quand `finished` est tronqué aux plus récents
   * (`FINISHED_TOURNAMENTS_LIST_LIMIT`, liste publique mutualisée) : le
   * nombre de tournois terminés qu'elle aurait portés en entier, en tout et
   * par jeu. Absent, `finished` est complet.
   */
  finishedTotals?: FinishedTournamentTotals;
};

/** Décompte des tournois terminés d'une liste dont le panier est tronqué. */
export type FinishedTournamentTotals = {
  all: number;
  byGame: Record<TournamentGame, number>;
};

/**
 * Score **proposé** par une engagée, en attente de l'autre (cycle de report,
 * `lib/shared/player-score-report.ts`). Toujours dans l'orientation du plateau
 * — équipe 1, équipe 2 —, quelle que soit l'engagée qui l'a proposé : c'est
 * ainsi que la carte les affiche, et la conversion depuis le « mon score /
 * score adverse » stocké n'est écrite qu'une fois, à la sérialisation.
 */
export type MatchScoreReport = {
  team1Score: number;
  team2Score: number;
  reportedAt: string;
  /**
   * Détail map par map de la proposition (`docs/features/MAP_SCORES.md`),
   * orientation du plateau ; vide dans l'instantané diffusé, rempli par le
   * contexte du lecteur (`matchProposals`).
   */
  maps: MatchMapResult[];
};

/**
 * Un stream d'un match : son lien (`null` = pas encore de lien public).
 * `staff` : le stream du match, dont la configuration du direct règle le lien ;
 * sinon, un stream qu'un caster a ouvert.
 */
export type MatchStream = {
  id: number;
  liveUrl: string | null;
  staff: boolean;
};

/** Un caster d'un match : pseudo public, stream rejoint, « Prêt » propre. */
export type MatchCaster = {
  userId: number;
  pseudo: string;
  /** Stream que ce caster tient (`MatchStream.id`), seul ou avec d'autres. */
  streamId: number;
  ready: boolean;
};

export type BracketMatch = {
  id: number;
  tournamentId: number;
  bracket: BracketType;
  roundNumber: number;
  matchNumber: number;
  status: MatchStatus;
  team1Id: number | null;
  team2Id: number | null;
  team1Name: string | null;
  team2Name: string | null;
  team1Placeholder: string | null;
  team2Placeholder: string | null;
  team1Score: number | null;
  team2Score: number | null;
  winnerTeamId: number | null;
  loserTeamId: number | null;
  forfeitTeamId: number | null;
  /**
   * Les **deux** engagées ont déclaré forfait : la rencontre est close sans
   * vainqueur, sans perdant désigné et sans score, et compte comme une défaite
   * pour chacune (`lib/shared/double-forfeit.ts`). Exclusif de `forfeitTeamId`,
   * qui ne nomme qu'une équipe.
   */
  doubleForfeit: boolean;
  nextWinnerMatchId: number | null;
  nextWinnerSlot: number | null;
  nextLoserMatchId: number | null;
  nextLoserSlot: number | null;
  scoreDeadlineAt: string | null;
  /**
   * Report seul dont la validation d'office est **suspendue** par un
   * « Enregistrer » de l'arbitrage (`docs/features/SCORE_DISPUTE_LOCK.md`) :
   * l'écran le dit au lieu de l'heure de `scoreDeadlineAt`.
   */
  scoreAutoValidationPaused: boolean;
  /** Proposition de score de l'équipe 1 en attente ; `null` = aucune. */
  team1Report: MatchScoreReport | null;
  /** Proposition de score de l'équipe 2 en attente ; `null` = aucune. */
  team2Report: MatchScoreReport | null;
  /**
   * Détail map par map du résultat **retenu** (`docs/features/MAP_SCORES.md`) :
   * code de replay (vide quand l'arbitrage s'en est passé) et score de chaque
   * map. Vide pour un forfait ou une exemption, et tant qu'aucun score n'est
   * posé.
   */
  maps: MatchMapResult[];
  /**
   * Format Duel / Arcade : points qui gagnent une carte de **ce** match (celui
   * du tour, sinon du tournoi — `effectiveMapPointTarget`). `null` / absent :
   * format éteint. Dans l'instantané commun, servi par les deux portes.
   */
  mapPointTarget?: number | null;
  /**
   * Format Duel / Arcade réglé **carte par carte** sur le tour
   * (`mapRules.mapPointTargets`) : N effectif de chaque carte réglée, carte 1 en
   * tête (une carte au-delà suit `mapPointTarget` — `mapPointTargetAt`). Absent
   * quand aucune carte n'a de réglage propre. Servi par les deux portes.
   */
  mapPointTargets?: number[] | null;
  /**
   * Match joué sur une seule carte (BO1 / FT1) : score de cette carte (5–3),
   * que l'arbre et la carte du match montrent au lieu de 1–0
   * (`singleMapDisplayScore`). `null` / absent : le score du match. Affichage
   * seul — les classements comptent `team1Score` / `team2Score`.
   */
  displayScore?: DisplayScore | null;
  updatedAt: string;
  /** ID de la phase du tournoi (0 pour un tournoi sans phases). */
  phaseId: number;
  /** Position de la manche au sein de la phase (null pour les tournois sans phases). */
  phasePosition: number | null;
  /**
   * Date de début programmée du match (ISO), fixée par le staff `tournaments` ;
   * `null` = aucun horaire annoncé. Purement descriptive côté moteur — elle
   * n'avance ni ne bloque le match — mais elle déclenche l'antenne des matchs
   * castés en mode `START_TIME` (`lib/shared/match-schedule.ts`).
   */
  startAt: string | null;
  /**
   * Date butoir de planification (ISO) : les engagées doivent s'accorder sur
   * un horaire avant elle, sans quoi le match est clos en double forfait
   * (`docs/features/SCHEDULE_DEADLINE.md`). `null` = aucune.
   */
  scheduleDeadlineAt: string | null;
  /** Mode de passage à l'antenne ; `null` = match non casté. */
  liveTrigger: MatchLiveTrigger | null;
  /**
   * Le caster qui a posé ce mode et en reste maître (`lib/shared/live-trigger-owner.ts`) :
   * son identifiant, déjà public parmi `casters` ; `null` (ou absent) quand le mode
   * est sans maître — posé par qui ne le caste pas (staff, arbitre), ou son caster parti.
   */
  liveTriggerCasterId?: number | null;
  /**
   * Le match porte-t-il le vrai lien de l'organisation (posé dans « Diffusion
   * officielle », case « lien de l'organisation » cochée) ? Alors un caster
   * qui n'en est pas le maître ne change pas son mode d'antenne
   * (`organisationModeLocked`). Absent = non.
   */
  officialBroadcastLink?: boolean;
  /**
   * **Premier** lien de diffusion du match (le stream le plus ancien qui en a
   * un) — celui des vues compactes ; `null` = casté sans lien public. Tous les
   * liens sont dans `streams`.
   */
  liveUrl: string | null;
  /** Streams du match, du plus ancien au plus récent (`MATCH_LAUNCH.md` § Casters et streams). */
  streams: MatchStream[];
  /** Ouverture d'antenne (mode `MANUAL`) ; `null` = antenne fermée. */
  liveStartedAt: string | null;
  /**
   * Équipe qui héberge la partie (côté gauche), **résolue** : celle que
   * l'arbitrage a désignée, sinon l'équipe 1 — en BlueGenji Survie, phase
   * finale, l'ordre de l'arbre et non le classement (`matchHostTeamId`,
   * `lib/shared/match-referee.ts`).
   */
  hostTeamId: number | null;
  /**
   * L'équipe qui bannit sur la carte 1, selon la règle du tournoi
   * (`mapRules.firstBan` : celle qui n'héberge pas par défaut — `ROUND_MAPS.md`).
   */
  firstBanTeamId: number | null;
  /**
   * Le match a-t-il un arbitre désigné (`docs/features/MATCH_REFEREE.md`) ?
   * L'instantané ne nomme personne et ne dit pas si l'arbitre est « Prêt »
   * (décision 47) : le pseudo vient du contexte du lecteur connecté
   * (`TournamentViewerContext.refereeNames`), le BattleTag (tournois Overwatch
   * seulement) et le « Prêt » ne
   * vont qu'aux parties du match et au staff (modale « Contacts », fenêtre
   * « Arbitrage » du staff). Un arbitre devenu inéligible en est tu.
   */
  refereeAssigned: boolean;
  /**
   * Empreinte **opaque** de la désignation (`null` sans arbitre montré, pour
   * un match `COMPLETED`, dans un tournoi terminé, et toujours sur la page sans
   * compte) : non nulle ne veut pas dire pseudo montré — seul `showsRefereeName`
   * (`PENDING`/`READY`) le décide ; elle change quand l'arbitre change,
   * sans désigner aucun compte, et relie le match à son pseudo dans
   * `TournamentViewerContext.refereeNames` (`lib/server/tournaments/referee-names.ts`).
   */
  refereeKey: string | null;
  /** Match en autogestion : sans arbitre, les équipes créent et règlent la partie. */
  selfManaged: boolean;
  /**
   * Première carte **affichée** ; `null` = pas encore fixée. Une carte imposée
   * par la manche l'emporte sur la saisie du match (`ROUND_MAPS.md`).
   */
  firstMap: string | null;
  /** Cartes choisies dans un pool au-delà de la carte 1 (`{"2":"Ilios"}`). */
  mapPicks: Record<string, string>;
  /**
   * Casters inscrits sur ce match, dans l'ordre d'inscription (aucun plafond) ;
   * un caster devenu inéligible avant le lancement en est tu.
   */
  casters: MatchCaster[];
  /**
   * Prod du match (`docs/features/MATCH_PROD.md`) : une au plus, distincte des
   * casters et jamais comptée parmi eux. Pseudo public comme celui d'un caster.
   * Absente ou `null` : aucune.
   */
  prod?: { userId: number; pseudo: string } | null;
  /** Ouverture du lancement (ISO), posée à la première observation. */
  lobbyOpenedAt: string | null;
  /** Lancement du match (ISO) ; `null` = pas encore lancé. */
  launchedAt: string | null;
  /**
   * Salons vocaux d'équipe du match (`docs/features/MATCH_VOICE.md`) : état
   * du salon de chaque côté (bientôt ouvert, ouvert, indisponible). Absent ou
   * `null` : aucun salon suivi (option éteinte, match joué ou hors délai, entrée solo,
   * fantôme, lecteur sans compte). Ni nombre ni personne.
   */
  voice?: MatchVoiceInfo | null;
  /** « Prêt » de chaque partie ; une fantôme est prête d'office. */
  team1Ready: boolean;
  team2Ready: boolean;
  /**
   * Lien YouTube de la rediff, posé par la permission `live` une fois le match
   * joué ; `null` = aucune. Stocké tel quel : son **affichage** est décidé par
   * `visibleReplayUrl` (`lib/shared/match-replay.ts`), qui le tait sur un match
   * rouvert par un retour en arrière.
   */
  replayUrl: string | null;
};

/**
 * Partie du détail d'un tournoi **identique pour tout le monde** : le plateau,
 * les inscrites, les classements.
 *
 * C'est la scission qui rend le temps réel tenable. Auparavant, un score
 * rapporté réveillait chaque spectateur, qui rechargeait alors *son* détail
 * complet : cent spectateurs, cent calculs identiques. Le serveur n'en fait plus
 * qu'un, qu'il pousse tel quel dans le flux SSE ; ce qui dépend du lecteur vit
 * à part dans {@link TournamentViewerContext} et ne change presque jamais.
 */
export type TournamentSnapshot = {
  card: TournamentCard;
  matches: BracketMatch[];
  registrations: {
    teamId: number;
    teamName: string;
    logoUrl: string | null;
    seed: number | null;
    registeredAt: string;
    finalRank: number | null;
  }[];
  /** Métadonnées du mode Survie (null pour les autres formats). */
  survival: SurvivalMeta | null;
  /** Métadonnées du mode Ronde suisse (null pour les autres formats). */
  swiss: SwissMeta | null;
  /** Métadonnées du mode BlueGenji Survie (null pour les autres formats). */
  endurance: EnduranceMeta | null;
  /** Phases du tournoi multi-mode (null pour les tournois mono-mode). */
  phases: TournamentPhase[] | null;
  /** ID de la phase actuellement en cours (null si aucune phase n'est en cours). */
  currentPhaseId: number | null;
  /** Classements par phase (null pour les tournois mono-mode). */
  phaseStandings: Record<number, TournamentPhaseStanding[]> | null;
  /**
   * Engagés qui sont en réalité des joueurs : `team_id → user_id`. Vide pour un
   * tournoi par équipes ; sert à lier vers `/joueurs/[id]` plutôt que
   * `/equipes/[id]`.
   */
  soloUserIds: Record<number, number>;
  /**
   * D'où vient l'ordre de seeding effectif. Sert à l'interface pour dire si la
   * liste des inscrites est bien celle que jouera le moteur. En `RANKING`, avant
   * le coup d'envoi, l'instantané range `registrations` par le classement du
   * site, rangs renumérotés (`registrationsFollowRanking`) : la liste est alors
   * le tirage prévu. Une fois lancé, elle suit les rangs figés au coup d'envoi
   * (`registrationsFollowFrozenDraw`) : `registrations[].seed` est alors ce
   * rang, `null` pour une engagée sans rang figé (rangée en dernier).
   */
  seedingSource: SeedingSource;
  /**
   * Cartes par manche et règles de ban du tournoi (`docs/features/ROUND_MAPS.md`) :
   * dans l'instantané commun, donc servies à l'identique par le flux et par le
   * REST de secours. Aucune donnée personnelle (noms de cartes).
   */
  mapRules: TournamentMapRules;
  /**
   * Empreinte du contenu ci-dessus. Deux instantanés de même version portent la
   * même information : le serveur s'abstient alors de les envoyer, et le client
   * de se redessiner.
   */
  version: string;
};

/** Partie du détail qui dépend de **qui regarde**. Change rarement. */
export type TournamentViewerContext = {
  /**
   * Aperçu du plateau avant le lancement (`docs/features/TOURNAMENT_PREVIEW.md`).
   * `null` pour qui n'a ni la permission `tournaments` ni `casting`, et pour un
   * tournoi déjà lancé — le plateau réel fait alors foi.
   *
   * Ici, et non dans l'instantané : l'instantané est **diffusé tel quel à tous
   * les abonnés du flux**, et cet aperçu est réservé au staff et au cast.
   */
  preview: TournamentPreview | null;
  canRegister: boolean;
  /**
   * Le viewer a-t-il **qualité pour engager** son engagé ? En tournoi par
   * équipes : porte-t-il `OWNER` ou `MANAGER` dans son équipe active
   * (`lib/shared/team-roles.ts`) ? En individuel : toujours vrai, il n'engage
   * que lui-même.
   *
   * Distinct de `canRegister`, qui y ajoute l'état du tournoi et l'absence
   * d'inscription préalable. Ce champ-ci ne dépend que de la personne : un
   * instantané ne connaît pas les rosters, il ne peut donc ni l'accorder ni le
   * retirer — le client le rejoue tel quel d'un instantané à l'autre, comme
   * `canManageLive` ou `canDelete`.
   *
   * Sert aussi à **expliquer** l'absence de bouton : un joueur du roster doit
   * lire pourquoi il ne peut pas inscrire son équipe, plutôt que de chercher un
   * bouton qui n'apparaît pas.
   */
  canRegisterEntrant: boolean;
  /**
   * Pourquoi l'engagé du lecteur ne remplit-il pas les **conditions
   * d'inscription** du tournoi (`lib/shared/registration-filters.ts`) ?
   * `null` = il les remplit, ou la question ne se pose pas (inscriptions
   * fermées, déjà engagé, pas d'engagé, pas la qualité pour l'engager).
   *
   * Distinct de `canRegister`, qui dit seulement *non* : le bouton se ferme sur
   * ce champ, et la phrase qui prend sa place en vient — sans quoi le lecteur
   * verrait un bouton disparaître sans savoir s'il doit recruter ou certifier un
   * tag. Il dépend du **roster**, donc du lecteur, donc il vit dans son contexte
   * et non dans l'instantané diffusé.
   */
  registrationBlock: RegistrationFilterError | null;
  /**
   * Engagé du viewer dans **ce** tournoi : son équipe active en tournoi par
   * équipes, son entrée solo en tournoi individuel (null s'il n'est pas
   * inscrit).
   */
  myTeamId: number | null;
  canCreateReportsForTeamIds: number[];
  isAdmin: boolean;
  /**
   * Droit de supprimer définitivement le tournoi. Volontairement plus étroit
   * que `isAdmin` (qui vaut en réalité la permission `tournaments`, portée
   * aussi par les arbitres) : seul un administrateur efface un tournoi et tout
   * son historique (`docs/features/TOURNAMENT_DELETION.md`).
   */
  canDelete: boolean;
  /**
   * Droit d'annuler l'abandon d'un engagé (`docs/features/FORFEIT_CANCELLATION.md`).
   * Administrateur strict, comme `canDelete` : un arbitre déclare un abandon,
   * seul un administrateur remet en lice l'équipe qui l'a déclaré.
   */
  canCancelForfeit: boolean;
  /**
   * Le viewer porte-t-il la permission `live` (ADMIN, ARBITRE, CASTER) ? Ouvre
   * les contrôles de diffusion des matchs, distincts des droits d'arbitrage.
   */
  canManageLive: boolean;
  /**
   * Le lecteur porte-t-il la permission `prod` (ADMIN, PROD) ? Ouvre « Faire la
   * prod » sur les matchs (`docs/features/MATCH_PROD.md`), rien d'autre.
   */
  canProd: boolean;
  /**
   * Le lecteur peut-il quitter sa propre place de prod ? Vrai hors incarnation
   * sans `prod`, même rôle prod perdu : la place qu'un match lancé a gardée se
   * rend encore (« Ne plus faire la prod »).
   */
  canLeaveProd: boolean;
  /** Identifiant du lecteur : reconnaître « c'est moi qui caste ce match ». */
  viewerUserId: number;
  /**
   * Ce qui empêche le lecteur de s'inscrire pour caster un match, `null` s'il
   * le peut : permission `live` **et** tag Discord certifié **et** compte
   * Battle.net rattaché en Overwatch seulement (`castBlockReason`, `lib/shared/match-launch.ts`).
   */
  castBlock: CastBlock | null;
  /**
   * Détail map par map des propositions **en attente** que ce lecteur a le
   * droit de lire (`docs/features/MAP_SCORES.md`) : celles des matchs de son
   * engagé s'il mène le match (`canCreateReportsForTeamIds`), toutes pour
   * l'arbitrage. Jamais dans l'instantané diffusé : les codes de replay d'une
   * proposition ne regardent que les deux engagés et le staff.
   */
  matchProposals: MatchProposalMaps[];
  /**
   * Invitation à certifier son tag Discord et son BattleTag
   * (`docs/features/CERTIFICATION_PROMPT.md`), `null` s'il n'y en a pas :
   * manager d'une équipe engagée à qui il manque une certification, ou joueur
   * d'une équipe engagée sans aucun contact à présenter. Tient au roster, pas
   * au plateau.
   */
  certificationPrompt: CertificationPrompt | null;
  /**
   * Pseudo de l'arbitre désigné de chaque match qui en montre un (décision 52) :
   * à tout membre connecté, jamais à la page sans compte. Vaut pour le match
   * tant que son `refereeKey` est le même ; sinon la fiche lit « Arbitre
   * désigné » et relit le contexte (`missingRefereeNamesKey`).
   */
  refereeNames: MatchRefereeName[];
};

/** Pseudo de l'arbitre d'un match, lié à l'empreinte de sa désignation. */
export type MatchRefereeName = {
  matchId: number;
  refereeKey: string;
  pseudo: string;
  /**
   * Le lecteur est-il cet arbitre ? Posé par lecteur, après la lecture commune
   * (`markViewerReferee`) : ouvre la configuration de diffusion du match à son
   * arbitre (`docs/features/CAST_SETTINGS.md` § Médiation de l'arbitre).
   */
  mine?: true;
};

/** Proposition map par map d'un engagé, datée de son dépôt. */
export type ProposalMaps = { reportedAt: string; maps: MatchMapResult[] };

/** Détail des propositions en attente sur un match, par côté du plateau. */
export type MatchProposalMaps = {
  matchId: number;
  team1: ProposalMaps | null;
  team2: ProposalMaps | null;
};

/** Détail complet d'un tournoi pour un lecteur donné. */
export type TournamentDetail = TournamentSnapshot & TournamentViewerContext;

/**
 * Fréquentation du site, telle que servie à la commande Discord `/stats-site`.
 *
 * `visits*` compte les visites (une arrivée d'un visiteur, fenêtre de session de
 * 30 min) ; `uniqueVisitors*` compte les empreintes de visiteur distinctes.
 * `identifiedVisitors` isole les comptes connectés — le sous-ensemble sûrement
 * dédoublonné « par utilisateur ».
 *
 * `uniqueVisitors` et `identifiedVisitors` ne sont **pas** des totaux depuis la
 * mise en service : une empreinte est effacée `SITE_VISITOR_RETENTION_MONTHS`
 * (25) mois après sa dernière visite, si bien qu'ils comptent les visiteurs des
 * vingt-cinq derniers mois — et peuvent baisser. `totalVisits` et
 * `firstVisitAt`, eux, remontent à la mise en service.
 */
export type SiteVisitStats = {
  totalVisits: number;
  uniqueVisitors: number;
  visitsLast24h: number;
  uniqueVisitorsLast24h: number;
  visitsLast7Days: number;
  uniqueVisitorsLast7Days: number;
  visitsLast30Days: number;
  uniqueVisitorsLast30Days: number;
  identifiedVisitors: number;
  firstVisitAt: string | null;
  lastVisitAt: string | null;
};

export type BotStats = {
  affiliatedServers: number;
  affiliatedChannels: number;
  messagesLast7Days: number;
  relayedMessagesLast7Days: number;
  uniqueUsersLast7Days: number;
};

export type BotStatus = {
  startupTs: number;
  uptimeMs: number;
  version: string;
  buildHash: string;
  buildDate: string;
  gatewayLatency: number;
  shardCount: { active: number; total: number };
  cpuUsage: number;
  ramUsage: number;
  status: "OPERATIONAL" | "DEGRADED" | "DOWN";
};

export type BotKpiEntry = {
  value: number;
  /** `null` : aucune période de comparaison (tuiles « messages » et « relais »). */
  delta: string | null;
  series: number[];
};

export type BotKpis = {
  servers: BotKpiEntry;
  channels: BotKpiEntry;
  messages: BotKpiEntry;
  relays: BotKpiEntry;
};

export type BotServerEntry = {
  id: string;
  name: string;
  memberCount: number;
  relays7j: number;
  status: "ok" | "lag" | "off";
  sparkline: number[];
  accentColor: string;
  sigil: string;
};

export type BotServersPayload = {
  servers: BotServerEntry[];
  total: number;
  limit: number;
  offset: number;
};

export type BotActivity = {
  range: string;
  labels: string[];
  relays: number[];
  scrims: number[];
  avgPerDay: number;
};

export type BotFeedEvent = {
  id: number;
  ts: string;
  type: 'relay' | 'scrim' | 'recr' | 'auth' | 'warn';
  summary: string;
  guildId?: string;
  userId?: string;
};

/**
 * Statistiques d'un joueur. Alias de `DeepStats` : joueurs et équipes exposent
 * exactement le même bloc, calculé par `lib/shared/stats.ts`.
 */
export type ProfileStats = DeepStats;

export type UserTeamTimeline = {
  teamId: number;
  teamName: string;
  joinedAt: string;
  leftAt: string | null;
  roles: TeamRole[];
};

export type FullProfileResponse = {
  profile: PublicUserProfile;
  stats: ProfileStats;
  teamsTimeline: UserTeamTimeline[];
  tournaments: TeamHistoryRow[];
  isSelf: boolean;
  // Statut administrateur du profil consulté.
  isAdmin: boolean;
  // Rôles de permission du profil consulté (uniquement renseigné pour un viewer admin).
  roles: PlatformRole[];
  // Rôles de permission publics (titres staff) affichés à tous les visiteurs ;
  // jamais `NON_STAFF_ROLES` (`DEV`).
  displayRoles: PlatformRole[];
  // Vrai lorsque le viewer est administrateur (débloque la gestion des rôles).
  viewerIsAdmin: boolean;
  /**
   * Le lecteur a la permission `moderation` : il peut retirer l'avatar sans
   * lien avec ce compte — même geste que `TeamDetailResponse.canModerate`.
   */
  canModerate: boolean;
  /**
   * Le compte a un avatar **réel**, indépendamment du réglage de visibilité —
   * `profile.avatarUrl` est filtré par `visible_avatar` et rend `null` pour un
   * avatar masqué à ce lecteur, ce qui masquerait aussi le bouton de retrait à
   * la modération sur l'avatar même qu'un signalement viserait. Toujours
   * `false` hors modération (`canModerate`) : une case qui ne vaudrait jamais
   * `true` pour un visiteur ordinaire ne lui apprend rien qu'il ne pourrait
   * déjà déduire.
   */
  moderationAvatarPresent: boolean;
  /**
   * Suspension en cours du compte (`lib/shared/account-suspension.ts`) —
   * toujours `null` hors modération (`canModerate`) et pour un compte supprimé.
   */
  moderationSuspension: AccountSuspensionView | null;
  /**
   * La modération peut suspendre ce compte : ni le sien, ni un administrateur,
   * ni un compte supprimé. Toujours `false` hors modération.
   */
  moderationSuspendable: boolean;
  /**
   * Caster ou prod **invité** (`bg_users.is_guest_staff`, `CAST_PLANNING.md`
   * § Invités), rendu au seul staff qui tient `roles`, sur la fiche d'un autre
   * compte vivant ; `null` si la lecture a échoué ; absent sinon.
   */
  planningGuest?: boolean | null;
  /**
   * Langue du compte (lot 9-3), pour son **seul titulaire** (`isSelf`) :
   * absente de toute autre fiche.
   */
  accountLocale?: Locale;
  /**
   * Messages privés Discord de match activés (`bg_users.match_dm_enabled`),
   * pour son **seul titulaire** (`isSelf`) : absent de toute autre fiche.
   */
  matchDmEnabled?: boolean;
  /**
   * « Ne plus afficher » posé sur le compte pour la modale d'arrivée du
   * recrutement (`bg_users.recruitment_modal_off`), lu avec la session par
   * `GET`/`PATCH /api/profile` : absent de toute autre fiche.
   */
  recruitmentModalOff?: boolean;
  /**
   * Sa propre marque « invité » (hors planning, `CAST_PLANNING.md` § Invités),
   * lue avec la session par `GET`/`PATCH /api/profile` : `true` seulement pour
   * son titulaire marqué, absente sinon et de toute autre fiche.
   */
  ownPlanningGuest?: boolean;
};

/**
 * Export RGPD (droit à la portabilité, art. 20) de l'intégralité des données
 * personnelles d'un utilisateur, dans un format lisible par machine (JSON).
 * Contient les identifiants bruts (Discord, Google, Blizzard) réservés au
 * propriétaire du compte — ne jamais exposer à un tiers. Aucune adresse
 * e-mail : le site n'en collecte plus, et la colonne qui portait celles d'avant
 * a été supprimée.
 */
export type PersonalDataExport = {
  exportedAt: string;
  account: {
    id: number;
    pseudo: string;
    discordId: string | null;
    discordPseudo: string | null;
    /** Date de certification du tag Discord (`null` = jamais prouvé). */
    discordVerifiedAt: string | null;
    /**
     * La porte par laquelle le rattachement Discord a été noué — le bouton
     * (`OAUTH`) ou le code en message privé (`DM_CODE`). `null` quand rien
     * n'est rattaché, ou quand le rattachement est antérieur à
     * l'enregistrement de cette information.
     */
    discordLinkMethod: ConnectionMethod | null;
    googleSub: string | null;
    /** Identifiant Battle.net (`null` si aucun compte Blizzard n'est rattaché). */
    blizzardSub: string | null;
    isAdult: boolean | null;
    isAdmin: boolean;
    /**
     * Langue du compte (lot 9-3) : celle de la dernière connexion, ou choisie
     * dans « Mon profil » — elle choisit la langue des notifications push.
     */
    locale: Locale;
    /** Messages privés Discord de match activés (`bg_users.match_dm_enabled`). */
    matchDmEnabled: boolean;
    /** « Ne plus afficher » posé sur la modale d'arrivée du recrutement. */
    recruitmentModalOff: boolean;
    /** Modale réaffichée depuis « Mon profil » (plus aucun cookie reporté sur le compte). */
    recruitmentModalBackOn: boolean;
    /** « Ne plus voir » posé sur la fenêtre de certification du tag Discord (ISO), sinon `null`. */
    discordCertifyPromptDismissedAt: string | null;
    /** « Ne plus voir » coché sur l'invitation à certifier de la fiche tournoi (ISO), sinon `null`. */
    certificationPromptDismissedAt: string | null;
    /** Opposition d'arbitre retenue par le staff (ISO), sinon `null` (`MATCH_REFEREE.md`). */
    refereeObjectionAt: string | null;
    /**
     * `bg_users.overwatch_battletag_typed` : BattleTag tapé à la main sous un Battle.net qui n'en donne aucun ;
     * `null` : origine inconnue (colonne absente de la base).
     */
    overwatchBattletagTyped: boolean | null;
    /**
     * `bg_users.is_guest_staff` : caster ou prod invité, hors planning (`CAST_PLANNING.md` § Invités) ;
     * `null` : colonne absente de la base.
     */
    planningGuest: boolean | null;
    createdAt: string;
  };
  profile: {
    avatarUrl: string | null;
    overwatchBattletag: string | null;
    /** BattleTag fourni par Battle.net, donc tenu pour vérifié (`battletagFromBlizzard`) ; `null` : origine inconnue. */
    battletagFromBlizzard: boolean | null;
    marvelRivalsTag: string | null;
    visibility: VisibilitySettings;
    openToRecruitment: boolean;
  };
  stats: ProfileStats;
  teamsTimeline: UserTeamTimeline[];
  tournaments: TeamHistoryRow[];
  /**
   * Changements du traitement des données dont le joueur a pris connaissance,
   * avec leur date — la trace de l'information (`lib/shared/privacy-changes.ts`).
   * Le champ garde le nom `acceptedAt` : le format de l'export ne change pas.
   */
  privacyAcknowledgments: { changeId: string; acceptedAt: string }[];
  /** Acceptations des conditions d'utilisation, avec la version et l'écran (`lib/shared/terms-of-use.ts`). */
  termsAcceptances: { version: number; context: string; acceptedAt: string }[];
  /**
   * Signalements et contestations envoyés depuis ce compte, tant qu'ils sont
   * conservés (`lib/shared/content-reports.ts`).
   */
  reports: {
    id: number;
    category: string;
    status: string;
    description: string;
    pagePath: string | null;
    contactName: string | null;
    contactEmail: string | null;
    rightsRelation: string | null;
    /** Signalement contesté, pour une contestation. */
    parentReportId: number | null;
    createdAt: string;
  }[];
  /**
   * Alertes d'annonces GETI : catégorie, filtres gardés (forme de l'adresse),
   * nom, pause, dates de création et de dernière notification, et les annonces
   * déjà signalées (traces gardées 15 jours).
   */
  getiAlerts: {
    category: string;
    name: string | null;
    search: string;
    paused: boolean;
    createdAt: string;
    lastNotifiedAt: string | null;
    /** Annonces déjà signalées par l'alerte : identifiant du message Discord, date de la trace. */
    reportedPosts: { messageId: string; createdAt: string }[];
  }[];
  /**
   * Notifications push (`lib/shared/push-notifications.ts`) : les appareils
   * abonnés — **tout** ce que la ligne garde, clés comprises — et les sujets
   * coupés par le compte.
   */
  pushNotifications: {
    devices: {
      endpoint: string;
      p256dh: string;
      auth: string;
      createdAt: string;
      lastSuccessAt: string | null;
    }[];
    disabledTopics: string[];
  };
  /**
   * Journal des données de connexion (`lib/shared/connection-logs.ts`) : une
   * ligne par ouverture de session, gardée un an au titre de l'obligation
   * légale de l'hébergeur — porte, adresse IP et date.
   */
  connectionLogs: { event: string; ip: string | null; createdAt: string }[];
  /**
   * Détail map par map que le titulaire a saisi (`bg_match_maps`) : match,
   * jeu de lignes (proposition `TEAM1`/`TEAM2` ou résultat `FINAL`), code de
   * replay et scores de chaque map.
   */
  mapEntries: {
    matchId: number;
    tournamentId: number;
    source: string;
    mapNumber: number;
    replayCode: string;
    team1Score: number;
    team2Score: number;
    submittedAt: string | null;
  }[];
  /**
   * Traces d'annonce #live d'un match de ses entrées en tournoi individuel
   * (`bg_live_announcements`, T16) : match, tournoi, date, et `refused` si
   * son passage à l'antenne n'a pas été annoncé (il a pu figurer avant comme programmé), sans nouvel essai (refus du bot ou d'AutoMod,
   * ou soirée close après suppression de son message). Une trace dit
   * qu'une annonce a été tentée ; elle ne porte le pseudo que pour une
   * inscription faite depuis le 16 octobre 2026. Effacée avec le match.
   */
  liveAnnouncements: { matchId: number; tournamentId: number; sentAt: string | null; refused: boolean }[];
  /**
   * Inscriptions de caster du titulaire (`bg_match_casters`) : match, tournoi,
   * stream tenu, « Prêt », date d'inscription et BattleTag donné pour ce cast
   * (`castBattletag`) — gardées avec un match joué.
   */
  casts: {
    matchId: number;
    tournamentId: number;
    streamId: number;
    readyAt: string | null;
    createdAt: string | null;
    /** BattleTag donné pour ce cast (`bg_match_casters.cast_battletag`), `null` = celui du compte. */
    castBattletag: string | null;
    /** Inscription posée par le planning (`bg_match_casters.planned`, T16). */
    planned: boolean;
  }[];
  /**
   * Liens de chaîne qu'il a fournis sur un match (`bg_match_streams.link_user_id`,
   * T16), avec la date du stream.
   */
  providedStreamLinks: { matchId: number; tournamentId: number; liveUrl: string | null; createdAt: string | null }[];
  /** Matchs dont il est l'arbitre désigné (`bg_matches.referee_user_id`, T04), avec son « Prêt ». */
  refereeAssignments: { matchId: number; tournamentId: number; readyAt: string | null }[];
  /** Matchs dont il a posé le mode d'antenne (`bg_matches.live_trigger_user_id`, T16). */
  liveTriggers: { matchId: number; tournamentId: number; liveTrigger: string | null }[];
  /** Matchs dont il est la prod (`bg_matches.prod_user_id`, `MATCH_PROD.md`). */
  /** `planned` : place posée par le planning (`bg_matches.prod_planned`, T16). */
  prodAssignments: { matchId: number; tournamentId: number; planned: boolean }[];
  /**
   * Planning des casts et arbitres (`docs/features/CAST_PLANNING.md`) : ses
   * disponibilités et préférences, les attributions qui le nomment, ses gestes
   * comme staff et son réglage « caster autonome » (`null` : jamais posé).
   */
  planning: {
    availability: { tournamentId: number; matchId: number | null; role: string; status: string; preferred: boolean; updatedAt: string | null }[];
    /** `reason` : motif de l'attribution (`PREFERENCE`, `LOAD`, `MANUAL`), tel que sa page le lui montre. */
    assignments: { tournamentId: number; matchId: number | null; role: string; source: string; reason: string; confirmed: boolean; createdAt: string | null }[];
    /**
     * Historique des attributions (attribuée, confirmée, retirée, désistement),
     * sans l'auteur du geste ; un désistement porte son motif et son retard.
     */
    history: {
      tournamentId: number;
      matchId: number | null;
      role: string;
      kind: string;
      source: string;
      createdAt: string | null;
      /** Désistement (`WITHDRAWN`) : motif saisi, `null` sinon ou s'il n'en a pas donné. */
      reason?: string | null;
      /** Désistement à moins de 24 h du début. */
      late?: boolean;
      /** Désistement posé par le staff qui l'a sorti du planning (compte passé invité), pas par lui. */
      staffRelease?: boolean;
    }[];
    /**
     * Ses gestes comme staff (attribution posée, confirmée, retirée) : la
     * trace qui le nomme comme auteur, sans l'identifiant de la personne visée (art. 15.4).
     */
    staffActions: {
      tournamentId: number;
      matchId: number | null;
      role: string;
      kind: string;
      source: string;
      createdAt: string | null;
      /** Retrait (`WITHDRAWN`) d'un compte qu'il a sorti du planning (passé invité) : pas un désistement de sa part. */
      staffRelease?: boolean;
    }[];
    /** Attributions en cours qu'il a posées comme staff, sans l'identifiant de la personne visée. */
    assignmentsSet: { tournamentId: number; matchId: number | null; role: string; source: string; confirmed: boolean; createdAt: string | null }[];
    soloCaster: boolean | null;
  };
  /**
   * Suspensions du compte encore conservées (`lib/shared/account-suspension.ts`) :
   * faits retenus, clause invoquée et dates — jamais qui les a prononcées.
   */
  suspensions: {
    reason: string;
    ground: string;
    startsAt: string;
    endsAt: string | null;
    liftedAt: string | null;
  }[];
};

export type TeamDetailResponse = {
  team: {
    id: number;
    name: string;
    /** Sigle unique de l'équipe, ou `null` si elle n'en a pas — cf. `TeamListItem.tag`. */
    tag: string | null;
    logoUrl: string | null;
    description: string | null;
    createdAt: string;
    deletedAt: string | null;
    /** Équipe fantôme : créée par le staff, sans joueur rattaché. */
    isGhost: boolean;
  };
  members: TeamMember[];
  tournaments: TeamHistoryRow[];
  /** Statistiques approfondies de l'équipe (mêmes définitions que le joueur). */
  stats: DeepStats;
  /**
   * Place de l'équipe au classement du site. `null` sur les réponses des
   * routes de mutation, qui ne la calculent pas : le classement demande une
   * agrégation sur toutes les équipes, hors de propos pour un ajout de membre.
   */
  ranking: TeamRankingPosition | null;
  canManage: boolean;
  /**
   * Vrai si le viewer administre cette équipe au titre de la permission
   * `tournaments` (équipe fantôme) et non parce qu'il en est membre.
   */
  managedAsGhost: boolean;
  /**
   * Compte qui lit la fiche. La page le relisait par un second appel
   * (`/api/profile`), si bien que ses propres boutons s'affichaient d'abord
   * comme ceux d'un autre membre — « Exclure » sur sa propre ligne — le temps
   * que la réponse arrive.
   */
  viewerUserId: number;
  // Relation du viewer à l'équipe (self-service / invitations).
  viewerMembership: "MEMBER" | "OWNER" | "NONE";
  viewerInvitation: "INVITED" | "REQUESTED" | "NONE";
  /** Invitation ou demande en attente du viewer — ce qui permet de retirer sa demande. */
  viewerInvitationId: number | null;
  /**
   * Le lecteur a la permission `moderation` : il peut retirer le logo sans
   * gérer l'équipe. Posé par la seule lecture de la fiche (`GET`), absent des
   * réponses des routes de mutation — la page relit la fiche après chacune.
   */
  canModerate?: boolean;
};

/** Invitation envoyée par une équipe, encore sans réponse (vue gestion). */
export type TeamSentInvitation = {
  id: number;
  userId: number;
  pseudo: string;
  roles: TeamRole[];
  createdAt: string;
};

/** Demande d'adhésion reçue par une équipe, encore sans réponse (vue gestion). */
export type TeamJoinRequest = {
  id: number;
  userId: number;
  pseudo: string;
  createdAt: string;
};
