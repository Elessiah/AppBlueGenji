import { laterRoundsHaveScoreInput } from "./bg-survie/round-progress";
import { type RankedGroupTeam } from "@/lib/shared/group-stage";
import { groupPhaseOutcomeChanged, reconcileGroupPhase, startGroupPhase } from "./groups";
import type { PoolConnection, RowDataPacket } from "mysql2/promise";
import type { SqlParams } from "@/lib/server/database";
import { resolvePhasePlan } from "@/lib/shared/tournament-phases";
import { multiTournamentRanks } from "@/lib/shared/double-forfeit";
import type { TournamentPhaseStanding } from "@/lib/shared/types";
import {
  loadPhases,
  loadPhase,
  updatePhaseResolution,
  setPhaseState,
  setCurrentPhase,
  insertPhaseTeams,
  savePhaseResults,
  loadPhaseTeamIds,
  loadPhaseStandings,
} from "./phases-repository";
import type { PhaseRow, TournamentRow } from "./_internal";
import { loadTournamentRow, finishTournament, getRegistrationRows } from "./repository";
import { loadEntrantsBySiteRanking } from "@/lib/server/ranking-service";
import { createBracketIfMissing } from "./bracket-generator";
import { tryAutoResolveByes } from "./byes";
import { isEliminationPhaseComplete, rankEliminationPhase } from "./finalization";
import {
  initializeSwissTournament,
  generateSwissRound,
  loadSwissRanking,
  reconcileSwiss,
} from "./swiss";
import { initializeSurvivalTournament, generateSurvivalRound } from "./survival";

/**
 * Initialise un tournoi multi-phase : seed la phase 1 depuis le classement du site,
 * résout le plan des phases (entrants, qualifiants, phases sautées), et lance la
 * première phase non-sautée.
 *
 * La résolution du plan est idempotente : si certaines équipes se sont retirées
 * après initialisation, la prochaine tentative (via reconcilePhases) réajustera
 * le plan et sautera des phases devenues trop petites.
 */
export async function initializeMultiTournament(
  tournamentId: number,
  conn: PoolConnection,
): Promise<void> {
  const tournament = await loadTournamentRow(conn, tournamentId);
  if (tournament?.format !== "MULTI") return;

  const phases = await loadPhases(conn, tournamentId);
  const registrations = await getRegistrationRows(conn, tournamentId);
  const registeredCount = registrations.length;

  // Résout le plan des phases (effectifs, qualifiants, phases sautées)
  const resolved = resolvePhasePlan(registeredCount, phases.map(toPhaseConfig));

  const seededRows = await loadFirstPhaseSeeds(conn, tournament, tournamentId);

  // Persiste les métriques de chaque phase (entrants, qualifiants, max_rounds, state=SKIPPED)
  for (const resolvedPhase of resolved) {
    const phaseRow = phases.find((p) => p.position === resolvedPhase.position);
    if (!phaseRow) continue;

    await updatePhaseResolution(conn, phaseRow.id, {
      entrants: resolvedPhase.entrants,
      qualifiers: resolvedPhase.qualifiers,
      maxRounds: resolvedPhase.maxRounds,
      state: resolvedPhase.skipped ? "SKIPPED" : "PENDING",
    });
  }

  // Insère les équipes de la phase 1 avec seed
  if (seededRows.length === 0) {
    // Zéro inscription : finalise vide
    await finishTournament(conn, tournamentId);
    return;
  }

  const firstNonSkipped = resolved.find((p) => !p.skipped);
  if (!firstNonSkipped) {
    // Toutes les phases sont sautées : finalise immédiatement
    if (seededRows.length === 1) {
      await conn.execute(
        `UPDATE bg_tournament_registrations SET final_rank = 1 WHERE tournament_id = ? AND team_id = ?`,
        [tournamentId, seededRows[0].team_id],
      );
    }
    await finishTournament(conn, tournamentId);
    return;
  }

  const firstPhaseRow = phases.find((p) => p.position === firstNonSkipped.position);
  if (!firstPhaseRow) return;
  await insertPhaseTeams(
    conn,
    tournamentId,
    firstPhaseRow.id,
    seededRows.map((row) => ({
      teamId: Number(row.team_id),
      seed: Number(row.seed),
    })),
  );

  // Lance la première phase non-sautée
  await startPhase(tournamentId, firstPhaseRow.id, conn);

  // Réconcilie immédiatement pour avancer si la phase est dégénérée (0 ou 1 équipe)
  await reconcilePhases(tournamentId, conn);
}

