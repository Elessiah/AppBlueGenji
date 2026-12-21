import { beforeEach, describe, expect, it, jest } from "@jest/globals";

jest.mock("@/lib/server/tournaments/lock-wait", () => ({
  withShortLockWait: <T>(_conn: unknown, run: () => Promise<T>) => run(),
}));
jest.mock("@/lib/server/tournaments/match-maps", () => ({ ALL_MAP_SOURCES: ["ALL"], clearMapSets: jest.fn() }));
jest.mock("@/lib/server/tournaments/repository", () => ({ loadTournamentMatchFormat: jest.fn() }));
jest.mock("@/lib/server/tournaments/rollback", () => ({ clearMatchResults: jest.fn(), deleteMatches: jest.fn() }));

import {
  cancelGroupForfeit,
  forfeitGroupTeam,
  groupPhaseOutcomeChanged,
  reconcileGroupPhase,
  startGroupPhase,
} from "@/lib/server/tournaments/groups";
import { loadTournamentMatchFormat } from "@/lib/server/tournaments/repository";
import { clearMatchResults, deleteMatches } from "@/lib/server/tournaments/rollback";
import { fakeConnection, type SqlQuery } from "../../../helpers/sql-double";

/**
 * Orchestration des poules (`docs/features/GROUP_STAGE.md`) sur une base tenue
 * en mémoire : le tirage, les barrages, l'abandon et son annulation, rejoués
 * par les vraies règles (`lib/shared/group-stage.ts`).
 */

type StoredMatch = {
  id: number;
  bracket: string;
  round_number: number;
  match_number: number;
  status: string;
  team1_id: number;
  team2_id: number;
  team1_score: number | null;
  team2_score: number | null;
  winner_team_id: number | null;
  forfeit_team_id: number | null;
  double_forfeit: number;
  team1_reported_at: Date | null;
  team2_reported_at: Date | null;
};

type SqlParams = (number | string | null)[];

type StoredTeam = {
  team_id: number;
  seed: number;
  group_index: number | null;
  status: string;
  forfeit_match_ids: string | null;
  rank: number | null;
  qualified: number;
};

const PHASE = { id: 5, group_count: 2, group_qualifiers: 2 };
const FT3 = { type: "FT" as const, value: 3, maxMaps: 4, drawsAllowed: true };

class World {
  matches: StoredMatch[] = [];
  teams: StoredTeam[];
  private nextId = 100;

  constructor(teamIds: readonly number[]) {
    this.teams = teamIds.map((team_id, index) => ({
      team_id,
      seed: index + 1,
      group_index: null,
      status: "ACTIVE",
      forfeit_match_ids: null,
      rank: null,
      qualified: 0,
    }));
  }

  readonly execute: SqlQuery = async (raw, params) => this.run(raw.replace(/\s+/g, " ").trim(), (params ?? []) as SqlParams);

  private run(sql: string, params: SqlParams): unknown {
    if (sql.startsWith("INSERT INTO bg_matches")) return this.insert(params);
    if (sql.startsWith("UPDATE bg_tournament_phase_teams SET group_index")) return this.draw(params);
    if (sql.startsWith("UPDATE bg_tournament_phase_teams SET forfeit_match_ids")) {
      this.team(Number(params[2])).forfeit_match_ids = params[0] as string | null;
      return [{}];
    }
    if (sql.startsWith("UPDATE bg_tournament_phase_teams SET status = 'FORFEIT'")) {
      this.team(Number(params[1])).status = "FORFEIT";
      return [{}];
    }
    if (sql.startsWith("UPDATE bg_tournament_phase_teams SET status = 'ACTIVE'")) {
      Object.assign(this.team(Number(params[1])), { status: "ACTIVE", forfeit_match_ids: null });
      return [{}];
    }
    if (sql.startsWith("UPDATE bg_matches SET status = 'COMPLETED'")) return this.forfeit(sql, params);
    if (sql.includes("FROM bg_tournament_phase_teams")) return [this.teams.map((row) => ({ ...row }))];
    // Lecture verrouillante : sans l'index imposé, une grosse phase ferait
    // verrouiller la table entière (`GROUP_STAGE.md` § Verrous).
    if (sql.includes("FROM bg_matches FORCE INDEX (idx_bg_matches_phase_round)")) return [this.matches.map((row) => ({ ...row }))];
    throw new Error(`requête inattendue : ${sql}`);
  }

