import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/components/ui/tooltip";
import { TabHostContext } from "@/components/epic-canvas/hooks/use-tab-host-id";
import { courierWorker, courierWorkerLists } from "./courier-workers-fixture";
import type { CourierWorker } from "@/components/courier/courier-worker-lists";
import {
  dragWithMouse,
  pickUpWithMouse,
} from "@/components/epic-canvas/dnd/__tests__/drag-gesture-test-support";
import { DragSurface } from "@/components/epic-canvas/dnd/__tests__/drag-surface-test-support";
import type { EpicCanvasDragSourceData } from "@/components/epic-canvas/dnd/dnd";
import { EpicViewTabContext } from "@/components/epic-canvas/view-tab-context";
import { CourierWorkingLine } from "@/components/courier/courier-working-line";
import {
  chatProjection,
  coolAllEpics,
  warmEpic,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import {
  __getOpenEpicRegistryForTests,
  EpicSessionContext,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { collectPanes } from "@/stores/epics/canvas/tile-tree";
import { TEST_HOST_ID } from "@/stores/epics/canvas/__tests__/canvas-test-fixtures";
import { useCourierDetailedView } from "@/stores/courier/courier-detailed-view-store";
import {
  setWorkingAgentsOpen,
  useWorkingAgentsOpen,
} from "@/stores/task-bots/working-agents-open-store";

vi.mock("@/components/courier/worker-models", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/components/courier/worker-models")
  >()),
  WorkerModelsReader: () => null,
}));

// The real button reads the host runtime, which no press here reaches.
vi.mock("@/components/chat/agent-stop-button", () => ({
  AgentStopButton: () => <button type="button">Stop</button>,
}));

/**
 * A press on an agent in a bot's "Working with N agents" list: a click opens
 * that agent's chat as its tab beside the bot and closes the list, and does not
 * switch the bot's own chat to the Detailed view; a drag carries that chat to a
 * pane. The line is the real one over a real open task and canvas.
 */

const EPIC_ID = "epic-working-line-open";
const BOT_ID = "working-bot";
const AGENT_ID = "working-agent";

function View(): string {
  return useCourierDetailedView(BOT_ID) ? "detailed" : "conversation";
}

function Probe() {
  const open = useWorkingAgentsOpen(EPIC_ID, BOT_ID);
  return (
    <>
      <output data-testid="view">
        <View />
      </output>
      <output data-testid="list">{open ? "open" : "closed"}</output>
    </>
  );
}

function chatTilesOf(tabId: string): ReadonlyArray<{
  readonly role: string | undefined;
  readonly chatId: string;
}> {
  const canvas = useEpicCanvasStore.getState().canvasByTabId[tabId];
  if (canvas === undefined || canvas.root === null) return [];
  return collectPanes(canvas.root).flatMap((pane) =>
    pane.tabInstanceIds.flatMap((instanceId) => {
      const ref = canvas.tilesByInstanceId[instanceId];
      return ref === undefined || ref.type !== "chat"
        ? []
        : [{ role: pane.role, chatId: ref.id }];
    }),
  );
}

const AGENT = courierWorker(AGENT_ID, {
  title: "Integration tests",
  hostId: TEST_HOST_ID,
});

beforeEach(() => {
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
});

afterEach(() => {
  cleanup();
  coolAllEpics();
  setWorkingAgentsOpen(EPIC_ID, BOT_ID, false);
});

/** The open list of a bot working with `workers`, each of which it can stop. */
function renderWorkingList(workers: ReadonlyArray<CourierWorker>) {
  // Made after this device first ran this build, so it shows the
  // conversation until the person chooses otherwise.
  const createdAt = Date.now() + 86_400_000;
  warmEpic(EPIC_ID, [
    chatProjection(BOT_ID, {
      chatKind: "bot",
      hostId: TEST_HOST_ID,
      createdAt,
    }),
    ...workers.map((worker) =>
      chatProjection(worker.id, {
        title: worker.title,
        chatKind: "agent",
        parentId: BOT_ID,
        hostId: TEST_HOST_ID,
        createdAt,
        pendingMove: worker.pendingMove,
      }),
    ),
  ]);
  const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
  if (handle === null) throw new Error(`${EPIC_ID} is not warm`);
  handleHostIds.set(handle, TEST_HOST_ID);
  const tabId = useEpicCanvasStore.getState().openEpicTab(EPIC_ID, "Task");
  useEpicCanvasStore.getState().openBotsPaneTileInTab(tabId, {
    id: BOT_ID,
    instanceId: "inst-working-bot",
    type: "chat",
    name: "Bot",
    hostId: TEST_HOST_ID,
  });
  setWorkingAgentsOpen(EPIC_ID, BOT_ID, true);
  const onDrag = vi.fn<(source: EpicCanvasDragSourceData | null) => void>();
  render(
    <DragSurface onDrag={onDrag}>
      <TooltipProvider>
        <EpicSessionContext value={handle}>
          <EpicViewTabContext value={tabId}>
            <TabHostContext value={TEST_HOST_ID}>
              <CourierWorkingLine
                epicId={EPIC_ID}
                chatId={BOT_ID}
                self={{
                  id: BOT_ID,
                  title: "Bot",
                  activity: "turn",
                  hostId: TEST_HOST_ID,
                }}
                working
                stepShown
                stopTargets={workers.map((worker) => ({
                  id: worker.id,
                  title: worker.title,
                  activity: "turn",
                  hostId: TEST_HOST_ID,
                }))}
                workers={{ working: workers, failed: [] }}
              />
              <Probe />
            </TabHostContext>
          </EpicViewTabContext>
        </EpicSessionContext>
      </TooltipProvider>
    </DragSurface>,
  );
  return { tabId, onDrag };
}

