import { getCurrentUser } from "@/lib/server/auth";
import { serviceErrorCode } from "@/lib/server/failure-reason";
import { fail, ok } from "@/lib/server/http";
import { TERMS_ACCEPTANCE_REQUIRED } from "@/lib/shared/terms-of-use";
import { cancelInvitation, respondToInvitation } from "@/lib/server/teams/invitations";
import { JOIN_CONFLICTS } from "@/lib/server/team-invite-roles";
import { readJsonBody } from "@/lib/server/request-body";
import { can } from "@/lib/shared/permissions";
import { ACCOUNT_WRITE_RULE, enforceRateLimit, STAFF_WRITE_RULE } from "@/lib/server/api-guard";

const RESPOND_FAILED = "INVITATION_RESPOND_FAILED";
const CANCEL_FAILED = "INVITATION_CANCEL_FAILED";

/** Refus non nommé : 500 pour le code de repli (panne), 400 pour un code du service. */
function fallbackStatus(message: string, fallback: string): number {
  return message === fallback ? 500 : 400;
}

/** Statut des refus nommés de `respondToInvitation`. */
const RESPOND_STATUS: Readonly<Record<string, number>> = {
  FORBIDDEN: 403,
  [TERMS_ACCEPTANCE_REQUIRED]: 409,
  INVITATION_NOT_FOUND: 404,
  INVITATION_NOT_PENDING: 409,
  USER_ALREADY_IN_TEAM: 409,
};

function respondStatus(message: string): number {
  if (Object.hasOwn(RESPOND_STATUS, message)) return RESPOND_STATUS[message];
  return JOIN_CONFLICTS.has(message) ? 409 : fallbackStatus(message, RESPOND_FAILED);
}

/** Accepte ou refuse une invitation/demande en attente. Body: { accept: boolean }. */
export async function POST(req: Request, context: { params: Promise<{ id: string }> }) {
  const user = await getCurrentUser();
  if (!user) return fail("UNAUTHORIZED", 401);
  const rateRefused = enforceRateLimit(ACCOUNT_WRITE_RULE, user.id);
  if (rateRefused) return rateRefused;

  const { id } = await context.params;
  const invitationId = Number(id);
  if (!Number.isInteger(invitationId) || invitationId <= 0) return fail("INVALID_INVITATION_ID", 400);

  try {
    const body = (await readJsonBody(req)) as { accept?: boolean };
    await respondToInvitation(user.id, invitationId, Boolean(body.accept));
    return ok({ ok: true });
  } catch (error) {
    const message = serviceErrorCode(error, RESPOND_FAILED);
    return fail(message, respondStatus(message));
  }
}

/**
 * Retire une invitation (gestion de l'équipe) ou une demande d'adhésion (son
 * auteur) encore en attente — et, pour le staff `tournaments`, une reprise de
 * fantôme qu'il a proposée. Voir `cancelInvitation`.
 */
export async function DELETE(_: Request, context: { params: Promise<{ id: string }> }) {
  const user = await getCurrentUser();
  if (!user) return fail("UNAUTHORIZED", 401);
  // Le staff `tournaments` retire ici les reprises de fantôme qu'il a
  // proposées : son seau (`STAFF_WRITE_RULE`), comme la proposition.
  const managesGhostTeams = can(user, "tournaments");
  const rateRefused = enforceRateLimit(managesGhostTeams ? STAFF_WRITE_RULE : ACCOUNT_WRITE_RULE, user.id);
  if (rateRefused) return rateRefused;

  const { id } = await context.params;
  const invitationId = Number(id);
  if (!Number.isInteger(invitationId) || invitationId <= 0) return fail("INVALID_INVITATION_ID", 400);

  try {
    await cancelInvitation(user.id, invitationId, managesGhostTeams);
    return ok({ ok: true });
  } catch (error) {
    const message = serviceErrorCode(error, CANCEL_FAILED);
    if (message === "FORBIDDEN") return fail(message, 403);
    if (message === "INVITATION_NOT_FOUND") return fail(message, 404);
    if (message === "INVITATION_NOT_PENDING") return fail(message, 409);
    return fail(message, fallbackStatus(message, CANCEL_FAILED));
  }
}
