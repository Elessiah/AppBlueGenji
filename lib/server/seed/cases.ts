/**
 * Matrice des cas couverts par `npm run seed`.
 *
 * Chaque entrée isole une combinaison état × format × effectif × situation de
 * match ; le seed (`lib/server/seed/main.ts`) se contente de la dérouler. Le fichier
 * est volontairement sans effet de bord ni accès base pour rester testable.
 */

import { type PhaseFormat } from "@/lib/shared/types";
import { SHORT_STRIKE_POOL_FORMAT, type SeedGroupScript } from "./group-stage-script";
import type { MatchFormat } from "@/lib/shared/match-format";

/**
 * Sigle d'une équipe de remplissage (`Test - Bracket Team N`) : « B » suivi du
 * rang en base 36 sur trois caractères — « B001 », « B002 », … « B03W » pour la
 * 140ᵉ. Quatre caractères alphanumériques, donc un sigle valide au sens de
 * `lib/shared/team-tag.ts`, et deux rangs distincts ne peuvent pas produire la
 * même chaîne : sans cela, l'index unique `uniq_bg_teams_tag` ferait échouer le
 * seed à la première collision. Le préfixe « B0 » les tient à l'écart des
 * sigles écrits à la main dans `seed.ts`, dont aucun ne commence ainsi.
 *
 * Au-delà de 46 655 équipes de remplissage, le rang déborderait sur un
 * quatrième caractère et le sigle sur cinq : le seed n'en génère qu'environ
 * 140, mais la borne est vérifiée ici plutôt que découverte en base.
 */
export function bulkTeamTag(index: number): string {
  const suffix = index.toString(36).toUpperCase();
  if (suffix.length > 3) throw new Error("BULK_TEAM_TAG_OVERFLOW");
  return `B${suffix.padStart(3, "0")}`;
}

export interface ReportStateCounts {
  pendingReports?: number;
  conflicts?: number;
  expiredReports?: number;
  /** Report seul expiré dont un « Enregistrer » d'arbitrage a suspendu la validation d'office. */
  pausedReports?: number;
}

export type SeedFormat = "SINGLE" | "DOUBLE" | "SWISS" | "SURVIVAL" | "MULTI" | "BG_SURVIE";

export interface SeedPhase {
  // Une phase ne peut pas être un tournoi « BlueGenji Survie » : ce mode porte
  // lui-même ses deux phases (endurance puis play-offs).
  format: PhaseFormat;
  qualifierMode: "COUNT" | "PERCENT";
  qualifierValue: number;
  swissTotalRounds?: number;
  survivalRoundsBeforeFirstCut?: number;
  survivalRoundsPerCut?: number;
  hasThirdPlaceMatch?: boolean;
  groupCount?: number; // GROUPS : nombre de poules
  groupQualifiers?: number; // GROUPS : qualifiées par poule
  matchFormat?: MatchFormat; // format propre à la phase (absent = celui du tournoi)
  finalFormat?: MatchFormat; // dernière phase à élimination : format de la seule finale
}

export interface TournamentDef extends ReportStateCounts {
  name: string;
  game: "OW" | "MR";
  /** « SOLO » = tournoi individuel : les engagés sont des joueurs (défaut « TEAM »). */
  participantType?: "TEAM" | "SOLO";
  state: "UPCOMING" | "REGISTRATION" | "RUNNING" | "FINISHED";
  teamCount: number;
  maxTeams: number;
  daysOffset: number; // par rapport à maintenant ; négatif = dans le passé
  format?: SeedFormat;
  hasThirdPlaceMatch?: boolean;
  playWaves?: number; // RUNNING : nb de vagues de matchs joués
  survivalRoundsPerCut?: number; // SURVIVAL : nb de rounds entre les coupes suivantes
  survivalRoundsBeforeFirstCut?: number; // SURVIVAL : nb de rounds avant la 1re coupe
  swissTotalRounds?: number; // SWISS : nb de rondes (défaut : calculé)
  forfeits?: number; // SURVIVAL / BG_SURVIE : équipes déclarant forfait après simulation
  endurancePoints?: number; // BG_SURVIE : capital de départ (défaut 9)
  endurancePlayoffSize?: number; // BG_SURVIE : effectif des play-offs (défaut 8)
  enduranceMaxRounds?: number; // BG_SURVIE : plafond de manches qualificatives (absent = aucun)
  enduranceEarlyExit?: boolean; // BG_SURVIE : sortie « hors course » anticipée (absent = éteinte, le défaut)
  // BG_SURVIE : la qualification peut se clore sur un match nul (map nulle), pas
  // l'arbre final. Exige un `matchFormat` : c'est lui qui borne la rencontre.
  matchFormatDraws?: boolean;
  endurancePlayoffFormat?: MatchFormat; // BG_SURVIE : format de l'arbre final (absent = celui du tournoi)
  // BG_SURVIE (RUNNING) : rencontres jouées dans la manche en cours après les
  // vagues — une manche entamée, pour la vue « matchs déjà joués » et le bandeau.
  endurancePartialMatches?: number;
  endurancePenalties?: number; // BG_SURVIE (RUNNING) : pénalités d'arbitrage posées en fin de simulation
  // BG_SURVIE (RUNNING) : la simulation joue toute la qualification et s'arrête
  // dès que le premier tour des play-offs (manche 1000) est posé, sans le jouer —
  // l'arbre montre alors ses cases à pourvoir.
  enduranceStopAtPlayoffs?: boolean;
  teamOffset?: number; // décale la tranche du pool (rosters variés d'un tournoi à l'autre)
  closesInHours?: number; // REGISTRATION : clôture imminente
  description?: string | null;
  phases?: SeedPhase[]; // MULTI : phases successives du tournoi
  groupScript?: SeedGroupScript; // MULTI à poules : scénario écrit à la main (group-stage-script.ts)
  matchFormat?: MatchFormat; // format de match (BO5, FT3…) ; absent = score libre
  /**
   * Conditions d'inscription (`lib/shared/registration-filters.ts`). Absentes =
   * les défauts (« au moins un Discord vérifié », 5 joueurs), qui sont aussi
   * ceux de la migration : la matrice couvre donc le cas courant sans rien
   * déclarer, et ces champs n'existent que pour les deux bords — aucune
   * exigence, et l'exigence maximale.
   */
  registrationDiscordRequirement?: "NONE" | "ANY_PLAYER" | "ALL_PLAYERS";
  registrationBlizzardRequirement?: "NONE" | "ANY_PLAYER" | "ALL_PLAYERS";
  registrationMinPlayers?: number;
  live?: SeedLive; // diffusion en direct ; absent = aucune chaîne annoncée
  matchSchedule?: SeedMatchSchedule; // dates de début des manches ; absent = aucun horaire
  image?: SeedImage; // illustration ou logo ; absent = aucune image (cas majoritaire)
  replays?: boolean; // rediff YouTube sur un match joué sur deux ; absent = aucune rediff
  mapDetails?: boolean; // détail map par map (MAP_SCORES.md) sur les matchs joués ; absent = aucun
  /**
   * Matchs planifiés par l'arbitrage (`lib/shared/match-planning.ts`) ;
   * absent = option éteinte. Combinée à `matchSchedule`, elle couvre « en
   * attente de départ » ; sans, « à planifier ».
   */
  refereeScheduling?: boolean;
  launchPhase?: boolean; // phase de lancement des matchs (absent = éteinte, le défaut de la colonne)
  randomSeeding?: boolean; // tirage au sort de l'ordre de départ, RANDOM_SEEDING.md (absent = éteint)
  matchCheckIn?: boolean; // check-in des matchs, MATCH_CHECK_IN_SETTING.md (absent = allumé, le défaut de la colonne)
  /**
   * Format Duel / Arcade (`docs/features/DUEL_ARCADE.md`) : points qui gagnent
   * une carte ; absent = format éteint. Pas de `mapDetails` avec lui : le
   * détail simulé n'en respecterait pas la règle.
   */
  mapPointTarget?: number;
}

