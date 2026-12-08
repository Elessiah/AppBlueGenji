/**
 * Les phrases de `/profil` dans la langue de la page (lot 9-2 de la
 * traduction, espace `profile`).
 *
 * Les modules purs partagés (`discord-tag-lock.ts`, `battletag-lock.ts`,
 * `account-deletion.ts`, `account-connections.ts`) gardent leurs phrases
 * françaises — elles servent aussi au serveur et à d'autres écrans — ; l'écran
 * lit ici une **fonction sœur**, qui suit la même règle de choix (les mêmes
 * cas, dans le même ordre) et rédige dans la langue du texte. Le français de
 * chacune égale celui de la fonction d'origine, cas par cas (testé).
 */
import frProfile from "@/messages/fr/profile.json";
import { ACCOUNT_DELETION_JOURNAL_RETENTION_DAYS, BACKUP_RETENTION_DAYS } from "@/lib/shared/account-deletion-journal";
import {
  ACCOUNT_DELETION_PLAN_CHANGED,
  ACCOUNT_REACTIVATION_DAYS,
  SESSION_GONE_CODES,
  type ConfirmationSubject,
} from "@/lib/shared/account-deletion";
import type {
  AccountConnection,
  ConnectionUnlinkRefusal,
  DiscordBotNoteCode,
  DiscordBotRowState,
} from "@/lib/shared/account-connections";
import { CONNECTION_LOG_RETENTION_DAYS } from "@/lib/shared/connection-logs";
import type { DiscordTagLockNotice } from "@/lib/shared/discord-tag-lock";
import type { BattletagLockNotice } from "@/lib/shared/battletag-lock";
import type { IdentityAudience } from "@/lib/shared/identity-sharing";
import { discordAudienceLines, hiddenBattletagAudienceLines } from "@/lib/shared/identity-audience";
import { OAUTH_PROVIDER_LABELS, type OAuthProvider } from "@/lib/shared/oauth-providers";
import { messageAt, type Leaves } from "@/lib/shared/scoped-text";
import { visibleText } from "@/lib/shared/visible-text";
import { FR_PROFILE_TEXT, type ProfileText } from "@/components/i18n/profile-text";

export type { ProfileText } from "@/components/i18n/profile-text";

/** Le français du paquet — hors fournisseur, tests ; le même objet que celui du fournisseur. */
export const FR_PROFILE: ProfileText = FR_PROFILE_TEXT;

type Key = Leaves<typeof frProfile>;

// ─── Verrous des champs (Discord, BattleTag) ────────────────────────────────

/** `discordTagLockNotice` dans la langue du texte (mêmes cas, même ordre). */
export function discordTagLockText(
  text: ProfileText,
  state: { tag: string | null; verified: boolean; linked: boolean | null; pending?: boolean },
): DiscordTagLockNotice {
  const { t } = text;
  if (state.pending && state.linked !== true) return { status: t("discord.lock.pending"), details: [], audience: false };
  if (state.linked !== true) return { status: t("discord.lock.unknown"), details: [], audience: false };
  if (!state.tag) return { status: t("discord.lock.noTag"), details: [t("discord.lock.noTagDetails")], audience: false };
  const rename = t("discord.lock.rename");
  if (!state.verified) {
    return { status: t("discord.lock.unverified"), details: [t("discord.lock.unverifiedDetails"), rename], audience: true };
  }
  return { status: t("discord.lock.verified"), details: [rename, t("discord.lock.verifiedDetails")], audience: true };
}

/** `battletagLockNotice` dans la langue du texte (mêmes cas, même ordre). */
export function battletagLockText(
  text: ProfileText,
  state: { linked: boolean | null; pending?: boolean },
): BattletagLockNotice {
  const { t } = text;
  if (state.pending && state.linked !== true) return { status: t("battletagLock.pending"), details: [] };
  if (state.linked !== true) return { status: t("battletagLock.unknown"), details: [] };
  return { status: t("battletagLock.tagged"), details: [t("battletagLock.change"), t("battletagLock.hide")] };
}

/** Qui voit un tag Discord certifié, dans la langue du texte. */
export function discordAudienceText(text: ProfileText): IdentityAudience {
  return discordAudienceLines(text.t);
}

/** Qui lit encore un BattleTag masqué, dans la langue du texte. */
export function hiddenBattletagAudienceText(text: ProfileText): IdentityAudience {
  return hiddenBattletagAudienceLines(text.t);
}

// ─── Suppression du compte ──────────────────────────────────────────────────

