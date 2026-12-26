import { describe, expect, it } from "vitest";
import {
  hostRpcRegistry,
  hostStreamRpcRegistry,
} from "@traycer/protocol/host/registry";
import {
  nativeCaptureClientFrameSchema,
  nativeCaptureOpenRequestSchema,
  nativeCaptureOpenV10,
  nativeCaptureOpenV11,
  nativeCaptureServerFrameSchema,
} from "@traycer/protocol/host/browser/native-capture";
import {
  LOOPBACK_NOT_ADMITTED_CODE,
  LOOPBACK_TARGET_REFUSED_CODE,
  loopbackTunnelOpenForSessionRequestSchema,
  loopbackTunnelOpenForSessionV10,
} from "@traycer/protocol/host/loopback-tunnel";
import {
  EGRESS_DENIED_CODE,
  EGRESS_NOT_ADMITTED_CODE,
  EGRESS_NOT_READY_CODE,
  EGRESS_UNREACHABLE_CODE,
  pageEgressOpenForSessionRequestSchema,
  pageEgressOpenForSessionV10,
} from "@traycer/protocol/host/page-egress";
import {
  hostTunnelClientFrameSchema,
  hostTunnelServerFrameSchema,
  LOOPBACK_SESSION_TUNNEL_OPEN_METHOD,
  PAGE_EGRESS_OPEN_METHOD,
  streamMethodForbidsChunking,
  streamMethodIsTunnel,
} from "@traycer/protocol/host/tunnel-stream";

const captureRequest = {
  sessionId: "s",
  tabId: "t",
  registrationId: "r",
  captureGeneration: 0,
  captureToken: "capture-token-fixture",
};
const metadata = {
  offsetTop: 0,
  pageScaleFactor: 1,
  deviceWidth: 800,
  deviceHeight: 600,
  scrollOffsetX: 0,
  scrollOffsetY: 0,
  timestamp: 1,
};
const nativeClient = [
  {
    kind: "frame",
    hasBinaryPayload: true,
    captureGeneration: 0,
    sequence: 0,
    metadata,
    logicalViewport: { width: 800, height: 600, dpr: 1 },
    navigationGeneration: 0,
    viewGeneration: 0,
  },
  {
    kind: "drawState",
    hasBinaryPayload: false,
    captureGeneration: 0,
    state: "drawing",
    lastSequence: null,
  },
] as const;
const nativeServer = [
  { kind: "ack", hasBinaryPayload: false, sequence: 0 },
  {
    kind: "configure",
    hasBinaryPayload: false,
    quality: 80,
    maxFramesPerSecond: 30,
    maxWidth: 1920,
    maxHeight: 1080,
  },
] as const;
const nativeTextFocusFrames = [
  {
    kind: "textFocusReady",
    hasBinaryPayload: false,
    captureGeneration: 0,
    supported: true,
  },
  {
    kind: "textFocus",
    hasBinaryPayload: false,
    captureGeneration: 0,
    observation: {
      documentToken: "document-token-fixture",
      editable: true,
      revision: 4,
      lastNonEditableRevision: null,
      executionContextId: 7,
    },
  },
] as const;
const tunnelServer = [
  { kind: "accept", hasBinaryPayload: false },
  { kind: "finished", hasBinaryPayload: false },
  { kind: "data", hasBinaryPayload: true },
  { kind: "credit", hasBinaryPayload: false, credits: 1 },
  { kind: "end", hasBinaryPayload: false },
] as const;
const tunnelClient = [
  { kind: "data", hasBinaryPayload: true },
  { kind: "credit", hasBinaryPayload: false, credits: 1 },
  { kind: "end", hasBinaryPayload: false },
] as const;

