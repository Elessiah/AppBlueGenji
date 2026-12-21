import { failureDiagnostic } from "@/lib/server/failure-reason";
import type { PoolConnection, ResultSetHeader, RowDataPacket } from "mysql2/promise";
import type {
  FinishedTournamentTotals,
  TournamentBuckets,
  TournamentCard,
  TournamentDetail,
  TournamentFormat,
  TournamentGame,
  MatchProposalMaps,
  TournamentSnapshot,
  TournamentState,
  MatchStatus,
  TournamentViewerContext,
  PhaseFormat,
} from "@/lib/shared/types";
import { getDatabase, withConnection, type SqlParams } from "@/lib/server/database";
import { getUserActiveTeam } from "@/lib/server/teams/roster";
import { parseMatchFormat, type MatchFormat } from "@/lib/shared/match-format";
import { isSoloTournament, toParticipantType, type ParticipantType } from "@/lib/shared/participants";
import {
  parseRegistrationFilters,
  type RegistrationFilters,
} from "@/lib/shared/registration-filters";
import { checkEntrantEligibility } from "./registration-eligibility";
import type { PhaseConfig } from "@/lib/shared/tournament-phases";
import { hasTeamManagementRole } from "@/lib/shared/team-roles";
import { canDeclareTeamReady, type UnreadyTeams } from "@/lib/shared/match-launch";
import { canViewTournament } from "@/lib/shared/tournament-visibility";
import { isMatchPlayed } from "@/lib/shared/match-outcome";
import { computeTournamentState as sharedComputeTournamentState } from "@/lib/shared/tournament-state";
import { parseTournamentDates } from "./validation";
import type { TournamentListRow, TournamentRow } from "./_internal";

// Internal types
export type { TournamentRow, RegistrationRow, MatchRow, TournamentListRow } from "./_internal";
export { mapCard, mapMatch, statusFromTeams } from "./_internal";

// State management
export { computeTournamentState, syncTournamentState, hasPendingStateTransition } from "./state";

// Registration (registerCurrentUserTeam is wrapped as public API function)
export { canUserRegister, resolveUserEntrantTeamId } from "./registration";
export type { UserEntrant } from "./registration";

// Bracket generation
export { createBracketIfMissing } from "./bracket-generator";

// Aperçu du plateau avant le lancement (staff + cast)
export { loadTournamentPreview, isPreviewableState } from "./preview";

// Scoring
export { reportMatchScore, finalizeMatch } from "./scoring";

// Admin (adminResolveMatch is wrapped as public API function)
export { adminSaveMatchScores, checkDownstreamMatchesHaveNoScores } from "./admin";
import { assertMatchSavable, assertSaveEntryFits } from "./save-guard";

// Suppression définitive (administrateurs)
export { deleteTournament } from "./deletion";
export type { DeletedTournament } from "./deletion";

// Notifications
export {
  publishUpdatedEvent,
  publishScoreReportedEvent,
  publishScoreResolvedEvent,
} from "./notifications";

// Journal Discord (voir ./bot-logs)
export { queueBotLog, flushBotLogs, discardBotLogs } from "./bot-logs";

// Repository
export {
  loadTournamentRow,
  loadRegisteredTeamIds,
  createMatch,
  setMatchParticipants,
  updateTournamentState,
  updateTournamentBracketSize,
  finishTournament,
  getRegistrationRows,
  getMatchRows,
  getTournamentListRow,
  hasExistingMatches,
  deleteAllMatches,
  resetRegistrationRanks,
} from "./repository";

// Cache de la liste publique (voir ./list-cache)
export { invalidateTournamentLists, TOURNAMENT_LIST_TTL_MS } from "./list-cache";

// Cache de l'aperçu du plateau (voir ./preview-cache).
//
// `getTournamentPreview` n'est **pas** réexporté : il rend un contenu réservé
// aux permissions `tournaments` et `casting`, sans rien qui le rappelle dans sa
// signature. Le seul chemin vers l'aperçu passe donc par
// `getTournamentViewerContext`, qui exige ce droit — un appelant ne peut pas
// l'oublier.
export { invalidateTournamentPreview } from "./preview-cache";

// Instantané partagé (voir ./snapshot)
//
// Ni `getTournamentSnapshot` ni `getTournamentSnapshotFrame` ne sont réexportés,
// **délibérément** : aucun des deux ne consulte `start_visibility_at`, et la
// trame contient l'instantané entier. Une route qui les appellerait servirait
// un tournoi non publié à qui devine son identifiant. Le seul chemin offert au
// dehors est `getVisibleTournamentSnapshot` (plus bas), qui exige les droits du
// lecteur — même précaution que pour `getTournamentPreview` ci-dessus.
//
// La salle de diffusion (`lib/server/tournament-broadcast.ts`) est la seule à
// avoir besoin de la trame, et l'importe directement de `./snapshot` : elle ne
// sert que des abonnés que la route du flux a déjà laissés passer.
export { invalidateTournamentSnapshot, SNAPSHOT_TTL_MS } from "./snapshot";
export type { TournamentSnapshotFrame } from "./snapshot";

// Byes
export { tryAutoResolveByes } from "./byes";

// Finalization
export { finalizeTournamentIfDone, resolveExpiredScoreReports } from "./finalization";

// Édition
export { loadEditableTournament, updateTournament } from "./edit";
export type { EditableTournamentValues } from "./edit";

// Swiss
export {
  initializeSwissTournament,
  generateSwissRound,
  reconcileSwiss,
  forfeitSwissTeam,
  loadSwissMeta,
} from "./swiss";

// Tournoi annuel
export { forfeitEnduranceTeam } from "./bg-survie/forfeit";
export { loadEnduranceMeta } from "./bg-survie/meta";
export { startEndurancePlayoffs } from "./bg-survie/playoffs";
export { initializeEnduranceTournament, generateEnduranceRound } from "./bg-survie/qualification";
export { reconcileEndurance } from "./bg-survie/reconcile";

// Phases (Multi)
export {
  initializeMultiTournament,
  startPhase,
  reconcilePhases,
  finalizeMultiTournament,
  loadPhasesForDetail,
} from "./phases";

// Public API functions
import { syncTournamentState } from "./state";
import {
  registerCurrentUserTeam as registerTeamInternal,
  registerTeamsByIds as registerTeamsByIdsInternal,
  lockTournamentRow,
  resolveUserEntrant,
  resolveUserEntrantTeamId,
  type UserEntrant,
} from "./registration";
import { sqlPlaceholders } from "@/lib/server/sql-placeholders";
import { resolveExpiredScoreReports, finalizeTournamentIfDone } from "./finalization";
import { tryAutoResolveByes } from "./byes";
import { mapCard, mapScoreReport } from "./_internal";
import { loadCardSummaries, type CardSummary } from "./list-summary";
import { getTournamentListRow, loadTournamentRow } from "./repository";
import { reportMatchScore, type ProposalConfirmation, type SeenOpponentReport } from "./scoring";
import { loadFreshMatchProposals, loadViewerProposals, proposalMatches } from "./match-maps";
import type { MatchMapInput } from "@/lib/shared/match-maps";
import { isMissingTableError } from "@/lib/server/mysql-errors";
import { isReplayableContention, replayPause, retryOnDeadlock } from "./deadlock-retry";
import type { AdminResolveEntry, AdminScoreEntry, AutoValidationPause } from "./admin";
import {
  publishMatchUpdatedEvent,
  publishStandingsReplayedEvent,
  publishUpdatedEvent,
  publishScoreReportedEvent,
  publishScoreResolvedEvent,
} from "./notifications";
import { discardBotLogs, flushBotLogs, markResultValidatedByStaff, queueBotLog } from "./bot-logs";
import { isUnsettled, releaseWithServerLockWait, rollbackKeepingError } from "./lock-wait";
import { getTournamentSnapshot } from "./snapshot";
import { cachedTournamentList, invalidateTournamentLists } from "./list-cache";
import { invalidateProfilelessPlayers } from "@/lib/server/ranking-cache";
import { getTournamentPreview } from "./preview-cache";
import { dispatchDueMatchReminders } from "./match-reminders";
import { dispatchMatchVoiceChannels } from "./match-voice";
import { dispatchDueRoundMapsNotices } from "./round-maps-notice";
import { dispatchMatchStartNotices, notifyScoreToConfirm } from "./player-pushes";
import { dispatchLobbyBriefs } from "./lobby-brief";
import { dispatchNewMatchNotices } from "./new-match-notices";
import { dispatchLiveAnnouncements } from "./live-announcements";
import { purgeExpiredConnectionLogs } from "@/lib/server/connection-logs";
import { maintainSiteVisitRetention } from "@/lib/server/site-visits-service";
import { lockGroupPhaseMatches } from "./group-phase-lock";
import { findSyncCandidates, type SyncCandidate } from "./sync-scope";
import { FINISHED_TOURNAMENTS_LIST_LIMIT } from "@/lib/shared/constants";
import { earliestReport, isScoreDisputed, type ReportInstant } from "@/lib/shared/score-dispute";
import type { StaffActor } from "@/lib/shared/log-privacy";
import {
  alertSelfCorrectedResult,
  alertSelfImposedForfeit,
  alertSelfPausedValidation,
  alertSelfResolvedDispute,
  type DisputeBeforeResolution,
} from "./dispute-self-resolution";
import { loadViewerIdentityBlocks } from "./match-launch";
import { loadRefereeNames, markViewerReferee, NO_REFEREE_NAMES, type RefereeNamesRead } from "./referee-names";
import {
  cachedCertificationPrompt,
  finalCertificationPrompt,
  loadCertificationPrompt,
  peekCertificationPrompt,
} from "./certification-prompt";
import { battletagRelevantFor, type CertificationPrompt } from "@/lib/shared/certification-prompt";

let pendingSync: Promise<void> | null = null;
let lastSyncAt = 0;
/**
 * Étranglement de la synchronisation d'états.
 *
 * Chaque passe entretient les tournois qui ont quelque chose à faire (plateau
 * manquant, byes, reports expirés, finalisation) : à une seconde d'intervalle,
 * une poignée de visiteurs suffisait à la faire tourner en continu. Quinze
 * secondes suffisent largement — l'affichage, lui, ne l'attend plus : le client
 * fait basculer l'état à l'heure exacte tout seul
 * (`lib/shared/tournament-state.ts`), et la page d'un tournoi déclenche sa
 * propre bascule à la lecture (`./snapshot`).
 */
const SYNC_THROTTLE_MS = 15_000;

const SYNC_ATTEMPTS = 3;

/**
 * Une passe de synchronisation d'un tournoi, dans sa transaction. Un
 * interblocage (l'entretien des lancements relit l'éligibilité en
 * `LOCK IN SHARE MODE` sur `bg_users` après le verrou du match, ordre inverse
 * de la suppression de compte) est rejoué comme une écriture
 * (`isReplayableContention`) ; un échec restant est journalisé — sans donnée
 * personnelle : l'identifiant du tournoi et le code du serveur — au lieu d'être
 * avalé jusqu'au balayage suivant.
 */
async function syncOneTournament(
  connection: PoolConnection,
  { id: tournamentId, lockFirst, groupPhaseId }: SyncCandidate,
): Promise<"changed" | "launches" | "none" | "failed"> {
  for (let attempt = 1; ; attempt += 1) {
    const startedAt = Date.now();
    try {
      await connection.beginTransaction();
      // Avant le départ, l'entretien lit puis écrit les inscrites (tirage au
      // sort, semis au coup d'envoi) : verrou du tournoi **en toute première
      // instruction** (CLAUDE.md), sans quoi deux passes concurrentes
      // figeraient un instantané d'avant le travail de l'autre
      // (`RANDOM_SEEDING.md`). L'état vient du repérage (`SyncCandidate`).
      // L'entretien d'un tournoi en cours garde son ordre (matchs d'abord) : le
      // verrou du tournoi en tête y croiserait les gestes des joueurs — sauf en
      // poules, où ils le prennent d'abord eux aussi (`./group-phase-lock`).
      if (lockFirst) await lockTournamentRow(connection, tournamentId);
      if (groupPhaseId !== null) await lockGroupPhaseMatches(connection, tournamentId, groupPhaseId);
      const { stateChanged, contentChanged, launchesChanged } = await syncTournamentState(connection, tournamentId);
      await connection.commit();
      flushBotLogs(connection);
      // `contentChanged` autant que `stateChanged` : un plateau créé ou une
      // manche tranchée par le délai ne déplace pas le tournoi d'un état,
      // mais c'est bien ce que les spectateurs attendent de voir. La
      // publication reste **après le commit**. `publishUpdatedEvent` vide tout
      // l'accueil, son direct compris : un lancement de la même passe y est
      // couvert ; un lancement seul ne concerne que le plateau du tournoi.
      if (stateChanged || contentChanged) return "changed";
      return launchesChanged ? "launches" : "none";
    } catch (error) {
      // Un `ROLLBACK` raté (connexion tombée) est journalisé, et la
      // connexion détruite au retour plutôt que rendue au pool avec une
      // transaction peut-être ouverte.
      await rollbackKeepingError(connection);
      if (
        !isUnsettled(connection) &&
        attempt < SYNC_ATTEMPTS &&
        isReplayableContention(error, Date.now() - startedAt)
      ) {
        await replayPause();
        continue;
      }
      console.warn(
        `[tournaments] synchronisation du tournoi ${tournamentId} abandonnée : ${failureDiagnostic(error)}`,
      );
      return "failed";
    } finally {
      discardBotLogs(connection);
    }
  }
}

/**
 * Entretien de fond des tournois.
 *
 * Deux principes, tirés d'une passe qui prenait des minutes sur une base de
 * démonstration et tenait derrière elle toute écriture sur `bg_tournaments` :
 *
 * 1. **On ne visite que ce qui a quelque chose à faire.** `findTournamentsNeedingSync`
 *    (`./sync-scope`) réduit la passe aux tournois dont un jalon de calendrier
 *    est franchi ou dont une tâche d'entretien est réellement due. Un plateau
 *    en cours, sans bye ni report expiré, ne coûte plus rien.
 * 2. **Une transaction par tournoi.** L'ancienne passe n'en ouvrait qu'une, pour
 *    tous : sa durée était la somme des entretiens, et un verrou de plusieurs
 *    minutes en découlait. Les tournois sont indépendants — le découpage ne
 *    perd aucune garantie, et il borne le verrou à un seul d'entre eux.
 *
 * L'échec d'un tournoi n'emporte donc pas les suivants : sa transaction est
 * défaite, ses lignes de journal jetées, et la passe continue. L'entretien est
 * de toute façon idempotent, le prochain balayage le retrouvera.
 *
 * Exportée pour les tests seulement : `listTournamentBuckets` la lance sans
 * l'attendre, si bien qu'on ne pourrait pas observer la fin d'une passe par elle.
 */
