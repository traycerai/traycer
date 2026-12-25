import { describe, expect, it, vi } from "vitest";
import {
  BROWSER_SCREENCAST_NUMBERED_KEYS_MINOR,
  BROWSER_SCREENCAST_VIDEO_MARK_MINOR,
} from "@traycer/protocol/host/browser/contracts";
import { BrowserScreencastStreamClient } from "../browser-screencast-stream-client";
import {
  completeHandshakeServing,
  makeStubSocketFactory,
  makeStubSocketStreamClient,
} from "../__testing__/stub-stream-socket";

/** A tile's stream to a host that will serve `browser.screencast` 2.`minor`. */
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
  const open = (): void => {
    completeHandshakeServing(socket, "browser.screencast", { major: 2, minor });
  };
  return { stream, socket, onServerFrame, open };
}

const videoMark = {
  kind: "videoMark",
  hasBinaryPayload: false,
  epoch: 4,
  negotiationId: 2,
  rtpTimestamp: 90_000,
} as const;

describe("browser.screencast page marks", () => {
  it.each([
    { minor: BROWSER_SCREENCAST_NUMBERED_KEYS_MINOR, serves: false },
    { minor: BROWSER_SCREENCAST_VIDEO_MARK_MINOR, serves: true },
  ])("answers $serves to a host serving 2.$minor", ({ minor, serves }) => {
    const { stream, open } = streamToHostAt(minor);
    expect(stream.servesVideoMarks()).toBe(false);

    open();

    expect(stream.servesVideoMarks()).toBe(serves);
    stream.close();
  });

  it.each([
    { minor: BROWSER_SCREENCAST_NUMBERED_KEYS_MINOR, delivered: [] },
    { minor: BROWSER_SCREENCAST_VIDEO_MARK_MINOR, delivered: [videoMark] },
  ])(
    "delivers a videoMark from a 2.$minor host only from 2.12",
    ({ minor, delivered }) => {
      const { stream, socket, onServerFrame, open } = streamToHostAt(minor);
      open();

      socket.fireText(videoMark);

      expect(onServerFrame.mock.calls.map(([frame]) => frame)).toEqual(
        delivered,
      );
      stream.close();
    },
  );
});
