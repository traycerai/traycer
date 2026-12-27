/**
 * A press on the tile's own touch UI (a selection handle, the selection bar,
 * the iOS link menu) is not a touch on the page: it never reaches the overlay
 * button's native-touch path, whose touchStart would dismiss the very
 * selection or menu being pressed. The phone's Back clears the selection on
 * the page, and the layer offers nothing while the page refuses input.
 */
import "../../../../__tests__/test-browser-apis";
import {
  hostDirectoryEntryModule,
  hostStreamClientForModule,
  runnerOpenExternalLinkModule,
  streamAuthRevalidatorModule,
  tabHostIdModule,
} from "@/components/browser-tile/__tests__/browser-peek-tile-module-mocks";
import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import type { ReactElement, ReactNode } from "react";
import {
  RouterContextProvider,
  createMemoryHistory,
  createRootRoute,
  createRouter,
} from "@tanstack/react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DeliverableResizeObserver } from "@/__tests__/deliverable-resize-observer";
import { renderPeekTile } from "@/components/browser-tile/__tests__/browser-peek-tile-render";
import {
  CURRENT_SCREENCAST_LINE,
  PEEK_NODE,
  ScreencastLineStreamClient,
  liveStream,
  peekSessions,
  type FakeStreamClient,
  type FakeStreamSession,
} from "@/components/browser-tile/__tests__/browser-peek-tile-stream-fixture";
import { BrowserPeekTile } from "@/components/browser-tile/browser-peek-tile";
import {
  BrowserSessionsContext,
  type BrowserSessionsState,
} from "@/components/epic-canvas/renderers/browser-sessions-context";
import {
  browserScreencastClientFrameSchema,
  type BrowserScreencastServerFrame,
} from "@traycer/protocol/host/browser/contracts";
import { browserTabId } from "@/lib/browser-tab-identity";
import { setMobileAppPlatform } from "@/lib/mobile-app";
import type { ISystemBackHost } from "@traycer-clients/shared/platform/runner-host";
import { createFakeRunnerHost } from "../../../../__tests__/create-fake-runner-host";
import { useSystemBack } from "@/components/layout/shell/use-system-back";
import { RunnerHostProvider } from "@/providers/runner-host-provider";

const hookState = vi.hoisted(() => ({
  streamClient: null as FakeStreamClient | null,
  visible: true,
}));

