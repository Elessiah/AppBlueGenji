import { NextResponse } from "next/server";
import {
  DISCORD_CODE_ISSUE_NETWORK_RULE,
  DISCORD_CODE_REQUEST_IP_RULE,
  DISCORD_CODE_REQUEST_RULE,
  clientNetworkKey,
  enforceRateLimit,
  requestClientIp,
  reserveRateLimit,
} from "@/lib/server/api-guard";
import {
  BotDeliveryUnknownError,
  assertBotReadyForLoginCode,
  resolveDiscordUser,
  sendDiscordLoginCode,
} from "@/lib/server/bot-integration";
import { createBoundedTaskQueue } from "@/lib/server/bounded-task-queue";
import { DISCORD_CODE_ISSUE_WARNING as ISSUE_WARNING } from "@/lib/server/throttled-warning";
import { accountLocaleForDiscordId } from "@/lib/server/users/account-locale";
import { failureReason, isErrorCode, serviceErrorCode } from "@/lib/server/failure-reason";
import { isContentionError } from "@/lib/server/mysql-errors";
import { CONCURRENT_UPDATE_RETRY } from "@/lib/shared/api-error-code";
import { fail, ok } from "@/lib/server/http";
import { rejectCrossSiteRequest } from "@/lib/server/request-origin";
import {
  createDiscordLoginChallenge,
  discardDiscordChallenge,
  newLoginChallengeTicket,
  siteLoginCodesPaused,
  type DiscordChallenge,
} from "@/lib/server/users/discord-challenges";
import { alertLoginCodeVolume } from "@/lib/server/users/discord-code-alert";
import { LOGIN_CODE_PEPPER_NOT_CONFIGURED, loginCodePepper } from "@/lib/server/secrets";
import {
  DISCORD_CODE_ISSUE_SLOT_FLOOR_MS,
  DISCORD_CODE_REPLY_FLOOR_MS,
  DISCORD_CODE_REPLY_JITTER_MS,
  holdReplyUntil,
} from "@/lib/server/uniform-reply";
import { admitLoginCodeTarget } from "@/lib/server/users/login-code-network-targets";
import { DISCORD_HANDLE_MAX_LENGTH } from "@/lib/shared/discord-code";
import { SMALL_JSON_BODY_MAX_BYTES, readJsonBody } from "@/lib/server/request-body";

/**
 * Refus **qui ne dépendent d'aucun compte**, dits tels quels avant la réponse
 * commune : le bot ne peut pas écrire, le site a fermé la connexion par code,
 * ou son poivre manque. Tout le reste — tag introuvable, recherche expirée,
 * message privé refusé, plafonds du compte — se passe **après** la réponse et
 * ne se voit pas (D117).
 */
function mapRequestError(message: string): { code: string; status: number } {
  if (message === "BOT_INTERNAL_UNREACHABLE") {
    return { code: "BOT_INTERNAL_UNREACHABLE", status: 503 };
  }

  if (message === "BOT_INTERNAL_UNAUTHORIZED") {
    return { code: "BOT_INTERNAL_UNAUTHORIZED", status: 500 };
  }

  // Plafond **du site** atteint, ou file d'émission pleine : ni l'un ni
  // l'autre ne dépend d'un compte, le dire ne renseigne sur personne — et un
  // « envoyé » serait faux pour tous. Les boutons OAuth restent ouverts.
  if (message === "DISCORD_LOGIN_CODES_PAUSED" || message === "DISCORD_LOGIN_BUSY") {
    return { code: message, status: 503 };
  }

  // Production sans `LOGIN_CODE_PEPPER` : aucun code ne peut être haché.
  if (message === LOGIN_CODE_PEPPER_NOT_CONFIGURED) {
    return { code: "DISCORD_LOGIN_UNAVAILABLE", status: 503 };
  }

  return { code: message || "FAILED_TO_SEND_CODE", status: 500 };
}

/** La réponse commune : un jeton de défi et son expiration, rien d'autre. */
function challengeReply(ticket: Pick<DiscordChallenge, "challengeToken" | "expiresAt">) {
  return ok({
    success: true,
    challenge: ticket.challengeToken,
    expiresAt: ticket.expiresAt.toISOString(),
  });
}

/**
 * Ce qui **dépend du tag**, après la réponse : résolution par le bot, part du
 * réseau appelant en comptes distincts, plafonds du compte et du site, émission du défi sous le jeton déjà rendu, envoi du
 * message privé. Rien n'en revient au demandeur — ni statut, ni durée.
 *
 * Un envoi raté supprime le défi : `consumeDiscordLoginChallenge` ne lit que le
 * dernier émis du même usage, et la ligne mort-née ferait refuser le code que
 * le joueur tient d'une demande précédente. **Sauf** un envoi expiré
 * ({@link BotDeliveryUnknownError}) : le bot a pu écrire le message privé et
 * répondre trop tard, le défi reste — effacé, il ferait refuser le code reçu.
 *
 * Un échec n'est journalisé que par son code — jamais le tag ni l'identifiant,
 * qui désignent une personne.
 */
