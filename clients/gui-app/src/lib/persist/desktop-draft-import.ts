import { z } from "zod";
import { BOT_BOX_DRAFTS_ROUTE_KEY } from "@traycer-clients/shared/bot-box-draft-operations";
import {
  DRAFT_RECORD_KEYS,
  type DraftEntry,
  type DraftRecordKey,
} from "@traycer-clients/shared/draft-entry-operations";
import type {
  LegacyBatch,
  LegacyImportAnswer,
} from "@traycer-clients/shared/legacy-import";
import {
  hasLegacySendPayload,
  undeliveredSendStoreOf,
} from "@traycer-clients/shared/undelivered-sends-operations";
import { isRecord } from "@/lib/editor/prosemirror-json";
import type { LegacyImportBridge } from "@/lib/persist/legacy-import-bridge";
import { serializedEntries } from "@/lib/persist/serialized-entries";
import {
  CURRENT_PERSIST_VERSION,
  composerCanvasAnnotationsKeyPrefix,
  interviewDraftKeyPrefix,
  persistKey,
  retiredComposerCanvasAnnotationsKeyPrefix,
  retiredInterviewDraftKeyPrefix,
  STORE_KEYS,
} from "@/lib/persist";
import { adoptLegacyComposerDrafts } from "@/stores/composer/composer-draft-legacy-migration";
import {
  adoptRetiredInterviewDrafts,
  safeDecode,
} from "@/lib/drafts/interview-draft-legacy";

export type { LegacyImportBridge } from "@/lib/persist/legacy-import-bridge";

/** The composer drafts' routed key, which their Local Storage record shares. */
export const COMPOSER_DRAFTS_ROUTE_KEY = persistKey(
  STORE_KEYS.composerDraftByTask,
);

/** The new-agent modal's drafts: its Local Storage record and its routed key. */
const NEW_CONVERSATION_DRAFTS_ROUTE_KEY = persistKey(
  STORE_KEYS.newConversationDraft,
);

/** Every interview draft in one routed record. */
const INTERVIEW_DRAFTS_ROUTE_KEY = persistKey(STORE_KEYS.interviewDraft);

/** Each account's bot drafts were kept under this prefix and the account id. */
const ACCOUNT_BOT_DRAFTS_PREFIX = `${persistKey(STORE_KEYS.botBoxDrafts)}:`;

/** The bucket a signed-out window would have written; it holds no account's drafts. */
const SIGNED_OUT_BUCKET = "anon";

type DraftsBatch = LegacyBatch<"drafts">;
type FoldedRecord = DraftsBatch["records"][number];

/**
 * Hand main what an earlier desktop build kept in Local Storage, the drafts
 * and the undelivered sends, before the app loads. Each family is taken in
 * once: main answers `done` once its mark is on disk (or a clear retired it),
 * and only then are the family's keys deleted. A held index or a source
 * awaiting its first successful read is retried while the app starts.
 */
export async function importLegacyLocalStorage(
  bridge: LegacyImportBridge,
  local: Storage | (() => Storage),
): Promise<void> {
  await Promise.all([
    importFamily(local, {
      isSource: isDraftSourceKey,
      read: foldDrafts,
      empty: ({ records }) =>
        records.every(({ entries }) => entries.length === 0),
      ask: (scan) => bridge.importLegacy({ family: "drafts", scan }),
    }),
    importFamily(local, {
      isSource: isSendSourceKey,
      read: readSends,
      empty: ({ entries }) => !hasLegacySendPayload(entries),
      ask: (scan) => bridge.importLegacy({ family: "sends", scan }),
    }),
  ]);
}

type LegacyScan<B> =
  | { readonly kind: "status" }
  | { readonly kind: "unavailable" }
  | { readonly kind: "complete"; readonly batch: B };

