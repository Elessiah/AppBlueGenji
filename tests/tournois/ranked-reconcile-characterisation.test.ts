import { createHash } from "node:crypto";
import { beforeEach, describe, expect, it, jest } from "@jest/globals";

/**
 * Caractérisation de `reconcileSwiss`, branche par branche : mauvais format,
 * aucune ronde posée, ronde en cours, ronde close (clôture ou ronde suivante,
 * récursion comprise), dans un tournoi simple et
 * dans une phase.
 *
 * La base simulée garde un état minimal (manche courante, rencontres encore
 * ouvertes par manche) pour que la récursion se termine comme en vrai. Chaque
 * cas relève **toutes** les requêtes et leurs paramètres, dans l'ordre, plus
 * les appels au dépôt et le résultat ; l'empreinte du relevé est comparée à
 * celle du code d'origine.
 */

jest.mock("@/lib/server/tournaments/repository");
// Avis aux engagées des manches supprimées : couverts par departed-notices.test.ts.
jest.mock("@/lib/server/tournaments/departed-notices");

import { reconcileSwiss } from "@/lib/server/tournaments/swiss";
import { createMatch, finishTournament } from "@/lib/server/tournaments/repository";
import { type SqlQuery, fakeConnection } from "../helpers/sql-double";

type World = {
  format: string;
  state: string;
  current: number;
  totalRounds: number;
  teams: number[];
  statuses?: Record<number, string>;
  matches: Record<string, unknown>[];
  incomplete: Record<number, number>;
  /** Rencontres déjà posées pour la manche relue (`readRoundPlan`). */
  plan?: Record<string, unknown>[];
  /** Rencontres portant une saisie dans la manche relue. */
  scored?: number;
};

let trace: string[] = [];
let world: World;
let nextId = 500;

function standingRows() {
  return world.teams.map((teamId, index) => {
    const status = world.statuses?.[teamId] ?? "ACTIVE";
    return { team_id: teamId, seed: index + 1, status, forfeit_round: status === "ACTIVE" ? null : 1 };
  });
}

const execute = jest.fn<SqlQuery>(async (sql, params) => {
  const text = sql.replace(/\s+/g, " ").trim();
  const values = (params ?? []) as unknown[];
  trace.push(`sql ${text} ${JSON.stringify(values)}`);

  if (text.startsWith("SELECT format, state")) {
    if (world.format === "NONE") return [[], []];
    return [
      [
        {
          format: world.format,
          state: world.state,
          swiss_total_rounds: world.totalRounds,
          swiss_current_round: world.current,
          swiss_points_win: 3,
          swiss_points_draw: 1,
          swiss_points_loss: 0,
          swiss_points_bye: 3,
          swiss_tiebreakers_json: null,
        },
      ],
      [],
    ];
  }
  if (text.startsWith("SELECT swiss_points_win")) {
    return [
      [
        {
          swiss_points_win: 3,
          swiss_points_draw: 1,
          swiss_points_loss: 0,
          swiss_points_bye: 3,
          swiss_tiebreakers_json: null,
        },
      ],
      [],
    ];
  }
  if (text.includes("FROM bg_swiss_standings")) return [standingRows(), []];
  if (text.startsWith("SELECT round_number, status")) return [world.matches, []];
  if (text.startsWith("SELECT COUNT(*) AS c FROM bg_matches")) {
    if (text.includes("status <> 'COMPLETED'")) {
      return [[{ c: world.incomplete[Number(values[2])] ?? 0 }], []];
    }
    return [[{ c: world.scored ?? 0 }], []];
  }
  if (text.startsWith("SELECT team1_id, team2_id, is_bye")) return [world.plan ?? [], []];
  if (text.startsWith("SELECT")) return [[], []];
  if (/SET swiss_current_round = \? WHERE id = \? AND/.test(text)) {
    world.current = Number(values[0]);
  }
  return [{ affectedRows: 1 }, []];
});
const connection = fakeConnection({ execute, query: jest.fn<SqlQuery>(async () => [[], []]) });

