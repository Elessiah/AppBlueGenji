import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import { infoHintLabel } from "@/lib/shared/info-hint";

// La carte entière est rendue avec une sonde à la place du pied d'action
// (`tests/helpers/match-card-actions-probe.ts`).
jest.mock("@/app/(secured)/tournois/[id]/_components/MatchCardActions", () =>
  jest
    .requireActual<typeof import("../helpers/match-card-actions-probe")>("../helpers/match-card-actions-probe")
    .probeModule(),
);

// Lecture des contacts simulée : un rendu statique ne joue aucun effet. La
// page ne doit montrer ce qu'elle lit qu'aux lecteurs à qui elle le demande.
let mockLaunch: MatchLaunchInfo | null = null;
/** Pseudos d'arbitre du contexte du lecteur (MATCH-UI-NAMES). */
let refereeNames: MatchRefereeName[] = [];
/** Format des matchs du contexte de la fiche (`MatchFormatProvider`). */
let matchFormat: MatchFormat | null = null;
const mockEnabled: boolean[] = [];
jest.mock("@/components/match-launch/MatchContactsDialog", () => ({
  useMatchContacts: (_matchId: number, _card: unknown, enabled = true) => {
    mockEnabled.push(enabled);
    return { state: { kind: "loading" }, launch: enabled ? mockLaunch : null };
  },
}));

import { renderToStaticMarkup } from "react-dom/server";
import { readSource } from "../helpers/read-source";
import type { ReactNode } from "react";
import { MatchPageScope } from "@/app/(secured)/tournois/[id]/_lib/match-page-context";
import { MatchFormatProvider } from "@/app/(secured)/tournois/[id]/_lib/match-format-context";
import type { MatchFormat } from "@/lib/shared/match-format";
import { MatchPage, pointTargetFacts } from "@/app/(secured)/tournois/[id]/_components/MatchPage";
import { MatchRow } from "@/app/(secured)/tournois/[id]/_components/MatchRow";
import { LiveProvider } from "@/app/(secured)/tournois/[id]/_lib/live-context";
import { SpectatorViewProvider } from "@/components/spectator-view";
import { ToastProvider } from "@/components/ui/toast";
import type { LaunchCaster, LaunchSide, MatchLaunchInfo } from "@/lib/shared/match-launch";
import type { BracketMatch, MatchRefereeName, TournamentGame } from "@/lib/shared/types";
import { EMPTY_MAP_RULES, type TournamentMapRules } from "@/lib/shared/round-maps";
import { bracketMatch, matchCaster } from "../helpers/bracket-match";
import { tournamentDetail } from "../helpers/tournament-detail";
import { tournamentCard } from "../helpers/tournament-card";
import { AppLocaleProvider } from "@/components/i18n/locale-context";
import { TournamentPageTextProvider } from "@/components/i18n/tournament-page-text";
import { TournamentActionsTextProvider } from "@/components/i18n/tournament-actions-text";
import { TournamentsTextProvider } from "@/components/i18n/tournaments-text";
import { messagesFor } from "@/lib/server/i18n-messages";
import { tournamentActionsMessages } from "@/lib/shared/tournament-actions-text";
import { tournamentPageMessages } from "@/lib/shared/tournament-page-text";
import { tournamentsClientMessages } from "@/lib/shared/tournaments-text";

type Viewer = "public" | "other" | "player" | "staff" | "caster";

const ALPHA = 10;
const BRAVO = 20;

function match(overrides: Partial<BracketMatch> = {}): BracketMatch {
  return bracketMatch({
    id: 34,
    tournamentId: 12,
    status: "READY",
    roundNumber: 2,
    matchNumber: 3,
    team1Id: ALPHA,
    team2Id: BRAVO,
    team1Name: "Alpha",
    team2Name: "Bravo",
    hostTeamId: BRAVO,
    firstBanTeamId: ALPHA,
    ...overrides,
  });
}

const side = (teamId: number, name: string): LaunchSide => ({
  teamId,
  name,
  logoUrl: null,
  isGhost: false,
  isSolo: false,
  ready: false,
  contacts: [{ userId: teamId + 1, pseudo: `${name}-cap`, discordTag: null, battletag: `${name}#1111`, battletagVerified: true, roles: [] }],
  contactsShown: true,
});

const caster = (overrides: Partial<LaunchCaster> = {}): LaunchCaster => ({
  userId: 900,
  pseudo: "Voix",
  discordTag: null,
  battletag: "Voix#2222",
  battletagVerified: false,
  ready: false,
  contactsShown: true,
  isViewer: false,
  ...overrides,
});

function launch(overrides: Partial<MatchLaunchInfo> = {}): MatchLaunchInfo {
  return {
    matchId: 34,
    tournamentId: 12,
    tournamentName: "Coupe",
    battletagRelevant: true,
    phase: "LOBBY",
    startAt: null,
    lobbyOpenedAt: null,
    autoLaunchAt: null,
    launchedAt: null,
    hostTeamId: BRAVO,
    team1: side(ALPHA, "Alpha"),
    team2: side(BRAVO, "Bravo"),
    casters: [],
    referee: null,
    refereeAssigned: overrides.referee != null,
    selfManaged: false,
    viewer: { role: "TEAM1", canDeclareReady: true, isReferee: false, isCaster: false, earlyContacts: true, ready: false },
    ...overrides,
  };
}

function render(
  page: BracketMatch,
  viewer: Viewer,
  frozen = false,
  locale: "fr" | "en" = "fr",
  mapRules: TournamentMapRules = EMPTY_MAP_RULES,
  game: TournamentGame = "OW",
  asCard = false,
  leadTeamIds: number[] = [],
  others: BracketMatch[] = [],
): string {
  const detail = tournamentDetail({
    card: tournamentCard({ id: 12, name: "Coupe d'hiver", state: "RUNNING", game }),
    matches: [page, ...others],
    mapRules,
    canCreateReportsForTeamIds: leadTeamIds,
  });
  const body: ReactNode = (
    <ToastProvider>
      <LiveProvider
        canManage={viewer === "staff"}
        canSchedule={viewer === "staff"}
        refereeScheduling={false}
        launchPhase
        openConfig={() => undefined}
        openSchedule={() => undefined}
        openReplay={() => undefined}
        viewerUserId={viewer === "caster" ? 900 : 1}
        myTeamId={viewer === "player" ? ALPHA : null}
        castBlock="NOT_CASTER"
        refereeNames={refereeNames}
      >
        {asCard ? (
          <MatchRow match={page} adminResolvable={false} onOpenAdminModal={() => undefined} scoreLocked={false} roundNumber={2} />
        ) : (
          <MatchPage
            detail={detail}
            match={page}
            adminResolvable={false}
            scoreLocked={false}
            onOpenAdminModal={() => undefined}
            frozen={frozen}
            streamLive={!frozen}
            status={<span data-probe="live-status">{frozen ? "Hors ligne" : "À jour"}</span>}
          />
        )}
      </LiveProvider>
    </ToastProvider>
  );
  const withFormat = (
    <MatchFormatProvider source={{ format: "SINGLE", matchFormat, endurancePlayoffFormat: null, phases: null }}>
      {body}
    </MatchFormatProvider>
  );
  const tree = viewer === "public" ? <SpectatorViewProvider>{withFormat}</SpectatorViewProvider> : withFormat;
  if (locale === "fr") return renderToStaticMarkup(tree);
  return renderToStaticMarkup(
    <AppLocaleProvider locale="en">
      <TournamentsTextProvider locale="en" messages={tournamentsClientMessages(messagesFor("en"))}>
        <TournamentPageTextProvider locale="en" messages={tournamentPageMessages(messagesFor("en"))}>
          <TournamentActionsTextProvider locale="en" messages={tournamentActionsMessages(messagesFor("en"))}>
            {tree}
          </TournamentActionsTextProvider>
        </TournamentPageTextProvider>
      </TournamentsTextProvider>
    </AppLocaleProvider>,
  );
}