/**
 * Seed la phase 1 depuis le classement du site (exactement comme Survie), par
 * le chargeur unique `loadEntrantsBySiteRanking` — sauf si le staff a ordonné
 * le seeding à la main, auquel cas l'ordre des inscriptions fait autorité.
 *
 * Le rang n'est plus posé par un `ROW_NUMBER()` : une cote rejouée ne s'écrit
 * pas en SQL, l'ordre vient donc du chargeur et la numérotation de sa place
 * dans la liste.
 */
async function loadFirstPhaseSeeds(
  conn: PoolConnection,
  tournament: TournamentRow,
  tournamentId: number,
): Promise<Array<{ team_id: number; seed: number }>> {
  if (Number(tournament.manual_seeding ?? 0) === 1) {
    const [rows] = await conn.execute<(RowDataPacket & { team_id: number; seed: number })[]>(
      `SELECT
        team_id,
        ROW_NUMBER() OVER (ORDER BY COALESCE(seed, 1000000), registered_at ASC) AS seed
       FROM bg_tournament_registrations
       WHERE tournament_id = ?`,
      [tournamentId],
    );
    return rows.map((row) => ({ team_id: Number(row.team_id), seed: Number(row.seed) }));
  }
  return (await loadEntrantsBySiteRanking(conn, tournamentId)).map((entrant, index) => ({
    team_id: entrant.teamId,
    seed: index + 1,
  }));
}

/**
 * Lance une phase non-sautée : la passe en état RUNNING, initialise le moteur
 * (bracket, Survie, Suisse) avec le roster de la phase, et génère la première
 * manche (ou vérifie que la phase est déjà complète si seulement 1 équipe).
 *
 * Après génération de la première manche, une appel à reconcilePhases() peut
 * immédiatement clôturer une phase dégénérée et chaîner à la suivante.
 */
export async function startPhase(
  tournamentId: number,
  phaseId: number,
  conn: PoolConnection,
): Promise<void> {
  const phase = await loadPhase(conn, phaseId);
  if (phase?.state !== "PENDING") return;

  // Met en état RUNNING + timestamp started_at
  await setPhaseState(conn, phaseId, "RUNNING", "started_at");
  await setCurrentPhase(conn, tournamentId, phaseId);

  // Charge les équipes de la phase, triées par seed
  const teamIds = await loadPhaseTeamIds(conn, phaseId);

  if (teamIds.length === 0) {
    // Cas dégénéré : aucune équipe. Clôture immédiatement.
    await setPhaseState(conn, phaseId, "FINISHED", "finished_at");
    return;
  }

  // Dispatch sur le format de la phase
  if (phase.format === "SWISS") {
    await initializeSwissTournament(tournamentId, conn, { phaseId, teamIds });
    await generateSwissRound(tournamentId, conn, phaseId);
  } else if (phase.format === "GROUPS") {
    await startGroupPhase(conn, tournamentId, phase, teamIds);
  } else if (phase.format === "SURVIVAL") {
    await initializeSurvivalTournament(tournamentId, conn, { phaseId, teamIds });
    await generateSurvivalRound(tournamentId, conn, phaseId);
  } else {
    // SINGLE ou DOUBLE : crée le bracket pour le roster limité à la phase
    const tournament = await loadTournamentRow(conn, tournamentId);
    if (tournament) {
      await createBracketIfMissing(conn, tournament, {
        phaseId,
        maxRounds: phase.max_rounds,
        // Le tournoi porte le format « MULTI » : c'est la phase qui décide du
        // type de bracket et de la petite finale.
        format: phase.format as "SINGLE" | "DOUBLE",
        hasThirdPlaceMatch: Boolean(phase.has_third_place_match),
      });
    }
  }
}

