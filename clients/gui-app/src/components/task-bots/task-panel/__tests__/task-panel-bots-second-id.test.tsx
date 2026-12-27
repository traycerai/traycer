/**
 * The person's own bot, opened from its Bots tab row while another person's tab
 * holds its address: by a press, and by a drag to the canvas. The bot carried
 * on under a second cloud id on the computer serving the task, and the first id
 * in the cloud is their chat of another computer.
 */
import {
  client,
  tabId,
  AGENT_ID,
  BOT_ID,
  EPIC_ID,
  HOST_ID,
  OWNER_ID,
  THREAD_ID,
} from "./task-panel-bots-search-fixture";
import type { ReactNode } from "react";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { responseTimeoutMessage } from "@traycer-clients/shared/host-transport/transport-config";
import type { RpcErrorCode } from "@traycer/protocol/framework/versioned-rpc-types";
import { commitResolvedCanvasDrop } from "@/components/epic-canvas/dnd/root-dnd-commits";
import type { EpicCanvasDragSourceData } from "@/components/epic-canvas/dnd/dnd";
import { pickUpWithMouse } from "@/components/epic-canvas/dnd/__tests__/drag-gesture-test-support";
import { DragSurface } from "@/components/epic-canvas/dnd/__tests__/drag-surface-test-support";
import { EpicViewTabContext } from "@/components/epic-canvas/view-tab-context";
import { holdChatRecordRefs } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  cacheCloudChatList,
  cachePublicationTargets,
  holdPublicationLookup,
  signInViewer,
} from "@/lib/chats/__tests__/publication-lookup-fixture";
import { cloudRowOwnedBy } from "@/lib/chats/__tests__/cloud-row-fixtures";
import { queryClient as appQueryClient } from "@/lib/query-client";
import {
  __getOpenEpicRegistryForTests,
  EpicSessionContext,
  EpicSessionHostClientContext,
} from "@/lib/registries/epic-session-registry";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { collectPanes } from "@/stores/epics/canvas/tile-tree";
import { makePublishedChatTileRef } from "@/stores/epics/canvas/tile-schema/published-chat-tile";
import type { EpicCanvasTileRef } from "@/stores/epics/canvas/types";
import { openInBotsPane, openThread } from "@/lib/bots-in-tasks/open-task-pane";
import { openBotTab } from "@/components/task-bots/task-panel/task-panel-open";
import { TaskPanelBotsTab } from "../task-panel-bots-tab";
import { useOpenTaskBots } from "../use-task-bots";

// The computer the directory lists as one that cannot be reached, if any.
const away = vi.hoisted((): { hostId: string | null } => ({ hostId: null }));
vi.mock(
  import("@traycer-clients/shared/host-client/host-connection-registry"),
  async (importOriginal) => {
    const actual = await importOriginal();
    return {
      ...actual,
      readHostDirectoryEntry: (hostId: string) =>
        hostId === away.hostId
          ? {
              ...mockLocalHostEntry,
              hostId,
              transportDialability: "not-dialable" as const,
            }
          : actual.readHostDirectoryEntry(hostId),
    };
  },
);

const OTHER_HOST_ID = "other-computer";
const SECOND_ID = `${BOT_ID}-carried-on`;

beforeEach(() => {
  signInViewer(OWNER_ID);
  holdChatRecordRefs(EPIC_ID, BOT_ID, HOST_ID, [OWNER_ID]);
});

afterEach(() => {
  away.hostId = null;
  appQueryClient.clear();
  useAuthStore.setState(useAuthStore.getInitialState(), true);
});

function Panel(): ReactNode {
  const bots = useOpenTaskBots(EPIC_ID);
  return (
    <TaskPanelBotsTab
      epicId={EPIC_ID}
      tabId={tabId}
      sessionHostId={HOST_ID}
      bots={bots}
      frontBotId={null}
    />
  );
}

