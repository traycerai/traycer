import "../../../../__tests__/test-browser-apis";
import {
  hostDirectoryEntryModule,
  runnerOpenExternalLinkModule,
  streamAuthRevalidatorModule,
  tabHostIdModule,
} from "./browser-peek-tile-module-mocks";
import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import type { ComponentProps, ReactElement } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { HostStreamRpcRegistry } from "@traycer/protocol/host/registry";
import type {
  BrowserSessionInfo,
  BrowserTabInfo,
} from "@traycer/protocol/host/browser/contracts";
import type { BrowserViewportState } from "@traycer/protocol/host/browser/viewport";
import type { IHostStreamClient } from "@traycer-clients/shared/host-transport/host-stream-client";
import { resetHostConnectionRegistryForTest } from "@traycer-clients/shared/host-client/host-connection-registry";
import {
  CURRENT_SCREENCAST_LINE,
  liveStream,
  ScreencastLineStreamClient,
} from "./browser-peek-tile-stream-fixture";
import { renderPeekTile } from "./browser-peek-tile-render";
import {
  BrowserSessionsContext,
  type BrowserSessionsState,
} from "@/components/epic-canvas/renderers/browser-sessions-context";
import type { ElectronTabBinding } from "@/lib/browser-view/sessions/electron-tab-directory";
import {
  sessionInfo,
  tabInfo,
} from "@/lib/browser-view/sessions/__tests__/browser-session-test-kit";
import { clearAllBrowserPeekFrames } from "@/lib/browser-view/sessions/peek-frame-cache";
import { BrowserTabTile } from "../browser-tab-tile";
import type { ElectronTabSurface } from "../agent-browser-tile";
import type { BrowserViewportPresentation } from "../use-browser-viewport";

const hooks = vi.hoisted(() => ({
  client: null as IHostStreamClient<HostStreamRpcRegistry> | null,
}));
/** This renderer's desktop window and its native binding, where a test is a desktop. */
const desk = vi.hoisted(() => ({
  windowId: null as string | null,
  binding: null as ElectronTabBinding | null,
}));
/** Every size the native surface was told to draw its page at, per render. */
const drawn = vi.hoisted(
  () => [] as Array<BrowserViewportPresentation["guestViewport"]>,
);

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
      status: "reachable" as const,
      hostLabel: "Studio Mac",
      unavailability: null,
      basis: "directory" as const,
      hostKind: "unknown" as const,
    }),
  }),
);
vi.mock("@/lib/windows/desktop-window-id", () => ({
  useDesktopWindowId: () => desk.windowId,
  readDesktopWindowId: () => desk.windowId,
}));
vi.mock("@/lib/browser-view/sessions/electron-tab-directory", () => ({
  useElectronTabBindingOnHost: () => desk.binding,
}));
// The native page needs a desktop bridge; its viewport hook is the real one,
// called the way the real surface calls it.
vi.mock("../agent-browser-tile", async () => {
  const { useBrowserViewport } = await import("../use-browser-viewport");
  function NativeSurface(props: ComponentProps<typeof ElectronTabSurface>) {
    const viewport = useBrowserViewport({
      hostId: props.binding.hostId,
      sessionId: props.node.sessionId,
      tabId: props.binding.tabId,
      instanceId: props.node.instanceId,
      visible: props.visible,
      disabled: false,
      pageZoom: 1,
      native: true,
      registrationId: props.binding.registrationId,
    });
    if (viewport.controller !== null) drawn.push(viewport.guestViewport);
    return (
      <div
        data-testid="native-tab"
        onPointerDownCapture={viewport.onInteraction}
      >
        <div ref={viewport.areaRef}>
          <div ref={viewport.scrollRef} />
        </div>
      </div>
    );
  }
  return { ElectronTabSurface: NativeSurface };
});

const WINDOW = "window-1";
const INSTANCE = "instance-1";
const HERE = JSON.stringify([WINDOW, INSTANCE]);
const PHONE = JSON.stringify(["phone", "phone-tile"]);
const PANE = { width: 1000, height: 700 };
const FIT = { mode: "fit" } as const;
const FIXED = { mode: "fixed", width: 800, height: 600 } as const;

