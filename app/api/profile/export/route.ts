import { getCurrentUser } from "@/lib/server/auth";
import { fail } from "@/lib/server/http";
import { exportOwnData } from "@/lib/server/users/data-export";
import { DATA_EXPORT_ATTEMPT_RULE, DATA_EXPORT_RULE, enforceRateLimit, reserveRateLimit } from "@/lib/server/api-guard";

/**
 * Export RGPD des données personnelles (droit à la portabilité, art. 20).
 * Réservé au propriétaire du compte : ne renvoie que les données de
 * l'utilisateur authentifié, jamais celles d'un tiers. Livré en pièce jointe
 * JSON téléchargeable.
 */
export async function GET() {
  const user = await getCurrentUser();
  if (!user) return fail("UNAUTHORIZED", 401);
  // Seul un export **servi** compte : une panne rend sa place
  // (`reserveRateLimit`), sans quoi trois erreurs serveur fermaient le droit
  // d'accès une heure.
  const { refused, refund } = reserveRateLimit(DATA_EXPORT_RULE, user.id);
  if (refused) return refused;
  // Les tentatives, elles, ne se rendent jamais (`DATA_EXPORT_ATTEMPT_RULE`) :
  // une panne répétée ne relance pas sans borne la lecture la plus lourde.
  const attempts = enforceRateLimit(DATA_EXPORT_ATTEMPT_RULE, user.id);
  if (attempts) {
    refund();
    return attempts;
  }

  try {
    const data = await exportOwnData(user.id);
    const body = JSON.stringify(data, null, 2);
    const filename = `bluegenji-donnees-${user.id}.json`;

    return new Response(body, {
      status: 200,
      headers: {
        "content-type": "application/json; charset=utf-8",
        "content-disposition": `attachment; filename="${filename}"`,
        "cache-control": "no-store",
      },
    });
  } catch (error) {
    refund();
    const message = (error as Error).message;
    if (message === "PROFILE_NOT_FOUND") return fail(message, 404);
    // Un code seulement, jamais la phrase du pilote de base (adresse, requête).
    console.error("[profile-export] failed", message);
    return fail("EXPORT_FAILED", 500);
  }
}
