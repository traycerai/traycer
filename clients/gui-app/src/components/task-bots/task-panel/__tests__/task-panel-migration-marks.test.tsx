/**
 * Which rows of the task panel's Bots list carry a chat migration reason, and
 * which of them still offer New thread: the real bots model and the real Bots
 * tab over a real open-epic store. What a press and the keyboard reach on a
 * marked row is `task-panel-bot-row.spec.ts`, in Chrome.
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
import { userEvent } from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { taskPanelLayout } from "@/components/task-bots/task-panel/__tests__/task-panel-virtual-layout";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import {
  chatProjection,
  coolAllEpics,
  warmEpic,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  NotificationIndicatorsContext,
  createNotificationIndicatorsStore,
} from "@/components/notifications/notification-indicator-context";
import { EMPTY_NOTIFICATION_INDICATOR_STATE } from "@/stores/notifications/notification-indicator-state";
import {
  __getOpenEpicRegistryForTests,
  EpicSessionContext,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import { useDesktopDialogStore } from "@/stores/dialogs/desktop-dialog-store";
import { useTaskPanelStore } from "@/stores/task-bots/task-panel-store";
import type { ChatMigrationResult } from "@/stores/epics/open-epic/runtime/chat-migration-slice";
import { TaskPanelBotsTab } from "../task-panel-bots-tab";
import { useOpenTaskBots } from "../use-task-bots";

vi.mock("@tanstack/react-virtual", async (importOriginal) =>
  (
    await import("@/components/task-bots/task-panel/__tests__/task-panel-virtual-layout")
  ).mockReactVirtual(importOriginal),
);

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

vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-router")>()),
  useNavigate: () => () => Promise.resolve(),
  useRouterState: (options: {
    readonly select: (state: {
      readonly location: { readonly pathname: string };
    }) => unknown;
  }) => options.select({ location: { pathname: "/epics" } }),
}));

const EPIC_ID = "epic-migration-marks";
const HOST = "host-a";
const OWNER = "owner-1";
const indicators = createNotificationIndicatorsStore({ epics: {}, chats: {} });

const DONE: ChatMigrationResult = {
  runId: 1,
  quiet: false,
  outcome: "done",
  reason: null,
  kindlessAreUpdating: false,
  chatCreateReadiness: "ready",
  uncheckedChatIds: [],
  setAsideChatIds: [],
  counts: { labelled: 0, unchecked: 0, setAside: 0, waiting: 0 },
};

function named(chatId: string) {
  return { ownerUserId: OWNER, chatId };
}

/** A chat of the task with no stated kind, top-level unless parented. */
function kindless(
  id: string,
  overrides: { readonly parentId?: string; readonly hostId?: string },
) {
  return chatProjection(id, {
    title: id,
    userId: OWNER,
    hostId: HOST,
    ...overrides,
  });
}

function warmTask(): void {
  warmEpic(EPIC_ID, [
    kindless("unchecked", {}),
    kindless("updating", {}),
    kindless("elsewhere", { hostId: "host-b" }),
    kindless("set-aside", {}),
    kindless("nested", { parentId: "unchecked" }),
  ]);
  const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
  if (handle === null) throw new Error(`${EPIC_ID} is not warm`);
  handleHostIds.set(handle, HOST);
  recordNegotiatedHostManifest(HOST, {
    "epic.createChat": { major: 1, minor: 6 },
  });
  recordNegotiatedHostManifest("host-b", {
    "epic.createChat": { major: 1, minor: 6 },
  });
}

function setResult(result: Partial<ChatMigrationResult>): void {
  const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
  if (handle === null) throw new Error(`${EPIC_ID} is not warm`);
  act(() => {
    handle.store.setState({
      chatMigration: {
        generation: "generation-1",
        seq: 1,
        result: { ...DONE, ...result },
        lastFinished: null,
      },
    });
  });
}

/** Every chat's own host has labelled it: a bot, or an agent under a parent. */
function stateEveryKind(): void {
  const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
  if (handle === null) throw new Error(`${EPIC_ID} is not warm`);
  const { chats } = handle.store.getState();
  act(() => {
    handle.store.setState({
      chats: {
        ...chats,
        byId: Object.fromEntries(
          Object.entries(chats.byId).map(([id, chat]) => [
            id,
            { ...chat, chatKind: chat.parentId === null ? "bot" : "agent" },
          ]),
        ),
      },
    });
  });
}

const HELD: Partial<ChatMigrationResult> = {
  kindlessAreUpdating: true,
  uncheckedChatIds: [named("unchecked"), named("nested")].map((chat) => ({
    ...chat,
    reason: "no-evidence" as const,
  })),
  setAsideChatIds: [named("set-aside")],
};

