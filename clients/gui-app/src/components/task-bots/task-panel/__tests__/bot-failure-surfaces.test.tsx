/**
 * A bot's Failed on the surfaces that show it, mounted as the app mounts them,
 * with no indicator provider of the test's own: the task panel and the phone's
 * open-tabs menu ask each host about the task's chats, as a classic chat row
 * does, and read a host-reported failed turn from that answer. Only the
 * indicator queries (the per-host query and the fleet's batch), the seams
 * every surface's test replaces, answer for the host. And the phone menu tells a tile's chat by its host as well as
 * its id.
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
import { taskPanelLayout } from "@/components/task-bots/task-panel/__tests__/task-panel-virtual-layout";
import type {
  HostNotificationsIndicatorState,
  HostNotificationsIndicatorStateResponse,
} from "@traycer/protocol/host/notifications/contracts";
import { makePublishedChatTileRef } from "@/stores/epics/canvas/tile-schema/published-chat-tile";
import { useAuthStore } from "@/stores/auth/auth-store";
import { mountLiveSurface } from "@/lib/chats/__tests__/mounted-surface-fixtures";
import { MobileOpenTabsMenu } from "@/components/epic-canvas/mobile/mobile-open-tabs-menu";
import {
  chatProjection,
  coolAllEpics,
  warmEpic,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  __getOpenEpicRegistryForTests,
  EpicSessionContext,
} from "@/lib/registries/epic-session-registry";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import {
  __resetHostNotificationsStoreForTests,
  useHostNotificationsStore,
} from "@/stores/notifications/host-notifications-store";
import { useAgentActivityStore } from "@/stores/agent-activity-store";
import { useAppLocalNotificationsStore } from "@/stores/notifications/app-local-notifications-store";
import { TaskPanel } from "../task-panel";
import { drawn, drawnByTestId } from "./bot-marks-queries";

/** The activity words the marks under `root` draw. */
function wordsIn(root: HTMLElement): string[] {
  return drawnByTestId(root, "bot-activity-word").map(
    (word) => word.textContent,
  );
}

vi.mock("@tanstack/react-virtual", async (importOriginal) =>
  (
    await import("@/components/task-bots/task-panel/__tests__/task-panel-virtual-layout")
  ).mockReactVirtual(importOriginal),
);

/** Each host's answer to the indicator query, by host id. */
const answers = vi.hoisted(() => ({
  byHost: new Map<string, HostNotificationsIndicatorStateResponse>(),
}));

// The surfaces read the fleet's batch, one entry per host scope: each host
// answers for the chats asked of it.
vi.mock("@/hooks/notifications/use-fleet-notification-indicators", () => ({
  useFleetNotificationIndicators: (input: {
    readonly scopes: ReadonlyArray<{
      readonly hostId: string;
      readonly chatIds: ReadonlyArray<string>;
    }>;
  }) =>
    input.scopes.map((scope) => {
      const chats = answers.byHost.get(scope.hostId)?.chats ?? {};
      return {
        hostId: scope.hostId,
        chatIds: scope.chatIds,
        dead: false,
        reachable: true,
        data: {
          epics: {},
          chats: Object.fromEntries(
            scope.chatIds.flatMap((chatId) =>
              Object.hasOwn(chats, chatId) ? [[chatId, chats[chatId]]] : [],
            ),
          ),
          complete: true,
        },
        hasAnswer: true,
        isPending: false,
        error: null,
      };
    }),
}));

vi.mock(
  "@/hooks/notifications/use-host-notification-indicators-query",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/hooks/notifications/use-host-notification-indicators-query")
    >()),
    useHostNotificationIndicators: (args: {
      readonly hostId: string | null;
    }) => ({
      data: answers.byHost.get(args.hostId ?? "") ?? {
        epics: {},
        chats: {},
        complete: true,
      },
      hasAnswer: true,
      isPending: false,
      isFetching: false,
      error: null,
      refetch: () => Promise.resolve(),
      hostId: args.hostId,
    }),
  }),
);

