/**
 * A `navigator.locks` that grants each name to one holder at a time and holds
 * it until the holder's callback settles or the test lets go of it. The test
 * lets go of a name to stand for the app instance that held it ending.
 */
export interface FakeWebLocks {
  /** Names granted and not yet released. */
  readonly heldNames: () => readonly string[];
  /** Number of lock-state reads, used to observe a held claim lookup. */
  readonly queryCalls: () => number;
  /** Lets go of `names`, as the instances that held them ending would. */
  readonly release: (names: readonly string[]) => void;
  readonly releaseAll: () => void;
  /** `query()` answers nothing until the returned function is called. */
  readonly holdQueries: () => () => void;
  /** A request is granted no lock until the returned function is called. */
  readonly holdGrants: () => () => void;
  /** Every request is refused (its promise rejects) until the returned function is called. */
  readonly refuseRequests: () => () => void;
  /** Calls `listener` with each name as it is granted, before its holder runs. */
  readonly onGrant: (listener: (name: string) => void) => void;
  /** From now on `answer` stands in for every request of a name with `prefix`. */
  readonly answerWith: (prefix: string, answer: () => Promise<never>) => void;
  /** `navigator.locks` is gone, as in a browser without Web Locks. */
  readonly remove: () => void;
  readonly restore: () => void;
}

interface Grant {
  readonly name: string;
  readonly end: () => void;
}

const NEXT_LOCK_CLIENT = Symbol.for("traycer.test.next-fake-web-lock-client");

export function nextFakeWebLocksClient(): void {
  const manager: unknown = navigator.locks;
  if (typeof manager !== "object" || manager === null) return;
  const next: unknown = Reflect.get(manager, NEXT_LOCK_CLIENT);
  if (typeof next === "function")
    Object.defineProperty(navigator, "locks", {
      configurable: true,
      value: Reflect.apply(next, undefined, []),
    });
}

export function installFakeWebLocks(): FakeWebLocks {
  const previous = Object.getOwnPropertyDescriptor(navigator, "locks");
  const granted = new Set<Grant>();
  const waiting = new Map<
    string,
    Array<{ readonly start: () => void; readonly cancel: () => void }>
  >();
  let queryGate: Promise<void> | null = null;
  let grantGate: Promise<void> | null = null;
  let refusing = false;
  let granting: ((name: string) => void) | null = null;
  let standIn: { prefix: string; answer: () => Promise<never> } | null = null;
  let generation = 0;
  let queries = 0;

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
    requestGeneration: number,
    callback: (lock: { readonly name: string }) => unknown,
  ): Promise<unknown> =>
    new Promise((resolve, reject) => {
      const start = (): void => {
        if (requestGeneration !== generation) {
          reject(new Error("the test window ended"));
          return;
        }
        let ended = false;
        const entry: Grant = {
          name,
          end: () => {
            if (ended) return;
            ended = true;
            granted.delete(entry);
            resolve(undefined);
            waiting.get(name)?.shift()?.start();
          },
        };
        granted.add(entry);
        Promise.resolve()
          .then(() => {
            granting?.(name);
            return callback({ name });
          })
          .then(
            (value) => {
              if (ended) return;
              ended = true;
              granted.delete(entry);
              resolve(value);
              waiting.get(name)?.shift()?.start();
            },
            (error: unknown) => {
              if (ended) return;
              ended = true;
              granted.delete(entry);
              reject(error instanceof Error ? error : new Error("lock failed"));
              waiting.get(name)?.shift()?.start();
            },
          );
      };
      const launch = (): void => {
        if (holder(name) === undefined) {
          start();
          return;
        }
        const queue = waiting.get(name) ?? [];
        queue.push({
          start,
          cancel: () => reject(new Error("the test window ended")),
        });
        waiting.set(name, queue);
      };
      if (grantGate === null) launch();
      else void grantGate.then(launch);
    });

  const makeClient = (clientGeneration: number): object => ({
    [NEXT_LOCK_CLIENT]: () => makeClient(generation),
    request: (
      name: string,
      second: unknown,
      third: unknown,
    ): Promise<unknown> => {
      if (clientGeneration !== generation)
        return Promise.reject(new Error("the test window ended"));
      if (standIn !== null && name.startsWith(standIn.prefix))
        return standIn.answer();
      if (refusing) return Promise.reject(new Error("the lock was refused"));
      const callback = typeof second === "function" ? second : third;
      if (typeof callback !== "function") {
        throw new TypeError("a lock request needs a callback");
      }
      const ifAvailable =
        typeof second === "object" &&
        second !== null &&
        "ifAvailable" in second &&
        second.ifAvailable === true;
      return ifAvailable && holder(name) !== undefined
        ? Promise.resolve(Reflect.apply(callback, undefined, [null]))
        : grant(name, clientGeneration, (lock) =>
            Reflect.apply(callback, undefined, [lock]),
          );
    },
    query: async (): Promise<{
      held: { name: string; mode: "exclusive"; clientId: string }[];
      pending: { name: string; mode: "exclusive"; clientId: string }[];
    }> => {
      if (clientGeneration !== generation) return { held: [], pending: [] };
      queries += 1;
      await queryGate;
      if (clientGeneration !== generation) return { held: [], pending: [] };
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
  });
  const manager = makeClient(generation);
  Object.defineProperty(navigator, "locks", {
    configurable: true,
    value: manager,
  });

  return {
    heldNames: () => Array.from(granted, ({ name }) => name),
    queryCalls: () => queries,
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
    onGrant: (listener) => {
      granting = listener;
    },
    answerWith: (prefix, answer) => {
      standIn = { prefix, answer };
    },
    remove: () => {
      Object.defineProperty(navigator, "locks", {
        configurable: true,
        value: undefined,
      });
    },
    releaseAll: () => {
      generation += 1;
      for (const queue of waiting.values())
        for (const request of queue) request.cancel();
      waiting.clear();
      for (const entry of Array.from(granted)) entry.end();
    },
    restore: () => {
      if (previous === undefined) Reflect.deleteProperty(navigator, "locks");
      else Object.defineProperty(navigator, "locks", previous);
    },
  };
}