async function importFamily<B>(
  source: Storage | (() => Storage),
  {
    isSource,
    read,
    empty,
    ask,
  }: {
    readonly isSource: (key: string) => boolean;
    readonly read: (local: Storage) => B;
    readonly empty: (batch: B) => boolean;
    readonly ask: (scan: LegacyScan<B>) => Promise<LegacyImportAnswer>;
  },
): Promise<void> {
  const attempt = async (): Promise<boolean> => {
    const status = await ask({ kind: "status" });
    if (status.kind === "unsettled") return false;
    try {
      const local = typeof source === "function" ? source() : source;
      const keys = storageKeys(local).filter(isSource);
      if (status.kind === "kept") {
        const batch = read(local);
        if (empty(batch)) return true;
        if ((await ask({ kind: "complete", batch })).kind !== "done")
          return false;
      }
      // A previous proven import or Clear also answers done. In that case
      // only sweep the old keys, including any leftover from a downgrade.
      for (const key of keys) local.removeItem(key);
      return true;
    } catch {
      await ask({ kind: "unavailable" });
      return false;
    }
  };
  const retry = async (delay: number): Promise<void> => {
    if (await attempt().catch(() => false)) return;
    window.setTimeout(() => {
      void retry(Math.min(delay * 2, 30_000));
    }, delay);
  };
  await retry(1_000);
}

function isSendSourceKey(key: string): boolean {
  return undeliveredSendStoreOf(key) !== null;
}

function readSends(local: Storage): LegacyBatch<"sends"> {
  const entries: Record<string, string> = {};
  for (const key of storageKeys(local)) {
    if (!isSendSourceKey(key)) continue;
    const value = local.getItem(key);
    if (value !== null) entries[key] = value;
  }
  return { entries };
}

/** Every Local Storage key an earlier build kept a draft under. */
function isDraftSourceKey(key: string): boolean {
  return (
    key === COMPOSER_DRAFTS_ROUTE_KEY ||
    key === BOT_BOX_DRAFTS_ROUTE_KEY ||
    key === NEW_CONVERSATION_DRAFTS_ROUTE_KEY ||
    key === INTERVIEW_DRAFTS_ROUTE_KEY ||
    key === persistKey(STORE_KEYS.composerDraft) ||
    [
      composerCanvasAnnotationsKeyPrefix(),
      retiredComposerCanvasAnnotationsKeyPrefix(),
      ACCOUNT_BOT_DRAFTS_PREFIX,
      interviewDraftKeyPrefix(),
      retiredInterviewDraftKeyPrefix(),
    ].some((prefix) => key.startsWith(prefix))
  );
}

/**
 * Every draft this device keeps in Local Storage, as the routed records main
 * keeps them in, each with its drafts as entries:
 *
 * - The composer's retired chat-id record moves onto its task-keyed record,
 *   as every read of it did before (`adoptLegacyComposerDrafts`).
 * - Every window's canvas annotations join that record under
 *   `canvasByWindow`, by window id.
 * - Every account's bot drafts join one record under `accounts`, by account
 *   id. The bucket of no account is never read.
 * - Every interview draft, after the retired ones moved onto their task's
 *   key, joins one record under `drafts`.
 * - Each draft is serialized on its own (`serializedEntries`), and the
 *   new-agent modal's record's are too, so main keeps a draft whatever its
 *   document's depth.
 *
 * Read in memory only: the moves write to a view of Local Storage whose keys
 * are listed once, so nothing depends on room in Local Storage and the fold
 * is linear in its keys. Throws when Local Storage cannot be read whole.
 */
function foldDrafts(local: Storage): DraftsBatch {
  const view = memoryView(local);
  adoptLegacyComposerDrafts(view);
  adoptRetiredInterviewDrafts(view);
  return {
    records: [
      foldComposerDrafts(view),
      foldBotBoxDrafts(view),
      foldInterviewDrafts(view),
      foldNewConversationDrafts(view),
    ],
  };
}

/**
 * Local Storage as the fold sees it: its keys listed once, a write and a
 * removal kept in memory. Nothing reaches Local Storage.
 */
function memoryView(local: Storage): Storage {
  const present = new Set(storageKeys(local));
  const written = new Map<string, string | null>();
  let listed: readonly string[] | null = null;
  const keys = (): readonly string[] => (listed ??= [...present]);
  return {
    get length() {
      return keys().length;
    },
    key: (index) => keys()[index] ?? null,
    getItem: (key) => {
      const value = written.get(key);
      if (value !== undefined) return value;
      return present.has(key) ? local.getItem(key) : null;
    },
    setItem: (key, value) => {
      written.set(key, value);
      if (!present.has(key)) {
        present.add(key);
        listed = null;
      }
    },
    removeItem: (key) => {
      written.set(key, null);
      if (present.delete(key)) listed = null;
    },
    clear: () => {
      throw new Error("a fold never clears Local Storage");
    },
  };
}

