import { BOT_BOX_DRAFTS_ROUTE_KEY } from "@traycer-clients/shared/bot-box-draft-operations";
import { isRecord } from "@/lib/editor/prosemirror-json";
import {
  DRAFT_RECORD_KEYS,
  DRAFT_SOURCES_RETIRED,
  type DraftEntry,
  type DraftRecordKey,
} from "@traycer-clients/shared/draft-entry-operations";
import { whenDraftRecordServed } from "@/lib/persist/desktop-drafts";
import { preferenceStorage } from "@/lib/persist/preference-storage";
import { serializedEntries } from "@/lib/persist/serialized-entries";
import {
  CURRENT_PERSIST_VERSION,
  composerCanvasAnnotationsKeyPrefix,
  interviewDraftKeyPrefix,
  persistKey,
  STORE_KEYS,
} from "@/lib/persist";
import { adoptLegacyComposerDrafts } from "@/stores/composer/composer-draft-legacy-migration";
import { adoptRetiredInterviewDrafts } from "@/lib/drafts/interview-draft-legacy";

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

/**
 * What one fold carried into a route key: the Local Storage keys it read,
 * other than the route key, every draft it found, each at its path under the
 * record's `state`, and what the route key holds after the fold (`null`
 * where nothing).
 */
export interface FoldedDraftSources {
  readonly routeKey: string;
  readonly sources: readonly string[];
  readonly entries: readonly DraftEntry[];
  readonly kept: string | null;
}

/**
 * Gathers the drafts this device keeps in Local Storage into the records the
 * desktop's open scan imports into the main process:
 *
 * - The composer's retired chat-id record moves onto its task-keyed record,
 *   as every read of it did before (`adoptLegacyComposerDrafts`).
 * - Every window's canvas annotations (`composerCanvasAnnotationsKey`) join
 *   that record under `canvasByWindow`, by window id.
 * - Every account's bot drafts (`botBoxDraftsKey`) join one record under
 *   `accounts`, by account id. The bucket of no account, and the record every
 *   account shared before theirs were kept apart, are never read.
 * - Every interview draft (`interviewDraftKey`, after the retired ones moved
 *   onto their task's key) joins one record under `drafts`, by the key that
 *   follows the prefix.
 * - Each draft in these records is serialized on its own
 *   (`serializedEntries`), and the new-agent modal's record is too, so the
 *   main process keeps a draft whatever its document's depth.
 *
 * Every route key is written, empty where nothing was found, so the first
 * launch's scan imports each one and the main process marks it taken over:
 * a later scan then never takes a draft record whole, which would replace
 * the drafts the main process holds with whatever Local Storage then has.
 * A route key Local Storage already holds (a launch whose scan left it there
 * served it from Local Storage, and its edits are in it) keeps its drafts: a
 * source's draft joins only where the route key holds none. Only Local
 * Storage changes here; the sources stay until their drafts are the main
 * process's (`adoptFoldedDraftSources`). Two windows opening at once read the
 * same keys, in key order, and write the same records.
 *
 * What each fold reports is read, never what it wrote: a route key Local
 * Storage has no room for is left as it was, and its drafts are adopted all
 * the same. One fold's failure leaves the others to run.
 */
export function foldDraftsForDesktopImport(
  local: Storage,
): readonly FoldedDraftSources[] {
  for (const move of [adoptLegacyComposerDrafts, adoptRetiredInterviewDrafts]) {
    try {
      move(local);
    } catch {
      // What it could not move stays where it was, for a later launch.
    }
  }
  const folded: FoldedDraftSources[] = [];
  for (const fold of [
    foldComposerDrafts,
    foldBotBoxDrafts,
    foldInterviewDrafts,
    foldNewConversationDrafts,
  ]) {
    try {
      folded.push(fold(local));
    } catch {
      // Storage the window cannot read holds nothing it could import.
    }
  }
  return folded;
}

/**
 * Makes every folded draft the main process's, then removes its sources. Once
 * a route key's record is known, each draft it carried is put there, only
 * where the record holds nothing at its path: a route key the main process
 * had already taken over is never imported again, so drafts a build that
 * kept them in Local Storage wrote since reach it only this way.
 *
 * The sources, and the route key the fold wrote, are removed only once the
 * main process answers that every draft is in the record on disk, or that a
 * clear retired them (`DRAFT_SOURCES_RETIRED`): its ledger decides, so a clear
 * accepted before the sweep, or while this waits for the record, takes in
 * nothing. Any other answer leaves them for the next launch.
 */
