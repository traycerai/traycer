import { useMemo } from "react";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { leadingReplyQuote } from "@traycer/protocol/host/courier/reply-quote";
import type { ChatMessageEditing } from "@/components/chat/chat-message";
import type { CourierReplyQuote } from "@/components/courier/courier-reply-quote";
import { contentIsSubmittable } from "@/lib/composer/composer-content";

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
 * Send follows the editor's own rule (`contentIsSubmittable`) over the
 * person's content alone.
 */
export function useReplyQuoteEdit(editing: ChatMessageEditing): ReplyQuoteEdit {
  const { initialContent } = editing;
  const held = useMemo(() => {
    const quote = leadingReplyQuote(initialContent);
    if (quote === null || quote.quoted === null) return null;
    // A quote read from the content is its first node.
    const [node] = initialContent.content ?? [];
    return { quote, node };
  }, [initialContent]);
  return useMemo(() => {
    if (held === null) return { editing, quote: null };
    const { quote, node } = held;
    const own = withoutLeadingNode(editing.currentContent, node);
    return {
      quote,
      editing: {
        ...editing,
        initialContent: quote.rest,
        currentContent: own,
        canSubmit: editing.canSubmit && contentIsSubmittable(own),
        onSnapshot: (content, selection) => {
          editing.onSnapshot(
            { ...content, content: [node, ...(content.content ?? [])] },
            selection,
          );
        },
      },
    };
  }, [editing, held]);
}

/**
 * The person's content of an edit whose every snapshot leads with `node`; read
 * as a reply's quote again should the content no longer hold `node` itself.
 */
function withoutLeadingNode(
  content: JsonContent,
  node: JsonContent,
): JsonContent {
  const nodes = content.content ?? [];
  if (nodes[0] === node) return { ...content, content: nodes.slice(1) };
  return leadingReplyQuote(content)?.rest ?? content;
}
