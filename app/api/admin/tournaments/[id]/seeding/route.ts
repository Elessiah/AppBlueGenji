import { getCurrentUser } from "@/lib/server/auth";
import { fail, ok } from "@/lib/server/http";
import { serviceErrorCode } from "@/lib/server/failure-reason";
import { loadSeedingBoard, reorderSeeding } from "@/lib/server/tournaments/seeding";
import { can } from "@/lib/shared/permissions";
import { readJsonBodyOrFallback } from "@/lib/server/request-body";
import { announceStaffTournamentAction } from "@/lib/server/tournaments/staff-action-logs";
import { ACCOUNT_READ_RULE, enforceRateLimit, STAFF_WRITE_RULE } from "@/lib/server/api-guard";

/** Ordre de seeding courant + fenêtre d'édition. */
export async function GET(_: Request, context: { params: Promise<{ id: string }> }) {
  const user = await getCurrentUser();
  if (!user) return fail("UNAUTHORIZED", 401);
  const rateRefused = enforceRateLimit(ACCOUNT_READ_RULE, user.id);
  if (rateRefused) return rateRefused;
  if (!can(user, "tournaments")) return fail("FORBIDDEN", 403);

  const { id } = await context.params;
  const tournamentId = Number(id);
  if (!Number.isInteger(tournamentId) || tournamentId <= 0) {
    return fail("INVALID_TOURNAMENT_ID", 400);
  }

  const board = await loadSeedingBoard(tournamentId);
  if (!board) return fail("TOURNAMENT_NOT_FOUND", 404);

  return ok(board);
}

/** Refus de fenêtre : l'ordre est figé (score saisi, coup d'envoi, tournoi terminé). */
const SEEDING_LOCK_CODES: ReadonlySet<string> = new Set([
  "SEEDING_LOCKED",
  "SEEDING_LOCKED_STARTED",
  "SEEDING_LOCKED_FINISHED",
  "SEEDING_LOCKED_RANDOM_DRAW",
]);

/**
 * Réordonne le seeding. Corps : `{ teamIds: number[] }` — la liste complète des
 * équipes inscrites, dans le nouvel ordre.
 */
export async function PATCH(req: Request, context: { params: Promise<{ id: string }> }) {
  const user = await getCurrentUser();
  if (!user) return fail("UNAUTHORIZED", 401);
  const rateRefused = enforceRateLimit(STAFF_WRITE_RULE, user.id);
  if (rateRefused) return rateRefused;
  if (!can(user, "tournaments")) return fail("FORBIDDEN", 403);

  const { id } = await context.params;
  const tournamentId = Number(id);
  if (!Number.isInteger(tournamentId) || tournamentId <= 0) {
    return fail("INVALID_TOURNAMENT_ID", 400);
  }

  const read = await readJsonBodyOrFallback(req, {});
  if ("refusal" in read) return read.refusal;
  const body = read.body as { teamIds?: unknown };
  if (!Array.isArray(body.teamIds) || body.teamIds.length === 0) {
    return fail("INVALID_SEED_ORDER", 400);
  }

  const teamIds = body.teamIds.map(Number);
  if (teamIds.some((teamId) => !Number.isInteger(teamId) || teamId <= 0)) {
    return fail("INVALID_SEED_ORDER", 400);
  }

  try {
    await reorderSeeding(tournamentId, teamIds);
    announceStaffTournamentAction(tournamentId, "SEEDING_REORDERED");
    const board = await loadSeedingBoard(tournamentId);
    return ok(board);
  } catch (error) {
    const message = (error as Error).message;
    if (message === "TOURNAMENT_NOT_FOUND") return fail(message, 404);
    if (SEEDING_LOCK_CODES.has(message)) return fail(message, 409);
    if (message === "INVALID_SEED_ORDER") return fail(message, 400);
    return fail(serviceErrorCode(error, "SEEDING_REORDER_FAILED"), 500);
  }
}
