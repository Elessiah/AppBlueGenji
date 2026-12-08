import { getCurrentUser } from "@/lib/server/auth";
import { fail, ok } from "@/lib/server/http";
import { claimGhostTeam } from "@/lib/server/ghost-teams-service";
import { getUserIdByPseudo } from "@/lib/server/users/roles";
import { can } from "@/lib/shared/permissions";
import { readJsonObject } from "@/lib/server/request-body";
import { enforceRateLimit, STAFF_WRITE_RULE } from "@/lib/server/api-guard";
import { failureReason } from "@/lib/server/failure-reason";

/**
 * **Propose** une équipe fantôme à un joueur réel. Réservé à la permission
 * `tournaments`. Rien n'est attribué ici : le joueur reçoit une invitation, et
 * ce n'est qu'en l'acceptant qu'il devient OWNER et que l'équipe cesse d'être
 * fantôme (`claimGhostTeam`). Sans cela, un arbitre pouvait faire d'un free
 * agent l'engagé d'un tournoi vivant — et lire ainsi ses contacts — sans qu'il
 * ait rien demandé.
 */
export async function POST(req: Request, context: { params: Promise<{ id: string }> }) {
  const user = await getCurrentUser();
  if (!user) return fail("UNAUTHORIZED", 401);
  if (!can(user, "tournaments")) return fail("FORBIDDEN", 403);
  // Geste du staff : seau du staff, pas celui des gestes de joueur.
  const rateRefused = enforceRateLimit(STAFF_WRITE_RULE, user.id);
  if (rateRefused) return rateRefused;

  const { id } = await context.params;
  const teamId = Number(id);
  if (!Number.isInteger(teamId) || teamId <= 0) {
    return fail("INVALID_TEAM_ID", 400);
  }

  const read = await readJsonObject(req, "INVALID_BODY");
  if ("refusal" in read) return fail(read.refusal, 400);
  const pseudo = typeof read.body.pseudo === "string" ? read.body.pseudo.trim() : "";
  if (!pseudo) return fail("INVALID_PSEUDO", 400);

  try {
    const newOwnerId = await getUserIdByPseudo(pseudo);
    if (!newOwnerId) return fail("USER_NOT_FOUND", 404);

    await claimGhostTeam(teamId, newOwnerId, user.id);
    return ok({ success: true, invitedUserId: newOwnerId });
  } catch (error) {
    const message = (error as Error).message;
    if (message === "TEAM_NOT_FOUND" || message === "USER_NOT_FOUND") return fail(message, 404);
    if (
      message === "NOT_A_GHOST_TEAM"
      || message === "USER_ALREADY_IN_TEAM"
      || message === "GHOST_CLAIM_ALREADY_PROPOSED"
    ) {
      return fail(message, 409);
    }
    if (message === "TEAM_ALREADY_DELETED") return fail(message, 409);
    // Jamais le message du pilote dans la réponse : un code seul.
    console.error("[teams] proposition d'équipe fantôme impossible", failureReason(error));
    return fail("TEAM_CLAIM_FAILED", 500);
  }
}
