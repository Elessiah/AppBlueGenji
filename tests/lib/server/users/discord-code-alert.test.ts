import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";

jest.mock("@/lib/server/database");
jest.mock("@/lib/server/notify", () => ({ notifyStaff: jest.fn() }));

import { notifyStaff } from "@/lib/server/notify";
import {
  ALERT_COOLDOWN_MS,
  DISCORD_LOGIN_CODES_ALERT_THRESHOLD,
  alertLoginCodeVolume,
  loginCodeAlertKind,
  resetLoginCodeAlerts,
} from "@/lib/server/users/discord-code-alert";

beforeEach(() => {
  resetLoginCodeAlerts();
  jest.mocked(notifyStaff).mockReset();
  jest.mocked(notifyStaff).mockResolvedValue({ discord: null, discordUnreachedUserIds: [], pushed: 0 });
  jest.spyOn(console, "warn").mockImplementation(() => undefined);
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe("loginCodeAlertKind", () => {
  it("loginCodeAlertKind_belowThreshold_returnsNull", () => {
    expect(loginCodeAlertKind(DISCORD_LOGIN_CODES_ALERT_THRESHOLD - 1, false)).toBeNull();
  });

  it("loginCodeAlertKind_atThreshold_returnsThreshold", () => {
    expect(loginCodeAlertKind(DISCORD_LOGIN_CODES_ALERT_THRESHOLD, false)).toBe("THRESHOLD");
  });

  it("loginCodeAlertKind_paused_returnsPaused", () => {
    expect(loginCodeAlertKind(0, true)).toBe("PAUSED");
  });
});

describe("alertLoginCodeVolume", () => {
  it("alertLoginCodeVolume_thresholdCrossed_notifiesStaffOnTopic", () => {
    alertLoginCodeVolume(DISCORD_LOGIN_CODES_ALERT_THRESHOLD, false, 1_000);

    expect(notifyStaff).toHaveBeenCalledTimes(1);
    const notification = jest.mocked(notifyStaff).mock.calls[0][0];
    expect(notification.topic).toBe("LOGIN_CODE_ALERT");
    // Aucun compte nommé : le push ne porte qu'un volume.
    expect(notification.push("fr").body).toContain(String(DISCORD_LOGIN_CODES_ALERT_THRESHOLD));
  });

  it("alertLoginCodeVolume_withinCooldown_notifiesOnce", () => {
    alertLoginCodeVolume(DISCORD_LOGIN_CODES_ALERT_THRESHOLD, false, 1_000);
    alertLoginCodeVolume(DISCORD_LOGIN_CODES_ALERT_THRESHOLD + 50, false, 1_000 + ALERT_COOLDOWN_MS - 1);

    expect(notifyStaff).toHaveBeenCalledTimes(1);
  });

  it("alertLoginCodeVolume_afterCooldown_notifiesAgain", () => {
    alertLoginCodeVolume(DISCORD_LOGIN_CODES_ALERT_THRESHOLD, false, 1_000);
    alertLoginCodeVolume(DISCORD_LOGIN_CODES_ALERT_THRESHOLD, false, 1_000 + ALERT_COOLDOWN_MS);

    expect(notifyStaff).toHaveBeenCalledTimes(2);
  });

  it("alertLoginCodeVolume_belowThreshold_doesNotNotify", () => {
    alertLoginCodeVolume(DISCORD_LOGIN_CODES_ALERT_THRESHOLD - 1, false, 1_000);

    expect(notifyStaff).not.toHaveBeenCalled();
  });
});
