import type { RowDataPacket } from "mysql2/promise";
import { toIso } from "@/lib/server/serialization";
import { toParticipantType } from "@/lib/shared/participants";
import type { BracketMatch, BracketType, MatchScoreReport, TournamentCard, TournamentGame, TournamentPhase } from "@/lib/shared/types";
import type { MatchMapResult } from "@/lib/shared/match-maps";
import { parseMatchFormat } from "@/lib/shared/match-format";
import { phaseFormatsFromRow } from "@/lib/shared/match-format-resolution";
import { phaseQualification } from "@/lib/shared/tournament-phases";
import {
  parseRegistrationFilters,
  type PlayerRequirement,
} from "@/lib/shared/registration-filters";
import {
  firstStreamUrl,
  normalizeStreamUrl,
  shownStreams,
  type MatchLiveTrigger,
} from "@/lib/shared/live-streams";
import { normalizeReplayUrl } from "@/lib/shared/match-replay";
import { parseTournamentImage } from "@/lib/shared/tournament-image";
import { castBeforeLaunch, currentLaunchState, launchReadiness, launchStateIsCurrent } from "@/lib/shared/match-launch";
import { firstBanTeamId, matchHostTeamId, refereeHostedFirstBanTeamId } from "@/lib/shared/match-referee";
import { parseMapPicks } from "@/lib/shared/round-maps";
import { parseStoredMapPointTarget } from "@/lib/shared/map-points";
import { visibleText } from "@/lib/shared/visible-text";
import { nullableId } from "@/lib/shared/nullable-id";
import { localizeBracketPlaceholder } from "@/lib/shared/bracket-placeholders";
import { castEligibilityBlock } from "./cast-eligibility";
import type { MatchCasterRow, MatchStreamRow } from "./match-casters";
import { refereeKept, refereeKey } from "./referee-names";

export type TournamentRow = RowDataPacket & {
  id: number;
  name: string;
  description: string | null;
  format: "SINGLE" | "DOUBLE" | "SWISS" | "SURVIVAL" | "MULTI" | "BG_SURVIE";
  game: "OW" | "MR";
  max_teams: number;
  state: "UPCOMING" | "REGISTRATION" | "RUNNING" | "FINISHED";
  start_visibility_at: Date;
  registration_open_at: Date;
  registration_close_at: Date;
  start_at: Date;
  bracket_size: number | null;
  created_at: Date;
  organizer_user_id: number;
  finished_at: Date | null;
  has_third_place_match: number;
  survival_rounds_before_first_cut: number | null;
  survival_rounds_per_cut: number | null;
  survival_current_round: number;
  current_phase_id: number | null;
  /** 1 = l'ordre de seeding a été fixé à la main par le staff. */
  manual_seeding: number;
  /** `SOLO` = tournoi individuel : les joueurs s'inscrivent eux-mêmes. */
  participant_type: "TEAM" | "SOLO";
  /** Format des matchs (`BO`/`FT`) ; NULL = saisie de score libre. */
  match_format_type: "BO" | "FT" | null;
  match_format_value: number | null;
  /** Plafond de maps décisives ; NULL = le plafond naturel du format. */
  match_format_max_maps: number | null;
  /** 1 = un match peut se clore sans vainqueur (map nulle). */
  match_format_draws: number;
  /** Format de l'arbre final en BG Survie ; NULL = celui du tournoi. */
  endurance_playoff_format_type: "BO" | "FT" | null;
  endurance_playoff_format_value: number | null;
  /** Conditions d'inscription (hors équipes fantômes). */
  registration_discord_requirement: PlayerRequirement;
  registration_blizzard_requirement: PlayerRequirement;
  registration_min_players: number;
  /**
   * 1 = matchs planifiés par l'arbitrage. Facultatif dans le type : une lecture
   * qui ne le sélectionne pas rend l'option éteinte, ce qui ne sert qu'à
   * l'affichage — les écritures qui en dépendent la relisent elles-mêmes.
   */
  referee_scheduling?: number | null;
  /**
   * 1 = phase de lancement des matchs allumée (« Prêt », modale). Facultatif
   * comme `referee_scheduling` : une lecture qui ne le sélectionne pas rend
   * l'option éteinte, le défaut de la colonne.
   */
  match_launch_phase?: number | null;
  /** Format Duel / Arcade : points par carte, `NULL` = éteint (`lib/shared/map-points.ts`). */
  map_point_target?: number | null;
  /** 1 = salons vocaux d'équipe (`docs/features/MATCH_VOICE.md`) ; absent = éteinte. */
  team_voice_channels?: number | null;
  /** 0 = check-in des matchs éteint (`MATCH_CHECK_IN_SETTING.md`) ; absent = allumé. */
  match_check_in?: number | null;
  /** 1 = tirage au sort de l'ordre de départ (`RANDOM_SEEDING.md`) ; absent = éteint. */
  random_seeding?: number | null;
  /** Instant du dernier tirage ; valable s'il suit la clôture des inscriptions. */
  random_seeding_drawn_at?: Date | string | null;
  /** Chaîne officielle du tournoi ; NULL = aucune diffusion annoncée. */
  live_url: string | null;
  /**
   * Règles de ban (`docs/features/ROUND_MAPS.md`). Facultatives : seule
   * `loadTournamentRow` les sélectionne, et l'instantané les reprend sans
   * relire la ligne (`loadMapRules`).
   */
  first_ban_rule?: string | null;
  next_ban_rule?: string | null;
  next_pick_rule?: string | null;
  /**
   * Illustration ou logo (`lib/shared/tournament-image.ts`) ; NULL = aucune.
   * Facultatifs dans le type : seules les lectures qui rendent une carte les
   * sélectionnent.
   */
  image_url?: string | null;
  image_fit?: string | null;
  image_focus_x?: number | null;
  image_focus_y?: number | null;
};

