/**
 * Lot 8b-1 — les **gestes** de la fiche d'un tournoi sous `/en` : inscription,
 * abandon, score, forfait, signalement, lancement, outils du staff posés sur la
 * page, notifications et confirmations, et la table des refus (`error-map`).
 *
 * Trois gardes :
 * 1. le français ne bouge pas — table des refus égale à la référence relevée
 *    avant le lot, phrases égales aux modules partagés qu'elles remplacent ;
 * 2. rendue sous `/en`, une fenêtre ou un geste ne laisse aucun français ;
 * 3. chaque message des trois espaces donne le même texte que `next-intl`.
 *
 * Rendu serveur, comme `tests/tournois/tournament-dialogs-render.test.tsx` :
 * portail remplacé par son contenu, premier effet joué une fois, hooks de
 * comportement (DOM) neutralisés.
 */
import { afterAll, beforeAll, describe, expect, it, jest } from "@jest/globals";

jest.mock("react-dom", () => {
  const actual = jest.requireActual<typeof import("react-dom")>("react-dom");
  return { ...actual, createPortal: (node: unknown) => node };
});
const effects = { armed: false };
jest.mock("react", () => {
  const actual = jest.requireActual<typeof import("react")>("react");
  return {
    ...actual,
    useEffect: (effect: () => void) => {
      if (!effects.armed) return;
      effects.armed = false;
      effect();
    },
  };
});
jest.mock("@/lib/shared/hooks/useDialogBehavior", () => ({ useDialogBehavior: () => ({ current: null }) }));
// La garde d'envoi pose son propre effet (suivi du montage) : au repos, sans
// lui, l'effet unique rejoué ici reste celui qui monte le dialogue.
jest.mock("@/lib/shared/hooks/useBusyGuard", () => ({
  useBusyGuard: () => ({
    busy: false,
    isBusy: () => false,
    run: <T,>(task: () => Promise<T>) => task(),
    isMounted: () => true,
  }),
}));
jest.mock("next/navigation", () => ({
  usePathname: () => "/en/tournois/1",
  useSearchParams: () => new URLSearchParams(""),
  useParams: () => ({ id: "1" }),
  useRouter: () => ({ push: () => undefined, replace: () => undefined, refresh: () => undefined, prefetch: () => undefined, back: () => undefined, forward: () => undefined }),
}));

import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createTranslator } from "next-intl";
import referenceErrors from "../fixtures/tournament-errors-fr-before-lot8b.json";
import enActions from "@/messages/en/tournamentActions.json";
import enDialogs from "@/messages/en/tournamentDialogs.json";
import { savedToastKey } from "@/app/(secured)/tournois/[id]/_hooks/useScoreForm";
import frActions from "@/messages/fr/tournamentActions.json";
import frDialogs from "@/messages/fr/tournamentDialogs.json";
import enTournamentErrors from "@/messages/en/tournamentErrors.json";
import frTournamentErrors from "@/messages/fr/tournamentErrors.json";
import {
  ERROR_MESSAGES,
  FR_ERRORS_TEXT,
  UNKNOWN_ERROR_MESSAGE,
  mapBatchError,
  mapEntrantError,
  mapError,
} from "@/app/(secured)/tournois/[id]/_lib/error-map";
import {
  FR_ACTIONS_TEXT,
  advanceSuccessText,
  launchErrorText,
  refereeSchedulingErrorText,
  rollbackStageText,
} from "@/app/(secured)/tournois/[id]/_lib/actions-text";
import {
  adminProposalText,
  mapViolationText,
  scoreBlockerText,
  scoreViolationText,
} from "@/app/(secured)/tournois/[id]/_lib/dialogs-text";
import { FR_DIALOGS_TEXT } from "@/tests/helpers/lazy-tournament-texts";
import { matchCardActionList, matchCardActionName } from "@/app/(secured)/tournois/[id]/_lib/match-card-actions";
import { registerBlockedNotice } from "@/app/(secured)/tournois/[id]/_lib/register-entry";
import { registrationConfirmText } from "@/app/(secured)/tournois/[id]/_lib/registration-confirm";
import type { ScoreFormBlocker } from "@/app/(secured)/tournois/[id]/_lib/score-form";
import { EntrantProvider } from "@/app/(secured)/tournois/[id]/_lib/entrant-link";
import { MatchFormatProvider } from "@/app/(secured)/tournois/[id]/_lib/match-format-context";
import { AdvanceTournamentDialog } from "@/app/(secured)/tournois/[id]/_components/AdvanceTournamentDialog";
import { AdminScoreDialog } from "@/app/(secured)/tournois/[id]/_components/AdminScoreDialog";
import { DeleteTournamentDialog } from "@/app/(secured)/tournois/[id]/_components/DeleteTournamentDialog";
import { EndurancePenaltyDialog } from "@/app/(secured)/tournois/[id]/_components/EndurancePenaltyDialog";
import { EntrantContactsPanel } from "@/app/(secured)/tournois/[id]/_components/EntrantContactsPanel";
import { GhostRegistrationDialog } from "@/app/(secured)/tournois/[id]/_components/GhostRegistrationDialog";
import { IssueReportDialog } from "@/app/(secured)/tournois/[id]/_components/IssueReportDialog";
import { StaffMessageDialog } from "@/app/(secured)/tournois/[id]/_components/StaffMessageDialog";
import { MatchLiveDialog } from "@/app/(secured)/tournois/[id]/_components/MatchLiveDialog";
import { MapResultList } from "@/app/(secured)/tournois/[id]/_components/MapResultList";
import { MatchPlanningPanel } from "@/app/(secured)/tournois/[id]/_components/MatchPlanningPanel";
import { MatchReplayDialog } from "@/app/(secured)/tournois/[id]/_components/MatchReplayDialog";
import { MatchRow } from "@/app/(secured)/tournois/[id]/_components/MatchRow";
import { MatchScheduleDialog } from "@/app/(secured)/tournois/[id]/_components/MatchScheduleDialog";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { PlayerScoreDialog } from "@/app/(secured)/tournois/[id]/_components/PlayerScoreDialog";
import { RegistrationsPanel } from "@/app/(secured)/tournois/[id]/_components/RegistrationsPanel";
import { RemoveEntrantDialog } from "@/app/(secured)/tournois/[id]/_components/RemoveEntrantDialog";
import { RollbackRoundDialog } from "@/app/(secured)/tournois/[id]/_components/RollbackRoundDialog";
import { TournamentHeader } from "@/app/(secured)/tournois/[id]/_components/TournamentHeader";
import { AppLocaleProvider } from "@/components/i18n/locale-context";
import { TournamentActionsTextProvider } from "@/components/i18n/tournament-actions-text";
import { TournamentPageTextProvider } from "@/components/i18n/tournament-page-text";
import { TournamentsTextProvider } from "@/components/i18n/tournaments-text";
import { ToastProvider } from "@/components/ui/toast";
import { messagesFor } from "@/lib/server/i18n-messages";
import { buildEntrantLogoMap } from "@/lib/shared/entrant-logos";
import { CONCURRENT_UPDATE_RETRY, CONCURRENT_UPDATE_RETRY_MESSAGE } from "@/lib/shared/api-error-code";
import { endurancePenaltyMessage } from "@/lib/shared/endurance-penalty";
import { ENTRANT_REMOVAL_BLOCK_MESSAGES } from "@/lib/shared/entrant-removal";
import { batchCounterLabel, guestBatchSuccessMessage } from "@/lib/shared/ghost-registration";
import { LOCALES, SITE_TIME_ZONE } from "@/lib/shared/locales";
import { scoreSubmittedMessage } from "@/lib/shared/match-card-viewer";
import type { MatchFormat, MatchScoreViolation } from "@/lib/shared/match-format";
import { LAUNCH_ERROR_MESSAGES, launchErrorMessage } from "@/lib/shared/match-launch";
import { mapListViolationMessage, type MapListViolation } from "@/lib/shared/match-maps";
import {
  REFEREE_SCHEDULING_ERRORS,
  enablePlanningConsequence,
  playerScoreClosedNotice,
  refereeSchedulingErrorMessage,
  refereeSchedulingToggleLabel,
  refereeSchedulingToggledMessage,
  toPlanCountLabel,
} from "@/lib/shared/match-planning";
import { MATCH_ENTRY_MONTHS, matchEntryMonths } from "@/lib/shared/match-start-entry";
import { formatMessage } from "@/lib/shared/message-format";
import { PARTICIPANT_WORDING } from "@/lib/shared/participants";
import { pendingReportNotice, playerScoreButtonLabel, type PlayerReportView } from "@/lib/shared/player-score-report";
import { SEEDING_SOURCE_LABELS } from "@/lib/shared/seeding";
import { registrationStreamNotice } from "@/lib/shared/stream-notice";
import { tournamentActionsMessages, tournamentActionsText, tournamentErrorsText } from "@/lib/shared/tournament-actions-text";
import { advanceSuccessMessage } from "@/lib/shared/tournament-launch";
import { PHASE_ERROR_MESSAGES } from "@/lib/shared/tournament-phases";
import { tournamentPageMessages } from "@/lib/shared/tournament-page-text";
import { rollbackStageLabel, rollbackStageLabelWithArticle } from "@/lib/shared/tournament-rollback";
import { tournamentsClientMessages } from "@/lib/shared/tournaments-text";
import { bracketMatch } from "../helpers/bracket-match";
import { tournamentCard } from "../helpers/tournament-card";
import { tournamentDetail } from "../helpers/tournament-detail";

const EN = messagesFor("en");
const EN_ERRORS = tournamentErrorsText("en", EN.tournamentErrors);
const EN_ACTIONS = tournamentActionsText("en", EN.tournamentActions);
const noop = () => undefined;

