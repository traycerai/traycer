import { v4 as uuidv4 } from "uuid";
import type { EpicIndexArtifact } from "@traycer/protocol/host/epic/index-subscribe";
import {
  openInMobileTile,
  openInSidePane,
} from "@/lib/bots-in-tasks/open-task-pane";
import type { MobileTileOpenTarget } from "@/lib/canvas/tile-open/mobile-tile-open-target-context";
import {
  requestAttachedCommentReveal,
  tileShowing,
  type AttachedCommentPlace,
} from "@/lib/comments/comment-editor-registry";
import { displayTitle } from "@/lib/display-title";
import { leaveFocusWhile } from "@/lib/nested-route-dom-focus";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import {
  isOpenableEpicNodeKind,
  makeOpenableNodeRef,
} from "@/stores/epics/canvas/types";

/**
 * Opens the artifact an attached comment is on beside the chat, and shows its
 * place there: in the phone's other tile where two fit, or else in the task's
 * side pane. The keyboard focus stays in the message being written. A page open
 * at an older version goes back to the latest, the only one comments are on.
 */
export function openAttachedComment(
  target: {
    readonly epicId: string;
    readonly artifact: Pick<EpicIndexArtifact, "id" | "kind" | "title">;
    readonly hostId: string;
    readonly mobileTarget: MobileTileOpenTarget | null;
  },
  place: AttachedCommentPlace,
): void {
  const { epicId, artifact, hostId, mobileTarget } = target;
  const canvas = useEpicCanvasStore.getState();
  const viewTabId = canvas.resolveTabIdForEpic(epicId);
  if (viewTabId === null || !isOpenableEpicNodeKind(artifact.kind)) return;
  const node = makeOpenableNodeRef({
    id: artifact.id,
    instanceId: uuidv4(),
    type: artifact.kind,
    name: displayTitle(artifact.title, artifact.kind),
    hostId,
  });
  leaveFocusWhile(() => {
    if (openInMobileTile(epicId, node, mobileTarget) === null)
      openInSidePane(epicId, node);
  });
  const tileInstanceId = tileShowing(viewTabId, artifact.id);
  if (tileInstanceId !== null && artifact.kind === "html")
    canvas.updateHtmlArtifactVersionInTab(viewTabId, tileInstanceId, null);
  requestAttachedCommentReveal(
    { epicId, artifactId: artifact.id, viewTabId, tileInstanceId },
    place,
  );
}
