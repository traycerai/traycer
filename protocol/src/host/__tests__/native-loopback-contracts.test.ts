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
  LOOPBACK_ACCESS_UNAVAILABLE_CODE,
  LOOPBACK_GRANT_CREATE_METHOD,
  LOOPBACK_GRANT_GONE_CODE,
  LOOPBACK_NOT_ADMITTED_CODE,
  LOOPBACK_NO_EDIT_ACCESS_CODE,
  LOOPBACK_TARGET_REFUSED_CODE,
  loopbackGrantCreateRequestSchema,
  loopbackGrantCreateResponseSchema,
  loopbackGrantCreateV10,
  loopbackGrantReleaseRequestSchema,
  loopbackGrantReleaseResponseSchema,
  loopbackGrantReleaseV10,
  loopbackTunnelOpenForSessionRequestSchema,
  loopbackTunnelOpenForSessionV10,
  loopbackTunnelOpenRequestSchema,
  loopbackTunnelOpenV10,
} from "@traycer/protocol/host/loopback-tunnel";
import {
  hostTunnelClientFrameSchema,
  hostTunnelServerFrameSchema,
  LOOPBACK_SESSION_TUNNEL_OPEN_METHOD,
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

  it("registers grant verbs as optional unsupported unary methods", () => {
    const create = hostRpcRegistry[LOOPBACK_GRANT_CREATE_METHOD];
    const release = hostRpcRegistry["loopbackGrant.release"];
    expect(create.degrade).toEqual({ kind: "unsupported" });
    expect(release.degrade).toEqual({ kind: "unsupported" });
    expect(create[1].versions[0].contract).toBe(loopbackGrantCreateV10);
    expect(release[1].versions[0].contract).toBe(loopbackGrantReleaseV10);
  });

  it("round-trips both grant methods, closed refusal reasons, and loopback addresses", () => {
    const createRequest = { epicId: "epic" };
    const accepted = { ok: true, grantId: "grant" };
    const forbidden = { ok: false, reason: "forbidden" } as const;
    const capped = { ok: false, reason: "too_many" } as const;
    const releaseRequest = { grantId: "grant" };
    const released = { released: true };
    expect(loopbackGrantCreateRequestSchema.parse(createRequest)).toEqual(
      createRequest,
    );
    expect(loopbackGrantCreateResponseSchema.parse(accepted)).toEqual(accepted);
    expect(loopbackGrantCreateResponseSchema.parse(forbidden)).toEqual(
      forbidden,
    );
    expect(loopbackGrantCreateResponseSchema.parse(capped)).toEqual(capped);
    expect(
      loopbackGrantCreateResponseSchema.safeParse({
        ok: false,
        reason: "other",
      }).success,
    ).toBe(false);
    expect(
      loopbackGrantCreateRequestSchema.safeParse({ epicId: "e", extra: true })
        .success,
    ).toBe(false);
    expect(
      loopbackGrantCreateResponseSchema.safeParse({
        ok: true,
        grantId: "g",
        extra: true,
      }).success,
    ).toBe(false);
    expect(loopbackGrantReleaseRequestSchema.parse(releaseRequest)).toEqual(
      releaseRequest,
    );
    expect(
      loopbackGrantReleaseRequestSchema.safeParse({ grantId: "g", extra: true })
        .success,
    ).toBe(false);
    expect(loopbackGrantReleaseResponseSchema.parse(released)).toEqual(
      released,
    );
    expect(
      loopbackGrantReleaseResponseSchema.safeParse({
        released: true,
        extra: true,
      }).success,
    ).toBe(false);
    for (const address of ["localhost", "127.0.0.1", "::1"] as const) {
      const request = { epicId: "epic", grantId: "grant", port: 1, address };
      expect(loopbackTunnelOpenRequestSchema.parse(request)).toEqual(request);
    }
    for (const address of ["[::1]", "0.0.0.0", "foo.localhost", "127.0.0.2"]) {
      expect(
        loopbackTunnelOpenRequestSchema.safeParse({
          epicId: "e",
          grantId: "g",
          port: 1,
          address,
        }).success,
      ).toBe(false);
    }
    expect(
      loopbackTunnelOpenRequestSchema.safeParse({
        epicId: "e",
        grantId: "g",
        port: 1,
      }).success,
    ).toBe(false);
    expect(
      loopbackTunnelOpenRequestSchema.safeParse({
        epicId: "e",
        grantId: "g",
        port: 1,
        address: "localhost",
        extra: true,
      }).success,
    ).toBe(false);
    for (const port of [0, 65_536])
      expect(
        loopbackTunnelOpenRequestSchema.safeParse({
          epicId: "e",
          grantId: "g",
          port,
          address: "localhost",
        }).success,
      ).toBe(false);
    expect(
      loopbackTunnelOpenRequestSchema.safeParse({
        epicId: "e",
        grantId: "g",
        port: 65_535,
        address: "::1",
      }).success,
    ).toBe(true);
  });

  it("registers a no-chunk tunnel stream with exactly the host tunnel frames", () => {
    const stream =
      hostStreamRpcRegistry["loopbackTunnel.open"][1].versions[0].contract;
    expect(stream).toBe(loopbackTunnelOpenV10);
    expect(stream.serverFrameSchema).toBe(hostTunnelServerFrameSchema);
    expect(stream.clientFrameSchema).toBe(hostTunnelClientFrameSchema);
    for (const frame of tunnelServer)
      expect(stream.serverFrameSchema.parse(frame)).toEqual(frame);
    for (const frame of tunnelClient)
      expect(stream.clientFrameSchema.parse(frame)).toEqual(frame);
    expect(streamMethodForbidsChunking("loopbackTunnel.open")).toBe(true);
    expect(streamMethodForbidsChunking("nativeCapture.open")).toBe(false);
    expect([
      LOOPBACK_GRANT_GONE_CODE,
      LOOPBACK_NO_EDIT_ACCESS_CODE,
      LOOPBACK_TARGET_REFUSED_CODE,
      LOOPBACK_ACCESS_UNAVAILABLE_CODE,
    ]).toEqual([
      "LOOPBACK_GRANT_GONE",
      "LOOPBACK_NO_EDIT_ACCESS",
      "LOOPBACK_TARGET_REFUSED",
      "LOOPBACK_ACCESS_UNAVAILABLE",
    ]);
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

  it("keeps the phone's grant contracts as they were: loopbackTunnel.open still needs its epicId and grantId", () => {
    const open = { epicId: "e", grantId: "g", port: 1, address: "localhost" };
    expect(loopbackTunnelOpenRequestSchema.parse(open)).toEqual(open);
    const without = (key: string) =>
      Object.fromEntries(Object.entries(open).filter(([name]) => name !== key));
    const withoutEpic = without("epicId");
    const withoutGrant = without("grantId");
    expect(loopbackTunnelOpenRequestSchema.safeParse(withoutEpic).success).toBe(
      false,
    );
    expect(
      loopbackTunnelOpenRequestSchema.safeParse(withoutGrant).success,
    ).toBe(false);
    // The session's open names neither, so it is no way into the grant stream.
    expect(
      loopbackTunnelOpenRequestSchema.safeParse({
        port: 1,
        address: "localhost",
      }).success,
    ).toBe(false);
    expect(loopbackTunnelOpenV10.openRequestSchema).toBe(
      loopbackTunnelOpenRequestSchema,
    );
    expect(loopbackTunnelOpenV10.schemaVersion).toEqual({
      major: 1,
      minor: 0,
    });
  });

  it("pins the shape of every grant request schema: its keys are required and nothing else is allowed", () => {
    const shapes = [
      {
        schema: loopbackGrantCreateRequestSchema,
        full: { epicId: "e" },
      },
      {
        schema: loopbackGrantReleaseRequestSchema,
        full: { grantId: "g" },
      },
      {
        schema: loopbackTunnelOpenRequestSchema,
        full: { epicId: "e", grantId: "g", port: 1, address: "localhost" },
      },
    ] as const;
    for (const { schema, full } of shapes) {
      expect(schema.parse(full)).toEqual(full);
      expect(schema.safeParse({ ...full, extra: true }).success).toBe(false);
      for (const key of Object.keys(full)) {
        const withoutKey = Object.fromEntries(
          Object.entries(full).filter(([name]) => name !== key),
        );
        expect(schema.safeParse(withoutKey).success).toBe(false);
      }
    }
    expect([
      LOOPBACK_GRANT_GONE_CODE,
      LOOPBACK_NO_EDIT_ACCESS_CODE,
      LOOPBACK_TARGET_REFUSED_CODE,
      LOOPBACK_ACCESS_UNAVAILABLE_CODE,
    ]).toEqual([
      "LOOPBACK_GRANT_GONE",
      "LOOPBACK_NO_EDIT_ACCESS",
      "LOOPBACK_TARGET_REFUSED",
      "LOOPBACK_ACCESS_UNAVAILABLE",
    ]);
  });
});
