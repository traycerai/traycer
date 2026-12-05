import { use, type CSSProperties, type ReactNode } from "react";
import type { ToolCallQuotedPersonMessage } from "@traycer/protocol/persistence/epic/content-blocks";
import { useCourierChatScope } from "@/components/courier/courier-chat-scope";
import { useCourierBubbleQuoteColor } from "@/components/courier/use-courier-quote-color";
import { usePersonIdentity } from "@/hooks/identity/use-person-identity";
import { useAuthStore } from "@/stores/auth/auth-store";
import { ChatFindForceTileInstanceIdContext } from "@/stores/chats/chat-find-force-store-context";
import { useChatTranscriptJumpStore } from "@/stores/chats/chat-transcript-jump-store";

/**
 * The person's message a bot's bubble answers, at the bubble's top: who wrote
 * it, then the line the host stored when it accepted the send, so it reads the
 * same whether or not that message is loaded. A press asks this tile to land
 * on the message; one no longer in the conversation leaves the view as it is.
 * An author the task cannot name is left out rather than guessed.
 */
export function CourierBubbleQuote(props: {
  readonly quote: ToolCallQuotedPersonMessage;
}): ReactNode {
  const { quote } = props;
  const viewerUserId = useAuthStore((state) => state.profile?.userId ?? null);
  const person = usePersonIdentity(quote.senderUserId);
  const author =
    viewerUserId === quote.senderUserId ? "You" : (person?.displayName ?? null);
  const quoteColor = useCourierBubbleQuoteColor();
  const scope = useCourierChatScope();
  const tileInstanceId = use(ChatFindForceTileInstanceIdContext);
  const requestTileJump = useChatTranscriptJumpStore((s) => s.requestTileJump);
  if (author === null && quote.text.length === 0) return null;
  const hostId = scope?.hostId ?? null;
  const onJump =
    scope === null || hostId === null || tileInstanceId === null
      ? undefined
      : () => {
          requestTileJump(hostId, scope.chatId, tileInstanceId, {
            kind: "message",
            messageId: quote.messageId,
          });
        };
  return (
    <button
      type="button"
      data-testid="courier-bubble-quote"
      disabled={onJump === undefined}
      onClick={onJump}
      style={{ "--qc": quoteColor } as CSSProperties}
      className="-mx-2 -mt-1 mb-2 flex w-[calc(100%+--spacing(4))] min-w-0 cursor-pointer flex-col gap-px rounded-md border-l-3 border-(--qc) bg-foreground/6 px-2.5 py-1.5 text-left text-ui-sm transition-colors outline-none hover:bg-foreground/8 focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-default disabled:hover:bg-foreground/6"
    >
      {author === null ? null : (
        <b className="truncate font-semibold text-foreground">{author}</b>
      )}
      {quote.text.length === 0 ? null : (
        <span className="truncate text-foreground">{quote.text}</span>
      )}
    </button>
  );
}
