import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { createThrottledWarning } from "@/lib/server/throttled-warning";

/**
 * Une ligne par code et par fenêtre au plus : une route publique inondée ne
 * fait pas grossir les journaux pm2 d'autant, mais rien n'est perdu en
 * silence — la ligne suivante dit combien ont été tues.
 */
describe("createThrottledWarning", () => {
  let warn: jest.SpiedFunction<typeof console.warn>;

  beforeEach(() => {
    warn = jest.spyOn(console, "warn").mockImplementation(() => undefined);
  });

  afterEach(() => {
    warn.mockRestore();
  });

  it("warn_firstCallForCode_writesLine", () => {
    const throttled = createThrottledWarning("p", "m", 60_000);

    throttled.warn("A", 0);

    expect(warn.mock.calls).toEqual([["[p] m : A"]]);
  });

  it("warn_repeatWithinWindow_suppressed", () => {
    const throttled = createThrottledWarning("p", "m", 60_000);
    throttled.warn("A", 0);

    throttled.warn("A", 59_999);

    expect(warn).toHaveBeenCalledTimes(1);
  });

  it("warn_afterWindow_writesWithSuppressedCount", () => {
    const throttled = createThrottledWarning("p", "m", 60_000);
    throttled.warn("A", 0);
    throttled.warn("A", 10);
    throttled.warn("A", 20);

    throttled.warn("A", 60_000);

    expect(warn.mock.calls[1]).toEqual(["[p] m : A (+2 tus depuis la ligne précédente)"]);
  });

  it("warn_afterWindowNothingSuppressed_noCountSuffix", () => {
    const throttled = createThrottledWarning("p", "m", 60_000);
    throttled.warn("A", 0);

    throttled.warn("A", 60_000);

    expect(warn.mock.calls[1]).toEqual(["[p] m : A"]);
  });

  it("warn_otherCode_independentWindow", () => {
    const throttled = createThrottledWarning("p", "m", 60_000);
    throttled.warn("A", 0);

    throttled.warn("B", 1);

    expect(warn.mock.calls).toEqual([["[p] m : A"], ["[p] m : B"]]);
  });

  it("reset_clearsWindows_nextCallWrites", () => {
    const throttled = createThrottledWarning("p", "m", 60_000);
    throttled.warn("A", 0);
    throttled.reset();

    throttled.warn("A", 1);

    expect(warn.mock.calls).toEqual([["[p] m : A"], ["[p] m : A"]]);
  });
});
