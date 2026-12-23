import { describe, expect, it } from "vitest";
import {
  NATIVE_CAPTURE_VIDEO_HELPER_MAX_ERROR_LENGTH,
  NATIVE_CAPTURE_VIDEO_HELPER_MAX_REASON_LENGTH,
  NATIVE_CAPTURE_VIDEO_HELPER_MINOR,
  nativeCaptureOpenV10,
  nativeCaptureOpenV11,
  nativeCaptureOpenV12,
  nativeCaptureOpenV13,
} from "@traycer/protocol/host/browser/native-capture";
import { browserScreencastServerFrameSchema } from "@traycer/protocol/host/browser/contracts";
import { browserFieldReaderSampleSchema } from "@traycer/protocol/host/browser/field-reader";
import { hostStreamRpcRegistry } from "@traycer/protocol/host/registry";

const fieldSample = {
  documentToken: "document-1",
  sampleSeq: 0,
  targetToken: "field-1",
  mode: "mirrored",
  inputType: "text",
  inputMode: null,
  enterKeyHint: "next",
  autocapitalize: "sentences",
  autocorrect: true,
  spellcheck: true,
  multiline: false,
  text: "hello",
  windowStart: 0,
  selectionStart: 5,
  selectionEnd: 5,
  composingStart: null,
  composingEnd: null,
  rect: { x: 4, y: 8, width: 120, height: 24 },
  caret: null,
} as const;

describe("nativeCapture.open@1.2 field mirror contract", () => {
  it("registers 1.2 after the frozen 1.0 and 1.1 lines", () => {
    const line = hostStreamRpcRegistry["nativeCapture.open"][1];
    expect(line.latestMinor).toBe(3);
    expect(line.versions[0]?.contract).toBe(nativeCaptureOpenV10);
    expect(line.versions[1]?.contract).toBe(nativeCaptureOpenV11);
    expect(line.versions[2]?.contract).toBe(nativeCaptureOpenV12);
    expect(line.versions[3]?.contract).toBe(nativeCaptureOpenV13);
    expect(nativeCaptureOpenV12.schemaVersion).toEqual({ major: 1, minor: 2 });
  });

  it("requires a positive observation generation for native field samples", () => {
    const ready = {
      kind: "textFieldReady",
      hasBinaryPayload: false,
      captureGeneration: 4,
      supported: true,
    } as const;
    const sample = {
      kind: "textField",
      hasBinaryPayload: false,
      captureGeneration: 4,
      observationGeneration: 1,
      ...fieldSample,
    } as const;

    const noTargetSample = {
      ...sample,
      observationGeneration: 2,
      targetToken: null,
      text: "",
      selectionStart: 0,
      selectionEnd: 0,
      rect: null,
      caret: null,
    } as const;

    for (const frame of [ready, sample]) {
      expect(
        nativeCaptureOpenV10.clientFrameSchema.safeParse(frame).success,
      ).toBe(false);
      expect(
        nativeCaptureOpenV11.clientFrameSchema.safeParse(frame).success,
      ).toBe(false);
    }
    for (const frame of [ready, sample, noTargetSample]) {
      expect(nativeCaptureOpenV12.clientFrameSchema.parse(frame)).toEqual(
        frame,
      );
    }

    const { observationGeneration: _observationGeneration, ...unversioned } =
      sample;
    void _observationGeneration;
    for (const invalid of [
      unversioned,
      { ...sample, observationGeneration: 0 },
      { ...sample, observationGeneration: -1 },
      { ...sample, observationGeneration: 1.5 },
      { ...sample, unexpected: true },
    ]) {
      expect(
        nativeCaptureOpenV12.clientFrameSchema.safeParse(invalid).success,
      ).toBe(false);
    }

    expect(
      nativeCaptureOpenV12.clientFrameSchema.safeParse({
        ...sample,
        text: "x".repeat(2001),
      }).success,
    ).toBe(false);
  });

  it("requires a positive observation generation for observation changes", () => {
    const observationBase = {
      kind: "setTextFieldObservation",
      hasBinaryPayload: false,
    } as const;
    const observations = [
      { ...observationBase, enabled: true, observationGeneration: 3 },
      { ...observationBase, enabled: false, observationGeneration: 4 },
    ] as const;

    for (const observation of observations) {
      expect(
        nativeCaptureOpenV10.serverFrameSchema.safeParse(observation).success,
      ).toBe(false);
      expect(
        nativeCaptureOpenV11.serverFrameSchema.safeParse(observation).success,
      ).toBe(false);
      expect(nativeCaptureOpenV12.serverFrameSchema.parse(observation)).toEqual(
        observation,
      );
    }

    const enabled = observations[0];
    const { observationGeneration: _observationGeneration, ...unversioned } =
      enabled;
    void _observationGeneration;
    for (const invalid of [
      unversioned,
      { ...enabled, observationGeneration: 0 },
      { ...enabled, observationGeneration: -1 },
      { ...enabled, observationGeneration: 2.5 },
      { ...enabled, unexpected: true },
    ]) {
      expect(
        nativeCaptureOpenV12.serverFrameSchema.safeParse(invalid).success,
      ).toBe(false);
    }
  });

  it("keeps observation generations at the native carrier boundary", () => {
    expect(browserFieldReaderSampleSchema.parse(fieldSample)).toEqual(
      fieldSample,
    );
    expect(
      browserFieldReaderSampleSchema.safeParse({
        ...fieldSample,
        observationGeneration: 1,
      }).success,
    ).toBe(false);

    const viewerFrame = {
      kind: "textField",
      hasBinaryPayload: false,
      ...fieldSample,
      appliedSeq: 0,
      refusedSeq: null,
    } as const;
    expect(browserScreencastServerFrameSchema.parse(viewerFrame)).toEqual(
      viewerFrame,
    );
    expect(
      browserScreencastServerFrameSchema.safeParse({
        ...viewerFrame,
        observationGeneration: 1,
      }).success,
    ).toBe(false);
  });
});

