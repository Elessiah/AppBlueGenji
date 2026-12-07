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
 * La route ne résout plus le tag avant de répondre : rien de ce qui précède la
 * réponse ne dépend du compte visé (poivre, plafond du site, santé du bot). Le
 * plancher, court, et sa gigue lissent seulement les écarts de la base et du
 * bot — une seconde ligne, la première étant de ne rien attendre qui dépende
 * du tag.
 */
export const DISCORD_CODE_REPLY_FLOOR_MS = 500;
/** Gigue ajoutée au plancher, tirée à chaque réponse. */
export const DISCORD_CODE_REPLY_JITTER_MS = 250;
