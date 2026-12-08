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
  /** Write transactions on the store opened since `arm`. */
  readonly writes: () => number;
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
  const wrapped = new WeakMap<IDBDatabase, IDBDatabase>();

  const wrapDatabase = (db: IDBDatabase): IDBDatabase => {
    const known = wrapped.get(db);
    if (known !== undefined) return known;
    const proxy = new Proxy(db, {
      get: (target, property) => {
        if (property === "transaction") {
          return (
            names: string | string[],
            mode: IDBTransactionMode | undefined,
            options: IDBTransactionOptions | undefined,
          ): IDBTransaction => {
            const transaction = target.transaction(names, mode, options);
            const touches = (Array.isArray(names) ? names : [names]).includes(
              store,
            );
            if (mode === "readwrite" && touches) {
              writes += 1;
              if (fails?.(writes) === true)
                queueMicrotask(() => transaction.abort());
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
          return new Proxy(request, {
            get: (inner, key) => {
              if (key === "result") {
                const db: unknown = Reflect.get(inner, key, inner);
                return isDatabase(db) ? wrapDatabase(db) : db;
              }
              return boundMember(inner, key);
            },
            set: (inner, key, value: unknown) =>
              Reflect.set(inner, key, value, inner),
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
    writes: () => writes,
    restore: () => {
      Object.defineProperty(globalThis, "indexedDB", {
        configurable: true,
        writable: true,
        value: real,
      });
    },
  };
}
