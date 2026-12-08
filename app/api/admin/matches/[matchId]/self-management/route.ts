import { getCurrentUser } from "@/lib/server/auth";
import { fail, ok } from "@/lib/server/http";
import { readJsonBodyOrFallback } from "@/lib/server/request-body";
import { setMatchSelfManaged } from "@/lib/server/tournaments/match-launch";
import { launchFailure, parseMatchIdParam } from "@/lib/server/tournaments/match-launch-routes";
import { can } from "@/lib/shared/permissions";
import { enforceRateLimit, STAFF_WRITE_RULE } from "@/lib/server/api-guard";

const STATUSES: Readonly<Record<string, number>> = {
  MATCH_NOT_FOUND: 404,
  MATCH_ALREADY_COMPLETED: 409,
  MATCH_NOT_LAUNCHABLE: 409,
};

/**
 * Passe le match en autogestion, ou l'en sort (`docs/features/MATCH_REFEREE.md`).
 * Corps : `{ enabled: boolean }`. L'allumer retire l'arbitre désigné. Réservé
 * à l'arbitrage.
 */
export async function PUT(req: Request, context: { params: Promise<{ matchId: string }> }) {
  const user = await getCurrentUser();
  if (!user) return fail("UNAUTHORIZED", 401);
  const rateRefused = enforceRateLimit(STAFF_WRITE_RULE, user.id);
  if (rateRefused) return rateRefused;
  if (!can(user, "tournaments")) return fail("FORBIDDEN", 403);

  const matchId = parseMatchIdParam((await context.params).matchId);
  if (matchId === null) return fail("INVALID_MATCH_ID", 400);

  const read = await readJsonBodyOrFallback(req, {});
  if ("refusal" in read) return read.refusal;
  const body = read.body as { enabled?: unknown };
  if (typeof body.enabled !== "boolean") return fail("INVALID_SELF_MANAGEMENT", 400);

  try {
    await setMatchSelfManaged(matchId, body.enabled, user.id);
    return ok({ selfManaged: body.enabled });
  } catch (error) {
    return launchFailure(error, STATUSES, "MATCH_SELF_MANAGEMENT_FAILED");
  }
}
