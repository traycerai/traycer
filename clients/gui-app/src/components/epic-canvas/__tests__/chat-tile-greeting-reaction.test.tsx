/**
 * A new bot's greeting turn ends at the person's next row, a reaction to it
 * included: a reaction is never drawn, but a later turn's failure is not the
 * greeting's.
 */
import "./chat-tile-queue-edit-stubs";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { act, screen } from "@testing-library/react";
import { TRAYCER_SYSTEM_SENDER_AGENT_ID } from "@traycer/protocol/host/agent/roles";
import { botGreetingMessageId } from "@traycer/protocol/host/courier/constants";
import { personReactionContent } from "@traycer/protocol/host/courier/person-reaction";
import type { Message } from "@traycer/protocol/persistence/epic/schemas";
import { setCourierDetailedView } from "@/stores/courier/courier-detailed-view-store";
import { settleLegendList } from "@/components/chat/__tests__/legend-list-test-environment";
import {
  CHAT_ARTIFACT,
  chatHarness,
  cleanUpQueueEditTileTest,
  emitChatSnapshot,
  hostState,
  renderChatTile,
  resetQueueEditTileTest,
} from "./chat-tile-queue-edit-harness";
import { openTile, PLAIN } from "./chat-tile-old-history-harness";

beforeEach(() => {
  resetQueueEditTileTest();
  hostState.turnRunning = false;
});
afterEach(() => {
  cleanUpQueueEditTileTest();
});

const REACTION_ID = "message-reaction";

const BOT_SENDER = {
  type: "agent",
  harnessId: "claude",
  agentId: "bot",
  displayName: "Bot",
  reply: { expectsReply: false },
  inReplyTo: null,
} as const;

function greetingInstruction(): Message {
  return {
    role: "user",
    messageId: botGreetingMessageId(CHAT_ARTIFACT.id),
    sender: {
      type: "agent",
      harnessId: "claude",
      agentId: TRAYCER_SYSTEM_SENDER_AGENT_ID,
      displayName: "Traycer",
      reply: { expectsReply: false },
      inReplyTo: null,
    },
    message: {
      kind: "agent",
      content: {
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [{ type: "text", text: "Greet the person." }],
          },
        ],
      },
      fromAgentId: TRAYCER_SYSTEM_SENDER_AGENT_ID,
      senderTitle: null,
      senderHarnessId: null,
      reply: { expectsReply: false },
    },
    timestamp: 1,
    sessionAnchor: null,
  };
}

/** A bot turn holding one text block, then `error` when it failed. */
function botTurn(
  turnId: string,
  timestamp: number,
  error: string | null,
): Message {
  return {
    role: "assistant",
    messageId: `m-${turnId}`,
    turnId,
    sender: BOT_SENDER,
    blocks: [
      {
        type: "text",
        blockId: `text-${turnId}`,
        status: "completed",
        timestamp,
        text: `Thinking about ${turnId}.`,
        providerNotice: null,
      },
      ...(error === null
        ? []
        : [
            {
              type: "error" as const,
              blockId: `error-${turnId}`,
              status: "completed" as const,
              timestamp: timestamp + 1,
              message: error,
              recoverable: false,
              code: null,
              failure: null,
            },
          ]),
    ],
    startedAt: timestamp,
    timestamp,
    usage: null,
    reasoningEffort: null,
    serviceTier: null,
    envCredentialVar: null,
    imageResolutions: [],
  };
}

function reaction(emoji: "👍" | null): Message {
  return {
    role: "user",
    messageId: REACTION_ID,
    sender: { type: "user", userId: "owner-1" },
    message: {
      kind: "user",
      content: personReactionContent({
        emoji,
        onMessageId: "m-greeted",
        onBlockId: "send-greeted",
      }),
      browserAnnotations: [],
    },
    timestamp: 4,
    sessionAnchor: null,
  };
}

/** A typed message after the failed turn, so the conversation draws a row besides the error. */
function typedReply(): Message {
  return {
    role: "user",
    messageId: "message-thanks",
    sender: { type: "user", userId: "owner-1" },
    message: {
      kind: "user",
      content: {
        type: "doc",
        content: [
          { type: "paragraph", content: [{ type: "text", text: "thanks" }] },
        ],
      },
      browserAnnotations: [],
    },
    timestamp: 9,
    sessionAnchor: null,
  };
}

/** The chat's snapshot again, holding exactly `messages`. */
function emitMessages(messages: ReadonlyArray<Message>): void {
  const callbacks = chatHarness.callbacks();
  act(() => {
    emitChatSnapshot(
      {
        ...callbacks,
        onSnapshot: (frame) => {
          callbacks.onSnapshot({
            ...frame,
            snapshot: {
              ...frame.snapshot,
              chat: { ...frame.snapshot.chat, messages: [...messages] },
            },
          });
        },
      },
      "owner",
      [],
    );
  });
}

/** A successful welcome, the person's reaction to it, a separate failed turn, then a typed message. */
async function openWithReaction(
  emoji: "👍" | null,
  detailed: boolean,
): Promise<void> {
  setCourierDetailedView(CHAT_ARTIFACT.id, detailed);
  await openTile(undefined, PLAIN);
  emitMessages([
    greetingInstruction(),
    botTurn("greeted", 2, null),
    reaction(emoji),
    botTurn("failed", 6, "provider blew up"),
    typedReply(),
  ]);
  await settleLegendList();
}

describe("a new bot's greeting, then the person's reaction to it, then a failed reply", () => {
  it.each([
    ["a reaction", "👍"],
    ["a clear", null],
  ] as const)(
    "draws the failed reply in the bots view after %s, and no row for it",
    async (_name, emoji) => {
      await openWithReaction(emoji, false);

      expect(
        await screen.findByText("The bot couldn't reply."),
      ).not.toBeNull();
      expect(
        document.querySelector(`[data-message-id="${REACTION_ID}"]`),
      ).toBeNull();
    },
  );

  it.each([
    ["a reaction", "👍"],
    ["a clear", null],
  ] as const)(
    "draws no row for %s in the Detailed view either",
    async (_name, emoji) => {
      await openWithReaction(emoji, true);

      expect(await screen.findByText("Thinking about failed.")).not.toBeNull();
      expect(
        document.querySelector(`[data-message-id="${REACTION_ID}"]`),
      ).toBeNull();
    },
  );
});
