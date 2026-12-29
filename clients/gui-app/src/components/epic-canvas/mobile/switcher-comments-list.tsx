import { useMemo } from "react";
import { CommentSidebarPanel } from "@/components/comments";
import { SwitcherListEmpty } from "@/components/epic-canvas/mobile/switcher-list-row";
import { selectMobileTile } from "@/components/epic-canvas/mobile/mobile-tile-selection";
import { KEYBOARD_FOCUS_OWNER_PROPS } from "@/hooks/ui/use-keyboard-focus-layout";
import { useArtifactCommentTarget } from "@/hooks/epic/use-artifact-comment-target";
import { isCommentArtifactKind } from "@/lib/comments/artifact-comment-kind";
import { useEpicCanvas } from "@/stores/epics/canvas/store";

interface SwitcherCommentsListProps {
  readonly epicId: string;
  readonly tabId: string;
}

/**
 * Comments category: the same `CommentSidebarPanel` the desktop left panel
 * mounts, scoped to the artifact the phone is currently showing. Comments are
 * artifact-scoped, so the panel needs one - and the phone shows exactly one tile
 * at a time, which makes "the artifact under discussion" unambiguous.
 *
 * The artifact comes from {@link selectMobileTile}, the same rule that picked
 * the tile on screen, rather than from the canvas store's active-pane selectors:
 * those answer `null` whenever `activePaneId` is, while the phone still falls
 * back to the first pane's tile and shows an artifact. Reading them here would
 * blank the panel underneath a visibly-open artifact.
 *
 * A terminal, a diff, a PR or an empty pane has no threads to list, and the
 * category is permanently on the bar (see `switcher-categories`), so that case
 * says what it is waiting for instead of rendering an empty surface.
 */
export function SwitcherCommentsList(props: SwitcherCommentsListProps) {
  const { epicId, tabId } = props;
  const canvas = useEpicCanvas(tabId);
  const shownTile = useMemo(
    () => selectMobileTile(canvas)?.ref ?? null,
    [canvas],
  );
  const file = useArtifactCommentTarget(
    shownTile?.type === "file" ? shownTile.id : null,
    "file",
  );
  const artifact =
    shownTile !== null &&
    (isCommentArtifactKind(shownTile.type) ||
      (shownTile.type === "file" && file?.commentable === true))
      ? shownTile
      : null;

  if (artifact === null) {
    return (
      <SwitcherListEmpty
        message="Open an artifact to read its comments."
        description={null}
      />
    );
  }

  return (
    <div
      {...KEYBOARD_FOCUS_OWNER_PROPS}
      className="flex min-h-0 flex-1 flex-col overflow-hidden"
    >
      <CommentSidebarPanel
        epicId={epicId}
        viewTabId={tabId}
        tileInstanceId={artifact.instanceId}
        activeArtifactId={artifact.id}
        activeArtifactType={artifact.type}
      />
    </div>
  );
}
