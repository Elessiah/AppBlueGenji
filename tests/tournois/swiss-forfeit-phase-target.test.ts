import { beforeEach, describe, expect, it, jest } from "@jest/globals";

/**
 * `forfeitSwissTeam` dans une phase : la réconciliation revient à
 * `reconcilePhases` (l'appelant), seule à connaître la cible de qualifiées.
 * L'abandon n'y clôt donc ni la phase ni le tournoi, et ne pose aucune ronde.
 * Dans un tournoi simple, il réconcilie lui-même.
 */

jest.mock("@/lib/server/tournaments/repository");
jest.mock("@/lib/server/tournaments/match-maps");
jest.mock("@/lib/server/tournaments/departed-notices");

import { forfeitSwissTeam } from "@/lib/server/tournaments/swiss";
import { createMatch, finishTournament, forfeitMatchScores } from "@/lib/server/tournaments/repository";
import { type SqlQuery, fakeConnection } from "../helpers/sql-double";

const PHASE_ID = 22;

let sqls: string[] = [];
/** Porteur de la ronde suisse : la phase visée, ou le tournoi simple. */
let scopeFormat = "SWISS";
let scopeState = "RUNNING";
/** Format de la ligne `bg_tournaments` : `MULTI` dès que l'abandon vise une phase. */
let tournamentFormat = "MULTI";
let standingStatus: string | null = "ACTIVE";

const swissRow = (format: string) => ({
  format,
  state: scopeState,
  swiss_total_rounds: 3,
  swiss_current_round: 2,
  swiss_points_win: 3,
  swiss_points_draw: 1,
  swiss_points_loss: 0,
  swiss_points_bye: 3,
  swiss_tiebreakers_json: null,
});

const execute = jest.fn<SqlQuery>(async (sql) => {
  const text = sql.replace(/\s+/g, " ").trim();
  sqls.push(text);
  if (text.includes("FROM bg_tournament_phases WHERE id = ?")) return [[swissRow(scopeFormat)], []];
  if (text.includes("FROM bg_tournaments WHERE id = ?")) return [[swissRow(tournamentFormat)], []];
  if (text.startsWith("SELECT status FROM bg_swiss_standings")) {
    return [standingStatus === null ? [] : [{ status: standingStatus }], []];
  }
  if (text.startsWith("SELECT id, team1_id, team2_id FROM bg_matches")) {
    return [[{ id: 900, team1_id: 3, team2_id: 4 }], []];
  }
  if (text.startsWith("SELECT")) return [[], []];
  return [{ affectedRows: 1 }, []];
});
const connection = fakeConnection({ execute });

const FORFEIT_WRITE = "UPDATE bg_swiss_standings SET status = 'FORFEIT'";
const isWrite = (sql: string) => /^(UPDATE|INSERT|DELETE)/.test(sql);

/** Le classement a-t-il été relu pour un rejeu, une fois l'abandon écrit ? */
function replayedAfterForfeit(): boolean {
  const forfeitAt = sqls.findIndex((sql) => sql.startsWith(FORFEIT_WRITE));
  expect(forfeitAt).toBeGreaterThan(-1);
  return sqls.slice(forfeitAt + 1).some((sql) => sql.includes("FROM bg_swiss_standings"));
}

beforeEach(() => {
  jest.clearAllMocks();
  sqls = [];
  scopeFormat = "SWISS";
  scopeState = "RUNNING";
  tournamentFormat = "MULTI";
  standingStatus = "ACTIVE";
  jest.mocked(forfeitMatchScores).mockResolvedValue({ team1Score: 0, team2Score: 3 });
});

describe("forfeitSwissTeam — cible de la réconciliation", () => {
  it("dans une phase, s'arrête au statut FORFEIT sans clore ni reposer de ronde", async () => {
    await forfeitSwissTeam(5, 3, connection, PHASE_ID);

    expect(sqls[0]).toContain("FROM bg_tournament_phases WHERE id = ?");
    expect(sqls.filter(isWrite).at(-1)).toContain(FORFEIT_WRITE);
    expect(replayedAfterForfeit()).toBe(false);
    expect(finishTournament).not.toHaveBeenCalled();
    expect(createMatch).not.toHaveBeenCalled();
    // Le match ouvert est bien résolu en faveur de l'adversaire.
    expect(sqls.some((sql) => sql.startsWith("UPDATE bg_matches SET status = 'COMPLETED'"))).toBe(true);
  });

  it("dans un tournoi simple, réconcilie lui-même après l'abandon", async () => {
    tournamentFormat = "SWISS";
    await forfeitSwissTeam(5, 3, connection);

    expect(replayedAfterForfeit()).toBe(true);
  });

  it("refuse toujours une équipe déjà sortie, phase ou non", async () => {
    tournamentFormat = "SWISS";
    standingStatus = "FORFEIT";
    await expect(forfeitSwissTeam(5, 3, connection, PHASE_ID)).rejects.toThrow("TEAM_ALREADY_OUT");
    await expect(forfeitSwissTeam(5, 3, connection)).rejects.toThrow("TEAM_ALREADY_OUT");
    expect(sqls.some(isWrite)).toBe(false);
  });

  it("refuse une phase qui n'est pas en Ronde suisse ou pas en cours", async () => {
    scopeFormat = "SINGLE";
    await expect(forfeitSwissTeam(5, 3, connection, PHASE_ID)).rejects.toThrow("NOT_SWISS");
    scopeFormat = "SWISS";
    scopeState = "FINISHED";
    await expect(forfeitSwissTeam(5, 3, connection, PHASE_ID)).rejects.toThrow("TOURNAMENT_NOT_RUNNING");
  });
});
