import { useState } from "react";
import type {
  ArtboardEdit,
  EpicEditArtboardResponse,
} from "@traycer/protocol/host/epic/artboard-edit";
import { BoardStillSavingError } from "@/lib/comments/board-file-order";
import { MAY_BE_IN_FILE, PASSES_LATER } from "./artboard-edit-refusals";
import type { LiveBoardRevisions } from "./live-board-revisions";
import { useArtboardEdit } from "./use-artboard-edit";
import {
  isSelectedOnCanvas,
  useCanvasSelectionStore,
  type CanvasSelection,
} from "./canvas-selection-store";

export function canvasSelectionIsCurrent(target: CanvasSelection): boolean {
  return (
    useCanvasSelectionStore.getState().pendingPick === null &&
    isSelectedOnCanvas(target)
  );
}

type SavedCanvasEdit = Extract<EpicEditArtboardResponse, { ok: true }>;

/**
 * The host's answer once it saved the edit, `null` when it did not and the same
 * edit can be sent again, and `"refused"` when that would not help: its element
 * or text is another one by now. `"unknown"` when the edit was sent and may be
 * in the file, or is in it and only its page is late.
 */
export type CanvasEditResult = SavedCanvasEdit | "refused" | "unknown" | null;

/** What to say when an edit was sent and nobody knows whether it was saved. */
const EDIT_MAY_BE_SAVED =
  "The change may have been saved. Check the page before making another edit.";

/** The message for an edit that failed without the host's refusal. */
export function canvasEditFailureMessage(mayBeSaved: boolean): string {
  return mayBeSaved
    ? EDIT_MAY_BE_SAVED
    : "The change could not be saved. Try again.";
}

export function useCanvasEditAction(
  artifactId: string,
  revisions: LiveBoardRevisions,
) {
  // An edit can outlive the control that sent it, so the save runs even after
  // unmount; only its message is then moot.
  const mutation = useArtboardEdit(artifactId, revisions);
  const [message, setMessage] = useState<string | null>(null);
  const attempt = async (
    selection: CanvasSelection,
    edit: ArtboardEdit,
  ): Promise<CanvasEditResult> => {
    // The surfaces draw disabled while a computer is needed; a path that
    // still reaches here sends nothing and claims no failure.
    if (mutation.computerNeeded) return null;
    if (selection.element.generated) {
      setMessage("Ask the agent to change this element.");
      return null;
    }
    try {
      setMessage(null);
      const result = await mutation.mutateAsync({ selection, edit });
      if (result.ok) return result;
      setMessage(result.detail);
      if (MAY_BE_IN_FILE.has(result.reason)) return "unknown";
      // A place in a file that changed since stays wrong. An id does not.
      return PASSES_LATER.has(result.reason) && selection.element.tid !== null
        ? null
        : "refused";
    } catch (error) {
      const mayBeSaved = mutation.mayBeSaved(error);
      setMessage(
        error instanceof BoardStillSavingError
          ? error.message
          : canvasEditFailureMessage(mayBeSaved),
      );
      return mayBeSaved ? "unknown" : null;
    }
  };
  return {
    attempt,
    message,
    setMessage,
    pending: mutation.isPending,
  };
}
