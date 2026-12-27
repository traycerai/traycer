import "../../../../__tests__/test-browser-apis";
import {
  hostDirectoryEntryModule,
  hostStreamClientForModule,
  runnerOpenExternalLinkModule,
  streamAuthRevalidatorModule,
  tabHostIdModule,
} from "@/components/browser-tile/__tests__/browser-peek-tile-module-mocks";
import { presentLiveFrame } from "./browser-peek-tile-live-frame";

import { getMobileAppPlatform, setMobileAppPlatform } from "@/lib/mobile-app";
import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import type { BrowserViewportState } from "@traycer/protocol/host/browser/viewport";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import { renderPeekTile } from "@/components/browser-tile/__tests__/browser-peek-tile-render";
import {
  clearScreencastOwner,
  FakeStreamClient,
  liveStream as fixtureLiveStream,
  PEEK_NODE,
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
    applied: { width: 800, height: 600, dpr: 1 },
    revision: 1,
    source: "user",
    fitOwnerId: null,
    touch: false,
  };
  return {
    viewports: { [PEEK_NODE.tabId]: viewport },
    setViewport: () => Promise.resolve(),
    reportViewport,
    hostId: PEEK_NODE.hostId,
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
 * A blur dispatched on `window` has `target === currentTarget`. The listener
 * treats that as the window itself losing focus. Shadowing `target` onto the
 * global `window` makes the two differ, and the listener ignores the event.
 */
function blurWindow(): void {
  window.dispatchEvent(new FocusEvent("blur"));
}

/**
 * Blink blurs the focused element before the window. That `focusout` arrives
 * before a record exists, so it must not be what ends one. Dispatching the
 * events leaves `document.activeElement` where it is; `element.blur()` would
 * move it and end the record the window blur is about to take.
 */
function blurWindowWhileFocused(element: HTMLElement): void {
  element.dispatchEvent(new FocusEvent("blur"));
  element.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
  blurWindow();
}

function endRestoreWindow(): void {
  window.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
}

/**
 * Android's WebView, on an app switch or a lock, fires only this: no window
 * blur or focus, no focusout or focusin, and `activeElement` stays put.
 */
function setDocumentVisibility(state: DocumentVisibilityState): void {
  vi.spyOn(Document.prototype, "visibilityState", "get").mockReturnValue(state);
  document.dispatchEvent(new Event("visibilitychange"));
}

/**
 * The address field's focus handler calls `focus()` on itself. That native
 * move focusouts the IME, so the focusout listener would end the record even
 * if the listener under test were gone. Holding `focus()` back leaves the
 * record in place.
 */
function suppressNativeFocus(run: () => void): void {
  const focusSpy = vi
    .spyOn(HTMLElement.prototype, "focus")
    .mockImplementation(() => undefined);
  // `focusAddress` also `select()`s, and jsdom's select focuses the control
  // without going through `HTMLElement.prototype.focus`.
  const selectSpy = vi
    .spyOn(HTMLInputElement.prototype, "select")
    .mockImplementation(() => undefined);
  try {
    run();
  } finally {
    selectSpy.mockRestore();
    focusSpy.mockRestore();
  }
}

/**
 * Arm, then a stolen revoke clears the epoch without a pointer or a key, so
 * a later real focus would send another `arm`. The restore flag is not set.
 */
function armThenRelease(): {
  readonly stream: FakeStreamSession;
  readonly ime: HTMLElement;
} {
  const focus = vi.spyOn(document, "hasFocus").mockReturnValue(false);
  renderTile();
  const stream = liveStream();
  presentLiveFrame(stream);
  focus.mockRestore();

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
    vi.restoreAllMocks();
  });

  it("records the focused element when the document hides, not when it shows", () => {
    const input = document.createElement("input");
    document.body.append(input);
    onTestFinished(() => {
      input.remove();
    });
    input.focus();
    endRestoreWindow();

    setDocumentVisibility("visible");
    expect(isWindowFocusRestore(input)).toBe(false);

    setDocumentVisibility("hidden");
    expect(isWindowFocusRestore(input)).toBe(true);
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

    // A record is not "any element". Nothing here moves focus, so the record
    // is still the input; another element is not the window handing it back.
    const other = document.createElement("button");
    document.body.append(other);
    expect(isWindowFocusRestore(other)).toBe(false);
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

    blurWindowWhileFocused(ime);
    // Already focused, so a native `focus()` would not fire. The browser still
    // delivers `focus` when the window returns to the same element.
    fireEvent.focus(ime);

    expect(armFrames(stream)).toHaveLength(1);
    expect(claimCount()).toBe(0);
  });

  it("re-arms a still focused Android keyboard when the stream alone reconnects", () => {
    const platform = getMobileAppPlatform();
    try {
      setMobileAppPlatform("android");
      const { stream, ime } = armThenRelease();
      act(() => stream.emitStatus("reconnecting"));
      act(() => stream.emitStatus("open"));
      expect(document.activeElement).toBe(ime);
      expect(armFrames(stream)).toHaveLength(2);
    } finally {
      setMobileAppPlatform(platform);
    }
  });

  it("does not arm or claim Fit when the stream reopens after the document hid and showed again", () => {
    const { stream, ime } = armThenRelease();
    expect(armFrames(stream)).toHaveLength(1);

    setDocumentVisibility("hidden");
    act(() => {
      stream.emitStatus("reconnecting");
    });
    setDocumentVisibility("visible");
    act(() => {
      stream.emitStatus("open");
    });

    expect(document.activeElement).toBe(ime);
    expect(armFrames(stream)).toHaveLength(1);
    expect(claimCount()).toBe(0);
  });

  it("arms and claims Fit on a real press after the document hid and showed again", () => {
    const { stream, ime } = armThenRelease();
    setDocumentVisibility("hidden");
    setDocumentVisibility("visible");
    fireEvent.focus(ime);
    expect(armFrames(stream)).toHaveLength(1);

    // On the body, not the overlay, as in the window-blur case above.
    document.body.dispatchEvent(
      new PointerEvent("pointerdown", { bubbles: true }),
    );
    fireEvent.focus(ime);

    expect(armFrames(stream)).toHaveLength(2);
    expect(claimCount()).toBeGreaterThan(0);
  });

  it("arms when focus returns to the IME after a focusin on another element", () => {
    const { stream, ime } = armThenRelease();
    blurWindowWhileFocused(ime);
    const address = screen.getByRole("textbox", { name: "Browser address" });
    // `focusin` alone. The address handler would otherwise `focus()` itself
    // and focusout the IME, ending the record through the other listener.
    suppressNativeFocus(() => {
      address.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
    });
    expect(document.activeElement).toBe(ime);
    fireEvent.focus(ime);

    expect(armFrames(stream)).toHaveLength(2);
  });

  it("arms when the recorded IME loses focus and is focused again", () => {
    const { stream, ime } = armThenRelease();
    blurWindowWhileFocused(ime);
    fireEvent.focus(ime);
    expect(armFrames(stream)).toHaveLength(1);

    // jsdom's `blur()` focuses the document: `focusout` on the element, and
    // no `focusin`. Only the focusout listener can end the record.
    ime.blur();
    ime.focus();

    expect(armFrames(stream)).toHaveLength(2);
  });

  it("arms and claims Fit on the next real focus after a pointer ends the restore", () => {
    const { stream, ime } = armThenRelease();
    blurWindowWhileFocused(ime);
    // On the body, not the overlay: the tile's own pointer handler would arm
    // by itself and hide whether this press closed the restore window.
    // Blurring the IME here would end the record through `focusout` instead.
    document.body.dispatchEvent(
      new PointerEvent("pointerdown", { bubbles: true }),
    );
    fireEvent.focus(ime);

    expect(armFrames(stream)).toHaveLength(2);
    expect(claimCount()).toBeGreaterThan(0);
  });

  it("arms on the next real focus after a key ends the restore", () => {
    const { stream, ime } = armThenRelease();
    blurWindowWhileFocused(ime);
    // On the body, not the IME. A keydown there would arm through the unarmed
    // key path and hide whether this key closed the restore window.
    document.body.dispatchEvent(
      new KeyboardEvent("keydown", {
        bubbles: true,
        key: "a",
        code: "KeyA",
      }),
    );
    fireEvent.focus(ime);

    expect(armFrames(stream)).toHaveLength(2);
  });

  it("claims Fit for focus on the address field only once a person presses after the window blurred", () => {
    const { stream, ime } = armThenRelease();
    blurWindowWhileFocused(ime);
    const address = screen.getByRole("textbox", { name: "Browser address" });

    // `fireEvent.focus` is a `focusin`. The address handler also calls
    // `focus()` and `select()`; holding those back keeps the IME from being
    // focusout as a side effect of that handler.
    suppressNativeFocus(() => {
      fireEvent.focus(address);
    });
    expect(claimCount()).toBe(0);

    document.body.dispatchEvent(
      new PointerEvent("pointerdown", { bubbles: true }),
    );
    suppressNativeFocus(() => {
      fireEvent.focus(address);
    });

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

    blurWindowWhileFocused(overlay);
    focusSpy.mockRestore();
    reportViewport.mockClear();
    fireEvent.focus(overlay);

    expect(document.activeElement).toBe(overlay);
    expect(armFrames(stream)).toHaveLength(0);
    expect(claimCount()).toBe(0);
  });
});