describe("native capture and loopback contracts", () => {
  it("round-trips and registers all native capture frames", () => {
    expect(
      hostStreamRpcRegistry["nativeCapture.open"][1].versions[0].contract,
    ).toBe(nativeCaptureOpenV10);
    expect(
      nativeCaptureOpenV10.openRequestSchema.parse(captureRequest),
    ).toEqual(captureRequest);
    for (const frame of nativeClient)
      expect(nativeCaptureOpenV10.clientFrameSchema.parse(frame)).toEqual(
        frame,
      );
    for (const frame of nativeServer)
      expect(nativeCaptureOpenV10.serverFrameSchema.parse(frame)).toEqual(
        frame,
      );
  });

  it("negotiates native 1.1 and keeps text-focus frames out of 1.0", () => {
    expect(
      hostStreamRpcRegistry["nativeCapture.open"][1].versions[1]?.contract,
    ).toBe(nativeCaptureOpenV11);
    expect(nativeCaptureOpenV10.schemaVersion.minor).toBe(0);
    expect(nativeCaptureOpenV11.schemaVersion.minor).toBe(1);
    for (const frame of nativeTextFocusFrames) {
      expect(nativeCaptureOpenV11.clientFrameSchema.parse(frame)).toEqual(
        frame,
      );
      expect(
        nativeCaptureOpenV10.clientFrameSchema.safeParse(frame).success,
      ).toBe(false);
    }
  });

  it("rejects extra fields and invalid native capture bounds", () => {
    expect(
      nativeCaptureOpenRequestSchema.safeParse({
        ...captureRequest,
        extra: true,
      }).success,
    ).toBe(false);
    for (const captureToken of ["short", "x".repeat(257)])
      expect(
        nativeCaptureOpenRequestSchema.safeParse({
          ...captureRequest,
          captureToken,
        }).success,
      ).toBe(false);
    for (const frame of nativeClient)
      expect(
        nativeCaptureClientFrameSchema.safeParse({ ...frame, extra: true })
          .success,
      ).toBe(false);
    for (const frame of nativeServer)
      expect(
        nativeCaptureServerFrameSchema.safeParse({ ...frame, extra: true })
          .success,
      ).toBe(false);
    expect(
      nativeCaptureServerFrameSchema.safeParse({
        ...nativeServer[1],
        quality: 0,
      }).success,
    ).toBe(false);
    expect(
      nativeCaptureServerFrameSchema.safeParse({
        ...nativeServer[1],
        maxFramesPerSecond: 61,
      }).success,
    ).toBe(false);
    expect(
      nativeCaptureServerFrameSchema.safeParse({
        ...nativeServer[1],
        maxFramesPerSecond: 0,
      }).success,
    ).toBe(false);
    expect(
      nativeCaptureServerFrameSchema.safeParse({
        ...nativeServer[1],
        quality: 101,
      }).success,
    ).toBe(false);
    expect(
      nativeCaptureServerFrameSchema.safeParse({
        ...nativeServer[1],
        maxWidth: 8193,
      }).success,
    ).toBe(false);
    expect(
      nativeCaptureServerFrameSchema.safeParse({
        ...nativeServer[1],
        maxHeight: 8193,
      }).success,
    ).toBe(false);
    expect(
      nativeCaptureClientFrameSchema.safeParse({
        ...nativeClient[0],
        sequence: -1,
      }).success,
    ).toBe(false);
    expect(
      nativeCaptureClientFrameSchema.safeParse({
        ...nativeClient[0],
        captureGeneration: -1,
      }).success,
    ).toBe(false);
    const { navigationGeneration: _required, ...unnumbered } = nativeClient[0];
    const { viewGeneration: _viewRequired, ...viewless } = nativeClient[0];
    for (const frame of [
      unnumbered,
      { ...nativeClient[0], navigationGeneration: -1 },
      { ...nativeClient[0], navigationGeneration: 1.5 },
      viewless,
      { ...nativeClient[0], viewGeneration: -1 },
      { ...nativeClient[0], viewGeneration: 1.5 },
    ])
      expect(nativeCaptureClientFrameSchema.safeParse(frame).success).toBe(
        false,
      );
    expect(
      nativeCaptureServerFrameSchema.safeParse({
        ...nativeServer[0],
        sequence: -1,
      }).success,
    ).toBe(false);
  });

  it("registers loopbackTunnel.openForSession as a no-chunk tunnel with the host tunnel frames and a port-and-address-only open", () => {
    const stream =
      hostStreamRpcRegistry[LOOPBACK_SESSION_TUNNEL_OPEN_METHOD][1].versions[0]
        .contract;
    expect(LOOPBACK_SESSION_TUNNEL_OPEN_METHOD).toBe(
      "loopbackTunnel.openForSession",
    );
    expect(stream).toBe(loopbackTunnelOpenForSessionV10);
    expect(stream.schemaVersion).toEqual({ major: 1, minor: 0 });
    expect(stream.serverFrameSchema).toBe(hostTunnelServerFrameSchema);
    expect(stream.clientFrameSchema).toBe(hostTunnelClientFrameSchema);
    expect(streamMethodIsTunnel(LOOPBACK_SESSION_TUNNEL_OPEN_METHOD)).toBe(
      true,
    );
    expect(
      streamMethodForbidsChunking(LOOPBACK_SESSION_TUNNEL_OPEN_METHOD),
    ).toBe(true);
    expect(LOOPBACK_NOT_ADMITTED_CODE).toBe("LOOPBACK_NOT_ADMITTED");
    expect(LOOPBACK_TARGET_REFUSED_CODE).toBe("LOOPBACK_TARGET_REFUSED");
    for (const frame of tunnelServer)
      expect(stream.serverFrameSchema.parse(frame)).toEqual(frame);
    for (const frame of tunnelClient)
      expect(stream.clientFrameSchema.parse(frame)).toEqual(frame);

    for (const address of ["localhost", "127.0.0.1", "::1"] as const) {
      const request = { port: 5173, address };
      expect(loopbackTunnelOpenForSessionRequestSchema.parse(request)).toEqual(
        request,
      );
    }
    const rejected: readonly unknown[] = [
      { address: "localhost" },
      { port: 5173 },
      { port: 0, address: "localhost" },
      { port: 65_536, address: "localhost" },
      { port: 5173, address: "0.0.0.0" },
      { port: 5173, address: "localhost", epicId: "epic" },
      { port: 5173, address: "localhost", grantId: "grant" },
    ];
    for (const request of rejected)
      expect(
        loopbackTunnelOpenForSessionRequestSchema.safeParse(request).success,
      ).toBe(false);
  });

  it("names no loopback method in the host registries but loopbackTunnel.openForSession", () => {
    const loopbackNamed = (registry: object): string[] =>
      Object.keys(registry).filter((method) => /loopback/i.test(method));
    expect(loopbackNamed(hostRpcRegistry)).toEqual([]);
    expect(loopbackNamed(hostStreamRpcRegistry)).toEqual([
      LOOPBACK_SESSION_TUNNEL_OPEN_METHOD,
    ]);
  });

  it("registers pageEgress.openForSession as a no-chunk tunnel with the host tunnel frames and a strict host-and-port open", () => {
    const stream =
      hostStreamRpcRegistry[PAGE_EGRESS_OPEN_METHOD][1].versions[0].contract;
    expect(PAGE_EGRESS_OPEN_METHOD).toBe("pageEgress.openForSession");
    expect(stream).toBe(pageEgressOpenForSessionV10);
    expect(stream.schemaVersion).toEqual({ major: 1, minor: 0 });
    expect(stream.serverFrameSchema).toBe(hostTunnelServerFrameSchema);
    expect(stream.clientFrameSchema).toBe(hostTunnelClientFrameSchema);
    expect(streamMethodIsTunnel(PAGE_EGRESS_OPEN_METHOD)).toBe(true);
    expect(streamMethodForbidsChunking(PAGE_EGRESS_OPEN_METHOD)).toBe(true);
    expect([
      EGRESS_NOT_ADMITTED_CODE,
      EGRESS_DENIED_CODE,
      EGRESS_UNREACHABLE_CODE,
      EGRESS_NOT_READY_CODE,
    ]).toEqual([
      "EGRESS_NOT_ADMITTED",
      "EGRESS_DENIED",
      "EGRESS_UNREACHABLE",
      "EGRESS_NOT_READY",
    ]);
    for (const frame of tunnelServer)
      expect(stream.serverFrameSchema.parse(frame)).toEqual(frame);
    for (const frame of tunnelClient)
      expect(stream.clientFrameSchema.parse(frame)).toEqual(frame);

    for (const host of ["example.com", "203.0.113.7", "2001:db8::1"]) {
      const request = { host, port: 443 };
      expect(pageEgressOpenForSessionRequestSchema.parse(request)).toEqual(
        request,
      );
    }
    for (const request of [
      { host: "", port: 443 },
      { host: "h".repeat(256), port: 443 },
      { host: "example.com", port: 0 },
      { host: "example.com", port: 65_536 },
      { port: 443 },
      { host: "example.com" },
      { host: "example.com", port: 443, extra: true },
    ])
      expect(
        pageEgressOpenForSessionRequestSchema.safeParse(request).success,
      ).toBe(false);
    expect(
      pageEgressOpenForSessionRequestSchema.safeParse({
        host: "h".repeat(255),
        port: 65_535,
      }).success,
    ).toBe(true);
  });
});
