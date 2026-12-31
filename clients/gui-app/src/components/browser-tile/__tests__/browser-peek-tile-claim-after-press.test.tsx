import "../../../../__tests__/test-browser-apis";
import {
  hostDirectoryEntryModule,
  hostStreamClientForModule,
  runnerOpenExternalLinkModule,
  streamAuthRevalidatorModule,
  tabHostIdModule,
} from "@/components/browser-tile/__tests__/browser-peek-tile-module-mocks";
import { presentLiveFrame } from "./browser-peek-tile-live-frame";

import type { ReactElement } from "react";
import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderPeekTile } from "@/components/browser-tile/__tests__/browser-peek-tile-render";
import {
  CURRENT_SCREENCAST_LINE,
  FakeStreamClient,
  PEEK_NODE,
  peekSessions,
  liveStream as fixtureLiveStream,
  type FakeStreamSession,
  ScreencastLineStreamClient,
} from "@/components/browser-tile/__tests__/browser-peek-tile-stream-fixture";
import { BrowserPeekTile } from "@/components/browser-tile/browser-peek-tile";
import {
  BrowserSessionsContext,
  type BrowserSessionsState,
} from "@/components/epic-canvas/renderers/browser-sessions-context";
import { PaneSurfaceActivityContext } from "@/components/epic-tabs/pane-visibility-context";

const hookState = vi.hoisted(() => ({
  streamClient: null as FakeStreamClient | null,
  visible: true,
}));
/** `null` is a phone or a web page. */
const desktopWindowId = vi.hoisted((): { value: string | null } => ({
  value: null,
}));

