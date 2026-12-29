import { describe, expect, it, vi } from "vitest";
import { BrowserScreencastStreamClient } from "../browser-screencast-stream-client";
import {
  completeHandshakeServing,
  makeStubSocketFactory,
  makeStubSocketStreamClient,
} from "../__testing__/stub-stream-socket";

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

const negotiatedFrames = [
  {
    since: 15,
    frame: {
      kind: "relayCommit",
      hasBinaryPayload: false,
      negotiationId: 2,
      replacesNegotiationId: 1,
      catchUpMs: 900,
    },
  },
  {
    since: 16,
    frame: {
      kind: "viewportEpoch",
      hasBinaryPayload: false,
      epoch: 3,
      logicalViewport: null,
      touchPictures: "video",
    },
  },
  {
    since: 17,
    frame: {
      kind: "typingRefused",
      hasBinaryPayload: false,
      armEpoch: 2,
      seq: 19,
    },
  },
] as const;

describe("browser.screencast server frames on mixed negotiated peers", () => {
  it.each([14, 15, 16, 17])(
    "delivers only frames in the negotiated 2.%i contract",
    (minor) => {
      const { stream, socket, onServerFrame } = streamToHostAt(minor);

      for (const { frame } of negotiatedFrames) socket.fireText(frame);

      expect(onServerFrame.mock.calls.map(([frame]) => frame)).toEqual(
        negotiatedFrames
          .filter(({ since }) => minor >= since)
          .map(({ frame }) => frame),
      );
      stream.close();
    },
  );
});
