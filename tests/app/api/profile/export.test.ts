import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";

jest.mock("@/lib/server/auth");
jest.mock("@/lib/server/users/data-export");

import { GET } from "@/app/api/profile/export/route";
import { getCurrentUser } from "@/lib/server/auth";
import { exportOwnData } from "@/lib/server/users/data-export";
import { emptyDeepStats } from "@/lib/shared/stats";
import type { PersonalDataExport } from "@/lib/shared/types";
import { authUser } from "../../../helpers/auth-user";
import { DATA_EXPORT_ATTEMPT_RULE, DATA_EXPORT_RULE } from "@/lib/server/api-guard";
import { checkRateLimit, rateLimitIdentity, resetRateLimit } from "@/lib/server/rate-limit";

const user = authUser({ id: 42 });

function sampleExport(): PersonalDataExport {
  return {
    exportedAt: "2026-07-04T00:00:00.000Z",
    account: {
      id: 42,
      pseudo: "player",
      discordId: "123",
      discordPseudo: "player#0001",
      discordVerifiedAt: null,
      // La porte par laquelle le Discord a été rattaché fait partie de ce que
      // l'export rend : `null` ici, comme sur un rattachement antérieur à la
      // colonne (`lib/shared/account-connections.ts`).
      discordLinkMethod: null,
      googleSub: null,
      blizzardSub: null,
      isAdult: true,
      isAdmin: false,
      locale: "fr",
      matchDmEnabled: true,
      recruitmentModalOff: false,
      recruitmentModalBackOn: false,
      discordCertifyPromptDismissedAt: null,
      certificationPromptDismissedAt: null,
      refereeObjectionAt: null,
      overwatchBattletagTyped: false,
      planningGuest: false,
      createdAt: "2026-01-01T00:00:00.000Z",
    },
    profile: {
      avatarUrl: null,
      overwatchBattletag: "Player#1234",
      battletagFromBlizzard: false,
      marvelRivalsTag: null,
      visibility: { avatar: false, overwatch: false, marvel: false, major: false, discord: false },
      openToRecruitment: true,
    },
    stats: emptyDeepStats(new Date("2026-07-04T00:00:00.000Z")),
    teamsTimeline: [],
    tournaments: [],
    privacyAcknowledgments: [],
    pushNotifications: { devices: [], disabledTopics: [] },
    getiAlerts: [],
    connectionLogs: [{ event: "LOGIN_GOOGLE", ip: "203.0.113.7", createdAt: "2026-07-01T10:00:00.000Z" }],
    mapEntries: [],
    liveAnnouncements: [],
    casts: [],
    providedStreamLinks: [],
    refereeAssignments: [],
    prodAssignments: [],
    liveTriggers: [],
    planning: { availability: [], assignments: [], history: [], staffActions: [], assignmentsSet: [], soloCaster: null },
    suspensions: [],
    termsAcceptances: [],
    reports: [],
  };
}