// No host runtime is mounted: the panel frame's connection reading asks for
// none, as the strip's own test has it.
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

// The panel's More menu reads the task's connection, which needs a host
// runtime; nothing here is about it.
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

const EPIC_ID = "epic-failures";
const BOT_ID = "c-bot";
const HOST_A = "host-a";
const HOST_B = "host-b";

const FAILED_TURN: HostNotificationsIndicatorState = {
  pendingFork: false,
  pendingApproval: false,
  pendingInterview: false,
  unreadFailure: true,
  unreadDone: false,
  unreadCount: 1,
};

/** `hostId` reports an unread failed turn on `chatId`. */
function hostReportsFailure(hostId: string, chatId: string): void {
  const answer: HostNotificationsIndicatorStateResponse = {
    epics: {},
    chats: { [chatId]: FAILED_TURN },
    complete: true,
  };
  answers.byHost.set(hostId, answer);
}

function warmTask(): void {
  warmEpic(EPIC_ID, [
    chatProjection(BOT_ID, {
      title: "Deploy checker",
      parentId: null,
      chatKind: "bot",
      hostId: HOST_A,
      updatedAt: 1,
    }),
  ]);
}

let queryClient: QueryClient;

function Providers(props: { readonly children: ReactNode }): ReactNode {
  const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
  if (handle === null) throw new Error(`${EPIC_ID} is not warm`);
  return (
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <EpicSessionContext.Provider value={handle}>
          {props.children}
        </EpicSessionContext.Provider>
      </TooltipProvider>
    </QueryClientProvider>
  );
}

/** The task's tab in the canvas, with `chatId`'s tile served by `tileHostId`. */
function openTaskWithTile(chatId: string, tileHostId: string): string {
  const canvas = useEpicCanvasStore.getState();
  const tabId =
    canvas.resolveTabIdForEpic(EPIC_ID) ?? canvas.openEpicTab(EPIC_ID, "Task");
  useEpicCanvasStore.getState().openTileInTab(tabId, {
    id: chatId,
    instanceId: `inst-${chatId}-${tileHostId}`,
    type: "chat",
    name: "Deploy checker",
    hostId: tileHostId,
  });
  return tabId;
}

/** The task's tab in the canvas, with the bot's tile served by `tileHostId`. */
function openTaskWithChatTile(tileHostId: string): string {
  return openTaskWithTile(BOT_ID, tileHostId);
}

function resetCanvas(): void {
  act(() => {
    useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  });
}

function openMenu(): Promise<HTMLElement> {
  const trigger = screen.getByRole("button", { name: "Open tabs" });
  fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false });
  fireEvent.click(trigger);
  return screen.findByTestId("mobile-open-tabs");
}

beforeEach(() => {
  taskPanelLayout.reset();
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  answers.byHost.clear();
});

afterEach(() => {
  cleanup();
  useAuthStore.setState({ profile: null });
  coolAllEpics();
  queryClient.clear();
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  useAgentActivityStore.setState({ byHost: new Map() });
  __resetHostNotificationsStoreForTests();
  act(() => {
    useAppLocalNotificationsStore.getState().reset();
    useAppLocalNotificationsStore.getState().deactivateIdentity();
  });
});