function BotsTab(): ReactNode {
  const bots = useOpenTaskBots(EPIC_ID);
  return (
    <TaskPanelBotsTab
      epicId={EPIC_ID}
      tabId="tab-1"
      sessionHostId={HOST}
      bots={bots}
      frontBotId={null}
    />
  );
}

function renderBotsTab(): void {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  render(
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <NotificationIndicatorsContext.Provider value={indicators}>
          <EpicSessionContext
            value={__getOpenEpicRegistryForTests().peek(EPIC_ID)}
          >
            <BotsTab />
          </EpicSessionContext>
        </NotificationIndicatorsContext.Provider>
      </TooltipProvider>
    </QueryClientProvider>,
  );
}

function rows(): HTMLElement[] {
  return screen.getAllByTestId("task-panel-bot-row");
}

function rowOf(chatId: string): HTMLElement {
  const row = rows().find((entry) => entry.dataset.chatId === chatId);
  if (row === undefined) throw new Error(`no row for ${chatId}`);
  return row;
}

function marks(): Readonly<Record<string, string | undefined>> {
  return Object.fromEntries(
    rows().map((row) => [row.dataset.chatId ?? "", row.dataset.chatPowers]),
  );
}

async function offersNewThread(chatId: string): Promise<boolean> {
  const more = within(rowOf(chatId)).queryByTestId(
    `epic-sidebar-more-${chatId}`,
  );
  if (more === null) return false;
  const user = userEvent.setup();
  await user.click(more);
  await screen.findByRole("menu");
  const offered =
    screen.queryByTestId(`task-panel-bot-new-thread-${chatId}`) !== null;
  await user.keyboard("{Escape}");
  return offered;
}

beforeEach(() => {
  taskPanelLayout.reset();
  indicators.setState({ epics: {}, chats: {} }, true);
  useTaskPanelStore.setState(useTaskPanelStore.getInitialState(), true);
  warmTask();
});

afterEach(() => {
  cleanup();
  coolAllEpics();
  indicators.setState({ epics: {}, chats: {} }, true);
  useTaskPanelStore.setState(useTaskPanelStore.getInitialState(), true);
  useDesktopDialogStore.setState(useDesktopDialogStore.getInitialState(), true);
});

describe("the task panel's Bots list while chats carry a reason", () => {
  it("marks each top-level kind-less chat where it already lists it: with its reason, or not ready on another computer", () => {
    renderBotsTab();
    setResult(HELD);

    expect(marks()).toEqual({
      unchecked: "unchecked",
      updating: "updating",
      elsewhere: "unknown",
      "set-aside": "set-aside",
    });
    expect(
      within(rowOf("elsewhere")).getByText("Not ready yet"),
    ).not.toBeNull();
    expect(
      within(rowOf("unchecked")).getByText("Couldn't be checked"),
    ).not.toBeNull();
    expect(
      within(rowOf("updating")).getByText("Read-only until updated"),
    ).not.toBeNull();
    expect(
      within(rowOf("set-aside")).getByText("Couldn't be updated"),
    ).not.toBeNull();
  });

  it("drops a row's mark once its own host states its kind", async () => {
    renderBotsTab();
    setResult(HELD);

    stateEveryKind();
    setResult({});

    expect(Object.values(marks())).toEqual(["full", "full", "full", "full"]);
    expect(screen.queryByText("Read-only until updated")).toBeNull();
    expect(await offersNewThread("set-aside")).toBe(true);
  });

  it("offers no New thread under a top-level chat that could not be checked, and offers it once the chat is a stated bot", async () => {
    renderBotsTab();
    setResult(HELD);

    expect(await offersNewThread("unchecked")).toBe(false);

    setResult({});
    stateEveryKind();

    expect(await offersNewThread("unchecked")).toBe(true);
  });

  it("offers no New thread for a nested unchecked chat, which has no row, or for a set-aside one", async () => {
    renderBotsTab();
    setResult(HELD);

    expect(rows().map((row) => row.dataset.chatId)).not.toContain("nested");
    expect(await offersNewThread("set-aside")).toBe(false);
  });

  it("reports a set-aside row as a bot", () => {
    useDesktopDialogStore.setState({ reportIssueAvailable: true });
    renderBotsTab();
    setResult(HELD);

    fireEvent.click(
      within(rowOf("set-aside")).getByRole("button", { name: "Report issue" }),
    );

    expect(useDesktopDialogStore.getState().reportIssueContext?.title).toBe(
      "This bot couldn't be updated",
    );
  });
});

