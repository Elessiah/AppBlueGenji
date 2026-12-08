import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";

jest.mock("@/lib/server/database");
jest.mock("@/lib/server/named-lock", () =>
  jest.requireActual<typeof import("../../helpers/named-lock-passthrough")>("../../helpers/named-lock-passthrough").namedLockPassThrough(),
);
jest.mock("@/lib/server/tournaments/transaction");

import {
  audienceVisitorKey,
  dailySalt,
  flushAudienceViews,
  forgetSalts,
  getAudienceStats,
  lastRollableDay,
  MAINTENANCE_INTERVAL_MS,
  RECORDING_WAIT_MS,
  pendingAudienceCount,
  purgeAudienceViews,
  rawRetentionStart,
  recordAudienceViews,
  resetAudienceState,
  rollUpAudienceDays,
  runMaintenance,
} from "@/lib/server/audience-service";
import { getDatabase } from "@/lib/server/database";
import { inTransaction } from "@/lib/server/tournaments/transaction";
import { AUDIENCE_MAX_OPEN_AGE_MS, type AudienceView } from "@/lib/shared/audience";
import { connectionMock, fakeConnection, fakePool, type SqlMock, type SqlQuery } from "../../helpers/sql-double";

/** Statistiques de fréquentation détaillées, registre T19 (`docs/features/AUDIENCE_MEASUREMENT.md`). */

const NOW = new Date("2026-11-16T12:00:00Z");

function view(overrides: Partial<AudienceView> = {}): AudienceView {
  const ageMs = overrides.ageMs ?? 0;
  return { pageKey: "home", locale: "fr", device: "mobile", source: "direct", isView: true, engagedMs: 4000, ageMs, openedAgeMs: ageMs, ...overrides };
}

function mockDb(execute: SqlMock) {
  jest.mocked(getDatabase).mockResolvedValue(fakePool({ execute }));
}

/**
 * Base vide : rien à replier, rien à purger, aucun jour compté, communauté à
 * 3 (accueil : 4 équipes, 5 comptes). Le sel du jour ne s'y lit plus : il vit
 * en mémoire (audit PQ m17).
 */
function emptyDatabase(): SqlMock {
  return jest.fn<SqlQuery>(async (sql: string) => {
    if (sql.includes("AS players")) return [[{ players: 5, teams: 4, tournaments: 9 }]];
    if (sql.includes("AS matches")) return [[{ matches: 3, tournaments: 2 }]];
    if (sql.includes("COUNT(*)")) return [[{ n: 3 }]];
    if (sql.startsWith("DELETE") || sql.startsWith("INSERT IGNORE")) return [{ affectedRows: 0 }];
    return [[]];
  });
}

/** Aucune instruction ne touche plus à une table de sels. */
function saltStatements(execute: SqlMock) {
  return execute.mock.calls.filter(([sql]) => sql.includes("bg_audience_salts") || sql.includes("SELECT salt"));
}

beforeEach(() => {
  resetAudienceState();
  jest.clearAllMocks();
});

afterEach(() => {
  resetAudienceState();
  jest.restoreAllMocks();
});

describe("dailySalt (audit PQ m17 : en mémoire seulement)", () => {
  it("dailySalt_firstOfDay_draws32RandomBytesWithoutDatabase", async () => {
    const execute = emptyDatabase();
    mockDb(execute);

    const salt = await dailySalt("2026-11-16", NOW);

    expect(salt).toHaveLength(32);
    expect(execute).not.toHaveBeenCalled();
  });

  it("dailySalt_sameDay_returnsSameSalt", async () => {
    const first = await dailySalt("2026-11-16", NOW);

    expect((await dailySalt("2026-11-16", NOW)).equals(first)).toBe(true);
  });

  it("dailySalt_otherDay_returnsOtherSalt", async () => {
    const monday = await dailySalt("2026-11-16", NOW);

    expect((await dailySalt("2026-11-17", NOW)).equals(monday)).toBe(false);
  });

  it("dailySalt_afterRestart_drawsNewSalt", async () => {
    // Prix assumé de la mémoire seule : un redémarrage tire un sel neuf.
    const before = await dailySalt("2026-11-16", NOW);
    resetAudienceState();

    expect((await dailySalt("2026-11-16", NOW)).equals(before)).toBe(false);
  });

  it("dailySalt_dayClosedAtCall_rejects", async () => {
    // 1 h 20 à Paris le 16 : le 15 est repliable.
    await expect(dailySalt("2026-11-15", new Date("2026-11-16T00:20:00Z"))).rejects.toThrow("audience day closed");
  });

  it("dailySalt_lastDayBeforeGrace_stillOpen", async () => {
    // 1 h 14 à Paris le 16 : le 15 n'est pas encore repliable.
    await expect(dailySalt("2026-11-15", new Date("2026-11-16T00:14:00Z"))).resolves.toHaveLength(32);
  });
});

