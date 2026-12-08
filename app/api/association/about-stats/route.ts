import { getCurrentUser } from "@/lib/server/auth";
import { can } from "@/lib/shared/permissions";
import { serviceErrorCode } from "@/lib/server/failure-reason";
import { fail, ok } from "@/lib/server/http";
import { createAboutStat, findAboutStat, listAboutStats } from "@/lib/server/about-stats-service";
import { readJsonObject } from "@/lib/server/request-body";
import { runOnceForBody } from "@/lib/server/idempotency";
import { enforceRateLimit, LANDING_READ_RULE, STAFF_WRITE_RULE, throttleNetwork } from "@/lib/server/api-guard";

export async function GET(req: Request) {
  // Lecture publique de la vitrine, par réseau (`LANDING_READ_RULE`).
  const throttled = throttleNetwork(LANDING_READ_RULE, req);
  if (throttled) return throttled;
  const stats = await listAboutStats();
  return ok({ stats });
}

export async function POST(req: Request) {
  const user = await getCurrentUser();
  if (!user) return fail("UNAUTHORIZED", 401);
  const rateRefused = enforceRateLimit(STAFF_WRITE_RULE, user.id);
  if (rateRefused) return rateRefused;
  if (!can(user, "showcase")) return fail("FORBIDDEN", 403);

  // Corps illisible, trop lourd (413), non JSON (415), ou JSON qui n'est pas un objet.
  const read = await readJsonObject(req, "INVALID_BODY");
  if ("refusal" in read) return fail(read.refusal, 400);
  const body = read.body as { value?: unknown; valueEn?: unknown; label?: unknown; labelEn?: unknown; requestKey?: unknown };

  try {
    // Un renvoi du même ajout (réponse perdue) rend la carte déjà créée au
    // lieu d'en créer une seconde (`lib/server/idempotency.ts`) — relue d'abord :
    // supprimée entre-temps, elle est recréée plutôt que rendue.
    const stat = await runOnceForBody(`about-stat-create:${user.id}`, body, () =>
      createAboutStat({
        value: typeof body.value === "string" ? body.value : "",
        // Un type qui n'est pas un texte est refusé par la validation (`VALUE_EN_INVALID`).
        valueEn: body.valueEn ?? null,
        label: typeof body.label === "string" ? body.label : "",
        labelEn: typeof body.labelEn === "string" ? body.labelEn : null,
      }),
      { fresh: (created) => findAboutStat(created.id) },
    );
    return ok({ stat }, 201);
  } catch (e) {
    return fail(serviceErrorCode(e, "ABOUT_STAT_CREATE_FAILED"), 400);
  }
}
