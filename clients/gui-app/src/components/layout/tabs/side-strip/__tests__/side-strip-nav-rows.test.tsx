/**
 * What leads the phone shell's open tabs: the bell, in the strip's own row or
 * in the header beside the sidebar button, New Task and the Tasks label.
 * Mounted through the real `SideTabStrip`, so the popover store and the
 * host-notifications pipeline are what production wires.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import type { ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import type { IHostMessenger } from "@traycer-clients/shared/host-transport/host-messenger";
import { MobileStripFormContext } from "@/components/layout/tabs/mobile-strip-form-context";
import { MobileStripFormScope } from "@/components/layout/tabs/mobile-strip-form-scope";
import { setMobileApp, setPhoneLayoutOnly } from "@/lib/mobile-app";
import { SideTabStrip } from "@/components/layout/tabs/side-strip/side-tab-strip";
import { visibleSpinnerFrames } from "@/components/ui/__tests__/visible-spinner-frames";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  hostRpcRegistry,
  HostRuntimeProvider,
  type HostRpcRegistry,
} from "@/lib/host";
import { formatChordForDisplay } from "@/lib/keybindings/chord";
import { __resetTabNavigationControllerForTesting } from "@/lib/tab-navigation";
import { installTabSyncCoordinator } from "@/lib/tab-sync/tab-sync-coordinator";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { WindowsBridgeContext } from "@/providers/windows-bridge-context";
import {
  __resetAgentActivityStoreForTests,
  __setAgentActivityStateForTests,
} from "@/stores/agent-activity-store";
import { resetSkillBell } from "@/components/notifications/__tests__/skill-bell-fixtures";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useLandingDraftStore } from "@/stores/home/landing-draft-store";
import {
  DEFAULT_LAYOUT_SNAPSHOT,
  useLayoutStore,
} from "@/stores/layout/layout-store";
import { useMobileHeaderStore } from "@/stores/layout/mobile-header-store";
import { useMobileNavStore } from "@/stores/layout/mobile-nav-store";
import { useSideTabStripStore } from "@/stores/layout/side-tab-strip-store";
import { useTitleBarDragStore } from "@/stores/layout/title-bar-drag-store";
import { __resetAppLocalNotificationsStoreForTests } from "@/stores/notifications/app-local-notifications-store";
import { __resetHostNotificationsStoreForTests } from "@/stores/notifications/host-notifications-store";
import { useNotificationsPopoverStore } from "@/stores/notifications/notifications-popover-store";
import { DEFAULT_NOTIFICATION_NOTIFY } from "@/lib/notifications/notification-notify";
import { useSettingsStore } from "@/stores/settings/settings-store";
import { useKeybindingStore } from "@/stores/settings/keybinding-store";
import { tabItemId } from "@/stores/tabs/layout";
import { useTabsStore } from "@/stores/tabs/store";
import type { TabRef } from "@/stores/tabs/types";

installTabSyncCoordinator({ readyPromise: Promise.resolve() });

function createRunnerHost(): MockRunnerHost {
  return new MockRunnerHost({
    signInUrl: "https://example.com",
    authnBaseUrl: "https://auth.example.com",
    localHost: null,
    hosts: [],
    workspaceFolderPickerPaths: undefined,
    hasLocalHost: undefined,
    traycerCli: undefined,
  });
}

function makeMessengerFactory(): (args: {
  registry: HostRpcRegistry;
}) => IHostMessenger<HostRpcRegistry> {
  return (args) =>
    new MockHostMessenger<HostRpcRegistry>({
      registry: args.registry,
      requestId: () => "req-1",
      handlers: {
        "host.status": () =>
          Promise.resolve({
            ready: true,
            hostVersion: "1.2.3",
            protocolVersion: { major: 1, minor: 0 },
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
      },
    });
}

function renderHarness(tree: ReactNode): void {
  const runnerHost = createRunnerHost();
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const rootRoute = createRootRoute({
    component: () => (
      <QueryClientProvider client={queryClient}>
        <RunnerHostProvider runnerHost={runnerHost}>
          <HostRuntimeProvider
            registry={hostRpcRegistry}
            messengerFactory={makeMessengerFactory()}
            invalidator={null}
            requestId={null}
            remoteFetcher={() =>
              Promise.resolve({ kind: "hosts", entries: [] })
            }
            fallback={<div data-testid="runtime-fallback">…</div>}
          >
            <TooltipProvider>{tree}</TooltipProvider>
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
  const router = createRouter({
    routeTree: rootRoute.addChildren([indexRoute]),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  render(<RouterProvider router={router} />);
}

function resetSharedState(): void {
  useSettingsStore.setState({
    notificationNotify: DEFAULT_NOTIFICATION_NOTIFY,
  });
  __resetTabNavigationControllerForTesting();
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  useLandingDraftStore.setState({ drafts: [], activeDraftId: null });
  useTabsStore.setState(useTabsStore.getInitialState(), true);
  useSideTabStripStore.setState({ widthPx: 240, collapsed: false });
  useLayoutStore.setState({ ...DEFAULT_LAYOUT_SNAPSHOT });
  useLayoutStore.getState().setRegionValues("homeTab", { shown: "hidden" });
  useTitleBarDragStore.setState({ suppressors: new Set() });
  useNotificationsPopoverStore.getState().setOpen(false);
  __resetHostNotificationsStoreForTests();
  __resetAppLocalNotificationsStoreForTests();
  resetSkillBell();
  useKeybindingStore.getState().resetAll();
  window.localStorage.clear();
}

function signIn(): void {
  useAuthStore.getState().setSignedIn(
    {
      userId: "test-user",
      userName: "Ada Lovelace",
      email: "ada@example.com",
    },
    { userId: "test-user", username: "Ada Lovelace" },
    [],
  );
}

/** Vertical and expanded: the arrangement `useLiveAgentsInStrip` admits. */
function openEpicTabs(names: ReadonlyArray<string>): void {
  const refs = names.map((name): TabRef => {
    const id = `e-${name.toLowerCase().replaceAll(" ", "-")}`;
    useEpicCanvasStore.getState().seedEpic(id, { tabId: id, name }, []);
    return { kind: "epic", id };
  });
  const firstRef = refs.at(0);
  useTabsStore.setState({
    version: 2,
    items: refs.map((ref) => ({ kind: "tab", id: tabItemId(ref), ref })),
    activeItemId: firstRef === undefined ? null : tabItemId(firstRef),
    stripOrder: refs,
    systemTabs: { history: null, settings: null },
  });
}

