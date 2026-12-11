import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CHAT_TIMELINE_NAVIGATION_VIEW_OFFSET_PX } from "@/components/chat/chat-messages-scroll-helpers";
import type {
  ArtifactOperationSegment,
  ChatMessage,
  SubagentSegment,
} from "@/stores/composer/chat-store";
import { makeMessageAt } from "./chat-message-fixtures";
import {
  bubbleRow,
  cleanUpOldHistoryEnvironment,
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
});
