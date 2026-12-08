import { getCurrentUser } from "@/lib/server/auth";
import { fail, ok } from "@/lib/server/http";
import { deleteTournament } from "@/lib/server/tournaments-service";
import { publishStaffAction } from "@/lib/server/staff-audit";
import { formatTournamentDeletedLog } from "@/lib/shared/bot-logs";
import { unexpectedFailureCode } from "@/lib/server/failure-reason";
import { enforceRateLimit, STAFF_WRITE_RULE } from "@/lib/server/api-guard";

/**
 * Supprime définitivement un tournoi et tout ce qui lui appartient (matchs,
 * inscriptions, classements, phases). Aucune équipe ni aucun joueur n'est
 * touché — voir `lib/server/tournaments/deletion.ts`.
 *
 * Réservé aux **administrateurs**, et non au staff `tournaments` : la
 * suppression n'est pas un acte de gestion de tournoi mais le cran au-dessus,
 * irréversible et sans trace. C'est le seul endroit du projet où le test porte
 * volontairement sur `isAdmin` plutôt que sur une permission scopée.
 */
export async function DELETE(_: Request, context: { params: Promise<{ id: string }> }) {
  const user = await getCurrentUser();
  if (!user) return fail("UNAUTHORIZED", 401);
  const rateRefused = enforceRateLimit(STAFF_WRITE_RULE, user.id);
  if (rateRefused) return rateRefused;
  if (user.isAdmin !== true) return fail("FORBIDDEN", 403);

  const { id } = await context.params;
  const tournamentId = Number(id);
  if (!Number.isInteger(tournamentId) || tournamentId <= 0) {
    return fail("INVALID_TOURNAMENT_ID", 400);
  }

  try {
    const deleted = await deleteTournament(tournamentId);

    // Une suppression définitive ne laisse rien derrière elle : la trace côté
    // bot est le seul journal qui subsiste — l'auteur y est « le staff », et
    // nommé dans pm2. L'échec d'envoi est avalé : le bot est optionnel, et le
    // tournoi est déjà supprimé.
    publishStaffAction(
      formatTournamentDeletedLog({ tournament: { id: deleted.id, name: deleted.name } }),
      { id: user.id, pseudo: user.pseudo },
      { category: "admin", tournamentId: deleted.id },
    );

    return ok({ deleted });
  } catch (error) {
    const message = (error as Error).message;
    if (message === "TOURNAMENT_NOT_FOUND") return fail(message, 404);

    // Le message d'une erreur mysql2 n'est jamais vide : le renvoyer tel quel
    // afficherait « Deadlock found when trying to get lock » dans une interface
    // entièrement en français, et exposerait le moteur. Il reste dans les
    // journaux du serveur, où il sert à quelque chose.
    return fail(unexpectedFailureCode(error, "TOURNAMENT_DELETE_FAILED", `[tournaments] suppression du tournoi ${tournamentId} échouée`), 500);
  }
}
