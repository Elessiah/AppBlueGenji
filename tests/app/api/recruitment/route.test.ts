import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";

jest.mock("@/lib/server/auth");
jest.mock("@/lib/server/recruitment-service");

import { GET, POST } from "@/app/api/recruitment/route";
import { PUT, DELETE } from "@/app/api/recruitment/[id]/route";
import { PUT as REORDER } from "@/app/api/recruitment/reorder/route";
import { GET as HIGHLIGHT } from "@/app/api/recruitment/highlight/route";
import { getCurrentUser } from "@/lib/server/auth";
import * as service from "@/lib/server/recruitment-service";
import { resetIdempotencyForTests } from "@/lib/server/idempotency";
import { LANDING_READ_RULE, RECRUITMENT_HIGHLIGHT_RULE } from "@/lib/server/api-guard";
import { consumeRateLimit, resetRateLimit, type RateLimitRule } from "@/lib/server/rate-limit";
import type { RecruitmentAd } from "@/lib/shared/recruitment";
import { authUser } from "../../../helpers/auth-user";

const admin = authUser({ id: 1, isAdmin: true });
const normalUser = authUser({ id: 2, isAdmin: false });
// Rôle scopé : accès recrutement sans être administrateur.
const recruteur = { id: 3, isAdmin: false, roles: ["RECRUTEUR"] } as Awaited<
  ReturnType<typeof getCurrentUser>
>;
// Rôle scopé sur un autre domaine : ne doit PAS ouvrir le recrutement.
const arbitre = { id: 4, isAdmin: false, roles: ["ARBITRE"] } as Awaited<
  ReturnType<typeof getCurrentUser>
>;

const sampleAd: RecruitmentAd = {
  id: 5,
  title: "Recherche arbitre",
  titleEn: "Looking for referees",
  rolesEn: null,
  bodyEn: null,
  teamName: null,
  domain: "AUTRE",
  roles: null,
  body: null,
  contactUrl: null,
  contactDiscord: null,
  contactDiscordId: null,
  contactPreferred: "AUTO",
  priority: "OPTIONAL",
  active: true,
};

