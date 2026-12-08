/**
 * Forme des codes envoyés en message privé Discord (connexion, certification
 * et changement de tag) : **8 caractères** de l'alphabet base32 de Crockford.
 *
 * Six chiffres ne faisaient que 900 000 valeurs (~20 bits) : un script qui
 * demande un code pour chaque tag d'un serveur, puis en essaie cinq par code,
 * finit par ouvrir des comptes — le quota par compte ne borne qu'une victime,
 * pas la devinette de masse. Huit caractères base32 en font 2^40 (~1,1 × 10^12) :
 * aux mêmes quotas, le risque annuel d'un compte tombe vers 10^-8.
 *
 * **Crockford** : chiffres et majuscules **sans** `I`, `L`, `O`, `U` — rien qui
 * se confonde à la lecture. La saisie, elle, est tolérante (voir
 * {@link normalizeDiscordCode}) : minuscules, espaces et tirets acceptés, `O`
 * lu `0`, `I`/`L` lus `1`.
 *
 * Module partagé (logique pure) : le formulaire et les routes lisent la même
 * règle. Le tirage vit côté serveur (`lib/server/users/discord-challenges.ts`).
 */

/** Alphabet base32 de Crockford : 32 symboles, sans `I`, `L`, `O`, `U`. */
// Écrit en deux morceaux : une suite de dix chiffres ressemble à un numéro
// pour `legal-contact.test.ts`.
export const DISCORD_CODE_ALPHABET = "01234" + "56789" + "ABCDEFGHJKMNPQRSTVWXYZ";

/** Longueur d'un code : 8 symboles de 5 bits, soit 40 bits. */
export const DISCORD_CODE_LENGTH = 8;

/**
 * Longueur maximale d'un tag ou identifiant Discord saisi pour un code de
 * connexion : un nom d'utilisateur compte 32 caractères au plus, et le bot
 * refuse au-delà de 64 (une requête de membres trop longue couperait sa
 * session avec la passerelle).
 */
export const DISCORD_HANDLE_MAX_LENGTH = 64;

/**
 * Demandes de code de connexion qu'un même réseau appelant peut faire partir
 * par fenêtre, un renvoi par le même demandeur reprenant sa place
 * (`lib/server/users/login-code-network-targets.ts`). Un jour glissant touche
 * au plus `24 / LOGIN_CODE_TARGET_WINDOW_HOURS + 1` fenêtres : 7 × 40 = 280,
 * sous le plafond du site (300). Ici, et non côté serveur, parce que le
 * registre (T02, T17) en cite la valeur et la durée.
 */
export const MAX_LOGIN_CODE_TARGETS_PER_NETWORK = 40;
/**
 * Renvois d'un code (même tag, jeton de défi précédent présenté) qu'une demande
 * admet sans prendre de place neuve dans la part du réseau. Ici pour la même
 * raison : `/rgpd`, le registre et l'historique en citent la valeur.
 */
export const MAX_LOGIN_CODE_RESENDS_PER_REQUEST = 3;
/** Fenêtre de cette part, en heures : aussi la durée de garde déclarée. */
export const LOGIN_CODE_TARGET_WINDOW_HOURS = 4;

/**
 * Longueur maximale de la saisie : le code, plus de quoi tolérer un tiret ou
 * des espaces de regroupement (« 7K3Q-X9MD », « 7K3Q X9MD »).
 */
export const DISCORD_CODE_INPUT_MAX_LENGTH = 16;

const CANONICAL_CODE = /^[0-9A-HJKMNP-TV-Z]{8}$/;

/**
 * Ramène une saisie à la forme canonique du code, ou `null` si elle n'en est
 * pas un.
 *
 * Tolère ce qu'un joueur tape ou colle : casse, espaces (y compris insécables)
 * et tirets. Lit `O` comme `0`, `I` et `L` comme `1` (règle de Crockford) : ces
 * lettres ne sont jamais tirées, la confusion inverse n'existe donc pas. `U`,
 * absent de l'alphabet et sans équivalent, rend la saisie invalide.
 */
export function normalizeDiscordCode(raw: unknown): string | null {
  if (typeof raw !== "string" || raw.length > DISCORD_CODE_INPUT_MAX_LENGTH) return null;
  const spaced = raw.replace(/[\s-]/g, "");
  // Le repli de casse Unicode rapprocherait des caractères du code (`ı` devient
  // `I`, puis `1` ; `ſ` devient `S`) : hors ASCII, ce n'est pas un code.
  if (/[^\x00-\x7F]/.test(spaced)) return null;
  const compact = spaced.toUpperCase().replace(/O/g, "0").replace(/[IL]/g, "1");
  return CANONICAL_CODE.test(compact) ? compact : null;
}

/**
 * Codes que le bot envoie à un même compte Discord par quart d'heure
 * (`SEND_CODE_PER_ACCOUNT`, `blueGenjiBot/src/internalApi/authQuotas.ts`) :
 * les deux valeurs bougent ensemble.
 */
export const BOT_LOGIN_CODES_PER_RECIPIENT = 10;
