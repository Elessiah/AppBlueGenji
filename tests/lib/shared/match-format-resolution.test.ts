import { describe, expect, it } from "@jest/globals";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { PLAYOFF_ROUND_OFFSET } from "@/lib/shared/bg-survie/rounds";
import type { MatchFormat } from "@/lib/shared/match-format";
import {
  GROUP_TIEBREAK_FORMAT,
  phaseFormatsFromRow,
  resolveMatchFormat,
  singleFinalRound,
  type MatchFormatSource,
} from "@/lib/shared/match-format-resolution";

const FT2: MatchFormat = { type: "FT", value: 2 };
const FT3: MatchFormat = { type: "FT", value: 3 };
const POOL: MatchFormat = { type: "FT", value: 3, maxMaps: 4, drawsAllowed: true };
const BO5: MatchFormat = { type: "BO", value: 5 };

const shortStrike: MatchFormatSource = {
  format: "MULTI",
  matchFormat: BO5,
  endurancePlayoffFormat: null,
  phases: [
    { id: 10, format: "GROUPS", matchFormat: POOL },
    { id: 11, format: "SINGLE", matchFormat: FT2, finalFormat: FT3, entrants: 4 },
  ],
};
const slot = (phaseId: number, bracket: string, roundNumber: number) => ({ phaseId, bracket, roundNumber });

describe("resolveMatchFormat", () => {
  it("poules : le format de la phase, nul et plafond compris", () => {
    expect(resolveMatchFormat(shortStrike, slot(10, "UPPER", 1))).toEqual(POOL);
  });

  it("barrage : toujours un FT1", () => {
    expect(resolveMatchFormat(shortStrike, slot(10, "GROUP_TIEBREAK", 1))).toBe(GROUP_TIEBREAK_FORMAT);
  });

  it("demies et petite finale en FT2, finale en FT3", () => {
    expect(resolveMatchFormat(shortStrike, slot(11, "UPPER", 1))).toEqual(FT2);
    expect(resolveMatchFormat(shortStrike, slot(11, "THIRD_PLACE", 1))).toEqual(FT2);
    // La petite finale partage parfois le numéro de la finale : c'est le tableau qui tranche.
    expect(resolveMatchFormat(shortStrike, slot(11, "THIRD_PLACE", 2))).toEqual(FT2);
    expect(resolveMatchFormat(shortStrike, slot(11, "UPPER", 2))).toEqual(FT3);
  });

  it("la finale suit l'effectif réel de la phase", () => {
    const reduced = { ...shortStrike, phases: [{ id: 11, format: "SINGLE" as const, matchFormat: FT2, finalFormat: FT3, entrants: 2 }] };
    expect(resolveMatchFormat(reduced, slot(11, "UPPER", 1))).toEqual(FT3);
    expect([2, 3, 4, 5, 8, 9].map(singleFinalRound)).toEqual([1, 2, 2, 3, 3, 4]);
    expect([null, undefined, 0, 1].map(singleFinalRound)).toEqual([null, null, null, null]);
  });

  it("double élimination : la seule grande finale", () => {
    const double: MatchFormatSource = {
      ...shortStrike,
      phases: [{ id: 11, format: "DOUBLE", matchFormat: null, finalFormat: FT3, entrants: 4 }],
    };
    expect(resolveMatchFormat(double, slot(11, "GRAND", 1))).toEqual(FT3);
    expect(resolveMatchFormat(double, slot(11, "UPPER", 2))).toEqual(BO5);
    expect(resolveMatchFormat(double, slot(11, "LOWER", 2))).toEqual(BO5);
  });

  it("phase sans format : celui du tournoi, égalités fermées", () => {
    const source: MatchFormatSource = { ...shortStrike, matchFormat: POOL, phases: [{ id: 10, format: "GROUPS" }] };
    expect(resolveMatchFormat(source, slot(10, "UPPER", 1))).toEqual({ type: "FT", value: 3, maxMaps: null });
  });

  it("égalités fermées de force hors poules", () => {
    const source: MatchFormatSource = { ...shortStrike, phases: [{ id: 10, format: "SWISS", matchFormat: POOL }] };
    expect(resolveMatchFormat(source, slot(10, "UPPER", 1))?.drawsAllowed).toBeUndefined();
  });

  it("non-régression : hors multi-phases, seuls le format et la manche comptent", () => {
    const survie: MatchFormatSource = { format: "BG_SURVIE", matchFormat: POOL, endurancePlayoffFormat: FT2 };
    expect(resolveMatchFormat(survie, slot(0, "UPPER", 3))).toBe(POOL);
    expect(resolveMatchFormat(survie, slot(0, "UPPER", PLAYOFF_ROUND_OFFSET))).toBe(FT2);
    expect(resolveMatchFormat(survie, null)).toBe(POOL);
    expect(resolveMatchFormat({ format: "SINGLE", matchFormat: BO5, endurancePlayoffFormat: null }, slot(0, "UPPER", 1))).toBe(BO5);
    // Phase inconnue (pas encore chargée) : le format du tournoi, jamais une erreur.
    expect(resolveMatchFormat({ ...shortStrike, phases: null }, slot(11, "UPPER", 1))).toBe(BO5);
  });
});

describe("phaseFormatsFromRow", () => {
  it("lit les deux formats, et `null` sur des colonnes absentes", () => {
    expect(
      phaseFormatsFromRow({
        match_format_type: "FT",
        match_format_value: 3,
        match_format_max_maps: 4,
        match_format_draws: 1,
        final_format_type: "BO",
        final_format_value: 5,
      }),
    ).toEqual({ matchFormat: POOL, finalFormat: BO5 });
    expect(phaseFormatsFromRow({})).toEqual({ matchFormat: null, finalFormat: null });
  });
});

describe("une seule résolution", () => {
  const root = path.resolve(__dirname, "../../..");
  const files = (dir: string): string[] =>
    readdirSync(dir).flatMap((name) => {
      const full = path.join(dir, name);
      if (statSync(full).isDirectory()) return files(full);
      return /\.tsx?$/.test(name) ? [full] : [];
    });

  it("personne d'autre n'appelle la règle qui ne connaît que le numéro de manche", () => {
    const callers = ["lib", "app", "components"]
      .flatMap((dir) => files(path.join(root, dir)))
      .filter((file) => /\btournamentMatchFormat\(/.test(readFileSync(file, "utf8")))
      .map((file) => path.basename(file))
      .sort((a, b) => a.localeCompare(b));
    expect(callers).toEqual(["match-format-resolution.ts", "rounds.ts"]);
  });
});