export type RegistrationRow = RowDataPacket & {
  team_id: number;
  team_name: string;
  logo_url: string | null;
  seed: number | null;
  final_rank: number | null;
  registered_at: Date;
};

export type MatchRow = RowDataPacket & {
  id: number;
  tournament_id: number;
  bracket: BracketType;
  round_number: number;
  match_number: number;
  status: "PENDING" | "READY" | "AWAITING_CONFIRMATION" | "COMPLETED";
  team1_id: number | null;
  team2_id: number | null;
  team1_name: string | null;
  team2_name: string | null;
  team1_placeholder: string | null;
  team2_placeholder: string | null;
  team1_score: number | null;
  team2_score: number | null;
  winner_team_id: number | null;
  loser_team_id: number | null;
  forfeit_team_id: number | null;
  /** 1 = les deux engagées ont déclaré forfait (`lib/shared/double-forfeit.ts`). */
  double_forfeit?: number | null;
  next_winner_match_id: number | null;
  next_winner_slot: number | null;
  next_loser_match_id: number | null;
  next_loser_slot: number | null;
  team1_report_score: number | null;
  team1_report_opponent_score: number | null;
  team1_reported_at: Date | null;
  team2_report_score: number | null;
  team2_report_opponent_score: number | null;
  team2_reported_at: Date | null;
  score_deadline_at: Date | null;
  /** Validation d'office d'un report seul suspendue par l'arbitrage (`AUTO_VALIDATION_PAUSED_SQL`). */
  score_validation_paused?: number | null;
  updated_at: Date;
  phase_id: number;
  phase_position: number | null;
  /** NULL = pas d'horaire annoncé (cf. `lib/shared/match-schedule.ts`). */
  start_at: Date | null;
  /** NULL = aucune date butoir (`docs/features/SCHEDULE_DEADLINE.md`) ; absente des lectures qui ne la demandent pas. */
  schedule_deadline_at?: Date | null;
  /** NULL = match non casté (cf. `lib/shared/live-streams.ts`). */
  live_trigger: MatchLiveTrigger | null;
  /** Caster maître du mode d'antenne (`lib/shared/live-trigger-owner.ts`) — absent des lectures partielles. */
  live_trigger_user_id?: number | null;
  live_started_at: Date | null;
  /** Lancement (`lib/shared/match-launch.ts`) — absents des lectures partielles. */
  host_team_id?: number | null;
  lobby_opened_at?: Date | null;
  launch_pairing?: string | null;
  launched_at?: Date | null;
  team1_ready_at?: Date | null;
  team2_ready_at?: Date | null;
  team1_is_ghost?: number | null;
  team2_is_ghost?: number | null;
  /** Arbitre désigné, autogestion, première carte (`docs/features/MATCH_REFEREE.md`). */
  referee_user_id?: number | null;
  referee_ready_at?: Date | null;
  self_managed?: number | null;
  first_map?: string | null;
  map_picks?: string | null;
  /** Prod du match (`docs/features/MATCH_PROD.md`), son pseudo public. */
  prod_user_id?: number | null;
  prod_pseudo?: string | null;
  prod_is_deleted?: number | null;
  /** La prod ne remplit plus la condition (rôle perdu, compte suspendu, joueuse du match) : tue avant le lancement. */
  prod_unfit?: number | null;
  /** Pseudo de l'arbitre désigné, tel qu'en base : il entre dans l'empreinte (`refereeKey`). */
  referee_pseudo?: string | null;
  /** Condition d'arbitrage de l'arbitre désigné (`refereeKeptColumns`). */
  referee_discord_verified_at?: Date | null;
  referee_discord_pseudo?: string | null;
  referee_blizzard_sub?: string | null;
  referee_overwatch_battletag_typed?: number | null;
  referee_overwatch_battletag?: string | null;
  referee_is_deleted?: number | null;
  referee_is_admin?: number | null;
  referee_platform_roles_json?: unknown;
  /** Opposition retenue de l'arbitre désigné (`referee-objection.ts`) : il ne compte plus. */
  referee_objection_at?: Date | string | null;
  /** `1` si l'arbitre désigné joue l'un des deux engagés (membre en cours ou entrée solo). */
  referee_plays_match?: number | null;
  /** NULL = aucune rediff (cf. `lib/shared/match-replay.ts`). */
  replay_url?: string | null;
};

