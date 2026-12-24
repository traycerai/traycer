/**
 * A reader of the held-body journal's database, over the installed
 * IndexedDB, with a connection of its own that it closes before it answers.
 */
import { z } from "zod";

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

/** The keys of the logical batches in the journal, in key order. */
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
            request.result.flatMap((key) =>
              Array.isArray(key) && key.length === 5 ? [key] : [],
            ),
          );
        request.onerror = () => reject(failure(request.error));
      },
    );
  } finally {
    db.close();
  }
}

const headerSchema = z.record(z.string(), z.unknown());
const placesSchema = z.array(
  z.array(z.object({ docGuid: z.string(), as: z.unknown() })),
);

/** What the journal notes of each edit's places, batch by batch. */
export async function journalPlaces() {
  return (await journalHeaders()).flatMap(({ placed }) =>
    placesSchema.parse(placed ?? []),
  );
}

function isHeaderKey(key: IDBValidKey): boolean {
  return Array.isArray(key) && key.length === 5;
}

/** Hands every batch's header to `change` and writes back what it answers. */
export async function editJournalHeaders(
  change: (header: Record<string, unknown>) => Record<string, unknown>,
): Promise<void> {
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
        if (isHeaderKey(at.primaryKey))
          store.put(change(headerSchema.parse(at.value)), at.primaryKey);
        at.continue();
      };
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(failure(transaction.error));
    });
  } finally {
    db.close();
  }
}

/** Leaves the records as an app keeps them that notes no places. */
export function forgetPlaces(): Promise<void> {
  return editJournalHeaders((header) =>
    Object.fromEntries(
      Object.entries(header).filter(
        ([name]) => name !== "placed" && name !== "notesEveryPlace",
      ),
    ),
  );
}

/** The headers of the logical batches in the journal, in key order. */
export async function journalHeaders(): Promise<
  readonly Record<string, unknown>[]
> {
  const headers: Record<string, unknown>[] = [];
  if (await journalExists())
    await editJournalHeaders((header) => {
      headers.push(header);
      return header;
    });
  return headers;
}

/**
 * Writes a second copy of each complete batch under `writerId`, as a crash
 * between an instance's own record and a taken one being deleted leaves the
 * same update twice.
 */
export async function copyJournalRecordsTo(writerId: string): Promise<void> {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const open = indexedDB.open(HELD_BODY_JOURNAL_DB_NAME);
    open.onsuccess = () => resolve(open.result);
    open.onerror = () => reject(failure(open.error));
  });
  try {
    const source = await new Promise<
      readonly { key: IDBValidKey; value: unknown }[]
    >((resolve, reject) => {
      const records: { key: IDBValidKey; value: unknown }[] = [];
      const transaction = db.transaction(HELD_BODY_JOURNAL_STORE, "readonly");
      const cursor = transaction
        .objectStore(HELD_BODY_JOURNAL_STORE)
        .openCursor();
      cursor.onsuccess = () => {
        const at = cursor.result;
        if (at === null) return;
        const key = at.primaryKey;
        if (Array.isArray(key) && (key.length === 5 || key.length === 6))
          records.push({ key, value: at.value });
        at.continue();
      };
      cursor.onerror = () => reject(failure(cursor.error));
      transaction.oncomplete = () => resolve(records);
      transaction.onerror = () => reject(failure(transaction.error));
    });
    await new Promise<void>((resolve, reject) => {
      const transaction = db.transaction(HELD_BODY_JOURNAL_STORE, "readwrite");
      const store = transaction.objectStore(HELD_BODY_JOURNAL_STORE);
      for (const { key, value } of source) {
        if (!Array.isArray(key) || typeof key[4] !== "string") continue;
        store.put(value, [
          ...key.slice(0, 3),
          writerId,
          key[4] + "-copy",
          ...key.slice(5),
        ]);
      }
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(failure(transaction.error));
    });
  } finally {
    db.close();
  }
}
