import { getCurrentUser } from "@/lib/server/auth";
import { fail, ok } from "@/lib/server/http";
import { readJsonBodyOrFallback } from "@/lib/server/request-body";
import { assignMatchReferee } from "@/lib/server/tournaments/match-launch";
import { isPositiveId, launchFailure, parseMatchIdParam } from "@/lib/server/tournaments/match-launch-routes";
import { loadRefereePanel } from "@/lib/server/tournaments/referee-panel";
import { can } from "@/lib/shared/permissions";
import { ACCOUNT_READ_RULE, enforceRateLimit, STAFF_WRITE_RULE } from "@/lib/server/api-guard";

const STATUSES: Readonly<Record<string, number>> = {
  MATCH_NOT_FOUND: 404,
  MATCH_ALREADY_COMPLETED: 409,
  MATCH_NOT_LAUNCHABLE: 409,
  NOT_REFEREE: 409,
  REFEREE_IDENTITY_REQUIRED: 409,
  REFEREE_DISCORD_REQUIRED: 409,
  REFEREE_OBJECTION: 409,
  REFEREE_IS_PLAYER: 409,
  REFEREE_CHANGED: 409,
};

/**
 * Fenêtre « Arbitrage » d'un match (`docs/features/MATCH_REFEREE.md`) :
 * arbitre désigné nommé, autogestion, première carte, comptes qui peuvent
 * arbitrer. Réservée à l'arbitrage (permission `tournaments`).
 */
export async function GET(_req: Request, context: { params: Promise<{ matchId: string }> }) {
  const user = await getCurrentUser();
  if (!user) return fail("UNAUTHORIZED", 401);
  const rateRefused = enforceRateLimit(ACCOUNT_READ_RULE, user.id);
  if (rateRefused) return rateRefused;
  if (!can(user, "tournaments")) return fail("FORBIDDEN", 403);

  const matchId = parseMatchIdParam((await context.params).matchId);
  if (matchId === null) return fail("INVALID_MATCH_ID", 400);

  try {
    const panel = await loadRefereePanel(matchId, user.id);
    if (!panel) return fail("MATCH_NOT_FOUND", 404);
    return ok({ panel });
  } catch (error) {
    return launchFailure(error, STATUSES, "MATCH_REFEREE_PANEL_FAILED");
  }
}

/**
 * Désigne l'arbitre du match, le remplace ou le retire. Corps :
 * `{ userId: number | null }`. Le compte désigné doit remplir la condition
 * d'arbitrage (409 `NOT_REFEREE` / `REFEREE_IDENTITY_REQUIRED`) et ne
 * pas avoir d'opposition retenue (409 `REFEREE_OBJECTION`). `expectedUserId`
 * (facultatif, nombre ou `null`) : l'arbitre que la fenêtre montrait ; s'il a
 * changé depuis, rien ne change (409 `REFEREE_CHANGED`).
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
  const body = read.body as { userId?: unknown; expectedUserId?: unknown };
  const refereeId = body.userId ?? null;
  if (refereeId !== null && !isPositiveId(refereeId)) return fail("INVALID_USER_ID", 400);
  const expected = body.expectedUserId;
  if (expected !== undefined && expected !== null && !isPositiveId(expected)) return fail("INVALID_USER_ID", 400);

  try {
    await assignMatchReferee(matchId, user.id, refereeId, expected);
    return ok({ refereeAssigned: refereeId !== null });
  } catch (error) {
    return launchFailure(error, STATUSES, "MATCH_REFEREE_ASSIGN_FAILED");
  }
}