const globalWithDocument = globalThis as { document?: unknown; window?: unknown; fetch?: unknown };
const saved = { document: globalWithDocument.document, window: globalWithDocument.window, fetch: globalWithDocument.fetch };
beforeAll(() => {
  globalWithDocument.document = { body: {}, referrer: "" };
  globalWithDocument.window = { location: { origin: "http://localhost", pathname: "/en/tournois/1" }, history: { length: 1 } };
  // Les fenêtres qui lisent une liste au montage (équipes fantômes) ne partent pas sur le réseau.
  globalWithDocument.fetch = () => new Promise(() => undefined);
  jest.useFakeTimers({ now: new Date("2026-05-05T10:00:00.000Z") });
});
afterAll(() => {
  globalWithDocument.document = saved.document;
  globalWithDocument.window = saved.window;
  globalWithDocument.fetch = saved.fetch;
  jest.useRealTimers();
});

/** Rendu dans une langue, fournisseurs de la fiche compris (anglais : ceux de `/en`). */
function render(locale: "fr" | "en", ui: ReactElement, participantType: "TEAM" | "SOLO" = "TEAM"): string {
  effects.armed = true;
  return renderWith(locale, ui, participantType);
}

/** Rendu sans effet joué : composants de la page (liens, minuteries), et non fenêtres. */
function renderPage(locale: "fr" | "en", ui: ReactElement): string {
  effects.armed = false;
  return renderWith(locale, ui, "TEAM");
}

function renderWith(locale: "fr" | "en", ui: ReactElement, participantType: "TEAM" | "SOLO"): string {
  const tree = (
    <ToastProvider>
      <EntrantProvider participantType={participantType} soloUserIds={{}} logos={buildEntrantLogoMap([])}>
        {ui}
      </EntrantProvider>
    </ToastProvider>
  );
  if (locale === "fr") return renderToStaticMarkup(tree);
  return renderToStaticMarkup(
    <AppLocaleProvider locale="en">
      <TournamentsTextProvider locale="en" messages={tournamentsClientMessages(EN)}>
        <TournamentPageTextProvider locale="en" messages={tournamentPageMessages(EN)}>
          <TournamentActionsTextProvider locale="en" messages={tournamentActionsMessages(EN)}>
            {tree}
          </TournamentActionsTextProvider>
        </TournamentPageTextProvider>
      </TournamentsTextProvider>
    </AppLocaleProvider>,
  );
}

/** Texte lisible et attributs lus (noms accessibles, infobulles, champs). */
function readable(html: string): string {
  const attributes = [...html.matchAll(/(?:aria-label|title|placeholder|alt|data-label)="([^"]*)"/g)].map((m) => m[1]);
  return `${html.replace(/<[^>]+>/g, " ")} ${attributes.join(" ")}`;
}

// Mots qui trahiraient du français sous `/en` (les noms des fixtures n'en portent pas).
const FRENCH =
  /\b(Annuler|Enregistrer|Fermer|Supprimer|Retirer|Inscrire|Inscription|Abandonner|Forfait|Pénalité|Manche|manche|Valider|Signaler|Envoyer|Planifier|Diffusion|Rediff|Lancer|Équipe|équipe|Joueur|joueur|engagés?|arbitre|Chargement|Réessayer|Aucun|Aucune|tournoi|Tournoi|contre|Mauvaise|Jour|Mois|Heure)\b/;
const ACCENTED = /[À-ÿ]/;

function expectNoFrench(html: string): void {
  const text = readable(html);
  expect(text).not.toMatch(FRENCH);
  expect(text).not.toMatch(ACCENTED);
  expect(html).not.toContain('lang="fr"');
}

/** Toutes les commandes de lancement offertes (`launchStripControls`). */
const LAUNCH_ALL = { showOpen: true, showContacts: true, showClaim: true, showRelease: true, showPlan: true, showForce: true, showHost: true, showHostSwap: true, showReferee: true };

const BO3: MatchFormat = { type: "BO", value: 3 };
const FT3: MatchFormat = { type: "FT", value: 3 };

// ─── Table des refus ─────────────────────────────────────────────────────────

describe("table des refus (error-map)", () => {
  it("le français est celui d'avant le lot, code par code", () => {
    expect(ERROR_MESSAGES).toEqual(referenceErrors.errors);
    expect(Object.keys(ERROR_MESSAGES)).toHaveLength(referenceErrors.count);
    // Parti avec la saisie du score à la main (`MAP_SCORES.md`) : `MAP_LIST_EMPTY` le remplace.
    expect(ERROR_MESSAGES).not.toHaveProperty("MISSING_SCORES_OR_FORFEIT");
    expect(UNKNOWN_ERROR_MESSAGE).toBe(referenceErrors.unknown);
  });

  it("les phrases venues des modules partagés y sont recopiées à l'identique", () => {
    const shared: Record<string, string> = {
      ...PHASE_ERROR_MESSAGES,
      ...ENTRANT_REMOVAL_BLOCK_MESSAGES,
      [CONCURRENT_UPDATE_RETRY]: CONCURRENT_UPDATE_RETRY_MESSAGE,
      POINTS_NOT_POSITIVE: endurancePenaltyMessage("POINTS_NOT_POSITIVE"),
      POINTS_TOO_HIGH: endurancePenaltyMessage("POINTS_TOO_HIGH"),
      REASON_REQUIRED: endurancePenaltyMessage("REASON_REQUIRED"),
      REASON_TOO_LONG: endurancePenaltyMessage("REASON_TOO_LONG"),
    };
    for (const [code, message] of Object.entries(shared)) expect(`${code}: ${ERROR_MESSAGES[code]}`).toBe(`${code}: ${message}`);
    // Le lancement : toutes ses phrases, sauf celle que la fiche formule à sa manière.
    for (const [code, message] of Object.entries(LAUNCH_ERROR_MESSAGES)) {
      if (code !== "MATCH_ALREADY_COMPLETED") expect(`${code}: ${ERROR_MESSAGES[code]}`).toBe(`${code}: ${message}`);
    }
  });

  it("chaque code a son anglais, distinct du français", () => {
    const en: Record<string, string> = EN.tournamentErrors.codes;
    for (const code of Object.keys(ERROR_MESSAGES)) {
      expect(en[code]).toBeTruthy();
      expect(`${code}: ${en[code]}`).not.toBe(`${code}: ${ERROR_MESSAGES[code]}`);
      expect(`${code}: ${en[code]}`).not.toMatch(ACCENTED);
    }
  });

  it("mapError_liveDialogRefusals_translatedFrAndEnNotGeneric (EF-29)", () => {
    expect(mapError("MATCH_NOT_CASTABLE")).toBe("Ce match ne peut plus être diffusé.");
    expect(mapError("MATCH_NOT_CASTABLE", EN_ERRORS)).toBe("This match can no longer be broadcast.");
    expect(mapError("INVALID_ORGANISATION_LINK")).toBe("Le choix « lien de l'organisation » est invalide.");
    expect(mapError("INVALID_ORGANISATION_LINK", EN_ERRORS)).toBe("The “organisation's link” choice is invalid.");
  });

  it("anglais : code connu, code inconnu, phrase déjà rédigée", () => {
    expect(mapError("TOURNAMENT_FULL", EN_ERRORS)).toBe("This tournament is full.");
    expect(mapError("SOMETHING_NEW", EN_ERRORS)).toBe(EN.tournamentErrors.unknown);
    expect(mapError("constructor", EN_ERRORS)).toBe("constructor");
    expect(mapError("Failed to fetch", EN_ERRORS)).toBe("Failed to fetch");
    expect(mapError("TOURNAMENT_FULL")).toBe("Ce tournoi est complet.");
  });

  it("refus d'un engagé et d'un lot : nom en tête, tout-ou-rien dans les deux langues", () => {
    expect(mapEntrantError("ALREADY_REGISTERED", "Alpha")).toBe("Alpha — Inscription déjà enregistrée pour ce tournoi.");
    expect(mapEntrantError("ALREADY_REGISTERED", "Alpha", EN_ERRORS)).toBe("Alpha — Already registered for this tournament.");
    expect(mapBatchError("TOURNAMENT_FULL", null, 3)).toBe("Ce tournoi est complet. Rien n'a été enregistré.");
    expect(mapBatchError("TOURNAMENT_FULL", null, 3, EN_ERRORS)).toBe("This tournament is full. Nothing was saved.");
    expect(mapBatchError("TOURNAMENT_FULL", "Al {name}", 1, EN_ERRORS)).toBe("Al {name} — This tournament is full.");
  });

  it("refus du lancement : la table, sauf MATCH_ALREADY_COMPLETED, et un repli", () => {
    for (const code of [...Object.keys(LAUNCH_ERROR_MESSAGES), "NOPE", null]) {
      expect(launchErrorText(FR_ACTIONS_TEXT, FR_ERRORS_TEXT, code)).toBe(launchErrorMessage(code));
    }
    expect(launchErrorText(EN_ACTIONS, EN_ERRORS, "NOT_CASTER")).toBe("Casting a match requires the caster role.");
    expect(launchErrorText(EN_ACTIONS, EN_ERRORS, "MATCH_ALREADY_COMPLETED")).toBe("This match is over.");
    expect(launchErrorText(EN_ACTIONS, EN_ERRORS, "NOPE")).toBe(EN.tournamentActions.launch.fallback);
  });
});

// ─── Le français égale les modules qu'il remplace ───────────────────────────

