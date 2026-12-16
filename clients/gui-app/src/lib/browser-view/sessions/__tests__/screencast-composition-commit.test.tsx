import { describe, expect, it } from "vitest";
import { fireEvent } from "@testing-library/react";
import type {
  BrowserScreencastClientFrame,
  BrowserScreencastServerFrame,
} from "@traycer/protocol/host/browser/contracts";
import type { ScreencastController } from "@/lib/browser-view/sessions/screencast-controller";
import {
  FRAME_METADATA,
  aimedAt,
  armRequests,
  armViaGesture,
  mountController,
  pageDialog,
  pageInput,
  presentedAt,
} from "@/lib/browser-view/sessions/__tests__/screencast-controller-harness";

const PRESS_POINT = { clientX: 200, clientY: 300 } as const;

const PRESS_TYPES = ["touch", "mouse", "pen"] as const;

/** Pen takes the mouse path, so a case pinning the shared guards skips it. */
const PRESS_PATHS = ["touch", "mouse"] as const;

type PressType = (typeof PRESS_TYPES)[number];

/** A press and its release at `PRESS_POINT`, as `pointerType` reports them. */
function press(overlay: HTMLElement, pointerType: PressType): void {
  const pointer = { pointerId: 2, pointerType, ...PRESS_POINT, button: 0 };
  fireEvent.pointerDown(overlay, { ...pointer, buttons: 1, detail: 1 });
  fireEvent.pointerUp(overlay, { ...pointer, buttons: 0, detail: 1 });
}

/**
 * The keyboard's open composition now reads `text`, not yet committed: the
 * input holds it, as a browser's does while a composition is open.
 */
function told(conflicts: readonly boolean[]): number {
  return conflicts.filter((shown, index) => shown && !conflicts[index - 1])
    .length;
}

function composeTo(imeInput: HTMLTextAreaElement, text: string): void {
  imeInput.value = text;
  fireEvent(
    imeInput,
    new InputEvent("input", {
      bubbles: true,
      inputType: "insertCompositionText",
      data: text,
      isComposing: true,
    }),
  );
}

/** The keyboard starting a composition that reads `text`. */
function compose(imeInput: HTMLTextAreaElement, text: string): void {
  fireEvent.compositionStart(imeInput);
  composeTo(imeInput, text);
}

/** The keyboard committing `text` outside any composition. */
function typeText(
  input: HTMLInputElement | HTMLTextAreaElement,
  text: string,
): void {
  input.value = text;
  fireEvent(
    input,
    new InputEvent("input", {
      bubbles: true,
      inputType: "insertText",
      data: text,
    }),
  );
}

/**
 * The engine ending the composition when focus leaves `field`, as Blink does
 * inside the focus move, ahead of the blur: `committed` is what it commits.
 */
function endCompositionOnBlur(
  field: HTMLInputElement | HTMLTextAreaElement,
  committed: string,
): void {
  field.addEventListener(
    "blur",
    () => fireEvent.compositionEnd(field, { data: committed }),
    { once: true },
  );
}

function advertiseCompositionTarget(controller: ScreencastController): void {
  controller.notePresentedFrame(presentedAt(7));
  controller.noteCompositionCapability({
    kind: "compositionCapability",
    hasBinaryPayload: false,
    supported: true,
    target: {
      targetToken: "editable-original",
      aim: { kind: "jpeg", castSequence: 7 },
    },
  });
}

function mirroredInput(
  sent: readonly BrowserScreencastClientFrame[],
): string[] {
  return sent.flatMap((frame) => {
    if (frame.kind === "composition") {
      const operation = frame.operation;
      return [
        operation.kind === "cancel"
          ? "cancel"
          : `${operation.kind} ${operation.text}`,
      ];
    }
    return pageInput([frame]);
  });
}

