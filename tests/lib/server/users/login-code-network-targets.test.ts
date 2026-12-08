import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import {
  LOGIN_CODE_TARGET_WINDOW_MS,
  MAX_LOGIN_CODE_TARGETS_PER_NETWORK,
  MAX_RESENDS_PER_PLACE,
  MAX_TRACKED_NETWORKS,
  admitLoginCodeTarget,
  normalizeLoginCodeTarget,
  resetLoginCodeTargets,
  trackedLoginCodeNetworks,
} from "@/lib/server/users/login-code-network-targets";

/**
 * Part d'un réseau appelant en demandes, sur une fenêtre de quatre heures :
 * comptée avant toute résolution, chaque demande y prend une place (sauf le
 * renvoi, jeton précédent à l'appui) ; son refus ne dépend que de ce que
 * l'appelant a demandé, et un seul appelant ne remplit pas le plafond du site.
 */

const NETWORK = "203.0.113.7";
const T0 = 1_000_000;

/** Jeton de défi de test n° `n` (forme réelle : 32 caractères base64url). */
function ticket(n: number): string {
  return `t${String(n).padStart(31, "0")}`;
}

/** Admet `handle` et lie sa place au jeton `boundTicket`. */
function admitBound(network: string, handle: string, boundTicket: string, now: number, previous: string | null = null): boolean {
  const verdict = admitLoginCodeTarget(network, handle, now, previous);
  if (verdict.admitted) verdict.bind(boundTicket);
  return verdict.admitted;
}

/** Remplit la part de `network` avec des cibles `target-0`… à l'instant `now`. */
function fillShare(network: string, now: number, count = MAX_LOGIN_CODE_TARGETS_PER_NETWORK): void {
  for (let i = 0; i < count; i += 1) admitLoginCodeTarget(network, `target-${i}`, now);
}

