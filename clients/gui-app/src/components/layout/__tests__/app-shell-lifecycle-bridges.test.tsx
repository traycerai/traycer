import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import type { IRunnerHost } from "@traycer-clients/shared/platform/runner-host";
import { useAuthStore } from "@/stores/auth/auth-store";
import type { BarHost } from "@/lib/layout/layout-arrangement";
import {
  DEFAULT_LAYOUT_SNAPSHOT,
  useLayoutStore,
} from "@/stores/layout/layout-store";

const windowHost = window as { runnerHost?: unknown };
const DESKTOP_VIEWPORT_WIDTH = 1280;
const MOBILE_VIEWPORT_WIDTH = 500;

function setViewportWidth(width: number): void {
  Object.defineProperty(window, "innerWidth", {
    configurable: true,
    value: width,
  });
}

// The platform the shell reads from its runner host. `null` defers to the
// real reading (the mock runner host carries no menu bridge, so no platform).
const desktopPlatform = vi.hoisted(
  (): { override: "darwin" | "win32" | "linux" | null } => ({
    override: null,
  }),
);

vi.mock("@/lib/windows/desktop-capabilities", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/windows/desktop-capabilities")>();
  return {
    ...actual,
    resolveDesktopPlatform: (runnerHost: IRunnerHost) =>
      desktopPlatform.override ?? actual.resolveDesktopPlatform(runnerHost),
  };
});

// The scope reads the router's Settings overlay; this suite mounts no router,
// and the real scope is proved against one in `soundtrack-controls-wiring.test.tsx`.
vi.mock("@/components/soundtrack/soundtrack-page-controls-scope", () => ({
  SoundtrackPageControlsScope: (props: { readonly children: ReactNode }) =>
    props.children,
}));

vi.mock("@/components/layout/tabs/tab-strip", () => ({
  TabStrip: () => <div data-testid="tab-strip" />,
}));

// Stub router-dependent children to test shell placement without a router.
vi.mock("@/components/layout/tabs/side-strip/side-tab-strip", () => ({
  SideTabStrip: (props: {
    readonly edge: string;
    readonly ownsTitleBar: boolean;
  }) => (
    <nav
      data-testid="side-tab-strip"
      data-edge={props.edge}
      data-owns-title-bar={String(props.ownsTitleBar)}
    />
  ),
}));

vi.mock("@/components/layout/header/history-nav-buttons", () => ({
  HistoryNavButtons: () => <div data-testid="history-nav-buttons" />,
}));

vi.mock("@/components/layout/header/history-button", () => ({
  HistoryButton: () => <button type="button">History</button>,
}));

vi.mock("@/components/layout/header/sign-in-button", () => ({
  SignInButton: () => <button type="button">Sign in</button>,
}));

// The swipe transition needs router context on mobile.
vi.mock("@/components/layout/shell/use-mobile-edge-swipes", () => ({
  useMobileEdgeSwipes: () => null,
}));

vi.mock("@/components/open-folder-dialog", () => ({
  OpenFolderDialog: () => <div data-testid="open-folder-dialog" />,
}));

vi.mock("@/components/layout/bridges/quit-intercept-bridge", () => ({
  QuitInterceptBridge: () => <div data-testid="quit-intercept-bridge" />,
}));

vi.mock("@/components/layout/find-in-page-bar", () => ({
  FindInPageBar: () => <div data-testid="legacy-find-in-page-bar" />,
}));

vi.mock("@/components/epic-canvas/tile-find/tile-find-owner-bridge", () => ({
  TileFindOwnerBridge: () => <div data-testid="tile-find-owner-bridge" />,
}));

vi.mock("@/components/layout/bridges/reserved-browser-chords-bridge", () => ({
  ReservedBrowserChordsBridge: () => (
    <div data-testid="reserved-browser-chords" />
  ),
}));

vi.mock("@/components/migration/migration-run-controller", () => ({
  MigrationRunController: () => null,
}));

vi.mock("@/components/layout/dialogs/migration-blocking-modal-host", () => ({
  MigrationBlockingModalHost: () => null,
}));

vi.mock("@/components/notifications/notifications-bell", () => ({
  NotificationsBell: () => <div data-testid="notifications-bell" />,
}));

vi.mock("@/components/layout/header/rate-limit-icon", () => ({
  RateLimitIconButton: () => <div data-testid="rate-limit-header-button" />,
}));

