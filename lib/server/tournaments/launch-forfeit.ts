/**
 * Forfait à l'échéance du lancement : un match en lancement dont le délai
 * (`LAUNCH_AUTO_DELAY_MINUTES`) est écoulé ne part pas tant qu'une de ses
 * engagées — équipe, ou joueur d'un tournoi individuel — n'a pas donné son
 * « Prêt » (`maintainMatchLaunches`) ; celle qui ne l'a pas donné perd ici par
 * forfait, les deux absentes par double forfait. Les casters et l'arbitre ne
 * comptent pas : sans eux, le match part à l'échéance comme avant.
 *
 * Le forfait suit la chaîne d'un forfait d'arbitrage
 * (`forfeitUnreadyLaunchesPublic`, `./index`, un lot par tournoi) : réconciliations, clôture,
 * plateau publié. Un balayage périodique le prononce, si bien qu'il tombe même
 * quand personne n'a la page ouverte.
 *
 * Voir `docs/features/LAUNCH_FORFEIT.md`.
 */
import type { PoolConnection, RowDataPacket } from "mysql2/promise";
import { getDatabase } from "@/lib/server/database";
import { failureReason } from "@/lib/server/failure-reason";
import { NamedLockUnavailableError, withNamedLock } from "@/lib/server/named-lock";
import { startPeriodicClock } from "@/lib/server/periodic-clock";
import { toIso } from "@/lib/server/serialization";
import {
  LAUNCH_AUTO_DELAY_MINUTES,
  isAutoLaunchDue,
  launchPairingKey,
  launchReadiness,
  matchLaunchPhase,
  unreadyTeamsAtDeadline,
  type UnreadyTeams,
} from "@/lib/shared/match-launch";
import { nullableId } from "@/lib/shared/nullable-id";
import type { MatchStatus } from "@/lib/shared/types";
import { adminResolveMatch } from "./admin";
import { markLaunchForfeit } from "./bot-logs";
import { isReplayableContention } from "./deadlock-retry";
import { lockTournamentRow } from "./registration";

/** Verrou nommé du balayage : un seul processus à la fois. */
export const LAUNCH_FORFEITS_LOCK = "bg_launch_forfeits";

/** Pas du balayage : le forfait tombe au plus une demi-minute après l'échéance. */
const SWEEP_TICK_MS = 30 * 1000;
const FIRST_SWEEP_DELAY_MS = 60 * 1000;
/** Plafond de forfaits par passage : le reste attend le passage suivant. */
const SWEEP_MAX_FORFEITS = 50;
/**
 * Mise à l'écart d'un match dont le forfait a échoué : il n'est plus retenté
 * avant ce délai, ne prend plus de place dans le relevé, et son échec ne se
 * journalise qu'une fois par mise à l'écart. Le staff garde la main (forcer
 * le lancement, forfait manuel).
 */
export const FAILED_FORFEIT_PARK_MS = 10 * 60 * 1000;

const PARKED_KEY = Symbol.for("bluegenji.launchForfeit.parked");

/** Matchs écartés → fin de la mise à l'écart (ms), par processus. */
function parkedUntil(): Map<number, number> {
  const holder = globalThis as typeof globalThis & { [PARKED_KEY]?: Map<number, number> };
  holder[PARKED_KEY] ??= new Map();
  return holder[PARKED_KEY];
}

function parkedIds(now: number): number[] {
  const parked = parkedUntil();
  for (const [id, until] of parked) if (until <= now) parked.delete(id);
  return [...parked.keys()];
}

/**
 * Candidats au forfait, pré-tri SQL que la règle pure rejuge sous verrou :
 * tournoi en cours à phase de lancement, match jouable non lancé, lancement
 * ouvert pour **l'appariement courant** depuis plus que le délai, et au moins
 * une engagée (non fantôme) sans « Prêt ».
 */
