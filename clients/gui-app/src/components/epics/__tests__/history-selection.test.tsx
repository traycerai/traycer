import "./stub-sweep-dialog-host-hooks";

import type { ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { toast } from "sonner";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DeleteTasksDialog } from "@/components/epics/delete-tasks-dialog";
import { HistorySelectionBar } from "@/components/epics/history-selection-bar";
import {
  useHistorySelection,
  type HistorySelectionInput,
} from "@/components/epics/use-history-selection";
import type { HistoryItem } from "@/components/home/data/home-page.data";
import { TooltipProvider } from "@/components/ui/tooltip";
import { holdEpicBatchDelete } from "@/hooks/epic/__tests__/hold-epic-batch-delete";
import type { BatchDeleteEpicVariables } from "@/hooks/epic/use-epic-batch-delete-mutation";
import { DEFAULT_HISTORY_SEARCH } from "@/lib/history-search";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useTaskMoveDialogStore } from "@/stores/task-move/task-move-dialog-store";
import { historyTask } from "./history-item-fixture";

const testState = vi.hoisted(() => ({
  requestUserId: "user-a" as string | null,
  mutate: vi.fn<(variables: BatchDeleteEpicVariables) => void>(),
  openHistory: vi.fn<() => void>(),
}));

const hostClient = {
  getActiveHostId: (): string => "host-test",
  getRequestContextUserId: (): string | null => testState.requestUserId,
};

vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostClient: () => hostClient,
}));

vi.mock(
  "@/hooks/epic/use-epic-batch-delete-mutation",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/hooks/epic/use-epic-batch-delete-mutation")
    >()),
    useEpicBatchDelete: () => ({ isPending: false, mutate: testState.mutate }),
  }),
);

vi.mock("@/hooks/epic/use-task-delete-worktree-candidates-query", () => ({
  useTaskDeleteWorktreeCandidates: () => ({
    candidates: [],
    isError: false,
    isFetching: false,
  }),
}));

vi.mock("@/hooks/host/use-host-directory-list-query", () => ({
  useHostDirectoryList: () => ({ data: [] }),
}));

vi.mock("@/hooks/host/use-reactive-local-host-id", () => ({
  useReactiveLocalHostId: () => "host-test",
}));

vi.mock("@/stores/tabs/system-tab-modal-bridge", () => ({
  getSystemTabModalApi: () => ({ openHistory: testState.openHistory }),
}));

const ALPHA = historyTask("a", "Alpha", {});
const BRAVO = historyTask("b", "Bravo", {});
const CHARLIE = historyTask("c", "Charlie", {});
const DELTA = historyTask("d", "Delta", {});
const ECHO = historyTask("e", "Echo", {});
const FOXTROT = historyTask("f", "Foxtrot", {});
const ALL_SIX = [ALPHA, BRAVO, CHARLIE, DELTA, ECHO, FOXTROT];
const PAGE_ONE = [ALPHA, BRAVO];
const MORE_PAGES = { hasNextPage: true, hasUnloadedItems: true };
const TWO_PAGES = [ALPHA, BRAVO, CHARLIE, DELTA];

/** Answers each page walk when the test says, and null once it is aborted. */
interface PageWalk {
  readonly fetchAllItems: HistorySelectionInput["history"]["fetchAllItems"];
  readonly finish: (items: readonly HistoryItem[] | null) => Promise<void>;
  readonly started: () => number;
}

function pageWalk(): PageWalk {
  const answers: ((items: readonly HistoryItem[] | null) => void)[] = [];
  return {
    fetchAllItems: (signal) =>
      new Promise((resolve) => {
        answers.push(resolve);
        if (signal.aborted) resolve(null);
        else signal.addEventListener("abort", () => resolve(null));
      }),
    finish: async (items) => {
      await act(async () => {
        answers.at(-1)?.(items);
        await Promise.resolve();
      });
    },
    started: () => answers.length,
  };
}

interface Scenario {
  readonly items: readonly HistoryItem[];
  readonly query: string;
  readonly cloudPageUnavailable: boolean;
  readonly history: Partial<HistorySelectionInput["history"]>;
}

