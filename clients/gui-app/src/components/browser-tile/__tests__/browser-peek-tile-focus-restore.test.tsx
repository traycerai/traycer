import "../../../../__tests__/test-browser-apis";
import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import type { BrowserViewportState } from "@traycer/protocol/host/browser/viewport";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderPeekTile } from "@/components/browser-tile/__tests__/browser-peek-tile-render";
import {
  clearScreencastOwner,
  FakeStreamClient,
  hostDirectoryEntryModule,
  hostStreamClientForModule,
  liveStream as fixtureLiveStream,
  PEEK_NODE,
  runnerOpenExternalLinkModule,
  streamAuthRevalidatorModule,
  tabHostIdModule,
  type FakeStreamSession,
} from "@/components/browser-tile/__tests__/browser-peek-tile-stream-fixture";
import { BrowserPeekTile } from "@/components/browser-tile/browser-peek-tile";
import {
  BrowserSessionsContext,
  type BrowserSessionsState,
} from "@/components/epic-canvas/renderers/browser-sessions-context";
import { isWindowFocusRestore } from "@/lib/browser-view/tiles/window-focus-restore";

const hookState = vi.hoisted(() => ({
  streamClient: null as FakeStreamClient | null,
  visible: true,
}));

const reportViewport = vi.hoisted(() =>
  vi.fn<BrowserSessionsState["reportViewport"]>(),
);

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

class NoopResizeObserver implements ResizeObserver {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}

function peekSessions(): BrowserSessionsState {
  const viewport: BrowserViewportState = {
    sessionId: PEEK_NODE.sessionId,
    tabId: PEEK_NODE.tabId,
    intent: { mode: "fit" },
    applied: null,
    revision: 1,
    source: "user",
    fitOwnerId: null,
  };
  return {
    viewports: { [PEEK_NODE.tabId]: viewport },
    setViewport: () => Promise.resolve(),
    reportViewport,
    hostId: PEEK_NODE.hostId,
    lifecycle: "live",
    inventoryReady: true,
    canMaterializeElectron: false,
    connectionGeneration: 1,
    items: [],
    errorMessage: null,
    retry: () => undefined,
    openTab: () => Promise.reject(new Error("unused")),
    prepareOpenTab: () => {
      throw new Error("unused");
    },
    closeTab: () => Promise.resolve(),
    attachTab: () => Promise.resolve(),
    moveTab: () => Promise.resolve(),
  };
}

function claimCount(): number {
  return reportViewport.mock.calls.filter(([input]) => input.claim).length;
}

function armFrames(stream: FakeStreamSession): Array<Record<string, unknown>> {
  return stream.sentFrames.filter((frame) => frame.kind === "arm");
}

