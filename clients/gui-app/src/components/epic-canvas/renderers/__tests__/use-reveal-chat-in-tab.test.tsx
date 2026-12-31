import type { ReactNode } from "react";
import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TabHostContext } from "@/components/epic-canvas/hooks/use-tab-host-id";
import { useRevealChatInTab } from "@/components/epic-canvas/renderers/use-reveal-chat-in-tab";
import type { TileOpenIntent } from "@/lib/canvas/tile-open/intent";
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

const openTile = vi.fn<(intent: TileOpenIntent, provenance: string) => void>();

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
    hostId: "chat-host",
    isTitleEditedByUser: false,
    docResident: false,
    pendingMove: false,
    archivedAt: null,
    settings: null,
    ...overrides,
  };
}

function revealerFor(rows: readonly ChatProjection[]) {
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
  const wrapper = (props: { readonly children: ReactNode }): ReactNode => (
    <EpicSessionContext.Provider value={handle}>
      <TabHostContext.Provider value="tab-host">
        {props.children}
      </TabHostContext.Provider>
    </EpicSessionContext.Provider>
  );
  return renderHook(
    () => useRevealChatInTab({ epicId: "epic-1", viewTabId: "view-tab" }),
    { wrapper },
  ).result.current;
}

function openedNode(): TileOpenIntent["node"] {
  expect(openTile).toHaveBeenCalledTimes(1);
  return openTile.mock.calls[0][0].node;
}

afterEach(() => {
  cleanup();
  openTile.mockReset();
  for (const handle of handles) handle.dispose();
  handles.length = 0;
  __getOpenEpicRegistryForTests().disposeAll();
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
});

describe("useRevealChatInTab", () => {
  it.each([
    ["bot-chat", "New bot"],
    ["thread-chat", "New thread"],
    ["agent-chat", "Untitled worker"],
  ])("opens untitled %s under the name %s", (chatId, expected) => {
    const reveal = revealerFor([
      chat("bot-chat", {}),
      chat("thread-chat", { chatKind: "thread" }),
      chat("agent-chat", { parentId: "bot-chat", parentKind: "chat" }),
    ]);
    reveal(chatId);
    expect(openedNode()).toMatchObject({
      id: chatId,
      type: "chat",
      name: expected,
      hostId: "chat-host",
    });
  });

  it("opens a titled chat under its title", () => {
    revealerFor([chat("bot-chat", { title: "Deploy" })])("bot-chat");
    expect(openedNode()).toMatchObject({ name: "Deploy" });
  });

  it("opens nothing for a chat the task does not hold", () => {
    revealerFor([])("gone");
    expect(openTile).not.toHaveBeenCalled();
  });

  it("focuses the existing public-ID tab through navigation", () => {
    const chatId = "bot-chat";
    const ownerUserId = "owner-a";
    const reveal = revealerFor([chat(chatId, { userId: ownerUserId })]);
    const ask = () => reveal(chatId);
    const [handle] = handles;
    __getOpenEpicRegistryForTests().acquire("epic-1", () => handle);
    const store = useEpicCanvasStore.getState();
    const tabId = store.openEpicTabWithId("view-tab", "epic-1", "Task");
    const original = {
      type: "chat",
      instanceId: "original-chat",
      id: chatId,
      name: "Bot",
      hostId: "chat-host",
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
