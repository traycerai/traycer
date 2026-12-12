import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import { use } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  __getOpenEpicRegistryForTests,
  EpicSessionContext,
} from "@/lib/registries/epic-session-registry";
import type { EpicStreamClientFactory } from "@/stores/epics/open-epic/store";
import { openStoreForTest } from "@/stores/epics/open-epic/test-support/open-store-for-test";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import {
  DEFAULT_LAYOUT_SNAPSHOT,
  useLayoutStore,
} from "@/stores/layout/layout-store";
import { useLeftPanelStore } from "@/stores/epics/left-panel-store";
import { useTaskPanelStore } from "@/stores/task-bots/task-panel-store";
import { chatProjection } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { TaskRailBotsContext } from "../task-rail-bots-context";
import { TaskRailScope } from "../task-rail-scope";

const EPIC_ID = "rail-scope-epic";
const TAB_ID = "rail-scope-tab";

const noopStreamClientFactory: EpicStreamClientFactory = () => ({
  applyUpdate: () => undefined,
  awareness: () => undefined,
  applyArtifactRoomUpdate: () => undefined,
  artifactRoomAwareness: () => undefined,
  retryMigration: () => undefined,
  close: () => undefined,
});

const openedSessions: Array<{ readonly dispose: () => void }> = [];

function openSession() {
  const handle = openStoreForTest({
    epicId: EPIC_ID,
    userId: null,
    factories: {
      streamClientFactory: noopStreamClientFactory,
      laneSelection: null,
    },
    writeCommand: null,
  });
  const chats = [chatProjection("bot-1", { chatKind: "bot", createdAt: 1 })];
  handle.store.setState({
    chats: {
      allIds: chats.map((chat) => chat.id),
      byId: Object.fromEntries(chats.map((chat) => [chat.id, chat])),
    },
  });
  openedSessions.push(handle);
  return handle;
}

/** What a rail panel reads from the scope. */
function BotsReader() {
  const rail = use(TaskRailBotsContext);
  return (
    <div data-testid="bots-reader">
      {rail === null ? "none" : rail.bots.map((bot) => bot.chat.id).join(",")}
    </div>
  );
}

function renderScope() {
  const handle = openSession();
  render(
    <QueryClientProvider client={new QueryClient()}>
      <TooltipProvider>
        <EpicSessionContext.Provider value={handle}>
          <TaskRailScope epicId={EPIC_ID} tabId={TAB_ID}>
            <BotsReader />
          </TaskRailScope>
        </EpicSessionContext.Provider>
      </TooltipProvider>
    </QueryClientProvider>,
  );
}

function activePanel(): string | undefined {
  return useLeftPanelStore.getState().activePanelIdByTabId[TAB_ID];
}

beforeEach(() => {
  useLayoutStore.setState({ ...DEFAULT_LAYOUT_SNAPSHOT, overrides: {} });
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  useTaskPanelStore.setState(useTaskPanelStore.getInitialState(), true);
  useLeftPanelStore.setState({
    activePanelIdByTabId: { [TAB_ID]: "artifacts" },
    mainCollapsedByTabId: { [TAB_ID]: true },
  });
});

afterEach(() => {
  cleanup();
  for (const handle of openedSessions.splice(0)) handle.dispose();
  __getOpenEpicRegistryForTests().disposeAll();
});

describe("<TaskRailScope />", () => {
  it("gives the rail panels the task's bots", () => {
    renderScope();

    expect(screen.getByTestId("bots-reader").textContent).toBe("bot-1");
  });

  it("opens the panel a pending request names, with its Threads filter, and takes the request", () => {
    useTaskPanelStore
      .getState()
      .requestView(EPIC_ID, { view: "threads", threadFilter: "all" });

    renderScope();

    expect(activePanel()).toBe("threads");
    expect(useLeftPanelStore.getState().isMainCollapsed(TAB_ID)).toBe(false);
    expect(useTaskPanelStore.getState().threadFilterByTabId[TAB_ID]).toBe(
      "all",
    );
    expect(
      useTaskPanelStore.getState().pendingViewByEpicId[EPIC_ID],
    ).toBeUndefined();
  });

  it("opens Agents for a pending Threads request while Threads is switched off", () => {
    useLayoutStore
      .getState()
      .setRegionValues("railThreads", { shown: "hidden" });
    useTaskPanelStore
      .getState()
      .requestView(EPIC_ID, { view: "threads", threadFilter: null });

    renderScope();

    expect(activePanel()).toBe("chats");
    expect(useLeftPanelStore.getState().isMainCollapsed(TAB_ID)).toBe(false);
  });

  it("applies a request that arrives after it mounted", () => {
    renderScope();
    expect(activePanel()).toBe("artifacts");

    act(() => {
      useTaskPanelStore
        .getState()
        .requestView(EPIC_ID, { view: "changes", threadFilter: null });
    });

    expect(activePanel()).toBe("git-diff");
  });

  it("leaves the column alone when nothing is pending", () => {
    renderScope();

    expect(activePanel()).toBe("artifacts");
    expect(useLeftPanelStore.getState().isMainCollapsed(TAB_ID)).toBe(true);
  });
});
