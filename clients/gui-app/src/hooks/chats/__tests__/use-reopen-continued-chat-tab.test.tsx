import { renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  chatProjection,
  coolAllEpics,
  warmEpicAtHost,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { useReopenContinuedChatTab } from "@/hooks/chats/use-continued-chat";
import {
  EpicSessionContext,
  getOpenEpicRegistry,
} from "@/lib/registries/epic-session-registry";
import { useAuthStore } from "@/stores/auth/auth-store";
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
const LIVE_UNDER_SECOND: EpicCanvasTileRef = {
  id: SECOND,
  instanceId: "inst-second",
  type: "chat",
  name: "Carried on",
  hostId: HOST_ID,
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
  renderHook(
    () =>
      useReopenContinuedChatTab({
        chatId: SECOND,
        viewTabId: tabId,
        paneId,
        instanceId: tile.instanceId,
        copyOwnerUserId:
          tile.type === "published-chat" ? tile.ownerUserId : null,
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
  it("becomes the chat's copy, and leaves the other tab as it is", () => {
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
      chatId: FIRST,
      ownerUserId: OWNER,
    });
    expect(pane?.tabInstanceIds).toHaveLength(1);
    expect(canvasOf(tabId).tilesByInstanceId[THEIR_TAB.instanceId]).toBe(
      theirs,
    );
    expect(tilesOf(tabId)).toHaveLength(2);
  });
});
