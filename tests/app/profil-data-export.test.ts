import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";

/**
 * Le bouton « Exporter mes données » (`useDataExport`, audit PQ m10) joué sans
 * DOM, comme `profil-dm-test-button.test.tsx` : le crochet est appelé comme une
 * fonction, ses `useState` lus dans des cases, `fetch` et le lien simulés.
 */
const cells: unknown[] = [];
let cursor = 0;
const refs: { current: unknown }[] = [];
let refCursor = 0;
jest.mock("react", () => {
  const actual = jest.requireActual<typeof import("react")>("react");
  return {
    ...actual,
    useCallback: <T,>(fn: T) => fn,
    useRef: <T,>(initial: T) => {
      const index = refCursor++;
      if (!(index in refs)) refs[index] = { current: initial };
      return refs[index] as { current: T };
    },
    useState: <T,>(initial: T | (() => T)) => {
      const index = cursor++;
      if (!(index in cells)) cells[index] = typeof initial === "function" ? (initial as () => T)() : initial;
      const set = (next: T | ((previous: T) => T)) => {
        cells[index] = typeof next === "function" ? (next as (previous: T) => T)(cells[index] as T) : next;
      };
      return [cells[index] as T, set];
    },
  };
});

import {
  DATA_EXPORT_DEFAULT_FILENAME,
  dataExportErrorMessage,
  dataExportFilename,
  useDataExport,
} from "@/app/(secured)/profil/useDataExport";
import { FR_PROFILE } from "@/app/(secured)/profil/_lib/profile-text";
import { scopedText } from "@/lib/shared/scoped-text";
import { messagesFor } from "@/lib/server/i18n-messages";

const EN_PROFILE = scopedText("en", messagesFor("en").profile);

type FakeLink = { href: string; download: string; click: jest.Mock; remove: jest.Mock };
let link: FakeLink;
const append = jest.fn();
const fetchMock = jest.fn<typeof fetch>();
const onError = jest.fn<(message: string) => void>();

const onSuccess = jest.fn<(message: string) => void>();

function useExportHarness(withSuccess = false) {
  cursor = 0;
  refCursor = 0;
  return useDataExport(onError, FR_PROFILE, withSuccess ? onSuccess : undefined);
}

beforeEach(() => {
  cells.length = 0;
  refs.length = 0;
  jest.clearAllMocks();
  link = { href: "", download: "", click: jest.fn(), remove: jest.fn() };
  Object.assign(globalThis, {
    fetch: fetchMock,
    document: { createElement: () => link, body: { append } },
  });
  jest.spyOn(URL, "createObjectURL").mockReturnValue("blob:export");
  jest.spyOn(URL, "revokeObjectURL").mockImplementation(() => undefined);
});

afterEach(() => {
  jest.restoreAllMocks();
  delete (globalThis as { document?: unknown }).document;
});

describe("dataExportFilename", () => {
  it("dataExportFilename_safeHeaderName_keepsIt", () => {
    expect(dataExportFilename('attachment; filename="bluegenji-donnees-42.json"')).toBe("bluegenji-donnees-42.json");
  });

  it("dataExportFilename_unsafeHeaderName_fallsBackToDefault", () => {
    expect(dataExportFilename('attachment; filename="../../etc/passwd"')).toBe(DATA_EXPORT_DEFAULT_FILENAME);
  });

  it("dataExportFilename_missingHeader_fallsBackToDefault", () => {
    expect(dataExportFilename(null)).toBe(DATA_EXPORT_DEFAULT_FILENAME);
  });
});

describe("dataExportErrorMessage", () => {
  it("dataExportErrorMessage_tooManyRequests_saysHourlyLimit", () => {
    expect(dataExportErrorMessage("TOO_MANY_REQUESTS")).toBe(FR_PROFILE.t("account.exportTooMany"));
  });

  it("dataExportErrorMessage_tooManyRequestsInEnglish_saysHourlyLimitInEnglish", () => {
    expect(dataExportErrorMessage("TOO_MANY_REQUESTS", EN_PROFILE)).toBe(
      "Too many exports requested. Try again in an hour at most.",
    );
  });

  it("dataExportErrorMessage_expiredSession_saysReconnect", () => {
    expect(dataExportErrorMessage("UNAUTHORIZED")).toBe(FR_PROFILE.t("errors.shared.UNAUTHORIZED"));
  });

  it("dataExportErrorMessage_unknownCode_neverShowsTheCode", () => {
    expect(dataExportErrorMessage("PROFILE_EXPORT_FAILED")).toBe(FR_PROFILE.t("account.exportFailed"));
  });
});