const visible = (html: string) =>
  html.replaceAll(/<[^>]+>/g, " ").replaceAll("&#x27;", "'").replaceAll("&amp;", "&").replaceAll(/\s+/g, " ");

beforeEach(() => {
  mockLaunch = null;
  refereeNames = [];
  matchFormat = null;
  mockEnabled.length = 0;
});

describe("page d'un match — ce que tout le monde lit", () => {
  it("titre, retour à la fiche, manche et match, hôte à gauche et premier ban", () => {
    const html = render(match({ firstMap: "Tokyo" }), "public");
    expect(html).toContain("<h1");
    // Titre et tableau d'affichage dans l'ordre des côtés : l'hôte (Bravo) à gauche.
    expect(visible(html)).toContain("Bravo contre Alpha");
    expect(html).toContain('href="/suivre/tournois/12#match-34"');
    // Seul match de son tableau : c'est la finale, comme l'arbre la nomme.
    expect(visible(html)).toContain("Coupe d'hiver · Finale");
    const facts = visible(html.slice(html.indexOf('data-fact="host"')));
    expect(facts).toContain("Hôte B Bravo Crée la partie");
    expect(facts).toContain("Premier ban A Alpha");
    expect(facts).toContain("Première map Tokyo");
    expect(facts).toContain("Côtés Gauche : Bravo Droite : Alpha");
  });

  it("render_header_noScoreYet_scoreboardSaysVersus", () => {
    const html = render(match(), "public");
    expect(visible(html.slice(html.indexOf("<h1")))).toMatch(/^ Bravo contre Alpha B Bravo VS A Alpha /);
  });

  it("render_completedMatch_scoreAndWinnerInHeader", () => {
    const html = render(match({ status: "COMPLETED", team1Score: 3, team2Score: 1, winnerTeamId: ALPHA }), "public");
    const header = visible(html.slice(html.indexOf("<h1"), html.indexOf('data-fact="host"')));
    expect(header).toContain("Bravo 1 – 3");
    // Le libellé nomme les deux équipes, dans l'ordre affiché : il se lit seul.
    // Nom et score séparés par « : » — un nom qui finit par un chiffre reste lisible.
    expect(header).toContain("Score — Bravo : 1 ; Alpha : 3");
    expect(header).toContain("Victoire de Alpha");
    expect(html).toContain('class="pill pill-success');
  });

  it("render_forfeit_screenReaderNamesForfeitingTeam", () => {
    const html = render(match({ status: "COMPLETED", forfeitTeamId: ALPHA, winnerTeamId: BRAVO }), "public");
    const header = visible(html.slice(html.indexOf("<h1"), html.indexOf('data-fact="host"')));
    expect(header).toContain("Bravo contre Alpha : forfait de Alpha");
    expect(header).not.toContain("Score —");
  });

  it("render_forfeitEnglish_screenReaderNamesForfeitingTeam", () => {
    const html = render(match({ status: "COMPLETED", forfeitTeamId: BRAVO, winnerTeamId: ALPHA }), "public", false, "en");
    expect(visible(html)).toContain("Bravo versus Alpha: forfeit by Bravo");
  });

  it("render_scoreEnglish_scoreNamesBothTeams", () => {
    const html = render(match({ status: "COMPLETED", team1Score: 3, team2Score: 1, winnerTeamId: ALPHA }), "public", false, "en");
    expect(visible(html)).toContain("Score — Bravo: 1; Alpha: 3");
  });

  it("render_nothingForRightColumn_singleColumnGrid", () => {
    const html = render(match(), "public");
    expect(html).toContain('data-columns="1"');
  });

  it("render_voiceForStaff_twoColumnGrid", () => {
    const html = render(match({ voice: { team1State: "OPEN", team2State: "OPEN" } }), "staff");
    expect(html).toContain('data-columns="2"');
  });

  it("render_lobbyWithVoiceChannels_badgeNeverSaysLaunchIsHeld", () => {
    const voice = { team1State: "OPEN", team2State: "OPEN" } as const;
    const fr = render(match({ startAt: "2026-01-01T00:00:00.000Z", voice }), "staff");
    const en = visible(render(match({ startAt: "2026-01-01T00:00:00.000Z", voice }), "staff", false, "en"));
    expect(fr).toContain('class="lobby"');
    expect(visible(fr)).not.toContain("salons vocaux à remplir");
    expect(en).not.toContain("voice channels filling up");
  });

  it("render_voiceForTeamLeader_clearButtonOnOwnChannelOnly", () => {
    // D36 : le capitaine d'Alpha vide le salon d'Alpha, jamais celui de Bravo.
    const voice = { team1State: "OPEN", team2State: "OPEN" } as const;
    const html = render(match({ voice }), "player", false, "fr", EMPTY_MAP_RULES, "OW", false, [ALPHA]);
    expect(html).toContain('aria-label="Vider le salon vocal de Alpha"');
    expect(html).not.toContain('aria-label="Vider le salon vocal de Bravo"');
  });

  it("render_voiceForTeamMemberNotLeader_noClearButton", () => {
    const voice = { team1State: "OPEN", team2State: "OPEN" } as const;
    const html = render(match({ voice }), "player");
    expect(html).toContain("Salon vocal : ouvert");
    expect(html).not.toContain("Vider le salon vocal");
  });

  it("render_voiceForStaff_clearButtonOnBothChannels", () => {
    const voice = { team1State: "OPEN", team2State: "OPEN" } as const;
    const html = render(match({ voice }), "staff");
    expect(html).toContain('aria-label="Vider le salon vocal de Alpha"');
    expect(html).toContain('aria-label="Vider le salon vocal de Bravo"');
  });

  it("render_voiceForTeamLeaderEnglish_clearButtonTranslated", () => {
    const voice = { team1State: "OPEN", team2State: "OPEN" } as const;
    const html = render(match({ voice }), "player", false, "en", EMPTY_MAP_RULES, "OW", false, [ALPHA]);
    expect(html).toContain('aria-label="Clear the voice channel of Alpha"');
    expect(html).not.toContain("Clear the voice channel of Bravo");
  });

  it("launchStripStyles_noVoiceHoldRules", () => {
    const css = readSource("app/(secured)/tournois/[id]/_components/MatchLaunchStrip.module.css");
    expect(css).not.toContain(".voiceHeld");
    expect(css).not.toContain(".wrap");
  });

  it("render_noHost_noSidesFact", () => {
    const html = render(match({ hostTeamId: null }), "public");
    expect(html).not.toContain('data-fact="sides"');
  });

  it("render_bothOpponentsKnownWithoutHost_hostAndFirstBanFactsSilent", () => {
    const html = render(match({ hostTeamId: null, firstBanTeamId: null }), "public");
    expect(html).not.toContain('data-fact="host"');
    expect(html).not.toContain('data-fact="firstBan"');
    expect(visible(html.slice(html.indexOf("<h1"), html.indexOf("Maps et bans")))).not.toContain("Adversaires à venir");
  });

  it("render_opponentMissing_hostFactSaysOpponentsPending", () => {
    const html = render(match({ team2Id: null, team2Name: null, hostTeamId: null, firstBanTeamId: null }), "public");
    expect(visible(html.slice(html.indexOf('data-fact="host"')))).toContain("Hôte Adversaires à venir Premier ban Adversaires à venir");
  });

  it("render_firstRoundBye_emptySideReadsBye", () => {
    const html = render(match({ roundNumber: 1, team2Id: null, team2Name: null, hostTeamId: null, firstBanTeamId: null }), "public");
    expect(visible(html)).toContain("Alpha contre BYE");
  });

  it("render_noFormat_plainValueWithoutHint", () => {
    const html = render(match(), "public");
    const fact = html.slice(html.indexOf('data-fact="format"'), html.indexOf('data-fact="sides"'));
    expect(visible(fact)).toContain("Format Score libre");
    expect(fact).not.toContain("aria-label");
  });

  it("render_format_descriptionBehindInfoHint", () => {
    matchFormat = { type: "FT", value: 3 };
    const html = render(match(), "public");
    const fact = html.slice(html.indexOf('data-fact="format"'));
    expect(fact).toContain(`aria-label="${infoHintLabel("fr", "Format").replaceAll("'", "&#x27;")}"`);
  });

  it("render_missingStartAtForStaff_warningKeepsTitleAndReaderPrefix", () => {
    const html = render(match({ liveTrigger: "START_TIME", casters: [matchCaster()], startAt: null }), "staff");
    const header = html.slice(html.indexOf("<h1"), html.indexOf('data-fact="'));
    expect(header).toContain("title=\"Ce match passe à l&#x27;antenne à sa date de début, mais aucune date n&#x27;est fixée.\"");
    expect(header).toContain('<span class="sr-only">Attention : </span>');
  });

  it("retour à la fiche : le style du retour de l'en-tête, libellé « Retour au tournoi », ancré sur la carte du match", () => {
    const html = render(match(), "staff");
    expect(html).toMatch(/<a [^>]*class="back tap-target"[^>]*href="\/tournois\/12#match-34"|<a [^>]*href="\/tournois\/12#match-34"[^>]*class="back tap-target"/);
    expect(visible(html)).toContain("← Retour au tournoi");
    expect(html).not.toContain("<nav");
    expect(visible(render(match(), "public", false, "en"))).toContain("← Back to the tournament");
    expect(render(match(), "public", false, "en")).toContain('href="/en/suivre/tournois/12#match-34"');
  });

  it("render_backLink_accessibleNameNamesTheTournamentAndContainsVisibleText", () => {
    expect(render(match(), "staff")).toContain('aria-label="Retour au tournoi Coupe d&#x27;hiver"');
    expect(render(match(), "public", false, "en")).toContain('aria-label="Back to the tournament Coupe d&#x27;hiver"');
  });

  it("le nom du tournoi, qui n'est plus le bouton de retour, ouvre la ligne de situation", () => {
    expect(visible(render(match(), "public"))).toContain("Coupe d'hiver · Finale");
  });

  it("première map pas encore choisie, adversaires à venir", () => {
    const html = render(match({ team2Id: null, team2Name: null, hostTeamId: null, firstBanTeamId: null, status: "PENDING" }), "public");
    expect(visible(html)).toContain("Pas encore choisie");
    expect(visible(html)).toContain("Adversaires à venir");
    expect(html).not.toContain("Hôte : crée la partie");
  });

  it("nomme le tableau hors du tableau principal, et porte le témoin du flux", () => {
    expect(visible(render(match({ bracket: "LOWER" }), "public"))).toContain("Finale perdants");
    expect(visible(render(match(), "public"))).not.toContain("Tableau principal");
    expect(render(match(), "public")).toContain('data-probe="live-status"');
    expect(visible(render(match(), "public", true))).toContain("Hors ligne");
  });

  it("la carte qu'elle reprend ne renvoie pas vers la page elle-même", () => {
    const html = render(match(), "public");
    expect(html).not.toContain("Page du match");
    expect(html).not.toContain('href="/suivre/tournois/12/matchs/34"');
  });
});

