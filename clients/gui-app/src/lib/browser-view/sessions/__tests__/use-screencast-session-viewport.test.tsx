import { useState } from "react";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { toast } from "sonner";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  BrowserScreencastClientFrame,
  BrowserScreencastServerFrame,
} from "@traycer/protocol/host/browser/contracts";
import type { HostStreamRpcRegistry } from "@traycer/protocol/host/registry";
import type { SchemaVersion } from "@traycer/protocol/framework/index";
import type { IHostStreamClient } from "@traycer-clients/shared/host-transport/host-stream-client";
import type {
  IStreamSession,
  StatusChangeHandler,
  StreamConnectionStatus,
  StreamContinuity,
  StreamFrameEnvelope,
} from "@traycer-clients/shared/host-transport/i-stream-session";
import { useScreencastSession } from "@/lib/browser-view/sessions/use-screencast-session";
import { __setBrowserDocumentHiddenForTests } from "@/lib/dom/document-visibility";
import { epicScope } from "@/lib/browser-view/sessions/__tests__/browser-session-test-kit";

const openingPhone = vi.hoisted(() => ({ active: false }));
vi.mock("@/components/epic-canvas/renderers/browser-sessions-context", () => ({
  useMaybeBrowserSessionsContext: () =>
    openingPhone.active ? { viewports: { "tab-1": { touch: true } } } : null,
}));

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
interface ScreencastClientHarness {
  readonly client: IHostStreamClient<HostStreamRpcRegistry>;
  readonly sentClientFrames: StreamFrameEnvelope[];
  readonly setStatus: (status: StreamConnectionStatus) => void;
  readonly setContinuityStatus: (
    status: StreamConnectionStatus,
    continuity: StreamContinuity,
  ) => void;
  readonly emitServerFrame: (frame: BrowserScreencastServerFrame) => void;
  readonly emitJpegFrame: (sequence: number) => void;
}

