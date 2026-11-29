import type { CanvasAnnotationRecord } from "@traycer/protocol/persistence/epic/messages";
import {
  collectAnnotationImageHashes,
  mergeBrowserAnnotationRecords,
  parseBrowserAnnotationRecords,
  type BrowserAnnotationRecord,
} from "@/lib/browser-view/annotation/browser-annotation-record";
import {
  composerCanvasAnnotationsKey,
  composerCanvasAnnotationsKeyPrefix,
} from "@/lib/persist";
import { isMobileApp } from "@/lib/mobile-app";

type CanvasAnnotationsByChat = Partial<
  Record<string, ReadonlyArray<CanvasAnnotationRecord>>
>;
type DraftsWithAnnotations = Partial<
  Record<
    string,
    { readonly browserAnnotations: ReadonlyArray<BrowserAnnotationRecord> }
  >
>;

export interface WindowCanvasAnnotations {
  readonly drafts: CanvasAnnotationsByChat;
  readonly poolDraftsByAccount: ReadonlyMap<string, CanvasAnnotationsByChat>;
}

const EMPTY_WINDOW_ANNOTATIONS: WindowCanvasAnnotations = {
  drafts: {},
  poolDraftsByAccount: new Map(),
};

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
      };
    }
    // A web tab has no shell window identity. Its session storage survives a
    // reload without making the draft part of the shared localStorage bucket.
    return {
      storage: window.sessionStorage,
      key: composerCanvasAnnotationsKey("session"),
    };
  } catch {
    return null;
  }
}

function parseCanvasRows(value: unknown): CanvasAnnotationsByChat {
  if (!isRecord(value)) return {};
  return Object.fromEntries(
    Object.entries(value).flatMap(([chatId, records]) =>
      Array.isArray(records)
        ? [[chatId, canvasAnnotations(parseBrowserAnnotationRecords(records))]]
        : [],
    ),
  );
}

function parseCanvasAnnotations(raw: string | null): WindowCanvasAnnotations {
  if (raw === null) return EMPTY_WINDOW_ANNOTATIONS;
  try {
    const value: unknown = JSON.parse(raw);
    if (!isRecord(value)) return EMPTY_WINDOW_ANNOTATIONS;
    return {
      drafts: parseCanvasRows(value),
      poolDraftsByAccount: isRecord(value.poolDraftsByAccount)
        ? new Map(
            Object.entries(value.poolDraftsByAccount).map(([account, rows]) => [
              account,
              parseCanvasRows(rows),
            ]),
          )
        : EMPTY_WINDOW_ANNOTATIONS.poolDraftsByAccount,
    };
  } catch {
    return EMPTY_WINDOW_ANNOTATIONS;
  }
}

function canvasRows(drafts: DraftsWithAnnotations): CanvasAnnotationsByChat {
  return Object.fromEntries(
    Object.entries(drafts).flatMap(([chatId, draft]) => {
      const records =
        draft === undefined ? [] : canvasAnnotations(draft.browserAnnotations);
      return records.length === 0 ? [] : [[chatId, records]];
    }),
  );
}

/** Complete sidecars stay local to their native window, including across reload. */
export function persistWindowCanvasAnnotations(
  drafts: DraftsWithAnnotations,
  poolDraftsByAccount: Readonly<Record<string, DraftsWithAnnotations>>,
): void {
  const target = windowStorage();
  if (target === null) return;
  const ordinary = canvasRows(drafts);
  const pooled = Object.fromEntries(
    Object.entries(poolDraftsByAccount).flatMap(([account, rows]) => {
      const cards = canvasRows(rows);
      return Object.keys(cards).length === 0 ? [] : [[account, cards]];
    }),
  );
  try {
    const snapshot =
      Object.keys(pooled).length === 0
        ? ordinary
        : { ...ordinary, poolDraftsByAccount: pooled };
    if (Object.keys(snapshot).length === 0)
      target.storage.removeItem(target.key);
    else target.storage.setItem(target.key, JSON.stringify(snapshot));
  } catch {
    // Storage may be unavailable or full; the in-memory draft remains sendable.
  }
}

/** A returned box has already committed. Repair just its missing Canvas row. */
export function restoreReturnedCanvasAnnotations(
  chatId: string,
  missing: ReadonlyArray<BrowserAnnotationRecord>,
  account: string | undefined,
): void {
  const target = windowStorage();
  if (target === null) return;
  const raw: unknown = JSON.parse(target.storage.getItem(target.key) ?? "{}");
  if (!isRecord(raw)) return;
  const groups = isRecord(raw.poolDraftsByAccount)
    ? raw.poolDraftsByAccount
    : {};
  const group = account === undefined ? raw : groups[account];
  const rows = isRecord(group) ? group : {};
  const records = rows[chatId] ?? [];
  if (!Array.isArray(records)) return;
  const saved: readonly unknown[] = records;
  const current = canvasAnnotations(parseBrowserAnnotationRecords(saved));
  const next = mergeBrowserAnnotationRecords(
    current,
    canvasAnnotations(missing),
  );
  if (next === current) return;
  const repaired = {
    ...rows,
    [chatId]: [...saved, ...next.slice(current.length)],
  };
  target.storage.setItem(
    target.key,
    JSON.stringify(
      account === undefined
        ? repaired
        : { ...raw, poolDraftsByAccount: { ...groups, [account]: repaired } },
    ),
  );
}

export function readWindowCanvasAnnotations(
  persistedPhone: boolean,
): WindowCanvasAnnotations {
  if (persistedPhone || isMobileApp()) return EMPTY_WINDOW_ANNOTATIONS;
  const target = windowStorage();
  if (target === null) return EMPTY_WINDOW_ANNOTATIONS;
  try {
    return parseCanvasAnnotations(target.storage.getItem(target.key));
  } catch {
    return EMPTY_WINDOW_ANNOTATIONS;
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
        if (
          key === null ||
          !key.startsWith(composerCanvasAnnotationsKeyPrefix())
        )
          continue;
        const { drafts, poolDraftsByAccount } = parseCanvasAnnotations(
          storage.getItem(key),
        );
        for (const rows of [drafts, ...poolDraftsByAccount.values()])
          records.push(
            ...Object.values(rows).flatMap((annotations) => annotations ?? []),
          );
      }
    }
  } catch {
    // In-memory roots still protect the current window if storage is blocked.
  }
  return collectAnnotationImageHashes(records);
}