vi.mock("@/lib/windows/desktop-window-id", () => ({
  useDesktopWindowId: () => desktopWindowId.value,
  readDesktopWindowId: () => desktopWindowId.value,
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

/** A viewport report, and how many client frames had gone out before it. */
interface SentReport {
  readonly claim: boolean;
  readonly framesBefore: number;
}

/** `native` is a person's own tab on native sizing that another viewer holds. */
function sessionsState(
  reportViewport: BrowserSessionsState["reportViewport"],
  native: boolean,
): BrowserSessionsState {
  return {
    ...peekSessions(PEEK_NODE, null),
    supportsNativeBrowserShape: native,
    viewports: {
      [PEEK_NODE.tabId]: {
        sessionId: PEEK_NODE.sessionId,
        tabId: PEEK_NODE.tabId,
        intent: { mode: "fit" },
        applied: { width: 800, height: 600, dpr: 1 },
        revision: 1,
        source: "user",
        fitOwnerId: native ? "other-viewer" : null,
        touch: false,
      },
    },
    reportViewport,
    items: [],
  };
}

/**
 * The tile live on a frame, inside a sessions context that records every
 * viewport report. Reports from mounting are dropped: only what a press
 * causes is under test.
 */
function renderTile(native: boolean): {
  readonly stream: FakeStreamSession;
  readonly reports: SentReport[];
} {
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(800);
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(600);
  const reports: SentReport[] = [];
  let stream: FakeStreamSession | null = null;
  const sessions = sessionsState((report) => {
    reports.push({
      claim: report.claim,
      framesBefore: stream?.sentFrames.length ?? 0,
    });
  }, native);
  // Opening in the background leaves Fit with the existing viewer.
  // Restore window focus before the first deliberate press.
  const focus = vi.spyOn(document, "hasFocus").mockReturnValue(false);
  renderPeekTile(
    <BrowserSessionsContext.Provider value={sessions}>
      <PaneSurfaceActivityContext.Provider
        value={{ visible: true, focused: true }}
      >
        <BrowserPeekTile
          scope={{ kind: "epic", epicId: "epic-1" }}
          visible={hookState.visible}
          onConvertToPip={() => {}}
          onRequestNewTab={null}
          onRequestCloseTab={null}
          node={PEEK_NODE}
          completeMeans="ended"
        />
      </PaneSurfaceActivityContext.Provider>
    </BrowserSessionsContext.Provider>,
  );
  stream = fixtureLiveStream(hookState);
  presentLiveFrame(stream);
  focus.mockRestore();

  reports.length = 0;
  return { stream, reports };
}

/** The tile on a host at 2.10, its tab driven by an agent or not. */
function agentTabTile(
  base: BrowserSessionsState,
  agentDriven: boolean,
): ReactElement {
  const item = peekSessions(PEEK_NODE, null).items[0];
  return (
    <BrowserSessionsContext.Provider
      value={{
        ...base,
        supportsSharedAgentInput: true,
        items: [
          {
            ...item,
            tabs: item.tabs.map((tab) => ({ ...tab, agentDriven })),
          },
        ],
      }}
    >
      <PaneSurfaceActivityContext.Provider
        value={{ visible: true, focused: true }}
      >
        <BrowserPeekTile
          scope={{ kind: "epic", epicId: "epic-1" }}
          visible={hookState.visible}
          onConvertToPip={() => {}}
          onRequestNewTab={null}
          onRequestCloseTab={null}
          node={PEEK_NODE}
          completeMeans="ended"
        />
      </PaneSurfaceActivityContext.Provider>
    </BrowserSessionsContext.Provider>
  );
}

function presentJpegFrame(
  stream: FakeStreamSession,
  sequence: number,
): HTMLImageElement {
  act(() => {
    stream.emit(
      {
        kind: "frame",
        hasBinaryPayload: true,
        sequence,
        metadata: {
          offsetTop: 0,
          pageScaleFactor: 1,
          deviceWidth: 800,
          deviceHeight: 600,
          scrollOffsetX: 0,
          scrollOffsetY: 0,
          timestamp: sequence,
        },
      },
      new Uint8Array([sequence, 2, 3]),
    );
  });
  const image = screen.getByAltText<HTMLImageElement>("Browser screencast");
  fireEvent.load(image);
  return image;
}

function overlayButton(): HTMLElement {
  return screen.getByRole("button", { name: "Browser screencast controls" });
}

function pressInit(
  pointerType: "touch" | "mouse",
  buttons: number,
): Record<string, unknown> {
  return {
    pointerId: pointerType === "touch" ? 3 : 1,
    pointerType,
    clientX: 400,
    clientY: 300,
    button: 0,
    buttons,
    detail: 0,
  };
}

function emitRttProbe(stream: FakeStreamSession, probeId: number): void {
  act(() => {
    stream.emit(
      {
        kind: "rttProbe",
        hasBinaryPayload: false,
        probeId,
        controlPlaneRttMs: 0,
      },
      null,
    );
  });
}

function emitArmed(stream: FakeStreamSession, armEpoch: number): void {
  act(() => {
    stream.emit({ kind: "armed", hasBinaryPayload: false, armEpoch }, null);
  });
}

function emitRevoked(
  stream: FakeStreamSession,
  armEpoch: number,
  cause: "stolen" | "denied",
): void {
  act(() => {
    stream.emit(
      { kind: "revoked", hasBinaryPayload: false, armEpoch, cause },
      null,
    );
  });
}

function emitInputAck(
  stream: FakeStreamSession,
  armEpoch: number,
  lastSeq: number,
): void {
  act(() => {
    stream.emit(
      { kind: "inputAck", hasBinaryPayload: false, armEpoch, lastSeq },
      null,
    );
  });
}

function emitTouchSelection(stream: FakeStreamSession): void {
  act(() => {
    stream.emit(
      {
        kind: "viewportEpoch",
        hasBinaryPayload: false,
        epoch: 4,
        logicalViewport: { width: 800, height: 600, dpr: 1 },
      },
      null,
    );
    stream.emit(
      {
        kind: "touchSelection",
        hasBinaryPayload: false,
        viewportEpoch: 4,
        documentRevision: 1,
        selection: {
          start: { x: 100, y: 200, width: 2, height: 20 },
          end: { x: 300, y: 200, width: 2, height: 20 },
          editable: false,
        },
      },
      null,
    );
  });
}

function emitSelectionCleared(stream: FakeStreamSession): void {
  act(() => {
    stream.emit(
      {
        kind: "touchSelection",
        hasBinaryPayload: false,
        viewportEpoch: 4,
        documentRevision: 1,
        selection: null,
      },
      null,
    );
  });
}

function selectionStartHandle(): HTMLElement {
  const handle = document.querySelector('[data-selection-handle="start"]');
  if (!(handle instanceof HTMLElement))
    throw new Error("expected the selection's start handle");
  return handle;
}

function lastHandleFrame(
  stream: FakeStreamSession,
  phase: "start" | "end",
): { readonly seq: number; readonly index: number } {
  return lastInput(
    stream,
    `selection handle ${phase}`,
    (frame) => frame.kind === "touchSelectionHandle" && frame.phase === phase,
  );
}

/** The seq of the last pointer frame of `type` sent, and its place. */
function lastPointerFrame(
  stream: FakeStreamSession,
  type: "down" | "up" | "wheel",
): { readonly seq: number; readonly index: number } {
  return lastInput(
    stream,
    type,
    (frame) => frame.kind === "pointer" && frame.type === type,
  );
}

function claims(reports: readonly SentReport[]): SentReport[] {
  return reports.filter((report) => report.claim);
}

/** The last page input the tile sent matching `match`: its seq and its place. */
function lastInput(
  stream: FakeStreamSession,
  label: string,
  match: (frame: (typeof stream.sentFrames)[number]) => boolean,
): { readonly seq: number; readonly index: number } {
  const index = stream.sentFrames.findLastIndex(match);
  const seq = stream.sentFrames[index]?.seq;
  if (typeof seq !== "number") throw new Error(`no ${label} frame was sent`);
  return { seq, index };
}

function expectClaimOnlyAfterAck(
  stream: FakeStreamSession,
  reports: readonly SentReport[],
  input: { readonly seq: number; readonly index: number },
): void {
  expect(claims(reports)).toEqual([]);
  if (input.seq > 0) {
    emitInputAck(stream, 1, input.seq - 1);
    expect(claims(reports)).toEqual([]);
  }
  emitInputAck(stream, 1, input.seq);
  expectClaimedAfter(reports, input.index);
}

/** No Fit claim may precede the frame that triggered it. */
function expectClaimedAfter(
  reports: readonly SentReport[],
  index: number,
): void {
  const sent = claims(reports);
  expect(sent.length).toBeGreaterThan(0);
  for (const report of sent) expect(report.framesBefore).toBeGreaterThan(index);
}

function touchSwipe(button: HTMLElement): void {
  fireEvent.pointerDown(button, pressInit("touch", 1));
  // Past the slop, then on from there: a scroll, not a tap.
  fireEvent.pointerMove(button, { ...pressInit("touch", 1), clientY: 280 });
  fireEvent.pointerMove(button, { ...pressInit("touch", 1), clientY: 250 });
}

/** Armed by a first tap whose claim has gone out; reports start empty. */
function armWithTap(
  stream: FakeStreamSession,
  reports: SentReport[],
): HTMLElement {
  const button = overlayButton();
  fireEvent.pointerDown(button, pressInit("touch", 1));
  fireEvent.pointerUp(button, pressInit("touch", 0));
  emitArmed(stream, 1);
  emitInputAck(stream, 1, lastPointerFrame(stream, "up").seq);
  expect(claims(reports).length).toBeGreaterThan(0);
  reports.length = 0;
  return button;
}

describe("BrowserPeekTile Fit claim from a press on the page", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    hookState.visible = true;
    desktopWindowId.value = null;
    hookState.streamClient = new ScreencastLineStreamClient(
      true,
      CURRENT_SCREENCAST_LINE,
    );
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it("keeps the reconnect marker through fresh pixels while held, then claims after continuation", () => {
    const { stream, reports } = renderTile(false);
    const button = armWithTap(stream, reports);
    const oldImage =
      screen.getByAltText<HTMLImageElement>("Browser screencast");
    const oldSource = oldImage.getAttribute("src");

    act(() => {
      vi.advanceTimersByTime(5_000);
    });
    expect(screen.queryByText("Reconnecting")).toBeNull();
    act(() => stream.emitContinuityStatus("reconnecting", "held"));
    expect(screen.getByText("Reconnecting")).toBeTruthy();

    const freshImage = presentJpegFrame(stream, 8);
    expect(freshImage.getAttribute("src")).not.toBe(oldSource);
    expect(screen.getByText("Reconnecting")).toBeTruthy();

    fireEvent.keyDown(
      screen.getByRole("textbox", { name: "Browser IME input" }),
      { key: "a", code: "KeyA" },
    );
    fireEvent.pointerDown(button, pressInit("mouse", 1));
    fireEvent.pointerUp(button, pressInit("mouse", 0));
    expect(claims(reports)).toEqual([]);

    act(() => stream.emitContinuityStatus("open", "continued"));
    expect(screen.queryByText("Reconnecting")).toBeNull();
    fireEvent.pointerDown(button, pressInit("mouse", 1));
    fireEvent.pointerUp(button, pressInit("mouse", 0));
    const up = lastPointerFrame(stream, "up");
    expect(claims(reports)).toEqual([]);
    emitInputAck(stream, 1, up.seq);
    expectClaimedAfter(reports, up.index);
  });

  it("does not claim a pre-hold press acknowledged in the same act as Held", () => {
    const { stream, reports } = renderTile(false);
    const button = armWithTap(stream, reports);
    fireEvent.pointerDown(button, pressInit("mouse", 1));
    fireEvent.pointerUp(button, pressInit("mouse", 0));
    const up = lastPointerFrame(stream, "up");
    expect(claims(reports)).toEqual([]);

    act(() => {
      stream.emitContinuityStatus("reconnecting", "held");
      stream.emit(
        {
          kind: "inputAck",
          hasBinaryPayload: false,
          armEpoch: 1,
          lastSeq: up.seq,
        },
        null,
      );
    });
    expect(claims(reports)).toEqual([]);
  });

  it("does not claim when host-probe silence expires with its covering ack in the same act", async () => {
    const { stream, reports } = renderTile(false);
    const button = armWithTap(stream, reports);
    emitRttProbe(stream, 1);
    await act(() => vi.advanceTimersByTimeAsync(14_999));

    fireEvent.pointerDown(button, pressInit("mouse", 1));
    fireEvent.pointerUp(button, pressInit("mouse", 0));
    const up = lastPointerFrame(stream, "up");
    expect(claims(reports)).toEqual([]);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
      stream.emit(
        {
          kind: "inputAck",
          hasBinaryPayload: false,
          armEpoch: 1,
          lastSeq: up.seq,
        },
        null,
      );
    });
    expect(claims(reports)).toEqual([]);
  });

  it("does not claim a pending press when ordinary reconnect loses the stream", () => {
    const { stream, reports } = renderTile(false);
    const button = armWithTap(stream, reports);
    fireEvent.pointerDown(button, pressInit("mouse", 1));
    fireEvent.pointerUp(button, pressInit("mouse", 0));
    expect(claims(reports)).toEqual([]);

    act(() => stream.emitStatus("reconnecting"));
    expect(claims(reports)).toEqual([]);
  });

  it("sends a held tap's claim only after the ack covering the replayed press", () => {
    const { stream, reports } = renderTile(false);
    const button = overlayButton();

    // The tap is held: control is asked for at the press, and not yet armed.
    fireEvent.pointerDown(button, pressInit("touch", 1));
    fireEvent.pointerUp(button, pressInit("touch", 0));
    expect(claims(reports)).toEqual([]);

    // The grant replays the tap. Taking Fit now would re-lay the page out
    // before the host has the press, and it would refuse it.
    emitArmed(stream, 1);
    const down = lastPointerFrame(stream, "down");
    const up = lastPointerFrame(stream, "up");
    expect(claims(reports)).toEqual([]);

    // An ack that covers only the press half still leaves the release.
    emitInputAck(stream, 1, down.seq);
    expect(claims(reports)).toEqual([]);

    emitInputAck(stream, 1, up.seq);
    expectClaimedAfter(reports, up.index);
  });

  it("sends an armed click's claim only after the ack covering its release", () => {
    const { stream, reports } = renderTile(false);
    const button = armWithTap(stream, reports);

    fireEvent.pointerDown(button, pressInit("mouse", 1));
    expect(claims(reports)).toEqual([]);
    // The press half has landed, but its release is still to come.
    emitInputAck(stream, 1, lastPointerFrame(stream, "down").seq);
    expect(claims(reports)).toEqual([]);
    fireEvent.pointerUp(button, pressInit("mouse", 0));
    const up = lastPointerFrame(stream, "up");
    expect(claims(reports)).toEqual([]);

    emitInputAck(stream, 1, up.seq);
    expectClaimedAfter(reports, up.index);
  });

  it.each(["ack-before-lift", "lift-before-ack"] as const)(
    "holds a selection handle Fit claim until its start is acked and the press ends (%s)",
    (order) => {
      const { stream, reports } = renderTile(true);
      armWithTap(stream, reports);
      emitTouchSelection(stream);
      const handlePressStart = stream.sentFrames.length;

      const handle = selectionStartHandle();
      fireEvent.pointerDown(handle, pressInit("touch", 1));
      const start = lastHandleFrame(stream, "start");
      expect(claims(reports)).toEqual([]);
      expect(
        stream.sentFrames
          .slice(handlePressStart)
          .filter(
            (frame) =>
              frame.kind === "touchSelectionHandle" && frame.phase === "end",
          ),
      ).toEqual([]);

      if (order === "ack-before-lift") {
        emitInputAck(stream, 1, start.seq);
        expect(claims(reports)).toEqual([]);
      }

      fireEvent.pointerUp(handle, pressInit("touch", 0));
      const end = lastHandleFrame(stream, "end");
      expect(end.seq).toBeGreaterThan(start.seq);
      expect(claims(reports)).toEqual([]);
      expect(
        stream.sentFrames
          .slice(handlePressStart)
          .filter((frame) => frame.kind === "pointer"),
      ).toEqual([]);

      if (order === "lift-before-ack") {
        emitInputAck(stream, 1, start.seq);
        expect(claims(reports)).toEqual([]);
      }

      emitInputAck(stream, 1, end.seq);
      expectClaimedAfter(reports, end.index);
    },
  );

  it("settles an acknowledged held handle when the host clears its selection", () => {
    const { stream, reports } = renderTile(true);
    armWithTap(stream, reports);
    emitTouchSelection(stream);

    const handle = selectionStartHandle();
    fireEvent.pointerDown(handle, pressInit("touch", 1));
    const start = lastHandleFrame(stream, "start");
    emitInputAck(stream, 1, start.seq);
    expect(claims(reports)).toEqual([]);

    emitSelectionCleared(stream);
    expect(document.querySelector("[data-selection-handle]")).toBeNull();
    expect(
      stream.sentFrames
        .slice(start.index + 1)
        .filter((frame) => frame.kind === "touchSelectionHandle"),
    ).toEqual([]);
    expectClaimedAfter(reports, start.index);
  });

  it("holds a key's and a toolbar press's claim behind a press not yet acked", () => {
    const { stream, reports } = renderTile(false);
    const button = armWithTap(stream, reports);
    fireEvent.pointerDown(button, pressInit("mouse", 1));
    fireEvent.pointerUp(button, pressInit("mouse", 0));
    const up = lastPointerFrame(stream, "up");

    fireEvent.keyDown(
      screen.getByRole("textbox", { name: "Browser IME input" }),
      { key: "a", code: "KeyA" },
    );
    expect(claims(reports)).toEqual([]);
    fireEvent.pointerDown(
      screen.getByRole("textbox", { name: "Browser address" }),
      pressInit("mouse", 1),
    );
    expect(claims(reports)).toEqual([]);

    emitInputAck(stream, 1, up.seq);
    expectClaimedAfter(reports, up.index);
  });

  it("does not take an earlier arm's ack for the press of a later one", () => {
    const { stream, reports } = renderTile(false);
    const button = armWithTap(stream, reports);
    emitRevoked(stream, 1, "stolen");
    reports.length = 0;
    fireEvent.pointerDown(button, pressInit("touch", 1));
    fireEvent.pointerUp(button, pressInit("touch", 0));
    emitArmed(stream, 2);
    const up = lastPointerFrame(stream, "up");

    emitInputAck(stream, 1, up.seq + 10);
    expect(claims(reports)).toEqual([]);

    emitInputAck(stream, 2, up.seq);
    expectClaimedAfter(reports, up.index);
  });

  it("still takes Fit when the arm the press asked for is refused", () => {
    const { stream, reports } = renderTile(false);
    const button = overlayButton();
    fireEvent.pointerDown(button, pressInit("touch", 1));
    fireEvent.pointerUp(button, pressInit("touch", 0));
    expect(claims(reports)).toEqual([]);

    emitRevoked(stream, 1, "denied");
    expect(claims(reports).length).toBeGreaterThan(0);
  });

  it("still takes Fit when the arm is lost before the press is acked", () => {
    const { stream, reports } = renderTile(false);
    const button = armWithTap(stream, reports);
    fireEvent.pointerDown(button, pressInit("mouse", 1));
    fireEvent.pointerUp(button, pressInit("mouse", 0));
    expect(claims(reports)).toEqual([]);

    emitRevoked(stream, 1, "stolen");
    expect(claims(reports).length).toBeGreaterThan(0);
  });

  it("takes Fit when an armed swipe lifts, once the host has the scroll it sent", () => {
    const { stream, reports } = renderTile(false);
    const button = armWithTap(stream, reports);
    touchSwipe(button);
    expect(claims(reports)).toEqual([]);

    fireEvent.pointerUp(button, { ...pressInit("touch", 0), clientY: 250 });
    expectClaimOnlyAfterAck(stream, reports, lastPointerFrame(stream, "wheel"));
  });

  it("takes Fit when the browser cancels an armed finger, once the host has the scroll it sent", () => {
    const { stream, reports } = renderTile(false);
    const button = armWithTap(stream, reports);
    touchSwipe(button);
    expect(claims(reports)).toEqual([]);

    fireEvent.pointerCancel(button, pressInit("touch", 0));
    expectClaimOnlyAfterAck(stream, reports, lastPointerFrame(stream, "wheel"));
  });

  it("takes Fit when the page hides under an armed finger, once the host has the scroll it sent", () => {
    const { stream, reports } = renderTile(false);
    const button = armWithTap(stream, reports);
    touchSwipe(button);
    expect(claims(reports)).toEqual([]);

    vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    fireEvent(document, new Event("visibilitychange"));
    expectClaimOnlyAfterAck(stream, reports, lastPointerFrame(stream, "wheel"));
  });

  it("takes Fit for a swipe made before the grant only after the host acks the scroll the grant sends", () => {
    const { stream, reports } = renderTile(false);
    const button = overlayButton();
    touchSwipe(button);
    fireEvent.pointerUp(button, { ...pressInit("touch", 0), clientY: 250 });
    expect(claims(reports)).toEqual([]);

    emitArmed(stream, 1);
    expectClaimOnlyAfterAck(stream, reports, lastPointerFrame(stream, "wheel"));
  });

  it.each(["touch", "mouse"] as const)(
    "delivers a first %s press on a native tab another viewer holds with nothing over the page, then fits only after the ack covering it",
    (pointerType) => {
      const { stream, reports } = renderTile(true);
      const button = overlayButton();
      expect(document.querySelector('div[aria-hidden="true"].touch-none')).toBe(
        null,
      );
      expect(screen.queryByRole("button", { name: "Take over" })).toBeNull();

      fireEvent.pointerDown(button, pressInit(pointerType, 1));
      fireEvent.pointerUp(button, pressInit(pointerType, 0));
      emitArmed(stream, 1);
      const down = lastPointerFrame(stream, "down");
      const up = lastPointerFrame(stream, "up");
      expect(down.index).toBeLessThan(up.index);
      expect(claims(reports)).toEqual([]);

      emitInputAck(stream, 1, up.seq);
      expectClaimedAfter(reports, up.index);
    },
  );

  it("delivers a press during an agent's burst on a host at 2.10 with no claim or size change, then fits when the burst ends, with no second press", () => {
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(800);
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(600);
    const reports: SentReport[] = [];
    const setViewport = vi.fn<BrowserSessionsState["setViewport"]>(() =>
      Promise.resolve(),
    );
    let stream: FakeStreamSession | null = null;
    const base = {
      ...sessionsState((report) => {
        reports.push({
          claim: report.claim,
          framesBefore: stream?.sentFrames.length ?? 0,
        });
      }, true),
      setViewport,
    };
    const view = renderPeekTile(agentTabTile(base, true));
    stream = fixtureLiveStream(hookState);
    presentLiveFrame(stream);
    reports.length = 0;
    const button = overlayButton();

    fireEvent.pointerDown(button, pressInit("mouse", 1));
    fireEvent.pointerUp(button, pressInit("mouse", 0));
    emitArmed(stream, 1);
    const during = lastPointerFrame(stream, "up");
    emitInputAck(stream, 1, during.seq);

    expect(claims(reports)).toEqual([]);
    expect(setViewport).not.toHaveBeenCalled();

    view.rerender(agentTabTile(base, false));

    expectClaimedAfter(reports, during.index);
    expect(setViewport).not.toHaveBeenCalled();
  });

  it("claims for a press during an agent's burst in the desktop app only once the host has the press", () => {
    desktopWindowId.value = "window-a";
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(800);
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(600);
    const reports: SentReport[] = [];
    let stream: FakeStreamSession | null = null;
    const base = sessionsState((report) => {
      reports.push({
        claim: report.claim,
        framesBefore: stream?.sentFrames.length ?? 0,
      });
    }, true);
    // Opened in the background, so only the press asks.
    const focus = vi.spyOn(document, "hasFocus").mockReturnValue(false);
    renderPeekTile(agentTabTile(base, true));
    stream = fixtureLiveStream(hookState);
    presentLiveFrame(stream);
    focus.mockRestore();
    expect(claims(reports)).toEqual([]);
    const button = overlayButton();

    fireEvent.pointerDown(button, pressInit("mouse", 1));
    fireEvent.pointerUp(button, pressInit("mouse", 0));
    emitArmed(stream, 1);

    expectClaimOnlyAfterAck(stream, reports, lastPointerFrame(stream, "up"));
    expect(claims(reports)).toHaveLength(1);
  });

  it("ends a scrolling finger that a pinch takes during an agent's burst, so the first claim after the burst does not wait on it", () => {
    const reports: SentReport[] = [];
    let stream: FakeStreamSession | null = null;
    const base = sessionsState((report) => {
      reports.push({
        claim: report.claim,
        framesBefore: stream?.sentFrames.length ?? 0,
      });
    }, true);
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(800);
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(600);
    const view = renderPeekTile(agentTabTile(base, true));
    stream = fixtureLiveStream(hookState);
    presentLiveFrame(stream);
    reports.length = 0;
    const button = overlayButton();
    const picture = button.closest(
      "[data-browser-viewport-area]",
    )?.lastElementChild;
    if (!(picture instanceof HTMLElement))
      throw new Error("expected the tile's picture");
    const finger = (pointerId: number, clientX: number, buttons: number) => ({
      ...pressInit("touch", buttons),
      pointerId,
      isPrimary: pointerId === 3,
      clientX,
    });

    touchSwipe(button);
    emitArmed(stream, 1);
    fireEvent.pointerDown(button, finger(4, 500, 1));
    // The pinch holds both fingers, so they lift on the picture.
    fireEvent.pointerUp(picture, finger(3, 400, 0));
    fireEvent.pointerUp(picture, finger(4, 500, 0));
    emitInputAck(stream, 1, lastPointerFrame(stream, "wheel").seq);
    expect(claims(reports)).toEqual([]);

    view.rerender(agentTabTile(base, false));
    fireEvent.pointerDown(
      screen.getByRole("textbox", { name: "Browser address" }),
      pressInit("mouse", 1),
    );

    expect(claims(reports).length).toBeGreaterThan(0);
  });

  it("delivers a first swipe on a native tab another viewer holds, then fits only after the host acks its scroll", () => {
    const { stream, reports } = renderTile(true);
    const button = overlayButton();

    fireEvent.pointerDown(button, pressInit("touch", 1));
    emitArmed(stream, 1);
    fireEvent.pointerMove(button, { ...pressInit("touch", 1), clientY: 280 });
    fireEvent.pointerMove(button, { ...pressInit("touch", 1), clientY: 250 });
    fireEvent.pointerUp(button, { ...pressInit("touch", 0), clientY: 250 });

    expectClaimOnlyAfterAck(stream, reports, lastPointerFrame(stream, "wheel"));
  });

  it.each(["cold", "armed"] as const)(
    "delivers a first wheel on a native tab another viewer holds (%s), then fits only after the host acks it",
    (start) => {
      const { stream, reports } = renderTile(true);
      const button = overlayButton();
      if (start === "armed") {
        fireEvent.focus(button);
        emitArmed(stream, 1);
      }

      fireEvent.wheel(button, { deltaY: 100, clientX: 400, clientY: 300 });
      if (start === "cold") emitArmed(stream, 1);

      expectClaimOnlyAfterAck(
        stream,
        reports,
        lastPointerFrame(stream, "wheel"),
      );
    },
  );

  it.each(["cold", "armed"] as const)(
    "delivers a first Enter on a native tab another viewer holds (%s), then fits only after the host acks it",
    (start) => {
      const { stream, reports } = renderTile(true);
      const ime = screen.getByRole("textbox", { name: "Browser IME input" });
      if (start === "armed") {
        fireEvent.focus(ime);
        emitArmed(stream, 1);
      }

      fireEvent.keyDown(ime, { key: "Enter", code: "Enter" });
      if (start === "cold") emitArmed(stream, 1);

      expectClaimOnlyAfterAck(
        stream,
        reports,
        lastInput(stream, "key", (frame) => frame.kind === "keyboard"),
      );
    },
  );

  it("holds a printable first key until its input arrives, and fits only after the host acks what was sent", () => {
    const { stream, reports } = renderTile(true);
    const ime = screen.getByRole("textbox", { name: "Browser IME input" });
    fireEvent.focus(ime);
    emitArmed(stream, 1);
    const sentBefore = stream.sentFrames.length;

    fireEvent.keyDown(ime, { key: "a", code: "KeyA" });

    expect(stream.sentFrames.slice(sentBefore)).toEqual([]);
    expect(claims(reports)).toEqual([]);

    fireEvent(
      ime,
      new InputEvent("input", {
        bubbles: true,
        inputType: "insertText",
        data: "a",
      }),
    );

    expectClaimOnlyAfterAck(
      stream,
      reports,
      lastInput(
        stream,
        "typed key",
        (frame) => frame.kind === "keyboard" || frame.kind === "insertText",
      ),
    );
  });
});