describe("a bot's Failed, on the surfaces the app mounts", () => {
  it("the task panel reads a failed turn its bot's host reports", () => {
    warmTask();
    hostReportsFailure(HOST_A, BOT_ID);
    const tabId = openTaskWithChatTile(HOST_A);

    render(<TaskPanel epicId={EPIC_ID} tabId={tabId} />, {
      wrapper: Providers,
    });

    const row = screen.getByTestId("task-panel-bot-row");
    expect(row.getAttribute("data-chat-id")).toBe(BOT_ID);
    expect(drawnByTestId(row, "side-tab-failed-chip")).toHaveLength(1);
  });

  it("the task panel does not read another host's failed turn of a chat with the same id", () => {
    warmTask();
    hostReportsFailure(HOST_B, BOT_ID);
    const tabId = openTaskWithChatTile(HOST_A);

    render(<TaskPanel epicId={EPIC_ID} tabId={tabId} />, {
      wrapper: Providers,
    });

    expect(
      drawnByTestId(
        screen.getByTestId("task-panel-bot-row"),
        "side-tab-failed-chip",
      ),
    ).toHaveLength(0);
  });

  it("the phone's open-tabs menu reads a failed turn its bot's host reports", async () => {
    warmTask();
    hostReportsFailure(HOST_A, BOT_ID);
    const tabId = openTaskWithChatTile(HOST_A);

    render(
      <MobileOpenTabsMenu
        epicId={EPIC_ID}
        tabId={tabId}
        trigger={<button type="button">Open tabs</button>}
        control={null}
      />,
      { wrapper: Providers },
    );

    expect(
      drawnByTestId(await openMenu(), "side-tab-failed-chip"),
    ).toHaveLength(1);
  });

  it("the phone's open-tabs menu does not show host A's failure on a tile of the same chat id served by host B", async () => {
    warmTask();
    act(() => {
      const local = useAppLocalNotificationsStore.getState();
      local.activateIdentity("viewer");
      local.upsert({
        id: "stream-failed",
        originHostId: HOST_A,
        updatedAt: 10,
        readAt: null,
        kind: "stream.transport.error",
        sourceRef: null,
        payload: { kind: "chat", epicId: EPIC_ID, chatId: BOT_ID },
        message: "The connection to the chat dropped",
        detail: null,
      });
    });

    const onA = openTaskWithChatTile(HOST_A);
    render(
      <MobileOpenTabsMenu
        epicId={EPIC_ID}
        tabId={onA}
        trigger={<button type="button">Open tabs</button>}
        control={null}
      />,
      { wrapper: Providers },
    );
    expect(
      drawnByTestId(await openMenu(), "side-tab-failed-chip"),
    ).toHaveLength(1);
    cleanup();
    act(() => {
      useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
    });

    const onB = openTaskWithChatTile(HOST_B);
    render(
      <MobileOpenTabsMenu
        epicId={EPIC_ID}
        tabId={onB}
        trigger={<button type="button">Open tabs</button>}
        control={null}
      />,
      { wrapper: Providers },
    );
    expect(
      drawnByTestId(await openMenu(), "side-tab-failed-chip"),
    ).toHaveLength(0);
  });

  it("the phone's open-tabs menu shows a failed thread on its own tab only, and only on a tile served by its host", async () => {
    const threadId = "c-thread";
    warmEpic(EPIC_ID, [
      chatProjection(BOT_ID, {
        title: "Deploy checker",
        parentId: null,
        chatKind: "bot",
        hostId: null,
        updatedAt: 1,
      }),
      chatProjection(threadId, {
        title: "Why the deploy failed",
        chatKind: "thread",
        threadOf: BOT_ID,
        hostId: HOST_A,
        updatedAt: 2,
      }),
    ]);
    hostReportsFailure(HOST_A, threadId);

    renderMenu(openTaskWithTile(BOT_ID, HOST_A));
    expect(
      drawnByTestId(await openMenu(), "side-tab-failed-chip"),
    ).toHaveLength(0);
    cleanup();
    resetCanvas();

    renderMenu(openTaskWithTile(threadId, HOST_B));
    expect(
      drawnByTestId(await openMenu(), "side-tab-failed-chip"),
    ).toHaveLength(0);
    cleanup();
    resetCanvas();

    renderMenu(openTaskWithTile(threadId, HOST_A));
    expect(
      drawnByTestId(await openMenu(), "side-tab-failed-chip"),
    ).toHaveLength(1);
  });
});

/** `hostId` reports `turn` as in a turn and `background` as working with none. */
function hostReportsActivity(
  hostId: string,
  turn: ReadonlyArray<string>,
  background: ReadonlyArray<string>,
): void {
  act(() => {
    useAgentActivityStore.setState((state) => {
      const next = new Map(state.byHost);
      next.set(hostId, {
        servedBy: null,
        connectionStatus: "open",
        cloudSyncStatus: null,
        byEpic: new Map([
          [
            EPIC_ID,
            {
              working: new Set([...turn, ...background]),
              turn: new Set(turn),
              doing: new Map<string, string>(),
            },
          ],
        ]),
        stateFrameSeenThisEpoch: true,
        settled: true,
      });
      return { byHost: next };
    });
  });
}

