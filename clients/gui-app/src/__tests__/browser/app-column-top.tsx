import type { ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { LazyMotion, domAnimation } from "motion/react";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import { AppColumnFrame } from "@/components/layout/app-column-frame";
import { AppHeader } from "@/components/layout/header/app-header";
import { WINDOW_TRAILING_INSET_CLASS } from "@/components/layout/header/title-bar-drag";
import {
  appColumnChrome,
  sideStripOwnsTitleBar,
  type AppColumnChromeInput,
} from "@/components/layout/header/app-title-band-kind";
import { SideTabStrip } from "@/components/layout/tabs/side-strip/side-tab-strip";
import { RootDndProvider } from "@/components/epic-canvas/dnd/root-dnd-provider";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  HostRuntimeProvider,
  hostRpcRegistry,
  type HostRpcRegistry,
  type MessengerFactory,
} from "@/lib/host";
import {
  sideTabStripEdge,
  type TabStripPlacement,
} from "@/lib/layout/layout-arrangement";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { WindowsBridgeContext } from "@/providers/windows-bridge-context";
import { createPersistentMemoryHistory } from "@/lib/persistent-history";
import {
  FIXTURE_LOCAL_HOST,
  seedListedTasks,
  type SeededTask,
} from "./listed-tasks-seed";
import { FixtureOrganizationContext } from "./organization-fixture-context";
import { seedTaskLabelNames } from "./organization-seed";
import { ViewerContext } from "./viewer-context";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useLandingDraftStore } from "@/stores/home/landing-draft-store";
import { useLayoutStore } from "@/stores/layout/layout-store";
import { useSideTabStripStore } from "@/stores/layout/side-tab-strip-store";
import { holdWaitingPrompts } from "@/stores/notifications/__tests__/waiting-prompts-fixture";
import { useHostNotificationsStore } from "@/stores/notifications/host-notifications-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { tabItemId, type StripItem } from "@/stores/tabs/layout";
import { useSettingsStore } from "@/stores/settings/settings-store";
import { useTabsStore } from "@/stores/tabs/store";
import type { TabRef } from "@/stores/tabs/types";
import "@/lib/theme-applier";
import "@/index.css";
import { createPageQueryClient } from "./page-query-client";

/**
 * The real column frame, header and side tab strip, because where the content
 * column starts is a layout claim jsdom cannot decide. `?placement=top|left|right`
 * picks the placement and `?wco=mac|win` stands in for the frameless desktop
 * preload, as `sheet-shell-guest-clip.tsx` does: the real `appColumnChrome()`
 * then decides the title band. `?account=1` signs in, which draws the bell and
 * the user menu. `?history=1` gives the router the desktop shell's own
 * history, which draws the back and forward arrows. Until
 * `__appColumnTopProbe.openTabs` the tab strip is empty,
 * `?home=1` turns Home on, which draws its fixed row over the task list (and
 * its tile on the rail), and
 * `__appColumnTopProbe.setStripWidth` sets the task list's width, and
 * `__appColumnTopProbe.setNeedsYouCount` the tasks the bell counts, and
 * `__appColumnTopProbe.openNewTaskDraft` opens a new-task draft as the front
 * tab, as New task does. `?group=environment|ownership` stores that grouping
 * for the task list. `?labels=1` (with `?listing=mixed`) puts custom labels on
 * two of the tasks, as the account's organization view holds them, and
 * `?team=0` leaves the team out of the person's environments. `?viewer=1` (with `?account=1`) gives the host runtime the
 * signed-in person as its request context, so the task list knows whose tasks
 * are "Mine"; without it the list has no viewer.
 */
declare global {
  interface Window {
    __appColumnTopProbe?: {
      readonly openTabs: (count: number) => void;
      readonly openTabsAcrossSections: (
        count: number,
        teamTaskCount: number,
      ) => void;
      readonly setStripWidth: (widthPx: number) => void;
      readonly setNeedsYouCount: (count: number) => void;
      readonly openNewTaskDraft: () => void;
    };
  }
}

const search = new URLSearchParams(window.location.search);
const placementParam = search.get("placement");
const PLACEMENT: TabStripPlacement =
  placementParam === "left" || placementParam === "right"
    ? placementParam
    : "top";
const STRIP_EDGE = sideTabStripEdge(PLACEMENT);
const WCO = search.get("wco");
const FRAMELESS = WCO === "mac" || WCO === "win";
const PLATFORM = WCO === "win" ? "win32" : "darwin";

const CHROME_INPUT: AppColumnChromeInput = {
  placement: PLACEMENT,
  platform: FRAMELESS ? PLATFORM : null,
  frameless: FRAMELESS,
};
const CHROME = appColumnChrome(CHROME_INPUT);

