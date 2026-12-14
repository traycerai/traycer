import { v4 as uuid } from "uuid";
import {
  changeOpeningDraft,
  destinationKey,
  purgesOpeningKey,
  type OpeningDraftPurge,
  openingDraftPartitionSchema,
  type DraftDestination,
  type OpeningDraftRequest,
  type OpeningDraftResult,
  type OpeningNote,
} from "@traycer-clients/shared/opening-chat-draft";
import { COMPOSER_DRAFTS_KEY } from "@traycer-clients/shared/draft-entry-operations";
import {
  accountWriteLifetimeCurrent,
  captureAccountWriteLifetime,
  desktopOpeningDraft,
  desktopPreferencesBridged,
  type AccountWriteLifetime,
} from "./preference-storage";
import { withAccountStorageLock } from "./account-storage-lock";

export const OPENING_DRAFT_DB_NAME = COMPOSER_DRAFTS_KEY + ":private";
const STORE = "notes";

const pageId = uuid();
const writerLock = (epoch: string) => OPENING_DRAFT_DB_NAME + ":" + epoch;
let browserQueue: Promise<unknown> = Promise.resolve();

function inBrowserQueue<T>(work: () => T | Promise<T>): Promise<T> {
  const next = browserQueue.then(work, work);
  browserQueue = next.then(
    () => undefined,
    () => undefined,
  );
  return next;
}

/** The browser releases a page's Web Locks even after an unclean exit. On
 * platforms without that proof, require an explicit release in IndexedDB. */
async function holdWriter(epoch: string, signal: AbortSignal): Promise<void> {
  const browser: { readonly locks?: LockManager } = navigator;
  if (!browser.locks || signal.aborted) return;
  const acquired = Promise.withResolvers<void>();
  void browser.locks
    .request(writerLock(epoch), async () => {
      acquired.resolve();
      if (signal.aborted) return;
      await new Promise<void>((resolve) => {
        signal.addEventListener("abort", () => resolve(), { once: true });
      });
    })
    .catch(acquired.reject);
  return acquired.promise;
}

function openNotes(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(OPENING_DRAFT_DB_NAME, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () =>
      reject(request.error ?? new Error("Draft storage unavailable"));
    request.onblocked = () => reject(new Error("Draft storage unavailable"));
  });
}

/** Older tabs still own the synchronous normal row and session-only canvas
 * evidence. No browser transaction can fence those writers. A note can be
 * recovered and chosen explicitly, never written over that row. */
async function browserDraft(
  request: OpeningDraftRequest,
  lifetime: AccountWriteLifetime,
  initial: OpeningNote | undefined,
): Promise<OpeningDraftResult> {
  const browser: { readonly locks?: LockManager } = navigator;
  const locks =
    request.action.kind === "begin" || request.action.kind === "recover"
      ? await browser.locks?.query()
      : undefined;
  const db = await openNotes();
  try {
    return await new Promise<OpeningDraftResult>((resolve, reject) => {
      const tx = db.transaction(STORE, "readwrite");
      const store = tx.objectStore(STORE);
      const key = destinationKey(request.scope);
      const read = store.get(key);
      let result: OpeningDraftResult = { kind: "stale" };
      tx.onabort = () => reject(tx.error ?? new Error("Draft not saved"));
      tx.oncomplete = () => resolve(result);
      read.onsuccess = () => {
        if (!accountWriteLifetimeCurrent(lifetime)) return;
        if (request.action.kind === "withdraw") {
          store.delete(key);
          result = { kind: "withdrawn" };
          return;
        }
        const data: unknown = read.result;
        const parsed = openingDraftPartitionSchema.safeParse({
          [key]: data ?? {},
        });
        if (!parsed.success) {
          tx.abort();
          return;
        }
        const change = changeOpeningDraft(parsed.data, request, {
          row: undefined,
          sidecars: [],
          initial,
          active: (_, note) =>
            !note.released &&
            (locks?.held?.some(
              (lock) => lock.name === writerLock(note.epoch),
            ) ??
              true),
        });
        result = change.result;
        if (result.kind === "opened" && !result.note.edited) return;
        if (change.partition !== parsed.data)
          store.put(change.partition[key], key);
      };
    });
  } finally {
    db.close();
  }
}

async function purgeBrowserDrafts(
  request: OpeningDraftPurge,
  lifetime: AccountWriteLifetime,
): Promise<void> {
  const db = await openNotes();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE, "readwrite");
      const store = tx.objectStore(STORE);
      const keys = store.getAllKeys();
      tx.onabort = () =>
        reject(tx.error ?? new Error("Draft purge unavailable"));
      tx.oncomplete = () => resolve();
      keys.onsuccess = () => {
        if (!accountWriteLifetimeCurrent(lifetime)) return;
        for (const key of keys.result) {
          if (typeof key === "string" && purgesOpeningKey(request, key))
            store.delete(key);
        }
      };
    });
  } finally {
    db.close();
  }
}

