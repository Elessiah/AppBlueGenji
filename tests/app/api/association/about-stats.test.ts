import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";

jest.mock("@/lib/server/auth");
jest.mock("@/lib/server/about-stats-service");

import { GET, POST } from "@/app/api/association/about-stats/route";
import { PUT, DELETE } from "@/app/api/association/about-stats/[id]/route";
import { getCurrentUser } from "@/lib/server/auth";
import * as service from "@/lib/server/about-stats-service";
import { validateAboutStatInput, type AboutStatRequestInput } from "@/lib/shared/about-stats";
import { authUser } from "../../../helpers/auth-user";
import { resetIdempotencyForTests } from "@/lib/server/idempotency";

const admin = authUser({ id: 1, isAdmin: true });
const normalUser = authUser({ id: 2, isAdmin: false });

function jsonReq(method: string, body: unknown) {
  return new Request("http://localhost/api/association/about-stats", {
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

/** Le service simulé refuse comme le vrai : par la validation partagée. */
function refuseLikeService(input: AboutStatRequestInput): never {
  const check = validateAboutStatInput(input);
  throw new Error(check.ok ? "UNEXPECTED_OK" : check.error);
}

function params(id: string) {
  return { params: Promise.resolve({ id }) };
}

describe("GET /api/association/about-stats", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it("returns the public list without auth", async () => {
    const stats = [{ id: 1, value: "100%", valueEn: null, label: "Bénévole", labelEn: null }];
    jest.mocked(service.listAboutStats).mockResolvedValue(stats);

    const res = await GET(new Request("http://localhost/"));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ stats });
  });
});