// `?host=1` makes this computer the app's host, which the listing below is read
// from; with `?listing=1`, `openTabs` makes the tabs Personal's tasks and
// answers the environment directory.
const runnerHost = new MockRunnerHost({
  signInUrl: "http://127.0.0.1:9/sign-in",
  authnBaseUrl: "http://127.0.0.1:9",
  localHost: search.get("host") === "1" ? FIXTURE_LOCAL_HOST : null,
  hosts: [],
  workspaceFolderPickerPaths: undefined,
  hasLocalHost: undefined,
  traycerCli: undefined,
});

const GROUP = search.get("group");
if (GROUP === "environment" || GROUP === "ownership") {
  useSideTabStripStore.setState({ groupBy: GROUP });
}

/**
 * What `?listing=mixed` lists, in strip order: the viewer's own tasks, a
 * team's task by a teammate and one shared by a teammate, so the task list
 * has more than one environment and more than one owner. `?listing=1` lists
 * only the viewer's own.
 */
const MIXED_TASKS: readonly (Omit<SeededTask, "id"> & {
  /** The custom labels `?labels=1` puts on it. */
  readonly labels: readonly string[];
})[] = [
  { title: "Fix the flaky checkout test", placement: "personal", labels: [] },
  {
    title: "Draft the Q1 roadmap",
    placement: "personal",
    labels: ["Roadmap", "Q1"],
  },
  {
    title: "Review the billing migration",
    placement: "team",
    labels: ["Backend", "Urgent", "Q1"],
  },
  { title: "Tidy the onboarding copy", placement: "personal", labels: [] },
  { title: "Plan the offsite agenda", placement: "shared", labels: [] },
  { title: "Speed up the search index", placement: "personal", labels: [] },
];

/** The custom labels the `index`th tab's task carries under `?labels=1`. */
function seededLabels(index: number): readonly string[] {
  return search.get("listing") === "mixed"
    ? MIXED_TASKS[index % MIXED_TASKS.length].labels
    : [];
}

/** The task the `index`th tab is, by the listing the page asked for. */
function seededTask(index: number): SeededTask {
  const id = `fixture-tab-${String(index)}`;
  if (search.get("listing") === "mixed") {
    const mixed = MIXED_TASKS[index % MIXED_TASKS.length];
    return { id, title: mixed.title, placement: mixed.placement };
  }
  return { id, title: `Task ${String(index)}`, placement: "personal" };
}

if (FRAMELESS) {
  Reflect.set(runnerHost, "menu", {
    platform: PLATFORM,
    getSnapshot: () => Promise.resolve({ revision: 1, menus: [] }),
    executeItem: () => Promise.resolve(),
    onChange: () => ({ dispose: () => undefined }),
    openTopLevel: () => Promise.resolve(),
  });
  Reflect.set(window, "runnerHost", runnerHost);
  document.documentElement.classList.add("wco");
}

if (WCO === "win") {
  // Windows resolves the leading inset to 0, but plain Chrome falls back to
  // macOS's 82px. `env(titlebar-area-*)` also cannot resolve outside an
  // installed window-controls-overlay app, so a stylesheet stands in for what
  // `WINDOW_TRAILING_INSET_CLASS` resolves to under Windows' three 46px caption
  // buttons: 138px plus the 12px gutter. It pads whatever carries that class,
  // as the real inset does, so an element that stops carrying it loses it.
  document.documentElement.style.setProperty("--window-leading-inset", "0px");
  const caption = document.createElement("style");
  caption.textContent = `html.wco [class~="${WINDOW_TRAILING_INSET_CLASS}"] { padding-right: 150px; }`;
  document.head.append(caption);
}

if (search.get("account") === "1") {
  useAuthStore.getState().setSignedIn(
    {
      userId: "fixture-user",
      userName: "Ada Lovelace",
      email: "ada@example.com",
      avatarUrl: null,
    },
    { userId: "fixture-user", username: "ada" },
    [],
  );
}

useSettingsStore.getState().setTracyEnabled(true);

if (search.get("home") === "1") {
  useLayoutStore.getState().setRegionValues("homeTab", { shown: "shown" });
}

const WINDOWS_BRIDGE = { bridge: null, hasHydrated: true } as const;

const queryClient = createPageQueryClient();

let requestCounter = 0;

const messengerFactory: MessengerFactory<HostRpcRegistry> = ({ registry }) =>
  new MockHostMessenger<HostRpcRegistry>({
    registry,
    requestId: () => `app-column-top-${String(++requestCounter)}`,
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
      // A task's hover card lists its bots; this one has none.
      "epic.listChatRecords": () => ({
        kind: "snapshot",
        listStamp: null,
        chats: [],
        publicationRedirectRevision: null,
      }),
    },
  });