describe("page d'un match — cartes du round et bans", () => {
  const rules = (slots: string[][], overrides: Partial<TournamentMapRules> = {}): TournamentMapRules => ({
    ...EMPTY_MAP_RULES,
    rounds: [{ phaseId: 0, bracket: "UPPER", roundNumber: 2, slots }],
    ...overrides,
  });

  it("ordre des bans de la carte 1 et règle des cartes suivantes, sans réglage de cartes", () => {
    const lobby = visible(render(match(), "public"));
    expect(lobby).toContain("Bans de la carte 1 Alpha d'abord, puis Bravo");
    expect(lobby).toContain("L'équipe qui a perdu la carte précédente bannit en premier ; en cas d'égalité");
    expect(lobby).not.toContain("Cartes du tour");
  });

  it("keyFacts_refereedMatch_hostPlaysLeftAndRefereeCreatesGame", () => {
    const facts = visible(render(match({ refereeAssigned: true }), "public"));
    expect(facts).toContain("Hôte B Bravo Côté gauche en jeu");
    expect(facts).toContain("Arbitre Arbitre désigné Un arbitre suit ce match. Crée la partie");
    expect(facts).not.toContain("Bravo Crée la partie");
  });

  it("keyFacts_selfManaged_hostKeepsCreatesGame", () => {
    const facts = visible(render(match({ selfManaged: true }), "public"));
    expect(facts).toContain("Hôte B Bravo Crée la partie");
    expect(facts).not.toContain("Côté gauche en jeu");
    expect(facts).not.toContain("Arbitre désigné Crée la partie");
  });

  it("keyFacts_refereeRemovedUndecided_hostCreatesGameAgain", () => {
    // Arbitre retiré (opposition retenue comprise) : sans arbitre, l'hôte reprend la main.
    const facts = visible(render(match({ refereeAssigned: false, selfManaged: false }), "public"));

    expect(facts).toContain("Hôte B Bravo Crée la partie");
    expect(facts).not.toContain("Côté gauche en jeu");
  });

  it("keyFacts_refereedOpponentsPending_hostPendingWithoutDetail", () => {
    const html = render(match({ refereeAssigned: true, team2Id: null, team2Name: null, hostTeamId: null, firstBanTeamId: null }), "public");

    const facts = visible(html.slice(html.indexOf('data-fact="host"')));
    expect(facts).toContain("Hôte Adversaires à venir");
    expect(facts).not.toContain("Côté gauche en jeu");
  });

  it("keyFacts_completedRefereed_hostFactWithoutDetail", () => {
    // Match arbitré déjà joué (peut-être avant la règle) : personne n'affirme qui a créé la partie.
    const facts = visible(render(match({ status: "COMPLETED", refereeAssigned: true }), "public"));
    expect(facts).toContain("Hôte B Bravo");
    expect(facts).not.toContain("Côté gauche en jeu");
    expect(facts).not.toContain("Crée la partie");
  });

  it("OfficiatingSection_refereedMatch_refereeCardWithoutCreatesBadge", () => {
    // Le fait « Arbitre » dit déjà « Crée la partie » : la fiche de la page ne le répète pas.
    const source = readSource("app/(secured)/tournois/[id]/_components/MatchPage.tsx");
    expect(source).toContain("createsBadge={false}");
  });

  it("keyFacts_refereedMatchEnglish_playsOnLeftAndCreatesGame", () => {
    const facts = visible(render(match({ refereeAssigned: true }), "public", false, "en"));
    expect(facts).toContain("Left side in the game");
    expect(facts).toContain("Creates the game");
  });

  it("MatchMaps_playedRefereedMatch_hidesBanOrderRow", () => {
    // Match arbitré déjà joué : aucun premier ban affirmé, ni « adversaires à venir ».
    const text = visible(render(match({ status: "COMPLETED", refereeAssigned: true, firstBanTeamId: null }), "public"));
    expect(text).not.toContain("Bans de la carte 1");
    expect(text).not.toContain("Adversaires à venir");
  });

  it("MatchMaps_unrefereedMatchWithoutFirstBan_keepsBanOrderRow", () => {
    // Hors arbitrage, la ligne reste : seul un match arbitré joué la tait.
    const text = visible(render(match({ hostTeamId: null, firstBanTeamId: null }), "public"));
    expect(text).toContain("Bans de la carte 1");
  });

  it("MatchMaps_pendingRefereedMatch_showsRefereeBanOrder", () => {
    const text = visible(render(match({ refereeAssigned: true, firstBanTeamId: BRAVO }), "public"));
    expect(text).toContain("Bans de la carte 1 Bravo d'abord, puis Alpha");
  });

  it("règle du gagnant : le texte des cartes suivantes suit le réglage", () => {
    expect(visible(render(match(), "public", false, "fr", { ...EMPTY_MAP_RULES, nextBan: "WINNER" }))).toContain(
      "L'équipe qui a gagné la carte précédente bannit en premier",
    );
  });

  it("liste imposées et pools au public, sans « choix du perdant » (règle non appliquée)", () => {
    const html = render(match({ mapPicks: { "3": "Oasis" } }), "public", false, "fr", rules([["Ilios"], ["Busan", "Nepal"], ["Oasis", "Dorado"]]));
    const text = visible(html);
    // Le public lit les maps dans les faits clés, sans la liste outillée du tour.
    expect(text).toContain("Maps Map 1 : Ilios · imposée Map 2 : à choisir parmi Busan, Nepal Map 3 : Oasis");
    expect(text).not.toContain("choix du perdant");
    expect(text).not.toContain("Cartes du tour");
    expect(html).not.toContain("<select");
    expect(text).not.toContain("Paramétrer les cartes du tour");
    expect(text).not.toContain("Réinitialiser le tour");
  });

  it("le staff choisit dans le pool et règle les cartes du round ; la saisie libre de la carte 1 disparaît", () => {
    const html = render(match(), "staff", false, "fr", rules([["Ilios", "Nepal"]]));
    expect(html).toContain("<select");
    expect(visible(html)).toContain("Choisir la carte 1");
    expect(visible(html)).toContain("Paramétrer les cartes du tour");
    expect(html).not.toContain("Enregistrer la carte");
  });

  it("render_roundMapsSet_hidesFirstMapRowThatWouldContradictThem", () => {
    const text = visible(render(match(), "public", false, "fr", rules([["Ilios"]])));
    expect(text).not.toContain("Première map");
    expect(text).not.toContain("Pas encore choisie");
    expect(text).toContain("Map 1 : Ilios");
  });

  it("render_noRoundMaps_keepsFirstMapRow", () => {
    expect(visible(render(match(), "public", false, "fr", rules([])))).toContain("Pas encore choisie");
  });

  it("render_staffOnConfiguredRound_offersRoundReset", () => {
    expect(visible(render(match(), "staff", false, "fr", rules([["Ilios"]])))).toContain("Réinitialiser le tour");
  });

  it("render_tiebreakSet_publicReadsItInTheKeyFacts", () => {
    const tiebreaks = { tiebreaks: [{ phaseId: 0, bracket: "UPPER", roundNumber: 2, map: "Busan" }] };
    expect(visible(render(match(), "public", false, "fr", rules([], tiebreaks)))).toContain("Map de départage Busan");
    expect(visible(render(match(), "public", false, "en", rules([], tiebreaks)))).toContain("Tiebreak map Busan");
  });

  it("render_noTiebreak_noTiebreakFact", () => {
    expect(visible(render(match(), "public", false, "fr", rules([])))).not.toContain("Map de départage");
  });

  it("render_staffTiebreakLine_hintNotInsideParagraph", () => {
    const tiebreaks = { tiebreaks: [{ phaseId: 0, bracket: "UPPER", roundNumber: 2, map: "Busan" }] };
    const html = render(match(), "staff", false, "fr", rules([], tiebreaks));
    expect(html).not.toMatch(/<p[^>]*mapSlot[^>]*>(?:(?!<\/p>).)*<div/);
    expect(html).toContain("Busan");
  });

  it("render_staffOnUnsetRound_keepsRoundResetMountedButDisabled", () => {
    // Démonté, il laisserait tomber le focus sur le <body> après une réinitialisation réussie.
    const html = render(match(), "staff", false, "fr", rules([]));

    expect(html).toMatch(/<button[^>]*aria-disabled="true"[^>]*>Réinitialiser le tour/);
  });

  it("sans autogestion, une équipe du match lit le pool sans le choisir ; en autogestion, elle choisit", () => {
    const pool = rules([["Ilios", "Nepal"]]);
    expect(render(match(), "player", false, "fr", pool)).not.toContain("<select");
    mockLaunch = launch();
    expect(render(match({ selfManaged: true }), "player", false, "fr", pool)).toContain("<select");
  });

  it("en autogestion, un joueur de roster qui ne déclare pas « Prêt » lit le pool sans le choisir", () => {
    mockLaunch = launch({
      viewer: { role: "TEAM1", canDeclareReady: false, isReferee: false, isCaster: false, earlyContacts: true, ready: false },
    });
    expect(render(match({ selfManaged: true }), "player", false, "fr", rules([["Ilios", "Nepal"]]))).not.toContain("<select");
  });

  it("en anglais", () => {
    const text = visible(render(match(), "staff", false, "en", rules([["Ilios"]])));
    expect(text).toContain("Maps for this round");
    expect(text).toContain("Map 1 Ilios Fixed");
    expect(text).toContain("Map 1 bans Alpha first, then Bravo");
    expect(text).toContain("Set up this round's maps");
  });
});

