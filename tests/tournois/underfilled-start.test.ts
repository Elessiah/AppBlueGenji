import frTournament from "@/messages/fr/tournament.json";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, jest } from "@jest/globals";

jest.mock("@/lib/server/tournaments/repository");
jest.mock("@/lib/server/tournaments/finalization");
jest.mock("@/lib/server/tournaments/bracket-generator");
jest.mock("@/lib/server/tournaments/byes");
// Lancement des matchs : entretien propre, hors du sujet de ces tests.
jest.mock("@/lib/server/tournaments/match-launch");
jest.mock("@/lib/server/tournaments/swiss");
jest.mock("@/lib/server/tournaments/survival");
jest.mock("@/lib/server/tournaments/bg-survie/qualification");
jest.mock("@/lib/server/tournaments/bg-survie/reconcile");
jest.mock("@/lib/server/tournaments/phases");

import { syncTournamentState } from "@/lib/server/tournaments/state";
import { loadTournamentRow, updateTournamentState } from "@/lib/server/tournaments/repository";
import {
  finalizeUnderfilledTournament,
  finalizeTournamentIfDone,
  resolveExpiredScoreReports,
} from "@/lib/server/tournaments/finalization";
import { createBracketIfMissing } from "@/lib/server/tournaments/bracket-generator";
import { tryAutoResolveByes } from "@/lib/server/tournaments/byes";
import { initializeSwissTournament, reconcileSwiss } from "@/lib/server/tournaments/swiss";
import { initializeSurvivalTournament } from "@/lib/server/tournaments/survival";
import { initializeEnduranceTournament } from "@/lib/server/tournaments/bg-survie/qualification";
import { initializeMultiTournament } from "@/lib/server/tournaments/phases";
import type { TournamentRow } from "@/lib/server/tournaments/_internal";
import type { RowOverrides } from "../helpers/row-overrides";
import { tournamentRow } from "../helpers/tournament-rows";

const PAST = new Date(Date.now() - 86_400_000);
const FUTURE = new Date(Date.now() + 86_400_000);

/** Tournoi dont le coup d'envoi est passé : `computeTournamentState` dit RUNNING. */
function startingRow(overrides: RowOverrides<TournamentRow> = {}): TournamentRow {
  return tournamentRow({
    id: 7,
    state: "REGISTRATION",
    format: "SINGLE",
    finished_at: null,
    registration_open_at: PAST,
    registration_close_at: PAST,
    start_at: PAST,
    bracket_size: null,
    ...overrides,
  });
}

const connection = {} as never;

describe("syncTournamentState — coup d'envoi sans adversaires", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.mocked(createBracketIfMissing).mockResolvedValue({ finished: false, created: false });
    jest.mocked(resolveExpiredScoreReports).mockResolvedValue(0);
    jest.mocked(tryAutoResolveByes).mockResolvedValue(undefined);
    jest.mocked(finalizeTournamentIfDone).mockResolvedValue(undefined);
    jest.mocked(finalizeUnderfilledTournament).mockResolvedValue(false);
  });

  /** Clôture acceptée : la relecture rend la ligne close. */
  function closesImmediately(row: TournamentRow): TournamentRow {
    const closed: TournamentRow = { ...row, state: "FINISHED", finished_at: new Date() };
    jest.mocked(loadTournamentRow)
      .mockResolvedValueOnce(row)
      .mockResolvedValueOnce(closed);
    jest.mocked(finalizeUnderfilledTournament).mockResolvedValue(true);
    return closed;
  }

  it("clôt le tournoi au lieu de le passer en cours", async () => {
    const closed = closesImmediately(startingRow());

    const result = await syncTournamentState(connection, 7);

    expect(finalizeUnderfilledTournament).toHaveBeenCalledWith(connection, 7);
    expect(result.row).toBe(closed);
    expect(result.stateChanged).toBe(true);
    // Le tournoi ne passe jamais par `RUNNING` : il saute l'étape.
    expect(updateTournamentState).not.toHaveBeenCalled();
  });

  it.each([
    ["SWISS" as const, initializeSwissTournament],
    ["SURVIVAL" as const, initializeSurvivalTournament],
    ["BG_SURVIE" as const, initializeEnduranceTournament],
    ["MULTI" as const, initializeMultiTournament],
  ])("n'initialise aucun moteur %s pour un plateau sans match", async (format, initialize) => {
    closesImmediately(startingRow({ format }));

    await syncTournamentState(connection, 7);

    expect(initialize).not.toHaveBeenCalled();
    expect(createBracketIfMissing).not.toHaveBeenCalled();
    expect(reconcileSwiss).not.toHaveBeenCalled();
  });

  it("rattrape aussi le tournoi sorti des inscriptions sans avoir démarré", async () => {
    // Entre la clôture des inscriptions et l'heure de début, l'état stocké est
    // `UPCOMING` : c'est de là que part la bascule réelle vers `RUNNING`, et un
    // contrôle limité à `REGISTRATION → RUNNING` la manquerait.
    closesImmediately(startingRow({ state: "UPCOMING" }));

    const result = await syncTournamentState(connection, 7);

    expect(finalizeUnderfilledTournament).toHaveBeenCalledWith(connection, 7);
    expect(result.stateChanged).toBe(true);
  });

  it("rattrape le tournoi déjà annoncé en cours", async () => {
    closesImmediately(startingRow({ state: "RUNNING" }));

    const result = await syncTournamentState(connection, 7);

    expect(result.stateChanged).toBe(true);
    // L'entretien d'un tournoi en cours n'a plus lieu d'être : rien à jouer.
    expect(createBracketIfMissing).not.toHaveBeenCalled();
    expect(tryAutoResolveByes).not.toHaveBeenCalled();
    expect(finalizeTournamentIfDone).not.toHaveBeenCalled();
  });

  it("laisse partir un tournoi qui a de quoi être joué", async () => {
    const row = startingRow({ format: "SWISS" });
    jest.mocked(loadTournamentRow).mockResolvedValue(row);
    jest.mocked(finalizeUnderfilledTournament).mockResolvedValue(false);

    const result = await syncTournamentState(connection, 7);

    expect(initializeSwissTournament).toHaveBeenCalledWith(7, connection);
    expect(updateTournamentState).toHaveBeenCalledWith(connection, 7, "RUNNING");
    expect(result.stateChanged).toBe(true);
  });

  it("ne contrôle rien tant que le coup d'envoi n'est pas atteint", async () => {
    jest.mocked(loadTournamentRow).mockResolvedValue(
      startingRow({
        state: "REGISTRATION",
        registration_close_at: FUTURE,
        start_at: FUTURE,
      }),
    );

    await syncTournamentState(connection, 7);

    expect(finalizeUnderfilledTournament).not.toHaveBeenCalled();
  });

  it("ne rouvre pas un tournoi déjà terminé", async () => {
    jest.mocked(loadTournamentRow).mockResolvedValue(
      startingRow({ state: "FINISHED", finished_at: PAST }),
    );

    await syncTournamentState(connection, 7);

    expect(finalizeUnderfilledTournament).not.toHaveBeenCalled();
  });
});

