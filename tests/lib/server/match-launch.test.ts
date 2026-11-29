import { beforeEach, describe, expect, it, jest } from "@jest/globals";

jest.mock("@/lib/server/database");
jest.mock("@/lib/server/tournaments/notifications");
jest.mock("@/lib/server/tournaments/cast-notices");
jest.mock("@/lib/server/tournaments/referee-notices");
jest.mock("@/lib/server/tournaments/prod-notices");
jest.mock("@/lib/server/tournaments/staff-action-logs");

import type { PoolConnection } from "mysql2/promise";
import type { NoRefereeCandidate } from "@/lib/shared/match-referee";
import { getDatabase, withConnection } from "@/lib/server/database";
import { invalidateCachedPrefix } from "@/lib/server/cache";
import { publishMatchUpdatedEvent } from "@/lib/server/tournaments/notifications";
import {
  announceCastChange,
  discardCastChanges,
  flushCastChanges,
  queueCastChange,
} from "@/lib/server/tournaments/cast-notices";
import { announceRefereeChange, announceRefereeChanges, queueRefereeChange } from "@/lib/server/tournaments/referee-notices";
import { queueProdChange } from "@/lib/server/tournaments/prod-notices";
import { announceStaffMatchAction } from "@/lib/server/tournaments/staff-action-logs";
import {
  assignMatchReferee,
  claimMatchCast,
  assertMatchTournamentOpen,
  forceLaunchMatch,
  loadViewerIdentityBlocks,
  loadViewerRefereeEligible,
  maintainMatchLaunches,
  releaseIneligibleCast,
  queueDeferredNoRefereeAlerts,
  queueNoRefereeAlerts,
  releaseIneligibleReferee,
  releaseMatchCast,
  releaseMatchReferee,
  releasePlannedMatchCast,
  releaseObjectingReferee,
  relaunchAfterRefereeWithdrawal,
  setMatchFirstMap,
  setMatchHost,
  setCastSettings,
  setMatchReady,
  setMatchSelfManaged,
  setRoundSelfManaged,
  takeMatchReferee,
} from "@/lib/server/tournaments/match-launch";
import { fakeConnection, fakePool, poolBackedWithConnection } from "../../helpers/sql-double";

/**
 * Service du lancement d'un match, contre une connexion **à état** : les
 * écritures sont rejouées sur la ligne du match, si bien qu'une lecture qui
 * suit une écriture voit ce qu'elle a écrit — c'est ce qui décide du lancement.
 */

const TEAM1 = 10;
const TEAM2 = 20;
/** L'appariement de `matchState()`, lu sous verrou et porté par l'annonce d'un changement de caster. */
const PAIRING = { team1Id: TEAM1, team2Id: TEAM2 };
const CASTER = 900;
/** Session hors vue joueur : casts et arbitrages comptent (`PartySession`). */
const ACCOUNT_SESSION = { playerView: false };

type MatchState = {
  id: number;
  forfeit_team_id?: number | null;
  double_forfeit?: number;
  tournament_id: number;
  tournament_state: string;
  /** Jeu du tournoi (la condition de cast et d'arbitrage en dépend). */
  tournament_game: string | null;
  game: string;
  /** Option du tournoi : 1 = phase de lancement allumée. */
  match_launch_phase: number;
  status: string;
  is_bye: number;
  team1_id: number | null;
  team2_id: number | null;
  team1_is_ghost: number;
  team2_is_ghost: number;
  start_at: string | null;
  lobby_opened_at: string | null;
  launch_pairing: string | null;
  launched_at: string | null;
  team1_ready_at: string | null;
  team2_ready_at: string | null;
  host_team_id: number | null;
  /** Arbitre désigné (`docs/features/MATCH_REFEREE.md`), son « Prêt », l'autogestion, la première carte. */
  referee_user_id: number | null;
  referee_ready_at: string | null;
  self_managed: number;
  first_map: string | null;
  /** Mode d'antenne du match (`bg_matches.live_trigger`), absent = non casté. */
  live_trigger?: string | null;
  /** Le caster qui a posé le mode (`bg_matches.live_trigger_user_id`). */
  live_trigger_user_id?: number | null;
  /** Prod du match (`bg_matches.prod_user_id`, `MATCH_PROD.md`), absente : aucune. */
  prod_user_id?: number | null;
  /** `bg_match_casters` du match, dans l'ordre d'inscription. */
  casters: CasterState[];
  /** `bg_match_streams` du match (`staff_owned` : 1 = stream du staff). */
  streams: { id: number; live_url: string | null; staff_owned?: number; link_user_id?: number }[];
};

/** `planned` : inscription posée par le planning (`bg_match_casters.planned`), absente = par le caster. */
type CasterState = { user_id: number; stream_id: number; ready_at: string | null; planned?: number };

/**
 * Raccourci des fixtures : `caster_user_id` / `caster_ready_at` décrivent le
 * premier caster (sur le stream 1), comme avant les co-casters.
 */
type MatchOverrides = Partial<MatchState> & { caster_user_id?: number | null; caster_ready_at?: string | null };

type Membership = { userId: number; teamId: number; roles: string[] };

type World = {
  /** Toutes les instructions reçues, réduites à une ligne, dans l'ordre. */
  issued?: string[];
  /** Paramètres des écritures du BattleTag de cast (`[tag, matchId, userId]`). */
  castBattletagWrites?: unknown[][];
  match: MatchState | null;
  memberships: Membership[];
  soloEntries: { userId: number; teamId: number }[];
  users: Record<number, { discord_verified_at: string | null; discord_pseudo: string | null; blizzard_sub: string | null; overwatch_battletag: string | null; is_deleted: number; is_admin?: number; platform_roles_json?: string | null; referee_objection_at?: string | null }>;
  writes: string[];
  /** Réservations d'alerte d'arbitrage (`bg_referee_alerts`), `match:clé`. */
  alerts?: string[];
  /** Cartes réglées de la manche du match (`bg_tournament_round_maps.slots_json`), aucune par défaut. */
  roundSlots?: string;
  /** Comptes sous une suspension qui court (`bg_account_suspensions`), aucun par défaut. */
  suspendedUsers?: number[];
  /** Compte de la prod relu avant un lancement (`prodUnfitness`) ; par défaut, prod en règle. */
  prodAccounts?: Record<number, { is_deleted: number; holds_prod: number; suspended: number }>;
  /** Tournoi du match pas encore publié (`start_visibility_at` à venir) ; publié par défaut. */
  unpublishedTournament?: boolean;
  /** Comptes à qui le planning tient une ligne PROD sur le match, aucun par défaut. */
  plannedProdUserIds?: number[];
};

const STAMP = "2026-09-24 20:00:00";

function matchState(overrides: MatchOverrides = {}): MatchState {
  const { caster_user_id: casterId = null, caster_ready_at: casterReadyAt = null, ...rest } = overrides;
  const firstCaster: CasterState[] = casterId === null ? [] : [{ user_id: casterId, stream_id: 1, ready_at: casterReadyAt }];
  return {
    id: 42,
    tournament_id: 7,
    tournament_state: "RUNNING",
    tournament_game: "OW",
    game: "OW",
    match_launch_phase: 1,
    status: "READY",
    is_bye: 0,
    team1_id: TEAM1,
    team2_id: TEAM2,
    team1_is_ghost: 0,
    team2_is_ghost: 0,
    start_at: null,
    lobby_opened_at: null,
    launch_pairing: `${TEAM1}:${TEAM2}`,
    launched_at: null,
    team1_ready_at: null,
    team2_ready_at: null,
    host_team_id: null,
    referee_user_id: null,
    referee_ready_at: null,
    self_managed: 0,
    first_map: null,
    casters: firstCaster,
    streams: casterId === null ? [] : [{ id: 1, live_url: null }],
    ...rest,
  };
}

/** Premier caster du match, `null` sans. */
function casterOf(state: World): number | null {
  return state.match?.casters[0]?.user_id ?? null;
}

/** « Prêt » du premier caster, `null` sans. */
function casterReadyOf(state: World): string | null {
  return state.match?.casters[0]?.ready_at ?? null;
}

function world(overrides: Partial<World> = {}): World {
  return {
    match: matchState(),
    memberships: [
      { userId: 1, teamId: TEAM1, roles: ["CAPITAINE"] },
      { userId: 2, teamId: TEAM1, roles: ["DPS"] },
      { userId: 3, teamId: TEAM2, roles: ["OWNER"] },
    ],
    soloEntries: [],
    users: {},
    writes: [],
    ...overrides,
  };
}

/** Les trois signaux « prêt » : posés à `NOW()`, levés à `NULL`. */
function applyReadyStamps(sql: string, set: (column: keyof MatchState, value: unknown) => void) {
  for (const column of ["team1_ready_at", "team2_ready_at", "referee_ready_at"] as const) {
    if (sql.includes(`${column} = NOW()`)) set(column, STAMP);
    if (sql.includes(`${column} = NULL`)) set(column, null);
  }
}

/** Rejoue une écriture sur la ligne du match — ce que ferait la base. */
function applyUpdate(state: World, sql: string, params: unknown[]) {
  const match = state.match;
  if (!match) return;
  const set = (column: keyof MatchState, value: unknown) => {
    (match as Record<string, unknown>)[column] = value;
  };
  applyReadyStamps(sql, set);
  if (sql.includes("lobby_opened_at = COALESCE(lobby_opened_at, NOW())") && !match.lobby_opened_at) {
    set("lobby_opened_at", STAMP);
  }
  if (sql.includes("SET lobby_opened_at = NOW()")) set("lobby_opened_at", STAMP);
  if (sql.includes("launched_at = NOW()")) set("launched_at", STAMP);
  if (sql.includes("SET host_team_id = ?")) set("host_team_id", params[0]);
  if (sql.includes("SET referee_user_id = ?")) set("referee_user_id", params[0]);
  if (sql.includes("referee_ready_at = ?, self_managed = 0")) set("referee_ready_at", params[1]);
  if (sql.includes("referee_user_id = NULL")) set("referee_user_id", null);
  if (sql.includes("self_managed = 1")) set("self_managed", 1);
  if (sql.includes("self_managed = 0")) set("self_managed", 0);
  if (sql.includes("SET first_map = ?")) set("first_map", params[0]);
  if (sql.includes("SET launch_pairing = ?")) {
    set("launch_pairing", params[0]);
    for (const column of ["lobby_opened_at", "launched_at", "team1_ready_at", "team2_ready_at", "referee_ready_at"] as const) {
      set(column, null);
    }
  }
}

/** Contexte du match relu hors verrou (tournoi, statut fantôme). */
function matchContextRows(state: World) {
  const match = state.match;
  if (!match) return [];
  return [{
    tournament_state: match.tournament_state,
    tournament_visible_at: visibleAt(state),
    tournament_game: match.tournament_game,
    match_launch_phase: match.match_launch_phase,
    team1_is_ghost: match.team1_is_ghost,
    team2_is_ghost: match.team2_is_ghost,
  }];
}

/** Candidat au lancement : prêt, jamais lancé (ou appariement périmé), deux équipes. */
function launchCandidateRows(state: World) {
  const match = state.match;
  if (!match) return [];
  const stale = match.launch_pairing !== `${match.team1_id}:${match.team2_id}`;
  const candidate =
    match.status === "READY" &&
    (match.launched_at === null || stale) &&
    match.team1_id &&
    match.team2_id;
  return candidate ? [{ ...match }] : [];
}

/**
 * Écritures sur les casters et les streams du match (`bg_match_casters`,
 * `bg_match_streams`), rejouées sur l'état ; `null` : pas l'une d'elles.
 */
function applyCastWrite(state: World, sql: string, params: unknown[]): unknown[] | null {
  const match = state.match;
  if (!/^(UPDATE|DELETE FROM|INSERT INTO) bg_match_(casters|streams)/.test(sql)) return null;
  state.writes.push(sql);
  if (sql.startsWith("UPDATE bg_match_casters SET cast_battletag = ?")) state.castBattletagWrites?.push(params);
  if (!match) return [{ affectedRows: 0 }, []];
  if (sql.includes("bg_match_streams")) return applyStreamWrite(match, sql, params);
  return [{ affectedRows: applyCasterWrite(match, sql, params) }, []];
}

/** `bg_match_casters` : « Prêt », retrait (`AND planned = 1` : seule l'inscription du planning), inscription. Rend les lignes touchées. */
function applyCasterWrite(match: MatchState, sql: string, params: unknown[]): number {
  if (sql.startsWith("UPDATE bg_match_casters SET ready_at")) {
    const value = sql.includes("ready_at = NOW()") ? STAMP : null;
    const userId = sql.includes("AND user_id = ?") ? Number(params[1]) : null;
    for (const caster of match.casters) if (userId === null || caster.user_id === userId) caster.ready_at = value;
  } else if (sql.startsWith("DELETE FROM bg_match_casters")) {
    const ids = params.slice(1).map(Number);
    const plannedOnly = sql.includes("AND planned = 1");
    const before = match.casters.length;
    match.casters = match.casters.filter((caster) => !ids.includes(caster.user_id) || (plannedOnly && caster.planned !== 1));
    return before - match.casters.length;
  } else if (sql.startsWith("INSERT INTO bg_match_casters")) {
    match.casters.push({ user_id: Number(params[1]), stream_id: Number(params[2]), ready_at: null });
  }
  return 1;
}

/** `bg_match_streams` : ménage et stream neuf (qui rend son `insertId`). */
function applyStreamWrite(match: MatchState, sql: string, params: unknown[]): unknown[] {
  if (sql.startsWith("DELETE FROM bg_match_streams")) {
    const ids = params.slice(1).map(Number);
    match.streams = match.streams.filter((stream) => !ids.includes(stream.id));
  } else if (sql.startsWith("INSERT INTO bg_match_streams")) {
    const id = Math.max(0, ...match.streams.map((stream) => stream.id)) + 1;
    const linkUserId = params[2] == null ? {} : { link_user_id: Number(params[2]) };
    match.streams.push({ id, live_url: (params[1] as string | null) ?? null, ...linkUserId });
    return [{ affectedRows: 1, insertId: id }, []];
  }
  return [{ affectedRows: 1 }, []];
}

/** Lectures des casters et des streams d'un match. */
function readCastRows(state: World, sql: string, params: unknown[]): unknown[] | null {
  const match = state.match;
  if (sql.includes("FROM bg_match_casters WHERE match_id = ?")) {
    return [(match?.casters ?? []).map((caster) => ({ match_id: match?.id, ...caster })), []];
  }
  if (sql.includes("staff_owned = 1 AND live_url IS NOT NULL AND link_user_id IS NULL")) {
    const linked = (match?.streams ?? []).filter(
      (stream) => stream.live_url !== null && stream.staff_owned === 1 && stream.link_user_id === undefined,
    );
    return [linked.map(() => ({ 1: 1 })), []];
  }
  if (sql.includes("AS holder_casts")) {
    const stream = (match?.streams ?? []).find((candidate) => candidate.id === Number(params[1]));
    if (!stream) return [[], []];
    const holderId = stream.link_user_id ?? null;
    const casts = (match?.casters ?? []).some((caster) => caster.stream_id === stream.id && caster.user_id === holderId);
    return [[{ link_user_id: holderId, holder_casts: casts ? 1 : 0 }], []];
  }
  if (sql.startsWith("SELECT link_user_id FROM bg_match_streams WHERE id = ?")) {
    return [(match?.streams ?? []).filter((stream) => stream.id === Number(params[0])).map((stream) => ({ link_user_id: stream.link_user_id ?? null })), []];
  }
  if (sql.includes("FROM bg_match_streams WHERE match_id = ?")) {
    return [(match?.streams ?? []).map((stream) => ({ match_id: match?.id, ...stream })), []];
  }
  return null;
}

/** Lectures de la première carte et des cartes de la manche (`ROUND_MAPS.md`), `null` pour les autres requêtes. */
function readFirstMapRows(state: World, sql: string): [unknown, unknown[]] | null {
  if (sql.startsWith("SELECT tournament_id, status, is_bye, first_map, phase_id, bracket, round_number FROM bg_matches")) {
    return [state.match ? [{ ...state.match }] : [], []];
  }
  if (sql.startsWith("SELECT slots_json FROM bg_tournament_round_maps")) {
    return [state.roundSlots ? [{ slots_json: state.roundSlots }] : [], []];
  }
  return null;
}

/** Lectures et réservations du bloc « arbitre désigné », `null` pour les autres requêtes. */
function readRefereeRows(state: World, sql: string, params: unknown[]): [unknown, unknown[]] | null {
  return readAlertRows(state, sql, params) ?? readFirstMapRows(state, sql) ?? readRoundRows(state, sql);
}

/** Réservations d'alerte d'arbitrage (`bg_referee_alerts`), `null` pour les autres requêtes. */
function readAlertRows(state: World, sql: string, params: unknown[]): [unknown, unknown[]] | null {
  if (sql.startsWith("SELECT 1 FROM bg_referee_alerts")) {
    return [(state.alerts ?? []).includes(`${params[0]}:${params[1]}`) ? [{ 1: 1 }] : [], []];
  }
  if (sql.startsWith("INSERT IGNORE INTO bg_referee_alerts")) {
    state.alerts = [...(state.alerts ?? []), `${params[0]}:${params[1]}`];
    return [{ affectedRows: 1, insertId: state.alerts.length }, []];
  }
  if (sql.startsWith("SELECT match_id, alert_key FROM bg_referee_alerts WHERE match_id IN (")) {
    const ids = new Set(params.map(String));
    const rows = (state.alerts ?? []).flatMap((entry) => {
      const [matchId, ...key] = entry.split(":");
      return ids.has(matchId) ? [{ match_id: Number(matchId), alert_key: key.join(":") }] : [];
    });
    return [rows, []];
  }
  return null;
}

/** Tournoi et matchs d'une manche, verrouillés par les gestes du staff ; `null` pour les autres requêtes. */
function readRoundRows(state: World, sql: string): [unknown, unknown[]] | null {
  if (sql.startsWith("SELECT state FROM bg_tournaments")) {
    return [state.match ? [{ state: state.match.tournament_state }] : [], []];
  }
  if (sql.startsWith("SELECT id, bracket, self_managed, referee_user_id, status, is_bye FROM bg_matches WHERE id IN")) {
    const match = state.match;
    const row = match && {
      id: match.id,
      bracket: "UPPER",
      self_managed: match.self_managed,
      referee_user_id: match.referee_user_id,
      status: match.status,
      is_bye: match.is_bye,
    };
    return [row ? [row] : [], []];
  }
  if (sql.startsWith("SELECT id FROM bg_tournaments")) {
    return [state.match ? [{ id: state.match.tournament_id }] : [], []];
  }
  if (sql.startsWith("SELECT id FROM bg_matches WHERE tournament_id = ?")) {
    const match = state.match;
    return [match && match.status !== "COMPLETED" && match.is_bye === 0 ? [{ id: match.id }] : [], []];
  }
  return null;
}

/** Lectures de `bg_users` : un compte, ou un lot (éligibilité des casters), `null` pour les autres requêtes. */
function readUserRows(state: World, sql: string, params: unknown[]): unknown[] | null {
  if (sql.startsWith("SELECT mc.user_id,")) {
    // Casters montrés (`loadShownCasterIds`) : ceux du match, avec leur compte.
    const ids = params.slice(1).map(Number);
    const rows = (state.match?.casters ?? [])
      .filter((caster) => ids.includes(caster.user_id))
      .map((caster) => ({ user_id: caster.user_id, ...state.users[caster.user_id] }));
    return [rows, []];
  }
  if (sql.includes("FROM bg_users WHERE id IN (")) {
    const rows = params.map(Number).flatMap((id) => (state.users[id] ? [{ id, ...state.users[id] }] : []));
    return [rows, []];
  }
  if (sql.includes("FROM bg_users WHERE id = ?")) {
    const user = state.users[Number(params[0])];
    return [user ? [user] : [], []];
  }
  return null;
}

/** Lectures de `bg_matches` : candidats, ligne verrouillée (sans le jeu), relecture simple. */
function readMatchRows(state: World, sql: string) {
  if (!sql.includes("FROM bg_matches m")) return null;
  if (sql.includes("WHERE m.tournament_id = ?")) return [launchCandidateRows(state), []];
  if (sql.includes("FOR UPDATE")) {
    // La ligne verrouillée ne porte que les colonnes du match : le jeu vient
    // du tournoi, par la lecture du contexte (`matchContextRows`).
    if (!state.match) return [[], []];
    const { tournament_game: _game, game: _ownGame, ...own } = state.match;
    return [[own], []];
  }
  return [state.match ? [{ ...state.match }] : [], []];
}

/**
 * Les deux lectures groupées de `playingUserIds` (casters devenus joueurs de
 * l'appariement qui arrive) : `[...comptes, ...équipes]`.
 */
function readBatchedParty(state: World, sql: string, params: unknown[]): unknown[] | null {
  const solo = /^SELECT solo_user_id AS user_id(?:, id AS team_id)? FROM bg_teams WHERE solo_user_id IN \(([?, ]+)\)/.exec(sql);
  const members = /^SELECT DISTINCT tm\.user_id(?:, tm\.team_id)? FROM bg_team_members tm WHERE tm\.user_id IN \(([?, ]+)\)/.exec(sql);
  const match = solo ?? members;
  if (!match) return null;
  const count = match[1].split("?").length - 1;
  const users = params.slice(0, count).map(Number);
  const teams = params.slice(count).map(Number);
  const entries = solo ? state.soloEntries : state.memberships;
  const rows = entries.filter((e) => users.includes(e.userId) && teams.includes(e.teamId)).map((e) => ({ user_id: e.userId, team_id: e.teamId }));
  return [rows, []];
}

/** Le compte de la prod relu avant un lancement (`prodUnfitness`) ; `null` pour les autres requêtes. */
function readProdAccount(state: World, sql: string, params: unknown[]): unknown[] | null {
  if (!sql.includes("AS holds_prod") || !sql.includes("FROM bg_users u WHERE u.id IN (")) return null;
  const rows = params.map((param) => ({
    id: Number(param),
    ...(state.prodAccounts?.[Number(param)] ?? { is_deleted: 0, holds_prod: 1, suspended: 0 }),
  }));
  return [rows, []];
}

/** Suspensions relues : `suspendedUsers`, plus les prods dont le compte dit `suspended: 1`. */
function suspendedAmong(state: World, params: unknown[]): { user_id: number }[] {
  return params
    .map(Number)
    .filter((id) => (state.suspendedUsers ?? []).includes(id) || state.prodAccounts?.[id]?.suspended === 1)
    .map((id) => ({ user_id: id }));
}

/** Date de publication du tournoi du monde : passée par défaut, à venir s'il n'est pas publié. */
function visibleAt(state: World): string {
  return state.unpublishedTournament ? "2999-01-01T00:00:00.000Z" : "2026-01-01T00:00:00.000Z";
}

/** Publication du tournoi et ligne PROD tenue au planning (`assertMatchTournamentOpen`, `claimMatchCast`) ; `null` pour le reste. */
function readTournamentOpenRows(state: World, sql: string, params: unknown[]): [unknown, unknown[]] | null {
  if (sql.startsWith("SELECT state, start_visibility_at FROM bg_tournaments")) {
    const match = state.match;
    return [match ? [{ state: match.tournament_state, start_visibility_at: visibleAt(state) }] : [], []];
  }
  if (sql.includes("FROM bg_planning_assignments") && sql.includes("role = 'PROD'")) {
    return [(state.plannedProdUserIds ?? []).includes(Number(params[1])) ? [{ 1: 1 }] : [], []];
  }
  return null;
}

/** Le double de `execute`, non typé en `PoolConnection` : les tests le composent. */
function executeFor(state: World) {
  return async (rawSql: string, params: unknown[] = []) => {
    const sql = rawSql.replace(/\s+/g, " ").trim();
    state.issued?.push(sql);
    const castResult = applyCastWrite(state, sql, params) ?? readCastRows(state, sql, params) ?? readProdAccount(state, sql, params);
    if (castResult) return castResult;
    if (sql.startsWith("UPDATE")) {
      state.writes.push(sql);
      applyUpdate(state, sql, params);
      return [{ affectedRows: 1 }, []];
    }
    if (sql.startsWith("DELETE FROM bg_match_start_notices")) {
      state.writes.push(`${sql} ${JSON.stringify(params)}`);
      return [{ affectedRows: 1 }, []];
    }
    if (sql.includes("FROM bg_account_suspensions")) {
      return [suspendedAmong(state, params), []];
    }
    const userResult = readUserRows(state, sql, params);
    if (userResult) return userResult;
    const batchedParty = readBatchedParty(state, sql, params);
    if (batchedParty) return batchedParty;
    if (sql.includes("solo_user_id = ?")) {
      const userId = Number(params[0]);
      const ids = params.slice(1).map(Number);
      const rows = state.soloEntries
        .filter((s) => s.userId === userId && ids.includes(s.teamId))
        .map((s) => ({ id: s.teamId }));
      return [rows, []];
    }
    if (sql.includes("FROM bg_team_members")) {
      const userId = Number(params[0]);
      const ids = params.slice(1).map(Number);
      const rows = state.memberships
        .filter((m) => m.userId === userId && ids.includes(m.teamId))
        .map((m) => ({ team_id: m.teamId, roles_json: JSON.stringify(m.roles) }));
      return [rows.slice(0, 1), []];
    }
    const refereeResult = readRefereeRows(state, sql, params);
    if (refereeResult) return refereeResult;
    const openResult = readTournamentOpenRows(state, sql, params);
    if (openResult) return openResult;
    if (sql.includes("AS tournament_state") && !sql.includes("FROM bg_matches")) {
      return [matchContextRows(state), []];
    }
    const matchResult = readMatchRows(state, sql);
    if (matchResult) return matchResult;
    throw new Error(`requête inattendue : ${sql}`);
  };
}

