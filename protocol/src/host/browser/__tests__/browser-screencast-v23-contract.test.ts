import { describe, expect, it } from "vitest";
import { BROWSER_COMPOSITION_TEXT_LIMIT } from "../composition";
import { browserScreencastV22, browserScreencastV23 } from "../contracts";

const aim = { kind: "jpeg", castSequence: 12 } as const;
const targetToken = "focused-editable";
const update = {
  kind: "update",
  text: "かな",
  selectionStart: 2,
  selectionEnd: 2,
} as const;
const frame = {
  kind: "composition",
  hasBinaryPayload: false,
  armEpoch: 1,
  seq: 2,
  compositionId: 1,
  targetToken,
  aim,
  operation: update,
} as const;

describe("browser.screencast@2.3 marked text", () => {
  it("accepts bounded snapshots and finals and a payload-free cancel", () => {
    const schema = browserScreencastV23.clientFrameSchema;
    const limit = "あ".repeat(BROWSER_COMPOSITION_TEXT_LIMIT);
    const atLimit = { ...update, text: limit, selectionEnd: limit.length };
    for (const operation of [
      atLimit,
      { kind: "commit", text: "かな" },
      { kind: "cancel" },
    ]) {
      const valid = { ...frame, operation };
      expect(schema.parse(valid)).toEqual(valid);
    }
    for (const invalid of [
      { ...frame, compositionId: undefined },
      { ...frame, targetToken: undefined },
      { ...frame, aim: undefined },
      { ...frame, operation: { kind: "commit", text: "" } },
      { ...frame, operation: { kind: "commit", text: limit + "あ" } },
      { ...frame, operation: { kind: "cancel", text: "" } },
      { ...frame, operation: { ...atLimit, text: limit + "あ" } },
      { ...frame, operation: { ...update, selectionEnd: 3 } },
    ]) {
      expect(schema.safeParse(invalid).success).toBe(false);
    }
  });

  it("keeps marked text and its notices off the 2.2 wire", () => {
    expect(
      browserScreencastV22.clientFrameSchema.safeParse(frame).success,
    ).toBe(false);
    const offer = {
      kind: "compositionCapability",
      hasBinaryPayload: false,
      supported: true,
      target: { targetToken, aim },
    };
    const ended = {
      kind: "compositionEnded",
      hasBinaryPayload: false,
      armEpoch: frame.armEpoch,
      compositionId: frame.compositionId,
      targetToken,
    };

    for (const notice of [offer, ended]) {
      expect(browserScreencastV23.serverFrameSchema.parse(notice)).toEqual(
        notice,
      );
      expect(
        browserScreencastV22.serverFrameSchema.safeParse(notice).success,
      ).toBe(false);
    }
    expect(
      browserScreencastV23.serverFrameSchema.safeParse({
        ...ended,
        text: "marked",
      }).success,
    ).toBe(false);
  });
});
