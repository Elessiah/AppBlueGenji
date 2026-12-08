import { getCurrentUser } from "@/lib/server/auth";
import { fail, ok } from "@/lib/server/http";
import { isContentionError } from "@/lib/server/mysql-errors";
import { CONCURRENT_UPDATE_RETRY } from "@/lib/shared/api-error-code";
import { liftEndurancePenalty } from "@/lib/server/tournaments-service";
import { can } from "@/lib/shared/permissions";
import { failureReason } from "@/lib/server/failure-reason";
import { enforceRateLimit, STAFF_WRITE_RULE } from "@/lib/server/api-guard";

/**
 * Retire une pénalité d'endurance : le rejeu rend les points et défait ce que
 * la sanction avait entraîné (`docs/features/ENDURANCE_PENALTIES.md`).
 *
 * C'est la seule façon de corriger une sanction saisie de travers — il n'y a
 * pas de pénalité négative. Même droit que pour l'infliger : `tournaments`.
 */
export async function DELETE(
  _req: Request,
  context: { params: Promise<{ id: string; penaltyId: string }> },
) {
  const user = await getCurrentUser();
  if (!user) return fail("UNAUTHORIZED", 401);
  const rateRefused = enforceRateLimit(STAFF_WRITE_RULE, user.id);
  if (rateRefused) return rateRefused;
  if (!can(user, "tournaments")) return fail("FORBIDDEN", 403);

  const { id, penaltyId } = await context.params;
  const tournamentId = Number(id);
  if (!Number.isInteger(tournamentId) || tournamentId <= 0) {
    return fail("INVALID_TOURNAMENT_ID", 400);
  }

  const penalty = Number(penaltyId);
  if (!Number.isInteger(penalty) || penalty <= 0) return fail("INVALID_PENALTY_ID", 400);

  try {
    await liftEndurancePenalty(tournamentId, penalty);
    return ok({ success: true });
  } catch (error) {
    // Lecture bornée des manches (5 s) ou rejeu épuisé : « réessaie », par le
    // code de l'erreur — un message localisé (`lc_messages`) ne s'y lit pas.
    if (isContentionError(error)) {
      console.warn(`[tournaments] retrait de la pénalité ${penalty} : écriture concurrente, rendue en ${CONCURRENT_UPDATE_RETRY} :`, failureReason(error));
      return fail(CONCURRENT_UPDATE_RETRY, 409);
    }
    const message = (error as Error).message;
    if (
      message === "NOT_BG_SURVIE" ||
      message === "TOURNAMENT_NOT_RUNNING" ||
      message === "ENDURANCE_PLAYOFFS_STARTED"
    ) {
      return fail(message, 400);
    }
    // Verrou de manche : même famille que `CANNOT_MODIFY_COMPLETED_DEPENDENT_MATCHES`,
    // donc même statut — la demande était licite, l'état ne la permet plus.
    if (message === "ENDURANCE_ROUND_ALREADY_PLAYED") return fail(message, 409);
    if (message === "PENALTY_NOT_FOUND") return fail(message, 404);
    return fail(message || "PENALTY_LIFT_FAILED", 500);
  }
}
