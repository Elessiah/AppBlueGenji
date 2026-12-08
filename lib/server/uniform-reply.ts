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

/**
 * Durée **exacte** pendant laquelle une émission de fond tient son emplacement
 * dans la file commune de `/api/auth/discord/request` : la place se rend à
 * cette échéance, ni avant ni après, que la tâche ait fini ou non (elle se
 * poursuit alors hors de la file).
 *
 * Au-dessus du plus long chemin d'un membre : recherche du tag puis envoi du
 * message privé, deux appels au bot bornés chacun à
 * `BOT_LOGIN_FETCH_TIMEOUT_MS` (3 s), plus la base (défi sous verrou, langue du
 * compte). Un tag inconnu (balayage complet) et un membre (recherche, défi,
 * envoi) libèrent leur place au même instant : l'occupation de la file ne dit
 * pas lequel était visé (D117). Un test tient l'inégalité.
 */
export const DISCORD_CODE_ISSUE_SLOT_FLOOR_MS = 7500;

/**
 * Émissions de fond qui travaillent **en base** à la fois, au plus (défi sous
 * verrou, langue du compte). Une base lente (sauvegarde, verrous) ne les
 * empile pas jusqu'à prendre les 25 connexions du site : une émission qui
 * n'obtient pas sa place avant l'échéance de son emplacement de file
 * ({@link DISCORD_CODE_ISSUE_SLOT_FLOOR_MS}) renonce, sans rien écrire.
 *
 * La borne vit **après** la réponse et ne refuse aucune demande : un compteur
 * d'émissions attardées qui refusait les demandes (`503`) se remplissait des
 * seules tâches de membres (les seules à toucher la base), et son refus disait
 * si le tag essayé juste avant était membre (D117).
 */
export const DISCORD_CODE_ISSUE_DB_CONCURRENCY = 8;

/**
 * Plancher du **refus** de `/api/auth/discord/verify` : un jeton de défi existe
 * pour tout tag (D117), mais sa ligne seulement pour un membre à qui l'on a
 * écrit. Sans plancher, le refus d'un mauvais code durerait quelques
 * millisecondes de plus pour un membre — un oracle de temps sur plusieurs
 * jetons. Le plancher couvre la réservation d'essai et le hachage.
 */
export const DISCORD_CODE_VERIFY_FLOOR_MS = 400;
/** Gigue ajoutée au plancher du refus de vérification. */
export const DISCORD_CODE_VERIFY_JITTER_MS = 150;