/** What the tile is shown at one moment: the inventory and this client. */
interface Scene {
  readonly live: boolean;
  readonly generation: number;
  readonly nativeClient: boolean;
  readonly runtime: BrowserSessionInfo["runtime"];
  readonly tabStatus: BrowserTabInfo["status"];
  readonly boundWindowId: string | null;
  readonly openedBy: BrowserSessionInfo["openedBy"];
  readonly nativePlacement: BrowserTabInfo["nativePlacement"];
  /** Whether the host offers Continue here. */
  readonly offersReopen: boolean;
  readonly agentDriven: boolean;
  readonly visible: boolean;
  /** `false` while the inventory is back and the tab's viewport is not. */
  readonly viewportKnown: boolean;
  readonly holder: string | null;
  readonly intent: BrowserViewportState["intent"];
  readonly applied: BrowserViewportState["applied"];
}

const NATIVE: Scene = {
  live: true,
  generation: 1,
  nativeClient: true,
  runtime: { kind: "electron", revision: 1 },
  tabStatus: "ready",
  boundWindowId: WINDOW,
  openedBy: "agent",
  nativePlacement: null,
  offersReopen: false,
  agentDriven: false,
  visible: true,
  viewportKnown: true,
  holder: null,
  intent: FIT,
  applied: null,
};

function mountTile(initial: Scene) {
  let scene = initial;
  const reportViewport = vi.fn<BrowserSessionsState["reportViewport"]>();
  const moveTab = vi.fn(() => Promise.resolve());
  const attachTab = vi.fn(() => Promise.resolve());
  const retryCrashedTab = vi.fn(() => Promise.resolve());
  const reopenTabHere = vi.fn<
    NonNullable<BrowserSessionsState["reopenTabHere"]>
  >((sessionId, tabId) =>
    Promise.resolve({
      ok: true,
      sessionId,
      tabId,
      runtimeKind: "electron",
      alreadyReachable: false,
    }),
  );
  const tree = (): ReactElement => {
    const session = sessionInfo({
      hostId: "host-test",
      runtime: scene.runtime,
      openedBy: scene.openedBy,
      tabs: [
        tabInfo({
          url: "http://localhost:3000",
          status: scene.tabStatus,
          boundWindowId: scene.boundWindowId,
          nativePlacement: scene.nativePlacement,
          agentDriven: scene.agentDriven,
        }),
      ],
    });
    const viewport: BrowserViewportState = {
      sessionId: session.sessionId,
      tabId: "tab-1",
      intent: scene.intent,
      applied: scene.applied,
      revision: 1,
      source: "user",
      fitOwnerId: scene.holder,
      touch: false,
    };
    const sessions: BrowserSessionsState = {
      hostId: "host-test",
      lifecycle: scene.live ? "live" : "reconnecting",
      inventoryReady: scene.live,
      connectionGeneration: scene.generation,
      items: scene.live ? [session] : [],
      viewports: scene.live && scene.viewportKnown ? { "tab-1": viewport } : {},
      supportsNativeBrowserShape: true,
      canMaterializeElectron: scene.nativeClient,
      remoteDesktopAcceptance: null,
      remoteDesktopPlacementPending: false,
      reopenTabHere: scene.offersReopen ? reopenTabHere : null,
      retryCrashedTab,
      errorMessage: null,
      retry: () => undefined,
      openTab: () => Promise.reject(new Error("not used")),
      prepareOpenTab: () => {
        throw new Error("not used");
      },
      openTabOnWindow: () => Promise.reject(new Error("not used")),
      prepareOpenTabOnWindow: () => {
        throw new Error("not used");
      },
      closeTab: () => Promise.resolve(),
      attachTab,
      moveTab,
      setViewport: () => Promise.resolve(),
      reportViewport,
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
            hostId: "host-test",
            sessionId: session.sessionId,
            tabId: "tab-1",
            instanceId: INSTANCE,
            viewportPreset: "responsive",
          }}
          visible={scene.visible}
          pageSessionId="page-1"
          onRequestClose={() => undefined}
          persistViewportPreset={null}
          onOpenLinkInNewTile={null}
          onRequestNewTab={null}
          onNativeTileFocused={null}
          onConvertToPip={null}
        />
      </BrowserSessionsContext.Provider>
    );
  };
  const view = renderPeekTile(tree());
  const show = (patch: Partial<Scene>): void => {
    scene = { ...scene, ...patch };
    view.rerender(tree());
  };
  const reports = () => reportViewport.mock.calls.map(([report]) => report);
  return {
    show,
    moveTab,
    retryCrashedTab,
    reports,
    /** The `claim` flag of every report since the last reset. */
    claims: () => reports().map((report) => report.claim),
    asked: () => reports().filter((report) => report.claim),
    forget: () => reportViewport.mockClear(),
    lose: () => show({ live: false }),
    /** The stream is back: a new connection, and nothing reported yet. */
    comeBack: (patch: Partial<Scene>) => {
      reportViewport.mockClear();
      drawn.length = 0;
      show({ ...patch, live: true, generation: scene.generation + 1 });
    },
  };
}

