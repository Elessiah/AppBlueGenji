import { afterEach, describe, expect, it, jest } from "@jest/globals";
import {
  LOGIN_CODE_PEPPER_NOT_CONFIGURED,
  auditSecrets,
  deriveSubKey,
  loginCodePepper,
  reportSecretsAtBoot,
} from "@/lib/server/secrets";

const LONG_A = "a".repeat(64);
const LONG_B = "b".repeat(64);
const LONG_C = "c".repeat(64);
const LONG_D = "d".repeat(64);

const env = (values: Record<string, string>) => values as unknown as NodeJS.ProcessEnv;

afterEach(() => {
  jest.restoreAllMocks();
});

describe("deriveSubKey", () => {
  it("deriveSubKey_sameInputs_returnsStable32Bytes", () => {
    const key = deriveSubKey("sel", "usage:v1");

    expect(key).toHaveLength(32);
    expect(key.equals(deriveSubKey("sel", "usage:v1"))).toBe(true);
  });

  it("deriveSubKey_differentLabels_returnsDistinctKeys", () => {
    expect(deriveSubKey("sel", "usage:v1").equals(deriveSubKey("sel", "autre:v1"))).toBe(false);
  });
});

describe("loginCodePepper", () => {
  it("loginCodePepper_longValue_returnsTrimmedValue", () => {
    expect(loginCodePepper(env({ NODE_ENV: "production", LOGIN_CODE_PEPPER: ` ${LONG_A} ` }))).toBe(LONG_A);
  });

  it("loginCodePepper_shortInProduction_throwsNotConfigured", () => {
    expect(() => loginCodePepper(env({ NODE_ENV: "production", LOGIN_CODE_PEPPER: "court" }))).toThrow(
      LOGIN_CODE_PEPPER_NOT_CONFIGURED,
    );
  });

  it("loginCodePepper_missingInDev_returnsDevFallback", () => {
    expect(loginCodePepper(env({ NODE_ENV: "development" }))).toBe("bg-dev-login-code-pepper-not-for-production");
  });
});

describe("auditSecrets", () => {
  const complete = {
    LOGIN_CODE_PEPPER: LONG_A,
    VISIT_HASH_SALT: LONG_B,
    BOT_INTERNAL_TOKEN: LONG_C,
    SITE_INTERNAL_TOKEN: LONG_D,
  };

  it("auditSecrets_allLongAndDistinct_returnsEmpty", () => {
    expect(auditSecrets(env({ NODE_ENV: "production", ...complete }))).toEqual([]);
  });

  it("auditSecrets_missingInProduction_reportsMissing", () => {
    const { VISIT_HASH_SALT: _salt, ...rest } = complete;

    expect(auditSecrets(env({ NODE_ENV: "production", ...rest }))).toEqual([{ variable: "VISIT_HASH_SALT", problem: "missing" }]);
  });

  it("auditSecrets_missingInDev_reportsNothing", () => {
    expect(auditSecrets(env({ NODE_ENV: "development" }))).toEqual([]);
  });

  it("auditSecrets_shortSecret_reportsShort", () => {
    expect(auditSecrets(env({ NODE_ENV: "production", ...complete, SITE_INTERNAL_TOKEN: "s".repeat(63) }))).toEqual([
      { variable: "SITE_INTERNAL_TOKEN", problem: "short" },
    ]);
  });

  it("auditSecrets_sameValueTwice_reportsReusedOnSecond", () => {
    // Le cas visé : `VISIT_HASH_SALT` recopié de `BOT_INTERNAL_TOKEN`, ou l'inverse.
    expect(auditSecrets(env({ NODE_ENV: "production", ...complete, BOT_INTERNAL_TOKEN: LONG_B }))).toEqual([
      { variable: "BOT_INTERNAL_TOKEN", problem: "reused" },
    ]);
  });
});

describe("reportSecretsAtBoot", () => {
  it("reportSecretsAtBoot_production_logsWithConsoleError", () => {
    const error = jest.spyOn(console, "error").mockImplementation(() => undefined);

    reportSecretsAtBoot(env({ NODE_ENV: "production" }));

    expect(error).toHaveBeenCalledTimes(4);
    expect(error).toHaveBeenCalledWith(expect.stringContaining("[secrets] LOGIN_CODE_PEPPER absente"));
  });

  it("reportSecretsAtBoot_dev_logsWithConsoleWarn", () => {
    const warn = jest.spyOn(console, "warn").mockImplementation(() => undefined);

    reportSecretsAtBoot(env({ NODE_ENV: "development", SITE_INTERNAL_TOKEN: "court" }));

    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("[secrets] SITE_INTERNAL_TOKEN plus courte que 64"));
  });
});
