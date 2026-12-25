import { fireEvent } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  browserScreencastClientFrameSchema,
  type BrowserScreencastClientFrame,
} from "@traycer/protocol/host/browser/contracts";
import {
  armViaGesture,
  firePointerDown,
  fireDragMove,
  firePointerUp,
  mountController,
  presentedAt,
  type MountedController,
} from "@/lib/browser-view/sessions/__tests__/screencast-controller-harness";
import type { ScreencastInputTransport } from "@/lib/browser-view/sessions/screencast-controller";
import type { BrowserInputChannelLabel } from "@/lib/browser-view/tiles/webrtc-media-registry";

interface ChannelSend {
  readonly label: BrowserInputChannelLabel;
  readonly frame: BrowserScreencastClientFrame;
}

interface ChannelRecorder {
  readonly sends: ChannelSend[];
  /** Flipped to false to stand in for a closed channel mid-gesture. */
  open: boolean;
  /**
   * The most bytes one message may carry. A larger payload is refused with
   * `false`, as `sendInput` answers after `RTCDataChannel.send` throws.
   */
  maxBytes: number;
  readonly transport: ScreencastInputTransport;
}

/**
 * The DataChannel sink, recording what the host would receive. The payload is
 * parsed through the SAME schema the host parses it with, so a frame that only
 * looks right as a JS object still fails here.
 */
function channelRecorder(): ChannelRecorder {
  const recorder: ChannelRecorder = {
    sends: [],
    open: true,
    maxBytes: Number.POSITIVE_INFINITY,
    transport: (label, payload) => {
      if (!recorder.open) return false;
      if (new TextEncoder().encode(payload).length > recorder.maxBytes) {
        return false;
      }
      recorder.sends.push({
        label,
        frame: browserScreencastClientFrameSchema.parse(JSON.parse(payload)),
      });
      return true;
    },
  };
  return recorder;
}

/**
 * The video plane the viewer sees: decoded and painting, in the host's video
 * mode, with its viewport epoch stamped. An epoch addresses only video that
 * is painting, so a plane short of that sends no pointer input at all.
 */
function paintVideo(mounted: MountedController, epoch: number): void {
  mounted.setVideoPainting(true);
  mounted.controller.setCaptureMode("video");
  mounted.controller.noteViewportEpoch(epoch);
}

/** Video plane painting, channels installed, not yet armed. */
function videoChannels(): MountedController & {
  readonly channels: ChannelRecorder;
} {
  const mounted = mountController(undefined);
  const channels = channelRecorder();
  paintVideo(mounted, 4);
  mounted.controller.setInputTransport(channels.transport);
  return { ...mounted, channels };
}

/** An armed tile whose plane is video and whose channels are open. */
function armedOnChannels(): MountedController & {
  readonly channels: ChannelRecorder;
} {
  const mounted = videoChannels();
  armViaGesture(mounted, 1);
  return mounted;
}

const CLICK_POINT = { clientX: 200, clientY: 300 } as const;

function pointerMove(overlay: HTMLElement, clientY: number): void {
  fireDragMove(overlay, { clientX: 200, clientY });
}

function pointerDown(overlay: HTMLElement): void {
  firePointerDown(overlay, CLICK_POINT);
}

function pointerUp(overlay: HTMLElement): void {
  firePointerUp(overlay, CLICK_POINT);
}

function kinds(
  frames: readonly BrowserScreencastClientFrame[],
): readonly string[] {
  return frames.map((frame) =>
    frame.kind === "pointer" ? `pointer:${frame.type}` : frame.kind,
  );
}

const TOUCH_POINTER_ID = 3;

function touchAt(
  overlay: HTMLElement,
  type: "pointerDown" | "pointerUp" | "pointerMove",
  point: {
    readonly clientX: number;
    readonly clientY: number;
    readonly buttons: number;
  },
): void {
  fireEvent[type](overlay, {
    pointerId: TOUCH_POINTER_ID,
    pointerType: "touch",
    isPrimary: true,
    clientX: point.clientX,
    clientY: point.clientY,
    button: 0,
    buttons: point.buttons,
    detail: 0,
  });
}

function touchTap(
  overlay: HTMLElement,
  clientX: number,
  clientY: number,
): void {
  touchAt(overlay, "pointerDown", { clientX, clientY, buttons: 1 });
  touchAt(overlay, "pointerUp", { clientX, clientY, buttons: 0 });
}

/** One finger-travel past the scroll slop. The release adds no second segment. */
function touchScroll(
  overlay: HTMLElement,
  clientX: number,
  clientY: number,
  deltaY: number,
): void {
  touchAt(overlay, "pointerDown", { clientX, clientY, buttons: 1 });
  touchAt(overlay, "pointerMove", {
    clientX,
    clientY: clientY + deltaY,
    buttons: 1,
  });
  touchAt(overlay, "pointerUp", {
    clientX,
    clientY: clientY + deltaY,
    buttons: 0,
  });
}

function insertTextEvent(data: string): InputEvent {
  return new InputEvent("input", {
    bubbles: true,
    cancelable: true,
    inputType: "insertText",
    data,
  });
}

function completePrintableKey(
  ime: HTMLElement,
  key: string,
  code: string,
): void {
  fireEvent.keyDown(ime, { key, code });
  fireEvent(ime, insertTextEvent(key));
  fireEvent.keyUp(ime, { key, code });
}

function frameSeq(frame: BrowserScreencastClientFrame): number {
  if (
    frame.kind === "pointer" ||
    frame.kind === "keyboard" ||
    frame.kind === "insertText" ||
    frame.kind === "goBack" ||
    frame.kind === "goForward" ||
    frame.kind === "reload" ||
    frame.kind === "navigate"
  ) {
    return frame.seq;
  }
  throw new Error(`${frame.kind} has no input seq`);
}

function nextAnimationFrame(): Promise<void> {
  return new Promise((resolve) => {
    window.requestAnimationFrame(() => resolve());
  });
}

/** The vertical distance of every wheel among the frames. */
function wheelTravel(frames: readonly BrowserScreencastClientFrame[]): number {
  let total = 0;
  for (const frame of frames) {
    if (frame.kind === "pointer" && frame.type === "wheel") {
      total += frame.deltaY;
    }
  }
  return total;
}

function keyboardMarks(
  frames: readonly BrowserScreencastClientFrame[],
): string[] {
  const marks: string[] = [];
  for (const frame of frames) {
    if (frame.kind === "keyboard") marks.push(`${frame.type}:${frame.key}`);
  }
  return marks;
}

/**
 * The host's watermark: one `lastSeq` per arm epoch. A frame whose seq is not
 * strictly newer is refused before it would be dispatched to the page.
 */
function createFakeHost(): {
  readonly dispatched: BrowserScreencastClientFrame[];
  readonly accept: (frame: BrowserScreencastClientFrame) => void;
} {
  const lastSeqByEpoch = new Map<number, number>();
  const dispatched: BrowserScreencastClientFrame[] = [];
  return {
    dispatched,
    accept: (frame) => {
      const seq = frameSeq(frame);
      if (!("armEpoch" in frame) || typeof frame.armEpoch !== "number") {
        throw new Error("input frame has no arm epoch");
      }
      const last = lastSeqByEpoch.get(frame.armEpoch);
      if (last !== undefined && seq <= last) return;
      lastSeqByEpoch.set(frame.armEpoch, seq);
      dispatched.push(frame);
    },
  };
}

/** Deliver each key frame's mux copy and channel copy, in one order. */
function deliverKeyCopies(
  muxFirst: boolean,
  mux: readonly BrowserScreencastClientFrame[],
  channel: readonly ChannelSend[],
): string[] {
  const muxKeys = mux.filter((frame) => frame.kind === "keyboard");
  const channelKeys = channel
    .map((send) => send.frame)
    .filter((frame) => frame.kind === "keyboard");
  if (muxKeys.length !== channelKeys.length) {
    throw new Error("key copies diverged");
  }
  const host = createFakeHost();
  for (let index = 0; index < muxKeys.length; index += 1) {
    const muxFrame = muxKeys[index];
    const channelFrame = channelKeys[index];
    if (muxFirst) {
      host.accept(muxFrame);
      host.accept(channelFrame);
    } else {
      host.accept(channelFrame);
      host.accept(muxFrame);
    }
  }
  return keyboardMarks(host.dispatched);
}

