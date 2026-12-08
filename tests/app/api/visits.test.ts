import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";

jest.mock("@/lib/server/auth");
jest.mock("@/lib/server/site-visits-service");

import { POST } from "@/app/api/visits/route";
import { getCurrentUser } from "@/lib/server/auth";
import {
  maintainSiteVisitRetention,
  recordSiteVisit,
  syncSiteVisitStatsToBot,
} from "@/lib/server/site-visits-service";
import { authUser } from "../../helpers/auth-user";
import { VISIT_REQUEST_RULE, VISIT_REQUEST_WIDE_RULE } from "@/lib/server/api-guard";
import { resetRateLimit } from "@/lib/server/rate-limit";

const member = authUser({ id: 42, isAdmin: false, roles: [] });

function visitReq(body: unknown, headers: Record<string, string> = {}) {
  return new Request("http://localhost/api/visits", {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
}

function lastCall() {
  return jest.mocked(recordSiteVisit).mock.calls[0][0] as {
    userId: number | null;
    ip: string | null;
    userAgent: string | null;
    path: unknown;
  };
}

describe("POST /api/visits", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.mocked(getCurrentUser).mockResolvedValue(null);
    jest.mocked(recordSiteVisit).mockResolvedValue({ recorded: true });
    jest.mocked(syncSiteVisitStatsToBot).mockResolvedValue(true);
  });
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it("enregistre la visite d'un visiteur anonyme", async () => {
    const res = await POST(visitReq({ path: "/tournois" }));

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ recorded: true });
    expect(lastCall()).toMatchObject({ userId: null, path: "/tournois" });
  });

  it("rattache la visite au compte connecté", async () => {
    jest.mocked(getCurrentUser).mockResolvedValue(member);

    await POST(visitReq({ path: "/profil" }));

    expect(lastCall().userId).toBe(42);
  });

  it("retient l'IP ajoutée par le proxy, pas celle annoncée par le client", async () => {
    await POST(
      visitReq({ path: "/" }, { "x-forwarded-for": "1.1.1.1, 203.0.113.7", "user-agent": "Firefox/130" }),
    );

    // `1.1.1.1` est falsifiable : seule la dernière entrée vient du proxy.
    expect(lastCall()).toMatchObject({ ip: "203.0.113.7", userAgent: "Firefox/130" });
  });

  it("suit le nombre de relais configuré", async () => {
    process.env.TRUSTED_PROXY_HOPS = "2";
    try {
      await POST(visitReq({ path: "/" }, { "x-forwarded-for": "1.1.1.1, 203.0.113.7, 70.41.3.18" }));
      expect(lastCall().ip).toBe("203.0.113.7");
    } finally {
      delete process.env.TRUSTED_PROXY_HOPS;
    }
  });

  it("ignore X-Real-IP quand X-Forwarded-For manque", async () => {
    // Ce test affirmait l'inverse — il **encodait le défaut**. Ce repli ne se
    // déclenche que là où aucun relais de confiance n'a écrit
    // `X-Forwarded-For`, donc là où `X-Real-IP` est forgeable par l'appelant :
    // il donnait une empreinte de visiteur neuve à chaque requête, gonflant le
    // compte de « visiteurs uniques » au lieu de le servir.
    await POST(visitReq({ path: "/" }, { "x-real-ip": "198.51.100.4" }));

    expect(lastCall().ip).toBeNull();
  });

  it("accepte X-Real-IP sur une installation qui le déclare", async () => {
    // La capacité reste, mais par une décision écrite de l'exploitant.
    process.env.TRUSTED_PROXY_REAL_IP = "true";
    try {
      await POST(visitReq({ path: "/" }, { "x-real-ip": "198.51.100.4" }));
      expect(lastCall().ip).toBe("198.51.100.4");
    } finally {
      delete process.env.TRUSTED_PROXY_REAL_IP;
    }
  });

  it("enregistre quand même la visite si le corps est illisible", async () => {
    const res = await POST(
      new Request("http://localhost/api/visits", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "pas du json",
      }),
    );

    expect(res.status).toBe(200);
    expect(recordSiteVisit).toHaveBeenCalledTimes(1);
  });

  it("ne réveille le bot que si une visite a réellement été créée", async () => {
    jest.mocked(recordSiteVisit).mockResolvedValue({ recorded: false });

    expect(await (await POST(visitReq({ path: "/" }))).json()).toEqual({ recorded: false });
    expect(syncSiteVisitStatsToBot).not.toHaveBeenCalled();
  });

  it("pousse la fréquentation au bot après une visite créée", async () => {
    await POST(visitReq({ path: "/" }));

    expect(syncSiteVisitStatsToBot).toHaveBeenCalledTimes(1);
  });

  it("reste silencieux si l'enregistrement échoue", async () => {
    jest.mocked(recordSiteVisit).mockRejectedValue(new Error("DB_DOWN"));

    const res = await POST(visitReq({ path: "/" }));

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ recorded: false });
  });

  it("n'échoue pas si la synchronisation vers le bot casse", async () => {
    jest.mocked(syncSiteVisitStatsToBot).mockRejectedValue(new Error("BOT_DOWN"));

    const res = await POST(visitReq({ path: "/" }));

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ recorded: true });
  });
});

