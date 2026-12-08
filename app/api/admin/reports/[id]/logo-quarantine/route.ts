import { getCurrentUser } from "@/lib/server/auth";
import { fail, ok } from "@/lib/server/http";
import { hideTeamLogo, hideUserAvatarForReport } from "@/lib/server/logo-quarantine";
import { can } from "@/lib/shared/permissions";
import { readJsonBodyOrFallback } from "@/lib/server/request-body";
import { unexpectedFailureCode } from "@/lib/server/failure-reason";
import { enforceRateLimit, STAFF_WRITE_RULE } from "@/lib/server/api-guard";

const TEAM_ERRORS = new Set(["TEAM_NOT_TARGETED", "TEAM_HAS_NO_LOGO", "LOGO_CHANGED", "LOGO_NOT_MOVABLE", "LOGO_FILE_MISSING"]);
const USER_ERRORS = new Set(["USER_NOT_TARGETED", "USER_HAS_NO_AVATAR", "AVATAR_CHANGED", "AVATAR_NOT_MOVABLE", "AVATAR_FILE_MISSING"]);

/**
 * Masque l'image (logo d'équipe ou avatar de joueur) d'une cible visée par ce
 * signalement, dans l'attente d'une contestation
 * (`lib/shared/logo-quarantine.ts`). Corps : `{ targetType: "TEAM" | "USER", targetId: number }`.
 */
export async function POST(req: Request, context: { params: Promise<{ id: string }> }) {
  const user = await getCurrentUser();
  if (!user) return fail("UNAUTHORIZED", 401);
  const rateRefused = enforceRateLimit(STAFF_WRITE_RULE, user.id);
  if (rateRefused) return rateRefused;
  if (!can(user, "moderation")) return fail("FORBIDDEN", 403);

  const { id } = await context.params;
  const reportId = Number(id);
  if (!Number.isSafeInteger(reportId) || reportId <= 0) return fail("INVALID_REPORT_ID", 400);
  const read = await readJsonBodyOrFallback(req, {});
  if ("refusal" in read) return read.refusal;
  const body = read.body as { targetType?: unknown; targetId?: unknown };
  const targetType = body.targetType;
  if (targetType !== "TEAM" && targetType !== "USER") return fail("INVALID_TARGET_TYPE", 400);
  const targetId = Number(body.targetId);
  if (!Number.isSafeInteger(targetId) || targetId <= 0) return fail("INVALID_TARGET_ID", 400);

  try {
    const quarantine =
      targetType === "TEAM"
        ? await hideTeamLogo(reportId, targetId, { userId: user.id, pseudo: user.pseudo })
        : await hideUserAvatarForReport(reportId, targetId, { userId: user.id, pseudo: user.pseudo });
    return ok({ quarantine }, 201);
  } catch (error) {
    const message = (error as Error).message;
    if (message === "REPORT_NOT_FOUND") return fail(message, 404);
    if (TEAM_ERRORS.has(message) || USER_ERRORS.has(message)) return fail(message, 409);
    return fail(unexpectedFailureCode(error, "LOGO_HIDE_FAILED", "[moderation] masquage de l'image impossible"), 500);
  }
}
