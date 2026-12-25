import { useEffect, type ReactNode } from "react";
import {
  MobileStripFormContext,
  type MobileStripForm,
} from "@/components/layout/tabs/mobile-strip-form-context";
import { createRoot } from "react-dom/client";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { LazyMotion, domAnimation, domMax } from "motion/react";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import { getOpenEpicRegistry } from "@/lib/registries/epic-session-registry";
import { useEpicDndStore } from "@/components/epic-canvas/dnd/dnd-store";
import { RootDndProvider } from "@/components/epic-canvas/dnd/root-dnd-provider";
import { FixtureOrganizationContext } from "./organization-fixture-context";
import { FIXTURE_ORGANIZATION_OWNER_ID } from "./organization-seed";
import {
  FIXTURE_LOCAL_HOST,
  seedFactoryTasks,
  seedListedTasks,
  type SeededTask,
} from "./listed-tasks-seed";
import { ViewerContext } from "./viewer-context";
import { TabNavigationRouteBridge } from "@/components/layout/bridges/tab-navigation-route-bridge";
import { SideTabStrip } from "@/components/layout/tabs/side-strip/side-tab-strip";
import { publishTabDetachHandler } from "@/components/layout/tabs/tab-detach-channel";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  HostRuntimeProvider,
  hostRpcRegistry,
  type HostRpcRegistry,
  type MessengerFactory,
} from "@/lib/host";
import {
  DEFAULT_ARRANGEMENT,
  type EdgeSide,
} from "@/lib/layout/layout-arrangement";
import { NotificationFeedModeContext } from "@/lib/notifications/notification-feed-mode-context";
import { installTabSyncCoordinator } from "@/lib/tab-sync/tab-sync-coordinator";
import { ThemeProvider } from "@/providers/theme-provider";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useLayoutStore } from "@/stores/layout/layout-store";
import { useSideTabStripStore } from "@/stores/layout/side-tab-strip-store";
import { useSettingsStore } from "@/stores/settings/settings-store";
import { tabItemId, tabRefKey, type StripItem } from "@/stores/tabs/layout";
import { selectHostFocusedRef } from "@/stores/tabs/selectors";
import { useTabsStore } from "@/stores/tabs/store";
import type { EpicCanvasTileRef } from "@/stores/epics/canvas/types";
import {
  moveSideStripLongListTask,
  seedSideStripLongList,
  seedSideStripMarks,
  seedSideStripPairs,
  seedSideStripSections,
  seedSideStripTabs,
  seedSideStripWaitingAgents,
  setSideStripCompletionUnread,
  type SeededSection,
} from "./side-tab-strip-seed";
import { seedDraftsAndSystemTabs } from "./draft-tabs-seed";
import { TaskListInDrawerContext } from "@/components/layout/tabs/side-strip/task-list-in-drawer";
import "@/lib/theme-applier";
import "@/index.css";
import { AppColumnFrame } from "@/components/layout/app-column-frame";
import { MobileAppHeader } from "@/components/layout/header/mobile-app-header";
import { useMobileHistorySwipes } from "@/components/layout/shell/use-mobile-history-swipes";
import { useShellStrip } from "@/components/layout/shell/use-shell-strip";
import { MobileStripFormScope } from "@/components/layout/tabs/mobile-strip-form-scope";
import {
  setMobileApp,
  setMobileAppPlatform,
  setPhoneLayoutOnly,
} from "@/lib/mobile-app";
import { setNativeKeyboardState } from "@/lib/native-keyboard";
import { createPageQueryClient } from "./page-query-client";

