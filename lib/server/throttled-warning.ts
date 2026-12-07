/**
 * Avertissements de journal **plafonnés** : au plus une ligne par code et par
 * fenêtre, la suivante dit combien ont été tues entre-temps.
 *
 * Pour les lignes qu'un anonyme peut faire écrire à volonté (route publique :
 * `app/api/auth/discord/request/route.ts`) — sans plafond, une rafale gonflerait
 * les journaux pm2, qui ne sont jamais effacés. En mémoire du processus ; le
 * nombre de codes distincts est borné par l'appelant (codes d'erreur fixes).
 *
 * Module serveur.
 */
export type ThrottledWarning = {
  /** Écrit `[prefix] message : code`, ou le compte s'il est tu. */
  warn(code: string, now?: number): void;
  /** Oublie les fenêtres en cours (tests). */
  reset(): void;
};

export function createThrottledWarning(prefix: string, message: string, windowMs: number): ThrottledWarning {
  const windows = new Map<string, { startedAt: number; suppressed: number }>();
  return {
    warn(code, now = Date.now()) {
      const current = windows.get(code);
      if (current && now - current.startedAt < windowMs) {
        current.suppressed += 1;
        return;
      }
      const suppressed = current?.suppressed ?? 0;
      windows.set(code, { startedAt: now, suppressed: 0 });
      const tail = suppressed > 0 ? ` (+${suppressed} tus depuis la ligne précédente)` : "";
      console.warn(`[${prefix}] ${message} : ${code}${tail}`);
    },
    reset() {
      windows.clear();
    },
  };
}

/**
 * Lignes « code de connexion non émis » de la demande de code Discord, une par
 * code d'échec et par minute au plus : un anonyme qui inonde la route de tags
 * inventés ne fait pas grossir pm2 d'autant.
 */
export const DISCORD_CODE_ISSUE_WARNING = createThrottledWarning("discord-code", "code de connexion non émis", 60_000);
