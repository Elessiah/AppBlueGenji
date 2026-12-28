import { beforeEach, describe, expect, it, jest } from "@jest/globals";

jest.mock("@/lib/server/database");
jest.mock("@/lib/server/tournaments/notifications");
jest.mock("@/lib/server/tournaments/registration");
jest.mock("@/lib/server/tournaments/repository");
jest.mock("@/lib/server/tournaments/bot-logs");
jest.mock("@/lib/server/tournaments/list-cache");
jest.mock("@/lib/server/tournaments/finalization");
jest.mock("@/lib/server/tournaments/byes");
jest.mock("@/lib/server/tournaments/scoring");
jest.mock("@/lib/server/tournaments/player-pushes");
jest.mock("@/lib/server/teams/roster");
jest.mock("@/lib/server/tournaments/player-forfeit");
jest.mock("@/lib/server/tournaments/deleted-entry-forfeit");
jest.mock("@/lib/server/tournaments/admin");
jest.mock("@/lib/server/tournaments/swiss");
jest.mock("@/lib/server/tournaments/bg-survie/reconcile");
jest.mock("@/lib/server/tournaments/bg-survie/forfeit");
jest.mock("@/lib/server/tournaments/bg-survie/penalties");
jest.mock("@/lib/server/tournaments/phases");
jest.mock("@/lib/server/tournaments/phases-repository");
jest.mock("@/lib/server/tournaments/dispute-self-resolution");

import {
  adminResolveMatchPublic,
  adminSaveMatchScoresPublic,
  applyEndurancePenaltyPublic,
  createTournament,
  forfeitDeletedEntryMatchPublic,
  forfeitOwnMatchPublic,
  forfeitTournamentTeamPublic,
  getUserEntrant,
  liftEndurancePenaltyPublic,
  registerCurrentUserTeam,
  registerGhostTeams,
  reportMatchScorePublic,
} from "@/lib/server/tournaments";
import { getDatabase } from "@/lib/server/database";
import type { MatchStatus, TournamentFormat } from "@/lib/shared/types";
import {
  publishMatchUpdatedEvent,
  publishScoreReportedEvent,
  publishScoreResolvedEvent,
  publishStandingsReplayedEvent,
  publishUpdatedEvent,
} from "@/lib/server/tournaments/notifications";
import {
  lockTournamentRow,
  registerCurrentUserTeam as registerTeamInternal,
  registerTeamsByIds,
  resolveUserEntrant,
} from "@/lib/server/tournaments/registration";
import { loadTournamentRow } from "@/lib/server/tournaments/repository";
import { getUserActiveTeam } from "@/lib/server/teams/roster";
import { discardBotLogs, flushBotLogs, queueBotLog } from "@/lib/server/tournaments/bot-logs";
import { invalidateTournamentLists } from "@/lib/server/tournaments/list-cache";
import { finalizeTournamentIfDone, resolveExpiredScoreReports } from "@/lib/server/tournaments/finalization";
import { tryAutoResolveByes } from "@/lib/server/tournaments/byes";
import { reportMatchScore } from "@/lib/server/tournaments/scoring";
import { notifyScoreToConfirm } from "@/lib/server/tournaments/player-pushes";
import { forfeitOwnMatch } from "@/lib/server/tournaments/player-forfeit";
import { forfeitDeletedEntryNextMatch, hasOpenDeletedEntryMatch } from "@/lib/server/tournaments/deleted-entry-forfeit";
import { adminResolveMatch, adminSaveMatchScores } from "@/lib/server/tournaments/admin";
import type { AdminScoreEntry } from "@/lib/server/tournaments/admin";
import { forfeitSwissTeam, reconcileSwiss } from "@/lib/server/tournaments/swiss";
import { forfeitEnduranceTeam } from "@/lib/server/tournaments/bg-survie/forfeit";
import {
  applyEndurancePenalty,
  liftEndurancePenalty,
} from "@/lib/server/tournaments/bg-survie/penalties";
import { reconcileEndurance } from "@/lib/server/tournaments/bg-survie/reconcile";
import { reconcilePhases } from "@/lib/server/tournaments/phases";
import { insertPhases } from "@/lib/server/tournaments/phases-repository";
import {
  alertSelfCorrectedResult,
  alertSelfImposedForfeit,
  alertSelfPausedValidation,
  alertSelfResolvedDispute,
} from "@/lib/server/tournaments/dispute-self-resolution";
import { connectionMock, fakeConnection, fakePool, type SqlQuery } from "../../helpers/sql-double";
import { matchRow, tournamentRow } from "../../helpers/tournament-rows";
import { mapsFor } from "../../helpers/match-maps";

/**
 * Les écritures publiques du moteur de tournois (`lib/server/tournaments/index.ts`) :
 * ce que chacune **orchestre** autour du moteur, qui est simulé ici.
 *
 * Le moteur a ses propres tests ; ce qui ne se vérifiait nulle part, c'est la
 * chaîne autour de lui — une transaction ouverte, la réconciliation de chaque
 * mode à classement, la clôture, puis **après le commit seulement** le journal,
 * l'événement de flux et le cache de liste. Un maillon oublié ne casse aucun
 * test du moteur : la manche suivante reste non appariée, ou la liste publique
 * garde un tournoi terminé dans « En cours ».
 */

type Connection = ReturnType<typeof connectionMock>;
let connection: Connection;
/** Lectures faites hors transaction, sur le pool (état d'un tournoi). */
let poolExecute: jest.Mock<SqlQuery>;

beforeEach(() => {
  jest.clearAllMocks();
  connection = connectionMock();
  connection.execute.mockResolvedValue([[], undefined]);
  poolExecute = jest.fn<SqlQuery>().mockResolvedValue([[], undefined]);
  jest.mocked(getDatabase).mockResolvedValue(
    fakePool({ execute: poolExecute, getConnection: jest.fn(async () => fakeConnection(connection)) }),
  );
  jest.mocked(queueBotLog).mockReturnValue(true);
  jest.mocked(notifyScoreToConfirm).mockResolvedValue(0);
});

/** Ordre d'appel d'un double (premier appel), pour comparer deux étapes. */
function order(mock: { mock: { invocationCallOrder: number[] } }): number {
  const first = mock.mock.invocationCallOrder[0];
  if (first === undefined) throw new Error("jamais appelé");
  return first;
}

/** Une transaction qui a abouti : commit, puis journal, rien de défait. */
function expectCommitted(): void {
  expect(connection.beginTransaction).toHaveBeenCalledTimes(1);
  expect(connection.commit).toHaveBeenCalledTimes(1);
  expect(connection.rollback).not.toHaveBeenCalled();
  expect(order(jest.mocked(flushBotLogs))).toBeGreaterThan(order(connection.commit));
  expect(connection.release).toHaveBeenCalledTimes(1);
  expect(discardBotLogs).toHaveBeenCalledTimes(1);
}

/** Une transaction défaite : rien de publié, la connexion rendue quand même. */
function expectRolledBack(): void {
  expect(connection.commit).not.toHaveBeenCalled();
  expect(connection.rollback).toHaveBeenCalledTimes(1);
  expect(flushBotLogs).not.toHaveBeenCalled();
  expect(publishUpdatedEvent).not.toHaveBeenCalled();
  expect(publishScoreReportedEvent).not.toHaveBeenCalled();
  expect(connection.release).toHaveBeenCalledTimes(1);
  expect(discardBotLogs).toHaveBeenCalledTimes(1);
}

const DAY = 86_400_000;
type Milestones = Record<"startVisibilityAt" | "registrationOpenAt" | "registrationCloseAt" | "startAt", string>;
/** Jalons relatifs à maintenant (en jours), pour un état initial indépendant de l'horloge. */
function datesFrom(open: number): Milestones {
  const at = (days: number) => new Date(Date.now() + days * DAY).toISOString();
  return {
    startVisibilityAt: at(open - 1),
    registrationOpenAt: at(open),
    registrationCloseAt: at(open + 1),
    startAt: at(open + 2),
  };
}
const DATES = datesFrom(10);

/** L'`INSERT` du tournoi, ses colonnes associées à leurs valeurs. */
function insertedTournament(): Record<string, unknown> {
  const call = connection.execute.mock.calls.find(([sql]) => sql.includes("INSERT INTO bg_tournaments"));
  if (!call) throw new Error("aucun INSERT");
  const [sql, params] = call;
  const columns = /\(([^)]*)\)\s*VALUES/.exec(sql)?.[1].split(",").map((c) => c.trim()) ?? [];
  const values = params as unknown[];
  expect(values).toHaveLength(columns.length);
  return Object.fromEntries(columns.map((column, index) => [column, values[index]]));
}

