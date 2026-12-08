import { getCurrentUser } from "@/lib/server/auth";
import { fail, ok } from "@/lib/server/http";
import { listContestableReports } from "@/lib/server/content-reports";
import { ACCOUNT_READ_RULE, enforceRateLimit } from "@/lib/server/api-guard";

/** Signalements qui visent l'appelant, ou une équipe dont il est membre (choix de la contestation). */
export async function GET() {
  const user = await getCurrentUser();
  if (!user) return fail("UNAUTHORIZED", 401);
  const rateRefused = enforceRateLimit(ACCOUNT_READ_RULE, user.id);
  if (rateRefused) return rateRefused;
  return ok({ reports: await listContestableReports(user.id) });
}