describe("page d'un match — arbitrage × lecteur", () => {
  it("render_officiatingLine_nameKnown_showsNamedForm", () => {
    refereeNames = [{ matchId: 34, refereeKey: "k-juge", pseudo: "Juge" }];

    const html = render(match({ refereeAssigned: true, refereeKey: "k-juge" }), "other");

    expect(visible(html)).toContain("Arbitre Juge");
  });

  it("render_officiatingLine_staleKey_keepsArbitreDesigne", () => {
    refereeNames = [{ matchId: 34, refereeKey: "k-ancien", pseudo: "Ancien" }];

    const html = render(match({ refereeAssigned: true, refereeKey: "k-juge" }), "other");

    expect(visible(html)).toContain("Arbitre désigné");
    expect(html).not.toContain("Ancien");
  });

  it("arbitre : « Arbitre désigné » pour tous, sa fiche aux seules parties du match et au staff", () => {
    const referee = { userId: 77, pseudo: "Juge", battletag: "Juge#3333", battletagVerified: true, ready: false, contactsShown: true, isViewer: false };
    mockLaunch = launch({ referee });
    const page = match({ refereeAssigned: true });
    for (const viewer of ["public", "other"] as const) {
      const html = render(page, viewer);
      expect(visible(html)).toContain("Arbitre désigné");
      expect(html).not.toContain("Juge");
    }
    for (const viewer of ["player", "staff"] as const) {
      const html = render(page, viewer);
      expect(visible(html)).toContain("Arbitre désigné");
      expect(html).toContain("Juge#3333");
      expect(visible(html)).toContain("À ajouter en ami");
      expect(html).not.toContain("À inviter dans la partie");
      // Arbitre désigné : pas d'aide-mémoire d'autogestion (les paramètres de
      // partie, eux, ont leur section et restent lus).
      expect(html).not.toContain("Réglez les paramètres de la partie.");
    }
  });

  it("les paramètres de partie ont leur section, pour tout le monde et pour tous les jeux", () => {
    // Lus sans compte comme par un joueur, en Overwatch comme en Marvel Rivals.
    for (const viewer of ["public", "other", "player", "staff"] as const) {
      const html = visible(render(match(), viewer));
      expect(html).toContain("Paramètres de partie Paramètres compétitifs Killcam désactivée Pause lors de la déconnexion d'un joueur");
    }
    const mr = visible(render(match(), "player", false, "fr", EMPTY_MAP_RULES, "MR"));
    expect(mr).toContain("Paramètres de partie Paramètres compétitifs Killcam désactivée");
  });

  it("les paramètres de partie en anglais", () => {
    const html = visible(render(match(), "player", false, "en"));
    expect(html).toContain("Game settings Competitive settings Killcam disabled Pause when a player disconnects");
  });

  it("l'étape des paramètres ne répète pas la liste : la section la porte une seule fois", () => {
    const html = render(match({ selfManaged: true }), "player");
    expect(/Réglez les paramètres de la partie\.\s*<ul[^>]*>/.test(html)).toBe(false);
    expect(visible(html).match(/Paramètres compétitifs/g)).toHaveLength(1);
  });

  it("autogestion : l'aide-mémoire pour qui organise le match, l'invitation des casters avec un caster", () => {
    const self = match({ selfManaged: true });
    for (const viewer of ["player", "staff"] as const) {
      const html = visible(render(self, viewer));
      expect(html).toContain("Autogestion");
      expect(html).toContain("L'équipe hôte crée la partie.");
      expect(html).toContain("Réglez les paramètres de la partie.");
      expect(html).not.toContain("Invitez les casters du match.");
    }
    const cast = visible(render(match({ selfManaged: true, casters: [matchCaster()] }), "player"));
    expect(cast).toContain("Invitez les casters du match.");
  });

  it("render_selfManaged_spectatorAndOutsiderReadKeyFactNoSteps", () => {
    const self = match({ selfManaged: true });
    for (const viewer of ["public", "other"] as const) {
      const html = visible(render(self, viewer));
      // La description neutre des faits clés, pas les consignes à l'impératif.
      expect(html).toContain("Autogestion");
      expect(html).not.toContain("Réglez les paramètres de la partie.");
      // Les paramètres de partie restent lus : ils ne sont pas une consigne d'organisation.
      expect(html).toContain("Paramètres de partie");
    }
  });

  it("render_selfManaged_registeredCasterReadsSteps", () => {
    const html = visible(render(match({ selfManaged: true, casters: [matchCaster({ userId: 900 })] }), "caster"));
    expect(html).toContain("Invitez les casters du match.");
  });

  it("l'explication d'une décision attend derrière le « i », jamais en paragraphe", () => {
    const html = render(match({ refereeAssigned: true }), "public");
    expect(html).toContain(`aria-label="${infoHintLabel("fr", "Arbitre désigné").replaceAll("'", "&#x27;")}"`);
    // Le texte vit dans l'explication du « i », après son bouton — plus en paragraphe.
    const hint = html.indexOf(infoHintLabel("fr", "Arbitre désigné").replaceAll("'", "&#x27;"));
    expect(html.indexOf("Un arbitre suit ce match.")).toBeGreaterThan(hint);
    expect(html).not.toContain('<p class="decision">');
    const staff = render(match(), "staff");
    expect(staff).toContain(`aria-label="${infoHintLabel("fr", "Aucune décision").replaceAll("'", "&#x27;")}"`);
    expect(staff).not.toContain('<p class="decision">');
    // L'autogestion suit la même règle : sa phrase est derrière le « i ».
    const self = render(match({ selfManaged: true }), "public");
    expect(self).toContain(`aria-label="${infoHintLabel("fr", "Autogestion").replaceAll("'", "&#x27;")}"`);
    expect(self).not.toContain('<p class="decision">');
  });

  it("sans décision : avertissement au staff seul, rien aux autres", () => {
    expect(visible(render(match(), "staff"))).toContain("Aucune décision");
    for (const viewer of ["public", "other", "player"] as const) {
      const html = visible(render(match(), viewer));
      expect(html).not.toContain("Aucune décision");
      expect(html).not.toContain("Arbitrage");
    }
  });

  it("match terminé : plus rien à dire de l'arbitrage", () => {
    const html = visible(render(match({ status: "COMPLETED", refereeAssigned: true, winnerTeamId: ALPHA }), "staff"));
    expect(html).not.toContain("Arbitre désigné");
  });
});