/** The Bots tab on the app's own query cache, inside the drag sensors. */
function renderBotsTab(
  onDrag: (source: EpicCanvasDragSourceData | null) => void,
): void {
  const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
  if (handle === null) throw new Error(`${EPIC_ID} is not warm`);
  render(
    <QueryClientProvider client={appQueryClient}>
      <TooltipProvider>
        <EpicSessionContext.Provider value={handle}>
          <EpicSessionHostClientContext.Provider value={client}>
            <EpicViewTabContext.Provider value={tabId}>
              <DragSurface onDrag={onDrag}>
                <Panel />
              </DragSurface>
            </EpicViewTabContext.Provider>
          </EpicSessionHostClientContext.Provider>
        </EpicSessionContext.Provider>
      </TooltipProvider>
    </QueryClientProvider>,
  );
}

function cacheCloudRows(
  rows: ReadonlyArray<{ readonly chatId: string; readonly hostId: string }>,
): void {
  cacheCloudChatList({
    hostId: HOST_ID,
    epicId: EPIC_ID,
    viewerUserId: OWNER_ID,
    chats: rows.map((row) =>
      cloudRowOwnedBy({
        taskId: EPIC_ID,
        chatId: row.chatId,
        ownerUserId: OWNER_ID,
        isOwnedByViewer: true,
        ownerHostId: row.hostId,
      }),
    ),
  });
}

/** Another person's live chat, at the bot's own id and computer. */
function openAnotherOwnersTab(): EpicCanvasTileRef {
  const theirs: EpicCanvasTileRef = {
    id: BOT_ID,
    instanceId: "their-tab",
    type: "chat",
    name: "Another owner's",
    hostId: HOST_ID,
    ownerUserId: "someone-else",
  };
  useEpicCanvasStore.getState().openTileInTab(tabId, theirs);
  return theirs;
}

function sessionHostOfCopies(): string {
  const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
  if (handle === null) throw new Error(`${EPIC_ID} is not warm`);
  return handle.hostId;
}

function canvas() {
  const current = useEpicCanvasStore.getState().canvasByTabId[tabId];
  if (current === undefined) throw new Error("expected the task's canvas");
  return current;
}

/** The tile in front of each pane, left to right. */
function frontTiles(): ReadonlyArray<EpicCanvasTileRef | undefined> {
  return collectPanes(canvas().root).map(
    (pane) => canvas().tilesByInstanceId[pane.activeTabId ?? ""],
  );
}

/** The tile the person is looking at. */
function activeTile(): EpicCanvasTileRef | undefined {
  const panes = collectPanes(canvas().root);
  const active = panes.find((pane) => pane.id === canvas().activePaneId);
  return canvas().tilesByInstanceId[active?.activeTabId ?? ""];
}

describe("a bot's row pressed beside a copy of the other computer's chat", () => {
  it.each([
    {
      known: "the second id is known",
      rows: [
        { chatId: BOT_ID, hostId: OTHER_HOST_ID },
        { chatId: SECOND_ID, hostId: HOST_ID },
      ],
      redirected: [{ chatId: BOT_ID, publicationChatId: SECOND_ID }],
      publishedUnder: SECOND_ID,
    },
    {
      known: "the bot has no second id",
      rows: [{ chatId: BOT_ID, hostId: HOST_ID }],
      redirected: [],
      publishedUnder: BOT_ID,
    },
  ])(
    "opens this computer's copy when $known",
    async ({ rows, redirected, publishedUnder }) => {
      cacheCloudRows(rows);
      cachePublicationTargets({
        hostId: HOST_ID,
        epicId: EPIC_ID,
        chatIds: [BOT_ID, THREAD_ID, AGENT_ID],
        viewerUserId: OWNER_ID,
        redirected,
      });
      openAnotherOwnersTab();
      const otherComputers = makePublishedChatTileRef({
        taskId: EPIC_ID,
        chatId: BOT_ID,
        ownerUserId: OWNER_ID,
        ownerHostId: OTHER_HOST_ID,
        name: "Needle helper",
        // The computer the task's session is served by, as a new copy gets.
        hostId: sessionHostOfCopies(),
      });
      // In the pane a press on a bot's row opens into.
      openInBotsPane(EPIC_ID, { node: otherComputers });
      const held = canvas().tilesByInstanceId[otherComputers.instanceId];
      renderBotsTab(() => undefined);

      fireEvent.click(screen.getByRole("button", { name: "Needle helper" }));

      await waitFor(() => {
        expect(activeTile()).toMatchObject({
          type: "published-chat",
          chatId: publishedUnder,
          ownerUserId: OWNER_ID,
          ownerHostId: HOST_ID,
        });
      });
      expect(canvas().tilesByInstanceId[otherComputers.instanceId]).toBe(held);
    },
  );
});

