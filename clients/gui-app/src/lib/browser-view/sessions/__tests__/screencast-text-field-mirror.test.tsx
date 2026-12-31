import { act, cleanup, fireEvent } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { toast } from "sonner";
import { TextFieldMirror } from "@/lib/browser-view/sessions/text-field-mirror";
import {
  FRAME_METADATA,
  armViaGesture,
  fireTap,
  firePointerDown,
  firePointerUp,
  mountController,
  pageDialog,
  presentedAt,
  textFocusFrame,
  typeText,
  type MountedController,
} from "@/lib/browser-view/sessions/__tests__/screencast-controller-harness";
import {
  coarsePointer,
  field,
  insert,
  readyMirroredField,
  timesTold,
  type TextField,
} from "@/lib/browser-view/sessions/__tests__/screencast-text-field-mirror-support";

vi.mock("sonner", () => ({ toast: { error: vi.fn() } }));

/** A field longer than the 2,000-unit sample window. */
const LONG = "abcdefghij".repeat(600);

let runNextAnimationFrame: () => void = () => {};

/**
 * A Backspace the field applies itself. In jsdom an unconsumed key has no
 * default action, so the deletion is simulated; the press must not be prevented.
 */
function backspaceLeftToField(
  imeInput: HTMLTextAreaElement,
  value: string,
  caret: number,
): void {
  const notPrevented = fireEvent.keyDown(imeInput, {
    key: "Backspace",
    code: "Backspace",
  });
  expect(notPrevented).toBe(true);
  imeInput.value = value;
  imeInput.setSelectionRange(caret, caret);
  fireEvent(imeInput, insert("", "deleteContentBackward"));
  fireEvent.keyUp(imeInput, { key: "Backspace", code: "Backspace" });
}

function reconnectWithField(
  mounted: MountedController,
  targetToken: string,
  text: string,
  selectionStart: number,
): () => void {
  const { controller } = mounted;
  controller.noteStreamLost(true);
  controller.retirePresentedFrame();
  expect(controller.noteStreamOpened(true)).toMatchObject({
    resumeField: { documentToken: "document-1", targetToken: "field-1" },
  });
  controller.noteArmed(2);
  controller.noteTextFieldReady(true);
  controller.noteTextField(
    field({
      targetToken,
      text,
      selectionStart,
      selectionEnd: selectionStart,
      sampleSeq: 0,
    }),
  );
  controller.setInputAccess("all");
  return () => {
    const run = controller.noteFrameArrived(2, FRAME_METADATA);
    controller.notePresentedFrame({ sequence: 2, run });
  };
}

function typeCodeLessCharacter(
  mounted: MountedController,
  input: {
    key: string;
    shiftKey: boolean;
    repeat: boolean;
    value: string;
  },
): void {
  const { controller, imeInput } = mounted;
  const { key, shiftKey, repeat, value } = input;
  fireEvent.keyDown(imeInput, { key, code: "", shiftKey, repeat });
  const beforeInput = new InputEvent("beforeinput", {
    bubbles: true,
    cancelable: true,
    inputType: "insertText",
    data: key,
  });
  fireEvent(imeInput, beforeInput);
  controller.handleBeforeInput(beforeInput);
  imeInput.value = value;
  imeInput.setSelectionRange(value.length, value.length);
  fireEvent(imeInput, insert(key, "insertText"));
}