describe("nativeCapture.open@1.3 video helper contract", () => {
  it("parses all 1.3 video-helper server and client frames while frozen 1.2 rejects them", () => {
    expect(NATIVE_CAPTURE_VIDEO_HELPER_MINOR).toBe(3);
    expect(nativeCaptureOpenV13.schemaVersion).toEqual({ major: 1, minor: 3 });
    expect(
      nativeCaptureOpenV13.clientFrameSchema.safeParse({
        kind: "pageScale",
        hasBinaryPayload: false,
        captureGeneration: 1,
        navigationGeneration: 0,
        pageScaleFactor: 1.5,
      }).success,
    ).toBe(true);

    const serverFrames = [
      {
        kind: "videoHelperOpen",
        hasBinaryPayload: false,
        helperId: "vh-1",
        url: "http://127.0.0.1:7777/browser-helper",
      },
      {
        kind: "videoHelperCdpSend",
        hasBinaryPayload: false,
        helperId: "vh-1",
        callId: 1,
        method: "Runtime.evaluate",
        params: { expression: "1 + 1" },
      },
      {
        kind: "videoHelperCdpSend",
        hasBinaryPayload: false,
        helperId: "vh-1",
        callId: 2,
        method: "Runtime.enable",
        params: {},
      },
      {
        kind: "videoHelperCdpSend",
        hasBinaryPayload: false,
        helperId: "vh-1",
        callId: 3,
        method: "Runtime.addBinding",
        params: { name: "traycerHelperInput" },
      },
      {
        kind: "videoHelperRepaint",
        hasBinaryPayload: false,
        helperId: "vh-1",
      },
      {
        kind: "videoHelperClose",
        hasBinaryPayload: false,
        helperId: "vh-1",
      },
    ] as const;

    for (const frame of serverFrames) {
      expect(nativeCaptureOpenV13.serverFrameSchema.parse(frame)).toEqual(
        frame,
      );
      expect(
        nativeCaptureOpenV12.serverFrameSchema.safeParse(frame).success,
      ).toBe(false);
    }

    const clientFrames = [
      {
        kind: "videoHelperOpened",
        hasBinaryPayload: false,
        captureGeneration: 4,
        helperId: "vh-1",
        ok: true,
        error: null,
      },
      {
        kind: "videoHelperCdpResult",
        hasBinaryPayload: false,
        captureGeneration: 4,
        helperId: "vh-1",
        callId: 1,
        ok: true,
        result: { value: 2 },
        error: null,
      },
      {
        kind: "videoHelperCdpEvent",
        hasBinaryPayload: false,
        captureGeneration: 4,
        helperId: "vh-1",
        method: "Runtime.bindingCalled",
        params: { name: "traycerHelperInput", payload: "1\n{}" },
      },
      {
        kind: "videoHelperClosed",
        hasBinaryPayload: false,
        captureGeneration: 4,
        helperId: "vh-1",
        reason: "render-process-gone:crashed",
      },
    ] as const;

    for (const frame of clientFrames) {
      expect(nativeCaptureOpenV13.clientFrameSchema.parse(frame)).toEqual(
        frame,
      );
      expect(
        nativeCaptureOpenV12.clientFrameSchema.safeParse(frame).success,
      ).toBe(false);
    }

    const v12ServerFrame = {
      kind: "setTextFieldObservation",
      hasBinaryPayload: false,
      enabled: true,
      observationGeneration: 1,
    } as const;
    const v12ClientFrame = {
      kind: "textFieldReady",
      hasBinaryPayload: false,
      captureGeneration: 4,
      supported: true,
    } as const;
    expect(
      nativeCaptureOpenV12.serverFrameSchema.parse(v12ServerFrame),
    ).toEqual(v12ServerFrame);
    expect(
      nativeCaptureOpenV12.clientFrameSchema.parse(v12ClientFrame),
    ).toEqual(v12ClientFrame);
  });

  it("rejects non-allowlisted CDP methods and oversized error/reason strings", () => {
    for (const method of [
      "Page.navigate",
      "Input.dispatchMouseEvent",
      "DOM.getDocument",
    ]) {
      expect(
        nativeCaptureOpenV13.serverFrameSchema.safeParse({
          kind: "videoHelperCdpSend",
          hasBinaryPayload: false,
          helperId: "vh-1",
          callId: 1,
          method,
          params: {},
        }).success,
      ).toBe(false);
    }

    const maxError = "e".repeat(NATIVE_CAPTURE_VIDEO_HELPER_MAX_ERROR_LENGTH);
    const oversizedError = "e".repeat(
      NATIVE_CAPTURE_VIDEO_HELPER_MAX_ERROR_LENGTH + 1,
    );
    const maxReason = "r".repeat(NATIVE_CAPTURE_VIDEO_HELPER_MAX_REASON_LENGTH);
    const oversizedReason = "r".repeat(
      NATIVE_CAPTURE_VIDEO_HELPER_MAX_REASON_LENGTH + 1,
    );

    expect(
      nativeCaptureOpenV13.clientFrameSchema.safeParse({
        kind: "videoHelperOpened",
        hasBinaryPayload: false,
        captureGeneration: 1,
        helperId: "vh-1",
        ok: false,
        error: maxError,
      }).success,
    ).toBe(true);
    expect(
      nativeCaptureOpenV13.clientFrameSchema.safeParse({
        kind: "videoHelperOpened",
        hasBinaryPayload: false,
        captureGeneration: 1,
        helperId: "vh-1",
        ok: false,
        error: oversizedError,
      }).success,
    ).toBe(false);

    expect(
      nativeCaptureOpenV13.clientFrameSchema.safeParse({
        kind: "videoHelperCdpResult",
        hasBinaryPayload: false,
        captureGeneration: 1,
        helperId: "vh-1",
        callId: 1,
        ok: false,
        result: null,
        error: maxError,
      }).success,
    ).toBe(true);
    expect(
      nativeCaptureOpenV13.clientFrameSchema.safeParse({
        kind: "videoHelperCdpResult",
        hasBinaryPayload: false,
        captureGeneration: 1,
        helperId: "vh-1",
        callId: 1,
        ok: false,
        result: null,
        error: oversizedError,
      }).success,
    ).toBe(false);

    expect(
      nativeCaptureOpenV13.clientFrameSchema.safeParse({
        kind: "videoHelperClosed",
        hasBinaryPayload: false,
        captureGeneration: 1,
        helperId: "vh-1",
        reason: maxReason,
      }).success,
    ).toBe(true);
    expect(
      nativeCaptureOpenV13.clientFrameSchema.safeParse({
        kind: "videoHelperClosed",
        hasBinaryPayload: false,
        captureGeneration: 1,
        helperId: "vh-1",
        reason: oversizedReason,
      }).success,
    ).toBe(false);
  });
});
