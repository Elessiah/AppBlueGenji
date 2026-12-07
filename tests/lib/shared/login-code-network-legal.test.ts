import { describe, expect, it } from "@jest/globals";
import { LOGIN_CODE_TARGET_WINDOW_HOURS, MAX_LOGIN_CODE_TARGETS_PER_NETWORK } from "@/lib/shared/discord-code";
import { LOGIN_CODE_TARGET_WINDOW_MS } from "@/lib/server/users/login-code-network-targets";
import { PRIVACY_CHANGES } from "@/lib/shared/privacy-changes";
import { PRIVACY_CHANGES_EN } from "@/lib/shared/privacy-changes-en";
import { REGISTER_UPDATED_AT } from "@/lib/shared/processing-register";

/**
 * Part de comptes visés par réseau (demande de code Discord, PQ-1) : la durée
 * de garde annoncée est celle du code, et le changement est déclaré.
 */
const ENTRY_ID = "2026-12-code-discord-part-par-reseau";
const entryFr = PRIVACY_CHANGES.find((change) => change.id === ENTRY_ID);

describe("part de comptes visés par réseau — textes légaux", () => {
  it("windowConstant_matchesServerWindow", () => {
    expect(LOGIN_CODE_TARGET_WINDOW_MS).toBe(LOGIN_CODE_TARGET_WINDOW_HOURS * 60 * 60_000);
  });

  it("privacyChange_networkShare_isLastAndDatedWithRegister", () => {
    expect(PRIVACY_CHANGES.at(-1)?.id).toBe(ENTRY_ID);
    expect(entryFr?.publishedAt).toBe(REGISTER_UPDATED_AT);
    expect(entryFr).not.toHaveProperty("audience");
  });

  it("privacyChange_networkShare_frenchStatesWhatAndHowLong", () => {
    expect(entryFr?.summary).toContain(`${MAX_LOGIN_CODE_TARGETS_PER_NETWORK} le nombre de tags ou identifiants Discord distincts`);
    expect(entryFr?.details.join(" ")).toContain(`${LOGIN_CODE_TARGET_WINDOW_HOURS} heures au plus après la première demande`);
    expect(entryFr?.details.join(" ")).toContain("en mémoire seulement");
    expect(entryFr?.details.join(" ")).toContain("préfixe /56 en IPv6");
    expect(entryFr?.details.join(" ")).toContain("HMAC-SHA-256");
    expect(entryFr?.details.join(" ")).not.toContain("qui ne changent pas");
  });

  it("privacyChange_networkShare_englishStatesWhatAndHowLong", () => {
    const entryEn = PRIVACY_CHANGES_EN[ENTRY_ID];

    expect(entryEn?.summary).toContain(`${MAX_LOGIN_CODE_TARGETS_PER_NETWORK} the number of distinct Discord tags or IDs`);
    expect(entryEn?.details.join(" ")).toContain(`${LOGIN_CODE_TARGET_WINDOW_HOURS} hours at most after the first request`);
    expect(entryEn?.details.join(" ")).toContain("/56 prefix in IPv6");
    expect(entryEn?.details.join(" ")).toContain("HMAC-SHA-256");
  });
});
