import type { ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  render,
  renderHook,
  screen,
  within,
} from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { taskPanelLayout } from "@/components/task-bots/task-panel/__tests__/task-panel-virtual-layout";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { SnapshotLoadingProvider } from "@/components/epic-canvas/snapshots/snapshot-loading-context";
import { MobileTaskPanelDrawer } from "@/components/epic-canvas/mobile/mobile-task-panel-drawer";
import { EpicViewTabContext } from "@/components/epic-canvas/view-tab-context";
import {
  chatProjection,
  coolAllEpics,
  warmEpic,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  __getOpenEpicRegistryForTests,
  EpicSessionContext,
  EpicSessionPresentationContext,
  type EpicSessionPresentation,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import { disposeAllChatSessions } from "@/lib/registries/chat-session-registry";
import {
  setCourierDetailedView,
  useCourierDetailedView,
} from "@/stores/courier/courier-detailed-view-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import {
  initialChatHandoffKey,
  registerInitialChatHandoff,
  selectInitialChatHandoff,
  useInitialChatHandoffStore,
} from "@/stores/epics/initial-chat-handoff-store";
import { persistKey, STORE_KEYS } from "@/lib/persist";
import { recordMapStorageKey } from "@/lib/persist/keys";
import { useNewTaskHandoff } from "@/stores/epics/use-new-task-handoff";
import { PICKED_SETTINGS } from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import { useMobileTaskPanelStore } from "@/stores/layout/mobile-task-panel-store";
import { useTaskPanelStore } from "@/stores/task-bots/task-panel-store";

vi.mock("@tanstack/react-virtual", async (importOriginal) =>
  (
    await import("@/components/task-bots/task-panel/__tests__/task-panel-virtual-layout")
  ).mockReactVirtual(importOriginal),
);

// The drawer draws only for the task on screen; which task that is, is the
// tab strip's, not under test here.
vi.mock("@/components/epic-canvas/mobile/use-tab-presented", () => ({
  useTabPresented: () => true,
}));

// The panel's connection status reads host runtimes this test does not mount.
vi.mock(
  "@/components/epic-canvas/panels/epic-connection-pill",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@/components/epic-canvas/panels/epic-connection-pill")
      >();
    return {
      ...actual,
      // The menu's first row is always the status line.
      EpicConnectionStatusLine: () => <div>Connected</div>,
      EpicConnectionStatusReader: (props: {
        readonly children: (status: {
          readonly text: string;
          readonly sentences: ReadonlyArray<string>;
          readonly severity: "steady";
          readonly announcement: null;
        }) => ReactNode;
      }) =>
        props.children({
          text: "Connected",
          sentences: [],
          severity: "steady",
          announcement: null,
        }),
    };
  },
);

// The footer asks the task list whether this task is a factory.
vi.mock("@/components/task-bots/listed-task", () => ({
  useListedTask: () => ({ row: null, reading: false }),
}));

vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-router")>()),
  useNavigate: () => () => Promise.resolve(),
}));

const EPIC_ID = "drawer-escape-task";
const HOST_ID = mockLocalHostEntry.hostId;
const BOT_ID = "drawer-escape-bot";
// A worker of the bot: not a courier chat, so it has no Detailed view.
const WORKER_ID = "drawer-escape-worker";
// A bot made before bots in tasks that nothing has been sent in since.
const OLD_BOT_ID = "drawer-escape-old-bot";

let queryClient: QueryClient;
let tabId = "";

function warmTask(): void {
  warmEpic(EPIC_ID, [
    chatProjection(BOT_ID, {
      title: "Needle helper",
      userId: "drawer-escape-owner",
      hostId: HOST_ID,
      chatKind: "bot",
      oldHistory: { version: 1, state: "new" },
    }),
    chatProjection(WORKER_ID, {
      title: "Worker",
      parentId: BOT_ID,
      hostId: HOST_ID,
    }),
    chatProjection(OLD_BOT_ID, {
      title: "Old bot",
      userId: "drawer-escape-owner",
      hostId: HOST_ID,
      chatKind: "bot",
      createdAt: 1,
      oldHistory: { version: 1, state: "unfolded" },
    }),
  ]);
  const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
  if (handle === null) throw new Error(`${EPIC_ID} is not warm`);
  handleHostIds.set(handle, HOST_ID);
  handle.store.setState({ snapshotLoaded: true });
  tabId = useEpicCanvasStore.getState().openEpicTab(EPIC_ID, "Task");
}

