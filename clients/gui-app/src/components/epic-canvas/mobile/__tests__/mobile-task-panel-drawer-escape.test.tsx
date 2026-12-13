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
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useMobileTaskPanelStore } from "@/stores/layout/mobile-task-panel-store";
import { useTaskPanelStore } from "@/stores/task-bots/task-panel-store";
import { useLeftPanelStore } from "@/stores/epics/left-panel-store";
import { useNewConversationModalOpenStore } from "@/stores/epics/new-conversation-modal-open-store";
import { projectTreeSlice } from "@/stores/epics/open-epic/projection-helpers";
import { chatTreeLayout } from "@/__tests__/chat-tree-virtual-layout";

// The Bots heading's ⋯ menu resolves where "Add agent" would start a chat,
// which asks for a computer's client; none of this suite's claims go through one.
vi.mock("@/hooks/host/use-host-client-for-host-id", async (importOriginal) =>
  (
    await import("@/components/epic-canvas/sidebar/__tests__/chat-tree-host-mocks")
  ).hostClientForHostIdMock(importOriginal),
);

// jsdom has no layout, so the workers' rows are drawn by the stand-in
// virtualizer, and the tree's host hooks answer for one reachable computer.
vi.mock("@tanstack/react-virtual", async (importOriginal) =>
  (await import("@/__tests__/chat-tree-virtual-layout")).mockReactVirtual(
    importOriginal,
  ),
);
vi.mock(
  "@/hooks/epic/use-task-hosts-view",
  async () =>
    (
      await import("@/components/epic-canvas/sidebar/__tests__/chat-tree-host-mocks")
    ).taskHostsViewMock,
);
vi.mock(
  "@/hooks/pr/use-owner-pr-references",
  async () =>
    (
      await import("@/components/epic-canvas/sidebar/__tests__/chat-tree-host-mocks")
    ).ownerPrReferencesMock,
);
vi.mock(
  "@/hooks/notifications/use-fleet-notification-indicators",
  async (importOriginal) =>
    (
      await import("@/components/epic-canvas/sidebar/__tests__/chat-tree-host-mocks")
    ).notificationIndicatorsMock(importOriginal),
);
vi.mock("@/hooks/agent/use-host-reachability", async (importOriginal) =>
  (
    await import("@/components/epic-canvas/sidebar/__tests__/chat-tree-host-mocks")
  ).hostReachabilityMock(importOriginal),
);
vi.mock("@/hooks/chats/use-cloud-chat-queries", async (importOriginal) =>
  (
    await import("@/components/epic-canvas/sidebar/__tests__/chat-tree-host-mocks")
  ).cloudChatQueriesMock(importOriginal),
);

// "Add agent" on a phone starts an empty chat through the switcher's own hook,
// whose suite holds the create; here the item's claim is that it asks for one
// under no bot, and not for the desktop's dialog.
const newChat = vi.hoisted(() => ({
  start: vi.fn<(parentId: string | null) => void>(),
  phone: true,
}));
vi.mock("@/components/epic-canvas/mobile/use-switcher-new-chat", () => ({
  useSwitcherNewChat: () => ({
    start: newChat.start,
    isPending: false,
    unavailable: false,
  }),
}));
vi.mock("@/hooks/ui/use-mobile-viewport", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/hooks/ui/use-mobile-viewport")>()),
  useIsMobileViewport: () => newChat.phone,
}));

// The drawer draws only for the task on screen; which task that is, is the
// tab strip's, not under test here.
vi.mock("@/components/epic-canvas/mobile/use-tab-presented", () => ({
  useTabPresented: () => true,
}));

// The panel's connection status reads host runtimes this test does not mount.
vi.mock("@/components/epic-canvas/panels/epic-connection-pill", () => ({
  EpicConnectionStatusDot: () => null,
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
}));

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
  if (handle === null) throw new Error(`${EPIC_ID} is not warm`);
  return (
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <EpicSessionContext.Provider value={handle}>
          <EpicViewTabContext.Provider value={tabId}>
            <SnapshotLoadingProvider
              value={{ snapshotLoaded: true, snapshotFetchError: null }}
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
  chatTreeLayout.reset();
  newChat.start.mockReset();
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
  useNewConversationModalOpenStore.getState().close();
  useLeftPanelStore.getState().setBotsWorkersView(EPIC_ID, {
    showWorkers: false,
    workingOnly: false,
  });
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

describe("the phone's task drawer with the Bots workers", () => {
  beforeEach(() => {
    const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
    if (handle === null) throw new Error(`${EPIC_ID} is not warm`);
    const { chats, artifacts } = handle.store.getState();
    handle.store.setState({
      permissionRole: "editor",
      tree: projectTreeSlice(artifacts, chats),
    });
    useLeftPanelStore
      .getState()
      .setBotsWorkersView(EPIC_ID, { showWorkers: true, workingOnly: false });
  });

  it("draws the ⋯ menu beside the Bots heading, with the filter", async () => {
    renderOpenDrawer(null);

    const more = await screen.findByRole("button", {
      name: "More worker actions",
    });
    const botsList = screen.getByTestId("task-panel-bots");
    expect(botsList.contains(more)).toBe(true);
    expect(
      more.parentElement?.contains(
        screen.getByTestId("task-panel-bots-filter"),
      ),
    ).toBe(true);
  });

  it("starts an empty chat under no bot from Add agent, with no dialog", async () => {
    const user = userEvent.setup();
    renderOpenDrawer(null);

    await user.click(await screen.findByTestId("epic-sidebar-more-chats"));
    await user.click(await screen.findByTestId("epic-sidebar-add-chat-root"));

    expect(newChat.start).toHaveBeenCalledExactlyOnceWith(null);
    expect(useNewConversationModalOpenStore.getState().request).toBeNull();
  });

  it("selects workers from the ⋯ menu: the heading shows the selection actions, rows get checkboxes, and Cancel brings the menu back", async () => {
    const user = userEvent.setup();
    renderOpenDrawer(null);

    await user.click(await screen.findByTestId("epic-sidebar-more-chats"));
    await user.click(
      await screen.findByTestId("task-panel-bots-select-workers"),
    );

    expect(
      screen.getByTestId("epic-sidebar-artifact-selection-count").textContent,
    ).toBe("0 selected");
    expect(screen.queryByTestId("epic-sidebar-more-chats")).toBeNull();
    expect(screen.queryByTestId("task-panel-bots-filter")).toBeNull();
    await user.click(screen.getByTestId(`epic-sidebar-select-${WORKER_ID}`));
    expect(
      screen.getByTestId("epic-sidebar-artifact-selection-count").textContent,
    ).toBe("1 selected");

    await user.click(screen.getByRole("button", { name: "Cancel selection" }));

    expect(screen.getByTestId("epic-sidebar-more-chats")).toBeTruthy();
    expect(screen.queryByTestId(`epic-sidebar-select-${WORKER_ID}`)).toBeNull();
  });
});

describe("the phone's task drawer menu for the chat behind it", () => {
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
});

describe("the phone's task drawer while its task reconnects", () => {
  function renderDrawerDuring(presentation: EpicSessionPresentation): void {
    useMobileTaskPanelStore.getState().setOpen(tabId, true);
    render(
      <EpicSessionPresentationContext.Provider value={presentation}>
        <MobileTaskPanelDrawer
          epicId={EPIC_ID}
          tabId={tabId}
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
