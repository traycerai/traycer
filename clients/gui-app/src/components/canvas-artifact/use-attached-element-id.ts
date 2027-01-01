import { mayWriteComments } from "@/hooks/comments/use-comment-thread-mutations";
import {
  captureCommentOrigin,
  commentOriginStands,
} from "@/lib/comments/comment-write-origin";
import { isEditableRole } from "@/lib/epic-permissions";
import { appLogger } from "@/lib/logger";
import { useOpenEpicHandle } from "@/providers/use-open-epic-handle";
import { rememberAttachedCommentTid } from "@/stores/comments/attached-comment-revision-store";
import { actingPermissionRole } from "@/stores/epics/open-epic/task-access";
import {
  isCanvasBoardRoot,
  type CanvasSelection,
} from "./canvas-selection-store";
import type { LiveBoardRevisions } from "./live-board-revisions";
import { useArtboardEdit } from "./use-artboard-edit";

/** Gives the selected element an id for the comment, if it can have one. */
type GiveElementId = (annotationId: string, selection: CanvasSelection) => void;

/**
 * Gives the element of a comment that was just attached to a chat an id in its
 * file, as a comment posted on it does, so that the comment finds the element
 * on any later version. Nothing waits for it: an element that cannot take an id
 * goes without, and so does a message sent before the id is there.
 *
 * Called at the press. Nobody asked for the write itself, so it goes out only
 * while the person who pressed is signed in and may change the task, which can
 * end while the comment is photographed or the edit waits for its turn.
 */
export function useAttachedElementId(
  artifactId: string,
  revisions: LiveBoardRevisions,
): () => GiveElementId {
  const { mutateAsyncWhile, computerNeeded } = useArtboardEdit(
    artifactId,
    revisions,
  );
  const task = useOpenEpicHandle();
  const giveId = (
    annotationId: string,
    selection: CanvasSelection,
    mayWrite: () => boolean,
  ): void => {
    const { element } = selection;
    if (
      !mayWrite() ||
      computerNeeded ||
      element.tid !== null ||
      element.marker === null ||
      element.generated ||
      isCanvasBoardRoot(element)
    )
      return;
    const goWithout = (reason: string): void =>
      appLogger.warn("[comments] attached element got no id", {
        artifactId,
        reason,
      });
    void mutateAsyncWhile(
      { selection, edit: { kind: "insert-tid-only" } },
      mayWrite,
    ).then(
      (answer) => {
        if (!answer.ok) goWithout(answer.reason);
        else if (answer.tid !== null)
          rememberAttachedCommentTid(annotationId, answer.tid);
      },
      (error: unknown) =>
        goWithout(error instanceof Error ? error.name : "unknown"),
    );
  };
  return () => {
    const origin = captureCommentOrigin(task, task.store.getState().epicId);
    const mayWrite = (): boolean =>
      commentOriginStands(origin) &&
      mayWriteComments(task) &&
      isEditableRole(actingPermissionRole(task.store.getState()));
    return (annotationId, selection) =>
      giveId(annotationId, selection, mayWrite);
  };
}
