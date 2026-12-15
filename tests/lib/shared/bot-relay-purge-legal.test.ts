import { describe, expect, it } from "@jest/globals";
import { PRIVACY_CHANGES } from "@/lib/shared/privacy-changes";
import { PRIVACY_CHANGES_EN } from "@/lib/shared/privacy-changes-en";
import { PROCESSING_ACTIVITIES, PROCESSING_ACTIVITIES_EN, REGISTER_UPDATED_AT } from "@/lib/shared/processing-register";
import { PRIVACY_POLICY } from "@/lib/shared/bot-legal-content";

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
const t08DataCategories = (activities: typeof PROCESSING_ACTIVITIES) =>
  (activities.find((activity) => activity.ref === "T08")?.dataCategories ?? []).join(" ");
const policyFr = JSON.stringify(PRIVACY_POLICY.fr);
const policyEn = JSON.stringify(PRIVACY_POLICY.en);

describe("entrée 2026-12-purge-des-relais-du-bot", () => {
  it("privacyChange_relayPurge_isLastEntryDatedWithRegisterForAllAccounts", () => {
    expect(PRIVACY_CHANGES.at(-1)?.id).toBe(ID);
    expect(entryFr?.publishedAt).toBe("2026-12-15");
    // BACKUP-NOW (fiche T09) avance ensuite le registre au 16 décembre.
    expect(REGISTER_UPDATED_AT >= "2026-12-15").toBe(true);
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
      "un filtre de rang posé sur un salon pas encore relayé part au départ du bot (pour un départ pendant une interruption du bot ou une panne signalée par Discord, à son redémarrage ou, au plus tard, au premier ménage de nuit sans panne qui suit), ou dans la nuit qui suit la suppression du salon",
    );
    expect(t08Retention(PROCESSING_ACTIVITIES_EN)).toContain(
      "a rank filter set on a channel not yet relayed goes when the bot leaves (for a departure while the bot was down or during an outage reported by Discord, at its restart or, at the latest, at the first nightly clean-up without an outage that follows), or during the night after the channel is deleted",
    );
  });

  it("privacyChange_relayPurge_summaryNamesBackupException", () => {
    expect(entryFr?.summary).toContain("les copies de sauvegarde chiffrées faites avant le gardent 30 jours au plus");
    expect(entryEn?.summary).toContain("the encrypted backup copies made before keep it for 30 days at most");
  });

  it("privacyChange_relayPurge_rankFilterDetailCatchUpAndExistingChannelKept", () => {
    expect(entryFr?.details[1]).toContain("un départ survenu pendant une interruption du bot ou une panne signalée par Discord est rattrapé à son redémarrage ou, au plus tard, au premier ménage de nuit sans panne qui suit");
    expect(entryFr?.details[1]).toContain("Le filtre d'un salon qui existe toujours, et que le bot peut lire, reste jusqu'à ce que les administrateurs le changent");
    expect(entryEn?.details[1]).toContain("a departure while the bot was down or during an outage reported by Discord is caught up when it restarts or, at the latest, at the first nightly clean-up without an outage that follows");
    expect(entryEn?.details[1]).toContain("The filter of a channel that still exists, and that the bot can read, stays until the administrators change it");
  });
});

