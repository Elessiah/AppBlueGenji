import { getCurrentUser } from "@/lib/server/auth";
import { fail, ok } from "@/lib/server/http";
import { listUserInvitations } from "@/lib/server/teams/invitations";
import { ACCOUNT_READ_RULE, enforceRateLimit } from "@/lib/server/api-guard";

/** Invitations (INVITE) en attente adressées au joueur connecté. */
export async function GET() {
  const user = await getCurrentUser();
  if (!user) return fail("UNAUTHORIZED", 401);
  const rateRefused = enforceRateLimit(ACCOUNT_READ_RULE, user.id);
  if (rateRefused) return rateRefused;

  const invitations = await listUserInvitations(user.id);
  return ok({ invitations });
}