/** In the phone shell's `form`, or on the desktop with `null`. */
function renderStrip(form: "expanded" | "hidden" | null): void {
  renderHarness(
    <WindowsBridgeContext.Provider value={{ bridge: null, hasHydrated: true }}>
      <MobileStripFormContext.Provider value={form}>
        <SideTabStrip edge="left" ownsTitleBar={false} />
      </MobileStripFormContext.Provider>
    </WindowsBridgeContext.Provider>,
  );
}

describe("the phone shell's top row", () => {
  beforeEach(() => {
    resetSharedState();
    signIn();
  });

  afterEach(() => {
    cleanup();
    useAuthStore.getState().setSignedOut();
    useMobileHeaderStore.getState().setNotificationSlot(null);
    useMobileHeaderStore.getState().setRailNotificationSlot(null);
    useMobileNavStore.setState({ open: false });
    resetSharedState();
  });

  it("starts with the toggle, the bell and History, over Home, New Task and the Tasks label", async () => {
    useLayoutStore.getState().setRegionValues("homeTab", { shown: "shown" });
    openEpicTabs(["Alpha", "Beta"]);
    renderStrip("expanded");
    const strip = await screen.findByTestId("side-tab-strip");

    const order = [
      "side-tab-strip-collapse",
      "notifications-bell",
      "history-button",
      "tab-home",
      "side-strip-new-task",
      "side-strip-tasks-label",
    ];
    const drawn = [...strip.querySelectorAll("[data-testid]")]
      .map((element) => element.getAttribute("data-testid") ?? "")
      .filter((id) => order.includes(id));
    expect(drawn).toEqual(order);
    expect(screen.getByTestId("side-strip-tasks-label").textContent).toBe(
      "Tasks2",
    );
  });

  it("draws the hidden sidebar's one bell in the header until the sidebar slides over it", async () => {
    const slot = document.createElement("div");
    document.body.append(slot);
    useMobileHeaderStore.getState().setNotificationSlot(slot);
    try {
      renderStrip("hidden");
      const strip = await screen.findByTestId("side-tab-strip");
      expect(slot.contains(screen.getByTestId("notifications-bell"))).toBe(
        true,
      );

      act(() => {
        useMobileNavStore.getState().setOpen(true);
      });
      expect(strip.contains(screen.getByTestId("notifications-bell"))).toBe(
        true,
      );
    } finally {
      slot.remove();
    }
  });

  it("draws the one bell on the Duo's rail, sidebar open, hidden or slid over", async () => {
    const rail = document.createElement("div");
    document.body.append(rail);
    useMobileHeaderStore.getState().setRailNotificationSlot(rail);
    try {
      renderStrip("expanded");
      const strip = await screen.findByTestId("side-tab-strip");
      expect(rail.contains(screen.getByTestId("notifications-bell"))).toBe(
        true,
      );
      expect(strip.querySelector(".lucide-bell")).toBeNull();

      act(() => {
        useMobileNavStore.getState().setOpen(true);
      });
      expect(rail.contains(screen.getByTestId("notifications-bell"))).toBe(
        true,
      );

      act(() => {
        useMobileHeaderStore.getState().setRailNotificationSlot(null);
      });
      expect(strip.contains(screen.getByTestId("notifications-bell"))).toBe(
        true,
      );
    } finally {
      rail.remove();
    }
  });

  it("puts a sidebar slid over the content away with the toggle", async () => {
    useMobileNavStore.setState({ open: true });
    renderStrip("hidden");

    fireEvent.click(await screen.findByTestId("side-tab-strip-collapse"));

    expect(useMobileNavStore.getState().open).toBe(false);
  });

  it("draws no bell while signed out", async () => {
    useAuthStore.getState().setSignedOut();
    renderStrip("expanded");
    await screen.findByTestId("side-tab-strip");

    expect(screen.queryByTestId("notifications-bell")).toBeNull();
    expect(screen.getByTestId("history-button")).toBeTruthy();
  });
});