const RETENTION_REASONS = ["TOURNAMENTS", "SOLO_REGISTRATIONS", "ORGANIZED_TOURNAMENTS", "OWNED_TEAMS"] as const;

/** Le cas d'une phrase de suppression : un motif, `NONE` (effacement), ou `UNKNOWN`. */
function deletionCase(subject: ConfirmationSubject): (typeof RETENTION_REASONS)[number] | "NONE" | "UNKNOWN" {
  if (subject === null) return "NONE";
  const reason = RETENTION_REASONS.find((value) => value === subject);
  return reason ?? "UNKNOWN";
}

/**
 * `accountDeletionConsequences` (corps de la modale, sans la question) dans la langue du texte.
 *
 * `fromTerms` : la confirmation s'ouvre depuis la fenêtre bloquante des
 * conditions, où transférer ou dissoudre une équipe n'est pas possible sans
 * les accepter — le conseil « transfère-la ou dissous-la d'abord » le dit, et
 * nomme le recours qui reste (une demande d'effacement à l'association).
 */
export function deletionConsequencesText(text: ProfileText, subject: ConfirmationSubject, fromTerms = false): string {
  return deletionConsequencesParagraphs(text, subject, fromTerms).join(" ");
}

/**
 * Les mêmes phrases, une par paragraphe : ce qui change tout de suite et ne se
 * défait pas, puis le délai de trente jours, **avant** la liste de ce qui reste
 * (le plus long, le moins décisif pour le geste).
 */
export function deletionConsequencesParagraphs(text: ProfileText, subject: ConfirmationSubject, fromTerms = false): string[] {
  const { t } = text;
  const residual = t("deletion.residual", {
    backupDays: BACKUP_RETENTION_DAYS,
    journalDays: ACCOUNT_DELETION_JOURNAL_RETENTION_DAYS,
    logDays: CONNECTION_LOG_RETENTION_DAYS,
  });
  const kind = deletionCase(subject);
  const consequence = t(`deletion.consequences.${kind}`, { days: ACCOUNT_REACTIVATION_DAYS });
  const termsNote = fromTerms && kind === "OWNED_TEAMS" ? [t("deletion.ownedTeamsFromTerms")] : [];
  return [consequence, ...termsNote, t("deletion.handover"), t("deletion.irreversible", { days: ACCOUNT_REACTIVATION_DAYS }), residual];
}

/** La modale de suppression, découpée pour l'écran (`useAccountDeletion`). */
export type DeletionDialogContent = {
  /** Ce que la suppression fera du compte : la description de la modale (`aria-describedby`). */
  consequence: string;
  /** Ouverte depuis les conditions par un propriétaire d'équipe : la note qui s'y ajoute. */
  termsNote: string | null;
  /** Ce qui change tout de suite et ne se défait pas : une phrase d'entrée, puis une puce par geste. */
  handoverLead: string;
  handoverItems: string[];
  /** Le délai de trente jours. */
  window: string;
  /** Ce qui reste de toute suppression : une ligne visible, le détail derrière le « i » (`InfoHint`). */
  residualLead: string;
  residualSubject: string;
  residual: string;
};

/**
 * Les mêmes informations que `deletionConsequencesParagraphs`, mises en forme
 * pour une modale lue sur un téléphone : les gestes immédiats en puces courtes
 * plutôt qu'une phrase d'une centaine de mots, et la liste des restes — la
 * plus longue, la moins décisive pour le geste — repliée derrière un « i »,
 * avec une ligne visible qui en dit l'essentiel (information en couches).
 */
export function deletionDialogContent(text: ProfileText, subject: ConfirmationSubject, fromTerms = false): DeletionDialogContent {
  const { t } = text;
  const kind = deletionCase(subject);
  return {
    consequence: t(`deletion.consequences.${kind}`, { days: ACCOUNT_REACTIVATION_DAYS }),
    termsNote: fromTerms && kind === "OWNED_TEAMS" ? t("deletion.ownedTeamsFromTerms") : null,
    handoverLead: t("deletion.handoverList.lead"),
    handoverItems: [
      t("deletion.handoverList.teams"),
      t("deletion.handoverList.organized"),
      t("deletion.handoverList.withdrawn"),
      t("deletion.handoverList.forfeit"),
    ],
    window: t("deletion.irreversible", { days: ACCOUNT_REACTIVATION_DAYS }),
    residualLead: t("deletion.residualLead"),
    residualSubject: t("deletion.residualSubject"),
    residual: t("deletion.residual", {
      backupDays: BACKUP_RETENTION_DAYS,
      journalDays: ACCOUNT_DELETION_JOURNAL_RETENTION_DAYS,
      logDays: CONNECTION_LOG_RETENTION_DAYS,
    }),
  };
}