export type TournamentListRow = TournamentRow & {
  registered_teams: number;
  /** Colonnes d'avancement lues avec la liste (`list-summary.ts`). */
  swiss_total_rounds: number | null;
  swiss_current_round: number;
  endurance_current_round: number;
  endurance_max_rounds: number | null;
  endurance_playoff_size: number | null;
  endurance_playoffs_started: number;
};

export type PhaseRow = RowDataPacket & {
  id: number;
  tournament_id: number;
  position: number;
  name: string | null;
  format: "SINGLE" | "DOUBLE" | "SWISS" | "SURVIVAL" | "GROUPS";
  qualifier_mode: "COUNT" | "PERCENT";
  qualifier_value: number;
  has_third_place_match: number;
  swiss_total_rounds: number | null;
  survival_rounds_before_first_cut: number | null;
  survival_rounds_per_cut: number | null;
  survival_current_round: number;
  survival_barrage_rounds: number;
  group_count?: number | null;
  group_qualifiers?: number | null;
  match_format_type?: "BO" | "FT" | null;
  match_format_value?: number | null;
  match_format_max_maps?: number | null;
  match_format_draws?: number | null;
  final_format_type?: "BO" | "FT" | null;
  final_format_value?: number | null;
  state: "PENDING" | "RUNNING" | "FINISHED" | "SKIPPED";
  entrants: number | null;
  qualifiers: number | null;
  max_rounds: number | null;
  bracket_size: number | null;
  started_at: Date | null;
  finished_at: Date | null;
  created_at: Date;
};

