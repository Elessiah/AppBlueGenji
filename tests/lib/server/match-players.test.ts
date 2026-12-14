import { describe, expect, it, jest } from "@jest/globals";
import {
  activeMemberSql,
  groupTeamPlayers,
  loadMatchPlayerIds,
  loadTeamPlayers,
  playsMatchSql,
  teamPlayersSql,
  type TeamPlayerRow,
} from "@/lib/server/tournaments/match-players";
import { fakeConnection, type SqlQuery } from "../../helpers/sql-double";

/** Règle « qui joue ce match » partagée par le verrou, l'instantané et la fenêtre « Arbitrage » (EF-31). */
describe("match-players", () => {
  it("activeMemberSql_alias_filtersMembersStillInTeam", () => {
    expect(activeMemberSql("tm")).toBe("tm.left_at IS NULL");
  });

  it("playsMatchSql_customPrefix_aliasesBothSubqueries", () => {
    const sql = playsMatchSql("m.referee_user_id", "m.team1_id", "m.team2_id", "r");

    expect(sql).toContain("FROM bg_team_members rtm");
    expect(sql).toContain("rtm.left_at IS NULL");
    expect(sql).toContain("FROM bg_teams rst");
    expect(sql).toContain("rst.solo_user_id = m.referee_user_id");
  });

  it("loadMatchPlayerIds_twoEntrants_returnsMembersAndSoloUnion", async () => {
    const execute = jest.fn<SqlQuery>().mockResolvedValue([[{ team_id: 10, user_id: 3, solo_user_id: null }, { team_id: 20, user_id: 4, solo_user_id: null }, { team_id: 20, user_id: null, solo_user_id: 3 }], []]);

    const players = await loadMatchPlayerIds(fakeConnection({ execute }), { team1_id: 10, team2_id: 20 });

    expect([...players]).toEqual([3, 4]);
    expect(execute.mock.calls[0][1]).toEqual([10, 20]);
    expect(execute.mock.calls[0][0]).toContain("tm.left_at IS NULL");
  });

  it("loadMatchPlayerIds_oneEntrantKnown_readsOnlyIt", async () => {
    const execute = jest.fn<SqlQuery>().mockResolvedValue([[], []]);

    await loadMatchPlayerIds(fakeConnection({ execute }), { team1_id: 10, team2_id: null });

    expect(execute.mock.calls[0][1]).toEqual([10]);
  });

  it("loadMatchPlayerIds_noEntrant_readsNothing", async () => {
    const execute = jest.fn<SqlQuery>();

    await expect(loadMatchPlayerIds(fakeConnection({ execute }), { team1_id: null, team2_id: null })).resolves.toEqual(new Set());

    expect(execute).not.toHaveBeenCalled();
  });

  it("loadTeamPlayers_rowsOfSeveralTeams_groupedByTeamDeduped", async () => {
    const execute = jest.fn<SqlQuery>().mockResolvedValue([
      [
        { team_id: 10, user_id: 3, solo_user_id: null },
        { team_id: 10, user_id: 3, solo_user_id: null },
        { team_id: 20, user_id: 5, solo_user_id: null },
      ],
      [],
    ]);

    const players = await loadTeamPlayers(fakeConnection({ execute }), [10, 20, 10]);

    expect(players).toEqual(new Map([[10, new Set([3])], [20, new Set([5])]]));
    expect(execute.mock.calls[0][1]).toEqual([10, 20]);
    expect(execute.mock.calls[0][0]).toContain("solo_user_id IS NOT NULL");
  });

  it("loadTeamPlayers_noTeam_readsNothing", async () => {
    const execute = jest.fn<SqlQuery>();

    await expect(loadTeamPlayers(fakeConnection({ execute }), [])).resolves.toEqual(new Map());

    expect(execute).not.toHaveBeenCalled();
  });

  it("teamPlayersSql_count_joinsFromTeamsWithOnePlaceholderPerTeamAndNoUnion", () => {
    const sql = teamPlayersSql(3);

    expect(sql).toContain("IN (?, ?, ?)");
    expect(sql).toContain("LEFT JOIN bg_team_members tm ON tm.team_id = t.id AND tm.left_at IS NULL");
    expect(sql).not.toContain("UNION");
  });

  it("groupTeamPlayers_memberAndSoloOnSameRow_countsBoth", () => {
    expect(groupTeamPlayers([{ team_id: 5, user_id: 1, solo_user_id: 2 }])).toEqual(new Map([[5, new Set([1, 2])]]));
  });

  it("groupTeamPlayers_soloOnly_countsSoloHolder", () => {
    expect(groupTeamPlayers([{ team_id: 6, user_id: null, solo_user_id: 9 }])).toEqual(new Map([[6, new Set([9])]]));
  });

  // Une ligne incomplète (double de test, colonne non lue) n'ajoute jamais
  // `NaN` aux destinataires.
  it("groupTeamPlayers_rowMissingColumns_neverAddsNaN", () => {
    const incomplete: TeamPlayerRow[] = JSON.parse('[{"team_id":8,"solo_user_id":3},{"team_id":8,"user_id":4}]');

    expect(groupTeamPlayers(incomplete)).toEqual(new Map([[8, new Set([3, 4])]]));
  });

  it("groupTeamPlayers_duplicateRows_dedupesPerTeam", () => {
    const players = groupTeamPlayers([
      { team_id: 7, user_id: 1, solo_user_id: 4 },
      { team_id: 7, user_id: 1, solo_user_id: 4 },
      { team_id: 7, user_id: 2, solo_user_id: 4 },
    ]);

    expect(players).toEqual(new Map([[7, new Set([1, 4, 2])]]));
  });
});