/**
 * THE VERTICAL STRIP'S DRAG GESTURE, in real Chrome with real mouse
 * input.
 *
 * The real `SideTabStrip` at `?edge=left|right` inside the real
 * `RootDndProvider`, over a seeded tabs store (six tabs, one split), so the
 * row list's scroller, its frames and the rows' drag handles
 * are the ones the provider measures. The driver drags rows along y (a
 * reorder with neighbours displacing, a drop on a row's half that pairs two
 * tabs into a split, a split dragged whole) and sideways out of the strip
 * (the tear-off preview and the new-window request).
 *
 * The content beside the strip is an empty surface, and the strip's other
 * side is a 48px margin so the window edge is not the strip's own edge: that
 * margin is where "pulling toward the window edge" lands, which must not tear
 * off until the pointer leaves the viewport.
 *
 * The real `TabNavigationRouteBridge` is mounted, as the shell mounts it, so a
 * drop that pairs two tabs commits through the tab navigation controller the
 * way it does in the app; the task routes it navigates to render nothing.
 *
 * What is NOT real: the new-window request is recorded, not performed. The
 * route-tree owner that opens a window (`TabDetachOwner`) needs the desktop
 * windows bridge; the fixture publishes a detach handler on the same channel
 * that owner publishes on, so the product's own tear-off decision is what
 * calls it. Opening the window is the Staging pass's.
 *
 * `?scene=sections` puts the strip in the Activity view over a seeded set of
 * tasks that fills every section (Needs you, To review, Working, Idle), for
 * the claims only real layout answers: the rows' heights and what truncates
 * first at the narrowest width.
 *
 * `?scene=sections&tasks=20` is that view over twenty tasks, enough to overflow
 * the list, and `moveTask` puts one of them in another section as its state
 * changing would.
 *
 * `?tasks=pairs` is the split pairs' boards: a task, the current pair, a second
 * pair and Start Page, in either view.
 *
 * `&agents=waiting` names the agent behind each waiting prompt (sections and
 * pairs), so a Needs you task can expand to the agent that asks.
 *
 * `&titles=long` gives the sections scene's Staging a title and a request
 * longer than an expanded strip's row, so their clip and fade have work to do.
 *
 * `&view=bots` lists each task's live bots and threads under its row, Side tab
 * view's "Tabs, bots and threads"; without it the list is the default, tabs
 * only.
 *
 * `&viewer=1` (with `?tasks=marks`) signs a person in and lists every row of
 * the marks scene as a team's task, "Everything at once" as one shared with
 * them, so each row draws the people icon beside its marks.
 *
 * `&rail=1` collapses the strip to the rail, which in the sections scene runs
 * the same tasks as tiles in the same sections.
 *
 * `window.__sideTabStripProbe.ready` gates all of it.
 */

interface SideTabStripProbe {
  readonly ready: boolean;
  readonly edge: EdgeSide;
  /** Back to the seeded tabs, so every gesture starts from the same strip. */
  readonly reset: () => void;
  /** The strip's items, each as its tab keys (`epic:<id>`). */
  readonly items: () => ReadonlyArray<ReadonlyArray<string>>;
  /** Whether the provider is showing the tear-off preview right now. */
  readonly tearOffPreview: () => boolean;
  /** The tab keys a released tear-off asked to open in a new window. */
  readonly detachRequests: () => ReadonlyArray<string>;
  /** Puts a task's title back to generating, so its row shows the spinner glyph. */
  readonly markTitlePending: (epicId: string, title: string) => void;
  /** Sets the expanded strip's width, in CSS pixels. */
  readonly setWidth: (widthPx: number) => void;
  /** Moves a long-list task to a section (`tasks=20` only). */
  readonly moveTask: (epicId: string, section: SeededSection) => void;
  /** The task's name as the host settles it after a rename. */
  readonly renameTask: (epicId: string, name: string) => void;
  /** Makes a task's tab the active one, as a shortcut or a palette jump would. */
  readonly activate: (epicId: string) => void;
  /** Changes one marks-scene completion's read state. */
  readonly setCompletionUnread: (epicId: string, unread: boolean) => void;
  /** Opens or closes a second tile beside the active task's first. */
  readonly setSecondTile: (open: boolean) => void;
  /** Raises or lowers the phone's keyboard, as its shell reports it. */
  readonly setKeyboardOpen: (open: boolean) => void;
}

