/**
 * Quels tournois l'entretien de fond doit-il réellement visiter ?
 *
 * `syncVisibleTournaments` repassait sur **tous** les tournois non terminés à
 * chaque balayage, et `syncTournamentState` refaisait pour chacun le tour de
 * son entretien : plateau à créer, byes, reports expirés, clôture. Sur une base
 * de démonstration (76 tournois, dont 46 en cours), une passe demandait des
 * minutes — et, comme elle était **attendue** par la lecture de la liste, elle
 * y ajoutait son temps entier, en tenant au passage une transaction sur
 * `bg_tournaments` derrière laquelle toute écriture patientait.
 *
 * Ce module ramène la passe aux tournois qui ont **quelque chose à faire**. La
 * question se pose en deux temps, parce qu'elle a deux natures :
 *
 * 1. **Un jalon de calendrier est franchi** — l'état stocké ne dit plus la même
 *    chose que les dates. Le test est celui de `computeTournamentState`, la
 *    règle partagée : le réécrire en SQL en ferait une deuxième, et les deux
 *    finiraient par se contredire. On lit donc les seules colonnes de date des
 *    tournois non terminés (table courte, une lecture) et on tranche en
 *    mémoire.
 * 2. **Un entretien de tournoi en cours est dû** — chacune des quatre tâches de
 *    la branche `RUNNING` de `syncTournamentState` a une précondition qui
 *    s'écrit, elle, en SQL, et qui ne coûte qu'un `EXISTS` indexé.
 *
 * Ce que le filtre n'a pas à couvrir : la **reconstruction** d'un plateau dont
 * l'effectif aurait changé. Les inscriptions sont closes avant le coup d'envoi
 * et aucune n'est retirée ensuite (seule la suppression du tournoi les efface) ;
 * un plateau à refaire se signale donc toujours par un `bracket_size` remis à
 * `NULL` — c'est d'ailleurs exactement ce que fait le réordonnancement du
 * seeding pour demander sa régénération.
 */
import type { PoolConnection, RowDataPacket } from "mysql2/promise";
import { MIN_ENTRANTS_FOR_MATCHES } from "@/lib/shared/constants";
import { LAUNCH_AUTO_DELAY_MINUTES } from "@/lib/shared/match-launch";
import { RESOLVABLE_BYE_SQL, RESOLVABLE_GHOST_SQL } from "./byes";
import {
  ACTIONABLE_EXPIRED_REPORT_SQL,
  BOTH_REPORTED_SQL,
  SINGLE_REPORT_SQL,
} from "./score-report-sql";
import { isRandomDrawDue, randomDrawInputOf } from "@/lib/shared/random-seeding";
import { computeTournamentState, writesRegistrations } from "./state";
import { nullableId } from "@/lib/shared/nullable-id";
import { CURRENT_GROUP_PHASE_SQL } from "./group-phase-lock";
import type { TournamentRow } from "./_internal";

/** Prédicats de report (`./score-report-sql`), réexportés pour les appelants existants. */
export { BOTH_REPORTED_SQL, SINGLE_REPORT_SQL };

/** Les deux engagées du match `m` sont prêtes (une fantôme l'est d'office). */
const TEAMS_READY_SQL = `(m.team1_ready_at IS NOT NULL
                         OR EXISTS (SELECT 1 FROM bg_teams g1 WHERE g1.id = m.team1_id AND g1.is_ghost = 1))
                     AND (m.team2_ready_at IS NOT NULL
                         OR EXISTS (SELECT 1 FROM bg_teams g2 WHERE g2.id = m.team2_id AND g2.is_ghost = 1))`;

/**
 * Un lancement est **dû** sur ce match (alias `m`, tournoi `t`) : jouable,
 * heure atteinte ou absente — jamais un match **à planifier** —, et soit son
 * appariement a changé, soit son lancement n'est pas ouvert, soit l'échéance
 * est passée **avec ses deux engagées prêtes** (`maintainMatchLaunches` le
 * lance). Une engagée pas prête à l'échéance n'y est pas due : son forfait
 * revient au balayage de `./launch-forfeit` (`LAUNCH_FORFEIT.md`), et
 * l'entretien n'aurait rien à faire. Partagé par le
 * balayage passif et par la lecture de l'instantané (`./snapshot`) : deux
 * copies auraient divergé au premier cas ajouté.
 */
