import { cleanup, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { makeMessageAt } from "@/components/chat/__tests__/chat-message-fixtures";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import { useCourierGroupChatStore } from "@/stores/courier/courier-group-chat-store";
import { useThreadReadStore } from "@/stores/task-bots/thread-read-store";
import {
  bubbleRow,
  BOT,
  cleanUpOldHistoryEnvironment,
  EPIC_ID,
  installOldHistoryEnvironment,
  mount,
  scene,
  settle,
  userRow,
} from "@/components/chat/__tests__/chat-messages-old-history-helpers";
import type { ChatMessage } from "@/stores/composer/chat-store";

beforeEach(installOldHistoryEnvironment);

afterEach(() => {
  cleanup();
  useCourierGroupChatStore.setState({ chatIds: {} });
  useThreadReadStore.setState({ byChatId: {} });
  cleanUpOldHistoryEnvironment();
});

const TODAY = new Date();
TODAY.setHours(0, 0, 0, 0);
const DAY = TODAY.getTime();

function documentChange(): ChatMessage["segments"][number] {
  return {
    id: "document-ticket",
    kind: "artifact_operation",
    operation: "update",
    artifactKind: "ticket",
    artifactId: "document-ticket",
    title: "Document ticket",
    change: null,
    changedAt: DAY + 10,
  };
}

describe("Focused document line timeline placement", () => {
  it("draws the leading line above New and the group face in the bubble row", async () => {
    const bubble = bubbleRow(4, "The file is ready.", DAY + 120_000, false);
    const bubbleSegment = bubble.segments.at(0);
    if (bubbleSegment === undefined) throw new Error("expected bubble segment");
    expect(bubbleSegment.kind).toBe("tool");
    if (bubbleSegment.kind !== "tool") {
      throw new Error("expected the reply bubble tool");
    }
    const turn: ChatMessage = {
      ...makeMessageAt(4, "assistant", DAY + 120_000),
      completedAt: DAY + 120_010,
      segments: [
        documentChange(),
        { ...bubbleSegment, startedAt: DAY + 120_000 },
      ],
    };
    const mounted = mount({
      ...scene(null, [userRow(2, "New prompt", DAY + 90_000), turn]),
      visible: false,
      teamChat: true,
    });
    const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
    if (handle === null) throw new Error("expected open task store");
    handle.store.setState((state) => ({
      chats: {
        ...state.chats,
        byId: {
          ...state.chats.byId,
          [BOT]: { ...state.chats.byId[BOT], updatedAt: DAY + 180_000 },
        },
      },
    }));
    useCourierGroupChatStore.setState({ chatIds: { [BOT]: true } });
    useThreadReadStore.setState({
      byChatId: { [BOT]: { lastSeenAt: DAY + 90_000 } },
    });
    mounted.update({ courierSkin: false });
    await settle();
    mounted.update({ courierSkin: true, visible: true });
    await settle();

    const row = document.querySelector<HTMLElement>(
      '[data-row-key="message-4"]',
    );
    expect(row).not.toBeNull();
    if (row === null) throw new Error("expected the bubble's transcript row");
    const line = row.querySelector<HTMLElement>(
      "[data-courier-documents-line]",
    );
    const divider = row.querySelector<HTMLElement>("[data-unread-divider]");
    const author = row.querySelector<HTMLElement>(
      '[data-courier-author="bot"]',
    );
    expect(line).not.toBeNull();
    expect(divider).not.toBeNull();
    expect(author).not.toBeNull();
    if (line === null || divider === null || author === null) {
      throw new Error(
        "expected the document line, unread divider and group face",
      );
    }
    expect(
      line.compareDocumentPosition(divider) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).not.toBe(0);
    expect(
      divider.compareDocumentPosition(author) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).not.toBe(0);
    expect(screen.getByText("New", { exact: true })).toBe(divider);
    const dayHeaders = Array.from(
      document.querySelectorAll<HTMLElement>("[data-message-id] > span"),
    ).filter((header) => header.textContent.trim() !== "");
    expect(dayHeaders.map((header) => header.textContent.trim())).toEqual([
      "Today",
    ]);
    const dayHeader = dayHeaders.at(0);
    if (dayHeader === undefined) throw new Error("expected one day header");
    expect(
      dayHeader.compareDocumentPosition(line) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).not.toBe(0);
    expect(row.dataset.rowKey).toBe("message-4");
    const group = row.closest("[data-group-id]");
    expect(group).toBeInstanceOf(HTMLElement);
    if (!(group instanceof HTMLElement)) {
      throw new Error("expected the group chat container");
    }
    expect(group.dataset.groupId).toBe("pane-fold");
  });
});
