import { ok } from "@/lib/server/http";
import { LANDING_READ_RULE, throttleNetwork } from "@/lib/server/api-guard";
import { getLandingLive } from "@/lib/server/landing-service";

/**
 * `revalidate` n'a aucun effet à côté de `force-dynamic` : la route est
 * recalculée à chaque appel. La mutualisation se fait en amont, dans
 * `landing-service` (cache mémoire à vol unique) — d'où un plafond de débit
 * ici, seul rempart restant contre une boucle côté client.
 */
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const throttled = throttleNetwork(LANDING_READ_RULE, req);
  if (throttled) return throttled;

  const live = await getLandingLive();
  return ok({ live });
}
