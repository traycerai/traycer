import { appLogger } from "@/lib/logger";

export interface SettlingRouter {
  readonly state: { readonly status: "pending" | "idle" };
  subscribe: (eventType: "onResolved", fn: () => void) => () => void;
}

interface SettleQueue {
  readonly tasks: Array<() => void>;
  disarm: (() => void) | null;
}

const queues = new WeakMap<SettlingRouter, SettleQueue>();

// The startup route can arrive after the renderer has already switched accounts.
export const routersWithRetiredIdentity = new WeakSet<SettlingRouter>();
export const routersWithoutAuthAdmission = new WeakSet<SettlingRouter>();
// Whoever opens a window on Settings came for that: this page load shows
// neither the first-run setup nor the What's new tour in front of it.
export const routersOpenedOnSettings = new WeakSet<SettlingRouter>();

function queueFor(router: SettlingRouter): SettleQueue {
  const existing = queues.get(router);
  if (existing !== undefined) return existing;
  const created: SettleQueue = { tasks: [], disarm: null };
  queues.set(router, created);
  return created;
}

function drain(router: SettlingRouter, queue: SettleQueue): void {
  while (queue.disarm === null) {
    const next = queue.tasks.shift();
    if (next === undefined) return;
    if (router.state.status === "pending") {
      queue.tasks.unshift(next);
      queue.disarm = router.subscribe("onResolved", () => {
        const disarm = queue.disarm;
        disarm?.();
        // Another onResolved listener can start a navigation. Keep the queue
        // armed until all listeners have run, then check the status again.
        queueMicrotask(() => {
          if (queue.disarm !== disarm) return;
          queue.disarm = null;
          drain(router, queue);
        });
      });
      return;
    }
    // A task that starts a load leaves the router pending, so the next one
    // waits for that load to resolve.
    try {
      next();
    } catch (error) {
      appLogger.error("[router] settled task failed", {}, error);
    }
  }
}

/**
 * Runs `task` once `router` has no load in flight: at once when it has
 * none, otherwise after the in-flight load resolves. Tasks on one router run
 * in the order they were given, each after any load the one before it
 * started has resolved. Answers a cancel, which drops the task if it has not
 * run.
 */
export function runWhenRouterSettled(
  router: SettlingRouter,
  task: () => void,
): () => void {
  const queue = queueFor(router);
  let cancelled = false;
  const entry = (): void => {
    if (!cancelled) task();
  };
  queue.tasks.push(entry);
  drain(router, queue);
  return () => {
    cancelled = true;
    const index = queue.tasks.indexOf(entry);
    if (index !== -1) queue.tasks.splice(index, 1);
    if (queue.tasks.length === 0) {
      queue.disarm?.();
      queue.disarm = null;
    }
  };
}
