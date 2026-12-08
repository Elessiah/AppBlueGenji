import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";

// La connexion à adresse fixée (`pinned-https.ts`) passe par `node:https` ;
// ici, elle est rendue au `fetch` simulé de chaque cas.
jest.mock("@/lib/server/pinned-https", () => ({
  pinnedHttpsGet: (url: URL, init: { headers: Record<string, string>; signal: AbortSignal }) =>
    globalThis.fetch(url, { headers: init.headers, signal: init.signal, redirect: "manual" }),
}));

// Le nom est résolu avant chaque saut : un hôte de test doit résoudre vers une
// adresse publique, sans dépendre du réseau de la machine qui lance les tests.
jest.mock("node:dns/promises", () => ({
  lookup: jest.fn(async () => [{ address: "93.184.215.14", family: 4 }]),
}));
jest.mock("@/lib/server/sponsors-service");
jest.mock("@/lib/server/api-guard", () => ({
  throttleNetwork: jest.fn(() => null),
  LANDING_READ_RULE: { name: "landing-read", limit: 180, windowMs: 60_000 },
}));

import { NextResponse } from "next/server";
import { GET } from "@/app/api/landing/sponsors/[id]/logo/route";
import { throttleNetwork } from "@/lib/server/api-guard";
import { getSponsorLogoUrl } from "@/lib/server/sponsors-service";
import { logoVersion } from "@/lib/shared/sponsor-logo";

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** Le logo de la plupart des cas : la requête porte son `?v=`, que la route exige. */
const DEFAULT_LOGO = "https://cdn.example.com/logo.png";

function req(id = "7", logoUrl = DEFAULT_LOGO) {
  return {
    request: new Request(`http://localhost/api/landing/sponsors/${id}/logo?v=${logoVersion(logoUrl)}`),
    context: { params: Promise.resolve({ id }) },
  };
}

function call(id = "7", logoUrl = DEFAULT_LOGO) {
  const { request, context } = req(id, logoUrl);
  return GET(request, context);
}

/** Réponse amont factice : le relais ne doit voir que des `Response` standard. */
function upstream(
  body: Uint8Array | null,
  init: { status?: number; headers?: Record<string, string> } = {},
) {
  return new Response(body ? new Uint8Array(body) : null, {
    status: init.status ?? 200,
    headers: init.headers,
  });
}

function mockFetch(...responses: Response[]) {
  const fn = jest.fn<typeof fetch>();
  for (const res of responses) fn.mockResolvedValueOnce(res);
  fn.mockResolvedValue(upstream(null, { status: 404 }));
  global.fetch = fn;
  return fn;
}

