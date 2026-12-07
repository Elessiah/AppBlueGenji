import { describe, expect, it } from "@jest/globals";
import { DISCORD_INVITE_URL } from "@/lib/shared/discord";
import {
  ASSOCIATION_NAME,
  ASSOCIATION_SEAT,
  DATA_CONTACT_NAME,
  LEGAL_CONTACT_DISCORD,
  REPORT_FORM_NAME,
} from "@/lib/shared/legal-contact";
import { REPORT_FORM_NAME_EN } from "@/lib/shared/legal-text-en";
import { BACKUP_RETENTION_DAYS } from "@/lib/shared/account-deletion-journal";
import {
  BOT_ACTIVITY_AUTHOR_RETENTION_DAYS,
  BOT_FEED_EVENT_RETENTION_DAYS,
  BOT_RELAY_RETENTION_DAYS,
  BOT_STAFF_LOG_RETENTION_DAYS,
  DPF_ADEQUACY_DECISION,
  DPF_ADEQUACY_DECISION_EN,
  PROCESSING_ACTIVITIES,
  PROCESSING_ACTIVITIES_EN,
} from "@/lib/shared/processing-register";
import { PRIVACY_CHANGES } from "@/lib/shared/privacy-changes";
import { PRIVACY_CHANGES_EN } from "@/lib/shared/privacy-changes-en";
import { SITE_HOST } from "@/lib/shared/site-host";
import {
  VOICE_BOT_ABANDONED_MAX_HOURS,
  VOICE_BOT_RECREATE_MAX,
  VOICE_BOT_RECREATE_WINDOW_MINUTES,
  VOICE_BOT_RELEASED_MAX_HOURS,
  VOICE_BOT_SWEEP_MINUTES,
  VOICE_BOT_UNRELEASED_MAX_HOURS,
} from "@/lib/shared/match-voice";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  BOT_COPYRIGHT_HOLDER,
  BOT_MINIMUM_AGE,
  BOT_SOURCE_URL,
  HEBERGEUR_HREF,
  PRIVACY_POLICY,
  TERMS_OF_SERVICE,
  type BilingualDoc,
} from "@/lib/shared/bot-legal-content";

const ROOT = join(__dirname, "..", "..");
const read = (rel: string) => readFileSync(join(ROOT, rel), "utf8");

const DOCS: [string, BilingualDoc][] = [
  ["Terms of Service", TERMS_OF_SERVICE],
  ["Privacy Policy", PRIVACY_POLICY],
];

describe("bot legal content is fully bilingual", () => {
  it.each(DOCS)("%s exposes both fr and en variants", (_name, doc) => {
    expect(doc.fr).toBeDefined();
    expect(doc.en).toBeDefined();
  });

  it.each(DOCS)("%s keeps the same section count across languages", (_name, doc) => {
    expect(doc.fr.sections).toHaveLength(doc.en.sections.length);
    expect(doc.fr.sections.length).toBeGreaterThanOrEqual(8);
  });

  it.each(DOCS)("%s keeps section numbering aligned across languages", (_name, doc) => {
    const frNums = doc.fr.sections.map((s) => s.num);
    const enNums = doc.en.sections.map((s) => s.num);
    expect(frNums).toEqual(enNums);
    // Numérotation séquentielle et zéro-paddée (01, 02, …).
    frNums.forEach((num, i) => expect(num).toBe(String(i + 1).padStart(2, "0")));
  });

  it.each(DOCS)("%s cross-references name sections that exist, in both languages", (_name, doc) => {
    // Les deux langues partagent `numberedSections` : l'égalité des numéros est vraie par
    // construction ; ce qui peut se désaligner, ce sont les renvois « section 0n » écrits dans le texte.
    for (const lang of [doc.fr, doc.en]) {
      const nums = new Set(lang.sections.map((s) => s.num));
      const texts = lang.sections.flatMap((s) =>
        s.blocks.flatMap((block) => [block.text ?? "", ...(block.items ?? [])]),
      );
      for (const text of [lang.intro, ...texts]) {
        for (const ref of sectionRefs(text)) expect(nums).toContain(ref);
      }
    }
  });

  it.each(DOCS)("%s never ships an empty section or block", (_name, doc) => {
    for (const lang of [doc.fr, doc.en]) {
      expect(lang.title.trim().length).toBeGreaterThan(0);
      expect(lang.intro.trim().length).toBeGreaterThan(0);
      for (const section of lang.sections) {
        expect(section.title.trim().length).toBeGreaterThan(0);
        expect(section.blocks.length).toBeGreaterThan(0);
        for (const block of section.blocks) {
          if (block.kind === "bullets") {
            expect(block.items && block.items.length).toBeTruthy();
            block.items?.forEach((item) => expect(item.trim().length).toBeGreaterThan(0));
          } else {
            expect(block.text && block.text.trim().length).toBeTruthy();
          }
        }
      }
    }
  });
});

/**
 * Les numéros cités par les renvois « section 0n » d'un texte, listes
 * comprises (« sections 04 et 05 », « sections 02, 03 and 06 ») : chaque numéro
 * de la liste est un renvoi.
 */
function sectionRefs(text: string): string[] {
  const list = /\bsections? ((?:0\d|1\d)(?:(?:\s*,\s*|\s+(?:et|and|ou|or)\s+)(?:0\d|1\d))*)\b/gi;
  return [...text.matchAll(list)].flatMap((match) => match[1].match(/\d{2}/g) ?? []);
}

describe("section cross-reference parsing", () => {
  it("reads every number of a list, in both languages", () => {
    expect(sectionRefs("aux sections 04 et 05 de la présente politique")).toEqual(["04", "05"]);
    expect(sectionRefs("listed in sections 02, 03 and 06 of this policy")).toEqual(["02", "03", "06"]);
    expect(sectionRefs("(section 03)")).toEqual(["03"]);
    expect(sectionRefs("Article 37 du RGPD, sans renvoi")).toEqual([]);
  });
});

describe("bot legal content carries the contact details", () => {
  it.each(DOCS)("%s gives the report form, never an email, in both languages", (_name, doc) => {
    // D47 : l'anglais nomme le formulaire comme l'interface anglaise le montre.
    expect(JSON.stringify(doc.fr)).toContain(REPORT_FORM_NAME);
    expect(JSON.stringify(doc.en)).toContain(`The **“${REPORT_FORM_NAME_EN}”** form at the bottom of every page of the site (“GDPR” category for your data)`);
    expect(JSON.stringify(doc.en)).not.toContain(REPORT_FORM_NAME);
    expect(JSON.stringify(doc.en)).not.toContain("“RGPD” category");
    for (const lang of [doc.fr, doc.en]) {
      expect(JSON.stringify(lang)).not.toMatch(/[^\s@"*]+@[^\s@"*]+\.[a-z]{2,}/i);
    }
  });

  it("the terms give the technical host's Discord, the privacy policy never names it as a data contact", () => {
    for (const lang of [TERMS_OF_SERVICE.fr, TERMS_OF_SERVICE.en]) {
      expect(JSON.stringify(lang)).toContain(LEGAL_CONTACT_DISCORD);
    }
    for (const lang of [PRIVACY_POLICY.fr, PRIVACY_POLICY.en]) {
      const contact = lang.sections.find((section) => section.meta === "CONTACT");
      expect(contact).toBeDefined();
      expect(JSON.stringify(contact)).not.toContain(LEGAL_CONTACT_DISCORD);
    }
    expect(JSON.stringify(PRIVACY_POLICY.fr)).not.toContain("ni délégué à la protection des données ni référent");
  });

  it("the privacy policy names the person to contact for data requests, without their details", () => {
    for (const lang of [PRIVACY_POLICY.fr, PRIVACY_POLICY.en]) {
      const contact = JSON.stringify(lang.sections.find((section) => section.meta === "CONTACT"));
      expect(contact).toContain(`**${DATA_CONTACT_NAME}**`);
      expect(contact).toContain("/rgpd#exercer-vos-droits");
      expect(contact).toMatch(/Article 37|article 37/);
    }
    expect(JSON.stringify(PRIVACY_POLICY.fr)).toContain("ce n'est pas un délégué à la protection des données au sens de l'article 37");
    expect(JSON.stringify(PRIVACY_POLICY.en)).toContain("is not a data protection officer within the meaning of Article 37");
    // Une demande par courriel passe par la messagerie Outlook.com de l'hébergeur :
    // la politique ne peut plus dire que Microsoft ne reçoit que du chiffré.
    expect(JSON.stringify(PRIVACY_POLICY.fr)).toContain("lui parviennent non chiffrées par l'association, donc lisibles par Microsoft");
    expect(JSON.stringify(PRIVACY_POLICY.en)).toContain("reach it without encryption by the association, and so readable by Microsoft");
    expect(JSON.stringify(PRIVACY_POLICY.fr)).toContain("L'opérateur téléphonique de l'hébergeur technique");
    expect(JSON.stringify(PRIVACY_POLICY.en)).toContain("The technical host's phone operator");
    // …et renvoie à la politique du site, qui décrit ce traitement (base légale, durée).
    expect(JSON.stringify(PRIVACY_POLICY.fr)).toContain("est décrit dans la politique de confidentialité du site");
    expect(JSON.stringify(PRIVACY_POLICY.en)).toContain("is described in the website's privacy policy");
    // La politique du site est traduite depuis le lot 7b-2 : le renvoi ne dit plus « (in French) ».
    expect(JSON.stringify(PRIVACY_POLICY.en)).toContain("(/rgpd#exercer-vos-droits)");
    expect(JSON.stringify(PRIVACY_POLICY.en)).not.toContain("(in French)");
  });
});

describe("hébergeur redirect points at the mentions légales section", () => {
  it("exposes the shared anchor constant", () => {
    expect(HEBERGEUR_HREF).toBe("/mentions-legales#hebergement");
  });

  it.each(DOCS)("%s carries a hosting block linking to that anchor", (_name, doc) => {
    for (const lang of [doc.fr, doc.en]) {
      expect(lang.hosting.title.trim().length).toBeGreaterThan(0);
      expect(lang.hosting.linkLabel.trim().length).toBeGreaterThan(0);
    }
  });

  it("the mentions-legales page owns the #hebergement anchor", () => {
    const source = read("app/mentions-legales/page.tsx");
    expect(source).toContain('id: "hebergement"');
    expect(source).toContain("id={section.id}");
  });
});

describe("terms of service specifics", () => {
  it("links to the Discord terms and community guidelines", () => {
    const flat = JSON.stringify(TERMS_OF_SERVICE);
    expect(flat).toContain("https://discord.com/terms");
    expect(flat).toContain("https://discord.com/guidelines");
  });

  it("cross-links to the bot privacy policy page", () => {
    const flat = JSON.stringify(TERMS_OF_SERVICE);
    expect(flat).toContain("/privacy-policy-bot");
  });
});