describe("createTournament", () => {
  beforeEach(() => {
    connection.execute.mockResolvedValue([{ insertId: 41 }, undefined]);
  });

  const base = {
    name: "  Coupe d'automne  ",
    description: null,
    format: "SINGLE" as const,
    maxTeams: 16,
    ...DATES,
  };

  it("écrit le tournoi, journalise et vide les listes après le commit", async () => {
    await expect(createTournament(9, base)).resolves.toBe(41);

    const row = insertedTournament();
    expect(row).toMatchObject({
      organizer_user_id: 9,
      name: "Coupe d'automne",
      game: "OW",
      participant_type: "TEAM",
      max_teams: 16,
      has_third_place_match: 0,
      swiss_total_rounds: null,
      match_format_type: null,
      match_format_draws: 0,
      endurance_playoff_format_type: null,
      referee_scheduling: 0,
    });
    expect(row.start_at).toEqual(new Date(DATES.startAt));
    expectCommitted();
    expect(queueBotLog).toHaveBeenCalledWith(expect.anything(), { kind: "tournament_created", tournamentId: 41 });
    expect(order(jest.mocked(invalidateTournamentLists))).toBeGreaterThan(order(connection.commit));
  });

  it("naît « à venir » quand les inscriptions ne sont pas ouvertes", async () => {
    await createTournament(9, base);
    expect(insertedTournament().state).toBe("UPCOMING");
  });

  it("naît inscriptions ouvertes quand leur fenêtre est déjà commencée", async () => {
    await createTournament(9, { ...base, ...datesFrom(-0.5) });
    expect(insertedTournament().state).toBe("REGISTRATION");
  });

  it("applique le barème suisse, et vaut au bye ce que vaut une victoire", async () => {
    await createTournament(9, {
      ...base,
      format: "SWISS",
      swissTotalRounds: 0,
      swissPointsWin: 2,
      swissPointsDraw: -3,
      swissPointsLoss: null,
    });

    expect(insertedTournament()).toMatchObject({
      swiss_total_rounds: 1,
      swiss_points_win: 2,
      swiss_points_draw: 0,
      swiss_points_loss: 0,
      swiss_points_bye: 2,
    });
  });

  it("ignore le barème suisse hors Ronde suisse", async () => {
    await createTournament(9, { ...base, swissTotalRounds: 7, swissPointsWin: 9 });

    expect(insertedTournament()).toMatchObject({
      swiss_total_rounds: null,
      swiss_points_win: 3,
      swiss_points_draw: 1,
      swiss_points_loss: 0,
      swiss_points_bye: 3,
    });
  });

  it("écrit le format des matchs et celui de l'arbre final en Tournoi annuel", async () => {
    await createTournament(9, {
      ...base,
      format: "BG_SURVIE",
      matchFormat: { type: "FT", value: 3, maxMaps: null, drawsAllowed: false },
      endurancePlayoffFormat: { type: "BO", value: 5, maxMaps: null, drawsAllowed: false },
      endurancePoints: 7,
      refereeScheduling: true,
    });

    expect(insertedTournament()).toMatchObject({
      match_format_type: "FT",
      match_format_value: 3,
      endurance_playoff_format_type: "BO",
      endurance_playoff_format_value: 5,
      endurance_start_points: 7,
      referee_scheduling: 1,
    });
  });

  it("n'écrit pas de format d'arbre final hors Tournoi annuel", async () => {
    await createTournament(9, {
      ...base,
      endurancePlayoffFormat: { type: "BO", value: 5, maxMaps: null, drawsAllowed: false },
    });

    expect(insertedTournament().endurance_playoff_format_type).toBeNull();
  });

  it("écrit la sortie anticipée en Tournoi annuel seulement, et seulement sur un vrai `true`", async () => {
    await createTournament(9, { ...base, format: "BG_SURVIE", enduranceEarlyExit: true });
    expect(insertedTournament().endurance_early_exit).toBe(1);

    connection.execute.mockClear();
    await createTournament(9, { ...base, format: "BG_SURVIE" });
    expect(insertedTournament().endurance_early_exit).toBe(0);

    connection.execute.mockClear();
    await createTournament(9, { ...base, enduranceEarlyExit: true });
    expect(insertedTournament().endurance_early_exit).toBe(0);
  });

  it("refuse des jalons dans le désordre, sans rien écrire", async () => {
    await expect(
      createTournament(9, { ...base, startAt: DATES.startVisibilityAt, startVisibilityAt: DATES.startAt }),
    ).rejects.toThrow("INVALID_DATE_ORDER");

    expect(connection.execute).not.toHaveBeenCalled();
    expectRolledBack();
    expect(invalidateTournamentLists).not.toHaveBeenCalled();
  });

  it("insère les phases d'un tournoi multi-phases, numérotées dans l'ordre", async () => {
    await createTournament(9, {
      ...base,
      format: "MULTI",
      phases: [{ format: "SWISS", qualifierMode: "COUNT", qualifierValue: 8 }, { format: "SINGLE" }],
    });

    expect(insertPhases).toHaveBeenCalledWith(
      expect.anything(),
      41,
      [
        expect.objectContaining({ position: 1, format: "SWISS", qualifierValue: 8 }),
        expect.objectContaining({ position: 2, format: "SINGLE" }),
      ],
    );
    expectCommitted();
  });

  it("exige la planification par l'arbitrage pour des poules, et défait la création sans elle", async () => {
    const withGroups = { ...base, format: "MULTI" as const, phases: [{ format: "GROUPS" as const, groupCount: 2, groupQualifiers: 2 }, { format: "SINGLE" as const }] };
    await expect(createTournament(9, withGroups)).rejects.toThrow("GROUPS_NEED_SCHEDULING");
    expect(insertPhases).not.toHaveBeenCalled();
    expectRolledBack();

    await expect(createTournament(9, { ...withGroups, refereeScheduling: true })).resolves.toBe(41);
    expect(insertPhases).toHaveBeenCalledTimes(1);
  });

  it("défait la création quand les phases sont invalides", async () => {
    await expect(
      createTournament(9, {
        ...base,
        format: "MULTI",
        phases: [{ format: "SWISS", qualifierMode: "COUNT", qualifierValue: 0 }, { format: "SINGLE" }],
      }),
    ).rejects.toThrow();

    expect(insertPhases).not.toHaveBeenCalled();
    expectRolledBack();
  });
});

describe("inscriptions", () => {
  it("inscrit l'équipe du joueur puis publie après le commit", async () => {
    jest.mocked(getUserActiveTeam).mockResolvedValue({ teamId: 77, teamName: "Équipe", roles: ["OWNER"] });

    await registerCurrentUserTeam(5, 12);

    expect(registerTeamInternal).toHaveBeenCalledWith(expect.anything(), 5, 12, 77);
    expectCommitted();
    expect(order(jest.mocked(publishUpdatedEvent))).toBeGreaterThan(order(connection.commit));
  });

  it("lit l'équipe du joueur sur le pool avant d'emprunter la connexion de la transaction", async () => {
    jest.mocked(getUserActiveTeam).mockResolvedValue(null);

    await registerCurrentUserTeam(5, 12);

    expect(getUserActiveTeam).toHaveBeenCalledWith(12);
    expect(order(jest.mocked(getUserActiveTeam))).toBeLessThan(order(connection.beginTransaction));
    expect(registerTeamInternal).toHaveBeenCalledWith(expect.anything(), 5, 12, null);
  });

  it("défait l'inscription refusée et la laisse remonter", async () => {
    jest.mocked(registerTeamInternal).mockRejectedValue(new Error("TOURNAMENT_FULL"));

    await expect(registerCurrentUserTeam(5, 12)).rejects.toThrow("TOURNAMENT_FULL");
    expectRolledBack();
  });

  it("inscrit un lot de fantômes en une seule transaction et un seul événement", async () => {
    await registerGhostTeams(5, [1, 2, 3]);

    expect(registerTeamsByIds).toHaveBeenCalledWith(expect.anything(), 5, [1, 2, 3]);
    expectCommitted();
    expect(publishUpdatedEvent).toHaveBeenCalledTimes(1);
  });

  it("n'inscrit aucun fantôme quand le lot échoue", async () => {
    jest.mocked(registerTeamsByIds).mockRejectedValue(new Error("TOURNAMENT_FULL"));

    await expect(registerGhostTeams(5, [1, 2])).rejects.toThrow("TOURNAMENT_FULL");
    expectRolledBack();
  });
});

describe("getUserEntrant", () => {
  it("résout l'engagé du joueur sur le tournoi lu", async () => {
    const tournament = tournamentRow({ id: 5 });
    jest.mocked(loadTournamentRow).mockResolvedValue(tournament);
    const entrant = { teamId: 3, canActForEntrant: true, canConductMatch: true };
    jest.mocked(resolveUserEntrant).mockResolvedValue(entrant);

    await expect(getUserEntrant(5, 12)).resolves.toBe(entrant);
    expect(resolveUserEntrant).toHaveBeenCalledWith(expect.anything(), tournament, 12);
    expect(connection.release).toHaveBeenCalledTimes(1);
  });

  it("lève TOURNAMENT_NOT_FOUND sur un tournoi inconnu, et rend la connexion", async () => {
    jest.mocked(loadTournamentRow).mockResolvedValue(null);

    await expect(getUserEntrant(5, 12)).rejects.toThrow("TOURNAMENT_NOT_FOUND");
    expect(resolveUserEntrant).not.toHaveBeenCalled();
    expect(connection.release).toHaveBeenCalledTimes(1);
  });
});