/**
 * Illustration ou logo d'un tournoi seedé (`lib/shared/tournament-image.ts`).
 *
 * Le seed **fabrique un vrai fichier** sous `public/uploads/tournaments`, comme
 * pour les logos d'équipe : une URL étrangère serait écartée à la sortie
 * (`localUploadUrl`) et le cas ne couvrirait rien.
 */
export interface SeedImage {
  fit: "COVER" | "CONTAIN";
  /** Point focal (0-100) ; absent = centre. */
  focusX?: number;
  focusY?: number;
}

/**
 * Diffusion en direct d'un tournoi seedé.
 *
 * `trigger` s'applique aux manches restées jouables après simulation : c'est ce
 * qui produit un match « en direct » (`AUTO`, ou `MANUAL` + `onAir`) ou
 * seulement « programmé » (`MANUAL` seul). `matchUrl` reste distinct de `url`
 * pour couvrir le cas d'un streamer indépendant.
 */
export interface SeedLive {
  /** Chaîne officielle du tournoi. */
  url: string;
  trigger: "AUTO" | "START_TIME" | "MANUAL";
  /** `MANUAL` : ouvre l'antenne d'office. Sans effet en `AUTO`. */
  onAir?: boolean;
  /** Chaîne portée par les matchs castés ; absente = badge sans lien. */
  matchUrl?: string;
}

/**
 * Calendrier des manches d'un tournoi seedé
 * (`lib/shared/match-schedule.ts`).
 *
 * Les horaires sont **relatifs à l'exécution du seed** : un `firstRoundHours`
 * négatif place la première manche dans le passé, ce qui met à l'antenne un
 * match casté en `START_TIME`, tandis qu'un horaire à venir le laisse
 * « programmé ». C'est ce couple qui rend la bascule observable sans attendre.
 */
export interface SeedMatchSchedule {
  /** Décalage horaire de la manche 1 par rapport à maintenant. */
  firstRoundHours: number;
  /** Écart entre deux manches consécutives, en heures. */
  hoursPerRound: number;
}


// La matrice de cas : chaque ligne isole une combinaison état × format × effectif
// × situation de match. Les commentaires disent ce que la ligne couvre.
/** Préfixe du nom de tout tournoi seedé (`Test - <name>`). */
export const SEED_TOURNAMENT_PREFIX = "Test - ";

/** Deux poules de quatre en FT3 à nuls, puis demi-finales et petite finale en FT2, finale en FT3. */
const SHORT_STRIKE = {
  game: "MR",
  format: "MULTI",
  teamCount: 8,
  maxTeams: 8,
  matchFormat: { type: "FT", value: 2 },
  refereeScheduling: true,
  phases: [
    {
      format: "GROUPS",
      qualifierMode: "COUNT",
      qualifierValue: 4,
      groupCount: 2,
      groupQualifiers: 2,
      matchFormat: SHORT_STRIKE_POOL_FORMAT,
    },
    {
      format: "SINGLE",
      qualifierMode: "COUNT",
      qualifierValue: 1,
      hasThirdPlaceMatch: true,
      finalFormat: { type: "FT", value: 3 },
    },
  ],
} satisfies Partial<TournamentDef>;