function jsonReq(method: string, body: unknown) {
  return new Request("http://localhost/api/recruitment", {
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

function params(id: string) {
  return { params: Promise.resolve({ id }) };
}

beforeEach(() => {
  jest.clearAllMocks();
  resetRateLimit();
});

/** Requête d'un visiteur derrière l'adresse `ip` (en-tête du mandataire). */
function fromIp(ip: string): Request {
  return new Request("http://localhost/", { headers: { "x-forwarded-for": ip } });
}

function drain(rule: RateLimitRule, key: string) {
  for (let i = 0; i < rule.limit; i += 1) consumeRateLimit(rule, key);
}

describe("lectures publiques — plafond par réseau", () => {
  it("GET_networkOverLimit_returns429WithoutReadingAds", async () => {
    drain(LANDING_READ_RULE, "203.0.113.7");

    const res = await GET(fromIp("203.0.113.7"));

    expect(res.status).toBe(429);
    expect(res.headers.get("Retry-After")).not.toBeNull();
    expect(await res.json()).toEqual({ error: "TOO_MANY_REQUESTS" });
    expect(service.listRecruitmentAds).not.toHaveBeenCalled();
  });

  it("HIGHLIGHT_networkOverLimit_returns429", async () => {
    drain(RECRUITMENT_HIGHLIGHT_RULE, "203.0.113.7");

    const res = await HIGHLIGHT(fromIp("203.0.113.7"));

    expect(res.status).toBe(429);
    expect(service.getRecruitmentSpotlight).not.toHaveBeenCalled();
  });

  it("GET_otherNetwork_stillServed", async () => {
    drain(LANDING_READ_RULE, "203.0.113.7");
    jest.mocked(getCurrentUser).mockResolvedValue(null);
    jest.mocked(service.listRecruitmentAds).mockResolvedValue([]);

    const res = await GET(fromIp("198.51.100.9"));

    expect(res.status).toBe(200);
  });
});
afterEach(() => {
  jest.restoreAllMocks();
});

describe("GET /api/recruitment", () => {
  it("returns active ads for anonymous visitors", async () => {
    jest.mocked(getCurrentUser).mockResolvedValue(null);
    jest.mocked(service.listRecruitmentAds).mockResolvedValue([sampleAd]);

    const res = await GET(new Request("http://localhost/"));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ads: [sampleAd] });
    // Les visiteurs ne voient pas les brouillons.
    expect(service.listRecruitmentAds).toHaveBeenCalledWith(false);
  });

  it("includes inactive ads for admins", async () => {
    jest.mocked(getCurrentUser).mockResolvedValue(admin);
    jest.mocked(service.listRecruitmentAds).mockResolvedValue([]);

    await GET(new Request("http://localhost/"));
    expect(service.listRecruitmentAds).toHaveBeenCalledWith(true);
  });
});

describe("POST /api/recruitment", () => {
  it("rejects anonymous users with 401", async () => {
    jest.mocked(getCurrentUser).mockResolvedValue(null);
    expect((await POST(jsonReq("POST", { title: "X" }))).status).toBe(401);
  });

  it("rejects non-admins with 403", async () => {
    jest.mocked(getCurrentUser).mockResolvedValue(normalUser);
    expect((await POST(jsonReq("POST", { title: "X" }))).status).toBe(403);
  });

  it("rejects a role scoped to another domain (ARBITRE) with 403", async () => {
    jest.mocked(getCurrentUser).mockResolvedValue(arbitre);
    expect((await POST(jsonReq("POST", { title: "X" }))).status).toBe(403);
    expect(service.createRecruitmentAd).not.toHaveBeenCalled();
  });

  it("creates an ad for admins", async () => {
    jest.mocked(getCurrentUser).mockResolvedValue(admin);
    jest.mocked(service.createRecruitmentAd).mockResolvedValue(sampleAd);

    const res = await POST(jsonReq("POST", { title: "Recherche TANK" }));
    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ ad: sampleAd });
  });

  it("creates an ad for a scoped RECRUTEUR (non-admin)", async () => {
    jest.mocked(getCurrentUser).mockResolvedValue(recruteur);
    jest.mocked(service.createRecruitmentAd).mockResolvedValue(sampleAd);

    const res = await POST(jsonReq("POST", { title: "Recherche TANK" }));
    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ ad: sampleAd });
  });

  it("returns 400 with the validation error message", async () => {
    jest.mocked(getCurrentUser).mockResolvedValue(admin);
    jest.mocked(service.createRecruitmentAd).mockRejectedValue(new Error("INVALID_DOMAIN"));
    const res = await POST(jsonReq("POST", { title: "X", domain: "LOL" }));
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "INVALID_DOMAIN" });
  });

  it("forwards the Discord contact and preferred channel to the service", async () => {
    jest.mocked(getCurrentUser).mockResolvedValue(admin);
    jest.mocked(service.createRecruitmentAd).mockResolvedValue(sampleAd);

    await POST(
      jsonReq("POST", {
        title: "Recherche caster",
        contactDiscord: "marie#0001",
        contactDiscordId: "123456789012345678",
        contactPreferred: "DISCORD",
      }),
    );
    expect(service.createRecruitmentAd).toHaveBeenCalledWith(
      expect.objectContaining({
        contactDiscord: "marie#0001",
        contactDiscordId: "123456789012345678",
        contactPreferred: "DISCORD",
      }),
    );
  });

  it("forwards the priority to the service, and nothing named highlight", async () => {
    jest.mocked(getCurrentUser).mockResolvedValue(admin);
    jest.mocked(service.createRecruitmentAd).mockResolvedValue(sampleAd);

    await POST(jsonReq("POST", { title: "Urgent", priority: "PRIORITY", highlight: "MODAL" }));
    const input = jest.mocked(service.createRecruitmentAd).mock.calls[0][0];
    expect(input.priority).toBe("PRIORITY");
    expect(input).not.toHaveProperty("highlight");
  });

  it("drops a non-string priority rather than passing it through", async () => {
    jest.mocked(getCurrentUser).mockResolvedValue(admin);
    jest.mocked(service.createRecruitmentAd).mockResolvedValue(sampleAd);

    await POST(jsonReq("POST", { title: "X", priority: 3 }));
    expect(jest.mocked(service.createRecruitmentAd).mock.calls[0][0].priority).toBeUndefined();
  });
});

