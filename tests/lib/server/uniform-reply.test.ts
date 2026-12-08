import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { BOT_LOGIN_FETCH_TIMEOUT_MS } from "@/lib/server/bot-integration";
import { DISCORD_CODE_ISSUE_SLOT_FLOOR_MS, holdReplyUntil } from "@/lib/server/uniform-reply";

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

describe("DISCORD_CODE_ISSUE_SLOT_FLOOR_MS", () => {
  it("slotFloor_coversResolvePlusSendTimeoutsWithDbMargin", () => {
    // Recherche puis envoi, deux appels au bot bornés chacun, plus la base :
    // un membre ne doit pas tenir sa place plus longtemps qu'un tag inconnu.
    expect(DISCORD_CODE_ISSUE_SLOT_FLOOR_MS).toBeGreaterThanOrEqual(2 * BOT_LOGIN_FETCH_TIMEOUT_MS + 1_000);
  });
});
