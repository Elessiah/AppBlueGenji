/**
 * Durée plancher d'une réponse : une route anonyme dont la réponse doit être
 * la même pour tous (`/api/auth/discord/request`) ne doit pas non plus se
 * distinguer **par sa durée** — un tag inconnu répondait plus vite qu'un tag
 * à qui l'on écrit.
 *
 * Module à part pour que les tests le remplacent (aucune attente réelle).
 *
 * Module serveur.
 */

/**
 * Attend que `floorMs` millisecondes se soient écoulées depuis `startedAt`
 * (horodatage `Date.now()`), plus une gigue aléatoire de 0 à `jitterMs` : la
 * durée observée ne trahit pas le chemin suivi tant qu'il tient sous le plancher.
 */
export async function holdReplyUntil(startedAt: number, floorMs: number, jitterMs = 0): Promise<void> {
  const jitter = jitterMs > 0 ? Math.floor(Math.random() * jitterMs) : 0; // NOSONAR — gigue de durée, pas un secret
  const remaining = startedAt + floorMs + jitter - Date.now();
  if (remaining <= 0) return;
  await new Promise<void>((resolve) => setTimeout(resolve, remaining));
}

/**
 * Durée plancher de la réponse de `/api/auth/discord/request`, une fois le
 * corps lu ({@link holdReplyUntil}).
 *
 * La résolution du tag par le bot prend quelques centaines de millisecondes ;
 * l'écriture du défi, quelques-unes ; le message privé part **après** la
 * réponse. Deux secondes, plus une gigue d'un quart de seconde, couvrent ces
 * chemins : la durée ne dit plus si le tag désigne un membre du serveur.
 */
export const DISCORD_CODE_REPLY_FLOOR_MS = 2000;
/** Gigue ajoutée au plancher, tirée à chaque réponse. */
export const DISCORD_CODE_REPLY_JITTER_MS = 250;
