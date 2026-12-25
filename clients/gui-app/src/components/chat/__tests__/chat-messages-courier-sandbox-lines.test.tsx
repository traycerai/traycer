import { act, cleanup, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { makeMessageAt } from "@/components/chat/__tests__/chat-message-fixtures";
import { CHAT_TIMELINE_NAVIGATION_VIEW_OFFSET_PX } from "@/components/chat/chat-messages-scroll-helpers";
import {
  bubbleRow,
  cleanUpOldHistoryEnvironment,
  installOldHistoryEnvironment,
  mount,
  rowOf,
  scene,
  scrollAwayFromEnd,
  sendTool,
  settle,
  UNFOLDED,
  userRow,
} from "@/components/chat/__tests__/chat-messages-old-history-helpers";
import type { ChatMessage, ToolSegment } from "@/stores/composer/chat-store";

beforeEach(installOldHistoryEnvironment);

afterEach(() => {
  cleanup();
  cleanUpOldHistoryEnvironment();
});

const BASE = new Date(2026, 11, 25, 10).getTime();

function sandbox(index: number): ToolSegment {
  const id = `sandbox-${String(index)}`;
  return {
    ...sendTool(id, ""),
    toolName: "traycer_sandbox_create",
    agentMessageSend: null,
    startedAt: BASE + index * 1_000,
    sandbox: {
      sandboxId: id,
      hostId: `host-${id}`,
      name: id,
      os: "linux",
      cpus: 2,
      memoryMb: 4096,
    },
  };
}

function sandboxTurn(index: number): ChatMessage {
  const at = BASE + index * 1_000;
  return {
    ...makeMessageAt(index, "assistant", at),
    completedAt: at + 10,
    segments: [sandbox(index)],
  };
}

function workerMessage(index: number): ChatMessage {
  return {
    ...makeMessageAt(index, "user", BASE + index * 1_000),
    agentSenderInfo: {
      agentId: "a-worker",
      senderTitle: "A worker",
      expectReply: false,
      responseId: null,
    },
  };
}

describe("a bot's sandboxes made between hidden messages", () => {
  it("draws one line, with every sandbox on it", async () => {
    mount(
      scene(null, [
        userRow(1, "Get it done tonight", BASE + 1_000),
        sandboxTurn(2),
        workerMessage(3),
        sandboxTurn(4),
        workerMessage(5),
        sandboxTurn(6),
      ]),
    );
    await settle();
    const lines = screen.getAllByTestId("sandbox-group-card");
    expect(lines).toHaveLength(1);
    expect(lines[0].textContent).toContain("3 sandboxes");
  });

  it("leaves an old chat's old part as it was drawn", async () => {
    mount(
      scene(UNFOLDED, [
        userRow(1, "Get it done tonight", BASE + 1_000),
        sandboxTurn(2),
        sandboxTurn(3),
      ]),
    );
    await settle();
    expect(screen.getAllByTestId("sandbox-group-card")).toHaveLength(2);
  });

  it("announces a turn whose last sandbox joined the line above", async () => {
    const prior = Array.from({ length: 12 }, (_unused, index) => [
      userRow(index * 2, `Prompt ${String(index)}`, BASE + index * 2_000),
      bubbleRow(
        index * 2 + 1,
        `Reply ${String(index)}`,
        BASE + index * 2_000 + 1_000,
        false,
      ),
    ]).flat();
    const mounted = mount(scene(null, prior));
    await settle();
    await scrollAwayFromEnd();
    await settle();
    const replied: ChatMessage = {
      ...makeMessageAt(30, "assistant", BASE + 30_000),
      segments: [sendTool("reply", "Two machines are coming."), sandbox(31)],
    };
    act(() => {
      mounted.update({
        messages: [...prior, replied, workerMessage(32), sandboxTurn(33)],
      });
    });
    await settle();
    expect(screen.getByTestId("scroll-to-end-pill-new-reply-dot")).toBeTruthy();
  });

  it("lands a jump to a turn whose sandbox joined the line above on that line", async () => {
    const later = Array.from({ length: 12 }, (_unused, index) =>
      bubbleRow(
        index + 10,
        `Reply ${String(index)}`,
        BASE + (index + 10) * 1_000,
        false,
      ),
    );
    const mounted = mount(
      scene(null, [
        ...later.map((_row, index) =>
          userRow(index + 40, `Prompt ${String(index)}`, BASE + index),
        ),
        sandboxTurn(2),
        workerMessage(3),
        sandboxTurn(4),
        ...later,
      ]),
    );
    await settle();
    expect(rowOf("message-4")).toBeNull();
    mounted.update({
      scrollRequest: {
        kind: "message",
        messageId: "message-4",
        blockId: null,
        requestId: 1,
      },
    });
    await settle();
    expect(rowOf("message-2")?.getBoundingClientRect().top).toBe(
      CHAT_TIMELINE_NAVIGATION_VIEW_OFFSET_PX,
    );
  });
});
