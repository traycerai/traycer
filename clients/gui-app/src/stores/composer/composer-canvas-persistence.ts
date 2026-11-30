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

/** Keyed by `chatDraftKey`, like the drafts they belong to. */
type CanvasAnnotationsByDraft = Partial<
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

function windowStorage(): {
  readonly storage: Storage;
  readonly key: string;
  readonly retiredKey: string;
} | null {
  if (typeof window === "undefined") return null;
  try {
    const runnerHost: unknown = Reflect.get(globalThis, "runnerHost");
    const windows: unknown = isRecord(runnerHost) ? runnerHost.windows : null;
    if (
      isRecord(windows) &&
      typeof windows.windowId === "string" &&
      windows.windowId.length > 0
    ) {
      return {
        storage: window.localStorage,
        key: composerCanvasAnnotationsKey(windows.windowId),
        retiredKey: retiredComposerCanvasAnnotationsKey(windows.windowId),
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
    const value: unknown = JSON.parse(raw);
    if (!isRecord(value)) return {};
    return Object.fromEntries(
      Object.entries(value).map(([key, records]) => [
        key,
        canvasAnnotations(parseBrowserAnnotationRecords(records)),
      ]),
    );
  } catch {
    return {};
  }
}

/** Complete sidecars stay local to their native window, including across reload. */
export function persistWindowCanvasAnnotations(
  drafts: Partial<
    Record<
      string,
      { readonly browserAnnotations: ReadonlyArray<BrowserAnnotationRecord> }
    >
  >,
): void {
  const target = windowStorage();
  if (target === null) return;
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
  } catch {
    // Storage may be unavailable or full; the in-memory draft remains sendable.
  }
}

export function readWindowCanvasAnnotations(): CanvasAnnotationsByDraft {
  const target = windowStorage();
  if (target === null) return {};
  try {
    return parseCanvasAnnotations(target.storage.getItem(target.key));
  } catch {
    return {};
  }
}

/**
 * Moves this window's canvas annotations off the retired record keyed by chat
 * id alone, entry by entry, and removes it. Each entry goes to the one saved
 * draft of its chat (`addressesByChatId`, read from the moved drafts), unless
 * this window already holds annotations for that draft: those stay. An entry
 * whose chat has no saved draft - its draft named no task and was deleted - or
 * has more than one, is deleted with the record.
 */
export function adoptRetiredWindowCanvasAnnotations(
  addressesByChatId: ReadonlyMap<string, ReadonlyArray<ChatDraftAddress>>,
): void {
  const target = windowStorage();
  if (target === null) return;
  try {
    const retired = target.storage.getItem(target.retiredKey);
    if (retired === null) return;
    const moved: CanvasAnnotationsByDraft = {};
    for (const [key, records] of Object.entries(
      parseCanvasAnnotations(target.storage.getItem(target.key)),
    )) {
      if (records !== undefined && records.length > 0) moved[key] = records;
    }
    let changed = false;
    for (const [chatId, records] of Object.entries(
      parseCanvasAnnotations(retired),
    )) {
      if (records === undefined || records.length === 0) continue;
      const addresses = addressesByChatId.get(chatId);
      const address =
        addresses !== undefined && addresses.length === 1
          ? addresses[0]
          : undefined;
      if (address === undefined) continue;
      const key = chatDraftKey(address);
      if (moved[key] !== undefined) continue;
      moved[key] = records;
      changed = true;
    }
    if (changed) target.storage.setItem(target.key, JSON.stringify(moved));
    target.storage.removeItem(target.retiredKey);
  } catch {
    // Storage blocked or full: the retired record stays for the next read.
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