function nativeTouchDown() {
  coarsePointer();
  const mounted = mountController({
    readHostIsMac: () => false,
    readNativeTouch: () => true,
  });
  const { controller, overlay, setVideoPainting } = mounted;
  setVideoPainting(true);
  controller.setCaptureMode("video");
  controller.noteViewportEpoch(7);
  controller.notePresentedFrame(presentedAt(7));
  controller.noteTextFocusReady(true);
  fireEvent.pointerDown(overlay, {
    pointerId: 31,
    pointerType: "touch",
    isPrimary: true,
    button: 0,
    buttons: 1,
    clientX: 200,
    clientY: 300,
  });
  controller.noteArmed(1);
  return mounted;
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("remote text field mirror", () => {
  beforeEach(() => {
    vi.mocked(toast.error).mockClear();
    let nextHandle = 1;
    const callbacks = new Map<number, FrameRequestCallback>();
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) => {
      const handle = nextHandle;
      nextHandle += 1;
      callbacks.set(handle, callback);
      return handle;
    });
    vi.spyOn(window, "cancelAnimationFrame").mockImplementation((handle) => {
      callbacks.delete(handle);
    });
    runNextAnimationFrame = () => {
      const entry = callbacks.entries().next();
      if (entry.done) throw new Error("Expected a scheduled frame");
      callbacks.delete(entry.value[0]);
      entry.value[1](0);
    };
  });

  it.each([3000, 8000] as const)(
    "marks a focused mirrored field for resume after %s ms of transport loss",
    (interruptionMs) => {
      vi.useFakeTimers();
      const { controller, imeInput, sent } = readyMirroredField(undefined);
      fireEvent.focus(imeInput);
      imeInput.value = "a";
      imeInput.setSelectionRange(1, 1);
      fireEvent(imeInput, insert("a", undefined));

      controller.noteStreamLost(true);
      imeInput.value = "ab";
      imeInput.setSelectionRange(2, 2);
      fireEvent(imeInput, insert("b", undefined));
      vi.advanceTimersByTime(interruptionMs);

      const arm = controller.noteStreamOpened(true);
      expect(arm).toMatchObject({
        kind: "arm",
        resumeField: {
          documentToken: "document-1",
          targetToken: "field-1",
        },
      });
      controller.noteArmed(2);
      controller.noteTextFieldReady(true);
      controller.noteTextField(
        field({ text: "a", selectionStart: 1, selectionEnd: 1 }),
      );
      controller.setInputAccess("all");

      expect(
        sent.filter(
          (frame) => frame.kind === "textEdit" && frame.armEpoch === 2,
        ),
      ).toMatchObject([{ kind: "textEdit", editSeq: 1, text: "b" }]);
      expect(
        sent.filter(
          (frame) => frame.kind === "textEdit" && frame.armEpoch === 2,
        ),
      ).toHaveLength(1);
    },
  );

  it("does not resend a sent edit when a fresh open replaces an already-open subscription", () => {
    const { controller, imeInput, sent, fieldConflicts } =
      readyMirroredField(undefined);
    imeInput.value = "b";
    imeInput.setSelectionRange(1, 1);
    fireEvent(imeInput, insert("b", undefined));
    expect(document.activeElement).toBe(imeInput);
    fireEvent.focus(imeInput);

    const arm = controller.noteStreamOpened(true);
    expect(arm).toMatchObject({
      kind: "arm",
      resumeField: { documentToken: "document-1", targetToken: "field-1" },
    });
    controller.noteArmed(2);
    controller.noteTextFocusReady(true);
    expect(document.activeElement).toBe(imeInput);
    controller.noteTextFieldReady(true);
    controller.noteTextField(
      field({ text: "", selectionStart: 0, selectionEnd: 0 }),
    );
    controller.setInputAccess("all");

    expect(
      sent.filter((frame) => frame.kind === "textEdit" && frame.armEpoch === 2),
    ).toEqual([]);
    expect(timesTold(fieldConflicts)).toBe(1);
    expect(document.activeElement).toBe(imeInput);

    imeInput.value = "c";
    imeInput.setSelectionRange(1, 1);
    fireEvent(imeInput, insert("c", undefined));
    expect(
      sent.filter((frame) => frame.kind === "textEdit" && frame.armEpoch === 2),
    ).toMatchObject([{ editSeq: 1, text: "c" }]);
  });

  it("does not put resume identity on an initial arm", () => {
    const mounted = mountController(undefined);
    const { controller } = mounted;
    const initial = controller.noteStreamOpened(true);
    expect(initial).not.toHaveProperty("resumeField");
  });

  it("does not put resume identity on a pre-arm", () => {
    const { overlay, sent } = mountController(undefined);
    fireEvent.pointerEnter(overlay);

    expect(sent.filter((frame) => frame.kind === "preArm")).toHaveLength(1);
    expect(
      sent.some((frame) => frame.kind === "preArm" && "resumeField" in frame),
    ).toBe(false);
  });

  it.each([
    "explicit disarm",
    "focus loss",
    "older peer",
    "target change",
  ] as const)("does not resume a field after %s", (cause) => {
    coarsePointer();
    const mounted = mountController(undefined);
    const { controller, imeInput } = mounted;
    if (cause !== "older peer") {
      controller.noteTextFieldReady(true);
      imeInput.focus();
      armViaGesture(mounted, 1);
      controller.noteTextField(field({}));
    } else {
      controller.noteTextFieldReady(false);
    }
    if (cause === "explicit disarm") controller.clearLocalArm(true);
    controller.noteStreamLost(true);
    if (cause === "focus loss") {
      imeInput.blur();
      controller.noteLocalFocusChange();
      imeInput.focus();
      controller.noteLocalFocusChange();
    }
    if (cause === "target change") controller.noteStreamDetached();

    const arm = controller.noteStreamOpened(true);

    expect(arm).not.toHaveProperty("resumeField");
  });

  it("drops the old mirrored tail after a deliberate subscription replacement", () => {
    const { controller, imeInput, sent } = readyMirroredField(undefined);
    imeInput.value = "b";
    imeInput.setSelectionRange(1, 1);
    fireEvent(imeInput, insert("b", undefined));
    const beforeReplacement = sent.length;

    controller.noteStreamLost(false);
    const arm = controller.noteStreamOpened(true);
    expect(arm).not.toHaveProperty("resumeField");
    controller.noteArmed(2);
    controller.noteTextFieldReady(true);
    controller.noteTextField(
      field({ text: "", selectionStart: 0, selectionEnd: 0 }),
    );
    controller.setInputAccess("all");

    expect(
      sent
        .slice(beforeReplacement)
        .filter((frame) => frame.kind === "textEdit"),
    ).toEqual([]);
  });

  it("retires a resumed field tail if focus moves before its first snapshot", () => {
    const { controller, imeInput, sent } = readyMirroredField(undefined);
    controller.noteStreamLost(true);
    imeInput.value = "b";
    imeInput.setSelectionRange(1, 1);
    fireEvent(imeInput, insert("b", undefined));

    const arm = controller.noteStreamOpened(true);
    expect(arm).toMatchObject({
      resumeField: { documentToken: "document-1", targetToken: "field-1" },
    });
    imeInput.blur();
    controller.noteLocalFocusChange();
    controller.noteArmed(2);
    controller.noteTextFieldReady(true);
    controller.noteTextField(
      field({ text: "", selectionStart: 0, selectionEnd: 0 }),
    );
    controller.setInputAccess("all");

    expect(
      sent.filter((frame) => frame.kind === "textEdit" && frame.armEpoch === 2),
    ).toEqual([]);

    imeInput.focus();
    controller.noteLocalFocusChange();
    imeInput.value = "c";
    imeInput.setSelectionRange(1, 1);
    fireEvent(imeInput, insert("c", undefined));

    expect(
      sent.filter((frame) => frame.kind === "textEdit" && frame.armEpoch === 2),
    ).toMatchObject([{ kind: "textEdit", editSeq: 1, text: "c" }]);
  });

  it("replays unacknowledged edits over a windowed snapshot and applies acknowledgements", () => {
    coarsePointer();
    const mounted = mountController(undefined);
    const { controller, imeInput, sent } = mounted;
    controller.noteTextFieldReady(true);
    armViaGesture(mounted, 7);
    controller.noteTextField(
      field({
        text: "middle",
        windowStart: 400,
        selectionStart: 406,
        selectionEnd: 406,
      }),
    );

    imeInput.value = "middle!";
    imeInput.setSelectionRange(7, 7);
    fireEvent(imeInput, insert("!", undefined));
    expect(sent.filter((frame) => frame.kind === "textEdit")).toMatchObject([
      {
        kind: "textEdit",
        editSeq: 1,
        documentToken: "document-1",
        targetToken: "field-1",
        deleteBefore: 0,
        deleteAfter: 0,
        text: "!",
        composing: false,
      },
    ]);

    controller.noteTextField(
      field({
        text: "middle",
        windowStart: 400,
        selectionStart: 406,
        selectionEnd: 406,
      }),
    );
    expect(imeInput.value).toBe("middle!");

    controller.noteTextField(
      field({
        text: "middle!",
        windowStart: 400,
        selectionStart: 407,
        selectionEnd: 407,
        appliedSeq: 1,
      }),
    );
    expect(imeInput.value).toBe("middle!");
    expect(imeInput.selectionStart).toBe(7);
  });

  it.each([
    ["textFieldReady reported unsupported", true],
    ["an older host without a readiness frame", false],
  ] as const)(
    "keeps legacy typing usable after hide and rearm without textFocus for %s",
    (_case, reportsUnsupported) => {
      coarsePointer();
      const mounted = mountController(undefined);
      const { controller, imeInput, sent } = mounted;
      if (reportsUnsupported) controller.noteTextFieldReady(false);
      armViaGesture(mounted, 1);

      controller.setVisible(false);
      controller.clearLocalArm(true);
      controller.setVisible(true);
      imeInput.focus();
      expect(document.activeElement).toBe(imeInput);

      imeInput.value = "\u200b";
      imeInput.setSelectionRange(1, 1);
      fireEvent.keyDown(imeInput, { key: "z", code: "KeyZ" });
      imeInput.value = "\u200bz";
      imeInput.setSelectionRange(2, 2);
      fireEvent(imeInput, insert("z", "insertText"));
      fireEvent.keyUp(imeInput, { key: "z", code: "KeyZ" });

      expect(sent.filter((frame) => frame.kind === "insertText")).toEqual([]);
      const pendingArms = sent.filter((frame) => frame.kind === "arm");
      const pendingArm = pendingArms.at(-1);
      if (pendingArm === undefined) {
        throw new Error("typing did not request a new arm");
      }
      controller.noteArmed(pendingArm.armEpoch);

      expect(sent.filter((frame) => frame.kind === "insertText")).toMatchObject(
        [{ kind: "insertText", text: "z", armEpoch: pendingArm.armEpoch }],
      );
    },
  );

  it("sends phone selection changes before replacement edits using absolute offsets", () => {
    const { controller, imeInput, sent } = readyMirroredField(undefined);
    controller.noteTextField(
      field({
        text: "hello world",
        windowStart: 90,
        selectionStart: 96,
        selectionEnd: 96,
      }),
    );

    imeInput.setSelectionRange(6, 11);
    fireEvent.select(imeInput);
    act(() => runNextAnimationFrame());
    imeInput.value = "hello earth";
    imeInput.setSelectionRange(11, 11);
    fireEvent(imeInput, insert("earth", "insertReplacementText"));

    const operations = sent.filter(
      (frame) => frame.kind === "textSelect" || frame.kind === "textEdit",
    );
    expect(operations).toMatchObject([
      {
        kind: "textSelect",
        editSeq: 1,
        selectionStart: 96,
        selectionEnd: 101,
      },
      {
        kind: "textEdit",
        editSeq: 2,
        deleteBefore: 5,
        text: "earth",
      },
    ]);
  });

  it("replaces a composing range and commits the final autocorrected text", () => {
    const { controller, imeInput, sent } = readyMirroredField(undefined);
    controller.noteTextField(
      field({ text: "draft", selectionStart: 5, selectionEnd: 5 }),
    );

    fireEvent.compositionStart(imeInput);
    imeInput.value = "draftni";
    imeInput.setSelectionRange(7, 7);
    fireEvent(imeInput, insert("ni", "insertCompositionText"));
    imeInput.value = "draft日本語";
    imeInput.setSelectionRange(8, 8);
    fireEvent(imeInput, insert("日本語", "insertCompositionText"));
    fireEvent.compositionEnd(imeInput, { data: "日本語" });

    expect(sent.filter((frame) => frame.kind === "textEdit")).toMatchObject([
      { editSeq: 1, text: "ni", composing: true, replaceComposing: false },
      { editSeq: 2, text: "日本語", composing: true, replaceComposing: true },
      { editSeq: 3, text: "日本語", composing: false, replaceComposing: true },
    ]);
  });

  it("restores the last accepted value and selection after rejecting an oversized composition", () => {
    const { controller, imeInput } = readyMirroredField(undefined);
    controller.noteTextField(
      field({ text: "safe", selectionStart: 2, selectionEnd: 2 }),
    );

    fireEvent.compositionStart(imeInput);
    imeInput.value = `safe${"x".repeat(4097)}`;
    imeInput.setSelectionRange(4101, 4101);
    fireEvent(imeInput, insert("x".repeat(4097), "insertCompositionText"));
    fireEvent.compositionEnd(imeInput, { data: "x".repeat(4097) });

    expect(imeInput.value).toBe("safe");
    expect(imeInput.selectionStart).toBe(2);
    expect(imeInput.selectionEnd).toBe(2);
  });

  it("counts emoji replacement and deletion in whole UTF-16 pairs across the 2000-unit boundary", () => {
    const { controller, imeInput, sent } = readyMirroredField(undefined);
    controller.noteTextField(
      field({ text: "x😀y", selectionStart: 3, selectionEnd: 3 }),
    );

    imeInput.value = "x😁y";
    imeInput.setSelectionRange(3, 3);
    fireEvent(imeInput, insert("😁", "insertReplacementText"));
    expect(sent.filter((frame) => frame.kind === "textEdit")).toMatchObject([
      { deleteBefore: 2, deleteAfter: 0, text: "😁" },
    ]);

    controller.noteTextField(
      field({
        text: "x😁y",
        selectionStart: 3,
        selectionEnd: 3,
        appliedSeq: 1,
      }),
    );
    imeInput.value = "xy";
    imeInput.setSelectionRange(1, 1);
    fireEvent(imeInput, insert("", "deleteContentBackward"));
    expect(sent.filter((frame) => frame.kind === "textEdit")).toMatchObject([
      { deleteBefore: 2, deleteAfter: 0, text: "😁" },
      { deleteBefore: 2, deleteAfter: 0, text: "" },
    ]);

    controller.noteTextField(
      field({
        text: "😀x",
        windowStart: 1999,
        selectionStart: 2001,
        selectionEnd: 2001,
        appliedSeq: 2,
      }),
    );
    imeInput.value = "x";
    imeInput.setSelectionRange(0, 0);
    fireEvent(imeInput, insert("", "deleteContentBackward"));
    expect(sent.filter((frame) => frame.kind === "textEdit")).toMatchObject([
      { deleteBefore: 2, deleteAfter: 0, text: "😁" },
      { deleteBefore: 2, deleteAfter: 0, text: "" },
      { deleteBefore: 2, deleteAfter: 0, text: "" },
    ]);
  });

  it("keeps the displayed window and selection through a shifted snapshot during composition", () => {
    const { controller, imeInput, sent } = readyMirroredField(undefined);
    controller.noteTextField(
      field({
        text: "hello",
        windowStart: 200,
        selectionStart: 205,
        selectionEnd: 205,
      }),
    );
    fireEvent.compositionStart(imeInput);
    imeInput.value = "hello日";
    imeInput.setSelectionRange(6, 6);
    fireEvent(imeInput, insert("日", "insertCompositionText"));

    controller.noteTextField(
      field({
        text: "remote snapshot",
        windowStart: 500,
        selectionStart: 505,
        selectionEnd: 505,
      }),
    );
    expect(imeInput.value).toBe("hello日");
    expect(imeInput.selectionStart).toBe(6);

    fireEvent.compositionEnd(imeInput, { data: "日" });
    imeInput.setSelectionRange(2, 2);
    fireEvent.select(imeInput);
    act(() => runNextAnimationFrame());
    expect(sent.filter((frame) => frame.kind === "textSelect")).toMatchObject([
      { selectionStart: 202, selectionEnd: 202 },
    ]);
  });

  it.each(["the same target", "a new target"] as const)(
    "does not resend a sent edit after reconnect to %s, and tells the person",
    (which) => {
      const { controller, imeInput, sent, fieldConflicts } =
        readyMirroredField(undefined);
      imeInput.value = "typed";
      imeInput.setSelectionRange(5, 5);
      fireEvent(imeInput, insert("typed", undefined));
      expect(document.activeElement).toBe(imeInput);

      controller.noteStreamLost(true);
      controller.noteStreamOpened(true);
      controller.noteArmed(2);
      controller.noteTextFieldReady(true);
      controller.noteTextField(
        field({
          targetToken: which === "the same target" ? "field-1" : "field-2",
          text: "",
          selectionStart: 0,
          selectionEnd: 0,
        }),
      );
      controller.setInputAccess("all");
      controller.notePresentedFrame(presentedAt(2));

      expect(
        sent.filter(
          (frame) => frame.kind === "textEdit" && frame.armEpoch === 2,
        ),
      ).toEqual([]);
      expect(timesTold(fieldConflicts)).toBe(1);
    },
  );

  it("sends only unsent work after a reconnect, in order, and never a sent key again", () => {
    const { controller, imeInput, sent } = readyMirroredField(undefined);
    imeInput.value = "typed";
    imeInput.setSelectionRange(5, 5);
    fireEvent(imeInput, insert("typed", undefined));
    controller.noteTextField(
      field({
        text: "typed",
        selectionStart: 5,
        selectionEnd: 5,
        appliedSeq: 1,
        sampleSeq: 1,
      }),
    );

    controller.setInputAccess("none");
    imeInput.value = "typed!";
    imeInput.setSelectionRange(6, 6);
    fireEvent(imeInput, insert("!", undefined));
    fireEvent.keyDown(imeInput, { key: "ArrowLeft", code: "ArrowLeft" });
    fireEvent.keyUp(imeInput, { key: "ArrowLeft", code: "ArrowLeft" });
    const beforeReconnect = sent.length;
    controller.noteStreamLost(true);
    controller.noteStreamOpened(true);
    controller.noteArmed(2);
    controller.noteTextFieldReady(true);
    controller.noteTextField(
      field({
        text: "typed",
        selectionStart: 5,
        selectionEnd: 5,
        sampleSeq: 0,
      }),
    );
    controller.setInputAccess("all");
    controller.notePresentedFrame(presentedAt(2));

    expect(
      sent
        .slice(beforeReconnect)
        .filter(
          (frame) =>
            frame.kind === "textEdit" ||
            (frame.kind === "keyboard" && frame.code === "ArrowLeft"),
        ),
    ).toMatchObject([
      { kind: "textEdit", armEpoch: 2, editSeq: 1, text: "!" },
      { kind: "keyboard", armEpoch: 2, type: "rawKeyDown", code: "ArrowLeft" },
      { kind: "keyboard", armEpoch: 2, type: "keyUp", code: "ArrowLeft" },
    ]);
  });

  it("retains a held autorepeat and its owed release across a fresh arm", () => {
    const mounted = readyMirroredField(undefined);
    const { controller, imeInput, sent } = mounted;
    controller.notePresentedFrame(presentedAt(1));
    fireEvent.keyDown(imeInput, { key: "ArrowLeft", code: "ArrowLeft" });
    expect(
      sent.filter(
        (frame) =>
          frame.kind === "keyboard" &&
          frame.armEpoch === 1 &&
          frame.type === "rawKeyDown",
      ),
    ).toHaveLength(1);

    const beforeHeldActions = sent.length;
    controller.setInputAccess("none");
    fireEvent.keyDown(imeInput, {
      key: "ArrowLeft",
      code: "ArrowLeft",
      repeat: true,
    });
    fireEvent.keyUp(imeInput, { key: "ArrowLeft", code: "ArrowLeft" });
    expect(sent.slice(beforeHeldActions)).toEqual([]);

    const paintResume = reconnectWithField(mounted, "field-1", "", 0);
    expect(
      sent.filter((frame) => frame.kind === "keyboard" && frame.armEpoch === 2),
    ).toEqual([]);

    paintResume();
    const resumed = sent.filter(
      (frame) => frame.kind === "keyboard" && frame.armEpoch === 2,
    );
    expect(resumed).toHaveLength(2);
    expect(resumed).toMatchObject([
      {
        kind: "keyboard",
        type: "rawKeyDown",
        code: "ArrowLeft",
        autoRepeat: true,
        armEpoch: 2,
        castSequence: 2,
      },
      {
        kind: "keyboard",
        type: "keyUp",
        code: "ArrowLeft",
        armEpoch: 2,
      },
    ]);
    const release = resumed[1];
    if (release.kind !== "keyboard")
      throw new Error("expected the retained repeat release");
    expect(release).not.toHaveProperty("castSequence");
  });

  it("does not carry a release across arms without a retained repeat down", () => {
    const mounted = readyMirroredField(undefined);
    const { controller, imeInput, sent } = mounted;
    controller.notePresentedFrame(presentedAt(1));
    fireEvent.keyDown(imeInput, { key: "ArrowLeft", code: "ArrowLeft" });
    const beforeRelease = sent.length;
    controller.setInputAccess("none");
    fireEvent.keyUp(imeInput, { key: "ArrowLeft", code: "ArrowLeft" });
    expect(sent.slice(beforeRelease)).toEqual([]);

    const paintResume = reconnectWithField(mounted, "field-1", "", 0);
    expect(
      sent.filter((frame) => frame.kind === "keyboard" && frame.armEpoch === 2),
    ).toEqual([]);
    paintResume();
    expect(
      sent.filter((frame) => frame.kind === "keyboard" && frame.armEpoch === 2),
    ).toEqual([]);
  });

  it("releases a repeat that stayed physically down until after reconnect", () => {
    const mounted = readyMirroredField(undefined);
    const { controller, imeInput, sent } = mounted;
    controller.notePresentedFrame(presentedAt(1));
    fireEvent.keyDown(imeInput, { key: "ArrowLeft", code: "ArrowLeft" });
    controller.setInputAccess("none");
    fireEvent.keyDown(imeInput, {
      key: "ArrowLeft",
      code: "ArrowLeft",
      repeat: true,
    });

    const paintResume = reconnectWithField(mounted, "field-1", "", 0);
    expect(
      sent.filter((frame) => frame.kind === "keyboard" && frame.armEpoch === 2),
    ).toEqual([]);

    paintResume();
    const resumedBeforeRelease = sent.filter(
      (frame) => frame.kind === "keyboard" && frame.armEpoch === 2,
    );
    expect(resumedBeforeRelease).toHaveLength(1);
    expect(resumedBeforeRelease).toMatchObject([
      {
        kind: "keyboard",
        type: "rawKeyDown",
        code: "ArrowLeft",
        autoRepeat: true,
        armEpoch: 2,
        castSequence: 2,
      },
    ]);

    fireEvent.keyUp(imeInput, { key: "ArrowLeft", code: "ArrowLeft" });
    const resumedAfterRelease = sent.filter(
      (frame) => frame.kind === "keyboard" && frame.armEpoch === 2,
    );
    expect(resumedAfterRelease).toHaveLength(2);
    const release = resumedAfterRelease[1];
    if (release.kind !== "keyboard")
      throw new Error("expected the release on the resumed arm");
    expect(release.type).toBe("keyUp");
    expect(release).not.toHaveProperty("castSequence");
  });

  it("drops the held repeat and release when reconnect reports a different target", () => {
    const mounted = readyMirroredField(undefined);
    const { controller, imeInput, sent } = mounted;
    controller.notePresentedFrame(presentedAt(1));
    fireEvent.keyDown(imeInput, { key: "ArrowLeft", code: "ArrowLeft" });
    controller.setInputAccess("none");
    fireEvent.keyDown(imeInput, {
      key: "ArrowLeft",
      code: "ArrowLeft",
      repeat: true,
    });
    fireEvent.keyUp(imeInput, { key: "ArrowLeft", code: "ArrowLeft" });

    const paintResume = reconnectWithField(mounted, "field-2", "", 0);
    expect(
      sent.filter((frame) => frame.kind === "keyboard" && frame.armEpoch === 2),
    ).toEqual([]);
    paintResume();
    expect(
      sent.filter((frame) => frame.kind === "keyboard" && frame.armEpoch === 2),
    ).toEqual([]);
  });

  it("replays a compatible held relative deletion once from the unchanged baseline", () => {
    const { controller, imeInput, sent } = readyMirroredField(undefined);
    controller.noteTextField(
      field({ text: "ab", selectionStart: 2, selectionEnd: 2, sampleSeq: 1 }),
    );
    controller.setInputAccess("none");
    imeInput.value = "a";
    imeInput.setSelectionRange(1, 1);
    fireEvent(imeInput, insert("", "deleteContentBackward"));
    expect(sent.filter((frame) => frame.kind === "textEdit")).toEqual([]);

    controller.noteStreamLost(true);
    const arm = controller.noteStreamOpened(true);
    expect(arm).toMatchObject({
      resumeField: { documentToken: "document-1", targetToken: "field-1" },
    });
    controller.noteArmed(2);
    controller.noteTextFieldReady(true);
    controller.noteTextField(
      field({ text: "ab", selectionStart: 2, selectionEnd: 2, sampleSeq: 0 }),
    );
    controller.setInputAccess("all");

    expect(sent.filter((frame) => frame.kind === "textEdit")).toMatchObject([
      {
        kind: "textEdit",
        armEpoch: 2,
        editSeq: 1,
        deleteBefore: 1,
        deleteAfter: 0,
        text: "",
      },
    ]);
    expect(sent.filter((frame) => frame.kind === "textEdit")).toHaveLength(1);
  });

  it.each(["continued", "fresh subscription"] as const)(
    "drops a held insertion after a same-field caret move on %s",
    (resumeKind) => {
      const { controller, imeInput, sent } = readyMirroredField(undefined);
      controller.noteTextField(
        field({ text: "ab", selectionStart: 2, selectionEnd: 2, sampleSeq: 1 }),
      );
      controller.setInputAccess("none");
      imeInput.value = "abc";
      imeInput.setSelectionRange(3, 3);
      fireEvent(imeInput, insert("c", "insertText"));
      expect(sent.filter((frame) => frame.kind === "textEdit")).toEqual([]);

      controller.noteTextField(
        field({ text: "ab", selectionStart: 0, selectionEnd: 0, sampleSeq: 2 }),
      );
      if (resumeKind === "fresh subscription") {
        controller.noteStreamLost(true);
        controller.noteStreamOpened(true);
        controller.noteArmed(2);
        controller.noteTextFieldReady(true);
        controller.noteTextField(
          field({
            text: "ab",
            selectionStart: 0,
            selectionEnd: 0,
            sampleSeq: 0,
          }),
        );
      }
      controller.setInputAccess("all");

      expect(sent.filter((frame) => frame.kind === "textEdit")).toEqual([]);
      expect(imeInput.value).toBe("ab");
      expect(imeInput.selectionStart).toBe(0);
    },
  );

  it("sends a local selection before an insertion at the selected caret", () => {
    const { controller, imeInput, sent } = readyMirroredField(undefined);
    controller.noteTextField(
      field({ text: "ab", selectionStart: 2, selectionEnd: 2, sampleSeq: 1 }),
    );
    imeInput.setSelectionRange(0, 0);
    fireEvent.select(imeInput);
    act(() => runNextAnimationFrame());
    imeInput.value = "!ab";
    imeInput.setSelectionRange(1, 1);
    fireEvent(imeInput, insert("!", "insertText"));

    expect(
      sent.filter(
        (frame) => frame.kind === "textSelect" || frame.kind === "textEdit",
      ),
    ).toMatchObject([
      { kind: "textSelect", editSeq: 1, selectionStart: 0, selectionEnd: 0 },
      { kind: "textEdit", editSeq: 2, text: "!" },
    ]);
  });

  it.each(["continued", "fresh subscription"] as const)(
    "drops a held relative deletion when a same-field sample moves its original caret on %s",
    (resumeKind) => {
      const { controller, imeInput, sent } = readyMirroredField(undefined);
      controller.noteTextField(
        field({ text: "ab", selectionStart: 2, selectionEnd: 2, sampleSeq: 1 }),
      );
      controller.setInputAccess("none");
      imeInput.value = "a";
      imeInput.setSelectionRange(1, 1);
      fireEvent(imeInput, insert("", "deleteContentBackward"));
      expect(sent.filter((frame) => frame.kind === "textEdit")).toEqual([]);

      controller.noteTextField(
        field({ text: "ab", selectionStart: 1, selectionEnd: 1, sampleSeq: 2 }),
      );
      if (resumeKind === "fresh subscription") {
        controller.noteStreamLost(true);
        controller.noteStreamOpened(true);
        controller.noteArmed(2);
        controller.noteTextFieldReady(true);
        controller.noteTextField(
          field({
            text: "ab",
            selectionStart: 1,
            selectionEnd: 1,
            sampleSeq: 0,
          }),
        );
      }
      controller.setInputAccess("all");

      expect(sent.filter((frame) => frame.kind === "textEdit")).toEqual([]);
      expect(imeInput.value).toBe("ab");
      expect(imeInput.selectionStart).toBe(1);
    },
  );

  describe("a reconnect snapshot against the sent tail", () => {
    function sendThenHold() {
      const mounted = readyMirroredField(undefined);
      const { controller, imeInput } = mounted;
      imeInput.value = "a";
      imeInput.setSelectionRange(1, 1);
      fireEvent(imeInput, insert("a", undefined));
      imeInput.value = "ab";
      imeInput.setSelectionRange(2, 2);
      fireEvent(imeInput, insert("b", undefined));
      controller.setInputAccess("none");
      imeInput.value = "ac";
      imeInput.setSelectionRange(2, 2);
      fireEvent(imeInput, insert("c", "insertReplacementText"));
      return mounted;
    }

    function reconnect(mounted: MountedController, snapshot: TextField): void {
      const { controller } = mounted;
      controller.noteStreamLost(true);
      controller.noteStreamOpened(true);
      controller.noteArmed(2);
      controller.noteTextFieldReady(true);
      controller.noteTextField(snapshot);
      controller.setInputAccess("all");
    }

    it("sends the unsent suffix from editSeq 1, untold, when the snapshot shows every sent edit", () => {
      const mounted = sendThenHold();

      reconnect(
        mounted,
        field({ text: "ab", selectionStart: 2, selectionEnd: 2 }),
      );

      expect(
        mounted.sent.filter(
          (frame) => frame.kind === "textEdit" && frame.armEpoch === 2,
        ),
      ).toMatchObject([{ editSeq: 1, text: "c", deleteBefore: 1 }]);
      expect(timesTold(mounted.fieldConflicts)).toBe(0);
    });

    it("sends nothing, even a plain insertion, and tells once when the snapshot lacks a sent edit", () => {
      const mounted = readyMirroredField(undefined);
      const { controller, imeInput } = mounted;
      imeInput.value = "a";
      imeInput.setSelectionRange(1, 1);
      fireEvent(imeInput, insert("a", undefined));
      imeInput.value = "ab";
      imeInput.setSelectionRange(2, 2);
      fireEvent(imeInput, insert("b", undefined));
      controller.setInputAccess("none");
      imeInput.value = "ab!";
      imeInput.setSelectionRange(3, 3);
      fireEvent(imeInput, insert("!", undefined));

      reconnect(
        mounted,
        field({ text: "a", selectionStart: 1, selectionEnd: 1 }),
      );

      expect(
        mounted.sent.filter(
          (frame) => frame.kind === "textEdit" && frame.armEpoch === 2,
        ),
      ).toEqual([]);
      expect(timesTold(mounted.fieldConflicts)).toBe(1);
    });

    it("sends nothing and tells once when the snapshot shows only part of the sent edits", () => {
      const mounted = sendThenHold();

      reconnect(
        mounted,
        field({ text: "a", selectionStart: 1, selectionEnd: 1 }),
      );

      expect(
        mounted.sent.filter(
          (frame) => frame.kind === "textEdit" && frame.armEpoch === 2,
        ),
      ).toEqual([]);
      expect(timesTold(mounted.fieldConflicts)).toBe(1);
    });
  });

  it("drops a composition commit when reconnect loses its marked range", () => {
    const { controller, imeInput, sent } = readyMirroredField(undefined);
    controller.noteTextField(
      field({
        text: "cat",
        selectionStart: 3,
        selectionEnd: 3,
        composingStart: 0,
        composingEnd: 3,
        sampleSeq: 1,
      }),
    );
    controller.setInputAccess("none");
    fireEvent.compositionStart(imeInput);
    fireEvent.compositionEnd(imeInput, { data: "cat" });
    expect(
      sent.filter((frame) => frame.kind === "textEdit" && !frame.composing),
    ).toEqual([]);

    controller.noteStreamLost(true);
    const arm = controller.noteStreamOpened(true);
    expect(arm).toMatchObject({
      resumeField: { documentToken: "document-1", targetToken: "field-1" },
    });
    controller.noteArmed(2);
    controller.noteTextFieldReady(true);
    controller.noteTextField(
      field({
        text: "cat",
        selectionStart: 3,
        selectionEnd: 3,
        sampleSeq: 0,
      }),
    );
    controller.setInputAccess("all");

    expect(imeInput.value).toBe("cat");
    expect(
      sent.filter((frame) => frame.kind === "textEdit" && frame.armEpoch === 2),
    ).toEqual([]);
  });

  it("restores the fresh field value and selection after an acknowledged mark disappears during composition", () => {
    const { controller, imeInput, sent } = readyMirroredField(undefined);
    controller.noteTextField(
      field({
        text: "cat",
        selectionStart: 3,
        selectionEnd: 3,
        composingStart: 0,
        composingEnd: 3,
        sampleSeq: 1,
      }),
    );
    fireEvent.compositionStart(imeInput);
    expect(sent.filter((frame) => frame.kind === "textEdit")).toEqual([]);

    controller.noteStreamLost(true);
    expect(controller.noteStreamOpened(true)).toMatchObject({
      resumeField: { documentToken: "document-1", targetToken: "field-1" },
    });
    controller.noteArmed(2);
    controller.noteTextFieldReady(true);
    controller.noteTextField(
      field({
        text: "fresh",
        selectionStart: 2,
        selectionEnd: 2,
        sampleSeq: 0,
      }),
    );
    controller.setInputAccess("all");
    expect(imeInput.value).toBe("cat");
    expect(imeInput.selectionStart).toBe(3);

    fireEvent.compositionEnd(imeInput, { data: "cat" });

    expect(imeInput.value).toBe("fresh");
    expect(imeInput.selectionStart).toBe(2);
    expect(imeInput.selectionEnd).toBe(2);
    expect(
      sent.filter((frame) => frame.kind === "textEdit" && frame.armEpoch === 2),
    ).toEqual([]);
  });

  it("keeps native composition DOM until end, then drops a stale marked replacement", () => {
    const { controller, imeInput, sent } = readyMirroredField(undefined);
    controller.noteTextField(
      field({
        text: "cat",
        selectionStart: 3,
        selectionEnd: 3,
        composingStart: 0,
        composingEnd: 3,
        sampleSeq: 1,
      }),
    );
    controller.setInputAccess("none");
    fireEvent.compositionStart(imeInput);
    imeInput.value = "cats";
    imeInput.setSelectionRange(4, 4);
    fireEvent(imeInput, insert("s", "insertCompositionText"));
    expect(sent.filter((frame) => frame.kind === "textEdit")).toEqual([]);

    controller.noteStreamLost(true);
    controller.noteStreamOpened(true);
    controller.noteArmed(2);
    controller.noteTextFieldReady(true);
    controller.noteTextField(
      field({
        text: "dogs",
        selectionStart: 4,
        selectionEnd: 4,
        sampleSeq: 0,
      }),
    );
    controller.setInputAccess("all");

    expect(imeInput.value).toBe("cats");
    fireEvent.compositionEnd(imeInput, { data: "s" });

    expect(imeInput.value).toBe("dogs");
    expect(
      sent.filter((frame) => frame.kind === "textEdit" && frame.armEpoch === 2),
    ).toEqual([]);
  });

  it("keeps edit sequencing across focus changes and does not replay on a held continuation", () => {
    const { controller, imeInput, sent } = readyMirroredField(undefined);
    imeInput.value = "A";
    imeInput.setSelectionRange(1, 1);
    fireEvent(imeInput, insert("A", undefined));
    expect(sent.filter((frame) => frame.kind === "textEdit")).toMatchObject([
      { targetToken: "field-1", editSeq: 1, text: "A" },
    ]);

    controller.setInputAccess("none");
    controller.setInputAccess("all");
    expect(sent.filter((frame) => frame.kind === "textEdit")).toHaveLength(1);

    controller.noteTextField(
      field({ targetToken: "field-2", inputType: "text", multiline: false }),
    );
    imeInput.value = "B";
    imeInput.setSelectionRange(1, 1);
    fireEvent(imeInput, insert("B", undefined));
    expect(sent.filter((frame) => frame.kind === "textEdit")).toMatchObject([
      { targetToken: "field-1", editSeq: 1, text: "A" },
      { targetToken: "field-2", editSeq: 2, text: "B" },
    ]);
  });

  it("forwards identified physical keys raw on coarse pointers and mirrors unidentified and IME text", () => {
    const { controller, imeInput, sent } = readyMirroredField(undefined);

    fireEvent.keyDown(imeInput, { key: "ArrowLeft", code: "ArrowLeft" });
    fireEvent.keyUp(imeInput, { key: "ArrowLeft", code: "ArrowLeft" });
    fireEvent.keyDown(imeInput, { key: "a", code: "KeyA" });
    const beforeInput = new InputEvent("beforeinput", {
      bubbles: true,
      cancelable: true,
      inputType: "insertText",
      data: "a",
    });
    fireEvent(imeInput, beforeInput);
    controller.handleBeforeInput(beforeInput);
    imeInput.value = "a";
    imeInput.setSelectionRange(1, 1);
    fireEvent(imeInput, insert("a", "insertText"));
    fireEvent.keyUp(imeInput, { key: "a", code: "KeyA" });
    controller.noteTextField(
      field({ text: "a", selectionStart: 1, selectionEnd: 1, appliedSeq: 1 }),
    );

    fireEvent.keyDown(imeInput, {
      key: "Unidentified",
      code: "",
      keyCode: 229,
    });
    imeInput.value = "a";
    imeInput.setSelectionRange(1, 1);
    fireEvent(imeInput, insert("a", "insertText"));
    fireEvent.keyUp(imeInput, {
      key: "Unidentified",
      code: "",
      keyCode: 229,
    });

    fireEvent.keyDown(imeInput, {
      key: "Process",
      code: "",
      isComposing: true,
    });
    fireEvent.compositionStart(imeInput);
    imeInput.value = "a日本語";
    imeInput.setSelectionRange(4, 4);
    fireEvent(imeInput, insert("日本語", "insertCompositionText"));
    fireEvent.compositionEnd(imeInput, { data: "日本語" });

    expect(sent.filter((frame) => frame.kind === "keyboard")).toMatchObject([
      { type: "rawKeyDown", code: "ArrowLeft", key: "ArrowLeft" },
      { type: "keyUp", code: "ArrowLeft", key: "ArrowLeft" },
      { type: "rawKeyDown", code: "KeyA", key: "a" },
      { type: "char", code: "KeyA", key: "a" },
      { type: "keyUp", code: "KeyA", key: "a" },
    ]);
    expect(sent.filter((frame) => frame.kind === "textEdit")).toMatchObject([
      { text: "日本語", composing: true },
      { text: "日本語", composing: false },
    ]);
    expect(
      sent.some(
        (frame) => frame.kind === "keyboard" && frame.key === "Unidentified",
      ),
    ).toBe(false);
  });

  it.each(["before", "after"] as const)(
    "keeps the real code-less release glyph when the read ack comes %s keyup",
    (ackOrder) => {
      const mounted = readyMirroredField(undefined);
      const { controller, imeInput, sent } = mounted;
      controller.noteTextField(
        field({
          text: "",
          selectionStart: 0,
          selectionEnd: 0,
          sampleSeq: 1,
        }),
      );
      typeCodeLessCharacter(mounted, {
        key: "A",
        shiftKey: true,
        repeat: false,
        value: "A",
      });

      const acknowledgeRead = () => {
        controller.noteTextField(
          field({
            text: "A",
            selectionStart: 1,
            selectionEnd: 1,
            sampleSeq: 2,
            appliedSeq: 1,
          }),
        );
      };
      if (ackOrder === "before") acknowledgeRead();
      fireEvent.keyUp(imeInput, { key: "a", code: "", shiftKey: false });

      const initialFrames = sent.filter(
        (frame) => frame.kind === "keyboard" || frame.kind === "textRead",
      );
      expect(initialFrames).toMatchObject([
        {
          kind: "keyboard",
          type: "rawKeyDown",
          code: "",
          key: "A",
          modifiers: 8,
        },
        {
          kind: "keyboard",
          type: "char",
          code: "",
          key: "A",
          modifiers: 8,
        },
        { kind: "textRead", editSeq: 1 },
        {
          kind: "keyboard",
          type: "keyUp",
          code: "",
          key: "a",
          modifiers: 0,
        },
      ]);

      const beforeHeldPair = sent.length;
      if (ackOrder === "after") acknowledgeRead();
      controller.setInputAccess("none");
      typeCodeLessCharacter(mounted, {
        key: "A",
        shiftKey: true,
        repeat: false,
        value: "AA",
      });
      fireEvent.keyUp(imeInput, { key: "A", code: "", shiftKey: true });
      expect(sent.slice(beforeHeldPair)).toEqual([]);

      controller.noteTextField(
        field({
          targetToken: "field-2",
          text: "other",
          selectionStart: 5,
          selectionEnd: 5,
          sampleSeq: 3,
          appliedSeq: 1,
        }),
      );
      controller.setInputAccess("all");
      expect(
        sent.slice(beforeHeldPair).filter((frame) => frame.kind === "keyboard"),
      ).toEqual([]);
    },
  );

  it("keeps an owed changed-glyph release through a hold and same-arm field change", () => {
    const mounted = readyMirroredField(undefined);
    const { controller, imeInput, sent } = mounted;
    controller.noteTextField(
      field({ text: "", selectionStart: 0, selectionEnd: 0, sampleSeq: 1 }),
    );
    typeCodeLessCharacter(mounted, {
      key: "A",
      shiftKey: true,
      repeat: false,
      value: "A",
    });
    expect(sent.filter((frame) => frame.kind === "textRead")).toMatchObject([
      { kind: "textRead", editSeq: 1 },
    ]);

    controller.noteTextField(
      field({
        text: "A",
        selectionStart: 1,
        selectionEnd: 1,
        appliedSeq: 1,
        sampleSeq: 2,
      }),
    );
    controller.setInputAccess("none");
    const beforeRelease = sent.length;
    fireEvent.keyUp(imeInput, { key: "a", code: "", shiftKey: false });
    expect(sent.slice(beforeRelease)).toEqual([]);

    controller.noteTextField(
      field({
        targetToken: "field-2",
        text: "other",
        selectionStart: 5,
        selectionEnd: 5,
        sampleSeq: 3,
        appliedSeq: 1,
      }),
    );
    controller.setInputAccess("all");

    const releases = sent.filter(
      (frame) => frame.kind === "keyboard" && frame.type === "keyUp",
    );
    expect(releases).toMatchObject([
      { kind: "keyboard", type: "keyUp", code: "", key: "a", modifiers: 0 },
    ]);
    expect(releases).toHaveLength(1);
    expect(releases[0]).not.toHaveProperty("castSequence");
  });

  it("keeps a code-less changed-Shift repeat as a draft edit and sends the first key's release on neither arm", () => {
    const mounted = readyMirroredField(undefined);
    const { controller, imeInput, sent } = mounted;
    controller.notePresentedFrame(presentedAt(1));
    controller.noteTextField(
      field({ text: "", selectionStart: 0, selectionEnd: 0, sampleSeq: 1 }),
    );
    typeCodeLessCharacter(mounted, {
      key: "A",
      shiftKey: true,
      repeat: false,
      value: "A",
    });
    controller.noteTextField(
      field({
        text: "A",
        selectionStart: 1,
        selectionEnd: 1,
        appliedSeq: 1,
        sampleSeq: 2,
      }),
    );

    controller.setInputAccess("none");
    typeCodeLessCharacter(mounted, {
      key: "a",
      shiftKey: false,
      repeat: true,
      value: "Aa",
    });
    fireEvent.keyUp(imeInput, { key: "A", code: "", shiftKey: true });
    const beforeReconnect = sent.length;

    const paintResume = reconnectWithField(mounted, "field-1", "A", 1);
    paintResume();

    const after = sent.slice(beforeReconnect);
    expect(
      sent.filter(
        (frame) =>
          (frame.kind === "keyboard" &&
            (frame.type === "rawKeyDown" || frame.type === "char") &&
            frame.key === "a") ||
          (frame.kind === "textRead" && frame.armEpoch === 2),
      ),
    ).toEqual([]);
    // The host releases the old route's held keys when that route departs.
    expect(
      sent.filter(
        (frame) => frame.kind === "keyboard" && frame.type === "keyUp",
      ),
    ).toEqual([]);
    expect(after.filter((frame) => frame.kind === "textEdit")).toMatchObject([
      { kind: "textEdit", text: "a" },
    ]);
  });

  it("holds an identified physical key that starts composition and commits it once", () => {
    const { imeInput, sent } = readyMirroredField(undefined);

    fireEvent.keyDown(imeInput, { key: "a", code: "KeyA" });
    expect(sent.filter((frame) => frame.kind === "keyboard")).toEqual([]);

    fireEvent.compositionStart(imeInput);
    imeInput.value = "á";
    imeInput.setSelectionRange(1, 1);
    fireEvent(imeInput, insert("á", "insertCompositionText"));
    fireEvent.compositionEnd(imeInput, { data: "á" });
    fireEvent.keyUp(imeInput, { key: "a", code: "KeyA" });

    expect(sent.filter((frame) => frame.kind === "keyboard")).toEqual([]);
    expect(sent.filter((frame) => frame.kind === "textEdit")).toMatchObject([
      { kind: "textEdit", text: "á", composing: true },
      { kind: "textEdit", text: "á", composing: false },
    ]);
    expect(
      sent.filter((frame) => frame.kind === "textEdit" && !frame.composing),
    ).toHaveLength(1);
  });

  it("uses AltGraph text while keeping real Ctrl+Alt shortcuts raw", () => {
    const { controller, imeInput, sent } = readyMirroredField(undefined);
    const altGraphDown = new KeyboardEvent("keydown", {
      key: "@",
      code: "KeyQ",
      ctrlKey: true,
      altKey: true,
      bubbles: true,
      cancelable: true,
    });
    Object.defineProperty(altGraphDown, "getModifierState", {
      value: (modifier: string) => modifier === "AltGraph",
    });

    fireEvent(imeInput, altGraphDown);
    expect(sent.filter((frame) => frame.kind === "keyboard")).toEqual([]);
    const beforeInput = new InputEvent("beforeinput", {
      bubbles: true,
      cancelable: true,
      inputType: "insertText",
      data: "@",
    });
    fireEvent(imeInput, beforeInput);
    controller.handleBeforeInput(beforeInput);
    imeInput.value = "@";
    imeInput.setSelectionRange(1, 1);
    fireEvent(imeInput, insert("@", "insertText"));
    fireEvent.keyUp(imeInput, {
      key: "@",
      code: "KeyQ",
      ctrlKey: true,
      altKey: true,
    });
    controller.noteTextField(
      field({ text: "@", selectionStart: 1, selectionEnd: 1, appliedSeq: 1 }),
    );

    const shortcutDown = new KeyboardEvent("keydown", {
      key: "q",
      code: "KeyQ",
      ctrlKey: true,
      altKey: true,
      bubbles: true,
      cancelable: true,
    });
    Object.defineProperty(shortcutDown, "getModifierState", {
      value: () => false,
    });
    fireEvent(imeInput, shortcutDown);
    fireEvent.keyUp(imeInput, {
      key: "q",
      code: "KeyQ",
      ctrlKey: true,
      altKey: true,
    });

    expect(sent.filter((frame) => frame.kind === "keyboard")).toMatchObject([
      { type: "rawKeyDown", code: "KeyQ", key: "@" },
      { type: "char", code: "KeyQ", key: "@" },
      { type: "keyUp", code: "KeyQ", key: "@" },
      { type: "rawKeyDown", code: "KeyQ", key: "q" },
      { type: "keyUp", code: "KeyQ", key: "q" },
    ]);
  });

  it("commits mirrored composition before a tap changes targets and preserves its word", () => {
    const { controller, imeInput, overlay, sent } =
      readyMirroredField(undefined);
    controller.notePresentedFrame(presentedAt(7));
    controller.noteTextField(
      field({ text: "", selectionStart: 0, selectionEnd: 0 }),
    );
    fireEvent.compositionStart(imeInput);
    imeInput.value = "word";
    imeInput.setSelectionRange(4, 4);
    fireEvent(imeInput, insert("word", "insertCompositionText"));

    fireTap(overlay, { clientX: 200, clientY: 300 });
    controller.noteTextField(
      field({
        targetToken: "field-2",
        text: "next",
        selectionStart: 4,
        selectionEnd: 4,
      }),
    );

    const ordered = sent.filter(
      (frame) => frame.kind === "textEdit" || frame.kind === "pointer",
    );
    expect(ordered).toMatchObject([
      { kind: "textEdit", text: "word", composing: true },
      { kind: "textEdit", text: "word", composing: false },
      { kind: "pointer", type: "down" },
      { kind: "pointer", type: "up" },
    ]);
    expect(imeInput.value).toBe("next");
  });

  it("commits mirrored composition before native touchStart", () => {
    coarsePointer();
    const mounted = mountController({
      readHostIsMac: () => false,
      readNativeTouch: () => true,
    });
    const { controller, imeInput, overlay, sent } = mounted;
    controller.notePresentedFrame(presentedAt(7));
    controller.noteTextFieldReady(true);
    imeInput.focus();
    armViaGesture(mounted, 1);
    controller.noteTextField(
      field({ text: "", selectionStart: 0, selectionEnd: 0 }),
    );
    fireEvent.compositionStart(imeInput);
    imeInput.value = "word";
    imeInput.setSelectionRange(4, 4);
    fireEvent(imeInput, insert("word", "insertCompositionText"));

    fireEvent.pointerDown(overlay, {
      pointerId: 31,
      pointerType: "touch",
      isPrimary: true,
      button: 0,
      buttons: 1,
      clientX: 200,
      clientY: 300,
    });

    expect(
      sent.filter(
        (frame) =>
          frame.kind === "textEdit" ||
          (frame.kind === "pointer" && frame.type === "touchStart"),
      ),
    ).toMatchObject([
      { kind: "textEdit", text: "word", composing: true },
      { kind: "textEdit", text: "word", composing: false },
      { kind: "pointer", type: "touchStart" },
    ]);
  });

  it("retains a physical key prediction through a stale snapshot and reconciles its read acknowledgement", () => {
    const { controller, imeInput, sent } = readyMirroredField(undefined);
    controller.noteTextField(
      field({
        text: "ab",
        selectionStart: 1,
        selectionEnd: 1,
        sampleSeq: 1,
      }),
    );

    fireEvent.keyDown(imeInput, { key: "x", code: "KeyX" });
    const beforeInput = new InputEvent("beforeinput", {
      bubbles: true,
      cancelable: true,
      inputType: "insertText",
      data: "x",
    });
    fireEvent(imeInput, beforeInput);
    controller.handleBeforeInput(beforeInput);
    imeInput.value = "axb";
    imeInput.setSelectionRange(2, 2);
    fireEvent(imeInput, insert("x", "insertText"));
    fireEvent.keyUp(imeInput, { key: "x", code: "KeyX" });

    expect(sent.filter((frame) => frame.kind === "textRead")).toMatchObject([
      {
        kind: "textRead",
        editSeq: 1,
        documentToken: "document-1",
        targetToken: "field-1",
      },
    ]);
    expect(
      sent
        .filter(
          (frame) =>
            frame.kind === "keyboard" ||
            frame.kind === "textRead" ||
            frame.kind === "textEdit" ||
            frame.kind === "insertText",
        )
        .map((frame) => frame.kind),
    ).toEqual(["keyboard", "keyboard", "textRead", "keyboard"]);
    expect(
      sent.filter(
        (frame) =>
          frame.kind === "keyboard" &&
          frame.type === "char" &&
          frame.key === "x",
      ),
    ).toHaveLength(1);

    controller.noteTextField(
      field({
        text: "ab",
        selectionStart: 1,
        selectionEnd: 1,
        sampleSeq: 2,
        appliedSeq: 0,
      }),
    );
    expect(imeInput.value).toBe("axb");
    expect(imeInput.selectionStart).toBe(2);
    expect(
      sent.filter(
        (frame) =>
          frame.kind === "keyboard" &&
          frame.type === "keyUp" &&
          frame.key === "x",
      ),
    ).toHaveLength(1);

    controller.noteTextField(
      field({
        text: "aéb",
        selectionStart: 2,
        selectionEnd: 2,
        sampleSeq: 3,
        appliedSeq: 1,
      }),
    );
    expect(imeInput.value).toBe("aéb");
    expect(imeInput.selectionStart).toBe(2);
    expect(sent.filter((frame) => frame.kind === "textRead")).toHaveLength(1);
    expect(sent.filter((frame) => frame.kind === "textEdit")).toEqual([]);
    expect(
      sent.filter(
        (frame) =>
          frame.kind === "keyboard" &&
          frame.type === "keyUp" &&
          frame.key === "x",
      ),
    ).toHaveLength(1);
  });

  it("keeps a physical key's text as the field's draft and sends it as one edit after the resume", () => {
    const { controller, imeInput, sent } = readyMirroredField(undefined);
    controller.setInputAccess("none");
    fireEvent.keyDown(imeInput, { key: "x", code: "KeyX" });
    const beforeInput = new InputEvent("beforeinput", {
      bubbles: true,
      cancelable: true,
      inputType: "insertText",
      data: "x",
    });
    fireEvent(imeInput, beforeInput);
    controller.handleBeforeInput(beforeInput);
    imeInput.value = "x";
    imeInput.setSelectionRange(1, 1);
    fireEvent(imeInput, insert("x", "insertText"));
    fireEvent.keyUp(imeInput, { key: "x", code: "KeyX" });
    const keyOrRead = (): unknown[] =>
      sent.filter(
        (frame) => frame.kind === "keyboard" || frame.kind === "textRead",
      );
    expect(keyOrRead()).toEqual([]);

    controller.noteStreamLost(true);
    controller.noteStreamOpened(true);
    controller.noteArmed(2);
    controller.noteTextFieldReady(true);
    controller.noteTextField(
      field({
        text: "",
        selectionStart: 0,
        selectionEnd: 0,
        sampleSeq: 2,
        appliedSeq: 0,
      }),
    );
    controller.setInputAccess("all");
    controller.notePresentedFrame(presentedAt(2));

    expect(keyOrRead()).toEqual([]);
    expect(sent.filter((frame) => frame.kind === "textEdit")).toMatchObject([
      { kind: "textEdit", text: "x", armEpoch: 2 },
    ]);
  });

  it("uses the fresh reconnect snapshot without resending an already sent physical key", () => {
    const { controller, imeInput, sent } = readyMirroredField(undefined);
    fireEvent.keyDown(imeInput, { key: "x", code: "KeyX" });
    const beforeInput = new InputEvent("beforeinput", {
      bubbles: true,
      cancelable: true,
      inputType: "insertText",
      data: "x",
    });
    fireEvent(imeInput, beforeInput);
    controller.handleBeforeInput(beforeInput);
    imeInput.value = "x";
    imeInput.setSelectionRange(1, 1);
    fireEvent(imeInput, insert("x", "insertText"));
    fireEvent.keyUp(imeInput, { key: "x", code: "KeyX" });

    const sentPhysical = sent.filter(
      (frame) =>
        frame.kind === "keyboard" &&
        (frame.type === "rawKeyDown" || frame.type === "char"),
    );
    expect(sentPhysical).toHaveLength(2);
    expect(sent.filter((frame) => frame.kind === "textRead")).toHaveLength(1);

    controller.noteStreamLost(true);
    controller.noteStreamOpened(true);
    controller.noteArmed(2);
    controller.noteTextFieldReady(true);
    controller.noteTextField(
      field({
        text: "x",
        selectionStart: 1,
        selectionEnd: 1,
        sampleSeq: 2,
        appliedSeq: 0,
      }),
    );
    controller.setInputAccess("all");

    expect(
      sent.filter(
        (frame) =>
          frame.kind === "keyboard" &&
          (frame.type === "rawKeyDown" || frame.type === "char"),
      ),
    ).toHaveLength(2);
    expect(sent.filter((frame) => frame.kind === "textRead")).toHaveLength(1);
    expect(imeInput.value).toBe("x");
    expect(imeInput.selectionStart).toBe(1);
  });

  it("waits for an earlier edit acknowledgement before sending the physical key and read", () => {
    const { controller, imeInput, sent } = readyMirroredField(undefined);
    imeInput.value = "A";
    imeInput.setSelectionRange(1, 1);
    fireEvent(imeInput, insert("A", undefined));
    expect(sent.filter((frame) => frame.kind === "textEdit")).toMatchObject([
      { kind: "textEdit", editSeq: 1, text: "A" },
    ]);

    fireEvent.keyDown(imeInput, { key: "x", code: "KeyX" });
    const beforeInput = new InputEvent("beforeinput", {
      bubbles: true,
      cancelable: true,
      inputType: "insertText",
      data: "x",
    });
    fireEvent(imeInput, beforeInput);
    controller.handleBeforeInput(beforeInput);
    imeInput.value = "Ax";
    imeInput.setSelectionRange(2, 2);
    fireEvent(imeInput, insert("x", "insertText"));
    fireEvent.keyUp(imeInput, { key: "x", code: "KeyX" });

    expect(
      sent.filter(
        (frame) => frame.kind === "keyboard" || frame.kind === "textRead",
      ),
    ).toEqual([]);

    controller.noteTextField(
      field({
        text: "A",
        selectionStart: 1,
        selectionEnd: 1,
        appliedSeq: 1,
        sampleSeq: 1,
      }),
    );
    expect(
      sent.filter(
        (frame) =>
          frame.kind === "textEdit" ||
          frame.kind === "keyboard" ||
          frame.kind === "textRead",
      ),
    ).toMatchObject([
      { kind: "textEdit", editSeq: 1, text: "A" },
      { kind: "keyboard", type: "rawKeyDown", key: "x" },
      { kind: "keyboard", type: "char", key: "x" },
      { kind: "textRead", editSeq: 2 },
      { kind: "keyboard", type: "keyUp", key: "x" },
    ]);
    controller.noteTextField(
      field({
        text: "Ax",
        selectionStart: 2,
        selectionEnd: 2,
        appliedSeq: 2,
        sampleSeq: 2,
      }),
    );
    expect(
      sent.filter(
        (frame) =>
          frame.kind === "keyboard" &&
          frame.type === "keyUp" &&
          frame.key === "x",
      ),
    ).toHaveLength(1);
    expect(imeInput.value).toBe("Ax");
    expect(imeInput.selectionStart).toBe(2);
  });

  it("holds later mirrored edits and keys behind a physical textRead until its snapshot arrives", () => {
    const { controller, imeInput, sent } = readyMirroredField(undefined);
    controller.noteTextField(
      field({ text: "", selectionStart: 0, selectionEnd: 0, sampleSeq: 1 }),
    );
    fireEvent.keyDown(imeInput, { key: "x", code: "KeyX" });
    const beforeInput = new InputEvent("beforeinput", {
      bubbles: true,
      cancelable: true,
      inputType: "insertText",
      data: "x",
    });
    fireEvent(imeInput, beforeInput);
    controller.handleBeforeInput(beforeInput);
    imeInput.value = "x";
    imeInput.setSelectionRange(1, 1);
    fireEvent(imeInput, insert("x", "insertText"));
    fireEvent.keyUp(imeInput, { key: "x", code: "KeyX" });

    imeInput.value = "xy";
    imeInput.setSelectionRange(2, 2);
    fireEvent(imeInput, insert("y", "insertText"));
    fireEvent.keyDown(imeInput, { key: "ArrowLeft", code: "ArrowLeft" });
    fireEvent.keyUp(imeInput, { key: "ArrowLeft", code: "ArrowLeft" });
    expect(sent.filter((frame) => frame.kind === "textRead")).toMatchObject([
      { kind: "textRead", editSeq: 1 },
    ]);
    expect(
      sent.filter(
        (frame) =>
          frame.kind === "textEdit" ||
          (frame.kind === "keyboard" && frame.code === "ArrowLeft"),
      ),
    ).toEqual([]);

    controller.noteTextField(
      field({
        text: "x",
        selectionStart: 1,
        selectionEnd: 1,
        appliedSeq: 1,
        sampleSeq: 2,
      }),
    );
    expect(
      sent.filter(
        (frame) =>
          frame.kind === "textRead" ||
          frame.kind === "textEdit" ||
          (frame.kind === "keyboard" && frame.code === "ArrowLeft"),
      ),
    ).toMatchObject([
      { kind: "textRead", editSeq: 1 },
      { kind: "textEdit", editSeq: 2, text: "y" },
      { kind: "keyboard", type: "rawKeyDown", code: "ArrowLeft" },
      { kind: "keyboard", type: "keyUp", code: "ArrowLeft" },
    ]);
  });

  it("releases a sent key across a target change without sending the queued next key", () => {
    const { controller, imeInput, sent } = readyMirroredField(undefined);
    controller.noteTextField(
      field({ text: "a", selectionStart: 1, selectionEnd: 1, sampleSeq: 1 }),
    );
    fireEvent.keyDown(imeInput, { key: "x", code: "KeyX" });
    const xBeforeInput = new InputEvent("beforeinput", {
      bubbles: true,
      cancelable: true,
      inputType: "insertText",
      data: "x",
    });
    fireEvent(imeInput, xBeforeInput);
    controller.handleBeforeInput(xBeforeInput);
    imeInput.value = "ax";
    imeInput.setSelectionRange(2, 2);
    fireEvent(imeInput, insert("x", "insertText"));

    fireEvent.keyDown(imeInput, { key: "y", code: "KeyY" });
    const yBeforeInput = new InputEvent("beforeinput", {
      bubbles: true,
      cancelable: true,
      inputType: "insertText",
      data: "y",
    });
    fireEvent(imeInput, yBeforeInput);
    controller.handleBeforeInput(yBeforeInput);
    imeInput.value = "axy";
    imeInput.setSelectionRange(3, 3);
    fireEvent(imeInput, insert("y", "insertText"));
    expect(
      sent.flatMap((frame) =>
        frame.kind === "keyboard" ? [[frame.type, frame.code, frame.key]] : [],
      ),
    ).toEqual([
      ["rawKeyDown", "KeyX", "x"],
      ["char", "KeyX", "x"],
    ]);
    fireEvent.keyUp(imeInput, { key: "x", code: "KeyX" });
    expect(sent.filter((frame) => frame.kind === "textRead")).toMatchObject([
      { editSeq: 1 },
    ]);

    controller.noteTextField(
      field({
        targetToken: "field-2",
        text: "other",
        selectionStart: 5,
        selectionEnd: 5,
        sampleSeq: 2,
      }),
    );
    fireEvent.keyUp(imeInput, { key: "y", code: "KeyY" });

    expect(
      sent.flatMap((frame) =>
        frame.kind === "keyboard" ? [[frame.type, frame.code, frame.key]] : [],
      ),
    ).toEqual([
      ["rawKeyDown", "KeyX", "x"],
      ["char", "KeyX", "x"],
      ["keyUp", "KeyX", "x"],
    ]);
    expect(sent.filter((frame) => frame.kind === "textEdit")).toEqual([]);
  });

  it("releases only the sent key after a held target change retires the queued key", () => {
    const { controller, imeInput, sent } = readyMirroredField(undefined);
    controller.noteTextField(
      field({ text: "a", selectionStart: 1, selectionEnd: 1, sampleSeq: 1 }),
    );
    fireEvent.keyDown(imeInput, { key: "x", code: "KeyX" });
    const xBeforeInput = new InputEvent("beforeinput", {
      bubbles: true,
      cancelable: true,
      inputType: "insertText",
      data: "x",
    });
    fireEvent(imeInput, xBeforeInput);
    controller.handleBeforeInput(xBeforeInput);
    imeInput.value = "ax";
    imeInput.setSelectionRange(2, 2);
    fireEvent(imeInput, insert("x", "insertText"));

    fireEvent.keyDown(imeInput, { key: "y", code: "KeyY" });
    const yBeforeInput = new InputEvent("beforeinput", {
      bubbles: true,
      cancelable: true,
      inputType: "insertText",
      data: "y",
    });
    fireEvent(imeInput, yBeforeInput);
    controller.handleBeforeInput(yBeforeInput);
    imeInput.value = "axy";
    imeInput.setSelectionRange(3, 3);
    fireEvent(imeInput, insert("y", "insertText"));
    controller.setInputAccess("none");
    const beforeHeldRelease = sent.length;
    fireEvent.keyUp(imeInput, { key: "x", code: "KeyX" });
    expect(sent.slice(beforeHeldRelease)).toEqual([]);

    controller.noteTextField(
      field({
        targetToken: "field-2",
        text: "other",
        selectionStart: 5,
        selectionEnd: 5,
        sampleSeq: 2,
      }),
    );
    controller.setInputAccess("all");
    fireEvent.keyUp(imeInput, { key: "y", code: "KeyY" });

    expect(
      sent.flatMap((frame) =>
        frame.kind === "keyboard" ? [[frame.type, frame.code, frame.key]] : [],
      ),
    ).toEqual([
      ["rawKeyDown", "KeyX", "x"],
      ["char", "KeyX", "x"],
      ["keyUp", "KeyX", "x"],
    ]);
    expect(sent.filter((frame) => frame.kind === "textRead")).toHaveLength(1);
    expect(sent.filter((frame) => frame.kind === "textEdit")).toEqual([]);
  });

  it.each([
    ["prevented", "ab", 1],
    ["transformed", "aéb", 2],
  ] as const)(
    "applies a %s physical character from its textRead acknowledgement",
    (_case, acknowledgedText, acknowledgedCaret) => {
      const { controller, imeInput, sent } = readyMirroredField(undefined);
      controller.noteTextField(
        field({ text: "ab", selectionStart: 1, selectionEnd: 1, sampleSeq: 1 }),
      );

      fireEvent.keyDown(imeInput, { key: "x", code: "KeyX" });
      const beforeInput = new InputEvent("beforeinput", {
        bubbles: true,
        cancelable: true,
        inputType: "insertText",
        data: "x",
      });
      fireEvent(imeInput, beforeInput);
      controller.handleBeforeInput(beforeInput);
      imeInput.value = "axb";
      imeInput.setSelectionRange(2, 2);
      fireEvent(imeInput, insert("x", "insertText"));
      fireEvent.keyUp(imeInput, { key: "x", code: "KeyX" });

      controller.noteTextField(
        field({
          text: acknowledgedText,
          selectionStart: acknowledgedCaret,
          selectionEnd: acknowledgedCaret,
          appliedSeq: 1,
          sampleSeq: 2,
        }),
      );

      expect(imeInput.value).toBe(acknowledgedText);
      expect(imeInput.selectionStart).toBe(acknowledgedCaret);
      expect(sent.filter((frame) => frame.kind === "textRead")).toHaveLength(1);
      expect(sent.filter((frame) => frame.kind === "textEdit")).toEqual([]);
      expect(
        sent.filter(
          (frame) =>
            frame.kind === "keyboard" &&
            frame.type === "char" &&
            frame.key === "x",
        ),
      ).toHaveLength(1);
    },
  );

  it("holds ordered edits, selections, and keys until the stream resumes", () => {
    const { controller, imeInput, sent } = readyMirroredField(undefined);
    controller.setInputAccess("none");
    imeInput.value = "a";
    imeInput.setSelectionRange(1, 1);
    fireEvent(imeInput, insert("a", undefined));
    imeInput.setSelectionRange(0, 0);
    fireEvent.select(imeInput);
    act(() => runNextAnimationFrame());
    fireEvent.keyDown(imeInput, { key: "ArrowLeft", code: "ArrowLeft" });

    expect(
      sent.filter((frame) =>
        ["textEdit", "textSelect", "keyboard"].includes(frame.kind),
      ),
    ).toEqual([]);
    controller.setInputAccess("all");
    expect(
      sent
        .filter((frame) =>
          ["textEdit", "textSelect", "keyboard"].includes(frame.kind),
        )
        .map((frame) => frame.kind),
    ).toEqual(["textEdit", "textSelect", "keyboard"]);
  });

  it.each([3_000, 8_000])(
    "keeps composition and keyboard focus through a %s ms held interruption",
    (interruptionMs) => {
      vi.useFakeTimers();
      const mounted = readyMirroredField(undefined);
      const { controller, imeInput, sent } = mounted;
      controller.setInputAccess("none");
      fireEvent.compositionStart(imeInput);
      imeInput.value = "漢";
      imeInput.setSelectionRange(1, 1);
      fireEvent(imeInput, insert("漢", "insertCompositionText"));
      fireEvent.keyDown(imeInput, { key: "ArrowRight", code: "ArrowRight" });
      fireEvent.keyUp(imeInput, { key: "ArrowRight", code: "ArrowRight" });

      act(() => {
        void vi.advanceTimersByTime(interruptionMs);
      });
      expect(document.activeElement).toBe(imeInput);
      expect(imeInput.value).toBe("漢");
      expect(
        sent.filter(
          (frame) =>
            frame.kind === "textEdit" ||
            frame.kind === "textSelect" ||
            frame.kind === "keyboard",
        ),
      ).toEqual([]);

      fireEvent.compositionEnd(imeInput, { data: "漢" });
      controller.setInputAccess("all");
      expect(document.activeElement).toBe(imeInput);
      expect(sent.filter((frame) => frame.kind === "textEdit")).toMatchObject([
        { kind: "textEdit", text: "漢", composing: true },
        { kind: "textEdit", text: "漢", composing: false },
      ]);
    },
  );

  it.each([
    ["textFieldReady false", true],
    ["an older minor with no readiness frame", false],
  ] as const)(
    "uses the sentinel and legacy keys path for %s",
    (_case, sendsReadiness) => {
      coarsePointer();
      const mounted = mountController(undefined);
      const { controller, imeInput, sent } = mounted;
      if (sendsReadiness) controller.noteTextFieldReady(false);
      controller.noteTextFocusReady(false);
      armViaGesture(mounted, 3);
      controller.noteTextFocus(
        textFocusFrame({
          armEpoch: 3,
          documentRevision: 1,
          settledTapId: null,
          editable: true,
        }),
      );

      expect(imeInput.value).toBe("\u200b");
      expect(imeInput.getAttribute("autocapitalize")).toBe("none");
      expect(imeInput.getAttribute("autocorrect")).toBe("off");
      expect(imeInput.getAttribute("spellcheck")).toBe("false");
      fireEvent.keyDown(imeInput, { key: "Backspace", code: "Backspace" });
      imeInput.value = "";
      fireEvent(
        imeInput,
        new InputEvent("input", {
          bubbles: true,
          inputType: "deleteContentBackward",
        }),
      );
      fireEvent.keyUp(imeInput, { key: "Backspace", code: "Backspace" });
      expect(sent.some((frame) => frame.kind === "textEdit")).toBe(false);
      expect(imeInput.value).toBe("\u200b");
      expect(
        sent
          .filter((frame) => frame.kind === "keyboard")
          .map((frame) => [frame.type, frame.key]),
      ).toEqual([
        ["rawKeyDown", "Backspace"],
        ["keyUp", "Backspace"],
      ]);

      imeInput.value = "";
      fireEvent(
        imeInput,
        new InputEvent("input", {
          bubbles: true,
          inputType: "deleteContentBackward",
        }),
      );
      expect(imeInput.value).toBe("\u200b");
      expect(
        sent
          .filter((frame) => frame.kind === "keyboard")
          .map((frame) => [frame.type, frame.key]),
      ).toEqual([
        ["rawKeyDown", "Backspace"],
        ["keyUp", "Backspace"],
        ["rawKeyDown", "Backspace"],
        ["keyUp", "Backspace"],
      ]);
    },
  );

  describe("a keys-mode composition across a lost or held connection", () => {
    function openKeysComposition() {
      const mounted = readyMirroredField(undefined);
      const { controller, imeInput } = mounted;
      controller.noteTextField(
        field({
          mode: "keys",
          inputType: "password",
          multiline: false,
          text: "",
        }),
      );
      fireEvent.compositionStart(imeInput);
      imeInput.value = "秘密";
      fireEvent(imeInput, insert("秘密", "insertCompositionText"));
      return mounted;
    }

    function typedFrames(sent: MountedController["sent"]) {
      return sent.filter(
        (frame) =>
          (frame.kind === "insertText" || frame.kind === "keyboard") &&
          frame.armEpoch === 2,
      );
    }

    it("is voided by a reconnect: its late end types nothing and the person is told once", () => {
      const { controller, imeInput, sent, fieldConflicts } =
        openKeysComposition();

      controller.noteStreamLost(true);
      const arm = controller.noteStreamOpened(true);
      expect(arm).not.toHaveProperty("resumeField");
      controller.noteArmed(2);
      fireEvent.compositionEnd(imeInput, { data: "秘密" });

      expect(typedFrames(sent)).toEqual([]);
      expect(sent.some((frame) => frame.kind === "textEdit")).toBe(false);
      expect(timesTold(fieldConflicts)).toBe(1);
    });

    it.each(["during the hold", "after the stream resumed"] as const)(
      "is voided by a held connection: its end %s types nothing",
      (when) => {
        const { controller, imeInput, sent, fieldConflicts } =
          openKeysComposition();

        controller.setInputAccess("none");
        if (when === "during the hold")
          fireEvent.compositionEnd(imeInput, { data: "秘密" });
        else {
          controller.setInputAccess("all");
          fireEvent.compositionEnd(imeInput, { data: "秘密" });
        }

        expect(
          sent.filter(
            (frame) => frame.kind === "insertText" || frame.kind === "keyboard",
          ),
        ).toEqual([]);
        expect(timesTold(fieldConflicts)).toBe(1);
      },
    );
  });

  it("preserves field attributes, handles one paste, and leaves fine-pointer typing on raw keys", () => {
    const { controller, imeInput, sent } = readyMirroredField(undefined);
    controller.noteTextField(
      field({
        inputMode: "url",
        enterKeyHint: "go",
        autocapitalize: "words",
        autocorrect: false,
        spellcheck: false,
      }),
    );
    expect(imeInput.getAttribute("inputmode")).toBe("url");
    expect(imeInput.getAttribute("enterkeyhint")).toBe("go");
    expect(imeInput.getAttribute("autocapitalize")).toBe("words");
    expect(imeInput.getAttribute("autocorrect")).toBe("off");
    expect(imeInput.getAttribute("spellcheck")).toBe("false");

    const paste = controller.preparePaste();
    paste("pasted");
    expect(sent.filter((frame) => frame.kind === "textEdit")).toHaveLength(1);
    expect(sent.find((frame) => frame.kind === "textEdit")).toMatchObject({
      text: "pasted",
      editSeq: 1,
    });

    cleanup();
    vi.restoreAllMocks();
    const fine = window.matchMedia.bind(window);
    vi.spyOn(window, "matchMedia").mockImplementation((query) => ({
      ...fine(query),
      matches: false,
    }));
    const raw = mountController(undefined);
    raw.controller.noteTextFieldReady(true);
    armViaGesture(raw, 4);
    raw.controller.noteTextField(field({}));
    fireEvent.keyDown(raw.imeInput, { key: "x", code: "KeyX" });
    fireEvent(raw.imeInput, insert("x", undefined));
    expect(raw.sent.some((frame) => frame.kind === "textEdit")).toBe(false);
    expect(
      raw.sent.some(
        (frame) => frame.kind === "keyboard" && frame.type === "char",
      ),
    ).toBe(true);
  });

  it("preserves an unsent edit for the same target against a changed reconnect snapshot", () => {
    const { controller, imeInput, sent } = readyMirroredField(undefined);
    controller.noteTextField(
      field({ text: "a", selectionStart: 1, selectionEnd: 1, sampleSeq: 1 }),
    );
    controller.setInputAccess("none");
    imeInput.value = "ab";
    imeInput.setSelectionRange(2, 2);
    fireEvent(imeInput, insert("b", undefined));
    const beforeReconnect = sent.length;
    expect(sent.filter((frame) => frame.kind === "textEdit")).toEqual([]);

    controller.noteStreamLost(true);
    controller.noteStreamOpened(true);
    controller.noteArmed(2);
    controller.noteTextFieldReady(true);
    controller.noteTextField(
      field({
        text: "A",
        selectionStart: 1,
        selectionEnd: 1,
        sampleSeq: 2,
      }),
    );
    controller.setInputAccess("all");

    expect(
      sent.slice(beforeReconnect).filter((frame) => frame.kind === "textEdit"),
    ).toMatchObject([
      {
        kind: "textEdit",
        armEpoch: 2,
        editSeq: 1,
        text: "b",
        deleteBefore: 0,
        deleteAfter: 0,
      },
    ]);
    expect(sent.filter((frame) => frame.kind === "textEdit")).toHaveLength(1);
  });

  it("drops an unsent edit when the reconnect snapshot names another target", () => {
    const { controller, imeInput, sent } = readyMirroredField(undefined);
    controller.noteTextField(
      field({ text: "a", selectionStart: 1, selectionEnd: 1, sampleSeq: 1 }),
    );
    controller.setInputAccess("none");
    imeInput.value = "ab";
    imeInput.setSelectionRange(2, 2);
    fireEvent(imeInput, insert("b", undefined));
    const beforeReconnect = sent.length;

    controller.noteStreamLost(true);
    controller.noteStreamOpened(true);
    controller.noteArmed(2);
    controller.noteTextFieldReady(true);
    controller.noteTextField(
      field({
        targetToken: "field-2",
        text: "A",
        selectionStart: 1,
        selectionEnd: 1,
        sampleSeq: 2,
      }),
    );
    controller.setInputAccess("all");

    expect(
      sent.slice(beforeReconnect).filter((frame) => frame.kind === "textEdit"),
    ).toEqual([]);
    expect(sent.filter((frame) => frame.kind === "textEdit")).toEqual([]);
  });

  it.each(["target", "document"] as const)(
    "pastes nothing and says so when the %s changes while the clipboard is being read",
    (change) => {
      const { controller, imeInput, sent } = readyMirroredField(undefined);
      const paste = controller.preparePaste();

      controller.noteTextField(
        field(
          change === "target"
            ? { targetToken: "field-2" }
            : { documentToken: "document-2" },
        ),
      );
      paste("stale clipboard text");

      expect(sent.filter((frame) => frame.kind === "textEdit")).toEqual([]);
      expect(imeInput.value).toBe("");
      expect(toast.error).toHaveBeenCalledExactlyOnceWith(
        "The field changed, so nothing was pasted.",
      );
    },
  );

  it("pastes nothing and says so when a tap may move focus while the clipboard is being read", () => {
    const { controller, imeInput, overlay, sent } =
      readyMirroredField(undefined);
    controller.notePresentedFrame(presentedAt(7));
    const paste = controller.preparePaste();

    fireTap(overlay, { clientX: 200, clientY: 300 });
    const afterTap = sent.length;
    paste("clipboard text");
    const probe = sent.findLast((frame) => frame.kind === "textRead");
    if (probe?.kind !== "textRead") throw new Error("the tap sent no probe");
    controller.noteTextField(
      field({
        targetToken: "field-2",
        appliedSeq: probe.editSeq,
        sampleSeq: 1,
      }),
    );

    expect(
      sent
        .slice(afterTap)
        .filter(
          (frame) => frame.kind === "textEdit" || frame.kind === "insertText",
        ),
    ).toEqual([]);
    expect(imeInput.value).toBe("");
    expect(toast.error).toHaveBeenCalledExactlyOnceWith(
      "The field changed, so nothing was pasted.",
    );
  });

  it("pastes into the same field after the arm changes while the clipboard is being read", () => {
    const { controller, sent } = readyMirroredField(undefined);
    const paste = controller.preparePaste();

    controller.noteArmed(2);
    paste("clipboard text");

    expect(sent.filter((frame) => frame.kind === "textEdit")).toMatchObject([
      { text: "clipboard text" },
    ]);
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("settles afterPressReachesHost after native touch end and terminal ack", () => {
    const { controller, imeInput, overlay, sent } = nativeTouchDown();
    expect(document.activeElement).not.toBe(imeInput);
    const start = sent.findLast(
      (frame) => frame.kind === "pointer" && frame.type === "touchStart",
    );
    if (start?.kind !== "pointer") throw new Error("missing touchStart");
    controller.noteInputAck(1, start.seq);
    let reachedHost = 0;
    controller.afterPressReachesHost(() => {
      reachedHost += 1;
    });
    expect(reachedHost).toBe(0);
    controller.noteViewportEpoch(8);
    fireEvent.pointerUp(overlay, {
      pointerId: 31,
      pointerType: "touch",
      isPrimary: true,
      button: 0,
      buttons: 0,
      clientX: 200,
      clientY: 300,
    });

    const end = sent.findLast(
      (frame) => frame.kind === "pointer" && frame.type === "touchEnd",
    );
    if (end?.kind !== "pointer") throw new Error("missing touchEnd");
    expect(end).not.toHaveProperty("focusTapId");
    expect(sent.filter((frame) => frame.kind === "keyboard")).toEqual([]);
    expect(document.activeElement).not.toBe(imeInput);
    expect(reachedHost).toBe(0);

    controller.noteInputAck(1, end.seq);
    expect(reachedHost).toBe(1);
    controller.noteInputAck(1, end.seq);
    expect(reachedHost).toBe(1);
  });

  it.each(["translated tap", "mouse press"] as const)(
    "keeps afterPressReachesHost waiting for a %s queued behind held typing, until it is sent and acknowledged",
    (press) => {
      const { controller, imeInput, overlay, sent } =
        readyMirroredField(undefined);
      controller.notePresentedFrame(presentedAt(7));
      controller.noteTextField(
        field({ text: "", selectionStart: 0, selectionEnd: 0, sampleSeq: 1 }),
      );
      // The first key's read is in flight; the next edit is held behind it.
      fireEvent.keyDown(imeInput, { key: "x", code: "KeyX" });
      const beforeInput = new InputEvent("beforeinput", {
        bubbles: true,
        cancelable: true,
        inputType: "insertText",
        data: "x",
      });
      fireEvent(imeInput, beforeInput);
      controller.handleBeforeInput(beforeInput);
      imeInput.value = "x";
      imeInput.setSelectionRange(1, 1);
      fireEvent(imeInput, insert("x", "insertText"));
      fireEvent.keyUp(imeInput, { key: "x", code: "KeyX" });
      imeInput.value = "xy";
      imeInput.setSelectionRange(2, 2);
      fireEvent(imeInput, insert("y", "insertText"));
      expect(sent.filter((frame) => frame.kind === "textEdit")).toEqual([]);
      // Nothing the host was sent is still unanswered, so only the queued tap
      // can keep a press outstanding.
      const ackSent = (): void =>
        controller.noteInputAck(
          1,
          Math.max(
            ...sent.flatMap((frame) =>
              "seq" in frame && typeof frame.seq === "number"
                ? [frame.seq]
                : [],
            ),
          ),
        );
      ackSent();

      const point = { clientX: 200, clientY: 300 };
      if (press === "translated tap") {
        fireTap(overlay, point);
      } else {
        firePointerDown(overlay, point);
        firePointerUp(overlay, point);
      }
      let reachedHost = 0;
      controller.afterPressReachesHost(() => {
        reachedHost += 1;
      });

      expect(sent.filter((frame) => frame.kind === "pointer")).toEqual([]);
      expect(reachedHost).toBe(0);

      controller.noteTextField(
        field({
          text: "x",
          selectionStart: 1,
          selectionEnd: 1,
          appliedSeq: 1,
          sampleSeq: 2,
        }),
      );

      expect(
        sent.flatMap((frame) =>
          frame.kind === "pointer" &&
          (frame.type === "down" || frame.type === "up")
            ? [frame.type]
            : [],
        ),
      ).toEqual(["down", "up"]);
      expect(reachedHost).toBe(0);
      ackSent();
      expect(reachedHost).toBe(1);
      ackSent();
      expect(reachedHost).toBe(1);
    },
  );

  it("keeps afterPressReachesHost waiting through a grant that precedes the replacement picture, and wakes it once when the stale held tap is discarded", () => {
    coarsePointer();
    const mounted = mountController(undefined);
    const { controller, overlay, sent } = mounted;
    mounted.setHostJudgesStalePress(false);
    controller.notePresentedFrame(presentedAt(7));
    let reachedHost = 0;

    // A translated tap on the current picture, lifted before the grant.
    const finger = {
      pointerId: 2,
      pointerType: "touch",
      clientX: 200,
      clientY: 300,
    };
    fireEvent.pointerDown(overlay, { ...finger, button: 0, buttons: 1 });
    controller.afterPressReachesHost(() => {
      reachedHost += 1;
    });
    fireEvent.pointerUp(overlay, { ...finger, button: 0, buttons: 0 });
    expect(reachedHost).toBe(0);

    // A new size retires the picture and leaves only navigation open.
    controller.retirePresentedFrame();
    controller.setInputAccess("navigation");
    controller.noteArmed(1);
    expect(reachedHost).toBe(0);

    // The replacement picture is another run, so the held tap is stale.
    const run = controller.noteFrameArrived(8, FRAME_METADATA);
    controller.notePresentedFrame({ sequence: 8, run });
    expect(reachedHost).toBe(0);

    controller.setInputAccess("all");

    expect(sent.filter((frame) => frame.kind === "pointer")).toEqual([]);
    expect(reachedHost).toBe(1);
  });

  it.each(["pointercancel", "lostpointercapture"] as const)(
    "waits for a native touchCancel terminal ack after %s",
    (eventType) => {
      const { controller, imeInput, overlay, sent } = nativeTouchDown();
      const start = sent.findLast(
        (frame) => frame.kind === "pointer" && frame.type === "touchStart",
      );
      if (start?.kind !== "pointer") throw new Error("missing touchStart");
      controller.noteInputAck(1, start.seq);
      let reachedHost = 0;
      controller.afterPressReachesHost(() => {
        reachedHost += 1;
      });
      expect(reachedHost).toBe(0);

      if (eventType === "pointercancel") {
        fireEvent.pointerCancel(overlay, {
          pointerId: 31,
          pointerType: "touch",
          isPrimary: true,
          button: 0,
          buttons: 0,
          clientX: 200,
          clientY: 300,
        });
      } else {
        fireEvent(
          overlay,
          new PointerEvent("lostpointercapture", {
            bubbles: true,
            pointerId: 31,
            pointerType: "touch",
            isPrimary: true,
            button: 0,
            buttons: 0,
            clientX: 200,
            clientY: 300,
          }),
        );
      }

      const cancel = sent.findLast(
        (frame) => frame.kind === "pointer" && frame.type === "touchCancel",
      );
      if (cancel?.kind !== "pointer") throw new Error("missing touchCancel");
      expect(cancel).not.toHaveProperty("focusTapId");
      expect(document.activeElement).not.toBe(imeInput);
      expect(reachedHost).toBe(0);
      controller.noteInputAck(1, cancel.seq);
      expect(reachedHost).toBe(1);
    },
  );
  it.each(["native", "fallback"] as const)(
    "ends a reused touch ID after navigation retires its queued contact and switches to %s",
    (nextMode) => {
      let nativeTouchEnabled = true;
      coarsePointer();
      const mounted = mountController({
        readHostIsMac: () => false,
        readNativeTouch: () => nativeTouchEnabled,
      });
      const { controller, overlay, sent, setVideoPainting } = mounted;
      setVideoPainting(true);
      controller.setCaptureMode("video");
      controller.noteViewportEpoch(7);
      controller.notePresentedFrame(presentedAt(7));
      controller.noteTextFocusReady(true);
      // The stream is not open, so the contact queues for the grant.
      controller.noteStreamLost(false);
      controller.noteNavState("https://example.test/old", false);
      const touch = {
        pointerId: 31,
        pointerType: "touch",
        isPrimary: true,
        button: 0,
        buttons: 1,
        clientX: 200,
        clientY: 300,
      };
      fireEvent.pointerDown(overlay, touch);
      expect(
        sent.filter(
          (frame) => frame.kind === "pointer" && frame.type === "touchStart",
        ),
      ).toEqual([]);

      controller.noteNavState("https://example.test/new", false);
      nativeTouchEnabled = nextMode === "native";
      controller.noteStreamOpened(false);
      controller.noteArmed(1);
      fireEvent.pointerDown(overlay, touch);
      fireEvent.pointerUp(overlay, { ...touch, buttons: 0 });

      const pointerEvents = sent.flatMap((frame) =>
        frame.kind === "pointer" ? [frame.type] : [],
      );
      expect(pointerEvents).toEqual(
        nextMode === "native" ? ["touchStart", "touchEnd"] : ["down", "up"],
      );
    },
  );

  describe("a selection longer than the window", () => {
    it("replaces the whole selection and names it to the page", () => {
      const { controller, sent } = readyMirroredField(undefined);
      controller.noteTextField(
        field({
          text: "a".repeat(2000),
          selectionStart: 0,
          selectionEnd: 3000,
          sampleSeq: 1,
        }),
      );

      controller.preparePaste()("x");

      expect(sent.filter((frame) => frame.kind === "textEdit")).toMatchObject([
        {
          editSeq: 1,
          text: "x",
          deleteBefore: 3000,
          deleteAfter: 0,
          expectedSelection: { start: 0, end: 3000 },
        },
      ]);
    });
  });

  describe("pasting long text", () => {
    function pastedFrames(sent: MountedController["sent"]) {
      return sent.flatMap((frame) =>
        frame.kind === "textEdit" ? [frame] : [],
      );
    }

    it("sends 10,000 units as ordered pieces, the deletion on the first only", () => {
      const { controller, sent } = readyMirroredField(undefined);
      controller.noteTextField(
        field({
          text: "abc",
          selectionStart: 0,
          selectionEnd: 3,
          sampleSeq: 1,
        }),
      );
      const clipboard = "0123456789".repeat(1000);

      controller.preparePaste()(clipboard);

      const frames = pastedFrames(sent);
      expect(frames.map((frame) => frame.editSeq)).toEqual([1, 2, 3]);
      expect(frames.map((frame) => frame.deleteBefore)).toEqual([3, 0, 0]);
      expect(frames.map((frame) => frame.text).join("")).toBe(clipboard);
      expect(frames.map((frame) => frame.text.length)).toEqual([
        4096, 4096, 1808,
      ]);
      expect(toast.error).not.toHaveBeenCalled();
    });

    it("does not split a surrogate pair at a piece boundary", () => {
      const { controller, sent } = readyMirroredField(undefined);
      const clipboard = `${"a".repeat(4095)}😀${"b".repeat(10)}`;

      controller.preparePaste()(clipboard);

      const frames = pastedFrames(sent);
      expect(frames.map((frame) => frame.text)).toEqual([
        "a".repeat(4095),
        `😀${"b".repeat(10)}`,
      ]);
    });

    it("refuses over 65,536 units with one toast and restores the field", () => {
      const { controller, imeInput, sent } = readyMirroredField(undefined);
      controller.noteTextField(
        field({
          text: "abc",
          selectionStart: 3,
          selectionEnd: 3,
          sampleSeq: 1,
        }),
      );

      controller.preparePaste()("x".repeat(65537));

      expect(pastedFrames(sent)).toEqual([]);
      expect(toast.error).toHaveBeenCalledExactlyOnceWith(
        "Text is too long to insert at once.",
      );
      expect(imeInput.value).toBe("abc");
    });

    it("sends nothing after a refused piece and numbers the next edit from the applied one", () => {
      const mounted = readyMirroredField(undefined);
      const { controller, imeInput, sent, fieldConflicts } = mounted;
      controller.noteTextField(field({ sampleSeq: 1 }));
      controller.preparePaste()("0123456789".repeat(1000));
      const before = pastedFrames(sent).length;

      controller.noteTextField(
        field({
          text: "0".repeat(10),
          selectionStart: 10,
          selectionEnd: 10,
          appliedSeq: 1,
          refusedSeq: 2,
          sampleSeq: 2,
        }),
      );

      expect(pastedFrames(sent)).toHaveLength(before);
      expect(fieldConflicts.at(-1)).toBe(true);
      imeInput.value = "0000000000z";
      imeInput.setSelectionRange(11, 11);
      fireEvent(imeInput, insert("z", undefined));
      expect(pastedFrames(sent).at(-1)).toMatchObject({
        editSeq: 2,
        text: "z",
      });
    });
  });

  describe("paste availability", () => {
    it("is offered only while the mirrored field's input is focused and no dialog is open", () => {
      const { controller, imeInput, fieldInputs } =
        readyMirroredField(undefined);
      controller.noteTextField(field({ sampleSeq: 1 }));
      expect(fieldInputs.at(-1)).toMatchObject({ canPaste: true });

      controller.setActiveDialog(pageDialog(1));
      expect(fieldInputs.at(-1)).toMatchObject({ canPaste: false });
      controller.setActiveDialog(null);
      expect(fieldInputs.at(-1)).toMatchObject({ canPaste: true });

      imeInput.blur();
      controller.noteLocalFocusChange();
      expect(fieldInputs.at(-1)).toMatchObject({ canPaste: false });
    });
  });

  describe("navigation while typing", () => {
    function orderedKinds(sent: MountedController["sent"]): string[] {
      return sent
        .filter(
          (frame) =>
            frame.kind === "textRead" ||
            frame.kind === "textEdit" ||
            frame.kind === "navigate",
        )
        .map((frame) => frame.kind);
    }

    it("sends the navigation at once and drops typing made against an unread caret, telling once", () => {
      const { controller, imeInput, sent, fieldConflicts } =
        readyMirroredField(undefined);
      controller.noteTextField(
        field({ text: "a", selectionStart: 1, selectionEnd: 1, sampleSeq: 1 }),
      );
      fireEvent.keyDown(imeInput, { key: "x", code: "KeyX" });
      const beforeInput = new InputEvent("beforeinput", {
        bubbles: true,
        cancelable: true,
        inputType: "insertText",
        data: "x",
      });
      fireEvent(imeInput, beforeInput);
      controller.handleBeforeInput(beforeInput);
      imeInput.value = "ax";
      imeInput.setSelectionRange(2, 2);
      fireEvent(imeInput, insert("x", "insertText"));
      fireEvent.keyUp(imeInput, { key: "x", code: "KeyX" });
      imeInput.value = "axy";
      imeInput.setSelectionRange(3, 3);
      fireEvent(imeInput, insert("y", "insertText"));
      expect(orderedKinds(sent)).toEqual(["textRead"]);

      controller.requestNav({
        kind: "navigate",
        url: "https://example.test/next",
      });

      // The navigation is followed by the one probe read of the mirrored field.
      expect(orderedKinds(sent)).toEqual(["textRead", "navigate", "textRead"]);
      expect(timesTold(fieldConflicts)).toBe(1);
      const read = sent.findLast((frame) => frame.kind === "textRead");
      if (read?.kind !== "textRead") throw new Error("missing caret read");
      // The page applies the probe: its focus stayed, so typing names A again.
      controller.noteTextField(
        field({
          text: "axy",
          selectionStart: 3,
          selectionEnd: 3,
          appliedSeq: read.editSeq,
          sampleSeq: 2,
        }),
      );

      imeInput.value = "axyz";
      imeInput.setSelectionRange(4, 4);
      fireEvent(imeInput, insert("z", "insertText"));
      expect(sent.findLast((frame) => frame.kind === "textEdit")).toMatchObject(
        { editSeq: read.editSeq + 1, text: "z" },
      );
    });

    it("keeps Go after the edit typed before it when the stream is lost", () => {
      const { controller, imeInput, sent } = readyMirroredField(undefined);
      controller.noteTextField(
        field({ text: "a", selectionStart: 1, selectionEnd: 1, sampleSeq: 1 }),
      );
      controller.noteStreamLost(true);
      imeInput.value = "ab";
      imeInput.setSelectionRange(2, 2);
      fireEvent(imeInput, insert("b", undefined));
      controller.requestNav({
        kind: "navigate",
        url: "https://example.test/next",
      });
      expect(orderedKinds(sent)).toEqual([]);

      controller.noteStreamOpened(true);
      controller.noteArmed(2);
      controller.noteTextFieldReady(true);
      controller.noteTextField(
        field({ text: "a", selectionStart: 1, selectionEnd: 1, sampleSeq: 0 }),
      );
      controller.setInputAccess("all");

      expect(orderedKinds(sent)).toEqual(["textEdit", "navigate", "textRead"]);
    });

    it.each([
      { order: ["grant", "sample", "paint"] },
      { order: ["navigation", "paint", "grant", "sample"] },
      { order: ["navigation", "grant", "paint", "sample"] },
      { order: ["navigation", "grant", "sample", "paint"] },
      { order: ["grant", "sample", "navigation", "paint"] },
    ] as const)(
      "keeps a refused tap after an earlier mirrored Go across redial with $order",
      ({ order }) => {
        vi.useFakeTimers();
        const { controller, imeInput, overlay, sent, fieldConflicts } =
          readyMirroredField(undefined);
        const original = { text: "a", selectionStart: 1, selectionEnd: 1 };
        controller.noteTextField(field({ ...original, sampleSeq: 1 }));
        controller.noteStreamLost(true);
        imeInput.value = "ab";
        imeInput.setSelectionRange(2, 2);
        fireEvent(imeInput, insert("b", undefined));
        controller.requestNav({
          kind: "navigate",
          url: "https://example.test/next",
        });
        controller.setInputAccess("none");
        const finger = {
          pointerId: 2,
          pointerType: "touch",
          isPrimary: true,
          button: 0,
          clientX: 200,
          clientY: 300,
        };
        fireEvent.pointerDown(overlay, { ...finger, buttons: 1 });
        fireEvent.pointerUp(overlay, { ...finger, buttons: 0 });
        expect(orderedKinds(sent)).toEqual([]);

        controller.noteStreamOpened(true);
        const steps = {
          grant: () => controller.noteArmed(2),
          sample: () => {
            controller.noteTextFieldReady(true);
            controller.noteTextField(field({ ...original, sampleSeq: 0 }));
          },
          navigation: () => controller.setInputAccess("navigation"),
          paint: () => {
            controller.notePresentedFrame(presentedAt(8));
            controller.setInputAccess("all");
          },
        };
        for (const step of order) steps[step]();
        // Navigation-only access drops the draft, but the earlier Go survives.
        const keepsDraft = !order.some((step) => step === "navigation");
        const text = keepsDraft ? "ab" : "a";
        const expected = keepsDraft
          ? ["textEdit", "navigate", "textRead"]
          : ["navigate", "textRead"];
        expect(orderedKinds(sent)).toEqual(expected);
        expect(sent.some((frame) => frame.kind === "pointer")).toBe(false);

        const answerProbe = (sampleSeq: number): void => {
          const probe = sent.at(-1);
          if (probe?.kind !== "textRead")
            throw new Error("missing focus probe");
          controller.noteTextField(
            field({
              text,
              selectionStart: text.length,
              selectionEnd: text.length,
              appliedSeq: probe.editSeq,
              sampleSeq,
            }),
          );
        };
        answerProbe(1);
        imeInput.value = text + "c";
        imeInput.setSelectionRange(text.length + 1, text.length + 1);
        fireEvent(imeInput, insert("c", undefined));
        expect(orderedKinds(sent)).toEqual(expected);
        expect(fieldConflicts.at(-1)).toBe(true);

        fireTap(overlay, finger);
        expect(
          orderedKinds(sent).filter((kind) => kind === "textRead"),
        ).toHaveLength(2);
        answerProbe(2);
        vi.advanceTimersByTime(2_000);
        imeInput.value = text + "d";
        imeInput.setSelectionRange(text.length + 1, text.length + 1);
        fireEvent(imeInput, insert("d", undefined));
        expect(sent.at(-1)).toMatchObject({ kind: "textEdit", text: "d" });
        expect(fieldConflicts.at(-1)).toBe(false);
      },
    );
  });

  describe("typing while the stream is lost", () => {
    function textEdits(sent: MountedController["sent"]) {
      return sent.flatMap((frame) =>
        frame.kind === "textEdit" ? [frame] : [],
      );
    }

    function loseStream(mounted: MountedController): void {
      mounted.controller.noteStreamLost(true);
    }

    function reopen(mounted: MountedController, snapshot: TextField): void {
      const { controller } = mounted;
      controller.noteStreamOpened(true);
      controller.noteArmed(2);
      controller.noteTextFieldReady(true);
      controller.noteTextField(snapshot);
      controller.setInputAccess("all");
    }

    function typeInto(mounted: MountedController, value: string): void {
      const { imeInput } = mounted;
      imeInput.value = value;
      imeInput.setSelectionRange(value.length, value.length);
      fireEvent(imeInput, insert(value.slice(-1), undefined));
    }

    it("shows the unsent text before the caret and clears it once the edits are sent", () => {
      const mounted = readyMirroredField(undefined);
      const { controller, sent, fieldInputs } = mounted;
      controller.noteTextField(
        field({ text: "a", selectionStart: 1, selectionEnd: 1, sampleSeq: 1 }),
      );
      loseStream(mounted);

      typeInto(mounted, "ab");
      typeInto(mounted, "abc");

      expect(fieldInputs.at(-1)).toMatchObject({ draft: "abc" });
      expect(textEdits(sent)).toEqual([]);

      reopen(
        mounted,
        field({ text: "a", selectionStart: 1, selectionEnd: 1, sampleSeq: 0 }),
      );

      expect(textEdits(sent).map((frame) => frame.text)).toEqual(["b", "c"]);
      expect(fieldInputs.at(-1)).toMatchObject({ draft: null });
    });

    it("drops typing and tells once when the reconnect snapshot names another field, until the next typing", () => {
      vi.useFakeTimers();
      const mounted = readyMirroredField(undefined);
      const { controller, sent, fieldConflicts, fieldInputs } = mounted;
      controller.noteTextField(
        field({ text: "a", selectionStart: 1, selectionEnd: 1, sampleSeq: 1 }),
      );
      loseStream(mounted);
      typeInto(mounted, "ab");

      reopen(
        mounted,
        field({
          targetToken: "field-2",
          text: "Z",
          selectionStart: 1,
          selectionEnd: 1,
          sampleSeq: 0,
        }),
      );

      expect(textEdits(sent)).toEqual([]);
      expect(fieldConflicts.at(-1)).toBe(true);
      expect(fieldInputs.at(-1)).toMatchObject({ draft: null });

      vi.advanceTimersByTime(2_000);
      typeInto(mounted, "Zy");
      expect(fieldConflicts.at(-1)).toBe(false);
      expect(textEdits(sent)).toMatchObject([{ text: "y", editSeq: 1 }]);
    });

    it("does not send typing for a keys-mode field after rearm and tells the person", () => {
      const mounted = readyMirroredField(undefined);
      const { controller, imeInput, sent, fieldConflicts } = mounted;
      controller.noteTextField(
        field({ mode: "keys", inputType: "password", sampleSeq: 1 }),
      );
      loseStream(mounted);

      fireEvent.keyDown(imeInput, { key: "s", code: "KeyS" });
      fireEvent.keyUp(imeInput, { key: "s", code: "KeyS" });
      typeText(mounted, "s");
      expect(fieldConflicts.at(-1)).toBe(true);

      reopen(mounted, field({ mode: "keys", inputType: "password" }));

      expect(
        sent.filter(
          (frame) => frame.kind === "insertText" || frame.kind === "keyboard",
        ),
      ).toEqual([]);
      expect(fieldConflicts.at(-1)).toBe(true);
    });

    it("drops held typing, tells once and restarts numbering when the host refuses the resume", () => {
      const mounted = readyMirroredField(undefined);
      const { controller, sent, fieldConflicts } = mounted;
      controller.noteTextField(
        field({ text: "a", selectionStart: 1, selectionEnd: 1, sampleSeq: 1 }),
      );
      loseStream(mounted);
      typeInto(mounted, "ab");
      typeInto(mounted, "abc");
      const told = timesTold(fieldConflicts);

      reopen(
        mounted,
        field({
          text: "a",
          selectionStart: 1,
          selectionEnd: 1,
          appliedSeq: 0,
          refusedSeq: 1,
          sampleSeq: 0,
        }),
      );

      expect(textEdits(sent)).toEqual([]);
      expect(timesTold(fieldConflicts)).toBe(told + 1);
      typeInto(mounted, "ad");
      expect(textEdits(sent)).toMatchObject([{ editSeq: 1, text: "d" }]);
    });

    it("drops unsent typing at a mirrored to keys switch and starts afresh when mirrored again", () => {
      const mounted = readyMirroredField(undefined);
      const { controller, sent, fieldConflicts } = mounted;
      controller.noteTextField(
        field({ text: "a", selectionStart: 1, selectionEnd: 1, sampleSeq: 1 }),
      );
      loseStream(mounted);
      typeInto(mounted, "ab");

      reopen(mounted, field({ mode: "keys", text: "", sampleSeq: 0 }));

      expect(textEdits(sent)).toEqual([]);
      expect(fieldConflicts.at(-1)).toBe(true);
      typeText(mounted, "k");
      expect(sent.filter((frame) => frame.kind === "insertText")).toMatchObject(
        [{ text: "k" }],
      );

      controller.noteTextField(
        field({ text: "q", selectionStart: 1, selectionEnd: 1, sampleSeq: 1 }),
      );
      typeInto(mounted, "qr");
      expect(textEdits(sent)).toMatchObject([
        { text: "r", deleteBefore: 0, deleteAfter: 0 },
      ]);
    });
  });

  describe("keyboard hints", () => {
    it("passes the page's hints to the keyboard for a keys-mode field", () => {
      const { controller, imeInput } = readyMirroredField(undefined);

      controller.noteTextField(
        field({
          mode: "keys",
          inputType: "text",
          autocorrect: true,
          autocapitalize: "sentences",
          spellcheck: true,
        }),
      );

      expect(imeInput.getAttribute("autocorrect")).toBe("on");
      expect(imeInput.getAttribute("autocapitalize")).toBe("sentences");
      expect(imeInput.spellcheck).toBe(true);
    });

    it.each(["email", "url", "password", "number"] as const)(
      "keeps correction and capitalization off for a %s field the page gave no hints for",
      (inputType) => {
        const { controller, imeInput } = readyMirroredField(undefined);

        controller.noteTextField(
          field({
            mode: "keys",
            inputType,
            autocorrect: null,
            autocapitalize: null,
            spellcheck: null,
          }),
        );

        expect(imeInput.getAttribute("autocapitalize")).toBe("none");
        expect(imeInput.getAttribute("autocorrect")).toBe("off");
        expect(imeInput.spellcheck).toBe(false);
      },
    );
  });

  describe("typing for a keys-mode field while the connection is held", () => {
    it("drops soft-keyboard typing and tells once", () => {
      const mounted = readyMirroredField(undefined);
      const { controller, sent, fieldConflicts } = mounted;
      controller.noteTextField(
        field({ mode: "keys", inputType: "password", sampleSeq: 1 }),
      );

      controller.setInputAccess("none");
      typeText(mounted, "s");
      controller.setInputAccess("all");

      expect(
        sent.filter(
          (frame) => frame.kind === "insertText" || frame.kind === "keyboard",
        ),
      ).toEqual([]);
      expect(timesTold(fieldConflicts)).toBe(1);
    });

    it("keeps the notice shown through a second dropped character", () => {
      const mounted = readyMirroredField(undefined);
      const { controller, fieldConflicts } = mounted;
      controller.noteTextField(
        field({ mode: "keys", inputType: "password", sampleSeq: 1 }),
      );

      controller.setInputAccess("none");
      typeText(mounted, "s");
      typeText(mounted, "t");

      expect(fieldConflicts.slice(fieldConflicts.indexOf(true))).not.toContain(
        false,
      );
      expect(timesTold(fieldConflicts)).toBe(1);
    });

    it("sends the release of a key the page saw pressed once the stream resumes", () => {
      const { controller, imeInput, sent } = readyMirroredField(undefined);
      controller.noteTextField(
        field({ mode: "keys", inputType: "password", sampleSeq: 1 }),
      );
      fireEvent.keyDown(imeInput, { key: "Shift", code: "ShiftLeft" });
      expect(
        sent.filter(
          (frame) => frame.kind === "keyboard" && frame.type === "rawKeyDown",
        ),
      ).toHaveLength(1);

      controller.setInputAccess("none");
      fireEvent.keyUp(imeInput, { key: "Shift", code: "ShiftLeft" });
      expect(
        sent.filter(
          (frame) => frame.kind === "keyboard" && frame.type === "keyUp",
        ),
      ).toEqual([]);
      controller.setInputAccess("all");

      expect(
        sent.filter(
          (frame) => frame.kind === "keyboard" && frame.type === "keyUp",
        ),
      ).toMatchObject([{ code: "ShiftLeft" }]);
    });
  });

  describe("a long paste", () => {
    function pieces(sent: MountedController["sent"]) {
      return sent.flatMap((frame) =>
        frame.kind === "textEdit" ? [frame] : [],
      );
    }

    it("names the caret each continuation piece must find", () => {
      const { controller, sent } = readyMirroredField(undefined);
      controller.noteTextField(field({ sampleSeq: 1 }));

      controller.preparePaste()("0123456789".repeat(1000));

      expect(pieces(sent).map((frame) => frame.expectedSelection)).toEqual([
        null,
        { start: 4096, end: 4096 },
        { start: 8192, end: 8192 },
      ]);
    });

    it("sends none of an offline paste into a field that has since filled", () => {
      const mounted = readyMirroredField(undefined);
      const { controller, sent, fieldConflicts } = mounted;
      controller.noteTextField(field({ sampleSeq: 1 }));
      controller.noteStreamLost(true);
      controller.preparePaste()(`${"A".repeat(4096)}B`);
      expect(pieces(sent)).toEqual([]);

      controller.noteStreamOpened(true);
      controller.noteArmed(2);
      controller.noteTextFieldReady(true);
      controller.noteTextField(
        field({
          text: "C".repeat(2000),
          windowStart: 2096,
          selectionStart: 4096,
          selectionEnd: 4096,
          sampleSeq: 0,
        }),
      );
      controller.setInputAccess("all");

      expect(pieces(sent)).toEqual([]);
      expect(timesTold(fieldConflicts)).toBe(1);
    });
  });

  describe("a single-line mirrored field", () => {
    const SINGLE_LINE = {
      multiline: false,
      inputType: "search",
    } as const;

    function textEdits(sent: MountedController["sent"]) {
      return sent.flatMap((frame) =>
        frame.kind === "textEdit" ? [frame] : [],
      );
    }

    it("sends a long paste in two pieces with no line break and one space for each break but the last", () => {
      const mounted = readyMirroredField(undefined);
      const { controller, sent, fieldConflicts } = mounted;
      controller.noteTextField(field({ ...SINGLE_LINE, sampleSeq: 1 }));
      const line = "a".repeat(63);

      controller.preparePaste()(`${line}\n`.repeat(128));

      const pieces = textEdits(sent);
      expect(pieces).toHaveLength(2);
      for (const piece of pieces) expect(piece.text).not.toMatch(/[\r\n]/);
      const fitted = Array.from({ length: 128 }, () => line).join(" ");
      expect(pieces.map((piece) => piece.text).join("")).toBe(fitted);
      expect(fitted).toHaveLength(8191);
      const first = pieces[0]?.text.length ?? 0;
      expect(pieces[1]?.expectedSelection).toEqual({
        start: first,
        end: first,
      });

      controller.noteTextField(
        field({
          ...SINGLE_LINE,
          text: fitted.slice(first - 2000, first),
          windowStart: first - 2000,
          selectionStart: first,
          selectionEnd: first,
          appliedSeq: 1,
          sampleSeq: 2,
        }),
      );
      controller.noteTextField(
        field({
          ...SINGLE_LINE,
          text: fitted.slice(fitted.length - 2000),
          windowStart: fitted.length - 2000,
          selectionStart: fitted.length,
          selectionEnd: fitted.length,
          appliedSeq: 2,
          sampleSeq: 3,
        }),
      );
      expect(timesTold(fieldConflicts)).toBe(0);
    });

    it("keeps a draft typed after a fitted paste, and sends it once the sample confirms the fitted text", () => {
      const mounted = readyMirroredField(undefined);
      const { controller, imeInput, sent, fieldConflicts } = mounted;
      controller.noteTextField(field({ ...SINGLE_LINE, sampleSeq: 1 }));

      controller.preparePaste()("a\nb");
      expect(textEdits(sent).map((frame) => frame.text)).toEqual(["a b"]);
      controller.setInputAccess("navigation");
      imeInput.value = `${imeInput.value}c`;
      imeInput.setSelectionRange(imeInput.value.length, imeInput.value.length);
      fireEvent(imeInput, insert("c", "insertText"));
      controller.noteTextField(
        field({
          ...SINGLE_LINE,
          text: "a b",
          selectionStart: 3,
          selectionEnd: 3,
          appliedSeq: 1,
          sampleSeq: 2,
        }),
      );
      expect(timesTold(fieldConflicts)).toBe(0);
      controller.setInputAccess("all");

      expect(textEdits(sent).map((frame) => frame.text)).toEqual(["a b", "c"]);
      expect(timesTold(fieldConflicts)).toBe(0);
    });

    it("fits typed text the way the page will, in the proxy and in the edit", () => {
      const mounted = readyMirroredField(undefined);
      const { controller, imeInput, sent } = mounted;
      controller.noteTextField(field({ ...SINGLE_LINE, sampleSeq: 1 }));

      imeInput.value = "a\nb";
      imeInput.setSelectionRange(3, 3);
      fireEvent(imeInput, insert("a\nb", "insertText"));

      expect(imeInput.value).toBe("a b");
      expect(textEdits(sent).map((frame) => frame.text)).toEqual(["a b"]);
    });

    it("sends a paste with its line break in a multiline field", () => {
      const mounted = readyMirroredField(undefined);
      const { controller, sent } = mounted;
      controller.noteTextField(field({ sampleSeq: 1 }));

      controller.preparePaste()("a\nb");

      expect(textEdits(sent).map((frame) => frame.text)).toEqual(["a\nb"]);
    });
  });

  describe("a physical Delete under narrowed access", () => {
    function textEdits(sent: MountedController["sent"]) {
      return sent.flatMap((frame) =>
        frame.kind === "textEdit" ? [frame] : [],
      );
    }

    /** Delete left to the field: its own edit is simulated when it is not prevented. */
    function deleteKey(
      mounted: MountedController,
      value: string,
      caret: number,
    ): boolean {
      const { imeInput } = mounted;
      const notPrevented = fireEvent.keyDown(imeInput, {
        key: "Delete",
        code: "Delete",
      });
      if (notPrevented) {
        imeInput.value = value;
        imeInput.setSelectionRange(caret, caret);
        fireEvent(imeInput, insert("", "deleteContentForward"));
      }
      fireEvent.keyUp(imeInput, { key: "Delete", code: "Delete" });
      return notPrevented;
    }

    it.each([
      {
        name: "a selection inside the text",
        snapshot: { text: "abc", selectionStart: 1, selectionEnd: 3 },
        after: { value: "a", caret: 1 },
        deleteBefore: 2,
        expectedSelection: null,
      },
      {
        name: "Select All",
        snapshot: { text: "abc", selectionStart: 0, selectionEnd: 3 },
        after: { value: "", caret: 0 },
        deleteBefore: 3,
        expectedSelection: null,
      },
      {
        name: "a selection longer than the window",
        snapshot: {
          text: LONG.slice(0, 2000),
          selectionStart: 1000,
          selectionEnd: 6000,
        },
        after: { value: LONG.slice(0, 1000), caret: 1000 },
        deleteBefore: 5000,
        expectedSelection: { start: 1000, end: 6000 },
      },
    ])(
      "leaves Delete over $name to the field and sends one numbered deletion on return",
      ({ snapshot, after, deleteBefore, expectedSelection }) => {
        const mounted = readyMirroredField(undefined);
        const { controller, sent, fieldConflicts } = mounted;
        controller.noteTextField(field({ ...snapshot, sampleSeq: 1 }));
        controller.setInputAccess("navigation");

        expect(deleteKey(mounted, after.value, after.caret)).toBe(true);
        controller.setInputAccess("all");

        expect(textEdits(sent)).toMatchObject([
          { deleteBefore, deleteAfter: 0, text: "", expectedSelection },
        ]);
        expect(sent.filter((frame) => frame.kind === "keyboard")).toEqual([]);
        expect(timesTold(fieldConflicts)).toBe(0);
      },
    );

    it("still prevents Delete with the caret at the end and tells once", () => {
      const mounted = readyMirroredField(undefined);
      const { controller, sent, fieldConflicts } = mounted;
      controller.noteTextField(
        field({ text: "a", selectionStart: 1, selectionEnd: 1, sampleSeq: 1 }),
      );
      controller.setInputAccess("navigation");

      expect(deleteKey(mounted, "a", 1)).toBe(false);
      controller.setInputAccess("all");

      expect(textEdits(sent)).toEqual([]);
      expect(timesTold(fieldConflicts)).toBe(1);
    });
  });

  describe("fitting a paste into a single-line field around the text already there", () => {
    it.each([
      { before: "ab", caret: 1, paste: "b\n", text: "b", value: "abb", at: 2 },
      {
        before: "foo",
        caret: 0,
        paste: "foo\n",
        text: "foo",
        value: "foofoo",
        at: 3,
      },
    ])(
      "sends $text for $paste pasted into $before at $caret",
      ({ before, caret, paste, text, value, at }) => {
        const mounted = readyMirroredField(undefined);
        const { controller, imeInput, sent } = mounted;
        controller.noteTextField(
          field({
            multiline: false,
            inputType: "search",
            text: before,
            selectionStart: caret,
            selectionEnd: caret,
            sampleSeq: 1,
          }),
        );

        controller.preparePaste()(paste);

        expect(
          sent.flatMap((frame) =>
            frame.kind === "textEdit" ? [frame.text] : [],
          ),
        ).toEqual([text]);
        expect(imeInput.value).toBe(value);
        expect(imeInput.selectionStart).toBe(at);
      },
    );
  });

  describe("a read over a selection longer than the window", () => {
    const window = LONG.slice(0, 2000);

    function snapshotOf() {
      return {
        documentToken: "document-1",
        targetToken: "field-1",
        text: window,
        windowStart: 0,
        selectionStart: 1000,
        selectionEnd: 6000,
        composingStart: null,
        composingEnd: null,
        appliedSeq: 0,
        refusedSeq: null,
      };
    }

    it("predicts an edit that replaces the whole selection once the mirror drafts the read", () => {
      const mirror = new TextFieldMirror();
      mirror.reconcile(snapshotOf(), 0, null);

      mirror.read(
        {
          text: window,
          selectionStart: 1000,
          selectionEnd: 2000,
          composingStart: null,
          composingEnd: null,
        },
        {
          text: `${window.slice(0, 1000)}x`,
          selectionStart: 1001,
          selectionEnd: 1001,
          composingStart: null,
          composingEnd: null,
        },
        0,
      );
      mirror.draftReads(0);

      expect(mirror.unacknowledged()).toMatchObject([
        {
          kind: "textEdit",
          deleteBefore: 5000,
          deleteAfter: 0,
          text: "x",
          expectedSelection: { start: 1000, end: 6000 },
        },
      ]);
    });

    it("sends a held hardware key over the long selection as an edit that replaces all of it", () => {
      coarsePointer();
      const mounted = mountController(undefined);
      const { controller, imeInput, sent } = mounted;
      controller.noteTextFieldReady(true);
      imeInput.focus();
      controller.noteTextField(
        field({ ...snapshotOf(), mode: "mirrored", sampleSeq: 1 }),
      );
      imeInput.value = window;
      imeInput.setSelectionRange(1000, 2000);
      fireEvent.keyDown(imeInput, { key: "x", code: "KeyX" });
      const beforeInput = new InputEvent("beforeinput", {
        bubbles: true,
        cancelable: true,
        inputType: "insertText",
        data: "x",
      });
      fireEvent(imeInput, beforeInput);
      controller.handleBeforeInput(beforeInput);
      imeInput.value = `${window.slice(0, 1000)}x`;
      imeInput.setSelectionRange(1001, 1001);
      fireEvent(imeInput, insert("x", "insertText"));
      fireEvent.keyUp(imeInput, { key: "x", code: "KeyX" });

      controller.setInputAccess("navigation");
      controller.setInputAccess("all");
      armViaGesture(mounted, 1);

      expect(
        sent.flatMap((frame) => (frame.kind === "textEdit" ? [frame] : [])),
      ).toMatchObject([
        {
          deleteBefore: 5000,
          deleteAfter: 0,
          text: "x",
          expectedSelection: { start: 1000, end: 6000 },
        },
      ]);
    });
  });

  describe("navigating after a prediction was revised", () => {
    it("sends the navigation and none of the typing made against an unread caret", () => {
      const { controller, imeInput, sent, fieldConflicts } =
        readyMirroredField(undefined);
      controller.noteTextField(
        field({ text: "a", selectionStart: 1, selectionEnd: 1, sampleSeq: 1 }),
      );
      fireEvent.keyDown(imeInput, { key: "x", code: "KeyX" });
      const beforeInput = new InputEvent("beforeinput", {
        bubbles: true,
        cancelable: true,
        inputType: "insertText",
        data: "x",
      });
      fireEvent(imeInput, beforeInput);
      controller.handleBeforeInput(beforeInput);
      imeInput.value = "ax";
      imeInput.setSelectionRange(2, 2);
      fireEvent(imeInput, insert("x", "insertText"));
      fireEvent.keyUp(imeInput, { key: "x", code: "KeyX" });
      imeInput.value = "ay";
      imeInput.setSelectionRange(2, 2);
      fireEvent(imeInput, insert("y", "insertReplacementText"));

      controller.requestNav({
        kind: "navigate",
        url: "https://example.test/next",
      });

      expect(sent.some((frame) => frame.kind === "textEdit")).toBe(false);
      expect(sent.filter((frame) => frame.kind === "navigate")).toHaveLength(1);
      expect(timesTold(fieldConflicts)).toBe(1);
    });
  });

  describe("a refusal that switches the field to keys mode", () => {
    it("counts the sent pieces it dropped and restarts numbering where the host stopped", () => {
      const mounted = readyMirroredField(undefined);
      const { controller, imeInput, sent, fieldConflicts } = mounted;
      controller.noteTextField(field({ sampleSeq: 1 }));
      controller.preparePaste()("0123456789".repeat(1000));
      expect(
        sent.flatMap((frame) => (frame.kind === "textEdit" ? [frame] : [])),
      ).toHaveLength(3);

      controller.noteTextField(
        field({
          mode: "keys",
          text: "",
          appliedSeq: 1,
          refusedSeq: 2,
          sampleSeq: 2,
        }),
      );
      expect(timesTold(fieldConflicts)).toBe(1);

      controller.noteTextField(
        field({ appliedSeq: 1, refusedSeq: null, sampleSeq: 3 }),
      );
      imeInput.value = "z";
      imeInput.setSelectionRange(1, 1);
      fireEvent(imeInput, insert("z", undefined));
      expect(sent.findLast((frame) => frame.kind === "textEdit")).toMatchObject(
        {
          editSeq: 2,
          text: "z",
        },
      );
    });

    it("drops held typing and tells once when a refused resume arrives in keys mode", () => {
      const mounted = readyMirroredField(undefined);
      const { controller, imeInput, sent, fieldConflicts } = mounted;
      controller.noteTextField(
        field({ text: "a", selectionStart: 1, selectionEnd: 1, sampleSeq: 1 }),
      );
      controller.noteStreamLost(true);
      imeInput.value = "ab";
      imeInput.setSelectionRange(2, 2);
      fireEvent(imeInput, insert("b", undefined));

      controller.noteStreamOpened(true);
      controller.noteArmed(2);
      controller.noteTextFieldReady(true);
      controller.noteTextField(
        field({
          mode: "keys",
          text: "",
          appliedSeq: 0,
          refusedSeq: 1,
          sampleSeq: 0,
        }),
      );
      controller.setInputAccess("all");

      expect(sent.some((frame) => frame.kind === "textEdit")).toBe(false);
      expect(timesTold(fieldConflicts)).toBe(1);
    });
  });

  describe("pasting while composing", () => {
    it("offers Paste only outside a composition", () => {
      const { controller, imeInput, fieldInputs } =
        readyMirroredField(undefined);
      controller.noteTextField(field({ sampleSeq: 1 }));
      expect(fieldInputs.at(-1)).toMatchObject({ canPaste: true });

      fireEvent.compositionStart(imeInput);
      expect(fieldInputs.at(-1)).toMatchObject({ canPaste: false });

      fireEvent.compositionEnd(imeInput, { data: "" });
      expect(fieldInputs.at(-1)).toMatchObject({ canPaste: true });
    });

    it("says an empty clipboard is empty and sends nothing", () => {
      const { controller, sent } = readyMirroredField(undefined);

      controller.preparePaste()("");

      expect(toast.error).toHaveBeenCalledExactlyOnceWith(
        "The clipboard is empty.",
      );
      expect(sent.some((frame) => frame.kind === "textEdit")).toBe(false);
    });
  });

  describe("a deletion typed while the stream is held", () => {
    it("reports an empty draft", () => {
      const mounted = readyMirroredField(undefined);
      const { controller, imeInput, fieldInputs } = mounted;
      controller.noteTextField(
        field({ text: "ab", selectionStart: 2, selectionEnd: 2, sampleSeq: 1 }),
      );
      controller.noteStreamLost(true);

      imeInput.value = "";
      imeInput.setSelectionRange(0, 0);
      fireEvent(imeInput, insert("", "deleteContentBackward"));

      expect(fieldInputs.at(-1)).toMatchObject({ draft: "" });
    });
  });

  describe("physical keys after a dropped edit", () => {
    function backspaceAfterLocalInsert() {
      const mounted = readyMirroredField(undefined);
      const { controller, imeInput } = mounted;
      controller.notePresentedFrame(presentedAt(1));
      controller.noteTextField(
        field({ text: "a", selectionStart: 1, selectionEnd: 1, sampleSeq: 1 }),
      );
      controller.noteStreamLost(true);
      imeInput.value = "ab";
      imeInput.setSelectionRange(2, 2);
      fireEvent(imeInput, insert("b", undefined));
      backspaceLeftToField(imeInput, "a", 1);
      return mounted;
    }

    function resumedFrames(sent: MountedController["sent"]): string[] {
      return sent.flatMap((frame) => {
        if (frame.kind === "keyboard" && frame.armEpoch === 2)
          return [`${frame.type} ${frame.code}`];
        if (frame.kind === "textEdit" && frame.armEpoch === 2)
          return ["textEdit"];
        return [];
      });
    }

    it("sends neither the rejected edit nor the Backspace that undid it", () => {
      const mounted = backspaceAfterLocalInsert();

      const paintResume = reconnectWithField(mounted, "field-1", "ac", 2);
      paintResume();

      expect(resumedFrames(mounted.sent)).toEqual([]);
      expect(timesTold(mounted.fieldConflicts)).toBe(1);
    });

    it("sends the edit and then the deletion as draft edits when the edit still fits", () => {
      const mounted = backspaceAfterLocalInsert();

      const paintResume = reconnectWithField(mounted, "field-1", "a", 1);
      paintResume();

      expect(resumedFrames(mounted.sent)).toEqual(["textEdit", "textEdit"]);
      expect(timesTold(mounted.fieldConflicts)).toBe(0);
    });
  });

  describe("departing while an edit awaits its acknowledgement", () => {
    it("sends the navigation before any sample and none of the key typed after the edit", () => {
      const { controller, imeInput, sent, fieldConflicts } =
        readyMirroredField(undefined);
      controller.notePresentedFrame(presentedAt(1));
      imeInput.value = "A";
      imeInput.setSelectionRange(1, 1);
      fireEvent(imeInput, insert("A", undefined));
      expect(sent.filter((frame) => frame.kind === "textEdit")).toMatchObject([
        { editSeq: 1, text: "A" },
      ]);
      const beforeKey = sent.length;
      fireEvent.keyDown(imeInput, { key: "x", code: "KeyX" });
      fireEvent.keyUp(imeInput, { key: "x", code: "KeyX" });

      controller.requestNav({
        kind: "navigate",
        url: "https://example.test/next",
      });

      expect(
        sent
          .slice(beforeKey)
          .filter(
            (frame) =>
              frame.kind === "keyboard" ||
              frame.kind === "textRead" ||
              frame.kind === "textEdit" ||
              frame.kind === "navigate",
          )
          .map((frame) => frame.kind),
      ).toEqual(["navigate", "textRead"]);
      expect(timesTold(fieldConflicts)).toBe(1);
    });
  });

  describe("physical keys offline when the host refuses the resume", () => {
    function resumeRefused(mounted: MountedController): void {
      const { controller } = mounted;
      controller.retirePresentedFrame();
      controller.noteStreamOpened(true);
      controller.noteArmed(2);
      controller.noteTextFieldReady(true);
      controller.noteTextField(
        field({
          text: "a",
          selectionStart: 1,
          selectionEnd: 1,
          appliedSeq: 0,
          refusedSeq: 1,
          sampleSeq: 0,
        }),
      );
      controller.setInputAccess("all");
      const run = controller.noteFrameArrived(2, FRAME_METADATA);
      controller.notePresentedFrame({ sequence: 2, run });
    }

    function offlineKey(key: string, code: string) {
      const mounted = readyMirroredField(undefined);
      const { controller, imeInput } = mounted;
      controller.notePresentedFrame(presentedAt(1));
      controller.noteTextField(
        field({ text: "a", selectionStart: 1, selectionEnd: 1, sampleSeq: 1 }),
      );
      controller.noteStreamLost(true);
      fireEvent.keyDown(imeInput, { key, code });
      fireEvent.keyUp(imeInput, { key, code });
      return mounted;
    }

    it("sends no deletion and tells once for a draft deletion the refused resume drops", () => {
      const mounted = readyMirroredField(undefined);
      mounted.controller.notePresentedFrame(presentedAt(1));
      mounted.controller.noteTextField(
        field({ text: "a", selectionStart: 1, selectionEnd: 1, sampleSeq: 1 }),
      );
      mounted.controller.noteStreamLost(true);
      backspaceLeftToField(mounted.imeInput, "", 0);

      resumeRefused(mounted);

      expect(
        mounted.sent.filter(
          (frame) =>
            (frame.kind === "keyboard" || frame.kind === "textEdit") &&
            frame.armEpoch === 2,
        ),
      ).toEqual([]);
      expect(timesTold(mounted.fieldConflicts)).toBe(1);
    });

    it.each([
      { key: "Shift", code: "ShiftLeft" },
      { key: "ArrowLeft", code: "ArrowLeft" },
    ])("does not tell for a lone $key press", ({ key, code }) => {
      const mounted = offlineKey(key, code);

      resumeRefused(mounted);

      expect(timesTold(mounted.fieldConflicts)).toBe(0);
    });

    it("still releases a key whose down was sent before the drop, and sends no deletion", () => {
      const mounted = readyMirroredField(undefined);
      const { controller, imeInput, sent, fieldConflicts } = mounted;
      controller.notePresentedFrame(presentedAt(1));
      controller.noteTextField(
        field({ text: "a", selectionStart: 1, selectionEnd: 1, sampleSeq: 1 }),
      );
      fireEvent.keyDown(imeInput, { key: "Shift", code: "ShiftLeft" });
      controller.setInputAccess("none");
      const beforeHold = sent.length;
      fireEvent.keyUp(imeInput, { key: "Shift", code: "ShiftLeft" });
      backspaceLeftToField(imeInput, "", 0);

      controller.noteTextField(
        field({
          text: "a",
          selectionStart: 1,
          selectionEnd: 1,
          appliedSeq: 0,
          refusedSeq: 1,
          sampleSeq: 2,
        }),
      );
      controller.setInputAccess("all");

      expect(
        sent.flatMap((frame) =>
          frame.kind === "keyboard" ? [`${frame.type} ${frame.code}`] : [],
        ),
      ).toEqual(["rawKeyDown ShiftLeft", "keyUp ShiftLeft"]);
      expect(
        sent.slice(beforeHold).filter((frame) => frame.kind === "textEdit"),
      ).toEqual([]);
      expect(timesTold(fieldConflicts)).toBe(1);
    });
  });

  describe("navigation-only access", () => {
    function mirroredField() {
      const mounted = readyMirroredField(undefined);
      mounted.controller.notePresentedFrame(presentedAt(1));
      mounted.controller.noteTextField(
        field({ text: "a", selectionStart: 1, selectionEnd: 1, sampleSeq: 1 }),
      );
      return mounted;
    }

    function keysField() {
      const mounted = readyMirroredField(undefined);
      mounted.controller.notePresentedFrame(presentedAt(1));
      mounted.controller.noteTextField(
        field({ mode: "keys", inputType: "password", sampleSeq: 1 }),
      );
      return mounted;
    }

    function pasteOf(text: string): Event {
      return Object.assign(
        new Event("paste", { bubbles: true, cancelable: true }),
        {
          clipboardData: { getData: () => text },
        },
      );
    }

    function typedFrames(sent: MountedController["sent"]): string[] {
      const marks: string[] = [];
      for (const frame of sent) {
        if (frame.kind === "textEdit") marks.push(`textEdit ${frame.text}`);
        else if (frame.kind === "insertText")
          marks.push(`insertText ${frame.text}`);
        else if (frame.kind === "keyboard")
          marks.push(`${frame.type} ${frame.code}`);
      }
      return marks;
    }

    it("keeps IME text as the draft in a mirrored field and sends it when access returns", () => {
      const { controller, imeInput, sent, fieldInputs } = mirroredField();
      controller.setInputAccess("navigation");

      imeInput.value = "ab";
      imeInput.setSelectionRange(2, 2);
      fireEvent(imeInput, insert("b", undefined));

      expect(typedFrames(sent)).toEqual([]);
      expect(fieldInputs.at(-1)).toMatchObject({ draft: "ab" });

      controller.setInputAccess("all");

      expect(typedFrames(sent)).toEqual(["textEdit b"]);
    });

    it("keeps a physical key in a mirrored field until access returns", () => {
      const { controller, imeInput, sent } = mirroredField();
      controller.setInputAccess("navigation");

      fireEvent.keyDown(imeInput, { key: "ArrowLeft", code: "ArrowLeft" });
      fireEvent.keyUp(imeInput, { key: "ArrowLeft", code: "ArrowLeft" });

      expect(typedFrames(sent)).toEqual([]);

      controller.setInputAccess("all");

      expect(typedFrames(sent)).toEqual([
        "rawKeyDown ArrowLeft",
        "keyUp ArrowLeft",
      ]);
    });

    it("sends typing for a keys-mode field never, and tells once", () => {
      const mounted = keysField();
      const { controller, sent, fieldConflicts } = mounted;
      controller.setInputAccess("navigation");

      typeText(mounted, "s");
      controller.setInputAccess("all");

      expect(typedFrames(sent)).toEqual([]);
      expect(timesTold(fieldConflicts)).toBe(1);
    });

    it("sends typing for a desktop field never, and tells once", () => {
      cleanup();
      vi.restoreAllMocks();
      const mounted = mountController(undefined);
      const { controller, imeInput, sent, fieldConflicts } = mounted;
      imeInput.focus();
      armViaGesture(mounted, 1);
      controller.notePresentedFrame(presentedAt(1));
      controller.setInputAccess("navigation");

      typeText(mounted, "s");
      fireEvent.keyDown(imeInput, { key: "t", code: "KeyT" });
      controller.setInputAccess("all");

      expect(typedFrames(sent)).toEqual([]);
      expect(timesTold(fieldConflicts)).toBe(1);
    });

    it("sends Go at once with no typing before or after, and tells once", () => {
      const { controller, imeInput, sent, fieldConflicts } = mirroredField();
      controller.setInputAccess("navigation");
      imeInput.value = "ab";
      imeInput.setSelectionRange(2, 2);
      fireEvent(imeInput, insert("b", undefined));

      controller.requestNav({
        kind: "navigate",
        url: "https://example.test/next",
      });
      const atOnce = sent.filter((frame) => frame.kind === "navigate");
      controller.setInputAccess("all");

      expect(atOnce).toHaveLength(1);
      expect(typedFrames(sent)).toEqual([]);
      expect(timesTold(fieldConflicts)).toBe(1);
    });

    it("sends nothing for a keys-mode composition or a keyboard paste, and tells", () => {
      const mounted = keysField();
      const { controller, imeInput, sent, fieldConflicts } = mounted;
      controller.setInputAccess("navigation");

      fireEvent.compositionStart(imeInput);
      imeInput.value = "秘密";
      fireEvent(imeInput, insert("秘密", "insertCompositionText"));
      fireEvent.compositionEnd(imeInput, { data: "秘密" });
      expect(timesTold(fieldConflicts)).toBe(1);
      fireEvent(imeInput, pasteOf("pasted"));
      controller.setInputAccess("all");

      expect(typedFrames(sent)).toEqual([]);
      expect(fieldConflicts.at(-1)).toBe(true);
    });

    it("still releases a key the page saw pressed", () => {
      const { controller, imeInput, sent } = mirroredField();
      fireEvent.keyDown(imeInput, { key: "ArrowLeft", code: "ArrowLeft" });
      controller.setInputAccess("navigation");

      fireEvent.keyUp(imeInput, { key: "ArrowLeft", code: "ArrowLeft" });

      expect(typedFrames(sent)).toEqual([
        "rawKeyDown ArrowLeft",
        "keyUp ArrowLeft",
      ]);
    });
  });

  describe("a physical Backspace pressed after a prevented key", () => {
    function pressXThenBackspace() {
      const mounted = readyMirroredField(undefined);
      const { controller, imeInput } = mounted;
      controller.notePresentedFrame(presentedAt(1));
      controller.noteTextField(
        field({ text: "ab", selectionStart: 1, selectionEnd: 1, sampleSeq: 1 }),
      );
      fireEvent.keyDown(imeInput, { key: "x", code: "KeyX" });
      const beforeInput = new InputEvent("beforeinput", {
        bubbles: true,
        cancelable: true,
        inputType: "insertText",
        data: "x",
      });
      fireEvent(imeInput, beforeInput);
      controller.handleBeforeInput(beforeInput);
      imeInput.value = "axb";
      imeInput.setSelectionRange(2, 2);
      fireEvent(imeInput, insert("x", "insertText"));
      fireEvent.keyUp(imeInput, { key: "x", code: "KeyX" });
      const backspaceNotPrevented = fireEvent.keyDown(imeInput, {
        key: "Backspace",
        code: "Backspace",
      });
      fireEvent.keyUp(imeInput, { key: "Backspace", code: "Backspace" });
      return { ...mounted, backspaceNotPrevented };
    }

    function keyFrames(sent: MountedController["sent"]): string[] {
      const marks: string[] = [];
      for (const frame of sent) {
        if (frame.kind === "keyboard")
          marks.push(`${frame.type} ${frame.code}`);
      }
      return marks;
    }

    it("sends no Backspace and tells once when the page prevented the key", () => {
      const mounted = pressXThenBackspace();
      const { controller, sent, fieldConflicts } = mounted;

      controller.noteTextField(
        field({
          text: "ab",
          selectionStart: 1,
          selectionEnd: 1,
          appliedSeq: 1,
          sampleSeq: 2,
        }),
      );

      expect(keyFrames(sent)).toEqual([
        "rawKeyDown KeyX",
        "char KeyX",
        "keyUp KeyX",
      ]);
      expect(sent.filter((frame) => frame.kind === "textRead")).toHaveLength(1);
      expect(timesTold(fieldConflicts)).toBe(1);
    });

    it("sends the Backspace after the sample, without a notice, when the key landed", () => {
      const mounted = pressXThenBackspace();
      const { controller, sent, fieldConflicts } = mounted;
      expect(keyFrames(sent)).not.toContain("rawKeyDown Backspace");

      controller.noteTextField(
        field({
          text: "axb",
          selectionStart: 2,
          selectionEnd: 2,
          appliedSeq: 1,
          sampleSeq: 2,
        }),
      );

      expect(keyFrames(sent)).toEqual([
        "rawKeyDown KeyX",
        "char KeyX",
        "keyUp KeyX",
        "rawKeyDown Backspace",
        "keyUp Backspace",
      ]);
      expect(timesTold(fieldConflicts)).toBe(0);
    });

    it("sends no Backspace and does not resend the key when a same-field resume shows it prevented", () => {
      const mounted = pressXThenBackspace();
      const { sent, fieldConflicts } = mounted;

      const paintResume = reconnectWithField(mounted, "field-1", "ab", 1);
      paintResume();

      expect(
        sent.filter(
          (frame) => frame.kind === "keyboard" && frame.armEpoch === 2,
        ),
      ).toEqual([]);
      expect(sent.filter((frame) => frame.kind === "textRead")).toHaveLength(1);
      expect(timesTold(fieldConflicts)).toBe(1);
    });

    it("drops a Backspace held behind an unconfirmed key at the reconnect and tells once, though the resume shows the key landed", () => {
      const mounted = pressXThenBackspace();
      const { sent, fieldConflicts, backspaceNotPrevented } = mounted;
      expect(backspaceNotPrevented).toBe(false);

      const paintResume = reconnectWithField(mounted, "field-1", "axb", 2);
      paintResume();

      expect(
        sent.filter(
          (frame) =>
            (frame.kind === "keyboard" || frame.kind === "textEdit") &&
            frame.armEpoch === 2,
        ),
      ).toEqual([]);
      expect(
        sent.filter(
          (frame) => frame.kind === "textRead" && frame.armEpoch === 1,
        ),
      ).toHaveLength(1);
      expect(timesTold(fieldConflicts)).toBe(1);
    });
  });

  describe("a held deletion under navigation-only access", () => {
    it("shows the draft deletion as pending and sends it as one edit when access returns", () => {
      const { controller, imeInput, sent, fieldInputs } =
        readyMirroredField(undefined);
      controller.notePresentedFrame(presentedAt(1));
      controller.noteTextField(
        field({ text: "ab", selectionStart: 2, selectionEnd: 2, sampleSeq: 1 }),
      );
      controller.setInputAccess("navigation");

      backspaceLeftToField(imeInput, "a", 1);

      expect(fieldInputs.at(-1)).toMatchObject({ draft: "a" });
      expect(sent.filter((frame) => frame.kind === "textEdit")).toEqual([]);

      controller.setInputAccess("all");

      expect(sent.filter((frame) => frame.kind === "keyboard")).toEqual([]);
      expect(sent.filter((frame) => frame.kind === "textEdit")).toHaveLength(1);
      expect(fieldInputs.at(-1)).toMatchObject({ draft: null });
    });
  });

  describe("a second physical key in a field longer than the sample window", () => {
    it("sends the second key after the sample that moved the window, without a notice", () => {
      const full = Array.from({ length: 3000 }, (_, i) =>
        String.fromCharCode(97 + (i % 26)),
      ).join("");
      const mounted = readyMirroredField(undefined);
      const { controller, imeInput, sent, fieldConflicts } = mounted;
      controller.notePresentedFrame(presentedAt(1));
      controller.noteTextField(
        field({
          text: full.slice(500, 2500),
          windowStart: 500,
          selectionStart: 1500,
          selectionEnd: 1500,
          sampleSeq: 1,
        }),
      );
      const pressPhysical = (character: string, code: string, at: number) => {
        fireEvent.keyDown(imeInput, { key: character, code });
        const beforeInput = new InputEvent("beforeinput", {
          bubbles: true,
          cancelable: true,
          inputType: "insertText",
          data: character,
        });
        fireEvent(imeInput, beforeInput);
        controller.handleBeforeInput(beforeInput);
        imeInput.value =
          imeInput.value.slice(0, at) + character + imeInput.value.slice(at);
        imeInput.setSelectionRange(at + 1, at + 1);
        fireEvent(imeInput, insert(character, "insertText"));
        fireEvent.keyUp(imeInput, { key: character, code });
      };

      pressPhysical("X", "KeyX", 1000);
      pressPhysical("Y", "KeyY", 1001);
      expect(
        sent.flatMap((frame) =>
          frame.kind === "keyboard" && frame.key === "Y" ? [frame.type] : [],
        ),
      ).toEqual([]);

      const landed = `${full.slice(0, 1500)}X${full.slice(1500)}`;
      controller.noteTextField(
        field({
          text: landed.slice(501, 2501),
          windowStart: 501,
          selectionStart: 1501,
          selectionEnd: 1501,
          appliedSeq: 1,
          sampleSeq: 2,
        }),
      );

      expect(
        sent.flatMap((frame) =>
          frame.kind === "keyboard" && frame.key === "Y"
            ? [`${frame.type} ${frame.code}`]
            : [],
        ),
      ).toEqual(["rawKeyDown KeyY", "char KeyY", "keyUp KeyY"]);
      expect(timesTold(fieldConflicts)).toBe(0);
    });
  });

  describe("a second physical key when the sample window is clipped", () => {
    function pressTwo(text: string, caret: number): MountedController {
      const mounted = readyMirroredField(undefined);
      const { controller, imeInput } = mounted;
      controller.notePresentedFrame(presentedAt(1));
      controller.noteTextField(
        field({
          text,
          selectionStart: caret,
          selectionEnd: caret,
          sampleSeq: 1,
        }),
      );
      const press = (character: string, code: string, at: number) => {
        fireEvent.keyDown(imeInput, { key: character, code });
        const beforeInput = new InputEvent("beforeinput", {
          bubbles: true,
          cancelable: true,
          inputType: "insertText",
          data: character,
        });
        fireEvent(imeInput, beforeInput);
        controller.handleBeforeInput(beforeInput);
        imeInput.value =
          imeInput.value.slice(0, at) + character + imeInput.value.slice(at);
        imeInput.setSelectionRange(at + 1, at + 1);
        fireEvent(imeInput, insert(character, "insertText"));
        fireEvent.keyUp(imeInput, { key: character, code });
      };
      imeInput.value = text;
      press("X", "KeyX", caret);
      press("Y", "KeyY", caret + 1);
      expect(sent(mounted).filter((frame) => frame.endsWith("KeyY"))).toEqual(
        [],
      );
      return mounted;
    }

    function sent(mounted: MountedController): string[] {
      const marks: string[] = [];
      for (const frame of mounted.sent) {
        if (frame.kind === "keyboard")
          marks.push(`${frame.type} ${frame.code}`);
      }
      return marks;
    }

    it("sends the second key with no notice when the window stays at 0 and is cut on the right", () => {
      const full = Array.from({ length: 3000 }, (_, i) =>
        String.fromCharCode(97 + (i % 26)),
      ).join("");
      const mounted = pressTwo(full.slice(0, 2000), 600);

      const landed = `${full.slice(0, 600)}X${full.slice(600)}`;
      mounted.controller.noteTextField(
        field({
          text: landed.slice(0, 2000),
          selectionStart: 601,
          selectionEnd: 601,
          appliedSeq: 1,
          sampleSeq: 2,
        }),
      );

      expect(sent(mounted).filter((frame) => frame.endsWith("KeyY"))).toEqual([
        "rawKeyDown KeyY",
        "char KeyY",
        "keyUp KeyY",
      ]);
      expect(timesTold(mounted.fieldConflicts)).toBe(0);
    });

    it("sends the second key with no notice when the page removed text after the caret", () => {
      const mounted = pressTwo("abc", 1);

      mounted.controller.noteTextField(
        field({
          text: "aX",
          selectionStart: 2,
          selectionEnd: 2,
          appliedSeq: 1,
          sampleSeq: 2,
        }),
      );

      expect(sent(mounted).filter((frame) => frame.endsWith("KeyY"))).toEqual([
        "rawKeyDown KeyY",
        "char KeyY",
        "keyUp KeyY",
      ]);
      expect(timesTold(mounted.fieldConflicts)).toBe(0);
    });
  });

  describe("a sent edit when the page shows another field", () => {
    function typeThenShow(next: Partial<TextField>) {
      const mounted = readyMirroredField(undefined);
      const { controller, imeInput, sent } = mounted;
      imeInput.value = "b";
      imeInput.setSelectionRange(1, 1);
      fireEvent(imeInput, insert("b", undefined));
      expect(sent.at(-1)).toMatchObject({ kind: "textEdit", editSeq: 1 });
      controller.noteTextField(field(next));
      return mounted;
    }

    it.each([
      {
        shown: "another document's field",
        next: { documentToken: "document-2" },
        told: 1,
      },
      {
        shown: "another document with no field",
        next: { documentToken: "document-2", targetToken: null },
        told: 1,
      },
      {
        shown: "another field of the same document",
        next: { targetToken: "field-2" },
        told: 0,
      },
      {
        shown: "another document that had applied it",
        next: { documentToken: "document-2", appliedSeq: 1 },
        told: 0,
      },
    ])("for $shown, tells of it $told time(s)", ({ next, told }) => {
      const { fieldConflicts } = typeThenShow(next);

      expect(timesTold(fieldConflicts)).toBe(told);
    });

    it("keeps the notice through the refusal that follows, and tells of that letter once", () => {
      vi.useFakeTimers();
      const { controller, imeInput, fieldConflicts } = typeThenShow({
        documentToken: "document-2",
      });
      controller.noteTextField(
        field({ documentToken: "document-2", refusedSeq: 1, sampleSeq: 1 }),
      );
      vi.advanceTimersByTime(2_000);
      expect(fieldConflicts.at(-1)).toBe(true);

      imeInput.value = "c";
      imeInput.setSelectionRange(1, 1);
      fireEvent(imeInput, insert("c", undefined));
      controller.noteTextField(
        field({
          documentToken: "document-2",
          text: "c",
          selectionStart: 1,
          selectionEnd: 1,
          appliedSeq: 1,
          sampleSeq: 2,
        }),
      );

      expect(fieldConflicts.at(-1)).toBe(false);
      expect(timesTold(fieldConflicts)).toBe(1);
    });

    it("keeps a notice raised by a sample that names no field into the next sample", () => {
      vi.useFakeTimers();
      const { controller, fieldConflicts } = typeThenShow({
        documentToken: "document-2",
        targetToken: null,
      });

      controller.noteTextField(
        field({ documentToken: "document-2", sampleSeq: 1 }),
      );
      vi.advanceTimersByTime(2_000);

      expect(fieldConflicts.at(-1)).toBe(true);
    });
  });

  describe("how long the notice of lost typing stays", () => {
    function type(mounted: MountedController, letter: string): void {
      const { imeInput } = mounted;
      imeInput.value = letter;
      imeInput.setSelectionRange(1, 1);
      fireEvent(imeInput, insert(letter, undefined));
    }

    /** Types `letter` and has the page refuse it. */
    function refuse(
      mounted: MountedController,
      letter: string,
      sampleSeq: number,
    ): void {
      type(mounted, letter);
      mounted.controller.noteTextField(
        field({ refusedSeq: 1, appliedSeq: 0, sampleSeq }),
      );
    }

    function refused(): MountedController {
      vi.useFakeTimers();
      const mounted = readyMirroredField(undefined);
      refuse(mounted, "b", 1);
      expect(mounted.fieldConflicts.at(-1)).toBe(true);
      return mounted;
    }

    it("stays for 2 s through a letter typed at once, which goes to the page at once", () => {
      const mounted = refused();
      const { sent, fieldConflicts } = mounted;
      vi.advanceTimersByTime(35);

      type(mounted, "c");

      expect(sent.at(-1)).toMatchObject({ kind: "textEdit", text: "c" });
      vi.advanceTimersByTime(1_964);
      expect(fieldConflicts.at(-1)).toBe(true);
      vi.advanceTimersByTime(1);
      expect(fieldConflicts.at(-1)).toBe(false);
    });

    it("stays for 2 s when the new page shows its field at once", () => {
      const { controller, fieldConflicts } = refused();
      vi.advanceTimersByTime(75);

      controller.noteTextField(field({ documentToken: "document-2" }));

      vi.advanceTimersByTime(1_924);
      expect(fieldConflicts.at(-1)).toBe(true);
      vi.advanceTimersByTime(1);
      expect(fieldConflicts.at(-1)).toBe(false);
    });

    it("counts the 2 s from the last loss", () => {
      const mounted = refused();
      const { fieldConflicts } = mounted;
      vi.advanceTimersByTime(1_500);
      refuse(mounted, "c", 2);
      type(mounted, "d");

      vi.advanceTimersByTime(1_999);
      expect(fieldConflicts.at(-1)).toBe(true);
      vi.advanceTimersByTime(1);
      expect(fieldConflicts.at(-1)).toBe(false);
    });

    it.each([
      {
        event: "the arm is lost",
        end: ({ controller }: MountedController) =>
          controller.noteArmDisplaced(),
      },
      {
        event: "the stream ends for good",
        end: ({ controller }: MountedController) =>
          controller.noteStreamLost(false),
      },
    ])("goes at once when $event", ({ end }) => {
      const mounted = refused();

      end(mounted);

      expect(mounted.fieldConflicts.at(-1)).toBe(false);
    });

    it("stays past 2 s with no typing, and the next letter takes it away", () => {
      const mounted = refused();
      const { fieldConflicts } = mounted;
      vi.advanceTimersByTime(2_000);
      expect(fieldConflicts.at(-1)).toBe(true);

      type(mounted, "c");

      expect(fieldConflicts.at(-1)).toBe(false);
    });
  });
});
