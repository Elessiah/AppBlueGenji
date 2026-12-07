import { NextResponse } from "next/server";
import {
  DISCORD_CODE_ISSUE_NETWORK_RULE,
  DISCORD_CODE_REQUEST_IP_RULE,
  DISCORD_CODE_REQUEST_RULE,
  DISCORD_CODE_TAG_SEARCH_KEY,
  DISCORD_CODE_TAG_SEARCH_RULE,
  enforceRateLimit,
  loginCodeNetworkKey,
  requestClientIp,
  reserveRateLimit,
} from "@/lib/server/api-guard";
import {
  BOT_LOGIN_FETCH_TIMEOUT_MS,
  BotDeliveryUnknownError,
  assertBotReadyForLoginCode,
  isDiscordIdHandle,
  resetBotReadyCache,
  resolveDiscordUser,
  sendDiscordLoginCode,
} from "@/lib/server/bot-integration";
import { createBoundedTaskQueue, createConcurrencyGate } from "@/lib/server/bounded-task-queue";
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
  isDiscordChallengeToken,
  newLoginChallengeTicket,
  siteLoginCodesPaused,
  type DiscordChallenge,
} from "@/lib/server/users/discord-challenges";
import { alertLoginCodeVolume } from "@/lib/server/users/discord-code-alert";
import { LOGIN_CODE_PEPPER_NOT_CONFIGURED, loginCodePepper } from "@/lib/server/secrets";
import {
  DISCORD_CODE_ISSUE_DB_CONCURRENCY,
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
 * Ce qui **dépend du tag**, après la réponse : résolution par le bot,
 * plafonds du compte et du site, émission du défi sous le jeton déjà rendu,
 * envoi du message privé. Rien n'en revient au demandeur — ni statut, ni durée.
 *
 * Un envoi raté supprime le défi : `consumeDiscordLoginChallenge` ne lit que le
 * dernier émis du même usage, et la ligne mort-née ferait refuser le code que
 * le joueur tient d'une demande précédente. **Sauf** un envoi expiré
 * ({@link BotDeliveryUnknownError}) : le bot a pu écrire le message privé et
 * répondre trop tard, le défi reste — effacé, il ferait refuser le code reçu.
 *
 * Le travail en base passe par {@link ISSUE_DB_GATE} : sans place avant
 * `deadlineAt` (fin de l'emplacement de file) moins le délai d'un envoi
 * (`BOT_LOGIN_FETCH_TIMEOUT_MS`), l'émission renonce sans rien écrire
 * (`ISSUE_DB_STALLED`) — l'envoi tient dans l'emplacement tant que la base
 * répond vite ; le travail en base qui suit la place n'a pas de délai, et une
 * base lente peut repousser l'envoi au-delà, hors de la file.
 *
 * Un bot injoignable pendant l'émission (connexion refusée, ou coupée en
 * route) oublie le contrôle « prêt » gardé quelques secondes
 * (`resetBotReadyCache`) : la demande suivante le resonde, et se voit refuser
 * (`BOT_INTERNAL_UNREACHABLE`) plutôt que dire « envoyé ». Un délai dépassé
 * (bot vivant mais lent) ne l'oublie pas : il ne frappe que certains tags.
 *
 * Un échec n'est journalisé que par son code — jamais le tag ni l'identifiant,
 * qui désignent une personne.
 */
async function issueCodeAfterReply(handle: string, challengeToken: string, deadlineAt: number): Promise<void> {
  // Tenu hors du `try` : le `catch` doit savoir si une ligne a été écrite.
  const issued: { challenge?: DiscordChallenge } = {};
  try {
    const discordId = await resolveDiscordUser(handle);

    // Plafonné sur le compte visé, et non sur l'appelant : chaque appel envoie
    // un message privé à quelqu'un et remet en jeu un code neuf. Réservé, et
    // rendu si la base n'a pas de place à temps : rien n'est alors parti, le
    // compte ne perd pas une demande.
    const accountQuota = reserveRateLimit(DISCORD_CODE_REQUEST_RULE, discordId);
    if (accountQuota.refused) return;

    // Délai et non date : l'échéance de la place est lue sur l'horloge
    // monotone (`withSlotFloor`), qu'un saut de l'horloge murale ne déplace pas.
    const releaseDb = await ISSUE_DB_GATE.acquire(deadlineAt - BOT_LOGIN_FETCH_TIMEOUT_MS - performance.now());
    if (!releaseDb) {
      accountQuota.refund();
      ISSUE_WARNING.warn("ISSUE_DB_STALLED");
      return;
    }
    let locale: Awaited<ReturnType<typeof accountLocaleForDiscordId>>;
    try {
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
      locale = await accountLocaleForDiscordId(discordId);
    } finally {
      releaseDb();
    }
    await sendDiscordLoginCode(discordId, issued.challenge.code, locale, "login");
  } catch (error) {
    const deliveryUnknown = error instanceof BotDeliveryUnknownError;
    if (issued.challenge && !deliveryUnknown) {
      await discardDiscordChallenge(issued.challenge.challengeId).catch(() => undefined);
    }
    const code = deliveryUnknown ? "BOT_SEND_TIMEOUT" : issueFailureCode(error);
    // Bot injoignable, ou envoi coupé en route (bot redémarré) : la demande
    // suivante le resonde — une panne la même pour tout tag. Une recherche
    // refusée à la connexion l'a déjà fait (`resolveDiscordUser`). Un délai
    // dépassé (recherche ou envoi) ou un `504` du bot viennent d'un bot vivant
    // mais lent, plus souvent pour un tag absent (recherche) ou pour un seul
    // membre (envoi) : ils ne changent rien au contrôle, qui ne trahit aucun tag.
    if (lostBotConnection(error, code)) resetBotReadyCache();
    // Les issues ordinaires d'un tag absent ou d'un compte plafonné ne sont pas
    // des pannes : seules les autres laissent une trace. Une recherche expirée
    // en laisse une : un bot lent ne se voit nulle part ailleurs, le joueur
    // ayant lu « envoyé ».
    if (!ORDINARY_OUTCOMES.has(code)) ISSUE_WARNING.warn(code);
  }
}

/**
 * Vrai quand l'échec vient d'une connexion au bot refusée ou coupée en route
 * (bot arrêté ou redémarré) — jamais d'un délai dépassé, qui ne frappe que
 * certains tags.
 */
function lostBotConnection(error: unknown, code: string): boolean {
  if (error instanceof BotDeliveryUnknownError) return !error.timedOut;
  return code === "BOT_INTERNAL_UNREACHABLE";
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
 * joueurs expireraient derrière. Seize places tenues chacune
 * {@link DISCORD_CODE_ISSUE_SLOT_FLOOR_MS} (7,5 s), soit 128 émissions par
 * minute au plus, sous le quota de recherches du bot ; trente-deux en attente,
 * soit 15 s d'attente au plus avant de commencer. Au-delà la demande est
 * refusée (`503 DISCORD_LOGIN_BUSY`, journalisée sans tag).
 */
const ISSUE_QUEUE = createBoundedTaskQueue(16, 32);

/** Émissions qui travaillent en base à la fois (`DISCORD_CODE_ISSUE_DB_CONCURRENCY`). */
const ISSUE_DB_GATE = createConcurrencyGate(DISCORD_CODE_ISSUE_DB_CONCURRENCY);

/** Clé commune des demandes sans adresse lisible (hors production) : une seule part pour toutes. */
const UNATTRIBUTED_NETWORK_KEY = "?";

/**
 * Réseau appelant (`loginCodeNetworkKey`), ou la clé commune s'il est
 * illisible, ou `null` en production : là, une adresse illisible est un relais
 * mal réglé (`X-Forwarded-For` absent, `TRUSTED_PROXY_HOPS`), et une part
 * commune à toutes les demandes fermerait la connexion par code à tout le site
 * sous un message faux (« trop de comptes depuis ce réseau »). La demande est
 * alors refusée telle quelle (`503 DISCORD_LOGIN_UNAVAILABLE`), une ligne
 * plafonnée le signale.
 */
function callerNetwork(req: Request): string | null {
  const network = loginCodeNetworkKey(requestClientIp(req));
  if (network !== null) return network;
  if (process.env.NODE_ENV === "production") {
    ISSUE_WARNING.warn("UNATTRIBUTED_NETWORK");
    return null;
  }
  return UNATTRIBUTED_NETWORK_KEY;
}

/**
 * Tient l'emplacement de file d'une émission **exactement**
 * {@link DISCORD_CODE_ISSUE_SLOT_FLOOR_MS} : la durée d'une tâche dépend du
 * tag (balayage complet pour un inconnu ; recherche, défi et envoi pour un
 * membre ; réponse rapide pour un compte déjà plafonné), et l'instant où la
 * file commune se libère ne doit pas le dire à qui la sonde
 * (`DISCORD_LOGIN_BUSY`). La place se rend à l'échéance même si la tâche dure
 * plus (base lente) : elle se poursuit hors de la file, ses appels au bot
 * restant bornés par leurs délais et son travail en base par
 * {@link ISSUE_DB_GATE}. La tâche reçoit l'échéance de sa place, sur l'horloge
 * monotone (`performance.now()`).
 */
function withSlotFloor(task: (deadlineAt: number) => Promise<void>): () => Promise<void> {
  return async () => {
    const startedAt = Date.now();
    // Échéance sur l'horloge monotone (`performance.now()`) : lue par la tâche
    // pour borner son attente d'une place en base.
    const deadlineAt = performance.now() + DISCORD_CODE_ISSUE_SLOT_FLOOR_MS;
    // Rattrapée ici : la file ne la suit plus une fois la place rendue.
    void Promise.resolve()
      .then(() => task(deadlineAt))
      .catch((error: unknown) => ISSUE_WARNING.warn(issueFailureCode(error)));
    await holdReplyUntil(startedAt, DISCORD_CODE_ISSUE_SLOT_FLOOR_MS);
  };
}

/**
 * Refus de la part de demandes du réseau appelant
 * (`login-code-network-targets.ts`) : 429 `DISCORD_LOGIN_NETWORK_LIMIT`, qui
 * ne dépend que de l'appelant — chaque demande y prend une place, quel que
 * soit le tag, avant toute résolution ; seul le renvoi, jeton précédent à
 * l'appui, reprend la sienne —, avec le délai avant sa réouverture.
 */
function networkTargetsExceeded(retryAfterMs: number): NextResponse {
  return NextResponse.json(
    { error: "DISCORD_LOGIN_NETWORK_LIMIT" },
    {
      status: 429,
      headers: {
        "Retry-After": String(Math.max(1, Math.ceil(retryAfterMs / 1000))),
        "Cache-Control": "no-store",
      },
    },
  );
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
  // Par réseau (une adresse IPv4, un préfixe IPv6 `/56`) : un abonné IPv6 tire
  // une adresse, et même un `/64`, neufs à chaque requête dans son préfixe.
  const network = callerNetwork(req);
  if (network === null) return fail("DISCORD_LOGIN_UNAVAILABLE", 503);
  const ipThrottled = enforceRateLimit(DISCORD_CODE_REQUEST_IP_RULE, network === UNATTRIBUTED_NETWORK_KEY ? null : network);
  if (ipThrottled) return ipThrottled;

  const startedAt = Date.now();
  try {
    const body = (await readJsonBody(req, SMALL_JSON_BODY_MAX_BYTES)) as {
      discordId?: string;
      handle?: string;
      previousChallenge?: unknown;
    };
    // `handle` = tag Discord ou ID ; `discordId` conservé pour rétrocompat.
    const handle = (body.handle ?? body.discordId ?? "").trim();
    // Jeton rendu à la demande précédente de ce navigateur : un renvoi pour le
    // même tag reprend sa place dans la part du réseau. Toute autre valeur
    // est ignorée (la demande prend alors une place neuve).
    const previousChallenge = isDiscordChallengeToken(body.previousChallenge) ? body.previousChallenge : null;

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

    // Part du réseau en demandes, **avant toute résolution** : un tag inconnu
    // y coûte autant qu'un membre, et chaque demande y prend une place (sauf
    // le renvoi, jeton précédent à l'appui) — son refus ne dépend que de ce
    // que l'appelant a demandé et se dit (429) ; un seul appelant ne remplit
    // pas le plafond du site (`login-code-network-targets.ts`).
    const target = admitLoginCodeTarget(network, handle, Date.now(), previousChallenge);
    if (!target.admitted) {
      share.refund();
      return networkTargetsExceeded(target.retryAfterMs);
    }

    // Budget de recherches par tag de tout le site, sous la capacité du bot
    // (`DISCORD_CODE_TAG_SEARCH_RULE`) : épuisé, le bot refuserait la recherche
    // après la réponse — le dire (503), plutôt qu'un « envoyé » sans message.
    // Ne dépend que du nombre de demandes de la minute, jamais du tag.
    const tagSearch = isDiscordIdHandle(handle)
      ? { refused: null, refund: () => undefined }
      : reserveRateLimit(DISCORD_CODE_TAG_SEARCH_RULE, DISCORD_CODE_TAG_SEARCH_KEY);
    if (tagSearch.refused) {
      share.refund();
      target.release();
      ISSUE_WARNING.warn("TAG_SEARCH_BUDGET_FULL");
      throw new Error("DISCORD_LOGIN_BUSY");
    }

    const ticket = newLoginChallengeTicket();
    const accepted = ISSUE_QUEUE.schedule(withSlotFloor((deadlineAt) => issueCodeAfterReply(handle, ticket.challengeToken, deadlineAt)));
    // File pleine : rien ne partira, pour quelque tag que ce soit — le dire
    // (503), plutôt qu'un « envoyé » sans message. Les parts n'ont rien coûté.
    if (!accepted) {
      share.refund();
      target.release();
      tagSearch.refund();
      ISSUE_WARNING.warn("ISSUE_QUEUE_FULL");
      throw new Error("DISCORD_LOGIN_BUSY");
    }
    target.bind(ticket.challengeToken);
    await holdReplyUntil(startedAt, DISCORD_CODE_REPLY_FLOOR_MS, DISCORD_CODE_REPLY_JITTER_MS);
    return challengeReply(ticket);
  } catch (error) {
    const mapped = mapRequestError(serviceErrorCode(error, "FAILED_TO_SEND_CODE"));
    return fail(mapped.code, mapped.status);
  }
}
