import { getCurrentUser } from "@/lib/server/auth";
import { fail, ok } from "@/lib/server/http";
import { applyEndurancePenalty } from "@/lib/server/tournaments-service";
import { checkEndurancePenalty } from "@/lib/shared/endurance-penalty";
import { can } from "@/lib/shared/permissions";
import { readJsonBodyOrFallback } from "@/lib/server/request-body";
import { runOnceForBody } from "@/lib/server/idempotency";
import { enforceRateLimit, STAFF_WRITE_RULE } from "@/lib/server/api-guard";

/**
 * Inflige une pénalité de points d'endurance à un engagé (mode « BlueGenji
 * Survie », `docs/features/ENDURANCE_PENALTIES.md`).
 *
 * **Arbitrage uniquement** (`tournaments`) : c'est une sanction, pas un geste
 * d'engagé. Un représentant d'équipe peut déclarer *son* abandon, il ne se
 * pénalise pas lui-même — et surtout n'en pénalise pas une autre.
 */
export async function POST(req: Request, context: { params: Promise<{ id: string }> }) {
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
  const body = read.body as {
    teamId?: unknown;
    points?: unknown;
    reason?: unknown;
    /** Clé du geste (`lib/server/idempotency.ts`) : un renvoi n'inflige pas deux fois. */
    requestKey?: unknown;
  };

  const teamId = Number(body.teamId);
  if (!Number.isInteger(teamId) || teamId <= 0) return fail("INVALID_TEAM", 400);

  // Le corps arrive du réseau : `points` peut être une chaîne, `reason` peut
  // manquer. La règle, elle, est celle du module partagé — le formulaire n'en
  // est que la première passe.
  const points = Number(body.points);
  const reason = typeof body.reason === "string" ? body.reason : "";
  const violation = checkEndurancePenalty(points, reason);
  if (violation !== null) return fail(violation, 400);

  try {
    // Une réponse perdue après l'écriture laissait l'arbitre renvoyer la même
    // sanction : comptée deux fois, elle pouvait éliminer l'engagé.
    // Portée = route + arbitre (plafond de 100 entrées tous engagés confondus),
    // la cible distingue les entrées.
    await runOnceForBody(
      `endurance-penalty:${user.id}`,
      body,
      () => applyEndurancePenalty(tournamentId, teamId, points, reason, user.id),
      { target: `${tournamentId}:${teamId}` },
    );
    return ok({ success: true });
  } catch (error) {
    const message = (error as Error).message;
    if (
      message === "NOT_BG_SURVIE" ||
      message === "TOURNAMENT_NOT_RUNNING" ||
      message === "ENDURANCE_PLAYOFFS_STARTED" ||
      message === "TEAM_ALREADY_OUT" ||
      message === "INVALID_PENALTY"
    ) {
      return fail(message, 400);
    }
    if (message === "TEAM_NOT_IN_TOURNAMENT") return fail(message, 404);
    // Table des sanctions absente (création avalée par `database/schema/standings.ts`) : le
    // service est indisponible, la demande n'avait rien de faux.
    if (message === "PENALTIES_UNAVAILABLE") return fail(message, 503);
    return fail(message || "PENALTY_FAILED", 500);
  }
}
