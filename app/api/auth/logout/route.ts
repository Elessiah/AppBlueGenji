import { clearSession } from "@/lib/server/auth";
import { ok } from "@/lib/server/http";
import { rejectCrossSiteRequest } from "@/lib/server/request-origin";
import { LOGOUT_RULE, throttleNetwork } from "@/lib/server/api-guard";

export async function POST(req: Request) {
  // Un site tiers déconnectait n'importe qui d'un simple formulaire : la route
  // ne lit aucun corps, seule la provenance est contrôlée.
  const crossSite = rejectCrossSiteRequest(req, { requireJson: false });
  if (crossSite) return crossSite;
  // Par réseau (`LOGOUT_RULE`) : refusée, la session reste et l'écran le dit.
  const throttled = throttleNetwork(LOGOUT_RULE, req);
  if (throttled) return throttled;

  await clearSession();
  return ok({ success: true });
}