async function issueCodeAfterReply(handle: string, challengeToken: string, network: string): Promise<void> {
  // Tenu hors du `try` : le `catch` doit savoir si une ligne a été écrite.
  const issued: { challenge?: DiscordChallenge } = {};
  try {
    const discordId = await resolveDiscordUser(handle);

    // Part du réseau appelant en comptes distincts, **avant** le plafond du
    // site : un seul appelant ne peut pas remplir celui-ci pour tous
    // (`login-code-network-targets.ts`).
    if (!admitLoginCodeTarget(network, discordId)) throw new Error("NETWORK_TARGETS_EXCEEDED");

    // Plafonné sur le compte visé, et non sur l'appelant : chaque appel envoie
    // un message privé à quelqu'un et remet en jeu un code neuf.
    if (enforceRateLimit(DISCORD_CODE_REQUEST_RULE, discordId)) return;

    // Le tag part avec le défi : c'est lui qui sera enregistré (non certifié)
    // si le code revient juste (`consumeDiscordLoginChallenge`). Un identifiant
    // numérique n'en est pas un, `normalizeDiscordHandle` le laisse tomber.
    try {
      issued.challenge = await createDiscordLoginChallenge(discordId, handle, "login", undefined, challengeToken);
    } catch (error) {
      if ((error as Error).message === "DISCORD_LOGIN_CODES_PAUSED") alertLoginCodeVolume(0, true);
      throw error;
    }
    alertLoginCodeVolume(issued.challenge.siteLoginAccountsToday, false);

    // Langue du compte déjà rattaché à ce Discord, sinon message bilingue
    // (`BOT_DM_LANGUAGE.md`).
    await sendDiscordLoginCode(discordId, issued.challenge.code, await accountLocaleForDiscordId(discordId), "login");
  } catch (error) {
    const deliveryUnknown = error instanceof BotDeliveryUnknownError;
    if (issued.challenge && !deliveryUnknown) {
      await discardDiscordChallenge(issued.challenge.challengeId).catch(() => undefined);
    }
    const code = deliveryUnknown ? "BOT_SEND_TIMEOUT" : issueFailureCode(error);
    // Les issues ordinaires d'un tag absent ou d'un compte plafonné ne sont pas
    // des pannes : seules les autres laissent une trace. Une recherche expirée
    // en laisse une : un bot lent ne se voit nulle part ailleurs, le joueur
    // ayant lu « envoyé ».
    if (!ORDINARY_OUTCOMES.has(code)) ISSUE_WARNING.warn(code);
  }
}

/**
 * Code d'un échec de l'émission de fond, **sans** écrire de ligne : la seule
 * ligne de cette route est celle, plafonnée, d'`ISSUE_WARNING` (`serviceErrorCode`
 * en écrivait une de plus, non plafonnée, à chaque demande qu'un anonyme peut
 * provoquer). Un code du site tel quel, une contention en `CONCURRENT_UPDATE_RETRY`,
 * le reste en `FAILED_TO_SEND_CODE` suivi de son code technique (`ER_…`, nom).
 */
function issueFailureCode(error: unknown): string {
  if (isContentionError(error)) return CONCURRENT_UPDATE_RETRY;
  const message = error instanceof Error ? error.message : "";
  if (isErrorCode(message)) return message;
  return `FAILED_TO_SEND_CODE (${failureReason(error)})`;
}

/** Issues attendues d'une demande, qui ne méritent pas une ligne de journal. */
const ORDINARY_OUTCOMES: ReadonlySet<string> = new Set([
  "DISCORD_USER_NOT_FOUND",
  "DISCORD_DM_FAILED",
  "TOO_MANY_CODE_REQUESTS",
  "TOO_MANY_CODE_REQUESTS_TODAY",
  "DISCORD_LOGIN_CODES_PAUSED",
]);

/**
 * Émissions de fond en cours et en attente, **bornées** : la réponse n'attend
 * plus la résolution, et une rafale de tags inventés ne doit pas empiler autant
 * de recherches sur le bot (chacune balaie ses serveurs) — celles des vrais
 * joueurs expireraient derrière. Huit à la fois, soixante-quatre en attente,
 * au-delà la demande est abandonnée (journalisée, sans tag).
 */
const ISSUE_QUEUE = createBoundedTaskQueue(8, 64);

/** Clé commune des demandes sans adresse lisible : une seule part pour toutes. */
const UNATTRIBUTED_NETWORK_KEY = "?";

/** Réseau appelant (`clientNetworkKey`), ou la clé commune s'il est illisible. */
function callerNetwork(req: Request): string {
  return clientNetworkKey(requestClientIp(req)) ?? UNATTRIBUTED_NETWORK_KEY;
}

