import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";

jest.mock("@/lib/server/database");
jest.mock("@/lib/server/named-lock", () =>
  jest.requireActual<typeof import("../../helpers/named-lock-passthrough")>("../../helpers/named-lock-passthrough").namedLockPassThrough(),
);
jest.mock("@/lib/server/tournaments/transaction");

import { dailySalt, resetAudienceState, runMaintenance } from "@/lib/server/audience-service";
import { getDatabase } from "@/lib/server/database";
import { BACKUP_RETENTION_DAYS } from "@/lib/shared/account-deletion-journal";
import {
  AUDIENCE_MAX_ENGAGED_MINUTES,
  AUDIENCE_RAW_RETENTION_MONTHS,
  audienceBeaconPath,
  audiencePageKey,
  type AudienceBeaconEntry,
} from "@/lib/shared/audience";
import { AudienceTracker } from "@/lib/shared/audience-tracker";
import { PRIVACY_CHANGES } from "@/lib/shared/privacy-changes";
import { PRIVACY_CHANGES_EN } from "@/lib/shared/privacy-changes-en";
import { fakePool, type SqlMock, type SqlQuery } from "../../helpers/sql-double";

/**
 * Cycle juridique 1 de `feature/stats-page` : le navigateur n'envoie que
 * l'adresse type du gabarit, les pages du personnel ne sont pas mesurées, le
 * sel d'un jour clos est oublié même si le repli échoue (il ne vit plus qu'en
 * mémoire, audit PQ m17), et l'entrée de l'historique suit les
 * constantes (`docs/features/AUDIENCE_MEASUREMENT.md`).
 */

const NOW = new Date("2026-11-16T12:00:00Z");
const ENTRY_ID = "2026-11-statistiques-frequentation-detaillees";

/** Une adresse réelle (avec identifiant) de chaque gabarit, et le gabarit attendu. */
const REAL_PATHS: readonly [string, string][] = [
  ["/", "home"],
  ["/regles", "rules"],
  ["/regles/overwatch", "rulesMode"],
  ["/classement", "ranking"],
  ["/tournois", "tournaments"],
  ["/tournois/42", "tournament"],
  ["/tournois/42/matchs/7", "match"],
  ["/tournois/42/inscrits", "tournamentOther"],
  ["/suivre/tournois/42", "follow"],
  ["/equipes", "teams"],
  ["/equipes/17", "team"],
  ["/joueurs", "players"],
  ["/joueurs/pseudo", "player"],
  ["/profil", "profile"],
  ["/connexion", "login"],
  ["/bot/docs", "bot"],
  ["/association", "association"],
  ["/benevoles", "volunteers"],
  ["/recrutement", "recruitment"],
  ["/mentions-legales", "legal"],
  ["/une-page-inconnue", "other"],
];

function mockDb(execute: SqlMock) {
  jest.mocked(getDatabase).mockResolvedValue(fakePool({ execute }));
}

/** Base vide ; `failOn` fait échouer les requêtes qui contiennent ce texte. */
function database(failOn: string | null = null): SqlMock {
  return jest.fn<SqlQuery>(async (sql: string) => {
    if (failOn !== null && sql.includes(failOn)) throw new Error("db down");
    if (sql.startsWith("DELETE") || sql.startsWith("INSERT IGNORE")) return [{ affectedRows: 0 }];
    return [[]];
  });
}

function calls(execute: SqlMock, prefix: string) {
  return execute.mock.calls.filter(([sql]) => sql.startsWith(prefix));
}

const flushPromises = () => new Promise<void>((resolve) => setImmediate(resolve));

beforeEach(() => {
  resetAudienceState();
  jest.clearAllMocks();
  jest.spyOn(console, "error").mockImplementation(() => undefined);
});

afterEach(() => {
  resetAudienceState();
  jest.restoreAllMocks();
});

describe("audienceBeaconPath", () => {
  it("audienceBeaconPath_playerPage_returnsTemplateWithoutPseudo", () => {
    expect(audienceBeaconPath("/joueurs/Pseudo-Secret")).toBe("/joueurs/0");
  });

  it("audienceBeaconPath_englishTeamPage_keepsLocalePrefix", () => {
    expect(audienceBeaconPath("/en/equipes/12")).toBe("/en/equipes/0");
    expect(audienceBeaconPath("/en")).toBe("/en");
  });

  it.each(REAL_PATHS)("audienceBeaconPath_frenchPage_%s_keepsTemplate_%s", (path, key) => {
    expect(audiencePageKey(audienceBeaconPath(path))).toEqual({ key, locale: "fr" });
  });

  it.each(REAL_PATHS)("audienceBeaconPath_englishPage_%s_keepsTemplate_%s", (path, key) => {
    expect(audiencePageKey(audienceBeaconPath(path === "/" ? "/en" : `/en${path}`))).toEqual({ key, locale: "en" });
  });

  it("audienceBeaconPath_unmeasuredPage_returnsNull", () => {
    expect(audienceBeaconPath("/admin")).toBeNull();
    expect(audienceBeaconPath("/frequentation")).toBeNull();
  });
});

