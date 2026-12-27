/**
 * Opening a moved bot on its new computer takes over the tab still bound to the
 * old one. A shared chat id alone does not: without word that the bot moved,
 * the other tab is someone else's chat and stays.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { cloudRowOwnedBy } from "@/lib/chats/__tests__/cloud-row-fixtures";
import { cloudChatListQueryKey } from "@/lib/chats/cloud-chat-list-cache";
import { queryClient } from "@/lib/query-client";
import {
  cacheChatSession,
  holdsCachedChatSession,
} from "@/lib/registries/__tests__/cached-chat-session-fixture";
import { __getChatSessionRegistryForTests } from "@/lib/registries/chat-session-registry";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { makeOpenableNodeRef } from "@/stores/epics/canvas/types";
import { tileIntent } from "../intent";
import { MANUAL_TILE_OPEN, openTileWithNavigation } from "../open-tile";

const EPIC_ID = "epic-open-moved";
const CHAT_ID = "chat-open-moved";
const VIEWER_ID = "viewer-1";

function chatOn(hostId: string, instanceId: string) {
  return makeOpenableNodeRef({
    id: CHAT_ID,
    instanceId,
    type: "chat",
    name: "Bot",
    hostId,
  });
}

beforeEach(() => {
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  useAuthStore.setState({
    contextMetadata: { userId: VIEWER_ID, username: VIEWER_ID },
  });
  queryClient.clear();
});

afterEach(() => {
  __getChatSessionRegistryForTests().disposeAll();
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  useAuthStore.setState(useAuthStore.getInitialState(), true);
  queryClient.clear();
});

function openBotOnNewHost(): void {
  openTileWithNavigation(
    tileIntent(
      chatOn("host-new", "instance-new"),
      { epicId: EPIC_ID },
      "explicit",
      "direct_ui",
    ),
    (_epicId, _tabId, prepare) => prepare(),
    { ...MANUAL_TILE_OPEN, provenance: "user" },
  );
}

/** Hosts of the bot's tabs after opening it on `host-new` beside an old tab. */
function openOnNewHost(): ReadonlyArray<string> {
  const store = useEpicCanvasStore.getState();
  const tabId = store.openEpicTab(EPIC_ID, "Task");
  store.openTileInTab(tabId, chatOn("host-old", "instance-old"));

  openBotOnNewHost();

  const canvas = useEpicCanvasStore.getState().canvasByTabId[tabId];
  return Object.values(canvas?.tilesByInstanceId ?? {}).flatMap((tile) =>
    tile?.id === CHAT_ID ? [tile.hostId] : [],
  );
}

function listNamesNewHost(publicId: string | undefined): void {
  queryClient.setQueryData(
    cloudChatListQueryKey({
      hostId: "host-old",
      viewerUserId: VIEWER_ID,
      taskId: EPIC_ID,
    }),
    {
      chats: [
        {
          ...cloudRowOwnedBy({
            taskId: EPIC_ID,
            chatId: CHAT_ID,
            ownerUserId: VIEWER_ID,
            isOwnedByViewer: true,
            ownerHostId: "host-new",
          }),
          ...(publicId === undefined ? {} : { publicId }),
        },
      ],
    },
  );
}

describe("openTileWithNavigation onto a moved bot", () => {
  it("leaves one tab, on the new host, when the cloud list says the bot moved there", () => {
    listNamesNewHost(undefined);

    expect(openOnNewHost()).toEqual(["host-new"]);
  });

  it("opens the move of an earlier id-less tab as a single identified tab on the destination", () => {
    const publicId = "claimed-bot";
    const store = useEpicCanvasStore.getState();
    const tabId = store.openEpicTab(EPIC_ID, "Task");
    const source = {
      ...chatOn("host-old", "instance-old"),
      ownerUserId: VIEWER_ID,
    };
    store.openTileInTab(tabId, source);
    listNamesNewHost(publicId);

    openTileWithNavigation(
      tileIntent(
        {
          ...chatOn("host-new", "instance-new"),
          ownerUserId: VIEWER_ID,
          publicId,
        },
        { tabId },
        "explicit",
        "direct_ui",
      ),
      (_epicId, _tabId, prepare) => prepare(),
      { ...MANUAL_TILE_OPEN, provenance: "user" },
    );

    const canvas = useEpicCanvasStore.getState().canvasByTabId[tabId];
    const tiles = Object.values(canvas?.tilesByInstanceId ?? {}).filter(
      (tile) => tile?.type === "chat",
    );
    expect(tiles).toMatchObject([{ hostId: "host-new", publicId }]);
    expect(tiles.at(0)?.instanceId).not.toBe("instance-new");
  });

  it("ends the new host's stale refusal from an earlier move, with no old tab left to replace", () => {
    listNamesNewHost(undefined);
    const destination = {
      epicId: EPIC_ID,
      chatId: CHAT_ID,
      hostId: "host-new",
    };
    cacheChatSession(destination, "CHAT_NOT_VISIBLE");
    useEpicCanvasStore.getState().openEpicTab(EPIC_ID, "Task");

    openBotOnNewHost();

    expect(holdsCachedChatSession(destination)).toBe(false);
  });

  it("keeps the other host's tab when nothing says the bot moved", () => {
    expect(openOnNewHost()).toEqual(["host-old", "host-new"]);
  });
});
