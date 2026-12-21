"use client";

import { deadlineRounds } from "../_lib/deadline-rounds";
import { isAbandonForfeit } from "@/lib/shared/group-stage";
import { tournamentFormatSource } from "@/lib/shared/round-plan";
import { useTournamentPublished } from "../_lib/use-tournament-published";
import { TERMS_ACCEPTANCE_REQUIRED, TERMS_REQUIRED_EVENT } from "@/lib/shared/terms-of-use";
import { useCallback, useMemo, useState, useEffect, useRef, type ReactNode } from "react";
import dynamic from "next/dynamic";
import { LocaleLink, useLocaleRouter } from "@/components/i18n/locale-navigation";
import { useTournamentPageText } from "@/components/i18n/tournament-page-text";
import { pageDateTime, type TournamentPageText } from "@/lib/shared/tournament-page-text";
import type {
  BracketMatch,
  BracketType,
  EndurancePenaltyRow,
  TournamentDetail,
  TournamentFormat,
  PhaseFormat,
  TournamentPhaseStanding,
} from "@/lib/shared/types";
import { toParticipantType } from "@/lib/shared/participants";
import { remainingSlots } from "@/lib/shared/ghost-registration";
import { useToast } from "@/components/ui/toast";
import { isMatchPlayed } from "@/lib/shared/match-outcome";
import { prodClaimOpen } from "@/lib/shared/match-prod";
import { matchMapPlan } from "@/lib/shared/round-maps";
import { CyberButton } from "@/components/cyber";
import { useSpectatorView } from "@/components/spectator-view";
import { SPECTATOR_NOT_FOUND_RECHECK_MINUTES } from "@/lib/shared/spectator-view";
import type { RefreshTier } from "@/lib/shared/refresh-tiers";
import type { LiveFailure } from "../_lib/live-state";
import { useMapError, useMapParticipantError } from "../_lib/error-map";
import { focusRowAfterChange } from "./ForfeitRowAction";
import { advanceSuccessText, rollbackStageText, useActionsText } from "../_lib/actions-text";
import { withDialogsText } from "../_lib/dialogs-text";
import { withdrawalBodyKey } from "../_lib/register-entry";
import { ENGLISH_ENDURANCE, ENGLISH_VIEWS, withViewText } from "../_lib/view-loaders";
import { registrationConfirmText } from "../_lib/registration-confirm";
import { formatLocalDateTime } from "@/lib/shared/dates";
import { MatchFormatProvider } from "../_lib/match-format-context";
import { fromBracketMatch } from "@/lib/shared/match-lock";
import { isViewerEntrant } from "@/lib/shared/match-card-viewer";
import { canOpenPlayerScoreDialog } from "@/lib/shared/player-score-report";
import { isPreLaunchState } from "@/lib/shared/seeding";
import { randomDrawStatus, type RandomDrawStatus } from "@/lib/shared/random-seeding";
import { preLaunchRandomKey } from "../_lib/random-draw-text";
import { planRoundRollback, type RollbackMatch } from "@/lib/shared/tournament-rollback";
import { canCancelForfeits, canForfeitTeam, requestForfeitCancellation } from "../_lib/forfeit";
import { RulesHelpFab } from "@/components/rules/RulesHelpFab";
import { PodiumTiersOff } from "@/components/podium-tiers";
import { PlayerScoreProvider } from "../_lib/player-score-context";
import { LiveProvider } from "../_lib/live-context";
import { canPlayersReportScore } from "@/lib/shared/match-launch";
import { IssueReportProvider } from "../_lib/issue-report-context";
import { RegistrationsPanel } from "./RegistrationsPanel";
import { MatchPlanningPanel } from "./MatchPlanningPanel";
import { tournamentGrantsContactAccess } from "@/lib/shared/discord-identity";
import { BracketSections } from "./BracketSections";
import { PhaseTimeline } from "./PhaseTimeline";
import {
  defaultSelectedPhaseId,
  visibleRulesFormat,
} from "../_lib/phases";
import { EntrantProvider } from "../_lib/entrant-link";
import { buildEntrantLogoMap } from "@/lib/shared/entrant-logos";
import { MatchAnchorProvider } from "../_lib/match-anchor-context";
import { tournamentHref } from "@/lib/shared/match-anchor";
import { isMatchScoreLocked } from "../_lib/score-lock";
import { useMatchAnchor } from "../_hooks/useMatchAnchor";
import { useCertificationPrompt } from "../_hooks/useCertificationPrompt";
import { CERTIFY_PROMPT_OTHER_ACCOUNT } from "@/lib/shared/discord-certify-prompt";
import { liveCertificationPrompt } from "@/lib/shared/certification-prompt";
import { TournamentProgress } from "./TournamentProgress";
import { TournamentLoading } from "./TournamentLoading";
import { TournamentHeader } from "./TournamentHeader";
import { LiveIndicator } from "./LiveIndicator";
import styles from "../page.module.css";
import { orReload } from "@/lib/shared/lazy-component";
import { buildSeedMap } from "@/lib/shared/match-sections";
import type { ScheduleDeadlineTarget } from "./ScheduleDeadlineDialog";

// Découpage du paquet : un spectateur ne voit qu'un format et n'ouvre presque
// jamais un dialogue. Les vues propres à un format et les panneaux du staff
// partent donc dans leur propre fichier, chargé au premier rendu qui les
// affiche ; les dialogues (tous rendus sous condition d'ouverture) au geste qui
// les ouvre. `ssr: false` : la page ne peint aucun de ces blocs avant le
// premier instantané du flux, un rendu serveur n'aurait rien à y mettre.
// `orReload` : un fichier disparu (déploiement survenu depuis l'ouverture)
// recharge la page au lieu de la faire tomber.
const SurvivalView = dynamic(() => orReload(withViewText(import("./SurvivalView").then((m) => m.SurvivalView), ENGLISH_VIEWS)), { ssr: false });
const SurvivalRounds = dynamic(() => orReload(withViewText(import("./SurvivalView").then((m) => m.SurvivalRounds), ENGLISH_VIEWS)), { ssr: false });
const SwissView = dynamic(() => orReload(withViewText(import("./SwissView").then((m) => m.SwissView), ENGLISH_VIEWS)), { ssr: false });
const SwissRounds = dynamic(() => orReload(withViewText(import("./SwissView").then((m) => m.SwissRounds), ENGLISH_VIEWS)), { ssr: false });
const GroupStageView = dynamic(() => orReload(withViewText(import("./GroupStageView").then((m) => m.GroupStageView), ENGLISH_VIEWS)), { ssr: false });
const EnduranceView = dynamic(() => orReload(withViewText(import("./EnduranceView").then((m) => m.EnduranceView), ENGLISH_ENDURANCE)), { ssr: false });
const BracketPreview = dynamic(() => orReload(import("./BracketPreview").then((m) => m.BracketPreview)), { ssr: false });
const PhaseStandingsBlock = dynamic(() => orReload(import("./PhaseStandingsBlock").then((m) => m.PhaseStandingsBlock)), { ssr: false });
const EntrantContactsPanel = dynamic(() => orReload(withDialogsText(import("./EntrantContactsPanel").then((m) => m.EntrantContactsPanel))), { ssr: false });
const AdminScoreDialog = dynamic(() => orReload(withDialogsText(import("./AdminScoreDialog").then((m) => m.AdminScoreDialog))), { ssr: false });
const PlayerScoreDialog = dynamic(() => orReload(withDialogsText(import("./PlayerScoreDialog").then((m) => m.PlayerScoreDialog))), { ssr: false });
const GhostRegistrationDialog = dynamic(() => orReload(withDialogsText(import("./GhostRegistrationDialog").then((m) => m.GhostRegistrationDialog))), { ssr: false });
const MatchLiveDialog = dynamic(() => orReload(withDialogsText(import("./MatchLiveDialog").then((m) => m.MatchLiveDialog))), { ssr: false });
const MatchScheduleDialog = dynamic(() => orReload(withDialogsText(import("./MatchScheduleDialog").then((m) => m.MatchScheduleDialog))), { ssr: false });
const ScheduleDeadlineDialog = dynamic(() => orReload(import("./ScheduleDeadlineDialog").then((m) => m.ScheduleDeadlineDialog)), { ssr: false });
const MatchReplayDialog = dynamic(() => orReload(withDialogsText(import("./MatchReplayDialog").then((m) => m.MatchReplayDialog))), { ssr: false });
const IssueReportDialog = dynamic(() => orReload(withDialogsText(import("./IssueReportDialog").then((m) => m.IssueReportDialog))), { ssr: false });
const StaffMessageDialog = dynamic(() => orReload(withDialogsText(import("./StaffMessageDialog").then((m) => m.StaffMessageDialog))), { ssr: false });
const DeleteTournamentDialog = dynamic(() => orReload(withDialogsText(import("./DeleteTournamentDialog").then((m) => m.DeleteTournamentDialog))), { ssr: false });
const RollbackRoundDialog = dynamic(() => orReload(withDialogsText(import("./RollbackRoundDialog").then((m) => m.RollbackRoundDialog))), { ssr: false });
const EndurancePenaltyDialog = dynamic(() => orReload(withDialogsText(import("./EndurancePenaltyDialog").then((m) => m.EndurancePenaltyDialog))), { ssr: false });
// Ouverte d'office : sa place est tenue pendant le chargement (`anotherModalOpen`),
// et cédée à une modale urgente (`data-modal-yields`).
const CertificationPromptDialog = dynamic(() => orReload(withDialogsText(import("./CertificationPromptDialog").then((m) => m.CertificationPromptDialog))), { ssr: false, loading: () => <span data-modal-pending data-modal-yields hidden /> });
const RoundMapsPanel = dynamic(() => orReload(import("./MatchRoundMaps").then((m) => m.RoundMapsPanel)), { ssr: false });
const AdvanceTournamentDialog = dynamic(() => orReload(withDialogsText(import("./AdvanceTournamentDialog").then((m) => m.AdvanceTournamentDialog))), { ssr: false });
const TournamentImageDialog = dynamic(() => orReload(withDialogsText(import("./TournamentImageDialog").then((m) => m.TournamentImageDialog))), { ssr: false });
const ConfirmActionDialog = dynamic(() => orReload(import("@/components/ui/confirm-action-dialog").then((m) => m.ConfirmActionDialog)), { ssr: false });
// Page d'un match (`MATCH_PAGE.md`) : son propre fichier, jamais chargé par la fiche.
const MatchPage = dynamic(() => orReload(import("./MatchPage").then((m) => m.MatchPage)), { ssr: false });