describe("admitLoginCodeTarget", () => {
  beforeEach(() => {
    resetLoginCodeTargets();
  });

  it("admitLoginCodeTarget_newNetwork_admitsAndTracks", () => {
    const verdict = admitLoginCodeTarget(NETWORK, "target-a", T0);

    expect(verdict.admitted).toBe(true);
    expect(trackedLoginCodeNetworks()).toBe(1);
  });

  it("admitLoginCodeTarget_lastPlace_admitted", () => {
    fillShare(NETWORK, T0, MAX_LOGIN_CODE_TARGETS_PER_NETWORK - 1);

    expect(admitLoginCodeTarget(NETWORK, "last-target", T0).admitted).toBe(true);
  });

  it("admitLoginCodeTarget_onePastLimit_refusedWithRetryAfter", () => {
    fillShare(NETWORK, T0);

    const verdict = admitLoginCodeTarget(NETWORK, "one-too-many", T0 + 1_000);

    expect(verdict).toEqual({ admitted: false, retryAfterMs: LOGIN_CODE_TARGET_WINDOW_MS - 1_000 });
  });

  it("admitLoginCodeTarget_sameHandleWithoutTicketWhenFull_refused", () => {
    // Aucune exemption pour un tag déjà vu : un voisin du même réseau ne lit
    // pas, part pleine, quels tags ont été demandés.
    fillShare(NETWORK, T0);

    expect(admitLoginCodeTarget(NETWORK, "target-0", T0 + 1).admitted).toBe(false);
  });

  it("admitLoginCodeTarget_resendWithBoundTicketWhenFull_admitted", () => {
    admitBound(NETWORK, "keryan", ticket(1), T0);
    fillShare(NETWORK, T0, MAX_LOGIN_CODE_TARGETS_PER_NETWORK - 1);

    expect(admitLoginCodeTarget(NETWORK, "keryan", T0 + 1, ticket(1)).admitted).toBe(true);
  });

  it("admitLoginCodeTarget_resendCaseOrAtVariant_reusesPlace", () => {
    admitBound(NETWORK, "Keryan", ticket(1), T0);
    fillShare(NETWORK, T0, MAX_LOGIN_CODE_TARGETS_PER_NETWORK - 1);

    expect(admitLoginCodeTarget(NETWORK, " @keryan ", T0, ticket(1)).admitted).toBe(true);
  });

  it("admitLoginCodeTarget_ticketForOtherHandle_takesNewPlace", () => {
    admitBound(NETWORK, "keryan", ticket(1), T0);
    fillShare(NETWORK, T0, MAX_LOGIN_CODE_TARGETS_PER_NETWORK - 1);

    expect(admitLoginCodeTarget(NETWORK, "someone-else", T0, ticket(1)).admitted).toBe(false);
  });

  it("admitLoginCodeTarget_unboundTicket_notReusable", () => {
    admitLoginCodeTarget(NETWORK, "keryan", T0);
    fillShare(NETWORK, T0, MAX_LOGIN_CODE_TARGETS_PER_NETWORK - 1);

    expect(admitLoginCodeTarget(NETWORK, "keryan", T0, ticket(1)).admitted).toBe(false);
  });

  it("admitLoginCodeTarget_ticketFromOtherNetwork_notReusable", () => {
    admitBound("198.51.100.1", "keryan", ticket(1), T0);
    fillShare(NETWORK, T0);

    expect(admitLoginCodeTarget(NETWORK, "keryan", T0, ticket(1)).admitted).toBe(false);
  });

  it("admitLoginCodeTarget_resendsUpToMax_thenNewPlaceNeeded", () => {
    admitBound(NETWORK, "keryan", ticket(0), T0);
    fillShare(NETWORK, T0, MAX_LOGIN_CODE_TARGETS_PER_NETWORK - 1);
    expect(admitBound(NETWORK, "keryan", ticket(1), T0, ticket(0))).toBe(true);
    expect(admitBound(NETWORK, "keryan", ticket(2), T0, ticket(1))).toBe(true);
    expect(admitBound(NETWORK, "keryan", ticket(3), T0, ticket(2))).toBe(true);
    expect(MAX_RESENDS_PER_PLACE).toBe(3);

    expect(admitLoginCodeTarget(NETWORK, "keryan", T0, ticket(3)).admitted).toBe(false);
  });

  it("admitLoginCodeTarget_resendReplacesTicket_oldTicketSpent", () => {
    admitBound(NETWORK, "keryan", ticket(0), T0);
    fillShare(NETWORK, T0, MAX_LOGIN_CODE_TARGETS_PER_NETWORK - 1);
    admitBound(NETWORK, "keryan", ticket(1), T0, ticket(0));

    expect(admitLoginCodeTarget(NETWORK, "keryan", T0, ticket(0)).admitted).toBe(false);
  });

  it("admitLoginCodeTarget_release_freesNewTarget", () => {
    fillShare(NETWORK, T0, MAX_LOGIN_CODE_TARGETS_PER_NETWORK - 1);
    const last = admitLoginCodeTarget(NETWORK, "dropped", T0);
    if (!last.admitted) throw new Error("expected admitted");

    last.release();

    expect(admitLoginCodeTarget(NETWORK, "replacement", T0).admitted).toBe(true);
  });

  it("admitLoginCodeTarget_releaseAfterBind_keepsPlace", () => {
    fillShare(NETWORK, T0, MAX_LOGIN_CODE_TARGETS_PER_NETWORK - 1);
    const last = admitLoginCodeTarget(NETWORK, "sent", T0);
    if (!last.admitted) throw new Error("expected admitted");
    last.bind(ticket(1));

    last.release();

    expect(admitLoginCodeTarget(NETWORK, "one-too-many", T0).admitted).toBe(false);
  });

  it("admitLoginCodeTarget_releaseOfFreshShare_forgetsNetwork", () => {
    const only = admitLoginCodeTarget(NETWORK, "dropped", T0);
    if (!only.admitted) throw new Error("expected admitted");

    only.release();

    expect(trackedLoginCodeNetworks()).toBe(0);
  });

  it("admitLoginCodeTarget_otherNetwork_hasOwnShare", () => {
    fillShare(NETWORK, T0);

    expect(admitLoginCodeTarget("2001:db8:1::/56", "one-too-many", T0).admitted).toBe(true);
  });

  it("admitLoginCodeTarget_windowElapsed_shareReopens", () => {
    fillShare(NETWORK, T0);

    expect(admitLoginCodeTarget(NETWORK, "next-window", T0 + LOGIN_CODE_TARGET_WINDOW_MS).admitted).toBe(true);
  });

  it("admitLoginCodeTarget_justBeforeWindowEnd_stillRefused", () => {
    fillShare(NETWORK, T0);

    expect(admitLoginCodeTarget(NETWORK, "too-early", T0 + LOGIN_CODE_TARGET_WINDOW_MS - 1).admitted).toBe(false);
  });

  it("admitLoginCodeTarget_trackerFullOfLiveWindows_evictsOldestForNewcomer", () => {
    // Refuser les réseaux nouveaux laissait dix mille adresses fermer la
    // porte à tous : la plus ancienne fenêtre est oubliée.
    fillShare("first-network", T0);
    for (let i = 1; i < MAX_TRACKED_NETWORKS; i += 1) admitLoginCodeTarget(`network-${i}`, "someone", T0 + 1);

    const newcomer = admitLoginCodeTarget("newcomer", "someone", T0 + 10);
    if (newcomer.admitted) newcomer.bind(ticket(1));

    expect(newcomer.admitted).toBe(true);
    expect(trackedLoginCodeNetworks()).toBe(MAX_TRACKED_NETWORKS);
    expect(admitLoginCodeTarget("first-network", "one-more", T0 + 10).admitted).toBe(true);
  });

  it("admitLoginCodeTarget_trackerFullNewcomerReleased_evictsNobody", () => {
    // Une demande refusée ensuite (file pleine) n'efface la part de personne.
    fillShare("first-network", T0);
    for (let i = 1; i < MAX_TRACKED_NETWORKS; i += 1) admitLoginCodeTarget(`network-${i}`, "someone", T0 + 1);

    const newcomer = admitLoginCodeTarget("newcomer", "someone", T0 + 10);
    if (newcomer.admitted) newcomer.release();

    expect(trackedLoginCodeNetworks()).toBe(MAX_TRACKED_NETWORKS);
    expect(admitLoginCodeTarget("first-network", "one-more", T0 + 10).admitted).toBe(false);
  });

  it("admitLoginCodeTarget_trackerFullNewcomerBound_evictsOldestOnly", () => {
    fillShare("first-network", T0);
    fillShare("second-network", T0 + 1);
    for (let i = 2; i < MAX_TRACKED_NETWORKS; i += 1) admitLoginCodeTarget(`network-${i}`, "someone", T0 + 2);

    const newcomer = admitLoginCodeTarget("newcomer", "someone", T0 + 10);
    if (newcomer.admitted) newcomer.bind(ticket(2));

    expect(trackedLoginCodeNetworks()).toBe(MAX_TRACKED_NETWORKS);
    expect(admitLoginCodeTarget("second-network", "one-more", T0 + 10).admitted).toBe(false);
    expect(admitLoginCodeTarget("first-network", "one-more", T0 + 10).admitted).toBe(true);
  });

  it("admitLoginCodeTarget_trackerFullAdmittedNotYetBound_onePastMax", () => {
    for (let i = 0; i < MAX_TRACKED_NETWORKS; i += 1) admitLoginCodeTarget(`network-${i}`, "someone", T0);

    admitLoginCodeTarget("newcomer", "someone", T0 + 10);

    expect(trackedLoginCodeNetworks()).toBe(MAX_TRACKED_NETWORKS + 1);
  });

  it("admitLoginCodeTarget_trackerFullKnownNetwork_stillServed", () => {
    for (let i = 0; i < MAX_TRACKED_NETWORKS; i += 1) admitLoginCodeTarget(`network-${i}`, "someone", T0);

    expect(admitLoginCodeTarget("network-0", "someone-else", T0).admitted).toBe(true);
  });

  it("admitLoginCodeTarget_trackerFullWithExpired_purgesExpiredFirst", () => {
    const half = MAX_TRACKED_NETWORKS / 2;
    for (let i = 0; i < half; i += 1) admitLoginCodeTarget(`old-${i}`, "someone", T0);
    const later = T0 + LOGIN_CODE_TARGET_WINDOW_MS;
    for (let i = 0; i < half; i += 1) admitLoginCodeTarget(`recent-${i}`, "someone", later);

    const newcomer = admitLoginCodeTarget("newcomer", "someone", later);

    expect(newcomer.admitted).toBe(true);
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
      admitLoginCodeTarget(NETWORK, "target-a");

      jest.advanceTimersByTime(LOGIN_CODE_TARGET_WINDOW_MS);

      expect(trackedLoginCodeNetworks()).toBe(0);
    });

    it("admitLoginCodeTarget_beforeWindowEnd_networkKept", () => {
      jest.useFakeTimers();
      admitLoginCodeTarget(NETWORK, "target-a");

      jest.advanceTimersByTime(LOGIN_CODE_TARGET_WINDOW_MS - 1);

      expect(trackedLoginCodeNetworks()).toBe(1);
    });
  });
});

describe("normalizeLoginCodeTarget", () => {
  it("normalizeLoginCodeTarget_mixedCaseWithAtAndSpaces_lowercasedBare", () => {
    expect(normalizeLoginCodeTarget("  @@Keryan ")).toBe("keryan");
  });

  it("normalizeLoginCodeTarget_numericId_unchanged", () => {
    expect(normalizeLoginCodeTarget("123456789012345678")).toBe("123456789012345678");
  });
});
