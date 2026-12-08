/**
 * Échecs de l'échange d'un code OAuth : seul un **refus du code** par le
 * fournisseur (réponse 4xx : `invalid_grant`, code expiré ou forgé) compte
 * comme un retour en échec dans les seaux d'échecs de `reserveOAuthCallback`.
 * Une panne du fournisseur (5xx), son propre étranglement (429), une erreur
 * réseau ou un défaut de **configuration du site** (401, `invalid_client`,
 * `unauthorized_client` : secret changé chez le fournisseur sans le `.env`)
 * ne disent rien d'un code forgé : les compter fermait la connexion à toute
 * une salle (un `/64` partagé) le temps d'une panne passagère (revue de
 * sécurité PQ-2, cycle 4), ou encore un quart d'heure après la réparation de
 * la configuration (cycle 5). Aucun de ces cas n'est à la main d'un client :
 * un code inventé obtient toujours un `invalid_grant`, compté.
 *
 * Un 429 du fournisseur **ferme la porte** à ce fournisseur pour la durée de
 * son `Retry-After` ({@link pauseOAuthProvider}) : le site ne l'appelle plus
 * du tout pendant ce temps. Sans cette pause, les retours rendus (le 429 ne
 * compte pas comme échec) laissaient un client continuer d'envoyer des codes
 * forgés au fournisseur qui étranglait déjà le site — et les 429 accumulés
 * font bannir l'adresse du serveur, que le bot partage (cycle 5).
 */
export class OAuthCodeRejectedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "OAuthCodeRejectedError";
  }
}

/** Le fournisseur étrangle le site (429) : rien à reprocher au code, porte fermée `retryAfterMs`. */
export class OAuthProviderThrottledError extends Error {
  readonly retryAfterMs: number;

  constructor(message: string, retryAfterMs: number) {
    super(message);
    this.name = "OAuthProviderThrottledError";
    this.retryAfterMs = retryAfterMs;
  }
}

/** Pause par défaut sans `Retry-After` lisible, et ses bornes. */
export const OAUTH_PROVIDER_PAUSE_DEFAULT_MS = 60_000;
export const OAUTH_PROVIDER_PAUSE_MIN_MS = 1_000;
export const OAUTH_PROVIDER_PAUSE_MAX_MS = 10 * 60_000;

/** Codes d'erreur OAuth (RFC 6749 § 5.2) qui désignent la configuration du site, pas le code. */
const CONFIGURATION_ERRORS: ReadonlySet<string> = new Set(["invalid_client", "unauthorized_client"]);

/** Corps d'erreur lu au plus (un refus OAuth tient en quelques centaines d'octets). */
const ERROR_BODY_MAX_CHARS = 4_096;

/** Délai d'un en-tête `Retry-After` (secondes ou date HTTP), borné ; défaut sans valeur lisible. */
export function retryAfterMsOf(header: string | null, now: number = Date.now()): number {
  const value = header?.trim() ?? "";
  let ms = Number.NaN;
  if (/^\d+(\.\d+)?$/.test(value)) ms = Number(value) * 1000;
  else if (value) ms = Date.parse(value) - now;
  if (!Number.isFinite(ms)) return OAUTH_PROVIDER_PAUSE_DEFAULT_MS;
  return Math.min(OAUTH_PROVIDER_PAUSE_MAX_MS, Math.max(OAUTH_PROVIDER_PAUSE_MIN_MS, ms));
}

/** Champ `error` d'un corps de refus OAuth, `null` s'il est illisible. */
async function oauthErrorCode(response: Response): Promise<string | null> {
  try {
    const text = (await response.text()).slice(0, ERROR_BODY_MAX_CHARS);
    const parsed = JSON.parse(text) as { error?: unknown };
    return typeof parsed?.error === "string" ? parsed.error : null;
  } catch {
    return null;
  }
}

/** Erreur d'un échange de code refusé, nommée `<FOURNISSEUR>_TOKEN_EXCHANGE_FAILED`. */
export async function tokenExchangeFailure(
  provider: "GOOGLE" | "DISCORD" | "BLIZZARD",
  response: Response,
): Promise<Error> {
  const message = `${provider}_TOKEN_EXCHANGE_FAILED`;
  const { status } = response;
  if (status === 429) return new OAuthProviderThrottledError(message, retryAfterMsOf(response.headers.get("retry-after")));
  if (status < 400 || status >= 500 || status === 401) return new Error(message);
  const code = await oauthErrorCode(response);
  if (code !== null && CONFIGURATION_ERRORS.has(code)) {
    console.error(`[auth] ${provider} refuse les identifiants OAuth du site (${code}) : vérifier le .env — docs/ENVIRONMENT.md`);
    return new Error(message);
  }
  return new OAuthCodeRejectedError(message);
}

/** Le fournisseur a-t-il refusé le code lui-même (et non échoué de son côté) ? */
export function isOAuthCodeRejected(error: unknown): boolean {
  return error instanceof OAuthCodeRejectedError;
}

/** Fin de la pause de chaque fournisseur qui a étranglé le site, en mémoire du processus. */
const pausedUntil = new Map<string, number>();

/** Ferme la porte de ce fournisseur `retryAfterMs` (bornée), sans jamais raccourcir une pause en cours. */
export function pauseOAuthProvider(provider: string, retryAfterMs: number, now: number = Date.now()): void {
  const ms = Math.min(OAUTH_PROVIDER_PAUSE_MAX_MS, Math.max(OAUTH_PROVIDER_PAUSE_MIN_MS, retryAfterMs));
  pausedUntil.set(provider, Math.max(pausedUntil.get(provider) ?? 0, now + ms));
}

/** Ce fournisseur est-il en pause (le site ne l'appelle pas) ? */
export function isOAuthProviderPaused(provider: string, now: number = Date.now()): boolean {
  const until = pausedUntil.get(provider);
  if (until === undefined) return false;
  if (now < until) return true;
  pausedUntil.delete(provider);
  return false;
}

/** Oublie les pauses (tests). */
export function resetOAuthProviderPauses(): void {
  pausedUntil.clear();
}
