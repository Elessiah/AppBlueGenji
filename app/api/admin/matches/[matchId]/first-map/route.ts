import { getCurrentUser } from "@/lib/server/auth";
import { fail, ok } from "@/lib/server/http";
import { readJsonBodyOrFallback } from "@/lib/server/request-body";
import { setMatchFirstMap } from "@/lib/server/tournaments/match-launch";
import { launchFailure, parseMatchIdParam } from "@/lib/server/tournaments/match-launch-routes";
import { can } from "@/lib/shared/permissions";
import { enforceRateLimit, STAFF_WRITE_RULE } from "@/lib/server/api-guard";

const STATUSES: Readonly<Record<string, number>> = {
  INVALID_FIRST_MAP: 400,
  ROUND_MAPS_SET: 409,
  MATCH_NOT_FOUND: 404,
  MATCH_ALREADY_COMPLETED: 409,
  MATCH_NOT_LAUNCHABLE: 409,
};

/**
 * Fixe la première carte du match (`docs/features/MATCH_REFEREE.md`). Corps :
 * `{ map: string | null }` — `null` ou vide la retire. Réservé à l'arbitrage.
 * Fermée (409 `ROUND_MAPS_SET`) quand la manche porte des cartes réglées au
 * tour (`docs/features/ROUND_MAPS.md`) ; refusée sur une exemption (409
 * `MATCH_NOT_LAUNCHABLE`).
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
  const body = read.body as { map?: unknown };

  try {
    await setMatchFirstMap(matchId, body.map ?? null);
    return ok({});
  } catch (error) {
    return launchFailure(error, STATUSES, "MATCH_FIRST_MAP_FAILED");
  }
}