function dueForfeitSql(skipCount: number): string {
  const skip = skipCount === 0 ? "" : `AND m.id NOT IN (${Array.from({ length: skipCount }, () => "?").join(", ")})`;
  return `
  SELECT m.id, m.tournament_id
    FROM bg_matches m
    JOIN bg_tournaments t ON t.id = m.tournament_id
    LEFT JOIN bg_teams t1 ON t1.id = m.team1_id
    LEFT JOIN bg_teams t2 ON t2.id = m.team2_id
   WHERE t.state = 'RUNNING' AND t.match_launch_phase = 1
     AND m.status = 'READY' AND m.is_bye = 0
     AND m.team1_id IS NOT NULL AND m.team2_id IS NOT NULL
     AND m.launched_at IS NULL
     AND m.launch_pairing <=> CONCAT(m.team1_id, ':', m.team2_id)
     AND (m.start_at IS NULL OR m.start_at <= NOW())
     AND (m.start_at IS NOT NULL OR t.referee_scheduling = 0)
     AND m.lobby_opened_at <= NOW() - INTERVAL ${LAUNCH_AUTO_DELAY_MINUTES} MINUTE
     AND ((m.team1_ready_at IS NULL AND COALESCE(t1.is_ghost, 0) = 0)
          OR (m.team2_ready_at IS NULL AND COALESCE(t2.is_ghost, 0) = 0))
     ${skip}
   ORDER BY m.lobby_opened_at, m.id
   LIMIT ${SWEEP_MAX_FORFEITS}`;
}

type CandidateRow = RowDataPacket & { id: number; tournament_id: number };

/** Ce que le forfait relit sous verrou. */
export type LaunchForfeitRow = RowDataPacket & {
  id: number;
  tournament_id: number;
  status: MatchStatus;
  is_bye: number;
  team1_id: number | null;
  team2_id: number | null;
  start_at: Date | string | null;
  launch_pairing: string | null;
  lobby_opened_at: Date | string | null;
  launched_at: Date | string | null;
  team1_ready_at: Date | string | null;
  team2_ready_at: Date | string | null;
  team1_is_ghost: number | null;
  team2_is_ghost: number | null;
  tournament_state: string | null;
  referee_scheduling: number | null;
  match_launch_phase: number | null;
  /**
   * L'échéance jugée par l'horloge de la base (`NOW()`, celle qui a posé
   * `lobby_opened_at`), quand la lecture la porte : un écart d'horloge entre
   * l'application et la base ne prononce jamais le forfait en avance.
   */
  deadline_passed?: number | null;
};

/**
 * La règle, sur une ligne relue : qui perd par forfait, ou `null` si rien
 * n'est dû (option éteinte, tournoi arrêté, match lancé, reprogrammé, rendu à
 * planifier, réapparié, délai pas écoulé, ou les deux engagées prêtes).
 */
export function launchForfeitVerdict(row: LaunchForfeitRow, now: number): UnreadyTeams | null {
  if (row.tournament_state !== "RUNNING" || Number(row.match_launch_phase ?? 0) !== 1) return null;
  if (Number(row.is_bye ?? 0) === 1) return null;
  const team1Id = nullableId(row.team1_id);
  const team2Id = nullableId(row.team2_id);
  // Un état posé pour un autre appariement ne vaut rien : l'entretien rouvre
  // le lancement de la paire actuelle, qui a droit à son propre délai.
  if (row.launch_pairing !== launchPairingKey(team1Id, team2Id)) return null;
  const phase = matchLaunchPhase(
    {
      status: row.status,
      team1Id,
      team2Id,
      startAt: toIso(row.start_at),
      launchedAt: toIso(row.launched_at),
      refereeScheduling: Number(row.referee_scheduling ?? 0) === 1,
      launchPhase: true,
    },
    now,
  );
  if (phase !== "LOBBY") return null;
  if (!isAutoLaunchDue(toIso(row.lobby_opened_at), now)) return null;
  if (row.deadline_passed !== undefined && Number(row.deadline_passed ?? 0) !== 1) return null;
  return unreadyTeamsAtDeadline(
    launchReadiness({
      team1ReadyAt: toIso(row.team1_ready_at),
      team2ReadyAt: toIso(row.team2_ready_at),
      team1IsGhost: Number(row.team1_is_ghost ?? 0) === 1,
      team2IsGhost: Number(row.team2_is_ghost ?? 0) === 1,
      casters: [],
    }),
  );
}