function pressRow(): void {
  fireEvent.click(screen.getByRole("button", { name: "Needle helper" }));
}

function allTiles(): ReadonlyArray<EpicCanvasTileRef> {
  return Object.values(canvas().tilesByInstanceId).filter(
    (tile) => tile !== undefined,
  );
}

/** The copy that opens where the bot's computer names no second id. */
const COPY_UNDER_FIRST_ID = {
  type: "published-chat",
  chatId: BOT_ID,
  ownerUserId: OWNER_ID,
  ownerHostId: HOST_ID,
};

describe("a bot's row pressed beside another owner's tab, with no second id to be had", () => {
  it("opens the copy under the first id at once where the computer is away", () => {
    const lookup = holdPublicationLookup(EPIC_ID, HOST_ID);
    away.hostId = HOST_ID;
    const theirs = openAnotherOwnersTab();
    renderBotsTab(() => undefined);

    pressRow();

    expect(activeTile()).toMatchObject(COPY_UNDER_FIRST_ID);
    expect(allTiles()).toHaveLength(2);
    expect(canvas().tilesByInstanceId[theirs.instanceId]).toBe(theirs);
    expect(lookup.asked()).toBe(0);
  });

  it.each<{
    readonly end: string;
    readonly code: RpcErrorCode;
    readonly message: string;
  }>([
    {
      end: "the computer refuses the request",
      code: "FORBIDDEN",
      message: "refused",
    },
    {
      end: "the computer lacks the method",
      code: "E_HOST_UNSUPPORTED",
      message: "no such method",
    },
    {
      end: "the request fails",
      code: "RPC_ERROR",
      message: "connection closed",
    },
    {
      end: "the connection gives up on a silent computer",
      code: "RPC_ERROR",
      message: responseTimeoutMessage(30_000),
    },
  ])("opens the copy under the first id once $end", async (ending) => {
    const lookup = holdPublicationLookup(EPIC_ID, HOST_ID);
    const theirs = openAnotherOwnersTab();
    renderBotsTab(() => undefined);

    pressRow();
    await waitFor(() => {
      expect(lookup.asked()).toBe(1);
    });
    expect(allTiles()).toEqual([theirs]);

    await act(async () => {
      lookup.fail(
        new HostRpcError({
          code: ending.code,
          requestId: "lookup",
          method: "epic.listChatPublicationTargets",
          message: ending.message,
          fatalDetails: null,
        }),
      );
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(activeTile()).toMatchObject(COPY_UNDER_FIRST_ID);
    });
    expect(allTiles()).toHaveLength(2);
    expect(canvas().tilesByInstanceId[theirs.instanceId]).toBe(theirs);
  });

  it("gives that copy's tab to the live chat when the computer is back and the row is pressed again", () => {
    holdPublicationLookup(EPIC_ID, HOST_ID);
    away.hostId = HOST_ID;
    const theirs = openAnotherOwnersTab();
    renderBotsTab(() => undefined);
    pressRow();
    const [copyPane] = collectPanes(canvas().root).filter(
      (pane) => !pane.tabInstanceIds.includes(theirs.instanceId),
    );
    const [theirPane] = collectPanes(canvas().root).filter((pane) =>
      pane.tabInstanceIds.includes(theirs.instanceId),
    );
    act(() => {
      useEpicCanvasStore
        .getState()
        .closeCanvasTab(tabId, theirPane.id, theirs.instanceId);
    });

    away.hostId = null;
    pressRow();

    expect(
      collectPanes(canvas().root).map((pane) => [
        pane.id,
        pane.tabInstanceIds.length,
      ]),
    ).toEqual([[copyPane.id, 1]]);
    expect(activeTile()).toMatchObject({
      type: "chat",
      id: BOT_ID,
      hostId: HOST_ID,
    });
  });
});