/**
 * Réconciliation des phases : idempotente et sans effet si le tournoi n'est pas MULTI.
 *
 * Deux états seulement l'occupent. **`RUNNING`** : le chemin ordinaire décrit
 * ci-dessous. **`FINISHED`** : le tournoi est clos, mais la finale de sa
 * dernière phase reste corrigible (`adminResolveMatch` n'a aucune garde d'état,
 * par choix) — on rejoue alors le classement de cette phase et la finalisation,
 * sans rien reposer. Voir `docs/features/FINISHED_TOURNAMENT_RECONCILIATION.md`.
 *
 * Vérrouille la ligne du tournoi (FOR UPDATE) pour sérialiser les opérations concurrentes :
 * deux reconcilePhases() ne se chevauchent jamais. Charge la phase active, demande à son
 * moteur si elle est complète, et si oui :
 * - Écrit les résultats (rang, qualification) sur la phase
 * - Clôt la phase + timestamp finished_at
 * - Recalcule le plan des phases avec le nombre réel de qualifiants (abandon peut en réduire le nombre)
 * - Lance la phase suivante non-sautée si elle existe, puis récurse (une phase dégénérée enchaîne)
 * - Sinon, finalise le tournoi
 *
 * Le verrouillage FOR UPDATE garantit qu'aucune autre opération ne change l'état pendant
 * la réconciliation, ce qui est critique pour les appels concurrents du même tournoi.
 */
export async function reconcilePhases(tournamentId: number, conn: PoolConnection): Promise<void> {
  const target = await loadReconcilablePhase(tournamentId, conn);
  if (!target) return;
  const { phases, currentPhase, currentPhaseId, finished } = target;

  if (!finished && (await reopenCorrectedGroupPhase(tournamentId, conn, phases, currentPhase))) {
    await reconcilePhases(tournamentId, conn);
    return;
  }

  // Vérifie si la phase est complète selon son format
  const outcome = await evaluatePhase(tournamentId, conn, currentPhase, currentPhaseId, finished);
  if (!outcome.isDone) {
    return; // Phase non terminée, rien à faire
  }

  const rankedStandings = await rankPhaseStandings(conn, currentPhaseId, currentPhase, outcome);

  await savePhaseResults(conn, currentPhaseId, rankedStandings);

  // Le classement se rejoue, le tournoi ne se rouvre pas. La phase reste close
  // — son `finished_at` n'est pas réécrit —, le plan restant n'est pas
  // re-résolu et aucune phase n'est lancée : il n'y en a plus. Seule la
  // finalisation est rejouée, et elle est idempotente (`finishTournament` ne
  // réécrit ni `finished_at` ni sa ligne de journal, grâce à sa clause
  // `state <> 'FINISHED'`).
  //
  // Relire la **seule** phase courante suffit : `match-lock` verrouille toute
  // phase qu'une phase ultérieure suit, et à l'intérieur de la dernière, la
  // règle du format verrouille les manches amont — la dernière manche de la
  // dernière phase est donc la seule chose qui reste corrigible.
  if (finished) {
    await finalizeMultiTournament(tournamentId, conn);
    return;
  }

  await setPhaseState(conn, currentPhaseId, "FINISHED", "finished_at");

  const qualifiedTeamIds = rankedStandings.filter((r) => r.qualified).map((r) => r.teamId);
  await advanceAfterPhase(tournamentId, conn, phases, currentPhase, qualifiedTeamIds);
}

/**
 * Phase courante d'un tournoi MULTI à réconcilier, ou `null` s'il n'y a rien à
 * relire. Pose le verrou du tournoi (FOR UPDATE) en première instruction.
 */
async function loadReconcilablePhase(
  tournamentId: number,
  conn: PoolConnection,
): Promise<{
  phases: PhaseRow[];
  currentPhase: PhaseRow;
  currentPhaseId: number;
  finished: boolean;
} | null> {
  const [rows] = await conn.execute<(RowDataPacket & { format: string; state: string })[]>(
    `SELECT format, state FROM bg_tournaments WHERE id = ? LIMIT 1 FOR UPDATE`,
    [tournamentId],
  );

  if (rows.length === 0 || rows[0].format !== "MULTI") return null;

  // Un tournoi **clos** se relit sans se rouvrir : corriger le score de sa
  // finale doit se voir au palmarès, comme dans les trois modes à classement
  // (`docs/features/FINISHED_TOURNAMENT_RECONCILIATION.md`). Les autres états
  // n'ont ni phase courante ni match à relire.
  const finished = rows[0].state === "FINISHED";
  if (rows[0].state !== "RUNNING" && !finished) return null;

  const phases = await loadPhases(conn, tournamentId);
  const tournament = await loadTournamentRow(conn, tournamentId);
  if (!tournament) return null;

  // Charge la phase active
  const currentPhaseId = tournament.current_phase_id;
  if (!currentPhaseId) return null;

  const currentPhase = await loadPhase(conn, currentPhaseId);
  if (!currentPhase) return null;

  // Sur un tournoi clos, la phase courante est close elle aussi : c'est la
  // dernière jouée, celle qui a désigné la championne. Attendre `RUNNING` ici
  // était la seconde moitié du défaut — lever la seule garde du tournoi n'aurait
  // rien changé.
  if (currentPhase.state !== (finished ? "FINISHED" : "RUNNING")) return null;

  return { phases, currentPhase, currentPhaseId, finished };
}