describe("marked text on an authorized route", () => {
  it("ignores a confirming input and commits once before the ordinary tap", () => {
    const mounted = mountController(undefined);
    const { controller, overlay, imeInput, sent } = mounted;
    armViaGesture(mounted, 1);
    advertiseCompositionTarget(controller);
    compose(imeInput, "cat");
    fireEvent(
      imeInput,
      new InputEvent("input", {
        bubbles: true,
        inputType: "insertFromComposition",
        data: "cat",
      }),
    );
    press(overlay, "touch");
    fireEvent.compositionEnd(imeInput, { data: "cat" });
    expect(mirroredInput(sent)).toEqual([
      "update cat",
      "commit cat",
      "down",
      "up",
    ]);
  });

  it.each([true, false])(
    "hands off the IME after a press final with a prior snapshot: %s",
    (hasSnapshot) => {
      const mounted = mountController(undefined);
      const { controller, overlay, imeInput, sent } = mounted;
      armViaGesture(mounted, 1);
      imeInput.focus();
      advertiseCompositionTarget(controller);
      if (hasSnapshot) compose(imeInput, "cat");
      else {
        fireEvent.compositionStart(imeInput);
        imeInput.value = "cat";
      }
      endCompositionOnBlur(imeInput, "cat");

      press(overlay, "touch");
      expect(document.activeElement).toBe(imeInput);
      typeText(imeInput, "cat");

      expect(mirroredInput(sent)).toEqual([
        "update cat",
        "commit cat",
        "down",
        "up",
        "insertText cat",
      ]);
    },
  );

  it.each(PRESS_PATHS)(
    "restores IME focus after a %s press ends an already blurred word",
    (pointerType) => {
      const mounted = mountController(undefined);
      const { controller, overlay, imeInput, sent } = mounted;
      armViaGesture(mounted, 1);
      imeInput.focus();
      advertiseCompositionTarget(controller);
      compose(imeInput, "cat");
      imeInput.blur();
      expect(document.activeElement).toBe(document.body);

      press(overlay, pointerType);

      expect(document.activeElement).toBe(imeInput);
      typeText(imeInput, "cat");
      expect(mirroredInput(sent)).toEqual([
        "update cat",
        "commit cat",
        "down",
        "up",
        "insertText cat",
      ]);
    },
  );

  it.each([true, false])(
    "keeps the IME blurred when a press misses the frame (host judges aim: %s)",
    (hostJudgesAim) => {
      const mounted = mountController(undefined);
      const { controller, overlay, imeInput, sent } = mounted;
      mounted.setHostJudgesStalePress(hostJudgesAim);
      armViaGesture(mounted, 1);
      imeInput.focus();
      advertiseCompositionTarget(controller);
      compose(imeInput, "cat");
      imeInput.blur();

      fireEvent.pointerDown(overlay, {
        pointerId: 2,
        pointerType: "mouse",
        clientX: -10,
        clientY: PRESS_POINT.clientY,
        button: 0,
        buttons: 1,
      });

      expect(document.activeElement).toBe(document.body);
      expect(aimedAt(sent)).toEqual(
        hostJudgesAim ? [["down", null, null]] : [],
      );
    },
  );

  it.each(PRESS_PATHS)(
    "does not pull focus back when a %s handoff callback leaves the IME",
    (pointerType) => {
      const mounted = mountController(undefined);
      const { controller, overlay, imeInput, sent } = mounted;
      armViaGesture(mounted, 1);
      imeInput.focus();
      advertiseCompositionTarget(controller);
      compose(imeInput, "cat");
      imeInput.addEventListener("focus", () => imeInput.blur(), {
        once: true,
      });

      press(overlay, pointerType);

      expect(document.activeElement).toBe(document.body);
      expect(mirroredInput(sent)).toEqual([
        "update cat",
        "commit cat",
        "down",
        "up",
      ]);
    },
  );

  it("keeps the IME blurred when a mouse press names a stale JPEG", () => {
    const mounted = mountController(undefined);
    const { controller, overlay, imeInput, sent } = mounted;
    armViaGesture(mounted, 1);
    imeInput.focus();
    advertiseCompositionTarget(controller);
    const run = controller.noteFrameArrived(7, FRAME_METADATA);
    controller.notePresentedFrame({ sequence: 7, run });
    compose(imeInput, "cat");
    imeInput.blur();
    controller.noteFrameArrived(8, { ...FRAME_METADATA, scrollOffsetY: 40 });

    fireEvent.pointerDown(overlay, {
      pointerId: 2,
      pointerType: "mouse",
      ...PRESS_POINT,
      button: 0,
      buttons: 1,
    });

    expect(document.activeElement).toBe(document.body);
    expect(aimedAt(sent)).toEqual([["down", 7, null]]);
  });

  it.each(["native", "press"] as const)(
    "cancels an empty mark on %s with a handoff only for the press",
    (ending) => {
      const mounted = mountController(undefined);
      const { controller, overlay, imeInput, sent } = mounted;
      armViaGesture(mounted, 1);
      imeInput.focus();
      advertiseCompositionTarget(controller);
      compose(imeInput, "cat");
      composeTo(imeInput, "");
      expect(document.activeElement).toBe(imeInput);

      if (ending === "press") {
        press(overlay, "touch");
        expect(document.activeElement).toBe(imeInput);
        expect(mirroredInput(sent)).toEqual([
          "update cat",
          "update ",
          "cancel",
          "down",
          "up",
        ]);
      } else {
        fireEvent.compositionEnd(imeInput, { data: "" });
        expect(document.activeElement).toBe(imeInput);
        expect(mirroredInput(sent)).toEqual([
          "update cat",
          "update ",
          "cancel",
        ]);
      }
    },
  );

  it.each([
    {
      from: "jpeg",
      to: "video",
      held: true,
      initialAim: { kind: "jpeg", castSequence: 7 },
      nextAim: { kind: "video", viewportEpoch: 4 },
    },
    {
      from: "video",
      to: "jpeg",
      held: false,
      initialAim: { kind: "video", viewportEpoch: 4 },
      nextAim: { kind: "jpeg", castSequence: 8 },
    },
  ] as const)(
    "keeps the original composition and finishes before the tap across $from to $to",
    ({ from, to, held, initialAim, nextAim }) => {
      const mounted = mountController(undefined);
      const { controller, overlay, imeInput, sent, setVideoPainting } = mounted;
      if (held) fireEvent.focus(imeInput);
      else armViaGesture(mounted, 1);
      controller.setCaptureMode(from);
      if (from === "video") {
        controller.noteViewportEpoch(4);
        setVideoPainting(true);
      } else {
        controller.notePresentedFrame(presentedAt(7));
      }
      const capability = {
        kind: "compositionCapability",
        hasBinaryPayload: false,
        supported: true,
        target: { targetToken: "editable-original", aim: initialAim },
      } as const;
      controller.noteCompositionCapability(capability);
      compose(imeInput, "c");

      setVideoPainting(false);
      controller.setCaptureMode(to);
      composeTo(imeInput, "ca");
      if (to === "video") {
        controller.noteViewportEpoch(4);
        setVideoPainting(true);
      } else {
        const run = controller.noteFrameArrived(8, FRAME_METADATA);
        controller.notePresentedFrame({ sequence: 8, run });
      }
      controller.noteCompositionCapability({
        ...capability,
        target: { ...capability.target, aim: nextAim },
      });
      press(overlay, "touch");
      fireEvent.compositionEnd(imeInput, { data: "ca" });
      if (held) {
        expect(mirroredInput(sent)).toEqual([]);
        controller.noteArmed(1);
      }

      expect(mirroredInput(sent)).toEqual([
        "update c",
        "update ca",
        "commit ca",
        "down",
        "up",
      ]);
      expect(
        sent.flatMap((frame) =>
          frame.kind === "composition"
            ? [
                [
                  frame.armEpoch,
                  frame.compositionId,
                  frame.targetToken,
                  frame.aim,
                ],
              ]
            : [],
        ),
      ).toEqual([
        [1, 1, "editable-original", initialAim],
        [1, 1, "editable-original", initialAim],
        [1, 1, "editable-original", initialAim],
      ]);
    },
  );

  it("starts a word from the advertised target before the new plane paints", () => {
    const mounted = mountController(undefined);
    const { controller, imeInput, sent } = mounted;
    armViaGesture(mounted, 1);
    advertiseCompositionTarget(controller);
    controller.setCaptureMode("video");

    compose(imeInput, "cat");
    fireEvent.compositionEnd(imeInput, { data: "cat" });

    expect(mirroredInput(sent)).toEqual(["update cat", "commit cat"]);
    expect(
      sent.flatMap((frame) =>
        frame.kind === "composition" ? [frame.aim] : [],
      ),
    ).toEqual([
      { kind: "jpeg", castSequence: 7 },
      { kind: "jpeg", castSequence: 7 },
    ]);
  });

  it("discards a held word on target withdrawal after a plane switch", () => {
    const { controller, imeInput, sent } = mountController(undefined);
    fireEvent.focus(imeInput);
    advertiseCompositionTarget(controller);
    compose(imeInput, "cat");
    fireEvent.compositionEnd(imeInput, { data: "cat" });
    controller.setCaptureMode("video");
    controller.noteCompositionCapability({
      kind: "compositionCapability",
      hasBinaryPayload: false,
      supported: true,
      target: null,
    });
    controller.noteArmed(1);

    expect(mirroredInput(sent)).toEqual([]);
  });

  it("commits the whole marked word once through same-document URL changes", () => {
    const mounted = mountController(undefined);
    const { controller, imeInput, sent } = mounted;
    armViaGesture(mounted, 1);
    advertiseCompositionTarget(controller);
    controller.noteNavState("https://first.test/search", false);

    compose(imeInput, "c");
    controller.noteNavState("https://first.test/search?q=c", false);
    composeTo(imeInput, "ca");
    controller.noteNavState(
      "https://first.test/search?q=ca#suggestions",
      false,
    );
    composeTo(imeInput, "cat");
    controller.noteNavState("https://first.test/search?q=c", false);
    fireEvent.compositionEnd(imeInput, { data: "cat" });

    expect(mirroredInput(sent)).toEqual([
      "update c",
      "update ca",
      "update cat",
      "commit cat",
    ]);
  });

  it("keeps held composition frames in order across an interrupted reload", () => {
    const { controller, imeInput, sent } = mountController(undefined);
    fireEvent.focus(imeInput);
    advertiseCompositionTarget(controller);
    controller.noteNavState("https://first.test", false);

    compose(imeInput, "c");
    controller.requestNav({ kind: "reload" });
    composeTo(imeInput, "cat");
    fireEvent.compositionEnd(imeInput, { data: "cat" });
    controller.noteNavState("https://first.test", true);
    controller.noteNavState("https://first.test", false);
    controller.noteArmed(1);

    expect(
      sent.flatMap((frame) =>
        frame.kind === "reload" ? ["reload"] : mirroredInput([frame]),
      ),
    ).toEqual(["update c", "reload", "update cat", "commit cat"]);
  });

  it("finishes an open word and starts another while the same target is loading", () => {
    const { controller, imeInput, sent } = mountController(undefined);
    fireEvent.focus(imeInput);
    advertiseCompositionTarget(controller);
    controller.noteNavState("https://first.test", false);

    compose(imeInput, "c");
    controller.noteNavState("https://first.test", true);
    controller.noteArmed(1);
    composeTo(imeInput, "cat");
    fireEvent.compositionEnd(imeInput, { data: "cat" });
    compose(imeInput, "next");
    fireEvent.compositionEnd(imeInput, { data: "next" });
    controller.noteNavState("https://first.test", false);

    expect(mirroredInput(sent)).toEqual([
      "update c",
      "update cat",
      "commit cat",
      "update next",
      "commit next",
    ]);
  });

  it("drops queued and open words on a document cut and uses the next target", () => {
    const { controller, imeInput, sent } = mountController(undefined);
    imeInput.focus();
    advertiseCompositionTarget(controller);
    controller.noteNavState("https://first.test", false);
    compose(imeInput, "queued");
    fireEvent.compositionEnd(imeInput, { data: "queued" });
    compose(imeInput, "open");

    controller.noteNavState("https://first.test", true);
    controller.noteCompositionCapability({
      kind: "compositionCapability",
      hasBinaryPayload: false,
      supported: false,
      target: null,
    });
    expect(document.activeElement).toBe(imeInput);
    controller.noteNavState("https://second.test", false);
    const run = controller.noteFrameArrived(8, FRAME_METADATA);
    controller.notePresentedFrame({ sequence: 8, run });
    controller.noteCompositionCapability({
      kind: "compositionCapability",
      hasBinaryPayload: false,
      supported: true,
      target: {
        targetToken: "editable-next",
        aim: { kind: "jpeg", castSequence: 8 },
      },
    });
    composeTo(imeInput, "old word");
    fireEvent.compositionEnd(imeInput, { data: "old word" });
    controller.noteArmed(1);
    compose(imeInput, "next");
    fireEvent.compositionEnd(imeInput, { data: "next" });

    expect(mirroredInput(sent)).toEqual(["update next", "commit next"]);
    expect(
      sent.flatMap((frame) =>
        frame.kind === "composition" ? [frame.targetToken] : [],
      ),
    ).toEqual(["editable-next", "editable-next"]);
  });

  it("keeps distinct held snapshots, a nonterminal empty update, and the final", () => {
    const { controller, imeInput, sent } = mountController(undefined);
    fireEvent.focus(imeInput);
    advertiseCompositionTarget(controller);
    compose(imeInput, "c");
    composeTo(imeInput, "ca");
    composeTo(imeInput, "ca");
    composeTo(imeInput, "cat");
    composeTo(imeInput, "");
    fireEvent.compositionEnd(imeInput, { data: "cat" });
    controller.noteArmed(1);
    expect(mirroredInput(sent)).toEqual([
      "update c",
      "update ca",
      "update cat",
      "update ",
      "commit cat",
    ]);
  });

  it.each([
    ["text budget", ["a".repeat(2048), "b".repeat(2049)]],
    ["frame budget", Array.from({ length: 129 }, (_, index) => String(index))],
  ])(
    "discards and resets only the over-limit held word under the %s",
    (_budget, values) => {
      const { controller, imeInput, sent, fieldConflicts } =
        mountController(undefined);
      imeInput.focus();
      advertiseCompositionTarget(controller);
      fireEvent.keyDown(imeInput, { key: "Enter", code: "Enter" });
      compose(imeInput, "keep");
      fireEvent.compositionEnd(imeInput, { data: "keep" });
      fireEvent.compositionStart(imeInput);
      for (const value of values) composeTo(imeInput, value);

      expect(document.activeElement).toBe(imeInput);
      compose(imeInput, "next");
      controller.noteArmed(1);
      fireEvent.compositionEnd(imeInput, { data: "next" });
      fireEvent.keyUp(imeInput, { key: "Enter", code: "Enter" });
      expect(
        sent.flatMap((frame) =>
          frame.kind === "keyboard" ? [frame.type] : mirroredInput([frame]),
        ),
      ).toEqual([
        "rawKeyDown",
        "update keep",
        "commit keep",
        "update next",
        "commit next",
        "keyUp",
      ]);
      expect(told(fieldConflicts)).toBe(1);
    },
  );
});