describe("page d'un match — streams et casters", () => {
  const streams = [
    { id: 1, liveUrl: "https://twitch.tv/bluegenji", staff: false },
    { id: 2, liveUrl: "https://kick.com/autre_voix", staff: false },
  ];
  const casters = [
    matchCaster({ userId: 900, pseudo: "Voix", streamId: 1 }),
    matchCaster({ userId: 901, pseudo: "Echo", streamId: 1 }),
    matchCaster({ userId: 902, pseudo: "Solo", streamId: 2 }),
  ];
  const cast = (overrides: Partial<BracketMatch> = {}) =>
    match({ streams, casters, liveUrl: "https://twitch.tv/bluegenji", liveTrigger: "MANUAL", liveStartedAt: "2026-01-01T00:00:00.000Z", ...overrides });

  it("tous les liens, chacun avec ses casters, au nom de la chaîne", () => {
    const html = render(cast(), "public");
    const section = html.slice(html.indexOf("Casts"));
    expect(section).toContain('href="https://twitch.tv/bluegenji"');
    expect(section).toContain('href="https://kick.com/autre_voix"');
    expect(visible(section)).toContain("bluegenji");
    expect(visible(section)).toContain("autre_voix");
    expect(visible(section)).toMatch(/Voix\s*,\s*Echo/);
    expect(visible(section)).toContain("Solo");
    // Chaque caster est un nom cliquable (`PlayerLink`) pour un membre, co-cast compris.
    const member = render(cast(), "other");
    for (const id of [900, 901, 902]) expect(member.slice(member.indexOf("Casts"))).toContain(`href="/joueurs/${id}"`);
    expect(visible(html)).toContain("triez les joueurs par rôle");
    // La carte reprise ne garde que le premier lien, sans « +N » vers la page elle-même.
    expect(html).not.toContain("les autres streams de");
  });

  it("sans compte, un caster masqué (identifiant négatif) est nommé sans lien vers /joueurs", () => {
    const hidden = [
      matchCaster({ userId: -1, pseudo: "Voix", streamId: 1 }),
      matchCaster({ userId: -2, pseudo: "Solo", streamId: 2 }),
    ];
    const html = render(cast({ casters: hidden }), "public");
    const section = html.slice(html.indexOf("Casts"));
    expect(section).not.toContain("/joueurs/");
    expect(visible(section)).toContain("Voix");
    expect(visible(section)).toContain("Solo");
  });

  it("sans annonce de cast, les liens sont tus mais les casters restent", () => {
    const html = visible(render(cast({ liveTrigger: null, liveStartedAt: null }), "public"));
    expect(html).toContain("Lien pas encore publié");
    expect(html).toMatch(/Voix\s*,\s*Echo/);
  });

  it("deux liens au même texte se distinguent par leur numéro, texte et nom accessible", () => {
    const html = render(
      cast({
        streams: [
          { id: 1, liveUrl: "https://www.youtube.com/watch?v=aaa", staff: false },
          { id: 2, liveUrl: "https://www.youtube.com/watch?v=bbb", staff: false },
          { id: 3, liveUrl: "https://twitch.tv/bluegenji", staff: false },
        ],
        casters: [matchCaster({ userId: 900, streamId: 1 }), matchCaster({ userId: 901, streamId: 2 }), matchCaster({ userId: 902, streamId: 3 })],
        liveUrl: "https://www.youtube.com/watch?v=aaa",
      }),
      "public",
    );
    const section = html.slice(html.indexOf("Casts"));
    expect(section).toContain(">YouTube 1<");
    expect(section).toContain(">YouTube 2<");
    expect(section).toMatch(/aria-label="YouTube 2[^"]*"/);
    // Un texte unique ne prend pas de numéro.
    expect(section).toContain(">bluegenji<");
  });

  it("garde le premier lien qu'aucun stream visible ne porte, comme la carte", () => {
    const html = render(cast({ streams: [], casters: [], liveUrl: "https://twitch.tv/bluegenji" }), "public");
    const section = html.slice(html.indexOf("Casts"));
    expect(section).toContain('href="https://twitch.tv/bluegenji"');
    expect(visible(section)).not.toContain("Aucun caster inscrit");
  });

  it("sans caster ni lien : le dit, sans rappel du tri par rôle", () => {
    const html = visible(render(match(), "public"));
    expect(html).toContain("Casters Aucun caster");
    expect(html).not.toContain("Casts");
    expect(html).not.toContain("triez les joueurs par rôle");
  });

  it("BattleTags des casters « À inviter — obligatoire » aux parties du match, jamais au public", () => {
    mockLaunch = launch({ casters: [caster()] });
    const page = cast();
    const party = render(page, "player");
    expect(party).toContain("Voix#2222");
    expect(visible(party)).toContain("À inviter — obligatoire");
    expect(visible(party)).toContain("Casters à inviter");
    const pub = render(page, "public");
    expect(pub).not.toContain("Voix#2222");
    expect(visible(pub)).not.toContain("À inviter — obligatoire");
  });

  // Décision 35 (2026-10-28) : en Marvel Rivals, on n'invite pas par BattleTag.
  it("MatchPage_marvelRivals_noInviteNotesAndNeutralHeading", () => {
    const mrCaster: LaunchCaster = { userId: 900, pseudo: "Voix", discordTag: "voix", ready: false, contactsShown: true, isViewer: false };
    mockLaunch = launch({ battletagRelevant: false, casters: [mrCaster], referee: { userId: 77, pseudo: "Juge", ready: false, contactsShown: true, isViewer: false } });
    const page = cast({ refereeAssigned: true });

    const fr = visible(render(page, "player", false, "fr", EMPTY_MAP_RULES, "MR"));
    const en = visible(render(page, "player", false, "en", EMPTY_MAP_RULES, "MR"));

    expect(fr).toContain("Contacts des casters");
    expect(fr).toContain("voix");
    expect(fr).toContain("Juge");
    expect(fr).not.toContain("À inviter");
    expect(fr).not.toContain("Casters à inviter");
    expect(en).toContain("Caster contacts");
    expect(en).not.toContain("To invite");
  });

  it("render_launchSaysBattletagIrrelevant_noInviteNoteEvenOnOverwatchCard", () => {
    // Le serveur fait foi (jeu du tournoi), pas le jeu lu dans la fiche.
    mockLaunch = launch({ battletagRelevant: false, casters: [caster()] });
    const party = visible(render(cast(), "player"));
    expect(party).not.toContain("À inviter — obligatoire");
    expect(party).not.toContain("Casters à inviter");
  });

  it("sa propre fiche de caster ne porte pas la note d'invitation", () => {
    mockLaunch = launch({ casters: [caster({ isViewer: true })], viewer: { role: "CASTER", canDeclareReady: true, isReferee: false, isCaster: true, earlyContacts: false, ready: false } });
    const html = visible(render(cast(), "caster"));
    expect(html).not.toContain("À inviter — obligatoire");
  });
});

