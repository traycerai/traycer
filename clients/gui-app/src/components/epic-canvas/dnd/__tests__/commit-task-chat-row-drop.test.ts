import { renderHook } from "@testing-library/react";
import { useNoteChatTabReading } from "@/stores/chats/chat-tab-reading";
import { publishMountedSidebarTask } from "./mount-projected-sidebar-task";
import { WHOLE_LIST_MODE } from "@/stores/epics/open-epic/test-support/whole-list-mode";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import {
  cacheCloudChatList,
  cachePublicationTargets,
  signInViewer,
} from "@/lib/chats/__tests__/publication-lookup-fixture";
import { cloudRowOwnedBy } from "@/lib/chats/__tests__/cloud-row-fixtures";
import { queryClient } from "@/lib/query-client";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  commitHeaderStripDrop,
  commitResolvedCanvasDrop,
  resolveOverlayTileForSource,
  sourceToTileRef,
} from "@/components/epic-canvas/dnd/root-dnd-commits";
import type {
  ChatNameJump,
  EpicCanvasDragSourceData,
  EpicCanvasSidebarNodeDragData,
} from "@/components/epic-canvas/dnd/dnd";
import {
  chatTranscriptJumpKey,
  useChatTranscriptJumpStore,
} from "@/stores/chats/chat-transcript-jump-store";
import { isPublishedChatTileRef } from "@/stores/epics/canvas/types";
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
import { openStoreForTest } from "@/stores/epics/open-epic/test-support/open-store-for-test";
import type { ChatProjection } from "@/stores/epics/open-epic/types";
import type { ChatMigrationResult } from "@/stores/epics/open-epic/runtime/chat-migration-slice";
import type { NavigateNestedFocus } from "@/lib/epic-nested-focus-navigation";
import { silentLaneFactories } from "@/stores/epics/open-epic/test-support/lane-session-fixture";

const refusal = vi.hoisted(() => ({ refuses: false }));

vi.mock(
  "@/hooks/chats/use-host-refuses-epic-store",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/hooks/chats/use-host-refuses-epic-store")
    >()),
    readHostRefusesEpicStore: () => refusal.refuses,
  }),
);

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
  chatCreateReadiness: "ready",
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