const intOrNull = (value: number | null | undefined): number | null =>
  value === null || value === undefined ? null : Number(value);

export function mapPhase(row: PhaseRow): TournamentPhase {
  const groupCount = intOrNull(row.group_count);
  const groupQualifiers = intOrNull(row.group_qualifiers);
  return {
    id: Number(row.id),
    position: Number(row.position),
    name: row.name,
    format: row.format,
    ...phaseQualification({
      format: row.format,
      qualifierMode: row.qualifier_mode,
      qualifierValue: Number(row.qualifier_value),
      groupCount,
      groupQualifiers,
    }),
    groupCount,
    groupQualifiers,
    ...phaseFormatsFromRow(row),
    hasThirdPlaceMatch: Boolean(row.has_third_place_match),
    swissTotalRounds: row.swiss_total_rounds === null ? null : Number(row.swiss_total_rounds),
    survivalRoundsBeforeFirstCut:
      row.survival_rounds_before_first_cut === null ? null : Number(row.survival_rounds_before_first_cut),
    survivalRoundsPerCut:
      row.survival_rounds_per_cut === null ? null : Number(row.survival_rounds_per_cut),
    state: row.state,
    entrants: row.entrants === null ? null : Number(row.entrants),
    qualifiers: row.qualifiers === null ? null : Number(row.qualifiers),
    maxRounds: row.max_rounds === null ? null : Number(row.max_rounds),
    startedAt: toIso(row.started_at),
    finishedAt: toIso(row.finished_at),
  };
}

export function statusFromTeams(
  team1Id: number | null,
  team2Id: number | null,
): "PENDING" | "READY" {
  return team1Id !== null && team2Id !== null ? "READY" : "PENDING";
}

export function mapCard(row: TournamentListRow): TournamentCard {
  return {
    id: Number(row.id),
    name: row.name,
    description: row.description,
    format: row.format,
    game: row.game,
    participantType: toParticipantType(row.participant_type),
    maxTeams: Number(row.max_teams),
    registeredTeams: Number(row.registered_teams),
    state: row.state,
    startVisibilityAt: toIso(row.start_visibility_at)!,
    registrationOpenAt: toIso(row.registration_open_at)!,
    registrationCloseAt: toIso(row.registration_close_at)!,
    startAt: toIso(row.start_at)!,
    hasThirdPlaceMatch: Boolean(row.has_third_place_match),
    survivalRoundsBeforeFirstCut:
      row.survival_rounds_before_first_cut === null
        ? null
        : Number(row.survival_rounds_before_first_cut),
    survivalRoundsPerCut:
      row.survival_rounds_per_cut === null ? null : Number(row.survival_rounds_per_cut),
    phases: null,
    matchFormat: parseMatchFormat(
      row.match_format_type,
      row.match_format_value,
      row.match_format_max_maps,
      row.match_format_draws,
    ),
    endurancePlayoffFormat: parseMatchFormat(
      row.endurance_playoff_format_type,
      row.endurance_playoff_format_value,
    ),
    // Tolérant par construction (`parseRegistrationFilters`) : une ligne écrite
    // avant ces colonnes, ou une valeur abîmée, retombe sur les défauts plutôt
    // que de rendre un tournoi inscriptible par personne.
    registrationFilters: parseRegistrationFilters(
      row.registration_discord_requirement,
      row.registration_min_players,
      row.registration_blizzard_requirement,
    ),
    refereeScheduling: Number(row.referee_scheduling ?? 0) === 1,
    launchPhase: Number(row.match_launch_phase ?? 0) === 1,
    mapPointTarget: parseStoredMapPointTarget(row.map_point_target),
    teamVoiceChannels: Number(row.team_voice_channels ?? 0) === 1,
    matchCheckIn: Number(row.match_check_in ?? 1) !== 0,
    randomSeeding: Number(row.random_seeding ?? 0) === 1,
    randomSeedingDrawnAt: toIso(row.random_seeding_drawn_at ?? null),
    // Revalidé à la lecture, comme dans `findBroadcastingTournament` : une ligne
    // posée avant la liste blanche (ou éditée à la main en base) ne doit jamais
    // ressortir en `href`. Une URL sans schéma, notamment, deviendrait un lien
    // *relatif* et renverrait le visiteur dans le site au lieu de la chaîne.
    liveUrl: normalizeStreamUrl(row.live_url),
    // Filtrée à la sortie (`localUploadUrl`) : seul un fichier du site ressort.
    image: parseTournamentImage(row.image_url, row.image_fit, row.image_focus_x, row.image_focus_y),
    finishedAt: toIso(row.finished_at),
    // Résumés lus à part, par lots pour la liste (`./list-summary`) et sur les
    // lignes déjà chargées pour l'instantané : une ligne de tournoi ne les porte
    // pas.
    champion: null,
    runningProgress: null,
  };
}

