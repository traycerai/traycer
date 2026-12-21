/**
 * The work a tap does on the Bots panel of a task at the phone fixture's scale
 * (3,594 records, 34 of them not archived, a chain 421 deep): opening the
 * panel, switching task to it and bringing a chat to the front from it reuse
 * what was derived for the task's current data instead of redoing it over
 * every record. Counts are per-record work, never times.
 */
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { scrollPanelToBottom } from "./task-panel-archive-paging";
import { taskPanelLayout } from "@/components/task-bots/task-panel/__tests__/task-panel-virtual-layout";
import * as failureContext from "@/components/notifications/notification-indicator-context";
import {
  chatProjection,
  coolAllEpics,
  warmEpic,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { TooltipProvider } from "@/components/ui/tooltip";
import * as classify from "@/lib/bots-in-tasks/classify-task-chat";
import {
  __getOpenEpicRegistryForTests,
  EpicSessionContext,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import {
  CHAT_ARCHIVE_VISIBILITY,
  useLeftPanelStore,
} from "@/stores/epics/left-panel-store";
import type { ChatProjection } from "@/stores/epics/open-epic/types";
import { TaskPanel } from "../task-panel";
import { TaskPanelDrawerContext } from "../task-panel-drawer-context";
import * as virtualList from "../task-panel-virtual-list";

const botDeleteGuardSpies = vi.hoisted(() => ({
  botDeletePlan: vi.fn(),
}));
vi.mock("@/lib/task-bots/bot-delete-guard", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/task-bots/bot-delete-guard")>();
  botDeleteGuardSpies.botDeletePlan.mockImplementation(actual.botDeletePlan);
  return {
    ...actual,
    botDeletePlan: botDeleteGuardSpies.botDeletePlan,
  };
});

vi.mock("@tanstack/react-virtual", async (importOriginal) =>
  (
    await import("@/components/task-bots/task-panel/__tests__/task-panel-virtual-layout")
  ).mockReactVirtual(importOriginal),
);
vi.mock("@/hooks/notifications/use-fleet-notification-indicators", () => ({
  useFleetNotificationIndicators: (input: {
    readonly scopes: ReadonlyArray<{
      readonly hostId: string;
      readonly chatIds: ReadonlyArray<string>;
    }>;
  }) =>
    input.scopes.map((scope) => ({
      hostId: scope.hostId,
      chatIds: scope.chatIds,
      dead: false,
      reachable: true,
      data: { epics: {}, chats: {}, complete: true },
      hasAnswer: true,
      isPending: false,
      error: null,
    })),
}));
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => null,
}));
vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostClient: () => ({
    getActiveHostId: () => "host-a",
    onChange: () => () => undefined,
  }),
}));
vi.mock(
  "@/components/epic-canvas/panels/epic-connection-pill",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/components/epic-canvas/panels/epic-connection-pill")
    >()),
    EpicConnectionStatusReader: () => null,
  }),
);
vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-router")>()),
  useNavigate: () => () => Promise.resolve(),
  useRouterState: (options: {
    readonly select: (state: {
      readonly location: { readonly pathname: string };
    }) => unknown;
  }) => options.select({ location: { pathname: "/epics" } }),
}));

const HOST = "host-a";
const OWNER = "owner-user";
const TASK_A = "task-a";
const TASK_SMALL = "task-small";
const TASK_PAGING = "task-paging";

function pad(n: number): string {
  return String(n).padStart(4, "0");
}

