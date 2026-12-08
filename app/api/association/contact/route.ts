import { getCurrentUser } from "@/lib/server/auth";
import { can } from "@/lib/shared/permissions";
import { serviceErrorCode } from "@/lib/server/failure-reason";
import { fail, ok } from "@/lib/server/http";
import { getContactInfo, setContactInfo } from "@/lib/server/contact-service";
import { readJsonBody } from "@/lib/server/request-body";
import { toPublicContact } from "@/lib/shared/contact";
import { enforceRateLimit, LANDING_READ_RULE, STAFF_WRITE_RULE, throttleNetwork } from "@/lib/server/api-guard";

/**
 * Lecture publique : le courriel part **encodé**, comme dans le pied de page
 * (`lib/shared/obfuscated-contact.ts`) — une route anonyme qui le rendrait en
 * clair serait le chemin le plus court pour un robot.
 */
export async function GET(req: Request) {
  // Lecture publique de la vitrine, par réseau (`LANDING_READ_RULE`).
  const throttled = throttleNetwork(LANDING_READ_RULE, req);
  if (throttled) return throttled;
  const contact = await getContactInfo();
  return ok({ contact: toPublicContact(contact) });
}

export async function PUT(req: Request) {
  const user = await getCurrentUser();
  if (!user) return fail("UNAUTHORIZED", 401);
  const rateRefused = enforceRateLimit(STAFF_WRITE_RULE, user.id);
  if (rateRefused) return rateRefused;
  if (!can(user, "showcase")) return fail("FORBIDDEN", 403);

  let body: { email?: unknown; discordTag?: unknown; discordUrl?: unknown };
  try {
    body = (await readJsonBody(req)) as typeof body;
  } catch {
    return fail("INVALID_BODY", 400);
  }

  try {
    const contact = await setContactInfo({
      email: typeof body.email === "string" ? body.email : "",
      discordTag: typeof body.discordTag === "string" ? body.discordTag : "",
      discordUrl: typeof body.discordUrl === "string" ? body.discordUrl : "",
    });
    return ok({ contact });
  } catch (e) {
    return fail(serviceErrorCode(e, "CONTACT_UPDATE_FAILED"), 400);
  }
}