/**
 * Casters et streams d'un match, lus à part par lot (`./match-casters`) :
 * l'instantané les passe, une lecture partielle s'en passe (listes vides).
 */
export type MatchCastExtras = {
  /**
   * Jeu du tournoi : la condition de cast et d'arbitrage en dépend (Battle.net
   * rattaché en Overwatch seulement). Absent : Overwatch, la règle la plus stricte.
   */
  game?: TournamentGame;
  casters?: readonly MatchCasterRow[];
  streams?: readonly MatchStreamRow[];
};

export function mapMatch(row: MatchRow, extras: MatchCastExtras = {}): BracketMatch {
  const game = extras.game ?? "OW";
  // Un stream que seul tient un caster que la lecture tait n'est pas montré
  // (sa chaîne n'est plus celle d'un caster du match) ; le stream du staff
  // reste. Le premier lien se tire des streams montrés (`firstStreamUrl`) : ni
  // sous-requête par match dans la lecture du plateau, ni troisième écriture
  // de la règle (`shownStreams`).
  const heldStreams = new Set(
    (extras.casters ?? []).filter((caster) => !casterWithdrawn(row, caster, game)).map((caster) => caster.streamId),
  );
  const shown = shownStreams(
    extras.streams ?? [],
    heldStreams,
    !castBeforeLaunch(row),
    new Set((extras.casters ?? []).map((caster) => caster.streamId)),
  );
  return {
    id: Number(row.id),
    tournamentId: Number(row.tournament_id),
    bracket: row.bracket,
    roundNumber: Number(row.round_number),
    matchNumber: Number(row.match_number),
    status: row.status,
    team1Id: row.team1_id === null ? null : Number(row.team1_id),
    team2Id: row.team2_id === null ? null : Number(row.team2_id),
    team1Name: row.team1_name,
    team2Name: row.team2_name,
    team1Placeholder: localizeBracketPlaceholder(row.team1_placeholder ?? null),
    team2Placeholder: localizeBracketPlaceholder(row.team2_placeholder ?? null),
    team1Score: row.team1_score === null ? null : Number(row.team1_score),
    team2Score: row.team2_score === null ? null : Number(row.team2_score),
    winnerTeamId: row.winner_team_id === null ? null : Number(row.winner_team_id),
    loserTeamId: row.loser_team_id === null ? null : Number(row.loser_team_id),
    forfeitTeamId: row.forfeit_team_id === null ? null : Number(row.forfeit_team_id),
    // Même règle que le serveur (`toMatchScoreState`, `HAS_SCORE_INPUT_SQL`,
    // finalisation, `sync-scope`) : un double forfait ne compte que clos — une
    // ligne rouverte qui garderait le drapeau ne doit pas verrouiller l'interface.
    doubleForfeit: row.status === "COMPLETED" && Number(row.double_forfeit ?? 0) === 1,
    nextWinnerMatchId: row.next_winner_match_id === null ? null : Number(row.next_winner_match_id),
    nextWinnerSlot: row.next_winner_slot === null ? null : Number(row.next_winner_slot),
    nextLoserMatchId: row.next_loser_match_id === null ? null : Number(row.next_loser_match_id),
    nextLoserSlot: row.next_loser_slot === null ? null : Number(row.next_loser_slot),
    scoreDeadlineAt: toIso(row.score_deadline_at),
    scoreAutoValidationPaused: Number(row.score_validation_paused ?? 0) === 1,
    team1Report: mapScoreReport(
      row.team1_report_score,
      row.team1_report_opponent_score,
      row.team1_reported_at,
      1,
    ),
    team2Report: mapScoreReport(
      row.team2_report_score,
      row.team2_report_opponent_score,
      row.team2_reported_at,
      2,
    ),
    // Rempli après coup, par lot, depuis `bg_match_maps` (`attachMatchMaps`).
    maps: [],
    updatedAt: toIso(row.updated_at)!,
    phaseId: Number(row.phase_id ?? 0),
    phasePosition: row.phase_position == null ? null : Number(row.phase_position),
    startAt: toIso(row.start_at ?? null),
    scheduleDeadlineAt: toIso(row.schedule_deadline_at ?? null),
    liveTrigger: row.live_trigger ?? null,
    ...liveTriggerOwnerFields(row, extras.casters ?? [], game),
    // La même lecture que le serveur (`hasOrganisationLink`) : lien posé, case cochée.
    officialBroadcastLink: (extras.streams ?? []).some((stream) => stream.organisation === true && stream.liveUrl !== null),
    liveUrl: normalizeStreamUrl(firstStreamUrl(shown)),
    // Revalidés à la lecture, comme le premier lien.
    streams: shown
      .map((stream) => ({
        id: stream.id,
        liveUrl: normalizeStreamUrl(stream.liveUrl),
        staff: stream.staff,
      })),
    liveStartedAt: toIso(row.live_started_at),
    ...mapMatchLaunch(row, extras.casters ?? [], game),
    // Absent quand le match n'a pas de prod (presque tous) : la clé ne grossit pas chaque trame.
    ...prodField(row, castBeforeLaunch(row)),
    replayUrl: normalizeReplayUrl(row.replay_url ?? null),
  };
}

