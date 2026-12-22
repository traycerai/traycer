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

type SavedCanvasEdit = Extract<EpicEditArtboardResponse, { ok: true }>;

export function useCanvasEditAction(artifactId: string) {
  // An edit can outlive the control that sent it, so the save runs even after
  // unmount; only its message is then moot.
  const mutation = useArtboardEdit(artifactId);
  const [message, setMessage] = useState<string | null>(null);
  /** The host's answer once it saved the edit, or `null` when it did not. */
  const apply = async (
    selection: CanvasSelection,
    edit: ArtboardEdit,
  ): Promise<SavedCanvasEdit | null> => {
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
      return null;
    } catch {
      setMessage("The change could not be saved. Try again.");
      return null;
    }
  };
  return {
    apply,
    message,
    setMessage,
    pending: mutation.isPending,
    computerNeeded: mutation.computerNeeded,
  };
}