declare global {
  interface Window {
    __sideTabStripProbe?: SideTabStripProbe;
  }
}

function readEdge(): EdgeSide {
  return new URLSearchParams(window.location.search).get("edge") === "right"
    ? "right"
    : "left";
}

const EDGE = readEdge();
const SECTIONS_SCENE =
  new URLSearchParams(window.location.search).get("scene") === "sections";
const LONG_LIST =
  new URLSearchParams(window.location.search).get("tasks") === "20";
const RAIL = new URLSearchParams(window.location.search).get("rail") === "1";
const PAIRS =
  new URLSearchParams(window.location.search).get("tasks") === "pairs";
const WAITING_AGENTS =
  new URLSearchParams(window.location.search).get("agents") === "waiting";
/** `&view=bots`: Side tab view set to list bots and threads under the tabs. */
const BOTS_UNDER_TASKS =
  new URLSearchParams(window.location.search).get("view") === "bots";
/** `?tasks=marks`: the task list with every combination of marks a row holds. */
const MARKS =
  new URLSearchParams(window.location.search).get("tasks") === "marks";
/** `?theme=dark` draws the page dark. */
/** `?names=1` adds rows of a short name and of long ones to the marks list. */
const MARK_NAMES =
  new URLSearchParams(window.location.search).get("names") === "1";
/** `?unread=1`, with `names=1`: marks a long task name unread. */
const UNREAD_NAME =
  new URLSearchParams(window.location.search).get("unread") === "1";
const DARK =
  new URLSearchParams(window.location.search).get("theme") === "dark";
const LONG_TITLES =
  new URLSearchParams(window.location.search).get("titles") === "long";
/** `?drawer=1`: the list as the phone's drawer draws it, each row's mark in its card opener. */
const DRAWER =
  new URLSearchParams(window.location.search).get("drawer") === "1";
/**
 * `?form=expanded`: the strip as the phone shell draws it, expanded, which
 * keeps the open tabs' rows rather than the task list.
 */
const PHONE_FORM: MobileStripForm | null =
  new URLSearchParams(window.location.search).get("form") === "expanded"
    ? "expanded"
    : null;

/**
 * `?shell=touch`: the app column as the installed app's shell composes it, with
 * the phone header. `?shell=duo` is that on a screen that reports the open
 * iPhone Duo's landscape insets.
 */
const SHELL = new URLSearchParams(window.location.search).get("shell");
const TOUCH_SHELL = SHELL === "touch" || SHELL === "duo";

/** `?viewer=1`: a signed-in person, whose list marks a team's or shared tasks with the people icon. */
const VIEWER =
  new URLSearchParams(window.location.search).get("viewer") === "1";

/**
 * `?replies=1`, with `scene=sections`: an approval and a failure each beside
 * an unread reply in another of the task's chats.
 */
const REPLIES =
  new URLSearchParams(window.location.search).get("replies") === "1";

/** `?factory=<id>`, with `viewer=1`: the listing answers that task as a factory. */
const FACTORY_ID = new URLSearchParams(window.location.search).get("factory");

/** `?drafts=1`: six stored drafts, plus Settings and History. */
const DRAFT_TABS =
  new URLSearchParams(window.location.search).get("drafts") === "1";
/** `?home=1` shows the system row for its `unread={null}` tone check. */
const HOME_ROW =
  new URLSearchParams(window.location.search).get("home") === "1";

function TouchShell(): ReactNode {
  const { chrome, strip, drawer } = useShellStrip();
  const historySwipes = useMobileHistorySwipes();
  return (
    <AppColumnFrame
      columnRef={() => undefined}
      {...chrome}
      header={<MobileAppHeader />}
      strip={strip}
      banners={null}
      surface={
        <div data-fixture-content className="min-w-0 flex-1 bg-background" />
      }
      mainTail={null}
      tail={
        <>
          {drawer}
          {historySwipes}
        </>
      }
    />
  );
}

