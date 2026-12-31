/**
 * An IndexedDB over the installed one in which chosen write transactions on a
 * store abort after their requests are made, as a full disk or a closed
 * connection would end them. Everything else is the real database.
 */
export interface FaultyIndexedDb {
  /**
   * From now on, `fails(n)` says whether the nth (from 1) write transaction on
   * the store opened after this call aborts.
   */
  readonly arm: (fails: (write: number) => boolean) => void;
  /**
   * Like `arm`, but a failing write transaction aborts once its cursor over
   * the store has reached its end, as a transaction does that fails after the
   * records were read.
   */
  readonly armAfterRead: (fails: (write: number) => boolean) => void;
  /** Write transactions on the store opened since `arm`. */
  readonly writes: () => number;
  /** What each of those asked for, in their order. */
  readonly durabilities: () => readonly IDBTransactionDurability[];
  /** Park the next store write inside its transaction until released. */
  readonly holdNextWrite: () => {
    readonly parked: () => boolean;
    readonly whenParked: Promise<void>;
    readonly release: () => void;
  };
  /** The next `indexedDB.open` ends with its request's error, once. */
  readonly failNextOpen: () => void;
  /** The next open of `databaseName` ends with its request's error, once. */
  readonly failNextOpenFor: (databaseName: string) => void;
  /**
   * The browser closes every connection opened so far: starting a transaction
   * on one throws `InvalidStateError`. With `notify`, each connection's
   * `onclose` is called, as a browser does when it closes one unasked.
   */
  readonly dropConnections: (notify: boolean) => void;
  readonly restore: () => void;
}

/** A member of `target`, a method callable on the proxy as it is on `target`. */
function boundMember(target: object, property: string | symbol): unknown {
  const value: unknown = Reflect.get(target, property, target);
  if (typeof value !== "function") return value;
  return (...args: unknown[]): unknown => Reflect.apply(value, target, args);
}

function isDatabase(value: unknown): value is IDBDatabase {
  return (
    typeof value === "object" &&
    value !== null &&
    "transaction" in value &&
    "objectStoreNames" in value
  );
}