type MatchProdRow = Pick<MatchRow, "prod_user_id" | "prod_pseudo" | "prod_is_deleted" | "prod_unfit">;

/**
 * La prod du match (`docs/features/MATCH_PROD.md`) : son compte et son pseudo,
 * publics comme ceux d'un caster. Un compte effacé n'est pas montré (son
 * effacement retire déjà ses places à venir) ; avant le lancement
 * (`beforeLaunch`), une prod qui ne remplit plus la condition (rôle perdu,
 * compte suspendu, joueuse du match) est tue, comme un caster inéligible
 * (`casterWithdrawn`), jusqu'à ce que l'entretien du lancement rende sa place.
 */
export function mapMatchProd(row: MatchProdRow, beforeLaunch = false): BracketMatch["prod"] {
  const userId = row.prod_user_id == null ? null : Number(row.prod_user_id);
  if (userId === null || Number(row.prod_is_deleted ?? 0) === 1 || row.prod_pseudo == null) return null;
  if (beforeLaunch && Number(row.prod_unfit ?? 0) === 1) return null;
  return { userId, pseudo: String(row.prod_pseudo) };
}

/** `{ prod }` quand le match en a une montrée, sinon rien — la clé n'est portée que par les matchs qui la tiennent. */
function prodField(row: MatchProdRow, beforeLaunch: boolean): { prod?: NonNullable<BracketMatch["prod"]> } {
  const prod = mapMatchProd(row, beforeLaunch);
  return prod ? { prod } : {};
}

/**
 * Proposition de score d'une engagée, retournée dans l'orientation du plateau.
 * Le stockage parle depuis l'engagée (« mon score », « score adverse ») : pour
 * l'équipe 2, son propre score est donc celui de la **seconde** colonne.
 */