describe("useDataExport", () => {
  it("start_exportServed_downloadsTheFileUnderItsName", async () => {
    fetchMock.mockResolvedValue(
      new Response("{}", { status: 200, headers: { "content-disposition": 'attachment; filename="bluegenji-donnees-42.json"' } }),
    );

    await useExportHarness().start();

    expect(link.download).toBe("bluegenji-donnees-42.json");
    expect(link.href).toBe("blob:export");
    expect(link.click).toHaveBeenCalledTimes(1);
    expect(onError).not.toHaveBeenCalled();
  });

  it("start_hourlyLimitReached_toastsAndSavesNoFile", async () => {
    fetchMock.mockResolvedValue(Response.json({ error: "TOO_MANY_REQUESTS" }, { status: 429 }));

    await useExportHarness().start();

    expect(onError).toHaveBeenCalledWith(FR_PROFILE.t("account.exportTooMany"));
    expect(link.click).not.toHaveBeenCalled();
  });

  it("start_networkFailure_toastsGenericFailure", async () => {
    fetchMock.mockRejectedValue(new TypeError("Failed to fetch"));

    await useExportHarness().start();

    expect(onError).toHaveBeenCalledWith(FR_PROFILE.t("account.exportFailed"));
  });

  it("start_exportServed_announcesTheDownload", async () => {
    fetchMock.mockResolvedValue(new Response("{}", { status: 200 }));

    await useExportHarness(true).start();

    expect(onSuccess).toHaveBeenCalledWith(FR_PROFILE.t("account.exportDone"));
  });

  it("start_exportServedWithoutCallback_stillDownloads", async () => {
    fetchMock.mockResolvedValue(new Response("{}", { status: 200 }));

    await useExportHarness().start();

    expect(link.click).toHaveBeenCalledTimes(1);
  });

  it("start_refusedOrNetworkFailure_neverAnnouncesSuccess", async () => {
    fetchMock.mockResolvedValueOnce(Response.json({ error: "TOO_MANY_REQUESTS" }, { status: 429 }));
    await useExportHarness(true).start();
    fetchMock.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    await useExportHarness(true).start();

    expect(onSuccess).not.toHaveBeenCalled();
  });

  it("messages_exportAndSecurityRefusals_namePracticalDelays", () => {
    expect(FR_PROFILE.t("account.exportTooMany")).toContain("une heure");
    expect(EN_PROFILE.t("account.exportDone")).toBe("Export downloaded.");
    expect(FR_PROFILE.t("deletion.errors.TOO_MANY_REQUESTS")).toContain("quinzaine de minutes");
    expect(FR_PROFILE.t("connections.errors.TOO_MANY_REQUESTS")).toContain("quinzaine de minutes");
    expect(EN_PROFILE.t("connections.errors.TOO_MANY_REQUESTS")).toContain("fifteen minutes");
  });

  it("start_afterCompletion_clearsTheBusyState", async () => {
    fetchMock.mockResolvedValue(Response.json({ error: "TOO_MANY_REQUESTS" }, { status: 429 }));

    await useExportHarness().start();

    expect(useExportHarness().exporting).toBe(false);
  });

  it("start_secondClickWhileRunning_sendsOneRequest", async () => {
    const gate: { finish?: (res: Response) => void } = {};
    fetchMock.mockReturnValue(new Promise<Response>((resolve) => { gate.finish = resolve; }));
    const { start } = useExportHarness();

    const first = start();
    await start();
    gate.finish?.(Response.json({ error: "TOO_MANY_REQUESTS" }, { status: 429 }));
    await first;

    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
