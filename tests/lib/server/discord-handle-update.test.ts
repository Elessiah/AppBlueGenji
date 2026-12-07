import { beforeEach, describe, expect, it, jest } from "@jest/globals";

jest.mock("@/lib/server/database");
jest.mock("@/lib/server/bot-integration");
// `normalizeDiscordHandle` (`users/tag-normalization`) reste la vraie : c'est
// elle qui décide qu'un identifiant numérique n'est pas un pseudo.
jest.mock("@/lib/server/users/account-locale", () => ({
  ...jest.requireActual<typeof import("@/lib/server/users/account-locale")>("@/lib/server/users/account-locale"),
  accountLocaleForDiscordId: jest.fn(async () => null),
}));
jest.mock("@/lib/server/users/discord-challenges", () => ({
  createDiscordLoginChallenge: jest.fn(),
  consumeDiscordLoginChallenge: jest.fn(),
  discardDiscordChallenge: jest.fn(),
}));

import {
  confirmDiscordHandleUpdate,
  startDiscordHandleUpdate,
} from "@/lib/server/discord-verification";
import { getDatabase } from "@/lib/server/database";
import {
  resolveDiscordUser,
  sendDiscordLoginCode,
} from "@/lib/server/bot-integration";
import { resetLocaleColumnMemory } from "@/lib/server/users/account-locale";
import { accountLocaleForDiscordId } from "@/lib/server/users/account-locale";
import {
  consumeDiscordLoginChallenge,
  createDiscordLoginChallenge,
  discardDiscordChallenge,
} from "@/lib/server/users/discord-challenges";
import { fakePool } from "../../helpers/sql-double";

/**
 * « Mettre à jour mon pseudo » — la ligne « Bot Discord ».
 *
 * Les propriétés tenues : on ne déplace jamais une porte (`DISCORD_ID_MISMATCH`),
 * le pseudo écrit est celui du défi, la certification tombe s'il change et reste
 * sinon, la méthode n'est posée que sur un rattachement neuf, et un envoi raté
 * ne laisse pas sa ligne. Voir `docs/features/OAUTH_PROVIDERS.md`.
 */

type UserState = {
  discord_id: string | null;
  discord_pseudo: string | null;
  discord_verified_at: Date | null;
  discord_pseudo_from_discord: number;
  discord_link_method: "OAUTH" | "DM_CODE" | null;
  is_deleted?: boolean;
  /** Langue du compte, lue avec la ligne (absente : relue par l'identifiant Discord). */
  locale?: string;
};

const CERTIFIED_AT = new Date("2026-09-20T12:00:00Z");

/** Rejoue l'`UPDATE` de la confirmation, affectations dans l'ordre de MySQL. */
function fakeDb(
  state: UserState,
  otherAccountHolds: string | null = null,
  duplicate = false,
) {
  const writes: { sql: string; params: unknown[] }[] = [];
  const execute = jest.fn(async (sql: string, params: unknown[] = []) => {
    const q = String(sql).replace(/\s+/g, " ").trim();
    if (
      q.startsWith(
        "SELECT discord_id, discord_pseudo, discord_verified_at, discord_pseudo_from_discord",
      )
    ) {
      return [state.is_deleted ? [] : [{ ...state }]];
    }

    if (
      q.startsWith(
        "UPDATE bg_users SET discord_verified_at = CASE WHEN discord_pseudo <=> ?",
      )
    ) {
      writes.push({ sql: q, params });
      const [tag, method, discordId, pseudo, , guardId] = params as string[];
      // L'index unique de `bg_users.discord_id` : seul juge d'un Discord détenu
      // par un autre compte du site (la demande ne le consulte plus).
      const heldElsewhere =
        otherAccountHolds !== null &&
        state.discord_id === null &&
        discordId === otherAccountHolds;
      if (duplicate || heldElsewhere)
        throw Object.assign(new Error("dup"), {
          code: "ER_DUP_ENTRY",
          errno: 1062,
        });

      const matches =
        !state.is_deleted &&
        (state.discord_id === null || state.discord_id === guardId);
      if (!matches) return [{ affectedRows: 0 }];
      if (state.discord_pseudo !== tag) state.discord_verified_at = null;
      if (state.discord_id === null)
        state.discord_link_method = method as "DM_CODE";
      state.discord_id = state.discord_id ?? discordId;
      state.discord_pseudo = pseudo;
      state.discord_pseudo_from_discord = 1;
      return [{ affectedRows: 1 }];
    }
    throw new Error(`requête inattendue : ${q}`);
  });
  jest.mocked(getDatabase).mockResolvedValue(fakePool({ execute }));
  return { state, writes, execute };
}

