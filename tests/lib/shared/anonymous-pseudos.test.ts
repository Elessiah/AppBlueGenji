import { describe, expect, it, jest } from "@jest/globals";
import {
  ANONYMOUS_PSEUDOS,
  ANONYMOUS_SUFFIX_LENGTH,
  anonymousPseudoSuffix,
  cryptoUniformIndex,
  isLegacyDeletedPseudo,
  pickAnonymousPseudo,
  SUFFIXED_ANONYMOUS_PSEUDO,
} from "@/lib/shared/anonymous-pseudos";
import { PSEUDO_MAX_LENGTH, pseudoLength } from "@/lib/shared/pseudo";

/**
 * Les pseudos d'emprunt d'un compte supprimé : un nom tiré d'une liste suivi
 * d'un suffixe aléatoire (D99), libre au moment du tirage, et qui tient dans
 * la colonne.
 */

/** Un aléa figé, pour que le tirage se lise dans le test. */
const fixed = (value: number) => () => value;

describe("ANONYMOUS_PSEUDOS — la liste", () => {
  it("compte les mille pseudos de la liste d'origine", () => {
    expect(ANONYMOUS_PSEUDOS).toHaveLength(1000);
    expect(ANONYMOUS_PSEUDOS[0]).toBe("AlphaFX");
  });

  it("n'a aucun doublon, même sans casse — la colonne est unique sans casse", () => {
    const lower = ANONYMOUS_PSEUDOS.map((pseudo) => pseudo.toLowerCase());
    expect(new Set(lower).size).toBe(ANONYMOUS_PSEUDOS.length);
  });

  it("ne contient que des pseudos que la colonne accepte, suffixe compris", () => {
    for (const pseudo of ANONYMOUS_PSEUDOS) {
      expect(pseudo).toMatch(/^\w+$/);
      // La marge garde la place du suffixe aléatoire « -xxxxxx ».
      expect(pseudoLength(pseudo) + 7).toBeLessThanOrEqual(PSEUDO_MAX_LENGTH);
    }
  });

  it("ne ressemble jamais à l'ancien pseudo de compte supprimé", () => {
    expect(ANONYMOUS_PSEUDOS.some(isLegacyDeletedPseudo)).toBe(false);
  });
});

describe("pickAnonymousPseudo", () => {
  it("pickAnonymousPseudo_freshDraw_returnsListNameDashTenBase36", () => {
    expect(pickAnonymousPseudo(fixed(0))).toBe("AlphaFX-0000000000");
    expect(pickAnonymousPseudo(fixed(0.9999))).toBe(`${ANONYMOUS_PSEUDOS[999]}-zzzzzzzzzz`);
  });

  it("pickAnonymousPseudo_randomReturnsOne_keepsUpperBound", () => {
    expect(pickAnonymousPseudo(fixed(1))).toBe(`${ANONYMOUS_PSEUDOS[999]}-zzzzzzzzzz`);
  });

  it("pickAnonymousPseudo_sequenceRandom_nameFromFirstDrawSuffixFromNextTen", () => {
    const values = [0.5, 0, 1 / 36, 2 / 36, 10 / 36, 35 / 36, 0, 0, 0, 0, 3 / 36];
    let index = 0;

    expect(pickAnonymousPseudo(() => values[index++])).toBe(`${ANONYMOUS_PSEUDOS[500]}-012az00003`);
    expect(index).toBe(11);
  });

  it("pickAnonymousPseudo_defaultRandom_matchesSuffixedPatternAndFitsColumn", () => {
    const picked = pickAnonymousPseudo();

    expect(picked).toMatch(SUFFIXED_ANONYMOUS_PSEUDO);
    expect(ANONYMOUS_PSEUDOS).toContain(picked.slice(0, -(ANONYMOUS_SUFFIX_LENGTH + 1)));
    expect(pseudoLength(picked)).toBeLessThanOrEqual(PSEUDO_MAX_LENGTH);
  });

  it("pickAnonymousPseudo_longestListName_fitsColumn", () => {
    const longest = Math.max(...ANONYMOUS_PSEUDOS.map(pseudoLength));

    expect(longest + 1 + ANONYMOUS_SUFFIX_LENGTH).toBeLessThanOrEqual(PSEUDO_MAX_LENGTH);
  });

  it("pickAnonymousPseudo_defaultRandom_twoDrawsDiffer", () => {
    expect(pickAnonymousPseudo()).not.toBe(pickAnonymousPseudo());
  });
});

describe("anonymousPseudoSuffix", () => {
  it("anonymousPseudoSuffix_defaultRandom_returnsTenBase36Chars", () => {
    // Audit PQ m15 : dix caractères (≈ 52 bits), six jusque-là (≈ 31 bits).
    expect(anonymousPseudoSuffix()).toMatch(/^[0-9a-z]{10}$/);
  });

  it("anonymousPseudoSuffix_fixedRandom_mapsToAlphabet", () => {
    expect(anonymousPseudoSuffix(fixed(10 / 36))).toBe("aaaaaaaaaa");
  });
});

describe("cryptoUniformIndex", () => {
  it("cryptoUniformIndex_length36_staysInRange", () => {
    const value = cryptoUniformIndex(36);

    expect(Number.isInteger(value)).toBe(true);
    expect(value).toBeGreaterThanOrEqual(0);
    expect(value).toBeLessThan(36);
  });

  it("cryptoUniformIndex_drawAboveLastFullMultiple_rejectsAndRedraws", () => {
    // 2^32 - 1 tombe dans la queue incomplète (2^32 mod 36 = 4) : il serait
    // biaisé, le tirage suivant est pris.
    const draws = [0xffff_ffff, 37];
    const spy = jest.spyOn(globalThis.crypto, "getRandomValues").mockImplementation(<T extends ArrayBufferView | null>(array: T): T => {
      (array as unknown as Uint32Array)[0] = draws.shift() ?? 0;
      return array;
    });

    expect(cryptoUniformIndex(36)).toBe(1);
    expect(spy).toHaveBeenCalledTimes(2);
    spy.mockRestore();
  });
});

describe("SUFFIXED_ANONYMOUS_PSEUDO", () => {
  it.each<[string, boolean]>([
    ["AlphaFX-7f3k2q", true],
    ["AlphaFX-7f3k2q9x1m", true],
    ["AlphaFX-7f3k2q9x1", false],
    ["AlphaFX-7f3k2q9x1mz", false],
    ["AlphaFX", false],
    ["AlphaFX-7f3k2", false],
    ["AlphaFX10001", false],
    ["AlphaFX-7F3K2Q", false],
    ["AlphaFX4821-ki0g96", true],
  ])("%s → %s", (pseudo, expected) => {
    expect(SUFFIXED_ANONYMOUS_PSEUDO.test(pseudo)).toBe(expected);
  });
});

describe("isLegacyDeletedPseudo", () => {
  it.each<[string, boolean]>([
    ["compte_supprime_412", true],
    ["compte_supprime_1", true],
    ["compte_supprime_", false],
    ["compte_supprime_12a", false],
    ["Xcompte_supprime_12", false],
    ["AlphaFX", false],
  ])("%s → %s", (pseudo, expected) => {
    expect(isLegacyDeletedPseudo(pseudo)).toBe(expected);
  });
});
