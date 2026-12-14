import "../../../../__tests__/test-browser-apis";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { TooltipProvider } from "@/components/ui/tooltip";
import { createMemoryHistory } from "@tanstack/react-router";
import type { ComponentProps, ReactElement, ReactNode } from "react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  type RenderResult,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  OpenViewBinding,
  OpenViewConfirmation,
} from "@traycer/protocol/host/open-view";
import {
  FakeStreamClient,
  type FakeStreamSession,
} from "@traycer-clients/shared/host-transport/__testing__/fake-stream-client";
import {
  TaskAdmission,
  TaskPresentationContext,
} from "@/lib/registries/task-presentation";
import { BrowserNativeRecoveryContext } from "@/components/browser-tile/browser-tile-placement-context";
import {
  ElectronTabSurface,
  settleMatchesLatch,
} from "@/components/browser-tile/agent-browser-tile";
import { KeybindingProvider } from "@/providers/keybinding-provider";
import type { NestedFocusProvenance } from "@/lib/epic-nested-focus-navigation";
import type { KeybindingRouterSource } from "@/lib/keybindings/router-adapter";
import { getDefaultBindings } from "@/lib/keybindings/actions";
import { isMac } from "@/lib/keybindings/platform";
import { useKeybindingStore } from "@/stores/settings/keybinding-store";
import type { BrowserTilePlacement } from "@/components/browser-tile/browser-tile-placement";
import {
  HOSTED_TILE_VIEW_TAB_ID_ATTRIBUTE,
  HOSTED_TILE_VIEW_TAB_KIND_ATTRIBUTE,
} from "@/components/epic-canvas/surface-host/hosted-tile-dom";
import { startPagePrompts } from "@/lib/browser-view/guest/page-prompts";
import {
  browserGuestOverlay,
  startPersistentBrowserGuestHost,
} from "@/lib/browser-view/guest/persistent-browser-guest-host";
import { FakeBrowserViewBridge } from "@/lib/browser-view/__tests__/fake-browser-view-bridge";
import type {
  ElectronTabBinding,
  ElectronTabSurfaceLease,
} from "@/lib/browser-view/sessions/electron-tab-directory";
import type { TileController } from "@/components/epic-canvas/renderers/tile-controller";
import type { UseElectronTabChromeArgs } from "@/components/epic-canvas/renderers/use-electron-tile-chrome";
import type { BrowserSessionsState } from "@/components/epic-canvas/renderers/browser-sessions-context";
import type { BrowserViewportState } from "@traycer/protocol/host/browser/viewport";
import { tooltipTextNear } from "@/components/ui/__tests__/tooltip-probe";
import { BROWSER_VIEW_CERTIFICATE_ERROR_REASON } from "@traycer-clients/shared/platform/browser-view";
import type {
  BrowserViewCertificateErrorChange,
  BrowserViewDownloadChange,
  BrowserViewViewportPresetId,
  BrowserViewTileCommand,
  BrowserViewTileCommandEvent,
  BrowserViewTileKey,
} from "@traycer-clients/shared/platform/browser-view";
import {
  hasPrimaryFocusIntent,
  requestPrimaryFocus,
  resetPrimaryFocusCoordinatorForTests,
} from "@/lib/focus/primary-focus-coordinator";

const state = vi.hoisted(() => ({
  certificateError: null as BrowserViewCertificateErrorChange | null,
  hostLabel: null as string | null,
  visible: true,
  realChrome: false,
  acceptancePromises: [] as Array<Promise<boolean>>,
  bridge: null as TestBridge | null,
  chromeInputs: [] as Array<UseElectronTabChromeArgs>,
  sessions: null as BrowserSessionsState | null,
  onOpenLinkInNewTile:
    vi.fn<
      (
        url: string,
        disposition: "foreground" | "background",
        provenance: NestedFocusProvenance,
      ) => void
    >(),
  onNativeTileFocused: vi.fn<() => void>(),
  /** Attach/detach in the order they actually happened. */
  events: [] as string[],
  closeTab: vi.fn((_sessionId: string, _tabId: string) => Promise.resolve()),
  openTab: vi.fn((sessionId: string | null, _url: string) =>
    Promise.resolve({
      sessionId: sessionId ?? "session-1",
      tabId: "tab-2",
      handoffToken: null,
    }),
  ),
  prepareOpenTab: vi.fn(() => {
    throw new Error("not used in this test");
  }),
  closeCanvasTile: vi.fn(),
  focusAddress: vi.fn(),
  /** Shared across renders so a Retry click can be asserted against it. */
  navigateToUrl: vi.fn<(url: string) => void>(),
  /** The tile's latch callback, captured from the chrome hook's inputs. */
  latchAttemptedUrl: null as ((url: string) => void) | null,
  /** Every `useBrowserAnnotationSession` call, newest last. */
  annotationInputs: [] as Array<{ readonly browserView: unknown }>,
  persistViewportPreset: vi.fn<(preset: BrowserViewViewportPresetId) => void>(),
  viewportReports: [] as Array<
    Parameters<BrowserSessionsState["reportViewport"]>[0]
  >,
}));

vi.mock("@/hooks/host/use-host-directory-entry", () => ({
  useHostDirectoryEntry: (hostId: string) =>
    state.hostLabel === null ? null : { hostId, label: state.hostLabel },
}));

vi.mock("@/providers/use-runner-host", () => ({
  useRunnerHost: () => ({ browserView: state.bridge }),
  useRunnerHostOrNull: () => ({
    browserView: state.bridge,
    windows: { windowId: "window-a" },
  }),
}));
vi.mock("@/hooks/browser/use-browser-annotation-session", () => ({
  useBrowserAnnotationSession: (input: { readonly browserView: unknown }) => {
    state.annotationInputs.push(input);
    return null;
  },
}));
vi.mock("@/lib/browser-view/tiles/visible-tile-registry", async (load) => {
  const actual =
    await load<
      typeof import("@/lib/browser-view/tiles/visible-tile-registry")
    >();
  return { ...actual, useRegisterVisibleBrowserTile: () => undefined };
});
vi.mock(
  "@/components/epic-canvas/renderers/browser-sessions-context",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@/components/epic-canvas/renderers/browser-sessions-context")
      >();
    return {
      ...actual,
      useMaybeBrowserSessionsContext: () => state.sessions,
      useMaybeBrowserSessionsCoordinatorKey: () => null,
    };
  },
);
vi.mock("@/components/browser-tile/browser-start-page", () => ({
  BrowserStartPage: (props: { readonly onNavigate: (url: string) => void }) => (
    <div>
      <div>Local servers</div>
      <button
        type="button"
        onClick={() => props.onNavigate("http://server.example/")}
      >
        Open local server
      </button>
    </div>
  ),
}));
vi.mock(
  "@/components/epic-canvas/renderers/use-electron-tile-chrome",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@/components/epic-canvas/renderers/use-electron-tile-chrome")
      >();
    return {
      ...actual,
      useElectronTabChrome: (input: UseElectronTabChromeArgs) => {
        state.chromeInputs.push(input);
        state.latchAttemptedUrl = input.onAttemptedUrl;
        if (state.realChrome) {
          return actual.useElectronTabChrome({
            ...input,
            focusPage: (from, acceptance) => {
              state.acceptancePromises.push(acceptance);
              input.focusPage(from, acceptance);
            },
          });
        }
        return {
          controller: CHROME_CONTROLLER,
          navigateToUrl: state.navigateToUrl,
          certificateError: state.certificateError,
          certificateProceeding: false,
          proceedCertificate: vi.fn(),
        };
      },
    };
  },
);

const CHROME_CONTROLLER: TileController = {
  viewport: null,
  capabilities: {
    navigate: false,
    back: false,
    forward: false,
    reload: false,
    stop: false,
    zoom: false,
    devtools: false,
    find: false,
    siteInfo: false,
    annotate: false,
  },
  profile: "primary",
  computerName: null,
  url: "https://example.com/",
  addressValue: "https://example.com/",
  selectAddressOnFocus: false,
  setAddressInput: () => undefined,
  focusAddress: state.focusAddress,
  canGoBack: false,
  canGoForward: false,
  zoomPercent: 100,
  disabled: false,
  zoomLocked: false,
  annotation: null,
  onNavigate: () => undefined,
  onAddressChange: () => undefined,
  onAddressFocusChange: () => undefined,
  onAddressRevert: null,
  onBack: () => undefined,
  onForward: () => undefined,
  onReload: () => undefined,
  onStop: () => undefined,
  onZoomOut: () => undefined,
  onZoomIn: () => undefined,
  onResetZoom: () => undefined,
  onOpenDevTools: () => undefined,
  onClearSite: () => undefined,
};

interface OpenTileRequest {
  readonly viewTabId: string;
  readonly paneId: string;
  readonly tileInstanceId: string;
  readonly pageSessionId: string;
  readonly url: string;
  readonly disposition: "foreground" | "background";
  /** Omitted entirely to simulate a main process older than this field. */
  readonly openerHadUserGesture?: boolean;
}

interface NativeStatusChange {
  readonly hostId: string;
  readonly sessionId: string;
  readonly tabId: string;
  readonly registrationId: string;
  readonly url: string;
  readonly title: string | null;
  readonly status: "loading" | "ready" | "dead";
  readonly reason: string | null;
  readonly canGoBack: boolean;
  readonly canGoForward: boolean;
  readonly zoomPercent: number;
  readonly navigationAttempt: number;
}

class TestBridge {
  onCertificateError(
    _handler: (change: BrowserViewCertificateErrorChange) => void,
  ): { dispose: () => void } {
    return { dispose: () => undefined };
  }

  onDownloadChange(_handler: (change: BrowserViewDownloadChange) => void): {
    dispose: () => void;
  } {
    return { dispose: () => undefined };
  }

  private tileFocusedHandler: ((tile: BrowserViewTileKey) => void) | null =
    null;

  onTileFocused(handler: (tile: BrowserViewTileKey) => void): {
    dispose: () => void;
  } {
    this.tileFocusedHandler = handler;
    return { dispose: () => (this.tileFocusedHandler = null) };
  }

  /** This suite's canvas `PLACEMENT`, which is the tile the surface matches. */
  emitTileFocused(): void {
    this.emitTileFocusedForTile({
      viewTabId: "view-1",
      paneId: "pane-1",
      tileInstanceId: "tile-1",
      pageSessionId: "browser-session:session-1:tab-1",
    });
  }

  /**
   * The identity is an ARGUMENT here, because the surface filters every tile
   * report by its OWN key - so a helper that only ever emits this tile's
   * identity cannot show that the filter does anything.
   */
  emitTileFocusedForTile(tile: {
    readonly viewTabId: string;
    readonly paneId: string;
    readonly tileInstanceId: string;
    readonly pageSessionId: string;
  }): void {
    this.tileFocusedHandler?.(tile);
  }

  private tileInteractedHandler: ((tile: BrowserViewTileKey) => void) | null =
    null;

  onTileInteracted(handler: (tile: BrowserViewTileKey) => void): {
    dispose: () => void;
  } {
    this.tileInteractedHandler = handler;
    return { dispose: () => (this.tileInteractedHandler = null) };
  }

  emitTileInteractedForTile(tile: BrowserViewTileKey): void {
    this.tileInteractedHandler?.(tile);
  }

  private statusHandler: ((change: NativeStatusChange) => void) | null = null;

  onNativeTabStatusChange(handler: (change: NativeStatusChange) => void): {
    dispose: () => void;
  } {
    this.statusHandler = handler;
    return { dispose: () => (this.statusHandler = null) };
  }

  private openTileHandler: ((change: OpenTileRequest) => void) | null = null;

