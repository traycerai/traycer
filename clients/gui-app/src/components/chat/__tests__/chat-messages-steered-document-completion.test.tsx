import { act, cleanup, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { makeMessageAt } from "@/components/chat/__tests__/chat-message-fixtures";
import {
  assistantRowId,
  assistantSliceRowId,
} from "@traycer/protocol/persistence/chat-transcript/row-projection";
import {
  bubbleRow,
  cleanUpOldHistoryEnvironment,
  installOldHistoryEnvironment,
  mount,
  scene,
  scrollAwayFromEnd,
  sendTool,
  settle,
  userRow,
} from "@/components/chat/__tests__/chat-messages-old-history-helpers";
import type {
  ArtifactOperationSegment,
  ChatMessage,
  MessageSegment,
} from "@/stores/composer/chat-store";

const readAloudReplyIds = vi.hoisted(() =>
  vi.fn<(replyId: string | null) => void>(),
);

vi.mock("@/hooks/ui/use-read-aloud", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/hooks/ui/use-read-aloud")>();
  return {
    ...actual,
    useStopReadingOnNewReply: (_conversation: string, replyId: string | null) =>
      readAloudReplyIds(replyId),
  };
});

beforeEach(() => {
  installOldHistoryEnvironment();
  readAloudReplyIds.mockClear();
});

afterEach(() => {
  cleanup();
  cleanUpOldHistoryEnvironment();
});

const BASE = new Date(2026, 11, 16, 10).getTime();

function documentChange(id: string): ArtifactOperationSegment {
  return {
    id,
    kind: "artifact_operation",
    operation: "update",
    artifactKind: "ticket",
    artifactId: id,
    title: `Document ${id}`,
    change: null,
    changedAt: BASE + 1,
  };
}

function assistantRow(
  id: string,
  index: number,
  segments: ReadonlyArray<MessageSegment>,
  completedAt: number | null,
): ChatMessage {
  return {
    ...makeMessageAt(index, "assistant", BASE + index * 1_000),
    id,
    completedAt,
    stopped: null,
    runState: completedAt === null ? "running" : null,
    segments: [...segments],
  };
}

function steerRow(index: number): ChatMessage {
  return {
    ...userRow(index, "Steering update", BASE + index * 1_000),
    id: "steer:queue-steer-1",
    steerBadge: { status: "steered", mode: "safe_point" },
  };
}

function priorTranscript(): ReadonlyArray<ChatMessage> {
  const messages: ChatMessage[] = [];
  for (let index = 0; index < 4; index += 1) {
    const at = BASE + index * 10_000;
    messages.push(userRow(index * 2, `Prompt ${String(index)}`, at));
    messages.push(
      bubbleRow(index * 2 + 1, `Reply ${String(index)}`, at + 1_000, false),
    );
  }
  return messages;
}

function liveRegionText(): string {
  return (
    document.querySelector(
      '[role="status"][aria-live="polite"][aria-atomic="true"]',
    )?.textContent ?? ""
  );
}

function arrowButton(): HTMLButtonElement {
  const arrow = document
    .querySelector<HTMLButtonElement>(
      '[data-chat-scroll-pill] svg[data-testid="scroll-to-end-pill-arrow"]',
    )
    ?.closest("button");
  if (!(arrow instanceof HTMLButtonElement)) {
    throw new Error("expected the Focused scroll arrow");
  }
  return arrow;
}

async function enterOffTail(messages: ReadonlyArray<ChatMessage>) {
  const mounted = mount(scene(null, messages));
  await settle();
  await scrollAwayFromEnd();
  await settle();
  readAloudReplyIds.mockClear();
  return mounted;
}

describe("Focused steered document turn completion", () => {
  it("keeps the last slice of a steered reply and filters separate line-only turns", async () => {
    const messages = priorTranscript();
    const priorReply = messages.at(-1);
    expect(priorReply?.role).toBe("assistant");
    if (priorReply === undefined) throw new Error("expected prior reply");

    const earlierTurn = assistantRow(
      assistantRowId("t1"),
      29,
      [sendTool("previous-t1-reply", "Previously replied.")],
      BASE + 29_010,
    );
    const mounted = await enterOffTail([...messages, earlierTurn]);

    const separateTurnLine = assistantRow(
      assistantRowId("t2"),
      33,
      [documentChange("separate-turn-document-line")],
      BASE + 33_010,
    );
    act(() => {
      mounted.update({
        messages: [...messages, earlierTurn, separateTurnLine],
      });
    });
    await settle();
    expect(arrowButton().getAttribute("data-chat-scroll-pill-state")).toBe(
      "plain",
    );
    expect(screen.queryByTestId("scroll-to-end-pill-new-reply-dot")).toBeNull();
    expect(liveRegionText()).toBe("");
    expect(readAloudReplyIds).toHaveBeenLastCalledWith(earlierTurn.id);

    act(() => {
      arrowButton().click();
    });
    await settle();
    mounted.update({ messages });
    await settle();
    await scrollAwayFromEnd();
    await settle();
    readAloudReplyIds.mockClear();

    const firstLine = assistantRow(
      assistantSliceRowId("t1", 0, true),
      30,
      [documentChange("first-document-line")],
      null,
    );
    const documentCompletion = assistantRow(
      assistantSliceRowId("t1", 1, true),
      32,
      [documentChange("final-document-line")],
      BASE + 32_010,
    );
    const steer = steerRow(31);
    act(() => {
      mounted.update({
        messages: [...messages, firstLine, steer, documentCompletion],
      });
    });
    await settle();

    const arrow = arrowButton();
    expect(arrow.getAttribute("data-chat-scroll-pill-state")).toBe("plain");
    expect(screen.queryByTestId("scroll-to-end-pill-new-reply-dot")).toBeNull();
    expect(liveRegionText()).toBe("");
    expect(readAloudReplyIds).toHaveBeenLastCalledWith(priorReply.id);

    readAloudReplyIds.mockClear();
    const reply = assistantRow(
      assistantSliceRowId("t1", 0, true),
      30,
      [sendTool("steered-bubble", "The pages are fixed.")],
      null,
    );
    act(() => {
      mounted.update({
        messages: [...messages, reply, steer, documentCompletion],
      });
    });
    await settle();

    expect(arrow.getAttribute("data-chat-scroll-pill-state")).toBe("new-reply");
    expect(screen.getByTestId("scroll-to-end-pill-new-reply-dot")).toBeTruthy();
    expect(liveRegionText()).not.toBe("");
    expect(readAloudReplyIds).toHaveBeenLastCalledWith(documentCompletion.id);
  });
});
