import { describe, expect, it } from "@jest/globals";
import { renderToStaticMarkup } from "react-dom/server";
import type { ReactElement } from "react";
import { EntrantProvider } from "@/app/(secured)/tournois/[id]/_lib/entrant-link";
import { SwissRounds, SwissView } from "@/app/(secured)/tournois/[id]/_components/SwissView";
import { ToastProvider } from "@/components/ui/toast";
import { buildEntrantLogoMap } from "@/lib/shared/entrant-logos";
import type { SwissMeta, SwissStandingRow } from "@/lib/shared/types";
import { bracketMatch } from "../helpers/bracket-match";

/**
 * Rendu figé de la vue ronde suisse, dont les colonnes de manches et le bandeau
 * de championne viennent de `RoundColumns` : ces instantanés, pris avant cette
 * extraction, prouvent que le balisage rendu n'a pas bougé d'un caractère — et
 * le gardent.
 */

const noop = () => undefined;

// Exemptions seules : la carte d'une exemption ne demande aucun contexte de
// match, le rendu reste isolé.
const byes = [1, 2, 3].map((round) =>
  bracketMatch({ id: round, roundNumber: round, matchNumber: 1, team1Id: 10, team1Name: "Alpha", team2Id: null }),
);

function wrap(element: ReactElement): string {
  return renderToStaticMarkup(
    <ToastProvider>
      <EntrantProvider participantType="TEAM" soloUserIds={{}} logos={buildEntrantLogoMap([])}>
        {element}
      </EntrantProvider>
    </ToastProvider>,
  );
}

function swissRow(overrides: Partial<SwissStandingRow> = {}): SwissStandingRow {
  return {
    teamId: 10,
    teamName: "Alpha",
    logoUrl: null,
    seed: 1,
    points: 6,
    wins: 2,
    draws: 0,
    losses: 0,
    byes: 1,
    buchholz: 3,
    status: "ACTIVE",
    rank: 1,
    ...overrides,
  };
}

function swiss(overrides: Partial<SwissMeta> = {}): SwissMeta {
  return {
    cancellableForfeitTeamIds: [],
    totalRounds: 3,
    currentRound: 2,
    pointsForWin: 3,
    pointsForDraw: 1,
    pointsForLoss: 0,
    pointsForBye: 3,
    tiebreakers: ["buchholz", "head-to-head"],
    standings: [
      swissRow(),
      swissRow({ teamId: 11, teamName: "Bravo", rank: 2, points: 3, wins: 1, losses: 1, byes: 0 }),
      swissRow({ teamId: 12, teamName: "Charlie", rank: 3, points: 0, status: "FORFEIT", byes: 0 }),
    ],
    ...overrides,
  };
}

describe("vue ronde suisse — rendu inchangé", () => {
  it.each<[string, boolean]>([
    ["en cours", false],
    ["close", true],
  ])("tournoi %s", (_label, isFinished) => {
    expect(
      wrap(
        <SwissView
          swiss={swiss()}
          matches={byes}
          allTournamentMatches={byes}
          myTeamId={10}
          isFinished={isFinished}
          adminResolvable={() => false}
          onOpenAdminModal={noop}
          canForfeit={() => true}
          onForfeit={noop}
        />,
      ),
    ).toMatchSnapshot();
  });

  it.each<[string, number[], boolean]>([
    ["dans sa fenêtre : bouton d'annulation", [12], true],
    ["ronde passée : verrou, aucun bouton", [], false],
  ])("ligne forfait %s", (_label, cancellable, offered) => {
    const html = wrap(
      <SwissView
        swiss={swiss({
          cancellableForfeitTeamIds: cancellable,
          standings: [swissRow({ teamId: 12, teamName: "Gamma", status: "FORFEIT" })],
        })}
        matches={[]}
        allTournamentMatches={[]}
        myTeamId={null}
        isFinished={false}
        adminResolvable={() => false}
        onOpenAdminModal={noop}
        canForfeit={() => false}
        onForfeit={noop}
        canCancelForfeit
        onCancelForfeit={noop}
      />,
    );
    expect(html.includes("Annuler l&#x27;abandon</button>")).toBe(offered);
    expect(html.includes("Figé")).toBe(!offered);
    // Figé : la raison derrière le « i » d'une légende sous le classement
    // (lisible au toucher et au clavier), plus dans un `title` que seul un
    // survol à la souris affichait ; lue aussi avec la ligne (texte masqué).
    expect(html.includes('aria-controls="swiss-forfeit-frozen"')).toBe(!offered);
    // Forme courte sur la ligne ; le motif entier, une seule fois, dans la légende.
    expect(html.includes('<span class="sr-only"> (manche jouée depuis)</span>')).toBe(!offered);
    const full = "Une manche a été jouée depuis l&#x27;abandon : il ne s&#x27;annule plus.";
    expect(html.split(full).length - 1).toBe(offered ? 0 : 1);
    expect(html).not.toMatch(/class="forfeitLocked"[^>]*title=/);
    expect(html).toContain('data-row-focus="12"');
    // La ligne forfait s'estompe cellule par cellule.
    expect(html).toContain("opacity:0.9");
  });

  it("sans équipe ni manche", () => {
    expect(
      wrap(
        <SwissView
          swiss={swiss({ standings: [], currentRound: 0, pointsForWin: 1 })}
          matches={[]}
          allTournamentMatches={[]}
          myTeamId={null}
          isFinished={false}
          adminResolvable={() => false}
          onOpenAdminModal={noop}
          canForfeit={() => false}
          onForfeit={noop}
          emptyLabel="Rien encore"
        />,
      ),
    ).toMatchSnapshot();
  });

  it("rondes seules", () => {
    expect(
      wrap(
        <SwissRounds
          matches={byes}
          allTournamentMatches={byes}
          totalRounds={3}
          adminResolvable={() => false}
          onOpenAdminModal={noop}
          emptyLabel="Rien"
        />,
      ),
    ).toMatchSnapshot();
  });
});
