/**
 * Lecture SQL de ce que la résolution unique du format d'un match demande
 * (`lib/shared/match-format-resolution.ts`) : formats du tournoi, formats
 * propres de la phase, effectif qui situe sa finale.
 *
 * Toute requête qui a besoin du format **d'un match** passe par ici : lire les
 * seules colonnes de `bg_tournaments` rendrait le format du tournoi à une phase
 * qui a le sien.
 */
import type { PoolConnection, RowDataPacket } from "mysql2/promise";
import { parseMatchFormat, type MatchFormat } from "@/lib/shared/match-format";
import {
  phaseFormatsFromRow,
  resolveMatchFormat,
  type MatchFormatSource,
  type MatchSlot,
  type PhaseFormatColumns,
  type PhaseFormatSource,
} from "@/lib/shared/match-format-resolution";
import type { PhaseFormat, TournamentFormat } from "@/lib/shared/types";

/** Colonnes de `bg_tournaments` d'où se lisent les formats du tournoi (`format` à part). */
export const TOURNAMENT_FORMAT_COLUMNS = [
  "match_format_type",
  "match_format_value",
  "match_format_max_maps",
  "match_format_draws",
  "endurance_playoff_format_type",
  "endurance_playoff_format_value",
] as const;

/** Colonnes de `bg_tournament_phases` d'où se lisent les formats d'une phase. */
export const PHASE_FORMAT_COLUMNS = [
  "match_format_type",
  "match_format_value",
  "match_format_max_maps",
  "match_format_draws",
  "final_format_type",
  "final_format_value",
] as const;

type TournamentFormatRow = Partial<Record<(typeof TOURNAMENT_FORMAT_COLUMNS)[number], unknown>>;

function tournamentFormats(row: TournamentFormatRow): {
  matchFormat: MatchFormat | null;
  endurancePlayoffFormat: MatchFormat | null;
} {
  return {
    matchFormat: parseMatchFormat(
      row.match_format_type ?? null,
      row.match_format_value ?? null,
      row.match_format_max_maps ?? null,
      row.match_format_draws ?? null,
    ),
    endurancePlayoffFormat: parseMatchFormat(
      row.endurance_playoff_format_type ?? null,
      row.endurance_playoff_format_value ?? null,
    ),
  };
}

type PhaseSourceRow = RowDataPacket & PhaseFormatColumns & { id: number; format: PhaseFormat; entrants: number | null };

/** Phases d'un tournoi (ou la seule `phaseId`), réduites à ce que lit la résolution. */
export async function loadPhaseFormatSources(
  connection: PoolConnection,
  tournamentId: number,
  phaseId?: number,
): Promise<PhaseFormatSource[]> {
  const [rows] = await connection.execute<PhaseSourceRow[]>(
    `SELECT id, format, entrants, ${PHASE_FORMAT_COLUMNS.join(", ")}
       FROM bg_tournament_phases
      WHERE tournament_id = ?${phaseId === undefined ? "" : " AND id = ?"}`,
    phaseId === undefined ? [tournamentId] : [tournamentId, phaseId],
  );
  return rows.map((row) => ({
    id: Number(row.id),
    format: row.format,
    entrants: row.entrants === null || row.entrants === undefined ? null : Number(row.entrants),
    ...phaseFormatsFromRow(row),
  }));
}

/** Ligne d'un match jointe à son tournoi et à sa phase ({@link joinedMatchFormatSql}). */
export type JoinedMatchFormatRow = TournamentFormatRow & {
  phase_format?: PhaseFormat | null;
  phase_entrants?: number | null;
  phase_match_format_type?: unknown;
  phase_match_format_value?: unknown;
  phase_match_format_max_maps?: unknown;
  phase_match_format_draws?: unknown;
  phase_final_format_type?: unknown;
  phase_final_format_value?: unknown;
};

/**
 * Colonnes à sélectionner pour {@link joinedMatchFormat}, sur une requête qui
 * joint la phase (`LEFT JOIN bg_tournament_phases <phase> ON <phase>.id = m.phase_id`,
 * clé primaire : une ligne au plus).
 */
export function joinedMatchFormatSql(tournament: string, phase: string): string {
  return [
    ...TOURNAMENT_FORMAT_COLUMNS.map((column) => `${tournament}.${column}`),
    `${phase}.format AS phase_format`,
    `${phase}.entrants AS phase_entrants`,
    ...PHASE_FORMAT_COLUMNS.map((column) => `${phase}.${column} AS phase_${column}`),
  ].join(", ");
}

/** Ce que la résolution lit d'une ligne jointe, pour le seul match de cette ligne. */
export function joinedFormatSource(
  row: JoinedMatchFormatRow,
  tournamentFormat: TournamentFormat,
  phaseId: number,
): MatchFormatSource & { phases: PhaseFormatSource[] | null } {
  const phases = row.phase_format
    ? [
        {
          id: phaseId,
          format: row.phase_format,
          entrants: row.phase_entrants === null || row.phase_entrants === undefined ? null : Number(row.phase_entrants),
          ...phaseFormatsFromRow({
            match_format_type: row.phase_match_format_type,
            match_format_value: row.phase_match_format_value,
            match_format_max_maps: row.phase_match_format_max_maps,
            match_format_draws: row.phase_match_format_draws,
            final_format_type: row.phase_final_format_type,
            final_format_value: row.phase_final_format_value,
          }),
        },
      ]
    : null;
  return { format: tournamentFormat, ...tournamentFormats(row), phases };
}

/**
 * Format du match d'une ligne jointe. Hors phase (`phaseId` 0), c'est le format
 * du tournoi : les lecteurs de cette jointure (bilans, bandeau, durée d'un match
 * au planning) l'ont toujours lu ainsi, arbre final de BlueGenji Survie compris.
 */
export function joinedMatchFormat(
  row: JoinedMatchFormatRow,
  slot: MatchSlot,
): MatchFormat | null {
  const inPhase = slot.phaseId > 0 && Boolean(row.phase_format);
  if (!inPhase) return tournamentFormats(row).matchFormat;
  return resolveMatchFormat(joinedFormatSource(row, "MULTI", slot.phaseId), slot);
}
