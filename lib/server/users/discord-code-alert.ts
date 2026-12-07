/**
 * Alerte au staff sur le **volume** de codes de connexion Discord.
 *
 * Le plafond du site (`MAX_SITE_DISCORD_LOGIN_ACCOUNTS_PER_DAY`) ferme la
 * connexion par code ; cette alerte prévient avant, au seuil
 * {@link DISCORD_LOGIN_CODES_ALERT_THRESHOLD}, puis quand le plafond est
 * atteint. Un pic de demandes est la seule trace d'une devinette de masse
 * (un code pour chaque tag d'un serveur) : chaque victime ne voit qu'un ou deux
 * messages privés.
 *
 * Push seul (sujet `LOGIN_CODE_ALERT`, permission `dev`) et une ligne dans le
 * journal du processus ; **aucun compte n'est nommé**, ni sur Discord ni
 * ailleurs. Une alerte par genre et par {@link ALERT_COOLDOWN_MS} au plus, en
 * mémoire du processus (le site en compte un).
 *
 * Module serveur.
 */
import { notifyStaff } from "@/lib/server/notify";
import { loginCodeAlertPush } from "@/lib/shared/push-messages";
import { MAX_SITE_DISCORD_LOGIN_ACCOUNTS_PER_DAY } from "./discord-challenges";

/**
 * Seuil d'alerte : comptes distincts servis en codes de connexion sur le site en 24 h. L'usage réel
 * est de quelques dizaines ; un tiers du plafond laisse au staff le temps de
 * regarder avant la fermeture.
 */
export const DISCORD_LOGIN_CODES_ALERT_THRESHOLD = 100;

/** Silence entre deux alertes du même genre : six heures. */
export const ALERT_COOLDOWN_MS = 6 * 60 * 60 * 1000;

export type LoginCodeAlertKind = "THRESHOLD" | "PAUSED";

const lastAlertAt = new Map<LoginCodeAlertKind, number>();

/** Oublie les alertes déjà envoyées (tests). */
export function resetLoginCodeAlerts(): void {
  lastAlertAt.clear();
}

/**
 * Le genre d'alerte que mérite ce compte de codes, ou `null`.
 *
 * - `PAUSED` : le plafond est atteint (la demande vient d'être refusée) ;
 * - `THRESHOLD` : le code qui vient d'être émis franchit le seuil, ou le
 *   dépasse — chaque code au-delà peut alerter, la mise en silence se fait par
 *   {@link ALERT_COOLDOWN_MS}.
 */
export function loginCodeAlertKind(siteLoginAccountsToday: number, paused: boolean): LoginCodeAlertKind | null {
  if (paused) return "PAUSED";
  return siteLoginAccountsToday >= DISCORD_LOGIN_CODES_ALERT_THRESHOLD ? "THRESHOLD" : null;
}

/**
 * Prévient le staff si le volume l'exige, sans jamais lever ni faire attendre
 * l'appelant (route anonyme : sa durée ne doit rien dire).
 */
export function alertLoginCodeVolume(siteLoginAccountsToday: number, paused: boolean, now: number = Date.now()): void {
  const kind = loginCodeAlertKind(siteLoginAccountsToday, paused);
  if (kind === null) return;
  const last = lastAlertAt.get(kind);
  if (last !== undefined && now - last < ALERT_COOLDOWN_MS) return;
  lastAlertAt.set(kind, now);
  const count = paused ? MAX_SITE_DISCORD_LOGIN_ACCOUNTS_PER_DAY : siteLoginAccountsToday;
  console.warn(`[discord-code] ${kind === "PAUSED" ? "plafond atteint" : "seuil d'alerte franchi"} : ${count} comptes servis en codes de connexion en 24 h`);
  void notifyStaff({
    topic: "LOGIN_CODE_ALERT",
    push: (locale) => loginCodeAlertPush({ kind, count }, locale),
  }).catch(() => undefined);
}
