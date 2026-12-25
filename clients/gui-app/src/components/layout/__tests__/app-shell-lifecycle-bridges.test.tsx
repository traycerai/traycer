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

// Router-dependent like TabStrip. Its own suite owns its contents; these cases
// ask only where the shell mounts it and with which props.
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

// Router-dependent like TabStrip: the app-variant header mounts these arrows
// inside the router tree, but this AppShell unit test renders without a
// RouterProvider, so stub them out the same way.
vi.mock("@/components/layout/header/history-nav-buttons", () => ({
  HistoryNavButtons: () => <div data-testid="history-nav-buttons" />,
}));

vi.mock("@/components/layout/header/history-button", () => ({
  HistoryButton: () => <button type="button">History</button>,
}));

vi.mock("@/components/layout/header/sign-in-button", () => ({
  SignInButton: () => <button type="button">Sign in</button>,
}));

// Router-dependent like TabStrip, but only on the mobile path: the swipe
// transition reads `useRouter`, which throws in this provider-light shell.
// Desktop self-gates it to nothing, so the stub changes nothing there and lets
// the mobile-app build render here at all.
vi.mock("@/components/layout/shell/use-mobile-history-swipes", () => ({
  useMobileHistorySwipes: () => null,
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

// The Windows menu strip routes its popup through a TanStack mutation; this
// provider-light AppShell test has no QueryClient, so stub it like the other
// host/query-backed header children above.
vi.mock("@/components/layout/header/desktop-menu-bar", () => ({
  DesktopMenuBar: () => null,
}));

// NOTE: there is deliberately NO stub for `use-epic-open-in-new-window` here.
// `RootDndProvider` used to call that flow, which reaches `useRouterState` and
// throws without a router, so this provider-light test needed a stub. The flow
// now lives in `TabDetachOwner`, mounted in the ROUTE tree - so it never mounts
// here at all. If a stub for it ever becomes necessary again, the dependency
// has moved back into the provider and the fix has regressed.
vi.mock("@/components/resources/resource-monitor-popover", () => ({
  ResourceMonitorPopover: () => (
    <div data-testid="resource-monitor-header-button" />
  ),
}));

// The real strip resolves a host scope and re-provides two runtime contexts;
// this provider-light test is about WHERE the shell mounts it and under which
// placement, so it stands in for the whole surface the same way the two header
// controls above do.
vi.mock("@/components/layout/status-bar/app-status-bar", () => ({
  AppStatusBar: () => <div data-testid="app-status-bar" />,
}));

vi.mock("@/components/auth/user-menu", () => ({
  UserMenu: () => <div data-testid="user-menu" />,
}));

// Router-dependent like TabStrip, and only mounted on the mobile path: an OPEN
// drawer renders a recent-task list that reads `useRouterState`. What this
// suite asks of the drawer is its open STATE, which lives in
// `mobile-nav-store` and is untouched by this stub.
vi.mock("@/components/layout/shell/mobile-nav-drawer", () => ({
  MobileNavDrawer: () => <div data-testid="mobile-nav-drawer-stub" />,
}));

// Router-dependent like TabStrip: `PhoneTabCommands` mounts `useCloseTabFlow`
// which reads the router. Keep `PhoneNavDrawer` real so its drawer mount is
// exercised through the real shell; stub only the commands owner.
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

// Lazily loaded by the "history" tab kind's descriptor; stubbed the same way
// `top-level-tab-host.test.tsx` stubs it, so a real History tab can be seeded
// here without pulling its full router-backed surface into this
// provider-light shell test.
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
import { useReportCallInBox } from "@/stores/voice/call-bar-on-screen-store";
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

  /** A tile that needs the whole screen, as a board in full view does. */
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

    /** A message box on screen that shows the call's End and nothing else. */
    function BoxShowingEnd(): null {
      useReportCallInBox("end");
      return null;
    }

    function startCall(): void {
      act(() => {
        useVoiceSessionStore.setState({
          driver: { start: vi.fn(), end, setMuted: vi.fn() },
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

    /** The one control on screen, whose End is pressed. */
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

      render(<BoxShowingEnd />);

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

  // A pending confirmation outlives the menu it was opened from.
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
  // Undefined until a test renders, and reset after every one: a teardown that
  // dereferences this unconditionally throws over the top of the assertion
  // error that stopped the render, and a binding that survived the test would
  // let a test that forgets to render clear the PREVIOUS test's client.
  let queryClient: QueryClient | undefined;

  beforeEach(() => {
    windowHost.runnerHost = {};
    setViewportWidth(DESKTOP_VIEWPORT_WIDTH);
    // Home hidden and the resource monitor shown are SHIPPED_DEFAULT_VALUES,
    // and usageHost "status-bar" (the footer) is DEFAULT_ARRANGEMENT. The tabs
    // go across the top here, the header these cases are written about; the
    // shipped left strip has its own cases below (`selectTabStripPlacement`).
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

  // The strip is the default for both readings, so the strip-drawing cases
  // need no setup at all; the HEADER is what a test has to ask for. Both
  // readings, because the strip stays on screen for either one of them
  // (L-156) and this helper is for the cases about the header.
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

    // The terminal panel sits in this row as a sibling of the tab host, and its
    // 1px resize handle carries a 10px `::after` hit area centred on it. With
    // the panel collapsed the handle is pinned to the row's right edge, so half
    // that hit area lands outside the viewport. The panel used to be nested
    // inside the landing page's own `overflow-hidden` box, which absorbed the
    // overhang; hoisted up here it needs the row to clip, or the overhang
    // becomes document-level scrollable width and the landing page grows a
    // horizontal scrollbar. `TopLevelTabHost` already clips itself for the same
    // reason - this covers everything mounted beside it.
    //
    // `overflow-clip` specifically, not `overflow-hidden`: hidden still makes
    // the row a scroll container that a stray `focus()` / `scrollIntoView` can
    // scroll and never scroll back (the epic toolbar rows once vanished under
    // the header this way). Clip has no scroll offset at all.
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
    // Off the default footer, which is where an untouched store starts.
    expect(useLayoutStore.getState().arrangement.usageHost).toBe("header");
  });

  it("does not register the status-bar placement toggle in the installed mobile app", async () => {
    setMobileApp(true);

    queryClient = renderAppShell();

    await screen.findByTestId("app-shell-child");

    // The bridge mounts but registers nothing there (it reads the action's
    // `desktopOnly` flag), so the action has no handler and the placement it
    // would flip stays where it was - a mobile build cannot move usage
    // controls into a footer it never draws.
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

  // Both readings hosted in the footer, and both individually switched off:
  // the strip used to stay mounted here forever as an empty, still-bordered
  // shell, because `usageHost`/`resourceHost` naming the footer is a
  // PLACEMENT fact and says nothing about whether either reading is actually
  // on. `useStatusBarVisible` is the fix - these cases exercise it through
  // the real shell rather than in isolation.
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
    // Not an `isMobileApp` gate: a narrow DESKTOP window behaves the same, and
    // the mobile header keeps its own controls — so `placement` is not the
    // question there at all. `mobileFooter` is, and it is off. Set explicitly
    // rather than left to the default: the placement being ignored here is the
    // one an untouched install is on, which is the whole point.
    selectFooterPlacement();
    setViewportWidth(MOBILE_VIEWPORT_WIDTH);

    queryClient = renderAppShell();

    await screen.findByTestId("app-shell-child");

    expect(screen.queryByTestId("app-status-bar")).toBeNull();
    expect(screen.getByTestId("rate-limit-header-button")).not.toBeNull();
    expect(screen.getByTestId("resource-monitor-header-button")).not.toBeNull();
  });

  // The opt-in footer. Every case here is about the ONE question `AppShell`
  // asks on a narrow viewport - is there a strip - so they all assert the
  // mount and never the strip's contents, which the strip's own suite owns.
  describe("mobile footer", () => {
    /**
     * The switch on, with `placement` NAMED rather than inherited. Most of
     * these cases exist to show that the two answers are independent, and a
     * fixture resting on whichever placement happens to be the default cannot
     * show that - it also silently changes meaning the day the default moves.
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
      // `placement` names which of two surfaces hosts the gauge on a DESKTOP
      // window; a phone has no separate status-bar surface for it to name, so
      // the footer's own switch is what decides the strip here, and the
      // header hides its usage/resource glyphs whenever that switch is on -
      // neither reads `placement` (L-162). A strip gated on `placement`
      // instead would be off for every phone whose device-local store
      // happens to say `header`, and a header un-gated on the footer would
      // draw the same reading twice.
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
      // The switch is about a viewport the desktop is not in. Placement stays
      // the only thing that moves the strip there, and it is `header` here -
      // so the switch being ON is not enough to draw one.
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

  // `TopLevelTabHost` mounts the whole time - `AppShell` renders it directly,
  // not through the routed `children` this suite otherwise stubs out - so the
  // Home surface's mount/visibility contract can be exercised through a real
  // signed-in shell render exactly like every other assertion in this file.
  describe("Home tab surface", () => {
    function homeSurface(): HTMLElement {
      return screen.getByTestId("top-level-surface-home-home");
    }

    it("mounts the Home surface when the flag is on and Home holds the selection", async () => {
      useLayoutStore.getState().setRegionValues("homeTab", { shown: "shown" });

      queryClient = renderAppShell();
      await screen.findByTestId("app-shell-child");

      expect(homeSurface()).not.toBeNull();
    });

    it("shows the Home surface as visible when Home is the active tab", async () => {
      useLayoutStore.getState().setRegionValues("homeTab", { shown: "shown" });
      // `activeItemId: null` is the tabs store's own default (no tabs open
      // yet), which is exactly what "Home is active" means while the flag is
      // on - see `layoutHomeIsActive` in `stores/tabs/store.ts`. Set it
      // explicitly so the test does not depend on that default staying
      // unchanged.
      useTabsStore.setState((state) => ({ ...state, activeItemId: null }));

      queryClient = renderAppShell();
      await screen.findByTestId("app-shell-child");

      const surface = await screen.findByTestId("home-focus-view");
      expect(surface).not.toBeNull();
      expect(homeSurface().dataset.visible).toBe("true");
      expect(homeSurface().getAttribute("aria-hidden")).toBe("false");
    });

    it("keeps the Home surface mounted but hidden once it has been opened and a real other tab takes over", async () => {
      useLayoutStore.getState().setRegionValues("homeTab", { shown: "shown" });
      // A real, non-Home strip tab - seeded the way `top-level-tab-host.test.tsx`
      // seeds a History tab (its own surface stubbed above, since this
      // provider-light shell has no router for the real one to run under).
      // Home holds the selection first, because the surface latches its mount
      // on that first activation: this is a window that HAS opened Home.
      useTabsStore.setState((state) => ({
        ...state,
        items: [
          {
            kind: "tab",
            id: "tab:history:history",
            ref: { kind: "history", id: "history" },
          },
        ],
        activeItemId: null,
        stripOrder: [{ kind: "history", id: "history" }],
        systemTabs: {
          history: {
            id: "history",
            kind: "history",
            name: "History",
            lastPath: null,
          },
          settings: null,
        },
      }));

      queryClient = renderAppShell();
      await screen.findByTestId("app-shell-child");
      expect(homeSurface()).not.toBeNull();

      act(() => {
        useTabsStore.setState((state) => ({
          ...state,
          activeItemId: "tab:history:history",
        }));
      });

      // The other tab is the one actually visible...
      const historySurface = await screen.findByTestId(
        "top-level-surface-history-history",
      );
      expect(historySurface.dataset.visible).toBe("true");

      // ...but Home stays in the DOM rather than unmounting - the whole point
      // of hosting it outside the MRU cap - it is just hidden.
      expect(homeSurface()).not.toBeNull();
      expect(homeSurface().dataset.visible).toBe("false");
      expect(homeSurface().getAttribute("aria-hidden")).toBe("true");
    });

    it("does not mount the Home surface when the flag is off", async () => {
      useLayoutStore.getState().setRegionValues("homeTab", { shown: "hidden" });

      queryClient = renderAppShell();
      await screen.findByTestId("app-shell-child");

      expect(screen.queryByTestId("top-level-surface-home-home")).toBeNull();
    });
  });
});
