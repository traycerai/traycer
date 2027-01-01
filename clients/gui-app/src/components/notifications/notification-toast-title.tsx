import { useSyncExternalStore, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { useArtifactTitle } from "@/hooks/notifications/use-artifact-title";
import {
  getHostBindingSnapshot,
  HostRuntimeContext,
  subscribeHostBindingSnapshot,
} from "@/lib/host/runtime";
import {
  commentNoticeText,
  type CommentNotice,
} from "@/lib/notifications/comment-notice";
import { cn } from "@/lib/utils";

interface NotificationToastTitleProps {
  readonly title: string;
  readonly body: string;
  /**
   * The comment the toast is about. It is then titled with the artifact, once
   * that is read, and says what the row in the list says.
   */
  readonly comment: CommentNotice | null;
  readonly onOpen: () => void;
}

export function NotificationToastTitle(
  props: NotificationToastTitleProps,
): ReactNode {
  const { title, body, comment, onOpen } = props;
  // Toasts are drawn beside the host runtime, so that they also show while it
  // starts. The title is read through it once it is there.
  const runtime = useSyncExternalStore(
    subscribeHostBindingSnapshot,
    getHostBindingSnapshot,
  );
  if (comment !== null) {
    return (
      <HostRuntimeContext.Provider value={runtime}>
        <CommentToastTitle comment={comment} fallback={title} onOpen={onOpen} />
      </HostRuntimeContext.Provider>
    );
  }
  return (
    <ToastWords
      title={title}
      body={body}
      oneLineTitle={false}
      onOpen={onOpen}
    />
  );
}

/** One line for the title, so the toast keeps its height when it arrives. */
function CommentToastTitle(props: {
  readonly comment: CommentNotice;
  readonly fallback: string;
  readonly onOpen: () => void;
}): ReactNode {
  const title = useArtifactTitle(props.comment);
  return (
    <ToastWords
      title={title ?? props.fallback}
      body={commentNoticeText(props.comment)}
      oneLineTitle
      onOpen={props.onOpen}
    />
  );
}

function ToastWords(props: {
  readonly title: string;
  readonly body: string;
  readonly oneLineTitle: boolean;
  readonly onOpen: () => void;
}): ReactNode {
  const { title, body, oneLineTitle, onOpen } = props;
  return (
    <button
      type="button"
      aria-label={`${title} ${body}`}
      data-notification-toast-action=""
      className={cn("min-w-0 text-left", oneLineTitle && "max-w-full")}
      onClick={onOpen}
    >
      <span
        className={cn(
          "block font-medium leading-normal",
          oneLineTitle && "truncate",
        )}
      >
        {title}
      </span>
      <span className="mt-0.5 block text-sm leading-snug text-muted-foreground">
        {body}
      </span>
    </button>
  );
}

export function NotificationToastButton(props: {
  readonly label: string;
  readonly onOpen: () => void;
}): ReactNode {
  return (
    <div className="mt-1.5 flex basis-full justify-end">
      <Button size="sm" onClick={props.onOpen}>
        {props.label}
      </Button>
    </div>
  );
}
