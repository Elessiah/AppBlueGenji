import { describe, expect, it, jest } from "@jest/globals";
import { createBoundedTaskQueue } from "@/lib/server/bounded-task-queue";

/** Une tâche qu'on termine à la main. */
function deferredTask() {
  let finish: () => void = () => undefined;
  const done = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const task = jest.fn(() => done);
  return { task, finish };
}

async function flush(): Promise<void> {
  for (let i = 0; i < 6; i += 1) await new Promise((resolve) => setImmediate(resolve));
}

describe("createBoundedTaskQueue", () => {
  it("schedule_belowConcurrency_runsImmediately", async () => {
    const queue = createBoundedTaskQueue(2, 1);
    const first = deferredTask();

    const accepted = queue.schedule(first.task);
    await flush();

    expect(accepted).toBe(true);
    expect(first.task).toHaveBeenCalledTimes(1);
    expect(queue.size()).toEqual({ running: 1, queued: 0 });
  });

  it("schedule_concurrencyFull_queuesAndRunsAfterSlotFrees", async () => {
    const queue = createBoundedTaskQueue(1, 1);
    const first = deferredTask();
    const second = deferredTask();
    queue.schedule(first.task);

    queue.schedule(second.task);
    await flush();
    expect(second.task).not.toHaveBeenCalled();
    expect(queue.size()).toEqual({ running: 1, queued: 1 });

    first.finish();
    await flush();
    expect(second.task).toHaveBeenCalledTimes(1);
  });

  it("schedule_queueFull_returnsFalseAndNeverRuns", async () => {
    const queue = createBoundedTaskQueue(1, 1);
    const first = deferredTask();
    queue.schedule(first.task);
    queue.schedule(deferredTask().task);
    const third = deferredTask();

    const accepted = queue.schedule(third.task);
    first.finish();
    await flush();

    expect(accepted).toBe(false);
    expect(third.task).not.toHaveBeenCalled();
  });

  it("schedule_taskRejects_loggedNoUnhandledRejectionSlotFreed", async () => {
    const error = jest.spyOn(console, "error").mockImplementation(() => undefined);
    const queue = createBoundedTaskQueue(1, 1);
    const next = deferredTask();
    queue.schedule(async () => {
      throw new Error("ER_LOCK_WAIT_TIMEOUT");
    });
    queue.schedule(next.task);

    await flush();

    expect(error).toHaveBeenCalledWith("[tâche de fond] échec imprévu : ER_LOCK_WAIT_TIMEOUT");
    expect(next.task).toHaveBeenCalledTimes(1);
    error.mockRestore();
  });
});