  private insert(params: SqlParams): unknown {
    for (let at = 0; at < params.length; at += 7) {
      const [, , bracket, round, number, team1, team2] = params.slice(at, at + 7);
      this.matches.push({
        id: this.nextId++,
        bracket: String(bracket),
        round_number: Number(round),
        match_number: Number(number),
        status: "READY",
        team1_id: Number(team1),
        team2_id: Number(team2),
        team1_score: null,
        team2_score: null,
        winner_team_id: null,
        forfeit_team_id: null,
        double_forfeit: 0,
        team1_reported_at: null,
        team2_reported_at: null,
      });
    }
    return [{}];
  }

  private draw(params: SqlParams): unknown {
    for (let at = 0; at + 1 < params.length; at += 2) this.team(Number(params[at])).group_index = Number(params[at + 1]);
    return [{}];
  }

  private forfeit(sql: string, params: SqlParams): unknown {
    const [score1, score2, ...ids] = params;
    for (const match of this.matches.filter((row) => ids.includes(row.id))) {
      Object.assign(match, { status: "COMPLETED", team1_score: score1, team2_score: score2 });
      if (sql.includes("double_forfeit = 1")) match.double_forfeit = 1;
      else if (sql.includes("forfeit_team_id = team1_id")) {
        Object.assign(match, { forfeit_team_id: match.team1_id, winner_team_id: match.team2_id });
      } else Object.assign(match, { forfeit_team_id: match.team2_id, winner_team_id: match.team1_id });
    }
    return [{}];
  }

  team(id: number): StoredTeam {
    const found = this.teams.find((row) => row.team_id === id);
    if (!found) throw new Error(`équipe ${id} absente`);
    return found;
  }

  between(a: number, b: number, bracket = "UPPER"): StoredMatch {
    const found = this.matches.find(
      (row) => row.bracket === bracket && [row.team1_id, row.team2_id].includes(a) && [row.team1_id, row.team2_id].includes(b),
    );
    if (!found) throw new Error(`match ${a}-${b} absent`);
    return found;
  }

  /** Note `a` contre `b`, quel que soit le côté où le calendrier les a posées. */
  score(a: number, b: number, scoreA: number, scoreB: number, bracket = "UPPER"): void {
    const match = this.between(a, b, bracket);
    const flipped = match.team1_id === b;
    const winner = scoreA > scoreB ? a : b;
    Object.assign(match, {
      status: "COMPLETED",
      team1_score: flipped ? scoreB : scoreA,
      team2_score: flipped ? scoreA : scoreB,
      winner_team_id: scoreA === scoreB ? null : winner,
    });
  }

  get tiebreaks(): StoredMatch[] {
    return this.matches.filter((row) => row.bracket === "GROUP_TIEBREAK");
  }
}

let world: World;
const conn = () => fakeConnection({ execute: world.execute });
const reconcile = () => reconcileGroupPhase(conn(), 1, PHASE);

/** Poule A = 1, 4, 5, 8 ; poule B = 2, 3, 6, 7. */
async function launched(): Promise<void> {
  world = new World([1, 2, 3, 4, 5, 6, 7, 8]);
  await startGroupPhase(conn(), 1, PHASE, [1, 2, 3, 4, 5, 6, 7, 8]);
}

/** Poule B tranchée : 2, 3, 6, 7 dans l'ordre. */
function finishPoolB(): void {
  world.score(2, 3, 3, 0);
  world.score(2, 6, 3, 0);
  world.score(2, 7, 3, 0);
  world.score(3, 6, 3, 1);
  world.score(3, 7, 3, 1);
  world.score(6, 7, 3, 1);
}

/** Poule A : 1 et 4 finissent à égalité en tête (+5). */
function finishPoolAWithTie(): void {
  world.score(1, 4, 2, 2);
  world.score(1, 5, 3, 0);
  world.score(1, 8, 3, 1);
  world.score(4, 5, 3, 1);
  world.score(4, 8, 3, 0);
  world.score(5, 8, 3, 0);
}

beforeEach(async () => {
  jest.clearAllMocks();
  jest.mocked(loadTournamentMatchFormat).mockResolvedValue(FT3);
  jest.mocked(deleteMatches).mockImplementation(async (_conn, ids) => {
    world.matches = world.matches.filter((row) => !ids.includes(row.id));
  });
  jest.mocked(clearMatchResults).mockImplementation(async (_conn, ids) => {
    for (const match of world.matches.filter((row) => ids.includes(row.id))) {
      Object.assign(match, {
        status: "READY",
        team1_score: null,
        team2_score: null,
        winner_team_id: null,
        forfeit_team_id: null,
        double_forfeit: 0,
      });
    }
  });
  await launched();
});

