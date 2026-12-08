import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";

jest.mock("@/lib/server/database");
jest.mock("@/lib/server/solo-entries-service");
jest.mock("@/lib/server/stats-service");
jest.mock("@/lib/server/image-upload");
jest.mock("@/lib/server/account-deletion-journal");
jest.mock("@/lib/server/tournaments/notifications");
jest.mock("node:fs/promises", () => ({
  ...jest.requireActual<typeof import("node:fs/promises")>("node:fs/promises"),
  unlink: jest.fn(async () => undefined),
}));

import { reconcileDeletedAccounts } from "@/lib/server/users/deleted-accounts";
import { getDatabase } from "@/lib/server/database";
import { recordAccountDeletion } from "@/lib/server/account-deletion-journal";
import { publishMatchUpdatedEvent } from "@/lib/server/tournaments/notifications";
import { ANONYMOUS_PSEUDOS, SUFFIXED_ANONYMOUS_PSEUDO } from "@/lib/shared/anonymous-pseudos";
import { fakePool } from "../../helpers/sql-double";
import { clearCache } from "@/lib/server/cache";
import { LANDING_TICKER_KEY, LANDING_TTL_MS, cachedLanding } from "@/lib/server/landing-cache";
import { readFileSync } from "node:fs";
import { unlink } from "node:fs/promises";
import { join } from "node:path";

/**
 * Le rattrapage des comptes **déjà** supprimés : la règle a changé sous eux
 * (un compte n'est conservé que s'il a joué ; conservé, il porte un pseudo
 * d'emprunt), et un joueur parti ne redemandera pas sa suppression.
 */

type Account = {
  pseudo: string;
  isDeleted?: boolean;
  played?: boolean;
  organized?: boolean;
  owned?: boolean;
  isAdmin?: boolean;
  roles?: string | null;
  /** Avatars masqués par la modération (quarantaine `HIDDEN`). */
  hidden?: string[];
  /** Matchs qu'il arbitre encore, avec leur tournoi (`withdrawUserCasts`). */
  refereed?: { matchId: number; tournamentId: number; status?: string }[];
};

type Query = { userId: number | null; sql: string; params: unknown[] };

const bit = (value: unknown): number => (value ? 1 : 0);

/**
 * Ce que la lecture de repérage retient : ce que la base rendrait pour
 * `is_deleted = 1 AND (ancien pseudo OU rôle OU aucune trace)`.
 */
function needsWork(account: Account): boolean {
  if (account.isDeleted === false) return false;
  return (
    account.pseudo.startsWith("compte_supprime_")
    || Boolean(account.isAdmin)
    || (account.roles ?? null) !== null
    || !(account.played || account.organized || account.owned)
  );
}