vi.mock("@/components/layout/header/desktop-menu-bar", () => ({
  DesktopMenuBar: () => null,
}));

// Do not stub `use-epic-open-in-new-window`: `TabDetachOwner` owns it in the
// route tree, so needing it here means `RootDndProvider` regressed.

vi.mock("@/components/resources/resource-monitor-popover", () => ({
  ResourceMonitorPopover: () => (
    <div data-testid="resource-monitor-header-button" />
  ),
}));

// Stub the status bar to test placement without its host scope and contexts.
vi.mock("@/components/layout/status-bar/app-status-bar", () => ({
  AppStatusBar: () => <div data-testid="app-status-bar" />,
}));

vi.mock("@/components/auth/user-menu", () => ({
  UserMenu: () => <div data-testid="user-menu" />,
}));

// Opening the drawer reads router state. Its real open state lives in
// `mobile-nav-store`.
vi.mock("@/components/layout/shell/mobile-nav-drawer", () => ({
  MobileNavDrawer: () => <div data-testid="mobile-nav-drawer-stub" />,
}));

// Keep PhoneNavDrawer real. Only the commands need the router here.
vi.mock("@/components/layout/shell/phone-shell", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/components/layout/shell/phone-shell")
  >()),
  PhoneTabCommands: () => <div data-testid="phone-tab-commands-stub" />,
}));

// Rendered unconditionally so the surface row's clipping contract can be
// asserted; the real host self-gates on a focused/visible draft surface.
vi.mock("@/components/home/terminal-panel/landing-terminal-host", () => ({
  LandingTerminalHost: () => <div data-testid="landing-terminal-host" />,
}));

// Seed a real History tab without loading its router-backed surface.
vi.mock("@/components/epics/history-surface", () => ({
  HistorySurface: () => <div data-testid="history-surface-body" />,
}));

import {
  holdScreenLandscape,
  IPHONE_17,
  raiseNativeKeyboard,
  restoreKeyboardEnvironment,
} from "../../../../__tests__/short-keyboard-viewport-harness";
import { KEYBOARD_FOCUS_OWNER_PROPS } from "@/hooks/ui/use-keyboard-focus-layout";
import { ComposerCallRow } from "@/components/layout/voice/composer-call";
import { useVoiceSessionStore } from "@/stores/voice/voice-session-store";
import { useSignOutConfirmStore } from "@/stores/auth/sign-out-confirm-store";
import { AppShell } from "@/components/layout/app-shell";
import { MobileStripFormScope } from "@/components/layout/tabs/mobile-strip-form-scope";
import {
  hostRpcRegistry,
  HostRuntimeProvider,
  type HostRpcRegistry,
} from "@/lib/host";
import {
  dispatchAction,
  type KeybindingRouter,
} from "@/lib/keybindings/dispatch";
import { setMobileApp, setPhoneLayoutOnly } from "@/lib/mobile-app";
import { setNativeKeyboardState } from "@/lib/native-keyboard";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { useLayoutEditorStore } from "@/stores/layout/layout-editor-store";
import { useMobileNavStore } from "@/stores/layout/mobile-nav-store";
import { useFillScreen } from "@/stores/layout/screen-filling-tile-store";
import { useTabsStore } from "@/stores/tabs/store";

// The status-bar toggle is a dynamic handler, and dynamic dispatch never
// touches the router - every field here just satisfies the parameter type.
const NOOP_ROUTER: KeybindingRouter = {
  getPathname: () => "/",
  navigateHome: () => undefined,
  navigateSettings: () => undefined,
  navigateToEpic: () => undefined,
  navigateToEpicTab: () => undefined,
  navigateToEpicList: () => undefined,
  navigateSettingsSection: () => undefined,
  navigateToTabIntent: () => undefined,
  goBack: () => undefined,
  goForward: () => undefined,
  isHistoryNavAvailable: () => false,
  canGoBack: () => false,
  canGoForward: () => false,
};

