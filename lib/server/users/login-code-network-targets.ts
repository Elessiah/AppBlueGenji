/**
 * Comptes Discord **distincts** qu'un même réseau appelant peut viser par code
 * de connexion, sur une fenêtre de trois heures.
 *
 * Le plafond du site (`MAX_SITE_DISCORD_LOGIN_ACCOUNTS_PER_DAY`) compte les
 * comptes servis, quel que soit le demandeur : sans part par réseau, un seul
 * appelant qui relève trois cents tags de membres (visibles de tout le serveur)
 * fermait la connexion par code à tout le site pour un jour, et écrivait à
 * trois cents joueurs qui n'avaient rien demandé. Avec cette part, il lui faut
 * plusieurs réseaux : un seul en vise au plus 30 par trois heures, 240 par jour,
 * sous le plafond du site.
 *
 * Un compte déjà visé depuis ce réseau dans la fenêtre passe toujours (un
 * joueur qui redemande son code) ; ses propres plafonds s'appliquent ensuite.
 *
 * Réseau = `clientNetworkKey` (une adresse IPv4, un préfixe IPv6 `/64`), ou une
 * clé commune quand l'adresse est illisible. En mémoire du processus, comme
 * les autres plafonds de cette route ; le nombre de réseaux suivis est borné,
 * et chaque réseau est **oublié à la fin de sa fenêtre** (minuterie), qu'une
 * autre demande arrive ou non : le registre (T02, T17) en déclare la durée.
 *
 * Module serveur.
 */

import { LOGIN_CODE_TARGET_WINDOW_HOURS, MAX_LOGIN_CODE_TARGETS_PER_NETWORK } from "@/lib/shared/discord-code";

/**
 * Trente comptes par réseau et par fenêtre : une salle de tournoi en réseau
 * local reste servie, et les boutons OAuth ne sont pas concernés.
 */
export { MAX_LOGIN_CODE_TARGETS_PER_NETWORK };

/**
 * Fenêtre de la part, depuis le premier compte visé : trois heures, soit au
 * plus huit fenêtres et 240 comptes par jour pour un réseau, sous le plafond
 * du site (300) — un seul appelant ne le remplit pas. Courte aussi pour la
 * vie privée : c'est la durée de garde déclarée.
 */
export const LOGIN_CODE_TARGET_WINDOW_MS = LOGIN_CODE_TARGET_WINDOW_HOURS * 60 * 60_000;

/**
 * Réseaux suivis au plus. Au-delà, les fenêtres expirées sont purgées, puis
 * les plus anciennes : la mémoire reste bornée face à une rafale d'adresses.
 */
export const MAX_TRACKED_NETWORKS = 10_000;

type NetworkTargets = { startedAt: number; accounts: Set<string>; expiry: ReturnType<typeof setTimeout> };

const targetsByNetwork = new Map<string, NetworkTargets>();

function forget(network: string): void {
  const entry = targetsByNetwork.get(network);
  if (!entry) return;
  clearTimeout(entry.expiry);
  targetsByNetwork.delete(network);
}

function evictIfFull(now: number): void {
  if (targetsByNetwork.size < MAX_TRACKED_NETWORKS) return;
  for (const [network, entry] of targetsByNetwork) {
    if (now - entry.startedAt >= LOGIN_CODE_TARGET_WINDOW_MS) forget(network);
  }
  // Toujours plein : la plus ancienne insertion part (ordre d'une `Map`).
  while (targetsByNetwork.size >= MAX_TRACKED_NETWORKS) {
    const oldest = targetsByNetwork.keys().next().value;
    if (oldest === undefined) break;
    forget(oldest);
  }
}

/**
 * Admet `discordId` dans la part du réseau `network`, ou la refuse : `true`
 * si le compte y est déjà ou s'il reste de la place (il y est alors inscrit),
 * `false` si la part est pleine. Synchrone : contrôle et inscription en une
 * seule étape, sans attente entre les deux.
 */
export function admitLoginCodeTarget(network: string, discordId: string, now = Date.now()): boolean {
  let entry = targetsByNetwork.get(network);
  if (entry && now - entry.startedAt >= LOGIN_CODE_TARGET_WINDOW_MS) {
    forget(network);
    entry = undefined;
  }
  if (!entry) {
    evictIfFull(now);
    // Oublié à la fin de la fenêtre même sans nouvelle demande ; la minuterie
    // ne retient pas le processus.
    const expiry = setTimeout(() => forget(network), LOGIN_CODE_TARGET_WINDOW_MS);
    expiry.unref?.();
    entry = { startedAt: now, accounts: new Set(), expiry };
    targetsByNetwork.set(network, entry);
  }
  if (entry.accounts.has(discordId)) return true;
  if (entry.accounts.size >= MAX_LOGIN_CODE_TARGETS_PER_NETWORK) return false;
  entry.accounts.add(discordId);
  return true;
}

/** Réseaux suivis (tests, diagnostic). */
export function trackedLoginCodeNetworks(): number {
  return targetsByNetwork.size;
}

/** Oublie toutes les parts (tests). */
export function resetLoginCodeTargets(): void {
  for (const network of [...targetsByNetwork.keys()]) forget(network);
}
