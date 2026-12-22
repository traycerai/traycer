import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  BrowserScreencastOpenRequest,
  BrowserScreencastServerFrame,
} from "@traycer/protocol/host/browser/contracts";
import type { HostStreamRpcRegistry } from "@traycer/protocol/host/registry";
import type { IHostStreamClient } from "@traycer-clients/shared/host-transport/host-stream-client";
import type {
  IStreamSession,
  StreamFrameEnvelope,
} from "@traycer-clients/shared/host-transport/i-stream-session";
import { useScreencastSession } from "@/lib/browser-view/sessions/use-screencast-session";
import {
  recordHandoffToken,
  resetHandoffTokensForTests,
} from "@/lib/browser-view/sessions/screencast-handoff-tokens";
import { independentScope } from "@/lib/browser-view/sessions/__tests__/browser-session-test-kit";

// `use-screencast-session.ts`'s `hostIsMac` derivation reads these two hooks
// directly; the real `useHostDirectoryEntry` reaches `useHostDirectory()`,
// which throws outside a `HostRuntimeProvider` this harness never mounts.
// Mocked to the same "platform unknown" shape `browser-peek-tile-shortcuts`
// pins for the same reason - `hostId` on the entry only, no `kind`, and no
// registered hosts - so `hostIsMac` resolves to `null` and none of this
// suite's handoff-token assertions are affected. The literal below must match
// `TAB.hostId` (declared further down); a `vi.mock` factory is hoisted above
// that declaration, so it cannot close over it.
vi.mock("@/hooks/host/use-host-directory-entry", () => ({
  useHostDirectoryEntry: () => ({ hostId: "host-1" }),
}));
vi.mock("@/hooks/auth/use-registered-hosts-query", () => ({
  useRegisteredHosts: () => ({ data: null }),
}));

function unusedClientMethod(): never {
  throw new Error("not exercised by this test");
}

/**
 * A fake `browser.screencast` client that records what each subscription
 * PRESENTED and which of them were closed - the two facts the handoff is made
 * of.
 */
function createSubscribingClientHarness(): {
  readonly client: IHostStreamClient<HostStreamRpcRegistry>;
  readonly presented: Array<string | null>;
  readonly closed: number[];
  readonly emitFrame: (frame: BrowserScreencastServerFrame) => void;
  readonly sent: StreamFrameEnvelope[];
} {
  const presented: Array<string | null> = [];
  const closed: number[] = [];
  const sent: StreamFrameEnvelope[] = [];
  const frameHandlers: Array<
    (envelope: StreamFrameEnvelope, payload: Uint8Array | null) => void
  > = [];
  const client: IHostStreamClient<HostStreamRpcRegistry> = {
    // The cloud verdict re-key (`IHostStreamClient.notifyCloudVerdictChanged`)
    // is part of the interface this double stands in for; the handoff never
    // rotates a verdict, so answering it is a no-op rather than an omission.
    notifyCloudVerdictChanged() {},
    subscribe(method, params) {
      if (method !== "browser.screencast") unusedClientMethod();
      const index = presented.length;
      presented.push((params as BrowserScreencastOpenRequest).handoffToken);
      const session: IStreamSession = {
        sendClientFrame(envelope: StreamFrameEnvelope) {
          sent.push(envelope);
        },
        onServerFrame(handler) {
          frameHandlers.push(handler);
        },
        onStatusChange(handler) {
          handler("open", null, null, null);
        },
        getNegotiatedSchemaVersion: () => null,
        hasSentOpenRequest(): boolean {
          return false;
        },
        requestReconnect() {},
        close() {
          closed.push(index);
        },
      };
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
    reconnectAll() {},
    getMethodSupport: () => "unknown",
    subscribeMethodSupport: () => () => {},
    getMethodSchemaVersion: () => null,
    subscribeAvailabilityRecovered: () => () => {},
    getClosedReason: () => null,
    onClosed: () => () => {},
    instanceId: "use-screencast-session-handoff-test-client",
  };
  return {
    client,
    presented,
    closed,
    sent,
    emitFrame(frame) {
      frameHandlers.at(-1)?.({ ...frame }, new Uint8Array([0xff, 0xd8, 0xff]));
    },
  };
}

const TAB = { hostId: "host-1", sessionId: "session-1", tabId: "tab-1" };

function Harness(props: {
  readonly client: IHostStreamClient<HostStreamRpcRegistry>;
  readonly visible?: boolean;
}): React.JSX.Element {
  const session = useScreencastSession({
    captureArea: null,
    client: props.client,
    scope: independentScope(),
    hostId: TAB.hostId,
    sessionId: TAB.sessionId,
    tabId: TAB.tabId,
    viewerId: "viewer-1",
    visible: props.visible ?? true,
    onRequestNewTab: null,
    onRequestCloseTab: null,
    captureDormantSnapshot: () => {},
    onStreamStarted: () => {},
    onStreamStopped: () => {},
  });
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
      <span data-testid="presentation">{session.presentation}</span>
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
        <button ref={overlayButtonRef} type="button" />
        <textarea ref={imeInputRef} />
      </div>
    </div>
  );
}