/**
 * Règle 10 des poules (`docs/features/GROUP_STAGE.md`) : un score de poule
 * corrigé alors que la phase suivante est lancée mais **vierge** peut changer
 * les qualifiées, leur ordre, ou rouvrir un barrage. La phase de poules est
 * alors rouverte et la suivante défaite ; la réconciliation reprend de là. Une
 * phase suivante qui porte une saisie verrouille les poules (`match-lock`) :
 * rien à relire.
 *
 * @returns `true` si la phase de poules a été rouverte.
 */
async function reopenCorrectedGroupPhase(
  tournamentId: number,
  conn: PoolConnection,
  phases: readonly PhaseRow[],
  currentPhase: PhaseRow,
): Promise<boolean> {
  const previous = phases.findLast(
    (phase) => Number(phase.position) < Number(currentPhase.position) && phase.state === "FINISHED",
  );
  if (previous?.format !== "GROUPS") return false;
  const phaseId = Number(currentPhase.id);
  if (await laterRoundsHaveScoreInput(conn, { tournamentId, phaseId, afterRound: 0 })) return false;
  if (!(await groupPhaseOutcomeChanged(conn, tournamentId, previous))) return false;
  // Relu sous verrou avant de défaire : un report en cours y est invisible à l'image.
  if (await laterRoundsHaveScoreInput(conn, { tournamentId, phaseId, afterRound: 0, lock: true })) return false;

  const { deleteMatches, reopenPhases } = await import("./rollback");
  const [doomed] = await conn.execute<(RowDataPacket & { id: number })[]>(
    `SELECT id FROM bg_matches WHERE tournament_id = ? AND phase_id = ?`,
    [tournamentId, phaseId],
  );
  await deleteMatches(conn, doomed.map((row) => Number(row.id)));
  await reopenPhases(
    conn,
    tournamentId,
    Number(previous.position),
    phases.map((phase) => ({ id: Number(phase.id), position: Number(phase.position), format: phase.format })),
  );
  return true;
}

/** Verdict du moteur d'une phase : est-elle complète, et dans quel ordre ? */
type PhaseOutcome = {
  isDone: boolean;
  phaseFinalRanking: number[];
  /**
   * Rangs d'un tableau à élimination, ex æquo compris (double forfait au
   * podium), et équipes qu'un double forfait a sorties. Vides hors élimination :
   * Survie et Ronde suisse rendent un ordre strict.
   */
  eliminationRanks: Map<number, number>;
  doubleForfeited: Set<number>;
  /** Poules : rang et qualification viennent du classement **par poule**, pas d'un index. */
  ranked?: RankedGroupTeam[];
  /** Phase tronquée : équipes qui n'ont pas gagné la dernière manche jouée. */
  outOfContention: Set<number>;
};

function strictOutcome(isDone: boolean, phaseFinalRanking: number[] = []): PhaseOutcome {
  return { isDone, phaseFinalRanking, eliminationRanks: new Map(), doubleForfeited: new Set(), outOfContention: new Set() };
}

function evaluatePhase(
  tournamentId: number,
  conn: PoolConnection,
  currentPhase: PhaseRow,
  currentPhaseId: number,
  finished: boolean,
): Promise<PhaseOutcome> {
  if (currentPhase.format === "SURVIVAL") {
    return evaluateSurvivalPhase(tournamentId, conn, currentPhase, currentPhaseId);
  }
  if (currentPhase.format === "SWISS") {
    return evaluateSwissPhase(tournamentId, conn, currentPhaseId);
  }
  if (currentPhase.format === "GROUPS") return evaluateGroupPhase(tournamentId, conn, currentPhase);
  return evaluateEliminationPhase(tournamentId, conn, currentPhase, currentPhaseId, finished);
}

