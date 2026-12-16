import type { ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { LazyMotion, domAnimation } from "motion/react";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import type { LocalHostSnapshot } from "@traycer-clients/shared/platform/runner-host";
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
import { seedPersonalTasks } from "./personal-tasks-seed";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useLandingDraftStore } from "@/stores/home/landing-draft-store";
import { useLayoutStore } from "@/stores/layout/layout-store";
import { useSideTabStripStore } from "@/stores/layout/side-tab-strip-store";
import { useNeedsYouTaskCountStore } from "@/stores/notifications/needs-you-task-count-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { tabItemId, type StripItem } from "@/stores/tabs/layout";
import { useTabsStore } from "@/stores/tabs/store";
import type { TabRef } from "@/stores/tabs/types";
import "@/lib/theme-applier";
import "@/index.css";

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
 * `__appColumnTopProbe.setNeedsYouCount` the tasks the bell counts. The
 * switcher pictures case changes its selection and team label through the
 * probe so it can keep one fixture boot per layout.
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
      readonly setSwitcherSelection: (
        selection: "all" | "pair" | "personal" | "team",
      ) => void;
      readonly setTeamLabel: (teamLabel: string) => Promise<void>;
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

const LOCAL_HOST: LocalHostSnapshot = {
  hostId: "fixture-host-workstation",
  websocketUrl: "ws://127.0.0.1:9/workstation",
  version: "2.0.0",
  pid: 1,
  systemHostName: "workstation-7",
  displayName: "workstation-7",
  availability: "available",
};

const REMOTE_CONNECTING_HOST: HostDirectoryEntry = {
  hostId: "fixture-host-laptop",
  label: "Studio laptop",
  kind: "remote",
  websocketUrl: "ws://127.0.0.1:9/fixture-host-laptop",
  version: "2.0.0",
  transportDialability: "dialable",
};

const TICKED = search.get("ticked");
const TEAM_LABEL = search.get("teamlabel");
const REMOTE_HOSTS: readonly HostDirectoryEntry[] =
  TICKED === "computer-connecting" ? [REMOTE_CONNECTING_HOST] : [];

// `?host=1` makes this computer the app's host, which the listing below is read
// from; with `?listing=1`, `openTabs` makes the tabs Personal's tasks and
// answers the environment directory. `?ticked=personal` ticks Personal alone,
// `?ticked=pair` Personal and the team "acme", and `?ticked=computer-connecting`
// ticks only a remote computer whose lease stays connecting, and
// `?ticked=team` ticks only the team "acme" (it needs `?listing=1`, which
// answers the directory); `?teamlabel=<text>` names that team <text>.
const runnerHost = new MockRunnerHost({
  signInUrl: "http://127.0.0.1:9/sign-in",
  authnBaseUrl: "http://127.0.0.1:9",
  localHost: search.get("host") === "1" ? LOCAL_HOST : null,
  hosts: REMOTE_HOSTS,
  workspaceFolderPickerPaths: undefined,
  hasLocalHost: undefined,
  traycerCli: undefined,
});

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

if (search.get("home") === "1") {
  useLayoutStore.getState().setRegionValues("homeTab", { shown: "shown" });
}

const WINDOWS_BRIDGE = { bridge: null, hasHydrated: true } as const;

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
});

let requestCounter = 0;
let seededTabs: readonly TabRef[] = [];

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
    },
  });

if (TICKED === "personal") {
  useSideTabStripStore.setState({
    excludedEnvironmentIds: ["local:fixture-host-workstation", "env-acme"],
  });
} else if (TICKED === "team") {
  useSideTabStripStore.setState({
    excludedEnvironmentIds: ["personal", "local:fixture-host-workstation"],
  });
} else if (TICKED === "pair") {
  useSideTabStripStore.setState({
    excludedEnvironmentIds: ["local:fixture-host-workstation"],
  });
} else if (TICKED === "computer-connecting") {
  useSideTabStripStore.setState({
    excludedEnvironmentIds: [
      "personal",
      "env-acme",
      "local:fixture-host-workstation",
    ],
  });
}

window.__appColumnTopProbe = {
  setStripWidth: (widthPx) => {
    useSideTabStripStore.getState().setWidthPx(widthPx);
  },
  setNeedsYouCount: (count) => {
    useNeedsYouTaskCountStore.setState({ count });
  },
  setSwitcherSelection: (selection) => {
    const local = "local:fixture-host-workstation";
    const excludedEnvironmentIds = {
      all: [],
      pair: [local],
      personal: [local, "env-acme"],
      team: ["personal", local],
    }[selection];
    useSideTabStripStore.setState({ excludedEnvironmentIds });
  },
  setTeamLabel: async (teamLabel) => {
    await seedPersonalTasks({
      queryClient,
      accountId: "fixture-user",
      hostIds: [LOCAL_HOST.hostId],
      tasks: seededTabs.map(
        (ref, index) => [ref.id, `Task ${String(index)}`] as const,
      ),
      teamTaskIds: [],
      teamLabel,
    });
  },
  openTabs: (count) => {
    const refs: TabRef[] = [];
    if (TICKED === "computer-connecting") {
      const draftId = useLandingDraftStore
        .getState()
        .createDraftWithId("fixture-computer-draft", null);
      useLandingDraftStore.getState().setDraftIntro(draftId, {
        kind: "task",
        environment: {
          id: `local:${REMOTE_CONNECTING_HOST.hostId}`,
          bucket: "local",
          ownerId: null,
          hostId: REMOTE_CONNECTING_HOST.hostId,
        },
        badgeColor: null,
        openedAt: 1,
        accountId: "fixture-user",
        hostId: REMOTE_CONNECTING_HOST.hostId,
      });
      refs.push({ kind: "draft", id: draftId });
    }
    for (let index = 0; index < count; index += 1) {
      const id = `fixture-tab-${String(index)}`;
      useEpicCanvasStore
        .getState()
        .seedEpic(id, { tabId: id, name: `Task ${String(index)}` }, []);
      refs.push({ kind: "epic", id });
    }
    seededTabs = refs;
    if (search.get("listing") === "1") {
      void seedPersonalTasks({
        queryClient,
        accountId: "fixture-user",
        hostIds: [LOCAL_HOST.hostId],
        tasks: refs.map((ref, index) => [ref.id, `Task ${String(index)}`]),
        teamTaskIds: [],
        teamLabel: TEAM_LABEL,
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
  openTabsAcrossSections: (count, teamTaskCount) => {
    window.__appColumnTopProbe?.openTabs(count);
    if (search.get("listing") !== "1") return;
    void seedPersonalTasks({
      queryClient,
      accountId: "fixture-user",
      hostIds: [LOCAL_HOST.hostId],
      tasks: seededTabs.map(
        (ref, index) => [ref.id, `Task ${String(index)}`] as const,
      ),
      teamTaskIds: seededTabs.slice(0, teamTaskCount).map((ref) => ref.id),
      teamLabel: TEAM_LABEL,
    });
  },
};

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
              Promise.resolve({ kind: "hosts", entries: REMOTE_HOSTS })
            }
            fallback={<div data-fixture-runtime-fallback />}
          >
            <LazyMotion features={domAnimation}>
              <TooltipProvider>
                <WindowsBridgeContext.Provider value={WINDOWS_BRIDGE}>
                  <Fixture />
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