/** Must be installed before the code under test opens its database. */
export function installFaultyIndexedDb(store: string): FaultyIndexedDb {
  const real = globalThis.indexedDB;
  let writes = 0;
  let durabilities: IDBTransactionDurability[] = [];
  let fails: ((write: number) => boolean) | null = null;
  let failsAfterRead: ((write: number) => boolean) | null = null;
  const wrapped = new WeakMap<IDBDatabase, IDBDatabase>();
  const connections = new Set<IDBDatabase>();
  const dropped = new WeakSet<IDBDatabase>();
  let openFails = false;
  const failingOpens = new Set<string>();
  let nextWriteGate: {
    released: boolean;
    parked: boolean;
    readonly onParked: () => void;
  } | null = null;

  /** The transaction, aborting when a cursor of its store reaches its end. */
  const abortAfterRead = (transaction: IDBTransaction): IDBTransaction =>
    new Proxy(transaction, {
      get: (target, property) => {
        if (property !== "objectStore") return boundMember(target, property);
        return (name: string): IDBObjectStore => {
          const objectStore = target.objectStore(name);
          return new Proxy(objectStore, {
            get: (inner, key) => {
              if (key !== "openCursor") return boundMember(inner, key);
              return (
                range: IDBValidKey | IDBKeyRange | null | undefined,
                direction: IDBCursorDirection | undefined,
              ): IDBRequest => {
                const request = inner.openCursor(range, direction);
                request.addEventListener("success", () => {
                  if (request.result === null) target.abort();
                });
                return request;
              };
            },
          });
        };
      },
    });

  const wrapDatabase = (db: IDBDatabase): IDBDatabase => {
    const known = wrapped.get(db);
    if (known !== undefined) return known;
    connections.add(db);
    const proxy = new Proxy(db, {
      get: (target, property) => {
        if (property === "transaction") {
          return (
            names: string | string[],
            mode: IDBTransactionMode | undefined,
            options: IDBTransactionOptions | undefined,
          ): IDBTransaction => {
            if (dropped.has(target))
              throw new DOMException(
                "The database connection is closing.",
                "InvalidStateError",
              );
            const transaction = target.transaction(names, mode, options);
            const touches = (Array.isArray(names) ? names : [names]).includes(
              store,
            );
            if (mode === "readwrite" && touches) {
              writes += 1;
              durabilities.push(options?.durability ?? "default");
              if (fails?.(writes) === true)
                queueMicrotask(() => transaction.abort());
              else if (failsAfterRead?.(writes) === true)
                return abortAfterRead(transaction);
              else if (nextWriteGate !== null) {
                const gate = nextWriteGate;
                nextWriteGate = null;
                const objectStore = transaction.objectStore(store);
                const keepAlive = (): void => {
                  const request = objectStore.get(0);
                  request.onsuccess = () => {
                    if (!gate.parked) {
                      gate.parked = true;
                      gate.onParked();
                    }
                    if (!gate.released) keepAlive();
                  };
                };
                keepAlive();
              }
            }
            return transaction;
          };
        }
        return boundMember(target, property);
      },
      set: (target, property, value: unknown) =>
        Reflect.set(target, property, value, target),
    });
    wrapped.set(db, proxy);
    return proxy;
  };

  const factory = new Proxy(real, {
    get: (target, property) => {
      if (property === "open") {
        return (
          name: string,
          version: number | undefined,
        ): IDBOpenDBRequest => {
          const request = target.open(name, version);
          const refused = openFails || failingOpens.delete(name);
          openFails = false;
          if (refused)
            // The real open finishes unseen, and its connection is let go.
            request.addEventListener("success", () => request.result.close());
          return new Proxy(request, {
            get: (inner, key) => {
              if (refused && key === "error")
                return new DOMException(
                  "The open was refused.",
                  "UnknownError",
                );
              if (key === "result") {
                const db: unknown = Reflect.get(inner, key, inner);
                return isDatabase(db) ? wrapDatabase(db) : db;
              }
              return boundMember(inner, key);
            },
            set: (inner, key, value: unknown) => {
              if (refused && key === "onsuccess") return true;
              if (refused && key === "onerror" && typeof value === "function")
                queueMicrotask(() => {
                  Reflect.apply(value, inner, [new Event("error")]);
                });
              return Reflect.set(inner, key, value, inner);
            },
          });
        };
      }
      return boundMember(target, property);
    },
  });
  Object.defineProperty(globalThis, "indexedDB", {
    configurable: true,
    writable: true,
    value: factory,
  });
  return {
    arm: (next) => {
      writes = 0;
      durabilities = [];
      fails = next;
    },
    armAfterRead: (next) => {
      writes = 0;
      durabilities = [];
      failsAfterRead = next;
    },
    writes: () => writes,
    durabilities: () => durabilities,
    holdNextWrite: () => {
      const parkedDeferred = Promise.withResolvers<void>();
      const gate = {
        released: false,
        parked: false,
        onParked: parkedDeferred.resolve,
      };
      nextWriteGate = gate;
      return {
        parked: () => gate.parked,
        whenParked: parkedDeferred.promise,
        release: () => {
          gate.released = true;
        },
      };
    },
    failNextOpen: () => {
      openFails = true;
    },
    failNextOpenFor: (databaseName) => {
      failingOpens.add(databaseName);
    },
    dropConnections: (notify) => {
      for (const db of connections) {
        dropped.add(db);
        if (notify) db.onclose?.call(db, new Event("close"));
      }
      connections.clear();
    },
    restore: () => {
      Object.defineProperty(globalThis, "indexedDB", {
        configurable: true,
        writable: true,
        value: real,
      });
    },
  };
}
