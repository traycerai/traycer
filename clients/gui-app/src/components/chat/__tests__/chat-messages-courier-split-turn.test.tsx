import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CHAT_TIMELINE_NAVIGATION_VIEW_OFFSET_PX } from "@/components/chat/chat-messages-scroll-helpers";
import type {
  ApprovalSegment,
  ArtifactOperationSegment,
  ChatMessage,
  SubagentSegment,
  ToolSegment,
} from "@/stores/composer/chat-store";
import { makeMessageAt } from "./chat-message-fixtures";
import {
  CUT_AT,
  FOLDED,
  bubbleRow,
  cleanUpOldHistoryEnvironment,
  foldToggle,
  installOldHistoryEnvironment,
  mount,
  scene,
  sendTool,
  settle,
  userRow,
} from "./chat-messages-old-history-helpers";
import {
  advanceLegendListFrames,
  setLegendListScrollContainerScrollHeightOverride,
} from "./legend-list-test-environment";

vi.mock("@/hooks/pr/use-owner-pr-references", () => ({
  useOwnerPrItems: () => [],
}));

beforeEach(installOldHistoryEnvironment);

afterEach(() => {
  cleanup();
  cleanUpOldHistoryEnvironment();
});

function artifactOp(id: string): ArtifactOperationSegment {
  return {
    id,
    kind: "artifact_operation",
    operation: "update",
    artifactKind: "canvas",
    artifactId: "canvas-deck",
    title: "Seed deck",
    change: null,
  };
}

function subagentWithSend(
  id: string,
  sendId: string,
  message: string,
): SubagentSegment {
  return {
    id,
    kind: "subagent",
    name: "Deck worker",
    agentType: "worker",
    task: "Update slides",
    progressUpdates: [],
    result: null,
    isStreaming: false,
    endState: null,
    stopped: false,
    startedAt: 1,
    durationMs: null,
    spawnToolCallId: null,
    parentId: null,
    workflowMeta: null,
    toolImageResults: [],
    spawnToolCallId: null,
    parentId: null,
    children: [sendTool(sendId, message)],
  };
}

function approval(decided: boolean): ApprovalSegment {
  return {
    id: "approval-1",
    kind: "approval",
    toolName: "bash",
    description: "Run the tests",
    inputSummary: "bun test",
    inputDetail: null,
    decision: decided ? { approved: true, reason: null } : null,
  };
}

function unfinishedSend(id: string, message: string): ToolSegment {
  return { ...sendTool(id, message), status: "streaming", isStreaming: true };
}

/** A tool call the bot view does not draw. */
function plainTool(id: string): ToolSegment {
  return { ...sendTool(id, ""), toolName: "Read", agentMessageSend: null };
}

function courierTranscriptWithTurn(turn: ChatMessage): ChatMessage[] {
  const trailing: ChatMessage[] = [];
  for (let i = 0; i < 8; i += 1) {
    const idx = 4 + i * 2;
    const at = 1_000 + i * 100;
    trailing.push(userRow(idx, `Follow-up ${String(i)}`, at));
    trailing.push(
      bubbleRow(idx + 1, `Follow-up reply ${String(i)}`, at + 10, false),
    );
  }
  return [
    userRow(0, "Earlier prompt", 100),
    bubbleRow(1, "Earlier reply", 110, false),
    userRow(2, "Fix all comments on the canvas", 200),
    turn,
    ...trailing,
  ];
}

function rowByKey(key: string): HTMLElement {
  const element = document.querySelector<HTMLElement>(
    `[data-row-key="${key}"]`,
  );
  if (element === null) {
    throw new Error(`expected mounted row ${key}`);
  }
  return element;
}

async function scrollAndEnd(
  scroller: HTMLElement,
  targetScrollTop: number,
): Promise<void> {
  await act(async () => {
    fireEvent.wheel(scroller, { deltaY: -120 });
    scroller.scrollTop = targetScrollTop;
    fireEvent.scroll(scroller);
    await advanceLegendListFrames(1);
    fireEvent(scroller, new Event("scrollend"));
  });
  await settle();
}

