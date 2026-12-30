import { ThreadDraftContext, threadDraftStore } from "./thread-drafts";
import { useArtifactCommentTarget } from "@/hooks/epic/use-artifact-comment-target";
import { useEpicSessionHostClient } from "@/hooks/epic/use-epic-session-host-client";
import {
  useEpicLaneCommentThreads,
  useEpicLaneCommentThreadsDroppedAt,
} from "@/hooks/comments/use-lane-comment-threads";
import { requestCommentThreadAnchorReveal } from "@/lib/comments/comment-editor-registry";
import { isEditableRole } from "@/lib/epic-permissions";
import {
  useEpicArtifactBodySyncing,
  useEpicCommentRoomAvailability,
  useEpicPermissionRole,
} from "@/lib/epic-selectors";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  EMPTY_ANCHOR_POSITION_MAP,
  useArtifactAnchorPositions,
} from "@/stores/comments/anchor-positions-store";
import { useCommentThreadsStore } from "@/stores/comments/comment-threads-store";
import { CommentSidebar } from "./comment-sidebar";

export interface CommentSidebarPanelProps {
  readonly epicId: string;
  /** The view of the task whose artifact it is. */
  readonly viewTabId: string;
  /** The tile that shows it, and the place of a thread opened from the list. */
  readonly tileInstanceId: string;
  readonly activeArtifactId: string;
  /** The active tile ref's type: only an artifact's threads are listed. */
  readonly activeArtifactType: string;
}

/**
 * The comments body with its data wiring attached: the artifact record and its
 * kind, the Epic session's host client, the live anchor positions and the
 * signed-in user. `CommentSidebar` itself takes all of that as props so it stays
 * mountable anywhere; this is the one place that resolves it, so the desktop
 * left panel and the mobile switcher sheet mount the same surface with the same
 * host scope rather than two wirings that can drift.
 */
export function CommentSidebarPanel(props: CommentSidebarPanelProps) {
  const { epicId, viewTabId, tileInstanceId, activeArtifactId } = props;
  const artifact = useArtifactCommentTarget(
    activeArtifactId,
    props.activeArtifactType,
  );
  // The sidebar is a sibling of the canvas, deliberately outside every
  // `<TabHostProvider>`, so its host is the Epic SESSION's - not the app-wide
  // one, which re-points under it while this Epic keeps rendering (D15).
  const hostClient = useEpicSessionHostClient();
  // The state lane's comment records, resolved here for the same reason the
  // host client is: `CommentSidebar` reads no ambient context of its own.
  const laneThreads = useEpicLaneCommentThreads(activeArtifactId);
  // Resolved beside the rows, not inside `CommentSidebar`: the ambient reads
  // belong to this wiring layer, which is what keeps the panel mountable on
  // the mobile switcher, outside any epic session.
  const laneDroppedAt = useEpicLaneCommentThreadsDroppedAt();
  // The sticky gate: it holds an unavailable answer across a stream
  // reconnect, which clears the store's durability slots and would otherwise
  // re-open the panel against the same absent room.
  const commentRoomAvailability = useEpicCommentRoomAvailability();
  const setFlashThread = useCommentThreadsStore((s) => s.setFlashThread);
  const anchorPositions = useArtifactAnchorPositions(epicId, activeArtifactId);
  const textSyncing = useEpicArtifactBodySyncing(activeArtifactId);
  const currentUserId = useAuthStore((state) => state.profile?.userId ?? null);
  const canModerate = isEditableRole(useEpicPermissionRole());

  if (artifact === null || !artifact.commentable) return null;
  const artifactKind = artifact.kind;

  // A thread's card goes when something else opens its place, and the panel
  // with it when that is on another artifact.
  const drafts = threadDraftStore({
    userId: currentUserId,
    viewTabId,
    epicId,
    artifactId: activeArtifactId,
  });
  return (
    <ThreadDraftContext value={drafts}>
      <CommentSidebar
        // An editor can undo back to what another person wrote in it.
        key={currentUserId}
        epicId={epicId}
        hostClient={hostClient}
        artifactType={artifactKind}
        artifactId={activeArtifactId}
        laneThreads={laneThreads}
        laneDroppedAt={laneDroppedAt}
        commentRoomAvailability={commentRoomAvailability}
        anchorPositions={anchorPositions}
        anchorsRead={
          anchorPositions !== EMPTY_ANCHOR_POSITION_MAP && !textSyncing
        }
        currentUserId={currentUserId}
        canModerate={canModerate}
        onActivateThread={(threadId) => {
          setFlashThread(epicId, threadId);
          // Edit on a closed card asks for its place too. A canvas or a file
          // stays where the reader has it: the box Edit opens points there.
          const isOpen =
            useCommentThreadsStore.getState().activeByEpicId[epicId] ===
            threadId;
          if (!isOpen && (artifactKind === "canvas" || artifactKind === "file"))
            return;
          requestCommentThreadAnchorReveal(
            {
              epicId,
              artifactId: activeArtifactId,
              viewTabId,
              tileInstanceId,
            },
            threadId,
          );
        }}
      />
    </ThreadDraftContext>
  );
}
