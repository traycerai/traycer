/**
 * The chat tile hands its bubbles the chat's reactions once, around the whole
 * tile: a person's reaction row (never drawn as a message) is a mark under the
 * bot's bubble it names, and a token streamed elsewhere hands no bubble a new
 * value.
 */
import "./chat-tile-queue-edit-stubs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { screen } from "@testing-library/react";
import { COURIER_PERSON_RECIPIENT } from "@traycer/protocol/host/courier/constants";
import { personReactionContent } from "@traycer/protocol/host/courier/person-reaction";
import {
  messageSchema,
  type Message,
} from "@traycer/protocol/persistence/epic/messages";
import { settleLegendList } from "@/components/chat/__tests__/legend-list-test-environment";
import type { CourierSendReactions } from "@/components/courier/courier-reactions-context";
import { setCourierDetailedView } from "@/stores/courier/courier-detailed-view-store";
import {
  CHAT_ARTIFACT,
  cleanUpQueueEditTileTest,
  resetQueueEditTileTest,
} from "./chat-tile-queue-edit-harness";
import { emitMessages, openTile, PLAIN } from "./chat-tile-old-history-harness";

/** What each bubble's reactions read returned, in render order. */
const readsOfSend = vi.hoisted((): CourierSendReactions[] => []);

vi.mock(
  "@/components/courier/courier-reactions-context",
  async (importActual) => {
    const actual =
      await importActual<
        typeof import("@/components/courier/courier-reactions-context")
      >();
    return {
      ...actual,
      useCourierSendReactions: (blockId: string): CourierSendReactions => {
        const reactions = actual.useCourierSendReactions(blockId);
        if (blockId === SEND_BLOCK_ID) readsOfSend.push(reactions);
        return reactions;
      },
    };
  },
);

const SEND_BLOCK_ID = "send-1";
const SEND_RECORD_ID = "message-send";

beforeEach(() => {
  resetQueueEditTileTest();
  readsOfSend.length = 0;
  setCourierDetailedView(CHAT_ARTIFACT.id, false);
});
afterEach(() => {
  cleanUpQueueEditTileTest();
});

const BOT_SENDER = {
  type: "agent",
  harnessId: "claude",
  agentId: "claude",
  displayName: "Claude",
  reply: { expectsReply: false },
  inReplyTo: null,
} as const;

function assistantRecord(
  messageId: string,
  timestamp: number,
  blocks: ReadonlyArray<Record<string, unknown>>,
): Message {
  return messageSchema.parse({
    role: "assistant",
    messageId,
    sender: BOT_SENDER,
    blocks,
    startedAt: timestamp,
    timestamp,
    turnId: `turn-${messageId}`,
    usage: null,
    reasoningEffort: null,
    serviceTier: null,
    envCredentialVar: null,
    imageResolutions: [],
  });
}

/** The bot's message to the person. */
function botSend(): Message {
  return assistantRecord(SEND_RECORD_ID, 100, [
    {
      type: "tool_call",
      blockId: SEND_BLOCK_ID,
      status: "completed",
      timestamp: 100,
      toolName: "mcp__traycer_a2a__traycer_send_message",
      agentMessageSend: {
        receiverAgentId: COURIER_PERSON_RECIPIENT,
        message: "The release notes are consistent with the changelog.",
        responseId: null,
        expectReply: false,
      },
      agentMessageReceipt: null,
      error: null,
    },
  ]);
}

/** A later message of the bot's to the person, which is what streams. */
function laterTurn(text: string): Message {
  return assistantRecord("message-later", 300, [
    {
      type: "tool_call",
      blockId: "send-2",
      status: "completed",
      timestamp: 300,
      toolName: "mcp__traycer_a2a__traycer_send_message",
      agentMessageSend: {
        receiverAgentId: COURIER_PERSON_RECIPIENT,
        message: text,
        responseId: null,
        expectReply: false,
      },
      agentMessageReceipt: null,
      error: null,
    },
  ]);
}

function reactionRow(): Message {
  return messageSchema.parse({
    role: "user",
    messageId: "message-reaction",
    sender: { type: "user", userId: "owner-1" },
    message: {
      kind: "user",
      content: personReactionContent({
        onMessageId: SEND_RECORD_ID,
        onBlockId: SEND_BLOCK_ID,
        emoji: "❤️",
      }),
      browserAnnotations: [],
    },
    timestamp: 200,
    sessionAnchor: null,
  });
}

/** What the person said first, so the conversation has a beginning. */
function opening(): Message {
  return messageSchema.parse({
    role: "user",
    messageId: "message-opening",
    sender: { type: "user", userId: "owner-1" },
    message: {
      kind: "user",
      content: {
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [{ type: "text", text: "Can you check the notes?" }],
          },
        ],
      },
      browserAnnotations: [],
    },
    timestamp: 50,
    sessionAnchor: null,
  });
}

describe("the chat tile's reactions", () => {
  it("draws a person's reaction row as a mark under the bot's bubble it names, and no row", async () => {
    await openTile(undefined, PLAIN);
    emitMessages([
      opening(),
      botSend(),
      reactionRow(),
      laterTurn("Working on it."),
    ]);
    await settleLegendList();

    const mark = await screen.findByRole("img", {
      name: /reacted with heart/u,
    });
    const bubbleRow = mark.closest("[data-message-id]");
    expect(bubbleRow?.textContent).toContain(
      "The release notes are consistent with the changelog.",
    );
    expect(
      document.querySelector('[data-message-id="message-reaction"]'),
    ).toBeNull();
  });

  it("hands no bubble a new reactions value for a token streamed elsewhere", async () => {
    await openTile(undefined, PLAIN);
    emitMessages([opening(), botSend(), reactionRow(), laterTurn("Working")]);
    await settleLegendList();
    await screen.findByRole("img", { name: /reacted with heart/u });
    const before = new Set(readsOfSend);

    emitMessages([
      opening(),
      botSend(),
      reactionRow(),
      laterTurn("Working on it."),
    ]);
    await settleLegendList();

    expect(await screen.findByText("Working on it.")).not.toBeNull();
    expect(new Set(readsOfSend)).toEqual(before);
  });
});
