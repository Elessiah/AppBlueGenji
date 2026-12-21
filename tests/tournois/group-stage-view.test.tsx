import { describe, expect, it, jest } from "@jest/globals";

jest.mock("next/navigation", () => ({
  usePathname: () => "/tournois/1",
  useRouter: () => ({ prefetch: () => undefined, push: () => undefined, refresh: () => undefined }),
}));

import { renderToStaticMarkup } from "react-dom/server";
import { GroupStageView } from "@/app/(secured)/tournois/[id]/_components/GroupStageView";
import { deadlineRounds } from "@/app/(secured)/tournois/[id]/_lib/deadline-rounds";
import { EntrantProvider } from "@/app/(secured)/tournois/[id]/_lib/entrant-link";
import { currentPoolRound, groupStageView, signedPoints } from "@/app/(secured)/tournois/[id]/_lib/group-stage-view";
import { MatchFormatProvider } from "@/app/(secured)/tournois/[id]/_lib/match-format-context";
import { ToastProvider } from "@/components/ui/toast";
import { buildEntrantLogoMap } from "@/lib/shared/entrant-logos";
import { SCROLL_REVEAL_ATTRIBUTE } from "@/lib/shared/scroll-reveal";
import { FR_TOURNAMENT_PAGE_TEXT } from "@/lib/shared/tournament-page-text";
import type { BracketMatch, TournamentPhase, TournamentPhaseStanding } from "@/lib/shared/types";
import { bracketMatch } from "../helpers/bracket-match";
import { primeLazyTournamentTexts } from "../helpers/lazy-tournament-texts";

/** Vue des poules (`docs/features/GROUP_STAGE.md` § Écrans). */

primeLazyTournamentTexts();

const PHASE: TournamentPhase = {
  id: 9,
  position: 1,
  name: null,
  format: "GROUPS",
  qualifierMode: "COUNT",
  qualifierValue: 4,
  hasThirdPlaceMatch: false,
  swissTotalRounds: null,
  groupCount: 2,
  groupQualifiers: 1,
  matchFormat: { type: "FT", value: 3, maxMaps: 4, drawsAllowed: true },
  finalFormat: null,
  state: "RUNNING",
  entrants: 6,
  qualifiers: 2,
  maxRounds: 3,
  startedAt: null,
  finishedAt: null,
};

const NAMES = ["", "Alpha", "Bravo", "Charlie", "Delta", "Echo", "Foxtrot"];
const standing = (teamId: number, groupIndex: number | null, forfeited = false): TournamentPhaseStanding => ({
  teamId,
  teamName: NAMES[teamId],
  logoUrl: null,
  seed: teamId,
  rank: null,
  qualified: false,
  groupIndex,
  forfeited,
});
const TEAMS = [standing(1, 0), standing(4, 0), standing(5, 0), standing(2, 1), standing(3, 1), standing(6, 1)];

let id = 0;
function match(team1Id: number, team2Id: number, roundNumber: number, score: [number, number] | null, over: Partial<BracketMatch> = {}): BracketMatch {
  id += 1;
  let winnerTeamId: number | null = null;
  if (score && score[0] !== score[1]) winnerTeamId = score[0] > score[1] ? team1Id : team2Id;
  return bracketMatch({
    id,
    phaseId: 9,
    roundNumber,
    matchNumber: id,
    team1Id,
    team2Id,
    team1Name: NAMES[team1Id],
    team2Name: NAMES[team2Id],
    status: score ? "COMPLETED" : "READY",
    team1Score: score?.[0] ?? null,
    team2Score: score?.[1] ?? null,
    winnerTeamId,
    ...over,
  });
}

const poolA = () => [match(1, 4, 1, [2, 2]), match(4, 5, 2, [3, 0]), match(5, 1, 3, [0, 3])];
const poolB = () => [match(2, 3, 1, null), match(3, 6, 2, null), match(6, 2, 3, null)];
const view = (matches: BracketMatch[], standings = TEAMS, phase = PHASE) => groupStageView(phase, standings, matches, null);