describe("a bot's row pressed beside a copy saved before the bot moved here", () => {
  it("opens the live chat, and leaves the old computer's copy tab", () => {
    const saved = makePublishedChatTileRef({
      taskId: EPIC_ID,
      chatId: BOT_ID,
      ownerUserId: OWNER_ID,
      ownerHostId: OTHER_HOST_ID,
      name: "Needle helper",
      hostId: sessionHostOfCopies(),
    });
    openInBotsPane(EPIC_ID, { node: saved });
    const held = canvas().tilesByInstanceId[saved.instanceId];
    renderBotsTab(() => undefined);

    pressRow();

    expect(activeTile()).toMatchObject({
      type: "chat",
      id: BOT_ID,
      hostId: HOST_ID,
    });
    expect(allTiles()).toHaveLength(2);
    expect(canvas().tilesByInstanceId[saved.instanceId]).toBe(held);
  });
});

describe("a bot's row with its open still waiting", () => {
  it("asks once and opens one copy for two presses", async () => {
    const lookup = holdPublicationLookup(EPIC_ID, HOST_ID);
    openAnotherOwnersTab();
    renderBotsTab(() => undefined);

    pressRow();
    pressRow();
    await act(async () => {
      lookup.answer([{ chatId: BOT_ID, publicationChatId: SECOND_ID }]);
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(activeTile()).toMatchObject({ chatId: SECOND_ID });
    });
    expect(allTiles()).toHaveLength(2);
    expect(lookup.asked()).toBe(1);
  });

  it("opens the dropped copy in the active pane once the pane it was dropped at has closed", async () => {
    const lookup = holdPublicationLookup(EPIC_ID, HOST_ID);
    const theirs = openAnotherOwnersTab();
    useEpicCanvasStore.getState().openSidePaneTileInTab(tabId, {
      id: "artifact-beside",
      instanceId: "inst-beside",
      type: "spec",
      name: "Beside",
      hostId: HOST_ID,
    });
    const [, beside] = collectPanes(canvas().root);
    const dragged: Array<EpicCanvasDragSourceData | null> = [];
    renderBotsTab((source) => dragged.push(source));
    pickUpWithMouse(screen.getByTestId("task-panel-bot-row"))(document.body);
    const source = dragged.at(0);
    if (source === undefined || source === null) {
      throw new Error("the row started no drag");
    }
    act(() => {
      commitResolvedCanvasDrop(
        {
          source,
          target: {
            kind: "artifact-tab-group-body",
            viewTabId: tabId,
            groupId: beside.id,
            tabCount: 1,
          },
          preview: {
            kind: "artifact-tab-group-body",
            groupId: beside.id,
            position: "right",
          },
        },
        (_epicId, _viewTabId, prepare) => prepare(),
      );
    });

    act(() => {
      useEpicCanvasStore
        .getState()
        .closeCanvasTab(tabId, beside.id, "inst-beside");
    });
    await act(async () => {
      lookup.answer([{ chatId: BOT_ID, publicationChatId: SECOND_ID }]);
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(activeTile()).toMatchObject({
        type: "published-chat",
        chatId: SECOND_ID,
        ownerHostId: HOST_ID,
      });
    });
    expect(collectPanes(canvas().root)).toHaveLength(1);
    expect(allTiles()).toHaveLength(2);
    expect(canvas().tilesByInstanceId[theirs.instanceId]).toBe(theirs);
  });
});