function scenario(overrides: Partial<Scenario>): Scenario {
  return {
    items: [ALPHA, BRAVO, CHARLIE],
    query: "",
    cloudPageUnavailable: false,
    history: {},
    ...overrides,
  };
}

function inputFor(current: Scenario): HistorySelectionInput {
  return {
    selectionEnabled: true,
    answersDeleteRetries: true,
    items: current.items,
    worktreesByEpicId: new Map(),
    search: { ...DEFAULT_HISTORY_SEARCH, query: current.query },
    filterUnsupported: null,
    rowsWithheld: false,
    cloudPageUnavailable: current.cloudPageUnavailable,
    poolConfigured: false,
    deletePeerId: null,
    history: {
      isFetching: false,
      hostId: "host-test",
      readPagePeerId: undefined,
      sort: "recent",
      fetchAllItems: () => Promise.resolve(current.items),
      hasNextPage: false,
      hasUnloadedItems: false,
      isFetchingNextPage: false,
      cloudPagePending: false,
      isCountPending: false,
      error: null,
      currentUserId: "user-a",
      localContextMatchKey: "[]",
      ...current.history,
    },
  };
}

function Harness(props: { readonly scenario: Scenario }): ReactNode {
  const selection = useHistorySelection(inputFor(props.scenario));
  const { controls } = selection;
  const sweeping = selection.sweepFlow.epicIds;
  return (
    <>
      {controls.kind === "idle" ? (
        <button type="button" onClick={controls.onStart}>
          Start selecting
        </button>
      ) : (
        <HistorySelectionBar {...controls} />
      )}
      {props.scenario.items.map((item) => (
        <button
          key={item.epicId}
          type="button"
          aria-pressed={selection.selectedIds.has(item.epicId)}
          onClick={() => selection.toggleSelection(item.epicId)}
        >
          {item.title}
        </button>
      ))}
      <DeleteTasksDialog {...selection.deleteDialog} />
      {sweeping === null ? null : <p>Sweeping {sweeping.join(", ")}</p>}
    </>
  );
}

interface MountedHistory {
  readonly queryClient: QueryClient;
  readonly show: (next: Scenario) => void;
  readonly leave: () => void;
}

function mountHistory(initial: Scenario): MountedHistory {
  const queryClient = new QueryClient();
  const tree = (current: Scenario): ReactNode => (
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <Harness scenario={current} />
      </TooltipProvider>
    </QueryClientProvider>
  );
  const view = render(tree(initial));
  return {
    queryClient,
    show: (next: Scenario) => view.rerender(tree(next)),
    leave: view.unmount,
  };
}

function press(name: string): void {
  fireEvent.click(screen.getByRole("button", { name }));
}

function selectTasks(...titles: readonly string[]): void {
  press("Start selecting");
  for (const title of titles) press(title);
}

function isSelected(title: string): boolean {
  return (
    screen.getByRole("button", { name: title }).getAttribute("aria-pressed") ===
    "true"
  );
}

function isDisabled(name: string): boolean {
  return screen.getByRole("button", { name }).hasAttribute("disabled");
}

function expectCount(count: number): void {
  expect(screen.getByText(`${count} selected`)).toBeTruthy();
}

/** Whether a delete or a sweep is open. */
function isAsking(): boolean {
  return (
    screen.queryByTestId("delete-tasks-dialog") !== null ||
    screen.queryByText(/^Sweeping /) !== null
  );
}

function confirmDelete(): void {
  press("Delete");
  fireEvent.click(screen.getByTestId("delete-tasks-confirm"));
}

function startMoving(epicId: string): void {
  useTaskMoveDialogStore.getState().setFrozenTask(epicId, {
    moveId: "move-1",
    toName: "Studio",
    line: "Moving to Studio",
  });
}

function sentDelete(): BatchDeleteEpicVariables {
  expect(testState.mutate).toHaveBeenCalledTimes(1);
  const [variables] = testState.mutate.mock.calls[0];
  return variables;
}

