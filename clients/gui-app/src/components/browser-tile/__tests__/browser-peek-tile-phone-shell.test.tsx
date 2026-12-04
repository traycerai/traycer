import "../../../../__tests__/test-browser-apis";
import { act, cleanup, fireEvent, screen } from "@testing-library/react";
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
import { BrowserPeekTile } from "@/components/browser-tile/browser-peek-tile";
import type { IRunnerHost } from "@traycer-clients/shared/platform/runner-host";
import { createFakeRunnerHost } from "../../../../__tests__/create-fake-runner-host";

/**
 * Web (no runner host) and phone (a runner host with `browserView: null`) both
 * subscribe as a driving tile. The phone case is a coarse-pointer touch: the tap finishes
 * before the host grants the arm, and the grant replays it.
 */
interface DrivingShell {
  readonly name: string;
  readonly runnerHost: IRunnerHost | null;
  readonly coarse: boolean;
  readonly hint: string;
}

const DRIVING_SHELLS: readonly DrivingShell[] = [
  {
    name: "web",
    runnerHost: null,
    coarse: false,
    hint: "Click the screencast to control this browser tab.",
  },
  {
    name: "phone",
    runnerHost: createFakeRunnerHost({ hasLocalHost: false }),
    coarse: true,
    hint: "Tap the screencast to control this browser tab.",
  },
];

const shellState = vi.hoisted(() => ({
  runnerHost: null as IRunnerHost | null,
  coarse: false,
}));

const hookState = vi.hoisted(() => ({
  streamClient: null as FakeStreamClient | null,
  visible: true,
}));

vi.mock("@/providers/use-runner-host", () => ({
  useRunnerHostOrNull: () => shellState.runnerHost,
}));

vi.mock("@/hooks/ui/use-coarse-pointer", () => ({
  useCoarsePointer: () => shellState.coarse,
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

function renderTile(): void {
  renderPeekTile(
    <BrowserPeekTile
      scope={{ kind: "epic", epicId: "epic-1" }}
      visible={hookState.visible}
      onConvertToPip={() => {}}
      onRequestNewTab={null}
      onRequestCloseTab={null}
      node={PEEK_NODE}
      completeMeans="ended"
    />,
  );
}

function overlayButton(): HTMLElement {
  return screen.getByRole("button", { name: "Browser screencast controls" });
}

function imeInput(): HTMLElement {
  return screen.getByRole("textbox", { name: "Browser IME input" });
}

/** A painted frame, so a touch has a surface to normalize against. */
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
    shellState.coarse = shell.coarse;
    hookState.visible = true;
    hookState.streamClient = new FakeStreamClient(true);
    clearScreencastOwner();
  });

  afterEach(() => {
    cleanup();
    clearScreencastOwner();
    vi.restoreAllMocks();
  });

  it("subscribes as a driving tile", () => {
    renderTile();

    expect(subscribedRole()).toBe("tile");
    expect(screen.queryByText("View only")).toBeNull();
    expect(screen.queryByText(/You are watching this tab/)).toBeNull();
    expect(screen.queryByTestId("browser-screencast-view")).toBeNull();
    expect(screen.getByText(shell.hint)).toBeTruthy();
    expect(
      screen.getByRole("textbox", { name: "Browser address" }),
    ).toHaveProperty("disabled", false);
  });
});

describe("BrowserPeekTile on a phone shell", () => {
  beforeEach(() => {
    shellState.runnerHost = createFakeRunnerHost({ hasLocalHost: false });
    shellState.coarse = true;
    hookState.visible = true;
    hookState.streamClient = new FakeStreamClient(true);
    clearScreencastOwner();
  });

  afterEach(() => {
    cleanup();
    clearScreencastOwner();
    vi.restoreAllMocks();
  });

  it("replays a touch tap that finished before the host granted control", () => {
    renderTile();
    const stream = liveStream();
    presentFrame(stream);
    const button = overlayButton();
    const touch = {
      pointerId: 3,
      pointerType: "touch" as const,
      clientX: 400,
      clientY: 300,
      button: 0,
      detail: 0,
    };

    fireEvent.pointerDown(button, { ...touch, buttons: 1 });
    fireEvent.pointerUp(button, { ...touch, buttons: 0 });

    expect(framesOfKind(stream, "arm")).toEqual([
      { kind: "arm", hasBinaryPayload: false, armEpoch: 1 },
    ]);
    expect(framesOfKind(stream, "pointer")).toEqual([]);

    emitArmed(stream);

    expect(framesOfKind(stream, "pointer").map((frame) => frame.type)).toEqual([
      "down",
      "up",
    ]);
    expect(
      framesOfKind(stream, "pointer").every((frame) => frame.armEpoch === 1),
    ).toBe(true);
    expect(document.activeElement).toBe(imeInput());
  });
});
