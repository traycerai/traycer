import "../../../../__tests__/test-browser-apis";
import {
  hostDirectoryEntryModule,
  runnerOpenExternalLinkModule,
  streamAuthRevalidatorModule,
  tabHostIdModule,
} from "./browser-peek-tile-module-mocks";
import { cleanup, act } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { HostStreamRpcRegistry } from "@traycer/protocol/host/registry";
import type {
  BrowserSessionInfo,
  BrowserTabInfo,
} from "@traycer/protocol/host/browser/contracts";
import type { IHostStreamClient } from "@traycer-clients/shared/host-transport/host-stream-client";
import { resetHostConnectionRegistryForTest } from "@traycer-clients/shared/host-client/host-connection-registry";
import {
  CURRENT_SCREENCAST_LINE,
  ScreencastLineStreamClient,
} from "./browser-peek-tile-stream-fixture";
import { BrowserSessionsContext } from "@/components/epic-canvas/renderers/browser-sessions-context";
import type {
  BrowserSessionsState,
  RemoteDesktopAcceptance,
} from "@/lib/browser-view/sessions/browser-sessions-coordinator";
import type { ElectronTabBinding } from "@/lib/browser-view/sessions/electron-tab-directory";
import {
  sessionInfo,
  tabInfo,
} from "@/lib/browser-view/sessions/__tests__/browser-session-test-kit";
import { clearAllBrowserPeekFrames } from "@/lib/browser-view/sessions/peek-frame-cache";
import {
  notePersonTileOpening,
  takePersonTileOpening,
} from "@/lib/browser-view/tiles/person-tile-opening";
import { BrowserTabTile } from "../browser-tab-tile";
import { renderPeekTile } from "./browser-peek-tile-render";
const hooks = vi.hoisted(() => ({
  client: null as IHostStreamClient<HostStreamRpcRegistry> | null,
}));
/** This renderer's desktop window and its native binding. */
const desk = vi.hoisted(() => ({
  binding: null as ElectronTabBinding | null,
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
      status: "reachable" as const,
      hostLabel: "Studio Mac",
      unavailability: null,
      basis: "directory" as const,
      hostKind: "unknown" as const,
    }),
  }),
);
vi.mock("@/lib/windows/desktop-window-id", () => ({
  useDesktopWindowId: () => "window-1",
}));
vi.mock("@/lib/browser-view/sessions/electron-tab-directory", () => ({
  useElectronTabBindingOnHost: () => desk.binding,
}));
vi.mock("../agent-browser-tile", () => ({
  ElectronTabSurface: () => <div data-testid="native-tab" />,
}));

const INSTANCE_ID = "instance-1";

interface Shown {
  readonly runtime: BrowserSessionInfo["runtime"]["kind"];
  readonly status: BrowserTabInfo["status"];
  readonly connectionGeneration: number;
  readonly remoteDesktopAcceptance: RemoteDesktopAcceptance | null;
}

/** A tab whose page is live headless, on a desktop that can take it. */
const LIVE_HEADLESS: Shown = {
  runtime: "headless",
  status: "ready",
  connectionGeneration: 1,
  remoteDesktopAcceptance: null,
};

const attachTab = vi.fn<BrowserSessionsState["attachTab"]>(() =>
  Promise.resolve(),
);
const moveTab = vi.fn<BrowserSessionsState["moveTab"]>(() => Promise.resolve());