async function readForfeitRow(
  executor: Pick<PoolConnection, "execute">,
  matchId: number,
  tournamentId: number,
  locked: boolean,
): Promise<LaunchForfeitRow | null> {
  // Verrou de la seule ligne du match (requête sans jointure : MariaDB) ; le
  // tournoi et les fantômes se lisent à part — le tournoi est déjà verrouillé.
  const [rows] = await executor.execute<LaunchForfeitRow[]>(
    `SELECT id, tournament_id, status, is_bye, team1_id, team2_id, start_at, launch_pairing,
            lobby_opened_at, launched_at, team1_ready_at, team2_ready_at,
            (lobby_opened_at <= NOW() - INTERVAL ${LAUNCH_AUTO_DELAY_MINUTES} MINUTE) AS deadline_passed
       FROM bg_matches WHERE id = ? AND tournament_id = ? LIMIT 1${locked ? " FOR UPDATE" : ""}`,
    [matchId, tournamentId],
  );
  const row = rows[0];
  if (!row) return null;
  const [context] = await executor.execute<RowDataPacket[]>(
    `SELECT t.state AS tournament_state, t.referee_scheduling, t.match_launch_phase,
            (SELECT is_ghost FROM bg_teams WHERE id = ?) AS team1_is_ghost,
            (SELECT is_ghost FROM bg_teams WHERE id = ?) AS team2_is_ghost
       FROM bg_tournaments t WHERE t.id = ? LIMIT 1`,
    [nullableId(row.team1_id), nullableId(row.team2_id), tournamentId],
  );
  const tournament = context[0];
  if (!tournament) return null;
  return Object.assign(row, {
    tournament_state: tournament.tournament_state ?? null,
    referee_scheduling: tournament.referee_scheduling ?? 0,
    match_launch_phase: tournament.match_launch_phase ?? 0,
    team1_is_ghost: tournament.team1_is_ghost ?? null,
    team2_is_ghost: tournament.team2_is_ghost ?? null,
  });
}

/**
 * Le forfait est-il dû, **sans verrou** : écarte d'avance un forfait que le
 * verrou refuserait, sans lancer la chaîne (réconciliations, clôture) sur
 * tout le tournoi.
 */
export async function launchForfeitDue(tournamentId: number, matchId: number, now: number): Promise<boolean> {
  const row = await readForfeitRow(await getDatabase(), matchId, tournamentId, false);
  return row !== null && launchForfeitVerdict(row, now) !== null;
}

/**
 * Prononce le forfait, sur la transaction de l'appelant
 * (`forfeitUnreadyLaunchesPublic`, qui enchaîne réconciliations et clôture).
 * Verrou du tournoi **en première instruction**, puis de la ligne du match —
 * l'ordre inverse des gestes des joueurs (match, puis tournoi), comme le
 * forfait d'une date butoir : un interblocage se rejoue (`retryOnDeadlock`),
 * puis le match est écarté un temps (`forfeitLaunchesIfDue`). Ensuite :
 * un « Prêt » donné, un lancement forcé, un horaire déplacé ou un résultat
 * saisi entre le relevé et ce verrou annulent ou réduisent le forfait.
 *
 * @returns le forfait prononcé, `null` si rien n'était plus dû.
 */
export async function forfeitUnreadyLaunch(
  connection: PoolConnection,
  tournamentId: number,
  matchId: number,
  now: number,
): Promise<UnreadyTeams | null> {
  await lockTournamentRow(connection, tournamentId);
  const row = await readForfeitRow(connection, matchId, tournamentId, true);
  if (!row) return null;
  const verdict = launchForfeitVerdict(row, now);
  if (verdict === null) return null;
  const team1Id = Number(row.team1_id);
  const team2Id = Number(row.team2_id);
  await adminResolveMatch(
    connection,
    matchId,
    verdict === "BOTH" ? { doubleForfeit: true } : { forfeitTeamId: verdict === "TEAM1" ? team1Id : team2Id },
  );
  // L'ouverture du lancement s'efface : une rencontre rendue « à jouer » par un
  // retour en arrière (`./rollback`) repart d'un lancement neuf, avec son
  // propre délai, au lieu d'être forfaitée de nouveau au balayage suivant.
  await connection.execute(`UPDATE bg_matches SET lobby_opened_at = NULL WHERE id = ?`, [matchId]);
  markLaunchForfeit(connection, matchId);
  return verdict;
}

