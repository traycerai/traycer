import { useEffect, useRef, type ReactNode } from "react";
import { Reply, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  clearCourierReply,
  useCourierReply,
  type CourierReplyKey,
} from "@/stores/courier/courier-reply-store";

/**
 * Above the message box while the person is replying to a bot message: who
 * sent it and as much of it as two lines hold, with a cancel. Escape in the
 * message box cancels it too, once nothing in the box has taken the key.
 */
export function CourierReplyBar(props: {
  readonly replyKey: CourierReplyKey;
}): ReactNode {
  const { replyKey } = props;
  const reply = useCourierReply(replyKey);
  const barRef = useRef<HTMLDivElement | null>(null);
  const shown = reply !== null;
  useEffect(() => {
    if (!shown) return undefined;
    const composer = barRef.current?.closest("[data-chat-composer]") ?? null;
    if (composer === null) return undefined;
    const onKeyDown = (event: Event) => {
      if (
        event instanceof KeyboardEvent &&
        event.key === "Escape" &&
        !event.defaultPrevented &&
        !event.isComposing
      ) {
        clearCourierReply(replyKey);
      }
    };
    composer.addEventListener("keydown", onKeyDown);
    return () => {
      composer.removeEventListener("keydown", onKeyDown);
    };
  }, [replyKey, shown]);
  if (reply === null) return null;
  return (
    <div
      ref={barRef}
      data-testid="courier-reply-bar"
      className="flex min-w-0 items-start gap-2 rounded-lg border-l-2 border-primary/60 bg-foreground/5 py-1.5 pr-1 pl-3 text-ui-sm"
    >
      <Reply
        className="mt-1 size-3.5 shrink-0 text-muted-foreground"
        aria-hidden
      />
      <span className="line-clamp-2 min-w-0 flex-1 [overflow-wrap:anywhere]">
        <b className="font-semibold text-foreground">{reply.author}</b>
        <span className="text-muted-foreground">
          {" · "}
          {replyExcerpt(reply.text)}
        </span>
      </span>
      <Button
        type="button"
        variant="ghost"
        size="icon-xs"
        aria-label="Cancel reply"
        onClick={() => {
          clearCourierReply(replyKey);
        }}
      >
        <X className="size-3.5" aria-hidden />
      </Button>
    </div>
  );
}

/**
 * The message as running text: its lines joined, without the marks that
 * start a heading, quote or list item, or the backticks and bold marks inside
 * a line. Underscores and slashes stay, so a path reads as written.
 */
function replyExcerpt(text: string): string {
  return text
    .split(/\r\n?|\n/)
    .map((line) =>
      line
        .replace(/^\s*(?:#{1,6}\s+|>\s*|[-*+]\s+|\d+[.)]\s+)/, "")
        .replace(/`|\*\*/g, "")
        .trim(),
    )
    .filter((line) => line.length > 0)
    .join(" ");
}
