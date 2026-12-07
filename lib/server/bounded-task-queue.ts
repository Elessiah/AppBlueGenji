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