export async function syncVisibleTournaments(): Promise<void> {
  if (pendingSync) return pendingSync;
  if (Date.now() - lastSyncAt < SYNC_THROTTLE_MS) return;

  pendingSync = (async () => {
    const db = await getDatabase();
    const connection = await db.getConnection();
    const changedIds: number[] = [];
    const launchIds: number[] = [];

    try {
      // Hors transaction : c'est une lecture de repérage, et l'ouvrir dans une
      // transaction rendrait à la première la durée qu'on vient de lui retirer.
      const candidates = await findSyncCandidates(connection);

      for (const candidate of candidates) {
        const tournamentId = candidate.id;
        const outcome = await syncOneTournament(connection, candidate);
        if (outcome === "changed") changedIds.push(tournamentId);
        else if (outcome === "launches") launchIds.push(tournamentId);
        // Transaction peut-être encore ouverte : le `START TRANSACTION` du
        // tournoi suivant validerait en silence les écritures défaites. La
        // passe s'arrête ; le balayage suivant reprend les autres.
        if (isUnsettled(connection)) break;
      }
    } finally {
      await releaseWithServerLockWait(connection);
    }

    for (const id of changedIds) {
      publishUpdatedEvent(id);
    }
    for (const id of launchIds) {
      publishMatchUpdatedEvent(id, { landingLive: true });
    }
  })();

  try {
    await pendingSync;
  } finally {
    lastSyncAt = Date.now();
    pendingSync = null;
  }
}

