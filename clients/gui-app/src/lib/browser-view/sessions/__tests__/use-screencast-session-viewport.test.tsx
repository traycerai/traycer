import { useState } from "react";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  BrowserScreencastClientFrame,
  BrowserScreencastServerFrame,
} from "@traycer/protocol/host/browser/contracts";
import type { HostStreamRpcRegistry } from "@traycer/protocol/host/registry";
import type { IHostStreamClient } from "@traycer-clients/shared/host-transport/host-stream-client";
import type {
  IStreamSession,
  StatusChangeHandler,
  StreamConnectionStatus,
  StreamContinuity,
  StreamFrameEnvelope,
} from "@traycer-clients/shared/host-transport/i-stream-session";
import { useScreencastSession } from "@/lib/browser-view/sessions/use-screencast-session";
import { epicScope } from "@/lib/browser-view/sessions/__tests__/browser-session-test-kit";

// `use-screencast-session.ts`'s `hostIsMac` derivation reads these two hooks
// directly; the real `useHostDirectoryEntry` reaches `useHostDirectory()`,
// which throws outside a `HostRuntimeProvider` this harness never mounts.
// Mocked to the same "platform unknown" shape `browser-peek-tile-shortcuts`
// pins for the same reason - `hostId` on the entry only, no `kind`, and no
// registered hosts - so `hostIsMac` resolves to `null` and none of this
// suite's viewport-frame assertions are affected.
vi.mock("@/hooks/host/use-host-directory-entry", () => ({
  useHostDirectoryEntry: () => ({ hostId: "host-1" }),
}));
vi.mock("@/hooks/auth/use-registered-hosts-query", () => ({
  useRegisteredHosts: () => ({ data: null }),
}));

/**
 * A fake `browser.screencast` client with the REAL transport's send contract:
 * `WsStreamSession.sendClientFrame` silently drops every frame whose phase is
 * not `subscribed`, so this session records one only while it is open. A
 * fixture that recorded regardless is what let a viewport bridge that only ever
 * wrote into the pre-subscribe window pass its test and state nothing in the
 * field.
 */
function createScreencastClientHarness(id: string): {
  readonly client: IHostStreamClient<HostStreamRpcRegistry>;
  readonly sentClientFrames: StreamFrameEnvelope[];
  readonly setStatus: (status: StreamConnectionStatus) => void;
  readonly setContinuityStatus: (
    status: StreamConnectionStatus,
    continuity: StreamContinuity,
  ) => void;
  readonly emitServerFrame: (frame: BrowserScreencastServerFrame) => void;
} {
  const sentClientFrames: StreamFrameEnvelope[] = [];
  let status: StreamConnectionStatus = "connecting";
  let statusHandler: StatusChangeHandler | null = null;
  let serverFrameHandler:
    | ((
        envelope: StreamFrameEnvelope,
        binaryPayload: Uint8Array | null,
      ) => void)
    | null = null;
  const session: IStreamSession = {
    sendClientFrame(envelope) {
      if (status !== "open") return;
      sentClientFrames.push(envelope);
    },
    onServerFrame(handler) {
      serverFrameHandler = handler;
    },
    onStatusChange(handler) {
      statusHandler = handler;
      handler(status, null, null, null);
    },
    getNegotiatedSchemaVersion: () => null,
    hasSentOpenRequest(): boolean {
      return false;
    },
    requestReconnect() {},
    close() {},
  };
  const client: IHostStreamClient<HostStreamRpcRegistry> = {
    subscribe() {
      return session;
    },
    // These three are one seam, and the doubles must answer all three: the
    // browser wrappers open through `subscribeWithParamsProvider` (the open
    // request is shaped for the negotiated major) and through
    // `subscribeAtVersion` for the `independent` scope, which pins `@2`. A
    // double that answers only `subscribe` sends this test down a path
    // production never takes.
    subscribeWithParamsProvider(method, paramsProvider) {
      return this.subscribe(method, paramsProvider(null));
    },
    subscribeAtVersion(method, _schemaVersion, params) {
      return this.subscribe(method, params);
    },
    close() {},
    isClosed: () => false,
    isReady: () => true,
    notifyBearerRotated() {},
    notifyCloudVerdictChanged() {},
    reconnectAll() {},
    getMethodSupport: () => "unknown",
    subscribeMethodSupport: () => () => {},
    getMethodSchemaVersion: () => null,
    subscribeAvailabilityRecovered: () => () => {},
    getClosedReason: () => null,
    onClosed: () => () => {},
    instanceId: `use-screencast-session-viewport-test-client-${id}`,
  };
  return {
    client,
    sentClientFrames,
    setStatus: (next) => {
      status = next;
      statusHandler?.(next, null, null, null);
    },
    setContinuityStatus: (next, continuity) => {
      status = next;
      statusHandler?.(next, null, null, continuity);
    },
    emitServerFrame: (frame) => {
      serverFrameHandler?.({ ...frame }, null);
    },
  };
}