function tryAgainOn(ids: readonly string[]): boolean {
  const leftBehind = sentDelete().leftBehind;
  if (leftBehind === undefined) throw new Error("expected a way to try again");
  let opened = false;
  act(() => {
    opened = leftBehind.onTryAgain(ids);
  });
  return opened;
}

interface SelectAllRun {
  readonly walk: PageWalk;
  readonly paged: (items: readonly HistoryItem[]) => Scenario;
  readonly view: MountedHistory;
}

/** A walk over three pages of two, started from the first. */
async function selectingAll(): Promise<SelectAllRun> {
  const walk = pageWalk();
  const paged = (items: readonly HistoryItem[]): Scenario =>
    scenario({
      items,
      history: {
        fetchAllItems: walk.fetchAllItems,
        ...MORE_PAGES,
      },
    });
  const view = mountHistory(paged(PAGE_ONE));
  press("Start selecting");
  press("Select all");
  // The walk asks for the pages a tick after the press.
  await waitFor(() => expect(walk.started()).toBe(1));
  return { walk, paged, view };
}

beforeEach(() => {
  testState.requestUserId = "user-a";
  testState.mutate.mockReset();
  testState.openHistory.mockReset();
  useAuthStore.setState({ status: "signed-in" });
  useTaskMoveDialogStore.setState({ frozenTasks: new Map() });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  useAuthStore.setState(useAuthStore.getInitialState(), true);
  useTaskMoveDialogStore.setState({ frozenTasks: new Map() });
});