describe("a chat's open still waiting when another header tab of the task comes to the front", () => {
  const SECOND_TAB_ID = "second-header-tab";
  const ROW = {
    id: BOT_ID,
    title: "Needle helper",
    hostId: HOST_ID,
    userId: OWNER_ID,
  };
  const OPENS = [
    {
      pane: "threads",
      open: () => openThread(EPIC_ID, ROW, null),
    },
    {
      pane: "bots",
      open: () =>
        openBotTab(
          EPIC_ID,
          { ...ROW, pendingMove: false },
          sessionHostOfCopies(),
          null,
        ),
    },
  ];

  /** Starts the open with the first header tab in front, then shows the second. */
  function openThenShowTheSecondTab(open: () => void): void {
    openAnotherOwnersTab();
    const store = useEpicCanvasStore.getState();
    store.openEpicTabWithId(SECOND_TAB_ID, EPIC_ID, "Task");
    store.setActiveTab(tabId);
    act(() => {
      open();
    });
    store.setActiveTab(SECOND_TAB_ID);
  }

  const NAMED = [{ chatId: BOT_ID, publicationChatId: SECOND_ID }];

  async function settle(answer: () => void): Promise<void> {
    await act(async () => {
      answer();
      await Promise.resolve();
    });
  }

  it.each(OPENS)(
    "opens the copy in the tab it was asked in, in its $pane pane",
    async ({ pane, open }) => {
      const lookup = holdPublicationLookup(EPIC_ID, HOST_ID);
      openThenShowTheSecondTab(open);
      const second = useEpicCanvasStore.getState().canvasByTabId[SECOND_TAB_ID];

      await settle(() => lookup.answer(NAMED));

      await waitFor(() => {
        const holding = collectPanes(canvas().root).find(
          (candidate) => candidate.role === pane,
        );
        expect(
          canvas().tilesByInstanceId[holding?.activeTabId ?? ""],
        ).toMatchObject({ type: "published-chat", chatId: SECOND_ID });
      });
      expect(useEpicCanvasStore.getState().canvasByTabId[SECOND_TAB_ID]).toBe(
        second,
      );
    },
  );

  it.each(OPENS)(
    "opens nothing in another tab once the one asked in has closed, from the $pane pane's open",
    async ({ open }) => {
      const lookup = holdPublicationLookup(EPIC_ID, HOST_ID);
      openThenShowTheSecondTab(open);
      useEpicCanvasStore.getState().closeTab(tabId);
      const second = useEpicCanvasStore.getState().canvasByTabId[SECOND_TAB_ID];

      await settle(() => lookup.answer(NAMED));

      expect(useEpicCanvasStore.getState().canvasByTabId[SECOND_TAB_ID]).toBe(
        second,
      );
    },
  );
});

describe("a bot's row dragged to the canvas before the second id is known", () => {
  it("drops the copy under the second id at the edge it was dropped on", async () => {
    cacheCloudRows([
      { chatId: BOT_ID, hostId: OTHER_HOST_ID },
      { chatId: SECOND_ID, hostId: HOST_ID },
    ]);
    const lookup = holdPublicationLookup(EPIC_ID, HOST_ID);
    const theirs = openAnotherOwnersTab();
    const [pane] = collectPanes(canvas().root);
    const dragged: Array<EpicCanvasDragSourceData | null> = [];
    renderBotsTab((source) => dragged.push(source));

    const release = pickUpWithMouse(screen.getByTestId("task-panel-bot-row"));
    release(document.body);
    const source = dragged.at(0);
    if (source === undefined || source === null) {
      throw new Error("the row started no drag");
    }
    act(() => {
      commitResolvedCanvasDrop(
        {
          source,
          target: {
            kind: "artifact-tab-group-body",
            viewTabId: tabId,
            groupId: pane.id,
            tabCount: 1,
          },
          preview: {
            kind: "artifact-tab-group-body",
            groupId: pane.id,
            position: "right",
          },
        },
        (_epicId, _viewTabId, prepare) => prepare(),
      );
    });
    await act(async () => {
      lookup.answer([{ chatId: BOT_ID, publicationChatId: SECOND_ID }]);
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(frontTiles()).toEqual([
        theirs,
        expect.objectContaining({
          type: "published-chat",
          chatId: SECOND_ID,
          ownerUserId: OWNER_ID,
          ownerHostId: HOST_ID,
        }),
      ]);
    });
    expect(canvas().tilesByInstanceId[theirs.instanceId]).toBe(theirs);
  });
});