describe("audienceVisitorKey", () => {
  it("rend la même empreinte le même jour pour la même IP et le même navigateur", async () => {
    const first = await audienceVisitorKey("2026-11-16", "203.0.113.7", "Firefox", NOW);

    expect(await audienceVisitorKey("2026-11-16", "203.0.113.7", "Firefox", NOW)).toBe(first);
  });

  it("audienceVisitorKey_differentDaySalts_differ", async () => {
    const monday = await audienceVisitorKey("2026-11-16", "203.0.113.7", "Firefox", NOW);

    expect(await audienceVisitorKey("2026-11-17", "203.0.113.7", "Firefox", NOW)).not.toBe(monday);
  });

  it("ne contient pas l'adresse IP", async () => {
    expect(await audienceVisitorKey("2026-11-16", "203.0.113.7", "Firefox", NOW)).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe("forgetSalts", () => {
  it("forgetSalts_until_forgetsThatDayInMemoryWithoutDatabase", async () => {
    const execute = emptyDatabase();
    mockDb(execute);
    const before = await dailySalt("2026-11-16", NOW);

    await forgetSalts("2026-11-16");

    expect((await dailySalt("2026-11-16", NOW)).equals(before)).toBe(false);
    expect(execute).not.toHaveBeenCalled();
  });

  it("forgetSalts_until_keepsLaterDays", async () => {
    const tuesday = await dailySalt("2026-11-17", NOW);

    await forgetSalts("2026-11-16");

    expect((await dailySalt("2026-11-17", NOW)).equals(tuesday)).toBe(true);
  });
});

describe("runMaintenance", () => {
  it("runMaintenance_afterGrace_forgetsSaltsOfRolledDaysWithoutSaltTable", async () => {
    const execute = emptyDatabase();
    mockDb(execute);
    // 1 h 14 à Paris le 16 : le sel du 15 est tiré ; l'entretien de midi le clôt.
    const before = await dailySalt("2026-11-15", new Date("2026-11-16T00:14:00Z"));

    await runMaintenance(NOW);

    await expect(dailySalt("2026-11-15", new Date("2026-11-16T00:14:00Z"))).rejects.toThrow("audience day closed");
    expect(before).toHaveLength(32);
    expect(saltStatements(execute)).toHaveLength(0);
  });
});

describe("recordAudienceViews", () => {
  it("recordAudienceViews_viewOfRolledDay_dropped", async () => {
    mockDb(emptyDatabase());

    const kept = await recordAudienceViews({ ip: "203.0.113.7", userAgent: "Firefox", views: [view({ ageMs: 14 * 3_600_000 }), view()], now: NOW });

    expect(kept).toBe(1);
    expect(pendingAudienceCount()).toBe(1);
  });

  it("recordAudienceViews_yesterdayBeforeGrace_keptWithYesterdaySalt", async () => {
    const execute = emptyDatabase();
    mockDb(execute);

    // 0 h 02 à Paris ; page ouverte à 23 h 58 la veille.
    const kept = await recordAudienceViews({
      ip: "203.0.113.7",
      userAgent: "Firefox",
      views: [view({ ageMs: 4 * 60_000 })],
      now: new Date("2026-11-15T23:02:00Z"),
    });

    expect(kept).toBe(1);
    await flushAudienceViews();
    const insert = execute.mock.calls.find(([sql]) => sql.startsWith("INSERT INTO bg_audience_views"));
    expect((insert?.[1] as unknown[])[0]).toBe("2026-11-15");
    expect((insert?.[1] as unknown[])[3]).toBe(
      await audienceVisitorKey("2026-11-15", "203.0.113.7", "Firefox", new Date("2026-11-15T23:02:00Z")),
    );
  });

  it("cesse de retenir au-delà de 5 000 pages en attente", async () => {
    mockDb(emptyDatabase());
    const views = Array.from({ length: 5001 }, () => view());

    expect(await recordAudienceViews({ ip: "203.0.113.7", userAgent: "Firefox", views, now: NOW })).toBe(5000);
  });
});

describe("flushAudienceViews", () => {
  it("écrit la file en un seul INSERT, sans l'adresse IP", async () => {
    const execute = emptyDatabase();
    mockDb(execute);
    await recordAudienceViews({ ip: "203.0.113.7", userAgent: "Firefox", views: [view(), view({ pageKey: "rules" })], now: NOW });
    execute.mockClear();

    await flushAudienceViews(NOW);

    // Aucune ligne d'un jour repliable : pas de lecture du dernier jour replié.
    expect(execute).toHaveBeenCalledTimes(1);
    const [sql, params] = execute.mock.calls[0];
    expect(sql).toContain("INSERT INTO bg_audience_views");
    expect(params).toHaveLength(20);
    expect(params).not.toContain("203.0.113.7");
    expect(pendingAudienceCount()).toBe(0);
  });

  it("perd le lot et le journalise quand la base refuse l'écriture", async () => {
    const execute = emptyDatabase();
    mockDb(execute);
    const errorSpy = jest.spyOn(console, "error").mockImplementation(() => undefined);
    await recordAudienceViews({ ip: "203.0.113.7", userAgent: "Firefox", views: [view()], now: NOW });
    execute.mockRejectedValue(new Error("down"));

    await flushAudienceViews();

    expect(errorSpy).toHaveBeenCalledTimes(1);
    expect(pendingAudienceCount()).toBe(0);
  });
});

describe("lastRollableDay", () => {
  it("attend 75 minutes après minuit (Paris) avant de replier la veille", () => {
    expect(lastRollableDay(new Date("2026-11-16T00:14:00Z"))).toBe("2026-11-14");
    expect(lastRollableDay(new Date("2026-11-16T00:15:00Z"))).toBe("2026-11-15");
  });
});

describe("rawRetentionStart", () => {
  it("garde 13 mois de détail", () => {
    expect(rawRetentionStart(NOW)).toBe("2025-10-16");
  });
});

describe("purgeAudienceViews", () => {
  it("efface par passes jusqu'à une passe incomplète", async () => {
    const execute = jest
      .fn<SqlQuery>()
      .mockResolvedValueOnce([{ affectedRows: 10_000 }])
      .mockResolvedValueOnce([{ affectedRows: 3 }]);
    mockDb(execute);

    const purged = await purgeAudienceViews(NOW);

    expect(purged).toBe(10_003);
    expect(execute).toHaveBeenCalledTimes(2);
    expect(execute.mock.calls[0][1]).toEqual(["2025-10-16"]);
  });
});

describe("rollUpAudienceDays", () => {
  it("efface puis réécrit les compteurs d'un jour, la ligne du jour en dernier", async () => {
    mockDb(jest.fn<SqlQuery>().mockResolvedValue([[{ day: "2026-11-14" }]]));
    const connection = connectionMock();
    connection.execute.mockImplementation(async (sql: string) =>
      sql.includes("COUNT(*) AS total")
        ? [[{ total: 1 }]]
        : sql.includes("SELECT viewed_at")
        ? [
            [
              {
                viewed_at: "2026-11-14 18:00:00",
                hour: 19,
                visitor_key: "k",
                page_key: "home",
                locale: "fr",
                device: "mobile",
                source: "search",
                is_view: 1,
                engaged_ms: 3000,
              },
            ],
          ]
        : [{ affectedRows: 1 }],
    );
    jest.mocked(inTransaction).mockImplementation(async (run) => run(fakeConnection(connection)));

    const rolled = await rollUpAudienceDays(NOW);

    expect(rolled).toBe(1);
    const statements = connection.execute.mock.calls.map(([sql]) => sql.trim().split(/\s+/).slice(0, 3).join(" "));
    expect(statements).toEqual([
      "SELECT COUNT(*) AS",
      "SELECT viewed_at, hour,",
      "DELETE FROM bg_audience_day_pages",
      "DELETE FROM bg_audience_day_hours",
      "DELETE FROM bg_audience_day_dims",
      "DELETE FROM bg_audience_days",
      // Un seul visiteur : aucune ligne de répartition n'atteint le seuil (k-anonymat).
      "INSERT INTO bg_audience_days",
    ]);
    // Le temps d'une page vue n'est pas compté (il n'arrive que par ses suites).
    expect(connection.execute.mock.calls[6][1]).toEqual(["2026-11-14", 1, 1, 1, 1, 0]);
  });

  it("ne replie rien quand aucun jour clos n'attend", async () => {
    mockDb(jest.fn<SqlQuery>().mockResolvedValue([[]]));

    expect(await rollUpAudienceDays(NOW)).toBe(0);
    expect(inTransaction).not.toHaveBeenCalled();
  });
});

describe("getAudienceStats", () => {
  it("rend un état sans jour compté et les chiffres de la communauté", async () => {
    mockDb(emptyDatabase());

    const stats = await getAudienceStats(NOW);

    expect(stats.lastDay).toBeNull();
    expect(stats.daily).toEqual([]);
    expect(stats.community).toEqual({ tournaments: 2, matches: 3, teams: 4, players: 5 });
  });

  it("getAudienceStats_hourRows_fillWeekdayHourGrid", async () => {
    mockDb(
      jest.fn<SqlQuery>(async (sql: string) => {
        if (sql.includes("FROM bg_audience_days\n")) return [[{ day: "2026-11-15", views: 3, visitors: 1, visits: 1, bounces: 0, engaged_ms: 0 }]];
        if (sql.includes("WEEKDAY(day)")) return [[{ weekday: 6, hour: 21, views: "3" }, { weekday: 9, hour: 1, views: 4 }]];
        if (sql.includes("AS players")) return [[{ players: 5, teams: 4, tournaments: 9 }]];
        if (sql.includes("COUNT(*)")) return [[{ n: 3 }]];
        if (sql.startsWith("DELETE")) return [{ affectedRows: 0 }];
        return [[]];
      }),
    );

    const stats = await getAudienceStats(NOW);

    expect(stats.ranges["7d"].heatmap[6][21]).toBe(3);
    expect(stats.ranges["7d"].heatmap.flat().filter((views) => views > 0)).toEqual([3]);
  });

  it("sert la lecture en cache pendant dix minutes", async () => {
    const execute = emptyDatabase();
    mockDb(execute);

    await getAudienceStats(NOW);
    await getAudienceStats(new Date("2026-11-16T12:09:00Z"));

    const dailyReads = execute.mock.calls.filter(([sql]) => sql.includes("FROM bg_audience_days\n"));
    expect(dailyReads).toHaveLength(1);
  });

  it("relit après dix minutes", async () => {
    const execute = emptyDatabase();
    mockDb(execute);

    await getAudienceStats(NOW);
    await getAudienceStats(new Date("2026-11-16T12:10:00Z"));

    const dailyReads = execute.mock.calls.filter(([sql]) => sql.includes("FROM bg_audience_days\n"));
    expect(dailyReads).toHaveLength(2);
  });

  it("rend null pour la communauté quand sa lecture échoue", async () => {
    jest.spyOn(console, "error").mockImplementation(() => undefined);
    mockDb(
      jest.fn<SqlQuery>(async (sql: string) => {
        if (sql.includes("COUNT(*)")) throw new Error("down");
        if (sql.startsWith("DELETE")) return [{ affectedRows: 0 }];
        return [[]];
      }),
    );

    expect((await getAudienceStats(NOW)).community).toBeNull();
  });
});

describe("recordAudienceViews — jour de la page ouverte, sels par jour", () => {
  it("recordAudienceViews_continuationOpenedYesterday_usesOpenDaySalt", async () => {
    const execute = emptyDatabase();
    mockDb(execute);

    // 0 h 20 à Paris ; la page lue s'est ouverte à 23 h 50 la veille.
    const kept = await recordAudienceViews({
      ip: "203.0.113.7",
      userAgent: "Firefox",
      views: [view({ isView: false, ageMs: 0, openedAgeMs: 30 * 60_000 })],
      now: new Date("2026-11-15T23:20:00Z"),
    });
    await flushAudienceViews();

    expect(kept).toBe(1);
    const insert = execute.mock.calls.find(([sql]) => sql.startsWith("INSERT INTO bg_audience_views"));
    expect((insert?.[1] as unknown[]).slice(0, 3)).toEqual(["2026-11-15", 23, "2026-11-15 23:20:00"]);
    expect((insert?.[1] as unknown[])[3]).toBe(
      await audienceVisitorKey("2026-11-15", "203.0.113.7", "Firefox", new Date("2026-11-15T23:20:00Z")),
    );
  });

});

describe("runMaintenance — signalements en cours", () => {
  it("runMaintenance_recordInFlight_waitsBeforeRollup", async () => {
    const execute = jest.fn<SqlQuery>(async (sql: string) => {
      if (sql.startsWith("DELETE") || sql.startsWith("INSERT")) return [{ affectedRows: 0 }];
      return [[]];
    });
    mockDb(execute);

    const record = recordAudienceViews({ ip: "203.0.113.7", userAgent: "Firefox", views: [view()], now: NOW });
    const maintenance = runMaintenance(NOW);
    await Promise.all([record, maintenance]);

    const sqls = execute.mock.calls.map(([sql]) => sql);
    const insertAt = sqls.findIndex((sql) => sql.startsWith("INSERT INTO bg_audience_views"));
    const rollupAt = sqls.findIndex((sql) => sql.includes("FROM bg_audience_views") && sql.includes("GROUP BY day"));
    expect(insertAt).toBeGreaterThanOrEqual(0);
    expect(insertAt).toBeLessThan(rollupAt);
  });
});

describe("dailySalt — balayage en mémoire", () => {
  it("dailySalt_idleProcess_sweepForgetsClosedSalt", async () => {
    // 1 h 10 à Paris le 17 : le 16 est encore ouvert ; dix minutes plus tard, il est clos.
    jest.useFakeTimers({ now: new Date("2026-11-17T00:10:00Z") });
    const before = await dailySalt("2026-11-16", new Date("2026-11-17T00:10:00Z"));

    jest.advanceTimersByTime(MAINTENANCE_INTERVAL_MS);

    // Oublié par le balayage : à la même horloge qu'avant, un sel neuf est tiré.
    expect((await dailySalt("2026-11-16", new Date("2026-11-17T00:10:00Z"))).equals(before)).toBe(false);
    jest.useRealTimers();
  });
});

describe("délais bornés et jours repliés", () => {
  it("recordAudienceViews_noMaintenanceYet_keepsRowOfOpenDay", async () => {
    mockDb(emptyDatabase());

    const kept = await recordAudienceViews({
      ip: "203.0.113.7",
      userAgent: "Firefox",
      views: [view()],
      // 1 h 14 à Paris : la veille n'est pas encore repliable.
      now: new Date("2026-11-16T00:14:00Z"),
    });

    expect(kept).toBe(1);
  });

  it("getAudienceStats_community_countsRunningAndFinishedTournaments", async () => {
    const execute = emptyDatabase();
    mockDb(execute);

    const stats = await getAudienceStats(NOW);

    expect(stats.community?.tournaments).toBe(2);
    expect(execute.mock.calls.map(([sql]) => sql).find((sql) => sql.includes("AS matches"))).toContain("state IN ('RUNNING', 'FINISHED')");
  });

  it("getAudienceStats_matchesCount_restrictedToPlayedStates", async () => {
    const execute = emptyDatabase();
    mockDb(execute);

    await getAudienceStats(NOW);

    expect(execute.mock.calls.map(([sql]) => sql).find((sql) => sql.includes("AS matches"))).toContain("t.state IN ('RUNNING', 'FINISHED')");
  });

  it("RECORDING_WAIT_MS_boundsTheWaitBeforeRollup", () => {
    expect(RECORDING_WAIT_MS).toBe(15_000);
  });
});

describe("cycle 4 — jours repliés, quel que soit le processus", () => {
  /** Base dont le dernier jour replié est `lastRolled`. */
  function rolledDatabase(lastRolled: string | null): SqlMock {
    return jest.fn<SqlQuery>(async (sql: string) => {
      if (sql.includes("MAX(day)") && sql.includes("FROM bg_audience_days")) return [[{ day: lastRolled }]];
      if (sql.startsWith("DELETE") || sql.startsWith("INSERT")) return [{ affectedRows: 0 }];
      return [[]];
    });
  }

  function viewInserts(execute: SqlMock) {
    return execute.mock.calls.filter(([sql]) => sql.startsWith("INSERT INTO bg_audience_views"));
  }

  it("flushAudienceViews_rowsOfRolledDay_skipsThem", async () => {
    const execute = rolledDatabase("2026-11-16");
    mockDb(execute);
    await recordAudienceViews({ ip: "203.0.113.7", userAgent: "Firefox", views: [view()], now: NOW });

    // Lendemain 3 h (Paris) : le 16 est devenu repliable, un autre processus l'a replié.
    await flushAudienceViews(new Date("2026-11-17T02:00:00Z"));

    expect(viewInserts(execute)).toHaveLength(0);
  });

  it("flushAudienceViews_rowsAfterRolledDay_inserted", async () => {
    const execute = rolledDatabase("2026-11-15");
    mockDb(execute);
    await recordAudienceViews({ ip: "203.0.113.7", userAgent: "Firefox", views: [view()], now: NOW });

    await flushAudienceViews(new Date("2026-11-17T02:00:00Z"));

    expect(viewInserts(execute)).toHaveLength(1);
  });

  it("dailySalt_dayRolledByThisProcess_rejects", async () => {
    mockDb(emptyDatabase());
    // 1 h 20 à Paris le 16 : l'entretien replie le 15.
    await runMaintenance(new Date("2026-11-16T00:20:00Z"));

    // Un signalement daté d'avant la clôture (1 h 14) ne retire pas de sel pour le 15.
    await expect(dailySalt("2026-11-15", new Date("2026-11-16T00:14:00Z"))).rejects.toThrow("audience day closed");
  });

  it("recordAudienceViews_hugeOpenAgeAmongValid_keepsValidEntries", async () => {
    mockDb(emptyDatabase());

    const kept = await recordAudienceViews({
      ip: "203.0.113.7",
      userAgent: "Firefox",
      views: [view(), view({ isView: false, openedAgeMs: AUDIENCE_MAX_OPEN_AGE_MS })],
      now: NOW,
    });

    expect(kept).toBe(1);
  });

  it("runMaintenance_rollupFails_lateRowsOfDayStillRecorded", async () => {
    jest.spyOn(console, "error").mockImplementation(() => undefined);
    mockDb(
      jest.fn<SqlQuery>(async (sql: string) => {
        if (sql.includes("GROUP BY day")) throw new Error("deadlock");
        return [{ affectedRows: 0 }];
      }),
    );
    // Entretien à 1 h 20 à Paris (le 15 devient repliable), puis un signalement
    // commencé à 1 h 14 (le 15 encore ouvert ; page de 23 h 54 le 15) qui finit après.
    await expect(runMaintenance(new Date("2026-11-16T00:20:00Z"))).rejects.toThrow("deadlock");

    const kept = await recordAudienceViews({ ip: "203.0.113.7", userAgent: "Firefox", views: [view({ ageMs: 80 * 60_000 })], now: new Date("2026-11-16T00:14:00Z") });

    expect(kept).toBe(1);
  });

  it("runMaintenance_rollupSucceeds_lateRowsOfRolledDayDropped", async () => {
    mockDb(emptyDatabase());
    await runMaintenance(new Date("2026-11-16T00:20:00Z"));

    const kept = await recordAudienceViews({ ip: "203.0.113.7", userAgent: "Firefox", views: [view({ ageMs: 80 * 60_000 })], now: new Date("2026-11-16T00:14:00Z") });

    expect(kept).toBe(0);
  });
});
