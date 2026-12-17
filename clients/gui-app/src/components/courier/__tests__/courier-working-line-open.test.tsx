import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/components/ui/tooltip";
import { TabHostContext } from "@/components/epic-canvas/hooks/use-tab-host-id";
import { courierWorker } from "./courier-workers-fixture";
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

// The row's Stop button reads the host runtime, which this press does not use.
vi.mock("@/components/chat/agent-stop-button", () => ({
  AgentStopButton: () => null,
}));

/**
 * A press on an agent's name in a bot's "Working with N agents" list opens
 * that agent's chat as its tab beside the bot and closes the list; it does not
 * switch the bot's own chat to the Detailed view. The line is the real one over
 * a real open task and canvas.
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

beforeEach(() => {
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
});

afterEach(() => {
  cleanup();
  coolAllEpics();
  setWorkingAgentsOpen(EPIC_ID, BOT_ID, false);
});

describe("a press on an agent in the working list", () => {
  it("opens the agent's chat as its own tab beside the bot, closes the list, and leaves the bot's view as it was", async () => {
    // Made after this device first ran this build, so it shows the
    // conversation until the person chooses otherwise.
    const createdAt = Date.now() + 86_400_000;
    warmEpic(EPIC_ID, [
      chatProjection(BOT_ID, {
        chatKind: "bot",
        hostId: TEST_HOST_ID,
        createdAt,
      }),
      chatProjection(AGENT_ID, {
        title: "Integration tests",
        chatKind: "agent",
        parentId: BOT_ID,
        hostId: TEST_HOST_ID,
        createdAt,
      }),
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
    render(
      <TooltipProvider>
        <EpicSessionContext value={handle}>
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
              stopTargets={[]}
              workers={{
                working: [
                  courierWorker(AGENT_ID, {
                    title: "Integration tests",
                    hostId: TEST_HOST_ID,
                  }),
                ],
                failed: [],
              }}
            />
            <Probe />
          </TabHostContext>
        </EpicSessionContext>
      </TooltipProvider>,
    );
    expect(screen.getByTestId("view").textContent).toBe("conversation");

    const user = userEvent.setup();
    const name = screen.getByRole("button", { name: "Integration tests" });
    await user.hover(name);
    expect((await screen.findByRole("tooltip")).textContent).toBe(
      "Integration testsOpen this worker",
    );
    await user.click(name);

    expect(chatTilesOf(tabId)).toEqual([
      { role: "bots", chatId: BOT_ID },
      { role: "threads", chatId: AGENT_ID },
    ]);
    expect(screen.getByTestId("list").textContent).toBe("closed");
    expect(screen.getByTestId("view").textContent).toBe("conversation");
  });
});
