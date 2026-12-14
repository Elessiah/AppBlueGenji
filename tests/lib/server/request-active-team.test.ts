import { describe, expect, it, jest } from "@jest/globals";
import { fakePool, type SqlQuery } from "../../helpers/sql-double";

/**
 * `getRequestActiveTeam` : l'équipe active lue **une fois par rendu**
 * (`requestCache`) pour la barre de navigation (`docs/features/DB_PERFORMANCE.md`).
 */
type RosterModule = typeof import("@/lib/server/teams/roster");

function loadRoster(execute: jest.Mock<SqlQuery>): RosterModule {
  jest.doMock("@/lib/server/database", () => ({ getDatabase: jest.fn(async () => fakePool({ execute })) }));
  return jest.requireActual<RosterModule>("@/lib/server/teams/roster");
}

describe("getRequestActiveTeam", () => {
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

  it("getRequestActiveTeam_reactCacheAvailable_isMemoizedPerRequest", () => {
    jest.resetModules();
    const memoized = jest.fn();
    const cache = jest.fn(() => memoized);
    jest.doMock("react", () => ({ ...jest.requireActual<object>("react"), cache }));
    const { getRequestActiveTeam } = loadRoster(jest.fn<SqlQuery>());

    expect(getRequestActiveTeam).toBe(memoized);
    jest.dontMock("react");
  });
});