async function evaluateGroupPhase(
  tournamentId: number,
  conn: PoolConnection,
  currentPhase: PhaseRow,
): Promise<PhaseOutcome> {
  const ranked = await reconcileGroupPhase(conn, tournamentId, currentPhase);
  if (ranked === null) return strictOutcome(false);
  return { ...strictOutcome(true, ranked.map((entry) => entry.teamId)), ranked };
}

async function evaluateSurvivalPhase(
  tournamentId: number,
  conn: PoolConnection,
  currentPhase: PhaseRow,
  currentPhaseId: number,
): Promise<PhaseOutcome> {
  const { reconcileSurvival: reconcileSurvivalInternal } = await import("./survival");
  const result = await reconcileSurvivalInternal(tournamentId, conn, {
    phaseId: currentPhaseId,
    targetTeams: currentPhase.qualifiers ?? undefined,
  });
  const isDone = result?.done ?? false;
  if (!isDone || !result?.standings) return strictOutcome(isDone);
  const { computeFinalRanks } = await import("@/lib/shared/survival");
  const rankMap = computeFinalRanks(result.standings);
  return strictOutcome(
    isDone,
    Array.from(rankMap.entries())
      .sort((a, b) => a[1] - b[1])
      .map(([teamId]) => teamId),
  );
}

async function evaluateSwissPhase(
  tournamentId: number,
  conn: PoolConnection,
  currentPhaseId: number,
): Promise<PhaseOutcome> {
  // On DÉLÈGUE au moteur suisse, exactement comme la branche Survie : c'est
  // `reconcileSwiss` qui apparie la ronde suivante et incrémente le compteur de
  // la phase. Se contenter de lire `swiss_current_round` laissait la phase
  // figée à la ronde 1 — le tournoi ne se terminait jamais.
  const result = await reconcileSwiss(tournamentId, conn, { phaseId: currentPhaseId });
  if (!result.done) return strictOutcome(false);
  return strictOutcome(true, await loadSwissRanking(conn, tournamentId, currentPhaseId));
}

async function evaluateEliminationPhase(
  tournamentId: number,
  conn: PoolConnection,
  currentPhase: PhaseRow,
  currentPhaseId: number,
  finished: boolean,
): Promise<PhaseOutcome> {
  // SINGLE ou DOUBLE : les byes de la phase d'abord, la complétude ensuite.
  // Un match d'exemption n'a pas de perdant : le match de lower qu'il
  // alimentait reste à une seule équipe, sans plus aucun feeder à attendre.
  // Sans cette résolution **portée par la phase** (les appels du reste du
  // moteur travaillent sur `phase_id = 0`, où il n'y a rien à résoudre en
  // MULTI), le plateau se fige sur des matchs PENDING sans adversaire et la
  // phase n'est jamais complète — le tournoi ne se termine donc jamais.
  // Sur un tournoi clos, il n'y a rien à résoudre — la phase s'est terminée
  // — et surtout rien à écrire : on relit, on ne pose pas.
  if (!finished) await tryAutoResolveByes(conn, tournamentId, currentPhaseId);

  const isDone = await isEliminationPhaseComplete(conn, tournamentId, currentPhaseId);
  if (!isDone) return strictOutcome(false);

  const ranking = await rankEliminationPhase(
    conn,
    tournamentId,
    currentPhaseId,
    currentPhase.format as "SINGLE" | "DOUBLE",
    Boolean(currentPhase.has_third_place_match),
  );
  return {
    isDone,
    phaseFinalRanking: ranking.map((entry) => entry.teamId),
    eliminationRanks: new Map(ranking.map((entry) => [entry.teamId, entry.rank])),
    doubleForfeited: new Set(
      ranking.filter((entry) => entry.eliminatedByDoubleForfeit).map((entry) => entry.teamId),
    ),
    outOfContention: new Set(
      ranking.filter((entry) => entry.stillInContention === false).map((entry) => entry.teamId),
    ),
  };
}