describe("screencast input transport", () => {
  it("routes moves to the lossy channel and discretes to the reliable one", () => {
    const { controller, sent, overlay, imeInput, channels } = armedOnChannels();

    pointerMove(overlay, 100);
    pointerDown(overlay);
    pointerUp(overlay);
    completePrintableKey(imeInput, "a", "KeyA");
    controller.requestNav({ kind: "reload" });

    expect(channels.sends.map((send) => send.label)).toEqual([
      "input-lossy",
      "input-reliable",
      "input-reliable",
      "input-reliable",
      "input-reliable",
      "input-reliable",
    ]);
    expect(kinds(channels.sends.map((send) => send.frame))).toEqual([
      "pointer:move",
      "pointer:down",
      "pointer:up",
      "keyboard",
      "keyboard",
      "keyboard",
    ]);
    // The move went out before any reliable frame, so it stays lossy-only.
    // Each reliable frame is also on the mux under the same seq. Nav stays
    // mux-only: it is control, and it demotes the channel behind it.
    const reliable = channels.sends.slice(1);
    expect(kinds(sent)).toEqual([
      "pointer:down",
      "pointer:up",
      "keyboard",
      "keyboard",
      "keyboard",
      "reload",
    ]);
    expect(sent.slice(0, reliable.length)).toEqual(
      reliable.map((send) => send.frame),
    );
    expect(sent.at(-1)?.kind).toBe("reload");
  });

  it("keeps seq contiguous across the two transports", () => {
    const { sent, overlay, channels } = armedOnChannels();

    pointerMove(overlay, 100);
    pointerDown(overlay);
    pointerUp(overlay);

    const channelFrames = channels.sends.map((send) => send.frame);
    expect(channelFrames.map((frame) => frameSeq(frame))).toEqual([0, 1, 2]);
    // The lossy move is channel-only. The down and the up are copied onto
    // the mux with the same seq, so dedup leaves 0, 1, 2 once each.
    expect(sent.map((frame) => frameSeq(frame))).toEqual([1, 2]);
    expect(sent[0]).toEqual(channelFrames[1]);
    expect(sent[1]).toEqual(channelFrames[2]);
  });

  it("falls back to the mux when no channel is installed", () => {
    const { controller, sent, overlay, channels } = armedOnChannels();
    controller.setInputTransport(null);

    pointerMove(overlay, 100);
    pointerDown(overlay);

    expect(channels.sends).toEqual([]);
    expect(kinds(sent)).toEqual(["pointer:move", "pointer:down"]);
  });

  it("falls back to the mux while the plane is not video", () => {
    const mounted = mountController(undefined);
    const channels = channelRecorder();
    mounted.controller.notePresentedFrame(presentedAt(7));
    mounted.controller.setInputTransport(channels.transport);
    armViaGesture(mounted, 1);

    pointerMove(mounted.overlay, 100);
    pointerDown(mounted.overlay);

    expect(channels.sends).toEqual([]);
    expect(kinds(mounted.sent)).toEqual(["pointer:move", "pointer:down"]);
  });

  it("holds the channel back when video returns before a JPEG mux frame is acked", () => {
    const mounted = mountController(undefined);
    const channels = channelRecorder();
    mounted.controller.notePresentedFrame(presentedAt(7));
    mounted.controller.setInputTransport(channels.transport);
    armViaGesture(mounted, 1);

    // JPEG never takes the channel. The key still occupies the mux, and the
    // adopted channel has to step aside until that frame is acked — even
    // though the plane is not video while the key is sent.
    completePrintableKey(mounted.imeInput, "a", "KeyA");
    const jpegSide = mounted.sent.filter((frame) => frame.kind === "keyboard");
    expect(channels.sends).toEqual([]);
    expect(jpegSide.map((frame) => frameSeq(frame))).toEqual([0, 1, 2]);
    const jpegFrame = jpegSide.at(-1);
    if (jpegFrame === undefined) throw new Error("jpeg key produced no frame");
    const jpegSeq = frameSeq(jpegFrame);

    paintVideo(mounted, 4);
    const muxBefore = mounted.sent.length;
    completePrintableKey(mounted.imeInput, "b", "KeyB");
    const follow = mounted.sent.slice(muxBefore);
    expect(channels.sends).toEqual([]);
    expect(kinds(follow)).toEqual(["keyboard", "keyboard", "keyboard"]);

    const followFrame = follow.at(-1);
    if (followFrame === undefined)
      throw new Error("follow-up key produced no frame");
    const drained = frameSeq(followFrame);
    expect(drained).toBeGreaterThanOrEqual(jpegSeq);
    mounted.controller.noteInputAck(1, drained);

    const muxAtAck = mounted.sent.length;
    completePrintableKey(mounted.imeInput, "c", "KeyC");
    const channelKeys = channels.sends;
    expect(channelKeys.map((send) => send.label)).toEqual([
      "input-reliable",
      "input-reliable",
      "input-reliable",
    ]);
    expect(mounted.sent.slice(muxAtAck)).toEqual(
      channelKeys.map((send) => send.frame),
    );
  });

  it.each([
    [
      "a key still held",
      (mounted: MountedController) => {
        armViaGesture(mounted, 1);
        fireEvent.keyDown(mounted.imeInput, { key: "a", code: "KeyA" });
      },
      (mounted: MountedController) => {
        fireEvent.keyUp(mounted.imeInput, { key: "a", code: "KeyA" });
      },
      [
        { kind: "keyboard", type: "rawKeyDown", castSequence: 7 },
        { kind: "keyboard", type: "char", castSequence: 7 },
        { kind: "keyboard", type: "keyUp" },
      ],
    ],
    [
      "text held for the grant",
      (mounted: MountedController) => {
        fireEvent(mounted.imeInput, insertTextEvent("x"));
      },
      (mounted: MountedController) => mounted.controller.noteArmed(1),
      [{ kind: "insertText", text: "x", castSequence: 7 }],
    ],
  ] as const)(
    "sends %s from a JPEG on the mux with its stamp once the plane is video",
    (_input, type, settle, expected) => {
      const mounted = mountController(undefined);
      const channels = channelRecorder();
      mounted.controller.notePresentedFrame(presentedAt(7));
      mounted.controller.setInputTransport(channels.transport);
      type(mounted);
      paintVideo(mounted, 4);
      const before = mounted.sent.length;

      settle(mounted);

      expect(mounted.sent.slice(before)).toMatchObject(expected);
      expect(channels.sends).toEqual([]);
    },
  );

  it("flushes the pending move on the lossy channel before the discrete", () => {
    const { overlay, channels } = armedOnChannels();

    // Two moves coalesce into one pending frame; the press must not overtake
    // it, exactly as on the mux today.
    pointerMove(overlay, 100);
    pointerMove(overlay, 140);
    pointerDown(overlay);

    expect(kinds(channels.sends.map((send) => send.frame))).toEqual([
      "pointer:move",
      "pointer:down",
    ]);
    const [move, down] = channels.sends;
    expect(move.label).toBe("input-lossy");
    expect(down.label).toBe("input-reliable");
    expect(
      move.frame.kind === "pointer" ? move.frame.normalizedY : null,
    ).toBeCloseTo(140 / 600);
  });

  it.each([
    ["pointer", "pointer:down"],
    ["key", "keyboard"],
    ["text", "insertText"],
    ["nav", "goBack"],
  ] as const)(
    "sends a pending wheel reliably before live %s input",
    (input, tail) => {
      const { controller, overlay, imeInput, channels, sent } =
        armedOnChannels();
      controller.handleWheel(
        new WheelEvent("wheel", { ...CLICK_POINT, deltaY: 40 }),
        overlay,
      );

      if (input === "pointer") pointerDown(overlay);
      else if (input === "key") {
        fireEvent.keyDown(imeInput, { key: "Enter", code: "Enter" });
      } else if (input === "text") {
        fireEvent(imeInput, insertTextEvent("x"));
      } else controller.requestNav({ kind: "goBack" });

      expect(kinds(sent)).toEqual(["pointer:wheel", tail]);
      expect(channels.sends).toEqual(
        sent.slice(0, input === "nav" ? 1 : 2).map((frame) => ({
          frame,
          label: "input-reliable",
        })),
      );
    },
  );

  it("replays a wheel before a tap on the same reliable channel", () => {
    vi.useFakeTimers({ toFake: ["Date", "performance"] });
    try {
      const { controller, overlay, sent, channels } = videoChannels();
      touchAt(overlay, "pointerDown", {
        clientX: 240,
        clientY: 300,
        buttons: 1,
      });
      vi.advanceTimersByTime(16);
      touchAt(overlay, "pointerMove", {
        clientX: 240,
        clientY: 340,
        buttons: 1,
      });
      // Rest before lifting. The first tap during a fling only stops momentum.
      vi.advanceTimersByTime(100);
      touchAt(overlay, "pointerUp", { clientX: 240, clientY: 340, buttons: 0 });
      touchTap(overlay, 200, 300);

      controller.noteArmed(1);

      expect(kinds(sent)).toEqual([
        "arm",
        "pointer:wheel",
        "pointer:down",
        "pointer:up",
      ]);
      expect(channels.sends).toEqual(
        sent.slice(1).map((frame) => ({ frame, label: "input-reliable" })),
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("sends each discrete once per seq across a switchover", () => {
    const { sent, overlay, channels } = armedOnChannels();

    pointerDown(overlay);
    pointerUp(overlay);
    // The channel dies between gestures. The click already sent is on the
    // channel and copied onto the mux under the same seq; the next click
    // finds the channel closed and lands on the mux alone, as a new seq.
    channels.open = false;
    pointerDown(overlay);
    pointerUp(overlay);

    const channelFrames = channels.sends.map((send) => send.frame);
    expect(kinds(channelFrames)).toEqual(["pointer:down", "pointer:up"]);
    expect(channelFrames.map((frame) => frameSeq(frame))).toEqual([0, 1]);
    expect(kinds(sent)).toEqual([
      "pointer:down",
      "pointer:up",
      "pointer:down",
      "pointer:up",
    ]);
    expect(sent.map((frame) => frameSeq(frame))).toEqual([0, 1, 2, 3]);
    expect(sent[0]).toEqual(channelFrames[0]);
    expect(sent[1]).toEqual(channelFrames[1]);
    const host = createFakeHost();
    for (const frame of channelFrames) host.accept(frame);
    for (const frame of sent) host.accept(frame);
    expect(host.dispatched.map((frame) => frameSeq(frame))).toEqual([
      0, 1, 2, 3,
    ]);
  });

  it("holds a mid-arm promotion until the host acks the mux", () => {
    const mounted = mountController(undefined);
    const channels = channelRecorder();
    paintVideo(mounted, 4);
    armViaGesture(mounted, 1);

    pointerDown(mounted.overlay);
    // The channels come up mid-drag. Adopting here would let the moves and
    // the up overtake the press still in flight on the mux, and the host
    // would stale-reject it - a drag silently becomes a hover.
    mounted.controller.setInputTransport(channels.transport);
    pointerMove(mounted.overlay, 100);
    pointerUp(mounted.overlay);

    expect(channels.sends).toEqual([]);
    expect(kinds(mounted.sent)).toEqual([
      "pointer:down",
      "pointer:move",
      "pointer:up",
    ]);

    // An ack short of the last mux frame proves nothing: seq 2 is still out
    // there and a channel frame would overtake it.
    mounted.controller.noteInputAck(1, 1);
    pointerDown(mounted.overlay);
    expect(channels.sends).toEqual([]);

    // Covered now - the mux holds nothing this epoch, so the promotion lands
    // mid-arm instead of waiting for the next one.
    mounted.controller.noteInputAck(1, 3);
    pointerUp(mounted.overlay);

    expect(kinds(channels.sends.map((send) => send.frame))).toEqual([
      "pointer:up",
    ]);
  });

  it("ignores an input ack from a superseded arm epoch", () => {
    const mounted = mountController(undefined);
    const channels = channelRecorder();
    paintVideo(mounted, 4);
    armViaGesture(mounted, 2);

    pointerDown(mounted.overlay);
    mounted.controller.setInputTransport(channels.transport);
    // The previous epoch's watermark says nothing about this epoch's mux.
    mounted.controller.noteInputAck(1, 99);
    pointerUp(mounted.overlay);

    expect(channels.sends).toEqual([]);
    expect(kinds(mounted.sent)).toEqual(["pointer:down", "pointer:up"]);
  });

  it("replays a buffered arming gesture through the channels", () => {
    const mounted = mountController(undefined);
    const channels = channelRecorder();
    paintVideo(mounted, 4);
    mounted.controller.setInputTransport(channels.transport);

    pointerDown(mounted.overlay);
    pointerUp(mounted.overlay);
    // The arm itself rides the mux; the gesture it buffered replays through
    // the seam like live input.
    expect(kinds(mounted.sent)).toEqual(["arm"]);

    mounted.controller.noteArmed(1);

    expect(kinds(channels.sends.map((send) => send.frame))).toEqual([
      "pointer:down",
      "pointer:up",
    ]);
    expect(
      channels.sends.every((send) => send.label === "input-reliable"),
    ).toBe(true);
    // The arm stays mux-only. The replayed click is copied there too, same seq.
    expect(kinds(mounted.sent)).toEqual(["arm", "pointer:down", "pointer:up"]);
    expect(mounted.sent[1]).toEqual(channels.sends[0]?.frame);
    expect(mounted.sent[2]).toEqual(channels.sends[1]?.frame);
  });

  it("keeps the scroll behind a tap ordered, and every wheel after the tap's ack reliable with its mux copy", () => {
    const { controller, sent, overlay, channels } = armedOnChannels();

    touchTap(overlay, 200, 300);
    const tapChannel = channels.sends.map((send) => send.frame);
    expect(channels.sends.map((send) => send.label)).toEqual([
      "input-reliable",
      "input-reliable",
    ]);
    expect(kinds(tapChannel)).toEqual(["pointer:down", "pointer:up"]);
    expect(sent).toEqual(tapChannel);
    const up = tapChannel[1];
    const upSeq = frameSeq(up);

    pointerMove(overlay, 120);
    touchScroll(overlay, 240, 300, 40);
    const behind = channels.sends.slice(tapChannel.length);
    expect(behind.map((send) => send.label)).toEqual([
      "input-reliable",
      "input-reliable",
    ]);
    expect(kinds(behind.map((send) => send.frame))).toEqual([
      "pointer:move",
      "pointer:wheel",
    ]);
    expect(behind.every((send) => frameSeq(send.frame) > upSeq)).toBe(true);
    expect(sent).toEqual([...tapChannel, ...behind.map((send) => send.frame)]);

    // Channel first, and the wheel before either mux copy of the tap.
    const host = createFakeHost();
    for (const frame of tapChannel) host.accept(frame);
    for (const send of behind) host.accept(send.frame);
    for (const frame of sent) host.accept(frame);
    expect(kinds(host.dispatched)).toEqual([
      "pointer:down",
      "pointer:up",
      "pointer:move",
      "pointer:wheel",
    ]);

    controller.noteInputAck(1, upSeq);
    const before = channels.sends.length;
    const muxBefore = sent.length;
    touchScroll(overlay, 240, 360, 40);
    const next = channels.sends.slice(before);
    expect(next.map((send) => send.label)).toEqual(["input-reliable"]);
    expect(kinds(next.map((send) => send.frame))).toEqual(["pointer:wheel"]);
    expect(sent.slice(muxBefore)).toEqual(next.map((send) => send.frame));
  });

  it("sends a move on the lossy channel alone and a wheel on the reliable channel with its mux copy when nothing is pending", () => {
    const { controller, sent, overlay, channels } = armedOnChannels();

    pointerMove(overlay, 120);
    touchScroll(overlay, 200, 300, 40);
    expect(channels.sends.map((send) => send.label)).toEqual([
      "input-lossy",
      "input-reliable",
    ]);
    expect(kinds(channels.sends.map((send) => send.frame))).toEqual([
      "pointer:move",
      "pointer:wheel",
    ]);
    expect(sent).toEqual([channels.sends[1].frame]);

    touchTap(overlay, 200, 300);
    const up = channels.sends.at(-1)?.frame;
    if (up === undefined) throw new Error("tap produced no up");
    controller.noteInputAck(1, frameSeq(up));
    const muxBefore = sent.length;
    const channelBefore = channels.sends.length;
    pointerMove(overlay, 80);
    touchScroll(overlay, 200, 400, 40);
    const afterAck = channels.sends.slice(channelBefore);
    expect(afterAck.map((send) => send.label)).toEqual([
      "input-lossy",
      "input-reliable",
    ]);
    expect(kinds(afterAck.map((send) => send.frame))).toEqual([
      "pointer:move",
      "pointer:wheel",
    ]);
    expect(sent.slice(muxBefore)).toEqual([afterAck[1].frame]);
  });

  it("holds the tap after a Back on the mux until that Back is acked", () => {
    const { controller, sent, overlay, channels } = armedOnChannels();

    controller.requestNav({ kind: "goBack" });
    touchTap(overlay, 200, 300);

    expect(channels.sends).toEqual([]);
    expect(kinds(sent)).toEqual(["goBack", "pointer:down", "pointer:up"]);
    const coveredFrame = sent.at(-1);
    if (coveredFrame === undefined)
      throw new Error("nav replay produced no seq");
    const covered = frameSeq(coveredFrame);

    controller.noteInputAck(1, covered);
    touchTap(overlay, 400, 150);
    const added = channels.sends;
    expect(added.map((send) => send.label)).toEqual([
      "input-reliable",
      "input-reliable",
    ]);
    expect(kinds(added.map((send) => send.frame))).toEqual([
      "pointer:down",
      "pointer:up",
    ]);
    expect(sent.slice(3)).toEqual(added.map((send) => send.frame));
  });

  it("replays a held tap, its text and the wheel behind them with the channel adopted", () => {
    const { controller, sent, overlay, channels, imeInput } = videoChannels();

    touchTap(overlay, 200, 300);
    fireEvent(imeInput, insertTextEvent("x"));
    touchScroll(overlay, 200, 300, 40);
    expect(kinds(sent)).toEqual(["arm"]);
    expect(channels.sends).toEqual([]);

    controller.noteArmed(1);

    expect(channels.sends.map((send) => send.label)).toEqual([
      "input-reliable",
      "input-reliable",
      "input-reliable",
      "input-reliable",
    ]);
    expect(kinds(channels.sends.map((send) => send.frame))).toEqual([
      "pointer:down",
      "pointer:up",
      "insertText",
      "pointer:wheel",
    ]);
    const copied = channels.sends.map((send) => send.frame);
    expect(sent.slice(1)).toEqual(copied);
    expect(copied.map(frameSeq)).toEqual([0, 1, 2, 3]);
  });

  it("replays a held scroll reliably, and keeps the rest of it reliable once acked", () => {
    const { controller, sent, overlay, channels } = videoChannels();
    touchScroll(overlay, 200, 300, 40);

    controller.noteArmed(1);

    expect(channels.sends.map((send) => send.label)).toEqual([
      "input-reliable",
    ]);
    expect(kinds(sent)).toEqual(["arm", "pointer:wheel"]);

    controller.noteInputAck(1, 0);
    touchScroll(overlay, 200, 300, 40);

    expect(channels.sends.map((send) => send.label)).toEqual([
      "input-reliable",
      "input-reliable",
    ]);
  });

  it("dispatches the whole travel of a slow swipe when the link loses every lossy frame", () => {
    const { sent, overlay, channels } = armedOnChannels();

    touchAt(overlay, "pointerDown", { clientX: 200, clientY: 300, buttons: 1 });
    for (let step = 1; step <= 6; step += 1) {
      touchAt(overlay, "pointerMove", {
        clientX: 200,
        clientY: 300 + 15 * step,
        buttons: 1,
      });
    }
    touchAt(overlay, "pointerUp", { clientX: 200, clientY: 390, buttons: 0 });

    // Only the reliable channel and the mux reach the host; the copy on the
    // mux and the one on the channel share a seq, so one of them dispatches.
    const host = createFakeHost();
    for (const send of channels.sends) {
      if (send.label === "input-reliable") host.accept(send.frame);
    }
    for (const frame of sent) {
      if (frame.kind === "pointer") host.accept(frame);
    }
    expect(wheelTravel(host.dispatched)).toBe(-90);
  });

  it("sends a mouse wheel on the reliable channel with its mux copy", async () => {
    const { controller, sent, overlay, channels } = armedOnChannels();

    controller.handleWheel(
      new WheelEvent("wheel", { ...CLICK_POINT, deltaY: 40 }),
      overlay,
    );
    await nextAnimationFrame();

    expect(channels.sends.map((send) => send.label)).toEqual([
      "input-reliable",
    ]);
    expect(kinds(channels.sends.map((send) => send.frame))).toEqual([
      "pointer:wheel",
    ]);
    expect(sent).toEqual(channels.sends.map((send) => send.frame));
  });

  it("sends a move reliably while a wheel is unacked, and on the lossy channel once it is acked", async () => {
    const { controller, overlay, channels } = armedOnChannels();

    touchScroll(overlay, 200, 300, 40);
    const wheel = channels.sends[0].frame;
    expect(kinds([wheel])).toEqual(["pointer:wheel"]);

    pointerMove(overlay, 120);
    await nextAnimationFrame();
    expect(channels.sends.slice(1).map((send) => send.label)).toEqual([
      "input-reliable",
    ]);

    controller.noteInputAck(1, frameSeq(channels.sends[1].frame));
    pointerMove(overlay, 80);
    await nextAnimationFrame();
    expect(channels.sends.slice(2).map((send) => send.label)).toEqual([
      "input-lossy",
    ]);
  });

  it("keeps a native flick's start, move, and end on the ordered reliable mux", () => {
    const mounted = mountController({
      readHostIsMac: () => null,
      readNativeTouch: () => true,
    });
    const channels = channelRecorder();
    paintVideo(mounted, 4);
    mounted.controller.setInputTransport(channels.transport);
    armViaGesture(mounted, 1);

    touchAt(mounted.overlay, "pointerDown", {
      clientX: 200,
      clientY: 300,
      buttons: 1,
    });
    const start = mounted.sent.at(-1);
    if (start === undefined) throw new Error("native touch start was not sent");
    expect(kinds([start])).toEqual(["pointer:touchStart"]);
    mounted.controller.noteInputAck(1, frameSeq(start));

    touchAt(mounted.overlay, "pointerMove", {
      clientX: 200,
      clientY: 360,
      buttons: 1,
    });
    touchAt(mounted.overlay, "pointerUp", {
      clientX: 200,
      clientY: 360,
      buttons: 0,
    });

    expect(kinds(mounted.sent)).toEqual([
      "pointer:touchStart",
      "pointer:touchMove",
      "pointer:touchEnd",
    ]);
    expect(mounted.sent.map(frameSeq)).toEqual([0, 1, 2]);
    expect(channels.sends).toEqual([]);
  });

  it.each([
    ["already armed", true],
    ["arm pending", false],
  ] as const)(
    "sends native touch release displacement through the ordered mux when %s",
    (_armState, alreadyArmed) => {
      const mounted = mountController({
        readHostIsMac: () => null,
        readNativeTouch: () => true,
      });
      const channels = channelRecorder();
      paintVideo(mounted, 4);
      mounted.controller.setInputTransport(channels.transport);
      if (alreadyArmed) armViaGesture(mounted, 1);

      touchAt(mounted.overlay, "pointerDown", {
        clientX: 200,
        clientY: 300,
        buttons: 1,
      });
      touchAt(mounted.overlay, "pointerUp", {
        clientX: 200,
        clientY: 360,
        buttons: 0,
      });
      if (!alreadyArmed) mounted.controller.noteArmed(1);

      const pointerFrames = mounted.sent.filter(
        (frame) => frame.kind === "pointer",
      );
      expect(kinds(pointerFrames)).toEqual([
        "pointer:touchStart",
        "pointer:touchMove",
        "pointer:touchEnd",
      ]);
      expect(pointerFrames.map(frameSeq)).toEqual([0, 1, 2]);
      expect(pointerFrames[1]).toMatchObject({
        kind: "pointer",
        type: "touchMove",
        normalizedX: 0.25,
        normalizedY: 0.6,
      });
      expect(pointerFrames[2]).toMatchObject({
        kind: "pointer",
        type: "touchEnd",
        normalizedX: 0.25,
        normalizedY: 0.6,
      });
      expect(channels.sends).toEqual([]);
    },
  );

  // The 800×600 logical viewport has a 100px top inset at 2x and
  // a 25px inset at half size. The captured finger leaves the picture.
  for (const path of ["explicit move", "lift-only motion"]) {
    it.each([
      ["5 DIP vertical", 2, [400, 110, 400, 22], "cancel"],
      ["8 DIP vertical", 2, [400, 116, 400, 22], "cancel"],
      ["20 DIP vertical", 2, [400, 140, 400, 22], "end"],
      ["5 DIP horizontal", 2, [10, 200, -78, 200], "cancel"],
      ["8 DIP horizontal", 2, [16, 200, -78, 200], "cancel"],
      ["9 DIP horizontal", 2, [18, 200, -78, 200], "end"],
      ["8 viewer pixels", 0.5, [100, 33, 100, -20], "cancel"],
      ["9 viewer pixels", 0.5, [100, 34, 100, -20], "end"],
    ] as const)(
      `checks clamped %s at %sx for native ${path}`,
      (_travel, scale, [startX, startY, outsideX, outsideY], outcome) => {
        const mounted = mountController({
          readHostIsMac: () => null,
          readNativeTouch: () => true,
        });
        const channels = channelRecorder();
        let boundsReads = 0;
        mounted.video.getBoundingClientRect = () => {
          boundsReads += 1;
          return new DOMRect(0, 0, 800 * scale, 700 * scale);
        };
        paintVideo(mounted, 4);
        mounted.controller.setInputTransport(channels.transport);
        armViaGesture(mounted, 1);

        touchAt(mounted.overlay, "pointerDown", {
          clientX: startX,
          clientY: startY,
          buttons: 1,
        });
        const readsBeforeTravel = boundsReads;
        if (path === "explicit move") {
          touchAt(mounted.overlay, "pointerMove", {
            clientX: outsideX,
            clientY: outsideY,
            buttons: 1,
          });
          expect(boundsReads - readsBeforeTravel).toBe(1);
          touchAt(mounted.overlay, "pointerUp", {
            clientX: outsideX,
            clientY: outsideY,
            buttons: 0,
          });
        } else {
          touchAt(mounted.overlay, "pointerUp", {
            clientX: outsideX,
            clientY: outsideY,
            buttons: 0,
          });
          expect(boundsReads - readsBeforeTravel).toBe(1);
        }

        expect(
          kinds(mounted.sent.filter((frame) => frame.kind === "pointer")),
        ).toEqual(
          outcome === "cancel"
            ? [
                "pointer:touchStart",
                ...(path === "explicit move" ? ["pointer:touchMove"] : []),
                "pointer:touchCancel",
              ]
            : ["pointer:touchStart", "pointer:touchMove", "pointer:touchEnd"],
        );
        expect(channels.sends).toEqual([]);
      },
    );
  }

  it("sends meaningful motion inward from the top edge as a move and end", () => {
    const mounted = mountController({
      readHostIsMac: () => null,
      readNativeTouch: () => true,
    });
    paintVideo(mounted, 4);
    armViaGesture(mounted, 1);

    touchAt(mounted.overlay, "pointerDown", {
      clientX: 200,
      clientY: 1,
      buttons: 1,
    });
    touchAt(mounted.overlay, "pointerMove", {
      clientX: 200,
      clientY: 21,
      buttons: 1,
    });
    touchAt(mounted.overlay, "pointerUp", {
      clientX: 200,
      clientY: 21,
      buttons: 0,
    });

    expect(
      kinds(mounted.sent.filter((frame) => frame.kind === "pointer")),
    ).toEqual(["pointer:touchStart", "pointer:touchMove", "pointer:touchEnd"]);
  });

  it("keeps a stationary native touch at the top edge as a valid tap", () => {
    const mounted = mountController({
      readHostIsMac: () => null,
      readNativeTouch: () => true,
    });
    paintVideo(mounted, 4);
    armViaGesture(mounted, 1);

    touchAt(mounted.overlay, "pointerDown", {
      clientX: 200,
      clientY: 1,
      buttons: 1,
    });
    touchAt(mounted.overlay, "pointerUp", {
      clientX: 200,
      clientY: 1,
      buttons: 0,
    });

    const pointerFrames = mounted.sent.filter(
      (frame) => frame.kind === "pointer",
    );
    expect(kinds(pointerFrames)).toEqual([
      "pointer:touchStart",
      "pointer:touchEnd",
    ]);
    expect(pointerFrames.at(-1)).toMatchObject({
      type: "touchEnd",
      viewportEpoch: 4,
    });
  });

  it("sends a release-only sub-8px native displacement as a move before the end, though the viewport shifts", () => {
    const mounted = mountController({
      readHostIsMac: () => null,
      readNativeTouch: () => true,
    });
    const channels = channelRecorder();
    let videoLeft = 0;
    mounted.video.getBoundingClientRect = () =>
      new DOMRect(videoLeft, 0, 800, 600);
    paintVideo(mounted, 4);
    mounted.controller.setInputTransport(channels.transport);
    armViaGesture(mounted, 1);

    touchAt(mounted.overlay, "pointerDown", {
      clientX: 200,
      clientY: 300,
      buttons: 1,
    });
    videoLeft = 20;
    touchAt(mounted.overlay, "pointerUp", {
      clientX: 202,
      clientY: 300,
      buttons: 0,
    });

    const pointerFrames = mounted.sent.filter(
      (frame) => frame.kind === "pointer",
    );
    expect(kinds(pointerFrames)).toEqual([
      "pointer:touchStart",
      "pointer:touchMove",
      "pointer:touchEnd",
    ]);
    expect(pointerFrames.map(frameSeq)).toEqual([0, 1, 2]);
    expect(pointerFrames[1]).toMatchObject({
      type: "touchMove",
      normalizedX: 0.2275,
      normalizedY: 0.5,
    });
    expect(pointerFrames[2]).toMatchObject({
      type: "touchEnd",
      normalizedX: 0.2275,
      normalizedY: 0.5,
    });
    expect(channels.sends).toEqual([]);
  });

  it("sends a small native move and adds no move at release when the finger did not travel after it", () => {
    const mounted = mountController({
      readHostIsMac: () => null,
      readNativeTouch: () => true,
    });
    const channels = channelRecorder();
    let videoLeft = 0;
    mounted.video.getBoundingClientRect = () =>
      new DOMRect(videoLeft, 0, 800, 600);
    paintVideo(mounted, 4);
    mounted.controller.setInputTransport(channels.transport);
    armViaGesture(mounted, 1);

    touchAt(mounted.overlay, "pointerDown", {
      clientX: 200,
      clientY: 300,
      buttons: 1,
    });
    touchAt(mounted.overlay, "pointerMove", {
      clientX: 202,
      clientY: 300,
      buttons: 1,
    });
    videoLeft = 20;
    touchAt(mounted.overlay, "pointerUp", {
      clientX: 202,
      clientY: 300,
      buttons: 0,
    });

    const pointerFrames = mounted.sent.filter(
      (frame) => frame.kind === "pointer",
    );
    expect(kinds(pointerFrames)).toEqual([
      "pointer:touchStart",
      "pointer:touchMove",
      "pointer:touchEnd",
    ]);
    expect(pointerFrames.map(frameSeq)).toEqual([0, 1, 2]);
    expect(pointerFrames[1]).toMatchObject({ normalizedX: 0.2525 });
  });

  it("makes no move out of a viewport shift alone", () => {
    const mounted = mountController({
      readHostIsMac: () => null,
      readNativeTouch: () => true,
    });
    let videoLeft = 0;
    mounted.video.getBoundingClientRect = () =>
      new DOMRect(videoLeft, 0, 800, 600);
    paintVideo(mounted, 4);
    mounted.controller.setInputTransport(channelRecorder().transport);
    armViaGesture(mounted, 1);

    touchAt(mounted.overlay, "pointerDown", {
      clientX: 200,
      clientY: 300,
      buttons: 1,
    });
    videoLeft = 20;
    touchAt(mounted.overlay, "pointerUp", {
      clientX: 200,
      clientY: 300,
      buttons: 0,
    });

    expect(
      kinds(mounted.sent.filter((frame) => frame.kind === "pointer")),
    ).toEqual(["pointer:touchStart", "pointer:touchEnd"]);
  });

  it("sends every move of a flick made before the host armed, in order, once it does", () => {
    const mounted = mountController({
      readHostIsMac: () => null,
      readNativeTouch: () => true,
    });
    paintVideo(mounted, 4);
    mounted.controller.setInputTransport(channelRecorder().transport);

    touchAt(mounted.overlay, "pointerDown", {
      clientX: 200,
      clientY: 300,
      buttons: 1,
    });
    for (const clientY of [304, 310, 330, 380]) {
      touchAt(mounted.overlay, "pointerMove", {
        clientX: 200,
        clientY,
        buttons: 1,
      });
    }
    touchAt(mounted.overlay, "pointerUp", {
      clientX: 200,
      clientY: 380,
      buttons: 0,
    });
    mounted.controller.noteArmed(1);

    const pointerFrames = mounted.sent.filter(
      (frame) => frame.kind === "pointer",
    );
    expect(kinds(pointerFrames)).toEqual([
      "pointer:touchStart",
      "pointer:touchMove",
      "pointer:touchMove",
      "pointer:touchMove",
      "pointer:touchMove",
      "pointer:touchEnd",
    ]);
    expect(
      pointerFrames.flatMap((frame) =>
        frame.type === "touchMove" ? [Math.round(frame.normalizedY * 600)] : [],
      ),
    ).toEqual([304, 310, 330, 380]);
    const sequence = pointerFrames.map((frame) => frameSeq(frame));
    sequence.slice(1).forEach((seq, index) => {
      expect(seq).toBeGreaterThan(sequence[index]);
    });
  });

  it("sends two native fingers as two contacts with their own ids and releases each by itself", () => {
    const mounted = mountController({
      readHostIsMac: () => null,
      readNativeTouch: () => true,
    });
    paintVideo(mounted, 4);
    mounted.controller.setInputTransport(channelRecorder().transport);
    armViaGesture(mounted, 1);
    const finger = (
      type: "pointerDown" | "pointerMove" | "pointerUp",
      pointerId: number,
      clientX: number,
    ): void => {
      fireEvent[type](mounted.overlay, {
        pointerId,
        pointerType: "touch",
        isPrimary: pointerId === 10,
        clientX,
        clientY: 300,
        button: 0,
        buttons: type === "pointerUp" ? 0 : 1,
        detail: 0,
      });
    };

    finger("pointerDown", 10, 200);
    finger("pointerDown", 11, 600);
    finger("pointerMove", 11, 640);
    finger("pointerMove", 10, 160);
    finger("pointerUp", 10, 160);
    finger("pointerMove", 11, 680);
    finger("pointerUp", 11, 680);

    const pointerFrames = mounted.sent.filter(
      (frame) => frame.kind === "pointer",
    );
    expect(kinds(pointerFrames)).toEqual([
      "pointer:touchStart",
      "pointer:touchStart",
      "pointer:touchMove",
      "pointer:touchMove",
      "pointer:touchEnd",
      "pointer:touchMove",
      "pointer:touchEnd",
    ]);
    const ids = pointerFrames.map((frame) => frame.touchId);
    const [first, second] = ids;
    expect(first).not.toBe(second);
    expect(ids).toEqual([first, second, second, first, first, second, second]);
    expect(pointerFrames.map(frameSeq)).toEqual([0, 1, 2, 3, 4, 5, 6]);
  });

  it("cancels a native finger still down when input turns off, under the arm that started it", () => {
    const mounted = mountController({
      readHostIsMac: () => null,
      readNativeTouch: () => true,
    });
    paintVideo(mounted, 4);
    mounted.controller.setInputTransport(channelRecorder().transport);
    armViaGesture(mounted, 1);

    touchAt(mounted.overlay, "pointerDown", {
      clientX: 200,
      clientY: 300,
      buttons: 1,
    });
    mounted.controller.setInputEnabled(false);

    const sent = mounted.sent.filter(
      (frame) => frame.kind === "pointer" || frame.kind === "disarm",
    );
    expect(kinds(sent)).toEqual([
      "pointer:touchStart",
      "pointer:touchCancel",
      "disarm",
    ]);
    const [start, cancel] = sent;
    expect(cancel).toMatchObject({
      armEpoch: 1,
      touchId: start.kind === "pointer" ? start.touchId : null,
    });
  });

  it("ends an already-dragged native gesture at the lift's own point without an extra move", () => {
    const mounted = mountController({
      readHostIsMac: () => null,
      readNativeTouch: () => true,
    });
    const channels = channelRecorder();
    let videoLeft = 0;
    mounted.video.getBoundingClientRect = () =>
      new DOMRect(videoLeft, 0, 800, 600);
    paintVideo(mounted, 4);
    mounted.controller.setInputTransport(channels.transport);
    armViaGesture(mounted, 1);

    touchAt(mounted.overlay, "pointerDown", {
      clientX: 200,
      clientY: 300,
      buttons: 1,
    });
    const start = mounted.sent.at(-1);
    if (start === undefined) throw new Error("native touch start was not sent");
    mounted.controller.noteInputAck(1, frameSeq(start));
    touchAt(mounted.overlay, "pointerMove", {
      clientX: 200,
      clientY: 340,
      buttons: 1,
    });
    videoLeft = 20;
    touchAt(mounted.overlay, "pointerUp", {
      clientX: 202,
      clientY: 360,
      buttons: 0,
    });

    const pointerFrames = mounted.sent.filter(
      (frame) => frame.kind === "pointer",
    );
    expect(kinds(pointerFrames)).toEqual([
      "pointer:touchStart",
      "pointer:touchMove",
      "pointer:touchEnd",
    ]);
    expect(pointerFrames.map(frameSeq)).toEqual([0, 1, 2]);
    expect(pointerFrames[1]).toMatchObject({
      type: "touchMove",
      normalizedX: 0.25,
      normalizedY: 340 / 600,
    });
    expect(pointerFrames[2]).toMatchObject({
      type: "touchEnd",
      normalizedX: 0.2275,
      normalizedY: 0.6,
    });
    expect(channels.sends).toEqual([]);
  });

  it("dispatches a key once whichever copy the host sees first", () => {
    const { sent, imeInput, channels } = armedOnChannels();

    completePrintableKey(imeInput, "a", "KeyA");

    const channelKeys = channels.sends.map((send) => send.frame);
    const muxKeys = sent.filter((frame) => frame.kind === "keyboard");
    expect(keyboardMarks(channelKeys)).toEqual([
      "rawKeyDown:a",
      "char:a",
      "keyUp:a",
    ]);
    expect(keyboardMarks(muxKeys)).toEqual([
      "rawKeyDown:a",
      "char:a",
      "keyUp:a",
    ]);
    // Channel first is the order a fast DataChannel produces. Mux first is
    // the other arrival. Same seq, so the second copy is refused.
    expect(deliverKeyCopies(false, sent, channels.sends)).toEqual([
      "rawKeyDown:a",
      "char:a",
      "keyUp:a",
    ]);
    expect(deliverKeyCopies(true, sent, channels.sends)).toEqual([
      "rawKeyDown:a",
      "char:a",
      "keyUp:a",
    ]);
  });
});

it("replays the whole held video drag on the mux as well as the reliable channel", () => {
  const { controller, sent, overlay, channels } = videoChannels();
  pointerDown(overlay);
  pointerMove(overlay, 220);
  pointerMove(overlay, 260);
  pointerUp(overlay);

  controller.noteArmed(1);

  expect(kinds(sent)).toEqual([
    "arm",
    "pointer:down",
    "pointer:move",
    "pointer:move",
    "pointer:up",
  ]);
  expect(sent.slice(1)).toEqual(channels.sends.map((send) => send.frame));
});

describe("input queued before access narrows to navigation", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  /** Animation frames run only when the test says. */
  function heldAnimationFrames(): () => void {
    const callbacks: FrameRequestCallback[] = [];
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) => {
      callbacks.push(callback);
      return callbacks.length;
    });
    return () => {
      for (const callback of callbacks.splice(0)) callback(0);
    };
  }

  function armedOnMux(native: boolean): MountedController {
    const mounted = mountController({
      readHostIsMac: () => null,
      readNativeTouch: () => native,
    });
    paintVideo(mounted, 4);
    armViaGesture(mounted, 1);
    return mounted;
  }

  it.each([
    ["all", ["pointer:wheel"]],
    ["navigation", []],
  ] as const)(
    "a wheel waiting for its animation frame when access becomes %s sends %j",
    (access, expected) => {
      const runAnimationFrames = heldAnimationFrames();
      const { controller, overlay, sent } = armedOnMux(false);
      const before = sent.length;
      controller.handleWheel(
        new WheelEvent("wheel", { ...CLICK_POINT, deltaY: 40 }),
        overlay,
      );

      controller.setInputAccess(access);
      runAnimationFrames();

      expect(kinds(sent.slice(before))).toEqual(expected);
    },
  );

  it("a wheel over no picture still takes control at its animation frame when access becomes navigation", () => {
    const runAnimationFrames = heldAnimationFrames();
    const { controller, overlay, sent } = armedOnMux(false);
    controller.setFrameSize(null);
    const before = sent.length;
    controller.handleWheel(
      new WheelEvent("wheel", { ...CLICK_POINT, deltaY: 40 }),
      overlay,
    );

    controller.setInputAccess("navigation");
    runAnimationFrames();

    expect(sent.slice(before)).toMatchObject([
      {
        kind: "pointer",
        type: "wheel",
        castSequence: null,
        viewportEpoch: null,
      },
    ]);
  });

  it("a translated swipe lifted after access narrows sends no scroll for its last segment", () => {
    const runAnimationFrames = heldAnimationFrames();
    const { controller, overlay, sent } = armedOnMux(false);
    touchAt(overlay, "pointerDown", { clientX: 200, clientY: 300, buttons: 1 });
    touchAt(overlay, "pointerMove", { clientX: 200, clientY: 360, buttons: 1 });
    runAnimationFrames();
    const narrowed = sent.length;

    controller.setInputAccess("navigation");
    touchAt(overlay, "pointerUp", { clientX: 200, clientY: 420, buttons: 0 });
    runAnimationFrames();

    expect(kinds(sent.slice(narrowed))).toEqual([]);
  });

  it("a native swipe begun with full access and lifted after access narrows sends no move and ends as cancelled", () => {
    const { controller, overlay, sent } = armedOnMux(true);
    touchAt(overlay, "pointerDown", { clientX: 200, clientY: 300, buttons: 1 });
    const narrowed = sent.length;

    controller.setInputAccess("navigation");
    touchAt(overlay, "pointerMove", { clientX: 200, clientY: 340, buttons: 1 });
    touchAt(overlay, "pointerUp", { clientX: 200, clientY: 340, buttons: 0 });

    expect(kinds(sent.slice(0, narrowed))).toEqual(["pointer:touchStart"]);
    expect(kinds(sent.slice(narrowed))).toEqual(["pointer:touchCancel"]);
  });
});

describe("native touch on the input channel", () => {
  function channelTouchTile(
    readChannelTouch: boolean,
    plane: "video" | "still",
  ): MountedController & { readonly channels: ChannelRecorder } {
    const mounted = mountController({
      readHostIsMac: () => null,
      readNativeTouch: () => true,
      readChannelTouch: () => readChannelTouch,
    });
    const channels = channelRecorder();
    if (plane === "video") {
      paintVideo(mounted, 4);
    } else {
      mounted.controller.setCaptureMode("jpeg");
      mounted.controller.notePresentedFrame(presentedAt(7));
    }
    mounted.controller.setInputTransport(channels.transport);
    armViaGesture(mounted, 1);
    return { ...mounted, channels };
  }

  function touchDrag(overlay: HTMLElement): void {
    touchAt(overlay, "pointerDown", { clientX: 200, clientY: 300, buttons: 1 });
    touchAt(overlay, "pointerMove", { clientX: 200, clientY: 340, buttons: 1 });
    touchAt(overlay, "pointerMove", { clientX: 200, clientY: 380, buttons: 1 });
    touchAt(overlay, "pointerUp", { clientX: 200, clientY: 380, buttons: 0 });
  }

  it("sends every touch frame of a tap and a drag on the reliable channel and the socket, never the lossy one", () => {
    const { sent, overlay, channels } = channelTouchTile(true, "video");

    touchTap(overlay, 200, 300);
    touchDrag(overlay);

    expect(kinds(sent)).toEqual([
      "pointer:touchStart",
      "pointer:touchEnd",
      "pointer:touchStart",
      "pointer:touchMove",
      "pointer:touchMove",
      "pointer:touchEnd",
    ]);
    expect(sent.map(frameSeq)).toEqual([0, 1, 2, 3, 4, 5]);
    expect(channels.sends.map((send) => send.label)).toEqual(
      sent.map(() => "input-reliable"),
    );
    expect(channels.sends.map((send) => send.frame)).toEqual(sent);
  });

  it("cancels a native touch on video geometry block and ignores its later events", () => {
    const { controller, sent, overlay, channels } = channelTouchTile(
      true,
      "video",
    );

    touchAt(overlay, "pointerDown", {
      clientX: 200,
      clientY: 300,
      buttons: 1,
    });
    controller.setVideoGeometryBlocked(true);

    expect(kinds(sent)).toEqual(["pointer:touchStart", "pointer:touchCancel"]);

    touchAt(overlay, "pointerMove", {
      clientX: 200,
      clientY: 340,
      buttons: 1,
    });
    controller.setVideoGeometryBlocked(false);
    touchAt(overlay, "pointerMove", {
      clientX: 200,
      clientY: 380,
      buttons: 1,
    });
    touchAt(overlay, "pointerUp", {
      clientX: 200,
      clientY: 380,
      buttons: 0,
    });

    expect(kinds(sent)).toEqual(["pointer:touchStart", "pointer:touchCancel"]);
    touchTap(overlay, 200, 300);

    expect(kinds(sent)).toEqual([
      "pointer:touchStart",
      "pointer:touchCancel",
      "pointer:touchStart",
      "pointer:touchEnd",
    ]);
    expect(channels.sends.map((send) => send.frame)).toEqual(sent);
  });

  it("does not replay a queued native contact after video geometry was blocked", () => {
    const mounted = mountController({
      readHostIsMac: () => null,
      readNativeTouch: () => true,
      readChannelTouch: () => true,
    });
    const channels = channelRecorder();
    paintVideo(mounted, 4);
    mounted.controller.setInputTransport(channels.transport);
    fireEvent.focus(mounted.imeInput);
    fireEvent(mounted.imeInput, insertTextEvent("held"));
    touchAt(mounted.overlay, "pointerDown", {
      clientX: 200,
      clientY: 300,
      buttons: 1,
    });

    mounted.controller.setVideoGeometryBlocked(true);
    touchAt(mounted.overlay, "pointerMove", {
      clientX: 200,
      clientY: 340,
      buttons: 1,
    });
    touchAt(mounted.overlay, "pointerUp", {
      clientX: 200,
      clientY: 340,
      buttons: 0,
    });
    mounted.controller.setVideoGeometryBlocked(false);
    mounted.controller.noteArmed(1);

    expect(
      mounted.sent.filter(
        (frame) => frame.kind === "pointer" && frame.touchId !== undefined,
      ),
    ).toEqual([]);
    expect(
      channels.sends.filter(
        ({ frame }) => frame.kind === "pointer" && frame.touchId !== undefined,
      ),
    ).toEqual([]);
  });

  it("sends owed mouse and key releases while blocking new presses", () => {
    const { controller, sent, overlay, imeInput, channels } = channelTouchTile(
      false,
      "video",
    );

    pointerDown(overlay);
    fireEvent.keyDown(imeInput, { key: "ArrowDown", code: "ArrowDown" });
    controller.setVideoGeometryBlocked(true);
    pointerUp(overlay);
    fireEvent.keyUp(imeInput, { key: "ArrowDown", code: "ArrowDown" });

    expect(kinds(sent)).toEqual([
      "pointer:down",
      "keyboard",
      "pointer:up",
      "keyboard",
    ]);
    expect(keyboardMarks(sent)).toEqual([
      "rawKeyDown:ArrowDown",
      "keyUp:ArrowDown",
    ]);
    const mouseLifts = sent.filter(
      (frame) => frame.kind === "pointer" && frame.type === "up",
    );
    expect(mouseLifts).toHaveLength(1);
    const mouseLift = mouseLifts[0];
    expect(mouseLift).toMatchObject({
      castSequence: null,
      viewportEpoch: null,
    });
    expect(mouseLift).not.toHaveProperty("focusTapId");
    expect(
      channels.sends.filter(
        ({ frame }) => frame.kind === "pointer" && frame.type === "up",
      ),
    ).toEqual([{ label: "input-reliable", frame: mouseLift }]);
    expect(mouseLift).toMatchObject({ normalizedX: 0.25, normalizedY: 0.5 });

    const beforeBlockedPress = sent.length;
    pointerDown(overlay);
    fireEvent.keyDown(imeInput, { key: "ArrowUp", code: "ArrowUp" });
    pointerUp(overlay);
    fireEvent.keyUp(imeInput, { key: "ArrowUp", code: "ArrowUp" });

    expect(sent.slice(beforeBlockedPress)).toEqual([]);
  });

  it("sends a still picture's touch tap on both and keeps its stamp, while a mouse click stays on the socket", () => {
    const { sent, overlay, channels } = channelTouchTile(true, "still");

    touchTap(overlay, 200, 300);

    expect(kinds(sent)).toEqual(["pointer:touchStart", "pointer:touchEnd"]);
    expect(channels.sends.map((send) => send.label)).toEqual([
      "input-reliable",
      "input-reliable",
    ]);
    expect(channels.sends.map((send) => send.frame)).toEqual(sent);
    expect(channels.sends).toMatchObject([
      { frame: { castSequence: 7 } },
      { frame: { castSequence: 7 } },
    ]);

    const onChannel = channels.sends.length;
    pointerDown(overlay);
    pointerUp(overlay);

    expect(kinds(sent.slice(2))).toEqual(["pointer:down", "pointer:up"]);
    expect(channels.sends).toHaveLength(onChannel);
  });

  it("keeps every seq on the socket once, in order, when the channel closes mid-gesture", () => {
    const { sent, overlay, channels } = channelTouchTile(true, "video");

    touchAt(overlay, "pointerDown", { clientX: 200, clientY: 300, buttons: 1 });
    channels.open = false;
    touchAt(overlay, "pointerMove", { clientX: 200, clientY: 340, buttons: 1 });
    touchAt(overlay, "pointerMove", { clientX: 200, clientY: 380, buttons: 1 });
    touchAt(overlay, "pointerUp", { clientX: 200, clientY: 380, buttons: 0 });
    channels.open = true;
    touchTap(overlay, 200, 300);

    expect(kinds(sent)).toEqual([
      "pointer:touchStart",
      "pointer:touchMove",
      "pointer:touchMove",
      "pointer:touchEnd",
      "pointer:touchStart",
      "pointer:touchEnd",
    ]);
    expect(sent.map(frameSeq)).toEqual([0, 1, 2, 3, 4, 5]);
    expect(kinds(channels.sends.map((send) => send.frame))).toEqual([
      "pointer:touchStart",
    ]);
  });

  it("holds the channel back until the host acks the last socket-only frame of the gesture", () => {
    const mounted = mountController({
      readHostIsMac: () => null,
      readNativeTouch: () => true,
      readChannelTouch: () => true,
    });
    const { controller, sent, overlay } = mounted;
    const channels = channelRecorder();
    paintVideo(mounted, 4);
    armViaGesture(mounted, 1);

    touchAt(overlay, "pointerDown", { clientX: 200, clientY: 300, buttons: 1 });
    touchAt(overlay, "pointerMove", { clientX: 200, clientY: 340, buttons: 1 });
    controller.setInputTransport(channels.transport);
    touchAt(overlay, "pointerMove", { clientX: 200, clientY: 380, buttons: 1 });

    expect(sent.map(frameSeq)).toEqual([0, 1, 2]);
    expect(channels.sends).toEqual([]);

    controller.noteInputAck(1, 2);
    touchAt(overlay, "pointerUp", { clientX: 200, clientY: 380, buttons: 0 });

    expect(sent.map(frameSeq)).toEqual([0, 1, 2, 3]);
    expect(channels.sends.map((send) => send.label)).toEqual([
      "input-reliable",
    ]);
    expect(channels.sends.map((send) => send.frame)).toEqual(sent.slice(3));
  });

  it.each(["video", "still"] as const)(
    "keeps touch on the socket alone on a %s plane when the host does not read it from the channel",
    (plane) => {
      const { sent, overlay, channels } = channelTouchTile(false, plane);

      touchTap(overlay, 200, 300);
      touchDrag(overlay);

      expect(sent.map(frameSeq)).toEqual([0, 1, 2, 3, 4, 5]);
      expect(channels.sends).toEqual([]);
    },
  );
});

describe("input channel message size", () => {
  const TAP_POINT = { clientX: 200, clientY: 300 } as const;

  type ChannelTile = MountedController & {
    readonly channels: ChannelRecorder;
  };

  function channelTile(): ChannelTile {
    const mounted = mountController({
      readHostIsMac: () => null,
      readNativeTouch: () => true,
      readChannelTouch: () => true,
    });
    const channels = channelRecorder();
    paintVideo(mounted, 4);
    mounted.controller.setInputTransport(channels.transport);
    armViaGesture(mounted, 1);
    return { ...mounted, channels };
  }

  function typeText(mounted: MountedController, text: string): void {
    fireEvent(mounted.imeInput, insertTextEvent(text));
  }

  /**
   * The payload of one `insertText` of `text` as the channel receives it:
   * the limit that admits it exactly is that many bytes.
   */
  function textPayloadBytes(tile: ChannelTile, text: string): number {
    const before = tile.channels.sends.length;
    typeText(tile, text);
    const sent = tile.channels.sends[before];
    return new TextEncoder().encode(JSON.stringify(sent.frame)).length;
  }

  it("sends text one byte under the limit and exactly at it on the channel and the socket", () => {
    const tile = channelTile();
    // The probe's seq digits are those of the frames after it.
    const probeBytes = textPayloadBytes(tile, "a");
    tile.channels.maxBytes = probeBytes + 9;

    typeText(tile, "b".repeat(9));
    typeText(tile, "c".repeat(10));

    expect(tile.sent.map(frameSeq)).toEqual([0, 1, 2]);
    expect(tile.channels.sends.map((send) => send.label)).toEqual([
      "input-reliable",
      "input-reliable",
      "input-reliable",
    ]);
    expect(tile.channels.sends.map((send) => send.frame)).toEqual(tile.sent);
  });

  it("sends text one byte over the limit on the socket only, and keeps the channel off until the host's ack covers what followed", () => {
    const tile = channelTile();
    const probeBytes = textPayloadBytes(tile, "a");
    tile.channels.maxBytes = probeBytes + 9;

    typeText(tile, "d".repeat(11));
    // Later frames fit: it is the refused one that holds the channel off.
    tile.channels.maxBytes = Number.POSITIVE_INFINITY;
    completePrintableKey(tile.imeInput, "k", "KeyK");
    touchTap(tile.overlay, TAP_POINT.clientX, TAP_POINT.clientY);

    const textSeq = 1;
    expect(tile.sent.map(frameSeq)).toEqual(
      Array.from({ length: tile.sent.length }, (_, seq) => seq),
    );
    expect(tile.channels.sends).toHaveLength(1);

    // An ack of the oversized text alone leaves the key and the tap after it
    // unacked, so the next key still follows them on the socket.
    tile.controller.noteInputAck(1, textSeq);
    completePrintableKey(tile.imeInput, "m", "KeyM");
    expect(tile.channels.sends).toHaveLength(1);

    tile.controller.noteInputAck(1, tile.sent.length - 1);
    const before = tile.sent.length;
    completePrintableKey(tile.imeInput, "n", "KeyN");

    expect(
      kinds(tile.channels.sends.slice(1).map((send) => send.frame)),
    ).toEqual(["keyboard", "keyboard", "keyboard"]);
    expect(tile.sent.slice(before)).toEqual(
      tile.channels.sends.slice(1).map((send) => send.frame),
    );
  });

  it("keeps 8 MiB of three-byte text on the socket only, once, in order", () => {
    const tile = channelTile();
    tile.channels.maxBytes = 262_144;
    const text = "€".repeat(Math.ceil((8 * 1024 * 1024) / 3));
    expect(new TextEncoder().encode(text).length).toBeGreaterThan(
      8 * 1024 * 1024,
    );

    typeText(tile, text);
    completePrintableKey(tile.imeInput, "k", "KeyK");
    touchTap(tile.overlay, TAP_POINT.clientX, TAP_POINT.clientY);

    expect(tile.sent.map(frameSeq)).toEqual(
      Array.from({ length: tile.sent.length }, (_, seq) => seq),
    );
    expect(kinds(tile.sent)).toEqual([
      "insertText",
      "keyboard",
      "keyboard",
      "keyboard",
      "pointer:touchStart",
      "pointer:touchEnd",
    ]);
    const paste = tile.sent[0];
    expect(paste.kind).toBe("insertText");
    if (paste.kind === "insertText") {
      expect(paste.text.length).toBe(text.length);
      expect(paste.text === text).toBe(true);
    }
    expect(tile.channels.sends).toEqual([]);

    // Acking the oversized paste and the frames behind it re-enables the
    // channel for subsequent frames in order.
    const beforeResume = tile.sent.length;
    tile.controller.noteInputAck(1, beforeResume - 1);
    completePrintableKey(tile.imeInput, "m", "KeyM");
    touchTap(tile.overlay, TAP_POINT.clientX, TAP_POINT.clientY);

    expect(tile.sent.map(frameSeq)).toEqual(
      Array.from({ length: tile.sent.length }, (_, seq) => seq),
    );
    expect(kinds(tile.sent.slice(beforeResume))).toEqual([
      "keyboard",
      "keyboard",
      "keyboard",
      "pointer:touchStart",
      "pointer:touchEnd",
    ]);
    expect(tile.channels.sends.map((send) => send.frame)).toEqual(
      tile.sent.slice(beforeResume),
    );
  });

  it("puts every frame the channel accepted and then lost on the socket once, and sends the next frame there alone", () => {
    const tile = channelTile();

    touchTap(tile.overlay, TAP_POINT.clientX, TAP_POINT.clientY);
    typeText(tile, "lost");
    const accepted = tile.channels.sends.length;
    tile.channels.open = false;
    completePrintableKey(tile.imeInput, "k", "KeyK");

    expect(kinds(tile.sent.slice(0, accepted))).toEqual([
      "pointer:touchStart",
      "pointer:touchEnd",
      "insertText",
    ]);
    expect(tile.sent.map(frameSeq)).toEqual(
      Array.from({ length: tile.sent.length }, (_, seq) => seq),
    );
    expect(tile.channels.sends).toHaveLength(accepted);
    expect(tile.sent.slice(0, accepted)).toEqual(
      tile.channels.sends.map((send) => send.frame),
    );
    expect(tile.sent.slice(accepted).map((frame) => frame.kind)).toEqual([
      "keyboard",
      "keyboard",
      "keyboard",
    ]);
  });
});