  onOpenTileRequest(handler: (change: OpenTileRequest) => void): {
    dispose: () => void;
  } {
    this.openTileHandler = handler;
    return { dispose: () => (this.openTileHandler = null) };
  }

  emitOpenTileRequest(change: OpenTileRequest): void {
    this.openTileHandler?.(change);
  }

  private tileCommandHandler:
    | ((event: BrowserViewTileCommandEvent) => void)
    | null = null;

  onTileCommand(handler: (event: BrowserViewTileCommandEvent) => void): {
    dispose: () => void;
  } {
    this.tileCommandHandler = handler;
    return { dispose: () => (this.tileCommandHandler = null) };
  }

  /** A browser-scoped chord main claimed from the focused guest page. */
  emitTileCommand(command: BrowserViewTileCommand): void {
    this.emitTileCommandForTile(
      { viewTabId: "view-1", paneId: "pane-1" },
      command,
    );
  }

  /**
   * The same chord addressed to a tile at other coordinates. The surface
   * filters every event on its own tile key, and a Start Page tile's key is
   * `{landingPageId, "landing-panel"}` rather than `{viewTabId, paneId}` - so a
   * canvas-shaped event would be discarded before any arm saw it, and a test
   * that emitted one would pass by never reaching the code it names.
   */
  emitTileCommandForTile(
    tile: { readonly viewTabId: string; readonly paneId: string },
    command: BrowserViewTileCommand,
  ): void {
    this.tileCommandHandler?.({
      viewTabId: tile.viewTabId,
      paneId: tile.paneId,
      tileInstanceId: "tile-1",
      pageSessionId: "browser-session:session-1:tab-1",
      command,
    });
  }

  onFindChange(): { dispose: () => void } {
    return { dispose: () => {} };
  }

  emitStatus(change: NativeStatusChange): void {
    this.statusHandler?.(change);
  }
}

const PLACEMENT: BrowserTilePlacement = {
  kind: "canvas",
  epicId: "epic-1",
  viewTabId: "view-1",
  paneId: "pane-1",
};
const PAGE_SESSION_ID = "browser-session:session-1:tab-1";

const NODE = {
  instanceId: "tile-1",
  hostId: "host-1",
  sessionId: "session-1",
  url: "https://example.com/",
  viewportPreset: "responsive",
} satisfies ComponentProps<typeof ElectronTabSurface>["node"];

function createBinding(
  bindSurface: ElectronTabBinding["bindSurface"],
): ElectronTabBinding {
  return {
    hostId: "host-1",
    sessionId: "session-1",
    tabId: "tab-1",
    registrationId: "registration-1",
    control: vi.fn(() => Promise.resolve()),
    bindSurface,
  };
}

beforeEach(() => {
  state.events = [];
  state.annotationInputs = [];
  state.viewportReports.length = 0;
  state.realChrome = false;
  state.acceptancePromises = [];
});

afterEach(() => {
  vi.restoreAllMocks();
});

/** A binding whose attach/detach land in {@link state.events}. */
function createRecordingBinding(): ElectronTabBinding {
  return createBinding(() => {
    state.events.push("bind");
    return Promise.resolve({
      detach: () => {
        state.events.push("detach");
        return Promise.resolve();
      },
    });
  });
}

function surfaceElement(
  node: typeof NODE,
  binding: ElectronTabBinding,
): ReactElement {
  return (
    <ElectronTabSurface
      node={node}
      binding={binding}
      placement={PLACEMENT}
      visible={state.visible}
      pageSessionId={PAGE_SESSION_ID}
      onRequestClose={state.closeCanvasTile}
      persistViewportPreset={state.persistViewportPreset}
      onOpenLinkInNewTile={state.onOpenLinkInNewTile}
      onRequestNewTab={null}
      onConvertToPip={() => undefined}
      onNativeTileFocused={state.onNativeTileFocused}
    />
  );
}

function renderWithQueryClient(ui: ReactElement): RenderResult {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  });
  const wrapper = (props: { readonly children: ReactNode }): ReactElement => (
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>{props.children}</TooltipProvider>
    </QueryClientProvider>
  );
  return render(ui, { wrapper });
}

function renderTile(binding: ElectronTabBinding): RenderResult {
  return renderWithQueryClient(surfaceElement(NODE, binding));
}

function liveSessions(): BrowserSessionsState {
  return {
    hostId: "host-1",
    lifecycle: "live",
    inventoryReady: true,
    canMaterializeElectron: true,
    remoteDesktopAcceptance: null,
    remoteDesktopPlacementPending: false,
    reopenTabHere: null,
    openTabOnWindow: () => Promise.reject(new Error("not used")),
    prepareOpenTabOnWindow: () => {
      throw new Error("not used");
    },
    connectionGeneration: 0,
    items: [],
    viewports: {
      "tab-1": {
        sessionId: "session-1",
        tabId: "tab-1",
        intent: { mode: "fit" },
        applied: { width: 800, height: 600, dpr: 1 },
        revision: 1,
        source: "user",
        fitOwnerId: null,
        touch: false,
      } satisfies BrowserViewportState,
    },
    setViewport: () => Promise.reject(new Error("not used")),
    reportViewport: (input) => state.viewportReports.push(input),
    errorMessage: null,
    retry: () => {},
    openTab: state.openTab,
    prepareOpenTab: state.prepareOpenTab,
    closeTab: state.closeTab,
    attachTab: () => Promise.reject(new Error("not used")),
    moveTab: () => Promise.reject(new Error("not used")),
  };
}

function startPageSessions(fitOwnerId: string | null): BrowserSessionsState {
  const sessions = liveSessions();
  const viewport = sessions.viewports["tab-1"];
  if (viewport === undefined) throw new Error("expected Start Page viewport");
  return {
    ...sessions,
    supportsNativeBrowserShape: true,
    viewports: { "tab-1": { ...viewport, fitOwnerId } },
  };
}

function renderStartPage(fitOwnerId: string | null): RenderResult {
  state.sessions = startPageSessions(fitOwnerId);
  state.viewportReports.length = 0;
  return renderWithQueryClient(
    surfaceElement({ ...NODE, url: "about:blank" }, createRecordingBinding()),
  );
}

let stopGuestHost: (() => void) | null = null;

function mountGuestForTile(): FakeBrowserViewBridge {
  const bridge = new FakeBrowserViewBridge({});
  stopGuestHost = startPersistentBrowserGuestHost(bridge, {
    pointerDown: () => {},
    focus: () => {},
  });
  bridge.emitGuestMountRequested({
    registrationId: "registration-1",
    partition: "persist:primary",
  });
  return bridge;
}

function queryTileGuestWrapper(): HTMLElement {
  const wrapper = document.querySelector(
    '[data-browser-guest-registration="registration-1"]',
  );
  if (!(wrapper instanceof HTMLElement)) {
    throw new Error("expected guest wrapper for registration-1");
  }
  return wrapper;
}

function waitForGuestState(expected: "presented"): Promise<string> {
  const wrapper = queryTileGuestWrapper();
  if (wrapper.getAttribute("data-browser-guest-state") === expected)
    return Promise.resolve(expected);
  return new Promise((resolve) => {
    const initial = wrapper.getAttribute("data-browser-guest-state");
    const observer = new MutationObserver(() => {
      const state = wrapper.getAttribute("data-browser-guest-state");
      if (state === initial) return;
      observer.disconnect();
      resolve(state ?? "");
    });
    observer.observe(wrapper, {
      attributes: true,
      attributeFilter: ["data-browser-guest-state"],
    });
    if (wrapper.getAttribute("data-browser-guest-state") === expected) {
      observer.disconnect();
      resolve(expected);
    }
  });
}

function isHandOff(
  value: unknown,
): value is (from: Element, acceptance: Promise<boolean>) => void {
  return typeof value === "function";
}

/** Enter in the address, as the chrome hands it to the tile. */
function submitFromAddress(): HTMLInputElement {
  const focusPage = state.chromeInputs.at(-1)?.focusPage;
  if (!isHandOff(focusPage)) {
    throw new Error("expected the tile to pass focusPage");
  }
  const address = document.createElement("input");
  address.setAttribute("aria-label", "Browser address");
  document.body.appendChild(address);
  address.focus();
  focusPage(address, Promise.resolve(true));
  return address;
}

function submitAddressField(address: HTMLInputElement): void {
  const form = address.closest("form");
  if (!(form instanceof HTMLFormElement)) throw new Error("no address form");
  fireEvent.submit(form);
}

function requiredDeferred<T>(values: readonly T[], index: number): T {
  const value = values.at(index);
  if (value === undefined)
    throw new Error(`deferred operation ${index} did not start`);
  return value;
}

/**
 * jsdom will not focus an unknown `<webview>`. Electron's is focusable, so
 * the test gives the mounted guest a tabindex before the tile tries to
 * focus it. Without that, a mistaken focus would leave `activeElement`
 * unchanged and the assertion would pass.
 */
function mountedGuestWebview(): HTMLElement {
  const webview = queryTileGuestWrapper().querySelector("webview");
  if (!(webview instanceof HTMLElement)) {
    throw new Error("expected the mounted guest webview");
  }
  webview.tabIndex = 0;
  return webview;
}