function renderTile(): void {
  renderPeekTile(
    <BrowserSessionsContext.Provider value={peekSessions()}>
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
}

function imeInput(): HTMLElement {
  return screen.getByRole("textbox", { name: "Browser IME input" });
}

function overlayButton(): HTMLElement {
  return screen.getByRole("button", { name: "Browser screencast controls" });
}

/** Overlay focus forwards into the IME, which is what arms the tile. */
function focusImeThroughOverlay(): HTMLElement {
  fireEvent.focus(overlayButton());
  const ime = imeInput();
  if (document.activeElement !== ime) ime.focus();
  return ime;
}

function revokeArm(stream: FakeStreamSession): void {
  act(() => {
    stream.emit(
      {
        kind: "revoked",
        hasBinaryPayload: false,
        armEpoch: 1,
        cause: "stolen",
      },
      null,
    );
  });
}

/**
 * Vitest binds jsdom's `dispatchEvent` onto the global, so a blur dispatched
 * on `window` arrives with a jsdom `Window` as `target`. That object is not
 * the global `window` the restore listener compares against. A real browser
 * blur's target is `window`; pin the same identity here.
 */
function blurWindow(): void {
  const event = new FocusEvent("blur");
  Object.defineProperty(event, "target", {
    configurable: true,
    get: () => window,
  });
  window.dispatchEvent(event);
}

function endRestoreWindow(): void {
  window.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
}

/**
 * Arm, then a stolen revoke clears the epoch without a pointer or a key, so
 * a later real focus would send another `arm`. The restore flag is not set.
 */
function armThenRelease(): {
  readonly stream: FakeStreamSession;
  readonly ime: HTMLElement;
} {
  renderTile();
  const stream = liveStream();
  const ime = focusImeThroughOverlay();
  revokeArm(stream);
  reportViewport.mockClear();
  return { stream, ime };
}

function liveStream(): FakeStreamSession {
  return fixtureLiveStream(hookState);
}

describe("window focus restore", () => {
  afterEach(() => {
    endRestoreWindow();
  });

  it("records only a blur whose target is the window", () => {
    const input = document.createElement("input");
    document.body.append(input);
    input.focus();
    endRestoreWindow();

    input.dispatchEvent(new FocusEvent("blur", { bubbles: true }));
    expect(isWindowFocusRestore(input)).toBe(false);

    input.focus();
    blurWindow();
    expect(isWindowFocusRestore(input)).toBe(true);
  });
});

describe("BrowserPeekTile focus restore", () => {
  beforeEach(() => {
    hookState.visible = true;
    hookState.streamClient = new FakeStreamClient(true);
    clearScreencastOwner();
    reportViewport.mockClear();
    vi.stubGlobal("ResizeObserver", NoopResizeObserver);
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(800);
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(600);
  });

  afterEach(() => {
    endRestoreWindow();
    cleanup();
    clearScreencastOwner();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("does not arm or claim Fit when the window restores focus to the IME", () => {
    const { stream, ime } = armThenRelease();
    expect(armFrames(stream)).toHaveLength(1);
    expect(document.activeElement).toBe(ime);

    blurWindow();
    ime.blur();
    ime.focus();

    expect(armFrames(stream)).toHaveLength(1);
    expect(claimCount()).toBe(0);
  });

  it("arms and claims Fit on the next real focus after a pointer ends the restore", () => {
    const { stream, ime } = armThenRelease();
    blurWindow();
    ime.blur();
    // On the body, not the overlay: the tile's own pointer handler would arm
    // by itself and hide whether this press closed the restore window.
    document.body.dispatchEvent(
      new PointerEvent("pointerdown", { bubbles: true }),
    );
    ime.focus();

    expect(armFrames(stream)).toHaveLength(2);
    expect(claimCount()).toBeGreaterThan(0);
  });

  it("claims Fit when focus moves to the address field after the window blurred", () => {
    const { stream } = armThenRelease();
    blurWindow();

    screen.getByRole("textbox", { name: "Browser address" }).focus();

    expect(claimCount()).toBeGreaterThan(0);
    expect(armFrames(stream)).toHaveLength(1);
  });

  it("does not move a restored overlay focus into the IME", () => {
    renderTile();
    const stream = liveStream();
    const ime = imeInput();
    const overlay = overlayButton();
    const focusDescriptor = Object.getOwnPropertyDescriptor(
      HTMLElement.prototype,
      "focus",
    );
    const focusValue: unknown = focusDescriptor?.value;
    if (typeof focusValue !== "function") {
      throw new Error("expected HTMLElement focus");
    }
    const focusElement = focusValue as (
      this: HTMLElement,
      options: FocusOptions | undefined,
    ) => void;
    const focusSpy = vi
      .spyOn(HTMLElement.prototype, "focus")
      .mockImplementation(function (
        this: HTMLElement,
        options: FocusOptions | undefined,
      ) {
        if (this === ime) return;
        focusElement.call(this, options);
      });

    overlay.focus();
    expect(document.activeElement).toBe(overlay);
    expect(armFrames(stream)).toHaveLength(0);

    blurWindow();
    overlay.blur();
    focusSpy.mockRestore();
    reportViewport.mockClear();
    overlay.focus();

    expect(document.activeElement).toBe(overlay);
    expect(armFrames(stream)).toHaveLength(0);
    expect(claimCount()).toBe(0);
  });
});
