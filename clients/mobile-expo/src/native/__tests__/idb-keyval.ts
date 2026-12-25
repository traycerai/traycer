/** `idb-keyval` for tests, which have neither IndexedDB nor the phone's SQLite. */
interface ObjectStore {
  readonly transaction: { readonly db: object };
  get(key: unknown): Promise<unknown>;
  put(value: unknown, key: unknown): Promise<void>;
  delete(key: unknown): Promise<void>;
  entries(): Promise<[unknown, unknown][]>;
}

type UseStore = <T>(
  mode: "readonly" | "readwrite",
  callback: (store: ObjectStore) => T | PromiseLike<T>,
) => Promise<T>;

const databases = new Map<string, Map<string, unknown>>();

export function createStore(database: string, name: string): UseStore {
  const values =
    databases.get(`${database}/${name}`) ?? new Map<string, unknown>();
  databases.set(`${database}/${name}`, values);
  const store: ObjectStore = {
    transaction: { db: {} },
    get: async (key) => values.get(JSON.stringify(key)),
    put: async (value, key) => void values.set(JSON.stringify(key), value),
    delete: async (key) => void values.delete(JSON.stringify(key)),
    entries: async () =>
      [...values].map(([key, value]) => [JSON.parse(key), value]),
  };
  return async (_mode, callback) => callback(store);
}

export function get(key: unknown, store: UseStore): Promise<unknown> {
  return store("readonly", (all) => all.get(key));
}
export function set(key: unknown, value: unknown, store: UseStore) {
  return store("readwrite", (all) => all.put(value, key));
}
export function del(key: unknown, store: UseStore) {
  return store("readwrite", (all) => all.delete(key));
}
export function entries(store: UseStore): Promise<[unknown, unknown][]> {
  return store("readonly", (all) => all.entries());
}
export async function keys(store: UseStore): Promise<unknown[]> {
  return (await entries(store)).map(([key]) => key);
}
export async function promisifyRequest(request: unknown): Promise<unknown> {
  return request;
}
