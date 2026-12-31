import { DndContext } from "@dnd-kit/core";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { EpicViewTabContext } from "@/components/epic-canvas/view-tab-context";
import {
  chatProjection,
  warmEpic,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { BotsDepthView } from "@/components/task-bots/bots-depth/bots-depth-view";
import {
  archived,
  bot,
  cleanupBotsListAfterEach,
  EPIC_ID,
  HOST,
  OWNER,
  resetBotsListBeforeEach,
  thread,
} from "@/components/task-bots/task-panel/__tests__/task-panel-bots-list-test-fixture";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  __getOpenEpicRegistryForTests,
  EpicSessionContext,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { projectTreeSlice } from "@/stores/epics/open-epic/projection-helpers";
import type { ChatProjection } from "@/stores/epics/open-epic/types";
import { useWorkersViewStore } from "@/stores/task-bots/workers-view-store";

const STORED = "traycer-gui-app:workers-view";

function worker(
  id: string,
  parentId: string,
  createdAt: number,
): ChatProjection {
  return chatProjection(id, {
    title: `Worker ${id}`,
    userId: OWNER,
    hostId: HOST,
    chatKind: "agent",
    parentId,
    createdAt,
    updatedAt: createdAt,
  });
}

const CHATS: ChatProjection[] = [
  bot("a", 900),
  worker("lead", "a", 10),
  worker("helper", "lead", 11),
  worker("deep", "helper", 12),
  worker("solo", "a", 13),
  archived(worker("old", "lead", 14)),
  thread("th1", "a", 700),
  worker("under-thread", "th1", 15),
];

const TREE = [
  "Bot a",
  "  Worker lead",
  "    Worker helper",
  "      Worker deep",
  "  Worker solo",
  "  1 archived",
  "  Thread th1",
  "    Worker under-thread",
];

/** The Workers view over the task of `chats`; returns its view tab. */
function mount(chats: ChatProjection[]): string {
  warmEpic(EPIC_ID, chats);
  const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
  if (handle === null) throw new Error(`${EPIC_ID} is not warm`);
  handleHostIds.set(handle, HOST);
  const { artifacts, chats: slice } = handle.store.getState();
  handle.store.setState({
    snapshotLoaded: true,
    chatRecordListAuthoritative: true,
    permissionRole: "editor",
    tree: projectTreeSlice(artifacts, slice),
  });
  const tabId = useEpicCanvasStore.getState().openEpicTab(EPIC_ID, "Task");
  render(
    <QueryClientProvider client={new QueryClient()}>
      <EpicSessionContext.Provider value={handle}>
        <EpicViewTabContext.Provider value={tabId}>
          <DndContext sensors={[]}>
            <TooltipProvider delayDuration={150}>
              <BotsDepthView epicId={EPIC_ID} viewTabId={tabId} />
            </TooltipProvider>
          </DndContext>
        </EpicViewTabContext.Provider>
      </EpicSessionContext.Provider>
    </QueryClientProvider>,
  );
  return tabId;
}

function pick(shape: "3D" | "2D"): void {
  fireEvent.click(screen.getByRole("button", { name: shape }));
}

/** Every line of the tree in order, two spaces deeper under what started it. */
function outline(): string[] {
  const tree = screen.getByTestId("workers-tree");
  return Array.from(
    tree.querySelectorAll(
      '[data-testid="workers-tree-row"], [data-testid="bots-depth-worker"], [data-testid="workers-tree-archived"]',
    ),
    (line) => {
      let depth = -1;
      for (
        let list = line.closest("ul");
        list !== null && tree.contains(list);
        list = list.parentElement?.closest("ul") ?? null
      )
        depth += 1;
      const name =
        line.querySelector(".truncate")?.textContent ?? line.textContent;
      return "  ".repeat(depth) + name;
    },
  );
}

describe("the Workers view in 2D", () => {
  beforeEach(() => resetBotsListBeforeEach());
  afterEach(() => {
    cleanupBotsListAfterEach();
    useWorkersViewStore.setState(useWorkersViewStore.getInitialState(), true);
  });

  it("draws every worker under what started it, in place of the drawing", () => {
    mount(CHATS);
    expect(screen.queryByTestId("workers-tree")).toBeNull();
    pick("2D");

    expect(outline()).toEqual(TREE);
    expect(screen.queryByTestId("bots-depth-drawing")).toBeNull();
    pick("3D");
    expect(screen.getByTestId("bots-depth-drawing")).not.toBeNull();
    expect(screen.queryByTestId("workers-tree")).toBeNull();
  });

  it("opens in 2D again once the app has read back what it stored", async () => {
    mount(CHATS);
    pick("2D");
    const stored = window.localStorage.getItem(STORED);
    if (stored === null) throw new Error("The pick was not stored");
    cleanup();
    useWorkersViewStore.setState(useWorkersViewStore.getInitialState(), true);
    window.localStorage.setItem(STORED, stored);
    await act(async () => {
      await useWorkersViewStore.persist.rehydrate();
    });

    mount(CHATS);
    expect(outline()).toEqual(TREE);
  });

  it("folds a branch to its count and unfolds archived workers, and keeps both across a look at 3D", () => {
    mount(CHATS);
    pick("2D");
    fireEvent.click(screen.getByRole("button", { name: "Under Worker lead" }));
    fireEvent.click(screen.getByTestId("workers-tree-archived"));
    const folded = [
      "Bot a",
      "  Worker lead",
      "  Worker solo",
      "  1 archived",
      "    Worker old",
      "  Thread th1",
      "    Worker under-thread",
    ];
    expect(outline()).toEqual(folded);
    expect(screen.getByText("2 workers")).not.toBeNull();

    pick("3D");
    pick("2D");
    expect(outline()).toEqual(folded);
  });

  it.each([
    ["the bot", "a"],
    ["one archived worker", "old-0"],
  ])("shows archived workers started by %s fifty at a time", (_by, starter) => {
    mount([
      bot("a", 900),
      archived(worker("old-0", "a", 1)),
      ...Array.from({ length: 59 }, (_unused, index) =>
        archived(worker(`old-${String(index + 1)}`, starter, index + 2)),
      ),
    ]);
    pick("2D");
    fireEvent.click(screen.getByRole("button", { name: "60 archived" }));
    expect(screen.getAllByTestId("bots-depth-worker")).toHaveLength(50);
    fireEvent.click(screen.getByRole("button", { name: "Show 10 more" }));
    expect(screen.getAllByTestId("bots-depth-worker")).toHaveLength(60);
    expect(
      screen.queryByRole("button", { name: /^Show \d+ more$/ }),
    ).toBeNull();
  });

  it("lists a pressed bot's workers at the side, and opens a pressed worker's chat", () => {
    const tabId = mount(CHATS);
    pick("2D");
    const tree = within(screen.getByTestId("workers-tree"));
    fireEvent.click(tree.getAllByTestId("workers-tree-row")[0]);
    expect(
      within(screen.getByTestId("bots-depth-workers")).getAllByTestId(
        "bots-depth-worker",
      ),
    ).toHaveLength(6);

    fireEvent.click(tree.getByRole("button", { name: /^Worker helper/ }));
    expect(
      Object.values(
        useEpicCanvasStore.getState().canvasByTabId[tabId]?.tilesByInstanceId ??
          {},
      ).map((tile) => [tile?.type, tile?.id]),
    ).toEqual([["chat", "helper"]]);
  });
});
