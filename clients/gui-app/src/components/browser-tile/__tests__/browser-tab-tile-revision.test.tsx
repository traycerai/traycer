import "../../../../__tests__/test-browser-apis";
import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { HostStreamRpcRegistry } from "@traycer/protocol/host/registry";
import type { BrowserSessionInfo } from "@traycer/protocol/host/browser/contracts";
import type { IHostStreamClient } from "@traycer-clients/shared/host-transport/host-stream-client";
import {
  CURRENT_SCREENCAST_LINE,
  emitDialogOpened,
  hostDirectoryEntryModule,
  liveStream,
  runnerOpenExternalLinkModule,
  ScreencastLineStreamClient,
  streamAuthRevalidatorModule,
  tabHostIdModule,
  type FakeStreamSession,
} from "./browser-peek-tile-stream-fixture";
import {
  completeHandshake,
  makeStubSocketFactory,
  makeStubSocketStreamClient,
  subscribeFrame,
} from "@traycer-clients/shared/host-transport/__testing__/stub-stream-socket";
import { BrowserSessionsContext } from "@/components/epic-canvas/renderers/browser-sessions-context";
import type { BrowserSessionsState } from "@/lib/browser-view/sessions/browser-sessions-coordinator";
import {
  sessionInfo,
  tabInfo,
} from "@/lib/browser-view/sessions/__tests__/browser-session-test-kit";
import { resetHostConnectionRegistryForTest } from "@traycer-clients/shared/host-client/host-connection-registry";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { installHostRow } from "@/hooks/host/__tests__/installed-host-row";
import { BrowserTabTile } from "../browser-tab-tile";
import { renderPeekTile } from "./browser-peek-tile-render";

const hooks = vi.hoisted(() => ({
  client: null as IHostStreamClient<HostStreamRpcRegistry> | null,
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
      status: "reachable",
      hostLabel: "Studio Mac",
      unavailability: null,
      basis: "directory",
      hostKind: "unknown",
    }),
  }),
);
vi.mock("@/lib/windows/desktop-window-id", () => ({
  useDesktopWindowId: () => null,
}));
vi.mock("@/lib/browser-view/sessions/electron-tab-directory", () => ({
  useElectronTabBindingOnHost: () => null,
}));
vi.mock("../agent-browser-tile", () => ({ ElectronTabSurface: () => null }));

const PAGE = "http://localhost:3000";
const DORMANT = { kind: "dormant", revision: 1 } as const;
const AWAKE = { kind: "headless", revision: 2 } as const;

function tile(runtime: BrowserSessionInfo["runtime"]) {
  const session = sessionInfo({
    hostId: "host-test",
    runtime,
    tabs: [
      tabInfo({
        url: PAGE,
        status: runtime.kind === "dormant" ? "dormant" : "ready",
      }),
    ],
  });
  const sessions: BrowserSessionsState = {
    hostId: session.hostId,
    lifecycle: "live",
    inventoryReady: true,
    canMaterializeElectron: false,
    remoteDesktopAcceptance: null,
    remoteDesktopPlacementPending: false,
    reopenTabHere: null,
    openTabOnWindow: () => Promise.reject(new Error("not used")),
    prepareOpenTabOnWindow: () => {
      throw new Error("not used");
    },
    connectionGeneration: 1,
    items: [session],
    viewports: {},
    errorMessage: null,
    retry: vi.fn(),
    openTab: vi.fn(),
    prepareOpenTab: vi.fn(),
    closeTab: vi.fn(),
    attachTab: vi.fn(),
    moveTab: vi.fn(),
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
});

afterEach(() => {
  cleanup();
  hooks.client = null;
  resetHostConnectionRegistryForTest();
  vi.useRealTimers();
});

it("keeps the live subscription, control and open dialog when the tab wakes", () => {
  const { view, streamClient, stream } = mountFake(DORMANT, true);
  tap();
  grant(stream);
  emitDialogOpened(stream, 1);
  const dialog = screen.getByText("Page dialog");
  const release = screen.getByRole("button", { name: "Release control" });

  view.rerender(tile(AWAKE));

  expect(streamClient.sessions).toEqual([stream]);
  expect(stream.closed).toBe(false);
  expect(screen.getByText("Page dialog")).toBe(dialog);
  expect(screen.getByRole("button", { name: "Release control" })).toBe(release);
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
      outcome: ["down", "up"].map((type) => ({
        kind: "pointer",
        type,
        castSequence: null,
        viewportEpoch: null,
      })),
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
    expect(
      screen.queryByRole("button", { name: "Release control" }),
    ).toBeNull();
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
