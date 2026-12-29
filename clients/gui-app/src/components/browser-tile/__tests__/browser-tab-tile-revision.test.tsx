import "../../../../__tests__/test-browser-apis";
import {
  hostDirectoryEntryModule,
  runnerOpenExternalLinkModule,
  streamAuthRevalidatorModule,
  tabHostIdModule,
} from "./browser-peek-tile-module-mocks";
import {
  act,
  cleanup,
  fireEvent,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { toast } from "sonner";
import type { HostStreamRpcRegistry } from "@traycer/protocol/host/registry";
import type {
  BrowserSessionInfo,
  BrowserSessionOpener,
  BrowserTabInfo,
} from "@traycer/protocol/host/browser/contracts";
import type { IHostStreamClient } from "@traycer-clients/shared/host-transport/host-stream-client";
import {
  CURRENT_SCREENCAST_LINE,
  emitDialogOpened,
  liveStream,
  ScreencastLineStreamClient,
  type FakeStreamSession,
} from "./browser-peek-tile-stream-fixture";
import {
  completeHandshake,
  makeStubSocketFactory,
  makeStubSocketStreamClient,
  subscribeFrame,
} from "@traycer-clients/shared/host-transport/__testing__/stub-stream-socket";
import { BrowserSessionsContext } from "@/components/epic-canvas/renderers/browser-sessions-context";
import type {
  BrowserReopenTabHere,
  BrowserReopenTabHereOutcome,
  BrowserSessionsState,
  RemoteDesktopAcceptance,
} from "@/lib/browser-view/sessions/browser-sessions-coordinator";
import type { ElectronTabBinding } from "@/lib/browser-view/sessions/electron-tab-directory";
import { setMobileApp } from "@/lib/mobile-app";
import { browserMutationKeys } from "@/lib/query-keys";
import { browserTabId } from "@/lib/browser-tab-identity";
import { useIsMutatingOf } from "@/hooks/use-mutation-state-of";
import {
  sessionInfo,
  tabInfo,
} from "@/lib/browser-view/sessions/__tests__/browser-session-test-kit";
import { resetHostConnectionRegistryForTest } from "@traycer-clients/shared/host-client/host-connection-registry";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { installHostRow } from "@/hooks/host/__tests__/installed-host-row";
import { BrowserTabTile } from "../browser-tab-tile";
import { clearAllBrowserPeekFrames } from "@/lib/browser-view/sessions/peek-frame-cache";
import { renderPeekTile } from "./browser-peek-tile-render";

const hooks = vi.hoisted(() => ({
  client: null as IHostStreamClient<HostStreamRpcRegistry> | null,
  reachability: "reachable" as "reachable" | "unreachable",
}));

vi.mock("@/hooks/host/use-host-stream-client-for", () => ({
  useHostStreamClientFor: () => hooks.client,
}));
vi.mock("@/hooks/runner/use-open-external-link-mutation", () =>
  runnerOpenExternalLinkModule(),
);
vi.mock("@/components/epic-canvas/hooks/use-tab-host-id", () =>
  tabHostIdModule(),
);
vi.mock("@/hooks/host/use-host-directory-entry", () =>
  hostDirectoryEntryModule(),
);
vi.mock("@/lib/host/stream-auth-revalidator", () =>
  streamAuthRevalidatorModule(),
);
vi.mock(
  import("@/hooks/agent/use-host-reachability"),
  async (importOriginal) => ({
    ...(await importOriginal()),
    useHostReachability: () => ({
      status: hooks.reachability,
      hostLabel: "Studio Mac",
      unavailability: null,
      basis: "directory",
      hostKind: "unknown",
    }),
  }),
);
/** This renderer's desktop window and its native binding, where a test is a desktop. */
const desk = vi.hoisted(() => ({
  windowId: null as string | null,
  binding: null as ElectronTabBinding | null,
}));

vi.mock("@/lib/windows/desktop-window-id", () => ({
  useDesktopWindowId: () => desk.windowId,
}));
vi.mock("@/lib/browser-view/sessions/electron-tab-directory", () => ({
  useElectronTabBindingOnHost: () => desk.binding,
}));
vi.mock("../agent-browser-tile", () => ({
  ElectronTabSurface: () => <div data-testid="native-tab" />,
}));

const PAGE = "http://localhost:3000";
const DORMANT = { kind: "dormant", revision: 1 } as const;
const AWAKE = { kind: "headless", revision: 2 } as const;

interface TileExtras {
  readonly reopenTabHere: BrowserReopenTabHere | null;
  readonly nativePlacement: BrowserTabInfo["nativePlacement"];
  readonly openedBy: BrowserSessionOpener;
}

const NO_EXTRAS: TileExtras = {
  reopenTabHere: null,
  nativePlacement: null,
  openedBy: "agent",
};

/** What the tile's client may do with a native tab on this host. */
interface TileClient {
  readonly canMaterializeElectron: boolean;
  readonly remoteDesktopAcceptance: RemoteDesktopAcceptance | null;
}

const VIEWER: TileClient = {
  canMaterializeElectron: false,
  remoteDesktopAcceptance: null,
};
const NATIVE_CLIENT: TileClient = {
  canMaterializeElectron: true,
  remoteDesktopAcceptance: null,
};

function tile(runtime: BrowserSessionInfo["runtime"]) {
  return tileWith(runtime, NO_EXTRAS);
}

function sessionTile(
  session: BrowserSessionInfo,
  tabId: string,
  reopenTabHere: BrowserReopenTabHere | null,
  client: TileClient,
) {
  return sessionTileWithOptions(session, tabId, reopenTabHere, {
    client,
    inventoryReady: true,
  });
}

function sessionTileWithOptions(
  session: BrowserSessionInfo,
  tabId: string,
  reopenTabHere: BrowserReopenTabHere | null,
  options: {
    readonly client: TileClient;
    readonly inventoryReady: boolean;
    readonly retryCrashedTab?: BrowserSessionsState["retryCrashedTab"];
    readonly supportsNativeBrowserShape?: boolean;
    readonly viewports?: BrowserSessionsState["viewports"];
    readonly setViewport?: BrowserSessionsState["setViewport"];
    readonly reportViewport?: BrowserSessionsState["reportViewport"];
    readonly openTab?: BrowserSessionsState["openTab"];
    readonly attachTab?: BrowserSessionsState["attachTab"];
    readonly unsupportedMessage?: string;
  },
) {
  const sessions: BrowserSessionsState = {
    hostId: session.hostId,
    lifecycle:
      options.unsupportedMessage === undefined ? "live" : "unsupported",
    inventoryReady: options.inventoryReady,
    retryCrashedTab: options.retryCrashedTab,
    supportsNativeBrowserShape: options.supportsNativeBrowserShape,
    canMaterializeElectron: options.client.canMaterializeElectron,
    remoteDesktopAcceptance: options.client.remoteDesktopAcceptance,
    remoteDesktopPlacementPending: false,
    reopenTabHere,
    openTabOnWindow: () => Promise.reject(new Error("not used")),
    prepareOpenTabOnWindow: () => {
      throw new Error("not used");
    },
    connectionGeneration: 1,
    items: [session],
    viewports: options.viewports ?? {},
    errorMessage: options.unsupportedMessage ?? null,
    retry: vi.fn(),
    openTab: options.openTab ?? vi.fn(),
    prepareOpenTab: vi.fn(),
    closeTab: vi.fn(),
    attachTab: options.attachTab ?? vi.fn(() => Promise.resolve()),
    moveTab: vi.fn(),
    setViewport: options.setViewport ?? vi.fn(),
    reportViewport: options.reportViewport ?? vi.fn(),
  };
  return (
    <BrowserSessionsContext.Provider value={sessions}>
      <BrowserTabTile
        placement={{
          kind: "canvas",
          epicId: "epic-1",
          viewTabId: "view-1",
          paneId: "pane-1",
        }}
        node={{
          hostId: session.hostId,
          sessionId: session.sessionId,
          tabId,
          instanceId: "instance-1",
          viewportPreset: "responsive",
        }}
        visible
        pageSessionId="page-1"
        onRequestClose={vi.fn()}
        persistViewportPreset={null}
        onOpenLinkInNewTile={null}
        onRequestNewTab={null}
        onNativeTileFocused={null}
        onConvertToPip={null}
      />
    </BrowserSessionsContext.Provider>
  );
}

function tileWith(runtime: BrowserSessionInfo["runtime"], extras: TileExtras) {
  const session = sessionInfo({
    hostId: "host-test",
    runtime,
    openedBy: extras.openedBy,
    tabs: [
      tabInfo({
        url: PAGE,
        status: runtime.kind === "dormant" ? "dormant" : "ready",
        nativePlacement: extras.nativePlacement,
      }),
    ],
  });
  return sessionTile(session, "tab-1", extras.reopenTabHere, VIEWER);
}

function overlay(): HTMLElement {
  return screen.getByRole("button", { name: "Browser screencast controls" });
}

function tap(): void {
  const point = {
    clientX: 200,
    clientY: 300,
    pointerId: 3,
    pointerType: "touch",
    button: 0,
  };
  fireEvent.pointerDown(overlay(), { ...point, buttons: 1 });
  fireEvent.pointerUp(overlay(), { ...point, buttons: 0 });
}

function typeText(): void {
  const ime = screen.getByRole("textbox", { name: "Browser IME input" });
  act(() => ime.focus());
  fireEvent.keyDown(ime, { key: "a", code: "KeyA" });
  fireEvent(
    ime,
    new InputEvent("input", {
      bubbles: true,
      inputType: "insertText",
      data: "a",
    }),
  );
  fireEvent.keyUp(ime, { key: "a", code: "KeyA" });
}

function grant(stream: FakeStreamSession): void {
  const claim = stream.sentFrames.findLast(
    ({ kind }) => kind === "arm" || kind === "preArm",
  );
  expect(claim?.armEpoch).toEqual(expect.any(Number));
  act(() => {
    stream.emit(
      { kind: "armed", hasBinaryPayload: false, armEpoch: claim?.armEpoch },
      null,
    );
  });
}

function open(stream: FakeStreamSession): void {
  act(() => {
    stream.emitStatus("open");
    stream.emit(
      {
        kind: "navState",
        hasBinaryPayload: false,
        url: PAGE,
        canGoBack: false,
        canGoForward: false,
        loading: false,
      },
      null,
    );
  });
}

function end(stream: FakeStreamSession): void {
  act(() => stream.emit({ kind: "complete", hasBinaryPayload: false }, null));
}

function paintFrame(stream: FakeStreamSession): HTMLImageElement {
  act(() => {
    stream.emit(
      {
        kind: "started",
        hasBinaryPayload: false,
        frameWidth: 800,
        frameHeight: 600,
        deviceScaleFactor: 1,
      },
      null,
    );
    stream.emit(
      {
        kind: "frame",
        hasBinaryPayload: true,
        sequence: 1,
        metadata: {
          offsetTop: 0,
          pageScaleFactor: 1,
          deviceWidth: 800,
          deviceHeight: 600,
          scrollOffsetX: 0,
          scrollOffsetY: 0,
          timestamp: 1,
        },
      },
      new Uint8Array([1, 2, 3]),
    );
  });
  const image = screen.getByAltText("Browser screencast");
  if (!(image instanceof HTMLImageElement)) throw new Error("expected image");
  Object.defineProperties(image, {
    complete: { configurable: true, value: true },
    currentSrc: { configurable: true, value: image.getAttribute("src") },
    naturalWidth: { configurable: true, value: 800 },
  });
  fireEvent.load(image);
  return image;
}

function ownedViewport(
  sessionId: string,
  tabId: string,
): BrowserSessionsState["viewports"] {
  return {
    [tabId]: {
      sessionId,
      tabId,
      intent: { mode: "fit" },
      applied: null,
      revision: 0,
      source: null,
      fitOwnerId: JSON.stringify([
        desk.windowId ?? browserTabId(),
        "instance-1",
      ]),
      touch: false,
    },
  };
}

function ownedFixedViewport(
  sessionId: string,
  tabId: string,
): BrowserSessionsState["viewports"] {
  const viewports = ownedViewport(sessionId, tabId);
  const viewport = viewports[tabId];
  if (viewport === undefined) throw new Error("expected the owned viewport");
  return {
    ...viewports,
    [tabId]: {
      ...viewport,
      intent: { mode: "fixed", width: 800, height: 600 },
      applied: { width: 800, height: 600, dpr: 1 },
    },
  };
}

function deferredVoid(): {
  readonly promise: Promise<void>;
  readonly resolve: () => void;
} {
  let resolve = (): void => undefined;
  const promise = new Promise<void>((fulfill) => {
    resolve = fulfill;
  });
  return { promise, resolve };
}

function mountFake(runtime: BrowserSessionInfo["runtime"], autoOpen: boolean) {
  const streamClient = new ScreencastLineStreamClient(
    autoOpen,
    CURRENT_SCREENCAST_LINE,
  );
  hooks.client = streamClient;
  const view = renderPeekTile(tile(runtime));
  return { view, streamClient, stream: liveStream({ streamClient }) };
}

beforeEach(() => {
  vi.useFakeTimers();
  hooks.reachability = "reachable";
  clearAllBrowserPeekFrames();
});

afterEach(() => {
  cleanup();
  setMobileApp(false);
  hooks.client = null;
  hooks.reachability = "reachable";
  clearAllBrowserPeekFrames();
  desk.windowId = null;
  desk.binding = null;
  resetHostConnectionRegistryForTest();
  vi.useRealTimers();
});

it("announces Connecting while the first screencast picture is opening", () => {
  const { stream } = mountFake(AWAKE, true);

  expect(screen.getByRole("status").textContent).toContain("Connecting");
  paintFrame(stream);
  expect(screen.queryByRole("status")).toBeNull();
});

it("keeps the live subscription, control and open dialog when the tab wakes", () => {
  const { view, streamClient, stream } = mountFake(DORMANT, true);
  tap();
  grant(stream);
  emitDialogOpened(stream, 1);
  const dialog = screen.getByText("Page dialog");
  const controls = overlay();

  view.rerender(tile(AWAKE));

  expect(streamClient.sessions).toEqual([stream]);
  expect(stream.closed).toBe(false);
  expect(screen.getByText("Page dialog")).toBe(dialog);
  expect(overlay()).toBe(controls);
});

it("sends no extra viewport reports or size changes for Continue here and Reconnecting", async () => {
  const width = vi
    .spyOn(HTMLElement.prototype, "clientWidth", "get")
    .mockReturnValue(1000);
  const height = vi
    .spyOn(HTMLElement.prototype, "clientHeight", "get")
    .mockReturnValue(700);
  try {
    desk.windowId = ACCEPTED_WINDOW;
    const streamClient = new ScreencastLineStreamClient(
      true,
      CURRENT_SCREENCAST_LINE,
    );
    hooks.client = streamClient;
    const session = sessionInfo({
      hostId: "host-test",
      sessionId: SESSION_ID,
      runtime: AWAKE,
      openedBy: "user",
      tabs: [tabInfo({ tabId: "tab-1", url: PAGE, status: "ready" })],
    });
    const { reopenTabHere } = pendingReopen();
    const setViewport = vi.fn<BrowserSessionsState["setViewport"]>();
    const reportViewport = vi.fn<BrowserSessionsState["reportViewport"]>();
    const renderTile = (ready: boolean, offer: boolean) =>
      sessionTileWithOptions(session, "tab-1", offer ? reopenTabHere : null, {
        client: ACCEPTED_DESKTOP,
        inventoryReady: ready,
        supportsNativeBrowserShape: ready,
        viewports: ready ? ownedFixedViewport(SESSION_ID, "tab-1") : {},
        setViewport,
        reportViewport,
      });
    const view = renderPeekTile(renderTile(true, false));
    const stream = liveStream({ streamClient });
    open(stream);
    paintFrame(stream);
    await act(() => vi.advanceTimersByTimeAsync(250));
    expect(reportViewport.mock.calls.map(([report]) => report)).toMatchObject([
      { geometry: { width: 1000, height: 700 } },
    ]);
    view.rerender(renderTile(true, true));
    expect(screen.getByRole("button", { name: "Continue here" })).toBeTruthy();
    await act(() => vi.advanceTimersByTimeAsync(250));
    view.rerender(renderTile(false, false));
    await act(() => vi.advanceTimersByTimeAsync(5_000));
    expect(screen.getByText("Reconnecting")).toBeTruthy();
    view.rerender(renderTile(true, false));
    paintFrame(stream);
    await act(() => vi.advanceTimersByTimeAsync(250));
    expect(screen.queryByText("Reconnecting")).toBeNull();
    expect(screen.queryByRole("button", { name: "Continue here" })).toBeNull();
    expect(reportViewport).toHaveBeenCalledTimes(1);
    expect(setViewport).not.toHaveBeenCalled();
  } finally {
    width.mockRestore();
    height.mockRestore();
  }
});

it("keeps the BrowserTabTile viewer, keyboard and painted frame through reachability and inventory loss", async () => {
  const streamClient = new ScreencastLineStreamClient(
    true,
    CURRENT_SCREENCAST_LINE,
  );
  hooks.client = streamClient;
  const session = sessionInfo({
    hostId: "host-test",
    sessionId: SESSION_ID,
    runtime: AWAKE,
    tabs: [
      tabInfo({
        tabId: "tab-1",
        url: PAGE,
        status: "ready",
        agentDriven: true,
      }),
    ],
  });
  const renderTile = (inventoryReady: boolean, viewportReady: boolean) =>
    sessionTileWithOptions(session, "tab-1", null, {
      client: VIEWER,
      inventoryReady,
      supportsNativeBrowserShape: inventoryReady,
      viewports: viewportReady ? ownedFixedViewport(SESSION_ID, "tab-1") : {},
    });
  const view = renderPeekTile(renderTile(true, true));
  const stream = liveStream({ streamClient });
  open(stream);
  act(() => {
    stream.emit(
      {
        kind: "navState",
        hasBinaryPayload: false,
        url: PAGE,
        canGoBack: true,
        canGoForward: true,
        loading: false,
      },
      null,
    );
  });
  const image = paintFrame(stream);
  const ime = screen.getByRole("textbox", { name: "Browser IME input" });
  // A fixed size never opens the editor by itself: the person asks for it.
  expect(
    screen.queryByRole("spinbutton", { name: "Viewport width" }),
  ).toBeNull();
  const responsive = screen.getByRole("button", {
    name: "Responsive viewport",
  });
  expect(responsive).toHaveProperty("disabled", false);
  fireEvent.click(responsive);
  const width = screen.getByRole("spinbutton", { name: "Viewport width" });
  const height = screen.getByRole("spinbutton", { name: "Viewport height" });
  expect(screen.queryByRole("button", { name: /^Release/ })).toBeNull();
  expect(width).toHaveProperty("value", "800");
  expect(height).toHaveProperty("value", "600");
  act(() => ime.focus());
  const imageSrc = image.getAttribute("src");
  const navBeforeLoss = stream.sentFrames.filter(({ kind }) => kind === "nav");

  hooks.reachability = "unreachable";
  view.rerender(renderTile(true, true));
  expect(screen.getByAltText("Browser screencast")).toBe(image);
  expect(screen.getByRole("textbox", { name: "Browser IME input" })).toBe(ime);
  expect(ime).toHaveProperty("disabled", false);
  expect(document.activeElement).toBe(ime);
  expect(image.getAttribute("src")).toBe(imageSrc);
  expect(width).toHaveProperty("value", "800");
  expect(height).toHaveProperty("value", "600");
  expect(width).toHaveProperty("disabled", true);
  expect(height).toHaveProperty("disabled", true);
  expect(responsive).toHaveProperty("disabled", true);
  expect(screen.getByRole("button", { name: "Back" })).toHaveProperty(
    "disabled",
    true,
  );
  fireEvent.click(screen.getByRole("button", { name: "Back" }));
  typeText();
  expect(stream.sentFrames.filter(({ kind }) => kind === "nav")).toEqual(
    navBeforeLoss,
  );
  expect(
    stream.sentFrames.filter(
      ({ kind }) => kind === "keyboard" || kind === "insertText",
    ),
  ).toEqual([]);

  hooks.reachability = "reachable";
  view.rerender(renderTile(false, false));
  expect(screen.getByAltText("Browser screencast")).toBe(image);
  expect(screen.getByRole("textbox", { name: "Browser IME input" })).toBe(ime);
  expect(ime).toHaveProperty("disabled", false);
  expect(screen.getByRole("spinbutton", { name: "Viewport width" })).toBe(
    width,
  );
  expect(screen.getByRole("spinbutton", { name: "Viewport height" })).toBe(
    height,
  );
  expect(width).toHaveProperty("value", "800");
  expect(height).toHaveProperty("value", "600");
  expect(width).toHaveProperty("disabled", true);
  expect(height).toHaveProperty("disabled", true);
  expect(responsive).toHaveProperty("disabled", true);
  await act(() => vi.advanceTimersByTimeAsync(4_999));
  expect(screen.queryByText("Reconnecting")).toBeNull();
  await act(() => vi.advanceTimersByTimeAsync(1));
  expect(screen.getByText("Reconnecting")).toBeTruthy();
  expect(screen.getByAltText("Browser screencast")).toBe(image);
  view.rerender(renderTile(true, false));
  expect(screen.getByAltText("Browser screencast")).toBe(image);
  expect(screen.getByRole("spinbutton", { name: "Viewport width" })).toBe(
    width,
  );
  expect(screen.getByRole("spinbutton", { name: "Viewport height" })).toBe(
    height,
  );
  expect(width).toHaveProperty("disabled", true);
  expect(height).toHaveProperty("disabled", true);
  expect(responsive).toHaveProperty("disabled", true);
  view.rerender(renderTile(true, true));
  expect(width).toHaveProperty("disabled", false);
  expect(height).toHaveProperty("disabled", false);
  expect(responsive).toHaveProperty("disabled", false);
  expect(screen.getByRole("textbox", { name: "Browser IME input" })).toBe(ime);
  expect(ime).toHaveProperty("disabled", false);
  expect(streamClient.sessions).toEqual([stream]);
});

it("replaces a held frame with the host's refusal once the browser stream turns unsupported", () => {
  const streamClient = new ScreencastLineStreamClient(
    true,
    CURRENT_SCREENCAST_LINE,
  );
  hooks.client = streamClient;
  const session = sessionInfo({
    hostId: "host-test",
    sessionId: SESSION_ID,
    runtime: AWAKE,
    tabs: [tabInfo({ tabId: "tab-1", url: PAGE, status: "ready" })],
  });
  const view = renderPeekTile(
    sessionTileWithOptions(session, "tab-1", null, {
      client: VIEWER,
      inventoryReady: true,
      supportsNativeBrowserShape: true,
      viewports: ownedFixedViewport(SESSION_ID, "tab-1"),
    }),
  );
  const stream = liveStream({ streamClient });
  open(stream);
  paintFrame(stream);
  expect(screen.getByAltText("Browser screencast")).toBeTruthy();

  view.rerender(
    sessionTileWithOptions(session, "tab-1", null, {
      client: VIEWER,
      inventoryReady: false,
      supportsNativeBrowserShape: false,
      unsupportedMessage: "This host doesn't support browsers. Update it.",
    }),
  );

  expect(screen.getByTestId("browser-tab-unsupported").textContent).toBe(
    "This host doesn't support browsers. Update it.",
  );
  expect(screen.queryByAltText("Browser screencast")).toBeNull();
});

it("keeps a dormant placeholder scoped to its frame identity and cache generation", () => {
  const streamClient = new ScreencastLineStreamClient(
    true,
    CURRENT_SCREENCAST_LINE,
  );
  hooks.client = streamClient;
  const session = sessionInfo({
    hostId: "host-test",
    sessionId: SESSION_ID,
    runtime: AWAKE,
    tabs: [tabInfo({ tabId: "tab-1", url: PAGE, status: "ready" })],
  });
  const ready = sessionTileWithOptions(session, "tab-1", null, {
    client: VIEWER,
    inventoryReady: true,
  });
  const view = renderPeekTile(ready);
  const stream = liveStream({ streamClient });
  open(stream);
  const painted = paintFrame(stream);

  const native = sessionInfo({
    ...session,
    runtime: ELECTRON,
    tabs: [tabInfo({ tabId: "tab-1", url: PAGE, status: "ready" })],
  });
  view.rerender(
    sessionTileWithOptions(native, "tab-1", null, {
      client: NATIVE_CLIENT,
      inventoryReady: true,
    }),
  );
  hooks.reachability = "unreachable";
  view.rerender(
    sessionTileWithOptions(native, "tab-1", null, {
      client: NATIVE_CLIENT,
      inventoryReady: true,
    }),
  );
  expect(
    screen.getByTestId("browser-session-dormant-placeholder"),
  ).toBeTruthy();
  expect(screen.getByAltText("").getAttribute("src")).toBe(
    painted.getAttribute("src"),
  );

  act(() => clearAllBrowserPeekFrames());
  expect(
    screen.getByTestId("browser-session-dormant-placeholder"),
  ).toBeTruthy();
  expect(screen.queryByAltText("")).toBeNull();

  const nextTab = sessionInfo({
    hostId: "host-test",
    sessionId: SESSION_ID,
    runtime: ELECTRON,
    tabs: [tabInfo({ tabId: "tab-2", url: PAGE, status: "ready" })],
  });
  view.rerender(
    sessionTileWithOptions(nextTab, "tab-2", null, {
      client: NATIVE_CLIENT,
      inventoryReady: true,
    }),
  );
  expect(
    screen.getByTestId("browser-session-dormant-placeholder"),
  ).toBeTruthy();
  expect(screen.queryByAltText("")).toBeNull();
});

it("shows a recovered local Electron tab as soon as inventory is ready while Retry is still outstanding", async () => {
  bindLocalElectronTab();
  const streamClient = new ScreencastLineStreamClient(
    true,
    CURRENT_SCREENCAST_LINE,
  );
  hooks.client = streamClient;
  const recovery = deferredVoid();
  const retryCrashedTab = vi.fn<
    (sessionId: string, tabId: string, viewerId: string) => Promise<void>
  >(() => recovery.promise);
  const attachTab = vi.fn(() => Promise.resolve());
  const openTab = vi.fn();
  const view = renderPeekTile(
    sessionTileWithOptions(
      localElectronSession("crashed", ELECTRON.revision),
      "tab-1",
      null,
      {
        client: NATIVE_CLIENT,
        inventoryReady: true,
        retryCrashedTab,
        supportsNativeBrowserShape: true,
        viewports: ownedViewport(SESSION_ID, "tab-1"),
        openTab,
        attachTab,
      },
    ),
  );

  expect(screen.getByText("Couldn't show this tab.")).toBeTruthy();
  expect(screen.queryByTestId("native-tab")).toBeNull();
  expect(streamClient.sessions).toHaveLength(0);
  fireEvent.click(screen.getByRole("button", { name: "Retry" }));
  expect(screen.getByRole("button", { name: "Retry" })).toHaveProperty(
    "disabled",
    true,
  );

  view.rerender(
    sessionTileWithOptions(
      localElectronSession("ready", ELECTRON.revision + 1),
      "tab-1",
      null,
      {
        client: NATIVE_CLIENT,
        inventoryReady: true,
        retryCrashedTab,
        supportsNativeBrowserShape: true,
        viewports: ownedViewport(SESSION_ID, "tab-1"),
        openTab,
        attachTab,
      },
    ),
  );
  expect(screen.queryByText("Couldn't show this tab.")).toBeNull();
  expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
  expect(screen.getByTestId("native-tab")).toBeTruthy();
  expect(streamClient.sessions).toHaveLength(0);
  expect(openTab).not.toHaveBeenCalled();
  expect(attachTab).not.toHaveBeenCalled();

  recovery.resolve();
  await act(() => recovery.promise);
  view.rerender(
    sessionTileWithOptions(
      localElectronSession("ready", ELECTRON.revision + 1),
      "tab-1",
      null,
      {
        client: NATIVE_CLIENT,
        inventoryReady: true,
        retryCrashedTab,
        supportsNativeBrowserShape: true,
        viewports: ownedViewport(SESSION_ID, "tab-1"),
        openTab,
        attachTab,
      },
    ),
  );
  expect(screen.getByTestId("native-tab")).toBeTruthy();
  expect(screen.queryByTestId("browser-crash-retry-spinner")).toBeNull();
  expect(streamClient.sessions).toHaveLength(0);
  expect(openTab).not.toHaveBeenCalled();
  expect(attachTab).not.toHaveBeenCalled();
  view.unmount();
});

it("offers Retry on a crashed bound Electron tab for peers without native-shape support", () => {
  bindLocalElectronTab();
  const streamClient = new ScreencastLineStreamClient(
    true,
    CURRENT_SCREENCAST_LINE,
  );
  hooks.client = streamClient;
  const retryCrashedTab = vi.fn<
    (sessionId: string, tabId: string, viewerId: string) => Promise<void>
  >(() => Promise.resolve());
  const session = localElectronSession("crashed", ELECTRON.revision);

  renderPeekTile(
    sessionTileWithOptions(session, "tab-1", null, {
      client: NATIVE_CLIENT,
      inventoryReady: true,
      retryCrashedTab,
      supportsNativeBrowserShape: false,
      viewports: ownedViewport(SESSION_ID, "tab-1"),
    }),
  );

  expect(screen.getByRole("button", { name: "Retry" })).toHaveProperty(
    "disabled",
    false,
  );
  expect(screen.queryByTestId("native-tab")).toBeNull();
  expect(streamClient.sessions).toHaveLength(0);
});

it("replaces Retry with the host's refusal when a crashed, unbound Electron tab loses support", async () => {
  desk.windowId = "window-1";
  const streamClient = new ScreencastLineStreamClient(
    true,
    CURRENT_SCREENCAST_LINE,
  );
  hooks.client = streamClient;
  const crashed = localElectronSession("crashed", ELECTRON.revision);
  const options = {
    client: NATIVE_CLIENT,
    supportsNativeBrowserShape: false,
    retryCrashedTab: vi.fn(() => Promise.resolve()),
    attachTab: vi.fn(() => Promise.resolve()),
    openTab: vi.fn(),
  };
  const view = renderPeekTile(
    sessionTileWithOptions(crashed, "tab-1", null, {
      ...options,
      inventoryReady: true,
    }),
  );
  expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();

  const unsupportedMessage = "This host doesn't support browsers. Update it.";
  view.rerender(
    sessionTileWithOptions(crashed, "tab-1", null, {
      ...options,
      inventoryReady: false,
      unsupportedMessage,
    }),
  );
  await act(() => vi.advanceTimersByTimeAsync(10_000));

  expect(screen.getByTestId("browser-tab-unsupported").textContent).toBe(
    unsupportedMessage,
  );
  expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
  expect(streamClient.sessions).toHaveLength(0);
  expect(options.retryCrashedTab).not.toHaveBeenCalled();
  expect(options.attachTab).not.toHaveBeenCalled();
  expect(options.openTab).not.toHaveBeenCalled();
});

it("offers Retry at once on an older peer and recovers with exactly one request per tap", async () => {
  desk.windowId = "window-1";
  const streamClient = new ScreencastLineStreamClient(
    true,
    CURRENT_SCREENCAST_LINE,
  );
  hooks.client = streamClient;
  const retryCrashedTab = vi.fn<
    NonNullable<BrowserSessionsState["retryCrashedTab"]>
  >(() => Promise.resolve());
  const attachTab = vi.fn(() => Promise.resolve());
  const openTab = vi.fn();
  renderPeekTile(
    sessionTileWithOptions(
      localElectronSession("crashed", ELECTRON.revision),
      "tab-1",
      null,
      {
        client: NATIVE_CLIENT,
        inventoryReady: true,
        retryCrashedTab,
        supportsNativeBrowserShape: false,
        viewports: ownedViewport(SESSION_ID, "tab-1"),
        openTab,
        attachTab,
      },
    ),
  );

  const retryButton = screen.getByRole("button", { name: "Retry" });
  expect(retryButton).toHaveProperty("disabled", false);
  expect(attachTab).not.toHaveBeenCalled();
  expect(retryCrashedTab).not.toHaveBeenCalled();

  await act(async () => {
    fireEvent.click(retryButton);
    await retryCrashedTab.mock.results[0].value;
  });
  expect(retryCrashedTab).toHaveBeenCalledExactlyOnceWith(
    SESSION_ID,
    "tab-1",
    expect.any(String),
  );
  expect(attachTab).not.toHaveBeenCalled();
  expect(openTab).not.toHaveBeenCalled();
});

it("recovers a local Electron crash with no binding by showing the page once inventory is ready", async () => {
  desk.windowId = "window-1";
  const streamClient = new ScreencastLineStreamClient(
    true,
    CURRENT_SCREENCAST_LINE,
  );
  hooks.client = streamClient;
  const session = localElectronSession("crashed", ELECTRON.revision);
  const recovery = deferredVoid();
  const retryCrashedTab = vi.fn<
    (sessionId: string, tabId: string, viewerId: string) => Promise<void>
  >(() => recovery.promise);
  const openTab = vi.fn();
  const attachTab = vi.fn(() => Promise.resolve());
  const view = renderPeekTile(
    sessionTileWithOptions(session, "tab-1", null, {
      client: NATIVE_CLIENT,
      inventoryReady: true,
      retryCrashedTab,
      supportsNativeBrowserShape: true,
      viewports: ownedViewport(SESSION_ID, "tab-1"),
      openTab,
      attachTab,
    }),
  );
  expect(screen.getByText("Couldn't show this tab.")).toBeTruthy();
  expect(screen.queryByTestId("native-tab")).toBeNull();
  expect(streamClient.sessions).toHaveLength(0);

  fireEvent.click(screen.getByRole("button", { name: "Retry" }));
  const retryButton = screen.getByRole("button", { name: "Retry" });
  expect(retryButton).toHaveProperty("disabled", true);
  expect(screen.getByTestId("browser-crash-retry-spinner")).toBeTruthy();

  const [requestedSessionId, requestedTabId, viewerId] =
    retryCrashedTab.mock.calls[0] ?? [];
  expect(retryCrashedTab).toHaveBeenCalledExactlyOnceWith(
    SESSION_ID,
    "tab-1",
    expect.any(String),
  );
  expect(viewerId).toBe(JSON.stringify(["window-1", "instance-1"]));
  expect(requestedSessionId).toBe(SESSION_ID);
  expect(requestedTabId).toBe("tab-1");
  expect(streamClient.sessions).toHaveLength(0);
  expect(openTab).not.toHaveBeenCalled();
  expect(attachTab).not.toHaveBeenCalled();

  const recovered = sessionInfo({
    hostId: "host-test",
    sessionId: SESSION_ID,
    runtime: { kind: "electron", revision: ELECTRON.revision + 1 },
    tabs: [tabInfo({ tabId: "tab-1", url: PAGE, status: "ready" })],
  });
  const recoverySurface = screen.getByText("Couldn't show this tab.");
  desk.binding = {
    hostId: "host-test",
    sessionId: SESSION_ID,
    tabId: "tab-1",
    registrationId: "native-1",
    control: vi.fn(async () => {}),
    bindSurface: vi.fn(),
  };
  desk.windowId = "window-2";
  view.rerender(
    sessionTileWithOptions(recovered, "tab-1", null, {
      client: NATIVE_CLIENT,
      inventoryReady: true,
      retryCrashedTab,
      supportsNativeBrowserShape: true,
      viewports: ownedViewport(SESSION_ID, "tab-1"),
      openTab,
      attachTab,
    }),
  );
  expect(recoverySurface.isConnected).toBe(false);
  expect(screen.queryByText("Couldn't show this tab.")).toBeNull();
  expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
  expect(screen.getByTestId("native-tab")).toBeTruthy();
  expect(streamClient.sessions).toHaveLength(0);
  expect(openTab).not.toHaveBeenCalled();
  expect(attachTab).not.toHaveBeenCalled();
  await act(() => vi.advanceTimersByTimeAsync(10_000));
  expect(screen.queryByRole("button", { name: "Reopen tab" })).toBeNull();

  recovery.resolve();
  await act(() => recovery.promise);
  view.rerender(
    sessionTileWithOptions(recovered, "tab-1", null, {
      client: NATIVE_CLIENT,
      inventoryReady: true,
      retryCrashedTab,
      supportsNativeBrowserShape: true,
      viewports: ownedViewport(SESSION_ID, "tab-1"),
      openTab,
      attachTab,
    }),
  );
  expect(screen.getByTestId("native-tab")).toBeTruthy();
  expect(streamClient.sessions).toHaveLength(0);
  expect(openTab).not.toHaveBeenCalled();
  expect(screen.queryByText("Couldn't show this tab.")).toBeNull();
  view.unmount();
});

it("shows a newly bound ready Electron tab at once, before a refused recovery request settles", async () => {
  desk.windowId = "window-1";
  const streamClient = new ScreencastLineStreamClient(
    true,
    CURRENT_SCREENCAST_LINE,
  );
  hooks.client = streamClient;
  let refuse: (error: Error) => void = () => undefined;
  const refusal = new Promise<void>((_resolve, reject) => {
    refuse = (error) => reject(error);
  });
  const retryCrashedTab = vi.fn<
    (sessionId: string, tabId: string, viewerId: string) => Promise<void>
  >(() => refusal);
  const attachTab = vi.fn(() => Promise.resolve());
  const openTab = vi.fn();
  const view = renderPeekTile(
    sessionTileWithOptions(
      localElectronSession("crashed", ELECTRON.revision),
      "tab-1",
      null,
      {
        client: NATIVE_CLIENT,
        inventoryReady: true,
        retryCrashedTab,
        supportsNativeBrowserShape: true,
        viewports: ownedViewport(SESSION_ID, "tab-1"),
        openTab,
        attachTab,
      },
    ),
  );

  fireEvent.click(screen.getByRole("button", { name: "Retry" }));
  bindLocalElectronTab();
  view.rerender(
    sessionTileWithOptions(
      localElectronSession("ready", ELECTRON.revision + 1),
      "tab-1",
      null,
      {
        client: NATIVE_CLIENT,
        inventoryReady: true,
        retryCrashedTab,
        supportsNativeBrowserShape: true,
        viewports: ownedViewport(SESSION_ID, "tab-1"),
        openTab,
        attachTab,
      },
    ),
  );
  expect(screen.queryByText("Couldn't show this tab.")).toBeNull();
  expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
  expect(screen.getByTestId("native-tab")).toBeTruthy();
  expect(streamClient.sessions).toHaveLength(0);
  expect(attachTab).not.toHaveBeenCalled();
  expect(openTab).not.toHaveBeenCalled();

  refuse(new Error("refused"));
  await act(async () => {
    await refusal.catch(() => undefined);
  });

  expect(screen.getByTestId("native-tab")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
  expect(streamClient.sessions).toHaveLength(0);
  expect(attachTab).not.toHaveBeenCalled();
  expect(openTab).not.toHaveBeenCalled();
  view.unmount();
});

it("drops the crash surface after a refusal once fresh inventory reports the tab ready, before a binding arrives", async () => {
  desk.windowId = "window-1";
  const streamClient = new ScreencastLineStreamClient(
    true,
    CURRENT_SCREENCAST_LINE,
  );
  hooks.client = streamClient;
  let refuse: (error: Error) => void = () => undefined;
  const refusal = new Promise<void>((_resolve, reject) => {
    refuse = (error) => reject(error);
  });
  const retryCrashedTab = vi.fn<
    (sessionId: string, tabId: string, viewerId: string) => Promise<void>
  >(() => refusal);
  const attachTab = vi.fn(() => Promise.resolve());
  const openTab = vi.fn();
  const view = renderPeekTile(
    sessionTileWithOptions(
      localElectronSession("crashed", ELECTRON.revision),
      "tab-1",
      null,
      {
        client: NATIVE_CLIENT,
        inventoryReady: true,
        retryCrashedTab,
        supportsNativeBrowserShape: true,
        viewports: ownedViewport(SESSION_ID, "tab-1"),
        openTab,
        attachTab,
      },
    ),
  );

  fireEvent.click(screen.getByRole("button", { name: "Retry" }));
  refuse(new Error("refused"));
  await act(async () => {
    await refusal.catch(() => undefined);
  });
  view.rerender(
    sessionTileWithOptions(
      localElectronSession("ready", ELECTRON.revision + 1),
      "tab-1",
      null,
      {
        client: NATIVE_CLIENT,
        inventoryReady: true,
        retryCrashedTab,
        supportsNativeBrowserShape: true,
        viewports: ownedViewport(SESSION_ID, "tab-1"),
        openTab,
        attachTab,
      },
    ),
  );

  expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
  expect(screen.queryByText("Couldn't show this tab.")).toBeNull();
  expect(streamClient.sessions).toHaveLength(0);
  expect(attachTab).toHaveBeenCalledExactlyOnceWith("tab-1");
  expect(openTab).not.toHaveBeenCalled();

  bindLocalElectronTab();
  view.rerender(
    sessionTileWithOptions(
      localElectronSession("ready", ELECTRON.revision + 1),
      "tab-1",
      null,
      {
        client: NATIVE_CLIENT,
        inventoryReady: true,
        retryCrashedTab,
        supportsNativeBrowserShape: true,
        viewports: ownedViewport(SESSION_ID, "tab-1"),
        openTab,
        attachTab,
      },
    ),
  );

  expect(screen.getByTestId("native-tab")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
  expect(streamClient.sessions).toHaveLength(0);
  expect(attachTab).toHaveBeenCalledExactlyOnceWith("tab-1");
  expect(openTab).not.toHaveBeenCalled();
  view.unmount();
});

it("keeps Retry after a local Electron crash recovery acknowledgement is refused", async () => {
  desk.windowId = "window-1";
  const streamClient = new ScreencastLineStreamClient(
    true,
    CURRENT_SCREENCAST_LINE,
  );
  hooks.client = streamClient;
  const session = localElectronSession("crashed", ELECTRON.revision);
  const retryCrashedTab = vi.fn(() => Promise.reject(new Error("refused")));
  const openTab = vi.fn();
  const attachTab = vi.fn(() => Promise.resolve());
  const view = renderPeekTile(
    sessionTileWithOptions(session, "tab-1", null, {
      client: NATIVE_CLIENT,
      inventoryReady: true,
      retryCrashedTab,
      supportsNativeBrowserShape: true,
      viewports: ownedViewport(SESSION_ID, "tab-1"),
      openTab,
      attachTab,
    }),
  );
  const retryButton = screen.getByRole("button", { name: "Retry" });

  fireEvent.click(retryButton);
  expect(retryButton).toHaveProperty("disabled", true);
  expect(retryCrashedTab).toHaveBeenCalledExactlyOnceWith(
    SESSION_ID,
    "tab-1",
    expect.any(String),
  );
  await vi.waitFor(() => expect(retryButton).toHaveProperty("disabled", false));

  expect(screen.getByText("Couldn't show this tab.")).toBeTruthy();
  expect(screen.queryByRole("status")).toBeNull();
  expect(screen.getByRole("button", { name: "Retry" })).toBe(retryButton);
  expect(screen.queryByRole("button", { name: "Reopen tab" })).toBeNull();
  expect(screen.queryByTestId("native-tab")).toBeNull();
  expect(streamClient.sessions).toHaveLength(0);
  expect(openTab).not.toHaveBeenCalled();
  expect(attachTab).not.toHaveBeenCalled();
  view.unmount();
});

it("resumes the picture as soon as inventory reports a headless tab ready, before the recovery acknowledgement", async () => {
  const streamClient = new ScreencastLineStreamClient(
    true,
    CURRENT_SCREENCAST_LINE,
  );
  hooks.client = streamClient;
  const crashed = sessionInfo({
    hostId: "host-test",
    sessionId: SESSION_ID,
    runtime: AWAKE,
    tabs: [tabInfo({ tabId: "tab-1", url: PAGE, status: "crashed" })],
  });
  const recovery = deferredVoid();
  const retryCrashedTab = vi.fn<
    (sessionId: string, tabId: string, viewerId: string) => Promise<void>
  >(() => recovery.promise);
  const view = renderPeekTile(
    sessionTileWithOptions(crashed, "tab-1", null, {
      client: VIEWER,
      inventoryReady: true,
      retryCrashedTab,
      supportsNativeBrowserShape: true,
      viewports: ownedViewport(SESSION_ID, "tab-1"),
    }),
  );
  expect(screen.getByText("Couldn't show this tab.")).toBeTruthy();
  expect(streamClient.sessions).toHaveLength(0);

  fireEvent.click(screen.getByRole("button", { name: "Retry" }));
  const viewerId = retryCrashedTab.mock.calls[0]?.[2];
  const ready = sessionInfo({
    ...crashed,
    tabs: [tabInfo({ tabId: "tab-1", url: PAGE, status: "ready" })],
  });
  view.rerender(
    sessionTileWithOptions(ready, "tab-1", null, {
      client: VIEWER,
      inventoryReady: true,
      retryCrashedTab,
      supportsNativeBrowserShape: true,
      viewports: ownedViewport(SESSION_ID, "tab-1"),
    }),
  );
  expect(streamClient.sessions).toHaveLength(1);

  recovery.resolve();
  await act(() => recovery.promise);
  expect(streamClient.sessions).toHaveLength(1);
  expect(retryCrashedTab).toHaveBeenCalledExactlyOnceWith(
    SESSION_ID,
    "tab-1",
    viewerId,
  );
  const recoveredStream = liveStream({ streamClient });
  open(recoveredStream);
  const recoveredFrame = paintFrame(recoveredStream);
  expect(recoveredFrame.getAttribute("src")).toBe(
    "data:image/jpeg;base64,AQID",
  );
  expect(screen.queryByText("Couldn't show this tab.")).toBeNull();
});

it("resubscribes once, on ready inventory, after a failed screencast crash recovers across a runtime revision", async () => {
  const streamClient = new ScreencastLineStreamClient(
    true,
    CURRENT_SCREENCAST_LINE,
  );
  hooks.client = streamClient;
  const sessionAtRevision = (revision: number, status: "ready" | "crashed") =>
    sessionInfo({
      hostId: "host-test",
      sessionId: SESSION_ID,
      runtime: { kind: "headless", revision },
      tabs: [tabInfo({ tabId: "tab-1", url: PAGE, status })],
    });
  const recovery = deferredVoid();
  const retryCrashedTab = vi.fn(() => recovery.promise);
  const view = renderPeekTile(
    sessionTileWithOptions(
      sessionAtRevision(AWAKE.revision, "ready"),
      "tab-1",
      null,
      {
        client: VIEWER,
        inventoryReady: true,
        retryCrashedTab,
        supportsNativeBrowserShape: true,
        viewports: ownedViewport(SESSION_ID, "tab-1"),
      },
    ),
  );
  const failedStream = liveStream({ streamClient });
  open(failedStream);
  failedStream.emitFatal("screencast failed");

  view.rerender(
    sessionTileWithOptions(
      sessionAtRevision(AWAKE.revision, "crashed"),
      "tab-1",
      null,
      {
        client: VIEWER,
        inventoryReady: true,
        retryCrashedTab,
        supportsNativeBrowserShape: true,
        viewports: ownedViewport(SESSION_ID, "tab-1"),
      },
    ),
  );
  fireEvent.click(screen.getByRole("button", { name: "Retry" }));
  expect(retryCrashedTab).toHaveBeenCalledExactlyOnceWith(
    SESSION_ID,
    "tab-1",
    expect.any(String),
  );
  expect(streamClient.sessions).toHaveLength(1);

  view.rerender(
    sessionTileWithOptions(
      sessionAtRevision(AWAKE.revision + 1, "ready"),
      "tab-1",
      null,
      {
        client: VIEWER,
        inventoryReady: true,
        retryCrashedTab,
        supportsNativeBrowserShape: true,
        viewports: ownedViewport(SESSION_ID, "tab-1"),
      },
    ),
  );
  expect(streamClient.sessions).toHaveLength(2);

  recovery.resolve();
  await act(() => recovery.promise);
  expect(streamClient.sessions).toHaveLength(2);
  expect(retryCrashedTab).toHaveBeenCalledExactlyOnceWith(
    SESSION_ID,
    "tab-1",
    expect.any(String),
  );
});

it("keeps the Show here note and opens no capture when this window owns the size but the tab is bound in another home window", () => {
  desk.windowId = "window-1";
  const streamClient = new ScreencastLineStreamClient(
    true,
    CURRENT_SCREENCAST_LINE,
  );
  hooks.client = streamClient;
  const session = sessionInfo({
    hostId: "host-test",
    sessionId: SESSION_ID,
    runtime: ELECTRON,
    openedBy: "user",
    tabs: [
      tabInfo({
        tabId: "tab-1",
        url: PAGE,
        status: "ready",
        boundWindowId: "window-home",
        nativePlacement: { locality: "home", deviceLabel: null },
      }),
    ],
  });
  renderPeekTile(
    sessionTileWithOptions(session, "tab-1", null, {
      client: NATIVE_CLIENT,
      inventoryReady: true,
      supportsNativeBrowserShape: true,
      viewports: ownedViewport(SESSION_ID, "tab-1"),
    }),
  );

  expect(screen.getByTestId("browser-tab-other-window")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Show here" })).toBeTruthy();
  expect(screen.queryByText("Couldn't show this tab.")).toBeNull();
  expect(streamClient.sessions).toHaveLength(0);
});

it("recovers a crashed headless tab with one tap when nobody holds the tab's size", async () => {
  const streamClient = new ScreencastLineStreamClient(
    true,
    CURRENT_SCREENCAST_LINE,
  );
  hooks.client = streamClient;
  const crashed = sessionInfo({
    hostId: "host-test",
    sessionId: SESSION_ID,
    runtime: AWAKE,
    tabs: [tabInfo({ tabId: "tab-1", url: PAGE, status: "crashed" })],
  });
  const retryCrashedTab = vi.fn<
    NonNullable<BrowserSessionsState["retryCrashedTab"]>
  >(() => Promise.resolve());
  renderPeekTile(
    sessionTileWithOptions(crashed, "tab-1", null, {
      client: VIEWER,
      inventoryReady: true,
      retryCrashedTab,
      supportsNativeBrowserShape: true,
      viewports: {},
    }),
  );

  const retryButton = screen.getByRole("button", { name: "Retry" });
  expect(retryButton).toHaveProperty("disabled", false);
  await act(async () => {
    fireEvent.click(retryButton);
    await retryCrashedTab.mock.results[0].value;
  });
  expect(retryCrashedTab).toHaveBeenCalledExactlyOnceWith(
    SESSION_ID,
    "tab-1",
    expect.any(String),
  );
});

it("resumes the picture on ready inventory after a refused Retry, with no crash flag left on a headless stream", async () => {
  const streamClient = new ScreencastLineStreamClient(
    true,
    CURRENT_SCREENCAST_LINE,
  );
  hooks.client = streamClient;
  const withStatus = (status: "crashed" | "ready", revision: number) =>
    sessionInfo({
      hostId: "host-test",
      sessionId: SESSION_ID,
      runtime: { kind: "headless", revision },
      tabs: [tabInfo({ tabId: "tab-1", url: PAGE, status })],
    });
  const retryCrashedTab = vi.fn(() => Promise.reject(new Error("refused")));
  const options = {
    client: VIEWER,
    inventoryReady: true,
    retryCrashedTab,
    supportsNativeBrowserShape: true,
    viewports: {},
  };
  const view = renderPeekTile(
    sessionTileWithOptions(
      withStatus("crashed", AWAKE.revision),
      "tab-1",
      null,
      options,
    ),
  );
  const retryButton = screen.getByRole("button", { name: "Retry" });
  fireEvent.click(retryButton);
  await vi.waitFor(() => expect(retryButton).toHaveProperty("disabled", false));
  expect(streamClient.sessions).toHaveLength(0);

  view.rerender(
    sessionTileWithOptions(
      withStatus("ready", AWAKE.revision),
      "tab-1",
      null,
      options,
    ),
  );
  expect(screen.queryByText("Couldn't show this tab.")).toBeNull();
  expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
  expect(streamClient.sessions).toHaveLength(1);
});

it("keeps replacement Retry pending when an older recovery acknowledgement arrives", async () => {
  const streamClient = new ScreencastLineStreamClient(
    true,
    CURRENT_SCREENCAST_LINE,
  );
  hooks.client = streamClient;
  const crashed = (
    sessionId: string,
    tabId: string,
    status: "crashed" | "ready",
  ) =>
    sessionInfo({
      hostId: "host-test",
      sessionId,
      runtime: AWAKE,
      tabs: [tabInfo({ tabId, url: PAGE, status })],
    });
  const oldRecovery = deferredVoid();
  const replacementRecovery = deferredVoid();
  let requestCount = 0;
  const retryCrashedTab = vi.fn(
    (_sessionId: string, _tabId: string, _viewerId: string) => {
      requestCount += 1;
      return requestCount === 1
        ? oldRecovery.promise
        : replacementRecovery.promise;
    },
  );
  const view = renderPeekTile(
    sessionTileWithOptions(
      crashed(SESSION_ID, "tab-1", "crashed"),
      "tab-1",
      null,
      {
        client: VIEWER,
        inventoryReady: true,
        retryCrashedTab,
        supportsNativeBrowserShape: true,
        viewports: ownedViewport(SESSION_ID, "tab-1"),
      },
    ),
  );
  expect(streamClient.sessions).toHaveLength(0);
  fireEvent.click(screen.getByRole("button", { name: "Retry" }));

  view.rerender(
    sessionTileWithOptions(
      crashed("session-2", "tab-2", "crashed"),
      "tab-2",
      null,
      {
        client: VIEWER,
        inventoryReady: true,
        retryCrashedTab,
        supportsNativeBrowserShape: true,
        viewports: ownedViewport("session-2", "tab-2"),
      },
    ),
  );
  const replacementRetry = screen.getByRole("button", { name: "Retry" });
  expect(replacementRetry).toHaveProperty("disabled", false);
  fireEvent.click(replacementRetry);
  expect(retryCrashedTab).toHaveBeenCalledTimes(2);
  expect(retryCrashedTab).toHaveBeenNthCalledWith(
    1,
    SESSION_ID,
    "tab-1",
    expect.any(String),
  );
  expect(retryCrashedTab).toHaveBeenNthCalledWith(
    2,
    "session-2",
    "tab-2",
    expect.any(String),
  );
  expect(streamClient.sessions).toHaveLength(0);

  expect(replacementRetry).toHaveProperty("disabled", true);
  expect(streamClient.sessions).toHaveLength(0);

  oldRecovery.resolve();
  await act(() => oldRecovery.promise);
  expect(screen.getByRole("button", { name: "Retry" })).toHaveProperty(
    "disabled",
    true,
  );
  expect(streamClient.sessions).toHaveLength(0);

  view.rerender(
    sessionTileWithOptions(
      crashed("session-2", "tab-2", "ready"),
      "tab-2",
      null,
      {
        client: VIEWER,
        inventoryReady: true,
        retryCrashedTab,
        supportsNativeBrowserShape: true,
        viewports: ownedViewport("session-2", "tab-2"),
      },
    ),
  );
  expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
  expect(streamClient.sessions).toHaveLength(1);
  replacementRecovery.resolve();
  await act(() => replacementRecovery.promise);
  expect(streamClient.sessions).toHaveLength(1);
  expect(streamClient.subscribes[0]).toMatchObject({
    method: "browser.screencast",
    params: {
      sessionId: "session-2",
      tabId: "tab-2",
    },
  });
  expect(screen.queryByText("Couldn't show this tab.")).toBeNull();
  const replacementImage = paintFrame(liveStream({ streamClient }));
  expect(replacementImage.getAttribute("src")).toBe(
    "data:image/jpeg;base64,AQID",
  );
  view.unmount();
});

it("replays a tap and typing held during wake with the same outcome as after open", () => {
  function inputAtHost(client: ScreencastLineStreamClient) {
    return client.sessions
      .flatMap((stream) => stream.sentFrames)
      .filter(
        ({ kind }) =>
          kind === "pointer" || kind === "keyboard" || kind === "insertText",
      )
      .map(({ armEpoch: _armEpoch, seq: _seq, ...input }) => input);
  }

  for (const action of [
    {
      perform: tap,
      // Nothing is painted to aim at, so a tap takes control and lands nothing.
      outcome: [
        {
          kind: "pointer",
          type: "wheel",
          deltaX: 0,
          deltaY: 0,
          castSequence: null,
          viewportEpoch: null,
        },
      ],
    },
    { perform: typeText, outcome: [{ kind: "insertText", text: "a" }] },
  ]) {
    const opened = mountFake(DORMANT, false);
    open(opened.stream);
    action.perform();
    grant(opened.stream);
    const afterOpen = inputAtHost(opened.streamClient);
    expect(afterOpen).toMatchObject(action.outcome);
    opened.view.unmount();

    for (const whileConnecting of [true, false]) {
      const waking = mountFake(DORMANT, false);
      if (!whileConnecting) open(waking.stream);
      action.perform();
      waking.view.rerender(tile(AWAKE));
      const active = liveStream(waking);
      if (whileConnecting || active !== waking.stream) open(active);
      if (
        active.sentFrames.some(
          ({ kind }) => kind === "arm" || kind === "preArm",
        )
      ) {
        grant(active);
      }

      expect.soft(inputAtHost(waking.streamClient)).toEqual(afterOpen);
      waking.view.unmount();
    }
  }
});

it("replaces a stopped viewer once and resets its state in either order", () => {
  const running = { kind: "headless", revision: 1 } as const;
  const sleeping = { kind: "dormant", revision: 2 } as const;
  for (const revisionFirst of [true, false]) {
    const { view, streamClient, stream } = mountFake(running, true);
    tap();
    grant(stream);
    emitDialogOpened(stream, 1);
    const controls = overlay();
    const changeRevision = () => view.rerender(tile(sleeping));

    if (revisionFirst) changeRevision();
    else end(stream);

    expect(streamClient.sessions).toEqual([stream]);
    expect(overlay()).toBe(controls);
    if (revisionFirst) end(stream);
    else changeRevision();

    expect(streamClient.sessions).toHaveLength(2);
    expect(stream.closed).toBe(true);
    expect(overlay()).not.toBe(controls);
    expect(screen.queryByText("Page dialog")).toBeNull();
    expect(screen.queryByRole("button", { name: /^Release/ })).toBeNull();
    view.unmount();
  }
});

it("does not retry a viewer that ends under the same revision it reopened under", () => {
  const { view, streamClient, stream } = mountFake(DORMANT, true);
  act(() => stream.emitStatus("reconnecting"));

  view.rerender(tile(AWAKE));
  open(stream);
  end(stream);

  expect(streamClient.sessions).toEqual([stream]);
});

it("sends no WebSocket close during a wake", async () => {
  const { factory, sockets } = makeStubSocketFactory();
  hooks.client = makeStubSocketStreamClient(factory);
  const view = renderPeekTile(tile(DORMANT));
  await act(() => vi.advanceTimersByTimeAsync(0));
  expect(sockets).toHaveLength(1);
  const socket = sockets[0];
  const close = vi.spyOn(socket, "close");
  act(() => completeHandshake(socket));
  expect(subscribeFrame(socket)).toMatchObject({
    kind: "subscribe",
    method: "browser.screencast",
  });

  view.rerender(tile(AWAKE));

  expect(close).not.toHaveBeenCalled();
  view.unmount();
  expect(close).toHaveBeenCalledWith(1000, "closed-by-caller");
});

it.each(["batched", "version first", "stop first"])(
  "retries the same tile when the stream stops and the host version changes (%s)",
  (order) => {
    const row = {
      ...mockLocalHostEntry,
      hostId: "host-test",
      version: "1.0.0",
    };
    const host = installHostRow(row);
    const { streamClient, stream } = mountFake(AWAKE, true);
    const reportVersion = (): void => host.report({ ...row, version: "2.0.0" });

    if (order === "batched") {
      act(() => {
        stream.emit({ kind: "complete", hasBinaryPayload: false }, null);
        reportVersion();
      });
    } else {
      if (order === "version first") act(reportVersion);
      else end(stream);
      expect(streamClient.sessions).toEqual([stream]);
      if (order === "version first") end(stream);
      else act(reportVersion);
    }

    expect(streamClient.sessions).toHaveLength(2);
    const next = liveStream({ streamClient });
    end(next);
    act(reportVersion);
    expect(streamClient.sessions).toHaveLength(2);
  },
);

const ELECTRON = { kind: "electron", revision: 1 } as const;
const SESSION_ID = "session-1";

function localElectronSession(
  status: "crashed" | "ready",
  revision: number,
): BrowserSessionInfo {
  return sessionInfo({
    hostId: "host-test",
    sessionId: SESSION_ID,
    runtime: { kind: "electron", revision },
    tabs: [tabInfo({ tabId: "tab-1", url: PAGE, status })],
  });
}

function bindLocalElectronTab(): void {
  desk.windowId = "window-1";
  desk.binding = {
    hostId: "host-test",
    sessionId: SESSION_ID,
    tabId: "tab-1",
    registrationId: "native-1",
    control: vi.fn(async () => {}),
    bindSurface: vi.fn(),
  };
}

function elsewhereTileOpenedBy(
  openedBy: BrowserSessionOpener,
  reopenTabHere: BrowserReopenTabHere | null,
  deviceLabel: string | null,
) {
  return tileWith(ELECTRON, {
    reopenTabHere,
    nativePlacement: { locality: "remote", deviceLabel },
    openedBy,
  });
}

/** A session the person opened: the only kind Continue is offered on. */
function elsewhereTile(
  reopenTabHere: BrowserReopenTabHere | null,
  deviceLabel: string | null,
) {
  return elsewhereTileOpenedBy("user", reopenTabHere, deviceLabel);
}

function mountElsewhereOpenedBy(
  openedBy: BrowserSessionOpener,
  reopenTabHere: BrowserReopenTabHere | null,
  deviceLabel: string | null,
) {
  const mounted = mountFake(ELECTRON, true);
  mounted.view.rerender(
    elsewhereTileOpenedBy(openedBy, reopenTabHere, deviceLabel),
  );
  end(mounted.stream);
  return mounted;
}

function mountElsewhere(
  reopenTabHere: BrowserReopenTabHere | null,
  deviceLabel: string | null,
) {
  return mountElsewhereOpenedBy("user", reopenTabHere, deviceLabel);
}

/** A `reopenTabHere` whose answer the test settles itself. */
function pendingReopen() {
  const calls: Array<readonly [string, string, string | null]> = [];
  const settle: {
    resolve: (outcome: BrowserReopenTabHereOutcome) => void;
    reject: (error: Error) => void;
  } = {
    resolve: () => undefined,
    reject: () => undefined,
  };
  const reopenTabHere: BrowserReopenTabHere = (sessionId, tabId, window) => {
    calls.push([sessionId, tabId, window]);
    return new Promise<BrowserReopenTabHereOutcome>((resolve, reject) => {
      settle.resolve = resolve;
      settle.reject = reject;
    });
  };
  return { calls, settle, reopenTabHere };
}

function pressContinue(label: string): void {
  fireEvent.click(screen.getByRole("button", { name: label }));
}

async function confirmReload(): Promise<void> {
  fireEvent.click(screen.getByRole("button", { name: "Reload and continue" }));
  await act(() => Promise.resolve());
}

it("names the device a tab is open on and offers Continue here only when the host offers it", () => {
  mountElsewhere(pendingReopen().reopenTabHere, "Studio Mac");

  expect(screen.getByText("Open on Studio Mac")).toBeTruthy();
  expect(screen.getByText("Continuing reloads the page.")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Continue here" })).toBeTruthy();
});

it.each([null, "   "])(
  "uses neutral wording and never the host's name for device label %j",
  (deviceLabel) => {
    mountElsewhere(pendingReopen().reopenTabHere, deviceLabel);

    expect(
      screen.getByText("Open in the desktop app on another device"),
    ).toBeTruthy();
    const surface = screen.getByTestId("browser-native-elsewhere");
    expect(within(surface).queryByText(/Studio Mac/)).toBeNull();
  },
);

it.each([false, true])(
  "offers no Continue on a session an agent opened and keeps today's explanation (phone app: %s)",
  (phone) => {
    setMobileApp(phone);
    const { calls, reopenTabHere } = pendingReopen();
    mountElsewhereOpenedBy("agent", reopenTabHere, "Studio Mac");

    expect(screen.queryByTestId("browser-native-elsewhere")).toBeNull();
    expect(screen.queryByRole("button", { name: /Continue/ })).toBeNull();
    expect(screen.getByText("Open natively")).toBeTruthy();
    expect(
      screen.getByText(
        /^This tab is open in the Traycer desktop app on .+, so it can't be streamed here\.$/,
      ),
    ).toBeTruthy();
    expect(calls).toEqual([]);
  },
);

it("keeps today's text and shows no button when the host does not offer reopenTabHere", () => {
  mountElsewhere(null, "Studio Mac");

  expect(screen.getByText("Open natively")).toBeTruthy();
  expect(screen.queryByRole("button", { name: /Continue/ })).toBeNull();
  expect(screen.queryByText("Open on Studio Mac")).toBeNull();
});

it("shows no Open on until the stream has answered complete", () => {
  const { view } = mountFake(ELECTRON, true);

  view.rerender(elsewhereTile(pendingReopen().reopenTabHere, "Studio Mac"));

  expect(screen.queryByTestId("browser-native-elsewhere")).toBeNull();
});

it("says Continue on phone in the phone app", () => {
  setMobileApp(true);
  mountElsewhere(pendingReopen().reopenTabHere, "Studio Mac");

  expect(
    screen.getByRole("button", { name: "Continue on phone" }),
  ).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Continue here" })).toBeNull();
  pressContinue("Continue on phone");
  expect(screen.getByText("Continue on phone?")).toBeTruthy();
});

it("asks first, says the page reloads, and sends nothing on Cancel", () => {
  const { calls, reopenTabHere } = pendingReopen();
  mountElsewhere(reopenTabHere, "Studio Mac");

  pressContinue("Continue here");

  expect(calls).toEqual([]);
  expect(screen.getByText("Continue here?")).toBeTruthy();
  expect(
    screen.getByText(
      "The page reloads here and stays here. Anything not saved on it is lost.",
    ),
  ).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect(calls).toEqual([]);
  expect(screen.queryByText("Continue here?")).toBeNull();
});

it("sends one reopenTabHere with a null window for a viewer, spinning and disabled while pending", async () => {
  const { calls, settle, reopenTabHere } = pendingReopen();
  mountElsewhere(reopenTabHere, "Studio Mac");
  pressContinue("Continue here");

  await confirmReload();

  expect(calls).toEqual([[SESSION_ID, "tab-1", null]]);
  await act(() => vi.advanceTimersByTimeAsync(0));
  expect(screen.getByRole("button", { name: "Continue here" })).toHaveProperty(
    "disabled",
    true,
  );
  expect(screen.getByTestId("browser-continue-here-spinner")).toBeTruthy();
  await act(() => {
    settle.resolve({
      ok: true,
      sessionId: SESSION_ID,
      tabId: "tab-1",
      runtimeKind: "electron",
      alreadyReachable: true,
    });
    return Promise.resolve();
  });
  expect(screen.queryByRole("alert")).toBeNull();
  await act(() => vi.advanceTimersByTimeAsync(0));
  expect(screen.queryByTestId("browser-continue-here-spinner")).toBeNull();
  expect(screen.getByRole("button", { name: "Continue here" })).toHaveProperty(
    "disabled",
    false,
  );
});

it.each([
  ["not_owner", "Only the person who owns this browser can continue it here."],
  ["tab_not_found", "This tab is no longer open."],
  [
    "agent_busy_timeout",
    "An agent is still using this tab. Try again in a moment.",
  ],
  ["no_runtime", "This tab can't open here right now. Try again in a moment."],
] as const)(
  "shows its own message for the refusal %s",
  async (reason, text) => {
    const { settle, reopenTabHere } = pendingReopen();
    mountElsewhere(reopenTabHere, "Studio Mac");
    pressContinue("Continue here");
    await confirmReload();

    await act(() => {
      settle.resolve({ ok: false, reason });
      return Promise.resolve();
    });

    expect(screen.getByRole("alert").textContent).toBe(text);
    expect(screen.queryByTestId("browser-continue-here-spinner")).toBeNull();
  },
);

function ReopenInFlight() {
  const count = useIsMutatingOf({
    mutationKey: browserMutationKeys.reopenTabHere(SESSION_ID, "tab-1"),
  });
  return <div data-testid="reopen-in-flight">{count}</div>;
}

it("runs Continue here as the tab's reopen mutation, in flight until the host answers", async () => {
  const { settle, reopenTabHere } = pendingReopen();
  const mounted = mountElsewhere(reopenTabHere, "Studio Mac");
  mounted.view.rerender(
    <>
      {elsewhereTile(reopenTabHere, "Studio Mac")}
      <ReopenInFlight />
    </>,
  );
  expect(screen.getByTestId("reopen-in-flight").textContent).toBe("0");

  pressContinue("Continue here");
  await confirmReload();
  await act(() => vi.advanceTimersByTimeAsync(0));
  expect(screen.getByTestId("reopen-in-flight").textContent).toBe("1");

  await act(async () => {
    settle.resolve({ ok: false, reason: "tab_not_found" });
    await Promise.resolve();
  });
  await act(() => vi.advanceTimersByTimeAsync(0));
  expect(screen.getByTestId("reopen-in-flight").textContent).toBe("0");
  expect(screen.getByText("This tab is no longer open.")).toBeTruthy();
});

it("tells the reader to try again once reconnected when the request is rejected", async () => {
  const { settle, reopenTabHere } = pendingReopen();
  mountElsewhere(reopenTabHere, "Studio Mac");
  pressContinue("Continue here");
  await confirmReload();

  await act(() => {
    settle.reject(new Error("Browser sessions stream closed."));
    return Promise.resolve();
  });

  expect(screen.getByRole("alert").textContent).toBe(
    "Connection lost. Try again once reconnected.",
  );
  expect(screen.queryByTestId("browser-continue-here-spinner")).toBeNull();
});

it("streams the page again, not Open on, once the session's runtime moves to headless", () => {
  const { stream, streamClient, view } = mountElsewhere(
    pendingReopen().reopenTabHere,
    "Studio Mac",
  );
  expect(screen.getByText("Open on Studio Mac")).toBeTruthy();

  view.rerender(
    tileWith(
      { kind: "headless", revision: 2 },
      {
        reopenTabHere: pendingReopen().reopenTabHere,
        nativePlacement: null,
        openedBy: "user",
      },
    ),
  );

  expect(streamClient.sessions).toHaveLength(2);
  expect(stream.closed).toBe(true);
  expect(screen.queryByText("Open on Studio Mac")).toBeNull();
  expect(screen.queryByRole("button", { name: "Continue here" })).toBeNull();
  expect(overlay()).toBeTruthy();
});

it("resolves a dormant sibling tab's Open on label from its holding sibling when complete", () => {
  setMobileApp(true);
  const streamClient = new ScreencastLineStreamClient(
    true,
    CURRENT_SCREENCAST_LINE,
  );
  hooks.client = streamClient;
  const session = sessionInfo({
    hostId: "host-test",
    runtime: ELECTRON,
    openedBy: "user",
    tabs: [
      tabInfo({
        tabId: "tab-1",
        url: PAGE,
        status: "ready",
        boundWindowId: "window-b",
        nativePlacement: { locality: "remote", deviceLabel: "Studio Mac" },
      }),
      tabInfo({
        tabId: "tab-2",
        url: PAGE,
        status: "dormant",
        boundWindowId: null,
        nativePlacement: null,
      }),
    ],
  });
  renderPeekTile(
    sessionTile(session, "tab-2", pendingReopen().reopenTabHere, VIEWER),
  );
  end(liveStream({ streamClient }));

  expect(screen.getByText("Open on Studio Mac")).toBeTruthy();
  expect(
    screen.queryByText("Open in the desktop app on another device"),
  ).toBeNull();
  expect(
    screen.getByRole("button", { name: "Continue on phone" }),
  ).toBeTruthy();
});

it("shows Open elsewhere in desktop chrome when reopenTabHere is offered and Open natively when it is not", () => {
  setMobileApp(false);
  mountElsewhere(pendingReopen().reopenTabHere, "Studio Mac");
  expect(screen.getByTestId("browser-native-elsewhere")).toBeTruthy();
  expect(screen.getByText("Open elsewhere")).toBeTruthy();
  expect(screen.queryByText("Open natively")).toBeNull();

  cleanup();
  mountElsewhere(null, "Studio Mac");
  expect(screen.queryByTestId("browser-native-elsewhere")).toBeNull();
  expect(screen.getByText("Open natively")).toBeTruthy();
  expect(screen.queryByText("Open elsewhere")).toBeNull();
});

const ACCEPTED_WINDOW = "window-remote";
const ACCEPTED_DESKTOP: TileClient = {
  canMaterializeElectron: true,
  remoteDesktopAcceptance: {
    desktopWindowId: ACCEPTED_WINDOW,
    accepted: true,
    refusalReason: null,
  },
};

/** The streamed tile of a one-tab session, on `client` in window `windowId`. */
function mountStreamedOn({
  windowId,
  client,
  runtime,
  openedBy,
  reopenTabHere,
}: {
  readonly windowId: string | null;
  readonly client: TileClient;
  readonly runtime: BrowserSessionInfo["runtime"];
  readonly openedBy: BrowserSessionOpener;
  readonly reopenTabHere: BrowserReopenTabHere | null;
}) {
  desk.windowId = windowId;
  hooks.client = new ScreencastLineStreamClient(true, CURRENT_SCREENCAST_LINE);
  const session = sessionInfo({
    hostId: "host-test",
    runtime,
    openedBy,
    tabs: [
      tabInfo({
        url: PAGE,
        status: runtime.kind === "dormant" ? "dormant" : "ready",
      }),
    ],
  });
  return renderPeekTile(sessionTile(session, "tab-1", reopenTabHere, client));
}

it("offers Continue here on a tab streamed from home to a desktop the host accepted, and brings the page back as a real tab here", async () => {
  const { calls, settle, reopenTabHere } = pendingReopen();
  const view = mountStreamedOn({
    windowId: ACCEPTED_WINDOW,
    client: ACCEPTED_DESKTOP,
    runtime: AWAKE,
    openedBy: "user",
    reopenTabHere,
  });
  expect(overlay()).toBeTruthy();

  pressContinue("Continue here");
  expect(calls).toEqual([]);
  expect(
    screen.getByText(
      "The page reloads here and stays here. Anything not saved on it is lost.",
    ),
  ).toBeTruthy();
  await confirmReload();

  expect(calls).toEqual([[SESSION_ID, "tab-1", ACCEPTED_WINDOW]]);
  expect(screen.getByRole("button", { name: "Continue here" })).toHaveProperty(
    "disabled",
    true,
  );
  expect(screen.getByTestId("browser-continue-here-spinner")).toBeTruthy();

  await act(() => {
    settle.resolve({
      ok: true,
      sessionId: SESSION_ID,
      tabId: "tab-1",
      runtimeKind: "electron",
      alreadyReachable: false,
    });
    return Promise.resolve();
  });
  desk.binding = {
    hostId: "host-test",
    sessionId: SESSION_ID,
    tabId: "tab-1",
    registrationId: "native-1",
    control: vi.fn(async () => {}),
    bindSurface: vi.fn(),
  };
  view.rerender(
    sessionTile(
      sessionInfo({
        hostId: "host-test",
        runtime: { kind: "electron", revision: 3 },
        openedBy: "user",
        tabs: [
          tabInfo({
            url: PAGE,
            status: "ready",
            boundWindowId: ACCEPTED_WINDOW,
          }),
        ],
      }),
      "tab-1",
      reopenTabHere,
      ACCEPTED_DESKTOP,
    ),
  );

  expect(screen.getByTestId("native-tab")).toBeTruthy();
  expect(
    screen.queryByRole("button", { name: "Browser screencast controls" }),
  ).toBeNull();
  expect(screen.queryByRole("button", { name: "Continue here" })).toBeNull();
});

it("never offers it on a session an agent opened, below 2.5, on a desktop the host has not accepted, on the home computer's own desktop, or for a session not running headless", async () => {
  const offered = pendingReopen().reopenTabHere;
  const cases: ReadonlyArray<
    readonly [
      string | null,
      TileClient,
      BrowserSessionInfo["runtime"],
      BrowserSessionOpener,
      BrowserReopenTabHere | null,
    ]
  > = [
    [ACCEPTED_WINDOW, ACCEPTED_DESKTOP, AWAKE, "user", null],
    [ACCEPTED_WINDOW, ACCEPTED_DESKTOP, AWAKE, "agent", offered],
    [
      ACCEPTED_WINDOW,
      {
        canMaterializeElectron: false,
        remoteDesktopAcceptance: {
          desktopWindowId: ACCEPTED_WINDOW,
          accepted: false,
          refusalReason: "host_disallows_remote_runtime",
        },
      },
      AWAKE,
      "user",
      offered,
    ],
    [
      ACCEPTED_WINDOW,
      { ...ACCEPTED_DESKTOP, canMaterializeElectron: false },
      AWAKE,
      "user",
      offered,
    ],
    [
      "window-a",
      { canMaterializeElectron: true, remoteDesktopAcceptance: null },
      AWAKE,
      "user",
      offered,
    ],
    [
      ACCEPTED_WINDOW,
      {
        canMaterializeElectron: true,
        remoteDesktopAcceptance: {
          desktopWindowId: ACCEPTED_WINDOW,
          accepted: false,
          refusalReason: "host_disallows_remote_runtime",
        },
      },
      AWAKE,
      "user",
      offered,
    ],
    [ACCEPTED_WINDOW, ACCEPTED_DESKTOP, DORMANT, "user", offered],
  ];
  for (const [windowId, client, runtime, openedBy, reopenTabHere] of cases) {
    cleanup();
    mountStreamedOn({ windowId, client, runtime, openedBy, reopenTabHere });
    await act(() => Promise.resolve());

    expect(overlay()).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Continue here" })).toBeNull();
  }
});

it("toasts a refused Continue here from the streamed tile and stops spinning", async () => {
  const toastError = vi.spyOn(toast, "error");
  const { settle, reopenTabHere } = pendingReopen();
  mountStreamedOn({
    windowId: ACCEPTED_WINDOW,
    client: ACCEPTED_DESKTOP,
    runtime: AWAKE,
    openedBy: "user",
    reopenTabHere,
  });
  pressContinue("Continue here");
  await confirmReload();

  await act(() => {
    settle.resolve({ ok: false, reason: "agent_busy_timeout" });
    return Promise.resolve();
  });

  expect(toastError).toHaveBeenCalledWith(
    "An agent is still using this tab. Try again in a moment.",
  );
  await act(() => vi.advanceTimersByTimeAsync(0));
  expect(screen.queryByTestId("browser-continue-here-spinner")).toBeNull();
  toastError.mockRestore();
});