function connectionFor(state: World): PoolConnection {
  return fakeConnection({
    execute: executeFor(state),
    query: async () => [[], []],
    beginTransaction: async () => undefined,
    commit: async () => undefined,
    rollback: async () => undefined,
    release: () => undefined,
    destroy: () => undefined,
  });
}

/** Pool dont `getConnection` rend `connection` (gestes qui prennent leur connexion eux-mêmes). */
function poolGiving(connection: PoolConnection) {
  return fakePool({ getConnection: async () => connection });
}

let state: World;

beforeEach(() => {
  jest.clearAllMocks();
  invalidateCachedPrefix("referee-eligible:");
  state = world();
  jest
    .mocked(withConnection)
    .mockImplementation((run) => run(connectionFor(state)));
  jest.mocked(getDatabase).mockImplementation(async () => poolGiving(connectionFor(state)));
});

describe("setMatchReady", () => {
  it("pose le « Prêt » du capitaine et ouvre le délai de lancement", async () => {
    await expect(setMatchReady(42, 1, true, ACCOUNT_SESSION)).resolves.toEqual({ launched: false });
    expect(state.match?.team1_ready_at).toBe(STAMP);
    expect(state.match?.lobby_opened_at).toBe(STAMP);
    expect(state.match?.launched_at).toBeNull();
    expect(publishMatchUpdatedEvent).toHaveBeenCalledWith(7, { landingLive: true });
  });

  it("lance le match au dernier « Prêt » attendu", async () => {
    state.match = matchState({ team2_ready_at: STAMP });
    await expect(setMatchReady(42, 1, true, ACCOUNT_SESSION)).resolves.toEqual({ launched: true });
    expect(state.match?.launched_at).toBe(STAMP);
  });

  it("attend le caster inscrit avant de lancer", async () => {
    state.match = matchState({ team2_ready_at: STAMP, caster_user_id: CASTER });
    state.users[CASTER] = ELIGIBLE_CASTER;
    await expect(setMatchReady(42, 1, true, ACCOUNT_SESSION)).resolves.toEqual({ launched: false });
    await expect(setMatchReady(42, CASTER, true, ACCOUNT_SESSION)).resolves.toEqual({ launched: true });
    expect(casterReadyOf(state)).toBe(STAMP);
  });

  it("co-casters : chacun son « Prêt », le match part au dernier attendu", async () => {
    state.match = matchState({ team1_ready_at: STAMP, team2_ready_at: STAMP, caster_user_id: CASTER });
    state.match.casters.push({ user_id: 901, stream_id: 1, ready_at: null });
    state.users[CASTER] = ELIGIBLE_CASTER;
    state.users[901] = ELIGIBLE_CASTER;
    await expect(setMatchReady(42, CASTER, true, ACCOUNT_SESSION)).resolves.toEqual({ launched: false });
    expect(state.match?.casters.map((caster) => caster.ready_at)).toEqual([STAMP, null]);
    await expect(setMatchReady(42, 901, true, ACCOUNT_SESSION)).resolves.toEqual({ launched: true });
    expect(state.match?.casters.map((caster) => caster.ready_at)).toEqual([STAMP, STAMP]);
  });

  it("co-casters : retirer son « Prêt » ne touche pas celui de l'autre", async () => {
    state.match = matchState({ caster_user_id: CASTER, caster_ready_at: STAMP });
    state.match.casters.push({ user_id: 901, stream_id: 1, ready_at: STAMP });
    state.users[901] = ELIGIBLE_CASTER;
    await setMatchReady(42, 901, false, ACCOUNT_SESSION);
    expect(state.match?.casters.map((caster) => caster.ready_at)).toEqual([STAMP, null]);
  });

  it.each<[string, Partial<typeof ELIGIBLE_CASTER>, string]>([
    ["sans la permission `live`", { platform_roles_json: JSON.stringify(["RECRUTEUR"]) }, "NOT_CASTER"],
    ["au tag décertifié", { discord_verified_at: null }, "CASTER_IDENTITY_REQUIRED"],
    ["sans Battle.net", { blizzard_sub: null }, "CASTER_IDENTITY_REQUIRED"],
  ])("refuse le « Prêt » d'un caster inscrit %s, avec le motif du blocage", async (_label, overrides, code) => {
    state.match = matchState({ team2_ready_at: STAMP, caster_user_id: CASTER });
    state.users[CASTER] = { ...ELIGIBLE_CASTER, ...overrides };
    await expect(setMatchReady(42, CASTER, true, ACCOUNT_SESSION)).rejects.toThrow(code);
    expect(casterReadyOf(state)).toBeNull();
  });

  it("compte une fantôme prête d'office : l'équipe réelle suffit", async () => {
    state.match = matchState({ team2_is_ghost: 1 });
    await expect(setMatchReady(42, 1, true, ACCOUNT_SESSION)).resolves.toEqual({ launched: true });
  });

  it("retire un « Prêt » sans rien lancer", async () => {
    state.match = matchState({ team1_ready_at: STAMP });
    await expect(setMatchReady(42, 1, false, ACCOUNT_SESSION)).resolves.toEqual({ launched: false });
    expect(state.match?.team1_ready_at).toBeNull();
  });

  it("écrit dans la colonne de l'équipe 2 pour son propriétaire", async () => {
    await setMatchReady(42, 3, true, ACCOUNT_SESSION);
    expect(state.match?.team2_ready_at).toBe(STAMP);
    expect(state.match?.team1_ready_at).toBeNull();
  });

  it("accepte le joueur d'une entrée solo", async () => {
    state.soloEntries = [{ userId: 50, teamId: TEAM2 }];
    await setMatchReady(42, 50, true, ACCOUNT_SESSION);
    expect(state.match?.team2_ready_at).toBe(STAMP);
  });

  it("refuse un joueur du roster sans rôle d'engagement", async () => {
    await expect(setMatchReady(42, 2, true, ACCOUNT_SESSION)).rejects.toThrow("NOT_TEAM_READY_ROLE");
    expect(state.writes).toEqual([]);
  });

  it("refuse qui n'est ni joueur ni caster du match", async () => {
    await expect(setMatchReady(42, 777, true, ACCOUNT_SESSION)).rejects.toThrow("NOT_MATCH_PARTY");
    expect(publishMatchUpdatedEvent).not.toHaveBeenCalled();
  });

  it("refuse un match introuvable", async () => {
    state.match = null;
    await expect(setMatchReady(42, 1, true, ACCOUNT_SESSION)).rejects.toThrow("MATCH_NOT_FOUND");
  });

  it("tient pour introuvable un match dont le tournoi a disparu", async () => {
    // Même effet que l'ancienne jointure interne : pas de ligne, donc pas un
    // « tournoi pas en cours » qui laisserait croire qu'il existe encore.
    const base = executeFor(state);
    jest.mocked(withConnection).mockImplementation((run) =>
      run(
        fakeConnection({
          execute: async (sql: string, params: unknown[] = []) =>
            /AS tournament_state/.test(sql) && !/FROM bg_matches/.test(sql)
              ? [[{ tournament_state: null, team1_is_ghost: null, team2_is_ghost: null }], []]
              : base(sql, params),
          beginTransaction: async () => undefined,
          commit: async () => undefined,
          rollback: async () => undefined,
        }),
      ),
    );
    await expect(setMatchReady(42, 1, true, ACCOUNT_SESSION)).rejects.toThrow("MATCH_NOT_FOUND");
  });

  it("refuse hors d'un tournoi en cours", async () => {
    state.match = matchState({ tournament_state: "FINISHED" });
    await expect(setMatchReady(42, 1, true, ACCOUNT_SESSION)).rejects.toThrow("TOURNAMENT_NOT_RUNNING");
  });

  it("refuse un « Prêt » arrivé après le forfait de lancement, par son propre code", async () => {
    state.match = matchState({ status: "COMPLETED", lobby_opened_at: STAMP, forfeit_team_id: TEAM1 });
    await expect(setMatchReady(42, 1, true, ACCOUNT_SESSION)).rejects.toThrow("MATCH_LAUNCH_FORFEITED");
    state.match = matchState({ status: "COMPLETED", lobby_opened_at: STAMP, double_forfeit: 1 });
    await expect(setMatchReady(42, 1, true, ACCOUNT_SESSION)).rejects.toThrow("MATCH_LAUNCH_FORFEITED");
  });

  it("un match terminé sur un score garde « pas en lancement »", async () => {
    state.match = matchState({ status: "COMPLETED", lobby_opened_at: STAMP, launched_at: STAMP });
    await expect(setMatchReady(42, 1, true, ACCOUNT_SESSION)).rejects.toThrow("MATCH_NOT_IN_LOBBY");
  });

  it("refuse avant l'heure de début", async () => {
    state.match = matchState({ start_at: new Date(Date.now() + 3_600_000).toISOString() });
    await expect(setMatchReady(42, 1, true, ACCOUNT_SESSION)).rejects.toThrow("MATCH_NOT_IN_LOBBY");
  });

  it("refuse de retirer un « Prêt » une fois le match lancé", async () => {
    state.match = matchState({ launched_at: STAMP, team1_ready_at: STAMP });
    await expect(setMatchReady(42, 1, false, ACCOUNT_SESSION)).rejects.toThrow("MATCH_ALREADY_LAUNCHED");
    expect(state.match?.team1_ready_at).toBe(STAMP);
  });
});

describe("setMatchReady — appariement réécrit sur place", () => {
  it("n'hérite pas du « Prêt » de l'équipe remplacée", async () => {
    // Le créneau 2 portait l'équipe 30, prête ; une correction y a mis l'équipe
    // 20. Son « Prêt » ne vaut rien pour la nouvelle.
    state.match = matchState({ launch_pairing: `${TEAM1}:30`, team2_ready_at: STAMP });
    await expect(setMatchReady(42, 1, true, ACCOUNT_SESSION)).resolves.toEqual({ launched: false });
    expect(state.match?.launch_pairing).toBe(`${TEAM1}:${TEAM2}`);
    expect(state.match?.team2_ready_at).toBeNull();
    expect(state.match?.team1_ready_at).toBe(STAMP);
  });

  it("ne tient pas pour lancé un match lancé sous un autre appariement", async () => {
    state.match = matchState({ launch_pairing: `${TEAM1}:30`, launched_at: STAMP });
    await expect(setMatchReady(42, 1, true, ACCOUNT_SESSION)).resolves.toEqual({ launched: false });
    expect(state.match?.launched_at).toBeNull();
  });

  it("adoptCurrentPairing_pairingChanged_deletesAllButCheckIns", async () => {
    // A:B → A:C → A:B : les réservations de l'appariement qui revient ne doivent
    // pas faire taire l'appel aux « Prêt » ; les check-in (par engagée) restent
    // réservés : un réappariement ne les renvoie pas.
    state.match = matchState({ launch_pairing: `${TEAM1}:30` });

    await setMatchReady(42, 1, true, ACCOUNT_SESSION);

    expect(state.writes).toContain(
      `DELETE FROM bg_match_start_notices WHERE match_id = ? AND phase NOT LIKE 'LOBBY\\_BRIEF%' [42]`,
    );
  });

  it("adoptCurrentPairing_firstAdoption_noStartNoticeDelete", async () => {
    // Empreinte vide : aucune réservation possible, pas de verrou d'intervalle inutile.
    state.match = matchState({ launch_pairing: null });

    await setMatchReady(42, 1, true, ACCOUNT_SESSION);

    expect(state.writes.some((write) => write.includes("SET launch_pairing = ?"))).toBe(true);
    expect(state.writes.some((write) => write.startsWith("DELETE FROM bg_match_start_notices"))).toBe(false);
  });

  it("adoptCurrentPairing_samePairing_startNoticeClaimsKept", async () => {
    state.match = matchState({ launch_pairing: `${TEAM1}:${TEAM2}` });

    await setMatchReady(42, 1, true, ACCOUNT_SESSION);

    expect(state.writes.some((write) => write.startsWith("DELETE FROM bg_match_start_notices"))).toBe(false);
  });
});

describe("caster inscrit avant que son équipe n'atteigne le match", () => {
  it("le désinscrit quand l'appariement qui arrive compte son équipe", async () => {
    // Inscrit sur un match aux créneaux vides, puis son équipe (TEAM1) l'atteint.
    state.memberships.push({ userId: CASTER, teamId: TEAM1, roles: ["DPS"] });
    state.match = matchState({ launch_pairing: null, caster_user_id: CASTER });
    const connection = connectionFor(state);
    await maintainMatchLaunches(connection, 7);
    expect(casterOf(state)).toBeNull();
    // Annoncé comme tout retrait d'office, après le commit de l'appelant.
    expect(queueCastChange).toHaveBeenCalledWith(connection, {
      kind: "AUTO_RELEASED",
      matchId: 42,
      casterId: CASTER,
      reason: "JOINED_TEAM",
      pairing: PAIRING,
    });
    expect(announceCastChange).not.toHaveBeenCalled();
  });

  it("maintainMatchLaunches_prodNowPlays_clearsProdAndQueuesJoinedTeam", async () => {
    // Prod placée sur un match aux créneaux vides, puis son équipe (TEAM1) l'atteint.
    state.memberships.push({ userId: 77, teamId: TEAM1, roles: ["DPS"] });
    state.match = matchState({ launch_pairing: null, prod_user_id: 77 });
    const connection = connectionFor(state);
    const report = { castCrewReleased: false };

    await maintainMatchLaunches(connection, 7, report);

    expect(state.writes).toContain("UPDATE bg_matches SET prod_user_id = NULL, prod_planned = 0 WHERE id = ? AND prod_user_id = ?");
    expect(queueProdChange).toHaveBeenCalledWith(connection, {
      matchId: 42,
      log: "JOINED_TEAM",
      notices: [{ userId: 77, kind: "JOINED_TEAM" }],
      pairing: PAIRING,
    });
    expect(report.castCrewReleased).toBe(true);
  });

  it("maintainMatchLaunches_prodDoesNotPlay_keepsProd", async () => {
    state.match = matchState({ launch_pairing: null, prod_user_id: 77 });

    await maintainMatchLaunches(connectionFor(state), 7);

    expect(state.writes.some((write) => write.includes("prod_user_id = NULL"))).toBe(false);
    expect(queueProdChange).not.toHaveBeenCalled();
  });

  it("maintainMatchLaunches_casterJoinedTeamOwnedTrigger_releasesOwnership", async () => {
    state.memberships.push({ userId: CASTER, teamId: TEAM1, roles: ["DPS"] });
    state.match = matchState({ launch_pairing: null, caster_user_id: CASTER, live_trigger: "AUTO", live_trigger_user_id: CASTER });

    await maintainMatchLaunches(connectionFor(state), 7);

    // Le mode reste au match, au staff : plus au nom d'un caster parti.
    expect(state.writes).toContain("UPDATE bg_matches SET live_trigger_user_id = NULL WHERE id = ?");
  });

  it("maintainMatchLaunches_casterJoinedTeam_reportsCastReleased", async () => {
    state.memberships.push({ userId: CASTER, teamId: TEAM1, roles: ["DPS"] });
    state.match = matchState({ launch_pairing: null, caster_user_id: CASTER });
    const report = { castCrewReleased: false };
    await maintainMatchLaunches(connectionFor(state), 7, report);
    expect(report.castCrewReleased).toBe(true);
  });

  it("maintainMatchLaunches_noCasterRemoved_reportStaysFalse", async () => {
    state.match = matchState({ launch_pairing: null, caster_user_id: CASTER });
    state.users[CASTER] = ELIGIBLE_CASTER;
    const report = { castCrewReleased: false };
    await maintainMatchLaunches(connectionFor(state), 7, report);
    expect(casterOf(state)).toBe(CASTER);
    expect(report.castCrewReleased).toBe(false);
  });

  it("adoptCurrentPairing_severalCasters_twoGroupedPartyReads", async () => {
    // Deux casters, dont un seul joue l'appariement qui arrive : deux lectures en tout.
    state.memberships.push({ userId: CASTER, teamId: TEAM1, roles: ["DPS"] });
    state.users[901] = ELIGIBLE_CASTER;
    state.users[CASTER] = ELIGIBLE_CASTER;
    state.match = matchState({ launch_pairing: null, caster_user_id: CASTER });
    state.match.casters.push({ user_id: 901, stream_id: 1, ready_at: null });
    state.issued = [];
    await maintainMatchLaunches(connectionFor(state), 7);
    const partyReads = state.issued.filter(
      (sql) => sql.startsWith("SELECT solo_user_id AS user_id") || sql.startsWith("SELECT DISTINCT tm.user_id"),
    );
    expect(partyReads).toHaveLength(2);
    expect(state.match?.casters.map((caster) => caster.user_id)).toEqual([901]);
  });

  it("maintainMatchLaunches_releasedCasterNotOwner_keepsOwner", async () => {
    state.memberships.push({ userId: CASTER, teamId: TEAM1, roles: ["DPS"] });
    state.match = matchState({ launch_pairing: null, caster_user_id: CASTER, live_trigger: "AUTO", live_trigger_user_id: 901 });

    await maintainMatchLaunches(connectionFor(state), 7);

    expect(state.writes).not.toContain("UPDATE bg_matches SET live_trigger_user_id = NULL WHERE id = ?");
  });

  it("garde un caster étranger aux deux équipes", async () => {
    state.users[CASTER] = ELIGIBLE_CASTER;
    state.match = matchState({ launch_pairing: null, caster_user_id: CASTER });
    await maintainMatchLaunches(connectionFor(state), 7);
    expect(casterOf(state)).toBe(CASTER);
    expect(queueCastChange).not.toHaveBeenCalled();
  });

  it("annonce après le commit le caster désinscrit par un « Prêt »", async () => {
    state.memberships.push({ userId: CASTER, teamId: TEAM1, roles: ["DPS"] });
    state.match = matchState({ launch_pairing: null, caster_user_id: CASTER });
    await setMatchReady(42, 1, true, ACCOUNT_SESSION);
    expect(casterOf(state)).toBeNull();
    expect(queueCastChange).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ reason: "JOINED_TEAM" }));
    expect(flushCastChanges).toHaveBeenCalledTimes(1);
    expect(discardCastChanges).not.toHaveBeenCalled();
  });

  it("n'annonce rien quand la transaction échoue", async () => {
    state.memberships.push({ userId: CASTER, teamId: TEAM1, roles: ["DPS"] });
    state.match = matchState({ launch_pairing: null, caster_user_id: CASTER });
    // Un lecteur étranger au match : refusé après la désinscription, tout est annulé.
    await expect(setMatchReady(42, 999, true, ACCOUNT_SESSION)).rejects.toThrow("NOT_MATCH_PARTY");
    expect(queueCastChange).toHaveBeenCalledTimes(1);
    expect(discardCastChanges).toHaveBeenCalledTimes(1);
    expect(flushCastChanges).not.toHaveBeenCalled();
  });

  it("fait agir en joueur celui qui est à la fois inscrit comme caster et joueur", async () => {
    state.match = matchState({ caster_user_id: 1 });
    await setMatchReady(42, 1, true, ACCOUNT_SESSION);
    expect(state.match?.team1_ready_at).toBe(STAMP);
    expect(casterReadyOf(state)).toBeNull();
  });
});

describe("forceLaunchMatch", () => {
  it("lance un match en lancement sans attendre", async () => {
    await forceLaunchMatch(42);
    expect(state.match?.launched_at).toBe(STAMP);
    expect(publishMatchUpdatedEvent).toHaveBeenCalledWith(7, { landingLive: true });
  });

  it("lance aussi avant l'heure de début", async () => {
    state.match = matchState({ start_at: new Date(Date.now() + 3_600_000).toISOString() });
    await forceLaunchMatch(42);
    expect(state.match?.launched_at).toBe(STAMP);
  });

  it("refuse un match déjà lancé, sans ses deux engagées, ou hors tournoi en cours", async () => {
    state.match = matchState({ launched_at: STAMP });
    await expect(forceLaunchMatch(42)).rejects.toThrow("MATCH_ALREADY_LAUNCHED");
    state.match = matchState({ team2_id: null });
    await expect(forceLaunchMatch(42)).rejects.toThrow("MATCH_NOT_LAUNCHABLE");
    state.match = matchState({ tournament_state: "UPCOMING" });
    await expect(forceLaunchMatch(42)).rejects.toThrow("TOURNAMENT_NOT_RUNNING");
    state.match = null;
    await expect(forceLaunchMatch(42)).rejects.toThrow("MATCH_NOT_FOUND");
  });
});

/** Un caster qui remplit toujours la condition : permission `live` et identité. */
const ELIGIBLE_CASTER = {
  discord_verified_at: STAMP as string | null,
  discord_pseudo: "caster" as string | null,
  blizzard_sub: "sub" as string | null,
  overwatch_battletag: "Caster#1" as string | null,
  is_deleted: 0,
  is_admin: 0,
  platform_roles_json: JSON.stringify(["CASTER"]) as string | null,
};

/**
 * Stream propre avec le lien de sa chaîne : depuis `CAST_SETTINGS.md`, le lien
 * est **obligatoire** pour ouvrir son propre stream (un stream sans lien
 * n'apparaissait sur aucune vue).
 */
const OWN_STREAM = { liveUrl: "https://twitch.tv/voix" } as const;