describe("GET /api/profile/export", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    resetRateLimit();
  });
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it("rejects anonymous users with 401", async () => {
    jest.mocked(getCurrentUser).mockResolvedValue(null);
    const res = await GET();
    expect(res.status).toBe(401);
    expect(exportOwnData).not.toHaveBeenCalled();
  });

  it("exports only the authenticated user's own data", async () => {
    jest.mocked(getCurrentUser).mockResolvedValue(user);
    jest.mocked(exportOwnData).mockResolvedValue(sampleExport());

    const res = await GET();
    expect(res.status).toBe(200);
    // L'export porte sur l'id du user authentifié — jamais un tiers.
    expect(exportOwnData).toHaveBeenCalledWith(42);

    const body = JSON.parse(await res.text()) as PersonalDataExport;
    expect(body.account.id).toBe(42);
    // L'adresse n'a plus de champ : la colonne a été retirée de `bg_users`, et
    // l'export ne peut donc plus la porter (`docs/DATABASE_SCHEMA.md`). Le type
    // refuse déjà un `email` dans le gabarit (`npm run typecheck`) ; l'assertion
    // tient la règle sur ce que la route **renvoie**, qu'aucun type ne borne.
    expect(body.account).not.toHaveProperty("email");
  });

  it("serves the payload as a downloadable JSON attachment", async () => {
    jest.mocked(getCurrentUser).mockResolvedValue(user);
    jest.mocked(exportOwnData).mockResolvedValue(sampleExport());

    const res = await GET();
    expect(res.headers.get("content-type")).toContain("application/json");
    expect(res.headers.get("content-disposition")).toBe(
      'attachment; filename="bluegenji-donnees-42.json"',
    );
    expect(res.headers.get("cache-control")).toBe("no-store");
  });

  it("returns 404 when the profile no longer exists", async () => {
    jest.mocked(getCurrentUser).mockResolvedValue(user);
    jest.mocked(exportOwnData).mockRejectedValue(new Error("PROFILE_NOT_FOUND"));

    const res = await GET();
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "PROFILE_NOT_FOUND" });
  });

  it("profileExport_atHourlyLimit_stillServes", async () => {
    // L'export est la route la plus chère qu'un compte puisse appeler : trois
    // par heure suffisent à qui veut ses données (audit PQ m10).
    jest.mocked(getCurrentUser).mockResolvedValue(user);
    jest.mocked(exportOwnData).mockResolvedValue(sampleExport());
    await GET();
    await GET();

    const res = await GET();

    expect(DATA_EXPORT_RULE.limit).toBe(3);
    expect(res.status).toBe(200);
  });

  it("profileExport_overHourlyLimit_returns429WithoutBuildingExport", async () => {
    jest.mocked(getCurrentUser).mockResolvedValue(user);
    jest.mocked(exportOwnData).mockResolvedValue(sampleExport());
    await GET();
    await GET();
    await GET();
    jest.mocked(exportOwnData).mockClear();

    const res = await GET();

    expect(res.status).toBe(429);
    expect(res.headers.get("Retry-After")).not.toBeNull();
    expect(await res.json()).toEqual({ error: "TOO_MANY_REQUESTS" });
    expect(exportOwnData).not.toHaveBeenCalled();
  });

  it("profileExport_serverFailures_refundQuota", async () => {
    // Une panne ne consomme pas l'un des trois exports de l'heure (revue PQ-2).
    jest.mocked(getCurrentUser).mockResolvedValue(user);
    jest.mocked(exportOwnData).mockRejectedValue(new Error("connect ECONNREFUSED"));
    await GET();
    await GET();
    await GET();
    jest.mocked(exportOwnData).mockResolvedValue(sampleExport());

    const res = await GET();

    expect(res.status).toBe(200);
  });

  // Revue PQ-2, cycle 2 : les tentatives ne se rendent jamais, et un échec ne
  // renvoie qu'un code.
  describe("failed attempts", () => {
    beforeEach(() => {
      jest.spyOn(console, "error").mockImplementation(() => undefined);
      jest.mocked(getCurrentUser).mockResolvedValue(user);
      jest.mocked(exportOwnData).mockRejectedValue(new Error("connect ECONNREFUSED 127.0.0.1:3306"));
    });

    it("profileExport_attemptsExhaustedByFailures_returns429WithoutBuildingExport", async () => {
      for (let i = 0; i < DATA_EXPORT_ATTEMPT_RULE.limit; i += 1) await GET();
      jest.mocked(exportOwnData).mockClear();

      const res = await GET();

      expect(DATA_EXPORT_ATTEMPT_RULE.limit).toBe(10);
      expect(res.status).toBe(429);
      expect(exportOwnData).not.toHaveBeenCalled();
    });

    it("profileExport_nineFailures_tenthAttemptServes", async () => {
      for (let i = 0; i < DATA_EXPORT_ATTEMPT_RULE.limit - 1; i += 1) await GET();
      jest.mocked(exportOwnData).mockResolvedValue(sampleExport());

      const res = await GET();

      expect(res.status).toBe(200);
    });

    it("profileExport_attemptRefusal_refundsExportSlot", async () => {
      for (let i = 0; i < DATA_EXPORT_ATTEMPT_RULE.limit; i += 1) await GET();

      await GET();

      expect(checkRateLimit(DATA_EXPORT_RULE, rateLimitIdentity(42)).remaining).toBe(DATA_EXPORT_RULE.limit);
    });

    it("profileExport_driverError_returnsExportFailed500WithoutMessage", async () => {
      const res = await GET();

      expect(res.status).toBe(500);
      expect(await res.json()).toEqual({ error: "EXPORT_FAILED" });
    });
  });
});