describe("PUT /api/recruitment/[id]", () => {
  it("rejects non-admins with 403", async () => {
    jest.mocked(getCurrentUser).mockResolvedValue(normalUser);
    expect((await PUT(jsonReq("PUT", { title: "X" }), params("1"))).status).toBe(403);
  });

  it("rejects an invalid id with 400", async () => {
    jest.mocked(getCurrentUser).mockResolvedValue(admin);
    const res = await PUT(jsonReq("PUT", { title: "X" }), params("abc"));
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "INVALID_ID" });
  });

  it("updates an ad for admins", async () => {
    jest.mocked(getCurrentUser).mockResolvedValue(admin);
    jest.mocked(service.updateRecruitmentAd).mockResolvedValue(sampleAd);

    const res = await PUT(
      jsonReq("PUT", { title: "Recherche TANK", priority: "IMPORTANT" }),
      params("5"),
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ad: sampleAd });
    expect(service.updateRecruitmentAd).toHaveBeenCalledWith(
      5,
      expect.objectContaining({ priority: "IMPORTANT" }),
    );
  });

  it("returns 400 on an invalid priority", async () => {
    jest.mocked(getCurrentUser).mockResolvedValue(admin);
    jest.mocked(service.updateRecruitmentAd).mockRejectedValue(new Error("INVALID_PRIORITY"));
    const res = await PUT(jsonReq("PUT", { title: "X", priority: "MODAL" }), params("5"));
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "INVALID_PRIORITY" });
  });

  it("returns 404 when the ad does not exist", async () => {
    jest.mocked(getCurrentUser).mockResolvedValue(admin);
    jest.mocked(service.updateRecruitmentAd).mockRejectedValue(
      new Error("RECRUITMENT_NOT_FOUND"),
    );
    expect((await PUT(jsonReq("PUT", { title: "X" }), params("99"))).status).toBe(404);
  });
});

describe("DELETE /api/recruitment/[id]", () => {
  it("rejects anonymous users with 401", async () => {
    jest.mocked(getCurrentUser).mockResolvedValue(null);
    expect((await DELETE(jsonReq("DELETE", {}), params("1"))).status).toBe(401);
  });

  it("deletes an ad for admins", async () => {
    jest.mocked(getCurrentUser).mockResolvedValue(admin);
    jest.mocked(service.deleteRecruitmentAd).mockResolvedValue(undefined);
    expect((await DELETE(jsonReq("DELETE", {}), params("4"))).status).toBe(200);
  });

  it("returns 404 when the ad does not exist", async () => {
    jest.mocked(getCurrentUser).mockResolvedValue(admin);
    jest.mocked(service.deleteRecruitmentAd).mockRejectedValue(
      new Error("RECRUITMENT_NOT_FOUND"),
    );
    expect((await DELETE(jsonReq("DELETE", {}), params("99"))).status).toBe(404);
  });
});

describe("PUT /api/recruitment/reorder", () => {
  it("rejects non-admins with 403", async () => {
    jest.mocked(getCurrentUser).mockResolvedValue(normalUser);
    expect((await REORDER(jsonReq("PUT", { ids: [1, 2] }))).status).toBe(403);
  });

  it("rejects an invalid ids payload with 400", async () => {
    jest.mocked(getCurrentUser).mockResolvedValue(admin);
    const res = await REORDER(jsonReq("PUT", { ids: [] }));
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "IDS_EMPTY" });
  });

  it("reorders for admins", async () => {
    jest.mocked(getCurrentUser).mockResolvedValue(admin);
    jest.mocked(service.reorderRecruitmentAds).mockResolvedValue(undefined);

    const res = await REORDER(jsonReq("PUT", { ids: [3, 1, 2] }));
    expect(res.status).toBe(200);
    expect(service.reorderRecruitmentAds).toHaveBeenCalledWith([3, 1, 2]);
  });

  it("answers 409 when the order mixes priorities", async () => {
    // La saisie est bien formée : c'est l'état des annonces (leurs statuts) qui
    // interdit cet ordre — typiquement un statut changé depuis un autre onglet.
    jest.mocked(getCurrentUser).mockResolvedValue(admin);
    jest
      .mocked(service.reorderRecruitmentAds)
      .mockRejectedValue(new Error("RECRUITMENT_ORDER_MIXES_PRIORITIES"));

    const res = await REORDER(jsonReq("PUT", { ids: [3, 1, 2] }));
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "RECRUITMENT_ORDER_MIXES_PRIORITIES" });
  });

  it("keeps 400 for any other reorder failure", async () => {
    jest.mocked(getCurrentUser).mockResolvedValue(admin);
    jest.mocked(service.reorderRecruitmentAds).mockRejectedValue(new Error("SOMETHING"));
    expect((await REORDER(jsonReq("PUT", { ids: [1] }))).status).toBe(400);
  });
});

