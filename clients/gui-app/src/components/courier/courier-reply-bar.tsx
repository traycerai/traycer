import type { ReactNode } from "react";
import { Reply, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { threadTitleFromText } from "@/lib/bots-in-tasks/start-thread";
import {
  clearCourierReply,
  useCourierReply,
  type CourierReplyKey,
} from "@/stores/courier/courier-reply-store";

/**
 * Above the message box while the person is replying to a bot message: who
 * sent it and its first line, with a cancel.
 */
export function CourierReplyBar(props: {
  readonly replyKey: CourierReplyKey;
}): ReactNode {
  const reply = useCourierReply(props.replyKey);
  if (reply === null) return null;
  return (
    <div
      data-testid="courier-reply-bar"
      className="flex min-w-0 items-center gap-2 rounded-lg border border-border bg-card py-1 pr-1 pl-3 text-ui-sm"
    >
      <Reply className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
      <span className="min-w-0 flex-1 truncate">
        <b className="font-semibold text-foreground">{reply.author}</b>
        <span className="text-muted-foreground">
          {" · "}
          {threadTitleFromText(reply.text)}
        </span>
      </span>
      <Button
        type="button"
        variant="ghost"
        size="icon-xs"
        aria-label="Cancel reply"
        onClick={() => {
          clearCourierReply(props.replyKey);
        }}
      >
        <X className="size-3.5" aria-hidden />
      </Button>
    </div>
  );
}