/**
 * Un passage : relève les matchs dus et prononce leurs forfaits, **un lot par
 * tournoi** (`forfeitLaunchesIfDue`). Idempotent (tout se rejuge sous verrou),
 * un seul processus à la fois (verrou nommé pris sans attendre). Rend le
 * nombre de forfaits prononcés.
 */
export async function sweepLaunchForfeits(now: () => number = Date.now): Promise<number> {
  const db = await getDatabase();
  let candidates: CandidateRow[] = [];
  try {
    candidates = await withNamedLock(db, LAUNCH_FORFEITS_LOCK, 0, async (connection) => {
      const skip = parkedIds(now());
      const [rows] = await connection.execute<CandidateRow[]>(dueForfeitSql(skip.length), skip);
      return rows;
    });
  } catch (error) {
    if (error instanceof NamedLockUnavailableError) return 0;
    throw error;
  }
  const byTournament = new Map<number, number[]>();
  for (const candidate of candidates) {
    const tournamentId = Number(candidate.tournament_id);
    byTournament.set(tournamentId, [...(byTournament.get(tournamentId) ?? []), Number(candidate.id)]);
  }
  let forfeited = 0;
  for (const [tournamentId, matchIds] of byTournament) {
    forfeited += (await forfeitLaunchesIfDue(tournamentId, matchIds, now())).size;
  }
  return forfeited;
}

/** Forfaits prononcés par un lot : match → engagée(s) forfaitée(s). */
export type LaunchForfeits = Map<number, UnreadyTeams>;

/**
 * Prononce, s'ils sont dus, les forfaits des matchs d'**un** tournoi, en une
 * transaction (`forfeitUnreadyLaunchesPublic` : un verrou du tournoi, une
 * réconciliation, une publication), sans jamais lever. Appelé par le balayage
 * et par la relève de la modale (`./match-launch-info`).
 *
 * - **Un seul lot en vol par tournoi** : un appel qui en trouve un en cours le
 *   rejoint (son verdict, jugé à l'heure du premier appel) au lieu de prendre
 *   une connexion de plus pour attendre le verrou du tournoi ; un match qu'il
 *   n'y trouve pas attend le passage suivant.
 * - **Échec du lot** : chaque match est repris seul, et celui qui échoue encore
 *   est écarté {@link FAILED_FORFEIT_PARK_MS}, son échec journalisé une fois.
 */
export async function forfeitLaunchesIfDue(
  tournamentId: number,
  matchIds: readonly number[],
  now: number,
): Promise<LaunchForfeits> {
  const parked = parkedUntil();
  const open = matchIds.filter((id) => (parked.get(id) ?? 0) <= now);
  if (open.length === 0) return new Map();
  const flights = inFlight();
  const pending = flights.get(tournamentId);
  if (pending) return pending;
  const flight = runTournamentForfeits(tournamentId, open, now).finally(() => flights.delete(tournamentId));
  flights.set(tournamentId, flight);
  return flight;
}

/** Le forfait d'un seul match (`forfeitLaunchesIfDue` sur un lot d'un). */
export async function forfeitLaunchIfDue(tournamentId: number, matchId: number, now: number): Promise<UnreadyTeams | null> {
  return (await forfeitLaunchesIfDue(tournamentId, [matchId], now)).get(matchId) ?? null;
}

const IN_FLIGHT_KEY = Symbol.for("bluegenji.launchForfeit.inFlight");

/** Lots en vol, par tournoi, dans ce processus. */
function inFlight(): Map<number, Promise<LaunchForfeits>> {
  const holder = globalThis as typeof globalThis & { [IN_FLIGHT_KEY]?: Map<number, Promise<LaunchForfeits>> };
  holder[IN_FLIGHT_KEY] ??= new Map();
  return holder[IN_FLIGHT_KEY];
}