describe("ElectronTabSurface", () => {
  beforeEach(() => {
    state.certificateError = null;
    state.hostLabel = "Studio Mac";
    state.visible = true;
    state.bridge = new TestBridge();
    state.chromeInputs = [];
    state.sessions = liveSessions();
    vi.clearAllMocks();
  });

  afterEach(() => {
    cleanup();
    stopGuestHost?.();
    stopGuestHost = null;
    resetPrimaryFocusCoordinatorForTests();
  });

  it("attaches the accepted native incarnation before enabling tile chrome", async () => {
    mountGuestForTile();
    const detach = vi.fn(() => Promise.resolve());
    const lease: ElectronTabSurfaceLease = { detach };
    const bindSurface = vi.fn(() => Promise.resolve(lease));
    renderTile(createBinding(bindSurface));

    expect(state.chromeInputs.at(0)?.surfaceServices).toBeNull();
    expect(
      queryTileGuestWrapper().getAttribute("data-browser-guest-state"),
    ).not.toBe("presented");
    await waitFor(() => {
      expect(bindSurface).toHaveBeenCalledExactlyOnceWith({
        bindingId: "canvas\u001fview-1\u001fpane-1\u001ftile-1",
        surface: {
          viewTabId: "view-1",
          paneId: "pane-1",
          tileInstanceId: "tile-1",
          pageSessionId: "browser-session:session-1:tab-1",
        },
      });
      expect(state.chromeInputs.at(-1)?.surfaceServices).toBe(state.bridge);
    });
    const wrapper = queryTileGuestWrapper();
    expect(wrapper.getAttribute("data-browser-guest-state")).toBe("presented");
    expect(wrapper.style.pointerEvents).toBe("auto");
    expect(wrapper.inert).toBe(false);
  });

  // The presented guest names the top-level tab that owns it, which is what a
  // press in it activates: the epic tab for a canvas tile, the draft tab for a
  // Start Page tile, never an epic tab that happens to share the draft's id.
  it.each([
    { placement: PLACEMENT, expected: ["epic", "view-1"] },
    {
      placement: { kind: "landing", landingPageId: "landing-1" },
      expected: ["draft", "landing-1"],
    },
  ] satisfies ReadonlyArray<{
    readonly placement: BrowserTilePlacement;
    readonly expected: ReadonlyArray<string>;
  }>)(
    "names its $placement.kind placement's owning tab on the presented guest",
    async ({ placement, expected }) => {
      mountGuestForTile();
      renderWithQueryClient(
        <ElectronTabSurface
          node={NODE}
          binding={createBinding(
            vi.fn(() => Promise.resolve({ detach: () => Promise.resolve() })),
          )}
          placement={placement}
          visible={state.visible}
          pageSessionId={PAGE_SESSION_ID}
          onRequestClose={state.closeCanvasTile}
          persistViewportPreset={null}
          onOpenLinkInNewTile={state.onOpenLinkInNewTile}
          onRequestNewTab={null}
          onConvertToPip={null}
          onNativeTileFocused={null}
        />,
      );

      await waitFor(() => {
        expect(
          queryTileGuestWrapper().getAttribute("data-browser-guest-state"),
        ).toBe("presented");
      });
      const wrapper = queryTileGuestWrapper();
      expect([
        wrapper.getAttribute(HOSTED_TILE_VIEW_TAB_KIND_ATTRIBUTE),
        wrapper.getAttribute(HOSTED_TILE_VIEW_TAB_ID_ATTRIBUTE),
      ]).toEqual(expected);
    },
  );

  it("shows the start page without attaching an opaque native surface", () => {
    const bindSurface = vi.fn();
    renderWithQueryClient(
      surfaceElement(
        { ...NODE, url: "about:blank" },
        createBinding(bindSurface),
      ),
    );

    expect(screen.getByText("Local servers")).toBeTruthy();
    expect(bindSurface).not.toHaveBeenCalled();
  });

  it("blocks Start Page navigation while the native viewport is watch-only", () => {
    renderStartPage(null);

    fireEvent.click(screen.getByRole("button", { name: "Open local server" }));

    expect(state.navigateToUrl).not.toHaveBeenCalled();
    expect(state.viewportReports.filter((input) => input.claim)).toEqual([]);
  });

  it("allows Start Page navigation when this viewer owns the native viewport", () => {
    const viewerId = JSON.stringify(["window-a", NODE.instanceId]);
    renderStartPage(viewerId);

    fireEvent.click(screen.getByRole("button", { name: "Open local server" }));

    expect(state.navigateToUrl).toHaveBeenCalledExactlyOnceWith(
      "http://server.example/",
    );
  });

  /**
   * An annotation is captured into a chat in an epic, so a placement that names
   * no epic has nowhere to put one. Pinned rather than left to the epic id
   * being empty: with a live browser view the toolbar's Annotate button is
   * enabled (`canStart` reads `browserView !== null && status === "ready"`), so
   * the reader would get a working overlay whose capture resolves no targets.
   * This is the rule the Start Page tile inherits.
   */
  it("keeps the annotation session inert under a placement with no epic", () => {
    state.bridge = new TestBridge();
    renderWithQueryClient(
      <ElectronTabSurface
        node={NODE}
        binding={createRecordingBinding()}
        placement={{ kind: "landing", landingPageId: "landing-1" }}
        visible
        pageSessionId={PAGE_SESSION_ID}
        onRequestClose={state.closeCanvasTile}
        persistViewportPreset={null}
        onOpenLinkInNewTile={state.onOpenLinkInNewTile}
        onRequestNewTab={null}
        onConvertToPip={null}
        onNativeTileFocused={null}
      />,
    );

    expect(state.annotationInputs.length).toBeGreaterThan(0);
    for (const input of state.annotationInputs) {
      expect(input.browserView).toBeNull();
    }
  });

  it("gives the annotation session a live browser view on a canvas placement", () => {
    // The other arm, so the assertion above cannot pass by the surface simply
    // never handing a browser view to anything - which is what it would do if
    // the bridge were absent rather than the epic.
    state.bridge = new TestBridge();
    renderWithQueryClient(surfaceElement(NODE, createRecordingBinding()));

    expect(state.annotationInputs.at(-1)?.browserView).not.toBeNull();
  });

  /**
   * `onTileFocused` is a browser fact only this surface hears - the desktop
   * reports it per tile, and nothing above knows which tile a report is for.
   * What it MEANS is the host's: the canvas claims its pane's activation
   * (covered in `browser-session-tile.test.tsx`), and the Start Page panel has
   * no pane to claim. So what this surface owes is the forward, and the
   * identity filter in front of it.
   */
  it("forwards native focus for its own tile without claiming the viewport", () => {
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(800);
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(600);
    renderTile(createRecordingBinding());
    state.viewportReports.length = 0;
    requestPrimaryFocus({ kind: "composer", surfaceId: "chat-a" });
    state.onNativeTileFocused.mockImplementationOnce(() => {
      expect(
        hasPrimaryFocusIntent(
          (target) =>
            target.kind === "composer" && target.surfaceId === "chat-a",
        ),
      ).toBe(false);
    });

    act(() => {
      state.bridge?.emitTileFocused();
    });

    expect(state.onNativeTileFocused).toHaveBeenCalledTimes(1);
    expect(state.viewportReports.filter((input) => input.claim)).toEqual([]);
  });

  it("claims the viewport on interaction from this tile only", () => {
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(800);
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(600);
    renderTile(createRecordingBinding());
    state.viewportReports.length = 0;

    act(() => {
      state.bridge?.emitTileInteractedForTile({
        viewTabId: "view-other",
        paneId: "pane-other",
        tileInstanceId: "tile-other",
        pageSessionId: "browser-session:other:tab",
      });
    });
    expect(state.viewportReports.filter((input) => input.claim)).toEqual([]);

    act(() =>
      state.bridge?.emitTileInteractedForTile({
        viewTabId: "view-1",
        paneId: "pane-1",
        tileInstanceId: "tile-1",
        pageSessionId: PAGE_SESSION_ID,
      }),
    );
    expect(state.viewportReports.filter((input) => input.claim)).toHaveLength(
      1,
    );
  });

  it("ignores focus while the window is back with nobody pressing, then claims an ordinary focus", () => {
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(800);
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(600);
    renderTile(createRecordingBinding());
    const tile = screen.getByTestId("agent-browser-tile-tile-1");
    const button = document.createElement("button");
    button.tabIndex = 0;
    tile.append(button);
    button.focus();
    expect(state.viewportReports.filter((input) => input.claim)).toHaveLength(
      1,
    );
    state.viewportReports.length = 0;

    // The window going behind, in the browser's order: the element's
    // focusout, then the window's own blur. The element keeps its role.
    button.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
    window.dispatchEvent(new window.Event("blur"));
    expect(document.activeElement).toBe(button);
    // Coming back: the window's focus, then focusin on that same element.
    window.dispatchEvent(new window.Event("focus"));
    button.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
    expect(state.viewportReports.filter((input) => input.claim)).toEqual([]);

    // The renderer moving focus to another element on the way back is not a
    // person either.
    const field = document.createElement("input");
    tile.append(field);
    field.focus();
    expect(state.viewportReports.filter((input) => input.claim)).toEqual([]);

    window.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    const next = document.createElement("input");
    tile.append(next);
    next.focus();
    expect(state.viewportReports.filter((input) => input.claim)).toHaveLength(
      1,
    );
  });

  it("ignores native focus reported for a different tile", () => {
    renderTile(createRecordingBinding());
    requestPrimaryFocus({ kind: "composer", surfaceId: "chat-a" });

    act(() => {
      state.bridge?.emitTileFocusedForTile({
        viewTabId: "view-9",
        paneId: "pane-9",
        tileInstanceId: "tile-9",
        pageSessionId: "browser-session:other-session:other-tab",
      });
    });

    expect(state.onNativeTileFocused).not.toHaveBeenCalled();
    expect(
      hasPrimaryFocusIntent(
        (target) => target.kind === "composer" && target.surfaceId === "chat-a",
      ),
    ).toBe(true);
  });

  it("detaches the native surface when the tile becomes hidden", async () => {
    const detach = vi.fn(() => Promise.resolve());
    const lease: ElectronTabSurfaceLease = { detach };
    const bindSurface = vi.fn(() => Promise.resolve(lease));
    const binding = createBinding(bindSurface);
    const view = renderTile(binding);
    await waitFor(() => {
      expect(bindSurface).toHaveBeenCalledOnce();
    });

    state.visible = false;
    view.rerender(surfaceElement(NODE, binding));
    await waitFor(() => {
      expect(detach).toHaveBeenCalledOnce();
    });
  });

  it("shows its page's prompt only while the tile is on screen", async () => {
    const bridge = mountGuestForTile();
    const stopPrompts = startPagePrompts(bridge);
    const binding = createRecordingBinding();
    const view = renderTile(binding);
    const show = (visible: boolean): void => {
      state.visible = visible;
      view.rerender(surfaceElement(NODE, binding));
    };
    expect(await waitForGuestState("presented")).toBe("presented");

    act(() => {
      bridge.emitPagePromptChange({
        kind: "opened",
        registrationId: "registration-1",
        promptId: "prompt-1",
        message: "Your name?",
        defaultValue: "",
      });
    });
    expect(screen.queryByText("Your name?")).not.toBeNull();

    show(false);
    expect(screen.queryByText("Your name?")).toBeNull();
    show(true);
    expect(screen.queryByText("Your name?")).not.toBeNull();
    view.unmount();
    stopPrompts();
  });

  it("draws a certificate warning over its page, not under it", async () => {
    const bridge = state.bridge;
    if (bridge === null) throw new Error("bridge missing");
    mountGuestForTile();
    state.certificateError = certificateErrorFixture();
    renderTile(createRecordingBinding());
    expect(await waitForGuestState("presented")).toBe("presented");
    act(() => {
      bridge.emitStatus(
        tabStatus("dead", BROWSER_VIEW_CERTIFICATE_ERROR_REASON, 1),
      );
    });

    const proceed = screen.getByRole("button", {
      name: "Proceed for this origin",
    });
    expect(browserGuestOverlay("registration-1")?.contains(proceed)).toBe(true);
  });

  it("shows a certificate error as its card alone, with no dead-tab surface over it", async () => {
    const bridge = state.bridge;
    if (bridge === null) throw new Error("bridge missing");
    mountGuestForTile();
    state.certificateError = certificateErrorFixture();
    renderTile(createRecordingBinding());
    expect(await waitForGuestState("presented")).toBe("presented");

    // Main reports the tab `dead` for the same error it sends the card for.
    act(() => {
      bridge.emitStatus(
        tabStatus("dead", BROWSER_VIEW_CERTIFICATE_ERROR_REASON, 1),
      );
    });

    expect(
      screen.getByRole("button", { name: "Proceed for this origin" }),
    ).toBeTruthy();
    expect(screen.queryByText("Browser tab unavailable")).toBeNull();
    // The tile's own overlay is not drawn and leaves the pointer to the card.
    const layer = screen.getByText("Loading").closest("[aria-hidden]");
    expect(layer?.getAttribute("aria-hidden")).toBe("true");
    expect(layer?.classList.contains("opacity-0")).toBe(true);
    expect(layer?.classList.contains("pointer-events-none")).toBe(true);
  });

  it("drops a certificate card once the tab moves on without the tile, so a later crash shows", async () => {
    const bridge = state.bridge;
    if (bridge === null) throw new Error("bridge missing");
    mountGuestForTile();
    // The card stays set in the chrome: only the tile's own controls clear it.
    state.certificateError = certificateErrorFixture();
    renderTile(createRecordingBinding());
    expect(await waitForGuestState("presented")).toBe("presented");
    act(() => {
      bridge.emitStatus(
        tabStatus("dead", BROWSER_VIEW_CERTIFICATE_ERROR_REASON, 1),
      );
    });
    expect(
      screen.queryByRole("button", { name: "Proceed for this origin" }),
    ).not.toBeNull();

    // An agent drives the tab elsewhere: a load, then a committed page.
    act(() => {
      bridge.emitStatus(tabStatus("loading", null, 2));
    });
    act(() => {
      bridge.emitStatus(tabStatus("ready", null, 2));
    });
    expect(
      screen.queryByRole("button", { name: "Proceed for this origin" }),
    ).toBeNull();

    act(() => {
      bridge.emitStatus(tabStatus("dead", "native guest crashed", 2));
    });
    expect(screen.getByText("Browser tab unavailable")).toBeTruthy();
    expect(screen.getByText("native guest crashed")).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "Proceed for this origin" }),
    ).toBeNull();
  });

  it("re-attaches when a hidden tile comes back", async () => {
    const binding = createRecordingBinding();
    const view = renderTile(binding);
    await waitFor(() => {
      expect(state.events).toEqual(["bind"]);
    });

    const show = (visible: boolean): void => {
      state.visible = visible;
      view.rerender(surfaceElement(NODE, binding));
    };

    show(false);
    await waitFor(() => {
      expect(state.events).toEqual(["bind", "detach"]);
    });

    show(true);
    await waitFor(() => {
      expect(state.events).toEqual(["bind", "detach", "bind"]);
    });
  });

  it("shows an attach failure without creating or releasing another tab", async () => {
    mountGuestForTile();
    renderTile(
      createBinding(() => Promise.reject(new Error("surface attach rejected"))),
    );

    expect(await screen.findByText("Browser tab unavailable")).toBeTruthy();
    expect(screen.getByText("surface attach rejected")).toBeTruthy();
    const wrapper = queryTileGuestWrapper();
    expect(wrapper.getAttribute("data-browser-guest-state")).toBe("retained");
    expect(wrapper.getAttribute("data-browser-guest-state")).not.toBe(
      "presented",
    );
    expect(wrapper.style.pointerEvents).toBe("none");
    expect(wrapper.inert).toBe(true);
  });

  it.each<[string, boolean | undefined, NestedFocusProvenance]>([
    ["openerHadUserGesture: true", true, "user"],
    ["openerHadUserGesture: false", false, "automatic"],
    // The important case: an older main process sends no field at all, and
    // its absence must never be read as a person having clicked.
    [
      "openerHadUserGesture absent (older main process)",
      undefined,
      "automatic",
    ],
  ])(
    "forwards an in-page popup open request to onOpenLinkInNewTile with %s",
    async (_label, openerHadUserGesture, expectedProvenance) => {
      const bridge = state.bridge;
      if (bridge === null) throw new Error("bridge missing");
      renderTile(
        createBinding(() =>
          Promise.resolve({ detach: () => Promise.resolve() }),
        ),
      );

      act(() => {
        bridge.emitOpenTileRequest({
          viewTabId: "view-1",
          paneId: "pane-1",
          tileInstanceId: "tile-1",
          pageSessionId: "browser-session:session-1:tab-1",
          url: "https://popup.example/",
          disposition: "background",
          ...(openerHadUserGesture === undefined
            ? {}
            : { openerHadUserGesture }),
        });
      });

      await waitFor(() => {
        expect(state.onOpenLinkInNewTile).toHaveBeenCalledExactlyOnceWith(
          "https://popup.example/",
          "background",
          expectedProvenance,
        );
      });
    },
  );

  it("accepts status only for the exact host, session, and tab", async () => {
    const bridge = state.bridge;
    if (bridge === null) throw new Error("bridge missing");
    renderTile(
      createBinding(() =>
        Promise.resolve({
          update: () => Promise.resolve(),
          detach: () => Promise.resolve(),
        }),
      ),
    );
    await waitFor(() => {
      expect(state.chromeInputs.at(-1)?.surfaceServices).toBe(bridge);
    });

    act(() => {
      bridge.emitStatus({
        hostId: "host-1",
        sessionId: "session-1",
        tabId: "foreign-tab",
        registrationId: "registration-1",
        url: "https://foreign.example/",
        title: null,
        status: "dead",
        reason: "foreign failure",
        canGoBack: false,
        canGoForward: false,
        zoomPercent: 100,
        navigationAttempt: 0,
      });
    });
    expect(screen.queryByText("foreign failure")).toBeNull();

    act(() => {
      bridge.emitStatus({
        hostId: "host-1",
        sessionId: "session-1",
        tabId: "tab-1",
        registrationId: "registration-1",
        url: "https://example.com/",
        title: null,
        status: "dead",
        reason: "native guest crashed",
        canGoBack: false,
        canGoForward: false,
        zoomPercent: 100,
        navigationAttempt: 0,
      });
    });
    expect(screen.getByText("native guest crashed")).toBeTruthy();
  });

  it("counts a navigation end on the first ready or dead of a newer attempt", async () => {
    function endedCount(): number {
      const count = state.chromeInputs.at(-1)?.navigationsEnded;
      if (typeof count !== "number") {
        throw new Error("expected navigationsEnded on the chrome input");
      }
      return count;
    }
    const bridge = state.bridge;
    if (bridge === null) throw new Error("bridge missing");
    renderTile(
      createBinding(() => Promise.resolve({ detach: () => Promise.resolve() })),
    );
    await waitFor(() => {
      expect(state.chromeInputs.at(-1)?.surfaceServices).toBe(bridge);
    });
    expect(endedCount()).toBe(0);

    const emit = (
      status: "loading" | "ready" | "dead",
      navigationAttempt: number,
      url: string,
    ): void => {
      act(() => {
        bridge.emitStatus({
          hostId: "host-1",
          sessionId: "session-1",
          tabId: "tab-1",
          registrationId: "registration-1",
          url,
          title: null,
          status,
          reason: null,
          canGoBack: false,
          canGoForward: false,
          zoomPercent: 100,
          navigationAttempt,
        });
      });
    };

    // Loading is the attempt starting, not ending.
    emit("loading", 0, "https://wanted.example/");
    expect(endedCount()).toBe(0);

    const latch = state.latchAttemptedUrl;
    if (latch === null) throw new Error("latch callback missing");
    act(() => {
      latch("https://wanted.example/");
    });
    // Echo-less ready for a different page is a stale settle. It is ignored.
    emit("ready", 0, "https://other.example/");
    expect(endedCount()).toBe(0);

    emit("loading", 0, "https://wanted.example/");
    expect(endedCount()).toBe(0);
    // The latched attempt's own ready is its end.
    emit("ready", 0, "https://wanted.example/");
    expect(endedCount()).toBe(1);
    // The same attempt settling again is not another end.
    emit("ready", 0, "https://wanted.example/");
    expect(endedCount()).toBe(1);

    emit("loading", 1, "https://landed.example/");
    expect(endedCount()).toBe(1);
    emit("ready", 1, "https://landed.example/");
    expect(endedCount()).toBe(2);
    emit("dead", 2, "https://dead.example/");
    expect(endedCount()).toBe(3);
  });

  it.each<[string, string | null, string]>([
    ["named computer", "Studio Mac", "Studio Mac"],
    ["missing name", null, "the host"],
    ["blank name", "   ", "the host"],
    ["id-valued name", "host-1", "the host"],
  ])(
    "keeps the Host details tooltip readable for a %s",
    async (_state, hostLabel, expected) => {
      state.hostLabel = hostLabel;
      mountGuestForTile();
      const bridge = state.bridge;
      if (bridge === null) throw new Error("bridge missing");
      renderTile(
        createBinding(() =>
          Promise.resolve({ detach: () => Promise.resolve() }),
        ),
      );
      await waitFor(() => expect(state.chromeInputs.length).toBeGreaterThan(0));

      act(() => {
        bridge.emitStatus({
          hostId: "host-1",
          sessionId: "session-1",
          tabId: "tab-1",
          registrationId: "registration-1",
          url: "https://example.com/",
          title: null,
          status: "dead",
          reason: "native guest crashed",
          canGoBack: false,
          canGoForward: false,
          zoomPercent: 100,
          navigationAttempt: 0,
        });
      });

      const tooltip = tooltipTextNear(
        screen.getByRole("button", { name: "Host details" }),
      );
      expect(tooltip).toContain(expected);
      expect(tooltip).not.toContain("host-1");
    },
  );

  it("hands the keyboard from the address to the page once its slow attach is ready, and not before", async () => {
    mountGuestForTile();
    const webview = mountedGuestWebview();
    let attach: (lease: ElectronTabSurfaceLease) => void = () => undefined;
    renderTile(
      createBinding(
        () =>
          new Promise<ElectronTabSurfaceLease>((resolve) => {
            attach = resolve;
          }),
      ),
    );
    const address = submitFromAddress();
    try {
      expect(document.activeElement).toBe(address);

      attach({ detach: () => Promise.resolve() });

      expect(await waitForGuestState("presented")).toBe("presented");
      expect(document.activeElement).toBe(webview);
    } finally {
      address.remove();
    }
  });

  it("leaves the keyboard in the address when the page's attach fails", async () => {
    mountGuestForTile();
    mountedGuestWebview();
    renderTile(
      createBinding(() => Promise.reject(new Error("surface attach rejected"))),
    );
    const address = submitFromAddress();
    try {
      expect(await screen.findByText("surface attach rejected")).toBeTruthy();

      expect(queryTileGuestWrapper().dataset.browserGuestState).toBe(
        "retained",
      );
      expect(document.activeElement).toBe(address);
    } finally {
      address.remove();
    }
  });

  it("keeps focus in the address after a failed attach succeeds on reattach", async () => {
    mountGuestForTile();
    mountedGuestWebview();
    const bindSurface = vi
      .fn<ElectronTabBinding["bindSurface"]>()
      .mockRejectedValueOnce(new Error("surface attach rejected"))
      .mockResolvedValueOnce({ detach: () => Promise.resolve() });
    const binding = createBinding(bindSurface);
    const view = renderTile(binding);
    const address = submitFromAddress();
    try {
      expect(await screen.findByText("surface attach rejected")).toBeTruthy();
      expect(document.activeElement).toBe(address);

      state.visible = false;
      view.rerender(surfaceElement(NODE, binding));
      state.visible = true;
      view.rerender(surfaceElement(NODE, binding));

      expect(await waitForGuestState("presented")).toBe("presented");
      expect(bindSurface).toHaveBeenCalledTimes(2);
      expect(document.activeElement).toBe(address);
    } finally {
      address.remove();
    }
  });

  it("keeps a new address submission focused after the attach error has settled", async () => {
    mountGuestForTile();
    mountedGuestWebview();
    const bindSurface = vi
      .fn<ElectronTabBinding["bindSurface"]>()
      .mockRejectedValueOnce(new Error("surface attach rejected"))
      .mockResolvedValueOnce({ detach: () => Promise.resolve() });
    const binding = createBinding(bindSurface);
    const view = renderTile(binding);
    expect(await screen.findByText("surface attach rejected")).toBeTruthy();
    const address = submitFromAddress();
    try {
      expect(document.activeElement).toBe(address);
      expect(queryTileGuestWrapper().dataset.browserGuestState).toBe(
        "retained",
      );

      state.visible = false;
      view.rerender(surfaceElement(NODE, binding));
      state.visible = true;
      view.rerender(surfaceElement(NODE, binding));
      expect(await waitForGuestState("presented")).toBe("presented");
      expect(document.activeElement).toBe(address);
    } finally {
      address.remove();
    }
  });

  it("does not let a stale attach rejection cancel a newer address handoff", async () => {
    mountGuestForTile();
    const webview = mountedGuestWebview();
    let rejectFirst: (error: Error) => void = () => undefined;
    let resolveSecond: (lease: ElectronTabSurfaceLease) => void = () =>
      undefined;
    const bindSurface = vi
      .fn<ElectronTabBinding["bindSurface"]>()
      .mockImplementationOnce(
        () =>
          new Promise<ElectronTabSurfaceLease>((_resolve, reject) => {
            rejectFirst = reject;
          }),
      )
      .mockImplementationOnce(
        () =>
          new Promise<ElectronTabSurfaceLease>((resolve) => {
            resolveSecond = resolve;
          }),
      );
    const binding = createBinding(bindSurface);
    const view = renderTile(binding);
    const address = submitFromAddress();
    try {
      state.visible = false;
      view.rerender(surfaceElement(NODE, binding));
      state.visible = true;
      view.rerender(surfaceElement(NODE, binding));
      await waitFor(() => expect(bindSurface).toHaveBeenCalledTimes(2));
      const newerAddress = submitFromAddress();
      act(() => rejectFirst(new Error("stale attach rejected")));
      expect(document.activeElement).toBe(newerAddress);

      act(() => resolveSecond({ detach: () => Promise.resolve() }));
      expect(await waitForGuestState("presented")).toBe("presented");
      expect(document.activeElement).toBe(webview);
      newerAddress.remove();
    } finally {
      address.remove();
    }
  });

  it("keeps focus after navigation acceptance follows attach failure, then hands off on a new accepted navigation", async () => {
    state.realChrome = true;
    mountGuestForTile();
    const webview = mountedGuestWebview();
    const settlements: Array<() => void> = [];
    const control = vi.fn(
      () => new Promise<void>((resolve) => settlements.push(resolve)),
    );
    let bindAttempt = 0;
    const binding = createBinding(() => {
      bindAttempt += 1;
      return bindAttempt === 1
        ? Promise.reject(new Error("surface attach rejected"))
        : Promise.resolve({ detach: () => Promise.resolve() });
    });
    const augmentedBinding = { ...binding, control };
    const view = renderTile(augmentedBinding);
    try {
      const address = screen.getByRole("textbox", { name: "Browser address" });
      if (!(address instanceof HTMLInputElement))
        throw new Error("no address field");
      address.focus();
      fireEvent.change(address, {
        target: { value: "https://first.example/" },
      });
      submitAddressField(address);
      expect(control).toHaveBeenCalledOnce();

      expect(await screen.findByText("surface attach rejected")).toBeTruthy();
      await waitFor(() => expect(bindAttempt).toBe(1));
      expect(document.activeElement).toBe(address);

      state.visible = false;
      view.rerender(surfaceElement(NODE, augmentedBinding));
      state.visible = true;
      view.rerender(surfaceElement(NODE, augmentedBinding));
      await waitFor(() => expect(bindAttempt).toBe(2));

      expect(await waitForGuestState("presented")).toBe("presented");
      const oldSettlement = requiredDeferred(settlements, 0);
      const oldAcceptance = requiredDeferred(state.acceptancePromises, 0);
      await act(async () => {
        oldSettlement();
        await oldAcceptance;
      });
      await waitFor(() => expect(document.activeElement).toBe(address));

      fireEvent.change(address, {
        target: { value: "https://second.example/" },
      });
      submitAddressField(address);
      expect(control).toHaveBeenCalledTimes(2);
      const newSettlement = requiredDeferred(settlements, 1);
      const newAcceptance = requiredDeferred(state.acceptancePromises, 1);
      await act(async () => {
        newSettlement();
        await newAcceptance;
      });
      expect(await waitForGuestState("presented")).toBe("presented");
      await waitFor(() => expect(document.activeElement).toBe(webview));
    } finally {
      state.realChrome = false;
    }
  });

  it("lets only the newest accepted address submission hand focus to the page", async () => {
    state.realChrome = true;
    mountGuestForTile();
    const webview = mountedGuestWebview();
    const settlers: Array<() => void> = [];
    const control = vi.fn(
      () => new Promise<void>((resolve) => settlers.push(resolve)),
    );
    const binding = {
      ...createBinding(() =>
        Promise.resolve({ detach: () => Promise.resolve() }),
      ),
      control,
    };
    renderTile(binding);
    try {
      const address = screen.getByRole("textbox", { name: "Browser address" });
      if (!(address instanceof HTMLInputElement))
        throw new Error("no address field");
      address.focus();
      fireEvent.change(address, {
        target: { value: "https://first.example/" },
      });
      submitAddressField(address);
      fireEvent.change(address, {
        target: { value: "https://second.example/" },
      });
      submitAddressField(address);
      expect(control).toHaveBeenCalledTimes(2);

      const firstSettlement = requiredDeferred(settlers, 0);
      const firstAcceptance = requiredDeferred(state.acceptancePromises, 0);
      await act(async () => {
        firstSettlement();
        await firstAcceptance;
      });
      expect(document.activeElement).toBe(address);

      const secondSettlement = requiredDeferred(settlers, 1);
      const secondAcceptance = requiredDeferred(state.acceptancePromises, 1);
      await act(async () => {
        secondSettlement();
        await secondAcceptance;
      });
      expect(await waitForGuestState("presented")).toBe("presented");
      expect(document.activeElement).toBe(webview);
    } finally {
      state.realChrome = false;
    }
  });

  it("keeps focus in the address when the person leaves and returns before acceptance", async () => {
    state.realChrome = true;
    mountGuestForTile();
    mountedGuestWebview();
    const settlers: Array<() => void> = [];
    const control = vi.fn(
      () => new Promise<void>((resolve) => settlers.push(resolve)),
    );
    const binding = {
      ...createBinding(() =>
        Promise.resolve({ detach: () => Promise.resolve() }),
      ),
      control,
    };
    const notes = document.createElement("input");
    document.body.append(notes);
    renderTile(binding);
    try {
      const address = screen.getByRole("textbox", { name: "Browser address" });
      if (!(address instanceof HTMLInputElement))
        throw new Error("no address field");
      address.focus();
      fireEvent.change(address, { target: { value: "https://example.org/" } });
      submitAddressField(address);
      const settlement = requiredDeferred(settlers, 0);
      const acceptance = requiredDeferred(state.acceptancePromises, 0);

      notes.focus();
      address.focus();
      await act(async () => {
        settlement();
        await acceptance;
      });

      expect(document.activeElement).toBe(address);
    } finally {
      notes.remove();
      state.realChrome = false;
    }
  });

  it("hands focus to the page after window deactivation blurs the active address and the guest appears", async () => {
    state.realChrome = true;
    mountGuestForTile();
    const webview = mountedGuestWebview();
    const settlers: Array<() => void> = [];
    let attach: (lease: ElectronTabSurfaceLease) => void = () => undefined;
    const binding = {
      ...createBinding(
        () =>
          new Promise<ElectronTabSurfaceLease>((resolve) => {
            attach = resolve;
          }),
      ),
      control: vi.fn(
        () => new Promise<void>((resolve) => settlers.push(resolve)),
      ),
    };
    renderTile(binding);
    try {
      const address = screen.getByRole("textbox", { name: "Browser address" });
      if (!(address instanceof HTMLInputElement))
        throw new Error("no address field");
      address.focus();
      fireEvent.change(address, {
        target: { value: "https://window.example/" },
      });
      submitAddressField(address);
      const settlement = requiredDeferred(settlers, 0);
      const acceptance = requiredDeferred(state.acceptancePromises, 0);

      address.dispatchEvent(new FocusEvent("blur"));
      window.dispatchEvent(new FocusEvent("blur"));
      expect(document.activeElement).toBe(address);

      await act(async () => {
        settlement();
        await acceptance;
      });
      act(() => attach({ detach: () => Promise.resolve() }));
      expect(await waitForGuestState("presented")).toBe("presented");
      await waitFor(() => expect(document.activeElement).toBe(webview));
    } finally {
      state.realChrome = false;
    }
  });
});

