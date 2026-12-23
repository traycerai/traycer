import { describe, expect, it } from "vitest";
import type { FatalErrorDetails } from "@traycer/protocol/framework/ws-protocol";
import type { HostStreamRpcRegistry } from "@traycer/protocol/host/registry";
import type { SchemaVersion } from "@traycer/protocol/framework/versioned-stream-rpc";
import type {
  IHostStreamClient,
  ReconnectAllOptions,
} from "@traycer-clients/shared/host-transport/host-stream-client";
import type {
  IStreamSession,
  ServerFrameHandler,
  StatusChangeHandler,
  StreamCloseReason,
  StreamConnectionStatus,
  StreamFrameEnvelope,
} from "@traycer-clients/shared/host-transport/i-stream-session";
import type { StreamParamsProvider } from "@traycer-clients/shared/host-transport/i-stream-client";
import type { AvailabilityRecoveryKind } from "@traycer-clients/shared/host-transport/availability-recovery-kind";
import type {
  ParamsOf,
  StreamMethodSupport,
} from "@traycer-clients/shared/host-transport/ws-stream-client";
import {
  NATIVE_CAPTURE_OPEN_METHOD,
  NATIVE_CAPTURE_VIDEO_HELPER_MAX_ERROR_LENGTH,
  NATIVE_CAPTURE_VIDEO_HELPER_MAX_REASON_LENGTH,
  nativeCaptureOpenV13,
  type NativeCaptureFocusObservation,
  type NativeCaptureServerFrame,
} from "@traycer/protocol/host/browser/native-capture";
import type { BrowserFieldReaderSample } from "@traycer/protocol/host/browser/field-reader";
import type { NativeCaptureParams } from "@traycer/protocol/host/browser/contracts";
import { openNativeCaptureStream } from "../native-capture-stream";
import type {
  NativeCaptureStart,
  NativeCaptureStreamHandlers,
} from "../native-capture-coordinator";

class RecordingSession implements IStreamSession {
  frameHandler: ServerFrameHandler = () => undefined;
  statusHandler: StatusChangeHandler = () => undefined;
  readonly sent: Array<{
    envelope: StreamFrameEnvelope;
    payload: Uint8Array | null;
  }> = [];
  closed = false;
  constructor(private readonly versionMinor: number) {}
  sendClientFrame(
    envelope: StreamFrameEnvelope,
    payload: Uint8Array | null,
  ): void {
    this.sent.push({ envelope, payload });
  }
  onServerFrame(handler: ServerFrameHandler): void {
    this.frameHandler = handler;
  }
  onStatusChange(handler: StatusChangeHandler): void {
    this.statusHandler = handler;
  }
  requestReconnect(): void {
    this.statusHandler("reconnecting", null, null, null);
  }
  hasSentOpenRequest(): boolean {
    return true;
  }
  getNegotiatedSchemaVersion(): SchemaVersion | null {
    return { major: 1, minor: this.versionMinor };
  }
  close(): void {
    this.closed = true;
  }
  serverFrame(frame: NativeCaptureServerFrame): void {
    this.frameHandler(frame, null);
  }
  status(
    status: StreamConnectionStatus,
    reason: StreamCloseReason | null,
  ): void {
    this.statusHandler(status, reason, null, null);
  }
}

class RecordingClient implements IHostStreamClient<HostStreamRpcRegistry> {
  readonly instanceId = "test";
  readonly session: RecordingSession;
  readonly subscriptions: Array<{ method: string; params: unknown }> = [];
  constructor(versionMinor: number) {
    this.session = new RecordingSession(versionMinor);
  }
  subscribe<Method extends keyof HostStreamRpcRegistry & string>(
    method: Method,
    params: ParamsOf<HostStreamRpcRegistry, Method>,
  ): IStreamSession {
    this.subscriptions.push({ method, params });
    return this.session;
  }
  subscribeWithParamsProvider<
    Method extends keyof HostStreamRpcRegistry & string,
  >(
    _method: Method,
    _provider: StreamParamsProvider<HostStreamRpcRegistry, Method>,
  ): IStreamSession {
    return this.session;
  }
  close(_reason: string): void {
    this.session.close();
  }
  isClosed(): boolean {
    return false;
  }
  getClosedReason(): string | null {
    return null;
  }
  onClosed(_listener: () => void): () => void {
    return () => undefined;
  }
  notifyBearerRotated(): void {
    return;
  }
  notifyCloudVerdictChanged(): void {
    return;
  }
  reconnectAll(_reason: string, _options: ReconnectAllOptions): void {
    return;
  }
  isReady(): boolean {
    return true;
  }
  getMethodSupport<Method extends keyof HostStreamRpcRegistry & string>(
    _method: Method,
  ): StreamMethodSupport {
    return "supported";
  }
  subscribeMethodSupport(_listener: () => void): () => void {
    return () => undefined;
  }
  getMethodSchemaVersion<Method extends keyof HostStreamRpcRegistry & string>(
    _method: Method,
  ): SchemaVersion | null {
    return {
      major: 1,
      minor: this.session.getNegotiatedSchemaVersion()?.minor ?? 0,
    };
  }
  subscribeAvailabilityRecovered(
    _listener: (kind: AvailabilityRecoveryKind) => void,
  ): () => void {
    return () => undefined;
  }
}