describe("POST /api/association/about-stats", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it("rejects anonymous users with 401", async () => {
    jest.mocked(getCurrentUser).mockResolvedValue(null);
    const res = await POST(jsonReq("POST", { value: "X", label: "Y" }));
    expect(res.status).toBe(401);
  });

  it("rejects non-admins with 403", async () => {
    jest.mocked(getCurrentUser).mockResolvedValue(normalUser);
    const res = await POST(jsonReq("POST", { value: "X", label: "Y" }));
    expect(res.status).toBe(403);
  });

  it("creates a stat for admins", async () => {
    jest.mocked(getCurrentUser).mockResolvedValue(admin);
    const stat = { id: 5, value: "X", valueEn: null, label: "Y", labelEn: null };
    jest.mocked(service.createAboutStat).mockResolvedValue(stat);

    const res = await POST(jsonReq("POST", { value: "X", label: "Y" }));
    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ stat });
    expect(service.createAboutStat).toHaveBeenCalledWith(expect.objectContaining({ valueEn: null }));
  });

  it("carries the English value to the service and back", async () => {
    jest.mocked(getCurrentUser).mockResolvedValue(admin);
    const stat = { id: 6, value: "0 €", valueEn: "€0", label: "Frais", labelEn: "Fee" };
    jest.mocked(service.createAboutStat).mockResolvedValue(stat);

    const res = await POST(jsonReq("POST", { value: "0 €", valueEn: "€0", label: "Frais", labelEn: "Fee" }));
    expect(res.status).toBe(201);
    expect(service.createAboutStat).toHaveBeenCalledWith(expect.objectContaining({ valueEn: "€0" }));
    expect(await res.json()).toEqual({ stat });
  });

  it("refuses a non-text English value with 400 VALUE_EN_INVALID instead of reading it empty", async () => {
    jest.mocked(getCurrentUser).mockResolvedValue(admin);
    jest.mocked(service.createAboutStat).mockImplementation(async (input) => refuseLikeService(input));

    const res = await POST(jsonReq("POST", { value: "X", valueEn: 42, label: "Y", labelEn: "Y" }));
    expect(service.createAboutStat).toHaveBeenCalledWith(expect.objectContaining({ valueEn: 42 }));
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "VALUE_EN_INVALID" });
  });

  it("returns the validation code of too long English value", async () => {
    jest.mocked(getCurrentUser).mockResolvedValue(admin);
    jest.mocked(service.createAboutStat).mockRejectedValue(new Error("VALUE_EN_TOO_LONG"));

    const res = await POST(jsonReq("POST", { value: "X", valueEn: "e", label: "Y", labelEn: "Y" }));
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "VALUE_EN_TOO_LONG" });
  });

  it("sends an absent valueEn as null on creation", async () => {
    jest.mocked(getCurrentUser).mockResolvedValue(admin);
    jest.mocked(service.createAboutStat).mockResolvedValue({ id: 1, value: "X", valueEn: null, label: "Y", labelEn: "Y" });
    await POST(jsonReq("POST", { value: "X", label: "Y", labelEn: "Y" }));
    expect(service.createAboutStat).toHaveBeenCalledWith(expect.objectContaining({ valueEn: null }));
  });

  it("POST_driverErrorMessage_returnsFallbackCodeOnly", async () => {
    jest.mocked(getCurrentUser).mockResolvedValue(admin);
    jest.spyOn(console, "error").mockImplementation(() => undefined);
    jest.mocked(service.createAboutStat).mockRejectedValue(new Error("connect ECONNREFUSED 10.0.0.5:3306"));

    const res = await POST(jsonReq("POST", { value: "X", label: "Y" }));

    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "ABOUT_STAT_CREATE_FAILED" });
  });

  it("POST_emptyErrorMessage_returnsFallbackCode", async () => {
    jest.mocked(getCurrentUser).mockResolvedValue(admin);
    jest.spyOn(console, "error").mockImplementation(() => undefined);
    jest.mocked(service.createAboutStat).mockRejectedValue(new Error(""));

    const res = await POST(jsonReq("POST", { value: "X", label: "Y" }));

    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "ABOUT_STAT_CREATE_FAILED" });
  });

  it("returns 400 with the validation error message", async () => {
    jest.mocked(getCurrentUser).mockResolvedValue(admin);
    jest.mocked(service.createAboutStat).mockRejectedValue(new Error("VALUE_REQUIRED"));

    const res = await POST(jsonReq("POST", { value: "", label: "Y" }));
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "VALUE_REQUIRED" });
  });

  it("refuses a JSON body that is not an object (null, array, number, string) with INVALID_BODY", async () => {
    jest.mocked(getCurrentUser).mockResolvedValue(admin);
    for (const body of [null, [], [{ value: "X", label: "Y" }], 42, "X"]) {
      const res = await POST(jsonReq("POST", body));
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ error: "INVALID_BODY" });
    }
    expect(service.createAboutStat).not.toHaveBeenCalled();
  });

  it("refuses unreadable JSON with INVALID_BODY, a non-JSON body with 415, an oversized one with 413", async () => {
    jest.mocked(getCurrentUser).mockResolvedValue(admin);
    const url = "http://localhost/api/association/about-stats";

    const broken = await POST(new Request(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{" }));
    expect(broken.status).toBe(400);
    expect(await broken.json()).toEqual({ error: "INVALID_BODY" });

    const plain = await POST(new Request(url, { method: "POST", body: "{}" }));
    expect(plain.status).toBe(415);
    expect(await plain.json()).toEqual({ error: "UNSUPPORTED_CONTENT_TYPE" });

    const heavy = await POST(jsonReq("POST", { value: "X", label: "x".repeat(300 * 1024) }));
    expect(heavy.status).toBe(413);
    expect(await heavy.json()).toEqual({ error: "PAYLOAD_TOO_LARGE" });
    expect(service.createAboutStat).not.toHaveBeenCalled();
  });
});

describe("PUT /api/association/about-stats/[id]", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it("rejects non-admins with 403", async () => {
    jest.mocked(getCurrentUser).mockResolvedValue(normalUser);
    const res = await PUT(jsonReq("PUT", { value: "X", label: "Y" }), params("1"));
    expect(res.status).toBe(403);
  });

  it("rejects an invalid id with 400", async () => {
    jest.mocked(getCurrentUser).mockResolvedValue(admin);
    const res = await PUT(jsonReq("PUT", { value: "X", label: "Y" }), params("abc"));
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "INVALID_ID" });
  });

  it("updates a stat for admins", async () => {
    jest.mocked(getCurrentUser).mockResolvedValue(admin);
    const stat = { id: 3, value: "X", valueEn: "X en", label: "Y", labelEn: null };
    jest.mocked(service.updateAboutStat).mockResolvedValue(stat);

    const res = await PUT(jsonReq("PUT", { value: "X", valueEn: "X en", label: "Y" }), params("3"));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ stat });
    expect(service.updateAboutStat).toHaveBeenCalledWith(3, expect.objectContaining({ valueEn: "X en" }));
  });

  it("leaves valueEn undefined when the key is absent, so the stored English survives", async () => {
    jest.mocked(getCurrentUser).mockResolvedValue(admin);
    jest.mocked(service.updateAboutStat).mockResolvedValue({ id: 3, value: "X", valueEn: "kept", label: "Y", labelEn: "Y en" });

    await PUT(jsonReq("PUT", { value: "X", label: "Y", labelEn: "Y en" }), params("3"));
    const input = jest.mocked(service.updateAboutStat).mock.calls[0][1];
    expect(input.valueEn).toBeUndefined();
  });

  it("clears valueEn when the key is present and null", async () => {
    jest.mocked(getCurrentUser).mockResolvedValue(admin);
    jest.mocked(service.updateAboutStat).mockResolvedValue({ id: 3, value: "X", valueEn: null, label: "Y", labelEn: "Y en" });

    await PUT(jsonReq("PUT", { value: "X", valueEn: null, label: "Y", labelEn: "Y en" }), params("3"));
    expect(jest.mocked(service.updateAboutStat).mock.calls.map((c) => c[1].valueEn)).toEqual([null]);
  });

  it("refuses a numeric valueEn with 400 VALUE_EN_INVALID, the stored English stays untouched", async () => {
    jest.mocked(getCurrentUser).mockResolvedValue(admin);
    jest.mocked(service.updateAboutStat).mockImplementation(async (_id, input) => refuseLikeService(input));

    const res = await PUT(jsonReq("PUT", { value: "X", valueEn: 5, label: "Y", labelEn: "Y en" }), params("3"));
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "VALUE_EN_INVALID" });
  });

  it("returns 404 when the stat does not exist", async () => {
    jest.mocked(getCurrentUser).mockResolvedValue(admin);
    jest.mocked(service.updateAboutStat).mockRejectedValue(new Error("ABOUT_STAT_NOT_FOUND"));

    const res = await PUT(jsonReq("PUT", { value: "X", label: "Y" }), params("99"));
    expect(res.status).toBe(404);
  });
});

