/** Shipping Bots virtual rows in the real task panel and open-epic session. */
import {
  StrictMode,
  Suspense,
  use,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { chatTreeLayout } from "@/__tests__/chat-tree-virtual-layout";
import * as relativeTime from "@/lib/relative-time";
import * as taskThreadState from "../task-thread-state";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  recordNegotiatedHostMethods,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import {
  chatProjection,
  coolAllEpics,
  warmEpic,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { BotSettingsDialogMount } from "@/components/task-bots/bot-settings-dialog";
import {
  closeBotSettings,
  useBotSettingsDialogStore as useBotSettingsStore,
} from "@/components/task-bots/bot-settings-dialog-store";
import {
  PaneFocusProbeContext,
  PaneSurfaceActivityContext,
} from "@/components/epic-tabs/pane-visibility-context";
import { EpicViewTabContext } from "@/components/epic-canvas/view-tab-context";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  __getOpenEpicRegistryForTests,
  EpicSessionContext,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import { disposeAllChatSessions } from "@/lib/registries/chat-session-registry";
import { __setHostAgentActivityStateForTests } from "@/stores/agent-activity-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useDesktopDialogStore } from "@/stores/dialogs/desktop-dialog-store";
import { useAppLocalNotificationsStore } from "@/stores/notifications/app-local-notifications-store";
import {
  CHAT_ARCHIVE_VISIBILITY,
  useLeftPanelStore,
} from "@/stores/epics/left-panel-store";
import { useThreadReadStore } from "@/stores/task-bots/thread-read-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useTaskPanelStore } from "@/stores/task-bots/task-panel-store";
import { TaskPanel } from "../task-panel";
import { TaskPanelBotsTab } from "../task-panel-bots-tab";
import { TaskPanelScrollerContext } from "../task-rail-context";
import { useOpenTaskBots } from "../use-task-bots";
import { SET_CHAT_ARCHIVED_METHOD } from "@/hooks/epic/use-chat-archive-support";
import { SnapshotLoadingProvider } from "@/components/epic-canvas/snapshots/snapshot-loading-context";
import type { VirtualRowPinStore } from "@/components/epic-canvas/sidebar/virtual-row-pins";
import { onlyDrawn } from "./bot-marks-queries";

type CapturedVirtualRowPins = VirtualRowPinStore;

const capturedVirtualRowPinStores = vi.hoisted(() => ({
  stores: [] as CapturedVirtualRowPins[],
}));

const SUSPENSE_PENDING = new Promise<never>(() => {});

function SuspendWhile(props: { readonly active: boolean }): null {
  if (props.active) use(SUSPENSE_PENDING);
  return null;
}

const archiveMutations = vi.hoisted(() => ({
  pending: false,
  resolvePending: null as (() => void) | null,
}));
const originalGetClientRects = Object.getOwnPropertyDescriptor(
  HTMLElement.prototype,
  "getClientRects",
);

function exposeFocusableLayout(): void {
  Object.defineProperty(HTMLElement.prototype, "getClientRects", {
    configurable: true,
    value: () => [new DOMRect(0, 0, 1, 1)],
  });
}

function restoreFocusableLayout(): void {
  if (originalGetClientRects === undefined) {
    Reflect.deleteProperty(HTMLElement.prototype, "getClientRects");
  } else {
    Object.defineProperty(
      HTMLElement.prototype,
      "getClientRects",
      originalGetClientRects,
    );
  }
}

vi.mock("@/hooks/epic/use-epic-chat-mutations", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/epic/use-epic-chat-mutations")
  >()),
  useEpicArchiveChats: () => ({
    mutateAsync: () => {
      if (archiveMutations.pending) {
        return new Promise((resolve) => {
          archiveMutations.resolvePending = () => {
            resolve([
              {
                status: "fulfilled",
                value: { updated: true, outcome: "applied" },
              },
            ]);
          };
        });
      }
      return Promise.resolve([
        { status: "fulfilled", value: { updated: true, outcome: "applied" } },
      ]);
    },
  }),
}));

