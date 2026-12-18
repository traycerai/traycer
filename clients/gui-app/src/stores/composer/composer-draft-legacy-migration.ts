import type { StateStorage } from "zustand/middleware";
import {
  COMPOSER_DRAFTS_KEY,
  stampDraftKey,
  stateOwnerlessClaim,
} from "@traycer-clients/shared/draft-entry-operations";
import {
  chatDraftKey,
  type ChatDraftAddress,
} from "@/lib/drafts/chat-draft-address";
import { isJsonContent, isRecord } from "@/lib/editor/prosemirror-json";
import { CURRENT_PERSIST_VERSION, persistKey, STORE_KEYS } from "@/lib/persist";
import {
  claimPhoneRecordIfDue,
  mergePhoneDraftRecordWrite,
  removePhoneDraftRecordOwner,
  syncDraftOwnerFromAuth,
} from "@/lib/persist/draft-owner";
import { sameJsonContent } from "@/stores/home/landing-draft-content";
import {
  adoptRetiredCanvasAnnotationsForMove,
  dropRetiredWindowCanvasAnnotations,
} from "./composer-canvas-persistence";

/** What the read found: no retired record, a completed move, or a refusal. */
export type RetiredComposerAdoption = "none" | "moved" | "failed";

/**
 * Moves this device's chat drafts off the retired record keyed by chat id
 * alone onto the record keyed by task and chat, row by row, and removes the
 * retired record.
 *
 * - A row moves under the task its value names (`targetEpicId`), every other
 *   field as it was. The field itself is dropped: the key holds the task.
 * - A row that names no task cannot be placed and is deleted. The mirror never
 *   published such a row and the drafts list never showed it, so this device
 *   held its only copy (Tanveer's ruling, 30 Nov 2026).
 * - A row already saved at the same task and chat stays, and the retired row
 *   for it is dropped. Every other retired row moves, so drafts an older build
 *   wrote after a downgrade survive the next upgrade.
 *
 * Moving the same retired rows again changes nothing, so a second run, or two
 * windows loading at the same moment, write the same record.
 *
 * Every window's retired canvas annotations it can read move in the same
 * pass, by where each draft went (`adoptRetiredCanvasAnnotationsForMove`),
 * before the retired drafts are removed.
 *
 * A retired record is removed only once every row it carried has landed or
 * been deliberately dropped. A write storage refuses leaves the retired drafts
 * and the retired annotations it did not move for the next load, and never
 * stops the rest of the load. The retired interview drafts follow the same
 * rule.
 *
 * A new key rather than a version bump of the old one, because an older build
 * reads and writes only the retired key: it starts with no chat drafts and
 * never overwrites these.
 */
export function adoptLegacyComposerDrafts(
  storage: Storage,
): RetiredComposerAdoption {
  try {
    const retiredName = persistKey(STORE_KEYS.composerDraft);
    const retired = storage.getItem(retiredName);
    if (retired === null) return "none";
    const name = persistKey(STORE_KEYS.composerDraftByTask);
    const merge = withRetiredComposerDrafts(storage.getItem(name), retired);
    if (merge.record !== null) storage.setItem(name, merge.record);
    if (!adoptRetiredCanvasAnnotationsForMove(storage, merge.moved)) {
      return "failed";
    }
    // A record that does not parse is removed unread: it could not have
    // hydrated either.
    storage.removeItem(retiredName);
    return "moved";
  } catch {
    return "failed";
  }
}

interface SavedComposerRecord {
  readonly restState: Record<string, unknown>;
  readonly drafts: Record<string, unknown>;
  readonly pendingSubmittedDraftDeletes: Record<string, unknown>;
  readonly version: number;
}

function parseSavedComposerRecord(
  raw: string | null,
): SavedComposerRecord | null {
  if (raw === null) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isRecord(parsed) || !isRecord(parsed.state)) return null;
  const { state } = parsed;
  const {
    drafts: _drafts,
    pendingSubmittedDraftDeletes: _fences,
    ...restState
  } = state;
  return {
    restState,
    drafts: isRecord(state.drafts) ? state.drafts : {},
    pendingSubmittedDraftDeletes: isRecord(state.pendingSubmittedDraftDeletes)
      ? state.pendingSubmittedDraftDeletes
      : {},
    version:
      typeof parsed.version === "number"
        ? parsed.version
        : CURRENT_PERSIST_VERSION,
  };
}

/**
 * The saved record with every placeable retired row added where no row is
 * saved at its task and chat (`record`, `null` when that adds nothing), and
 * the address of each retired row whose draft is now there, by chat id: moved
 * now, or found already moved by an earlier read that stopped before removing
 * the retired record. A dropped row has no address. A saved record that does
 * not parse could not hydrate, so the retired rows replace it.
 */
