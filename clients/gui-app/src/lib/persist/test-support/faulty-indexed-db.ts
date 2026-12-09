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
   * the store has reached its end (a key cursor too), as a transaction does that
   * fails after the records were read.
   */
  readonly armAfterRead: (fails: (write: number) => boolean) => void;
  /**
   * Like `arm`, but a failing write transaction aborts with the error a full
   * disk gives: a `QuotaExceededError`.
   */
  readonly armQuota: (fails: (write: number) => boolean) => void;
  /** Write transactions on the store opened since `arm`. */
  readonly writes: () => number;
  /** The next `indexedDB.open` ends with its request's error, once. */
  readonly failNextOpen: () => void;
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
  let fails: ((write: number) => boolean) | null = null;
  let failsAfterRead: ((write: number) => boolean) | null = null;
  let failsWithQuota: ((write: number) => boolean) | null = null;
  const wrapped = new WeakMap<IDBDatabase, IDBDatabase>();
  const connections = new Set<IDBDatabase>();
  const dropped = new WeakSet<IDBDatabase>();
  let openFails = false;

  /** The transaction, aborting when a cursor of its store reaches its end. */
  const abortAfterRead = (transaction: IDBTransaction): IDBTransaction =>
    new Proxy(transaction, {
      get: (target, property) => {
        if (property !== "objectStore") return boundMember(target, property);
        return (name: string): IDBObjectStore => {
          const objectStore = target.objectStore(name);
          return new Proxy(objectStore, {
            get: (inner, key) => {
              if (key !== "openCursor" && key !== "openKeyCursor")
                return boundMember(inner, key);
              return (
                range: IDBValidKey | IDBKeyRange | null | undefined,
                direction: IDBCursorDirection | undefined,
              ): IDBRequest => {
                const request =
                  key === "openCursor"
                    ? inner.openCursor(range, direction)
                    : inner.openKeyCursor(range, direction);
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

  /**
   * The transaction, which a full disk ends once a record is put: its error is
   * a `QuotaExceededError`, and its put request fails with the abort.
   */
  const abortedForQuota = (transaction: IDBTransaction): IDBTransaction =>
    new Proxy(transaction, {
      get: (target, property) => {
        if (property === "error")
          return new DOMException("The disk is full.", "QuotaExceededError");
        if (property !== "objectStore") return boundMember(target, property);
        return (name: string): IDBObjectStore => {
          const objectStore = target.objectStore(name);
          return new Proxy(objectStore, {
            get: (inner, key) => {
              if (key !== "put") return boundMember(inner, key);
              return (
                value: unknown,
                at: IDBValidKey | undefined,
              ): IDBRequest => {
                const request = inner.put(value, at);
                queueMicrotask(() => target.abort());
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
              if (failsWithQuota?.(writes) === true)
                return abortedForQuota(transaction);
              if (fails?.(writes) === true)
                queueMicrotask(() => transaction.abort());
              else if (failsAfterRead?.(writes) === true)
                return abortAfterRead(transaction);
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
          const refused = openFails;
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
      fails = next;
    },
    armQuota: (next) => {
      writes = 0;
      failsWithQuota = next;
    },
    armAfterRead: (next) => {
      writes = 0;
      failsAfterRead = next;
    },
    writes: () => writes,
    failNextOpen: () => {
      openFails = true;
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
