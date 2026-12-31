import { describe, expect, it, vi } from "vitest";
import type { NativeCaptureParams } from "@traycer/protocol/host/browser/contracts";
import type { BrowserFieldReaderSample } from "@traycer/protocol/host/browser/field-reader";
import type {
  NativeCaptureSource,
  NativeCaptureSourceSink,
} from "../../../browser-view/capture/native-capture-source";
import {
  NativeCaptureCoordinator,
  type NativeCaptureStart,
  type NativeCaptureStreamHandlers,
} from "../native-capture-coordinator";

vi.mock("../../../app/logger", () => ({
  log: { info: vi.fn(), warn: vi.fn() },
}));

const params: NativeCaptureParams = {
  quality: 80,
  maxFramesPerSecond: 30,
  maxWidth: 1280,
  maxHeight: 720,
};
const start = (
  registrationId: string,
  captureGeneration: number,
): NativeCaptureStart => ({
  sessionId: "session",
  tabId: "tab",
  registrationId,
  captureGeneration,
  captureToken: `capture-token-fixture-${captureGeneration}`,
  params,
});

function setup() {
  const sinks = new Map<number, NativeCaptureSourceSink>();
  const handlers = new Map<number, NativeCaptureStreamHandlers>();
  const closed: number[] = [];
  const reported: Array<{ generation: number; reason: string }> = [];
  const frames: number[] = [];
  const drawStates: string[] = [];
  const fieldObservationModes: Array<{
    enabled: boolean;
    observationGeneration: number;
  }> = [];
  const fieldReports = new Map<
    string,
    (sample: BrowserFieldReaderSample, observationGeneration: number) => void
  >();
  const sentFieldSamples: Array<{
    sample: BrowserFieldReaderSample;
    observationGeneration: number;
  }> = [];
  let sourceStarts = 0;
  const coordinator = new NativeCaptureCoordinator({
    canCapture: () => true,
    createSource: (binding) => ({
      enableTextField: (report, ready) => {
        fieldReports.set(binding.registrationId, report);
        ready(true);
      },
      setTextFieldObservation: (enabled, observationGeneration) =>
        fieldObservationModes.push({ enabled, observationGeneration }),
      start: (_params, sink) => {
        sourceStarts += 1;
        sinks.set(Number(binding.registrationId.split("-")[1]), sink);
      },
      configure: () => undefined,
      stop: () => undefined,
      settledNavigationGeneration: () => null,
      documentGeneration: () => null,
      newestViewGeneration: () => null,
    }),
    openStream: (capture, streamHandlers) => {
      handlers.set(capture.captureGeneration, streamHandlers);
      return {
        sendFrame: () => {
          frames.push(capture.captureGeneration);
        },
        sendDrawState: (report) => {
          drawStates.push(report.state);
        },
        sendTextField: (sample, observationGeneration) => {
          sentFieldSamples.push({ sample, observationGeneration });
        },
        close: () => {
          closed.push(capture.captureGeneration);
        },
      };
    },
    reportStopped: (capture, reason) =>
      reported.push({ generation: capture.captureGeneration, reason }),
    maxFrameBytes: 2_000_000,
    now: () => 0,
  });
  return {
    coordinator,
    sinks,
    handlers,
    closed,
    reported,
    frames,
    drawStates,
    fieldObservationModes,
    fieldReports,
    sentFieldSamples,
    sourceStarts: () => sourceStarts,
  };
}

