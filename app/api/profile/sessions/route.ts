/**
 * Les autres sessions ouvertes du compte connecté.
 *
 * `GET` les compte, `DELETE` les ferme toutes sauf celle qui fait la demande —
 * le « déconnecter mes autres appareils » de `/profil`. Une session volée
 * restait sinon valide trente jours sans que la victime ait de quoi la fermer.
 */
import { countOtherSessions, currentTokenHash, getCurrentUser, revokeOtherSessions } from "@/lib/server/auth";
import { failureReason } from "@/lib/server/failure-reason";
import { fail, ok } from "@/lib/server/http";
import { ACCOUNT_READ_RULE, enforceRateLimit, throttleAccountSecurity } from "@/lib/server/api-guard";

export async function GET() {
  const user = await getCurrentUser();
  if (!user) return fail("UNAUTHORIZED", 401);
  const rateRefused = enforceRateLimit(ACCOUNT_READ_RULE, user.id);
  if (rateRefused) return rateRefused;
  try {
    return ok({ otherSessions: await countOtherSessions(user.id) });
  } catch (error) {
    console.error("[sessions] lecture impossible", failureReason(error));
    return fail("SESSIONS_READ_FAILED", 500);
  }
}

export async function DELETE() {
  const user = await getCurrentUser();
  if (!user) return fail("UNAUTHORIZED", 401);
  // Par session : une session volée ne peut pas épuiser le seau de la victime.
  const rateRefused = throttleAccountSecurity(user.id, await currentTokenHash());
  if (rateRefused) return rateRefused;
  try {
    return ok({ revoked: await revokeOtherSessions(user.id) });
  } catch (error) {
    console.error("[sessions] fermeture impossible", failureReason(error));
    return fail("SESSIONS_REVOKE_FAILED", 500);
  }
}
