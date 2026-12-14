import { afterEach, describe, expect, it, jest } from "@jest/globals";
import { fakePool, type SqlQuery } from "../../helpers/sql-double";

/**
 * `getRequestActiveTeam` : l'équipe active lue **une fois par rendu**
 * (`requestCache`) pour la barre de navigation (`docs/features/DB_PERFORMANCE.md`).
 */
type RosterModule = typeof import("@/lib/server/teams/roster");
type Memoizable = (...args: never[]) => unknown;

function loadRoster(execute: jest.Mock<SqlQuery>): RosterModule {
  jest.doMock("@/lib/server/database", () => ({ getDatabase: jest.fn(async () => fakePool({ execute })) }));
  return jest.requireActual<RosterModule>("@/lib/server/teams/roster");
}

/**
 * `cache` de React simulé comme au rendu serveur : une mémoire par fonction,
 * indexée par les arguments ; `newRequest` la vide, comme un nouveau rendu.
 */
function reactCacheDouble() {
  const memories: Map<string, unknown>[] = [];
  const cache = jest.fn(<T extends Memoizable>(fn: T): T => {
    const memory = new Map<string, unknown>();
    memories.push(memory);
    return ((...args: never[]) => {
      const key = JSON.stringify(args);
      if (!memory.has(key)) memory.set(key, fn(...args));
      return memory.get(key);
    }) as T;
  });
  return { cache, newRequest: () => memories.forEach((memory) => memory.clear()) };
}

function teamRow(userId: number) {
  return [[{ team_id: userId * 10, team_name: `Équipe ${userId}`, roles_json: '["DPS"]' }]];
}

describe("getRequestActiveTeam", () => {
  afterEach(() => {
    jest.dontMock("react");
    jest.dontMock("@/lib/server/database");
    jest.resetModules();
  });

  it("getRequestActiveTeam_activeMember_returnsSameTeamAsGetUserActiveTeam", async () => {
    jest.resetModules();
    const execute = jest.fn<SqlQuery>().mockResolvedValue([[{ team_id: 7, team_name: "Les Ours", roles_json: '["OWNER"]' }]]);
    const { getRequestActiveTeam } = loadRoster(execute);

    await expect(getRequestActiveTeam(3)).resolves.toEqual({ teamId: 7, teamName: "Les Ours", roles: ["OWNER"] });
    expect(execute).toHaveBeenCalledWith(expect.stringContaining("WHERE tm.user_id = ?"), [3]);
  });

  it("getRequestActiveTeam_noActiveTeam_returnsNull", async () => {
    jest.resetModules();
    const { getRequestActiveTeam } = loadRoster(jest.fn<SqlQuery>().mockResolvedValue([[]]));

    await expect(getRequestActiveTeam(3)).resolves.toBeNull();
  });

  it("getRequestActiveTeam_sameUserTwiceInOneRender_readsOnce", async () => {
    jest.resetModules();
    const { cache } = reactCacheDouble();
    jest.doMock("react", () => ({ ...jest.requireActual<object>("react"), cache }));
    const execute = jest.fn<SqlQuery>(async (_sql, params) => teamRow((params as number[])[0]));
    const { getRequestActiveTeam } = loadRoster(execute);

    const [first, second] = await Promise.all([getRequestActiveTeam(3), getRequestActiveTeam(3)]);

    expect(second).toEqual(first);
    expect(execute).toHaveBeenCalledTimes(1);
  });

  it("getRequestActiveTeam_twoUsersInOneRender_readsEachOwnTeam", async () => {
    jest.resetModules();
    const { cache } = reactCacheDouble();
    jest.doMock("react", () => ({ ...jest.requireActual<object>("react"), cache }));
    const execute = jest.fn<SqlQuery>(async (_sql, params) => teamRow((params as number[])[0]));
    const { getRequestActiveTeam } = loadRoster(execute);

    await expect(getRequestActiveTeam(3)).resolves.toMatchObject({ teamId: 30 });
    await expect(getRequestActiveTeam(4)).resolves.toMatchObject({ teamId: 40 });

    expect(execute.mock.calls.map(([, params]) => params)).toEqual([[3], [4]]);
  });

  it("getRequestActiveTeam_nextRender_readsAgain", async () => {
    jest.resetModules();
    const { cache, newRequest } = reactCacheDouble();
    jest.doMock("react", () => ({ ...jest.requireActual<object>("react"), cache }));
    const execute = jest.fn<SqlQuery>(async (_sql, params) => teamRow((params as number[])[0]));
    const { getRequestActiveTeam } = loadRoster(execute);

    await getRequestActiveTeam(3);
    newRequest();
    await getRequestActiveTeam(3);

    expect(execute).toHaveBeenCalledTimes(2);
  });

  it("getRequestActiveTeam_readFails_rejectsForTheCallerToCatch", async () => {
    jest.resetModules();
    const { getRequestActiveTeam } = loadRoster(jest.fn<SqlQuery>().mockRejectedValue(new Error("ECONNRESET")));

    await expect(getRequestActiveTeam(3)).rejects.toThrow("ECONNRESET");
  });
});
