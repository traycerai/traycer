import "../../../../__tests__/test-browser-apis";
import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
} from "@testing-library/react";
import { renderPeekTile } from "@/components/browser-tile/__tests__/browser-peek-tile-render";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  clearScreencastOwner,
  FakeStreamClient,
  hostDirectoryEntryModule,
  hostStreamClientForModule,
  liveStream as fixtureLiveStream,
  PEEK_NODE,
  streamAuthRevalidatorModule,
  tabHostIdModule,
  type FakeStreamSession,
} from "@/components/browser-tile/__tests__/browser-peek-tile-stream-fixture";
import {
  BrowserPeekTile,
  type BrowserPeekNode,
} from "@/components/browser-tile/browser-peek-tile";
import { DEFAULT_BROWSER_TILE_URL } from "@/lib/browser-view/browser-tile-defaults";

/**
 * Phone (`browserView: null`) and web (no runner host) shells drive a
 * streamed tab: they subscribe as `tile`, arm on the first press, and send
 * pointer, text and navigation frames.
 */
interface DrivingShell {
  readonly name: string;
  readonly runnerHost: { readonly browserView: null } | null;
}

const DRIVING_SHELLS: readonly DrivingShell[] = [
  { name: "web", runnerHost: null },
  { name: "phone", runnerHost: { browserView: null } },
];

const shellState = vi.hoisted(() => ({
  runnerHost: null as { readonly browserView: null } | null,
}));

const hookState = vi.hoisted(() => ({
  streamClient: null as FakeStreamClient | null,
  visible: true,
}));

vi.mock("@/providers/use-runner-host", () => ({
  useRunnerHostOrNull: () => shellState.runnerHost,
}));

vi.mock("@/components/epic-canvas/hooks/use-tab-host-id", () =>
  tabHostIdModule(),
);

vi.mock("@/hooks/host/use-host-directory-entry", () =>
  hostDirectoryEntryModule(),
);

vi.mock("@/hooks/host/use-host-stream-client-for", () =>
  hostStreamClientForModule(hookState),
);

vi.mock("@/lib/host/stream-auth-revalidator", () =>
  streamAuthRevalidatorModule(),
);

const startPageClient = vi.hoisted(() => ({
  requestWithSignal: (method: string) => {
    if (method !== "resources.listLocalServers") {
      return Promise.reject(new Error(`unexpected method ${method}`));
    }
    return Promise.resolve({ servers: [] });
  },
  getActiveHostId: () => "host-test",
}));

vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => ({
    requestWithSignal: startPageClient.requestWithSignal,
    request: startPageClient.requestWithSignal,
    requestWithResponseTimeout: startPageClient.requestWithSignal,
    getActiveHostId: startPageClient.getActiveHostId,
  }),
  useHostDirectoryEntryForHostId: () => ({ kind: "local" }),
}));

vi.mock("@/hooks/host/use-reactive-host-readiness", () => ({
  useReactiveHostReadiness: () => ({ canExecute: true, hostId: "host-test" }),
}));

function liveStream(): FakeStreamSession {
  return fixtureLiveStream(hookState);
}

function subscribedRole(): unknown {
  const subscribe = hookState.streamClient?.subscribes.at(-1);
  if (subscribe === undefined) throw new Error("expected a subscribe");
  const params = subscribe.params;
  if (typeof params !== "object" || params === null) {
    throw new Error("expected subscribe params");
  }
  return Reflect.get(params, "role");
}

function framesOfKind(
  stream: FakeStreamSession,
  kind: string,
): Array<Record<string, unknown>> {
  return stream.sentFrames.filter((frame) => frame.kind === kind);
}

function renderTile(node: BrowserPeekNode): void {
  renderPeekTile(
    <BrowserPeekTile
      scope={{ kind: "epic", epicId: "epic-1" }}
      visible={hookState.visible}
      onConvertToPip={() => {}}
      onRequestNewTab={null}
      onRequestCloseTab={null}
      node={node}
      completeMeans="ended"
    />,
  );
}

function overlayButton(): HTMLElement {
  return screen.getByRole("button", { name: "Browser screencast controls" });
}

/** A painted frame, so a pointer has a surface to normalize against. */
function presentFrame(stream: FakeStreamSession): void {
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
  const image = screen.getByAltText<HTMLImageElement>("Browser screencast");
  vi.spyOn(image, "getBoundingClientRect").mockReturnValue(
    new DOMRect(0, 0, 800, 600),
  );
  fireEvent.load(image);
}

function emitArmed(stream: FakeStreamSession): void {
  act(() => {
    stream.emit({ kind: "armed", hasBinaryPayload: false, armEpoch: 1 }, null);
  });
}