function renderMenu(tabId: string): void {
  render(
    <MobileOpenTabsMenu
      epicId={EPIC_ID}
      tabId={tabId}
      trigger={<button type="button">Open tabs</button>}
      control={null}
    />,
    { wrapper: Providers },
  );
}

function warmTaskWithWorkers(): void {
  warmEpic(EPIC_ID, [
    chatProjection(BOT_ID, {
      title: "Deploy checker",
      parentId: null,
      chatKind: "bot",
      hostId: HOST_A,
      updatedAt: 1,
    }),
    ...["w1", "w2", "w3"].map((id) =>
      chatProjection(id, {
        title: `Worker ${id}`,
        chatKind: "agent",
        parentId: BOT_ID,
        hostId: HOST_A,
        updatedAt: 2,
      }),
    ),
  ]);
}

describe("a bot's marks in the phone's open-tabs menu", () => {
  it("says Working with no worker count while its workers run, and Waiting while they only wait", async () => {
    warmTaskWithWorkers();
    hostReportsActivity(HOST_A, ["w1", "w2", "w3"], []);
    renderMenu(openTaskWithChatTile(HOST_A));

    const menu = await openMenu();
    expect(wordsIn(menu)).toEqual(["Working"]);
    expect(menu.textContent).not.toMatch(/worker/i);
    cleanup();

    hostReportsActivity(HOST_A, [], ["w1", "w2"]);
    renderMenu(openTaskWithChatTile(HOST_A));
    const waiting = await openMenu();
    expect(wordsIn(waiting)).toEqual(["Waiting"]);
    expect(waiting.textContent).not.toMatch(/worker/i);
  });

  it.each([
    ["Working", [BOT_ID], []],
    ["Waiting", [], [BOT_ID]],
  ] as const)(
    "shows a hostless bot's %s on its tile whichever host serves it, and never its thread's failure",
    async (word, turn, background) => {
      const threadId = "c-thread";
      warmEpic(EPIC_ID, [
        chatProjection(BOT_ID, {
          title: "Deploy checker",
          parentId: null,
          chatKind: "bot",
          hostId: null,
          updatedAt: 1,
        }),
        chatProjection(threadId, {
          title: "Why the deploy failed",
          chatKind: "thread",
          threadOf: BOT_ID,
          hostId: HOST_A,
          updatedAt: 2,
        }),
      ]);
      hostReportsFailure(HOST_A, threadId);
      hostReportsActivity(HOST_A, turn, background);

      renderMenu(openTaskWithChatTile(HOST_B));
      const onB = await openMenu();
      expect(wordsIn(onB)).toEqual([word]);
      expect(drawnByTestId(onB, "side-tab-failed-chip")).toHaveLength(0);
      cleanup();
      resetCanvas();

      renderMenu(openTaskWithChatTile(HOST_A));
      const onA = await openMenu();
      expect(wordsIn(onA)).toEqual([word]);
      expect(drawnByTestId(onA, "side-tab-failed-chip")).toHaveLength(0);
    },
  );

  it("keeps a thread's Working and failure off its bot's tile, and on the thread's own", async () => {
    const threadId = "c-thread";
    warmEpic(EPIC_ID, [
      chatProjection(BOT_ID, {
        title: "Deploy checker",
        parentId: null,
        chatKind: "bot",
        hostId: HOST_A,
        updatedAt: 1,
      }),
      chatProjection(threadId, {
        title: "Why the deploy failed",
        chatKind: "thread",
        threadOf: BOT_ID,
        hostId: HOST_A,
        updatedAt: 2,
      }),
    ]);
    hostReportsFailure(HOST_A, threadId);
    hostReportsActivity(HOST_A, [threadId], []);

    renderMenu(openTaskWithTile(BOT_ID, HOST_A));
    const botMenu = await openMenu();
    expect(wordsIn(botMenu)).not.toContain("Working");
    expect(drawn(botMenu, ".working-dots")).toHaveLength(0);
    expect(drawnByTestId(botMenu, "side-tab-failed-chip")).toHaveLength(0);
    cleanup();
    resetCanvas();

    renderMenu(openTaskWithTile(threadId, HOST_A));
    const threadMenu = await openMenu();
    expect(threadMenu.textContent).toContain("Working");
    expect(drawnByTestId(threadMenu, "side-tab-failed-chip")).toHaveLength(1);
  });

  it("shows Failed beside Working for the bot's own failure on a tile of its host", async () => {
    warmTask();
    hostReportsFailure(HOST_A, BOT_ID);
    hostReportsActivity(HOST_A, [BOT_ID], []);
    renderMenu(openTaskWithChatTile(HOST_A));

    const menu = await openMenu();
    expect(wordsIn(menu)).toEqual(["Working"]);
    expect(drawnByTestId(menu, "side-tab-failed-chip")).toHaveLength(1);
  });

  it("shows Needs you beside the activity for a bot that waits on the person", async () => {
    warmTask();
    act(() => {
      useHostNotificationsStore.getState().applySnapshot({
        attention: { entries: [], nextCursor: null },
        recent: {
          entries: [
            {
              id: "approval-1",
              updatedAt: 10,
              readAt: null,
              kind: "approval.requested",
              sourceRef: "approval-1",
              severity: "needs_action",
              outcome: null,
              resolvedAt: null,
              epicId: EPIC_ID,
              chatId: BOT_ID,
              payload: {
                kind: "approval",
                epicId: EPIC_ID,
                chatId: BOT_ID,
                chatTitle: "Deploy checker",
                taskTitle: "Task",
                approvalId: "approval-1",
              },
            },
          ],
          nextCursor: null,
        },
        summary: { unreadCount: 1, attentionCount: 0 },
      });
    });
    hostReportsActivity(HOST_A, [BOT_ID], []);
    renderMenu(openTaskWithChatTile(HOST_A));

    const menu = await openMenu();
    expect(wordsIn(menu)).toEqual(["Working"]);
    expect(within(menu).getByTestId("bot-needs-you-label")).toBeTruthy();
  });
});

