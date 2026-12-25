import { renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { makeMessage } from "@/components/chat/__tests__/chat-message-fixtures";
import type { ChatComposerSubmitInput } from "@/components/chat/composer/chat-composer";
import { personSend } from "@/components/courier/__tests__/courier-person-send-fixture";
import {
  courierReplyQuoteOf,
  replyQuoteTargetOf,
} from "@/components/courier/courier-reply-quote";
import { useCourierComposerSubmit } from "@/components/courier/courier-reply-send";
import {
  buildReplyQuoteIndex,
  replyQuoteLandingId,
} from "@/components/epic-canvas/renderers/chat-tile-jump-logic";
import { PICKED_SETTINGS } from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import {
  clearCourierReply,
  setCourierReply,
} from "@/stores/courier/courier-reply-store";
import { NO_FILES } from "@/lib/composer/message-files";

/**
 * A reply from the box to the message it answers: the reply the box holds is
 * sent through the composer's submit, read back from what was sent, and leads
 * to the bubble it was made from.
 */

const KEY = { hostId: "host-1", chatId: "bot-chat-1" };
const TYPED: JsonContent = {
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text: "Thanks" }] }],
};

afterEach(() => {
  clearCourierReply(KEY);
});

/** What the composer's submit sends for a message typed with the reply held. */
function sendFromBox(): JsonContent {
  const sent: ChatComposerSubmitInput[] = [];
  const { result } = renderHook(() =>
    useCourierComposerSubmit({
      replyKey: KEY,
      editingQueuedMessage: false,
      submit: (input) => {
        sent.push(input);
        return true;
      },
    }),
  );
  void result.current({
    content: TYPED,
    files: NO_FILES,
    contentText: "Thanks",
    attachments: [],
    settings: PICKED_SETTINGS,
    deliveryPolicy: "auto",
    restartConfirmed: false,
    restore: { content: TYPED, browserAnnotations: [] },
  });
  return sent[0].content;
}

describe("a reply to a bot's message", () => {
  it.each([
    { name: "one line", text: "Done." },
    {
      name: "text ending in spaces and a newline",
      text: "The deploy is green.   \nRollback is ready.  \n",
    },
  ])("leads back to the send it was made from: $name", ({ text }) => {
    const turn = {
      ...makeMessage(0, "assistant"),
      segments: [personSend("send-1", text, 1_000)],
    };
    setCourierReply(KEY, {
      author: "Release helper",
      text,
      quoted: { kind: "block", blockId: "send-1" },
    });

    const quote = courierReplyQuoteOf(sendFromBox(), "Release helper");
    if (quote === null) throw new Error("sent without a reply's quote");
    const target = replyQuoteTargetOf(quote, 2_000);
    if (target === null) throw new Error("the reply names no message");

    expect(
      replyQuoteLandingId(target, buildReplyQuoteIndex([turn], null)),
    ).toBe("send-1");
  });
});
