import type { PoolConnection } from "mysql2/promise";
import { withShortLockWait } from "./lock-wait";

/**
 * Identifiant de la phase courante du tournoi `t` si c'est une phase de
 * **poules**, `NULL` sinon : son entretien prend alors les mêmes verrous que ses
 * scores (`GROUP_STAGE.md` § Verrous).
 */
export const CURRENT_GROUP_PHASE_SQL = `(SELECT p.id FROM bg_tournament_phases p
              WHERE p.id = t.current_phase_id AND t.format = 'MULTI' AND p.format = 'GROUPS')`;

/**
 * Verrouille les matchs d'une phase de poules, **juste après** le verrou du
 * tournoi et avant toute lecture ordinaire. La réconciliation les relit de toute
 * façon sous verrou ; prise après la naissance de l'image de la transaction,
 * cette lecture est refusée par MariaDB (`ER_CHECKREAD`) dès qu'un « Prêt » d'un
 * match quelconque de la phase s'est validé entre-temps, et une rafale de
 * « Prêt » épuisait les trois essais d'un score.
 *
 * `FORCE INDEX` : voir `loadGroupMatches` (`./groups`).
 */
export async function lockGroupPhaseMatches(
  connection: PoolConnection,
  tournamentId: number,
  phaseId: number,
): Promise<void> {
  await withShortLockWait(connection, () =>
    connection.execute(
      `SELECT id FROM bg_matches FORCE INDEX (idx_bg_matches_phase_round)
        WHERE tournament_id = ? AND phase_id = ? FOR UPDATE`,
      [tournamentId, phaseId],
    ),
  );
}