describe("groupStageView", () => {
  it("rejoue une poule par section, et dit qui se repose", () => {
    const [a, b] = view([...poolA(), ...poolB()]);
    expect(a.rows.map((row) => [row.teamName, row.points])).toEqual([["Alpha", 3], ["Delta", 3], ["Echo", -6]]);
    expect(a.rows.slice(0, 2).map((row) => row.outcome)).toEqual(["TIEBREAK", "TIEBREAK"]);
    expect(a.resting.get(1)?.teamName).toBe("Echo");
    expect(b).toMatchObject({ started: false, settled: false });
  });

  it("phase close : une égalité corrigée après coup n'attend plus de barrage", () => {
    const [a] = view([...poolA(), ...poolB()], TEAMS, { ...PHASE, state: "FINISHED" });
    expect(a.settled).toBe(true);
    expect(a.rows.map((row) => row.outcome)).toEqual(["QUALIFIED", "ELIMINATED", "ELIMINATED"]);
  });

  it("range les barrages à part et leur vainqueur devant", () => {
    const [a] = view([...poolA(), match(4, 1, 1, [1, 0], { bracket: "GROUP_TIEBREAK" }), ...poolB()]);
    expect(a.matches).toHaveLength(3);
    expect(a.tiebreaks).toHaveLength(1);
    expect(a.settled).toBe(true);
    expect(a.rows.map((row) => [row.teamName, row.outcome, row.points])).toEqual([
      ["Delta", "QUALIFIED", 3],
      ["Alpha", "ELIMINATED", 3],
      ["Echo", "ELIMINATED", -6],
    ]);
  });

  it("fige l'annulation d'un abandon une fois un barrage saisi", () => {
    const gone = [standing(1, 0), standing(4, 0), standing(5, 0, true)];
    const tiebreak = (over: Partial<BracketMatch>) => match(4, 1, 1, null, { bracket: "GROUP_TIEBREAK", ...over });
    const frozen = (over: Partial<BracketMatch>) =>
      view([...poolA(), tiebreak(over)], gone)[0].rows.find((row) => row.teamId === 5)?.frozenForfeit;
    expect(frozen({})).toBe(false);
    expect(frozen({ team1Score: 1, team2Score: 0 })).toBe(true);
  });

  it("vide tant que le tirage n'est pas fait", () => {
    expect(view([], TEAMS.map((row) => ({ ...row, groupIndex: null })))).toEqual([]);
  });

  it("ouvre sur la première manche encore à jouer, sur aucune une fois tout joué", () => {
    expect(currentPoolRound(poolB())).toBe(1);
    expect(currentPoolRound([match(2, 3, 1, [3, 0]), match(3, 6, 2, null), match(6, 2, 3, null)])).toBe(2);
    expect(currentPoolRound(poolA())).toBeNull();
  });

  it("signe les points", () => {
    expect([3, 0, -2].map(signedPoints)).toEqual(["+3", "0", "−2"]);
  });
});

describe("deadlineRounds", () => {
  it("propose chaque tour qui attend des horaires, avec son compte", () => {
    const matches = [...poolB(), match(1, 4, 1, null), match(1, 4, 1, null, { bracket: "GROUP_TIEBREAK" })];
    const rounds = deadlineRounds(FR_TOURNAMENT_PAGE_TEXT, matches, [{ ...PHASE, name: "Poules" }]);
    expect(rounds.map((round) => [round.key.bracket, round.key.roundNumber, round.count])).toEqual([
      ["UPPER", 1, 2],
      ["UPPER", 2, 1],
      ["UPPER", 3, 1],
      ["GROUP_TIEBREAK", 1, 1],
    ]);
    expect(rounds[0].label).toMatch(/^Poules · /);
  });
});

function render(matches: BracketMatch[], canForfeit = false, isCurrent = true, referee = false): string {
  return renderToStaticMarkup(
    <ToastProvider>
      <EntrantProvider participantType="TEAM" soloUserIds={{}} logos={buildEntrantLogoMap([])}>
        <MatchFormatProvider
          source={{ format: "MULTI", matchFormat: null, endurancePlayoffFormat: null, phases: [PHASE] }}
          game="MR"
        >
          <GroupStageView
            phase={PHASE}
            standings={TEAMS}
            matches={matches}
            allTournamentMatches={matches}
            tournamentFormat={null}
            myTeamId={1}
            isCurrent={isCurrent}
            adminResolvable={() => referee}
            onOpenAdminModal={() => {}}
            canForfeit={() => canForfeit}
            onForfeit={() => {}}
            canCancelForfeit={false}
            onCancelForfeit={() => {}}
            emptyLabel="Rien"
          />
        </MatchFormatProvider>
      </EntrantProvider>
    </ToastProvider>,
  );
}

describe("GroupStageView", () => {
  it("rend un tableau nommé par poule, ses manches et le repos", () => {
    const html = render([...poolA(), ...poolB()]);
    expect(html.match(/role="table"/g)).toHaveLength(2);
    expect(html).toContain("Poule A");
    expect(html).toContain("Poule B");
    expect(html).toContain("Repos :");
    expect(html).toContain("En barrage");
    expect(html).not.toContain("Barrages (FT1)");
  });

  it("montre les barrages à part dès qu'il y en a", () => {
    expect(render([...poolA(), match(4, 1, 1, null, { bracket: "GROUP_TIEBREAK" }), ...poolB()])).toContain("Barrages (FT1)");
  });

  it("dit qu'un barrage, et non la manche suivante, verrouille un score de poule", () => {
    const html = render([...poolA(), match(4, 1, 1, [1, 0], { bracket: "GROUP_TIEBREAK" }), ...poolB()], false, true, true);
    expect(html).toContain("Un barrage de la poule ou la phase suivante a déjà des scores");
    expect(html).not.toContain("a manche suivante a déjà des scores");
  });

  it("amène à l'écran la manche qui se joue, pas la dernière", () => {
    const revealed = render(poolB()).split(SCROLL_REVEAL_ATTRIBUTE).slice(1);
    expect(revealed).toHaveLength(1);
    expect(revealed[0]).toMatch(/^[^>]*>.*?Manche 1</);
  });

  it("n'offre l'abandon que sur la phase en cours", () => {
    const matches = [...poolA(), ...poolB()];
    expect(render(matches, true)).toContain("Abandonner");
    expect(render(matches, true, false)).not.toContain("Abandonner");
  });
});
