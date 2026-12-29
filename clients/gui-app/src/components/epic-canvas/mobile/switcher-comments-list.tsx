import { use } from "react";
import { CommentSidebarPanel } from "@/components/comments";
import { SwitcherListEmpty } from "@/components/epic-canvas/mobile/switcher-list-row";
import { useMobileTileReading } from "@/components/epic-canvas/mobile/use-mobile-tile-level2-form";
import { KEYBOARD_FOCUS_OWNER_PROPS } from "@/hooks/ui/use-keyboard-focus-layout";
import { useArtifactCommentTarget } from "@/hooks/epic/use-artifact-comment-target";
import { MobileTileOpenTargetContext } from "@/lib/canvas/tile-open/mobile-tile-open-target-context";
import { isCommentArtifactKind } from "@/lib/comments/artifact-comment-kind";

interface SwitcherCommentsListProps {
  readonly epicId: string;
  readonly tabId: string;
}

/**
 * Comments category: the same `CommentSidebarPanel` the desktop left panel
 * mounts, scoped to the artifact of the tile this list belongs to: the second
 * tile's own list names its slot, and every other list is the first tile's.
 *
 * The artifact comes from the rule that picked the tile on screen, rather than
 * from the canvas store's active-pane selectors: those answer `null` whenever
 * `activePaneId` is, while the phone still falls back to the first pane's tile
 * and shows an artifact. Reading them here would blank the panel underneath a
 * visibly-open artifact.
 *
 * A terminal, a diff, a PR or an empty pane has no threads to list, and the
 * category is permanently on the bar (see `switcher-categories`), so that case
 * says what it is waiting for instead of rendering an empty surface.
 */
export function SwitcherCommentsList(props: SwitcherCommentsListProps) {
  const { epicId, tabId } = props;
  const { primary, secondary } = useMobileTileReading(tabId);
  const slot = use(MobileTileOpenTargetContext)?.slot ?? "primary";
  // The list that chooses a second tile names its slot before one is there.
  const shownTile =
    ((slot === "secondary" ? secondary : null) ?? primary)?.ref ?? null;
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