describe("page d'un match — contacts : qui les demande", () => {
  it("ne lit rien pour le public, un membre sans lien avec le match, ou une fiche figée", () => {
    mockLaunch = launch();
    render(match(), "public");
    render(match(), "other");
    render(match(), "player", true);
    expect(mockEnabled).toEqual([false, false, false]);
  });

  it("les lit pour un joueur du match et le staff", () => {
    mockLaunch = launch();
    render(match(), "player");
    render(match(), "staff");
    expect(mockEnabled).toEqual([true, true]);
  });

  it("un caster ne les lit que le temps du match", () => {
    const page = match({ casters: [matchCaster({ userId: 900 })] });
    render({ ...page, startAt: "2099-01-01T00:00:00.000Z" }, "caster");
    expect(mockEnabled).toEqual([false]);
  });
});

// MATCH-PAGE-CONNECT : infos de connexion et tag Discord de l'arbitre aux
// seules parties du match (`docs/features/MATCH_PAGE_CONNECT.md`).
describe("page d'un match — infos de connexion", () => {
  const juge = { userId: 77, pseudo: "Juge", discordTag: "juge", battletag: "Juge#3333", battletagVerified: true, ready: false, contactsShown: true, isViewer: false };
  const staffOnly = { role: "REFEREE", canDeclareReady: false, isReferee: false, isCaster: false, earlyContacts: true, ready: false } as const;

  it("render_playerOfMatch_connectionSectionWithBothTeamsContacts", () => {
    mockLaunch = launch();

    const html = render(match(), "player");

    expect(visible(html)).toContain("Infos de connexion");
    expect(html).toContain("Alpha#1111");
    expect(html).toContain("Bravo#1111");
  });

  it("render_playerOfOtherSide_connectionSectionShown", () => {
    mockLaunch = launch({ viewer: { role: "TEAM2", canDeclareReady: true, isReferee: false, isCaster: false, earlyContacts: true, ready: false } });

    const html = render(match(), "player");

    expect(visible(html)).toContain("Infos de connexion");
  });

  it("render_connectionSectionRefereedLaunch_hostBadgeLeftSideInGame", () => {
    // La fiche lit sa propre lecture : elle ne contredit pas les cartes voisines si l'instantané la devance.
    mockLaunch = launch({ referee: null, refereeAssigned: true });

    const html = visible(render(match({ refereeAssigned: false }), "player"));

    expect(html).toContain("Équipe hôte — côté gauche en jeu");
    expect(html).not.toContain("Héberge la partie — crée le salon");
  });

  it("render_connectionSectionUnrefereedLaunchRefereedSnapshot_hostBadgeCreatesLobby", () => {
    mockLaunch = launch({ referee: null, refereeAssigned: false });

    const html = visible(render(match({ refereeAssigned: true }), "player"));

    expect(html).toContain("Héberge la partie — crée le salon");
    expect(html).not.toContain("côté gauche en jeu");
  });

  it("render_connectionSection_hostTeamFirst", () => {
    mockLaunch = launch({ hostTeamId: BRAVO });

    const html = render(match(), "player");

    expect(html.indexOf("Bravo#1111")).toBeLessThan(html.indexOf("Alpha#1111"));
  });

  it("render_teamContactsNotYetShown_saysWhenInsteadOfBareNote", () => {
    mockLaunch = launch({ team2: { ...side(BRAVO, "Bravo"), contacts: [], contactsShown: false } });

    const html = visible(render(match(), "player"));

    expect(html).toContain("Les contacts s'affichent au lancement");
    expect(html).not.toContain("Contacts non affichés.");
  });

  it("render_casterViewerTeamContactsNotYetShown_noReferenceToContactsAction", () => {
    mockLaunch = launch({
      team2: { ...side(BRAVO, "Bravo"), contacts: [], contactsShown: false },
      viewer: { role: "CASTER", canDeclareReady: true, isReferee: false, isCaster: true, earlyContacts: false, ready: false },
    });

    const html = visible(render(match(), "player"));

    expect(html).toContain("Les contacts s'affichent au lancement.");
    expect(html).not.toContain("ou dès maintenant");
  });

  it("render_registeredCaster_connectionSectionShown", () => {
    mockLaunch = launch({ viewer: { role: "CASTER", canDeclareReady: true, isReferee: false, isCaster: true, earlyContacts: false, ready: false } });
    const page = match({ casters: [matchCaster({ userId: 900 })] });

    const html = render(page, "caster");

    expect(visible(html)).toContain("Infos de connexion");
    expect(html).toContain("Alpha#1111");
  });

  it("render_assignedReferee_connectionSectionShown", () => {
    mockLaunch = launch({ viewer: { role: "MATCH_REFEREE", canDeclareReady: true, isReferee: true, isCaster: false, earlyContacts: true, ready: false } });

    const html = render(match({ refereeAssigned: true }), "staff");

    expect(visible(html)).toContain("Infos de connexion");
    expect(html).toContain("Bravo#1111");
  });

  it("render_staffWithoutRoleOnMatch_noConnectionSection", () => {
    mockLaunch = launch({ viewer: staffOnly });

    const html = render(match(), "staff");

    expect(visible(html)).not.toContain("Infos de connexion");
    expect(html).not.toContain("Alpha#1111");
    expect(html).not.toContain("Bravo#1111");
  });

  it("render_publicOtherOrFrozen_noConnectionSection", () => {
    mockLaunch = launch();
    for (const html of [render(match(), "public"), render(match(), "other"), render(match(), "player", true)]) {
      expect(visible(html)).not.toContain("Infos de connexion");
      expect(html).not.toContain("Alpha#1111");
    }
  });

  it("render_english_connectionSectionTitleAndFriendNote", () => {
    mockLaunch = launch({ referee: juge });

    const html = visible(render(match({ refereeAssigned: true }), "player", false, "en"));

    expect(html).toContain("Connection info");
    expect(html).toContain("Add as a friend");
  });

  it("render_refereeDiscordTagSent_shownWithCopyButton", () => {
    mockLaunch = launch({ referee: juge });

    const html = render(match({ refereeAssigned: true }), "player");

    expect(html).toContain(">juge<");
    expect(html).toContain('aria-label="Copier le Discord de Juge : juge"');
  });

  it("render_refereeDiscordTagNotSent_noDiscordLineOnRefereeCard", () => {
    const { discordTag: _omitted, ...withoutDiscord } = juge;
    mockLaunch = launch({ referee: withoutDiscord, viewer: staffOnly });

    const html = render(match({ refereeAssigned: true }), "staff");

    expect(html).toContain("Juge#3333");
    expect(html).not.toContain(">juge<");
  });
});

