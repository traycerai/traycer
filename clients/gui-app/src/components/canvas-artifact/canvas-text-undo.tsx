import { useLayoutEffect } from "react";
import { toast } from "sonner";
import type { CanvasRetypeChange } from "./canvas-inline-text-edit";
import type { CanvasLayoutStorePort } from "./canvas-layout-store";
import type { LiveBoardRevisions } from "./live-board-revisions";
import {
  canvasEditFailureMessage,
  useCanvasEditAction,
  type CanvasEditResult,
} from "./use-canvas-edit-action";

/** What to say when undo or redo did not put a text back; null when it did. */
function textUndoMessage(
  { edit }: CanvasRetypeChange,
  result: CanvasEditResult,
): string | null {
  if (result === "refused")
    // An emptied element has no text in the file for a computer to change.
    return "expectedText" in edit && edit.expectedText === ""
      ? "This text could not be put back."
      : "This text has changed since, so it was left as it is.";
  if (result === null || result === "unknown")
    return canvasEditFailureMessage(result === "unknown");
  return null;
}

/**
 * Sends the texts that undo and redo put back. They are in the boards' files,
 * so they go the way a retype goes, not with the edits of the canvas file.
 */
export function CanvasTextUndo({
  artifactId,
  revisions,
  store,
}: {
  readonly artifactId: string;
  readonly revisions: LiveBoardRevisions;
  readonly store: CanvasLayoutStorePort;
}): null {
  const { attempt } = useCanvasEditAction(artifactId, revisions);
  const send = async (change: CanvasRetypeChange): Promise<void> => {
    const result = await attempt(change.selection, change.edit);
    if (result === null) store.putBackText(change);
    else if (result === "refused") store.settleText(change, null);
    else if (result !== "unknown") store.settleText(change, result.tid);
    const message = textUndoMessage(change, result);
    if (message !== null) toast.info(message);
  };
  useLayoutEffect(() => store.sendTextsWith((change) => void send(change)));
  return null;
}