describe("français inchangé — les messages égalent les textes d'origine", () => {
  const fr = (source: string, values: Record<string, string | number> = {}) => formatMessage("fr", source, values);

  it("horaire de match : le staff sait qu'un joueur peut avoir coupé les messages privés de ses matchs", () => {
    for (const key of ["notice", "noticePlanning"] as const) {
      expect(frDialogs.schedule[key]).toMatch(/\(notification push, et message privé Discord aux joueurs dont le tag Discord est certifié, sauf s'ils ont coupé ceux de leurs matchs\)/);
      expect(enDialogs.schedule[key]).toMatch(/\(push notification, and Discord direct message to players with a verified Discord tag, unless they turned off those about their matches\)/);
    }
  });

  it("libellés d'engagés, mention de retransmission, source de l'ordre", () => {
    for (const type of ["TEAM", "SOLO"] as const) {
      const wording = PARTICIPANT_WORDING[type];
      expect(frActions.wording[type]).toEqual({
        registerCta: wording.registerCta,
        guestCta: wording.guestCta,
        forfeitSelfConfirm: wording.forfeitSelfConfirm,
      });
      expect(frActions.register.streamNotice[type]).toBe(registrationStreamNotice(type === "SOLO"));
      // FR and EN state the same fate of a past #live post (user decision 2026-10-14).
      expect(enActions.register.streamNotice[type].includes("deleted on request")).toBe(type === "SOLO");
      const ghost = frDialogs.ghost[type];
      expect([ghost.title, ghost.hint, ghost.selectMany, ghost.noneAvailable, ghost.newName]).toEqual([
        wording.guestTitle,
        wording.guestHint,
        wording.guestSelectManyLabel,
        wording.guestNoneAvailable,
        wording.guestNewNameLabel,
      ]);
      for (const count of [1, 3]) expect(fr(ghost.success, { count })).toBe(guestBatchSuccessMessage(count, wording));
    }
    expect(frActions.registrations.seedingSource).toEqual(SEEDING_SOURCE_LABELS);
  });

  it("boutons de la carte et ligne de proposition", () => {
    const views: Array<PlayerReportView | null> = [null, ...(["THEIRS_PENDING", "MINE_PENDING", "CONFLICT", "NONE"] as const).map((phase) => ({ phase, mine: null, theirs: null }) as PlayerReportView)];
    const labels = Object.values(frActions.cardActions.playerScore);
    for (const view of views) for (const canReport of [true, false]) expect(labels).toContain(playerScoreButtonLabel(view, canReport));
    const report = { team1Score: 2, team2Score: 1, maps: [], reportedAt: "2026-05-05T10:00:00.000Z" };
    const pending = bracketMatch({ team1Name: "Alpha", team2Name: null, team2Report: report, status: "READY" });
    expect(fr(frActions.cardActions.reportPending, { score1: 2, score2: 1, reporter: fr(frActions.cardActions.reportSide, { side: 2 }) })).toBe(pendingReportNotice(pending));
    expect(frActions.cardActions.reportConflict).toBe(pendingReportNotice({ ...pending, team1Report: report }));
    const launch: Parameters<typeof matchCardActionList>[0]["launch"] = { ...LAUNCH_ALL, isCaster: false };
    const input: Parameters<typeof matchCardActionList>[0] = { playerScoreLabel: null, launch, inLobby: true, adminScoreLabel: null, showSchedule: true, hasStartAt: true, showCastConfig: true, showLiveConfig: true, liveConfigured: false, showReplay: false, hasReplay: false, canReport: true, showMatchPage: true };
    expect(matchCardActionList(input).map((a) => a.label)).toEqual([
      "Ouvrir le lancement", "Contacts", "Page du match", "Planifier", "Modifier la date", "Forcer le lancement", "Changer l'équipe hôte", "Arbitrage", "Caster ce match", "Configurer ma diffusion", "Retirer le caster", "Diffuser ce match", "Signaler un problème",
    ]);
    expect(matchCardActionName("Planifier", "Alpha vs Bravo")).toBe("Planifier : Alpha vs Bravo");
  });

  it("retour en arrière, avancée anticipée, planification par l'arbitrage", () => {
    for (const plan of [
      { stage: { phaseRank: 0, index: 3 }, roundNumber: 4, playoffRound: false },
      { stage: { phaseRank: 2, index: 1 }, roundNumber: 1001, playoffRound: true },
      { stage: { phaseRank: 1, index: 500 }, roundNumber: 500, playoffRound: false, tiebreakStage: true },
    ]) {
      expect(rollbackStageText(EN_ACTIONS, plan)).not.toContain("500");
      expect(rollbackStageText(FR_ACTIONS_TEXT, plan)).toBe(rollbackStageLabel(plan));
      expect(rollbackStageText(FR_ACTIONS_TEXT, plan, true)).toBe(rollbackStageLabelWithArticle(plan));
    }
    for (const [target, state] of [["RUNNING", "RUNNING"], ["RUNNING", "FINISHED"], ["REGISTRATION", "REGISTRATION"], ["LOCKED", "REGISTRATION"]] as const) {
      for (const count of [0, 1, 4]) expect(advanceSuccessText(FR_ACTIONS_TEXT, target, state, count)).toBe(advanceSuccessMessage(target, state, count));
    }
    for (const code of [...Object.keys(REFEREE_SCHEDULING_ERRORS), "OTHER", null]) {
      expect(refereeSchedulingErrorText(FR_ACTIONS_TEXT, code)).toBe(refereeSchedulingErrorMessage(code));
    }
    for (const count of [1, 3]) {
      expect(fr(frActions.planning.toPlanCount, { count })).toBe(toPlanCountLabel(count));
      expect(fr(frActions.planning.enabledMoved, { count })).toBe(refereeSchedulingToggledMessage(true, count));
      expect(fr(frActions.planning.confirm.consequence, { count })).toBe(enablePlanningConsequence(count));
    }
    expect(frActions.planning.enabled).toBe(refereeSchedulingToggledMessage(true, 0));
    expect(frActions.planning.disabled).toBe(refereeSchedulingToggledMessage(false, 0));
    expect([frActions.planning.enable, frActions.planning.disable]).toEqual([refereeSchedulingToggleLabel(false), refereeSchedulingToggleLabel(true)]);
  });

  it("score : violations de format, refus de maps, blocages, proposition, envoi", () => {
    const violations: MatchScoreViolation[] = ["SCORE_EXCEEDS_MATCH_FORMAT", "SCORE_BELOW_MATCH_FORMAT", "DRAW_NOT_ALLOWED"];
    for (const format of [BO3, FT3, { type: "FT", value: 1 } as MatchFormat, null]) {
      const mapErrors: MapListViolation[] = ["MAP_LIST_EMPTY", "MAP_COUNT_EXCEEDED", "MAP_REPLAY_CODE_REQUIRED", "MAP_REPLAY_CODE_INVALID", "MAP_REPLAY_CODE_DUPLICATE", "MAP_SCORE_INVALID", "MAP_AFTER_DECISION", "MAP_LIST_INCOMPLETE", ...violations];
      for (const error of mapErrors) {
        for (const game of ["OW", "MR", null] as const) expect(mapViolationText(FR_DIALOGS_TEXT, error, format, game)).toBe(mapListViolationMessage(error, format, game));
      }
    }
    // Les copies françaises en dur (`matchScoreViolationMessage`,
    // `scoreBlockerMessage`, `adminProposalNotice`) n'existent plus : les
    // textes traduits sont vérifiés directement.
    expect(scoreViolationText(FR_DIALOGS_TEXT, BO3, "SCORE_EXCEEDS_MATCH_FORMAT")).toBe("Score impossible en BO3 : 3 maps au maximum, et jamais plus de 2 par équipe.");
    expect(scoreViolationText(FR_DIALOGS_TEXT, BO3, "SCORE_BELOW_MATCH_FORMAT")).toBe("Score incomplet en BO3 : le vainqueur doit atteindre 2 maps.");
    expect(scoreViolationText(FR_DIALOGS_TEXT, { type: "FT", value: 1 } as MatchFormat, "SCORE_BELOW_MATCH_FORMAT")).toBe("Score incomplet en FT1 : le vainqueur doit atteindre 1 map.");
    expect(scoreViolationText(FR_DIALOGS_TEXT, null, "SCORE_EXCEEDS_MATCH_FORMAT")).toBe("Score invalide.");
    expect(scoreViolationText(FR_DIALOGS_TEXT, BO3, "DRAW_NOT_ALLOWED")).toBe("Match nul impossible : ce tournoi exige un vainqueur.");
    const blockers: ScoreFormBlocker[] = ["INCOMPLETE", "EXCEEDS_FORMAT", "BELOW_FORMAT", "DRAW", "ALREADY_DECIDED", "DOUBLE_FORFEIT", "NOT_IN_LAUNCH"];
    for (const blocker of blockers) expect(scoreBlockerText(FR_DIALOGS_TEXT, blocker, BO3).length).toBeGreaterThan(0);
    const proposal = { team1Score: 2, team2Score: 0, proposedBy: "team2" as const };
    expect(adminProposalText(FR_DIALOGS_TEXT, proposal, "Alpha", "Bravo", false)).toBe("Score proposé par Bravo (2 – 0), en attente de confirmation de Alpha. Vérifie-le puis valide le résultat pour le confirmer.");
    expect(fr(frDialogs.score.player.submitted, { team1: "A", team2: "B", score1: 2, score2: 1 })).toBe(scoreSubmittedMessage(true, 2, 1, "A", "B"));
    expect(frDialogs.score.player.closed.toPlan).toBe(playerScoreClosedNotice("TO_PLAN", null));
    expect(fr(frDialogs.score.player.closed.scheduledAt, { date: "mardi 12 mai" })).toBe(playerScoreClosedNotice("SCHEDULED", "mardi 12 mai"));
    expect(frDialogs.score.player.closed.scheduled).toBe(playerScoreClosedNotice("SCHEDULED", null));
    expect(frDialogs.score.player.closed.lobby).toBe(playerScoreClosedNotice("LOBBY", null));
  });

  it("diffusion, mois de la programmation, compteur des équipes fantômes", () => {
    expect(matchEntryMonths("fr")).toBe(MATCH_ENTRY_MONTHS);
    expect(matchEntryMonths("en")[0]).toBe("January");
    for (const [selected, remaining] of [[0, 1], [2, 5], [3, 40]] as const) {
      const key = remaining <= 32 ? frDialogs.ghost.counterSlots : frDialogs.ghost.counterBatch;
      const capacity = Math.min(remaining, 32);
      expect(fr(key, { selected, capacity })).toBe(batchCounterLabel(selected, remaining));
    }
  });

  it("confirmation d'inscription : rendu d'avant le lot", () => {
    const card = tournamentCard({ name: "Cup" });
    expect(registrationConfirmText(card, "12/05/2026 20:00")).toEqual({
      title: "Inscrire ton équipe à « Cup » ?",
      body: [
        "Coup d'envoi : 12/05/2026 20:00.",
        "Toute l'équipe sera engagée. Son propriétaire ou un manager pourra la désinscrire jusqu'au coup d'envoi.",
        registrationStreamNotice(false),
      ],
      confirmLabel: "Inscrire mon équipe",
      pendingLabel: "Inscription…",
    });
  });
});

// ─── Rendu anglais ───────────────────────────────────────────────────────────

const OPEN = { registrationOpenAt: "2026-05-02T10:00:00.000Z", registrationCloseAt: "2026-05-10T10:00:00.000Z", startAt: "2026-05-12T10:00:00.000Z" };
const versus = bracketMatch({ id: 7, roundNumber: 2, team1Id: 10, team1Name: "Alpha", team2Id: 11, team2Name: "Bravo", status: "READY" });

describe("rendu anglais — aucun français dans les gestes", () => {
  it("en-tête : inscription, mention de retransmission, outils du staff", () => {
    const detail = tournamentDetail({
      card: tournamentCard({ ...OPEN, name: "Spring Cup", state: "REGISTRATION", startVisibilityAt: "2026-05-01T10:00:00.000Z" }),
      canRegister: true,
      isAdmin: true,
      myTeamId: 10,
      registrations: [{ teamId: 10, teamName: "Alpha", registeredAt: "2026-05-03T18:30:00.000Z", finalRank: null, seed: 1, logoUrl: null }],
    });
    const html = renderPage(
      "en",
      <TournamentHeader detail={detail} isLive tier="PRIORITY" fatal={null} frozen={false} onRegister={noop} onWithdraw={noop} onReportIssue={noop} onGuestRegister={noop} onAdvance={noop} onStaffMessage={noop} onLiveSaved={noop} onEditImage={noop} />,
    );
    // L'édition reste française (lot 8b-2) : son lien l'annonce.
    expectNoFrench(html.replace(/<a[^>]*hrefLang="fr"[^>]*>[^<]*<\/a>/, ""));
    expect(html).toContain("Register my team");
    expect(html).toContain("Learn more");
    expect(html).toContain("+ Ghost team");
    expect(html).toContain("Advance the tournament");
    expect(html).toContain("Message participants");
    expect(html).toContain("Report a problem");
  });

  it("TournamentHeader_registeredManagerBeforeKickoff_showsUnregisterButton", () => {
    const detail = tournamentDetail({
      card: tournamentCard({
        name: "Autumn Cup",
        state: "REGISTRATION",
        registrationOpenAt: "2026-01-01T10:00:00.000Z",
        registrationCloseAt: "2099-05-10T10:00:00.000Z",
        startAt: "2099-05-12T10:00:00.000Z",
      }),
      canRegisterEntrant: true,
      myTeamId: 10,
      registrations: [{ teamId: 10, teamName: "Alpha", registeredAt: "2026-05-03T18:30:00.000Z", finalRank: null, seed: 1, logoUrl: null }],
    });

    const html = renderPage(
      "en",
      <TournamentHeader detail={detail} isLive tier="PRIORITY" fatal={null} frozen={false} onRegister={noop} onWithdraw={noop} onReportIssue={noop} onGuestRegister={noop} onAdvance={noop} onStaffMessage={noop} onLiveSaved={noop} onEditImage={noop} />,
    );

    expect(html).toMatch(/<button[^>]*class="[^"]*danger[^"]*"[^>]*aria-haspopup="dialog"[^>]*>Unregister my team<\/button>/);
  });

  it("TournamentHeader_frozen_hidesUnregisterButton", () => {
    const detail = tournamentDetail({
      card: tournamentCard({
        state: "REGISTRATION",
        registrationOpenAt: "2026-01-01T10:00:00.000Z",
        registrationCloseAt: "2099-05-10T10:00:00.000Z",
        startAt: "2099-05-12T10:00:00.000Z",
      }),
      canRegisterEntrant: true,
      myTeamId: 10,
      registrations: [{ teamId: 10, teamName: "Alpha", registeredAt: "2026-05-03T18:30:00.000Z", finalRank: null, seed: 1, logoUrl: null }],
    });

    const html = renderPage(
      "en",
      <TournamentHeader detail={detail} isLive tier="PRIORITY" fatal={null} frozen onRegister={noop} onWithdraw={noop} onReportIssue={noop} onGuestRegister={noop} onAdvance={noop} onStaffMessage={noop} onLiveSaved={noop} onEditImage={noop} />,
    );

    expect(html).not.toContain("Unregister");
  });

  it("refus d'inscription expliqué dans la langue de la page", () => {
    const detail = tournamentDetail({ card: tournamentCard({ ...OPEN, state: "REGISTRATION" }), canRegister: false, canRegisterEntrant: false, myTeamId: 10, registrations: [] });
    expect(registerBlockedNotice(detail, EN_ERRORS, EN_ACTIONS)).toBe(
      "Only your team's owner and managers can register it for a tournament.",
    );
    expect(registerBlockedNotice({ ...detail, registrationBlock: "TEAM_TOO_FEW_PLAYERS" }, EN_ERRORS)).toBe(EN.tournamentErrors.codes.TEAM_TOO_FEW_PLAYERS);
  });

  it("inscrites (staff) et planification : ordre, retraits, décompte", () => {
    const detail = tournamentDetail({
      card: tournamentCard({ ...OPEN, state: "RUNNING", refereeScheduling: true }),
      registrations: [
        { teamId: 10, teamName: "Alpha", registeredAt: "2026-05-03T18:30:00.000Z", finalRank: null, seed: 1, logoUrl: null },
        { teamId: 11, teamName: "Bravo", registeredAt: "2026-05-03T19:30:00.000Z", finalRank: null, seed: 2, logoUrl: null },
      ],
      matches: [versus],
      isAdmin: true,
    });
    const registrations = renderPage("en", <RegistrationsPanel detail={detail} canAct onChanged={noop} />);
    expectNoFrench(registrations);
    expect(renderPage("fr", <RegistrationsPanel detail={detail} canAct onChanged={noop} />)).toContain("Le tournoi a commencé");
    const planning = renderPage("en", <MatchPlanningPanel detail={detail} onPlan={noop} frozen={false} />);
    expectNoFrench(planning);
    expect(planning).toContain("1 match to schedule");
  });

  it("carte de match : actions de l'arbitrage, proposition, verrou", () => {
    const proposed = { ...versus, team1Report: { team1Score: 2, team2Score: 1, maps: [], reportedAt: "2026-05-05T09:00:00.000Z" } };
    const html = renderPage("en", <MatchRow match={proposed} adminResolvable onOpenAdminModal={noop} scoreLocked={false} roundNumber={2} />);
    expectNoFrench(html);
    expect(html).toContain("2 – 1 proposed by Alpha · awaiting confirmation");
    const locked = renderPage("en", <MatchRow match={versus} adminResolvable onOpenAdminModal={noop} scoreLocked roundNumber={2} />);
    expectNoFrench(locked);
    expect(locked).toContain("Score locked");
  });

  it("détail des maps : une map posée sans code dit « Pas de code de replay », sans bouton de copie", () => {
    const maps = [
      { mapNumber: 1, team1Score: 2, team2Score: 1, replayCode: "ABC123" },
      { mapNumber: 2, team1Score: 0, team2Score: 2, replayCode: "" },
    ];
    const ui = <MapResultList maps={maps} team1Name="Alpha" team2Name="Bravo" label="Maps" />;
    const fr = renderPage("fr", ui);
    expect(fr).toContain("Pas de code de replay");
    expect(fr).toContain("ABC123");
    // Un seul bouton de copie : celui de la map qui a un code.
    expect(fr.match(/<button\b/g)).toHaveLength(1);
    expect(fr).toContain('aria-label="Copier le code de replay de la map 1"');
    expect(fr).not.toContain("Copier le code de replay de la map 2");
    expect(fr).not.toMatch(/<code[^>]*><\/code>/);
    const en = renderPage("en", ui);
    expectNoFrench(en);
    expect(en).toContain("No replay code");
    expect(en.match(/<button\b/g)).toHaveLength(1);
    expect(en).not.toContain("Copy the replay code of map 2");
  });

  it("détail des maps : toutes les maps ont leur code, aucune mention d'absence", () => {
    const maps = [{ mapNumber: 1, team1Score: 2, team2Score: 0, replayCode: "ABC123" }];
    const fr = renderPage("fr", <MapResultList maps={maps} team1Name="Alpha" team2Name="Bravo" label="Maps" />);
    expect(fr).not.toContain("Pas de code de replay");
    expect(fr.match(/<button\b/g)).toHaveLength(1);
  });

  it("score (arbitrage) : une ligne de map d'emblée, au code facultatif, sans steppers", () => {
    const ui = () => <AdminScoreDialog match={versus} onClose={noop} onSubmitted={noop} />;
    const fr = render("fr", ui());
    expect(fr).toContain("Code de replay (facultatif)");
    expect(fr).toContain("Arbitrage : le code de replay est facultatif");
    expect(fr).not.toContain("Ajouter une map");
    expect(fr).not.toContain("admin-score-team1");
    const en = render("en", ui());
    expect(en).toContain("Replay code (optional)");
    expect(en).toContain("Referees: the replay code is optional");
    expectNoFrench(en);
  });

  it("score (arbitrage) d'un double forfait : points perdus en poule, barrage nommé, tableau inchangé", () => {
    const out = { ...versus, phaseId: 9, status: "COMPLETED" as const, team1Score: null, team2Score: null, winnerTeamId: null, doubleForfeit: true };
    const phase = { id: 9, matchFormat: { type: "FT" as const, value: 3, maxMaps: 4, drawsAllowed: true }, finalFormat: null, entrants: 8 };
    const ui = (locale: "fr" | "en", bracket: "UPPER" | "GROUP_TIEBREAK", format: "GROUPS" | "SINGLE") =>
      render(
        locale,
        <MatchFormatProvider
          source={{ format: "MULTI", matchFormat: null, endurancePlayoffFormat: null, phases: [{ ...phase, format }] }}
        >
          <AdminScoreDialog match={{ ...out, bracket }} onClose={noop} onSubmitted={noop} />
        </MatchFormatProvider>,
      );
    expect(ui("fr", "UPPER", "GROUPS")).toContain("le match est perdu 3-0 pour chacune, et chacune perd autant de points");
    expect(ui("fr", "UPPER", "GROUPS")).not.toContain("personne ne se qualifie");
    expect(ui("fr", "UPPER", "SINGLE")).toContain("personne ne se qualifie");
    expect(ui("fr", "GROUP_TIEBREAK", "GROUPS")).toContain("Barrage de poule · Manche");
    expect(ui("fr", "GROUP_TIEBREAK", "GROUPS")).toContain("sans changer leurs points de poule");
    expect(ui("en", "UPPER", "GROUPS")).toContain("each loses the match 3-0");
    const tiebreak = ui("en", "GROUP_TIEBREAK", "GROUPS");
    expect(tiebreak).toContain("Group tiebreaker · Round");
    expect(tiebreak).toContain("without changing their group points");
    expectNoFrench(tiebreak);
  });

  it("score (engagé) : le code de replay reste exigé", () => {
    const fr = render(
      "fr",
      <PlayerScoreDialog tournamentId={1} match={versus} myTeamId={10} canReportScore canForfeit proposals={[]} onClose={noop} onSubmitted={noop} onRefresh={noop} />,
    );
    expect(fr).toContain("Code de replay");
    expect(fr).not.toContain("(facultatif)");
    expect(fr).not.toContain("le code de replay est facultatif");
  });

  // Litige et validation d'office (`SCORE_DISPUTE_LOCK.md`), dans les deux langues.
  const disputeReport = (team1Score: number, team2Score: number, reportedAt: string) => ({ team1Score, team2Score, maps: [], reportedAt });
  const disputed = {
    ...versus,
    status: "AWAITING_CONFIRMATION" as const,
    team1Report: disputeReport(2, 1, "2026-05-05T09:00:00.000Z"),
    team2Report: disputeReport(1, 2, "2026-05-05T09:05:00.000Z"),
  };

  it("score (engagé) en litige : saisie, envoi et forfait retirés, arbitrage nommé", () => {
    const ui = () => <PlayerScoreDialog tournamentId={1} match={disputed} myTeamId={10} canReportScore canForfeit proposals={[]} onClose={noop} onSubmitted={noop} onRefresh={noop} />;
    const fr = render("fr", ui());
    expect(fr).toContain("la saisie est verrouillée pour les deux adversaires, forfait compris");
    // Région d'état remplie, pas de description de modale en plus : le verrou ne s'annonce qu'une fois.
    // Désaccord et verrou dans une seule région d'état : annoncés une fois.
    expect(fr.match(/<output[^>]*>[^<]*Score en litige/g)).toHaveLength(1);
    expect(fr).toMatch(/<output[^>]*>Les scores se contredisent[^<]*arbitrage est alerté\. Score en litige/);
    expect(fr).not.toContain('type="submit"');
    expect(fr).not.toContain("player-score-forfeit");
    expect(fr).not.toContain("player-score-map-");
    const en = render("en", ui());
    expect(en).toContain("score entry is locked for both opponents, forfeits included");
    expect(en).not.toContain('type="submit"');
    expect(en).not.toContain("player-score-forfeit");
    expectNoFrench(en);
  });

  it("modale du joueur tranchée sous ses yeux : refermée avec un avis, dans les deux langues", () => {
    const source = readFileSync(join(process.cwd(), "app/(secured)/tournois/[id]/_components/TournamentSheet.tsx"), "utf8");
    expect(source).toContain("const settled = open !== null && isMatchPlayed(open);");
    expect(source).toContain('showSuccess(a("cardActions.playerScoreSettled"))');
    // Appelé avant les retours anticipés (règle des hooks).
    expect(source.indexOf("useCloseSettledPlayerScore(detail?.matches")).toBeLessThan(source.indexOf("return <TournamentFatal"));
    // Pas d'avis pour une modale déjà disparue, ni par-dessus le toast du geste du lecteur.
    expect(source).toContain("if (wasShown.current && !ownSettle.current) notify();");
    expect(source).toContain("onOwnSettle={markOwnSettle}");
    const dialogSource = readFileSync(join(process.cwd(), "app/(secured)/tournois/[id]/_components/PlayerScoreDialog.tsx"), "utf8");
    expect(dialogSource.match(/onOwnSettle\?\.\(true\);/g)).toHaveLength(2);
    expect(dialogSource.match(/onOwnSettle\?\.\(ownSettleAfterFailure\(refusedCode\)\);/g)).toHaveLength(2);
    // Sans code rendu (réseau coupé, 502), l'issue est inconnue : pas d'avis « tranché par un autre ».
    expect(dialogSource).toContain('return refusedCode === null || refusedCode === "MATCH_ALREADY_COMPLETED";');
    expect(dialogSource.match(/refusedCode = payload\.error \?\? null;/g)).toHaveLength(2);
    const frA = JSON.parse(readFileSync(join(process.cwd(), "messages/fr/tournamentActions.json"), "utf8"));
    const enA = JSON.parse(readFileSync(join(process.cwd(), "messages/en/tournamentActions.json"), "utf8"));
    expect(frA.cardActions.playerScoreSettled).toBe("Ce match vient d'être tranché : la fenêtre de score s'est refermée.");
    expect(enA.cardActions.playerScoreSettled).toBe("This match has just been settled: the score window has closed.");
    // Région d'état montée même sans phrase (lecteur qui ne peut pas reporter) : un litige d'un bloc s'y annonce.
    const readOnly = <PlayerScoreDialog tournamentId={1} match={versus} myTeamId={10} canReportScore={false} canForfeit proposals={[]} onClose={noop} onSubmitted={noop} onRefresh={noop} />;
    expect(render("fr", readOnly)).toContain("<output></output>");
  });

  it("score (arbitrage) en litige : seule la validation lève le verrou, dans les deux langues", () => {
    const ui = () => <AdminScoreDialog match={disputed} onClose={noop} onSubmitted={noop} />;
    expect(render("fr", ui())).toContain("reste verrouillée jusqu&#x27;à « Valider le résultat » (score ou forfait)");
    const en = render("en", ui());
    expect(en).toContain("stays locked for both opponents until you use “Confirm the result”");
    expectNoFrench(en);
  });

  it("score (engagé) en litige : sa propre proposition reste lisible, codes compris", () => {
    // À score égal, ce sont les codes qui diffèrent : sans les siens, rien à comparer ni à citer à l'arbitre.
    const withMaps = {
      ...disputed,
      team1Report: { ...disputed.team1Report, team1Score: 1, team2Score: 0, maps: [{ mapNumber: 1, team1Score: 2, team2Score: 0, replayCode: "MINE11" }] },
      team2Report: { ...disputed.team2Report, team1Score: 1, team2Score: 0, maps: [{ mapNumber: 1, team1Score: 2, team2Score: 0, replayCode: "THEIR2" }] },
    };
    const ui = () => <PlayerScoreDialog tournamentId={1} match={withMaps} myTeamId={10} canReportScore canForfeit proposals={[]} onClose={noop} onSubmitted={noop} onRefresh={noop} />;
    for (const locale of ["fr", "en"] as const) {
      const html = render(locale, ui());
      expect(html).toContain("MINE11");
      expect(html).toContain("THEIR2");
    }
    expectNoFrench(render("en", ui()));
  });

  it("validation d'office : l'heure de Paris, mentionnée, sur la carte et dans la fenêtre", () => {
    // 12:30 UTC = 14:30 à Paris (heure d'été), quel que soit le fuseau de la machine.
    const pending = { ...versus, status: "AWAITING_CONFIRMATION" as const, team1Report: disputeReport(2, 1, "2026-05-05T10:00:00.000Z"), scoreDeadlineAt: "2026-05-05T12:30:00.000Z" };
    const card = (locale: "fr" | "en") => renderPage(locale, <MatchRow match={pending} adminResolvable={false} onOpenAdminModal={noop} scoreLocked={false} roundNumber={2} />);
    expect(card("fr")).toContain("2 – 1 proposé par Alpha · validation automatique à 14:30 (heure de Paris) sans réponse");
    expect(card("en")).toContain("2 – 1 proposed by Alpha · automatic confirmation at 14:30 (Paris time) without an answer");
    const dialog = (myTeamId: number) => <PlayerScoreDialog tournamentId={1} match={pending} myTeamId={myTeamId} canReportScore canForfeit proposals={[]} onClose={noop} onSubmitted={noop} onRefresh={noop} />;
    expect(render("fr", dialog(11))).toContain("Sans réponse, ce score sera validé automatiquement à 14:30 (heure de Paris).");
    expect(render("en", dialog(11))).toContain("With no answer, this score will be confirmed automatically at 14:30 (Paris time).");
    expect(render("fr", dialog(10))).toContain("ce score sera validé automatiquement à 14:30 (heure de Paris).");
    expect(render("en", dialog(10))).toContain("this score will be confirmed automatically at 14:30 (Paris time).");
  });

  it("validation d'office suspendue par l'arbitrage : dite à la place de l'heure, partout (FR + EN)", () => {
    const paused = {
      ...versus,
      status: "AWAITING_CONFIRMATION" as const,
      team1Report: disputeReport(2, 1, "2026-05-05T10:00:00.000Z"),
      scoreDeadlineAt: "2026-05-05T12:30:00.000Z",
      scoreAutoValidationPaused: true,
    };
    const card = (locale: "fr" | "en") => renderPage(locale, <MatchRow match={paused} adminResolvable={false} onOpenAdminModal={noop} scoreLocked={false} roundNumber={2} />);
    expect(card("fr")).toContain("2 – 1 proposé par Alpha · validation automatique suspendue par l&#x27;arbitrage");
    expect(card("en")).toContain("2 – 1 proposed by Alpha · automatic confirmation paused by a referee");
    for (const locale of ["fr", "en"] as const) expect(card(locale)).not.toContain("14:30");

    const dialog = (myTeamId: number) => <PlayerScoreDialog tournamentId={1} match={paused} myTeamId={myTeamId} canReportScore canForfeit proposals={[]} onClose={noop} onSubmitted={noop} onRefresh={noop} />;
    // Les deux camps : l'adversaire qui doit répondre (11) et le déclarant (10).
    for (const myTeamId of [10, 11]) {
      expect(render("fr", dialog(myTeamId))).toContain("Validation automatique suspendue par l&#x27;arbitrage : sans réponse, un arbitre validera le résultat.");
      expect(render("en", dialog(myTeamId))).toContain("Automatic confirmation paused by a referee: with no answer, a referee will confirm the result.");
      expect(render("fr", dialog(myTeamId))).not.toContain("14:30");
      expectNoFrench(render("en", dialog(myTeamId)));
    }

    // L'arbitrage le lit aussi, sous l'avis de proposition.
    const admin = (locale: "fr" | "en") => render(locale, <AdminScoreDialog match={paused} onClose={noop} onSubmitted={noop} />);
    expect(admin("fr")).toContain("Validation automatique suspendue par l&#x27;arbitrage : sans réponse de l&#x27;adversaire, seul « Valider le résultat » tranche.");
    expect(admin("en")).toContain("Automatic confirmation paused by a referee: without an answer from the opponent, only “Confirm the result” settles the match.");
    // Cas réel : la suspension suit un « Enregistrer », donc un score noté par
    // l'arbitre — l'avis de proposition s'efface, celui de la suspension reste.
    const saved = { ...paused, team1Score: 1, team2Score: 0 };
    const adminSaved = (locale: "fr" | "en") => render(locale, <AdminScoreDialog match={saved} onClose={noop} onSubmitted={noop} />);
    expect(adminSaved("fr")).not.toContain("Score proposé par");
    expect(adminSaved("fr")).toContain("Validation automatique suspendue par l&#x27;arbitrage : sans réponse de l&#x27;adversaire, seul « Valider le résultat » tranche.");
    expect(adminSaved("en")).toContain("Automatic confirmation paused by a referee: without an answer from the opponent, only “Confirm the result” settles the match.");
    expectNoFrench(adminSaved("en"));
    // « Enregistrer » ne tranche pas seul : l'adversaire peut encore confirmer.
    expect(enDialogs.score.admin.proposalDirty).toContain("only “Confirm the result” settles the match, unless {other} confirms it.");
    // Les champs portent la saisie d'un arbitre, pas la proposition : dit.
    expect(adminSaved("fr")).toContain("Enregistré : 1 – 0, non tranché.");
    expect(adminSaved("en")).toContain("Saved: 1 – 0, not decided.");
    // Un autre arbitre qui rouvre le match lit encore la proposition en attente.
    expect(adminSaved("fr")).toContain("Proposition de Alpha : 2 – 1");
    expect(adminSaved("en")).toContain("Alpha&#x27;s proposal: 2 – 1");
    // La carte garde l'appel à valider : seul « Valider le résultat » tranche.
    const adminCard = (locale: "fr" | "en") => renderPage(locale, <MatchRow match={saved} adminResolvable onOpenAdminModal={noop} scoreLocked={false} roundNumber={2} />);
    expect(adminCard("fr")).toContain("Valider le score proposé");
    expect(adminCard("en")).toContain("Confirm the proposed score");
    expect(renderPage("fr", <MatchRow match={{ ...versus, team1Score: 1, team2Score: 0 }} adminResolvable onOpenAdminModal={noop} scoreLocked={false} roundNumber={2} />)).toContain("Éditer le score");
    // Suspendue : la proposition se reprend d'un clic, et l'avis « Enregistrer suspend » n'a plus lieu d'être.
    expect(adminSaved("fr")).not.toContain("« Enregistrer » suspend la validation automatique de la proposition");
    // Sans suspension, l'avis n'en dit rien.
    expect(render("fr", <AdminScoreDialog match={{ ...paused, scoreAutoValidationPaused: false }} onClose={noop} onSubmitted={noop} />)).not.toContain("suspendue");
  });

  it("avancement noté AVANT la proposition : proposition lisible, reprenable, et « Enregistrer » prévient de la suspension (FR + EN)", () => {
    const maps = [
      { mapNumber: 1, replayCode: "AAA111", team1Score: 2, team2Score: 0 },
      { mapNumber: 2, replayCode: "BBB222", team1Score: 0, team2Score: 2 },
      { mapNumber: 3, replayCode: "CCC333", team1Score: 2, team2Score: 1 },
    ];
    const match = {
      ...versus,
      status: "AWAITING_CONFIRMATION" as const,
      team1Score: 1,
      team2Score: 0,
      team1Report: { team1Score: 2, team2Score: 1, maps, reportedAt: "2026-05-05T10:00:00.000Z" },
      scoreDeadlineAt: "2026-05-05T12:30:00.000Z",
      scoreAutoValidationPaused: false,
    };
    const admin = (locale: "fr" | "en") => render(locale, <AdminScoreDialog match={match} onClose={noop} onSubmitted={noop} />);
    expect(admin("fr")).toContain("Proposition de Alpha : 2 – 1");
    expect(admin("fr")).toContain("Reprendre la proposition de Alpha");
    expect(admin("fr")).toContain("Enregistré : 1 – 0, non tranché.");
    expect(admin("fr")).toContain("« Enregistrer » suspend la validation automatique de la proposition de Alpha : seul « Valider le résultat » tranche alors, à moins que Bravo ne la confirme.");
    expect(admin("en")).toContain("Use Alpha&#x27;s proposal");
    expect(admin("en")).toContain("“Save” pauses the automatic confirmation of Alpha&#x27;s proposal: only “Confirm the result” then settles the match, unless Bravo confirms it.");
    expectNoFrench(admin("en"));
    // Le bouton garde le focus pendant un envoi (aria-disabled), et reprend les maps de la proposition.
    const source = readFileSync(join(process.cwd(), "app/(secured)/tournois/[id]/_components/AdminScoreDialog.tsx"), "utf8");
    expect(source).toMatch(/<BusyButton\s+busy=\{submitting\}[\s\S]{0,120}onClick=\{onAdopt\}/);
    expect(source).toMatch(/onAdopt=\{\(\) => \{\s+if \(form\.isBusy\(\)\) return;/);
    const hook = readFileSync(join(process.cwd(), "app/(secured)/tournois/[id]/_hooks/useScoreForm.ts"), "utf8");
    expect(hook).toMatch(/const adoptReport = \(report: MatchScoreReport\) => \{[\s\S]{0,400}forfeitTeamId: undefined, doubleForfeit: undefined, \.\.\.scoresFromMaps\(rows\)/);
    // Les champs portent déjà la proposition (enregistrée telle quelle) : rien à reprendre.
    const asIs = { ...match, team1Score: 2, team2Score: 1, maps, scoreAutoValidationPaused: true };
    expect(render("fr", <AdminScoreDialog match={asIs} onClose={noop} onSubmitted={noop} />)).toContain("Proposition de Alpha : 2 – 1");
    expect(render("fr", <AdminScoreDialog match={asIs} onClose={noop} onSubmitted={noop} />)).not.toContain("Reprendre la proposition");
    // Forfait noté par « Enregistrer », match non tranché : personne ne l'emporte encore (FR + EN).
    const forfeitNoted = { ...match, team1Score: null, team2Score: null, forfeitTeamId: 11, scoreAutoValidationPaused: true };
    expect(render("fr", <AdminScoreDialog match={forfeitNoted} onClose={noop} onSubmitted={noop} />)).toContain("Forfait enregistré : Bravo, non tranché.");
    expect(render("fr", <AdminScoreDialog match={forfeitNoted} onClose={noop} onSubmitted={noop} />)).not.toContain("Forfait enregistré : Bravo, Alpha l&#x27;emporte.");
    expect(render("en", <AdminScoreDialog match={forfeitNoted} onClose={noop} onSubmitted={noop} />)).toContain("Forfeit recorded: Bravo, not decided.");
    // La carte invite à valider la proposition.
    expect(renderPage("fr", <MatchRow match={match} adminResolvable onOpenAdminModal={noop} scoreLocked={false} roundNumber={2} />)).toContain("Valider le score proposé");
    // Sans maps proposées, rien à reprendre : pas de bouton.
    const bare = { ...match, team1Report: { ...match.team1Report, maps: [] } };
    expect(render("fr", <AdminScoreDialog match={bare} onClose={noop} onSubmitted={noop} />)).not.toContain("Reprendre la proposition");
    // Détail encore en lecture (aucune proposition chargée) : dit, plutôt qu'un panneau muet.
    expect(render("fr", <AdminScoreDialog match={bare} proposals={[]} onClose={noop} onSubmitted={noop} />)).toContain("Lecture du détail des maps proposé…");
    expect(render("en", <AdminScoreDialog match={bare} proposals={[]} onClose={noop} onSubmitted={noop} />)).toContain("Loading the proposed map details…");
    // Détail lu, mais vide : rien à reprendre, et c'est dit (FR + EN).
    const loaded = [{ matchId: bare.id, team1: { reportedAt: bare.team1Report.reportedAt, maps: [] }, team2: null }];
    expect(render("fr", <AdminScoreDialog match={bare} proposals={loaded} onClose={noop} onSubmitted={noop} />)).toContain("Cette proposition n&#x27;a pas de détail de maps à reprendre : saisis les maps jouées pour la valider.");
    expect(render("en", <AdminScoreDialog match={bare} proposals={loaded} onClose={noop} onSubmitted={noop} />)).toContain("This proposal has no map details to reuse: enter the maps played to confirm it.");
    // Inactif à l'œil pendant un envoi (aria-disabled), sans `opacity`.
    const css = readFileSync(join(process.cwd(), "app/(secured)/tournois/[id]/_components/ScoreDialog.module.css"), "utf8");
    expect(css).toMatch(/\.conflictAction\[aria-disabled="true"\] \{[^}]*cursor: not-allowed;[^}]*color: var\(--ink-soft/);
  });

  it("notification d'« Enregistrer » : score ou forfait, suspendu ou non (FR + EN)", () => {
    expect(savedToastKey(false, false)).toBe("score.admin.saved");
    expect(savedToastKey(false, true)).toBe("score.admin.savedPaused");
    expect(savedToastKey(true, false)).toBe("score.admin.savedForfeit");
    expect(savedToastKey(true, true)).toBe("score.admin.savedForfeitPaused");
    expect(frDialogs.score.admin.savedForfeitPaused).toBe("Forfait enregistré : le match reste en cours, et la validation automatique de la proposition est suspendue.");
    expect(enDialogs.score.admin.savedForfeitPaused).toBe("Forfeit saved: the match is still in progress, and the proposal's automatic confirmation is paused.");
    // Un forfait se note aussi avant le lancement : jamais « en cours ».
    expect(frDialogs.score.admin.savedForfeit).toBe("Forfait enregistré : le match n'est pas encore tranché.");
    expect(enDialogs.score.admin.savedForfeit).toBe("Forfeit saved: the match is not settled yet.");
    // Un forfait choisi dans le formulaire n'est plus la proposition : « Reprendre » revient.
    const source = readFileSync(join(process.cwd(), "app/(secured)/tournois/[id]/_components/AdminScoreDialog.tsx"), "utf8");
    expect(source).toContain("adopted={form.forfeitTeamId === undefined && !form.doubleForfeit && formHoldsReport(form.maps, pendingReport.report)}");
  });

  it("proposition pré-remplie, intacte : « Enregistrer » prévient AVANT le clic qu'il suspend la validation (FR + EN)", () => {
    const fresh = {
      ...versus,
      status: "AWAITING_CONFIRMATION" as const,
      team1Report: { team1Score: 2, team2Score: 1, maps: [], reportedAt: "2026-05-05T10:00:00.000Z" },
      scoreDeadlineAt: "2026-05-05T12:30:00.000Z",
      scoreAutoValidationPaused: false,
    };
    const admin = (locale: "fr" | "en") => render(locale, <AdminScoreDialog match={fresh} onClose={noop} onSubmitted={noop} />);
    expect(admin("fr")).toContain("Vérifie-le puis valide le résultat pour le confirmer.");
    expect(admin("fr")).toContain("« Enregistrer » suspend la validation automatique de la proposition de Alpha : seul « Valider le résultat » tranche alors, à moins que Bravo ne la confirme.");
    expect(admin("en")).toContain("“Save” pauses the automatic confirmation of Alpha&#x27;s proposal: only “Confirm the result” then settles the match, unless Bravo confirms it.");
    expectNoFrench(admin("en"));
    // Aucune proposition : aucun avertissement.
    expect(render("fr", <AdminScoreDialog match={versus} onClose={noop} onSubmitted={noop} />)).not.toContain("« Enregistrer » suspend");
  });

  it("score (engagé) pendant l'envoi : boutons aria-disabled, jamais disabled natif (le focus reste)", () => {
    const source = readFileSync(join(process.cwd(), "app/(secured)/tournois/[id]/_components/PlayerScoreDialog.tsx"), "utf8");
    // Seuls les champs de maps (`MapScoreList`) se figent pendant l'envoi ; les boutons gardent le focus.
    // Le bouton d'envoi n'est jamais désactivé nativement : `aria-disabled`, gardes dans `onSubmitForm`.
    expect(source.match(/(?<![-\w])disabled=\{[^}]*submitting/g)).toEqual(["disabled={submitting"]);
    expect(source).toContain("blocked={nothingEntered || unchangedMine}");
    expect(source).toContain("if (isBusy() || nothingEntered || unchangedMine) return;");
    // Le lien du forfait et « Fermer » aussi : focalisables pendant l'envoi (`BusyButton`).
    expect(source.match(/<BusyButton\s+busy=\{submitting\}/g)).toHaveLength(5);
    expect(source).not.toMatch(/<button\b/);
    // Un bouton aria-disabled doit aussi s'en voir : la feuille le grise comme `:disabled`.
    const css = readFileSync(join(process.cwd(), "app/(secured)/tournois/[id]/_components/ScoreDialog.module.css"), "utf8");
    for (const selector of ['.forfeit[aria-disabled="true"]', '.link[aria-disabled="true"]', '.actions :global(.btn[aria-disabled="true"])']) {
      expect(css).toContain(selector);
    }
    expect(css).toContain(':hover:not([aria-disabled="true"])');
  });

  it("score : l'envoi s'annonce dans une région d'état montée d'avance, vide au repos (FR et EN)", () => {
    const player = <PlayerScoreDialog tournamentId={1} match={versus} myTeamId={10} canReportScore canForfeit proposals={[]} onClose={noop} onSubmitted={noop} onRefresh={noop} />;
    const admin = <AdminScoreDialog match={versus} onClose={noop} onSubmitted={noop} />;
    for (const locale of ["fr", "en"] as const) {
      expect(render(locale, player)).toContain('<output class="sr-only" aria-live="polite"></output>');
      expect(render(locale, admin)).toContain('<output class="sr-only" aria-live="polite"></output>');
    }
    expect(messagesFor("fr").tournamentDialogs.score.sending).toBe("Envoi…");
    expect(EN.tournamentDialogs.score.sending).toBe("Sending…");
    // En vol, le bouton de forfait dit l'envoi au lieu d'accoler « … » au nom.
    const source = readFileSync(join(process.cwd(), "app/(secured)/tournois/[id]/_components/PlayerScoreDialog.tsx"), "utf8");
    expect(source).toContain('{submitting ? t("score.sending") : t("score.player.forfeit.confirm", { name: myName })}');
  });

  it("score (engagé) : déclaration adverse arrivée pendant la saisie — bandeau, comparaison, confirmation du litige", () => {
    const source = readFileSync(join(process.cwd(), "app/(secured)/tournois/[id]/_components/PlayerScoreDialog.tsx"), "utf8");
    // Arrivée pendant la saisie : jamais écrasée, notée pour la comparaison.
    expect(source).toContain('setArrivedDuringEntry(nextView?.phase === "THEIRS_PENDING" && typing);');
    expect(source).toContain('t("score.player.sameScoreArrived")');
    expect(source).toContain('t("score.player.confirmTheirs")');
    // Un simple envoi dit la déclaration adverse vue ; « Envoyer ma version » passe par une confirmation.
    expect(source).toContain("body: reportBody(send),");
    expect(source).toContain("if (opensDispute && seenAt !== null) {");
    expect(source).toContain("<ConfirmActionDialog");
    expect(source).toContain('t("score.player.dispute.body", { opponent: opponentName })');
    expect(source).toContain('<InfoHint id="player-score-diff-help"');
    // Arrivée annoncée dans une région toujours montée, zone de comparaison étiquetée, liste sémantique.
    expect(source).toContain("<ArrivalStatus message={arrivalMessage} />");
    expect(source).toContain('<fieldset className={styles.diffZone} aria-labelledby="player-score-diff-title">');
    expect(source).toContain('<ul className={styles.diffList} role="list">');
    expect(source).toContain('aria-describedby="player-score-diff-title"');
    expect(source).toContain('{submitting ? t("score.sending") : t("score.player.confirmTheirs")}');
    // Le litige confirmé rappelle les écarts.
    expect(source).toMatch(/<ConfirmActionDialog[\s\S]*<MapDifferenceList differences=\{differences\}/);
    expect(source).not.toMatch(/window\.confirm/);
  });

  // Câblage seulement (pas de DOM sous Jest ici) : le comportement de ces
  // décisions est testé dans `tests/lib/shared/player-score-report.test.ts`.
  it("score (engagé) : confirmer, maintenir et le toast passent par les décisions partagées", () => {
    const source = readFileSync(join(process.cwd(), "app/(secured)/tournois/[id]/_components/PlayerScoreDialog.tsx"), "utf8");
    const confirmBody = source.slice(source.indexOf("const confirmTheirs = () => {"), source.indexOf("const submitForfeit"));
    expect(confirmBody).toContain("confirmTheirsSend(theirs)");
    expect(confirmBody).not.toContain("setRows(");
    const submitBody = source.slice(source.indexOf("const onSubmitForm ="), source.indexOf("État du cycle, en une phrase"));
    // Litige confirmé et envoi simple : une seule règle du « vu ».
    expect(submitBody.match(/seenOpponentReportAt\(/g)).toHaveLength(1);
    expect(submitBody).toContain("setDisputeSeenAt(seenAt)");
    expect(source).toContain("reportClosedMatch(send.confirmTheirs, payload)");
    expect(source).not.toMatch(/\(theirs\.maps \?\? \[\]\)\.length|\(view\.theirs\.maps \?\? \[\]\)\.length/);
  });

  it("score (engagé) : textes de la déclaration adverse en français et en anglais", () => {
    const fr = frDialogs.score.player;
    const en = enDialogs.score.player;
    expect(fr.sameScoreArrived).toBe("L'équipe adverse a déclaré le même score.");
    expect(en.sameScoreArrived).toBe("The opposing team reported the same score.");
    expect(fr.confirmTheirs).toBe("Confirmer la déclaration adverse");
    expect(en.confirmTheirs).toBe("Confirm the opponent's report");
    expect(Object.keys(en.diff.kind)).toEqual(Object.keys(fr.diff.kind));
    expect(Object.keys(en.dispute)).toEqual(Object.keys(fr.dispute));
    expect(en.dispute.body).toContain("referee");
    // Même vocabulaire sur l'indice, le bouton principal et la confirmation du litige.
    expect(fr.dispute.confirm).toBe(fr.send);
    expect(en.dispute.confirm).toBe(en.send);
    expect(fr.diff.hint).toContain("Envoyer ton score");
    expect(Object.keys(en.diff)).toEqual(Object.keys(fr.diff));
    expect(fr.diff.titleTheirs).toContain("{score}");
    expect(en.diff.titleTheirs).toContain("{score}");
    expect(fr.dispute.body).toContain("arbitre");
    expect(enTournamentErrors.codes.PROPOSAL_ARRIVED).toMatch(/^Your opponent submitted a different report/);
    expect(frTournamentErrors.codes.PROPOSAL_ARRIVED).toMatch(/^L'adversaire a déclaré une version différente/);
  });

  it("score (engagé) : une contre-proposition s'annonce comme un litige, le focus suit le verrou", () => {
    const source = readFileSync(join(process.cwd(), "app/(secured)/tournois/[id]/_components/PlayerScoreDialog.tsx"), "utf8");
    expect(source).toContain('if (!canEnterScore || view?.phase !== "THEIRS_PENDING" || !view.theirs) return false;');
    // Détail adverse inconnu (en lecture, illisible) : seul un score différent s'annonce comme un litige.
    expect(source).toContain("if (opponentDetailKnown(view.theirs)) return !form.confirmsAsIs;");
    expect(source).toContain("return form.entered.team1Score !== view.theirs.team1Score || form.entered.team2Score !== view.theirs.team2Score;");
    expect(source).toContain('t("score.player.counterWarning", { opponent: opponentName })');
    // Avertissement et verrou rattachés : lus au bouton d'envoi, et avec la modale quand le focus y revient.
    expect(source).toContain('aria-describedby={opensDispute ? "player-score-counter-warning" : undefined}');
    // Refus « litige ouvert » : la modale relit l'état, à l'envoi comme au forfait.
    expect(source).toMatch(/new Set\(\[\s*"PROPOSAL_STALE",\s*"PROPOSAL_ARRIVED",\s*SCORE_LOCKED_DISPUTE,\s*"MATCH_ALREADY_COMPLETED",?\s*\]\)/);
    expect(source.match(/if \(REFRESH_ON_REFUSAL\.has\(code\)\)/g)).toHaveLength(2);
    expect(source).toContain('return detailLoading ? `${conflict} ${t("score.player.conflictLoading")}` : conflict;');
    // Verrou : la zone de forfait se replie, pour ne pas revenir dépliée si le litige est levé sans clore.
    expect(source).toContain("if (disputeLocked) setForfeitOpen(false);");
    // Litige arrivé par le flux : focus rendu à la modale si l'élément focalisé a disparu.
    expect(source).toMatch(/disputeLocked && !wasLocked\.current && dialog && !dialog\.contains\(document\.activeElement\)\) dialog\.focus\(\)/);
    // À l'ouverture, la proposition adverse pré-remplie se confirme telle quelle : pas d'avertissement.
    const pending = { ...versus, status: "AWAITING_CONFIRMATION" as const, team1Report: disputeReport(2, 1, "2026-05-05T10:00:00.000Z") };
    const dialog = <PlayerScoreDialog tournamentId={1} match={pending} myTeamId={11} canReportScore canForfeit proposals={[]} onClose={noop} onSubmitted={noop} onRefresh={noop} />;
    expect(render("fr", dialog)).not.toContain("ouvre un litige et verrouille");
    expect(render("en", dialog)).not.toContain("opens a dispute and locks");
    // La région d'état est montée dès la proposition adverse : le litige qui la remplace s'y annonce.
    expect(render("fr", dialog)).toMatch(/<output class="[^"]+">[^<]*propose 2 – 1/);
  });

  it.each<[string, () => ReactElement]>([
    ["avancée anticipée", () => <AdvanceTournamentDialog card={tournamentCard({ ...OPEN, registeredTeams: 4 })} onClose={noop} onAdvanced={noop} />],
    ["suppression", () => <DeleteTournamentDialog tournamentId={1} tournamentName="Spring Cup" onClose={noop} onDeleted={noop} />],
    ["retour en arrière", () => <RollbackRoundDialog tournamentId={1} stageLabel="round 2" stageKey="0:1" matches={[versus]} tournamentFinished onClose={noop} onRolledBack={noop} />],
    ["signalement", () => <IssueReportDialog tournamentId={1} match={versus} onClose={noop} />],
    ["message aux participants", () => <StaffMessageDialog tournamentId={1} tournamentName="Spring Cup" onClose={noop} />],
    ["pénalité", () => <EndurancePenaltyDialog tournamentId={1} teamId={10} teamName="Alpha" currentPoints={5} round={2} onClose={noop} onApplied={noop} />],
    ["diffusion", () => <MatchLiveDialog match={versus} onClose={noop} onSaved={noop} canSpeakForOrganisation />],
    ["rediff", () => <MatchReplayDialog match={{ ...versus, status: "COMPLETED", team1Score: 2, team2Score: 0, winnerTeamId: 10 }} onClose={noop} onSaved={noop} />],
    ["programmation", () => <MatchScheduleDialog match={versus} tournamentStartAt={OPEN.startAt} tournamentFinished={false} refereeScheduling onClose={noop} onSaved={noop} />],
    ["équipes fantômes", () => <GhostRegistrationDialog tournamentId={1} remainingSlots={4} onClose={noop} onRegistered={noop} />],
    ["retrait d'un engagé", () => <RemoveEntrantDialog card={tournamentCard(OPEN)} teamId={10} entrantName="Alpha" onClose={noop} onRemoved={noop} />],
    ["score (arbitrage)", () => <AdminScoreDialog match={versus} onClose={noop} onSubmitted={noop} />],
    ["score (engagé)", () => <PlayerScoreDialog tournamentId={1} match={versus} myTeamId={10} canReportScore canForfeit proposals={[]} onClose={noop} onSubmitted={noop} onRefresh={noop} />],
    ["contacts", () => <EntrantContactsPanel tournamentId={1} />],
  ])("fenêtre — %s", (_name, ui) => {
    const html = render("en", ui());
    expectNoFrench(html);
    // Le français, lui, est toujours là.
    expect(render("fr", ui())).not.toBe(html);
  });

  it("MatchReplayDialog_bidiTeamName_subtitleStripsInvisiblesAndTranslates", () => {
    const RLO = String.fromCodePoint(0x202e);
    const ZWSP = String.fromCodePoint(0x200b);
    const played = { ...versus, team1Name: `Al${RLO}pha${ZWSP}`, status: "COMPLETED" as const, team1Score: 2, team2Score: 0, winnerTeamId: 10 };
    const fr = render("fr", <MatchReplayDialog match={played} onClose={noop} onSaved={noop} />);
    const en = render("en", <MatchReplayDialog match={played} onClose={noop} onSaved={noop} />);
    expect(fr).toContain("Alpha contre Bravo");
    expect(en).toContain("Alpha vs Bravo");
    expect(fr).not.toContain(RLO);
  });

  it("équipes fantômes d'un tournoi individuel : joueurs invités", () => {
    const html = render("en", <GhostRegistrationDialog tournamentId={1} remainingSlots={4} onClose={noop} onRegistered={noop} />, "SOLO");
    expect(html).toContain("Register a guest player");
  });
});

// ─── Équivalence avec next-intl ──────────────────────────────────────────────

describe("gestes — équivalence avec next-intl, message par message", () => {
  type Leaf = { key: string; source: string };
  const leaves = (tree: unknown, prefix = ""): Leaf[] =>
    typeof tree === "string"
      ? [{ key: prefix, source: tree }]
      : Object.entries(tree as Record<string, unknown>).flatMap(([key, value]) => leaves(value, prefix ? `${prefix}.${key}` : key));
  const sample = (source: string, count: number): Record<string, string | number> => {
    const values: Record<string, string | number> = {};
    for (const [, name, type] of source.matchAll(/\{\s*([A-Za-z_]\w*)\s*(?:,\s*(\w+))?/g)) values[name] = type === "plural" ? count : `‹${name}›`;
    return values;
  };

  it.each(LOCALES.flatMap((locale) => (["tournamentErrors", "tournamentActions", "tournamentDialogs"] as const).map((ns) => [locale, ns] as const)))(
    "%s — %s",
    (locale, namespace) => {
      const messages = leaves(messagesFor(locale)[namespace]);
      expect(messages.length).toBeGreaterThan(50);
      for (const { key, source } of messages) {
        const reference = createTranslator({ locale, messages: { m: source }, timeZone: SITE_TIME_ZONE });
        for (const count of [0, 1, 2]) {
          const values = sample(source, count);
          const expected = reference.markup("m", { ...values, strong: (chunks: string) => `<strong>${chunks}</strong>`, first: (chunks: string) => chunks, second: (chunks: string) => chunks });
          const actual = formatMessage(locale, source.replace(/<\/?strong>/g, (tag) => tag), values);
          const plain = expected.replace(/<\/?strong>/g, "");
          expect(`${key}: ${actual}`).toBe(`${key}: ${plain}`);
        }
      }
    },
  );
});

describe("charge de la mise en page sous /en", () => {
  it("les fenêtres et l'image ne voyagent pas avec la fiche : refus et gestes seulement", () => {
    expect(Object.keys(tournamentActionsMessages(EN)).sort()).toEqual(["actions", "errors"]);
  });
});

describe("libellés d'attente dans les fenêtres", () => {
  const waiting = bracketMatch({
    id: 8,
    roundNumber: 2,
    team1Id: null,
    team1Name: null,
    team1Placeholder: "Gagnant match 1 du tableau perdants, manche 2",
    team2Id: 11,
    team2Name: "Bravo",
    status: "PENDING",
  });

  it("retour en arrière : le libellé du serveur est redit en anglais, gardé en français", () => {
    const ui = () => (
      <RollbackRoundDialog tournamentId={1} stageLabel="round 2" stageKey="0:1" matches={[waiting]} tournamentFinished={false} onClose={noop} onRolledBack={noop} />
    );
    const en = render("en", ui());
    expect(en).toContain("Winner of lower bracket match 1, round 2");
    expect(en).not.toContain("Gagnant match");
    expect(render("fr", ui())).toContain("Gagnant match 1 du tableau perdants, manche 2");
  });
});
