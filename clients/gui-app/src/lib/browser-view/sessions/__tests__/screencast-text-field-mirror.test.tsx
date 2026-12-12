import { act, cleanup, fireEvent } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BrowserScreencastServerFrame } from "@traycer/protocol/host/browser/contracts";
import {
  armViaGesture,
  fireTap,
  mountController,
  presentedAt,
} from "@/lib/browser-view/sessions/__tests__/screencast-controller-harness";

type TextField = Extract<BrowserScreencastServerFrame, { kind: "textField" }>;

let runNextAnimationFrame: () => void = () => {};

function field(overrides: Partial<TextField> | undefined): TextField {
  return {
    kind: "textField",
    hasBinaryPayload: false,
    documentToken: "document-1",
    targetToken: "field-1",
    mode: "mirrored",
    inputType: "textarea",
    inputMode: null,
    enterKeyHint: null,
    autocapitalize: "sentences",
    autocorrect: true,
    spellcheck: true,
    multiline: true,
    text: "",
    windowStart: 0,
    selectionStart: 0,
    selectionEnd: 0,
    composingStart: null,
    composingEnd: null,
    rect: null,
    appliedSeq: 0,
    ...overrides,
  };
}

function insert(data: string, inputType: string | undefined): InputEvent {
  return new InputEvent("input", {
    bubbles: true,
    cancelable: true,
    inputType: inputType ?? "insertText",
    data,
  });
}

function coarsePointer(): void {
  const original = window.matchMedia.bind(window);
  vi.spyOn(window, "matchMedia").mockImplementation((query) => ({
    ...original(query),
    matches: query === "(pointer: coarse)",
  }));
}

