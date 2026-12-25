/**
 * The part of `idb-keyval` the shared stores use, over SQLite: the phone has no
 * IndexedDB. Bytes are kept as they are and everything else as JSON. Reading by
 * range or cursor is not here, so `getAll` and `openCursor` are not functions.
 */
import { openDatabaseAsync, type SQLiteDatabase } from "expo-sqlite";

type Key = string | number | readonly Key[];

class Transaction {
  /** The shared stores close their connection when another window asks. */
  readonly db = { onversionchange: null, close: () => undefined };
  private last: Promise<unknown> = Promise.resolve();

  /**
   * Runs requests in the order they are made. One that fails fails the rest, as
   * an aborted transaction does.
   */
  request<T>(run: () => Promise<T>): Promise<T> {
    const next = this.last.then(run);
    this.last = next;
    return next;
  }

  async settled(): Promise<void> {
    await this.last;
  }
}

interface Row {
  readonly json: string | null;
  readonly bytes: Uint8Array | null;
}

function decode({ json, bytes }: Row): unknown {
  if (bytes !== null) return bytes;
  return json === null ? undefined : JSON.parse(json);
}

function refuseBinary(_key: string, value: unknown): unknown {
  if (
    value instanceof Map ||
    value instanceof Set ||
    value instanceof Blob ||
    value instanceof ArrayBuffer ||
    ArrayBuffer.isView(value)
  ) {
    throw new TypeError("JSON cannot hold the bytes, map or set in this value");
  }
  return value;
}

class ObjectStore {
  readonly transaction = new Transaction();

  constructor(
    private readonly database: SQLiteDatabase,
    private readonly name: string,
  ) {}

  get(key: Key): Promise<unknown> {
    return this.transaction.request(async () => {
      const row = await this.database.getFirstAsync<Row>(
        "SELECT json, bytes FROM entries WHERE store = ? AND key = ?",
        [this.name, JSON.stringify(key)],
      );
      return row === null ? undefined : decode(row);
    });
  }

  put(value: unknown, key: Key): Promise<unknown> {
    const bytes = value instanceof Uint8Array ? value : null;
    const json =
      bytes === null ? (JSON.stringify(value, refuseBinary) ?? null) : null;
    return this.transaction.request(() =>
      this.database.runAsync(
        "INSERT OR REPLACE INTO entries (store, key, json, bytes) VALUES (?, ?, ?, ?)",
        [this.name, JSON.stringify(key), json, bytes],
      ),
    );
  }

  delete(key: Key): Promise<unknown> {
    return this.transaction.request(() =>
      this.database.runAsync(
        "DELETE FROM entries WHERE store = ? AND key = ?",
        [this.name, JSON.stringify(key)],
      ),
    );
  }

  keys(): Promise<Key[]> {
    return this.transaction.request(async () => {
      const rows = await this.database.getAllAsync<{ readonly key: string }>(
        "SELECT key FROM entries WHERE store = ? ORDER BY key",
        [this.name],
      );
      return rows.map((row): Key => JSON.parse(row.key));
    });
  }

  entries(): Promise<[Key, unknown][]> {
    return this.transaction.request(async () => {
      const rows = await this.database.getAllAsync<
        Row & { readonly key: string }
      >("SELECT key, json, bytes FROM entries WHERE store = ? ORDER BY key", [
        this.name,
      ]);
      return rows.map((row): [Key, unknown] => [
        JSON.parse(row.key),
        decode(row),
      ]);
    });
  }
}

type UseStore = <T>(
  mode: "readonly" | "readwrite",
  callback: (store: ObjectStore) => T | PromiseLike<T>,
) => Promise<T>;

let opened: Promise<SQLiteDatabase> | null = null;

async function open(): Promise<SQLiteDatabase> {
  const database = await openDatabaseAsync("stores");
  await database.execAsync(
    "CREATE TABLE IF NOT EXISTS entries (store TEXT NOT NULL, key TEXT NOT NULL, json TEXT, bytes BLOB, PRIMARY KEY (store, key))",
  );
  return database;
}

function connect(): Promise<SQLiteDatabase> {
  opened ??= open().catch((error: unknown) => {
    opened = null;
    throw error;
  });
  return opened;
}

const ignore = () => undefined;
let turn: Promise<unknown> = Promise.resolve();

export function createStore(databaseName: string, storeName: string): UseStore {
  return <T>(
    mode: "readonly" | "readwrite",
    callback: (store: ObjectStore) => T | PromiseLike<T>,
  ): Promise<T> => {
    async function run(): Promise<T> {
      const database = await connect();
      const store = new ObjectStore(database, `${databaseName}/${storeName}`);
      async function work(): Promise<T> {
        try {
          return await callback(store);
        } finally {
          await store.transaction.settled();
        }
      }
      if (mode === "readonly") return work();
      let result: Promise<T> = Promise.reject(new Error("Not run"));
      result.catch(ignore);
      await database.withTransactionAsync(async () => {
        result = work();
        await result;
      });
      return result;
    }
    // One connection has one transaction, so every caller waits its turn.
    const next = turn.then(run);
    turn = next.then(ignore, ignore);
    return next;
  };
}

/** Forgets every store. Not part of `idb-keyval`: for clearing local state. */
export async function clearStores(): Promise<void> {
  const database = await connect();
  await database.runAsync("DELETE FROM entries");
}

export function promisifyRequest(
  request: Transaction | Promise<unknown>,
): Promise<unknown> {
  return request instanceof Transaction ? request.settled() : request;
}

export function get(key: Key, store: UseStore): Promise<unknown> {
  return store("readonly", (entries) => entries.get(key));
}

export async function set(
  key: Key,
  value: unknown,
  store: UseStore,
): Promise<void> {
  await store("readwrite", (entries) => entries.put(value, key));
}

export async function del(key: Key, store: UseStore): Promise<void> {
  await store("readwrite", (entries) => entries.delete(key));
}

export function keys(store: UseStore): Promise<Key[]> {
  return store("readonly", (entries) => entries.keys());
}

export function entries(store: UseStore): Promise<[Key, unknown][]> {
  return store("readonly", (all) => all.entries());
}
