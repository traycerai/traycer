import { useLayoutEffect } from "react";
import { toast } from "sonner";
import type { CanvasRetypeChange } from "./canvas-inline-text-edit";
import type { CanvasLayoutStorePort } from "./canvas-layout-store";
import type { LiveBoardRevisions } from "./live-board-revisions";
import {
  canvasEditFailureMessage,
  useCanvasEditAction,
} from "./use-canvas-edit-action";

/** What to say of a text that undo or redo left as it is. */
function textLeftMessage({ edit }: CanvasRetypeChange): string {
  // A computer can be unable to put a text back into an element without one.
  return "expectedText" in edit && edit.expectedText === ""
    ? "This text could not be put back."
    : "This text has changed since, so it was left as it is.";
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
    if (result === null || result === "unknown") {
      if (result === null) store.putBackText(change);
      toast.info(canvasEditFailureMessage(result === "unknown"));
    } else if (result === "refused" || result.splices.length === 0) {
      // Without splices, somebody else has written this very text there.
      store.settleText(change, null);
      toast.info(textLeftMessage(change));
    } else store.settleText(change, result.tid);
  };
  useLayoutEffect(() => store.sendTextsWith((change) => void send(change)));
  return null;
}
