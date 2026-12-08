import { describe, expect, it } from "@jest/globals";
import { DISCORD_CODE_REQUEST_RULE } from "@/lib/server/api-guard";
import { MAX_DISCORD_CODES_PER_DAY } from "@/lib/server/users/discord-challenges";
import { LONG_TOAST_DURATION_MS, TOAST_DURATION_MS } from "@/components/ui/toast";
import frLogin from "@/messages/fr/login.json";
import enLogin from "@/messages/en/login.json";
import { readSource } from "../helpers/read-source";

describe("aide du code de connexion", () => {
  it.each([
    ["fr", frLogin.page.codeHelp],
    ["en", enLogin.page.codeHelp],
  ])("codeHelp_%s_announcesTheRealQuotas", (_lang, text) => {
    expect(text).toContain(`${DISCORD_CODE_REQUEST_RULE.limit} `);
    expect(text).toContain(`${MAX_DISCORD_CODES_PER_DAY} `);
  });

  it("codeSent_bothLanguages_namesTheServerNotTheIdHint", () => {
    expect(frLogin.page.codeSent).toContain("serveur BlueGenji");
    expect(enLogin.page.codeSent).toContain("BlueGenji server");
    expect(frLogin.page.codeSent).not.toContain("ID Discord");
    expect(enLogin.page.codeSent).not.toContain("Discord ID");
  });

  it("inviteAfterRefusal_removed_noDeadKeyNorState", () => {
    expect("inviteAfterRefusal" in frLogin.page).toBe(false);
    expect("inviteAfterRefusal" in enLogin.page).toBe(false);
    expect(readSource("app/connexion/_components/LoginForm.tsx")).not.toContain("inviteAfterRefusal");
    expect(readSource("app/connexion/_lib/login-errors.ts")).not.toContain("refusalNeedsServerInvite");
  });
});

describe("notifications longues", () => {
  it("longToast_duration_exceedsDefault", () => {
    expect(LONG_TOAST_DURATION_MS).toBeGreaterThan(TOAST_DURATION_MS);
  });

  it.each([
    "app/connexion/_components/LoginForm.tsx",
    "app/(secured)/profil/DiscordVerificationDialog.tsx",
    "app/(secured)/profil/DiscordBotHandleDialog.tsx",
  ])("%s_longMessage_usesLongDuration", (file) => {
    expect(readSource(file)).toContain("LONG_TOAST_DURATION_MS");
  });
});

describe("renvoi d'un code", () => {
  it("requestCode_sendsLastChallengeAsPreviousChallenge", () => {
    // Un renvoi pour le même tag reprend sa place dans la part du réseau
    // (`login-code-network-targets.ts`) : le jeton rendu est présenté, et
    // « changer de compte » ne l'oublie pas.
    const source = readSource("app/connexion/_components/LoginForm.tsx");

    expect(source).toContain("previousChallenge: lastChallenge.current ?? undefined");
    expect(source).toContain("lastChallenge.current = payload.challenge");
    expect(source).not.toContain("lastChallenge.current = null");
  });
});