describe("an untitled thread nobody wrote in", () => {
  const THREAD_ID = "c-untitled-thread";

  function warmUntitledThread(): void {
    warmEpic(EPIC_ID, [
      chatProjection(BOT_ID, {
        title: "Deploy checker",
        parentId: null,
        chatKind: "bot",
        hostId: HOST_A,
        updatedAt: 1,
      }),
      chatProjection(THREAD_ID, {
        title: "",
        chatKind: "thread",
        threadOf: BOT_ID,
        hostId: HOST_A,
        updatedAt: 2,
      }),
    ]);
  }

  it.each([
    ["Working", [BOT_ID], []],
    ["Waiting", [], [BOT_ID]],
    ["at rest", [], []],
  ] as const)(
    "leaves its failure off its bot's row and menu tile while the bot is %s",
    async (_name, turn, background) => {
      warmUntitledThread();
      hostReportsFailure(HOST_A, THREAD_ID);
      hostReportsActivity(HOST_A, turn, background);

      const tabId = openTaskWithChatTile(HOST_A);
      render(<TaskPanel epicId={EPIC_ID} tabId={tabId} />, {
        wrapper: Providers,
      });
      const row = screen.getByTestId("task-panel-bot-row");
      expect(drawnByTestId(row, "side-tab-failed-chip")).toHaveLength(0);
      expect(screen.queryByTestId("task-panel-thread-row")).toBeNull();
      cleanup();

      renderMenu(openTaskWithChatTile(HOST_A));
      expect(
        drawnByTestId(await openMenu(), "side-tab-failed-chip"),
      ).toHaveLength(0);
    },
  );

  it("shows its failure and its first turn on its own tile, which no Bots row lists yet", async () => {
    warmUntitledThread();
    hostReportsFailure(HOST_A, THREAD_ID);
    hostReportsActivity(HOST_A, [THREAD_ID], []);

    renderMenu(openTaskWithTile(THREAD_ID, HOST_A));
    const menu = await openMenu();
    expect(drawnByTestId(menu, "side-tab-failed-chip")).toHaveLength(1);
    expect(menu.textContent).toContain("Working");
  });
});