describe("claimMatchCast", () => {
  const verified = {
    discord_verified_at: STAMP,
    discord_pseudo: "caster",
    blizzard_sub: "sub",
    overwatch_battletag: "Caster#1",
    is_deleted: 0,
  };

  it("inscrit un caster à l'identité vérifiée", async () => {
    state.users[CASTER] = verified;
    await claimMatchCast(42, { id: CASTER, playerView: false }, true, OWN_STREAM);
    expect(casterOf(state)).toBe(CASTER);
    // Sans stream sur le match : le sien est ouvert avec le lien de sa chaîne,
    // rattaché à son compte (il part avec lui, `withdrawUserCasts`).
    expect(state.match?.streams).toEqual([{ id: 1, live_url: "https://twitch.tv/voix", link_user_id: CASTER }]);
    expect(state.match?.casters).toEqual([{ user_id: CASTER, stream_id: 1, ready_at: null }]);
    // Une inscription neuve : l'accueil relit (un co-caster éligible peut rendre un stream visible).
    expect(publishMatchUpdatedEvent).toHaveBeenCalledWith(7, { landingLive: true });
    expect(announceCastChange).toHaveBeenCalledWith({ kind: "CLAIMED", matchId: 42, casterId: CASTER, replacedCasterId: null, pairing: PAIRING });
  });

  it("claimMatchCast_ownUnfitProdPlace_releasesItAndRegistersCaster", async () => {
    state.users[CASTER] = verified;
    state.match = matchState({ prod_user_id: CASTER });
    state.prodAccounts = { [CASTER]: { is_deleted: 0, holds_prod: 0, suspended: 0 } };

    await claimMatchCast(42, { id: CASTER, playerView: false }, true, OWN_STREAM);

    expect(state.writes).toContain("UPDATE bg_matches SET prod_user_id = NULL, prod_planned = 0 WHERE id = ? AND prod_user_id = ?");
    expect(casterOf(state)).toBe(CASTER);
    expect(queueProdChange).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ matchId: 42, log: "INELIGIBLE" }));
  });

  it("claimMatchCast_ownFitProdPlace_throwsCasterIsProd", async () => {
    state.users[CASTER] = verified;
    state.match = matchState({ prod_user_id: CASTER });
    state.prodAccounts = { [CASTER]: { is_deleted: 0, holds_prod: 1, suspended: 0 } };

    await expect(claimMatchCast(42, { id: CASTER, playerView: false }, true, OWN_STREAM)).rejects.toThrow("CASTER_IS_PROD");
    expect(state.match?.casters).toEqual([]);
  });

  it("claimMatchCast_anyClaim_locksTheAccountRowFirst", async () => {
    // Même ordre que la suppression du compte (compte, puis ses matchs) : une
    // inscription ne peut pas se glisser derrière un retrait déjà parti.
    state.users[CASTER] = verified;
    state.issued = [];
    await claimMatchCast(42, { id: CASTER, playerView: false }, true, OWN_STREAM);
    expect(state.issued[0]).toMatch(/FROM bg_users WHERE id = \? LIMIT 1 LOCK IN SHARE MODE$/);
  });

  it("claimMatchCast_awaitingConfirmationWithTrigger_registersWithoutWritingTrigger", async () => {
    state.users[CASTER] = verified;
    state.match = matchState({ status: "AWAITING_CONFIRMATION" });
    state.issued = [];
    await claimMatchCast(42, { id: CASTER, playerView: false }, true, OWN_STREAM, { trigger: "AUTO" });
    expect(casterOf(state)).toBe(CASTER);
    expect(state.issued.some((sql) => sql.includes("SET live_trigger"))).toBe(false);
  });

  it("claimMatchCast_sameTriggerAsMatch_doesNotRewriteIt", async () => {
    state.users[CASTER] = verified;
    state.match = matchState({ live_trigger: "MANUAL" });
    state.issued = [];
    await claimMatchCast(42, { id: CASTER, playerView: false }, true, OWN_STREAM, { trigger: "MANUAL" });
    expect(state.issued.some((sql) => sql.includes("SET live_trigger"))).toBe(false);
  });

  it("claimMatchCast_mutedClaimerNewTrigger_leavesTrigger", async () => {
    // Sans la permission `live` relue, le caster est tu : il ne décide pas du mode (`loadShownCasterIds`).
    state.users[CASTER] = verified;
    state.issued = [];
    await claimMatchCast(42, { id: CASTER, playerView: false }, true, OWN_STREAM, { trigger: "AUTO" });
    expect(state.issued.some((sql) => sql.includes("SET live_trigger"))).toBe(false);
  });

  it("claimMatchCast_castableNewTrigger_writesTrigger", async () => {
    state.users[CASTER] = { ...verified, platform_roles_json: JSON.stringify(["CASTER"]) };
    state.issued = [];
    await claimMatchCast(42, { id: CASTER, playerView: false }, true, OWN_STREAM, { trigger: "AUTO" });
    expect(state.issued).toContain("UPDATE bg_matches SET live_trigger = ?, live_trigger_user_id = ?, live_started_at = NULL WHERE id = ?");
  });

  it("claimMatchCast_castableNewTrigger_journalsLiveConfiguredAsCaster", async () => {
    // Même ligne au journal du staff qu'un mode posé par la route du staff ; l'auteur n'est qu'un rôle.
    state.users[CASTER] = { ...verified, platform_roles_json: JSON.stringify(["CASTER"]) };

    await claimMatchCast(42, { id: CASTER, playerView: false }, true, OWN_STREAM, { trigger: "AUTO" });

    expect(announceStaffMatchAction).toHaveBeenCalledWith(42, "LIVE_CONFIGURED", "CASTER");
  });

  it("claimMatchCast_expectedTriggerStale_registersWithoutWritingTrigger", async () => {
    // La fenêtre montrait un match sans mode ; le staff l'a passé en manuel entre-temps.
    state.users[CASTER] = { ...verified, platform_roles_json: JSON.stringify(["CASTER"]) };
    state.match = matchState({ live_trigger: "MANUAL" });
    state.issued = [];

    const outcome = await claimMatchCast(42, { id: CASTER, playerView: false }, true, OWN_STREAM, { trigger: "AUTO", expectedTrigger: null });

    expect(outcome).toEqual({ triggerSkipped: true });
    expect(casterOf(state)).toBe(CASTER);
    expect(state.issued.some((sql) => sql.includes("SET live_trigger"))).toBe(false);
    expect(announceStaffMatchAction).not.toHaveBeenCalled();
  });

  it("claimMatchCast_expectedTriggerMatches_writesTrigger", async () => {
    state.users[CASTER] = { ...verified, platform_roles_json: JSON.stringify(["CASTER"]) };
    state.issued = [];

    const outcome = await claimMatchCast(42, { id: CASTER, playerView: false }, true, OWN_STREAM, { trigger: "AUTO", expectedTrigger: null });

    expect(outcome).toEqual({ triggerSkipped: false });
    expect(state.issued).toContain("UPDATE bg_matches SET live_trigger = ?, live_trigger_user_id = ?, live_started_at = NULL WHERE id = ?");
  });

  it("claimMatchCast_expectedTriggerStaleButSameTriggerAsRow_reportsNoSkip", async () => {
    // Le mode demandé est déjà celui du match : rien à écrire, rien de « laissé ».
    state.users[CASTER] = { ...verified, platform_roles_json: JSON.stringify(["CASTER"]) };
    state.match = matchState({ live_trigger: "MANUAL" });
    state.issued = [];

    const outcome = await claimMatchCast(42, { id: CASTER, playerView: false }, true, OWN_STREAM, { trigger: "MANUAL", expectedTrigger: null });

    expect(outcome).toEqual({ triggerSkipped: false });
    expect(state.issued.some((sql) => sql.includes("SET live_trigger"))).toBe(false);
  });

  it("claimMatchCast_sameTriggerAsMatch_journalsNothing", async () => {
    state.users[CASTER] = { ...verified, platform_roles_json: JSON.stringify(["CASTER"]) };
    state.match = matchState({ live_trigger: "MANUAL" });

    await claimMatchCast(42, { id: CASTER, playerView: false }, true, OWN_STREAM, { trigger: "MANUAL" });

    expect(announceStaffMatchAction).not.toHaveBeenCalled();
  });

  it("ouvre un stream à part avec son lien, normalisé : l'accueil relit", async () => {
    state.users[CASTER] = verified;
    state.users[901] = ELIGIBLE_CASTER;
    state.match = matchState({ caster_user_id: 901 });
    await claimMatchCast(42, { id: CASTER, playerView: false }, true, { liveUrl: "  https://www.twitch.tv/Voix  " });
    expect(state.match?.streams).toEqual([
      { id: 1, live_url: null },
      // Le lien est rattaché à celui qui le fournit : son effacement le retire.
      { id: 2, live_url: "https://www.twitch.tv/Voix", link_user_id: CASTER },
    ]);
    expect(state.match?.casters.map((caster) => [caster.user_id, caster.stream_id])).toEqual([[901, 1], [CASTER, 2]]);
    expect(publishMatchUpdatedEvent).toHaveBeenCalledWith(7, { landingLive: true });
  });

  it("co-caste un stream du match : aucun stream de plus", async () => {
    state.users[CASTER] = verified;
    state.users[901] = ELIGIBLE_CASTER;
    state.match = matchState({ caster_user_id: 901 });
    await claimMatchCast(42, { id: CASTER, playerView: false }, true, { streamId: 1 });
    expect(state.match?.streams).toHaveLength(1);
    expect(state.match?.casters.map((caster) => [caster.user_id, caster.stream_id])).toEqual([[901, 1], [CASTER, 1]]);
  });

  it("refuse un stream qui n'est pas celui du match, sans rien écrire", async () => {
    state.users[CASTER] = verified;
    state.match = matchState({ caster_user_id: 901 });
    await expect(claimMatchCast(42, { id: CASTER, playerView: false }, true, { streamId: 99 })).rejects.toThrow("STREAM_NOT_FOUND");
    expect(state.writes).toEqual([]);
    expect(announceCastChange).not.toHaveBeenCalled();
  });

  it("refuse, avant le lancement, un stream que seul tient un caster tu : sa chaîne ne réapparaît pas", async () => {
    state.users[CASTER] = verified;
    // 901 a perdu la permission `live` : son stream (et son lien) est tu.
    state.users[901] = { ...ELIGIBLE_CASTER, platform_roles_json: null };
    state.match = matchState({ caster_user_id: 901, streams: [{ id: 1, live_url: "https://twitch.tv/a" }] });
    await expect(claimMatchCast(42, { id: CASTER, playerView: false }, true, { streamId: 1 })).rejects.toThrow("STREAM_NOT_FOUND");
    expect(state.writes).toEqual([]);
    expect(announceCastChange).not.toHaveBeenCalled();
    // Un caster encore éligible sur le même stream le rend montré, donc joignable.
    state.users[902] = ELIGIBLE_CASTER;
    state.match.casters.push({ user_id: 902, stream_id: 1, ready_at: null });
    await claimMatchCast(42, { id: CASTER, playerView: false }, true, { streamId: 1 });
    expect(state.match.casters.map((caster) => caster.user_id)).toEqual([901, 902, CASTER]);
  });

  it("claimMatchCast_hiddenCasterStreamLaunchedOnPreviousPairing_throwsStreamNotFound", async () => {
    state.users[CASTER] = verified;
    // Le lancement d'un appariement d'avant ne vaut pas pour celui-ci : le caster tu le reste.
    state.users[901] = { ...ELIGIBLE_CASTER, platform_roles_json: null };
    state.match = matchState({ caster_user_id: 901, launched_at: STAMP, launch_pairing: `${TEAM1}:999` });

    await expect(claimMatchCast(42, { id: CASTER, playerView: false }, true, { streamId: 1 })).rejects.toThrow("STREAM_NOT_FOUND");

    expect(state.writes).toEqual([]);
  });

  it("rejoint le stream du staff sans caster, et tout stream d'un match lancé", async () => {
    state.users[CASTER] = verified;
    state.match = matchState({ streams: [{ id: 1, live_url: "https://twitch.tv/officiel", staff_owned: 1 }] });
    await claimMatchCast(42, { id: CASTER, playerView: false }, true, { streamId: 1 });
    expect(state.match.casters).toEqual([{ user_id: CASTER, stream_id: 1, ready_at: null }]);
    // Lancé : la lecture ne tait plus aucun caster, son stream se rejoint.
    state.users[901] = { ...ELIGIBLE_CASTER, platform_roles_json: null };
    state.match = matchState({ caster_user_id: 901, launched_at: STAMP });
    await claimMatchCast(42, { id: CASTER, playerView: false }, true, { streamId: 1 });
    expect(state.match.casters.map((caster) => caster.user_id)).toEqual([901, CASTER]);
  });

  it("refuse un lien non reconnu avant toute lecture", async () => {
    state.users[CASTER] = verified;
    await expect(claimMatchCast(42, { id: CASTER, playerView: false }, true, { liveUrl: "https://exemple.invalid/live" })).rejects.toThrow("INVALID_STREAM_URL");
    expect(withConnection).not.toHaveBeenCalled();
  });

  it("refuse un stream propre sans lien : il n'apparaîtrait nulle part", async () => {
    state.users[CASTER] = verified;
    // Un lien vide ne vaut plus « sans lien » : il est exigé (`CAST_SETTINGS.md`).
    await expect(claimMatchCast(42, { id: CASTER, playerView: false }, true, { liveUrl: "   " })).rejects.toThrow("STREAM_URL_REQUIRED");
    expect(withConnection).not.toHaveBeenCalled();
    expect(casterOf(state)).toBeNull();
  });

  it("refuse sans la permission `live`", async () => {
    state.users[CASTER] = verified;
    await expect(claimMatchCast(42, { id: CASTER, playerView: false }, false, OWN_STREAM)).rejects.toThrow("NOT_CASTER");
    expect(casterOf(state)).toBeNull();
    expect(announceCastChange).not.toHaveBeenCalled();
  });

  it("refuse sans tag Discord certifié, ou sans compte Battle.net rattaché", async () => {
    state.users[CASTER] = { ...verified, discord_verified_at: null };
    await expect(claimMatchCast(42, { id: CASTER, playerView: false }, true, OWN_STREAM)).rejects.toThrow("CASTER_IDENTITY_REQUIRED");
    state.users[CASTER] = { ...verified, blizzard_sub: null };
    await expect(claimMatchCast(42, { id: CASTER, playerView: false }, true, OWN_STREAM)).rejects.toThrow("CASTER_IDENTITY_REQUIRED");
    state.users[CASTER] = { ...verified, overwatch_battletag: null };
    await expect(claimMatchCast(42, { id: CASTER, playerView: false }, true, OWN_STREAM)).rejects.toThrow("CASTER_IDENTITY_REQUIRED");
  });

  it("claimMatchCast_marvelRivalsWithoutBattlenet_isAccepted", async () => {
    state.match = { ...state.match!, tournament_game: "MR", game: "MR" };
    state.users[CASTER] = { ...verified, blizzard_sub: null, overwatch_battletag: null };
    await expect(claimMatchCast(42, { id: CASTER, playerView: false }, true, OWN_STREAM)).resolves.toEqual({ triggerSkipped: false });
  });

  it("claimMatchCast_marvelRivalsWithoutDiscord_stillRefused", async () => {
    state.match = { ...state.match!, tournament_game: "MR", game: "MR" };
    state.users[CASTER] = { ...verified, blizzard_sub: null, discord_verified_at: null };
    await expect(claimMatchCast(42, { id: CASTER, playerView: false }, true, OWN_STREAM)).rejects.toThrow("CASTER_DISCORD_REQUIRED");
  });

  it("refuse un compte supprimé ou introuvable", async () => {
    state.users[CASTER] = { ...verified, is_deleted: 1 };
    await expect(claimMatchCast(42, { id: CASTER, playerView: false }, true, OWN_STREAM)).rejects.toThrow("CASTER_IDENTITY_REQUIRED");
    await expect(claimMatchCast(42, { id: 12345, playerView: false }, true, OWN_STREAM)).rejects.toThrow("CASTER_IDENTITY_REQUIRED");
  });

  it("refuse un joueur du match", async () => {
    state.users[1] = verified;
    await expect(claimMatchCast(42, { id: 1, playerView: false }, true, OWN_STREAM)).rejects.toThrow("CASTER_IS_PLAYER");
  });

  it("claimMatchCast_heldPlanningProdRow_throwsCasterIsPlannedProd", async () => {
    state.users[CASTER] = verified;
    state.plannedProdUserIds = [CASTER];

    await expect(claimMatchCast(42, { id: CASTER, playerView: false }, true, OWN_STREAM)).rejects.toThrow("CASTER_IS_PLANNED_PROD");
    expect(state.match?.casters).toEqual([]);
  });

  it("claimMatchCast_unpublishedTournament_nonManager_throwsMatchNotFound", async () => {
    state.users[CASTER] = verified;
    state.unpublishedTournament = true;

    await expect(claimMatchCast(42, { id: CASTER, playerView: false }, true, OWN_STREAM)).rejects.toThrow("MATCH_NOT_FOUND");
    expect(state.match?.casters).toEqual([]);
  });

  it("claimMatchCast_unpublishedTournament_manager_registers", async () => {
    state.users[CASTER] = verified;
    state.unpublishedTournament = true;

    await claimMatchCast(42, { id: CASTER, playerView: false }, true, OWN_STREAM, {}, { oversees: false, manages: true });

    expect(casterOf(state)).toBe(CASTER);
  });

  it("assertMatchTournamentOpen_finishedTournamentRequireRunning_throwsNotLaunchable", async () => {
    state.match = matchState({ tournament_state: "FINISHED" });

    await expect(assertMatchTournamentOpen(connectionFor(state), 7, false, true)).rejects.toThrow("MATCH_NOT_LAUNCHABLE");
  });

  it("claimMatchCast_unpublishedTournament_readsVisibilityWithLaunchContext", async () => {
    state.users[CASTER] = verified;
    state.unpublishedTournament = true;
    const base = executeFor(state);
    const sqls: string[] = [];
    jest.mocked(withConnection).mockImplementation((run) =>
      run(
        fakeConnection({
          execute: async (sql: string, params: unknown[] = []) => {
            sqls.push(sql);
            return base(sql, params);
          },
          beginTransaction: async () => undefined,
          commit: async () => undefined,
          rollback: async () => undefined,
        }),
      ),
    );

    await expect(claimMatchCast(42, { id: CASTER, playerView: false }, true, OWN_STREAM)).rejects.toThrow("MATCH_NOT_FOUND");
    expect(sqls.some((sql) => sql.includes("AS tournament_visible_at"))).toBe(true);
    expect(sqls.some((sql) => sql.startsWith("SELECT state, start_visibility_at FROM bg_tournaments"))).toBe(false);
  });

  it("assertMatchTournamentOpen_unpublishedNonManager_throwsNotFound", async () => {
    state.unpublishedTournament = true;

    await expect(assertMatchTournamentOpen(connectionFor(state), 7, false)).rejects.toThrow("MATCH_NOT_FOUND");
  });

  it("assertMatchTournamentOpen_unpublishedRunningNonManager_hidesStateWithNotFound", async () => {
    state.unpublishedTournament = true;
    state.match = matchState({ tournament_state: "FINISHED" });

    await expect(assertMatchTournamentOpen(connectionFor(state), 7, false, true)).rejects.toThrow("MATCH_NOT_FOUND");
  });

  it("assertMatchTournamentOpen_unpublishedManager_passes", async () => {
    state.unpublishedTournament = true;

    await expect(assertMatchTournamentOpen(connectionFor(state), 7, true)).resolves.toBeUndefined();
  });

  it("assertMatchTournamentOpen_publishedNonManager_passes", async () => {
    await expect(assertMatchTournamentOpen(connectionFor(state), 7, false)).resolves.toBeUndefined();
  });

  it("assertMatchTournamentOpen_missingTournament_throwsNotFound", async () => {
    state.match = null;

    await expect(assertMatchTournamentOpen(connectionFor(state), 7, true)).rejects.toThrow("MATCH_NOT_FOUND");
  });

  it("sans plafond : un troisième caster s'ajoute ; rejouer sa propre inscription ne change rien", async () => {
    state.users[CASTER] = verified;
    state.users[901] = ELIGIBLE_CASTER;
    state.users[902] = ELIGIBLE_CASTER;
    state.match = matchState({ caster_user_id: 901 });
    state.match.casters.push({ user_id: 902, stream_id: 1, ready_at: null });
    await claimMatchCast(42, { id: CASTER, playerView: false }, true, { streamId: 1 });
    expect(state.match?.casters.map((caster) => caster.user_id)).toEqual([901, 902, CASTER]);
    jest.clearAllMocks();
    state.match = matchState({ caster_user_id: CASTER, caster_ready_at: STAMP });
    state.writes = [];
    await claimMatchCast(42, { id: CASTER, playerView: false }, true, { liveUrl: "https://twitch.tv/autre" });
    // Seule la marque « posé par le planning » tombe (aucune ligne ici) : l'inscription, elle, ne change pas.
    expect(state.writes).toEqual(["UPDATE bg_match_casters SET planned = 0 WHERE match_id = ? AND user_id = ? AND planned = 1"]);
    // Rejouée, l'inscription ne défait pas un « Prêt » déjà donné.
    expect(casterReadyOf(state)).toBe(STAMP);
    // Ni l'inscription refusée ni l'inscription rejouée ne s'annoncent.
    expect(announceCastChange).not.toHaveBeenCalled();
  });

  it("ne déplace personne : un caster inéligible garde sa place (`releaseIneligibleCast` la reprend), le nouveau s'ajoute", async () => {
    state.users[CASTER] = verified;
    state.users[901] = { ...ELIGIBLE_CASTER, platform_roles_json: null };
    state.match = matchState({ caster_user_id: 901, caster_ready_at: STAMP });
    await claimMatchCast(42, { id: CASTER, playerView: false }, true, OWN_STREAM);
    expect(state.match?.casters).toEqual([
      { user_id: 901, stream_id: 1, ready_at: STAMP },
      { user_id: CASTER, stream_id: 2, ready_at: null },
    ]);
    expect(announceCastChange).toHaveBeenCalledWith({ kind: "CLAIMED", matchId: 42, casterId: CASTER, replacedCasterId: null, pairing: PAIRING });
  });

  it("un match lancé accueille un co-caster sans toucher au caster en place", async () => {
    state.users[CASTER] = verified;
    state.match = matchState({ caster_user_id: 901, caster_ready_at: STAMP, launched_at: STAMP });
    await claimMatchCast(42, { id: CASTER, playerView: false }, true, { streamId: 1 });
    expect(state.match?.casters).toEqual([
      { user_id: 901, stream_id: 1, ready_at: STAMP },
      { user_id: CASTER, stream_id: 1, ready_at: null },
    ]);
  });

  it("refuse un match terminé ou une exemption", async () => {
    state.users[CASTER] = verified;
    state.match = matchState({ status: "COMPLETED" });
    await expect(claimMatchCast(42, { id: CASTER, playerView: false }, true, OWN_STREAM)).rejects.toThrow("MATCH_CAST_CLOSED");
    state.match = matchState({ is_bye: 1, team2_id: null });
    await expect(claimMatchCast(42, { id: CASTER, playerView: false }, true, OWN_STREAM)).rejects.toThrow("MATCH_NOT_LAUNCHABLE");
  });
});

describe("releaseMatchCast", () => {
  it("retire son inscription et le « Prêt » qui va avec", async () => {
    state.match = matchState({ caster_user_id: CASTER, caster_ready_at: STAMP });
    await releaseMatchCast(42, { id: CASTER, playerView: false }, false);
    expect(casterOf(state)).toBeNull();
    expect(casterReadyOf(state)).toBeNull();
    expect(announceCastChange).toHaveBeenCalledWith({ kind: "RELEASED", matchId: 42, casterId: CASTER, byStaff: false, pairing: PAIRING });
  });

  it("un arbitre qui retire sa propre inscription n'est pas « le staff »", async () => {
    state.match = matchState({ caster_user_id: CASTER });
    await releaseMatchCast(42, { id: CASTER, playerView: false }, true);
    expect(announceCastChange).toHaveBeenCalledWith({ kind: "RELEASED", matchId: 42, casterId: CASTER, byStaff: false, pairing: PAIRING });
  });

  it("lance le match quand les deux équipes n'attendaient plus que le caster", async () => {
    state.match = matchState({ caster_user_id: CASTER, team1_ready_at: STAMP, team2_ready_at: STAMP });
    await releaseMatchCast(42, { id: CASTER, playerView: false }, false);
    expect(state.match?.launched_at).toBe(STAMP);
  });

  it("refuse de retirer le caster d'un autre sans être arbitre", async () => {
    state.users[CASTER] = ELIGIBLE_CASTER;
    state.users[901] = ELIGIBLE_CASTER;
    state.match = matchState({ caster_user_id: CASTER });
    await expect(releaseMatchCast(42, { id: 1, playerView: false }, false, CASTER)).rejects.toThrow("NOT_MATCH_CASTER");
    expect(announceCastChange).not.toHaveBeenCalled();
    // Un co-caster non plus : chacun ne retire que lui-même.
    state.match.casters.push({ user_id: 901, stream_id: 1, ready_at: null });
    await expect(releaseMatchCast(42, { id: 901, playerView: false }, false, CASTER)).rejects.toThrow("NOT_MATCH_CASTER");
    await releaseMatchCast(42, { id: 1, playerView: false }, true, CASTER);
    expect(state.match?.casters.map((caster) => caster.user_id)).toEqual([901]);
    expect(announceCastChange).toHaveBeenCalledWith({ kind: "RELEASED", matchId: 42, casterId: CASTER, byStaff: true, pairing: PAIRING });
  });

  it("co-caster qui part : l'autre reste, avec son « Prêt », sur le stream qu'ils partageaient", async () => {
    state.users[CASTER] = ELIGIBLE_CASTER;
    state.users[901] = ELIGIBLE_CASTER;
    state.match = matchState({ caster_user_id: 901, caster_ready_at: STAMP });
    state.match.casters.push({ user_id: CASTER, stream_id: 1, ready_at: null });
    await releaseMatchCast(42, { id: CASTER, playerView: false }, false);
    expect(state.match?.casters).toEqual([{ user_id: 901, stream_id: 1, ready_at: STAMP }]);
    expect(state.match?.streams).toEqual([{ id: 1, live_url: null }]);
  });

  it("le stream à part d'un caster qui part disparaît ; celui du staff reste avec son lien", async () => {
    state.match = matchState({ caster_user_id: 901 });
    const staffStream = { id: 1, live_url: "https://twitch.tv/match", staff_owned: 1 };
    state.match.streams = [{ ...staffStream }, { id: 2, live_url: "https://twitch.tv/voix" }];
    state.match.casters.push({ user_id: CASTER, stream_id: 2, ready_at: null });
    await releaseMatchCast(42, { id: CASTER, playerView: false }, false);
    expect(state.match?.streams).toEqual([staffStream]);
    // Le dernier caster parti, le lien du staff demeure.
    await releaseMatchCast(42, { id: 901, playerView: false }, false);
    expect(state.match?.casters).toEqual([]);
    expect(state.match?.streams).toEqual([staffStream]);
  });

  it("le lien de la chaîne d'un caster part avec lui, même premier et seul lien du match", async () => {
    state.match = matchState({ caster_user_id: CASTER });
    state.match.streams = [{ id: 1, live_url: "https://twitch.tv/voix" }];
    await releaseMatchCast(42, { id: CASTER, playerView: false }, false);
    expect(state.match?.streams).toEqual([]);
  });

  it("lance le match quand toutes les parties n'attendaient plus que le caster qui part", async () => {
    state.match = matchState({ caster_user_id: 901, caster_ready_at: STAMP, team1_ready_at: STAMP, team2_ready_at: STAMP });
    state.match.casters.push({ user_id: CASTER, stream_id: 1, ready_at: null });
    await releaseMatchCast(42, { id: CASTER, playerView: false }, false);
    expect(state.match?.launched_at).toBe(STAMP);
  });

  it("releaseMatchCast_lastCasterNoStreamLeft_unmarksMatch", async () => {
    // Le stream à part du caster part avec lui : plus personne ne diffuse.
    state.match = matchState({ caster_user_id: CASTER, live_trigger: "AUTO", streams: [{ id: 1, live_url: "https://twitch.tv/voix" }] });
    state.issued = [];
    await releaseMatchCast(42, { id: CASTER, playerView: false }, false);
    expect(state.match?.streams).toEqual([]);
    expect(state.issued.some((sql) => sql.startsWith("UPDATE bg_matches m SET m.live_trigger = NULL"))).toBe(true);
  });

  it("releaseMatchCast_staffStreamWithLinkRemains_keepsTrigger", async () => {
    state.match = matchState({
      caster_user_id: CASTER,
      live_trigger: "AUTO",
      streams: [{ id: 1, live_url: "https://twitch.tv/bluegenji", staff_owned: 1 }],
    });
    state.issued = [];
    await releaseMatchCast(42, { id: CASTER, playerView: false }, false);
    expect(state.issued.some((sql) => sql.includes("SET live_trigger = NULL"))).toBe(false);
  });

  it("ne fait rien sur un match sans caster", async () => {
    await releaseMatchCast(42, { id: CASTER, playerView: false }, false);
    expect(state.writes).toEqual([]);
    expect(announceCastChange).not.toHaveBeenCalled();
  });
});