describe("a selection under a changing list", () => {
  it.each([
    {
      name: "still loading",
      unsettled: { history: { isCountPending: true } },
    },
    {
      name: "failed to read",
      unsettled: { history: { error: new Error("offline") } },
    },
    { name: "missing a page", unsettled: { history: MORE_PAGES } },
    {
      name: "missing the cloud's tasks",
      unsettled: { cloudPageUnavailable: true },
    },
  ])(
    "takes out what a filter hides, once its rows are no longer $name",
    ({ unsettled }) => {
      const view = mountHistory(scenario({}));
      selectTasks("Alpha", "Bravo", "Charlie");
      expectCount(3);

      view.show(scenario({ items: [ALPHA], query: "a", ...unsettled }));
      view.show(scenario({ items: [ALPHA, BRAVO], query: "a" }));
      expectCount(2);

      view.show(scenario({}));
      expectCount(2);
      expect(isSelected("Charlie")).toBe(false);
    },
  );

  it("keeps tasks picked under a search when it is cleared, counting each once it is loaded", () => {
    const view = mountHistory(scenario({ items: [ECHO, FOXTROT], query: "o" }));
    selectTasks("Echo", "Foxtrot");
    expectCount(2);

    view.show(scenario({ items: PAGE_ONE, history: MORE_PAGES }));
    expectCount(0);
    expect(isDisabled("Delete")).toBe(true);

    view.show(scenario({ items: [...PAGE_ONE, ECHO], history: MORE_PAGES }));
    expectCount(1);

    view.show(scenario({ items: ALL_SIX }));
    expectCount(2);
    expect([isSelected("Echo"), isSelected("Foxtrot")]).toEqual([true, true]);
  });

  it("counts, deletes and sweeps nothing while a read error stands in for the rows", () => {
    const elsewhere = historyTask("s", "Studio work", {
      chatHostIds: ["studio"],
    });
    const items = [ALPHA, elsewhere];
    const view = mountHistory(scenario({ items }));
    selectTasks("Alpha", "Studio work");
    expect(isDisabled("Sweep worktrees")).toBe(false);

    view.show(scenario({ items, history: { error: new Error("offline") } }));

    expectCount(0);
    expect(["Select all", "Sweep worktrees", "Delete"].map(isDisabled)).toEqual(
      [true, true, true],
    );

    view.show(scenario({ items }));
    expectCount(2);
  });

  it.each([
    {
      name: "delete, once its rows leave one of the tasks out",
      ask: "Delete",
      history: {},
      left: 1,
    },
    {
      name: "delete, once it fails",
      ask: "Delete",
      history: { error: new Error("offline") },
      left: 0,
    },
    {
      name: "sweep, once its rows leave one of the tasks out",
      ask: "Sweep worktrees",
      history: {},
      left: 1,
    },
  ])("while a search loads, closes an open $name", ({ ask, history, left }) => {
    const elsewhere = historyTask("s", "Studio work", {
      chatHostIds: ["studio"],
    });
    const view = mountHistory(scenario({ items: [ALPHA, elsewhere] }));
    selectTasks("Alpha", "Studio work");
    const guess = scenario({
      items: [ALPHA, elsewhere],
      query: "alp",
      history: { isCountPending: true },
    });
    view.show(guess);
    press(ask);
    expect(isAsking()).toBe(true);

    view.show(scenario({ items: [ALPHA], query: "alp", history }));

    expect(isAsking()).toBe(false);
    expectCount(left);
    expect(testState.mutate).not.toHaveBeenCalled();
  });

  it("keeps a delete open when the rows a search brings hold all its tasks", () => {
    const view = mountHistory(scenario({}));
    selectTasks("Alpha", "Bravo");
    view.show(scenario({ query: "a", history: { isCountPending: true } }));
    press("Delete");

    view.show(scenario({ items: PAGE_ONE, query: "a" }));
    fireEvent.click(screen.getByTestId("delete-tasks-confirm"));

    expect(sentDelete().ids).toEqual(["a", "b"]);
  });

  it("keeps every selected task when only the order changes", () => {
    const view = mountHistory(scenario({}));
    selectTasks("Alpha", "Bravo");

    view.show(
      scenario({
        items: [CHARLIE, BRAVO, ALPHA],
        history: { sort: "oldest" },
      }),
    );

    expectCount(2);
    expect([isSelected("Alpha"), isSelected("Bravo")]).toEqual([true, true]);
  });

  it("unticks a selected task while it is being moved, and stops counting it", () => {
    mountHistory(scenario({}));
    selectTasks("Alpha", "Bravo");

    act(() => startMoving("b"));

    expectCount(1);
    expect(isSelected("Bravo")).toBe(false);
  });

  it.each([
    { name: "account", history: { currentUserId: "user-b" } },
    { name: "computer", history: { hostId: "host-other" } },
  ])("ends selecting when the $name changes", ({ history }) => {
    const view = mountHistory(scenario({}));
    selectTasks("Alpha");

    view.show(scenario({ history }));

    expect(
      screen.getByRole("button", { name: "Start selecting" }),
    ).toBeTruthy();
    expect(screen.queryByTestId("history-selection-bar")).toBeNull();
    expect(isSelected("Alpha")).toBe(false);
  });
});