describe("startGroupPhase", () => {
  it("fige le serpentin et crée tous les matchs, trois manches de deux par poule", () => {
    expect(world.teams.map((row) => row.group_index)).toEqual([0, 1, 1, 0, 0, 1, 1, 0]);
    expect(world.matches).toHaveLength(12);
    expect(new Set(world.matches.map((row) => row.round_number))).toEqual(new Set([1, 2, 3]));
    expect(world.matches.every((row) => row.status === "READY" && row.bracket === "UPPER")).toBe(true);
  });

  it("effectif impair : une poule de quatre et une de trois, où chacune se repose une fois", async () => {
    world = new World([1, 2, 3, 4, 5, 6, 7]);
    await startGroupPhase(conn(), 1, PHASE, [1, 2, 3, 4, 5, 6, 7]);
    // Quatre et trois équipes : 6 + 3 matchs.
    expect(world.matches).toHaveLength(9);
  });
});

describe("reconcileGroupPhase", () => {
  it("ne tranche ni ne crée rien tant que les poules se jouent", async () => {
    finishPoolB();
    await expect(reconcile()).resolves.toBeNull();
    expect(world.tiebreaks).toHaveLength(0);
  });

  it("crée le barrage dû, puis rend le classement croisé une fois joué", async () => {
    finishPoolB();
    finishPoolAWithTie();
    await expect(reconcile()).resolves.toBeNull();
    expect(world.tiebreaks.map((row) => [row.team1_id, row.team2_id].sort((a, b) => a - b))).toEqual([[1, 4]]);

    // Rejouée sans changement, elle n'en crée pas un second.
    await reconcile();
    expect(world.tiebreaks).toHaveLength(1);

    world.score(4, 1, 1, 0, "GROUP_TIEBREAK");
    const ranked = await reconcile();
    // 1A, 1B, 2A, 2B : la gagnante du barrage passe devant.
    expect(ranked?.filter((row) => row.qualified).map((row) => row.teamId)).toEqual([4, 2, 1, 3]);
    expect(ranked?.map((row) => row.rank)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
  });

  it("supprime le barrage qu'une correction rend sans objet", async () => {
    finishPoolB();
    finishPoolAWithTie();
    await reconcile();
    world.score(1, 4, 3, 0);
    const ranked = await reconcile();
    expect(world.tiebreaks).toHaveLength(0);
    expect(ranked?.[0].teamId).toBe(1);
  });

  it("n'efface jamais un barrage où un score est déjà posé", async () => {
    finishPoolB();
    finishPoolAWithTie();
    await reconcile();
    world.tiebreaks[0].team1_reported_at = new Date();
    world.score(1, 4, 3, 0);
    await reconcile();
    expect(world.tiebreaks).toHaveLength(1);
  });
});

describe("reconcileGroupPhase, tournoi terminé sur ses poules", () => {
  const reconcileFinished = () => reconcileGroupPhase(conn(), 1, PHASE, true);

  it("une correction qui crée une égalité se départage sans barrage", async () => {
    finishPoolB();
    finishPoolAWithTie();
    const ranked = await reconcileFinished();
    expect(world.tiebreaks).toHaveLength(0);
    expect(ranked).toHaveLength(8);
    // Confrontation directe, maps gagnées, puis ordre de départ (règle 9).
    expect(ranked?.filter((row) => row.qualified).map((row) => row.teamId)).toEqual([1, 2, 4, 3]);
  });

  it("garde l'issue d'un barrage joué", async () => {
    finishPoolB();
    finishPoolAWithTie();
    await reconcile();
    world.score(4, 1, 1, 0, "GROUP_TIEBREAK");
    const ranked = await reconcileFinished();
    expect(ranked?.[0].teamId).toBe(4);
    expect(world.tiebreaks).toHaveLength(1);
  });
});

describe("abandon en poules", () => {
  it("clôt ses matchs restants au score plein et garde les joués", async () => {
    world.score(1, 5, 3, 0);
    await forfeitGroupTeam(conn(), PHASE.id, 5);
    await reconcile();

    expect(world.between(1, 5)).toMatchObject({ forfeit_team_id: null, winner_team_id: 1 });
    for (const other of [4, 8]) {
      const match = world.between(5, other);
      expect(match).toMatchObject({ status: "COMPLETED", forfeit_team_id: 5, winner_team_id: other });
      expect([match.team1_score, match.team2_score].sort((a, b) => Number(a) - Number(b))).toEqual([0, 3]);
    }
    expect(JSON.parse(world.team(5).forfeit_match_ids ?? "[]")).toHaveLength(2);
  });

  it("deux abandons : leur rencontre est un double forfait", async () => {
    await forfeitGroupTeam(conn(), PHASE.id, 5);
    await forfeitGroupTeam(conn(), PHASE.id, 8);
    await reconcile();
    expect(world.between(5, 8)).toMatchObject({ double_forfeit: 1, winner_team_id: null });
  });

  it("retire le barrage de l'équipe partie, et ne la qualifie pas", async () => {
    finishPoolB();
    finishPoolAWithTie();
    await reconcile();
    await forfeitGroupTeam(conn(), PHASE.id, 1);
    const ranked = await reconcile();
    expect(world.tiebreaks).toHaveLength(0);
    expect(ranked?.find((row) => row.teamId === 1)).toMatchObject({ qualified: false });
    expect(ranked?.[0].teamId).toBe(4);
  });

  it("après un barrage joué, l'équipe partie reste dernière et le barrage aussi", async () => {
    finishPoolB();
    finishPoolAWithTie();
    await reconcile();
    world.score(1, 4, 1, 0, "GROUP_TIEBREAK");
    await forfeitGroupTeam(conn(), PHASE.id, 1);
    const ranked = await reconcile();
    expect(ranked?.find((row) => row.teamId === 1)).toMatchObject({ qualified: false });
  });

  it.each([
    [99, "TEAM_NOT_IN_TOURNAMENT"],
    [5, "TEAM_ALREADY_OUT"],
  ])("refuse l'équipe %i : %s", async (teamId, code) => {
    await forfeitGroupTeam(conn(), PHASE.id, 5);
    await expect(forfeitGroupTeam(conn(), PHASE.id, teamId)).rejects.toThrow(code);
  });
});

describe("cancelGroupForfeit", () => {
  it("rouvre les seuls matchs que l'abandon a clos", async () => {
    world.score(1, 5, 3, 0);
    await forfeitGroupTeam(conn(), PHASE.id, 5);
    await reconcile();
    await cancelGroupForfeit(conn(), 1, PHASE.id, 5);

    expect(world.team(5)).toMatchObject({ status: "ACTIVE", forfeit_match_ids: null });
    expect(world.between(1, 5).status).toBe("COMPLETED");
    expect(world.between(5, 4).status).toBe("READY");
    expect(world.between(5, 8).status).toBe("READY");
  });

  it("refusée dès qu'un barrage de la poule est joué", async () => {
    finishPoolB();
    finishPoolAWithTie();
    await forfeitGroupTeam(conn(), PHASE.id, 8);
    await reconcile();
    world.score(1, 4, 1, 0, "GROUP_TIEBREAK");
    await expect(cancelGroupForfeit(conn(), 1, PHASE.id, 8)).rejects.toThrow("FORFEIT_ROUND_PASSED");
  });

  it("refuse une équipe qui n'a pas abandonné", async () => {
    await expect(cancelGroupForfeit(conn(), 1, PHASE.id, 5)).rejects.toThrow("TEAM_NOT_FORFEITED");
  });
});

describe("groupPhaseOutcomeChanged", () => {
  async function closed(): Promise<void> {
    finishPoolB();
    finishPoolAWithTie();
    await reconcile();
    world.score(1, 4, 1, 0, "GROUP_TIEBREAK");
    for (const row of (await reconcile()) ?? []) {
      Object.assign(world.team(row.teamId), { rank: row.rank, qualified: row.qualified ? 1 : 0 });
    }
  }

  it("rien ne change : non", async () => {
    await closed();
    await expect(groupPhaseOutcomeChanged(conn(), 1, PHASE)).resolves.toBe(false);
  });

  it("le barrage corrigé inverse les places : oui", async () => {
    await closed();
    world.score(4, 1, 1, 0, "GROUP_TIEBREAK");
    await expect(groupPhaseOutcomeChanged(conn(), 1, PHASE)).resolves.toBe(true);
  });

  it("une correction crée une égalité nouvelle : oui, la poule n'est plus tranchée", async () => {
    await closed();
    // 3 rejoint 2 en tête de la poule B.
    world.score(2, 3, 2, 2);
    world.score(3, 6, 3, 0);
    world.score(3, 7, 3, 0);
    await expect(groupPhaseOutcomeChanged(conn(), 1, PHASE)).resolves.toBe(true);
  });
});