const LINKED_BY_CODE: UserState = {
  discord_id: "900000000000000001",
  discord_pseudo: "keryan",
  discord_verified_at: CERTIFIED_AT,
  discord_pseudo_from_discord: 1,
  discord_link_method: "DM_CODE",
};

const GOOGLE_ACCOUNT: UserState = {
  discord_id: null,
  discord_pseudo: null,
  discord_verified_at: null,
  discord_pseudo_from_discord: 0,
  discord_link_method: null,
};

beforeEach(() => {
  resetLocaleColumnMemory();
  jest.clearAllMocks();
  jest.mocked(createDiscordLoginChallenge).mockResolvedValue({
    challengeId: 77,
    challengeToken: "t".repeat(32),
    siteLoginAccountsToday: 0,
    code: "123456",
    expiresAt: new Date("2026-09-20T12:10:00Z"),
  });
  jest.mocked(sendDiscordLoginCode).mockResolvedValue(undefined);
  jest.mocked(discardDiscordChallenge).mockResolvedValue(undefined);
});

/** Jeton du défi rendu à la demande — et seul moyen de le désigner ensuite. */
const CHALLENGE = "t".repeat(32);

describe("startDiscordHandleUpdate", () => {
  it("envoie un code au compte Discord déjà rattaché, pour le pseudo saisi", async () => {
    fakeDb({ ...LINKED_BY_CODE });
    jest.mocked(resolveDiscordUser).mockResolvedValue("900000000000000001");
    jest.mocked(accountLocaleForDiscordId).mockResolvedValueOnce("en");

    const result = await startDiscordHandleUpdate(7, "  keryan_neuf ");

    expect(result).toEqual({
      status: "CODE_SENT",
      challenge: CHALLENGE,
      expiresAt: "2026-09-20T12:10:00.000Z",
    });
    expect(result).not.toHaveProperty("discordId");
    expect(createDiscordLoginChallenge).toHaveBeenCalledWith(
      "900000000000000001",
      "keryan_neuf",
      "handle",
      "7:handle-update",
    );
    // Dans la langue du compte qui porte ce Discord — ici le sien.
    expect(accountLocaleForDiscordId).toHaveBeenCalledWith("900000000000000001");
    expect(sendDiscordLoginCode).toHaveBeenCalledWith(
      "900000000000000001",
      "123456",
      "en",
      "handle",
    );
  });

  it("startDiscordHandleUpdate_ownDiscordWithRowLocale_usesRowLocaleWithoutLookup", async () => {
    fakeDb({ ...LINKED_BY_CODE, locale: "en" });
    jest.mocked(resolveDiscordUser).mockResolvedValue("900000000000000001");

    await startDiscordHandleUpdate(7, "keryan_neuf");

    // Destinataire = ce compte : sa langue vient de la ligne déjà lue.
    expect(accountLocaleForDiscordId).not.toHaveBeenCalled();
    expect(sendDiscordLoginCode).toHaveBeenCalledWith("900000000000000001", "123456", "en", "handle");
  });

  it("startDiscordHandleUpdate_localeColumnMissing_codeStillSent", async () => {
    const { execute: inner } = fakeDb({ ...LINKED_BY_CODE });
    const execute = jest.fn(async (sql: string, params: unknown[] = []) => {
      if (/discord_pseudo_from_discord, locale/.test(sql)) {
        throw Object.assign(new Error("Unknown column 'locale'"), { code: "ER_BAD_FIELD_ERROR" });
      }
      return inner(sql, params);
    });
    jest.mocked(getDatabase).mockResolvedValue(fakePool({ execute }));
    jest.mocked(resolveDiscordUser).mockResolvedValue("900000000000000001");
    jest.mocked(accountLocaleForDiscordId).mockResolvedValueOnce("en");

    await startDiscordHandleUpdate(7, "keryan_neuf");

    // Sans la colonne, la ligne est relue sans elle ; la langue vient de la lecture par Discord.
    expect(execute.mock.calls.map(([sql]) => sql.includes(", locale"))).toEqual([true, false]);
    expect(sendDiscordLoginCode).toHaveBeenCalledWith("900000000000000001", "123456", "en", "handle");
  });

  it("startDiscordHandleUpdate_noLinkedDiscord_looksUpRecipientLocale", async () => {
    fakeDb({ ...GOOGLE_ACCOUNT, locale: "en" });
    jest.mocked(resolveDiscordUser).mockResolvedValue("900000000000000002");
    jest.mocked(accountLocaleForDiscordId).mockResolvedValueOnce(null);

    await startDiscordHandleUpdate(7, "quelquun");

    // Le tag saisi n'est pas prouvé : la langue est celle du compte qui porte ce Discord, pas du demandeur.
    expect(accountLocaleForDiscordId).toHaveBeenCalledWith("900000000000000002");
    expect(sendDiscordLoginCode).toHaveBeenCalledWith("900000000000000002", "123456", null, "handle");
  });

  it("refuse un pseudo qui résout vers un autre compte Discord, sans rien envoyer", async () => {
    fakeDb({ ...LINKED_BY_CODE });
    jest.mocked(resolveDiscordUser).mockResolvedValue("900000000000000099");

    await expect(startDiscordHandleUpdate(7, "quelquun")).rejects.toThrow(
      "DISCORD_ID_MISMATCH",
    );
    expect(createDiscordLoginChallenge).not.toHaveBeenCalled();
    expect(sendDiscordLoginCode).not.toHaveBeenCalled();
  });

  it("refuse un identifiant numérique : ce n'est pas un pseudo", async () => {
    fakeDb({ ...LINKED_BY_CODE });
    await expect(
      startDiscordHandleUpdate(7, "900000000000000001"),
    ).rejects.toThrow("INVALID_DISCORD_HANDLE");
    expect(resolveDiscordUser).not.toHaveBeenCalled();
  });

  it("sans Discord rattaché, ne dit pas si un autre compte détient ce Discord", async () => {
    // La demande n'est pas un oracle : le refus ne vient qu'à la confirmation,
    // par l'index unique, à qui détient le code.
    fakeDb({ ...GOOGLE_ACCOUNT }, "900000000000000002");
    jest.mocked(resolveDiscordUser).mockResolvedValue("900000000000000002");
    const held = await startDiscordHandleUpdate(7, "keryan");

    fakeDb({ ...GOOGLE_ACCOUNT });
    const free = await startDiscordHandleUpdate(7, "keryan");

    expect(held).toEqual(free);
    expect(sendDiscordLoginCode).toHaveBeenCalledTimes(2);
  });

  it("appelle le garde d'avant-envoi et laisse son refus remonter", async () => {
    fakeDb({ ...LINKED_BY_CODE });
    jest.mocked(resolveDiscordUser).mockResolvedValue("900000000000000001");
    const guard = jest.fn((_discordId: string): void => {
      throw new Error("TOO_MANY_CODE_REQUESTS");
    });

    await expect(startDiscordHandleUpdate(7, "keryan", guard)).rejects.toThrow(
      "TOO_MANY_CODE_REQUESTS",
    );
    expect(guard).toHaveBeenCalledWith("900000000000000001");
    expect(createDiscordLoginChallenge).not.toHaveBeenCalled();
  });

  it("efface le défi quand l'envoi échoue", async () => {
    fakeDb({ ...LINKED_BY_CODE });
    jest.mocked(resolveDiscordUser).mockResolvedValue("900000000000000001");
    jest
      .mocked(sendDiscordLoginCode)
      .mockRejectedValue(new Error("DISCORD_DM_FAILED"));

    await expect(startDiscordHandleUpdate(7, "keryan")).rejects.toThrow(
      "DISCORD_DM_FAILED",
    );
    expect(discardDiscordChallenge).toHaveBeenCalledWith(77);
  });

  it("dit qu'un compte supprimé est introuvable", async () => {
    fakeDb({ ...LINKED_BY_CODE, is_deleted: true });
    await expect(startDiscordHandleUpdate(7, "keryan")).rejects.toThrow(
      "PROFILE_NOT_FOUND",
    );
  });
});