function viewportFrames(
  frames: readonly StreamFrameEnvelope[],
): readonly BrowserScreencastClientFrame[] {
  return frames.filter(
    (frame): frame is BrowserScreencastClientFrame & { kind: "viewport" } =>
      frame.kind === "viewport",
  );
}

/**
 * Mounts the hook with a real DOM tile: `viewportRef`'s element is stubbed to
 * report a nonzero `clientWidth`/`clientHeight` (jsdom has no layout, so both
 * default to 0) via a callback ref that runs at commit - before any passive
 * effect, including the viewport bridge's - so the bridge's first-measurement
 * check sees real dimensions on the very first render.
 */
function Harness(props: {
  readonly client: IHostStreamClient<HostStreamRpcRegistry>;
}): React.JSX.Element {
  const session = useScreencastSession({
    client: props.client,
    scope: epicScope("epic-1"),
    hostId: "host-1",
    sessionId: "session-1",
    tabId: "tab-1",
    visible: true,
    onRequestNewTab: null,
    onRequestCloseTab: null,
    captureDormantSnapshot: () => {},
    onStreamStarted: () => {},
    onStreamStopped: () => {},
  });
  // Destructured to locals before any JSX use: `react-hooks/refs` rejects a
  // `session.refs.x` member expression as a `ref=` prop (reading a ref during
  // render), and `react-hooks/immutability` rejects writing `.current` through
  // one. Same idiom as the `browser-peek-tile-*` fixtures.
  const {
    tileRef,
    viewportRef,
    videoRef,
    imageRef,
    overlayButtonRef,
    imeInputRef,
  } = session.refs;
  return (
    <div ref={tileRef}>
      <span data-testid="lifecycle">{session.lifecycle}</span>
      <div
        ref={(el) => {
          viewportRef.current = el;
          if (el !== null) {
            Object.defineProperty(el, "clientWidth", {
              configurable: true,
              value: 1272,
            });
            Object.defineProperty(el, "clientHeight", {
              configurable: true,
              value: 800,
            });
          }
        }}
      >
        {/* eslint-disable-next-line jsx-a11y/media-has-caption -- the video plane's paint surface, not media content. */}
        <video ref={videoRef} />
        <img ref={imageRef} alt="surface" />
        <button
          ref={overlayButtonRef}
          type="button"
          data-testid="overlay"
          {...session.overlayHandlers}
        />
        <input
          ref={imeInputRef}
          data-testid="ime-input"
          {...session.imeHandlers}
        />
      </div>
    </div>
  );
}

const MEASURED_VIEWPORT_FRAME = {
  kind: "viewport",
  hasBinaryPayload: false,
  width: 1272,
  height: 800,
  get dpr() {
    return window.devicePixelRatio;
  },
} as const;