export const DUE_LAUNCH_SQL = `(m.status = 'READY'
  AND m.team1_id IS NOT NULL AND m.team2_id IS NOT NULL
  AND (m.start_at IS NULL OR m.start_at <= NOW())
  AND (m.start_at IS NOT NULL OR t.referee_scheduling = 0)
  AND (NOT (m.launch_pairing <=> CONCAT(m.team1_id, ':', m.team2_id))
       OR (m.launched_at IS NULL
           AND (m.lobby_opened_at IS NULL
                OR (m.lobby_opened_at <= NOW() - INTERVAL ${LAUNCH_AUTO_DELAY_MINUTES} MINUTE
                    AND ${TEAMS_READY_SQL})))))`;

type ScheduleRow = RowDataPacket &
  Pick<
    TournamentRow,
    | "id"
    | "state"
    | "finished_at"
    | "registration_open_at"
    | "registration_close_at"
    | "start_at"
    | "random_seeding"
    | "random_seeding_drawn_at"
  >;

/**
 * Tournois dont l'état stocké ne correspond plus à leurs dates : ouverture des
 * inscriptions, clôture, coup d'envoi — et ceux dont le tirage au sort de
 * l'ordre de départ est dû (`isRandomDrawDue`, `RANDOM_SEEDING.md`), même sans
 * changement d'état : une clôture avancée dans le passé alors que le tournoi
 * attend déjà son départ.
 */
async function findCrossedMilestones(connection: PoolConnection): Promise<ScheduleRow[]> {
  const [rows] = await connection.execute<ScheduleRow[]>(
    `SELECT id, state, finished_at, registration_open_at, registration_close_at, start_at,
            random_seeding, random_seeding_drawn_at
     FROM bg_tournaments
     WHERE state <> 'FINISHED'`,
  );

  return rows.filter((row) => computeTournamentState(row) !== row.state || isRandomDrawDue(randomDrawInputOf(row)));
}

/**
 * Tournois en cours dont l'entretien passif a quelque chose à faire.
 *
 * Une condition par tâche de la branche `RUNNING` de `syncTournamentState`, dans
 * le même ordre :
 *
 * - plateau d'élimination absent (`createBracketIfMissing`) ;
 * - report de score dont le délai a expiré (`resolveExpiredScoreReports`) —
 *   **seulement ce que la résolution peut faire avancer** : un report unique,
 *   qu'elle clôt, ou un conflit dont l'escalade à l'arbitrage est due et pas
 *   encore réservée (`bg_referee_alerts`). Un conflit déjà escaladé attend un
 *   arbitre, rien d'autre : le retenir faisait entretenir son tournoi à chaque
 *   balayage, pour rien, jusqu'à l'arbitrage ;
 * - bye ou match fantôme **résolvable** (`tryAutoResolveByes`) — la condition
 *   même de la résolution, et non « une case est vide » : une case qui attend
 *   le vainqueur d'un match non joué est l'état normal de tout arbre en cours,
 *   et la retenir faisait entretenir à chaque balayage des tournois où la
 *   résolution n'avait rien à faire ;
 * - match entré en lancement sans que son délai ait été ouvert, ou dont le
 *   délai de lancement d'office est écoulé (`maintainMatchLaunches`) — jamais
 *   un match **à planifier** (option `referee_scheduling`, sans date) : rien ne
 *   s'y entretient avant que l'arbitrage pose l'horaire, et le retenir ferait
 *   entretenir son tournoi à chaque balayage jusqu'à la planification ;
 * - élimination dont toutes les rencontres sont jouées : la clôture reste à
 *   prononcer (`finalizeTournamentIfDone`) — un double forfait est joué sans
 *   vainqueur, même exception que `isEliminationPhaseComplete` ;
 * - plateau sans adversaires resté « en cours » (`finalizeUnderfilledTournament`,
 *   qui s'applique aussi à un tournoi *déjà* `RUNNING`).
 */
