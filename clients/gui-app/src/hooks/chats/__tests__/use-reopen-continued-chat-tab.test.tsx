import { renderHook } from "@testing-library/react";
import type { ListCloudChatsResponseV16 } from "@traycer/protocol/host/epic/cloud-chat-kind";
import type { ReactNode } from "react";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import {
  chatProjection,
  coolAllEpics,
  warmEpicAtHost,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { useReopenContinuedChatTab } from "@/hooks/chats/use-continued-chat";
import { showChatTabAs } from "@/lib/canvas/tile-open/__tests__/chat-tab-shown-as";
import { cloudRowOwnedBy } from "@/lib/chats/__tests__/cloud-row-fixtures";
import {
  cloudChatListQueryKey,
  cloudChatViewerIdSnapshot,
} from "@/lib/chats/cloud-chat-list-cache";
import {
  recordHostOlderThanDataRefusal,
  resetHostOlderThanDataRefusalsForTests,
} from "@/lib/chats/host-older-than-data-refusals";
import { queryClient } from "@/lib/query-client";
import {
  EpicSessionContext,
  getOpenEpicRegistry,
} from "@/lib/registries/epic-session-registry";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useNoteChatTabReading } from "@/stores/chats/chat-tab-reading";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { makePublishedChatTileRef } from "@/stores/epics/canvas/tile-schema/published-chat-tile";
import { collectPanes } from "@/stores/epics/canvas/tile-tree";
import type { EpicCanvasTileRef } from "@/stores/epics/canvas/types";

/** The cloud id the chat `FIRST` carried on under. */
const SECOND = "bcb127befecbadb420f4a35ccf6f9985";
const FIRST = "chat-continued";
const TASK_ID = "task-reopen-continued";
const HOST_ID = "chat-host";
const OWNER = "owner-a";
const OTHER_OWNER = "owner-b";

vi.mock("@/hooks/epic/use-epic-session-host-client", () => ({
  useEpicSessionHostClient: () => null,
}));
vi.mock("@/hooks/host/use-host-query", () => ({
  useHostQuery: () => ({
    data: {
      redirected: [{ chatId: FIRST, publicationChatId: SECOND }],
    },
    isPending: false,
    isEnabled: true,
  }),
}));

/** The published tab of `OWNER`'s chat, opened under its second id. */
const COPY = makePublishedChatTileRef({
  taskId: TASK_ID,
  chatId: SECOND,
  ownerUserId: OWNER,
  ownerHostId: HOST_ID,
  name: "Carried on",
  hostId: HOST_ID,
});
/** A live tab of the same chat under its second id. */
const UNNAMED_UNDER_SECOND: EpicCanvasTileRef = {
  id: SECOND,
  instanceId: "inst-second",
  type: "chat",
  name: "Carried on",
  hostId: HOST_ID,
};
const LIVE_UNDER_SECOND: EpicCanvasTileRef = {
  ...UNNAMED_UNDER_SECOND,
  ownerUserId: OWNER,
};
const THEIR_TAB: EpicCanvasTileRef = {
  id: FIRST,
  instanceId: "inst-theirs",
  type: "chat",
  name: "Their tab",
  hostId: HOST_ID,
  ownerUserId: OTHER_OWNER,
};
const FRONT_TAB: EpicCanvasTileRef = {
  id: "chat-front",
  instanceId: "inst-front",
  type: "chat",
  name: "In front",
  hostId: HOST_ID,
};

beforeEach(() => {
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  useAuthStore.setState({
    status: "signed-in",
    contextMetadata: { userId: OWNER, username: "Owner" },
  });
});

afterEach(() => {
  useAuthStore.setState(useAuthStore.getInitialState(), true);
  coolAllEpics();
  resetHostOlderThanDataRefusalsForTests();
  queryClient.clear();
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
});

function canvasOf(tabId: string) {
  const canvas = useEpicCanvasStore.getState().canvasByTabId[tabId];
  if (canvas === undefined) throw new Error("expected the task's canvas");
  return canvas;
}