/**
 * Instant de dépôt d'un report tel que les lecteurs le reçoivent : ISO, ou
 * `""` pour un report sans instant. Seule forme : la sérialisation
 * ({@link mapScoreReport}) et les gardes du report qui comparent l'instant
 * renvoyé par la modale (`scoring.ts`) ne peuvent ainsi diverger.
 */
export function reportInstant(reportedAt: Date | string | null | undefined): string {
  return toIso(reportedAt ?? null) ?? "";
}

export function mapScoreReport(
  score: number | null | undefined,
  opponentScore: number | null | undefined,
  reportedAt: Date | string | null | undefined,
  side: 1 | 2,
): MatchScoreReport | null {
  if (score === null || score === undefined || opponentScore === null || opponentScore === undefined) {
    return null;
  }
  const own = Number(score);
  const other = Number(opponentScore);
  return {
    team1Score: side === 1 ? own : other,
    team2Score: side === 1 ? other : own,
    reportedAt: reportInstant(reportedAt),
    maps: [],
  };
}

/**
 * Pose le détail map par map sur des matchs déjà sérialisés
 * (`docs/features/MAP_SCORES.md`) : le détail retenu (`FINAL`), d'où le
 * score du match est dérivé — tout score passe par des maps, hors forfait.
 */
export function attachMatchMaps(
  matches: BracketMatch[],
  mapsByMatch: ReadonlyMap<number, { final: MatchMapResult[]; team1: MatchMapResult[]; team2: MatchMapResult[] }>,
): BracketMatch[] {
  if (mapsByMatch.size === 0) return matches;
  return matches.map((match) => {
    const sets = mapsByMatch.get(match.id);
    if (!sets) return match;
    // Un forfait n'a pas de maps jouées, quel que soit le chemin qui l'a posé
    // (arbitrage, abandon en Survie / Ronde suisse / BG Survie) : son score
    // plein pourrait coïncider avec un détail noté plus tôt.
    const forfeited = match.forfeitTeamId !== null || match.doubleForfeit;
    return {
      ...match,
      // Les propositions gardent `maps: []` ici : l'instantané part à tous les
      // abonnés, leur détail ne voyage que dans le contexte des deux engagés et
      // de l'arbitrage (`loadViewerProposals`, `./match-maps`).
      maps: forfeited ? [] : sets.final,
    };
  });
}

/**
 * Le caster maître du mode d'antenne, s'il caste encore le match et y est
 * montré (`casters`) : son identifiant y est déjà public. Un maître que
 * l'instantané tait (caster tu, devenu inéligible) ou parti n'en est plus un
 * — le serveur juge de même (`loadShownCasterIds`) : le mode reste sans maître,
 * et redevient le sien dès qu'il est montré de nouveau.
 */
function liveTriggerOwnerFields(
  row: MatchRow,
  casters: readonly MatchCasterRow[],
  game: TournamentGame,
): Pick<BracketMatch, "liveTriggerCasterId"> {
  const owner = row.live_trigger_user_id ?? null;
  if (owner === null || row.live_trigger === null) return { liveTriggerCasterId: null };
  const shown = casters.some((caster) => caster.userId === Number(owner) && !casterWithdrawn(row, caster, game));
  return { liveTriggerCasterId: shown ? Number(owner) : null };
}

/**
 * Un caster ne remplit plus la condition (`live` + identité) et le match
 * attend encore son lancement : l'instantané le tait — il ne retient plus de
 * « Prêt », et la lecture de la modale retire son inscription. Un match lancé
 * ou joué garde ses casters : on ne réécrit ni une diffusion en cours ni
 * l'histoire.
 */
function casterWithdrawn(row: MatchRow, caster: MatchCasterRow, game: TournamentGame): boolean {
  if (!castBeforeLaunch(row)) return false;
  return castEligibilityBlock(caster.eligibility, game) !== null;
}