/**
 * The background utilities that set no colour: attachment, clip, origin,
 * repeat, size, position, image (gradients included) and blend mode, and an
 * arbitrary value typed as one of those.
 */
const NON_COLOUR_BACKGROUND =
  /^bg-(?:fixed|local|scroll|clip-|origin-|repeat|no-repeat|auto|cover|contain|size-|position-|top|bottom|center|left|right|none|linear-|radial-|conic-|gradient-|blend-|[[(](?:url\(|image:|length:|size:|position:))/;

/**
 * The resting colour fills a class list paints: its unmodified `bg-*` colour
 * utilities. A token with a `hover:` / `dark:` / `aria-*:` modifier is a
 * state's fill, not the button's, and starts with its modifier, never with
 * `bg-`; the `bg-*` utilities that paint no colour are dropped by name. jsdom
 * resolves no cascade, so the class list is the contract a stylesheet is
 * handed.
 */
function restingFillClasses(element: HTMLElement): ReadonlyArray<string> {
  return [...element.classList].filter(
    (token) => token.startsWith("bg-") && !NON_COLOUR_BACKGROUND.test(token),
  );
}

describe("SideStripNewTask (F7)", () => {
  beforeEach(() => {
    resetSharedState();
    signIn();
  });

  afterEach(() => {
    cleanup();
    useAuthStore.getState().setSignedOut();
    resetSharedState();
  });

  it("fills New Task with the primary colour and with no other resting fill", async () => {
    renderStrip("expanded");
    await screen.findByTestId("side-tab-strip");

    const newTask = screen.getByTestId("side-strip-new-task");
    // Exactly the primary: a second fill class would mean two answers to
    // the one question, and the cascade would pick between them.
    expect(restingFillClasses(newTask)).toEqual(["bg-primary"]);
    expect(newTask.classList.contains("text-primary-foreground")).toBe(true);
  });
});

describe("SideStripNewTask (always primary)", () => {
  beforeEach(() => {
    resetSharedState();
    signIn();
  });

  afterEach(() => {
    cleanup();
    useAuthStore.getState().setSignedOut();
    resetSharedState();
  });

  describe("under the real MobileStripFormScope", () => {
    function renderRealScopeStrip(widthPx: number): void {
      document.getElementById("root")?.remove();
      const root = document.createElement("div");
      root.id = "root";
      root.getBoundingClientRect = () => new DOMRect(0, 0, widthPx, 402);
      document.body.append(root);
      Object.defineProperty(window, "innerWidth", {
        configurable: true,
        writable: true,
        value: widthPx,
      });
      renderHarness(
        <WindowsBridgeContext.Provider
          value={{ bridge: null, hasHydrated: true }}
        >
          <MobileStripFormScope>
            <SideTabStrip edge="left" ownsTitleBar={false} />
          </MobileStripFormScope>
        </WindowsBridgeContext.Provider>,
      );
    }

    it("expanded in the installed app: New Task stays the solid primary button with its label and shortcut", async () => {
      const originalInnerWidth = window.innerWidth;
      setMobileApp(true);
      setPhoneLayoutOnly(true);
      try {
        renderRealScopeStrip(1050);
        await screen.findByTestId("side-tab-strip");

        const newTask = screen.getByTestId("side-strip-new-task");
        expect(restingFillClasses(newTask)).toEqual(["bg-primary"]);
        expect(newTask.classList.contains("text-primary-foreground")).toBe(
          true,
        );
        expect(
          screen.getByTestId("side-strip-new-task-label").textContent,
        ).toBe("New Task");
        const chord = useKeybindingStore.getState().bindings["epic.new"];
        if (chord === null) throw new Error("expected a default binding");
        expect(newTask.textContent).toContain(formatChordForDisplay(chord));
      } finally {
        setMobileApp(false);
        setPhoneLayoutOnly(false);
        document.getElementById("root")?.remove();
        Object.defineProperty(window, "innerWidth", {
          configurable: true,
          writable: true,
          value: originalInnerWidth,
        });
      }
    });
  });
});

/**
 * `AgentSpinningDots`' default ("dots") frames: the ten braille cells a
 * running agent shows everywhere. Written out, not imported, because the claim
 * is that the strip draws THESE and not some other preset.
 */
const RUNNING_DOTS_FRAMES: ReadonlyArray<string> = [
  "⠋",
  "⠙",
  "⠹",
  "⠸",
  "⠼",
  "⠴",
  "⠦",
  "⠧",
  "⠇",
  "⠏",
];

/**
 * Running work on the strip's own rows, read off the real
 * `SideTabStrip` with the host's activity plane seeded rather than the row's
 * props written by hand: the expanded row draws a running turn as the shared
 * spinning dots, and the collapsed tile draws it as the meter's turn pips and
 * carries no spinner. The dots' own motion and reduced-motion behaviour are
 * `tab-leading-icon.test.tsx`'s.
 */
describe("SideTabStrip rows: running work (F3, D5)", () => {
  beforeEach(() => {
    resetSharedState();
    __resetAgentActivityStoreForTests();
    signIn();
  });

  afterEach(() => {
    cleanup();
    useAuthStore.getState().setSignedOut();
    resetSharedState();
    __resetAgentActivityStoreForTests();
  });

  /**
   * Alpha has one agent mid-turn (a row shows the spinner for one, and the
   * meter from two); nothing is seeded for any other task.
   */
  function seedRunningAlpha(): void {
    __setAgentActivityStateForTests(
      {
        "e-alpha": {
          working: ["agent-1"],
          turn: ["agent-1"],
        },
      },
      "local",
      "connected",
    );
  }

  describe("in the phone shell's expanded strip", () => {
    it("expanded: a running task's row draws AgentSpinningDots' default dots inside a named status, and an idle task's row draws none", async () => {
      openEpicTabs(["Alpha", "Beta"]);
      seedRunningAlpha();
      renderStrip("expanded");
      await screen.findByTestId("side-tab-strip");

      const alpha = within(screen.getByTestId("tab-epic-e-alpha"));
      const glyph = alpha
        .getByTestId("side-tab-trailing")
        .querySelector('[data-status-glyph="running"]');
      if (!(glyph instanceof HTMLElement))
        throw new Error("expected the running task's row to draw a glyph");

      expect(glyph.querySelector("svg")).toBeNull();
      const shown = visibleSpinnerFrames(glyph);
      expect(shown).toHaveLength(1);
      expect(RUNNING_DOTS_FRAMES).toContain(shown[0]);
      expect(glyph.closest('[role="status"]')?.getAttribute("aria-label")).toBe(
        "Task activity in progress",
      );
      // The control: Beta has nothing running and draws no spinner, so the glyph
      // above follows its own task's activity rather than every row's.
      expect(
        screen
          .getByTestId("tab-epic-e-beta")
          .querySelector('[data-status-glyph="running"]'),
      ).toBeNull();
    });
  });

  describe("on the desktop's rail", () => {
    it("collapsed: a running task's tile shows its running agents as turn pips and draws no spinner", async () => {
      openEpicTabs(["Alpha"]);
      seedRunningAlpha();
      useSideTabStripStore.setState({ collapsed: true });
      renderStrip(null);
      await screen.findByTestId("side-tab-strip");

      const tile = screen.getByTestId("tab-epic-e-alpha");
      expect(tile.getAttribute("data-side-tab")).toBe("collapsed");
      // One turn pip per agent mid-turn: the tile says WHAT is running by
      // counting it, in the meter's own mark.
      expect(
        tile.querySelectorAll(
          '[data-testid="side-tab-meter"] [data-pip="turn"]',
        ),
      ).toHaveLength(1);
      expect(
        tile.querySelector('[data-status-glyph="running"], .font-mono'),
      ).toBe(null);
    });
  });
});
