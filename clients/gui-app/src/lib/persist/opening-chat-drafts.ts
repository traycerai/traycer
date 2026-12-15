import { v4 as uuid } from "uuid";
import {
  changeOpeningDraft,
  destinationKey,
  draftDestinationId,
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
  subscribeAccountPreferences,
  type AccountWriteLifetime,
} from "./preference-storage";
import { withAccountStorageLock } from "./account-storage-lock";

export const OPENING_DRAFT_DB_NAME = COMPOSER_DRAFTS_KEY + ":private";
const STORE = "notes";

const pageId = uuid();

// Only the original pane on this page can resume an unsaved edit. A fresh
// epoch fences late edits from the previous editor.
interface PageWriter {
  epoch: string;
  note: OpeningNote | undefined;
  pending?: Promise<OpeningDraftResult | null>;
}
const pageWriters = new Map<string, Map<string, PageWriter>>();
let stopWatchingAccount: (() => void) | undefined;

function claimPageWriter(key: string, writer: string, epoch: string) {
  stopWatchingAccount ??= subscribeAccountPreferences(() => {
    pageWriters.clear();
    stopWatchingAccount?.();
    stopWatchingAccount = undefined;
  });
  const writers = pageWriters.get(key) ?? new Map<string, PageWriter>();
  const slot: PageWriter = writers.get(writer) ?? { epoch, note: undefined };
  slot.epoch = epoch;
  writers.set(writer, slot);
  pageWriters.set(key, writers);
  let released = false;
  const ownsSlot = () => pageWriters.get(key)?.get(writer)?.epoch === epoch;
  const current = () => !released && ownsSlot();
  async function resume(signal: AbortSignal) {
    // A fast return can overlap the last IndexedDB transaction. Prefer its
    // durable result and only carry the note forward if that write failed.
    if (slot.pending) await slot.pending;
    if (!current()) return;
    if (slot.note) slot.note = { ...slot.note, epoch };
    else await holdWriter(epoch, signal);
  }
  function release() {
    released = true;
    if (!ownsSlot() || slot.note) return;
    writers.delete(writer);
    if (writers.size === 0) pageWriters.delete(key);
  }
  return { slot, current, resume, release };
}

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
  else {
    for (const key of pageWriters.keys()) {
      if (purgesOpeningKey(request, key)) pageWriters.delete(key);
    }
    await inBrowserQueue(() =>
      withAccountStorageLock(() => purgeBrowserDrafts(request, lifetime)),
    );
  }
}

/** One opening's grant to draft at its destination, while it lasts. */
export interface OpeningGrant {
  readonly current: () => boolean;
}

/**
 * The grant each destination is drafted under now: one per opened writer,
 * gone when its pane's grant ends (the writer's signal aborts) or its account
 * write lifetime lapses. A later grant at the same destination is another
 * object, so nothing proved under one carries into the next.
 */
const liveOpeningGrants = new Map<string, OpeningGrant>();

export function currentOpeningGrant(
  destinationId: string,
): OpeningGrant | null {
  const grant = liveOpeningGrants.get(destinationId);
  return grant !== undefined && grant.current() ? grant : null;
}

export interface OpeningDraftWriter {
  readonly scope: DraftDestination;
  readonly initial: OpeningNote;
  readonly unsaved: boolean;
  readonly retained?: (note: OpeningNote) => boolean;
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
  if (
    lifetime.accountId !== scope.accountId ||
    signal.aborted ||
    scope.ownerUserId !== scope.accountId
  )
    return null;
  const desktop = desktopPreferencesBridged();
  const writer = desktop ? pane : JSON.stringify([pageId, pane]);
  const epoch = uuid();
  const draftId = uuid();
  const page = desktop
    ? null
    : claimPageWriter(destinationKey(scope), writer, epoch);
  const current = () =>
    accountWriteLifetimeCurrent(lifetime) && page?.current() !== false;
  const expired = () => signal.aborted || !current();
  let untouched: OpeningNote | undefined;
  const run = async (
    action: OpeningDraftRequest["action"],
  ): Promise<OpeningDraftResult> => {
    const request = { scope, writer, epoch, action };
    if (!accountWriteLifetimeCurrent(lifetime)) return { kind: "stale" };
    if (desktop) return desktopOpeningDraft(request, lifetime);
    const result = await inBrowserQueue(() =>
      withAccountStorageLock(() => browserDraft(request, lifetime, untouched)),
    );
    if (result.kind === "opened" && !result.note.edited)
      untouched = result.note;
    return result;
  };
  signal.addEventListener(
    "abort",
    () => {
      if (page && signal.reason === "withdrawn" && current())
        pageWriters.delete(destinationKey(scope));
      // Let layout cleanup submit the final IME edit before dropping its fence.
      queueMicrotask(() => {
        page?.release();
        void run({
          kind: signal.reason === "withdrawn" ? "withdraw" : "release",
        }).catch(() => undefined);
      });
    },
    { once: true },
  );
  const opened = await (page ? page.resume(signal) : Promise.resolve())
    .then(() =>
      expired() || page?.slot.note ? null : run({ kind: "begin", draftId }),
    )
    .catch(() => null);
  if (expired() || (opened !== null && opened.kind !== "opened")) return null;
  const grantKey = draftDestinationId(scope);
  const grant: OpeningGrant = { current: () => !expired() };
  liveOpeningGrants.set(grantKey, grant);
  signal.addEventListener(
    "abort",
    () => {
      if (liveOpeningGrants.get(grantKey) === grant)
        liveOpeningGrants.delete(grantKey);
    },
    { once: true },
  );
  const initial: OpeningNote = page?.slot.note ??
    opened?.note ?? {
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
  let latestSequence = initial.sequence;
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
    retained: (note) => !expired() && page?.slot.note === note,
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
        note.epoch !== epoch ||
        !current()
      )
        return false;
      if (page) {
        if (note.sequence <= latestSequence || note.draftId !== initial.draftId)
          return false;
        latestSequence = note.sequence;
        page.slot.note = note;
        if (opened === null) return false;
      }
      const { text, selection, sequence, edited } = note;
      const pending = run({
        kind: "save",
        edit: { text, selection, sequence, edited },
      }).catch(() => null);
      if (page) page.slot.pending = pending;
      const result = await pending;
      if (result?.kind !== "saved") return false;
      if (page?.slot.note === note) {
        page.slot.note = undefined;
        if (signal.aborted) page.release();
      }
      untouched = undefined;
      return true;
    },
    async finish(note) {
      if (expired() || note.epoch !== epoch) return { kind: "stale" };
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
