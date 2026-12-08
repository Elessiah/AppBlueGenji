import { describe, expect, it } from "@jest/globals";
import { normalizeDiscordCode } from "@/lib/shared/discord-code";

describe("normalizeDiscordCode", () => {
  it("normalizeDiscordCode_canonicalCode_returnsSame", () => {
    expect(normalizeDiscordCode("7K3QX9MD")).toBe("7K3QX9MD");
  });

  it("normalizeDiscordCode_lowercaseSpacesDashes_returnsCanonical", () => {
    expect(normalizeDiscordCode(" 7k3q-x9md ")).toBe("7K3QX9MD");
  });

  it("normalizeDiscordCode_crockfordLookalikes_mapsOto0AndIlTo1", () => {
    // Ces lettres ne sont jamais tirées : la saisie les lit comme le chiffre voisin.
    expect(normalizeDiscordCode("OIL7K3QX")).toBe("0117K3QX");
  });

  it("normalizeDiscordCode_letterU_returnsNull", () => {
    expect(normalizeDiscordCode("7K3QX9MU")).toBeNull();
  });

  it("normalizeDiscordCode_legacySixDigits_returnsNull", () => {
    expect(normalizeDiscordCode("123456")).toBeNull();
  });

  it("normalizeDiscordCode_inputOver16Chars_returnsNull", () => {
    expect(normalizeDiscordCode("7K3QX9MD         ")).toBeNull();
  });

  it("normalizeDiscordCode_nonString_returnsNull", () => {
    expect(normalizeDiscordCode(12345678)).toBeNull();
  });

  it("normalizeDiscordCode_unicodeCaseFoldingLookalikes_returnsNull", () => {
    // `ı` (i sans point) se replie en `I`, donc `1` ; `ſ` en `S` : refusés.
    expect(normalizeDiscordCode("7K3QX9Mı")).toBeNull();
    expect(normalizeDiscordCode("7K3QX9Mſ")).toBeNull();
    expect(normalizeDiscordCode("7K3QX9ßD")).toBeNull();
  });

  it("normalizeDiscordCode_nonBreakingSpaceGrouping_returnsCanonical", () => {
    expect(normalizeDiscordCode("7K3Q\u00A0X9MD")).toBe("7K3QX9MD");
  });
});
