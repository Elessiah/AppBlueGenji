"use client";

import { BusyButton } from "@/components/ui/busy-button";
import { BusyLabel } from "@/components/ui/busy-label";
import { useTournamentPageText } from "@/components/i18n/tournament-page-text";
import { shownMatchScore } from "@/lib/shared/map-points";
import { useShownEntrantName } from "./EntrantName";
import { matchFormatDescriptionText, matchFormatText } from "@/lib/shared/tournament-page-text";
import type { TournamentDialogsText } from "@/lib/shared/tournament-actions-text";
import { FormEvent, useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { Pill } from "@/components/cyber";
import type { BracketMatch, MatchProposalMaps, MatchScoreReport, TournamentGame } from "@/lib/shared/types";
import { useBackdropDismiss } from "@/lib/shared/hooks/useBackdropDismiss";
import { useDialogBehavior } from "@/lib/shared/hooks/useDialogBehavior";
import { isMatchDoubleForfeit, isMatchDrawn, isMatchPlayed } from "@/lib/shared/match-outcome";
import { forfeitMapCount, type MatchFormat } from "@/lib/shared/match-format";
import { useMatchLaunchPhase } from "@/lib/shared/hooks/useMatchLaunchPhase";
import { SCORE_ENTRY_CLOSED_PHASES } from "@/lib/shared/match-launch";
import { useScoreForm } from "../_hooks/useScoreForm";
import { useProposalMaps } from "../_hooks/useProposalMaps";
import { useLiveControls } from "../_lib/live-context";
import {
  forfeitParties,
  pendingScoreProposal,
  type ScoreFormBlocker,
  scoreCorrectionNeedsConfirmation,
  singlePendingReport,
  storedResultSignature,
} from "../_lib/score-form";
import { ConfirmActionDialog } from "@/components/ui/confirm-action-dialog";
import { useGroupMatchKind, useMatchFormat } from "../_lib/match-format-context";
import { MapScoreList, mapFieldIds } from "./MapScoreList";
import { MapResultList } from "./MapResultList";
import mapStyles from "./MatchMapDetails.module.css";
import {
  isMapTouched,
  mapFieldKey,
  trimTrailingBlankMaps,
  type MapListViolation,
  type MatchMapInput,
} from "@/lib/shared/match-maps";
import { adminProposalText, mapViolationText, scoreBlockerText, scoreOpponentsText, useDialogsText } from "../_lib/dialogs-text";
import { useFieldErrors } from "@/lib/shared/hooks/useFieldErrors";
import styles from "./ScoreDialog.module.css";

/**
 * Phrase d'aide du forfait, selon ce qui est désigné : les deux engagées, une
 * seule, ou personne encore — et, dans ce dernier cas, sans parler de scores
 * « ignorés » quand aucun ne peut être saisi (match pas encore lancé).
 */
function forfeitHint(text: TournamentDialogsText, input: {
  team1: string;
  team2: string;
  doubleForfeit: boolean;
  /** Match de poule : le double forfait s'y paie en points ; barrage : il n'en déplace aucun. */
  groupMatch: "POOL" | "TIEBREAK" | null;
  forfeiting: { out: string; through: string } | null;
  forfeitMaps: number;
  scoreEntryClosed: boolean;
}): string {
  const { team1, team2, forfeiting, forfeitMaps } = input;
  const { t } = text;
  if (input.doubleForfeit) {
    if (input.groupMatch === "TIEBREAK") return t("score.admin.forfeit.doubleTiebreak", { team1, team2 });
    if (input.groupMatch === "POOL") return t("score.admin.forfeit.doubleGroups", { team1, team2, maps: forfeitMaps });
    return t("score.admin.forfeit.double", { team1, team2 });
  }
  if (forfeiting) {
    return t("score.admin.forfeit.single", { out: forfeiting.out, through: forfeiting.through, maps: forfeitMaps });
  }
  return t(input.scoreEntryClosed ? "score.admin.forfeit.questionClosed" : "score.admin.forfeit.question", { maps: forfeitMaps });
}

interface AdminScoreDialogProps {
  /** Match **résolu à chaque rendu** depuis la liste rafraîchie par le flux. */
  match: BracketMatch;
  /** Détail des propositions en attente (contexte du lecteur, `MAP_SCORES.md`). */
  proposals?: MatchProposalMaps[];
  /** Nom des cartes fixées du match (`matchMapNames`) : « Map 1 : Ilios ». */
  mapNames?: ReadonlyArray<string | null>;
  /** Map de départage du tour (play-offs à format défini), `null` sans réglage. */
  tiebreakMap?: string | null;
  onClose: () => void;
  onSubmitted: () => void;
}

const NO_PROPOSALS: MatchProposalMaps[] = [];

/** Résultat déjà enregistré, en une phrase — ou `null` s'il n'y en a pas. */
function storedResultLabel(text: TournamentDialogsText, match: BracketMatch, team1: string, team2: string): string | null {
  const { t } = text;
  if (isMatchDoubleForfeit(match)) return t("score.admin.stored.doubleForfeit", { team1, team2 });
  if (match.forfeitTeamId !== null) {
    const forfeiting = match.forfeitTeamId === match.team1Id ? team1 : team2;
    const beneficiary = match.forfeitTeamId === match.team1Id ? team2 : team1;
    // Forfait **noté** par « Enregistrer » sur un match non tranché (report
    // suspendu) : personne ne l'emporte encore.
    if (!isMatchPlayed(match)) return t("score.admin.stored.forfeitUndecided", { forfeiting });
    return t("score.admin.stored.forfeit", { forfeiting, beneficiary });
  }
  if (match.team1Score === null && match.team2Score === null) return null;

  // Match sur une carte : le score de la carte, comme l'arbre (`shownMatchScore`).
  const shown = shownMatchScore(match);
  const score = `${shown.team1 ?? 0} – ${shown.team2 ?? 0}`;
  // Un nul est un résultat, pas une saisie en attente : le dire « non tranché »
  // enverrait l'arbitrage chercher un vainqueur qu'il n'y a pas.
  if (isMatchDrawn(match)) return t("score.admin.stored.draw", { score });
  if (match.winnerTeamId === null) return t("score.admin.stored.undecided", { score });

  const winner = match.winnerTeamId === match.team1Id ? team1 : team2;
  return t("score.admin.stored.decided", { score, winner });
}

/**
 * Édition d'un score par l'arbitrage (permission `tournaments`).
 *
 * Deux actions, volontairement distinctes — c'est la différence entre les deux
 * routes serveur, et elle n'était lisible ni sur « OK » ni sur « ✓ Gagnant » :
 *
 * · **Enregistrer** note l'avancement d'une rencontre en cours. Le match ne se
 *   tranche pas, le plateau ne bouge pas, seul le plafond du format est
 *   contrôlé. Refusé sur un match déjà tranché : cette route n'écrit que les
 *   scores, elle laisserait le vainqueur et la qualifiée sur l'ancien résultat.
 * · **Valider le résultat** désigne la gagnante et propage dans le plateau. Elle
 *   exige un score complet au sens du format (3 manches en BO5).
 *
 * Ces deux-là sont les seules choses toujours visibles, avec le score. Le geste
 * courant est « je saisis, je valide » : le rappel de format ne s'affiche que
 * s'il y en a un, le résultat déjà en base que s'il ne se lit pas dans les
 * champs, et le forfait — rare — reste replié derrière un lien.
 *
 * Comportement modal complet via `useDialogBehavior` : `Échap`, piège à focus,
 * arrière-plan figé, focus rendu au déclencheur à la fermeture.
 */
/** Lignes de maps adressables par `useFieldErrors` — au-delà de tout plafond. */
const MAP_FIELD_ID_SLOTS = 32;

/**
 * Table des `id` de champs de maps (32 lignes × 3 champs), calculée une fois au
 * chargement du module : elle ne dépend de rien, et le dialogue la reconstruisait
 * à chaque rendu — chaque frappe, chaque trame du flux.
 */
const ADMIN_MAP_FIELD_IDS = mapFieldIds("admin-score", MAP_FIELD_ID_SLOTS);

/**
 * Infobulle d'un bouton, dans l'ordre de la phrase sous les boutons : détail
 * en lecture, map refusée (sauf sur une ligne vierge ajoutée — même silence),
 * puis blocage du score.
 */
function buttonTitleFor(text: TournamentDialogsText, input: {
  awaitingDetail: boolean;
  onBlankRow: boolean;
  mapRefusal: MapListViolation | null;
  blocker: ScoreFormBlocker | null | undefined;
  idle: string;
  format: MatchFormat | null;
  game: TournamentGame | null | undefined;
  /** Points de la carte refusée, format Duel / Arcade (`null` = éteint). */
  pointTarget: number | null;
}): string {
  if (input.awaitingDetail) return text.t("score.admin.awaitingDetail");
  if (input.mapRefusal && input.onBlankRow) return input.idle;
  if (input.mapRefusal) return mapViolationText(text, input.mapRefusal, input.format, input.game, input.pointTarget);
  return input.blocker ? scoreBlockerText(text, input.blocker, input.format) : input.idle;
}

/** La raison affichée sous les boutons, une seule, dans l'ordre de l'infobulle. */
function visibleBlocker(text: TournamentDialogsText, input: {
  awaitingDetail: boolean;
  /** Le refus des maps désigne une ligne vierge, qu'on vient d'ajouter. */
  blankMaps: boolean;
  mapRefusal: MapListViolation | null;
  blocker: ScoreFormBlocker | null;
  format: MatchFormat | null;
  game: TournamentGame | null | undefined;
  pointTarget: number | null;
}): string | null {
  if (input.awaitingDetail) return text.t("score.admin.awaitingDetail");
  // Une ligne vierge n'appelle pas encore de reproche.
  if (input.blankMaps) return null;
  if (input.mapRefusal) return mapViolationText(text, input.mapRefusal, input.format, input.game, input.pointTarget);
  return input.blocker ? scoreBlockerText(text, input.blocker, input.format) : null;
}

/**
 * Une proposition d'engagée telle que l'arbitre la vérifie : score, puis maps et
 * codes de replay. Litige (les deux) ou report seul suspendu (`SCORE_DISPUTE_LOCK.md`).
 */
function ProposalSection({ text, report, by, team1, team2, points }: Readonly<{
  text: TournamentDialogsText;
  report: MatchScoreReport;
  by: string;
  /** Points par carte (Duel / Arcade) : chaque carte dit son N quand le tour en règle une à une. */
  points?: Pick<BracketMatch, "mapPointTarget" | "mapPointTargets">;
  team1: string;
  team2: string;
}>) {
  return (
    <section aria-label={text.t("score.admin.proposalOf", { name: by })}>
      <p className={mapStyles.proposalTitle}>
        {text.t("score.admin.proposalTitle", { name: by, score1: report.team1Score, score2: report.team2Score })}
      </p>
      {report.maps.length > 0 && (
        <MapResultList
          maps={report.maps}
          team1Name={team1}
          team2Name={team2}
          label={text.t("score.admin.proposalMaps", { name: by })}
          pointTarget={points?.mapPointTarget ?? null}
          pointTargets={points?.mapPointTargets ?? null}
        />
      )}
    </section>
  );
}

type PendingReport = { report: MatchScoreReport; by: string; other: string };

/** Les champs de maps disent-ils déjà la proposition (codes et scores) ? */
function formHoldsReport(maps: ReadonlyArray<MatchMapInput>, report: MatchScoreReport): boolean {
  const key = (rows: ReadonlyArray<MatchMapInput>) =>
    JSON.stringify(rows.map(({ replayCode, team1Score, team2Score }) => [replayCode, team1Score, team2Score]));
  return key(trimTrailingBlankMaps(maps)) === key(report.maps);
}

/**
 * Proposition seule sur laquelle le formulaire ne s'ouvre pas — l'arbitrage y a
 * déjà noté un avancement (`pendingScoreProposal` est alors nul) : elle reste
 * lisible et reprenable, et « Enregistrer » la suspend
 * (`SCORE_DISPUTE_LOCK.md` § Arbitre et report seul).
 */
function pendingReportFor(match: BracketMatch, team1: string, team2: string): PendingReport | null {
  if (pendingScoreProposal(match) !== null) return null;
  const single = singlePendingReport(match);
  if (!single) return null;
  const [by, other] = single.proposedBy === "team1" ? [team1, team2] : [team2, team1];
  return { report: single.report, by, other };
}

/**
 * La proposition en attente, que la saisie de l'arbitre ne montre plus :
 * l'arbitre qui rouvre le match voit ce que l'engagée a déclaré (score, maps,
 * codes de replay), peut le reprendre, et sait avant d'« Enregistrer » que ce
 * geste en suspend la validation.
 */
function PendingReportPanel({ text, pending, team1, team2, paused, loading, adopted, submitting, onAdopt }: Readonly<{
  text: TournamentDialogsText;
  pending: PendingReport;
  team1: string;
  team2: string;
  paused: boolean;
  /** Détail map par map de la proposition encore en lecture (`detailPending` de `useProposalMaps`). */
  loading: boolean;
  /** Les champs portent déjà cette proposition : « Reprendre » ne changerait rien. */
  adopted: boolean;
  submitting: boolean;
  /** Gardé par l'appelant sur l'état synchrone (`form.isBusy()`), seul juste avant le rendu. */
  onAdopt: () => void;
}>) {
  return (
    <div className={mapStyles.proposals}>
      <ProposalSection text={text} report={pending.report} by={pending.by} team1={team1} team2={team2} />
      {pending.report.maps.length === 0 && (
        <p className={styles.formatHint}>
          {text.t(loading ? "score.admin.awaitingDetail" : "score.admin.proposalWithoutMaps")}
        </p>
      )}
      {/* NOSONAR S6772 — le bouton est en `display: block`, il passe à la ligne */}
      {pending.report.maps.length > 0 && !adopted && (
        <BusyButton
          busy={submitting}
          type="button"
          className={styles.conflictAction}
          onClick={onAdopt}
        >
          {text.t("score.admin.adoptProposal", { name: pending.by })}
        </BusyButton>
      )}
      {!paused && (
        <p className={styles.formatHint}>
          {text.t("score.admin.saveWillPause", { author: pending.by, other: pending.other })}
        </p>
      )}
    </div>
  );
}

/**
 * Bandeau d'une saisie dépassée : résultat enregistré par un tiers, ou format
 * de la manche changé (`rulesConflict`) — « Reprendre » repart du match à jour.
 */
function ScoreConflictNotice({
  text,
  form,
}: Readonly<{
  text: TournamentDialogsText;
  form: Pick<ReturnType<typeof useScoreForm>, "conflict" | "rulesConflict" | "adoptStoredResult" | "submitting" | "isBusy">;
}>) {
  if (!form.conflict && !form.rulesConflict) return null;
  return (
    <div className={styles.conflict} role="alert">
      {/* Les deux à la fois : chacun dit sa raison, aucun ne masque l'autre. */}
      {form.conflict && <p className={styles.conflictText}>{text.t("score.admin.conflict")}</p>}
      {form.rulesConflict && <p className={styles.conflictText}>{text.t("score.admin.rulesChanged")}</p>}
      {/* NOSONAR S6772 — le bouton est en `display: block`, il passe à la ligne */}
      <BusyButton
        busy={form.submitting}
        type="button"
        className={styles.conflictAction}
        onClick={() => {
          if (!form.isBusy()) form.adoptStoredResult();
        }}
      >
        {text.t("score.admin.adoptStored")}
      </BusyButton>
    </div>
  );
}

export function AdminScoreDialog({
  match: liveMatch,
  proposals = NO_PROPOSALS,
  mapNames,
  tiebreakMap = null,
  onClose,
  onSubmitted,
}: Readonly<AdminScoreDialogProps>) {
  const pageText = useTournamentPageText();
  const text = useDialogsText();
  const { t } = text;
  // Propositions complétées de leur détail map par map : l'arbitre s'ouvre sur
  // les maps de la proposition unique, et voit celles des deux en désaccord.
  const { match, detailPending } = useProposalMaps(liveMatch, proposals);
  // Aucun score avant le lancement, arbitrage compris (`isScoreEntryOpen`) :
  // la phase suit l'horloge, si bien que le dialogue ouvert sur un match « en
  // attente de départ » s'ouvre de lui-même à l'heure dite.
  const { refereeScheduling, launchPhase: launchPhaseEnabled } = useLiveControls();
  const launchPhase = useMatchLaunchPhase({ ...match, refereeScheduling, launchPhase: launchPhaseEnabled });
  const scoreEntryClosed = SCORE_ENTRY_CLOSED_PHASES.includes(launchPhase);
  // Déclaré avant le formulaire : un refus de map s'y rattache à son champ.
  // Les `id` couvrent tout plafond de lignes possible (`mapListLimit`).
  const mapFieldErrors = useFieldErrors<string>({}, ADMIN_MAP_FIELD_IDS);
  const form = useScoreForm(match, {
    scoreEntryClosed,
    onMapRefusal: (field, message) => mapFieldErrors.flag(mapFieldKey(field.index, field.field), message),
    onMapsReset: () => mapFieldErrors.clear(),
  });
  const matchFormat = useMatchFormat(match);
  const groupMatch = useGroupMatchKind(match);
  // Infobulle d'un bouton : une map refusée passe avant le score, puisque
  // c'est elle que le clic désignera (`mapsRefused`).
  // Détail de la proposition encore en lecture : il va pré-remplir les maps,
  // l'arbitre ne doit pas les ressaisir. Les boutons de score attendent qu'il
  // arrive.
  const awaitingDetail =
    detailPending &&
    !form.maps.some(isMapTouched) &&
    form.forfeitTeamId === undefined &&
    !form.doubleForfeit;
  const buttonTitle = (
    mapRefusal: MapListViolation | null,
    blocker: ScoreFormBlocker | null | undefined,
    idle: string,
  ): string =>
    buttonTitleFor(text, {
      awaitingDetail,
      onBlankRow: form.mapsRefused.onBlankRow,
      mapRefusal,
      blocker,
      idle,
      format: matchFormat,
      game: form.game,
      pointTarget: form.mapsRefused.pointTarget,
    });
  // `locked` pendant l'envoi : Échap ne doit pas refermer une modale en train
  // d'écrire.
  const dialogRef = useDialogBehavior({ open: true, onClose, locked: form.submitting });
  const backdrop = useBackdropDismiss(onClose, form.submitting);
  const [forfeitOpen, setForfeitOpen] = useState(false);

  // Noms nettoyés comme sur la carte du match (`useShownEntrantName`).
  const team1 = useShownEntrantName(match.team1Id, match.team1Name) || t("score.team", { side: 1 });
  const team2 = useShownEntrantName(match.team2Id, match.team2Name) || t("score.team", { side: 2 });
  // Score qu'emporte le vainqueur d'un forfait : celui du format, 1 en saisie
  // libre — la même valeur que celle écrite en base par la route.
  const forfeitMaps = forfeitMapCount(matchFormat);
  const forfeitTeamId = form.forfeitTeamId;
  const doubleForfeit = form.doubleForfeit;
  // Un forfait, simple ou double, remplace le score saisi.
  const anyForfeit = forfeitTeamId !== undefined || doubleForfeit;
  const forfeiting = forfeitParties(forfeitTeamId, match.team1Id, team1, team2);
  // Un forfait déjà posé ne se cache pas derrière un lien : il commande la
  // rencontre, et le replier laisserait croire à un match encore à jouer.
  // Avant le lancement, le forfait est le seul geste possible : il s'offre
  // déplié plutôt que derrière un lien.
  const showForfeit = forfeitOpen || anyForfeit || scoreEntryClosed;

  // Proposition seule sur laquelle le formulaire ne s'ouvre pas — l'arbitrage
  // y a déjà noté un avancement (`pendingScoreProposal` est alors nul) : elle
  // reste lisible et reprenable, et « Enregistrer » la suspend
  // (`SCORE_DISPUTE_LOCK.md` § Arbitre et report seul).
  const pendingReport = pendingReportFor(match, team1, team2);
  // Libellé du résultat enregistré, calculé une fois par rendu : le rappel sous
  // les champs et la confirmation d'une correction le lisent tous deux.
  const storedLabel = storedResultLabel(text, match, team1, team2);
  // Ce qui est en base ne se rappelle que s'il ne se lit pas déjà dans les
  // champs : un match tranché (les champs ne disent pas qui a gagné), une
  // saisie en cours qui recouvre l'ancienne valeur, ou un report suspendu —
  // les champs y portent la saisie d'un arbitre, pas la proposition affichée.
  const stored =
    match.winnerTeamId !== null ||
    isMatchDrawn(match) ||
    isMatchDoubleForfeit(match) ||
    form.dirty ||
    pendingReport !== null
      ? storedLabel
      : null;
  // Avant le lancement, la raison est déjà dite en tête du dialogue : la
  // répéter sous les boutons doublerait la même phrase.
  const rawBlocker = form.decision.resolveBlocker ?? form.decision.saveBlocker;
  const blocker = rawBlocker === "NOT_IN_LAUNCH" ? null : rawBlocker;
  // Phrase visible, dans l'ordre de l'infobulle : détail en lecture, puis map
  // refusée (une fois une map renseignée), puis blocage du score.
  const mapRefusal = form.mapsRefused.resolve ?? form.mapsRefused.save;
  const blockerText = visibleBlocker(text, {
    awaitingDetail,
    blankMaps: mapRefusal !== null && form.mapsRefused.onBlankRow,
    mapRefusal: form.maps.some(isMapTouched) ? mapRefusal : null,
    blocker,
    format: matchFormat,
    game: form.game,
    pointTarget: form.mapsRefused.pointTarget,
  });
  // Score proposé par une engagée et jamais confirmé par l'autre — une équipe
  // fantôme ne confirme jamais. Les champs s'ouvrent dessus : il reste à le
  // vérifier puis à le valider, sans le recopier.
  const proposal = pendingScoreProposal(match);
  const proposalNotice = adminProposalText(text, proposal, team1, team2, form.dirty);
  const forfeitToggleLabel = showForfeit ? t("score.cancel") : t("score.admin.forfeit.open");

  // Correction d'un match déjà tranché : l'écriture attend la confirmation
  // (`scoreCorrectionNeedsConfirmation`), le premier résultat part directement.
  const [confirmingCorrection, setConfirmingCorrection] = useState<"save" | "resolve" | null>(null);
  // Un autre arbitre écrit pendant qu'on lit la confirmation : l'avertissement
  // de conflit s'affiche dans le dialogue de score, que la confirmation
  // recouvre. On la referme à **chaque** changement du résultat stocké (et non
  // au seul passage de `form.conflict` à vrai, qui ne bouge plus s'il l'était
  // déjà) pour que la nouvelle valeur soit lue avant tout envoi.
  const storedSignature = storedResultSignature(match);
  useEffect(() => {
    setConfirmingCorrection(null);
  }, [storedSignature]);
  // De même quand le format de la manche change sous une saisie gardée : la
  // confirmation masquerait l'avis, et l'envoi serait refusé sans explication.
  useEffect(() => {
    if (form.rulesConflict) setConfirmingCorrection(null);
  }, [form.rulesConflict]);

  const perform = async (action: "save" | "resolve"): Promise<boolean> => {
    const ok = await form.submit(action);
    if (ok) {
      onSubmitted();
      onClose();
    }
    return ok;
  };

  const run = async (action: "save" | "resolve") => {
    // Une map refusée se désigne avant la confirmation de correction : la
    // modale de confirmation piégerait sinon le focus loin du champ fautif.
    if (form.refuseMapsBefore(action)) return;
    if (scoreCorrectionNeedsConfirmation(match)) {
      setConfirmingCorrection(action);
      return;
    }
    await perform(action);
  };

  // Soumission du formulaire (bouton « Valider le résultat ») : `Entrée` ne la
  // déclenche **pas** depuis un champ de map, que `MapScoreList` retient —
  // corriger un code puis valider d'un même geste trancherait le match sans
  // relecture. Valider reste un clic (ou `Entrée` sur le bouton lui-même).
  // Boutons jamais `disabled` natifs : un refus suivi d'un rafraîchissement
  // (`PROPOSAL_STALE`) peut changer l'état sous le bouton focalisé, et le focus
  // tomberait sur <body> dans la modale. `aria-disabled` + gardes ici.
  const saveBlocked = (!form.decision.canSave && !form.mapsRefused.save) || awaitingDetail;
  const resolveBlocked = (!form.decision.canResolve && !form.mapsRefused.resolve) || awaitingDetail;
  const onSubmitForm = (event: FormEvent) => {
    event.preventDefault();
    if (!resolveBlocked && !form.isBusy()) void run("resolve");
  };

  const toggleForfeit = (teamId: number | null) => {
    if (teamId === null || form.isBusy()) return;
    form.setForfeitTeamId(forfeitTeamId === teamId ? undefined : teamId);
  };

  const closeForfeit = () => {
    form.setForfeitTeamId();
    form.setDoubleForfeit(false);
  };

  return createPortal(
    <div /* NOSONAR S6819 — voile de modale, sans équivalent natif */
      className={styles.backdrop}
      role="presentation"
      {...backdrop}
    >
      <div /* NOSONAR S6819 — modale portée dans body (useDialogBehavior) : `<dialog>` changerait couche, Échap et ::backdrop */
        ref={dialogRef}
        className={styles.dialog}
        role="dialog"
        aria-modal="true"
        aria-labelledby="admin-score-title"
        tabIndex={-1}
      >
        <form onSubmit={onSubmitForm}>
          <div className={styles.head}>
            <div className={styles.headText}>
              <h3 id="admin-score-title" className={styles.title}>
                {t("score.admin.title")}
              </h3>
              <p className={styles.opponents}>
                {scoreOpponentsText(text, match, team1, team2)}
              </p>
            </div>
            {/* Le format n'apparaît que s'il en existe un : « Score libre —
                aucune limite » occupait une ligne pour ne rien apprendre. */}
            {matchFormat && <Pill variant="blue">{matchFormatText(pageText, matchFormat)}</Pill>}
          </div>

          {/* `<output>` (région d'état native) : le résultat enregistré peut changer sous les yeux
              du lecteur (le flux apporte la saisie d'un autre arbitre), et le
              changement doit s'entendre autant qu'il se voit. */}
          {stored && (
            <output className={`${styles.stored} ${styles.notice}`}>
              {stored}
            </output>
          )}

          {/* `<output>` : une région d'état native, que la phase peut changer
              sous les yeux du lecteur (l'heure de départ arrive). */}
          {scoreEntryClosed && (
            <output className={`${styles.stored} ${styles.notice}`}>
              {launchPhase === "TO_PLAN" ? t("score.admin.closedToPlan") : t("score.admin.closedWaiting")}
            </output>
          )}

          {proposalNotice && (
            <output className={`${styles.stored} ${styles.notice}`}>
              {proposalNotice}
            </output>
          )}

          {/* Proposition pré-remplie, intacte : « Enregistrer » reste permis et
              suspend sa validation — dit avant le clic (la saisie modifiée le
              dit dans l'avis même, `proposalDirty`). */}
          {proposal && !form.dirty && (
            <p className={styles.formatHint}>
              {t("score.admin.saveWillPause", {
                author: proposal.proposedBy === "team1" ? team1 : team2,
                other: proposal.proposedBy === "team1" ? team2 : team1,
              })}
            </p>
          )}

          {/* Suspendue par un « Enregistrer » d'arbitrage (`SCORE_DISPUTE_LOCK.md`) :
              un avis à part, car la saisie de l'arbitre qui l'a posée efface
              l'avis de proposition (`pendingScoreProposal`). */}
          {match.scoreAutoValidationPaused && !isMatchPlayed(match) && (
            <output className={`${styles.stored} ${styles.notice}`}>
              {t("score.admin.autoValidationPaused")}
            </output>
          )}

          {/* La proposition en attente, que la saisie de l'arbitre ne montre
              plus : l'arbitre qui rouvre le match voit ce que l'engagée a
              déclaré (score, maps, codes de replay), peut le reprendre, et sait
              avant d'« Enregistrer » que ce geste en suspend la validation. */}
          {pendingReport && (
            <PendingReportPanel
              text={text}
              pending={pendingReport}
              team1={team1}
              team2={team2}
              paused={match.scoreAutoValidationPaused}
              loading={detailPending}
              adopted={form.forfeitTeamId === undefined && !form.doubleForfeit && formHoldsReport(form.maps, pendingReport.report)}
              submitting={form.submitting}
              onAdopt={() => {
                if (form.isBusy()) return;
                setForfeitOpen(false);
                form.adoptReport(pendingReport.report);
              }}
            />
          )}

          {/* Désaccord : le détail des deux propositions, codes de replay
              compris — c'est ce que l'arbitre vérifie, et le formulaire ne
              s'ouvre sur aucune des deux (`pendingScoreProposal`). */}
          {!isMatchPlayed(match) && match.team1Report && match.team2Report && (
            <div className={mapStyles.proposals}>
              {[
                { report: match.team1Report, by: team1 },
                { report: match.team2Report, by: team2 },
              ].map(({ report, by }) => (
                <ProposalSection key={by} text={text} report={report} by={by} team1={team1} team2={team2} points={match} />
              ))}
              {/* Seule la validation lève le verrou des engagées (`SCORE_DISPUTE_LOCK.md`) :
                  « Enregistrer » garde les deux propositions, donc le litige. */}
              <p className={styles.formatHint}>{t("score.admin.disputeNotice")}</p>
            </div>
          )}

          <ScoreConflictNotice text={text} form={form} />

          {/* La règle chiffrée sous les champs plutôt qu'en `title` de la
              pastille : une infobulle sur un `<span>` ne s'atteint ni au clavier
              ni au doigt, et c'est la seule chose qui borne la saisie. */}
          {matchFormat && (
            <p className={styles.formatHint}>{matchFormatDescriptionText(pageText, matchFormat)}</p>
          )}

          {/* Détail map par map (`MAP_SCORES.md`) : seule saisie du score, qui
              s'en dérive. Le code de replay y est facultatif pour l'arbitrage
              (replay perdu) : la map s'affiche alors « Pas de code de replay ». */}
          {!anyForfeit && !scoreEntryClosed && (
            <MapScoreList
              idPrefix="admin-score"
              maps={form.maps}
              onChange={form.setMaps}
              format={matchFormat}
              game={form.game}
              team1Name={team1}
              team2Name={team2}
              team1Id={match.team1Id}
              team2Id={match.team2Id}
              replayCodeOptional
              mapNames={mapNames}
              tiebreakMap={tiebreakMap}
              pointTarget={match.mapPointTarget ?? null}
              pointTargets={match.mapPointTargets ?? null}
              disabled={form.submitting}
              fieldErrors={mapFieldErrors}
            />
          )}

          <div className={styles.forfeitZone}>
            {/* Dépliage en bonne et due forme : le bouton reste en place et
                porte `aria-expanded`. Un bouton qui s'efface au profit du
                panneau annonçait « replié » puis disparaissait, sans jamais
                signaler l'ouverture. Il sert aussi d'annulation, ce qui évite un
                troisième bouton dans la rangée. Avant le lancement, le
                panneau est toujours ouvert : seul « Annuler le forfait » garde
                un sens. */}
            {(!scoreEntryClosed || anyForfeit) && (
            <BusyButton
              busy={form.submitting}
              type="button"
              className={styles.link}
              onClick={() => {
                if (form.isBusy()) return;
                if (showForfeit) closeForfeit();
                setForfeitOpen(!showForfeit);
              }}
              aria-expanded={showForfeit}
              aria-controls="admin-score-forfeit"
            >
              {/* « Annuler le forfait » n'a de sens qu'une fois une équipe
                  désignée : panneau ouvert et vide, il n'y a que le panneau à
                  refermer. */}
              {anyForfeit ? t("score.admin.forfeit.cancel") : forfeitToggleLabel}
            </BusyButton>
            )}

            {showForfeit && (
              <div id="admin-score-forfeit" className={styles.forfeitPanel}>
                {/* Le forfait n'est pas une rencontre blanche : il se compte
                    au score plein du format (FT3 → 3-0), et c'est ce chiffre
                    qu'il faut annoncer avant le clic — il entre au bilan de
                    maps comme au capital d'endurance d'un Tournoi annuel.
                    Le geste ne porte que sur **cette** manche : retirer une
                    équipe de tout le reste du tournoi se fait depuis son
                    classement, pas d'ici. */}
                {/* Le double forfait annonce ses conséquences avant le clic :
                    personne ne gagne, et dans un tableau la place laissée vide
                    fait passer l'adversaire suivant par exemption — un effet
                    qui descend l'arbre, et qu'on ne découvre pas après coup. */}
                <p id="admin-score-forfeit-hint" className={styles.forfeitHint}>
                  {forfeitHint(text, {
                    team1,
                    team2,
                    doubleForfeit,
                    groupMatch,
                    forfeiting,
                    forfeitMaps,
                    scoreEntryClosed,
                  })}
                </p>
                <div className={styles.forfeitRow}>
                  <BusyButton
                    busy={form.submitting}
                    blocked={match.team1Id === null}
                    type="button"
                    className={styles.forfeit}
                    aria-pressed={forfeitTeamId === match.team1Id}
                    aria-describedby="admin-score-forfeit-hint"
                    onClick={() => toggleForfeit(match.team1Id)}
                  >
                    {team1}
                  </BusyButton>
                  <BusyButton
                    busy={form.submitting}
                    blocked={match.team2Id === null}
                    type="button"
                    className={styles.forfeit}
                    aria-pressed={forfeitTeamId === match.team2Id}
                    aria-describedby="admin-score-forfeit-hint"
                    onClick={() => toggleForfeit(match.team2Id)}
                  >
                    {team2}
                  </BusyButton>
                  <BusyButton
                    busy={form.submitting}
                    blocked={match.team1Id === null || match.team2Id === null}
                    type="button"
                    className={`${styles.forfeit} ${styles.forfeitBoth}`}
                    aria-pressed={doubleForfeit}
                    aria-describedby="admin-score-forfeit-hint"
                    onClick={() => {
                      if (!form.isBusy() && match.team1Id !== null && match.team2Id !== null) form.setDoubleForfeit(!doubleForfeit);
                    }}
                  >
                    {t("score.admin.forfeit.both")}
                  </BusyButton>
                </div>
              </div>
            )}
          </div>

          {/* Une seule raison affichée : celle qui bloque l'action décisive, ou
              à défaut celle de l'enregistrement. Les empiler ferait répéter deux
              fois la même phrase dans le cas courant. */}
          {blockerText && <output className={`${styles.blocker} ${styles.notice}`}>{blockerText}</output>}

          <div className={styles.actions}>
            {/* Trois poids, trois rôles : quitter est un lien, l'enregistrement
                intermédiaire est secondaire, valider est l'action attendue. */}
            {/* Pendant l'envoi, `aria-disabled` et non `disabled` : le bouton
                pressé garde le focus, qui tomberait sinon sur <body>, derrière
                la modale, le temps d'un refus. Son libellé reste, suivi de
                « … » : un nom réduit à « … » ne dirait plus rien. */}
            <BusyButton
              busy={form.submitting}
              type="button"
              className={`${styles.link} ${styles.close}`}
              onClick={() => {
                if (!form.isBusy()) onClose();
              }}
            >
              {t("score.close")}
            </BusyButton>
            <BusyButton
              busy={form.submitting}
              blocked={saveBlocked}
              type="button"
              className="btn ghost"
              onClick={() => {
                if (!form.isBusy() && !saveBlocked) void run("save");
              }}
              title={buttonTitle(form.mapsRefused.save, form.decision.saveBlocker, t("score.admin.saveTitle"))}
            >
              <BusyLabel busy={form.submitting} idle={t("score.admin.save")} pending={`${t("score.admin.save")}…`} />
            </BusyButton>
            <BusyButton
              busy={form.submitting}
              blocked={resolveBlocked}
              type="submit"
              className="btn"
              title={buttonTitle(form.mapsRefused.resolve, form.decision.resolveBlocker, t("score.admin.resolveTitle"))}
            >
              <BusyLabel busy={form.submitting} idle={t("score.admin.resolve")} pending={`${t("score.admin.resolve")}…`} />
            </BusyButton>
            {/* Le libellé d'un bouton focalisé qui change n'est pas annoncé :
                l'envoi se dit ici, comme dans `ConfirmActionDialog`. */}
            <output className="sr-only" aria-live="polite">
              {form.submitting ? t("score.sending") : ""}
            </output>
          </div>
        </form>
      </div>
      {confirmingCorrection !== null && (
        <ConfirmActionDialog
          title={t("score.admin.correction.title")}
          confirmLabel={t("score.admin.correction.confirm")}
          pendingLabel={t("score.admin.correction.pending")}
          onClose={() => setConfirmingCorrection(null)}
          onConfirm={() => perform(confirmingCorrection)}
        >
          {storedLabel !== null && <p>{storedLabel}</p>}
          <p>{t("score.admin.correction.replaced")}</p>
          <p>{t("score.admin.correction.consequences")}</p>
        </ConfirmActionDialog>
      )}
    </div>,
    document.body,
  );
}
