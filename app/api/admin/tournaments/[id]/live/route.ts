import { getCurrentUser } from "@/lib/server/auth";
import { fail, ok } from "@/lib/server/http";
import { serviceErrorCode } from "@/lib/server/failure-reason";
import { setTournamentLiveUrl } from "@/lib/server/tournaments/live-streams";
import { can } from "@/lib/shared/permissions";
import { readJsonBodyOrFallback } from "@/lib/server/request-body";
import { announceStaffTournamentAction } from "@/lib/server/tournaments/staff-action-logs";
import { enforceRateLimit, STAFF_WRITE_RULE } from "@/lib/server/api-guard";

/**
 * Renseigne la chaîne officielle du tournoi. Corps : `{ liveUrl: string | null }`
 * (chaîne vide = effacement).
 *
 * Permission `tournaments` et non `live` : la chaîne principale engage
 * l'organisation, là où un caster ne pose que le lien de son propre match.
 */
export async function PUT(req: Request, context: { params: Promise<{ id: string }> }) {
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
  const body = read.body as { liveUrl?: unknown };
  if (body.liveUrl !== null && body.liveUrl !== undefined && typeof body.liveUrl !== "string") {
    return fail("INVALID_STREAM_URL", 400);
  }

  try {
    const liveUrl = await setTournamentLiveUrl(tournamentId, body.liveUrl ?? null);
    announceStaffTournamentAction(tournamentId, liveUrl === null ? "LIVE_URL_REMOVED" : "LIVE_URL_SET");
    return ok({ liveUrl });
  } catch (error) {
    const message = (error as Error).message;
    if (message === "TOURNAMENT_NOT_FOUND") return fail(message, 404);
    if (message === "INVALID_STREAM_URL") return fail(message, 400);
    return fail(serviceErrorCode(error, "TOURNAMENT_LIVE_UPDATE_FAILED"), 500);
  }
}
