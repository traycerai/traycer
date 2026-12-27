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
import { afterEach, beforeEach, describe, expect, it } from "vitest";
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
import { openInBotsPane } from "@/lib/bots-in-tasks/open-task-pane";
import { TaskPanelBotsTab } from "../task-panel-bots-tab";
import { useOpenTaskBots } from "../use-task-bots";

const OTHER_HOST_ID = "other-computer";
const SECOND_ID = `${BOT_ID}-carried-on`;

beforeEach(() => {
  signInViewer(OWNER_ID);
  holdChatRecordRefs(EPIC_ID, BOT_ID, HOST_ID, [OWNER_ID]);
});

afterEach(() => {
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
