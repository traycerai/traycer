import { describe, expect, it } from "vitest";
import {
  nativeCaptureOpenV10,
  nativeCaptureOpenV11,
  nativeCaptureOpenV12,
} from "@traycer/protocol/host/browser/native-capture";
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

  it("admits ready and field samples only at 1.2, with the shared sample shape", () => {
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
      ...fieldSample,
    } as const;

    for (const frame of [ready, sample]) {
      expect(
        nativeCaptureOpenV10.clientFrameSchema.safeParse(frame).success,
      ).toBe(false);
      expect(
        nativeCaptureOpenV11.clientFrameSchema.safeParse(frame).success,
      ).toBe(false);
      expect(nativeCaptureOpenV12.clientFrameSchema.parse(frame)).toEqual(
        frame,
      );
    }
    expect(
      nativeCaptureOpenV12.clientFrameSchema.safeParse({
        ...sample,
        text: "x".repeat(2001),
      }).success,
    ).toBe(false);
    expect(
      nativeCaptureOpenV12.clientFrameSchema.safeParse({
        ...sample,
        privateValue: "secret",
      }).success,
    ).toBe(false);
  });

  it("gates remote text-field observation on the host-to-desktop 1.2 line", () => {
    const observation = {
      kind: "setTextFieldObservation",
      hasBinaryPayload: false,
      enabled: true,
    } as const;
    expect(
      nativeCaptureOpenV10.serverFrameSchema.safeParse(observation).success,
    ).toBe(false);
    expect(
      nativeCaptureOpenV11.serverFrameSchema.safeParse(observation).success,
    ).toBe(false);
    expect(nativeCaptureOpenV12.serverFrameSchema.parse(observation)).toEqual(
      observation,
    );
  });
});