export async function adoptFoldedDraftSources(
  local: Storage,
  folded: readonly FoldedDraftSources[],
): Promise<void> {
  await Promise.all(
    folded.map(async ({ routeKey, sources, entries, kept }) => {
      await whenDraftRecordServed(routeKey);
      if (entries.length > 0) {
        const saved = await preferenceStorage.saveOperation(
          routeKey,
          CURRENT_PERSIST_VERSION,
          {
            kind: "draft-entries-adopt",
            key: draftRecordKey(routeKey),
            entries,
          },
        );
        if (!saved.saved && saved.refusal !== DRAFT_SOURCES_RETIRED) return;
      }
      try {
        for (const source of sources) local.removeItem(source);
        if (
          !preferenceStorage.servesFromLocalStorage(routeKey) &&
          local.getItem(routeKey) === kept
        ) {
          local.removeItem(routeKey);
        }
      } catch {
        // The sources stay; their drafts are already the record's.
      }
    }),
  );
}

function foldComposerDrafts(local: Storage): FoldedDraftSources {
  const prefix = composerCanvasAnnotationsKeyPrefix();
  const sources = keysStartingWith(local, prefix);
  const record = parsedRecord(local.getItem(COMPOSER_DRAFTS_ROUTE_KEY));
  const state = isRecord(record?.state) ? record.state : {};
  const canvasByWindow: Record<string, Record<string, string>> = {};
  for (const source of sources) {
    const annotations = parsedRecord(local.getItem(source));
    if (annotations === null) continue;
    canvasByWindow[decodeURIComponent(source.slice(prefix.length))] =
      serializedEntries(annotations);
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
  const kept = writeRouteKey(
    local,
    COMPOSER_DRAFTS_ROUTE_KEY,
    JSON.stringify({
      state: { ...state, drafts, canvasByWindow },
      version:
        typeof record?.version === "number"
          ? record.version
          : CURRENT_PERSIST_VERSION,
    }),
  );
  return {
    routeKey: COMPOSER_DRAFTS_ROUTE_KEY,
    sources,
    kept,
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

function foldBotBoxDrafts(local: Storage): FoldedDraftSources {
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
  const kept = writeRouteKey(
    local,
    BOT_BOX_DRAFTS_ROUTE_KEY,
    JSON.stringify({ state: { accounts }, version: CURRENT_PERSIST_VERSION }),
  );
  return {
    routeKey: BOT_BOX_DRAFTS_ROUTE_KEY,
    sources,
    kept,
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

function foldInterviewDrafts(local: Storage): FoldedDraftSources {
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
  const kept = writeRouteKey(
    local,
    INTERVIEW_DRAFTS_ROUTE_KEY,
    JSON.stringify({ state: { drafts }, version: CURRENT_PERSIST_VERSION }),
  );
  return {
    routeKey: INTERVIEW_DRAFTS_ROUTE_KEY,
    sources,
    kept,
    entries: Object.entries(drafts).map(([suffix, value]): DraftEntry => ({
      path: ["drafts", suffix],
      value,
    })),
  };
}

/** The modal's record is its own routed key: only its drafts are serialized. */
function foldNewConversationDrafts(local: Storage): FoldedDraftSources {
  const record = parsedRecord(local.getItem(NEW_CONVERSATION_DRAFTS_ROUTE_KEY));
  const state = isRecord(record?.state) ? record.state : {};
  const draftPatchesByEpicId = serializedEntries(state.draftPatchesByEpicId);
  const kept = writeRouteKey(
    local,
    NEW_CONVERSATION_DRAFTS_ROUTE_KEY,
    JSON.stringify({
      version: CURRENT_PERSIST_VERSION,
      ...record,
      state: { ...state, draftPatchesByEpicId },
    }),
  );
  return {
    routeKey: NEW_CONVERSATION_DRAFTS_ROUTE_KEY,
    sources: [],
    kept,
    entries: Object.entries(draftPatchesByEpicId).map(
      ([epicId, value]): DraftEntry => ({
        path: ["draftPatchesByEpicId", epicId],
        value,
      }),
    ),
  };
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

/**
 * Write the folded route key where Local Storage has room, and answer what
 * it then holds: a route key left as it was is removed later only if still so.
 */
function writeRouteKey(
  local: Storage,
  routeKey: string,
  text: string,
): string | null {
  try {
    local.setItem(routeKey, text);
  } catch {
    // No room: its drafts are adopted from the report all the same.
  }
  return local.getItem(routeKey);
}

function draftRecordKey(routeKey: string): DraftRecordKey {
  const key = DRAFT_RECORD_KEYS.find((candidate) => candidate === routeKey);
  if (key === undefined) throw new Error(`not a draft record: ${routeKey}`);
  return key;
}

function keysStartingWith(local: Storage, prefix: string): readonly string[] {
  const keys: string[] = [];
  for (let index = 0; index < local.length; index += 1) {
    const key = local.key(index);
    if (key?.startsWith(prefix) === true) keys.push(key);
  }
  return keys.toSorted();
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