describe("écritures d'un engagé — report de score, forfait sur sa manche", () => {
  /** État du tournoi lu avant puis après la transaction. */
  function statesBeforeAfter(before: string | null, after: string | null): void {
    poolExecute
      .mockResolvedValueOnce([before ? [{ state: before }] : [], undefined])
      .mockResolvedValueOnce([after ? [{ state: after }] : [], undefined]);
  }

  it("rejoue un report annulé par un interblocage, et seulement celui-là (MAP_SCORES.md)", async () => {
    poolExecute.mockResolvedValue([[{ state: "RUNNING" }], undefined]);
    const deadlock = Object.assign(new Error("Deadlock found when trying to get lock"), { code: "ER_LOCK_DEADLOCK" });
    jest.mocked(reportMatchScore).mockRejectedValueOnce(deadlock).mockResolvedValueOnce(true);

    // Le rejeu validé dit si le match est clos.
    await expect(reportMatchScorePublic(5, 70, 12, mapsFor(3, 1))).resolves.toEqual({ completed: true });
    expect(reportMatchScore).toHaveBeenCalledTimes(2);

    jest.mocked(reportMatchScore).mockReset();
    jest.mocked(reportMatchScore).mockRejectedValue(new Error("NOT_IN_MATCH"));
    await expect(reportMatchScorePublic(5, 70, 12, mapsFor(3, 1))).rejects.toThrow("NOT_IN_MATCH");
    expect(reportMatchScore).toHaveBeenCalledTimes(1);
    jest.mocked(reportMatchScore).mockReset();
  });

  it("ne garde pas le « clos » d'un essai annulé au commit quand le rejeu attend l'adversaire", async () => {
    poolExecute.mockResolvedValue([[{ state: "RUNNING" }], undefined]);
    const deadlock = Object.assign(new Error("Deadlock found when trying to get lock"), { code: "ER_LOCK_DEADLOCK" });
    jest.mocked(connection.commit).mockRejectedValueOnce(deadlock);
    jest.mocked(reportMatchScore).mockResolvedValueOnce(true).mockResolvedValueOnce(false);

    await expect(reportMatchScorePublic(5, 70, 12, mapsFor(3, 1))).resolves.toEqual({ completed: false });
    expect(reportMatchScore).toHaveBeenCalledTimes(2);
    jest.mocked(reportMatchScore).mockReset();
  });

  it("réconcilie chaque mode, clôt, puis publie et prévient l'adversaire", async () => {
    statesBeforeAfter("RUNNING", "RUNNING");

    await reportMatchScorePublic(5, 70, 12, mapsFor(3, 1));

    expect(reportMatchScore).toHaveBeenCalledWith(expect.anything(), 5, 70, 12, mapsFor(3, 1), undefined, undefined);
    const chain = [
      reportMatchScore,
      resolveExpiredScoreReports,
      tryAutoResolveByes,
      reconcileSwiss,
      reconcileEndurance,
      reconcilePhases,
      finalizeTournamentIfDone,
    ].map((fn) => order(jest.mocked(fn)));
    expect([...chain].sort((a, b) => a - b)).toEqual(chain);
    expect(order(connection.commit)).toBeGreaterThan(chain.at(-1) ?? 0);
    expectCommitted();
    expect(publishScoreReportedEvent).toHaveBeenCalledWith(5, 70);
    expect(notifyScoreToConfirm).toHaveBeenCalledWith(70);
  });

  it("ne vide pas la liste quand l'état n'a pas bougé", async () => {
    statesBeforeAfter("RUNNING", "RUNNING");

    await reportMatchScorePublic(5, 70, 12, mapsFor(3, 1));

    expect(invalidateTournamentLists).not.toHaveBeenCalled();
  });

  it("vide la liste quand le score a clos le tournoi", async () => {
    statesBeforeAfter("RUNNING", "FINISHED");

    await reportMatchScorePublic(5, 70, 12, mapsFor(3, 1));

    expect(invalidateTournamentLists).toHaveBeenCalledTimes(1);
  });

  it("ne fait pas échouer un score enregistré quand l'état ne se relit pas", async () => {
    poolExecute
      .mockResolvedValueOnce([[{ state: "RUNNING" }], undefined])
      .mockRejectedValueOnce(new Error("DB_DOWN"));
    jest.mocked(reportMatchScore).mockResolvedValueOnce(false);

    // Le report attend l'adversaire : l'échec de relecture ne le dit pas clos.
    await expect(reportMatchScorePublic(5, 70, 12, mapsFor(3, 1))).resolves.toEqual({ completed: false });
    expect(invalidateTournamentLists).not.toHaveBeenCalled();
  });

  it("défait tout et ne publie rien quand le report est refusé", async () => {
    jest.mocked(reportMatchScore).mockRejectedValue(new Error("NOT_TEAM_MATCH_LEADER"));

    await expect(reportMatchScorePublic(5, 70, 12, mapsFor(3, 1))).rejects.toThrow("NOT_TEAM_MATCH_LEADER");

    expect(finalizeTournamentIfDone).not.toHaveBeenCalled();
    expect(notifyScoreToConfirm).not.toHaveBeenCalled();
    expectRolledBack();
  });

  it("passe le forfait d'un engagé par la même chaîne", async () => {
    jest.mocked(forfeitOwnMatch).mockResolvedValue({ forfeitTeamId: 3 });

    await forfeitOwnMatchPublic(5, 70, 12);

    expect(forfeitOwnMatch).toHaveBeenCalledWith(expect.anything(), 5, 70, 12);
    expect(order(jest.mocked(finalizeTournamentIfDone))).toBeGreaterThan(order(jest.mocked(forfeitOwnMatch)));
    expectCommitted();
    expect(publishScoreReportedEvent).toHaveBeenCalledWith(5, 70);
  });

  it("forfeitDeletedEntryMatchPublic_matchForfeited_publishesResolvedWithoutConfirmPush", async () => {
    jest.mocked(hasOpenDeletedEntryMatch).mockResolvedValue(true);
    jest.mocked(forfeitDeletedEntryNextMatch).mockResolvedValue(70);

    expect(await forfeitDeletedEntryMatchPublic(5, 40)).toBe(70);

    expect(forfeitDeletedEntryNextMatch).toHaveBeenCalledWith(expect.anything(), 5, 40);
    expectCommitted();
    expect(publishScoreResolvedEvent).toHaveBeenCalledWith(5, 70);
    expect(publishScoreReportedEvent).not.toHaveBeenCalled();
    expect(notifyScoreToConfirm).not.toHaveBeenCalled();
  });

  it("forfeitDeletedEntryMatchPublic_noOpenMatchOnPrecheck_nullWithoutTransaction", async () => {
    jest.mocked(hasOpenDeletedEntryMatch).mockResolvedValue(false);

    expect(await forfeitDeletedEntryMatchPublic(5, 40)).toBeNull();

    expect(connection.beginTransaction).not.toHaveBeenCalled();
    expect(forfeitDeletedEntryNextMatch).not.toHaveBeenCalled();
    expect(publishScoreResolvedEvent).not.toHaveBeenCalled();
  });

  it("forfeitDeletedEntryMatchPublic_nothingToDo_nullAndNoEvent", async () => {
    jest.mocked(hasOpenDeletedEntryMatch).mockResolvedValue(true);
    jest.mocked(forfeitDeletedEntryNextMatch).mockResolvedValue(null);

    expect(await forfeitDeletedEntryMatchPublic(5, 40)).toBeNull();

    expect(publishScoreReportedEvent).not.toHaveBeenCalled();
    expect(notifyScoreToConfirm).not.toHaveBeenCalled();
  });
});

