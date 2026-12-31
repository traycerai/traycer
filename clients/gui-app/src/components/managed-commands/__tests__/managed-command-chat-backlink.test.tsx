import type { TileOpenIntent } from "@/lib/canvas/tile-open/intent";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/components/ui/tooltip";
import { ManagedCommandChatBacklink } from "@/components/managed-commands/managed-command-chat-backlink";
import {
  __getOpenEpicRegistryForTests,
  EpicSessionContext,
} from "@/lib/registries/epic-session-registry";
import {
  commitWithoutNavigation,
  MANUAL_TILE_OPEN,
  openTileWithNavigation,
} from "@/lib/canvas/tile-open/open-tile";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { findPaneTabForRef } from "@/stores/epics/canvas/actions";
import {
  openStoreForTest,
  type OpenedStoreForTest,
} from "@/stores/epics/open-epic/test-support/open-store-for-test";
import type { ChatProjection } from "@/stores/epics/open-epic/types";
import { silentLaneFactories } from "@/stores/epics/open-epic/test-support/lane-session-fixture";

const openTile = vi.fn<(intent: TileOpenIntent) => void>();
vi.mock("@/hooks/epic/use-epic-tile-navigation", () => ({
  useEpicTileNavigation: () => ({ openTile }),
}));

const handles: OpenedStoreForTest[] = [];

function chat(id: string, overrides: Partial<ChatProjection>): ChatProjection {
  return {
    id,
    title: "",
    parentId: null,
    createdAt: 0,
    updatedAt: 0,
    userId: null,
    ownedByViewer: true,
    hostId: "host-1",
    isTitleEditedByUser: false,
    docResident: false,
    pendingMove: false,
    archivedAt: null,
    settings: null,
    ...overrides,
  };
}

function renderBacklink(rows: readonly ChatProjection[], chatId: string) {
  const handle = openStoreForTest({
    epicId: "epic-1",
    userId: null,
    factories: silentLaneFactories(),
    writeCommand: null,
  });
  handles.push(handle);
  handle.store.setState({
    chats: {
      allIds: rows.map((row) => row.id),
      byId: Object.fromEntries(rows.map((row) => [row.id, row])),
    },
  });
  return render(
    <EpicSessionContext.Provider value={handle}>
      <TooltipProvider>
        <ManagedCommandChatBacklink
          tabId="tab-1"
          chatId={chatId}
          fallbackHostId="host-1"
          testId="backlink"
          className={undefined}
        />
      </TooltipProvider>
    </EpicSessionContext.Provider>,
  );
}

afterEach(() => {
  cleanup();
  openTile.mockReset();
  for (const handle of handles) handle.dispose();
  handles.length = 0;
  __getOpenEpicRegistryForTests().disposeAll();
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
});

describe("ManagedCommandChatBacklink names its chat", () => {
  const untitledTask = [
    chat("bot-chat", {}),
    chat("thread-chat", { chatKind: "thread" }),
    chat("agent-chat", { parentId: "bot-chat", parentKind: "chat" }),
  ];

  it.each([
    ["bot-chat", "New bot"],
    ["thread-chat", "New thread"],
    ["agent-chat", "Untitled worker"],
  ])("reads an untitled %s as %s", (chatId, expected) => {
    renderBacklink(untitledTask, chatId);
    const link = screen.getByTestId("backlink");
    expect(link.textContent).toBe(expected);
    expect(link.getAttribute("aria-label")).toBe(`Open ${expected}`);
  });

  it("shows a title the chat has", () => {
    renderBacklink([chat("bot-chat", { title: "Deploy" })], "bot-chat");
    expect(screen.getByTestId("backlink").textContent).toBe("Deploy");
  });

  it("draws a bot owner's mascot, not a thread mark", () => {
    renderBacklink(untitledTask, "bot-chat");
    expect(screen.queryByTestId("bot-mascot-bot-chat")).not.toBeNull();
    expect(screen.queryByTestId("thread-mark")).toBeNull();
  });

  it("draws a thread owner's mark", () => {
    renderBacklink(untitledTask, "thread-chat");
    expect(screen.queryByTestId("thread-mark")).not.toBeNull();
    expect(screen.queryByTestId("bot-mascot-thread-chat")).toBeNull();
  });

  it("draws a worker owner's mark, not a thread mark", () => {
    renderBacklink(untitledTask, "agent-chat");
    expect(screen.queryByTestId("worker-mark")).not.toBeNull();
    expect(screen.queryByTestId("thread-mark")).toBeNull();
  });

  it("keeps every mark at the 12px slot", () => {
    for (const [chatId, testId] of [
      ["bot-chat", "bot-mascot-bot-chat"],
      ["thread-chat", "thread-mark"],
      ["agent-chat", "worker-mark"],
    ]) {
      renderBacklink(untitledTask, chatId);
      const mark = screen.getByTestId(testId);
      const classes = mark.getAttribute("class") ?? "";
      expect(
        classes.includes("size-3") || classes.includes("data-[size=xs]:size-3"),
      ).toBe(true);
      expect(classes).not.toContain("size-3.5");
      cleanup();
    }
  });

  it("keeps a muted 12px message icon for a chat whose kind is unresolved", () => {
    renderBacklink(
      [chat("orphan-chat", { parentId: "not-yet", parentKind: "none" })],
      "orphan-chat",
    );
    const icon = screen
      .getByTestId("backlink")
      .querySelector("svg.lucide-message-square");
    expect(icon).not.toBeNull();
    expect(icon?.getAttribute("class")).toContain("size-3");
    expect(icon?.getAttribute("class")).not.toContain("size-3.5");
    expect(screen.queryByTestId("bot-mascot-orphan-chat")).toBeNull();
  });

  it("renders nothing for a chat the task does not hold", () => {
    renderBacklink([], "gone");
    expect(screen.queryByTestId("backlink")).toBeNull();
  });

  it("focuses the existing public-ID tab through navigation", () => {
    const chatId = "bot-chat";
    const ownerUserId = "owner-a";
    renderBacklink([chat(chatId, { userId: ownerUserId })], chatId);
    const ask = () => fireEvent.click(screen.getByTestId("backlink"));
    const [handle] = handles;
    __getOpenEpicRegistryForTests().acquire("epic-1", () => handle);
    const store = useEpicCanvasStore.getState();
    const tabId = store.openEpicTabWithId("tab-1", "epic-1", "Task");
    const original = {
      type: "chat",
      instanceId: "original-chat",
      id: chatId,
      name: "Bot",
      hostId: "host-1",
      ownerUserId,
      publicId: "claimed-bot-chat",
    } as const;
    store.openTileInTab(tabId, original);
    store.openTileInTab(tabId, {
      type: "chat",
      instanceId: "other-tile",
      id: "other",
      name: "Other",
      hostId: original.hostId,
    });
    openTile.mockImplementation((intent) => {
      openTileWithNavigation(intent, commitWithoutNavigation, {
        ...MANUAL_TILE_OPEN,
        provenance: "user",
      });
    });

    ask();

    const canvas = useEpicCanvasStore.getState().canvasByTabId[tabId];
    if (canvas === undefined) throw new Error("expected the task's canvas");
    expect(
      Object.values(canvas.tilesByInstanceId)
        .filter((tile) => tile?.type === "chat" && tile.id === chatId)
        .map((tile) => tile?.instanceId),
    ).toEqual([original.instanceId]);
    expect(findPaneTabForRef(canvas, original)?.pane.activeTabId).toBe(
      original.instanceId,
    );
  });
});
