import { describe, expect, it } from "vitest";
import {
  BROWSER_SCREENCAST_RELAY_HANDOFF_MINOR,
  browserScreencastV214,
  browserScreencastV215,
} from "@traycer/protocol/host/browser/contracts";
import { hostStreamRpcRegistry } from "@traycer/protocol/host/registry";

describe("browser.screencast@2.15 relay handoff contract", () => {
  it("registers 2.15 as the latest minor while preserving 2.14", () => {
    const line = hostStreamRpcRegistry["browser.screencast"][2];

    expect(BROWSER_SCREENCAST_RELAY_HANDOFF_MINOR).toBe(15);
    expect(line.latestMinor).toBe(BROWSER_SCREENCAST_RELAY_HANDOFF_MINOR);
    expect(line.versions[15]?.contract).toBe(browserScreencastV215);
    expect(line.versions[14]?.contract).toBe(browserScreencastV214);
    expect(browserScreencastV215.schemaVersion).toEqual({
      major: 2,
      minor: 15,
    });
  });

  it("accepts each strict relay handoff frame only on its owning direction", () => {
    const serverFrames: readonly unknown[] = [
      {
        kind: "sdpOffer",
        hasBinaryPayload: false,
        negotiationId: 8,
        replacesNegotiationId: 7,
        sdp: "offer",
      },
      {
        kind: "relayCommit",
        hasBinaryPayload: false,
        negotiationId: 8,
        replacesNegotiationId: 7,
        catchUpMs: 45000,
      },
      {
        kind: "relayCancel",
        hasBinaryPayload: false,
        negotiationId: 8,
        replacesNegotiationId: 7,
      },
    ];
    const clientFrames: readonly unknown[] = [
      {
        kind: "relayReady",
        hasBinaryPayload: false,
        negotiationId: 8,
        replacesNegotiationId: 7,
      },
      {
        kind: "relayPromoted",
        hasBinaryPayload: false,
        negotiationId: 8,
        replacesNegotiationId: 7,
      },
      {
        kind: "relayCancel",
        hasBinaryPayload: false,
        negotiationId: 8,
        replacesNegotiationId: 7,
      },
    ];

    for (const frame of serverFrames) {
      expect(
        browserScreencastV215.serverFrameSchema.safeParse(frame).success,
      ).toBe(true);
    }
    for (const frame of clientFrames) {
      expect(
        browserScreencastV215.clientFrameSchema.safeParse(frame).success,
      ).toBe(true);
      expect(
        browserScreencastV214.clientFrameSchema.safeParse(frame).success,
      ).toBe(false);
    }
    for (const frame of serverFrames) {
      expect(
        browserScreencastV214.serverFrameSchema.safeParse(frame).success,
      ).toBe(false);
    }
    expect(
      browserScreencastV215.serverFrameSchema.safeParse(clientFrames[0])
        .success,
    ).toBe(false);
    expect(
      browserScreencastV215.clientFrameSchema.safeParse(serverFrames[1])
        .success,
    ).toBe(false);
  });

  it("bounds relayCommit catch-up time to an integer from zero through 45 seconds", () => {
    const frame = {
      kind: "relayCommit",
      hasBinaryPayload: false,
      negotiationId: 8,
      replacesNegotiationId: 7,
    };

    for (const catchUpMs of [0, 45000]) {
      expect(
        browserScreencastV215.serverFrameSchema.safeParse({
          ...frame,
          catchUpMs,
        }).success,
      ).toBe(true);
    }
    for (const catchUpMs of [-1, 0.5, 45001]) {
      expect(
        browserScreencastV215.serverFrameSchema.safeParse({
          ...frame,
          catchUpMs,
        }).success,
      ).toBe(false);
    }
    expect(
      browserScreencastV215.serverFrameSchema.safeParse(frame).success,
    ).toBe(false);
  });

  it("rejects malformed or extra fields on relay handoff frames", () => {
    const frame = {
      kind: "relayReady",
      hasBinaryPayload: false,
      negotiationId: 8,
      replacesNegotiationId: 7,
    };

    expect(
      browserScreencastV215.clientFrameSchema.safeParse({
        ...frame,
        hasBinaryPayload: true,
      }).success,
    ).toBe(false);
    expect(
      browserScreencastV215.clientFrameSchema.safeParse({
        ...frame,
        replacesNegotiationId: undefined,
      }).success,
    ).toBe(false);
    expect(
      browserScreencastV215.clientFrameSchema.safeParse({
        ...frame,
        extra: true,
      }).success,
    ).toBe(false);
  });

  it("keeps the replacement negotiation ID optional only in 2.15 offers", () => {
    const offer = {
      kind: "sdpOffer",
      hasBinaryPayload: false,
      negotiationId: 8,
      sdp: "offer",
    };

    expect(
      browserScreencastV215.serverFrameSchema.safeParse(offer).success,
    ).toBe(true);
    expect(
      browserScreencastV215.serverFrameSchema.safeParse({
        ...offer,
        replacesNegotiationId: 7,
      }).success,
    ).toBe(true);
    expect(
      browserScreencastV214.serverFrameSchema.safeParse({
        ...offer,
        replacesNegotiationId: 7,
      }).success,
    ).toBe(false);
    expect(
      browserScreencastV214.clientFrameSchema.safeParse({
        kind: "relayReady",
        hasBinaryPayload: false,
        negotiationId: 8,
        replacesNegotiationId: 7,
      }).success,
    ).toBe(false);
  });
});