describe("Select all over pages that are not loaded yet", () => {
  it("counts each page as it lands, holds Delete and Sweep, and ends with every task selected", async () => {
    const { walk, paged, view } = await selectingAll();

    expectCount(2);
    expect(isDisabled("Delete")).toBe(true);
    expect(isDisabled("Sweep worktrees")).toBe(true);
    expect(screen.getByRole("button", { name: "Stop" })).toBeTruthy();

    view.show(paged(TWO_PAGES));
    expectCount(4);

    view.show(
      scenario({ items: ALL_SIX, history: { hasUnloadedItems: false } }),
    );
    await walk.finish(ALL_SIX);

    await screen.findByRole("button", { name: "Deselect all" });
    expectCount(6);
    expect(isDisabled("Delete")).toBe(false);
  });

  it("still deselects all while the list refreshes", async () => {
    const current = scenario({});
    const view = mountHistory(current);
    press("Start selecting");
    press("Select all");
    await screen.findByRole("button", { name: "Deselect all" });

    view.show({ ...current, history: { isFetching: true } });
    press("Deselect all");

    expectCount(0);
  });

  it("keeps what is selected on Stop, without saying any task is missing", async () => {
    const { walk, paged, view } = await selectingAll();
    view.show(paged(TWO_PAGES));

    press("Stop");
    await walk.finish(null);

    expectCount(4);
    expect(screen.getByRole("button", { name: "Select all" })).toBeTruthy();
    expect(screen.queryByText("Some tasks couldn't be loaded")).toBeNull();
  });

  it.each([
    {
      name: "a page fails",
      interrupt: async (run: SelectAllRun) => {
        await run.walk.finish(null);
      },
    },
    {
      name: "the search contexts are read again",
      interrupt: async (run: SelectAllRun) => {
        const current = run.paged(PAGE_ONE);
        run.view.show({
          ...current,
          history: { ...current.history, isFetching: true },
        });
        run.view.show(current);
        await Promise.resolve();
      },
    },
  ])(
    "says tasks are missing when $name, and Try again can finish",
    async ({ interrupt }) => {
      const run = await selectingAll();

      await interrupt(run);

      expect(
        await screen.findByText("Some tasks couldn't be loaded"),
      ).toBeTruthy();
      await waitFor(() => expect(isDisabled("Try again")).toBe(false));
      press("Try again");
      await waitFor(() => expect(run.walk.started()).toBe(2));
      run.view.show(
        scenario({ items: ALL_SIX, history: { hasUnloadedItems: false } }),
      );
      await run.walk.finish(ALL_SIX);

      await screen.findByRole("button", { name: "Deselect all" });
      expectCount(6);
      expect(screen.queryByText("Some tasks couldn't be loaded")).toBeNull();
    },
  );

  it.each([
    { name: "Cancel", end: () => press("Cancel") },
    { name: "a confirmed delete", end: confirmDelete },
    {
      name: "unticking every task",
      end: () => {
        press("Alpha");
        press("Bravo");
      },
    },
  ])("does not say so of a selection started after $name", async ({ end }) => {
    const { walk } = await selectingAll();
    await walk.finish(null);
    await screen.findByText("Some tasks couldn't be loaded");

    end();
    press("Alpha");

    expectCount(1);
    expect(screen.queryByText("Some tasks couldn't be loaded")).toBeNull();
    expect(screen.getByRole("button", { name: "Select all" })).toBeTruthy();
  });

  it("keeps the matching tasks when a filter's list is longer than its first page", async () => {
    const { walk, view } = await selectingAll();
    view.show(scenario({ items: ALL_SIX }));
    await walk.finish(ALL_SIX);
    expectCount(6);

    view.show(scenario({ items: PAGE_ONE, query: "a", history: MORE_PAGES }));
    expectCount(2);
    view.show(
      scenario({ items: [ALPHA, BRAVO, CHARLIE, DELTA, ECHO], query: "a" }),
    );
    expectCount(5);

    view.show(scenario({ items: ALL_SIX }));
    expectCount(5);
    expect(isSelected("Foxtrot")).toBe(false);
  });

  it("ends without that message when the filter changes", async () => {
    const { walk, paged, view } = await selectingAll();

    view.show({ ...paged(PAGE_ONE), query: "a" });

    await waitFor(() => expect(isDisabled("Select all")).toBe(false));
    expect(walk.started()).toBe(1);
    expect(screen.queryByText("Some tasks couldn't be loaded")).toBeNull();
  });

  it("never selects or sends a task whose delete or move started during the walk", async () => {
    const { walk, view } = await selectingAll();
    act(() => {
      holdEpicBatchDelete(view.queryClient, ["c"]);
      startMoving("d");
    });
    view.show(
      scenario({ items: ALL_SIX, history: { hasUnloadedItems: false } }),
    );

    await walk.finish(ALL_SIX);

    await screen.findByRole("button", { name: "Deselect all" });
    expectCount(4);
    expect([isSelected("Charlie"), isSelected("Delta")]).toEqual([
      false,
      false,
    ]);
    act(() => useTaskMoveDialogStore.setState({ frozenTasks: new Map() }));
    expect(isSelected("Delta")).toBe(false);
    confirmDelete();
    expect(sentDelete().ids).toEqual(["a", "b", "e", "f"]);
  });
});