describe("GET /api/landing/sponsors/[id]/logo", () => {
  const realFetch = global.fetch;

  beforeEach(() => {
    jest.clearAllMocks();
    jest.mocked(throttleNetwork).mockReturnValue(null);
  });

  afterEach(() => {
    global.fetch = realFetch;
    jest.restoreAllMocks();
  });

  it("relays a remote logo from our own origin", async () => {
    jest.mocked(getSponsorLogoUrl).mockResolvedValue("https://cdn.example.com/logo.png");
    const fetchMock = mockFetch(upstream(PNG, { headers: { "content-type": "image/png" } }));

    const res = await call();

    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/png");
    expect(res.headers.get("cache-control")).toContain("max-age=86400");
    // L'octet vient d'un tiers : rien ne doit pouvoir s'exécuter depuis lui.
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("content-security-policy")).toContain("default-src 'none'");
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(PNG);
    expect(String((fetchMock.mock.calls[0] as unknown[])[0])).toBe("https://cdn.example.com/logo.png");
  });

  it("returns 404 for a sponsor without a logo", async () => {
    jest.mocked(getSponsorLogoUrl).mockResolvedValue(null);
    expect((await call()).status).toBe(404);
  });

  it.each<[string, string]>([
    ["a logo we host ourselves — /api/uploads serves it", "/uploads/sponsors/1-abc.webp"],
    ["a host on the machine's own network", "https://169.254.169.254/latest/meta-data"],
    ["a logo served in clear text", "http://cdn.example.com/logo.png"],
  ])("returns 404 without fetching for %s", async (_case, logoUrl) => {
    jest.mocked(getSponsorLogoUrl).mockResolvedValue(logoUrl);
    const fetchMock = mockFetch();
    expect((await call("7", logoUrl)).status).toBe(404);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each(["0", "-1", "abc", "1.5", ""])("returns 404 for the invalid id %p", async (id) => {
    const fetchMock = mockFetch();
    expect((await call(id)).status).toBe(404);
    expect(getSponsorLogoUrl).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("returns 404 when the database is unreachable", async () => {
    jest.mocked(getSponsorLogoUrl).mockRejectedValue(new Error("ECONNREFUSED"));
    expect((await call()).status).toBe(404);
  });

  it("refuses an upstream that is not an accepted image", async () => {
    jest.mocked(getSponsorLogoUrl).mockResolvedValue("https://cdn.example.com/logo.png");
    mockFetch(upstream(PNG, { headers: { "content-type": "text/html" } }));
    expect((await call()).status).toBe(404);
  });

  it("refuses an svg — it would run script on our origin", async () => {
    jest.mocked(getSponsorLogoUrl).mockResolvedValue("https://cdn.example.com/logo.svg");
    mockFetch(upstream(PNG, { headers: { "content-type": "image/svg+xml" } }));
    expect((await call("7", "https://cdn.example.com/logo.svg")).status).toBe(404);
  });

  it("refuses an upstream error", async () => {
    jest.mocked(getSponsorLogoUrl).mockResolvedValue("https://cdn.example.com/logo.png");
    mockFetch(upstream(null, { status: 500 }));
    expect((await call()).status).toBe(404);
  });

  it("refuses an upstream that announces more than the size cap", async () => {
    jest.mocked(getSponsorLogoUrl).mockResolvedValue("https://cdn.example.com/logo.png");
    mockFetch(
      upstream(PNG, {
        headers: { "content-type": "image/png", "content-length": String(6 * 1024 * 1024) },
      }),
    );
    expect((await call()).status).toBe(404);
  });

  it("refuses an empty body", async () => {
    jest.mocked(getSponsorLogoUrl).mockResolvedValue("https://cdn.example.com/logo.png");
    mockFetch(upstream(new Uint8Array(0), { headers: { "content-type": "image/png" } }));
    expect((await call()).status).toBe(404);
  });

  it("returns 404 when the fetch itself fails", async () => {
    jest.mocked(getSponsorLogoUrl).mockResolvedValue("https://cdn.example.com/logo.png");
    const fn = jest.fn<() => Promise<Response>>().mockRejectedValue(new Error("timeout"));
    global.fetch = fn as unknown as typeof fetch;
    expect((await call()).status).toBe(404);
  });

  it("follows a redirect and relays the final image", async () => {
    jest.mocked(getSponsorLogoUrl).mockResolvedValue("https://cdn.example.com/logo.png");
    const fetchMock = mockFetch(
      upstream(null, { status: 302, headers: { location: "https://cdn2.example.com/logo.png" } }),
      upstream(PNG, { headers: { "content-type": "image/png" } }),
    );

    const res = await call();
    expect(res.status).toBe(200);
    expect(String((fetchMock.mock.calls[1] as unknown[])[0])).toBe("https://cdn2.example.com/logo.png");
  });

  it("revalidates the host on each hop — a redirect cannot smuggle in an internal address", async () => {
    jest.mocked(getSponsorLogoUrl).mockResolvedValue("https://cdn.example.com/logo.png");
    const fetchMock = mockFetch(
      upstream(null, { status: 302, headers: { location: "http://169.254.169.254/latest/meta-data" } }),
      upstream(PNG, { headers: { "content-type": "image/png" } }),
    );

    expect((await call()).status).toBe(404);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("gives up on a redirect loop instead of following it forever", async () => {
    jest.mocked(getSponsorLogoUrl).mockResolvedValue("https://cdn.example.com/logo.png");
    const fn = jest
      .fn<() => Promise<Response>>()
      .mockResolvedValue(
        upstream(null, { status: 302, headers: { location: "https://cdn.example.com/logo.png" } }),
      );
    global.fetch = fn as unknown as typeof fetch;

    expect((await call()).status).toBe(404);
    expect(fn.mock.calls.length).toBeLessThanOrEqual(4);
  });

  it("refuses a redirect without a destination", async () => {
    jest.mocked(getSponsorLogoUrl).mockResolvedValue("https://cdn.example.com/logo.png");
    mockFetch(upstream(null, { status: 302 }));
    expect((await call()).status).toBe(404);
  });

  it("returns the rate limiter's answer before touching the database", async () => {
    const tooMany = new NextResponse(null, { status: 429 });
    jest.mocked(throttleNetwork).mockReturnValue(tooMany);
    const fetchMock = mockFetch();

    expect((await call()).status).toBe(429);
    expect(getSponsorLogoUrl).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("GET /api/landing/sponsors/[id]/logo — ?v= exigé (revue de sécurité PQ-2, cycles 2 et 3)", () => {
  const realFetch = global.fetch;
  const LOGO = "https://cdn.example.com/logo.png";
  const withSearch = (search: string) =>
    GET(new Request(`http://localhost/api/landing/sponsors/7/logo${search}`), { params: Promise.resolve({ id: "7" }) });
  const withVersion = (v: string) => withSearch(`?v=${v}`);

  beforeEach(() => {
    jest.clearAllMocks();
    jest.mocked(throttleNetwork).mockReturnValue(null);
    jest.mocked(getSponsorLogoUrl).mockResolvedValue(LOGO);
  });

  afterEach(() => {
    global.fetch = realFetch;
  });

  it("GET_versionMismatch_404WithoutRemoteFetch", async () => {
    const fetchMock = mockFetch(upstream(PNG, { headers: { "content-type": "image/png" } }));

    const res = await withVersion("n1");

    expect(res.status).toBe(404);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("GET_matchingVersion_relaysLogo", async () => {
    mockFetch(upstream(PNG, { headers: { "content-type": "image/png" } }));

    const res = await withVersion(logoVersion(LOGO));

    expect(res.status).toBe(200);
  });

  it("GET_versionOfTrimmedUrl_accepted", async () => {
    jest.mocked(getSponsorLogoUrl).mockResolvedValue(`  ${LOGO}  `);
    mockFetch(upstream(PNG, { headers: { "content-type": "image/png" } }));

    const res = await withVersion(logoVersion(LOGO));

    expect(res.status).toBe(200);
  });

  // Cycle 3 : toute requête autre que `?v=<empreinte>` est un 404 — sinon
  // chaque valeur neuve contournait le cache de l'optimiseur.
  it("GET_noVersion_404WithoutRemoteFetch", async () => {
    const fetchMock = mockFetch(upstream(PNG, { headers: { "content-type": "image/png" } }));

    const res = await withSearch("");

    expect(res.status).toBe(404);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("GET_otherParamWithoutVersion_404", async () => {
    const fetchMock = mockFetch(upstream(PNG, { headers: { "content-type": "image/png" } }));

    const res = await withSearch("?n=1");

    expect(res.status).toBe(404);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("GET_matchingVersionPlusExtraParam_404", async () => {
    const fetchMock = mockFetch(upstream(PNG, { headers: { "content-type": "image/png" } }));

    const res = await withSearch(`?v=${logoVersion(LOGO)}&n=2`);

    expect(res.status).toBe(404);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