describe("a teammate's published copy of a chat in the phone's open-tabs menu", () => {
  const THREAD_ID = "c-shared-thread";
  const VIEWER = "viewer-user";

  function warmFailedThread(threadOwner: string | null): void {
    warmEpic(EPIC_ID, [
      chatProjection(BOT_ID, {
        title: "Deploy checker",
        parentId: null,
        chatKind: "bot",
        hostId: HOST_A,
        userId: VIEWER,
        updatedAt: 1,
      }),
      chatProjection(THREAD_ID, {
        title: "Why the deploy failed",
        chatKind: "thread",
        threadOf: BOT_ID,
        hostId: HOST_A,
        userId: threadOwner,
        updatedAt: 2,
      }),
    ]);
    hostReportsFailure(HOST_A, THREAD_ID);
  }

  function openPublishedCopy(ownerUserId: string): string {
    const canvas = useEpicCanvasStore.getState();
    const tabId = canvas.openEpicTab(EPIC_ID, "Task");
    useEpicCanvasStore.getState().openTileInTab(
      tabId,
      makePublishedChatTileRef({
        taskId: EPIC_ID,
        chatId: THREAD_ID,
        ownerUserId,
        ownerHostId: HOST_A,
        name: "Why the deploy failed",
        hostId: HOST_A,
      }),
    );
    return tabId;
  }

  it("takes no failure from the person's own chat of the same id, and their own tile does", async () => {
    warmFailedThread(VIEWER);

    renderMenu(openPublishedCopy("teammate-user"));
    expect(
      drawnByTestId(await openMenu(), "side-tab-failed-chip"),
    ).toHaveLength(0);
    cleanup();
    resetCanvas();

    renderMenu(openTaskWithTile(THREAD_ID, HOST_A));
    expect(
      drawnByTestId(await openMenu(), "side-tab-failed-chip"),
    ).toHaveLength(1);
  });

  it("takes no failure from a live tile opened for another owner than the chat's", async () => {
    warmFailedThread(VIEWER);
    const tabId = useEpicCanvasStore.getState().openEpicTab(EPIC_ID, "Task");
    useEpicCanvasStore.getState().openTileInTab(tabId, {
      id: THREAD_ID,
      instanceId: "inst-owned-by-teammate",
      type: "chat",
      name: "Why the deploy failed",
      hostId: HOST_A,
      ownerUserId: "teammate-user",
    });

    renderMenu(tabId);
    expect(
      drawnByTestId(await openMenu(), "side-tab-failed-chip"),
    ).toHaveLength(0);
  });

  it("takes no failure from an untagged live tile whose mounted chat is a team's, and its own untagged tile does", async () => {
    warmFailedThread(VIEWER);
    const instanceId = "inst-untagged";
    function openUntagged(): string {
      const tabId = useEpicCanvasStore.getState().openEpicTab(EPIC_ID, "Task");
      useEpicCanvasStore.getState().openTileInTab(tabId, {
        id: THREAD_ID,
        instanceId,
        type: "chat",
        name: "Why the deploy failed",
        hostId: HOST_A,
      });
      return tabId;
    }

    renderMenu(openUntagged());
    expect(
      drawnByTestId(await openMenu(), "side-tab-failed-chip"),
    ).toHaveLength(1);
    cleanup();
    resetCanvas();

    // The surface proves its owner only for the viewer who mounted it.
    useAuthStore.setState({
      profile: { userId: VIEWER, userName: "Viewer", email: "v@example.test" },
    });
    const surface = mountLiveSurface({
      epicId: EPIC_ID,
      chatId: THREAD_ID,
      hostId: HOST_A,
      instanceId,
      ownerTag: undefined,
      shownOwnerUserId: "team-owner",
      viewerUserId: VIEWER,
    });
    renderMenu(openUntagged());
    expect(
      drawnByTestId(await openMenu(), "side-tab-failed-chip"),
    ).toHaveLength(0);
    surface.unmount();
  });

  it("takes no failure from a thread whose owner is not known", async () => {
    warmFailedThread(null);

    renderMenu(openPublishedCopy("teammate-user"));
    expect(
      drawnByTestId(await openMenu(), "side-tab-failed-chip"),
    ).toHaveLength(0);
  });
});