describe("adminSaveMatchScoresPublic", () => {
  // ERREUR.txt EF-15 : « Enregistrer » ne clôt jamais un match — aucun rejeu
  // (ils ne lisent que des matchs COMPLETED), aucune relecture de la ligne, et
  // l'instantané seul est republié.
  const saved = matchRow({ id: 70, tournament_id: 8, team1_id: 3, team2_id: 4 });
  /** Tournoi du match, lu avant la transaction (`saveTargetTournament`). */
  const target = (head: Record<string, unknown> = {}) =>
    connection.execute.mockResolvedValue([
      [{ tournament_id: 8, team1_id: 3, team2_id: 4, status: "READY", format: "SWISS", ...head }],
      undefined,
    ]);

  beforeEach(() => {
    target();
  });

  it("enregistre sans rien réconcilier ni relire, et ne republie que l'instantané", async () => {
    jest.mocked(adminSaveMatchScores).mockResolvedValueOnce({ saved, paused: false, pausedNow: false });

    await adminSaveMatchScoresPublic(70, { maps: mapsFor(2, 1), userId: 1 });

    expect(adminSaveMatchScores).toHaveBeenCalledWith(expect.anything(), 70, {
      maps: mapsFor(2, 1),
      userId: 1,
    });
    for (const fn of [reconcileSwiss, reconcileEndurance, reconcilePhases, finalizeTournamentIfDone]) {
      expect(fn).not.toHaveBeenCalled();
    }
    // Une seule lecture à part, celle du tournoi du match — rien n'est relu.
    expect(connection.execute).toHaveBeenCalledTimes(1);
    expectCommitted();
    expect(publishMatchUpdatedEvent).toHaveBeenCalledWith(8, { landingLive: true });
    expect(order(jest.mocked(publishMatchUpdatedEvent))).toBeGreaterThan(order(connection.commit));
    expect(publishScoreResolvedEvent).not.toHaveBeenCalled();
    expect(publishUpdatedEvent).not.toHaveBeenCalled();
    expect(invalidateTournamentLists).not.toHaveBeenCalled();
  });

  it("défait la sauvegarde refusée", async () => {
    // Match supprimé pendant l'attente du verrou (réappariement d'une manche).
    jest.mocked(adminSaveMatchScores).mockRejectedValue(new Error("MATCH_NOT_FOUND"));

    await expect(adminSaveMatchScoresPublic(70, { maps: mapsFor(2, 1), userId: 1 })).rejects.toThrow("MATCH_NOT_FOUND");
    expectRolledBack();
  });

  // Revue perf #542 : le tournoi **d'abord**, en toute première instruction de
  // la transaction (ordre des réconciliations et de la programmation) — une
  // réconciliation qui détruit la manche de ce match pour la réapparier ne peut
  // plus effacer une saisie commitée entre-temps, et le match n'est jamais
  // verrouillé pendant l'attente du tournoi.
  it("adminSave_locksTournamentFirstInTransaction", async () => {
    jest.mocked(adminSaveMatchScores).mockResolvedValueOnce({ saved, paused: false, pausedNow: false });

    await adminSaveMatchScoresPublic(70, { maps: mapsFor(2, 1), userId: 1 });

    expect(lockTournamentRow).toHaveBeenCalledWith(fakeConnection(connection), 8);
    expect(order(jest.mocked(lockTournamentRow))).toBeGreaterThan(order(connection.beginTransaction));
    expect(order(jest.mocked(lockTournamentRow))).toBeLessThan(order(jest.mocked(adminSaveMatchScores)));
  });

  // Revue perf #542 : seules les réconciliations de ces formats détruisent une
  // manche non close — eux seuls imposent le verrou du tournoi.
  it.each<[TournamentFormat]>([["SWISS"], ["BG_SURVIE"], ["MULTI"]])(
    "adminSave_roundRebuildingFormat_%s_locksTournament",
    async (format) => {
      target({ format });
      jest.mocked(adminSaveMatchScores).mockResolvedValueOnce({ saved, paused: false, pausedNow: false });

      await adminSaveMatchScoresPublic(70, { maps: mapsFor(2, 1), userId: 1 });

      expect(lockTournamentRow).toHaveBeenCalledWith(fakeConnection(connection), 8);
    },
  );

  // En élimination, la saisie map par map ne prend que le verrou du match :
  // les matchs d'une même manche ne se sérialisent pas sur le tournoi.
  it.each<[TournamentFormat]>([["SINGLE"], ["DOUBLE"]])(
    "adminSave_eliminationFormat_%s_savesWithoutTournamentLock",
    async (format) => {
      target({ format });
      jest.mocked(adminSaveMatchScores).mockResolvedValueOnce({ saved, paused: false, pausedNow: false });

      await adminSaveMatchScoresPublic(70, { maps: mapsFor(2, 1), userId: 1 });

      expect(lockTournamentRow).not.toHaveBeenCalled();
      expect(adminSaveMatchScores).toHaveBeenCalledTimes(1);
      expectCommitted();
    },
  );

  it("adminSave_preReadOutsideTransaction", async () => {
    jest.mocked(adminSaveMatchScores).mockResolvedValueOnce({ saved, paused: false, pausedNow: false });

    await adminSaveMatchScoresPublic(70, { maps: mapsFor(2, 1), userId: 1 });

    const [sql, params] = connection.execute.mock.calls[0];
    expect(String(sql).replace(/\s+/g, " ")).toBe(
      "SELECT m.tournament_id, m.team1_id, m.team2_id, m.status, COALESCE(p.format, t.format) AS format FROM bg_matches m JOIN bg_tournaments t ON t.id = m.tournament_id LEFT JOIN bg_tournament_phases p ON p.id = m.phase_id AND p.tournament_id = m.tournament_id WHERE m.id = ? LIMIT 1",
    );
    expect(params).toEqual([70]);
    expect(order(connection.execute)).toBeLessThan(order(connection.beginTransaction));
  });

  it("adminSave_matchMissing_rejectsWithoutTransaction", async () => {
    connection.execute.mockResolvedValue([[], undefined]);

    await expect(adminSaveMatchScoresPublic(70, { maps: mapsFor(2, 1), userId: 1 })).rejects.toThrow("MATCH_NOT_FOUND");

    expect(connection.beginTransaction).not.toHaveBeenCalled();
    expect(lockTournamentRow).not.toHaveBeenCalled();
    expect(adminSaveMatchScores).not.toHaveBeenCalled();
    // Aucune transaction ouverte : pas de `ROLLBACK` pour rien (revue perf #542).
    expect(connection.rollback).not.toHaveBeenCalled();
    expect(connection.release).toHaveBeenCalledTimes(1);
  });

  it("adminSave_matchCompleted_rejectsWithoutWaitingTournament", async () => {
    target({ status: "COMPLETED" });

    await expect(adminSaveMatchScoresPublic(70, { maps: mapsFor(2, 1), userId: 1 })).rejects.toThrow(
      "MATCH_ALREADY_COMPLETED",
    );

    expect(lockTournamentRow).not.toHaveBeenCalled();
    expect(adminSaveMatchScores).not.toHaveBeenCalled();
  });

  it("adminSave_matchWithoutEntrants_rejectsWithoutWaitingTournament", async () => {
    target({ team2_id: null });

    await expect(adminSaveMatchScoresPublic(70, { maps: mapsFor(2, 1), userId: 1 })).rejects.toThrow("MATCH_NOT_READY");

    expect(lockTournamentRow).not.toHaveBeenCalled();
    expect(adminSaveMatchScores).not.toHaveBeenCalled();
  });

  // Revue perf #542 : une saisie qui ne tient pas sur le match se refuse sur
  // la lecture préalable, sans transaction ni attente du tournoi.
  it("adminSave_forfeitOfForeignTeam_rejectsWithoutWaitingTournament", async () => {
    await expect(adminSaveMatchScoresPublic(70, { forfeitTeamId: 9 })).rejects.toThrow("INVALID_FORFEIT_TEAM_ID");

    expect(connection.beginTransaction).not.toHaveBeenCalled();
    expect(lockTournamentRow).not.toHaveBeenCalled();
    expect(adminSaveMatchScores).not.toHaveBeenCalled();
    expect(connection.rollback).not.toHaveBeenCalled();
  });

  it("adminSave_malformedEntry_rejectsWithoutWaitingTournament", async () => {
    const entry = JSON.parse('{"maps":"x","userId":1}') as AdminScoreEntry;

    await expect(adminSaveMatchScoresPublic(70, entry)).rejects.toThrow("INVALID_REQUEST");

    expect(connection.beginTransaction).not.toHaveBeenCalled();
    expect(lockTournamentRow).not.toHaveBeenCalled();
    expect(adminSaveMatchScores).not.toHaveBeenCalled();
  });

  // Revue sécurité #542 (cycle 4) : un ROLLBACK raté ne masque pas
  // l'interblocage (rejoué), et la connexion n'est jamais rendue au pool avec
  // une transaction peut-être ouverte.
  it("adminSave_rollbackFailsAfterDeadlock_stillRetriesAndCommits", async () => {
    const rollbackLog = jest.spyOn(console, "error").mockImplementation(() => undefined);
    jest
      .mocked(adminSaveMatchScores)
      .mockRejectedValueOnce(Object.assign(new Error("Deadlock found when trying to get lock"), { code: "ER_LOCK_DEADLOCK" }))
      .mockResolvedValueOnce({ saved, paused: false, pausedNow: false });
    connection.rollback.mockRejectedValueOnce(new Error("Connection lost: The server closed the connection."));

    await adminSaveMatchScoresPublic(70, { maps: mapsFor(2, 1), userId: 1 });

    expect(adminSaveMatchScores).toHaveBeenCalledTimes(2);
    expect(connection.commit).toHaveBeenCalledTimes(1);
    expect(rollbackLog).toHaveBeenCalledTimes(1);
    rollbackLog.mockRestore();
  });

  it("adminSave_rollbackFailsAfterRefusal_propagatesCodeAndDestroysConnection", async () => {
    const rollbackLog = jest.spyOn(console, "error").mockImplementation(() => undefined);
    jest.mocked(adminSaveMatchScores).mockRejectedValue(new Error("MATCH_NOT_FOUND"));
    connection.rollback.mockRejectedValue(new Error("Connection lost: The server closed the connection."));

    await expect(adminSaveMatchScoresPublic(70, { maps: mapsFor(2, 1), userId: 1 })).rejects.toThrow("MATCH_NOT_FOUND");

    expect(connection.destroy).toHaveBeenCalledTimes(1);
    expect(connection.release).not.toHaveBeenCalled();
    rollbackLog.mockRestore();
  });
});