describe("releasePlannedMatchCast", () => {
  it("releasePlannedMatchCast_plannedSignup_removedAndAnnouncedUnplanned", async () => {
    state.match = matchState({ casters: [{ user_id: CASTER, stream_id: 1, ready_at: null, planned: 1 }], streams: [{ id: 1, live_url: null }] });

    const released = await releasePlannedMatchCast(42, CASTER, false);

    expect(released).toBe(true);
    expect(state.match?.casters).toEqual([]);
    expect(state.match?.streams).toEqual([]);
    expect(publishMatchUpdatedEvent).toHaveBeenCalledWith(7, { landingLive: true });
    expect(announceCastChange).toHaveBeenCalledWith({ kind: "UNPLANNED", matchId: 42, casterId: CASTER, byStaff: false, pairing: PAIRING });
  });

  it("releasePlannedMatchCast_plannedSignup_deletesWithPlannedFilterWithoutExtraRead", async () => {
    state.match = matchState({ casters: [{ user_id: CASTER, stream_id: 1, ready_at: null, planned: 1 }], streams: [{ id: 1, live_url: null }] });
    state.issued = [];

    await releasePlannedMatchCast(42, CASTER, false);

    expect(state.writes).toContain("DELETE FROM bg_match_casters WHERE match_id = ? AND user_id = ? AND planned = 1");
    expect(state.issued.some((sql) => sql.startsWith("SELECT") && sql.includes("planned = 1"))).toBe(false);
  });

  it("releasePlannedMatchCast_byStaff_announcedByStaff", async () => {
    state.match = matchState({ casters: [{ user_id: CASTER, stream_id: 1, ready_at: null, planned: 1 }], streams: [{ id: 1, live_url: null }] });

    await releasePlannedMatchCast(42, CASTER, true);

    expect(announceCastChange).toHaveBeenCalledWith(expect.objectContaining({ kind: "UNPLANNED", byStaff: true }));
  });

  it("releasePlannedMatchCast_selfSignup_kept", async () => {
    state.match = matchState({ caster_user_id: CASTER });

    const released = await releasePlannedMatchCast(42, CASTER, false);

    expect(released).toBe(false);
    expect(casterOf(state)).toBe(CASTER);
    expect(announceCastChange).not.toHaveBeenCalled();
    expect(publishMatchUpdatedEvent).not.toHaveBeenCalled();
  });

  it("releasePlannedMatchCast_matchCompleted_kept", async () => {
    state.match = matchState({ status: "COMPLETED", casters: [{ user_id: CASTER, stream_id: 1, ready_at: null, planned: 1 }], streams: [{ id: 1, live_url: null }] });

    const released = await releasePlannedMatchCast(42, CASTER, false);

    expect(released).toBe(false);
    expect(casterOf(state)).toBe(CASTER);
  });

  it("releasePlannedMatchCast_notACaster_false", async () => {
    state.match = matchState({ casters: [{ user_id: 901, stream_id: 1, ready_at: null, planned: 1 }], streams: [{ id: 1, live_url: null }] });

    const released = await releasePlannedMatchCast(42, CASTER, false);

    expect(released).toBe(false);
    expect(casterOf(state)).toBe(901);
    expect(publishMatchUpdatedEvent).not.toHaveBeenCalled();
  });

  it("releasePlannedMatchCast_coCasterStays_launchesWhenAllReady", async () => {
    state.users[901] = ELIGIBLE_CASTER;
    state.match = matchState({
      team1_ready_at: STAMP,
      team2_ready_at: STAMP,
      casters: [
        { user_id: 901, stream_id: 1, ready_at: STAMP },
        { user_id: CASTER, stream_id: 1, ready_at: null, planned: 1 },
      ],
      streams: [{ id: 1, live_url: null }],
    });

    await releasePlannedMatchCast(42, CASTER, false);

    expect(state.match?.casters.map((caster) => caster.user_id)).toEqual([901]);
    expect(state.match?.launched_at).toBe(STAMP);
  });
});

describe("setMatchHost", () => {
  it("désigne l'une des deux engagées, et rend le défaut sur `null`", async () => {
    await setMatchHost(42, TEAM2);
    expect(state.match?.host_team_id).toBe(TEAM2);
    await setMatchHost(42, null);
    expect(state.match?.host_team_id).toBeNull();
  });

  it("setMatchHost_sameHost_returnsFalse_otherHost_returnsTrue", async () => {
    await expect(setMatchHost(42, TEAM2)).resolves.toBe(true);
    await expect(setMatchHost(42, TEAM2)).resolves.toBe(false);
    await expect(setMatchHost(42, null)).resolves.toBe(true);
    await expect(setMatchHost(42, null)).resolves.toBe(false);
  });

  it("setMatchHost_sameHost_noWriteNoEvent", async () => {
    await setMatchHost(42, TEAM2);
    jest.mocked(publishMatchUpdatedEvent).mockClear();
    state.writes.length = 0;
    await setMatchHost(42, TEAM2);
    expect(state.writes).toEqual([]);
    expect(publishMatchUpdatedEvent).not.toHaveBeenCalled();
  });

  it("setMatchHost_otherHost_publishesOnce", async () => {
    await setMatchHost(42, TEAM2);
    expect(publishMatchUpdatedEvent).toHaveBeenCalledTimes(1);
  });

  it("refuse une équipe étrangère au match", async () => {
    await expect(setMatchHost(42, 999)).rejects.toThrow("INVALID_HOST_TEAM");
    expect(state.writes).toEqual([]);
  });

  it("refuse un match introuvable", async () => {
    state.match = null;
    await expect(setMatchHost(42, TEAM1)).rejects.toThrow("MATCH_NOT_FOUND");
  });
});

describe("maintainMatchLaunches", () => {
  const connection = () => connectionFor(state);

  it("ouvre le délai d'un match qui vient d'entrer en lancement", async () => {
    await expect(maintainMatchLaunches(connection(), 7)).resolves.toBe(1);
    expect(state.match?.lobby_opened_at).toBe(STAMP);
    expect(state.match?.launched_at).toBeNull();
  });

  it("ne réécrit rien sur un délai déjà ouvert et non échu", async () => {
    state.match = matchState({ lobby_opened_at: new Date().toISOString() });
    await expect(maintainMatchLaunches(connection(), 7)).resolves.toBe(0);
    expect(state.writes).toEqual([]);
  });

  it("à l'échéance, ne lance pas un match dont une engagée n'est pas prête (forfait prononcé à part)", async () => {
    state.match = matchState({
      lobby_opened_at: new Date(Date.now() - 16 * 60_000).toISOString(),
      team1_ready_at: STAMP,
    });
    await expect(maintainMatchLaunches(connection(), 7)).resolves.toBe(0);
    expect(state.match?.launched_at).toBeNull();
  });

  it("à l'échéance, ne lance pas un match dont aucune engagée n'est prête", async () => {
    state.match = matchState({ lobby_opened_at: new Date(Date.now() - 16 * 60_000).toISOString() });
    await maintainMatchLaunches(connection(), 7);
    expect(state.match?.launched_at).toBeNull();
  });

  it("à l'échéance, lance un match dont les deux engagées sont prêtes, caster pas prêt", async () => {
    state.match = matchState({
      lobby_opened_at: new Date(Date.now() - 16 * 60_000).toISOString(),
      team1_ready_at: STAMP,
      team2_ready_at: STAMP,
      caster_user_id: CASTER,
    });
    state.users[CASTER] = ELIGIBLE_CASTER;
    await maintainMatchLaunches(connection(), 7);
    expect(casterOf(state)).toBe(CASTER);
    expect(casterReadyOf(state)).toBeNull();
    expect(state.match?.launched_at).toBe(STAMP);
  });

  it("avant l'échéance, attend le caster même quand les deux engagées sont prêtes", async () => {
    state.match = matchState({
      lobby_opened_at: new Date(Date.now() - 5 * 60_000).toISOString(),
      team1_ready_at: STAMP,
      team2_ready_at: STAMP,
      caster_user_id: CASTER,
    });
    state.users[CASTER] = ELIGIBLE_CASTER;
    await maintainMatchLaunches(connection(), 7);
    expect(state.match?.launched_at).toBeNull();
  });

  it("à l'échéance, lance un match dont l'engagée absente est une fantôme", async () => {
    state.match = matchState({
      lobby_opened_at: new Date(Date.now() - 16 * 60_000).toISOString(),
      team1_ready_at: STAMP,
      team2_is_ghost: 1,
    });
    await maintainMatchLaunches(connection(), 7);
    expect(state.match?.launched_at).toBe(STAMP);
  });

  it("lance sur-le-champ un match entre deux fantômes", async () => {
    state.match = matchState({ team1_is_ghost: 1, team2_is_ghost: 1 });
    await maintainMatchLaunches(connection(), 7);
    expect(state.match?.launched_at).toBe(STAMP);
  });

  it("remet en lancement un match lancé sous un autre appariement", async () => {
    state.match = matchState({ launch_pairing: `30:${TEAM2}`, launched_at: STAMP, lobby_opened_at: STAMP });
    await expect(maintainMatchLaunches(connection(), 7)).resolves.toBe(1);
    expect(state.match?.launch_pairing).toBe(`${TEAM1}:${TEAM2}`);
    expect(state.match?.launched_at).toBeNull();
    // Le délai repart de l'observation du nouvel appariement.
    expect(state.match?.lobby_opened_at).toBe(STAMP);
  });

  it("relit chaque candidat sous verrou : un « Prêt » validé entre-temps n'est pas effacé", async () => {
    // La lecture ordinaire voit l'empreinte vide ; le temps que l'entretien
    // écrive, un capitaine a validé son « Prêt » (empreinte posée).
    state.match = matchState({ launch_pairing: null, lobby_opened_at: null });
    const base = executeFor(state);
    const connection = fakeConnection({
      execute: async (sql: string, params: unknown[] = []) => {
        if (sql.includes("FOR UPDATE") && state.match) {
          state.match = {
            ...state.match,
            launch_pairing: `${TEAM1}:${TEAM2}`,
            lobby_opened_at: STAMP,
            team1_ready_at: STAMP,
          };
        }
        return base(sql, params);
      },
    });
    await maintainMatchLaunches(connection, 7);
    expect(state.match?.team1_ready_at).toBe(STAMP);
    expect(state.writes.some((w) => w.includes("SET launch_pairing = ?"))).toBe(false);
  });

  it("verrouille la seule ligne du match, en SQL que MariaDB comprend", async () => {
    const queries: string[] = [];
    const base = executeFor(state);
    await maintainMatchLaunches(
      fakeConnection({
        execute: async (sql: string, params: unknown[] = []) => {
          queries.push(sql.replace(/\s+/g, " ").trim());
          return base(sql, params);
        },
      }),
      7,
    );
    const locks = queries.filter((q) => /FOR UPDATE/.test(q));
    expect(locks.length).toBeGreaterThan(0);
    for (const lock of locks) {
      // Pas de clause `OF` (erreur de syntaxe sous MariaDB, la production) ni
      // de jointure : un `FOR UPDATE` nu sur une jointure verrouillerait aussi
      // le tournoi et les équipes.
      expect(lock).not.toMatch(/FOR UPDATE OF/);
      expect(lock).not.toMatch(/JOIN/);
      // La ligne du match, puis ses casters : chaque table verrouillée seule.
      expect(lock).toMatch(/FROM bg_matches m WHERE m\.id = \?|FROM bg_match_casters WHERE match_id = \?/);
    }
  });

  it("maintainMatchLaunches_samePairingUnderLock_reusesCandidateContext", async () => {
    const queries: string[] = [];
    const base = executeFor(state);

    await maintainMatchLaunches(
      fakeConnection({
        execute: async (sql: string, params: unknown[] = []) => {
          queries.push(sql.replace(/\s+/g, " ").trim());
          return base(sql, params);
        },
      }),
      7,
    );

    expect(queries.some((q) => /FROM bg_matches m WHERE m\.id = \? LIMIT 1 FOR UPDATE/.test(q))).toBe(true);
    expect(queries.some((q) => q.includes("AS tournament_state") && !q.includes("FROM bg_matches"))).toBe(false);
  });

  it("maintainMatchLaunches_pairingChangedUnderLock_readsContextUnlocked", async () => {
    const queries: string[] = [];
    const base = executeFor(state);

    await maintainMatchLaunches(
      fakeConnection({
        execute: async (sql: string, params: unknown[] = []) => {
          queries.push(sql.replace(/\s+/g, " ").trim());
          if (sql.includes("FOR UPDATE") && state.match) state.match = { ...state.match, team2_id: 30 };
          return base(sql, params);
        },
      }),
      7,
    );

    const contexts = queries.filter((q) => q.includes("AS tournament_state") && !q.includes("FROM bg_matches"));
    expect(contexts).toHaveLength(1);
    expect(contexts[0]).not.toMatch(/FOR UPDATE|LOCK IN SHARE MODE/);
  });

  it("parcourt les candidats dans un ordre fixe, pour verrouiller sans interblocage", async () => {
    const queries: string[] = [];
    const base = executeFor(state);
    await maintainMatchLaunches(
      fakeConnection({
        execute: async (sql: string, params: unknown[] = []) => {
          queries.push(sql.replace(/\s+/g, " "));
          return base(sql, params);
        },
      }),
      7,
    );
    expect(queries.find((q) => q.includes("WHERE m.tournament_id = ?"))).toMatch(/ORDER BY m\.id/);
  });

  it("ne touche pas un match programmé plus tard", async () => {
    state.match = matchState({ start_at: new Date(Date.now() + 3_600_000).toISOString() });
    await expect(maintainMatchLaunches(connection(), 7)).resolves.toBe(0);
    expect(state.writes).toEqual([]);
  });
});

describe("loadViewerIdentityBlocks", () => {
  const IDENTIFIED = {
    discord_verified_at: STAMP,
    discord_pseudo: "caster",
    blizzard_sub: "sub",
    overwatch_battletag: "Caster#1",
    is_deleted: 0,
  };

  function countingConnection() {
    const reads: string[] = [];
    const base = executeFor(state);
    const connection = fakeConnection({
      execute: async (sql: string, params: unknown[] = []) => {
        reads.push(sql);
        return base(sql, params);
      },
    });
    return { connection, reads };
  }

  it("loadViewerIdentityBlocks_noPermission_refusesWithoutReadingIdentity", async () => {
    const { connection, reads } = countingConnection();

    const actual = await loadViewerIdentityBlocks(connection, CASTER, { hasLivePermission: false, hasTournamentsPermission: false }, "OW");

    expect(actual).toEqual({ castBlock: "NOT_CASTER", refereeEligible: false });
    expect(reads).toEqual([]);
  });

  it("loadViewerIdentityBlocks_livePermissionNoIdentity_returnsIdentityRequired", async () => {
    const { connection } = countingConnection();

    const actual = await loadViewerIdentityBlocks(connection, CASTER, { hasLivePermission: true, hasTournamentsPermission: false }, "OW");

    expect(actual).toEqual({ castBlock: "CASTER_IDENTITY_REQUIRED", refereeEligible: false });
  });

  it("loadViewerIdentityBlocks_bothPermissionsFullIdentity_readsIdentityOnceOnGivenConnection", async () => {
    state.users[CASTER] = IDENTIFIED;
    const { connection, reads } = countingConnection();

    const actual = await loadViewerIdentityBlocks(connection, CASTER, { hasLivePermission: true, hasTournamentsPermission: true }, "OW");

    expect(actual).toEqual({ castBlock: null, refereeEligible: true });
    expect(reads).toHaveLength(1);
    expect(withConnection).not.toHaveBeenCalled();
  });

  it("loadViewerIdentityBlocks_tournamentsPermissionOnly_eligibleRefereeButNotCaster", async () => {
    state.users[CASTER] = IDENTIFIED;
    const { connection } = countingConnection();

    const actual = await loadViewerIdentityBlocks(connection, CASTER, { hasLivePermission: false, hasTournamentsPermission: true }, "OW");

    expect(actual).toEqual({ castBlock: "NOT_CASTER", refereeEligible: true });
  });

  it("loadViewerIdentityBlocks_marvelRivalsWithoutCertifiedDiscord_notEligibleReferee", async () => {
    state.users[CASTER] = { ...IDENTIFIED, discord_verified_at: null };
    const { connection } = countingConnection();

    const actual = await loadViewerIdentityBlocks(connection, CASTER, { hasLivePermission: false, hasTournamentsPermission: true }, "MR");

    expect(actual.refereeEligible).toBe(false);
  });
});

describe("loadViewerRefereeEligible", () => {
  it("loadViewerRefereeEligible_noPermission_returnsFalseWithoutRead", async () => {
    await expect(loadViewerRefereeEligible(CASTER, false, "OW")).resolves.toBe(false);
    expect(withConnection).not.toHaveBeenCalled();
  });

  it("loadViewerRefereeEligible_permissionWithoutIdentity_returnsFalse", async () => {
    await expect(loadViewerRefereeEligible(CASTER, true, "OW")).resolves.toBe(false);
  });

  it("loadViewerRefereeEligible_permissionWithIdentity_returnsTrue", async () => {
    state.users[CASTER] = {
      discord_verified_at: STAMP,
      discord_pseudo: "caster",
      blizzard_sub: "sub",
      overwatch_battletag: "Caster#1",
      is_deleted: 0,
    };

    await expect(loadViewerRefereeEligible(CASTER, true, "OW")).resolves.toBe(true);
  });

  it("loadViewerRefereeEligible_repeatedCalls_readIdentityOnce", async () => {
    state.users[CASTER] = {
      discord_verified_at: STAMP,
      discord_pseudo: "caster",
      blizzard_sub: "sub",
      overwatch_battletag: "Caster#1",
      is_deleted: 0,
    };

    await loadViewerRefereeEligible(CASTER, true, "OW");
    await loadViewerRefereeEligible(CASTER, true, "OW");

    expect(withConnection).toHaveBeenCalledTimes(1);
  });
});

describe("releaseIneligibleCast", () => {
  const ineligible = { ...ELIGIBLE_CASTER, platform_roles_json: null };

  it("releaseIneligibleCast_deadlockThenCasterGone_announcesNothing", async () => {
    // Première tentative : retrait JOINED_TEAM, puis interblocage au commit. Le
    // double garde l'écriture : la seconde ne trouve plus le caster — rien de la
    // tentative défaite (match, motif, blocage) ne doit s'annoncer.
    state.users[CASTER] = ELIGIBLE_CASTER;
    state.memberships.push({ userId: CASTER, teamId: TEAM1, roles: ["DPS"] });
    state.match = matchState({ caster_user_id: CASTER });
    let commits = 0;
    jest.mocked(withConnection).mockImplementation((run) =>
      run(
        fakeConnection({
          execute: executeFor(state),
          beginTransaction: async () => undefined,
          commit: async () => {
            commits += 1;
            if (commits === 1) throw Object.assign(new Error("Deadlock found"), { code: "ER_LOCK_DEADLOCK" });
          },
          rollback: async () => undefined,
        }),
      ),
    );

    await expect(releaseIneligibleCast(42, CASTER)).resolves.toBe(false);

    expect(commits).toBe(2);
    expect(announceCastChange).not.toHaveBeenCalled();
  });

  it("retire un caster qui ne remplit plus la condition, et lance ce qui n'attendait que lui", async () => {
    state.users[CASTER] = ineligible;
    state.match = matchState({ caster_user_id: CASTER, team1_ready_at: STAMP, team2_ready_at: STAMP });
    await expect(releaseIneligibleCast(42, CASTER)).resolves.toBe(true);
    expect(casterOf(state)).toBeNull();
    expect(state.match?.launched_at).toBe(STAMP);
    expect(publishMatchUpdatedEvent).toHaveBeenCalledWith(7, { landingLive: true });
    expect(announceCastChange).toHaveBeenCalledWith({ kind: "AUTO_RELEASED", matchId: 42, casterId: CASTER, reason: "INELIGIBLE", block: "NOT_CASTER", pairing: PAIRING });
  });

  it.each<[string, MatchOverrides]>([
    ["un match lancé", { launched_at: STAMP }],
    ["un match joué entre-temps", { status: "COMPLETED" }],
    ["un match qu'il ne caste plus", { caster_user_id: 901 }],
  ])("ne touche pas à %s", async (_label, overrides) => {
    state.users[CASTER] = ineligible;
    state.match = matchState({ caster_user_id: CASTER, ...overrides });
    const before = casterOf(state);
    await expect(releaseIneligibleCast(42, CASTER)).resolves.toBe(false);
    expect(casterOf(state)).toBe(before);
    expect(publishMatchUpdatedEvent).not.toHaveBeenCalled();
    expect(announceCastChange).not.toHaveBeenCalled();
  });

  it("releaseIneligibleCast_ownerOfTrigger_releasesOwnership", async () => {
    state.users[CASTER] = ineligible;
    state.match = matchState({ caster_user_id: CASTER, live_trigger: "MANUAL", live_trigger_user_id: CASTER });

    await expect(releaseIneligibleCast(42, CASTER)).resolves.toBe(true);

    expect(state.writes).toContain("UPDATE bg_matches SET live_trigger_user_id = NULL WHERE id = ?");
  });

  it("releaseIneligibleCast_lastStreamGone_unmarksMatch", async () => {
    // Retrait d'office du seul caster : son stream part, le match n'est plus casté (#296).
    state.users[CASTER] = ineligible;
    state.match = matchState({ caster_user_id: CASTER, live_trigger: "AUTO", streams: [{ id: 1, live_url: "https://twitch.tv/voix" }] });
    state.issued = [];
    await expect(releaseIneligibleCast(42, CASTER)).resolves.toBe(true);
    expect(state.issued.some((sql) => sql.startsWith("UPDATE bg_matches m SET m.live_trigger = NULL"))).toBe(true);
  });

  it("releaseIneligibleCast_unmarkedMatch_noUnmarkQuery", async () => {
    state.users[CASTER] = ineligible;
    state.match = matchState({ caster_user_id: CASTER, live_trigger: null });
    state.issued = [];
    await expect(releaseIneligibleCast(42, CASTER)).resolves.toBe(true);
    expect(state.issued.some((sql) => sql.startsWith("UPDATE bg_matches m SET m.live_trigger = NULL"))).toBe(false);
  });

  it("garde un compte redevenu éligible", async () => {
    state.users[CASTER] = ELIGIBLE_CASTER;
    state.match = matchState({ caster_user_id: CASTER });
    await expect(releaseIneligibleCast(42, CASTER)).resolves.toBe(false);
    expect(casterOf(state)).toBe(CASTER);
    expect(announceCastChange).not.toHaveBeenCalled();
  });

  // Inscrit puis entré dans un roster du match : son « Prêt » de caster ne viendrait jamais.
  it("retire un caster éligible devenu joueur du match, et lance ce qui n'attendait que lui", async () => {
    state.users[CASTER] = ELIGIBLE_CASTER;
    state.memberships.push({ userId: CASTER, teamId: TEAM1, roles: ["DPS"] });
    state.match = matchState({ caster_user_id: CASTER, team1_ready_at: STAMP, team2_ready_at: STAMP });
    await expect(releaseIneligibleCast(42, CASTER)).resolves.toBe(true);
    expect(casterOf(state)).toBeNull();
    expect(state.match?.launched_at).toBe(STAMP);
    expect(announceCastChange).toHaveBeenCalledWith({ kind: "AUTO_RELEASED", matchId: 42, casterId: CASTER, reason: "JOINED_TEAM", block: null, pairing: PAIRING });
  });

  it("dit d'abord les conditions du cast quand le caster, inéligible, a aussi rejoint une équipe du match", async () => {
    state.users[CASTER] = ineligible;
    state.memberships.push({ userId: CASTER, teamId: TEAM1, roles: ["DPS"] });
    state.match = matchState({ caster_user_id: CASTER });
    await expect(releaseIneligibleCast(42, CASTER)).resolves.toBe(true);
    expect(announceCastChange).toHaveBeenCalledWith({ kind: "AUTO_RELEASED", matchId: 42, casterId: CASTER, reason: "INELIGIBLE", block: "NOT_CASTER", pairing: PAIRING });
  });
});

describe("phase de lancement éteinte (`match_launch_phase = 0`)", () => {
  const connection = () => connectionFor(state);

  it("lance aussitôt un match jouable, sans attendre aucun « Prêt »", async () => {
    state.match = matchState({ match_launch_phase: 0 });
    await expect(maintainMatchLaunches(connection(), 7)).resolves.toBe(1);
    expect(state.match?.launched_at).toBe(STAMP);
    expect(state.match?.lobby_opened_at).toBe(STAMP);
    expect(state.match?.team1_ready_at).toBeNull();
  });

  it("lance un match dont l'heure vient de passer", async () => {
    state.match = matchState({ match_launch_phase: 0, start_at: new Date(Date.now() - 60_000).toISOString() });
    await expect(maintainMatchLaunches(connection(), 7)).resolves.toBe(1);
    expect(state.match?.launched_at).toBe(STAMP);
  });

  it("ne touche pas un match programmé plus tard", async () => {
    state.match = matchState({ match_launch_phase: 0, start_at: new Date(Date.now() + 3_600_000).toISOString() });
    await expect(maintainMatchLaunches(connection(), 7)).resolves.toBe(0);
    expect(state.writes).toEqual([]);
  });

  it("refuse le « Prêt » : la règle tient déjà le match pour lancé", async () => {
    state.match = matchState({ match_launch_phase: 0 });
    await expect(setMatchReady(42, 1, true, ACCOUNT_SESSION)).rejects.toThrow("MATCH_ALREADY_LAUNCHED");
    expect(state.match?.team1_ready_at).toBeNull();
  });

  it("forcer un match à l'heure passée que l'entretien n'a pas encore écrit l'enregistre", async () => {
    state.match = matchState({ match_launch_phase: 0, start_at: new Date(Date.now() - 5_000).toISOString() });
    await forceLaunchMatch(42);
    expect(state.match?.launched_at).toBe(STAMP);
  });

  it("forcer un match dont le lancement est déjà écrit reste refusé", async () => {
    state.match = matchState({ match_launch_phase: 0, launched_at: STAMP });
    await expect(forceLaunchMatch(42)).rejects.toThrow("MATCH_ALREADY_LAUNCHED");
  });

  it("allumée, le même match entre en lancement sans partir", async () => {
    state.match = matchState({ match_launch_phase: 1 });
    await expect(maintainMatchLaunches(connection(), 7)).resolves.toBe(1);
    expect(state.match?.launched_at).toBeNull();
    expect(state.match?.lobby_opened_at).toBe(STAMP);
  });
});

