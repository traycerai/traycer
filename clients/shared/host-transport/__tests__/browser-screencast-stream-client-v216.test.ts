import { describe, expect, it, vi } from "vitest";
import {
  BROWSER_SCREENCAST_RELAY_HANDOFF_MINOR,
  BROWSER_SCREENCAST_TOUCH_PICTURE_MINOR,
  BROWSER_TOUCH_PICTURE_LIMIT,
  browserScreencastV215,
  browserScreencastV216,
  type BrowserTouchPicture,
} from "@traycer/protocol/host/browser/contracts";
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
  const open = (): void => {
    completeHandshakeServing(socket, "browser.screencast", { major: 2, minor });
  };
  return { stream, socket, onServerFrame, open };
}

const picture: BrowserTouchPicture = {
  kind: "touchPicture",
  hasBinaryPayload: true,
  armEpoch: 9,
  startSeq: 12,
  touchId: 3,
  negotiationId: 4,
  displayHeight: 240,
  stripBytes: 1,
};
const bytes = new Uint8Array([19, 29, 37, 43]);

function viewport(touchPictures: "video" | undefined) {
  return {
    kind: "viewportEpoch",
    hasBinaryPayload: false,
    epoch: 8,
    ...(touchPictures === undefined ? {} : { touchPictures }),
  } as const;
}

describe("browser.screencast 2.16 touch picture transport", () => {
  it.each([
    { minor: BROWSER_SCREENCAST_RELAY_HANDOFF_MINOR, serves: false },
    { minor: BROWSER_SCREENCAST_TOUCH_PICTURE_MINOR, serves: true },
  ])("negotiates touch pictures only with 2.$minor", ({ minor, serves }) => {
    const { stream, open } = streamToHostAt(minor);
    expect(stream.servesTouchPictures()).toBe(false);

    open();

    expect(stream.servesTouchPictures()).toBe(serves);
    stream.close();
  });

  it("sends one text envelope and one binary payload only while live on 2.16", () => {
    const { stream, socket, open } = streamToHostAt(
      BROWSER_SCREENCAST_TOUCH_PICTURE_MINOR,
    );
    stream.sendTouchPicture(picture, bytes);
    expect(socket.wire).toEqual([]);

    open();
    const before = socket.wire.length;
    stream.sendTouchPicture(picture, bytes);

    expect(socket.wire).toHaveLength(before + 2);
    expect(socket.wire[before]).toEqual(expect.any(String));
    expect(socket.wire[before]).toContain("touchPicture");
    expect(socket.wire[before + 1]).toEqual(bytes);
    stream.close();
  });

  it("sends no picture to 2.15, for absent or oversized bytes, or after disconnect", () => {
    const old = streamToHostAt(BROWSER_SCREENCAST_RELAY_HANDOFF_MINOR);
    old.open();
    old.stream.sendTouchPicture(picture, bytes);
    expect(old.socket.wire).toHaveLength(2);
    old.stream.close();

    const current = streamToHostAt(BROWSER_SCREENCAST_TOUCH_PICTURE_MINOR);
    current.open();
    const before = current.socket.wire.length;
    current.stream.sendTouchPicture(picture, new Uint8Array());
    current.stream.sendTouchPicture(
      picture,
      new Uint8Array(BROWSER_TOUCH_PICTURE_LIMIT + 1),
    );
    expect(current.socket.wire).toHaveLength(before);

    current.socket.fireClose(1006, "dropped");
    current.stream.sendTouchPicture(picture, bytes);
    expect(current.socket.wire).toHaveLength(before);
    current.stream.close();
  });

  it("keeps the touch picture envelope strict on 2.15", () => {
    expect(
      browserScreencastV215.clientFrameSchema.safeParse(picture).success,
    ).toBe(false);
    expect(
      browserScreencastV216.clientFrameSchema.safeParse(picture).success,
    ).toBe(true);
  });

  it("accepts the touch picture viewport capability only on 2.16", () => {
    const legacy = streamToHostAt(BROWSER_SCREENCAST_RELAY_HANDOFF_MINOR);
    legacy.open();
    legacy.socket.fireText(viewport("video"));
    expect(legacy.onServerFrame).not.toHaveBeenCalled();
    legacy.socket.fireText(viewport(undefined));
    expect(legacy.onServerFrame).toHaveBeenCalledTimes(1);
    legacy.stream.close();

    const current = streamToHostAt(BROWSER_SCREENCAST_TOUCH_PICTURE_MINOR);
    current.open();
    current.socket.fireText(viewport("video"));
    expect(current.onServerFrame).toHaveBeenCalledWith(
      expect.objectContaining({ ...viewport("video"), logicalViewport: null }),
      null,
    );
    current.stream.close();

    expect(
      browserScreencastV215.serverFrameSchema.safeParse(viewport("video"))
        .success,
    ).toBe(false);
    expect(
      browserScreencastV216.serverFrameSchema.safeParse(viewport("video"))
        .success,
    ).toBe(true);
  });
});
