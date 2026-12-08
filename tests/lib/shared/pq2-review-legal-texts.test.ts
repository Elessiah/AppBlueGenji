import { describe, expect, it } from "@jest/globals";
import { PRIVACY_CHANGES } from "@/lib/shared/privacy-changes";
import { PRIVACY_CHANGES_EN } from "@/lib/shared/privacy-changes-en";
import { PROCESSING_ACTIVITIES, PROCESSING_ACTIVITIES_EN } from "@/lib/shared/processing-register";
import { readSource } from "../../helpers/read-source";

/**
 * Revue PQ-2, cycle 1 : les textes disent ce que fait le code — déconnexion
 * jamais plafonnée, empreinte de session des gestes de sécurité, plafond
 * quotidien des signalements (24 h), sauvegardes d'avant la mise en ligne,
 * empreintes de visite qui changent encore à la mise en ligne.
 */
const ID = "2026-12-empreintes-sel-et-plafonds";
const frEntry = () => {
  const entry = PRIVACY_CHANGES.find((change) => change.id === ID);
  return [entry?.summary ?? "", ...(entry?.details ?? [])].join(" ");
};
const enEntry = () => {
  const entry = PRIVACY_CHANGES_EN[ID];
  return [entry?.summary ?? "", ...(entry?.details ?? [])].join(" ");
};
const t17 = (activities: typeof PROCESSING_ACTIVITIES) => {
  const activity = activities.find((candidate) => candidate.ref === "T17");
  return [...(activity?.subPurposes ?? []), ...(activity?.dataCategories ?? []), ...(activity?.retention ?? [])].join(" ");
};

describe("entrée 2026-12-empreintes-sel-et-plafonds", () => {
  it("privacyChange_pq2_noLogoutCap_FR", () => {
    expect(frEntry()).not.toContain("déconnexion");
  });

  it("privacyChange_pq2_noLogoutCap_EN", () => {
    expect(enEntry()).not.toContain("logout");
  });

  it("privacyChange_pq2_hashChangesAgain_FR", () => {
    expect(frEntry()).toContain("changent donc une fois de plus à la mise en ligne");
    expect(frEntry()).toContain("une seconde fois");
  });

  it("privacyChange_pq2_hashChangesAgain_EN", () => {
    expect(enEntry()).toContain("change once more when this goes live");
    expect(enEntry()).toContain("a second time");
  });

  it("privacyChange_pq2_preDeployBackupsCaveat_FR", () => {
    expect(frEntry()).toContain("les copies de sauvegarde chiffrées faites avant peuvent encore en contenir un");
    expect(frEntry()).not.toContain("plus dans aucune copie de sauvegarde");
  });

  it("privacyChange_pq2_preDeployBackupsCaveat_EN", () => {
    expect(enEntry()).toContain("encrypted backup copies made before may still contain one");
    expect(enEntry()).not.toContain("no longer appears in any backup copy");
  });

  it("privacyChange_pq2_sessionHashForSecurityActions_FR_EN", () => {
    expect(frEntry()).toContain("l'empreinte de la session qui agit");
    expect(enEntry()).toContain("the hash of the session acting");
  });
});

describe("registre T17", () => {
  it("registerT17_sessionHashAnd24hIssueReport_FR", () => {
    const text = t17(PROCESSING_ACTIVITIES);

    expect(text).toContain("vingt-quatre heures et une minute pour le plafond quotidien des signalements");
    expect(text).toContain("l'empreinte de la session qui agit");
    expect(text).not.toContain("déconnexion");
  });

  it("registerT17_sessionHashAnd24hIssueReport_EN", () => {
    const text = t17(PROCESSING_ACTIVITIES_EN);

    expect(text).toContain("twenty-four hours and one minute for the daily cap on match issue reports");
    expect(text).toContain("the hash of the session acting");
    expect(text).not.toContain("logout");
  });
});

describe("/rgpd § journaux", () => {
  it("rgpd_FR_logsParagraph_sessionHash24hNoLogoutCap", () => {
    const source = readSource("app/rgpd/page.tsx");

    expect(source).toContain("l&apos;empreinte de la session qui agit");
    expect(source).toContain("vingt-quatre heures et\n          une minute pour le plafond quotidien des signalements");
    expect(source).toContain("la connexion par fournisseur et la réactivation (et,");
    expect(source).toContain("avant le 10 décembre 2026, quand il était encore en base");
  });

  it("rgpd_EN_logsParagraph_sessionHash24hNoLogoutCap", () => {
    const source = readSource("app/rgpd/RgpdEn.tsx");

    expect(source).toContain("the hash of the session acting");
    expect(source).toContain("twenty-four hours and\n          one minute for the daily cap on match issue reports");
    expect(source).toContain("provider login and reactivation (and,");
    expect(source).toContain("before 10 December 2026, when it was still in the database");
  });
});