function renderAppShell(): QueryClient {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  });
  const runnerHost = new MockRunnerHost({
    signInUrl: "https://auth.traycer.invalid/sign-in",
    authnBaseUrl: "http://localhost:5005",
    localHost: null,
    hosts: [],
    workspaceFolderPickerPaths: undefined,
    hasLocalHost: undefined,
    traycerCli: undefined,
  });

  render(
    <RunnerHostProvider runnerHost={runnerHost}>
      <QueryClientProvider client={queryClient}>
        <HostRuntimeProvider
          registry={hostRpcRegistry}
          messengerFactory={(args: { registry: HostRpcRegistry }) =>
            new MockHostMessenger<HostRpcRegistry>({
              registry: args.registry,
              requestId: () => "app-shell-lifecycle-request",
              handlers: {},
            })
          }
          invalidator={null}
          requestId={null}
          remoteFetcher={() => Promise.resolve({ kind: "hosts", entries: [] })}
          fallback={<div data-testid="runtime-fallback" />}
        >
          <MobileStripFormScope>
            <AppShell>
              <div data-testid="app-shell-child" />
            </AppShell>
          </MobileStripFormScope>
        </HostRuntimeProvider>
      </QueryClientProvider>
    </RunnerHostProvider>,
  );

  return queryClient;
}

/** The hook's real measurement, against a `#root` a test sizes and re-measures. */
const rootResizeObservers = new Set<() => void>();

class FakeResizeObserver implements ResizeObserver {
  private readonly notify: () => void;

  constructor(callback: ResizeObserverCallback) {
    this.notify = () => {
      callback([], this);
    };
  }

  observe(): void {
    rootResizeObservers.add(this.notify);
  }

  unobserve(): void {}

  disconnect(): void {
    rootResizeObservers.delete(this.notify);
  }
}

function setRootWidth(root: HTMLElement, width: number): void {
  root.getBoundingClientRect = () => new DOMRect(0, 0, width, 402);
}

