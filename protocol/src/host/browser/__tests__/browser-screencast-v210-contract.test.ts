import { describe, expect, it } from "vitest";
import {
  BROWSER_SCREENCAST_PINCH_SPAN_MINOR,
  browserScreencastV28,
  browserScreencastV29,
  browserScreencastV210,
} from "@traycer/protocol/host/browser/contracts";
import { hostStreamRpcRegistry } from "@traycer/protocol/host/registry";

const arm = { kind: "arm", hasBinaryPayload: false, armEpoch: 1 } as const;

const resumeArm = {
  ...arm,
  resumeField: { documentToken: "document-1", targetToken: "field-1" },
} as const;

const preArm = { ...arm, kind: "preArm" } as const;

describe("browser.screencast@2.10 pinch span contract", () => {
  it("registers 2.10 as the latest minor of the 2.x line", () => {
    const line = hostStreamRpcRegistry["browser.screencast"][2];
    expect(line.latestMinor).toBe(BROWSER_SCREENCAST_PINCH_SPAN_MINOR);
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
});
