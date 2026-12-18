import type { CanvasAnnotationRecord } from "@traycer/protocol/persistence/epic/messages";
import {
  isStampedDraftKey,
  parseStampedDraftKey,
  stampDraftKey,
} from "@traycer-clients/shared/draft-entry-operations";
import {
  collectAnnotationImageHashes,
  parseBrowserAnnotationRecords,
  type BrowserAnnotationRecord,
} from "@/lib/browser-view/annotation/browser-annotation-record";
import {
  chatDraftKey,
  type ChatDraftAddress,
} from "@/lib/drafts/chat-draft-address";
import {
  composerCanvasAnnotationsKey,
  composerCanvasAnnotationsKeyPrefix,
  retiredComposerCanvasAnnotationsKey,
  retiredComposerCanvasAnnotationsKeyPrefix,
} from "@/lib/persist";
import {
  captureDraftOwnerLifetime,
  currentDraftOwner,
  draftOwnerLifetimeCurrent,
  ensurePhoneComposerClaim,
  isDraftOwnerResetting,
  ownerScopedEntries,
  type DraftOwnerLifetime,
} from "@/lib/persist/draft-owner";
import { deserializedEntries } from "@/lib/persist/serialized-entries";

/** Keyed by `chatDraftKey`, like the drafts they belong to. */
export type CanvasAnnotationsByDraft = Partial<
  Record<string, ReadonlyArray<CanvasAnnotationRecord>>
>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function canvasAnnotations(
  records: ReadonlyArray<BrowserAnnotationRecord>,
): ReadonlyArray<CanvasAnnotationRecord> {
  return records.filter(
    (record): record is CanvasAnnotationRecord =>
      record.source.kind === "canvas",
  );
}

/** The native window's id; `null` on the web, where a tab has none. */
export function nativeWindowId(): string | null {
  if (typeof window === "undefined") return null;
  const runnerHost: unknown = Reflect.get(globalThis, "runnerHost");
  const windows: unknown = isRecord(runnerHost) ? runnerHost.windows : null;
  return isRecord(windows) &&
    typeof windows.windowId === "string" &&
    windows.windowId.length > 0
    ? windows.windowId
    : null;
}

/**
 * This window's canvas annotations as the desktop's composer record keeps
 * them, under `canvasByWindow` by window id: only this window's, so a write
 * of them never names another window's.
 */
export function windowCanvasAnnotationsProjection(
  drafts: Partial<
    Record<
      string,
      { readonly browserAnnotations: ReadonlyArray<BrowserAnnotationRecord> }
    >
  >,
  windowId: string,
  owner: string,
): Record<string, Record<string, string>> {
  const entries = new Map<string, string>();
  for (const [key, draft] of Object.entries(drafts)) {
    const records =
      draft === undefined ? [] : canvasAnnotations(draft.browserAnnotations);
    if (records.length > 0) {
      entries.set(stampDraftKey(owner, key), JSON.stringify(records));
    }
  }
  return { [windowId]: Object.fromEntries(entries) };
}

/** One window's annotations from the desktop composer record's `canvasByWindow`. */
export function windowCanvasAnnotationsOf(
  canvasByWindow: unknown,
  windowId: string,
  owner: string,
): CanvasAnnotationsByDraft {
  if (!isRecord(canvasByWindow)) return {};
  return canvasAnnotationsOf(
    deserializedEntries(ownerScopedEntries(canvasByWindow[windowId], owner)),
  );
}

/**
 * The image hashes every window's canvas annotations in the desktop composer
 * record name, `record` being that record as served.
 */
export function desktopCanvasAnnotationImageHashes(
  record: unknown,
): ReadonlyArray<string> {
  const state = isRecord(record) ? record.state : null;
  const canvasByWindow = isRecord(state) ? state.canvasByWindow : null;
  if (!isRecord(canvasByWindow)) return [];
  return collectAnnotationImageHashes(
    Object.values(canvasByWindow).flatMap((annotations) =>
      Object.values(
        canvasAnnotationsOf(deserializedEntries(annotations)),
      ).flatMap((records) => records ?? []),
    ),
  );
}

function windowStorage(): {
  readonly storage: Storage;
  readonly key: string;
  readonly retiredKey: string;
} | null {
  if (typeof window === "undefined") return null;
  try {
    const windowId = nativeWindowId();
    if (windowId !== null) {
      return {
        storage: window.localStorage,
        key: composerCanvasAnnotationsKey(windowId),
        retiredKey: retiredComposerCanvasAnnotationsKey(windowId),
      };
    }
    // A web tab has no shell window identity. Its session storage survives a
    // reload without making the draft part of the shared localStorage bucket.
    return {
      storage: window.sessionStorage,
      key: composerCanvasAnnotationsKey("session"),
      retiredKey: retiredComposerCanvasAnnotationsKey("session"),
    };
  } catch {
    return null;
  }
}

