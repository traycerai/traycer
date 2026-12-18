import "./chat-tile-queue-edit-stubs";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { COURIER_PERSON_RECIPIENT } from "@traycer/protocol/host/courier/constants";
import {
  messageSchema,
  type Message,
} from "@traycer/protocol/persistence/epic/messages";
import { forgetChatCreatedHere } from "@/lib/bots-in-tasks/created-here";
import { setCourierDetailedView } from "@/stores/courier/courier-detailed-view-store";
import { CHAT_TIMELINE_NAVIGATION_VIEW_OFFSET_PX } from "@/components/chat/chat-messages-scroll-helpers";
import {
  CHAT_NAVIGATION_HIGHLIGHT_CLASSNAME,
  CHAT_NAVIGATION_HIGHLIGHT_DURATION_MS,
} from "@/components/chat/chat-navigation-highlight";
import {
  advanceLegendListFrames,
  advanceLegendListTime,
  settleLegendList,
  setLegendListScrollContainerScrollHeightOverride,
} from "@/components/chat/__tests__/legend-list-test-environment";
import {
  CHAT_ARTIFACT,
  chatHarness,
  cleanUpQueueEditTileTest,
  emitChatSnapshot,
  hostState,
  renderChatTile,
  resetQueueEditTileTest,
} from "./chat-tile-queue-edit-harness";
import { publishBot } from "./chat-tile-old-history-harness";

beforeEach(() => {
  resetQueueEditTileTest();
  hostState.turnRunning = false;
  setCourierDetailedView(CHAT_ARTIFACT.id, false);
});
afterEach(() => {
  cleanUpQueueEditTileTest();
});

function botSend(index: number): Message {
  return messageSchema.parse({
    role: "assistant",
    messageId: `message-send-${String(index)}`,
    sender: {
      type: "agent",
      harnessId: "claude",
      agentId: "claude",
      displayName: "Claude",
      reply: { expectsReply: false },
      inReplyTo: null,
    },
    blocks: [
      {
        type: "tool_call",
        blockId: `send-${String(index)}`,
        status: "completed",
        timestamp: 100 + index,
        toolName: "mcp__traycer_a2a__traycer_send_message",
        agentMessageSend: {
          receiverAgentId: COURIER_PERSON_RECIPIENT,
          message: `Update number ${String(index)} is ready.`,
          responseId: null,
          expectReply: false,
        },
        agentMessageReceipt: null,
        error: null,
      },
    ],
    startedAt: 100 + index,
    timestamp: 100 + index,
    turnId: `turn-${String(index)}`,
    usage: null,
    reasoningEffort: null,
    serviceTier: null,
    envCredentialVar: null,
    imageResolutions: [],
  });
}

function emitSends(count: number): void {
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
              chat: {
                ...frame.snapshot.chat,
                messages: [
                  ...frame.snapshot.chat.messages,
                  ...Array.from({ length: count }, (_unused, index) =>
                    botSend(index),
                  ),
                ],
              },
            },
          });
        },
      },
      "owner",
      [],
    );
  });
}

async function openBotTile(sends: number): Promise<void> {
  renderChatTile();
  await waitFor(() => {
    expect(
      document.querySelector('[data-testid^="chat-tile-pre-content-"]'),
    ).toBeNull();
  });
  await screen.findByText("Host chat content");
  publishBot({ version: 1, state: "new" }, 2);
  act(() => {
    forgetChatCreatedHere(CHAT_ARTIFACT.id);
  });
  emitSends(sends);
  await settleLegendList();
}

function rowOf(messageId: string): HTMLElement {
  const row = document.querySelector<HTMLElement>(
    `[data-message-id="${messageId}"][data-row-key]`,
  );
  if (row === null) throw new Error(`expected a mounted row ${messageId}`);
  return row;
}

const TARGET = "assistant:turn-3";
/** Somewhere other than the landed message: scroll position, in px. */
const READER_PLACE = 1_200;

function scroller(): HTMLElement {
  return screen.getByTestId("chat-messages-scroll");
}

function highlightedRows(): number {
  return document.querySelectorAll(`.${CHAT_NAVIGATION_HIGHLIGHT_CLASSNAME}`)
    .length;
}

async function scrollReaderTo(top: number): Promise<void> {
  const node = scroller();
  await act(async () => {
    fireEvent.wheel(node, { deltaY: 120 });
    node.scrollTop = top;
    fireEvent.scroll(node);
    await advanceLegendListFrames(1);
    fireEvent(node, new Event("scrollend"));
  });
  await settleLegendList();
}

async function roundTrip(): Promise<void> {
  act(() => {
    setCourierDetailedView(CHAT_ARTIFACT.id, false);
  });
  await settleLegendList();
  act(() => {
    setCourierDetailedView(CHAT_ARTIFACT.id, true);
  });
  await settleLegendList();
}

/**
 * "Open in Detailed view" on a bubble hands the tile one jump. The transcript
 * is drawn fresh by every view switch, so a jump the tile kept would land
 * again on each later switch, over the place the reader had.
 */
describe("the chat tile's jump from a bubble's Open in Detailed view", () => {
  it("lands the bubble's message once and leaves the reader's place alone through later view switches", async () => {
    await openBotTile(14);
    setLegendListScrollContainerScrollHeightOverride(3_000);

    fireEvent.click(
      within(rowOf(TARGET)).getByRole("button", { name: "Message details" }),
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Open in Detailed view" }),
    );
    await settleLegendList();

    // The tile is now in the Detailed view, at the bubble's message.
    expect(screen.queryAllByTestId("courier-bubble-line")).toHaveLength(0);
    expect(rowOf(TARGET).getBoundingClientRect().top).toBe(
      CHAT_TIMELINE_NAVIGATION_VIEW_OFFSET_PX,
    );
    expect(highlightedRows()).toBe(1);

    // The reader moves on once the landing's flash is over.
    await advanceLegendListTime(CHAT_NAVIGATION_HIGHLIGHT_DURATION_MS + 500);
    await scrollReaderTo(READER_PLACE);
    expect(highlightedRows()).toBe(0);

    // Each later switch draws a fresh list; none lands the old jump again.
    for (let trip = 0; trip < 2; trip += 1) {
      await roundTrip();

      expect(screen.queryAllByTestId("courier-bubble-line")).toHaveLength(0);
      expect(highlightedRows()).toBe(0);
      expect(scroller().scrollTop).toBe(READER_PLACE);
    }
  });
});
