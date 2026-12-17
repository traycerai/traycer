import { act, cleanup, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { makeMessageAt } from "@/components/chat/__tests__/chat-message-fixtures";
import {
  bubbleRow,
  cleanUpOldHistoryEnvironment,
  installOldHistoryEnvironment,
  mount,
  scene,
  scrollAwayFromEnd,
  settle,
  userRow,
} from "@/components/chat/__tests__/chat-messages-old-history-helpers";
import { sendTool } from "@/components/chat/__tests__/chat-messages-old-history-helpers";
import type {
  ArtifactOperationSegment,
  ChatMessage,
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

function documentChange(): ArtifactOperationSegment {
  return {
    id: "document-change",
    kind: "artifact_operation",
    operation: "update",
    artifactKind: "ticket",
    artifactId: "document-ticket",
    title: "Document ticket",
    change: null,
    changedAt: BASE + 1,
  };
}

function completedTurn(
  index: number,
  segments: ChatMessage["segments"],
): ChatMessage {
  return {
    ...makeMessageAt(index, "assistant", BASE + index * 1_000),
    completedAt: BASE + index * 1_000 + 10,
    stopped: null,
    runState: null,
    segments,
  };
}

function priorTranscript(): ReadonlyArray<ChatMessage> {
  const messages: ChatMessage[] = [];
  for (let index = 0; index < 12; index += 1) {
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

describe("Focused document line completion signals", () => {
  it("keeps document-only completion quiet while a mixed turn remains a reply", async () => {
    const messages = priorTranscript();
    const priorReply = messages.at(-1);
    if (priorReply === undefined) throw new Error("expected prior reply");
    const mounted = mount(scene(null, messages));
    await settle();
    await scrollAwayFromEnd();
    await settle();
    expect(screen.getByRole("button", { name: "Jump to latest" })).toBeTruthy();
    readAloudReplyIds.mockClear();

    const documentOnly = completedTurn(30, [documentChange()]);
    act(() => {
      mounted.update({ messages: [...messages, documentOnly] });
    });
    await settle();
    expect(screen.getByRole("button", { name: "Jump to latest" })).toBeTruthy();
    expect(screen.queryByTestId("scroll-to-end-pill-new-reply-dot")).toBeNull();
    expect(liveRegionText()).toBe("");
    expect(readAloudReplyIds).toHaveBeenLastCalledWith(priorReply.id);

    const mixed = completedTurn(31, [
      documentChange(),
      sendTool("mixed-reply", "The updated document is ready."),
    ]);
    act(() => {
      mounted.update({ messages: [...messages, documentOnly, mixed] });
    });
    await settle();
    expect(screen.getByTestId("scroll-to-end-pill-new-reply-dot")).toBeTruthy();
    expect(liveRegionText()).not.toBe("");
    expect(readAloudReplyIds).toHaveBeenLastCalledWith(mixed.id);
  });
});