function readyMirroredField() {
  coarsePointer();
  const mounted = mountController(undefined);
  mounted.controller.noteTextFieldReady(true);
  mounted.imeInput.focus();
  armViaGesture(mounted, 1);
  mounted.controller.noteTextField(field({}));
  return mounted;
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("remote text field mirror", () => {
  beforeEach(() => {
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
      controller.disarm();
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
    const { controller, imeInput, sent } = readyMirroredField();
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
    const { controller, imeInput, sent } = readyMirroredField();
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

  it("counts emoji replacement and deletion in whole UTF-16 pairs across the 2000-unit boundary", () => {
    const { controller, imeInput, sent } = readyMirroredField();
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
    const { controller, imeInput, sent } = readyMirroredField();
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

  it("resends an unacknowledged tail to the same target after reconnect and drops it on a new target", () => {
    const { controller, imeInput, sent } = readyMirroredField();
    imeInput.value = "typed";
    imeInput.setSelectionRange(5, 5);
    fireEvent(imeInput, insert("typed", undefined));
    const first = sent.find((frame) => frame.kind === "textEdit");
    if (first?.kind !== "textEdit") throw new Error("missing first edit");
    expect(document.activeElement).toBe(imeInput);

    controller.noteStreamHeld();
    imeInput.value = "typed!";
    imeInput.setSelectionRange(6, 6);
    fireEvent(imeInput, insert("!", undefined));
    fireEvent.keyDown(imeInput, { key: "ArrowLeft", code: "ArrowLeft" });
    fireEvent.keyUp(imeInput, { key: "ArrowLeft", code: "ArrowLeft" });
    const beforeReconnect = sent.length;
    expect(
      sent
        .slice(beforeReconnect)
        .filter(
          (frame) =>
            frame.kind === "textEdit" ||
            (frame.kind === "keyboard" && frame.code === "ArrowLeft"),
        ),
    ).toEqual([]);
    controller.noteStreamLost(true);
    controller.noteStreamOpened(true);
    controller.noteArmed(2);
    expect(controller.activeArmEpoch()).toBe(2);
    controller.noteTextFieldReady(true);
    controller.noteTextField(
      field({ text: "", selectionStart: 0, selectionEnd: 0 }),
    );
    controller.noteStreamResumed();
    const resent = sent
      .slice(beforeReconnect)
      .filter(
        (frame) =>
          frame.kind === "textEdit" ||
          (frame.kind === "keyboard" && frame.code === "ArrowLeft"),
      );
    expect(resent).toMatchObject([
      { kind: "textEdit", armEpoch: 2, editSeq: first.editSeq, text: "typed" },
      { kind: "textEdit", armEpoch: 2, editSeq: 2, text: "!" },
      { kind: "keyboard", armEpoch: 2, type: "rawKeyDown", code: "ArrowLeft" },
      { kind: "keyboard", armEpoch: 2, type: "keyUp", code: "ArrowLeft" },
    ]);

    controller.noteTextField(field({ targetToken: "field-2", text: "server" }));
    expect(imeInput.value).toBe("server");
    expect(sent.filter((frame) => frame.kind === "textEdit")).toHaveLength(3);
  });

  it("matches a reconnect snapshot to the longest tail prefix and renumbers only the suffix", () => {
    const { controller, imeInput, sent } = readyMirroredField();
    imeInput.value = "a";
    imeInput.setSelectionRange(1, 1);
    fireEvent(imeInput, insert("a", undefined));
    imeInput.setSelectionRange(0, 0);
    fireEvent.select(imeInput);
    act(() => runNextAnimationFrame());
    imeInput.value = "!a";
    imeInput.setSelectionRange(1, 1);
    fireEvent(imeInput, insert("!", undefined));
    expect(
      sent
        .filter(
          (frame) => frame.kind === "textEdit" || frame.kind === "textSelect",
        )
        .map((frame) => [frame.kind, frame.editSeq]),
    ).toEqual([
      ["textEdit", 1],
      ["textSelect", 2],
      ["textEdit", 3],
    ]);

    controller.noteStreamLost(true);
    controller.noteStreamOpened(true);
    controller.noteArmed(2);
    controller.noteTextFieldReady(true);
    controller.noteTextField(
      field({ text: "a", selectionStart: 1, selectionEnd: 1 }),
    );
    controller.noteStreamResumed();

    expect(
      sent.filter(
        (frame) =>
          (frame.kind === "textEdit" || frame.kind === "textSelect") &&
          frame.armEpoch === 2,
      ),
    ).toMatchObject([
      { kind: "textSelect", editSeq: 1 },
      { kind: "textEdit", editSeq: 2 },
    ]);
    expect(
      sent.filter((frame) => frame.kind === "textEdit" && frame.armEpoch === 2),
    ).toMatchObject([{ text: "!", editSeq: 2 }]);
  });

  it("keeps edit sequencing across focus changes and does not replay on a held continuation", () => {
    const { controller, imeInput, sent } = readyMirroredField();
    imeInput.value = "A";
    imeInput.setSelectionRange(1, 1);
    fireEvent(imeInput, insert("A", undefined));
    expect(sent.filter((frame) => frame.kind === "textEdit")).toMatchObject([
      { targetToken: "field-1", editSeq: 1, text: "A" },
    ]);

    controller.noteStreamHeld();
    controller.noteStreamResumed();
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
    const { imeInput, sent } = readyMirroredField();

    fireEvent.keyDown(imeInput, { key: "ArrowLeft", code: "ArrowLeft" });
    fireEvent.keyUp(imeInput, { key: "ArrowLeft", code: "ArrowLeft" });
    fireEvent.keyDown(imeInput, { key: "a", code: "KeyA" });
    imeInput.value = "a";
    imeInput.setSelectionRange(1, 1);
    fireEvent(imeInput, insert("a", "insertText"));
    fireEvent.keyUp(imeInput, { key: "a", code: "KeyA" });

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

  it("holds an identified physical key that starts composition and commits it once", () => {
    const { imeInput, sent } = readyMirroredField();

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
    const { imeInput, sent } = readyMirroredField();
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
    fireEvent.keyUp(imeInput, {
      key: "@",
      code: "KeyQ",
      ctrlKey: true,
      altKey: true,
    });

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
    const { controller, imeInput, overlay, sent } = readyMirroredField();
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

  it("holds ordered edits, selections, and keys until the stream resumes", () => {
    const { controller, imeInput, sent } = readyMirroredField();
    controller.noteStreamHeld();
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
    controller.noteStreamResumed();
    expect(
      sent
        .filter((frame) =>
          ["textEdit", "textSelect", "keyboard"].includes(frame.kind),
        )
        .map((frame) => frame.kind),
    ).toEqual(["textEdit", "textSelect", "keyboard"]);
  });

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
      controller.noteTextFocus({
        kind: "textFocus",
        hasBinaryPayload: false,
        armEpoch: 3,
        documentRevision: 1,
        settledTapId: null,
        editable: true,
      });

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
      expect(sent.some((frame) => frame.kind === "textEdit")).toBe(false);
      expect(imeInput.value).toBe("\u200b");
    },
  );

  it("keeps a keys-mode composition local across a reconnect and commits it once", () => {
    const mounted = readyMirroredField();
    const { controller, imeInput, sent } = mounted;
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

    controller.noteStreamLost(true);
    controller.noteStreamOpened(true);
    controller.noteArmed(2);
    controller.noteTextFieldReady(true);
    controller.noteTextField(
      field({
        mode: "keys",
        inputType: "password",
        multiline: false,
        text: "",
      }),
    );
    controller.noteStreamResumed();
    fireEvent.compositionEnd(imeInput, { data: "秘密" });

    expect(sent.filter((frame) => frame.kind === "insertText")).toMatchObject([
      { kind: "insertText", armEpoch: 2, text: "秘密" },
    ]);
    expect(sent.some((frame) => frame.kind === "textEdit")).toBe(false);
  });

  it("preserves field attributes, handles one paste, and leaves fine-pointer typing on raw keys", () => {
    const { controller, imeInput, sent } = readyMirroredField();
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
    if (paste === null)
      throw new Error("expected a paste for the focused field");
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

  it.each(["target", "document", "arm"] as const)(
    "drops clipboard text when the %s changes while it is being read",
    (change) => {
      const { controller, imeInput, sent } = readyMirroredField();
      const paste = controller.preparePaste();
      if (paste === null)
        throw new Error("expected a paste for the focused field");

      if (change === "target") {
        controller.noteTextField(field({ targetToken: "field-2" }));
      } else if (change === "document") {
        controller.noteTextField(field({ documentToken: "document-2" }));
      } else {
        controller.noteArmed(2);
      }
      paste("stale clipboard text");

      expect(sent.filter((frame) => frame.kind === "textEdit")).toEqual([]);
      expect(imeInput.value).toBe("");
    },
  );
});
