import { describe, expect, it } from "vitest";
import type { BrowserScreencastServerFrame } from "@traycer/protocol/host/browser/contracts";
import type { IHostStreamClient } from "@traycer-clients/shared/host-transport/host-stream-client";
import type {
  IStreamSession,
  ServerFrameHandler,
  StreamFrameEnvelope,
} from "@traycer-clients/shared/host-transport/i-stream-session";
import type { HostStreamRpcRegistry } from "@traycer/protocol/host/registry";
import { openPipHeadlessStream } from "../pip-headless-stream";

function createScreencastClientHarness(): {
  readonly client: IHostStreamClient<HostStreamRpcRegistry>;
  readonly subscribeCalls: Array<{
    readonly method: string;
    readonly params: unknown;
  }>;
  readonly sentClientFrames: Array<{
    readonly envelope: StreamFrameEnvelope;
    readonly binaryPayload: Uint8Array | null;
  }>;
  readonly closeCount: { value: number };
  deliverServerFrame(
    envelope: StreamFrameEnvelope,
    binaryPayload: Uint8Array | null,
  ): void;
} {
  const subscribeCalls: Array<{
    readonly method: string;
    readonly params: unknown;
  }> = [];
  const sentClientFrames: Array<{
    readonly envelope: StreamFrameEnvelope;
    readonly binaryPayload: Uint8Array | null;
  }> = [];
  const closeCount = { value: 0 };
  let serverFrameHandler: ServerFrameHandler | null = null;

  const session: IStreamSession = {
    sendClientFrame(envelope, binaryPayload) {
      sentClientFrames.push({ envelope, binaryPayload });
    },
    onServerFrame(handler) {
      serverFrameHandler = handler;
    },
    onStatusChange() {},
    getNegotiatedSchemaVersion: () => null,
    hasSentOpenRequest(): boolean {
      return false;
    },
    requestReconnect() {},
    close() {
      closeCount.value += 1;
    },
  };

  const client: IHostStreamClient<HostStreamRpcRegistry> = {
    subscribe(method, params) {
      subscribeCalls.push({ method, params });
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
    instanceId: "pip-headless-stream-test-client",
  };

  return {
    client,
    subscribeCalls,
    sentClientFrames,
    closeCount,
    deliverServerFrame(envelope, binaryPayload) {
      if (serverFrameHandler === null) {
        throw new Error("expected onServerFrame to be installed");
      }
      serverFrameHandler(envelope, binaryPayload);
    },
  };
}

describe("openPipHeadlessStream", () => {
  it("subscribes as role pip, closes, and forwards jpeg frames", () => {
    const harness = createScreencastClientHarness();
    const received: Array<{
      readonly frame: BrowserScreencastServerFrame;
      readonly jpegBytes: Uint8Array | null;
    }> = [];

    const handle = openPipHeadlessStream({
      client: harness.client,
      epicId: "epic-1",
      sessionId: "session-1",
      tabId: "tab-1",
      maxWidth: 480,
      maxHeight: 360,
      quality: 50,
      onFrame: (frame, jpegBytes) => {
        received.push({ frame, jpegBytes });
      },
      onStopped: () => undefined,
    });

    expect(harness.subscribeCalls).toEqual([
      {
        method: "browser.screencast",
        params: {
          // The hook still takes a bare `epicId`; the scope is built at the
          // wire edge, so this assertion is what pins the translation.
          scope: { kind: "epic", epicId: "epic-1" },
          sessionId: "session-1",
          tabId: "tab-1",
          maxWidth: 480,
          maxHeight: 360,
          quality: 50,
          format: "jpeg",
          role: "pip",
          handoffToken: null,
        },
      },
    ]);

    const jpegBytes = new Uint8Array([0xff, 0xd8, 0xff]);
    const frame: BrowserScreencastServerFrame = {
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
    };
    harness.deliverServerFrame(frame, jpegBytes);
    expect(received).toEqual([{ frame, jpegBytes }]);
    expect(harness.sentClientFrames).toEqual([
      {
        envelope: {
          kind: "ack",
          hasBinaryPayload: false,
          sequence: 7,
        },
        binaryPayload: null,
      },
    ]);

    handle.close();
    expect(harness.closeCount.value).toBe(1);
  });

  it("answers an rttProbe and does not forward it as a frame", () => {
    // M54: the host TIMES this reply, and a mirror that never answers reads as
    // a dead link. Mutation: moving the `rttProbe` arm below `input.onFrame`,
    // or dropping its `return` - the probe then either takes the consumer's
    // latency on its measurement, or reaches a consumer that has no arm for
    // it and gets acked as a pixel frame.
    const harness = createScreencastClientHarness();
    const received: BrowserScreencastServerFrame[] = [];

    openPipHeadlessStream({
      client: harness.client,
      epicId: "epic-1",
      sessionId: "session-1",
      tabId: "tab-1",
      maxWidth: 480,
      maxHeight: 360,
      quality: 50,
      onFrame: (frame) => {
        received.push(frame);
      },
      onStopped: () => undefined,
    });

    harness.deliverServerFrame(
      {
        kind: "rttProbe",
        hasBinaryPayload: false,
        probeId: 12,
        controlPlaneRttMs: 41,
      },
      null,
    );

    expect(harness.sentClientFrames).toEqual([
      {
        envelope: {
          kind: "rttProbeAck",
          hasBinaryPayload: false,
          probeId: 12,
        },
        binaryPayload: null,
      },
    ]);
    expect(received).toEqual([]);
  });
});