function Providers(props: { readonly children: ReactNode }): ReactNode {
  const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
  return (
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <EpicSessionContext.Provider value={handle}>
          <EpicViewTabContext.Provider value={tabId}>
            <SnapshotLoadingProvider
              value={{
                snapshotLoaded:
                  handle?.store.getState().snapshotLoaded === true,
                snapshotFetchError: null,
              }}
            >
              {props.children}
            </SnapshotLoadingProvider>
          </EpicViewTabContext.Provider>
        </EpicSessionContext.Provider>
      </TooltipProvider>
    </QueryClientProvider>
  );
}

function renderOpenDrawer(
  frontChat: {
    readonly chatId: string;
    readonly hostId: string;
    readonly instanceId: string;
  } | null,
): void {
  useMobileTaskPanelStore.getState().setOpen(tabId, true);
  render(
    <MobileTaskPanelDrawer
      epicId={EPIC_ID}
      tabId={tabId}
      slot="primary"
      frontInstanceId={null}
      frontChat={frontChat}
    />,
    { wrapper: Providers },
  );
}

function searchInput(): HTMLInputElement {
  const input = screen.getByTestId("task-panel-bots-search-input");
  if (!(input instanceof HTMLInputElement)) {
    throw new Error("the search field is not an input");
  }
  return input;
}

beforeEach(() => {
  taskPanelLayout.reset();
  taskPanelLayout.setViewport(240);
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  warmTask();
});

afterEach(() => {
  cleanup();
  disposeAllChatSessions();
  coolAllEpics();
  queryClient.clear();
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  useTaskPanelStore.setState(useTaskPanelStore.getInitialState(), true);
  useMobileTaskPanelStore.setState({ openTabId: null });
  useInitialChatHandoffStore.setState(
    useInitialChatHandoffStore.getInitialState(),
    true,
  );
  useAuthStore.setState(useAuthStore.getInitialState(), true);
  taskPanelLayout.reset();
});

describe("the phone's task drawer with the Bots search box", () => {
  it("keeps the drawer open when Escape clears a box with text", async () => {
    const user = userEvent.setup();
    renderOpenDrawer(null);
    await user.type(searchInput(), "Needle");
    await user.keyboard("{Escape}");
    expect(searchInput().value).toBe("");
    expect(screen.getByTestId("mobile-task-panel-drawer")).toBeTruthy();
    expect(useMobileTaskPanelStore.getState().openTabId).toBe(tabId);
  });

  it("closes the drawer when Escape is pressed in an empty box", async () => {
    const user = userEvent.setup();
    renderOpenDrawer(null);
    searchInput().focus();
    await user.keyboard("{Escape}");
    expect(useMobileTaskPanelStore.getState().openTabId).toBeNull();
    expect(screen.queryByTestId("mobile-task-panel-drawer")).toBeNull();
  });

  it("closes the drawer when a result is opened", async () => {
    const user = userEvent.setup();
    renderOpenDrawer(null);
    await user.type(searchInput(), "Needle");
    await user.click(
      await screen.findByTestId("task-panel-bots-search-result").then((row) => {
        const button = row.querySelector("button");
        if (button === null) throw new Error("the result has no button");
        return button;
      }),
    );
    expect(useMobileTaskPanelStore.getState().openTabId).toBeNull();
  });
});

