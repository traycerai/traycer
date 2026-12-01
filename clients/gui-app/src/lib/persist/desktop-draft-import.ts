import { BOT_BOX_DRAFTS_ROUTE_KEY } from "@traycer-clients/shared/bot-box-draft-operations";
import { isRecord } from "@/lib/editor/prosemirror-json";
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

/** The Local Storage keys folded into a route key, to remove once it is imported. */
export interface FoldedDraftSources {
  readonly routeKey: string;
  readonly sources: readonly string[];
}

/**
 * Gathers the drafts this device keeps in Local Storage into the records the
 * desktop's open scan imports into the main process, once:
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
 * Only Local Storage changes here, and a source stays until the route key it
 * was folded into is imported (`retireFoldedDraftSources`). Two windows
 * opening at once read the same sources, in key order, and write the same
 * records.
 */
export function foldDraftsForDesktopImport(
  local: Storage,
): readonly FoldedDraftSources[] {
  const folded: FoldedDraftSources[] = [];
  try {
    adoptLegacyComposerDrafts(local);
    adoptRetiredInterviewDrafts(local);
    for (const fold of [
      foldComposerDrafts,
      foldBotBoxDrafts,
      foldInterviewDrafts,
      foldNewConversationDrafts,
    ]) {
      const result = fold(local);
      if (result !== null) folded.push(result);
    }
  } catch {
    // Storage the window cannot reach holds nothing it could import; what a
    // fold already wrote is imported, and its sources stay with it.
  }
  return folded;
}

/**
 * Removes the sources of each route key the open scan imported: Local Storage
 * no longer holds the key once its record is the main process's. A key still
 * there was not imported, so its sources stay for the next launch.
 */
export function retireFoldedDraftSources(
  local: Storage,
  folded: readonly FoldedDraftSources[],
): void {
  for (const { routeKey, sources } of folded) {
    try {
      if (local.getItem(routeKey) !== null) continue;
      for (const source of sources) local.removeItem(source);
    } catch {
      // The sources stay: an imported key is never imported again.
    }
  }
}

function foldComposerDrafts(local: Storage): FoldedDraftSources | null {
  const prefix = composerCanvasAnnotationsKeyPrefix();
  const sources = keysStartingWith(local, prefix);
  const record = parsedRecord(local.getItem(COMPOSER_DRAFTS_ROUTE_KEY));
  if (record === null && sources.length === 0) return null;
  const state = isRecord(record?.state) ? record.state : {};
  const canvasByWindow: Record<string, unknown> = {};
  for (const source of sources) {
    const annotations = parsedRecord(local.getItem(source));
    if (annotations === null) continue;
    canvasByWindow[decodeURIComponent(source.slice(prefix.length))] =
      serializedEntries(annotations);
  }
  local.setItem(
    COMPOSER_DRAFTS_ROUTE_KEY,
    JSON.stringify({
      state: {
        ...state,
        drafts: serializedEntries(state.drafts),
        canvasByWindow,
      },
      version:
        typeof record?.version === "number"
          ? record.version
          : CURRENT_PERSIST_VERSION,
    }),
  );
  return { routeKey: COMPOSER_DRAFTS_ROUTE_KEY, sources };
}

function foldBotBoxDrafts(local: Storage): FoldedDraftSources | null {
  const sources = keysStartingWith(local, ACCOUNT_BOT_DRAFTS_PREFIX);
  const accounts: Record<string, unknown> = {};
  for (const source of sources) {
    const account = source.slice(ACCOUNT_BOT_DRAFTS_PREFIX.length);
    if (account.length === 0 || account === SIGNED_OUT_BUCKET) continue;
    const record = parsedRecord(local.getItem(source));
    const state = isRecord(record?.state) ? record.state : null;
    if (state === null || !isRecord(state.threadBoxes)) continue;
    accounts[account] = {
      threadBoxes: Object.fromEntries(
        Object.entries(state.threadBoxes).map(([botId, byKey]) => [
          botId,
          serializedEntries(byKey),
        ]),
      ),
    };
  }
  if (sources.length === 0) return null;
  local.setItem(
    BOT_BOX_DRAFTS_ROUTE_KEY,
    JSON.stringify({ state: { accounts }, version: CURRENT_PERSIST_VERSION }),
  );
  return { routeKey: BOT_BOX_DRAFTS_ROUTE_KEY, sources };
}

function foldInterviewDrafts(local: Storage): FoldedDraftSources | null {
  const prefix = interviewDraftKeyPrefix();
  const sources = keysStartingWith(local, prefix);
  if (sources.length === 0) return null;
  const drafts: Record<string, string> = {};
  for (const source of sources) {
    const raw = local.getItem(source);
    if (raw !== null) drafts[source.slice(prefix.length)] = raw;
  }
  local.setItem(
    INTERVIEW_DRAFTS_ROUTE_KEY,
    JSON.stringify({ state: { drafts }, version: CURRENT_PERSIST_VERSION }),
  );
  return { routeKey: INTERVIEW_DRAFTS_ROUTE_KEY, sources };
}

/** The modal's record is its own routed key: only its drafts are serialized. */
function foldNewConversationDrafts(local: Storage): FoldedDraftSources | null {
  const record = parsedRecord(local.getItem(NEW_CONVERSATION_DRAFTS_ROUTE_KEY));
  if (record === null) return null;
  const state = isRecord(record.state) ? record.state : {};
  local.setItem(
    NEW_CONVERSATION_DRAFTS_ROUTE_KEY,
    JSON.stringify({
      ...record,
      state: {
        ...state,
        draftPatchesByEpicId: serializedEntries(state.draftPatchesByEpicId),
      },
    }),
  );
  return { routeKey: NEW_CONVERSATION_DRAFTS_ROUTE_KEY, sources: [] };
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