describe("GET /api/recruitment/highlight", () => {
  it("returns the spotlight without auth, cacheable", async () => {
    const urgent: RecruitmentAd = { ...sampleAd, id: 6, priority: "PRIORITY" };
    const important: RecruitmentAd = { ...sampleAd, id: 7, priority: "IMPORTANT" };
    jest
      .mocked(service.getRecruitmentSpotlight)
      .mockResolvedValue({ modal: [urgent], banner: [urgent, important] });

    const res = await HIGHLIGHT(new Request("http://localhost/"));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ modal: [urgent], banner: [urgent, important] });
    // Réponse publique mise en cache pour éviter une requête DB par page.
    expect(res.headers.get("Cache-Control")).toContain("max-age=60");
    expect(res.headers.get("Cache-Control")).toContain("stale-while-revalidate");
  });

  it("returns empty lists when there is nothing to highlight", async () => {
    jest.mocked(service.getRecruitmentSpotlight).mockResolvedValue({ modal: [], banner: [] });
    const res = await HIGHLIGHT(new Request("http://localhost/"));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ modal: [], banner: [] });
  });

  it("does not cache the degraded (error) response", async () => {
    jest.mocked(service.getRecruitmentSpotlight).mockRejectedValue(new Error("down"));
    const spy = jest.spyOn(console, "error").mockImplementation(() => {});
    const res = await HIGHLIGHT(new Request("http://localhost/"));
    expect(res.status).toBe(500);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    expect(await res.json()).toEqual({ modal: [], banner: [] });
    spy.mockRestore();
  });
});

describe("POST /api/recruitment — renvoi du même ajout", () => {
  const KEY = "0f9e8d7c-6b5a-4c3d-9e2f-1a0b9c8d7e6f";
  const OTHER = authUser({ id: 3, isAdmin: true });
  const created = { ...sampleAd, id: 7 };
  const input = { title: "Recherche arbitre", titleEn: "Looking for referees", domain: "AUTRE" };

  beforeEach(() => {
    jest.clearAllMocks();
    resetIdempotencyForTests();
    jest.mocked(service.findRecruitmentAd).mockImplementation(async () => created);
  });
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it("POST_sameRequestKeyTwice_createsOnceAndReturnsSameResource", async () => {
    jest.mocked(getCurrentUser).mockResolvedValue(admin);
    jest.mocked(service.createRecruitmentAd).mockResolvedValue(created);

    const first = await POST(jsonReq("POST", { ...input, requestKey: KEY }));
    const second = await POST(jsonReq("POST", { ...input, requestKey: KEY }));

    expect(service.createRecruitmentAd).toHaveBeenCalledTimes(1);
    expect(second.status).toBe(201);
    expect(await second.json()).toEqual(await first.json());
  });

  it("POST_sameRequestKeyOtherUser_createsAgain", async () => {
    jest.mocked(service.createRecruitmentAd).mockResolvedValue(created);
    jest.mocked(getCurrentUser).mockResolvedValueOnce(admin).mockResolvedValueOnce(OTHER);

    await POST(jsonReq("POST", { ...input, requestKey: KEY }));
    await POST(jsonReq("POST", { ...input, requestKey: KEY }));

    expect(service.createRecruitmentAd).toHaveBeenCalledTimes(2);
  });

  it("POST_noRequestKey_createsEachTime", async () => {
    jest.mocked(getCurrentUser).mockResolvedValue(admin);
    jest.mocked(service.createRecruitmentAd).mockResolvedValue(created);

    await POST(jsonReq("POST", input));
    await POST(jsonReq("POST", input));

    expect(service.createRecruitmentAd).toHaveBeenCalledTimes(2);
  });

  it("POST_firstAttemptFails_retryWithSameKeyCreates", async () => {
    jest.mocked(getCurrentUser).mockResolvedValue(admin);
    jest.mocked(service.createRecruitmentAd).mockRejectedValueOnce(new Error("TITLE_REQUIRED")).mockResolvedValueOnce(created);

    const failed = await POST(jsonReq("POST", { ...input, requestKey: KEY }));
    const retried = await POST(jsonReq("POST", { ...input, requestKey: KEY }));

    expect(failed.status).toBe(400);
    expect(retried.status).toBe(201);
    expect(service.createRecruitmentAd).toHaveBeenCalledTimes(2);
  });

  it("POST_replayAfterDelete_createsAgain", async () => {
    jest.mocked(getCurrentUser).mockResolvedValue(admin);
    jest.mocked(service.createRecruitmentAd).mockResolvedValue(created);
    jest.mocked(service.findRecruitmentAd).mockResolvedValueOnce(null);

    await POST(jsonReq("POST", { ...input, requestKey: KEY }));
    const replay = await POST(jsonReq("POST", { ...input, requestKey: KEY }));

    expect(replay.status).toBe(201);
    expect(service.createRecruitmentAd).toHaveBeenCalledTimes(2);
  });

  it("POST_replayAfterEdit_returnsCurrentVersion", async () => {
    jest.mocked(getCurrentUser).mockResolvedValue(admin);
    jest.mocked(service.createRecruitmentAd).mockResolvedValue(created);
    const current = { ...created, title: "Recherche caster" };
    jest.mocked(service.findRecruitmentAd).mockResolvedValueOnce(current);

    await POST(jsonReq("POST", { ...input, requestKey: KEY }));
    const replay = await POST(jsonReq("POST", { ...input, requestKey: KEY }));

    expect(await replay.json()).toEqual({ ad: current });
    expect(service.createRecruitmentAd).toHaveBeenCalledTimes(1);
  });

  it("POST_nullBody_returns400InvalidBody", async () => {
    jest.mocked(getCurrentUser).mockResolvedValue(admin);

    const res = await POST(jsonReq("POST", null));

    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "INVALID_BODY" });
    expect(service.createRecruitmentAd).not.toHaveBeenCalled();
  });

  it("POST_arrayBody_returns400InvalidBody", async () => {
    jest.mocked(getCurrentUser).mockResolvedValue(admin);

    const res = await POST(jsonReq("POST", [input]));

    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "INVALID_BODY" });
    expect(service.createRecruitmentAd).not.toHaveBeenCalled();
  });
});

