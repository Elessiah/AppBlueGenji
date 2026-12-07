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

  it("privacyChange_networkShare_isLastAndDatedWithRegister", () => {
    expect(PRIVACY_CHANGES.at(-1)?.id).toBe(ENTRY_ID);
    expect(entryFr?.publishedAt).toBe(REGISTER_UPDATED_AT);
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
});
