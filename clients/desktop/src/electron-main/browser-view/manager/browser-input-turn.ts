/** Run just the part of an input that needs the window's focus. */
export type BrowserInputDispatch = <T>(send: () => Promise<T>) => Promise<T>;

interface InputWaiter {
  readonly owner: object | null;
  readonly expired: () => boolean;
  readonly cancel: () => void;
  readonly grant: () => void;
}

// Carries one ingress deadline across the existing refusal callback wrappers.
const inputDeadlines = new WeakMap<object, number>();
const INPUT_BUDGET_MS = 10_000;

export function remainingInputTime(callback: object): number {
  let deadline = inputDeadlines.get(callback);
  if (deadline === undefined) {
    deadline = performance.now() + INPUT_BUDGET_MS;
    inputDeadlines.set(callback, deadline);
  }
  return Math.max(0, deadline - performance.now());
}

export function inheritInputDeadline(source: object, target: object): void {
  const deadline =
    inputDeadlines.get(source) ?? performance.now() + INPUT_BUDGET_MS;
  inputDeadlines.set(target, deadline);
}

/** Bound a read-only wait; a late answer cannot continue its caller. */
export async function waitForInputBudget<T>(
  budget: object,
  signal: AbortSignal | null,
  work: () => Promise<T>,
): Promise<{ kind: "completed"; value: T } | { kind: "expired" }> {
  const remaining = remainingInputTime(budget);
  if (remaining <= 0 || signal?.aborted === true) return { kind: "expired" };
  return new Promise((resolve, reject) => {
    let settled = false;
    const cleanup = (): void => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", expire);
    };
    const expire = (): void => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve({ kind: "expired" });
    };
    const timer = setTimeout(expire, remaining);
    signal?.addEventListener("abort", expire, { once: true });
    // The timer may still be waiting in the task queue when a promise
    // settles. Check the same deadline for both outcomes.
    const finish = (): boolean => {
      if (settled) return false;
      if (remainingInputTime(budget) <= 0 || signal?.aborted === true) {
        expire();
        return false;
      }
      settled = true;
      cleanup();
      return true;
    };
    const fail = (error: unknown): void => {
      if (finish()) reject(error);
    };
    try {
      work().then((value) => {
        if (finish()) resolve({ kind: "completed", value });
      }, fail);
    } catch (error) {
      fail(error);
    }
  });
}

/** Concurrent ordinary inputs or a group of fields for one owner. */
export class BrowserInputTurn {
  private fieldOwner: object | null = null;
  private fields = 0;
  private ordinary = 0;
  private draining = false;
  private readonly waiters = new Set<InputWaiter>();

  acquire(
    owner: object | null,
    timeoutMs: number,
    signal: AbortSignal | null,
  ): Promise<(() => void) | null> {
    if (timeoutMs <= 0 || signal?.aborted === true)
      return Promise.resolve(null);
    if (this.waiters.size === 0 && this.canAdmit(owner)) {
      this.admit(owner);
      return Promise.resolve(this.releaseOnce(owner));
    }
    return new Promise((resolve) => {
      let settled = false;
      let waiter!: InputWaiter;
      const deadline = performance.now() + timeoutMs;
      const finish = (acquired: boolean): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal?.removeEventListener("abort", cancel);
        this.waiters.delete(waiter);
        resolve(acquired ? this.releaseOnce(owner) : null);
        if (!acquired) this.drain();
      };
      const cancel = (): void => finish(false);
      waiter = {
        owner,
        expired: () =>
          performance.now() >= deadline || signal?.aborted === true,
        cancel,
        grant: () => finish(true),
      };
      const timer = setTimeout(cancel, timeoutMs);
      this.waiters.add(waiter);
      signal?.addEventListener("abort", cancel, { once: true });
    });
  }

  private canAdmit(owner: object | null): boolean {
    if (owner === null) return this.fieldOwner === null;
    return (
      this.ordinary === 0 &&
      (this.fieldOwner === null || this.fieldOwner === owner)
    );
  }

  private admit(owner: object | null): void {
    if (owner === null) this.ordinary += 1;
    else {
      this.fieldOwner = owner;
      this.fields += 1;
    }
  }

  private drain(): void {
    if (this.draining) return;
    this.draining = true;
    try {
      for (;;) {
        const next = this.waiters.values().next().value;
        if (next === undefined) return;
        if (next.expired()) {
          next.cancel();
          continue;
        }
        if (!this.canAdmit(next.owner)) return;
        this.admit(next.owner);
        next.grant();
      }
    } finally {
      this.draining = false;
    }
  }

  private releaseOnce(owner: object | null): () => void {
    let released = false;
    return () => {
      if (released) return;
      released = true;
      if (owner === null) this.ordinary -= 1;
      else {
        this.fields -= 1;
        if (this.fields === 0) this.fieldOwner = null;
      }
      this.drain();
    };
  }
}