describe("audiencePageKey — pages du personnel", () => {
  it("audiencePageKey_tournamentCreateAndEdit_unmeasured", () => {
    expect(audiencePageKey("/tournois/creer")).toBeNull();
    expect(audiencePageKey("/tournois/12/modifier")).toBeNull();
    expect(audiencePageKey("/en/tournois/12/modifier")).toBeNull();
  });

  it("audiencePageKey_tournamentPage_stillMeasured", () => {
    expect(audiencePageKey("/tournois/12")).toEqual({ key: "tournament", locale: "fr" });
  });
});

describe("AudienceTracker — adresse envoyée", () => {
  let clock = 0;
  let send: jest.Mock<(entries: AudienceBeaconEntry[]) => void>;

  function tracker() {
    return new AudienceTracker({
      now: () => clock,
      isVisible: () => true,
      device: () => "mobile",
      referrerHost: () => null,
      send,
    });
  }

  beforeEach(() => {
    clock = 0;
    send = jest.fn<(entries: AudienceBeaconEntry[]) => void>();
  });

  it("navigate_playerPage_sendsTemplatePathOnly", () => {
    const t = tracker();
    t.navigate("/joueurs/Pseudo-Secret");
    clock = 5000;
    t.leave();

    const sent = send.mock.calls.flatMap(([entries]) => entries);
    expect(sent.map((entry) => entry.p)).toEqual(["/joueurs/0", "/joueurs/0"]);
    expect(JSON.stringify(sent)).not.toContain("Pseudo-Secret");
  });

  it("navigate_staffTournamentEdit_sendsNothing", () => {
    const t = tracker();
    t.navigate("/tournois/12/modifier");
    clock = 5000;
    t.leave();

    expect(send).not.toHaveBeenCalled();
  });
});

describe("runMaintenance — sel et purge sans dépendre du repli", () => {
  it("runMaintenance_rollupFails_stillForgetsSaltsAndPurgesThenRejects", async () => {
    const execute = database("DATE_FORMAT(day");
    mockDb(execute);
    const lateClock = new Date("2026-11-16T00:14:00Z");
    const before = await dailySalt("2026-11-15", lateClock);

    await expect(runMaintenance(NOW)).rejects.toThrow("db down");

    // Le sel du 15 est oublié (mémoire seule, audit PQ m17) même si le repli a
    // échoué : un signalement attardé n'en retrouve pas la valeur.
    expect((await dailySalt("2026-11-15", lateClock)).equals(before)).toBe(false);
    expect(calls(execute, "DELETE FROM bg_audience_views")).toHaveLength(1);
  });

  it("runMaintenance_purgeFails_rejectsAfterForgettingSalts", async () => {
    const execute = database("DELETE FROM bg_audience_views");
    mockDb(execute);

    const before = await dailySalt("2026-11-15", new Date("2026-11-16T00:14:00Z"));

    await expect(runMaintenance(NOW)).rejects.toThrow("db down");

    expect(before).toHaveLength(32);
    await expect(dailySalt("2026-11-15", new Date("2026-11-16T00:14:00Z"))).rejects.toThrow("audience day closed");
  });
});

describe("dailySalt — aucun sel en base (audit PQ m17)", () => {
  it("dailySalt_openDay_neverTouchesDatabase", async () => {
    const execute = database();
    mockDb(execute);

    await dailySalt("2026-11-16", NOW);
    await flushPromises();

    expect(execute).not.toHaveBeenCalled();
  });

  it("runMaintenance_anyPass_neverWritesOrDeletesSaltRows", async () => {
    const execute = database();
    mockDb(execute);

    await runMaintenance(NOW);

    expect(execute.mock.calls.filter(([sql]) => sql.includes("bg_audience_salts"))).toHaveLength(0);
  });
});

describe("historique — l'entrée suit les constantes", () => {
  it("statsEntry_fr_interpolatesCurrentConstants", () => {
    const details = PRIVACY_CHANGES.find((change) => change.id === ENTRY_ID)?.details.join(" ") ?? "";

    expect(details).toContain(`chacune plafonnée à ${AUDIENCE_MAX_ENGAGED_MINUTES} minutes`);
    expect(details).toContain(`${BACKUP_RETENTION_DAYS} jours au plus`);
    expect(details).toContain(`au bout de ${AUDIENCE_RAW_RETENTION_MONTHS} mois`);
    expect(details).not.toContain("par page");
  });

  it("statsEntry_en_interpolatesCurrentConstants", () => {
    const details = PRIVACY_CHANGES_EN[ENTRY_ID]?.details.join(" ") ?? "";

    expect(details).toContain(`each capped at ${AUDIENCE_MAX_ENGAGED_MINUTES} minutes`);
    expect(details).toContain(`${BACKUP_RETENTION_DAYS} days at most`);
    expect(details).toContain(`after ${AUDIENCE_RAW_RETENTION_MONTHS} months`);
    expect(details).not.toContain("per page");
  });
});
