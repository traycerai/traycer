import { create } from "zustand";

import type { ExplicitTilePlacement } from "@/lib/canvas/tile-open/intent";
import type { GuiHarnessId } from "@traycer/protocol/host/index";
import {
  isNewConversationDraftOccupied,
  useNewConversationModalStore,
} from "@/stores/epics/new-conversation-modal-store";

/**
 * Transient "open the New Conversation modal here" request. Set from the
 * creation triggers (sidebar `+`, in-pane PaneOpener, ⌘K palette) - including
 * non-React command `run()`s via `getState()` - and consumed by the per-tab
 * `NewConversationModalHost`. One modal at a time; the host clears the request
 * on close / submit.
 *
 * Kept separate from the per-epic draft store (`new-conversation-modal-store`,
 * which owns content / settings / composer mode) because placement is
 * tab-scoped and lives only for the duration of a single open.
 */
export interface NewConversationModalOpenRequest {
  readonly epicId: string;
  readonly tabId: string;
  /**
   * Explicit placement for the tile the modal creates, or `null` to let the
   * conversation tile-placement setting decide. Only the in-pane
   * PaneOpener names a pane; the sidebar `+` and the palette pass `null`.
   */
  readonly placement: ExplicitTilePlacement | null;
  /**
   * Parent conversation id when the modal was opened to create a CHILD chat
   * (the per-row `+` in the chats tree). `null` for a top-level chat (sidebar
   * panel `+`, ⌘K palette, in-pane PaneOpener). The body threads this into
   * `epic.createChat` and seeds the workspace from the parent's binding so a
   * child inherits the parent's worktree.
   */
  readonly parentId: string | null;
  /**
   * Host the conversation must be created on, for a trigger that already
   * belongs to one. `null` follows the app-wide active host, which is what the
   * sidebar `+`, the ⌘K palette and the in-pane PaneOpener want - they are
   * app-wide surfaces with no host of their own.
   *
   * The terminal quote control is the exception: its tile is bound to a
   * `hostId` for life, and the chat it starts has to land on that same host or
   * the terminal it quotes is on a machine the new chat cannot see.
   */
  readonly hostId: string | null;
  /** The open gesture carries a reference that only this host can resolve. */
  readonly requiresNamedHost?: boolean;
  /** Browse these models when recovering a sandbox send's draft. */
  readonly modelPickerHarnessId?: GuiHarnessId;
  /** Mounts an open box again, which reads its draft only as it mounts. */
  readonly box?: string;
}

interface NewConversationModalOpenStore {
  readonly request: NewConversationModalOpenRequest | null;
  readonly open: (request: NewConversationModalOpenRequest) => void;
  readonly close: () => void;
  readonly releaseNamedHost: (
    request: NewConversationModalOpenRequest,
  ) => boolean;
}

export const useNewConversationModalOpenStore =
  create<NewConversationModalOpenStore>()((set, get) => ({
    request: null,
    open: (request) => set({ request }),
    close: () => set({ request: null }),
    releaseNamedHost: (request) => {
      if (
        get().request !== request ||
        request.hostId === null ||
        request.requiresNamedHost === true
      )
        return false;
      set({ request: { ...request, hostId: null } });
      return true;
    },
  }));

/**
 * Closes the task's open New bot box before a returned message is put in its
 * empty draft: an open box does not follow this window's writes, and its first
 * key would replace the message. A box with something in it keeps its draft.
 */
export function closeEmptyNewBotBox(
  epicId: string,
  userId: string | null,
): void {
  const { request, close } = useNewConversationModalOpenStore.getState();
  if (request?.epicId !== epicId) return;
  const { draftPatchesByEpicId } = useNewConversationModalStore.getState();
  if (!isNewConversationDraftOccupied(draftPatchesByEpicId[epicId], userId))
    close();
}
