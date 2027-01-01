import { createContext, useMemo } from "react";
import type { ChatMessageEditing } from "@/components/chat/chat-message";
import {
  editOwnContent,
  heldReplyQuoteOf,
  withHeldReplyQuote,
  type CourierReplyQuote,
} from "@/components/courier/courier-reply-quote";
import { editIsSubmittable } from "@/lib/composer/edited-message-comments";

/** The edit of a message, with the reply quote it leads with held out of it. */
export interface ReplyQuoteEdit {
  /** The edit as its editor sees it: the person's own content only. */
  readonly editing: ChatMessageEditing;
  /** The quote held out, or `null` for a message that is no reply. */
  readonly quote: CourierReplyQuote | null;
}

/**
 * An edit of a reply keeps the reply: the quote it leads with is not the
 * person's to edit. The editor gets what they wrote, and every change it makes
 * goes up with the stored quote back in front, as it was sent and with the id
 * of the message it answers, so the send carries the same quote. Only a quote
 * carrying that id is a reply here; any other leading quote, one the person
 * wrote or one from before replies named their message, stays editable text.
 * Send follows the editor's own rule (`editIsSubmittable`) over the person's
 * content alone.
 */
export function useReplyQuoteEdit(editing: ChatMessageEditing): ReplyQuoteEdit {
  const { initialContent } = editing;
  const held = useMemo(
    () => heldReplyQuoteOf(initialContent),
    [initialContent],
  );
  return useMemo(() => {
    if (held === null) return { editing, quote: null };
    const own = editOwnContent(initialContent, editing.currentContent);
    return {
      quote: held.quote,
      editing: {
        ...editing,
        initialContent: held.quote.rest,
        currentContent: own,
        canSubmit:
          editing.canSubmit && editIsSubmittable(own, editing.comments),
        onSnapshot: (content, selection) => {
          editing.onSnapshot(withHeldReplyQuote(held, content), selection);
        },
      },
    };
  }, [editing, held, initialContent]);
}

/**
 * The reply quote of the queued message the chat's message box is editing,
 * held out of the box (`heldReplyQuoteOf`) and drawn above it as a card;
 * `null` outside such an edit.
 */
export const QueueEditReplyQuoteContext =
  createContext<CourierReplyQuote | null>(null);