/** Rang et qualification de chaque équipe d'une phase terminée. */
async function rankPhaseStandings(
  conn: PoolConnection,
  currentPhaseId: number,
  currentPhase: PhaseRow,
  outcome: PhaseOutcome,
): Promise<{ teamId: number; rank: number; qualified: boolean }[]> {
  if (outcome.ranked) return outcome.ranked;
  // Phase terminée. Le classement vient du **moteur de la phase** (survie, ronde
  // suisse ou bracket) : surtout pas de l'ordre des standings en base, qui est
  // encore l'ordre de seeding tant que `savePhaseResults` n'a pas écrit les rangs.
  // S'y fier qualifierait les têtes de série, pas les équipes qui ont gagné.
  // Seules les équipes **de la phase** y sont rangées et qualifiées : la
  // qualification se compte par index, et une équipe sortie à une phase
  // antérieure qui se glisserait dans la liste du moteur y prendrait une place
  // — puis rentrerait dans la phase suivante. Ses rangs ne s'écriraient nulle
  // part (`savePhaseResults` ne touche que les lignes de la phase), mais ils
  // décaleraient ceux des engagées, et la finalisation les reporte.
  const standings = await loadPhaseStandings(conn, currentPhaseId);
  const participants = new Set(standings.map((standing) => standing.teamId));
  const ordered = outcome.phaseFinalRanking.filter((teamId) => participants.has(teamId));
  const alreadyRanked = new Set(ordered);
  for (const standing of standings) {
    if (!alreadyRanked.has(standing.teamId)) ordered.push(standing.teamId);
  }

  const qualifiersCount = currentPhase.qualifiers ?? 1;
  // Une équipe sortie par un double forfait n'est jamais qualifiée, même si son
  // rang tombe dans la cible : elle a perdu, comme toute perdante d'un tableau
  // à élimination. Sa place n'est pas repêchée — la phase suivante se joue à
  // une qualifiée de moins, le plan restant étant re-résolu sur l'effectif réel.
  // De même, dans un tableau tronqué, une perdante de la dernière manche jouée
  // n'est plus en lice : elle ne comble pas une place laissée vide.
  return ordered.map((teamId, index) => ({
    teamId,
    rank: outcome.eliminationRanks.get(teamId) ?? index + 1,
    qualified:
      index < qualifiersCount &&
      !outcome.doubleForfeited.has(teamId) &&
      !outcome.outOfContention.has(teamId),
  }));
}

/** Configuration d'une phase telle que la lit `resolvePhasePlan`. */
function toPhaseConfig(p: PhaseRow) {
  return {
    position: p.position,
    format: p.format,
    name: p.name,
    qualifierMode: p.qualifier_mode,
    qualifierValue: p.qualifier_value,
    hasThirdPlaceMatch: Boolean(p.has_third_place_match),
    swissTotalRounds: p.swiss_total_rounds,
    survivalRoundsBeforeFirstCut: p.survival_rounds_before_first_cut,
    survivalRoundsPerCut: p.survival_rounds_per_cut,
    groupCount: p.group_count ?? null,
    groupQualifiers: p.group_qualifiers ?? null,
  };
}

/** Phase close : re-résout le plan restant et lance la suivante, ou finalise. */
async function advanceAfterPhase(
  tournamentId: number,
  conn: PoolConnection,
  phases: PhaseRow[],
  currentPhase: PhaseRow,
  qualifiedTeamIds: number[],
): Promise<void> {
  const actualQualifiers = qualifiedTeamIds.length;

  // Re-résout le plan **restant** à partir du nombre réel de qualifiées : des
  // abandons en cours de phase peuvent rendre une phase suivante inutile, qui
  // devient alors SKIPPED à la volée. Les phases déjà jouées ne sont pas touchées.
  const remaining = phases.filter((p) => p.position > currentPhase.position);
  const reresolved = resolvePhasePlan(actualQualifiers, remaining.map(toPhaseConfig));

  for (let i = 0; i < remaining.length; i += 1) {
    const phaseRow = remaining[i];
    const resolved = reresolved[i];
    await updatePhaseResolution(conn, phaseRow.id, {
      entrants: resolved.entrants,
      qualifiers: resolved.qualifiers,
      maxRounds: resolved.maxRounds,
      state: resolved.skipped ? "SKIPPED" : "PENDING",
    });
  }

  const nextPhaseIdx = reresolved.findIndex((p) => !p.skipped);

  if (nextPhaseIdx >= 0 && actualQualifiers > 0) {
    const nextPhaseRow = remaining[nextPhaseIdx];

    // Les qualifiées entrent seedées par leur rang dans la phase écoulée
    // (seed 1 = meilleure), et non par leur classement de site initial.
    await insertPhaseTeams(
      conn,
      tournamentId,
      nextPhaseRow.id,
      qualifiedTeamIds.map((teamId, index) => ({ teamId, seed: index + 1 })),
    );

    await startPhase(tournamentId, nextPhaseRow.id, conn);
    // Une phase instantanément complète (un seul qualifié, que des byes) doit
    // enchaîner sans attendre une nouvelle saisie de score.
    await reconcilePhases(tournamentId, conn);
  } else {
    await finalizeMultiTournament(tournamentId, conn);
  }
}