vi.mock(
  "@/components/epic-canvas/sidebar/virtual-row-pins",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@/components/epic-canvas/sidebar/virtual-row-pins")
      >();
    return {
      ...actual,
      createVirtualRowPinStore: () => {
        const store = actual.createVirtualRowPinStore();
        capturedVirtualRowPinStores.stores.push(store);
        return store;
      },
    };
  },
);

vi.mock("@tanstack/react-virtual", async (importOriginal) =>
  (await import("@/__tests__/chat-tree-virtual-layout")).mockReactVirtual(
    importOriginal,
  ),
);

vi.mock("@/hooks/chats/use-cloud-chat-queries", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/chats/use-cloud-chat-queries")
  >()),
  useCloudChatList: () => ({ data: { chats: [] }, dataUpdatedAt: 0 }),
}));

vi.mock("@/hooks/epics/use-collaborator-display-name", () => ({
  useCollaboratorDisplayName: () => "Dana",
}));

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

vi.mock(
  "@/hooks/notifications/use-host-notification-indicators-query",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/hooks/notifications/use-host-notification-indicators-query")
    >()),
    useHostNotificationIndicators: (args: {
      readonly hostId: string | null;
    }) => ({
      data: { epics: {}, chats: {}, complete: true },
      hasAnswer: true,
      isPending: false,
      isFetching: false,
      error: null,
      refetch: () => Promise.resolve(),
      hostId: args.hostId,
    }),
  }),
);

vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => null,
  useHostDirectoryEntryForHostId: () => null,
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

const EPIC_ID = "epic-bots-virtual-rows";
const HOST = "host-a";
const OWNER = "owner-1";

type Chats = Parameters<typeof warmEpic>[1];

function chatOf(id: string, overrides: Parameters<typeof chatProjection>[1]) {
  return chatProjection(id, {
    title: id,
    userId: OWNER,
    hostId: HOST,
    ...overrides,
  });
}

let queryClient: QueryClient;
let tabId = "";

function warm(chats: Chats): void {
  warmEpic(EPIC_ID, chats);
  const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
  if (handle === null) throw new Error(`${EPIC_ID} is not warm`);
  handleHostIds.set(handle, HOST);
  handle.store.setState({ snapshotLoaded: true });
  useDesktopDialogStore.setState({ reportIssueAvailable: true });
  const canvas = useEpicCanvasStore.getState();
  tabId =
    canvas.resolveTabIdForEpic(EPIC_ID) ?? canvas.openEpicTab(EPIC_ID, "Task");
}

function Providers(props: { readonly children: ReactNode }): ReactNode {
  const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
  if (handle === null) throw new Error(`${EPIC_ID} is not warm`);
  return (
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <EpicSessionContext.Provider value={handle}>
          <EpicViewTabContext.Provider value={tabId}>
            {props.children}
          </EpicViewTabContext.Provider>
        </EpicSessionContext.Provider>
      </TooltipProvider>
    </QueryClientProvider>
  );
}

function showBotsTab(): void {
  render(
    <SnapshotLoadingProvider
      value={{ snapshotLoaded: true, snapshotFetchError: null }}
    >
      <TaskPanel epicId={EPIC_ID} tabId={tabId} />
    </SnapshotLoadingProvider>,
    { wrapper: Providers },
  );
}

function ClockBotsTab(): ReactNode {
  const bots = useOpenTaskBots(EPIC_ID);
  const [scroller, setScroller] = useState<HTMLDivElement | null>(null);
  return (
    <SnapshotLoadingProvider
      value={{ snapshotLoaded: true, snapshotFetchError: null }}
    >
      <div ref={setScroller}>
        <TaskPanelScrollerContext value={scroller}>
          <TaskPanelBotsTab
            epicId={EPIC_ID}
            tabId={tabId}
            sessionHostId={HOST}
            bots={bots}
            frontBotId={null}
          />
        </TaskPanelScrollerContext>
      </div>
    </SnapshotLoadingProvider>
  );
}