function fatalDetails(code: string): FatalErrorDetails {
  return {
    code,
    reason: code,
    incompatibleMethods: null,
    upgradeGuidance: null,
  };
}

const params: NativeCaptureParams = {
  quality: 80,
  maxFramesPerSecond: 30,
  maxWidth: 1280,
  maxHeight: 720,
};
const start: NativeCaptureStart = {
  sessionId: "session",
  tabId: "tab",
  registrationId: "registration",
  captureGeneration: 2,
  captureToken: "capture-token-fixture",
  params,
};

function setup(versionMinor: number) {
  const client = new RecordingClient(versionMinor);
  const events: string[] = [];
  const fieldObservationModes: Array<{
    enabled: boolean;
    observationGeneration: number;
  }> = [];
  const videoHelperEvents: unknown[] = [];
  const handlers: NativeCaptureStreamHandlers = {
    onOpened: () => events.push("opened"),
    onTextFocusEnabled: () => events.push("text-focus-enabled"),
    onTextFieldEnabled: () => events.push("text-field-enabled"),
    onTextFieldObservation: (enabled, observationGeneration) =>
      fieldObservationModes.push({ enabled, observationGeneration }),
    onVideoHelperOpen: (helperId, url) =>
      videoHelperEvents.push({ kind: "open", helperId, url }),
    onVideoHelperCdpSend: (helperId, callId, method, params) =>
      videoHelperEvents.push({
        kind: "cdpSend",
        helperId,
        callId,
        method,
        params,
      }),
    onVideoHelperRepaint: (helperId) =>
      videoHelperEvents.push({ kind: "repaint", helperId }),
    onVideoHelperClose: (helperId) =>
      videoHelperEvents.push({ kind: "close", helperId }),
    onAck: (sequence) => events.push(`ack:${sequence}`),
    onConfigure: (value) => events.push(`configure:${value.quality}`),
    onEnded: (failed) => events.push(`ended:${failed}`),
  };
  const stream = openNativeCaptureStream(client, start, handlers);
  return { client, events, stream, fieldObservationModes, videoHelperEvents };
}

const fieldSample: BrowserFieldReaderSample = {
  documentToken: "document-token",
  sampleSeq: 0,
  targetToken: "target-token",
  mode: "mirrored",
  inputType: "text",
  inputMode: null,
  enterKeyHint: null,
  autocapitalize: null,
  autocorrect: null,
  spellcheck: null,
  multiline: false,
  text: "field value",
  windowStart: 0,
  selectionStart: 3,
  selectionEnd: 3,
  composingStart: null,
  composingEnd: null,
  rect: null,
  caret: null,
};

function frameHeader() {
  return {
    captureGeneration: 2,
    sequence: 0,
    metadata: {
      offsetTop: 0,
      pageScaleFactor: 1,
      deviceWidth: 1,
      deviceHeight: 1,
      scrollOffsetX: 0,
      scrollOffsetY: 0,
      timestamp: 1,
    },
    logicalViewport: { width: 1, height: 1, dpr: 1 },
    navigationGeneration: 3,
    viewGeneration: 4,
  };
}

