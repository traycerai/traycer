import { useMemo } from "react";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { ChatComposerSubmitInput } from "@/components/chat/composer/chat-composer";
import { buildQuoteBlockquote } from "@/components/chat/quote/append-quote-to-draft";
import { useIsCourierThread } from "@/components/courier/use-courier-chat";
import { extractPlainTextFromComposerJSONContent } from "@/lib/composer/tiptap-json-content";
import {
  clearCourierReply,
  readCourierReply,
  type CourierReply,
  type CourierReplyKey,
} from "@/stores/courier/courier-reply-store";
import { useThreadReadStore } from "@/stores/task-bots/thread-read-store";

type ComposerSubmit = (
  input: ChatComposerSubmitInput,
) => boolean | Promise<boolean>;

/**
 * The message box's submit in a bot's chat or thread. A new message carries
 * the reply the box holds, and a message sent in a thread follows it again.
 * Saving an edit to a queued message is only that edit: the reply belongs to
 * the new message being written.
 */
export function useCourierComposerSubmit(input: {
  readonly replyKey: CourierReplyKey;
  readonly editingQueuedMessage: boolean;
  readonly submit: ComposerSubmit;
}): ComposerSubmit {
  const { editingQueuedMessage, submit } = input;
  const { hostId, chatId } = input.replyKey;
  const isThread = useIsCourierThread(chatId);
  return useMemo(() => {
    if (editingQueuedMessage) return submit;
    const withReply = submitWithCourierReply({ hostId, chatId }, submit);
    if (!isThread) return withReply;
    return (message) =>
      whenTaken(withReply(message), () => {
        useThreadReadStore.getState().setThreadFollowing(chatId, true);
      });
  }, [chatId, editingQueuedMessage, hostId, isThread, submit]);
}

/**
 * `submit` with the reply the chat's box holds quoted ahead of the message,
 * as the same quote a selection makes headed by who wrote it, so the agent
 * reads it first and the sent bubble draws it above the text. The reply is
 * let go once the send is taken; a refused send keeps it.
 */
function submitWithCourierReply(
  key: CourierReplyKey,
  submit: ComposerSubmit,
): ComposerSubmit {
  return (input) => {
    const reply = readCourierReply(key);
    if (reply === null) return submit(input);
    const content = {
      ...input.content,
      content: [replyQuote(reply), ...(input.content.content ?? [])],
    };
    return whenTaken(
      submit({
        ...input,
        content,
        contentText: extractPlainTextFromComposerJSONContent(content),
      }),
      () => {
        clearCourierReply(key);
      },
    );
  };
}

function replyQuote(reply: CourierReply): JsonContent {
  const quote = buildQuoteBlockquote({ text: reply.text, fenceLanguage: null });
  const author: JsonContent = {
    type: "paragraph",
    content: [{ type: "text", text: reply.author, marks: [{ type: "bold" }] }],
  };
  return { ...quote, content: [author, ...(quote.content ?? [])] };
}

/** `taken` as it was, after running `onTaken` once a send was taken. */
function whenTaken(
  taken: boolean | Promise<boolean>,
  onTaken: () => void,
): boolean | Promise<boolean> {
  if (typeof taken === "boolean") {
    if (taken) onTaken();
    return taken;
  }
  return taken.then((ok) => {
    if (ok) onTaken();
    return ok;
  });
}