function fakeDb(
  accounts: Record<number, Account>,
  options: {
    failFor?: number;
    rollbackFails?: boolean;
    failTermsCleanup?: boolean;
    commitFails?: boolean;
    /** Le relevé des tournois de casts de ce compte échoue (avant toute transaction). */
    failCastListingFor?: number;
    /** Un relevé complet a déjà été mené dans la journée (marqueur de `bg_settings`). */
    fullScanFresh?: boolean;
  } = {},
) {
  const queries: Query[] = [];
  const connections: {
    commit: jest.Mock<() => Promise<void>>;
    rollback: jest.Mock<() => Promise<void>>;
    release: jest.Mock<() => void>;
  }[] = [];

  const poolExecute = jest.fn(async (sql: string, params: unknown[] = []) => {
    const q = sql.replace(/\s+/g, " ").trim();
    queries.push({ userId: null, sql: q, params });
    // Relevé d'avant la transaction : les tournois dont un match nomme le compte.
    if (q.startsWith("SELECT m.tournament_id FROM bg_matches m JOIN bg_match_casters")) {
      if (options.failCastListingFor === Number(params[0])) throw new Error("DB_DOWN");
      const refereed = accounts[Number(params[0])]?.refereed ?? [];
      return [[...new Set(refereed.map((match) => match.tournamentId))].map((tournament_id) => ({ tournament_id }))];
    }
    if (options.failTermsCleanup && q.includes("SET terms_version = NULL")) throw new Error("DB_DOWN");
    if (q.startsWith("SELECT 1 FROM bg_settings")) return [options.fullScanFresh ? [{ 1: 1 }] : []];
    if (q.startsWith("SELECT u.id FROM bg_users u WHERE u.is_deleted = 1")) {
      return [
        Object.entries(accounts)
          .filter(([, account]) => needsWork(account))
          .map(([id]) => ({ id: Number(id) })),
      ];
    }
    return [[]];
  });

  const getConnection = jest.fn(async () => {
    let current: number | null = null;
    const connection = {
      execute: jest.fn(async (sql: string, params: unknown[] = []) => {
        const q = sql.replace(/\s+/g, " ").trim();
        const refereed = current === null ? [] : accounts[current]?.refereed ?? [];
        if (q.startsWith("SELECT 'C' AS kind, match_id FROM bg_match_casters")) {
          return [refereed.map((match) => ({ kind: "R", match_id: match.matchId }))];
        }
        if (q.startsWith("SELECT id, tournament_id, status, team1_id, team2_id FROM bg_matches WHERE id IN")) {
          return [
            refereed.map((match) => ({
              id: match.matchId,
              tournament_id: match.tournamentId,
              status: match.status ?? "READY",
            })),
          ];
        }
        if (q.startsWith("SELECT logo_url FROM bg_logo_quarantines")) {
          return [(current === null ? [] : accounts[current]?.hidden ?? []).map((logo_url) => ({ logo_url }))];
        }
        // Le verrou d'un tournoi (pris avant le compte) ne désigne aucun compte.
        if (q.startsWith("SELECT id FROM bg_tournaments WHERE id = ? FOR UPDATE")) {
          queries.push({ userId: null, sql: q, params });
          return [[]];
        }
        if (q.includes("FOR UPDATE")) current = Number(params[0]);
        queries.push({ userId: current, sql: q, params });
        if (options.failFor !== undefined && current === options.failFor && q.includes("AS played")) {
          throw new Error("DB_DOWN");
        }
        const account = current === null ? undefined : accounts[current];
        if (q.includes("FOR UPDATE")) {
          if (!account) return [[]];
          return [[{
            pseudo: account.pseudo,
            // Relu **sous le verrou** : un compte peut avoir été traité par un
            // autre processus entre la liste et le verrou.
            is_deleted: bit(account.isDeleted !== false),
            is_admin: bit(account.isAdmin),
            platform_roles_json: account.roles ?? null,
          }]];
        }
        if (q.includes("AS played")) {
          return [[{
            played: bit(account?.played),
            organized: bit(account?.organized),
            owned: bit(account?.owned),
          }]];
        }
        return [[]];
      }),
      beginTransaction: jest.fn(async () => {}),
      commit: jest.fn(async () => {
        if (options.commitFails) throw new Error("COMMIT_FAILED");
      }),
      rollback: jest.fn(async () => {
        if (options.rollbackFails) throw new Error("CONNECTION_LOST");
      }),
      release: jest.fn(() => {}),
    };
    connections.push(connection);
    return connection;
  });

  jest.mocked(getDatabase).mockResolvedValue(fakePool({ execute: poolExecute, getConnection }));
  return { queries, connections };
}

const writesFor = (queries: Query[], userId: number) =>
  queries.filter((q) => q.userId === userId && !q.sql.startsWith("SELECT"));

