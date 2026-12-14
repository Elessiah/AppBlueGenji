/**
 * Contrôle SQL des défis Discord joué par le seed (`lib/server/seed/sql-checks.ts`) :
 * il enchaîne émission et consommation réelles, et fait échouer le seed dès
 * qu'une réponse s'écarte de la règle « seul le dernier code d'un même usage vaut ».
 * Ici, les deux fonctions de défi sont simulées pour piloter chaque écart.
 */
import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import { connectionMock, fakeConnection, fakePool, type SqlQuery } from "../../../helpers/sql-double";
import { VIEWER_PARTY_SQL, viewerPartyParams } from "@/lib/server/tournaments/match-launch-info";

jest.mock("@/lib/server/users/discord-challenges", () => ({
  createDiscordLoginChallenge: jest.fn(),
  consumeDiscordLoginChallenge: jest.fn(),
}));

import {
  consumeDiscordLoginChallenge,
  createDiscordLoginChallenge,
  type DiscordChallenge,
  type DiscordLoginProof,
} from "@/lib/server/users/discord-challenges";
import {
  checkDiscordChallengeRules,
  checkLaunchPartyEquivalence,
  checkTeamPlayersEquivalence,
  SEED_CHECK_DISCORD_ID,
  seedPrefixLike,
} from "@/lib/server/seed/sql-checks";

const create = jest.mocked(createDiscordLoginChallenge);
const consume = jest.mocked(consumeDiscordLoginChallenge);

function challenge(n: number): DiscordChallenge {
  return { challengeId: n, challengeToken: `token-${n}`, code: `00000${n}`, expiresAt: new Date("2026-11-16T12:00:00Z"), siteLoginAccountsToday: n };
}

const PROOF: DiscordLoginProof = { handle: null, discordId: SEED_CHECK_DISCORD_ID };
const CLEAR_SQL = "DELETE FROM bg_discord_login_challenges WHERE discord_id = ?";

let execute: jest.Mock<SqlQuery>;

beforeEach(() => {
  create.mockReset();
  consume.mockReset();
  jest.spyOn(console, "log").mockImplementation(() => {});
  execute = jest.fn<SqlQuery>().mockResolvedValue([{ affectedRows: 0 }]);
  create
    .mockResolvedValueOnce(challenge(1))
    .mockResolvedValueOnce(challenge(2))
    .mockResolvedValueOnce(challenge(3))
    .mockResolvedValueOnce(challenge(4));
});

describe("checkDiscordChallengeRules", () => {
  it("checkDiscordChallengeRules_rulesHold_resolvesAndClearsBeforeAndAfter", async () => {
    consume.mockResolvedValueOnce(PROOF).mockResolvedValueOnce(null).mockResolvedValueOnce(PROOF);

    await expect(checkDiscordChallengeRules(fakePool({ execute }))).resolves.toBeUndefined();

    expect(execute.mock.calls).toEqual([
      [CLEAR_SQL, [SEED_CHECK_DISCORD_ID]],
      [CLEAR_SQL, [SEED_CHECK_DISCORD_ID]],
    ]);
  });

  it("checkDiscordChallengeRules_handleCodeVoidsLoginCode_throwsAndStillClears", async () => {
    consume.mockResolvedValueOnce(null);

    await expect(checkDiscordChallengeRules(fakePool({ execute }))).rejects.toThrow(
      "code de connexion suivi d'un code de tag — attendu accepté",
    );

    expect(execute).toHaveBeenCalledTimes(2);
    expect(execute).toHaveBeenLastCalledWith(CLEAR_SQL, [SEED_CHECK_DISCORD_ID]);
  });

  it("checkDiscordChallengeRules_olderLoginCodeStillValid_throws", async () => {
    consume.mockResolvedValue(PROOF);

    await expect(checkDiscordChallengeRules(fakePool({ execute }))).rejects.toThrow(
      "code de connexion remplacé par un plus récent — attendu refusé",
    );
  });

  it("checkDiscordChallengeRules_latestLoginCodeRefused_throws", async () => {
    consume.mockResolvedValueOnce(PROOF).mockResolvedValueOnce(null).mockResolvedValueOnce(null);

    await expect(checkDiscordChallengeRules(fakePool({ execute }))).rejects.toThrow(
      "dernier code de connexion — attendu accepté",
    );
  });

  it("checkDiscordChallengeRules_handleChallenge_isBoundAndUsesHandlePurpose", async () => {
    consume.mockResolvedValueOnce(PROOF).mockResolvedValueOnce(null).mockResolvedValueOnce(PROOF);

    await checkDiscordChallengeRules(fakePool({ execute }));

    expect(create).toHaveBeenNthCalledWith(2, SEED_CHECK_DISCORD_ID, "seed_check", "handle", "0:certify");
    expect(consume.mock.calls.map((call) => call[2])).toEqual(["login", "login", "login"]);
    expect(consume).toHaveBeenNthCalledWith(2, "token-3", "000003", "login");
  });
});