/**
 * Browser-scoped reserved chords. Main claims these from the focused guest and
 * names the command; the app renderer's own keybindings are NOT involved -
 * that half is pinned in `browser-view-chords.test.ts`, which proves a
 * browser-scoped chord is never replayed as a keystroke.
 */
describe("ElectronTabSurface browser-scoped chords", () => {
  beforeEach(() => {
    state.visible = true;
    state.bridge = new TestBridge();
    state.chromeInputs = [];
    state.sessions = liveSessions();
    vi.clearAllMocks();
  });

  afterEach(() => {
    cleanup();
    stopGuestHost?.();
    stopGuestHost = null;
  });

  it("closes THIS tile's browser tab on Cmd+W, then retires the tile", async () => {
    renderTile(
      createBinding(
        vi.fn(() => Promise.resolve({ detach: () => Promise.resolve() })),
      ),
    );
    const bridge = state.bridge;
    expect(bridge).not.toBeNull();

    act(() => bridge?.emitTileCommand("closeTab"));

    expect(state.closeTab).toHaveBeenCalledExactlyOnceWith(
      "session-1",
      "tab-1",
    );
    await waitFor(() => {
      expect(state.closeCanvasTile).toHaveBeenCalledOnce();
    });
  });

  // The Start Page shape. Its panel close is a whole sequence - host close,
  // store removal, tombstone, neighbour promotion - so a tile that ALSO sent
  // the close would issue two for one gesture, the second racing a tab the host
  // has already removed and surfacing its refusal as a toast nobody earned.
  it("asks the host surface to close on Cmd+W under a landing placement, and sends nothing itself", async () => {
    renderWithQueryClient(
      <ElectronTabSurface
        node={NODE}
        binding={createBinding(
          vi.fn(() => Promise.resolve({ detach: () => Promise.resolve() })),
        )}
        placement={{ kind: "landing", landingPageId: "landing-1" }}
        visible={state.visible}
        pageSessionId={PAGE_SESSION_ID}
        onRequestClose={state.closeCanvasTile}
        persistViewportPreset={state.persistViewportPreset}
        onOpenLinkInNewTile={state.onOpenLinkInNewTile}
        onRequestNewTab={null}
        onConvertToPip={() => undefined}
        onNativeTileFocused={null}
      />,
    );
    const bridge = state.bridge;
    expect(bridge).not.toBeNull();

    act(() =>
      bridge?.emitTileCommandForTile(
        { viewTabId: "landing-1", paneId: "landing-panel" },
        "closeTab",
      ),
    );

    await waitFor(() => {
      expect(state.closeCanvasTile).toHaveBeenCalledOnce();
    });
    // The canvas arm above still sends it; this one must not, or one Cmd+W is
    // two closes.
    expect(state.closeTab).not.toHaveBeenCalled();
  });

  it("forwards Cmd+T to onOpenLinkInNewTile as a foreground open of the default URL", () => {
    renderTile(
      createBinding(
        vi.fn(() => Promise.resolve({ detach: () => Promise.resolve() })),
      ),
    );

    act(() => state.bridge?.emitTileCommand("newTab"));

    expect(state.onOpenLinkInNewTile).toHaveBeenCalledExactlyOnceWith(
      "about:blank",
      "foreground",
      "user",
    );
    expect(state.closeTab).not.toHaveBeenCalled();
  });

  it("still reaches onOpenLinkInNewTile for Cmd+T when onRequestNewTab is null, exactly as the canvas adapter passes it", () => {
    renderTile(
      createBinding(
        vi.fn(() => Promise.resolve({ detach: () => Promise.resolve() })),
      ),
    );

    act(() => state.bridge?.emitTileCommand("newTab"));

    expect(state.onOpenLinkInNewTile).toHaveBeenCalledExactlyOnceWith(
      "about:blank",
      "foreground",
      "user",
    );
  });

  it("calls a non-null onRequestNewTab for Cmd+T instead of onOpenLinkInNewTile", () => {
    const onRequestNewTab = vi.fn<() => void>();
    renderWithQueryClient(
      <ElectronTabSurface
        node={NODE}
        binding={createBinding(
          vi.fn(() => Promise.resolve({ detach: () => Promise.resolve() })),
        )}
        placement={PLACEMENT}
        visible={state.visible}
        pageSessionId={PAGE_SESSION_ID}
        onRequestClose={state.closeCanvasTile}
        persistViewportPreset={state.persistViewportPreset}
        onOpenLinkInNewTile={state.onOpenLinkInNewTile}
        onRequestNewTab={onRequestNewTab}
        onConvertToPip={() => undefined}
        onNativeTileFocused={null}
      />,
    );

    act(() => state.bridge?.emitTileCommand("newTab"));

    expect(onRequestNewTab).toHaveBeenCalledOnce();
    expect(state.onOpenLinkInNewTile).not.toHaveBeenCalled();
  });

  it("asks the address field for the caret on Cmd+L", () => {
    renderTile(
      createBinding(
        vi.fn(() => Promise.resolve({ detach: () => Promise.resolve() })),
      ),
    );

    act(() => state.bridge?.emitTileCommand("focusAddressBar"));

    // What `focusAddress` actually does to the DOM is pinned in
    // `use-address-draft.test.ts`, which owns the field.
    expect(state.focusAddress).toHaveBeenCalledOnce();
  });
});