/** Premier ban d'un match arbitré : la règle de l'arbitre hôte, tant qu'il n'est pas joué. */
function refereeFirstBan(
  status: MatchRow["status"],
  team1Id: number | null,
  team2Id: number | null,
): number | null {
  return status === "COMPLETED" ? null : refereeHostedFirstBanTeamId(team1Id, team2Id);
}

/** Champs du lancement d'un match (`lib/shared/match-launch.ts`). */
function mapMatchLaunch(row: MatchRow, allCasters: readonly MatchCasterRow[], game: TournamentGame) {
  const team1Id = nullableId(row.team1_id);
  const team2Id = nullableId(row.team2_id);
  const casters = allCasters.filter((caster) => !casterWithdrawn(row, caster, game));
  const referee = refereeKept(row, game);
  // Un état posé pour un autre appariement ne vaut rien pour celui-ci.
  const launch = currentLaunchState(
    {
      launchPairing: row.launch_pairing ?? null,
      lobbyOpenedAt: toIso(row.lobby_opened_at ?? null),
      launchedAt: toIso(row.launched_at ?? null),
      team1ReadyAt: toIso(row.team1_ready_at ?? null),
      team2ReadyAt: toIso(row.team2_ready_at ?? null),
    },
    team1Id,
    team2Id,
  );
  const current = launchStateIsCurrent(row.launch_pairing ?? null, team1Id, team2Id);
  const readiness = launchReadiness({
    team1ReadyAt: launch.team1ReadyAt,
    team2ReadyAt: launch.team2ReadyAt,
    team1IsGhost: Number(row.team1_is_ghost ?? 0) === 1,
    team2IsGhost: Number(row.team2_is_ghost ?? 0) === 1,
    casters: casters.map((caster) => ({ userId: caster.userId, readyAt: current ? toIso(caster.readyAt) : null })),
    referee: referee ? { readyAt: current ? toIso(row.referee_ready_at ?? null) : null } : null,
  });
  const hostTeamId = matchHostTeamId(nullableId(row.host_team_id), team1Id, team2Id);
  const firstMap = row.first_map ? visibleText(row.first_map) : "";
  return {
    hostTeamId,
    // L'arbitre désigné crée la partie : l'équipe 2 (en bas de l'arbre) bannit la
    // première, quelle que soit la règle du tournoi (`applyMapRules` la garde).
    // Un match arbitré déjà joué n'en dit rien : rien ne garde l'ordre
    // réellement suivi (la règle a changé avec l'arbitre hôte), et la page
    // n'affirme pas un ordre qui n'a peut-être pas été appliqué.
    firstBanTeamId: referee
      ? refereeFirstBan(row.status, team1Id, team2Id)
      : firstBanTeamId(hostTeamId, team1Id, team2Id),
    refereeAssigned: referee,
    // Empreinte de la désignation, jusqu'à la fin du match : la fenêtre
    // « Contacts » s'y relit quand l'arbitre change. Le pseudo aux membres
    // (décision 52) ne se montre, lui, que tant que le score n'est pas déclaré
    // (`showsRefereeName` : `PENDING`/`READY` — textes RGPD « jusqu'à la
    // déclaration de son score ou la fin du tournoi »). Tournoi terminé : `snapshot.ts`.
    refereeKey:
      referee && row.status !== "COMPLETED"
        ? refereeKey(Number(row.id), Number(row.referee_user_id), String(row.referee_pseudo ?? ""))
        : null,
    selfManaged: Number(row.self_managed ?? 0) === 1,
    firstMap: firstMap === "" ? null : firstMap,
    mapPicks: parseMapPicks(row.map_picks),
    casters: casters.map((caster, index) => ({
      userId: caster.userId,
      pseudo: caster.pseudo,
      streamId: caster.streamId,
      ready: readiness.casters[index].ready,
    })),
    lobbyOpenedAt: launch.lobbyOpenedAt,
    launchedAt: launch.launchedAt,
    team1Ready: readiness.team1Ready,
    team2Ready: readiness.team2Ready,
  };
}
