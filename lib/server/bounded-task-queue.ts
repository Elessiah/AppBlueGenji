import { failureReason } from "@/lib/server/failure-reason";

/**
 * File de tâches **de fond** bornée : au plus `maxConcurrent` en cours, au plus
 * `maxQueued` en attente, le reste refusé.
 *
 * Premier usage : l'émission d'un code de connexion Discord, jouée **après** la
 * réponse (`app/api/auth/discord/request/route.ts`, D117). La réponse n'attend
 * plus la résolution du tag : sans borne, chaque demande lancerait sur-le-champ
 * une recherche auprès du bot (un balayage complet pour un tag inconnu), et une
 * rafale venue de nombreuses adresses les empilerait toutes sur lui — jusqu'à
 * faire expirer celles des vrais joueurs.
 *
 * Par processus, en mémoire : la borne protège le bot de ce processus-ci, et le
 * site n'en lance qu'un petit nombre.
 */
export type BoundedTaskQueue = {
  /**
   * Lance `task` tout de suite, ou la met en attente, ou la refuse quand la
   * file est pleine. `false` : refusée, rien ne sera fait.
   *
   * Une tâche qui rejette quand même (elle doit journaliser ses échecs
   * elle-même) laisse ici une ligne réduite à son code ({@link failureReason})
   * — jamais perdue en silence, et aucun rejet non traité ne sort de la file.
   */
  schedule(task: () => Promise<void>): boolean;
  /** Tâches en cours et en attente, pour les tests et le diagnostic. */
  size(): { running: number; queued: number };
};

export function createBoundedTaskQueue(maxConcurrent: number, maxQueued: number): BoundedTaskQueue {
  let running = 0;
  const waiting: Array<() => Promise<void>> = [];

  const start = (task: () => Promise<void>): void => {
    running += 1;
    // `Promise.resolve().then` : une tâche qui lève **avant** sa première
    // attente est rattrapée comme un rejet.
    void Promise.resolve()
      .then(task)
      .catch((error: unknown) => {
        console.error(`[tâche de fond] échec imprévu : ${failureReason(error)}`);
      })
      .finally(() => {
        running -= 1;
        const next = waiting.shift();
        if (next) start(next);
      });
  };

  return {
    schedule(task) {
      if (running < maxConcurrent) {
        start(task);
        return true;
      }
      if (waiting.length >= maxQueued) return false;
      waiting.push(task);
      return true;
    },
    size() {
      return { running, queued: waiting.length };
    },
  };
}

/**
 * Places de travail à prendre **dans un délai**, au plus `max` tenues à
 * la fois : `acquire` rend de quoi libérer la place, ou `null` si aucune ne
 * s'est libérée à temps (l'appelant renonce). Le délai est une durée, jamais
 * une date : un saut de l'horloge murale (NTP) n'allonge ni ne raccourcit
 * l'attente. Les attentes sont servies dans
 * l'ordre d'arrivée ; une attente échue est retirée sans prendre de place.
 *
 * Premier usage : borner les émissions de code qui travaillent en base
 * (`DISCORD_CODE_ISSUE_DB_CONCURRENCY`), une base lente ne devant pas les
 * laisser prendre toutes les connexions du site.
 */
export type ConcurrencyGate = {
  /** @param waitMs Attente maximale (ms) ; `<= 0` : une place libre tout de suite, sinon `null`. */
  acquire(waitMs: number): Promise<(() => void) | null>;
  /** Places tenues et attentes, pour les tests et le diagnostic. */
  size(): { held: number; waiting: number };
};

export function createConcurrencyGate(max: number): ConcurrencyGate {
  let held = 0;
  const waiters: Array<{ grant: () => void }> = [];

  const releaser = (): (() => void) => {
    let released = false;
    return () => {
      if (released) return;
      released = true;
      held -= 1;
      const next = waiters.shift();
      if (next) next.grant();
    };
  };

  return {
    acquire(waitMs) {
      if (held < max) {
        held += 1;
        return Promise.resolve(releaser());
      }
      if (Number.isNaN(waitMs) || waitMs <= 0) return Promise.resolve(null);
      const remaining = waitMs;
      return new Promise((resolve) => {
        const waiter = {
          grant: () => {
            clearTimeout(timer);
            held += 1;
            resolve(releaser());
          },
        };
        const timer = setTimeout(() => {
          const index = waiters.indexOf(waiter);
          if (index >= 0) waiters.splice(index, 1);
          resolve(null);
        }, remaining);
        timer.unref?.();
        waiters.push(waiter);
      });
    },
    size() {
      return { held, waiting: waiters.length };
    },
  };
}