function withRetiredComposerDrafts(
  savedRaw: string | null,
  retiredRaw: string,
): {
  readonly record: string | null;
  readonly moved: ReadonlyMap<string, ChatDraftAddress>;
} {
  const moved = new Map<string, ChatDraftAddress>();
  const retired = parseSavedComposerRecord(retiredRaw);
  if (retired === null) return { record: null, moved };
  const saved = parseSavedComposerRecord(savedRaw);
  const claimOwner = stateOwnerlessClaim(saved?.restState);
  const drafts: Record<string, unknown> = { ...saved?.drafts };
  const pendingSubmittedDraftDeletes: Record<string, unknown> = {
    ...saved?.pendingSubmittedDraftDeletes,
  };
  let changed = saved === null;
  for (const [chatId, row] of Object.entries(retired.drafts)) {
    const placed = placeRetiredRow(drafts, chatId, row, claimOwner);
    if (placed === null) continue;
    moved.set(chatId, placed.address);
    if (placed.written) changed = true;
  }
  for (const [draftId, fence] of Object.entries(
    retired.pendingSubmittedDraftDeletes,
  )) {
    if (
      pendingSubmittedDraftDeletes[draftId] !== undefined ||
      (claimOwner !== null &&
        pendingSubmittedDraftDeletes[stampDraftKey(claimOwner, draftId)] !==
          undefined)
    )
      continue;
    pendingSubmittedDraftDeletes[draftId] = fence;
    changed = true;
  }
  if (!changed) return { record: null, moved };
  return {
    record: JSON.stringify({
      state: {
        ...saved?.restState,
        drafts,
        pendingSubmittedDraftDeletes,
      },
      version: saved?.version ?? retired.version,
    }),
    moved,
  };
}

/**
 * Where one retired row's draft is once placed in `drafts`: written at its
 * task and chat when no row is saved there, or found there already when the
 * saved row is the same draft - the row an earlier read moved without removing
 * the retired record (a crash, a refused annotation write, or a second window
 * mid-move). `null` when the row names no task, or a different draft holds
 * its address: that draft stays and this row is dropped.
 *
 * The same draft: the same non-empty draft id. A row with no id (an older
 * build leaves a sent draft without one until the next edit) is the same
 * draft when the saved row has no id either and holds the same document,
 * which is what the earlier read wrote.
 *
 * The cost: during the one-time move, the annotation write is refused right
 * after the drafts write succeeded; the user then edits that draft, or
 * places the caret in it while its stored selection is empty, before the
 * drafts load again (the next launch, or another window opening); on that
 * retry, that draft's unsent canvas annotations are lost. Either step gives
 * the saved row another document or an id. Never draft text, never across
 * tasks. For a row whose id field is absent or in the retired prefixed form,
 * any composer write in that gap does the same, since it stores the id
 * hydration reads.
 */
function placeRetiredRow(
  drafts: Record<string, unknown>,
  chatId: string,
  row: unknown,
  claimOwner: string | null,
): { readonly address: ChatDraftAddress; readonly written: boolean } | null {
  if (chatId.length === 0 || !isRecord(row)) return null;
  const epicId = row.targetEpicId;
  if (typeof epicId !== "string" || epicId.length === 0) return null;
  const address = { epicId, chatId };
  const key = chatDraftKey(address);
  const stampedKey =
    claimOwner !== null ? stampDraftKey(claimOwner, key) : null;
  const savedRow =
    drafts[key] ?? (stampedKey !== null ? drafts[stampedKey] : undefined);
  if (savedRow === undefined) {
    drafts[key] = Object.fromEntries(
      Object.entries(row).filter(([field]) => field !== "targetEpicId"),
    );
    return { address, written: true };
  }
  if (!isRecord(savedRow)) return null;
  const draftId = storedDraftId(row);
  const sameDraft =
    draftId !== null
      ? storedDraftId(savedRow) === draftId
      : storedDraftId(savedRow) === null &&
        isJsonContent(row.content, 0) &&
        isJsonContent(savedRow.content, 0) &&
        sameJsonContent(row.content, savedRow.content);
  return sameDraft ? { address, written: false } : null;
}

/** A stored row's draft id: a non-empty string, else none. */
function storedDraftId(row: Record<string, unknown>): string | null {
  const { draftId } = row;
  return typeof draftId === "string" && draftId.length > 0 ? draftId : null;
}

/**
 * The composer store's storage: `local`, with the moves off the retired
 * records in front of every read, so a rehydrate meets the same rule as the
 * first launch.
 *
 * With no retired drafts left, retired canvas annotations this window still
 * holds have no draft to follow and are deleted
 * (`dropRetiredWindowCanvasAnnotations`).
 */
const COMPOSER_PHONE_MAP_FIELDS = [
  "drafts",
  "pendingSubmittedDraftDeletes",
] as const;

export function composerDraftStorage(local: Storage): StateStorage {
  return {
    getItem: (name) => {
      const owner = syncDraftOwnerFromAuth();
      if (owner === null) return null;
      if (adoptLegacyComposerDrafts(local) === "none") {
        dropRetiredWindowCanvasAnnotations();
      }
      claimPhoneRecordIfDue(local, COMPOSER_DRAFTS_KEY, owner);
      return local.getItem(name);
    },
    setItem: (name, value) => {
      const owner = syncDraftOwnerFromAuth();
      if (owner === null) return;
      const merged = mergePhoneDraftRecordWrite(
        local.getItem(name),
        value,
        owner,
        COMPOSER_PHONE_MAP_FIELDS,
      );
      if (merged !== null) local.setItem(name, merged);
    },
    removeItem: (name) => {
      const owner = syncDraftOwnerFromAuth();
      if (owner === null) return;
      removePhoneDraftRecordOwner(
        local,
        name,
        owner,
        COMPOSER_PHONE_MAP_FIELDS,
      );
    },
  };
}