describe("useScreencastSession viewport bridge", () => {
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it("states the measured viewport as soon as the stream opens", () => {
    vi.useFakeTimers();
    const harnessA = createScreencastClientHarness("a");

    act(() => {
      render(<Harness client={harnessA.client} />);
    });

    // The bridge measures in the same tick as the subscribe, when the real
    // transport is still dialing and drops everything it is handed.
    expect(viewportFrames(harnessA.sentClientFrames)).toHaveLength(0);

    act(() => {
      harnessA.setStatus("open");
    });

    // No `vi.advanceTimersByTime` call: the first measurement is not resize
    // churn, so it must not wait out VIEWPORT_DEBOUNCE_MS (200ms) on top of the
    // handshake it already waited for.
    expect(viewportFrames(harnessA.sentClientFrames)).toEqual([
      { ...MEASURED_VIEWPORT_FRAME },
    ]);
  });

  it("releases forwarded keys on window blur and document key-up after focus leaves", () => {
    vi.useFakeTimers();
    const harness = createScreencastClientHarness("owed-releases");
    const view = render(<Harness client={harness.client} />);
    const input = view.getByTestId("ime-input");

    act(() => {
      harness.setStatus("open");
    });
    act(() => {
      fireEvent.focus(input);
    });
    expect(harness.sentClientFrames).toContainEqual(
      expect.objectContaining({ kind: "arm", armEpoch: 1 }),
    );
    act(() => {
      harness.emitServerFrame({
        kind: "armed",
        hasBinaryPayload: false,
        armEpoch: 1,
      });
    });

    act(() => {
      fireEvent.keyDown(input, {
        code: "KeyA",
        key: "a",
        ctrlKey: true,
      });
      fireEvent.blur(input, { relatedTarget: document.body });
      fireEvent.keyUp(document.body, {
        code: "KeyA",
        key: "a",
        ctrlKey: true,
      });
    });
    act(() => {
      fireEvent.keyDown(input, {
        code: "KeyB",
        key: "b",
        ctrlKey: true,
      });
      fireEvent.keyUp(input, {
        code: "KeyB",
        key: "b",
        ctrlKey: true,
      });
    });
    act(() => {
      fireEvent.keyDown(input, {
        code: "KeyC",
        key: "c",
        ctrlKey: true,
      });
      fireEvent.blur(window);
    });
    act(() => {
      fireEvent.keyDown(input, { code: "KeyV", key: "v" });
      fireEvent(
        input,
        new InputEvent("input", {
          bubbles: true,
          inputType: "insertText",
          data: "v",
        }),
      );
      fireEvent.keyDown(input, {
        code: "KeyV",
        key: "v",
        ctrlKey: true,
        repeat: true,
      });
      fireEvent.keyUp(input, {
        code: "KeyV",
        key: "v",
        ctrlKey: true,
      });
    });

    expect(
      harness.sentClientFrames.filter(
        (frame) =>
          frame.kind === "keyboard" &&
          frame.type === "keyUp" &&
          (frame.code === "KeyA" ||
            frame.code === "KeyB" ||
            frame.code === "KeyC" ||
            frame.code === "KeyV"),
      ),
    ).toMatchObject([
      { type: "keyUp", code: "KeyA" },
      { type: "keyUp", code: "KeyB" },
      { type: "keyUp", code: "KeyC" },
      { type: "keyUp", code: "KeyV" },
    ]);
  });

  it("releases a key forwarded before the armed render commits", () => {
    vi.useFakeTimers();
    const harness = createScreencastClientHarness("release-before-arm-effect");
    const view = render(<Harness client={harness.client} />);
    const input = view.getByTestId("ime-input");

    act(() => {
      harness.setStatus("open");
    });
    act(() => {
      fireEvent.focus(input);
    });
    // One batch: the grant, a forwarded key and its release outside the
    // tab's input all run before the armed render's effects.
    act(() => {
      harness.emitServerFrame({
        kind: "armed",
        hasBinaryPayload: false,
        armEpoch: 1,
      });
      fireEvent.keyDown(input, { code: "Enter", key: "Enter" });
      fireEvent.keyUp(document.body, { code: "Enter", key: "Enter" });
      fireEvent.keyDown(input, { code: "Tab", key: "Tab" });
      fireEvent.blur(window);
    });

    expect(
      harness.sentClientFrames.filter(
        (frame) => frame.kind === "keyboard" && frame.type === "keyUp",
      ),
    ).toMatchObject([
      { type: "keyUp", code: "Enter" },
      { type: "keyUp", code: "Tab" },
    ]);
  });

  it("restates the measured viewport when the same stream reconnects", () => {
    vi.useFakeTimers();
    const harnessA = createScreencastClientHarness("a");

    act(() => {
      render(<Harness client={harnessA.client} />);
    });
    act(() => {
      harnessA.setStatus("open");
    });
    // A reconnect never re-runs the subscription effect - the host, however,
    // has re-attached the tab on default metrics.
    act(() => {
      harnessA.setStatus("reconnecting");
    });
    act(() => {
      harnessA.setStatus("open");
    });

    expect(viewportFrames(harnessA.sentClientFrames)).toEqual([
      { ...MEASURED_VIEWPORT_FRAME },
      { ...MEASURED_VIEWPORT_FRAME },
    ]);
  });

  it("restates the last measured viewport on a re-subscribe with no resize in between", () => {
    vi.useFakeTimers();
    const harnessA = createScreencastClientHarness("a");
    const harnessB = createScreencastClientHarness("b");

    function Root(): React.JSX.Element {
      const [client, setClient] = useState(harnessA.client);
      return (
        <div>
          <button
            type="button"
            data-testid="swap"
            onClick={() => setClient(harnessB.client)}
          />
          <Harness client={client} />
        </div>
      );
    }

    const view = render(<Root />);
    act(() => {
      harnessA.setStatus("open");
    });
    expect(viewportFrames(harnessA.sentClientFrames)).toHaveLength(1);
    expect(viewportFrames(harnessB.sentClientFrames)).toHaveLength(0);

    // Force the subscription effect to re-run by swapping `client` - a
    // re-subscribe, tile already mounted and measured, no resize in between.
    act(() => {
      view.getByTestId("swap").click();
    });
    act(() => {
      harnessB.setStatus("open");
    });

    // The fix: the new stream still gets the tile's real geometry, not the
    // host's default metrics.
    expect(viewportFrames(harnessB.sentClientFrames)).toEqual([
      { ...MEASURED_VIEWPORT_FRAME },
    ]);
  });

  describe("while the host holds the stream", () => {
    function mountOpen() {
      vi.useFakeTimers();
      const harnessA = createScreencastClientHarness("a");
      const view = render(<Harness client={harnessA.client} />);
      act(() => {
        harnessA.setStatus("open");
      });
      const lifecycle = (): string | null =>
        view.container.querySelector("[data-testid=lifecycle]")?.textContent ??
        null;
      return { harnessA, lifecycle };
    }

    it("reads stale while held, restores the prior lifecycle on a continued open without a frame, and restates no geometry", () => {
      const { harnessA, lifecycle } = mountOpen();
      const live = lifecycle();
      expect(live).not.toBe("stale");
      expect(viewportFrames(harnessA.sentClientFrames)).toHaveLength(1);

      act(() => {
        harnessA.setContinuityStatus("reconnecting", "held");
      });
      expect(lifecycle()).toBe("stale");

      act(() => {
        harnessA.setContinuityStatus("open", "continued");
      });
      expect(lifecycle()).toBe(live);
      expect(viewportFrames(harnessA.sentClientFrames)).toHaveLength(1);
    });

    it("starts a new cycle once the hold ends: stale until the next open, which restates the geometry", () => {
      const { harnessA, lifecycle } = mountOpen();

      act(() => {
        harnessA.setContinuityStatus("reconnecting", "held");
      });
      act(() => {
        harnessA.setContinuityStatus("reconnecting", null);
      });
      act(() => {
        harnessA.setContinuityStatus("open", null);
      });

      expect(viewportFrames(harnessA.sentClientFrames)).toEqual([
        { ...MEASURED_VIEWPORT_FRAME },
        { ...MEASURED_VIEWPORT_FRAME },
      ]);
      expect(lifecycle()).not.toBe("stale");
    });
  });
});

describe("useScreencastSession wheel", () => {
  afterEach(() => {
    cleanup();
  });

  // A wheel over a tile that holds no arm is input like any other: it reaches
  // the controller, which asks the host for control.
  it("hands a wheel over a tile without control to the controller, which arms", () => {
    const harness = createScreencastClientHarness("unarmed-wheel");
    const view = render(<Harness client={harness.client} />);
    act(() => {
      harness.setStatus("open");
    });

    act(() => {
      fireEvent.wheel(view.getByTestId("overlay"), {
        deltaY: 40,
        clientX: 200,
        clientY: 300,
      });
    });

    expect(
      harness.sentClientFrames.filter(
        (frame) => frame.kind === "arm" || frame.kind === "preArm",
      ),
    ).toEqual([{ kind: "arm", hasBinaryPayload: false, armEpoch: 1 }]);
  });
});