describe("politique de confidentialité du bot — purge des relais", () => {
  it("botPrivacyPolicy_relayedAds_namesTargetedServiceAndNothingKeptWhenRelayedNowhere", () => {
    expect(policyFr).toContain("Identifiant du message d'origine et de son auteur, date, service visé,");
    expect(policyFr).toContain("Rien n'est gardé d'une annonce relayée nulle part.");
    expect(policyEn).toContain("ID of the original message and of its author, date, targeted service,");
    expect(policyEn).toContain("Nothing is kept of an advertisement relayed nowhere.");
  });

  it("botPrivacyPolicy_configuration_statesRankFilterRule", () => {
    expect(policyFr).toContain("Un filtre de rang posé sur un salon pas encore relayé part au départ du Bot (pour un départ survenu pendant une interruption du Bot ou une panne signalée par Discord, à son redémarrage ou, au plus tard, au premier ménage de nuit sans panne qui suit), ou dans la nuit qui suit la suppression du salon — dans ces deux rattrapages, une erreur de Discord, ou plus de 1 000 salons à vérifier, reporte ce ménage aux nuits suivantes.");
    expect(policyEn).toContain("A rank filter set on a channel not yet relayed goes when the Bot leaves (for a departure while the Bot is down or during an outage reported by Discord, when it restarts or, at the latest, at the first nightly clean-up without an outage that follows), or during the night after the channel is deleted — in both catch-ups, a Discord error, or more than 1,000 channels to check, postpones this clean-up to the following nights.");
  });
});

describe("filtres de rang — report du ménage de nuit (plafond de 1 000 relectures)", () => {
  const POSTPONED_FR = "une erreur de Discord, ou plus de 1 000 salons à vérifier, reporte ce ménage aux nuits suivantes";
  const POSTPONED_EN = "a Discord error, or more than 1,000 channels to check, postpones this clean-up to the following nights";

  it("legal_rankFilterPostponementClause_presentInPolicyRegisterAndChangeEntry_FrEn", () => {
    expect(policyFr).toContain(POSTPONED_FR);
    expect(t08Retention(PROCESSING_ACTIVITIES)).toContain(POSTPONED_FR);
    expect(entryFr?.details[1]).toContain(POSTPONED_FR);
    expect(policyEn).toContain(POSTPONED_EN);
    expect(t08Retention(PROCESSING_ACTIVITIES_EN)).toContain(POSTPONED_EN);
    expect(entryEn?.details[1]).toContain(POSTPONED_EN);
  });

  it("legal_postponementClause_coversBothCatchUps_Fr", () => {
    const clause = "— dans ces deux rattrapages, " + POSTPONED_FR;
    expect(policyFr).toContain(clause);
    expect(t08Retention(PROCESSING_ACTIVITIES)).toContain(clause);
    expect(entryFr?.details[1]).toContain(clause);
    expect(policyFr).not.toContain("(une erreur de Discord");
    expect(t08Retention(PROCESSING_ACTIVITIES)).not.toContain("(une erreur de Discord");
    expect(entryFr?.details[1]).not.toContain("(une erreur de Discord");
  });

  it("legal_postponementClause_coversBothCatchUps_En", () => {
    const clause = "— in both catch-ups, " + POSTPONED_EN;
    expect(policyEn).toContain(clause);
    expect(t08Retention(PROCESSING_ACTIVITIES_EN)).toContain(clause);
    expect(entryEn?.details[1]).toContain(clause);
    expect(policyEn).not.toContain("(a Discord error");
    expect(t08Retention(PROCESSING_ACTIVITIES_EN)).not.toContain("(a Discord error");
    expect(entryEn?.details[1]).not.toContain("(a Discord error");
  });
});

describe("registre T08 et entrée — cohérence avec la politique", () => {
  it("register_t08DataCategories_relayedAnnouncementsNameTargetedService", () => {
    expect(t08DataCategories(PROCESSING_ACTIVITIES)).toContain("date, service visé, identifiants des copies");
    expect(t08DataCategories(PROCESSING_ACTIVITIES_EN)).toContain("date, targeted service, identifiers of the copies");
  });

  it("privacyChange_relayPurge_summaryNamesUnencryptedPreRestoreCopy", () => {
    expect(entryFr?.summary).toContain("la copie non chiffrée de la base écrite avant une restauration jusqu'à la restauration réussie suivante, au plus tard la nuit qui suit ses 30 jours");
    expect(entryEn?.summary).toContain("the unencrypted copy of the database written before a restore until the next successful restore, at the latest the night after its 30 days");
  });
});