export async function createTournament(
  organizerUserId: number,
  payload: {
    name: string;
    description: string | null;
    format: TournamentFormat;
    game?: "OW" | "MR";
    /** `SOLO` = tournoi individuel (défaut `TEAM`). */
    participantType?: ParticipantType;
    maxTeams: number;
    startVisibilityAt: string;
    registrationOpenAt: string;
    registrationCloseAt: string;
    startAt: string;
    hasThirdPlaceMatch?: boolean;
    swissTotalRounds?: number | null;
    swissPointsWin?: number | null;
    swissPointsDraw?: number | null;
    swissPointsLoss?: number | null;
    /** Format des matchs (BO5, FT3…) ; `null` = saisie de score libre. */
    matchFormat?: MatchFormat | null;
    /**
     * Tournoi annuel : format de l'arbre final (`null` = celui du tournoi).
     * Il existe parce que la phase qualificative peut, elle, se jouer avec des
     * égalités — ce qu'une élimination directe ne sait pas trancher.
     */
    endurancePlayoffFormat?: MatchFormat | null;
    /** Tournoi annuel : capital d'endurance et barème (null = défauts). */
    endurancePoints?: number | null;
    enduranceWinDelta?: number | null;
    enduranceLossDelta?: number | null;
    endurancePlayoffSize?: number | null;
    /** Plafond de manches qualificatives (null = phase à durée libre). */
    enduranceMaxRounds?: number | null;
    /** Sortie « hors course » anticipée (Tournoi annuel) ; absente = option éteinte. */
    enduranceEarlyExit?: boolean | null;
    /**
     * Phases du format MULTI, brutes (non normalisées : `position`, `name`…
     * peuvent être absents) — voir `normalizePhaseConfigs` juste en dessous,
     * qui les complète avant validation et insertion.
     */
    phases?: readonly Partial<PhaseConfig>[];
    /**
     * Conditions d'inscription (`lib/shared/registration-filters.ts`). Absentes
     * = les défauts du module — « au moins un Discord vérifié », aucune exigence
     * Blizzard, et cinq joueurs.
     */
    registrationFilters?: RegistrationFilters | null;
    /** Matchs planifiés par l'arbitrage ; absent = option éteinte. */
    refereeScheduling?: boolean | null;
    /** Phase de lancement des matchs ; absente = option éteinte (le défaut). */
    launchPhase?: boolean | null;
    /** Tirage au sort de l'ordre de départ ; absent = option éteinte (le défaut). */
    randomSeeding?: boolean | null;
    /** Salons vocaux d'équipe ; absents = option éteinte (le défaut). */
    teamVoiceChannels?: boolean | null;
    /** Check-in des matchs ; absent = allumé (le défaut), seul `false` l'éteint. */
    matchCheckIn?: boolean | null;
    /** Format Duel / Arcade : points par carte ; absent / `null` = format éteint. */
    mapPointTarget?: number | null;
  },
): Promise<number> {
  const db = await getDatabase();
  const connection = await db.getConnection();

  try {
    await connection.beginTransaction();

    // Une seule analyse des quatre jalons : `parseTournamentDates` contrôle
    // l'ordre et rend les `Date` qu'on insère juste après.
    const dates = parseTournamentDates({
      startVisibilityAt: payload.startVisibilityAt,
      registrationOpenAt: payload.registrationOpenAt,
      registrationCloseAt: payload.registrationCloseAt,
      startAt: payload.startAt,
    });
    if (dates.error) throw new Error(dates.error);

    const { startVisibilityAt, registrationOpenAt, registrationCloseAt, startAt } = dates.value;

    const { computeTournamentState } = await import("./state");

    const temporaryState: TournamentState = computeTournamentState({
      state: "UPCOMING",
      finished_at: null,
      registration_open_at: registrationOpenAt,
      registration_close_at: registrationCloseAt,
      start_at: startAt,
    });

    // La neutralisation hors `SINGLE` vit dans `validateTournamentInput`, seul
    // endroit où création et édition la partagent (`./validation`).
    const hasThirdPlaceMatch = Boolean(payload.hasThirdPlaceMatch);
    const game = payload.game ?? "OW";
    const participantType = toParticipantType(payload.participantType);

    // Mode Suisse : nombre de rondes et barème. `null` laisse le moteur retomber
    // sur la recommandation ⌈log₂(N)⌉ + 1, calculée au démarrage quand l'effectif
    // définitif est connu.
    const isSwiss = payload.format === "SWISS";
    const swissTotalRounds =
      isSwiss && payload.swissTotalRounds != null
        ? Math.max(1, Math.trunc(Number(payload.swissTotalRounds)))
        : null;
    const swissPoints = (value: number | null | undefined, fallback: number): number =>
      isSwiss && value != null ? Math.max(0, Math.trunc(Number(value))) : fallback;

    // Format des matchs : revalidé ici pour que le service reste sûr même
    // appelé hors de la route HTTP (seed, scripts). Un format bancal retombe
    // sur la saisie libre plutôt que d'être écrit en base.
    const matchFormat = parseMatchFormat(
      payload.matchFormat?.type ?? null,
      payload.matchFormat?.value ?? null,
      payload.matchFormat?.maxMaps ?? null,
      payload.matchFormat?.drawsAllowed ?? null,
    );

    // Format de l'arbre final en Tournoi annuel. `null` = celui du tournoi,
    // et jamais d'égalité : la phase qualificative peut clore un match sans
    // vainqueur, l'arbre a besoin de savoir qui joue le tour suivant.
    const playoffFormat =
      payload.format === "BG_SURVIE"
        ? parseMatchFormat(
            payload.endurancePlayoffFormat?.type ?? null,
            payload.endurancePlayoffFormat?.value ?? null,
          )
        : null;

    // Conditions d'inscription : revalidées ici comme le format de match, pour
    // que le service reste sûr appelé hors de la route HTTP (seed, scripts).
    const registrationFilters = parseRegistrationFilters(
      payload.registrationFilters?.discordRequirement,
      payload.registrationFilters?.minPlayers,
      payload.registrationFilters?.blizzardRequirement,
    );

    const [insert] = await connection.execute<ResultSetHeader>(
      `INSERT INTO bg_tournaments (
        organizer_user_id,
        name,
        description,
        format,
        game,
        participant_type,
        max_teams,
        state,
        start_visibility_at,
        registration_open_at,
        registration_close_at,
        start_at,
        has_third_place_match,
        swiss_total_rounds,
        swiss_points_win,
        swiss_points_draw,
        swiss_points_loss,
        swiss_points_bye,
        endurance_start_points,
        endurance_win_delta,
        endurance_loss_delta,
        endurance_playoff_size,
        endurance_max_rounds,
        endurance_early_exit,
        match_format_type,
        match_format_value,
        match_format_max_maps,
        match_format_draws,
        endurance_playoff_format_type,
        endurance_playoff_format_value,
        registration_discord_requirement,
        registration_blizzard_requirement,
        registration_min_players,
        referee_scheduling,
        match_launch_phase,
        team_voice_channels,
        match_check_in,
        map_point_target,
        random_seeding
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        organizerUserId,
        payload.name.trim(),
        payload.description,
        payload.format,
        game,
        participantType,
        payload.maxTeams,
        temporaryState,
        startVisibilityAt,
        registrationOpenAt,
        registrationCloseAt,
        startAt,
        hasThirdPlaceMatch ? 1 : 0,
        swissTotalRounds,
        swissPoints(payload.swissPointsWin, 3),
        swissPoints(payload.swissPointsDraw, 1),
        swissPoints(payload.swissPointsLoss, 0),
        // Une victoire d'office vaut exactement une victoire : sans quoi le bye
        // deviendrait un avantage (ou une punition) selon le barème choisi.
        swissPoints(payload.swissPointsWin, 3),
        // Tournoi annuel : `null` laisse le moteur appliquer 9 / ±1 / 8 au
        // démarrage, puis fige les valeurs effectives sur le tournoi.
        payload.endurancePoints ?? null,
        payload.enduranceWinDelta ?? null,
        payload.enduranceLossDelta ?? null,
        payload.endurancePlayoffSize ?? null,
        payload.enduranceMaxRounds ?? null,
        // Éteinte hors Tournoi annuel, revérifié ici comme le format de l'arbre
        // final : le service reste sûr appelé hors de la route HTTP.
        Number(payload.format === "BG_SURVIE" && payload.enduranceEarlyExit === true),
        // Les deux colonnes vont par paire : une seule renseignée décrirait un
        // format incomplet, que `parseMatchFormat` relirait comme « libre ».
        matchFormat?.type ?? null,
        matchFormat?.value ?? null,
        matchFormat?.maxMaps ?? null,
        matchFormat?.drawsAllowed ? 1 : 0,
        playoffFormat?.type ?? null,
        playoffFormat?.value ?? null,
        registrationFilters.discordRequirement,
        registrationFilters.blizzardRequirement,
        registrationFilters.minPlayers,
        Number(payload.refereeScheduling === true),
        Number(payload.launchPhase === true),
        Number(payload.teamVoiceChannels === true),
        Number(payload.matchCheckIn !== false),
        payload.mapPointTarget ?? null,
        Number(payload.randomSeeding === true),
      ],
    );

    const tournamentId = Number(insert.insertId);

    // Valide et insère les phases si format MULTI
    if (payload.format === "MULTI" && payload.phases) {
      // Le payload HTTP ne porte pas les positions (c'est l'ordre du tableau qui
      // fait foi) : on normalise avant de valider et d'insérer.
      const { normalizePhaseConfigs, phasePlanError } = await import(
        "@/lib/shared/tournament-phases"
      );
      const phases = normalizePhaseConfigs(payload.phases);

      const error = phasePlanError(phases, {
        maxTeams: payload.maxTeams,
        launchPhase: payload.launchPhase === true,
        refereeScheduling: payload.refereeScheduling === true,
      });
      if (error) {
        throw new Error(error);
      }

      const { insertPhases } = await import("./phases-repository");
      await insertPhases(connection, tournamentId, phases);
    }

    queueBotLog(connection, { kind: "tournament_created", tournamentId });

    await connection.commit();
    flushBotLogs(connection);

    // Sans cela, le tournoi qu'on vient de créer resterait absent de la liste
    // publique et de l'accueil pendant toute la durée de vie du cache — au
    // moment précis où son auteur cherche une confirmation.
    invalidateTournamentLists();
    return tournamentId;
  } catch (error) {
    await rollbackKeepingError(connection);
    throw error;
  } finally {
    discardBotLogs(connection);
    await releaseWithServerLockWait(connection);
  }
}

/**
 * Portée de la liste des tournois.
 *
 * Par défaut la liste ne montre que les tournois **déjà visibles**. `hiddenOnly`
 * prend exactement le complément : les tournois programmés que personne ne voit
 * encore. Les deux portées sont disjointes et se réunissent sur l'ensemble des
 * tournois — aucun ne peut se retrouver dans les deux, ni dans aucune.
 *
 * La portée `hiddenOnly` est réservée au staff `tournaments` : c'est la route
 * API qui garde la permission, jamais cette fonction.
 */
export type TournamentListScope = {
  hiddenOnly?: boolean;
  /**
   * Liste publique avec **tous** les tournois terminés. Sans ce drapeau, la
   * liste publique n'en porte que les `FINISHED_TOURNAMENTS_LIST_LIMIT` plus
   * récents, et dit combien il y en a en tout (`finishedTotals`). Sans effet
   * sur une recherche ou sur `hiddenOnly`, déjà complètes.
   */
  allFinished?: boolean;
};

/**
 * Entretiens d'arrière-plan lancés par une lecture de la liste
 * (`listTournamentBuckets`) : jamais attendus par la lecture, mais suivis, pour
 * qu'un test puisse les laisser finir ({@link settleTournamentListMaintenanceForTests})
 * au lieu de les voir survivre à sa fin — un balayage tardif lisait alors une
 * base factice déjà remise à zéro et journalisait après la suite.
 */
const listMaintenance = new Map<Promise<unknown>, string>();

/** Cadence minimale entre deux journaux de rejet imprévu d'un même entretien. */
const STRAY_LOG_INTERVAL_MS = 60_000;
/** Dernier journal de rejet, **par entretien** : l'échec répété de l'un ne tait pas celui d'un autre. */
const lastStrayLogAt = new Map<string, number>();

/**
 * Lance un entretien sans l'attendre. Hors tests, rien n'est suivi (pas d'ensemble
 * qui grossirait sur le trafic d'une liste, ni d'entrée gardée par un entretien
 * pendu) : seul un rejet imprévu se dit dans pm2, nommé, au plus une fois par
 * minute et par entretien. Sous Jest (`NODE_ENV=test`), l'entretien est aussi suivi.
 * Un entretien qui lève avant de rendre sa promesse, ou n'en rend pas, ne fait
 * jamais échouer la lecture qui l'a lancé.
 */
function inBackground(label: string, start: () => unknown): void {
  let work: Promise<unknown>;
  try {
    work = Promise.resolve(start());
  } catch (error: unknown) {
    work = Promise.reject(error);
  }
  const tracked = process.env.NODE_ENV === "test";
  if (tracked) listMaintenance.set(work, label);
  const done = () => {
    if (tracked) listMaintenance.delete(work);
  };
  void work.then(done, (error: unknown) => {
    done();
    // Chaque entretien rattrape d'ordinaire ses échecs ; un rejet qui passe
    // quand même se dit dans pm2 plutôt que d'être avalé par le suivi.
    const now = Date.now();
    if (now - (lastStrayLogAt.get(label) ?? -Infinity) < STRAY_LOG_INTERVAL_MS) return;
    lastStrayLogAt.set(label, now);
    console.error(`[tournaments] entretien de la liste en échec (${label})`, failureDiagnostic(error));
  });
}

/** Délai au-delà duquel {@link settleTournamentListMaintenanceForTests} renonce. */
const SETTLE_TIMEOUT_MS = 4_000;

/**
 * Attend la fin des entretiens d'arrière-plan lancés par les lectures de la
 * liste, y compris ceux lancés pendant l'attente. **Tests seulement** : le suivi
 * n'existe que sous Jest, ailleurs l'ensemble reste vide et l'appel rend la main
 * aussitôt. Rejette au-delà de {@link SETTLE_TIMEOUT_MS} si un double de test ne
 * se résout jamais (en nommant le temps écoulé), et **oublie** alors les
 * entretiens pendus pour ne pas faire échouer les suites suivantes du même
 * processus.
 */
export async function settleTournamentListMaintenanceForTests(timeoutMs: number = SETTLE_TIMEOUT_MS): Promise<void> {
  const startedAt = Date.now();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expired = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      const stuck = [...new Set(listMaintenance.values())].join(", ");
      const count = listMaintenance.size;
      listMaintenance.clear();
      reject(new Error(`${count} entretien(s) de la liste jamais terminé(s) après ${Date.now() - startedAt} ms : ${stuck}`));
    }, timeoutMs);
  });
  try {
    while (listMaintenance.size > 0) await Promise.race([Promise.allSettled([...listMaintenance.keys()]), expired]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Paniers de tournois, par état.
 *
 * La liste publique (sans portée ni recherche) est **mutualisée** : c'est de
 * loin la lecture la plus sollicitée du site — accueil rendu dynamiquement,
 * page `/tournois`, bandeau « en direct » —, elle agrège tous les tournois et
 * toutes les inscriptions, et elle est la même pour tout le monde. Les
 * variantes — liste filtrée par une recherche, ou portée `hiddenOnly` réservée
 * au staff — passent directement en base : elles sont courtes et bien plus
 * rarement lues.
 */
export async function listTournamentBuckets(
  searchTerm: string | null,
  scope: TournamentListScope = {},
): Promise<TournamentBuckets> {
  // La synchronisation reste EN DEHORS du chargeur mis en cache : elle publie un
  // événement pour chaque état qui bascule, ce qui invalide justement la liste.
  // À l'intérieur, elle jetterait le résultat qu'elle vient de rendre correct,
  // et l'agrégat repartirait pour rien à chaque bascule.
  //
  // Elle n'est pas non plus **attendue** : c'est un entretien d'arrière-plan
  // (une transaction par tournoi à entretenir), pas une condition pour servir
  // la liste. L'attendre faisait payer toutes les 15 s la passe entière à la
  // requête qui tombait dessus — rendu de l'accueil, `GET /api/tournaments` —
  // et à toutes celles qui arrivaient pendant (`pendingSync`), alors que
  // l'affichage n'en dépend plus : le client fait basculer les états seul
  // (`useScheduledBuckets`), et ce que la passe écrit est publié en fin de
  // passe (`publishUpdatedEvent`), ce qui vide la liste mise en cache — une
  // lecture partie pendant la passe n'y range pas son résultat, le cache
  // comptant les invalidations. Son échec n'emporte rien non plus : un verrou
  // ou une panne passagère de MySQL viderait sinon `/tournois` alors qu'il n'y
  // avait rien à en faire.
  inBackground("sync", () => syncVisibleTournaments().catch(() => undefined));

  // Les rappels de match n'ont pas d'ordonnanceur : c'est le trafic qui les
  // entraîne, comme la bascule d'état juste au-dessus. Étranglé à une minute et
  // sans attente ici — un bot lent ou injoignable ne doit pas retarder la
  // liste, et le prochain passage rattrapera ce qui reste dû.
  // Un passage en échec (fenêtre, destinataires) rend ses réservations et se
  // dit dans pm2 : sans trace, des rappels pourraient manquer en silence.
  inBackground("match-reminders", () => dispatchDueMatchReminders().catch((error: unknown) => {
    // Table absente (création avalée au démarrage) : rien à dire à chaque lecture.
    if (!isMissingTableError(error)) console.error("[match-reminders] balayage en échec", failureDiagnostic(error));
  }));
  // Même raison pour les départs de match : un lancement ouvert par l'horloge
  // n'a pas toujours d'écriture derrière lui pour déclencher son annonce.
  inBackground("match-start", () => dispatchMatchStartNotices().catch(() => undefined));
  // Et l'annonce unique des cartes de manche, une fois la fenêtre de silence échue.
  inBackground("round-maps", () => dispatchDueRoundMapsNotices().catch(() => undefined));
  // Et le check-in du match (`./lobby-brief`), 15 minutes avant l'horaire (ou à
  // l'ouverture du salon d'un match sans horaire), à tous les joueurs.
  inBackground("lobby-brief", () => dispatchLobbyBriefs().catch(() => undefined));
  // Et l'annonce des nouveaux matchs (`./new-match-notices`) : une avancée
  // passée par l'entretien passif n'a pas toujours d'évènement derrière elle.
  inBackground("new-matches", () => dispatchNewMatchNotices().catch(() => undefined));
  // Et les salons vocaux d'équipe (`./match-voice`) : création à T−15,
  // libération après le score.
  inBackground("match-voice", () => dispatchMatchVoiceChannels());
  // Et pour l'annonce des lives : le mode `START_TIME` passe à l'antenne à
  // l'heure dite, sans aucune écriture.
  inBackground("live-announcements", () => dispatchLiveAnnouncements().catch(() => undefined));
  // Le journal des connexions se purge aussi sur ce trafic, pas seulement aux
  // connexions : une période sans connexion (sessions de 30 jours) garderait
  // sinon des lignes au-delà de la durée légale annoncée. Étranglée à l'heure.
  inBackground("connection-logs", () => purgeExpiredConnectionLogs().catch(() => undefined));
  // Même raison pour la mesure d'audience : son entretien suit aussi les
  // signalements de visite, qu'un visiteur opposé n'envoie pas. Sans cette
  // seconde entrée, un site où tout le monde s'oppose ne tiendrait plus les
  // durées annoncées. Étranglé à l'heure, jamais levé.
  inBackground("site-visits", () => maintainSiteVisitRetention());

  // Seule la liste publique est mutualisée : celle des tournois pas encore
  // visibles est réservée au staff, elle est courte et bien plus rarement lue.
  const isSharedList = !scope.hiddenOnly && !searchTerm?.trim();
  if (!isSharedList) return loadTournamentBuckets(searchTerm, scope, null);

  // Deux listes mutualisées : la courante, lue par l'accueil et chaque
  // ouverture de `/tournois`, ne porte que les terminés les plus récents ;
  // l'archive entière n'est calculée que pour qui la demande. Le préfixe commun
  // les fait vider ensemble (`invalidateTournamentLists`).
  if (scope.allFinished) {
    return cachedTournamentList("public:all-finished", () =>
      loadTournamentBuckets(searchTerm, scope, null),
    );
  }
  return cachedTournamentList("public", () =>
    loadTournamentBuckets(searchTerm, scope, FINISHED_TOURNAMENTS_LIST_LIMIT),
  );
}

/**
 * Nombre de tournois terminés visibles, en tout et par jeu — ce que la liste
 * tronquée ne porte plus, mais que `/tournois` affiche (sommaire, pastilles de
 * jeu, « Voir plus »).
 */
async function loadFinishedTotals(
  db: Awaited<ReturnType<typeof getDatabase>>,
  now: Date,
): Promise<FinishedTournamentTotals> {
  const [rows] = await db.execute<(RowDataPacket & { game: TournamentGame; total: number | string })[]>(
    `SELECT t.game, COUNT(*) AS total
     FROM bg_tournaments t
     WHERE t.state = 'FINISHED' AND t.start_visibility_at <= ?
     GROUP BY t.game`,
    [now],
  );
  const totals: FinishedTournamentTotals = { all: 0, byGame: { OW: 0, MR: 0 } };
  for (const row of rows) {
    const count = Number(row.total) || 0;
    totals.all += count;
    if (row.game === "OW" || row.game === "MR") totals.byGame[row.game] += count;
  }
  return totals;
}

/**
 * @param finishedLimit Nombre de tournois terminés à porter (les plus
 * récents, dans l'ordre de la liste), ou `null` pour les porter tous. Borné,
 * le résultat dit aussi combien il y en a en tout (`finishedTotals`).
 */
async function loadTournamentBuckets(
  searchTerm: string | null,
  scope: TournamentListScope,
  finishedLimit: number | null,
): Promise<TournamentBuckets> {
  const db = await getDatabase();
  const now = new Date();
  const { where, params } = tournamentListFilter(searchTerm, scope, finishedLimit, now);

  // Le décompte des terminés ne dépend pas des lignes : il part en même temps
  // que la requête principale, au lieu d'attendre derrière elle. Son échec ne
  // lève rien ici — il est jugé plus bas, après la lecture des lignes.
  const totalsRead =
    finishedLimit === null ? null : loadFinishedTotals(db, now).then((totals) => ({ totals }), (error: unknown) => ({ error }));

  const [rows] = await db.execute<TournamentListRow[]>(
    `SELECT
      t.id,
      t.name,
      t.description,
      t.format,
      t.game,
      t.max_teams,
      t.state,
      t.start_visibility_at,
      t.registration_open_at,
      t.registration_close_at,
      t.start_at,
      t.bracket_size,
      t.created_at,
      t.organizer_user_id,
      t.finished_at,
      t.has_third_place_match,
      t.participant_type,
      t.match_format_type,
      t.match_format_value,
      t.match_format_max_maps,
      t.match_format_draws,
      t.endurance_playoff_format_type,
      t.endurance_playoff_format_value,
      t.registration_discord_requirement,
      t.registration_blizzard_requirement,
      t.registration_min_players,
      t.referee_scheduling,
      t.match_launch_phase,
      t.map_point_target,
      t.team_voice_channels,
      t.match_check_in,
      t.random_seeding,
      t.random_seeding_drawn_at,
      t.live_url,
      t.image_url,
      t.image_fit,
      t.image_focus_x,
      t.image_focus_y,
      t.swiss_total_rounds,
      t.swiss_current_round,
      t.current_phase_id,
      t.endurance_current_round,
      t.endurance_max_rounds,
      t.endurance_playoff_size,
      t.endurance_playoffs_started,
      (SELECT COUNT(*) FROM bg_tournament_registrations r WHERE r.tournament_id = t.id) AS registered_teams
     FROM bg_tournaments t
     WHERE ${where.join(" AND ")}
     ORDER BY t.start_at DESC, t.id DESC`,
    params,
  );

  const buckets: TournamentBuckets = {
    upcoming: [],
    registration: [],
    running: [],
    finished: [],
  };

  // Sans décompte, rien ne dirait que des terminés ont été laissés de côté : une
  // liste tronquée passerait pour complète, sans « Voir plus », et resterait en
  // cache ainsi pour tout le monde. On sert alors la liste entière — plus
  // lourde, jamais fausse — plutôt que de vider `/tournois` pour un compteur.
  let finishedTotals: FinishedTournamentTotals | null = null;
  if (totalsRead) {
    const read = await totalsRead;
    if ("error" in read) {
      console.error("[tournaments] décompte des tournois terminés indisponible :", failureDiagnostic(read.error));
      return loadTournamentBuckets(searchTerm, scope, null);
    }
    finishedTotals = read.totals;
  }

  const cards = rows.map(mapCard);
  // Décoratifs : une panne de ces lectures ne doit pas vider `/tournois` et
  // l'accueil, qui s'en passent très bien (les cartes retombent sur leurs
  // `null`).
  const runningMeta = new Map(rows.map((row) => [Number(row.id), row] as const));
  const summaries = await loadCardSummaries(db, cards, runningMeta).catch((error: unknown) => {
    console.error("[tournaments] résumé des cartes indisponible :", failureDiagnostic(error));
    return new Map<number, Partial<CardSummary>>();
  });

  for (const [index, row] of rows.entries()) {
    const bucket = BUCKET_BY_STATE.get(row.state);
    if (bucket) buckets[bucket].push({ ...cards[index], ...summaries.get(cards[index].id) });
  }

  // Rien n'a été laissé de côté : la liste est complète, et le dit par
  // l'absence du champ — une page n'a pas à aller chercher une archive vide.
  if (finishedTotals && finishedTotals.all > buckets.finished.length) {
    buckets.finishedTotals = finishedTotals;
  }

  return buckets;
}

/** Panier de la liste où range chaque état de tournoi. */
const BUCKET_BY_STATE: ReadonlyMap<string, "upcoming" | "registration" | "running" | "finished"> =
  new Map([
    ["UPCOMING", "upcoming"],
    ["REGISTRATION", "registration"],
    ["RUNNING", "running"],
    ["FINISHED", "finished"],
  ]);

/** Clause `WHERE` de la liste : visibilité, recherche et troncature des terminés. */
function tournamentListFilter(
  searchTerm: string | null,
  scope: TournamentListScope,
  finishedLimit: number | null,
  now: Date,
): { where: string[]; params: SqlParams } {
  const where: string[] = [scope.hiddenOnly ? `t.start_visibility_at > ?` : `t.start_visibility_at <= ?`];
  const params: SqlParams = [now];

  if (searchTerm?.trim()) {
    where.push(`LOWER(t.name) LIKE ?`);
    params.push(`%${searchTerm.trim().toLowerCase()}%`);
  }

  // La table dérivée n'est pas décorative : ni MariaDB ni MySQL n'acceptent un
  // `LIMIT` directement dans un `IN (SELECT …)`. Même ordre que la liste, pour
  // que les terminés portés soient bien les premiers qu'elle affiche.
  // `finishedLimit` est un entier du module, jamais une entrée.
  if (finishedLimit !== null) {
    where.push(
      `(t.state <> 'FINISHED' OR t.id IN (
         SELECT recent.id FROM (
           SELECT f.id FROM bg_tournaments f
           WHERE f.state = 'FINISHED' AND f.start_visibility_at <= ?
           ORDER BY f.start_at DESC, f.id DESC
           LIMIT ${Math.max(0, Math.floor(finishedLimit))}
         ) recent))`,
    );
    params.push(now);
  }
  return { where, params };
}

export async function registerCurrentUserTeam(tournamentId: number, userId: number): Promise<void> {
  // L'équipe du joueur, lue sur le pool **avant** d'emprunter la connexion de
  // la transaction : aucune place n'est encore retenue, et l'instantané de la
  // transaction n'est pas figé. Elle y est verrouillée puis relue.
  const candidate = await getUserActiveTeam(userId);
  const db = await getDatabase();
  const connection = await db.getConnection();

  try {
    await connection.beginTransaction();
    await registerTeamInternal(connection, tournamentId, userId, candidate?.teamId ?? null);
    await connection.commit();
    flushBotLogs(connection);

    publishUpdatedEvent(tournamentId);
  } catch (error) {
    await rollbackKeepingError(connection);
    throw error;
  } finally {
    discardBotLogs(connection);
    await releaseWithServerLockWait(connection);
  }
}

/**
 * Engagé du joueur dans un tournoi, vu de l'extérieur du module (routes API) :
 * son équipe active, ou son entrée solo si le tournoi est individuel — avec sa
 * qualité pour agir au nom de cet engagé. `teamId: null` signifie « rien à
 * engager » ; un tournoi inconnu lève, pour que l'appelant puisse répondre 404
 * plutôt que de parler d'équipe manquante.
 *
 * @throws TOURNAMENT_NOT_FOUND
 */
export async function getUserEntrant(
  tournamentId: number,
  userId: number,
): Promise<UserEntrant> {
  const db = await getDatabase();
  const connection = await db.getConnection();
  try {
    const tournament = await loadTournamentRow(connection, tournamentId);
    if (!tournament) throw new Error("TOURNAMENT_NOT_FOUND");
    return await resolveUserEntrant(connection, tournament, userId);
  } finally {
    connection.release();
  }
}

/**
 * Inscrit un **lot** d'équipes fantômes au nom du staff. L'appelant (route API)
 * vérifie la permission `tournaments` ; le caractère fantôme de chaque équipe
 * est relu dans la transaction, au plus près de l'écriture.
 *
 * **Tout ou rien** : une seule transaction, un seul événement de flux. Un lot est
 * une intention unique, et un résultat partiel obligerait le staff à recouper sa
 * sélection contre la liste des inscrites pour savoir ce qui est passé. Le
 * plafond d'effectif est relu à chaque insertion, sur la connexion de la
 * transaction : le compte grandit avec le lot, et la place manquante arrête
 * l'ensemble par `TOURNAMENT_FULL`.
 *
 * Un seul `publishUpdatedEvent` après le commit : le panneau d'inscriptions et
 * l'aperçu du plateau se refont une fois, sur l'état final, plutôt que N fois
 * sur des états intermédiaires qui n'ont jamais existé hors de la transaction.
 */
export async function registerGhostTeams(tournamentId: number, teamIds: number[]): Promise<void> {
  const db = await getDatabase();
  const connection = await db.getConnection();

  try {
    await connection.beginTransaction();
    await registerTeamsByIdsInternal(connection, tournamentId, teamIds);
    await connection.commit();
    flushBotLogs(connection);

    publishUpdatedEvent(tournamentId);
  } catch (error) {
    await rollbackKeepingError(connection);
    throw error;
  } finally {
    discardBotLogs(connection);
    await releaseWithServerLockWait(connection);
  }
}

/**
 * Droits du lecteur sur **ce** tournoi, tels que la route les a résolus depuis
 * ses permissions.
 *
 * Objet nommé et non une suite de booléens positionnels : ils sont quatre, tous
 * du même type, et deux d'entre eux ouvrent des pouvoirs très différents. Une
 * inversion d'arguments accorderait silencieusement la suppression d'un tournoi
 * à un caster, sans qu'aucun type ne bronche.
 *
 * Tout champ omis vaut `false` : un appelant qui ne se pose pas la question
 * n'accorde rien.
 */
export type TournamentViewerRights = {
  /** Permission `tournaments` : création et arbitrage. */
  canManage?: boolean;
  /**
   * Droit de voir l'aperçu du plateau avant le lancement : permission
   * `tournaments` **ou** `casting`. Le staff l'a par construction, le cast l'a
   * sans aucun droit d'écriture.
   */
  canPreview?: boolean;
  /**
   * Droit d'écrire l'état de diffusion des matchs : permission `live`. Distinct
   * de `canPreview`, qui ne donne que la lecture de l'aperçu — un caster lit le
   * tirage **et** ouvre l'antenne, sans pour autant arbitrer.
   */
  canManageLive?: boolean;
  /** Droit de se placer comme prod d'un match : permission `prod` (`MATCH_PROD.md`). */
  canProd?: boolean;
  /**
   * Droit de quitter sa propre place de prod : toute session hors incarnation
   * sans `prod` (`sessionHolds`), rôle prod perdu compris — la place qu'un match
   * lancé lui a gardée se rend encore (`MATCH_PROD.md`).
   */
  canLeaveProd?: boolean;
  /**
   * Droit de supprimer définitivement le tournoi : administrateur strict, et
   * non simple porteur de la permission `tournaments` — un arbitre gère un
   * tournoi, il ne l'efface pas (`docs/features/TOURNAMENT_DELETION.md`).
   */
  canDelete?: boolean;
  /**
   * Droit d'annuler l'abandon d'un engagé : administrateur strict, comme la
   * suppression (`docs/features/FORFEIT_CANCELLATION.md`).
   */
  canCancelForfeit?: boolean;
};

/**
 * Invitation à certifier du lecteur (`CERTIFICATION_PROMPT.md`). Simple
 * invitation : une lecture en échec la tait (`null`, journal pm2), elle ne
 * fait pas tomber le contexte — et avec lui le flux — du joueur. Gardée une
 * minute par lecteur (`CERTIFICATION_PROMPT_TTL_MS`) : le contexte se relit à
 * chaque lecture REST (après chaque geste, proposition de score, repli du
 * flux), et l'invitation ne change qu'avec une certification.
 */
function certificationPromptKey(userId: number, teamId: number, isManager: boolean, battletagRelevant: boolean): string {
  return `${userId}:${teamId}:${isManager ? 1 : 0}:${battletagRelevant ? 1 : 0}`;
}

function certificationPromptLoader(
  userId: number,
  teamId: number,
  isManager: boolean,
  battletagRelevant: boolean,
): () => Promise<CertificationPrompt | null> {
  return () =>
    withConnection((connection) => loadCertificationPrompt(connection, userId, teamId, isManager, battletagRelevant));
}

function readCertificationPrompt(
  userId: number,
  teamId: number,
  isManager: boolean,
  battletagRelevant: boolean,
): Promise<CertificationPrompt | null> {
  return cachedCertificationPrompt(
    certificationPromptKey(userId, teamId, isManager, battletagRelevant),
    certificationPromptLoader(userId, teamId, isManager, battletagRelevant),
  );
}

/** Options de lecture du contexte propres à la porte qui le sert. */
export type TournamentViewerContextOptions = {
  /**
   * Flux SSE seulement : l'invitation à certifier n'est pas attendue. Connue
   * (mémoire), elle part avec le contexte ; sinon le contexte part sans elle
   * (`null`, `onCertificationPromptDeferred` appelé avant le retour) et son
   * issue **finale** — `null` compris, réponse tardive d'une lecture abandonnée
   * comprise ; jamais une issue inconnue — est remise ici pour être poussée
   * ensuite (trame `certificationPrompt`). La lecture REST de secours, qui ne peut rien
   * pousser, l'attend.
   */
  onLateCertificationPrompt?: (prompt: CertificationPrompt | null) => void;
  /** L'invitation suivra (`onLateCertificationPrompt`) : le `null` du contexte n'est pas une réponse. */
  onCertificationPromptDeferred?: () => void;
};

/**
 * Engagé du lecteur : son équipe active, ou son entrée solo en individuel.
 *
 * Sans connexion de l'appelant (contexte du lecteur, à chaque connexion SSE),
 * une place du pool n'est prise qu'en individuel — le seul cas où
 * `resolveUserEntrantTeamId` s'en serve : en tournoi par équipes,
 * `getUserActiveTeam` ouvre sa propre requête, et réserver une place du pool
 * (25) pour ne rien en faire doublerait la pression. Avec celle de l'appelant
 * (relecture des propositions d'un match), les deux cas lisent sur elle : une
 * seule place pour toute la relecture.
 */
async function resolveViewerEntrant(
  snapshot: { card: Pick<TournamentCard, "participantType"> },
  userId: number,
  /** Connexion déjà tenue par l'appelant, servant aux deux cas ; sinon, une du pool en individuel. */
  connection?: PoolConnection,
): Promise<{ activeTeam: Awaited<ReturnType<typeof getUserActiveTeam>> | null; myTeamId: number | null }> {
  if (!isSoloTournament(snapshot.card.participantType)) {
    const activeTeam = await getUserActiveTeam(userId, connection);
    return { activeTeam, myTeamId: activeTeam?.teamId ?? null };
  }
  const resolve = (conn: PoolConnection) =>
    resolveUserEntrantTeamId(conn, { participant_type: snapshot.card.participantType }, userId);
  const myTeamId = connection ? await resolve(connection) : await withConnection(resolve);
  return { activeTeam: null, myTeamId };
}

/**
 * Propositions map par map qu'un lecteur peut lire : aux deux engagés qui mènent
 * leur match (individuel, ou rôle qui déclare l'équipe prête), et à l'arbitrage
 * — jamais dans l'instantané diffusé. Une seule règle pour le contexte du
 * lecteur et la relecture d'un match ({@link getViewerMatchProposals}).
 */
function viewerProposalScope(
  isSolo: boolean,
  myTeamId: number | null,
  activeTeam: { roles: Parameters<typeof canDeclareTeamReady>[0] } | null,
  canManage: boolean,
): { all: boolean; teamIds: number[] } {
  const reportTeamIds =
    myTeamId && (isSolo || canDeclareTeamReady(activeTeam?.roles))
      ? [myTeamId]
      : [];
  return { all: canManage, teamIds: reportTeamIds };
}

/**
 * Relecture des propositions d'un match ({@link getViewerMatchProposals}) :
 * `visible: false` quand le tournoi est inconnu ou pas encore publié pour ce
 * lecteur (404), sinon les propositions lisibles — `null` : rien pour lui.
 */
export type ViewerMatchProposals =
  | { visible: false }
  | { visible: true; proposals: MatchProposalMaps | null };

/**
 * Ce que la relecture lit du tournoi : son type d'engagés, s'il est visible
 * du lecteur (même règle que `getVisibleTournamentCard`). Une ligne par clé
 * primaire, sans l'agrégat des inscrites de la carte complète.
 */
async function loadVisibleProposalTarget(
  connection: PoolConnection,
  tournamentId: number,
  canManage: boolean,
): Promise<Pick<TournamentCard, "participantType"> | null> {
  const [rows] = await connection.execute<
    (RowDataPacket & { participant_type: string; start_visibility_at: Date })[]
  >(`SELECT participant_type, start_visibility_at FROM bg_tournaments WHERE id = ? LIMIT 1`, [tournamentId]);
  const row = rows[0];
  if (!row || !canViewTournament({ startVisibilityAt: row.start_visibility_at }, { canManage })) return null;
  return { participantType: toParticipantType(row.participant_type) };
}

/**
 * Propositions en attente d'**un** match, telles que le lecteur peut les lire
 * (`TournamentViewerContext.matchProposals`, restreint à ce match) : la
 * relecture légère des dialogues de score quand une proposition arrive après la
 * connexion au flux — elle relisait sinon tout le tournoi (instantané et
 * contexte du lecteur) pour les maps d'un seul match. `proposals: null` : rien
 * de lisible (match inconnu, clos, sans report, ou hors des engagés du lecteur).
 *
 * **Une seule place du pool** pour toute la relecture (visibilité du tournoi,
 * engagé du lecteur, match et maps) : chaque dialogue la rejoue jusqu'à trois
 * fois par proposition, sur le pool que partagent les contextes du flux.
 */
export async function getViewerMatchProposals(
  tournamentId: number,
  userId: number,
  canManage: boolean,
  matchId: number,
): Promise<ViewerMatchProposals> {
  return withConnection(async (connection) => {
    const tournament = await loadVisibleProposalTarget(connection, tournamentId, canManage);
    if (!tournament) return { visible: false };
    // Lecteur sans engagé : rien à lire. Le reste de la règle (engagés du match,
    // report en attente) se juge sur l'état **relu** (`loadFreshMatchProposals`),
    // le match lu par son tournoi : une manche posée ou réappariée depuis le
    // dernier instantané n'y figure pas encore.
    const entrant = canManage
      ? { activeTeam: null, myTeamId: null }
      : await resolveViewerEntrant({ card: tournament }, userId, connection);
    const scope = viewerProposalScope(
      isSoloTournament(tournament.participantType),
      entrant.myTeamId,
      entrant.activeTeam,
      canManage,
    );
    if (!scope.all && scope.teamIds.length === 0) return { visible: true, proposals: null };
    const proposals = await loadFreshMatchProposals(connection, { tournamentId, matchId }, scope, mapScoreReport);
    return { visible: true, proposals };
  });
}

/**
 * Contexte propre au lecteur : ce qu'il a le droit de faire ici.
 *
 * Séparé de l'instantané partagé parce qu'il ne bouge presque jamais (il change
 * à l'inscription, pas à chaque score) et qu'il est le seul morceau du détail
 * qu'on ne puisse pas mutualiser entre spectateurs.
 */
export async function getTournamentViewerContext(
  snapshot: TournamentSnapshot,
  userId: number,
  rights: TournamentViewerRights = {},
  options: TournamentViewerContextOptions = {},
): Promise<TournamentViewerContext> {
  const {
    canManage = false,
    // L'arbitrage donne l'aperçu et l'antenne par construction : qui gère le
    // tournoi n'a pas à porter un rôle de plus pour le lire ou le caster.
    canPreview = canManage,
    canManageLive = canManage,
    canProd = false,
    canLeaveProd = canProd,
    canDelete = false,
    canCancelForfeit = false,
  } = rights;
  const isSolo = isSoloTournament(snapshot.card.participantType);

  // Pseudo des arbitres désignés : à tout membre connecté (les deux portes qui
  // servent ce contexte exigent une session), jamais dans l'instantané diffusé.
  // Les mêmes pour tous : lus une fois par version d'instantané, en **vol
  // unique** (`cached`) — lancés dès maintenant, en parallèle des lectures du
  // lecteur : une vague de reconnexions ne tient qu'une place du pool de plus,
  // une fois par version, et le cas courant (déjà en cache) ne coûte rien.
  // Une simple étiquette : une erreur de lecture ne fait échouer ni l'ouverture
  // du flux ni la lecture REST — sans pseudo, l'écran dit « Arbitre désigné »,
  // et la relecture légère (`/referee-names`) les reprend.
  const namesRead = loadRefereeNames(snapshot).catch((error: unknown): RefereeNamesRead => {
    console.error("[referee-names] pseudos d'arbitre illisibles, contexte servi sans eux :", failureDiagnostic(error));
    return NO_REFEREE_NAMES;
  });

  // Engagé du lecteur et son identité (refus de caster, condition d'arbitrage).
  // L'identité n'est lue que pour un porteur de `live` ou de `tournaments` : il
  // lit alors les deux sur **une** connexion (l'identité n'en prend plus une à
  // elle seule à chaque calcul du contexte). Sans ces droits, aucune place du
  // pool n'est réservée : la lecture d'équipe ouvre sa propre requête.
  const identityRights = { hasLivePermission: canManageLive, hasTournamentsPermission: canManage };
  const { activeTeam, myTeamId, castBlock, refereeEligible } =
    canManageLive || canManage
      ? await withConnection(async (connection) => {
          const entrant = await resolveViewerEntrant(snapshot, userId, connection);
          const identity = await loadViewerIdentityBlocks(connection, userId, identityRights, snapshot.card.game);
          return { ...entrant, ...identity };
        })
      : {
          ...(await resolveViewerEntrant(snapshot, userId)),
          ...(await loadViewerIdentityBlocks(null, userId, identityRights, snapshot.card.game)),
        };

  // Qualité pour **engager** son équipe : `OWNER` ou `MANAGER`
  // (`lib/shared/team-roles.ts`). En individuel, le joueur n'engage que lui-même.
  //
  // Ce fait tient à la personne et non au plateau : il voyage donc dans le
  // contexte du lecteur, comme `canManageLive` ou `canDelete`, et le client le
  // rejoue tel quel à chaque instantané plutôt que de le recalculer — un
  // instantané ne connaît pas les rosters.
  const canRegisterEntrant = isSolo || hasTeamManagementRole(activeTeam?.roles);

  const alreadyRegistered =
    myTeamId !== null && snapshot.registrations.some((row) => row.teamId === myTeamId);

  // Invitation à certifier (`CERTIFICATION_PROMPT.md`) : au joueur d'une
  // équipe engagée dans un tournoi qui n'est pas clos. Une requête indexée sur
  // le roster, pour les seuls engagés, gardée une minute par lecteur
  // (`readCertificationPrompt`). Les deux « Ne plus voir » — celui de cette
  // modale et celui de la proposition de la connexion —, gardés sur le
  // compte, sont lus ici (`loadCertificationPrompt`).
  // Lancée en dernier, seule : le contexte ne tient jamais deux places du
  // pool à la fois (une vague de reconnexions en demanderait le double). Une
  // lecture gardée ne coûte rien ; manquée, une requête indexée par minute.
  // Fonction, pour ne partir qu'au moment voulu ; elle ne rejette jamais.
  // Le flux ne l'attend pas (`onLateCertificationPrompt`) : sur base lente, la
  // lecture n'ajoute rien à son ouverture, l'invitation suit par une trame.
  const promptTarget =
    !isSolo && activeTeam && alreadyRegistered && snapshot.card.state !== "FINISHED"
      ? {
          teamId: activeTeam.teamId,
          // Ceux qui mènent l'équipe en match — capitaine compris, premier
          // présenté par `pickLaunchContacts` à vérification égale.
          isManager: canDeclareTeamReady(activeTeam.roles),
          battletagRelevant: battletagRelevantFor(snapshot.card.game),
        }
      : null;
  const certificationPromptRead = async (): Promise<CertificationPrompt | null> => {
    if (!promptTarget) return null;
    const { teamId, isManager, battletagRelevant } = promptTarget;
    const late = options.onLateCertificationPrompt;
    if (!late) return readCertificationPrompt(userId, teamId, isManager, battletagRelevant);
    const known = peekCertificationPrompt(certificationPromptKey(userId, teamId, isManager, battletagRelevant));
    if (known) return known.prompt;
    options.onCertificationPromptDeferred?.();
    // Issue inconnue (`undefined`) : rien n'est poussé — le client, prévenu
    // (`certificationPromptPending`), garde l'invitation qu'il avait.
    void finalCertificationPrompt(
      certificationPromptKey(userId, teamId, isManager, battletagRelevant),
      certificationPromptLoader(userId, teamId, isManager, battletagRelevant),
    ).then((prompt) => {
      if (prompt !== undefined) late(prompt);
    });
    return null;
  };

  // Conditions d'inscription du tournoi (`lib/shared/registration-filters.ts`).
  //
  // **Posées ici et pas seulement à l'écriture**, parce qu'un bouton qui mène à
  // un 409 est un bouton qui ment : c'est la règle de la maison, la même qui
  // ferme « Éditer le score » sur une manche verrouillée. Le serveur reste le
  // juge — le roster peut changer entre le rendu et le clic.
  //
  // La lecture n'a lieu **que quand elle peut changer la réponse** : inscriptions
  // ouvertes, engagé identifié, pas déjà inscrit, qualité pour engager. Ailleurs
  // le bouton est de toute façon fermé, et une requête de roster par connexion
  // SSE n'aurait servi à personne.
  const mayStillRegister =
    snapshot.card.state === "REGISTRATION" &&
    !alreadyRegistered &&
    canRegisterEntrant &&
    (isSolo || myTeamId !== null);

  const entrant = { teamId: myTeamId, soloUserId: isSolo ? userId : null };
  const registrationBlock = mayStillRegister
    ? await withConnection((connection) =>
        checkEntrantEligibility(connection, snapshot.card.registrationFilters, entrant),
      )
    : null;

  // L'aperçu vit dans le contexte du lecteur, et non dans l'instantané : celui-ci
  // part tel quel à tous les abonnés du flux, alors que l'aperçu est réservé au
  // staff et au cast. Son contenu, lui, est le même pour tous ceux qui y ont
  // droit : il est donc calculé une fois par tournoi (`./preview-cache`), pas
  // une fois par lecteur.
  const preview = canPreview ? await getTournamentPreview(snapshot.card.id) : null;

  // Détail des propositions en attente : aux deux engagés qui mènent leur
  // match, et à l'arbitrage — jamais dans l'instantané diffusé. Calculé ici,
  // porte commune du flux et de la lecture REST de secours.
  // Une place du pool n'est prise que s'il y a quelque chose à lire — presque
  // jamais : la plupart des lecteurs n'ont aucune proposition en attente.
  const proposalScope = viewerProposalScope(isSolo, myTeamId, activeTeam, canManage);
  const matchProposals =
    proposalMatches(snapshot.matches, proposalScope).length === 0
      ? []
      : await withConnection((connection) => loadViewerProposals(connection, snapshot.matches, proposalScope));

  const certificationPrompt = await certificationPromptRead();

  // La marque `mine` (l'arbitre se reconnaît) suppose qu'il remplit encore la
  // condition d'arbitrage, relue ci-dessus.
  const refereeNames = markViewerReferee(await namesRead, userId, refereeEligible);

  return {
    preview,
    // En individuel, un joueur sans entrée solo peut s'inscrire : elle sera
    // créée à ce moment-là — `mayStillRegister` en tient compte.
    canRegister: mayStillRegister && registrationBlock === null,
    canRegisterEntrant,
    registrationBlock,
    myTeamId,
    // Reporter un score revient à ceux qui mènent le match — capitaine, manager,
    // propriétaire (`reportMatchScore` refuse `NOT_TEAM_MATCH_LEADER`) : un
    // bouton qui mène à un 403 est un bouton qui ment.
    canCreateReportsForTeamIds: proposalScope.teamIds,
    isAdmin: canManage,
    canDelete,
    canCancelForfeit,
    canManageLive,
    canProd,
    canLeaveProd,
    viewerUserId: userId,
    castBlock,
    matchProposals,
    certificationPrompt,
    refereeNames,
  };
}

/**
 * Instantané partagé d'un tournoi **que ce lecteur a le droit de lire**.
 *
 * Unique porte vers `getTournamentSnapshot` en dehors de ce module : celui-ci
 * ignore `start_visibility_at`, donc un tournoi encore en préparation s'y lisait
 * intégralement pour peu qu'on connaisse son identifiant. La règle vit dans
 * `lib/shared/tournament-visibility.ts`, et les deux portes de lecture — le flux
 * SSE et la lecture REST de secours — passent toutes deux par ici.
 *
 * `null` recouvre les deux cas, « n'existe pas » et « pas pour vous », et
 * l'appelant les traduit en un même 404 : distinguer les deux confirmerait
 * l'existence du tournoi qu'on protège.
 *
 * Un tournoi devenu visible pendant qu'on le lit ne fait qu'élargir l'accès, et
 * l'inverse ne peut pas arriver : l'édition ne rouvre `startVisibilityAt` que
 * dans la fenêtre `FULL`, qui suppose le tournoi encore invisible
 * (`lib/shared/tournament-edit.ts`). Un flux déjà ouvert n'a donc rien à
 * revérifier à chaque trame.
 */
export async function getVisibleTournamentSnapshot(
  tournamentId: number,
  rights: TournamentViewerRights = {},
): Promise<TournamentSnapshot | null> {
  const snapshot = await getTournamentSnapshot(tournamentId);
  if (!snapshot) return null;
  if (!canViewTournament(snapshot.card, { canManage: rights.canManage === true })) return null;
  return snapshot;
}

/**
 * Carte d'un tournoi **que ce lecteur a le droit de lire** — la lecture légère,
 * pour ce qui ne veut que décrire le tournoi (titre et description d'un lien
 * partagé, image d'aperçu).
 *
 * `getVisibleTournamentSnapshot` construit l'instantané entier — tous les
 * matchs, les inscrites, les classements, voire une transaction d'entretien —
 * et l'ouverture d'une fiche le payait une première fois rien que pour ses
 * métadonnées, le cache (3 s) étant souvent expiré quand le flux SSE ouvert
 * après l'hydratation le redemandait. Ici : une seule requête indexée, celle de
 * la ligne de liste, sans rien écrire.
 *
 * Même règle de visibilité, même module pur, même `null` pour « n'existe pas »
 * et « pas pour vous ». Aucun entretien n'étant joué, l'état stocké peut
 * retarder d'une bascule : il est donc **recalculé** depuis les dates, par la
 * règle partagée (`computeTournamentState`) que le client applique aussi —
 * l'encart ne dit pas « inscriptions à venir » d'un tournoi qui les a ouvertes.
 */
export async function getVisibleTournamentCard(
  tournamentId: number,
  rights: TournamentViewerRights = {},
): Promise<TournamentCard | null> {
  const row = await withConnection((connection) => getTournamentListRow(connection, tournamentId));
  if (!row) return null;

  const card = mapCard(row);
  if (!canViewTournament(card, { canManage: rights.canManage === true })) return null;

  return { ...card, state: sharedComputeTournamentState(card) };
}

/**
 * Détail complet du tournoi pour un lecteur donné : l'instantané partagé
 * (mutualisé entre tous les spectateurs, voir `./snapshot`) complété de son
 * contexte personnel.
 */
export async function getTournamentDetail(
  tournamentId: number,
  userId: number,
  rights: TournamentViewerRights = {},
): Promise<TournamentDetail | null> {
  const snapshot = await getVisibleTournamentSnapshot(tournamentId, rights);
  if (!snapshot) return null;

  const viewer = await getTournamentViewerContext(snapshot, userId, rights);
  return { ...snapshot, ...viewer };
}

/**
 * Rafraîchit la liste publique si — et seulement si — l'écriture qui vient
 * d'aboutir a changé l'état du tournoi.
 *
 * Les événements de score n'y touchent plus (voir `./notifications`), mais un
 * score peut clore un tournoi, et une clôture le déplace dans la liste. Plutôt
 * que de faire remonter un « ça a fini » à travers les cinq orchestrations qui
 * peuvent clore (élimination, suisse, endurance, phases), on relit
 * l'état : une lecture indexée, sur un chemin d'écriture rare.
 *
 * **Ne lève jamais.** Elle s'exécute après le commit : une erreur ici ferait
 * répondre 500 pour un score pourtant enregistré, l'équipe le ressaisirait et
 * se heurterait à `MATCH_ALREADY_COMPLETED`. Au pire, la liste garde son entrée
 * quinze secondes de plus.
 *
 * @param before État lu **avant** la transaction.
 */
async function invalidateListsIfStateChanged(
  tournamentId: number,
  before: TournamentState | null,
): Promise<void> {
  try {
    const after = await readTournamentState(tournamentId);
    if (after !== before) invalidateTournamentLists();
  } catch {
    // Le cache expirera de lui-même : rien ne justifie de perdre l'écriture.
  }
}

/** État courant d'un tournoi, ou `null` s'il n'existe pas / plus. */
async function readTournamentState(tournamentId: number): Promise<TournamentState | null> {
  const db = await getDatabase();
  const [rows] = await db.execute<(RowDataPacket & { state: TournamentState })[]>(
    `SELECT state FROM bg_tournaments WHERE id = ? LIMIT 1`,
    [tournamentId],
  );
  return rows[0]?.state ?? null;
}



export async function reportMatchScorePublic(
  tournamentId: number,
  matchId: number,
  userId: number,
  maps: ReadonlyArray<MatchMapInput>,
  confirm?: ProposalConfirmation,
  seenOpponentReport?: SeenOpponentReport,
): Promise<{ completed: boolean }> {
  // Deux reports simultanés sur des matchs voisins peuvent s'interbloquer sur
  // `bg_match_maps` : InnoDB annule l'un, qui est rejoué tel quel plutôt que de
  // rendre un 500 à l'équipe. Chaque essai réécrit `completed` : seul le
  // dernier, validé, dit si le match est clos.
  let completed = false;
  await retryOnDeadlock(() =>
    runPlayerMatchWrite(tournamentId, matchId, async (connection) => {
      // Un essai annulé après la fin de `reportMatchScore` (échec au commit) ne
      // laisse pas son `true` à l'essai suivant.
      completed = false;
      completed = await reportMatchScore(connection, tournamentId, matchId, userId, maps, confirm, seenOpponentReport);
    }, "reported", { userId, right: "canConductMatch" }),
  );
  return { completed };
}

/**
 * Forfait d'un engagé sur **sa** manche, déclaré par lui-même
 * (`./player-forfeit`). Même chaîne que le report d'un score : c'est un
 * résultat de match comme un autre, qui doit faire avancer le plateau.
 */
export async function forfeitOwnMatchPublic(
  tournamentId: number,
  matchId: number,
  userId: number,
): Promise<void> {
  const { forfeitOwnMatch } = await import("./player-forfeit");
  // L'entretien qui suit (reports expirés) écrit dans `bg_match_maps` : même
  // risque d'interblocage que le report d'un score (`retryOnDeadlock`).
  await retryOnDeadlock(() =>
    runPlayerMatchWrite(
      tournamentId,
      matchId,
      (connection) => forfeitOwnMatch(connection, tournamentId, matchId, userId),
      "reported",
      { userId, right: "canActForEntrant" },
    ),
  );
}

/**
 * Forfait du prochain match de l'entrée solo d'un compte en suppression (E1,
 * `./deleted-entry-forfeit`), par la même chaîne qu'un forfait déclaré : le
 * plateau avance. Rend l'id du match forfaité, `null` s'il n'y a rien à faire.
 */
export async function forfeitDeletedEntryMatchPublic(
  tournamentId: number,
  teamId: number,
): Promise<number | null> {
  const { forfeitDeletedEntryNextMatch, hasOpenDeletedEntryMatch } = await import("./deleted-entry-forfeit");
  // Relevé sans verrou d'abord : le passage horaire rappelle ce geste pour
  // chaque entrée en attente, et une transaction complète (verrou du tournoi,
  // quatre réconciliations) qui ne trouve rien ne sert à rien. Tout est relu
  // sous verrou ensuite.
  if (!(await hasOpenDeletedEntryMatch(await getDatabase(), tournamentId, teamId))) return null;
  let forfeited: number | null = null;
  await retryOnDeadlock(() =>
    runPlayerMatchWrite(
      tournamentId,
      () => forfeited,
      async (connection) => {
        forfeited = await forfeitDeletedEntryNextMatch(connection, tournamentId, teamId);
      },
      // Un forfait d'arbitrage clôt le match : rien à confirmer par l'adversaire.
      "resolved",
    ),
  );
  return forfeited;
}

/**
 * Double forfait d'un match dont la date butoir de planification est passée
 * sans horaire (`./schedule-deadline`, `SCHEDULE_DEADLINE.md`), par la même
 * chaîne qu'un forfait d'arbitrage : réconciliations, clôture, plateau publié.
 * Tout se relit sous verrou ; rend vrai si le forfait est prononcé.
 */
export async function forfeitMissedScheduleDeadlinePublic(
  tournamentId: number,
  matchId: number,
  deadlineAt: number,
  now: number = Date.now(),
): Promise<boolean> {
  const { forfeitMissedScheduleDeadline, scheduleDeadlineForfeitDue } = await import("./schedule-deadline");
  // Contrôle sans verrou d'abord : un forfait que le verrou refuserait ne lance pas la chaîne (rapports
  // échus, exemptions, réconciliations, clôture) sur tout le tournoi sans que rien ne l'ait demandé.
  if (!(await scheduleDeadlineForfeitDue(tournamentId, matchId, deadlineAt, now))) return false;
  let forfeited = false;
  await retryOnDeadlock(() =>
    runPlayerMatchWrite(
      tournamentId,
      () => (forfeited ? matchId : null),
      async (connection) => {
        forfeited = await forfeitMissedScheduleDeadline(connection, tournamentId, matchId, deadlineAt, now);
      },
      "resolved",
    ),
  );
  return forfeited;
}

/**
 * Forfaits des engagées pas prêtes à l'échéance du lancement, pour des matchs
 * d'**un** tournoi (`./launch-forfeit`, `LAUNCH_FORFEIT.md`), en **une** chaîne
 * d'un forfait d'arbitrage : un verrou du tournoi, les forfaits, puis une seule
 * réconciliation, clôture et publication — une manche entière qui atteint son
 * échéance ne rejoue pas le tournoi match par match. Contrôle sans verrou
 * d'abord ; tout se relit sous verrou. Rend les forfaits prononcés.
 */
export async function forfeitUnreadyLaunchesPublic(
  tournamentId: number,
  matchIds: readonly number[],
  now: number = Date.now(),
): Promise<Map<number, UnreadyTeams>> {
  const { forfeitUnreadyLaunch, launchForfeitDue } = await import("./launch-forfeit");
  const due: number[] = [];
  for (const matchId of matchIds) {
    if (await launchForfeitDue(tournamentId, matchId, now)) due.push(matchId);
  }
  if (due.length === 0) return new Map();
  let forfeits = new Map<number, UnreadyTeams>();
  await retryOnDeadlock(() =>
    runPlayerMatchWrite(
      tournamentId,
      () => forfeits.keys().next().value ?? null,
      async (connection) => {
        // Rejouée sur interblocage : le résultat repart de zéro.
        forfeits = new Map();
        for (const matchId of due) {
          const verdict = await forfeitUnreadyLaunch(connection, tournamentId, matchId, now);
          if (verdict !== null) forfeits.set(matchId, verdict);
        }
        // Tout rejugé « pas dû » sous verrou : rien à réconcilier ni à publier.
        return forfeits.size === 0 ? NOTHING_WRITTEN : undefined;
      },
      "resolved",
    ),
  );
  return forfeits;
}

/** Rendu par l'écriture de `runPlayerMatchWrite` quand rien n'a été écrit. */
const NOTHING_WRITTEN = Symbol("nothing-written");

type PoolMatchHead = RowDataPacket &
  Pick<TournamentRow, "participant_type"> & {
    tournament_id: number;
    phase_id: number;
    team1_id: number | null;
    team2_id: number | null;
    status: MatchStatus;
  };

/** Le joueur qui écrit, et la qualité que son geste demande : mener le match (score), ou engager l'équipe (forfait). */
type MatchWriter = { userId: number; right: "canConductMatch" | "canActForEntrant" };

/** L'écriture de ce joueur peut-elle aboutir : match à jouer, l'une des deux engagées est la sienne, il en a la charge ? */
async function mayWriteMatch(connection: PoolConnection, match: PoolMatchHead, writer: MatchWriter): Promise<boolean> {
  if (isMatchPlayed({ status: match.status })) return false;
  const entrant = await resolveUserEntrant(connection, match, writer.userId);
  return (
    entrant.teamId !== null &&
    entrant[writer.right] &&
    [match.team1_id, match.team2_id].some((id) => Number(id) === entrant.teamId)
  );
}

/**
 * Ouvre la transaction d'un résultat. Match d'une phase de **poules** : verrou
 * du tournoi en toute première instruction, puis des matchs de la phase, avant
 * que l'image de la transaction ne naisse (`lockGroupPhaseMatches`). Ses rounds se jouent en parallèle et
 * la réconciliation y relit toute la phase sous verrou (`./groups`) ; le match
 * d'abord, deux scores saisis ensemble s'interbloquaient à coup sûr, et au-delà
 * de quelques-uns le rejeu ne suffisait plus (`GROUP_STAGE.md` § Verrous). Les
 * autres formats gardent leur ordre. La phase est lue **hors transaction** : elle
 * n'ouvre aucune image avant le verrou. `tournamentId`, celui de l'adresse pour
 * un joueur : un match d'un **autre** tournoi, que l'écriture refusera, ne fait
 * pas attendre ce tournoi-là.
 *
 * `writer`, le joueur qui écrit : s'il n'a pas qualité pour ce geste sur l'une des
 * deux engagées, ou si le match est déjà tranché, rien n'est verrouillé ici —
 * l'écriture le refuse, et une demande vouée au refus ne doit pas pouvoir faire
 * attendre les scores de toute la phase. Simple tri : le droit et l'état du match
 * se jugent dans la transaction, jamais ici.
 */
async function beginMatchWrite(
  connection: PoolConnection,
  matchId: number,
  tournamentId?: number,
  writer?: MatchWriter,
): Promise<void> {
  const [rows] = await connection.execute<PoolMatchHead[]>(
    `SELECT m.tournament_id, m.phase_id, m.team1_id, m.team2_id, m.status, t.participant_type FROM bg_matches m
       JOIN bg_tournament_phases p ON p.id = m.phase_id AND p.format = 'GROUPS'
       JOIN bg_tournaments t ON t.id = m.tournament_id
      WHERE m.id = ?${tournamentId === undefined ? "" : " AND m.tournament_id = ?"} LIMIT 1`,
    tournamentId === undefined ? [matchId] : [matchId, tournamentId],
  );
  const locks = rows[0] !== undefined && (writer === undefined || (await mayWriteMatch(connection, rows[0], writer)));
  await connection.beginTransaction();
  if (!locks) return;
  const ownerId = Number(rows[0].tournament_id);
  await lockTournamentRow(connection, ownerId);
  await lockGroupPhaseMatches(connection, ownerId, Number(rows[0].phase_id));
}

/**
 * Transaction d'une écriture de résultat **par un engagé** (report de score,
 * forfait sur sa manche), suivie de la chaîne qui en tire les conséquences :
 * reports expirés, exemptions, réconciliation des modes à classement et des
 * phases, clôture du tournoi. Écrite une fois : un chemin joueur qui oublierait
 * une réconciliation laisserait la manche suivante non appariée.
 */
async function runPlayerMatchWrite(
  tournamentId: number,
  // Un id, ou sa lecture après l'écriture quand c'est elle qui le choisit (`null` : aucun match touché).
  matchId: number | (() => number | null),
  // `NOTHING_WRITTEN` : rien n'a été écrit (tout rejugé sous verrou), la
  // transaction se valide sans la chaîne — ni réconciliations, ni publication.
  write: (connection: PoolConnection) => Promise<unknown>,
  // « reported » : un score attend la confirmation de l'adversaire ;
  // « resolved » : le match est clos (forfait d'arbitrage), rien à confirmer.
  outcome: "reported" | "resolved" = "reported",
  // Le joueur qui écrit, quand c'en est un (`beginMatchWrite`).
  writer?: MatchWriter,
): Promise<void> {
  const stateBefore = await readTournamentState(tournamentId);
  const db = await getDatabase();
  const connection = await db.getConnection();

  try {
    // Un id choisi pendant l'écriture : ces gestes prennent déjà le tournoi d'abord.
    if (typeof matchId === "number") await beginMatchWrite(connection, matchId, tournamentId, writer);
    else await connection.beginTransaction();

    if ((await write(connection)) === NOTHING_WRITTEN) {
      await connection.commit();
      return;
    }

    await resolveExpiredScoreReports(connection, tournamentId);
    await tryAutoResolveByes(connection, tournamentId);

    // Réconcilie les modes à classement (idempotents) avant la finalisation
    // générique. Chacun sort immédiatement si le format ne le concerne pas.
    const { reconcileSwiss } = await import("./swiss");
    await reconcileSwiss(tournamentId, connection);
    const { reconcileEndurance } = await import("./bg-survie/reconcile");
    await reconcileEndurance(tournamentId, connection);

    // Réconcilie les phases multi (idempotent)
    const { reconcilePhases: reconcileMultiPhases } = await import("./phases");
    await reconcileMultiPhases(tournamentId, connection);

    await finalizeTournamentIfDone(connection, tournamentId);

    await connection.commit();

    // Le journal part après le commit : rien n'est annoncé qui ne soit écrit,
    // et une ligne de plus (fin de match, clôture du tournoi) n'allonge pas la
    // réponse rendue à l'équipe qui vient de saisir son score.
    flushBotLogs(connection);

    const touchedMatchId = typeof matchId === "function" ? matchId() : matchId;
    if (touchedMatchId !== null && outcome === "resolved") {
      publishScoreResolvedEvent(tournamentId, touchedMatchId);
    } else if (touchedMatchId !== null) {
      publishScoreReportedEvent(tournamentId, touchedMatchId);
      // L'adversaire a un score à confirmer : il le sait sans avoir la page ouverte.
      void notifyScoreToConfirm(touchedMatchId);
    }
    await invalidateListsIfStateChanged(tournamentId, stateBefore);
  } catch (error) {
    await rollbackKeepingError(connection);
    throw error;
  } finally {
    discardBotLogs(connection);
    await releaseWithServerLockWait(connection);
  }
}

/**
 * « Enregistrer » d'arbitrage. Rend `true` quand la saisie suspend la
 * validation d'office d'un report seul (`SCORE_DISPUTE_LOCK.md`). `actor`,
 * l'arbitre qui enregistre : si c'est sa saisie qui suspend la validation d'un
 * match qu'il joue, les autres membres du staff en sont avertis après le
 * commit (`./dispute-self-resolution`).
 */
export async function adminSaveMatchScoresPublic(
  matchId: number,
  entry: AdminScoreEntry,
  actor?: StaffActor,
): Promise<boolean> {
  // Même risque d'interblocage que le report d'un engagé (`retryOnDeadlock`).
  const saved = await retryOnDeadlock(() => adminSaveMatchScoresOnce(matchId, entry));
  // Sans attendre, comme l'alerte d'un litige tranché (meilleur effort, ne lève jamais).
  if (saved.pausedNow && actor) void alertSelfPausedValidation(saved.match, actor);
  return saved.paused;
}

/**
 * Formats dont une réconciliation peut **détruire** une manche non close pour
 * la réapparier (ronde suisse, endurance, barrages de poule, phases) : seule cette
 * destruction impose à « Enregistrer » le verrou du tournoi avant celui du
 * match. En élimination, aucune réconciliation ne touche un match non clos.
 * Un tournoi multi-phases se juge sur la phase **du match** : sa phase
 * d'élimination n'a rien à rebâtir (`MULTI` reste verrouillant si la phase est
 * introuvable).
 */
const ROUND_REBUILDING_FORMATS: ReadonlySet<TournamentFormat | PhaseFormat> = new Set<TournamentFormat | PhaseFormat>([
  "SWISS",
  "BG_SURVIE",
  "MULTI",
  "GROUPS",
]);

/**
 * Tournoi d'un match à enregistrer, avant la transaction d'« Enregistrer » ;
 * `locksTournament` : le format du match — celui de sa phase, sinon du
 * tournoi — exige le verrou du tournoi (`ROUND_REBUILDING_FORMATS`).
 *
 * @throws `MATCH_NOT_FOUND`, `MATCH_NOT_READY`, `MATCH_ALREADY_COMPLETED`,
 *         `INVALID_FORFEIT_TEAM_ID`, `INVALID_REQUEST`
 */
async function saveTargetTournament(
  connection: PoolConnection,
  matchId: number,
  entry: AdminScoreEntry,
): Promise<{ tournamentId: number; locksTournament: boolean }> {
  const [rows] = await connection.execute<
    (RowDataPacket & {
      tournament_id: number;
      team1_id: number | null;
      team2_id: number | null;
      status: string;
      format: TournamentFormat;
    })[]
  >(
    `SELECT m.tournament_id, m.team1_id, m.team2_id, m.status, COALESCE(p.format, t.format) AS format
     FROM bg_matches m
     JOIN bg_tournaments t ON t.id = m.tournament_id
     LEFT JOIN bg_tournament_phases p ON p.id = m.phase_id AND p.tournament_id = m.tournament_id
     WHERE m.id = ? LIMIT 1`,
    [matchId],
  );
  const row = rows[0];
  if (!row) throw new Error("MATCH_NOT_FOUND");
  assertMatchSavable(row);
  assertSaveEntryFits(row, entry);
  return { tournamentId: Number(row.tournament_id), locksTournament: ROUND_REBUILDING_FORMATS.has(row.format) };
}

async function adminSaveMatchScoresOnce(
  matchId: number,
  entry: AdminScoreEntry,
): Promise<AutoValidationPause & { match: DisputeBeforeResolution }> {
  const db = await getDatabase();
  const connection = await db.getConnection();
  // Un refus de la lecture préalable part sans transaction ouverte : pas de
  // `ROLLBACK` pour rien, dont l'échec masquerait le code du refus.
  let inTransaction = false;

  try {
    // Le tournoi du match, lu **hors transaction** (instruction autonome : elle
    // n'ouvre aucune image qui survivrait au `BEGIN`) — la route ne connaît que
    // le match. Les refus qui ne lisent rien d'autre (match inconnu, clos, sans
    // ses deux engagés, forfait d'une équipe étrangère, saisie mal formée)
    // partent ici, sans attendre le verrou du tournoi ; ils se rejugent sous
    // verrou (`adminSaveMatchScores`), par les mêmes règles (`./save-guard`).
    const { tournamentId, locksTournament } = await saveTargetTournament(connection, matchId, entry);
    // Module résolu avant le verrou : un premier chargement (démarrage à froid,
    // recompilation en dev) ne se fait pas tournoi verrouillé.
    const { adminSaveMatchScores: adminSaveInternal } = await import("./admin");

    await connection.beginTransaction();
    inTransaction = true;
    // Formats qui rebâtissent leurs manches (`ROUND_REBUILDING_FORMATS`) :
    // tournoi d'abord, **en toute première instruction**, puis le match : l'ordre
    // des réconciliations, des gestes qui remontent le temps (annulation d'un
    // abandon, retrait d'une pénalité), de la programmation, de l'autogestion de
    // manche et de la première carte. Une réconciliation **entrée par le verrou
    // du tournoi** qui juge la manche de ce match vierge puis la détruit pour la
    // réapparier passe donc avant (la saisie lit `MATCH_NOT_FOUND`) ou après
    // (elle voit la saisie) — jamais par-dessus une saisie commitée. Le match
    // n'est pas verrouillé pendant cette attente, et aucune image n'est ouverte
    // avant (pas d'`ER_CHECKREAD`).
    //
    // Restent inversés, hors poules (`beginMatchWrite`), les gestes qui prennent
    // le match puis le tournoi : report d'un engagé, forfait déclaré par une
    // équipe (`runPlayerMatchWrite`), « Valider le résultat » et correction
    // d'arbitrage. Sur le **même** match,
    // ils forment avec « Enregistrer » un interblocage que le moteur rompt
    // (« Enregistrer », qui n'a rien écrit, est la victime désignée) et que
    // `retryOnDeadlock` rejoue. Un report dont l'image précède cette saisie peut
    // encore juger sa manche vierge (ERREUR.txt, préexistant).
    //
    // En élimination, aucune réconciliation ne détruit un match non clos : la
    // saisie map par map ne prend que le verrou du match, et les saisies des
    // matchs d'une même manche ne se sérialisent pas sur le tournoi.
    if (locksTournament) await lockTournamentRow(connection, tournamentId);

    const { saved, ...pause } = await adminSaveInternal(connection, matchId, entry);

    // La ligne du match, déjà lue sous verrou par la sauvegarde : rien à relire.
    // Ses deux engagés sont en place (`MATCH_NOT_READY` sinon, `assertMatchSavable`).
    const savedTournamentId = Number(saved.tournament_id);
    const savedMatch: DisputeBeforeResolution = {
      matchId,
      tournamentId: savedTournamentId,
      team1Id: Number(saved.team1_id),
      team2Id: Number(saved.team2_id),
      playedAt: earliestReport(saved.team1_reported_at ?? null, saved.team2_reported_at ?? null),
    };

    // **Aucune réconciliation** : « Enregistrer » note l'avancement d'un match
    // sans jamais le clore (`MATCH_ALREADY_COMPLETED` le garde), et tous les
    // moteurs — classements de ronde suisse et d'endurance, phases,
    // clôture — ne rejouent que des matchs `COMPLETED`. Avec la saisie map par
    // map, ce geste revient à chaque map : les quatre rejeux tournaient pour
    // rien sous le verrou du tournoi.
    await connection.commit();
    flushBotLogs(connection);

    // Instantané seulement : un match non clos ne compte ni au classement du
    // site ni aux statistiques (`playedMatchSql`), et l'état du tournoi ne
    // bouge pas (aucune clôture possible) — listes et classement restent en
    // cache. Le direct de l'accueil, lui, peut montrer ce match à l'antenne.
    publishMatchUpdatedEvent(savedTournamentId, { landingLive: true });
    return { ...pause, match: savedMatch };
  } catch (error) {
    // ROLLBACK raté : l'erreur d'origine reste (rejeu, 409), la connexion est
    // détruite au lieu d'être rendue avec une transaction peut-être ouverte.
    if (inTransaction) await rollbackKeepingError(connection);
    throw error;
  } finally {
    discardBotLogs(connection);
    await releaseWithServerLockWait(connection);
  }
}

/**
 * Déclare le forfait d'une équipe (elle quitte la compétition). Réservé aux
 * formats à classement — Ronde suisse et Tournoi annuel : en élimination, le match perdu
 * suffit à sortir une équipe, il n'y a rien à abandonner.
 *
 * Ouvre sa propre transaction et publie l'évènement de mise à jour.
 *
 * `actor`, l'arbitre qui force l'abandon (`actingUserId` à `null`) : si
 * l'abandon clôt un litige d'un match qu'il joue, les autres membres du staff
 * en sont avertis après le commit, comme pour « Valider le résultat »
 * (`./dispute-self-resolution`, `SCORE_DISPUTE_LOCK.md` § Arbitre qui joue).
 */
export async function forfeitTournamentTeamPublic(
  tournamentId: number,
  teamId: number,
  actingUserId: number | null = null,
  actor?: StaffActor,
  // La suppression d'un compte écrit sa propre ligne, qui dit aussi le forfait
  // (`logDeletionWithdrawal`) : une seule ligne au journal, pas deux.
  // `stillDue`, relu sur la transaction juste après le verrou du tournoi :
  // faux, rien n'est abandonné (`FORFEIT_NO_LONGER_DUE`) — la suppression d'un
  // compte s'assure ainsi qu'il n'a pas été réactivé entre-temps.
  options: { skipForfeitLog?: boolean; stillDue?: (connection: PoolConnection) => Promise<boolean> } = {},
): Promise<void> {
  // Verrous tournoi puis manches, quand « Valider le résultat » prend la manche
  // puis le tournoi (réconciliation) : un interblocage se rejoue
  // (`retryOnDeadlock`) au lieu de renvoyer l'arbitre à son clic.
  const settledDisputes = await retryOnDeadlock(() =>
    forfeitTournamentTeamOnce(tournamentId, teamId, actingUserId, actor, options.skipForfeitLog === true, options.stillDue),
  );
  // Sans attendre (meilleur effort, ne lève jamais), une fois l'abandon acquis.
  // Seul l'abandon imposé à l'**adversaire** de l'arbitre le sert : retirer sa
  // propre équipe est une concession, qu'un joueur peut faire lui-même. Litige
  // ou non : clore ainsi la manche qu'on joue (report gagnant de l'adversaire
  // en attente compris) n'est pas plus discret que la trancher.
  if (actor) {
    for (const match of settledDisputes) {
      const opponent = match.team1Id === teamId ? match.team2Id : match.team1Id;
      void alertSelfImposedForfeit(match, actor, [opponent]);
    }
  }
}

/** Une tentative d'abandon ; rend les litiges qu'il a clos. */
async function forfeitTournamentTeamOnce(
  tournamentId: number,
  teamId: number,
  actingUserId: number | null,
  actor: StaffActor | undefined,
  skipForfeitLog = false,
  stillDue?: (connection: PoolConnection) => Promise<boolean>,
): Promise<DisputeBeforeResolution[]> {
  const db = await getDatabase();
  const connection = await db.getConnection();
  let settledDisputes: DisputeBeforeResolution[] = [];

  try {
    await connection.beginTransaction();
    // Verrou du tournoi **en premier** (`lockTournamentRow`) : les litiges lus
    // ci-dessous et le droit relu ensuite le sont sur l'état que l'abandon
    // écrit, pas sur un instantané figé avant l'attente du verrou.
    await lockTournamentRow(connection, tournamentId);
    if (stillDue && !(await stillDue(connection))) throw new Error("FORFEIT_NO_LONGER_DUE");
    const openMatches = actingUserId === null && actor ? await lockOpenMatches(connection, tournamentId, teamId) : [];

    // Droit relu **dans la transaction**, comme à l'inscription
    // (`registerCurrentUserTeam`) : la route l'a déjà lu pour décider quoi
    // afficher, mais elle l'a fait sur une connexion rendue depuis. Entre les
    // deux, l'appelant a pu être rétrogradé ou sorti du roster — et le geste,
    // lui, ne se défait pas : l'équipe quitte le tournoi, capital à zéro en Tournoi
    // annuel. Le droit d'engager comme celui de désengager se juge à l'instant
    // de l'écriture, pas à celui où la page a été rendue.
    //
    // `null` = arbitrage : le staff `tournaments` forfaite n'importe quel
    // engagé, il n'a pas d'engagé à lui à comparer.
    if (actingUserId !== null) {
      const tournament = await loadTournamentRow(connection, tournamentId);
      if (!tournament) throw new Error("TOURNAMENT_NOT_FOUND");

      const entrant = await resolveUserEntrant(connection, tournament, actingUserId);
      if (entrant.teamId === null || entrant.teamId !== teamId) throw new Error("FORBIDDEN");
      if (!entrant.canActForEntrant) throw new Error("NOT_TEAM_MANAGER");
    }

    await runForfeitEngine(connection, tournamentId, teamId);

    // La ligne d'abandon est réservée par le moteur du format concerné
    // (suisse, endurance) : elle ne part qu'une fois l'abandon écrit.
    if (!skipForfeitLog) queueBotLog(connection, { kind: "forfeit", tournamentId, teamId });
    settledDisputes = await keepSettled(connection, openMatches);

    await connection.commit();
    flushBotLogs(connection);

    publishUpdatedEvent(tournamentId);
  } catch (error) {
    await rollbackKeepingError(connection);
    throw error;
  } finally {
    discardBotLogs(connection);
    await releaseWithServerLockWait(connection);
  }
  return settledDisputes;
}

/**
 * L'abandon écrit par le moteur du format — celui de la **phase courante** en
 * multi-phases —, puis la réconciliation des phases.
 */
async function runForfeitEngine(connection: PoolConnection, tournamentId: number, teamId: number): Promise<void> {
  const [formatRows] = await connection.execute<(RowDataPacket & { format: string; state?: TournamentState })[]>(
    `SELECT format, state FROM bg_tournaments WHERE id = ? LIMIT 1`,
    [tournamentId],
  );
  const format = formatRows[0]?.format ?? null;

  // En multi-phases, c'est le format de la PHASE COURANTE qui décide : un
  // abandon garde tout son sens pendant une phase de ronde
  // suisse, même si le tournoi lui-même porte le format « MULTI ».
  let engineFormat = format;
  let forfeitPhaseId = 0;

  if (format === "MULTI") {
    const [phaseRows] = await connection.execute<
      (RowDataPacket & { id: number; format: string })[]
    >(
      `SELECT p.id, p.format
       FROM bg_tournament_phases p
       JOIN bg_tournaments t ON t.current_phase_id = p.id
       WHERE t.id = ? LIMIT 1`,
      [tournamentId],
    );
    engineFormat = phaseRows[0]?.format ?? null;
    forfeitPhaseId = Number(phaseRows[0]?.id ?? 0);
  }

  if (engineFormat === "SWISS") {
    const { forfeitSwissTeam } = await import("./swiss");
    await forfeitSwissTeam(tournamentId, teamId, connection, forfeitPhaseId);
  } else if (engineFormat === "GROUPS") {
    // Un tournoi peut se clore **sur** ses poules (une seule qualifiée) : un
    // abandon y réécrirait le palmarès, sans annulation possible.
    if (formatRows[0]?.state !== "RUNNING") throw new Error("TOURNAMENT_NOT_RUNNING");
    const { forfeitGroupTeam } = await import("./groups");
    await forfeitGroupTeam(connection, forfeitPhaseId, teamId);
  } else if (engineFormat === "BG_SURVIE") {
    const { forfeitEnduranceTeam } = await import("./bg-survie/forfeit");
    await forfeitEnduranceTeam(tournamentId, teamId, connection);
  } else {
    throw new Error("FORMAT_WITHOUT_FORFEIT");
  }

  if (format === "MULTI") {
    const { reconcilePhases } = await import("./phases");
    await reconcilePhases(tournamentId, connection);
  }
}

/**
 * Les manches ouvertes de l'engagé qui abandonne (deux engagées connues),
 * verrouillées : l'état que l'abandon va clore, qu'un report concurrent ne
 * change plus d'ici le commit. Deux temps : lues sans verrou, puis celles-là
 * seules verrouillées **par clé primaire** (table seule, MariaDB) — un
 * `FOR UPDATE` filtré sur des colonnes sans index verrouillerait toutes les
 * manches parcourues du tournoi. Le premier report, lu avant que l'abandon ne
 * l'efface, date la manche (`playedAt`).
 */
async function lockOpenMatches(
  connection: PoolConnection,
  tournamentId: number,
  teamId: number,
): Promise<DisputeBeforeResolution[]> {
  const [open] = await connection.execute<(RowDataPacket & { id: number })[]>(
    `SELECT id FROM bg_matches
      WHERE tournament_id = ? AND status <> 'COMPLETED' AND (team1_id = ? OR team2_id = ?)`,
    [tournamentId, teamId, teamId],
  );
  if (open.length === 0) return [];
  const [rows] = await connection.execute<
    (RowDataPacket & {
      id: number;
      team1_id: number | null;
      team2_id: number | null;
      team1_reported_at: ReportInstant | null;
      team2_reported_at: ReportInstant | null;
    })[]
  >(
    `SELECT id, team1_id, team2_id, team1_reported_at, team2_reported_at
       FROM bg_matches
      WHERE id IN (${sqlPlaceholders(open.length)}) AND status <> 'COMPLETED'
      FOR UPDATE`,
    open.map((row) => Number(row.id)),
  );
  return rows
    .filter((row) => row.team1_id !== null && row.team2_id !== null)
    .map((row) => ({
      matchId: Number(row.id),
      tournamentId,
      team1Id: Number(row.team1_id),
      team2Id: Number(row.team2_id),
      playedAt: earliestReport(row.team1_reported_at, row.team2_reported_at),
    }));
}

/** Parmi ces manches, celles que l'abandon vient de clore. */
async function keepSettled(
  connection: PoolConnection,
  disputes: DisputeBeforeResolution[],
): Promise<DisputeBeforeResolution[]> {
  if (disputes.length === 0) return [];
  const [rows] = await connection.execute<(RowDataPacket & { id: number })[]>(
    `SELECT id FROM bg_matches WHERE id IN (${sqlPlaceholders(disputes.length)}) AND status = 'COMPLETED'`,
    disputes.map((dispute) => dispute.matchId),
  );
  const settled = new Set(rows.map((row) => Number(row.id)));
  return disputes.filter((dispute) => settled.has(dispute.matchId));
}

/**
 * Inflige une pénalité de points d'endurance à un engagé (mode « Tournoi
 * annuel »). Ouvre sa propre transaction, journalise et publie la mise à jour.
 *
 * Le contrôle de permission appartient à la route : ici, on suppose l'arbitrage
 * déjà établi — comme pour l'abandon forcé juste au-dessus.
 */
export async function applyEndurancePenaltyPublic(
  tournamentId: number,
  teamId: number,
  points: number,
  reason: string,
  authorId: number | null,
): Promise<void> {
  const db = await getDatabase();
  const connection = await db.getConnection();

  try {
    await connection.beginTransaction();

    const { applyEndurancePenalty } = await import("./bg-survie/penalties");
    const applied = await applyEndurancePenalty(
      tournamentId,
      teamId,
      points,
      reason,
      authorId,
      connection,
    );

    // Le motif **tel qu'il est stocké** : le moteur l'a normalisé, et le canal
    // Discord montrerait sinon un espacement que la page ne montre pas.
    queueBotLog(connection, {
      kind: "endurance_penalty",
      tournamentId,
      teamId,
      points,
      reason: applied.reason,
    });

    await connection.commit();
    flushBotLogs(connection);

    publishUpdatedEvent(tournamentId);
  } catch (error) {
    await rollbackKeepingError(connection);
    throw error;
  } finally {
    discardBotLogs(connection);
    await releaseWithServerLockWait(connection);
  }
}

/**
 * Retire une pénalité d'endurance : le rejeu rend les points et défait tout ce
 * que la sanction avait entraîné.
 *
 * La ligne du journal porte l'engagé et le montant **relus avant l'effacement** :
 * la résolution des entrées se fait après le commit, où la ligne n'existe plus.
 */
export async function liftEndurancePenaltyPublic(
  tournamentId: number,
  penaltyId: number,
): Promise<void> {
  // Tournoi puis manches postérieures verrouillées (`laterRoundHasScoreInput`),
  // quand un report prend son match puis le tournoi : l'interblocage se rejoue.
  await retryOnDeadlock(() => liftEndurancePenaltyOnce(tournamentId, penaltyId));
}

async function liftEndurancePenaltyOnce(tournamentId: number, penaltyId: number): Promise<void> {
  const db = await getDatabase();
  const connection = await db.getConnection();

  try {
    // Module résolu avant la transaction : un premier chargement (démarrage à
    // froid, recompilation en dev) ne se fait pas tournoi verrouillé.
    const { liftEndurancePenalty } = await import("./bg-survie/penalties");
    await connection.beginTransaction();
    // Verrou du tournoi attendu sans borne, en toute première instruction : la
    // lecture verrouillée de la ligne du tournoi par le moteur
    // (`loadTournament(…, true)`), une seule requête pour les deux. Seule la
    // lecture des manches suivantes a une attente bornée
    // (`laterRoundHasScoreInput`, `./lock-wait`) — comme l'annulation d'un abandon.
    const lifted = await liftEndurancePenalty(tournamentId, penaltyId, connection);

    queueBotLog(connection, {
      kind: "endurance_penalty_lifted",
      tournamentId,
      teamId: lifted.teamId,
      points: lifted.points,
    });

    await connection.commit();
    flushBotLogs(connection);

    // Aucun résultat de match ne change : même invalidation que l'annulation
    // d'un abandon.
    publishStandingsReplayedEvent(tournamentId);
  } catch (error) {
    // ROLLBACK raté : l'erreur d'origine reste, la connexion est détruite.
    await rollbackKeepingError(connection);
    throw error;
  } finally {
    discardBotLogs(connection);
    await releaseWithServerLockWait(connection);
  }
}

/**
 * Tranche une rencontre par l'arbitrage. `actor`, l'arbitre qui tranche : s'il
 * joue une manche **en litige**, les autres membres du staff en sont avertis
 * après le commit (`./dispute-self-resolution`, `SCORE_DISPUTE_LOCK.md`).
 */
export async function adminResolveMatchPublic(
  matchId: number,
  entry: AdminResolveEntry,
  actor?: StaffActor,
): Promise<void> {
  // Même risque d'interblocage que le report d'un engagé (`retryOnDeadlock`).
  const settled = await retryOnDeadlock(() => adminResolveMatchOnce(matchId, entry));
  // Sans attendre : l'arbitre voit « Résultat validé » sans patienter derrière
  // l'envoi des notifications au staff (meilleur effort, ne lève jamais).
  if (settled && actor) {
    if (settled.kind === "corrected") void alertSelfCorrectedResult(settled.match, actor);
    else void alertSelfResolvedDispute(settled.match, actor);
  }
}

type ResolvedMatchHead = RowDataPacket & MatchOutcomeColumns & {
  tournament_id: number;
  team1_id: number | null;
  team2_id: number | null;
  status: string;
  team1_report_score: number | null;
  team2_report_score: number | null;
  team1_reported_at: ReportInstant | null;
  team2_reported_at: ReportInstant | null;
};

/** Ce qu'un arbitrage écrit d'une manche : une correction qui n'y change rien n'en est pas une. */
type MatchOutcomeColumns = {
  team1_score: number | null;
  team2_score: number | null;
  winner_team_id: number | null;
  forfeit_team_id: number | null;
  double_forfeit: number | null;
};

const MATCH_OUTCOME_COLUMNS = "team1_score, team2_score, winner_team_id, forfeit_team_id, double_forfeit";

function sameOutcome(a: MatchOutcomeColumns, b: MatchOutcomeColumns): boolean {
  const key = (row: MatchOutcomeColumns) =>
    [row.team1_score, row.team2_score, row.winner_team_id, row.forfeit_team_id, Number(row.double_forfeit ?? 0)]
      .map((value) => (value === null ? "" : String(Number(value))))
      .join("|");
  return key(a) === key(b);
}

/**
 * Ce que l'arbitrage vient de trancher et qu'un arbitre qui joue ne fait pas en
 * silence : un **litige**, ou la **correction** d'un résultat déjà acquis (un
 * litige tranché par un arbitre neutre ne se renverse pas sans avertir).
 * `null` sinon — première validation hors litige.
 */
type SettledByReferee = { kind: "resolved" | "corrected"; match: DisputeBeforeResolution };

async function adminResolveMatchOnce(
  matchId: number,
  entry: AdminResolveEntry,
): Promise<SettledByReferee | null> {
  const db = await getDatabase();
  const connection = await db.getConnection();

  try {
    await beginMatchWrite(connection, matchId);

    // Lecture **verrouillante** (table seule, MariaDB) — la même ligne que
    // `adminResolveMatch` verrouille ensuite : le litige se lit sur l'état que
    // l'arbitrage tranche, pas sur un état qu'une saisie concurrente change.
    const [matchData] = await connection.execute<ResolvedMatchHead[]>(
      `SELECT tournament_id, team1_id, team2_id, status, team1_report_score, team2_report_score,
              team1_reported_at, team2_reported_at, ${MATCH_OUTCOME_COLUMNS}
         FROM bg_matches WHERE id = ? LIMIT 1 FOR UPDATE`,
      [matchId],
    );

    if (matchData.length === 0) throw new Error("MATCH_NOT_FOUND");
    const head = matchData[0];
    const tournamentId = Number(head.tournament_id);
    const disputed = isScoreDisputed({
      status: head.status,
      team1Reported: head.team1_report_score !== null,
      team2Reported: head.team2_report_score !== null,
    });
    const wasCompleted = head.status === "COMPLETED";
    let dispute: SettledByReferee | null =
      (disputed || wasCompleted) && head.team1_id !== null && head.team2_id !== null
        ? {
            kind: wasCompleted ? "corrected" : "resolved",
            match: {
              matchId,
              tournamentId,
              team1Id: Number(head.team1_id),
              team2Id: Number(head.team2_id),
              playedAt: earliestReport(head.team1_reported_at, head.team2_reported_at),
            },
          }
        : null;

    const { adminResolveMatch } = await import("./admin");
    await adminResolveMatch(connection, matchId, entry);
    // « Match terminé » dira « résultat validé par le staff » (`./bot-logs`).
    markResultValidatedByStaff(connection, matchId);

    // Correction : seule une issue **changée** en est une (revalider le même
    // résultat, pour relancer la propagation par exemple, n'avertit personne).
    if (dispute?.kind === "corrected") {
      const [after] = await connection.execute<(RowDataPacket & MatchOutcomeColumns)[]>(
        `SELECT ${MATCH_OUTCOME_COLUMNS} FROM bg_matches WHERE id = ? LIMIT 1`,
        [matchId],
      );
      if (after.length === 0 || sameOutcome(head, after[0])) dispute = null;
    }

    await tryAutoResolveByes(connection, tournamentId);

    const { reconcileSwiss } = await import("./swiss");
    await reconcileSwiss(tournamentId, connection);
    const { reconcileEndurance } = await import("./bg-survie/reconcile");
    await reconcileEndurance(tournamentId, connection);

    const { reconcilePhases: reconcileMultiPhases } = await import("./phases");
    await reconcileMultiPhases(tournamentId, connection);

    await finalizeTournamentIfDone(connection, tournamentId);

    await connection.commit();
    flushBotLogs(connection);

    publishScoreReportedEvent(tournamentId, matchId);
    // Même raison que pour la sauvegarde de scores : l'état d'avant n'a pas pu
    // être lu, l'id du tournoi ne se découvrant qu'en cours de transaction. Un
    // arbitrage reste rare, contrairement au report de score.
    invalidateTournamentLists();
    // Une correction peut retirer à un compte anonymisé son seul match joué :
    // sa fiche tombe aussitôt (`/rgpd`), sans attendre l’échéance de la liste.
    if (dispute?.kind === "corrected") invalidateProfilelessPlayers();
    return dispute;
  } catch (error) {
    await rollbackKeepingError(connection);
    throw error;
  } finally {
    discardBotLogs(connection);
    await releaseWithServerLockWait(connection);
  }
}