describe("the phone's task drawer menu for the chat behind it", () => {
  it("draws the switch with a shut eye while the chat is in Focused view", async () => {
    const user = userEvent.setup();
    act(() => {
      setCourierDetailedView(BOT_ID, false);
    });
    renderOpenDrawer({
      chatId: BOT_ID,
      hostId: HOST_ID,
      instanceId: "drawer-escape-tile",
    });
    await user.click(await screen.findByTestId("task-panel-more"));
    const item = await screen.findByRole("menuitem", { name: "Detailed view" });
    expect(item.querySelector("svg.lucide-eye-closed")).not.toBeNull();
    expect(item.querySelector("svg.lucide-eye")).toBeNull();
  });

  it("switches the chat to Detailed view and closes the drawer", async () => {
    const user = userEvent.setup();
    const detailed = renderHook(() => useCourierDetailedView(BOT_ID));
    act(() => {
      setCourierDetailedView(BOT_ID, false);
    });
    renderOpenDrawer({
      chatId: BOT_ID,
      hostId: HOST_ID,
      instanceId: "drawer-escape-tile",
    });
    await user.click(await screen.findByTestId("task-panel-more"));
    await user.click(
      await screen.findByRole("menuitem", { name: "Detailed view" }),
    );
    expect(detailed.result.current).toBe(true);
    expect(useMobileTaskPanelStore.getState().openTabId).toBeNull();
    expect(screen.queryByTestId("mobile-task-panel-drawer")).toBeNull();
  });

  it("switches a chat in Detailed view back and closes the drawer", async () => {
    const user = userEvent.setup();
    const detailed = renderHook(() => useCourierDetailedView(BOT_ID));
    act(() => {
      setCourierDetailedView(BOT_ID, true);
    });
    renderOpenDrawer({
      chatId: BOT_ID,
      hostId: HOST_ID,
      instanceId: "drawer-escape-tile",
    });
    await user.click(await screen.findByTestId("task-panel-more"));
    await user.click(
      await screen.findByRole("menuitem", { name: "Leave detailed view" }),
    );
    expect(detailed.result.current).toBe(false);
    expect(useMobileTaskPanelStore.getState().openTabId).toBeNull();
  });

  /** The menu's rows, once open, hold no switch and no stray separator. */
  async function expectMenuWithoutDetailedView(): Promise<void> {
    const user = userEvent.setup();
    await user.click(await screen.findByTestId("task-panel-more"));
    const menu = await screen.findByRole("menu");
    expect(
      screen.queryByRole("menuitem", { name: /detailed view/i }),
    ).toBeNull();
    const children = Array.from(menu.children);
    const isSeparator = (el: Element): boolean =>
      el.getAttribute("role") === "separator";
    expect(isSeparator(children[0])).toBe(false);
    expect(isSeparator(children[children.length - 1])).toBe(false);
    children.forEach((el, index) => {
      if (index > 0)
        expect(isSeparator(el) && isSeparator(children[index - 1])).toBe(false);
    });
  }

  it("leaves Files, Comments and Sharing out of the menu: they are tabs of the panel's row", async () => {
    renderOpenDrawer(null);
    await userEvent.setup().click(await screen.findByTestId("task-panel-more"));
    const menu = await screen.findByRole("menu");

    for (const name of ["Files", "Comments", "Sharing"]) {
      expect(within(menu).queryByRole("menuitem", { name })).toBeNull();
    }
  });

  it("offers no Detailed view, and no stray separator, for a worker chat in front", async () => {
    renderOpenDrawer({
      chatId: WORKER_ID,
      hostId: HOST_ID,
      instanceId: "drawer-escape-tile",
    });
    await expectMenuWithoutDetailedView();
  });

  it("offers no Detailed view, and no stray separator, for an old chat nothing has been sent in", async () => {
    act(() => {
      setCourierDetailedView(OLD_BOT_ID, false);
    });
    renderOpenDrawer({
      chatId: OLD_BOT_ID,
      hostId: HOST_ID,
      instanceId: "drawer-escape-tile",
    });
    await expectMenuWithoutDetailedView();
  });

  it("shows no grey dot and keeps the accessible name More when the task holds failed moves", async () => {
    const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
    if (handle === null) throw new Error(`${EPIC_ID} is not warm`);
    act(() => {
      handle.store.setState({
        poolReplacementReparentFailures: [
          {
            state: "abandoned",
            commandId: "cmd-reparent-1",
            intent: {
              kind: "reparent-artifact",
              artifactId: "spec-1",
              parentId: null,
            },
          },
        ],
      });
    });
    renderOpenDrawer(null);

    const more = await screen.findByTestId("task-panel-more");
    expect(screen.queryByTestId("task-panel-more-status")).toBeNull();
    expect(more.getAttribute("aria-label")).toBe("More");
  });
});

describe("the phone's task drawer while its task reconnects", () => {
  function renderDrawerDuring(presentation: EpicSessionPresentation): void {
    useMobileTaskPanelStore.getState().setOpen(tabId, true);
    render(
      <EpicSessionPresentationContext.Provider value={presentation}>
        <MobileTaskPanelDrawer
          epicId={EPIC_ID}
          tabId={tabId}
          slot="primary"
          frontInstanceId={null}
          frontChat={null}
        />
      </EpicSessionPresentationContext.Provider>,
      { wrapper: Providers },
    );
  }

  const SESSION_HOSTS = {
    targetHostId: null,
    originalHostId: null,
    retry: () => undefined,
    openOnOriginalHost: () => undefined,
  };

  it.each(["establishing", "failed"] as const)(
    "takes no input while the task is %s",
    (kind) => {
      renderDrawerDuring({ kind, ...SESSION_HOSTS });

      expect(
        screen.getByTestId("mobile-task-panel-drawer").hasAttribute("inert"),
      ).toBe(true);
    },
  );

  it("takes input once the task is ready", () => {
    renderDrawerDuring({ kind: "ready", ...SESSION_HOSTS });

    expect(
      screen.getByTestId("mobile-task-panel-drawer").hasAttribute("inert"),
    ).toBe(false);
  });
});

