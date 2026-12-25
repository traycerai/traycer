import { describe, expect, it } from "vitest";
import {
  BROWSER_SCREENCAST_RENEWED_SERVERS_MINOR,
  browserScreencastV28,
  browserScreencastV29,
  browserScreencastV210,
  browserScreencastV211,
} from "@traycer/protocol/host/browser/contracts";
import { hostStreamRpcRegistry } from "@traycer/protocol/host/registry";

const arm = { kind: "arm", hasBinaryPayload: false, armEpoch: 1 } as const;

const resumeArm = {
  ...arm,
  resumeField: { documentToken: "document-1", targetToken: "field-1" },
} as const;

const preArm = { ...arm, kind: "preArm" } as const;

const mouseMove = {
  kind: "pointer",
  hasBinaryPayload: false,
  armEpoch: 1,
  seq: 0,
  type: "move",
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
} as const;

const touchMove = {
  ...mouseMove,
  type: "touchMove",
  touchId: 0,
  clientTimeMs: 5,
} as const;

describe("browser.screencast@2.10 pinch contract", () => {
  it("registers 2.10 on the 2.x line, below the latest minor", () => {
    const line = hostStreamRpcRegistry["browser.screencast"][2];
    expect(line.latestMinor).toBe(BROWSER_SCREENCAST_RENEWED_SERVERS_MINOR);
    expect(line.versions[11]?.contract).toBe(browserScreencastV211);
    expect(line.versions[10]?.contract).toBe(browserScreencastV210);
    expect(browserScreencastV210.schemaVersion).toEqual({
      major: 2,
      minor: 10,
    });
  });

  it.each([
    { name: "a fractional span", frame: { ...arm, pinchMinSpan: 75.6 } },
    { name: "the largest span", frame: { ...arm, pinchMinSpan: 10_000 } },
    {
      name: "a span on a resumed arm",
      frame: { ...resumeArm, pinchMinSpan: 44 },
    },
  ])("keeps $name", ({ frame }) => {
    expect(browserScreencastV210.clientFrameSchema.parse(frame)).toEqual(frame);
  });

  it.each([
    { version: "2.8", contract: browserScreencastV28 },
    { version: "2.9", contract: browserScreencastV29 },
  ])("a $version host refuses an arm over its span alone", ({ contract }) => {
    expect(contract.clientFrameSchema.parse(resumeArm)).toEqual(resumeArm);
    expect(
      contract.clientFrameSchema.safeParse({ ...resumeArm, pinchMinSpan: 75.6 })
        .success,
    ).toBe(false);
  });

  it.each([
    { name: "an arm", frame: arm },
    { name: "a resumed arm", frame: resumeArm },
  ])("accepts $name from an older viewer, which sends no span", ({ frame }) => {
    expect(browserScreencastV210.clientFrameSchema.parse(frame)).toEqual(frame);
  });

  it.each([
    { name: "zero", pinchMinSpan: 0 },
    { name: "negative", pinchMinSpan: -44 },
    { name: "over the bound", pinchMinSpan: 10_000.5 },
    { name: "text", pinchMinSpan: "44" },
  ])("rejects a span that is $name", ({ pinchMinSpan }) => {
    expect(
      browserScreencastV210.clientFrameSchema.safeParse({
        ...arm,
        pinchMinSpan,
      }).success,
    ).toBe(false);
  });

  it("takes no span on a pre-arm", () => {
    expect(browserScreencastV210.clientFrameSchema.parse(preArm)).toEqual(
      preArm,
    );
    expect(
      browserScreencastV210.clientFrameSchema.safeParse({
        ...preArm,
        pinchMinSpan: 44,
      }).success,
    ).toBe(false);
  });

  it.each([true, false])("keeps moreTouches %s on a touch move", (value) => {
    const frame = { ...touchMove, moreTouches: value };
    expect(browserScreencastV210.clientFrameSchema.parse(frame)).toEqual(frame);
  });

  it.each([
    { type: "touchStart", frame: { ...touchMove, type: "touchStart" } },
    { type: "touchEnd", frame: { ...touchMove, type: "touchEnd" } },
    { type: "touchCancel", frame: { ...touchMove, type: "touchCancel" } },
    { type: "mouse move", frame: mouseMove },
  ])("takes no moreTouches on a $type", ({ frame }) => {
    expect(browserScreencastV210.clientFrameSchema.parse(frame)).toEqual(frame);
    expect(
      browserScreencastV210.clientFrameSchema.safeParse({
        ...frame,
        moreTouches: true,
      }).success,
    ).toBe(false);
  });

  it("rejects a moreTouches that is no boolean", () => {
    expect(
      browserScreencastV210.clientFrameSchema.safeParse({
        ...touchMove,
        moreTouches: "true",
      }).success,
    ).toBe(false);
  });

  it.each([
    { version: "2.8", contract: browserScreencastV28 },
    { version: "2.9", contract: browserScreencastV29 },
  ])(
    "a $version host refuses a touch move over moreTouches alone",
    ({ contract }) => {
      expect(contract.clientFrameSchema.parse(touchMove)).toEqual(touchMove);
      expect(
        contract.clientFrameSchema.safeParse({
          ...touchMove,
          moreTouches: true,
        }).success,
      ).toBe(false);
    },
  );
});
