import { getCurrentUser } from "@/lib/server/auth";
import { fail, ok } from "@/lib/server/http";
import { adminResolveMatch, type AdminResolveEntry } from "@/lib/server/tournaments-service";
import { can } from "@/lib/shared/permissions";
import { readJsonBodyOrFallback } from "@/lib/server/request-body";
import { serviceErrorCode } from "@/lib/server/failure-reason";
import { parseAdminScoreBody } from "@/lib/shared/admin-score-body";
import { MAP_LIST_ERROR_CODES } from "@/lib/shared/match-maps";
import type { StaffActor } from "@/lib/shared/log-privacy";
import { enforceRateLimit, STAFF_WRITE_RULE } from "@/lib/server/api-guard";

export async function POST(req: Request, context: { params: Promise<{ matchId: string }> }) {
  const user = await getCurrentUser();
  if (!user) return fail("UNAUTHORIZED", 401);
  const rateRefused = enforceRateLimit(STAFF_WRITE_RULE, user.id);
  if (rateRefused) return rateRefused;
  if (!can(user, "tournaments")) return fail("FORBIDDEN", 403);

  const { matchId } = await context.params;
  const matchId_ = Number(matchId);
  if (!Number.isInteger(matchId_) || matchId_ <= 0) return fail("INVALID_MATCH_ID", 400);

  // Corps illisible : `{}`, que la validation refuse sous son code ; un corps
  // trop lourd (413) ou d'un autre type (415) rend son refus, jamais un 500.
  const read = await readJsonBodyOrFallback(req, {});
  if ("refusal" in read) return read.refusal;
  const body = read.body as {
    team1Score?: unknown;
    team2Score?: unknown;
    forfeitTeamId?: unknown;
    doubleForfeit?: unknown;
    maps?: unknown;
  };

  // Double forfait : les deux engagées déclarent forfait, la rencontre se clôt
  // sans vainqueur (`lib/shared/double-forfeit.ts`). Un booléen strict, et
  // exclusif de tout le reste : un corps qui porterait aussi des maps ou une
  // équipe dirait deux choses, et on ne choisit pas à la place de l'arbitre.
  // `null` vaut absence, comme pour les autres champs.
  if (body.doubleForfeit !== undefined && body.doubleForfeit !== null && body.doubleForfeit !== false) {
    if (body.doubleForfeit !== true) return fail("INVALID_REQUEST", 400);
    const mixed = [body.team1Score, body.team2Score, body.forfeitTeamId, body.maps].some(
      (value) => value !== undefined && value !== null,
    );
    if (mixed) return fail("DOUBLE_FORFEIT_EXCLUSIVE", 400);
    return resolve(matchId_, { doubleForfeit: true }, user);
  }

  // Un forfait, ou le détail map par map dont le score se dérive
  // (`docs/features/MAP_SCORES.md`) — aucun score posé à la main. L'égalité
  // n'est pas refusée d'office : c'est le **format de la manche** qui tranche
  // (`checkMatchScores` sur le score dérivé), en `DRAW_NOT_ALLOWED`.
  const parsed = parseAdminScoreBody(body);
  if (!parsed.ok) return fail(parsed.error, 400);
  return resolve(matchId_, "maps" in parsed.value ? { maps: parsed.value.maps, userId: user.id } : parsed.value, user);
}

// L'arbitre qui tranche : s'il joue la manche en litige, les autres membres du
// staff en sont avertis (`SCORE_DISPUTE_LOCK.md` § Arbitre qui joue). La trace
// du geste est la ligne « Match terminé » elle-même, qui dit « résultat validé
// par le staff » (`markResultValidatedByStaff`, `STAFF_ACTION_LOGS.md`).
async function resolve(matchId: number, entry: AdminResolveEntry, actor: StaffActor) {
  try {
    await adminResolveMatch(matchId, entry, { id: actor.id, pseudo: actor.pseudo });
    return ok({});
  } catch (e) {
    // Le texte d'un pilote (valeur en double, requête) n'atteint ni la réponse
    // ni pm2 : réduit à son code (`serviceErrorCode`).
    const msg = serviceErrorCode(e, "ADMIN_RESOLVE_FAILED");
    const status = MAP_LIST_ERROR_CODES.has(msg) ? 400 : RESOLVE_ERROR_STATUS.get(msg);
    return fail(msg, status ?? 500);
  }
}

const RESOLVE_ERROR_STATUS: ReadonlyMap<string, number> = new Map([
  ["MATCH_NOT_FOUND", 404],
  ["MATCH_ALREADY_COMPLETED", 409],
  ["MATCH_NOT_READY", 409],
  ["MATCH_NOT_IN_LAUNCH", 409],
  ["CANNOT_MODIFY_COMPLETED_DEPENDENT_MATCHES", 409],
  ["SCORE_EXCEEDS_MATCH_FORMAT", 400],
  ["SCORE_BELOW_MATCH_FORMAT", 400],
  ["DRAW_NOT_ALLOWED", 400],
  // Forfait déclaré pour une équipe qui ne joue pas ce match : corps
  // invalide, pas une panne — le contrôle n'est possible qu'une fois le
  // match chargé, donc à l'intérieur du service.
  ["INVALID_FORFEIT_TEAM_ID", 400],
  ["INVALID_REQUEST", 400],
]);