describe("NativeCaptureCoordinator", () => {
  it("forwards field observation generations from stream control through source reports", () => {
    const h = setup();
    const capture = start("registration-1", 2);
    h.coordinator.handleStart(capture);
    const handlers = h.handlers.get(2);
    if (handlers === undefined) throw new Error("expected stream handlers");

    handlers.onTextFieldEnabled?.();
    handlers.onTextFieldObservation?.(true, 13);
    const fieldSample: BrowserFieldReaderSample = {
      documentToken: "document-token",
      sampleSeq: 4,
      targetToken: null,
      mode: "keys",
      inputType: "",
      inputMode: null,
      enterKeyHint: null,
      autocapitalize: null,
      autocorrect: null,
      spellcheck: null,
      multiline: false,
      text: "",
      windowStart: 0,
      selectionStart: 0,
      selectionEnd: 0,
      composingStart: null,
      composingEnd: null,
      rect: null,
      caret: null,
    };
    h.fieldReports.get("registration-1")?.(fieldSample, 13);

    expect(h.fieldObservationModes).toEqual([
      { enabled: true, observationGeneration: 13 },
    ]);
    expect(h.sentFieldSamples).toEqual([
      { sample: fieldSample, observationGeneration: 13 },
    ]);
  });

  it("drops a replay after its generation has stopped", () => {
    const h = setup();
    h.coordinator.handleStart(start("registration-1", 1));
    h.coordinator.handleStop({
      sessionId: "session",
      tabId: "tab",
      registrationId: "registration-1",
      captureGeneration: 1,
    });
    h.coordinator.handleStart(start("registration-2", 1));
    expect(h.coordinator.isCapturing(start("registration-2", 1))).toBe(false);
    expect(h.closed).toEqual([1]);
  });

  it("ends the previous producer when a newer generation starts on another registration", () => {
    const h = setup();
    h.coordinator.handleStart(start("registration-1", 2));
    h.coordinator.handleStart(start("registration-2", 3));
    expect(h.closed).toEqual([2]);
    expect(h.reported).toEqual([]);
    expect(h.coordinator.isCapturing(start("registration-2", 3))).toBe(true);
  });

  it("ignores an ended callback from a superseded generation", () => {
    const h = setup();
    h.coordinator.handleStart(start("registration-1", 2));
    const oldHandlers = h.handlers.get(2);
    h.coordinator.handleStart(start("registration-2", 3));
    oldHandlers?.onEnded(true);
    expect(h.coordinator.isCapturing(start("registration-2", 3))).toBe(true);
    expect(h.reported).toEqual([]);
  });

  it("stops only the matching registration and generation", () => {
    const h = setup();
    h.coordinator.handleStart(start("registration-1", 2));
    h.coordinator.handleStart(start("registration-2", 3));
    h.coordinator.handleStop({
      sessionId: "session",
      tabId: "tab",
      registrationId: "registration-1",
      captureGeneration: 2,
    });
    h.coordinator.handleStop({
      sessionId: "session",
      tabId: "tab",
      registrationId: "registration-1",
      captureGeneration: 3,
    });
    expect(h.coordinator.isCapturing(start("registration-2", 3))).toBe(true);
    h.coordinator.handleStop({
      sessionId: "session",
      tabId: "tab",
      registrationId: "registration-2",
      captureGeneration: 3,
    });
    expect(h.coordinator.isCapturing(start("registration-2", 3))).toBe(false);
  });

  it("retires only the named binding and reports guest_gone", () => {
    const h = setup();
    h.coordinator.handleStart(start("registration-1", 1));
    h.coordinator.retireBinding({
      sessionId: "session",
      tabId: "tab",
      registrationId: "other",
    });
    expect(h.coordinator.isCapturing(start("registration-1", 1))).toBe(true);
    h.coordinator.retireBinding({
      sessionId: "session",
      tabId: "tab",
      registrationId: "registration-1",
    });
    expect(h.reported).toEqual([{ generation: 1, reason: "guest_gone" }]);
  });

  it("retires all captures without reporting them stopped", () => {
    const h = setup();
    h.coordinator.handleStart(start("registration-1", 1));
    h.coordinator.retireAll();
    expect(h.reported).toEqual([]);
    expect(h.closed).toEqual([1]);
  });

  it("reports a source failure with its failure reason", () => {
    const h = setup();
    h.coordinator.handleStart(start("registration-1", 2));
    h.handlers.get(2)?.onOpened();
    h.sinks.get(1)?.failed("capture_failed");
    expect(h.reported).toEqual([{ generation: 2, reason: "capture_failed" }]);
  });

  it("reports an errored stream as capture_failed", () => {
    const h = setup();
    h.coordinator.handleStart(start("registration-1", 1));
    h.handlers.get(1)?.onEnded(true);
    expect(h.reported).toEqual([{ generation: 1, reason: "capture_failed" }]);
  });

  it("drops a frame arriving after its generation ends", () => {
    const h = setup();
    h.coordinator.handleStart(start("registration-1", 1));
    h.handlers.get(1)?.onOpened();
    h.handlers.get(1)?.onEnded(true);
    h.sinks.get(1)?.frame({
      jpeg: new Uint8Array([1]),
      metadata: {
        offsetTop: 0,
        pageScaleFactor: 1,
        deviceWidth: 1,
        deviceHeight: 1,
        scrollOffsetX: 0,
        scrollOffsetY: 0,
        timestamp: 0,
      },
      logicalViewport: { width: 1, height: 1, dpr: 1 },
      navigationGeneration: 0,
      viewGeneration: 0,
    });
    expect(h.frames).toEqual([]);
    expect(h.reported).toEqual([{ generation: 1, reason: "capture_failed" }]);
  });

  it("ignores an ack arriving after its generation ends", () => {
    const h = setup();
    h.coordinator.handleStart(start("registration-1", 1));
    h.handlers.get(1)?.onOpened();
    h.sinks.get(1)?.frame({
      jpeg: new Uint8Array([1]),
      metadata: {
        offsetTop: 0,
        pageScaleFactor: 1,
        deviceWidth: 1,
        deviceHeight: 1,
        scrollOffsetX: 0,
        scrollOffsetY: 0,
        timestamp: 0,
      },
      logicalViewport: { width: 1, height: 1, dpr: 1 },
      navigationGeneration: 0,
      viewGeneration: 0,
    });
    h.handlers.get(1)?.onEnded(true);
    h.handlers.get(1)?.onAck(0);
    expect(h.frames).toEqual([1]);
  });

  it("drops a draw-state update arriving after its generation ends", () => {
    const h = setup();
    h.coordinator.handleStart(start("registration-1", 1));
    h.handlers.get(1)?.onOpened();
    h.handlers.get(1)?.onEnded(true);
    const statesAtEnd = h.drawStates.length;
    h.sinks.get(1)?.drawState("blocked");
    expect(h.drawStates).toHaveLength(statesAtEnd);
  });

  it("waits for the capture socket to open before starting its source", () => {
    const h = setup();
    h.coordinator.handleStart(start("registration-1", 1));

    expect(h.sourceStarts()).toBe(0);
    expect(h.drawStates).toEqual([]);
    expect(h.frames).toEqual([]);

    h.handlers.get(1)?.onOpened();
    expect(h.sourceStarts()).toBe(1);
    expect(h.drawStates).toEqual(["drawing"]);

    h.sinks.get(1)?.frame({
      jpeg: new Uint8Array([1]),
      metadata: {
        offsetTop: 0,
        pageScaleFactor: 1,
        deviceWidth: 1,
        deviceHeight: 1,
        scrollOffsetX: 0,
        scrollOffsetY: 0,
        timestamp: 0,
      },
      logicalViewport: { width: 1, height: 1, dpr: 1 },
      navigationGeneration: 0,
      viewGeneration: 0,
    });
    expect(h.frames).toEqual([1]);
  });
});
