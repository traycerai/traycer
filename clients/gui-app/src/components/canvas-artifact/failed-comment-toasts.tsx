import { useEffect, useEffectEvent, useId, useSyncExternalStore } from "react";
import { toast } from "sonner";
import { v4 as uuidv4 } from "uuid";
import type { CommentThreadWire } from "@traycer/protocol/host/epic/unary-schemas";
import { useTileBodyVisible } from "@/components/epic-canvas/hooks/use-tile-body-visible";
import { useEpicTileNavigation } from "@/hooks/epic/use-epic-tile-navigation";
import { useIsMobileViewport } from "@/hooks/ui/use-mobile-viewport";
import { tileIntent } from "@/lib/canvas/tile-open/intent";
import { tileShowing } from "@/lib/comments/comment-editor-registry";
import { openCommentThread } from "@/lib/comments/open-comment-thread";
import { pendingCommentText } from "@/lib/comments/pending-comment-text";
import {
  filePendingCommentSurface,
  usePendingCommentListed,
  useSpeaksForHiddenComment,
} from "@/stores/comments/pending-comment-sight-store";
import {
  usePendingComments,
  type PendingComment,
  type PendingCommentStatus,
} from "@/stores/comments/pending-comment-store";
import { useIsActiveEpicArtifact } from "@/stores/epics/canvas/store";
import { makeOpenableNodeRef } from "@/stores/epics/canvas/types";
import { useMainPanelCollapsed } from "@/stores/epics/left-panel-store";
import { usesModalTaskPanel } from "@/stores/tabs/tab-split-mode";
import type { CanvasAnnotationScope } from "./canvas-annotation-action";
import {
  boardPinsShown,
  type CanvasFrameRegistry,
} from "./canvas-frame-registry";

/**
 * How long a failed comment is out of sight before its toast. A page loading
 * again, a mode change and an opening panel each hide one for a moment.
 */
const OUT_OF_SIGHT_MS = 1_000;

/**
 * The failures whose toast the reader closed. Each failure files its own
 * status, so a comment that fails again has its own toast.
 */
const closed = new WeakSet<PendingCommentStatus>();

/**
 * Whether the surface has a pin for the comment, or will once its board or
 * canvas page is in view; `null` while it takes no comments, as on an older
 * version.
 */
function hasPinPlace(
  registry: CanvasFrameRegistry,
  { threadId, data }: CommentThreadWire,
): boolean | null {
  const { view } = registry;
  if (view === null) return null;
  const { anchorKind, artboard, noteId } = data;
  if (anchorKind === "canvas-point") {
    // A comment on a drawn item is wherever the item is now.
    const page = noteId === undefined ? data.page : view.notePages.get(noteId);
    return !view.play && page !== undefined && view.drawn.pages.includes(page);
  }
  if (artboard === undefined) return false;
  const { crashed, unplacedComments } = registry.get(artboard);
  return (
    view.drawn.boards.includes(artboard) &&
    boardPinsShown(view, artboard) &&
    !crashed &&
    !unplacedComments.includes(threadId)
  );
}

/**
 * Keeps each comment that could not be saved, or confirmed, in sight while its
 * canvas or HTML page is: one with neither a pin nor a card in the open
 * comments panel has a toast instead, a single one however many surfaces show
 * the artifact.
 */
export function FailedCommentToasts(props: {
  readonly scope: CanvasAnnotationScope;
  readonly registry: CanvasFrameRegistry;
}) {
  const pending = usePendingComments(
    props.scope.epicId,
    props.scope.artifactId,
  );
  return pending.map((entry) =>
    entry.status.state === "failed" ? (
      <FailedCommentToast
        key={entry.thread.threadId}
        {...props}
        entry={entry}
      />
    ) : null,
  );
}

function FailedCommentToast(props: {
  readonly scope: CanvasAnnotationScope;
  readonly registry: CanvasFrameRegistry;
  readonly entry: PendingComment;
}) {
  const { scope, registry } = props;
  const { thread, status } = props.entry;
  const { threadId } = thread;
  const { viewTabId, artifactId } = scope;
  const surfaceId = useId();
  const pinned = useSyncExternalStore(registry.subscribe, () =>
    hasPinPlace(registry, thread),
  );
  const listed = usePendingCommentListed(viewTabId, threadId);
  const mobile = useIsMobileViewport();
  const sidebarCollapsed = useMainPanelCollapsed(viewTabId);
  const onScreen = useTileBodyVisible();
  const isActiveTile = useIsActiveEpicArtifact(viewTabId, artifactId);
  const { openTile } = useEpicTileNavigation();
  // By then the artifact can be in front in another tile than this one.
  const activate = (): void =>
    openCommentThread(
      {
        epicId: scope.epicId,
        artifactId,
        viewTabId,
        tileInstanceId: tileShowing(viewTabId, artifactId),
        usesModal: usesModalTaskPanel(viewTabId),
      },
      threadId,
    );
  const show = useEffectEvent((): void => {
    if (isActiveTile) {
      activate();
      return;
    }
    // The panel lists the comments of the task's active tile.
    openTile(
      tileIntent(
        makeOpenableNodeRef({
          id: artifactId,
          instanceId: uuidv4(),
          type: scope.artifactType,
          name: scope.artifactTitle,
          hostId: scope.hostId,
        }),
        { tabId: viewTabId },
        "single",
        "direct_ui",
      ),
      "user",
    );
    // The phone's drawer closes when another tile comes to the front, so it
    // opens once that has happened.
    window.setTimeout(activate);
  });
  const inPanel = listed && (mobile || !sidebarCollapsed);
  const shown = pinned === null ? null : pinned || inPanel;
  useEffect(
    () =>
      onScreen && shown !== null
        ? filePendingCommentSurface({ threadId, surfaceId, shown })
        : undefined,
    [onScreen, shown, threadId, surfaceId],
  );
  const raises = useSpeaksForHiddenComment(threadId, surfaceId);
  useEffect(() => {
    if (!raises || closed.has(status)) return;
    let ended = false;
    let toastId: string | number | null = null;
    const timer = window.setTimeout(() => {
      toastId = toast.error(pendingCommentText(status), {
        duration: Infinity,
        action: {
          label: "Show comment",
          onClick: (event) => {
            // It goes once the panel has the comment.
            event.preventDefault();
            show();
          },
        },
        onDismiss: () => {
          if (!ended) closed.add(status);
        },
      });
    }, OUT_OF_SIGHT_MS);
    return () => {
      ended = true;
      window.clearTimeout(timer);
      if (toastId !== null) toast.dismiss(toastId);
    };
  }, [raises, status]);
  return null;
}