describe.each(DRIVING_SHELLS)("BrowserPeekTile on a $name shell", (shell) => {
  beforeEach(() => {
    shellState.runnerHost = shell.runnerHost;
    hookState.visible = true;
    hookState.streamClient = new FakeStreamClient(true);
    clearScreencastOwner();
  });

  afterEach(() => {
    cleanup();
    clearScreencastOwner();
    vi.restoreAllMocks();
  });

  it("subscribes as tile and drives the tab from the first press", () => {
    renderTile(PEEK_NODE);
    const stream = liveStream();

    expect(subscribedRole()).toBe("tile");
    expect(screen.queryByText("View only")).toBeNull();
    expect(screen.queryByText(/You are watching this tab/)).toBeNull();
    expect(screen.queryByTestId("browser-screencast-view")).toBeNull();
    expect(
      screen.getByText(
        /(?:Click|Tap) the screencast to control this browser tab\./,
      ),
    ).toBeTruthy();
    expect(
      screen.getByRole("textbox", { name: "Browser address" }),
    ).toHaveProperty("disabled", false);
    expect(screen.getByRole("textbox", { name: "Browser IME input" })).not.toBe(
      null,
    );

    presentFrame(stream);
    fireEvent.pointerDown(overlayButton(), {
      pointerId: 1,
      clientX: 400,
      clientY: 300,
      button: 0,
      buttons: 1,
    });

    expect(framesOfKind(stream, "arm")).toEqual([
      { kind: "arm", hasBinaryPayload: false, armEpoch: 1 },
    ]);
    // A cold press only asks to arm. The pointer frame waits until the host
    // grants the epoch, and the buffered down is not a finished gesture.
    expect(framesOfKind(stream, "pointer")).toEqual([]);

    emitArmed(stream);
    fireEvent.pointerDown(overlayButton(), {
      pointerId: 2,
      clientX: 120,
      clientY: 80,
      button: 0,
      buttons: 1,
    });

    expect(framesOfKind(stream, "pointer")).toEqual([
      expect.objectContaining({
        kind: "pointer",
        type: "down",
        button: "left",
        armEpoch: 1,
      }),
    ]);

    fireEvent.compositionEnd(
      screen.getByRole("textbox", { name: "Browser IME input" }),
      { data: "hi" },
    );
    expect(framesOfKind(stream, "insertText")).toEqual([
      expect.objectContaining({
        kind: "insertText",
        text: "hi",
        armEpoch: 1,
      }),
    ]);

    act(() => {
      stream.emit(
        {
          kind: "navState",
          hasBinaryPayload: false,
          url: "https://example.com/page",
          canGoBack: true,
          canGoForward: true,
          loading: false,
        },
        null,
      );
    });
    expect(screen.getByRole("button", { name: "Back" })).toHaveProperty(
      "disabled",
      false,
    );
    expect(screen.getByRole("button", { name: "Forward" })).toHaveProperty(
      "disabled",
      false,
    );
    expect(screen.getByRole("button", { name: "Reload" })).toHaveProperty(
      "disabled",
      false,
    );

    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    fireEvent.click(screen.getByRole("button", { name: "Forward" }));
    fireEvent.click(screen.getByRole("button", { name: "Reload" }));
    const address = screen.getByRole("textbox", { name: "Browser address" });
    fireEvent.change(address, {
      target: { value: "https://example.com/driven" },
    });
    const form = address.closest("form");
    if (form === null) throw new Error("expected the address form");
    fireEvent.submit(form);

    expect(framesOfKind(stream, "goBack")).toEqual([
      expect.objectContaining({ kind: "goBack", armEpoch: 1 }),
    ]);
    expect(framesOfKind(stream, "goForward")).toEqual([
      expect.objectContaining({ kind: "goForward", armEpoch: 1 }),
    ]);
    expect(framesOfKind(stream, "reload")).toEqual([
      expect.objectContaining({ kind: "reload", armEpoch: 1 }),
    ]);
    const navigations = framesOfKind(stream, "navigate");
    expect(navigations).toHaveLength(1);
    const url = navigations[0]?.url;
    expect(typeof url === "string" && url.includes("example.com/driven")).toBe(
      true,
    );
  });

  it("shows the Start Page at the default URL", async () => {
    renderTile({ ...PEEK_NODE, initialUrl: DEFAULT_BROWSER_TILE_URL });

    expect(subscribedRole()).toBe("tile");
    await waitFor(() => {
      expect(screen.getByText("Local servers")).toBeTruthy();
    });
    expect(screen.queryByText("View only")).toBeNull();
    expect(screen.queryByTestId("browser-screencast-view")).toBeNull();
    expect(
      screen.getByRole("textbox", { name: "Browser address" }),
    ).toHaveProperty("disabled", false);
  });
});
