import { afterEach, describe, expect, it, jest } from "@jest/globals";
import { createBoundedTaskQueue, createConcurrencyGate } from "@/lib/server/bounded-task-queue";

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

describe("createConcurrencyGate", () => {
  afterEach(() => {
    jest.useRealTimers();
  });

  it("acquire_underMax_grantsImmediately", async () => {
    const gate = createConcurrencyGate(2);

    const first = await gate.acquire(1000);
    const second = await gate.acquire(1000);

    expect(first).toEqual(expect.any(Function));
    expect(second).toEqual(expect.any(Function));
    expect(gate.size()).toEqual({ held: 2, waiting: 0 });
  });

  it("acquire_atMax_waitsThenGrantedOnRelease", async () => {
    const gate = createConcurrencyGate(1);
    const release = await gate.acquire(1000);
    const pending = gate.acquire(1000);
    expect(gate.size()).toEqual({ held: 1, waiting: 1 });

    release?.();

    expect(await pending).toEqual(expect.any(Function));
    expect(gate.size()).toEqual({ held: 1, waiting: 0 });
  });

  it("acquire_twoWaiters_servedInArrivalOrder", async () => {
    const gate = createConcurrencyGate(1);
    const release = await gate.acquire(1000);
    const order: string[] = [];
    void gate.acquire(1000).then(() => order.push("A"));
    void gate.acquire(1000).then(() => order.push("B"));

    release?.();
    await flush();

    expect(order).toEqual(["A"]);
    expect(gate.size()).toEqual({ held: 1, waiting: 1 });
  });

  it("acquire_deadlinePassesWhileWaiting_resolvesNullAndLeavesQueue", async () => {
    jest.useFakeTimers();
    const gate = createConcurrencyGate(1);
    const release = await gate.acquire(1000);
    const pending = gate.acquire(100);

    jest.advanceTimersByTime(100);

    expect(await pending).toBeNull();
    expect(gate.size()).toEqual({ held: 1, waiting: 0 });
    release?.();
    expect(gate.size()).toEqual({ held: 0, waiting: 0 });
  });

  it("acquire_noWaitAllowed_returnsNullImmediately", async () => {
    const gate = createConcurrencyGate(1);
    await gate.acquire(1000);

    const result = await gate.acquire(-1);

    expect(result).toBeNull();
    expect(gate.size()).toEqual({ held: 1, waiting: 0 });
  });

  it("acquire_wallClockStepsBackWhileWaiting_waitEndsAfterGivenDelay", async () => {
    jest.useFakeTimers();
    const gate = createConcurrencyGate(1);
    await gate.acquire(1000);
    const pending = gate.acquire(100);

    jest.setSystemTime(Date.now() - 10 * 60_000);
    jest.advanceTimersByTime(100);

    expect(await pending).toBeNull();
  });

  it("acquire_zeroWait_returnsNullImmediately", async () => {
    const gate = createConcurrencyGate(1);
    await gate.acquire(1000);

    const result = await gate.acquire(0);

    expect(result).toBeNull();
  });

  it("release_calledTwice_freesOnlyOnce", async () => {
    const gate = createConcurrencyGate(1);
    const release = await gate.acquire(1000);
    const pending = gate.acquire(1000);

    release?.();
    release?.();
    await pending;

    expect(gate.size()).toEqual({ held: 1, waiting: 0 });
  });
});