function botRowIds(): string[] {
  return screen
    .queryAllByTestId("task-panel-bot-row")
    .map((row) => row.dataset.chatId ?? "");
}

function pinStoreWithKey(key: string): CapturedVirtualRowPins {
  const store = capturedVirtualRowPinStores.stores.find((candidate) =>
    candidate.getSnapshot().has(key),
  );
  if (store === undefined) throw new Error(`no virtual list holds ${key}`);
  return store;
}

function restoreButton(row: HTMLElement): HTMLButtonElement {
  return within(row).getByRole<HTMLButtonElement>("button", {
    name: "Restore",
  });
}

function waitForFocus(element: HTMLElement): Promise<void> {
  return new Promise((resolve) => {
    element.addEventListener("focus", () => resolve(), { once: true });
  });
}

function PaneActivityProviders(props: {
  readonly children: ReactNode;
}): ReactNode {
  const [focused, setFocused] = useState(true);
  const focusRef = useRef(focused);
  const otherPaneRef = useRef<HTMLButtonElement | null>(null);
  useLayoutEffect(() => {
    focusRef.current = focused;
    if (!focused) otherPaneRef.current?.focus();
  }, [focused]);
  return (
    <PaneFocusProbeContext.Provider value={() => focusRef.current}>
      <PaneSurfaceActivityContext.Provider value={{ visible: true, focused }}>
        <Providers>{props.children}</Providers>
        <button
          ref={otherPaneRef}
          data-testid="pane-focus-toggle"
          type="button"
          onClick={() => setFocused((current) => !current)}
        >
          Other pane
        </button>
      </PaneSurfaceActivityContext.Provider>
    </PaneFocusProbeContext.Provider>
  );
}

beforeEach(() => {
  capturedVirtualRowPinStores.stores.length = 0;
  chatTreeLayout.reset();
  chatTreeLayout.setViewport(10_000);
  archiveMutations.pending = false;
  archiveMutations.resolvePending = null;
  useLeftPanelStore.setState(useLeftPanelStore.getInitialState(), true);
  useThreadReadStore.setState(useThreadReadStore.getInitialState(), true);
  useAuthStore.setState({ profile: null });
  useAuthStore.setState({
    profile: { userId: OWNER, userName: "Person", email: "person@example.com" },
  });
  exposeFocusableLayout();
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
});

afterEach(() => {
  cleanup();
  restoreFocusableLayout();
  chatTreeLayout.reset();
  resetNegotiatedManifests();
  disposeAllChatSessions();
  coolAllEpics();
  queryClient.clear();
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  useTaskPanelStore.setState(useTaskPanelStore.getInitialState(), true);
  useBotSettingsStore.setState({ target: null });
  useLeftPanelStore.setState(useLeftPanelStore.getInitialState(), true);
  useAuthStore.setState({ profile: null });
  __setHostAgentActivityStateForTests(HOST, {}, "local", null);
  useDesktopDialogStore.setState({ reportIssueAvailable: false });
  act(() => {
    useAppLocalNotificationsStore.getState().reset();
    useAppLocalNotificationsStore.getState().deactivateIdentity();
  });
});

