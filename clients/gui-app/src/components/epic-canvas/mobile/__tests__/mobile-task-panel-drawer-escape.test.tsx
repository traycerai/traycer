import type { ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  within,
} from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { toast } from "sonner";
import { taskPanelLayout } from "@/components/task-bots/task-panel/__tests__/task-panel-virtual-layout";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { FailedCommentToasts } from "@/components/canvas-artifact/failed-comment-toasts";
import { CanvasFrameRegistry } from "@/components/canvas-artifact/canvas-frame-registry";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";
import { AnchoredDraftPopover } from "@/components/comments/anchored-draft-popover";
import { composerEditorAt } from "@/components/comments/__tests__/comment-submit-test-support";
import { SnapshotLoadingProvider } from "@/components/epic-canvas/snapshots/snapshot-loading-context";
import { MobileTaskPanelDrawer } from "@/components/epic-canvas/mobile/mobile-task-panel-drawer";
import { selectMobileTile } from "@/components/epic-canvas/mobile/mobile-tile-selection";
import { EpicViewTabContext } from "@/components/epic-canvas/view-tab-context";
import {
  chatProjection,
  coolAllEpics,
  warmEpic,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { Toaster } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  answerError,
  ARTIFACT_ID as CANVAS_ID,
  closeCommentSession,
  CONTENT,
  EPIC_ID as COMMENT_EPIC_ID,
  openCommentSession,
  pressComment,
  type CommentSession,
} from "@/lib/comments/__tests__/pending-comment-test-support";
import {
  clearCommentEditorRegistryForTests,
  registerCommentEditor,
} from "@/lib/comments/comment-editor-registry";
import {
  installShellForm,
  SHELL_WIDTH_TWO_TILES,
} from "../../../../../__tests__/mobile-level2-form-harness";
import { registerShownSurface } from "@/lib/comments/__tests__/comment-tile-test-support";
import {
  __getOpenEpicRegistryForTests,
  EpicSessionContext,
  getOpenEpicRegistry,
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
import { useAnchoredDraftStore } from "@/stores/comments/anchored-draft-store";
import { readPendingComment } from "@/stores/comments/pending-comment-store";
import { useEpicCanvas, useEpicCanvasStore } from "@/stores/epics/canvas/store";
import {
  initialChatHandoffKey,
  registerInitialChatHandoff,
  selectInitialChatHandoff,
  useInitialChatHandoffStore,
} from "@/stores/epics/initial-chat-handoff-store";
import { persistKey, STORE_KEYS } from "@/lib/persist";
import { recordMapStorageKey } from "@/lib/persist/keys";
import { useNewTaskHandoff } from "@/stores/epics/use-new-task-handoff";
import { useLeftPanelStore } from "@/stores/epics/left-panel-store";
import { PICKED_SETTINGS } from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import { useMobileTaskPanelStore } from "@/stores/layout/mobile-task-panel-store";
import { useTaskPanelStore } from "@/stores/task-bots/task-panel-store";
import { STILL_COMMENT_SURFACE } from "@/components/comments/test-support/still-comment-surface";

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

// "Move to…" looks the task up, which here never answers: no move is offered.
vi.mock(
  "@/hooks/epic/use-epic-get-task-contexts-query",
  async (importOriginal) => {
    const support =
      await import("@/components/layout/tabs/__tests__/task-menu-test-support");
    return {
      ...(await importOriginal<
        typeof import("@/hooks/epic/use-epic-get-task-contexts-query")
      >()),
      useEpicGetTaskContexts: support.taskContextsHookFrom(
        () => new Promise(() => undefined),
      ),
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

/** The web app's address the shell gives, for the "Copy link" case. */
const copyLink = vi.hoisted(() => ({ webAppBaseUrl: null as string | null }));
vi.mock("@/providers/use-runner-host", async (importOriginal) => {
  const original =
    await importOriginal<typeof import("@/providers/use-runner-host")>();
  return {
    ...original,
    useRunnerHostOrNull: () => {
      const real = original.useRunnerHostOrNull();
      return copyLink.webAppBaseUrl === null
        ? real
        : { webAppBaseUrl: copyLink.webAppBaseUrl };
    },
  };
});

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

  it("copies the task's web address", async () => {
    copyLink.webAppBaseUrl = "https://app.test";
    try {
      const user = userEvent.setup();
      // Installed after `setup`, which puts its own clipboard in place.
      const writeText = vi
        .spyOn(navigator.clipboard, "writeText")
        .mockResolvedValue(undefined);
      renderOpenDrawer({
        chatId: BOT_ID,
        hostId: HOST_ID,
        instanceId: "drawer-escape-tile",
      });
      await user.click(await screen.findByTestId("task-panel-more"));
      await user.click(
        await screen.findByRole("menuitem", { name: "Copy link" }),
      );

      expect(writeText).toHaveBeenCalledExactlyOnceWith(
        `https://app.test/task/${EPIC_ID}`,
      );
    } finally {
      copyLink.webAppBaseUrl = null;
    }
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

describe("a failed comment and the phone's drawer", () => {
  const CANVAS_TILE = "drawer-escape-canvas-tile";
  let session: CommentSession;
  let commentTabId = "";

  /**
   * jsdom computes no animation, so the drawer would leave the moment it
   * closes. Its content and overlay report one that changes on close instead,
   * which Radix plays out, keeping them mounted, until `animationend`.
   */
  let animation = "enter";
  const width = window.innerWidth;

  beforeEach(() => {
    animation = "enter";
    const computed = window.getComputedStyle.bind(window);
    vi.spyOn(window, "getComputedStyle").mockImplementation(
      (element, pseudo) => {
        const real = computed(element, pseudo);
        const slot = element.getAttribute("data-slot");
        if (slot !== "sheet-content" && slot !== "sheet-overlay") return real;
        return new Proxy(real, {
          get: (target, property) => {
            if (property === "animationName") return animation;
            const value: unknown = Reflect.get(target, property);
            if (typeof value !== "function") return value;
            return (...args: ReadonlyArray<unknown>): unknown =>
              Reflect.apply(value, target, args);
          },
        });
      },
    );
    session = openCommentSession();
    // The box focuses its field a frame after it mounts.
    vi.useFakeTimers({
      toFake: [
        "setTimeout",
        "clearTimeout",
        "setInterval",
        "clearInterval",
        "requestAnimationFrame",
        "cancelAnimationFrame",
        "Date",
        "performance",
      ],
    });
  });

  afterEach(() => {
    window.innerWidth = width;
    toast.dismiss();
    cleanup();
    vi.restoreAllMocks();
    clearCommentEditorRegistryForTests();
    useAnchoredDraftStore.setState({ byEpicId: {} });
    useLeftPanelStore.setState(useLeftPanelStore.getInitialState(), true);
    closeCommentSession();
  });

  const advance = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
  const openDraft = () =>
    useAnchoredDraftStore.getState().byEpicId[COMMENT_EPIC_ID];

  /** The canvas open in the task, with one comment the computer refused. */
  async function refuseCommentOnCanvas() {
    const handle = getOpenEpicRegistry().peek(COMMENT_EPIC_ID);
    if (handle === null) throw new Error("the task is not open");
    handle.store.setState({
      snapshotLoaded: true,
      artifacts: {
        allIds: [CANVAS_ID],
        byId: {
          [CANVAS_ID]: {
            id: CANVAS_ID,
            kind: "canvas",
            title: "Canvas",
            folderName: "canvas",
            parentId: null,
            artifactRoomId: null,
            createdAt: 1,
            updatedAt: 1,
            status: null,
            createdManually: false,
          },
        },
      },
    });
    commentTabId = useEpicCanvasStore
      .getState()
      .openEpicTab(COMMENT_EPIC_ID, "Task");
    useEpicCanvasStore.getState().openTileInTab(commentTabId, {
      id: CANVAS_ID,
      instanceId: CANVAS_TILE,
      type: "canvas",
      name: "Canvas",
      hostId: HOST_ID,
    });
    useLeftPanelStore.getState().setActivePanelId(commentTabId, "comments");
    registerCommentEditor({
      epicId: COMMENT_EPIC_ID,
      artifactId: CANVAS_ID,
      tileInstanceId: CANVAS_TILE,
      isActive: true,
      isOnScreen: true,
      draftOwner: { tileId: CANVAS_TILE },
      reveal: () => true,
    });
    session.answer = answerError("E_INVALID_ARGUMENT");
    const entry = await pressComment({ tileId: CANVAS_TILE });
    await advance(0);
    return { handle, threadId: entry.request.ids.threadId };
  }

  /**
   * The drawer on the comments of the canvas on screen, holding the refused
   * comment, beside the box that canvas's tile would draw.
   */
  async function renderRefusedInDrawer(): Promise<string> {
    const { handle, threadId } = await refuseCommentOnCanvas();
    useMobileTaskPanelStore.getState().setOpen(commentTabId, true);
    render(
      <QueryClientProvider client={queryClient}>
        <TooltipProvider>
          <EpicSessionContext.Provider value={handle}>
            <EpicViewTabContext.Provider value={commentTabId}>
              <SnapshotLoadingProvider
                value={{ snapshotLoaded: true, snapshotFetchError: null }}
              >
                <MobileTaskPanelDrawer
                  epicId={COMMENT_EPIC_ID}
                  tabId={commentTabId}
                  slot="primary"
                  frontInstanceId={CANVAS_TILE}
                  frontChat={null}
                />
                <AnchoredDraftPopover
                  epicId={COMMENT_EPIC_ID}
                  artifactId={CANVAS_ID}
                  tileId={CANVAS_TILE}
                  hostClient={session.client}
                  isOnPage={() => false}
                  onCreated={() => undefined}
                  onClosed={() => undefined}
                  sendToChat={null}
                  surface={STILL_COMMENT_SURFACE}
                />
              </SnapshotLoadingProvider>
            </EpicViewTabContext.Provider>
          </EpicSessionContext.Provider>
        </TooltipProvider>
      </QueryClientProvider>,
    );
    await advance(0);
    return threadId;
  }

  function pressEdit(): void {
    animation = "exit";
    fireEvent.click(
      within(drawer()).getByRole("button", { name: "Edit", hidden: true }),
    );
  }

  async function endExit(): Promise<void> {
    const leaving = document.querySelectorAll(
      '[data-slot="sheet-content"], [data-slot="sheet-overlay"]',
    );
    const done = new Event("animationend", { bubbles: true });
    Object.defineProperty(done, "animationName", { value: "exit" });
    act(() => {
      leaving.forEach((element) => element.dispatchEvent(done));
    });
    await advance(0);
  }

  it("reopens the box, focused, only once the drawer is gone, without asking to discard", async () => {
    const confirm = vi.spyOn(window, "confirm");
    const threadId = await renderRefusedInDrawer();

    pressEdit();
    await advance(1_000);

    expect(drawer()).toBeTruthy();
    expect(openDraft()).toBeUndefined();
    expect(readPendingComment(COMMENT_EPIC_ID, threadId)).not.toBeNull();

    await endExit();
    await advance(100);

    expect(screen.queryByTestId("mobile-task-panel-drawer")).toBeNull();
    expect(openDraft()?.content).toEqual(CONTENT);
    expect(screen.getByRole("dialog", { name: "New comment" })).toBeTruthy();
    const field = composerEditorAt(0).view.dom;
    expect(field.textContent).toBe("Needs attention");
    expect(document.activeElement).toBe(field);
    expect(readPendingComment(COMMENT_EPIC_ID, threadId)).toBeNull();
    expect(confirm).not.toHaveBeenCalled();
  });

  it("leaves the comment pending when the drawer is opened again before it was gone", async () => {
    const threadId = await renderRefusedInDrawer();

    pressEdit();
    animation = "enter";
    act(() => {
      useMobileTaskPanelStore.getState().setOpen(commentTabId, true);
    });
    await advance(1_000);
    expect(openDraft()).toBeUndefined();
    expect(readPendingComment(COMMENT_EPIC_ID, threadId)).not.toBeNull();

    animation = "exit";
    fireEvent.keyDown(drawer(), { key: "Escape" });
    await endExit();

    expect(screen.queryByTestId("mobile-task-panel-drawer")).toBeNull();
    expect(openDraft()).toBeUndefined();
    expect(readPendingComment(COMMENT_EPIC_ID, threadId)).not.toBeNull();
  });

  /**
   * The failed comment's toasts and the phone's drawer over the tile in front,
   * whose instance id the returned function reads.
   */
  function renderFailedToast(handle: OpenEpicStoreHandle): () => string | null {
    // A canvas that no longer has the comment's board, so no pin marks it.
    const registry = new CanvasFrameRegistry();
    registry.setView({
      tool: "select",
      play: false,
      playedBoard: null,
      commenting: false,
      setCommenting: () => undefined,
      outlinesSelection: true,
      order: [],
      drawn: { pages: [""], boards: [] },
      sourceForBoard: () => null,
      revealBoard: () => false,
      notePages: new Map(),
      placedBoards: new Map(),
      placedOn: () => ({ notes: new Map(), boards: new Map() }),
      revealCanvasPin: () => false,
      page: null,
      clearNodeSelection: () => undefined,
    });
    const frontTile = (): string | null => {
      const canvas = useEpicCanvasStore.getState().canvasByTabId[commentTabId];
      return canvas === undefined
        ? null
        : (selectMobileTile(canvas)?.ref.instanceId ?? null);
    };
    function DrawerOverFrontTile(): ReactNode {
      const canvas = useEpicCanvas(commentTabId);
      return (
        <MobileTaskPanelDrawer
          epicId={COMMENT_EPIC_ID}
          tabId={commentTabId}
          slot="primary"
          frontInstanceId={selectMobileTile(canvas)?.ref.instanceId ?? null}
          frontChat={null}
        />
      );
    }
    render(
      <QueryClientProvider client={queryClient}>
        <TooltipProvider>
          <EpicSessionContext.Provider value={handle}>
            <EpicViewTabContext.Provider value={commentTabId}>
              <SnapshotLoadingProvider
                value={{ snapshotLoaded: true, snapshotFetchError: null }}
              >
                <DrawerOverFrontTile />
                <FailedCommentToasts
                  scope={{
                    epicId: COMMENT_EPIC_ID,
                    artifactId: CANVAS_ID,
                    artifactTitle: "Canvas",
                    artifactType: "canvas",
                    hostId: HOST_ID,
                    viewTabId: commentTabId,
                  }}
                  registry={registry}
                />
                <Toaster />
              </SnapshotLoadingProvider>
            </EpicViewTabContext.Provider>
          </EpicSessionContext.Provider>
        </TooltipProvider>
      </QueryClientProvider>,
    );
    return frontTile;
  }

  it("ends with the drawer open on Show comment while another tile is in front", async () => {
    window.innerWidth = 390;
    const { handle } = await refuseCommentOnCanvas();
    useEpicCanvasStore.getState().openTileInTab(commentTabId, {
      id: "drawer-escape-spec",
      instanceId: "drawer-escape-spec-tile",
      type: "spec",
      name: "Spec",
      hostId: HOST_ID,
    });
    const frontTile = renderFailedToast(handle);
    await advance(1_100);
    expect(frontTile()).toBe("drawer-escape-spec-tile");
    expect(screen.queryByTestId("mobile-task-panel-drawer")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Show comment" }));
    await advance(1_000);

    expect(frontTile()).toBe(CANVAS_TILE);
    expect(drawer()).toBeTruthy();
  });

  it("shows the place in a phone's second tile on Show comment, both tiles staying", async () => {
    // The installed app at a width that fits two tiles.
    const shell = installShellForm(SHELL_WIDTH_TWO_TILES);
    onTestFinished(shell.dispose);
    const reveal = vi.fn(() => true);
    // Ahead of the surface the refused comment was written on.
    registerShownSurface(
      {
        epicId: COMMENT_EPIC_ID,
        artifactId: CANVAS_ID,
        tileInstanceId: CANVAS_TILE,
      },
      reveal,
    );
    const { handle, threadId } = await refuseCommentOnCanvas();
    useEpicCanvasStore.getState().openTileInTab(commentTabId, {
      id: "drawer-escape-spec",
      instanceId: "drawer-escape-spec-tile",
      type: "spec",
      name: "Spec",
      hostId: HOST_ID,
    });
    useEpicCanvasStore.getState().setMobileSecondaryTile(commentTabId, {
      instanceId: CANVAS_TILE,
      transient: false,
    });
    const frontTile = renderFailedToast(handle);
    await advance(1_100);
    reveal.mockClear();

    fireEvent.click(screen.getByRole("button", { name: "Show comment" }));
    await advance(1_000);

    expect(reveal).toHaveBeenCalledExactlyOnceWith(threadId);
    expect(frontTile()).toBe("drawer-escape-spec-tile");
    expect(
      useEpicCanvasStore.getState().mobileSecondaryTileByTabId[commentTabId]
        ?.instanceId,
    ).toBe(CANVAS_TILE);
  });
});