describe("bot view split-turn reader anchor and block navigation", () => {
  it("holds a detached scroll inside part 1 of an artifact-plus-send turn without snapping back to part 0", async () => {
    const turn: ChatMessage = {
      ...makeMessageAt(3, "assistant", 210),
      completedAt: 220,
      segments: [
        {
          id: "prose-leading",
          kind: "text",
          markdown: "Working through the canvas comments.",
          isStreaming: false,
        },
        artifactOp("art-1"),
        sendTool("send-long", "Version 2 of the deck is ready."),
      ],
    };
    setLegendListScrollContainerScrollHeightOverride(2_400);

    mount(scene(null, courierTranscriptWithTurn(turn)));
    await settle();

    const scroller = screen.getByTestId("chat-messages-scroll");
    await scrollAndEnd(scroller, 120);

    const part1 = rowByKey("message-3#send-long");
    const targetScrollTop = Math.round(
      scroller.scrollTop + part1.getBoundingClientRect().top + 20,
    );

    await scrollAndEnd(scroller, targetScrollTop);

    expect(scroller.scrollTop).toBe(targetScrollTop);
  });

  it("holds a detached scroll inside a subagent-lifted send bubble part without snapping back to part 0", async () => {
    const turn: ChatMessage = {
      ...makeMessageAt(3, "assistant", 210),
      completedAt: 220,
      segments: [
        sendTool("send-first", "Starting on the deck."),
        subagentWithSend(
          "subagent-1",
          "send-from-subagent",
          "Subagent finished updating all slides.",
        ),
      ],
    };
    setLegendListScrollContainerScrollHeightOverride(2_400);

    mount(scene(null, courierTranscriptWithTurn(turn)));
    await settle();

    const scroller = screen.getByTestId("chat-messages-scroll");
    await scrollAndEnd(scroller, 120);

    const part1 = rowByKey("message-3#send-from-subagent");
    const targetScrollTop = Math.round(
      scroller.scrollTop + part1.getBoundingClientRect().top + 25,
    );

    await scrollAndEnd(scroller, targetScrollTop);

    expect(scroller.scrollTop).toBe(targetScrollTop);
  });

  it("lands a block scroll request on the projected bubble part rather than part 0", async () => {
    const turn: ChatMessage = {
      ...makeMessageAt(3, "assistant", 210),
      completedAt: 220,
      segments: [
        sendTool("send-first", "Starting on the deck."),
        sendTool("send-second", "Second bubble in the same turn."),
      ],
    };
    setLegendListScrollContainerScrollHeightOverride(2_400);

    const view = mount(scene(null, courierTranscriptWithTurn(turn)));
    await settle();

    view.update({
      scrollRequest: {
        kind: "message",
        messageId: "message-3",
        blockId: "send-second",
        requestId: 1,
      },
    });
    await settle();

    expect(rowByKey("message-3#send-second").getBoundingClientRect().top).toBe(
      CHAT_TIMELINE_NAVIGATION_VIEW_OFFSET_PX,
    );
  });

  it("follows the block being read into the part a newly decided approval pushes it to", async () => {
    const turn: ChatMessage = {
      ...makeMessageAt(3, "assistant", 210),
      completedAt: null,
      segments: [approval(false), sendTool("send-read", "Running the tests.")],
    };
    setLegendListScrollContainerScrollHeightOverride(2_400);

    const view = mount(scene(null, courierTranscriptWithTurn(turn)));
    await settle();

    const scroller = screen.getByTestId("chat-messages-scroll");
    await scrollAndEnd(scroller, 120);
    // The pending approval is not drawn, so the bubble is the turn's part 0.
    const targetScrollTop = Math.round(
      scroller.scrollTop +
        rowByKey("message-3").getBoundingClientRect().top +
        20,
    );
    await scrollAndEnd(scroller, targetScrollTop);
    expect(rowByKey("message-3").getBoundingClientRect().top).toBe(-20);

    view.update({
      messages: courierTranscriptWithTurn({
        ...turn,
        segments: [approval(true), sendTool("send-read", "Running the tests.")],
      }),
    });
    await settle();

    expect(rowByKey("message-3#send-read").getBoundingClientRect().top).toBe(
      -20,
    );
  });

  it("holds a reader in a later part when an earlier send finishes and cuts the turn above them", async () => {
    const turn: ChatMessage = {
      ...makeMessageAt(3, "assistant", 210),
      completedAt: null,
      segments: [
        sendTool("send-first", "Starting on the deck."),
        unfinishedSend("send-middle", "Halfway there."),
        sendTool("send-read", "Version 2 of the deck is ready."),
      ],
    };
    setLegendListScrollContainerScrollHeightOverride(2_400);

    const view = mount(scene(null, courierTranscriptWithTurn(turn)));
    await settle();

    const scroller = screen.getByTestId("chat-messages-scroll");
    await scrollAndEnd(scroller, 120);
    const targetScrollTop = Math.round(
      scroller.scrollTop +
        rowByKey("message-3#send-read").getBoundingClientRect().top +
        20,
    );
    await scrollAndEnd(scroller, targetScrollTop);
    expect(scroller.scrollTop).toBe(targetScrollTop);

    view.update({
      messages: courierTranscriptWithTurn({
        ...turn,
        segments: [
          sendTool("send-first", "Starting on the deck."),
          sendTool("send-middle", "Halfway there."),
          sendTool("send-read", "Version 2 of the deck is ready."),
        ],
      }),
    });
    await settle();

    // The finished send is a new part of its own, above the reader's.
    expect(rowByKey("message-3#send-middle")).not.toBeNull();
    expect(rowByKey("message-3#send-read").getBoundingClientRect().top).toBe(
      -20,
    );
  });

  it("opens the activity group the bot view draws for a requested block, not the one the full turn would", async () => {
    // The full turn groups the dropped tool call with the approval, under the
    // tool call's id. The bot view draws the approval's group on its own.
    const turn: ChatMessage = {
      ...makeMessageAt(3, "assistant", 210),
      completedAt: 220,
      segments: [
        plainTool("read-1"),
        approval(true),
        sendTool("send-after", "The tests pass."),
      ],
    };
    setLegendListScrollContainerScrollHeightOverride(2_400);

    const view = mount(scene(null, courierTranscriptWithTurn(turn)));
    await settle();
    await scrollAndEnd(screen.getByTestId("chat-messages-scroll"), 120);

    const groupToggle = (): Element | null =>
      rowByKey("message-3").querySelector("button[aria-expanded]");

    view.update({
      scrollRequest: {
        kind: "message",
        messageId: "message-3",
        blockId: "approval-1",
        requestId: 1,
      },
    });
    await settle();

    expect(groupToggle()?.getAttribute("aria-expanded")).toBe("true");
  });

  it("keeps split turns on both sides of an open old-history fold on their own rows and holds a reader in the bot-view one", async () => {
    const oldTurn: ChatMessage = {
      ...makeMessageAt(1, "assistant", 200),
      completedAt: 210,
      segments: [
        {
          id: "old-first",
          kind: "text",
          markdown: "Old answer, first half.",
          isStreaming: false,
        },
        {
          id: "old-second",
          kind: "text",
          markdown: "Old answer, second half.",
          isStreaming: false,
        },
      ],
    };
    const newTurn: ChatMessage = {
      ...makeMessageAt(3, "assistant", CUT_AT + 100),
      completedAt: CUT_AT + 110,
      segments: [
        {
          id: "prose-leading",
          kind: "text",
          markdown: "Working through the canvas comments.",
          isStreaming: false,
        },
        artifactOp("art-1"),
        sendTool("send-long", "Version 2 of the deck is ready."),
      ],
    };
    const messages: ChatMessage[] = [
      userRow(0, "Old question", 100),
      oldTurn,
      userRow(2, "Her new message", CUT_AT),
      newTurn,
    ];
    for (let i = 0; i < 8; i += 1) {
      const idx = 4 + i * 2;
      const at = CUT_AT + 1_000 + i * 100;
      messages.push(userRow(idx, `Follow-up ${String(i)}`, at));
      messages.push(
        bubbleRow(idx + 1, `Follow-up reply ${String(i)}`, at + 10, false),
      );
    }
    setLegendListScrollContainerScrollHeightOverride(2_400);

    mount(scene(FOLDED, messages));
    await settle();
    const scroller = screen.getByTestId("chat-messages-scroll");
    await scrollAndEnd(scroller, 0);
    fireEvent.click(foldToggle());
    await settle();
    await scrollAndEnd(scroller, 120);
    // The old turn is cut on its own prose, the new one on what it sent.
    expect(rowByKey("message-1#old-second")).not.toBeNull();
    const targetScrollTop = Math.round(
      scroller.scrollTop +
        rowByKey("message-3#send-long").getBoundingClientRect().top +
        20,
    );

    await scrollAndEnd(scroller, targetScrollTop);

    expect(scroller.scrollTop).toBe(targetScrollTop);
  });
});