describe("adminResolveMatchPublic", () => {
  it("tranche le match, enchaîne la chaîne entière puis publie", async () => {
    connection.execute.mockResolvedValue([[{ tournament_id: 8 }], undefined]);

    await adminResolveMatchPublic(70, { forfeitTeamId: 3 });

    expect(adminResolveMatch).toHaveBeenCalledWith(expect.anything(), 70, { forfeitTeamId: 3 });
    expect(tryAutoResolveByes).toHaveBeenCalledWith(expect.anything(), 8);
    expect(finalizeTournamentIfDone).toHaveBeenCalledWith(expect.anything(), 8);
    expect(order(jest.mocked(finalizeTournamentIfDone))).toBeGreaterThan(order(jest.mocked(reconcilePhases)));
    expectCommitted();
    expect(publishScoreReportedEvent).toHaveBeenCalledWith(8, 70);
    expect(invalidateTournamentLists).toHaveBeenCalledTimes(1);
  });

  it("transmet le double forfait au moteur", async () => {
    connection.execute.mockResolvedValue([[{ tournament_id: 8 }], undefined]);

    await adminResolveMatchPublic(70, { doubleForfeit: true });

    expect(adminResolveMatch).toHaveBeenCalledWith(expect.anything(), 70, { doubleForfeit: true });
  });

  it("rejoue un arbitrage annulé par un interblocage (MAP_SCORES.md)", async () => {
    connection.execute.mockResolvedValue([[{ tournament_id: 8 }], undefined]);
    const deadlock = Object.assign(new Error("Deadlock found when trying to get lock"), { code: "ER_LOCK_DEADLOCK" });
    jest.mocked(adminResolveMatch).mockRejectedValueOnce(deadlock).mockResolvedValueOnce(undefined);

    await adminResolveMatchPublic(70, { maps: mapsFor(2, 1), userId: 1 });

    expect(adminResolveMatch).toHaveBeenCalledTimes(2);
    expect(connection.rollback).toHaveBeenCalledTimes(1);
  });

  it("lève MATCH_NOT_FOUND sans rien trancher", async () => {
    await expect(adminResolveMatchPublic(70, { maps: mapsFor(1, 0), userId: 1 })).rejects.toThrow("MATCH_NOT_FOUND");

    expect(adminResolveMatch).not.toHaveBeenCalled();
    expect(alertSelfResolvedDispute).not.toHaveBeenCalled();
    expectRolledBack();
  });

  // Arbitre qui joue (`SCORE_DISPUTE_LOCK.md`) : le litige se lit sous verrou,
  // l'alerte part après le commit, avec l'arbitre de la session.
  const actor = { id: 9, pseudo: "Sifflet" };
  const disputedHead = {
    tournament_id: 8,
    team1_id: 3,
    team2_id: 4,
    status: "AWAITING_CONFIRMATION",
    team1_report_score: 2,
    team2_report_score: 1,
  };

  it("lit le litige sous verrou, sans jointure, avant de trancher", async () => {
    connection.execute.mockResolvedValueOnce([[], undefined]);
    connection.execute.mockResolvedValue([[disputedHead], undefined]);

    await adminResolveMatchPublic(70, { forfeitTeamId: 3 }, actor);

    // Hors poules : le premier appel lit la phase, hors transaction (`beginMatchWrite`).
    const [sql] = connection.execute.mock.calls[1];
    expect(String(sql)).toMatch(/FROM bg_matches WHERE id = \? LIMIT 1 FOR UPDATE$/);
    expect(String(sql)).not.toMatch(/JOIN/);
    expect(order(connection.execute)).toBeLessThan(order(jest.mocked(adminResolveMatch)));
  });

  it("transmet un litige tranché à l'alerte, après le commit", async () => {
    connection.execute.mockResolvedValue([[disputedHead], undefined]);

    await adminResolveMatchPublic(70, { forfeitTeamId: 3 }, actor);

    expect(alertSelfResolvedDispute).toHaveBeenCalledWith(
      { matchId: 70, tournamentId: 8, team1Id: 3, team2Id: 4, playedAt: null },
      actor,
    );
    expect(order(jest.mocked(alertSelfResolvedDispute))).toBeGreaterThan(order(connection.commit));
  });

  it("rend la main sans attendre l'envoi de l'alerte (l'arbitre n'attend pas les notifications)", async () => {
    connection.execute.mockResolvedValue([[disputedHead], undefined]);
    // Une alerte qui ne finit jamais : l'arbitrage doit quand même aboutir.
    jest.mocked(alertSelfResolvedDispute).mockReturnValueOnce(new Promise<boolean>(() => undefined));

    await expect(adminResolveMatchPublic(70, { forfeitTeamId: 3 }, actor)).resolves.toBeUndefined();
    expect(alertSelfResolvedDispute).toHaveBeenCalledTimes(1);
  });

  it("n'alerte personne hors litige (report seul ou aucun)", async () => {
    for (const reports of [
      { team1_report_score: 2, team2_report_score: null },
      { team1_report_score: null, team2_report_score: null },
    ]) {
      connection.execute.mockResolvedValue([[{ ...disputedHead, ...reports }], undefined]);
      await adminResolveMatchPublic(70, { forfeitTeamId: 3 }, actor);
    }
    expect(alertSelfResolvedDispute).not.toHaveBeenCalled();
  });

  it("n'alerte personne sans arbitre transmis", async () => {
    connection.execute.mockResolvedValue([[disputedHead], undefined]);
    await adminResolveMatchPublic(70, { forfeitTeamId: 3 });

    expect(alertSelfResolvedDispute).not.toHaveBeenCalled();
    expect(alertSelfCorrectedResult).not.toHaveBeenCalled();
  });

  // Renverser un résultat acquis (un litige tranché par un arbitre neutre, par
  // exemple) n'est pas plus silencieux que trancher le litige.
  const outcome = { team1_score: 2, team2_score: 1, winner_team_id: 3, forfeit_team_id: null, double_forfeit: 0 };
  const completed = {
    ...disputedHead,
    ...outcome,
    status: "COMPLETED",
    team1_report_score: null,
    team2_report_score: null,
    team1_reported_at: null,
    team2_reported_at: null,
  };

  it("transmet la correction d'un match déjà tranché à l'alerte de correction, après le commit", async () => {
    connection.execute.mockResolvedValueOnce([[], undefined]); // hors poules (`beginMatchWrite`)
    connection.execute.mockResolvedValueOnce([[completed], undefined]);
    // Après l'arbitrage : l'issue a changé (vainqueur renversé).
    connection.execute.mockResolvedValueOnce([[{ ...outcome, team1_score: 1, team2_score: 2, winner_team_id: 4 }], undefined]);
    connection.execute.mockResolvedValue([[{ tournament_id: 8 }], undefined]);

    await adminResolveMatchPublic(70, { forfeitTeamId: 3 }, actor);

    expect(alertSelfCorrectedResult).toHaveBeenCalledWith(
      { matchId: 70, tournamentId: 8, team1Id: 3, team2Id: 4, playedAt: null },
      actor,
    );
    expect(alertSelfResolvedDispute).not.toHaveBeenCalled();
    expect(order(jest.mocked(alertSelfCorrectedResult))).toBeGreaterThan(order(connection.commit));
  });

  it("revalider le même résultat n'est pas une correction : aucune alerte", async () => {
    connection.execute.mockResolvedValueOnce([[], undefined]); // hors poules (`beginMatchWrite`)
    connection.execute.mockResolvedValueOnce([[completed], undefined]);
    connection.execute.mockResolvedValueOnce([[{ ...outcome, double_forfeit: null }], undefined]);
    connection.execute.mockResolvedValue([[{ tournament_id: 8 }], undefined]);

    await adminResolveMatchPublic(70, { forfeitTeamId: 3 }, actor);

    expect(alertSelfCorrectedResult).not.toHaveBeenCalled();
  });

  it("n'alerte personne quand l'arbitrage est défait", async () => {
    connection.execute.mockResolvedValue([[disputedHead], undefined]);
    jest.mocked(adminResolveMatch).mockRejectedValueOnce(new Error("DRAW_NOT_ALLOWED"));

    await expect(adminResolveMatchPublic(70, { forfeitTeamId: 3 }, actor)).rejects.toThrow("DRAW_NOT_ALLOWED");
    expect(alertSelfResolvedDispute).not.toHaveBeenCalled();
    expectRolledBack();
  });
});

