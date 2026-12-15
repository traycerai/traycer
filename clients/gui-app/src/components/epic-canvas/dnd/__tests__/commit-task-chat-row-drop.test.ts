import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  commitHeaderStripDrop,
  commitResolvedCanvasDrop,
} from "@/components/epic-canvas/dnd/root-dnd-commits";
import type { EpicCanvasDragSourceData } from "@/components/epic-canvas/dnd/dnd";
import {
  __getOpenEpicRegistryForTests,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { collectPanes } from "@/stores/epics/canvas/tile-tree";
import type { EpicNodeRef } from "@/stores/epics/canvas/types";
import type { EpicStreamClientFactory } from "@/stores/epics/open-epic/store";
import { openStoreForTest } from "@/stores/epics/open-epic/test-support/open-store-for-test";
import type { ChatProjection } from "@/stores/epics/open-epic/types";
import type { NavigateNestedFocus } from "@/lib/epic-nested-focus-navigation";

const EPIC_ID = "epic-chat-row-drop";
const HOST_ID = "host-h";
const OWNER_ID = "owner-u";
const CHAT_ID = "bot-runner";
const rawNestedFocus: NavigateNestedFocus = (_epicId, _tabId, prepare) =>
  prepare();

const noopStreamClientFactory: EpicStreamClientFactory = () => ({
  applyUpdate: () => undefined,
  awareness: () => undefined,
  applyArtifactRoomUpdate: () => undefined,
  artifactRoomAwareness: () => undefined,
  retryMigration: () => undefined,
  close: () => undefined,
});

const CHAT: ChatProjection = {
  id: CHAT_ID,
  title: "Build runner",
  parentId: null,
  threadOf: null,
  chatKind: "bot",
  createdAt: 1,
  updatedAt: 1,
  userId: OWNER_ID,
  ownedByViewer: false,
  hostId: HOST_ID,
  isTitleEditedByUser: false,
  docResident: false,
  pendingMove: false,
  settings: null,
  archivedAt: null,
};

function chatSource(viewTabId: string): EpicCanvasDragSourceData {
  return {
    kind: "sidebar-node",
    epicId: EPIC_ID,
    viewTabId,
    hostId: HOST_ID,
    nodeId: CHAT_ID,
    ownerUserId: OWNER_ID,
    chatRow: true,
    mentionOnly: false,
  };
}

function wrongOwner(
  source: EpicCanvasDragSourceData,
): EpicCanvasDragSourceData {
  if (source.kind !== "sidebar-node")
    throw new Error("expected a chat row source");
  return { ...source, ownerUserId: "different-owner" };
}

function tile(id: string, instanceId = `instance-${id}`): EpicNodeRef {
  return {
    id,
    instanceId,
    type: "spec",
    name: id,
    hostId: HOST_ID,
  };
}

function canvasFor(tabId: string) {
  const canvas = useEpicCanvasStore.getState().canvasByTabId[tabId];
  if (canvas === undefined) throw new Error(`canvas missing for ${tabId}`);
  return canvas;
}

function chatRefs(tabId: string) {
  return Object.values(canvasFor(tabId).tilesByInstanceId).filter(
    (ref) => ref.type === "chat" && ref.id === CHAT_ID,
  );
}

function placeChat(
  tabId: string,
  paneId: string,
  tabCount: number,
  position: "left" | "right" | "top" | "bottom" | "center",
) {
  const target = {
    kind: "artifact-tab-group-body",
    viewTabId: tabId,
    groupId: paneId,
    tabCount,
  } as const;
  const preview = {
    kind: "artifact-tab-group-body",
    groupId: paneId,
    position,
  } as const;
  expect(
    commitResolvedCanvasDrop(
      { source: wrongOwner(chatSource(tabId)), target, preview },
      rawNestedFocus,
    ),
  ).toBe(false);
  return commitResolvedCanvasDrop(
    {
      source: chatSource(tabId),
      target,
      preview,
    },
    rawNestedFocus,
  );
}

beforeAll(() => {
  const handle = openStoreForTest({
    epicId: EPIC_ID,
    userId: OWNER_ID,
    factories: {
      streamClientFactory: noopStreamClientFactory,
      laneSelection: null,
    },
    writeCommand: null,
  });
  handleHostIds.set(handle, HOST_ID);
  handle.store.setState((state) => ({
    chats: {
      ...state.chats,
      byId: { ...state.chats.byId, [CHAT_ID]: CHAT },
      allIds: [...state.chats.allIds, CHAT_ID],
    },
  }));
  __getOpenEpicRegistryForTests().acquireMounted(EPIC_ID, () => handle);
});

afterAll(() => __getOpenEpicRegistryForTests().disposeAll());

beforeEach(() => {
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
});

describe("committing a task chat row onto the canvas", () => {
  it("splits right and places the chat in the new pane", () => {
    const canvasStore = useEpicCanvasStore.getState();
    const tabId = canvasStore.openEpicTab(EPIC_ID, "Task");
    canvasStore.openTileInTab(tabId, tile("anchor"));
    const paneId = collectPanes(canvasFor(tabId).root)[0].id;

    expect(placeChat(tabId, paneId, 1, "right")).toBe(true);
    const panes = collectPanes(canvasFor(tabId).root);
    expect(panes).toHaveLength(2);
    expect(
      panes[1].tabInstanceIds.map(
        (id) => canvasFor(tabId).tilesByInstanceId[id].name,
      ),
    ).toEqual(["Build runner"]);
  });

  it("opens in the pane body at the end of its tabs", () => {
    const canvasStore = useEpicCanvasStore.getState();
    const tabId = canvasStore.openEpicTab(EPIC_ID, "Task");
    canvasStore.openTileInTab(tabId, tile("first"));
    canvasStore.openTileInTab(tabId, tile("second"));
    const paneId = collectPanes(canvasFor(tabId).root)[0].id;

    expect(placeChat(tabId, paneId, 2, "center")).toBe(true);
    const pane = collectPanes(canvasFor(tabId).root)[0];
    expect(
      pane.tabInstanceIds.map(
        (id) => canvasFor(tabId).tilesByInstanceId[id].id,
      ),
    ).toEqual(["first", "second", CHAT_ID]);
  });

  it("opens at the preview index on a tab strip", () => {
    const canvasStore = useEpicCanvasStore.getState();
    const tabId = canvasStore.openEpicTab(EPIC_ID, "Task");
    for (const id of ["first", "second", "third"]) {
      canvasStore.openTileInTab(tabId, tile(id));
    }
    const paneId = collectPanes(canvasFor(tabId).root)[0].id;
    const target = {
      kind: "artifact-tab-strip-end",
      viewTabId: tabId,
      groupId: paneId,
      index: 1,
    } as const;
    const preview = {
      kind: "artifact-tab-strip",
      groupId: paneId,
      index: 1,
    } as const;
    expect(
      commitResolvedCanvasDrop(
        { source: wrongOwner(chatSource(tabId)), target, preview },
        rawNestedFocus,
      ),
    ).toBe(false);
    expect(
      commitResolvedCanvasDrop(
        {
          source: chatSource(tabId),
          target,
          preview,
        },
        rawNestedFocus,
      ),
    ).toBe(true);
    const pane = collectPanes(canvasFor(tabId).root)[0];
    expect(
      pane.tabInstanceIds.map(
        (id) => canvasFor(tabId).tilesByInstanceId[id].id,
      ),
    ).toEqual(["first", CHAT_ID, "second", "third"]);
  });

  it("opens a new header tab containing the chat", () => {
    const tabId = useEpicCanvasStore.getState().openEpicTab(EPIC_ID, "Task");
    expect(commitHeaderStripDrop(wrongOwner(chatSource(tabId)), 1)).toBeNull();
    const result = commitHeaderStripDrop(chatSource(tabId), 1);
    expect(result).not.toBeNull();
    if (result === null) return;
    expect(chatRefs(result.tabId)).toHaveLength(1);
    expect(chatRefs(result.tabId)[0].name).toBe("Build runner");
  });

  it("moves an already-open chat to the new right pane without duplicating its instance", () => {
    const canvasStore = useEpicCanvasStore.getState();
    const tabId = canvasStore.openEpicTab(EPIC_ID, "Task");
    canvasStore.openTileInTab(tabId, tile("anchor-a"));
    const paneA = collectPanes(canvasFor(tabId).root)[0];
    canvasStore.openTileInTab(tabId, {
      id: CHAT_ID,
      instanceId: "chat-instance-to-move",
      type: "chat",
      name: "Build runner",
      hostId: HOST_ID,
    });
    canvasStore.splitPaneWithNode(tabId, paneA.id, "right", tile("anchor-b"));
    const paneB = collectPanes(canvasFor(tabId).root)[1];

    expect(placeChat(tabId, paneB.id, 1, "right")).toBe(true);
    const placed = canvasFor(tabId);
    expect(chatRefs(tabId)).toHaveLength(1);
    expect(chatRefs(tabId)[0].instanceId).toBe("chat-instance-to-move");
    const newRightPane = collectPanes(placed.root).find((pane) =>
      pane.tabInstanceIds.includes("chat-instance-to-move"),
    );
    expect(newRightPane).toBeDefined();
    expect(newRightPane?.tabInstanceIds).toEqual(["chat-instance-to-move"]);
  });
});