/** Every pane as its tabs' instances, in order, and the one in front. */
function layoutOf(tabId: string) {
  return collectPanes(canvasOf(tabId).root).map((pane) => ({
    paneId: pane.id,
    tabs: pane.tabInstanceIds,
    front: pane.activeTabId,
  }));
}

function paneHolding(tabId: string, instanceId: string) {
  const pane = collectPanes(canvasOf(tabId).root).find((candidate) =>
    candidate.tabInstanceIds.includes(instanceId),
  );
  if (pane === undefined) throw new Error(`no pane holds ${instanceId}`);
  return pane;
}

function tilesOf(tabId: string): ReadonlyArray<EpicCanvasTileRef> {
  return Object.values(canvasOf(tabId).tilesByInstanceId).filter(
    (tile) => tile !== undefined,
  );
}

/** A task whose record under the first id is `recordOwner`'s. */
function openTask(recordOwner: string): string {
  warmEpicAtHost(
    TASK_ID,
    [chatProjection(FIRST, { userId: recordOwner, hostId: HOST_ID })],
    HOST_ID,
  );
  return useEpicCanvasStore.getState().openEpicTab(TASK_ID, "Task");
}

/** What the tab `tile` does once it is mounted and the lookup answers. */
function reopen(tabId: string, tile: EpicCanvasTileRef): void {
  const handle = getOpenEpicRegistry().peek(TASK_ID);
  if (handle === null) throw new Error("expected the task's session");
  const paneId = paneHolding(tabId, tile.instanceId).id;
  if (tile.type !== "chat" && tile.type !== "published-chat") {
    throw new Error("only a chat's tab reopens a chat");
  }
  renderHook(
    () =>
      useReopenContinuedChatTab({
        chatId: SECOND,
        hostId: HOST_ID,
        ownerUserId: tile.ownerUserId,
        name: tile.name,
        isCopy: tile.type === "published-chat",
        viewTabId: tabId,
        paneId,
        instanceId: tile.instanceId,
      }),
    {
      wrapper: (props: { readonly children: ReactNode }) => (
        <EpicSessionContext value={handle}>{props.children}</EpicSessionContext>
      ),
    },
  );
}

describe("a published copy's tab under a chat's second id", () => {
  it("stays where it is beside another owner's tab at the chat's address", () => {
    const tabId = openTask(OWNER);
    const store = useEpicCanvasStore.getState();
    store.openTileInTab(tabId, FRONT_TAB);
    store.openTileInTab(tabId, COPY);
    store.openSidePaneTileInTab(tabId, THEIR_TAB);
    const before = layoutOf(tabId);
    const tiles = canvasOf(tabId).tilesByInstanceId;
    expect(paneHolding(tabId, COPY.instanceId).activeTabId).toBe(
      COPY.instanceId,
    );

    reopen(tabId, COPY);

    expect(layoutOf(tabId)).toEqual(before);
    expect(canvasOf(tabId).tilesByInstanceId).toEqual(tiles);
  });

  it("gives its place to the chat where no other owner's tab is", () => {
    const tabId = openTask(OWNER);
    const store = useEpicCanvasStore.getState();
    store.openTileInTab(tabId, COPY);
    store.openTileInTab(tabId, FRONT_TAB);
    const before = paneHolding(tabId, COPY.instanceId);

    reopen(tabId, COPY);

    const pane = paneHolding(tabId, FRONT_TAB.instanceId);
    expect(pane.id).toBe(before.id);
    const [first] = pane.tabInstanceIds;
    expect(canvasOf(tabId).tilesByInstanceId[first]).toMatchObject({
      type: "chat",
      id: FIRST,
      hostId: HOST_ID,
    });
    expect(tilesOf(tabId)).toHaveLength(2);
  });

  it("stays where the record under the first id is another owner's", () => {
    const tabId = openTask(OTHER_OWNER);
    useEpicCanvasStore.getState().openTileInTab(tabId, COPY);

    reopen(tabId, COPY);

    expect(tilesOf(tabId)).toEqual([COPY]);
  });
});

