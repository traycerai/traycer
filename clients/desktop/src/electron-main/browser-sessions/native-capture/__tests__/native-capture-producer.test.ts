import { afterEach, describe, expect, it, vi } from "vitest";
import type { NativeCaptureParams } from "@traycer/protocol/host/browser/contracts";
import { NATIVE_CAPTURE_HEARTBEAT_INTERVAL_MS } from "@traycer/protocol/host/browser/native-capture";
import type {
  NativeCaptureSource,
  NativeCaptureSourceSink,
  NativeCaptureSourceFrame,
} from "../../../browser-view/capture/native-capture-source";
import {
  NativeCaptureProducer,
  type NativeCaptureFrameHeader,
} from "../native-capture-producer";

vi.mock("../../../app/logger", () => ({
  log: { info: vi.fn(), warn: vi.fn() },
}));

const frame = (id: number): NativeCaptureSourceFrame => ({
  jpeg: new Uint8Array([id]),
  metadata: {
    offsetTop: 0,
    pageScaleFactor: 1,
    deviceWidth: id,
    deviceHeight: 1,
    scrollOffsetX: 0,
    scrollOffsetY: 0,
    timestamp: id,
  },
  logicalViewport: { width: id, height: 1, dpr: 1 },
  navigationGeneration: id * 10,
  viewGeneration: id * 100,
});
const params: NativeCaptureParams = {
  quality: 80,
  maxFramesPerSecond: 60,
  maxWidth: 1280,
  maxHeight: 720,
};

const producers: NativeCaptureProducer[] = [];

function setup(maxFrameBytes: number, captureParams: NativeCaptureParams) {
  let sink: NativeCaptureSourceSink | null = null;
  const sent: Array<{ header: NativeCaptureFrameHeader; bytes: Uint8Array }> =
    [];
  const drawStates: string[] = [];
  const source: NativeCaptureSource = {
    start: (_params, nextSink) => {
      sink = nextSink;
    },
    configure: () => undefined,
    stop: () => undefined,
    settledNavigationGeneration: () => null,
    documentGeneration: () => null,
    newestViewGeneration: () => null,
  };
  const producer = new NativeCaptureProducer({
    captureGeneration: 7,
    params: captureParams,
    maxFrameBytes,
    source,
    output: {
      sendFrame: (header, bytes) => sent.push({ header, bytes }),
      sendDrawState: (report) => drawStates.push(report.state),
    },
    onFailed: () => undefined,
    now: () => Date.now(),
  });
  producers.push(producer);
  producer.start();
  return {
    producer,
    sent,
    drawStates,
    frame: (id: number) => sink?.frame(frame(id)),
    oversized: () =>
      sink?.frame({ ...frame(20), jpeg: new Uint8Array([20, 21]) }),
    setDraw: (state: "drawing" | "blocked") => sink?.drawState(state),
  };
}

afterEach(() => {
  for (const producer of producers.splice(0)) producer.stop();
  vi.useRealTimers();
});

describe("NativeCaptureProducer", () => {
  it("keeps two frames in flight and retains only the newest queued frame, with its own navigation generation", () => {
    vi.useFakeTimers();
    const h = setup(10, params);
    h.frame(1);
    vi.advanceTimersByTime(17);
    h.frame(2);
    h.frame(3);
    h.frame(4);
    expect(h.sent.map((item) => item.header.sequence)).toEqual([0, 1]);
    h.producer.handleAck(0);
    vi.advanceTimersByTime(17);
    expect(h.sent.map((item) => item.header.sequence)).toEqual([0, 1, 2]);
    expect(h.sent[2]?.bytes).toEqual(new Uint8Array([4]));
    expect(h.sent.map((item) => item.header.navigationGeneration)).toEqual([
      10, 20, 40,
    ]);
    expect(h.sent.map((item) => item.header.viewGeneration)).toEqual([
      100, 200, 400,
    ]);
  });

  it("drops a queued pre-block frame when drawing becomes blocked", () => {
    vi.useFakeTimers();
    const h = setup(10, params);
    h.frame(1);
    vi.advanceTimersByTime(17);
    h.frame(2);
    h.frame(3);
    expect(h.sent.map((item) => item.header.sequence)).toEqual([0, 1]);

    h.setDraw("blocked");
    h.producer.handleAck(0);
    vi.advanceTimersByTime(17);

    expect(h.sent.map((item) => item.header.sequence)).toEqual([0, 1]);
  });

  it("drops frames offered while drawing is blocked", () => {
    const h = setup(10, params);
    h.setDraw("blocked");
    h.frame(1);
    expect(h.sent).toEqual([]);
  });

  it("ignores acknowledgements for unsent or already acknowledged sequences", () => {
    vi.useFakeTimers();
    const h = setup(10, params);
    h.frame(1);
    vi.advanceTimersByTime(17);
    h.frame(2);
    h.frame(3);
    h.producer.handleAck(2);
    expect(h.sent.map((item) => item.header.sequence)).toEqual([0, 1]);
    vi.advanceTimersByTime(17);
    expect(h.sent.map((item) => item.header.sequence)).toEqual([0, 1]);
    h.producer.handleAck(0);
    expect(h.sent.map((item) => item.header.sequence)).toEqual([0, 1, 2]);
    h.producer.handleAck(0);
    expect(h.sent.map((item) => item.header.sequence)).toEqual([0, 1, 2]);
  });

  it("waits for the configured frame spacing", () => {
    vi.useFakeTimers();
    const h = setup(10, params);
    h.frame(1);
    h.frame(2);
    vi.advanceTimersByTime(16);
    expect(h.sent).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(h.sent).toHaveLength(2);
  });

  it("uses a faster frame rate for an already queued frame after configure", () => {
    vi.useFakeTimers();
    const h = setup(10, { ...params, maxFramesPerSecond: 1 });
    h.frame(1);
    vi.advanceTimersByTime(1);
    h.frame(2);

    vi.advanceTimersByTime(4);
    h.producer.configure({ ...params, maxFramesPerSecond: 60 });
    vi.advanceTimersByTime(12);

    expect(h.sent.map((item) => item.bytes)).toEqual([
      new Uint8Array([1]),
      new Uint8Array([2]),
    ]);
  });

  it("drops frames larger than the configured byte limit", () => {
    const h = setup(1, params);
    h.oversized();
    expect(h.sent).toEqual([]);
  });

  it("reports the initial draw state and each actual draw-state change", () => {
    const h = setup(10, params);
    h.setDraw("blocked");
    h.setDraw("blocked");
    h.setDraw("drawing");
    expect(h.drawStates).toEqual(["drawing", "blocked", "drawing"]);
  });

  it("repeats the draw state after a heartbeat interval without a frame", () => {
    vi.useFakeTimers();
    const h = setup(10, params);
    vi.advanceTimersByTime(NATIVE_CAPTURE_HEARTBEAT_INTERVAL_MS);
    expect(h.drawStates).toEqual(["drawing", "drawing"]);
  });

  it("does not report draw state after stop", () => {
    vi.useFakeTimers();
    const h = setup(10, params);
    h.producer.stop();
    vi.advanceTimersByTime(NATIVE_CAPTURE_HEARTBEAT_INTERVAL_MS * 2);
    h.setDraw("blocked");
    expect(h.drawStates).toEqual(["drawing"]);
  });

  it("starts each producer's frame sequence at zero", () => {
    const first = setup(10, params);
    first.frame(1);
    const second = setup(10, params);
    second.frame(1);
    expect(first.sent[0]?.header.sequence).toBe(0);
    expect(second.sent[0]?.header.sequence).toBe(0);
  });
});
