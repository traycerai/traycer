import { act, cleanup, render } from "@testing-library/react";
import { QueryClient } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// A provider boundary: ChatMarkdownLinkProvider asks for the tab's host client.
vi.mock("@/hooks/host/use-tab-host-client", () => ({
  useTabHostClient: () => null,
}));
import { TileFindScope } from "@/components/epic-canvas/tile-find/tile-find-scope";
import { handleHostIds } from "@/lib/registries/epic-session-registry";
import {
  openStoreForTest,
  type OpenedStoreForTest,
} from "@/stores/epics/open-epic/test-support/open-store-for-test";
import { silentLaneFactories } from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import { chatProjection } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import {
  bubbleRow,
  userRow,
} from "@/components/chat/__tests__/chat-messages-old-history-helpers";
import {
  installLegendListTestClock,
  installLegendListViewportMetrics,
  restoreLegendListTestClock,
  settleLegendList,
} from "@/components/chat/__tests__/legend-list-test-environment";
import { useTileFindStore } from "@/stores/tile-find";
import {
  CHAT_ID,
  EPIC_ID,
  HOST_ID,
  INSTANCE_ID,
  SurfaceHarness,
  TAB_ID,
} from "./chat-session-messages-surface-support";

const MESSAGES = [
  userRow(0, "Is the harbour open?", 100),
  bubbleRow(1, "The harbour opens at noon.", 200, false),
];

describe("ChatSessionMessagesSurface find", () => {
  let queryClient: QueryClient;
  let epicHandle: OpenedStoreForTest;

  beforeEach(() => {
    installLegendListTestClock();
    installLegendListViewportMetrics();
    queryClient = new QueryClient();
    epicHandle = openStoreForTest({
      epicId: EPIC_ID,
      userId: null,
      factories: silentLaneFactories(),
      writeCommand: null,
    });
    handleHostIds.set(epicHandle, HOST_ID);
    const bot = chatProjection(CHAT_ID, {
      title: "Release helper",
      chatKind: "bot",
      hostId: HOST_ID,
    });
    epicHandle.store.setState({
      chats: { allIds: [bot.id], byId: { [bot.id]: bot } },
    });
  });

  afterEach(() => {
    cleanup();
    restoreLegendListTestClock();
    epicHandle.dispose();
    queryClient.clear();
  });

  it("searches a bot's bubble conversation through the tile's find scope", async () => {
    render(
      <SurfaceHarness
        queryClient={queryClient}
        epicHandle={epicHandle}
        chatId={CHAT_ID}
        courierSkin
        snapshotLoaded
        surfaceVisible
        messages={MESSAGES}
        frame={(surface) => (
          <TileFindScope
            node={{ instanceId: INSTANCE_ID, id: CHAT_ID, type: "chat" }}
            viewTabId={TAB_ID}
            tileId="tile-find"
            epicId={EPIC_ID}
            isActive
          >
            {surface}
          </TileFindScope>
        )}
      />,
    );
    await act(() => settleLegendList());

    await act(async () => {
      const find = useTileFindStore.getState();
      find.openForTile(INSTANCE_ID);
      find.setQuery(INSTANCE_ID, "harbour");
      find.search(INSTANCE_ID);
      await settleLegendList();
    });

    const snapshot =
      useTileFindStore.getState().uiByTileInstanceId[INSTANCE_ID]?.lastSnapshot;
    expect(snapshot).toMatchObject({ status: "ready", total: 2 });
  });
});