export function purgeTaskOpeningDrafts(epicId: string): Promise<void> {
  return purgeOpeningDrafts(epicId, null);
}

export async function purgeOpeningDrafts(
  epicId: string,
  chat: OpeningDraftPurge["chat"],
): Promise<void> {
  const lifetime = captureAccountWriteLifetime();
  const { accountId } = lifetime;
  if (!accountId) return;
  const request: OpeningDraftPurge = {
    purge: true,
    scope: { accountId, epicId },
    chat,
  };
  if (desktopPreferencesBridged()) await desktopOpeningDraft(request, lifetime);
  else
    await inBrowserQueue(() =>
      withAccountStorageLock(() => purgeBrowserDrafts(request, lifetime)),
    );
}

export interface OpeningDraftWriter {
  readonly scope: DraftDestination;
  readonly initial: OpeningNote;
  readonly unsaved: boolean;
  readonly recover?: (() => Promise<readonly string[]>) | undefined;
  readonly otherNotes?: boolean;
  readonly keep?: (note: OpeningNote) => Promise<boolean>;
  readonly save: (note: OpeningNote) => Promise<boolean>;
  readonly finish: (note: OpeningNote) => Promise<OpeningDraftResult>;
}

export async function openDraftWriter(
  scope: DraftDestination,
  pane: string,
  signal: AbortSignal,
): Promise<OpeningDraftWriter | null> {
  const lifetime = captureAccountWriteLifetime();
  const expired = () =>
    signal.aborted || !accountWriteLifetimeCurrent(lifetime);
  if (
    lifetime.accountId !== scope.accountId ||
    expired() ||
    scope.ownerUserId !== scope.accountId
  )
    return null;
  const desktop = desktopPreferencesBridged();
  const writer = desktop ? pane : JSON.stringify([pageId, pane]);
  const epoch = uuid();
  const draftId = uuid();
  let untouched: OpeningNote | undefined;
  const run = async (
    action: OpeningDraftRequest["action"],
  ): Promise<OpeningDraftResult> => {
    const request = { scope, writer, epoch, action };
    if (!accountWriteLifetimeCurrent(lifetime)) return { kind: "stale" };
    if (desktop) return desktopOpeningDraft(request, lifetime);
    return inBrowserQueue(() =>
      withAccountStorageLock(() => browserDraft(request, lifetime, untouched)),
    );
  };
  signal.addEventListener(
    "abort",
    () => {
      // Let layout cleanup submit the final IME edit before dropping its fence.
      queueMicrotask(() => {
        void run({
          kind: signal.reason === "withdrawn" ? "withdraw" : "release",
        }).catch(() => undefined);
      });
    },
    { once: true },
  );
  const opened = await (desktop ? Promise.resolve() : holdWriter(epoch, signal))
    .then(() => (expired() ? null : run({ kind: "begin", draftId })))
    .catch(() => null);
  if (expired() || (opened !== null && opened.kind !== "opened")) return null;
  const initial: OpeningNote = opened?.note ?? {
    epoch,
    draftId,
    sequence: 0,
    edited: false,
    baseDraftId: null,
    baseToken: null,
    text: "",
    selection: null,
    separate: true,
    unverified: true,
  };
  if (!desktop && opened && !initial.edited) untouched = initial;
  return {
    scope,
    initial,
    async recover() {
      if (expired() || opened === null) return [];
      const result = await run({ kind: "recover" });
      return !expired() && result.kind === "recovered" ? result.notes : [];
    },
    otherNotes: opened?.otherNotes === true,
    unsaved: opened === null,
    async keep(note) {
      if (expired() || note.epoch !== epoch) return false;
      const kept = await run({
        kind: "keep",
        sequence: note.sequence,
        draftId: note.draftId,
      }).catch(() => null);
      return !expired() && kept?.kind === "saved";
    },
    async save(note) {
      // Layout cleanup flushes a final IME word while leaving. The writer
      // epoch and account lifetime still fence it from a later opening.
      if (
        (signal.aborted && signal.reason === "withdrawn") ||
        note.epoch !== epoch
      )
        return false;
      const { text, selection, sequence, edited } = note;
      const result = await run({
        kind: "save",
        edit: { text, selection, sequence, edited },
      }).catch(() => null);
      if (result?.kind !== "saved") return false;
      untouched = undefined;
      return true;
    },
    async finish(note) {
      if (signal.aborted || note.epoch !== epoch) return { kind: "stale" };
      if (opened === null)
        return { kind: note.edited ? "conflict" : "unchanged" };
      return run({
        kind: "finish",
        sequence: note.sequence,
        draftId: note.draftId,
      });
    },
  };
}