describe("arbitre désigné (`docs/features/MATCH_REFEREE.md`)", () => {
  const REFEREE = 950;
  const OTHER_REFEREE = 951;
  const refereeUser = {
    discord_verified_at: STAMP,
    discord_pseudo: "arbitre",
    blizzard_sub: "sub",
    overwatch_battletag: "Arbitre#1",
    is_deleted: 0,
    is_admin: 0,
    platform_roles_json: JSON.stringify(["ARBITRE"]),
  };

  beforeEach(() => {
    state.users[REFEREE] = { ...refereeUser };
    state.users[OTHER_REFEREE] = { ...refereeUser };
  });

  it("« Je prends ce match » : arbitre posé, autogestion éteinte, annonce après le commit", async () => {
    state.match = matchState({ self_managed: 1 });
    await takeMatchReferee(42, { id: REFEREE, playerView: false });
    expect(state.match?.referee_user_id).toBe(REFEREE);
    expect(state.match?.self_managed).toBe(0);
    expect(queueRefereeChange).toHaveBeenCalledWith(expect.anything(), { kind: "TAKEN", matchId: 42 });
    expect(publishMatchUpdatedEvent).toHaveBeenCalledWith(7);
  });

  it("reprendre son propre match ne change rien ; un autre arbitre éligible en place refuse", async () => {
    state.match = matchState({ referee_user_id: REFEREE });
    await takeMatchReferee(42, { id: REFEREE, playerView: false });
    expect(queueRefereeChange).not.toHaveBeenCalled();
    await expect(takeMatchReferee(42, { id: OTHER_REFEREE, playerView: false })).rejects.toThrow("MATCH_ALREADY_REFEREED");
    expect(state.match?.referee_user_id).toBe(REFEREE);
  });

  it("reprend le match d'un arbitre devenu inéligible et le prévient", async () => {
    state.users[REFEREE] = { ...refereeUser, platform_roles_json: null };
    state.match = matchState({ referee_user_id: REFEREE });
    await takeMatchReferee(42, { id: OTHER_REFEREE, playerView: false });
    expect(state.match?.referee_user_id).toBe(OTHER_REFEREE);
    expect(queueRefereeChange).toHaveBeenCalledWith(expect.anything(), {
      kind: "AUTO_RELEASED",
      matchId: 42,
      refereeId: REFEREE,
      reason: "INELIGIBLE",
    });
    // La reprise suit le retrait dans la même catégorie de journal.
    expect(queueRefereeChange).toHaveBeenLastCalledWith(expect.anything(), {
      kind: "TAKEN",
      matchId: 42,
      afterRemoval: true,
    });
  });

  it("refuse sans la permission `tournaments`, sans identité certifiée, ou à un joueur du match", async () => {
    state.users[REFEREE] = { ...refereeUser, platform_roles_json: JSON.stringify(["CASTER"]) };
    await expect(takeMatchReferee(42, { id: REFEREE, playerView: false })).rejects.toThrow("NOT_REFEREE");
    state.users[REFEREE] = { ...refereeUser, blizzard_sub: null };
    await expect(takeMatchReferee(42, { id: REFEREE, playerView: false })).rejects.toThrow("REFEREE_IDENTITY_REQUIRED");
    state.users[1] = { ...refereeUser };
    await expect(takeMatchReferee(42, { id: 1, playerView: false })).rejects.toThrow("REFEREE_IS_PLAYER");
    expect(state.match?.referee_user_id).toBeNull();
  });

  it("takeMatchReferee_anyTake_readsEligibilityUnderShareLock", async () => {
    // Une suppression du compte en cours tient sa ligne en exclusif : la
    // désignation l'attend puis lit le compte supprimé.
    state.match = matchState();
    state.issued = [];
    await takeMatchReferee(42, { id: REFEREE, playerView: false });
    const lockedRead = state.issued.find(
      (sql) => sql.includes("FROM bg_users") && sql.endsWith("LOCK IN SHARE MODE"),
    );
    expect(lockedRead).toMatch(/referee_objection_at FROM bg_users WHERE id = \? LIMIT 1 LOCK IN SHARE MODE$/);
  });

  it("takeMatchReferee_anyTake_readsConditionAndObjectionInOneLockedRead", async () => {
    state.match = matchState();
    state.issued = [];
    await takeMatchReferee(42, { id: REFEREE, playerView: false });
    const lockedUserReads = state.issued.filter(
      (sql) => sql.includes("FROM bg_users") && sql.endsWith("LOCK IN SHARE MODE"),
    );
    expect(lockedUserReads).toHaveLength(1);
    expect(state.match?.referee_user_id).toBe(REFEREE);
  });

  it("takeMatchReferee_accountDeleted_refusesAndSetsNoReferee", async () => {
    state.users[REFEREE] = { ...refereeUser, is_deleted: 1 };
    state.match = matchState();
    await expect(takeMatchReferee(42, { id: REFEREE, playerView: false })).rejects.toThrow("REFEREE_IDENTITY_REQUIRED");
    expect(state.match?.referee_user_id).toBeNull();
  });

  it("assignMatchReferee_deletedAccount_refuses", async () => {
    state.users[REFEREE] = { ...refereeUser, is_deleted: 1 };
    state.match = matchState();
    await expect(assignMatchReferee(42, 1, REFEREE)).rejects.toThrow("REFEREE_IDENTITY_REQUIRED");
    expect(state.match?.referee_user_id).toBeNull();
  });

  it("assignMatchReferee_refuseSuspendedAndSuspended_refusesWithoutWrite", async () => {
    state.match = matchState();
    state.suspendedUsers = [REFEREE];

    await expect(assignMatchReferee(42, 1, REFEREE, undefined, { refuseSuspended: true })).rejects.toThrow("REFEREE_UNAVAILABLE");

    expect(state.match?.referee_user_id).toBeNull();
    expect(queueRefereeChange).not.toHaveBeenCalled();
  });

  it("assignMatchReferee_refuseSuspendedNotSuspended_designatesAfterLockedAccountRead", async () => {
    state.match = matchState();
    state.issued = [];

    await assignMatchReferee(42, 1, REFEREE, undefined, { refuseSuspended: true });

    expect(state.match?.referee_user_id).toBe(REFEREE);
    const suspensionRead = state.issued.findIndex((sql) => sql.includes("FROM bg_account_suspensions"));
    const accountRead = state.issued.findIndex((sql) => sql.includes("FROM bg_users") && sql.endsWith("LOCK IN SHARE MODE"));
    expect(state.issued[suspensionRead]).toMatch(/WHERE s\.user_id IN \(\?\) AND .* LOCK IN SHARE MODE$/);
    expect(accountRead).toBeLessThan(suspensionRead);
  });

  it("assignMatchReferee_withoutOption_suspensionNotRead", async () => {
    state.match = matchState();
    state.suspendedUsers = [REFEREE];
    state.issued = [];

    await assignMatchReferee(42, 1, REFEREE);

    expect(state.match?.referee_user_id).toBe(REFEREE);
    expect(state.issued.some((sql) => sql.includes("bg_account_suspensions"))).toBe(false);
  });

  it("refuse un match introuvable, joué, ou une exemption", async () => {
    state.match = null;
    await expect(takeMatchReferee(42, { id: REFEREE, playerView: false })).rejects.toThrow("MATCH_NOT_FOUND");
    state.match = matchState({ status: "COMPLETED" });
    await expect(takeMatchReferee(42, { id: REFEREE, playerView: false })).rejects.toThrow("MATCH_ALREADY_COMPLETED");
    state.match = matchState({ is_bye: 1, team2_id: null });
    await expect(assignMatchReferee(42, 1, REFEREE)).rejects.toThrow("MATCH_NOT_LAUNCHABLE");
  });

  it("l'arbitre est une 4e partie : le match attend son « Prêt », qui vaut aussi s'il caste", async () => {
    state.match = matchState({ referee_user_id: REFEREE, team1_ready_at: STAMP, team2_ready_at: STAMP });
    await setMatchReady(42, REFEREE, true, ACCOUNT_SESSION);
    expect(state.match?.referee_ready_at).toBe(STAMP);
    expect(state.match?.launched_at).toBe(STAMP);
    expect(publishMatchUpdatedEvent).toHaveBeenCalledWith(7, { landingLive: true });
  });

  it("setMatchReady_refereeReadyInOpenLobbyWithoutLaunch_publishesNothing", async () => {
    state.match = matchState({ referee_user_id: REFEREE, lobby_opened_at: STAMP, team1_ready_at: null });
    await setMatchReady(42, REFEREE, true, ACCOUNT_SESSION);
    expect(state.match?.referee_ready_at).toBe(STAMP);
    expect(publishMatchUpdatedEvent).not.toHaveBeenCalled();
  });

  it("setMatchReady_refereeReadyOpensLobby_publishes", async () => {
    state.match = matchState({ referee_user_id: REFEREE, lobby_opened_at: null, team1_ready_at: null });
    await setMatchReady(42, REFEREE, true, ACCOUNT_SESSION);
    expect(publishMatchUpdatedEvent).toHaveBeenCalledWith(7, { landingLive: true });
  });

  it("un caster déjà prêt qui devient arbitre n'a pas à se redéclarer : son « Prêt » vaut pour les deux", async () => {
    state.match = matchState({ caster_user_id: REFEREE, caster_ready_at: STAMP, team1_ready_at: STAMP, team2_ready_at: STAMP });
    await takeMatchReferee(42, { id: REFEREE, playerView: false });
    expect(state.match?.referee_ready_at).toBe(STAMP);
    state.match = matchState({ caster_user_id: OTHER_REFEREE, caster_ready_at: null });
    await assignMatchReferee(42, 1, OTHER_REFEREE);
    expect(state.match?.referee_ready_at).toBeNull();
  });

  it("claimMatchCast_designatedReferee_isRegisteredAsCaster", async () => {
    // Cas de production : l'arbitre désigné qui s'inscrit pour caster son match.
    state.match = matchState({ referee_user_id: REFEREE });
    await claimMatchCast(42, { id: REFEREE, playerView: false }, true, OWN_STREAM);
    expect(state.match?.casters).toEqual([{ user_id: REFEREE, stream_id: 1, ready_at: null }]);
    expect(state.match?.referee_user_id).toBe(REFEREE);
    expect(announceCastChange).toHaveBeenCalledWith({ kind: "CLAIMED", matchId: 42, casterId: REFEREE, replacedCasterId: null, pairing: PAIRING });
  });

  it("claimMatchCast_readyReferee_registersWithoutReadyAndKeepsRefereeReady", async () => {
    // Le « Prêt » d'arbitre peut dater d'un cycle révolu : il n'est pas recopié.
    state.match = matchState({ referee_user_id: REFEREE, referee_ready_at: STAMP });
    await claimMatchCast(42, { id: REFEREE, playerView: false }, true, OWN_STREAM);
    expect(state.match?.casters).toEqual([{ user_id: REFEREE, stream_id: 1, ready_at: null }]);
    expect(state.match?.referee_ready_at).toBe(STAMP);
  });

  it("setMatchReady_refereeCaster_setsBothReadiesInOneClick", async () => {
    state.match = matchState({ referee_user_id: REFEREE, caster_user_id: REFEREE, team1_ready_at: STAMP, team2_ready_at: STAMP });
    await setMatchReady(42, REFEREE, true, ACCOUNT_SESSION);
    expect(casterReadyOf(state)).toBe(STAMP);
    expect(state.match?.referee_ready_at).toBe(STAMP);
    expect(state.match?.launched_at).toBe(STAMP);
  });

  it("claimMatchCast_designatedRefereeJoinsExistingStream_coCastsWithoutNewStream", async () => {
    state.users[901] = { ...refereeUser, platform_roles_json: JSON.stringify(["CASTER"]) };
    state.match = matchState({ referee_user_id: REFEREE, caster_user_id: 901 });
    await claimMatchCast(42, { id: REFEREE, playerView: false }, true, { streamId: 1 });
    expect(state.match?.streams).toHaveLength(1);
    expect(state.match?.casters.map((caster) => [caster.user_id, caster.stream_id])).toEqual([[901, 1], [REFEREE, 1]]);
    expect(state.match?.referee_user_id).toBe(REFEREE);
  });

  it("setMatchReady_refereeCasterWithdrawsReady_clearsBothReadies", async () => {
    state.match = matchState({
      referee_user_id: REFEREE,
      referee_ready_at: STAMP,
      caster_user_id: REFEREE,
      caster_ready_at: STAMP,
    });
    await setMatchReady(42, REFEREE, false, ACCOUNT_SESSION);
    expect(casterReadyOf(state)).toBeNull();
    expect(state.match?.referee_ready_at).toBeNull();
    expect(state.match?.referee_user_id).toBe(REFEREE);
  });

  it("releaseMatchCast_refereeCaster_staysRefereeWithReady", async () => {
    state.match = matchState({ referee_user_id: REFEREE, referee_ready_at: STAMP, caster_user_id: REFEREE, caster_ready_at: STAMP });
    await releaseMatchCast(42, { id: REFEREE, playerView: false }, false);
    expect(state.match?.casters).toEqual([]);
    expect(state.match?.referee_user_id).toBe(REFEREE);
    expect(state.match?.referee_ready_at).toBe(STAMP);
    expect(announceCastChange).toHaveBeenCalledWith({ kind: "RELEASED", matchId: 42, casterId: REFEREE, byStaff: false, pairing: PAIRING });
  });

  it("claimMatchCast_playerWhoIsAlsoReferee_stillRefused", async () => {
    // Joueur 1 de l'équipe 1, resté inscrit comme arbitre : jouer prime.
    state.users[1] = { ...refereeUser };
    state.match = matchState({ referee_user_id: 1 });
    state.writes = [];
    await expect(claimMatchCast(42, { id: 1, playerView: false }, true, OWN_STREAM)).rejects.toThrow("CASTER_IS_PLAYER");
    expect(state.match?.casters).toEqual([]);
    expect(announceCastChange).not.toHaveBeenCalled();
  });

  it("un arbitre qui rejoint une équipe du match sans changer l'appariement n'est plus attendu", async () => {
    state.match = matchState({ referee_user_id: REFEREE, team1_ready_at: STAMP });
    state.memberships.push({ userId: REFEREE, teamId: TEAM2, roles: ["DPS"] });
    await setMatchReady(42, 3, true, ACCOUNT_SESSION);
    expect(state.match?.launched_at).toBe(STAMP);
  });

  it("un match joué garde son arbitre : ni retrait par lui-même ni par le staff", async () => {
    state.match = matchState({ referee_user_id: REFEREE, status: "COMPLETED" });
    await expect(releaseMatchReferee(42, { id: REFEREE, playerView: false }, false)).rejects.toThrow("MATCH_ALREADY_COMPLETED");
    await expect(assignMatchReferee(42, 1, null)).rejects.toThrow("MATCH_ALREADY_COMPLETED");
    expect(state.match?.referee_user_id).toBe(REFEREE);
    expect(queueRefereeChange).not.toHaveBeenCalled();
  });

  it("sans arbitre, les deux équipes suffisent", async () => {
    state.match = matchState({ team1_ready_at: STAMP });
    await setMatchReady(42, 3, true, ACCOUNT_SESSION);
    expect(state.match?.launched_at).toBe(STAMP);
  });

  it("l'arbitre qui se retire libère un match qui n'attendait plus que lui", async () => {
    state.match = matchState({ referee_user_id: REFEREE, team1_ready_at: STAMP, team2_ready_at: STAMP });
    await releaseMatchReferee(42, { id: REFEREE, playerView: false }, false);
    expect(state.match?.referee_user_id).toBeNull();
    expect(state.match?.launched_at).toBe(STAMP);
    expect(queueRefereeChange).toHaveBeenCalledWith(expect.anything(), {
      kind: "RELEASED",
      matchId: 42,
      refereeId: REFEREE,
      byStaff: false,
    });
  });

  it("seul le staff retire l'arbitre d'un autre ; il est alors prévenu", async () => {
    state.match = matchState({ referee_user_id: REFEREE });
    await expect(releaseMatchReferee(42, { id: OTHER_REFEREE, playerView: false }, false)).rejects.toThrow("NOT_MATCH_REFEREE");
    await assignMatchReferee(42, OTHER_REFEREE, null);
    expect(state.match?.referee_user_id).toBeNull();
    expect(queueRefereeChange).toHaveBeenCalledWith(expect.anything(), {
      kind: "RELEASED",
      matchId: 42,
      refereeId: REFEREE,
      byStaff: true,
    });
  });

  it("assignMatchReferee_releaseWithGuestRelease_queuesReleasedWithGuestFlag", async () => {
    state.match = matchState({ referee_user_id: REFEREE });
    await assignMatchReferee(42, OTHER_REFEREE, null, REFEREE, { guestRelease: true });
    expect(state.match?.referee_user_id).toBeNull();
    expect(queueRefereeChange).toHaveBeenCalledWith(expect.anything(), {
      kind: "RELEASED",
      matchId: 42,
      refereeId: REFEREE,
      byStaff: true,
      guestRelease: true,
    });
  });

  it("assignMatchReferee_assignWithGuestRelease_queuesAssignedWithGuestFlag", async () => {
    state.match = matchState({ referee_user_id: null });
    await assignMatchReferee(42, OTHER_REFEREE, REFEREE, null, { guestRelease: true });
    expect(queueRefereeChange).toHaveBeenCalledWith(expect.anything(), {
      kind: "ASSIGNED",
      matchId: 42,
      replacedRefereeId: null,
      actorId: OTHER_REFEREE,
      guestRelease: true,
    });
  });

  it("le staff désigne ou remplace l'arbitre ; l'arbitre remplacé est nommé pour l'avis", async () => {
    state.match = matchState({ referee_user_id: REFEREE, referee_ready_at: STAMP });
    await assignMatchReferee(42, 1, OTHER_REFEREE);
    expect(state.match?.referee_user_id).toBe(OTHER_REFEREE);
    expect(state.match?.referee_ready_at).toBeNull();
    expect(queueRefereeChange).toHaveBeenCalledWith(expect.anything(), {
      kind: "ASSIGNED",
      matchId: 42,
      replacedRefereeId: REFEREE,
      actorId: 1,
    });
    jest.mocked(queueRefereeChange).mockClear();
    await assignMatchReferee(42, 1, OTHER_REFEREE);
    expect(queueRefereeChange).not.toHaveBeenCalled();
  });

  it("autogestion : l'allumer retire l'arbitre (prévenu), l'éteindre ne désigne personne ; rien d'office", async () => {
    state.match = matchState({ referee_user_id: REFEREE });
    await setMatchSelfManaged(42, true);
    expect(state.match?.self_managed).toBe(1);
    expect(state.match?.referee_user_id).toBeNull();
    expect(queueRefereeChange).toHaveBeenCalledWith(expect.anything(), {
      kind: "SELF_MANAGED",
      matchId: 42,
      enabled: true,
      replacedRefereeId: REFEREE,
    });
    jest.mocked(queueRefereeChange).mockClear();
    await setMatchSelfManaged(42, true);
    expect(queueRefereeChange).not.toHaveBeenCalled();
    await setMatchSelfManaged(42, false);
    expect(state.match?.self_managed).toBe(0);
    expect(state.match?.referee_user_id).toBeNull();
  });

  it("autogestion d'une manche : chaque match à jouer, une ligne au journal, un avis par arbitre retiré", async () => {
    const quiet = jest.spyOn(console, "error").mockImplementation(() => undefined);
    state.match = matchState({ referee_user_id: REFEREE });
    expect(await setRoundSelfManaged(7, { phaseId: 0, roundNumber: 1, bracket: null }, true)).toBe(1);
    expect(state.match?.self_managed).toBe(1);
    expect(announceRefereeChanges).toHaveBeenCalledWith(
      [{ kind: "SELF_MANAGED", matchId: 42, enabled: true, replacedRefereeId: REFEREE, actorId: undefined }],
      { log: false },
    );
    expect(await setRoundSelfManaged(7, { phaseId: 0, roundNumber: 1, bracket: "UPPER" }, true)).toBe(0);
    state.match = null;
    await expect(setRoundSelfManaged(7, { phaseId: 0, roundNumber: 1, bracket: null }, true)).rejects.toThrow(
      "TOURNAMENT_NOT_FOUND",
    );
    quiet.mockRestore();
  });

  it("première carte : normalisée, retirée sur vide, refusée trop longue ou sur un match joué", async () => {
    await setMatchFirstMap(42, "  Ilios  ");
    expect(state.match?.first_map).toBe("Ilios");
    expect(queueRefereeChange).toHaveBeenCalledWith(expect.anything(), { kind: "FIRST_MAP", matchId: 42, set: true });
    await setMatchFirstMap(42, "");
    expect(state.match?.first_map).toBeNull();
    await expect(setMatchFirstMap(42, "x".repeat(65))).rejects.toThrow("INVALID_FIRST_MAP");
    await expect(setMatchFirstMap(42, 12)).rejects.toThrow("INVALID_FIRST_MAP");
    state.match = matchState({ status: "COMPLETED" });
    await expect(setMatchFirstMap(42, "Ilios")).rejects.toThrow("MATCH_ALREADY_COMPLETED");
  });

  it("setMatchFirstMap_roundWithPool_refusesRoundMapsSet", async () => {
    state.roundSlots = '[["Ilios","Nepal"]]';
    await expect(setMatchFirstMap(42, "Nepal")).rejects.toThrow("ROUND_MAPS_SET");
    expect(state.match?.first_map).toBeNull();
  });

  it("setMatchFirstMap_roundWithImposedMap_refusesRoundMapsSet", async () => {
    state.roundSlots = '[["Busan"]]';
    await expect(setMatchFirstMap(42, "")).rejects.toThrow("ROUND_MAPS_SET");
    expect(queueRefereeChange).not.toHaveBeenCalled();
  });

  it("setMatchFirstMap_inTransaction_locksTournamentFirst", async () => {
    jest.mocked(withConnection).mockImplementation(poolBackedWithConnection(getDatabase));
    const base = executeFor(state);
    const statements: string[] = [];
    const getConnection = jest.fn(async () =>
      fakeConnection({
        execute: async (sql: string, params: unknown[] = []) => {
          statements.push(sql);
          return base(sql, params);
        },
        query: async (sql: string) => {
          statements.push(sql);
          return [[], []];
        },
        beginTransaction: async () => {
          statements.push("BEGIN");
        },
        commit: async () => undefined,
        rollback: async () => undefined,
        release: () => undefined,
        destroy: () => undefined,
      }),
    );
    jest.mocked(getDatabase).mockResolvedValue(fakePool({ getConnection }));
    await setMatchFirstMap(42, "Ilios");
    const begin = statements.indexOf("BEGIN");
    // Attente bornée, puis verrou partagé : les premières cartes de deux matchs ne s'attendent pas.
    expect(statements[begin + 1]).toBe("SET SESSION innodb_lock_wait_timeout = 5");
    expect(statements[begin + 2]).toMatch(/FROM bg_tournaments WHERE id = \? LIMIT 1 LOCK IN SHARE MODE/);
    expect(statements[begin + 3]).toBe("SET SESSION innodb_lock_wait_timeout = DEFAULT");
    // Une seule connexion : la lecture du tournoi précède la transaction sur la même.
    expect(getConnection).toHaveBeenCalledTimes(1);
    expect(statements.slice(0, begin).some((sql) => sql.startsWith("SELECT tournament_id, status"))).toBe(true);
  });

  it("setMatchFirstMap_tournamentGoneUnderLock_throwsTournamentNotFound", async () => {
    jest.mocked(withConnection).mockImplementation(poolBackedWithConnection(getDatabase));
    const base = executeFor(state);
    jest.mocked(getDatabase).mockResolvedValue(
      poolGiving(
        fakeConnection({
          execute: async (sql: string, params: unknown[] = []) =>
            /LOCK IN SHARE MODE/.test(sql) ? [[], []] : base(sql, params),
          query: async () => [[], []],
          beginTransaction: async () => undefined,
          commit: async () => undefined,
          rollback: async () => undefined,
          release: () => undefined,
          destroy: () => undefined,
        }),
      ),
    );
    await expect(setMatchFirstMap(42, "Ilios")).rejects.toThrow("TOURNAMENT_NOT_FOUND");
    expect(state.match?.first_map).toBeNull();
  });

  it("retire d'office un arbitre devenu inéligible avant le lancement, jamais après", async () => {
    state.users[REFEREE] = { ...refereeUser, discord_verified_at: null };
    state.match = matchState({ referee_user_id: REFEREE, launched_at: STAMP });
    expect(await releaseIneligibleReferee(42, REFEREE)).toBe(false);
    state.match = matchState({ referee_user_id: REFEREE });
    expect(await releaseIneligibleReferee(42, REFEREE)).toBe(true);
    expect(state.match?.referee_user_id).toBeNull();
    expect(announceRefereeChange).toHaveBeenCalledWith({
      kind: "AUTO_RELEASED",
      matchId: 42,
      refereeId: REFEREE,
      reason: "INELIGIBLE",
    });
  });

  it("retire d'office, motif « équipe rejointe », un arbitre éligible qui joue désormais le match", async () => {
    state.memberships.push({ userId: REFEREE, teamId: TEAM2, roles: ["DPS"] });
    state.match = matchState({ referee_user_id: REFEREE });
    expect(await releaseIneligibleReferee(42, REFEREE)).toBe(true);
    expect(state.match?.referee_user_id).toBeNull();
    expect(announceRefereeChange).toHaveBeenCalledWith({
      kind: "AUTO_RELEASED",
      matchId: 42,
      refereeId: REFEREE,
      reason: "JOINED_TEAM",
    });
  });

  it("releaseIneligibleReferee_launchedOnPreviousPairingRefereeJoinedTeam_releasesWithJoinedTeam", async () => {
    // Le lancement d'un appariement d'avant ne vaut pas pour celui-ci : l'arbitre
    // qui joue désormais le match ne compte plus, comme avant tout lancement.
    state.memberships.push({ userId: REFEREE, teamId: TEAM2, roles: ["DPS"] });
    state.match = matchState({ referee_user_id: REFEREE, launched_at: STAMP, launch_pairing: `${TEAM1}:999` });

    expect(await releaseIneligibleReferee(42, REFEREE)).toBe(true);

    expect(state.match?.referee_user_id).toBeNull();
    expect(announceRefereeChange).toHaveBeenCalledWith({
      kind: "AUTO_RELEASED",
      matchId: 42,
      refereeId: REFEREE,
      reason: "JOINED_TEAM",
    });
  });

  it("garde un arbitre éligible qui ne joue pas le match", async () => {
    state.match = matchState({ referee_user_id: REFEREE });
    expect(await releaseIneligibleReferee(42, REFEREE)).toBe(false);
    expect(state.match?.referee_user_id).toBe(REFEREE);
  });
});

