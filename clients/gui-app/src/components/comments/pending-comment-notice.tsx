import { useEffect, useSyncExternalStore } from "react";
import { useEpicViewTabId } from "@/components/epic-canvas/view-tab-context";
import { ComputerNeededState } from "@/components/host/computer-needed-state";
import { useTaskPanelDrawerCloseThen } from "@/components/task-bots/task-panel/task-panel-drawer-context";
import { Button } from "@/components/ui/button";
import { useCommentTargetStands } from "@/hooks/comments/use-comment-target-stands";
import {
  commentDraftOwner,
  subscribeToCommentEditors,
} from "@/lib/comments/comment-editor-registry";
import { COMMENT_OPENER } from "@/lib/comments/comment-opener";
import { editPendingComment } from "@/lib/comments/edit-pending-comment";
import {
  notePendingPinDrawn,
  retryPendingComment,
} from "@/lib/comments/pending-comment-sender";
import { pendingCommentText } from "@/lib/comments/pending-comment-text";
import { listPendingComment } from "@/stores/comments/pending-comment-sight-store";
import {
  isPendingCommentEditable,
  usePendingComment,
  usePendingCommentStore,
  type PendingComment,
  type PendingCommentStatus,
} from "@/stores/comments/pending-comment-store";
import { cn } from "@/lib/utils";

function PendingText(props: { readonly status: PendingCommentStatus }) {
  const { status } = props;
  if (status.state !== "failed")
    return (
      <p role="status" className="text-ui-xs text-muted-foreground">
        {pendingCommentText(status)}
      </p>
    );
  return status.reason === "E_COMMENT_BOARD_UNAVAILABLE" ? (
    <ComputerNeededState testId="pending-comment-computer-needed" />
  ) : (
    <p role="alert" className="text-ui-xs text-destructive">
      {pendingCommentText(status)}
    </p>
  );
}

function RetryButton({ entry }: { readonly entry: PendingComment }) {
  if (!useCommentTargetStands(entry.request)) return null;
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      onClick={() => retryPendingComment(entry.request.ids.threadId)}
    >
      Retry
    </Button>
  );
}

/** Off while no surface on screen can show the box it reopens. */
function EditButton(props: {
  readonly entry: PendingComment;
  readonly onReveal: () => void;
}) {
  const { request, draft } = props.entry;
  const { epicId, artifactId, ids } = request;
  const closeDrawerThen = useTaskPanelDrawerCloseThen();
  const canOpen = useSyncExternalStore(
    subscribeToCommentEditors,
    () => commentDraftOwner(epicId, artifactId, draft, "any") !== null,
  );
  return (
    <Button
      {...COMMENT_OPENER}
      type="button"
      variant="outline"
      size="sm"
      disabled={!canOpen}
      onClick={() => {
        const edit = (): void =>
          editPendingComment(epicId, ids.threadId, "any");
        props.onReveal();
        // The phone's drawer lies over the box, and a press that closes it
        // lands outside the box, which would ask about discarding the text.
        if (closeDrawerThen === null) edit();
        else closeDrawerThen(edit);
      }}
    >
      Edit
    </Button>
  );
}

/** A pending comment's state in its card, and what can be done about it. */
export function PendingCommentNotice(props: {
  readonly epicId: string;
  readonly threadId: string;
  /** Brings the comment's place into view for the box Edit reopens there. */
  readonly onReveal: () => void;
}) {
  const { epicId, threadId } = props;
  const entry = usePendingComment(epicId, threadId);
  const viewTabId = useEpicViewTabId();
  const pending = entry !== null;
  useEffect(
    () =>
      pending && viewTabId !== null
        ? listPendingComment(viewTabId, threadId)
        : undefined,
    [pending, viewTabId, threadId],
  );
  if (entry === null || entry.status.state === "saved") return null;
  const { status } = entry;
  return (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <PendingText status={status} />
      {status.state === "saving" ? null : (
        <div className="flex items-center gap-1">
          {status.state === "failed" && !isPendingCommentEditable(status) ? (
            <RetryButton entry={entry} />
          ) : null}
          {isPendingCommentEditable(status) ? (
            <EditButton entry={entry} onReveal={props.onReveal} />
          ) : null}
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() =>
              usePendingCommentStore.getState().remove(epicId, threadId)
            }
          >
            Discard
          </Button>
        </div>
      )}
    </div>
  );
}

/** The words beside a pin whose comment is still being saved. */
export function PendingPinChip(props: {
  readonly threadId: string;
  readonly status: PendingCommentStatus | undefined;
  /** Of the pin: right of one that stands after the words it is on. */
  readonly side: "left" | "right";
}) {
  const { threadId, status, side } = props;
  useEffect(() => notePendingPinDrawn(threadId), [threadId]);
  if (status?.state !== "saving" && status?.state !== "checking") return null;
  return (
    <span
      className={cn(
        "pointer-events-none absolute rounded-sm border border-border bg-popover px-1.5 py-0.5 text-ui-xs font-normal whitespace-nowrap text-popover-foreground shadow-sm",
        side === "left" ? "right-full mr-1" : "left-full ml-1",
      )}
    >
      {pendingCommentText(status)}
    </span>
  );
}
