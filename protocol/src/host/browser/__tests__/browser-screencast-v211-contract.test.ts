import { describe, expect, it } from "vitest";
import {
  BROWSER_SCREENCAST_NUMBERED_KEYS_MINOR,
  browserScreencastV210,
  browserScreencastV211,
} from "@traycer/protocol/host/browser/contracts";

const rawKeyDown = {
  kind: "keyboard",
  hasBinaryPayload: false,
  armEpoch: 1,
  seq: 1,
  type: "rawKeyDown",
  code: "KeyA",
  key: "a",
  modifiers: 0,
  autoRepeat: false,
} as const;

const char = { ...rawKeyDown, type: "char" } as const;
const keyUp = { ...rawKeyDown, type: "keyUp" } as const;

describe("browser.screencast@2.11 numbered keys contract", () => {
  it("is schema version 2.11", () => {
    expect(browserScreencastV211.schemaVersion).toEqual({
      major: 2,
      minor: BROWSER_SCREENCAST_NUMBERED_KEYS_MINOR,
    });
  });

  it.each([
    { name: "a press", frame: rawKeyDown },
    { name: "its character", frame: char },
  ])("keeps editSeq on $name, which a 2.10 host refuses", ({ frame }) => {
    const numbered = { ...frame, editSeq: 3 };

    expect(browserScreencastV211.clientFrameSchema.parse(numbered)).toEqual(
      numbered,
    );
    expect(browserScreencastV210.clientFrameSchema.parse(frame)).toEqual(frame);
    expect(
      browserScreencastV210.clientFrameSchema.safeParse(numbered).success,
    ).toBe(false);
  });

  it("takes no editSeq on a release", () => {
    expect(browserScreencastV211.clientFrameSchema.parse(keyUp)).toEqual(keyUp);
    expect(
      browserScreencastV211.clientFrameSchema.safeParse({
        ...keyUp,
        editSeq: 3,
      }).success,
    ).toBe(false);
  });

  it.each([0, -1, 1.5])("rejects an editSeq of %s", (editSeq) => {
    expect(
      browserScreencastV211.clientFrameSchema.safeParse({
        ...rawKeyDown,
        editSeq,
      }).success,
    ).toBe(false);
  });
});
