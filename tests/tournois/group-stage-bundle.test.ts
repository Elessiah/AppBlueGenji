import { describe, expect, it } from "@jest/globals";
import { readFileSync } from "node:fs";
import path from "node:path";

/**
 * Poids de la fiche (`docs/features/GROUP_STAGE.md` § Fichiers) : le moteur des
 * poules et le plan des tours se chargent avec leurs écrans, jamais avec la
 * fiche d'un tournoi d'un autre format.
 */
const read = (file: string) => readFileSync(path.join(process.cwd(), file), "utf8");
/** Modules importés pour leur **valeur** (un `import type` ne pèse rien). */
const valueImports = (file: string) =>
  [...read(file).matchAll(/^(?:import|export) (?!type\b)[^;]*? from "([^"]+)";/gm)].map((found) => found[1]);

describe("fiche de tournoi — moteur des poules hors du chargement initial", () => {
  it.each([
    "app/(secured)/tournois/[id]/_components/TournamentSheet.tsx",
    "lib/shared/tournament-format-source.ts",
    "lib/shared/phase-qualifiers.ts",
    "lib/shared/tournament-rollback.ts",
  ])("%s ne l'importe pas", (file) => {
    const heavy = valueImports(file).filter((name) => /\/(group-stage|round-plan|tournament-phases)$/.test(name));
    expect(heavy).toEqual([]);
  });

  it("lit bien les imports de valeur, sur plusieurs lignes comprises", () => {
    expect(valueImports("lib/shared/tournament-phases.ts")).toEqual(expect.arrayContaining(["./group-stage", "./phase-qualifiers"]));
  });
});