/**
 * `seedPrefixLike` : motif `LIKE … ESCAPE '!'` qui ne retient que les valeurs
 * commençant exactement par le préfixe, sans barre oblique inverse (sans effet
 * sous `NO_BACKSLASH_ESCAPES`).
 */
describe("seedPrefixLike", () => {
  it("seedPrefixLike_plainPrefix_appendsWildcard", () => {
    expect(seedPrefixLike("Test - ")).toBe("Test - %");
  });

  it("seedPrefixLike_likeMetacharacters_escapesEachWithBang", () => {
    expect(seedPrefixLike("Te_s%t!")).toBe("Te!_s!%t!!%");
  });
});

/**
 * `checkLaunchPartyEquivalence` : la forme réécrite des matchs du lecteur
 * (`EXISTS`) et sa forme d'origine (`IN (… UNION …)`) rendent les mêmes matchs
 * pour chaque compte du jeu de test, membres partis posés compris, dans une
 * transaction toujours annulée (`DB_PERFORMANCE.md`).
 */
describe("checkLaunchPartyEquivalence", () => {
  /** Match lançable posé (équipes 70 et 71) et les deux comptes étrangers rendus. */
  const LAUNCHABLE = { id: 900, team1_id: 70, team2_id: 71, referee_user_id: null };
  const DEPARTED = 50;
  const REJOINED = 51;

  type PartyWorld = {
    users: number[];
    rewritten: Record<number, number[]>;
    reference: Record<number, number[]>;
    launchable?: boolean;
  };

  /** Connexion de transaction qui rend, par compte, les matchs de chaque forme (`UNION` = origine). */
  function partyPool(world: PartyWorld) {
    const connection = connectionMock();
    connection.execute.mockImplementation(async (sql, params) => {
      if (sql.includes("m.referee_user_id\n")) return [world.launchable === false ? [] : [LAUNCHABLE]];
      if (sql.includes("FROM bg_users u")) return [[{ id: DEPARTED }, { id: REJOINED }]];
      if (sql.startsWith("INSERT")) return [{ affectedRows: 3 }];
      if (sql.startsWith("SELECT id FROM bg_users")) return [world.users.map((id) => ({ id }))];
      // Premier paramètre : le motif des tournois du jeu de test ; puis le compte.
      const userId = (params as number[])[1];
      const ids = (sql.includes("UNION") ? world.reference[userId] : world.rewritten[userId]) ?? [];
      return [ids.map((id) => ({ id }))];
    });
    const getConnection = jest.fn(async () => fakeConnection(connection));
    return { connection, pool: fakePool({ getConnection }) };
  }

  it("viewerPartyParams_anyUser_returnsTheUserForEveryPlaceholder", () => {
    expect(viewerPartyParams(8)).toEqual([8, 8, 8, 8]);
    expect(VIEWER_PARTY_SQL.split("?")).toHaveLength(5);
  });

  it("checkLaunchPartyEquivalence_sameMatches_resolvesWithCountsAndRollsBack", async () => {
    const { connection, pool } = partyPool({ users: [1, 2], rewritten: { 1: [4, 9] }, reference: { 1: [4, 9] }, launchable: false });

    await expect(checkLaunchPartyEquivalence(pool)).resolves.toEqual({ users: 2, parties: 1 });

    expect(connection.beginTransaction).toHaveBeenCalledTimes(1);
    expect(connection.rollback).toHaveBeenCalledTimes(1);
    expect(connection.commit).not.toHaveBeenCalled();
    expect(connection.release).toHaveBeenCalledTimes(1);
  });

  it("checkLaunchPartyEquivalence_differentMatches_throwsNamingTheAccountAndRollsBack", async () => {
    const { connection, pool } = partyPool({ users: [1, 2], rewritten: { 1: [4], 2: [5] }, reference: { 1: [4], 2: [5, 6] }, launchable: false });

    await expect(checkLaunchPartyEquivalence(pool)).rejects.toThrow("écart pour le compte 2 (réécrit [5] ≠ origine [5,6])");

    expect(connection.rollback).toHaveBeenCalledTimes(1);
    expect(connection.release).toHaveBeenCalledTimes(1);
  });

  it("checkLaunchPartyEquivalence_scope_readsOnlySeedAccountsAndSeedTournaments", async () => {
    const { connection, pool } = partyPool({ users: [1], rewritten: {}, reference: {}, launchable: false });

    await checkLaunchPartyEquivalence(pool);

    const calls = connection.execute.mock.calls;
    expect(calls.find(([sql]) => sql.startsWith("SELECT id FROM bg_users"))).toEqual([
      "SELECT id FROM bg_users WHERE pseudo LIKE ? ESCAPE '!' ORDER BY id",
      ["Test!_%"],
    ]);
    const matchReads = calls.filter(([sql]) => sql.includes("ORDER BY m.id") && sql.includes("bg_match_casters mc WHERE mc.match_id = m.id"));
    expect(matchReads.map(([sql]) => sql)).toEqual([
      expect.stringContaining("WHERE t.name LIKE ? ESCAPE '!' AND"),
      expect.stringContaining("WHERE t.name LIKE ? ESCAPE '!' AND"),
    ]);
    expect(matchReads.map(([, params]) => (params as unknown[])[0])).toEqual(["Test - %", "Test - %"]);
    expect(calls.some(([sql]) => sql.includes("\\"))).toBe(false);
  });

  it("checkLaunchPartyEquivalence_noSeedAccount_throwsAndRollsBack", async () => {
    const { connection, pool } = partyPool({ users: [], rewritten: {}, reference: {}, launchable: false });

    await expect(checkLaunchPartyEquivalence(pool)).rejects.toThrow("aucun compte dans le jeu de test");

    expect(connection.rollback).toHaveBeenCalledTimes(1);
    expect(connection.release).toHaveBeenCalledTimes(1);
  });

  // Les comptes posés partis puis entrés sont libres : un état que
  // l'application peut produire (une seule équipe active par compte).
  it("checkLaunchPartyEquivalence_launchableMatch_stagesOnlyFreeSeedAccounts", async () => {
    const { connection, pool } = partyPool({
      users: [DEPARTED, REJOINED],
      rewritten: { [REJOINED]: [900] },
      reference: { [REJOINED]: [900] },
    });

    await checkLaunchPartyEquivalence(pool);

    const strangers = connection.execute.mock.calls.find(([sql]) => sql.includes("FROM bg_users u"));
    expect(strangers?.[0]).toContain("u.is_deleted = 0");
    expect(strangers?.[0]).toContain("NOT EXISTS (SELECT 1 FROM bg_teams solo WHERE solo.solo_user_id = u.id)");
    expect(strangers?.[0]).toContain("(tm.left_at IS NULL OR tm.team_id IN (?, ?))");
    expect(strangers?.[1]).toEqual(["Test!_%", 70, 71, 900, 0]);
  });

  it("checkLaunchPartyEquivalence_launchableMatch_stagesDepartedAndRejoinedMembers", async () => {
    const { connection, pool } = partyPool({
      users: [DEPARTED, REJOINED],
      rewritten: { [REJOINED]: [900] },
      reference: { [REJOINED]: [900] },
    });

    await expect(checkLaunchPartyEquivalence(pool)).resolves.toEqual({ users: 2, parties: 1 });

    const insert = connection.execute.mock.calls.find(([sql]) => sql.startsWith("INSERT"));
    expect(insert?.[1]).toEqual([70, DEPARTED, 70, REJOINED, 71, REJOINED]);
    expect(connection.rollback).toHaveBeenCalledTimes(1);
  });

  it("checkLaunchPartyEquivalence_departedMemberStillParty_throws", async () => {
    const { pool } = partyPool({
      users: [DEPARTED, REJOINED],
      rewritten: { [DEPARTED]: [900], [REJOINED]: [900] },
      reference: { [DEPARTED]: [900], [REJOINED]: [900] },
    });

    await expect(checkLaunchPartyEquivalence(pool)).rejects.toThrow(`le compte ${DEPARTED}, parti, reste partie du match 900`);
  });

  it("checkLaunchPartyEquivalence_rejoinedMemberNotParty_throws", async () => {
    const { pool } = partyPool({ users: [DEPARTED, REJOINED], rewritten: {}, reference: {} });

    await expect(checkLaunchPartyEquivalence(pool)).rejects.toThrow(
      `le compte ${REJOINED}, entré chez l'adversaire, n'est pas partie du match 900`,
    );
  });

  it("checkLaunchPartyEquivalence_noLaunchableMatch_skipsStagingAndStillCompares", async () => {
    const { connection, pool } = partyPool({ users: [1], rewritten: { 1: [3] }, reference: { 1: [3] }, launchable: false });

    await expect(checkLaunchPartyEquivalence(pool)).resolves.toEqual({ users: 1, parties: 1 });

    expect(connection.execute.mock.calls.some(([sql]) => sql.startsWith("INSERT"))).toBe(false);
  });

  it("checkLaunchPartyEquivalence_eachForm_passesTheAccountForEveryPlaceholder", async () => {
    const { connection, pool } = partyPool({ users: [8], rewritten: {}, reference: {}, launchable: false });

    await checkLaunchPartyEquivalence(pool);

    const reads = connection.execute.mock.calls.filter(([sql]) => sql.includes("ORDER BY m.id") && sql.includes("mc.match_id = m.id"));
    expect(reads.find(([sql]) => !sql.includes("UNION"))?.[1]).toEqual(["Test - %", 8, 8, 8, 8]);
    expect(reads.find(([sql]) => sql.includes("UNION"))?.[1]).toEqual(["Test - %", 8, 8, 8, 8, 8, 8]);
  });
});