/**
 * Match introuvable dans ce tournoi (adresse fausse, ou match retiré depuis par
 * un retour en arrière) : le dire, et ramener à la fiche.
 */
function MatchMissing({ tournamentId }: Readonly<{ tournamentId: number }>) {
  const { t } = useTournamentPageText();
  const spectator = useSpectatorView();
  // La carte remplace la fiche (modale comprise) : le focus qui y était
  // retomberait sur `<body>`. Seulement s'il est perdu — jamais volé à un champ.
  const titleRef = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    const active = document.activeElement;
    if (!active || active === document.body) titleRef.current?.focus();
  }, []);
  return (
    <section className={`ds-block ${styles.status}`} role="alert">
      <h1 ref={titleRef} tabIndex={-1} className={styles.fatalTitle}>{t("matchPage.missingTitle")}</h1>
      <p className={styles.fatalText}>{t("matchPage.missingText")}</p>
      <CyberButton asChild variant="primary">
        <LocaleLink href={tournamentHref(tournamentId, spectator)}>{t("matchPage.missingBack")}</LocaleLink>
      </CyberButton>
    </section>
  );
}

/**
 * Corps de la page d'un match : le match lu dans le plateau — introuvable, il
 * le dit —, avec le format de sa phase (celui qui décide de son verrou de
 * score, comme sur le plateau). Sans match désigné (`matchId` nul), la fiche
 * elle-même (`children`).
 */
function MatchPageSection({
  detail,
  matchId,
  frozen,
  canAdminResolve,
  onOpenAdminModal,
  status,
  streamLive,
  children,
}: Readonly<{
  detail: TournamentDetail;
  matchId: number | null;
  frozen: boolean;
  status: ReactNode;
  /** Flux de la fiche ouvert (`isLive`). */
  streamLive: boolean;
  canAdminResolve: (match: BracketMatch) => boolean;
  onOpenAdminModal: (match: BracketMatch) => void;
  children: ReactNode;
}>) {
  if (matchId === null) return <>{children}</>;
  const match = detail.matches.find((item) => item.id === matchId) ?? null;
  const format = detail.phases?.find((phase) => phase.id === match?.phaseId)?.format ?? detail.card.format;
  return (
    <section className={`fade-in ${styles.sheet}`}>
      {match ? (
        <MatchPage
          detail={detail}
          match={match}
          adminResolvable={canAdminResolve(match)}
          scoreLocked={isMatchScoreLocked(match.id, detail.matches, format)}
          onOpenAdminModal={onOpenAdminModal}
          frozen={frozen}
          status={status}
          streamLive={streamLive}
        />
      ) : (
        <MatchMissing tournamentId={detail.card.id} />
      )}
    </section>
  );
}

/** Confirmation en attente d'un geste irréversible (abandon, retrait de pénalité). */
interface PendingConfirm {
  title: string;
  /** Un paragraphe par entrée. */
  body: string[];
  confirmLabel: string;
  pendingLabel: string;
  /** Ton du bouton de confirmation : `danger` par défaut (geste qui retire). */
  tone?: "danger" | "primary";
  run: () => Promise<boolean>;
}

/** Ce que le plateau deviendra au coup d'envoi, dit avant qu'il n'existe. */
function preLaunchBoardText(
  text: TournamentPageText,
  formatForBracket: string,
  format: TournamentFormat,
  seedingSource: string,
  randomDraw: RandomDrawStatus,
): string {
  // Tirage au sort (`RANDOM_SEEDING.md`) : rien du plateau n'est connu avant lui.
  const randomKey = preLaunchRandomKey(seedingSource, randomDraw);
  if (randomKey !== null) return text.t(randomKey);
  if (formatForBracket === "SURVIVAL") return text.t("page.preLaunch.survival");
  if (format === "BG_SURVIE") {
    return seedingSource === "MANUAL" ? text.t("page.preLaunch.bgSurvieManual") : text.t("page.preLaunch.bgSurvieRanking");
  }
  if (format === "SWISS") return text.t("page.preLaunch.swiss");
  if (formatForBracket === "GROUPS") return text.t("page.preLaunch.groups");
  return text.t("page.preLaunch.bracket");
}

/** Page d'un tournoi inaccessible : session expirée, ou tournoi introuvable. */
function TournamentFatal({ fatal }: Readonly<{ fatal: LiveFailure }>) {
  const { t } = useTournamentPageText();
  // Sans compte, aucune session n'expire, et la liste des tournois est derrière
  // la connexion : le retour mène à l'accueil.
  const spectator = useSpectatorView();
  const expired = fatal === "UNAUTHORIZED";
  let backHref = "/tournois";
  let backLabel = t("page.fatal.back");
  if (expired) {
    backHref = "/connexion";
    backLabel = t("page.fatal.relogin");
  } else if (spectator) {
    backHref = "/";
    backLabel = t("page.fatal.backHome");
  }
  // La carte remplace la fiche (modale comprise) : le focus qui y était
  // retomberait sur `<body>`. Seulement s'il est perdu — jamais volé à un champ.
  const titleRef = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    const active = document.activeElement;
    if (!active || active === document.body) titleRef.current?.focus();
  }, []);
  return (
    <section className={`ds-block ${styles.status}`} role="alert">
      <h1 ref={titleRef} tabIndex={-1} className={styles.fatalTitle}>{expired ? t("page.fatal.expiredTitle") : t("page.fatal.notFoundTitle")}</h1>
      <p className={styles.fatalText}>
        {/* Volontairement neutre : ce 404 recouvre le tournoi supprimé et le
            tournoi pas encore publié, que le serveur refuse sans dire lequel
            des deux (`docs/features/TOURNAMENT_VISIBILITY_ACCESS.md`). */}
        {expired ? t("page.fatal.expiredText") : t("page.fatal.notFoundText")}
      </p>
      {spectator && !expired ? (
        <p className={styles.fatalText}>
          {t("page.fatal.spectatorRecheck", { minutes: SPECTATOR_NOT_FOUND_RECHECK_MINUTES })}
        </p>
      ) : null}
      <CyberButton asChild variant="primary">
        <LocaleLink href={backHref}>{backLabel}</LocaleLink>
      </CyberButton>
    </section>
  );
}

/** Rencontre désignée par un identifiant, relue dans la liste du moment. */
function matchById(matches: readonly BracketMatch[], id: number | null): BracketMatch | null {
  return id === null ? null : matches.find((match) => match.id === id) ?? null;
}

/**
 * Tranché sous la modale du joueur (validation d'office à l'heure dite,
 * arbitrage, confirmation adverse) : elle se referme, et le dit — une saisie en
 * cours disparaissait sinon sans un mot. Silencieux quand la modale n'était
 * plus affichée (tournoi figé, droit retiré) ou quand c'est le geste du lecteur
 * qui tranche (`ownSettle`, posé par la modale) : son propre toast suffit.
 */
function useCloseSettledPlayerScore(
  matches: readonly BracketMatch[] | undefined,
  openId: number | null,
  canOpen: (match: BracketMatch) => boolean,
  ownSettle: { readonly current: boolean },
  actions: { close: () => void; notify: () => void },
): void {
  const open = matches ? matchById(matches, openId) : null;
  const settled = open !== null && isMatchPlayed(open);
  const shown = open !== null && !settled && canOpen(open);
  const wasShown = useRef(false);
  const { close, notify } = actions;
  useEffect(() => {
    if (settled) {
      close();
      if (wasShown.current && !ownSettle.current) notify();
    }
    wasShown.current = shown;
  }, [settled, shown, close, notify, ownSettle]);
}

/** Un match tel que le lit le retour en arrière : sa phase, et un forfait dû à un abandon. */
function rollbackMatch(detail: TournamentDetail, match: BracketMatch): RollbackMatch {
  const phaseId = match.phaseId ?? 0;
  const state = {
    ...fromBracketMatch(match),
    bracket: match.bracket,
    phaseFormat: detail.phases?.find((phase) => phase.id === phaseId)?.format ?? null,
  };
  if (state.phaseFormat !== "GROUPS") return state;
  const standings = detail.phaseStandings?.[phaseId] ?? [];
  return {
    ...state,
    abandonForfeit: isAbandonForfeit(state, (teamId) =>
      standings.some((row) => row.teamId === teamId && row.forfeited === true),
    ),
  };
}

/** Retour en arrière : le plan du moment, son refus, et les rencontres qu'il efface. */
function rollbackView(detail: TournamentDetail, frozen: boolean) {
  const rollbackTargetState =
    detail.card.state === "RUNNING" || detail.card.state === "FINISHED";
  const rollbackPlan =
    detail.isAdmin && !frozen && rollbackTargetState
      ? planRoundRollback(
          detail.matches.map((match) => rollbackMatch(detail, match)),
        )
      : null;
  const rollbackRefusal = typeof rollbackPlan === "string" ? rollbackPlan : null;
  const rollbackReady =
    rollbackPlan !== null && typeof rollbackPlan !== "string" ? rollbackPlan : null;
  // Les rencontres de la manche, relues à chaque rendu depuis le flux : le
  // dialogue annonce les scores du moment, pas ceux d'une photo prise à
  // l'ouverture.
  const rollbackMatches =
    rollbackReady === null
      ? []
      : detail.matches.filter((match) => rollbackReady.clearedMatchIds.includes(match.id));
  return { rollbackPlan, rollbackRefusal, rollbackReady, rollbackMatches };
}

/** Phase pas encore tirée : une référence stable, la vue mémorise dessus. */
const NO_STANDINGS: readonly TournamentPhaseStanding[] = [];

type TournamentPhaseView = NonNullable<TournamentDetail["phases"]>[number];

