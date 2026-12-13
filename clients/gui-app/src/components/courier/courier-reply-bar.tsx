import {
  useEffect,
  useMemo,
  useRef,
  type CSSProperties,
  type ReactNode,
} from "react";
import { X } from "lucide-react";
import { useCourierQuoteColor } from "@/components/courier/use-courier-quote-color";
import { TaskChatMark } from "@/components/task-bots/task-chat-mark-icon";
import { Button } from "@/components/ui/button";
import { useMentionNamesInText } from "@/hooks/composer/use-mention-names-in-text";
import { useMaybeEpicStore } from "@/hooks/use-epic-store";
import { useIsMobileViewport } from "@/hooks/ui/use-mobile-viewport";
import {
  clearCourierReply,
  useCourierReply,
} from "@/stores/courier/courier-reply-store";

/**
 * At the top of the message box while the person is replying to a message:
 * who sent it, on its own line in the bot's colour, and one line of it, each
 * mention in it read as its name, with a cancel. Escape in the message box
 * cancels it too, once nothing in the box has taken the key.
 */
export function CourierReplyBar(props: {
  readonly hostId: string | null;
  readonly chatId: string;
}): ReactNode {
  const { hostId, chatId } = props;
  const replyKey = useMemo(() => ({ hostId, chatId }), [chatId, hostId]);
  const reply = useCourierReply(replyKey);
  const excerpt = useMentionNamesInText(
    reply === null ? "" : replyExcerpt(reply.text),
    "kept",
  );
  const quoteColor = useCourierQuoteColor(chatId);
  const phone = useIsMobileViewport();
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
      className="flex w-full min-w-0 items-center gap-1.5"
    >
      <span
        style={{ "--qc": quoteColor } as CSSProperties}
        className="flex min-w-0 flex-1 flex-col gap-px rounded-md border-l-3 border-(--qc) bg-foreground/6 px-2.5 py-1.5 text-ui-sm"
      >
        <span className="flex min-w-0 items-center gap-1.5">
          {reply.quoted.kind === "block" ? (
            <CourierReplyAuthorMark chatId={chatId} />
          ) : null}
          <b className="min-w-0 truncate font-semibold text-foreground">
            {reply.author}
          </b>
        </span>
        <span className="truncate text-foreground">{excerpt}</span>
      </span>
      <Button
        type="button"
        variant="ghost"
        // On a phone the only way to drop the quote, so a finger-sized one.
        size={phone ? "icon-sm-touch" : "icon-xs"}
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
 * Mounted only while replying to a bot message so idle composers subscribe to
 * nothing. Leaves the author unmarked when the thread's bot record is missing.
 */
function CourierReplyAuthorMark(props: { readonly chatId: string }): ReactNode {
  const botChatId = useMaybeEpicStore((s) => {
    if (!Object.hasOwn(s.chats.byId, props.chatId)) return null;
    const chat = s.chats.byId[props.chatId];
    const botId = chat.threadOf ?? props.chatId;
    return Object.hasOwn(s.chats.byId, botId) ? botId : null;
  }, null);
  if (botChatId === null) return null;
  return (
    <TaskChatMark
      chat={{ chatId: botChatId, ownerUserId: null, hostId: null }}
      className="size-3.5"
      mascotSize={14}
      fallback={null}
    />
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
