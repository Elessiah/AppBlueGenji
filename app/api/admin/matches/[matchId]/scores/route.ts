import { getCurrentUser } from "@/lib/server/auth";
import { fail, ok } from "@/lib/server/http";
import { adminSaveMatchScores } from "@/lib/server/tournaments-service";
import { can } from "@/lib/shared/permissions";
import { readJsonBodyOrFallback } from "@/lib/server/request-body";
import { serviceErrorCode } from "@/lib/server/failure-reason";
import { parseAdminScoreBody } from "@/lib/shared/admin-score-body";
import { MAP_LIST_ERROR_CODES } from "@/lib/shared/match-maps";
import { announceStaffMatchAction } from "@/lib/server/tournaments/staff-action-logs";
import { enforceRateLimit, STAFF_WRITE_RULE } from "@/lib/server/api-guard";

export async function PATCH(req: Request, context: { params: Promise<{ matchId: string }> }) {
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
    forfeitTeamId?: unknown;
    doubleForfeit?: unknown;
    maps?: unknown;
  };

  // Un double forfait **tranche** la rencontre : il n'a rien d'un avancement à
  // noter. Il passe par `/resolve`, seule route qui propage dans le plateau —
  // l'accepter ici laisserait une rencontre « en cours » sans score ni équipe.
  if (body.doubleForfeit === true) return fail("DOUBLE_FORFEIT_RESOLVE_ONLY", 400);

  // Un forfait, ou le détail map par map dont le score se dérive
  // (`docs/features/MAP_SCORES.md`) — aucun score posé à la main. L'égalité
  // est permise ici : on enregistre l'avancement sans déclarer de vainqueur.
  const parsed = parseAdminScoreBody(body);
  if (!parsed.ok) return fail(parsed.error, 400);
  const entry = "maps" in parsed.value ? { maps: parsed.value.maps, userId: user.id } : parsed.value;

  try {
    // `autoValidationPaused` : la saisie suspend la validation d'office d'un
    // report seul (`SCORE_DISPUTE_LOCK.md`) — la notification le dit. L'arbitre
    // passé : s'il joue ce match, les autres membres du staff sont avertis.
    const autoValidationPaused = await adminSaveMatchScores(matchId_, entry, { id: user.id, pseudo: user.pseudo });
    // Validation suspendue : le tournoi seul, comme l'alerte ⚠️ d'un arbitre qui
    // joue ce match — la ligne ne doit pas désigner le match qu'il a suspendu.
    announceStaffMatchAction(matchId_, "SCORES_SAVED", "STAFF", { withoutMatch: autoValidationPaused });
    return ok({ autoValidationPaused });
  } catch (e) {
    // Le texte d'un pilote (valeur en double, requête) n'atteint ni la réponse
    // ni pm2 : réduit à son code (`serviceErrorCode`).
    const msg = serviceErrorCode(e, "ADMIN_SAVE_SCORES_FAILED");
    const status = MAP_LIST_ERROR_CODES.has(msg) ? 400 : SAVE_SCORES_ERROR_STATUS.get(msg);
    return fail(msg, status ?? 500);
  }
}

const SAVE_SCORES_ERROR_STATUS: ReadonlyMap<string, number> = new Map([
  ["MATCH_NOT_FOUND", 404],
  ["MATCH_ALREADY_COMPLETED", 409],
  ["MATCH_NOT_READY", 409],
  ["MATCH_NOT_IN_LAUNCH", 409],
  ["CANNOT_MODIFY_COMPLETED_DEPENDENT_MATCHES", 409],
  ["SCORE_EXCEEDS_MATCH_FORMAT", 400],
  ["SCORE_BELOW_MATCH_FORMAT", 400],
  // Forfait déclaré pour une équipe qui ne joue pas ce match : corps
  // invalide, pas une panne — le contrôle n'est possible qu'une fois le
  // match chargé, donc à l'intérieur du service.
  ["INVALID_FORFEIT_TEAM_ID", 400],
  // Saisie mal formée (`mapEntryOf`, jugée dès la lecture préalable) : un
  // corps invalide, pas une panne.
  ["INVALID_REQUEST", 400],
]);