describe("a live tab under a chat's second id, beside another owner's tab", () => {
  it("becomes the copy published under that id, and leaves the other tab as it is", () => {
    const tabId = openTask(OWNER);
    const store = useEpicCanvasStore.getState();
    store.openTileInTab(tabId, LIVE_UNDER_SECOND);
    store.openSidePaneTileInTab(tabId, THEIR_TAB);
    const before = paneHolding(tabId, LIVE_UNDER_SECOND.instanceId);
    const theirs = canvasOf(tabId).tilesByInstanceId[THEIR_TAB.instanceId];

    reopen(tabId, LIVE_UNDER_SECOND);

    const pane = collectPanes(canvasOf(tabId).root).find(
      (candidate) => candidate.id === before.id,
    );
    const front = canvasOf(tabId).tilesByInstanceId[pane?.activeTabId ?? ""];
    expect(front).toMatchObject({
      type: "published-chat",
      chatId: SECOND,
      ownerUserId: OWNER,
    });
    expect(pane?.tabInstanceIds).toHaveLength(1);
    expect(canvasOf(tabId).tilesByInstanceId[THEIR_TAB.instanceId]).toBe(
      theirs,
    );
    expect(tilesOf(tabId)).toHaveLength(2);
  });

  it("brings forward the copy already open under that id, and opens no second one", () => {
    const tabId = openTask(OWNER);
    const store = useEpicCanvasStore.getState();
    store.openTileInTab(tabId, COPY);
    store.openTileInTab(tabId, FRONT_TAB);
    store.openSidePaneTileInTab(tabId, THEIR_TAB);
    // The tab the person is on.
    store.openSidePaneTileInTab(tabId, LIVE_UNDER_SECOND);

    reopen(tabId, LIVE_UNDER_SECOND);

    expect(paneHolding(tabId, COPY.instanceId).activeTabId).toBe(
      COPY.instanceId,
    );
    expect(
      tilesOf(tabId)
        .map((tile) => tile.instanceId)
        .sort(),
    ).toEqual(
      [COPY, FRONT_TAB, THEIR_TAB].map((tile) => tile.instanceId).sort(),
    );
  });
});

describe("a live tab under a chat's second id, of another owner than the task's chat", () => {
  it.each([
    { beside: "beside that owner's tab", theirs: [THEIR_TAB] },
    { beside: "with no other tab at the address", theirs: [] },
  ])("stays as it is where it names its owner, $beside", ({ theirs }) => {
    const tabId = openTask(OTHER_OWNER);
    const store = useEpicCanvasStore.getState();
    store.openTileInTab(tabId, LIVE_UNDER_SECOND);
    for (const tile of theirs) store.openSidePaneTileInTab(tabId, tile);
    const before = layoutOf(tabId);
    const tiles = canvasOf(tabId).tilesByInstanceId;

    reopen(tabId, LIVE_UNDER_SECOND);

    expect(layoutOf(tabId)).toEqual(before);
    expect(canvasOf(tabId).tilesByInstanceId).toEqual(tiles);
  });

  it("stays as it is where it names nobody and shows its owner's chat", () => {
    const tabId = openTask(OTHER_OWNER);
    const store = useEpicCanvasStore.getState();
    store.openTileInTab(tabId, UNNAMED_UNDER_SECOND);
    store.openSidePaneTileInTab(tabId, THEIR_TAB);
    const shown = showChatTabAs(TASK_ID, UNNAMED_UNDER_SECOND, OWNER);
    onTestFinished(() => shown.unmount());
    const before = layoutOf(tabId);
    const tiles = canvasOf(tabId).tilesByInstanceId;

    reopen(tabId, UNNAMED_UNDER_SECOND);

    expect(layoutOf(tabId)).toEqual(before);
    expect(canvasOf(tabId).tilesByInstanceId).toEqual(tiles);
  });
});