describe("<AppShell /> across a form change", () => {
  let queryClient: QueryClient | undefined;
  let root: HTMLElement;

  beforeEach(() => {
    vi.stubGlobal("ResizeObserver", FakeResizeObserver);
    setMobileApp(true);
    setPhoneLayoutOnly(true);
    root = document.createElement("div");
    root.id = "root";
    document.body.append(root);
  });

  afterEach(() => {
    cleanup();
    queryClient?.clear();
    queryClient = undefined;
    root.remove();
    rootResizeObservers.clear();
    setMobileApp(false);
    setPhoneLayoutOnly(false);
    useSignOutConfirmStore.setState({ open: false });
    vi.unstubAllGlobals();
  });

  async function rotateToStrip(): Promise<void> {
    setRootWidth(root, 400);
    queryClient = renderAppShell();
    await screen.findByTestId("mobile-nav-drawer-stub");
    expect(screen.getByTestId("phone-tab-commands-stub")).not.toBeNull();
    act(() => {
      useSignOutConfirmStore.getState().setOpen(true);
    });
    await screen.findByTestId("confirm-destructive-dialog");

    setRootWidth(root, 750);
    act(() => {
      for (const notify of rootResizeObservers) notify();
    });
    await screen.findByTestId("side-tab-strip");
    // The side strip owns the tab commands in strip forms, so portrait's owner
    // unmounts and there is never more than one.
    expect(screen.queryByTestId("phone-tab-commands-stub")).toBeNull();
  }

  function TileFillingTheScreen(): null {
    useFillScreen(true);
    return null;
  }

  it("takes the app's header away while a tile fills the screen, and brings it back", async () => {
    setRootWidth(root, 400);
    queryClient = renderAppShell();
    await screen.findByTestId("app-header");

    const tile = render(<TileFillingTheScreen />);
    expect(screen.queryByTestId("app-header")).toBeNull();

    tile.unmount();
    expect(screen.getByTestId("app-header")).not.toBeNull();
  });

  describe("with a call running", () => {
    const end = vi.fn<() => void>();

    function startCall(): void {
      act(() => {
        useVoiceSessionStore.setState({
          driver: {
            start: vi.fn(),
            startLanding: vi.fn(),
            end,
            setMuted: vi.fn(),
          },
        });
        useVoiceSessionStore
          .getState()
          .sessionConnecting(
            { epicId: "epic-1", chatId: "chat-1", hostId: "host-1" },
            "CI bot",
          );
        useVoiceSessionStore.setState({ phase: "live" });
      });
    }

    /** A sideways phone typing into a field that is not a call's message box. */
    async function typeElsewhere(): Promise<void> {
      setRootWidth(root, 750);
      queryClient = renderAppShell();
      await screen.findByTestId("app-header");
      holdScreenLandscape();
      raiseNativeKeyboard(IPHONE_17);
      render(
        <div {...KEYBOARD_FOCUS_OWNER_PROPS}>
          <textarea aria-label="Elsewhere" />
        </div>,
      );
      act(() => screen.getByLabelText("Elsewhere").focus());
      expect(screen.getByTestId("app-header").hidden).toBe(true);
    }

    function endFromTheOnlyControl(): HTMLElement {
      const [control, ...others] = screen.getAllByTestId("header-call-control");
      expect(others).toHaveLength(0);
      fireEvent.click(screen.getByTestId("header-call-end"));
      expect(end).toHaveBeenCalledOnce();
      return control;
    }

    afterEach(() => {
      restoreKeyboardEnvironment();
      useVoiceSessionStore.setState(
        useVoiceSessionStore.getInitialState(),
        true,
      );
      end.mockReset();
    });

    it("keeps the call in a row while a tile has the header's place, and gives the header one control back", async () => {
      setRootWidth(root, 400);
      queryClient = renderAppShell();
      await screen.findByTestId("app-header");
      startCall();

      const tile = render(<TileFillingTheScreen />);

      expect(screen.queryByTestId("app-header")).toBeNull();
      endFromTheOnlyControl();

      tile.unmount();
      expect(screen.getByTestId("app-header")).not.toBeNull();
      expect(screen.getAllByTestId("header-call-control")).toHaveLength(1);
    });

    it("keeps the call outside a sideways phone's header while the keyboard hides it", async () => {
      startCall();
      await typeElsewhere();

      const control = endFromTheOnlyControl();

      expect(screen.getByTestId("app-header").contains(control)).toBe(false);
    });

    it("spares the keyboard's screen the row while a message box shows End", async () => {
      startCall();
      await typeElsewhere();
      expect(screen.getByTestId("header-call-control")).not.toBeNull();

      render(<ComposerCallRow compact send={null} />);

      expect(screen.getByTestId("composer-call-end")).not.toBeNull();

      expect(screen.queryByTestId("header-call-control")).toBeNull();
    });

    it("draws no row without a call, under a full tile or the keyboard", async () => {
      await typeElsewhere();
      expect(screen.queryByTestId("header-call-control")).toBeNull();

      render(<TileFillingTheScreen />);

      expect(screen.queryByTestId("app-header")).toBeNull();
      expect(screen.queryByTestId("header-call-control")).toBeNull();
    });
  });

  it("holds the hidden sidebar in the swipe drawer and keeps a pending sign-out confirmation across a rotation in the installed app", async () => {
    await rotateToStrip();

    expect(screen.queryByTestId("mobile-nav-drawer-stub")).toBeNull();
    expect(
      screen
        .getByTestId("mobile-nav-drawer")
        .contains(screen.getByTestId("side-tab-strip")),
    ).toBe(true);
    expect(screen.getByTestId("confirm-destructive-dialog")).not.toBeNull();
  });

  it("keeps a pending sign-out confirmation when a rotation replaces the browser drawer with the strip", async () => {
    setMobileApp(false);

    await rotateToStrip();

    expect(screen.queryByTestId("mobile-nav-drawer-stub")).toBeNull();
    expect(screen.getByTestId("confirm-destructive-dialog")).not.toBeNull();
  });
});