beforeEach(() => {
  jest.clearAllMocks();
  jest.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe("reconcileDeletedAccounts", () => {
  it("efface un compte supprimé qui n'a joué aucun match", async () => {
    const { queries } = fakeDb({ 5122: { pseudo: "compte_supprime_5122" } });

    expect(await reconcileDeletedAccounts()).toEqual({ erased: 1, renamed: 0, failed: 0, withdrawn: 0, forfeited: 0 });
    const writes = writesFor(queries, 5122).map((q) => q.sql);
    expect(writes.some((sql) => sql.startsWith("DELETE FROM bg_users WHERE id = ?"))).toBe(true);
    expect(writes.some((sql) => sql.startsWith("UPDATE bg_users"))).toBe(false);
  });

  // ERREUR.txt (revue sécurité #571) : comme `deleteAccountNow`, l'avatar
  // masqué part du disque avec le compte effacé, après le commit.
  it("reconcileDeletedAccounts_erasedWithHiddenAvatar_unlinksQuarantinedFileAfterCommit", async () => {
    const { connections } = fakeDb({ 5122: { pseudo: "compte_supprime_5122", hidden: ["/api/uploads/avatars/5122-abc.webp"] } });

    await reconcileDeletedAccounts();

    expect(jest.mocked(unlink)).toHaveBeenCalledTimes(1);
    expect(String(jest.mocked(unlink).mock.calls[0][0]).replace(/\\/g, "/")).toMatch(/user-5122-5122-abc\.webp$/);
    expect(connections[0].commit.mock.invocationCallOrder[0]).toBeLessThan(jest.mocked(unlink).mock.invocationCallOrder[0]);
  });

  it("reconcileDeletedAccounts_renamedAccount_unlinksNothing", async () => {
    fakeDb({ 5123: { pseudo: "compte_supprime_5123", played: true, hidden: ["/api/uploads/avatars/5123-abc.webp"] } });

    await reconcileDeletedAccounts();

    expect(jest.mocked(unlink)).not.toHaveBeenCalled();
  });

  it("reconcileDeletedAccounts_commitFails_unlinksNothing", async () => {
    fakeDb({ 5122: { pseudo: "compte_supprime_5122", hidden: ["/api/uploads/avatars/5122-abc.webp"] } }, { commitFails: true });

    await reconcileDeletedAccounts();

    expect(jest.mocked(unlink)).not.toHaveBeenCalled();
  });

  it("renomme sous un pseudo d'emprunt un compte qui a joué et porte encore l'ancien pseudo", async () => {
    const { queries } = fakeDb({ 5123: { pseudo: "compte_supprime_5123", played: true } });

    expect(await reconcileDeletedAccounts()).toEqual({ erased: 0, renamed: 1, failed: 0, withdrawn: 0, forfeited: 0 });
    const update = writesFor(queries, 5123).find((q) => q.sql.startsWith("UPDATE bg_users SET pseudo = ?"))!;
    expect(update.params[0]).toMatch(SUFFIXED_ANONYMOUS_PSEUDO);
    expect(ANONYMOUS_PSEUDOS).toContain(String(update.params[0]).slice(0, -11));
    // [pseudo, DEFAULT_LOCALE (langue remise au défaut, lot 9-3), id]
    expect(update.params[2]).toBe(5123);
    expect(writesFor(queries, 5123).some((q) => q.sql.startsWith("DELETE FROM bg_users"))).toBe(false);
  });

  it("retire les rôles de plateforme qu'une ancienne anonymisation avait laissés", async () => {
    const { queries } = fakeDb({
      9: { pseudo: "AlphaFX", played: true, roles: JSON.stringify(["ARBITRE"]) },
      10: { pseudo: "AlphaFury", played: true, isAdmin: true },
    });

    expect(await reconcileDeletedAccounts()).toEqual({ erased: 0, renamed: 2, failed: 0, withdrawn: 0, forfeited: 0 });
    for (const id of [9, 10]) {
      const update = writesFor(queries, id).find((q) => q.sql.startsWith("UPDATE bg_users SET pseudo = ?"))!;
      expect(update.sql).toContain("platform_roles_json = NULL");
      expect(update.sql).toContain("is_admin = 0");
    }
  });

  it("ne verrouille rien quand la suppression suit déjà la règle — le cas nominal", async () => {
    // Le repérage écarte le compte d'une seule lecture : aucune connexion,
    // aucun verrou, à chaque démarrage de chaque processus.
    const { queries, connections } = fakeDb({ 11: { pseudo: "AlphaGod", played: true } });

    expect(await reconcileDeletedAccounts()).toEqual({ erased: 0, renamed: 0, failed: 0, withdrawn: 0, forfeited: 0 });
    expect(writesFor(queries, 11)).toEqual([]);
    expect(connections).toHaveLength(0);
  });

  it("repère d'une seule lecture, avec les questions de la suppression", async () => {
    const { queries } = fakeDb({});

    await reconcileDeletedAccounts();

    const listing = queries.find((q) => q.sql.startsWith("SELECT u.id FROM bg_users u"))!;
    expect(listing.sql).toContain("u.is_deleted = 1");
    // Littéral, pas joker : `_` échappé dans le LIKE.
    expect(listing.sql).toContain(String.raw`u.pseudo LIKE 'compte\_supprime\_%'`);
    expect(listing.sql).toContain("u.platform_roles_json IS NOT NULL");
    expect(listing.sql).toContain("OR NOT (");
    expect(listing.sql).toContain("tm.user_id = u.id");
    expect(listing.sql).toContain("organizer_user_id = u.id");
  });

  it("ne relit pas un compte déjà en règle entre deux passages", async () => {
    // Renommé au premier passage, il n'a plus rien d'un ancien compte.
    const accounts: Record<number, Account> = { 15: { pseudo: "compte_supprime_15", played: true } };
    fakeDb(accounts);
    expect(await reconcileDeletedAccounts()).toEqual({ erased: 0, renamed: 1, failed: 0, withdrawn: 0, forfeited: 0 });

    accounts[15] = { pseudo: "AlphaOne", played: true };
    const { connections } = fakeDb(accounts);
    expect(await reconcileDeletedAccounts()).toEqual({ erased: 0, renamed: 0, failed: 0, withdrawn: 0, forfeited: 0 });
    expect(connections).toHaveLength(0);
  });

  it.each([
    ["organisé un tournoi", { organized: true }],
    ["possède une équipe", { owned: true }],
  ])("garde la ligne d'un compte qui a %s", async (_label, trace) => {
    const { queries } = fakeDb({ 12: { pseudo: "compte_supprime_12", ...trace } });

    expect(await reconcileDeletedAccounts()).toEqual({ erased: 0, renamed: 1, failed: 0, withdrawn: 0, forfeited: 0 });
    expect(writesFor(queries, 12).some((q) => q.sql.startsWith("DELETE FROM bg_users"))).toBe(false);
  });

  it("verrouille la ligne avant de lire ses traces", async () => {
    const { queries } = fakeDb({ 13: { pseudo: "compte_supprime_13" } });

    await reconcileDeletedAccounts();

    const own = queries.filter((q) => q.userId === 13);
    const lock = own.findIndex((q) => q.sql.includes("FOR UPDATE"));
    const trace = own.findIndex((q) => q.sql.includes("AS played"));
    expect(lock).toBe(0);
    expect(trace).toBeGreaterThan(lock);
  });

  it("laisse un compte qu'un autre processus a déjà traité", async () => {
    // Listé comme supprimé, puis relu vivant sous le verrou : rien à faire.
    const { queries, connections } = fakeDb({ 14: { pseudo: "Nova", isDeleted: false } });
    // La liste ne le rend pas (filtrée) : on la force à le proposer.
    jest.mocked(getDatabase).mockResolvedValue(fakePool({
      execute: jest.fn(async (sql: string) => (String(sql).includes("SELECT") && String(sql).includes("u.id") ? [[{ id: 14 }]] : [[]])),
      getConnection: (await getDatabase()).getConnection,
    }));

    expect(await reconcileDeletedAccounts()).toEqual({ erased: 0, renamed: 0, failed: 0, withdrawn: 0, forfeited: 0 });
    expect(writesFor(queries, 14)).toEqual([]);
    expect(connections[0].rollback).toHaveBeenCalled();
    expect(connections[0].commit).not.toHaveBeenCalled();
  });

  it("n'arrête pas le rattrapage sur un échec, et le reporte", async () => {
    const { queries, connections } = fakeDb(
      { 20: { pseudo: "compte_supprime_20" }, 21: { pseudo: "compte_supprime_21" } },
      { failFor: 20 },
    );

    expect(await reconcileDeletedAccounts()).toEqual({ erased: 1, renamed: 0, failed: 1, withdrawn: 0, forfeited: 0 });
    expect(connections[0].rollback).toHaveBeenCalled();
    expect(writesFor(queries, 21).some((q) => q.sql.startsWith("DELETE FROM bg_users"))).toBe(true);
    // Chaque connexion est rendue, échec compris : le pool n'en compte que 25.
    for (const connection of connections) expect(connection.release).toHaveBeenCalled();
    expect(console.error).toHaveBeenCalledTimes(1);
  });

  it("poursuit même quand l'annulation lève sur une connexion perdue", async () => {
    const { queries, connections } = fakeDb(
      { 40: { pseudo: "compte_supprime_40" }, 41: { pseudo: "compte_supprime_41" } },
      { failFor: 40, rollbackFails: true },
    );

    expect(await reconcileDeletedAccounts()).toEqual({ erased: 1, renamed: 0, failed: 1, withdrawn: 0, forfeited: 0 });
    expect(writesFor(queries, 41).some((q) => q.sql.startsWith("DELETE FROM bg_users"))).toBe(true);
    expect(connections[0].release).toHaveBeenCalled();
  });

  it("n'écrit rien au journal des suppressions : ces comptes y figurent déjà", async () => {
    fakeDb({ 30: { pseudo: "compte_supprime_30" }, 31: { pseudo: "compte_supprime_31", played: true } });

    await reconcileDeletedAccounts();

    expect(recordAccountDeletion).not.toHaveBeenCalled();
  });

  it("reconcileDeletedAccounts_erasedReferee_publishesEachTournamentOnce", async () => {
    fakeDb({
      5122: { pseudo: "compte_supprime_5122", refereed: [{ matchId: 5, tournamentId: 3 }] },
      5123: { pseudo: "compte_supprime_5123", refereed: [{ matchId: 6, tournamentId: 3 }, { matchId: 9, tournamentId: 4 }] },
    });

    await reconcileDeletedAccounts();

    expect(jest.mocked(publishMatchUpdatedEvent).mock.calls).toEqual([
      [3, { landingLive: true }],
      [4, { landingLive: true }],
    ]);
  });

  // Un arbitre ou un lien retiré d'un match joué ne change ni l'accueil ni #live.
  it("reconcileDeletedAccounts_onlyCompletedMatchTouched_publishesWithoutLandingLive", async () => {
    fakeDb({
      5124: {
        pseudo: "compte_supprime_5124",
        refereed: [
          { matchId: 5, tournamentId: 3, status: "COMPLETED" },
          { matchId: 9, tournamentId: 4 },
        ],
      },
    });

    await reconcileDeletedAccounts();

    expect(jest.mocked(publishMatchUpdatedEvent).mock.calls).toEqual([
      [3, { landingLive: false }],
      [4, { landingLive: true }],
    ]);
  });

  // Même ordre que la demande et la suppression : tournois (id croissant), puis compte.
  it("reconcileDeletedAccounts_refereedMatches_locksTheirTournamentsBeforeTheAccount", async () => {
    const { queries } = fakeDb({
      5125: {
        pseudo: "compte_supprime_5125",
        // Le relevé rend les tournois par id croissant (`ORDER BY`).
        refereed: [
          { matchId: 5, tournamentId: 30 },
          { matchId: 9, tournamentId: 40 },
        ],
      },
    });

    await reconcileDeletedAccounts();

    const locks = queries.filter((q) => q.sql.includes("FOR UPDATE"));
    expect(locks.slice(0, 3).map((q) => [q.sql.includes("bg_tournaments") ? "tournament" : "account", q.params[0]])).toEqual([
      ["tournament", 30],
      ["tournament", 40],
      ["account", 5125],
    ]);
  });

  it("reconcileDeletedAccounts_castListingFails_countedFailedAndOthersContinue", async () => {
    const { connections } = fakeDb(
      { 5126: { pseudo: "compte_supprime_5126" }, 5127: { pseudo: "compte_supprime_5127" } },
      { failCastListingFor: 5126 },
    );

    expect(await reconcileDeletedAccounts()).toMatchObject({ erased: 1, failed: 1 });
    // Aucune connexion prise pour le compte en échec : une seule transaction.
    expect(connections).toHaveLength(1);
  });

  // Revue sécurité EF-21 #526 : le bilan ne compte un geste qu'une fois commité.
  it("reconcileDeletedAccounts_commitFails_countedFailedOnlyAndViewsKept", async () => {
    clearCache();
    fakeDb({ 5122: { pseudo: "compte_supprime_5122" } }, { commitFails: true });
    const loader = jest.fn(async () => "bandeau");
    await cachedLanding(LANDING_TICKER_KEY, LANDING_TTL_MS, loader);

    const outcome = await reconcileDeletedAccounts();
    await cachedLanding(LANDING_TICKER_KEY, LANDING_TTL_MS, loader);

    expect(outcome).toMatchObject({ erased: 0, renamed: 0, failed: 1 });
    expect(loader).toHaveBeenCalledTimes(1);
  });

  // Revue sécurité EF-21 #526 : un écouteur qui lève ne casse pas le rattrapage.
  it("reconcileDeletedAccounts_publishThrows_otherTournamentsStillPublished", async () => {
    fakeDb({
      5123: { pseudo: "compte_supprime_5123", refereed: [{ matchId: 6, tournamentId: 3 }, { matchId: 9, tournamentId: 4 }] },
    });
    jest.mocked(publishMatchUpdatedEvent).mockImplementationOnce(() => {
      throw new Error("LISTENER");
    });

    const outcome = await reconcileDeletedAccounts();

    expect(outcome).toMatchObject({ erased: 1, failed: 0 });
    expect(publishMatchUpdatedEvent).toHaveBeenCalledTimes(2);
  });

  it("reconcileDeletedAccounts_failedAccount_publishesNothingForIt", async () => {
    fakeDb({ 5122: { pseudo: "compte_supprime_5122", refereed: [{ matchId: 5, tournamentId: 3 }] } }, { failFor: 5122 });

    await reconcileDeletedAccounts();

    expect(publishMatchUpdatedEvent).not.toHaveBeenCalled();
  });

  it("reconcileDeletedAccounts_accountErased_clearsLandingTeamViews", async () => {
    clearCache();
    fakeDb({ 5122: { pseudo: "compte_supprime_5122" } });
    const loader = jest.fn(async () => "bandeau");
    await cachedLanding(LANDING_TICKER_KEY, LANDING_TTL_MS, loader);

    await reconcileDeletedAccounts();
    await cachedLanding(LANDING_TICKER_KEY, LANDING_TTL_MS, loader);

    expect(loader).toHaveBeenCalledTimes(2);
  });

  it("reconcileDeletedAccounts_nothingChanged_keepsLandingViews", async () => {
    clearCache();
    fakeDb({});
    const loader = jest.fn(async () => "bandeau");
    await cachedLanding(LANDING_TICKER_KEY, LANDING_TTL_MS, loader);

    await reconcileDeletedAccounts();
    await cachedLanding(LANDING_TICKER_KEY, LANDING_TTL_MS, loader);

    expect(loader).toHaveBeenCalledTimes(1);
  });

  it("ne fait rien sans compte supprimé", async () => {
    const { connections } = fakeDb({});

    expect(await reconcileDeletedAccounts()).toEqual({ erased: 0, renamed: 0, failed: 0, withdrawn: 0, forfeited: 0 });
    expect(connections).toHaveLength(0);
  });
  it("efface l'acceptation des conditions des comptes déjà anonymisés, sans les renommer", async () => {
    const { queries, connections } = fakeDb({ 11: { pseudo: "AlphaGod", played: true } });

    await reconcileDeletedAccounts();

    const cleanup = queries.filter((q) => q.sql.includes("SET terms_version = NULL"));
    expect(cleanup).toHaveLength(1);
    expect(cleanup[0].sql).toContain("terms_accepted_at = NULL");
    expect(cleanup[0].sql).toContain("WHERE is_deleted = 1");
    // Une instruction du pool, pas une nouvelle anonymisation : aucun pseudo retiré.
    expect(cleanup[0].userId).toBeNull();
    expect(connections).toHaveLength(0);
  });

  it("poursuit le rattrapage quand cet effacement échoue", async () => {
    const { queries } = fakeDb({ 5122: { pseudo: "compte_supprime_5122" } }, { failTermsCleanup: true });

    expect(await reconcileDeletedAccounts()).toEqual({ erased: 1, renamed: 0, failed: 0, withdrawn: 0, forfeited: 0 });
    expect(queries.some((q) => q.sql.startsWith("SELECT u.id FROM bg_users u"))).toBe(true);
    expect(console.error).toHaveBeenCalled();
  });
});

/**
 * Le déclenchement, relu sur la source : il ne s'exerce qu'au démarrage du
 * serveur Next, qu'aucun test unitaire ne lance.
 */
describe("scheduleDeletedAccountsReconciliation — une fois par processus", () => {
  const source = readFileSync(join(__dirname, "..", "..", "..", "lib", "server", "database.ts"), "utf8");

  it("ne tourne que dans le serveur du site, jamais dans un script", () => {
    expect(source).toContain('if (process.env.NEXT_RUNTIME !== "nodejs") return;');
  });

  it("garde son drapeau sur globalThis : un rechargement à chaud ne relance pas la passe", () => {
    expect(source).toContain("reconciliationState.__bgDeletedAccountsReconciliation ??= import(");
    expect(source).not.toMatch(/^let deletedAccountsReconciliation/m);
  });
});

describe("la politique publiée annonce l'exception de l'entrée solo", () => {
  it("dans la modale des changements, sur /rgpd et au registre", async () => {
    const { PRIVACY_CHANGES } = await import("@/lib/shared/privacy-changes");
    const entry = PRIVACY_CHANGES.find((change) => change.id === "2026-09-suppression-pseudo-emprunt")!;
    expect(entry.details.join(" ")).toContain("tournoi individuel");
    const rgpd = readFileSync(join(__dirname, "..", "..", "..", "app", "rgpd", "page.tsx"), "utf8");
    expect(rgpd).toContain("engagé dans aucun tournoi individuel commencé");
    const register = readFileSync(
      join(__dirname, "..", "..", "..", "lib", "shared", "processing-register.ts"),
      "utf8",
    );
    expect(register).toContain("aucun engagement dans un tournoi individuel déjà commencé ou terminé");
  });
});

/** EF-62 (E66) : la question « ne laisse plus rien » ne se pose qu'une fois par jour. */
describe("reconcileDeletedAccounts — relevé complet quotidien", () => {
  const candidatesSql = (queries: Query[]) =>
    queries.find((q) => q.sql.startsWith("SELECT u.id FROM bg_users u WHERE u.is_deleted = 1"))?.sql;
  const markerWrites = (queries: Query[]) =>
    queries.filter((q) => q.sql.startsWith("INSERT INTO bg_settings"));

  it("reconcileDeletedAccounts_markerFresh_skipsCostlyBranchAndKeepsMarker", async () => {
    const { queries } = fakeDb({}, { fullScanFresh: true });

    await reconcileDeletedAccounts();

    expect(candidatesSql(queries)).not.toContain("OR NOT (");
    expect(markerWrites(queries)).toEqual([]);
  });

  it("reconcileDeletedAccounts_markerStale_fullScanThenMarks", async () => {
    const { queries } = fakeDb({});

    await reconcileDeletedAccounts();

    expect(candidatesSql(queries)).toContain("OR NOT (");
    expect(markerWrites(queries).map((q) => q.params)).toEqual([["deleted_accounts_full_scan_at"]]);
  });

  it("reconcileDeletedAccounts_fullScanWithFailure_markerNotWritten", async () => {
    const { queries } = fakeDb({ 20: { pseudo: "compte_supprime_20", played: true } }, { failFor: 20 });

    await reconcileDeletedAccounts();

    expect(markerWrites(queries)).toEqual([]);
  });
});
