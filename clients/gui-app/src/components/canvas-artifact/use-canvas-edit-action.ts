import { useState } from "react";
import type {
  ArtboardEdit,
  EpicEditArtboardResponse,
} from "@traycer/protocol/host/epic/artboard-edit";
import { useArtboardEdit } from "./use-artboard-edit";
import { isCanvasStructureEdit } from "./canvas-structure-identity";
import {
  sameCanvasElement,
  useCanvasSelectionStore,
  type CanvasSelection,
} from "./canvas-selection-store";

export function canvasSelectionIsCurrent(target: CanvasSelection): boolean {
  const state = useCanvasSelectionStore.getState();
  const current = state.selection;
  return (
    state.pendingPick === null &&
    current !== null &&
    current.artifactId === target.artifactId &&
    current.boardPath === target.boardPath &&
    current.servedSha256 === target.servedSha256 &&
    sameCanvasElement(current.element, target.element)
  );
}

const MAY_BE_IN_FILE: ReadonlySet<string> = new Set([
  "outcome-unknown",
  "accepted-pending",
]);

type SavedCanvasEdit = Extract<EpicEditArtboardResponse, { ok: true }>;

/**
 * The host's answer once it saved the edit, `null` when it did not, and
 * `"unknown"` when the edit was sent and may be in the file, or is in it and
 * only its page is late.
 */
export type CanvasEditResult = SavedCanvasEdit | "unknown" | null;

/** What to say when an edit was sent and nobody knows whether it was saved. */
const EDIT_MAY_BE_SAVED =
  "The change may have been saved. Check the page before making another edit.";

/** The message for an edit that failed without the host's refusal. */
export function canvasEditFailureMessage(mayBeSaved: boolean): string {
  return mayBeSaved
    ? EDIT_MAY_BE_SAVED
    : "The change could not be saved. Try again.";
}

export function useCanvasEditAction(artifactId: string) {
  // An edit can outlive the control that sent it, so the save runs even after
  // unmount; only its message is then moot.
  const mutation = useArtboardEdit(artifactId);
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
      const result = await mutation.mutateAsync({
        selection,
        edit,
        ...(isCanvasStructureEdit(edit)
          ? {
              structureGeneration:
                useCanvasSelectionStore.getState().generation,
            }
          : {}),
      });
      if (result.ok) return result;
      setMessage(result.detail);
      return MAY_BE_IN_FILE.has(result.reason) ? "unknown" : null;
    } catch (error) {
      const mayBeSaved = mutation.mayBeSaved(error);
      setMessage(canvasEditFailureMessage(mayBeSaved));
      return mayBeSaved ? "unknown" : null;
    }
  };
  /** The host's answer once it saved the edit, else `null`. */
  const apply = async (
    selection: CanvasSelection,
    edit: ArtboardEdit,
  ): Promise<SavedCanvasEdit | null> => {
    const result = await attempt(selection, edit);
    return result === "unknown" ? null : result;
  };
  return {
    attempt,
    apply,
    message,
    setMessage,
    pending: mutation.isPending,
    computerNeeded: mutation.computerNeeded,
  };
}
