import { cleanup, fireEvent } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BROWSER_TEXT_EDIT_LIMIT } from "@traycer/protocol/host/browser/field-reader";
import type { MountedController } from "@/lib/browser-view/sessions/__tests__/screencast-controller-harness";
import {
  PRESS_KINDS,
  field,
  insert,
  fieldB,
  hardLetter,
  keyMarks,
  lastRead,
  mirroredPhoneOf,
  nextSample,
  pageFrames,
  timesTold,
} from "@/lib/browser-view/sessions/__tests__/screencast-typing-places-kit";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

/** The page's sample of field-1, covering the reads up to `appliedSeq`. */
function sample(
  mounted: MountedController,
  text: string,
  caret: number,
  appliedSeq: number,
): void {
  mounted.controller.noteTextField(
    field({
      text,
      selectionStart: caret,
      selectionEnd: caret,
      appliedSeq,
      sampleSeq: nextSample(),
    }),
  );
}

/** x is typed on a hardware keyboard; its read is the one the held keys wait behind. */
function typeXAndWait(mounted: MountedController): number {
  hardLetter(mounted, "x", "KeyX");
  return lastRead(mounted);
}

/** A non-printable key: its keydown is prevented, so no input event follows it. */
function nonPrintable(mounted: MountedController, key: string): void {
  const code = key === "Shift" ? "ShiftLeft" : key;
  expect(
    fireEvent.keyDown(mounted.imeInput, {
      key,
      code,
      shiftKey: key === "Shift",
    }),
  ).toBe(false);
  fireEvent.keyUp(mounted.imeInput, { key, code });
}

const KEY_X = keyMarks("KeyX", "field-1");