function duoTile(id: string): EpicCanvasTileRef {
  return { id, instanceId: id, type: "spec", name: id, hostId: "fixture-host" };
}

function setSecondTile(open: boolean): void {
  const focused = selectHostFocusedRef(useTabsStore.getState());
  if (focused?.kind !== "epic") throw new Error("no task is on screen");
  const store = useEpicCanvasStore.getState();
  useEpicCanvasStore.setState({
    canvasByTabId: {
      ...store.canvasByTabId,
      [focused.id]: {
        root: {
          kind: "pane",
          id: "duo-pane",
          tabInstanceIds: ["duo-first", "duo-second"],
          activeTabId: "duo-first",
          previewTabId: null,
          activationHistory: ["duo-first"],
        },
        activePaneId: "duo-pane",
        tilesByInstanceId: {
          "duo-first": duoTile("duo-first"),
          "duo-second": duoTile("duo-second"),
        },
        sizesByGroupId: {},
      },
    },
  });
  store.setMobileSecondaryTile(
    focused.id,
    open ? { instanceId: "duo-second", transient: false } : null,
  );
}

/** Before the first render, as the installed app's boot does. */
function bootTouchShell(): void {
  setMobileApp(true);
  setMobileAppPlatform("ios");
  setPhoneLayoutOnly(true);
  if (SHELL !== "duo") return;
  document.documentElement.style.setProperty("--safe-area-inset-right", "84px");
  window.dispatchEvent(new Event("resize"));
}

function seedScene(): void {
  useLayoutStore.setState({
    arrangement: {
      ...DEFAULT_ARRANGEMENT,
      tabStripPlacement: EDGE,
      sideTabView: BOTS_UNDER_TASKS ? "bots" : "tabs",
    },
  });
  if (HOME_ROW) {
    useLayoutStore.getState().setRegionValues("homeTab", { shown: "shown" });
  }
  if (PAIRS) seedSideStripPairs();
  else if (MARKS) seedSideStripMarks(MARK_NAMES, UNREAD_NAME);
  else if (!SECTIONS_SCENE) seedSideStripTabs(false);
  else if (LONG_LIST) seedSideStripLongList();
  else seedSideStripSections(LONG_TITLES, REPLIES);
  if (DRAFT_TABS) seedDraftsAndSystemTabs();
}
/**
 * Signs the person in and lists the marks scene's tasks as a team's, one of
 * them shared, so the list knows whose they are.
 */
function seedViewerListing(): void {
  useAuthStore.getState().setSignedIn(
    {
      userId: FIXTURE_ORGANIZATION_OWNER_ID,
      userName: "Ada Lovelace",
      email: "ada@example.com",
      avatarUrl: null,
    },
    { userId: FIXTURE_ORGANIZATION_OWNER_ID, username: "ada" },
    [],
  );
  const tabs = useEpicCanvasStore.getState().tabsById;
  const tasks = useTabsStore
    .getState()
    .stripOrder.flatMap((ref): SeededTask[] =>
      ref.kind === "epic"
        ? [
            {
              id: ref.id,
              title: tabs[ref.id]?.name ?? ref.id,
              placement: ref.id === "fixture-everything" ? "shared" : "team",
            },
          ]
        : [],
    );
  void seedListedTasks({
    queryClient,
    accountId: FIXTURE_ORGANIZATION_OWNER_ID,
    hostIds: [FIXTURE_LOCAL_HOST.hostId],
    tasks,
    includeTeam: true,
    teamLabel: null,
  });
}

const detachRequests: string[] = [];

const queryClient = createPageQueryClient();

