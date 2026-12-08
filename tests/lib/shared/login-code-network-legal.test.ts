import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "@jest/globals";
import {
  LOGIN_CODE_TARGET_WINDOW_HOURS,
  MAX_LOGIN_CODE_RESENDS_PER_REQUEST,
  MAX_LOGIN_CODE_TARGETS_PER_NETWORK,
} from "@/lib/shared/discord-code";
import { LOGIN_CODE_TARGET_WINDOW_MS, MAX_RESENDS_PER_PLACE } from "@/lib/server/users/login-code-network-targets";
import { PRIVACY_CHANGES } from "@/lib/shared/privacy-changes";
import { PRIVACY_CHANGES_EN } from "@/lib/shared/privacy-changes-en";
import { PROCESSING_ACTIVITIES, PROCESSING_ACTIVITIES_EN, REGISTER_UPDATED_AT } from "@/lib/shared/processing-register";
import { MAX_SITE_DISCORD_LOGIN_ACCOUNTS_PER_DAY } from "@/lib/server/users/discord-challenges";
import { PRIVACY_POLICY } from "@/lib/shared/bot-legal-content";
import { BOT_LOGIN_CODES_PER_RECIPIENT } from "@/lib/shared/discord-code";
import { PUSH_TOPICS } from "@/lib/shared/push-notifications";
import frPush from "@/messages/fr/push.json";
import enPush from "@/messages/en/push.json";

/**
 * Part de demandes de code par réseau (demande de code Discord, PQ-1) : la durée
 * de garde annoncée est celle du code, et le changement est déclaré.
 */
const ENTRY_ID = "2026-12-code-discord-part-par-reseau";
const entryFr = PRIVACY_CHANGES.find((change) => change.id === ENTRY_ID);

