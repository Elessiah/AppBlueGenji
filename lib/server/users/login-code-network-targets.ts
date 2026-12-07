/**
 * Demandes de code de connexion qu'un même réseau appelant peut faire partir,
 * sur une fenêtre de quatre heures.
 *
 * Le plafond du site (`MAX_SITE_DISCORD_LOGIN_ACCOUNTS_PER_DAY`, 300 comptes
 * par jour glissant) compte les comptes servis, quel que soit le demandeur :
 * sans part par réseau, un seul appelant qui relève trois cents tags de membres
 * (visibles de tout le serveur) fermait la connexion par code à tout le site
 * pour un jour, et écrivait à trois cents joueurs qui n'avaient rien demandé.
 * Avec cette part, il lui faut plusieurs réseaux : un seul fait partir au plus
 * 40 demandes par fenêtre de quatre heures. Les fenêtres se suivent sans se
 * chevaucher, un jour glissant en touche au plus sept (la fin de l'une et six
 * entières) : 280 cibles, sous le plafond du site (un test tient l'inégalité).
 *
 * **Comptée avant la résolution, sur la demande elle-même** et non sur le
 * compte résolu : un tag inconnu y coûte autant qu'un membre. Comptée après
 * la résolution, la part ne se remplissait que de membres, et l'appelant qui la
 * remplissait à une place près lisait au message privé reçu (ou non) par son
 * propre compte si le tag essayé juste avant était membre (D117).
 *
 * **Chaque demande prend une place**, quel que soit le tag : la part ne dépend
 * que de ce que l'appelant a lui-même demandé. Une part qui exemptait « un tag
 * déjà visé depuis ce réseau » laissait un appelant d'un réseau partagé (salle
 * de tournoi, NAT d'opérateur) lire, une fois la part pleine, quels tags un
 * voisin avait demandés (200 pour eux, 429 pour un tag neuf). Seule exception :
 * le **renvoi** d'un code par celui qui l'a demandé, qui présente le jeton de
 * défi rendu à sa demande précédente (`previousTicket`) — un secret que lui
 * seul tient — pour le même tag. Il reprend sa place au lieu d'en prendre une
 * neuve, {@link MAX_RESENDS_PER_PLACE} fois au plus.
 *
 * Rien n'est gardé tel quel : la cible et le jeton ne le sont que par leur
 * empreinte HMAC-SHA-256 sous une clé tirée au démarrage du processus (jamais
 * écrite), que rien hors de la mémoire du processus ne permet de recalculer.
 *
 * Réseau = `loginCodeNetworkKey` (une adresse IPv4, un préfixe IPv6 `/56`).
 * En mémoire du processus, comme les autres plafonds de cette route ; le
 * nombre de réseaux suivis est borné — plein, la plus ancienne fenêtre est
 * **oubliée** pour faire place, une fois la demande du réseau nouveau partie : refuser les réseaux nouveaux laissait qui
 * tient dix mille adresses fermer la connexion par code à tous ; oublier ne
 * rend une part qu'à qui en tient déjà dix mille. Chaque réseau est oublié
 * à la fin de sa fenêtre (minuterie), qu'une autre demande arrive ou non :
 * le registre (T02, T17) en déclare la durée.
 *
 * Module serveur.
 */

import { createHmac, randomBytes } from "node:crypto";
import {
  LOGIN_CODE_TARGET_WINDOW_HOURS,
  MAX_LOGIN_CODE_RESENDS_PER_REQUEST,
  MAX_LOGIN_CODE_TARGETS_PER_NETWORK,
} from "@/lib/shared/discord-code";

/**
 * Quarante demandes par réseau et par fenêtre : une salle de tournoi de
 * quarante joueurs derrière une seule adresse reste servie (chacun peut
 * redemander son code), et les boutons OAuth ne sont pas concernés.
 */
export { MAX_LOGIN_CODE_TARGETS_PER_NETWORK };

/**
 * Fenêtre de la part, depuis la première demande : quatre heures. Courte
 * aussi pour la vie privée : c'est la durée de garde déclarée.
 */
export const LOGIN_CODE_TARGET_WINDOW_MS = LOGIN_CODE_TARGET_WINDOW_HOURS * 60 * 60_000;

/** Renvois d'un code (même tag, jeton précédent présenté) qu'une place admet (cité par `/rgpd` et le registre). */
export const MAX_RESENDS_PER_PLACE = MAX_LOGIN_CODE_RESENDS_PER_REQUEST;

/**
 * Réseaux suivis au plus. Plein, les fenêtres expirées sont purgées ; s'il
 * l'est encore, la plus ancienne est oubliée — **seulement quand la demande du
 * réseau nouveau part** (`bind`) : une demande refusée ensuite (file pleine)
 * n'efface la part de personne. La mémoire reste bornée face à une rafale
 * d'adresses (au plus une part de plus, le temps d'une demande synchrone),
 * sans fermer la porte aux réseaux nouveaux.
 */
export const MAX_TRACKED_NETWORKS = 10_000;

/** Clé des empreintes, propre à ce processus : jamais écrite ni journalisée. */
const DIGEST_KEY = randomBytes(32);

/** Place prise par une demande : empreinte du tag visé, renvois déjà faits. */
type Place = { target: string; resends: number };