describe("« Page du match » sur la carte du plateau", () => {
  function card(page: BracketMatch, spectator = false, onPage = false) {
    const row = (
      <ToastProvider>
        <LiveProvider
          canManage={false}
          canSchedule={false}
          refereeScheduling={false}
          launchPhase
          openConfig={() => undefined}
          openSchedule={() => undefined}
          openReplay={() => undefined}
          viewerUserId={1}
          myTeamId={null}
          castBlock="NOT_CASTER"
        >
          <MatchPageScope value={onPage}>
            <MatchRow match={page} adminResolvable={false} onOpenAdminModal={() => undefined} scoreLocked={false} roundNumber={2} />
          </MatchPageScope>
        </LiveProvider>
      </ToastProvider>
    );
    return renderToStaticMarkup(spectator ? <SpectatorViewProvider>{row}</SpectatorViewProvider> : row);
  }

  it("rejoint les actions de la carte : une entrée du pied, nom accessible qui commence par le texte, plus de lien à part", () => {
    const html = card(match());
    expect(html).toContain('data-action="matchPage" data-primary="true">Page du match : Alpha contre Bravo');
    expect(html).not.toContain("pageLink");
    expect(html).not.toContain("<p");
  });

  it("se tait sous la page du match elle-même", () => {
    expect(card(match(), false, true)).not.toContain('data-action="matchPage"');
  });

  it("tu sur une exemption, présent sur un match en attente d'adversaire", () => {
    expect(card(match({ team2Id: null, team2Name: null, status: "COMPLETED", winnerTeamId: ALPHA }))).not.toContain("Page du match");
    expect(card(match({ team2Id: null, team2Name: null, status: "PENDING" }))).toContain("Page du match");
  });

  it("le « +N » des streams suivants mène à la page, le premier lien seul reste sur la carte", () => {
    const html = card(
      match({
        streams: [
          { id: 1, liveUrl: "https://twitch.tv/bluegenji", staff: false },
          { id: 2, liveUrl: "https://twitch.tv/autre", staff: false },
          { id: 3, liveUrl: "https://kick.com/tiers", staff: false },
        ],
        casters: [matchCaster({ streamId: 1 }), matchCaster({ userId: 901, streamId: 2 }), matchCaster({ userId: 902, streamId: 3 })],
        liveUrl: "https://twitch.tv/bluegenji",
        liveTrigger: "MANUAL",
        liveStartedAt: "2026-01-01T00:00:00.000Z",
      }),
    );
    expect(html).toContain('href="https://twitch.tv/bluegenji"');
    expect(html).not.toContain('href="https://twitch.tv/autre"');
    expect(html).toContain(">+2<");
    expect(html).toContain('aria-label="+2 : les autres streams de Alpha contre Bravo"');
    // Le « +2 » nu dit sa portée aussi à qui voit l'écran : infobulle.
    expect(html).toContain('title="+2 : les autres streams de Alpha contre Bravo"');
  });
});

describe("page d'un match — mêmes gestes que la carte du plateau", () => {
  // `useMatchCardModel` : la page offre exactement les actions de la carte,
  // sauf le lien vers elle-même.
  const actionIds = (html: string) => [...html.matchAll(/data-action="([^"]+)"/g)].map((found) => found[1]);

  it("render_page_actionNamesFollowPageSidesHostFirst", () => {
    // Le titre dit « Bravo contre Alpha » (hôte à gauche) : les noms accessibles des gestes aussi.
    const html = render(match(), "staff");
    expect(html).toMatch(/: Bravo contre Alpha/);
    expect(html).not.toMatch(/: Alpha contre Bravo/);
  });

  it("render_staff_sameActionsAsBoardCardWithoutMatchPage", () => {
    const page = match({ startAt: "2099-01-01T00:00:00.000Z" });
    const onPage = actionIds(render(page, "staff"));
    const onCard = actionIds(render(page, "staff", false, "fr", EMPTY_MAP_RULES, "OW", true));
    expect(onPage.length).toBeGreaterThan(1);
    expect(onPage).toEqual(onCard.filter((id) => id !== "matchPage"));
  });

  it("render_player_sameActionsAsBoardCardWithoutMatchPage", () => {
    const page = match({ selfManaged: true });
    const onPage = actionIds(render(page, "player"));
    const onCard = actionIds(render(page, "player", false, "fr", EMPTY_MAP_RULES, "OW", true));
    expect(onPage.length).toBeGreaterThan(0);
    expect(onPage).toEqual(onCard.filter((id) => id !== "matchPage"));
  });
});

describe("page d'un match — nom du tour", () => {
  // Tableau de quatre tours ; la page est au deuxième (match 3) : un quart de finale.
  const rounds = (bracket: BracketMatch["bracket"]) => [
    bracketMatch({ id: 401, tournamentId: 12, bracket, roundNumber: 1, matchNumber: 1 }),
    bracketMatch({ id: 403, tournamentId: 12, bracket, roundNumber: 3, matchNumber: 1 }),
    bracketMatch({ id: 404, tournamentId: 12, bracket, roundNumber: 4, matchNumber: 1 }),
  ];

  it("render_upperQuarterFinal_headerNamesTheRoundLikeTheBracket", () => {
    const html = visible(render(match(), "public", false, "fr", EMPTY_MAP_RULES, "OW", false, [], rounds("UPPER")));
    expect(html).toContain("Coupe d'hiver · Quart de finale 3");
    expect(html).not.toContain("Manche 2 · Match 3");
  });

  it("render_lowerQuarterFinal_headerPrefixedByLowerBracket", () => {
    const page = match({ bracket: "LOWER" });
    const html = visible(render(page, "public", false, "fr", EMPTY_MAP_RULES, "OW", false, [], rounds("LOWER")));
    expect(html).toContain("Tableau perdants · Quart de finale 3");
  });

  it("render_upperQuarterFinalEnglish_headerTranslated", () => {
    const html = visible(render(match(), "public", false, "en", EMPTY_MAP_RULES, "OW", false, [], rounds("UPPER")));
    expect(html).toContain("Coupe d'hiver · Quarterfinal 3");
  });
});

