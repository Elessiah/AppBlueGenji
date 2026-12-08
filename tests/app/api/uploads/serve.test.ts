import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";

jest.mock("node:fs/promises");

import { readFile } from "node:fs/promises";
import { GET } from "@/app/api/uploads/[...path]/route";
import { UPLOAD_READ_RULE } from "@/lib/server/api-guard";
import { resetRateLimit, takeTokenBucket } from "@/lib/server/rate-limit";

function params(path: string[]) {
  return { params: Promise.resolve({ path }) };
}

describe("GET /api/uploads/[...path]", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    resetRateLimit();
  });
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it("serves an existing webp from disk with the right content-type", async () => {
    jest.mocked(readFile).mockResolvedValue(Buffer.from([0x52, 0x49, 0x46, 0x46]));
    const res = await GET(new Request("http://localhost"), params(["sponsors", "a.webp"]));
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/webp");
    expect(res.headers.get("cache-control")).toContain("max-age");
  });

  it("returns 404 when the file is missing", async () => {
    jest.mocked(readFile).mockRejectedValue(new Error("ENOENT"));
    const res = await GET(new Request("http://localhost"), params(["sponsors", "missing.webp"]));
    expect(res.status).toBe(404);
    expect(readFile).toHaveBeenCalled();
  });

  it("rejects path traversal without touching the disk", async () => {
    const res = await GET(new Request("http://localhost"), params(["sponsors", "..", "secret.webp"]));
    expect(res.status).toBe(404);
    expect(readFile).not.toHaveBeenCalled();
  });

  it("rejects a non-image extension without touching the disk", async () => {
    const res = await GET(new Request("http://localhost"), params(["sponsors", "config.txt"]));
    expect(res.status).toBe(404);
    expect(readFile).not.toHaveBeenCalled();
  });

  it("returns 404 for an empty path", async () => {
    const res = await GET(new Request("http://localhost"), params([]));
    expect(res.status).toBe(404);
    expect(readFile).not.toHaveBeenCalled();
  });

  it("GET_legacy64BitName_stillServed", async () => {
    // Les noms d'avant l'audit PQ m12 (8 octets) restent servis tels quels.
    jest.mocked(readFile).mockResolvedValue(Buffer.from([0x52, 0x49, 0x46, 0x46]));
    const res = await GET(new Request("http://localhost"), params(["avatars", "42-0123456789abcdef.webp"]));
    expect(res.status).toBe(200);
  });

  it("GET_128BitName_served", async () => {
    jest.mocked(readFile).mockResolvedValue(Buffer.from([0x52, 0x49, 0x46, 0x46]));
    const res = await GET(
      new Request("http://localhost"),
      params(["avatars", "42-0123456789abcdef0123456789abcdef.webp"]),
    );
    expect(res.status).toBe(200);
  });

  it("GET_networkBucketDrained_returns429WithoutTouchingDisk", async () => {
    // Horloge figée : sur une machine chargée, plus de `refillMs` entre la
    // vidange et la route rendait un jeton, et le test passait à 200.
    jest.spyOn(Date, "now").mockReturnValue(1_800_000_000_000);
    const from = { headers: { "x-forwarded-for": "203.0.113.7" } };
    for (let i = 0; i < UPLOAD_READ_RULE.capacity; i += 1) takeTokenBucket(UPLOAD_READ_RULE, "203.0.113.7");

    const res = await GET(new Request("http://localhost", from), params(["sponsors", "a.webp"]));

    expect(res.status).toBe(429);
    expect(res.headers.get("Retry-After")).not.toBeNull();
    expect(readFile).not.toHaveBeenCalled();
  });
});