describe("privacy policy specifics", () => {
  it("references the Discord server for change announcements", () => {
    // L'adresse est celle de `lib/shared/discord.ts` : les pages légales du bot
    // renvoient vers le serveur de l'association, pas vers un second serveur
    // dont personne ne saurait plus qui le tient.
    const flat = JSON.stringify(PRIVACY_POLICY);
    expect(flat).toContain(DISCORD_INVITE_URL);
  });
});

describe("route pages wire the right documents", () => {
  it("/terms-of-service-bot renders the ToS doc", () => {
    const source = read("app/terms-of-service-bot/page.tsx");
    expect(source).toContain("TERMS_OF_SERVICE");
    expect(source).toContain("BotLegalDoc");
  });

  it("/privacy-policy-bot renders the Privacy doc", () => {
    const source = read("app/privacy-policy-bot/page.tsx");
    expect(source).toContain("PRIVACY_POLICY");
    expect(source).toContain("BotLegalDoc");
  });

  it("the shared component renders one language, with no in-page switch (lot 7a)", () => {
    const source = read("components/legal/BotLegalDoc.tsx");
    expect(source).not.toContain('"use client"');
    expect(source).not.toContain("useState");
    expect(source).not.toContain("aria-pressed");
    expect(source).toContain("HEBERGEUR_HREF");
    // Le rendu ne lit que la forme : le contenu arrive résolu par la page.
    expect(source).toContain('from "@/lib/shared/bot-legal-types"');
    expect(source).not.toContain("bot-legal-content");
  });

  it.each(["app/privacy-policy-bot/page.tsx", "app/terms-of-service-bot/page.tsx"])(
    "%s picks the document of the request's language",
    (file) => {
      const source = read(file);
      expect(source).toContain("requestLocale()");
      expect(source).toMatch(/doc=\{(PRIVACY_POLICY|TERMS_OF_SERVICE)\[locale\]\}/);
      expect(source).toContain("locale,");
    },
  );
});