describe("page d'un match — sous /en", () => {
  it("rédige ses blocs en anglais, liens sans préfixe réécrits sous /en", () => {
    const html = visible(render(match({ selfManaged: true, casters: [matchCaster()], streams: [{ id: 1, liveUrl: null, staff: false }], firstMap: "Tokyo" }), "public", false, "en"));
    for (const english of ["Bravo vs Alpha", "Host", "Creates the game", "First ban", "First map", "Sides Left: Bravo Right: Alpha", "Casters", "Self-managed", "Final", "Stream 1", "Link not published yet"]) {
      expect(html).toContain(english);
    }
    for (const french of ["Hôte : crée la partie", "Première map", "Aucun caster", "Lien pas encore publié", "Étapes"]) {
      expect(html).not.toContain(french);
    }
    expect(visible(render(match(), "staff", false, "en"))).toContain("No decision");
  });

  it("match introuvable : rien de la page, la fiche le dit (clés présentes dans les deux langues)", () => {
    const en = messagesFor("en").tournament.matchPage;
    const fr = messagesFor("fr").tournament.matchPage;
    expect(Object.keys(en).sort()).toEqual(Object.keys(fr).sort());
    expect(en.missingTitle).toBe("Match not found");
    expect(fr.missingTitle).toBe("Match introuvable");
  });

  it("messages_matchPageNamespace_frEnSameKeys", () => {
    const keys = (tree: object, prefix = ""): string[] =>
      Object.entries(tree).flatMap(([key, value]) =>
        typeof value === "object" && value !== null ? keys(value, `${prefix}${key}.`) : [`${prefix}${key}`],
      );
    expect(keys(messagesFor("en").matchPage).sort()).toEqual(keys(messagesFor("fr").matchPage).sort());
  });
});

describe("page d'un match — salons vocaux d'équipe", () => {
  const opened = { team1State: "OPEN", team2State: "OPEN" } as const;

  it("render_voiceOpen_staffReadsOpenStatesInOneLiveRegion", () => {
    const html = render(match({ voice: opened }), "staff");
    expect(visible(html)).toContain("Salon vocal : ouvert");
    // Décision de l'utilisateur du 2026-11-04 : jamais le nombre de présents.
    expect(visible(html)).not.toMatch(/\d\/5/);
    // L'état change sans que la personne touche à rien : annoncé.
    expect(html.match(/<div aria-live="polite" aria-atomic="false">/g)).toHaveLength(1);
    expect(html).toMatch(/<div aria-live="polite" aria-atomic="false"><ul[\s\S]*<\/ul><\/div>/);
  });

  it("render_voiceOpen_neverSaysTheMatchWaits", () => {
    const html = visible(render(match({ voice: opened }), "staff"));
    expect(html).not.toContain("se lance quand");
    expect(html).not.toContain("n'attend pas");
    expect(html).not.toContain("complet");
  });

  it("render_voiceNotCreated_saysOpeningSoon", () => {
    const html = render(match({ voice: { team1State: "WAITING", team2State: "WAITING" } }), "staff");
    expect(visible(html)).toContain("Salon vocal : bientôt ouvert");
  });

  it("render_voiceFailed_saysUnavailableWithoutGateNote", () => {
    const html = visible(render(match({ voice: { ...opened, team1State: "FAILED" } }), "staff"));
    expect(html).toContain("Salon vocal : indisponible, nouvelle tentative en cours");
    expect(html).not.toContain("Un salon est indisponible");
  });

  it("render_voiceFailedEnglish_saysUnavailable", () => {
    const html = visible(render(match({ voice: { ...opened, team2State: "FAILED" } }), "staff", false, "en"));
    expect(html).toContain("Voice channel: unavailable, trying again");
    expect(html).toContain("Voice channel: open");
  });

  it("editPage_source_refusalKeepsSavedConfirmationAndSaysEveryRefusal", () => {
    const source = readSource("app/(secured)/tournois/[id]/modifier/page.tsx");
    const refusal = source.indexOf("if (refusals.length > 0) {");

    // Ce qui est enregistré à côté d'un refus est confirmé, puis tous les refus sont dits.
    expect(refusal).toBeGreaterThan(-1);
    expect(source).toContain("settledRefusals(planningResult, voiceResult, checkInResult)");
    expect(source.indexOf("showSuccess(", refusal)).toBeLessThan(source.indexOf("throw mergeRefusals(refusals)"));
    expect(source.indexOf("throw mergeRefusals(refusals)")).toBeLessThan(source.indexOf("router.push("));
  });

  it("matchPage_source_voiceFollowsStreamLive", () => {
    // Flux sain : l'instantané suffit ; la relecture REST ne sert que flux coupé.
    const source = readSource("app/(secured)/tournois/[id]/_components/MatchPage.tsx");
    expect(source).toContain("useMatchVoice(match, organizes && !frozen && match.status !== \"COMPLETED\", streamLive)");
  });

  it("render_voiceForSpectatorOrFrozenOrNoOption_sectionAbsent", () => {
    expect(visible(render(match({ voice: opened }), "public"))).not.toContain("Salon vocal");
    expect(visible(render(match({ voice: opened }), "staff", true))).not.toContain("Salon vocal");
    expect(visible(render(match(), "staff"))).not.toContain("Salon vocal");
  });

  it("render_voiceEnglishOpen_neverSaysFull", () => {
    expect(visible(render(match({ voice: opened }), "staff", false, "en"))).not.toContain("full ·");
  });

  it("render_voiceEnglish_readsVoiceChannel", () => {
    const html = render(match({ voice: opened }), "staff", false, "en");
    expect(visible(html)).toContain("Voice channel: open");
    expect(visible(html)).not.toContain("once both channels are full");
  });
});

describe("page d'un match — mise en page (CSS)", () => {
  const css = (file: string) => readSource(`app/(secured)/tournois/[id]/_components/${file}`);
  const rule = (source: string, selector: string) => source.slice(source.indexOf(`${selector} {`), source.indexOf("}", source.indexOf(`${selector} {`)));

  it("grid_singleColumnByAttributeNotHas", () => {
    const source = css("MatchPage.module.css");
    expect(source).toContain('.grid[data-columns="1"]');
    expect(source).not.toContain(":has(> .column:empty)");
  });

  it("streamLinks_centredWithoutMinHeight", () => {
    for (const [file, selector] of [["MatchPage.module.css", ".streamLink"], ["MatchLiveStrip.module.css", ".link"]]) {
      const block = rule(css(file), selector);
      expect(block).toContain("align-self: center");
      expect(block).not.toContain("min-height");
    }
  });

  // Les faits du bandeau (hôte, carte, arbitre, casters) ont quitté la carte
  // (`docs/features/MATCH_CARD_LAYOUT.md`) : plus de classe `.fact` à border.
});

describe("pointTargetFacts", () => {
  const TEXT = {
    firstTo: (points: string) => `premier à ${points}`,
    mapFirstTo: (map: string, points: string) => `Map ${map} : premier à ${points}`,
    othersFirstTo: (points: string) => `Maps suivantes : premier à ${points}.`,
  };

  it("pointTargetFacts_formatOff_returnsNoFact", () => {
    expect(pointTargetFacts({ mapPointTarget: null, mapPointTargets: null }, "Points", TEXT)).toEqual([]);
  });

  it("pointTargetFacts_uniformTargets_returnsSingleValue", () => {
    expect(pointTargetFacts({ mapPointTarget: 5, mapPointTargets: [5, 5] }, "Points", TEXT)).toEqual([
      { id: "pointTarget", label: "Points", value: "premier à 5" },
    ]);
  });

  it("pointTargetFacts_perMapTargets_listsEachMapWithDetail", () => {
    const [fact] = pointTargetFacts({ mapPointTarget: 5, mapPointTargets: [5, 3] }, "Points", TEXT);
    expect(fact.detail).toBe("Maps suivantes : premier à 5.");
    expect(renderToStaticMarkup(<>{fact.value}</>)).toMatch(/Map 1 : premier à 5<\/span><span>Map 2 : premier à 3/);
  });

  it("pointTargetFacts_everyMapOfFormatSet_omitsFollowingMapsDetail", () => {
    const [fact] = pointTargetFacts({ mapPointTarget: 5, mapPointTargets: [5, 3, 7] }, "Points", TEXT, { type: "BO", value: 3 });
    expect(fact.detail).toBeUndefined();
    expect(renderToStaticMarkup(<>{fact.value}</>)).toContain("Map 3 : premier à 7");
  });
});
