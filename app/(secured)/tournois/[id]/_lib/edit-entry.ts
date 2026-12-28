import { formatLocalDateTime } from "@/lib/shared/dates";
import {
  editWindowFor,
  type EditLockReason,
} from "@/lib/shared/tournament-edit";
import { refereeSchedulingToggledMessage } from "@/lib/shared/match-planning";
import { requiresRefereeScheduling } from "@/lib/shared/tournament-phases";
import { canToggleLiveTournamentOption } from "@/lib/shared/tournament-state";
import type { TournamentCard } from "@/lib/shared/types";
import type { TournamentFormText } from "@/lib/shared/tournament-actions-text";
import { INTL_LOCALE } from "@/lib/shared/locales";

/**
 * Le bouton « Modifier » n'est affiché que s'il mène quelque part : au staff
 * `tournaments`, sur un tournoi que la fenêtre laisse encore ouvrir **ou** dont
 * la planification des matchs par l'arbitrage reste réglable — c'est-à-dire
 * jusqu'à la clôture, tournoi en cours compris. Pas de bouton grisé : un
 * tournoi terminé n'en montre aucun.
 */
export function canShowEditButton(
  card: TournamentCard,
  hasTournamentPermission: boolean,
  now: number = Date.now(),
): boolean {
  if (!hasTournamentPermission) return false;
  return editWindowFor(card, now) !== "LOCKED" || canToggleLiveTournamentOption(card.state);
}

/** Un tournoi terminé : plus rien ne se règle, planification comprise. */
export const FINISHED_EDIT_NOTICE = "Le tournoi est terminé : il n'est plus modifiable.";

/**
 * Phrase affichée **une fois** en tête du formulaire, plutôt que répétée sur
 * chaque champ désactivé.
 */
export function editLockNotice(
  reason: EditLockReason,
  startVisibilityAt: string,
): string | null {
  if (reason === null) return null;
  if (reason === "STARTED") {
    return "Le tournoi est en cours : seules la planification des matchs par l'arbitrage et les salons vocaux d'équipe restent modifiables.";
  }
  return `Le tournoi est visible depuis le ${formatLocalDateTime(startVisibilityAt)} — le format du tournoi, le jeu et les réglages ne sont plus modifiables, sauf le format des matchs et les points par carte.`;
}

/** Ce que l'enregistrement de la planification a produit, tel que la route le rend. */
export type PlanningSaveResult = { changed: boolean; movedToPlanning: number };

/**
 * Confirmation après « Enregistrer les modifications ». Elle ne dit « modifié »
 * que si quelque chose l'a été : sur un tournoi lancé, le formulaire n'envoie
 * que la planification, et la renvoyer inchangée n'écrit rien.
 *
 * @param fieldsSent  des champs de la fenêtre d'édition sont partis ;
 * @param planning    résultat de la bascule, `null` si elle n'a pas été envoyée.
 */
export function editSavedMessage(
  fieldsSent: boolean,
  planning: PlanningSaveResult | null,
  planningEnabled: boolean,
): string {
  const planningChanged = planning?.changed === true;
  if (!fieldsSent && !planningChanged) return "Aucune modification à enregistrer.";
  if (!planningChanged) return "Tournoi modifié.";
  const toggled = refereeSchedulingToggledMessage(planningEnabled, planning.movedToPlanning);
  return fieldsSent ? `Tournoi modifié. ${toggled}` : toggled;
}

/**
 * Explication du verrou d'édition (`editLockNotice`), dans la langue du texte —
 * le français reste celui d'`editLockNotice`, date comprise.
 */
export function editLockNoticeText(
  text: TournamentFormText,
  reason: EditLockReason,
  startVisibilityAt: string,
): string | null {
  if (text.locale === "fr") return editLockNotice(reason, startVisibilityAt);
  if (reason === null) return null;
  if (reason === "STARTED") return text.t("edit.lockStarted");
  // Formateur local plutôt que `pageDateTime` : celui-ci tirerait le JSON de
  // la fiche dans le paquet de l'édition. Sur 24 h, comme le reste du site.
  const date = new Date(startVisibilityAt).toLocaleString(INTL_LOCALE[text.locale], {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });
  return text.t("edit.lockVisible", { date });
}

/** Confirmation d'un enregistrement (`editSavedMessage`), dans la langue du texte. */
export function editSavedText(
  text: TournamentFormText,
  fieldsSent: boolean,
  planning: PlanningSaveResult | null,
  planningEnabled: boolean,
): string {
  const { t } = text;
  const planningChanged = planning?.changed === true;
  if (!fieldsSent && !planningChanged) return t("edit.savedNone");
  if (!planningChanged) return t("edit.saved");
  let toggled = t("edit.planningDisabled");
  if (planningEnabled) {
    toggled = planning.movedToPlanning > 0 ? t("edit.planningEnabledMoved", { count: planning.movedToPlanning }) : t("edit.planningEnabled");
  }
  return fieldsSent ? t("edit.savedWithPlanning", { planning: toggled }) : toggled;
}

/**
 * La planification part-elle **avant** les champs ? Oui dès que le plan a des
 * poules : la route d'édition les refuserait option éteinte. On ne se fie pas à
 * la valeur lue à l'ouverture, qu'un arbitre a pu changer depuis la fiche — la
 * case étant verrouillée, l'enregistrement resterait refusé jusqu'au
 * rechargement. La bascule est idempotente.
 */
export function planningGoesFirst(
  values: Parameters<typeof requiresRefereeScheduling>[0],
  fieldsSent: boolean,
  planningEditable: boolean,
): boolean {
  return fieldsSent && planningEditable && requiresRefereeScheduling(values);
}

/**
 * Envoie les champs après une planification allumée d'abord
 * (`docs/features/GROUP_STAGE.md` § Refus). Refusée, elle dit son propre motif
 * et les champs ne partent pas : leur refus demanderait d'activer une option
 * déjà cochée. Enregistrée, elle est confirmée (`onPlanningKept`) même si les
 * champs sont refusés ensuite.
 */
export async function saveFieldsAfterPlanning(
  planning: PromiseSettledResult<PlanningSaveResult> | null,
  saveFields: () => Promise<void>,
  onPlanningKept: (planning: PlanningSaveResult) => void,
): Promise<void> {
  if (planning?.status === "rejected") throw planning.reason;
  try {
    await saveFields();
  } catch (error) {
    if (planning?.value.changed) onPlanningKept(planning.value);
    throw error;
  }
}