/**
 * A `loading` that neither settles nor reports further progress within
 * `NAVIGATION_STALL_TIMEOUT_MS` resolves to the terminal stalled/Retry
 * surface. Each fresh `loading` status rearms the clock; a `ready`/`dead`
 * status clears the stalled state outright. The stalled surface itself is
 * reserved for a tab with no committed document - a stall on a page that
 * has already painted stays quietly invisible instead of covering it.
 */
describe("ElectronTabSurface navigation stall", () => {
  function loadingStatus(): NativeStatusChange {
    return {
      hostId: "host-1",
      sessionId: "session-1",
      tabId: "tab-1",
      registrationId: "registration-1",
      url: "https://example.com/",
      title: null,
      status: "loading",
      reason: null,
      canGoBack: false,
      canGoForward: false,
      zoomPercent: 100,
      navigationAttempt: 0,
    };
  }

  function readyStatus(): NativeStatusChange {
    return { ...loadingStatus(), status: "ready" };
  }

  beforeEach(() => {
    state.visible = true;
    state.bridge = new TestBridge();
    state.chromeInputs = [];
    state.sessions = liveSessions();
    vi.clearAllMocks();
    vi.useFakeTimers();
  });

  afterEach(async () => {
    // Let any pending microtasks (e.g. the surface attach promise) settle
    // under fake timers before tearing the timers down.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    cleanup();
    stopGuestHost?.();
    stopGuestHost = null;
    vi.useRealTimers();
  });

  it("shows the spinner while loading, then the stalled Retry surface once the stall timeout elapses", async () => {
    renderTile(
      createBinding(() => Promise.resolve({ detach: () => Promise.resolve() })),
    );
    await act(() => Promise.resolve());

    expect(screen.getByText("Loading")).toBeTruthy();
    expect(screen.queryByText("This page did not load")).toBeNull();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_000);
    });

    expect(screen.getByText("This page did not load")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
  });

  it("does not rearm the stall clock on a repeat loading report for the same attempt", async () => {
    const bridge = state.bridge;
    if (bridge === null) throw new Error("bridge missing");
    renderTile(
      createBinding(() => Promise.resolve({ detach: () => Promise.resolve() })),
    );
    await act(() => Promise.resolve());

    // 20s in, the desktop re-reports `loading` for the SAME navigationAttempt
    // (a title/zoom refresh mid-navigation, not progress) - this must NOT
    // push the 30s deadline out.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(20_000);
    });
    act(() => {
      bridge.emitStatus(loadingStatus());
    });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });
    expect(screen.getByText("This page did not load")).toBeTruthy();
  });

  it("rearms the stall clock on a loading report for a new attempt", async () => {
    const bridge = state.bridge;
    if (bridge === null) throw new Error("bridge missing");
    renderTile(
      createBinding(() => Promise.resolve({ detach: () => Promise.resolve() })),
    );
    await act(() => Promise.resolve());

    // 20s in, a genuinely NEW navigation attempt arrives - this must push the
    // deadline out rather than let the original 30s window expire.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(20_000);
    });
    act(() => {
      bridge.emitStatus({ ...loadingStatus(), navigationAttempt: 1 });
    });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(20_000);
    });
    expect(screen.queryByText("This page did not load")).toBeNull();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });
    expect(screen.getByText("This page did not load")).toBeTruthy();
  });

  it("clears the stalled surface once the status settles to ready", async () => {
    const bridge = state.bridge;
    if (bridge === null) throw new Error("bridge missing");
    renderTile(
      createBinding(() => Promise.resolve({ detach: () => Promise.resolve() })),
    );
    await act(() => Promise.resolve());

    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_000);
    });
    expect(screen.getByText("This page did not load")).toBeTruthy();

    act(() => {
      bridge.emitStatus(readyStatus());
    });

    expect(screen.queryByText("This page did not load")).toBeNull();
  });

  it("Retry re-drives navigation to the tile's node url", async () => {
    renderTile(
      createBinding(() => Promise.resolve({ detach: () => Promise.resolve() })),
    );
    await act(() => Promise.resolve());

    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_000);
    });
    const retryButton = screen.getByRole("button", { name: "Retry" });

    act(() => {
      retryButton.click();
    });

    expect(state.navigateToUrl).toHaveBeenCalledExactlyOnceWith(NODE.url);
  });

  it("clears the stalled surface immediately on Retry, before any status echoes back", async () => {
    renderTile(
      createBinding(() => Promise.resolve({ detach: () => Promise.resolve() })),
    );
    await act(() => Promise.resolve());

    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_000);
    });
    expect(screen.getByText("This page did not load")).toBeTruthy();
    const retryButton = screen.getByRole("button", { name: "Retry" });

    // The click alone - no `navigateToUrl` follow-up, no timer advance, no
    // status echo - must clear the stalled surface synchronously.
    act(() => {
      retryButton.click();
    });

    expect(screen.queryByText("This page did not load")).toBeNull();
  });

  it("keeps a committed page clean when a later navigation stalls", async () => {
    const bridge = state.bridge;
    if (bridge === null) throw new Error("bridge missing");
    renderTile(
      createBinding(() => Promise.resolve({ detach: () => Promise.resolve() })),
    );
    await act(() => Promise.resolve());

    act(() => {
      bridge.emitStatus(readyStatus());
    });
    act(() => {
      bridge.emitStatus({ ...loadingStatus(), navigationAttempt: 1 });
    });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_000);
    });

    // The stalled surface's own status panel stays mounted underneath (as
    // the loader panel does elsewhere in this file) - what must actually be
    // false is whether the overlay ancestor PAINTS it over the live page.
    const banner = screen.getByText("This page did not load");
    const overlay = banner.closest('[class*="opacity-"]');
    if (!(overlay instanceof HTMLElement)) {
      throw new Error("expected loader overlay ancestor");
    }
    expect(overlay.getAttribute("aria-hidden")).toBe("true");
    expect(overlay.className).toContain("opacity-0");
  });
});

