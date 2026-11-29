import { describe, expect, it } from "@jest/globals";
import { deadlineNoticeKey } from "@/components/match-launch/MatchLaunchCenter";
import enLaunch from "@/messages/en/launchModal.json";
import frLaunch from "@/messages/fr/launchModal.json";

/** Libellé de l'échéance du lancement (`LAUNCH_FORFEIT.md` § Interface). */
describe("deadlineNoticeKey", () => {
  it("deux engagées prêtes : le départ, même l'heure passée", () => {
    expect(deadlineNoticeKey("START", false, false)).toBe("status.deadlineStart");
    expect(deadlineNoticeKey("START", true, true)).toBe("status.deadlineStart");
  });

  it("sa propre engagée pas prête : équipe ou joueur", () => {
    expect(deadlineNoticeKey("OWN_FORFEIT", false, false)).toBe("status.deadlineOwnForfeit");
    expect(deadlineNoticeKey("OWN_FORFEIT", true, false)).toBe("status.deadlineOwnForfeitSolo");
  });

  it("l'autre engagée pas prête : équipe ou joueur", () => {
    expect(deadlineNoticeKey("FORFEIT", false, false)).toBe("status.deadlineForfeit");
    expect(deadlineNoticeKey("FORFEIT", true, false)).toBe("status.deadlineForfeitSolo");
  });

  it("l'échéance passée sans départ : forfait imminent", () => {
    expect(deadlineNoticeKey("OWN_FORFEIT", false, true)).toBe("status.deadlinePassed");
    expect(deadlineNoticeKey("FORFEIT", true, true)).toBe("status.deadlinePassed");
  });

  it("chaque libellé existe en français et en anglais", () => {
    for (const key of [
      "deadlineStart",
      "deadlineOwnForfeit",
      "deadlineOwnForfeitSolo",
      "deadlineForfeit",
      "deadlineForfeitSolo",
      "deadlinePassed",
    ] as const) {
      expect(frLaunch.status[key]).toEqual(expect.any(String));
      expect(enLaunch.status[key]).toEqual(expect.any(String));
    }
  });
});
