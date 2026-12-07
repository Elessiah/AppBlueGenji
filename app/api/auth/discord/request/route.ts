import {
  DISCORD_CODE_REQUEST_IP_RULE,
  DISCORD_CODE_REQUEST_RULE,
  enforceRateLimit,
  requestClientIp,
} from "@/lib/server/api-guard";
import { resolveDiscordUser, sendDiscordLoginCode } from "@/lib/server/bot-integration";
import { accountLocaleForDiscordId } from "@/lib/server/users/account-locale";
import { serviceErrorCode } from "@/lib/server/failure-reason";
import { fail, ok } from "@/lib/server/http";
import { rejectCrossSiteRequest } from "@/lib/server/request-origin";
import {
  createDiscordLoginChallenge,
  decoyDiscordChallenge,
  discardDiscordChallenge,
  type DiscordChallenge,
} from "@/lib/server/users/discord-challenges";
import { alertLoginCodeVolume } from "@/lib/server/users/discord-code-alert";
import { DISCORD_CODE_REPLY_FLOOR_MS, DISCORD_CODE_REPLY_JITTER_MS, holdReplyUntil } from "@/lib/server/uniform-reply";
import { SMALL_JSON_BODY_MAX_BYTES, readJsonBody } from "@/lib/server/request-body";


/**
 * Refus qui **dépendent du compte visé** : les rendre tels quels dirait si le
 * tag est sur le serveur (introuvable, message privé refusé) ou y a déjà reçu
 * des codes (plafonds par compte). Ils reçoivent la réponse commune, sans
 * qu'aucun code ne parte (D117).
 */
const MASKED_REFUSALS: ReadonlySet<string> = new Set([
  "DISCORD_USER_NOT_FOUND",
  "DISCORD_DM_FAILED",
  "TOO_MANY_CODE_REQUESTS",
  "TOO_MANY_CODE_REQUESTS_TODAY",
]);

function mapRequestError(message: string): { code: string; status: number } {
  if (message === "BOT_INTERNAL_UNREACHABLE") {
    return { code: "BOT_INTERNAL_UNREACHABLE", status: 503 };
  }

  // Le bot a reçu la demande de résolution mais n'a pas répondu à temps : un
  // serveur lent, ou un bot surchargé. Une panne, pas un « introuvable ».
  if (message === "BOT_RESOLVE_TIMEOUT") {
    return { code: "BOT_RESOLVE_TIMEOUT", status: 504 };
  }

  if (message === "BOT_INTERNAL_UNAUTHORIZED") {
    return { code: "BOT_INTERNAL_UNAUTHORIZED", status: 500 };
  }

  // Plafond **du site** atteint : il ne dépend d'aucun compte, le dire ne
  // renseigne sur personne. Les boutons OAuth restent ouverts.
  if (message === "DISCORD_LOGIN_CODES_PAUSED") {
    return { code: message, status: 503 };
  }

  return { code: message || "FAILED_TO_SEND_CODE", status: 500 };
}

/** La réponse commune : un jeton de défi et son expiration, rien d'autre. */
function challengeReply(challenge: Pick<DiscordChallenge, "challengeToken" | "expiresAt">) {
  return ok({
    success: true,
    challenge: challenge.challengeToken,
    expiresAt: challenge.expiresAt.toISOString(),
  });
}

/**
 * Envoie le message privé **après** la réponse : sa durée (un aller-retour
 * Discord) ne doit pas se lire dans celle de la route. Un envoi raté supprime
 * le défi, comme avant — le code déjà reçu d'une demande précédente reste le
 * dernier émis.
 */
function sendCodeInBackground(discordId: string, challenge: DiscordChallenge): void {
  void (async () => {
    try {
      // Langue du compte déjà rattaché à ce Discord, sinon message bilingue
      // (`BOT_DM_LANGUAGE.md`).
      await sendDiscordLoginCode(discordId, challenge.code, await accountLocaleForDiscordId(discordId), "login");
    } catch {
      // **Un envoi raté n'a produit aucun code**, et la base doit le dire :
      // `consumeDiscordLoginChallenge` ne lit que le dernier émis du même
      // usage ; laissée là, la ligne mort-née ferait refuser le code que le
      // joueur tient d'une demande précédente.
      await discardDiscordChallenge(challenge.challengeId).catch(() => undefined);
    }
  })();
}

