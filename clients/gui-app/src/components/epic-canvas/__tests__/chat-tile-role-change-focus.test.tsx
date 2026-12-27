import "./chat-tile-queue-edit-stubs";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import { typeInto } from "@/components/chat/composer/__tests__/composer-editor-dom-support";
import { setLegendListScrollContainerScrollHeightOverride } from "@/components/chat/__tests__/legend-list-test-environment";
import {
  cleanUpQueueEditTileTest,
  hostState,
  resetQueueEditTileTest,
} from "./chat-tile-queue-edit-harness";
import { publishChats } from "./chat-tile-old-history-harness";
import {
  applyWord,
  hostSays,
  openAsWorker,
} from "./chat-tile-role-change-harness";

beforeEach(() => {
  resetQueueEditTileTest();
  hostState.turnRunning = false;
  setLegendListScrollContainerScrollHeightOverride(700);
});

afterEach(() => {
  cleanUpQueueEditTileTest();
});

function editor(): HTMLElement {
  return screen.getByTestId("composer-editor");
}

describe("focus and a draft through a role change", () => {
  it("keeps the typed draft while a worker becomes a bot", async () => {
    await openAsWorker();
    hostSays({ kind: "bot" }, { kind: "allowed" });
    typeInto(editor(), "hey");
    applyWord("list", 5);
    applyWord("history", 6);

    expect(editor().textContent).toContain("hey");
    expect(document.activeElement).toBe(editor());
  });

  it("returns focus from the Message Bot button to the composer", async () => {
    await openAsWorker();
    publishChats(
      [
        {
          chatId: "chat-1",
          title: "Migrating chat",
          chatKind: "agent",
          parentChatId: "bot-a",
          parentKind: "chat",
          oldHistory: { version: 1, state: "new" },
        },
        { chatId: "bot-a", title: "Bot A", chatKind: "bot" },
      ],
      4,
    );
    const messageBot = screen.getByRole("button", { name: /Message Bot A/ });
    messageBot.focus();
    expect(document.activeElement).toBe(messageBot);
    hostSays({ kind: "bot" }, { kind: "allowed" });
    expect(document.activeElement).toBe(editor());
    expect(document.querySelector("[data-read-only-notice]")).toBeNull();
  });

  it("keeps focus elsewhere when a worker becomes a bot and the list and history catch up", async () => {
    await openAsWorker();
    const outside = render(<button type="button">Other control</button>);
    const outsideButton = screen.getByRole("button", { name: "Other control" });
    outsideButton.focus();
    hostSays({ kind: "bot" }, { kind: "allowed" });
    expect(document.activeElement).toBe(outsideButton);
    applyWord("list", 5);
    applyWord("history", 6);
    expect(document.activeElement).toBe(outsideButton);
    outside.unmount();
  });
});