function chatSource(viewTabId: string): EpicCanvasSidebarNodeDragData {
  return {
    kind: "sidebar-node",
    epicId: EPIC_ID,
    viewTabId,
    hostId: HOST_ID,
    nodeId: CHAT_ID,
    ownerUserId: OWNER_ID,
    chatRow: true,
    rowKind: "bot",
    title: null,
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

/** Traycer cloud lists the chat, with the head of its copy or none. */
function listCloudCopy(headSha256: string | null): void {
  cacheCloudChatList({
    hostId: HOST_ID,
    epicId: EPIC_ID,
    viewerUserId: OWNER_ID,
    chats: [
      {
        ...cloudRowOwnedBy({
          taskId: EPIC_ID,
          chatId: CHAT_ID,
          ownerUserId: OWNER_ID,
          isOwnedByViewer: true,
          ownerHostId: HOST_ID,
        }),
        headSha256,
      },
    ],
  });
  signInViewer(OWNER_ID);
  onTestFinished(() => {
    queryClient.clear();
    useAuthStore.setState(useAuthStore.getInitialState(), true);
  });
}

beforeAll(() => {
  const handle = openStoreForTest({
    epicId: EPIC_ID,
    userId: OWNER_ID,
    factories: silentLaneFactories(),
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
  refusal.refuses = false;
  useChatTranscriptJumpStore.setState({ requestsByChatId: {} });
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  openTaskSession().store.setState((state) => ({
    snapshotLoaded: true,
    artifactRecordMode: WHOLE_LIST_MODE,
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

  it("drops the copy under the chat's second id, beside another owner's tab", () => {
    signInViewer(OWNER_ID);
    cachePublicationTargets({
      hostId: HOST_ID,
      epicId: EPIC_ID,
      chatIds: [CHAT_ID],
      viewerUserId: OWNER_ID,
      redirected: [
        { chatId: CHAT_ID, publicationChatId: `${CHAT_ID}-carried-on` },
      ],
    });
    onTestFinished(() => {
      queryClient.clear();
      useAuthStore.setState(useAuthStore.getInitialState(), true);
    });
    const canvasStore = useEpicCanvasStore.getState();
    const tabId = canvasStore.openEpicTab(EPIC_ID, "Task");
    canvasStore.openTileInTab(tabId, {
      id: CHAT_ID,
      instanceId: "their-tab",
      type: "chat",
      name: "Build runner",
      hostId: HOST_ID,
      ownerUserId: "different-owner",
    });
    const pane = paneAt(tabId, 0);

    expect(
      commitResolvedCanvasDrop(
        {
          source: chatSource(tabId),
          target: {
            kind: "artifact-tab-group-body",
            viewTabId: tabId,
            groupId: pane.id,
            tabCount: 1,
          },
          preview: {
            kind: "artifact-tab-group-body",
            groupId: pane.id,
            position: "center",
          },
        },
        rawNestedFocus,
      ),
    ).toBe(true);

    expect(
      paneAt(tabId, 0).tabInstanceIds.map((id) => tileForInstance(tabId, id)),
    ).toMatchObject([
      { instanceId: "their-tab", type: "chat" },
      {
        type: "published-chat",
        chatId: `${CHAT_ID}-carried-on`,
        ownerUserId: OWNER_ID,
        ownerHostId: HOST_ID,
      },
    ]);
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

  it("places the chat's copy where its row is dropped, and leaves another owner's tab of the same address", () => {
    const canvasStore = useEpicCanvasStore.getState();
    const tabId = canvasStore.openEpicTab(EPIC_ID, "Task");
    canvasStore.openTileInTab(tabId, tile("anchor"));
    const theirs: EpicCanvasTileRef = {
      id: CHAT_ID,
      instanceId: "their-tab",
      type: "chat",
      name: "Other owner's Build runner",
      hostId: HOST_ID,
      ownerUserId: "other-owner",
    };
    canvasStore.openTileInTab(tabId, theirs);
    const original = paneAt(tabId, 0);

    expect(placeChat(tabId, original.id, 2, "right")).toBe(true);

    expect(paneAt(tabId, 0).id).toBe(original.id);
    expect(paneAt(tabId, 0).tabInstanceIds).toEqual(original.tabInstanceIds);
    expect(tileForInstance(tabId, theirs.instanceId)).toEqual(theirs);
    expect(
      paneAt(tabId, 1).tabInstanceIds.map((id) => tileForInstance(tabId, id)),
    ).toMatchObject([
      {
        type: "published-chat",
        chatId: CHAT_ID,
        ownerUserId: OWNER_ID,
        ownerHostId: HOST_ID,
        hostId: openTaskSession().hostId,
      },
    ]);
  });

  it("closes the chat's open copy when its open live tab is dropped", () => {
    const canvasStore = useEpicCanvasStore.getState();
    const tabId = canvasStore.openEpicTab(EPIC_ID, "Task");
    const live: EpicCanvasTileRef = {
      id: CHAT_ID,
      instanceId: "live-tab",
      type: "chat",
      name: CHAT.title,
      hostId: HOST_ID,
      ownerUserId: OWNER_ID,
    };
    canvasStore.openTileInTab(tabId, tile("anchor"));
    canvasStore.openTileInTab(
      tabId,
      makePublishedChatTileRef({
        taskId: EPIC_ID,
        chatId: CHAT_ID,
        ownerUserId: OWNER_ID,
        ownerHostId: HOST_ID,
        name: CHAT.title,
        hostId: openTaskSession().hostId,
      }),
    );
    canvasStore.openTileInTab(tabId, live);

    expect(placeChat(tabId, paneAt(tabId, 0).id, 3, "right")).toBe(true);

    expect(
      collectPanes(canvasFor(tabId).root).map((pane) =>
        pane.tabInstanceIds.map((id) => tileForInstance(tabId, id)),
      ),
    ).toEqual([[tile("anchor")], [live]]);
  });

  it("puts the published copy in the place of a dropped live tab that shows only the refusal", () => {
    refusal.refuses = true;
    listCloudCopy("a".repeat(64));
    const canvasStore = useEpicCanvasStore.getState();
    const tabId = canvasStore.openEpicTab(EPIC_ID, "Task");
    canvasStore.openTileInTab(tabId, tile("anchor"));
    canvasStore.openTileInTab(tabId, {
      id: CHAT_ID,
      instanceId: "refused-tab",
      type: "chat",
      name: CHAT.title,
      hostId: HOST_ID,
      ownerUserId: OWNER_ID,
    });
    renderHook(() => useNoteChatTabReading("refused-tab", "unreadable"));

    expect(placeChat(tabId, paneAt(tabId, 0).id, 2, "right")).toBe(true);

    expect(
      collectPanes(canvasFor(tabId).root).map((pane) =>
        pane.tabInstanceIds.map((id) => tileForInstance(tabId, id)),
      ),
    ).toMatchObject([
      [{ id: "anchor" }],
      [{ type: "published-chat", chatId: CHAT_ID, ownerHostId: HOST_ID }],
    ]);
  });

  it.each([
    { names: "its owner", ownerUserId: OWNER_ID, beside: true },
    { names: "no owner", ownerUserId: null, beside: true },
    { names: "its owner", ownerUserId: OWNER_ID, beside: false },
    { names: "no owner", ownerUserId: null, beside: false },
  ])(
    "places what a sidebar chat row naming $names drags, with another owner's tab open: $beside",
    ({ ownerUserId, beside }) => {
      const canvasStore = useEpicCanvasStore.getState();
      const tabId = canvasStore.openEpicTab(EPIC_ID, "Task");
      publishMountedSidebarTask(EPIC_ID, tabId);
      const theirs: EpicCanvasTileRef = {
        id: CHAT_ID,
        instanceId: "their-tab",
        type: "chat",
        name: "Other owner's Build runner",
        hostId: HOST_ID,
        ownerUserId: "other-owner",
      };
      if (beside) canvasStore.openTileInTab(tabId, theirs);
      canvasStore.openTileInTab(tabId, tile("anchor"));
      const original = paneAt(tabId, 0);

      expect(
        commitResolvedCanvasDrop(
          {
            source: {
              ...chatSource(tabId),
              chatRow: false,
              rowKind: null,
              ownerUserId,
            },
            target: {
              kind: "artifact-tab-group-body",
              viewTabId: tabId,
              groupId: original.id,
              tabCount: original.tabInstanceIds.length,
            },
            preview: {
              kind: "artifact-tab-group-body",
              groupId: original.id,
              position: "right",
            },
          },
          rawNestedFocus,
        ),
      ).toBe(true);

      expect(paneAt(tabId, 0)).toEqual(original);
      const placed = paneAt(tabId, 1).tabInstanceIds.map((id) =>
        tileForInstance(tabId, id),
      );
      expect(placed).toMatchObject([
        beside
          ? {
              type: "published-chat",
              chatId: CHAT_ID,
              ownerUserId: OWNER_ID,
              ownerHostId: HOST_ID,
              hostId: openTaskSession().hostId,
            }
          : { type: "chat", id: CHAT_ID, hostId: HOST_ID },
      ]);
      if (beside) {
        expect(tileForInstance(tabId, theirs.instanceId)).toEqual(theirs);
      }
    },
  );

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
    rowKind: null,
    title: null,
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
    const canvasStore = useEpicCanvasStore.getState();
    const tabId = canvasStore.openEpicTab(EPIC_ID, "Task");
    publishMountedSidebarTask(EPIC_ID, tabId);
    expect(
      resolveOverlayTileForSource({ ...source, viewTabId: tabId }),
    ).toMatchObject({
      id: ARTIFACT_ID,
      type: "spec",
      name: "Projected spec",
      hostId: HOST_ID,
    });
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

const AT_A_MESSAGE: ChatNameJump = { kind: "message", messageId: "m-1" };

/** A chat dragged by its name: no row of the task panel. */
function nameSource(
  viewTabId: string,
  nodeId: string,
  jump: ChatNameJump | undefined,
): EpicCanvasDragSourceData {
  return {
    kind: "sidebar-node",
    epicId: EPIC_ID,
    viewTabId,
    hostId: HOST_ID,
    nodeId,
    ownerUserId: OWNER_ID,
    chatRow: true,
    rowKind: null,
    title: null,
    mentionOnly: false,
    jump,
  };
}

/** Adds chats to the task, or replaces those it holds. */
function holdChats(chats: ReadonlyArray<ChatProjection>): void {
  openTaskSession().store.setState((state) => ({
    chats: {
      ...state.chats,
      byId: {
        ...state.chats.byId,
        ...Object.fromEntries(chats.map((chat) => [chat.id, chat])),
      },
      allIds: [
        ...new Set([...state.chats.allIds, ...chats.map((chat) => chat.id)]),
      ],
    },
  }));
}

const UNTITLED_BOT: ChatProjection = { ...CHAT, title: "" };
const UNTITLED_THREAD: ChatProjection = {
  ...CHAT,
  id: "thread-runner",
  title: "",
  chatKind: "thread",
  threadOf: CHAT_ID,
};
const UNTITLED_AGENT: ChatProjection = {
  ...CHAT,
  id: "agent-runner",
  title: "",
  chatKind: "agent",
  parentId: CHAT_ID,
};

/** The jump waiting for a tile of the chat, if any. */
function jumpFor(chatId: string) {
  return useChatTranscriptJumpStore.getState().requestsByChatId[
    chatTranscriptJumpKey(HOST_ID, chatId)
  ];
}

const DROP_PLACES = ["the canvas", "the header strip"] as const;

/** Drops `source` beside a tile of `tabId`, or on the header strip. */
function dropOn(
  place: (typeof DROP_PLACES)[number],
  tabId: string,
  source: EpicCanvasDragSourceData,
): {
  readonly opened: boolean;
  readonly refs: ReadonlyArray<EpicCanvasTileRef>;
} {
  if (place === "the header strip") {
    const result = commitHeaderStripDrop(source, 1);
    return {
      opened: result !== null,
      refs: result === null ? [] : tilesOf(result.tabId),
    };
  }
  const paneId = paneAt(tabId, 0).id;
  const opened = commitResolvedCanvasDrop(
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
  return {
    opened,
    refs: tilesOf(tabId).filter((ref) => ref.id !== "anchor"),
  };
}

function tilesOf(tabId: string): ReadonlyArray<EpicCanvasTileRef> {
  return Object.values(canvasFor(tabId).tilesByInstanceId).filter(
    (ref): ref is EpicCanvasTileRef => ref !== undefined,
  );
}

function openTabWithAnchor(): string {
  const canvasStore = useEpicCanvasStore.getState();
  const tabId = canvasStore.openEpicTab(EPIC_ID, "Task");
  canvasStore.openTileInTab(tabId, tile("anchor"));
  return tabId;
}

describe.each(DROP_PLACES)("dropping a chat's name on %s", (place) => {
  it.each([
    { role: "bot", chat: UNTITLED_BOT, name: "New bot" },
    { role: "thread", chat: UNTITLED_THREAD, name: "New thread" },
    { role: "worker", chat: UNTITLED_AGENT, name: "Untitled worker" },
  ])("opens a $role, named as a click names it", ({ chat, name }) => {
    holdChats([UNTITLED_BOT, chat]);
    const tabId = openTabWithAnchor();

    const drop = dropOn(place, tabId, nameSource(tabId, chat.id, undefined));

    expect(drop.opened).toBe(true);
    expect(drop.refs).toMatchObject([{ id: chat.id, type: "chat", name }]);
  });

  it.each(INELIGIBLE_CHAT_CHANGES)(
    "follows a click for a bot that is %s by the drop",
    (_description, change) => {
      const tabId = openTabWithAnchor();
      changeChatForGesture(change);

      const drop = dropOn(place, tabId, nameSource(tabId, CHAT_ID, undefined));

      // Only a chat being moved cannot be opened by a click: a task panel row
      // of the same bot is refused for every one of these.
      expect(drop.opened).toBe(change !== "pending-move");
    },
  );

  it("opens nothing, and goes nowhere, for a chat gone by the drop", () => {
    const tabId = openTabWithAnchor();

    const drop = dropOn(
      place,
      tabId,
      nameSource(tabId, "gone-chat", AT_A_MESSAGE),
    );

    expect(drop).toEqual({ opened: false, refs: [] });
    expect(useChatTranscriptJumpStore.getState().requestsByChatId).toEqual({});
  });

  it("opens the published copy when the chat's computer refuses the task's store", () => {
    refusal.refuses = true;
    const tabId = openTabWithAnchor();

    const drop = dropOn(place, tabId, nameSource(tabId, CHAT_ID, undefined));

    expect(drop.refs).toHaveLength(1);
    expect(drop.refs.every(isPublishedChatTileRef)).toBe(true);
  });

  it("opens the live tab when its computer refuses the task's data and Traycer cloud has no copy", () => {
    refusal.refuses = true;
    listCloudCopy(null);
    const tabId = openTabWithAnchor();

    const drop = dropOn(place, tabId, nameSource(tabId, CHAT_ID, undefined));

    expect(drop.refs).toEqual([
      expect.objectContaining({ type: "chat", id: CHAT_ID, hostId: HOST_ID }),
    ]);
  });

  it("goes to the message a click on the name goes to, in the tile it opened", () => {
    const tabId = openTabWithAnchor();

    const drop = dropOn(place, tabId, nameSource(tabId, CHAT_ID, AT_A_MESSAGE));

    expect(jumpFor(CHAT_ID)).toMatchObject({
      target: AT_A_MESSAGE,
      tileInstanceId: drop.refs[0].instanceId,
    });
  });

  it("asks for no message in the published copy, which takes no jump", () => {
    refusal.refuses = true;
    const tabId = openTabWithAnchor();

    const drop = dropOn(place, tabId, nameSource(tabId, CHAT_ID, AT_A_MESSAGE));

    expect(drop.refs.every(isPublishedChatTileRef)).toBe(true);
    expect(useChatTranscriptJumpStore.getState().requestsByChatId).toEqual({});
  });

  it("asks for no place when the name's click goes to none", () => {
    const tabId = openTabWithAnchor();

    const drop = dropOn(place, tabId, nameSource(tabId, CHAT_ID, undefined));

    expect(drop.opened).toBe(true);
    expect(useChatTranscriptJumpStore.getState().requestsByChatId).toEqual({});
  });

  it("goes nowhere when a chat being moved refuses the drop", () => {
    const tabId = openTabWithAnchor();
    changeChatForGesture("pending-move");

    dropOn(place, tabId, nameSource(tabId, CHAT_ID, AT_A_MESSAGE));

    expect(useChatTranscriptJumpStore.getState().requestsByChatId).toEqual({});
  });
});

it("parks the jump for the new header tab alone when the chat is open in another", () => {
  const holdingTabId = openTabWithAnchor();
  useEpicCanvasStore.getState().openTileInTab(holdingTabId, {
    id: CHAT_ID,
    instanceId: "instance-already-open",
    type: "chat",
    name: CHAT.title,
    hostId: HOST_ID,
  });
  const [alreadyOpen] = tilesOf(holdingTabId).filter(
    (ref) => ref.id === CHAT_ID,
  );

  const drop = dropOn(
    "the header strip",
    holdingTabId,
    nameSource(holdingTabId, CHAT_ID, AT_A_MESSAGE),
  );

  const opened = drop.refs[0].instanceId;
  expect(opened).not.toBe(alreadyOpen.instanceId);
  expect(jumpFor(CHAT_ID)?.tileInstanceId).toBe(opened);
});

it("asks for no place when the pane a chat's name is dropped on has closed", () => {
  const tabId = openTabWithAnchor();

  commitResolvedCanvasDrop(
    {
      source: nameSource(tabId, CHAT_ID, AT_A_MESSAGE),
      target: {
        kind: "artifact-tab-group-body",
        viewTabId: tabId,
        groupId: "closed-pane",
        tabCount: 1,
      },
      preview: {
        kind: "artifact-tab-group-body",
        groupId: "closed-pane",
        position: "right",
      },
    },
    rawNestedFocus,
  );

  expect(tilesOf(tabId).map((ref) => ref.id)).toEqual(["anchor"]);
  expect(useChatTranscriptJumpStore.getState().requestsByChatId).toEqual({});
});