export async function POST(req: Request) {
  // Chaque appel fait écrire le bot à quelqu'un : un formulaire d'un autre site
  // ne doit pas pouvoir le déclencher depuis le navigateur d'un visiteur.
  const crossSite = rejectCrossSiteRequest(req, { requireJson: true });
  if (crossSite) return crossSite;

  // **Avant tout le reste**, y compris la lecture du corps : la suite ouvre une
  // requête vers le bot (qui interroge Discord) pour résoudre le pseudo. Ce
  // plafond ne dépend que de l'appelant, il peut se dire.
  const ipThrottled = enforceRateLimit(DISCORD_CODE_REQUEST_IP_RULE, requestClientIp(req));
  if (ipThrottled) return ipThrottled;

  const startedAt = Date.now();
  try {
    const body = (await readJsonBody(req, SMALL_JSON_BODY_MAX_BYTES)) as { discordId?: string; handle?: string };
    // `handle` = tag Discord ou ID ; `discordId` conservé pour rétrocompat.
    const handle = (body.handle ?? body.discordId ?? "").trim();

    if (!handle) {
      return fail("INVALID_DISCORD_HANDLE", 400);
    }

    const reply = await issueCode(handle);
    await holdReplyUntil(startedAt, DISCORD_CODE_REPLY_FLOOR_MS, DISCORD_CODE_REPLY_JITTER_MS);
    return reply;
  } catch (error) {
    const code = serviceErrorCode(error, "FAILED_TO_SEND_CODE");
    await holdReplyUntil(startedAt, DISCORD_CODE_REPLY_FLOOR_MS, DISCORD_CODE_REPLY_JITTER_MS);
    if (MASKED_REFUSALS.has(code)) return challengeReply(decoyDiscordChallenge());
    const mapped = mapRequestError(code);
    return fail(mapped.code, mapped.status);
  }
}

/**
 * Résout le tag, émet le défi et lance l'envoi. **La même réponse pour tout
 * tag** (D117) : membre du serveur ou non, plafonné ou non, le corps est un
 * jeton de défi et une expiration. Pour un tag qui ne reçoit rien, le jeton est
 * un leurre ({@link decoyDiscordChallenge}) qu'aucune ligne ne désigne : la
 * vérification le refuse comme un code faux.
 */
async function issueCode(handle: string) {
  const discordId = await resolveDiscordUser(handle);

  // Plafonné sur le compte visé, et non sur l'appelant : chaque appel envoie
  // un message privé à quelqu'un et remet en jeu un code neuf. Dépassé, il
  // n'envoie rien mais **répond pareil** : un 429 dirait que le tag existe.
  if (enforceRateLimit(DISCORD_CODE_REQUEST_RULE, discordId)) {
    return challengeReply(decoyDiscordChallenge());
  }

  // Le tag part avec le défi : c'est lui qui sera enregistré (non certifié)
  // si le code revient juste (`consumeDiscordLoginChallenge`). Un identifiant
  // numérique n'en est pas un, `normalizeDiscordHandle` le laisse tomber.
  let challenge: DiscordChallenge;
  try {
    challenge = await createDiscordLoginChallenge(discordId, handle, "login");
  } catch (error) {
    if ((error as Error).message === "DISCORD_LOGIN_CODES_PAUSED") alertLoginCodeVolume(0, true);
    throw error;
  }
  alertLoginCodeVolume(challenge.siteLoginCodesToday, false);
  sendCodeInBackground(discordId, challenge);

  // **Ni l'identifiant Discord, ni l'existence d'un compte du site.** Le jeton
  // du défi ne désigne personne — et, imprévisible, il ne se devine pas pour
  // brûler le code d'autrui —, l'identifiant n'étant relu qu'une fois le code
  // juste (`consumeDiscordLoginChallenge`).
  return challengeReply(challenge);
}
