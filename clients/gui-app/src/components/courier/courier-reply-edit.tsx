import type { ReactNode } from "react";
import {
  CourierReplyAuthorMark,
  CourierReplyCard,
} from "@/components/courier/courier-reply-bar";
import {
  courierReplyQuoteExcerpt,
  type CourierReplyQuote,
} from "@/components/courier/courier-reply-quote";
import { useCourierQuoteColor } from "@/components/courier/use-courier-quote-color";
import { useMentionNamesInText } from "@/hooks/composer/use-mention-names-in-text";

/**
 * Above the editor of a reply, the quote as the message box showed it while
 * the reply was written, without its cancel: an edit keeps the reply.
 */
export function ReplyQuoteEditCard(props: {
  readonly quote: CourierReplyQuote;
  /** The chat the reply was sent in, whose bot names its colour and mark. */
  readonly chatId: string | null;
}): ReactNode {
  const { quote, chatId } = props;
  const excerpt = useMentionNamesInText(
    courierReplyQuoteExcerpt(quote),
    "kept",
  );
  const quoteColor = useCourierQuoteColor(chatId);
  return (
    <div
      data-testid="reply-quote-edit-card"
      className="flex w-full min-w-0 items-center"
    >
      <CourierReplyCard
        author={quote.author}
        excerpt={excerpt}
        quoteColor={quoteColor}
        mark={
          quote.quoted?.kind === "block" && chatId !== null ? (
            <CourierReplyAuthorMark chatId={chatId} />
          ) : null
        }
      />
    </div>
  );
}
