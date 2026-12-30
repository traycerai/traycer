import { useMemo } from "react";
import type { ChatComposerSubmitInput } from "@/components/chat/composer/chat-composer";
import { courierReplyQuoteNode } from "@/components/courier/courier-reply-quote";
import { extractPlainTextFromComposerJSONContent } from "@/lib/composer/tiptap-json-content";
import {
  clearCourierReply,
  readCourierReply,
  type CourierReplyKey,
} from "@/stores/courier/courier-reply-store";

export type ComposerSubmit = (
  input: ChatComposerSubmitInput,
) => boolean | Promise<boolean>;

/**
 * The message box's submit in a bot's chat or thread. A new message carries
 * the reply the box holds. Saving an edit to a queued message is only that
 * edit: the reply belongs to the new message being written.
 */
export function useCourierComposerSubmit(input: {
  readonly replyKey: CourierReplyKey;
  readonly editingQueuedMessage: boolean;
  readonly submit: ComposerSubmit;
}): ComposerSubmit {
  const { editingQueuedMessage, submit } = input;
  const { hostId, chatId } = input.replyKey;
  return useMemo(() => {
    if (editingQueuedMessage) return submit;
    return submitWithCourierReply({ hostId, chatId }, submit);
  }, [chatId, editingQueuedMessage, hostId, submit]);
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
      content: [courierReplyQuoteNode(reply), ...(input.content.content ?? [])],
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

/** `taken` as it was, after running `onTaken` once a send was taken. */
export function whenTaken(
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