// Poules : leurs matchs se jouent en parallèle et la réconciliation relit toute
// la phase sous verrou. Le match d'abord, les scores simultanés s'interbloquaient
// au-delà de ce que le rejeu absorbe (`GROUP_STAGE.md` § Verrous).
describe("abandon en poules — état du tournoi", () => {
  it("tournoi terminé sur ses poules : refusé, rien n'est écrit ni rejoué", async () => {
    connection.execute.mockImplementation(async (sql) =>
      String(sql).includes("bg_tournament_phases")
        ? [[{ id: 5, format: "GROUPS" }], undefined]
        : [[{ format: "MULTI", state: "FINISHED" }], undefined],
    );

    await expect(forfeitTournamentTeamPublic(8, 3)).rejects.toThrow("TOURNAMENT_NOT_RUNNING");

    expect(connection.execute.mock.calls.some(([sql]) => /UPDATE/.test(String(sql)))).toBe(false);
    expect(reconcilePhases).not.toHaveBeenCalled();
    expectRolledBack();
  });
});

describe("résultat d'un match de poule — verrou du tournoi d'abord", () => {
  const leader = { teamId: 3, canActForEntrant: true, canConductMatch: true };
  beforeEach(() => {
    jest.mocked(reportMatchScore).mockReset().mockResolvedValue(true);
    jest.mocked(resolveUserEntrant).mockResolvedValue(leader);
  });

  /** La lecture hors transaction trouve une phase `GROUPS`, ou rien. */
  function poolPhase(found: boolean, status: MatchStatus = "READY"): void {
    connection.execute.mockImplementation(async (sql) =>
      String(sql).includes("p.format = 'GROUPS'") && !found
        ? [[], undefined]
        : [[{ tournament_id: 8, phase_id: 5, team1_id: 3, team2_id: 4, status, participant_type: "TEAM" }], undefined],
    );
  }
  const writes: [string, () => Promise<unknown>, () => number][] = [
    [
      "score d'un engagé",
      () => reportMatchScorePublic(8, 70, 12, mapsFor(3, 1)),
      () => order(jest.mocked(reportMatchScore)),
    ],
    [
      "arbitrage",
      () => adminResolveMatchPublic(70, { forfeitTeamId: 3 }),
      () => order(jest.mocked(adminResolveMatch)),
    ],
  ];

  it.each(writes)("%s : phase lue hors transaction, tournoi verrouillé avant toute lecture", async (_name, write, engineAt) => {
    poolPhase(true);
    await write();

    expect(lockTournamentRow).toHaveBeenCalledWith(fakeConnection(connection), 8);
    const lock = order(jest.mocked(lockTournamentRow));
    const [phaseRead, ...inTransaction] = connection.execute.mock.invocationCallOrder;
    expect(phaseRead).toBeLessThan(order(connection.beginTransaction));
    expect(lock).toBeGreaterThan(order(connection.beginTransaction));
    for (const call of [...inTransaction, engineAt()]) expect(call).toBeGreaterThan(lock);
    // Puis les matchs de la phase, avant toute lecture ordinaire : un « Prêt »
    // validé après la naissance de l'image ferait refuser leur relecture.
    const [sql, params] = connection.execute.mock.calls[1];
    expect(String(sql)).toMatch(/FROM bg_matches FORCE INDEX \(idx_bg_matches_phase_round\)\s+WHERE tournament_id = \? AND phase_id = \? FOR UPDATE$/);
    expect(params).toEqual([8, 5]);
  });

  it.each([
    ["sans engagée", { ...leader, teamId: null }],
    ["d'une équipe tierce", { ...leader, teamId: 9 }],
    ["sans rôle pour mener le match", { ...leader, canConductMatch: false }],
  ])("joueur %s : refusé sans verrouiller la phase", async (_name, entrant) => {
    poolPhase(true);
    jest.mocked(resolveUserEntrant).mockResolvedValue(entrant);
    jest.mocked(reportMatchScore).mockRejectedValue(new Error("NOT_IN_MATCH"));

    await expect(reportMatchScorePublic(8, 70, 12, mapsFor(3, 1))).rejects.toThrow("NOT_IN_MATCH");

    expect(lockTournamentRow).not.toHaveBeenCalled();
    expect(connection.execute.mock.calls.some(([sql]) => /FOR UPDATE/.test(String(sql)))).toBe(false);
  });

  it("forfait d'un engagé : même tri que son score", async () => {
    poolPhase(true);
    await forfeitOwnMatchPublic(8, 70, 12);
    expect(lockTournamentRow).toHaveBeenCalledWith(fakeConnection(connection), 8);

    jest.mocked(lockTournamentRow).mockClear();
    jest.mocked(resolveUserEntrant).mockResolvedValue({ ...leader, teamId: 9 });
    await forfeitOwnMatchPublic(8, 70, 12);
    expect(lockTournamentRow).not.toHaveBeenCalled();
  });

  it("capitaine : son score verrouille la phase, son forfait (sans qualité pour engager l'équipe) non", async () => {
    poolPhase(true);
    jest.mocked(resolveUserEntrant).mockResolvedValue({ ...leader, canActForEntrant: false });

    await forfeitOwnMatchPublic(8, 70, 12);
    expect(lockTournamentRow).not.toHaveBeenCalled();
    await reportMatchScorePublic(8, 70, 12, mapsFor(3, 1));
    expect(lockTournamentRow).toHaveBeenCalledWith(fakeConnection(connection), 8);
  });

  it("match déjà tranché : un joueur ne verrouille pas la phase, l'arbitrage si", async () => {
    poolPhase(true, "COMPLETED");
    jest.mocked(reportMatchScore).mockRejectedValue(new Error("MATCH_ALREADY_COMPLETED"));

    await expect(reportMatchScorePublic(8, 70, 12, mapsFor(3, 1))).rejects.toThrow("MATCH_ALREADY_COMPLETED");
    expect(lockTournamentRow).not.toHaveBeenCalled();
    await adminResolveMatchPublic(70, { forfeitTeamId: 3 });
    expect(lockTournamentRow).toHaveBeenCalledWith(fakeConnection(connection), 8);
  });

  it("score d'un engagé : un match d'un autre tournoi ne verrouille pas ce dernier", async () => {
    poolPhase(false);
    await reportMatchScorePublic(9, 70, 12, mapsFor(3, 1));

    const [sql, params] = connection.execute.mock.calls[0];
    expect(String(sql)).toContain("AND m.tournament_id = ?");
    expect(params).toEqual([70, 9]);
  });

  it.each(writes)("%s : hors poules, le tournoi n'est pas verrouillé d'abord", async (_name, write, engineAt) => {
    poolPhase(false);
    await write();

    expect(engineAt()).toBeGreaterThan(order(connection.beginTransaction));
    expect(lockTournamentRow).not.toHaveBeenCalled();
  });
});

describe("adminSaveMatchScoresPublic — suspension de la validation d'office", () => {
  const actor = { id: 9, pseudo: "Sifflet" };
  const savedRow = { tournament_id: 8, team1_id: 3, team2_id: 4 };
  // Ligne relue par le moteur dans sa transaction : la couche publique ne relit plus.
  const saved = matchRow({ id: 70, tournament_id: 8, team1_id: 3, team2_id: 4 });

  it("rend ce que le moteur dit de la suspension", async () => {
    connection.execute.mockResolvedValue([[savedRow], undefined]);

    jest.mocked(adminSaveMatchScores).mockResolvedValueOnce({ saved, paused: true, pausedNow: true });
    await expect(adminSaveMatchScoresPublic(70, { maps: mapsFor(2, 1), userId: 1 })).resolves.toBe(true);
    jest.mocked(adminSaveMatchScores).mockResolvedValueOnce({ saved, paused: false, pausedNow: false });
    await expect(adminSaveMatchScoresPublic(70, { maps: mapsFor(2, 1), userId: 1 })).resolves.toBe(false);
  });

  // Arbitre qui joue (`SCORE_DISPUTE_LOCK.md`, décision du 2026-10-20) : la
  // suspension qu'il pose avertit les autres membres du staff, après le commit.
  it("transmet la suspension posée par cette saisie à l'alerte, après le commit", async () => {
    connection.execute.mockResolvedValue([[savedRow], undefined]);
    jest.mocked(adminSaveMatchScores).mockResolvedValueOnce({ saved, paused: true, pausedNow: true });

    await adminSaveMatchScoresPublic(70, { maps: mapsFor(2, 1), userId: 9 }, actor);

    expect(alertSelfPausedValidation).toHaveBeenCalledWith(
      { matchId: 70, tournamentId: 8, team1Id: 3, team2Id: 4, playedAt: null },
      actor,
    );
    expect(order(jest.mocked(alertSelfPausedValidation))).toBeGreaterThan(order(connection.commit));
  });

  it("n'alerte pas à chaque saisie d'une validation déjà suspendue, ni sans suspension", async () => {
    connection.execute.mockResolvedValue([[savedRow], undefined]);
    jest.mocked(adminSaveMatchScores).mockResolvedValueOnce({ saved, paused: true, pausedNow: false });
    await adminSaveMatchScoresPublic(70, { maps: mapsFor(2, 1), userId: 9 }, actor);
    jest.mocked(adminSaveMatchScores).mockResolvedValueOnce({ saved, paused: false, pausedNow: false });
    await adminSaveMatchScoresPublic(70, { maps: mapsFor(2, 1), userId: 9 }, actor);

    expect(alertSelfPausedValidation).not.toHaveBeenCalled();
  });

  it("n'alerte personne quand la saisie est défaite", async () => {
    connection.execute.mockResolvedValue([[savedRow], undefined]);
    jest.mocked(adminSaveMatchScores).mockRejectedValueOnce(new Error("MATCH_ALREADY_COMPLETED"));

    await expect(adminSaveMatchScoresPublic(70, { maps: mapsFor(2, 1), userId: 9 }, actor)).rejects.toThrow(
      "MATCH_ALREADY_COMPLETED",
    );
    expect(alertSelfPausedValidation).not.toHaveBeenCalled();
  });

  it("rend la main sans attendre l'envoi de l'alerte", async () => {
    connection.execute.mockResolvedValue([[savedRow], undefined]);
    jest.mocked(adminSaveMatchScores).mockResolvedValueOnce({ saved, paused: true, pausedNow: true });
    jest.mocked(alertSelfPausedValidation).mockReturnValueOnce(new Promise<boolean>(() => undefined));

    await expect(adminSaveMatchScoresPublic(70, { maps: mapsFor(2, 1), userId: 9 }, actor)).resolves.toBe(true);
  });
});

