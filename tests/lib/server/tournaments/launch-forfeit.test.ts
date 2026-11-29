import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";

jest.mock("@/lib/server/database", () => ({ getDatabase: jest.fn() }));
jest.mock("@/lib/server/named-lock", () => {
  const actual = jest.requireActual<typeof import("@/lib/server/named-lock")>("@/lib/server/named-lock");
  return { ...actual, withNamedLock: jest.fn() };
});
jest.mock("@/lib/server/tournaments/bot-logs", () => ({ markLaunchForfeit: jest.fn() }));
jest.mock("@/lib/server/tournaments/admin", () => ({ adminResolveMatch: jest.fn() }));
jest.mock("@/lib/server/tournaments/registration", () => ({ lockTournamentRow: jest.fn() }));
jest.mock("@/lib/server/tournaments/index", () => ({ forfeitUnreadyLaunchesPublic: jest.fn() }));

import { getDatabase } from "@/lib/server/database";
import { NamedLockUnavailableError, withNamedLock } from "@/lib/server/named-lock";
import { adminResolveMatch } from "@/lib/server/tournaments/admin";
import { markLaunchForfeit } from "@/lib/server/tournaments/bot-logs";
import { forfeitUnreadyLaunchesPublic } from "@/lib/server/tournaments/index";
import {
  FAILED_FORFEIT_PARK_MS,
  FORFEIT_CHUNK_SIZE,
  LAUNCH_FORFEITS_LOCK,
  forfeitLaunchIfDue,
  forfeitLaunchesIfDue,
  forfeitUnreadyLaunch,
  resetLaunchForfeitParking,
  launchForfeitDue,
  launchForfeitVerdict,
  sweepLaunchForfeits,
  type LaunchForfeitRow,
} from "@/lib/server/tournaments/launch-forfeit";
import { lockTournamentRow } from "@/lib/server/tournaments/registration";
import { connectionMock, fakeConnection, fakePool, type SqlQuery } from "../../../helpers/sql-double";

const NOW = Date.parse("2026-11-29T20:00:00.000Z");
const OPENED_LATE = new Date(NOW - 16 * 60_000).toISOString();
const STAMP = new Date(NOW - 5 * 60_000).toISOString();
const TEAM1 = 10;
const TEAM2 = 20;

function forfeitRow(overrides: Partial<Omit<LaunchForfeitRow, "constructor">> = {}): LaunchForfeitRow {
  const row = {
    id: 42,
    tournament_id: 7,
    status: "READY",
    is_bye: 0,
    team1_id: TEAM1,
    team2_id: TEAM2,
    start_at: new Date(NOW - 20 * 60_000).toISOString(),
    launch_pairing: `${TEAM1}:${TEAM2}`,
    lobby_opened_at: OPENED_LATE,
    launched_at: null,
    team1_ready_at: null,
    team2_ready_at: null,
    team1_is_ghost: 0,
    team2_is_ghost: 0,
    tournament_state: "RUNNING",
    referee_scheduling: 0,
    match_launch_phase: 1,
    ...overrides,
  };
  return row as LaunchForfeitRow;
}

