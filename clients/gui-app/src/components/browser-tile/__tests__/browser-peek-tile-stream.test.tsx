import "../../../../__tests__/test-browser-apis";
import {
  act,
  cleanup,
  createEvent,
  fireEvent,
  screen,
} from "@testing-library/react";
import {
  BROWSER_DIALOG_MESSAGE_MAX_CHARS,
  type BrowserSessionInfo,
} from "@traycer/protocol/host/browser/contracts";
import { RESUME_MASK_MS } from "@traycer/protocol/host-transport/remote/config";
import type { BrowserViewportState } from "@traycer/protocol/host/browser/viewport";
import { useEffect, useState, type ReactElement } from "react";
import { renderPeekTile } from "@/components/browser-tile/__tests__/browser-peek-tile-render";
import { browserTabId } from "@/lib/browser-tab-identity";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  emitDialogOpened,
  FakeStreamClient,
  runnerOpenExternalLinkModule,
  type FakeStreamSession,
  PEEK_NODE,
  epicNestedFocusNavigationModule,
  agentOpenedHeldHereSessions,
  peekSessions,
  hostDirectoryEntryModule,
  liveStream as fixtureLiveStream,
  streamAuthRevalidatorModule,
  tabHostIdModule,
} from "@/components/browser-tile/__tests__/browser-peek-tile-stream-fixture";
import {
  BrowserPeekTile,
  type BrowserPeekNode,
} from "@/components/browser-tile/browser-peek-tile";
import { BrowserActionRefusal } from "@/lib/browser-view/sessions/browser-sessions-coordinator";
import {
  browserPeekFrameKey,
  clearAllBrowserPeekFrames,
  clearLastBrowserPeekFrame,
  getLastBrowserPeekFrame,
} from "@/lib/browser-view/sessions/peek-frame-cache";
import {
  BrowserSessionsContext,
  type BrowserSessionsState,
} from "@/components/epic-canvas/renderers/browser-sessions-context";
import {
  sessionInfo,
  tabInfo,
} from "@/lib/browser-view/sessions/__tests__/browser-session-test-kit";
import { isMac } from "@/lib/keybindings/platform";
import { setMobileApp } from "@/lib/mobile-app";
import { setNativeKeyboardSnapshot } from "@/lib/native-keyboard";

const hookState = vi.hoisted(() => ({
  streamClient: null as FakeStreamClient | null,
  streamClientFactory: null as (() => FakeStreamClient | null) | null,
  visible: true,
}));
const coarsePointerSnapshot = vi.hoisted(() => ({ value: false }));
const streamStatusToast = vi.hoisted(() => vi.fn());

vi.mock("@/hooks/runner/use-open-external-link-mutation", () =>
  runnerOpenExternalLinkModule(),
);

vi.mock("@/components/epic-canvas/hooks/use-tab-host-id", () =>
  tabHostIdModule(),
);

vi.mock("@/hooks/host/use-host-directory-entry", () =>
  hostDirectoryEntryModule(),
);

vi.mock("@/hooks/host/use-host-stream-client-for", () => ({
  useHostStreamClientFor: () =>
    hookState.streamClientFactory === null
      ? hookState.streamClient
      : hookState.streamClientFactory(),
}));

vi.mock("@/lib/host/stream-auth-revalidator", () =>
  streamAuthRevalidatorModule(),
);

vi.mock("@/hooks/epic/use-epic-nested-focus-navigation", () =>
  epicNestedFocusNavigationModule(),
);
vi.mock("sonner", () => ({ toast: { error: streamStatusToast } }));

vi.mock("@/hooks/ui/use-coarse-pointer", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/hooks/ui/use-coarse-pointer")>();
  return {
    ...actual,
    useCoarsePointer: () => coarsePointerSnapshot.value,
  };
});

function peekTile(): HTMLElement {
  return screen.getByTestId(`browser-peek-tile-${PEEK_NODE.instanceId}`);
}

function clearPeekFrameCache(): void {
  clearLastBrowserPeekFrame(browserPeekFrameKey(PEEK_NODE));
  if (additionalPeekFrameKey !== null)
    clearLastBrowserPeekFrame(additionalPeekFrameKey);
  additionalPeekFrameKey = null;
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

let additionalPeekFrameKey: string | null = null;

/** Latest stream session (React StrictMode remount may open more than one). */
function liveStream(): FakeStreamSession {
  return fixtureLiveStream(hookState);
}

function receivePaintedJpeg(stream: FakeStreamSession, sequence: number): void {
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
      new Uint8Array([sequence]),
    );
  });
  fireEvent.load(screen.getByAltText("Browser screencast"));
}

let controllableResizeObservers: ControllableResizeObserver[] = [];

function resizeEntry(
  target: Element,
  width: number,
  height: number,
): ResizeObserverEntry {
  const contentRect = {
    x: 0,
    y: 0,
    width,
    height,
    top: 0,
    left: 0,
    right: width,
    bottom: height,
    toJSON: () => ({}),
  } as DOMRectReadOnly;
  return {
    target,
    contentRect,
    borderBoxSize: [],
    contentBoxSize: [],
    devicePixelContentBoxSize: [],
  };
}

class ControllableResizeObserver implements ResizeObserver {
  readonly callback: ResizeObserverCallback;
  readonly observed = new Set<Element>();

  constructor(callback: ResizeObserverCallback) {
    this.callback = callback;
    controllableResizeObservers.push(this);
  }

  observe(target: Element): void {
    this.observed.add(target);
  }

  unobserve(target: Element): void {
    this.observed.delete(target);
  }

  disconnect(): void {
    this.observed.clear();
  }
}

/** Delivers one size to every observer of `target`; returns how many saw it. */
function emitResize(target: Element, width: number, height: number): number {
  Object.defineProperties(target, {
    clientWidth: { configurable: true, value: width },
    clientHeight: { configurable: true, value: height },
  });
  const observers = controllableResizeObservers.filter((candidate) =>
    candidate.observed.has(target),
  );
  for (const observer of observers) {
    observer.callback([resizeEntry(target, width, height)], observer);
  }
  return observers.length;
}

function viewportArea(surface: HTMLElement): Element {
  const area = surface.closest("[data-browser-viewport-area]");
  if (area === null) throw new Error("expected the viewport area");
  return area;
}

Object.defineProperty(globalThis, "ResizeObserver", {
  configurable: true,
  writable: true,
  value: ControllableResizeObserver,
});

function armPeekTile(stream: FakeStreamSession): void {
  fireEvent.focus(
    screen.getByRole("button", { name: "Browser screencast controls" }),
  );
  act(() => {
    stream.emit({ kind: "armed", hasBinaryPayload: false, armEpoch: 1 }, null);
  });
}

function renderStreamTile(): FakeStreamSession {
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
  return liveStream();
}

function agentWatchSessions(
  fitOwnerId: string | undefined,
): BrowserSessionsState {
  const sessions = peekSessions(PEEK_NODE, null);
  const item = sessions.items[0];
  return {
    ...sessions,
    supportsNativeBrowserShape: true,
    viewports: {
      [PEEK_NODE.tabId]: {
        sessionId: PEEK_NODE.sessionId,
        tabId: PEEK_NODE.tabId,
        intent: { mode: "fixed", width: 900, height: 700 },
        applied: { width: 900, height: 700, dpr: 1 },
        revision: 1,
        source: "agent",
        fitOwnerId: fitOwnerId ?? "another-viewer",
        touch: false,
      } satisfies BrowserViewportState,
    },
    items: [
      {
        ...item,
        tabs: item.tabs.map((tab) => ({ ...tab, agentDriven: true })),
      },
    ],
  };
}

function heldBy(
  viewerId: string,
  session: {
    readonly openedBy: BrowserSessionInfo["openedBy"];
    readonly agentDriven: boolean;
  },
  actions: Pick<BrowserSessionsState, "takeOverTab" | "releaseTab">,
): BrowserSessionsState {
  const sessions = agentWatchSessions(viewerId);
  const item = sessions.items[0];
  return {
    ...sessions,
    ...actions,
    items: [
      {
        ...item,
        openedBy: session.openedBy,
        tabs: item.tabs.map((tab) => ({
          ...tab,
          agentDriven: session.agentDriven,
        })),
      },
    ],
  };
}

function peerOwnedNonAgentSessions(
  reportViewport: BrowserSessionsState["reportViewport"],
): BrowserSessionsState {
  const sessions = peekSessions(PEEK_NODE, null);
  return {
    ...sessions,
    supportsNativeBrowserShape: true,
    viewports: {
      [PEEK_NODE.tabId]: {
        sessionId: PEEK_NODE.sessionId,
        tabId: PEEK_NODE.tabId,
        intent: { mode: "fit" },
        applied: { width: 800, height: 600, dpr: 1 },
        revision: 1,
        source: "user",
        fitOwnerId: "other-viewer",
        touch: false,
      },
    },
    reportViewport,
  };
}

function peekTileElement(): ReactElement {
  return peekTileElementFor(PEEK_NODE, hookState.visible);
}

function peekTileElementFor(
  node: BrowserPeekNode,
  visible: boolean,
): ReactElement {
  return (
    <BrowserPeekTile
      scope={{ kind: "epic", epicId: "epic-1" }}
      visible={visible}
      onConvertToPip={() => {}}
      onRequestNewTab={null}
      onRequestCloseTab={null}
      node={node}
      completeMeans="ended"
    />
  );
}

/**
 * Keeps one tile mounted while the sessions value changes, so an open dialog
 * (keyed by generation) is the same instance after the tab becomes native.
 */
function NativeBoundFlip(props: {
  readonly initial: BrowserSessionsState | null;
  readonly bindRef: { current: (() => void) | null };
}): ReactElement {
  const [sessions, setSessions] = useState(props.initial);
  const { bindRef } = props;
  useEffect(() => {
    bindRef.current = () => {
      setSessions(peekSessions(PEEK_NODE, "native-window"));
    };
  });
  return (
    <BrowserSessionsContext.Provider value={sessions}>
      {peekTileElement()}
    </BrowserSessionsContext.Provider>
  );
}

function promptResponseInput(): HTMLInputElement {
  const prompt = screen.getByRole("textbox", { name: "Prompt response" });
  if (!(prompt instanceof HTMLInputElement)) {
    throw new Error("expected prompt input");
  }
  return prompt;
}

/**
 * Types `MAX + 10` while the route is unbounded, then marks the same dialog's
 * tab native. The returned input is that same node, now under the bound.
 */
function expectBoundAfterNative(
  initial: BrowserSessionsState | null,
  generation: number,
): {
  readonly prompt: HTMLInputElement;
  readonly stream: FakeStreamSession;
  readonly answer: string;
} {
  const bindRef: { current: (() => void) | null } = { current: null };
  renderPeekTile(<NativeBoundFlip initial={initial} bindRef={bindRef} />);
  const stream = liveStream();
  armPeekTile(stream);
  const answer = overLongPrompt();
  act(() => {
    stream.emit(
      {
        kind: "dialogOpened",
        hasBinaryPayload: false,
        generation,
        type: "prompt",
        message: "Prompt message",
        defaultValue: "initial value",
      },
      null,
    );
  });
  const drafted = promptResponseInput();
  fireEvent.change(drafted, { target: { value: answer } });
  if (drafted.value !== answer) {
    throw new Error("expected the draft to keep every typed character");
  }
  const bindNow = bindRef.current;
  if (bindNow === null) {
    throw new Error("expected the native bind");
  }
  act(() => {
    bindNow();
  });
  const prompt = promptResponseInput();
  if (prompt !== drafted) {
    throw new Error("expected the same prompt dialog");
  }
  return { prompt, stream, answer };
}

function renderBoundPeek(boundWindowId: string | null): FakeStreamSession {
  renderPeekTile(
    <BrowserSessionsContext.Provider
      value={peekSessions(PEEK_NODE, boundWindowId)}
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
    </BrowserSessionsContext.Provider>,
  );
  return liveStream();
}

function submitPromptAnswer(
  stream: FakeStreamSession,
  generation: number,
  defaultValue: string,
  typed: string | null,
): HTMLInputElement {
  act(() => {
    stream.emit(
      {
        kind: "dialogOpened",
        hasBinaryPayload: false,
        generation,
        type: "prompt",
        message: "Prompt message",
        defaultValue,
      },
      null,
    );
  });
  const prompt = screen.getByRole("textbox", { name: "Prompt response" });
  if (!(prompt instanceof HTMLInputElement)) {
    throw new Error("expected prompt input");
  }
  if (typed !== null) {
    fireEvent.change(prompt, { target: { value: typed } });
  }
  fireEvent.click(screen.getByRole("button", { name: "OK" }));
  return prompt;
}

function imeInput(): HTMLTextAreaElement {
  const ime = screen.getByRole("textbox", { name: "Browser IME input" });
  if (!(ime instanceof HTMLTextAreaElement)) {
    throw new Error("expected the browser IME textarea");
  }
  return ime;
}

function emitArmed(stream: FakeStreamSession, armEpoch: number): void {
  act(() => {
    stream.emit({ kind: "armed", hasBinaryPayload: false, armEpoch }, null);
  });
}

function emitRevoked(
  stream: FakeStreamSession,
  armEpoch: number,
  cause: "denied" | "stolen" | "disarmed",
): void {
  act(() => {
    stream.emit(
      { kind: "revoked", hasBinaryPayload: false, armEpoch, cause },
      null,
    );
  });
}

/** Armed once, then revoked, so the IME keeps focus and nothing is in flight. */
function focusedUnarmedIme(): {
  readonly stream: FakeStreamSession;
  readonly ime: HTMLTextAreaElement;
} {
  const stream = renderStreamTile();
  armPeekTile(stream);
  const ime = imeInput();
  emitRevoked(stream, 1, "stolen");
  return { stream, ime };
}

function armFrame(armEpoch: number): Record<string, unknown> {
  return { kind: "arm", hasBinaryPayload: false, armEpoch };
}

/** jsdom's `InputEvent` honors `inputType` and `data`. `fireEvent.input` does not: it builds a plain `Event`. */
function imeInsertEvent(
  inputType: "insertText" | "insertReplacementText" | "insertCompositionText",
  data: string,
): InputEvent {
  return new InputEvent("input", {
    bubbles: true,
    cancelable: true,
    inputType,
    data,
  });
}

function insertTextFrames(
  stream: FakeStreamSession,
): Array<Record<string, unknown>> {
  return stream.sentFrames.filter((frame) => frame.kind === "insertText");
}

function pastePlain(target: HTMLElement, text: string): Event {
  const event = createEvent.paste(target, {
    clipboardData: {
      files: [],
      items: [],
      types: ["text/plain"],
      getData: (type: string) => (type === "text/plain" ? text : ""),
    },
  });
  fireEvent(target, event);
  return event;
}

/** The native event React's `onBeforeInput` never sees. */
function compositionBeforeInput(): InputEvent {
  return new InputEvent("beforeinput", {
    bubbles: true,
    cancelable: true,
    inputType: "insertCompositionText",
  });
}

function dispatchReloadChord(target: HTMLElement): KeyboardEvent {
  const mac = isMac();
  const chord = new KeyboardEvent("keydown", {
    bubbles: true,
    cancelable: true,
    key: "r",
    code: "KeyR",
    metaKey: mac,
    ctrlKey: !mac,
  });
  target.dispatchEvent(chord);
  return chord;
}

/** A host `navState` frame, the same route the socket delivers. */
function emitNavState(
  stream: FakeStreamSession,
  url: string,
  loading: boolean,
): void {
  act(() => {
    stream.emit(
      {
        kind: "navState",
        hasBinaryPayload: false,
        url,
        canGoBack: false,
        canGoForward: false,
        loading,
      },
      null,
    );
  });
}

/** Hover, then the host grants it. Control stays unpublished. */
function grantHoverPreArm(stream: FakeStreamSession): void {
  fireEvent.pointerEnter(
    screen.getByRole("button", { name: "Browser screencast controls" }),
  );
  const armEpoch = framesOfKind(stream, "preArm").at(-1)?.armEpoch;
  if (typeof armEpoch !== "number") {
    throw new Error("expected a hover pre-arm");
  }
  act(() => {
    stream.emit({ kind: "armed", hasBinaryPayload: false, armEpoch }, null);
  });
}

function emitDialogSettled(
  stream: FakeStreamSession,
  generation: number,
): void {
  act(() => {
    stream.emit(
      {
        kind: "dialogSettled",
        hasBinaryPayload: false,
        generation,
      },
      null,
    );
  });
}