describe("forfeitTournamentTeamPublic — manche close par un abandon imposé", () => {
  const actor = { id: 9, pseudo: "Sifflet" };
  const reportedAt = new Date("2026-10-20T18:00:00Z");
  const match70 = { id: 70, team1_id: 3, team2_id: 4, team1_reported_at: null, team2_reported_at: reportedAt };

  /** Réponses : manches ouvertes, leur verrou par clé, format, puis manches closes. */
  function script(open: unknown[], locked: unknown[], settled: unknown[]): void {
    connection.execute.mockResolvedValueOnce([open, undefined]);
    if (open.length > 0) connection.execute.mockResolvedValueOnce([locked, undefined]);
    connection.execute.mockResolvedValueOnce([[{ format: "SWISS" }], undefined]);
    if (locked.length > 0) connection.execute.mockResolvedValueOnce([settled, undefined]);
  }

  it("verrouille le tournoi en toute première instruction", async () => {
    connection.execute.mockResolvedValueOnce([[{ format: "SWISS" }], undefined]);

    await forfeitTournamentTeamPublic(5, 3);

    expect(order(jest.mocked(lockTournamentRow))).toBeLessThan(order(connection.execute));
    expect(lockTournamentRow).toHaveBeenCalledWith(expect.anything(), 5);
  });

  it("verrouille les seules manches ouvertes de l'engagé, par clé primaire, et alerte sur celles que l'abandon clôt, après le commit", async () => {
    script(
      [{ id: 70 }, { id: 71 }, { id: 72 }],
      [match70, { id: 71, team1_id: 6, team2_id: 3, team1_reported_at: null, team2_reported_at: null }, { id: 72, team1_id: 3, team2_id: null }],
      [{ id: 70 }],
    );

    await forfeitTournamentTeamPublic(5, 3, null, actor);

    const [openSql, openParams] = connection.execute.mock.calls[0];
    expect(String(openSql)).not.toMatch(/FOR UPDATE/);
    expect(openParams).toEqual([5, 3, 3]);
    const [lockSql, lockParams] = connection.execute.mock.calls[1];
    // Revérifiée sous verrou : une manche close entre-temps par les joueurs n'est pas imputée à l'abandon.
    expect(String(lockSql)).toMatch(/WHERE id IN \(\?, \?, \?\) AND status <> 'COMPLETED'\s+FOR UPDATE$/);
    expect(String(lockSql)).not.toMatch(/JOIN/);
    expect(lockParams).toEqual([70, 71, 72]);
    const [settledSql, settledParams] = connection.execute.mock.calls[3];
    expect(String(settledSql)).toContain("status = 'COMPLETED'");
    // Une manche sans adversaire connu (72) n'est pas retenue.
    expect(settledParams).toEqual([70, 71]);
    expect(alertSelfImposedForfeit).toHaveBeenCalledTimes(1);
    // Seul l'adversaire de l'équipe retirée (4) profite de l'abandon ; la
    // manche est datée par son report, lu avant que l'abandon ne l'efface.
    expect(alertSelfImposedForfeit).toHaveBeenCalledWith(
      { matchId: 70, tournamentId: 5, team1Id: 3, team2Id: 4, playedAt: reportedAt },
      actor,
      [4],
    );
    expect(order(jest.mocked(alertSelfImposedForfeit))).toBeGreaterThan(order(connection.commit));
  });

  it("ne cherche aucune manche pour l'abandon d'un joueur (pas d'arbitrage)", async () => {
    connection.execute.mockResolvedValueOnce([[{ format: "SWISS" }], undefined]);

    await forfeitTournamentTeamPublic(5, 3, 12).catch(() => undefined);

    for (const [sql] of connection.execute.mock.calls) expect(String(sql)).not.toMatch(/FOR UPDATE/);
    expect(alertSelfImposedForfeit).not.toHaveBeenCalled();
  });

  it("n'alerte personne quand l'abandon est défait", async () => {
    script([{ id: 70 }], [match70], []);
    jest.mocked(forfeitSwissTeam).mockRejectedValueOnce(new Error("TEAM_ALREADY_OUT"));

    await expect(forfeitTournamentTeamPublic(5, 3, null, actor)).rejects.toThrow("TEAM_ALREADY_OUT");
    expect(alertSelfImposedForfeit).not.toHaveBeenCalled();
    expectRolledBack();
  });

  it("rejoue un abandon annulé par un interblocage, et n'alerte qu'une fois", async () => {
    const deadlock = Object.assign(new Error("Deadlock found when trying to get lock"), { code: "ER_LOCK_DEADLOCK" });
    connection.execute.mockResolvedValueOnce([[{ id: 70 }], undefined]);
    connection.execute.mockResolvedValueOnce([[match70], undefined]);
    connection.execute.mockResolvedValueOnce([[{ format: "SWISS" }], undefined]);
    jest.mocked(forfeitSwissTeam).mockRejectedValueOnce(deadlock);
    script([{ id: 70 }], [match70], [{ id: 70 }]);

    await forfeitTournamentTeamPublic(5, 3, null, actor);

    expect(forfeitSwissTeam).toHaveBeenCalledTimes(2);
    expect(connection.rollback).toHaveBeenCalledTimes(1);
    expect(alertSelfImposedForfeit).toHaveBeenCalledTimes(1);
  });

  it("sans manche ouverte, ni verrou de manche ni alerte", async () => {
    script([], [], []);

    await forfeitTournamentTeamPublic(5, 3, null, actor);

    expect(connection.execute).toHaveBeenCalledTimes(2);
    expect(alertSelfImposedForfeit).not.toHaveBeenCalled();
  });

  it("n'alerte pas pour une manche que l'abandon ne clôt pas", async () => {
    script([{ id: 70 }], [match70], []);

    await forfeitTournamentTeamPublic(5, 3, null, actor);

    expect(alertSelfImposedForfeit).not.toHaveBeenCalled();
  });
});

describe("forfeitTournamentTeamPublic — aiguillage par format", () => {
  /** Réponses successives : format du tournoi, puis phase courante éventuelle. */
  function formats(format: string, phase?: { id: number; format: string } | null): void {
    connection.execute.mockResolvedValueOnce([[{ format }], undefined]);
    if (phase !== undefined) connection.execute.mockResolvedValueOnce([phase ? [phase] : [], undefined]);
  }

  it("confie l'abandon au moteur suisse, hors phase", async () => {
    formats("SWISS");

    await forfeitTournamentTeamPublic(5, 3);

    expect(forfeitSwissTeam).toHaveBeenCalledWith(5, 3, expect.anything(), 0);
    expect(reconcilePhases).not.toHaveBeenCalled();
    expect(queueBotLog).toHaveBeenCalledWith(expect.anything(), { kind: "forfeit", tournamentId: 5, teamId: 3 });
    expectCommitted();
    expect(publishUpdatedEvent).toHaveBeenCalledWith(5);
  });

  it("suit le format de la phase courante d'un tournoi multi-phases, puis réconcilie", async () => {
    formats("MULTI", { id: 22, format: "SWISS" });

    await forfeitTournamentTeamPublic(5, 3);

    expect(forfeitSwissTeam).toHaveBeenCalledWith(5, 3, expect.anything(), 22);
    expect(order(jest.mocked(reconcilePhases))).toBeGreaterThan(order(jest.mocked(forfeitSwissTeam)));
    expectCommitted();
  });

  it("refuse l'abandon pendant une phase à élimination", async () => {
    formats("MULTI", { id: 24, format: "SINGLE" });

    await expect(forfeitTournamentTeamPublic(5, 3)).rejects.toThrow("FORMAT_WITHOUT_FORFEIT");
    expectRolledBack();
    expect(queueBotLog).not.toHaveBeenCalled();
  });

  it("refuse l'abandon d'un tournoi multi-phases sans phase courante", async () => {
    formats("MULTI", null);

    await expect(forfeitTournamentTeamPublic(5, 3)).rejects.toThrow("FORMAT_WITHOUT_FORFEIT");
  });

  it("refuse l'abandon en élimination directe", async () => {
    formats("DOUBLE");

    await expect(forfeitTournamentTeamPublic(5, 3)).rejects.toThrow("FORMAT_WITHOUT_FORFEIT");
    expect(forfeitSwissTeam).not.toHaveBeenCalled();
    expect(forfeitEnduranceTeam).not.toHaveBeenCalled();
  });

  it("refuse l'abandon d'un tournoi introuvable", async () => {
    await expect(forfeitTournamentTeamPublic(5, 3)).rejects.toThrow("FORMAT_WITHOUT_FORFEIT");
    expectRolledBack();
  });
});