/** A person opens the tab here and the host names this tile as its holder. */
function openHeldHere(initial: Scene) {
  const tile = mountTile(initial);
  expect(tile.claims()).toEqual([true]);
  tile.show({ holder: HERE });
  return tile;
}

function openThenPhoneHolds(initial: Scene) {
  const tile = openHeldHere(initial);
  tile.show({ holder: PHONE });
  return tile;
}

function openThenNobodyHolds(initial: Scene) {
  const tile = openThenPhoneHolds(initial);
  tile.show({ holder: null });
  return tile;
}

function press(): void {
  fireEvent.pointerDown(screen.getByTestId("native-tab"));
}

beforeEach(() => {
  desk.windowId = WINDOW;
  desk.binding = {
    hostId: "host-test",
    sessionId: "session-1",
    tabId: "tab-1",
    registrationId: "native-1",
    control: vi.fn(async () => {}),
    bindSurface: vi.fn(),
  };
  hooks.client = new ScreencastLineStreamClient(true, CURRENT_SCREENCAST_LINE);
  drawn.length = 0;
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(
    PANE.width,
  );
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(
    PANE.height,
  );
  // Somebody has used this window, so a tile that becomes active was opened.
  fireEvent.keyDown(window, { key: "Shift" });
  clearAllBrowserPeekFrames();
});