describe("openNativeCaptureStream", () => {
  it("subscribes with the exact native capture open params", () => {
    const h = setup(0);
    expect(h.client.subscriptions).toEqual([
      {
        method: NATIVE_CAPTURE_OPEN_METHOD,
        params: {
          sessionId: "session",
          tabId: "tab",
          registrationId: "registration",
          captureGeneration: 2,
          captureToken: "capture-token-fixture",
        },
      },
    ]);
  });

  it("reports the first open exactly once", () => {
    const h = setup(0);
    h.client.session.status("open", null);
    h.client.session.status("open", null);
    expect(h.events).toEqual(["opened"]);
  });

  it("enables and emits text focus on native 1.1", () => {
    const h = setup(1);
    h.client.session.status("open", null);
    expect(h.events).toEqual(["text-focus-enabled", "opened"]);

    const observation: NativeCaptureFocusObservation = {
      documentToken: "document-token",
      editable: true,
      revision: 3,
      lastNonEditableRevision: null,
      executionContextId: 7,
    };
    h.stream.sendTextFocusReady?.(true);
    h.stream.sendTextFocus?.(observation);

    expect(h.client.session.sent.map((entry) => entry.envelope)).toEqual([
      {
        kind: "textFocusReady",
        hasBinaryPayload: false,
        captureGeneration: 2,
        supported: true,
      },
      {
        kind: "textFocus",
        hasBinaryPayload: false,
        captureGeneration: 2,
        observation,
      },
    ]);
  });

  it("keeps native 1.0 on the gesture-only fallback", () => {
    const h = setup(0);
    h.client.session.status("open", null);
    h.stream.sendTextFocusReady?.(true);
    h.stream.sendTextFocus?.(null);

    expect(h.events).toEqual(["opened"]);
    expect(h.client.session.sent).toEqual([]);
  });

  it("gates field-reader readiness, samples, and observation control on nativeCapture 1.2", () => {
    const h = setup(2);
    h.client.session.status("open", null);
    h.client.session.serverFrame({
      kind: "setTextFieldObservation",
      hasBinaryPayload: false,
      enabled: true,
      observationGeneration: 9,
    });
    h.stream.sendTextFieldReady?.(true);
    h.stream.sendTextField?.(fieldSample, 9);

    expect(h.events).toEqual([
      "text-focus-enabled",
      "text-field-enabled",
      "opened",
    ]);
    expect(h.fieldObservationModes).toEqual([
      { enabled: true, observationGeneration: 9 },
    ]);
    expect(
      h.client.session.sent.map(({ envelope }) => envelope),
    ).toContainEqual({
      kind: "textFieldReady",
      hasBinaryPayload: false,
      captureGeneration: 2,
      supported: true,
    });
    expect(
      h.client.session.sent.map(({ envelope }) => envelope),
    ).toContainEqual({
      kind: "textField",
      hasBinaryPayload: false,
      captureGeneration: 2,
      observationGeneration: 9,
      ...fieldSample,
    });
  });

  it("leaves nativeCapture 1.1 on text focus without field observation or samples", () => {
    const h = setup(1);
    h.client.session.status("open", null);
    h.client.session.serverFrame({
      kind: "setTextFieldObservation",
      hasBinaryPayload: false,
      enabled: true,
      observationGeneration: 9,
    });
    h.stream.sendTextFieldReady?.(true);
    h.stream.sendTextField?.(fieldSample, 9);

    expect(h.events).toEqual(["text-focus-enabled", "opened"]);
    expect(h.fieldObservationModes).toEqual([]);
    expect(h.client.session.sent).toEqual([]);
  });

  it("does not report an open after the stream has ended", () => {
    const h = setup(0);
    h.client.session.status("closed", {
      kind: "fatalError",
      details: fatalDetails("INTERNAL"),
      signInVerdict: null,
    });
    h.client.session.status("open", null);
    expect(h.events).toEqual(["ended:true"]);
  });

  it("routes valid ack and configure frames to their handlers", () => {
    const h = setup(0);
    h.client.session.serverFrame({
      kind: "ack",
      hasBinaryPayload: false,
      sequence: 4,
    });
    h.client.session.serverFrame({
      kind: "configure",
      hasBinaryPayload: false,
      quality: 55,
      maxFramesPerSecond: 20,
      maxWidth: 900,
      maxHeight: 600,
    });
    expect(h.events).toEqual(["ack:4", "configure:55"]);
  });

  it("drops a server frame that fails schema validation", () => {
    const h = setup(0);
    h.client.session.frameHandler(
      { kind: "ack", hasBinaryPayload: true, sequence: "bad" },
      null,
    );
    expect(h.events).toEqual([]);
  });

  it("sends a frame envelope with the JPEG as binary payload", () => {
    const h = setup(0);
    const jpeg = new Uint8Array([1, 2]);
    h.stream.sendFrame(frameHeader(), jpeg);
    expect(h.client.session.sent).toMatchObject([
      {
        envelope: {
          kind: "frame",
          hasBinaryPayload: true,
          captureGeneration: 2,
          sequence: 0,
          navigationGeneration: 3,
          viewGeneration: 4,
        },
        payload: jpeg,
      },
    ]);
    expect(h.client.session.sent[0]?.payload).toBe(jpeg);
  });

  it("sends no more frames after a deliberate host end", () => {
    const h = setup(0);
    h.client.session.status("closed", {
      kind: "fatalError",
      details: fatalDetails("NATIVE_CAPTURE_STOPPED"),
      signInVerdict: null,
    });
    h.stream.sendDrawState({
      captureGeneration: 2,
      state: "blocked",
      lastSequence: null,
    });
    h.stream.sendFrame(frameHeader(), new Uint8Array([3]));
    expect(h.client.session.sent).toEqual([]);
  });

  it("ends quietly for NATIVE_CAPTURE_STOPPED", () => {
    const h = setup(0);
    h.client.session.status("closed", {
      kind: "fatalError",
      details: fatalDetails("NATIVE_CAPTURE_STOPPED"),
      signInVerdict: null,
    });
    expect(h.events).toEqual(["ended:false"]);
  });

  it("ends quietly for UNAUTHORIZED", () => {
    const h = setup(0);
    h.client.session.status("closed", {
      kind: "fatalError",
      details: fatalDetails("UNAUTHORIZED"),
      signInVerdict: null,
    });
    expect(h.events).toEqual(["ended:false"]);
  });

  it("reports another fatal close as failed", () => {
    const h = setup(0);
    h.client.session.status("closed", {
      kind: "fatalError",
      details: fatalDetails("INTERNAL"),
      signInVerdict: null,
    });
    expect(h.events).toEqual(["ended:true"]);
  });

  it("reports reconnecting as failed", () => {
    const h = setup(0);
    h.client.session.status("reconnecting", null);
    expect(h.events).toEqual(["ended:true"]);
  });

  it("ends quietly when the caller closes the stream", () => {
    const h = setup(0);
    h.stream.close();
    expect(h.events).toEqual([]);
    expect(h.client.session.closed).toBe(true);
  });

  it("ignores videoHelper server frames and emits no videoHelper client frames on nativeCapture 1.2", () => {
    const h = setup(2);
    h.client.session.status("open", null);
    h.client.session.serverFrame({
      kind: "videoHelperOpen",
      hasBinaryPayload: false,
      helperId: "vh-1",
      url: "http://127.0.0.1:7777/browser-helper",
    });
    h.client.session.serverFrame({
      kind: "videoHelperCdpSend",
      hasBinaryPayload: false,
      helperId: "vh-1",
      callId: 1,
      method: "Runtime.evaluate",
      params: { expression: "1 + 1" },
    });
    h.client.session.serverFrame({
      kind: "videoHelperRepaint",
      hasBinaryPayload: false,
      helperId: "vh-1",
    });
    h.client.session.serverFrame({
      kind: "videoHelperClose",
      hasBinaryPayload: false,
      helperId: "vh-1",
    });

    h.stream.sendVideoHelperOpened?.("vh-1", true, null);
    h.stream.sendVideoHelperCdpResult?.("vh-1", 1, true, { ok: true }, null);
    h.stream.sendVideoHelperCdpEvent?.("vh-1", "Runtime.bindingCalled", {
      name: "traycerHelperInput",
      payload: "1\n{}",
    });
    h.stream.sendVideoHelperClosed?.("vh-1", "done");

    expect(h.events).toEqual([
      "text-focus-enabled",
      "text-field-enabled",
      "opened",
    ]);
    expect(h.videoHelperEvents).toEqual([]);
    expect(h.client.session.sent).toEqual([]);
  });

  it("forwards videoHelper server frames and truncates oversized error/reason strings on nativeCapture 1.3", () => {
    const h = setup(3);
    h.client.session.status("open", null);

    h.client.session.serverFrame({
      kind: "videoHelperOpen",
      hasBinaryPayload: false,
      helperId: "vh-1",
      url: "http://127.0.0.1:7777/browser-helper",
    });
    h.client.session.serverFrame({
      kind: "videoHelperCdpSend",
      hasBinaryPayload: false,
      helperId: "vh-1",
      callId: 7,
      method: "Runtime.evaluate",
      params: { expression: "2 + 2" },
    });
    h.client.session.serverFrame({
      kind: "videoHelperRepaint",
      hasBinaryPayload: false,
      helperId: "vh-1",
    });
    h.client.session.serverFrame({
      kind: "videoHelperClose",
      hasBinaryPayload: false,
      helperId: "vh-1",
    });

    expect(h.videoHelperEvents).toEqual([
      {
        kind: "open",
        helperId: "vh-1",
        url: "http://127.0.0.1:7777/browser-helper",
      },
      {
        kind: "cdpSend",
        helperId: "vh-1",
        callId: 7,
        method: "Runtime.evaluate",
        params: { expression: "2 + 2" },
      },
      { kind: "repaint", helperId: "vh-1" },
      { kind: "close", helperId: "vh-1" },
    ]);

    h.stream.sendVideoHelperOpened?.("vh-1", false, "e".repeat(600));
    h.stream.sendVideoHelperCdpResult?.(
      "vh-1",
      7,
      false,
      undefined,
      "c".repeat(600),
    );
    h.stream.sendVideoHelperCdpEvent?.("vh-1", "Runtime.bindingCalled", {
      name: "traycerHelperInput",
      payload: "1\n{}",
    });
    h.stream.sendVideoHelperClosed?.("vh-1", "r".repeat(300));

    const sentEnvelopes = h.client.session.sent.map((entry) => entry.envelope);
    expect(sentEnvelopes).toHaveLength(4);
    for (const envelope of sentEnvelopes) {
      expect(nativeCaptureOpenV13.clientFrameSchema.parse(envelope)).toEqual(
        envelope,
      );
    }
    expect(sentEnvelopes[0]).toEqual({
      kind: "videoHelperOpened",
      hasBinaryPayload: false,
      captureGeneration: 2,
      helperId: "vh-1",
      ok: false,
      error: "e".repeat(NATIVE_CAPTURE_VIDEO_HELPER_MAX_ERROR_LENGTH),
    });
    expect(sentEnvelopes[1]).toEqual({
      kind: "videoHelperCdpResult",
      hasBinaryPayload: false,
      captureGeneration: 2,
      helperId: "vh-1",
      callId: 7,
      ok: false,
      result: null,
      error: "c".repeat(NATIVE_CAPTURE_VIDEO_HELPER_MAX_ERROR_LENGTH),
    });
    expect(sentEnvelopes[2]).toEqual({
      kind: "videoHelperCdpEvent",
      hasBinaryPayload: false,
      captureGeneration: 2,
      helperId: "vh-1",
      method: "Runtime.bindingCalled",
      params: {
        name: "traycerHelperInput",
        payload: "1\n{}",
      },
    });
    expect(sentEnvelopes[3]).toEqual({
      kind: "videoHelperClosed",
      hasBinaryPayload: false,
      captureGeneration: 2,
      helperId: "vh-1",
      reason: "r".repeat(NATIVE_CAPTURE_VIDEO_HELPER_MAX_REASON_LENGTH),
    });
  });

  it("drops a videoHelper event the host's schema would refuse and keeps sending on the stream", () => {
    const h = setup(3);
    h.client.session.status("open", null);
    const send = (name: string, payload: string): void => {
      h.stream.sendVideoHelperCdpEvent?.("vh-1", "Runtime.bindingCalled", {
        name,
        payload,
      });
    };

    send("traycerHelperInput", "p".repeat(65_537));
    send("n".repeat(129), "{}");
    send("", "{}");
    expect(h.client.session.sent).toEqual([]);

    send("traycerHelperInput", "p".repeat(65_536));
    send("n".repeat(128), "{}");
    h.stream.sendFrame(frameHeader(), new Uint8Array([1, 2]));

    const sentEnvelopes = h.client.session.sent.map((entry) => entry.envelope);
    for (const envelope of sentEnvelopes) {
      expect(nativeCaptureOpenV13.clientFrameSchema.parse(envelope)).toEqual(
        envelope,
      );
    }
    expect(sentEnvelopes).toMatchObject([
      { kind: "videoHelperCdpEvent", params: { name: "traycerHelperInput" } },
      { kind: "videoHelperCdpEvent", params: { name: "n".repeat(128) } },
      { kind: "frame", sequence: 0 },
    ]);
  });
});