/**
 * The open that minted a handoff token and the tile that presents it meet
 * through the token registry, and the registry's common case is the token
 * being recorded before the tile exists. These pin the OTHER order: the
 * device's inventory listed the tab before the open's own answer landed, so
 * the tile was already subscribed - presenting `null` - when the token
 * arrived. Without a re-subscribe the opener never presents its token and the
 * host keeps the session's placement claim held.
 */
describe("useScreencastSession handoff token", () => {
  afterEach(() => {
    cleanup();
    resetHandoffTokensForTests();
  });

  it("presents a token recorded before it subscribed, without a restart", () => {
    const harness = createSubscribingClientHarness();
    recordHandoffToken(TAB, "token-1");

    act(() => {
      render(<Harness client={harness.client} />);
    });

    expect(harness.presented).toEqual(["token-1"]);
    expect(harness.closed).toEqual([]);
  });

  it("re-subscribes presenting a token recorded after it subscribed", () => {
    const harness = createSubscribingClientHarness();

    act(() => {
      render(<Harness client={harness.client} />);
    });
    expect(harness.presented).toEqual([null]);

    act(() => {
      recordHandoffToken(TAB, "token-1");
    });

    // The first stream is closed and one presenting the token replaces it.
    expect(harness.presented).toEqual([null, "token-1"]);
    expect(harness.closed).toEqual([0]);
  });

  it("ignores a token recorded for another tab", () => {
    const harness = createSubscribingClientHarness();

    act(() => {
      render(<Harness client={harness.client} />);
    });
    act(() => {
      recordHandoffToken({ ...TAB, tabId: "tab-2" }, "token-2");
    });

    expect(harness.presented).toEqual([null]);
    expect(harness.closed).toEqual([]);
  });

  it("keeps a painted picture through a same-client hide and show until identical JPEG bytes are confirmed decoded", async () => {
    const harness = createSubscribingClientHarness();
    const view = render(<Harness client={harness.client} />);
    const firstFrame: BrowserScreencastServerFrame = {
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
    };

    act(() => harness.emitFrame(firstFrame));
    const picture = view.getByAltText("surface");
    expect(picture.getAttribute("src")).toContain("data:image/jpeg;base64,");
    const firstSrc = picture.getAttribute("src");
    fireEvent.load(picture);
    expect(view.getByTestId("lifecycle").textContent).toBe("live");

    view.rerender(<Harness client={harness.client} visible={false} />);
    view.rerender(<Harness client={harness.client} visible />);
    expect(view.getByAltText("surface").getAttribute("src")).toBe(firstSrc);
    expect(view.getByTestId("presentation").textContent).toBe("opening");

    Object.defineProperties(picture, {
      complete: { configurable: true, value: true },
      naturalWidth: { configurable: true, value: 800 },
      currentSrc: { configurable: true, value: firstSrc },
    });
    act(() =>
      harness.emitFrame({
        ...firstFrame,
        sequence: 2,
        metadata: { ...firstFrame.metadata, timestamp: 2 },
      }),
    );
    expect(view.getByAltText("surface").getAttribute("src")).toBe(firstSrc);
    expect(
      harness.sent.some(
        (frame) => frame.kind === "ack" && frame.sequence === 2,
      ),
    ).toBe(true);
    expect(view.getByTestId("presentation").textContent).toBe("opening");
    // An unchanged src doesn't generate another load event.
    await act(async () => {});
    expect(view.getByTestId("presentation").textContent).toBe("live");
    expect(view.getByTestId("lifecycle").textContent).toBe("live");
  });
});
