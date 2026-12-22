import { describe, expect, it } from "@jest/globals";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { TournamentProgress } from "@/app/(secured)/tournois/[id]/_components/TournamentProgress";
import { SwissRounds } from "@/app/(secured)/tournois/[id]/_components/SwissView";
import { bracketMatch } from "../helpers/bracket-match";
import { tournamentCard } from "../helpers/tournament-card";
import { tournamentDetail } from "../helpers/tournament-detail";

/**
 * Vues de tournoi sur écran étroit : frise et rangées de manches s'ouvrent sur
 * l'élément **courant**, l'action d'abandon passe sous le nom, et une phase
 * suisse d'un multi-phases n'est jamais dessinée en arbre à élimination.
 */

const ROOT = join(__dirname, "..", "..");
const DIR = join(ROOT, "app", "(secured)", "tournois", "[id]");
const read = (...parts: string[]) => readFileSync(join(DIR, ...parts), "utf8");

const page = read("_components/TournamentSheet.tsx");
const swiss = read("_components", "SwissView.tsx");
const rounds = read("_components", "RoundColumns.tsx");
const css = read("_components", "RankingViews.module.css");

const PAST = "2026-01-01T10:00:00.000Z";

describe("TournamentProgress — étape courante", () => {
  it("marque la seule étape courante comme cible du défilement", () => {
    const markup = renderToStaticMarkup(
      <TournamentProgress
        detail={tournamentDetail({
          card: tournamentCard({
            state: "RUNNING",
            startVisibilityAt: PAST,
            registrationOpenAt: PAST,
            registrationCloseAt: PAST,
            startAt: PAST,
          }),
        })}
      />,
    );
    const marked = markup.match(/<li[^>]*data-scroll-reveal=""[^>]*>/g) ?? [];
    expect(marked).toHaveLength(1);
    expect(marked[0]).toContain('aria-current="step"');
  });
});

describe("Rangées de manches — ouvertes sur la dernière", () => {
  it("les colonnes communes défilent jusqu'à la dernière manche", () => {
    // `currentRound` : les poules, dont toutes les manches existent dès le lancement (`group-stage-view.test.tsx`).
    expect(rounds).toContain("const shownRound = currentRound ?? roundNums.at(-1) ?? null;");
    expect(rounds).toContain("revealKey={shownRound}");
    expect(rounds).toContain("roundNum === shownRound ? { [SCROLL_REVEAL_ATTRIBUTE]");
  });

  it("SwissView passe par les colonnes communes", () => {
    expect(swiss).toContain("<RoundColumns");
  });
});

