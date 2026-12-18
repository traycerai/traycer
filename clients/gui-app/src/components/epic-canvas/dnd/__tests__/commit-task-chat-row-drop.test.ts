import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  commitHeaderStripDrop,
  commitResolvedCanvasDrop,
  resolveOverlayTileForSource,
  sourceToTileRef,
} from "@/components/epic-canvas/dnd/root-dnd-commits";
import type { EpicCanvasDragSourceData } from "@/components/epic-canvas/dnd/dnd";
import {
  __getOpenEpicRegistryForTests,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { collectCanvasWideRetainedChatMembership } from "@/components/epic-canvas/surface-host/tile-surface-membership";
import { collectPanes } from "@/stores/epics/canvas/tile-tree";
import { makePublishedChatTileRef } from "@/stores/epics/canvas/tile-schema/published-chat-tile";
import type {
  EpicCanvasTileRef,
  EpicNodeRef,
} from "@/stores/epics/canvas/types";
import type { EpicStreamClientFactory } from "@/stores/epics/open-epic/store";
import { openStoreForTest } from "@/stores/epics/open-epic/test-support/open-store-for-test";
import type { ChatProjection } from "@/stores/epics/open-epic/types";
import type { ChatMigrationResult } from "@/stores/epics/open-epic/runtime/chat-migration-slice";
import type { NavigateNestedFocus } from "@/lib/epic-nested-focus-navigation";

const EPIC_ID = "epic-chat-row-drop";
const HOST_ID = "host-h";
const OWNER_ID = "owner-u";
const CHAT_ID = "bot-runner";
const rawNestedFocus: NavigateNestedFocus = (_epicId, _tabId, prepare) =>
  prepare();

const SET_ASIDE_RESULT: ChatMigrationResult = {
  runId: 1,
  quiet: false,
  outcome: "done",
  reason: null,
  kindlessAreUpdating: false,
  exemptChatIds: [],
  uncheckedChatIds: [],
  setAsideChatIds: [{ ownerUserId: OWNER_ID, chatId: CHAT_ID }],
  counts: { labelled: 0, unchecked: 0, setAside: 1, waiting: 0 },
};

const INELIGIBLE_CHAT_CHANGES: ReadonlyArray<
  readonly [string, "archived" | "pending-move" | "set-aside" | "not-listed"]
> = [
  ["archived", "archived"],
  ["pending move", "pending-move"],
  ["set aside", "set-aside"],
  ["no longer listed as a bot", "not-listed"],
];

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
  threadOf: undefined,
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

function tile(id: string): EpicNodeRef {
  return {
    id,
    instanceId: `instance-${id}`,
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

function chatRefs(tabId: string): ReadonlyArray<EpicCanvasTileRef> {
  return Object.values(canvasFor(tabId).tilesByInstanceId).filter(
    (ref): ref is EpicCanvasTileRef =>
      ref !== undefined && ref.type === "chat" && ref.id === CHAT_ID,
  );
}

function paneAt(tabId: string, index: number) {
  const pane = collectPanes(canvasFor(tabId).root).at(index);
  if (pane === undefined) throw new Error(`pane ${index} missing for ${tabId}`);
  return pane;
}

function tileForInstance(tabId: string, instanceId: string): EpicCanvasTileRef {
  const ref = canvasFor(tabId).tilesByInstanceId[instanceId];
  if (ref === undefined)
    throw new Error(`tile ${instanceId} missing for ${tabId}`);
  return ref;
}

function firstChatRef(tabId: string): EpicCanvasTileRef {
  const ref = chatRefs(tabId).at(0);
  if (ref === undefined) throw new Error(`chat ref missing for ${tabId}`);
  return ref;
}

function expectUniqueInstanceIdsAcrossCanvases(): void {
  const canvases = Object.values(useEpicCanvasStore.getState().canvasByTabId);
  const refs = canvases.flatMap((canvas) =>
    canvas === undefined
      ? []
      : Object.values(canvas.tilesByInstanceId).filter(
          (ref): ref is EpicCanvasTileRef => ref !== undefined,
        ),
  );
  const instanceIds = refs.map((ref) => ref.instanceId);
  expect(new Set(instanceIds).size).toBe(instanceIds.length);
}

function openTaskSession() {
  const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
  if (handle === null) throw new Error("task session is not open");
  return handle;
}

function changeChatForGesture(
  change: "archived" | "pending-move" | "set-aside" | "not-listed",
): void {
  const handle = openTaskSession();
  let chat = CHAT;
  if (change === "archived") {
    chat = { ...CHAT, archivedAt: 1 };
  } else if (change === "pending-move") {
    chat = { ...CHAT, pendingMove: true };
  } else if (change === "not-listed") {
    chat = { ...CHAT, chatKind: "agent" };
  }
  handle.store.setState((state) => ({
    chats: {
      ...state.chats,
      byId: {
        ...state.chats.byId,
        [CHAT_ID]: chat,
      },
    },
    chatMigration:
      change === "set-aside"
        ? { ...state.chatMigration, result: SET_ASIDE_RESULT }
        : state.chatMigration,
  }));
}

function canvasStoreSnapshot() {
  const { activeTabId, canvasByTabId, openTabOrder, tabsById } =
    useEpicCanvasStore.getState();
  return { activeTabId, canvasByTabId, openTabOrder, tabsById };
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
  openTaskSession().store.setState((state) => ({
    chats: { ...state.chats, byId: { ...state.chats.byId, [CHAT_ID]: CHAT } },
    chatMigration: { ...state.chatMigration, result: null },
  }));
});

describe("committing a task chat row onto the canvas", () => {
  it("splits right and places the chat in the new pane", () => {
    const canvasStore = useEpicCanvasStore.getState();
    const tabId = canvasStore.openEpicTab(EPIC_ID, "Task");
    canvasStore.openTileInTab(tabId, tile("anchor"));
    const paneId = paneAt(tabId, 0).id;

    expect(placeChat(tabId, paneId, 1, "right")).toBe(true);
    const panes = collectPanes(canvasFor(tabId).root);
    expect(panes).toHaveLength(2);
    expect(
      paneAt(tabId, 1).tabInstanceIds.map(
        (id) => tileForInstance(tabId, id).name,
      ),
    ).toEqual(["Build runner"]);
  });

  it("opens in the pane body at the end of its tabs", () => {
    const canvasStore = useEpicCanvasStore.getState();
    const tabId = canvasStore.openEpicTab(EPIC_ID, "Task");
    canvasStore.openTileInTab(tabId, tile("first"));
    canvasStore.openTileInTab(tabId, tile("second"));
    const paneId = paneAt(tabId, 0).id;

    expect(placeChat(tabId, paneId, 2, "center")).toBe(true);
    const pane = paneAt(tabId, 0);
    expect(
      pane.tabInstanceIds.map((id) => tileForInstance(tabId, id).id),
    ).toEqual(["first", "second", CHAT_ID]);
  });

  it("opens at the preview index on a tab strip", () => {
    const canvasStore = useEpicCanvasStore.getState();
    const tabId = canvasStore.openEpicTab(EPIC_ID, "Task");
    for (const id of ["first", "second", "third"]) {
      canvasStore.openTileInTab(tabId, tile(id));
    }
    const paneId = paneAt(tabId, 0).id;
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
    const pane = paneAt(tabId, 0);
    expect(
      pane.tabInstanceIds.map((id) => tileForInstance(tabId, id).id),
    ).toEqual(["first", CHAT_ID, "second", "third"]);
  });

  it("opens a fresh header copy without sharing or closing the source tab", () => {
    const canvasStore = useEpicCanvasStore.getState();
    const tabId = canvasStore.openEpicTab(EPIC_ID, "Task");
    const otherTabId = canvasStore.openEpicTab("other-epic", "Other");
    canvasStore.openTileInTab(tabId, {
      id: CHAT_ID,
      instanceId: "source-chat-instance",
      type: "chat",
      name: "Build runner",
      hostId: HOST_ID,
      ownerUserId: OWNER_ID,
    });
    expect(commitHeaderStripDrop(wrongOwner(chatSource(tabId)), 1)).toBeNull();
    const result = commitHeaderStripDrop(chatSource(tabId), 1);
    expect(result).not.toBeNull();
    if (result === null) return;
    const state = useEpicCanvasStore.getState();
    expect(state.openTabOrder).toEqual([tabId, result.tabId, otherTabId]);
    expect(state.activeTabId).toBe(result.tabId);
    expect(Object.keys(canvasFor(result.tabId).tilesByInstanceId)).toHaveLength(
      1,
    );
    expect(chatRefs(result.tabId)).toHaveLength(1);
    const openedRef = firstChatRef(result.tabId);
    expect(openedRef.name).toBe("Build runner");
    expect(openedRef.instanceId).not.toBe("source-chat-instance");
    expect(firstChatRef(tabId).instanceId).toBe("source-chat-instance");
    expectUniqueInstanceIdsAcrossCanvases();

    const membership = collectCanvasWideRetainedChatMembership(
      state.canvasByTabId,
    );
    expect(membership.get("source-chat-instance")).toBe(tabId);

    useEpicCanvasStore.getState().closeTab(result.tabId);
    expect(firstChatRef(tabId).instanceId).toBe("source-chat-instance");
    const membershipAfterClose = collectCanvasWideRetainedChatMembership(
      useEpicCanvasStore.getState().canvasByTabId,
    );
    expect(membershipAfterClose.get("source-chat-instance")).toBe(tabId);
    const otherCanvasesWithSourceInstance = Object.entries(
      useEpicCanvasStore.getState().canvasByTabId,
    ).flatMap(([canvasTabId, canvas]) =>
      canvasTabId !== tabId &&
      canvas?.tilesByInstanceId["source-chat-instance"] !== undefined
        ? [canvasTabId]
        : [],
    );
    expect(otherCanvasesWithSourceInstance).toEqual([]);
  });

  it("moves an already-open chat to the new right pane without duplicating its instance", () => {
    const canvasStore = useEpicCanvasStore.getState();
    const tabId = canvasStore.openEpicTab(EPIC_ID, "Task");
    canvasStore.openTileInTab(tabId, tile("anchor-a"));
    const paneA = paneAt(tabId, 0);
    canvasStore.openTileInTab(tabId, {
      id: CHAT_ID,
      instanceId: "chat-instance-to-move",
      type: "chat",
      name: "Build runner",
      hostId: HOST_ID,
    });
    canvasStore.splitPaneWithNode(tabId, paneA.id, "right", tile("anchor-b"));
    const paneB = paneAt(tabId, 1);

    expect(placeChat(tabId, paneB.id, 1, "right")).toBe(true);
    const placed = canvasFor(tabId);
    expect(chatRefs(tabId)).toHaveLength(1);
    expect(firstChatRef(tabId).instanceId).toBe("chat-instance-to-move");
    const newRightPane = collectPanes(placed.root).find((pane) =>
      pane.tabInstanceIds.includes("chat-instance-to-move"),
    );
    expect(newRightPane).toBeDefined();
    expect(newRightPane?.tabInstanceIds).toEqual(["chat-instance-to-move"]);
  });

  it("opens a fresh copy in the dragged view when the active view owns the open chat", () => {
    const canvasStore = useEpicCanvasStore.getState();
    const draggedViewTabId = canvasStore.openEpicTab(EPIC_ID, "Task A");
    canvasStore.openTileInTab(draggedViewTabId, tile("anchor-a"));
    const activeViewTabId = canvasStore.openEpicTab(EPIC_ID, "Task B");
    canvasStore.openTileInTab(activeViewTabId, {
      id: CHAT_ID,
      instanceId: "other-view-chat-instance",
      type: "chat",
      name: "Build runner",
      hostId: HOST_ID,
      ownerUserId: OWNER_ID,
    });
    const otherViewPaneBefore = paneAt(activeViewTabId, 0);
    expect(useEpicCanvasStore.getState().activeTabId).toBe(activeViewTabId);

    expect(
      placeChat(draggedViewTabId, paneAt(draggedViewTabId, 0).id, 1, "right"),
    ).toBe(true);

    const openedInDraggedView = firstChatRef(draggedViewTabId);
    expect(openedInDraggedView.instanceId).not.toBe("other-view-chat-instance");
    expect(firstChatRef(activeViewTabId).instanceId).toBe(
      "other-view-chat-instance",
    );
    expect(paneAt(activeViewTabId, 0)).toEqual(otherViewPaneBefore);
    expect(chatRefs(draggedViewTabId)).toHaveLength(1);
    expect(chatRefs(activeViewTabId)).toHaveLength(1);
    expectUniqueInstanceIdsAcrossCanvases();
  });

  it("does not move a same-id published tile owned by another user", () => {
    const canvasStore = useEpicCanvasStore.getState();
    const tabId = canvasStore.openEpicTab(EPIC_ID, "Task");
    const foreignPublishedChat = makePublishedChatTileRef({
      taskId: EPIC_ID,
      chatId: CHAT_ID,
      ownerUserId: "other-owner",
      ownerHostId: HOST_ID,
      name: "Other owner's Build runner",
      hostId: HOST_ID,
    });
    canvasStore.openTileInTab(tabId, foreignPublishedChat);
    const originalPane = paneAt(tabId, 0);

    expect(placeChat(tabId, originalPane.id, 1, "right")).toBe(true);

    expect(paneAt(tabId, 0).tabInstanceIds).toContain(
      foreignPublishedChat.instanceId,
    );
    expect(tileForInstance(tabId, foreignPublishedChat.instanceId)).toEqual(
      foreignPublishedChat,
    );
    expect(chatRefs(tabId)).toHaveLength(1);
    expect(firstChatRef(tabId).instanceId).not.toBe(
      foreignPublishedChat.instanceId,
    );
  });

  it.each(INELIGIBLE_CHAT_CHANGES)(
    "leaves the canvas unchanged when the chat becomes %s during the gesture",
    (_description, change) => {
      const canvasStore = useEpicCanvasStore.getState();
      const tabId = canvasStore.openEpicTab(EPIC_ID, "Task");
      canvasStore.openTileInTab(tabId, tile("anchor"));
      const source = chatSource(tabId);
      expect(sourceToTileRef(source)).not.toBeNull();
      changeChatForGesture(change);
      if (change === "archived") {
        expect(sourceToTileRef(source)).not.toBeNull();
      }

      const paneId = paneAt(tabId, 0).id;
      const before = canvasStoreSnapshot();
      const splitResult = commitResolvedCanvasDrop(
        {
          source,
          target: {
            kind: "artifact-tab-group-body",
            viewTabId: tabId,
            groupId: paneId,
            tabCount: 1,
          },
          preview: {
            kind: "artifact-tab-group-body",
            groupId: paneId,
            position: "right",
          },
        },
        rawNestedFocus,
      );
      const afterSplit = canvasStoreSnapshot();
      const beforeHeaderDrop = canvasStoreSnapshot();
      const headerResult = commitHeaderStripDrop(source, 1);
      const afterHeaderDrop = canvasStoreSnapshot();
      expect({
        splitResult,
        afterSplit,
        headerResult,
        afterHeaderDrop,
      }).toEqual({
        splitResult: false,
        afterSplit: before,
        headerResult: null,
        afterHeaderDrop: beforeHeaderDrop,
      });
      expect(beforeHeaderDrop).toEqual(before);
    },
  );
});

describe("an artifact row dragged on a task with no index session", () => {
  const ARTIFACT_ID = "projected-spec";
  const source: EpicCanvasDragSourceData = {
    kind: "sidebar-node",
    epicId: EPIC_ID,
    viewTabId: "tab-projected-artifact",
    hostId: HOST_ID,
    nodeId: ARTIFACT_ID,
    ownerUserId: null,
    chatRow: false,
    mentionOnly: false,
  };

  beforeEach(() => {
    openTaskSession().store.setState((state) => ({
      artifacts: {
        byId: {
          ...state.artifacts.byId,
          [ARTIFACT_ID]: {
            id: ARTIFACT_ID,
            kind: "spec",
            title: "Projected spec",
            folderName: ARTIFACT_ID,
            parentId: null,
            artifactRoomId: null,
            createdAt: 1,
            updatedAt: 1,
            status: null,
            createdManually: false,
          },
        },
        allIds: [...state.artifacts.allIds, ARTIFACT_ID],
      },
    }));
  });

  it("resolves its overlay chip from the projected row, with the drag's host, and opens its tile on a canvas drop", () => {
    expect(resolveOverlayTileForSource(source)).toMatchObject({
      id: ARTIFACT_ID,
      type: "spec",
      name: "Projected spec",
      hostId: HOST_ID,
    });
    const canvasStore = useEpicCanvasStore.getState();
    const tabId = canvasStore.openEpicTab(EPIC_ID, "Task");
    canvasStore.openTileInTab(tabId, tile("anchor"));
    const paneId = paneAt(tabId, 0).id;

    expect(
      commitResolvedCanvasDrop(
        {
          source: { ...source, viewTabId: tabId },
          target: {
            kind: "artifact-tab-group-body",
            viewTabId: tabId,
            groupId: paneId,
            tabCount: 1,
          },
          preview: {
            kind: "artifact-tab-group-body",
            groupId: paneId,
            position: "center",
          },
        },
        rawNestedFocus,
      ),
    ).toBe(true);
    expect(
      paneAt(tabId, 0).tabInstanceIds.map((id) => {
        const ref = tileForInstance(tabId, id);
        return [ref.id, ref.hostId];
      }),
    ).toEqual([
      ["anchor", HOST_ID],
      [ARTIFACT_ID, HOST_ID],
    ]);
  });
});
