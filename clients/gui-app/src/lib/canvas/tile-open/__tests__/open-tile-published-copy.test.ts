import { closeCopiesBesideTheirChat } from "../replace-published-copy-tabs";
/**
 * Opening a teammate's chat takes over the tab that still holds its published
 * copy, so one chat has one tab. A copy of another person's chat, or of the
 * chat on another computer, is another chat and stays.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { makePublishedChatTileRef } from "@/stores/epics/canvas/tile-schema/published-chat-tile";
import { collectPanes } from "@/stores/epics/canvas/tile-tree";
import {
  makeOpenableNodeRef,
  type EpicCanvasTileRef,
} from "@/stores/epics/canvas/types";
import { tileIntent } from "../intent";
import { MANUAL_TILE_OPEN, openTileWithNavigation } from "../open-tile";

const EPIC_ID = "epic-open-copy";
const CHAT_ID = "chat-open-copy";
const OWNER_ID = "teammate";
const OWNER_HOST_ID = "their-host";

const NEIGHBOUR = makeOpenableNodeRef({
  id: "neighbour",
  instanceId: "instance-neighbour",
  type: "chat",
  name: "Neighbour",
  hostId: "my-host",
});

const THEIR_CHAT: EpicCanvasTileRef = {
  id: CHAT_ID,
  instanceId: "instance-chat",
  type: "chat",
  name: "Their bot",
  hostId: OWNER_HOST_ID,
  ownerUserId: OWNER_ID,
};

function savedCopy(ownerUserId: string, ownerHostId: string) {
  return makePublishedChatTileRef({
    taskId: EPIC_ID,
    chatId: CHAT_ID,
    ownerUserId,
    ownerHostId,
    name: "Their bot",
    hostId: "my-host",
  });
}

function tabKinds(tabId: string): ReadonlyArray<string> {
  const canvas = useEpicCanvasStore.getState().canvasByTabId[tabId];
  if (canvas === undefined) throw new Error("expected the task's canvas");
  return collectPanes(canvas.root).flatMap((pane) =>
    pane.tabInstanceIds.map((instanceId) => {
      const tile = canvas.tilesByInstanceId[instanceId];
      return `${tile?.type}:${tile?.name}`;
    }),
  );
}

function openTheirChat(): void {
  openTileWithNavigation(
    tileIntent(THEIR_CHAT, { epicId: EPIC_ID }, "explicit", "direct_ui"),
    (_epicId, _tabId, prepare) => prepare(),
    { ...MANUAL_TILE_OPEN, provenance: "user" },
  );
}

beforeEach(() => {
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
});

afterEach(() => {
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
});

describe("openTileWithNavigation onto a chat open as its published copy", () => {
  it("leaves one tab, the chat, in the copy's place", () => {
    const store = useEpicCanvasStore.getState();
    const tabId = store.openEpicTab(EPIC_ID, "Task");
    store.openTileInTab(tabId, savedCopy(OWNER_ID, OWNER_HOST_ID));
    store.openTileInTab(tabId, NEIGHBOUR);
    expect(tabKinds(tabId)).toEqual([
      "published-chat:Their bot",
      "chat:Neighbour",
    ]);

    openTheirChat();

    expect(tabKinds(tabId)).toEqual(["chat:Their bot", "chat:Neighbour"]);
  });

  it("reuses the copy through the same reader after the owner computer changes", () => {
    const store = useEpicCanvasStore.getState();
    const tabId = store.openEpicTab(EPIC_ID, "Task");
    const copy = savedCopy(OWNER_ID, "old-owner-computer");
    store.openTileInTab(tabId, copy);
    store.openTileInTab(tabId, NEIGHBOUR);

    openTileWithNavigation(
      tileIntent(
        { ...savedCopy(OWNER_ID, OWNER_HOST_ID), publicId: "claimed-copy" },
        { tabId },
        "explicit",
        "direct_ui",
      ),
      (_epicId, _tabId, prepare) => prepare(),
      { ...MANUAL_TILE_OPEN, provenance: "user" },
    );

    const canvas = useEpicCanvasStore.getState().canvasByTabId[tabId];
    expect(canvas?.tilesByInstanceId).toEqual({
      [copy.instanceId]: copy,
      [NEIGHBOUR.instanceId]: NEIGHBOUR,
    });
    expect(
      collectPanes(canvas?.root ?? null).map((pane) => pane.activeTabId),
    ).toEqual([copy.instanceId]);
  });

  it("closes a copy saved beside the chat's own tab", () => {
    const store = useEpicCanvasStore.getState();
    const tabId = store.openEpicTab(EPIC_ID, "Task");
    store.openTileInTab(tabId, savedCopy(OWNER_ID, OWNER_HOST_ID));
    store.openTileInTab(tabId, THEIR_CHAT);

    openTheirChat();

    expect(tabKinds(tabId)).toEqual(["chat:Their bot"]);
  });

  it.each([
    {
      copy: "another person's chat",
      owner: "someone-else",
      host: OWNER_HOST_ID,
      publicId: "another-public-chat",
    },
    {
      copy: "the chat on another computer",
      owner: OWNER_ID,
      host: "old-host",
      publicId: null,
    },
  ])("keeps a copy of $copy", ({ owner, host, publicId }) => {
    const store = useEpicCanvasStore.getState();
    const tabId = store.openEpicTab(EPIC_ID, "Task");
    store.openTileInTab(tabId, { ...savedCopy(owner, host), publicId });

    openTheirChat();

    expect(tabKinds(tabId).toSorted()).toEqual([
      "chat:Their bot",
      "published-chat:Their bot",
    ]);
  });

  it("keeps a saved copy of another owner while neither of the restored tabs states a public ID", () => {
    const store = useEpicCanvasStore.getState();
    const tabId = store.openEpicTab(EPIC_ID, "Task");
    store.openTileInTab(tabId, savedCopy("someone-else", OWNER_HOST_ID));
    store.openTileInTab(tabId, THEIR_CHAT);

    closeCopiesBesideTheirChat(tabId);

    expect(tabKinds(tabId).toSorted()).toEqual([
      "chat:Their bot",
      "published-chat:Their bot",
    ]);
  });

  it("keeps the copy when the open is refused for another owner's tab at the address", () => {
    const store = useEpicCanvasStore.getState();
    const tabId = store.openEpicTab(EPIC_ID, "Task");
    store.openTileInTab(tabId, savedCopy(OWNER_ID, OWNER_HOST_ID));
    store.openTileInTab(tabId, {
      ...THEIR_CHAT,
      instanceId: "instance-other-owner",
      name: "Another owner's",
      ownerUserId: "someone-else",
      publicId: "other-owner-public-id",
    });
    const before = tabKinds(tabId);

    openTileWithNavigation(
      {
        ...tileIntent(THEIR_CHAT, { epicId: EPIC_ID }, "explicit", "direct_ui"),
        addressOwnerUserId: OWNER_ID,
      },
      (_epicId, _tabId, prepare) => prepare(),
      { ...MANUAL_TILE_OPEN, provenance: "user" },
    );

    expect(before).toHaveLength(2);
    expect(tabKinds(tabId)).toEqual(before);
  });
});