function parseCanvasAnnotations(raw: string | null): CanvasAnnotationsByDraft {
  if (raw === null) return {};
  try {
    return canvasAnnotationsOf(JSON.parse(raw));
  } catch {
    return {};
  }
}

function canvasAnnotationsOf(value: unknown): CanvasAnnotationsByDraft {
  if (!isRecord(value)) return {};
  return Object.fromEntries(
    Object.entries(value).map(([key, records]) => [
      key,
      canvasAnnotations(parseBrowserAnnotationRecords(records)),
    ]),
  );
}

function parseRawCanvasRecord(raw: string | null): Record<string, unknown> {
  if (raw === null) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    return isRecord(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function claimWindowCanvasRecord(
  storage: Storage,
  key: string,
  record: Record<string, unknown>,
  owner: string,
): Record<string, unknown> {
  const unstamped: Array<readonly [string, unknown]> = [];
  const next = new Map<string, unknown>();
  for (const [rawKey, value] of Object.entries(record)) {
    if (isStampedDraftKey(rawKey)) {
      next.set(rawKey, value);
    } else {
      unstamped.push([rawKey, value]);
    }
  }
  if (unstamped.length === 0) return record;
  if (!ensurePhoneComposerClaim(window.localStorage, owner)) return record;
  for (const [rawKey, value] of unstamped) {
    const stamped = stampDraftKey(owner, rawKey);
    if (!next.has(stamped)) next.set(stamped, value);
  }
  const claimed = Object.fromEntries(next);
  try {
    storage.setItem(key, JSON.stringify(claimed));
  } catch {
    // Storage unavailable or full: leave untouched for the next read.
    return record;
  }
  return claimed;
}

type WindowCanvasAnnotationDrafts = Partial<
  Record<
    string,
    { readonly browserAnnotations: ReadonlyArray<BrowserAnnotationRecord> }
  >
>;

function persistWindowCanvasAnnotationsForLifetime(
  drafts: WindowCanvasAnnotationDrafts,
  lifetime: DraftOwnerLifetime | null,
): void {
  if (
    lifetime === null ||
    !draftOwnerLifetimeCurrent(lifetime) ||
    isDraftOwnerResetting()
  )
    return;
  const { owner } = lifetime;
  const target = windowStorage();
  if (target === null) return;
  try {
    const existing = parseRawCanvasRecord(target.storage.getItem(target.key));
    const merged = new Map<string, unknown>();
    for (const [rawKey, value] of Object.entries(existing)) {
      if (parseStampedDraftKey(rawKey)?.owner !== owner) {
        merged.set(rawKey, value);
      }
    }
    for (const [key, draft] of Object.entries(drafts)) {
      const records =
        draft === undefined ? [] : canvasAnnotations(draft.browserAnnotations);
      if (records.length > 0) merged.set(stampDraftKey(owner, key), records);
    }
    if (merged.size === 0) target.storage.removeItem(target.key);
    else
      target.storage.setItem(
        target.key,
        JSON.stringify(Object.fromEntries(merged)),
      );
  } catch {
    // Storage may be unavailable or full; the in-memory draft remains sendable.
  }
}

/**
 * Capture a deferred flush callback bound to the active draft owner's lifetime
 * so a late flush after sign-out, clear, or account switch is a no-op.
 */
export function captureWindowCanvasAnnotationsFlush(
  drafts: WindowCanvasAnnotationDrafts,
): () => void {
  const lifetime = captureDraftOwnerLifetime();
  return () => {
    persistWindowCanvasAnnotationsForLifetime(drafts, lifetime);
  };
}

/** Complete sidecars stay local to their native window, including across reload. */
export function persistWindowCanvasAnnotations(
  drafts: WindowCanvasAnnotationDrafts,
): void {
  persistWindowCanvasAnnotationsForLifetime(
    drafts,
    captureDraftOwnerLifetime(),
  );
}

export function readWindowCanvasAnnotations(): CanvasAnnotationsByDraft {
  const owner = currentDraftOwner();
  if (owner === null) return {};
  const target = windowStorage();
  if (target === null) return {};
  try {
    const rawRecord = parseRawCanvasRecord(target.storage.getItem(target.key));
    const claimed = claimWindowCanvasRecord(
      target.storage,
      target.key,
      rawRecord,
      owner,
    );
    return canvasAnnotationsOf(ownerScopedEntries(claimed, owner));
  } catch {
    return {};
  }
}

/**
 * Moves one window's retired annotation record (keyed by chat id alone) onto
 * its record keyed by task and chat, entry by entry, then removes it. Each
 * entry goes to the address `movedByChatId` gives its chat, unless the window
 * already holds annotations for that draft: those stay. An entry whose chat
 * has no address - its draft was dropped - is deleted with the record. Throws
 * when storage refuses, and the retired record stays.
 */
function moveRetiredCanvasAnnotations(
  storage: Storage,
  retiredKey: string,
  key: string,
  movedByChatId: ReadonlyMap<string, ChatDraftAddress>,
): void {
  const retired = storage.getItem(retiredKey);
  if (retired === null) return;
  const moved: CanvasAnnotationsByDraft = {};
  for (const [draftKey, records] of Object.entries(
    parseCanvasAnnotations(storage.getItem(key)),
  )) {
    if (records !== undefined && records.length > 0) moved[draftKey] = records;
  }
  let changed = false;
  for (const [chatId, records] of Object.entries(
    parseCanvasAnnotations(retired),
  )) {
    if (records === undefined || records.length === 0) continue;
    const address = movedByChatId.get(chatId);
    if (address === undefined) continue;
    const draftKey = chatDraftKey(address);
    if (moved[draftKey] !== undefined) continue;
    moved[draftKey] = records;
    changed = true;
  }
  if (changed) storage.setItem(key, JSON.stringify(moved));
  storage.removeItem(retiredKey);
}

/**
 * The move of the retired chat drafts carries every window's retired canvas
 * annotations it can read with it, by where each draft went (`movedByChatId`:
 * moved, or found already moved; a dropped draft has no address, so its
 * annotations are deleted). Desktop windows keep theirs in `local`, one record
 * per window id, so this one pass places them all. A web tab keeps its own in
 * session storage, out of other tabs' reach; this tab's moves here too.
 * Returns false when storage refused any record: each refused one stays, and
 * the caller keeps the retired drafts for the next load.
 */
export function adoptRetiredCanvasAnnotationsForMove(
  local: Storage,
  movedByChatId: ReadonlyMap<string, ChatDraftAddress>,
): boolean {
  let complete = true;
  const retiredPrefix = retiredComposerCanvasAnnotationsKeyPrefix();
  try {
    const retiredKeys: string[] = [];
    for (let index = 0; index < local.length; index += 1) {
      const key = local.key(index);
      if (key !== null && key.startsWith(retiredPrefix)) retiredKeys.push(key);
    }
    for (const retiredKey of retiredKeys) {
      try {
        moveRetiredCanvasAnnotations(
          local,
          retiredKey,
          `${composerCanvasAnnotationsKeyPrefix()}${retiredKey.slice(retiredPrefix.length)}`,
          movedByChatId,
        );
      } catch {
        complete = false;
      }
    }
  } catch {
    complete = false;
  }
  const target = windowStorage();
  if (target !== null && target.storage !== local) {
    try {
      moveRetiredCanvasAnnotations(
        target.storage,
        target.retiredKey,
        target.key,
        movedByChatId,
      );
    } catch {
      complete = false;
    }
  }
  return complete;
}

/**
 * Deletes this window's retired annotation record once no retired chat drafts
 * are left to place it by. A desktop window's record moved with the drafts; a
 * web tab's lives in its own session storage, out of reach of the tab that
 * moved them, so a web tab that loads afterwards can still hold one. An entry
 * would attach only to the draft it was made for, and the record names no
 * draft, only a chat id that another task can share, so none is placed. The
 * cost: a web tab that reloads after another tab moved the drafts loses its
 * unsent canvas annotations.
 */
export function dropRetiredWindowCanvasAnnotations(): void {
  const target = windowStorage();
  if (target === null) return;
  try {
    target.storage.removeItem(target.retiredKey);
  } catch {
    // Storage blocked: the record stays, and the next read deletes it.
  }
}

/** A second renderer's shared image GC must retain crops saved by other windows. */
export function persistedCanvasAnnotationImageHashes(): ReadonlyArray<string> {
  if (typeof window === "undefined") return [];
  const records: CanvasAnnotationRecord[] = [];
  try {
    for (const storage of [window.localStorage, window.sessionStorage]) {
      for (let index = 0; index < storage.length; index += 1) {
        const key = storage.key(index);
        // The retired record too: a window that has not opened since the
        // move still holds its crops there.
        if (
          key === null ||
          (!key.startsWith(composerCanvasAnnotationsKeyPrefix()) &&
            !key.startsWith(retiredComposerCanvasAnnotationsKeyPrefix()))
        )
          continue;
        records.push(
          ...Object.values(
            parseCanvasAnnotations(storage.getItem(key)),
          ).flatMap((annotations) => annotations ?? []),
        );
      }
    }
  } catch {
    // In-memory roots still protect the current window if storage is blocked.
  }
  return collectAnnotationImageHashes(records);
}
