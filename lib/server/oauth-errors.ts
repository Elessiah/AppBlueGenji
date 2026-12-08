/**
 * Échecs de l'échange d'un code OAuth : seul un **refus du code** par le
 * fournisseur (réponse 4xx : `invalid_grant`, code expiré ou forgé) compte
 * comme un retour en échec dans les seaux d'échecs de `reserveOAuthCallback`.
 * Une panne du fournisseur (5xx), son propre étranglement (429), une erreur
 * réseau, un autre 4xx que 400/401 (403 d'un pare-feu qui bloque le
 * serveur) ou un défaut de **configuration du site** (401 illisible,
 * `invalid_client`, `unauthorized_client` : secret changé chez le
 * fournisseur sans le `.env`)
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
 *
 * La pause vaut pour tous les visiteurs de ce fournisseur : un client qui
 * envoie assez de codes forgés pour faire étrangler le site la déclenche. Elle
 * ne fait que suivre l'étranglement que le fournisseur impose déjà au site
 * (sans elle, les vrais échanges échouaient aussi le temps du `Retry-After`) ;
 * bornée à dix minutes, cinq secondes sans `Retry-After`, et ses codes forgés,
 * refusés en `invalid_grant`, comptent dans les seaux d'échecs. Un seau
 * d'échanges commun au site, refusé une fois plein, serait une porte plus
 * facile à fermer que celle du fournisseur : écarté (cycle 6). Pendant la
 * pause, le départ comme le retour annoncent `unavailable` (autre moyen de
 * connexion proposé) sans passer par l'écran du fournisseur.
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

/**
 * Pause par défaut sans `Retry-After` lisible, et ses bornes. Courte : la
 * pause vaut pour **tous** les visiteurs de ce fournisseur, et un client qui
 * pousse le fournisseur à étrangler le site ne doit pas la faire durer plus
 * que le fournisseur lui-même ne le demande (revue PQ-2, cycle 6). Les
 * fournisseurs envoient d'ordinaire leur `Retry-After`, suivi jusqu'au plafond.
 */
export const OAUTH_PROVIDER_PAUSE_DEFAULT_MS = 5_000;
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
  // Seuls 400 et 401 peuvent dire « code refusé » (RFC 6749 § 5.2). Un autre
  // 4xx (403 d'un pare-feu devant le fournisseur qui bloque l'adresse du
  // serveur, 404, 405…) ne dit rien du code : compté, il fermait la connexion
  // aux salles le temps du blocage, et un quart d'heure après.
  if (status !== 400 && status !== 401) return new Error(message);
  const code = await oauthErrorCode(response);
  if (code !== null && CONFIGURATION_ERRORS.has(code)) {
    console.error(`[auth] ${provider} refuse les identifiants OAuth du site (${code}) : vérifier le .env — docs/ENVIRONMENT.md`);
    return new Error(message);
  }
  // Un 401 illisible est un défaut d'authentification du **site** (RFC 6749 :
  // `invalid_client` en 401) ; un 401 qui nomme une autre erreur
  // (`invalid_grant`) refuse bien le code. Un 400 illisible compte : le corps
  // d'un refus n'est pas à la main du client, rien à y gagner.
  if (status === 401 && code === null) return new Error(message);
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
