import { ComputerNeededState } from "@/components/host/computer-needed-state";
import { Button } from "@/components/ui/button";
import { COMMENT_OPENER } from "@/lib/comments/comment-opener";
import { editPendingComment } from "@/lib/comments/edit-pending-comment";
import { retryPendingComment } from "@/lib/comments/pending-comment-sender";
import { pendingCommentText } from "@/lib/comments/pending-comment-text";
import {
  usePendingComment,
  usePendingCommentStore,
  type PendingCommentStatus,
} from "@/stores/comments/pending-comment-store";

/** A pending comment's state in its card, and what can be done once it failed. */
export function PendingCommentNotice(props: {
  readonly epicId: string;
  readonly threadId: string;
  /** Brings the comment's place into view for the box Edit reopens there. */
  readonly onReveal: () => void;
}) {
  const { epicId, threadId } = props;
  const entry = usePendingComment(epicId, threadId);
  const text = pendingCommentText(entry?.status);
  if (entry === null || text === null) return null;
  const { status } = entry;
  if (status.state !== "failed")
    return (
      <p role="status" className="text-ui-xs text-muted-foreground">
        {text}
      </p>
    );
  return (
    <div className="flex flex-wrap items-center justify-between gap-2">
      {status.reason === "E_COMMENT_BOARD_UNAVAILABLE" ? (
        <ComputerNeededState testId="pending-comment-computer-needed" />
      ) : (
        <p role="alert" className="text-ui-xs text-destructive">
          {text}
        </p>
      )}
      <div className="flex items-center gap-1">
        {status.reason === "unconfirmed" ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => retryPendingComment(threadId)}
          >
            Retry
          </Button>
        ) : (
          <Button
            {...COMMENT_OPENER}
            type="button"
            variant="outline"
            size="sm"
            onClick={() => {
              props.onReveal();
              editPendingComment(entry);
            }}
          >
            Edit
          </Button>
        )}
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
    </div>
  );
}

/** The words beside a pin whose comment is still being saved. */
export function PendingPinChip(props: {
  readonly status: PendingCommentStatus | undefined;
}) {
  const { status } = props;
  if (status?.state !== "saving" && status?.state !== "checking") return null;
  return (
    <span className="pointer-events-none absolute right-full mr-1 rounded-sm border border-border bg-popover px-1.5 py-0.5 text-ui-xs font-normal whitespace-nowrap text-popover-foreground shadow-sm">
      {pendingCommentText(status)}
    </span>
  );
}