describe("POST /api/visits — opposition à la mesure", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.mocked(getCurrentUser).mockResolvedValue(member);
    jest.mocked(recordSiteVisit).mockResolvedValue({ recorded: true });
    jest.mocked(syncSiteVisitStatsToBot).mockResolvedValue(true);
  });

  // Le serveur ne se fie pas au seul navigateur : un signal ou un choix
  // d'opposition arrivé jusqu'ici n'est ni haché ni écrit.
  it.each<[string, Record<string, string>]>([
    ["Global Privacy Control", { "sec-gpc": "1" }],
    ["Do Not Track", { dnt: "1" }],
    ["le choix fait sur /rgpd", { cookie: "bg_session=abc; bg_audience_optout=1" }],
  ])("n'enregistre rien sous %s", async (_label, headers) => {
    const res = await POST(visitReq({ path: "/tournois" }, headers));

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ recorded: false });
    expect(recordSiteVisit).not.toHaveBeenCalled();
    expect(getCurrentUser).not.toHaveBeenCalled();
    expect(syncSiteVisitStatsToBot).not.toHaveBeenCalled();
    // L'entretien des durées, lui, ne dépend pas d'une visite comptée.
    expect(maintainSiteVisitRetention).toHaveBeenCalledTimes(1);
  });

  it("mesure quand les signaux sont absents ou à 0", async () => {
    const res = await POST(visitReq({ path: "/" }, { dnt: "0", "sec-gpc": "0", cookie: "bg_audience_optout=" }));

    expect(await res.json()).toEqual({ recorded: true });
    expect(recordSiteVisit).toHaveBeenCalledTimes(1);
  });
});

describe("POST /api/visits — plafond par réseau (revue de sécurité PQ-2, cycle 4)", () => {
  // Les textes légaux ne déclarent en mémoire que l'adresse IPv4 ou le /64
  // IPv6 : le plafond de requêtes ne garde jamais l'adresse IPv6 complète.
  const fromAddress = (ip: string) => visitReq({ path: "/" }, { "x-forwarded-for": ip });

  beforeEach(() => {
    jest.mocked(getCurrentUser).mockResolvedValue(null);
    jest.mocked(recordSiteVisit).mockResolvedValue({ recorded: false });
  });
  afterEach(() => resetRateLimit());

  it("POST_sameIpv6Slash64DifferentAddresses_sharesOneBucket", async () => {
    for (let i = 0; i < VISIT_REQUEST_RULE.limit; i += 1) await POST(fromAddress(`2001:db8:0:1::${(i + 1).toString(16)}`));

    const res = await POST(fromAddress("2001:db8:0:1:aaaa:bbbb:cccc:dddd"));

    expect(res.status).toBe(429);
  });

  it("POST_slash48RotatingSlash64_cappedAtWideLimit", async () => {
    // Un /48 tient 65 536 /64 : sans second étage, un seul titulaire remplissait
    // le seau des /64 (revue de sécurité PQ-2, cycle 5).
    for (let i = 0; i < VISIT_REQUEST_WIDE_RULE.limit; i += 1) await POST(fromAddress(`2001:db8:7:${(i + 1).toString(16)}::1`));

    const refused = await POST(fromAddress("2001:db8:7:ffff::1"));
    const otherWide = await POST(fromAddress("2001:db8:8:1::1"));

    expect(refused.status).toBe(429);
    expect(otherWide.status).toBe(200);
  });

  it("POST_ipv4_notSubjectToWideTier", async () => {
    for (let i = 0; i < VISIT_REQUEST_RULE.limit; i += 1) await POST(fromAddress("203.0.113.9"));

    const res = await POST(fromAddress("203.0.113.10"));

    expect(res.status).toBe(200);
  });

  it("POST_differentSlash64_notThrottled", async () => {
    for (let i = 0; i < VISIT_REQUEST_RULE.limit; i += 1) await POST(fromAddress(`2001:db8:0:1::${(i + 1).toString(16)}`));

    const res = await POST(fromAddress("2001:db8:0:2::1"));

    expect(res.status).toBe(200);
  });
});
