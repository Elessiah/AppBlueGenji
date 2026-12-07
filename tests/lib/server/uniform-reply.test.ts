import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { holdReplyUntil } from "@/lib/server/uniform-reply";

describe("holdReplyUntil", () => {
  beforeEach(() => {
    jest.useFakeTimers({ now: 10_000 });
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it("holdReplyUntil_floorNotReached_waitsRemainder", async () => {
    let done = false;
    const held = holdReplyUntil(9_500, 2_000).then(() => {
      done = true;
    });

    await jest.advanceTimersByTimeAsync(1_499);
    expect(done).toBe(false);
    await jest.advanceTimersByTimeAsync(1);
    await held;
    expect(done).toBe(true);
  });

  it("holdReplyUntil_floorAlreadyPassed_resolvesImmediately", async () => {
    await expect(holdReplyUntil(5_000, 2_000)).resolves.toBeUndefined();
  });
});