describe("shipping Bots virtual rows", () => {
  it("does not subscribe started thread rows to the bot status clock", () => {
    const clock = vi.spyOn(relativeTime, "useSampledNow");
    const botState = vi.spyOn(taskThreadState, "botActivityParts");
    try {
      warm([
        chatOf("clock-bot", {
          title: "Clock bot",
          chatKind: "bot",
          updatedAt: 100,
        }),
        ...Array.from({ length: 30 }, (_, index) =>
          chatOf(`clock-thread-${index}`, {
            title: `Clock thread ${index}`,
            chatKind: "thread",
            threadOf: "clock-bot",
            createdAt: [29, 30][index] ?? 30 - index,
            updatedAt: 100 + index,
          }),
        ),
      ]);
      render(<ClockBotsTab />, { wrapper: Providers });
      const threads = screen.getAllByTestId("task-panel-thread-row");
      expect(threads).toHaveLength(30);
      expect(
        threads.every((row) => !row.classList.contains("font-semibold")),
      ).toBe(true);
      const botRow = screen.getByTestId("task-panel-bot-row");
      expect(onlyDrawn(botRow, "bot-activity-word").textContent).toBe("Idle");
      expect(onlyDrawn(botRow, "bot-activity-time").textContent).toContain("·");
      expect(clock).toHaveBeenCalled();
      expect(clock.mock.calls.length).toBe(botState.mock.calls.length);
      clock.mockClear();
      botState.mockClear();
      act(() => {
        useThreadReadStore.setState((state) => ({
          byChatId: {
            ...state.byChatId,
            "clock-bot": { lastSeenAt: 1 },
            "clock-thread-0": { lastSeenAt: 1_000 },
          },
        }));
      });
      const readUpdateCalls = clock.mock.calls.length;
      expect(readUpdateCalls).toBeGreaterThan(0);
      expect(readUpdateCalls).toBe(botState.mock.calls.length);
      const readRows = screen.getAllByTestId("task-panel-thread-row");
      expect(readRows[0].textContent).toContain("Clock thread 1");
      expect(readRows[1].textContent).toContain("Clock thread 0");
      expect(readRows[1].className).not.toContain("font-semibold");
      clock.mockClear();
      botState.mockClear();
      act(() => {
        useThreadReadStore.setState((state) => ({
          byChatId: {
            ...state.byChatId,
            "clock-bot": { lastSeenAt: 2 },
            "clock-thread-0": { lastSeenAt: 1 },
          },
        }));
      });
      expect(clock.mock.calls.length).toBe(readUpdateCalls);
      expect(clock.mock.calls.length).toBe(botState.mock.calls.length);
      expect(onlyDrawn(botRow, "bot-activity-word").textContent).toBe(
        "Replied",
      );
      expect(onlyDrawn(botRow, "bot-activity-time").textContent).toContain("·");
      const unreadRows = screen.getAllByTestId("task-panel-thread-row");
      expect(unreadRows[0].textContent).toContain("Clock thread 1");
      expect(unreadRows[1].textContent).toContain("Clock thread 0");
      expect(unreadRows[1].className).toContain("font-semibold");
    } finally {
      clock.mockRestore();
      botState.mockRestore();
    }
  });

  it("mounts a bounded window for 3,594 live bots and started threads", () => {
    const count = 3_594;
    const threadCount = 128;
    const chats: Chats = [
      ...Array.from({ length: count }, (_, index) =>
        chatOf(`bot-${String(index).padStart(3, "0")}`, {
          title: `Bot ${String(index).padStart(3, "0")}`,
          chatKind: "bot",
          createdAt: index + 1,
        }),
      ),
      ...Array.from({ length: threadCount }, (_, index) =>
        chatOf(`thread-${String(index).padStart(3, "0")}`, {
          title: `Thread ${String(index).padStart(3, "0")}`,
          chatKind: "thread",
          threadOf: "bot-000",
          createdAt: count + index + 1,
        }),
      ),
    ];
    warm(chats);
    chatTreeLayout.setViewport(240);
    showBotsTab();

    const initialRows = botRowIds();
    expect(initialRows.length).toBeGreaterThan(0);
    expect(initialRows.length).toBeLessThan(count);
    expect(initialRows[0]).toBe("bot-000");
    const initialThreadRows = screen.getAllByTestId("task-panel-thread-row");
    expect(initialThreadRows.length).toBeGreaterThan(0);
    expect(initialRows.length + initialThreadRows.length).toBeLessThan(80);

    chatTreeLayout.scrollTo(11_000);

    const scrolledRows = botRowIds();
    expect(scrolledRows.length).toBeLessThan(count);
    expect(scrolledRows).not.toEqual(initialRows);
    expect(scrolledRows).toContain("bot-150");
    expect(
      scrolledRows.length +
        screen.queryAllByTestId("task-panel-thread-row").length,
    ).toBeLessThan(80);
    expect(scrolledRows).toEqual(
      [...scrolledRows].sort((left, right) => left.localeCompare(right)),
    );

    const initialBot = screen
      .getAllByTestId("task-panel-bot-row")
      .find((row) => row.dataset.chatId === "bot-150");
    if (initialBot === undefined) throw new Error("bot did not enter window");
    expect(onlyDrawn(initialBot, "bot-activity-word").textContent).toBe("Idle");
    chatTreeLayout.scrollTo(0);
    expect(initialBot.isConnected).toBe(false);
    expect(botRowIds()).not.toContain("bot-150");
    act(() => {
      __setHostAgentActivityStateForTests(
        HOST,
        { [EPIC_ID]: { working: ["bot-150"], turn: ["bot-150"] } },
        "local",
        null,
      );
    });
    expect(botRowIds()).not.toContain("bot-150");
    chatTreeLayout.scrollTo(11_000);
    const remountedBot = screen
      .getAllByTestId("task-panel-bot-row")
      .find((row) => row.dataset.chatId === "bot-150");
    if (remountedBot === undefined) throw new Error("bot did not remount");
    expect(remountedBot).not.toBe(initialBot);
    expect(onlyDrawn(remountedBot, "bot-activity-word").textContent).toBe(
      "Working",
    );
  });

  it("returns focus to a bot's settings trigger after its row scrolls away", async () => {
    warm(
      Array.from({ length: 120 }, (_, index) =>
        chatOf(`bot-${String(index).padStart(3, "0")}`, {
          title: `Bot ${String(index).padStart(3, "0")}`,
          chatKind: "bot",
          createdAt: index + 1,
        }),
      ),
    );
    const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
    if (handle === null) throw new Error(`${EPIC_ID} is not warm`);
    handle.store.setState({ permissionRole: "owner" });
    chatTreeLayout.setViewport(240);
    chatTreeLayout.scrollTo(960);
    render(
      <>
        <SnapshotLoadingProvider
          value={{ snapshotLoaded: true, snapshotFetchError: null }}
        >
          <TaskPanel epicId={EPIC_ID} tabId={tabId} />
        </SnapshotLoadingProvider>
        <BotSettingsDialogMount epicId={EPIC_ID} />
      </>,
      { wrapper: Providers },
    );
    const settingsBot = screen
      .getAllByTestId("task-panel-bot-row")
      .find((row) => row.dataset.chatId === "bot-020");
    if (settingsBot === undefined) throw new Error("settings bot is missing");
    const trigger = within(settingsBot).getByRole("button", {
      name: "Bot settings",
    });
    const user = userEvent.setup();

    await user.click(trigger);
    await screen.findByRole("dialog");
    chatTreeLayout.scrollTo(4_800);
    expect(botRowIds()).toContain("bot-020");
    const returnedFocus = waitForFocus(trigger);
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    await returnedFocus;
    expect(document.activeElement).toBe(trigger);
  });

  it("releases a tree row's Settings pin when switching back to the flat list", async () => {
    warm(
      Array.from({ length: 120 }, (_, index) =>
        chatOf(`bot-${String(index).padStart(3, "0")}`, {
          title: `Bot ${String(index).padStart(3, "0")}`,
          chatKind: "bot",
          createdAt: index + 1,
        }),
      ),
    );
    const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
    if (handle === null) throw new Error(`${EPIC_ID} is not warm`);
    handle.store.setState({ permissionRole: "owner" });
    useLeftPanelStore.getState().setBotsWorkersView(EPIC_ID, {
      showWorkers: true,
      workingOnly: false,
    });
    chatTreeLayout.setViewport(240);
    const view = render(
      <>
        <SnapshotLoadingProvider
          value={{ snapshotLoaded: true, snapshotFetchError: null }}
        >
          <TaskPanel epicId={EPIC_ID} tabId={tabId} />
        </SnapshotLoadingProvider>
        <BotSettingsDialogMount epicId={EPIC_ID} />
      </>,
      { wrapper: Providers },
    );
    let row: HTMLElement | undefined;
    for (let offset = 0; offset <= 4_000; offset += 240) {
      chatTreeLayout.scrollTo(offset);
      row = screen
        .queryAllByTestId("task-panel-bot-row")
        .find((element) => element.dataset.chatId === "bot-020");
      if (row !== undefined) break;
    }
    if (row === undefined)
      throw new Error("settings bot did not enter the tree");
    expect(row.closest("[data-row-key]")?.getAttribute("data-row-key")).toBe(
      "bot:bot-020",
    );
    await userEvent
      .setup()
      .click(within(row).getByRole("button", { name: "Bot settings" }));
    const dialog = await screen.findByRole("dialog");
    const pinStore = pinStoreWithKey("bot:bot-020");
    chatTreeLayout.scrollTo(5_000);
    expect(row.isConnected).toBe(true);
    act(() =>
      useLeftPanelStore.getState().setBotsWorkersView(EPIC_ID, {
        showWorkers: false,
        workingOnly: false,
      }),
    );
    expect(row.isConnected).toBe(false);
    expect(pinStore.getSnapshot().has("bot:bot-020")).toBe(false);
    expect(screen.getByRole("dialog")).toBe(dialog);
    view.unmount();
  });

  it("retains Settings, pending Restore and focused-row pins through Suspense, then releases them on list unmount", async () => {
    const liveCount = 80;
    const archivedCount = 80;
    warm([
      ...Array.from({ length: liveCount }, (_, index) =>
        chatOf(`bot-${String(index).padStart(3, "0")}`, {
          title: `Bot ${String(index).padStart(3, "0")}`,
          chatKind: "bot",
          createdAt: index + 1,
        }),
      ),
      ...Array.from({ length: archivedCount }, (_, index) =>
        chatOf(`archived-${String(index).padStart(3, "0")}`, {
          title: `Archived ${String(index).padStart(3, "0")}`,
          chatKind: "bot",
          archivedAt: archivedCount - index,
          createdAt: liveCount + index + 1,
        }),
      ),
    ]);
    const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
    if (handle === null) throw new Error(`${EPIC_ID} is not warm`);
    handle.store.setState({ permissionRole: "owner" });
    recordNegotiatedHostMethods(HOST, [SET_CHAT_ARCHIVED_METHOD]);
    useLeftPanelStore
      .getState()
      .setChatArchiveVisibility(EPIC_ID, CHAT_ARCHIVE_VISIBILITY.All);
    archiveMutations.pending = true;
    chatTreeLayout.setViewport(240);
    chatTreeLayout.scrollTo(liveCount * 48 + 2_000);

    const panelTree = (
      state: "visible" | "suspended" | "unmounted",
    ): ReactNode => (
      <StrictMode>
        <SnapshotLoadingProvider
          value={{ snapshotLoaded: true, snapshotFetchError: null }}
        >
          <>
            <Suspense
              fallback={<div data-testid="task-panel-suspense-fallback" />}
            >
              {state === "unmounted" ? null : (
                <TaskPanel epicId={EPIC_ID} tabId={tabId} />
              )}
              <SuspendWhile active={state === "suspended"} />
            </Suspense>
            <BotSettingsDialogMount epicId={EPIC_ID} />
          </>
        </SnapshotLoadingProvider>
      </StrictMode>
    );
    const view = render(panelTree("visible"), { wrapper: Providers });
    let restoreRow: HTMLElement | undefined;
    for (
      let offset = liveCount * 48 + 1_600;
      offset <= liveCount * 48 + 3_000;
      offset += 240
    ) {
      chatTreeLayout.scrollTo(offset);
      restoreRow = screen
        .queryAllByTestId("task-panel-archived-bot-row")
        .find((row) => row.dataset.chatId === "archived-040");
      if (restoreRow !== undefined) break;
    }
    if (restoreRow === undefined) {
      throw new Error("the pending Restore row is not in the virtual window");
    }
    const restore = restoreButton(restoreRow);
    await userEvent.setup().click(restore);
    await waitFor(() => expect(restore.disabled).toBe(true));
    const restoreKey = "archived:archived-040";
    const settingsKey = "bot:bot-020";
    const pinStore = pinStoreWithKey(restoreKey);
    expect(pinStore.getSnapshot().has(restoreKey)).toBe(true);

    chatTreeLayout.scrollTo(960);
    const settingsBot = screen
      .getAllByTestId("task-panel-bot-row")
      .find((row) => row.dataset.chatId === "bot-020");
    if (settingsBot === undefined) throw new Error("settings bot is missing");
    const trigger = within(settingsBot).getByRole("button", {
      name: "Bot settings",
    });
    await userEvent.setup().click(trigger);
    await screen.findByRole("dialog");
    expect(pinStore.getSnapshot().has(settingsKey)).toBe(true);
    await act(() => {
      view.rerender(panelTree("suspended"));
      return Promise.resolve();
    });
    await screen.findByTestId("task-panel-suspense-fallback");
    expect(screen.queryByRole("dialog")).not.toBeNull();
    expect(pinStore.getSnapshot().has(settingsKey)).toBe(true);
    expect(pinStore.getSnapshot().has(restoreKey)).toBe(true);

    view.rerender(panelTree("visible"));
    await waitFor(() =>
      expect(screen.queryByTestId("task-panel-suspense-fallback")).toBeNull(),
    );
    expect(screen.queryByRole("dialog")).not.toBeNull();
    expect(pinStore.getSnapshot().has(settingsKey)).toBe(true);
    expect(pinStore.getSnapshot().has(restoreKey)).toBe(true);

    act(() => closeBotSettings());
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    chatTreeLayout.scrollTo(960);
    const focusedBot = screen
      .getAllByTestId("task-panel-bot-row")
      .find((row) => row.dataset.chatId === "bot-021");
    if (focusedBot === undefined) throw new Error("focus bot is missing");
    const focusTrigger = within(focusedBot).getByRole("button", {
      name: "Bot 021",
    });
    const focusKey = "bot:bot-021";
    expect(pinStore.getSnapshot().has(focusKey)).toBe(false);
    const focusChanges: boolean[] = [];
    const unsubscribeFocus = pinStore.subscribe(() => {
      focusChanges.push(pinStore.getSnapshot().has(focusKey));
    });
    try {
      act(() => focusTrigger.focus());
      expect(document.activeElement).toBe(focusTrigger);
      expect(focusChanges).toContain(true);
      expect(pinStore.getSnapshot().has(focusKey)).toBe(true);
    } finally {
      unsubscribeFocus();
    }

    await act(() => {
      view.rerender(panelTree("suspended"));
      return Promise.resolve();
    });
    await screen.findByTestId("task-panel-suspense-fallback");
    expect(pinStore.getSnapshot().has(focusKey)).toBe(false);
    expect(pinStore.getSnapshot().has(restoreKey)).toBe(true);

    view.rerender(panelTree("visible"));
    await waitFor(() =>
      expect(screen.queryByTestId("task-panel-suspense-fallback")).toBeNull(),
    );
    expect(document.activeElement).toBe(focusTrigger);
    expect(pinStore.getSnapshot().has(focusKey)).toBe(true);
    expect(pinStore.getSnapshot().has(restoreKey)).toBe(true);

    chatTreeLayout.scrollTo(960);
    const settingsBotAgain = screen
      .getAllByTestId("task-panel-bot-row")
      .find((row) => row.dataset.chatId === "bot-020");
    if (settingsBotAgain === undefined)
      throw new Error("settings bot is missing after reveal");
    await userEvent.setup().click(
      within(settingsBotAgain).getByRole("button", {
        name: "Bot settings",
      }),
    );
    await screen.findByRole("dialog");
    const settingsDialog = screen.getByRole("dialog");
    expect(pinStore.getSnapshot().has(settingsKey)).toBe(true);

    const pinCounts: number[] = [];
    const unsubscribePins = pinStore.subscribe(() => {
      pinCounts.push(pinStore.getSnapshot().size);
    });
    try {
      view.rerender(panelTree("unmounted"));
      expect(pinCounts).toContain(0);
      expect(pinStore.getSnapshot().size).toBe(0);
    } finally {
      unsubscribePins();
    }
    expect(screen.getByRole("dialog")).toBe(settingsDialog);

    const completeRestore = archiveMutations.resolvePending;
    if (completeRestore === null)
      throw new Error("the Restore mutation is not pending");
    act(() => completeRestore());
    act(() => closeBotSettings());
    archiveMutations.pending = false;
  });

  it("releases a bot row lease when settings close after pane defocus", async () => {
    warm(
      Array.from({ length: 120 }, (_, index) =>
        chatOf(`bot-${String(index).padStart(3, "0")}`, {
          title: `Bot ${String(index).padStart(3, "0")}`,
          chatKind: "bot",
          createdAt: index + 1,
        }),
      ),
    );
    const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
    if (handle === null) throw new Error(`${EPIC_ID} is not warm`);
    handle.store.setState({ permissionRole: "owner" });
    chatTreeLayout.setViewport(240);
    chatTreeLayout.scrollTo(960);
    render(
      <>
        <SnapshotLoadingProvider
          value={{ snapshotLoaded: true, snapshotFetchError: null }}
        >
          <TaskPanel epicId={EPIC_ID} tabId={tabId} />
        </SnapshotLoadingProvider>
        <BotSettingsDialogMount epicId={EPIC_ID} />
      </>,
      { wrapper: PaneActivityProviders },
    );
    const settingsBot = screen
      .getAllByTestId("task-panel-bot-row")
      .find((row) => row.dataset.chatId === "bot-020");
    if (settingsBot === undefined) throw new Error("settings bot is missing");
    await userEvent
      .setup()
      .click(within(settingsBot).getByRole("button", { name: "Bot settings" }));
    await screen.findByRole("dialog");
    const pinStore = pinStoreWithKey("bot:bot-020");
    expect(pinStore.getSnapshot().has("bot:bot-020")).toBe(true);
    chatTreeLayout.scrollTo(4_800);
    expect(botRowIds()).toContain("bot-020");
    fireEvent.click(screen.getByTestId("pane-focus-toggle"));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(document.activeElement).toBe(
      screen.getByTestId("pane-focus-toggle"),
    );
    expect(botRowIds()).toContain("bot-020");
    expect(pinStore.getSnapshot().has("bot:bot-020")).toBe(true);
    fireEvent.click(screen.getByTestId("pane-focus-toggle"));
    await screen.findByRole("dialog");
    expect(botRowIds()).toContain("bot-020");
    fireEvent.click(screen.getByTestId("pane-focus-toggle"));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    act(() => closeBotSettings());

    await waitFor(() => expect(botRowIds()).not.toContain("bot-020"));
  });

  it("moves keyboard focus past archived rows without Restore", async () => {
    const count = 240;
    warm(
      Array.from({ length: count }, (_, index) =>
        chatOf(`archived-${String(index).padStart(3, "0")}`, {
          title: `Archived ${String(index).padStart(3, "0")}`,
          chatKind: "bot",
          archivedAt: count - index,
          createdAt: index + 1,
        }),
      ),
    );
    useLeftPanelStore
      .getState()
      .setChatArchiveVisibility(EPIC_ID, CHAT_ARCHIVE_VISIBILITY.Archived);
    chatTreeLayout.setViewport(240);
    showBotsTab();
    const region = screen.getByTestId("task-panel-bots");
    const parent = region.parentElement;
    if (parent === null) throw new Error("Bots region has no scroll parent");
    const outside = document.createElement("button");
    parent.insertBefore(outside, region.nextSibling);
    const addBot = screen.getByRole("button", { name: "Add a bot" });
    const user = userEvent.setup();
    expect(screen.queryByRole("button", { name: "Restore" })).toBeNull();
    expect(
      screen.getAllByTestId("task-panel-archived-bot-row").length,
    ).toBeLessThan(count);

    addBot.focus();
    await user.tab();

    expect(document.activeElement).toBe(outside);
    expect(
      chatTreeLayout.scrollRequests().every((offset) => offset === 0),
    ).toBe(true);
  });
});