function framesOfKind(
  stream: FakeStreamSession,
  kind: string,
): Array<Record<string, unknown>> {
  return stream.sentFrames.filter((frame) => frame.kind === kind);
}

/** Prompt text from the latest dialog answer, or a throw when that frame is absent. */
function latestPromptText(stream: FakeStreamSession): string {
  const response = framesOfKind(stream, "dialogResponse").at(-1);
  if (response === undefined) {
    throw new Error("expected dialog response");
  }
  const promptText = response.promptText;
  if (typeof promptText !== "string") {
    throw new Error("expected prompt text");
  }
  return promptText;
}

function overLongPrompt(): string {
  return "a".repeat(BROWSER_DIALOG_MESSAGE_MAX_CHARS + 10);
}

/**
 * Element blur, then the window blur, then focus back on the same element.
 * Nothing here calls `blur()` or `focus()`, so `document.activeElement` stays
 * inside the viewport and the restore record survives.
 */
function recordWindowRestore(element: HTMLElement): void {
  element.dispatchEvent(new FocusEvent("blur"));
  element.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
  window.dispatchEvent(new FocusEvent("blur"));
  element.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
}

describe("BrowserPeekTile", () => {
  beforeEach(() => {
    clearPeekFrameCache();
    hookState.visible = true;
    hookState.streamClient = new FakeStreamClient(true);
    hookState.streamClientFactory = null;
    controllableResizeObservers = [];
    coarsePointerSnapshot.value = false;
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.restoreAllMocks();
    clearPeekFrameCache();
    hookState.streamClientFactory = null;
    coarsePointerSnapshot.value = false;
    // The restore flag is module state. A pointer ends it so a later open in
    // this file is not treated as the window handing focus back.
    window.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
  });

  it("does not dispatch during render when the peek stream client identity churns", () => {
    hookState.streamClientFactory = () => new FakeStreamClient(false);
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {
      return undefined;
    });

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

    expect(consoleError).not.toHaveBeenCalledWith(
      expect.stringContaining("Too many re-renders"),
    );
    expect(consoleError).not.toHaveBeenCalledWith(
      expect.stringContaining("Maximum update depth exceeded"),
    );
  });

  it("keeps an agent-driven watch-only tile from arming or sending focused IME input", () => {
    renderPeekTile(
      <BrowserSessionsContext.Provider
        value={agentWatchSessions("another-viewer")}
      >
        {peekTileElement()}
      </BrowserSessionsContext.Provider>,
    );
    const stream = liveStream();
    const overlay = screen.getByRole("button", {
      name: "Browser screencast controls",
    });
    const ime = imeInput();

    fireEvent.focus(overlay);
    fireEvent.focus(ime);
    fireEvent.keyDown(ime, { key: "a", code: "KeyA" });
    fireEvent(
      ime,
      new InputEvent("input", {
        bubbles: true,
        inputType: "insertText",
        data: "a",
      }),
    );
    ime.value = "a";
    ime.setSelectionRange(1, 1);
    fireEvent.select(ime);

    expect(screen.getByRole("button", { name: "Take over" })).toBeTruthy();
    expect(stream.sentFrames.filter((frame) => frame.kind === "arm")).toEqual(
      [],
    );
    expect(
      stream.sentFrames.filter(
        (frame) =>
          frame.kind === "keyboard" ||
          frame.kind === "insertText" ||
          frame.kind === "textEdit" ||
          frame.kind === "textSelect",
      ),
    ).toEqual([]);
  });

  it("takes over an agent tab deliberately and offers release only to its owner", () => {
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(848);
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(648);
    const takeOverTab =
      vi.fn<NonNullable<BrowserSessionsState["takeOverTab"]>>();
    const releaseTab = vi.fn<NonNullable<BrowserSessionsState["releaseTab"]>>();
    const sessions = {
      ...agentWatchSessions("another-viewer"),
      takeOverTab,
      releaseTab,
    };
    const view = renderPeekTile(
      <BrowserSessionsContext.Provider value={sessions}>
        {peekTileElement()}
      </BrowserSessionsContext.Provider>,
    );

    expect(
      screen.queryByRole("button", { name: "Release control" }),
    ).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Take over" }));
    expect(takeOverTab).toHaveBeenCalledTimes(1);
    const viewerId = takeOverTab.mock.calls[0][2];
    expect(takeOverTab).toHaveBeenCalledWith(
      PEEK_NODE.sessionId,
      PEEK_NODE.tabId,
      viewerId,
    );

    const currentViewport = sessions.viewports[PEEK_NODE.tabId];
    if (currentViewport === undefined) {
      throw new Error("expected current viewport fixture");
    }
    const owned = {
      ...sessions,
      viewports: {
        ...sessions.viewports,
        [PEEK_NODE.tabId]: {
          ...currentViewport,
          fitOwnerId: viewerId,
        },
      },
    };
    view.rerender(
      <BrowserSessionsContext.Provider value={owned}>
        {peekTileElement()}
      </BrowserSessionsContext.Provider>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Release control" }));
    expect(releaseTab).toHaveBeenCalledExactlyOnceWith(
      PEEK_NODE.sessionId,
      PEEK_NODE.tabId,
      viewerId,
    );
  });

  it("keeps Release on a tab the agent opened after the agent stops acting on it", () => {
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(848);
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(648);
    const takeOverTab =
      vi.fn<NonNullable<BrowserSessionsState["takeOverTab"]>>();
    const releaseTab = vi.fn<NonNullable<BrowserSessionsState["releaseTab"]>>();
    const sessions = {
      ...agentWatchSessions("another-viewer"),
      takeOverTab,
      releaseTab,
    };
    const view = renderPeekTile(
      <BrowserSessionsContext.Provider value={sessions}>
        {peekTileElement()}
      </BrowserSessionsContext.Provider>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Take over" }));
    const viewerId = takeOverTab.mock.calls[0][2];

    view.rerender(
      <BrowserSessionsContext.Provider
        value={heldBy(
          viewerId,
          { openedBy: "agent", agentDriven: false },
          {
            takeOverTab,
            releaseTab,
          },
        )}
      >
        {peekTileElement()}
      </BrowserSessionsContext.Provider>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Release control" }));

    expect(releaseTab).toHaveBeenCalledExactlyOnceWith(
      PEEK_NODE.sessionId,
      PEEK_NODE.tabId,
      viewerId,
    );
  });

  it("offers no Release on a held tab the person opened", () => {
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(848);
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(648);
    const takeOverTab =
      vi.fn<NonNullable<BrowserSessionsState["takeOverTab"]>>();
    const view = renderPeekTile(
      <BrowserSessionsContext.Provider
        value={{
          ...agentWatchSessions("another-viewer"),
          takeOverTab,
        }}
      >
        {peekTileElement()}
      </BrowserSessionsContext.Provider>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Take over" }));
    const viewerId = takeOverTab.mock.calls[0][2];

    view.rerender(
      <BrowserSessionsContext.Provider
        value={heldBy(
          viewerId,
          { openedBy: "user", agentDriven: true },
          {
            takeOverTab,
            releaseTab: () => undefined,
          },
        )}
      >
        {peekTileElement()}
      </BrowserSessionsContext.Provider>,
    );

    expect(
      screen.queryByRole("button", { name: "Release control" }),
    ).toBeNull();
  });

  it("takes an agent's tab at once on a phone, before any width settle, with its measured touch shape", () => {
    vi.useFakeTimers();
    coarsePointerSnapshot.value = true;
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(800);
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(600);
    const events: string[] = [];
    const reportViewport = vi.fn<BrowserSessionsState["reportViewport"]>(
      (report) => {
        events.push(report.claim ? "claim" : "shape");
      },
    );
    const takeOverTab = vi.fn<NonNullable<BrowserSessionsState["takeOverTab"]>>(
      () => {
        events.push("takeover");
      },
    );
    renderPeekTile(
      <BrowserSessionsContext.Provider
        value={{
          ...agentWatchSessions("another-viewer"),
          reportViewport,
          takeOverTab,
        }}
      >
        {peekTileElement()}
      </BrowserSessionsContext.Provider>,
    );
    events.length = 0;

    fireEvent.click(screen.getByRole("button", { name: "Take over" }));

    expect(events).toEqual(["takeover", "claim"]);
    expect(takeOverTab).toHaveBeenCalledExactlyOnceWith(
      PEEK_NODE.sessionId,
      PEEK_NODE.tabId,
      expect.any(String),
    );
    expect(reportViewport.mock.calls.map(([report]) => report)).toMatchObject([
      { claim: true, geometry: { width: 800, height: 600, touch: true } },
    ]);
  });

  it("starts a rebound tab with its own opening loader and no prior picture", () => {
    const nodeA = PEEK_NODE;
    const nodeB: BrowserPeekNode = {
      ...PEEK_NODE,
      tabId: "headless-tab-2",
    };
    additionalPeekFrameKey = browserPeekFrameKey(nodeB);
    clearLastBrowserPeekFrame(additionalPeekFrameKey);

    const tileFor = (node: BrowserPeekNode) => (
      <BrowserPeekTile
        scope={{ kind: "epic", epicId: "epic-1" }}
        visible={hookState.visible}
        onConvertToPip={() => {}}
        onRequestNewTab={null}
        onRequestCloseTab={null}
        node={node}
        completeMeans="ended"
      />
    );
    const rendered = renderPeekTile(tileFor(nodeA));
    receivePaintedJpeg(liveStream(), 7);
    const frameA = screen
      .getByAltText("Browser screencast")
      .getAttribute("src");
    expect(screen.queryByTestId("screencast-connecting")).toBeNull();

    rendered.rerender(tileFor(nodeB));

    expect(screen.queryByAltText("Browser screencast")).toBeNull();
    expect(
      Array.from(
        rendered.container.querySelectorAll("img"),
        (image) => image.src,
      ),
    ).not.toContain(frameA);
    expect(screen.getByTestId("screencast-connecting")).toBeTruthy();
  });

  it("clears a retained picture and ignores late frames after a cache generation reset", () => {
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
    const staleViewerStream = liveStream();
    receivePaintedJpeg(staleViewerStream, 7);
    expect(screen.getByAltText("Browser screencast")).toBeTruthy();
    expect(
      getLastBrowserPeekFrame(browserPeekFrameKey(PEEK_NODE)),
    ).not.toBeNull();

    act(() => {
      clearAllBrowserPeekFrames();
    });
    expect(screen.queryByAltText("Browser screencast")).toBeNull();
    expect(screen.getByTestId("screencast-connecting")).toBeTruthy();
    expect(getLastBrowserPeekFrame(browserPeekFrameKey(PEEK_NODE))).toBeNull();

    act(() => {
      staleViewerStream.emit(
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
        new Uint8Array([8]),
      );
    });

    expect(screen.queryByAltText("Browser screencast")).toBeNull();
    expect(screen.getByTestId("screencast-connecting")).toBeTruthy();
    expect(getLastBrowserPeekFrame(browserPeekFrameKey(PEEK_NODE))).toBeNull();
  });

  it("renders JPEG frames and acks on arrival, before the image is presented", () => {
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
    const stream = liveStream();
    act(() => {
      stream.emitStatus("open");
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

    // Ack fires the moment the frame arrives over the wire - the host gates
    // its next capture on it, and waiting for paint would outrun the host.
    expect(stream.sentFrames).toContainEqual({
      kind: "ack",
      hasBinaryPayload: false,
      sequence: 7,
    });
    expect(screen.getByAltText("Browser screencast").getAttribute("src")).toBe(
      "data:image/jpeg;base64,AQID",
    );

    const ackCountBeforePaint = stream.sentFrames.filter(
      (frame) => frame.kind === "ack",
    ).length;
    const image = screen.getByAltText("Browser screencast");
    Object.defineProperties(image, {
      complete: { configurable: true, value: true },
      currentSrc: { configurable: true, value: image.getAttribute("src") },
      naturalWidth: { configurable: true, value: 800 },
    });
    fireEvent.load(image);

    // Paint does not ack again - it only latches the presented sequence.
    expect(
      stream.sentFrames.filter((frame) => frame.kind === "ack"),
    ).toHaveLength(ackCountBeforePaint);
  });

  it("renders a terminal screencast frame", () => {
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
    const stream = liveStream();

    act(() => {
      stream.emit(
        {
          kind: "complete",
          hasBinaryPayload: false,
        },
        null,
      );
    });

    expect(screen.getByText("Ended")).toBeTruthy();
    expect(screen.getByText("Screencast ended.")).toBeTruthy();
  });

  it("keeps the last painted picture uncovered during native handoff", () => {
    renderPeekTile(
      <BrowserPeekTile
        scope={{ kind: "epic", epicId: "epic-1" }}
        visible={hookState.visible}
        onConvertToPip={() => {}}
        onRequestNewTab={null}
        onRequestCloseTab={null}
        node={PEEK_NODE}
        completeMeans="native-handoff"
      />,
    );
    const stream = liveStream();

    act(() => {
      stream.emitStatus("open");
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
    const image = screen.getByAltText("Browser screencast");
    fireEvent.load(image);
    act(() => {
      stream.emit(
        {
          kind: "complete",
          hasBinaryPayload: false,
        },
        null,
      );
    });

    expect(screen.getByAltText("Browser screencast")).toBe(image);
    expect(image.getAttribute("src")).toBe("data:image/jpeg;base64,AQID");
    expect(screen.queryByText("Going native")).toBeNull();
    expect(screen.queryByText("Handing off to the native tab.")).toBeNull();
  });

  it("reads a native-elsewhere complete frame as an honest terminal state, not a handoff spinner", () => {
    // `completeMeans="native-elsewhere"`: a client with no native window of
    // its own for the session's host (e.g. a viewer-only client, or an
    // electron-capable client on a DIFFERENT host than the session's) gets the
    // same `complete` frame for a tab that will never stream here. It must not
    // read as "Going native" (nothing is arriving) nor as "Ended" (the tab is
    // not dead, it is just unreachable from this client).
    renderPeekTile(
      <BrowserPeekTile
        scope={{ kind: "epic", epicId: "epic-1" }}
        visible={hookState.visible}
        onConvertToPip={() => {}}
        onRequestNewTab={null}
        onRequestCloseTab={null}
        node={PEEK_NODE}
        completeMeans="native-elsewhere"
      />,
    );
    const stream = liveStream();

    act(() => {
      stream.emit(
        {
          kind: "complete",
          hasBinaryPayload: false,
        },
        null,
      );
    });

    expect(screen.getByText("Open natively")).toBeTruthy();
    // The machine is NAMED. A routed agent can place a native tab on a third
    // machine - neither this viewer's nor its chat's - and "that host" is then
    // a referent the reader cannot resolve from anything on screen.
    expect(
      screen.getByText(
        "This tab is open in the Traycer desktop app on Studio Mac, so it can't be streamed here.",
      ),
    ).toBeTruthy();
    expect(screen.queryByText("Going native")).toBeNull();
    expect(screen.queryByText("Ended")).toBeNull();
  });

  it("ignores callbacks from a replaced screencast subscription", () => {
    const rendered = renderPeekTile(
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
    const retired = liveStream();
    hookState.visible = false;
    rendered.rerender(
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
    hookState.visible = true;
    rendered.rerender(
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
    const current = liveStream();
    expect(current).not.toBe(retired);
    act(() => {
      current.emit({ kind: "complete", hasBinaryPayload: false }, null);
      retired.emit(
        {
          kind: "started",
          hasBinaryPayload: false,
          frameWidth: 800,
          frameHeight: 600,
          deviceScaleFactor: 1,
        },
        null,
      );
      retired.emitStatus("closed");
    });

    expect(screen.getByText("Ended")).toBeTruthy();
    expect(screen.getByText("Screencast ended.")).toBeTruthy();
  });

  it("pre-arms on hover and stops re-claiming once the host denies it", () => {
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
    const stream = liveStream();
    const controls = screen.getByRole("button", {
      name: "Browser screencast controls",
    });

    fireEvent.pointerEnter(controls);
    expect(stream.sentFrames).toContainEqual({
      kind: "preArm",
      hasBinaryPayload: false,
      armEpoch: 1,
    });

    act(() => {
      stream.emit(
        {
          kind: "revoked",
          hasBinaryPayload: false,
          armEpoch: 1,
          cause: "denied",
        },
        null,
      );
    });
    fireEvent.pointerLeave(controls);
    fireEvent.pointerEnter(controls);

    // Someone else is driving: hovering across the tile must not storm the
    // control plane with claims that will be refused again.
    expect(
      stream.sentFrames.filter((frame) => frame.kind === "preArm"),
    ).toHaveLength(1);
    expect(controls.className).not.toContain("ring-primary");
  });

  it("shows no control chrome for a hover pre-arm and lights it on the click", () => {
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
    const stream = liveStream();
    const controls = screen.getByRole("button", {
      name: "Browser screencast controls",
    });

    fireEvent.pointerEnter(controls);
    act(() => {
      stream.emit(
        { kind: "armed", hasBinaryPayload: false, armEpoch: 1 },
        null,
      );
    });

    // The claim is granted, but hovering is not controlling.
    expect(screen.queryByText("Controlling")).toBeNull();
    expect(peekTile().querySelector(".ring-primary")).toBeNull();

    fireEvent.pointerDown(controls, {
      pointerId: 1,
      clientX: 100,
      clientY: 100,
      button: 0,
      buttons: 1,
    });

    // No second arm round trip: the claim it needed was already there.
    expect(
      stream.sentFrames.filter((frame) => frame.kind === "arm"),
    ).toHaveLength(0);
    expect(peekTile().querySelector(".ring-primary")).not.toBeNull();
  });

  it("ignores an armed ack that arrives after an explicit Release", () => {
    renderPeekTile(
      <BrowserSessionsContext.Provider
        value={agentOpenedHeldHereSessions(PEEK_NODE, () => undefined)}
      >
        {peekTileElement()}
      </BrowserSessionsContext.Provider>,
    );
    const stream = liveStream();
    const controls = screen.getByRole("button", {
      name: "Browser screencast controls",
    });

    fireEvent.focus(controls);
    expect(stream.sentFrames).toContainEqual({
      kind: "arm",
      hasBinaryPayload: false,
      armEpoch: 1,
    });
    act(() => {
      stream.emit(
        { kind: "armed", hasBinaryPayload: false, armEpoch: 1 },
        null,
      );
    });
    fireEvent.click(screen.getByRole("button", { name: "Release control" }));
    expect(stream.sentFrames).toContainEqual({
      kind: "disarm",
      hasBinaryPayload: false,
      armEpoch: 1,
    });
    act(() => {
      stream.emit(
        { kind: "armed", hasBinaryPayload: false, armEpoch: 1 },
        null,
      );
    });

    expect(controls.className).not.toContain("ring-primary");
    fireEvent.keyDown(controls, { code: "KeyA", key: "a" });
    expect(stream.sentFrames).not.toContainEqual(
      expect.objectContaining({ kind: "keyboard" }),
    );
  });

  it("renders an alert overlay and responds with its generation", () => {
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
    const stream = liveStream();
    armPeekTile(stream);
    act(() => {
      stream.emit(
        {
          kind: "dialogOpened",
          hasBinaryPayload: false,
          generation: 7,
          type: "alert",
          message: "Alert message",
          defaultValue: "",
        },
        null,
      );
    });

    expect(
      screen.getByRole("dialog", { name: "alert dialog" }).textContent,
    ).toContain("Alert message");
    fireEvent.click(screen.getByRole("button", { name: "OK" }));

    expect(stream.sentFrames).toContainEqual({
      kind: "dialogResponse",
      hasBinaryPayload: false,
      armEpoch: 1,
      generation: 7,
      accept: true,
      promptText: null,
    });
  });

  it("renders confirm and prompt overlays with dismiss and prompt responses", () => {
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
    const stream = liveStream();
    armPeekTile(stream);
    act(() => {
      stream.emit(
        {
          kind: "dialogOpened",
          hasBinaryPayload: false,
          generation: 8,
          type: "confirm",
          message: "Confirm message",
          defaultValue: "",
        },
        null,
      );
    });
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(stream.sentFrames).toContainEqual({
      kind: "dialogResponse",
      hasBinaryPayload: false,
      armEpoch: 1,
      generation: 8,
      accept: false,
      promptText: null,
    });

    act(() => {
      stream.emit(
        {
          kind: "dialogOpened",
          hasBinaryPayload: false,
          generation: 9,
          type: "prompt",
          message: "Prompt message",
          defaultValue: "initial value",
        },
        null,
      );
    });
    const prompt = screen.getByRole("textbox", { name: "Prompt response" });
    if (!(prompt instanceof HTMLInputElement)) {
      throw new Error("expected prompt input");
    }
    expect(prompt.value).toBe("initial value");
    fireEvent.change(prompt, { target: { value: "typed value" } });
    fireEvent.click(screen.getByRole("button", { name: "OK" }));

    expect(stream.sentFrames).toContainEqual({
      kind: "dialogResponse",
      hasBinaryPayload: false,
      armEpoch: 1,
      generation: 9,
      accept: true,
      promptText: "typed value",
    });
  });

  it("sends the first protocol-max characters of a longer prompt answer on a native-bound tab", () => {
    const stream = renderBoundPeek("native-window");
    armPeekTile(stream);
    act(() => {
      stream.emit(
        {
          kind: "dialogOpened",
          hasBinaryPayload: false,
          generation: 12,
          type: "prompt",
          message: "Prompt message",
          defaultValue: "initial value",
        },
        null,
      );
    });
    const prompt = screen.getByRole("textbox", { name: "Prompt response" });
    if (!(prompt instanceof HTMLInputElement)) {
      throw new Error("expected prompt input");
    }
    const answer = overLongPrompt();
    fireEvent.change(prompt, { target: { value: answer } });
    fireEvent.click(screen.getByRole("button", { name: "OK" }));

    const promptText = latestPromptText(stream);
    expect(promptText.length).toBe(BROWSER_DIALOG_MESSAGE_MAX_CHARS);
    expect(promptText).toBe(answer.slice(0, BROWSER_DIALOG_MESSAGE_MAX_CHARS));
    expect(prompt.getAttribute("maxlength")).toBe(
      String(BROWSER_DIALOG_MESSAGE_MAX_CHARS),
    );
    expect(stream.sentFrames).toContainEqual({
      kind: "dialogResponse",
      hasBinaryPayload: false,
      armEpoch: 1,
      generation: 12,
      accept: true,
      promptText,
    });
  });

  it("sends the first protocol-max characters of an unchanged longer prompt default on a native-bound tab", () => {
    const stream = renderBoundPeek("native-window");
    armPeekTile(stream);
    const answer = overLongPrompt();
    act(() => {
      stream.emit(
        {
          kind: "dialogOpened",
          hasBinaryPayload: false,
          generation: 13,
          type: "prompt",
          message: "Prompt message",
          defaultValue: answer,
        },
        null,
      );
    });
    fireEvent.click(screen.getByRole("button", { name: "OK" }));

    const promptText = latestPromptText(stream);
    expect(promptText.length).toBe(BROWSER_DIALOG_MESSAGE_MAX_CHARS);
    expect(promptText).toBe(answer.slice(0, BROWSER_DIALOG_MESSAGE_MAX_CHARS));
  });

  it("sends a full prompt answer when the peeked tab's boundWindowId is null", () => {
    const stream = renderBoundPeek(null);
    armPeekTile(stream);
    const answer = overLongPrompt();

    let responseCount = framesOfKind(stream, "dialogResponse").length;
    const typed = submitPromptAnswer(stream, 14, "initial value", answer);
    const typedResponses = framesOfKind(stream, "dialogResponse");
    expect(typedResponses).toHaveLength(responseCount + 1);
    expect(typedResponses.at(-1)).toMatchObject({
      generation: 14,
      promptText: answer,
    });
    expect(typed.getAttribute("maxlength")).toBeNull();

    responseCount = framesOfKind(stream, "dialogResponse").length;
    const untouched = submitPromptAnswer(stream, 15, answer, null);
    const defaultResponses = framesOfKind(stream, "dialogResponse");
    expect(defaultResponses).toHaveLength(responseCount + 1);
    expect(defaultResponses.at(-1)).toMatchObject({
      generation: 15,
      promptText: answer,
    });
    expect(untouched.getAttribute("maxlength")).toBeNull();
  });

  it("sends a full prompt answer when there is no browser sessions context", () => {
    const stream = renderStreamTile();
    armPeekTile(stream);
    const answer = overLongPrompt();

    let responseCount = framesOfKind(stream, "dialogResponse").length;
    const typed = submitPromptAnswer(stream, 16, "initial value", answer);
    const typedResponses = framesOfKind(stream, "dialogResponse");
    expect(typedResponses).toHaveLength(responseCount + 1);
    expect(typedResponses.at(-1)).toMatchObject({
      generation: 16,
      promptText: answer,
    });
    expect(typed.getAttribute("maxlength")).toBeNull();

    responseCount = framesOfKind(stream, "dialogResponse").length;
    const untouched = submitPromptAnswer(stream, 17, answer, null);
    const defaultResponses = framesOfKind(stream, "dialogResponse");
    expect(defaultResponses).toHaveLength(responseCount + 1);
    expect(defaultResponses.at(-1)).toMatchObject({
      generation: 17,
      promptText: answer,
    });
    expect(untouched.getAttribute("maxlength")).toBeNull();
  });

  it("bounds a prompt draft once a headless tab becomes native", () => {
    const bound = expectBoundAfterNative(peekSessions(PEEK_NODE, null), 18);
    expect(bound.prompt.value.length).toBe(BROWSER_DIALOG_MESSAGE_MAX_CHARS);
    expect(bound.prompt.value).toBe(
      bound.answer.slice(0, BROWSER_DIALOG_MESSAGE_MAX_CHARS),
    );
    fireEvent.click(screen.getByRole("button", { name: "OK" }));
    const promptText = latestPromptText(bound.stream);
    expect(promptText.length).toBe(BROWSER_DIALOG_MESSAGE_MAX_CHARS);
    expect(promptText).toBe(
      bound.answer.slice(0, BROWSER_DIALOG_MESSAGE_MAX_CHARS),
    );
  });

  it("bounds a prompt draft once a tab with no sessions context becomes native", () => {
    const bound = expectBoundAfterNative(null, 19);
    expect(bound.prompt.value.length).toBe(BROWSER_DIALOG_MESSAGE_MAX_CHARS);
    expect(bound.prompt.value).toBe(
      bound.answer.slice(0, BROWSER_DIALOG_MESSAGE_MAX_CHARS),
    );
    fireEvent.click(screen.getByRole("button", { name: "OK" }));
    const promptText = latestPromptText(bound.stream);
    expect(promptText.length).toBe(BROWSER_DIALOG_MESSAGE_MAX_CHARS);
    expect(promptText).toBe(
      bound.answer.slice(0, BROWSER_DIALOG_MESSAGE_MAX_CHARS),
    );
  });

  it("drops stale dialog generations before presenting or responding", () => {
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
    const stream = liveStream();
    armPeekTile(stream);
    act(() => {
      stream.emit(
        {
          kind: "dialogOpened",
          hasBinaryPayload: false,
          generation: 11,
          type: "confirm",
          message: "Current dialog",
          defaultValue: "",
        },
        null,
      );
      stream.emit(
        {
          kind: "dialogOpened",
          hasBinaryPayload: false,
          generation: 10,
          type: "confirm",
          message: "Stale dialog",
          defaultValue: "",
        },
        null,
      );
    });

    expect(screen.getByText("Current dialog")).toBeTruthy();
    expect(screen.queryByText("Stale dialog")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "OK" }));
    expect(stream.sentFrames).toContainEqual(
      expect.objectContaining({
        kind: "dialogResponse",
        generation: 11,
      }),
    );
    expect(stream.sentFrames).not.toContainEqual(
      expect.objectContaining({
        kind: "dialogResponse",
        generation: 10,
      }),
    );
  });

  it("clears only the matching text-free dialog settlement", () => {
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
    const stream = liveStream();
    armPeekTile(stream);
    act(() => {
      stream.emit(
        {
          kind: "dialogOpened",
          hasBinaryPayload: false,
          generation: 7,
          type: "confirm",
          message: "Current dialog",
          defaultValue: "",
        },
        null,
      );
      stream.emit(
        {
          kind: "dialogSettled",
          hasBinaryPayload: false,
          generation: 6,
        },
        null,
      );
    });

    expect(screen.getByText("Current dialog")).toBeTruthy();
    act(() => {
      stream.emit(
        {
          kind: "dialogSettled",
          hasBinaryPayload: false,
          generation: 7,
        },
        null,
      );
    });
    expect(screen.queryByText("Current dialog")).toBeNull();
  });

  it("resets control state on reconnect, re-arms with a fresh epoch, and accepts a low dialog generation", () => {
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
    const stream = liveStream();
    armPeekTile(stream);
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
    fireEvent.load(screen.getByAltText("Browser screencast"));
    act(() => {
      stream.emit(
        {
          kind: "dialogOpened",
          hasBinaryPayload: false,
          generation: 9,
          type: "confirm",
          message: "Old dialog",
          defaultValue: "",
        },
        null,
      );
    });
    expect(screen.getByText("Old dialog")).toBeTruthy();
    const controls = screen.getByRole("button", {
      name: "Browser screencast controls",
    });
    const tile = screen.getByTestId(
      `browser-peek-tile-${PEEK_NODE.instanceId}`,
    );
    const image = screen.getByAltText("Browser screencast");
    vi.spyOn(image, "getBoundingClientRect").mockReturnValue(
      new DOMRect(0, 0, 800, 600),
    );

    act(() => {
      stream.emitStatus("reconnecting");
    });
    expect(tile.querySelector(".ring-primary")).toBeNull();
    expect(screen.queryByText("Old dialog")).toBeNull();

    act(() => {
      stream.emitStatus("open");
    });
    expect(stream.sentFrames).toContainEqual({
      kind: "arm",
      hasBinaryPayload: false,
      armEpoch: 2,
    });
    act(() => {
      stream.emit(
        { kind: "armed", hasBinaryPayload: false, armEpoch: 2 },
        null,
      );
    });
    fireEvent.pointerDown(controls, {
      clientX: 400,
      clientY: 300,
      button: 0,
      buttons: 1,
    });
    expect(stream.sentFrames).not.toContainEqual(
      expect.objectContaining({ kind: "pointer" }),
    );

    act(() => {
      stream.emit(
        {
          kind: "dialogOpened",
          hasBinaryPayload: false,
          generation: 1,
          type: "alert",
          message: "Reconnected dialog",
          defaultValue: "",
        },
        null,
      );
    });
    expect(screen.getByText("Reconnected dialog")).toBeTruthy();
  });

  it("does not re-arm a fresh open when the window restored focus to the IME", () => {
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
    const stream = liveStream();
    armPeekTile(stream);
    const ime = screen.getByRole("textbox", { name: "Browser IME input" });
    expect(document.activeElement).toBe(ime);
    recordWindowRestore(ime);
    fireEvent.focus(ime);
    expect(framesOfKind(stream, "arm")).toEqual([
      { kind: "arm", hasBinaryPayload: false, armEpoch: 1 },
    ]);

    act(() => {
      stream.emitStatus("reconnecting");
    });
    act(() => {
      stream.emitStatus("open");
    });

    // The reconnect above, with no window blur, is the case that still sends
    // `arm` epoch 2. This reopen is the same open onto a retained focus.
    expect(framesOfKind(stream, "arm")).toEqual([
      { kind: "arm", hasBinaryPayload: false, armEpoch: 1 },
    ]);
  });

  it("sends one insertText frame for a local CJK composition and shows its indicator", () => {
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
    const stream = liveStream();
    receivePaintedJpeg(stream, 7);
    armPeekTile(stream);
    const input = screen.getByRole("textbox", { name: "Browser IME input" });

    fireEvent.compositionStart(input);
    expect(screen.getByText("Composing text…")).toBeTruthy();
    fireEvent.input(input, { target: { value: "に" } });
    expect(
      stream.sentFrames.filter(
        (frame) => frame.kind === "keyboard" || frame.kind === "insertText",
      ),
    ).toEqual([]);

    fireEvent.compositionEnd(input, { data: "日本語" });

    expect(screen.queryByText("Composing text…")).toBeNull();
    expect(
      stream.sentFrames.filter((frame) => frame.kind === "keyboard"),
    ).toEqual([]);
    expect(
      stream.sentFrames.filter((frame) => frame.kind === "insertText"),
    ).toEqual([
      expect.objectContaining({
        kind: "insertText",
        hasBinaryPayload: false,
        armEpoch: 1,
        seq: 0,
        text: "日本語",
      }),
    ]);
  });

  it("sends one insertText for a soft-keyboard commit that never composed", () => {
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
    const stream = liveStream();
    armPeekTile(stream);
    const input = screen.getByRole("textbox", { name: "Browser IME input" });

    fireEvent(input, imeInsertEvent("insertText", " "));

    expect(insertTextFrames(stream)).toEqual([
      expect.objectContaining({
        kind: "insertText",
        hasBinaryPayload: false,
        armEpoch: 1,
        text: " ",
      }),
    ]);
  });

  it("does not send insertText for an input event during a composition", () => {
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
    const stream = liveStream();
    armPeekTile(stream);
    const input = screen.getByRole("textbox", { name: "Browser IME input" });

    fireEvent.compositionStart(input);
    fireEvent(input, imeInsertEvent("insertText", " "));

    expect(insertTextFrames(stream)).toEqual([]);
  });

  it("does not send insertText when the input type is not insertText", () => {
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
    const stream = liveStream();
    armPeekTile(stream);
    const input = screen.getByRole("textbox", { name: "Browser IME input" });

    fireEvent(input, imeInsertEvent("insertReplacementText", "x"));

    expect(insertTextFrames(stream)).toEqual([]);
  });

  it("sends a char for a printable key and no insertText when no input event follows", () => {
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
    const stream = liveStream();
    armPeekTile(stream);

    const ime = screen.getByRole("textbox", { name: "Browser IME input" });
    fireEvent.keyDown(ime, { key: "a", code: "KeyA" });
    expect(framesOfKind(stream, "keyboard")).toEqual([]);

    // No input arrives, so the key is a key. It goes out at keyup, still not
    // as insertText.
    fireEvent.keyUp(ime, { key: "a", code: "KeyA" });
    expect(framesOfKind(stream, "keyboard")).toEqual([
      expect.objectContaining({ type: "rawKeyDown", key: "a", code: "KeyA" }),
      expect.objectContaining({ type: "char", key: "a", code: "KeyA" }),
      expect.objectContaining({ type: "keyUp", key: "a", code: "KeyA" }),
    ]);
    expect(insertTextFrames(stream)).toEqual([]);
  });

  it("drops an iOS composition-starting letter and commits only the composed text", () => {
    const stream = renderStreamTile();
    armPeekTile(stream);
    const ime = imeInput();
    const sentBefore = stream.sentFrames.length;

    // iOS WebKit starts a Romaji composition with isComposing false and the
    // real letter, not keyCode 229. The keyup after the composition ends is
    // what shows the letter was dropped: a key still held would flush there.
    fireEvent.keyDown(ime, {
      key: "k",
      code: "KeyK",
      keyCode: 75,
      isComposing: false,
    });
    fireEvent.compositionStart(ime);
    fireEvent(ime, imeInsertEvent("insertCompositionText", "k"));
    fireEvent.keyDown(ime, {
      key: "a",
      code: "KeyA",
      isComposing: true,
    });
    fireEvent.compositionEnd(ime, { data: "か" });
    fireEvent.keyUp(ime, { key: "k", code: "KeyK" });

    const produced = stream.sentFrames.slice(sentBefore);
    expect(produced.map((frame) => frame.kind)).toEqual(["insertText"]);
    expect(produced).toEqual([
      expect.objectContaining({
        kind: "insertText",
        text: "か",
        seq: 0,
      }),
    ]);
    expect(framesOfKind(stream, "keyboard")).toEqual([]);
  });

  it("sends nothing for a keyCode 229 keydown and commits the following insertText", () => {
    const stream = renderStreamTile();
    armPeekTile(stream);
    const ime = imeInput();

    fireEvent.keyDown(ime, { key: "Process", keyCode: 229 });
    expect(framesOfKind(stream, "keyboard")).toEqual([]);
    expect(insertTextFrames(stream)).toEqual([]);

    fireEvent.keyDown(ime, { key: "k", code: "KeyK", keyCode: 229 });
    expect(framesOfKind(stream, "keyboard")).toEqual([]);
    expect(insertTextFrames(stream)).toEqual([]);

    fireEvent(ime, imeInsertEvent("insertText", "k"));
    expect(framesOfKind(stream, "keyboard")).toEqual([]);
    expect(insertTextFrames(stream)).toEqual([
      expect.objectContaining({ kind: "insertText", text: "k", seq: 0 }),
    ]);
  });

  it("drops a printable key when insertCompositionText arrives without compositionstart", () => {
    const stream = renderStreamTile();
    armPeekTile(stream);
    const ime = imeInput();
    const sentBefore = stream.sentFrames.length;

    fireEvent.keyDown(ime, { key: "k", code: "KeyK" });
    fireEvent(ime, imeInsertEvent("insertCompositionText", "k"));
    // The keyup is what shows the drop. Until something flushes, a held key
    // and a dropped key look the same on the wire.
    fireEvent.keyUp(ime, { key: "k", code: "KeyK" });

    expect(stream.sentFrames.slice(sentBefore)).toEqual([]);
    expect(framesOfKind(stream, "keyboard")).toEqual([]);
  });

  it("sends a printable key as keyboard frames when insertText follows, and at keyup when no input follows", () => {
    const stream = renderStreamTile();
    armPeekTile(stream);
    const ime = imeInput();

    fireEvent.keyDown(ime, { key: "H", code: "KeyH" });
    fireEvent(ime, imeInsertEvent("insertText", "H"));
    expect(insertTextFrames(stream)).toEqual([]);
    expect(framesOfKind(stream, "keyboard")).toEqual([
      expect.objectContaining({
        type: "rawKeyDown",
        key: "H",
        code: "KeyH",
        seq: 0,
      }),
      expect.objectContaining({ type: "char", key: "H", code: "KeyH", seq: 1 }),
    ]);
    fireEvent.keyUp(ime, { key: "H", code: "KeyH" });
    expect(framesOfKind(stream, "keyboard")).toEqual([
      expect.objectContaining({
        type: "rawKeyDown",
        key: "H",
        code: "KeyH",
        seq: 0,
      }),
      expect.objectContaining({ type: "char", key: "H", code: "KeyH", seq: 1 }),
      expect.objectContaining({
        type: "keyUp",
        key: "H",
        code: "KeyH",
        seq: 2,
      }),
    ]);
    expect(insertTextFrames(stream)).toEqual([]);

    fireEvent.keyDown(ime, { key: "a", code: "KeyA" });
    fireEvent.keyUp(ime, { key: "a", code: "KeyA" });
    expect(framesOfKind(stream, "keyboard")).toEqual([
      expect.objectContaining({
        type: "rawKeyDown",
        key: "H",
        code: "KeyH",
        seq: 0,
      }),
      expect.objectContaining({ type: "char", key: "H", code: "KeyH", seq: 1 }),
      expect.objectContaining({
        type: "keyUp",
        key: "H",
        code: "KeyH",
        seq: 2,
      }),
      expect.objectContaining({
        type: "rawKeyDown",
        key: "a",
        code: "KeyA",
        seq: 3,
      }),
      expect.objectContaining({ type: "char", key: "a", code: "KeyA", seq: 4 }),
      expect.objectContaining({
        type: "keyUp",
        key: "a",
        code: "KeyA",
        seq: 5,
      }),
    ]);
    expect(insertTextFrames(stream)).toEqual([]);
  });

  it("sends Enter and Backspace at keydown and cancels the browser default", () => {
    const stream = renderStreamTile();
    armPeekTile(stream);
    const ime = imeInput();

    const enter = new KeyboardEvent("keydown", {
      bubbles: true,
      cancelable: true,
      key: "Enter",
      code: "Enter",
    });
    ime.dispatchEvent(enter);
    expect(enter.defaultPrevented).toBe(true);
    expect(framesOfKind(stream, "keyboard")).toEqual([
      expect.objectContaining({
        type: "rawKeyDown",
        key: "Enter",
        code: "Enter",
        seq: 0,
      }),
    ]);

    const backspace = new KeyboardEvent("keydown", {
      bubbles: true,
      cancelable: true,
      key: "Backspace",
      code: "Backspace",
    });
    ime.dispatchEvent(backspace);
    expect(backspace.defaultPrevented).toBe(true);
    expect(framesOfKind(stream, "keyboard")).toEqual([
      expect.objectContaining({
        type: "rawKeyDown",
        key: "Enter",
        code: "Enter",
        seq: 0,
      }),
      expect.objectContaining({
        type: "rawKeyDown",
        key: "Backspace",
        code: "Backspace",
        seq: 1,
      }),
    ]);
  });

  it("drops a held key when the IME blurs and sends only the key typed after focus returns", () => {
    const stream = renderStreamTile();
    armPeekTile(stream);
    const ime = imeInput();
    fireEvent.keyDown(ime, { key: "a", code: "KeyA" });
    const mark = stream.sentFrames.length;

    fireEvent.blur(ime);
    fireEvent.focus(ime);
    fireEvent.keyDown(ime, { key: "b", code: "KeyB" });
    fireEvent(ime, imeInsertEvent("insertText", "b"));
    fireEvent.keyUp(ime, { key: "b", code: "KeyB" });
    fireEvent.keyUp(ime, { key: "a", code: "KeyA" });

    expect(stream.sentFrames.slice(mark)).toEqual([
      expect.objectContaining({
        type: "rawKeyDown",
        key: "b",
        code: "KeyB",
        seq: 0,
      }),
      expect.objectContaining({ type: "char", key: "b", code: "KeyB", seq: 1 }),
      expect.objectContaining({
        type: "keyUp",
        key: "b",
        code: "KeyB",
        seq: 2,
      }),
    ]);
    expect(insertTextFrames(stream)).toEqual([]);
  });

  it("drops a held key on paste and sends only the pasted text", () => {
    const stream = renderStreamTile();
    armPeekTile(stream);
    const ime = imeInput();
    fireEvent.keyDown(ime, { key: "a", code: "KeyA" });
    const mark = stream.sentFrames.length;

    pastePlain(ime, "z");
    fireEvent.keyUp(ime, { key: "a", code: "KeyA" });

    expect(stream.sentFrames.slice(mark)).toEqual([
      expect.objectContaining({
        kind: "insertText",
        text: "z",
        seq: 0,
      }),
    ]);
  });

  it("drops a held key when a reload is requested", () => {
    const stream = renderStreamTile();
    armPeekTile(stream);
    const ime = imeInput();
    fireEvent.keyDown(ime, { key: "a", code: "KeyA" });
    const mark = stream.sentFrames.length;

    dispatchReloadChord(ime);
    fireEvent.keyUp(ime, { key: "a", code: "KeyA" });

    expect(stream.sentFrames.slice(mark)).toEqual([
      expect.objectContaining({ kind: "reload", armEpoch: 1, seq: 0 }),
    ]);
  });

  it("drops a held key when the IME receives an insertCompositionText beforeinput", () => {
    const stream = renderStreamTile();
    armPeekTile(stream);
    const ime = imeInput();
    fireEvent.keyDown(ime, { key: "k", code: "KeyK" });
    const mark = stream.sentFrames.length;

    ime.dispatchEvent(compositionBeforeInput());
    fireEvent.keyUp(ime, { key: "k", code: "KeyK" });

    expect(stream.sentFrames.slice(mark)).toEqual([]);
  });

  it("keeps a held key when a beforeinput comes from the address field", () => {
    const stream = renderStreamTile();
    armPeekTile(stream);
    const ime = imeInput();
    fireEvent.keyDown(ime, { key: "k", code: "KeyK" });
    const mark = stream.sentFrames.length;

    screen
      .getByRole("textbox", { name: "Browser address" })
      .dispatchEvent(compositionBeforeInput());
    fireEvent.keyUp(ime, { key: "k", code: "KeyK" });

    expect(stream.sentFrames.slice(mark)).toEqual([
      expect.objectContaining({
        type: "rawKeyDown",
        key: "k",
        code: "KeyK",
        seq: 0,
      }),
      expect.objectContaining({ type: "char", key: "k", code: "KeyK", seq: 1 }),
      expect.objectContaining({
        type: "keyUp",
        key: "k",
        code: "KeyK",
        seq: 2,
      }),
    ]);
  });

  it("takes down a page dialog's card when the hover that claimed it leaves", () => {
    const stream = renderStreamTile();
    grantHoverPreArm(stream);
    emitDialogOpened(stream, 3);
    expect(screen.getByRole("dialog", { name: "alert dialog" })).toBeTruthy();

    fireEvent.pointerLeave(
      screen.getByRole("button", { name: "Browser screencast controls" }),
    );

    // The host gives the dialog to the desktop; nothing here can answer it.
    expect(screen.queryByRole("dialog", { name: "alert dialog" })).toBeNull();
    expect(framesOfKind(stream, "disarm")).toHaveLength(1);
    emitDialogSettled(stream, 3);
    expect(screen.queryByRole("dialog", { name: "alert dialog" })).toBeNull();
  });

  it("drops a held key when a beforeinput arrives during a granted hover pre-arm", () => {
    const stream = renderStreamTile();
    armPeekTile(stream);
    const ime = imeInput();
    emitRevoked(stream, 1, "stolen");
    grantHoverPreArm(stream);
    expect(document.activeElement).toBe(ime);
    expect(screen.queryByText("Controlling")).toBeNull();

    fireEvent.keyDown(ime, { key: "k", code: "KeyK" });
    const mark = stream.sentFrames.length;
    ime.dispatchEvent(compositionBeforeInput());
    fireEvent.keyUp(ime, { key: "k", code: "KeyK" });

    expect(stream.sentFrames.slice(mark)).toEqual([]);
  });

  it("drops a held key when the host reports a new page", () => {
    const stream = renderStreamTile();
    armPeekTile(stream);
    const ime = imeInput();
    emitNavState(stream, "http://localhost:3000", false);
    fireEvent.keyDown(ime, { key: "a", code: "KeyA" });
    const mark = stream.sentFrames.length;

    emitNavState(stream, "http://localhost:3000/b", false);
    expect(document.activeElement).toBe(ime);
    fireEvent.keyUp(ime, { key: "a", code: "KeyA" });

    expect(stream.sentFrames.slice(mark)).toEqual([]);
  });

  it("drops a held key when the host reports a load starting", () => {
    const stream = renderStreamTile();
    armPeekTile(stream);
    const ime = imeInput();
    emitNavState(stream, "http://localhost:3000", false);
    fireEvent.keyDown(ime, { key: "a", code: "KeyA" });
    const mark = stream.sentFrames.length;

    emitNavState(stream, "http://localhost:3000", true);
    expect(document.activeElement).toBe(ime);
    fireEvent.keyUp(ime, { key: "a", code: "KeyA" });

    expect(stream.sentFrames.slice(mark)).toEqual([]);
  });

  it("sends a held key when a navState repeats the same page", () => {
    const stream = renderStreamTile();
    armPeekTile(stream);
    const ime = imeInput();
    emitNavState(stream, "http://localhost:3000", false);
    fireEvent.keyDown(ime, { key: "a", code: "KeyA" });
    const mark = stream.sentFrames.length;

    emitNavState(stream, "http://localhost:3000", false);
    fireEvent.keyUp(ime, { key: "a", code: "KeyA" });

    expect(stream.sentFrames.slice(mark)).toEqual([
      expect.objectContaining({
        type: "rawKeyDown",
        key: "a",
        code: "KeyA",
        seq: 0,
      }),
      expect.objectContaining({ type: "char", key: "a", code: "KeyA", seq: 1 }),
      expect.objectContaining({
        type: "keyUp",
        key: "a",
        code: "KeyA",
        seq: 2,
      }),
    ]);
  });

  it("drops a held key when a page dialog opens and sends only the key typed after it settles", () => {
    const stream = renderStreamTile();
    armPeekTile(stream);
    const ime = imeInput();
    fireEvent.keyDown(ime, { key: "a", code: "KeyA" });
    const mark = stream.sentFrames.length;

    emitDialogOpened(stream, 4);
    expect(screen.getByRole("dialog", { name: "alert dialog" })).toBeTruthy();
    expect(document.activeElement).toBe(ime);
    fireEvent.keyUp(ime, { key: "a", code: "KeyA" });
    emitDialogSettled(stream, 4);

    fireEvent.keyDown(ime, { key: "b", code: "KeyB" });
    fireEvent(ime, imeInsertEvent("insertText", "b"));
    fireEvent.keyUp(ime, { key: "b", code: "KeyB" });

    expect(stream.sentFrames.slice(mark)).toEqual([
      expect.objectContaining({
        type: "rawKeyDown",
        key: "b",
        code: "KeyB",
        seq: 0,
      }),
      expect.objectContaining({ type: "char", key: "b", code: "KeyB", seq: 1 }),
      expect.objectContaining({
        type: "keyUp",
        key: "b",
        code: "KeyB",
        seq: 2,
      }),
    ]);
  });

  it("does not send a held key when its insertText arrives while a page dialog is open", () => {
    const stream = renderStreamTile();
    armPeekTile(stream);
    const ime = imeInput();
    fireEvent.keyDown(ime, { key: "a", code: "KeyA" });
    const mark = stream.sentFrames.length;

    emitDialogOpened(stream, 5);
    expect(document.activeElement).toBe(ime);
    fireEvent(ime, imeInsertEvent("insertText", "a"));

    expect(stream.sentFrames.slice(mark)).toEqual([]);
  });

  it("sends nothing typed into an open page dialog and sends a letter after it settles", () => {
    const stream = renderStreamTile();
    armPeekTile(stream);
    const ime = imeInput();
    emitDialogOpened(stream, 8);
    const mark = stream.sentFrames.length;

    fireEvent.keyDown(ime, { key: "x", code: "KeyX" });
    fireEvent(ime, imeInsertEvent("insertText", "x"));
    fireEvent(ime, imeInsertEvent("insertText", "y"));
    expect(stream.sentFrames.slice(mark)).toEqual([]);

    emitDialogSettled(stream, 8);
    fireEvent.keyDown(ime, { key: "b", code: "KeyB" });
    fireEvent(ime, imeInsertEvent("insertText", "b"));
    fireEvent.keyUp(ime, { key: "b", code: "KeyB" });

    expect(stream.sentFrames.slice(mark)).toEqual([
      expect.objectContaining({
        type: "rawKeyDown",
        key: "b",
        code: "KeyB",
        seq: 0,
      }),
      expect.objectContaining({ type: "char", key: "b", code: "KeyB", seq: 1 }),
      expect.objectContaining({
        type: "keyUp",
        key: "b",
        code: "KeyB",
        seq: 2,
      }),
    ]);
  });

  it("sends a key typed after a stale dialogOpened is refused", () => {
    const stream = renderStreamTile();
    armPeekTile(stream);
    const ime = imeInput();
    emitDialogOpened(stream, 7);
    const mark = stream.sentFrames.length;

    act(() => {
      stream.emit(
        {
          kind: "dialogOpened",
          hasBinaryPayload: false,
          generation: 6,
          type: "alert",
          message: "Stale dialog",
          defaultValue: "",
        },
        null,
      );
    });
    expect(screen.queryByText("Stale dialog")).toBeNull();
    emitDialogSettled(stream, 7);

    fireEvent.keyDown(ime, { key: "b", code: "KeyB" });
    fireEvent(ime, imeInsertEvent("insertText", "b"));
    fireEvent.keyUp(ime, { key: "b", code: "KeyB" });

    expect(stream.sentFrames.slice(mark)).toEqual([
      expect.objectContaining({
        type: "rawKeyDown",
        key: "b",
        code: "KeyB",
        seq: 0,
      }),
      expect.objectContaining({ type: "char", key: "b", code: "KeyB", seq: 1 }),
      expect.objectContaining({
        type: "keyUp",
        key: "b",
        code: "KeyB",
        seq: 2,
      }),
    ]);
  });

  it("does not paste into an open page dialog and pastes after it settles", () => {
    const stream = renderStreamTile();
    armPeekTile(stream);
    const ime = imeInput();
    emitDialogOpened(stream, 9);
    const mark = stream.sentFrames.length;

    const blocked = pastePlain(ime, "z");
    expect(stream.sentFrames.slice(mark)).toEqual([]);
    expect(blocked.defaultPrevented).toBe(true);

    emitDialogSettled(stream, 9);
    pastePlain(ime, "z");
    expect(stream.sentFrames.slice(mark)).toEqual([
      expect.objectContaining({
        kind: "insertText",
        text: "z",
        seq: 0,
      }),
    ]);
  });

  it("does not send a composition that ends while a page dialog is open", () => {
    const stream = renderStreamTile();
    armPeekTile(stream);
    const ime = imeInput();
    const mark = stream.sentFrames.length;

    fireEvent.compositionStart(ime);
    emitDialogOpened(stream, 10);
    fireEvent.compositionEnd(ime, { data: "か" });

    expect(stream.sentFrames.slice(mark)).toEqual([]);
  });

  it("does not send a composition that overlapped a page dialog after the dialog settles", () => {
    const stream = renderStreamTile();
    armPeekTile(stream);
    const ime = imeInput();
    const mark = stream.sentFrames.length;

    fireEvent.compositionStart(ime);
    emitDialogOpened(stream, 11);
    emitDialogSettled(stream, 11);
    fireEvent.compositionEnd(ime, { data: "か" });

    expect(stream.sentFrames.slice(mark)).toEqual([]);
  });

  it("does not send a composition that starts and ends during a page dialog", () => {
    const stream = renderStreamTile();
    armPeekTile(stream);
    const ime = imeInput();
    emitDialogOpened(stream, 12);
    const mark = stream.sentFrames.length;

    fireEvent.compositionStart(ime);
    fireEvent.compositionEnd(ime, { data: "か" });

    expect(stream.sentFrames.slice(mark)).toEqual([]);
  });

  it("sends a fresh composition after a voided one once the page dialog settles", () => {
    const stream = renderStreamTile();
    armPeekTile(stream);
    const ime = imeInput();
    emitDialogOpened(stream, 13);
    const mark = stream.sentFrames.length;

    // The voided composition ends on this tile before the next one starts.
    // A flag left set would keep that next composition from being sent.
    fireEvent.compositionStart(ime);
    fireEvent.compositionEnd(ime, { data: "か" });
    expect(stream.sentFrames.slice(mark)).toEqual([]);

    emitDialogSettled(stream, 13);
    fireEvent.compositionStart(ime);
    fireEvent.compositionEnd(ime, { data: "か" });

    expect(stream.sentFrames.slice(mark)).toEqual([
      expect.objectContaining({
        kind: "insertText",
        text: "か",
        seq: 0,
      }),
    ]);
  });

  it("sends no frame for a dead key and sends the character that follows it", () => {
    const stream = renderStreamTile();
    armPeekTile(stream);
    const ime = imeInput();

    // keyCode stays 0, the dead-key default. Naming it is a deprecated read.
    const dead = new KeyboardEvent("keydown", {
      bubbles: true,
      cancelable: true,
      key: "Dead",
      code: "KeyE",
      isComposing: false,
    });
    ime.dispatchEvent(dead);
    expect(dead.defaultPrevented).toBe(false);
    expect(framesOfKind(stream, "keyboard")).toEqual([]);

    fireEvent.keyDown(ime, { key: "ê", code: "KeyE" });
    fireEvent(ime, imeInsertEvent("insertText", "ê"));
    fireEvent.keyUp(ime, { key: "ê", code: "KeyE" });
    expect(framesOfKind(stream, "keyboard")).toEqual([
      expect.objectContaining({
        type: "rawKeyDown",
        key: "ê",
        code: "KeyE",
        seq: 0,
      }),
      expect.objectContaining({ type: "char", key: "ê", code: "KeyE", seq: 1 }),
      expect.objectContaining({
        type: "keyUp",
        key: "ê",
        code: "KeyE",
        seq: 2,
      }),
    ]);
    expect(insertTextFrames(stream)).toEqual([]);
  });

  it("sends insertText when the committed text is not the held key", () => {
    const stream = renderStreamTile();
    armPeekTile(stream);
    const ime = imeInput();
    fireEvent.keyDown(ime, { key: "a", code: "KeyA" });
    const mark = stream.sentFrames.length;

    fireEvent(ime, imeInsertEvent("insertText", "abc"));
    fireEvent.keyUp(ime, { key: "a", code: "KeyA" });

    expect(stream.sentFrames.slice(mark)).toEqual([
      expect.objectContaining({
        kind: "insertText",
        text: "abc",
        seq: 0,
      }),
    ]);
  });

  it("holds printable text and Enter typed before the grant, and replays them in order", () => {
    const stream = renderStreamTile();
    armPeekTile(stream);
    const ime = imeInput();
    emitRevoked(stream, 1, "stolen");
    recordWindowRestore(ime);
    fireEvent.focus(ime);
    expect(framesOfKind(stream, "arm")).toEqual([armFrame(1)]);
    expect(framesOfKind(stream, "keyboard")).toEqual([]);

    fireEvent.keyDown(ime, { key: "a", code: "KeyA" });
    fireEvent(ime, imeInsertEvent("insertText", "a"));
    fireEvent.keyDown(ime, { key: "b", code: "KeyB" });
    fireEvent(ime, imeInsertEvent("insertText", "b"));
    fireEvent.keyDown(ime, { key: "Enter", code: "Enter" });

    expect(framesOfKind(stream, "arm")).toEqual([armFrame(1), armFrame(2)]);
    expect(framesOfKind(stream, "keyboard")).toEqual([]);
    expect(insertTextFrames(stream)).toEqual([]);

    emitArmed(stream, 2);
    expect(insertTextFrames(stream)).toEqual([
      expect.objectContaining({
        kind: "insertText",
        hasBinaryPayload: false,
        armEpoch: 2,
        seq: 0,
        text: "ab",
      }),
    ]);
    const enter: unknown = expect.objectContaining({
      type: "rawKeyDown",
      key: "Enter",
      code: "Enter",
      armEpoch: 2,
      seq: 1,
    });
    expect(framesOfKind(stream, "keyboard")).toEqual([enter]);

    fireEvent.keyDown(ime, { key: "c", code: "KeyC" });
    fireEvent(ime, imeInsertEvent("insertText", "c"));
    fireEvent.keyUp(ime, { key: "c", code: "KeyC" });
    expect(framesOfKind(stream, "keyboard")).toEqual([
      enter,
      expect.objectContaining({ type: "rawKeyDown", key: "c", code: "KeyC" }),
      expect.objectContaining({ type: "char", key: "c", code: "KeyC" }),
      expect.objectContaining({ type: "keyUp", key: "c", code: "KeyC" }),
    ]);
    expect(insertTextFrames(stream)).toEqual([
      expect.objectContaining({
        kind: "insertText",
        hasBinaryPayload: false,
        armEpoch: 2,
        seq: 0,
        text: "ab",
      }),
    ]);
  });

  it("arms on composition start and on soft-keyboard text, then delivers that text after the grant", () => {
    const { stream, ime } = focusedUnarmedIme();
    expect(document.activeElement).toBe(ime);

    // The arm is the composition starting. The end only commits, and only
    // while that composition is still this tile's.
    fireEvent.compositionStart(ime);
    fireEvent.compositionEnd(ime, { data: "ok" });
    expect(framesOfKind(stream, "arm")).toEqual([armFrame(1), armFrame(2)]);
    expect(insertTextFrames(stream)).toEqual([]);
    expect(framesOfKind(stream, "keyboard")).toEqual([]);

    emitArmed(stream, 2);
    expect(insertTextFrames(stream)).toEqual([
      expect.objectContaining({
        kind: "insertText",
        hasBinaryPayload: false,
        armEpoch: 2,
        seq: 0,
        text: "ok",
      }),
    ]);

    emitRevoked(stream, 2, "stolen");
    // No keydown and no composition: this arm is `commitText`'s.
    fireEvent(ime, imeInsertEvent("insertText", " "));
    expect(framesOfKind(stream, "arm")).toEqual([
      armFrame(1),
      armFrame(2),
      armFrame(3),
    ]);
    expect(insertTextFrames(stream)).toEqual([
      expect.objectContaining({ text: "ok" }),
    ]);

    emitArmed(stream, 3);
    expect(insertTextFrames(stream)).toEqual([
      expect.objectContaining({
        kind: "insertText",
        hasBinaryPayload: false,
        armEpoch: 2,
        text: "ok",
      }),
      expect.objectContaining({
        kind: "insertText",
        hasBinaryPayload: false,
        armEpoch: 3,
        seq: 0,
        text: " ",
      }),
    ]);
  });

  it("does not type or re-arm a composition that outlives its arm", () => {
    for (const cause of ["stolen", "denied"] as const) {
      cleanup();
      const { stream, ime } = focusedUnarmedIme();
      fireEvent.compositionStart(ime);
      expect(framesOfKind(stream, "arm")).toEqual([armFrame(1), armFrame(2)]);

      emitRevoked(stream, 2, cause);
      fireEvent.compositionEnd(ime, { data: "ok" });
      expect(framesOfKind(stream, "arm")).toEqual([armFrame(1), armFrame(2)]);
      expect(insertTextFrames(stream)).toEqual([]);

      fireEvent.keyDown(ime, { key: "Enter", code: "Enter" });
      expect(framesOfKind(stream, "arm")).toEqual([
        armFrame(1),
        armFrame(2),
        armFrame(3),
      ]);
      emitArmed(stream, 3);
      expect(insertTextFrames(stream)).toEqual([]);
    }
  });

  it("does not arm an unarmed IME for a bare modifier or a mod chord", () => {
    const { stream, ime } = focusedUnarmedIme();

    fireEvent.keyDown(ime, { key: "Shift", code: "ShiftLeft" });
    fireEvent.keyDown(ime, { key: "Meta", code: "MetaLeft" });
    fireEvent.keyDown(ime, {
      key: "k",
      code: "KeyK",
      metaKey: true,
      ctrlKey: false,
    });
    fireEvent.keyDown(ime, {
      key: "k",
      code: "KeyK",
      metaKey: false,
      ctrlKey: true,
    });

    expect(framesOfKind(stream, "arm")).toEqual([armFrame(1)]);
    expect(framesOfKind(stream, "keyboard")).toEqual([]);
  });

  it("drops held text when the arm is revoked and sends none of it on a later arm", () => {
    for (const cause of ["denied", "stolen"] as const) {
      cleanup();
      const { stream, ime } = focusedUnarmedIme();
      fireEvent.keyDown(ime, { key: "a", code: "KeyA" });
      fireEvent(ime, imeInsertEvent("insertText", "ab"));
      expect(insertTextFrames(stream)).toEqual([]);

      emitRevoked(stream, 2, cause);
      expect(insertTextFrames(stream)).toEqual([]);
      expect(framesOfKind(stream, "keyboard")).toEqual([]);

      fireEvent.keyDown(ime, { key: "Enter", code: "Enter" });
      expect(framesOfKind(stream, "arm")).toEqual([
        armFrame(1),
        armFrame(2),
        armFrame(3),
      ]);
      emitArmed(stream, 3);
      expect(insertTextFrames(stream)).toEqual([]);
    }
  });

  it("does not keep a screencast subscription while the tile is hidden", () => {
    const { rerender } = renderPeekTile(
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
    const stream = liveStream();

    hookState.visible = false;
    rerender(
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

    expect(stream.closed).toBe(true);
    expect(hookState.streamClient?.subscribes).toHaveLength(1);
  });

  it("coalesces capture-only desktop resizes with the same 250ms wait as page geometry", async () => {
    vi.useFakeTimers();
    try {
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
      const stream = liveStream();
      stream.sentFrames.length = 0;
      const surface = screen.getByRole("button", {
        name: "Browser screencast controls",
      });
      const target = viewportArea(surface);

      act(() => {
        expect(emitResize(target, 320, 240)).toBeGreaterThan(0);
      });
      expect(framesOfKind(stream, "viewport")).toMatchObject([
        { width: 320, height: 240 },
      ]);
      stream.sentFrames.length = 0;
      act(() => {
        emitResize(target, 640, 360);
      });
      act(() => {
        emitResize(target, 720, 400);
      });
      expect(
        stream.sentFrames.filter((frame) => frame.kind === "viewport"),
      ).toEqual([]);

      await act(async () => {
        await vi.advanceTimersByTimeAsync(249);
      });
      expect(
        stream.sentFrames.filter((frame) => frame.kind === "viewport"),
      ).toEqual([]);

      await act(async () => {
        await vi.advanceTimersByTimeAsync(1);
      });
      expect(
        stream.sentFrames.filter((frame) => frame.kind === "viewport"),
      ).toEqual([
        {
          kind: "viewport",
          hasBinaryPayload: false,
          width: 720,
          height: 400,
          dpr: window.devicePixelRatio,
        },
      ]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps capture geometry when opening and closing the size controls scales the picture", async () => {
    vi.useFakeTimers();
    const reportViewport = vi.fn<BrowserSessionsState["reportViewport"]>();
    const setViewport = vi.fn<BrowserSessionsState["setViewport"]>();
    renderPeekTile(
      <BrowserSessionsContext.Provider
        value={{ ...peerOwnedNonAgentSessions(reportViewport), setViewport }}
      >
        {peekTileElement()}
      </BrowserSessionsContext.Provider>,
    );
    const stream = liveStream();
    receivePaintedJpeg(stream, 1);
    const picture = screen.getByRole("button", {
      name: "Browser screencast controls",
    }).parentElement;
    if (picture === null) throw new Error("expected the painted container");
    act(() => {
      emitResize(viewportArea(picture), 373, 632);
    });
    await act(() => vi.advanceTimersByTimeAsync(250));
    expect(reportViewport).toHaveBeenCalled();
    expect(framesOfKind(stream, "viewport")).toMatchObject([
      { width: 373, height: 632 },
    ]);
    reportViewport.mockClear();
    stream.sentFrames.length = 0;

    fireEvent.click(
      screen.getByRole("button", { name: "Responsive viewport" }),
    );
    await act(() => vi.advanceTimersByTimeAsync(250));
    emitResize(picture, 322, 546);
    await act(() => vi.advanceTimersByTimeAsync(250));

    fireEvent.click(
      screen.getByRole("button", { name: "Close size controls" }),
    );
    emitResize(picture, 373, 632);
    await act(() => vi.advanceTimersByTimeAsync(250));
    expect(framesOfKind(stream, "viewport")).toEqual([]);
    expect(reportViewport).not.toHaveBeenCalled();
    expect(setViewport).not.toHaveBeenCalled();
  });

  it("restates the measured viewport once a stream that was still dialing opens", async () => {
    vi.useFakeTimers();
    try {
      // The field case: the tile is laid out and measured while the transport
      // is still completing its subscribe handshake, which drops everything it
      // is handed. Nothing resizes afterwards, so without a restatement at
      // `open` the host serves the whole round on its last-tile-close defaults.
      hookState.streamClient = new FakeStreamClient(false);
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
      const stream = liveStream();
      const surface = screen.getByRole("button", {
        name: "Browser screencast controls",
      });
      const target = viewportArea(surface);

      act(() => {
        expect(emitResize(target, 1272, 800)).toBeGreaterThan(0);
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(200);
      });
      expect(
        stream.sentFrames.filter((frame) => frame.kind === "viewport"),
      ).toEqual([]);

      act(() => {
        stream.emitStatus("open");
      });

      expect(
        stream.sentFrames.filter((frame) => frame.kind === "viewport"),
      ).toEqual([
        {
          kind: "viewport",
          hasBinaryPayload: false,
          width: 1272,
          height: 800,
          dpr: window.devicePixelRatio,
        },
      ]);
    } finally {
      vi.useRealTimers();
    }
  });

  async function mountPhone(supportsNativeBrowserShape: boolean) {
    let width = 390;
    let height = 720;
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(
      () => width,
    );
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockImplementation(
      () => height,
    );
    const reportViewport = vi.fn<BrowserSessionsState["reportViewport"]>();
    const sessions = peerOwnedNonAgentSessions(reportViewport);
    const fit = sessions.viewports[PEEK_NODE.tabId];
    if (!fit) throw new Error("expected a Fit viewport");
    renderPeekTile(
      <BrowserSessionsContext.Provider
        value={{
          ...sessions,
          supportsNativeBrowserShape,
          viewports: {
            [PEEK_NODE.tabId]: {
              ...fit,
              applied: { width, height, dpr: 1 },
              fitOwnerId: JSON.stringify([
                browserTabId(),
                PEEK_NODE.instanceId,
              ]),
              touch: true,
            },
          },
        }}
      >
        {peekTileElement()}
      </BrowserSessionsContext.Provider>,
    );
    const stream = liveStream();
    const surface = screen.getByRole("button", {
      name: "Browser screencast controls",
    });
    const area = viewportArea(surface);
    const scroll = surface.closest(".overflow-auto");
    if (!scroll) throw new Error("expected a viewport scroller");
    await act(() => vi.advanceTimersByTimeAsync(350));
    expect(framesOfKind(stream, "viewport")).toMatchObject([
      { width: 390, height: 720 },
    ]);
    expect(reportViewport).toHaveBeenCalledOnce();
    const resizePane = (nextWidth: number, nextHeight: number): void => {
      width = nextWidth;
      height = nextHeight;
      act(() => {
        expect(emitResize(area, width, height)).toBeGreaterThan(0);
        expect(emitResize(scroll, width, height)).toBeGreaterThan(0);
      });
    };

    return { stream, reportViewport, resizePane };
  }

  it.each(["native", "web", "web without native shape support"])(
    "keeps capture and page geometry stable through %s keyboard show and hide",
    async (shell) => {
      vi.useFakeTimers();
      coarsePointerSnapshot.value = true;
      const native = shell === "native";
      const keyboard = Object.assign(new EventTarget(), {
        boundingRect: { height: 0 },
        overlaysContent: false,
      });
      const original = Object.getOwnPropertyDescriptor(
        navigator,
        "virtualKeyboard",
      );
      try {
        setMobileApp(native);
        if (!native)
          Object.defineProperty(navigator, "virtualKeyboard", {
            configurable: true,
            value: keyboard,
          });
        const { stream, reportViewport, resizePane } = await mountPhone(
          shell !== "web without native shape support",
        );
        const resize = async (height: number): Promise<void> => {
          resizePane(390, height);
          await act(() => vi.advanceTimersByTimeAsync(1_000));
        };
        if (native) {
          act(() =>
            setNativeKeyboardSnapshot({ open: true, transitioning: true }, 300),
          );
          await resize(420);
          act(() =>
            setNativeKeyboardSnapshot(
              { open: true, transitioning: false },
              300,
            ),
          );
          act(() =>
            setNativeKeyboardSnapshot({ open: false, transitioning: false }, 0),
          );
        } else {
          await resize(560);
          keyboard.boundingRect.height = 300;
          act(() => {
            keyboard.dispatchEvent(new Event("geometrychange"));
          });
          await resize(420);
          keyboard.boundingRect.height = 0;
          act(() => {
            keyboard.dispatchEvent(new Event("geometrychange"));
          });
        }
        await resize(720);
        expect(framesOfKind(stream, "viewport")).toHaveLength(1);
        expect(reportViewport).toHaveBeenCalledOnce();
      } finally {
        cleanup();
        setMobileApp(false);
        setNativeKeyboardSnapshot({ open: false, transitioning: false }, 0);
        if (original)
          Object.defineProperty(navigator, "virtualKeyboard", original);
        else Reflect.deleteProperty(navigator, "virtualKeyboard");
      }
    },
  );

  it("states one capture size and one page report, together, once a native rotation's keyboard height settles", async () => {
    vi.useFakeTimers();
    coarsePointerSnapshot.value = true;
    try {
      setMobileApp(true);
      const { stream, reportViewport, resizePane } = await mountPhone(true);
      act(() =>
        setNativeKeyboardSnapshot({ open: true, transitioning: false }, 300),
      );
      resizePane(390, 420);
      await act(() => vi.advanceTimersByTimeAsync(1_000));

      // Rotation resizes the boxes before the keyboard reports its new height.
      act(() => {
        if ("orientation" in window.screen)
          window.screen.orientation.dispatchEvent(new Event("change"));
        else window.dispatchEvent(new Event("orientationchange"));
      });
      resizePane(720, 140);
      await act(() => vi.advanceTimersByTimeAsync(260));
      act(() =>
        setNativeKeyboardSnapshot({ open: true, transitioning: false }, 250),
      );
      await act(() => vi.advanceTimersByTimeAsync(349));
      expect(framesOfKind(stream, "viewport")).toHaveLength(1);
      expect(reportViewport).toHaveBeenCalledOnce();

      await act(() => vi.advanceTimersByTimeAsync(1));
      expect(framesOfKind(stream, "viewport")).toMatchObject([
        { width: 390, height: 720 },
        { width: 720, height: 390 },
      ]);
      expect(reportViewport).toHaveBeenCalledTimes(2);
      expect(reportViewport.mock.calls[1]?.[0].geometry).toMatchObject({
        width: 720,
        height: 390,
        touch: true,
      });
    } finally {
      cleanup();
      setMobileApp(false);
      setNativeKeyboardSnapshot({ open: false, transitioning: false }, 0);
    }
  });
});

describe("BrowserPeekTile quiet stream status", () => {
  const scope = { kind: "epic", epicId: "epic-1" } as const;
  let client: FakeStreamClient;

  function tile(visible: boolean, runtimeRevision: number): ReactElement {
    return (
      <BrowserPeekTile
        scope={scope}
        visible={visible}
        onConvertToPip={null}
        onRequestNewTab={null}
        onRequestCloseTab={null}
        node={{ ...PEEK_NODE, runtimeRevision }}
        completeMeans="ended"
      />
    );
  }

  function advance(ms: number): void {
    act(() => {
      vi.advanceTimersByTime(ms);
    });
  }

  function emitJpeg(sequence: number): void {
    liveStream().emit(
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
          timestamp: 1,
        },
      },
      new Uint8Array([sequence]),
    );
  }

  function receiveJpeg(): void {
    act(() => {
      liveStream().emit(
        {
          kind: "started",
          hasBinaryPayload: false,
          frameWidth: 800,
          frameHeight: 600,
          deviceScaleFactor: 1,
        },
        null,
      );
      emitJpeg(7);
    });
  }

  beforeEach(() => {
    clearPeekFrameCache();
    streamStatusToast.mockClear();
    vi.useFakeTimers();
    client = new FakeStreamClient(true);
    hookState.streamClient = client;
    hookState.streamClientFactory = null;
  });

  afterEach(() => {
    cleanup();
    clearPeekFrameCache();
    vi.useRealTimers();
  });

  it("shows the opening loader only until pixels have painted", () => {
    renderPeekTile(tile(true, 1));
    expect(screen.getByTestId("screencast-connecting")).toBeTruthy();
    receiveJpeg();
    const image = screen.getByAltText("Browser screencast");
    expect(screen.getByTestId("screencast-connecting")).toBeTruthy();
    fireEvent.load(image);
    expect(screen.queryByTestId("screencast-connecting")).toBeNull();
    const stream = liveStream();
    act(() => stream.emitContinuityStatus("reconnecting", "held"));
    expect(screen.getByAltText("Browser screencast")).toBe(image);
    expect(screen.getByText("Reconnecting")).toBeTruthy();
    act(() => stream.emitContinuityStatus("open", "continued"));
    expect(screen.getByAltText("Browser screencast")).toBe(image);
    expect(screen.queryByText("Reconnecting")).toBeNull();
  });

  it("keeps a painted picture through a short plane switch without a reconnect marker", () => {
    renderPeekTile(tile(true, 1));
    receiveJpeg();
    const image = screen.getByAltText("Browser screencast");
    fireEvent.load(image);
    const stream = liveStream();
    act(() => {
      stream.emit(
        { kind: "captureMode", hasBinaryPayload: false, mode: "video" },
        null,
      );
      stream.emit(
        { kind: "captureMode", hasBinaryPayload: false, mode: "jpeg" },
        null,
      );
    });
    advance(4_999);
    expect(screen.getByAltText("Browser screencast")).toBe(image);
    expect(screen.queryByText("Reconnecting")).toBeNull();
    act(() => emitJpeg(8));
    fireEvent.load(screen.getByAltText("Browser screencast"));
    advance(1);
    expect(screen.queryByText("Reconnecting")).toBeNull();
    expect(screen.queryByTestId("screencast-connecting")).toBeNull();
  });

  function emitProbe(probeId: number): void {
    act(() => {
      liveStream().emit(
        {
          kind: "rttProbe",
          hasBinaryPayload: false,
          probeId,
          controlPlaneRttMs: null,
        },
        null,
      );
    });
  }

  function showPaintedPicture(): HTMLElement {
    renderPeekTile(tile(true, 1));
    receiveJpeg();
    const image = screen.getByAltText("Browser screencast");
    fireEvent.load(image);
    return image;
  }

  it("counts five seconds from the start of an ordinary reconnect", () => {
    const image = showPaintedPicture();
    const stream = liveStream();
    act(() => stream.emitStatus("reconnecting"));
    advance(4_999);
    expect(screen.queryByText("Reconnecting")).toBeNull();
    expect(screen.getByAltText("Browser screencast")).toBe(image);
    advance(1);
    expect(screen.getAllByText("Reconnecting")).toHaveLength(1);

    act(() => emitJpeg(8));
    fireEvent.load(screen.getByAltText("Browser screencast"));
    expect(screen.getByText("Reconnecting")).toBeTruthy();

    act(() => stream.emitStatus("open"));
    expect(screen.queryByText("Reconnecting")).toBeNull();
  });

  it("shows one marker five seconds from detach and keeps it through a full redial", () => {
    const image = showPaintedPicture();
    const stream = liveStream();
    emitProbe(1);
    // The fake relay detaches just after a probe. The stream reports the
    // loss only at the end of the remote session's mask.
    window.setTimeout(
      () => stream.emitContinuityStatus("reconnecting", "held"),
      RESUME_MASK_MS,
    );
    advance(4_999);
    expect(screen.queryByText("Reconnecting")).toBeNull();
    expect(screen.getByAltText("Browser screencast")).toBe(image);
    advance(1);
    expect(screen.getAllByText("Reconnecting")).toHaveLength(1);

    advance(3_000);
    act(() => stream.emitStatus("reconnecting"));
    expect(screen.getAllByText("Reconnecting")).toHaveLength(1);
    act(() => stream.emitStatus("open"));
    pageWithHistory();
    emitProbe(2);
    expect(screen.getAllByText("Reconnecting")).toHaveLength(1);
    const surface = screen.getByRole("button", {
      name: "Browser screencast controls",
    });
    expect(surface.getAttribute("aria-disabled")).toBe("true");
    for (const name of ["Back", "Forward", "Reload"]) {
      expect(screen.getByRole("button", { name })).toHaveProperty(
        "disabled",
        false,
      );
    }
    expect(
      screen.getByRole("textbox", { name: "Browser address" }),
    ).toHaveProperty("disabled", false);

    act(() => emitJpeg(8));
    for (const probe of [3, 4, 5]) {
      advance(10_000);
      emitProbe(probe);
    }
    expect(screen.getAllByText("Reconnecting")).toHaveLength(1);
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
    fireEvent.load(screen.getByAltText("Browser screencast"));
    expect(screen.queryByText("Reconnecting")).toBeNull();
    expect(surface.getAttribute("aria-disabled")).not.toBe("true");
  });

  it("counts through a navigation-only reopen and replaces the marker with Retry on terminal close", () => {
    showPaintedPicture();
    const stream = liveStream();
    act(() => stream.emitStatus("reconnecting"));
    advance(3_000);
    act(() => stream.emitStatus("open"));
    advance(1_999);
    expect(screen.queryByText("Reconnecting")).toBeNull();
    advance(1);
    expect(screen.getAllByText("Reconnecting")).toHaveLength(1);

    act(() => stream.emitStatus("closed"));
    expect(screen.getByText("Couldn't show this tab.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
    expect(screen.queryByText("Reconnecting")).toBeNull();
  });

  it("keeps a static page through prolonged silence and recovers on the next probe", () => {
    const image = showPaintedPicture();
    emitProbe(1);
    advance(15_000);
    advance(60_000);
    expect(screen.getByText("Reconnecting")).toBeTruthy();
    expect(screen.getByAltText("Browser screencast")).toBe(image);
    expect(screen.queryByText("Couldn't show this tab.")).toBeNull();
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
    expect(streamStatusToast).not.toHaveBeenCalled();

    emitProbe(2);
    expect(screen.queryByText("Reconnecting")).toBeNull();
    expect(screen.getByAltText("Browser screencast")).toBe(image);
  });

  function pageWithHistory(): FakeStreamSession {
    const stream = liveStream();
    act(() =>
      stream.emit(
        {
          kind: "navState",
          hasBinaryPayload: false,
          url: "http://localhost:3000/b",
          canGoBack: true,
          canGoForward: true,
          loading: false,
        },
        null,
      ),
    );
    return stream;
  }

  it("keeps the page, address bar and Back usable while an input acknowledgement never arrives", () => {
    const image = showPaintedPicture();
    const stream = pageWithHistory();
    armPeekTile(stream);
    fireEvent.keyDown(imeInput(), { key: "Enter", code: "Enter" });
    expect(framesOfKind(stream, "keyboard")).toMatchObject([
      { type: "rawKeyDown", code: "Enter" },
    ]);

    advance(60_000);

    expect(screen.queryByText("Reconnecting")).toBeNull();
    expect(screen.queryByText("Couldn't show this tab.")).toBeNull();
    expect(screen.getByAltText("Browser screencast")).toBe(image);
    expect(imeInput()).toHaveProperty("disabled", false);
    expect(
      screen.getByRole("button", { name: "Browser screencast controls" }),
    ).toHaveProperty("disabled", false);
    expect(
      screen.getByRole("textbox", { name: "Browser address" }),
    ).toHaveProperty("disabled", false);
    fireEvent.keyDown(imeInput(), { key: "ArrowLeft", code: "ArrowLeft" });
    fireEvent.keyUp(imeInput(), { key: "ArrowLeft", code: "ArrowLeft" });
    expect(framesOfKind(stream, "keyboard").slice(-2)).toMatchObject([
      { type: "rawKeyDown", code: "ArrowLeft" },
      { type: "keyUp", code: "ArrowLeft" },
    ]);
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(framesOfKind(stream, "goBack")).toMatchObject([{ kind: "goBack" }]);
    expect(streamStatusToast).not.toHaveBeenCalled();
  });

  it("keeps input and the toolbar usable while a video switch waits for its first image", () => {
    showPaintedPicture();
    const stream = pageWithHistory();
    armPeekTile(stream);
    act(() =>
      stream.emit(
        { kind: "captureMode", hasBinaryPayload: false, mode: "video" },
        null,
      ),
    );

    expect(
      screen.getByRole("button", { name: "Browser screencast controls" }),
    ).toHaveProperty("disabled", false);
    fireEvent.keyDown(imeInput(), { key: "ArrowLeft", code: "ArrowLeft" });
    fireEvent.keyUp(imeInput(), { key: "ArrowLeft", code: "ArrowLeft" });
    expect(framesOfKind(stream, "keyboard")).toMatchObject([
      { type: "rawKeyDown", code: "ArrowLeft" },
      { type: "keyUp", code: "ArrowLeft" },
    ]);
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(framesOfKind(stream, "goBack")).toMatchObject([{ kind: "goBack" }]);
  });

  it("holds page input when signaling is parked before the first picture", () => {
    const stream = renderStreamTile();
    armPeekTile(stream);
    expect(screen.getByTestId("screencast-connecting")).toBeTruthy();
    act(() => stream.emitContinuityStatus("reconnecting", "held"));
    const press = () => {
      fireEvent.keyDown(imeInput(), { key: "ArrowLeft", code: "ArrowLeft" });
      fireEvent.keyUp(imeInput(), { key: "ArrowLeft", code: "ArrowLeft" });
    };
    press();
    expect(framesOfKind(stream, "keyboard")).toEqual([]);
    act(() => stream.emitContinuityStatus("open", "continued"));
    press();
    expect(framesOfKind(stream, "keyboard")).toMatchObject([
      { type: "rawKeyDown", code: "ArrowLeft" },
      { type: "keyUp", code: "ArrowLeft" },
    ]);
  });

  it("keeps the size of a JPEG decoded during a hold when signaling quietly resumes", () => {
    showPaintedPicture();
    const stream = liveStream();
    const image = screen.getByAltText("Browser screencast");
    expect(image.style.width).toContain("133.33333333333334cqh");
    act(() => {
      stream.emit(
        {
          kind: "resized",
          hasBinaryPayload: false,
          frameWidth: 600,
          frameHeight: 800,
        },
        null,
      );
      emitJpeg(8);
      stream.emitContinuityStatus("reconnecting", "held");
    });
    fireEvent.load(image);
    expect(screen.getByText("Reconnecting")).toBeTruthy();
    expect(image.style.width).toContain("75cqh");
    act(() => stream.emitContinuityStatus("open", "continued"));
    expect(screen.queryByText("Reconnecting")).toBeNull();
    expect(image.style.width).toContain("75cqh");
  });

  it("keeps input blocked while signaling is parked even after a fresh picture, until the host continues it", () => {
    showPaintedPicture();
    const stream = liveStream();
    armPeekTile(stream);
    advance(5_000);
    act(() => stream.emitContinuityStatus("reconnecting", "held"));
    act(() => emitJpeg(8));
    fireEvent.load(screen.getByAltText("Browser screencast"));
    expect(screen.getByText("Reconnecting")).toBeTruthy();

    fireEvent.keyDown(imeInput(), { key: "ArrowLeft", code: "ArrowLeft" });
    fireEvent.keyUp(imeInput(), { key: "ArrowLeft", code: "ArrowLeft" });
    expect(framesOfKind(stream, "keyboard")).toEqual([]);

    act(() => stream.emitContinuityStatus("open", "continued"));
    expect(screen.queryByText("Reconnecting")).toBeNull();
    fireEvent.keyDown(imeInput(), { key: "ArrowLeft", code: "ArrowLeft" });
    fireEvent.keyUp(imeInput(), { key: "ArrowLeft", code: "ArrowLeft" });
    expect(framesOfKind(stream, "keyboard")).toMatchObject([
      { type: "rawKeyDown", code: "ArrowLeft" },
      { type: "keyUp", code: "ArrowLeft" },
    ]);
  });

  it.each([
    { when: "during the hold", grantDuringHold: true },
    { when: "after continuation", grantDuringHold: false },
  ])(
    "delivers one pending Back when the grant arrives $when, and sends nothing while parked",
    ({ grantDuringHold }) => {
      showPaintedPicture();
      const stream = pageWithHistory();
      fireEvent.click(screen.getByRole("button", { name: "Back" }));
      expect(framesOfKind(stream, "arm")).toMatchObject([{ kind: "arm" }]);
      expect(framesOfKind(stream, "goBack")).toEqual([]);

      act(() => stream.emitContinuityStatus("reconnecting", "held"));
      if (grantDuringHold) {
        emitArmed(stream, 1);
        expect(framesOfKind(stream, "goBack")).toEqual([]);
        act(() => stream.emitContinuityStatus("open", "continued"));
      } else {
        act(() => stream.emitContinuityStatus("open", "continued"));
        expect(framesOfKind(stream, "goBack")).toEqual([]);
        emitArmed(stream, 1);
      }

      expect(framesOfKind(stream, "goBack")).toMatchObject([
        { kind: "goBack" },
      ]);
    },
  );

  describe("a key pressed before the grant", () => {
    type Step = "grant" | "hold" | "release" | "continue";
    const STEPS: readonly Step[] = ["grant", "hold", "release", "continue"];
    const permutations = (rest: readonly Step[]): Step[][] =>
      rest.length === 0
        ? [[]]
        : rest.flatMap((step, index) =>
            permutations([
              ...rest.slice(0, index),
              ...rest.slice(index + 1),
            ]).map((tail) => [step, ...tail]),
          );
    const ORDERS = permutations(STEPS).filter(
      (order) => order.indexOf("hold") < order.indexOf("continue"),
    );

    it.each(ORDERS)(
      "sends one ArrowLeft down and up pair in the order %s, %s, %s, %s",
      (...order) => {
        showPaintedPicture();
        const stream = liveStream();
        fireEvent.keyDown(imeInput(), { key: "ArrowLeft", code: "ArrowLeft" });
        expect(framesOfKind(stream, "keyboard")).toEqual([]);
        expect(framesOfKind(stream, "arm")).toMatchObject([{ kind: "arm" }]);

        for (const step of order) {
          if (step === "grant") emitArmed(stream, 1);
          else if (step === "hold") {
            act(() => stream.emitContinuityStatus("reconnecting", "held"));
          } else if (step === "release") {
            fireEvent.keyUp(imeInput(), {
              key: "ArrowLeft",
              code: "ArrowLeft",
            });
          } else {
            act(() => stream.emitContinuityStatus("open", "continued"));
          }
        }

        expect(framesOfKind(stream, "keyboard")).toMatchObject([
          { type: "rawKeyDown", code: "ArrowLeft" },
          { type: "keyUp", code: "ArrowLeft" },
        ]);
      },
    );
  });

  describe("typing held for the grant when the connection is held", () => {
    it.each([
      { order: "grant during the hold", grantDuringHold: true },
      { order: "grant after continuation", grantDuringHold: false },
    ])(
      "never sends the text or Enter typed before the grant, and still sends ArrowLeft: $order",
      ({ grantDuringHold }) => {
        showPaintedPicture();
        const stream = liveStream();
        const ime = imeInput();
        fireEvent(
          ime,
          new InputEvent("input", {
            bubbles: true,
            cancelable: true,
            inputType: "insertText",
            data: "x",
          }),
        );
        fireEvent.keyDown(ime, { key: "Enter", code: "Enter" });
        fireEvent.keyUp(ime, { key: "Enter", code: "Enter" });
        fireEvent.keyDown(ime, { key: "ArrowLeft", code: "ArrowLeft" });
        fireEvent.keyUp(ime, { key: "ArrowLeft", code: "ArrowLeft" });
        expect(framesOfKind(stream, "arm")).toMatchObject([{ kind: "arm" }]);

        act(() => stream.emitContinuityStatus("reconnecting", "held"));
        if (grantDuringHold) {
          emitArmed(stream, 1);
          act(() => stream.emitContinuityStatus("open", "continued"));
        } else {
          act(() => stream.emitContinuityStatus("open", "continued"));
          emitArmed(stream, 1);
        }

        expect(framesOfKind(stream, "insertText")).toEqual([]);
        expect(
          framesOfKind(stream, "keyboard").filter(
            (frame) => frame.code === "Enter",
          ),
        ).toEqual([]);
        expect(framesOfKind(stream, "keyboard")).toMatchObject([
          { type: "rawKeyDown", code: "ArrowLeft" },
          { type: "keyUp", code: "ArrowLeft" },
        ]);
        expect(
          screen.getByText("The field changed. Some typing wasn’t sent."),
        ).toBeTruthy();
      },
    );
  });

  it("makes the page, keyboard and toolbar unavailable during an ordinary reconnect without consuming keys, then recovers without replay", () => {
    showPaintedPicture();
    const stream = pageWithHistory();
    armPeekTile(stream);
    const ime = imeInput();
    const surface = screen.getByRole("button", {
      name: "Browser screencast controls",
    });
    ime.focus();
    expect(document.activeElement).toBe(ime);

    act(() => stream.emitStatus("reconnecting"));
    advance(4_000);

    expect(surface.getAttribute("aria-disabled")).toBe("true");
    expect(ime.getAttribute("aria-disabled")).toBe("true");
    expect(screen.getByRole("button", { name: "Back" })).toHaveProperty(
      "disabled",
      true,
    );
    expect(screen.getByRole("button", { name: "Forward" })).toHaveProperty(
      "disabled",
      true,
    );
    expect(
      screen.getByRole("textbox", { name: "Browser address" }),
    ).toHaveProperty("disabled", true);
    expect(document.activeElement).toBe(ime);
    expect(dispatchReloadChord(ime).defaultPrevented).toBe(false);
    expect(
      fireEvent.keyDown(ime, { key: "ArrowLeft", code: "ArrowLeft" }),
    ).toBe(true);
    fireEvent.keyUp(ime, { key: "ArrowLeft", code: "ArrowLeft" });
    expect(screen.queryByText("Reconnecting")).toBeNull();

    act(() => stream.emitStatus("open"));
    expect(framesOfKind(stream, "arm").at(-1)).toMatchObject({ armEpoch: 2 });
    emitArmed(stream, 2);
    expect(screen.getByRole("button", { name: "Back" })).toHaveProperty(
      "disabled",
      false,
    );
    expect(surface.getAttribute("aria-disabled")).toBe("true");
    receivePaintedJpeg(stream, 8);
    expect(surface.getAttribute("aria-disabled")).not.toBe("true");
    expect(ime.getAttribute("aria-disabled")).not.toBe("true");
    expect(document.activeElement).toBe(ime);
    expect(framesOfKind(stream, "reload")).toEqual([]);
    expect(framesOfKind(stream, "keyboard")).toEqual([]);
  });

  it("uses the host logical viewport as the picture geometry", () => {
    renderPeekTile(tile(true, 1));
    const stream = liveStream();
    act(() => {
      stream.emit(
        {
          kind: "viewportEpoch",
          hasBinaryPayload: false,
          epoch: 4,
          logicalViewport: { width: 1_280, height: 720, dpr: 1 },
        },
        null,
      );
    });
    receiveJpeg();
    const image = screen.getByAltText("Browser screencast");
    expect(image.getAttribute("style")).toContain("177.77777777777777cqh");

    act(() => {
      stream.emit(
        { kind: "captureMode", hasBinaryPayload: false, mode: "video" },
        null,
      );
    });
    expect(image.getAttribute("style")).toContain("177.77777777777777cqh");
  });

  it("blocks new keyboard input while held but sends the owed key release", () => {
    const stream = renderStreamTile();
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
          kind: "viewportEpoch",
          hasBinaryPayload: false,
          epoch: 1,
          logicalViewport: { width: 800, height: 600, dpr: 1 },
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
    Object.defineProperties(image, {
      complete: { configurable: true, value: true },
      currentSrc: { configurable: true, value: image.getAttribute("src") },
      naturalWidth: { configurable: true, value: 800 },
    });
    fireEvent.load(image);
    armPeekTile(stream);
    const ime = screen.getByRole("textbox", { name: "Browser IME input" });
    fireEvent.keyDown(ime, { key: "Enter", code: "Enter" });
    expect(stream.sentFrames).toContainEqual(
      expect.objectContaining({ kind: "keyboard", type: "rawKeyDown" }),
    );
    const streamBeforeHold = stream.sentFrames.length;
    const controls = screen.getByRole("button", {
      name: "Browser screencast controls",
    });
    act(() => stream.emitContinuityStatus("reconnecting", "held"));
    expect(controls).toHaveProperty("disabled", false);
    expect(ime).toHaveProperty("disabled", false);
    fireEvent.keyUp(ime, { key: "Enter", code: "Enter" });
    const releases = stream.sentFrames.slice(streamBeforeHold);
    expect(releases).toEqual([
      expect.objectContaining({ kind: "keyboard", type: "keyUp" }),
    ]);

    expect(dispatchReloadChord(ime).defaultPrevented).toBe(false);
    const framesBeforeBlockedInput = stream.sentFrames.length;
    fireEvent.keyDown(ime, { key: "a", code: "KeyA" });
    fireEvent.keyUp(ime, { key: "a", code: "KeyA" });
    expect(stream.sentFrames).toHaveLength(framesBeforeBlockedInput);
  });

  const TRANSIENT_FAILURES = [
    "Couldn't open the tab. Try again.",
    "Screencast CDP session did not open in time",
    "Screencast CDP command timed out",
  ] as const;
  function failCapture(reason: string): void {
    const stream = liveStream();
    act(() => {
      stream.emit({ kind: "failed", hasBinaryPayload: false, reason }, null);
      stream.emitStatus("closed");
    });
  }

  it.each(TRANSIENT_FAILURES)(
    "resubscribes by itself after 2 seconds of %s, holding the last picture with no Retry page or toast",
    (reason) => {
      const image = showPaintedPicture();
      const failed = liveStream();

      failCapture(reason);

      expect(screen.getByAltText("Browser screencast")).toBe(image);
      expect(screen.queryByText("Couldn't show this tab.")).toBeNull();
      expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
      expect(streamStatusToast).not.toHaveBeenCalled();
      advance(1_999);
      expect(liveStream()).toBe(failed);
      advance(1);
      expect(liveStream()).not.toBe(failed);
      expect(failed.closed).toBe(true);
      expect(screen.getByAltText("Browser screencast")).toBe(image);
      expect(screen.queryByText("Couldn't show this tab.")).toBeNull();
    },
  );

  it("doubles the wait across failed replacements up to 30 seconds and starts again from 2 seconds once pixels are shown", () => {
    showPaintedPicture();
    const delays = [2_000, 4_000, 8_000, 16_000, 30_000, 30_000];
    for (const [attempt, delay] of delays.entries()) {
      const previous = liveStream();
      failCapture(TRANSIENT_FAILURES[attempt % TRANSIENT_FAILURES.length]);
      advance(delay - 1);
      expect(liveStream()).toBe(previous);
      advance(1);
      expect(liveStream()).not.toBe(previous);
      expect(screen.queryByText("Couldn't show this tab.")).toBeNull();
    }

    receivePaintedJpeg(liveStream(), 8);
    const recovered = liveStream();
    failCapture(TRANSIENT_FAILURES[0]);
    advance(1_999);
    expect(liveStream()).toBe(recovered);
    advance(1);
    expect(liveStream()).not.toBe(recovered);
  });

  it("does not resubscribe a tab that is not visible until it is shown again", () => {
    const rendered = renderPeekTile(tile(true, 1));
    const failed = liveStream();
    receivePaintedJpeg(failed, 7);
    failCapture(TRANSIENT_FAILURES[0]);
    rendered.rerender(tile(false, 1));

    advance(60_000);
    expect(liveStream()).toBe(failed);
    rendered.rerender(tile(true, 1));
    advance(2_000);
    expect(liveStream()).not.toBe(failed);
  });

  it("keeps a hidden owner document parked through a runtime revision change until it is visible", () => {
    const visibility = vi.spyOn(document, "visibilityState", "get");
    try {
      const rendered = renderPeekTile(tile(true, 1));
      const failed = liveStream();
      receivePaintedJpeg(failed, 7);
      failCapture(TRANSIENT_FAILURES[0]);
      advance(1_000);
      visibility.mockReturnValue("hidden");
      fireEvent(document, new Event("visibilitychange"));
      rendered.rerender(tile(true, 2));

      advance(60_000);
      expect(liveStream()).toBe(failed);

      visibility.mockReturnValue("visible");
      fireEvent(document, new Event("visibilitychange"));
      advance(2_000);
      expect(liveStream()).not.toBe(failed);
    } finally {
      visibility.mockRestore();
    }
  });

  it.each(["document", "tile"] as const)(
    "keeps a retry parked after a hidden tile and document change revision, until both are visible again (%s returns first)",
    (returnsFirst) => {
      const visibility = vi.spyOn(document, "visibilityState", "get");
      const setDocument = (state: "hidden" | "visible"): void => {
        visibility.mockReturnValue(state);
        fireEvent(document, new Event("visibilitychange"));
      };
      try {
        const rendered = renderPeekTile(tile(true, 1));
        const failed = liveStream();
        receivePaintedJpeg(failed, 7);
        failCapture(TRANSIENT_FAILURES[0]);
        advance(1_000);
        setDocument("hidden");
        rendered.rerender(tile(false, 2));

        if (returnsFirst === "tile") {
          rendered.rerender(tile(true, 2));
        } else {
          setDocument("visible");
        }
        advance(60_000);
        expect(liveStream()).toBe(failed);

        if (returnsFirst === "tile") {
          setDocument("visible");
        } else {
          rendered.rerender(tile(true, 2));
        }
        advance(2_000);
        expect(liveStream()).not.toBe(failed);
      } finally {
        visibility.mockRestore();
      }
    },
  );

  it.each(["failed frame", "disconnected stream"] as const)(
    "%s shows Retry and only resubscribes when requested",
    (failure) => {
      renderPeekTile(tile(true, 1));
      const stream = liveStream();
      const controls = screen.getByRole("button", {
        name: "Browser screencast controls",
      });
      const ime = screen.getByRole("textbox", { name: "Browser IME input" });
      streamStatusToast.mockClear();
      if (failure === "failed frame") {
        act(() =>
          stream.emit(
            {
              kind: "failed",
              hasBinaryPayload: false,
              reason: "capture failed",
            },
            null,
          ),
        );
      } else {
        act(() => stream.emitStatus("closed"));
      }
      expect(screen.getByText("Couldn't show this tab.")).toBeTruthy();
      expect(controls).toHaveProperty("disabled", true);
      expect(ime).toHaveProperty("disabled", true);
      expect(client.subscribes).toHaveLength(1);
      expect(streamStatusToast).not.toHaveBeenCalled();
      advance(30_000);
      expect(client.subscribes).toHaveLength(1);
      fireEvent.click(screen.getByRole("button", { name: "Retry" }));
      expect(client.subscribes).toHaveLength(2);
      expect(screen.queryByText("Couldn't show this tab.")).toBeNull();
    },
  );

  it.each([
    { owner: "peer-owned", failure: "failed frame" },
    { owner: "peer-owned", failure: "disconnected stream" },
    { owner: "agent-driven", failure: "failed frame" },
    { owner: "agent-driven", failure: "disconnected stream" },
  ] as const)(
    "$owner terminal $failure removes Take over until Retry reacquires pixels",
    ({ owner, failure }) => {
      const reportViewport =
        vi.fn<NonNullable<BrowserSessionsState["reportViewport"]>>();
      const takeOverTab =
        vi.fn<NonNullable<BrowserSessionsState["takeOverTab"]>>();
      const setViewport =
        vi.fn<NonNullable<BrowserSessionsState["setViewport"]>>();
      const openTab = vi.fn<NonNullable<BrowserSessionsState["openTab"]>>();
      const attachTab = vi.fn<NonNullable<BrowserSessionsState["attachTab"]>>();
      const sessions =
        owner === "peer-owned"
          ? peerOwnedNonAgentSessions(reportViewport)
          : agentWatchSessions("another-viewer");
      const value: BrowserSessionsState = {
        ...sessions,
        reportViewport,
        setViewport,
        takeOverTab,
        openTab,
        attachTab,
      };
      const rendered = renderPeekTile(
        <BrowserSessionsContext.Provider value={value}>
          {tile(true, 1)}
        </BrowserSessionsContext.Provider>,
      );
      const takeOverButton = (): HTMLElement | null =>
        screen.queryByRole("button", { name: "Take over" });

      expect(client.subscribes).toHaveLength(1);
      receiveJpeg();
      const initialImage = screen.getByAltText("Browser screencast");
      fireEvent.load(initialImage);
      expect(screen.queryByTestId("screencast-connecting")).toBeNull();
      expect(takeOverButton() !== null).toBe(owner === "agent-driven");

      const failedStream = liveStream();
      if (failure === "failed frame") {
        act(() =>
          failedStream.emit(
            {
              kind: "failed",
              hasBinaryPayload: false,
              reason: "capture failed",
            },
            null,
          ),
        );
      } else {
        act(() => failedStream.emitStatus("closed"));
      }

      expect(screen.getByText("Couldn't show this tab.")).toBeTruthy();
      expect(takeOverButton()).toBeNull();
      reportViewport.mockClear();
      setViewport.mockClear();
      takeOverTab.mockClear();
      openTab.mockClear();
      attachTab.mockClear();

      fireEvent.click(screen.getByRole("button", { name: "Retry" }));

      expect(client.subscribes).toHaveLength(2);
      expect(takeOverTab).not.toHaveBeenCalled();
      expect(reportViewport).not.toHaveBeenCalled();
      expect(setViewport).not.toHaveBeenCalled();
      expect(openTab).not.toHaveBeenCalled();
      expect(attachTab).not.toHaveBeenCalled();
      receiveJpeg();
      const restoredImage = screen.getByAltText("Browser screencast");
      fireEvent.load(restoredImage);
      expect(screen.queryByTestId("screencast-connecting")).toBeNull();
      expect(takeOverButton() !== null).toBe(owner === "agent-driven");
      expect(client.subscribes).toHaveLength(2);
      rendered.unmount();
    },
  );

  it("keeps crashed agent watchers able to take ownership", () => {
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(848);
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(648);
    const base = agentWatchSessions("another-viewer");
    const takeOverTab =
      vi.fn<NonNullable<BrowserSessionsState["takeOverTab"]>>();
    const existingSession = base.items[0];
    const value: BrowserSessionsState = {
      ...base,
      takeOverTab,
      items: [
        {
          ...existingSession,
          tabs: existingSession.tabs.map((tab) => ({
            ...tab,
            status: "crashed" as const,
          })),
        },
      ],
    };

    renderPeekTile(
      <BrowserSessionsContext.Provider value={value}>
        {tile(true, 1)}
      </BrowserSessionsContext.Provider>,
    );

    expect(screen.getByText("Couldn't show this tab.")).toBeTruthy();
    const retryButton = screen.getByRole("button", { name: "Retry" });
    expect(retryButton).toHaveProperty("disabled", true);
    expect(screen.queryByTestId("browser-crash-retry-spinner")).toBeNull();
    expect(screen.getByRole("button", { name: "Take over" })).toBeTruthy();
    expect(client.subscribes).toHaveLength(0);

    fireEvent.click(screen.getByRole("button", { name: "Take over" }));

    expect(takeOverTab).toHaveBeenCalledExactlyOnceWith(
      PEEK_NODE.sessionId,
      PEEK_NODE.tabId,
      JSON.stringify([browserTabId(), PEEK_NODE.instanceId]),
    );
  });

  it("resubscribes as soon as inventory reports the crashed tab ready, without waiting for the action acknowledgement", async () => {
    const sessions = peekSessions(PEEK_NODE, null);
    const openTab = vi.fn(() => Promise.reject(new Error("not expected")));
    const recovery = deferredVoid();
    const retryCrashedTab = vi.fn(() => recovery.promise);
    const crashed = sessionInfo({
      sessionId: PEEK_NODE.sessionId,
      hostId: PEEK_NODE.hostId,
      tabs: [tabInfo({ tabId: PEEK_NODE.tabId, status: "crashed" })],
    });
    const value: BrowserSessionsState = {
      ...sessions,
      openTab,
      retryCrashedTab,
      supportsNativeBrowserShape: true,
      viewports: {
        [PEEK_NODE.tabId]: {
          sessionId: PEEK_NODE.sessionId,
          tabId: PEEK_NODE.tabId,
          intent: { mode: "fit" },
          applied: null,
          revision: 0,
          source: null,
          fitOwnerId: JSON.stringify([browserTabId(), PEEK_NODE.instanceId]),
          touch: false,
        },
      },
      items: [crashed],
    };
    const rendered = renderPeekTile(
      <BrowserSessionsContext.Provider value={value}>
        {peekTileElement()}
      </BrowserSessionsContext.Provider>,
    );
    expect(screen.getByText("Couldn't show this tab.")).toBeTruthy();
    expect(client.subscribes).toHaveLength(0);
    const retryButton = screen.getByRole("button", { name: "Retry" });
    fireEvent.click(retryButton);
    expect(retryButton).toHaveProperty("disabled", true);
    expect(screen.getByRole("button", { name: "Retry" })).toBe(retryButton);
    expect(screen.getByTestId("browser-crash-retry-spinner")).toBeTruthy();
    expect(retryCrashedTab).toHaveBeenCalledExactlyOnceWith(
      PEEK_NODE.sessionId,
      PEEK_NODE.tabId,
      JSON.stringify([browserTabId(), PEEK_NODE.instanceId]),
    );
    expect(client.subscribes).toHaveLength(0);
    rendered.rerender(
      <BrowserSessionsContext.Provider
        value={{
          ...value,
          items: [
            {
              ...crashed,
              runtime: {
                ...crashed.runtime,
                revision: crashed.runtime.revision + 1,
              },
              tabs: [tabInfo({ tabId: PEEK_NODE.tabId, status: "ready" })],
            },
          ],
        }}
      >
        {peekTileElement()}
      </BrowserSessionsContext.Provider>,
    );
    expect(client.subscribes).toHaveLength(1);
    expect(screen.queryByText("Couldn't show this tab.")).toBeNull();
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
    recovery.resolve();
    await act(() => recovery.promise);
    expect(screen.queryByTestId("browser-crash-retry-spinner")).toBeNull();
    expect(client.subscribes).toHaveLength(1);
    expect(openTab).not.toHaveBeenCalled();
    rendered.unmount();
  });
  it("recovers with one tap when another viewer holds the tab's size", async () => {
    const sessions = peekSessions(PEEK_NODE, null);
    const retryCrashedTab = vi.fn(() => Promise.resolve());
    const crashed = sessionInfo({
      sessionId: PEEK_NODE.sessionId,
      hostId: PEEK_NODE.hostId,
      tabs: [tabInfo({ tabId: PEEK_NODE.tabId, status: "crashed" })],
    });
    const value: BrowserSessionsState = {
      ...sessions,
      retryCrashedTab,
      supportsNativeBrowserShape: true,
      viewports: {
        [PEEK_NODE.tabId]: {
          sessionId: PEEK_NODE.sessionId,
          tabId: PEEK_NODE.tabId,
          intent: { mode: "fit" },
          applied: null,
          revision: 0,
          source: null,
          fitOwnerId: "another-viewer",
          touch: false,
        },
      },
      items: [crashed],
    };
    renderPeekTile(
      <BrowserSessionsContext.Provider value={value}>
        {peekTileElement()}
      </BrowserSessionsContext.Provider>,
    );

    const retryButton = screen.getByRole("button", { name: "Retry" });
    expect(retryButton).toHaveProperty("disabled", false);
    await act(async () => {
      fireEvent.click(retryButton);
      await retryCrashedTab.mock.results[0].value;
    });
    expect(retryCrashedTab).toHaveBeenCalledExactlyOnceWith(
      PEEK_NODE.sessionId,
      PEEK_NODE.tabId,
      JSON.stringify([browserTabId(), PEEK_NODE.instanceId]),
    );
  });

  it.each([
    { outcome: "a transport error", refusal: false },
    { outcome: "a host refusal", refusal: true },
  ] as const)(
    "re-enables Retry after $outcome and shows text only for a host refusal",
    async ({ refusal }) => {
      const hostSentence = "Open the window that holds this tab to continue.";
      const timeoutText = "Browser sessions request timed out.";
      const attempt = Promise.withResolvers<void>();
      const value: BrowserSessionsState = {
        ...peekSessions(PEEK_NODE, null),
        retryCrashedTab: () => attempt.promise,
        supportsNativeBrowserShape: true,
        items: [
          sessionInfo({
            sessionId: PEEK_NODE.sessionId,
            hostId: PEEK_NODE.hostId,
            tabs: [tabInfo({ tabId: PEEK_NODE.tabId, status: "crashed" })],
          }),
        ],
      };
      renderPeekTile(
        <BrowserSessionsContext.Provider value={value}>
          {peekTileElement()}
        </BrowserSessionsContext.Provider>,
      );

      const retryButton = screen.getByRole("button", { name: "Retry" });
      fireEvent.click(retryButton);
      expect(retryButton).toHaveProperty("disabled", true);
      await act(async () => {
        attempt.reject(
          refusal
            ? new BrowserActionRefusal(hostSentence)
            : new Error(timeoutText),
        );
        await attempt.promise.catch(() => undefined);
      });

      expect(retryButton).toHaveProperty("disabled", false);
      expect(screen.queryByText(timeoutText)).toBeNull();
      expect(screen.queryByText(hostSentence) !== null).toBe(refusal);
    },
  );
});

/**
 * The viewer-side half of the RTT probe: the tile answers every
 * `rttProbe` the host sends with exactly one `rttProbeAck` carrying the same
 * `probeId`, and doing so must not disturb any other frame handling on the
 * same subscription.
 */
describe("BrowserPeekTile rttProbe handling", () => {
  beforeEach(() => {
    clearPeekFrameCache();
    hookState.visible = true;
    hookState.streamClient = new FakeStreamClient(true);
    hookState.streamClientFactory = null;
  });

  afterEach(() => {
    cleanup();
    clearPeekFrameCache();
    hookState.streamClientFactory = null;
  });

  it("answers an rttProbe with exactly one rttProbeAck carrying the same probeId", () => {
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
    const stream = liveStream();

    act(() => {
      stream.emit(
        {
          kind: "rttProbe",
          hasBinaryPayload: false,
          probeId: 42,
          controlPlaneRttMs: 120,
        },
        null,
      );
    });

    expect(
      stream.sentFrames.filter((frame) => frame.kind === "rttProbeAck"),
    ).toEqual([{ kind: "rttProbeAck", hasBinaryPayload: false, probeId: 42 }]);
  });

  it("does not disturb other frame handling on the same subscription", () => {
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
    const stream = liveStream();

    act(() => {
      stream.emit(
        {
          kind: "rttProbe",
          hasBinaryPayload: false,
          probeId: 1,
          controlPlaneRttMs: null,
        },
        null,
      );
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

    expect(stream.sentFrames).toContainEqual({
      kind: "rttProbeAck",
      hasBinaryPayload: false,
      probeId: 1,
    });
    expect(stream.sentFrames).toContainEqual({
      kind: "ack",
      hasBinaryPayload: false,
      sequence: 7,
    });
    expect(screen.getByAltText("Browser screencast").getAttribute("src")).toBe(
      "data:image/jpeg;base64,AQID",
    );

    // A second probe still answers exactly once each, never a duplicate ack.
    act(() => {
      stream.emit(
        {
          kind: "rttProbe",
          hasBinaryPayload: false,
          probeId: 2,
          controlPlaneRttMs: 150,
        },
        null,
      );
    });
    expect(
      stream.sentFrames.filter((frame) => frame.kind === "rttProbeAck"),
    ).toEqual([
      { kind: "rttProbeAck", hasBinaryPayload: false, probeId: 1 },
      { kind: "rttProbeAck", hasBinaryPayload: false, probeId: 2 },
    ]);
  });
});