describe("maintainMatchLaunches — avertissement « sans arbitre »", () => {
  const connection = () => connectionFor(state);

  it("match planifié : une alerte par appariement, jamais d'autogestion d'office", async () => {
    state.match = matchState({ start_at: "2026-09-24 19:00:00" });
    await maintainMatchLaunches(connection(), 7);
    await maintainMatchLaunches(connection(), 7);
    expect(state.alerts).toEqual([`42:NO_REFEREE:${TEAM1}:${TEAM2}`]);
    expect(state.match?.self_managed).toBe(0);
    // Nouvel appariement : nouvelle alerte.
    state.match = matchState({ ...state.match, team2_id: 30, launch_pairing: `${TEAM1}:${TEAM2}` });
    await maintainMatchLaunches(connection(), 7);
    expect(state.alerts).toEqual([`42:NO_REFEREE:${TEAM1}:${TEAM2}`, `42:NO_REFEREE:${TEAM1}:30`]);
  });

  it("match sans horaire : alerte de sa manche, réservée par appariement sur le match lui-même", async () => {
    await maintainMatchLaunches(connection(), 7);
    await maintainMatchLaunches(connection(), 7);
    expect(state.alerts).toEqual([`42:NO_REFEREE:${TEAM1}:${TEAM2}`]);
    // Réappariement : il repart sans décision, le staff est de nouveau averti.
    state.match = matchState({ ...state.match, team2_id: 30, launch_pairing: `${TEAM1}:${TEAM2}` });
    await maintainMatchLaunches(connection(), 7);
    expect(state.alerts).toEqual([`42:NO_REFEREE:${TEAM1}:${TEAM2}`, `42:NO_REFEREE:${TEAM1}:30`]);
    expect(state.match?.self_managed).toBe(0);
  });

  it("une heure posée après coup ne signale pas le match une seconde fois", async () => {
    await maintainMatchLaunches(connection(), 7);
    state.match = matchState({ ...state.match, start_at: "2026-09-24 19:00:00" });
    await maintainMatchLaunches(connection(), 7);
    expect(state.alerts).toEqual([`42:NO_REFEREE:${TEAM1}:${TEAM2}`]);
  });

  it("se tait sur un match arbitré ou en autogestion", async () => {
    state.users[950] = {
      discord_verified_at: STAMP,
      discord_pseudo: "arbitre",
      blizzard_sub: "sub",
      overwatch_battletag: "Arbitre#1",
      is_deleted: 0,
      is_admin: 0,
      platform_roles_json: JSON.stringify(["ARBITRE"]),
    };
    state.match = matchState({ referee_user_id: 950 });
    await maintainMatchLaunches(connection(), 7);
    state.match = matchState({ self_managed: 1 });
    await maintainMatchLaunches(connection(), 7);
    expect(state.alerts ?? []).toEqual([]);
  });
});

describe("opposition d'arbitre retenue (`releaseObjectingReferee`, `REFEREE_OBJECTION`)", () => {
  const REFEREE = 960;
  const refereeUser = {
    discord_verified_at: STAMP,
    discord_pseudo: "arbitre",
    blizzard_sub: "sub",
    overwatch_battletag: "Arbitre#1",
    is_deleted: 0,
    is_admin: 0,
    platform_roles_json: JSON.stringify(["ARBITRE"]),
  };

  beforeEach(() => {
    state.users[REFEREE] = { ...refereeUser };
  });

  it("takeMatchReferee_objectionUpheld_throwsRefereeObjection", async () => {
    state.users[REFEREE] = { ...refereeUser, referee_objection_at: STAMP };
    state.match = matchState();

    await expect(takeMatchReferee(42, { id: REFEREE, playerView: false })).rejects.toThrow("REFEREE_OBJECTION");

    expect(state.match?.referee_user_id).toBeNull();
    expect(queueRefereeChange).not.toHaveBeenCalled();
  });

  it("assignMatchReferee_objectionUpheld_throwsRefereeObjection", async () => {
    state.users[REFEREE] = { ...refereeUser, referee_objection_at: STAMP };
    state.match = matchState();

    await expect(assignMatchReferee(42, 1, REFEREE)).rejects.toThrow("REFEREE_OBJECTION");

    expect(state.match?.referee_user_id).toBeNull();
  });

  it("releaseObjectingReferee_unfinishedMatch_clearsRefereeAndQueuesObjectionRelease", async () => {
    state.users[REFEREE] = { ...refereeUser, referee_objection_at: STAMP };
    state.match = matchState({ referee_user_id: REFEREE, referee_ready_at: STAMP });

    const released = await releaseObjectingReferee(42, REFEREE);

    expect(released).toBe(true);
    expect(state.match?.referee_user_id).toBeNull();
    expect(state.match?.referee_ready_at).toBeNull();
    expect(queueRefereeChange).toHaveBeenCalledWith(expect.anything(), {
      kind: "OBJECTION_RELEASED",
      matchId: 42,
      refereeId: REFEREE,
    });
    expect(publishMatchUpdatedEvent).toHaveBeenCalledWith(7);
  });

  it("releaseObjectingReferee_unfinishedMatch_locksMatchRowAloneBeforeRelease", async () => {
    state.users[REFEREE] = { ...refereeUser, referee_objection_at: STAMP };
    state.match = matchState({ referee_user_id: REFEREE, referee_ready_at: STAMP });
    state.issued = [];

    await releaseObjectingReferee(42, REFEREE);

    const release = state.issued.findIndex((sql) => sql.startsWith("UPDATE bg_matches SET referee_user_id = NULL"));
    const beforeRelease = state.issued.slice(0, release);
    // Verrou allégé : ni contexte du lancement, ni condition d'arbitrage, ni casters avant le retrait.
    expect(beforeRelease.some((sql) => sql.includes("AS tournament_state"))).toBe(false);
    expect(beforeRelease.some((sql) => sql.includes("platform_roles_json"))).toBe(false);
    expect(beforeRelease.some((sql) => sql.includes("FROM bg_match_casters"))).toBe(false);
  });

  it("releaseObjectingReferee_unfinishedMatch_locksTournamentBeforeMatch", async () => {
    state.users[REFEREE] = { ...refereeUser, referee_objection_at: STAMP };
    state.match = matchState({ referee_user_id: REFEREE });
    state.issued = [];

    await releaseObjectingReferee(42, REFEREE);

    const tournamentLock = state.issued.indexOf("SELECT state FROM bg_tournaments WHERE id = ? LIMIT 1 LOCK IN SHARE MODE");
    const matchLock = state.issued.findIndex((sql) => sql.startsWith("SELECT m.tournament_id, m.status, m.referee_user_id") && sql.endsWith("FOR UPDATE"));
    expect(tournamentLock).toBeGreaterThanOrEqual(0);
    expect(matchLock).toBeGreaterThan(tournamentLock);
  });

  it("releaseObjectingReferee_refereeAlreadyGone_takesNoLock", async () => {
    state.users[REFEREE] = { ...refereeUser, referee_objection_at: STAMP };
    state.match = matchState({ referee_user_id: 961 });
    state.issued = [];

    const released = await releaseObjectingReferee(42, REFEREE);

    expect(released).toBe(false);
    expect(state.issued.some((sql) => /FOR UPDATE|LOCK IN SHARE MODE/.test(sql))).toBe(false);
    expect(state.match?.referee_user_id).toBe(961);
  });

  it("releaseObjectingReferee_withBatch_collectsTournamentWithoutNoticeOrPublish", async () => {
    state.users[REFEREE] = { ...refereeUser, referee_objection_at: STAMP };
    state.match = matchState({ referee_user_id: REFEREE });
    const batch = { tournamentIds: new Set<number>() };

    const released = await releaseObjectingReferee(42, REFEREE, [], batch);

    expect(released).toBe(true);
    expect([...batch.tournamentIds]).toEqual([7]);
    expect(queueRefereeChange).not.toHaveBeenCalled();
    expect(publishMatchUpdatedEvent).not.toHaveBeenCalled();
  });

  it("releaseObjectingReferee_tournamentNotRunning_clearsWithoutLaunching", async () => {
    state.users[REFEREE] = { ...refereeUser, referee_objection_at: STAMP };
    state.match = matchState({ referee_user_id: REFEREE, tournament_state: "FINISHED", team1_ready_at: STAMP, team2_ready_at: STAMP });

    const released = await releaseObjectingReferee(42, REFEREE);

    expect(released).toBe(true);
    expect(state.match?.referee_user_id).toBeNull();
    expect(state.match?.launched_at).toBeNull();
  });

  it("releaseObjectingReferee_tournamentGone_releasesNothing", async () => {
    state.users[REFEREE] = { ...refereeUser, referee_objection_at: STAMP };
    state.match = matchState({ referee_user_id: REFEREE });
    const base = executeFor(state);
    jest.mocked(withConnection).mockImplementation((run) =>
      run(
        fakeConnection({
          execute: async (sql: string, params: unknown[] = []) =>
            sql.startsWith("SELECT state FROM bg_tournaments") ? [[], []] : base(sql, params),
          beginTransaction: async () => undefined,
          commit: async () => undefined,
          rollback: async () => undefined,
        }),
      ),
    );
    const batch = { tournamentIds: new Set<number>() };

    const released = await releaseObjectingReferee(42, REFEREE, [], batch);

    expect(released).toBe(false);
    expect(state.match?.referee_user_id).toBe(REFEREE);
    expect(batch.tournamentIds.size).toBe(0);
  });

  it("releaseObjectingReferee_unfinishedMatch_readsTournamentStateUnderSharedLock", async () => {
    state.users[REFEREE] = { ...refereeUser, referee_objection_at: STAMP };
    state.match = matchState({ referee_user_id: REFEREE });
    state.issued = [];

    await releaseObjectingReferee(42, REFEREE);

    expect(state.issued).toContain("SELECT state FROM bg_tournaments WHERE id = ? LIMIT 1 LOCK IN SHARE MODE");
  });

  it("releaseObjectingReferee_launchedMatch_stillReleases", async () => {
    state.users[REFEREE] = { ...refereeUser, referee_objection_at: STAMP };
    state.match = matchState({ referee_user_id: REFEREE, launched_at: STAMP });

    const released = await releaseObjectingReferee(42, REFEREE);

    expect(released).toBe(true);
    expect(state.match?.referee_user_id).toBeNull();
  });

  it("releaseObjectingReferee_completedMatch_returnsFalseNoWrite", async () => {
    state.match = matchState({ referee_user_id: REFEREE, status: "COMPLETED" });

    const released = await releaseObjectingReferee(42, REFEREE);

    expect(released).toBe(false);
    expect(state.match?.referee_user_id).toBe(REFEREE);
    expect(state.writes).toEqual([]);
  });

  it("releaseObjectingReferee_otherReferee_returnsFalseNoWrite", async () => {
    state.match = matchState({ referee_user_id: 961 });

    const released = await releaseObjectingReferee(42, REFEREE);

    expect(released).toBe(false);
    expect(state.match?.referee_user_id).toBe(961);
    expect(queueRefereeChange).not.toHaveBeenCalled();
  });

  it("releaseObjectingReferee_onlyRefereeMissing_launchesMatch", async () => {
    state.users[REFEREE] = { ...refereeUser, referee_objection_at: STAMP };
    state.match = matchState({ referee_user_id: REFEREE, team1_ready_at: STAMP, team2_ready_at: STAMP });

    await releaseObjectingReferee(42, REFEREE);

    expect(state.match?.launched_at).toBe(STAMP);
  });

  // ERREUR.txt (revue EF-21 #526) : l'arbitre d'un compte dont la suppression
  // est demandée est retiré par `withdrawUserCasts` ; le match qui
  // n'attendait plus que lui part, et le staff est prévenu.
  it("relaunchAfterRefereeWithdrawal_onlyRefereeMissing_launchesAndQueuesAnonymousNotice", async () => {
    state.match = matchState({ referee_user_id: null, team1_ready_at: STAMP, team2_ready_at: STAMP });

    await relaunchAfterRefereeWithdrawal(connectionFor(state), [42]);

    expect(state.match?.launched_at).toBe(STAMP);
    expect(queueRefereeChange).toHaveBeenCalledWith(expect.anything(), { kind: "ACCOUNT_WITHDRAWN", matchId: 42 });
  });

  it("relaunchAfterRefereeWithdrawal_teamsNotReady_queuesNoticeWithoutLaunch", async () => {
    state.match = matchState({ referee_user_id: null });

    await relaunchAfterRefereeWithdrawal(connectionFor(state), [42]);

    expect(state.match?.launched_at).toBeNull();
    expect(queueRefereeChange).toHaveBeenCalledTimes(1);
  });

  it("relaunchAfterRefereeWithdrawal_completedMatch_nothingQueued", async () => {
    state.match = matchState({ referee_user_id: null, status: "COMPLETED" });

    await relaunchAfterRefereeWithdrawal(connectionFor(state), [42]);

    expect(queueRefereeChange).not.toHaveBeenCalled();
    expect(state.writes).toEqual([]);
  });

  it("relaunchAfterRefereeWithdrawal_tournamentNotRunning_noticeOnlyNoLaunch", async () => {
    state.match = matchState({ referee_user_id: null, tournament_state: "REGISTRATION", team1_ready_at: STAMP, team2_ready_at: STAMP });

    await relaunchAfterRefereeWithdrawal(connectionFor(state), [42]);

    expect(state.match?.launched_at).toBeNull();
    expect(queueRefereeChange).toHaveBeenCalledWith(expect.anything(), { kind: "ACCOUNT_WITHDRAWN", matchId: 42 });
  });

  it("relaunchAfterRefereeWithdrawal_castOnlyMatch_launchesWithoutRefereeNotice", async () => {
    state.match = matchState({ referee_user_id: null, team1_ready_at: STAMP, team2_ready_at: STAMP, casters: [] });

    await relaunchAfterRefereeWithdrawal(connectionFor(state), [], [42]);

    expect(state.match?.launched_at).toBe(STAMP);
    expect(queueRefereeChange).not.toHaveBeenCalled();
  });

  it("relaunchAfterRefereeWithdrawal_casterReadsLockedNotFromSnapshot", async () => {
    state.match = matchState({ referee_user_id: null });
    const queries: string[] = [];
    const base = executeFor(state);
    const connection = fakeConnection({
      execute: async (sql: string, params: unknown[] = []) => {
        queries.push(sql.replace(/\s+/g, " ").trim());
        return base(sql, params);
      },
    });

    await relaunchAfterRefereeWithdrawal(connection, [42]);

    const casterReads = queries.filter((q) => q.includes("FROM bg_match_casters WHERE match_id = ?"));
    expect(casterReads.length).toBeGreaterThan(0);
    for (const read of casterReads) expect(read).toMatch(/FOR UPDATE/);
    expect(queries.filter((q) => q.includes("FROM bg_matches m WHERE m.id = ?"))).toHaveLength(1);
  });

  it("relaunchAfterRefereeWithdrawal_noMatch_nothing", async () => {
    await relaunchAfterRefereeWithdrawal(connectionFor(state), []);

    expect(queueRefereeChange).not.toHaveBeenCalled();
  });

  it("releaseObjectingReferee_objectionLiftedMeanwhile_returnsFalseNoWrite", async () => {
    state.match = matchState({ referee_user_id: REFEREE });

    const released = await releaseObjectingReferee(42, REFEREE);

    expect(released).toBe(false);
    expect(state.match?.referee_user_id).toBe(REFEREE);
    expect(queueRefereeChange).not.toHaveBeenCalled();
  });

  it("assignMatchReferee_sameObjectingReferee_throwsRefereeObjection", async () => {
    state.users[REFEREE] = { ...refereeUser, referee_objection_at: STAMP };
    state.match = matchState({ referee_user_id: REFEREE });

    await expect(assignMatchReferee(42, 1, REFEREE)).rejects.toThrow("REFEREE_OBJECTION");
  });

  it("takeMatchReferee_selfAlreadyRefereeWithObjection_throwsRefereeObjection", async () => {
    state.users[REFEREE] = { ...refereeUser, referee_objection_at: STAMP };
    state.match = matchState({ referee_user_id: REFEREE });

    await expect(takeMatchReferee(42, { id: REFEREE, playerView: false })).rejects.toThrow("REFEREE_OBJECTION");
  });

  it("takeMatchReferee_currentRefereeObjecting_otherRefereeTakesOver", async () => {
    state.users[REFEREE] = { ...refereeUser, referee_objection_at: STAMP };
    state.users[961] = { ...refereeUser, overwatch_battletag: "Autre#1" };
    state.match = matchState({ referee_user_id: REFEREE });

    await takeMatchReferee(42, { id: 961, playerView: false });

    expect(state.match?.referee_user_id).toBe(961);
  });
});

describe("casters devenus inéligibles : retirés au lancement (EF-29)", () => {
  const INELIGIBLE = { ...ELIGIBLE_CASTER, platform_roles_json: JSON.stringify([]) };

  it("forceLaunchMatch_ineligibleCaster_releasesItWithItsStreamBeforeLaunching", async () => {
    state.users[CASTER] = INELIGIBLE;
    state.match = matchState({ caster_user_id: CASTER });
    state.match.streams = [{ id: 1, live_url: "https://twitch.tv/caster" }];

    await forceLaunchMatch(42);

    expect(state.match?.launched_at).toBe(STAMP);
    expect(casterOf(state)).toBeNull();
    // Le lien de sa chaîne ne devient pas public avec le lancement.
    expect(state.match?.streams).toEqual([]);
    expect(queueCastChange).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ kind: "AUTO_RELEASED", casterId: CASTER, reason: "INELIGIBLE" }),
    );
  });

  it("forceLaunchMatch_ineligibleTriggerOwner_releasesOwnership", async () => {
    state.users[CASTER] = INELIGIBLE;
    state.match = matchState({ caster_user_id: CASTER, live_trigger: "AUTO", live_trigger_user_id: CASTER });

    await forceLaunchMatch(42);

    expect(state.writes).toContain("UPDATE bg_matches SET live_trigger_user_id = NULL WHERE id = ?");
  });

  it("forceLaunchMatch_eligibleCaster_keepsIt", async () => {
    state.users[CASTER] = ELIGIBLE_CASTER;
    state.match = matchState({ caster_user_id: CASTER });

    await forceLaunchMatch(42);

    expect(casterOf(state)).toBe(CASTER);
    expect(queueCastChange).not.toHaveBeenCalled();
  });

  it("setMatchReady_ineligibleCaster_refusedWithBlockReason", async () => {
    state.users[CASTER] = INELIGIBLE;
    state.match = matchState({ caster_user_id: CASTER });

    await expect(setMatchReady(42, CASTER, true, ACCOUNT_SESSION)).rejects.toThrow("NOT_CASTER");

    expect(casterReadyOf(state)).toBeNull();
    expect(publishMatchUpdatedEvent).not.toHaveBeenCalled();
  });

  it("setMatchReady_strangerNotCaster_throwsNotMatchParty", async () => {
    state.match = matchState({ caster_user_id: CASTER });

    await expect(setMatchReady(42, 999, true, ACCOUNT_SESSION)).rejects.toThrow("NOT_MATCH_PARTY");
  });

  it("setMatchReady_ineligibleCoCaster_doesNotBlockTheLaunch", async () => {
    state.users[CASTER] = ELIGIBLE_CASTER;
    state.users[901] = INELIGIBLE;
    state.match = matchState({ team2_ready_at: STAMP, caster_user_id: CASTER });
    state.match.casters.push({ user_id: 901, stream_id: 1, ready_at: null });

    await setMatchReady(42, 1, true, ACCOUNT_SESSION);
    await expect(setMatchReady(42, CASTER, true, ACCOUNT_SESSION)).resolves.toEqual({ launched: true });

    expect(state.match?.casters.map((caster) => caster.user_id)).toEqual([CASTER]);
  });

  it("maintainMatchLaunches_ineligibleCasterAtLaunch_releasesItInTheLaunchTransaction", async () => {
    state.users[CASTER] = INELIGIBLE;
    state.match = matchState({ team1_is_ghost: 1, team2_is_ghost: 1, caster_user_id: CASTER });

    await maintainMatchLaunches(connectionFor(state), 7);

    expect(state.match?.launched_at).toBe(STAMP);
    expect(casterOf(state)).toBeNull();
    expect(queueCastChange).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ casterId: CASTER, reason: "INELIGIBLE" }),
    );
  });
});

describe("maintainMatchLaunches — éligibilité des casters relue en lecture courante (EF-29)", () => {
  it("maintainMatchLaunches_casterAtLaunch_rereadsEligibilityWithShareLockAndLocksCastersCurrent", async () => {
    state.users[CASTER] = ELIGIBLE_CASTER;
    state.match = matchState({ team1_is_ghost: 1, team2_is_ghost: 1, caster_user_id: CASTER });
    state.issued = [];

    await maintainMatchLaunches(connectionFor(state), 7);

    // L'instantané précède le verrou : seules les lectures verrouillantes sont courantes.
    expect(state.issued.some((sql) => /FROM bg_users WHERE id IN \(\?\) LOCK IN SHARE MODE$/.test(sql))).toBe(true);
    expect(state.issued.some((sql) => /FROM bg_match_casters .*FOR UPDATE$/.test(sql))).toBe(true);
    expect(casterOf(state)).toBe(CASTER);
  });
});

describe("maintainMatchLaunches — éligibilité des casters groupée par passe (EF-65)", () => {
  it("maintainMatchLaunches_twoCandidatesWithCasters_readsEligibilityOnceAfterAllMatchLocks", async () => {
    state.users[CASTER] = ELIGIBLE_CASTER;
    state.match = matchState({ lobby_opened_at: new Date().toISOString(), caster_user_id: CASTER });
    state.issued = [];
    const base = executeFor(state);
    const connection = fakeConnection({
      execute: async (sql: string, params: unknown[] = []) => {
        const [rows, fields] = await base(sql, params);
        // Deux candidats : le même match relu deux fois par la lecture des candidats.
        const twice = sql.includes("WHERE m.tournament_id = ?") && Array.isArray(rows) ? [...rows, ...rows] : rows;
        return [twice, fields];
      },
    });

    await maintainMatchLaunches(connection, 7);

    const issued = state.issued;
    const eligibilityReads = issued.filter((sql) => /FROM bg_users WHERE id IN \(\?\) LOCK IN SHARE MODE$/.test(sql));
    const lastMatchLock = issued.map((sql) => /FROM bg_matches m WHERE m\.id = \? LIMIT 1 FOR UPDATE/.test(sql)).lastIndexOf(true);
    expect(eligibilityReads).toHaveLength(1);
    expect(issued.indexOf(eligibilityReads[0])).toBeGreaterThan(lastMatchLock);
    expect(casterOf(state)).toBe(CASTER);
  });

  it("maintainMatchLaunches_noCasters_noEligibilityRead", async () => {
    state.match = matchState({ lobby_opened_at: new Date().toISOString() });
    state.issued = [];

    await maintainMatchLaunches(connectionFor(state), 7);

    expect(state.issued.some((sql) => sql.includes("FROM bg_users WHERE id IN"))).toBe(false);
  });
});

describe("maintainMatchLaunches — retrait d'un caster inéligible publié (EF-29)", () => {
  const INELIGIBLE = { ...ELIGIBLE_CASTER, platform_roles_json: JSON.stringify([]) };

  it("maintainMatchLaunches_ineligibleCasterInOpenLobbyNotDue_countsTheRemovalAsChange", async () => {
    state.users[CASTER] = INELIGIBLE;
    state.match = matchState({ lobby_opened_at: new Date().toISOString(), caster_user_id: CASTER });

    await expect(maintainMatchLaunches(connectionFor(state), 7)).resolves.toBe(1);

    expect(casterOf(state)).toBeNull();
    expect(state.match?.launched_at).toBeNull();
  });

  it("maintainMatchLaunches_eligibleCasterInOpenLobbyNotDue_reportsNoChange", async () => {
    state.users[CASTER] = ELIGIBLE_CASTER;
    state.match = matchState({ lobby_opened_at: new Date().toISOString(), caster_user_id: CASTER });

    await expect(maintainMatchLaunches(connectionFor(state), 7)).resolves.toBe(0);

    expect(casterOf(state)).toBe(CASTER);
  });
});