describe("a press while the keyboard composes", () => {
  it.each(PRESS_TYPES)(
    "commits the composed text ahead of a %s press, once",
    (pointerType) => {
      const mounted = mountController(undefined);
      const { controller, overlay, imeInput, sent } = mounted;
      armViaGesture(mounted, 1);
      controller.notePresentedFrame(presentedAt(7));

      compose(imeInput, "t7user5");
      press(overlay, pointerType);
      fireEvent.compositionEnd(imeInput, { data: "t7user5" });
      compose(imeInput, "next");
      fireEvent.compositionEnd(imeInput, { data: "next" });

      expect(pageInput(sent)).toEqual([
        "insertText t7user5",
        "down",
        "up",
        "insertText next",
      ]);
    },
  );

  // A keyboard that keeps its composition open across the press anyway: what
  // it adds afterwards was typed for the field the press chose.
  it.each(PRESS_PATHS)(
    "sends what the keyboard composes after a %s press past what it committed",
    (pointerType) => {
      const mounted = mountController(undefined);
      const { controller, overlay, imeInput, sent } = mounted;
      armViaGesture(mounted, 1);
      controller.notePresentedFrame(presentedAt(7));

      compose(imeInput, "t7us");
      press(overlay, pointerType);
      composeTo(imeInput, "t7user5");
      fireEvent.compositionEnd(imeInput, { data: "t7user5" });

      expect(pageInput(sent)).toEqual([
        "insertText t7us",
        "down",
        "up",
        "insertText er5",
      ]);
    },
  );

  // What the keyboard adds after a press the page never received was meant
  // for the field that press would have chosen, so it reaches no field.
  it.each(PRESS_PATHS)(
    "drops what the keyboard composes between a lost %s press and the press that lands",
    (pointerType) => {
      const mounted = mountController(undefined);
      const { controller, overlay, imeInput, sent } = mounted;
      armViaGesture(mounted, 1);

      compose(imeInput, "ab");
      press(overlay, pointerType);
      composeTo(imeInput, "abcd");
      controller.notePresentedFrame(presentedAt(7));
      press(overlay, pointerType);
      composeTo(imeInput, "abcdef");
      fireEvent.compositionEnd(imeInput, { data: "abcdef" });

      // The first press names no surface, so the host refuses it.
      expect(pageInput(sent)).toEqual([
        "insertText ab",
        "down",
        "up",
        "down",
        "up",
        "insertText ef",
      ]);
    },
  );

  // A navigation leaves an open composition to take control when it ends, for
  // the text it drops. Text a press already sent asks for nothing more.
  it.each([
    { typedAfter: "", taken: [] },
    { typedAfter: "er5", taken: ["wheel"] },
  ])(
    "ends a committed composition on the page the press opened, with '$typedAfter' typed there",
    ({ typedAfter, taken }) => {
      const mounted = mountController(undefined);
      const { controller, overlay, imeInput, sent } = mounted;
      armViaGesture(mounted, 1);
      controller.noteNavState("https://first.test", false);
      controller.notePresentedFrame(presentedAt(7));

      compose(imeInput, "t7us");
      press(overlay, "touch");
      controller.noteNavState("https://second.test", false);
      fireEvent.compositionEnd(imeInput, { data: `t7us${typedAfter}` });

      expect(pageInput(sent)).toEqual([
        "insertText t7us",
        "down",
        "up",
        ...taken,
      ]);
    },
  );

  it("sends only the press when a navigation had already cancelled the composition", () => {
    const mounted = mountController(undefined);
    const { controller, overlay, imeInput, sent } = mounted;
    armViaGesture(mounted, 1);
    controller.noteNavState("https://first.test", false);

    compose(imeInput, "t7user5");
    controller.noteNavState("https://second.test", false);
    controller.notePresentedFrame(presentedAt(7));
    press(overlay, "touch");
    fireEvent.compositionEnd(imeInput, { data: "t7user5" });

    expect(pageInput(sent)).toEqual(["down", "up"]);
  });

  it("commits a composition once across two presses", () => {
    const mounted = mountController(undefined);
    const { controller, overlay, imeInput, sent } = mounted;
    armViaGesture(mounted, 1);
    controller.notePresentedFrame(presentedAt(7));
    imeInput.focus();

    compose(imeInput, "abc");
    press(overlay, "touch");
    press(overlay, "touch");
    fireEvent.compositionEnd(imeInput, { data: "abc" });

    expect(pageInput(sent)).toEqual([
      "insertText abc",
      "down",
      "up",
      "down",
      "up",
    ]);
  });

  it.each([
    ["a conversion", "とうきょう", "東京"],
    ["an autocorrection", "helo", "hello"],
  ])(
    "sends nothing more when %s rewrites what a press committed",
    (_rewrite, composed, committed) => {
      const mounted = mountController(undefined);
      const { controller, overlay, imeInput, sent } = mounted;
      armViaGesture(mounted, 1);
      controller.notePresentedFrame(presentedAt(7));
      imeInput.focus();

      compose(imeInput, composed);
      press(overlay, "touch");
      composeTo(imeInput, committed);
      fireEvent.compositionEnd(imeInput, { data: committed });

      expect(pageInput(sent)).toEqual([`insertText ${composed}`, "down", "up"]);
    },
  );

  it.each([
    [
      "a page dialog",
      (controller: ScreencastController) =>
        controller.setActiveDialog(pageDialog(1)),
    ],
    [
      "a navigation",
      (controller: ScreencastController) =>
        controller.noteNavState("https://second.test", false),
    ],
    [
      "a lost arm",
      (controller: ScreencastController) => controller.clearLocalArm(false),
    ],
  ] as const)(
    "commits nothing at a press after %s took the composition's field",
    (_cause, displace) => {
      const mounted = mountController(undefined);
      const { controller, overlay, imeInput, sent } = mounted;
      controller.noteNavState("https://first.test", false);
      armViaGesture(mounted, 1);
      controller.notePresentedFrame(presentedAt(7));

      compose(imeInput, "abc");
      displace(controller);
      press(overlay, "touch");
      controller.noteArmed(2);
      fireEvent.compositionEnd(imeInput, { data: "abc" });

      expect(sent.filter((frame) => frame.kind === "insertText")).toEqual([]);
    },
  );

  it("leaves the composition open across a touch scroll", () => {
    const mounted = mountController(undefined);
    const { controller, overlay, imeInput, sent } = mounted;
    armViaGesture(mounted, 1);
    controller.notePresentedFrame(presentedAt(7));
    const finger = { pointerId: 2, pointerType: "touch", button: 0 };

    compose(imeInput, "abc");
    fireEvent.pointerDown(overlay, { ...finger, ...PRESS_POINT, buttons: 1 });
    fireEvent.pointerMove(overlay, {
      ...finger,
      clientX: PRESS_POINT.clientX,
      clientY: PRESS_POINT.clientY + 40,
      buttons: 1,
    });
    fireEvent.pointerUp(overlay, {
      ...finger,
      clientX: PRESS_POINT.clientX,
      clientY: PRESS_POINT.clientY + 60,
      buttons: 0,
    });
    fireEvent.compositionEnd(imeInput, { data: "abc" });

    expect(pageInput(sent)).toEqual(["wheel", "wheel", "insertText abc"]);
  });

  it("stamps the committed text for the plane it was composed on", () => {
    const mounted = mountController(undefined);
    const { controller, overlay, imeInput, sent, setVideoPainting } = mounted;
    setVideoPainting(true);
    controller.setCaptureMode("video");
    controller.noteViewportEpoch(4);
    armViaGesture(mounted, 1);

    compose(imeInput, "video");
    press(overlay, "touch");
    fireEvent.compositionEnd(imeInput, { data: "video" });

    setVideoPainting(false);
    controller.setCaptureMode("jpeg");
    const run = controller.noteFrameArrived(8, FRAME_METADATA);
    controller.notePresentedFrame({ sequence: 8, run });
    compose(imeInput, "jpeg");
    press(overlay, "touch");
    fireEvent.compositionEnd(imeInput, { data: "jpeg" });

    expect(pageInput(sent)).toEqual([
      "insertText video",
      "down",
      "up",
      "insertText jpeg",
      "down",
      "up",
    ]);
    const texts = sent.filter((frame) => frame.kind === "insertText");
    expect(texts[0]).not.toHaveProperty("castSequence");
    expect(texts[1]).toMatchObject({ castSequence: 8 });
  });

  // The host reads an explicit `null` as a JPEG viewer with nothing painted
  // and drops the input, so text composed on video stays unstamped.
  it("sends text committed by a press on video unstamped after the plane turns JPEG", () => {
    const { controller, overlay, imeInput, sent, setVideoPainting } =
      mountController(undefined);
    setVideoPainting(true);
    controller.setCaptureMode("video");
    controller.noteViewportEpoch(4);

    compose(imeInput, "video");
    press(overlay, "touch");
    setVideoPainting(false);
    controller.setCaptureMode("jpeg");
    const run = controller.noteFrameArrived(8, FRAME_METADATA);
    controller.notePresentedFrame({ sequence: 8, run });
    controller.noteArmed(1);

    const texts = sent.filter((frame) => frame.kind === "insertText");
    expect(texts).toMatchObject([{ text: "video" }]);
    expect(texts[0]).not.toHaveProperty("castSequence");
  });

  it.each(PRESS_TYPES)(
    "holds the composed text ahead of an unarmed %s press until the grant",
    (pointerType) => {
      const { controller, overlay, imeInput, sent } =
        mountController(undefined);
      controller.notePresentedFrame(presentedAt(7));

      compose(imeInput, "t7user5");
      press(overlay, pointerType);
      expect(pageInput(sent)).toEqual([]);

      controller.noteArmed(1);
      fireEvent.compositionEnd(imeInput, { data: "t7user5" });

      expect(pageInput(sent)).toEqual(["insertText t7user5", "down", "up"]);
      expect(sent.find((frame) => frame.kind === "insertText")).toMatchObject({
        castSequence: 7,
      });
    },
  );

  it.each(PRESS_PATHS)(
    "sends no text for a %s press over an empty composition",
    (pointerType) => {
      const mounted = mountController(undefined);
      const { controller, overlay, imeInput, sent } = mounted;
      armViaGesture(mounted, 1);
      controller.notePresentedFrame(presentedAt(7));

      compose(imeInput, "");
      press(overlay, pointerType);
      fireEvent.compositionEnd(imeInput, { data: "" });

      expect(pageInput(sent)).toEqual(["down", "up"]);
    },
  );

  it.each(PRESS_PATHS)(
    "sends a %s press with no composition open as the press alone",
    (pointerType) => {
      const mounted = mountController(undefined);
      const { controller, overlay, imeInput, sent } = mounted;
      armViaGesture(mounted, 1);
      controller.notePresentedFrame(presentedAt(7));
      imeInput.focus();

      press(overlay, pointerType);

      expect(document.activeElement).toBe(imeInput);

      const pointer = {
        kind: "pointer",
        castSequence: 7,
        viewportEpoch: null,
        normalizedX: 0.25,
        normalizedY: 0.5,
        button: "left",
        modifiers: 0,
        clickCount: 1,
        deltaX: 0,
        deltaY: 0,
        hasBinaryPayload: false,
        armEpoch: 1,
      } as const;
      expect(sent).toEqual([
        { ...pointer, type: "down", buttons: 1, seq: 0 },
        { ...pointer, type: "up", buttons: 0, seq: 1 },
      ]);
    },
  );
});