/** 3,594 records: 34 live, 3,560 archived, one chain 421 deep. */
function largeTask(): ChatProjection[] {
  const chats: ChatProjection[] = [];
  const base = { userId: OWNER, hostId: HOST, createdAt: 1 };
  for (let i = 0; i < 8; i += 1) {
    chats.push(
      chatProjection(`live-bot-${i}`, {
        ...base,
        title: `Live bot ${i}`,
        chatKind: "bot",
        updatedAt: 10_000 + i,
        createdAt: 1 + i,
      }),
    );
    for (let t = 0; t < 2; t += 1)
      chats.push(
        chatProjection(`live-th-${i}-${t}`, {
          ...base,
          title: `Live thread ${i}.${t}`,
          chatKind: "thread",
          threadOf: `live-bot-${i}`,
          parentId: `live-bot-${i}`,
          updatedAt: 9_000 + t,
        }),
      );
  }
  for (let w = 0; w < 10; w += 1)
    chats.push(
      chatProjection(`live-w-${w}`, {
        ...base,
        title: `Live worker ${w}`,
        chatKind: "agent",
        parentId: `live-bot-${w % 8}`,
        updatedAt: 8_000 + w,
      }),
    );
  // 2,939 archived bots, 200 archived threads under the first 100 of them.
  for (let b = 0; b < 2_939; b += 1)
    chats.push(
      chatProjection(`arch-bot-${pad(b)}`, {
        ...base,
        title: `Conductor ${pad(b)}`,
        chatKind: "bot",
        updatedAt: 5_000,
        archivedAt: 1_000 + b,
      }),
    );
  for (let t = 0; t < 200; t += 1)
    chats.push(
      chatProjection(`arch-th-${pad(t)}`, {
        ...base,
        title: `Archived thread ${t}`,
        chatKind: "thread",
        threadOf: `arch-bot-${pad(Math.floor(t / 2))}`,
        parentId: `arch-bot-${pad(Math.floor(t / 2))}`,
        updatedAt: 4_000,
        archivedAt: 900,
      }),
    );
  // A chain 421 deep: an archived bot and 420 agents, each under the last.
  chats.push(
    chatProjection("deep-bot", {
      ...base,
      title: "Conductor deep",
      chatKind: "bot",
      updatedAt: 5_000,
      archivedAt: 800,
    }),
  );
  for (let d = 0; d < 420; d += 1)
    chats.push(
      chatProjection(`deep-${pad(d)}`, {
        ...base,
        title: `Conductor deep step ${d}`,
        chatKind: "agent",
        parentId: d === 0 ? "deep-bot" : `deep-${pad(d - 1)}`,
        updatedAt: 3_000,
        archivedAt: 700,
      }),
    );
  return chats;
}

function smallTask(): ChatProjection[] {
  return [
    chatProjection("small-bot", {
      userId: OWNER,
      hostId: HOST,
      title: "Small bot",
      chatKind: "bot",
      updatedAt: 1,
    }),
  ];
}

/**
 * Two live bots, the first with 7 archived threads, and 7 archived bots, so a
 * thread page and a scroll each change one part of the list.
 */
function pagingTask(): ChatProjection[] {
  const base = { userId: OWNER, hostId: HOST, createdAt: 1 };
  return [
    chatProjection("page-bot-0", {
      ...base,
      title: "Page bot 0",
      chatKind: "bot",
      updatedAt: 20,
    }),
    chatProjection("page-bot-1", {
      ...base,
      title: "Page bot 1",
      chatKind: "bot",
      updatedAt: 10,
    }),
    ...Array.from({ length: 7 }, (_, index) =>
      chatProjection(`page-th-${index}`, {
        ...base,
        title: `Page thread ${index}`,
        chatKind: "thread",
        threadOf: "page-bot-0",
        parentId: "page-bot-0",
        createdAt: 100 - index,
        archivedAt: 50 + index,
      }),
    ),
    ...Array.from({ length: 7 }, (_, index) =>
      chatProjection(`page-arch-${index}`, {
        ...base,
        title: `Page archived ${index}`,
        chatKind: "bot",
        archivedAt: 900 - index,
      }),
    ),
  ];
}

let queryClient: QueryClient;

function handleOf(epicId: string) {
  const handle = __getOpenEpicRegistryForTests().peek(epicId);
  if (handle === null) throw new Error(`${epicId} is not warm`);
  return handle;
}

/** The phone's drawer, keyed by task as the app keys its panel. */
function Drawer(props: { readonly epicId: string; readonly tabId: string }) {
  return (
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <EpicSessionContext.Provider value={handleOf(props.epicId)}>
          <TaskPanelDrawerContext value={() => undefined}>
            <TaskPanel
              key={props.epicId}
              epicId={props.epicId}
              tabId={props.tabId}
            />
          </TaskPanelDrawerContext>
        </EpicSessionContext.Provider>
      </TooltipProvider>
    </QueryClientProvider>
  );
}

function setArchived(on: boolean): void {
  act(() => {
    useLeftPanelStore
      .getState()
      .setChatArchiveVisibility(
        TASK_A,
        on ? CHAT_ARCHIVE_VISIBILITY.All : CHAT_ARCHIVE_VISIBILITY.Unarchived,
      );
  });
}