describe("confirming a delete of the selection", () => {
  it("sends exactly the selected tasks as the account that selected them, and ends selecting", () => {
    mountHistory(scenario({}));
    selectTasks("Alpha", "Charlie");
    testState.requestUserId = "user-b";

    confirmDelete();

    expect(sentDelete().ids).toEqual(["a", "c"]);
    expect(sentDelete().boundUserId).toBe("user-a");
    expect(screen.queryByTestId("history-selection-bar")).toBeNull();
    expect(screen.queryByTestId("delete-tasks-dialog")).toBeNull();
  });

  it("does not send a task that starts moving under the open dialog, nor leave it selected", () => {
    mountHistory(scenario({}));
    selectTasks("Alpha", "Bravo");
    press("Delete");

    act(() => startMoving("b"));
    fireEvent.click(screen.getByTestId("delete-tasks-confirm"));

    expect(sentDelete().ids).toEqual(["a"]);
    act(() => useTaskMoveDialogStore.setState({ frozenTasks: new Map() }));
    press("Charlie");
    expectCount(1);
    expect(isSelected("Bravo")).toBe(false);
  });

  it("sends only local tasks when the session stops being authorised under the open dialog", () => {
    const local = historyTask("local", "Local notes", { isLocalHome: true });
    mountHistory(scenario({ items: [local, BRAVO] }));
    selectTasks("Local notes", "Bravo");
    press("Delete");

    act(() => {
      useAuthStore.setState({ status: "unverified" });
    });
    fireEvent.click(screen.getByTestId("delete-tasks-confirm"));

    expect(sentDelete().ids).toEqual(["local"]);
  });
});

describe("Try again on the tasks a delete left behind", () => {
  function deleteTwo(): MountedHistory {
    const view = mountHistory(scenario({}));
    selectTasks("Alpha", "Bravo");
    confirmDelete();
    return view;
  }

  it("asks again about those tasks only", () => {
    deleteTwo();

    expect(tryAgainOn(["b"])).toBe(true);

    expect(
      screen.getByRole("dialog", { name: 'Delete "Bravo"?' }),
    ).toBeTruthy();
  });

  it("leaves a selection of other tasks as it is", () => {
    deleteTwo();
    selectTasks("Charlie");
    expect(tryAgainOn(["b"])).toBe(true);

    fireEvent.click(screen.getByTestId("delete-tasks-confirm"));

    expect(testState.mutate.mock.lastCall?.[0].ids).toEqual(["b"]);
    expectCount(1);
    expect(isSelected("Charlie")).toBe(true);
  });

  it.each([
    {
      name: "another account is signed in",
      change: () => {
        testState.requestUserId = "user-b";
      },
    },
    {
      name: "none of them may be deleted now",
      change: () => {
        useAuthStore.setState({ status: "unverified" });
      },
    },
  ])("opens nothing when $name", ({ change }) => {
    deleteTwo();

    act(change);

    expect(tryAgainOn(["b"])).toBe(false);
    expect(screen.queryByTestId("delete-tasks-dialog")).toBeNull();
    expect(testState.openHistory).not.toHaveBeenCalled();
  });

  it("opens History when it is off screen, and asks once History is there", () => {
    const view = deleteTwo();
    view.leave();

    expect(tryAgainOn(["b"])).toBe(true);
    expect(testState.openHistory).toHaveBeenCalledTimes(1);
    mountHistory(scenario({ items: [] }));

    expect(
      screen.getByRole("dialog", { name: 'Delete "Bravo"?' }),
    ).toBeTruthy();
  });

  it("says so when History opens and the task may not be deleted any more", () => {
    const refused = vi.spyOn(toast, "error").mockReturnValue("refused");
    deleteTwo().leave();
    expect(tryAgainOn(["b"])).toBe(true);
    useAuthStore.setState({ status: "unverified" });

    mountHistory(scenario({ items: [] }));

    expect(screen.queryByTestId("delete-tasks-dialog")).toBeNull();
    expect(refused).toHaveBeenCalledExactlyOnceWith(
      "That task can't be deleted right now",
    );
  });
});
