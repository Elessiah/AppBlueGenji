import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import {
  LOGIN_CODE_TARGET_WINDOW_MS,
  MAX_LOGIN_CODE_TARGETS_PER_NETWORK,
  MAX_TRACKED_NETWORKS,
  admitLoginCodeTarget,
  resetLoginCodeTargets,
  trackedLoginCodeNetworks,
} from "@/lib/server/users/login-code-network-targets";

/**
 * Part d'un réseau appelant en comptes Discord distincts, par journée
 * glissante : un seul appelant ne remplit pas le plafond du site.
 */

const NETWORK = "203.0.113.7";
const T0 = 1_000_000;

/** Remplit la part de `network` avec des comptes `account-0`… à l'instant `now`. */
function fillShare(network: string, now: number, count = MAX_LOGIN_CODE_TARGETS_PER_NETWORK): void {
  for (let i = 0; i < count; i += 1) admitLoginCodeTarget(network, `account-${i}`, now);
}

describe("admitLoginCodeTarget", () => {
  beforeEach(() => {
    resetLoginCodeTargets();
  });

  it("admitLoginCodeTarget_newNetwork_admitsAndTracks", () => {
    const admitted = admitLoginCodeTarget(NETWORK, "account-a", T0);

    expect(admitted).toBe(true);
    expect(trackedLoginCodeNetworks()).toBe(1);
  });

  it("admitLoginCodeTarget_thirtiethDistinctAccount_admitted", () => {
    fillShare(NETWORK, T0, MAX_LOGIN_CODE_TARGETS_PER_NETWORK - 1);

    expect(admitLoginCodeTarget(NETWORK, "last-account", T0)).toBe(true);
  });

  it("admitLoginCodeTarget_thirtyFirstDistinctAccount_refused", () => {
    fillShare(NETWORK, T0);

    expect(admitLoginCodeTarget(NETWORK, "one-too-many", T0)).toBe(false);
  });

  it("admitLoginCodeTarget_alreadyAdmittedAccountWhenFull_stillAdmitted", () => {
    fillShare(NETWORK, T0);

    expect(admitLoginCodeTarget(NETWORK, "account-0", T0 + 1)).toBe(true);
  });

  it("admitLoginCodeTarget_otherNetwork_hasOwnShare", () => {
    fillShare(NETWORK, T0);

    expect(admitLoginCodeTarget("2001:db8:1:2::/64", "one-too-many", T0)).toBe(true);
  });

  it("admitLoginCodeTarget_windowElapsed_shareReopens", () => {
    fillShare(NETWORK, T0);

    expect(admitLoginCodeTarget(NETWORK, "next-day", T0 + LOGIN_CODE_TARGET_WINDOW_MS)).toBe(true);
  });

  it("admitLoginCodeTarget_justBeforeWindowEnd_stillRefused", () => {
    fillShare(NETWORK, T0);

    expect(admitLoginCodeTarget(NETWORK, "too-early", T0 + LOGIN_CODE_TARGET_WINDOW_MS - 1)).toBe(false);
  });

  it("admitLoginCodeTarget_trackedNetworksAtMax_evictsOldestKeepsBound", () => {
    fillShare("first-network", T0);
    for (let i = 1; i < MAX_TRACKED_NETWORKS; i += 1) admitLoginCodeTarget(`network-${i}`, "someone", T0);

    admitLoginCodeTarget("newcomer", "someone", T0);

    expect(trackedLoginCodeNetworks()).toBe(MAX_TRACKED_NETWORKS);
    // La part pleine du plus ancien réseau a été oubliée : elle se rouvre.
    expect(admitLoginCodeTarget("first-network", "one-too-many", T0)).toBe(true);
  });

  it("admitLoginCodeTarget_trackedNetworksAtMaxWithExpired_purgesExpiredFirst", () => {
    const half = MAX_TRACKED_NETWORKS / 2;
    for (let i = 0; i < half; i += 1) admitLoginCodeTarget(`old-${i}`, "someone", T0);
    const later = T0 + LOGIN_CODE_TARGET_WINDOW_MS;
    for (let i = 0; i < half; i += 1) admitLoginCodeTarget(`recent-${i}`, "someone", later);

    admitLoginCodeTarget("newcomer", "someone", later);

    expect(trackedLoginCodeNetworks()).toBe(half + 1);
  });

  describe("durée de garde", () => {
    afterEach(() => {
      resetLoginCodeTargets();
      jest.useRealTimers();
    });

    it("admitLoginCodeTarget_windowEndsWithoutNewRequest_networkForgotten", () => {
      // Durée déclarée au registre (T02, T17) : le réseau est oublié à la fin
      // de sa fenêtre même si plus aucune demande n'arrive.
      jest.useFakeTimers();
      admitLoginCodeTarget(NETWORK, "account-a");

      jest.advanceTimersByTime(LOGIN_CODE_TARGET_WINDOW_MS);

      expect(trackedLoginCodeNetworks()).toBe(0);
    });

    it("admitLoginCodeTarget_beforeWindowEnd_networkKept", () => {
      jest.useFakeTimers();
      admitLoginCodeTarget(NETWORK, "account-a");

      jest.advanceTimersByTime(LOGIN_CODE_TARGET_WINDOW_MS - 1);

      expect(trackedLoginCodeNetworks()).toBe(1);
    });
  });
});
