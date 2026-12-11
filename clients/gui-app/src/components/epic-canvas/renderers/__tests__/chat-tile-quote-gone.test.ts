import { describe, expect, it } from "vitest";
import {
  quoteTargetIsGone,
  type QuoteJumpTarget,
} from "@/components/epic-canvas/renderers/chat-tile-jump-logic";
import {
  model,
  skeletonEntry,
  span,
  windowOf,
} from "@/stores/chats/__tests__/transcript-list-rows-fixtures";
import { unhydratedRowCount } from "@/stores/chats/transcript-window";
import type { ChatMessage, ToolSegment } from "@/stores/composer/chat-store";
import type { TranscriptWindow } from "@/stores/chats/transcript-window";

/**
 * When a reply's quote is only text: the message it answers is KNOWN to be
 * gone. Known only where every row is - the legacy line, or a window with no
 * row left unhydrated. On a window with rows still to load, a miss may be a row
 * not loaded yet, and the jump asks the host where it is.
 */

function sendTo(
  receiverAgentId: string,
  message: string,
  startedAt: number,
): ToolSegment {
  return {
    id: `send-${message}`,
    kind: "tool",
    toolName: "traycer_send_message",
    inputSummary: null,
    inputDetail: null,
    taskTodoItems: null,
    error: null,
    agentMessageSend: {
      receiverAgentId,
      message,
      responseId: null,
      expectReply: false,
    },
    managedCommand: null,
    agentMessageReceipt: null,
    agentMessageDelivery: null,
    botSendReceipt: null,
    status: "completed",
    isStreaming: false,
    endState: null,
    stopped: false,
    progress: null,
    backgroundOutput: null,
    backgroundTask: false,
    imageResults: [],
    artifact: null,
    mcpApp: null,
    feedbackDraft: null,
    startedAt,
    durationMs: null,
    parentId: null,
  };
}

const ROWS: ReadonlyArray<ChatMessage> = [
  { ...model("user-row-1"), role: "user", persistentMessageId: null },
  {
    ...model("assistant-row-1"),
    persistentMessageId: "record-1",
    segments: [sendTo("person", "The deploy is green.", 2000)],
  },
];

/** Three rows, every one hydrated. */
function hydratedWindow(): TranscriptWindow {
  return windowOf({
    rowCount: 3,
    spans: [span(0, ["row-a", "row-b", "row-c"])],
    skeleton: [
      skeletonEntry("row-a"),
      skeletonEntry("row-b"),
      skeletonEntry("row-c"),
    ],
    skeletonComplete: true,
    invalidated: false,
  });
}

/** Three rows, one still to load: the first row's body is not here. */
function partlyHydratedWindow(): TranscriptWindow {
  return windowOf({
    rowCount: 3,
    spans: [span(1, ["row-b", "row-c"])],
    skeleton: [
      skeletonEntry("row-a"),
      skeletonEntry("row-b"),
      skeletonEntry("row-c"),
    ],
    skeletonComplete: true,
    invalidated: false,
  });
}

const MESSAGE_PRESENT: QuoteJumpTarget = {
  kind: "message",
  messageId: "user-row-1",
};
const MESSAGE_MISSING: QuoteJumpTarget = {
  kind: "message",
  messageId: "no-such-message",
};
const SENT_PRESENT: QuoteJumpTarget = {
  kind: "sent-message",
  receiverAgentId: "person",
  messageText: "The deploy is green.",
  timestamp: 2000,
};
const SENT_MISSING: QuoteJumpTarget = {
  kind: "sent-message",
  receiverAgentId: "person",
  messageText: "Something nobody sent.",
  timestamp: 2000,
};

describe("quoteTargetIsGone: the fixtures", () => {
  it("hold the hydration they say they do", () => {
    expect(unhydratedRowCount(hydratedWindow())).toBe(0);
    expect(unhydratedRowCount(partlyHydratedWindow())).toBe(1);
  });
});

describe("quoteTargetIsGone: a message that is there", () => {
  it.each([
    { name: "a rendered row's id", target: MESSAGE_PRESENT },
    {
      name: "an assistant row's durable record id",
      target: { kind: "message", messageId: "record-1" } as const,
    },
    { name: "a send found by receiver and text", target: SENT_PRESENT },
  ])("is not gone: $name, with no window", ({ target }) => {
    expect(
      quoteTargetIsGone({ target, messages: ROWS, transcriptWindow: null }),
    ).toBe(false);
  });

  it("is not gone on a fully hydrated window either", () => {
    expect(
      quoteTargetIsGone({
        target: MESSAGE_PRESENT,
        messages: ROWS,
        transcriptWindow: hydratedWindow(),
      }),
    ).toBe(false);
  });

  it("is not gone when only the skeleton names it, the row not loaded", () => {
    expect(
      quoteTargetIsGone({
        target: { kind: "message", messageId: "row-a" },
        messages: ROWS,
        transcriptWindow: partlyHydratedWindow(),
      }),
    ).toBe(false);
  });

  it("is not gone when the skeleton names it and the window is whole", () => {
    expect(
      quoteTargetIsGone({
        target: { kind: "message", messageId: "row-c" },
        messages: [],
        transcriptWindow: hydratedWindow(),
      }),
    ).toBe(false);
  });
});

describe("quoteTargetIsGone: a message that is missing", () => {
  it.each([
    { name: "a message id", target: MESSAGE_MISSING },
    { name: "a sent message", target: SENT_MISSING },
    {
      name: "a sent message to another receiver",
      target: { ...SENT_PRESENT, receiverAgentId: "someone-else" },
    },
  ])("is gone with no window: $name", ({ target }) => {
    expect(
      quoteTargetIsGone({ target, messages: ROWS, transcriptWindow: null }),
    ).toBe(true);
  });

  it.each([
    { name: "a message id", target: MESSAGE_MISSING },
    { name: "a sent message", target: SENT_MISSING },
  ])(
    "is NOT known gone while the window has rows to load: $name",
    ({ target }) => {
      expect(
        quoteTargetIsGone({
          target,
          messages: ROWS,
          transcriptWindow: partlyHydratedWindow(),
        }),
      ).toBe(false);
    },
  );

  it.each([
    { name: "a message id", target: MESSAGE_MISSING },
    { name: "a sent message", target: SENT_MISSING },
  ])("is gone on a fully hydrated window: $name", ({ target }) => {
    expect(
      quoteTargetIsGone({
        target,
        messages: ROWS,
        transcriptWindow: hydratedWindow(),
      }),
    ).toBe(true);
  });
});
