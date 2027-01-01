import {
  useEffect,
  useMemo,
  useRef,
  type CSSProperties,
  type ReactNode,
} from "react";
import { X } from "lucide-react";
import { courierReplyExcerpt } from "@/components/courier/courier-reply-quote";
import { useCourierQuoteColor } from "@/components/courier/use-courier-quote-color";
import { TaskChatMark } from "@/components/task-bots/task-chat-mark-icon";
import { Button } from "@/components/ui/button";
import { useMentionNamesInText } from "@/hooks/composer/use-mention-names-in-text";
import { useNamedChat } from "@/hooks/chats/use-hold-task-chats";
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
    reply === null ? "" : courierReplyExcerpt(reply),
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
      <CourierReplyCard
        author={reply.author}
        excerpt={excerpt}
        quoteColor={quoteColor}
        mark={
          reply.quoted.kind === "block" ? (
            <CourierReplyAuthorMark chatId={chatId} />
          ) : null
        }
      />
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
 * The quoted message as the message box shows a reply: who sent it, on its own
 * line in the bot's colour (`quoteColor`) after its mark, and one line of it.
 * Only text: what a person can do with the reply is beside it, not in it.
 */
export function CourierReplyCard(props: {
  readonly author: string;
  readonly excerpt: string;
  readonly quoteColor: string;
  readonly mark: ReactNode;
}): ReactNode {
  return (
    <span
      data-testid="courier-reply-card"
      style={{ "--qc": props.quoteColor } as CSSProperties}
      className="flex min-w-0 flex-1 flex-col gap-px rounded-md bg-foreground/6 px-2.5 py-1.5 text-ui-sm"
    >
      <span className="flex min-w-0 items-center gap-1.5">
        {props.mark}
        <b className="min-w-0 truncate font-semibold text-[var(--qc)]">
          {props.author}
        </b>
      </span>
      <span className="truncate text-foreground">{props.excerpt}</span>
    </span>
  );
}

/**
 * Mounted only while replying to a bot message so idle composers subscribe to
 * nothing. Leaves the author unmarked when the thread's bot record is missing.
 */
export function CourierReplyAuthorMark(props: {
  readonly chatId: string;
}): ReactNode {
  useNamedChat(props.chatId, true);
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
