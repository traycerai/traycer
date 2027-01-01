import { useEpicPermissionRole } from "@/lib/epic-selectors";
import { isEditableRole } from "@/lib/epic-permissions";
import { appLogger } from "@/lib/logger";
import { rememberAttachedCommentTid } from "@/stores/comments/attached-comment-revision-store";
import {
  isCanvasBoardRoot,
  type CanvasSelection,
} from "./canvas-selection-store";
import type { LiveBoardRevisions } from "./live-board-revisions";
import { useArtboardEdit } from "./use-artboard-edit";

/**
 * Gives the element of a comment that was just attached to a chat an id in its
 * file, as a comment posted on it does, so that the comment finds the element
 * on any later version. Nothing waits for it: an element that cannot take an id
 * goes without, and so does a message sent before the id is there.
 */
export function useAttachedElementId(
  artifactId: string,
  revisions: LiveBoardRevisions,
): (annotationId: string, selection: CanvasSelection) => void {
  const { mutateAsync, computerNeeded } = useArtboardEdit(
    artifactId,
    revisions,
  );
  const canEdit = isEditableRole(useEpicPermissionRole());
  return (annotationId, selection) => {
    const { element } = selection;
    if (
      !canEdit ||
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
    void mutateAsync({ selection, edit: { kind: "insert-tid-only" } }).then(
      (answer) => {
        if (!answer.ok) goWithout(answer.reason);
        else if (answer.tid !== null)
          rememberAttachedCommentTid(annotationId, answer.tid);
      },
      (error: unknown) =>
        goWithout(error instanceof Error ? error.name : "unknown"),
    );
  };
}
