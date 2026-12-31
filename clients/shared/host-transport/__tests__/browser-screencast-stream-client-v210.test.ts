import { describe, expect, it } from "vitest";
import {
  BROWSER_SCREENCAST_CHANNEL_TOUCH_MINOR,
  BROWSER_SCREENCAST_NATIVE_INPUT_MINOR,
  BROWSER_SCREENCAST_PINCH_SPAN_MINOR,
  browserScreencastV210,
  browserScreencastV25,
  browserScreencastV26,
  browserScreencastV29,
  type BrowserScreencastClientFrame,
} from "@traycer/protocol/host/browser/contracts";
import type { HostStreamRpcRegistry } from "@traycer/protocol/host/registry";
import { BrowserScreencastStreamClient } from "../browser-screencast-stream-client";
import type { IHostStreamClient } from "../host-stream-client";
import { FakeStreamClient } from "../__testing__/fake-stream-client";
import {
  completeHandshakeServing,
  makeStubSocketFactory,
  makeStubSocketStreamClient,
} from "../__testing__/stub-stream-socket";

function screencastStreamOn(
  wsStreamClient: IHostStreamClient<HostStreamRpcRegistry>,
): BrowserScreencastStreamClient {
  return new BrowserScreencastStreamClient({
    wsStreamClient,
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
}

/** What goes on the wire when `frame` is sent to a host serving `browser.screencast` at 2.`minor`. */
function sentToHostAt(
  minor: number,
  frame: BrowserScreencastClientFrame,
): readonly unknown[] {
  const { factory, sockets } = makeStubSocketFactory();
  const stream = screencastStreamOn(makeStubSocketStreamClient(factory));
  const socket = sockets[0];
  completeHandshakeServing(socket, "browser.screencast", { major: 2, minor });

  stream.sendClientFrame(frame);

  // The open and subscribe frames come first.
  const sent = socket.textSent.slice(2).map((raw): unknown => JSON.parse(raw));
  stream.close();
  return sent;
}

describe("an arm carrying pinchMinSpan and resumeField", () => {
  const arm = {
    kind: "arm",
    hasBinaryPayload: false,
    armEpoch: 1,
  } as const;
  const resumeArm = {
    ...arm,
    resumeField: { documentToken: "doc-1", targetToken: "field-1" },
  } as const;
  const pinchArm = { ...resumeArm, pinchMinSpan: 75.6 } as const;

  it.each([
    {
      host: "a 2.10 host whole",
      minor: BROWSER_SCREENCAST_PINCH_SPAN_MINOR,
      schema: browserScreencastV210.clientFrameSchema,
      sent: pinchArm,
    },
    {
      host: "a 2.6 host without the span",
      minor: BROWSER_SCREENCAST_NATIVE_INPUT_MINOR,
      schema: browserScreencastV26.clientFrameSchema,
      sent: resumeArm,
    },
    {
      host: "a 2.9 host without the span",
      minor: BROWSER_SCREENCAST_CHANNEL_TOUCH_MINOR,
      schema: browserScreencastV29.clientFrameSchema,
      sent: resumeArm,
    },
    {
      host: "a host from before native input without either",
      minor: BROWSER_SCREENCAST_NATIVE_INPUT_MINOR - 1,
      schema: browserScreencastV25.clientFrameSchema,
      sent: arm,
    },
  ])("reaches $host, which accepts it", ({ minor, schema, sent }) => {
    const frames = sentToHostAt(minor, pinchArm);

    expect(frames).toEqual([sent]);
    expect(schema.safeParse(frames[0]).success).toBe(true);
  });

  it("leaves without either before a version is negotiated", () => {
    const client = new FakeStreamClient(true);
    const stream = screencastStreamOn(client);

    stream.sendClientFrame(pinchArm);

    expect(client.sessions[0].sentFrames).toEqual([arm]);
    stream.close();
  });
});

describe("a touch move saying another finger's move follows", () => {
  const touchMove = {
    kind: "pointer",
    hasBinaryPayload: false,
    armEpoch: 1,
    seq: 0,
    type: "touchMove",
    normalizedX: 0.5,
    normalizedY: 0.5,
    button: "none",
    buttons: 0,
    modifiers: 0,
    clickCount: 0,
    deltaX: 0,
    deltaY: 0,
    castSequence: 1,
    viewportEpoch: null,
    touchId: 0,
    clientTimeMs: 5,
  } as const;
  const markedMove = { ...touchMove, moreTouches: true } as const;

  it.each([
    {
      host: "a 2.10 host whole",
      minor: BROWSER_SCREENCAST_PINCH_SPAN_MINOR,
      schema: browserScreencastV210.clientFrameSchema,
      sent: markedMove,
    },
    {
      host: "a 2.9 host without the mark",
      minor: BROWSER_SCREENCAST_CHANNEL_TOUCH_MINOR,
      schema: browserScreencastV29.clientFrameSchema,
      sent: touchMove,
    },
    {
      host: "a 2.6 host without the mark",
      minor: BROWSER_SCREENCAST_NATIVE_INPUT_MINOR,
      schema: browserScreencastV26.clientFrameSchema,
      sent: touchMove,
    },
  ])("reaches $host, which accepts it", ({ minor, schema, sent }) => {
    const frames = sentToHostAt(minor, markedMove);

    expect(frames).toEqual([sent]);
    expect(schema.safeParse(frames[0]).success).toBe(true);
  });
});