/**
 * The honest loader's stale-settle guard must not pin `status` at `loading`
 * forever after an echo-less settle. A back/forward history nav or a session
 * reconnect re-attach settles straight to `ready` with no preceding `loading`
 * echo, so `echoSeen` never flips; a settle whose URL matches the latch is
 * that attempt completing, not a stale settle, and clears the latch.
 */
describe("ElectronTabSurface echo-less settle", () => {
  function statusChange(
    url: string,
    status: "loading" | "ready" | "dead",
  ): NativeStatusChange {
    return {
      hostId: "host-1",
      sessionId: "session-1",
      tabId: "tab-1",
      registrationId: "registration-1",
      url,
      title: null,
      status,
      reason: null,
      canGoBack: false,
      canGoForward: false,
      zoomPercent: 100,
      navigationAttempt: 0,
    };
  }

  beforeEach(() => {
    state.visible = true;
    state.bridge = new TestBridge();
    state.chromeInputs = [];
    state.latchAttemptedUrl = null;
    state.sessions = liveSessions();
    vi.clearAllMocks();
    vi.useFakeTimers();
  });

  afterEach(async () => {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    cleanup();
    stopGuestHost?.();
    stopGuestHost = null;
    vi.useRealTimers();
  });

  function latch(url: string): void {
    if (state.latchAttemptedUrl === null) {
      throw new Error("latch callback missing");
    }
    state.latchAttemptedUrl(url);
  }

  // The loader panel stays mounted at `opacity-0` when hidden, so its
  // painted-ness is the overlay ancestor's opacity class, not the text's
  // presence in the DOM.
  function loaderOverlayClassName(): string {
    const banner = screen.getByText("Loading");
    const overlay = banner.closest('[class*="opacity-"]');
    if (!(overlay instanceof HTMLElement)) {
      throw new Error("expected loader overlay ancestor");
    }
    return overlay.className;
  }

  it("accepts an echo-less ready for the latched url and never stalls", async () => {
    const bridge = state.bridge;
    if (bridge === null) throw new Error("bridge missing");
    renderTile(
      createBinding(() => Promise.resolve({ detach: () => Promise.resolve() })),
    );
    await act(() => Promise.resolve());
    expect(loaderOverlayClassName()).toContain("opacity-100");

    // Back/forward (or reconnect) latches the destination, then the page
    // settles straight to ready with no `loading` echo.
    act(() => {
      latch("https://example.com/");
      bridge.emitStatus(statusChange("https://example.com/", "ready"));
    });

    expect(loaderOverlayClassName()).toContain("opacity-0");

    // Latch cleared: the stall clock is moot now that status is ready.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_000);
    });
    expect(screen.queryByText("This page did not load")).toBeNull();
  });

  it("forgets a pre-echo latch when the binding registration changes", async () => {
    const bridge = state.bridge;
    if (bridge === null) throw new Error("bridge missing");
    const binding = createBinding(() =>
      Promise.resolve({ detach: () => Promise.resolve() }),
    );
    const view = renderTile(binding);
    await act(() => Promise.resolve());

    // An address submit against the OLD guest that never echoed.
    act(() => {
      latch("https://example.com/page-b");
    });
    // The directory replaced the binding: a fresh guest whose first report
    // is a ready for some other page. Without the reset, the stale latch
    // would drop it as a pre-echo settle and hold the tile at loading.
    await act(async () => {
      view.rerender(
        surfaceElement(NODE, { ...binding, registrationId: "registration-2" }),
      );
      await Promise.resolve();
    });
    act(() => {
      bridge.emitStatus({
        ...statusChange("https://other.example/", "ready"),
        registrationId: "registration-2",
      });
    });

    expect(loaderOverlayClassName()).toContain("opacity-0");
  });

  it("still drops an echo-less ready for a different url (newest submit wins)", async () => {
    const bridge = state.bridge;
    if (bridge === null) throw new Error("bridge missing");
    renderTile(
      createBinding(() => Promise.resolve({ detach: () => Promise.resolve() })),
    );
    await act(() => Promise.resolve());

    act(() => {
      latch("https://example.com/page-b");
      bridge.emitStatus(statusChange("https://other.example/", "ready"));
    });

    // Dropped as a stale pre-echo settle: overlay stays painted, latch kept.
    expect(loaderOverlayClassName()).toContain("opacity-100");
  });

  it("clears the latch on the normal echo path (loading echo then ready)", async () => {
    const bridge = state.bridge;
    if (bridge === null) throw new Error("bridge missing");
    renderTile(
      createBinding(() => Promise.resolve({ detach: () => Promise.resolve() })),
    );
    await act(() => Promise.resolve());

    act(() => {
      latch("https://example.com/page-b");
      bridge.emitStatus(statusChange("https://example.com/page-b", "loading"));
      bridge.emitStatus(statusChange("https://example.com/page-b", "ready"));
    });

    expect(loaderOverlayClassName()).toContain("opacity-0");
  });
});

/**
 * The tile remembers WHICH binding registration committed a document: true
 * after an accepted `ready` for the current registration, reset on `dead`,
 * and derived false again when the directory replaces the binding under the
 * mounted surface. It gates the loading overlay so a navigation AWAY from an
 * already-painted page does not sit the loader back over live content - only
 * the toolbar spinner carries that in-flight navigation, as in any ordinary
 * browser.
 */
