import { describe, expect, it } from "@jest/globals";
import { PRIVACY_CHANGES } from "@/lib/shared/privacy-changes";
import { PRIVACY_CHANGES_EN } from "@/lib/shared/privacy-changes-en";
import { PROCESSING_ACTIVITIES, PROCESSING_ACTIVITIES_EN } from "@/lib/shared/processing-register";
import { readSource } from "../../helpers/read-source";

/** Date de coupure de PQ-2 (mise en ligne le 8 décembre 2026), écrite en clair dans les textes. */
const CUTOFF_FR = "9 décembre 2026";
const CUTOFF_EN = "9 December 2026";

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
    expect(frEntry()).toContain("Les empreintes changent donc à la mise en ligne : un visiteur déjà vu compte comme nouveau à son retour, même s'il venait déjà de compter comme nouveau après un renouvellement de ce secret.");
  });

  it("privacyChange_pq2_hashChangesAgain_EN", () => {
    expect(enEntry()).toContain("Hashes therefore change when this goes live: a visitor already seen counts as new when they come back, even if they had just counted as new after a renewal of that secret.");
  });

  it("privacyChange_pq2_hashReset_noUnverifiedDate_FR", () => {
    expect(frEntry()).not.toContain("8 décembre");
    expect(frEntry()).not.toContain("seconde fois");
  });

  it("privacyChange_pq2_hashReset_noUnverifiedDate_EN", () => {
    expect(enEntry()).not.toContain("8 December");
    expect(enEntry()).not.toContain("second time");
  });

  it("privacyChange_pq2_reactivationPerTicket_FR", () => {
    expect(frEntry()).toContain("les essais de réactivation d'un compte en cours de suppression, ticket par ticket (l'empreinte du ticket");
    expect(frEntry()).not.toContain("d'un même compte");
  });

  it("privacyChange_pq2_reactivationPerTicket_EN", () => {
    expect(enEntry()).toContain("reactivation attempts for an account being deleted, ticket by ticket (the hash of the ticket");
    expect(enEntry()).not.toContain("of a same account");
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
    expect(source).toContain(`avant le ${CUTOFF_FR}, quand il était encore en base`);
  });

  it("rgpd_EN_logsParagraph_sessionHash24hNoLogoutCap", () => {
    const source = readSource("app/rgpd/RgpdEn.tsx");

    expect(source).toContain("the hash of the session acting");
    expect(source).toContain("twenty-four hours and\n          one minute for the daily cap on match issue reports");
    expect(source).toContain("sixteen for a Discord code and the return from a provider login (and,");
    expect(source).toContain(`before ${CUTOFF_EN}, when it was still in the database`);
  });
});

