import { afterAll, beforeAll, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

jest.mock("@/lib/server/auth");
jest.mock("@/lib/server/logo-quarantine");

import { GET as readQuarantinedLogo } from "@/app/api/admin/logo-quarantines/[id]/image/route";
import { getCurrentUser } from "@/lib/server/auth";
import { quarantinedLogoFile } from "@/lib/server/logo-quarantine";
import { ACCOUNT_READ_RULE, enforceRateLimit, QUARANTINE_IMAGE_READ_RULE } from "@/lib/server/api-guard";
import { resetRateLimit, trackedRateKeyCount } from "@/lib/server/rate-limit";
import { authUser } from "../../../helpers/auth-user";

const moderator = authUser({ id: 1, pseudo: "Admin", isAdmin: true, roles: ["ADMIN"] });
const member = authUser({ id: 5, pseudo: "Nova" });
const params = (id: string) => ({ params: Promise.resolve({ id }) });
const request = () => new Request("http://localhost/api/admin/logo-quarantines/7/image");

let dir = "";
let logoPath = "";

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "bg-quarantine-"));
  logoPath = join(dir, "logo.webp");
  writeFileSync(logoPath, Buffer.from([1, 2, 3]));
});

afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

beforeEach(() => {
  jest.resetAllMocks();
  resetRateLimit();
  jest.mocked(quarantinedLogoFile).mockResolvedValue(logoPath);
});

describe("GET /api/admin/logo-quarantines/[id]/image", () => {
  it("GET_noSession_returns401", async () => {
    jest.mocked(getCurrentUser).mockResolvedValue(null);

    const response = await readQuarantinedLogo(request(), params("7"));

    expect(response.status).toBe(401);
  });

  it("GET_noModerationPermission_returns403", async () => {
    jest.mocked(getCurrentUser).mockResolvedValue(member);

    const response = await readQuarantinedLogo(request(), params("7"));

    expect(response.status).toBe(403);
    expect(quarantinedLogoFile).not.toHaveBeenCalled();
  });

  it("GET_nonModeratorPastAccountReadLimit_returns429", async () => {
    jest.mocked(getCurrentUser).mockResolvedValue(member);
    for (let i = 0; i < ACCOUNT_READ_RULE.limit; i += 1) enforceRateLimit(ACCOUNT_READ_RULE, member.id);

    const response = await readQuarantinedLogo(request(), params("7"));

    expect(response.status).toBe(429);
    expect(quarantinedLogoFile).not.toHaveBeenCalled();
  });

  it("GET_nonModerator_notTrackedInQuarantineBucket", async () => {
    jest.mocked(getCurrentUser).mockResolvedValue(member);

    await readQuarantinedLogo(request(), params("7"));

    expect(trackedRateKeyCount(QUARANTINE_IMAGE_READ_RULE.name)).toBe(0);
  });

  it("GET_invalidId_returns404", async () => {
    jest.mocked(getCurrentUser).mockResolvedValue(moderator);

    const response = await readQuarantinedLogo(request(), params("abc"));

    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: "QUARANTINE_NOT_FOUND" });
  });

  it("GET_validQuarantine_returnsWebpNoStore", async () => {
    jest.mocked(getCurrentUser).mockResolvedValue(moderator);

    const response = await readQuarantinedLogo(request(), params("7"));

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("image/webp");
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(quarantinedLogoFile).toHaveBeenCalledWith(7);
  });

  it("GET_moreThanAccountReadLimit_stillServed", async () => {
    jest.mocked(getCurrentUser).mockResolvedValue(moderator);
    for (let i = 0; i < ACCOUNT_READ_RULE.limit; i += 1) enforceRateLimit(ACCOUNT_READ_RULE, moderator.id);
    expect(enforceRateLimit(ACCOUNT_READ_RULE, moderator.id)?.status).toBe(429);

    const response = await readQuarantinedLogo(request(), params("7"));

    expect(response.status).toBe(200);
  });

  it("GET_bucketExhausted_returns429", async () => {
    jest.useFakeTimers({ now: new Date("2026-12-10T12:00:00Z") });
    try {
      jest.mocked(getCurrentUser).mockResolvedValue(moderator);
      for (let i = 0; i < QUARANTINE_IMAGE_READ_RULE.capacity; i += 1) {
        expect((await readQuarantinedLogo(request(), params("7"))).status).toBe(200);
      }

      const response = await readQuarantinedLogo(request(), params("7"));

      expect(response.status).toBe(429);
      expect(await response.json()).toEqual({ error: "TOO_MANY_REQUESTS" });
      expect(response.headers.get("Retry-After")).toBe("1");
    } finally {
      jest.useRealTimers();
    }
  });
});