afterEach(() => {
  cleanup();
  clearAllBrowserPeekFrames();
  hooks.client = null;
  desk.windowId = null;
  desk.binding = null;
  resetHostConnectionRegistryForTest();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

it("only reports from a returning desktop tile when a phone held the tab", () => {
  const tile = openThenPhoneHolds(NATIVE);
  tile.lose();
  tile.comeBack({});

  expect(tile.claims()).toEqual([false]);
});

it("claims once for a tile that held the tab at Fit and finds nobody holding it", () => {
  const tile = openHeldHere(NATIVE);
  tile.lose();
  tile.comeBack({ holder: null });
  expect(tile.asked()).toHaveLength(1);

  tile.show({ holder: HERE });

  expect(tile.asked()).toHaveLength(1);
});

it("only reports when nobody held the tab, and does not draw the page at the pane's size meanwhile", () => {
  const phoneSize = { width: 390, height: 844 };
  const tile = openThenNobodyHolds({
    ...NATIVE,
    applied: { ...phoneSize, dpr: 1 },
  });
  tile.lose();
  tile.comeBack({});

  expect(tile.claims()).toEqual([false]);
  expect(drawn.length).toBeGreaterThan(0);
  for (const guestViewport of drawn)
    expect(guestViewport).toMatchObject(phoneSize);
});

it("claims for a tile hidden and shown again during the loss, as a real opening", () => {
  const tile = openThenPhoneHolds(NATIVE);
  tile.lose();
  tile.show({ visible: false });
  tile.show({ visible: true });
  tile.comeBack({});

  expect(tile.claims()).toEqual([true]);
});

it("claims again after a loss that left its claim unanswered, on a tab nobody holds", () => {
  const tile = mountTile(NATIVE);
  expect(tile.claims()).toEqual([true]);
  tile.lose();
  tile.comeBack({});

  expect(tile.claims()).toEqual([true]);
});

it("never claims when the viewport entry that names the phone arrives after the inventory", () => {
  const tile = openHeldHere(NATIVE);
  tile.lose();
  tile.comeBack({ viewportKnown: false });
  expect(tile.asked()).toEqual([]);

  tile.show({ viewportKnown: true, holder: PHONE });

  expect(tile.claims()).toEqual([false]);
});

it("claims from neither the streamed tile nor the native one when the tab is back dormant and the phone holds it", () => {
  const binding = desk.binding;
  const tile = openHeldHere(NATIVE);
  tile.lose();
  desk.binding = null;
  tile.comeBack({ tabStatus: "dormant", holder: PHONE });
  expect(
    screen.getByRole("button", { name: "Browser screencast controls" }),
  ).toBeTruthy();
  expect(screen.queryByTestId("native-tab")).toBeNull();
  expect(tile.claims()).toEqual([false]);

  tile.forget();
  desk.binding = binding;
  tile.show({ tabStatus: "ready" });

  expect(screen.getByTestId("native-tab")).toBeTruthy();
  expect(tile.claims()).toEqual([false]);
});

it("only reports when this desktop held the tab at a fixed size", () => {
  const tile = openHeldHere(NATIVE);
  tile.show({ intent: FIXED });
  tile.lose();
  tile.comeBack({ holder: null });

  expect(tile.claims()).toEqual([false]);
});

it("claims Fit once the agent's step ends for a press made before the loss", () => {
  vi.spyOn(document, "hasFocus").mockReturnValue(false);
  const tile = mountTile({ ...NATIVE, agentDriven: true, intent: FIXED });
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
  press();
  expect(tile.asked()).toEqual([]);
  tile.lose();
  tile.comeBack({});
  expect(tile.asked()).toEqual([]);
  tile.forget();

  tile.show({ agentDriven: false });

  expect(tile.claims()).toEqual([true]);
});

it.each([
  { step: "no step is running", agentDriven: false },
  { step: "the running step has ended", agentDriven: true },
])(
  "asks for Fit on an agent's tab it held, back at the agent's size, once $step",
  ({ agentDriven }) => {
    const tile = openHeldHere(NATIVE);
    tile.lose();
    tile.comeBack({ holder: null, intent: FIXED, agentDriven });
    if (agentDriven) {
      expect(tile.asked()).toEqual([]);
      tile.show({ agentDriven: false });
    }

    expect(tile.asked()).toHaveLength(1);
  },
);

it("only reports on a person's tab it held at Fit that is back at a fixed size", () => {
  const tile = openHeldHere({ ...NATIVE, openedBy: "user" });
  tile.lose();
  tile.comeBack({ holder: null, intent: FIXED });

  expect(tile.claims()).toEqual([false]);
});

it("claims from the surface built by Reopen tab after a loss", async () => {
  vi.useFakeTimers();
  const tile = openThenPhoneHolds(NATIVE);
  tile.lose();
  desk.binding = null;
  tile.comeBack({});
  await act(() => vi.advanceTimersByTimeAsync(10_000));
  expect(tile.asked()).toEqual([]);
  tile.forget();

  fireEvent.click(screen.getByRole("button", { name: "Reopen tab" }));

  expect(tile.claims()).toEqual([true]);
});

it("claims from the surface built by Show here after a loss", async () => {
  const binding = desk.binding;
  const tile = openThenPhoneHolds(NATIVE);
  tile.lose();
  desk.binding = null;
  tile.comeBack({ boundWindowId: "window-2" });
  expect(tile.claims()).toEqual([]);

  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Show here" }));
    await tile.moveTab.mock.results[0]?.value;
  });
  desk.binding = binding;
  tile.show({ boundWindowId: WINDOW });

  expect(tile.claims()).toEqual([true]);
});