const runnerHost = new MockRunnerHost({
  signInUrl: "http://127.0.0.1:9/sign-in",
  authnBaseUrl: "http://127.0.0.1:9",
  localHost: VIEWER ? FIXTURE_LOCAL_HOST : null,
  hosts: [],
  workspaceFolderPickerPaths: undefined,
  hasLocalHost: undefined,
  traycerCli: undefined,
});

let requestCounter = 0;

/** The three calls the runtime makes on startup; the tabs address no host. */
const messengerFactory: MessengerFactory<HostRpcRegistry> = ({ registry }) =>
  new MockHostMessenger<HostRpcRegistry>({
    registry,
    requestId: () => `side-tab-strip-${String(++requestCounter)}`,
    handlers: {
      "host.status": () => ({
        ready: true,
        hostVersion: "2.0.0",
        protocolVersion: { major: 1, minor: 2 },
        busy: false,
        busySessionCount: 0,
        updateProgress: null,
        busyBreakdown: null,
        updateOperation: null,
        updateTransaction: null,
        storeFormats: null,
        install: null,
        processMemory: null,
        crossHostMessaging: null,
        sessions: null,
        updatesExternallyManaged: null,
        previousExit: null,
        recordsHub: false,
      }),
      "host.notifications.indicatorState": () => ({
        epics: {},
        chats: {},
        complete: true,
        copyDelta: null,
      }),
      "epic.getTaskContexts": () => ({ tasks: {} }),
    },
  });

function itemKeys(item: StripItem): ReadonlyArray<string> {
  if (item.kind === "tab") return [tabRefKey(item.ref)];
  return [item.left, item.right].flatMap((member) =>
    member.kind === "tab" ? [tabRefKey(member.ref)] : [],
  );
}

function buildProbe(): SideTabStripProbe {
  return {
    ready: true,
    edge: EDGE,
    reset: seedScene,
    items: () => useTabsStore.getState().items.map(itemKeys),
    tearOffPreview: () => useEpicDndStore.getState().headerTearOffPreview,
    detachRequests: () => [...detachRequests],
    markTitlePending: (epicId, title) => {
      useEpicCanvasStore.getState().markEpicTitlePending(epicId, title);
    },
    setWidth: (widthPx) => {
      useSideTabStripStore.setState({ widthPx });
    },
    renameTask: (epicId, name) => {
      // The title the task's session carries, as the host settles a rename.
      const handle = getOpenEpicRegistry().peek(epicId);
      if (handle === null) throw new Error(`no session is open for ${epicId}`);
      handle.store.setState((state) => ({
        epic: { ...state.epic, title: name },
      }));
    },
    moveTask: moveSideStripLongListTask,
    activate: (epicId) => {
      useTabsStore.setState({
        activeItemId: tabItemId({ kind: "epic", id: epicId }),
      });
    },
    setCompletionUnread: setSideStripCompletionUnread,
    setSecondTile,
    setKeyboardOpen: (open) =>
      setNativeKeyboardState({ open, transitioning: false }),
  };
}

/**
 * The window: a margin on the strip's window-edge side, the strip, and the
 * content it tears off into. DOM order is visual order, as in the shell.
 */