describe("a live field that corrects the prediction", () => {
  it("keeps the letter typed behind a read whose observation arrived before it, and applies b once", () => {
    const mounted = PRESS_KINDS[0].phone();
    const built = mounted.sent.length;
    hardLetter(mounted, "b", "KeyB");
    const bRead = lastRead(mounted);
    sample(mounted, "ab", 2, bRead - 1);
    hardLetter(mounted, "c", "KeyC");
    expect(mounted.imeInput.value).toBe("abc");
    expect(pageFrames(mounted.sent.slice(built))).toEqual(
      keyMarks("KeyB", "field-1"),
    );

    sample(mounted, "ab", 2, bRead);

    expect(pageFrames(mounted.sent.slice(built))).toEqual([
      ...keyMarks("KeyB", "field-1"),
      ...keyMarks("KeyC", "field-1"),
    ]);
    expect(timesTold(mounted.fieldConflicts)).toBe(0);
    sample(mounted, "abc", 3, lastRead(mounted));
    expect(mounted.imeInput.value).toBe("abc");
    expect(mounted.imeInput.selectionStart).toBe(3);
    expect(timesTold(mounted.fieldConflicts)).toBe(0);
  });

  it("keeps c, typed behind b's read, when the page held a that the mirror's first sample did not show", () => {
    const mounted = mirroredPhoneOf(
      field({ text: "", selectionStart: 0, selectionEnd: 0, sampleSeq: 1 }),
    );
    mounted.controller.setVisible(true);
    const built = mounted.sent.length;
    hardLetter(mounted, "b", "KeyB");
    const bRead = lastRead(mounted);
    hardLetter(mounted, "c", "KeyC");
    expect(pageFrames(mounted.sent.slice(built))).toEqual(
      keyMarks("KeyB", "field-1"),
    );

    sample(mounted, "ab", 2, bRead);

    expect(pageFrames(mounted.sent.slice(built))).toEqual([
      ...keyMarks("KeyB", "field-1"),
      ...keyMarks("KeyC", "field-1"),
    ]);
    expect(mounted.imeInput.value).toBe("abc");
    expect(timesTold(mounted.fieldConflicts)).toBe(0);
    sample(mounted, "abc", 3, lastRead(mounted));
    expect(mounted.imeInput.value).toBe("abc");
    expect(mounted.imeInput.selectionStart).toBe(3);
    expect(timesTold(mounted.fieldConflicts)).toBe(0);
  });

  it("cuts a Backspace held behind a read the page answered without the typed letter, and tells once", () => {
    const mounted = PRESS_KINDS[0].phone();
    const built = mounted.sent.length;
    const xRead = typeXAndWait(mounted);
    nonPrintable(mounted, "Backspace");
    expect(pageFrames(mounted.sent.slice(built))).toEqual(KEY_X);

    sample(mounted, "a", 1, xRead);

    expect(pageFrames(mounted.sent.slice(built))).toEqual(KEY_X);
    expect(mounted.imeInput.value).toBe("a");
    expect(timesTold(mounted.fieldConflicts)).toBe(1);
  });

  it("sends no obsolete replacement when the page autocorrects the word differently, and tells once", () => {
    const mounted = PRESS_KINDS[0].phone();
    const built = mounted.sent.length;
    const xRead = typeXAndWait(mounted);
    mounted.imeInput.value = "ay";
    mounted.imeInput.setSelectionRange(2, 2);
    fireEvent(mounted.imeInput, insert("y", "insertReplacementText"));
    expect(pageFrames(mounted.sent.slice(built))).toEqual(KEY_X);

    sample(mounted, "az", 2, xRead);

    expect(pageFrames(mounted.sent.slice(built))).toEqual(KEY_X);
    expect(mounted.imeInput.value).toBe("az");
    expect(timesTold(mounted.fieldConflicts)).toBe(1);
  });

  describe.each([
    {
      target: "another field",
      refusal: () => fieldB({ refusedSeq: 0 }),
      token: "field-2",
      documentToken: "document-1",
    },
    {
      target: "the same field name in another document",
      refusal: () =>
        field({
          documentToken: "document-2",
          text: "z",
          selectionStart: 1,
          selectionEnd: 1,
          refusedSeq: 0,
          sampleSeq: nextSample(),
        }),
      token: "field-1",
      documentToken: "document-2",
    },
  ])("a refusal that returns $target", ({ refusal, token, documentToken }) => {
    it("sends no key held behind the refused read anywhere, tells once, and fresh input there still works", () => {
      const mounted = PRESS_KINDS[0].phone();
      const built = mounted.sent.length;
      const xRead = typeXAndWait(mounted);
      hardLetter(mounted, "y", "KeyY");
      expect(pageFrames(mounted.sent.slice(built))).toEqual(KEY_X);

      mounted.controller.noteTextField({ ...refusal(), refusedSeq: xRead });

      expect(pageFrames(mounted.sent.slice(built))).toEqual(KEY_X);
      expect(timesTold(mounted.fieldConflicts)).toBe(1);
      const fresh = mounted.sent.length;
      hardLetter(mounted, "k", "KeyK");
      expect(pageFrames(mounted.sent.slice(fresh))).toEqual(
        keyMarks("KeyK", token),
      );
      expect(
        mounted.sent.slice(fresh).filter((frame) => frame.kind === "textRead"),
      ).toMatchObject([{ documentToken, targetToken: token }]);
    });
  });

  it("sends no piece of a long paste held behind a read the page answered with other text, and tells once", () => {
    const mounted = PRESS_KINDS[0].phone();
    const built = mounted.sent.length;
    const xRead = typeXAndWait(mounted);
    mounted.controller.preparePaste()("p".repeat(BROWSER_TEXT_EDIT_LIMIT + 1));
    expect(pageFrames(mounted.sent.slice(built))).toEqual(KEY_X);

    sample(mounted, "zax", 3, xRead);

    expect(pageFrames(mounted.sent.slice(built))).toEqual(KEY_X);
    expect(timesTold(mounted.fieldConflicts)).toBe(1);
    const fresh = mounted.sent.length;
    hardLetter(mounted, "k", "KeyK");
    expect(pageFrames(mounted.sent.slice(fresh))).toEqual(
      keyMarks("KeyK", "field-1"),
    );
  });

  it.each([
    {
      page: "a range selected",
      sampled: { selectionStart: 0, selectionEnd: 3 },
    },
    {
      page: "a caret inside a mark",
      sampled: {
        selectionStart: 3,
        selectionEnd: 3,
        composingStart: 1,
        composingEnd: 3,
      },
    },
  ])(
    "sends no held letter when the page answers x's read with $page, and tells once",
    ({ sampled }) => {
      const mounted = PRESS_KINDS[0].phone();
      const built = mounted.sent.length;
      const xRead = typeXAndWait(mounted);
      hardLetter(mounted, "y", "KeyY");
      expect(pageFrames(mounted.sent.slice(built))).toEqual(KEY_X);

      mounted.controller.noteTextField(
        field({
          text: "zax",
          appliedSeq: xRead,
          sampleSeq: nextSample(),
          ...sampled,
        }),
      );

      expect(pageFrames(mounted.sent.slice(built))).toEqual(KEY_X);
      expect(timesTold(mounted.fieldConflicts)).toBe(1);
    },
  );

  it("keeps y and cuts the Backspace and z behind it when the page answers other than predicted, and tells once", () => {
    const mounted = PRESS_KINDS[0].phone();
    const built = mounted.sent.length;
    const xRead = typeXAndWait(mounted);
    hardLetter(mounted, "y", "KeyY");
    nonPrintable(mounted, "Backspace");
    hardLetter(mounted, "z", "KeyZ");
    expect(pageFrames(mounted.sent.slice(built))).toEqual(KEY_X);

    sample(mounted, "pax", 3, xRead);

    expect(pageFrames(mounted.sent.slice(built))).toEqual([
      ...KEY_X,
      ...keyMarks("KeyY", "field-1"),
    ]);
    expect(timesTold(mounted.fieldConflicts)).toBe(1);
  });

  it("carries a Shift-held capital with the Shift's own press and release, and tells nothing", () => {
    const mounted = PRESS_KINDS[0].phone();
    const built = mounted.sent.length;
    const xRead = typeXAndWait(mounted);
    expect(
      fireEvent.keyDown(mounted.imeInput, {
        key: "Shift",
        code: "ShiftLeft",
        shiftKey: true,
      }),
    ).toBe(false);
    hardLetter(mounted, "C", "KeyC");
    fireEvent.keyUp(mounted.imeInput, { key: "Shift", code: "ShiftLeft" });
    expect(pageFrames(mounted.sent.slice(built))).toEqual(KEY_X);

    sample(mounted, "zax", 3, xRead);

    expect(pageFrames(mounted.sent.slice(built))).toEqual([
      ...KEY_X,
      "key rawKeyDown ShiftLeft",
      ...keyMarks("KeyC", "field-1"),
      "key keyUp ShiftLeft",
    ]);
    expect(mounted.imeInput.value).toBe("zaxC");
    expect(timesTold(mounted.fieldConflicts)).toBe(0);
  });

  it("cuts Shift+ArrowLeft and the letter after it, and tells once", () => {
    const mounted = PRESS_KINDS[0].phone();
    const built = mounted.sent.length;
    const xRead = typeXAndWait(mounted);
    const shift = { key: "Shift", code: "ShiftLeft", shiftKey: true } as const;
    const arrow = {
      key: "ArrowLeft",
      code: "ArrowLeft",
      shiftKey: true,
    } as const;
    expect(fireEvent.keyDown(mounted.imeInput, shift)).toBe(false);
    expect(fireEvent.keyDown(mounted.imeInput, arrow)).toBe(false);
    fireEvent.keyUp(mounted.imeInput, arrow);
    fireEvent.keyUp(mounted.imeInput, { ...shift, shiftKey: false });
    hardLetter(mounted, "k", "KeyK");
    expect(pageFrames(mounted.sent.slice(built))).toEqual(KEY_X);

    sample(mounted, "zax", 3, xRead);

    expect(pageFrames(mounted.sent.slice(built))).toEqual(KEY_X);
    expect(timesTold(mounted.fieldConflicts)).toBe(1);
  });

  it("sends no held letter when the focus left the proxy before the answer, and tells once", () => {
    const mounted = PRESS_KINDS[0].phone();
    const built = mounted.sent.length;
    const xRead = typeXAndWait(mounted);
    hardLetter(mounted, "y", "KeyY");
    const bar = document.createElement("input");
    document.body.append(bar);
    bar.focus();

    sample(mounted, "zax", 3, xRead);

    expect(pageFrames(mounted.sent.slice(built))).toEqual(KEY_X);
    expect(timesTold(mounted.fieldConflicts)).toBe(1);
    bar.remove();
  });
});