window.__appColumnTopProbe = {
  setStripWidth: (widthPx) => {
    useSideTabStripStore.getState().setWidthPx(widthPx);
  },
  setNeedsYouCount: (count) => {
    holdWaitingPrompts(count, { unreadCount: 0, attentionCount: 0 });
    // No host summary: with nothing waiting the bell's state is unknown.
    useHostNotificationsStore.getState().markSummaryUnknown();
  },
  openTabs: (count) => {
    const tasks = Array.from({ length: count }, (_, index) =>
      seededTask(index),
    );
    if (search.get("labels") === "1") {
      tasks.forEach((task, index) => {
        seedTaskLabelNames({ kind: "epic", id: task.id }, seededLabels(index));
      });
    }
    const refs: TabRef[] = tasks.map((task) => {
      useEpicCanvasStore
        .getState()
        .seedEpic(task.id, { tabId: task.id, name: task.title }, []);
      return { kind: "epic", id: task.id };
    });
    const listing = search.get("listing");
    if (listing === "1" || listing === "mixed") {
      void seedListedTasks({
        queryClient,
        accountId: "fixture-user",
        hostIds: [FIXTURE_LOCAL_HOST.hostId],
        tasks,
        includeTeam: search.get("team") !== "0",
        teamLabel: null,
      });
    }
    const items: StripItem[] = refs.map((ref) => ({
      kind: "tab",
      id: tabItemId(ref),
      ref,
    }));
    useTabsStore.setState({
      items,
      activeItemId: items[0]?.id ?? null,
      stripOrder: refs,
    });
  },
  openNewTaskDraft: () => {
    const draftId = useLandingDraftStore
      .getState()
      .createDraftWithId("fixture-new-task", null);
    useLandingDraftStore.getState().setDraftIntro(draftId, {
      kind: "task",
      badgeColor: null,
      openedAt: 1,
      accountId: "fixture-user",
      hostId: FIXTURE_LOCAL_HOST.hostId,
    });
    const ref: TabRef = { kind: "draft", id: draftId };
    const item: StripItem = { kind: "tab", id: tabItemId(ref), ref };
    const tabs = useTabsStore.getState();
    useTabsStore.setState({
      items: [...tabs.items, item],
      activeItemId: item.id,
      stripOrder: [...tabs.stripOrder, ref],
    });
  },
  openTabsAcrossSections: (count, teamTaskCount) => {
    window.__appColumnTopProbe?.openTabs(count);
    if (search.get("listing") !== "1") return;
    void seedListedTasks({
      queryClient,
      accountId: "fixture-user",
      hostIds: [FIXTURE_LOCAL_HOST.hostId],
      tasks: Array.from({ length: count }, (_, index) => ({
        ...seededTask(index),
        placement: index < teamTaskCount ? "team" : "personal",
      })),
      includeTeam: search.get("team") !== "0",
      teamLabel: null,
    });
  },
};

/** The fixture, with the account's organization view while `?labels=1`. */
function WithLabels(): ReactNode {
  return search.get("labels") === "1" ? (
    <FixtureOrganizationContext>
      <Fixture />
    </FixtureOrganizationContext>
  ) : (
    <Fixture />
  );
}

/** `children`, with the host runtime's signed-in person while `?viewer=1`. */
function withViewer(children: ReactNode): ReactNode {
  return search.get("viewer") === "1" ? (
    <ViewerContext>{children}</ViewerContext>
  ) : (
    children
  );
}

export function Fixture(): ReactNode {
  return (
    <RootDndProvider>
      <AppColumnFrame
        {...CHROME}
        columnRef={() => undefined}
        header={<AppHeader variant="app" />}
        strip={
          STRIP_EDGE === null ? null : (
            <SideTabStrip
              edge={STRIP_EDGE}
              ownsTitleBar={sideStripOwnsTitleBar(CHROME_INPUT)}
            />
          )
        }
        banners={null}
        surface={<div data-fixture-surface className="size-full" />}
        mainTail={null}
        tail={null}
      />
    </RootDndProvider>
  );
}

function buildRouter() {
  const rootRoute = createRootRoute({
    component: () => (
      <QueryClientProvider client={queryClient}>
        <RunnerHostProvider runnerHost={runnerHost}>
          <HostRuntimeProvider
            registry={hostRpcRegistry}
            messengerFactory={messengerFactory}
            invalidator={null}
            requestId={null}
            remoteFetcher={() =>
              Promise.resolve({ kind: "hosts", entries: [] })
            }
            fallback={<div data-fixture-runtime-fallback />}
          >
            <LazyMotion features={domAnimation}>
              <TooltipProvider>
                <WindowsBridgeContext.Provider value={WINDOWS_BRIDGE}>
                  {withViewer(<WithLabels />)}
                </WindowsBridgeContext.Provider>
              </TooltipProvider>
            </LazyMotion>
          </HostRuntimeProvider>
        </RunnerHostProvider>
      </QueryClientProvider>
    ),
  });
  const indexRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/",
    component: () => null,
  });
  return createRouter({
    routeTree: rootRoute.addChildren([indexRoute]),
    history:
      search.get("history") === "1"
        ? createPersistentMemoryHistory("/", "app-column-top-fixture")
        : createMemoryHistory({ initialEntries: ["/"] }),
  });
}

const container = document.getElementById("root");
if (container !== null)
  createRoot(container).render(<RouterProvider router={buildRouter()} />);