describe("launchForfeitVerdict", () => {
  it("désigne l'engagée sans « Prêt » à l'échéance", () => {
    expect(launchForfeitVerdict(forfeitRow({ team2_ready_at: STAMP }), NOW)).toBe("TEAM1");
    expect(launchForfeitVerdict(forfeitRow({ team1_ready_at: STAMP }), NOW)).toBe("TEAM2");
  });

  it("prononce le double forfait quand aucune n'est prête", () => {
    expect(launchForfeitVerdict(forfeitRow(), NOW)).toBe("BOTH");
  });

  it("ne forfaite pas une fantôme, prête d'office", () => {
    expect(launchForfeitVerdict(forfeitRow({ team1_is_ghost: 1, team2_ready_at: STAMP }), NOW)).toBeNull();
    expect(launchForfeitVerdict(forfeitRow({ team1_is_ghost: 1 }), NOW)).toBe("TEAM2");
  });

  it("rien quand les deux engagées sont prêtes", () => {
    expect(launchForfeitVerdict(forfeitRow({ team1_ready_at: STAMP, team2_ready_at: STAMP }), NOW)).toBeNull();
  });

  it("rien avant l'échéance : la limite est incluse", () => {
    const opened = new Date(NOW - 15 * 60_000);
    expect(launchForfeitVerdict(forfeitRow({ lobby_opened_at: new Date(opened.getTime() + 1).toISOString() }), NOW)).toBeNull();
    expect(launchForfeitVerdict(forfeitRow({ lobby_opened_at: opened.toISOString() }), NOW)).toBe("BOTH");
  });

  it("l'horloge de la base a le dernier mot quand la relecture la porte", () => {
    expect(launchForfeitVerdict(forfeitRow({ deadline_passed: 0 }), NOW)).toBeNull();
    expect(launchForfeitVerdict(forfeitRow({ deadline_passed: null }), NOW)).toBeNull();
    expect(launchForfeitVerdict(forfeitRow({ deadline_passed: 1 }), NOW)).toBe("BOTH");
  });

  it("la relecture juge l'échéance en SQL", async () => {
    const { connection } = connectionFor(forfeitRow());
    await forfeitUnreadyLaunch(fakeConnection(connection), 7, 42, NOW);
    const lockSql = connection.execute.mock.calls.map(([sql]) => String(sql)).find((sql) => sql.includes("FOR UPDATE")) ?? "";
    expect(lockSql).toContain("(lobby_opened_at <= NOW() - INTERVAL 15 MINUTE) AS deadline_passed");
  });

  it("rien sans lancement ouvert", () => {
    expect(launchForfeitVerdict(forfeitRow({ lobby_opened_at: null }), NOW)).toBeNull();
  });

  it("rien sur un tournoi sans phase de lancement, ou qui ne se joue plus", () => {
    expect(launchForfeitVerdict(forfeitRow({ match_launch_phase: 0 }), NOW)).toBeNull();
    expect(launchForfeitVerdict(forfeitRow({ tournament_state: "FINISHED" }), NOW)).toBeNull();
  });

  it("rien sur un match lancé, terminé ou exempt", () => {
    expect(launchForfeitVerdict(forfeitRow({ launched_at: STAMP }), NOW)).toBeNull();
    expect(launchForfeitVerdict(forfeitRow({ status: "COMPLETED" }), NOW)).toBeNull();
    expect(launchForfeitVerdict(forfeitRow({ is_bye: 1 }), NOW)).toBeNull();
  });

  it("rien sur un match reprogrammé plus tard ou rendu à planifier", () => {
    expect(launchForfeitVerdict(forfeitRow({ start_at: new Date(NOW + 60_000).toISOString() }), NOW)).toBeNull();
    expect(launchForfeitVerdict(forfeitRow({ start_at: null, referee_scheduling: 1 }), NOW)).toBeNull();
  });

  it("rien quand l'état de lancement vient d'un autre appariement", () => {
    expect(launchForfeitVerdict(forfeitRow({ launch_pairing: `30:${TEAM2}` }), NOW)).toBeNull();
    expect(launchForfeitVerdict(forfeitRow({ launch_pairing: null }), NOW)).toBeNull();
  });
});

/** Connexion dont les deux lectures du forfait rendent `row`. */
function connectionFor(row: LaunchForfeitRow | null) {
  const connection = connectionMock();
  const order: string[] = [];
  jest.mocked(lockTournamentRow).mockImplementation(async () => {
    order.push("lockTournament");
  });
  connection.execute.mockImplementation(async (sql: string) => {
    if (sql.includes("FROM bg_matches WHERE id = ?")) {
      order.push(sql.includes("FOR UPDATE") ? "lockMatch" : "readMatch");
      return [row ? [{ ...row }] : []];
    }
    if (sql.includes("FROM bg_tournaments t")) {
      return [row ? [row] : []];
    }
    order.push(sql.trim().split(/\s+/).slice(0, 4).join(" "));
    return [{ affectedRows: 1 }];
  });
  return { connection, order };
}

