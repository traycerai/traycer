import type { ReactNode } from "react";
import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TabHostContext } from "@/components/epic-canvas/hooks/use-tab-host-id";
import { useRevealChatInTab } from "@/components/epic-canvas/renderers/use-reveal-chat-in-tab";
import type { TileOpenIntent } from "@/lib/canvas/tile-open/intent";
import { EpicSessionContext } from "@/lib/registries/epic-session-registry";
import type { EpicStreamClientFactory } from "@/stores/epics/open-epic/store";
import {
  openStoreForTest,
  type OpenedStoreForTest,
} from "@/stores/epics/open-epic/test-support/open-store-for-test";
import type { ChatProjection } from "@/stores/epics/open-epic/types";

const openTile = vi.fn<(intent: TileOpenIntent, provenance: string) => null>();

vi.mock("@/hooks/epic/use-epic-tile-navigation", () => ({
  useEpicTileNavigation: () => ({ openTile }),
}));

const fakeStreamClientFactory: EpicStreamClientFactory = () => ({
  applyUpdate: () => undefined,
  awareness: () => undefined,
  applyArtifactRoomUpdate: () => undefined,
  artifactRoomAwareness: () => undefined,
  retryMigration: () => undefined,
  close: () => undefined,
});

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
    factories: {
      streamClientFactory: fakeStreamClientFactory,
      laneSelection: null,
    },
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
});
