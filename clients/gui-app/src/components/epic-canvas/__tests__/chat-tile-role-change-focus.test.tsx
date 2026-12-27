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
import { applyWord, hostSays, openAs } from "./chat-tile-role-change-harness";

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
  it("keeps the typed draft when a bot becomes a worker and then a bot again", async () => {
    await openAs("bot");
    typeInto(editor(), "hey");
    applyWord("role", "worker", 4);
    applyWord("list", "worker", 5);
    applyWord("role", "bot", 6);
    applyWord("list", "bot", 7);
    applyWord("history", "bot", 8);

    expect(editor().textContent).toContain("hey");
  });

  it("moves focus from the composer to the role notice and back", async () => {
    await openAs("bot");
    typeInto(editor(), "hi");
    expect(document.activeElement).toBe(editor());
    hostSays({ kind: "agent" }, { kind: "refused", code: "agent" });
    const notice = screen
      .getByText(
        "Workers take their work from their bot. Message the bot instead.",
      )
      .closest<HTMLElement>("[data-read-only-notice]");
    if (notice === null) throw new Error("expected the read-only notice");
    expect(document.activeElement).toBe(notice);

    notice.focus();
    hostSays({ kind: "bot" }, { kind: "allowed" });
    expect(document.activeElement).toBe(editor());
  });

  it("leaves focus elsewhere through both role changes", async () => {
    await openAs("bot");
    const outside = render(<button type="button">Other control</button>);
    const outsideButton = screen.getByRole("button", { name: "Other control" });
    outsideButton.focus();
    hostSays({ kind: "agent" }, { kind: "refused", code: "agent" });
    expect(document.activeElement).toBe(outsideButton);
    hostSays({ kind: "bot" }, { kind: "allowed" });
    expect(document.activeElement).toBe(outsideButton);
    outside.unmount();
  });
});
