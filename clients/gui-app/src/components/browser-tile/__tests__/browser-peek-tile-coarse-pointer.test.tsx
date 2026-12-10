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
  FakeStreamClient,
  ScreencastLineStreamClient,
  PEEK_NODE,
  clearScreencastOwner,
  hostDirectoryEntryModule,
  hostStreamClientForModule,
  liveStream as fixtureLiveStream,
  streamAuthRevalidatorModule,
  tabHostIdModule,
  runnerOpenExternalLinkModule,
  type FakeStreamSession,
} from "@/components/browser-tile/__tests__/browser-peek-tile-stream-fixture";
import { BrowserPeekTile } from "@/components/browser-tile/browser-peek-tile";

const hookState = vi.hoisted(() => ({
  streamClient: null as FakeStreamClient | null,
  visible: true,
}));

vi.mock("@/hooks/runner/use-open-external-link-mutation", () =>
  runnerOpenExternalLinkModule(),
);

vi.mock("sonner", () => ({
  toast: { error: vi.fn(), success: vi.fn() },
}));

// The one fork this file exercises: a coarse pointer picks the compact chrome
// and the sheet-shaped dialog inside the single tile. Touch INPUT is not a
// fork - the controller translates a finger on any pointer grade, and
// `browser-peek-tile-touch.test.tsx` covers it.
vi.mock("@/hooks/ui/use-coarse-pointer", () => ({
  useCoarsePointer: () => true,
  isCoarsePointer: () => true,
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

function framesOfKind(
  stream: FakeStreamSession,
  kind: string,
): Array<Record<string, unknown>> {
  return stream.sentFrames.filter((frame) => frame.kind === kind);
}

function addressInput(): HTMLInputElement {
  return screen.getByRole("textbox", { name: "Browser address" });
}

function imeInput(): HTMLInputElement {
  return screen.getByRole("textbox", { name: "Browser IME input" });
}

function submitAddress(value: string): void {
  const input = addressInput();
  act(() => input.focus());
  expect(document.activeElement).toBe(input);
  fireEvent.change(input, { target: { value } });
  const form = input.closest("form");
  if (!(form instanceof HTMLFormElement))
    throw new Error("expected the address form");
  fireEvent.submit(form);
}

function emitAddressNavigation(stream: FakeStreamSession): void {
  act(() => {
    for (const loading of [true, false])
      stream.emit(
        {
          kind: "navState",
          hasBinaryPayload: false,
          url: "https://landed.example",
          canGoBack: false,
          canGoForward: false,
          loading,
        },
        null,
      );
  });
}

function emitTextFocusReadiness(
  stream: FakeStreamSession,
  supported: boolean,
): void {
  act(() => {
    stream.emit(
      { kind: "textFocusReady", hasBinaryPayload: false, supported },
      null,
    );
  });
}

function emitStarted(stream: FakeStreamSession): void {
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
}

function emitJpegFrame(
  stream: FakeStreamSession,
  sequence: number,
  bytes: Uint8Array,
): void {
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
        timestamp: 1,
      },
    },
    bytes,
  );
}

function loadScreencastImage(): HTMLImageElement {
  const image = screen.getByAltText<HTMLImageElement>("Browser screencast");
  vi.spyOn(image, "getBoundingClientRect").mockReturnValue(
    new DOMRect(0, 0, 800, 600),
  );
  fireEvent.load(image);
  return image;
}

function presentLiveFrame(
  stream: FakeStreamSession,
  sequence: number,
  bytes: Uint8Array,
): HTMLImageElement {
  act(() => {
    emitStarted(stream);
    emitJpegFrame(stream, sequence, bytes);
  });
  return loadScreencastImage();
}

