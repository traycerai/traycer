/**
 * `window.setTimeout` calls of the named delays are held instead of
 * scheduled, and run only when the test says the wait is over. Every other
 * timer is the real one. With `from`, only a call made from a file whose path
 * contains it is held: a delay can be one a test library sets for itself.
 */
export interface CapturedTimeouts {
  /** Resolves when the first matching timer has been registered. */
  readonly firstCaptured: Promise<void>;
  /** Waits of `delay` set and neither run nor cleared. */
  readonly pending: (delay: number) => number;
  /** Ends every pending wait of `delay`; answers how many ran. */
  readonly fire: (delay: number) => number;
  /** Ends the earliest pending wait of `delay`, if any. */
  readonly fireOne: (delay: number) => boolean;
  readonly restore: () => void;
}

interface Captured {
  readonly id: number;
  readonly delay: number;
  readonly run: () => void;
}

export function captureTimeouts(
  delays: readonly number[],
  from: string | null,
): CapturedTimeouts {
  const setDescriptor = Object.getOwnPropertyDescriptor(window, "setTimeout");
  const clearDescriptor = Object.getOwnPropertyDescriptor(
    window,
    "clearTimeout",
  );
  const realSet: unknown = window.setTimeout;
  const realClear: unknown = window.clearTimeout;
  if (typeof realSet !== "function" || typeof realClear !== "function")
    throw new Error("expected the window's timers");
  const first = Promise.withResolvers<void>();
  const held = new Map<number, Captured>();
  let nextId = -1;
  const holds = (handler: unknown, timeout: unknown): boolean =>
    typeof handler === "function" &&
    typeof timeout === "number" &&
    delays.includes(timeout) &&
    (from === null || (new Error().stack ?? "").includes(from));
  Object.defineProperty(window, "setTimeout", {
    configurable: true,
    writable: true,
    value: (
      handler: unknown,
      timeout: unknown,
      ...rest: unknown[]
    ): unknown => {
      if (holds(handler, timeout) && typeof handler === "function") {
        const id = nextId;
        nextId -= 1;
        held.set(id, {
          id,
          delay: typeof timeout === "number" ? timeout : 0,
          run: () => {
            Reflect.apply(handler, undefined, rest);
          },
        });
        first.resolve();
        return id;
      }
      return Reflect.apply(realSet, window, [handler, timeout, ...rest]);
    },
  });
  Object.defineProperty(window, "clearTimeout", {
    configurable: true,
    writable: true,
    value: (id: unknown): void => {
      if (typeof id === "number" && held.delete(id)) return;
      Reflect.apply(realClear, window, [id]);
    },
  });
  return {
    firstCaptured: first.promise,
    pending: (delay) =>
      Array.from(held.values()).filter((timer) => timer.delay === delay).length,
    fire: (delay) => {
      const due = Array.from(held.values()).filter(
        (timer) => timer.delay === delay,
      );
      for (const timer of due) {
        held.delete(timer.id);
        timer.run();
      }
      return due.length;
    },
    fireOne: (delay) => {
      const due = Array.from(held.values()).find(
        (timer) => timer.delay === delay,
      );
      if (due === undefined) return false;
      held.delete(due.id);
      due.run();
      return true;
    },
    restore: () => {
      if (setDescriptor === undefined)
        Reflect.deleteProperty(window, "setTimeout");
      else Object.defineProperty(window, "setTimeout", setDescriptor);
      if (clearDescriptor === undefined)
        Reflect.deleteProperty(window, "clearTimeout");
      else Object.defineProperty(window, "clearTimeout", clearDescriptor);
      held.clear();
    },
  };
}
