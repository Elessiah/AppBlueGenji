/**
 * « Qui joue ce match ? » — une seule écriture de la règle : membre **actif**
 * (`left_at IS NULL`) d'une des deux engagées, ou titulaire de l'entrée solo
 * (`bg_teams.solo_user_id`). Trois lecteurs la posaient chacun à sa façon — le
 * verrou du lancement (`resolveTeamParty`, qui lit en plus les rôles d'équipe),
 * l'instantané (`referee_plays_match`) et la fenêtre « Arbitrage » — : une
 * évolution d'une seule (remplaçants, départs) les aurait désaccordés.
 *
 * Serveur seulement.
 */
import type { PoolConnection, RowDataPacket } from "mysql2/promise";
import { sqlPlaceholders } from "@/lib/server/sql-placeholders";

/** Condition d'appartenance en cours d'un membre d'équipe (`bg_team_members`, alias `alias`). */
export function activeMemberSql(alias: string): string {
  return `${alias}.left_at IS NULL`;
}

/**
 * Clause SQL vraie quand `userExpr` joue le match dont les engagées sont
 * `team1Expr` / `team2Expr` (expressions SQL, jamais une entrée). Préfixe
 * `prefix` pour les alias des sous-requêtes.
 */
export function playsMatchSql(userExpr: string, team1Expr: string, team2Expr: string, prefix = "pm"): string {
  return `(EXISTS (SELECT 1 FROM bg_team_members ${prefix}tm
                 WHERE ${prefix}tm.user_id = ${userExpr} AND ${activeMemberSql(`${prefix}tm`)}
                   AND ${prefix}tm.team_id IN (${team1Expr}, ${team2Expr}))
        OR EXISTS (SELECT 1 FROM bg_teams ${prefix}st
                    WHERE ${prefix}st.solo_user_id = ${userExpr} AND ${prefix}st.id IN (${team1Expr}, ${team2Expr})))`;
}

/** Comptes qui jouent le match : membres actifs des deux engagées, ou l'engagé solo. */
export async function loadMatchPlayerIds(
  connection: Pick<PoolConnection, "execute">,
  match: { team1_id: number | null; team2_id: number | null },
): Promise<Set<number>> {
  const teamIds = [match.team1_id, match.team2_id].filter((id): id is number => id !== null).map(Number);
  const byTeam = await loadTeamPlayers(connection, teamIds);
  return new Set([...byTeam.values()].flatMap((ids) => [...ids]));
}

/**
 * Lecture de {@link loadTeamPlayers}, une ligne par engagée et membre actif :
 * `user_id` (membre en cours) et `solo_user_id` (titulaire d'une entrée solo),
 * l'un ou l'autre nul. Une **jointure** depuis `bg_teams` plutôt que
 * `membres UNION solos` : la réunion dédoublonnée matérialisait une table
 * temporaire à chaque appel (MySQL comme MariaDB) — un appel par manche
 * notifiée, en rafale le jour d'un tournoi (`docs/features/DB_PERFORMANCE.md`).
 * Chaque membre a sa ligne d'équipe (clé étrangère en cascade) : aucun n'est
 * perdu, et l'appelant dédoublonne comme le faisait `UNION`. Le seed compare
 * les deux formes sur la vraie base (`checkTeamPlayersEquivalence`).
 */
export function teamPlayersSql(count: number): string {
  return `SELECT t.id AS team_id, t.solo_user_id, tm.user_id
       FROM bg_teams t
       LEFT JOIN bg_team_members tm ON tm.team_id = t.id AND ${activeMemberSql("tm")}
      WHERE t.id IN (${sqlPlaceholders(count)}) AND (t.solo_user_id IS NOT NULL OR tm.user_id IS NOT NULL)`;
}

/** Ligne de {@link teamPlayersSql} : les trois colonnes, toujours présentes. */
export type TeamPlayerRow = { team_id: number; user_id: number | null; solo_user_id: number | null };

/** Regroupe les lignes de {@link teamPlayersSql} par engagée, sans doublon. */
export function groupTeamPlayers(rows: readonly TeamPlayerRow[]): Map<number, Set<number>> {
  const out = new Map<number, Set<number>>();
  for (const row of rows) {
    const teamId = Number(row.team_id);
    const players = out.get(teamId) ?? new Set<number>();
    // `!= null` : une colonne absente (ligne incomplète) n'ajoute jamais `NaN`.
    if (row.user_id != null) players.add(Number(row.user_id));
    if (row.solo_user_id != null) players.add(Number(row.solo_user_id));
    out.set(teamId, players);
  }
  return out;
}

/**
 * Comptes qui jouent pour chaque engagée (`teamId` → comptes) : membres
 * actifs, ou titulaire de l'entrée solo. La même règle, en une lecture pour
 * autant d'engagées qu'il faut (le planning, `planning/players.ts` ; les
 * notifications, `loadEntrantPlayerIds`).
 */
export async function loadTeamPlayers(
  connection: Pick<PoolConnection, "execute">,
  teamIds: readonly number[],
): Promise<Map<number, Set<number>>> {
  const ids = [...new Set(teamIds)];
  if (ids.length === 0) return new Map();
  const [rows] = await connection.execute<(RowDataPacket & TeamPlayerRow)[]>(teamPlayersSql(ids.length), ids);
  return groupTeamPlayers(rows);
}