function tile(shown: Shown) {
  const session = sessionInfo({
    hostId: "host-test",
    openedBy: "user",
    runtime: { kind: shown.runtime, revision: 1 },
    tabs: [tabInfo({ url: "http://localhost:3000", status: shown.status })],
  });
  const sessions: BrowserSessionsState = {
    hostId: session.hostId,
    lifecycle: "live",
    inventoryReady: true,
    canMaterializeElectron: true,
    remoteDesktopAcceptance: shown.remoteDesktopAcceptance,
    remoteDesktopPlacementPending: false,
    reopenTabHere: null,
    openTabOnWindow: () => Promise.reject(new Error("not used")),
    prepareOpenTabOnWindow: () => {
      throw new Error("not used");
    },
    connectionGeneration: shown.connectionGeneration,
    items: [session],
    viewports: {},
    errorMessage: null,
    retry: vi.fn(),
    openTab: vi.fn(),
    prepareOpenTab: vi.fn(),
    closeTab: vi.fn(),
    attachTab,
    moveTab,
    setViewport: vi.fn(),
    reportViewport: vi.fn(),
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
          tabId: "tab-1",
          instanceId: INSTANCE_ID,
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

function personOpens(): void {
  act(() => notePersonTileOpening(INSTANCE_ID));
}

beforeEach(() => {
  vi.useFakeTimers();
  hooks.client = new ScreencastLineStreamClient(true, CURRENT_SCREENCAST_LINE);
  attachTab.mockClear();
  moveTab.mockClear();
});

afterEach(() => {
  cleanup();
  takePersonTileOpening(INSTANCE_ID);
  hooks.client = null;
  desk.binding = null;
  clearAllBrowserPeekFrames();
  resetHostConnectionRegistryForTest();
  vi.useRealTimers();
});

it.each(["before the tile mounts", "while the tile is on screen"])(
  "moves a live headless tab once when the person opens it %s",
  (when) => {
    if (when === "before the tile mounts") personOpens();
    const view = renderPeekTile(tile(LIVE_HEADLESS));
    if (when === "while the tile is on screen") personOpens();
    view.rerender(tile(LIVE_HEADLESS));

    expect(moveTab).toHaveBeenCalledExactlyOnceWith("tab-1");
  },
);

it("asks nothing for a tile nobody opened, across a remount and a new connection", () => {
  const view = renderPeekTile(tile(LIVE_HEADLESS));
  view.unmount();
  const remounted = renderPeekTile(tile(LIVE_HEADLESS));
  remounted.rerender(tile({ ...LIVE_HEADLESS, connectionGeneration: 2 }));

  expect(moveTab).not.toHaveBeenCalled();
});

it("does not ask again when an opened tile is remounted", () => {
  personOpens();
  renderPeekTile(tile(LIVE_HEADLESS)).unmount();
  renderPeekTile(tile(LIVE_HEADLESS));

  expect(moveTab).toHaveBeenCalledExactlyOnceWith("tab-1");
});

it("moves an opened sleeping tab without waking it where its browser is first", () => {
  personOpens();
  const view = renderPeekTile(tile({ ...LIVE_HEADLESS, status: "dormant" }));
  view.rerender(tile({ ...LIVE_HEADLESS, status: "dormant" }));

  expect(moveTab).toHaveBeenCalledExactlyOnceWith("tab-1");
  expect(attachTab).not.toHaveBeenCalled();
});

it("wakes a tab opened on screen here when the host kept it headless and it sleeps later", async () => {
  const view = renderPeekTile(tile(LIVE_HEADLESS));
  personOpens();
  await act(async () => {});
  expect(attachTab).not.toHaveBeenCalled();

  view.rerender(tile({ ...LIVE_HEADLESS, status: "dormant" }));

  expect(attachTab).toHaveBeenCalledExactlyOnceWith("tab-1");
  expect(moveTab).toHaveBeenCalledExactlyOnceWith("tab-1");
});

it.each([
  { tileIs: "still open", closed: false, attaches: 1 },
  { tileIs: "closed", closed: true, attaches: 0 },
])(
  "wakes a sleeping tab $attaches time(s) when its move is refused and the tile is $tileIs",
  async ({ closed, attaches }) => {
    const answer = Promise.withResolvers<void>();
    moveTab.mockReturnValueOnce(answer.promise);
    personOpens();
    const view = renderPeekTile(tile({ ...LIVE_HEADLESS, status: "dormant" }));
    expect(attachTab).not.toHaveBeenCalled();

    if (closed) view.unmount();
    answer.reject(new Error("refused"));
    await act(() => answer.promise.catch(() => undefined));

    expect(attachTab).toHaveBeenCalledTimes(attaches);
  },
);

it("only wakes a sleeping tab nobody opened", () => {
  renderPeekTile(tile({ ...LIVE_HEADLESS, status: "dormant" }));

  expect(attachTab).toHaveBeenCalledExactlyOnceWith("tab-1");
  expect(moveTab).not.toHaveBeenCalled();
});

it.each([
  { waited: 10_000, moves: 1 },
  { waited: 10_001, moves: 0 },
])(
  "moves $moves time(s) when an opened tab's browser is placed after $waited ms",
  async ({ waited, moves }) => {
    personOpens();
    const view = renderPeekTile(
      tile({ ...LIVE_HEADLESS, runtime: "dormant", status: "dormant" }),
    );
    expect(moveTab).not.toHaveBeenCalled();

    await act(() => vi.advanceTimersByTimeAsync(waited));
    view.rerender(tile(LIVE_HEADLESS));

    expect(moveTab).toHaveBeenCalledTimes(moves);
  },
);

it("spends an opening on a native tab, so a later move to headless asks nothing", () => {
  desk.binding = {
    hostId: "host-test",
    sessionId: "session-1",
    tabId: "tab-1",
    registrationId: "native-1",
    control: vi.fn(async () => {}),
    bindSurface: vi.fn(),
  };
  personOpens();
  const view = renderPeekTile(tile({ ...LIVE_HEADLESS, runtime: "electron" }));
  expect(moveTab).not.toHaveBeenCalled();

  desk.binding = null;
  view.rerender(tile(LIVE_HEADLESS));

  expect(moveTab).not.toHaveBeenCalled();
  expect(takePersonTileOpening(INSTANCE_ID)).toBe(false);
});

it("asks nothing for a tab opened on an accepted remote desktop", () => {
  personOpens();
  renderPeekTile(
    tile({
      ...LIVE_HEADLESS,
      remoteDesktopAcceptance: {
        desktopWindowId: "window-1",
        accepted: true,
        refusalReason: null,
      },
    }),
  );

  expect(moveTab).not.toHaveBeenCalled();
});
