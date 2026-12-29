import { describe, expect, it, vi } from "vitest";
import {
  BROWSER_SCREENCAST_LONG_TYPING_MINOR,
  BROWSER_SCREENCAST_RELAY_HANDOFF_MINOR,
} from "@traycer/protocol/host/browser/contracts";
import { BrowserScreencastStreamClient } from "../browser-screencast-stream-client";
import {
  completeHandshakeServing,
  makeStubSocketFactory,
  makeStubSocketStreamClient,
} from "../__testing__/stub-stream-socket";

const handoffFrames = [
  {
    kind: "sdpOffer",
    hasBinaryPayload: false,
    negotiationId: 8,
    replacesNegotiationId: 7,
    sdp: "offer",
    iceServers: [],
  },
  {
    kind: "relayCommit",
    hasBinaryPayload: false,
    negotiationId: 8,
    replacesNegotiationId: 7,
    catchUpMs: 1200,
  },
  {
    kind: "relayCancel",
    hasBinaryPayload: false,
    negotiationId: 8,
    replacesNegotiationId: 7,
  },
] as const;

function streamToHostAt(minor: number) {
  const { factory, sockets } = makeStubSocketFactory();
  const onServerFrame = vi.fn();
  const stream = new BrowserScreencastStreamClient({
    wsStreamClient: makeStubSocketStreamClient(factory),
    scope: { kind: "independent" },
    viewerId: "viewer-1",
    sessionId: "browser-session-1",
    tabId: "browser-tab-1",
    maxWidth: 1280,
    maxHeight: 720,
    quality: 80,
    format: "jpeg",
    role: "tile",
    handoffToken: null,
    callbacks: {
      onServerFrame,
      onConnectionStatus: () => undefined,
    },
  });
  const socket = sockets[0];
  completeHandshakeServing(socket, "browser.screencast", { major: 2, minor });
  return { stream, socket, onServerFrame };
}

describe("browser.screencast relay handoff client", () => {
  it.each([
    { minor: BROWSER_SCREENCAST_LONG_TYPING_MINOR, delivered: [] },
    { minor: BROWSER_SCREENCAST_RELAY_HANDOFF_MINOR, delivered: handoffFrames },
  ])(
    "keeps replacement IDs on planned relay frames from 2.$minor",
    ({ minor, delivered }) => {
      const { stream, socket, onServerFrame } = streamToHostAt(minor);

      for (const frame of handoffFrames) socket.fireText(frame);

      expect(onServerFrame.mock.calls.map(([frame]) => frame)).toEqual(
        delivered,
      );
      stream.close();
    },
  );
});