vi.mock("@/hooks/ui/use-coarse-pointer", () => ({
  useCoarsePointer: () => true,
  isCoarsePointer: () => true,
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

vi.mock("@/hooks/host/use-host-stream-client-for", () =>
  hostStreamClientForModule(hookState),
);

vi.mock("@/lib/host/stream-auth-revalidator", () =>
  streamAuthRevalidatorModule(),
);

type ServerFrame<K extends BrowserScreencastServerFrame["kind"]> = Extract<
  BrowserScreencastServerFrame,
  { readonly kind: K }
>;

/** The view every touch frame below was measured in. */
const VIEW = { viewportEpoch: 4, documentRevision: 1 } as const;

const SELECTION = {
  start: { x: 100, y: 200, width: 2, height: 20 },
  end: { x: 300, y: 200, width: 2, height: 20 },
  editable: false,
} as const;

/** The peeked tab, its touch viewport applied and fitted by this viewer. */
function nativeTouchSessions(): BrowserSessionsState {
  return {
    ...peekSessions(PEEK_NODE, null),
    supportsNativeBrowserShape: true,
    viewports: {
      [PEEK_NODE.tabId]: {
        sessionId: PEEK_NODE.sessionId,
        tabId: PEEK_NODE.tabId,
        intent: { mode: "fit" },
        applied: { width: 800, height: 600, dpr: 1 },
        revision: 1,
        source: "user",
        fitOwnerId: JSON.stringify([browserTabId(), PEEK_NODE.instanceId]),
        touch: true,
      },
    },
  };
}

function emit(stream: FakeStreamSession, frame: BrowserScreencastServerFrame) {
  act(() => {
    stream.emit(frame, null);
  });
}

interface ArmedTile {
  readonly stream: FakeStreamSession;
  /** The frames of `kind` the tile sent after the tap that armed it. */
  readonly sentSinceArmed: (kind: string) => Array<Record<string, unknown>>;
  /** Shows or hides the tile's body, as a task or pane behind does. */
  readonly setVisible: (visible: boolean) => void;
}

function pointersOfType(
  frames: ReadonlyArray<Record<string, unknown>>,
  type: string,
): Array<Record<string, unknown>> {
  return frames.filter(
    (frame) => frame.kind === "pointer" && frame.type === type,
  );
}

/**
 * A phone's tile on the current line, a frame painted and the tab armed by a
 * native tap on the page.
 */
function renderArmedTile(beside: ReactNode): ArmedTile {
  hookState.streamClient = new ScreencastLineStreamClient(
    true,
    CURRENT_SCREENCAST_LINE,
  );
  const tileTree = (): ReactElement => (
    <BrowserSessionsContext.Provider value={nativeTouchSessions()}>
      {beside}
      <BrowserPeekTile
        scope={{ kind: "epic", epicId: "epic-1" }}
        visible={hookState.visible}
        onConvertToPip={() => {}}
        onRequestNewTab={null}
        onRequestCloseTab={null}
        node={PEEK_NODE}
        completeMeans="ended"
      />
    </BrowserSessionsContext.Provider>
  );
  const view = renderPeekTile(tileTree());
  const stream = liveStream(hookState);
  emit(stream, {
    kind: "started",
    hasBinaryPayload: false,
    frameWidth: 800,
    frameHeight: 600,
    deviceScaleFactor: 1,
  });
  act(() => {
    stream.emit(
      {
        kind: "frame",
        hasBinaryPayload: true,
        sequence: 7,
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
  emit(stream, {
    kind: "viewportEpoch",
    hasBinaryPayload: false,
    epoch: VIEW.viewportEpoch,
    logicalViewport: { width: 800, height: 600, dpr: 1 },
  });
  const page = screen.getByRole("button", {
    name: "Browser screencast controls",
  });
  fireEvent.pointerDown(page, finger(400, 450));
  emit(stream, { kind: "armed", hasBinaryPayload: false, armEpoch: 1 });
  fireEvent.pointerUp(page, { ...finger(400, 450), buttons: 0 });
  if (pointersOfType(stream.sentFrames, "touchStart").length !== 1)
    throw new Error("expected the arming tap to reach the page");
  const armedAt = stream.sentFrames.length;
  return {
    stream,
    sentSinceArmed: (kind) =>
      stream.sentFrames.slice(armedAt).filter((frame) => frame.kind === kind),
    setVisible: (visible) => {
      hookState.visible = visible;
      view.rerender(tileTree());
    },
  };
}

function selectionFrame(): ServerFrame<"touchSelection"> {
  return {
    kind: "touchSelection",
    hasBinaryPayload: false,
    ...VIEW,
    selection: SELECTION,
  };
}

function linkMenuFrame(): ServerFrame<"touchContextMenu"> {
  return {
    kind: "touchContextMenu",
    hasBinaryPayload: false,
    ...VIEW,
    menu: {
      target: "link",
      href: "https://example.com/docs",
      linkText: "Docs",
      src: null,
      rect: { x: 100, y: 300, width: 80, height: 20 },
    },
  };
}

function finger(clientX: number, clientY: number): Record<string, unknown> {
  return {
    pointerId: 5,
    pointerType: "touch",
    isPrimary: true,
    clientX,
    clientY,
    button: 0,
    buttons: 1,
  };
}

/** A finger's press on a control: its pointer down and up, then the click. */
function fingerPress(control: HTMLElement): void {
  fireEvent.pointerDown(control, finger(10, 10));
  fireEvent.pointerUp(control, { ...finger(10, 10), buttons: 0 });
  fireEvent.click(control);
}

/** What the host's own schema takes, so a frame the host would refuse fails. */
function onTheWire(
  frames: Array<Record<string, unknown>>,
): Array<Record<string, unknown>> {
  for (const frame of frames) browserScreencastClientFrameSchema.parse(frame);
  return frames;
}

function touchStarts(tile: ArmedTile): Array<Record<string, unknown>> {
  return pointersOfType(tile.sentSinceArmed("pointer"), "touchStart");
}

function handles(): NodeListOf<Element> {
  return document.querySelectorAll("[data-selection-handle]");
}

function startHandle(): HTMLElement {
  const found = document.querySelector('[data-selection-handle="start"]');
  if (!(found instanceof HTMLElement))
    throw new Error("expected the selection's start handle");
  return found;
}

const originalClipboard = Object.getOwnPropertyDescriptor(
  navigator,
  "clipboard",
);

beforeEach(() => {
  hookState.visible = true;
  vi.useFakeTimers({
    toFake: ["requestAnimationFrame", "cancelAnimationFrame"],
  });
  // The copy starts its clipboard write at the press, for the text the host
  // answers with.
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: {
      write: () => Promise.resolve(),
      writeText: () => Promise.resolve(),
    },
  });
});

afterEach(() => {
  cleanup();
  DeliverableResizeObserver.instances.clear();
  setMobileAppPlatform(null);
  vi.restoreAllMocks();
  vi.useRealTimers();
  if (originalClipboard === undefined)
    Reflect.deleteProperty(navigator, "clipboard");
  else Object.defineProperty(navigator, "clipboard", originalClipboard);
});

describe("BrowserPeekTile touch UI presses", () => {
  it("drags a selection handle without touching the page", () => {
    const tile = renderArmedTile(null);
    emit(tile.stream, selectionFrame());

    fireEvent.pointerDown(startHandle(), finger(100, 230));

    expect(touchStarts(tile)).toEqual([]);
    expect(handles()).toHaveLength(2);

    fireEvent.pointerMove(startHandle(), finger(140, 230));
    act(() => {
      vi.advanceTimersToNextFrame();
    });

    const moved = onTheWire(tile.sentSinceArmed("touchSelectionHandle"));
    expect(moved).toMatchObject([
      { which: "start", phase: "start" },
      { which: "start", phase: "move" },
    ]);
    // The 800 by 600 frame fills the painted image; the wire carries the
    // finger's position on it while the host keeps the finger-to-caret offset.
    expect(moved[0]?.normalizedX).toBeCloseTo(100 / 800, 9);
    expect(moved[0]?.normalizedY).toBeCloseTo(230 / 600, 9);
    expect(moved[1]?.normalizedX).toBeCloseTo(140 / 800, 9);
    expect(moved[1]?.normalizedY).toBeCloseTo(230 / 600, 9);

    fireEvent.pointerUp(startHandle(), {
      ...finger(180, 260),
      buttons: 0,
    });
    act(() => {
      vi.advanceTimersToNextFrame();
    });

    const ended = onTheWire(tile.sentSinceArmed("touchSelectionHandle"));
    expect(ended).toMatchObject([
      { which: "start", phase: "start" },
      { which: "start", phase: "move" },
      { which: "start", phase: "end" },
    ]);
    // Lifting sends `end` at the last move; the lift itself gives no sample.
    expect(ended.at(-1)?.normalizedX).toBeCloseTo(140 / 800, 9);
    expect(ended.at(-1)?.normalizedY).toBeCloseTo(230 / 600, 9);
  });

  it("copies from Android's bar without touching the page, then ends the selection as Chrome does", () => {
    const tile = renderArmedTile(null);
    emit(tile.stream, selectionFrame());

    fingerPress(screen.getByRole("button", { name: "Copy" }));

    expect(onTheWire(tile.sentSinceArmed("touchMenuAction"))).toMatchObject([
      { action: "copy" },
      { action: "clearSelection" },
    ]);
    expect(touchStarts(tile)).toEqual([]);
    expect(handles()).toHaveLength(0);
  });

  it("copies from iOS's callout and keeps the selection, as Safari does", () => {
    setMobileAppPlatform("ios");
    const tile = renderArmedTile(null);
    emit(tile.stream, selectionFrame());

    fingerPress(screen.getByRole("button", { name: "Copy" }));

    expect(onTheWire(tile.sentSinceArmed("touchMenuAction"))).toMatchObject([
      { action: "copy" },
    ]);
    expect(tile.sentSinceArmed("touchMenuAction")).toHaveLength(1);
    expect(handles()).toHaveLength(2);
  });

  it("asks the host to open a link from the iOS menu's Open, without touching the page", () => {
    setMobileAppPlatform("ios");
    const tile = renderArmedTile(null);
    emit(tile.stream, linkMenuFrame());

    fingerPress(screen.getByRole("menuitem", { name: "Open" }));

    expect(onTheWire(tile.sentSinceArmed("touchMenuAction"))).toMatchObject([
      { action: "openLink", text: null },
    ]);
    expect(touchStarts(tile)).toEqual([]);
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("sends a touch on the page itself, which takes the selection's handles away", () => {
    const tile = renderArmedTile(null);
    emit(tile.stream, selectionFrame());
    expect(handles()).toHaveLength(2);

    fireEvent.pointerDown(
      screen.getByRole("button", { name: "Browser screencast controls" }),
      finger(400, 450),
    );

    expect(touchStarts(tile)).toHaveLength(1);
    expect(handles()).toHaveLength(0);
  });

  it("gives the page no contact while a finger holds a handle, and one after its lift", () => {
    const tile = renderArmedTile(null);
    emit(tile.stream, selectionFrame());
    const page = screen.getByRole("button", {
      name: "Browser screencast controls",
    });

    fireEvent.pointerDown(startHandle(), finger(100, 230));
    fireEvent.pointerDown(page, { ...finger(400, 450), pointerId: 6 });

    expect(touchStarts(tile)).toEqual([]);
    expect(handles()).toHaveLength(2);

    fireEvent.pointerUp(startHandle(), { ...finger(100, 230), buttons: 0 });
    fireEvent.pointerDown(page, { ...finger(400, 450), pointerId: 7 });

    expect(touchStarts(tile)).toHaveLength(1);
  });
});

/** The phone shell's OS Back, pressed by the test. */
class FakeSystemBack implements ISystemBackHost {
  private readonly handlers = new Set<() => void>();
  readonly minimize = vi.fn(async (): Promise<void> => {});

  onBack(handler: () => void): { dispose: () => void } {
    this.handlers.add(handler);
    return { dispose: () => this.handlers.delete(handler) };
  }

  press(): void {
    for (const handler of this.handlers) handler();
  }
}

function ShellBack(): null {
  useSystemBack();
  return null;
}

describe("BrowserPeekTile touch selection and the phone's Back", () => {
  it("clears the selection on the page instead of stepping back", () => {
    const systemBack = new FakeSystemBack();
    const history = createMemoryHistory({ initialEntries: ["/", "/next"] });
    const back = vi.spyOn(history, "back");
    const router = createRouter({ routeTree: createRootRoute(), history });
    const tile = renderArmedTile(
      <RunnerHostProvider runnerHost={createFakeRunnerHost({ systemBack })}>
        <RouterContextProvider router={router}>
          <ShellBack />
        </RouterContextProvider>
      </RunnerHostProvider>,
    );
    emit(tile.stream, selectionFrame());
    expect(handles()).toHaveLength(2);

    act(() => {
      systemBack.press();
    });

    expect(onTheWire(tile.sentSinceArmed("touchMenuAction"))).toMatchObject([
      { action: "clearSelection", text: null },
    ]);
    expect(handles()).toHaveLength(0);
    expect(back).not.toHaveBeenCalled();
    expect(systemBack.minimize).not.toHaveBeenCalled();
  });
});

describe("BrowserPeekTile touch UI on a tile behind", () => {
  it("takes down a selection's handles and bar when the tile goes behind", () => {
    const tile = renderArmedTile(null);
    emit(tile.stream, selectionFrame());
    expect(handles()).toHaveLength(2);
    expect(screen.queryByRole("toolbar")).not.toBeNull();

    tile.setVisible(false);

    expect(handles()).toHaveLength(0);
    expect(screen.queryByRole("toolbar")).toBeNull();
  });
});

describe("BrowserPeekTile touch UI while the page refuses input", () => {
  it("draws no handles or bar for a selection until the page takes input again", () => {
    const tile = renderArmedTile(null);
    // A new layout retires the picture: until it repaints, the page takes no
    // input from this viewer.
    emit(tile.stream, {
      kind: "viewportEpoch",
      hasBinaryPayload: false,
      epoch: VIEW.viewportEpoch + 1,
      logicalViewport: { width: 800, height: 600, dpr: 1 },
    });
    emit(tile.stream, {
      ...selectionFrame(),
      viewportEpoch: VIEW.viewportEpoch + 1,
    });

    expect(handles()).toHaveLength(0);
    expect(screen.queryByRole("toolbar")).toBeNull();

    act(() => {
      tile.stream.emit(
        {
          kind: "frame",
          hasBinaryPayload: true,
          sequence: 8,
          metadata: {
            offsetTop: 0,
            pageScaleFactor: 1,
            deviceWidth: 800,
            deviceHeight: 600,
            scrollOffsetX: 0,
            scrollOffsetY: 0,
            timestamp: 2,
          },
        },
        new Uint8Array([4, 5, 6]),
      );
    });
    fireEvent.load(screen.getByAltText<HTMLImageElement>("Browser screencast"));

    expect(handles()).toHaveLength(2);
  });
});