export function StripFixture(): ReactNode {
  useEffect(() => {
    const unpublish = publishTabDetachHandler({
      isAvailable: true,
      requestOpen: (tab) => {
        detachRequests.push(tabRefKey({ kind: tab.kind, id: tab.id }));
      },
    });
    window.__sideTabStripProbe = buildProbe();
    return () => {
      unpublish();
      window.__sideTabStripProbe = undefined;
    };
  }, []);

  const margin = (
    <div data-fixture-far-side aria-hidden className="w-12 shrink-0 bg-muted" />
  );
  const content = (
    <main data-fixture-content className="min-w-0 flex-1 bg-background" />
  );
  const shell = TOUCH_SHELL ? (
    <MobileStripFormScope>
      <TabNavigationRouteBridge />
      <FixtureOrganizationContext>
        <ThemeProvider>
          <RootDndProvider>
            <TouchShell />
          </RootDndProvider>
        </ThemeProvider>
      </FixtureOrganizationContext>
    </MobileStripFormScope>
  ) : (
    <div className="flex h-dvh bg-canvas text-canvas-foreground md:bg-shell-ground">
      <TabNavigationRouteBridge />
      <FixtureOrganizationContext>
        <RootDndProvider>
          {EDGE === "left" ? margin : content}
          <TaskListInDrawerContext value={DRAWER}>
            <MobileStripFormContext value={PHONE_FORM}>
              <SideTabStrip edge={EDGE} ownsTitleBar={false} />
            </MobileStripFormContext>
          </TaskListInDrawerContext>
          {EDGE === "left" ? content : margin}
        </RootDndProvider>
      </FixtureOrganizationContext>
    </div>
  );
  // The sections scene's prompts and finished tasks are cloud-feed rows.
  return SECTIONS_SCENE || MARKS ? (
    <NotificationFeedModeContext.Provider value="cloud">
      {shell}
    </NotificationFeedModeContext.Provider>
  ) : (
    shell
  );
}

export function Providers(props: { readonly children: ReactNode }): ReactNode {
  return (
    <QueryClientProvider client={queryClient}>
      <RunnerHostProvider runnerHost={runnerHost}>
        <HostRuntimeProvider
          registry={hostRpcRegistry}
          messengerFactory={messengerFactory}
          invalidator={null}
          requestId={null}
          remoteFetcher={() => Promise.resolve({ kind: "hosts", entries: [] })}
          fallback={<div data-fixture-runtime-fallback />}
        >
          <LazyMotion features={TOUCH_SHELL ? domMax : domAnimation}>
            <TooltipProvider>{props.children}</TooltipProvider>
          </LazyMotion>
        </HostRuntimeProvider>
      </RunnerHostProvider>
    </QueryClientProvider>
  );
}

const fixtureErrors: string[] = [];
window.addEventListener("error", (event) => {
  fixtureErrors.push(
    event.error instanceof Error
      ? (event.error.stack ?? event.message)
      : event.message,
  );
});
window.addEventListener("unhandledrejection", (event) => {
  fixtureErrors.push(
    event.reason instanceof Error
      ? (event.reason.stack ?? event.reason.message)
      : String(event.reason),
  );
});
Reflect.set(window, "__sideTabStripErrors", fixtureErrors);

function buildRouter() {
  const rootRoute = createRootRoute({
    component: () => (
      <Providers>
        {VIEWER ? (
          <ViewerContext>
            <StripFixture />
          </ViewerContext>
        ) : (
          <StripFixture />
        )}
      </Providers>
    ),
  });
  const indexRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/",
    component: () => null,
  });
  // The task routes a tab activation or a pair navigates to. They render
  // nothing: the strip is the surface under test, and the route bridge only
  // needs the location to resolve.
  const epicTabRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/epics/$epicId/$tabId",
    component: () => null,
  });
  const epicRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/epics/$epicId",
    component: () => null,
  });
  return createRouter({
    routeTree: rootRoute.addChildren([indexRoute, epicTabRoute, epicRoute]),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
}

if (DARK) useSettingsStore.getState().setTheme("dark");
if (TOUCH_SHELL) bootTouchShell();
installTabSyncCoordinator({ readyPromise: Promise.resolve() });
useSideTabStripStore.getState().resetWidth();
useSideTabStripStore.getState().setCollapsed(RAIL);
seedScene();
if (FACTORY_ID !== null) seedFactoryTasks([FACTORY_ID]);
if (VIEWER) seedViewerListing();
if (WAITING_AGENTS) seedSideStripWaitingAgents(PAIRS);

const container = document.getElementById("root");
if (container !== null)
  createRoot(container).render(<RouterProvider router={buildRouter()} />);