/**
 * Revue PQ-2, cycle de sécurité 1 : retour OAuth plafonné par /56 et /48,
 * réactivation par ticket (plus par adresse IP), départ OAuth sans plafond,
 * caveat des sauvegardes d'avant le 9 décembre pour l'empreinte d'audience.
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
    expect(frEntry()).toContain("rattacher un moyen de connexion en passant par la page de connexion de Google, Discord ou Battle.net, en retirer un");
    expect(frEntry()).not.toContain("rattacher ou retirer");
  });

  it("privacyChange_pq2_oauthReturnAndTicket_EN", () => {
    expect(enEntry()).toContain("the /64, /56 and /48 networks in IPv6");
    expect(enEntry()).toContain("an invented ticket is refused without keeping anything");
    expect(enEntry()).not.toContain("tickets not found");
    expect(enEntry()).toContain("link a login method through the Google, Discord or Battle.net sign-in page, unlink one");
    expect(enEntry()).not.toContain("link or unlink");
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

describe("empreinte d'audience et sauvegardes d'avant le 9 décembre (revue de sécurité PQ-2)", () => {
  it("registerT19_hashCategory_backupCaveat_FR", () => {
    expect(t19(PROCESSING_ACTIVITIES)).toContain(`ne peut recalculer l'empreinte d'un visiteur, hors une copie de sauvegarde chiffrée faite avant le ${CUTOFF_FR}`);
  });

  it("registerT19_hashCategory_backupCaveat_EN", () => {
    expect(t19(PROCESSING_ACTIVITIES_EN)).toContain(`can recompute a visitor's hash, apart from an encrypted backup copy made before ${CUTOFF_EN}`);
  });

  it("rgpd_FR_audience_backupCaveat", () => {
    expect(readSource("app/rgpd/page.tsx")).toContain("ne peut recalculer votre empreinte (hors une copie de sauvegarde chiffrée faite avant le 9 décembre");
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

/** Revue juridique PQ-2, cycle 1 : rétention T17, empreinte de session, suffixe d'emprunt. */
describe("revue juridique PQ-2 — cycle 1", () => {
  it("register_T17_accountRetentionUpToOneHour_FR", () => {
    expect(t17(PROCESSING_ACTIVITIES)).toContain("la création ou la dissolution d'une équipe et les autres plafonds d'une heure");
    expect(t17(PROCESSING_ACTIVITIES)).toContain("trente et une minutes au plus pour les autres gestes selon leur plafond");
    expect(t17(PROCESSING_ACTIVITIES)).not.toContain("renommage d'une équipe ;");
    expect(t17(PROCESSING_ACTIVITIES)).not.toContain("quelques minutes pour les autres gestes)");
  });

  it("register_T17_accountRetentionUpToOneHour_EN", () => {
    expect(t17(PROCESSING_ACTIVITIES_EN)).toContain("creating or dissolving a team and the other one-hour caps");
    expect(t17(PROCESSING_ACTIVITIES_EN)).toContain("thirty-one minutes at most for other actions depending on their cap");
    expect(t17(PROCESSING_ACTIVITIES_EN)).not.toContain("renaming a team;");
    expect(t17(PROCESSING_ACTIVITIES_EN)).not.toContain("a few minutes for other actions)");
  });

  it("register_T17_sessionHashProviderLinkingOnly_FR", () => {
    expect(t17(PROCESSING_ACTIVITIES)).toContain("rattacher un moyen de connexion en passant par la page de connexion de Google, Discord ou Battle.net, en retirer un");
    expect(t17(PROCESSING_ACTIVITIES)).not.toContain("rattacher ou retirer");
  });

  it("register_T17_sessionHashProviderLinkingOnly_EN", () => {
    expect(t17(PROCESSING_ACTIVITIES_EN)).toContain("link a login method through the Google, Discord or Battle.net sign-in page, unlink one");
    expect(t17(PROCESSING_ACTIVITIES_EN)).not.toContain("link or unlink");
  });

  it("rgpd_FR_sessionHashProviderLinkingOnly", () => {
    const source = readSource("app/rgpd/page.tsx");
    expect(source).toContain("rattacher un moyen de connexion en passant par la page de connexion de Google, Discord ou Battle.net, en retirer un");
    expect(source).not.toContain("rattacher ou retirer un moyen de connexion");
  });

  it("rgpd_EN_sessionHashProviderLinkingOnly", () => {
    const source = readSource("app/rgpd/RgpdEn.tsx");
    expect(source).toContain("link a login method through the Google, Discord or Battle.net sign-in page, unlink one");
    expect(source).not.toContain("link or unlink a login method");
  });

  it("rgpd_FR_borrowedSuffix_deletionRequestedBefore", () => {
    const source = readSource("app/rgpd/page.tsx");
    expect(source).toContain(`six pour certains comptes dont la suppression a été demandée avant le ${CUTOFF_FR}`);
    expect(source).not.toContain(`comptes supprimés avant le ${CUTOFF_FR}`);
  });

  it("rgpd_EN_borrowedSuffix_deletionRequestedBefore", () => {
    const source = readSource("app/rgpd/RgpdEn.tsx");
    expect(source).toContain(`six for some accounts whose deletion was requested before ${CUTOFF_EN}`);
    expect(source).not.toContain(`accounts deleted before ${CUTOFF_EN}`);
  });
});

/** Revue juridique PQ-2, cycle 2 : le seau des aperçus en quarantaine garde l'identifiant d'un modérateur. */
describe("revue juridique PQ-2 — cycle 2", () => {
  it("register_T17_quarantinePreviewRetention_FR_EN", () => {
    expect(t17(PROCESSING_ACTIVITIES)).toContain("pour les aperçus des logos en quarantaine, réservés à la modération, une minute et demie au plus après sa dernière requête");
    expect(t17(PROCESSING_ACTIVITIES_EN)).toContain("for previews of quarantined logos, reserved for moderation, one and a half minutes at most after its last request");
  });

  it("privacyChange_pq2_quarantinePreviewRetention_FR_EN", () => {
    expect(frEntry()).toContain("une minute et demie au plus après la dernière requête pour les aperçus des logos en quarantaine, réservés à la modération");
    expect(enEntry()).toContain("one and a half minutes at most after the last request for previews of quarantined logos, reserved for moderation");
  });

  it("rgpd_FR_EN_quarantinePreviewRetention", () => {
    expect(readSource("app/rgpd/page.tsx")).toContain("une heure et une minute au plus (une minute et demie au plus après la dernière requête pour les aperçus des logos en quarantaine, réservés à la modération)");
    expect(readSource("app/rgpd/RgpdEn.tsx")).toContain("one hour and one minute at most (one and a half minutes at most after the last request for previews of quarantined logos, reserved for moderation)");
  });
});

/** Revue juridique PQ-2, cycle 3 : la durée des aperçus en quarantaine est un plafond, et l'anglais dit « reserved for ». */
describe("revue juridique PQ-2 — cycle 3", () => {
  it("legalTexts_EN_quarantinePreview_noReservedTo", () => {
    expect(t17(PROCESSING_ACTIVITIES_EN)).not.toContain("reserved to moderation");
    expect(enEntry()).not.toContain("reserved to moderation");
    expect(readSource("app/rgpd/RgpdEn.tsx")).not.toContain("reserved to moderation");
  });

  it("legalTexts_FR_EN_quarantinePreview_isCeilingNotExact", () => {
    expect(frEntry()).not.toContain("une minute et demie après");
    expect(enEntry()).not.toContain("one and a half minutes after");
    expect(readSource("app/rgpd/page.tsx")).not.toContain("une minute et demie après");
    expect(readSource("app/rgpd/RgpdEn.tsx")).not.toContain("one and a half minutes after");
  });
});