describe("pénalités d'endurance", () => {
  it("journalise le motif tel que le moteur l'a stocké", async () => {
    jest.mocked(applyEndurancePenalty).mockResolvedValue({ reason: "Retard" });

    await applyEndurancePenaltyPublic(5, 3, 2, "  Retard  ", 99);

    expect(applyEndurancePenalty).toHaveBeenCalledWith(5, 3, 2, "  Retard  ", 99, expect.anything());
    expect(queueBotLog).toHaveBeenCalledWith(expect.anything(), {
      kind: "endurance_penalty",
      tournamentId: 5,
      teamId: 3,
      points: 2,
      reason: "Retard",
    });
    expectCommitted();
    expect(publishUpdatedEvent).toHaveBeenCalledWith(5);
  });

  it("défait une pénalité refusée par le moteur", async () => {
    jest.mocked(applyEndurancePenalty).mockRejectedValue(new Error("ENDURANCE_PLAYOFFS_STARTED"));

    await expect(applyEndurancePenaltyPublic(5, 3, 2, "Retard", 99)).rejects.toThrow("ENDURANCE_PLAYOFFS_STARTED");
    expect(queueBotLog).not.toHaveBeenCalled();
    expectRolledBack();
  });

  it("journalise le retrait avec l'engagé et le montant relus avant l'effacement", async () => {
    jest.mocked(liftEndurancePenalty).mockResolvedValue({ teamId: 3, points: 2 });

    await liftEndurancePenaltyPublic(5, 61);

    expect(liftEndurancePenalty).toHaveBeenCalledWith(5, 61, expect.anything());
    expect(queueBotLog).toHaveBeenCalledWith(expect.anything(), {
      kind: "endurance_penalty_lifted",
      tournamentId: 5,
      teamId: 3,
      points: 2,
    });
    expectCommitted();
  });

  it("défait un retrait refusé", async () => {
    jest.mocked(liftEndurancePenalty).mockRejectedValue(new Error("PENALTY_NOT_FOUND"));

    await expect(liftEndurancePenaltyPublic(5, 61)).rejects.toThrow("PENALTY_NOT_FOUND");
    expectRolledBack();
  });

  it("liftPenalty_refused_publishesNothing", async () => {
    jest.mocked(liftEndurancePenalty).mockRejectedValue(new Error("PENALTY_NOT_FOUND"));

    await expect(liftEndurancePenaltyPublic(5, 61)).rejects.toThrow("PENALTY_NOT_FOUND");

    expect(publishStandingsReplayedEvent).not.toHaveBeenCalled();
  });

  // Revue perf #542 : comme l'annulation d'un abandon, aucun résultat de match
  // ne change — ni classement du site ni statistiques à rebâtir.
  it("liftPenalty_nominal_invalidatesTargetedCachesOnly", async () => {
    jest.mocked(liftEndurancePenalty).mockResolvedValue({ teamId: 3, points: 2 });

    await liftEndurancePenaltyPublic(5, 61);

    expect(publishStandingsReplayedEvent).toHaveBeenCalledWith(5);
    expect(order(jest.mocked(publishStandingsReplayedEvent))).toBeGreaterThan(order(connection.commit));
    expect(publishUpdatedEvent).not.toHaveBeenCalled();
  });

  // ERREUR.txt EF-15 : les manches postérieures sont lues verrouillées ; un
  // report concurrent forme un interblocage, rejoué comme partout ailleurs.
  it("liftPenalty_deadlock_retriesWholeTransaction", async () => {
    jest
      .mocked(liftEndurancePenalty)
      .mockRejectedValueOnce(Object.assign(new Error("Deadlock found when trying to get lock"), { code: "ER_LOCK_DEADLOCK" }))
      .mockResolvedValueOnce({ teamId: 3, points: 2 });

    await liftEndurancePenaltyPublic(5, 61);

    expect(liftEndurancePenalty).toHaveBeenCalledTimes(2);
    expect(connection.rollback).toHaveBeenCalledTimes(1);
    expect(connection.commit).toHaveBeenCalledTimes(1);
    expect(publishStandingsReplayedEvent).toHaveBeenCalledTimes(1);
  });

  // Revue sécurité #542 : un ROLLBACK raté ne masque pas l'erreur d'origine.
  it("liftPenalty_rollbackFailsAfterDeadlock_stillRetries", async () => {
    jest
      .mocked(liftEndurancePenalty)
      .mockRejectedValueOnce(Object.assign(new Error("Deadlock found when trying to get lock"), { code: "ER_LOCK_DEADLOCK" }))
      .mockResolvedValueOnce({ teamId: 3, points: 2 });
    const rollbackLog = jest.spyOn(console, "error").mockImplementation(() => undefined);
    connection.rollback.mockRejectedValueOnce(new Error("Connection lost: The server closed the connection."));

    await liftEndurancePenaltyPublic(5, 61);

    expect(liftEndurancePenalty).toHaveBeenCalledTimes(2);
    expect(connection.commit).toHaveBeenCalledTimes(1);
    expect(rollbackLog).toHaveBeenCalledTimes(1);
    rollbackLog.mockRestore();
  });

  it("liftPenalty_rollbackFailsAfterRefusal_propagatesRefusalCode", async () => {
    jest.mocked(liftEndurancePenalty).mockRejectedValue(new Error("PENALTY_NOT_FOUND"));
    const rollbackLog = jest.spyOn(console, "error").mockImplementation(() => undefined);
    connection.rollback.mockRejectedValue(new Error("Connection lost: The server closed the connection."));

    await expect(liftEndurancePenaltyPublic(5, 61)).rejects.toThrow("PENALTY_NOT_FOUND");
    expect(connection.destroy).toHaveBeenCalledTimes(1);
    expect(connection.release).not.toHaveBeenCalled();
    expect(rollbackLog).toHaveBeenCalledTimes(1);
    rollbackLog.mockRestore();
  });

  // ERREUR.txt EF-15 (revue) : tournoi tenu, manches verrouillées — l'attente
  // d'un détenteur qui ne demande jamais le tournoi est bornée, puis rendue ;
  // le verrou du tournoi lui-même (revue #542) s'attend sans borne.
  // (la borne elle-même entoure la lecture des manches : `laterRoundHasScoreInput`,
  // round-progress-later-rounds.test.ts).
  // Revue #542 : la lecture bornée (simulée ici) remet elle-même le délai ;
  // le retour au pool n'ajoute aucune requête.
  // Revue perf #542 : le verrou du tournoi est la lecture verrouillée de sa
  // ligne par le moteur (`loadTournament(…, true)`) — plus de `lockTournamentRow`
  // qui la doublait.
  it("liftPenalty_nominal_engineLockIsFirstStatementInTransaction", async () => {
    jest.mocked(liftEndurancePenalty).mockResolvedValue({ teamId: 3, points: 2 });

    await liftEndurancePenaltyPublic(5, 61);

    expect(connection.query).not.toHaveBeenCalled();
    expect(connection.release).toHaveBeenCalledTimes(1);
    expect(lockTournamentRow).not.toHaveBeenCalled();
    expect(connection.beginTransaction.mock.invocationCallOrder[0]).toBeLessThan(
      jest.mocked(liftEndurancePenalty).mock.invocationCallOrder[0],
    );
    expectCommitted();
  });

  it("liftPenalty_businessRefusal_notRetried", async () => {
    jest.mocked(liftEndurancePenalty).mockRejectedValue(new Error("ENDURANCE_ROUND_ALREADY_PLAYED"));

    await expect(liftEndurancePenaltyPublic(5, 61)).rejects.toThrow("ENDURANCE_ROUND_ALREADY_PLAYED");
    expect(liftEndurancePenalty).toHaveBeenCalledTimes(1);
  });
});