function logForfeits(forfeits: LaunchForfeits): void {
  for (const [matchId, verdict] of forfeits) {
    console.info(
      `[launch-forfeit] match ${matchId} : ${verdict === "BOTH" ? "double forfait" : "forfait"}, « Prêt » manquant à l'échéance`,
    );
  }
}

/**
 * Taille d'une transaction de forfaits : un lot plus grand se découpe, dans le
 * même vol (une connexion à la fois), pour que le verrou du tournoi ne soit
 * jamais tenu au-delà de ce que tolère l'attente courte d'un geste de joueur
 * (`SHORT_LOCK_WAIT_SECONDS`).
 */
export const FORFEIT_CHUNK_SIZE = 10;

async function runTournamentForfeits(tournamentId: number, matchIds: readonly number[], now: number): Promise<LaunchForfeits> {
  const forfeits: LaunchForfeits = new Map();
  for (let start = 0; start < matchIds.length; start += FORFEIT_CHUNK_SIZE) {
    for (const [id, verdict] of await runForfeitChunk(tournamentId, matchIds.slice(start, start + FORFEIT_CHUNK_SIZE), now)) {
      forfeits.set(id, verdict);
    }
  }
  logForfeits(forfeits);
  return forfeits;
}

/** Une transaction de forfaits ; ne lève jamais. */
async function runForfeitChunk(tournamentId: number, matchIds: readonly number[], now: number): Promise<LaunchForfeits> {
  const parked = parkedUntil();
  const startedAt = Date.now();
  try {
    const { forfeitUnreadyLaunchesPublic } = await import("./index");
    const forfeits = await forfeitUnreadyLaunchesPublic(tournamentId, matchIds, now);
    for (const id of matchIds) parked.delete(id);
    return forfeits;
  } catch (error) {
    // Un lot d'un seul match : son échec est le sien. Une contention (déjà
    // rejouée par `retryOnDeadlock`) n'est la faute d'aucun match : reprendre
    // match par match sous la même contention ne ferait que la prolonger — le
    // lot entier est écarté, et retenté plus tard.
    if (matchIds.length === 1 || isReplayableContention(error, Date.now() - startedAt)) {
      for (const id of matchIds) parkFailed(id, now, error);
      return new Map();
    }
    // Échec propre à un match (résultat d'aval déjà saisi…) : le lot est défait
    // en entier, chaque match est repris seul pour que le fautif n'emporte pas les autres.
  }
  const forfeits: LaunchForfeits = new Map();
  for (const matchId of matchIds) {
    try {
      const { forfeitUnreadyLaunchesPublic } = await import("./index");
      const single = await forfeitUnreadyLaunchesPublic(tournamentId, [matchId], now);
      parked.delete(matchId);
      for (const [id, verdict] of single) forfeits.set(id, verdict);
    } catch (error) {
      parkFailed(matchId, now, error);
    }
  }
  return forfeits;
}

/** Écarte un match dont le forfait a échoué ; son échec se journalise une fois par mise à l'écart. */
function parkFailed(matchId: number, now: number, error: unknown): void {
  parkedUntil().set(matchId, now + FAILED_FORFEIT_PARK_MS);
  console.warn(
    `[launch-forfeit] match ${matchId} : forfait impossible (${failureReason(error)}), retenté dans ${FAILED_FORFEIT_PARK_MS / 60_000} min`,
  );
}

/** Oublie les mises à l'écart (tests). */
export function resetLaunchForfeitParking(): void {
  parkedUntil().clear();
}

/** Lance le balayage des forfaits de lancement (une fois par processus). */
export function startLaunchForfeitClock(): void {
  startPeriodicClock({
    key: "launch-forfeits",
    firstDelayMs: FIRST_SWEEP_DELAY_MS,
    tickMs: SWEEP_TICK_MS,
    run: () => sweepLaunchForfeits(),
    failureMessage: "[launch-forfeit] Balayage des forfaits de lancement impossible.",
  });
}
