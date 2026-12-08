/**
 * A `navigator.locks` that grants each name to one holder at a time and holds
 * it until the holder's callback settles or the test lets go of it. The test
 * lets go of a name to stand for the app instance that held it ending.
 */
export interface FakeWebLocks {
  /** Names granted and not yet released. */
  readonly heldNames: () => readonly string[];
  /** Lets go of `names`, as the instances that held them ending would. */
  readonly release: (names: readonly string[]) => void;
  readonly releaseAll: () => void;
  /** `query()` answers nothing until the returned function is called. */
  readonly holdQueries: () => () => void;
  /** A request is granted no lock until the returned function is called. */
  readonly holdGrants: () => () => void;
  /** Every request is refused (its promise rejects) until the returned function is called. */
  readonly refuseRequests: () => () => void;
  /** `navigator.locks` is gone, as in a browser without Web Locks. */
  readonly remove: () => void;
  readonly restore: () => void;
}

interface Grant {
  readonly name: string;
  readonly end: () => void;
}

export function installFakeWebLocks(): FakeWebLocks {
  const previous = Object.getOwnPropertyDescriptor(navigator, "locks");
  const granted = new Set<Grant>();
  const waiting = new Map<string, Array<() => void>>();
  let queryGate: Promise<void> | null = null;
  let grantGate: Promise<void> | null = null;
  let refusing = false;

  function hold(set: (gate: Promise<void> | null) => void): () => void {
    const gate = Promise.withResolvers<void>();
    set(gate.promise);
    return () => {
      set(null);
      gate.resolve();
    };
  }

  const holder = (name: string): Grant | undefined =>
    Array.from(granted).find((grant) => grant.name === name);

  const grant = (
    name: string,
    callback: (lock: { readonly name: string }) => unknown,
  ): Promise<unknown> =>
    new Promise((resolve, reject) => {
      const start = (): void => {
        let ended = false;
        const entry: Grant = {
          name,
          end: () => {
            if (ended) return;
            ended = true;
            granted.delete(entry);
            resolve(undefined);
            waiting.get(name)?.shift()?.();
          },
        };
        granted.add(entry);
        Promise.resolve()
          .then(() => callback({ name }))
          .then(
            (value) => {
              if (ended) return;
              ended = true;
              granted.delete(entry);
              resolve(value);
              waiting.get(name)?.shift()?.();
            },
            (error: unknown) => {
              if (ended) return;
              ended = true;
              granted.delete(entry);
              reject(error instanceof Error ? error : new Error("lock failed"));
              waiting.get(name)?.shift()?.();
            },
          );
      };
      const launch = (): void => {
        if (holder(name) === undefined) {
          start();
          return;
        }
        const queue = waiting.get(name) ?? [];
        queue.push(start);
        waiting.set(name, queue);
      };
      if (grantGate === null) launch();
      else void grantGate.then(launch);
    });

  const manager = {
    request: (
      name: string,
      second: unknown,
      third: unknown,
    ): Promise<unknown> => {
      if (refusing) return Promise.reject(new Error("the lock was refused"));
      const callback = typeof second === "function" ? second : third;
      if (typeof callback !== "function") {
        throw new TypeError("a lock request needs a callback");
      }
      return grant(name, (lock) => Reflect.apply(callback, undefined, [lock]));
    },
    query: async (): Promise<{
      held: { name: string; mode: "exclusive"; clientId: string }[];
      pending: { name: string; mode: "exclusive"; clientId: string }[];
    }> => {
      await queryGate;
      return {
        held: Array.from(granted, ({ name }) => ({
          name,
          mode: "exclusive" as const,
          clientId: "test",
        })),
        pending: Array.from(waiting, ([name, queue]) =>
          queue.map(() => ({
            name,
            mode: "exclusive" as const,
            clientId: "test",
          })),
        ).flat(),
      };
    },
  };
  Object.defineProperty(navigator, "locks", {
    configurable: true,
    value: manager,
  });

  return {
    heldNames: () => Array.from(granted, ({ name }) => name),
    release: (names) => {
      for (const entry of Array.from(granted)) {
        if (names.includes(entry.name)) entry.end();
      }
    },
    holdQueries: () =>
      hold((gate) => {
        queryGate = gate;
      }),
    holdGrants: () =>
      hold((gate) => {
        grantGate = gate;
      }),
    refuseRequests: () => {
      refusing = true;
      return () => {
        refusing = false;
      };
    },
    remove: () => {
      Object.defineProperty(navigator, "locks", {
        configurable: true,
        value: undefined,
      });
    },
    releaseAll: () => {
      for (const entry of Array.from(granted)) entry.end();
    },
    restore: () => {
      if (previous === undefined) Reflect.deleteProperty(navigator, "locks");
      else Object.defineProperty(navigator, "locks", previous);
    },
  };
}