describe("ElectronTabSurface document-committed loader gating", () => {
  function statusChange(
    status: "loading" | "ready" | "dead",
  ): NativeStatusChange {
    return {
      hostId: "host-1",
      sessionId: "session-1",
      tabId: "tab-1",
      registrationId: "registration-1",
      url: NODE.url,
      title: null,
      status,
      reason: null,
      canGoBack: false,
      canGoForward: false,
      zoomPercent: 100,
      navigationAttempt: 0,
    };
  }

  beforeEach(() => {
    state.visible = true;
    state.bridge = new TestBridge();
    state.chromeInputs = [];
    state.sessions = liveSessions();
    vi.clearAllMocks();
  });

  afterEach(() => {
    cleanup();
    stopGuestHost?.();
    stopGuestHost = null;
  });

  // The loader panel stays mounted (at `opacity-0`/`aria-hidden` when hidden),
  // so its painted-ness is the overlay ancestor's class/attributes, not the
  // text's mere presence in the DOM.
  function loaderOverlayElement(): HTMLElement {
    const banner = screen.getByText("Loading");
    const overlay = banner.closest('[class*="opacity-"]');
    if (!(overlay instanceof HTMLElement)) {
      throw new Error("expected loader overlay ancestor");
    }
    return overlay;
  }

  it("paints the loader before the tile has ever seen a committed document", async () => {
    renderTile(
      createBinding(() => Promise.resolve({ detach: () => Promise.resolve() })),
    );
    await act(() => Promise.resolve());

    const overlay = loaderOverlayElement();
    expect(overlay.className).toContain("opacity-100");
    expect(overlay.getAttribute("aria-hidden")).toBe("false");
  });

  it("does not repaint the loader over an already-committed page on a later loading status", async () => {
    const bridge = state.bridge;
    if (bridge === null) throw new Error("bridge missing");
    renderTile(
      createBinding(() => Promise.resolve({ detach: () => Promise.resolve() })),
    );
    await act(() => Promise.resolve());

    act(() => {
      bridge.emitStatus(statusChange("ready"));
    });
    expect(loaderOverlayElement().className).toContain("opacity-0");

    // A navigation away from the now-painted page: the wire status flips back
    // to `loading`, but the guest is still interactive and has already
    // committed a document, so the loader must stay hidden - only the
    // toolbar's own spinner (pinned separately) carries this in-flight nav.
    act(() => {
      bridge.emitStatus(statusChange("loading"));
    });

    const overlay = loaderOverlayElement();
    expect(overlay.className).toContain("opacity-0");
    expect(overlay.getAttribute("aria-hidden")).toBe("true");
  });

  it("paints the loader again when the binding is replaced under the mounted surface", async () => {
    const bridge = state.bridge;
    if (bridge === null) throw new Error("bridge missing");
    const binding = createBinding(() =>
      Promise.resolve({ detach: () => Promise.resolve() }),
    );
    const view = renderTile(binding);
    await act(() => Promise.resolve());

    act(() => {
      bridge.emitStatus(statusChange("ready"));
    });
    expect(loaderOverlayElement().className).toContain("opacity-0");

    // The directory re-ensured the tab: same tile, same tab id, a fresh
    // registration whose guest is a new `about:blank`. Its `loading` is a
    // first load again, not a navigation away from a painted page, so the
    // previous registration's commit must not hide the loader.
    const replacement: ElectronTabBinding = {
      ...binding,
      registrationId: "registration-2",
    };
    await act(async () => {
      view.rerender(surfaceElement(NODE, replacement));
      await Promise.resolve();
    });
    act(() => {
      bridge.emitStatus({
        ...statusChange("loading"),
        registrationId: "registration-2",
      });
    });

    const overlay = loaderOverlayElement();
    expect(overlay.className).toContain("opacity-100");
    expect(overlay.getAttribute("aria-hidden")).toBe("false");
  });

  it("drops a status event for a different registration than the current binding", async () => {
    const bridge = state.bridge;
    if (bridge === null) throw new Error("bridge missing");
    renderTile(
      createBinding(() => Promise.resolve({ detach: () => Promise.resolve() })),
    );
    await act(() => Promise.resolve());

    // A late report from an incarnation the directory has already replaced -
    // this must not be read through as if it were for the mounted binding.
    act(() => {
      bridge.emitStatus({
        ...statusChange("ready"),
        registrationId: "registration-other",
      });
    });

    const overlay = loaderOverlayElement();
    expect(overlay.className).toContain("opacity-100");
    expect(overlay.getAttribute("aria-hidden")).toBe("false");
  });

  it("derives the initial state immediately on a binding swap, with no status event at all", async () => {
    const bridge = state.bridge;
    if (bridge === null) throw new Error("bridge missing");
    const binding = createBinding(() =>
      Promise.resolve({ detach: () => Promise.resolve() }),
    );
    const view = renderTile(binding);
    await act(() => Promise.resolve());

    act(() => {
      bridge.emitStatus(statusChange("ready"));
    });
    expect(loaderOverlayElement().className).toContain("opacity-0");

    // The directory swaps in a fresh registration for the same tile, but no
    // status has arrived for it yet - the derived reading must fall back to
    // the initial (loading, uncommitted) state rather than keep showing the
    // previous registration's `ready`.
    const replacement: ElectronTabBinding = {
      ...binding,
      registrationId: "registration-2",
    };
    await act(async () => {
      view.rerender(surfaceElement(NODE, replacement));
      await Promise.resolve();
    });

    const overlay = loaderOverlayElement();
    expect(overlay.className).toContain("opacity-100");
    expect(overlay.getAttribute("aria-hidden")).toBe("false");
  });

  it("shows the dead surface after ready, then paints the loader again on the next loading (documentCommitted reset)", async () => {
    const bridge = state.bridge;
    if (bridge === null) throw new Error("bridge missing");
    renderTile(
      createBinding(() => Promise.resolve({ detach: () => Promise.resolve() })),
    );
    await act(() => Promise.resolve());

    act(() => {
      bridge.emitStatus(statusChange("ready"));
    });
    expect(loaderOverlayElement().className).toContain("opacity-0");

    act(() => {
      bridge.emitStatus(statusChange("dead"));
    });
    expect(screen.getByText("Browser tab unavailable")).toBeTruthy();

    // `dead` clears `documentCommitted` - the guest is re-materialized from
    // blank, so the next `loading` has nothing committed to protect and the
    // loader must paint again.
    act(() => {
      bridge.emitStatus(statusChange("loading"));
    });

    const overlay = loaderOverlayElement();
    expect(overlay.className).toContain("opacity-100");
    expect(overlay.getAttribute("aria-hidden")).toBe("false");
  });
});

function buildProviderRouterSource(
  initialPathname: string,
): KeybindingRouterSource {
  const history = createMemoryHistory({ initialEntries: [initialPathname] });
  const navigate: KeybindingRouterSource["navigate"] = () => Promise.resolve();
  return {
    get state() {
      return { location: { pathname: history.location.pathname } };
    },
    history,
    navigate,
  };
}

function platformModKeys(): {
  readonly metaKey: boolean;
  readonly ctrlKey: boolean;
} {
  if (isMac()) return { metaKey: true, ctrlKey: false };
  return { metaKey: false, ctrlKey: true };
}

/**
 * Dispatched on the actual focused element (never bare `window`): a real
 * keydown originates at `document.activeElement` and bubbles up through the
 * capture phase to the window listener `KeybindingProvider` installs, and
 * `focusBrowserAddressForShortcut` reads `event.target` / `composedPath()` to
 * decide whether that origin counts as "inside the tile" or "editable" - a
 * window-targeted event answers neither question the way a real one would.
 */
function dispatchTargetKey(
  target: EventTarget,
  type: "keydown" | "keyup",
  init: KeyboardEventInit,
): KeyboardEvent {
  const event = new KeyboardEvent(type, {
    bubbles: true,
    cancelable: true,
    ...init,
  });
  target.dispatchEvent(event);
  return event;
}

function renderTileWithKeybindings(
  binding: ElectronTabBinding,
  router: KeybindingRouterSource,
): RenderResult {
  return renderWithQueryClient(
    <KeybindingProvider router={router}>
      {surfaceElement(NODE, binding)}
    </KeybindingProvider>,
  );
}

/**
 * The chrome hook stays mocked here (as the rest of this file mocks it), so
 * these assert the `focusAddress` callback rather than real DOM focus/select
 * - `browser-address-shortcut-fallback.test.tsx` covers the real-DOM
 * selection behavior once, against the hook directly. What this suite adds
 * is the one thing the mock can't stand in for: a real `KeybindingProvider`
 * actually routing mod+L to the tile's chrome instead of `group.focus-editor`
 * for a native tile whose guest has never attached - the literal about:blank
 * bug report, reproduced by simply never calling `mountGuestForTile()`.
 */
describe("ElectronTabSurface address shortcut through the real KeybindingProvider", () => {
  beforeEach(() => {
    state.visible = true;
    state.bridge = new TestBridge();
    state.chromeInputs = [];
    state.sessions = liveSessions();
    vi.clearAllMocks();
    window.localStorage.clear();
    useKeybindingStore.setState({ bindings: getDefaultBindings() });
  });

  afterEach(() => {
    cleanup();
    stopGuestHost?.();
    stopGuestHost = null;
    resetPrimaryFocusCoordinatorForTests();
    document.body.innerHTML = "";
  });

  it("focuses the address bar on mod+L before the native guest has attached", () => {
    const router = buildProviderRouterSource("/");
    renderTileWithKeybindings(createRecordingBinding(), router);
    document.body.focus();

    let event: KeyboardEvent | undefined;
    act(() => {
      event = dispatchTargetKey(document.body, "keydown", {
        code: "KeyL",
        key: "l",
        ...platformModKeys(),
      });
    });

    expect(state.focusAddress).toHaveBeenCalledOnce();
    expect(event?.defaultPrevented).toBe(true);
  });

  it("does not claim mod+L for a tile that is not visible", () => {
    state.visible = false;
    const router = buildProviderRouterSource("/");
    renderTileWithKeybindings(createRecordingBinding(), router);
    document.body.focus();

    act(() => {
      dispatchTargetKey(document.body, "keydown", {
        code: "KeyL",
        key: "l",
        ...platformModKeys(),
      });
    });

    expect(state.focusAddress).not.toHaveBeenCalled();
  });
});

describe("settleMatchesLatch", () => {
  it("matches across trailing-slash, hash and http↔https differences", () => {
    expect(
      settleMatchesLatch("https://example.com/a", "https://example.com/a/"),
    ).toBe(true);
    expect(
      settleMatchesLatch("https://example.com/a", "https://example.com/a#x"),
    ).toBe(true);
    expect(
      settleMatchesLatch("http://example.com/a", "https://example.com/a"),
    ).toBe(true);
  });

  it("distinguishes genuinely different pages", () => {
    expect(
      settleMatchesLatch("https://example.com/a", "https://other.example/a"),
    ).toBe(false);
    expect(
      settleMatchesLatch("https://example.com/a", "https://example.com/b"),
    ).toBe(false);
  });

  it("falls back to exact equality for non-http(s) urls", () => {
    expect(settleMatchesLatch("about:blank", "about:blank")).toBe(true);
    expect(settleMatchesLatch("about:blank", "about:config")).toBe(false);
  });
});

