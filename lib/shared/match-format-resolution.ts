/**
 * **La** résolution du format d'un match (phase, tableau, round), partagée par
 * le serveur et l'interface (`docs/features/GROUP_STAGE.md` § Formats de match).
 *
 * Trois réglages se superposent, du plus précis au plus général :
 *
 * 1. le barrage de poule, toujours en FT1 ;
 * 2. dans un tournoi multi-phases, le format de la **finale** puis celui de la
 *    **phase** du match ;
 * 3. le format du tournoi (`tournamentMatchFormat`, qui sait aussi l'arbre final
 *    de « BlueGenji Survie »).
 *
 * Aucun appelant ne lit `tournamentMatchFormat` directement : une copie qui ne
 * connaîtrait que le numéro de round se verrait en 400 sur un formulaire qui
 * s'annonce valide.
 *
 * Module pur : aucune dépendance base de données.
 */
import { nextPowerOfTwo } from "./bracket-seeds";
import { tournamentMatchFormat } from "./bg-survie/rounds";
import { parseMatchFormat, withoutDraws, type MatchFormat } from "./match-format";
import type { PhaseFormat, TournamentFormat } from "./types";

/** Tableau des barrages de poule (`bg_matches.bracket`). */
export const GROUP_TIEBREAK_BRACKET = "GROUP_TIEBREAK";

/** Un barrage de poule se joue toujours en une map gagnante. */
export const GROUP_TIEBREAK_FORMAT: MatchFormat = Object.freeze({ type: "FT", value: 1 }) as MatchFormat;

/** Place d'un match dans le tournoi. `phaseId` vaut 0 hors multi-phases. */
export type MatchSlot = { phaseId: number; bracket: string; roundNumber: number };

/** Ce que la résolution lit d'une phase. */
export type PhaseFormatSource = {
  id: number;
  format: PhaseFormat;
  matchFormat?: MatchFormat | null;
  finalFormat?: MatchFormat | null;
  /**
   * Effectif de la phase : il donne le round de la finale d'une élimination
   * simple. `null` tant que la phase n'est pas lancée — aucun match n'existe
   * alors, sauf pour un écran qui annonce le plan et le renseigne lui-même.
   */
  entrants?: number | null;
};

export type MatchFormatSource = {
  format: TournamentFormat;
  matchFormat: MatchFormat | null;
  endurancePlayoffFormat: MatchFormat | null;
  phases?: readonly PhaseFormatSource[] | null;
};

/** Round de la finale d'une élimination simple à `entrants` engagés (`null` si inconnu). */
export function singleFinalRound(entrants: number | null | undefined): number | null {
  if (!entrants || entrants < 2) return null;
  return Math.round(Math.log2(nextPowerOfTwo(entrants)));
}

/** Ce match est-il **la** finale de sa phase ? Jamais la petite finale. */
export function isPhaseFinal(phase: PhaseFormatSource, slot: MatchSlot): boolean {
  if (phase.format === "DOUBLE") return slot.bracket === "GRAND";
  if (phase.format !== "SINGLE" || slot.bracket !== "UPPER") return false;
  return slot.roundNumber === singleFinalRound(phase.entrants);
}

/**
 * Format d'une phase hors finale : le sien, sinon celui du tournoi. Les égalités
 * ne vivent que dans une phase de poules qui a **son** format : un arbre ne sait
 * pas qui faire avancer, et la suisse d'un multi-phases ne les a jamais ouvertes.
 */
export function phaseMatchFormat(
  phase: Pick<PhaseFormatSource, "format" | "matchFormat">,
  tournamentFormat: MatchFormat | null,
): MatchFormat | null {
  if (!phase.matchFormat) return withoutDraws(tournamentFormat);
  return phase.format === "GROUPS" ? phase.matchFormat : withoutDraws(phase.matchFormat);
}

/**
 * Format applicable à un match. `slot` à `null` : l'écran parle du tournoi et
 * non d'une rencontre — c'est le format du tournoi (de la qualification en
 * « BlueGenji Survie ») qui est rendu.
 */
export function resolveMatchFormat(source: MatchFormatSource, slot: MatchSlot | null): MatchFormat | null {
  if (slot?.bracket === GROUP_TIEBREAK_BRACKET) return GROUP_TIEBREAK_FORMAT;
  if (slot && source.format === "MULTI") {
    const phase = source.phases?.find((item) => item.id === slot.phaseId);
    if (phase) {
      if (phase.finalFormat && isPhaseFinal(phase, slot)) return withoutDraws(phase.finalFormat);
      return phaseMatchFormat(phase, source.matchFormat);
    }
  }
  return tournamentMatchFormat(
    source.format,
    source.matchFormat,
    source.endurancePlayoffFormat,
    slot ? slot.roundNumber : null,
  );
}

/** Colonnes d'une phase d'où se lisent ses deux formats. */
export type PhaseFormatColumns = {
  match_format_type?: unknown;
  match_format_value?: unknown;
  match_format_max_maps?: unknown;
  match_format_draws?: unknown;
  final_format_type?: unknown;
  final_format_value?: unknown;
};

/** Colonnes SQL → formats propres d'une phase : une seule lecture. */
export function phaseFormatsFromRow(row: PhaseFormatColumns): {
  matchFormat: MatchFormat | null;
  finalFormat: MatchFormat | null;
} {
  return {
    matchFormat: parseMatchFormat(
      row.match_format_type ?? null,
      row.match_format_value ?? null,
      row.match_format_max_maps ?? null,
      row.match_format_draws ?? null,
    ),
    finalFormat: parseMatchFormat(row.final_format_type ?? null, row.final_format_value ?? null),
  };
}
