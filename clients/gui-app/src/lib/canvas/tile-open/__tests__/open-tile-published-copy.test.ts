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
import { chatTileIntent } from "../intent";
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
    chatTileIntent(
      { node: THEIR_CHAT, chatOwnerUserId: OWNER_ID },
      { epicId: EPIC_ID },
      "explicit",
      "direct_ui",
    ),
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
      host: "their-host",
    },
    { copy: "the chat on another computer", owner: OWNER_ID, host: "old-host" },
  ])("keeps a copy of $copy", ({ owner, host }) => {
    const store = useEpicCanvasStore.getState();
    const tabId = store.openEpicTab(EPIC_ID, "Task");
    store.openTileInTab(tabId, savedCopy(owner, host));

    openTheirChat();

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
    });
    const before = tabKinds(tabId);

    openTileWithNavigation(
      {
        ...chatTileIntent(
          { node: THEIR_CHAT, chatOwnerUserId: OWNER_ID },
          { epicId: EPIC_ID },
          "explicit",
          "direct_ui",
        ),
        addressOwnerUserId: OWNER_ID,
      },
      (_epicId, _tabId, prepare) => prepare(),
      { ...MANUAL_TILE_OPEN, provenance: "user" },
    );

    expect(before).toHaveLength(2);
    expect(tabKinds(tabId)).toEqual(before);
  });
});
