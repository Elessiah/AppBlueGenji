import { clearSession } from "@/lib/server/auth";
import { ok } from "@/lib/server/http";
import { rejectCrossSiteRequest } from "@/lib/server/request-origin";

export async function POST(req: Request) {
  // Un site tiers déconnectait n'importe qui d'un simple formulaire : la route
  // ne lit aucun corps, seule la provenance est contrôlée.
  const crossSite = rejectCrossSiteRequest(req, { requireJson: false });
  if (crossSite) return crossSite;
  // **Jamais plafonnée** : elle n'efface que la session de l'appelant (une
  // suppression indexée, le coût de la lecture de session de toute route
  // connectée). Un plafond par réseau laissait un seul client d'une salle de
  // LAN garder ouvertes les sessions de tous sur des postes partagés.
  await clearSession();
  return ok({ success: true });
}