const SENT_USER = "drawer-escape-user";
const FIRST_CHAT_ID = "drawer-escape-first-chat";

function signIn(): void {
  useAuthStore.getState().setSignedIn(
    {
      userId: SENT_USER,
      userName: "Drawer User",
      email: "drawer@example.invalid",
    },
    { userId: SENT_USER, username: "Drawer User" },
    [],
  );
}

/** The Send's own registration: it marks the record as this session's. */
function sendFirstMessage(): void {
  expect(
    registerInitialChatHandoff({
      hostId: HOST_ID,
      userId: SENT_USER,
      epicId: EPIC_ID,
      chatId: FIRST_CHAT_ID,
      content: { type: "doc", content: [] },
      settings: PICKED_SETTINGS,
      worktreeIntent: null,
      placement: null,
      opensNewTask: true,
      messageId: "drawer-escape-message",
      clientActionId: "drawer-escape-action",
      createdAt: 1,
    }),
  ).toBe(true);
}

/** The drawer of a task with no session handle and no snapshot yet. */
function renderDrawerBeforeSession(): void {
  useMobileTaskPanelStore.getState().setOpen(tabId, true);
  render(
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <EpicSessionContext.Provider value={null}>
          <EpicViewTabContext.Provider value={tabId}>
            <SnapshotLoadingProvider
              value={{ snapshotLoaded: false, snapshotFetchError: null }}
            >
              <MobileTaskPanelDrawer
                epicId={EPIC_ID}
                tabId={tabId}
                slot="primary"
                frontInstanceId={null}
                frontChat={null}
              />
            </SnapshotLoadingProvider>
          </EpicViewTabContext.Provider>
        </EpicSessionContext.Provider>
      </TooltipProvider>
    </QueryClientProvider>,
  );
}

function drawer(): HTMLElement {
  return screen.getByTestId("mobile-task-panel-drawer");
}

/** The usual opening state: no bot row, a busy placeholder. */
function expectUsualLoadingDrawer(): void {
  expect(screen.queryByTestId("task-panel-bot-row")).toBeNull();
  expect(within(drawer()).queryByText("New bot")).toBeNull();
  expect(drawer().querySelector('[aria-busy="true"]')).not.toBeNull();
}

describe("the phone's task drawer for a task just sent, before its session opens", () => {
  it("lists the one New bot, then shows Artifacts empty", async () => {
    const user = userEvent.setup();
    signIn();
    sendFirstMessage();
    renderDrawerBeforeSession();

    await user.click(await screen.findByRole("tab", { name: /bots/i }));
    const rows = await screen.findAllByTestId("task-panel-bot-row");
    expect(rows).toHaveLength(1);
    expect(rows[0].textContent).toContain("New bot");

    await user.click(screen.getByRole("tab", { name: /artifacts/i }));
    expect(await screen.findByText("No artifacts yet.")).toBeTruthy();
    expect(
      drawer().querySelector('[aria-busy="true"], [data-slot="skeleton"]'),
    ).toBeNull();
  });
});

describe("the phone's task drawer for an older task whose first message is still stored", () => {
  it("shows no seeded bot in another renderer that reads the stored record", async () => {
    signIn();
    sendFirstMessage();
    const storageKey = recordMapStorageKey(
      persistKey(STORE_KEYS.initialChatHandoff),
      initialChatHandoffKey({
        hostId: null,
        userId: SENT_USER,
        epicId: EPIC_ID,
      }),
    );
    const stored = localStorage.getItem(storageKey);
    expect(stored).not.toBeNull();
    // Another renderer: empty memory, the same storage, then its own read.
    useInitialChatHandoffStore.setState(
      useInitialChatHandoffStore.getInitialState(),
      true,
    );
    localStorage.setItem(storageKey, stored ?? "");
    await useInitialChatHandoffStore.persist.rehydrate();
    expect(
      selectInitialChatHandoff(useInitialChatHandoffStore.getState(), {
        hostId: null,
        userId: SENT_USER,
        epicId: EPIC_ID,
      })?.chatId,
    ).toBe(FIRST_CHAT_ID);

    renderDrawerBeforeSession();

    expectUsualLoadingDrawer();
    expect(
      renderHook(() => useNewTaskHandoff(EPIC_ID)).result.current,
    ).toBeNull();
  });
});