it("claims from the surface built after Retry on a tab that came back crashed", async () => {
  const tile = openHeldHere(NATIVE);
  tile.lose();
  tile.comeBack({ tabStatus: "crashed", holder: PHONE });
  expect(tile.asked()).toEqual([]);

  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await tile.retryCrashedTab.mock.results[0]?.value;
  });
  tile.forget();
  tile.show({ tabStatus: "ready" });

  expect(tile.claims()).toEqual([true]);
});

it("claims from the surface built after Continue here, after a loss", async () => {
  const binding = desk.binding;
  const tile = openThenPhoneHolds({ ...NATIVE, openedBy: "user" });
  tile.lose();
  desk.binding = null;
  tile.comeBack({
    offersReopen: true,
    boundWindowId: "window-2",
    nativePlacement: { locality: "remote", deviceLabel: null },
  });
  fireEvent.click(screen.getByRole("button", { name: "Continue here" }));
  await act(async () => {
    fireEvent.click(
      screen.getByRole("button", { name: "Reload and continue" }),
    );
    await Promise.resolve();
  });
  tile.forget();
  desk.binding = binding;
  tile.show({
    offersReopen: false,
    boundWindowId: WINDOW,
    nativePlacement: null,
  });

  expect(tile.claims()).toEqual([true]);
});

it.each([
  { order: "with the first state", later: false },
  { order: "one update after the first state", later: true },
])(
  "still asks for the tab when the streamed viewer is rebuilt $order after a loss",
  ({ later }) => {
    desk.binding = null;
    const streamClient = new ScreencastLineStreamClient(
      true,
      CURRENT_SCREENCAST_LINE,
    );
    hooks.client = streamClient;
    const tile = openHeldHere({
      ...NATIVE,
      nativeClient: false,
      runtime: { kind: "headless", revision: 1 },
      boundWindowId: null,
    });
    const ended = liveStream({ streamClient });
    act(() => ended.emit({ kind: "complete", hasBinaryPayload: false }, null));
    tile.lose();

    const rebuilt = { runtime: { kind: "headless", revision: 2 } } as const;
    if (later) {
      tile.comeBack({ holder: null });
      expect(streamClient.sessions).toHaveLength(1);
      expect(tile.asked()).toEqual([]);
      tile.show(rebuilt);
    } else {
      tile.comeBack({ ...rebuilt, holder: null });
    }

    expect(streamClient.sessions).toHaveLength(2);
    expect(tile.asked()).toHaveLength(1);
  },
);

it("does not take the tab when a new runtime revision rebuilds an ended streamed viewer after a loss", () => {
  desk.windowId = null;
  desk.binding = null;
  const streamClient = new ScreencastLineStreamClient(
    true,
    CURRENT_SCREENCAST_LINE,
  );
  hooks.client = streamClient;
  const tile = mountTile({
    ...NATIVE,
    nativeClient: false,
    runtime: { kind: "headless", revision: 1 },
    boundWindowId: null,
  });
  expect(tile.claims()).toEqual([true]);
  tile.show({ holder: PHONE });
  const ended = liveStream({ streamClient });
  act(() => ended.emit({ kind: "complete", hasBinaryPayload: false }, null));
  tile.lose();

  tile.comeBack({ runtime: { kind: "headless", revision: 2 } });

  expect(streamClient.sessions).toHaveLength(2);
  expect(tile.claims().length).toBeGreaterThan(0);
  expect(tile.asked()).toEqual([]);
});

it("does not claim after an agent's step on a tile that came back to a tab nobody held", () => {
  const tile = openThenNobodyHolds(NATIVE);
  tile.lose();
  tile.comeBack({});

  tile.show({ agentDriven: true, intent: FIXED });
  tile.show({ agentDriven: false });

  expect(tile.asked()).toEqual([]);
});

it("claims at once for a tile a person opens, with no loss", () => {
  const tile = mountTile({ ...NATIVE, holder: PHONE });

  expect(tile.claims()).toEqual([true]);
});

it("claims at once when a person presses an agent's tab, with no loss", () => {
  vi.spyOn(document, "hasFocus").mockReturnValue(false);
  const tile = mountTile({ ...NATIVE, agentDriven: true, holder: PHONE });
  expect(tile.asked()).toEqual([]);
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
  tile.forget();

  press();

  expect(tile.claims()).toEqual([true]);
});