describe("autogestion : lecture des casters au lancement qui suit (EF-29)", () => {
  const REFEREE = 950;

  it("setRoundSelfManaged_runningMatchRefereeRemoved_launchRereadsCastersAndEligibilityCurrent", async () => {
    state.users[CASTER] = ELIGIBLE_CASTER;
    state.match = matchState({
      referee_user_id: REFEREE,
      team1_is_ghost: 1,
      team2_is_ghost: 1,
      caster_user_id: CASTER,
    });
    state.issued = [];

    await setRoundSelfManaged(7, { phaseId: 0, roundNumber: 1, bracket: null }, true);

    // Les candidats de la manche sont lus avant le verrou du match : le
    // lancement relit casters et éligibilité en lecture courante.
    expect(state.issued.some((sql) => /FROM bg_match_casters .*FOR UPDATE$/.test(sql))).toBe(true);
    expect(state.issued.some((sql) => /FROM bg_users WHERE id IN \(\?\) LOCK IN SHARE MODE$/.test(sql))).toBe(true);
  });

  it("setMatchSelfManaged_runningMatchRefereeRemoved_launchKeepsPlainCasterRead", async () => {
    state.users[CASTER] = ELIGIBLE_CASTER;
    state.match = matchState({
      referee_user_id: REFEREE,
      team1_is_ghost: 1,
      team2_is_ghost: 1,
      caster_user_id: CASTER,
    });
    state.issued = [];

    await setMatchSelfManaged(42, true);

    // Le verrou du match est la première instruction : lecture ordinaire.
    expect(state.issued.some((sql) => /FROM bg_match_casters /.test(sql))).toBe(true);
    expect(state.issued.some((sql) => /FROM bg_match_casters .*FOR UPDATE$/.test(sql))).toBe(false);
  });
});

describe("releaseMatchCast / claimMatchCast : gardes et publications (EF-29)", () => {
  it("releaseMatchCast_completedMatch_refusesAndKeepsCasterStreamAndLink", async () => {
    state.users[CASTER] = ELIGIBLE_CASTER;
    state.match = matchState({ status: "COMPLETED", caster_user_id: CASTER });
    state.match.streams = [{ id: 1, live_url: "https://twitch.tv/caster", link_user_id: CASTER }];

    await expect(releaseMatchCast(42, { id: CASTER, playerView: false }, false)).rejects.toThrow("MATCH_CAST_CLOSED");

    expect(casterOf(state)).toBe(CASTER);
    expect(state.match?.streams).toHaveLength(1);
    expect(announceCastChange).not.toHaveBeenCalled();
  });

  it("setCastSettings_battletagOnly_publishesNothing", async () => {
    // Le BattleTag n'est pas dans l'instantané : ni reconstruction, ni poussée aux lecteurs.
    state.users[CASTER] = ELIGIBLE_CASTER;
    state.match = matchState({ caster_user_id: CASTER });

    await setCastSettings(42, { id: CASTER, playerView: false }, true, { battletag: "Voix#1234" });

    expect(publishMatchUpdatedEvent).not.toHaveBeenCalled();
  });

  it("setCastSettings_emptyBody_publishesNothing", async () => {
    state.users[CASTER] = ELIGIBLE_CASTER;
    state.match = matchState({ caster_user_id: CASTER });

    await setCastSettings(42, { id: CASTER, playerView: false }, true, {});

    expect(publishMatchUpdatedEvent).not.toHaveBeenCalled();
  });

  it("setCastSettings_triggerSet_publishesWithLandingRefresh", async () => {
    state.users[CASTER] = ELIGIBLE_CASTER;
    state.match = matchState({ caster_user_id: CASTER });

    await setCastSettings(42, { id: CASTER, playerView: false }, true, { trigger: "AUTO" });

    expect(publishMatchUpdatedEvent).toHaveBeenCalledWith(7, { landingLive: true });
  });

  it("setCastSettings_expectedTriggerStale_throwsLiveTriggerChangedAndWritesNothing", async () => {
    // Le staff a posé « manuel » pendant que la fenêtre du caster montrait un match non casté.
    state.users[CASTER] = ELIGIBLE_CASTER;
    state.match = matchState({ caster_user_id: CASTER, live_trigger: "MANUAL" });

    await expect(setCastSettings(42, { id: CASTER, playerView: false }, true, { trigger: "AUTO", expectedTrigger: null })).rejects.toThrow("LIVE_TRIGGER_CHANGED");

    expect(state.match?.live_trigger).toBe("MANUAL");
    expect(publishMatchUpdatedEvent).not.toHaveBeenCalled();
  });

  it("setCastSettings_expectedTriggerMatches_writesTrigger", async () => {
    state.users[CASTER] = ELIGIBLE_CASTER;
    state.match = matchState({ caster_user_id: CASTER });

    await setCastSettings(42, { id: CASTER, playerView: false }, true, { trigger: "AUTO", expectedTrigger: null });

    expect(publishMatchUpdatedEvent).toHaveBeenCalledWith(7, { landingLive: true });
  });

  it("setCastSettings_newTrigger_journalsLiveConfigured", async () => {
    state.users[CASTER] = ELIGIBLE_CASTER;
    state.match = matchState({ caster_user_id: CASTER });

    await setCastSettings(42, { id: CASTER, playerView: false }, true, { trigger: "AUTO", expectedTrigger: null });

    expect(announceStaffMatchAction).toHaveBeenCalledWith(42, "LIVE_CONFIGURED", "CASTER");
  });

  it("setCastSettings_staffAccessRemovesTrigger_journalsLiveRemovedAsStaff", async () => {
    state.users[CASTER] = ELIGIBLE_CASTER;
    state.match = matchState({ caster_user_id: CASTER, live_trigger: "AUTO", live_trigger_user_id: CASTER });

    await setCastSettings(42, { id: CASTER, playerView: false }, true, { trigger: null }, { oversees: false, manages: true });

    expect(announceStaffMatchAction).toHaveBeenCalledWith(42, "LIVE_REMOVED", "STAFF");
  });

  it("setCastSettings_battletagOnly_journalsNothing", async () => {
    state.users[CASTER] = ELIGIBLE_CASTER;
    state.match = matchState({ caster_user_id: CASTER });

    await setCastSettings(42, { id: CASTER, playerView: false }, true, { battletag: "Voix#1234" });

    expect(announceStaffMatchAction).not.toHaveBeenCalled();
  });

  it("setCastSettings_expectedTriggerWithoutTrigger_ignored", async () => {
    // Sans mode choisi, le mode vu ne juge rien : le BattleTag s'enregistre.
    state.users[CASTER] = ELIGIBLE_CASTER;
    state.match = matchState({ caster_user_id: CASTER });

    await expect(setCastSettings(42, { id: CASTER, playerView: false }, true, { battletag: "Voix#1234", expectedTrigger: "MANUAL" })).resolves.toBeUndefined();
  });

  it("setCastSettings_casterLostIdentity_throwsIdentityRequiredAndWritesNothing", async () => {
    // Les conditions de l'inscription se rejouent : un tag décertifié ne règle plus rien.
    state.users[CASTER] = { ...ELIGIBLE_CASTER, discord_verified_at: null };
    state.match = matchState({ caster_user_id: CASTER });

    await expect(setCastSettings(42, { id: CASTER, playerView: false }, true, { trigger: "AUTO" })).rejects.toThrow("CASTER_IDENTITY_REQUIRED");

    expect(state.match?.live_trigger ?? null).toBeNull();
    expect(publishMatchUpdatedEvent).not.toHaveBeenCalled();
  });

  it("setCastSettings_casterJoinedMatchTeam_throwsCasterIsPlayer", async () => {
    state.users[CASTER] = ELIGIBLE_CASTER;
    state.match = matchState({ caster_user_id: CASTER });
    state.memberships.push({ userId: CASTER, teamId: TEAM1, roles: ["DPS"] });

    await expect(setCastSettings(42, { id: CASTER, playerView: false }, true, { battletag: "Voix#1234" })).rejects.toThrow("CASTER_IS_PLAYER");
  });

  it("setCastSettings_identityReadFirst_beforeMatchLock", async () => {
    state.users[CASTER] = ELIGIBLE_CASTER;
    state.match = matchState({ caster_user_id: CASTER });
    state.issued = [];

    await setCastSettings(42, { id: CASTER, playerView: false }, true, { battletag: "Voix#1234" });

    expect(state.issued[0]).toMatch(/^SELECT discord_verified_at, .* FROM bg_users WHERE id = \? .*LOCK IN SHARE MODE$/);
  });

  it("setCastSettings_marvelRivalsBattletag_storesNull", async () => {
    // Hors Overwatch, le BattleTag de cast ne sert nulle part : rien n'est gardé.
    state.users[CASTER] = ELIGIBLE_CASTER;
    state.match = { ...matchState({ caster_user_id: CASTER }), tournament_game: "MR", game: "MR" };
    state.castBattletagWrites = [];

    await setCastSettings(42, { id: CASTER, playerView: false }, true, { battletag: "Voix#1234" });

    expect(state.castBattletagWrites).toEqual([[null, 42, CASTER]]);
  });

  it("setCastSettings_overwatchBattletag_storesTrimmedTag", async () => {
    state.users[CASTER] = ELIGIBLE_CASTER;
    state.match = matchState({ caster_user_id: CASTER });
    state.castBattletagWrites = [];

    await setCastSettings(42, { id: CASTER, playerView: false }, true, { battletag: "  Voix#1234 " });

    expect(state.castBattletagWrites).toEqual([["Voix#1234", 42, CASTER]]);
  });

  it("setCastSettings_completedMatch_throwsMatchCastClosed", async () => {
    state.users[CASTER] = ELIGIBLE_CASTER;
    state.match = matchState({ status: "COMPLETED", caster_user_id: CASTER });

    await expect(setCastSettings(42, { id: CASTER, playerView: false }, true, { battletag: "Voix#1234" })).rejects.toThrow("MATCH_CAST_CLOSED");
    expect(publishMatchUpdatedEvent).not.toHaveBeenCalled();
  });

  it("releaseMatchCast_notACaster_publishesNothing", async () => {
    state.match = matchState();

    await releaseMatchCast(42, { id: CASTER, playerView: false }, false);

    expect(publishMatchUpdatedEvent).not.toHaveBeenCalled();
    expect(announceCastChange).not.toHaveBeenCalled();
  });

  it("claimMatchCast_alreadyCaster_publishesNothing", async () => {
    state.users[CASTER] = ELIGIBLE_CASTER;
    state.match = matchState({ caster_user_id: CASTER });

    await claimMatchCast(42, { id: CASTER, playerView: false }, true, OWN_STREAM);

    // Un double clic : rien n'est écrit, rien n'est publié.
    expect(publishMatchUpdatedEvent).not.toHaveBeenCalled();
    expect(announceCastChange).not.toHaveBeenCalled();
  });

  it("claimMatchCast_alreadyCaster_clearsPlannedMarker", async () => {
    state.users[CASTER] = ELIGIBLE_CASTER;
    state.match = matchState({ caster_user_id: CASTER });
    state.issued = [];

    await claimMatchCast(42, { id: CASTER, playerView: false }, true, OWN_STREAM);

    expect(state.issued.filter((sql) => sql.startsWith("UPDATE bg_match_casters SET planned = 0"))).toHaveLength(1);
    expect(state.issued.filter((sql) => sql.startsWith("INSERT INTO bg_match_casters"))).toHaveLength(0);
  });

  it("claimMatchCast_coCast_rereadsHoldersEligibilityCurrentAndReadsCastersPlain", async () => {
    state.users[CASTER] = ELIGIBLE_CASTER;
    state.users[901] = ELIGIBLE_CASTER;
    state.match = matchState({ caster_user_id: 901 });
    state.issued = [];

    await claimMatchCast(42, { id: CASTER, playerView: false }, true, { streamId: 1 });

    // Lecture courante, par lot, de ceux qui tiennent le stream.
    expect(state.issued.some((sql) => /FROM bg_users WHERE id IN \(\?\) LOCK IN SHARE MODE$/.test(sql))).toBe(true);
    // Verrou du match déjà tenu : pas de verrou d'intervalle sur les casters ni les streams.
    expect(state.issued.filter((sql) => /FROM bg_match_(casters|streams) .*FOR UPDATE/.test(sql))).toEqual([]);
  });
});

describe("salons vocaux d'équipe : le départ n'en dépend pas (`MATCH_VOICE.md`)", () => {
  const connection = () => connectionFor(state);
  const past = () => new Date(Date.now() - 60_000).toISOString();
  const voiceRead = () => (state.issued ?? []).some((sql) => sql.includes("bg_match_voice_channels"));
  beforeEach(() => {
    state.issued = [];
  });

  it("maintainMatchLaunches_phaseOffStartReached_launchesWithoutReadingVoiceChannels", async () => {
    state.match = matchState({ match_launch_phase: 0, start_at: past() });
    await maintainMatchLaunches(connection(), 7);
    expect(state.match?.launched_at).toBe(STAMP);
    expect(voiceRead()).toBe(false);
  });

  it("maintainMatchLaunches_autoLaunchDue_launchesWithoutReadingVoiceChannels", async () => {
    state.match = matchState({
      start_at: new Date(Date.now() - 60 * 60_000).toISOString(),
      lobby_opened_at: new Date(Date.now() - 60 * 60_000).toISOString(),
      team1_ready_at: STAMP,
      team2_ready_at: STAMP,
    });
    await maintainMatchLaunches(connection(), 7);
    expect(state.match?.launched_at).toBe(STAMP);
    expect(voiceRead()).toBe(false);
  });

  it("setMatchReady_lastReady_launchesWithoutReadingVoiceChannels", async () => {
    state.match = matchState({ team2_ready_at: STAMP, start_at: past(), lobby_opened_at: STAMP });
    await expect(setMatchReady(42, 1, true, ACCOUNT_SESSION)).resolves.toEqual({ launched: true });
    expect(voiceRead()).toBe(false);
  });
});

describe("règles serveur de l'arbitrage (EF-31)", () => {
  const REFEREE = 950;
  const OTHER_REFEREE = 951;
  const refereeUser = {
    discord_verified_at: STAMP,
    discord_pseudo: "arbitre",
    blizzard_sub: "sub",
    overwatch_battletag: "Arbitre#1",
    is_deleted: 0,
    is_admin: 0,
    platform_roles_json: JSON.stringify(["ARBITRE"]),
  };

  beforeEach(() => {
    state.users[REFEREE] = { ...refereeUser };
    state.users[OTHER_REFEREE] = { ...refereeUser };
  });

  it("setMatchFirstMap_byeMatch_throwsMatchNotLaunchable", async () => {
    state.match = matchState({ is_bye: 1, team2_id: null });

    await expect(setMatchFirstMap(42, "Ilios")).rejects.toThrow("MATCH_NOT_LAUNCHABLE");

    expect(state.match?.first_map).toBeNull();
  });

  it("assignMatchReferee_expectedDiffersFromCurrent_throwsRefereeChanged", async () => {
    state.match = matchState({ referee_user_id: REFEREE });

    await expect(assignMatchReferee(42, 1, OTHER_REFEREE, OTHER_REFEREE)).rejects.toThrow("REFEREE_CHANGED");

    expect(state.match?.referee_user_id).toBe(REFEREE);
  });

  it("assignMatchReferee_expectedNoneButRefereeSet_throwsRefereeChanged", async () => {
    state.match = matchState({ referee_user_id: REFEREE });

    await expect(assignMatchReferee(42, 1, null, null)).rejects.toThrow("REFEREE_CHANGED");

    expect(state.match?.referee_user_id).toBe(REFEREE);
  });

  it("assignMatchReferee_expectedMatchesCurrent_replacesAndNamesActor", async () => {
    state.match = matchState({ referee_user_id: REFEREE });

    await assignMatchReferee(42, 1, OTHER_REFEREE, REFEREE);

    expect(state.match?.referee_user_id).toBe(OTHER_REFEREE);
    expect(queueRefereeChange).toHaveBeenCalledWith(expect.anything(), {
      kind: "ASSIGNED",
      matchId: 42,
      replacedRefereeId: REFEREE,
      actorId: 1,
    });
  });

  it("releaseMatchReferee_expectedDiffers_throwsRefereeChanged", async () => {
    state.match = matchState({ referee_user_id: REFEREE });

    await expect(releaseMatchReferee(42, { id: 1, playerView: false }, true, OTHER_REFEREE)).rejects.toThrow("REFEREE_CHANGED");

    expect(state.match?.referee_user_id).toBe(REFEREE);
  });

  it("takeMatchReferee_currentRefereeHasObjection_announcesTakenOverObjection", async () => {
    state.users[REFEREE] = { ...refereeUser, referee_objection_at: STAMP };
    state.match = matchState({ referee_user_id: REFEREE });

    await takeMatchReferee(42, { id: OTHER_REFEREE, playerView: false });

    expect(queueRefereeChange).toHaveBeenCalledWith(expect.anything(), {
      kind: "OBJECTION_RELEASED",
      matchId: 42,
      refereeId: REFEREE,
      takenOver: true,
    });
  });

  it("takeMatchReferee_currentRefereeJoinedTeam_announcesJoinedTeam", async () => {
    state.memberships.push({ userId: REFEREE, teamId: TEAM2, roles: ["DPS"] });
    state.match = matchState({ referee_user_id: REFEREE });

    await takeMatchReferee(42, { id: OTHER_REFEREE, playerView: false });

    expect(queueRefereeChange).toHaveBeenCalledWith(expect.anything(), {
      kind: "AUTO_RELEASED",
      matchId: 42,
      refereeId: REFEREE,
      reason: "JOINED_TEAM",
    });
  });

  it("setRoundSelfManaged_anyRound_locksTournamentBeforeOneMatchRead", async () => {
    state.match = matchState({ referee_user_id: REFEREE });
    state.issued = [];

    await setRoundSelfManaged(7, { phaseId: 0, roundNumber: 1, bracket: null }, true, 3);

    const tournamentLock = state.issued.findIndex((sql) => /^SELECT id FROM bg_tournaments WHERE id = \? FOR UPDATE$/.test(sql));
    const matchLocks = state.issued.filter((sql) => sql.startsWith("SELECT id, bracket, self_managed"));
    expect(tournamentLock).toBe(0);
    // Une seule lecture verrouillée, par clé primaire (pas d'intervalles d'index).
    expect(matchLocks).toHaveLength(1);
    expect(matchLocks[0]).toMatch(/WHERE id IN \(\?\) ORDER BY id FOR UPDATE$/);
  });

  it("setRoundSelfManaged_refereeReplaced_noticeCarriesActor", async () => {
    state.match = matchState({ referee_user_id: REFEREE });

    await setRoundSelfManaged(7, { phaseId: 0, roundNumber: 1, bracket: null }, true, 3);

    expect(announceRefereeChanges).toHaveBeenCalledWith(
      [{ kind: "SELF_MANAGED", matchId: 42, enabled: true, replacedRefereeId: REFEREE, actorId: 3 }],
      { log: false },
    );
  });

  it("setMatchSelfManaged_withActor_noticeCarriesActor", async () => {
    state.match = matchState({ referee_user_id: REFEREE });

    await setMatchSelfManaged(42, true, 3);

    expect(queueRefereeChange).toHaveBeenCalledWith(expect.anything(), {
      kind: "SELF_MANAGED",
      matchId: 42,
      enabled: true,
      replacedRefereeId: REFEREE,
      actorId: 3,
    });
  });

  it("maintainMatchLaunches_ghostOpponent_queuesNoNoRefereeAlert", async () => {
    state.match = matchState({ team2_is_ghost: 1 });

    await maintainMatchLaunches(connectionFor(state), 7);

    expect(state.alerts ?? []).toEqual([]);
  });

  it("maintainMatchLaunches_alertAlreadyReserved_skipsReservationInsert", async () => {
    state.alerts = [`42:NO_REFEREE:${TEAM1}:${TEAM2}`];
    state.issued = [];

    await maintainMatchLaunches(connectionFor(state), 7);

    expect(state.issued.some((sql) => sql.startsWith("INSERT IGNORE INTO bg_referee_alerts"))).toBe(false);
    expect(state.issued.filter((sql) => sql.startsWith("SELECT match_id, alert_key FROM bg_referee_alerts"))).toHaveLength(1);
  });

  it("releaseMatchReferee_lastAwaitedReferee_launchesAndQueuesNoRefereeAlert", async () => {
    state.match = matchState({ referee_user_id: REFEREE, team1_ready_at: STAMP, team2_ready_at: STAMP });

    await releaseMatchReferee(42, { id: REFEREE, playerView: false }, false);

    expect(state.match?.launched_at).toBe(STAMP);
    expect(state.alerts).toEqual([`42:NO_REFEREE:${TEAM1}:${TEAM2}`]);
  });

  it("setMatchReady_refereeAssigned_readsRefereeAccountOnce", async () => {
    state.match = matchState({ referee_user_id: REFEREE });
    state.issued = [];

    await setMatchReady(42, 1, true, ACCOUNT_SESSION);

    expect(state.issued.filter((sql) => sql.includes("FROM bg_users WHERE id = ?"))).toHaveLength(1);
  });
});

describe("retraits en série et alertes regroupées (EF-31, revue)", () => {
  const REFEREE = 950;
  const refereeUser = {
    discord_verified_at: STAMP,
    discord_pseudo: "arbitre",
    blizzard_sub: "sub",
    overwatch_battletag: "Arbitre#1",
    is_deleted: 0,
    is_admin: 0,
    platform_roles_json: JSON.stringify(["ARBITRE"]),
  };

  it("releaseIneligibleReferee_objectionUpheld_announcesTakenOverObjection", async () => {
    state.users[REFEREE] = { ...refereeUser, referee_objection_at: STAMP };
    state.match = matchState({ referee_user_id: REFEREE });

    expect(await releaseIneligibleReferee(42, REFEREE)).toBe(true);

    expect(announceRefereeChange).toHaveBeenCalledWith({
      kind: "OBJECTION_RELEASED",
      matchId: 42,
      refereeId: REFEREE,
      takenOver: true,
    });
  });

  /** La validation de la première tentative échoue sur un interblocage ; la suivante passe. */
  function deadlockFirstCommit(): void {
    let commits = 0;
    jest.mocked(withConnection).mockImplementation((run) =>
      run(
        fakeConnection({
          execute: executeFor(state),
          beginTransaction: async () => undefined,
          commit: async () => {
            commits += 1;
            if (commits === 1) throw Object.assign(new Error("Deadlock found"), { code: "ER_LOCK_DEADLOCK" });
          },
          rollback: async () => undefined,
        }),
      ),
    );
  }

  it("releaseIneligibleReferee_launchRolledBackThenRetried_reportsNoStaleCandidate", async () => {
    state.users[REFEREE] = { ...refereeUser, platform_roles_json: null };
    state.match = matchState({ referee_user_id: REFEREE, team1_ready_at: STAMP, team2_ready_at: STAMP });
    deadlockFirstCommit();
    const undecided: NoRefereeCandidate[] = [];

    await releaseIneligibleReferee(42, REFEREE, undecided);

    // Le double en mémoire garde l'écriture de la tentative défaite : la
    // seconde ne trouve plus l'arbitre et ne lance rien — rien à signaler.
    expect(undecided).toEqual([]);
  });

  it("releaseIneligibleReferee_transactionFails_reportsNothing", async () => {
    state.users[REFEREE] = { ...refereeUser, platform_roles_json: null };
    state.match = matchState({ referee_user_id: REFEREE, team1_ready_at: STAMP, team2_ready_at: STAMP });
    jest.mocked(withConnection).mockImplementation((run) =>
      run(
        fakeConnection({
          execute: executeFor(state),
          beginTransaction: async () => undefined,
          commit: async () => {
            throw new Error("connexion perdue");
          },
          rollback: async () => undefined,
        }),
      ),
    );
    const undecided: NoRefereeCandidate[] = [];

    await expect(releaseIneligibleReferee(42, REFEREE, undecided)).rejects.toThrow("connexion perdue");

    expect(undecided).toEqual([]);
  });

  it("releaseObjectingReferee_launchRolledBackThenRetried_reportsNoStaleCandidate", async () => {
    state.users[REFEREE] = { ...refereeUser, referee_objection_at: STAMP };
    state.match = matchState({ referee_user_id: REFEREE, team1_ready_at: STAMP, team2_ready_at: STAMP });
    deadlockFirstCommit();
    const undecided: NoRefereeCandidate[] = [];

    await releaseObjectingReferee(42, REFEREE, undecided);

    expect(undecided).toEqual([]);
  });

  it("releaseObjectingReferee_withSink_collectsCandidateAfterCommit", async () => {
    state.users[REFEREE] = { ...refereeUser, referee_objection_at: STAMP };
    state.match = matchState({ referee_user_id: REFEREE, team1_ready_at: STAMP, team2_ready_at: STAMP });
    const undecided: NoRefereeCandidate[] = [];

    await releaseObjectingReferee(42, REFEREE, undecided);

    expect(undecided.map((candidate) => candidate.matchId)).toEqual([42]);
  });

  it("releaseIneligibleReferee_withSink_collectsAlertInsteadOfQueueing", async () => {
    state.users[REFEREE] = { ...refereeUser, platform_roles_json: null };
    state.match = matchState({ referee_user_id: REFEREE, team1_ready_at: STAMP, team2_ready_at: STAMP });
    const undecided: NoRefereeCandidate[] = [];

    await releaseIneligibleReferee(42, REFEREE, undecided);

    expect(state.match?.launched_at).toBe(STAMP);
    expect(undecided.map((candidate) => candidate.matchId)).toEqual([42]);
    expect(state.alerts ?? []).toEqual([]);
  });

  it("queueDeferredNoRefereeAlerts_collectedCandidates_reservesThemInOneTransaction", async () => {
    state.match = matchState();
    const candidate: NoRefereeCandidate = {
      matchId: 42,
      pairing: `${TEAM1}:${TEAM2}`,
      scheduled: true,
      phaseId: 0,
      bracket: "UPPER",
      roundNumber: 1,
    };

    await queueDeferredNoRefereeAlerts([candidate]);

    expect(state.alerts).toEqual([`42:NO_REFEREE:${TEAM1}:${TEAM2}`]);
  });

  it("queueDeferredNoRefereeAlerts_emptyList_opensNoTransaction", async () => {
    await queueDeferredNoRefereeAlerts([]);

    expect(withConnection).not.toHaveBeenCalled();
  });

  it("queueNoRefereeAlerts_reservationTableUnreadable_keepsCallerTransaction", async () => {
    const execute = executeFor(state);
    const failing = fakeConnection({
      execute: async (sql: string, params?: unknown[]) => {
        if (sql.startsWith("SELECT match_id, alert_key FROM bg_referee_alerts")) throw new Error("ER_NO_SUCH_TABLE");
        return execute(sql, params);
      },
    });
    const candidate: NoRefereeCandidate = {
      matchId: 42,
      pairing: `${TEAM1}:${TEAM2}`,
      scheduled: true,
      phaseId: 0,
      bracket: "UPPER",
      roundNumber: 1,
    };

    await expect(queueNoRefereeAlerts(failing, [candidate])).resolves.toBeUndefined();
  });
});

