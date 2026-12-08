import { afterEach, describe, expect, it, jest } from "@jest/globals";

jest.mock("@/lib/server/landing-service");

import { GET } from "@/app/api/landing/stats/route";
import { LANDING_READ_RULE, throttleNetwork } from "@/lib/server/api-guard";
import { getLandingStats } from "@/lib/server/landing-service";
import { resetRateLimit } from "@/lib/server/rate-limit";

/**
 * Les routes historiques de l'accueil comptent `LANDING_READ_RULE` **par
 * réseau** comme les pages ajoutées par PQ-2 : un client IPv6 n'a plus deux
 * plafonds dans le même seau, l'un par adresse, l'autre par /64 (revue PQ-2).
 */
const from = (ip: string) => new Request("https://bluegenji.test/api/landing/stats", { headers: { "x-forwarded-for": ip } });

afterEach(() => resetRateLimit());

describe("GET /api/landing/stats — plafond par réseau", () => {
  it("landingStats_ipv6SameSlash64_sharesQuotaWithOtherLandingRoutes", async () => {
    for (let i = 0; i < LANDING_READ_RULE.limit; i += 1) throttleNetwork(LANDING_READ_RULE, from("2001:db8:1:2::1"));

    const response = await GET(from("2001:db8:1:2::2"));

    expect(response.status).toBe(429);
    expect(getLandingStats).not.toHaveBeenCalled();
  });
});