function createScreencastClientHarness(
  id: string,
  schemaVersion: SchemaVersion | null,
): ScreencastClientHarness {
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
    getNegotiatedSchemaVersion: () => schemaVersion,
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
    emitJpegFrame: (sequence) => {
      serverFrameHandler?.({ ...jpegFrame(sequence) }, new Uint8Array([1]));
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

function Harness(props: {
  readonly client: IHostStreamClient<HostStreamRpcRegistry>;
}): React.JSX.Element {
  const session = useScreencastSession({
    captureArea: { width: 1272, height: 800 },
    client: props.client,
    scope: epicScope("epic-1"),
    hostId: "host-1",
    sessionId: "session-1",
    tabId: "tab-1",
    viewerId: "viewer-1",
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
      <div ref={viewportRef}>
        {/* eslint-disable-next-line jsx-a11y/media-has-caption -- the video plane's paint surface, not media content. */}
        <video ref={videoRef} />
        <img
          ref={imageRef}
          alt="surface"
          src={session.image?.src}
          onLoad={() => {
            if (session.image !== null) session.notePresented(session.image);
          }}
        />
        <button
          ref={overlayButtonRef}
          type="button"
          data-testid="overlay"
          {...session.overlayHandlers}
        />
        <textarea
          ref={imeInputRef}
          data-testid="ime-input"
          {...session.imeHandlers}
        />
        {(["cut", "copy"] as const).map((action) => (
          <button
            key={action}
            type="button"
            data-testid={action}
            onClick={() => session.chooseTouchMenuAction(action)}
          />
        ))}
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

  it.each(["async", "construction", "continued"] as const)(
    "focused opening arm sends a fresh JPEG contact in order (%s)",
    (phase) => {
      openingPhone.active = true;
      const initialMedia = window.matchMedia.bind(window);
      const media = vi
        .spyOn(window, "matchMedia")
        .mockImplementation((query) => ({
          ...initialMedia(query),
          matches: query === "(pointer: coarse)",
        }));
      try {
        const harness = createScreencastClientHarness("focused", {
          major: 2,
          minor: 9,
        });
        const initial =
          phase === "construction"
            ? createScreencastClientHarness("before", { major: 2, minor: 9 })
            : harness;
        const view = render(<Harness client={initial.client} />);
        const video = view.container.querySelector("video");
        if (!video) throw Error("no viewport");
        video.tabIndex = -1;
        act(() => video.focus());
        expect(document.activeElement).toBe(video);
        // A client already open at subscription synchronously reports its
        // status during construction, before the stream ref is published.
        act(() => harness.setStatus("open"));
        if (phase === "construction")
          view.rerender(<Harness client={harness.client} />);
        const sent = harness.sentClientFrames;
        const arms = sent.filter((f) => f.kind === "arm");
        expect(arms).toHaveLength(1);
        const epoch = arms[0]?.armEpoch;
        if (typeof epoch !== "number") throw Error("no opening epoch");
        if (phase === "continued") {
          act(() => harness.setContinuityStatus("reconnecting", "held"));
          act(() => harness.setContinuityStatus("open", "continued"));
        }
        act(() => {
          harness.emitServerFrame({
            kind: "started",
            hasBinaryPayload: false,
            frameWidth: 1272,
            frameHeight: 800,
            deviceScaleFactor: 1,
          });
          harness.emitJpegFrame(7);
        });
        const surface = view.getByAltText("surface");
        surface.getBoundingClientRect = () => new DOMRect(0, 0, 1272, 800);
        fireEvent.load(surface);
        const overlay = view.getByTestId("overlay");
        const point = {
          pointerId: 9,
          pointerType: "touch",
          isPrimary: true,
          clientX: 200,
          clientY: 300,
          button: 0,
        };
        const pointers = () => sent.filter((f) => f.kind === "pointer");
        const down = {
          type: "touchStart",
          armEpoch: epoch,
          seq: 0,
          castSequence: 7,
        };
        const up = {
          type: "touchEnd",
          armEpoch: epoch,
          seq: 1,
          castSequence: 7,
        };
        fireEvent.pointerDown(overlay, { ...point, buttons: 1 });
        expect(pointers()).toMatchObject(phase === "continued" ? [] : [down]);
        fireEvent.pointerUp(overlay, { ...point, buttons: 0 });
        expect(pointers()).toMatchObject(
          phase === "continued" ? [] : [down, up],
        );
        act(() =>
          harness.emitServerFrame({
            kind: "armed",
            hasBinaryPayload: false,
            armEpoch: epoch,
          }),
        );
        expect(pointers()).toMatchObject([down, up]);
        expect(sent.filter((f) => f.kind === "arm")).toEqual(arms);
      } finally {
        media.mockRestore();
        openingPhone.active = false;
      }
    },
  );

  it("states the measured viewport as soon as the stream opens", () => {
    vi.useFakeTimers();
    const harnessA = createScreencastClientHarness("a", null);

    act(() => {
      render(<Harness client={harnessA.client} />);
    });

    // The bridge measures in the same tick as the subscribe, when the real
    // transport is still dialing and drops everything it is handed.
    expect(viewportFrames(harnessA.sentClientFrames)).toHaveLength(0);

    act(() => {
      harnessA.setStatus("open");
    });

    // The first measurement is available as soon as the handshake completes.
    expect(viewportFrames(harnessA.sentClientFrames)).toEqual([
      { ...MEASURED_VIEWPORT_FRAME },
    ]);
  });

  it("releases forwarded keys on window blur and document key-up after focus leaves", () => {
    vi.useFakeTimers();
    const harness = createScreencastClientHarness("owed-releases", null);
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
    const harness = createScreencastClientHarness(
      "release-before-arm-effect",
      null,
    );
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
    const harnessA = createScreencastClientHarness("a", null);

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
    const harnessA = createScreencastClientHarness("a", null);
    const harnessB = createScreencastClientHarness("b", null);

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
      const harnessA = createScreencastClientHarness("a", null);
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
    const harness = createScreencastClientHarness("unarmed-wheel", null);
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

function jpegFrame(sequence: number): BrowserScreencastServerFrame {
  return {
    kind: "frame",
    hasBinaryPayload: true,
    sequence,
    metadata: {
      offsetTop: 0,
      pageScaleFactor: 1,
      deviceWidth: 1272,
      deviceHeight: 800,
      scrollOffsetX: 0,
      scrollOffsetY: 0,
      timestamp: 1,
    },
  };
}

describe("useScreencastSession composition retirement", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  const writeMarked = (
    proxy: HTMLInputElement | HTMLTextAreaElement,
    text: string,
  ): void => {
    proxy.value = text;
    fireEvent(
      proxy,
      new InputEvent("input", {
        bubbles: true,
        inputType: "insertCompositionText",
        data: text,
        isComposing: true,
      }),
    );
  };

  it.each([2, 3])(
    "gates host composition frames on negotiated minor %i",
    (minor) => {
      const harness = createScreencastClientHarness("composition-retirement", {
        major: 2,
        minor,
      });
      const view = render(<Harness client={harness.client} />);
      const input = view.getByTestId("ime-input");
      if (!(input instanceof HTMLTextAreaElement))
        throw new Error("missing IME textarea");
      if (minor === 2) vi.spyOn(console, "warn").mockImplementation(() => {});
      act(() => {
        harness.setStatus("open");
        input.focus();
        harness.emitServerFrame({
          kind: "armed",
          hasBinaryPayload: false,
          armEpoch: 1,
        });
        harness.emitServerFrame({
          kind: "started",
          hasBinaryPayload: false,
          frameWidth: 1272,
          frameHeight: 800,
          deviceScaleFactor: 1,
        });
        harness.emitJpegFrame(7);
      });
      const surface = view.getByAltText("surface");
      surface.getBoundingClientRect = () => new DOMRect(0, 0, 1272, 800);
      fireEvent.load(surface);
      act(() =>
        harness.emitServerFrame({
          kind: "compositionCapability",
          hasBinaryPayload: false,
          supported: true,
          target: {
            targetToken: "editable-original",
            aim: { kind: "jpeg", castSequence: 7 },
          },
        }),
      );
      const report = {
        kind: "compositionEnded",
        hasBinaryPayload: false,
        armEpoch: 1,
        compositionId: 1,
        targetToken: "editable-original",
      } as const;
      fireEvent.compositionStart(input);
      writeMarked(input, "c");
      act(() => {
        harness.emitServerFrame({ ...report, armEpoch: 2 });
        harness.emitServerFrame({ ...report, compositionId: 2 });
        harness.emitServerFrame({ ...report, targetToken: "other-editable" });
      });
      writeMarked(input, "ca");
      writeMarked(input, "");
      expect(document.activeElement).toBe(input);
      writeMarked(input, "cat");
      act(() => harness.emitServerFrame(report));
      const nextInput = input;
      expect(document.activeElement).toBe(nextInput);
      const overlay = view.getByTestId("overlay");
      const point = {
        pointerId: 1,
        pointerType: "touch",
        clientX: 200,
        clientY: 300,
        button: 0,
        isPrimary: true,
      };
      fireEvent.pointerDown(overlay, { ...point, buttons: 1 });
      fireEvent.pointerUp(overlay, { ...point, buttons: 0 });
      fireEvent.compositionEnd(input, { data: "cat" });
      fireEvent.compositionStart(nextInput);
      writeMarked(nextInput, "cat");
      act(() => harness.emitServerFrame(report));
      expect(document.activeElement).toBe(nextInput);
      fireEvent.compositionEnd(nextInput, { data: "cat" });

      const inputFrames = harness.sentClientFrames.filter(
        (frame) =>
          frame.kind === "composition" ||
          frame.kind === "insertText" ||
          frame.kind === "pointer",
      );
      if (minor === 2) {
        expect(inputFrames).toMatchObject([
          { kind: "insertText", text: "cat" },
          { kind: "pointer", type: "down", castSequence: 7 },
          { kind: "pointer", type: "up", castSequence: 7 },
          { kind: "insertText", text: "cat" },
        ]);
      } else {
        expect(inputFrames).toMatchObject([
          {
            kind: "composition",
            compositionId: 1,
            operation: { kind: "update", text: "c" },
          },
          {
            kind: "composition",
            compositionId: 1,
            operation: { kind: "update", text: "ca" },
          },
          {
            kind: "composition",
            compositionId: 1,
            operation: { kind: "update", text: "" },
          },
          {
            kind: "composition",
            compositionId: 1,
            operation: { kind: "update", text: "cat" },
          },
          { kind: "pointer", type: "down", castSequence: 7 },
          { kind: "pointer", type: "up", castSequence: 7 },
          {
            kind: "composition",
            compositionId: 2,
            operation: { kind: "update", text: "cat" },
          },
          {
            kind: "composition",
            compositionId: 2,
            operation: { kind: "commit", text: "cat" },
          },
        ]);
      }
    },
  );

  it.each(["IME", "outside"] as const)(
    "retires a revoked word without taking control when focus is %s",
    (focus) => {
      const harness = createScreencastClientHarness("composition-revoked", {
        major: 2,
        minor: 3,
      });
      const view = render(<Harness client={harness.client} />);
      const input = view.getByTestId("ime-input");
      if (!(input instanceof HTMLTextAreaElement))
        throw new Error("missing IME textarea");

      act(() => {
        harness.setStatus("open");
        input.focus();
        harness.emitServerFrame({
          kind: "armed",
          hasBinaryPayload: false,
          armEpoch: 1,
        });
        harness.emitServerFrame({
          kind: "compositionCapability",
          hasBinaryPayload: false,
          supported: true,
          target: {
            targetToken: "editable-original",
            aim: { kind: "jpeg", castSequence: 7 },
          },
        });
      });
      fireEvent.compositionStart(input);
      writeMarked(input, "cat");
      if (focus === "outside") act(() => input.blur());

      const revoked = {
        kind: "revoked",
        hasBinaryPayload: false,
        cause: "stolen",
        armEpoch: 1,
      } as const;
      const previousFrames = harness.sentClientFrames.length;
      act(() => harness.emitServerFrame(revoked));

      expect(document.activeElement).toBe(
        focus === "IME" ? input : document.body,
      );
      expect(harness.sentClientFrames.slice(previousFrames)).toEqual([]);

      act(() => {
        input.blur();
        input.focus();
        harness.emitServerFrame({
          kind: "armed",
          hasBinaryPayload: false,
          armEpoch: 2,
        });
      });
      fireEvent.compositionStart(input);
      writeMarked(input, "cat");
      act(() => harness.emitServerFrame(revoked));
      fireEvent.compositionEnd(input, { data: "cat" });

      expect(document.activeElement).toBe(input);
      expect(
        harness.sentClientFrames.filter((frame) => frame.kind === "arm"),
      ).toEqual([
        { kind: "arm", hasBinaryPayload: false, armEpoch: 1 },
        { kind: "arm", hasBinaryPayload: false, armEpoch: 2 },
      ]);
      expect(
        harness.sentClientFrames.filter(
          (frame) =>
            frame.kind === "composition" || frame.kind === "insertText",
        ),
      ).toMatchObject([
        {
          kind: "composition",
          armEpoch: 1,
          compositionId: 1,
          operation: { kind: "update", text: "cat" },
        },
        {
          kind: "composition",
          armEpoch: 2,
          compositionId: 2,
          operation: { kind: "update", text: "cat" },
        },
        {
          kind: "composition",
          armEpoch: 2,
          compositionId: 2,
          operation: { kind: "commit", text: "cat" },
        },
      ]);
    },
  );
});

describe("useScreencastSession input the browser abandons", () => {
  afterEach(() => {
    cleanup();
    __setBrowserDocumentHiddenForTests(false);
  });

  function openTile(): {
    readonly harness: ScreencastClientHarness;
    readonly input: HTMLElement;
    readonly overlay: HTMLElement;
    readonly grant: () => void;
  } {
    const harness = createScreencastClientHarness("abandoned", {
      major: 2,
      minor: 2,
    });
    const view = render(<Harness client={harness.client} />);
    act(() => harness.setStatus("open"));
    const input = view.getByTestId("ime-input");
    act(() => input.focus());
    return {
      harness,
      input,
      overlay: view.getByTestId("overlay"),
      grant: () =>
        act(() =>
          harness.emitServerFrame({
            kind: "armed",
            hasBinaryPayload: false,
            armEpoch: 1,
          }),
        ),
    };
  }

  // Android's app switch only hides the document: the input keeps focus.
  const LEAVES = [
    ["the document hides", () => __setBrowserDocumentHiddenForTests(true)],
    [
      "the window blurs",
      () => {
        fireEvent.blur(window);
      },
    ],
  ] as const;

  it.each(LEAVES)(
    "drops a key typed on video and acks every JPEG frame when %s",
    (_leave, leave) => {
      const { harness, input, grant } = openTile();
      grant();
      act(() => {
        harness.emitServerFrame({
          kind: "captureMode",
          hasBinaryPayload: false,
          mode: "video",
        });
        fireEvent.keyDown(input, { code: "KeyA", key: "a" });
        harness.emitServerFrame({
          kind: "captureMode",
          hasBinaryPayload: false,
          mode: "jpeg",
        });
        harness.emitServerFrame(jpegFrame(1));
        harness.emitServerFrame(jpegFrame(2));
      });

      act(() => leave());
      expect(document.activeElement).toBe(input);
      const acked = (): readonly unknown[] =>
        harness.sentClientFrames.flatMap((frame) =>
          frame.kind === "ack" ? [frame.sequence] : [],
        );
      expect(acked()).toEqual([1, 2]);
      act(() => harness.emitServerFrame(jpegFrame(3)));
      expect(acked()).toEqual([1, 2, 3]);
      // Nor does the first key after the person returns send it.
      act(() => {
        fireEvent.keyDown(input, { code: "Enter", key: "Enter" });
      });
      expect(
        harness.sentClientFrames.filter((frame) => frame.kind === "keyboard"),
      ).toMatchObject([{ type: "rawKeyDown", code: "Enter" }]);
    },
  );

  function commitA(input: HTMLElement): void {
    fireEvent(
      input,
      new InputEvent("input", {
        bubbles: true,
        inputType: "insertText",
        data: "A",
      }),
    );
  }

  /** Releases of keys held since before the dropped one, which say nothing of it. */
  function releaseOthers(input: HTMLElement, code: string): void {
    fireEvent.keyUp(input, { code: "ShiftLeft", key: "Shift" });
    fireEvent.keyUp(input, { code, key: "b" });
  }

  it.each([
    [
      "it has sent its text",
      "KeyA",
      (input: HTMLElement) => {
        releaseOthers(input, "KeyB");
        commitA(input);
      },
      ["absent", null],
    ],
    [
      "it has sent its text, with no code",
      "",
      (input: HTMLElement) => {
        releaseOthers(input, "");
        commitA(input);
      },
      ["absent", null],
    ],
    [
      "its release",
      "KeyA",
      (input: HTMLElement) => {
        fireEvent.keyUp(input, { code: "KeyA", key: "a" });
      },
      [null],
    ],
    [
      "its release, with no code and its case changed since",
      "",
      (input: HTMLElement) => {
        fireEvent.keyUp(input, { code: "", key: "a" });
      },
      [null],
    ],
    [
      // A soft keyboard's key: its text comes as input alone.
      "the next keystroke",
      "KeyA",
      (input: HTMLElement) => {
        fireEvent.keyDown(input, { keyCode: 229, key: "Unidentified" });
      },
      [null],
    ],
  ] as const)(
    "sends a dropped key's late text as typed where the key was, until %s",
    (_until, code, end, expected) => {
      const { harness, input, grant } = openTile();
      grant();
      act(() => {
        harness.emitServerFrame({
          kind: "captureMode",
          hasBinaryPayload: false,
          mode: "video",
        });
        fireEvent.keyDown(input, { code, key: "A", shiftKey: true });
        harness.emitServerFrame({
          kind: "captureMode",
          hasBinaryPayload: false,
          mode: "jpeg",
        });
        __setBrowserDocumentHiddenForTests(true);
        end(input);
        commitA(input);
      });

      const stamps = harness.sentClientFrames.flatMap((frame) =>
        frame.kind === "insertText"
          ? ["castSequence" in frame ? frame.castSequence : "absent"]
          : [],
      );
      expect(stamps).toEqual(expected);
    },
  );

  it("releases a key the page was told is down when the document hides", () => {
    const { harness, input, grant } = openTile();
    grant();
    act(() => {
      fireEvent.keyDown(input, { code: "ArrowDown", key: "ArrowDown" });
      __setBrowserDocumentHiddenForTests(true);
    });

    expect(
      harness.sentClientFrames.filter((frame) => frame.kind === "keyboard"),
    ).toMatchObject([
      { type: "rawKeyDown", code: "ArrowDown" },
      { type: "keyUp", code: "ArrowDown" },
    ]);
  });

  it.each(LEAVES)(
    "takes a key whose paste chord was still held when %s",
    (_leave, leave) => {
      const { harness, input, grant } = openTile();
      grant();
      act(() => {
        fireEvent.keyDown(input, { code: "KeyV", key: "v", ctrlKey: true });
        leave();
        fireEvent.keyDown(input, { code: "KeyV", key: "v" });
        fireEvent.keyUp(input, { code: "KeyV", key: "v" });
      });

      expect(
        harness.sentClientFrames.filter((frame) => frame.kind === "keyboard"),
      ).toMatchObject([
        { type: "rawKeyDown", code: "KeyV" },
        { type: "char", code: "KeyV" },
        { type: "keyUp", code: "KeyV" },
      ]);
    },
  );

  it("keeps a key held when the document shows again", () => {
    const { harness, input, grant } = openTile();
    grant();
    act(() => {
      __setBrowserDocumentHiddenForTests(true);
      fireEvent.keyDown(input, { code: "ArrowDown", key: "ArrowDown" });
      __setBrowserDocumentHiddenForTests(false);
    });

    expect(
      harness.sentClientFrames.filter((frame) => frame.kind === "keyboard"),
    ).toMatchObject([{ type: "rawKeyDown", code: "ArrowDown" }]);
  });

  it.each(LEAVES)(
    "releases a key held for the grant with it when %s before its keyup",
    (_leave, leave) => {
      const { harness, input, grant } = openTile();
      act(() => {
        fireEvent.keyDown(input, { code: "Enter", key: "Enter" });
        fireEvent.keyUp(input, { code: "Enter", key: "Enter" });
        fireEvent.keyDown(input, { code: "ArrowDown", key: "ArrowDown" });
        leave();
      });
      grant();

      expect(
        harness.sentClientFrames.filter((frame) => frame.kind === "keyboard"),
      ).toMatchObject([
        { type: "rawKeyDown", code: "Enter" },
        { type: "keyUp", code: "Enter" },
        { type: "rawKeyDown", code: "ArrowDown" },
        { type: "keyUp", code: "ArrowDown" },
      ]);
    },
  );

  const pointers = (harness: ScreencastClientHarness): readonly unknown[] =>
    harness.sentClientFrames.flatMap((frame) =>
      frame.kind === "pointer" ? [frame.type] : [],
    );
  const POINT = { clientX: 200, clientY: 300, button: 0 } as const;

  function paintJpeg(
    harness: ScreencastClientHarness,
    overlay: HTMLElement,
  ): void {
    act(() => {
      harness.emitServerFrame({
        kind: "started",
        hasBinaryPayload: false,
        frameWidth: 1272,
        frameHeight: 800,
        deviceScaleFactor: 1,
      });
      harness.emitJpegFrame(7);
    });
    const surface = overlay.parentElement?.querySelector("img");
    if (!surface) throw new Error("expected the cast surface");
    surface.getBoundingClientRect = () => new DOMRect(0, 0, 1272, 800);
    fireEvent.load(surface);
  }

  it.each([
    ["once the document hid under the first", true, false, ["down", "up"]],
    [
      "that is primary, so the first lifted unreported",
      false,
      true,
      ["down", "up"],
    ],
    ["but not a second one beside the first", false, false, []],
  ] as const)("takes a later finger %s", (_why, hides, isPrimary, taken) => {
    const { harness, overlay, grant } = openTile();
    grant();
    paintJpeg(harness, overlay);
    const finger = { ...POINT, pointerType: "touch" };
    act(() => {
      fireEvent.pointerDown(overlay, {
        ...finger,
        pointerId: 2,
        isPrimary: true,
      });
      if (hides) __setBrowserDocumentHiddenForTests(true);
      const later = { ...finger, pointerId: 3, isPrimary };
      fireEvent.pointerDown(overlay, later);
      fireEvent.pointerUp(overlay, later);
    });

    expect(pointers(harness)).toEqual(taken);
    expect(
      harness.sentClientFrames.filter((frame) => frame.kind === "pointer"),
    ).toMatchObject(taken.map((type) => ({ type, castSequence: 7 })));
  });

  it.each([
    ["after abandonment with a late lift", "up", ["down", "up"]],
    ["after abandonment with a late cancel", "cancel", ["down", "up"]],
    ["beside a still-held opening contact", null, []],
  ] as const)("handles a non-primary finger %s", (_why, tail, taken) => {
    const { harness, overlay, grant } = openTile();
    grant();
    const first = {
      ...POINT,
      pointerType: "touch",
      pointerId: 2,
      isPrimary: true,
    };
    fireEvent.pointerDown(overlay, first);
    if (tail !== null) {
      act(() => __setBrowserDocumentHiddenForTests(true));
      act(() => __setBrowserDocumentHiddenForTests(false));
    }
    paintJpeg(harness, overlay);
    expect(pointers(harness)).toEqual([]);

    const later = { ...first, pointerId: 3, isPrimary: false };
    act(() => {
      fireEvent.pointerDown(overlay, later);
      if (tail === "up") fireEvent.pointerUp(overlay, first);
      if (tail === "cancel") fireEvent.pointerCancel(overlay, first);
    });
    expect(pointers(harness)).toEqual([]);
    fireEvent.pointerUp(overlay, later);
    if (tail === null) fireEvent.pointerUp(overlay, first);
    expect(pointers(harness)).toEqual(taken);
  });

  const MOUSE = {
    ...POINT,
    pointerType: "mouse",
    pointerId: 1,
    isPrimary: true,
  } as const;

  const LOST_RELEASES = [
    ["the document hides", () => __setBrowserDocumentHiddenForTests(true)],
    [
      "its pointer moves with no button held",
      (overlay: HTMLElement) =>
        fireEvent.pointerMove(overlay, { ...MOUSE, buttons: 0 }),
    ],
  ] as const;

  it.each(LOST_RELEASES)(
    "lets go of a button the page holds, and of the pointer, when %s",
    (_proof, prove) => {
      const { harness, overlay, grant } = openTile();
      const released = vi.fn();
      Object.assign(overlay, {
        setPointerCapture: () => {},
        releasePointerCapture: released,
      });
      grant();
      act(() => {
        fireEvent.pointerDown(overlay, { ...MOUSE, buttons: 1 });
        prove(overlay);
      });

      expect(pointers(harness)).toEqual(["down", "up"]);
      expect(released).toHaveBeenCalledExactlyOnceWith(MOUSE.pointerId);
    },
  );

  it.each(LOST_RELEASES)(
    "never sends a press held for the grant when %s first",
    (_proof, prove) => {
      const { harness, overlay, grant } = openTile();
      act(() => {
        fireEvent.pointerDown(overlay, { ...MOUSE, buttons: 1 });
        prove(overlay);
      });
      grant();

      expect(pointers(harness)).toEqual([]);
    },
  );

  const PEN = { ...MOUSE, pointerType: "pen", pointerId: 4 } as const;

  it.each([
    ["the same mouse", MOUSE, MOUSE, true],
    ["a pen back under a new id", PEN, { ...PEN, pointerId: 5 }, true],
    [
      "a pen whose lost press was held for the grant",
      PEN,
      { ...PEN, pointerId: 5 },
      false,
    ],
  ] as const)(
    "lets go of a lost button and takes the next press of %s",
    (_pointer, first, next, armedFirst) => {
      const { harness, overlay, grant } = openTile();
      if (armedFirst) grant();
      act(() => {
        fireEvent.pointerDown(overlay, { ...first, buttons: 1 });
      });
      if (!armedFirst) grant();
      act(() => {
        fireEvent.pointerDown(overlay, { ...next, buttons: 1 });
      });

      expect(pointers(harness)).toEqual(["down", "up", "down"]);
    },
  );

  it.each([
    ["the same mouse", MOUSE, MOUSE],
    ["a pen back under a new id", PEN, { ...PEN, pointerId: 5 }],
  ] as const)(
    "sends only the next press of %s when a lost one was held for the grant too",
    (_pointer, lost, next) => {
      const { harness, overlay, grant } = openTile();
      act(() => {
        fireEvent.pointerDown(overlay, { ...lost, buttons: 1 });
        fireEvent.pointerDown(overlay, { ...next, buttons: 1 });
      });
      grant();
      act(() => {
        fireEvent.pointerUp(overlay, { ...next, buttons: 0 });
      });

      expect(pointers(harness)).toEqual(["down", "up"]);
    },
  );

  it("keeps a button held while another pointer hovers or presses", () => {
    const { harness, overlay, grant } = openTile();
    grant();
    act(() => {
      fireEvent.pointerDown(overlay, { ...PEN, buttons: 1 });
      fireEvent.pointerMove(overlay, { ...MOUSE, buttons: 0 });
      fireEvent.pointerDown(overlay, { ...MOUSE, buttons: 1 });
      fireEvent.pointerDown(overlay, {
        ...PEN,
        pointerId: 5,
        isPrimary: false,
        buttons: 1,
      });
    });

    expect(pointers(harness)).toEqual(["down"]);
  });

  it("keeps a drag going when the window blurs under it", () => {
    const { harness, overlay, grant } = openTile();
    grant();
    act(() => {
      fireEvent.pointerDown(overlay, { ...MOUSE, buttons: 1 });
      fireEvent.blur(window);
    });
    expect(pointers(harness)).toEqual(["down"]);

    act(() => {
      fireEvent.pointerUp(overlay, { ...MOUSE, buttons: 0 });
    });
    expect(pointers(harness)).toEqual(["down", "up"]);
  });
});

describe("useScreencastSession cut after a takeover", () => {
  const originalClipboard = Object.getOwnPropertyDescriptor(
    navigator,
    "clipboard",
  );

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    if (originalClipboard === undefined)
      Reflect.deleteProperty(navigator, "clipboard");
    else Object.defineProperty(navigator, "clipboard", originalClipboard);
  });

  it.each([
    { ending: "a failed frame", kind: "failed" },
    { ending: "a complete frame", kind: "complete" },
    { ending: "closing the tile", kind: "closed" },
  ] as const)(
    "$ending ends the wait and tells the person once",
    async ({ kind }) => {
      vi.stubGlobal(
        "ClipboardItem",
        class {
          readonly items: Record<string, Promise<Blob>>;
          constructor(items: Record<string, Promise<Blob>>) {
            this.items = items;
          }
        },
      );
      const writes: Promise<Blob>[] = [];
      Object.defineProperty(navigator, "clipboard", {
        configurable: true,
        value: {
          write: async (
            items: { readonly items: Record<string, Promise<Blob>> }[],
          ) => {
            const text = items[0].items["text/plain"];
            writes.push(text);
            await text;
          },
        },
      });
      let toasted: () => void = () => undefined;
      const nextTold = (): Promise<void> =>
        new Promise<void>((resolve) => {
          toasted = resolve;
        });
      const error = vi.spyOn(toast, "error").mockImplementation(() => {
        toasted();
        return "toast";
      });
      const harness = createScreencastClientHarness("cut-after-takeover", {
        major: 2,
        minor: 9,
      });
      const view = render(<Harness client={harness.client} />);
      act(() => {
        harness.setStatus("open");
      });
      act(() => {
        fireEvent.focus(view.getByTestId("ime-input"));
      });
      act(() => {
        harness.emitServerFrame({
          kind: "armed",
          hasBinaryPayload: false,
          armEpoch: 1,
        });
      });
      act(() => {
        fireEvent.click(view.getByTestId("cut"));
        fireEvent.click(view.getByTestId("copy"));
      });
      expect(
        harness.sentClientFrames.filter((f) => f.kind === "touchMenuAction"),
      ).toHaveLength(2);

      // The copy fails with the takeover; the cut goes on waiting.
      const copyFailed = nextTold();
      act(() => {
        harness.emitServerFrame({
          kind: "revoked",
          hasBinaryPayload: false,
          armEpoch: 1,
          cause: "stolen",
        });
      });
      await copyFailed;
      await expect(writes[1]).rejects.toThrow();
      expect(error).toHaveBeenCalledExactlyOnceWith("Could not copy text");

      const cutFailed = nextTold();
      act(() => {
        if (kind === "closed") view.unmount();
        else
          harness.emitServerFrame(
            kind === "failed"
              ? { kind, hasBinaryPayload: false, reason: "the capture stopped" }
              : { kind, hasBinaryPayload: false },
          );
      });
      await cutFailed;

      await expect(writes[0]).rejects.toThrow();
      expect(error).toHaveBeenCalledTimes(2);
    },
  );
});
