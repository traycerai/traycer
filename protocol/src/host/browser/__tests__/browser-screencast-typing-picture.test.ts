import { describe, expect, it } from "vitest";
import {
  browserScreencastV216,
  browserScreencastV217,
} from "@traycer/protocol/host/browser/contracts";

const before = browserScreencastV216;
const current = browserScreencastV217;
const input = { armEpoch: 2, seq: 19 };
const identity = { segment: 1, negotiationId: 0 };
const typing = { ...identity, documentToken: "document", targetToken: "field" };
const keyboard = {
  ...input,
  kind: "keyboard",
  hasBinaryPayload: false,
  code: "KeyA",
  key: "a",
  modifiers: 0,
  autoRepeat: false,
} as const;

describe("browser.screencast typing pictures", () => {
  it.each(["rawKeyDown", "char"])(
    "accepts a segment on %s only from 2.17",
    (type) => {
      const ordinary = { ...keyboard, type };
      const marked = { ...ordinary, typing };
      expect(current.clientFrameSchema.parse(ordinary)).toEqual(
        before.clientFrameSchema.parse(ordinary),
      );
      expect(current.clientFrameSchema.parse(marked)).toEqual(marked);
      expect(before.clientFrameSchema.safeParse(marked).success).toBe(false);
    },
  );

  it("keeps releases and text insertion independent of picture segments", () => {
    for (const frame of [
      { ...keyboard, type: "keyUp" },
      { ...input, kind: "insertText", hasBinaryPayload: false, text: "a" },
    ]) {
      expect(current.clientFrameSchema.parse(frame)).toEqual(frame);
      expect(
        current.clientFrameSchema.safeParse({ ...frame, typing }).success,
      ).toBe(false);
    }
  });

  it("does not attach video evidence to shortcuts, control keys or JPEG input", () => {
    const press = { ...keyboard, type: "rawKeyDown" };
    for (const extra of [
      { modifiers: 2 },
      { key: "ArrowLeft", code: "ArrowLeft" },
      { castSequence: 0 },
    ]) {
      const frame = { ...press, ...extra };
      expect(current.clientFrameSchema.parse(frame)).toEqual(frame);
      expect(
        current.clientFrameSchema.safeParse({ ...frame, typing }).success,
      ).toBe(false);
    }
  });

  it("requires both field tokens and a valid segment identity", () => {
    for (const invalid of [
      { documentToken: undefined },
      { targetToken: undefined },
      { segment: 0 },
      { segment: 1.5 },
      { negotiationId: -1 },
      { negotiationId: 0.5 },
      { extra: true },
    ]) {
      expect(
        current.clientFrameSchema.safeParse({
          ...keyboard,
          type: "rawKeyDown",
          typing: { ...typing, ...invalid },
        }).success,
      ).toBe(false);
    }
  });

  it("adds the video capability without changing the 2.16 touch advertisement", () => {
    const epoch = {
      kind: "viewportEpoch",
      hasBinaryPayload: false,
      epoch: 3,
      logicalViewport: null,
      touchPictures: "video",
    };
    const both = { ...epoch, typingPictures: "video" };
    expect(current.serverFrameSchema.parse(epoch)).toEqual(
      before.serverFrameSchema.parse(epoch),
    );
    expect(current.serverFrameSchema.parse(both)).toEqual(both);
    expect(before.serverFrameSchema.safeParse(both).success).toBe(false);
    expect(
      current.serverFrameSchema.safeParse({ ...epoch, typingPictures: "jpeg" })
        .success,
    ).toBe(false);
  });

  it("pairs a text-only server request with a binary viewer reply on 2.17", () => {
    const request = {
      ...input,
      ...identity,
      kind: "typingPictureRequest",
      hasBinaryPayload: false,
    };
    const reply = {
      ...input,
      ...identity,
      kind: "typingPicture",
      hasBinaryPayload: true,
    };
    expect(current.serverFrameSchema.parse(request)).toEqual(request);
    expect(current.clientFrameSchema.parse(reply)).toEqual(reply);
    expect(before.serverFrameSchema.safeParse(request).success).toBe(false);
    expect(before.clientFrameSchema.safeParse(reply).success).toBe(false);
    expect(current.clientFrameSchema.safeParse(request).success).toBe(false);
    expect(current.serverFrameSchema.safeParse(reply).success).toBe(false);
    for (const invalid of [
      { armEpoch: -1 },
      { seq: undefined },
      { segment: 0 },
      { negotiationId: -1 },
      { targetToken: "field" },
    ]) {
      expect(
        current.serverFrameSchema.safeParse({ ...request, ...invalid }).success,
      ).toBe(false);
      expect(
        current.clientFrameSchema.safeParse({ ...reply, ...invalid }).success,
      ).toBe(false);
    }
    expect(
      current.serverFrameSchema.safeParse({
        ...request,
        hasBinaryPayload: true,
      }).success,
    ).toBe(false);
    expect(
      current.clientFrameSchema.safeParse({ ...reply, hasBinaryPayload: false })
        .success,
    ).toBe(false);
  });
});