describe("page du tournoi — ce que dit la zone des matchs vide", () => {
  // Même approche que `refresh-wiring` : la page est un composant client bardé
  // de contextes, et ce qu'on veut garantir tient au câblage, pas au rendu.
  const source = readFileSync(
    join(__dirname, "..", "..", "app", "(secured)", "tournois", "[id]", "_components/TournamentSheet.tsx"),
    "utf8",
  );

  it("distingue le tournoi clos sans match du plateau encore à venir", () => {
    expect(source).toContain("const noMatchesLabel =");
    expect(source).toMatch(/detail\.card\.state === "FINISHED" && detail\.matches\.length === 0/);
    expect(source).toContain('t(unplayedKey)');
    expect(frTournament.page.unplayedTeam).toContain("Tournoi clos sans être joué");
  });

  it("emploie le vocabulaire du type de participant", () => {
    // « moins de deux équipes engagées » / « moins de deux joueurs engagés ».
    expect(source).toContain('detail.card.participantType === "SOLO" ? "page.unplayedSolo" : "page.unplayedTeam"');
    expect(frTournament.page.unplayedTeam).toContain("moins de deux équipes engagées");
    expect(frTournament.page.unplayedSolo).toContain("moins de deux joueurs engagés");
  });

  it("ne laisse plus le libellé d'attente en dur dans le JSX", () => {
    // Les deux emplacements passent par le libellé calculé : sans cela, l'un
    // des deux annoncerait encore des matchs « pour l'instant » absents.
    expect(source).not.toContain("Aucun match disponible pour l&apos;instant.");
    expect(source.match(/\{noMatchesLabel\}/g)).toHaveLength(7);
  });

  it("le passe aussi aux vues qui affichent leurs propres manches", () => {
    // La Survie, la Ronde suisse et BlueGenji Survie ne passent pas par la zone
    // générique : sans ce relais, elles seraient les seules à promettre des
    // matchs à venir sur un tournoi clos sans avoir été joué.
    // Six relais (poules comprises) : les rondes seules d'une phase suisse close et les manches
    // seules d'une phase survie close comptent aussi.
    expect(source.match(/emptyLabel=\{noMatchesLabel\}/g)).toHaveLength(6);
    for (const view of ["SurvivalView", "SwissView", "EnduranceView"]) {
      const component = readFileSync(
        join(__dirname, "..", "..", "app", "(secured)", "tournois", "[id]", "_components", `${view}.tsx`),
        "utf8",
      );
      // Le défaut garde le libellé d'origine pour tout autre appelant
      // (`page.noMatchesShort`, « Aucun match pour l'instant. »).
      expect(component).toContain('const emptyText = emptyLabel ?? t("page.noMatchesShort");');
      expect(component).toMatch(/\{emptyText\}|emptyLabel=\{emptyText\}/);
    }
  });
});
