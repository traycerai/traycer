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