/**
 * Finalise un tournoi multi-phase : écrit final_rank dans bg_tournament_registrations
 * pour TOUTES les équipes en fonction de la phase la plus avancée qu'elles ont atteinte.
 *
 * Ordre : équipes ordonnées par phase (plus avancée = plus petit rank), puis par rang
 * dans la phase (rang 1 = meilleur dans la phase). Les équipes éliminées en phase 1 sont
 * dernières.
 *
 * Utilise une seule UPDATE CASE WHEN ... THEN pour une performance optimale.
 */
export async function finalizeMultiTournament(
  tournamentId: number,
  conn: PoolConnection,
): Promise<void> {
  const phases = await loadPhases(conn, tournamentId);
  const registrations = await getRegistrationRows(conn, tournamentId);

  // Collecte tous les résultats de phases : pour chaque équipe, sa meilleure phase
  type TeamRanking = { teamId: number; phaseReached: number; phaseRank: number };
  const teamRankings: Map<number, TeamRanking> = new Map();

  // Initialise avec la phase la plus ancienne (rang bas)
  for (const reg of registrations) {
    teamRankings.set(Number(reg.team_id), {
      teamId: Number(reg.team_id),
      phaseReached: 0,
      phaseRank: 0,
    });
  }

  // Parcourt les phases de la dernière à la première
  for (let i = phases.length - 1; i >= 0; i--) {
    const phaseRow = phases[i];
    const standings = await loadPhaseStandings(conn, phaseRow.id);

    for (const standing of standings) {
      const existing = teamRankings.get(standing.teamId);
      if (!existing || phaseRow.position > existing.phaseReached) {
        teamRankings.set(standing.teamId, {
          teamId: standing.teamId,
          phaseReached: phaseRow.position,
          phaseRank: standing.rank ?? 999,
        });
      }
    }
  }

  // Trie par phase (desc) puis par rang (asc)
  const finalOrder = Array.from(teamRankings.values()).sort(
    (a, b) => b.phaseReached - a.phaseReached || a.phaseRank - b.phaseRank,
  );

  // Génère le CASE WHEN pour les ranks
  const caseStmt: string[] = [];
  const values: SqlParams = [];

  const ranks = multiTournamentRanks(finalOrder);
  for (let i = 0; i < finalOrder.length; i++) {
    caseStmt.push("WHEN ? THEN ?");
    values.push(finalOrder[i].teamId, ranks[i]);
  }

  if (caseStmt.length === 0) {
    // Aucune équipe : finalise vide
    await finishTournament(conn, tournamentId);
    return;
  }

  values.push(tournamentId);

  await conn.execute(
    `UPDATE bg_tournament_registrations
     SET final_rank = CASE team_id ${caseStmt.join(" ")} ELSE final_rank END
     WHERE tournament_id = ?`,
    values,
  );

  await finishTournament(conn, tournamentId);
}

/**
 * Charge les phases d'un tournoi (si MULTI) avec leurs standings actuels.
 * Retourne null si le tournoi n'est pas MULTI.
 */
export async function loadPhasesForDetail(
  conn: PoolConnection,
  tournamentId: number,
): Promise<{
  phases: ReturnType<typeof import("./_internal").mapPhase>[];
  currentPhaseId: number | null;
  phaseStandings: Record<number, TournamentPhaseStanding[]>;
} | null> {
  const tournament = await loadTournamentRow(conn, tournamentId);
  if (tournament?.format !== "MULTI") return null;

  const { mapPhase } = await import("./_internal");
  const phaseRows = await loadPhases(conn, tournamentId);
  const phaseStandings: Record<number, TournamentPhaseStanding[]> = {};

  for (const phaseRow of phaseRows) {
    const standings = await loadPhaseStandings(conn, phaseRow.id);
    phaseStandings[phaseRow.id] = standings;
  }

  return {
    phases: phaseRows.map(mapPhase),
    currentPhaseId: tournament.current_phase_id,
    phaseStandings,
  };
}