describe("jeu du tournoi lu sous le verrou du match (revue sécurité #545)", () => {
  const REFEREE = 960;
  const refereeUser = {
    discord_verified_at: STAMP as string | null,
    discord_pseudo: "arbitre" as string | null,
    blizzard_sub: "sub" as string | null,
    overwatch_battletag: "Arbitre#1" as string | null,
    is_deleted: 0,
    is_admin: 0,
    platform_roles_json: JSON.stringify(["ARBITRE"]) as string | null,
  };
  const withoutBattlenet = { blizzard_sub: null, overwatch_battletag: null };

  it("lockLaunchMatch_contextQuery_readsGameFromTournamentWithoutLock", async () => {
    state.users[CASTER] = ELIGIBLE_CASTER;
    state.issued = [];
    await claimMatchCast(42, { id: CASTER, playerView: false }, true, OWN_STREAM);
    const context = state.issued.find((sql) => sql.includes("AS tournament_state") && !sql.includes("FROM bg_matches"));
    expect(context).toContain("t.game AS tournament_game");
    // Une seule lecture du tournoi pour tout le contexte (revue sécurité, cycle 3).
    expect(context?.match(/bg_tournaments/g)).toHaveLength(1);
    expect(context).toContain("t.start_visibility_at AS tournament_visible_at");
    expect(context).not.toMatch(/FOR UPDATE|LOCK IN SHARE MODE/);
    const lock = state.issued.find((sql) => sql.includes("FROM bg_matches m WHERE m.id = ?") && sql.includes("FOR UPDATE"));
    expect(lock).not.toMatch(/\bgame\b/);
  });

  it("claimMatchCast_overwatchLockedRowWithoutGame_refusesCasterWithoutBattlenet", async () => {
    state.users[CASTER] = { ...ELIGIBLE_CASTER, ...withoutBattlenet };
    await expect(claimMatchCast(42, { id: CASTER, playerView: false }, true, OWN_STREAM)).rejects.toThrow("CASTER_IDENTITY_REQUIRED");
    expect(state.match?.casters).toEqual([]);
  });

  it("claimMatchCast_unreadableGame_fallsBackToOverwatchRule", async () => {
    state.match = matchState({ tournament_game: null });
    state.users[CASTER] = { ...ELIGIBLE_CASTER, ...withoutBattlenet };
    await expect(claimMatchCast(42, { id: CASTER, playerView: false }, true, OWN_STREAM)).rejects.toThrow("CASTER_IDENTITY_REQUIRED");
  });

  it("takeMatchReferee_overwatchWithoutBattlenet_refusesReferee", async () => {
    state.users[REFEREE] = { ...refereeUser, ...withoutBattlenet };
    await expect(takeMatchReferee(42, { id: REFEREE, playerView: false })).rejects.toThrow("REFEREE_IDENTITY_REQUIRED");
    expect(state.match?.referee_user_id).toBeNull();
  });

  it("takeMatchReferee_marvelRivalsWithoutBattlenet_setsReferee", async () => {
    state.match = matchState({ tournament_game: "MR", game: "MR" });
    state.users[REFEREE] = { ...refereeUser, ...withoutBattlenet };
    await takeMatchReferee(42, { id: REFEREE, playerView: false });
    expect(state.match?.referee_user_id).toBe(REFEREE);
  });

  it("takeMatchReferee_marvelRivalsWithoutDiscord_refusesWithDiscordCode", async () => {
    state.match = matchState({ tournament_game: "MR", game: "MR" });
    state.users[REFEREE] = { ...refereeUser, ...withoutBattlenet, discord_verified_at: null };
    await expect(takeMatchReferee(42, { id: REFEREE, playerView: false })).rejects.toThrow("REFEREE_DISCORD_REQUIRED");
    expect(state.match?.referee_user_id).toBeNull();
  });

  it("assignMatchReferee_overwatchWithoutBattlenet_refuses", async () => {
    state.users[REFEREE] = { ...refereeUser, ...withoutBattlenet };
    await expect(assignMatchReferee(42, 1, REFEREE)).rejects.toThrow("REFEREE_IDENTITY_REQUIRED");
    expect(state.match?.referee_user_id).toBeNull();
  });

  it("setMatchReady_overwatchRefereeLostBattlenet_launchDoesNotWaitForReferee", async () => {
    state.match = matchState({ referee_user_id: REFEREE, team1_ready_at: STAMP });
    state.users[REFEREE] = { ...refereeUser, ...withoutBattlenet };
    await expect(setMatchReady(42, 3, true, ACCOUNT_SESSION)).resolves.toEqual({ launched: true });
  });

  it("setMatchReady_marvelRivalsRefereeDiscordOnly_launchWaitsForReferee", async () => {
    state.match = matchState({ tournament_game: "MR", game: "MR", referee_user_id: REFEREE, team1_ready_at: STAMP });
    state.users[REFEREE] = { ...refereeUser, ...withoutBattlenet };
    await expect(setMatchReady(42, 3, true, ACCOUNT_SESSION)).resolves.toEqual({ launched: false });
  });

  it("setMatchReady_marvelRivalsCasterDiscordOnly_readyAccepted", async () => {
    state.match = matchState({ tournament_game: "MR", game: "MR", caster_user_id: CASTER });
    state.users[CASTER] = { ...ELIGIBLE_CASTER, ...withoutBattlenet };
    await setMatchReady(42, CASTER, true, ACCOUNT_SESSION);
    expect(state.match?.casters.map((caster) => caster.ready_at)).toEqual([STAMP]);
  });
});

describe("setMatchReady — vue joueur (ADMIN_ROLE_IMPERSONATION.md)", () => {
  it("setMatchReady_casterInPlayerView_refusesNotMatchParty", async () => {
    state.match = matchState({ team2_ready_at: STAMP, caster_user_id: CASTER });
    state.users[CASTER] = ELIGIBLE_CASTER;

    await expect(setMatchReady(42, CASTER, true, { playerView: true })).rejects.toThrow("NOT_MATCH_PARTY");
    expect(casterReadyOf(state)).toBeNull();
  });

  it("setMatchReady_designatedRefereeInPlayerView_refusesNotMatchParty", async () => {
    const referee = 950;
    state.match = matchState({ referee_user_id: referee, team1_ready_at: STAMP });
    state.users[referee] = {
      discord_verified_at: STAMP,
      discord_pseudo: "arbitre",
      blizzard_sub: "sub",
      overwatch_battletag: "Arbitre#1",
      is_deleted: 0,
      is_admin: 0,
      platform_roles_json: JSON.stringify(["ARBITRE"]),
    };

    await expect(setMatchReady(42, referee, true, { playerView: true })).rejects.toThrow("NOT_MATCH_PARTY");
    expect(state.match?.referee_ready_at ?? null).toBeNull();
  });

  it("setMatchReady_casterImpersonatingCaster_keepsCasterReady", async () => {
    state.match = matchState({ team2_ready_at: STAMP, caster_user_id: CASTER });
    state.users[CASTER] = ELIGIBLE_CASTER;

    await setMatchReady(42, CASTER, true, { playerView: true, roles: ["CASTER"] });

    expect(casterReadyOf(state)).toBe(STAMP);
  });

  it("setMatchReady_casterImpersonatingProd_refusesNotMatchParty", async () => {
    state.match = matchState({ team2_ready_at: STAMP, caster_user_id: CASTER });
    state.users[CASTER] = ELIGIBLE_CASTER;

    await expect(setMatchReady(42, CASTER, true, { playerView: true, roles: ["PROD"] })).rejects.toThrow("NOT_MATCH_PARTY");
  });

  it("setMatchReady_designatedRefereeImpersonatingCaster_refusesNotMatchParty", async () => {
    const referee = 950;
    state.match = matchState({ referee_user_id: referee, team1_ready_at: STAMP });
    state.users[referee] = {
      discord_verified_at: STAMP,
      discord_pseudo: "arbitre",
      blizzard_sub: "sub",
      overwatch_battletag: "Arbitre#1",
      is_deleted: 0,
      is_admin: 1,
      platform_roles_json: JSON.stringify(["ADMIN"]),
    };

    await expect(setMatchReady(42, referee, true, { playerView: true, roles: ["CASTER"] })).rejects.toThrow(
      "NOT_MATCH_PARTY",
    );
  });

  it("setMatchReady_captainInPlayerView_keepsTeamReady", async () => {
    await expect(setMatchReady(42, 1, true, { playerView: true })).resolves.toEqual({ launched: false });
    expect(state.match?.team1_ready_at).toBe(STAMP);
  });
});

describe("cast et arbitrage — vue joueur (ADMIN_ROLE_IMPERSONATION.md)", () => {
  const inPlayerView = (id: number) => ({ id, playerView: true });
  const REFEREE = 950;

  it("claimMatchCast_playerViewActor_throwsPlayerViewActive", async () => {
    state.users[CASTER] = ELIGIBLE_CASTER;

    await expect(
      claimMatchCast(42, inPlayerView(CASTER), true, { liveUrl: "https://twitch.tv/voix" }),
    ).rejects.toThrow("PLAYER_VIEW_ACTIVE");
    expect(state.match?.casters).toEqual([]);
    expect(getDatabase).not.toHaveBeenCalled();
  });

  it("setCastSettings_playerViewActor_throwsPlayerViewActive", async () => {
    await expect(setCastSettings(42, inPlayerView(CASTER), true, { trigger: "AUTO" })).rejects.toThrow("PLAYER_VIEW_ACTIVE");
    expect(getDatabase).not.toHaveBeenCalled();
  });

  it("releaseMatchCast_playerViewActor_throwsPlayerViewActive", async () => {
    state.match = matchState({ caster_user_id: CASTER });

    await expect(releaseMatchCast(42, inPlayerView(CASTER), false)).rejects.toThrow("PLAYER_VIEW_ACTIVE");
    expect(state.match?.casters.map((caster) => caster.user_id)).toEqual([CASTER]);
  });

  it("takeMatchReferee_playerViewActor_throwsPlayerViewActive", async () => {
    await expect(takeMatchReferee(42, inPlayerView(REFEREE))).rejects.toThrow("PLAYER_VIEW_ACTIVE");
    expect(state.match?.referee_user_id ?? null).toBeNull();
  });

  it("releaseMatchReferee_playerViewActor_throwsPlayerViewActive", async () => {
    state.match = matchState({ referee_user_id: REFEREE });

    await expect(releaseMatchReferee(42, inPlayerView(REFEREE), false)).rejects.toThrow("PLAYER_VIEW_ACTIVE");
    expect(state.match?.referee_user_id).toBe(REFEREE);
    expect(queueRefereeChange).not.toHaveBeenCalled();
  });

  it("takeMatchReferee_impersonatingCaster_throwsPlayerViewActive", async () => {
    await expect(takeMatchReferee(42, { id: REFEREE, playerView: true, roles: ["CASTER"] })).rejects.toThrow(
      "PLAYER_VIEW_ACTIVE",
    );
    expect(state.match?.referee_user_id ?? null).toBeNull();
  });

  it("setMatchReady_refereeCasterImpersonatingCaster_setsCasterReadyOnly", async () => {
    // Arbitre désigné qui caste aussi, session réduite au seul rôle CASTER : son
    // « Prêt » de caster ne déclare pas l'arbitre, et le match ne part pas.
    state.users[REFEREE] = { ...ELIGIBLE_CASTER, is_admin: 1, platform_roles_json: null };
    state.match = matchState({ referee_user_id: REFEREE, caster_user_id: REFEREE, team1_ready_at: STAMP, team2_ready_at: STAMP });

    await setMatchReady(42, REFEREE, true, { playerView: true, roles: ["CASTER"] });

    expect(casterReadyOf(state)).toBe(STAMP);
    expect(state.match?.referee_ready_at ?? null).toBeNull();
    expect(state.match?.launched_at ?? null).toBeNull();
  });

  it("setMatchReady_refereeCasterImpersonatingCasterWithdrawsReady_keepsRefereeReady", async () => {
    state.users[REFEREE] = { ...ELIGIBLE_CASTER, is_admin: 1, platform_roles_json: null };
    state.match = matchState({ referee_user_id: REFEREE, referee_ready_at: STAMP, caster_user_id: REFEREE, caster_ready_at: STAMP });

    await setMatchReady(42, REFEREE, false, { playerView: true, roles: ["CASTER"] });

    expect(casterReadyOf(state)).toBeNull();
    expect(state.match?.referee_ready_at).toBe(STAMP);
  });

  it("setMatchReady_refereeCasterImpersonatingCasterAndArbitre_setsBothReadies", async () => {
    state.users[REFEREE] = { ...ELIGIBLE_CASTER, is_admin: 1, platform_roles_json: null };
    state.match = matchState({ referee_user_id: REFEREE, caster_user_id: REFEREE, team1_ready_at: STAMP, team2_ready_at: STAMP });

    await setMatchReady(42, REFEREE, true, { playerView: true, roles: ["CASTER", "ARBITRE"] });

    expect(casterReadyOf(state)).toBe(STAMP);
    expect(state.match?.referee_ready_at).toBe(STAMP);
  });

  it("releaseMatchCast_impersonatingArbitre_isNotRefusedForPlayerView", async () => {
    state.match = matchState({ caster_user_id: CASTER });

    await expect(releaseMatchCast(42, { id: CASTER, playerView: true, roles: ["ARBITRE"] }, false)).resolves.not.toThrow();
    expect(state.match?.casters).toEqual([]);
  });
});

/**
 * La prod qui ne peut plus l'être quitte sa place avant tout lancement
 * (`releaseUnfitProd`, `docs/features/MATCH_PROD.md`) : compte suspendu ou
 * effacé, rôle perdu, devenue joueuse — jamais sur un match déjà lancé.
 */
describe("prod retirée d'office avant le lancement", () => {
  const PROD = 77;
  const FIT = { is_deleted: 0, holds_prod: 1, suspended: 0 };
  const prodClear = (sql: string) => sql.startsWith("UPDATE bg_matches SET prod_user_id = NULL");

  it("maintainMatchLaunches_prodSuspended_releasesUnavailable", async () => {
    state.match = matchState({ prod_user_id: PROD });
    state.prodAccounts = { [PROD]: { ...FIT, suspended: 1 } };
    const connection = connectionFor(state);
    const report = { castCrewReleased: false };

    await maintainMatchLaunches(connection, 7, report);

    expect(queueProdChange).toHaveBeenCalledWith(connection, {
      matchId: 42,
      log: "UNAVAILABLE",
      notices: [{ userId: PROD, kind: "UNAVAILABLE" }],
      pairing: PAIRING,
    });
    expect(report.castCrewReleased).toBe(true);
  });

  it("maintainMatchLaunches_prodDeleted_logsAccountDeletionWithoutNotice", async () => {
    state.match = matchState({ prod_user_id: PROD });
    state.prodAccounts = { [PROD]: { ...FIT, is_deleted: 1 } };
    const connection = connectionFor(state);

    await maintainMatchLaunches(connection, 7);

    expect(queueProdChange).toHaveBeenCalledWith(connection, {
      matchId: 42,
      log: "ACCOUNT_DELETION",
      notices: [],
      pairing: PAIRING,
    });
  });

  it("maintainMatchLaunches_prodSuspended_readsSuspensionLockedAfterAccount", async () => {
    // La sous-requête EXISTS d'une lecture verrouillée lirait l'instantané : la suspension se relit à part, verrouillée.
    state.issued = [];
    state.match = matchState({ prod_user_id: PROD });
    state.suspendedUsers = [PROD];

    await maintainMatchLaunches(connectionFor(state), 7);

    const accountRead = state.issued.findIndex((sql) => sql.includes("AS holds_prod"));
    const suspensionRead = state.issued.findIndex((sql) => sql.includes("FROM bg_account_suspensions"));
    expect(state.issued[accountRead]).not.toContain("EXISTS");
    expect(state.issued[accountRead]).toMatch(/LOCK IN SHARE MODE$/);
    expect(suspensionRead).toBeGreaterThan(accountRead);
    expect(state.issued[suspensionRead]).toMatch(/LOCK IN SHARE MODE$/);
    expect(jest.mocked(queueProdChange).mock.calls[0]?.[1].log).toBe("UNAVAILABLE");
  });

  it("setMatchReady_prodSuspended_plainReadUsesSnapshotSuspension", async () => {
    state.issued = [];
    state.match = matchState({ prod_user_id: PROD });
    state.prodAccounts = { [PROD]: { ...FIT, suspended: 1 } };

    await setMatchReady(42, 1, true, ACCOUNT_SESSION);

    const accountRead = state.issued.find((sql) => sql.includes("AS holds_prod"));
    expect(accountRead).toContain("AS suspended");
    expect(accountRead).not.toContain("LOCK IN SHARE MODE");
    expect(jest.mocked(queueProdChange).mock.calls[0]?.[1].log).toBe("UNAVAILABLE");
  });

  it("maintainMatchLaunches_prodMatch_lockTakenBeforeSingleAccountRead", async () => {
    state.issued = [];
    state.match = matchState({ prod_user_id: PROD });

    await maintainMatchLaunches(connectionFor(state), 7);

    const lock = state.issued.findIndex((sql) => sql.includes("FOR UPDATE"));
    const accountReads = state.issued.filter((sql) => sql.includes("AS holds_prod"));
    expect(accountReads).toHaveLength(1);
    expect(state.issued.findIndex((sql) => sql.includes("AS holds_prod"))).toBeGreaterThan(lock);
  });

  it("maintainMatchLaunches_repairedWithCasterAndProd_sharedLockedPartyRead", async () => {
    state.issued = [];
    state.match = matchState({ launch_pairing: null, prod_user_id: PROD, caster_user_id: CASTER });

    await maintainMatchLaunches(connectionFor(state), 7);

    const memberReads = state.issued.filter((sql) => sql.startsWith("SELECT DISTINCT tm.user_id"));
    expect(memberReads).toHaveLength(1);
    expect(memberReads[0]).toMatch(/LOCK IN SHARE MODE$/);
  });

  it("maintainMatchLaunches_prodLostRole_releasesIneligible", async () => {
    state.match = matchState({ prod_user_id: PROD });
    state.prodAccounts = { [PROD]: { ...FIT, holds_prod: 0 } };

    await maintainMatchLaunches(connectionFor(state), 7);

    expect(state.writes.some(prodClear)).toBe(true);
    expect(jest.mocked(queueProdChange).mock.calls[0]?.[1].notices).toEqual([{ userId: PROD, kind: "INELIGIBLE" }]);
  });

  it("maintainMatchLaunches_unchangedPairingWithProd_oneBatchedPartyRead", async () => {
    state.issued = [];
    state.match = matchState({ prod_user_id: PROD });

    await maintainMatchLaunches(connectionFor(state), 7);

    const soloReads = state.issued.filter((sql) => sql.startsWith("SELECT solo_user_id AS user_id, id AS team_id"));
    const memberReads = state.issued.filter((sql) => sql.startsWith("SELECT DISTINCT tm.user_id, tm.team_id"));
    expect(soloReads).toHaveLength(1);
    expect(memberReads).toHaveLength(1);
    expect(soloReads[0]).toMatch(/LOCK IN SHARE MODE$/);
  });

  it("maintainMatchLaunches_prodAlreadyIneligible_noPartyRead", async () => {
    state.issued = [];
    state.match = matchState({ prod_user_id: PROD });
    state.prodAccounts = { [PROD]: { ...FIT, holds_prod: 0 } };

    await maintainMatchLaunches(connectionFor(state), 7);

    expect(state.issued.some((sql) => sql.startsWith("SELECT DISTINCT tm.user_id"))).toBe(false);
  });

  it("maintainMatchLaunches_prodRead_currentLockedRead", async () => {
    state.issued = [];
    state.match = matchState({ prod_user_id: PROD });

    await maintainMatchLaunches(connectionFor(state), 7);

    const accountRead = state.issued.find((sql) => sql.includes("AS holds_prod"));
    const memberRead = state.issued.find((sql) => sql.startsWith("SELECT DISTINCT tm.user_id"));
    expect(accountRead).toMatch(/LOCK IN SHARE MODE$/);
    expect(memberRead).toMatch(/LOCK IN SHARE MODE$/);
  });

  it("maintainMatchLaunches_prodReleasedWithLaunch_clearedBeforeLaunchedAt", async () => {
    state.issued = [];
    state.match = matchState({ prod_user_id: PROD, team1_ready_at: STAMP, team2_ready_at: STAMP });
    state.prodAccounts = { [PROD]: { ...FIT, holds_prod: 0 } };

    await maintainMatchLaunches(connectionFor(state), 7);

    const cleared = state.issued.findIndex(prodClear);
    const launched = state.issued.findIndex((sql) => sql.includes("SET launched_at = NOW()"));
    expect(cleared).toBeGreaterThanOrEqual(0);
    expect(launched).toBeGreaterThan(cleared);
  });

  it("maintainMatchLaunches_prodOnlyReleaseLobbyOpen_countsAsChange", async () => {
    state.match = matchState({ prod_user_id: PROD, lobby_opened_at: new Date().toISOString() });
    state.prodAccounts = { [PROD]: { ...FIT, suspended: 1 } };

    await expect(maintainMatchLaunches(connectionFor(state), 7)).resolves.toBe(1);
    expect(state.match?.launched_at).toBeNull();
  });

  it("forceLaunchMatch_prodPlays_releasedBeforeLaunch", async () => {
    state.issued = [];
    state.memberships.push({ userId: PROD, teamId: TEAM2, roles: ["TANK"] });
    state.match = matchState({ prod_user_id: PROD });

    await forceLaunchMatch(42);

    expect(jest.mocked(queueProdChange).mock.calls[0]?.[1].log).toBe("JOINED_TEAM");
    const cleared = state.issued.findIndex(prodClear);
    expect(state.issued.findIndex((sql) => sql.includes("SET launched_at = NOW()"))).toBeGreaterThan(cleared);
  });

  it("setMatchReady_prodLostRole_releasedPlainRead", async () => {
    state.issued = [];
    state.match = matchState({ prod_user_id: PROD });
    state.prodAccounts = { [PROD]: { ...FIT, holds_prod: 0 } };

    await setMatchReady(42, 1, true, ACCOUNT_SESSION);

    expect(jest.mocked(queueProdChange).mock.calls[0]?.[1].log).toBe("INELIGIBLE");
    expect(state.issued.find((sql) => sql.includes("AS holds_prod"))).not.toMatch(/LOCK IN SHARE MODE$/);
  });

  it("relaunchAfterRefereeWithdrawal_prodSuspended_releasedCurrentRead", async () => {
    state.issued = [];
    state.match = matchState({ prod_user_id: PROD, referee_user_id: null });
    state.prodAccounts = { [PROD]: { ...FIT, suspended: 1 } };

    await relaunchAfterRefereeWithdrawal(connectionFor(state), [42]);

    expect(jest.mocked(queueProdChange).mock.calls[0]?.[1].log).toBe("UNAVAILABLE");
    expect(state.issued.find((sql) => sql.includes("AS holds_prod"))).toMatch(/LOCK IN SHARE MODE$/);
  });

  it("relaunchAfterRefereeWithdrawal_launchedMatchUnfitProd_keepsProd", async () => {
    // Un direct en cours n'est pas coupé : la prod d'un match lancé reste.
    state.match = matchState({ prod_user_id: PROD, launched_at: STAMP });
    state.prodAccounts = { [PROD]: { ...FIT, suspended: 1 } };

    await relaunchAfterRefereeWithdrawal(connectionFor(state), [42]);

    expect(state.writes.some(prodClear)).toBe(false);
    expect(queueProdChange).not.toHaveBeenCalled();
  });
});
