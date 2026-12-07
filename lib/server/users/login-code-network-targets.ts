/**
 * Cibles **distinctes** (tags ou identifiants Discord saisis) qu'un même réseau
 * appelant peut viser par code de connexion, sur une fenêtre de quatre heures.
 *
 * Le plafond du site (`MAX_SITE_DISCORD_LOGIN_ACCOUNTS_PER_DAY`) compte les
 * comptes servis, quel que soit le demandeur : sans part par réseau, un seul
 * appelant qui relève trois cents tags de membres (visibles de tout le serveur)
 * fermait la connexion par code à tout le site pour un jour, et écrivait à
 * trois cents joueurs qui n'avaient rien demandé. Avec cette part, il lui faut
 * plusieurs réseaux : un seul en vise au plus 45 par quatre heures, 270 par
 * jour, sous le plafond du site.
 *
 * **Comptée avant la résolution, sur la saisie** (minuscules, sans `@`), et non
 * sur le compte résolu : un tag inconnu y coûte autant qu'un membre. Comptée
 * après la résolution, la part ne se remplissait que de membres, et un
 * appelant qui la remplissait à une place près lisait, au message privé reçu
 * (ou non) par son propre compte, si le tag essayé juste avant était membre
 * (D117). Ainsi son refus ne dépend que de l'appelant et se dit tel quel
 * (429 `DISCORD_LOGIN_NETWORK_LIMIT`) : un joueur au-delà de la part n'est pas
 * laissé sur un « envoyé » sans message.
 *
 * Une cible déjà visée depuis ce réseau dans la fenêtre passe toujours (un
 * joueur qui redemande son code) ; ses propres plafonds s'appliquent ensuite.
 *
 * La cible n'est pas gardée telle quelle : seule son empreinte HMAC-SHA-256
 * sous une clé tirée au démarrage du processus (jamais écrite), que rien hors
 * de la mémoire du processus ne permet de recalculer.
 *
 * Réseau = `loginCodeNetworkKey` (une adresse IPv4, un préfixe IPv6 `/56`), ou
 * une clé commune quand l'adresse est illisible. En mémoire du processus,
 * comme les autres plafonds de cette route ; le nombre de réseaux suivis est
 * borné — plein de fenêtres vivantes, un réseau nouveau est **refusé** plutôt
 * que d'en oublier un autre (oublier rouvrirait la part d'un appelant qui
 * multiplie les réseaux) — et chaque réseau est **oublié à la fin de sa
 * fenêtre** (minuterie), qu'une autre demande arrive ou non : le registre
 * (T02, T17) en déclare la durée.
 *
 * Module serveur.
 */

import { createHmac, randomBytes } from "node:crypto";
import { LOGIN_CODE_TARGET_WINDOW_HOURS, MAX_LOGIN_CODE_TARGETS_PER_NETWORK } from "@/lib/shared/discord-code";

/**
 * Quarante-cinq cibles par réseau et par fenêtre : une salle de tournoi de
 * quarante joueurs derrière une seule adresse reste servie, et les boutons
 * OAuth ne sont pas concernés.
 */
export { MAX_LOGIN_CODE_TARGETS_PER_NETWORK };

/**
 * Fenêtre de la part, depuis la première cible : quatre heures, soit au plus
 * six fenêtres et 270 cibles par jour pour un réseau, sous le plafond du site
 * (300) — un seul appelant ne le remplit pas. Courte aussi pour la vie privée :
 * c'est la durée de garde déclarée.
 */
export const LOGIN_CODE_TARGET_WINDOW_MS = LOGIN_CODE_TARGET_WINDOW_HOURS * 60 * 60_000;

/**
 * Réseaux suivis au plus. Plein, les fenêtres expirées sont purgées ; s'il
 * l'est encore, le réseau nouveau est refusé jusqu'à la fin de la plus
 * ancienne fenêtre : la mémoire reste bornée face à une rafale d'adresses.
 */
export const MAX_TRACKED_NETWORKS = 10_000;

