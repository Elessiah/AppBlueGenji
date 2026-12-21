/**
 * De quoi résoudre le format de chaque match (`resolveMatchFormat`), phases et
 * effectifs prévus compris. À part de `./round-plan`, que seule la fenêtre
 * « Cartes et bans » charge.
 *
 * Module pur : aucune dépendance base de données.
 */
import type { MatchFormatSource } from "./match-format-resolution";
import { resolvePhaseQualifiers } from "./phase-qualifiers";
import type { RoundPlanInput, TiebreakTournament } from "./round-plan";
import type { PhaseConfig } from "./tournament-phases";

/** Ce qu'il faut d'une phase pour prévoir son effectif. */
type ProjectablePhase = PhaseConfig & { entrants?: number | null; qualifiers?: number | null };

/**
 * Phases dans l'ordre, chacune avec son effectif : celui figé à son lancement,
 * sinon celui que lui laissera la précédente. C'est lui qui situe la finale d'un
 * arbre pas encore tiré, donc le format qu'elle jouera (`singleFinalRound`).
 */
export function phasesWithEntrants<T extends ProjectablePhase>(
  phases: readonly T[],
  entrants: number,
): (T & { entrants: number })[] {
  const ordered = [...phases].sort((a, b) => a.position - b.position);
  let current = entrants;
  return ordered.map((phase, index) => {
    const phaseEntrants = phase.entrants ?? current;
    current = phase.qualifiers ?? resolvePhaseQualifiers(phaseEntrants, phase, index === ordered.length - 1);
    return { ...phase, entrants: phaseEntrants };
  });
}

/** Effectif de départ retenu pour un plan : la capacité avant le coup d'envoi, les inscrites ensuite. */
export function plannedEntrants(input: Pick<RoundPlanInput, "state" | "maxTeams" | "registeredTeams">): number {
  const started = input.state === "RUNNING" || input.state === "FINISHED";
  return started ? input.registeredTeams : Math.max(input.registeredTeams, input.maxTeams);
}

/** Ce que {@link tournamentFormatSource} lit d'une carte de tournoi. */
type FormatSourceCard = Omit<MatchFormatSource, "phases"> &
  Pick<RoundPlanInput, "state" | "maxTeams" | "registeredTeams">;

/**
 * Source de la résolution du format pour un tournoi servi (instantané, fiche) :
 * la carte et ses phases, effectif prévu compris. Sans lui, la finale d'une
 * phase pas encore lancée s'annoncerait au format des demi-finales.
 */
export function tournamentFormatSource<T extends ProjectablePhase & { id: number }>(
  card: FormatSourceCard,
  phases: readonly T[] | null,
): TiebreakTournament {
  return {
    format: card.format,
    matchFormat: card.matchFormat,
    endurancePlayoffFormat: card.endurancePlayoffFormat,
    phases: phases === null ? null : phasesWithEntrants(phases, plannedEntrants(card)),
  };
}