export const TOURNAMENTS: TournamentDef[] = [
  // ---- UPCOMING : annoncés, inscriptions pas encore ouvertes ---------------
  { name: "Vitrine Automne (à venir)", game: "OW", state: "UPCOMING", format: "SINGLE", teamCount: 0, maxTeams: 16, daysOffset: 30, image: { fit: "CONTAIN" } },
  { name: "Annonce Double (à venir)", game: "MR", state: "UPCOMING", format: "DOUBLE", teamCount: 0, maxTeams: 32, daysOffset: 45, description: null },
  { name: "Survie Hiver (à venir)", game: "OW", state: "UPCOMING", format: "SURVIVAL", teamCount: 0, maxTeams: 16, daysOffset: 38, survivalRoundsPerCut: 2 },
  { name: "Ronde Suisse (à venir)", game: "MR", state: "UPCOMING", format: "SWISS", teamCount: 0, maxTeams: 16, daysOffset: 52, swissTotalRounds: 5 },

  // ---- REGISTRATION : remplissage de 0 à complet --------------------------
  { name: "Inscriptions Vides", game: "OW", state: "REGISTRATION", format: "DOUBLE", teamCount: 0, maxTeams: 16, daysOffset: 21 },
  { name: "Inscriptions Une Seule", game: "MR", state: "REGISTRATION", format: "SINGLE", teamCount: 1, maxTeams: 8, daysOffset: 12 },
  { name: "OW Open Cup S1", game: "OW", state: "REGISTRATION", format: "SINGLE", teamCount: 5, maxTeams: 8, daysOffset: 10, teamOffset: 2, image: { fit: "COVER", focusX: 30, focusY: 40 } },
  { name: "Marvel Rivals Cup S1", game: "MR", state: "REGISTRATION", format: "DOUBLE", teamCount: 3, maxTeams: 8, daysOffset: 14, teamOffset: 5, image: { fit: "CONTAIN" } },
  { name: "Inscriptions Complètes 8/8", game: "OW", state: "REGISTRATION", format: "SINGLE", teamCount: 8, maxTeams: 8, daysOffset: 9, teamOffset: 3 },
  { name: "Clôture Imminente", game: "MR", state: "REGISTRATION", format: "DOUBLE", teamCount: 7, maxTeams: 8, daysOffset: 2, closesInHours: 3, teamOffset: 7 },
  { name: "11 Équipes + Petite Finale", game: "OW", state: "REGISTRATION", format: "SINGLE", hasThirdPlaceMatch: true, teamCount: 11, maxTeams: 16, daysOffset: 18 },
  { name: "Survie Inscriptions Impaires", game: "MR", state: "REGISTRATION", format: "SURVIVAL", teamCount: 9, maxTeams: 16, daysOffset: 16, survivalRoundsPerCut: 2 },
  { name: "Suisse Inscriptions", game: "OW", state: "REGISTRATION", format: "SWISS", teamCount: 10, maxTeams: 16, daysOffset: 20, swissTotalRounds: 4 },
  { name: "Tirage au Sort (inscriptions)", randomSeeding: true, game: "OW", state: "REGISTRATION", format: "SINGLE", teamCount: 6, maxTeams: 8, daysOffset: 11, teamOffset: 10 },
  // Les deux bords des conditions d'inscription : aucune exigence, puis
  // l'exigence maximale (tous les joueurs certifiés, roster complet). Le seed
  // insère ses inscriptions directement, donc ces tournois se remplissent quand
  // même — ce qu'ils couvrent est l'**affichage** des conditions et le refus
  // opposé à un joueur qui tente de s'inscrire depuis l'interface.
  { name: "Inscriptions Sans Condition", game: "MR", state: "REGISTRATION", format: "SINGLE", teamCount: 4, maxTeams: 8, daysOffset: 22, registrationDiscordRequirement: "NONE", registrationMinPlayers: 1, teamOffset: 4 },
  { name: "Inscriptions Tous Certifiés", game: "OW", state: "REGISTRATION", format: "SINGLE", teamCount: 3, maxTeams: 8, daysOffset: 24, registrationDiscordRequirement: "ALL_PLAYERS", registrationMinPlayers: 5, teamOffset: 6 },
  // Le compte Blizzard, sur un tournoi Overwatch — le seul jeu où il veut dire
  // quelque chose, et la raison pour laquelle son défaut est `NONE`. Le seed ne
  // rattache le compte que d'un joueur sur deux (motif décalé de celui de la
  // certification Discord) : ce cas oppose donc un vrai refus à une équipe qui
  // remplit pourtant la condition Discord.
  { name: "Inscriptions Blizzard Obligatoire", game: "OW", state: "REGISTRATION", format: "SINGLE", teamCount: 3, maxTeams: 8, daysOffset: 25, registrationBlizzardRequirement: "ALL_PLAYERS", registrationDiscordRequirement: "NONE", registrationMinPlayers: 1, teamOffset: 9 },
  { name: "BG Survie Inscriptions", game: "MR", state: "REGISTRATION", format: "BG_SURVIE", teamCount: 12, maxTeams: 16, daysOffset: 22 },

  // ---- RUNNING · élimination simple (couverture des byes) ------------------
  { name: "Finale Sèche (2 équipes)", game: "OW", state: "RUNNING", format: "SINGLE", teamCount: 2, maxTeams: 2, daysOffset: -1, playWaves: 0 },
  { name: "3 Équipes (1 bye)", game: "MR", state: "RUNNING", format: "SINGLE", teamCount: 3, maxTeams: 4, daysOffset: -1, playWaves: 1, teamOffset: 4 },
  { name: "5 Équipes (3 byes)", game: "OW", state: "RUNNING", format: "SINGLE", teamCount: 5, maxTeams: 8, daysOffset: -2, playWaves: 1, teamOffset: 6 },
  { name: "8 Équipes + Petite Finale", game: "MR", state: "RUNNING", format: "SINGLE", hasThirdPlaceMatch: true, teamCount: 8, maxTeams: 8, daysOffset: -2, playWaves: 2 },
  { name: "16 Équipes (conflits de score)", game: "OW", state: "RUNNING", format: "SINGLE", teamCount: 16, maxTeams: 16, daysOffset: -3, playWaves: 1, conflicts: 2, pendingReports: 2, expiredReports: 1 },
  { name: "17 Équipes (bracket 32)", game: "MR", state: "RUNNING", format: "SINGLE", teamCount: 17, maxTeams: 32, daysOffset: -2, playWaves: 1, teamOffset: 20 },

  // ---- RUNNING · double élimination ---------------------------------------
  { name: "6 Équipes Double", game: "MR", state: "RUNNING", format: "DOUBLE", teamCount: 6, maxTeams: 8, daysOffset: -2, playWaves: 2, teamOffset: 9 },
  { name: "11 Équipes Double", game: "OW", state: "RUNNING", format: "DOUBLE", teamCount: 11, maxTeams: 16, daysOffset: -3, playWaves: 3 },
  { name: "12 Équipes Double (reports)", game: "MR", state: "RUNNING", format: "DOUBLE", teamCount: 12, maxTeams: 16, daysOffset: -4, playWaves: 2, pendingReports: 3, teamOffset: 12 },
  { name: "OW Champions League", game: "OW", state: "RUNNING", format: "DOUBLE", teamCount: 8, maxTeams: 8, daysOffset: -1, playWaves: 1, image: { fit: "COVER" } },

  // ---- RUNNING · diffusion en direct ---------------------------------------
  // Le cas nominal du bouton « Regarder le live » de l'accueil : chaîne
  // officielle + manches castées en automatique, donc réellement à l'antenne.
  { name: "Live Auto (à l'antenne)", launchPhase: true, game: "OW", state: "RUNNING", format: "SINGLE", teamCount: 8, maxTeams: 8, daysOffset: -1, playWaves: 1, teamOffset: 60, live: { url: "https://www.twitch.tv/bluegenji", trigger: "AUTO", matchUrl: "https://www.twitch.tv/bluegenji" }, replays: true, mapDetails: true },
  // Chaîne renseignée mais antenne fermée : les matchs restent « programmés »
  // et ce tournoi ne doit PAS faire apparaître le bouton d'accueil.
  { name: "Live Manuel (hors antenne)", launchPhase: true, game: "MR", state: "RUNNING", format: "SINGLE", teamCount: 8, maxTeams: 8, daysOffset: -2, playWaves: 1, teamOffset: 68, live: { url: "https://www.youtube.com/@bluegenji", trigger: "MANUAL" } },
  // Antenne ouverte à la main, sans lien sur les matchs : badge « en direct »
  // seul, le spectateur passe par la chaîne officielle.
  { name: "Live Manuel (antenne ouverte)", launchPhase: true, game: "OW", state: "RUNNING", format: "DOUBLE", teamCount: 8, maxTeams: 8, daysOffset: -3, playWaves: 1, teamOffset: 76, live: { url: "https://kick.com/bluegenji", trigger: "MANUAL", onAir: true } },
  // Antenne pilotée par le calendrier : l'heure de la manche restante est déjà
  // passée, donc le match est à l'antenne sans que personne n'ait cliqué.
  { name: "Live Horaire (heure passée)", game: "MR", state: "RUNNING", format: "SINGLE", teamCount: 8, maxTeams: 8, daysOffset: -2, playWaves: 1, teamOffset: 84, matchSchedule: { firstRoundHours: -3, hoursPerRound: 1 }, live: { url: "https://www.twitch.tv/bluegenji", trigger: "START_TIME", matchUrl: "https://www.twitch.tv/bluegenji" } },
  // Même configuration, heure à venir : le match reste « programmé » et
  // basculera tout seul à l'horaire — sans requête, minuteur côté client.
  // Check-in des matchs éteint (`MATCH_CHECK_IN_SETTING.md`) : ses manches, à
  // moins de 10 h, n'ont ni rappel 10 h ni check-in à H-15.
  { name: "Live Horaire (heure à venir)", matchCheckIn: false, game: "OW", state: "RUNNING", format: "SINGLE", teamCount: 8, maxTeams: 8, daysOffset: -1, playWaves: 1, teamOffset: 92, matchSchedule: { firstRoundHours: 3, hoursPerRound: 1 }, live: { url: "https://www.youtube.com/@bluegenji", trigger: "START_TIME" } },
  // Calendrier seul, sans diffusion : le cas le plus courant — l'arbitre
  // annonce les horaires d'un plateau étalé sur la journée.
  // Planification par l'arbitrage : un plateau entier à planifier (aucune
  // date), et un second planifié dans le futur (en attente de départ).
  { name: "Planification Arbitre (à planifier)", game: "OW", state: "RUNNING", format: "SWISS", teamCount: 8, maxTeams: 8, daysOffset: -1, swissTotalRounds: 3, playWaves: 0, teamOffset: 108, refereeScheduling: true },
  { name: "Planification Arbitre (en attente)", game: "MR", state: "RUNNING", format: "SINGLE", teamCount: 8, maxTeams: 8, daysOffset: -1, playWaves: 0, teamOffset: 116, refereeScheduling: true, matchSchedule: { firstRoundHours: 2, hoursPerRound: 1 } },
  // Planning des casts et arbitres (CAST_PLANNING.md) : des matchs planifiés
  // étalés sur deux semaines (quatre manches qui se chevauchent, puis une
  // manche tous les quatre jours), et une soirée sans planification des
  // matchs, qui n'est qu'une seule entrée à son début.
  { name: "Planning Casts (sur deux semaines)", game: "OW", state: "RUNNING", format: "SINGLE", teamCount: 8, maxTeams: 8, daysOffset: -1, playWaves: 0, teamOffset: 148, refereeScheduling: true, matchSchedule: { firstRoundHours: 30, hoursPerRound: 96 } },
  { name: "Planning Soirée (sans planification)", game: "MR", state: "REGISTRATION", format: "SINGLE", teamCount: 4, maxTeams: 8, daysOffset: 3, teamOffset: 40 },
  { name: "Plateau Horaires (sans live)", game: "MR", state: "RUNNING", format: "DOUBLE", teamCount: 8, maxTeams: 8, daysOffset: -1, playWaves: 1, teamOffset: 100, matchSchedule: { firstRoundHours: -1, hoursPerRound: 2 } },

  // ---- RUNNING · BlueGenji Survie (endurance puis play-offs) ---------------
  // Capital réduit pour que des éliminations tombent vite, et petit plateau de
  // play-offs pour atteindre la phase finale en quelques vagues.
  { name: "BG Survie 12 Équipes", game: "OW", state: "RUNNING", format: "BG_SURVIE", teamCount: 12, maxTeams: 16, daysOffset: -3, endurancePoints: 3, endurancePlayoffSize: 8, playWaves: 2, teamOffset: 9 },
  { name: "BG Survie Play-offs", game: "MR", state: "RUNNING", format: "BG_SURVIE", teamCount: 10, maxTeams: 16, daysOffset: -5, endurancePoints: 2, endurancePlayoffSize: 8, playWaves: 4, teamOffset: 21 },
  { name: "BG Survie Impaire + Forfait", game: "OW", state: "RUNNING", format: "BG_SURVIE", teamCount: 11, maxTeams: 16, daysOffset: -4, endurancePoints: 3, endurancePlayoffSize: 8, playWaves: 2, forfeits: 1, teamOffset: 33 },
  // BO5 à égalités ouvertes, sans format de play-offs propre (cas du tournoi 19 de
  // production) : son premier tour de play-offs porte une map de départage (`SEED_TIEBREAK_CASES`, `ROUND_MAPS.md`).
  { name: "BG Survie BO5 Égalités Départage", game: "OW", state: "RUNNING", format: "BG_SURVIE", teamCount: 10, maxTeams: 16, daysOffset: -5, endurancePoints: 2, endurancePlayoffSize: 8, playWaves: 4, teamOffset: 21, matchFormat: { type: "BO", value: 5 }, matchFormatDraws: true },
  { name: "BG Survie Terminée", game: "MR", state: "FINISHED", format: "BG_SURVIE", teamCount: 9, maxTeams: 16, daysOffset: -20, endurancePoints: 2, endurancePlayoffSize: 8, teamOffset: 45 },
  // Plafond de manches : gros capital (personne ne tombe à zéro) et format de
  // match connu, les deux conditions pour que la coupe mathématique se
  // déclenche avant la dernière manche. Sans plafond, ce plateau tournerait
  // indéfiniment sans jamais retomber à huit.
  // Le cas du règlement : BO5 sans tiebreaker en qualification (une map nulle
  // peut arrêter la rencontre sur 2-2), vrai FT3 en play-offs.
  { name: "BG Survie Égalités", game: "OW", state: "RUNNING", format: "BG_SURVIE", teamCount: 12, maxTeams: 16, daysOffset: -3, endurancePoints: 9, endurancePlayoffSize: 8, playWaves: 3, matchFormat: { type: "FT", value: 3 }, matchFormatDraws: true, endurancePlayoffFormat: { type: "FT", value: 3 }, teamOffset: 66, mapDetails: true, endurancePartialMatches: 2, forfeits: 1, endurancePenalties: 1 },
  // Play-offs au seul premier tour : les cases à pourvoir de l'arbre final se
  // rendent (`BLUEGENJI_PLAYOFFS_TREE`), à huit puis à seize qualifiées — un
  // volet qui naît entièrement à pourvoir.
  { name: "BG Survie Play-offs Ouverts", game: "OW", state: "RUNNING", format: "BG_SURVIE", teamCount: 10, maxTeams: 16, daysOffset: -2, endurancePoints: 2, endurancePlayoffSize: 8, playWaves: 10, enduranceStopAtPlayoffs: true, teamOffset: 50 },
  { name: "BG Survie Seize Qualifiées", game: "MR", state: "RUNNING", format: "BG_SURVIE", teamCount: 20, maxTeams: 32, daysOffset: -2, endurancePoints: 2, endurancePlayoffSize: 16, playWaves: 10, enduranceStopAtPlayoffs: true, teamOffset: 80 },
  { name: "BG Survie Plafond Manches", game: "OW", state: "RUNNING", format: "BG_SURVIE", teamCount: 20, maxTeams: 32, daysOffset: -3, endurancePoints: 20, endurancePlayoffSize: 8, enduranceMaxRounds: 4, enduranceEarlyExit: true, playWaves: 2, matchFormat: { type: "FT", value: 3 }, teamOffset: 108 },
  { name: "BG Survie Plafond Atteint", game: "MR", state: "FINISHED", format: "BG_SURVIE", teamCount: 16, maxTeams: 32, daysOffset: -18, endurancePoints: 20, endurancePlayoffSize: 8, enduranceMaxRounds: 3, matchFormat: { type: "FT", value: 3 }, teamOffset: 128 },
  // Défaut d'un tournoi neuf : plafond, option décochée — personne n'est écarté avant la dernière manche.
  { name: "BG Survie Plafond Sans Sortie", game: "OW", state: "RUNNING", format: "BG_SURVIE", teamCount: 20, maxTeams: 32, daysOffset: -2, endurancePoints: 20, endurancePlayoffSize: 8, enduranceMaxRounds: 4, playWaves: 2, matchFormat: { type: "FT", value: 3 }, teamOffset: 140 },

  // ---- RUNNING · coup d'envoi sans adversaires (clôture immédiate) ---------
  // Insérés « en cours » et sans le moindre match : le seed ne simule rien en
  // dessous de deux engagées. C'est la première synchronisation qui les clôt et
  // sacre l'unique engagée, quel que soit le format — voir
  // `docs/features/UNDERFILLED_TOURNAMENTS.md`.
  { name: "Départ Sans Inscrit", game: "OW", state: "RUNNING", format: "SWISS", teamCount: 0, maxTeams: 8, daysOffset: -1, swissTotalRounds: 3 },
  { name: "Départ à Une Seule Engagée", game: "MR", state: "RUNNING", format: "BG_SURVIE", teamCount: 1, maxTeams: 8, daysOffset: -1, teamOffset: 90 },

  // ---- RUNNING · ronde suisse ---------------------------------------------
  { name: "Suisse 8 Équipes", game: "OW", state: "RUNNING", format: "SWISS", teamCount: 8, maxTeams: 8, daysOffset: -2, swissTotalRounds: 3, playWaves: 1 },
  { name: "Suisse 9 Équipes (bye)", game: "MR", state: "RUNNING", format: "SWISS", teamCount: 9, maxTeams: 16, daysOffset: -3, swissTotalRounds: 4, playWaves: 2, teamOffset: 14 },
  { name: "Suisse 16 Équipes (reports)", game: "OW", state: "RUNNING", format: "SWISS", teamCount: 16, maxTeams: 16, daysOffset: -4, swissTotalRounds: 4, playWaves: 1, pendingReports: 2, conflicts: 1, pausedReports: 1 },
  // Ronde **entièrement** tranchée par le délai : les deux matchs de la ronde 1
  // portent un report unique dont le délai a expiré, et aucun n'est joué. Rien
  // ne rapportera donc plus de score ici — seul l'entretien passif peut faire
  // avancer ce tournoi, et il doit réconcilier derrière lui pour poser la ronde
  // suivante. Sans cela le tournoi reste « en cours » à jamais, et sort même du
  // champ de `findTournamentsNeedingSync` : plus rien ne le revisite. Le cas
  // n'existait pour aucun format à classement — le seul « délai expiré » de la
  // matrice était en élimination, où le plateau se propage tout seul.
  { name: "Suisse Ronde Expirée", game: "MR", state: "RUNNING", format: "SWISS", teamCount: 4, maxTeams: 4, daysOffset: -2, swissTotalRounds: 2, playWaves: 0, expiredReports: 2, teamOffset: 24 },

  // ---- RUNNING · survie : matrice effectif impair (barrage) × cadence ------
  { name: "Survie 3 Équipes (barrage)", game: "MR", state: "RUNNING", format: "SURVIVAL", teamCount: 3, maxTeams: 4, daysOffset: -1, survivalRoundsPerCut: 1, playWaves: 1 },
  { name: "Survie 5 Équipes (barrage)", game: "OW", state: "RUNNING", format: "SURVIVAL", teamCount: 5, maxTeams: 8, daysOffset: -1, survivalRoundsPerCut: 2, playWaves: 2, teamOffset: 3 },
  { name: "Survie 7 Équipes (barrage)", game: "MR", state: "RUNNING", format: "SURVIVAL", teamCount: 7, maxTeams: 8, daysOffset: -2, survivalRoundsPerCut: 1, playWaves: 2 },
  { name: "Survie 9 Équipes (cadence 3)", game: "OW", state: "RUNNING", format: "SURVIVAL", teamCount: 9, maxTeams: 16, daysOffset: -2, survivalRoundsPerCut: 3, playWaves: 3, teamOffset: 8 },
  { name: "Survie 11 Équipes (barrage)", game: "MR", state: "RUNNING", format: "SURVIVAL", teamCount: 11, maxTeams: 16, daysOffset: -3, survivalRoundsPerCut: 2, playWaves: 3 },
  { name: "Survie 15 Équipes (barrage)", game: "OW", state: "RUNNING", format: "SURVIVAL", teamCount: 15, maxTeams: 16, daysOffset: -3, survivalRoundsPerCut: 2, playWaves: 2, teamOffset: 11 },
  { name: "Survie 21 Équipes (barrage)", game: "MR", state: "RUNNING", format: "SURVIVAL", teamCount: 21, maxTeams: 32, daysOffset: -4, survivalRoundsPerCut: 1, playWaves: 2, teamOffset: 25 },
  // Effectifs pairs : aucun barrage, coupe classique par deux
  { name: "Survie 8 Équipes (pair)", game: "OW", state: "RUNNING", format: "SURVIVAL", teamCount: 8, maxTeams: 8, daysOffset: -2, survivalRoundsPerCut: 1, playWaves: 2 },
  { name: "Survie 10 Équipes (reports)", game: "MR", state: "RUNNING", format: "SURVIVAL", teamCount: 10, maxTeams: 16, daysOffset: -2, survivalRoundsPerCut: 2, playWaves: 2, pendingReports: 2, conflicts: 1, teamOffset: 30 },
  // Cadence en deux temps : première coupe retardée, puis intervalle plus court
  { name: "Survie 1re Coupe Tardive", game: "OW", state: "RUNNING", format: "SURVIVAL", teamCount: 12, maxTeams: 16, daysOffset: -3, survivalRoundsBeforeFirstCut: 4, survivalRoundsPerCut: 1, playWaves: 3, teamOffset: 40 },
  { name: "Survie 1re Coupe Immédiate", game: "MR", state: "RUNNING", format: "SURVIVAL", teamCount: 10, maxTeams: 16, daysOffset: -2, survivalRoundsBeforeFirstCut: 1, survivalRoundsPerCut: 3, playWaves: 2, teamOffset: 52 },
  // Forfaits : rééquilibrage à la coupe suivante
  { name: "Survie 12 Équipes (1 forfait)", game: "OW", state: "RUNNING", format: "SURVIVAL", teamCount: 12, maxTeams: 16, daysOffset: -3, survivalRoundsPerCut: 2, playWaves: 2, forfeits: 1 },
  { name: "Survie 16 Équipes (2 forfaits)", game: "MR", state: "RUNNING", format: "SURVIVAL", teamCount: 16, maxTeams: 16, daysOffset: -4, survivalRoundsPerCut: 2, playWaves: 3, forfeits: 2, teamOffset: 18 },

  // ---- RUNNING · gros brackets (perf + scroll) ----------------------------
  { name: "64 Équipes Simple (en cours)", game: "OW", state: "RUNNING", format: "SINGLE", teamCount: 64, maxTeams: 64, daysOffset: -2, playWaves: 3 },
  { name: "64 Équipes Double (en cours)", game: "MR", state: "RUNNING", format: "DOUBLE", teamCount: 64, maxTeams: 64, daysOffset: -2, playWaves: 4 },
  { name: "128 Équipes Simple (en cours)", game: "OW", state: "RUNNING", format: "SINGLE", teamCount: 128, maxTeams: 128, daysOffset: -3, playWaves: 4 },
  { name: "128 Équipes Double (en cours)", game: "MR", state: "RUNNING", format: "DOUBLE", teamCount: 128, maxTeams: 128, daysOffset: -3, playWaves: 5 },

  // ---- FINISHED : palmarès, leaderboard, ticker ---------------------------
  { name: "OW Spring Clash", game: "OW", state: "FINISHED", format: "SINGLE", teamCount: 8, maxTeams: 8, daysOffset: -30, image: { fit: "COVER", focusX: 70, focusY: 50 } },
  { name: "Marvel Rivals Open", game: "MR", state: "FINISHED", format: "SINGLE", hasThirdPlaceMatch: true, teamCount: 4, maxTeams: 4, daysOffset: -20, teamOffset: 4 },
  { name: "OW Winter Cup", game: "OW", state: "FINISHED", format: "DOUBLE", teamCount: 8, maxTeams: 8, daysOffset: -60, teamOffset: 6 },
  { name: "Marvel Rivals Pro Series", game: "MR", state: "FINISHED", format: "DOUBLE", teamCount: 16, maxTeams: 16, daysOffset: -45 },
  { name: "Legacy 11 Équipes (byes)", game: "OW", state: "FINISHED", format: "SINGLE", teamCount: 11, maxTeams: 16, daysOffset: -75, teamOffset: 10 },
  { name: "Suisse Finale 8", game: "MR", state: "FINISHED", format: "SWISS", teamCount: 8, maxTeams: 8, daysOffset: -35, swissTotalRounds: 3, teamOffset: 2 },
  { name: "Survie Championnat 12", game: "OW", state: "FINISHED", format: "SURVIVAL", teamCount: 12, maxTeams: 16, daysOffset: -40, survivalRoundsPerCut: 2 },
  { name: "Survie Last Stand 8", game: "MR", state: "FINISHED", format: "SURVIVAL", teamCount: 8, maxTeams: 8, daysOffset: -28, survivalRoundsPerCut: 1, teamOffset: 8 },
  { name: "Survie Barrage 7 (terminé)", game: "OW", state: "FINISHED", format: "SURVIVAL", teamCount: 7, maxTeams: 8, daysOffset: -15, survivalRoundsPerCut: 2, teamOffset: 13 },

  // ---- SOLO : tournois individuels (les joueurs s'inscrivent eux-mêmes) ---
  { name: "Solo Inscriptions Ouvertes", game: "OW", state: "REGISTRATION", participantType: "SOLO", format: "SINGLE", teamCount: 6, maxTeams: 16, daysOffset: 11 },
  { name: "Solo 8 Joueurs (simple élim.)", game: "MR", state: "RUNNING", participantType: "SOLO", format: "SINGLE", teamCount: 8, maxTeams: 8, daysOffset: -2, playWaves: 2, teamOffset: 8 },
  { name: "Solo Suisse Terminé", game: "OW", state: "FINISHED", participantType: "SOLO", format: "SWISS", teamCount: 8, maxTeams: 8, daysOffset: -18, swissTotalRounds: 3, teamOffset: 16 },
  // Format Duel / Arcade (DUEL_ARCADE.md) : le duel Widowmaker 1v1 — BO1, la
  // carte au premier à 5 points. Aucun match joué : le premier tour attend un
  // report (« 5 – 3 »), refusé hors de la règle.
  { name: "Duel Arcade Widow (premier à 5)", game: "OW", state: "RUNNING", participantType: "SOLO", format: "SINGLE", teamCount: 4, maxTeams: 4, daysOffset: -1, playWaves: 0, teamOffset: 24, matchFormat: { type: "BO", value: 1 }, mapPointTarget: 5 },
  // Points réglés carte par carte (DUEL-MAP-POINTS) : BO3 au premier à 5, dont
  // le premier tour joue la carte 2 au premier à 3 et la décisive au premier à 7
  // (`lib/server/seed/point-targets.ts`). Aucun match joué.
  { name: "Duel Arcade BO3 (points par carte)", game: "OW", state: "RUNNING", participantType: "SOLO", format: "SINGLE", teamCount: 4, maxTeams: 4, daysOffset: -1, playWaves: 0, teamOffset: 20, matchFormat: { type: "BO", value: 3 }, mapPointTarget: 5 },

  // ---- MULTI : tournois multi-phases -------------------------------------------
  {
    name: "Multi Inscriptions (Suisse → Survie → Double)",
    game: "OW",
    state: "REGISTRATION",
    format: "MULTI",
    teamCount: 32,
    maxTeams: 32,
    daysOffset: 5,
    teamOffset: 60,
    phases: [
      {
        format: "SWISS",
        qualifierMode: "PERCENT",
        qualifierValue: 50,
        swissTotalRounds: 3,
      },
      {
        format: "SURVIVAL",
        qualifierMode: "COUNT",
        qualifierValue: 8,
        survivalRoundsPerCut: 2,
      },
      {
        format: "DOUBLE",
        qualifierMode: "COUNT",
        qualifierValue: 8,
      },
    ],
  },
  {
    name: "Multi En Cours Phase 1 (Suisse)",
    game: "MR",
    state: "RUNNING",
    format: "MULTI",
    teamCount: 24,
    maxTeams: 24,
    daysOffset: -2,
    playWaves: 2,
    teamOffset: 70,
    phases: [
      {
        format: "SWISS",
        qualifierMode: "PERCENT",
        qualifierValue: 50,
        swissTotalRounds: 3,
      },
      {
        format: "SURVIVAL",
        qualifierMode: "COUNT",
        qualifierValue: 8,
        survivalRoundsPerCut: 2,
      },
      {
        format: "DOUBLE",
        qualifierMode: "COUNT",
        qualifierValue: 8,
      },
    ],
  },
  {
    name: "Multi En Cours Phase Finale (Double)",
    game: "OW",
    state: "RUNNING",
    format: "MULTI",
    teamCount: 8,
    maxTeams: 8,
    daysOffset: -3,
    playWaves: 1,
    teamOffset: 80,
    phases: [
      {
        format: "SWISS",
        qualifierMode: "PERCENT",
        qualifierValue: 50,
        swissTotalRounds: 3,
      },
      {
        format: "SURVIVAL",
        qualifierMode: "COUNT",
        qualifierValue: 8,
        survivalRoundsPerCut: 2,
      },
      {
        format: "DOUBLE",
        qualifierMode: "COUNT",
        qualifierValue: 8,
      },
    ],
  },
  {
    name: "Multi Terminé (3 phases)",
    game: "MR",
    state: "FINISHED",
    format: "MULTI",
    teamCount: 20,
    maxTeams: 20,
    daysOffset: -25,
    teamOffset: 90,
    phases: [
      {
        format: "SWISS",
        qualifierMode: "PERCENT",
        qualifierValue: 50,
        swissTotalRounds: 3,
      },
      {
        format: "SURVIVAL",
        qualifierMode: "COUNT",
        qualifierValue: 10,
        survivalRoundsPerCut: 2,
      },
      {
        format: "DOUBLE",
        qualifierMode: "COUNT",
        qualifierValue: 10,
      },
    ],
  },
  {
    name: "Multi Phase Zéro Sautée (COUNT > pool)",
    game: "OW",
    state: "REGISTRATION",
    format: "MULTI",
    teamCount: 12,
    maxTeams: 12,
    daysOffset: 8,
    teamOffset: 100,
    phases: [
      {
        format: "SWISS",
        qualifierMode: "COUNT",
        qualifierValue: 64,
        swissTotalRounds: 3,
      },
      {
        format: "DOUBLE",
        qualifierMode: "COUNT",
        qualifierValue: 12,
      },
    ],
  },

  // ---- Formats de match (BO / FT) -----------------------------------------
  // Trois tournois pour vérifier que la contrainte de score suit le tournoi et
  // pas le format de bracket : elle s'applique aussi bien à un arbre qu'à une
  // ronde suisse ou à la survie, et cohabite avec les tournois en score libre.
  { name: "BO5 Élimination", game: "OW", state: "RUNNING", format: "SINGLE", teamCount: 8, maxTeams: 8, daysOffset: -2, playWaves: 2, teamOffset: 30, matchFormat: { type: "BO", value: 5 } },
  { name: "FT3 Ronde Suisse", game: "MR", state: "RUNNING", format: "SWISS", teamCount: 8, maxTeams: 8, daysOffset: -3, playWaves: 2, swissTotalRounds: 3, teamOffset: 44, matchFormat: { type: "FT", value: 3 } },
  // Vrai Bo3 en arbre : son premier tour encore ouvert porte une map de départage (`SEED_TIEBREAK_CASES`, `ROUND_MAPS.md`).
  { name: "BO3 Élimination", game: "OW", state: "RUNNING", format: "SINGLE", teamCount: 8, maxTeams: 8, daysOffset: -2, playWaves: 1, teamOffset: 36, matchFormat: { type: "BO", value: 3 } },
  { name: "BO3 Survie (terminé)", game: "OW", state: "FINISHED", format: "SURVIVAL", teamCount: 8, maxTeams: 8, daysOffset: -20, survivalRoundsPerCut: 2, teamOffset: 58, matchFormat: { type: "BO", value: 3 } },

  // ---- Poules (GROUP_STAGE.md) : calque du Short Strike, un cas par état. En fin de liste : le tirage
  // des autres dépend de leur rang.
  ...(
    [
      { name: "Poules En Cours", stop: "POOLS", state: "RUNNING", daysOffset: -6, teamOffset: 12 },
      { name: "Poules Barrage Dû", stop: "TIEBREAK", state: "RUNNING", daysOffset: -21, teamOffset: 20 },
      { name: "Poules Tableau Lancé", stop: "BRACKET", state: "RUNNING", daysOffset: -28, teamOffset: 28 },
      { name: "Poules Terminé", stop: "FINISHED", state: "FINISHED", daysOffset: -40, teamOffset: 64 },
    ] as const
  ).map(({ stop, ...rest }): TournamentDef => ({ ...SHORT_STRIKE, ...rest, groupScript: { stop } })),
  // Sept équipes : une poule de trois (une équipe au repos par manche), et un abandon.
  {
    ...SHORT_STRIKE,
    name: "Poules Impaires (abandon)",
    state: "RUNNING",
    teamCount: 7,
    daysOffset: -5,
    teamOffset: 72,
    groupScript: { stop: "POOLS", forfeitSeed: 4 },
  },
  { ...SHORT_STRIKE, name: "Poules Inscriptions", state: "REGISTRATION", teamCount: 6, daysOffset: 9, teamOffset: 80 },
];