describe("part de demandes de code par réseau — textes légaux", () => {
  it("windowConstant_matchesServerWindow", () => {
    expect(LOGIN_CODE_TARGET_WINDOW_MS).toBe(LOGIN_CODE_TARGET_WINDOW_HOURS * 60 * 60_000);
  });

  it("privacyChange_networkShare_followedByPq2AndDated", () => {
    // Suivie de l'entrée de PQ-2 (empreintes, sel et plafonds), un jour plus tard.
    expect(PRIVACY_CHANGES.at(-2)?.id).toBe(ENTRY_ID);
    expect(entryFr?.publishedAt).toBe("2026-12-09");
    expect(REGISTER_UPDATED_AT >= "2026-12-09").toBe(true);
    expect(entryFr).not.toHaveProperty("audience");
  });

  it("privacyChange_networkShare_frenchStatesWhatAndHowLong", () => {
    expect(entryFr?.summary).toContain(`${MAX_LOGIN_CODE_TARGETS_PER_NETWORK} le nombre de demandes de code qu'un même réseau peut faire partir`);
    expect(entryFr?.details.join(" ")).toContain(`${LOGIN_CODE_TARGET_WINDOW_HOURS} heures au plus après la première demande`);
    expect(entryFr?.details.join(" ")).toContain("en mémoire seulement");
    expect(entryFr?.details.join(" ")).toContain("préfixe /56 en IPv6");
    expect(entryFr?.details.join(" ")).toContain("HMAC-SHA-256");
    expect(entryFr?.details.join(" ")).toContain("jeton de défi rendu");
    expect(entryFr?.details.join(" ")).not.toContain("qui ne changent pas");
  });

  it("privacyChange_networkShare_englishStatesWhatAndHowLong", () => {
    const entryEn = PRIVACY_CHANGES_EN[ENTRY_ID];

    expect(entryEn?.summary).toContain(`${MAX_LOGIN_CODE_TARGETS_PER_NETWORK} the number of code requests a single network can send`);
    expect(entryEn?.details.join(" ")).toContain(`${LOGIN_CODE_TARGET_WINDOW_HOURS} hours at most after the first request`);
    expect(entryEn?.details.join(" ")).toContain("/56 prefix in IPv6");
    expect(entryEn?.details.join(" ")).toContain("HMAC-SHA-256");
    expect(entryEn?.details.join(" ")).toContain("challenge token returned");
  });

  it("resendConstant_matchesServerMaxResendsPerPlace", () => {
    expect(MAX_RESENDS_PER_PLACE).toBe(MAX_LOGIN_CODE_RESENDS_PER_REQUEST);
  });

  it("privacyChange_networkShare_citesResendLimitFrEn", () => {
    expect(entryFr?.summary).toContain(`${MAX_LOGIN_CODE_RESENDS_PER_REQUEST} fois au plus par demande, ne compte pas`);
    expect(PRIVACY_CHANGES_EN[ENTRY_ID]?.summary).toContain(`at most ${MAX_LOGIN_CODE_RESENDS_PER_REQUEST} times per request, does not count`);
  });

  it("register_T02_citesResendLimitFrEn", () => {
    const fr = JSON.stringify(PROCESSING_ACTIVITIES.find((activity) => activity.ref === "T02"));
    const en = JSON.stringify(PROCESSING_ACTIVITIES_EN.find((activity) => activity.ref === "T02"));

    expect(fr).toContain(`${MAX_LOGIN_CODE_RESENDS_PER_REQUEST} fois au plus par demande`);
    expect(en).toContain(`at most ${MAX_LOGIN_CODE_RESENDS_PER_REQUEST} times per request`);
  });

  it("networkShare_dailyWindowsTimesCap_belowSiteCap", () => {
    // Un jour glissant touche au plus 24 / H + 1 fenêtres (la fin de l'une
    // et les suivantes entières) : un seul réseau reste sous le plafond du site.
    expect((24 / LOGIN_CODE_TARGET_WINDOW_HOURS + 1) * MAX_LOGIN_CODE_TARGETS_PER_NETWORK).toBeLessThan(
      MAX_SITE_DISCORD_LOGIN_ACCOUNTS_PER_DAY,
    );
  });

  const registerFr = (ref: string) => JSON.stringify(PROCESSING_ACTIVITIES.find((activity) => activity.ref === ref));
  const registerEn = (ref: string) => JSON.stringify(PROCESSING_ACTIVITIES_EN.find((activity) => activity.ref === ref));

  it("register_T02_capExceptionNamesNumericIdFrEn", () => {
    expect(registerFr("T02")).toContain("un compte du serveur, ou un identifiant Discord numérique saisi tel quel");
    expect(registerEn("T02")).toContain("an account on the server, or a numeric Discord ID entered as is");
    expect(registerFr("T02")).not.toContain("forcément");
  });

  it("rgpd_oauthCookie_listsPkceVerifierFrEn", () => {
    const fr = readFileSync(join(process.cwd(), "app/rgpd/page.tsx"), "utf8");
    const en = readFileSync(join(process.cwd(), "app/rgpd/RgpdEn.tsx"), "utf8");

    expect(fr).toContain("pour Google et Discord un vérificateur PKCE aléatoire à usage unique");
    expect(en).toContain("for Google and Discord a single-use random PKCE verifier");
  });

  it("register_T02_uniformReplyQualifiedAtSiteCapFrEn", () => {
    expect(registerFr("T02")).toContain("sauf au plafond journalier du site");
    expect(registerEn("T02")).toContain("except at the site's daily cap");
  });

  it("register_T17_dataCategoriesDeclareNetworkAndDigestsFrEn", () => {
    const fr = JSON.stringify(PROCESSING_ACTIVITIES.find((activity) => activity.ref === "T17")?.dataCategories);
    const en = JSON.stringify(PROCESSING_ACTIVITIES_EN.find((activity) => activity.ref === "T17")?.dataCategories);

    expect(fr).toContain("préfixe /56 en IPv6");
    expect(fr).toContain("empreinte du tag ou identifiant Discord demandé");
    expect(en).toContain("/56 prefix in IPv6");
    expect(en).toContain("digest of the Discord tag or ID requested");
  });

  it("register_T12_listsLoginCodeAlertsFrEn", () => {
    expect(registerFr("T12")).toContain("alertes de volume des codes de connexion Discord");
    expect(registerEn("T12")).toContain("Discord login code volume alerts");
  });

  it("privacyChange_networkShare_declaresCodeHardeningAndBotQuotaFrEn", () => {
    const fr = entryFr?.details.join(" ") ?? "";
    const en = PRIVACY_CHANGES_EN[ENTRY_ID]?.details.join(" ") ?? "";

    expect(fr).toContain("huit caractères");
    expect(fr).toContain("HMAC-SHA-256 sous un secret du serveur");
    expect(fr).toContain(`ne fait pas partir plus de ${BOT_LOGIN_CODES_PER_RECIPIENT} codes par quart d'heure`);
    expect(fr).toContain("vérificateur, aléatoire et à usage unique, est gardé le temps de la connexion dans le cookie __Host-bg_oauth");
    expect(en).toContain("eight characters");
    expect(en).toContain("HMAC-SHA-256 digest of it under a server secret");
    expect(en).toContain(`no more than ${BOT_LOGIN_CODES_PER_RECIPIENT} codes per quarter of an hour`);
    expect(en).toContain("single-use random verifier is kept for the duration of the login in the __Host-bg_oauth cookie");
  });

  it("privacyChange_networkShare_linksBotPolicyWithEnglishLabel", () => {
    expect(entryFr?.links?.map((link) => link.href)).toEqual(["/rgpd/registre#t02", "/privacy-policy-bot"]);
    expect(PRIVACY_CHANGES_EN[ENTRY_ID]?.linkLabels).toHaveLength(2);
  });

  it("botPolicy_declaresCodeQuotaRetentionFrEn", () => {
    const fr = JSON.stringify(PRIVACY_POLICY.fr);
    const en = JSON.stringify(PRIVACY_POLICY.en);

    expect(BOT_LOGIN_CODES_PER_RECIPIENT).toBe(10);
    expect(fr).toContain(`pas plus de ${BOT_LOGIN_CODES_PER_RECIPIENT} codes par quart d'heure`);
    expect(fr).toContain("**Quota des codes**");
    expect(en).toContain(`no more than ${BOT_LOGIN_CODES_PER_RECIPIENT} codes per quarter of an hour`);
    expect(en).toContain("**Code quota**");
  });

  it("pushTopic_loginCodeAlert_describesAccountsNotRequests", () => {
    expect(PUSH_TOPICS.LOGIN_CODE_ALERT.description).toContain("nombre de comptes");
    expect(frPush.topics.LOGIN_CODE_ALERT.description).toContain("nombre de comptes");
    expect(enPush.topics.LOGIN_CODE_ALERT.description).toContain("number of accounts");
  });

  it("rgpd_networkShareCap_statesItsWindowFrEn", () => {
    const fr = readFileSync(join(process.cwd(), "app/rgpd/page.tsx"), "utf8");
    const en = readFileSync(join(process.cwd(), "app/rgpd/RgpdEn.tsx"), "utf8");

    expect(fr).toContain("plus par période de {LOGIN_CODE_TARGET_WINDOW_HOURS} heures");
    expect(en).toContain("requests every {LOGIN_CODE_TARGET_WINDOW_HOURS} hours");
  });

  it("register_T08_declaresBotCodeQuotaFrEn", () => {
    expect(registerFr("T08")).toContain("Quota des codes : en mémoire seulement, jusqu'à quinze minutes après le dernier envoi");
    expect(registerEn("T08")).toContain("Code quota: in memory only, until fifteen minutes after the last send");
    expect(registerFr("T08")).toContain("quota des codes envoyés à un même compte Discord");
  });
});
