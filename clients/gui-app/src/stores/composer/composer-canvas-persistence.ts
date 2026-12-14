import { isMobileApp } from "@/lib/mobile-app";
import type { CanvasAnnotationRecord } from "@traycer/protocol/persistence/epic/messages";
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
): Record<string, Record<string, string>> {
  const entries: Record<string, string> = {};
  for (const [key, draft] of Object.entries(drafts)) {
    const records =
      draft === undefined ? [] : canvasAnnotations(draft.browserAnnotations);
    if (records.length > 0) entries[key] = JSON.stringify(records);
  }
  return { [windowId]: entries };
}

/** One window's annotations from the desktop composer record's `canvasByWindow`. */
export function windowCanvasAnnotationsOf(
  canvasByWindow: unknown,
  windowId: string,
): CanvasAnnotationsByDraft {
  if (!isRecord(canvasByWindow)) return {};
  return canvasAnnotationsOf(deserializedEntries(canvasByWindow[windowId]));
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
    // Capacitor has one app window. Its canvas must survive a process restart.
    const windowId = nativeWindowId() ?? (isMobileApp() ? "mobile" : null);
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

/** Complete sidecars stay local to their native window, including across reload. */
export function persistWindowCanvasAnnotations(
  drafts: Partial<
    Record<
      string,
      { readonly browserAnnotations: ReadonlyArray<BrowserAnnotationRecord> }
    >
  >,
): boolean {
  const target = windowStorage();
  if (target === null) return false;
  const entries = Object.entries(drafts).flatMap(([key, draft]) => {
    const records =
      draft === undefined ? [] : canvasAnnotations(draft.browserAnnotations);
    return records.length === 0 ? [] : [[key, records]];
  });
  try {
    if (entries.length === 0) target.storage.removeItem(target.key);
    else
      target.storage.setItem(
        target.key,
        JSON.stringify(Object.fromEntries(entries)),
      );
    if (isMobileApp())
      window.sessionStorage.removeItem(composerCanvasAnnotationsKey("session"));
    return true;
  } catch {
    return false;
  }
}

export function readWindowCanvasAnnotations(): CanvasAnnotationsByDraft {
  const target = windowStorage();
  if (target === null) return {};
  try {
    const saved = target.storage.getItem(target.key);
    if (saved === null && isMobileApp())
      return parseCanvasAnnotations(
        window.sessionStorage.getItem(composerCanvasAnnotationsKey("session")),
      );
    return parseCanvasAnnotations(saved);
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
  retired: { readonly storage: Storage; readonly key: string },
  storage: Storage,
  key: string,
  movedByChatId: ReadonlyMap<string, ChatDraftAddress>,
): void {
  const record = retired.storage.getItem(retired.key);
  if (record === null) return;
  const moved: CanvasAnnotationsByDraft = {};
  for (const [draftKey, records] of Object.entries(
    parseCanvasAnnotations(storage.getItem(key)),
  )) {
    if (records !== undefined && records.length > 0) moved[draftKey] = records;
  }
  let changed = false;
  for (const [chatId, records] of Object.entries(
    parseCanvasAnnotations(record),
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
  retired.storage.removeItem(retired.key);
}

/**
 * Where this window's retired record may still be: its own storage, and on the
 * phone also the session storage the app kept it in before its record moved
 * to local storage, which a web bundle update without a restart keeps.
 */
function retiredWindowRecords(target: {
  readonly storage: Storage;
  readonly retiredKey: string;
}): ReadonlyArray<{ readonly storage: Storage; readonly key: string }> {
  const own = { storage: target.storage, key: target.retiredKey };
  return isMobileApp()
    ? [
        own,
        {
          storage: window.sessionStorage,
          key: retiredComposerCanvasAnnotationsKey("session"),
        },
      ]
    : [own];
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
          { storage: local, key: retiredKey },
          local,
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
  for (const retired of target === null ? [] : retiredWindowRecords(target)) {
    // A record in local storage was placed by the pass above.
    if (target === null || retired.storage === local) continue;
    try {
      moveRetiredCanvasAnnotations(
        retired,
        target.storage,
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
  for (const retired of retiredWindowRecords(target)) {
    try {
      retired.storage.removeItem(retired.key);
    } catch {
      // Storage blocked: the record stays, and the next read deletes it.
    }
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