/** Clé des empreintes, propre à ce processus : jamais écrite ni journalisée. */
const TARGET_KEY = randomBytes(32);

type NetworkTargets = { startedAt: number; targets: Set<string>; expiry: ReturnType<typeof setTimeout> };

const targetsByNetwork = new Map<string, NetworkTargets>();

/** Verdict de la part : admise, ou refusée avec le délai avant sa réouverture. */
export type LoginCodeTargetVerdict =
  | { admitted: true; release: () => void }
  | { admitted: false; retryAfterMs: number };

/** Saisie ramenée à sa forme comparable : sans espaces autour, sans `@`, en minuscules. */
export function normalizeLoginCodeTarget(handle: string): string {
  return handle.trim().replace(/^@+/, "").toLowerCase();
}

function fingerprint(handle: string): string {
  return createHmac("sha256", TARGET_KEY).update(normalizeLoginCodeTarget(handle)).digest("base64url");
}

function forget(network: string): void {
  const entry = targetsByNetwork.get(network);
  if (!entry) return;
  clearTimeout(entry.expiry);
  targetsByNetwork.delete(network);
}

/** Délai avant qu'une place se libère, ou `null` s'il en reste une. */
function fullRetryAfter(now: number): number | null {
  if (targetsByNetwork.size < MAX_TRACKED_NETWORKS) return null;
  for (const [network, entry] of targetsByNetwork) {
    if (now - entry.startedAt >= LOGIN_CODE_TARGET_WINDOW_MS) forget(network);
  }
  if (targetsByNetwork.size < MAX_TRACKED_NETWORKS) return null;
  // Ordre d'insertion d'une `Map` : la première fenêtre est la plus ancienne.
  const oldest = targetsByNetwork.values().next().value;
  return oldest ? Math.max(1, oldest.startedAt + LOGIN_CODE_TARGET_WINDOW_MS - now) : LOGIN_CODE_TARGET_WINDOW_MS;
}

/**
 * Admet la cible `handle` dans la part du réseau `network`, ou la refuse.
 * Synchrone : contrôle et inscription en une seule étape, sans attente entre
 * les deux.
 *
 * `release` retire la cible qu'elle vient d'inscrire (la demande n'a pas pu
 * partir : file pleine) ; sans effet pour une cible déjà inscrite avant.
 */
export function admitLoginCodeTarget(network: string, handle: string, now = Date.now()): LoginCodeTargetVerdict {
  let entry = targetsByNetwork.get(network);
  if (entry && now - entry.startedAt >= LOGIN_CODE_TARGET_WINDOW_MS) {
    forget(network);
    entry = undefined;
  }
  if (!entry) {
    const retryAfterMs = fullRetryAfter(now);
    if (retryAfterMs !== null) return { admitted: false, retryAfterMs };
    // Oublié à la fin de la fenêtre même sans nouvelle demande ; la minuterie
    // ne retient pas le processus.
    const expiry = setTimeout(() => forget(network), LOGIN_CODE_TARGET_WINDOW_MS);
    expiry.unref?.();
    entry = { startedAt: now, targets: new Set(), expiry };
    targetsByNetwork.set(network, entry);
  }
  const target = fingerprint(handle);
  if (entry.targets.has(target)) return { admitted: true, release: () => undefined };
  if (entry.targets.size >= MAX_LOGIN_CODE_TARGETS_PER_NETWORK) {
    return { admitted: false, retryAfterMs: Math.max(1, entry.startedAt + LOGIN_CODE_TARGET_WINDOW_MS - now) };
  }
  entry.targets.add(target);
  const owner = entry;
  return {
    admitted: true,
    release: () => {
      owner.targets.delete(target);
    },
  };
}

/** Réseaux suivis (tests, diagnostic). */
export function trackedLoginCodeNetworks(): number {
  return targetsByNetwork.size;
}

/** Oublie toutes les parts (tests). */
export function resetLoginCodeTargets(): void {
  for (const network of [...targetsByNetwork.keys()]) forget(network);
}
