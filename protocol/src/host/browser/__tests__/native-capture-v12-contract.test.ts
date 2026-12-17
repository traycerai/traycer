import { describe, expect, it } from "vitest";
import {
  nativeCaptureOpenV10,
  nativeCaptureOpenV11,
  nativeCaptureOpenV12,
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
    expect(line.latestMinor).toBe(2);
    expect(line.versions[0]?.contract).toBe(nativeCaptureOpenV10);
    expect(line.versions[1]?.contract).toBe(nativeCaptureOpenV11);
    expect(line.versions[2]?.contract).toBe(nativeCaptureOpenV12);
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