type NetworkShare = {
  startedAt: number;
  /** Places prises dans la fenêtre (rendues seulement par `release`). */
  used: number;
  /** Places liées au jeton de défi rendu, par empreinte du jeton. */
  tickets: Map<string, Place>;
  expiry: ReturnType<typeof setTimeout>;
};

const shares = new Map<string, NetworkShare>();

/**
 * Verdict de la part. Admise : `bind` lie la place au jeton de défi rendu (à
 * appeler une fois la demande partie en file), `release` la rend (la demande
 * n'a pas pu partir : file pleine). Refusée : le délai avant sa réouverture.
 */
export type LoginCodeTargetVerdict =
  | { admitted: true; bind: (ticket: string) => void; release: () => void }
  | { admitted: false; retryAfterMs: number };

/** Saisie ramenée à sa forme comparable : sans espaces autour, sans `@`, en minuscules. */
export function normalizeLoginCodeTarget(handle: string): string {
  return handle.trim().replace(/^@+/, "").toLowerCase();
}

function digest(kind: "target" | "ticket", value: string): string {
  return createHmac("sha256", DIGEST_KEY).update(`${kind}:${value}`).digest("base64url");
}

function forget(network: string): void {
  const share = shares.get(network);
  if (!share) return;
  clearTimeout(share.expiry);
  shares.delete(network);
}

/**
 * Purge les fenêtres closes. L'ordre d'insertion de la `Map` est celui des
 * débuts de fenêtre (une part n'y est jamais déplacée) : elles sont en tête,
 * la purge s'arrête à la première encore ouverte. Ne touche à aucune part
 * vivante.
 */
function purgeExpired(now: number): void {
  for (const [network, share] of shares) {
    if (now - share.startedAt < LOGIN_CODE_TARGET_WINDOW_MS) return;
    forget(network);
  }
}

/**
 * Ramène la table à {@link MAX_TRACKED_NETWORKS} en oubliant les plus
 * anciennes parts vivantes, jamais celle de `keep` (le réseau dont la demande
 * part). Appelée au seul `bind` d'une part neuve.
 */
function evictOldest(keep: string): void {
  for (const network of shares.keys()) {
    if (shares.size <= MAX_TRACKED_NETWORKS) return;
    if (network !== keep) forget(network);
  }
}

/**
 * Admet une demande de code vers `handle` dans la part du réseau `network`, ou
 * la refuse. Synchrone : contrôle et réservation en une seule étape, sans
 * attente entre les deux.
 *
 * `previousTicket` : jeton de défi rendu à une demande précédente de
 * l'appelant. S'il a été rendu depuis ce réseau dans la fenêtre, pour le même
 * tag, et que sa place admet encore un renvoi, la demande reprend cette place.
 */
export function admitLoginCodeTarget(
  network: string,
  handle: string,
  now = Date.now(),
  previousTicket: string | null = null,
): LoginCodeTargetVerdict {
  let share = shares.get(network);
  if (share && now - share.startedAt >= LOGIN_CODE_TARGET_WINDOW_MS) {
    forget(network);
    share = undefined;
  }
  const created = !share;
  if (!share) {
    // Table pleine : les fenêtres closes seulement. Une part vivante n'est
    // oubliée qu'au `bind`, une fois la demande partie.
    if (shares.size >= MAX_TRACKED_NETWORKS) purgeExpired(now);
    // Oublié à la fin de la fenêtre même sans nouvelle demande ; la minuterie
    // ne retient pas le processus.
    const expiry = setTimeout(() => forget(network), LOGIN_CODE_TARGET_WINDOW_MS);
    expiry.unref?.();
    share = { startedAt: now, used: 0, tickets: new Map(), expiry };
    shares.set(network, share);
  }
  const owner = share;
  const target = digest("target", normalizeLoginCodeTarget(handle));

  const previousKey = previousTicket ? digest("ticket", previousTicket) : null;
  const previous = previousKey ? owner.tickets.get(previousKey) : undefined;
  if (previousKey && previous && previous.target === target && previous.resends < MAX_RESENDS_PER_PLACE) {
    let bound = false;
    return {
      admitted: true,
      bind: (ticket) => {
        if (bound) return;
        bound = true;
        owner.tickets.delete(previousKey);
        owner.tickets.set(digest("ticket", ticket), { target, resends: previous.resends + 1 });
      },
      release: () => undefined,
    };
  }

  if (owner.used >= MAX_LOGIN_CODE_TARGETS_PER_NETWORK) {
    return { admitted: false, retryAfterMs: Math.max(1, owner.startedAt + LOGIN_CODE_TARGET_WINDOW_MS - now) };
  }
  owner.used += 1;
  let settled = false;
  return {
    admitted: true,
    bind: (ticket) => {
      if (settled) return;
      settled = true;
      owner.tickets.set(digest("ticket", ticket), { target, resends: 0 });
      if (created && shares.get(network) === owner) evictOldest(network);
    },
    release: () => {
      if (settled) return;
      settled = true;
      owner.used -= 1;
      // Une part ouverte par cette seule demande, qui n'a rien fait partir,
      // ne garde pas de place dans la table des réseaux.
      if (created && owner.used === 0 && shares.get(network) === owner) forget(network);
    },
  };
}

/** Réseaux suivis (tests, diagnostic). */
export function trackedLoginCodeNetworks(): number {
  return shares.size;
}

/** Oublie toutes les parts (tests). */
export function resetLoginCodeTargets(): void {
  for (const network of [...shares.keys()]) forget(network);
}
