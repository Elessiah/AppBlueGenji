import { getCurrentUser } from "@/lib/server/auth";
import { fail, ok } from "@/lib/server/http";
import { publicSessionUser } from "@/lib/server/public-session-user";
import { ACCOUNT_READ_RULE, enforceRateLimit } from "@/lib/server/api-guard";

export async function GET() {
  const user = await getCurrentUser();
  if (!user) {
    return fail("UNAUTHORIZED", 401);
  }
  const rateRefused = enforceRateLimit(ACCOUNT_READ_RULE, user.id);
  if (rateRefused) return rateRefused;

  // Forme publique explicite, jamais `AuthUser` entier (`public-session-user.ts`).
  return ok({ user: publicSessionUser(user) });
}