describe("unread replies on set-aside rows", () => {
  it("marks a set-aside bot and thread unread without adding open controls", () => {
    const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
    if (handle === null) throw new Error("task is not warm");
    const state = handle.store.getState();
    const setAsideThread = chatProjection("set-aside-thread", {
      title: "Read only thread",
      userId: OWNER,
      hostId: HOST,
      chatKind: "thread",
      threadOf: "set-aside",
      parentId: "set-aside",
      updatedAt: 3,
    });
    handle.store.setState({
      chats: {
        ...state.chats,
        allIds: [...state.chats.allIds, setAsideThread.id],
        byId: { ...state.chats.byId, [setAsideThread.id]: setAsideThread },
      },
    });
    indicators.setState({
      epics: {},
      chats: {},
      byOriginHostId: {
        [HOST]: {
          epics: {},
          chats: {
            "set-aside": {
              ...EMPTY_NOTIFICATION_INDICATOR_STATE,
              pendingFork: false,
              unreadDone: true,
              unreadCount: 0,
            },
            "set-aside-thread": {
              ...EMPTY_NOTIFICATION_INDICATOR_STATE,
              pendingFork: false,
              unreadDone: true,
              unreadCount: 0,
            },
          },
        },
      },
    });
    useDesktopDialogStore.setState({ reportIssueAvailable: true });
    useTaskPanelStore.getState().setThreadFilter("tab-1", "all");
    renderBotsTab();
    setResult({
      ...HELD,
      setAsideChatIds: [
        ...(HELD.setAsideChatIds ?? []),
        named("set-aside-thread"),
      ],
    });

    const bot = rowOf("set-aside");
    expect(bot.textContent).toContain(", unread");
    expect(bot.querySelector(".font-semibold")).not.toBeNull();
    expect(
      within(bot)
        .getAllByRole("button")
        .map((button) => button.textContent),
    ).toEqual([""]);
    expect(
      within(bot).getByRole("button", { name: "Report issue" }),
    ).toBeTruthy();

    const thread = screen
      .getAllByTestId("task-panel-thread-row")
      .find((row) => row.dataset.chatPowers === "set-aside");
    if (thread === undefined)
      throw new Error("set-aside thread row is missing");
    expect(thread.textContent).toContain(", unread");
    expect(thread.className).toContain("font-semibold");
    expect(
      within(thread).getByRole("button", { name: "Report issue" }),
    ).toBeTruthy();
    expect(within(thread).getAllByRole("button")).toHaveLength(1);
  });
});

describe("the task panel's set-aside bot row keeps its Report in view", () => {
  /** The row's actions span: the controls pinned to its end. */
  function actionsOf(chatId: string): HTMLElement {
    const span = rowOf(chatId).querySelector<HTMLElement>(
      'span[class*="end-1.5"]',
    );
    if (span === null) throw new Error(`no actions on ${chatId}`);
    return span;
  }

  /** The column holding the row's title and line, which makes room for them. */
  function textColumnOf(chatId: string): HTMLElement {
    const column = rowOf(chatId).querySelector<HTMLElement>(
      'div[class*="flex-col"][class*="gap-px"]',
    );
    if (column === null) throw new Error(`no text column on ${chatId}`);
    return column;
  }

  it("shows the actions at full opacity with no hover or focus, and reserves one icon's room at once though the task starts threads", () => {
    renderBotsTab();
    setResult(HELD);

    const actions = actionsOf("set-aside");
    expect(actions.className).not.toContain("opacity-0");
    expect(actions.className).not.toContain("group-hover/bot:opacity-100");
    // Room for the controls with no hover to ask for it.
    const reserved = textColumnOf("set-aside").className.split(" ");
    expect(reserved).toContain("pe-7");
    expect(reserved).not.toContain("pe-14");
    expect(reserved.some((name) => name.startsWith("group-"))).toBe(false);
  });

  it("reserves one icon's room where the host starts no threads", () => {
    resetNegotiatedManifests();
    renderBotsTab();
    setResult(HELD);

    const reserved = textColumnOf("set-aside").className.split(" ");
    expect(reserved).toContain("pe-7");
    expect(reserved.some((name) => name.startsWith("group-"))).toBe(false);
    expect(actionsOf("set-aside").className).not.toContain("opacity-0");
  });

  it("leaves another bot row's actions hover-only, as before", () => {
    renderBotsTab();
    setResult(HELD);

    for (const chatId of ["unchecked", "updating"]) {
      const more = within(rowOf(chatId)).getByTestId(
        `epic-sidebar-more-${chatId}`,
      );
      expect(more.className).toContain("opacity-0");
      expect(more.className).toContain("group-hover/bot:opacity-100");
      expect(more.className).toContain("group-focus-within/bot:opacity-100");
      // Room for the "…": hover or focus reserves one icon's space.
      expect(textColumnOf(chatId).className).toContain("group-hover/bot:pe-7");
    }
  });
});