function storageKeys(local: Storage): readonly string[] {
  const keys: string[] = [];
  for (let index = 0; index < local.length; index += 1) {
    const key = local.key(index);
    if (key !== null) keys.push(key);
  }
  return keys;
}

function foldComposerDrafts(local: Storage): FoldedRecord {
  const prefix = composerCanvasAnnotationsKeyPrefix();
  const sources = keysStartingWith(local, prefix);
  const record = parsedRecord(local.getItem(COMPOSER_DRAFTS_ROUTE_KEY));
  const state = isRecord(record?.state) ? record.state : {};
  const canvasByWindow: Record<string, Record<string, string>> = {};
  for (const source of sources) {
    const annotations = parsedRecord(local.getItem(source));
    if (annotations === null) continue;
    // A key whose window id is not readable names no window's drafts.
    const windowId = safeDecode(source.slice(prefix.length));
    if (windowId === null) continue;
    canvasByWindow[windowId] = serializedEntries(annotations);
  }
  const held = isRecord(state.canvasByWindow) ? state.canvasByWindow : {};
  for (const [windowId, byChat] of Object.entries(held)) {
    canvasByWindow[windowId] = {
      ...canvasByWindow[windowId],
      ...serializedEntries(byChat),
    };
  }
  const drafts = serializedEntries(state.drafts);
  const fences = fenceEntries(state.pendingSubmittedDraftDeletes);
  return {
    key: draftRecordKey(COMPOSER_DRAFTS_ROUTE_KEY),
    record: jsonRecord({
      state: { ...state, drafts, canvasByWindow },
      version:
        typeof record?.version === "number"
          ? record.version
          : CURRENT_PERSIST_VERSION,
    }),
    entries: [
      ...Object.entries(drafts).map(([key, value]): DraftEntry => ({
        path: ["drafts", key],
        value,
      })),
      ...fences,
      ...Object.entries(canvasByWindow).flatMap(([windowId, byChat]) =>
        Object.entries(byChat).map(([chatKey, value]): DraftEntry => ({
          path: ["canvasByWindow", windowId, chatKey],
          value,
        })),
      ),
    ],
  };
}

function foldBotBoxDrafts(local: Storage): FoldedRecord {
  const sources = keysStartingWith(local, ACCOUNT_BOT_DRAFTS_PREFIX);
  const record = parsedRecord(local.getItem(BOT_BOX_DRAFTS_ROUTE_KEY));
  const boxes: Record<string, Record<string, Record<string, string>>> = {};
  const put = (account: string, threadBoxes: unknown): void => {
    if (!isRecord(threadBoxes)) return;
    const byBot = (boxes[account] ??= {});
    for (const [botId, byKey] of Object.entries(threadBoxes)) {
      byBot[botId] = { ...byBot[botId], ...serializedEntries(byKey) };
    }
  };
  for (const source of sources) {
    const account = source.slice(ACCOUNT_BOT_DRAFTS_PREFIX.length);
    if (account.length === 0 || account === SIGNED_OUT_BUCKET) continue;
    const saved = parsedRecord(local.getItem(source));
    put(account, isRecord(saved?.state) ? saved.state.threadBoxes : null);
  }
  // The route key's own boxes are put last: they win over a source's.
  const state = isRecord(record?.state) ? record.state : {};
  for (const [account, saved] of Object.entries(
    isRecord(state.accounts) ? state.accounts : {},
  )) {
    put(account, isRecord(saved) ? saved.threadBoxes : null);
  }
  const accounts = Object.fromEntries(
    Object.entries(boxes).map(([account, threadBoxes]) => [
      account,
      { threadBoxes },
    ]),
  );
  return {
    key: draftRecordKey(BOT_BOX_DRAFTS_ROUTE_KEY),
    record: jsonRecord({
      state: { accounts },
      version: CURRENT_PERSIST_VERSION,
    }),
    entries: Object.entries(boxes).flatMap(([account, byBot]) =>
      Object.entries(byBot).flatMap(([botId, byKey]) =>
        Object.entries(byKey).map(([key, value]): DraftEntry => ({
          path: ["accounts", account, "threadBoxes", botId, key],
          value,
        })),
      ),
    ),
  };
}

