/**
 * When a published copy of a chat whose computer is away becomes the chat
 * itself. The whole canvas proves the swap on screen
 * (`published-chat-tile-canvas-owner.test.tsx`); these are the cases that keep
 * the copy.
 */
import { renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  selectMobileSecondaryTile,
  selectMobileTile,
} from "@/components/epic-canvas/mobile/mobile-tile-selection";
import type { ChatOwnerPoolState } from "@/lib/chats/chat-owner-pool-state";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { makePublishedChatTileRef } from "@/stores/epics/canvas/tile-schema/published-chat-tile";
import { collectPanes } from "@/stores/epics/canvas/tile-tree";
import { makeOpenableNodeRef } from "@/stores/epics/canvas/types";
import { usePublishedChatLiveConversion } from "../use-published-chat-live-conversion";

const owner = vi.hoisted((): { poolState: ChatOwnerPoolState } => ({
  poolState: "offline",
}));

vi.mock("@/lib/chats/chat-owner-pool-state", () => ({
  useChatOwnerPoolState: () => owner.poolState,
}));

const TASK_ID = "task-1";
const COPY = makePublishedChatTileRef({
  taskId: TASK_ID,
  chatId: "chat-1",
  ownerUserId: "teammate",
  ownerHostId: "their-host",
  name: "Their bot",
  hostId: "my-host",
});

interface OwnerCase {
  readonly poolState: ChatOwnerPoolState;
  readonly isTeammateCloudCopy: boolean;
  readonly ownerRefusesStore: boolean;
}

function openTaskWithCopy(): string {
  const store = useEpicCanvasStore.getState();
  const tabId = store.openEpicTab(TASK_ID, "Task");
  store.openTileInTab(tabId, COPY);
  return tabId;
}

/** The kinds of the task's tabs after its one saved copy has rendered. */
function tabsAfterRender(
  tabId: string,
  input: OwnerCase,
): ReadonlyArray<string | undefined> {
  owner.poolState = input.poolState;
  const root = useEpicCanvasStore.getState().canvasByTabId[tabId]?.root;
  if (root === undefined) throw new Error("expected the task's canvas");
  const [pane] = collectPanes(root);

  renderHook(() =>
    usePublishedChatLiveConversion({
      node: COPY,
      epicId: TASK_ID,
      viewTabId: tabId,
      paneId: pane.id,
      ownerStatus: "unreachable",
      ownerRefusesStore: input.ownerRefusesStore,
      ownerIsThisHost: false,
      isTeammateCloudCopy: input.isTeammateCloudCopy,
    }),
  );

  const canvas = useEpicCanvasStore.getState().canvasByTabId[tabId];
  return Object.values(canvas?.tilesByInstanceId ?? {}).map(
    (tile) => tile?.type,
  );
}

beforeEach(() => {
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
});

describe("usePublishedChatLiveConversion while the owner's computer is away", () => {
  it.each(["offline", "connecting"] as const)(
    "turns a teammate's copy into the chat while the owner is %s",
    (poolState) => {
      expect(
        tabsAfterRender(openTaskWithCopy(), {
          poolState,
          isTeammateCloudCopy: true,
          ownerRefusesStore: false,
        }),
      ).toEqual(["chat"]);
    },
  );

  it("keeps the phone's second tile on the chat the copy became", () => {
    const tabId = openTaskWithCopy();
    useEpicCanvasStore.getState().openTileInTab(
      tabId,
      makeOpenableNodeRef({
        id: "my-bot",
        instanceId: "my-bot-tab",
        type: "chat",
        name: "My bot",
        hostId: "my-host",
      }),
    );
    useEpicCanvasStore.getState().setMobileSecondaryTile(tabId, {
      instanceId: COPY.instanceId,
      transient: false,
    });

    expect(
      tabsAfterRender(tabId, {
        poolState: "offline",
        isTeammateCloudCopy: true,
        ownerRefusesStore: false,
      }),
    ).toEqual(["chat", "chat"]);

    const { canvasByTabId, mobileSecondaryTileByTabId } =
      useEpicCanvasStore.getState();
    const canvas = canvasByTabId[tabId];
    if (canvas === undefined) throw new Error("expected the task's canvas");
    const primary = selectMobileTile(canvas);
    expect(primary?.ref.id).toBe("my-bot");
    expect(
      selectMobileSecondaryTile(
        canvas,
        mobileSecondaryTileByTabId[tabId],
        primary,
      )?.ref,
    ).toMatchObject({ type: "chat", id: COPY.chatId });
  });

  it("does not make the chat's own tab the phone's preview when the copy there gives way to it", () => {
    const tabId = openTaskWithCopy();
    const store = useEpicCanvasStore.getState();
    store.openTileInTab(
      tabId,
      makeOpenableNodeRef({
        id: COPY.chatId,
        instanceId: "kept-tab",
        type: "chat",
        name: "Their bot",
        hostId: COPY.ownerHostId,
      }),
    );
    store.openTileInTab(
      tabId,
      makeOpenableNodeRef({
        id: "my-bot",
        instanceId: "my-bot-tab",
        type: "chat",
        name: "My bot",
        hostId: "my-host",
      }),
    );
    store.setMobileSecondaryTile(tabId, {
      instanceId: COPY.instanceId,
      transient: true,
    });

    tabsAfterRender(tabId, {
      poolState: "offline",
      isTeammateCloudCopy: true,
      ownerRefusesStore: false,
    });
    expect(
      useEpicCanvasStore.getState().mobileSecondaryTileByTabId[tabId],
    ).toEqual({ instanceId: "kept-tab", transient: false });

    store.setMobileSecondaryTile(tabId, null);
    expect(
      Object.keys(
        useEpicCanvasStore.getState().canvasByTabId[tabId]?.tilesByInstanceId ??
          {},
      ).toSorted(),
    ).toEqual(["kept-tab", "my-bot-tab"]);
  });

  it("gives way to the chat's own tab when that was opened before the copy existed", () => {
    const tabId = openTaskWithCopy();
    const store = useEpicCanvasStore.getState();
    store.openTileInTab(
      tabId,
      makeOpenableNodeRef({
        id: COPY.chatId,
        instanceId: "pre-head",
        type: "chat",
        name: "Their bot",
        hostId: COPY.ownerHostId,
      }),
    );
    store.openTileInTab(tabId, COPY);

    expect(
      tabsAfterRender(tabId, {
        poolState: "offline",
        isTeammateCloudCopy: true,
        ownerRefusesStore: false,
      }),
    ).toEqual(["chat"]);
    expect(useEpicCanvasStore.getState().canvasByTabId[tabId]).toMatchObject({
      root: { tabInstanceIds: ["pre-head"], activeTabId: "pre-head" },
      tilesByInstanceId: { "pre-head": { ownerUserId: COPY.ownerUserId } },
    });
  });

  it.each([
    {
      name: "the owner's computer cannot open the task",
      poolState: "offline",
      isTeammateCloudCopy: true,
      ownerRefusesStore: true,
    },
    {
      name: "it is the viewer's own, or the cloud holds no copy",
      poolState: "offline",
      isTeammateCloudCopy: false,
      ownerRefusesStore: false,
    },
    {
      name: "nothing says yet whether the owner is away",
      poolState: "holding",
      isTeammateCloudCopy: true,
      ownerRefusesStore: false,
    },
  ] as const)("keeps the copy when $name", (input) => {
    expect(tabsAfterRender(openTaskWithCopy(), input)).toEqual([
      "published-chat",
    ]);
  });
});