describe("confirmDiscordHandleUpdate", () => {
  it("écrit le pseudo du défi, « donné par Discord », et défait la certification s'il change", async () => {
    const db = fakeDb({ ...LINKED_BY_CODE, discord_pseudo_from_discord: 0 });
    jest
      .mocked(consumeDiscordLoginChallenge)
      .mockResolvedValue({ handle: "keryan_neuf", discordId: "900000000000000001" });

    const result = await confirmDiscordHandleUpdate(
      7,
      CHALLENGE,
      "123456",
    );

    expect(result).toEqual({ tag: "keryan_neuf" });
    expect(db.state.discord_pseudo).toBe("keryan_neuf");
    expect(db.state.discord_pseudo_from_discord).toBe(1);
    expect(db.state.discord_verified_at).toBeNull();
  });

  it("garde la certification quand le pseudo ne change pas", async () => {
    const db = fakeDb({ ...LINKED_BY_CODE });
    jest
      .mocked(consumeDiscordLoginChallenge)
      .mockResolvedValue({ handle: "keryan", discordId: "900000000000000001" });

    await confirmDiscordHandleUpdate(7, CHALLENGE, "123456");

    expect(db.state.discord_verified_at).toEqual(CERTIFIED_AT);
  });

  it("ne réécrit pas la méthode d'un rattachement existant : `OAUTH` ne redescend jamais", async () => {
    const db = fakeDb({ ...LINKED_BY_CODE, discord_link_method: "OAUTH" });
    jest
      .mocked(consumeDiscordLoginChallenge)
      .mockResolvedValue({ handle: "keryan", discordId: "900000000000000001" });

    await confirmDiscordHandleUpdate(7, CHALLENGE, "123456");

    expect(db.state.discord_link_method).toBe("OAUTH");
  });

  it("rattache par code un compte sans Discord", async () => {
    const db = fakeDb({ ...GOOGLE_ACCOUNT });
    jest
      .mocked(consumeDiscordLoginChallenge)
      .mockResolvedValue({ handle: "keryan", discordId: "900000000000000002" });

    await confirmDiscordHandleUpdate(7, CHALLENGE, "123456");

    expect(db.state.discord_id).toBe("900000000000000002");
    expect(db.state.discord_link_method).toBe("DM_CODE");
    expect(db.state.discord_verified_at).toBeNull();
  });

  it("refuse un défi portant un autre compte Discord que celui rattaché, sans rien écrire", async () => {
    const db = fakeDb({ ...LINKED_BY_CODE });
    jest
      .mocked(consumeDiscordLoginChallenge)
      .mockResolvedValue({ handle: "keryan", discordId: "900000000000000099" });

    await expect(
      confirmDiscordHandleUpdate(7, CHALLENGE, "123456"),
    ).rejects.toThrow("DISCORD_ID_MISMATCH");
    expect(consumeDiscordLoginChallenge).toHaveBeenCalledWith(CHALLENGE, "123456", "handle", "7:handle-update");
    expect(db.writes).toHaveLength(0);
  });


  it("refuse un code faux sans rien écrire", async () => {
    const db = fakeDb({ ...LINKED_BY_CODE });
    jest.mocked(consumeDiscordLoginChallenge).mockResolvedValue(null);

    await expect(
      confirmDiscordHandleUpdate(7, CHALLENGE, "000000"),
    ).rejects.toThrow("CODE_INVALID_OR_EXPIRED");
    expect(db.writes).toHaveLength(0);
  });

  it("refuse un défi sans pseudo (connexion par identifiant numérique)", async () => {
    const db = fakeDb({ ...LINKED_BY_CODE });
    jest.mocked(consumeDiscordLoginChallenge).mockResolvedValue({ handle: null, discordId: "900000000000000001" });

    await expect(
      confirmDiscordHandleUpdate(7, CHALLENGE, "123456"),
    ).rejects.toThrow("INVALID_DISCORD_HANDLE");
    expect(db.writes).toHaveLength(0);
  });

  it("l'écriture porte elle-même la garde : un rattachement changé entre-temps fait refuser", async () => {
    const db = fakeDb({ ...GOOGLE_ACCOUNT });
    jest.mocked(consumeDiscordLoginChallenge).mockImplementation(async () => {
      // Pendant l'`await`, un autre Discord a été rattaché au compte.
      db.state.discord_id = "900000000000000099";
      return { handle: "keryan", discordId: "900000000000000002" };
    });

    await expect(
      confirmDiscordHandleUpdate(7, CHALLENGE, "123456"),
    ).rejects.toThrow("DISCORD_ID_MISMATCH");
    expect(db.state.discord_pseudo).toBeNull();
  });

  it("traduit la course sur l'index unique en `DISCORD_ALREADY_LINKED`", async () => {
    fakeDb({ ...GOOGLE_ACCOUNT }, null, true);
    jest
      .mocked(consumeDiscordLoginChallenge)
      .mockResolvedValue({ handle: "keryan", discordId: "900000000000000002" });

    await expect(
      confirmDiscordHandleUpdate(7, CHALLENGE, "123456"),
    ).rejects.toThrow("DISCORD_ALREADY_LINKED");
  });
});