describe("forfeitUnreadyLaunch", () => {
  beforeEach(() => {
    jest.mocked(adminResolveMatch).mockReset();
    jest.mocked(markLaunchForfeit).mockReset();
    jest.mocked(lockTournamentRow).mockReset();
  });

  it("verrouille le tournoi en première instruction, puis la ligne du match", async () => {
    const { connection, order } = connectionFor(forfeitRow({ team2_ready_at: STAMP }));
    await forfeitUnreadyLaunch(fakeConnection(connection), 7, 42, NOW);
    expect(order.slice(0, 2)).toEqual(["lockTournament", "lockMatch"]);
  });

  it("forfait nominatif de l'engagée pas prête", async () => {
    const { connection } = connectionFor(forfeitRow({ team2_ready_at: STAMP }));
    await expect(forfeitUnreadyLaunch(fakeConnection(connection), 7, 42, NOW)).resolves.toBe("TEAM1");
    expect(adminResolveMatch).toHaveBeenCalledWith(expect.anything(), 42, { forfeitTeamId: TEAM1 });
    expect(markLaunchForfeit).toHaveBeenCalledWith(expect.anything(), 42);
  });

  it("forfait de l'équipe 2 quand c'est elle qui manque", async () => {
    const { connection } = connectionFor(forfeitRow({ team1_ready_at: STAMP }));
    await expect(forfeitUnreadyLaunch(fakeConnection(connection), 7, 42, NOW)).resolves.toBe("TEAM2");
    expect(adminResolveMatch).toHaveBeenCalledWith(expect.anything(), 42, { forfeitTeamId: TEAM2 });
  });

  it("double forfait quand aucune n'est prête", async () => {
    const { connection } = connectionFor(forfeitRow());
    await expect(forfeitUnreadyLaunch(fakeConnection(connection), 7, 42, NOW)).resolves.toBe("BOTH");
    expect(adminResolveMatch).toHaveBeenCalledWith(expect.anything(), 42, { doubleForfeit: true });
  });

  it("efface l'ouverture du lancement : un retour en arrière repart d'un délai neuf", async () => {
    const { connection } = connectionFor(forfeitRow());
    await forfeitUnreadyLaunch(fakeConnection(connection), 7, 42, NOW);
    expect(connection.execute).toHaveBeenCalledWith(`UPDATE bg_matches SET lobby_opened_at = NULL WHERE id = ?`, [42]);
  });

  it("rien quand un « Prêt » est arrivé avant le verrou", async () => {
    const { connection } = connectionFor(forfeitRow({ team1_ready_at: STAMP, team2_ready_at: STAMP }));
    await expect(forfeitUnreadyLaunch(fakeConnection(connection), 7, 42, NOW)).resolves.toBeNull();
    expect(adminResolveMatch).not.toHaveBeenCalled();
    expect(markLaunchForfeit).not.toHaveBeenCalled();
  });

  it("rien quand le match a disparu", async () => {
    const { connection } = connectionFor(null);
    await expect(forfeitUnreadyLaunch(fakeConnection(connection), 7, 42, NOW)).resolves.toBeNull();
    expect(adminResolveMatch).not.toHaveBeenCalled();
  });

  it("une erreur du forfait d'arbitrage remonte (la transaction est défaite)", async () => {
    const { connection } = connectionFor(forfeitRow());
    jest.mocked(adminResolveMatch).mockRejectedValueOnce(new Error("DOWNSTREAM_MATCH_HAS_SCORE"));
    await expect(forfeitUnreadyLaunch(fakeConnection(connection), 7, 42, NOW)).rejects.toThrow("DOWNSTREAM_MATCH_HAS_SCORE");
    expect(markLaunchForfeit).not.toHaveBeenCalled();
  });
});

describe("launchForfeitDue", () => {
  it("lit sans verrou et applique la règle", async () => {
    const { connection } = connectionFor(forfeitRow());
    jest.mocked(getDatabase).mockResolvedValue(fakePool(connection));
    await expect(launchForfeitDue(7, 42, NOW)).resolves.toBe(true);
    expect(connection.execute.mock.calls.some(([sql]) => String(sql).includes("FOR UPDATE"))).toBe(false);
  });

  it("faux quand rien n'est dû", async () => {
    const { connection } = connectionFor(forfeitRow({ team1_ready_at: STAMP, team2_ready_at: STAMP }));
    jest.mocked(getDatabase).mockResolvedValue(fakePool(connection));
    await expect(launchForfeitDue(7, 42, NOW)).resolves.toBe(false);
  });
});