describe("DELETE /api/association/about-stats/[id]", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it("rejects anonymous users with 401", async () => {
    jest.mocked(getCurrentUser).mockResolvedValue(null);
    const res = await DELETE(jsonReq("DELETE", {}), params("1"));
    expect(res.status).toBe(401);
  });

  it("deletes a stat for admins", async () => {
    jest.mocked(getCurrentUser).mockResolvedValue(admin);
    jest.mocked(service.deleteAboutStat).mockResolvedValue(undefined);

    const res = await DELETE(jsonReq("DELETE", {}), params("4"));
    expect(res.status).toBe(200);
  });

  it("returns 404 when the stat does not exist", async () => {
    jest.mocked(getCurrentUser).mockResolvedValue(admin);
    jest.mocked(service.deleteAboutStat).mockRejectedValue(new Error("ABOUT_STAT_NOT_FOUND"));

    const res = await DELETE(jsonReq("DELETE", {}), params("99"));
    expect(res.status).toBe(404);
  });
});

describe("POST /api/association/about-stats — renvoi du même ajout", () => {
  const KEY = "0f9e8d7c-6b5a-4c3d-9e2f-1a0b9c8d7e6f";
  const OTHER = authUser({ id: 3, isAdmin: true });
  const created = { id: 7, value: "100%", valueEn: "100%", label: "Bénévole", labelEn: "Volunteer-run" };

  beforeEach(() => {
    jest.clearAllMocks();
    resetIdempotencyForTests();
    jest.mocked(service.findAboutStat).mockImplementation(async () => created);
  });
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it("POST_sameRequestKeyTwice_createsOnceAndReturnsSameResource", async () => {
    jest.mocked(getCurrentUser).mockResolvedValue(admin);
    jest.mocked(service.createAboutStat).mockResolvedValue(created);

    const first = await POST(jsonReq("POST", { ...{ value: "100%", valueEn: "100%", label: "Bénévole", labelEn: "Volunteer-run" }, requestKey: KEY }));
    const second = await POST(jsonReq("POST", { ...{ value: "100%", valueEn: "100%", label: "Bénévole", labelEn: "Volunteer-run" }, requestKey: KEY }));

    expect(service.createAboutStat).toHaveBeenCalledTimes(1);
    expect(second.status).toBe(201);
    expect(await second.json()).toEqual(await first.json());
  });

  it("POST_sameRequestKeyOtherUser_createsAgain", async () => {
    jest.mocked(service.createAboutStat).mockResolvedValue(created);
    jest.mocked(getCurrentUser).mockResolvedValueOnce(admin).mockResolvedValueOnce(OTHER);

    await POST(jsonReq("POST", { ...{ value: "100%", valueEn: "100%", label: "Bénévole", labelEn: "Volunteer-run" }, requestKey: KEY }));
    await POST(jsonReq("POST", { ...{ value: "100%", valueEn: "100%", label: "Bénévole", labelEn: "Volunteer-run" }, requestKey: KEY }));

    expect(service.createAboutStat).toHaveBeenCalledTimes(2);
  });

  it("POST_noRequestKey_createsEachTime", async () => {
    jest.mocked(getCurrentUser).mockResolvedValue(admin);
    jest.mocked(service.createAboutStat).mockResolvedValue(created);

    await POST(jsonReq("POST", { value: "100%", valueEn: "100%", label: "Bénévole", labelEn: "Volunteer-run" }));
    await POST(jsonReq("POST", { value: "100%", valueEn: "100%", label: "Bénévole", labelEn: "Volunteer-run" }));

    expect(service.createAboutStat).toHaveBeenCalledTimes(2);
  });

  it("POST_firstAttemptFails_retryWithSameKeyCreates", async () => {
    jest.mocked(getCurrentUser).mockResolvedValue(admin);
    jest.mocked(service.createAboutStat).mockRejectedValueOnce(new Error("VALUE_REQUIRED")).mockResolvedValueOnce(created);

    const failed = await POST(jsonReq("POST", { ...{ value: "100%", valueEn: "100%", label: "Bénévole", labelEn: "Volunteer-run" }, requestKey: KEY }));
    const retried = await POST(jsonReq("POST", { ...{ value: "100%", valueEn: "100%", label: "Bénévole", labelEn: "Volunteer-run" }, requestKey: KEY }));

    expect(failed.status).toBe(400);
    expect(retried.status).toBe(201);
    expect(service.createAboutStat).toHaveBeenCalledTimes(2);
  });

  it("POST_replayAfterDelete_createsAgain", async () => {
    jest.mocked(getCurrentUser).mockResolvedValue(admin);
    jest.mocked(service.createAboutStat).mockResolvedValue(created);
    jest.mocked(service.findAboutStat).mockResolvedValueOnce(null);

    await POST(jsonReq("POST", { ...{ value: "100%", valueEn: "100%", label: "Bénévole", labelEn: "Volunteer-run" }, requestKey: KEY }));
    const replay = await POST(jsonReq("POST", { ...{ value: "100%", valueEn: "100%", label: "Bénévole", labelEn: "Volunteer-run" }, requestKey: KEY }));

    expect(replay.status).toBe(201);
    expect(service.createAboutStat).toHaveBeenCalledTimes(2);
  });

  it("POST_replayAfterEdit_returnsCurrentVersion", async () => {
    jest.mocked(getCurrentUser).mockResolvedValue(admin);
    jest.mocked(service.createAboutStat).mockResolvedValue(created);
    const current = { ...created, value: "99%" };
    jest.mocked(service.findAboutStat).mockResolvedValueOnce(current);

    await POST(jsonReq("POST", { ...{ value: "100%", valueEn: "100%", label: "Bénévole", labelEn: "Volunteer-run" }, requestKey: KEY }));
    const replay = await POST(jsonReq("POST", { ...{ value: "100%", valueEn: "100%", label: "Bénévole", labelEn: "Volunteer-run" }, requestKey: KEY }));

    expect(await replay.json()).toEqual({ stat: current });
    expect(service.createAboutStat).toHaveBeenCalledTimes(1);
  });

  it("POST_nullBody_returns400InvalidBody", async () => {
    jest.mocked(getCurrentUser).mockResolvedValue(admin);

    const res = await POST(jsonReq("POST", null));

    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "INVALID_BODY" });
    expect(service.createAboutStat).not.toHaveBeenCalled();
  });
});
