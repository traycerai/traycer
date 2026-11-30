import type { StateStorage } from "zustand/middleware";
import {
  chatDraftAddressFromKey,
  chatDraftKey,
  type ChatDraftAddress,
} from "@/lib/drafts/chat-draft-address";
import { isRecord } from "@/lib/editor/prosemirror-json";
import { CURRENT_PERSIST_VERSION, persistKey, STORE_KEYS } from "@/lib/persist";
import { adoptRetiredWindowCanvasAnnotations } from "./composer-canvas-persistence";

type AddressesByChatId = ReadonlyMap<string, ReadonlyArray<ChatDraftAddress>>;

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
 * Returns where each retired row's draft is, by chat id: its address when it
 * moved, now or on an earlier read that stopped before removing the retired
 * record; nothing when it was dropped. `null` when there was no retired
 * record, or storage refused and the retired record stays for the next read.
 *
 * A new key rather than a version bump of the old one, because an older build
 * reads and writes only the retired key: it starts with no chat drafts and
 * never overwrites these.
 */
export function adoptLegacyComposerDrafts(
  storage: Storage,
): AddressesByChatId | null {
  try {
    const retiredName = persistKey(STORE_KEYS.composerDraft);
    const retired = storage.getItem(retiredName);
    if (retired === null) return null;
    const name = persistKey(STORE_KEYS.composerDraftByTask);
    const merge = withRetiredComposerDrafts(storage.getItem(name), retired);
    if (merge.record !== null) storage.setItem(name, merge.record);
    // A record that does not parse is removed unread: it could not have
    // hydrated either.
    storage.removeItem(retiredName);
    return merge.moved;
  } catch {
    // Storage blocked or full: the retired record stays for the next read.
    return null;
  }
}

interface SavedComposerRecord {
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
  return {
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
 * the address of each retired row whose draft is now there. A saved record
 * that does not parse could not hydrate, so the retired rows replace it.
 */
function withRetiredComposerDrafts(
  savedRaw: string | null,
  retiredRaw: string,
): {
  readonly record: string | null;
  readonly moved: AddressesByChatId;
} {
  const moved = new Map<string, ReadonlyArray<ChatDraftAddress>>();
  const retired = parseSavedComposerRecord(retiredRaw);
  if (retired === null) return { record: null, moved };
  const saved = parseSavedComposerRecord(savedRaw);
  const drafts: Record<string, unknown> = { ...saved?.drafts };
  const pendingSubmittedDraftDeletes: Record<string, unknown> = {
    ...saved?.pendingSubmittedDraftDeletes,
  };
  let changed = saved === null;
  for (const [chatId, row] of Object.entries(retired.drafts)) {
    const placed = placeRetiredRow(drafts, chatId, row);
    if (placed === null) continue;
    moved.set(chatId, [placed.address]);
    if (placed.written) changed = true;
  }
  for (const [draftId, fence] of Object.entries(
    retired.pendingSubmittedDraftDeletes,
  )) {
    if (pendingSubmittedDraftDeletes[draftId] !== undefined) continue;
    pendingSubmittedDraftDeletes[draftId] = fence;
    changed = true;
  }
  if (!changed) return { record: null, moved };
  return {
    record: JSON.stringify({
      state: { drafts, pendingSubmittedDraftDeletes },
      version: saved?.version ?? retired.version,
    }),
    moved,
  };
}

/**
 * Where one retired row's draft is once placed in `drafts`: written at its
 * task and chat when no row is saved there, or found there already when the
 * saved row has its draft id - the same row, moved by an earlier read that
 * never removed the retired record (a crash, or a second window mid-move).
 * `null` when the row names no task, or a different draft holds its address:
 * that draft stays and this row is dropped.
 */
function placeRetiredRow(
  drafts: Record<string, unknown>,
  chatId: string,
  row: unknown,
): { readonly address: ChatDraftAddress; readonly written: boolean } | null {
  if (chatId.length === 0 || !isRecord(row)) return null;
  const epicId = row.targetEpicId;
  if (typeof epicId !== "string" || epicId.length === 0) return null;
  const address = { epicId, chatId };
  const key = chatDraftKey(address);
  const savedRow = drafts[key];
  if (savedRow === undefined) {
    drafts[key] = Object.fromEntries(
      Object.entries(row).filter(([field]) => field !== "targetEpicId"),
    );
    return { address, written: true };
  }
  return isRecord(savedRow) && savedRow.draftId === row.draftId
    ? { address, written: false }
    : null;
}

/** Every saved draft's address, by its chat id, from the saved record. */
function savedDraftAddressesByChatId(raw: string | null): AddressesByChatId {
  const byChatId = new Map<string, ChatDraftAddress[]>();
  if (raw === null) return byChatId;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed) || !isRecord(parsed.state)) return byChatId;
    if (!isRecord(parsed.state.drafts)) return byChatId;
    for (const key of Object.keys(parsed.state.drafts)) {
      const address = chatDraftAddressFromKey(key);
      if (address === null) continue;
      const addresses = byChatId.get(address.chatId) ?? [];
      addresses.push(address);
      byChatId.set(address.chatId, addresses);
    }
  } catch {
    // An unreadable record places nothing.
  }
  return byChatId;
}

/**
 * The composer store's storage: `local`, with the moves off the retired
 * records in front of every read, so a rehydrate meets the same rule as the
 * first launch.
 *
 * This window's canvas annotations follow the retired row of their chat
 * while the retired record is there to read. A window that loads after
 * another one removed it places each entry by the saved drafts instead.
 */
export function composerDraftStorage(local: Storage): StateStorage {
  return {
    getItem: (name) => {
      const moved = adoptLegacyComposerDrafts(local);
      const raw = local.getItem(name);
      adoptRetiredWindowCanvasAnnotations(
        moved ?? savedDraftAddressesByChatId(raw),
      );
      return raw;
    },
    setItem: (name, value) => {
      local.setItem(name, value);
    },
    removeItem: (name) => {
      local.removeItem(name);
    },
  };
}