/** Phase consultée d'un multi-phases, et ce qu'elle restreint du plateau. */
function selectedPhaseView(detail: TournamentDetail, selectedPhaseId: number | null, text: TournamentPageText) {
  const isMulti = detail.card.format === "MULTI";
  const selectedPhase =
    isMulti && selectedPhaseId && detail.phases
      ? detail.phases.find((p) => p.id === selectedPhaseId) || null
      : null;

  const position = String(selectedPhase?.position ?? "");
  const phaseLabel = selectedPhase?.name
    ? text.t("page.phaseContextNamed", { position, name: selectedPhase.name })
    : text.t("page.phaseContext", { position });
  const contextLabel = isMulti && selectedPhase ? phaseLabel : undefined;

  const filteredMatches = isMulti && selectedPhase
    ? detail.matches.filter((m) => m.phaseId === selectedPhase.id)
    : detail.matches;

  const formatForBracket = isMulti && selectedPhase ? selectedPhase.format : detail.card.format;
  return { isMulti, selectedPhase, contextLabel, filteredMatches, formatForBracket };
}

/** Disposition du plateau selon la phase consultée. */
function phaseBoardLayout(
  detail: TournamentDetail,
  isMulti: boolean,
  selectedPhase: TournamentPhaseView | null,
  formatForBracket: TournamentFormat | PhaseFormat,
) {
  // Les classements suisse et survie de l'instantané sont ceux du tournoi, ou —
  // en multi-phases — de la seule phase **en cours** (`snapshot.ts`). Ils ne
  // décrivent donc la phase affichée que si c'est elle ; une phase close montre
  // ses manches seules, et son classement de phase dessous.
  const rankingMetaIsSelectedPhase =
    !isMulti || (selectedPhase !== null && selectedPhase.id === detail.currentPhaseId);
  // Clé des vues à manches : changer de phase les remonte, et leur zone de
  // manches se rouvre sur la dernière (`revealKey` ne suffit pas quand deux
  // phases ont autant de manches).
  const phaseViewKey = selectedPhase ? `phase-${selectedPhase.id}` : "tournament";
  const hasThirdPlaceForPhase = isMulti && selectedPhase ? selectedPhase.hasThirdPlaceMatch : detail.card.hasThirdPlaceMatch;

  const singleBracketOrder: BracketType[] = hasThirdPlaceForPhase ? ["UPPER", "THIRD_PLACE"] : ["UPPER"];
  const bracketOrder: BracketType[] =
    formatForBracket === "SINGLE" ? singleBracketOrder : ["UPPER", "LOWER", "GRAND"];
  return { rankingMetaIsSelectedPhase, phaseViewKey, bracketOrder };
}

/** Classement d'une phase terminée, quand c'est elle qu'on consulte. */
function finishedPhaseStandingRows(
  detail: TournamentDetail,
  isMulti: boolean,
  selectedPhase: TournamentPhaseView | null,
) {
  return isMulti && selectedPhase?.state === "FINISHED"
    ? detail.phaseStandings?.[selectedPhase.id] ?? null
    : null;
}

interface TournamentDangerZoneProps {
  detail: TournamentDetail;
  rollbackPlan: ReturnType<typeof rollbackView>["rollbackPlan"];
  rollbackReady: ReturnType<typeof rollbackView>["rollbackReady"];
  rollbackRefusal: ReturnType<typeof rollbackView>["rollbackRefusal"];
  /** Le tournoi est clos : le retour en arrière le rouvrira (phrase du motif). */
  rollbackReopenNote: boolean;
  onRollback: () => void;
  onDelete: () => void;
}

/**
 * Zone de danger : les gestes qu'on ne défait pas, volontairement isolés en bas
 * de page. Chaque bloc garde sa propre garde.
 */
function TournamentDangerZone({
  detail,
  rollbackPlan,
  rollbackReady,
  rollbackRefusal,
  rollbackReopenNote,
  onRollback,
  onDelete,
}: Readonly<TournamentDangerZoneProps>) {
  // Outils du staff posés sur la fiche (lot 8b).
  const actionText = useActionsText();
  const a = actionText.t;
  const mapError = useMapError();
  const rollbackHintKey = rollbackReopenNote ? "danger.rollbackHintFinished" : "danger.rollbackHint";
  return (
    <div className={`ds-block ${styles.danger}`}>
      <div className="ds-section-title">
        <h2 className={styles.dangerTitle}>{a("danger.title")}</h2>
      </div>
      {/* Retour en arrière — au-dessus de la suppression : c'est le geste
          qu'un arbitre vient chercher ici, et le seul des deux qui se
          rejoue. Rendu même quand il est refusé, avec son motif : un
          bouton qui disparaît laisse chercher, une phrase explique. */}
      {detail.isAdmin && rollbackPlan !== null && (
        <div className={styles.dangerRow}>
          <p id="rollback-hint" className={styles.dangerText}>
            {rollbackReady
              ? a(rollbackHintKey, { stage: rollbackStageText(actionText, rollbackReady, true) })
              : mapError(rollbackRefusal ?? "")}
          </p>
          <CyberButton
            variant="ghost"
            onClick={() => {
              if (rollbackReady !== null) onRollback();
            }}
            // `aria-disabled` et non `disabled` : un bouton désactivé n'est
            // pas focalisable, si bien qu'un lecteur d'écran sautait le
            // contrôle **et** le motif du refus qui lui est rattaché.
            // Focalisable, il reste inerte par la garde du clic — et le
            // style du refus vit sur le même attribut.
            aria-disabled={rollbackReady === null}
            // La phrase à gauche dit ce que le geste efface, ou pourquoi il
            // est refusé : elle fait partie du bouton, pas de son décor.
            aria-describedby="rollback-hint"
            className={`${styles.dangerAction} ${styles.rollbackAction}`}
          >
            {a("danger.rollback")}
          </CyberButton>
        </div>
      )}

      {detail.canDelete && (
        <div className={styles.dangerRow}>
          <p className={styles.dangerText}>
            {a("danger.deleteHint")}
          </p>
          <CyberButton
            variant="ghost"
            onClick={() => onDelete()}
            className={`${styles.dangerAction} ${styles.deleteAction}`}
          >
            {a("danger.delete")}
          </CyberButton>
        </div>
      )}
    </div>
  );
}

/**
 * Ce que la fiche reçoit de sa source de données : le flux temps réel de
 * l'espace connecté (`useTournamentLive`), ou la lecture publique de la page
 * sans compte (`useSpectatorTournament`).
 */
export type TournamentSheetSource = {
  tournament: TournamentDetail | null;
  refresh: () => Promise<void>;
  /** La donnée arrive-t-elle normalement (flux établi, dernière lecture réussie) ? */
  isLive: boolean;
  tier: RefreshTier;
  fatal: LiveFailure | null;
  /**
   * Cadence de relecture annoncée par le témoin quand elle ne suit pas le
   * palier — celle que le serveur accorde au visiteur sans compte. `null` :
   * tournoi introuvable (avec `fatal`), relu au plafond.
   */
  cadenceMs?: number | null;
  /** La première lecture a échoué ; une autre suivra (page sans compte). */
  retrying?: boolean;
  /**
   * Le lecteur a une rencontre en cours ou imminente dans ce tournoi
   * (`viewerMatchFocus`, flux de l'espace connecté) : la pastille du mode de
   * synchronisation distingue ce match d'un match tenu dans un autre onglet.
   */
  viewerMatch?: boolean;
};

/**
 * Fiche d'un tournoi — commune à l'espace connecté (`/tournois/[id]`) et à la
 * page sans compte (`/suivre/tournois/[id]`, sous `SpectatorViewProvider`).
 * Chaque action se décide sur les droits du lecteur : la page sans compte lui
 * passe un contexte qui n'en ouvre aucun (`SPECTATOR_VIEWER_CONTEXT`).
 */
type TournamentSheetProps = Readonly<{
  tournamentId: number;
  source: TournamentSheetSource;
  /**
   * Page d'un match (`/tournois/[id]/matchs/[matchId]`) : la fiche rend ce
   * match seul (`MatchPage`) au lieu du plateau, avec ses fenêtres et ses droits.
   */
  matchId?: number | null;
}>;

/**
 * Annonce le retour d'un tournoi introuvable (page sans compte, qui revérifie) :
 * la fiche remplace la carte `role="alert"` sans rien dire, et un lecteur
 * d'écran ne saurait pas que la page a changé. La région vit **hors** de ce qui
 * se remplace — une région insérée avec son texte n'est pas annoncée.
 */
function useNowAvailableNotice(unavailable: boolean): string {
  const { t } = useTournamentPageText();
  const wasUnavailable = useRef(unavailable);
  const [notice, setNotice] = useState("");
  useEffect(() => {
    if (wasUnavailable.current && !unavailable) setNotice(t("page.fatal.nowAvailable"));
    else if (unavailable) setNotice("");
    wasUnavailable.current = unavailable;
  }, [unavailable, t]);
  return notice;
}

export function TournamentSheet(props: TournamentSheetProps) {
  const { fatal, tournament } = props.source;
  const notice = useNowAvailableNotice(Boolean(fatal) && !tournament);
  return (
    <>
      <TournamentSheetView {...props} />
      <output className="sr-only" aria-live="polite">
        {notice}
      </output>
    </>
  );
}

