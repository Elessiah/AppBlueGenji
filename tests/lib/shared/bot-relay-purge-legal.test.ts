import { describe, expect, it } from "@jest/globals";
import { PRIVACY_CHANGES } from "@/lib/shared/privacy-changes";
import { PRIVACY_CHANGES_EN } from "@/lib/shared/privacy-changes-en";
import { PROCESSING_ACTIVITIES, PROCESSING_ACTIVITIES_EN, REGISTER_UPDATED_AT } from "@/lib/shared/processing-register";

/**
 * DB-PERF-BOT : le bot efface ce qu'il gardait au-delà des durées annoncées
 * (service d'une annonce relayée nulle part, filtres de rang d'un salon pas
 * encore relayé puis disparu). Les textes le disent, sans durée nouvelle.
 */
const ID = "2026-12-purge-des-relais-du-bot";
const entryFr = PRIVACY_CHANGES.find((change) => change.id === ID);
const entryEn = PRIVACY_CHANGES_EN[ID];
const t08Retention = (activities: typeof PROCESSING_ACTIVITIES) =>
  (activities.find((activity) => activity.ref === "T08")?.retention ?? []).join(" ");

describe("entrée 2026-12-purge-des-relais-du-bot", () => {
  it("privacyChange_relayPurge_isLastEntryDatedWithRegisterForAllAccounts", () => {
    expect(PRIVACY_CHANGES.at(-1)?.id).toBe(ID);
    expect(entryFr?.publishedAt).toBe("2026-12-16");
    expect(REGISTER_UPDATED_AT).toBe("2026-12-16");
    expect(entryFr).not.toHaveProperty("audience");
    expect(entryFr).not.toHaveProperty("asksTermsAcceptance");
  });

  it("privacyChange_relayPurge_linksToT08AndBotPolicy", () => {
    expect(entryFr?.links?.map((link) => link.href)).toEqual(["/rgpd/registre#t08", "/privacy-policy-bot"]);
    expect(entryEn?.linkLabels).toHaveLength(2);
  });

  it("privacyChange_relayPurge_frenchNamesBothRowKindsAndNoNewPeriod", () => {
    expect(entryFr?.details).toEqual([
      expect.stringContaining("Annonces relayées nulle part"),
      expect.stringContaining("Filtres de rang d'un salon pas encore relayé"),
      expect.stringContaining("les durées annoncées ne changent pas"),
    ]);
  });

  it("privacyChange_relayPurge_englishMatchesFrenchStructure", () => {
    expect(entryEn?.details).toEqual([
      expect.stringContaining("Announcements relayed nowhere"),
      expect.stringContaining("Rank filters of a channel not yet relayed"),
      expect.stringContaining("the announced periods do not change"),
    ]);
  });

  it("register_t08Retention_saysNothingKeptOfUnrelayedAnnouncement", () => {
    expect(t08Retention(PROCESSING_ACTIVITIES)).toContain("rien n'est gardé d'une annonce relayée nulle part");
    expect(t08Retention(PROCESSING_ACTIVITIES_EN)).toContain("nothing is kept of an announcement relayed nowhere");
  });

  it("register_t08Retention_saysWhenRankFilterOfUnrelayedChannelGoes", () => {
    expect(t08Retention(PROCESSING_ACTIVITIES)).toContain(
      "un filtre de rang posé sur un salon pas encore relayé part au départ du bot, ou dans la nuit qui suit la suppression du salon",
    );
    expect(t08Retention(PROCESSING_ACTIVITIES_EN)).toContain(
      "a rank filter set on a channel not yet relayed goes when the bot leaves, or during the night after the channel is deleted",
    );
  });
});