describe("bot legal content matches the bot's code and the association", () => {
  const LANGS = ["fr", "en"] as const;
  const flatOf = (doc: BilingualDoc, lang: "fr" | "en") => JSON.stringify(doc[lang]);

  it.each(DOCS)("%s names the association as controller, with its seat, in both languages", (_name, doc) => {
    for (const lang of LANGS) {
      expect(flatOf(doc, lang)).toContain(ASSOCIATION_NAME);
      expect(flatOf(doc, lang)).toContain(ASSOCIATION_SEAT);
    }
  });

  it.each(DOCS)("%s no longer claims the 72-hour or restart deletion, nor the 13-year threshold", (_name, doc) => {
    for (const lang of LANGS) {
      const flat = flatOf(doc, lang);
      expect(flat).not.toMatch(/72/);
      expect(flat).not.toMatch(/\b13 (ans|years)/);
    }
  });

  it("sets the minimum age at 15 in the terms of both languages", () => {
    expect(BOT_MINIMUM_AGE).toBe(15);
    expect(flatOf(TERMS_OF_SERVICE, "fr")).toContain("au moins 15 ans");
    expect(flatOf(TERMS_OF_SERVICE, "en")).toContain("at least 15 years old");
  });

  // blueGenjiBot#33 : la purge des relais est rattrapée chaque nuit et au
  // démarrage (`privacy/dataRetention.ts`) — elle n'attend plus un relais.
  it("states the relay retention the bot applies (MESSAGE_RETENTION_DAYS = 7) and its nightly/restart catch-up", () => {
    expect(BOT_RELAY_RETENTION_DAYS).toBe(7);
    expect(flatOf(PRIVACY_POLICY, "fr")).toContain(`${BOT_RELAY_RETENTION_DAYS} jours`);
    expect(flatOf(PRIVACY_POLICY, "fr")).toContain("au plus tard dans la nuit ou au redémarrage du Bot");
    expect(flatOf(PRIVACY_POLICY, "fr")).not.toContain("Rien n'est effacé au redémarrage");
    expect(flatOf(PRIVACY_POLICY, "en")).toContain(`${BOT_RELAY_RETENTION_DAYS} days`);
    expect(flatOf(PRIVACY_POLICY, "en")).toContain("at the latest during the night or when the Bot restarts");
    expect(flatOf(PRIVACY_POLICY, "en")).not.toContain("Nothing is erased when the Bot restarts");
  });

  // blueGenjiBot#33 : au-delà de 30 jours (`ACTIVITY_AUTHOR_RETENTION_DAYS`), les
  // scrims et recherches sont repliés en nombres par jour, sans auteur, puis supprimés.
  it("states the 30-day erasure of scrim and search authors, in both languages and in T08", () => {
    expect(BOT_ACTIVITY_AUTHOR_RETENTION_DAYS).toBe(30);
    for (const lang of LANGS) {
      const flat = flatOf(PRIVACY_POLICY, lang);
      expect(flat).not.toMatch(/Scrims (et recrutement|and recruitment)\*\*\s*:\s*(aucune suppression|no automatic deletion)/);
    }
    expect(flatOf(PRIVACY_POLICY, "fr")).toContain("l'identifiant de l'auteur est effacé et les lignes sont repliées en nombres par jour");
    expect(flatOf(PRIVACY_POLICY, "en")).toContain("the author's ID is erased and the rows are folded into counts per day");
    const t08 = (PROCESSING_ACTIVITIES.find((activity) => activity.ref === "T08")?.retention ?? []).join(" | ");
    expect(t08).toContain(`Scrims et recrutement : ${BOT_ACTIVITY_AUTHOR_RETENTION_DAYS} jours ; ensuite`);
    expect(t08).toContain("identifiant de l'auteur effacé et lignes repliées en nombres par jour");
    expect(t08).not.toContain("Scrims et recrutement : aucune suppression");
  });

  // blueGenjiBot#33 : `/stats` ne montre plus que sa propre activité.
  it("no longer says /stats shows another user's activity", () => {
    expect(flatOf(PRIVACY_POLICY, "fr")).toContain("qui ne montre à chacun que sa propre activité");
    expect(flatOf(PRIVACY_POLICY, "en")).toContain("which only shows each user their own activity");
    expect(flatOf(PRIVACY_POLICY, "fr")).not.toContain("un autre utilisateur a publiées");
    expect(flatOf(PRIVACY_POLICY, "en")).not.toContain("another user has published");
    const t08 = PROCESSING_ACTIVITIES.find((activity) => activity.ref === "T08");
    expect((t08?.recipients ?? []).join(" ")).not.toContain("/stats");
  });

  it("does not claim that no personal data is kept permanently", () => {
    expect(flatOf(PRIVACY_POLICY, "fr")).not.toMatch(/Aucune donnée personnelle n'est conservée de manière permanente/);
    // Le journal du staff, le fil d'activité et les messages d'une exclusion
    // ont désormais une durée (ménage de nuit du bot).
    expect(flatOf(PRIVACY_POLICY, "fr")).not.toContain("aucune suppression automatique");
    expect(flatOf(PRIVACY_POLICY, "en")).not.toContain("no automatic deletion");
    expect(flatOf(PRIVACY_POLICY, "fr")).not.toContain("où il reste sans limite de durée");
    expect(flatOf(PRIVACY_POLICY, "en")).not.toContain("where it stays with no time limit");
  });

  it("declares the bot's feed, staff log and exclusion-message durations from the constants", () => {
    const fr = flatOf(PRIVACY_POLICY, "fr");
    const en = flatOf(PRIVACY_POLICY, "en");
    expect(BOT_FEED_EVENT_RETENTION_DAYS).toBe(30);
    expect(BOT_STAFF_LOG_RETENTION_DAYS).toBe(365);
    expect(fr).toContain(`**Fil d'activité public** (heure, serveur, niveau ou rôle de chaque évènement) : ${BOT_FEED_EVENT_RETENTION_DAYS} jours`);
    expect(en).toContain(`**Public activity feed** (time, server, level or role of each event): ${BOT_FEED_EVENT_RETENTION_DAYS} days`);
    expect(fr).toContain(`un an (${BOT_STAFF_LOG_RETENTION_DAYS} jours)`);
    expect(en).toContain(`one year (${BOT_STAFF_LOG_RETENTION_DAYS} days)`);
    expect(fr).toMatch(/sont supprimés à la levée/);
    expect(en).toMatch(/are deleted when it is lifted/);
    expect(fr).toMatch(/la base ne transite plus par Discord/);
    expect(en).toMatch(/the database no longer travels through Discord/);
    expect(fr).toMatch(/liste fermée/);
    expect(en).toMatch(/closed list/);
    const retention = (PROCESSING_ACTIVITIES.find((activity) => activity.ref === "T08")?.retention ?? []).join(" ");
    expect(retention).toContain(`Fil d'activité : ${BOT_FEED_EVENT_RETENTION_DAYS} jours`);
    expect(retention).toContain(`${BOT_STAFF_LOG_RETENTION_DAYS} jours (un an)`);
    expect(retention).not.toContain("aucune suppression automatique");
  });

  it("declares /stats, the backups and the transfer basis", () => {
    for (const lang of LANGS) {
      const flat = flatOf(PRIVACY_POLICY, lang);
      expect(flat).toContain("**/stats**");
      expect(flat).toContain("Microsoft");
      expect(flat).toContain("2023/1795");
    }
    expect(flatOf(PRIVACY_POLICY, "fr")).toContain(DPF_ADEQUACY_DECISION);
    expect(flatOf(PRIVACY_POLICY, "en")).toContain(DPF_ADEQUACY_DECISION_EN);
    expect(flatOf(PRIVACY_POLICY, "fr")).toContain(`${BACKUP_RETENTION_DAYS} jours au plus`);
    expect(flatOf(PRIVACY_POLICY, "en")).toContain(`${BACKUP_RETENTION_DAYS} days at most`);
  });

  it("lists the legal basis, objection, restriction and the CNIL complaint", () => {
    const fr = flatOf(PRIVACY_POLICY, "fr");
    expect(fr).toContain("intérêt légitime");
    expect(fr).toContain("**Opposition**");
    expect(fr).toContain("**Limitation**");
    expect(fr).toContain("https://www.cnil.fr/fr/plaintes");
    const en = flatOf(PRIVACY_POLICY, "en");
    expect(en).toContain("legitimate interest");
    expect(en).toContain("**Objection**");
    expect(en).toContain("**Restriction**");
    expect(en).toContain("https://www.cnil.fr/fr/plaintes");
  });

  it("says the site sends the recipient's BlueGenji username with each direct message (legal review #441)", () => {
    expect(flatOf(PRIVACY_POLICY, "fr")).toContain(
      "un identifiant ou un pseudo Discord, le pseudo BlueGenji du destinataire, pour le seul code (connexion, certification ou changement du tag Discord) la langue du compte BlueGenji déjà rattaché à ce compte Discord",
    );
    expect(flatOf(PRIVACY_POLICY, "en")).toContain(
      "a Discord ID or username, the recipient's BlueGenji username, for the code only (login, certification or change of the Discord tag) the language of the BlueGenji account already linked to that Discord account",
    );
  });

  it("lists the suspension and avatar notices among the site's direct messages (legal review BOT-NOTIF-LANG)", () => {
    expect(flatOf(PRIVACY_POLICY, "fr")).toContain("avatar masqué, retiré ou rétabli, suspension de votre compte ou sa levée");
    expect(flatOf(PRIVACY_POLICY, "en")).toContain("an avatar hidden, removed or restored, the suspension of your account or its lifting");
  });

  it("says direct messages follow the account language, bilingual when unknown, channels in French (BOT-NOTIF-LANG)", () => {
    expect(flatOf(PRIVACY_POLICY, "fr")).toContain(
      "Les messages privés du site partent dans la langue du compte BlueGenji du destinataire, ou en un seul message en français puis en anglais quand elle n'est pas connue",
    );
    expect(flatOf(PRIVACY_POLICY, "fr")).toContain("les messages publiés dans les salons restent en français");
    expect(flatOf(PRIVACY_POLICY, "en")).toContain(
      "The website's direct messages are written in the language of the recipient's BlueGenji account, or as a single message in French then in English when it is not known",
    );
    expect(flatOf(PRIVACY_POLICY, "en")).toContain("messages posted in channels stay in French");
  });

  it("informs rather than binds: the policy is never 'accepted' by use", () => {
    expect(flatOf(PRIVACY_POLICY, "fr")).not.toMatch(/vous acceptez/i);
    expect(flatOf(PRIVACY_POLICY, "en")).not.toMatch(/you agree/i);
  });

  it("limits the liability clause to what the law permits", () => {
    expect(flatOf(TERMS_OF_SERVICE, "fr")).toContain("Dans les limites permises par la loi");
    expect(flatOf(TERMS_OF_SERVICE, "en")).toContain("To the extent permitted by law");
  });

  it("names the technical host and the machine through SITE_HOST", () => {
    for (const doc of [TERMS_OF_SERVICE, PRIVACY_POLICY]) {
      expect(doc.fr.hosting.text).toContain(SITE_HOST.name);
      expect(doc.fr.hosting.text).toContain(SITE_HOST.machine);
      expect(doc.en.hosting.text).toContain(SITE_HOST.name);
      expect(doc.en.hosting.text).toContain(SITE_HOST.machineEn);
    }
    expect(JSON.stringify(PRIVACY_POLICY.en)).toContain(SITE_HOST.machineEn);
  });

  it("declares the membership confirmations and their reminders, in the pages and in T08", () => {
    expect(flatOf(PRIVACY_POLICY, "fr")).toContain("**Adhésions à l'association**");
    expect(flatOf(PRIVACY_POLICY, "en")).toContain("**Association memberships**");
    const t08 = PROCESSING_ACTIVITIES.find((activity) => activity.ref === "T08");
    expect((t08?.dataCategories ?? []).join(" ")).toContain("date de péremption");
    expect((t08?.dataSubjects ?? []).join(" ")).toContain("Adhérents");
  });

  it("declares /ban-list readers, bot-admin role holders included, and its network-wide purpose, in the pages and in T08", () => {
    for (const lang of LANGS) {
      expect(flatOf(PRIVACY_POLICY, lang)).toContain("**/ban-list**");
      expect(flatOf(PRIVACY_POLICY, lang)).toContain("**/set-bot-admin**");
    }
    expect(flatOf(PRIVACY_POLICY, "fr")).toContain("modération communautaire");
    expect(flatOf(PRIVACY_POLICY, "en")).toContain("community moderation");
    const t08 = PROCESSING_ACTIVITIES.find((activity) => activity.ref === "T08");
    expect((t08?.recipients ?? []).join(" ")).toContain("/ban-list");
  });

  // PQ-BOT-1 : la liste n'est plus lue par les administrateurs de tout serveur.
  it("restricts /ban-list readers to the association's staff, in the pages and in T08", () => {
    expect(flatOf(PRIVACY_POLICY, "fr")).toContain("au seul staff de l'association");
    expect(flatOf(PRIVACY_POLICY, "en")).toContain("to the association's staff only");
    for (const lang of LANGS) {
      expect(flatOf(PRIVACY_POLICY, lang)).not.toMatch(/tout serveur où le Bot est installé, et les titulaires|any server where the Bot is installed, and the holders/);
    }
    const t08 = PROCESSING_ACTIVITIES.find((activity) => activity.ref === "T08");
    const recipients = (t08?.recipients ?? []).join(" ");
    expect(recipients).toContain("administrateurs des serveurs de l'association");
    expect(recipients).not.toContain("y compris un serveur créé pour l'y inviter");
  });

  // PQ-BOT-1, revue : la finalité de T08 ne dit plus la liste ouverte à tout serveur.
  it("no longer says in T08's purposes that the ban list is open to every server's admins", () => {
    const t08 = PROCESSING_ACTIVITIES.find((activity) => activity.ref === "T08");
    const subPurposes = (t08?.subPurposes ?? []).join(" ");
    expect(subPurposes).not.toContain("ouverte aux administrateurs de chaque serveur");
    expect(subPurposes).toContain("n'est lue, et une exclusion n'est levée (/unban), que par le staff de l'association");
  });

  // PQ-BOT-1, revue : l'identifiant d'un compte refusé par une commande du staff va dans les seuls journaux.
  it("declares the refused account's Discord ID written only in the server logs", () => {
    expect(flatOf(PRIVACY_POLICY, "fr")).toContain("son identifiant Discord n'est écrit que dans les journaux du serveur");
    expect(flatOf(PRIVACY_POLICY, "en")).toContain("its Discord ID is written only in the server logs");
    const t08 = PROCESSING_ACTIVITIES.find((activity) => activity.ref === "T08");
    expect((t08?.dataCategories ?? []).join(" ")).toContain("commande d'adhésion réservée au staff, /ban-list, /unban ou /load-adhesion-files (journaux du serveur seulement");
  });

  // PQ-BOT-1, revue : le titulaire et la présidence lisent la liste depuis tout serveur où le Bot est installé (commandes de serveur seulement).
  it("lets the owner and presidency read the ban list from anywhere, in the policy and in T08", () => {
    expect(flatOf(PRIVACY_POLICY, "fr")).toContain("la présidence de l'association, depuis tout serveur où le Bot est installé");
    expect(flatOf(PRIVACY_POLICY, "en")).toContain("the association's presidency, from any server where the Bot is installed");
    const t08 = PROCESSING_ACTIVITIES.find((activity) => activity.ref === "T08");
    expect((t08?.recipients ?? []).join(" ")).toContain("(depuis tout serveur où le bot est installé)");
  });

  // blueGenjiBot#33 : `/link` est retirée, et sa table avec.
  it("no longer mentions the removed /link command", () => {
    for (const doc of [PRIVACY_POLICY, TERMS_OF_SERVICE]) {
      for (const lang of LANGS) {
        expect(flatOf(doc, lang)).not.toContain("/link");
      }
    }
    const t08 = PROCESSING_ACTIVITIES.find((activity) => activity.ref === "T08");
    expect(JSON.stringify(t08)).not.toContain("/link");
  });

  it("says relayed copies stay on Discord once the tracking expires, in the pages and in T08", () => {
    expect(flatOf(PRIVACY_POLICY, "fr")).toContain("Les copies publiées dans les salons partenaires restent sur Discord");
    expect(flatOf(PRIVACY_POLICY, "en")).toContain("The copies posted in partner channels remain on Discord");
    const t08 = PROCESSING_ACTIVITIES.find((activity) => activity.ref === "T08");
    expect((t08?.retention ?? []).join(" ")).toContain("restent sur Discord");
  });

  it.each(DOCS)("%s uses no inline code backtick, which the renderer does not support", (_name, doc) => {
    for (const lang of LANGS) {
      expect(flatOf(doc, lang)).not.toContain("`");
    }
  });

  it("keeps the register's T08 aligned on the same durations", () => {
    const t08 = PROCESSING_ACTIVITIES.find((activity) => activity.ref === "T08");
    expect(t08).toBeDefined();
    const retention = (t08?.retention ?? []).join(" | ");
    expect(retention).not.toMatch(/72/);
    expect(retention).toContain(`${BOT_RELAY_RETENTION_DAYS} jours`);
    expect(retention).toContain(`${BOT_ACTIVITY_AUTHOR_RETENTION_DAYS} jours`);
    expect(retention).toContain(`${BACKUP_RETENTION_DAYS} jours`);
  });

  // blueGenjiBot#31 : `Bdd.forgetGuild`, appelé sur `guildDelete`, efface
  // invitation, rôles d'arbitrage et d'administration, modules, rappels
  // d'adhésion et filtres de rang — les textes ne peuvent plus dire « ils restent ».
  it("says the server configuration is erased when the Bot leaves, in both languages and in T08", () => {
    const retentionOf = (lang: "fr" | "en") =>
      PRIVACY_POLICY[lang].sections
        .flatMap((section) => section.blocks)
        .flatMap((block) => (block.kind === "bullets" ? block.items : []));
    const fr = retentionOf("fr").join(" | ");
    const en = retentionOf("en").join(" | ");
    expect(fr).not.toContain("ils restent si le Bot quitte le serveur");
    expect(en).not.toContain("they remain if the Bot leaves the server");
    expect(fr).toContain("au plus tard jusqu'au départ du Bot du serveur, qui l'efface");
    expect(en).toContain("at the latest until the Bot leaves the server, which erases it");
    for (const item of ["filtres de rang", "rôle d'administration du Bot", "modules activés"]) {
      expect(fr).toContain(item);
    }
    for (const item of ["rank filters", "Bot administration role", "enabled modules"]) {
      expect(en).toContain(item);
    }
    // Discord ne signale pas un retrait survenu bot arrêté : le redémarrage le
    // rattrape (blueGenjiBot#33), la réserve « jusqu'à une demande » a disparu.
    expect(fr).toContain("pendant une interruption du Bot, que Discord ne lui signale pas, est rattrapé à son redémarrage");
    expect(en).toContain("while the Bot is down, which Discord does not notify, is caught up when it restarts");
    // Les rappels d'adhésion partent avec la configuration du serveur.
    expect(fr).toMatch(/\*\*Adhésions et rappels programmés\*\*[^|]*départ du Bot du serveur/);
    expect(en).toMatch(/\*\*Memberships and scheduled reminders\*\*[^|]*the Bot leaves the server/);
    // Le rattrapage vaut aussi pour eux.
    expect(fr).toMatch(/\*\*Adhésions et rappels programmés\*\*[^|]*pendant une interruption[^|]*rattrapé au redémarrage/);
    expect(en).toMatch(/\*\*Memberships and scheduled reminders\*\*[^|]*while the Bot is down[^|]*caught up when it restarts/);
    expect(fr).not.toMatch(/(Configuration des serveurs|Adhésions et rappels programmés)\*\*[^|]*demande d'effacement/);
    expect(en).not.toMatch(/(Server configuration|Memberships and scheduled reminders)\*\*[^|]*erasure request/);

    const t08 = (PROCESSING_ACTIVITIES.find((activity) => activity.ref === "T08")?.retention ?? []).join(" | ");
    expect(t08).not.toContain("conservés sans limite si le bot quitte le serveur");
    expect(t08).toContain("au plus tard jusqu'au départ du bot du serveur, qui l'efface");
    expect(t08).toMatch(/Adhésions et rappels programmés[^|]*départ du bot du serveur/);
    expect(t08).toMatch(/Adhésions et rappels programmés[^|]*interruption[^|]*rattrapé au redémarrage/);
    expect(t08).not.toMatch(/(Configuration|Adhésions et rappels programmés)[^|]*demande d'effacement/);
  });

  it("cites the Bot's AGPL-3.0 licence and links its public repository, in both languages", () => {
    expect(BOT_SOURCE_URL).toBe("https://github.com/Elessiah/blueGenjiBot");
    expect(BOT_COPYRIGHT_HOLDER).toBe("Keryan Houssin");
    const frSection = TERMS_OF_SERVICE.fr.sections.find((section) => section.meta === "LICENCE");
    const enSection = TERMS_OF_SERVICE.en.sections.find((section) => section.meta === "LICENCE");
    expect(frSection?.title).toBe("Code source et licence");
    expect(enSection?.title).toBe("Source code and licence");
    expect(frSection?.num).toBe(enSection?.num);
    for (const section of [frSection, enSection]) {
      const flat = JSON.stringify(section);
      expect(flat).toContain("AGPL-3.0-only");
      expect(flat).toContain("GNU Affero General Public License");
      expect(flat).toContain(`](${BOT_SOURCE_URL})`);
      expect(flat).toContain(`© 2026 ${BOT_COPYRIGHT_HOLDER}`);
    }
    // La licence ne couvre ni l'identité de l'association ni les données.
    expect(JSON.stringify(frSection)).toContain("l'identité visuelle de l'association");
    expect(JSON.stringify(enSection)).toContain("the association's name, logo or visual identity");
    // Section placée avant « Contact », qui reste la dernière.
    expect(TERMS_OF_SERVICE.fr.sections.at(-1)?.meta).toBe("CONTACT");
    expect(TERMS_OF_SERVICE.en.sections.at(-1)?.meta).toBe("CONTACT");
  });
});

describe("politique du bot — pseudo solo dans #live et messages de match (RGPD-DM-SWITCH)", () => {
  const fr = JSON.stringify(PRIVACY_POLICY.fr);
  const en = JSON.stringify(PRIVACY_POLICY.en);

  it("dit le pseudo public d'une entrée individuelle dans #live, plus « jamais un pseudo » (FR et EN)", () => {
    expect(fr).toContain("en tournoi individuel, le pseudo public BlueGenji de chaque joueur");
    expect(fr).not.toContain("« un joueur » en tournoi individuel, jamais un pseudo");
    expect(en).toContain("in a solo tournament, each player's public BlueGenji username");
    expect(en).not.toContain("“a player” in a solo tournament, never a username");
  });

  it("renvoie à « Mon profil » pour couper les messages de match, et avance sa date (FR et EN)", () => {
    expect(fr).toContain("chaque destinataire (joueur, membre d'une engagée, caster ou prod) peut couper ceux de ses matchs (horaire, rappel, retrait d'un match, check-in du match, date butoir, nouveau match, place de prod, retrait d'un cast) dans « Mon profil »");
    expect(fr).toContain("(horaire, rappel, retrait d'un match, check-in du match, date butoir, nouveau match, place de prod, retrait d'un cast)");
    expect(en).toContain("(time, reminder, removal from a match, match check-in, scheduling deadline, new match, prod place, removal of a cast)");
    expect(fr).toContain("« un joueur » pour une entrée sans compte, un compte supprimé ou une inscription antérieure au 16 octobre 2026");
    expect(en).toContain("each recipient (player, member of an entrant, caster or prod) can turn off those about their matches (time, reminder, removal from a match, match check-in, scheduling deadline, new match, prod place, removal of a cast) in “My profile”");
    // The solo #live username rests on performance of the service, not legitimate interest (user decision 2026-10-14).
    expect(fr).toContain("Le pseudo d'un joueur dans l'annonce #live d'un tournoi individuel n'en relève pas : il repose sur l'exécution du service auquel il s'inscrit — ne pas y être nommé revient à ne pas s'inscrire");
    expect(en).toContain("A player's username in the #live announcement of a solo tournament is not covered: it rests on performance of the service they register for — not being named in it means not registering");
    // Retention of the #live post, as on the site (T16).
    expect(fr).toContain("**Annonces #live** (message de la soirée des matchs diffusés : noms d'équipe ou, en tournoi individuel, pseudo public BlueGenji des joueurs) : gardées dans le salon tant qu'il existe, même après la suppression du compte du joueur");
    expect(en).toContain("**#live announcements** (evening message of the streamed matches: team names or, in a solo tournament, the players' public BlueGenji username): kept in the channel as long as it exists, even after the player's account is deleted");
    // PQ-BOT-1 : /ban-list réservée au staff de l'association (2026-12-08).
    expect([PRIVACY_POLICY.fr.lastUpdated, PRIVACY_POLICY.en.lastUpdated]).toEqual(["8 décembre 2026", "8 December 2026"]);
  });
});

describe("politique du bot — messages d'équipe (TEAM-INVITE-NOTIFY)", () => {
  const fr = JSON.stringify(PRIVACY_POLICY.fr);
  const en = JSON.stringify(PRIVACY_POLICY.en);

  it("policy_teamNotices_listedAmongDeliveredMessagesFrAndEn", () => {
    expect(fr).toContain("invitation d'une équipe, reprise d'une équipe fantôme que le staff vous propose ou propriété de votre équipe qui vous est transférée, qui ne nomment que l'équipe");
    expect(fr).toContain("demande d'adhésion, invitation, reprise ou propriété d'équipe, alerte d'annonces, information) en message privé");
    expect(en).toContain("a team's invitation, the takeover of a ghost team the staff offers you or the ownership of your team transferred to you, which only name the team");
    expect(en).toContain("join request, team invitation, takeover or ownership, post alert, data-protection notice) by direct message");
  });

  // Conditions v9 (ERASURE-D2, décision T2 du 2026-11-03) : l'article 01 cite
  // les messages d'équipe remis en privé ; la reprise ne nomme que l'équipe (D4, #595).
  it("terms_article01_listsTeamNoticesUnderTermsV9FrAndEn", () => {
    const article01 = (lang: "fr" | "en") => JSON.stringify(TERMS_OF_SERVICE[lang].sections[0]);
    expect(article01("fr")).toContain("demandes d'adhésion à une équipe, invitations d'une équipe, reprises d'une équipe fantôme que le staff propose et propriétés d'équipe transférées (qui ne nomment que l'équipe, jamais personne), alertes d'annonces GETI (aux seuls comptes dont le tag Discord est certifié), messages du staff d'un tournoi à ses participants (signés « le staff du tournoi ») et informations sur les données.");
    expect(article01("en")).toContain("team join requests, team invitations, takeovers of a ghost team offered by the staff and team ownership transfers (which only name the team, never anyone), GETI post alerts (only to accounts with a certified Discord tag), messages from a tournament's staff to its participants (signed “the tournament staff”) and data-protection notices.");
    expect([TERMS_OF_SERVICE.fr.lastUpdated, TERMS_OF_SERVICE.en.lastUpdated]).toEqual(["8 décembre 2026", "8 December 2026"]);
  });

  it("terms_article01_neverNamesWhoInvitesOrOffersFrAndEn", () => {
    const fr = JSON.stringify(TERMS_OF_SERVICE.fr);
    expect(fr).not.toMatch(/vous propose de reprendre/);
    expect(fr).not.toMatch(/pseudo de (l'admin|qui invite)/);
  });
});

describe("politique du bot — check-in du match (MATCH-CHECKIN)", () => {
  const fr = JSON.stringify(PRIVACY_POLICY.fr);
  const en = JSON.stringify(PRIVACY_POLICY.en);

  it("liste le brief parmi les messages remis, certifiés et opposables, avec sa base (FR et EN)", () => {
    expect(fr).toContain("check-in d'un match en autogestion envoyé à ceux qui gèrent ses engagées (ou au joueur d'une entrée individuelle), date butoir de planification");
    expect(fr).toContain("avis envoyé à un caster dont l'inscription est retirée par un autre que lui, alerte d'arbitrage");
    expect(fr).toContain("(code, horaire, rappel, retrait d'un match, check-in du match, date butoir, nouveau match, place de prod, retrait d'un cast, avis du planning, avis de modération");
    expect(fr).toContain("ceux des matchs (horaire, rappel, retrait d'un match, check-in du match, date butoir, nouveau match, place de prod, retrait d'un cast) ne partent qu'aux comptes dont le tag Discord est certifié");
    expect(fr).toContain("intérêt légitime pour les messages privés de match d'un joueur (horaire, rappels, « Match retiré », date butoir de planification, nouveau match), le check-in d'un match en autogestion envoyé à ceux qui gèrent ses engagées (ou au joueur d'une entrée individuelle), l'avis envoyé à la prod d'un match et l'avis envoyé à un caster dont l'inscription est retirée par un autre que lui, auxquels chacun s'oppose");
    expect(en).toContain("check-in of a self-managed match sent to those who manage its entrants (or to the player of a solo entry), a match's scheduling deadline");
    expect(en).toContain("notice to a caster that someone else removed their registration for a match, referee alert");
    expect(en).toContain("(code, match time, reminder, removal from a match, match check-in, scheduling deadline, new match, prod place, removal of a cast, schedule notice, moderation notice");
    expect(en).toContain("those about matches (time, reminder, removal from a match, match check-in, scheduling deadline, new match, prod place, removal of a cast) only go to accounts with a Discord tag certified");
    expect(en).toContain("the check-in of a self-managed match sent to those who manage its entrants (or to the player of a solo entry), the notice sent to a match's prod and the notice sent to a caster whose registration someone else removes, which each of them objects to");
  });
});

describe("politique du bot — avis « Match retiré », AutoMod et bases (LEGAL-FOLLOWUP-444)", () => {
  const fr = JSON.stringify(PRIVACY_POLICY.fr);
  const en = JSON.stringify(PRIVACY_POLICY.en);

  it("déclare l'avis de retrait d'un match parmi les messages remis (FR et EN)", () => {
    expect(fr).toContain("horaire ou rappel de match, avis de retrait d'un match (« Match retiré »), check-in d'un match en autogestion envoyé à ceux qui gèrent ses engagées (ou au joueur d'une entrée individuelle)");
    expect(fr).toContain("(code, horaire, rappel, retrait d'un match, check-in du match, date butoir, nouveau match, place de prod, retrait d'un cast, avis du planning, avis de modération");
    expect(en).toContain("match time or reminder, notice of removal from a match (“Match retiré”), check-in of a self-managed match sent to those who manage its entrants (or to the player of a solo entry)");
    expect(en).toContain("(code, match time, reminder, removal from a match, match check-in, scheduling deadline, new match, prod place, removal of a cast, schedule notice, moderation notice");
  });

  it("donne une base à l'alerte AutoMod d'une annonce #live bloquée ou signalée (FR et EN)", () => {
    // Conditions v11 (D53) : exécution du service, comme le pseudo de l'annonce.
    expect(fr).toContain("dans l'annonce #live d'un tournoi individuel, et de même pour l'alerte AutoMod d'une telle annonce bloquée ou signalée : à la suppression du compte du joueur, les modérateurs suppriment à la main les alertes qu'ils parviennent à identifier, sans garantie de toutes les retrouver");
    expect(en).toContain("in the #live announcement of a solo tournament, and likewise for the AutoMod alert of such an announcement when blocked or flagged: when the player's account is deleted, the moderators delete by hand the alerts they can identify, with no guarantee that all are found");
    expect(fr).not.toContain("intérêt légitime de l'association à modérer son serveur pour l'alerte AutoMod");
  });

  it("les conditions du bot citent aussi l'avis « Match retiré » parmi les messages remis (FR et EN)", () => {
    expect(JSON.stringify(TERMS_OF_SERVICE.fr)).toContain("rappels de match, check-in d'un match, avis de retrait d'un match (« Match retiré »), dates butoirs de planification, annonces d'un nouveau match, avis de prod et avis envoyé à un caster dont l'inscription est retirée par un autre que lui");
    expect(JSON.stringify(TERMS_OF_SERVICE.en)).toContain("match reminders, the check-in of a match, notices of removal from a match (“Match retiré”), scheduling deadlines, announcements of a new match, prod notices and the notice sent to a caster whose registration for a match is removed by someone else");
    // DM-CERTIFIED-ONLY (revue légale) : les conditions disent, comme la politique, que ces messages de match ne partent qu'aux tags certifiés.
    expect(JSON.stringify(TERMS_OF_SERVICE.fr)).toContain("— ces messages de match aux seuls comptes dont le tag Discord est certifié sur le site —");
    expect(JSON.stringify(TERMS_OF_SERVICE.en)).toContain("— these match messages only to accounts with a Discord tag certified on the website —");
  });

  // TERMS v7 citait les réglages du salon ; la v9 (MATCH-CHECKIN) cite le check-in du match
  // (MATCH-REFEREE MR-4) parmi les messages de match remis, réservés aux tags
  // certifiés comme les autres ; datée du lendemain de la mise en ligne du 28 octobre.
  it("les conditions du bot citent le check-in du match parmi les messages de match remis (FR et EN)", () => {
    const terms = { fr: JSON.stringify(TERMS_OF_SERVICE.fr), en: JSON.stringify(TERMS_OF_SERVICE.en) };
    expect(terms.fr).toMatch(/rappels de match, check-in d'un match, avis de retrait d'un match \(« Match retiré »\), dates butoirs de planification, annonces d'un nouveau match, avis de prod et avis envoyé à un caster dont l'inscription est retirée par un autre que lui — ces messages de match aux seuls comptes dont le tag Discord est certifié/);
    expect(terms.en).toMatch(/match reminders, the check-in of a match, notices of removal from a match \(“Match retiré”\), scheduling deadlines, announcements of a new match, prod notices and the notice sent to a caster whose registration for a match is removed by someone else — these match messages only to accounts with a Discord tag certified/);
  });

  it("déclare qu'un blocage ou un signalement AutoMod peut porter l'annonce #live aux modérateurs (FR et EN)", () => {
    expect(fr).toContain("si une règle AutoMod de Discord bloque ou signale une annonce #live, son texte (pseudo public compris en tournoi individuel) peut parvenir au salon d'alertes de modération du serveur");
    expect(en).toContain("if a Discord AutoMod rule blocks or flags a #live announcement, its text (including the public username in a solo tournament) may reach the server's moderation alert channel");
  });

  it("dit combien de temps l'alerte AutoMod reste, sans suppression sur demande (D55, FR et EN)", () => {
    expect(fr).toContain("Une annonce bloquée ou signalée par une règle AutoMod : son alerte reste dans le salon d'alertes de modération ; à la suppression du compte du joueur (dès la demande, le site en avertit le staff sans nommer le joueur), les modérateurs suppriment à la main les alertes qu'ils parviennent à identifier, sans garantie de toutes les retrouver ; elle n'est pas supprimée sur demande autrement.");
    expect(fr).not.toContain("est supprimée sur demande de la même façon");
    expect(en).toContain("An announcement blocked or flagged by an AutoMod rule: its alert stays in the moderation alert channel; when the player's account is deleted (as soon as deletion is requested, the website tells the staff without naming the player), the moderators delete by hand the alerts they can identify, with no guarantee that all are found; it is not deleted on request otherwise.");
    expect(en).not.toContain("is deleted on request in the same way");
  });

  it("dit la base des messages de match, de la conservation du choix et du pseudo solo (FR et EN)", () => {
    // LEGAL-OPTOUT-BASIS : les messages restent d'intérêt légitime, garder le choix relève d'une obligation légale.
    expect(fr).toContain("intérêt légitime pour les messages privés de match d'un joueur (horaire, rappels, « Match retiré », date butoir de planification, nouveau match)");
    expect(fr).toContain("le site garde ce choix au titre d'une obligation légale (article 6.1.c du RGPD), pour continuer d'honorer cette opposition");
    expect(fr).not.toContain("intérêt légitime du joueur");
    expect(fr).not.toContain("dans son intérêt légitime");
    expect(fr).toContain("exécution du service auquel le joueur s'inscrit pour son pseudo public dans l'annonce #live d'un tournoi individuel");
    expect(en).toContain("legitimate interest for a player's match direct messages (time, reminders, “Match retiré”, scheduling deadline, new match)");
    expect(en).toContain("the website keeps that choice under a legal obligation (Article 6(1)(c) GDPR), to keep honouring that objection");
    expect(en).not.toContain("in their legitimate interest");
    expect(en).toContain("performance of the service the player registers for, for their public username in the #live announcement of a solo tournament");
  });
});

describe("politique du bot — sauvegardes deux fois par semaine (BACKUP-SCHEDULE)", () => {
  const flatOf = (doc: BilingualDoc, lang: "fr" | "en") => JSON.stringify(doc[lang]);

  it("dit dimanche et mardi soir, en français comme en anglais", () => {
    expect(flatOf(PRIVACY_POLICY, "fr")).toContain("la base du Bot est sauvegardée deux fois par semaine (dimanche et mardi soir), chiffrée,");
    expect(flatOf(PRIVACY_POLICY, "en")).toContain("the Bot's database is backed up twice a week (Sunday and Tuesday evenings), encrypted,");
  });

  it("ne dit plus « chaque semaine » ni « weekly » pour les sauvegardes", () => {
    expect(flatOf(PRIVACY_POLICY, "fr")).not.toContain("sauvegardée chaque semaine");
    expect(flatOf(PRIVACY_POLICY, "en")).not.toContain("backed up weekly");
  });
});

describe("politique du bot — salons vocaux d'équipe (EF-43, registre T18)", () => {
  const fr = JSON.stringify(PRIVACY_POLICY.fr);
  const en = JSON.stringify(PRIVACY_POLICY.en);
  /** Passages attendus absents du texte français puis anglais (vide : tout y est). */
  const missingInBoth = (frTexts: readonly string[], enTexts: readonly string[]) => [
    ...frTexts.filter((text) => !fr.includes(text)),
    ...enTexts.filter((text) => !en.includes(text)),
  ];

  it("privacyPolicy_voiceChannels_dataParagraphLinksT18NoCountMemoryOnlyFrAndEn", () => {
    expect(
      missingInBoth(
        [
          "Salons vocaux d'équipe des matchs",
          "(/rgpd#salons-vocaux) (traitement T18)",
          "sans jamais l'enregistrer ni le transmettre au site, l'état vocal des membres du serveur de l'association",
          "il n'en garde rien, n'en journalise rien et ne dit jamais au site combien de personnes s'y trouvent, ni qui.",
        ],
        [
          "Team voice channels for matches",
          "(/rgpd#salons-vocaux) (processing activity T18)",
          "without ever recording it or sending it to the website, the voice state of the members of the association's server",
          "it keeps nothing of it, logs nothing of it and never tells the website how many people are in it, nor who.",
        ],
      ),
    ).toEqual([]);
  });

  it("privacyPolicy_voiceChannels_clearDisconnectsKeepsNothingFrAndEn", () => {
    expect(
      missingInBoth(
        [
          "quand l'arbitrage du site, ou le propriétaire, un manager ou le capitaine de l'équipe, vide le salon d'une équipe, pour en déconnecter tous les occupants (le salon reste ouvert)",
          "Les salons sont ouverts à qui voit la catégorie des matchs",
          "et les déconnexions d'un vidage (leur nombre et leur motif, tels que Discord les y inscrit), pour la durée que Discord fixe",
          "avec son nom, et les déconnexions d'un vidage.",
        ],
        [
          "when the website's referees, or the team's owner, a manager or its captain, clear a team's channel, to disconnect all its occupants (the channel stays open)",
          "The channels are open to whoever sees the match category",
          "and the disconnections of a clearing (their number and reason, as Discord records them), for the period Discord sets",
          "with its name, and the disconnections of a clearing.",
        ],
      ),
    ).toEqual([]);
  });

  it("privacyPolicy_voiceChannels_fullVoiceStateListAndChannelIdReturnedFrAndEn", () => {
    expect(
      missingInBoth(
        [
          "micro ou son coupés par lui ou par la modération, partage d'écran ou caméra actifs, demande de parole et mise en sourdine de scène",
          "rend au site le seul identifiant de ce salon",
        ],
        [
          "microphone or sound muted by themselves or by moderation, screen sharing or camera on, request to speak and stage suppression",
          "returns to the website only that channel's ID",
        ],
      ),
    ).toEqual([]);
    expect(fr).not.toContain("seule cette fiche jointe est gardée en mémoire");
  });

  it("privacyPolicy_voiceChannelsRetention_sweepMarginMovedChannelAndDiscordRefusalFrAndEn", () => {
    expect(
      missingInBoth(
        [
          "Ces durées s'entendent à un balayage près (toutes les 30 minutes).",
          "Un salon déplacé hors de la catégorie des matchs n'est plus suivi",
          "réessayée à chaque balayage ; un salon que le Bot ne voit plus est laissé à la modération",
        ],
        [
          "These periods are accurate to within one sweep (every 30 minutes).",
          "A channel moved out of the match category is no longer tracked",
          "retried at each sweep; a channel the Bot no longer sees is left to moderation",
        ],
      ),
    ).toEqual([]);
  });

  it("privacyPolicy_voiceChannels_heldAtAllTimesWhateverTheOptionFrAndEn", () => {
    expect(
      missingInBoth(
        [
          "il tient en mémoire en permanence, que l'option soit allumée ou non dans un tournoi",
        ],
        [
          "it holds in memory at all times, whether or not a tournament has the option on",
        ],
      ),
    ).toEqual([]);
  });

  it("privacyPolicy_getiPosts_siteIsARecipientFrAndEn", () => {
    expect(
      missingInBoth(
        ["ainsi que les annonces des salons de recrutement Overwatch du serveur de l'association"],
        ["as well as the posts of the Overwatch recruitment channels of the association's server"],
      ),
    ).toEqual([]);
  });

  it("privacyPolicy_getiPosts_legitimateInterestAndMemoryOnlyFrAndEn", () => {
    expect(
      missingInBoth(
        [
          "La lecture des annonces de recrutement transmises au site repose elle aussi sur son intérêt légitime",
          "dans le cache de messages de Discord, qui garde jusqu'à 200 messages de chaque salon (les derniers reçus, ou relus un à un après la modification d'un message qu'il n'avait plus)",
          "si son exclusion ne peut être vérifiée sur le moment, son annonce passe et le salon est relu toutes les cinq minutes",
          "à chaque nouvelle session Discord",
          "après un envoi au site en échec ou une lecture d'un salon en échec passager",
          "ne déclenche pas à lui seul ces nouvelles lectures",
          "le temps d'un rattrapage (la lecture de l'historique des salons, qui garde aussi l'identifiant des messages modifiés ou supprimés pendant ce temps et, pour chaque auteur lu, s'il est exclu du relais)",
          "la file et le cache étant effacés à son redémarrage",
        ],
        [
          "Reading the recruitment posts passed to the website also rests on its legitimate interest",
          "in Discord's message cache, which keeps up to 200 messages of each channel (the latest received, or fetched again one by one after an edit of a message it no longer held)",
          "if their exclusion cannot be checked at that moment, their post goes through and the channel is read again every five minutes",
          "at each new Discord session",
          "after a failed sending to the website or a temporarily failed read of a channel",
          "does not by itself trigger those retries",
          "for the duration of a catch-up (the reading of the channels' history, which also keeps the identifier of the messages edited or deleted meanwhile and, for each author read, whether they are excluded from the relay)",
          "the queue and the cache being erased when it restarts",
        ],
      ),
    ).toEqual([]);
  });

  it("privacyPolicy_voiceChannels_legitimateInterestFrAndEn", () => {
    expect(
      missingInBoth(
        [
          "Les salons vocaux d'équipe reposent aussi sur son intérêt légitime (bon déroulement des tournois).",
        ],
        [
          "Team voice channels also rest on its legitimate interest (smooth running of tournaments).",
        ],
      ),
    ).toEqual([]);
  });

  it("privacyPolicy_voiceChannels_moderationDeletionRecreatedByBotFrAndEn", () => {
    expect(
      missingInBoth(
        [
          `Un salon que la modération supprime avant qu'il soit rendu est recréé aussitôt par le Bot lui-même, sans appel du site, sous le nom qu'il portait (celui de l'équipe, sauf si la modération l'a renommé) et la même clé, sauf si plus de ${VOICE_BOT_UNRELEASED_MAX_HOURS} heures ont passé depuis sa création, sa reprise ou sa dernière recréation, ou s'il a déjà été recréé ${VOICE_BOT_RECREATE_MAX} fois en ${VOICE_BOT_RECREATE_WINDOW_MINUTES} minutes`,
          `ou s'il a déjà été recréé ${VOICE_BOT_RECREATE_MAX} fois en ${VOICE_BOT_RECREATE_WINDOW_MINUTES} minutes (un compte que le Bot tient en mémoire : il repart de zéro à un redémarrage, ou quand beaucoup d'autres salons ont été recréés depuis)`,
          "Le Bot garde en mémoire l'ancien identifiant du salon pour désigner le salon neuf, jusqu'à un redémarrage, jusqu'à ce qu'il cesse de suivre le salon neuf ou plus tôt si beaucoup d'identifiants plus récents s'y accumulent",
          "un rendu ou un vidage demandé par l'ancien identifiant reste sans effet sur le salon neuf, que le Bot traite alors comme un salon jamais rendu",
          "sa fiche part avec lui (une recréation la reporte sur le salon neuf)",
        ],
        [
          `A channel that moderation deletes before it is handed back is recreated at once by the Bot itself, without any call from the website, under the name it had (the team's, unless moderation renamed it) and the same key, unless more than ${VOICE_BOT_UNRELEASED_MAX_HOURS} hours have passed since its creation, its reuse or its last recreation, or it has already been recreated ${VOICE_BOT_RECREATE_MAX} times within ${VOICE_BOT_RECREATE_WINDOW_MINUTES} minutes`,
          `or it has already been recreated ${VOICE_BOT_RECREATE_MAX} times within ${VOICE_BOT_RECREATE_WINDOW_MINUTES} minutes (a count the Bot holds in memory: it starts again from zero after a restart, or once many other channels have been recreated since)`,
          "The Bot keeps the channel's old ID in memory to designate the new channel until a restart, until it stops tracking the new channel, or sooner if many more recent IDs pile up",
          "a hand-back or a clearing requested under the old ID has no effect on the new channel, which the Bot then treats as a channel never handed back",
          "its record goes with it (a recreation moves it to the new channel)",
        ],
      ),
    ).toEqual([]);
  });

  it("privacyPolicy_voiceChannels_oldIdNoLongerPromisedUntilRestartFrAndEn", () => {
    const fr = JSON.stringify(PRIVACY_POLICY.fr);
    const en = JSON.stringify(PRIVACY_POLICY.en);
    expect(fr).not.toContain("jusqu'à un redémarrage, le Bot garde en mémoire l'ancien identifiant");
    expect(en).not.toContain("until a restart, the Bot keeps the channel's old ID");
  });

  it("privacyPolicy_voiceChannels_retentionUsesBotConstantsFrAndEn", () => {
    expect(
      missingInBoth(
        [
          `au plus tard ${VOICE_BOT_RELEASED_MAX_HOURS} heures et ${VOICE_BOT_SWEEP_MINUTES} minutes après son rendu même occupé`,
          `il est supprimé s'il est vide ${VOICE_BOT_UNRELEASED_MAX_HOURS} heures après sa création, sa reprise ou sa recréation`,
          `oubliée ${VOICE_BOT_ABANDONED_MAX_HOURS} heures après sa création, sa reprise ou sa recréation si le Bot ne peut plus lire le salon`,
          "Le journal d'audit de Discord garde la création et la suppression de chaque salon, avec son nom",
        ],
        [
          `within ${VOICE_BOT_RELEASED_MAX_HOURS} hours and ${VOICE_BOT_SWEEP_MINUTES} minutes of being handed back at the latest even if occupied`,
          `it is deleted if it is empty ${VOICE_BOT_UNRELEASED_MAX_HOURS} hours after its creation, its reuse or its recreation`,
          `forgotten ${VOICE_BOT_ABANDONED_MAX_HOURS} hours after its creation, its reuse or its recreation if the Bot can no longer read the channel`,
          "Discord's audit log keeps the creation and deletion of each channel, with its name",
        ],
      ),
    ).toEqual([]);
  });

  it("privacyPolicy_voiceChannels_recipientsIncludeMatchCategoryAndAuditLogFrAndEn", () => {
    expect(
      missingInBoth(
        [
          "Les membres du serveur Discord de l'association autorisés dans la catégorie des matchs, qui voient les salons vocaux d'équipe et leurs occupants",
        ],
        [
          "Members of the association's Discord server allowed in the match category, who see the team voice channels and their occupants",
        ],
      ),
    ).toEqual([]);
  });
});

// PQ-BOT-1, revue 2 : lecteurs des rappels, quotas et journaux déclarés en français et en anglais.
describe("PQ-BOT-1 — bot staff commands in the legal texts", () => {
  const t08Fr = PROCESSING_ACTIVITIES.find((activity) => activity.ref === "T08");
  const t08En = PROCESSING_ACTIVITIES_EN.find((activity) => activity.ref === "T08");
  const change = PRIVACY_CHANGES.find((entry) => entry.id === "2026-12-liste-des-exclusions-du-bot-restreinte");
  const changeEn = PRIVACY_CHANGES_EN["2026-12-liste-des-exclusions-du-bot-restreinte"];
  const flatOf = (doc: BilingualDoc, lang: "fr" | "en") => JSON.stringify(doc[lang]);

  it("declares who reads the membership reminders, in the policy", () => {
    expect(flatOf(PRIVACY_POLICY, "fr")).toContain("que par le staff du serveur où ils ont été enregistrés, et par le titulaire du Bot et la présidence de l'association pour tous les serveurs");
    expect(flatOf(PRIVACY_POLICY, "en")).toContain("only by the staff of the server where they were recorded, and by the Bot's owner and the association's presidency for every server");
  });

  it("declares the /scrim and /recrute cooldown, in the policy", () => {
    expect(flatOf(PRIVACY_POLICY, "fr")).toContain("limiter chaque auteur à une recherche toutes les dix minutes par commande");
    expect(flatOf(PRIVACY_POLICY, "en")).toContain("limit each author to one search every ten minutes per command");
  });

  it("declares the in-memory staff direct-message quota, in the policy", () => {
    expect(flatOf(PRIVACY_POLICY, "fr")).toContain("**Quota des envois du staff**");
    expect(flatOf(PRIVACY_POLICY, "en")).toContain("**Staff sending quota**");
  });

  it("names only the commands whose refusal is logged, and /set-tournoi-lien in the server logs, in the policy", () => {
    expect(flatOf(PRIVACY_POLICY, "fr")).toContain("une commande d'adhésion réservée au staff, **/ban-list**, **/unban** ou **/load-adhesion-files**");
    expect(flatOf(PRIVACY_POLICY, "en")).toContain("a staff-only membership command, **/ban-list**, **/unban** or **/load-adhesion-files**");
    expect(flatOf(PRIVACY_POLICY, "fr")).toContain("(**/set-tournoi-lien**) ne va que dans les journaux du serveur");
    expect(flatOf(PRIVACY_POLICY, "en")).toContain("(**/set-tournoi-lien**) goes only to the server logs");
  });

  it("states the T08 changes in English too", () => {
    expect((t08En?.subPurposes ?? []).join(" ")).toContain("only the association's staff reads the full list of exclusions");
    expect((t08En?.dataCategories ?? []).join(" ")).toContain("a staff-only membership command, /ban-list, /unban or /load-adhesion-files without the right to (server logs only");
    expect((t08En?.dataCategories ?? []).join(" ")).toContain("Staff sending quota");
    expect((t08En?.retention ?? []).join(" ")).toContain("Staff sending quota: in memory only, until one hour after the author's last send or send attempt");
    expect((t08En?.recipients ?? []).join(" ")).toContain("who read and delete these reminders");
  });

  it("states the T08 reminder readers and quota in French", () => {
    expect((t08Fr?.recipients ?? []).join(" ")).toContain("qui lisent et suppriment ces rappels");
    expect((t08Fr?.retention ?? []).join(" ")).toContain("Quota des envois du staff : en mémoire seulement, jusqu'à une heure après le dernier envoi ou essai d'envoi de l'auteur");
  });

  it("announces the reminder readers and the quotas in the change notice, French and English", () => {
    expect((change?.details ?? []).join(" ")).toContain("Rappels d'adhésion programmés");
    expect((change?.details ?? []).join(" ")).toContain("10 envois remis et 20 essais par heure ; un envoi à un rôle, 50 membres au plus, aux administrateurs d'un serveur ou à tous les salons partenaires compte pour un");
    expect((change?.details ?? []).join(" ")).not.toContain("Le reste ne change pas");
    expect(changeEn.details.join(" ")).toContain("Scheduled membership reminders");
    expect(changeEn.details.join(" ")).toContain("10 delivered sends and 20 attempts per hour; a send to a role, 50 members at most, to a server's administrators or to every partner channel counts as one");
    expect(changeEn.details.join(" ")).not.toContain("Nothing else changes");
  });
});

// PQ-BOT-1, revue 3 : /adhesion-perimee compte toujours ; ce que /ban-list affiche, au registre.
describe("PQ-BOT-1 — review 3 legal wording", () => {
  const t08Fr = PROCESSING_ACTIVITIES.find((activity) => activity.ref === "T08");
  const t08En = PROCESSING_ACTIVITIES_EN.find((activity) => activity.ref === "T08");
  const change = PRIVACY_CHANGES.find((entry) => entry.id === "2026-12-liste-des-exclusions-du-bot-restreinte");
  const flatOf = (doc: BilingualDoc, lang: "fr" | "en") => JSON.stringify(doc[lang]);
  const changeEn = PRIVACY_CHANGES_EN["2026-12-liste-des-exclusions-du-bot-restreinte"];

  it("counts /adhesion-perimee in the quota even with its default text, FR and EN", () => {
    expect(JSON.stringify(PRIVACY_POLICY.fr)).toContain("à un membre : **/adhesion-perimee**, même avec son texte par défaut,");
    expect(JSON.stringify(PRIVACY_POLICY.en)).toContain("to a member: **/adhesion-perimee**, even with its default text,");
    expect(JSON.stringify(change)).toContain("(en message privé : /adhesion-perimee, même avec son texte par défaut,");
    expect(JSON.stringify(changeEn)).toContain("(by direct message: /adhesion-perimee, even with its default text,");
    expect((t08Fr?.dataCategories ?? []).join(" ")).toContain("(/adhesion-perimee, même avec son texte par défaut,");
    expect((t08En?.dataCategories ?? []).join(" ")).toContain("(/adhesion-perimee, even with its default text,");
  });

  it("lists the excluded user's Discord ID among what /ban-list shows, in the register", () => {
    expect((t08Fr?.dataCategories ?? []).join(" ")).toContain("date et identifiant Discord de l'exclu affichés par /ban-list");
    expect((t08En?.dataCategories ?? []).join(" ")).toContain("date and the excluded user's Discord ID displayed by /ban-list");
  });
  it("change notice gives the quota retention from the last send, French and English", () => {
    expect((change?.details ?? []).join(" ")).toContain("jusqu'à une heure après son dernier envoi");
    expect((change?.details ?? []).join(" ")).not.toContain("une heure au plus");
    expect(changeEn.details.join(" ")).toContain("until one hour after their last send");
    expect(changeEn.details.join(" ")).not.toContain("one hour at most");
  });

  it("discloses the cap of 5 recurring reminders in the notice, register and policy", () => {
    expect((change?.details ?? []).join(" ")).toContain("5 rappels récurrents (quels que soient leur texte et leur cible), tous serveurs confondus");
    expect(changeEn.details.join(" ")).toContain("5 recurring reminders (whatever their text and target), across all servers");
    expect((t08Fr?.dataCategories ?? []).join(" ")).toContain("5 rappels récurrents (quels que soient leur texte et leur cible), tous serveurs confondus");
    expect((t08En?.dataCategories ?? []).join(" ")).toContain("a send to a role, to a server's admins or to every partner channel counts as one");
    expect(flatOf(PRIVACY_POLICY, "fr")).toContain("limiter chaque auteur à 5 rappels récurrents (quels que soient leur texte et leur cible), tous serveurs confondus");
    expect(flatOf(PRIVACY_POLICY, "en")).toContain("limit each author to 5 recurring reminders (whatever their text and target), across all servers");
  });

  it("states in the policy that a role send counts once and the custom expiry text is outside the quota", () => {
    expect(flatOf(PRIVACY_POLICY, "fr")).toContain("un envoi à un rôle (50 membres au plus), aux administrateurs d'un serveur ou à tous les salons partenaires compte pour un");
    expect(flatOf(PRIVACY_POLICY, "fr")).toContain("Il oublie l'auteur une heure après son dernier envoi");
    expect(flatOf(PRIVACY_POLICY, "en")).toContain("a send to a role (50 members at most), to a server's administrators or to every partner channel counts as one");
    expect(flatOf(PRIVACY_POLICY, "en")).toContain("goes out later with the reminder, outside the quota");
  });

  it("change summary names only the excluded user's ID, French and English", () => {
    expect(change?.summary).toContain("identifiant de l'exclu, modérateur");
    expect(changeEn.summary).toContain("excluded user's ID, moderator");
  });
});

// PQ-BOT-1, revue de sécurité 1 : quota étendu, plafond tous serveurs, mémoire des refus, finalité anti-abus.
describe("PQ-BOT-1 — security review 1 legal wording", () => {
  const t08Fr = PROCESSING_ACTIVITIES.find((activity) => activity.ref === "T08");
  const t08En = PROCESSING_ACTIVITIES_EN.find((activity) => activity.ref === "T08");
  const change = PRIVACY_CHANGES.find((entry) => entry.id === "2026-12-liste-des-exclusions-du-bot-restreinte");
  const changeEn = PRIVACY_CHANGES_EN["2026-12-liste-des-exclusions-du-bot-restreinte"];
  const flatOf = (doc: BilingualDoc, lang: "fr" | "en") => JSON.stringify(doc[lang]);

  it("policy_quotaCommands_listsContactAdminServerBroadcastAndAttachment", () => {
    expect(flatOf(PRIVACY_POLICY, "fr")).toContain("**/contact-admin-server**");
    expect(flatOf(PRIVACY_POLICY, "fr")).toContain("**/broadcast**");
    expect(flatOf(PRIVACY_POLICY, "fr")).toContain("**/adhesion-valide** avec un texte personnalisé ou une pièce jointe");
    expect(flatOf(PRIVACY_POLICY, "en")).toContain("**/adhesion-valide** with a custom text or an attached file");
  });

  it("policy_refusedAccount_declaresOneMinuteMemoryAndOlderMessages", () => {
    expect(flatOf(PRIVACY_POLICY, "fr")).toContain("le Bot tient pour cela cet identifiant en mémoire une minute");
    expect(flatOf(PRIVACY_POLICY, "fr")).toContain("Les messages de ce salon antérieurs à cette règle peuvent citer ces identifiants");
    expect(flatOf(PRIVACY_POLICY, "en")).toContain("for this the Bot holds that ID in memory for one minute");
    expect(flatOf(PRIVACY_POLICY, "en")).toContain("Messages in that channel older than this rule may quote these IDs");
  });

  it("policy_discordLogMention_statesPerCommandThrottle", () => {
    expect(flatOf(PRIVACY_POLICY, "fr")).toContain("une mention sans identifiant, une par commande toutes les dix minutes");
    expect(flatOf(PRIVACY_POLICY, "en")).toContain("a mention without the ID, one per command every ten minutes");
  });

  it("register_t08_hasAbusePreventionSubPurpose", () => {
    expect((t08Fr?.subPurposes ?? []).join(" ")).toContain("Limitation des abus");
    expect((t08En?.subPurposes ?? []).join(" ")).toContain("Abuse prevention");
  });

  it("register_t08_retentionOfRefusedAccountId_oneMinute", () => {
    expect((t08Fr?.retention ?? []).join(" ")).toContain("identifiant d'un compte refusé (limite des lignes du journal) : en mémoire seulement, une minute");
    expect((t08En?.retention ?? []).join(" ")).toContain("ID of a refused account (limit on log lines): in memory only, one minute");
  });

  it("changeNotice_olderChannelMessages_mayStillQuoteIds", () => {
    expect((change?.details ?? []).join(" ")).toContain("Les messages du salon antérieurs à ce changement peuvent encore citer ces identifiants");
    expect(changeEn.details.join(" ")).toContain("Channel messages older than this change may still quote these IDs");
  });
});

// PQ-BOT-1, décision D118 (2026-12-07) : /unban réservée au staff BlueGenji.
describe("bot /unban reserved for the association's staff", () => {
  const t08Fr = PROCESSING_ACTIVITIES.find((activity) => activity.ref === "T08");
  const t08En = PROCESSING_ACTIVITIES_EN.find((activity) => activity.ref === "T08");
  const flatOf = (doc: BilingualDoc, lang: "fr" | "en") => JSON.stringify(doc[lang]);
  const change = PRIVACY_CHANGES.find((entry) => entry.id === "2026-12-liste-des-exclusions-du-bot-restreinte");
  const changeEn = PRIVACY_CHANGES_EN["2026-12-liste-des-exclusions-du-bot-restreinte"];

  it("says in the terms, FR and EN, that only the association's staff lifts an exclusion", () => {
    expect(JSON.stringify(TERMS_OF_SERVICE.fr)).toContain("Seul le staff de l'association lève une exclusion, par la commande **/unban** : le titulaire du Bot et la présidence de l'association, depuis tout serveur où le Bot est installé");
    expect(JSON.stringify(TERMS_OF_SERVICE.fr)).toContain("les administrateurs des autres serveurs (ou les titulaires du rôle d'administration du Bot qu'ils désignent) le lui demandent.");
    expect(JSON.stringify(TERMS_OF_SERVICE.en)).toContain("Only the association's staff lifts an exclusion, with the **/unban** command: the Bot's owner and the association's presidency, from any server where the Bot is installed");
    expect(JSON.stringify(TERMS_OF_SERVICE.en)).toContain("the administrators of other servers (or the holders of the Bot administration role they designate) ask it to.");
  });

  it("gives the abuse-prevention limits their legal basis in the policy, the register and the change entry, FR and EN", () => {
    expect(flatOf(PRIVACY_POLICY, "fr")).toContain("La limitation des abus (délai entre deux recherches /scrim et /recrute, quota des envois du staff au nom du Bot, plafond des rappels récurrents, limite des lignes de journal d'un refus) repose elle aussi sur son intérêt légitime");
    expect(flatOf(PRIVACY_POLICY, "en")).toContain("Abuse prevention (delay between two /scrim and /recrute searches, quota on the staff's sends in the Bot's name, cap on recurring reminders, limit on the log lines of a refusal) also rests on its legitimate interest");
    expect(t08Fr?.legalBasis).toContain("la limitation des abus (délai entre deux recherches /scrim et /recrute,");
    expect(t08En?.legalBasis).toContain("abuse prevention (delay between two /scrim and /recrute searches,");
    expect(change?.details?.join(" ")).toContain("Ces limites reposent sur l'intérêt légitime de l'association");
    expect(changeEn?.details?.join(" ")).toContain("These limits rest on the association's legitimate interest");
  });

  it("no longer says in the policy that partner admins lift exclusions", () => {
    for (const lang of ["fr", "en"] as const) {
      expect(flatOf(PRIVACY_POLICY, lang)).not.toMatch(/ils lèvent une exclusion|they lift an exclusion|et levée \(\*\*\/unban\*\*\) par|and lifted \(\*\*\/unban\*\*\) by/);
    }
    expect(flatOf(PRIVACY_POLICY, "fr")).toContain("Ce même staff, et lui seul, lève une exclusion (**/unban**");
    expect(flatOf(PRIVACY_POLICY, "en")).toContain("That same staff, and it alone, lifts an exclusion (**/unban**");
  });

  it("names /unban in T08's recipients and sub-purposes, without partner admins lifting exclusions", () => {
    const recipients = (t08Fr?.recipients ?? []).join(" ");
    expect(recipients).toContain("seuls à lever une exclusion (/unban)");
    expect(recipients).not.toContain("prononcent et lèvent");
    const recipientsEn = (t08En?.recipients ?? []).join(" ");
    expect(recipientsEn).toContain("the only ones to lift an exclusion (/unban)");
    expect(recipientsEn).not.toContain("issue and lift");
    expect((t08Fr?.subPurposes ?? []).join(" ")).toContain("une exclusion n'est levée (/unban), que par le staff");
    expect((t08En?.subPurposes ?? []).join(" ")).toContain("only the association's staff reads the full list of exclusions and lifts an exclusion (/unban)");
  });

  it("states the unban restriction in the privacy change, FR and EN", () => {
    expect(change?.summary).toContain("seul aussi désormais à lever une exclusion (/unban)");
    expect(changeEn.summary).toContain("also the only one to lift an exclusion (/unban)");
    expect((change?.details ?? []).join(" ")).not.toContain("prononcent et lèvent toujours");
    expect(changeEn.details.join(" ")).not.toContain("issue and lift exclusions");
  });

  it("gives T08 a legal basis for abuse prevention, FR and EN", () => {
    expect(t08Fr?.legalBasis).toContain("la limitation des abus (délai entre deux recherches /scrim et /recrute, quota des envois du staff au nom du bot");
    expect(t08En?.legalBasis).toContain("abuse prevention (delay between two /scrim and /recrute searches, quota on the staff's sends in the bot's name");
  });
});

// PQ-BOT-1, revue juridique 1 : l'auteur d'un rappel n'est jamais affiché,
// commandes de serveur seulement, durées en mémoire listées en section 03.
describe("bot PQ-BOT-1 legal review 1", () => {
  const flatOf = (doc: BilingualDoc, lang: "fr" | "en") => JSON.stringify(doc[lang]);
  const change = PRIVACY_CHANGES.find((entry) => entry.id === "2026-12-liste-des-exclusions-du-bot-restreinte");
  const changeEn = PRIVACY_CHANGES_EN["2026-12-liste-des-exclusions-du-bot-restreinte"];
  const t08Fr = PROCESSING_ACTIVITIES.find((activity) => activity.ref === "T08");
  const t08En = PROCESSING_ACTIVITIES_EN.find((activity) => activity.ref === "T08");

  it("reminderChange_frAndEn_doNotClaimAuthorShown", () => {
    const fr = (change?.details ?? []).join(" ");
    const en = changeEn.details.join(" ");
    expect(fr).toContain("l'auteur n'y est pas affiché");
    expect(fr).not.toContain("qui est visé, auteur");
    expect(en).toContain("the author is not shown");
    expect(en).not.toContain("who is targeted, author");
  });

  it("reminderChange_links_includeBotPolicyAndTerms", () => {
    expect(change?.links?.map((link) => link.href)).toEqual(["/rgpd/registre#t08", "/privacy-policy-bot", "/terms-of-service-bot"]);
    expect(changeEn.linkLabels).toEqual(["Read record T08 of the register", "Read the bot's privacy policy", "Read the bot's terms of service"]);
  });

  it("ownerPresidency_terms_policy_t08_saySameServerScope", () => {
    expect(flatOf(TERMS_OF_SERVICE, "fr")).toContain("la présidence de l'association, depuis tout serveur où le Bot est installé");
    expect(flatOf(TERMS_OF_SERVICE, "en")).toContain("the association's presidency, from any server where the Bot is installed");
    expect(flatOf(PRIVACY_POLICY, "fr")).toContain("la présidence de l'association, depuis tout serveur où le Bot est installé");
    expect(flatOf(PRIVACY_POLICY, "en")).toContain("the association's presidency, from any server where the Bot is installed");
    expect((t08Fr?.recipients ?? []).join(" ")).toContain("(depuis tout serveur où le bot est installé)");
    expect((t08En?.recipients ?? []).join(" ")).toContain("(from any server where the bot is installed)");
    for (const doc of [TERMS_OF_SERVICE, PRIVACY_POLICY]) {
      expect(flatOf(doc, "fr")).not.toContain("d'où qu'ils");
      expect(flatOf(doc, "en")).not.toContain("wherever they run");
    }
  });

  it("retention_staffQuotaAndRefusedId_listedInSection03", () => {
    expect(flatOf(PRIVACY_POLICY, "fr")).toContain("**Quota des envois du staff** (identifiant Discord de l'auteur et heure de ses envois et essais d'envoi) : en mémoire seulement, jusqu'à une heure après son dernier envoi ou essai d'envoi,");
    expect(flatOf(PRIVACY_POLICY, "en")).toContain("**Staff sending quota** (the author's Discord ID and the time of their sends and send attempts): in memory only, until one hour after their last send or send attempt,");
    expect(flatOf(PRIVACY_POLICY, "fr")).toContain("**Compte refusé par une commande réservée au staff** : son identifiant Discord est tenu en mémoire une minute");
    expect(flatOf(PRIVACY_POLICY, "en")).toContain("**Account refused by a staff-only command**: its Discord ID is held in memory for one minute");
  });

  it("staffQuota_attemptsKeepTheAuthor_frAndEnEverywhere", () => {
    const changeFr = (change?.details ?? []).join(" ");
    expect(changeFr).toContain("l'heure de ses envois et essais d'envoi, jusqu'à une heure après son dernier envoi ou essai d'envoi");
    expect(changeEn.details.join(" ")).toContain("the time of their sends and send attempts, until one hour after their last send or send attempt");
    expect(flatOf(PRIVACY_POLICY, "fr")).toContain("Il oublie l'auteur une heure après son dernier envoi ou essai d'envoi ;");
    expect(flatOf(PRIVACY_POLICY, "en")).toContain("It forgets the author one hour after their last send or send attempt;");
    expect((t08Fr?.dataCategories ?? []).join(" ")).toContain("heure de ses envois et essais d'envoi, en mémoire seulement");
    expect((t08En?.dataCategories ?? []).join(" ")).toContain("the time of their sends and send attempts, in memory only");
    for (const lang of ["fr", "en"] as const) {
      expect(flatOf(PRIVACY_POLICY, lang)).not.toMatch(/après son dernier envoi(?! ou essai)|after their last send(?! or send attempt)/);
    }
  });

  it("refusedAccount_logLimit_perAccountAndCommand", () => {
    expect(flatOf(PRIVACY_POLICY, "fr")).toContain("qu'une ligne au plus par compte et par commande chaque minute");
    expect(flatOf(PRIVACY_POLICY, "en")).toContain("at most one line per account and command each minute");
    expect(flatOf(PRIVACY_POLICY, "fr")).not.toContain("qu'une ligne par minute");
    expect(flatOf(PRIVACY_POLICY, "en")).not.toContain("one line a minute");
  });

  it("reminderReaders_policySection02_authorNotShown", () => {
    expect(flatOf(PRIVACY_POLICY, "fr")).toContain("réponse visible du seul demandeur ; l'auteur n'y est pas affiché) que par le staff");
    expect(flatOf(PRIVACY_POLICY, "en")).toContain("reply visible only to the person who asked; the author is not shown) only by the staff");
  });

  it("banListChange_ownerPresidencyScope_frAndEn", () => {
    expect((change?.details ?? [])[0]).toContain("la présidence de l'association, depuis tout serveur où le bot est installé, et les administrateurs");
    expect(changeEn.details[0]).toContain("the association's presidency, from any server where the bot is installed, and the administrators");
  });

  it("recipients_reminderReaders_listed", () => {
    expect(flatOf(PRIVACY_POLICY, "fr")).toContain("Le staff du serveur où un rappel d'adhésion a été enregistré, et le titulaire du Bot et la présidence de l'association pour tous les serveurs, qui lisent et suppriment ces rappels");
    expect(flatOf(PRIVACY_POLICY, "en")).toContain("The staff of the server where a membership reminder was recorded, and the Bot's owner and the association's presidency for every server, who read and delete these reminders");
  });
});
