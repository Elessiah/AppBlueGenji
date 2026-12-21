import { describe, expect, it } from "@jest/globals";
import { headerMetaItems } from "@/app/(secured)/tournois/[id]/_lib/header-meta";
import type { TournamentPhase } from "@/lib/shared/types";
import { tournamentCard } from "../helpers/tournament-card";

/** Format des matchs annoncé en tête de fiche d'un multi-phases (`docs/features/GROUP_STAGE.md` § Écrans). */

const phase = (over: Partial<TournamentPhase>): TournamentPhase => ({
  id: 1,
  position: 1,
  name: null,
  format: "GROUPS",
  qualifierMode: "COUNT",
  qualifierValue: 4,
  hasThirdPlaceMatch: false,
  swissTotalRounds: null,
  groupCount: 2,
  groupQualifiers: 2,
  matchFormat: null,
  finalFormat: null,
  state: "RUNNING",
  entrants: 8,
  qualifiers: 4,
  maxRounds: 3,
  startedAt: null,
  finishedAt: null,
  ...over,
});
const FT2 = { type: "FT", value: 2 } as const;
const card = tournamentCard({ format: "MULTI", matchFormat: FT2 });
const formats = (phases: TournamentPhase[]) =>
  headerMetaItems(card, phases, 1)
    .filter((item) => item.key.includes("format-") || item.key === "match-format")
    .map((item) => [item.label, item.value]);

describe("headerMetaItems — formats par phase", () => {
  it("annonce le format de chaque phase et celui de la finale quand ils diffèrent", () => {
    expect(
      formats([
        phase({ matchFormat: { type: "FT", value: 3, maxMaps: 4, drawsAllowed: true } }),
        phase({ id: 2, position: 2, format: "SINGLE", finalFormat: { type: "FT", value: 3 } }),
      ]),
    ).toEqual([
      ["Format · Poules", "FT3 · 4 maps"],
      ["Format · Simple élimination", "FT2"],
      ["Format de la finale", "FT3"],
    ]);
  });

  it("garde la case unique quand toutes les phases jouent au format du tournoi", () => {
    expect(formats([phase({}), phase({ id: 2, position: 2, format: "SINGLE" })])).toEqual([["Format des matchs", "FT2"]]);
  });
});