beforeEach(() => {
  jest.clearAllMocks();
  trace = [];
  nextId = 500;
  jest.mocked(createMatch).mockImplementation(async (_c, tournamentId, bracket, round, number, phaseId) => {
    nextId += 1;
    trace.push(`create ${nextId} ${tournamentId} ${bracket} ${round} ${number} ${phaseId}`);
    return nextId;
  });
  jest.mocked(finishTournament).mockImplementation(async (_c, tournamentId) => {
    trace.push(`finish ${tournamentId}`);
  });
});

function played(round: number, winner: number, loser: number) {
  return {
    round_number: round,
    status: "COMPLETED",
    team1_id: winner,
    team2_id: loser,
    winner_team_id: winner,
    loser_team_id: loser,
    is_bye: 0,
    double_forfeit: 0,
  };
}

function pending(round: number, team1: number, team2: number) {
  return {
    round_number: round,
    status: "READY",
    team1_id: team1,
    team2_id: team2,
    winner_team_id: null,
    loser_team_id: null,
    is_bye: 0,
    double_forfeit: 0,
  };
}

function digest(result: unknown): string {
  const text = `${JSON.stringify(result)}\n${trace.join("\n")}`;
  return `${trace.length}/${createHash("sha256").update(text).digest("hex").slice(0, 16)}`;
}

type Case = {
  name: string;
  world: World;
  phaseId?: number;
};

const FOUR = [11, 12, 13, 14];

const SWISS_CASES: Case[] = [
  { name: "mauvais format", world: { format: "SINGLE", state: "RUNNING", current: 1, totalRounds: 3, teams: FOUR, matches: [], incomplete: {} } },
  { name: "introuvable", world: { format: "NONE", state: "RUNNING", current: 1, totalRounds: 3, teams: FOUR, matches: [], incomplete: {} } },
  { name: "sans engagée", world: { format: "SWISS", state: "RUNNING", current: 0, totalRounds: 3, teams: [], matches: [], incomplete: {} } },
  { name: "aucune ronde, une équipe", world: { format: "SWISS", state: "RUNNING", current: 0, totalRounds: 3, teams: [11], matches: [], incomplete: {} } },
  { name: "aucune ronde, une équipe, phase", phaseId: 4, world: { format: "SWISS", state: "RUNNING", current: 0, totalRounds: 3, teams: [11], matches: [], incomplete: {} } },
  { name: "aucune ronde, quatre équipes", world: { format: "SWISS", state: "RUNNING", current: 0, totalRounds: 3, teams: FOUR, matches: [], incomplete: {} } },
  { name: "ronde en cours", world: { format: "SWISS", state: "RUNNING", current: 1, totalRounds: 3, teams: FOUR, matches: [pending(1, 11, 13), pending(1, 12, 14)], incomplete: { 1: 2 } } },
  { name: "ronde en cours, une seule active", world: { format: "SWISS", state: "RUNNING", current: 1, totalRounds: 3, teams: FOUR, statuses: { 12: "FORFEIT", 13: "FORFEIT", 14: "FORFEIT" }, matches: [pending(1, 11, 13)], incomplete: { 1: 1 } } },
  { name: "dernière ronde close", world: { format: "SWISS", state: "RUNNING", current: 3, totalRounds: 3, teams: FOUR, matches: [played(1, 11, 13), played(1, 12, 14), played(2, 11, 12), played(2, 13, 14), played(3, 11, 14), played(3, 12, 13)], incomplete: {} } },
  { name: "dernière ronde close, phase", phaseId: 4, world: { format: "SWISS", state: "RUNNING", current: 3, totalRounds: 3, teams: FOUR, matches: [played(1, 11, 13), played(1, 12, 14), played(2, 11, 12), played(2, 13, 14), played(3, 11, 14), played(3, 12, 13)], incomplete: {} } },
  { name: "ronde close, une seule active", world: { format: "SWISS", state: "RUNNING", current: 1, totalRounds: 3, teams: FOUR, statuses: { 12: "FORFEIT", 13: "FORFEIT", 14: "FORFEIT" }, matches: [played(1, 11, 13)], incomplete: {} } },
  { name: "ronde close, ronde suivante posée", world: { format: "SWISS", state: "RUNNING", current: 1, totalRounds: 3, teams: FOUR, matches: [played(1, 11, 13), played(1, 12, 14)], incomplete: { 2: 2 } } },
  { name: "ronde close, ronde suivante, phase", phaseId: 4, world: { format: "SWISS", state: "RUNNING", current: 1, totalRounds: 3, teams: FOUR, matches: [played(1, 11, 13), played(1, 12, 14)], incomplete: { 2: 2 } } },
  { name: "ronde suivante saisie, appariements périmés", world: { format: "SWISS", state: "RUNNING", current: 1, totalRounds: 3, teams: FOUR, matches: [played(1, 11, 13), played(1, 12, 14)], incomplete: {}, plan: [{ team1_id: 13, team2_id: 14, is_bye: 0 }], scored: 1 } },
  { name: "ronde en cours, suivante saisie", world: { format: "SWISS", state: "RUNNING", current: 1, totalRounds: 3, teams: FOUR, matches: [pending(1, 11, 13), pending(1, 12, 14)], incomplete: { 1: 2 }, plan: [{ team1_id: 13, team2_id: 14, is_bye: 0 }], scored: 0 } },
  { name: "terminé", world: { format: "SWISS",state: "FINISHED", current: 3, totalRounds: 3, teams: FOUR, matches: [played(1, 11, 13), played(1, 12, 14)], incomplete: {} } },
  { name: "terminé, phase", phaseId: 4, world: { format: "SWISS", state: "FINISHED", current: 3, totalRounds: 3, teams: FOUR, matches: [played(1, 11, 13), played(1, 12, 14)], incomplete: {} } },
];

