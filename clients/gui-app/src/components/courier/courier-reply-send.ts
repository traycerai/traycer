import type { ChatComposerSubmitInput } from "@/components/chat/composer/chat-composer";
import { buildQuoteBlockquote } from "@/components/chat/quote/append-quote-to-draft";
import { extractPlainTextFromComposerJSONContent } from "@/lib/composer/tiptap-json-content";
import {
  clearCourierReply,
  readCourierReply,
} from "@/stores/courier/courier-reply-store";

type ComposerSubmit = (
  input: ChatComposerSubmitInput,
) => boolean | Promise<boolean>;

/**
 * `submit` with the reply the chat's box holds quoted ahead of the message,
 * as the same quote a selection makes, so the agent reads it first and the
 * sent bubble draws it above the text. The reply is let go once the send is
 * taken; a refused send keeps it.
 */
export function submitWithCourierReply(
  chatId: string,
  submit: ComposerSubmit,
): ComposerSubmit {
  return (input) => {
    const reply = readCourierReply(chatId);
    if (reply === null) return submit(input);
    const content = {
      ...input.content,
      content: [
        buildQuoteBlockquote({ text: reply.text, fenceLanguage: null }),
        ...(input.content.content ?? []),
      ],
    };
    const taken = submit({
      ...input,
      content,
      contentText: extractPlainTextFromComposerJSONContent(content),
    });
    if (typeof taken === "boolean") {
      if (taken) clearCourierReply(chatId);
      return taken;
    }
    return taken.then((ok) => {
      if (ok) clearCourierReply(chatId);
      return ok;
    });
  };
}
