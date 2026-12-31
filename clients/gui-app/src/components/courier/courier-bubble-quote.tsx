import { useMemo, type ReactNode } from "react";
import type { ToolCallQuotedPersonMessage } from "@traycer/protocol/persistence/epic/content-blocks";
import type { ReplyQuoteTarget } from "@/components/epic-canvas/renderers/chat-tile-jump-logic";
import { CourierQuoteStrip } from "@/components/courier/courier-quote-strip";
import { usePersonIdentity } from "@/hooks/identity/use-person-identity";
import { useAuthStore } from "@/stores/auth/auth-store";

/**
 * The person's message a bot's bubble answers, at the bubble's top: who wrote
 * it, then the line the host stored when it accepted the send, so it reads the
 * same whether or not that message is loaded. A press takes the reader to the
 * message (`CourierQuoteStrip`); one known to be gone leaves it only text. An
 * author the task cannot name is left out rather than guessed.
 */
export function CourierBubbleQuote(props: {
  readonly quote: ToolCallQuotedPersonMessage;
}): ReactNode {
  const { quote } = props;
  const viewerUserId = useAuthStore((state) => state.profile?.userId ?? null);
  const person = usePersonIdentity(quote.senderUserId);
  const author =
    viewerUserId === quote.senderUserId ? "You" : (person?.displayName ?? null);
  const target = useMemo<ReplyQuoteTarget>(
    () => ({ kind: "message", messageId: quote.messageId }),
    [quote.messageId],
  );
  if (author === null && quote.text.length === 0) return null;
  return (
    <CourierQuoteStrip
      findUnitId={null}
      side="bot"
      author={author}
      text={quote.text}
      target={target}
    />
  );
}