function queryRow(workerId: string): HTMLElement | null {
  return document.querySelector<HTMLElement>(`[data-worker-id="${workerId}"]`);
}

function rowOf(workerId: string): HTMLElement {
  const row = queryRow(workerId);
  if (row === null) throw new Error(`no row for ${workerId}`);
  return row;
}

const ROW_PARTS = [
  { part: "the row", find: () => rowOf(AGENT_ID) },
  {
    part: "its title",
    find: () => screen.getByRole("button", { name: "Integration tests" }),
  },
];

describe("a press on an agent in the working list", () => {
  /** The agent's chat is in a tab beside the bot's, and the list is closed. */
  function expectAgentOpened(tabId: string): void {
    expect(chatTilesOf(tabId)).toEqual([
      { role: "bots", chatId: BOT_ID },
      { role: "threads", chatId: AGENT_ID },
    ]);
    expect(screen.getByTestId("list").textContent).toBe("closed");
    expect(screen.getByTestId("view").textContent).toBe("conversation");
  }

  it("opens the agent's chat as its own tab beside the bot, closes the list, and leaves the bot's view as it was", async () => {
    const { tabId } = renderWorkingList([AGENT]);
    expect(screen.getByTestId("view").textContent).toBe("conversation");

    const user = userEvent.setup();
    const name = screen.getByRole("button", { name: "Integration tests" });
    await user.hover(name);
    expect((await screen.findByRole("tooltip")).textContent).toBe(
      "Integration testsOpen this worker",
    );
    await user.click(name);

    expectAgentOpened(tabId);
  });

  it("opens it the same way on a click on the row, which also drags", async () => {
    const { tabId } = renderWorkingList([AGENT]);

    await userEvent.setup().click(rowOf(AGENT_ID));

    expectAgentOpened(tabId);
  });

  it.each(ROW_PARTS)(
    "drags the agent's chat from $part, opening nothing itself",
    ({ find }) => {
      const { tabId, onDrag } = renderWorkingList([AGENT]);

      dragWithMouse(find(), document.body);

      expect(onDrag.mock.calls).toMatchObject([
        [
          {
            kind: "sidebar-node",
            epicId: EPIC_ID,
            viewTabId: tabId,
            hostId: TEST_HOST_ID,
            nodeId: AGENT_ID,
            chatRow: true,
            rowKind: null,
            jump: undefined,
          },
        ],
      ]);
      expect(chatTilesOf(tabId)).toEqual([{ role: "bots", chatId: BOT_ID }]);
      expect(screen.getByTestId("list").textContent).toBe("open");
    },
  );

  it("is never picked up by a press on its Stop", () => {
    const { onDrag } = renderWorkingList([AGENT]);

    dragWithMouse(
      within(rowOf(AGENT_ID)).getByRole("button", { name: "Stop" }),
      document.body,
    );

    expect(onDrag).not.toHaveBeenCalled();
  });

  it("does not drag while the agent's chat is being moved", () => {
    const { onDrag } = renderWorkingList([{ ...AGENT, pendingMove: true }]);

    dragWithMouse(rowOf(AGENT_ID), document.body);

    expect(onDrag).not.toHaveBeenCalled();
    expect(rowOf(AGENT_ID).classList).not.toContain("cursor-grab");
  });

  it("keeps a dragged row mounted while a long list scrolls it out of view", () => {
    // Over 64 workers, the list mounts only the rows in view.
    renderWorkingList(
      courierWorkerLists({ working: 100, waiting: 0, failed: 0 }).working.map(
        (worker) => ({ ...worker, hostId: TEST_HOST_ID }),
      ),
    );
    const list = document.querySelector<HTMLElement>(
      '[data-worker-list="working"]',
    );
    if (list === null) throw new Error("no working list");
    const putDown = pickUpWithMouse(rowOf("turn-1"));

    act(() => {
      list.scrollTop = 80 * 32;
      fireEvent.scroll(list);
    });

    expect(queryRow("turn-0")).toBeNull();
    expect(queryRow("turn-1")).not.toBeNull();
    putDown(document.body);
  });
});