describe("a press ends the keyboard's composition", () => {
  it.each(PRESS_TYPES)(
    "keeps textarea focus at a %s press and sends the text once",
    (pointerType) => {
      const mounted = mountController(undefined);
      const { controller, overlay, imeInput, sent } = mounted;
      armViaGesture(mounted, 1);
      controller.notePresentedFrame(presentedAt(7));
      imeInput.focus();

      compose(imeInput, "t7user5");
      endCompositionOnBlur(imeInput, "t7user5");
      press(overlay, pointerType);

      expect(document.activeElement).toBe(imeInput);
      expect(mounted.composingReports.at(-1)).toBe(false);
      compose(imeInput, "next");
      fireEvent.compositionEnd(imeInput, { data: "next" });
      expect(pageInput(sent)).toEqual([
        "insertText t7user5",
        "down",
        "up",
        "insertText next",
      ]);
    },
  );

  it("leaves focus outside the IME when a tap cannot land", () => {
    const mounted = mountController(undefined);
    const { overlay, imeInput } = mounted;
    armViaGesture(mounted, 1);
    imeInput.focus();
    compose(imeInput, "abc");
    imeInput.blur();

    press(overlay, "touch");

    expect(document.activeElement).toBe(document.body);
  });

  it("moves focus back at the next press that ends a composition", () => {
    const mounted = mountController(undefined);
    const { controller, overlay, imeInput, sent } = mounted;
    armViaGesture(mounted, 1);
    controller.notePresentedFrame(presentedAt(7));
    imeInput.focus();

    compose(imeInput, "one");
    endCompositionOnBlur(imeInput, "one");
    press(overlay, "touch");
    compose(imeInput, "two");
    endCompositionOnBlur(imeInput, "two");
    press(overlay, "touch");

    expect(document.activeElement).toBe(imeInput);
    expect(pageInput(sent)).toEqual([
      "insertText one",
      "down",
      "up",
      "insertText two",
      "down",
      "up",
    ]);
  });

  it.each([
    [
      "a page dialog",
      (controller: ScreencastController) =>
        controller.setActiveDialog(pageDialog(1)),
    ],
    [
      "a navigation",
      (controller: ScreencastController) =>
        controller.noteNavState("https://second.test", false),
    ],
    [
      "a lost arm",
      (controller: ScreencastController) => controller.clearLocalArm(false),
    ],
  ] as const)(
    "ends a composition %s took the field of, and sends none of it",
    (_cause, displace) => {
      const mounted = mountController(undefined);
      const { controller, overlay, imeInput, sent } = mounted;
      controller.noteNavState("https://first.test", false);
      armViaGesture(mounted, 1);
      controller.notePresentedFrame(presentedAt(7));
      imeInput.focus();

      compose(imeInput, "abc");
      endCompositionOnBlur(imeInput, "abc");
      displace(controller);
      press(overlay, "touch");
      controller.noteArmed(2);

      expect(document.activeElement).toBe(imeInput);
      expect(sent.filter((frame) => frame.kind === "insertText")).toEqual([]);
    },
  );

  it("asks for control once at an unarmed press that ends a composition", () => {
    const { controller, overlay, imeInput, sent } = mountController(undefined);
    controller.notePresentedFrame(presentedAt(7));
    imeInput.focus();

    compose(imeInput, "t7user5");
    endCompositionOnBlur(imeInput, "t7user5");
    press(overlay, "touch");
    controller.noteArmed(1);

    expect(document.activeElement).toBe(imeInput);
    expect(armRequests(sent)).toEqual([{ kind: "arm", armEpoch: 1 }]);
    expect(pageInput(sent)).toEqual(["insertText t7user5", "down", "up"]);
  });

  // WebKit ends no composition on the move. Focus goes back to the input the
  // keyboard is still composing in, as before the press, and the keyboard's
  // own confirm (on iOS, the app's native one) ends it there later.
  it("keeps focus with a composition the move did not end", () => {
    const mounted = mountController(undefined);
    const { controller, overlay, imeInput, sent, composingReports } = mounted;
    armViaGesture(mounted, 1);
    controller.notePresentedFrame(presentedAt(7));
    imeInput.focus();

    compose(imeInput, "abc");
    press(overlay, "touch");
    expect(document.activeElement).toBe(imeInput);
    expect(composingReports.at(-1)).toBe(true);

    composeTo(imeInput, "abcd");
    fireEvent.compositionEnd(imeInput, { data: "abcd" });
    typeText(imeInput, "x");

    expect(composingReports.at(-1)).toBe(false);
    expect(pageInput(sent)).toEqual([
      "insertText abc",
      "down",
      "up",
      "insertText d",
      "insertText x",
    ]);
  });

  describe("a word for a field with no mirror, across a tap and the next field's sample", () => {
    type TextField = Extract<
      BrowserScreencastServerFrame,
      { kind: "textField" }
    >;

    function fieldFrame(overrides: Partial<TextField>): TextField {
      return {
        kind: "textField",
        hasBinaryPayload: false,
        documentToken: "document-1",
        targetToken: "field-1",
        mode: "keys",
        inputType: "password",
        inputMode: null,
        enterKeyHint: null,
        autocapitalize: null,
        autocorrect: null,
        spellcheck: null,
        multiline: false,
        text: "",
        windowStart: 0,
        selectionStart: 0,
        selectionEnd: 0,
        composingStart: null,
        composingEnd: null,
        rect: null,
        caret: null,
        appliedSeq: 0,
        refusedSeq: null,
        sampleSeq: 1,
        ...overrides,
      };
    }

    const FIELD_B = fieldFrame({
      mode: "mirrored",
      inputType: "text",
      targetToken: "field-2",
      sampleSeq: 3,
    });

    function keysModeWord(text: string) {
      const mounted = mountController(undefined);
      const { controller, imeInput } = mounted;
      armViaGesture(mounted, 1);
      controller.notePresentedFrame(presentedAt(7));
      controller.noteTextFieldReady(true);
      controller.noteTextField(fieldFrame({}));
      imeInput.focus();
      compose(imeInput, text);
      return mounted;
    }

    it("sends the word once ahead of the tap and nothing at its unchanged end", () => {
      const mounted = keysModeWord("か");
      const { controller, overlay, imeInput, sent, fieldConflicts } = mounted;
      press(overlay, "touch");
      controller.noteTextField(FIELD_B);
      fireEvent.compositionEnd(imeInput, { data: "か" });

      expect(pageInput(sent)).toEqual(["insertText か", "down", "up"]);
      expect(told(fieldConflicts)).toBe(0);
    });

    it("sends no more of a word that grew after the tap, and tells once", () => {
      const mounted = keysModeWord("か");
      const { controller, overlay, imeInput, sent, fieldConflicts } = mounted;
      press(overlay, "touch");
      composeTo(imeInput, "かな");
      controller.noteTextField(FIELD_B);
      fireEvent.compositionEnd(imeInput, { data: "かな" });

      expect(pageInput(sent)).toEqual(["insertText か", "down", "up"]);
      expect(told(fieldConflicts)).toBe(1);
    });

    it("tells nothing when the word ends before the next field's sample", () => {
      const mounted = keysModeWord("か");
      const { controller, overlay, imeInput, sent, fieldConflicts } = mounted;
      press(overlay, "touch");
      fireEvent.compositionEnd(imeInput, { data: "か" });
      controller.noteTextField(FIELD_B);

      expect(pageInput(sent)).toEqual(["insertText か", "down", "up"]);
      expect(told(fieldConflicts)).toBe(0);
    });
  });

  it.each([
    { initial: "abc", shorter: ["ab"], final: "abd", added: "d" },
    { initial: "abcd", shorter: ["abc", "ab", "a"], final: "axy", added: "xy" },
  ])(
    "sends only '$added' after shortening '$initial' across a tap",
    ({ initial, shorter, final, added }) => {
      const mounted = mountController(undefined);
      const { controller, overlay, imeInput, sent } = mounted;
      armViaGesture(mounted, 1);
      controller.notePresentedFrame(presentedAt(7));
      imeInput.focus();

      compose(imeInput, initial);
      press(overlay, "touch");
      for (const text of [...shorter, final]) composeTo(imeInput, text);
      fireEvent.compositionEnd(imeInput, { data: final });

      expect(pageInput(sent)).toEqual([
        `insertText ${initial}`,
        "down",
        "up",
        `insertText ${added}`,
      ]);
    },
  );

  // Safari cancels the composition when the move changes the selection, and
  // fires its end, carrying the text left behind, on the focused textarea.
  it("closes a composition whose end the move fires on the textarea", () => {
    const mounted = mountController(undefined);
    const { controller, overlay, imeInput, sent } = mounted;
    armViaGesture(mounted, 1);
    controller.notePresentedFrame(presentedAt(7));
    imeInput.focus();
    imeInput.addEventListener(
      "focus",
      () => fireEvent.compositionEnd(imeInput, { data: "abc" }),
      { once: true },
    );

    compose(imeInput, "abc");
    press(overlay, "touch");
    typeText(imeInput, "x");

    expect(document.activeElement).toBe(imeInput);
    expect(imeInput.value).toBe("");
    expect(pageInput(sent)).toEqual([
      "insertText abc",
      "down",
      "up",
      "insertText x",
    ]);
  });

  it("commits none of what the input held before its composition started", () => {
    const mounted = mountController(undefined);
    const { controller, overlay, imeInput, sent } = mounted;
    armViaGesture(mounted, 1);
    controller.notePresentedFrame(presentedAt(7));
    imeInput.focus();
    imeInput.value = "one";

    fireEvent.compositionStart(imeInput);
    composeTo(imeInput, "onethree");
    press(overlay, "touch");

    expect(pageInput(sent)).toEqual(["insertText three", "down", "up"]);
  });

  it("releases a forwarded key at mod+L typed from the textarea", () => {
    const mounted = mountController(undefined);
    const { controller, overlay, imeInput, sent } = mounted;
    armViaGesture(mounted, 1);
    controller.notePresentedFrame(presentedAt(7));
    imeInput.focus();
    compose(imeInput, "a");
    endCompositionOnBlur(imeInput, "a");
    press(overlay, "touch");

    fireEvent.keyDown(imeInput, {
      key: "Shift",
      code: "ShiftLeft",
      shiftKey: true,
    });
    controller.handleTileKeyDown(
      new KeyboardEvent("keydown", {
        key: "l",
        code: "KeyL",
        metaKey: true,
        ctrlKey: true,
        bubbles: true,
      }),
    );

    expect(
      sent.filter(
        (frame) =>
          frame.kind === "keyboard" &&
          frame.type === "keyUp" &&
          frame.key === "Shift",
      ),
    ).toHaveLength(1);
  });
});