describe("a tab under a second id, of the chat on this computer", () => {
  const OTHER_HOST_ID = "other-computer";

  it.each([
    { tab: "a live tab naming no owner", held: UNNAMED_UNDER_SECOND },
    { tab: "a copy's tab", held: COPY },
  ])(
    "becomes this computer's chat under its first id from $tab, where the task's row is the other computer's",
    ({ held }) => {
      warmEpicAtHost(
        TASK_ID,
        [chatProjection(FIRST, { userId: OWNER, hostId: OTHER_HOST_ID })],
        HOST_ID,
      );
      const tabId = useEpicCanvasStore.getState().openEpicTab(TASK_ID, "Task");
      useEpicCanvasStore.getState().openTileInTab(tabId, held);

      reopen(tabId, held);

      expect(tilesOf(tabId)).toEqual([
        expect.objectContaining({ type: "chat", id: FIRST, hostId: HOST_ID }),
      ]);
    },
  );

  it("leaves another owner's copy under the second id as it is, where the task's chat is the signed-in owner's", () => {
    const theirs = makePublishedChatTileRef({
      taskId: TASK_ID,
      chatId: SECOND,
      ownerUserId: OTHER_OWNER,
      ownerHostId: HOST_ID,
      name: "Their copy",
      hostId: HOST_ID,
    });
    const tabId = openTask(OWNER);
    useEpicCanvasStore.getState().openTileInTab(tabId, theirs);
    const held = canvasOf(tabId).tilesByInstanceId[theirs.instanceId];

    reopen(tabId, theirs);

    expect(tilesOf(tabId)).toEqual([theirs]);
    expect(canvasOf(tabId).tilesByInstanceId[theirs.instanceId]).toBe(held);
  });
});

/** The chat's computer refuses the task's data, and the list says this. */
function refuseWithCopyUnderSecond(published: boolean): void {
  const response: ListCloudChatsResponseV16 = {
    chats: [
      {
        ...cloudRowOwnedBy({
          taskId: TASK_ID,
          chatId: SECOND,
          ownerUserId: OWNER,
          isOwnedByViewer: true,
          ownerHostId: HOST_ID,
        }),
        chatKind: "thread",
        headSha256: published ? "a".repeat(64) : null,
      },
    ],
  };
  queryClient.setQueryData(
    cloudChatListQueryKey({
      hostId: HOST_ID,
      viewerUserId: cloudChatViewerIdSnapshot(),
      taskId: TASK_ID,
    }),
    response,
  );
  recordHostOlderThanDataRefusal({
    hostId: HOST_ID,
    epicId: TASK_ID,
    hostVersion: null,
    now: 1,
  });
}

describe("a tab under a chat's second id, while its computer refuses the task's data", () => {
  it.each([
    {
      published: true,
      becomes: "the copy published under that id",
      tile: { type: "published-chat", chatId: SECOND, ownerUserId: OWNER },
    },
    {
      published: false,
      becomes: "the live tab of the first id, with none published",
      tile: { type: "chat", id: FIRST, hostId: HOST_ID },
    },
  ])("turns a live tab into $becomes", ({ published, tile }) => {
    const tabId = openTask(OWNER);
    useEpicCanvasStore.getState().openTileInTab(tabId, LIVE_UNDER_SECOND);
    refuseWithCopyUnderSecond(published);

    reopen(tabId, LIVE_UNDER_SECOND);

    expect(tilesOf(tabId)).toEqual([expect.objectContaining(tile)]);
  });

  it("gives an unreadable copy's place to the chat, with none published under that id", () => {
    const tabId = openTask(OWNER);
    useEpicCanvasStore.getState().openTileInTab(tabId, COPY);
    renderHook(() => useNoteChatTabReading(COPY.instanceId, "unreadable"));
    refuseWithCopyUnderSecond(false);

    reopen(tabId, COPY);

    expect(tilesOf(tabId)).toEqual([
      expect.objectContaining({ type: "chat", id: FIRST, hostId: HOST_ID }),
    ]);
  });
});