/** `accountDeletionOutcome` dans la langue du texte. */
export function deletionOutcomeText(text: ProfileText, subject: ConfirmationSubject): string {
  return text.t(`deletion.outcome.${deletionCase(subject)}`, { days: ACCOUNT_REACTIVATION_DAYS });
}

/** `accountDeletionErrorMessage` dans la langue du texte. */
export function deletionErrorText(text: ProfileText, code: string | undefined): string {
  if (code === "ACCOUNT_STILL_REFERENCED") return text.t("deletion.errors.ACCOUNT_STILL_REFERENCED");
  if (code === "LAST_ADMIN_ACCOUNT") return text.t("deletion.errors.LAST_ADMIN_ACCOUNT");
  if (code === ACCOUNT_DELETION_PLAN_CHANGED) return text.t("deletion.errors.ACCOUNT_DELETION_PLAN_CHANGED");
  if (code === "TOO_MANY_REQUESTS") return text.t("deletion.errors.TOO_MANY_REQUESTS");
  // Session ou compte déjà partis (une suppression faite dont la réponse s'est
  // perdue) : la page se recharge — cas propre à l'écran, sans sœur française.
  if (code !== undefined && SESSION_GONE_CODES.has(code)) return text.t("deletion.errors.sessionGone", { days: ACCOUNT_REACTIVATION_DAYS });
  return text.t("deletion.errors.fallback");
}

// ─── Applications connectées ────────────────────────────────────────────────

/** Une phrase d'une table du texte par son code, ou `null` (`code in` remonterait les prototypes). */
export function lookupCode(
  text: ProfileText,
  table: "errors.write" | "errors.shared" | "verification.errors" | "handleUpdate.errors" | "connections.errors",
  code: string | null | undefined,
  values?: Record<string, string | number>,
): string | null {
  if (!code) return null;
  const key = `${table}.${code}`;
  // `messageAt` ne rend qu'une phrase : `constructor`, `__proto__` ou une
  // sous-table ne passent pas pour un code connu.
  if (messageAt(frProfile, key) === undefined) return null;
  return text.t(key as Key, values);
}

/** `connectionUnlinkRefusalMessage` dans la langue du texte. */
export function connectionRefusalText(text: ProfileText, refusal: ConnectionUnlinkRefusal, provider: OAuthProvider): string {
  return text.t(`connections.refusal.${refusal}`, { label: OAUTH_PROVIDER_LABELS[provider] });
}

/** `connectionMethodLabel` dans la langue du texte (`null` : rien à dire). */
export function connectionMethodText(text: ProfileText, connection: AccountConnection): string | null {
  if (!connection.linked || connection.method === null) return null;
  if (connection.provider !== "DISCORD") return null;
  return text.t(connection.method === "OAUTH" ? "connections.method.OAUTH" : "connections.method.DM_CODE");
}

/** Ce que la ligne du bot dit, dans la langue du texte : la traduction des codes de `discordBotRowState`. */
export function discordBotRowText(
  text: ProfileText,
  row: Pick<DiscordBotRowState, "noteCode" | "handle" | "refusalCode">,
): { note: string; refusal: string | null } {
  const { t } = text;
  return {
    note: discordBotNote(text, row.noteCode, row.handle),
    // Le seul refus de la ligne : le dernier moyen de connexion.
    refusal: row.refusalCode === "LAST_CONNECTION" ? t("connections.bot.lastConnection") : null,
  };
}

/** La note de la ligne du bot, par son code (exhaustif : un code ajouté ne compile pas sans sa phrase). */
function discordBotNote(text: ProfileText, code: DiscordBotNoteCode, handle: string | null): string {
  switch (code) {
    case "HANDLE":
      return text.t("connections.bot.handleNote", { handle: visibleText(handle ?? "") });
    case "LINKED_BY_CODE":
      return text.t("connections.bot.linkedByCode");
    case "LINKED_BY_BUTTON":
      return text.t("connections.bot.linkedByButton");
    case "LINKED_ELSEWHERE":
      return text.t("connections.bot.linkedElsewhere");
    case "NOT_LINKED":
      return text.t("connections.bot.notLinked");
  }
}

/** Libellés du badge « tag certifié » (`VerifiedBadge`), communs au profil et au dialogue de certification. */
export function verifiedBadgeLabels(text: ProfileText): { alt: string; title: string } {
  return { alt: text.t("discord.verifiedAlt"), title: text.t("discord.verifiedTitle") };
}