/**
 * Tient l'emplacement de file d'une émission au moins
 * {@link DISCORD_CODE_ISSUE_SLOT_FLOOR_MS} : la durée d'une tâche dépend du
 * tag (balayage complet pour un inconnu, réponse rapide pour un membre ou un
 * compte déjà plafonné), et l'instant où la file commune se libère ne doit pas
 * le dire à qui la sonde (`DISCORD_LOGIN_BUSY`).
 */
function withSlotFloor(task: () => Promise<void>): () => Promise<void> {
  return async () => {
    const startedAt = Date.now();
    try {
      await task();
    } finally {
      await holdReplyUntil(startedAt, DISCORD_CODE_ISSUE_SLOT_FLOOR_MS);
    }
  };
}

/**
 * Refus de la part du réseau appelant (`DISCORD_CODE_ISSUE_NETWORK_RULE`) :
 * 429 `DISCORD_LOGIN_BUSY` (« réessaie dans une minute », juste pour une
 * fenêtre d'une minute), avec le `Retry-After` du refus commun et sans cache.
 */
function networkBusy(refused: NextResponse): NextResponse {
  return NextResponse.json(
    { error: "DISCORD_LOGIN_BUSY" },
    {
      status: 429,
      headers: {
        "Retry-After": refused.headers.get("Retry-After") ?? "60",
        "Cache-Control": "no-store",
      },
    },
  );
}

/**
 * Demande de code de connexion Discord. **La même réponse pour tout tag**
 * (D117) : membre du serveur ou non, plafonné ou non, le corps est un jeton de
 * défi et une expiration, et la durée ne dépend que de contrôles communs à
 * tous — le tag n'est résolu qu'**après** la réponse
 * ({@link issueCodeAfterReply}).
 *
 * Avant de répondre, seuls des faits qui ne disent rien d'un compte : le
 * poivre des codes existe, le site n'a pas fermé la connexion par code, le bot
 * peut écrire, la file d'émission a de la place. Chacun, en échec, se dit tel
 * quel — un « code envoyé » qui ne partira pour personne n'est jamais affiché.
 */
export async function POST(req: Request) {
  // Chaque appel fait écrire le bot à quelqu'un : un formulaire d'un autre site
  // ne doit pas pouvoir le déclencher depuis le navigateur d'un visiteur.
  const crossSite = rejectCrossSiteRequest(req, { requireJson: true });
  if (crossSite) return crossSite;

  // **Avant tout le reste**, y compris la lecture du corps : la suite interroge
  // le bot. Ce plafond ne dépend que de l'appelant, il peut se dire.
  // Par réseau (une adresse IPv4, un préfixe IPv6 `/64`) : un hôte IPv6 tire
  // une adresse neuve à chaque requête dans son préfixe.
  const network = callerNetwork(req);
  const ipThrottled = enforceRateLimit(DISCORD_CODE_REQUEST_IP_RULE, network === UNATTRIBUTED_NETWORK_KEY ? null : network);
  if (ipThrottled) return ipThrottled;

  const startedAt = Date.now();
  try {
    const body = (await readJsonBody(req, SMALL_JSON_BODY_MAX_BYTES)) as { discordId?: string; handle?: string };
    // `handle` = tag Discord ou ID ; `discordId` conservé pour rétrocompat.
    const handle = (body.handle ?? body.discordId ?? "").trim();

    // Forme seule, la même pour tout tag : un tag démesuré n'est envoyé ni au
    // bot ni en file.
    if (!handle || handle.length > DISCORD_HANDLE_MAX_LENGTH) {
      return fail("INVALID_DISCORD_HANDLE", 400);
    }

    loginCodePepper();
    if (await siteLoginCodesPaused()) {
      alertLoginCodeVolume(0, true);
      throw new Error("DISCORD_LOGIN_CODES_PAUSED");
    }
    await assertBotReadyForLoginCode();

    // Part du réseau appelant dans la file commune, comptée dans le temps :
    // ne dépend que de lui, elle peut se dire (429).
    const share = reserveRateLimit(DISCORD_CODE_ISSUE_NETWORK_RULE, network);
    if (share.refused) return networkBusy(share.refused);

    const ticket = newLoginChallengeTicket();
    const accepted = ISSUE_QUEUE.schedule(
      withSlotFloor(() => issueCodeAfterReply(handle, ticket.challengeToken, network)),
    );
    // File pleine : rien ne partira, pour quelque tag que ce soit — le dire
    // (503), plutôt qu'un « envoyé » sans message. La part n'a rien coûté.
    if (!accepted) {
      share.refund();
      ISSUE_WARNING.warn("ISSUE_QUEUE_FULL");
      throw new Error("DISCORD_LOGIN_BUSY");
    }
    await holdReplyUntil(startedAt, DISCORD_CODE_REPLY_FLOOR_MS, DISCORD_CODE_REPLY_JITTER_MS);
    return challengeReply(ticket);
  } catch (error) {
    const mapped = mapRequestError(serviceErrorCode(error, "FAILED_TO_SEND_CODE"));
    return fail(mapped.code, mapped.status);
  }
}