describe("BrowserPeekTile on a coarse pointer", () => {
  beforeEach(() => {
    hookState.visible = true;
    hookState.streamClient = new FakeStreamClient(true);
  });

  afterEach(() => {
    cleanup();
    clearScreencastOwner();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it("nav bar reflects navState", () => {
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
          kind: "navState",
          hasBinaryPayload: false,
          url: "https://example.com/path",
          canGoBack: true,
          canGoForward: false,
          loading: false,
        },
        null,
      );
    });

    // The address field is editable on touch too, so the URL is its value.
    expect(
      screen.getByRole<HTMLInputElement>("textbox", { name: "Browser address" })
        .value,
    ).toBe("https://example.com/path");
    expect(
      screen.getByRole("button", { name: "Back" }).hasAttribute("disabled"),
    ).toBe(false);
    expect(
      screen.getByRole("button", { name: "Forward" }).hasAttribute("disabled"),
    ).toBe(true);

    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    // The nav action waits for the host to grant control.
    act(() => {
      stream.emit(
        { kind: "armed", hasBinaryPayload: false, armEpoch: 1 },
        null,
      );
    });
    expect(framesOfKind(stream, "goBack")).toHaveLength(1);
  });

  it("asks the soft keyboard for an Enter key on both of the page's key inputs", () => {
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

    expect(imeInput().getAttribute("enterkeyhint")).toBe("enter");
    expect(
      screen
        .getByRole("textbox", { name: "Browser IME input 2" })
        .getAttribute("enterkeyhint"),
    ).toBe("enter");
  });

  it.each([true, false])(
    "uses address Enter focus behavior for text-focus readiness=%s",
    (supported) => {
      hookState.streamClient = new ScreencastLineStreamClient(true, {
        major: 2,
        minor: 4,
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
      const stream = liveStream();
      emitTextFocusReadiness(stream, supported);
      submitAddress("https://landed.example");
      act(() => {
        stream.emit(
          { kind: "armed", hasBinaryPayload: false, armEpoch: 1 },
          null,
        );
      });
      expect(framesOfKind(stream, "navigate")).toHaveLength(1);
      expect(framesOfKind(stream, "navigate")[0]).toMatchObject({
        url: "https://landed.example",
      });
      emitAddressNavigation(stream);

      if (supported) {
        expect(document.activeElement).toBe(document.body);
        expect(document.activeElement).not.toBe(imeInput());
      } else {
        expect(document.activeElement).toBe(imeInput());
      }
    },
  );

  it("drops an address handoff queued before text-focus readiness", () => {
    hookState.streamClient = new ScreencastLineStreamClient(true, {
      major: 2,
      minor: 4,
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
    const stream = liveStream();
    submitAddress("https://landed.example");
    act(() => {
      stream.emit(
        { kind: "armed", hasBinaryPayload: false, armEpoch: 1 },
        null,
      );
    });
    expect(framesOfKind(stream, "navigate")).toHaveLength(1);
    emitTextFocusReadiness(stream, true);
    emitAddressNavigation(stream);
    // The landed page focuses its own field, with no tap behind it.
    act(() => {
      stream.emit(
        {
          kind: "textFocus",
          hasBinaryPayload: false,
          armEpoch: 1,
          documentRevision: 1,
          settledTapId: null,
          editable: true,
        },
        null,
      );
    });

    expect(document.activeElement).not.toBe(imeInput());
  });

  it.each([true, false])(
    "handles focus after dismissing a dialog with text focus supported=%s",
    async (supported) => {
      hookState.streamClient = new ScreencastLineStreamClient(true, {
        major: 2,
        minor: 4,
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
      const stream = liveStream();
      emitTextFocusReadiness(stream, supported);
      presentLiveFrame(stream, 7, new Uint8Array([1, 2, 3]));
      fireEvent.click(screen.getByRole("button", { name: "Reload" }));
      const arm = framesOfKind(stream, "arm").at(-1);
      expect(arm).toMatchObject({ armEpoch: 1 });
      act(() => {
        stream.emit(
          { kind: "armed", hasBinaryPayload: false, armEpoch: 1 },
          null,
        );
      });
      expect(framesOfKind(stream, "reload")).toHaveLength(1);
      const proxy = imeInput();
      if (supported) {
        const surface = screen.getByRole("button", {
          name: "Browser screencast controls",
        });
        fireEvent.pointerDown(surface, {
          pointerId: 5,
          pointerType: "touch",
          button: 0,
          buttons: 1,
          clientX: 200,
          clientY: 300,
        });
        fireEvent.pointerUp(surface, {
          pointerId: 5,
          pointerType: "touch",
          button: 0,
          buttons: 0,
          clientX: 200,
          clientY: 300,
        });
        const release = framesOfKind(stream, "pointer").at(-1);
        if (typeof release?.focusTapId !== "number")
          throw new Error("settled touch release did not carry its tap id");
        act(() => {
          stream.emit(
            {
              kind: "textFocus",
              hasBinaryPayload: false,
              armEpoch: 1,
              documentRevision: 1,
              settledTapId: release.focusTapId,
              editable: true,
            },
            null,
          );
        });
        expect(document.activeElement).toBe(proxy);
      }

      act(() => {
        stream.emit(
          {
            kind: "dialogOpened",
            hasBinaryPayload: false,
            generation: 1,
            type: "confirm",
            message: "Leave the page?",
            defaultValue: "",
          },
          null,
        );
      });

      await waitFor(() => {
        expect(
          screen.getByRole("dialog", { name: "Confirm" }).textContent,
        ).toContain("Leave the page?");
      });
      const refocusPage = vi.spyOn(proxy, "focus");
      vi.useFakeTimers();
      fireEvent.click(screen.getByRole("button", { name: "OK" }));
      expect(screen.queryByRole("dialog")).toBeNull();
      // The Sheet returns focus on a timer queued as it unmounts.
      await act(() => vi.advanceTimersByTimeAsync(0));

      const responses = framesOfKind(stream, "dialogResponse");
      expect(responses).toHaveLength(1);
      expect(responses[0]).toMatchObject({ generation: 1, accept: true });
      expect(refocusPage).toHaveBeenCalledTimes(supported ? 0 : 1);
      if (supported) expect(document.activeElement).toBe(document.body);
    },
  );
});