type Verdict = "TEAM1" | "TEAM2" | "BOTH";

/** Un lot rendu par la chaîne publique. */
function verdicts(...entries: [number, Verdict][]): Map<number, Verdict> {
  return new Map(entries);
}

describe("sweepLaunchForfeits", () => {
  const select = jest.fn<SqlQuery>();

  beforeEach(() => {
    resetLaunchForfeitParking();
    select.mockReset();
    jest.mocked(forfeitUnreadyLaunchesPublic).mockReset();
    jest.mocked(getDatabase).mockResolvedValue(fakePool({}));
    jest.mocked(withNamedLock).mockImplementation(async (_db, _name, _timeout, run) => run(fakeConnection({ execute: select })));
    jest.spyOn(console, "info").mockImplementation(() => undefined);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it("groupe les matchs dus par tournoi : un lot, donc une chaîne, par tournoi", async () => {
    select.mockResolvedValue([[{ id: 42, tournament_id: 7 }, { id: 44, tournament_id: 7 }, { id: 43, tournament_id: 8 }]]);
    jest
      .mocked(forfeitUnreadyLaunchesPublic)
      .mockResolvedValueOnce(verdicts([42, "TEAM1"], [44, "BOTH"]))
      .mockResolvedValueOnce(verdicts([43, "TEAM2"]));
    await expect(sweepLaunchForfeits(() => NOW)).resolves.toBe(3);
    expect(forfeitUnreadyLaunchesPublic).toHaveBeenCalledTimes(2);
    expect(forfeitUnreadyLaunchesPublic).toHaveBeenNthCalledWith(1, 7, [42, 44], NOW);
    expect(forfeitUnreadyLaunchesPublic).toHaveBeenNthCalledWith(2, 8, [43], NOW);
    expect(withNamedLock).toHaveBeenCalledWith(expect.anything(), LAUNCH_FORFEITS_LOCK, 0, expect.any(Function));
  });

  it("le relevé ne vise que les tournois en cours à phase de lancement, les matchs non lancés et échus", async () => {
    select.mockResolvedValue([[]]);
    await sweepLaunchForfeits(() => NOW);
    const sql = String(select.mock.calls[0]?.[0]);
    expect(sql).toContain("t.state = 'RUNNING' AND t.match_launch_phase = 1");
    expect(sql).toContain("m.launched_at IS NULL");
    expect(sql).toContain("m.launch_pairing <=> CONCAT(m.team1_id, ':', m.team2_id)");
    expect(sql).toContain("m.lobby_opened_at <= NOW() - INTERVAL 15 MINUTE");
    expect(sql).toContain("COALESCE(t1.is_ghost, 0) = 0");
    // Comme la règle : un match à planifier (planification par l'arbitrage, sans date) n'est pas relevé.
    expect(sql).toContain("(m.start_at IS NOT NULL OR t.referee_scheduling = 0)");
    expect(sql).toContain("LIMIT");
  });

  it("ne compte pas un forfait que le verrou a refusé", async () => {
    select.mockResolvedValue([[{ id: 42, tournament_id: 7 }]]);
    jest.mocked(forfeitUnreadyLaunchesPublic).mockResolvedValueOnce(new Map());
    await expect(sweepLaunchForfeits(() => NOW)).resolves.toBe(0);
  });

  it("un tournoi en échec n'emporte pas les suivants", async () => {
    const warn = jest.spyOn(console, "warn").mockImplementation(() => undefined);
    select.mockResolvedValue([[{ id: 42, tournament_id: 7 }, { id: 43, tournament_id: 8 }]]);
    jest
      .mocked(forfeitUnreadyLaunchesPublic)
      .mockRejectedValueOnce(new Error("ER_LOCK_WAIT_TIMEOUT"))
      .mockResolvedValueOnce(verdicts([43, "TEAM2"]));
    await expect(sweepLaunchForfeits(() => NOW)).resolves.toBe(1);
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it("écarte du relevé un match dont le forfait vient d'échouer", async () => {
    jest.spyOn(console, "warn").mockImplementation(() => undefined);
    select.mockResolvedValue([[{ id: 42, tournament_id: 7 }]]);
    jest.mocked(forfeitUnreadyLaunchesPublic).mockRejectedValueOnce(new Error("DOWNSTREAM_MATCH_HAS_SCORE"));
    await sweepLaunchForfeits(() => NOW);
    select.mockResolvedValue([[]]);
    await sweepLaunchForfeits(() => NOW + 30_000);
    const [sql, params] = select.mock.calls[1] ?? [];
    expect(String(sql)).toContain("AND m.id NOT IN (?)");
    expect(params).toEqual([42]);
  });

  it("un autre passage en cours : rien à faire ici", async () => {
    jest.mocked(withNamedLock).mockRejectedValueOnce(new NamedLockUnavailableError(LAUNCH_FORFEITS_LOCK, 0));
    await expect(sweepLaunchForfeits(() => NOW)).resolves.toBe(0);
    expect(forfeitUnreadyLaunchesPublic).not.toHaveBeenCalled();
  });

  it("une autre erreur du relevé remonte (l'horloge la journalise)", async () => {
    jest.mocked(withNamedLock).mockRejectedValueOnce(new Error("ECONNREFUSED"));
    await expect(sweepLaunchForfeits(() => NOW)).rejects.toThrow("ECONNREFUSED");
  });
});

describe("forfeitLaunchesIfDue — lots, vols et mises à l'écart", () => {
  beforeEach(() => {
    resetLaunchForfeitParking();
    jest.mocked(forfeitUnreadyLaunchesPublic).mockReset();
    jest.spyOn(console, "info").mockImplementation(() => undefined);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it("rend le forfait prononcé et le journalise", async () => {
    jest.mocked(forfeitUnreadyLaunchesPublic).mockResolvedValueOnce(verdicts([42, "BOTH"]));
    await expect(forfeitLaunchIfDue(7, 42, NOW)).resolves.toBe("BOTH");
    expect(console.info).toHaveBeenCalledTimes(1);
  });

  it("ne lève jamais ; un échec écarte le match et ne se journalise qu'une fois", async () => {
    const warn = jest.spyOn(console, "warn").mockImplementation(() => undefined);
    jest.mocked(forfeitUnreadyLaunchesPublic).mockRejectedValue(new Error("DOWNSTREAM_MATCH_HAS_SCORE"));
    await expect(forfeitLaunchIfDue(7, 42, NOW)).resolves.toBeNull();
    await expect(forfeitLaunchIfDue(7, 42, NOW + 60_000)).resolves.toBeNull();
    expect(forfeitUnreadyLaunchesPublic).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it("retente une fois la mise à l'écart passée", async () => {
    jest.spyOn(console, "warn").mockImplementation(() => undefined);
    jest
      .mocked(forfeitUnreadyLaunchesPublic)
      .mockRejectedValueOnce(new Error("ER_LOCK_DEADLOCK"))
      .mockResolvedValueOnce(verdicts([42, "TEAM1"]));
    await forfeitLaunchIfDue(7, 42, NOW);
    await expect(forfeitLaunchIfDue(7, 42, NOW + FAILED_FORFEIT_PARK_MS)).resolves.toBe("TEAM1");
  });

  it("un lot en échec est repris match par match : seul le fautif est écarté", async () => {
    const warn = jest.spyOn(console, "warn").mockImplementation(() => undefined);
    jest
      .mocked(forfeitUnreadyLaunchesPublic)
      .mockRejectedValueOnce(new Error("DOWNSTREAM_MATCH_HAS_SCORE"))
      .mockRejectedValueOnce(new Error("DOWNSTREAM_MATCH_HAS_SCORE"))
      .mockResolvedValueOnce(verdicts([43, "TEAM2"]));
    const forfeits = await forfeitLaunchesIfDue(7, [42, 43], NOW);
    expect([...forfeits]).toEqual([[43, "TEAM2"]]);
    expect(forfeitUnreadyLaunchesPublic).toHaveBeenNthCalledWith(2, 7, [42], NOW);
    expect(forfeitUnreadyLaunchesPublic).toHaveBeenNthCalledWith(3, 7, [43], NOW);
    expect(warn).toHaveBeenCalledTimes(1);
    // 42 écarté, 43 non : le lot suivant ne porte que 43.
    jest.mocked(forfeitUnreadyLaunchesPublic).mockResolvedValueOnce(new Map());
    await forfeitLaunchesIfDue(7, [42, 43], NOW + 1);
    expect(forfeitUnreadyLaunchesPublic).toHaveBeenLastCalledWith(7, [43], NOW + 1);
  });

  it("un grand lot se découpe en transactions de taille bornée, dans le même vol", async () => {
    jest.mocked(forfeitUnreadyLaunchesPublic).mockResolvedValue(new Map());
    const ids = Array.from({ length: 23 }, (_, index) => 100 + index);
    await forfeitLaunchesIfDue(7, ids, NOW);
    const sizes = jest.mocked(forfeitUnreadyLaunchesPublic).mock.calls.map(([, chunk]) => chunk.length);
    expect(FORFEIT_CHUNK_SIZE).toBe(10);
    expect(sizes).toEqual([10, 10, 3]);
  });

  it("une contention n'est la faute d'aucun match : le lot entier est écarté, sans reprise match par match", async () => {
    const warn = jest.spyOn(console, "warn").mockImplementation(() => undefined);
    jest.mocked(forfeitUnreadyLaunchesPublic).mockRejectedValueOnce(Object.assign(new Error("deadlock"), { code: "ER_LOCK_DEADLOCK" }));
    await expect(forfeitLaunchesIfDue(7, [42, 43], NOW)).resolves.toEqual(new Map());
    expect(forfeitUnreadyLaunchesPublic).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledTimes(2);
    await expect(forfeitLaunchesIfDue(7, [42, 43], NOW + 1)).resolves.toEqual(new Map());
    expect(forfeitUnreadyLaunchesPublic).toHaveBeenCalledTimes(1);
  });

  it("un seul lot en vol par tournoi : les appels concurrents rejoignent le même", async () => {
    const gate: { release?: (value: Map<number, Verdict>) => void } = {};
    jest.mocked(forfeitUnreadyLaunchesPublic).mockReturnValueOnce(
      new Promise((resolve) => {
        gate.release = resolve;
      }),
    );
    const first = forfeitLaunchIfDue(7, 42, NOW);
    const second = forfeitLaunchIfDue(7, 43, NOW);
    await Promise.resolve();
    gate.release?.(verdicts([42, "TEAM1"]));
    await expect(Promise.all([first, second])).resolves.toEqual(["TEAM1", null]);
    expect(forfeitUnreadyLaunchesPublic).toHaveBeenCalledTimes(1);
    // Fini, le lot quitte la table des vols : l'appel suivant repart.
    jest.mocked(forfeitUnreadyLaunchesPublic).mockResolvedValueOnce(new Map());
    await expect(forfeitLaunchIfDue(7, 43, NOW)).resolves.toBeNull();
    expect(forfeitUnreadyLaunchesPublic).toHaveBeenCalledTimes(2);
  });

  it("deux tournois ont chacun leur lot", async () => {
    jest.mocked(forfeitUnreadyLaunchesPublic).mockResolvedValue(new Map());
    await Promise.all([forfeitLaunchIfDue(7, 42, NOW), forfeitLaunchIfDue(8, 43, NOW)]);
    expect(forfeitUnreadyLaunchesPublic).toHaveBeenCalledTimes(2);
  });

  it("un match écarté ne lance aucun lot", async () => {
    jest.spyOn(console, "warn").mockImplementation(() => undefined);
    jest.mocked(forfeitUnreadyLaunchesPublic).mockRejectedValueOnce(new Error("X"));
    await forfeitLaunchIfDue(7, 42, NOW);
    await expect(forfeitLaunchesIfDue(7, [42], NOW + 1)).resolves.toEqual(new Map());
    expect(forfeitUnreadyLaunchesPublic).toHaveBeenCalledTimes(1);
  });
});
