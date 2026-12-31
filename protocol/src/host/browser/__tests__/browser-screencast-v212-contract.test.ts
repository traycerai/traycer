import { describe, expect, it } from "vitest";
import {
  BROWSER_SCREENCAST_VIDEO_MARK_MINOR,
  browserScreencastV211,
  browserScreencastV212,
} from "@traycer/protocol/host/browser/contracts";

const videoMark = {
  kind: "videoMark",
  hasBinaryPayload: false,
  epoch: 4,
  negotiationId: 2,
  rtpTimestamp: 90_000,
} as const;

const videoMarkNeeded = {
  kind: "videoMarkNeeded",
  hasBinaryPayload: false,
  epoch: 4,
  negotiationId: 2,
} as const;

describe("browser.screencast@2.12 page mark contract", () => {
  it("is schema version 2.12", () => {
    expect(browserScreencastV212.schemaVersion).toEqual({
      major: 2,
      minor: BROWSER_SCREENCAST_VIDEO_MARK_MINOR,
    });
  });

  it.each([
    { name: "a timestamp", frame: videoMark },
    {
      name: "the largest timestamp",
      frame: { ...videoMark, rtpTimestamp: 0xffff_ffff },
    },
    { name: "no timestamp", frame: { ...videoMark, rtpTimestamp: null } },
  ])("takes a videoMark with $name, which 2.11 refuses", ({ frame }) => {
    expect(browserScreencastV212.serverFrameSchema.parse(frame)).toEqual(frame);
    expect(
      browserScreencastV211.serverFrameSchema.safeParse(frame).success,
    ).toBe(false);
  });

  it.each([-1, 1.5, 0x1_0000_0000])(
    "rejects the RTP timestamp %s",
    (rtpTimestamp) => {
      expect(
        browserScreencastV212.serverFrameSchema.safeParse({
          ...videoMark,
          rtpTimestamp,
        }).success,
      ).toBe(false);
    },
  );

  it("takes a videoMarkNeeded, which 2.11 refuses", () => {
    expect(
      browserScreencastV212.clientFrameSchema.parse(videoMarkNeeded),
    ).toEqual(videoMarkNeeded);
    expect(
      browserScreencastV211.clientFrameSchema.safeParse(videoMarkNeeded)
        .success,
    ).toBe(false);
  });
});