type ListRows = Parameters<typeof virtualList.TaskPanelVirtualList>[0]["rows"];

/** `chatTitleKind` reads a drawn row's role: work per row drawn, not per record. */
const DRAWN_ROW_ROLE_READS_MAX = 500;

let classifications: () => number;
let roleReads: () => number;
let failureEntityCounts: number[];
let listRows: ListRows[];
let tabA: string;
let tabSmall: string;
let tabPaging: string;

function resetCounts(): void {
  vi.mocked(classify.classifyTaskChat).mockClear();
  vi.mocked(classify.settledTaskChatRole).mockClear();
  failureEntityCounts.length = 0;
  listRows.length = 0;
}

/** No record is classified; only the rows drawn read their own role. */
function expectNoClassifying(): void {
  expect(classifications()).toBe(0);
  expect(roleReads()).toBeLessThan(DRAWN_ROW_ROLE_READS_MAX);
}

/** The archived bots' rows, and any archived thread's, in order. */
function archivedRowsOf(rows: ListRows): ListRows {
  return rows.filter((row) => row.key.includes("archived"));
}

beforeEach(() => {
  taskPanelLayout.reset();
  // Short enough that the 24 live rows overflow it: the first page of
  // archived bots is revealed by a scroll, not by an empty viewport.
  taskPanelLayout.setViewport(400);
  queryClient = new QueryClient();
  useAuthStore.setState({
    profile: { userId: OWNER, userName: "P", email: "p@example.com" },
  });
  for (const [epicId, chats] of [
    [TASK_A, largeTask()],
    [TASK_SMALL, smallTask()],
    [TASK_PAGING, pagingTask()],
  ] as const) {
    warmEpic(epicId, chats);
    const handle = handleOf(epicId);
    handleHostIds.set(handle, HOST);
    handle.store.setState({ snapshotLoaded: true, permissionRole: "editor" });
  }
  tabA = useEpicCanvasStore.getState().openEpicTab(TASK_A, "A");
  tabSmall = useEpicCanvasStore.getState().openEpicTab(TASK_SMALL, "Small");
  tabPaging = useEpicCanvasStore.getState().openEpicTab(TASK_PAGING, "Paging");

  const classifyCalls = vi.spyOn(classify, "classifyTaskChat");
  const settledCalls = vi.spyOn(classify, "settledTaskChatRole");
  classifications = () => classifyCalls.mock.calls.length;
  roleReads = () => settledCalls.mock.calls.length;
  failureEntityCounts = [];
  listRows = [];
  const realFailures = failureContext.useChatFailures;
  vi.spyOn(failureContext, "useChatFailures").mockImplementation((entities) => {
    failureEntityCounts.push(entities.length);
    return realFailures(entities);
  });
  const realList = virtualList.TaskPanelVirtualList;
  vi.spyOn(virtualList, "TaskPanelVirtualList").mockImplementation((props) => {
    listRows.push(props.rows);
    return realList(props);
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  coolAllEpics();
  queryClient.clear();
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  useLeftPanelStore.setState({ chatArchiveVisibilityByEpicId: {} });
  useAuthStore.setState({ profile: null });
});

function openPanel(epicId: string, tabId: string): ReactNode {
  return <Drawer epicId={epicId} tabId={tabId} />;
}

describe("the Bots panel of a 3,594-record task", () => {
  it("reuses the task's derived data when the panel is opened again", () => {
    setArchived(true);
    const first = render(openPanel(TASK_A, tabA));
    expect(screen.getAllByTestId("task-panel-bot-row").length).toBeGreaterThan(
      0,
    );
    const firstArchived = archivedRowsOf(listRows[listRows.length - 1]);
    expect(firstArchived).toHaveLength(3);
    first.unmount();

    resetCounts();
    setArchived(false);
    render(openPanel(TASK_A, tabA)).unmount();
    expectNoClassifying();

    resetCounts();
    setArchived(true);
    render(openPanel(TASK_A, tabA));
    expectNoClassifying();
    expect(failureEntityCounts.length).toBeGreaterThan(0);
    expect(Math.max(...failureEntityCounts)).toBeLessThanOrEqual(34);
    const secondArchived = archivedRowsOf(listRows[listRows.length - 1]);
    expect(secondArchived).toHaveLength(firstArchived.length);
    secondArchived.forEach((row, index) => {
      expect(row).toBe(firstArchived[index]);
    });
  });

  it("classifies nothing when the person switches to it from another task", () => {
    setArchived(true);
    render(openPanel(TASK_A, tabA)).unmount();

    const view = render(openPanel(TASK_SMALL, tabSmall));
    expect(screen.getAllByTestId("task-panel-bot-row")).toHaveLength(1);
    resetCounts();
    view.rerender(openPanel(TASK_A, tabA));
    expect(archivedRowsOf(listRows[listRows.length - 1])).toHaveLength(3);
    expectNoClassifying();
  });

  it("brings a chat to the front without rebuilding the list's rows", () => {
    setArchived(true);
    render(openPanel(TASK_A, tabA));
    const nameOf = (botId: string): HTMLElement => {
      const row = screen
        .getAllByTestId("task-panel-bot-row")
        .find((candidate) => candidate.dataset.chatId === botId);
      if (row === undefined) throw new Error(`${botId} is not drawn`);
      return within(row).getByRole("button", { name: /^Live bot/ });
    };
    /**
     * A bot with threads draws its in-front fill on the wrapper around the
     * row's right-click menu host.
     */
    const filledBots = (): string[] =>
      screen
        .getAllByTestId("task-panel-bot-row")
        .filter((row) =>
          row
            .closest('[data-testid^="task-panel-bot-menu-host-"]')
            ?.parentElement?.classList.contains("bg-foreground/6"),
        )
        .map((row) => row.dataset.chatId ?? "");
    const click = (botId: string): void => {
      fireEvent.click(nameOf(botId));
    };

    resetCounts();
    click("live-bot-1");
    click("live-bot-2");
    expect(filledBots()).toEqual(["live-bot-2"]);

    const before = listRows[listRows.length - 1];
    click("live-bot-1");
    expect(filledBots()).toEqual(["live-bot-1"]);
    expectNoClassifying();
    expect(listRows[listRows.length - 1]).toBe(before);
  });

  it("runs zero botDeletePlan scans on unrelated store notifications while every menu is closed", () => {
    render(openPanel(TASK_A, tabA));
    expect(screen.getAllByTestId("task-panel-bot-row").length).toBeGreaterThan(
      0,
    );
    botDeleteGuardSpies.botDeletePlan.mockClear();

    const handle = __getOpenEpicRegistryForTests().peek(TASK_A);
    if (handle === null) throw new Error(`${TASK_A} is not warm`);
    for (let step = 0; step < 5; step += 1) {
      act(() => {
        handle.store.setState((state) => ({
          chats: { ...state.chats },
        }));
      });
    }

    expect(botDeleteGuardSpies.botDeletePlan).not.toHaveBeenCalled();
  });

  it("keeps the rows a thread page or a root scroll does not change", () => {
    act(() => {
      useLeftPanelStore
        .getState()
        .setChatArchiveVisibility(TASK_PAGING, CHAT_ARCHIVE_VISIBILITY.All);
    });
    taskPanelLayout.setViewport(120);
    render(openPanel(TASK_PAGING, tabPaging));
    const rowsNow = (): Map<string, ListRows[number]> =>
      new Map(listRows[listRows.length - 1].map((row) => [row.key, row]));
    const unchanged = (
      before: Map<string, ListRows[number]>,
      after: Map<string, ListRows[number]>,
      changing: (key: string) => boolean,
    ): void => {
      const kept = [...before.keys()].filter((key) => !changing(key));
      expect(kept.length).toBeGreaterThan(0);
      for (const key of kept) expect(after.get(key)).toBe(before.get(key));
    };

    const first = rowsNow();
    fireEvent.click(
      screen.getByRole("button", { name: "Show more threads for Page bot 0" }),
    );
    const paged = rowsNow();
    expect(paged.size).toBeGreaterThan(first.size);
    unchanged(
      first,
      paged,
      (key) =>
        key.startsWith("archived-thread:") ||
        key.startsWith("more-threads:") ||
        key.startsWith("archived-threads:"),
    );

    scrollPanelToBottom();
    const scrolled = rowsNow();
    expect(
      [...scrolled.keys()].filter((key) => key.startsWith("archived:")).length,
    ).toBeGreaterThan(
      [...paged.keys()].filter((key) => key.startsWith("archived:")).length,
    );
    unchanged(paged, scrolled, () => false);
  });
});
