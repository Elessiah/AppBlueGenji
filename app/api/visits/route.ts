import { getCurrentUser } from "@/lib/server/auth";
import { requestClientIp, throttleNetwork, VISIT_REQUEST_RULE } from "@/lib/server/api-guard";
import { ok } from "@/lib/server/http";
import {
  maintainSiteVisitRetention,
  recordSiteVisit,
  syncSiteVisitStatsToBot,
} from "@/lib/server/site-visits-service";
import { SMALL_JSON_BODY_MAX_BYTES, readJsonBody } from "@/lib/server/request-body";
import { audienceOptOutFromHeaders } from "@/lib/shared/site-visits";

export const dynamic = "force-dynamic";

/**
 * Enregistre une visite du site. Appelé par `<VisitTracker />` à chaque
 * chargement de page ; le service regroupe les chargements d'une même fenêtre de
 * session, si bien qu'un rafraîchissement ne gonfle pas le compteur.
 *
 * Public par nécessité (les visiteurs anonymes comptent), et volontairement
 * silencieux : une erreur d'enregistrement renvoie `recorded: false` plutôt
 * qu'un statut d'échec, pour ne jamais faire remonter d'erreur dans la console
 * d'un visiteur.
 */
export async function POST(req: Request) {
  // Entretien des durées de conservation, que la visite soit enregistrée ou
  // non : sinon les durées annoncées ne tiendraient plus sans visite comptée.
  void maintainSiteVisitRetention();

  // Opposition (GPC, DNT ou choix fait sur `/rgpd#audience`) : relue ici, le
  // serveur ne se fiant pas au seul navigateur. Rien n'est calculé ni écrit —
  // pas même un décompte du plafond de débit, qui garde l'IP en mémoire.
  if (audienceOptOutFromHeaders(req.headers)) return ok({ recorded: false });

  const ip = requestClientIp(req);
  // Par réseau (IPv4, ou `/64` en IPv6), jamais par adresse IPv6 complète : les
  // textes légaux ne déclarent que ces réseaux en mémoire.
  const throttled = throttleNetwork(VISIT_REQUEST_RULE, req);
  if (throttled) return throttled;

  let path: unknown = "/";
  try {
    const body = (await readJsonBody(req, SMALL_JSON_BODY_MAX_BYTES)) as { path?: unknown };
    path = body?.path;
  } catch {
    // Corps absent ou illisible : on enregistre quand même la visite, sur `/`.
  }

  try {
    const user = await getCurrentUser();
    const { recorded } = await recordSiteVisit({
      userId: user?.id ?? null,
      ip,
      userAgent: req.headers.get("user-agent"),
      path,
    });

    // Les compteurs n'ont bougé que si une visite a été créée : on ne réveille
    // le bot que dans ce cas, et au plus une fois par cadence.
    if (recorded) {
      void syncSiteVisitStatsToBot().catch(() => {
        // Meilleur effort, déjà dégradé côté bot-integration.
      });
    }

    return ok({ recorded });
  } catch {
    return ok({ recorded: false });
  }
}
