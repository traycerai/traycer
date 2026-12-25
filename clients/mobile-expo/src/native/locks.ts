/**
 * The part of `navigator.locks` the shared `@/…` stores use. The app has one
 * JavaScript thread, so a lock is a queue per name.
 */
interface HeldLock {
  readonly name: string;
  readonly mode: "exclusive";
}

interface LockRequest {
  /** Runs the task with `null` instead of waiting for a held lock. */
  readonly ifAvailable?: boolean;
  /** Gives up waiting. A task that already runs is not interrupted. */
  readonly signal?: AbortSignal;
}

type LockTask<T> = (lock: HeldLock | null) => T | Promise<T>;

export interface Locks {
  request<T>(name: string, task: LockTask<T>): Promise<T>;
  request<T>(name: string, options: LockRequest, task: LockTask<T>): Promise<T>;
}

export function createLocks(): Locks {
  const tails = new Map<string, Promise<void>>();

  async function run<T>(
    name: string,
    options: LockRequest,
    task: LockTask<T>,
  ): Promise<T> {
    const { ifAvailable, signal } = options;
    signal?.throwIfAborted();
    const held = tails.get(name);
    if (held !== undefined && ifAvailable === true) return task(null);
    const result = (held ?? Promise.resolve()).then(() => {
      signal?.throwIfAborted();
      return task({ name, mode: "exclusive" });
    });
    const tail = result.then(
      () => undefined,
      () => undefined,
    );
    tails.set(name, tail);
    void tail.then(() => {
      if (tails.get(name) === tail) tails.delete(name);
    });
    if (held === undefined || signal === undefined) return result;
    return Promise.race([result, abortedWhile(held, signal)]);
  }

  return {
    request<T>(
      name: string,
      ...rest: [LockTask<T>] | [LockRequest, LockTask<T>]
    ): Promise<T> {
      return rest.length === 1
        ? run(name, {}, rest[0])
        : run(name, rest[0], rest[1]);
    },
  };
}

/** Rejects if `signal` aborts before `held` ends; otherwise never settles. */
function abortedWhile(
  held: Promise<void>,
  signal: AbortSignal,
): Promise<never> {
  return new Promise((_resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
    void held.then(() => signal.removeEventListener("abort", abort));
  });
}
