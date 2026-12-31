import { describe, expect, it } from "vitest";
import {
  BROWSER_SCREENCAST_NUMBERED_KEYS_MINOR,
  BROWSER_SCREENCAST_PINCH_SPAN_MINOR,
} from "@traycer/protocol/host/browser/contracts";
import { BrowserScreencastStreamClient } from "../browser-screencast-stream-client";
import {
  completeHandshakeServing,
  makeStubSocketFactory,
  makeStubSocketStreamClient,
} from "../__testing__/stub-stream-socket";

describe("servesNumberedKeys", () => {
  it.each([
    { minor: BROWSER_SCREENCAST_PINCH_SPAN_MINOR, serves: false },
    { minor: BROWSER_SCREENCAST_NUMBERED_KEYS_MINOR, serves: true },
  ])("answers $serves to a host serving 2.$minor", ({ minor, serves }) => {
    const { factory, sockets } = makeStubSocketFactory();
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
        onServerFrame: () => undefined,
        onConnectionStatus: () => undefined,
      },
    });
    expect(stream.servesNumberedKeys()).toBe(false);

    completeHandshakeServing(sockets[0], "browser.screencast", {
      major: 2,
      minor,
    });

    expect(stream.servesNumberedKeys()).toBe(serves);
    stream.close();
  });
});
