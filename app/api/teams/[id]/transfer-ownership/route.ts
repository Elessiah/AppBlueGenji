import { getCurrentUser } from "@/lib/server/auth";
import { fail, ok } from "@/lib/server/http";
import { TERMS_ACCEPTANCE_REQUIRED } from "@/lib/shared/terms-of-use";
import { getTeamDetail } from "@/lib/server/teams/detail";
import { transferTeamOwnership } from "@/lib/server/teams/roster";
import { readJsonBody } from "@/lib/server/request-body";
import { ACCOUNT_WRITE_RULE, enforceRateLimit } from "@/lib/server/api-guard";

export async function POST(req: Request, context: { params: Promise<{ id: string }> }) {
  const user = await getCurrentUser();
  if (!user) return fail("UNAUTHORIZED", 401);
  const rateRefused = enforceRateLimit(ACCOUNT_WRITE_RULE, user.id);
  if (rateRefused) return rateRefused;

  const { id } = await context.params;
  const teamId = Number(id);
  if (!Number.isInteger(teamId) || teamId <= 0) {
    return fail("INVALID_TEAM_ID", 400);
  }

  try {
    const body = (await readJsonBody(req)) as { newOwnerUserId?: number };
    if (!body.newOwnerUserId || !Number.isInteger(body.newOwnerUserId)) {
      return fail("MISSING_USER_ID", 400);
    }

    await transferTeamOwnership(user.id, teamId, body.newOwnerUserId);
    const detail = await getTeamDetail(teamId, user.id);
    return ok(detail);
  } catch (error) {
    const message = (error as Error).message;
    if (message === "FORBIDDEN") return fail(message, 403);
    if (message === TERMS_ACCEPTANCE_REQUIRED) return fail(message, 409);
    if (message === "MEMBER_NOT_FOUND") return fail(message, 404);
    if (message === "TRANSFER_TO_SELF") return fail(message, 400);
    if (message === "MEMBER_ACCOUNT_DELETED") return fail(message, 409);
    return fail(message || "TEAM_OWNERSHIP_TRANSFER_FAILED", 400);
  }
}