/**
 * `checkTeamPlayersEquivalence` : la jointure des joueurs d'une engagée
 * (`teamPlayersSql`) et sa forme d'origine (`UNION`) rendent les mêmes paires
 * sur les engagées du jeu de test, membres partis posés compris, dans une
 * transaction toujours annulée (`DB_PERFORMANCE.md`).
 */
describe("checkTeamPlayersEquivalence", () => {
  const LAUNCHABLE = { id: 900, team1_id: 70, team2_id: 71, referee_user_id: null };
  const DEPARTED = 50;
  const REJOINED = 51;

  type Row = { team_id: number; user_id: number | null; solo_user_id: number | null };
  type PlayersWorld = {
    teams: number[];
    rewritten: Row[];
    reference: { team_id: number; user_id: number }[];
    launchable?: boolean;
    team1?: Row[];
    team2?: Row[];
  };

  /** Connexion de transaction : engagées du jeu de test, puis chaque forme (`UNION` = origine). */
  function playersPool(world: PlayersWorld) {
    const connection = connectionMock();
    connection.execute.mockImplementation(async (sql, params) => {
      if (sql.includes("m.referee_user_id\n")) return [world.launchable === false ? [] : [LAUNCHABLE]];
      if (sql.includes("FROM bg_users u")) return [[{ id: DEPARTED }, { id: REJOINED }]];
      if (sql.startsWith("INSERT")) return [{ affectedRows: 3 }];
      if (sql.includes("FROM bg_tournament_registrations r")) return [world.teams.map((team_id) => ({ team_id }))];
      if (sql.startsWith("SELECT team1_id, team2_id FROM bg_matches")) return [[{ team1_id: 70, team2_id: 71 }]];
      if (sql.includes("UNION")) return [world.reference];
      const ids = params as number[];
      if (ids.length === 1 && ids[0] === 70) return [world.team1 ?? []];
      if (ids.length === 1 && ids[0] === 71) return [world.team2 ?? [{ team_id: 71, user_id: REJOINED, solo_user_id: null }]];
      return [world.rewritten];
    });
    const getConnection = jest.fn(async () => fakeConnection(connection));
    return { connection, pool: fakePool({ getConnection }) };
  }

  it("checkTeamPlayersEquivalence_samePairs_resolvesWithCountsAndRollsBack", async () => {
    const { connection, pool } = playersPool({
      teams: [1, 2],
      rewritten: [
        { team_id: 1, user_id: 10, solo_user_id: null },
        { team_id: 2, user_id: null, solo_user_id: 20 },
      ],
      reference: [
        { team_id: 1, user_id: 10 },
        { team_id: 2, user_id: 20 },
      ],
      launchable: false,
    });

    await expect(checkTeamPlayersEquivalence(pool)).resolves.toEqual({ teams: 2, pairs: 2 });

    expect(connection.rollback).toHaveBeenCalledTimes(1);
    expect(connection.commit).not.toHaveBeenCalled();
    expect(connection.release).toHaveBeenCalledTimes(1);
  });

  it("checkTeamPlayersEquivalence_differentPairs_throwsListingMissingAndExtraAndRollsBack", async () => {
    const { connection, pool } = playersPool({
      teams: [1],
      rewritten: [{ team_id: 1, user_id: 11, solo_user_id: null }],
      reference: [{ team_id: 1, user_id: 10 }],
      launchable: false,
    });

    await expect(checkTeamPlayersEquivalence(pool)).rejects.toThrow("écart (manquants [1:10], en trop [1:11])");

    expect(connection.rollback).toHaveBeenCalledTimes(1);
    expect(connection.release).toHaveBeenCalledTimes(1);
  });

  it("checkTeamPlayersEquivalence_noSeedTeams_throwsAndReleases", async () => {
    const { connection, pool } = playersPool({ teams: [], rewritten: [], reference: [], launchable: false });

    await expect(checkTeamPlayersEquivalence(pool)).rejects.toThrow("aucune engagée dans le jeu de test");

    expect(connection.rollback).toHaveBeenCalledTimes(1);
    expect(connection.release).toHaveBeenCalledTimes(1);
  });

  it("checkTeamPlayersEquivalence_departedMemberCounted_throws", async () => {
    const { pool } = playersPool({
      teams: [70, 71],
      rewritten: [],
      reference: [],
      team1: [{ team_id: 70, user_id: DEPARTED, solo_user_id: null }],
    });

    await expect(checkTeamPlayersEquivalence(pool)).rejects.toThrow("un membre parti est compté");
  });

  it("checkTeamPlayersEquivalence_rejoinedMemberMissingFromTeam2_throws", async () => {
    const { pool } = playersPool({ teams: [70, 71], rewritten: [], reference: [], team2: [] });

    await expect(checkTeamPlayersEquivalence(pool)).rejects.toThrow("ou un membre entré ne l'est pas");
  });

  it("checkTeamPlayersEquivalence_launchableMatch_stagesMembersAndPasses", async () => {
    const { connection, pool } = playersPool({ teams: [70, 71], rewritten: [], reference: [] });

    await expect(checkTeamPlayersEquivalence(pool)).resolves.toEqual({ teams: 2, pairs: 0 });

    const insert = connection.execute.mock.calls.find(([sql]) => sql.startsWith("INSERT"));
    expect(insert?.[1]).toEqual([70, DEPARTED, 70, REJOINED, 71, REJOINED]);
  });

  it("checkTeamPlayersEquivalence_noLaunchableMatch_skipsStagingAndStillCompares", async () => {
    const { connection, pool } = playersPool({ teams: [1], rewritten: [], reference: [], launchable: false });

    await expect(checkTeamPlayersEquivalence(pool)).resolves.toEqual({ teams: 1, pairs: 0 });

    expect(connection.execute.mock.calls.some(([sql]) => sql.startsWith("INSERT"))).toBe(false);
  });

  it("checkTeamPlayersEquivalence_scope_readsOnlyTeamsOfSeedTournaments", async () => {
    const { connection, pool } = playersPool({ teams: [1], rewritten: [], reference: [], launchable: false });

    await checkTeamPlayersEquivalence(pool);

    const teamsRead = connection.execute.mock.calls.find(([sql]) => sql.includes("FROM bg_tournament_registrations r"));
    expect(teamsRead?.[0]).toContain("WHERE t.name LIKE ? ESCAPE '!'");
    expect(teamsRead?.[1]).toEqual(["Test - %"]);
    const forms = connection.execute.mock.calls.filter(([sql]) => sql.includes("bg_team_members") && !sql.startsWith("INSERT"));
    expect(forms.map(([, params]) => params)).toEqual([[1], [1, 1]]);
  });
});