async function findDueMaintenance(connection: PoolConnection): Promise<SyncCandidate[]> {
  const [rows] = await connection.execute<(RowDataPacket & { id: number; group_phase_id?: number | null })[]>(
    // `MIN_ENTRANTS_FOR_MATCHES`, `LAUNCH_AUTO_DELAY_MINUTES`, le prédicat de
    // report expiré (`./score-report-sql`) et les deux prédicats de `./byes`
    // sont des constantes de module, jamais une entrée : rien d'externe
    // n'atteint ces interpolations.
    `SELECT t.id, ${CURRENT_GROUP_PHASE_SQL} AS group_phase_id
     FROM bg_tournaments t
     WHERE t.state = 'RUNNING'
       AND (
         (t.format IN ('SINGLE', 'DOUBLE')
          AND (t.bracket_size IS NULL
               OR NOT EXISTS (SELECT 1 FROM bg_matches m
                              WHERE m.tournament_id = t.id AND m.phase_id = 0)))
         OR EXISTS (SELECT 1 FROM bg_matches m
                    WHERE m.tournament_id = t.id AND ${ACTIONABLE_EXPIRED_REPORT_SQL})
         OR EXISTS (SELECT 1 FROM bg_matches m
                    WHERE m.tournament_id = t.id AND ${DUE_LAUNCH_SQL})
         OR EXISTS (SELECT 1 FROM bg_matches m
                    WHERE m.tournament_id = t.id AND m.phase_id = 0
                      AND (${RESOLVABLE_BYE_SQL} OR ${RESOLVABLE_GHOST_SQL}))
         OR (t.format IN ('SINGLE', 'DOUBLE')
             AND EXISTS (SELECT 1 FROM bg_matches m
                         WHERE m.tournament_id = t.id AND m.phase_id = 0)
             AND NOT EXISTS (SELECT 1 FROM bg_matches m
                             WHERE m.tournament_id = t.id AND m.phase_id = 0
                               AND m.winner_team_id IS NULL
                               AND NOT (m.status = 'COMPLETED' AND m.double_forfeit = 1)
                               AND (m.team1_id IS NOT NULL OR m.team2_id IS NOT NULL)))
         OR (SELECT COUNT(*) FROM bg_tournament_registrations r
             WHERE r.tournament_id = t.id) < ${MIN_ENTRANTS_FOR_MATCHES}
       )`,
  );

  return rows.map((row) => {
    const groupPhaseId = nullableId(row.group_phase_id ?? null);
    return { id: Number(row.id), lockFirst: groupPhaseId !== null, groupPhaseId };
  });
}

/**
 * Identifiants des tournois que le prochain balayage doit visiter, sans doublon
 * et dans l'ordre croissant — un ordre stable rend la passe reproductible d'une
 * exécution à l'autre, ce qu'un `Set` ne garantit pas.
 */
export async function findTournamentsNeedingSync(
  connection: PoolConnection,
): Promise<number[]> {
  return (await findSyncCandidates(connection)).map((candidate) => candidate.id);
}

/** Un tournoi à visiter, et si son entretien doit verrouiller le tournoi d'abord. */
export type SyncCandidate = {
  id: number;
  /**
   * L'entretien prend le verrou du tournoi en première instruction. État stocké
   * d'avant le départ (`writesRegistrations`) : il peut écrire les inscrites
   * (tirage au sort, semis au coup d'envoi) — lu ici, pas relu : un tournoi
   * lancé ne revient jamais avant le départ. Phase de poules en cours :
   * l'ordre de ses scores.
   */
  lockFirst: boolean;
  /** Phase de poules en cours, dont les matchs se verrouillent ensuite (`lockGroupPhaseMatches`). */
  groupPhaseId: number | null;
};

/** {@link findTournamentsNeedingSync}, avec ce qu'en sait déjà le repérage. */
export async function findSyncCandidates(connection: PoolConnection): Promise<SyncCandidate[]> {
  // En série : les deux lectures partagent la connexion de l'appelant, qui ne
  // sert qu'une requête à la fois.
  const milestones = await findCrossedMilestones(connection);
  const maintenance = await findDueMaintenance(connection);

  const candidates = new Map<number, SyncCandidate>();
  for (const row of milestones) {
    const id = Number(row.id);
    candidates.set(id, { id, lockFirst: writesRegistrations(row.state), groupPhaseId: null });
  }
  // L'entretien dû ne vise que des tournois `RUNNING` : verrou en tête pour les seules poules.
  for (const due of maintenance) {
    candidates.set(due.id, { ...due, lockFirst: due.lockFirst || candidates.get(due.id)?.lockFirst === true });
  }
  return [...candidates.values()].sort((a, b) => a.id - b.id);
}