function foldInterviewDrafts(local: Storage): FoldedRecord {
  const prefix = interviewDraftKeyPrefix();
  const sources = keysStartingWith(local, prefix);
  const record = parsedRecord(local.getItem(INTERVIEW_DRAFTS_ROUTE_KEY));
  const drafts: Record<string, string> = {};
  for (const source of sources) {
    const raw = local.getItem(source);
    if (raw !== null) drafts[source.slice(prefix.length)] = raw;
  }
  const state = isRecord(record?.state) ? record.state : {};
  Object.assign(drafts, serializedEntries(state.drafts));
  return {
    key: draftRecordKey(INTERVIEW_DRAFTS_ROUTE_KEY),
    record: jsonRecord({
      state: { drafts },
      version: CURRENT_PERSIST_VERSION,
    }),
    entries: Object.entries(drafts).map(([suffix, value]): DraftEntry => ({
      path: ["drafts", suffix],
      value,
    })),
  };
}

/** The modal's record is its own routed key: only its drafts are serialized. */
function foldNewConversationDrafts(local: Storage): FoldedRecord {
  const record = parsedRecord(local.getItem(NEW_CONVERSATION_DRAFTS_ROUTE_KEY));
  const state = isRecord(record?.state) ? record.state : {};
  const draftPatchesByEpicId = serializedEntries(
    withoutAgentMode(state.draftPatchesByEpicId),
  );
  return {
    key: draftRecordKey(NEW_CONVERSATION_DRAFTS_ROUTE_KEY),
    record: jsonRecord({
      version: CURRENT_PERSIST_VERSION,
      ...record,
      state: { ...state, draftPatchesByEpicId },
    }),
    entries: Object.entries(draftPatchesByEpicId).map(
      ([epicId, value]): DraftEntry => ({
        path: ["draftPatchesByEpicId", epicId],
        value,
      }),
    ),
  };
}

/** 1.5.x also kept a mode on each draft, for the terminal agents it offered. */
function withoutAgentMode(drafts: unknown): Record<string, unknown> {
  if (!isRecord(drafts)) return {};
  return Object.fromEntries(
    Object.entries(drafts).map(([epicId, draft]) => {
      if (!isRecord(draft)) return [epicId, draft];
      const { composerMode: _composerMode, ...kept } = draft;
      return [epicId, kept];
    }),
  );
}

/** The submitted drafts' delete fences, each a draft entry of its own. */
function fenceEntries(fences: unknown): DraftEntry[] {
  if (!isRecord(fences)) return [];
  return Object.entries(fences).flatMap(([draftId, fence]): DraftEntry[] =>
    isRecord(fence) &&
    typeof fence.hostId === "string" &&
    typeof fence.retract === "boolean"
      ? [
          {
            path: ["pendingSubmittedDraftDeletes", draftId],
            value: { hostId: fence.hostId, retract: fence.retract },
          },
        ]
      : [],
  );
}

function keysStartingWith(local: Storage, prefix: string): readonly string[] {
  const keys: string[] = [];
  for (let index = 0; index < local.length; index += 1) {
    const key = local.key(index);
    if (key?.startsWith(prefix) === true) keys.push(key);
  }
  return keys.toSorted();
}

function draftRecordKey(routeKey: string): DraftRecordKey {
  const key = DRAFT_RECORD_KEYS.find((candidate) => candidate === routeKey);
  if (key === undefined) throw new Error(`not a draft record: ${routeKey}`);
  return key;
}

/** `value` as the JSON record a batch carries. */
function jsonRecord(value: Record<string, unknown>): FoldedRecord["record"] {
  return z
    .record(z.string(), z.json())
    .parse(JSON.parse(JSON.stringify(value)));
}

function parsedRecord(raw: string | null): Record<string, unknown> | null {
  if (raw === null) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}