function TournamentSheetView({
  tournamentId,
  source,
  matchId = null,
}: TournamentSheetProps) {
  const router = useLocaleRouter();
  const text = useTournamentPageText();
  const { t } = text;
  // Gestes du lot 8b (inscription, abandon, sanctions, outils du staff).
  const actionText = useActionsText();
  const a = actionText.t;
  const mapError = useMapError();
  const mapParticipantError = useMapParticipantError();
  const { showError, showSuccess } = useToast();

  const { tournament: detail, refresh, isLive, tier, fatal, cadenceMs, retrying, viewerMatch } = source;
  const published = useTournamentPublished(detail?.card ?? null);
  // Même raison que les deux dialogues ci-dessous : on retient l'identifiant, pas
  // l'objet. Un match capturé à l'ouverture ne bougeait plus, si bien que le
  // dialogue continuait d'afficher « 0 – 0 » sur un match que le flux venait de
  // rapporter à 2-1 — et l'enregistrer écrasait la saisie de l'autre arbitre.
  const [selectedMatchForAdminId, setSelectedMatchForAdminId] = useState<number | null>(null);
  const [ghostRegistrationOpen, setGhostRegistrationOpen] = useState(false);
  const [staffMessageOpen, setStaffMessageOpen] = useState(false);
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);
  const [rollbackDialogOpen, setRollbackDialogOpen] = useState(false);
  const [advanceDialogOpen, setAdvanceDialogOpen] = useState(false);
  const [imageDialogOpen, setImageDialogOpen] = useState(false);
  const [pendingConfirm, setPendingConfirm] = useState<PendingConfirm | null>(null);
  // On retient l'**identifiant** du match en cours de configuration, pas l'objet :
  // la page se recharge par SSE, et un objet capturé à l'ouverture deviendrait
  // périmé — le dialogue rejouerait alors une configuration dépassée par-dessus
  // celle d'un autre membre du staff.
  const [matchForLiveId, setMatchForLiveId] = useState<number | null>(null);
  // Même raison que ci-dessus : on retient l'identifiant, pas l'objet.
  const [matchForScheduleId, setMatchForScheduleId] = useState<number | null>(null);
  // Date butoir de planification ouverte : un match, ou tous les matchs à planifier (`SCHEDULE_DEADLINE.md`).
  const [deadlineTarget, setDeadlineTarget] = useState<ScheduleDeadlineTarget | null>(null);
  const [reopenScheduleId, setReopenScheduleId] = useState<number | null>(null);
  // Même raison encore : identifiant, pas objet.
  const [matchForReplayId, setMatchForReplayId] = useState<number | null>(null);
  // Stables pour la vie de la page : les `setState` de React le sont déjà. Sans
  // cela, deux flèches neuves à chaque rendu changeraient la valeur du contexte
  // de diffusion à chaque instantané SSE, et redessineraient les 127 bandeaux
  // d'un plateau à 128 équipes pour un score qui n'en concerne qu'un.
  const openAdminScore = useCallback((match: BracketMatch) => setSelectedMatchForAdminId(match.id), []);
  // Modale de score d'un engagé : identifiant, pas objet, comme l'arbitrage —
  // la proposition adverse arrive par le flux pendant qu'elle est ouverte.
  const [playerScoreMatchId, setPlayerScoreMatchId] = useState<number | null>(null);
  // Le geste du lecteur tranche-t-il le match ? (`PlayerScoreDialog.onOwnSettle`)
  const playerScoreOwnSettle = useRef(false);
  const openPlayerScore = useCallback((match: BracketMatch) => {
    playerScoreOwnSettle.current = false;
    setPlayerScoreMatchId(match.id);
  }, []);
  const markOwnSettle = useCallback((settling: boolean) => {
    playerScoreOwnSettle.current = settling;
  }, []);
  // Un refus « état périmé » du report d'équipe : flux ouvert, l'écriture qui l'a
  // causé arrive par lui (instantané **et** contexte du lecteur) — relire tout
  // le tournoi en REST doublerait la donnée. Flux coupé, la lecture de secours.
  const refreshUnlessLive = useCallback(() => (isLive ? undefined : refresh()), [isLive, refresh]);
  const openMatchLive = useCallback((match: BracketMatch) => setMatchForLiveId(match.id), []);
  const openMatchSchedule = useCallback(
    (match: BracketMatch) => setMatchForScheduleId(match.id),
    [],
  );
  const openMatchReplay = useCallback(
    (match: BracketMatch) => setMatchForReplayId(match.id),
    [],
  );
  // Signalement de problème : `undefined` = fermé, `null` = ouvert sur tout le
  // tournoi, un match = ouvert sur cette manche. Trois états, un seul `useState`
  // — un booléen doublé d'un match laisserait exister « fermé mais sur ce match ».
  const [issueTarget, setIssueTarget] = useState<BracketMatch | null | undefined>(undefined);
  // Stable pour la même raison que `openMatchLive` : le contexte descend dans
  // chaque `MatchRow` du plateau.
  const openIssueReport = useCallback(
    (match: BracketMatch | null) => setIssueTarget(match),
    [],
  );
  const [selectedPhaseId, setSelectedPhaseId] = useState<number | null>(null);
  // Pénalité d'endurance en cours de saisie : `null` = dialogue fermé. On retient
  // l'**identifiant** de l'engagé visé, jamais sa ligne de classement — même
  // raison que les trois dialogues ci-dessus : le flux réécrit le classement, et
  // un capital capturé au clic ferait annoncer au dialogue un « capital
  // restant » périmé, voire tairait l'élimination qu'une sanction provoque.
  const [penaltyTeamId, setPenaltyTeamId] = useState<number | null>(null);

  // Lien profond `#match-[id]` : la fiche s'ouvre défilée sur le match désigné
  // (carte « en cours » de l'accueil, lien partagé). Le hook révèle au besoin la
  // phase qui le contient, attend qu'il arrive par le flux, puis le surligne.
  const { targetMatchId, highlightedMatchId } = useMatchAnchor({
    tournamentId,
    matches: detail?.matches,
    selectedPhaseId,
    onSelectPhase: setSelectedPhaseId,
  });

  // L'App Router réutilise ce composant d'un paramètre à l'autre : passer de
  // `/tournois/1` à `/tournois/2` ne le remonte pas (`useTournamentLive` remet
  // son état à zéro pour la même raison). Une modale destructrice ne doit pas
  // survivre au changement de cible.
  useEffect(() => setDeleteDialogOpen(false), [tournamentId]);
  // Même précaution : lancer le tournoi qu'on croyait regarder serait pire
  // encore qu'un dialogue de suppression laissé ouvert sur la mauvaise cible.
  useEffect(() => setAdvanceDialogOpen(false), [tournamentId]);
  // L'image enregistrée depuis ce dialogue irait sinon habiller un autre tournoi.
  useEffect(() => setImageDialogOpen(false), [tournamentId]);
  useEffect(() => setIssueTarget(undefined), [tournamentId]);
  useEffect(() => setPlayerScoreMatchId(null), [tournamentId]);
  // Même précaution : une sanction ne doit pas se retrouver adressée à l'engagé
  // d'un autre tournoi parce que la page a changé de cible sous le dialogue.
  useEffect(() => setPenaltyTeamId(null), [tournamentId]);

  // Dernière phase courante observée. On ne resynchronise la sélection que
  // lorsqu'elle change RÉELLEMENT (une phase vient de démarrer) : comparer
  // directement à `selectedPhaseId` ramènerait l'affichage sur la phase en cours
  // à chaque clic, rendant impossible la consultation d'une phase terminée.
  //
  // `undefined` = **rien observé encore**, et ce troisième état n'est pas du
  // luxe : parti de `null`, le premier instantané ressemblait à un changement de
  // phase (`null` → la phase en cours) et emportait la sélection avec lui. Le
  // défaut ci-dessous le masquait tant qu'il était seul à écrire ; il ne l'est
  // plus depuis qu'une ancre `#match-[id]` peut avoir déjà choisi une phase.
  const lastCurrentPhaseId = useRef<number | null | undefined>(undefined);

  // Même précaution que les trois dialogues ci-dessus, et pour la même raison :
  // la page n'est pas remontée d'un tournoi à l'autre. Une phase appartient à
  // **son** tournoi — garder son identifiant laisserait `selectedPhase`
  // introuvable, donc `filteredMatches` non filtré, et la fiche empilerait
  // toutes les phases. Les deux repères partent ensemble : remettre le seul
  // `lastCurrentPhaseId` ferait croire à un démarrage de phase au premier
  // instantané du nouveau tournoi, ce qui écraserait la phase qu'une ancre
  // `#match-[id]` vient de choisir.
  useEffect(() => {
    setSelectedPhaseId(null);
    lastCurrentPhaseId.current = undefined;
  }, [tournamentId]);

  useEffect(() => {
    const phases = detail?.phases;
    if (!phases) return;

    const current = detail?.currentPhaseId ?? null;
    const phaseJustStarted =
      lastCurrentPhaseId.current !== undefined &&
      current !== null &&
      current !== lastCurrentPhaseId.current;
    lastCurrentPhaseId.current = current;

    // Mise à jour **fonctionnelle**, et ce n'est pas un détail de style : cet
    // effet n'est pas seul à écrire la phase sélectionnée. `useMatchAnchor`
    // l'écrit aussi, pour révéler la phase d'un match visé par une ancre, et il
    // est déclaré plus haut — ses effets passent donc avant celui-ci **dans le
    // même commit**, où `selectedPhaseId` vaut encore ce qu'il valait au rendu.
    // Lu directement, il valait `null` : ce défaut écrasait aussitôt la phase
    // que l'ancre venait de choisir, et le match restait introuvable. Le
    // paramètre `previous`, lui, porte la valeur écrite juste avant.
    setSelectedPhaseId((previous) => {
      if (previous === null) return defaultSelectedPhaseId(phases, current);
      if (phaseJustStarted) return current;
      return previous;
    });
  }, [detail?.phases, detail?.currentPhaseId]);

  // Logos des engagés pour toutes les vues du plateau (cartes de match, arbre,
  // classements) : construits une fois depuis les inscrites, qui sont les seules
  // à porter le logo — voir `lib/shared/entrant-logos.ts`. Mémorisés sur la
  // liste reçue, pour ne pas redessiner chaque carte à chaque rendu de la page.
  const entrantLogos = useMemo(
    () => buildEntrantLogoMap(detail?.registrations ?? []),
    [detail?.registrations],
  );
  // Têtes de série, pour l'ordre des matchs dans les sections d'une manche
  // (`lib/shared/match-sections.ts`). L'instantané porte dans `seed` la tête
  // de série réelle : colonne `seed` en ordre manuel ou d'inscription, rang de
  // classement (avant le lancement) ou figé au coup d'envoi (après) quand le
  // tournoi seede depuis le classement du site — jamais l'ordre d'arrivée.
  const entrantSeeds = useMemo(
    () => buildSeedMap(detail?.registrations ?? []),
    [detail?.registrations],
  );

  // Le match est lancé et le lecteur y est engagé : la modale offre la saisie
  // du score (`lib/shared/match-launch.ts`, même règle que le serveur).
  //
  // Mémorisées, et donc déclarées avant les retours anticipés : elles
  // descendent dans chaque `MatchRow` par `PlayerScoreProvider`, et deux
  // flèches neuves à chaque rendu changeraient la valeur du contexte à chaque
  // instantané — toutes les cartes, pourtant mémorisées, se redessineraient.
  // Leurs dépendances tiennent au lecteur et aux options du tournoi, pas au
  // plateau ni à l'horloge : avec la phase de lancement, `canPlayersReportScore`
  // ne rend `LAUNCHED` que sur une écriture ; sans elle, il le déduit aussi de
  // l'heure, mais le serveur écrit `launched_at` à l'entretien qui suit — le flux
  // apporte alors un nouvel objet de match, qui relance le calcul.
  const viewerMyTeamId = detail?.myTeamId ?? null;
  const viewerReportTeamIds = detail?.canCreateReportsForTeamIds;
  const viewerCanActForEntrant = detail?.canRegisterEntrant ?? false;
  const launchPhaseEnabled = detail?.card.launchPhase ?? false;
  const refereeSchedulingEnabled = detail?.card.refereeScheduling ?? false;
  /**
   * Le suivi est arrêté : ce qui est affiché ne bouge plus. On retire donc les
   * actions plutôt que de les laisser échouer une par une — une équipe qui
   * saisit son score en fin de manche n'a aucun moyen de deviner que son
   * plateau date de plusieurs minutes.
   */
  const frozen = fatal !== null;
  // Invitation à certifier Discord et BattleTag (`CERTIFICATION_PROMPT.md`).
  const certificationPromptRefused = useCallback(
    () => showError(mapError(CERTIFY_PROMPT_OTHER_ACCOUNT)),
    [showError, mapError],
  );
  const certificationPrompt = useCertificationPrompt(
    tournamentId,
    liveCertificationPrompt(detail, tournamentId),
    frozen,
    detail?.viewerUserId ?? null,
    certificationPromptRefused,
  );
  const canReportScore = useCallback(
    (match: BracketMatch): boolean =>
      !frozen &&
      viewerMyTeamId !== null &&
      (viewerReportTeamIds?.includes(viewerMyTeamId) ?? false) &&
      canPlayersReportScore(
        { ...match, launchPhase: launchPhaseEnabled, refereeScheduling: refereeSchedulingEnabled },
        Date.now(),
      ),
    [frozen, viewerMyTeamId, viewerReportTeamIds, launchPhaseEnabled, refereeSchedulingEnabled],
  );
  const canOpenPlayerScore = useCallback(
    (match: BracketMatch): boolean =>
      canOpenPlayerScoreDialog({
        match,
        myTeamId: viewerMyTeamId,
        canReportScore: canReportScore(match),
        canActForEntrant: viewerCanActForEntrant,
        frozen,
      }),
    [canReportScore, viewerMyTeamId, viewerCanActForEntrant, frozen],
  );

  const closePlayerScore = useCallback(() => setPlayerScoreMatchId(null), []);
  const notifyPlayerScoreSettled = useCallback(() => showSuccess(a("cardActions.playerScoreSettled")), [showSuccess, a]);
  const settledActions = useMemo(
    () => ({ close: closePlayerScore, notify: notifyPlayerScoreSettled }),
    [closePlayerScore, notifyPlayerScoreSettled],
  );
  useCloseSettledPlayerScore(detail?.matches, playerScoreMatchId, canOpenPlayerScore, playerScoreOwnSettle, settledActions);

  // Cartes du tour des matchs dont la saisie du score est ouverte : recalculées
  // quand le réglage ou le plateau changent, pas à chaque rendu de la fiche
  // (les dialogues reçoivent des références stables).
  const adminScorePlan = useMemo(
    () => matchMapPlan(detail?.mapRules, matchById(detail?.matches ?? [], selectedMatchForAdminId)),
    [detail?.mapRules, detail?.matches, selectedMatchForAdminId],
  );
  const playerScorePlan = useMemo(
    () => matchMapPlan(detail?.mapRules, matchById(detail?.matches ?? [], playerScoreMatchId)),
    [detail?.mapRules, detail?.matches, playerScoreMatchId],
  );

  // Échec définitif avant même d'avoir reçu quoi que ce soit : sans ce cas, la
  // page resterait sur « Chargement… » pour toujours — le seul état où il ne
  // reste que le F5, et où il ne sert à rien.
  if (fatal && !detail) {
    return <TournamentFatal fatal={fatal} />;
  }

  if (!detail) {
    // Le premier affichage attend l'ouverture du flux, qui apporte le plateau
    // et le contexte du lecteur d'un seul coup — ou, passé un délai sans rien,
    // la lecture REST de secours (`FIRST_SNAPSHOT_TIMEOUT_MS`).
    return <TournamentLoading retrying={retrying} />;
  }

  /**
   * Retour en arrière : le stade que le geste effacerait, ou le motif du refus.
   *
   * Décidé côté client par le module que le serveur applique lui-même
   * (`lib/shared/tournament-rollback.ts`) : le bouton ne s'arme donc jamais sur
   * un stade que la route refuserait, et le motif affiché est exactement celui
   * qu'elle rendrait. Deux lectures de la même règle, une seule implémentation.
   *
   * Un tournoi **terminé** y a droit comme un tournoi en cours : c'est même le
   * cas qui manquait le plus, l'erreur de finale étant la seule que `match-lock`
   * ne laisse plus corriger. Le geste le rouvrira, et le dialogue le dit.
   */
  const { rollbackPlan, rollbackRefusal, rollbackReady, rollbackMatches } = rollbackView(detail, frozen);

  // Vocabulaire de l'affichage : un tournoi individuel parle de joueurs, pas
  // d'équipes (`lib/shared/participants.ts`).
  const entrantType = toParticipantType(detail.card.participantType);


  const canAdminResolve = (match: BracketMatch): boolean => {
    if (frozen) return false;
    if (!detail?.isAdmin) return false;
    if (match.team1Id === null || match.team2Id === null) return false;
    return true;
  };

  // En multi-phases, l'abandon suit le format de la phase **en cours** — et non
  // celui du tournoi (« MULTI », qui n'a pas de notion d'abandon), ni celui
  // d'une phase terminée qu'on serait simplement en train de consulter.
  const forfeitFormat =
    detail.card.format === "MULTI"
      ? detail.phases?.find((p) => p.id === detail.currentPhaseId)?.format ?? detail.card.format
      : detail.card.format;

  const canForfeit = (teamId: number): boolean =>
    !frozen &&
    canForfeitTeam(
      {
        format: forfeitFormat,
        state: detail.card.state,
        isAdmin: detail.isAdmin,
        myTeamId: detail.myTeamId,
        canCreateReportsForTeamIds: detail.canCreateReportsForTeamIds,
        canActForEntrant: detail.canRegisterEntrant,
      },
      teamId,
    );

  // Abandon et retrait d'une pénalité : deux gestes qui ne se défont pas, donc
  // une confirmation — une modale et non `window.confirm`, comme leurs voisins
  // de la page (`ConfirmActionDialog`). Le geste lui-même ne part qu'au clic de
  // confirmation, et rend `true` s'il a abouti pour que la modale se ferme.
  const performForfeit = async (teamId: number, teamName: string, isMine: boolean) => {
    try {
      const response = await fetch(`/api/tournaments/${tournamentId}/forfeit`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ teamId }),
      });
      const payload = (await response.json()) as { error?: string };
      if (!response.ok) throw new Error(payload.error || "FORFEIT_FAILED");
      showSuccess(isMine ? a("forfeit.recorded") : a("forfeit.recordedFor", { name: teamName }));
      void refresh().then(() => focusRowAfterChange(teamId));
      return true;
    } catch (e) {
      showError(mapError((e as Error).message));
      return false;
    }
  };

  const forfeitTeam = (teamId: number, teamName: string) => {
    const isMine = detail?.myTeamId === teamId;
    setPendingConfirm(
      isMine
        ? {
            title: a("forfeit.self.title"),
            body: [a(`wording.${entrantType}.forfeitSelfConfirm`)],
            confirmLabel: a("forfeit.self.confirm"),
            pendingLabel: a("forfeit.self.pending"),
            run: () => performForfeit(teamId, teamName, true),
          }
        : {
            title: a("forfeit.other.title", { name: teamName }),
            body: [a(`forfeit.other.body.${entrantType}`), a("forfeit.other.singleRound")],
            confirmLabel: a("forfeit.other.confirm"),
            pendingLabel: a("forfeit.other.pending"),
            run: () => performForfeit(teamId, teamName, false),
          },
    );
  };

  // Annuler un abandon : administrateur strict (`canCancelForfeit`), et le
  // match perdu par forfait reste perdu — la modale le dit
  // (`docs/features/FORFEIT_CANCELLATION.md`).
  const canCancelForfeit = canCancelForfeits({
    canCancelForfeit: detail.canCancelForfeit,
    state: detail.card.state,
    frozen,
  });

  const performCancelForfeit = async (teamId: number, teamName: string) => {
    try {
      await requestForfeitCancellation(tournamentId, teamId);
      showSuccess(a(`forfeitCancel.success.${entrantType}`, { name: teamName }));
      // Relecture immédiate, flux ouvert ou non : l'auteur du geste n'attend pas
      // la diffusion, que la tranche et le budget de la salle peuvent retarder
      // jusqu'à une minute (bouton périmé, focus perdu).
      void refresh().then(() => focusRowAfterChange(teamId));
      return true;
    } catch (e) {
      showError(mapParticipantError((e as Error).message, entrantType));
      return false;
    }
  };

  const cancelForfeit = (teamId: number, teamName: string) => {
    setPendingConfirm({
      title: a("forfeitCancel.title", { name: teamName }),
      // En poules, l'abandon avait perdu d'un coup les matchs restants : ils se rouvrent.
      body: [a(`${forfeitFormat === "GROUPS" ? "forfeitCancel.groupsBody" : "forfeitCancel.body"}.${entrantType}`)],
      confirmLabel: a("forfeitCancel.confirm"),
      pendingLabel: a("forfeitCancel.pending"),
      // Le geste remet l'engagé en course : rien de destructeur à signaler en rouge.
      tone: "primary",
      run: () => performCancelForfeit(teamId, teamName),
    });
  };

  const performLiftPenalty = async (penalty: EndurancePenaltyRow) => {
    try {
      const response = await fetch(
        `/api/tournaments/${tournamentId}/penalties/${penalty.id}`,
        { method: "DELETE" },
      );
      const payload = (await response.json()) as { error?: string };
      if (!response.ok) throw new Error(payload.error || "PENALTY_LIFT_FAILED");
      showSuccess(a("penaltyLift.success", { name: penalty.teamName, points: penalty.points }));
      void refresh();
      return true;
    } catch (e) {
      showError(mapError((e as Error).message));
      return false;
    }
  };

  const liftPenalty = (penalty: EndurancePenaltyRow) => {
    setPendingConfirm({
      title: a("penaltyLift.title", { name: penalty.teamName }),
      body: [a("penaltyLift.body", { points: penalty.points })],
      confirmLabel: a("penaltyLift.confirm"),
      pendingLabel: a("penaltyLift.pending"),
      run: () => performLiftPenalty(penalty),
    });
  };

  // Ligne visée par le dialogue de pénalité, relue à chaque rendu depuis
  // l'instantané : c'est ce qui garde le « capital restant » du dialogue aligné
  // sur ce que le flux vient d'apporter.
  const penaltyStanding =
    penaltyTeamId === null
      ? null
      : detail.endurance?.standings.find((s) => s.teamId === penaltyTeamId) ?? null;

  // Inscription : confirmée d'abord (`_lib/registration-confirm.ts`), et le
  // bouton de la modale reste désactivé pendant l'envoi — un double appui ne
  // part donc qu'une fois.
  const performRegister = async () => {
    try {
      const response = await fetch(`/api/tournaments/${tournamentId}/register`, {
        method: "POST",
      });
      const payload = (await response.json()) as { error?: string };
      if (!response.ok) {
        // Refus faute des conditions d'utilisation : la modale d'acceptation
        // (mise en page racine) s'ouvre, le toast dit pourquoi. La confirmation
        // se ferme alors (`true`) : deux modales empilées se disputeraient le focus.
        if (payload.error === TERMS_ACCEPTANCE_REQUIRED) {
          showError(mapError(payload.error));
          // Après la fermeture de la confirmation, qui rend le focus en partant.
          window.setTimeout(() => window.dispatchEvent(new Event(TERMS_REQUIRED_EVENT)), 0);
          return true;
        }
        throw new Error(payload.error || "REGISTRATION_FAILED");
      }
      showSuccess(a("register.success"));
      void refresh();
      return true;
    } catch (e) {
      showError(mapError((e as Error).message));
      return false;
    }
  };

  const registerTeam = () => {
    const startAt =
      actionText.locale === "fr"
        ? formatLocalDateTime(detail.card.startAt)
        : pageDateTime(detail.card.startAt, actionText.locale, { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" });
    const confirm = registrationConfirmText(detail.card, startAt, actionText);
    setPendingConfirm({ ...confirm, tone: "primary", run: performRegister });
  };

  // Désinscription par le joueur, avant le coup d'envoi
  // (`docs/features/SELF_WITHDRAWAL.md`) : confirmée d'abord, comme
  // l'inscription ; le serveur rejoue fenêtre et droits sous verrou.
  const performWithdraw = async () => {
    try {
      const response = await fetch(`/api/tournaments/${tournamentId}/register`, {
        method: "DELETE",
      });
      const payload = (await response.json()) as { error?: string };
      if (!response.ok) throw new Error(payload.error || "WITHDRAWAL_FAILED");
      showSuccess(a("withdraw.success"));
      void refresh();
      return true;
    } catch (e) {
      showError(mapParticipantError((e as Error).message, entrantType));
      return false;
    }
  };

  const withdrawEntry = () => {
    setPendingConfirm({
      title: a(`withdraw.title.${entrantType}`, { name: detail.card.name }),
      // Inscriptions closes (la fenêtre court jusqu'au coup d'envoi) : la place
      // rendue ne se reprend plus, la modale le dit.
      body: [a(`${withdrawalBodyKey(detail.card.state)}.${entrantType}`)],
      confirmLabel: a("withdraw.confirm"),
      pendingLabel: a("withdraw.pending"),
      run: performWithdraw,
    });
  };

  const { isMulti, selectedPhase, contextLabel, filteredMatches, formatForBracket } = selectedPhaseView(
    detail,
    selectedPhaseId,
    text,
  );
  const visibleFormat = visibleRulesFormat(detail.card, selectedPhase);
  const { rankingMetaIsSelectedPhase, phaseViewKey, bracketOrder } = phaseBoardLayout(
    detail,
    isMulti,
    selectedPhase,
    formatForBracket,
  );
  const bracketLabel = (type: BracketType) => t(`page.bracketLabels.${type}`);
  // Résolu à chaque rendu depuis la liste fraîche : le dialogue de diffusion
  // travaille toujours sur l'état courant du match, et se ferme de lui-même si
  // le match disparaît (plateau régénéré).
  const matchForAdminScore = matchById(detail.matches, selectedMatchForAdminId);
  // Relu comme l'arbitrage, et refermé de lui-même dès que le match n'appelle
  // plus de geste du lecteur : l'adversaire vient de confirmer, l'arbitrage de
  // trancher — la modale ne reste pas ouverte sur un résultat acquis.
  const playerScoreCandidate = matchById(detail.matches, playerScoreMatchId);
  const matchForPlayerScore =
    playerScoreCandidate && canOpenPlayerScore(playerScoreCandidate) ? playerScoreCandidate : null;

  const matchForLive = matchById(detail.matches, matchForLiveId);
  const matchForSchedule = matchById(detail.matches, matchForScheduleId);
  const matchForReplay = matchById(detail.matches, matchForReplayId);

  const brackets = bracketOrder
    .map((b) => ({ type: b, matches: filteredMatches.filter((m) => m.bracket === b) }))
    .filter((b) => b.matches.length > 0);

  // Un tournoi clos sans le moindre match n'attend plus rien : il est parti sans
  // adversaires (moins de deux engagées au coup d'envoi, voir
  // docs/features/UNDERFILLED_TOURNAMENTS.md). Lui laisser le « pour l'instant »
  // d'un plateau encore à naître ferait espérer une suite qui ne viendra pas.
  const unplayedKey = detail.card.participantType === "SOLO" ? "page.unplayedSolo" : "page.unplayedTeam";
  const noMatchesLabel =
    detail.card.state === "FINISHED" && detail.matches.length === 0 ? t(unplayedKey) : t("page.noMatches");

  // Aperçu du plateau avant lancement, réservé au staff et au cast : le serveur
  // le laisse à `null` pour les autres, à qui le tirage ne doit rien révéler
  // d'avance, et pour un tournoi déjà lancé. Il s'affiche sur tout l'avant-course
  // (`isPreLaunchState`), inscriptions closes comprises.
  const previewBlock = detail.preview ? (
    // Aperçu du tirage : ses lignes (notes, plan de phases, manche) sont rédigées
    // en français par le serveur, dans l'instantané commun — le traduire
    // changerait le contrat du flux. Outil du staff, il reste français, annoncé
    // comme tel sous `/en`.
    <div className={styles.preview} lang={actionText.locale === "fr" ? undefined : "fr"}>
      {/* Outil du staff (têtes de série) : noms sobres, sans marche du podium. */}
      <PodiumTiersOff>
        <BracketPreview preview={detail.preview} canReorder={detail.isAdmin} />
      </PodiumTiersOff>
    </div>
  ) : null;

  // Classement d'une phase terminée, affiché sous son plateau quand on la
  // consulte — le même bloc pour les trois vues qui en ont un.
  const selectedPhaseStandings = finishedPhaseStandingRows(detail, isMulti, selectedPhase);
  const finishedPhaseStandings = selectedPhaseStandings ? (
    <PhaseStandingsBlock standings={selectedPhaseStandings} />
  ) : null;

  const rollbackReopenNote = detail.card.state === "FINISHED";

  // Plateau affiché : aperçu avant le coup d'envoi, vue du format, puis arbre.
  const renderBoard = () => {
    if (isPreLaunchState(detail.card.state)) {
      return (
        <>
          <p className={styles.empty}>
            {preLaunchBoardText(
              text,
              formatForBracket,
              detail.card.format,
              detail.seedingSource,
              randomDrawStatus({
                enabled: detail.card.randomSeeding,
                drawnAt: detail.card.randomSeedingDrawnAt,
                registrationCloseAt: detail.card.registrationCloseAt,
              }),
            )}
          </p>
          {previewBlock}
        </>
      );
    }
    if (formatForBracket === "SURVIVAL" && detail.survival && rankingMetaIsSelectedPhase) {
      return (
        <>
          <SurvivalView
            // Une vue par phase : la rangée de manches se rouvre sur la
            // dernière de la phase choisie, même à nombre de manches égal.
            key={phaseViewKey}
            survival={detail.survival}
            matches={filteredMatches}
            allTournamentMatches={detail.matches}
            myTeamId={detail.myTeamId}
            isFinished={detail.card.state === "FINISHED"}
            adminResolvable={canAdminResolve}
            onOpenAdminModal={openAdminScore}
            canForfeit={canForfeit}
            onForfeit={forfeitTeam}
            canCancelForfeit={canCancelForfeit}
            onCancelForfeit={cancelForfeit}
            emptyLabel={noMatchesLabel}
          />
          {/* Pas de `finishedPhaseStandings` ici, comme pour la vue suisse :
              la phase en cours ne se clôt qu'avec le tournoi, et la vue
              porte déjà son classement — il s'afficherait deux fois. */}
        </>
      );
    }
    if (formatForBracket === "SURVIVAL" && isMulti) {
      return (
        // Phase survie close d'un multi-phases : ses manches, et son
        // classement de phase dessous — jamais le classement de la phase en
        // cours, ni un arbre à élimination. Le barrage n'est connu que de la
        // phase en cours : les manches s'affichent sans marques de coupe.
        <>
          <SurvivalRounds
            key={phaseViewKey}
            matches={filteredMatches}
            allTournamentMatches={detail.matches}
            cutSchedule={null}
            adminResolvable={canAdminResolve}
            onOpenAdminModal={openAdminScore}
            emptyLabel={noMatchesLabel}
          />
          {finishedPhaseStandings}
        </>
      );
    }
    if (detail.card.format === "BG_SURVIE" && detail.endurance) {
      return (
        <EnduranceView
          endurance={detail.endurance}
          matches={detail.matches}
          isFinished={detail.card.state === "FINISHED"}
          myTeamId={detail.myTeamId}
          canForfeit={canForfeit}
          onForfeit={forfeitTeam}
          canCancelForfeit={canCancelForfeit}
          onCancelForfeit={cancelForfeit}
          // La sanction est un geste d'**arbitrage** : elle ne suit pas
          // `canForfeit`, qu'un capitaine porte aussi pour son propre
          // engagé. On ne se pénalise pas soi-même.
          canPenalize={!frozen && detail.isAdmin}
          onPenalize={(teamId) => setPenaltyTeamId(teamId)}
          onLiftPenalty={liftPenalty}
          adminResolvable={canAdminResolve}
          onOpenAdminModal={openAdminScore}
          emptyLabel={noMatchesLabel}
          // Le format du tournoi, pas « SURVIVAL » en dur : les deux modes
          // tombent aujourd'hui dans la même branche de `dependentMatches`,
          // mais un verrou de score se lirait faux le jour où ils
          // divergeraient.
          format={detail.card.format}
          // Aperçu de la manche suivante : un outil d'arbitrage, pour un
          // tournoi qui se joue. `isAdmin` vaut la permission
          // `tournaments` (administrateurs et arbitres).
          showNextRound={detail.isAdmin && detail.card.state === "RUNNING" && !frozen}
          qualificationFormat={detail.card.matchFormat}
        />
      );
    }
    if (formatForBracket === "SWISS" && detail.swiss && rankingMetaIsSelectedPhase) {
      return (
        // Tournoi suisse, ou phase suisse **en cours** d'un multi-phases :
        // le serveur ne charge le classement suisse que de celle-ci.
        <>
          <SwissView
            key={phaseViewKey}
            swiss={detail.swiss}
            matches={filteredMatches}
            allTournamentMatches={detail.matches}
            myTeamId={detail.myTeamId}
            isFinished={detail.card.state === "FINISHED"}
            adminResolvable={canAdminResolve}
            onOpenAdminModal={openAdminScore}
            canForfeit={canForfeit}
            onForfeit={forfeitTeam}
            canCancelForfeit={canCancelForfeit}
            onCancelForfeit={cancelForfeit}
            emptyLabel={noMatchesLabel}
          />
          {/* Pas de `finishedPhaseStandings` ici : la phase en cours ne
              se clôt qu'avec le tournoi (dernière phase), et la vue porte
              déjà son classement — il s'afficherait deux fois. */}
        </>
      );
    }
    if (formatForBracket === "SWISS") {
      return (
        // Phase suisse close d'un multi-phases : ses rondes, et son
        // classement de phase dessous. Jamais un arbre à élimination, qui
        // nommait ses rondes « Quart de finale 1…12 ».
        <>
          <SwissRounds
            key={phaseViewKey}
            matches={filteredMatches}
            allTournamentMatches={detail.matches}
            totalRounds={null}
            adminResolvable={canAdminResolve}
            onOpenAdminModal={openAdminScore}
            emptyLabel={noMatchesLabel}
          />
          {finishedPhaseStandings}
        </>
      );
    }
    if (formatForBracket === "GROUPS" && selectedPhase) {
      return (
        // En cours comme close : la vue rejoue le classement des matchs
        // affichés, elle n'attend aucune donnée propre à la phase en cours.
        <GroupStageView
          key={phaseViewKey}
          phase={selectedPhase}
          standings={detail.phaseStandings?.[selectedPhase.id] ?? NO_STANDINGS}
          matches={filteredMatches}
          allTournamentMatches={detail.matches}
          tournamentFormat={detail.card.matchFormat}
          myTeamId={detail.myTeamId}
          isCurrent={rankingMetaIsSelectedPhase}
          adminResolvable={canAdminResolve}
          onOpenAdminModal={openAdminScore}
          canForfeit={canForfeit}
          onForfeit={forfeitTeam}
          canCancelForfeit={canCancelForfeit}
          onCancelForfeit={cancelForfeit}
          emptyLabel={noMatchesLabel}
        />
      );
    }
    if (!filteredMatches.length) {
      return (
        <p className={styles.empty}>
          {noMatchesLabel}
        </p>
      );
    }
    return (
      <>
        {brackets.map(({ type, matches }) => (
          <div key={type} className={styles.bracket}>
            <BracketSections
              bracketType={type}
              bracketLabel={bracketLabel(type)}
              showBracketLabel={brackets.length > 1}
              matches={matches}
              allTournamentMatches={detail.matches}
              myTeamId={detail.myTeamId}
              adminResolvable={canAdminResolve}
              onOpenAdminModal={openAdminScore}
              format={formatForBracket}
            />
          </div>
        ))}
        {finishedPhaseStandings}
      </>
    );
  };

  return (
    <EntrantProvider
      participantType={detail.card.participantType}
      soloUserIds={detail.soloUserIds}
      logos={entrantLogos}
      seeds={entrantSeeds}
    >
      <MatchAnchorProvider
        targetMatchId={targetMatchId}
        highlightedMatchId={highlightedMatchId}
      >
      <MatchFormatProvider
        source={tournamentFormatSource(detail.card, detail.phases ?? null)}
        game={detail.card.game}
      >
      <LiveProvider
        canManage={detail.canManageLive}
        canSchedule={detail.isAdmin}
        refereeScheduling={detail.card.refereeScheduling}
        launchPhase={detail.card.launchPhase}
        openConfig={openMatchLive}
        openSchedule={openMatchSchedule}
        viewerUserId={detail.viewerUserId}
        myTeamId={detail.myTeamId}
        castBlock={detail.castBlock}
        openReplay={openMatchReplay}
        publicShare={published}
        canProd={detail.canProd && prodClaimOpen(detail.card.state)}
        canLeaveProd={detail.canLeaveProd}
        refereeNames={detail.refereeNames}
      >
      {/* Le bouton **par match** suit la règle de `frozen` : le plateau affiché
          ne bouge plus, et signaler « ce match » depuis une manche périmée
          désignerait la mauvaise. Celui de l'en-tête reste, lui, disponible —
          c'est justement quand le site décroche qu'il faut pouvoir joindre un
          arbitre. */}
      <IssueReportProvider
        canReport={isViewerEntrant(detail.myTeamId, detail.registrations) && !frozen}
        openReport={openIssueReport}
      >
      <PlayerScoreProvider
        canOpen={canOpenPlayerScore}
        canReportScore={canReportScore}
        open={openPlayerScore}
      >
      <RulesHelpFab format={visibleFormat} contextLabel={contextLabel} tournamentId={detail.card.id} />
      <MatchPageSection
        detail={detail}
        matchId={matchId}
        frozen={frozen}
        canAdminResolve={canAdminResolve}
        onOpenAdminModal={openAdminScore}
        status={<LiveIndicator isLive={isLive} tier={tier} cadenceMs={cadenceMs} fatal={fatal} />}
        streamLive={isLive}
      >
      <section className={`fade-in ${styles.sheet}`}>
        <TournamentHeader
          detail={detail}
          isLive={isLive}
          tier={tier}
          cadenceMs={cadenceMs}
          fatal={fatal}
          viewerMatch={viewerMatch}
          frozen={frozen}
          onRegister={registerTeam}
          onWithdraw={withdrawEntry}
          onReportIssue={() => openIssueReport(null)}
          onGuestRegister={() => setGhostRegistrationOpen(true)}
          onAdvance={() => setAdvanceDialogOpen(true)}
          onStaffMessage={() => setStaffMessageOpen(true)}
          onLiveSaved={() => void refresh()}
          onEditImage={() => setImageDialogOpen(true)}
          published={published}
        />

        {/* La frise complète l'en-tête : elle situe le tournoi sur son cycle de
            vie, ce qu'on cherche en arrivant — pas sous les inscrites et les
            contacts, où elle attendait en bas de page. */}
        <TournamentProgress detail={detail} />

        {/* Sous la frise et avant le plateau : c'est là que l'arbitrage lit
            ce qui attend une date, et qu'un engagé apprend pourquoi son match
            est « À planifier ». */}
        <MatchPlanningPanel
          detail={detail}
          onPlan={openMatchSchedule}
          onBulkDeadline={(count) =>
            setDeadlineTarget({
              kind: "tournament",
              tournamentId: detail.card.id,
              count,
              rounds: deadlineRounds(text, detail.matches, detail.phases ?? null),
            })
          }
          frozen={frozen}
        />

        <div className={`ds-block ${styles.board}`}>
          {isMulti && detail.phases && (
            <PhaseTimeline
              phases={detail.phases}
              selectedPhaseId={selectedPhaseId}
              currentPhaseId={detail.currentPhaseId}
              onSelect={setSelectedPhaseId}
            />
          )}

          <div className="ds-section-title green">
            <h2>{t(`page.boardTitles.${detail.card.format}`)}</h2>
          </div>

          {/* Tout l'avant-course, et pas seulement les inscriptions : un tournoi
              aux inscriptions closes (`UPCOMING`) n'a pas davantage de plateau,
              et c'est précisément le moment où le staff relit le tirage. Les
              formats à classement chargent leurs métadonnées dès la création
              (vides), si bien qu'une condition sur `REGISTRATION` seul faisait
              tomber la clôture dans leur vue — sans match ni aperçu. */}
          {renderBoard()}
        </div>

        <RegistrationsPanel
          detail={detail}
          canAct={!frozen}
          onChanged={() => void refresh()}
        />

        {/* Contacts Discord : sous la liste des engagés, dont il prolonge la
            lecture — on vient d'y voir qui joue, on y lit ensuite comment les
            joindre. Réservé au staff `tournaments` (`detail.isAdmin` porte cette
            permission, cf. `TournamentViewerContext`), la route le revérifiant
            de son côté. Affiché même quand le suivi du tournoi est en échec :
            c'est une lecture, elle n'écrit rien, et un incident est précisément
            le moment où joindre les engagés devient urgent.

            Il disparaît en revanche sur un tournoi **clos**
            (`tournamentGrantsContactAccess`) : le besoin de joindre un engagé
            naît du tournoi et s'éteint avec lui, et la route refuse de toute
            façon — un panneau qui ne rendrait qu'un toast n'a rien à faire là. */}
        {/* Cartes et bans (`ROUND_MAPS.md`) : réglables à tout moment par le staff, tours à venir compris. */}
        {detail.isAdmin && !frozen && <RoundMapsPanel detail={detail} />}

        {detail.isAdmin && tournamentGrantsContactAccess(detail.card.state) && (
          <EntrantContactsPanel tournamentId={detail.card.id} />
        )}

        {/* Zone de danger : les gestes qu'on ne défait pas, volontairement isolés
            en bas de page, loin des actions courantes. Retirés comme les autres
            quand le suivi est arrêté.

            Deux publics, et non un seul : le retour en arrière est un acte
            d'arbitrage (staff `tournaments`), la suppression définitive reste
            réservée aux administrateurs stricts (`canDelete`). La section
            s'ouvre donc au premier, chaque bloc gardant sa propre garde. */}
        {(detail.isAdmin || detail.canDelete) && !frozen && (
          <TournamentDangerZone
            detail={detail}
            rollbackPlan={rollbackPlan}
            rollbackReady={rollbackReady}
            rollbackRefusal={rollbackRefusal}
            rollbackReopenNote={rollbackReopenNote}
            onRollback={() => setRollbackDialogOpen(true)}
            onDelete={() => setDeleteDialogOpen(true)}
          />
        )}
      </section>
      </MatchPageSection>

      {matchForAdminScore && (
        <AdminScoreDialog
          key={matchForAdminScore.id}
          match={matchForAdminScore}
          proposals={detail.matchProposals}
          mapNames={adminScorePlan.mapNames}
          tiebreakMap={adminScorePlan.tiebreakMap}
          onClose={() => setSelectedMatchForAdminId(null)}
          onSubmitted={() => {
            setSelectedMatchForAdminId(null);
            void refresh();
          }}
        />
      )}

      {matchForPlayerScore && detail.myTeamId !== null && (
        <PlayerScoreDialog
          key={matchForPlayerScore.id}
          tournamentId={tournamentId}
          match={matchForPlayerScore}
          myTeamId={detail.myTeamId}
          canReportScore={canReportScore(matchForPlayerScore)}
          canForfeit={detail.canRegisterEntrant}
          proposals={detail.matchProposals}
          mapNames={playerScorePlan.mapNames}
          tiebreakMap={playerScorePlan.tiebreakMap}
          onClose={() => setPlayerScoreMatchId(null)}
          onSubmitted={() => void refresh()}
          onRefresh={refreshUnlessLive}
          onOwnSettle={markOwnSettle}
        />
      )}

      {matchForLive && (
        <MatchLiveDialog
          key={matchForLive.id}
          match={matchForLive}
          onClose={() => setMatchForLiveId(null)}
          onSaved={() => void refresh()}
          canSpeakForOrganisation={detail.isAdmin}
        />
      )}

      {matchForSchedule && (
        <MatchScheduleDialog
          key={matchForSchedule.id}
          match={matchForSchedule}
          tournamentStartAt={detail.card.startAt}
          tournamentFinished={detail.card.state === "FINISHED"}
          refereeScheduling={detail.card.refereeScheduling}
          launchPhase={detail.card.launchPhase}
          onClose={() => setMatchForScheduleId(null)}
          onSaved={() => void refresh()}
          onEditDeadline={() => {
            // La fenêtre d'horaire se rouvre à la fermeture de la date butoir : le focus y revient.
            setReopenScheduleId(matchForSchedule.id);
            setMatchForScheduleId(null);
            setDeadlineTarget({
              kind: "match",
              matchId: matchForSchedule.id,
              team1Name: matchForSchedule.team1Name,
              team2Name: matchForSchedule.team2Name,
              deadlineAt: matchForSchedule.scheduleDeadlineAt,
            });
          }}
        />
      )}

      {deadlineTarget && (
        <ScheduleDeadlineDialog
          target={deadlineTarget}
          matches={detail.matches}
          onClose={() => {
            setDeadlineTarget(null);
            if (reopenScheduleId !== null) setMatchForScheduleId(reopenScheduleId);
            setReopenScheduleId(null);
          }}
        />
      )}

      {matchForReplay && detail.canManageLive && (
        <MatchReplayDialog
          key={matchForReplay.id}
          match={matchForReplay}
          onClose={() => setMatchForReplayId(null)}
          onSaved={() => void refresh()}
        />
      )}

      {imageDialogOpen && detail.isAdmin && !frozen && (
        <TournamentImageDialog
          tournamentId={detail.card.id}
          image={detail.card.image}
          onClose={() => setImageDialogOpen(false)}
          onSaved={() => void refresh()}
        />
      )}

      {advanceDialogOpen && detail.isAdmin && !frozen && (
        <AdvanceTournamentDialog
          card={detail.card}
          onClose={() => setAdvanceDialogOpen(false)}
          onAdvanced={({ target, state, entrantCount }) => {
            setAdvanceDialogOpen(false);
            showSuccess(advanceSuccessText(actionText, target, state, entrantCount));
            void refresh();
          }}
        />
      )}

      {/* Le suivi arrêté retire les actions : une confirmation restée ouverte
          partirait sur un état que la page ne montre plus. */}
      {pendingConfirm !== null && !frozen && (
        <ConfirmActionDialog
          title={pendingConfirm.title}
          confirmLabel={pendingConfirm.confirmLabel}
          pendingLabel={pendingConfirm.pendingLabel}
          tone={pendingConfirm.tone}
          onClose={() => setPendingConfirm(null)}
          onConfirm={pendingConfirm.run}
        >
          {pendingConfirm.body.map((paragraph) => (
            <p key={paragraph}>{paragraph}</p>
          ))}
        </ConfirmActionDialog>
      )}

      {rollbackDialogOpen && rollbackReady !== null && (
        <RollbackRoundDialog
          tournamentId={tournamentId}
          stageLabel={rollbackStageText(actionText, rollbackReady, true)}
          stageKey={rollbackReady.stageKey}
          matches={rollbackMatches}
          tournamentFinished={detail.card.state === "FINISHED"}
          onClose={() => setRollbackDialogOpen(false)}
          onRolledBack={(label) => {
            setRollbackDialogOpen(false);
            showSuccess(a("rollback.success", { stage: label }));
            // Le flux pousse déjà la nouvelle version ; on relit tout de même,
            // pour que celui qui vient d'agir voie le plateau à la seconde
            // plutôt qu'à la fenêtre de son palier de fraîcheur.
            void refresh();
          }}
        />
      )}

      {deleteDialogOpen && detail.canDelete && !frozen && (
        <DeleteTournamentDialog
          tournamentId={tournamentId}
          tournamentName={detail.card.name}
          onClose={() => setDeleteDialogOpen(false)}
          onDeleted={(name) => {
            // On quitte sans attendre le flux : la salle finira par fermer les
            // connexions, mais celui qui vient de supprimer n'a rien à faire sur
            // la fiche d'un tournoi qui n'existe plus.
            showSuccess(a("deleteTournament.success", { name }));
            router.replace("/tournois");
          }}
        />
      )}

      {certificationPrompt.prompt && (
        <CertificationPromptDialog
          prompt={certificationPrompt.prompt}
          neverAgain={certificationPrompt.neverAgain}
          onNeverAgainChange={certificationPrompt.setNeverAgain}
          onClose={certificationPrompt.close}
        />
      )}

      {/*
        La cible est un **identifiant**, sa ligne se relit à chaque rendu depuis
        le flux : le dialogue annonce donc le capital du moment, et l'élimination
        quand la sanction y mène. Une ligne disparue (l'engagé vient de sortir)
        referme le dialogue plutôt que d'ouvrir sur des chiffres inventés.
      */}
      {penaltyStanding !== null && detail.isAdmin && !frozen && detail.endurance && (
        <EndurancePenaltyDialog
          tournamentId={tournamentId}
          teamId={penaltyStanding.teamId}
          teamName={penaltyStanding.teamName}
          currentPoints={penaltyStanding.points}
          round={detail.endurance.currentRound}
          onClose={() => setPenaltyTeamId(null)}
          onApplied={() => void refresh()}
        />
      )}

      {issueTarget !== undefined && (
        <IssueReportDialog
          tournamentId={tournamentId}
          match={issueTarget}
          onClose={() => setIssueTarget(undefined)}
        />
      )}

      {staffMessageOpen && detail.isAdmin && !frozen && (
        <StaffMessageDialog
          tournamentId={tournamentId}
          tournamentName={detail.card.name}
          onClose={() => setStaffMessageOpen(false)}
        />
      )}

      {ghostRegistrationOpen && (
        <GhostRegistrationDialog
          tournamentId={tournamentId}
          remainingSlots={remainingSlots(detail.card.maxTeams, detail.card.registeredTeams)}
          onClose={() => setGhostRegistrationOpen(false)}
          onRegistered={() => void refresh()}
        />
      )}
      </PlayerScoreProvider>
      </IssueReportProvider>
      </LiveProvider>
      </MatchFormatProvider>
      </MatchAnchorProvider>
    </EntrantProvider>
  );
}