describe("POST /api/recruitment — revue de sécurité EF-69", () => {
  const KEY = "0f9e8d7c-6b5a-4c3d-9e2f-1a0b9c8d7e6f";
  const SAME_USER_WITHOUT_RIGHT = authUser({ id: 1, isAdmin: false });
  const created = { ...sampleAd, id: 7 };
  const input = { title: "Recherche arbitre", titleEn: "Looking for referees", domain: "AUTRE" };

  beforeEach(() => {
    jest.clearAllMocks();
    resetIdempotencyForTests();
  });

  it("POST_permissionRevokedBeforeReplay_returns403AndNoReplay", async () => {
    jest.mocked(getCurrentUser).mockResolvedValueOnce(admin).mockResolvedValueOnce(SAME_USER_WITHOUT_RIGHT);
    jest.mocked(service.createRecruitmentAd).mockResolvedValue(created);

    await POST(jsonReq("POST", { ...input, requestKey: KEY }));
    const replay = await POST(jsonReq("POST", { ...input, requestKey: KEY }));

    expect(replay.status).toBe(403);
    expect(await replay.json()).toEqual({ error: "FORBIDDEN" });
    expect(service.createRecruitmentAd).toHaveBeenCalledTimes(1);
  });

  it("POST_bodyTooLarge_returns413", async () => {
    jest.mocked(getCurrentUser).mockResolvedValue(admin);

    const res = await POST(jsonReq("POST", { ...input, pad: "x".repeat(300 * 1024) }));

    expect(res.status).toBe(413);
    expect(await res.json()).toEqual({ error: "PAYLOAD_TOO_LARGE" });
    expect(service.createRecruitmentAd).not.toHaveBeenCalled();
  });

  it("POST_nonJsonContentType_returns415", async () => {
    jest.mocked(getCurrentUser).mockResolvedValue(admin);

    const res = await POST(
      new Request("http://localhost/api/recruitment", { method: "POST", headers: { "Content-Type": "text/plain" }, body: "name=x" }),
    );

    expect(res.status).toBe(415);
    expect(await res.json()).toEqual({ error: "UNSUPPORTED_CONTENT_TYPE" });
    expect(service.createRecruitmentAd).not.toHaveBeenCalled();
  });
});