describe("the phone's open-tabs menu reads a worker's failure under its own host", () => {
  function warmHostlessBotWithWorker(workerHostId: string): void {
    warmEpic(EPIC_ID, [
      chatProjection(BOT_ID, {
        title: "Deploy checker",
        parentId: null,
        chatKind: "bot",
        hostId: null,
        updatedAt: 1,
      }),
      chatProjection("c-worker", {
        title: "Runner",
        chatKind: "agent",
        parentId: BOT_ID,
        hostId: workerHostId,
        updatedAt: 2,
      }),
    ]);
  }

  it("shows Failed on a tile of the host the failed worker is on, and not on a tile of a host with no failure", async () => {
    warmHostlessBotWithWorker(HOST_A);
    hostReportsFailure(HOST_A, "c-worker");

    renderMenu(openTaskWithChatTile(HOST_B));
    expect(
      drawnByTestId(await openMenu(), "side-tab-failed-chip"),
    ).toHaveLength(0);
    cleanup();
    act(() => {
      useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
    });

    renderMenu(openTaskWithChatTile(HOST_A));
    expect(
      drawnByTestId(await openMenu(), "side-tab-failed-chip"),
    ).toHaveLength(1);
  });

  it("shows a failed worker under a hostless thread on the thread's tile of the worker's host only", async () => {
    warmEpic(EPIC_ID, [
      chatProjection(BOT_ID, {
        title: "Deploy checker",
        parentId: null,
        chatKind: "bot",
        hostId: null,
        updatedAt: 1,
      }),
      chatProjection("c-thread", {
        title: "Why the deploy failed",
        chatKind: "thread",
        threadOf: BOT_ID,
        hostId: null,
        updatedAt: 2,
      }),
      chatProjection("c-worker", {
        title: "Runner",
        chatKind: "agent",
        parentId: "c-thread",
        hostId: HOST_A,
        updatedAt: 3,
      }),
    ]);
    hostReportsFailure(HOST_A, "c-worker");

    renderMenu(openTaskWithTile("c-thread", HOST_B));
    expect(
      drawnByTestId(await openMenu(), "side-tab-failed-chip"),
    ).toHaveLength(0);
    cleanup();
    resetCanvas();

    renderMenu(openTaskWithTile("c-thread", HOST_A));
    expect(
      drawnByTestId(await openMenu(), "side-tab-failed-chip"),
    ).toHaveLength(1);
  });

  it.each([
    ["Working", [BOT_ID], []],
    ["Waiting", [], [BOT_ID]],
  ] as const)(
    "shows it beside %s too, for a bot on host A whose worker on host A failed",
    async (word, turn, background) => {
      warmEpic(EPIC_ID, [
        chatProjection(BOT_ID, {
          title: "Deploy checker",
          parentId: null,
          chatKind: "bot",
          hostId: HOST_A,
          updatedAt: 1,
        }),
        chatProjection("c-worker", {
          title: "Runner",
          chatKind: "agent",
          parentId: BOT_ID,
          hostId: HOST_A,
          updatedAt: 2,
        }),
      ]);
      hostReportsFailure(HOST_A, "c-worker");
      hostReportsActivity(HOST_A, turn, background);

      renderMenu(openTaskWithChatTile(HOST_A));
      const menu = await openMenu();
      expect(wordsIn(menu)).toEqual([word]);
      expect(drawnByTestId(menu, "side-tab-failed-chip")).toHaveLength(1);
    },
  );
});
