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
    expect(source).toContain("un code Discord et le retour d&apos;une connexion par fournisseur (et,");
    expect(source).toContain("avant le 10 décembre 2026, quand il était encore en base");
  });

  it("rgpd_EN_logsParagraph_sessionHash24hNoLogoutCap", () => {
    const source = readSource("app/rgpd/RgpdEn.tsx");

    expect(source).toContain("the hash of the session acting");
    expect(source).toContain("twenty-four hours and\n          one minute for the daily cap on match issue reports");
    expect(source).toContain("sixteen for a Discord code and the return from a provider login (and,");
    expect(source).toContain("before 10 December 2026, when it was still in the database");
  });
});

/**
 * Revue PQ-2, cycle de sécurité 1 : retour OAuth plafonné par /56 et /48,
 * réactivation par ticket (plus par adresse IP), départ OAuth sans plafond,
 * caveat des sauvegardes d'avant le 10 décembre pour l'empreinte d'audience.
 */
const t19 = (activities: typeof PROCESSING_ACTIVITIES) => {
  const activity = activities.find((candidate) => candidate.ref === "T19");
  return (activity?.dataCategories ?? []).join(" ");
};

describe("plafonds de connexion et de réactivation (revue de sécurité PQ-2)", () => {
  it("registerT17_oauthReturnSlash56Slash48_FR", () => {
    const text = t17(PROCESSING_ACTIVITIES);

    expect(text).toContain("pour le retour d'une connexion par fournisseur et le comptage des visites (T06), l'adresse IPv4, ou les réseaux /64, /56 et /48 en IPv6");
    expect(text).not.toContain("réactivation d'un compte, mise en avant");
  });

  it("registerT17_oauthReturnSlash56Slash48_EN", () => {
    const text = t17(PROCESSING_ACTIVITIES_EN);

    expect(text).toContain("for the return from a provider login and the counting of visits (T06), the IPv4 address, or the /64, /56 and /48 networks in IPv6");
    expect(text).not.toContain("account reactivation, highlighted");
  });

  // Cycle 3 : un ticket inventé est refusé sans rien garder, plus de seau par réseau.
  it("registerT17_noReactivationNetwork_FR_EN", () => {
    expect(t17(PROCESSING_ACTIVITIES)).not.toContain("introuvable");
    expect(t17(PROCESSING_ACTIVITIES_EN)).not.toContain("not found");
  });

  it("registerT17_reactivationTicketHash_FR_EN", () => {
    expect(t17(PROCESSING_ACTIVITIES)).toContain("l'empreinte de son ticket de réactivation");
    expect(t17(PROCESSING_ACTIVITIES_EN)).toContain("the hash of its reactivation ticket");
  });

  it("privacyChange_pq2_oauthReturnAndTicket_FR", () => {
    expect(frEntry()).toContain("les réseaux /64, /56 et /48 en IPv6");
    expect(frEntry()).toContain("un ticket inventé est refusé sans rien garder");
    expect(frEntry()).not.toContain("tickets introuvables");
    expect(frEntry()).toContain("rattacher ou retirer un moyen de connexion");
    expect(frEntry()).toContain("l'empreinte de son ticket");
  });

  it("privacyChange_pq2_oauthReturnAndTicket_EN", () => {
    expect(enEntry()).toContain("the /64, /56 and /48 networks in IPv6");
    expect(enEntry()).toContain("an invented ticket is refused without keeping anything");
    expect(enEntry()).not.toContain("tickets not found");
    expect(enEntry()).toContain("link or unlink a login method");
    expect(enEntry()).toContain("the hash of its ticket");
  });

  it("rgpd_FR_reactivationTicketAndOauthReturn", () => {
    const source = readSource("app/rgpd/page.tsx");

    expect(source).toContain("retour, ses réseaux IPv6 /64, /56 et /48 —, compteur de visites — pour ce compteur");
    expect(source).not.toContain("(ticket introuvable)");
    expect(source).toContain("l&apos;empreinte de son ticket, seize minutes au plus");
  });

  it("rgpd_EN_reactivationTicketAndOauthReturn", () => {
    const source = readSource("app/rgpd/RgpdEn.tsx");

    expect(source).toContain("for that return, its IPv6 /64, /56 and /48 networks —, visit counter — for that counter");
    expect(source).not.toContain("(ticket not found)");
    expect(source).toContain("of its ticket, sixteen minutes at most");
  });
});

describe("empreinte d'audience et sauvegardes d'avant le 10 décembre (revue de sécurité PQ-2)", () => {
  it("registerT19_hashCategory_backupCaveat_FR", () => {
    expect(t19(PROCESSING_ACTIVITIES)).toContain("ne peut recalculer l'empreinte d'un visiteur, hors une copie de sauvegarde chiffrée faite avant le 10 décembre 2026");
  });

  it("registerT19_hashCategory_backupCaveat_EN", () => {
    expect(t19(PROCESSING_ACTIVITIES_EN)).toContain("can recompute a visitor's hash, apart from an encrypted backup copy made before 10 December 2026");
  });

  it("rgpd_FR_audience_backupCaveat", () => {
    expect(readSource("app/rgpd/page.tsx")).toContain("ne peut recalculer votre empreinte (hors une copie de sauvegarde chiffrée faite avant le 10 décembre");
  });

  it("rgpd_EN_audience_backupCaveat", () => {
    expect(readSource("app/rgpd/RgpdEn.tsx")).toContain("can recompute your hash (apart from an encrypted backup copy made");
  });
});

/** Revue PQ-2, cycle de sécurité 3 : le plafond du compteur de visites garde l'IP et ses réseaux IPv6 en mémoire. */
describe("plafond du compteur de visites déclaré (revue de sécurité PQ-2, cycle 3)", () => {
  const t06Retention = (activities: typeof PROCESSING_ACTIVITIES) =>
    (activities.find((candidate) => candidate.ref === "T06")?.retention ?? []).join(" ");

  it("registerT17_visitCounterCap_FR_EN", () => {
    expect(t17(PROCESSING_ACTIVITIES)).toContain("comptage des visites de T06");
    expect(t17(PROCESSING_ACTIVITIES_EN)).toContain("counting of T06's visits");
  });

  it("registerT06_visitCapInMemory_FR_EN", () => {
    expect(t06Retention(PROCESSING_ACTIVITIES)).toContain("le plafond de débit des visites garde en mémoire l'adresse IP (ou ses réseaux IPv6 /64, /56 et /48) deux minutes au plus (T17)");
    expect(t06Retention(PROCESSING_ACTIVITIES_EN)).toContain("the rate limit on visits keeps the IP address (or its IPv6 /64, /56 and /48 networks) in memory for two minutes at most (T17)");
  });

  it("privacyChange_pq2_visitCounterCap_FR_EN", () => {
    expect(frEntry()).toContain("sur le comptage des visites (l'adresse IPv4, ou les réseaux /64, /56 et /48 en IPv6, deux minutes au plus)");
    expect(enEntry()).toContain("on the counting of visits (the IPv4 address, or the /64, /56 and /48 networks in IPv6, two minutes at most)");
  });

  it("rgpd_FR_visitCounterCap", () => {
    expect(readSource("app/rgpd/page.tsx")).toContain("l&apos;adresse IP (ou ses réseaux IPv6 /64, /56 et /48) est gardée en mémoire seulement, deux minutes au plus (registre, T17)");
  });

  it("rgpd_EN_visitCounterCap", () => {
    expect(readSource("app/rgpd/RgpdEn.tsx")).toContain("the IP address (or its IPv6 /64, /56 and /48 networks) is kept in memory only, two minutes at most (register, T17)");
  });
});