/** A certificate error the card is drawn for, as main sends it. */
function certificateErrorFixture(): BrowserViewCertificateErrorChange {
  return {
    viewTabId: "view-tab-1",
    paneId: "pane-1",
    tileInstanceId: NODE.instanceId,
    pageSessionId: "page-session-1",
    certificateErrorId: "certificate-1",
    url: "https://self-signed.example/",
    hostname: "self-signed.example",
    error: "net::ERR_CERT_AUTHORITY_INVALID",
    fingerprint: "AB:CD",
    subject: "self-signed.example",
    issuer: "self-signed.example",
  };
}

/** A status report for this suite's tab, from main. */
function tabStatus(
  status: "loading" | "ready" | "dead",
  reason: string | null,
  navigationAttempt: number,
): NativeStatusChange {
  return {
    hostId: "host-1",
    sessionId: "session-1",
    tabId: "tab-1",
    registrationId: "registration-1",
    url: "https://example.com/",
    title: null,
    status,
    reason,
    canGoBack: false,
    canGoForward: false,
    zoomPercent: 100,
    navigationAttempt,
  };
}

describe("native task frame recovery", () => {
  const admissions: TaskAdmission[] = [];
  let stopPrompts: (() => void) | null = null;

  function createTileTaskAdmission(canWrite: boolean): {
    readonly admission: TaskAdmission;
    readonly session: FakeStreamSession;
  } {
    const client = new FakeStreamClient(true);
    const admission = new TaskAdmission({
      epicId: "epic-1",
      hostId: "host-1",
      userId: "viewer-1",
      transport: null,
      retained: client,
      changed: () => undefined,
    });
    admissions.push(admission);
    const session = client.sessions.at(0);
    if (session === undefined) {
      throw new Error("expected TaskAdmission stream");
    }
    session.negotiatedSchemaVersion = { major: 1, minor: 0 };
    const binding: OpenViewBinding = {
      attemptId: "attempt-1",
      viewId: "view-1",
    };
    const confirmation: OpenViewConfirmation = {
      kind: "openViewConfirmed",
      hasBinaryPayload: false,
      confirmationId: "conf-1",
      binding,
      subscriberId: "sub-1",
      readId: null,
      cut: { revision: "1", anchor: "state", window: 0, empty: false },
    };
    session.emit(
      {
        kind: "reserved",
        hasBinaryPayload: false,
        binding,
        subscriberId: "sub-1",
        readId: null,
        preview: null,
      },
      null,
    );
    session.emit(
      {
        kind: "granted",
        hasBinaryPayload: false,
        binding,
        sequence: 0,
        remainingMs: 15_000,
        canDraft: false,
        home: { kind: "local", hostId: "host-1", generation: 1 },
        environmentId: null,
      },
      null,
    );
    admission.opening.confirm(confirmation);
    admission.appliedSnapshot(binding.attemptId, "1");
    const confirmed = admission.presentation.confirmation;
    if (confirmed === null) {
      throw new Error("expected confirmed task admission");
    }
    admission.painted(confirmed);
    session.emit(
      {
        kind: "ready",
        hasBinaryPayload: false,
        binding,
        confirmationId: "conf-1",
        canWrite,
      },
      null,
    );
    return { admission, session };
  }

  beforeEach(() => {
    state.certificateError = null;
    state.hostLabel = "Studio Mac";
    state.visible = true;
    state.bridge = new TestBridge();
    state.chromeInputs = [];
    state.sessions = liveSessions();
    vi.clearAllMocks();
  });

  afterEach(() => {
    while (admissions.length > 0) {
      admissions.pop()?.close("test");
    }
    stopPrompts?.();
    stopPrompts = null;
    cleanup();
    stopGuestHost?.();
    stopGuestHost = null;
    resetPrimaryFocusCoordinatorForTests();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("renders reachable Open chat on bindSurface attachment error and dead status without duplicating GuestReconnect", async () => {
    const bridge = state.bridge;
    if (bridge === null) throw new Error("bridge missing");
    const openChat = vi.fn();
    const view = renderWithQueryClient(
      <BrowserNativeRecoveryContext
        value={
          <button type="button" onClick={openChat}>
            Open chat
          </button>
        }
      >
        {surfaceElement(
          NODE,
          createBinding(() =>
            Promise.reject(new Error("surface attach rejected")),
          ),
        )}
      </BrowserNativeRecoveryContext>,
    );

    expect(await screen.findByText("Browser tab unavailable")).toBeTruthy();
    expect(screen.getByText("surface attach rejected")).toBeTruthy();
    expect(document.querySelector("[data-open-fallback]")).toBeNull();
    const openChatAfterAttachError = screen.getByRole("button", {
      name: "Open chat",
    });
    const attachErrorLayer = openChatAfterAttachError.closest("[aria-hidden]");
    expect(attachErrorLayer?.getAttribute("aria-hidden")).toBe("false");
    expect(attachErrorLayer?.className).toContain("opacity-100");
    expect(attachErrorLayer?.className).toContain("pointer-events-auto");
    fireEvent.click(openChatAfterAttachError);
    expect(openChat).toHaveBeenCalledTimes(1);

    view.rerender(
      <BrowserNativeRecoveryContext
        value={
          <button type="button" onClick={openChat}>
            Open chat
          </button>
        }
      >
        {surfaceElement(NODE, createRecordingBinding())}
      </BrowserNativeRecoveryContext>,
    );
    await act(() => Promise.resolve());
    act(() => {
      bridge.emitStatus(tabStatus("dead", "native guest crashed", 1));
    });

    expect(screen.getByText("Browser tab unavailable")).toBeTruthy();
    expect(screen.getByText("native guest crashed")).toBeTruthy();
    expect(document.querySelector("[data-open-fallback]")).toBeNull();
    const openChatAfterDead = screen.getByRole("button", { name: "Open chat" });
    const deadLayer = openChatAfterDead.closest("[aria-hidden]");
    expect(deadLayer?.getAttribute("aria-hidden")).toBe("false");
    expect(deadLayer?.className).toContain("opacity-100");
    expect(deadLayer?.className).toContain("pointer-events-auto");
    fireEvent.click(openChatAfterDead);
    expect(openChat).toHaveBeenCalledTimes(2);
  });

  it("keeps a rejected retained frame masked and offers Retry and Open chat beside an independent prompt", async () => {
    state.realChrome = true;
    const bridge = state.bridge;
    if (bridge === null) throw new Error("bridge missing");
    vi.stubGlobal(
      "IntersectionObserver",
      class ImmediateIntersectionObserver implements IntersectionObserver {
        readonly root = null;
        readonly rootMargin = "";
        readonly scrollMargin = "";
        readonly thresholds: readonly number[] = [];
        private readonly callback: IntersectionObserverCallback;

        constructor(callback: IntersectionObserverCallback) {
          this.callback = callback;
        }

        observe(target: Element): void {
          const rect = new DOMRect(0, 0, 800, 600);
          this.callback(
            [
              {
                boundingClientRect: rect,
                intersectionRatio: 1,
                intersectionRect: rect,
                isIntersecting: true,
                rootBounds: null,
                target,
                time: 0,
              },
            ],
            this,
          );
        }

        unobserve(): void {}
        disconnect(): void {}
        takeRecords(): IntersectionObserverEntry[] {
          return [];
        }
      },
    );
    const guestBridge = mountGuestForTile();
    const waitForGuestFrame = vi
      .spyOn(guestBridge, "waitForGuestFrame")
      .mockResolvedValue(false);
    stopPrompts = startPagePrompts(guestBridge);
    const { admission } = createTileTaskAdmission(true);
    const openChat = vi.fn();
    const control = vi.fn(() => Promise.resolve());
    const binding = { ...createRecordingBinding(), control };

    renderWithQueryClient(
      <TaskPresentationContext value={admission.presentation}>
        <BrowserNativeRecoveryContext
          value={<button onClick={openChat}>Open chat</button>}
        >
          {surfaceElement(NODE, binding)}
        </BrowserNativeRecoveryContext>
      </TaskPresentationContext>,
    );
    await waitFor(() => expect(state.events).toContain("bind"));
    act(() => bridge.emitStatus(tabStatus("ready", null, 1)));
    await waitFor(() => expect(waitForGuestFrame).toHaveBeenCalledOnce());

    const wrapper = queryTileGuestWrapper();
    expect(wrapper.getAttribute("data-browser-guest-state")).toBe("waiting");
    expect(wrapper.inert).toBe(true);
    expect(
      wrapper.querySelector("webview")?.getAttribute("elementtiming"),
    ).toBeNull();
    expect(screen.getByRole("status").textContent).toContain("No new frame");
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Open chat" }));
    expect(openChat).toHaveBeenCalledOnce();

    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(waitForGuestFrame).toHaveBeenCalledTimes(2));
    expect(control).not.toHaveBeenCalled();
    expect(wrapper.inert).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Reload" }));
    expect(control).toHaveBeenCalledWith({ kind: "reload" }, "tileChrome");

    act(() =>
      guestBridge.emitPagePromptChange({
        kind: "opened",
        registrationId: "registration-1",
        promptId: "prompt-frame-rejected",
        message: "Confirm action?",
        defaultValue: "",
      }),
    );
    expect(
      browserGuestOverlay("registration-1")?.contains(
        screen.getByText("Confirm action?"),
      ),
    ).toBe(true);
    expect(wrapper.inert).toBe(true);
  });

  it("renders reachable Open chat on stalled navigation and hides the dead status overlay behind a certificate interstitial", async () => {
    vi.useFakeTimers();
    const bridge = state.bridge;
    if (bridge === null) throw new Error("bridge missing");
    mountGuestForTile();
    const openChat = vi.fn();
    const { admission, session } = createTileTaskAdmission(true);

    renderWithQueryClient(
      <TaskPresentationContext value={admission.presentation}>
        <BrowserNativeRecoveryContext
          value={
            <button type="button" onClick={openChat}>
              Open chat
            </button>
          }
        >
          {surfaceElement(NODE, createRecordingBinding())}
        </BrowserNativeRecoveryContext>
      </TaskPresentationContext>,
    );
    await act(() => Promise.resolve());

    for (const sequence of [1, 2, 3]) {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(10_000);
      });
      session.emit(
        {
          kind: "granted",
          hasBinaryPayload: false,
          binding: { attemptId: "attempt-1", viewId: "view-1" },
          sequence,
          remainingMs: 15_000,
          canDraft: false,
          home: { kind: "local", hostId: "host-1", generation: 1 },
          environmentId: null,
        },
        null,
      );
    }

    expect(screen.getByText("This page did not load")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
    expect(document.querySelector("[data-open-fallback]")).toBeNull();
    const openChatOnStall = screen.getByRole("button", { name: "Open chat" });
    const stallLayer = openChatOnStall.closest("[aria-hidden]");
    expect(stallLayer?.getAttribute("aria-hidden")).toBe("false");
    expect(stallLayer?.className).toContain("opacity-100");
    expect(stallLayer?.className).toContain("pointer-events-auto");
    fireEvent.click(openChatOnStall);
    expect(openChat).toHaveBeenCalledTimes(1);

    state.certificateError = certificateErrorFixture();
    act(() => {
      bridge.emitStatus(
        tabStatus("dead", BROWSER_VIEW_CERTIFICATE_ERROR_REASON, 1),
      );
    });

    const proceed = screen.getByRole("button", {
      name: "Proceed for this origin",
    });
    expect(browserGuestOverlay("registration-1")?.contains(proceed)).toBe(true);
    expect(screen.queryByText("Browser tab unavailable")).toBeNull();
    expect(screen.queryByRole("button", { name: "Open chat" })).toBeNull();
    const hiddenLayer = screen.getByText("Loading").closest("[aria-hidden]");
    expect(hiddenLayer?.getAttribute("aria-hidden")).toBe("true");
    expect(hiddenLayer?.className).toContain("opacity-0");
    expect(hiddenLayer?.className).toContain("pointer-events-none");

    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
  });
});