// Revue #542 / EF-15 : relevés « suivante saisie » repris — la saisie de la manche se relit désormais
// par `HAS_SCORE_INPUT_SQL` partagé et sous verrou (texte de requête seul changé, même nombre d'appels).
const SWISS_GOLDEN: Record<string, string> = {
  "mauvais format": "1/520e4b583c422363",
  "introuvable": "1/520e4b583c422363",
  "sans engagée": "2/49bb3333eb0764b2",
  "aucune ronde, une équipe": "7/ced0e2d3e629ce72",
  "aucune ronde, une équipe, phase": "5/884896ef5735a0b7",
  "aucune ronde, quatre équipes": "4/d7c77178c2742be9",
  "ronde en cours": "10/a58e307224e3175c",
  "ronde en cours, une seule active": "5/accd980735c99f0b",
  "dernière ronde close": "8/78ce703d8df7a2b0",
  "dernière ronde close, phase": "6/4bf9e1b009c06406",
  "ronde close, une seule active": "8/bef0b7372eea6ee1",
  "ronde close, ronde suivante posée": "21/88235d9e2c72a5db",
  "ronde close, ronde suivante, phase": "23/1993d29997574152",
  "ronde suivante saisie, appariements périmés": "7/4e1ecad9e5a4b17d",
  "ronde en cours, suivante saisie": "12/f75cb9d8887454ef",
  "terminé": "7/bc265050d28b8898",
  "terminé, phase": "5/24dfa6ed9fd6146c",
};

describe("reconcileSwiss — relevé exact", () => {
  it.each(SWISS_CASES)("$name", async (testCase) => {
    world = structuredClone(testCase.world);
    const options = testCase.phaseId === undefined ? undefined : { phaseId: testCase.phaseId };
    const result = await reconcileSwiss(7, connection, options);
    expect(digest(result)).toBe(SWISS_GOLDEN[testCase.name]);
  });
});