describe("Classements — action sous le nom sous 720 px", () => {
  it("la feuille déplace l'action sous le nom et retire sa colonne", () => {
    const narrow = css.slice(css.indexOf("@media (max-width: 720px)"));
    expect(narrow).toMatch(/\.swissAction\s*\{[^}]*grid-column:\s*2 \/ -1/);
    expect(narrow).toMatch(/\.swissTable\[data-with-action\]\s*\{[^}]*grid-template-columns:\s*auto minmax\(6em, 1fr\) auto auto auto auto auto;/);
    // Une cellule d'action vide (et son en-tête) ne laisse pas de ligne vide,
    // mais reste lue : chaque ligne garde autant de cellules que d'en-têtes.
    expect(narrow).toMatch(/\.swissAction\[role="columnheader"\],\s*\.swissAction:empty\s*\{[^}]*position:\s*absolute;[^}]*clip-path:\s*inset\(50%\);/);
    expect(narrow).not.toMatch(/\.swissAction[^{]*\{\s*display:\s*none;/);
  });

  it("les pistes de la ronde suisse ne sont plus posées en ligne, où elles battraient la requête média", () => {
    expect(swiss).not.toContain("gridTemplateColumns: standingsColumns");
    expect(swiss).toContain("className={styles.swissTable}");
    expect(swiss.match(/className=\{styles\.swissAction\}/g)).toHaveLength(2);
    // Aucun `display` en ligne sur la cellule : il battrait son masquage étroit.
    expect(swiss).not.toMatch(/className=\{styles\.swissAction\}\s+style=/);
  });

  it("le bouton d'abandon de la ronde suisse vit dans sa cellule d'action", () => {
    expect(swiss).toMatch(/<span role="cell" className=\{styles\.swissAction\}>\s*\{action && <ForfeitRowAction \{\.\.\.action\} \/>\}/);
  });
});

describe("SwissRounds — marque de la dernière ronde", () => {
  // Exemptions seules : la carte d'une exemption ne demande aucun contexte de
  // match, le rendu reste isolé.
  const byes = [1, 2, 3].map((round) =>
    bracketMatch({ id: round, roundNumber: round, team1Id: 10, team1Name: "Alpha", team2Id: null }),
  );
  const render = (matches: typeof byes, totalRounds: number | null, emptyLabel = "Rien") =>
    renderToStaticMarkup(
      <SwissRounds
        matches={matches}
        allTournamentMatches={matches}
        totalRounds={totalRounds}
        adminResolvable={() => false}
        onOpenAdminModal={() => undefined}
        emptyLabel={emptyLabel}
      />,
    );

  it("sans nombre de rondes connu, les rondes s'affichent sans marque", () => {
    const markup = render(byes, null);
    expect(markup).toContain("Ronde 1");
    expect(markup).toContain("Ronde 3");
    expect(markup).not.toContain("Dernière");
  });

  it("avec le nombre de rondes, marque la dernière seule", () => {
    expect(render(byes, 3).match(/⚑ Dernière/g)).toHaveLength(1);
    // Ronde prévue mais pas encore générée : rien à marquer.
    expect(render(byes, 4)).not.toContain("Dernière");
  });

  it("sans ronde, affiche le libellé vide", () => {
    expect(render([], null, "Aucune ronde")).toContain("Aucune ronde");
  });
});

describe("Phase suisse d'un multi-phases", () => {
  it("rend la vue suisse pour la phase en cours, et ses rondes seules pour une phase close", () => {
    expect(page).toContain(
      'if (formatForBracket === "SWISS" && detail.swiss && rankingMetaIsSelectedPhase) {',
    );
    expect(page).toMatch(/rankingMetaIsSelectedPhase =\s*!isMulti \|\| \(selectedPhase !== null && selectedPhase\.id === detail\.currentPhaseId\)/);
    const closed = page.slice(
      page.indexOf('if (formatForBracket === "SWISS") {'),
      page.indexOf("if (!filteredMatches.length) {"),
    );
    expect(closed).toContain("<SwissRounds");
    expect(closed).toContain("matches={filteredMatches}");
    expect(closed).not.toContain("<SwissView");
    expect(closed).not.toContain("detail.swiss");
    expect(closed).not.toContain("<BracketSections");
    expect(closed).toContain("{finishedPhaseStandings}");
  });

  it("la branche des phases closes suit la vue suisse et précède l'arbre à élimination", () => {
    const closedAt = page.indexOf('if (formatForBracket === "SWISS") {');
    expect(closedAt).toBeGreaterThan(page.indexOf('formatForBracket === "SWISS" && detail.swiss'));
    expect(closedAt).toBeLessThan(page.indexOf("<BracketSections"));
  });

  it("la vue suisse ne reçoit que les matchs de la phase affichée", () => {
    const current = page.slice(
      page.indexOf('formatForBracket === "SWISS" && detail.swiss'),
      page.indexOf('if (formatForBracket === "SWISS") {'),
    );
    expect(current).toContain("matches={filteredMatches}");
    // Dernière phase close avec le tournoi : la vue porte déjà le classement.
    expect(current).not.toContain("{finishedPhaseStandings}");
  });

  it("remonte les vues à manches à chaque changement de phase", () => {
    for (const view of ["<SwissView", "<SwissRounds"]) {
      const at = page.search(new RegExp(`${view}\\r?\\n`));
      expect(at).toBeGreaterThan(-1);
      expect(page.slice(at, page.indexOf("/>", at))).toContain("key={phaseViewKey}");
    }
  });

  it("les rondes sont un export du module de la vue suisse, chargé à la demande", () => {
    expect(swiss).toMatch(/export function SwissRounds\b/);
    expect(page).toContain(
      'const SwissRounds = dynamic(() => orReload(withViewText(import("./SwissView").then((m) => m.SwissRounds), ENGLISH_VIEWS)), { ssr: false });',
    );
  });
});

describe("abandon figé — légende", () => {
  it("le motif vit derrière un « i » sous le classement, pas dans les cellules étroites", () => {
    const rowAction = read("_components", "ForfeitRowAction.tsx");
    expect(rowAction).toContain("export function FrozenForfeitLegend(");
    expect(rowAction).not.toMatch(/forfeitLocked\} title=/);
    for (const [view, id] of [
      ["SwissView.tsx", "swiss-forfeit-frozen"],
      ["EnduranceView.tsx", "endurance-forfeit-frozen"],
    ]) {
      const source = read("_components", view);
      expect(source).toContain(`id="${id}"`);
      // Un prédicat léger partagé avec le geste de la ligne, sans rappeler `rowAction`.
      expect(source).toMatch(/isFrozen(Row)?\b/);
      expect(source).not.toMatch(/\?\.kind === "locked"/);
    }
    expect(css).toMatch(/\.frozenLegend \{[^}]*font-size: 11px;/);
    expect(css).not.toContain(":has(.forfeitLocked");
  });

  it("Tournoi annuel : la légende des gestes vit dans le panneau « Général » seul, en pied du tableau, avant la navigation du bas", () => {
    const views = read("_components", "EnduranceRankingViews.tsx");
    const legend = views.indexOf("{withActions && actionsLegend && <div className={styles.legend}>{actionsLegend}</div>}");
    expect(legend).toBeGreaterThan(views.indexOf('role={views.length > 1 ? "tabpanel" : undefined}'));
    // Dernier enfant du panneau : sa balise fermante suit la légende.
    expect(views.slice(legend)).toMatch(/^\{withActions[^\n]*\r?\n\s*<\/div>/);
    expect(legend).toBeLessThan(views.indexOf("className={styles.bottomNav}"));
    expect(read("_components", "EnduranceView.tsx")).toContain("actionsLegend={");
    expect(read("_components", "EnduranceView.tsx")).toContain("outLegend={");
  });
});
