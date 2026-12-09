/**
 * A reader of the held-body journal's database, over the installed
 * IndexedDB, with a connection of its own that it closes before it answers.
 */
/** The name Clear local app state deletes the journal by. */
const HELD_BODY_JOURNAL_DB_NAME = "traycer-gui-app:held-body-journal";
const HELD_BODY_JOURNAL_STORE = "cuts";

function failure(error: DOMException | null): Error {
  return error ?? new Error("the IndexedDB request failed");
}

/** Whether the database exists, without creating it. */
async function journalExists(): Promise<boolean> {
  const listed = await indexedDB.databases();
  return listed.some(({ name }) => name === HELD_BODY_JOURNAL_DB_NAME);
}

/** The keys of every record in the journal, in key order. */
export async function journalKeys(): Promise<readonly (readonly unknown[])[]> {
  if (!(await journalExists())) return [];
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const open = indexedDB.open(HELD_BODY_JOURNAL_DB_NAME);
    open.onsuccess = () => resolve(open.result);
    open.onerror = () => reject(failure(open.error));
  });
  try {
    if (!db.objectStoreNames.contains(HELD_BODY_JOURNAL_STORE)) return [];
    return await new Promise<readonly (readonly unknown[])[]>(
      (resolve, reject) => {
        const request = db
          .transaction(HELD_BODY_JOURNAL_STORE, "readonly")
          .objectStore(HELD_BODY_JOURNAL_STORE)
          .getAllKeys();
        request.onsuccess = () =>
          resolve(
            request.result.flatMap((key) => (Array.isArray(key) ? [key] : [])),
          );
        request.onerror = () => reject(failure(request.error));
      },
    );
  } finally {
    db.close();
  }
}

/**
 * Writes a second copy of every record in the journal under `writerId`, as a
 * crash between an instance's own record and a taken one being deleted leaves
 * the same update twice.
 */
export async function copyJournalRecordsTo(writerId: string): Promise<void> {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const open = indexedDB.open(HELD_BODY_JOURNAL_DB_NAME);
    open.onsuccess = () => resolve(open.result);
    open.onerror = () => reject(failure(open.error));
  });
  try {
    await new Promise<void>((resolve, reject) => {
      const transaction = db.transaction(HELD_BODY_JOURNAL_STORE, "readwrite");
      const store = transaction.objectStore(HELD_BODY_JOURNAL_STORE);
      const cursor = store.openCursor();
      cursor.onsuccess = () => {
        const at = cursor.result;
        if (at === null) return;
        const key: unknown = at.primaryKey;
        if (
          Array.isArray(key) &&
          key.every((part): part is string => typeof part === "string")
        ) {
          const parts: string[] = key;
          store.put(at.value, [
            ...parts.slice(0, 3),
            writerId,
            `${parts[4] ?? ""}-copy`,
          ]);
        }
        at.continue();
      };
      cursor.onerror = () => reject(failure(cursor.error));
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(failure(transaction.error));
    });
  } finally {
    db.close();
  }
}

const HELD_BODY_JOURNAL_IMAGE_STORE = "pending-images";

export interface JournalImage {
  readonly key: readonly unknown[];
  readonly value: unknown;
}

/** Every owed image the journal keeps: its key and its stored value. */
export async function journalImages(): Promise<readonly JournalImage[]> {
  if (!(await journalExists())) return [];
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const open = indexedDB.open(HELD_BODY_JOURNAL_DB_NAME);
    open.onsuccess = () => resolve(open.result);
    open.onerror = () => reject(failure(open.error));
  });
  try {
    if (!db.objectStoreNames.contains(HELD_BODY_JOURNAL_IMAGE_STORE)) return [];
    return await new Promise((resolve, reject) => {
      const store = db
        .transaction(HELD_BODY_JOURNAL_IMAGE_STORE, "readonly")
        .objectStore(HELD_BODY_JOURNAL_IMAGE_STORE);
      const keys = store.getAllKeys();
      const values = store.getAll();
      values.onsuccess = () => {
        const stored: unknown[] = values.result;
        resolve(
          keys.result.flatMap((key, index) =>
            Array.isArray(key) ? [{ key, value: stored[index] }] : [],
          ),
        );
      };
      values.onerror = () => reject(failure(values.error));
    });
  } finally {
    db.close();
  }
}