describe("a desktop word when the picture is retired", () => {
  function wordSentAs(text: string) {
    const mounted = mountController(undefined);
    const { controller, imeInput } = mounted;
    armViaGesture(mounted, 1);
    imeInput.focus();
    advertiseCompositionTarget(controller);
    compose(imeInput, text);
    return mounted;
  }

  function commits(sent: readonly BrowserScreencastClientFrame[]) {
    return sent.flatMap((frame) =>
      frame.kind === "composition" && frame.operation.kind === "commit"
        ? [frame]
        : [],
    );
  }

  it("cancels the sent word at once when access narrows, never commits it, and tells once at its end", () => {
    const { controller, imeInput, sent, fieldConflicts } = wordSentAs("cat");
    const cancels = (): unknown[] =>
      sent.flatMap((frame) =>
        frame.kind === "composition" && frame.operation.kind === "cancel"
          ? [frame.compositionId]
          : [],
      );

    controller.setCaptureMode("jpeg");
    controller.setInputAccess("navigation");
    expect(cancels()).toHaveLength(1);
    expect(told(fieldConflicts)).toBe(0);

    fireEvent.compositionEnd(imeInput, { data: "cat" });
    expect(told(fieldConflicts)).toBe(1);

    controller.setInputAccess("all");

    expect(commits(sent)).toEqual([]);
    expect(cancels()).toHaveLength(1);
    expect(told(fieldConflicts)).toBe(1);
  });

  it("never sends the commit when the stream is lost first, and tells once", () => {
    const { controller, imeInput, sent, fieldConflicts } = wordSentAs("cat");

    controller.setCaptureMode("jpeg");
    controller.setInputAccess("navigation");
    controller.noteStreamLost(true);
    fireEvent.compositionEnd(imeInput, { data: "cat" });
    controller.noteStreamOpened(true);
    controller.noteArmed(2);
    controller.setInputAccess("all");

    expect(commits(sent)).toEqual([]);
    expect(told(fieldConflicts)).toBe(1);
  });
});
