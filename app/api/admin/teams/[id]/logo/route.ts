import { getCurrentUser } from "@/lib/server/auth";
import { fail, ok } from "@/lib/server/http";
import { deleteStoredImage } from "@/lib/server/image-upload";
import { notifyTeamLogoRemoved } from "@/lib/server/logo-quarantine";
import { readJsonBodyOrFallback } from "@/lib/server/request-body";
import { validateModerationReasonBody } from "@/lib/shared/logo-quarantine";
import { publishStaffAction } from "@/lib/server/staff-audit";
import { removeTeamLogoAsModerator } from "@/lib/server/teams/identity";
import { can } from "@/lib/shared/permissions";
import { toDiskUploadPath } from "@/lib/shared/uploads";
import { discordInline } from "@/lib/shared/discord-text";
import { failureReason, unexpectedFailureCode } from "@/lib/server/failure-reason";
import { enforceRateLimit, STAFF_WRITE_RULE } from "@/lib/server/api-guard";

/**
 * Retire le logo d'une équipe, pour la modération (permission `moderation`) :
 * le geste qui éteint la responsabilité d'hébergeur de l'association après un
 * signalement de droit d'auteur. L'équipe garde tout le reste ; sa carte
 * retombe sur l'initiale de son nom.
 *
 * L'équipe en est prévenue en message privé (`notifyTeamLogoRemoved`). Depuis
 * le panneau des signalements, la suppression passe plutôt par
 * `/api/admin/reports/[id]/logo-removal`, qui la rattache au signalement.
 *
 * Le fichier est effacé du disque, donc du miroir des images au passage
 * suivant de sa synchronisation (`rclone sync`, suppression définitive).
 */
export async function DELETE(req: Request, context: { params: Promise<{ id: string }> }) {
  const user = await getCurrentUser();
  if (!user) return fail("UNAUTHORIZED", 401);
  const rateRefused = enforceRateLimit(STAFF_WRITE_RULE, user.id);
  if (rateRefused) return rateRefused;
  if (!can(user, "moderation")) return fail("FORBIDDEN", 403);

  const { id } = await context.params;
  const teamId = Number(id);
  if (!Number.isSafeInteger(teamId) || teamId <= 0) return fail("INVALID_TEAM_ID", 400);

  // Hors signalement, le motif saisi est le seul fait que le message puisse
  // exposer à l'équipe (DSA, art. 17.3.b) : il est exigé, avant toute écriture.
  const read = await readJsonBodyOrFallback(req, null);
  if ("refusal" in read) return read.refusal;
  const reason = validateModerationReasonBody(read.body);
  if (!reason.ok) return fail(reason.error, 400);

  try {
    const { teamName, removedLogoUrl, sharedWithOtherTeams } = await removeTeamLogoAsModerator(teamId);
    // Désigné par d'autres équipes, le fichier reste : il est aussi le leur.
    const toDelete = sharedWithOtherTeams ? null : toDiskUploadPath(removedLogoUrl);
    await deleteStoredImage(toDelete).catch((error) => {
      // La ligne ne désigne plus le fichier : il n'est plus servi par le site.
      // Un disque récalcitrant laisse un résidu, que l'on signale sans défaire
      // un retrait déjà effectif.
      console.error(`[moderation] fichier du logo non effacé : ${failureReason(error)}`);
    });
    publishStaffAction(`🧹 Logo de l'équipe « ${discordInline(teamName)} » retiré par le staff (modération).`, {
      id: user.id,
      pseudo: user.pseudo,
    }, { category: "moderation" });
    // L'équipe apprend la décision et le moyen d'y répondre (DSA art. 17) ;
    // hors de tout signalement, le message renvoie vers l'association.
    notifyTeamLogoRemoved(teamId, teamName, null, reason.reason);
    return ok({ success: true });
  } catch (error) {
    const message = (error as Error).message;
    if (message === "TEAM_NOT_FOUND") return fail(message, 404);
    if (message === "TEAM_HAS_NO_LOGO") return fail(message, 409);
    return fail(unexpectedFailureCode(error, "TEAM_LOGO_REMOVE_FAILED", "[moderation] retrait du logo impossible"), 500);
  }
}