describe("<AppShell />", () => {
  // Reset between tests so teardown cannot mask a failed render or clear a
  // previous client.
  let queryClient: QueryClient | undefined;

  beforeEach(() => {
    windowHost.runnerHost = {};
    setViewportWidth(DESKTOP_VIEWPORT_WIDTH);
    // Use top tabs for these header cases. The shipped left strip has separate
    // coverage below.
    useLayoutStore.setState({
      ...DEFAULT_LAYOUT_SNAPSHOT,
      arrangement: {
        ...DEFAULT_LAYOUT_SNAPSHOT.arrangement,
        tabStripPlacement: "top",
      },
    });
    useAuthStore
      .getState()
      .setSignedIn(
        { userId: "user-1", userName: "Test User", email: "test@example.com" },
        { userId: "user-1", username: "test-user" },
        [],
      );
    useTabsStore.setState(useTabsStore.getInitialState(), true);
  });

  afterEach(() => {
    cleanup();
    queryClient?.clear();
    queryClient = undefined;
    delete windowHost.runnerHost;
    desktopPlatform.override = null;
    setMobileApp(false);
    useAuthStore.getState().setSignedOut();
    useLayoutStore.setState({
      ...DEFAULT_LAYOUT_SNAPSHOT,
    });
    setViewportWidth(DESKTOP_VIEWPORT_WIDTH);
    setNativeKeyboardState({ open: false, transitioning: false });
    useMobileNavStore.getState().setOpen(false);
    useTabsStore.setState(useTabsStore.getInitialState(), true);
  });

  // Move both readings to the header because either can keep the footer
  // visible.
  function selectHeaderPlacement(): void {
    const { arrangement } = useLayoutStore.getState();
    useLayoutStore.getState().setArrangement({
      ...arrangement,
      usageHost: "header",
      resourceHost: "header",
    });
  }

  // Its counterpart, for a case that has to NAME the footer placement rather
  // than inherit it: a test whose whole point is that some other gate decides
  // the strip must not go quiet the day the default moves again.
  function selectFooterPlacement(): void {
    const { arrangement } = useLayoutStore.getState();
    useLayoutStore.getState().setArrangement({
      ...arrangement,
      usageHost: "status-bar",
      resourceHost: "status-bar",
    });
  }

  it("renders the signed-in app shell around routed children", async () => {
    queryClient = renderAppShell();

    await screen.findByTestId("app-shell-child");

    expect(screen.getByTestId("user-menu")).not.toBeNull();
    expect(screen.getByTestId("app-status-bar")).not.toBeNull();
    expect(screen.getByTestId("app-shell-child")).not.toBeNull();
    expect(screen.getByTestId("tile-find-owner-bridge")).not.toBeNull();
    expect(screen.getByTestId("reserved-browser-chords")).not.toBeNull();
    const routeLayer = screen.getByTestId("route-adapter-layer");
    expect(routeLayer.className).toContain("pointer-events-none");
    expect(routeLayer.className).toContain("[&>*]:pointer-events-auto");
    expect(routeLayer.className).toContain("flex");
    expect(routeLayer.className).toContain("h-full");
    expect(routeLayer.className).toContain("min-h-0");
    expect(screen.queryByTestId("legacy-find-in-page-bar")).toBeNull();
    // Host status footer was removed; the combined chip on the
    // composer is now the host-state surface.
    expect(screen.queryByTestId("host-status-footer")).toBeNull();
  });

  it("clips the surface row that hosts the landing terminal panel", async () => {
    queryClient = renderAppShell();

    await screen.findByTestId("app-shell-child");

    // The collapsed panel’s 1px resize handle has a centered 10px hit area
    // extending beyond the viewport. Clip the row to prevent horizontal
    // overflow. Unlike `overflow-hidden`, `overflow-clip` prevents focus or
    // scrollIntoView from scrolling the row.
    const surfaceRow = screen.getByTestId("route-adapter-layer").parentElement;
    expect(surfaceRow).not.toBeNull();
    expect(
      surfaceRow?.contains(screen.getByTestId("landing-terminal-host")),
    ).toBe(true);
    expect(surfaceRow?.className).toContain("overflow-clip");
    expect(surfaceRow?.className).not.toContain("overflow-hidden");
  });

  it("makes the capped tab strip leftover a desktop drag region", async () => {
    queryClient = renderAppShell();

    await screen.findByTestId("app-shell-child");

    const tabRegion = screen.getByTestId("tab-strip").parentElement;
    expect(tabRegion).not.toBeNull();
    expect(tabRegion?.className).toContain("[-webkit-app-region:drag]");
  });

  it("registers the status-bar placement toggle on desktop", async () => {
    queryClient = renderAppShell();

    await screen.findByTestId("app-shell-child");

    let fired = false;
    act(() => {
      fired = dispatchAction("app.status-bar.toggle", NOOP_ROUTER);
    });
    expect(fired).toBe(true);
    expect(useLayoutStore.getState().arrangement.usageHost).toBe("header");
  });

  it("does not register the status-bar placement toggle in the installed mobile app", async () => {
    setMobileApp(true);

    queryClient = renderAppShell();

    await screen.findByTestId("app-shell-child");

    // The bridge skips desktopOnly actions on mobile, where moving controls to
    // a desktop footer would hide them.
    let fired = true;
    act(() => {
      fired = dispatchAction("app.status-bar.toggle", NOOP_ROUTER);
    });
    expect(fired).toBe(false);
    expect(useLayoutStore.getState().arrangement.usageHost).toBe("status-bar");
  });

  // Under the HEADER placement, since that is the only placement where this
  // preference has a button to hide - the strip has its own switch.
  it("hides the global resource monitor button when the preference is off", async () => {
    selectHeaderPlacement();
    useLayoutStore
      .getState()
      .setRegionValues("resourceMonitor", { shown: "hidden" });

    queryClient = renderAppShell();

    await screen.findByTestId("app-shell-child");

    expect(screen.queryByTestId("resource-monitor-header-button")).toBeNull();
  });

  it("draws the usage controls in the strip at the default placement", async () => {
    queryClient = renderAppShell();

    await screen.findByTestId("app-shell-child");

    expect(screen.getByTestId("app-status-bar")).not.toBeNull();
    // Exactly one surface is live at a time — the whole point of a single
    // `placement` rather than a footer toggle beside the header's controls.
    expect(screen.queryByTestId("rate-limit-header-button")).toBeNull();
    expect(screen.queryByTestId("resource-monitor-header-button")).toBeNull();
  });

  it("moves the usage controls to the header under the header placement", async () => {
    selectHeaderPlacement();

    queryClient = renderAppShell();

    await screen.findByTestId("app-shell-child");

    expect(screen.queryByTestId("app-status-bar")).toBeNull();
    expect(screen.getByTestId("rate-limit-header-button")).not.toBeNull();
    expect(screen.getByTestId("resource-monitor-header-button")).not.toBeNull();
  });

  it("mounts the strip after the content viewport and before the shell's tail", async () => {
    queryClient = renderAppShell();

    await screen.findByTestId("app-shell-child");

    const statusBar = screen.getByTestId("app-status-bar");
    const main = screen.getByTestId("route-adapter-layer").closest("main");
    if (main === null) throw new Error("the shell rendered no <main>");
    // After `</main>`, so the strip spans the full window rather than sitting
    // inside the content column.
    expect(
      main.compareDocumentPosition(statusBar) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    // And NOT appended last: `historySwipeTransition` has to stay the final
    // child so a frozen screen covers everything it was copied from. The probe
    // span sits after the dialog/bridge tail, so a strip that precedes it
    // cannot have been pushed to the end.
    const probe = screen.getByTestId("active-host-probe");
    expect(
      statusBar.compareDocumentPosition(probe) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  // Footer placement alone cannot tell us whether either reading is visible.
  describe("status-bar auto-hide when both hosted readings are off", () => {
    afterEach(() => {
      useLayoutEditorStore.getState().endSession();
    });

    it("keeps the strip mounted while only one of the two hosted readings is hidden", async () => {
      selectFooterPlacement();
      useLayoutStore
        .getState()
        .setRegionValues("usageLimits", { shown: "hidden" });

      queryClient = renderAppShell();

      await screen.findByTestId("app-shell-child");

      expect(screen.getByTestId("app-status-bar")).not.toBeNull();
    });

    it("unmounts the strip once both hosted readings are hidden, and remounts it the moment one is switched back on", async () => {
      selectFooterPlacement();
      useLayoutStore
        .getState()
        .setRegionValues("usageLimits", { shown: "hidden" });
      useLayoutStore
        .getState()
        .setRegionValues("resourceMonitor", { shown: "hidden" });

      queryClient = renderAppShell();

      await screen.findByTestId("app-shell-child");
      expect(screen.queryByTestId("app-status-bar")).toBeNull();

      act(() => {
        useLayoutStore
          .getState()
          .setRegionValues("usageLimits", { shown: "shown" });
      });

      expect(screen.getByTestId("app-status-bar")).not.toBeNull();
    });

    it("keeps the strip mounted while both are hidden but a layout-editor session is open", async () => {
      selectFooterPlacement();
      useLayoutStore
        .getState()
        .setRegionValues("usageLimits", { shown: "hidden" });
      useLayoutStore
        .getState()
        .setRegionValues("resourceMonitor", { shown: "hidden" });
      useLayoutEditorStore.getState().beginSession({
        entry: "pointer",
        source: "direct_ui",
        startedAt: 0,
        origin: { kind: "tab" },
      });

      queryClient = renderAppShell();

      await screen.findByTestId("app-shell-child");

      expect(screen.getByTestId("app-status-bar")).not.toBeNull();
    });
  });

  function selectTabStripPlacement(placement: "top" | "left" | "right"): void {
    const { arrangement } = useLayoutStore.getState();
    useLayoutStore
      .getState()
      .setArrangement({ ...arrangement, tabStripPlacement: placement });
  }

  it("mounts the side strip at the left edge in place of the header", async () => {
    selectTabStripPlacement("left");

    queryClient = renderAppShell();

    await screen.findByTestId("app-shell-child");

    const strip = screen.getByTestId("side-tab-strip");
    expect(strip.getAttribute("data-edge")).toBe("left");
    // A frameless window whose platform is not macOS keeps the slim band, so
    // the strip's top block is not the title bar.
    expect(strip.getAttribute("data-owns-title-bar")).toBe("false");
    expect(screen.queryByTestId("app-header")).toBeNull();
    const main = screen.getByTestId("route-adapter-layer").closest("main");
    if (main === null) throw new Error("the shell rendered no <main>");
    expect(
      strip.compareDocumentPosition(main) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("hands the title bar to a left strip on a frameless macOS window", async () => {
    desktopPlatform.override = "darwin";
    selectTabStripPlacement("left");

    queryClient = renderAppShell();

    await screen.findByTestId("app-shell-child");

    expect(
      screen.getByTestId("side-tab-strip").getAttribute("data-owns-title-bar"),
    ).toBe("true");
  });

  it("mounts the side strip after the content at the right edge", async () => {
    selectTabStripPlacement("right");

    queryClient = renderAppShell();

    await screen.findByTestId("app-shell-child");

    const strip = screen.getByTestId("side-tab-strip");
    expect(strip.getAttribute("data-edge")).toBe("right");
    const main = screen.getByTestId("route-adapter-layer").closest("main");
    if (main === null) throw new Error("the shell rendered no <main>");
    expect(
      main.compareDocumentPosition(strip) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("mounts no side strip at the top placement", async () => {
    queryClient = renderAppShell();

    await screen.findByTestId("app-shell-child");

    expect(screen.queryByTestId("side-tab-strip")).toBeNull();
    expect(screen.getByTestId("tab-strip")).not.toBeNull();
  });

  it("registers the vertical-tabs toggle in either placement", async () => {
    queryClient = renderAppShell();

    await screen.findByTestId("app-shell-child");

    act(() => {
      expect(dispatchAction("app.tabs.vertical.toggle", NOOP_ROUTER)).toBe(
        true,
      );
    });
    expect(useLayoutStore.getState().arrangement.tabStripPlacement).toBe(
      "left",
    );
    expect(screen.getByTestId("side-tab-strip")).not.toBeNull();

    act(() => {
      expect(dispatchAction("app.tabs.vertical.toggle", NOOP_ROUTER)).toBe(
        true,
      );
    });
    expect(useLayoutStore.getState().arrangement.tabStripPlacement).toBe("top");
  });

  it("ignores the status-bar placement on a mobile viewport", async () => {
    // Even a narrow desktop window uses `mobileFooter`, off here, and keeps
    // the mobile header controls. Set desktop placement explicitly to test
    // that it is ignored.
    selectFooterPlacement();
    setViewportWidth(MOBILE_VIEWPORT_WIDTH);

    queryClient = renderAppShell();

    await screen.findByTestId("app-shell-child");

    expect(screen.queryByTestId("app-status-bar")).toBeNull();
    expect(screen.getByTestId("rate-limit-header-button")).not.toBeNull();
    expect(screen.getByTestId("resource-monitor-header-button")).not.toBeNull();
  });

  describe("mobile footer", () => {
    /**
     * Name placement explicitly so the independence check survives default
     * changes.
     */
    function selectMobileFooter(placement: BarHost): void {
      const { arrangement } = useLayoutStore.getState();
      // Both readings, because either one still in the strip is enough to
      // draw it on a desktop viewport (L-156).
      useLayoutStore.getState().setArrangement({
        ...arrangement,
        mobileFooter: true,
        usageHost: placement,
        resourceHost: placement,
      });
    }

    it("draws the strip on a mobile viewport once the switch is on", async () => {
      selectMobileFooter("status-bar");
      setViewportWidth(MOBILE_VIEWPORT_WIDTH);

      queryClient = renderAppShell();

      await screen.findByTestId("app-shell-child");

      expect(screen.getByTestId("app-status-bar")).not.toBeNull();
    });

    it("draws no empty footer when the switch is on but both readings are hidden (U1)", async () => {
      selectMobileFooter("status-bar");
      useLayoutStore
        .getState()
        .setRegionValues("usageLimits", { shown: "hidden" });
      useLayoutStore
        .getState()
        .setRegionValues("resourceMonitor", { shown: "hidden" });
      setViewportWidth(MOBILE_VIEWPORT_WIDTH);

      queryClient = renderAppShell();
      await screen.findByTestId("app-shell-child");

      expect(screen.queryByTestId("app-status-bar")).toBeNull();

      // One reading back on is enough, as on the desktop layout.
      act(() => {
        useLayoutStore
          .getState()
          .setRegionValues("resourceMonitor", { shown: "shown" });
      });

      expect(screen.getByTestId("app-status-bar")).not.toBeNull();
    });

    it("mounts the footer in a layout-editor session even with both readings hidden (U1)", async () => {
      selectMobileFooter("status-bar");
      useLayoutStore
        .getState()
        .setRegionValues("usageLimits", { shown: "hidden" });
      useLayoutStore
        .getState()
        .setRegionValues("resourceMonitor", { shown: "hidden" });
      setViewportWidth(MOBILE_VIEWPORT_WIDTH);
      useLayoutEditorStore.getState().beginSession({
        entry: "pointer",
        source: "direct_ui",
        startedAt: 0,
        origin: { kind: "tab" },
      });

      queryClient = renderAppShell();
      await screen.findByTestId("app-shell-child");

      expect(screen.getByTestId("app-status-bar")).not.toBeNull();
    });

    it("draws the strip on `header` placement too, and the header still gives up its own glyphs to it", async () => {
      // The phone footer switch controls both surfaces regardless of desktop
      // placement. The header must yield its glyphs to avoid duplicate
      // readings.
      selectMobileFooter("header");
      setViewportWidth(MOBILE_VIEWPORT_WIDTH);
      expect(useLayoutStore.getState().arrangement.usageHost).toBe("header");

      queryClient = renderAppShell();

      await screen.findByTestId("app-shell-child");

      expect(screen.getByTestId("app-status-bar")).not.toBeNull();
      expect(screen.queryByTestId("rate-limit-header-button")).toBeNull();
      expect(screen.queryByTestId("resource-monitor-header-button")).toBeNull();
    });

    it("unmounts the strip while the software keyboard is up", async () => {
      selectMobileFooter("status-bar");
      setViewportWidth(MOBILE_VIEWPORT_WIDTH);

      queryClient = renderAppShell();
      await screen.findByTestId("app-shell-child");
      expect(screen.getByTestId("app-status-bar")).not.toBeNull();

      act(() => {
        setNativeKeyboardState({ open: true, transitioning: false });
      });

      expect(screen.queryByTestId("app-status-bar")).toBeNull();

      // And back when it goes down: a React gate, so the strip returns rather
      // than a hidden one being revealed.
      act(() => {
        setNativeKeyboardState({ open: false, transitioning: false });
      });

      expect(screen.getByTestId("app-status-bar")).not.toBeNull();
    });

    it("unmounts the strip while the nav drawer is open", async () => {
      selectMobileFooter("status-bar");
      setViewportWidth(MOBILE_VIEWPORT_WIDTH);

      queryClient = renderAppShell();
      await screen.findByTestId("app-shell-child");
      expect(screen.getByTestId("app-status-bar")).not.toBeNull();

      act(() => {
        useMobileNavStore.getState().setOpen(true);
      });

      expect(screen.queryByTestId("app-status-bar")).toBeNull();

      act(() => {
        useMobileNavStore.getState().setOpen(false);
      });

      expect(screen.getByTestId("app-status-bar")).not.toBeNull();
    });

    it("leaves the desktop shell alone, whatever the switch says", async () => {
      selectMobileFooter("header");

      queryClient = renderAppShell();
      await screen.findByTestId("app-shell-child");

      expect(screen.queryByTestId("app-status-bar")).toBeNull();

      act(() => {
        const { arrangement } = useLayoutStore.getState();
        useLayoutStore.getState().setArrangement({
          ...arrangement,
          mobileFooter: true,
          usageHost: "status-bar",
          resourceHost: "status-bar",
        });
      });

      expect(screen.getByTestId("app-status-bar")).not.toBeNull();
    });
  });
});
