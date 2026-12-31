import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { cleanup, render } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { EpicRootDragOverlayContent } from "@/components/epic-canvas/dnd/drag-overlay-chip";
import { useEpicDndStore } from "@/components/epic-canvas/dnd/dnd-store";
import {
  ARTIFACT_TAB_DND_TYPE,
  type EpicCanvasArtifactTabDragData,
} from "@/components/epic-canvas/dnd/dnd";
import {
  chatProjection,
  coolAllEpics,
  warmEpic,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import {
  BOT_ID,
  SAVED_BOT_MARK,
  expectSavedLook,
  tileSavedWithMark,
} from "@/components/task-bots/__tests__/chat-mark-fixture";
import type { EpicCanvasTileRef } from "@/stores/epics/canvas/types";

/**
 * A chat tab dragged out of the canvas wears the mark of its kind on the chip,
 * read from the task the chip names; a task that is not open keeps the glyph.
 */

const EPIC_ID = "epic-drag-marks";

function chatTile(id: string, hostId: string): EpicCanvasTileRef {
  return {
    id,
    instanceId: `${id}-tile`,
    type: "chat",
    name: `Chip ${id}`,
    hostId,
  };
}

function dragAndRender(chatId: string, hostId: string): HTMLElement {
  return dragTileAndRender(chatTile(chatId, hostId));
}

function dragTileAndRender(tile: EpicCanvasTileRef): HTMLElement {
  const source: EpicCanvasArtifactTabDragData = {
    kind: ARTIFACT_TAB_DND_TYPE,
    epicId: EPIC_ID,
    viewTabId: "view-tab-1",
    sourceGroupId: "group-1",
    tabId: tile.id,
    isPreview: false,
  };
  useEpicDndStore.getState().canvasDragStarted(source, tile);
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <EpicRootDragOverlayContent />
    </QueryClientProvider>,
  ).container;
}

beforeEach(() => {
  useEpicDndStore.getState().dragEnded();
});

afterEach(() => {
  cleanup();
  coolAllEpics();
  useEpicDndStore.getState().dragEnded();
});

describe("a dragged chat tab's chip", () => {
  it.each([
    ["bot-1", '[data-testid="bot-mascot-bot-1"]'],
    ["thread-1", '[data-testid="thread-mark"]'],
    ["agent-1", '[data-testid="worker-mark"]'],
  ])("wears the mark of %s's kind", (chatId, selector) => {
    warmEpic(EPIC_ID, [
      chatProjection("bot-1", { chatKind: "bot" }),
      chatProjection("thread-1", { chatKind: "thread", threadOf: "bot-1" }),
      chatProjection("agent-1", { chatKind: "agent", parentId: "bot-1" }),
    ]);
    const chip = dragAndRender(chatId, "host-a");
    expect(chip.querySelector(selector)).not.toBeNull();
    expect(chip.querySelectorAll('[data-testid^="bot-mascot-"]').length).toBe(
      chatId === "bot-1" ? 1 : 0,
    );
  });

  it("keeps the chat glyph when the task is not open", () => {
    const chip = dragAndRender("bot-1", "host-a");
    expect(chip.querySelector(".lucide-message-square")).not.toBeNull();
    expect(chip.querySelector('[data-testid^="bot-mascot-"]')).toBeNull();
  });

  it("keeps the chat glyph for a bot's id on another host than the record's", () => {
    warmEpic(EPIC_ID, [chatProjection("bot-1", { chatKind: "bot" })]);
    const chip = dragAndRender("bot-1", "host-b");
    expect(chip.querySelector('[data-testid^="bot-mascot-"]')).toBeNull();
    expect(chip.querySelector(".lucide-message-square")).not.toBeNull();
  });

  it.each([{ task: "open" }, { task: "not open" }])(
    "wears the remembered mark with its task $task and the chat unlisted",
    ({ task }) => {
      if (task === "open") warmEpic(EPIC_ID, []);
      const chip = dragTileAndRender(
        tileSavedWithMark(chatTile(BOT_ID, "host-a"), SAVED_BOT_MARK),
      );
      // The chip draws its mascot in the 16px slot.
      expectSavedLook(chip, "xs");
    },
  );
});
