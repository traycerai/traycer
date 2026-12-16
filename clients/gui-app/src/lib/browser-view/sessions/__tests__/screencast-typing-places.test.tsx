import { cleanup, fireEvent } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BROWSER_COMPOSITION_TEXT_LIMIT } from "@traycer/protocol/host/browser/composition";
import type {
  BrowserScreencastClientFrame,
  BrowserScreencastServerFrame,
} from "@traycer/protocol/host/browser/contracts";
import type { ScreencastArmRequest } from "@/lib/browser-view/sessions/screencast-controller";
import {
  FRAME_METADATA,
  armViaGesture,
  fireTap,
  mountController,
  pageDialog,
  presentedAt,
  type MountedController,
} from "@/lib/browser-view/sessions/__tests__/screencast-controller-harness";

type TextField = Extract<BrowserScreencastServerFrame, { kind: "textField" }>;

/**
 * The class table: where typing is held (place), when it was made (before the
 * page stopped taking text, or during), and how the hold ends.
 *
 * R1 access returns on the same arm and field; R2 it returns on another field;
 * W the target is withdrawn; L the stream is lost and redialled; E the host
 * ends the desktop word.
 */
type End = "R1" | "R2" | "W" | "L" | "E";

/** The access that takes the page away from text: the edge a hold starts at. */
type Edge = "navigation" | "none";
const EDGES = ["navigation", "none"] as const;

function edgeName(edge: Edge): string {
  return edge === "none" ? " · access none" : "";
}

interface Cell {
  readonly name: string;
  readonly run: () => Trace;
  readonly frames: readonly string[];
  readonly told: number;
}

interface Trace {
  readonly frames: string[];
  readonly told: number;
}

function field(overrides: Partial<TextField>): TextField {
  return {
    kind: "textField",
    hasBinaryPayload: false,
    documentToken: "document-1",
    targetToken: "field-1",
    mode: "mirrored",
    inputType: "textarea",
    inputMode: null,
    enterKeyHint: null,
    autocapitalize: null,
    autocorrect: null,
    spellcheck: null,
    multiline: true,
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
    sampleSeq: 0,
    ...overrides,
  };
}

function insert(data: string, inputType: string): InputEvent {
  return new InputEvent("input", {
    bubbles: true,
    cancelable: true,
    inputType,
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

/** The frames that carry typing, in the order they were sent. */
function typingFrames(sent: readonly BrowserScreencastClientFrame[]): string[] {
  const marks: string[] = [];
  for (const frame of sent) {
    if (frame.kind === "keyboard")
      marks.push(`key ${frame.type} ${frame.code}`);
    else if (frame.kind === "insertText") marks.push(`text ${frame.text}`);
    else if (frame.kind === "textEdit") marks.push(`edit ${frame.text}`);
    else if (frame.kind === "textRead") marks.push("read");
    else if (frame.kind === "composition") {
      const operation = frame.operation;
      marks.push(
        operation.kind === "cancel"
          ? "word cancel"
          : `word ${operation.kind} ${operation.text}`,
      );
    }
  }
  return marks;
}

/** How many times the notice went from absent to shown. */
function timesTold(conflicts: readonly boolean[]): number {
  return conflicts.filter((shown, index) => shown && !conflicts[index - 1])
    .length;
}

function traceOf(mounted: MountedController): Trace {
  return {
    frames: typingFrames(mounted.sent),
    told: timesTold(mounted.fieldConflicts),
  };
}

function press(
  mounted: MountedController,
  key: string,
  code: string,
  down: boolean,
): void {
  if (down) fireEvent.keyDown(mounted.imeInput, { key, code });
  else fireEvent.keyUp(mounted.imeInput, { key, code });
}

function tap(mounted: MountedController, key: string, code: string): void {
  press(mounted, key, code, true);
  press(mounted, key, code, false);
}

function typeIme(
  mounted: MountedController,
  value: string,
  data: string,
): void {
  const { imeInput } = mounted;
  imeInput.value = value;
  imeInput.setSelectionRange(value.length, value.length);
  fireEvent(imeInput, insert(data, "insertText"));
}

/** One update of the keyboard's own word, as the engine reports it. */
function wordUpdate(mounted: MountedController, text: string): void {
  const { imeInput } = mounted;
  imeInput.value = text;
  imeInput.setSelectionRange(text.length, text.length);
  fireEvent(
    imeInput,
    new InputEvent("beforeinput", {
      bubbles: true,
      cancelable: true,
      inputType: "insertCompositionText",
      data: text,
      isComposing: true,
    }),
  );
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

/** A physical printable key with its input event, as a hardware keyboard sends it. */
function physical(
  mounted: MountedController,
  typed: {
    readonly key: string;
    readonly code: string;
    readonly value: string;
    readonly caret: number;
  },
): void {
  const { key, code, value, caret } = typed;
  const { controller, imeInput } = mounted;
  press(mounted, key, code, true);
  const beforeInput = new InputEvent("beforeinput", {
    bubbles: true,
    cancelable: true,
    inputType: "insertText",
    data: key,
  });
  fireEvent(imeInput, beforeInput);
  controller.handleBeforeInput(beforeInput);
  imeInput.value = value;
  imeInput.setSelectionRange(caret, caret);
  fireEvent(imeInput, insert(key, "insertText"));
  press(mounted, key, code, false);
}

/** Access returns; from `none` it comes back through navigation. */
function lift(mounted: MountedController, edge: Edge): void {
  if (edge === "none") mounted.controller.setInputAccess("navigation");
  mounted.controller.setInputAccess("all");
}

function reopen(mounted: MountedController, snapshot: TextField): void {
  const { controller } = mounted;
  controller.noteStreamLost(true);
  controller.retirePresentedFrame();
  controller.noteStreamOpened(true);
  controller.noteArmed(2);
  controller.noteTextFieldReady(true);
  controller.noteTextField(snapshot);
  controller.setInputAccess("all");
  const run = controller.noteFrameArrived(2, FRAME_METADATA);
  controller.notePresentedFrame({ sequence: 2, run });
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

/** A phone with a mirrored field holding `a`, caret after it. */
function mirroredPhoneOf(snapshot: TextField): MountedController {
  coarsePointer();
  const mounted = mountController(undefined);
  mounted.controller.noteTextFieldReady(true);
  mounted.imeInput.focus();
  armViaGesture(mounted, 1);
  mounted.controller.notePresentedFrame(presentedAt(1));
  mounted.controller.noteTextField(snapshot);
  return mounted;
}

function mirroredPhone(): MountedController {
  return mirroredPhoneOf(
    field({ text: "a", selectionStart: 1, selectionEnd: 1, sampleSeq: 1 }),
  );
}

/** A single-line mirrored field holding `a`, caret after it. */
function singleLinePhone(): MountedController {
  return mirroredPhoneOf(
    field({
      text: "a",
      selectionStart: 1,
      selectionEnd: 1,
      sampleSeq: 1,
      multiline: false,
    }),
  );
}

const SAME_FIELD = field({
  text: "a",
  selectionStart: 1,
  selectionEnd: 1,
  sampleSeq: 0,
});
const OTHER_FIELD = field({
  targetToken: "field-2",
  text: "z",
  selectionStart: 1,
  selectionEnd: 1,
  sampleSeq: 3,
});
const NO_TARGET = field({
  mode: "keys",
  targetToken: null,
  text: "",
  sampleSeq: 3,
});

/** Ends a hold for a field: the page's answer, then access returning. */
function endFieldHold(
  mounted: MountedController,
  end: End,
  sample: TextField,
): void {
  const { controller } = mounted;
  if (end === "R1") {
    controller.setInputAccess("all");
    controller.noteTextField(sample);
  } else if (end === "R2") {
    controller.noteTextField(OTHER_FIELD);
    controller.setInputAccess("all");
  } else if (end === "W") {
    controller.noteTextField(NO_TARGET);
    controller.setInputAccess("all");
  } else if (end === "L") {
    reopen(mounted, { ...sample, sampleSeq: 0, appliedSeq: 0 });
  }
}

const CELLS: Cell[] = [];

function cell(
  name: string,
  run: () => Trace,
  frames: readonly string[],
  told: number,
): void {
  CELLS.push({ name, run, frames, told });
}

// Rows 1 and 2: a mirrored field's operations and the keys held with them.
const READ_OF_X = [
  "key rawKeyDown KeyX",
  "key char KeyX",
  "read",
  "key keyUp KeyX",
];

function afterXPending(): MountedController {
  const mounted = mirroredPhone();
  physical(mounted, { key: "x", code: "KeyX", value: "ax", caret: 2 });
  return mounted;
}

const X_LANDED = field({
  text: "ax",
  selectionStart: 2,
  selectionEnd: 2,
  appliedSeq: 1,
  sampleSeq: 2,
});

function row1Before(end: End): Trace {
  const mounted = afterXPending();
  typeIme(mounted, "axb", "b");
  mounted.controller.setInputAccess("navigation");
  endFieldHold(mounted, end, X_LANDED);
  return traceOf(mounted);
}

function row1During(end: End): Trace {
  const mounted = mirroredPhone();
  mounted.controller.setInputAccess("navigation");
  typeIme(mounted, "ab", "b");
  endFieldHold(mounted, end, SAME_FIELD);
  return traceOf(mounted);
}

cell(
  "row 1 · field ops · before · R1",
  () => row1Before("R1"),
  [...READ_OF_X, "edit b"],
  0,
);
cell("row 1 · field ops · before · R2", () => row1Before("R2"), READ_OF_X, 1);
cell("row 1 · field ops · before · W", () => row1Before("W"), READ_OF_X, 1);
cell(
  "row 1 · field ops · before · L",
  () => row1Before("L"),
  [...READ_OF_X, "edit b"],
  0,
);
cell("row 1 · field ops · during · R1", () => row1During("R1"), ["edit b"], 0);
cell("row 1 · field ops · during · R2", () => row1During("R2"), [], 1);
cell("row 1 · field ops · during · W", () => row1During("W"), [], 1);
cell("row 1 · field ops · during · L", () => row1During("L"), ["edit b"], 0);

function row2Before(end: End, sample: TextField): Trace {
  const mounted = afterXPending();
  tap(mounted, "Backspace", "Backspace");
  mounted.controller.setInputAccess("navigation");
  endFieldHold(mounted, end, sample);
  return traceOf(mounted);
}

/**
 * A key the field applies itself: in jsdom an unconsumed key has no default
 * action, so the field's own edit is simulated.
 */
function fieldKey(
  mounted: MountedController,
  typed: {
    readonly key: string;
    readonly inputType: string;
    readonly value: string;
    readonly caret: number;
  },
): boolean {
  const { imeInput } = mounted;
  const { key, inputType, value, caret } = typed;
  const notPrevented = fireEvent.keyDown(imeInput, { key, code: key });
  if (notPrevented) {
    imeInput.value = value;
    imeInput.setSelectionRange(caret, caret);
    fireEvent(
      imeInput,
      new InputEvent("input", { bubbles: true, inputType, data: null }),
    );
  }
  fireEvent.keyUp(imeInput, { key, code: key });
  return notPrevented;
}

function row2During(end: End): Trace {
  const mounted = mirroredPhone();
  mounted.controller.setInputAccess("navigation");
  const notPrevented = fieldKey(mounted, {
    key: "Backspace",
    inputType: "deleteContentBackward",
    value: "",
    caret: 0,
  });
  expect(notPrevented).toBe(true);
  endFieldHold(mounted, end, SAME_FIELD);
  return traceOf(mounted);
}

const AT_START = field({
  text: "a",
  selectionStart: 0,
  selectionEnd: 0,
  sampleSeq: 2,
});

function row2AtStart(end: End): Trace {
  const mounted = mirroredPhone();
  mounted.controller.noteTextField(AT_START);
  mounted.controller.setInputAccess("navigation");
  const notPrevented = fieldKey(mounted, {
    key: "Backspace",
    inputType: "deleteContentBackward",
    value: "a",
    caret: 0,
  });
  expect(notPrevented).toBe(false);
  expect(timesTold(mounted.fieldConflicts)).toBe(1);
  endFieldHold(mounted, end, AT_START);
  return traceOf(mounted);
}

function row2BehindRead(end: End): Trace {
  const mounted = afterXPending();
  physical(mounted, { key: "Y", code: "KeyY", value: "axY", caret: 3 });
  mounted.controller.setInputAccess("navigation");
  endFieldHold(mounted, end, X_LANDED);
  return traceOf(mounted);
}

const X_PREVENTED = field({
  text: "a",
  selectionStart: 1,
  selectionEnd: 1,
  appliedSeq: 1,
  sampleSeq: 2,
});

// A Backspace held behind X's read, which the field never applied, is dropped
// and told at the edge; the read stays.
for (const end of ["R1", "R2", "W", "L"] as const) {
  cell(
    `row 2 · field keys · before · ${end}`,
    () => row2Before(end, X_LANDED),
    READ_OF_X,
    1,
  );
}
cell(
  "row 2 · field keys · before · R1 (prediction fails)",
  () => row2Before("R1", X_PREVENTED),
  READ_OF_X,
  1,
);
for (const end of ["R1", "R2", "W", "L"] as const) {
  cell(
    `row 2 · field keys · during · ${end}`,
    () => row2During(end),
    end === "R1" || end === "L" ? ["edit "] : [],
    end === "R1" || end === "L" ? 0 : 1,
  );
  cell(
    `row 2 · field keys · during, at offset 0 · ${end}`,
    () => row2AtStart(end),
    [],
    1,
  );
  cell(
    `row 2 · printable key behind a read · before · ${end}`,
    () => row2BehindRead(end),
    end === "R1" || end === "L" ? [...READ_OF_X, "edit Y"] : READ_OF_X,
    end === "R1" || end === "L" ? 0 : 1,
  );
}

// Rows 3 and 4: keys held for a field with no mirror (a phone's password field).
const KEYS_FIELD = field({ mode: "keys", inputType: "password", sampleSeq: 2 });
const OTHER_KEYS_FIELD = field({
  mode: "keys",
  inputType: "password",
  targetToken: "field-2",
  sampleSeq: 3,
});
const ARROW = ["key rawKeyDown ArrowLeft", "key keyUp ArrowLeft"];

/** A phone whose field has not been classified yet, so its keys are held. */
function unclassifiedPhone(): MountedController {
  coarsePointer();
  const mounted = mountController(undefined);
  mounted.controller.noteTextFieldReady(true);
  mounted.imeInput.focus();
  armViaGesture(mounted, 1);
  mounted.controller.notePresentedFrame(presentedAt(1));
  return mounted;
}

function keysPhone(): MountedController {
  const mounted = unclassifiedPhone();
  mounted.controller.noteTextField(KEYS_FIELD);
  return mounted;
}

function endKeysHold(mounted: MountedController, end: End, edge: Edge): void {
  const { controller } = mounted;
  if (end === "R1") {
    controller.noteTextField(KEYS_FIELD);
    lift(mounted, edge);
  } else if (end === "R2") {
    controller.noteTextField(OTHER_KEYS_FIELD);
    controller.setInputAccess("all");
  } else if (end === "W") {
    controller.noteTextField(NO_TARGET);
    controller.setInputAccess("all");
  } else if (end === "L") {
    reopen(mounted, { ...KEYS_FIELD, sampleSeq: 0 });
  }
}

function row3(end: End): Trace {
  const mounted = unclassifiedPhone();
  physical(mounted, { key: "k", code: "KeyK", value: "k", caret: 1 });
  tap(mounted, "ArrowLeft", "ArrowLeft");
  mounted.controller.setInputAccess("navigation");
  endKeysHold(mounted, end, "navigation");
  return traceOf(mounted);
}

function row4(end: End): Trace {
  const mounted = keysPhone();
  mounted.controller.setInputAccess("navigation");
  physical(mounted, { key: "k", code: "KeyK", value: "k", caret: 1 });
  tap(mounted, "ArrowLeft", "ArrowLeft");
  endKeysHold(mounted, end, "navigation");
  return traceOf(mounted);
}

cell(
  "row 3 · keys held before the page named the field · R1",
  () => row3("R1"),
  [],
  1,
);
cell(
  "row 3 · keys held before the page named the field · R2",
  () => row3("R2"),
  [],
  1,
);
cell(
  "row 3 · keys held before the page named the field · W",
  () => row3("W"),
  [],
  1,
);
cell(
  "row 3 · keys held before the page named the field · L",
  () => row3("L"),
  [],
  1,
);
cell("row 4 · keys-mode keys · during · R1", () => row4("R1"), ARROW, 1);
cell("row 4 · keys-mode keys · during · R2", () => row4("R2"), [], 1);
cell("row 4 · keys-mode keys · during · W", () => row4("W"), [], 1);
cell("row 4 · keys-mode keys · during · L", () => row4("L"), [], 1);

// Rows 5 and 6: text and text-changing keys held for the grant (a desktop tile).
const FRAME_7 = {
  offsetTop: 0,
  pageScaleFactor: 1,
  deviceWidth: 800,
  deviceHeight: 600,
  scrollOffsetX: 0,
  scrollOffsetY: 0,
  timestamp: 8,
} as const;

function unarmedDesktop(): MountedController {
  const mounted = mountController(undefined);
  mounted.controller.setVisible(true);
  const run = mounted.controller.noteFrameArrived(7, FRAME_7);
  mounted.controller.notePresentedFrame({ sequence: 7, run });
  mounted.imeInput.focus();
  return mounted;
}

function typeForGrant(mounted: MountedController): void {
  typeIme(mounted, "x", "x");
  tap(mounted, "Enter", "Enter");
}

function endGrantHold(mounted: MountedController, end: End): void {
  const { controller } = mounted;
  if (end === "R1") {
    controller.noteArmed(1);
    controller.setInputAccess("all");
  } else if (end === "R2") {
    controller.noteArmed(2);
    controller.setInputAccess("all");
  } else if (end === "W") {
    controller.setInputAccess("all");
    controller.noteArmed(1);
  } else if (end === "L") {
    controller.noteStreamLost(true);
    controller.noteStreamOpened(true);
    controller.noteArmed(2);
    controller.setInputAccess("all");
  }
}

function row5(end: End): Trace {
  const mounted = unarmedDesktop();
  typeForGrant(mounted);
  mounted.controller.setInputAccess("navigation");
  endGrantHold(mounted, end);
  return traceOf(mounted);
}

function row6(end: End): Trace {
  const mounted = unarmedDesktop();
  mounted.controller.setInputAccess("navigation");
  typeForGrant(mounted);
  endGrantHold(mounted, end);
  return traceOf(mounted);
}

for (const end of ["R1", "R2", "W", "L"] as const) {
  cell(`row 5 · grant queue · before · ${end}`, () => row5(end), [], 1);
  cell(`row 6 · grant queue · during · ${end}`, () => row6(end), [], 1);
}

// Row 10: a mirrored field's printable key while the page takes no text is
// left to the field and kept as a draft edit; a key still undecided is dropped.
function row10(end: End): Trace {
  const mounted = mirroredPhone();
  mounted.controller.setInputAccess("navigation");
  physical(mounted, { key: "x", code: "KeyX", value: "ax", caret: 2 });
  endFieldHold(mounted, end, end === "L" ? SAME_FIELD : X_LANDED);
  return traceOf(mounted);
}

for (const end of ["R1", "R2", "W", "L"] as const) {
  cell(
    `row 10 · mirrored key · during · ${end}`,
    () => row10(end),
    end === "R1" || end === "L" ? ["edit x"] : [],
    end === "R1" || end === "L" ? 0 : 1,
  );
}

function row10Before(end: End): Trace {
  const mounted = mirroredPhone();
  press(mounted, "k", "KeyK", true);
  mounted.controller.setInputAccess("navigation");
  if (end === "R1") mounted.controller.setInputAccess("all");
  else endFieldHold(mounted, end, SAME_FIELD);
  press(mounted, "k", "KeyK", false);
  return traceOf(mounted);
}

for (const end of ["R1", "R2", "W", "L"] as const) {
  cell(
    `row 10 · mirrored key · before · ${end}`,
    () => row10Before(end),
    [],
    1,
  );
}

// Rows 7 to 18: desktop words, undecided keys and words for a field with no mirror.
const TARGET = "editable-original";

function advertise(
  mounted: MountedController,
  targetToken: string | null,
): void {
  mounted.controller.noteCompositionCapability({
    kind: "compositionCapability",
    hasBinaryPayload: false,
    supported: true,
    target:
      targetToken === null
        ? null
        : { targetToken, aim: { kind: "jpeg", castSequence: 7 } },
  });
}

function composeTo(mounted: MountedController, text: string): void {
  const { imeInput } = mounted;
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

/** A desktop tile armed on frame 7 with a composition target, holding the word `cat`. */
function wordSent(): MountedController {
  const mounted = mountController(undefined);
  mounted.controller.setVisible(true);
  mounted.imeInput.focus();
  armViaGesture(mounted, 1);
  const run = mounted.controller.noteFrameArrived(7, FRAME_7);
  mounted.controller.notePresentedFrame({ sequence: 7, run });
  advertise(mounted, TARGET);
  fireEvent.compositionStart(mounted.imeInput);
  composeTo(mounted, "cat");
  return mounted;
}

function endWord(mounted: MountedController, end: End, edge: Edge): void {
  const { controller } = mounted;
  if (end === "R1") lift(mounted, edge);
  else if (end === "R2") {
    advertise(mounted, "editable-other");
    controller.setInputAccess("all");
  } else if (end === "W") {
    advertise(mounted, null);
    controller.setInputAccess("all");
  } else if (end === "L") {
    controller.noteStreamLost(true);
    controller.noteStreamOpened(true);
    controller.noteArmed(2);
    controller.setInputAccess("all");
  } else {
    controller.noteCompositionEnded({
      kind: "compositionEnded",
      hasBinaryPayload: false,
      armEpoch: 1,
      compositionId: 1,
      targetToken: TARGET,
    });
    controller.setInputAccess("all");
  }
}

const WORD_ENDS = ["R1", "R2", "W", "L", "E"] as const;

// Row 7: a word's operations held for the grant while the page takes no text.
function row7(end: End, edge: Edge): Trace {
  const mounted = wordSent();
  mounted.controller.setInputAccess(edge);
  composeTo(mounted, "cats");
  fireEvent.compositionEnd(mounted.imeInput, { data: "cats" });
  endWord(mounted, end, edge);
  return traceOf(mounted);
}

for (const edge of EDGES) {
  for (const end of WORD_ENDS) {
    cell(
      `row 7 · word ops · during · ${end}${edgeName(edge)}`,
      () => row7(end, edge),
      ["word update cat", "word cancel"],
      1,
    );
  }
}

// Row 13: an open word with no held operation.
function row13(end: End, edge: Edge): Trace {
  const mounted = wordSent();
  mounted.controller.setInputAccess(edge);
  endWord(mounted, end, edge);
  fireEvent.compositionEnd(mounted.imeInput, { data: "cat" });
  return traceOf(mounted);
}

for (const edge of EDGES) {
  for (const end of WORD_ENDS) {
    cell(
      `row 13 · open word · before · ${end}${edgeName(edge)}`,
      () => row13(end, edge),
      ["word update cat", "word cancel"],
      end === "E" ? 0 : 1,
    );
  }
}

// Row 14: a word started while the page takes no text.
function row14(finalText: string, edge: Edge): Trace {
  const mounted = mountController(undefined);
  mounted.controller.setVisible(true);
  mounted.imeInput.focus();
  armViaGesture(mounted, 1);
  const run = mounted.controller.noteFrameArrived(7, FRAME_7);
  mounted.controller.notePresentedFrame({ sequence: 7, run });
  advertise(mounted, TARGET);
  mounted.controller.setInputAccess(edge);
  fireEvent.compositionStart(mounted.imeInput);
  composeTo(mounted, "cat");
  lift(mounted, edge);
  fireEvent.compositionEnd(mounted.imeInput, { data: finalText });
  return traceOf(mounted);
}

for (const edge of EDGES) {
  cell(
    `row 14 · word start · during · ended with text${edgeName(edge)}`,
    () => row14("cat", edge),
    [],
    1,
  );
  cell(
    `row 14 · word start · during · ended empty${edgeName(edge)}`,
    () => row14("", edge),
    [],
    0,
  );
}

// Row 15: a word the person cancelled.
function row15(end: End, edge: Edge): Trace {
  const mounted = wordSent();
  mounted.controller.setInputAccess(edge);
  composeTo(mounted, "");
  fireEvent.compositionEnd(mounted.imeInput, { data: "" });
  endWord(mounted, end, edge);
  return traceOf(mounted);
}

for (const edge of EDGES) {
  for (const end of WORD_ENDS) {
    cell(
      `row 15 · cancelled word · any · ${end}${edgeName(edge)}`,
      () => row15(end, edge),
      ["word update cat", "word cancel"],
      0,
    );
  }
}

// Row 16: a word grown past the limits.
function row16(finalText: string, edge: Edge): Trace {
  const mounted = wordSent();
  mounted.controller.setInputAccess(edge);
  for (let length = 1; length <= 91; length += 1)
    composeTo(mounted, "x".repeat(length * 50));
  lift(mounted, edge);
  fireEvent.compositionEnd(mounted.imeInput, { data: finalText });
  return traceOf(mounted);
}

for (const edge of EDGES) {
  cell(
    `row 16 · over the limit · during · ended with its text${edgeName(edge)}`,
    () => row16("x".repeat(91 * 50), edge),
    ["word update cat", "word cancel"],
    1,
  );
  cell(
    `row 16 · over the limit · during · ended empty${edgeName(edge)}`,
    () => row16("", edge),
    ["word update cat", "word cancel"],
    0,
  );
}
cell(
  "row 16 · word text over the composition limit",
  () => {
    const mounted = wordSent();
    composeTo(mounted, "x".repeat(BROWSER_COMPOSITION_TEXT_LIMIT + 1));
    return traceOf(mounted);
  },
  ["word update cat", "word cancel"],
  1,
);

// Row 17: a page dialog opens over a word.
cell(
  "row 17 · dialog over a word with text",
  () => {
    const mounted = wordSent();
    mounted.controller.setActiveDialog(pageDialog(1));
    composeTo(mounted, "cats");
    return traceOf(mounted);
  },
  ["word update cat"],
  1,
);
cell(
  "row 17 · dialog over a word with no text",
  () => {
    const mounted = wordSent();
    composeTo(mounted, "");
    mounted.controller.setActiveDialog(pageDialog(1));
    return traceOf(mounted);
  },
  ["word update cat", "word update "],
  0,
);

// Rows 8 and 9: an undecided key on a desktop with no mirror.
function armedDesktop(): MountedController {
  const mounted = unarmedDesktop();
  armViaGesture(mounted, 1);
  return mounted;
}

function endUndecided(mounted: MountedController, end: End): void {
  const { controller } = mounted;
  if (end === "L") {
    controller.noteStreamLost(true);
    controller.noteStreamOpened(true);
    controller.noteArmed(2);
  } else if (end === "R2") controller.noteArmed(2);
  controller.setInputAccess("all");
}

for (const end of ["R1", "R2", "W", "L"] as const) {
  cell(
    `row 8 · undecided key · before · ${end}`,
    () => {
      const mounted = armedDesktop();
      press(mounted, "k", "KeyK", true);
      mounted.controller.setInputAccess("navigation");
      endUndecided(mounted, end);
      press(mounted, "k", "KeyK", false);
      return traceOf(mounted);
    },
    [],
    1,
  );
  cell(
    `row 9 · undecided key · during · ${end}`,
    () => {
      const mounted = armedDesktop();
      mounted.controller.setInputAccess("navigation");
      press(mounted, "k", "KeyK", true);
      typeIme(mounted, "k", "k");
      endUndecided(mounted, end);
      press(mounted, "k", "KeyK", false);
      return traceOf(mounted);
    },
    [],
    1,
  );
}

// Rows 11 and 12: a word for a field with no mirror.
function keysWord(): MountedController {
  const mounted = keysPhone();
  fireEvent.compositionStart(mounted.imeInput);
  return mounted;
}

for (const edge of EDGES) {
  for (const end of ["R1", "R2", "W", "L"] as const) {
    cell(
      `row 11 · word without mirror · before · ${end}${edgeName(edge)}`,
      () => {
        const mounted = keysWord();
        typeIme(mounted, "秘密", "秘密");
        mounted.controller.setInputAccess(edge);
        endKeysHold(mounted, end, edge);
        fireEvent.compositionEnd(mounted.imeInput, { data: "秘密" });
        return traceOf(mounted);
      },
      [],
      1,
    );
  }

  cell(
    `row 11 · word without mirror · started with access, typed under the edge${edgeName(edge)}`,
    () => {
      const mounted = keysPhone();
      fireEvent.compositionStart(mounted.imeInput);
      mounted.controller.setInputAccess(edge);
      typeIme(mounted, "cat", "cat");
      fireEvent.compositionEnd(mounted.imeInput, { data: "cat" });
      return traceOf(mounted);
    },
    [],
    1,
  );

  cell(
    `row 12 · word without mirror · during · any${edgeName(edge)}`,
    () => {
      const mounted = keysPhone();
      mounted.controller.setInputAccess(edge);
      fireEvent.compositionStart(mounted.imeInput);
      typeIme(mounted, "秘密", "秘密");
      fireEvent.compositionEnd(mounted.imeInput, { data: "秘密" });
      lift(mounted, edge);
      return traceOf(mounted);
    },
    [],
    1,
  );
  cell(
    `row 12 · word without mirror · started at the edge and ended empty${edgeName(edge)}`,
    () => {
      const mounted = keysPhone();
      mounted.controller.setInputAccess(edge);
      fireEvent.compositionStart(mounted.imeInput);
      fireEvent.compositionEnd(mounted.imeInput, { data: "" });
      return traceOf(mounted);
    },
    [],
    0,
  );
}

// Row 18: typing made while a page dialog is open.
cell(
  "row 18 · dialog · desktop text",
  () => {
    const mounted = armedDesktop();
    mounted.controller.setActiveDialog(pageDialog(1));
    typeIme(mounted, "x", "x");
    return traceOf(mounted);
  },
  [],
  1,
);
function pasteOf(text: string): Event {
  return Object.assign(
    new Event("paste", { bubbles: true, cancelable: true }),
    { clipboardData: { getData: () => text } },
  );
}

cell(
  "row 18 · dialog · desktop paste",
  () => {
    const mounted = armedDesktop();
    mounted.controller.setActiveDialog(pageDialog(1));
    fireEvent(mounted.imeInput, pasteOf("q"));
    return traceOf(mounted);
  },
  [],
  1,
);
cell(
  "row 18 · dialog · keys-mode soft delete",
  () => {
    const mounted = keysPhone();
    mounted.controller.setActiveDialog(pageDialog(1));
    fireEvent(
      mounted.imeInput,
      new InputEvent("input", {
        bubbles: true,
        cancelable: false,
        inputType: "deleteContentBackward",
      }),
    );
    return traceOf(mounted);
  },
  [],
  1,
);
cell(
  "row 18 · dialog · mirrored paste",
  () => {
    const mounted = mirroredPhone();
    mounted.controller.setVisible(true);
    mounted.controller.setActiveDialog(pageDialog(1));
    fireEvent(mounted.imeInput, pasteOf("q"));
    return traceOf(mounted);
  },
  [],
  1,
);
cell(
  "row 18 · dialog · keys-mode text",
  () => {
    const mounted = keysPhone();
    mounted.controller.setActiveDialog(pageDialog(1));
    typeIme(mounted, "x", "x");
    return traceOf(mounted);
  },
  [],
  1,
);

// Row 10: a key whose input event never came is dropped and told at the edge.
cell(
  "row 10 · mirrored key with no input event held behind a read · navigation",
  () => {
    const mounted = afterXPending();
    tap(mounted, "k", "KeyK");
    mounted.controller.setInputAccess("navigation");
    mounted.controller.noteTextField(X_LANDED);
    mounted.controller.setInputAccess("all");
    return traceOf(mounted);
  },
  READ_OF_X,
  1,
);

// A page dialog is an edge: what a hold keeps behind a read is retired when it opens.
cell(
  "row 2 · dialog opens and settles · Backspace held behind a read",
  () => {
    const mounted = afterXPending();
    tap(mounted, "Backspace", "Backspace");
    mounted.controller.setActiveDialog(pageDialog(1));
    mounted.controller.setActiveDialog(null);
    mounted.controller.noteTextField(X_LANDED);
    return traceOf(mounted);
  },
  READ_OF_X,
  1,
);
cell(
  "row 2 · dialog opens and settles · printable key held behind a read",
  () => {
    const mounted = afterXPending();
    physical(mounted, { key: "y", code: "KeyY", value: "axy", caret: 3 });
    mounted.controller.setActiveDialog(pageDialog(1));
    mounted.controller.setActiveDialog(null);
    mounted.controller.noteTextField(X_LANDED);
    return traceOf(mounted);
  },
  [...READ_OF_X, "edit y"],
  0,
);
cell(
  "row 5 · dialog opens and settles · grant queue",
  () => {
    const mounted = unarmedDesktop();
    typeForGrant(mounted);
    mounted.controller.setActiveDialog(pageDialog(1));
    mounted.controller.setActiveDialog(null);
    endGrantHold(mounted, "R1");
    return traceOf(mounted);
  },
  [],
  1,
);

cell(
  "row 19 · keys-mode word with text · field change",
  () => {
    const mounted = keysPhone();
    fireEvent.compositionStart(mounted.imeInput);
    typeIme(mounted, "秘密", "秘密");
    const before = mounted.fieldConflicts.length;
    mounted.controller.noteTextField(OTHER_KEYS_FIELD);
    expect(mounted.fieldConflicts.slice(before).includes(false)).toBe(false);
    return traceOf(mounted);
  },
  [],
  1,
);

describe("typing places", () => {
  describe("named sequences", () => {
    it.each(["pressed under navigation", "pressed before the edge"] as const)(
      "sequence 1 · a printable key with no input event in a keys-mode field, %s, never types",
      (when) => {
        const mounted = keysPhone();
        const { controller } = mounted;
        if (when === "pressed before the edge") {
          press(mounted, "k", "KeyK", true);
          controller.setInputAccess("navigation");
        } else {
          controller.setInputAccess("navigation");
          press(mounted, "k", "KeyK", true);
        }
        controller.setInputAccess("all");
        press(mounted, "k", "KeyK", false);

        expect(typingFrames(mounted.sent)).toEqual([]);
      },
    );

    it("sequence 2 · a second physical key in a 3,500-unit field goes after the sample that applied the first", () => {
      const full = Array.from({ length: 3500 }, (_, i) =>
        String.fromCharCode(97 + (i % 26)),
      ).join("");
      const mounted = mirroredPhone();
      const { controller, imeInput } = mounted;
      controller.noteTextField(
        field({
          text: full.slice(0, 2000),
          selectionStart: 100,
          selectionEnd: 100,
          sampleSeq: 2,
        }),
      );
      imeInput.value = full.slice(0, 2000);
      const withKey = (at: number, key: string): string =>
        imeInput.value.slice(0, at) + key + imeInput.value.slice(at);
      physical(mounted, {
        key: "X",
        code: "KeyX",
        value: withKey(100, "X"),
        caret: 101,
      });
      physical(mounted, {
        key: "Y",
        code: "KeyY",
        value: withKey(101, "Y"),
        caret: 102,
      });
      expect(typingFrames(mounted.sent)).toEqual([
        "key rawKeyDown KeyX",
        "key char KeyX",
        "read",
        "key keyUp KeyX",
      ]);

      const landed = `${full.slice(0, 100)}X${full.slice(100)}`;
      controller.noteTextField(
        field({
          text: landed.slice(0, 2000),
          selectionStart: 101,
          selectionEnd: 101,
          appliedSeq: 1,
          sampleSeq: 3,
        }),
      );

      expect(typingFrames(mounted.sent)).toEqual([
        "key rawKeyDown KeyX",
        "key char KeyX",
        "read",
        "key keyUp KeyX",
        "key rawKeyDown KeyY",
        "key char KeyY",
        "read",
        "key keyUp KeyY",
      ]);
      expect(timesTold(mounted.fieldConflicts)).toBe(0);
    });

    it("sequence 3 · a word erased and ended empty under navigation, then withdrawn, shows nothing and commits nothing", () => {
      const mounted = wordSent();
      const { controller, imeInput, fieldInputs } = mounted;
      controller.setInputAccess("navigation");
      composeTo(mounted, "");
      fireEvent.compositionEnd(imeInput, { data: "" });
      advertise(mounted, "editable-other");
      controller.setInputAccess("all");

      expect(typingFrames(mounted.sent)).toEqual([
        "word update cat",
        "word cancel",
      ]);
      expect(timesTold(mounted.fieldConflicts)).toBe(0);
      expect(fieldInputs.every((input) => input.draft === null)).toBe(true);
    });

    const cancelsOf = (mounted: MountedController): unknown[] =>
      mounted.sent.flatMap((frame) =>
        frame.kind === "composition" && frame.operation.kind === "cancel"
          ? [[frame.compositionId, frame.targetToken]]
          : [],
      );

    it("sequence 4 · a word grown to 4,095 units in single steps sends one cancel and no commit", () => {
      const mounted = wordSent();
      mounted.controller.setInputAccess("navigation");
      for (let length = 1; length <= 90; length += 1)
        composeTo(mounted, "x".repeat(length));
      fireEvent.compositionEnd(mounted.imeInput, { data: "x".repeat(90) });

      expect(typingFrames(mounted.sent)).toEqual([
        "word update cat",
        "word cancel",
      ]);
      expect(cancelsOf(mounted)).toEqual([[1, TARGET]]);
      expect(timesTold(mounted.fieldConflicts)).toBe(1);
    });

    it("sequence 4 · a word grown by 128 updates and ended empty sends one cancel and tells nothing", () => {
      const mounted = wordSent();
      mounted.controller.setInputAccess("navigation");
      for (let length = 1; length <= 128; length += 1)
        composeTo(mounted, "x".repeat(length));
      fireEvent.compositionEnd(mounted.imeInput, { data: "" });

      expect(typingFrames(mounted.sent)).toEqual([
        "word update cat",
        "word cancel",
      ]);
      expect(cancelsOf(mounted)).toEqual([[1, TARGET]]);
      expect(timesTold(mounted.fieldConflicts)).toBe(0);
    });

    it("sequence 5 · a word started under navigation and ended empty sends nothing and tells nothing, on a keys-mode phone and on a desktop", () => {
      const phone = keysPhone();
      phone.controller.setInputAccess("navigation");
      fireEvent.compositionStart(phone.imeInput);
      fireEvent.compositionEnd(phone.imeInput, { data: "" });

      const desktop = mountController(undefined);
      desktop.controller.setVisible(true);
      desktop.imeInput.focus();
      armViaGesture(desktop, 1);
      const run = desktop.controller.noteFrameArrived(7, FRAME_7);
      desktop.controller.notePresentedFrame({ sequence: 7, run });
      advertise(desktop, TARGET);
      desktop.controller.setInputAccess("navigation");
      fireEvent.compositionStart(desktop.imeInput);
      fireEvent.compositionEnd(desktop.imeInput, { data: "" });

      expect(traceOf(phone)).toEqual({ frames: [], told: 0 });
      expect(traceOf(desktop)).toEqual({ frames: [], told: 0 });
    });

    it("sequence 6 · a key with no input event pressed before the stream is lost never types after the resume", () => {
      const mounted = mirroredPhone();
      press(mounted, "k", "KeyK", true);
      reopen(mounted, SAME_FIELD);
      press(mounted, "k", "KeyK", false);

      expect(typingFrames(mounted.sent)).toEqual([]);
      expect(timesTold(mounted.fieldConflicts)).toBe(1);
    });

    it("sequence 7 · a paste refused under a dialog and navigation stays refused after both end", () => {
      const mounted = mirroredPhone();
      const { controller } = mounted;
      controller.setVisible(true);
      controller.setInputAccess("navigation");
      controller.setActiveDialog(pageDialog(1));
      fireEvent(mounted.imeInput, pasteOf("q"));
      controller.setActiveDialog(null);
      controller.setInputAccess("all");
      controller.noteTextField(SAME_FIELD);

      expect(typingFrames(mounted.sent)).toEqual([]);
      expect(timesTold(mounted.fieldConflicts)).toBe(1);
    });

    it("sequence 8 · a Backspace left to the field is not sent and is told once when the field then reports other text", () => {
      const mounted = mirroredPhone();
      const { controller } = mounted;
      controller.setInputAccess("navigation");
      expect(
        fieldKey(mounted, {
          key: "Backspace",
          inputType: "deleteContentBackward",
          value: "",
          caret: 0,
        }),
      ).toBe(true);
      controller.noteTextField(
        field({
          text: "ac",
          selectionStart: 2,
          selectionEnd: 2,
          sampleSeq: 3,
        }),
      );
      controller.setInputAccess("all");

      expect(typingFrames(mounted.sent)).toEqual([]);
      expect(timesTold(mounted.fieldConflicts)).toBe(1);
    });

    it("sequence 9 · a word's cancel goes at the none edge with the stream open and is not repeated", () => {
      const mounted = wordSent();
      const { controller } = mounted;
      controller.setCaptureMode("jpeg");
      controller.setInputAccess("none");
      expect(typingFrames(mounted.sent)).toEqual([
        "word update cat",
        "word cancel",
      ]);
      controller.setInputAccess("navigation");
      controller.setInputAccess("all");
      fireEvent.compositionEnd(mounted.imeInput, { data: "cat" });

      expect(typingFrames(mounted.sent)).toEqual([
        "word update cat",
        "word cancel",
      ]);
      expect(
        mounted.sent.flatMap((frame) =>
          frame.kind === "composition" && frame.operation.kind === "cancel"
            ? [[frame.armEpoch, frame.targetToken, frame.compositionId]]
            : [],
        ),
      ).toEqual([[1, TARGET, 1]]);
      expect(typingFrames(mounted.sent.slice(-1))).toEqual(["word cancel"]);
      expect(timesTold(mounted.fieldConflicts)).toBe(1);
    });

    it.each([
      ["insertLineBreak", "a", 1],
      ["deleteContentBackward", "a", 0],
    ] as const)(
      "sequence 10 · a soft keyboard's %s refused under a dialog sends nothing and tells once",
      (inputType, value, caret) => {
        const mounted = mirroredPhoneOf(
          field({
            text: value,
            selectionStart: caret,
            selectionEnd: caret,
            sampleSeq: 1,
            multiline: false,
          }),
        );
        const { controller, imeInput } = mounted;
        controller.setInputAccess("navigation");
        controller.setActiveDialog(pageDialog(1));
        const beforeInput = new InputEvent("beforeinput", {
          bubbles: true,
          cancelable: true,
          inputType,
        });
        fireEvent(imeInput, beforeInput);
        controller.handleBeforeInput(beforeInput);
        controller.setActiveDialog(null);
        controller.setInputAccess("all");

        expect(typingFrames(mounted.sent)).toEqual([]);
        expect(timesTold(mounted.fieldConflicts)).toBe(1);
      },
    );

    it.each([
      ["insertLineBreak", "a", 1],
      ["deleteContentBackward", "a", 0],
    ] as const)(
      "sequence 10 · a soft keyboard's %s refused under navigation alone is prevented, sends nothing and tells once",
      (inputType, value, caret) => {
        const mounted = mirroredPhoneOf(
          field({
            text: value,
            selectionStart: caret,
            selectionEnd: caret,
            sampleSeq: 1,
            multiline: false,
          }),
        );
        const { controller, imeInput } = mounted;
        controller.setInputAccess("navigation");
        const beforeInput = new InputEvent("beforeinput", {
          bubbles: true,
          cancelable: true,
          inputType,
        });
        fireEvent(imeInput, beforeInput);
        controller.handleBeforeInput(beforeInput);
        expect(beforeInput.defaultPrevented).toBe(true);
        controller.setInputAccess("all");

        expect(typingFrames(mounted.sent)).toEqual([]);
        expect(timesTold(mounted.fieldConflicts)).toBe(1);
      },
    );

    it.each([
      ["with text", "cat", 1],
      ["ended empty", "", 0],
    ] as const)(
      "sequence 11 · a mirrored composition started under a dialog is not taken after the dialog closes, %s",
      (_name, final, told) => {
        const mounted = mirroredPhone();
        const { controller, imeInput } = mounted;
        controller.setActiveDialog(pageDialog(1));
        fireEvent.compositionStart(imeInput);
        controller.setActiveDialog(null);
        imeInput.value = `a${final}`;
        imeInput.setSelectionRange(1 + final.length, 1 + final.length);
        fireEvent(
          imeInput,
          new InputEvent("input", {
            bubbles: true,
            inputType: "insertCompositionText",
            data: final,
            isComposing: true,
          }),
        );
        fireEvent.compositionEnd(imeInput, { data: final });

        expect(typingFrames(mounted.sent)).toEqual([]);
        expect(imeInput.value).toBe("a");
        expect(timesTold(mounted.fieldConflicts)).toBe(told);
      },
    );

    it("sequence 12 · a paste chord under navigation is left to the field and its paste goes as a draft edit", () => {
      const mounted = mirroredPhone();
      const { controller, imeInput } = mounted;
      controller.setVisible(true);
      controller.setInputAccess("navigation");
      const notPrevented = fireEvent.keyDown(imeInput, {
        key: "v",
        code: "KeyV",
        ctrlKey: true,
      });
      fireEvent(imeInput, pasteOf("q"));
      fireEvent.keyUp(imeInput, { key: "v", code: "KeyV", ctrlKey: true });
      expect(notPrevented).toBe(true);
      expect(typingFrames(mounted.sent)).toEqual([]);

      controller.setInputAccess("all");
      controller.noteTextField(SAME_FIELD);

      expect(typingFrames(mounted.sent)).toEqual(["edit q"]);
      expect(timesTold(mounted.fieldConflicts)).toBe(0);
    });

    it("sequence 13 · Enter under navigation is prevented and told in a single-line field", () => {
      const mounted = singleLinePhone();
      mounted.controller.setInputAccess("navigation");
      const notPrevented = fireEvent.keyDown(mounted.imeInput, {
        key: "Enter",
        code: "Enter",
      });
      fireEvent.keyUp(mounted.imeInput, { key: "Enter", code: "Enter" });
      expect(notPrevented).toBe(false);
      expect(timesTold(mounted.fieldConflicts)).toBe(1);

      mounted.controller.setInputAccess("all");
      mounted.controller.noteTextField(SAME_FIELD);

      expect(typingFrames(mounted.sent)).toEqual([]);
      expect(timesTold(mounted.fieldConflicts)).toBe(1);
    });

    it("sequence 13 · Enter under navigation in a multiline field is left to the field and goes as a draft edit", () => {
      const mounted = mirroredPhone();
      mounted.controller.setInputAccess("navigation");
      expect(
        fieldKey(mounted, {
          key: "Enter",
          inputType: "insertLineBreak",
          value: "a\n",
          caret: 2,
        }),
      ).toBe(true);
      mounted.controller.setInputAccess("all");
      mounted.controller.noteTextField(SAME_FIELD);

      expect(typingFrames(mounted.sent)).toEqual(["edit \n"]);
      expect(timesTold(mounted.fieldConflicts)).toBe(0);
    });
  });

  it("row 6 · a desktop key that would type is not consumed", () => {
    const mounted = unarmedDesktop();
    mounted.controller.setInputAccess("navigation");

    const consumed = !fireEvent.keyDown(mounted.imeInput, {
      key: "k",
      code: "KeyK",
    });

    expect(consumed).toBe(false);
  });

  it.each(CELLS)("$name", ({ run, frames, told }) => {
    expect(run()).toEqual({ frames, told });
  });
});

// Every edge retires the typing a place holds, whatever word is open.
type EdgeName =
  | "dialog"
  | "blur"
  | "notEditable"
  | "handoff"
  | "fieldChange"
  | "accessNavigation"
  | "accessNone"
  | "urlChange"
  | "streamLost"
  | "newArm"
  | "firstSample"
  | "modeBecomesMirrored"
  | "readerCycle"
  | "withdrawn"
  | "press"
  | "pressThenSample"
  | "answerThenPress";
const EDGE_NAMES: readonly EdgeName[] = [
  "dialog",
  "blur",
  "notEditable",
  "handoff",
  "fieldChange",
  "accessNavigation",
  "accessNone",
  "urlChange",
  "streamLost",
  "newArm",
  "firstSample",
  "modeBecomesMirrored",
  "readerCycle",
  "withdrawn",
  "press",
  "pressThenSample",
  "answerThenPress",
];

interface EdgePlace {
  readonly name: string;
  /**
   * What the place holds. Identified typing (a numbered draft, a desktop word's
   * operations) carries its target and survives until its own check fails.
   * Unidentified typing is retired when its target can change.
   */
  readonly identity: "identified" | "unidentified";
  /** Whether the phone's keyboard is focused again by a settled tap. */
  readonly focusedByTap: boolean;
  readonly build: () => MountedController;
  readonly type: (mounted: MountedController) => void;
  /** Opens a word with no text; `null` where a word cannot be open beside the place. */
  readonly openEmptyWord: ((mounted: MountedController) => void) | null;
  readonly finish: (mounted: MountedController) => void;
  /** Whether the edge itself tells; a word tells at its own end instead. */
  readonly tellsAtEdge: (edge: EdgeName) => boolean;
  readonly expected: (edge: EdgeName) => Trace | null;
}

/**
 * A place's table row for an edge. The host's withdrawal of a word's target
 * (`withdrawn`) belongs to a desktop word alone, so every other place leaves it
 * out, along with the `notBuilt` moments that are not a change of target there.
 */
function momentOr(
  edge: EdgeName,
  notBuilt: readonly EdgeName[],
  otherwise: Trace,
): Trace | null {
  return edge === "withdrawn" ||
    edge === "pressThenSample" ||
    edge === "answerThenPress" ||
    notBuilt.includes(edge)
    ? null
    : otherwise;
}

const FIRST_URL = "https://first.test/";
const DROPPED: Trace = { frames: [], told: 1 };
const WORD_UPDATE = "word update cat";

function openMirroredWord(mounted: MountedController): void {
  fireEvent.compositionStart(mounted.imeInput);
}

function openDesktopWord(mounted: MountedController): void {
  advertise(mounted, TARGET);
  fireEvent.compositionStart(mounted.imeInput);
}

/**
 * `null`: the edge is not built for the place.
 * - `withdrawn` is a desktop word's: the host withdraws its target.
 * - A desktop follows no text focus, so a desktop word has no `notEditable` or
 *   `handoff`.
 * - Each change-of-target moment is built only where it is that moment: a
 *   field change needs a field frame already, a first sample needs none, and
 *   keys mode becoming mirrored needs a keys-mode field.
 */
const EDGE_PLACES: readonly EdgePlace[] = [
  {
    name: "field keys behind a read",
    identity: "unidentified",
    focusedByTap: true,
    tellsAtEdge: () => true,
    build: () => {
      const mounted = mirroredPhone();
      mounted.controller.noteNavState(FIRST_URL, false);
      return mounted;
    },
    type: (mounted) => {
      physical(mounted, { key: "x", code: "KeyX", value: "ax", caret: 2 });
      tap(mounted, "Backspace", "Backspace");
    },
    openEmptyWord: openMirroredWord,
    finish: (mounted) => mounted.controller.noteTextField(X_LANDED),
    expected: (edge) => {
      // The press waits behind the typing, which goes before it with nothing told.
      if (edge === "press")
        return {
          frames: [
            ...READ_OF_X,
            "key rawKeyDown Backspace",
            "key keyUp Backspace",
          ],
          told: 0,
        };
      // The answer comes before the tap, so the Backspace goes to its own field
      // ahead of the tap.
      if (edge === "answerThenPress")
        return {
          frames: [
            ...READ_OF_X,
            "key rawKeyDown Backspace",
            "key keyUp Backspace",
          ],
          told: 0,
        };
      // The field already has its tokens and mode.
      if (edge === "pressThenSample") return { frames: READ_OF_X, told: 1 };
      return momentOr(edge, ["firstSample", "modeBecomesMirrored"], {
        frames: READ_OF_X,
        told: 1,
      });
    },
  },
  {
    name: "grant queue",
    identity: "unidentified",
    focusedByTap: false,
    // The tap waits in the grant queue behind the text and the key. At the grant
    // they leave in the order they were made, the text and the key's release
    // ahead of the tap, so nothing is dropped and nothing is told.
    tellsAtEdge: (edge) => edge !== "press",
    build: () => {
      coarsePointer();
      const mounted = unarmedDesktop();
      mounted.controller.noteNavState(FIRST_URL, false);
      return mounted;
    },
    type: typeForGrant,
    openEmptyWord: openDesktopWord,
    finish: (mounted) => mounted.controller.noteArmed(1),
    expected: (edge) =>
      momentOr(
        edge,
        ["fieldChange", "modeBecomesMirrored"],
        edge === "press"
          ? {
              // The press waits behind the queue's text and Enter, which go first.
              frames: ["text x", "key rawKeyDown Enter", "key keyUp Enter"],
              told: 0,
            }
          : DROPPED,
      ),
  },
  {
    name: "undecided key",
    identity: "unidentified",
    focusedByTap: false,
    tellsAtEdge: () => true,
    build: () => {
      coarsePointer();
      const mounted = armedDesktop();
      mounted.controller.noteNavState(FIRST_URL, false);
      return mounted;
    },
    type: (mounted) => press(mounted, "k", "KeyK", true),
    // A word begun after the key is the key's own composition.
    openEmptyWord: null,
    finish: (mounted) => press(mounted, "k", "KeyK", false),
    expected: (edge) =>
      momentOr(edge, ["fieldChange", "modeBecomesMirrored"], DROPPED),
  },
  {
    name: "keys held before the field is named",
    identity: "unidentified",
    focusedByTap: true,
    // The press waits behind the keys; the first sample that names the field
    // retires them, and tells then.
    tellsAtEdge: (edge) => edge !== "press",
    build: () => {
      const mounted = unclassifiedPhone();
      mounted.controller.noteNavState(FIRST_URL, false);
      return mounted;
    },
    type: (mounted) => {
      physical(mounted, { key: "k", code: "KeyK", value: "k", caret: 1 });
      tap(mounted, "ArrowLeft", "ArrowLeft");
    },
    openEmptyWord: openMirroredWord,
    finish: (mounted) => mounted.controller.noteTextField(KEYS_FIELD),
    expected: (edge) => {
      // The reader going away is keys mode, not a new target: the held keys go
      // at once as keys mode types them.
      if (edge === "readerCycle")
        return {
          frames: [
            "key rawKeyDown KeyK",
            "key char KeyK",
            "key keyUp KeyK",
            ...ARROW,
          ],
          told: 0,
        };
      return momentOr(edge, ["fieldChange", "modeBecomesMirrored"], DROPPED);
    },
  },
  {
    name: "numbered draft",
    identity: "identified",
    focusedByTap: false,
    tellsAtEdge: () => false,
    build: () => {
      const mounted = mirroredPhone();
      mounted.controller.noteNavState(FIRST_URL, false);
      return mounted;
    },
    type: (mounted) => {
      mounted.controller.setInputAccess("navigation");
      typeIme(mounted, "ab", "b");
    },
    openEmptyWord: null,
    finish: (mounted) => {
      mounted.controller.setInputAccess("all");
      mounted.controller.noteTextField(SAME_FIELD);
    },
    expected: (edge) => {
      if (edge === "pressThenSample") return DROPPED;
      if (edge === "answerThenPress") return { frames: ["edit b"], told: 0 };
      // The draft's field is already mirrored, so these are not moments here.
      if (
        edge === "withdrawn" ||
        edge === "firstSample" ||
        edge === "modeBecomesMirrored"
      )
        return null;
      // The draft carries its field's tokens: its own check cuts it, once.
      if (edge === "fieldChange" || edge === "newArm" || edge === "readerCycle")
        return DROPPED;
      return { frames: ["edit b"], told: 0 };
    },
  },
  {
    name: "keys-mode word with text",
    identity: "unidentified",
    focusedByTap: false,
    tellsAtEdge: () => false,
    build: () => {
      const mounted = keysPhone();
      mounted.controller.noteNavState(FIRST_URL, false);
      return mounted;
    },
    type: (mounted) => {
      fireEvent.compositionStart(mounted.imeInput);
      typeIme(mounted, "秘密", "秘密");
    },
    openEmptyWord: null,
    finish: (mounted) =>
      fireEvent.compositionEnd(mounted.imeInput, { data: "秘密" }),
    expected: (edge) =>
      // The press commits the word ahead of itself, so its end sends nothing.
      momentOr(
        edge,
        ["firstSample"],
        edge === "press" ? { frames: ["text 秘密"], told: 0 } : DROPPED,
      ),
  },
  {
    name: "keys-mode empty word",
    identity: "unidentified",
    focusedByTap: false,
    tellsAtEdge: () => false,
    build: () => {
      const mounted = keysPhone();
      mounted.controller.noteNavState(FIRST_URL, false);
      return mounted;
    },
    type: (mounted) => fireEvent.compositionStart(mounted.imeInput),
    openEmptyWord: null,
    finish: (mounted) =>
      fireEvent.compositionEnd(mounted.imeInput, { data: "" }),
    expected: (edge) =>
      momentOr(edge, ["firstSample"], { frames: [], told: 0 }),
  },
  {
    name: "desktop word with text",
    identity: "identified",
    focusedByTap: false,
    tellsAtEdge: () => false,
    build: () => {
      const mounted = wordSent();
      mounted.controller.noteTextField(field({ sampleSeq: 1 }));
      mounted.controller.noteNavState(FIRST_URL, false);
      return mounted;
    },
    type: () => undefined,
    openEmptyWord: null,
    finish: (mounted) =>
      fireEvent.compositionEnd(mounted.imeInput, { data: "cat" }),
    expected: (edge) => {
      if (
        edge === "notEditable" ||
        edge === "handoff" ||
        edge === "firstSample" ||
        edge === "modeBecomesMirrored" ||
        // The order rows are about a field's old answer, which a word has no part in.
        edge === "pressThenSample" ||
        edge === "answerThenPress"
      )
        return null;
      if (edge === "dialog" || edge === "streamLost" || edge === "newArm")
        return { frames: [WORD_UPDATE], told: 1 };
      // The word names its own target, which only the host's withdrawal ends.
      if (
        edge === "blur" ||
        edge === "accessNavigation" ||
        edge === "accessNone" ||
        edge === "withdrawn"
      )
        return { frames: [WORD_UPDATE, "word cancel"], told: 1 };
      return { frames: [WORD_UPDATE, "word commit cat"], told: 0 };
    },
  },
  {
    name: "desktop word erased to nothing",
    identity: "identified",
    focusedByTap: false,
    tellsAtEdge: () => false,
    build: () => {
      const mounted = wordSent();
      composeTo(mounted, "");
      mounted.controller.noteTextField(field({ sampleSeq: 1 }));
      mounted.controller.noteNavState(FIRST_URL, false);
      return mounted;
    },
    type: () => undefined,
    openEmptyWord: null,
    finish: (mounted) =>
      fireEvent.compositionEnd(mounted.imeInput, { data: "" }),
    expected: (edge) => {
      if (
        edge === "notEditable" ||
        edge === "handoff" ||
        edge === "firstSample" ||
        edge === "modeBecomesMirrored" ||
        // The order rows are about a field's old answer, which a word has no part in.
        edge === "pressThenSample" ||
        edge === "answerThenPress"
      )
        return null;
      const sent = [WORD_UPDATE, "word update "];
      if (edge === "dialog" || edge === "streamLost" || edge === "newArm")
        return { frames: sent, told: 0 };
      return { frames: [...sent, "word cancel"], told: 0 };
    },
  },
];

const FIRST_MIRRORED = field({
  text: "a",
  selectionStart: 1,
  selectionEnd: 1,
  sampleSeq: 6,
});

/** The keyboard closes and a settled tap on an editable field focuses it again. */
function refocusViaTap(mounted: MountedController): void {
  const { controller, sent } = mounted;
  const report = (settledTapId: number | null): void =>
    controller.noteTextFocus({
      kind: "textFocus",
      hasBinaryPayload: false,
      armEpoch: null,
      documentRevision: 1,
      settledTapId,
      editable: true,
    });
  report(null);
  controller.setVisible(true);
  fireTap(mounted.overlay, { clientX: 200, clientY: 300 });
  const up = sent.findLast(
    (frame) => frame.kind === "pointer" && frame.type === "up",
  );
  if (up?.kind !== "pointer" || up.focusTapId === undefined)
    throw new Error("the release carried no focus tap id");
  report(up.focusTapId);
}

/** A tap reaching the page, with the next field's sample after it when `sampled`. */
function tapReachesPage(mounted: MountedController, sampled: boolean): void {
  mounted.controller.setVisible(true);
  fireTap(mounted.overlay, { clientX: 200, clientY: 300 });
  if (sampled) mounted.controller.noteTextField(OTHER_FIELD);
}

const EDGE_ACTIONS: Record<EdgeName, (mounted: MountedController) => void> = {
  dialog: ({ controller }) => {
    controller.setActiveDialog(pageDialog(1));
    controller.setActiveDialog(null);
  },
  blur: ({ imeInput }) => {
    fireEvent.blur(imeInput);
  },
  notEditable: ({ controller }) => {
    for (const editable of [true, false])
      controller.noteTextFocus({
        kind: "textFocus",
        hasBinaryPayload: false,
        armEpoch: null,
        documentRevision: 1,
        settledTapId: null,
        editable,
      });
  },
  handoff: ({ controller }) => controller.noteTextFocusReady(true),
  fieldChange: ({ controller }) => controller.noteTextField(OTHER_FIELD),
  accessNavigation: ({ controller }) => {
    controller.setInputAccess("navigation");
    controller.setInputAccess("all");
  },
  accessNone: ({ controller }) => {
    controller.setInputAccess("none");
    controller.setInputAccess("all");
  },
  urlChange: ({ controller }) =>
    controller.noteNavState("https://second.test/", false),
  streamLost: ({ controller }) => {
    controller.noteStreamLost(true);
    controller.noteStreamOpened(true);
    controller.noteArmed(2);
  },
  newArm: ({ controller }) => controller.noteArmDisplaced(),
  firstSample: ({ controller }) => controller.noteTextField(FIRST_MIRRORED),
  modeBecomesMirrored: ({ controller }) =>
    controller.noteTextField({ ...KEYS_FIELD, mode: "mirrored", sampleSeq: 4 }),
  readerCycle: ({ controller }) => {
    controller.noteTextFieldReady(false);
    controller.noteTextFieldReady(true);
    controller.noteTextField(FIRST_MIRRORED);
  },
  withdrawn: (mounted) => advertise(mounted, "editable-other"),
  press: (mounted) => tapReachesPage(mounted, false),
  pressThenSample: (mounted) => tapReachesPage(mounted, true),
  answerThenPress: (mounted) => tapReachesPage(mounted, true),
};

function runEdge(mounted: MountedController, edge: EdgeName): void {
  EDGE_ACTIONS[edge](mounted);
}

describe("every edge retires the typing a place holds", () => {
  for (const place of EDGE_PLACES) {
    for (const edge of EDGE_NAMES) {
      const expected = place.expected(edge);
      if (expected === null) continue;
      const columns =
        place.openEmptyWord === null ? ["no word"] : ["no word", "empty word"];
      for (const column of columns) {
        it(`${place.name} [${place.identity}] · ${edge} · ${column}`, () => {
          const mounted = place.build();
          if (edge === "notEditable") {
            mounted.controller.noteTextFocusReady(true);
            if (place.focusedByTap) refocusViaTap(mounted);
          }
          place.type(mounted);
          if (column === "empty word") place.openEmptyWord?.(mounted);
          if (edge === "answerThenPress") place.finish(mounted);
          runEdge(mounted, edge);
          const toldAtEdge = timesTold(mounted.fieldConflicts);
          if (edge !== "answerThenPress") place.finish(mounted);
          if (place.tellsAtEdge(edge)) expect(toldAtEdge).toBe(expected.told);
          expect(traceOf(mounted)).toEqual(expected);
        });
      }
    }
  }
});

describe("the keyboard closing, the text-focus handoff and a key at a non-edge", () => {
  const BACKSPACE_FRAMES = ["key rawKeyDown Backspace", "key keyUp Backspace"];

  /** The keyboard closes and the page reports its field editable again. */
  function keyboardClosesAndReopens(mounted: MountedController): void {
    const { controller } = mounted;
    controller.noteTextFocusReady(true);
    for (const editable of [false, true])
      controller.noteTextFocus({
        kind: "textFocus",
        hasBinaryPayload: false,
        armEpoch: null,
        documentRevision: 1,
        settledTapId: null,
        editable,
      });
  }

  it.each(["no word", "empty word"] as const)(
    "a Backspace held behind a read is retired when the keyboard closes and the field reopens, %s",
    (column) => {
      const mounted = afterXPending();
      tap(mounted, "Backspace", "Backspace");
      if (column === "empty word") openMirroredWord(mounted);
      keyboardClosesAndReopens(mounted);
      mounted.controller.noteTextField(X_LANDED);

      expect(traceOf(mounted)).toEqual({ frames: READ_OF_X, told: 1 });
    },
  );

  it.each(["no word", "empty word"] as const)(
    "text queued for the grant is retired by the text-focus handoff, %s",
    (column) => {
      coarsePointer();
      const mounted = unarmedDesktop();
      typeIme(mounted, "q", "q");
      if (column === "empty word") openDesktopWord(mounted);
      mounted.controller.noteTextFocusReady(true);
      mounted.controller.noteArmed(1);

      expect(traceOf(mounted)).toEqual({ frames: [], told: 1 });
    },
  );

  it("a waiting printable key is dropped and told when the key input blurs before its release", () => {
    const mounted = armedDesktop();
    press(mounted, "k", "KeyK", true);
    fireEvent.blur(mounted.imeInput);
    press(mounted, "k", "KeyK", false);

    expect(traceOf(mounted)).toEqual({ frames: [], told: 1 });
  });

  describe("a key typed again with no input event over a read", () => {
    function pressWithoutInput(mounted: MountedController): void {
      press(mounted, "k", "KeyK", true);
      press(mounted, "k", "KeyK", false);
    }

    function typedK(mounted: MountedController): void {
      physical(mounted, { key: "k", code: "KeyK", value: "axk", caret: 3 });
    }

    const EDGES = [
      {
        name: "navigation then restored",
        run: (mounted: MountedController) => {
          mounted.controller.setInputAccess("navigation");
          mounted.controller.noteTextField(X_LANDED);
          mounted.controller.setInputAccess("all");
        },
      },
      {
        name: "a dialog that opens and settles",
        run: (mounted: MountedController) => {
          mounted.controller.setActiveDialog(pageDialog(1));
          mounted.controller.setActiveDialog(null);
          mounted.controller.noteTextField(X_LANDED);
        },
      },
    ] as const;

    it.each(EDGES)(
      "sends the typed k as one edit, no raw k, and tells once: $name",
      ({ run }) => {
        const mounted = afterXPending();
        typedK(mounted);
        pressWithoutInput(mounted);
        run(mounted);

        expect(traceOf(mounted)).toEqual({
          frames: [...READ_OF_X, "edit k"],
          told: 1,
        });
      },
    );

    it.each(EDGES)(
      "does the same when the press with no input event comes first: $name",
      ({ run }) => {
        const mounted = afterXPending();
        pressWithoutInput(mounted);
        typedK(mounted);
        run(mounted);

        expect(traceOf(mounted)).toEqual({
          frames: [...READ_OF_X, "edit k"],
          told: 1,
        });
      },
    );
  });

  describe("a waiting printable key at an input that is not an edge", () => {
    function waitingKey(): MountedController {
      const mounted = keysPhone();
      mounted.controller.setVisible(true);
      press(mounted, "k", "KeyK", true);
      return mounted;
    }

    const CASES = [
      {
        name: "a tap reaching the page",
        act: (mounted: MountedController) =>
          fireTap(mounted.overlay, { clientX: 200, clientY: 300 }),
      },
      {
        name: "a reload",
        act: (mounted: MountedController) =>
          mounted.controller.requestNav({ kind: "reload" }),
      },
      {
        name: "a paste",
        act: (mounted: MountedController) =>
          fireEvent(mounted.imeInput, pasteOf("q")),
      },
    ] as const;

    it.each(CASES)("sends no key and tells once for $name", ({ act }) => {
      const mounted = waitingKey();
      act(mounted);
      press(mounted, "k", "KeyK", false);

      expect(
        typingFrames(mounted.sent.filter((frame) => frame.kind === "keyboard")),
      ).toEqual([]);
      expect(timesTold(mounted.fieldConflicts)).toBe(1);
    });

    it("sends no key and tells once for a press the page never received", () => {
      const mounted = waitingKey();
      mounted.setHostJudgesStalePress(false);
      mounted.setVideoPainting(true);
      const touch = {
        pointerId: 2,
        pointerType: "touch",
        clientX: 200,
        clientY: 300,
        button: 0,
      };
      fireEvent.pointerDown(mounted.overlay, { ...touch, buttons: 1 });
      mounted.controller.setCaptureMode("video");
      mounted.controller.noteViewportEpoch(7);
      fireEvent.pointerUp(mounted.overlay, { ...touch, buttons: 0 });
      press(mounted, "k", "KeyK", false);

      expect(
        typingFrames(mounted.sent.filter((frame) => frame.kind === "keyboard")),
      ).toEqual([]);
      expect(timesTold(mounted.fieldConflicts)).toBe(1);
    });
  });

  it("retires typing held for the grant when access narrows before the first stream opens", () => {
    coarsePointer();
    const mounted = unarmedDesktop();
    mounted.controller.noteStreamLost(false);
    typeForGrant(mounted);
    mounted.controller.setInputAccess("none");
    mounted.controller.noteStreamOpened(true);
    mounted.controller.noteArmed(1);
    mounted.controller.setInputAccess("all");

    expect(traceOf(mounted)).toEqual({ frames: [], told: 1 });
  });

  it("leaves a Backspace held behind a read alone when the window itself loses focus", () => {
    const mounted = afterXPending();
    tap(mounted, "Backspace", "Backspace");
    vi.spyOn(document, "hasFocus").mockReturnValue(false);
    fireEvent.blur(mounted.imeInput);
    mounted.controller.noteTextField(X_LANDED);

    expect(traceOf(mounted)).toEqual({
      frames: [...READ_OF_X, ...BACKSPACE_FRAMES],
      told: 0,
    });
  });
});

describe("typing held for a field whose target changes", () => {
  const FIELD_B = field({
    targetToken: "field-2",
    text: "",
    selectionStart: 0,
    selectionEnd: 0,
    sampleSeq: 3,
  });

  function textEditsOf(mounted: MountedController) {
    return mounted.sent.flatMap((frame) =>
      frame.kind === "textEdit" ? [frame] : [],
    );
  }

  /** Once shown, the notice is never cleared while the word runs on. */
  function noticeStaysOnce(conflicts: readonly boolean[]): void {
    expect(conflicts.slice(conflicts.indexOf(true))).not.toContain(false);
  }

  describe("a held key over video while the page navigates", () => {
    function headlessVideoPhone(): MountedController {
      const mounted = mirroredPhone();
      mounted.setVideoPainting(true);
      mounted.controller.setCaptureMode("video");
      mounted.controller.noteViewportEpoch(1);
      mounted.controller.noteNavState(FIRST_URL, false);
      physical(mounted, { key: "x", code: "KeyX", value: "ax", caret: 2 });
      return mounted;
    }

    it("keeps a key typed behind a read as the field's own edit, with no cast sequence on any key", () => {
      const mounted = headlessVideoPhone();
      physical(mounted, { key: "k", code: "KeyK", value: "axk", caret: 3 });
      mounted.controller.noteNavState("https://new.test/", true);
      mounted.controller.noteTextField(X_LANDED);

      expect(traceOf(mounted)).toEqual({
        frames: [...READ_OF_X, "edit k"],
        told: 0,
      });
      expect(textEditsOf(mounted)).toMatchObject([
        { text: "k", documentToken: "document-1", targetToken: "field-1" },
      ]);
      expect(
        mounted.sent.filter(
          (frame) => frame.kind === "keyboard" && "castSequence" in frame,
        ),
      ).toEqual([]);
    });

    it("retires a Backspace held behind a read, and tells", () => {
      const mounted = headlessVideoPhone();
      tap(mounted, "Backspace", "Backspace");
      mounted.controller.noteNavState("https://new.test/", true);
      mounted.controller.noteTextField(X_LANDED);

      expect(traceOf(mounted)).toEqual({ frames: READ_OF_X, told: 1 });
    });
  });

  describe("a keys-mode word that a mirrored field of another token meets", () => {
    function composingInKeysField(text: string): MountedController {
      const mounted = keysPhone();
      fireEvent.compositionStart(mounted.imeInput);
      if (text !== "") wordUpdate(mounted, text);
      return mounted;
    }

    it("refuses the rest of the word, tells once, and keeps the notice through the refused update", () => {
      const mounted = composingInKeysField("か");
      mounted.controller.noteTextField(FIELD_B);
      wordUpdate(mounted, "漢");
      fireEvent.compositionEnd(mounted.imeInput, { data: "漢" });

      expect(textEditsOf(mounted)).toEqual([]);
      expect(timesTold(mounted.fieldConflicts)).toBe(1);
      noticeStaysOnce(mounted.fieldConflicts);
    });

    it("does the same when the page loaded a new document first", () => {
      const mounted = composingInKeysField("か");
      mounted.controller.noteNavState(FIRST_URL, false);
      mounted.controller.noteNavState("https://new.test/", true);
      mounted.controller.noteTextField(FIELD_B);
      wordUpdate(mounted, "漢");
      fireEvent.compositionEnd(mounted.imeInput, { data: "漢" });

      expect(textEditsOf(mounted)).toEqual([]);
      expect(timesTold(mounted.fieldConflicts)).toBe(1);
      noticeStaysOnce(mounted.fieldConflicts);
    });

    it("tells nothing for a word with no text", () => {
      const mounted = composingInKeysField("");
      mounted.controller.noteTextField(FIELD_B);
      fireEvent.compositionEnd(mounted.imeInput, { data: "" });

      expect(textEditsOf(mounted)).toEqual([]);
      expect(timesTold(mounted.fieldConflicts)).toBe(0);
    });

    it("types a fresh word in the new field normally, with its tokens", () => {
      const mounted = composingInKeysField("か");
      mounted.controller.noteTextField(FIELD_B);
      wordUpdate(mounted, "漢");
      fireEvent.compositionEnd(mounted.imeInput, { data: "漢" });
      const refused = textEditsOf(mounted).length;

      mounted.imeInput.value = "";
      fireEvent.compositionStart(mounted.imeInput);
      wordUpdate(mounted, "字");
      fireEvent.compositionEnd(mounted.imeInput, { data: "字" });

      const typed = textEditsOf(mounted).slice(refused);
      expect(typed).toMatchObject(
        typed.map(() => ({
          documentToken: "document-1",
          targetToken: "field-2",
        })),
      );
      expect(typed.at(-1)).toMatchObject({ text: "字", composing: false });
    });
  });

  describe("a word begun before the field's first sample", () => {
    const FIRST_SAMPLE = field({
      text: "",
      selectionStart: 0,
      selectionEnd: 0,
      sampleSeq: 2,
    });

    const REFUSALS = [
      {
        name: "navigation-only access",
        enter: (mounted: MountedController) =>
          mounted.controller.setInputAccess("navigation"),
        leave: (mounted: MountedController) =>
          mounted.controller.setInputAccess("all"),
      },
      {
        name: "a page dialog",
        enter: (mounted: MountedController) =>
          mounted.controller.setActiveDialog(pageDialog(1)),
        leave: (mounted: MountedController) =>
          mounted.controller.setActiveDialog(null),
      },
    ] as const;

    it.each(REFUSALS)(
      "is not taken once the sample arrives and the page takes text again, under $name",
      ({ enter, leave }) => {
        const mounted = unclassifiedPhone();
        enter(mounted);
        fireEvent.compositionStart(mounted.imeInput);
        wordUpdate(mounted, "か");
        mounted.controller.noteTextField(FIRST_SAMPLE);
        leave(mounted);
        wordUpdate(mounted, "漢");
        fireEvent.compositionEnd(mounted.imeInput, { data: "漢" });

        expect(traceOf(mounted)).toEqual({ frames: [], told: 1 });
      },
    );

    it.each(REFUSALS)(
      "is not taken when it ends with its text and no further update, under $name",
      ({ enter, leave }) => {
        const mounted = unclassifiedPhone();
        enter(mounted);
        fireEvent.compositionStart(mounted.imeInput);
        wordUpdate(mounted, "か");
        mounted.controller.noteTextField(FIRST_SAMPLE);
        leave(mounted);
        fireEvent.compositionEnd(mounted.imeInput, { data: "か" });

        expect(traceOf(mounted)).toEqual({ frames: [], told: 1 });
      },
    );
  });

  describe("a word begun while the reader is not ready", () => {
    it.each([
      ["with text", "か", 1],
      ["empty", "", 0],
    ] as const)(
      "is not taken once the reader is ready and a sample arrives, %s",
      (_name, started, told) => {
        const mounted = keysPhone();
        mounted.controller.noteTextFieldReady(false);
        fireEvent.compositionStart(mounted.imeInput);
        if (started !== "") wordUpdate(mounted, started);
        mounted.controller.noteTextFieldReady(true);
        mounted.controller.noteTextField(FIELD_B);
        if (started !== "") wordUpdate(mounted, "漢");
        fireEvent.compositionEnd(mounted.imeInput, {
          data: started === "" ? "" : "漢",
        });

        expect(textEditsOf(mounted)).toEqual([]);
        expect(timesTold(mounted.fieldConflicts)).toBe(told);
      },
    );
  });
});

const TAP = { clientX: 200, clientY: 300 } as const;
const SECOND_TAP = { clientX: 600, clientY: 300 } as const;

type PressAt = (
  mounted: MountedController,
  point: { readonly clientX: number; readonly clientY: number },
) => void;

interface PressKind {
  readonly name: string;
  /** A phone with mirrored A at `a|`, ready for the press. */
  readonly phone: () => MountedController;
  readonly press: PressAt;
  /** A tap of the kind's own device, made once the host is quiet. */
  readonly tap: PressAt;
  /** Whether the person's input can move the page's focus: false for a drag or a cancel. */
  readonly movesFocus: boolean;
  /** Whether the kind's contacts are native touch frames. */
  readonly native: boolean;
  /** Whether a same-document URL update drops a press still held in the grant queue. */
  readonly dropsOnUrlUpdate: boolean;
}

function nativeTouchPhone(): MountedController {
  coarsePointer();
  const mounted = mountController({
    readHostIsMac: () => null,
    readNativeTouch: () => true,
  });
  mounted.controller.noteTextFieldReady(true);
  mounted.imeInput.focus();
  armViaGesture(mounted, 1);
  mounted.controller.notePresentedFrame(presentedAt(1));
  mounted.controller.noteTextField(
    field({ text: "a", selectionStart: 1, selectionEnd: 1, sampleSeq: 1 }),
  );
  return mounted;
}

function nativeContact(point: Parameters<PressAt>[1]) {
  return {
    pointerId: 9,
    pointerType: "touch",
    isPrimary: true,
    ...point,
    button: 0,
  } as const;
}

const nativeTap: PressAt = (mounted, point) => {
  const touch = nativeContact(point);
  fireEvent.pointerDown(mounted.overlay, { ...touch, buttons: 1 });
  fireEvent.pointerUp(mounted.overlay, { ...touch, buttons: 0 });
};

/** A native contact that travels past the tap slop and lifts. */
const nativeDrag: PressAt = (mounted, point) => {
  const touch = nativeContact(point);
  const far = { clientX: point.clientX + 40, clientY: point.clientY };
  fireEvent.pointerDown(mounted.overlay, { ...touch, buttons: 1 });
  fireEvent.pointerMove(mounted.overlay, { ...touch, ...far, buttons: 1 });
  fireEvent.pointerUp(mounted.overlay, { ...touch, ...far, buttons: 0 });
};

/** A native contact the platform cancels. */
const nativeCancel: PressAt = (mounted, point) => {
  const touch = nativeContact(point);
  fireEvent.pointerDown(mounted.overlay, { ...touch, buttons: 1 });
  fireEvent.pointerCancel(mounted.overlay, touch);
};

const PRESS_KINDS: readonly PressKind[] = [
  {
    name: "a translated tap",
    phone: () => {
      const mounted = mirroredPhone();
      mounted.controller.setVisible(true);
      return mounted;
    },
    press: (mounted, point) => fireTap(mounted.overlay, point),
    tap: (mounted, point) => fireTap(mounted.overlay, point),
    movesFocus: true,
    native: false,
    dropsOnUrlUpdate: false,
  },
  {
    name: "a native touch start",
    phone: () => {
      const mounted = nativeTouchPhone();
      mounted.controller.setVisible(true);
      return mounted;
    },
    press: nativeTap,
    tap: nativeTap,
    movesFocus: true,
    native: true,
    dropsOnUrlUpdate: true,
  },
  {
    name: "a settled focus tap",
    phone: () => {
      const mounted = mirroredPhone();
      mounted.controller.noteTextFocusReady(true);
      refocusViaTap(mounted);
      return mounted;
    },
    press: (mounted, point) => fireTap(mounted.overlay, point),
    tap: (mounted, point) => fireTap(mounted.overlay, point),
    movesFocus: true,
    native: false,
    dropsOnUrlUpdate: false,
  },
];

/** Native contacts that cannot act as a tap, held and dropped like a press but losing nothing. */
const [, NATIVE_TAP_KIND] = PRESS_KINDS;
const INERT_NATIVE_KINDS: readonly PressKind[] = [
  {
    ...NATIVE_TAP_KIND,
    name: "a native drag",
    press: nativeDrag,
    movesFocus: false,
  },
  {
    ...NATIVE_TAP_KIND,
    name: "a native cancel",
    press: nativeCancel,
    movesFocus: false,
  },
];

describe("the press waits behind what was typed before it", () => {
  const K_FRAMES = [
    "key rawKeyDown KeyK",
    "key char KeyK",
    "read",
    "key keyUp KeyK",
  ];

  /** The last frame of `kind`: a settled focus tap's own opening tap comes earlier. */
  function indexOfKind(
    sent: MountedController["sent"],
    kind: "textRead" | "pointer" | "textEdit",
  ): number {
    return sent.findLastIndex((frame) => frame.kind === kind);
  }

  describe.each(PRESS_KINDS)("$name", ({ phone, press: pressAt }) => {
    it("sends a key typed behind a read as its own key and read, ahead of the press", () => {
      const mounted = phone();
      physical(mounted, { key: "x", code: "KeyX", value: "ax", caret: 2 });
      physical(mounted, { key: "k", code: "KeyK", value: "axk", caret: 3 });
      pressAt(mounted, TAP);
      mounted.controller.noteTextField(X_LANDED);
      mounted.controller.noteTextField(OTHER_FIELD);

      expect(traceOf(mounted)).toEqual({
        frames: [...READ_OF_X, ...K_FRAMES],
        told: 0,
      });
      const { sent } = mounted;
      expect(indexOfKind(sent, "textRead")).toBeLessThan(
        indexOfKind(sent, "pointer"),
      );
      expect(indexOfKind(sent, "textEdit")).toBe(-1);
    });

    it("sends a Backspace typed behind a read after the read's answer, ahead of the press, and tells nothing", () => {
      const mounted = phone();
      physical(mounted, { key: "x", code: "KeyX", value: "ax", caret: 2 });
      tap(mounted, "Backspace", "Backspace");
      pressAt(mounted, TAP);
      expect(timesTold(mounted.fieldConflicts)).toBe(0);
      mounted.controller.noteTextField(X_LANDED);
      mounted.controller.noteTextField(OTHER_FIELD);

      expect(traceOf(mounted)).toEqual({
        frames: [
          ...READ_OF_X,
          "key rawKeyDown Backspace",
          "key keyUp Backspace",
        ],
        told: 0,
      });
    });
  });

  it("sends what is typed after the press as text behind it, never as a read or an edit for the field before", () => {
    const mounted = mirroredPhone();
    mounted.controller.setVisible(true);
    physical(mounted, { key: "x", code: "KeyX", value: "ax", caret: 2 });
    physical(mounted, { key: "k", code: "KeyK", value: "axk", caret: 3 });
    fireTap(mounted.overlay, TAP);
    physical(mounted, { key: "m", code: "KeyM", value: "axkm", caret: 4 });
    mounted.controller.noteTextField(X_LANDED);

    expect(traceOf(mounted)).toEqual({
      frames: [...READ_OF_X, ...K_FRAMES, "text m"],
      told: 0,
    });
    const { sent } = mounted;
    expect(indexOfKind(sent, "textRead")).toBeLessThan(
      indexOfKind(sent, "pointer"),
    );
    expect(indexOfKind(sent, "pointer")).toBeLessThan(
      sent.findIndex((frame) => frame.kind === "insertText"),
    );
  });

  it("still sends the release of a key whose down was sent before the read", () => {
    const mounted = mirroredPhone();
    mounted.controller.setVisible(true);
    press(mounted, "Shift", "ShiftLeft", true);
    physical(mounted, { key: "x", code: "KeyX", value: "ax", caret: 2 });
    press(mounted, "Shift", "ShiftLeft", false);
    fireTap(mounted.overlay, TAP);
    mounted.controller.noteTextField(X_LANDED);

    const shift = typingFrames(mounted.sent).filter((mark) =>
      mark.includes("ShiftLeft"),
    );
    expect(shift).toEqual(["key rawKeyDown ShiftLeft", "key keyUp ShiftLeft"]);
  });
});

/**
 * Every order in which `events` can happen when each `[earlier, later]` pair
 * in `before` holds and `allowed` accepts the whole order. Plain recursion over
 * the events not yet placed whose predecessors all are.
 */
function validOrders<E extends string>(
  events: readonly E[],
  before: ReadonlyArray<readonly [E, E]>,
  allowed: (order: readonly E[]) => boolean,
): E[][] {
  const orders: E[][] = [];
  const place = (placed: readonly E[], remaining: readonly E[]): void => {
    if (remaining.length === 0) {
      if (allowed(placed)) orders.push([...placed]);
      return;
    }
    for (const event of remaining) {
      const ready = before.every(
        ([earlier, later]) => later !== event || placed.includes(earlier),
      );
      if (!ready) continue;
      place(
        [...placed, event],
        remaining.filter((other) => other !== event),
      );
    }
  };
  place([], events);
  return orders;
}

/** One `it.each` row per order, named by the order itself. */
function orderRows<E extends string>(
  orders: readonly E[][],
): Array<{ readonly name: string; readonly order: readonly E[] }> {
  return orders.map((order) => ({ name: order.join(" → "), order }));
}

type ScheduleEvent =
  | "letter"
  | "nontext"
  | "backspace"
  | "pressB"
  | "pressC"
  | "answer"
  | "sampleA"
  | "sampleB"
  | "grant"
  | "reconnect";

/** Events only the named schedules use. */
type NamedEvent =
  | ScheduleEvent
  | "imeLetter"
  | "letterM"
  | "arrowLeft"
  | "accessNone"
  | "accessAll"
  | "letterX"
  | "imeLetterX"
  | "streamLoss"
  | "streamOpen"
  | "urlUpdate";

type PressInput = "pressB" | "pressC";
type PersonInput = "letter" | "nontext" | "backspace" | PressInput;

const SCHEDULE_EVENTS: readonly ScheduleEvent[] = [
  "letter",
  "nontext",
  "backspace",
  "pressB",
  "pressC",
  "answer",
  "sampleA",
  "sampleB",
  "grant",
  "reconnect",
];

const SCHEDULE_BEFORE: ReadonlyArray<readonly [ScheduleEvent, ScheduleEvent]> =
  [
    ["letter", "answer"],
    ["reconnect", "grant"],
    ["pressB", "pressC"],
  ];

function isPress(input: PersonInput | null): input is PressInput {
  return input === "pressB" || input === "pressC";
}

/** Whether an event is something the person did, not something the page did. */
function personInputOf(event: NamedEvent): PersonInput | null {
  if (
    event === "letter" ||
    event === "imeLetter" ||
    event === "letterM" ||
    event === "letterX" ||
    event === "imeLetterX"
  )
    return "letter";
  if (event === "nontext" || event === "arrowLeft") return "nontext";
  if (event === "backspace") return "backspace";
  if (event === "pressB" || event === "pressC") return event;
  return null;
}

/** The character each letter event types, so a frame can be traced to its letter. */
const LETTER_CHARACTER: Partial<Record<NamedEvent, string>> = {
  letter: "k",
  imeLetter: "k",
  letterM: "m",
  letterX: "x",
  imeLetterX: "x",
};

/** Whether a frame carries `character`: a key with its code, or text with it. */
function carriesCharacter(
  frame: BrowserScreencastClientFrame,
  character: string,
): boolean {
  if (frame.kind === "keyboard")
    return frame.code === `Key${character.toUpperCase()}`;
  if (frame.kind === "insertText" || frame.kind === "textEdit")
    return frame.text.includes(character);
  return false;
}

/** What a letter or Backspace is known by on the wire. */
type TypedIdentity =
  | { readonly kind: "character"; readonly character: string }
  | { readonly kind: "backspace" };

function codeOfTyped(typed: TypedIdentity): string {
  return typed.kind === "backspace"
    ? "Backspace"
    : `Key${typed.character.toUpperCase()}`;
}

/** Whether a frame is an edit of field A that carries what `typed` stands for. */
function editsFieldAWith(
  frame: BrowserScreencastClientFrame,
  typed: TypedIdentity,
): boolean {
  if (frame.kind !== "textEdit" || frame.targetToken !== "field-1")
    return false;
  return typed.kind === "backspace"
    ? frame.text === "" && frame.deleteBefore > 0
    : frame.text.includes(typed.character);
}

/** Whether the read at `index` was sent inside the unit of the key with `code`. */
function readBelongsToKey(
  wire: readonly BrowserScreencastClientFrame[],
  index: number,
  code: string,
): boolean {
  const key = wire
    .slice(0, index)
    .findLast((frame) => frame.kind === "keyboard");
  return key !== undefined && key.code === code && key.type !== "keyUp";
}

/** A physical letter typed against what the proxy now holds. */
function typeLetter(
  mounted: MountedController,
  key: string,
  code: string,
): void {
  const value = `${mounted.imeInput.value}${key}`;
  physical(mounted, { key, code, value, caret: value.length });
}

function loseStream(mounted: MountedController): void {
  mounted.controller.noteStreamLost(true);
  mounted.controller.retirePresentedFrame();
}

function presentFrame(mounted: MountedController, sequence: number): void {
  const run = mounted.controller.noteFrameArrived(sequence, FRAME_METADATA);
  mounted.controller.notePresentedFrame({ sequence, run });
}

/** The stream is redialled and paints; returns the arm that resumes the field. */
function reopenStream(mounted: MountedController): ScreencastArmRequest | null {
  const resume = mounted.controller.noteStreamOpened(true);
  presentFrame(mounted, 2);
  return resume;
}

/**
 * How the host answers the arm that resumes the field after a reconnect.
 * `honoured` and `declined` both grant it, the second with A's first sample
 * carrying a refusal; `revoked` is another viewer holding the tab; `silent`
 * grants it and never samples.
 */
type HostAnswer = "honoured" | "declined" | "revoked" | "silent";
type Holder = "this viewer" | "another viewer";

/**
 * The host as the schedule sees it: who holds the tab, the arms it has
 * answered, and the samples it owes the holder. Samples reach this viewer only
 * while it holds the tab; a press that carries a contender's epoch takes it.
 */
interface ScheduleWorld {
  readonly mounted: MountedController;
  readonly press: PressKind["press"];
  readonly answer: HostAnswer;
  /** How many frames the phone had sent before the schedule began. */
  readonly baseline: number;
  readonly armsAnswered: Set<number>;
  readonly contenders: Set<number>;
  /** The next sample number, so every sample is newer than the last. */
  nextSample: number;
  holder: Holder;
  resumeEpoch: number | null;
  resumeAnswered: boolean;
  firstSampleOwed: boolean;
  readsAnswered: number;
  /** How many sent `textEdit` frames the host has answered. */
  editsAnswered: number;
  /** What the host holds in each field it has sampled. */
  readonly fieldText: Map<string, string>;
  boundarySampled: boolean;
  /** Whether the host has sent the sample of the field a press at C focused. */
  secondBoundarySampled: boolean;
  /** Input access is `none` until it returns. */
  accessNone: boolean;
  /** How many same-document URL updates the page has made. */
  urlUpdates: number;
  readonly kind: PressKind;
  /** The presses the person made, in order. */
  readonly pressesMade: PressInput[];
  /** Indexes into `pressesMade` of presses dropped when their claim ended. */
  readonly pressesLost: Set<number>;
  /** Indexes into `pressesMade` of contacts that could not tap, dropped unsent with no loss. */
  readonly pressesDropped: Set<number>;
  /**
   * How many presses the person had made when a claim end dropped one that
   * had not reached the page: text typed until the next press is made is dropped.
   */
  textBlockedAt: number | null;
}

function newWorld(kind: PressKind, answer: HostAnswer): ScheduleWorld {
  const mounted = kind.phone();
  return {
    mounted,
    press: kind.press,
    answer,
    baseline: mounted.sent.length,
    armsAnswered: new Set(),
    contenders: new Set(),
    nextSample: 10,
    holder: "this viewer",
    resumeEpoch: null,
    resumeAnswered: false,
    firstSampleOwed: false,
    readsAnswered: 0,
    editsAnswered: 0,
    fieldText: new Map(),
    boundarySampled: false,
    secondBoundarySampled: false,
    accessNone: false,
    urlUpdates: 0,
    kind,
    pressesMade: [],
    pressesLost: new Set(),
    pressesDropped: new Set(),
    textBlockedAt: null,
  };
}

/** The frames the phone sent since the schedule began. */
function wireOf(world: ScheduleWorld): BrowserScreencastClientFrame[] {
  return world.mounted.sent.slice(world.baseline);
}

function samplesFor(world: ScheduleWorld, overrides: Partial<TextField>) {
  const sampleSeq = world.nextSample;
  world.nextSample += 1;
  return field({ ...overrides, sampleSeq });
}

/** The made presses not dropped, earliest first. */
function livePresses(world: ScheduleWorld): number[] {
  return world.pressesMade
    .map((_, index) => index)
    .filter(
      (index) =>
        !world.pressesLost.has(index) && !world.pressesDropped.has(index),
    );
}

/** The made presses not yet sent and not dropped, earliest first. */
function unsentPresses(world: ScheduleWorld): number[] {
  return livePresses(world).slice(pressesSentOf(world));
}

/**
 * A claim ended: what was held for it is dropped. A press is lost and closes
 * typing; a contact that could not tap leaves nothing behind.
 */
function endClaim(world: ScheduleWorld): void {
  const unsent = unsentPresses(world);
  if (world.kind.movesFocus) {
    if (unsent.length > 0) world.textBlockedAt = world.pressesMade.length;
    for (const index of unsent) world.pressesLost.add(index);
  } else {
    for (const index of unsent) world.pressesDropped.add(index);
  }
}

/** Whether text typed now is dropped: a press that never reached the page was discarded. */
function textBlocked(world: ScheduleWorld): boolean {
  return (
    world.textBlockedAt !== null &&
    world.pressesMade.length === world.textBlockedAt
  );
}

function holdsTab(world: ScheduleWorld): boolean {
  return world.holder === "this viewer";
}

/** A sample reaches the viewer only while it holds the tab. */
function deliverSample(world: ScheduleWorld, sample: TextField): void {
  if (!holdsTab(world)) return;
  world.fieldText.set(sample.targetToken ?? "", sample.text);
  world.mounted.controller.noteTextField(sample);
}

/** The page's answer to a sent edit: its field after the edit, named by the edit's number. */
function answerNextEdit(world: ScheduleWorld): boolean {
  const edits = wireOf(world).flatMap((frame) =>
    frame.kind === "textEdit" ? [frame] : [],
  );
  if (!holdsTab(world) || world.editsAnswered >= edits.length) return false;
  const edit = edits[world.editsAnswered];
  world.editsAnswered += 1;
  const before =
    world.fieldText.get(edit.targetToken) ?? BASE_TEXT[edit.targetToken];
  const text = `${before.slice(0, before.length - edit.deleteBefore)}${edit.text}`;
  deliverSample(
    world,
    samplesFor(world, {
      targetToken: edit.targetToken,
      text,
      selectionStart: text.length,
      selectionEnd: text.length,
      appliedSeq: edit.editSeq,
    }),
  );
  return true;
}

function textReadsOf(world: ScheduleWorld) {
  return wireOf(world).flatMap((frame) =>
    frame.kind === "textRead" ? [frame] : [],
  );
}

const BASE_TEXT: Readonly<Record<string, string>> = {
  "field-1": "a",
  "field-2": "z",
  "field-3": "y",
};

/** The text a field holds once every key sent before `read` has landed in it. */
function textAfterKeys(
  world: ScheduleWorld,
  read: { readonly targetToken: string },
): string {
  const base = BASE_TEXT[read.targetToken] ?? "";
  const typed = wireOf(world).flatMap((frame) =>
    frame.kind === "keyboard" && frame.type === "char"
      ? [frame.code.slice(3).toLowerCase()]
      : [],
  );
  return `${base}${typed.join("")}`;
}

/** The page's answer to the last read it was sent: its field after the edit. */
function deliverAnswer(world: ScheduleWorld): void {
  const reads = textReadsOf(world);
  world.readsAnswered = reads.length;
  const read = reads.at(-1);
  if (read === undefined) return;
  const text = textAfterKeys(world, read);
  deliverSample(
    world,
    samplesFor(world, {
      targetToken: read.targetToken,
      text,
      selectionStart: text.length,
      selectionEnd: text.length,
      appliedSeq: read.editSeq,
    }),
  );
}

/**
 * A's field as the page holds it: its text after every key and edit the phone
 * sent for it, and the number of the last read or edit sent.
 */
function fieldAAsSent(world: ScheduleWorld): {
  readonly text: string;
  readonly appliedSeq: number;
} {
  let text = "a";
  let appliedSeq = 0;
  for (const frame of wireOf(world)) {
    if (frame.kind === "keyboard" && frame.type === "char")
      text += frame.code.slice(3).toLowerCase();
    else if (frame.kind === "textEdit" && frame.targetToken === "field-1") {
      text = `${text.slice(0, text.length - frame.deleteBefore)}${frame.text}`;
      appliedSeq = frame.editSeq;
    } else if (frame.kind === "textRead" && frame.targetToken === "field-1")
      appliedSeq = frame.editSeq;
  }
  return { text, appliedSeq };
}

/** A's first sample after a resume shows what reached the page. */
function deliverFirstSample(world: ScheduleWorld): void {
  const refused = world.firstSampleOwed && world.answer === "declined";
  world.firstSampleOwed = false;
  const { text, appliedSeq } = fieldAAsSent(world);
  world.readsAnswered = textReadsOf(world).length;
  world.editsAnswered = wireOf(world).filter(
    (frame) => frame.kind === "textEdit",
  ).length;
  deliverSample(
    world,
    samplesFor(world, {
      text,
      selectionStart: text.length,
      selectionEnd: text.length,
      appliedSeq,
      refusedSeq: refused ? appliedSeq + 1 : null,
    }),
  );
}

function deliverBoundarySample(world: ScheduleWorld): void {
  if (holdsTab(world)) world.boundarySampled = true;
  deliverSample(
    world,
    samplesFor(world, {
      targetToken: "field-2",
      text: "z",
      selectionStart: 1,
      selectionEnd: 1,
    }),
  );
}

/**
 * The host's answer to the resume arm, the way the session hook applies it:
 * a revocation counts only for an epoch the controller still names.
 */
function answerResume(world: ScheduleWorld): boolean {
  const epoch = world.resumeEpoch;
  if (epoch === null || world.resumeAnswered) return false;
  world.resumeAnswered = true;
  const { controller } = world.mounted;
  if (world.answer === "revoked") {
    if (
      controller.activeArmEpoch() === epoch ||
      controller.desiredArmEpoch() === epoch
    ) {
      endClaim(world);
      controller.noteArmDisplaced();
    }
    return true;
  }
  controller.noteArmed(epoch);
  controller.noteTextFieldReady(true);
  world.firstSampleOwed = world.answer !== "silent";
  return true;
}

/** `armed` for every arm the phone put on the wire and the host has not answered. */
function answerArms(world: ScheduleWorld): boolean {
  let progressed = false;
  for (const frame of wireOf(world)) {
    if (frame.kind !== "arm" || world.armsAnswered.has(frame.armEpoch))
      continue;
    world.armsAnswered.add(frame.armEpoch);
    if (!holdsTab(world)) world.contenders.add(frame.armEpoch);
    world.mounted.controller.noteArmed(frame.armEpoch);
    world.mounted.controller.noteTextFieldReady(true);
    progressed = true;
  }
  return progressed;
}

/** The first input that carries a contender's epoch makes it the holder. */
function takeTab(world: ScheduleWorld): boolean {
  if (holdsTab(world)) return false;
  const taker = wireOf(world).find(
    (frame) =>
      (frame.kind === "pointer" ||
        frame.kind === "keyboard" ||
        frame.kind === "insertText") &&
      world.contenders.has(frame.armEpoch),
  );
  if (taker === undefined) return false;
  world.holder = "this viewer";
  return true;
}

function pressReached(world: ScheduleWorld, press: PressInput): boolean {
  return parseWire(wireOf(world)).units.some(
    (unit) => unit.input === press && unit.focuses,
  );
}

function deliverSecondBoundarySample(world: ScheduleWorld): void {
  if (holdsTab(world)) world.secondBoundarySampled = true;
  deliverSample(
    world,
    samplesFor(world, {
      targetToken: "field-3",
      text: "y",
      selectionStart: 1,
      selectionEnd: 1,
    }),
  );
}

/** The samples the holder is owed: A's first, a read's answer, B's after a press at B. */
function deliverOwed(world: ScheduleWorld): boolean {
  if (!holdsTab(world)) return false;
  if (world.firstSampleOwed) {
    deliverFirstSample(world);
    return true;
  }
  if (textReadsOf(world).length > world.readsAnswered) {
    deliverAnswer(world);
    return true;
  }
  if (answerNextEdit(world)) return true;
  if (!world.secondBoundarySampled && pressReached(world, "pressC")) {
    deliverSecondBoundarySample(world);
    return true;
  }
  if (!world.boundarySampled && pressReached(world, "pressB")) {
    deliverBoundarySample(world);
    return true;
  }
  return false;
}

/** The host answers every arm and sends every sample it owes, until nothing new is produced. */
function settle(world: ScheduleWorld): void {
  for (let round = 0; round < 12; round += 1) {
    const progressed = [
      answerResume(world),
      answerArms(world),
      takeTab(world),
      deliverOwed(world),
    ];
    if (!progressed.some(Boolean)) return;
  }
  throw new Error("the host never went quiet");
}

function dropStream(world: ScheduleWorld): void {
  endClaim(world);
  loseStream(world.mounted);
}

/** The stream redials; another viewer holds the tab when the host's answer is a revocation. */
function reopenStreamStep(world: ScheduleWorld): void {
  const resume = reopenStream(world.mounted);
  world.resumeEpoch = resume === null ? null : resume.armEpoch;
  world.resumeAnswered = false;
  if (world.answer === "revoked") world.holder = "another viewer";
}

const SCHEDULE_ACTIONS: Record<NamedEvent, (world: ScheduleWorld) => void> = {
  letter: ({ mounted }) => typeLetter(mounted, "k", "KeyK"),
  letterM: ({ mounted }) => typeLetter(mounted, "m", "KeyM"),
  letterX: ({ mounted }) => typeLetter(mounted, "x", "KeyX"),
  imeLetterX: ({ mounted }) => {
    typeIme(mounted, `${mounted.imeInput.value}x`, "x");
  },
  streamLoss: dropStream,
  streamOpen: reopenStreamStep,
  urlUpdate: (world) => {
    const { controller } = world.mounted;
    if (world.urlUpdates === 0) controller.noteNavState(SEARCH_URL, false);
    world.urlUpdates += 1;
    // A native touch held in the grant queue leaves with the carry.
    if (world.kind.dropsOnUrlUpdate) endClaim(world);
    controller.noteNavState(
      `${SEARCH_URL}${"x".repeat(world.urlUpdates)}`,
      false,
    );
  },
  imeLetter: ({ mounted }) => {
    const value = `${mounted.imeInput.value}k`;
    typeIme(mounted, value, "k");
  },
  nontext: ({ mounted }) => tap(mounted, "Tab", "Tab"),
  arrowLeft: ({ mounted }) => tap(mounted, "ArrowLeft", "ArrowLeft"),
  backspace: ({ mounted }) => tap(mounted, "Backspace", "Backspace"),
  pressB: ({ mounted, press: pressAt }) => pressAt(mounted, TAP),
  pressC: ({ mounted, press: pressAt }) => pressAt(mounted, SECOND_TAP),
  answer: deliverAnswer,
  sampleA: deliverFirstSample,
  sampleB: deliverBoundarySample,
  grant: (world) => {
    answerResume(world);
  },
  accessNone: (world) => {
    world.accessNone = true;
    world.mounted.controller.setInputAccess("none");
  },
  accessAll: (world) => {
    world.accessNone = false;
    world.mounted.controller.setInputAccess("all");
  },
  reconnect: (world) => {
    dropStream(world);
    reopenStreamStep(world);
  },
};

interface WireUnit {
  readonly input: PersonInput;
  /** The kind plus what makes it that one: a letter's character, a key's code. */
  readonly identity: string;
  /** The wire index of the unit's first and last frame. */
  readonly start: number;
  readonly end: number;
  /** Whether the unit is a press that could tap: a tap, a click, or a one-finger touch that stayed. */
  readonly focuses: boolean;
}

interface ParsedWire {
  readonly units: WireUnit[];
  /** A frame the wire carries twice, or a press, key or touch left open. */
  readonly faults: string[];
}

function inputOfCode(code: string): PersonInput | null {
  if (/^Key[A-Z]$/.test(code)) return "letter";
  if (code === "Backspace") return "backspace";
  if (code === "Tab" || code === "ArrowLeft") return "nontext";
  return null;
}

/** What identifies the key with `code` among the inputs of its kind. */
function identityOfCode(code: string, input: PersonInput): string {
  if (input === "letter") return `letter:${code.slice(3).toLowerCase()}`;
  if (input === "nontext") return `nontext:${code}`;
  return input;
}

/** The identity of the input an event stands for, if it stands for one. */
function identityOfEvent(event: NamedEvent): string | null {
  const character = LETTER_CHARACTER[event];
  if (character !== undefined) return `letter:${character}`;
  if (event === "nontext") return "nontext:Tab";
  if (event === "arrowLeft") return "nontext:ArrowLeft";
  return personInputOf(event);
}

interface WireReading {
  readonly units: WireUnit[];
  readonly faults: string[];
  /** The keys held down, each with how many `char` frames it has sent. */
  readonly keysDown: Map<string, number>;
  /** The last control sequence number seen for each arm epoch. */
  readonly lastSeq: Map<number, number>;
  readonly editSeqs: Set<string>;
  open: {
    readonly input: PressInput;
    readonly start: number;
    /** The fingers of a native touch still down, and every finger it had. */
    fingers: number;
    readonly touchIds: Set<number | null>;
    /** A move, a cancel or a second finger rules the tap out. */
    inert: boolean;
  } | null;
}

/** Control frames count up within one arm: a repeat or a step back is a fault. */
function readSequence(
  reading: WireReading,
  frame: { readonly armEpoch: number; readonly seq: number },
  index: number,
): void {
  const last = reading.lastSeq.get(frame.armEpoch);
  if (last !== undefined && frame.seq <= last)
    reading.faults.push(
      `sequence ${frame.seq} repeated or reversed at ${index}`,
    );
  reading.lastSeq.set(frame.armEpoch, frame.seq);
}

type OpenPress = NonNullable<WireReading["open"]>;

function openPress(
  input: PressInput,
  index: number,
  touchId: number | null,
): OpenPress {
  return {
    input,
    start: index,
    fingers: 1,
    touchIds: new Set([touchId]),
    inert: false,
  };
}

/** The open press ends as one unit; one a move, a cancel or a second finger touched cannot tap. */
function closePress(reading: WireReading, index: number): void {
  const { open } = reading;
  if (open === null) return;
  reading.units.push({
    input: open.input,
    identity: open.input,
    start: open.start,
    end: index,
    focuses: !open.inert,
  });
  reading.open = null;
}

function readTouch(
  reading: WireReading,
  frame: Extract<BrowserScreencastClientFrame, { kind: "pointer" }>,
  index: number,
): void {
  const { open } = reading;
  const touchId = frame.touchId ?? null;
  if (frame.type === "touchStart") {
    if (open === null) {
      reading.open = openPress(inputAt(frame), index, touchId);
    } else if (open.touchIds.has(touchId)) {
      // A finger the press already had is a new contact: the earlier one was
      // retired without a lift, as a lost stream does.
      reading.faults.push(`press opened twice at ${index}`);
      reading.open = openPress(inputAt(frame), index, touchId);
    } else {
      open.touchIds.add(touchId);
      open.fingers += 1;
      open.inert = true;
    }
    return;
  }
  if (open === null) {
    reading.faults.push(`${frame.type} with no touch start at ${index}`);
    return;
  }
  if (frame.type === "touchMove") open.inert = true;
  else if (frame.type === "touchCancel") {
    open.inert = true;
    closePress(reading, index);
  } else if (frame.type === "touchEnd") {
    open.fingers -= 1;
    if (open.fingers === 0) closePress(reading, index);
  }
}

function inputAt(frame: { readonly normalizedX: number }): PressInput {
  return frame.normalizedX < 0.5 ? "pressB" : "pressC";
}

function readPointer(
  reading: WireReading,
  frame: Extract<BrowserScreencastClientFrame, { kind: "pointer" }>,
  index: number,
): void {
  if (frame.type === "down") {
    if (reading.open !== null)
      reading.faults.push(`press opened twice at ${index}`);
    reading.open = openPress(inputAt(frame), index, null);
  } else if (frame.type === "up") {
    if (reading.open === null)
      reading.faults.push(`press released twice at ${index}`);
    closePress(reading, index);
  } else if (frame.type.startsWith("touch")) readTouch(reading, frame, index);
}

function readKey(
  reading: WireReading,
  frame: Extract<BrowserScreencastClientFrame, { kind: "keyboard" }>,
  index: number,
): void {
  const chars = reading.keysDown.get(frame.code);
  if (frame.type === "rawKeyDown") {
    if (chars !== undefined) reading.faults.push(`${frame.code} down twice`);
    reading.keysDown.set(frame.code, 0);
    const input = inputOfCode(frame.code);
    if (input !== null)
      reading.units.push({
        input,
        identity: identityOfCode(frame.code, input),
        start: index,
        end: index,
        focuses: false,
      });
  } else if (frame.type === "char") {
    if (chars === undefined)
      reading.faults.push(`${frame.code} char with no down at ${index}`);
    else if (chars > 0) reading.faults.push(`${frame.code} char twice`);
    else reading.keysDown.set(frame.code, chars + 1);
  } else if (!reading.keysDown.delete(frame.code)) {
    reading.faults.push(`${frame.code} released with no down at ${index}`);
  }
}

/** A numbered edit is one input: its text is a letter, its deletion a Backspace. */
function readEdit(
  reading: WireReading,
  frame: Extract<BrowserScreencastClientFrame, { kind: "textEdit" }>,
  index: number,
): void {
  const identity = `${frame.documentToken}/${frame.targetToken}/${frame.editSeq}`;
  if (reading.editSeqs.has(identity))
    reading.faults.push(`edit ${frame.editSeq} sent twice at ${index}`);
  reading.editSeqs.add(identity);
  if (frame.text !== "")
    reading.units.push({
      input: "letter",
      identity: `letter:${frame.text}`,
      start: index,
      end: index,
      focuses: false,
    });
  else if (frame.deleteBefore > 0)
    reading.units.push({
      input: "backspace",
      identity: "backspace",
      start: index,
      end: index,
      focuses: false,
    });
}

/**
 * Reads every frame the wire carries as the inputs the person made: a press
 * is a pointer open and its release, a key is its down, at most one char and
 * its up, a text insertion or a numbered edit is one letter or Backspace. A
 * second open, a release with no open, an open left at the end, a repeated
 * edit number and a control sequence that does not count up are faults.
 */
function parseWire(wire: readonly BrowserScreencastClientFrame[]): ParsedWire {
  const reading: WireReading = {
    units: [],
    faults: [],
    keysDown: new Map(),
    lastSeq: new Map(),
    editSeqs: new Set(),
    open: null,
  };
  for (const [index, frame] of wire.entries()) {
    if (
      frame.kind === "pointer" ||
      frame.kind === "keyboard" ||
      frame.kind === "insertText" ||
      frame.kind === "textEdit"
    )
      readSequence(reading, frame, index);
    if (frame.kind === "pointer") readPointer(reading, frame, index);
    else if (frame.kind === "keyboard") readKey(reading, frame, index);
    else if (frame.kind === "textEdit") readEdit(reading, frame, index);
    else if (frame.kind === "insertText")
      reading.units.push({
        input: "letter",
        identity: `letter:${frame.text}`,
        start: index,
        end: index,
        focuses: false,
      });
  }
  if (reading.open !== null) reading.faults.push("a press never released");
  for (const code of reading.keysDown.keys())
    reading.faults.push(`${code} never released`);
  return { units: reading.units, faults: reading.faults };
}

/**
 * Each wire unit matched to the later made input of its kind; a unit with no
 * match is out of order or sent twice.
 */
function matchMade(
  made: readonly string[],
  units: readonly string[],
): { readonly unmatched: string[]; readonly reached: Set<number> } {
  const unmatched: string[] = [];
  const reached = new Set<number>();
  let from = 0;
  for (const unit of units) {
    const at = made.indexOf(unit, from);
    if (at < 0) {
      unmatched.push(unit);
    } else {
      reached.add(at);
      from = at + 1;
    }
  }
  return { unmatched, reached };
}

/** What a schedule recorded while it ran. */
interface ScheduleRun {
  readonly world: ScheduleWorld;
  /** Typing made while the earliest unsent press was still unsent. */
  readonly typedWhileUnsent: ReadonlyArray<{
    readonly press: PressInput;
    readonly typed: TypedIdentity;
    readonly wireAt: number;
  }>;
  /** Presses that had been sent when typing was made after them. */
  readonly typedAfterSent: ReadonlySet<PressInput>;
  /** Text and text-changing keys typed while a discarded press blocked text. */
  readonly typedWhileBlocked: ReadonlySet<PersonInput>;
  /** The characters typed while a discarded press blocked text. */
  readonly blockedCharacters: readonly string[];
  /** Input made while access was `none`: the page ignored it, and nothing is told. */
  readonly madeUnderNone: ReadonlySet<PersonInput>;
}

function pressesSentOf(world: ScheduleWorld): number {
  return parseWire(wireOf(world)).units.filter((unit) => isPress(unit.input))
    .length;
}

function runSchedule(
  kind: PressKind,
  answer: HostAnswer,
  order: readonly NamedEvent[],
): ScheduleRun {
  const world = newWorld(kind, answer);
  const typedWhileUnsent: Array<{
    press: PressInput;
    typed: TypedIdentity;
    wireAt: number;
  }> = [];
  const typedAfterSent = new Set<PressInput>();
  const typedWhileBlocked = new Set<PersonInput>();
  const madeUnderNone = new Set<PersonInput>();
  const blockedCharacters: string[] = [];
  for (const event of order) {
    const input = personInputOf(event);
    const character = LETTER_CHARACTER[event];
    if (input !== null && world.accessNone) madeUnderNone.add(input);
    if (input === "letter" || input === "backspace") {
      if (textBlocked(world)) {
        typedWhileBlocked.add(input);
        if (character !== undefined) blockedCharacters.push(character);
      }
      const unsent = unsentPresses(world);
      if (unsent.length > 0 && world.kind.movesFocus) {
        const press = world.pressesMade[unsent[0]];
        typedWhileUnsent.push({
          press,
          typed:
            character === undefined
              ? { kind: "backspace" }
              : { kind: "character", character },
          wireAt: wireOf(world).length,
        });
      }
      const live = livePresses(world);
      for (const sentIndex of live.slice(0, pressesSentOf(world)))
        typedAfterSent.add(world.pressesMade[sentIndex]);
    }
    if (isPress(input)) {
      world.pressesMade.push(input);
      // Input made while access is `none` never reaches the page.
      if (world.accessNone)
        (world.kind.movesFocus ? world.pressesLost : world.pressesDropped).add(
          world.pressesMade.length - 1,
        );
    }
    SCHEDULE_ACTIONS[event](world);
  }
  settle(world);
  // Access returns once the page has been quiet, so what it held can settle.
  if (world.accessNone) {
    SCHEDULE_ACTIONS.accessAll(world);
    settle(world);
  }
  return {
    world,
    typedWhileUnsent,
    typedAfterSent,
    typedWhileBlocked,
    blockedCharacters,
    madeUnderNone,
  };
}

/** A tap made once the host is quiet, well away from the earlier ones. */
const FRESH_TAP = { clientX: 700, clientY: 300 } as const;

/**
 * With access returned, the stream open and a picture live, a fresh tap
 * reaches the wire after at most one new arm, as exactly its own frames:
 * anything still held for an ended claim would leave with or before it.
 */
function expectFreshTapGoes(world: ScheduleWorld): void {
  const before = world.mounted.sent.length;
  world.kind.tap(world.mounted, FRESH_TAP);
  settle(world);
  const after = world.mounted.sent.slice(before);
  expect(
    after.filter((frame) => frame.kind === "arm").length,
  ).toBeLessThanOrEqual(1);
  expect(pageFrames(after.filter((frame) => frame.kind !== "arm"))).toEqual(
    singlePressMarks(world.kind),
  );
}

/**
 * Every frame the wire carries is an input the person made, in the order they
 * made it, once, and every press and key that opened released. Dropped text (a
 * letter, Backspace) is told once; a Tab or an arrow may be dropped silently.
 * A press the person made reaches the wire unless the claim it was held for
 * ended first, and nothing held for an ended claim is left: a fresh tap at the
 * end sends one arm at most and its own frames. Typing made while a press was
 * unsent never becomes a read or an edit of the field the press left.
 */
function expectOneOrder(order: readonly NamedEvent[], run: ScheduleRun): void {
  const { world } = run;
  const made = order.flatMap((event) => {
    const input = personInputOf(event);
    return input === null ? [] : [input];
  });
  const madeIdentities = order.flatMap((event) => {
    const identity = identityOfEvent(event);
    return identity === null ? [] : [identity];
  });
  const wire = wireOf(world);
  const parsed = parseWire(wire);
  expect(parsed.faults).toEqual([]);
  const { unmatched, reached } = matchMade(
    madeIdentities,
    parsed.units.map((unit) => unit.identity),
  );
  expect(unmatched).toEqual([]);
  const dropped = made.filter((_, index) => !reached.has(index));
  const droppedPresses = made.flatMap((input, index) =>
    isPress(input) && !reached.has(index)
      ? [world.pressesMade.indexOf(input)]
      : [],
  );
  expect(
    droppedPresses.filter(
      (index) =>
        !world.pressesLost.has(index) && !world.pressesDropped.has(index),
    ),
  ).toEqual([]);
  const droppedText = dropped.filter(
    (input) =>
      (input === "letter" || input === "backspace") &&
      !run.madeUnderNone.has(input),
  );
  const told = timesTold(world.mounted.fieldConflicts);
  // Each loss is told; a notice already shown is cleared by the next typing, so
  // separate losses may give separate notices.
  if (droppedText.length > 0) {
    expect(told).toBeGreaterThanOrEqual(1);
    expect(told).toBeLessThanOrEqual(droppedText.length);
  }
  for (const input of run.typedWhileBlocked) expect(dropped).toContain(input);
  // A letter typed while a discarded press blocked text reaches the page in no form.
  for (const character of run.blockedCharacters)
    expect(wire.filter((frame) => carriesCharacter(frame, character))).toEqual(
      [],
    );
  const pageChangesTarget = order.some(
    (event) =>
      event === "reconnect" ||
      event === "streamLoss" ||
      event === "urlUpdate" ||
      event === "sampleA" ||
      event === "sampleB",
  );
  if (droppedText.length === 0 && !pageChangesTarget) expect(told).toBe(0);
  for (const { press, typed, wireAt } of run.typedWhileUnsent) {
    if (run.typedAfterSent.has(press)) continue;
    const goes = parsed.units.find((unit) => unit.input === press);
    const from = goes === undefined ? wireAt : goes.end + 1;
    // Typing made before the press passes because its identity differs.
    expect(
      wire.filter(
        (frame, index) =>
          (index >= from && editsFieldAWith(frame, typed)) ||
          (frame.kind === "textRead" &&
            frame.targetToken === "field-1" &&
            readBelongsToKey(wire, index, codeOfTyped(typed))),
      ),
    ).toEqual([]);
  }
  expectFreshTapGoes(world);
}

/** Every subset of `events` of `size`, as the order they appear in `events`. */
function subsetsOf<E>(events: readonly E[], size: number): E[][] {
  if (size === 0) return [[]];
  return events.flatMap((event, index) =>
    subsetsOf(events.slice(index + 1), size - 1).map((rest) => [
      event,
      ...rest,
    ]),
  );
}

function scheduleOrders(): ScheduleEvent[][] {
  const small = [3, 4].flatMap((size) => subsetsOf(SCHEDULE_EVENTS, size));
  const large = subsetsOf(SCHEDULE_EVENTS, 5).filter(
    (subset) =>
      subset.includes("letter") &&
      subset.includes("pressB") &&
      subset.includes("reconnect") &&
      subset.includes("grant"),
  );
  return [...small, ...large]
    .filter(
      (subset) =>
        subset.includes("pressB") &&
        (!subset.includes("answer") || subset.includes("letter")) &&
        (!subset.includes("grant") || subset.includes("reconnect")) &&
        (!subset.includes("pressC") || subset.includes("pressB")),
    )
    .flatMap((subset) =>
      validOrders(
        subset,
        SCHEDULE_BEFORE.filter(
          ([earlier, later]) =>
            subset.includes(earlier) && subset.includes(later),
        ),
        () => true,
      ),
    );
}

/**
 * Orders where access falls to `none` and may return, with a reconnect and the
 * host's answer to it somewhere among them, so a revocation can arrive while
 * access is `none`.
 */
function accessOrders(): NamedEvent[][] {
  const required: NamedEvent[] = ["pressB", "reconnect", "grant", "accessNone"];
  const pool: NamedEvent[] = ["letter", "nontext", "pressC", "accessAll"];
  const extras = [
    ...[0, 1].flatMap((size) => subsetsOf(pool, size)),
    ["accessAll", "letter"] satisfies NamedEvent[],
  ];
  return extras.flatMap((extra) => {
    const events = [...required, ...extra];
    const before: Array<readonly [NamedEvent, NamedEvent]> = [
      ["reconnect", "grant"],
      ["accessNone", "accessAll"],
      ["pressB", "pressC"],
    ];
    const kept = before.filter(
      ([earlier, later]) => events.includes(earlier) && events.includes(later),
    );
    return validOrders(events, kept, () => true);
  });
}

/**
 * Two letters before a press (the second while the first's read is
 * outstanding), a stream loss, a third letter wherever it can fall after the
 * press, and the host's answer to the redial.
 */
function lossOrders(third: "letterX" | "imeLetterX"): NamedEvent[][] {
  const events: NamedEvent[] = [
    "letter",
    "letterM",
    "pressB",
    "streamLoss",
    "streamOpen",
    "grant",
    third,
  ];
  const before: Array<readonly [NamedEvent, NamedEvent]> = [
    ["letter", "letterM"],
    ["letterM", "pressB"],
    ["pressB", "streamLoss"],
    ["streamLoss", "streamOpen"],
    ["streamOpen", "grant"],
    ["pressB", third],
  ];
  return validOrders(events, before, () => true);
}

/** Typed letters, a tap behind them, a same-document URL update, and the read's answer. */
function urlOrders(): NamedEvent[][] {
  const events: NamedEvent[] = [
    "letter",
    "letterM",
    "pressB",
    "urlUpdate",
    "answer",
    "letterX",
  ];
  const before: Array<readonly [NamedEvent, NamedEvent]> = [
    ["letter", "letterM"],
    ["letterM", "pressB"],
    ["letter", "answer"],
    ["pressB", "letterX"],
    ["pressB", "urlUpdate"],
  ];
  return validOrders(events, before, () => true);
}

/** The same, with the stream lost after the update and the resume answered. */
function urlRedialOrders(): NamedEvent[][] {
  const events: NamedEvent[] = [
    "letter",
    "letterM",
    "pressB",
    "urlUpdate",
    "streamLoss",
    "streamOpen",
    "grant",
    "letterX",
  ];
  const before: Array<readonly [NamedEvent, NamedEvent]> = [
    ["letter", "letterM"],
    ["letterM", "pressB"],
    ["pressB", "urlUpdate"],
    ["urlUpdate", "streamLoss"],
    ["streamLoss", "streamOpen"],
    ["streamOpen", "grant"],
    ["pressB", "letterX"],
  ];
  return validOrders(events, before, () => true);
}

interface ScheduleRow {
  readonly name: string;
  readonly kind: PressKind;
  readonly answer: HostAnswer;
  readonly order: readonly NamedEvent[];
}

/** The host's three answers matter only to an order that reconnects. */
function scheduleRows(): ScheduleRow[] {
  const answers: readonly HostAnswer[] = ["honoured", "declined", "revoked"];
  const [translated] = PRESS_KINDS;
  const row = (
    kind: PressKind,
    answer: HostAnswer,
    name: string,
    order: readonly NamedEvent[],
  ): ScheduleRow => ({
    name: `${kind === translated ? "" : `${kind.name} · `}${answer} · ${name}`,
    kind,
    answer,
    order,
  });
  // A declined resume differs from an honoured one only in the refusal it
  // adds to A's first sample, which matters where typing waits for that sample.
  // Without a letter it matters only to a Backspace, or a Tab made before B.
  const tabBeforeB = (order: readonly NamedEvent[]): boolean => {
    const tab = order.indexOf("nontext");
    return tab >= 0 && tab < order.indexOf("pressB");
  };
  const declinedMatters = (order: readonly NamedEvent[]): boolean =>
    order.includes("letter") ||
    order.includes("backspace") ||
    tabBeforeB(order);
  const answersFor = (order: readonly NamedEvent[]): readonly HostAnswer[] => {
    if (!order.includes("reconnect")) return answers.slice(0, 1);
    return declinedMatters(order) ? answers : ["honoured", "revoked"];
  };
  const generic = orderRows(scheduleOrders()).flatMap(({ name, order }) =>
    answersFor(order).map((answer) => row(translated, answer, name, order)),
  );
  const withAccess = orderRows(accessOrders()).flatMap(({ name, order }) =>
    (["honoured", "revoked"] as const).map((answer) =>
      row(translated, answer, name, order),
    ),
  );
  const loss = [
    ...orderRows(lossOrders("letterX")),
    ...orderRows(lossOrders("imeLetterX")),
  ];
  const heldKinds = [...PRESS_KINDS, ...INERT_NATIVE_KINDS];
  const withLoss = heldKinds.flatMap((kind) =>
    loss.flatMap(({ name, order }) =>
      answers.map((answer) => row(kind, answer, name, order)),
    ),
  );
  const withUrl = heldKinds.flatMap((kind) => [
    ...orderRows(urlOrders()).map(({ name, order }) =>
      row(kind, "honoured", name, order),
    ),
    ...orderRows(urlRedialOrders()).flatMap(({ name, order }) =>
      answers.map((answer) => row(kind, answer, name, order)),
    ),
  ]);
  return [...generic, ...withAccess, ...withLoss, ...withUrl];
}

/**
 * A contact that could not tap costs the person no typing: every letter made
 * once the claim it was held for has ended (a URL update) and, after a lost
 * stream, resumed reaches the page.
 */
function expectNoTypingLostToInertContact(
  order: readonly NamedEvent[],
  world: ScheduleWorld,
): void {
  const claimEnd = order.includes("streamLoss")
    ? order.indexOf("grant")
    : order.indexOf("urlUpdate");
  const owed = order.slice(claimEnd + 1).flatMap((event) => {
    const character = LETTER_CHARACTER[event];
    return character === undefined ? [] : [`letter:${character}`];
  });
  const reached = parseWire(wireOf(world)).units.map((unit) => unit.identity);
  for (const identity of owed) expect(reached).toContain(identity);
}

describe("a Backspace made after a reconnect, before B, with no letter typed", () => {
  const ORDER: readonly NamedEvent[] = [
    "reconnect",
    "backspace",
    "pressB",
    "grant",
  ];
  const [translated] = PRESS_KINDS;
  const unitsOf = (world: ScheduleWorld): string[] =>
    parseWire(wireOf(world)).units.map((unit) => unit.identity);

  it("goes before B when the host honours the resume", () => {
    const { world } = runSchedule(translated, "honoured", ORDER);
    expect(unitsOf(world)).toEqual(["backspace", "pressB"]);
    expect(timesTold(world.mounted.fieldConflicts)).toBe(0);
  });

  it("is dropped, and told once, when the host declines the resume, while B is sent", () => {
    const { world } = runSchedule(translated, "declined", ORDER);
    expect(unitsOf(world)).toEqual(["pressB"]);
    expect(timesTold(world.mounted.fieldConflicts)).toBe(1);
  });
});

describe("the page receives what the person did, in the order they did it", () => {
  const rows = scheduleRows();
  it.each(
    rows.filter(({ kind, answer }) => kind.movesFocus || answer !== "honoured"),
  )("$name", ({ kind, answer, order }) => {
    expectOneOrder(order, runSchedule(kind, answer, order));
  });

  it.each(
    rows.filter(
      ({ kind, answer }) => !kind.movesFocus && answer === "honoured",
    ),
  )("$name: the contact costs no typing", ({ kind, answer, order }) => {
    const run = runSchedule(kind, answer, order);
    expectNoTypingLostToInertContact(order, run.world);
    expectOneOrder(order, run);
  });
});

/** Every frame the page received, a press and a read named by what it targets. */
function pageFrames(sent: readonly BrowserScreencastClientFrame[]): string[] {
  const marks: string[] = [];
  for (const frame of sent) {
    if (frame.kind === "pointer") marks.push(`pointer ${frame.type}`);
    else if (frame.kind === "arm") marks.push("arm");
    else if (frame.kind === "textRead" || frame.kind === "textEdit")
      marks.push(`${frame.kind} ${frame.targetToken}`);
    else marks.push(...typingFrames([frame]));
  }
  return marks;
}

/** What the page receives for one press of each kind. */
function pressMarks(kind: PressKind): string[] {
  if (kind.native) return ["pointer touchStart", "pointer touchEnd"];
  if (kind.name === "a settled focus tap")
    return ["pointer down", "pointer up", "pointer down", "pointer up"];
  return ["pointer down", "pointer up"];
}

/** What the page receives for a press after the first one. */
function singlePressMarks(kind: PressKind): string[] {
  if (kind.native) return ["pointer touchStart", "pointer touchEnd"];
  return ["pointer down", "pointer up"];
}

function playNamed(
  kind: PressKind,
  events: readonly NamedEvent[],
): MountedController {
  const world = newWorld(kind, "honoured");
  for (const event of events) SCHEDULE_ACTIONS[event](world);
  return world.mounted;
}

function aEditsOf(
  sent: readonly BrowserScreencastClientFrame[],
): BrowserScreencastClientFrame[] {
  return sent.filter(
    (frame) =>
      (frame.kind === "textRead" || frame.kind === "textEdit") &&
      frame.targetToken === "field-1",
  );
}

describe("the order check", () => {
  const order = ["letter", "pressB"] as const;

  it("passes a recorded schedule and fails the same trace with a duplicate char frame appended", () => {
    const run = runSchedule(PRESS_KINDS[0], "honoured", order);
    const { sent } = run.world.mounted;
    const char = sent.findLast(
      (frame) => frame.kind === "keyboard" && frame.type === "char",
    );
    if (char === undefined) throw new Error("the schedule sent no char frame");
    expect(parseWire(wireOf(run.world)).faults).toEqual([]);
    sent.push(char);
    expect(parseWire(wireOf(run.world)).faults).not.toEqual([]);
    expect(() => expectOneOrder(order, run)).toThrow();
  });
});

describe("the order check by identity", () => {
  const order = ["letter", "answer", "letterM", "pressB"] as const;
  type KeyGroupFrame = Extract<
    BrowserScreencastClientFrame,
    { kind: "keyboard" | "textRead" }
  >;

  /** The frames of a key group, carrying the sequence numbers of the slot they take. */
  function inSlot(
    group: readonly KeyGroupFrame[],
    slot: readonly KeyGroupFrame[],
  ): KeyGroupFrame[] {
    return group.map((frame, index) => ({ ...frame, seq: slot[index].seq }));
  }

  it.each([
    { name: "m then k", first: 1, second: 0 },
    { name: "k then k", first: 0, second: 0 },
  ])(
    "a recorded k, answer, m, tap trace with its complete key groups swapped to $name fails",
    ({ first, second }) => {
      const run = runSchedule(PRESS_KINDS[0], "honoured", order);
      const { sent } = run.world.mounted;
      const base = run.world.baseline;
      expect(parseWire(wireOf(run.world)).faults).toEqual([]);
      const keyFrames = sent
        .slice(base, base + 8)
        .flatMap((frame) =>
          frame.kind === "keyboard" || frame.kind === "textRead" ? [frame] : [],
        );
      const groups = [keyFrames.slice(0, 4), keyFrames.slice(4, 8)];
      sent.splice(
        base,
        8,
        ...inSlot(groups[first], groups[0]),
        ...inSlot(groups[second], groups[1]),
      );
      expect(parseWire(wireOf(run.world)).faults).toEqual([]);
      expect(() => expectOneOrder(order, run)).toThrow();
    },
  );
});

describe("the named schedules", () => {
  describe.each(PRESS_KINDS)("with $name", (kind) => {
    it("a press, then a letter held for the grant, goes out as text behind the press", () => {
      const mounted = playNamed(kind, [
        "reconnect",
        "pressB",
        "letter",
        "grant",
        "sampleA",
      ]);
      expect(pageFrames(mounted.sent)).toEqual([...pressMarks(kind), "text k"]);
      expect(aEditsOf(mounted.sent)).toEqual([]);
      expect(timesTold(mounted.fieldConflicts)).toBe(0);
    });

    it("a soft-keyboard insertion after the press is told once and never an edit of the field before it", () => {
      const mounted = playNamed(kind, [
        "reconnect",
        "pressB",
        "imeLetter",
        "grant",
        "sampleA",
      ]);
      expect(pageFrames(mounted.sent)).toEqual(pressMarks(kind));
      expect(aEditsOf(mounted.sent)).toEqual([]);
      expect(timesTold(mounted.fieldConflicts)).toBe(1);
    });

    it("Backspace after the press goes out as the key behind the press", () => {
      const mounted = playNamed(kind, [
        "reconnect",
        "pressB",
        "backspace",
        "grant",
        "sampleA",
      ]);
      expect(pageFrames(mounted.sent)).toEqual([
        ...pressMarks(kind),
        "key rawKeyDown Backspace",
        "key keyUp Backspace",
      ]);
      expect(aEditsOf(mounted.sent)).toEqual([]);
      expect(timesTold(mounted.fieldConflicts)).toBe(0);
    });

    it("a second press between the grant and the sample goes out after the first and the letter", () => {
      const mounted = playNamed(kind, [
        "reconnect",
        "pressB",
        "letter",
        "grant",
        "pressC",
        "sampleA",
      ]);
      expect(pageFrames(mounted.sent)).toEqual([
        ...pressMarks(kind),
        "text k",
        ...singlePressMarks(kind),
      ]);
      expect(aEditsOf(mounted.sent)).toEqual([]);
      expect(timesTold(mounted.fieldConflicts)).toBe(0);
    });
  });

  it.each([
    {
      name: "Tab",
      key: "nontext",
      marks: ["key rawKeyDown Tab", "key keyUp Tab"],
    },
    {
      name: "ArrowLeft",
      key: "arrowLeft",
      marks: ["key rawKeyDown ArrowLeft", "key keyUp ArrowLeft"],
    },
  ] as const)(
    "$name typed behind a read goes before the press, and the letter after the press is text",
    ({ key, marks }) => {
      const kind = PRESS_KINDS[0];
      const mounted = playNamed(kind, [
        "letter",
        key,
        "pressB",
        "letterM",
        "answer",
        "sampleB",
      ]);
      expect(pageFrames(mounted.sent)).toEqual([
        "key rawKeyDown KeyK",
        "key char KeyK",
        "textRead field-1",
        "key keyUp KeyK",
        ...marks,
        ...pressMarks(kind),
        "text m",
      ]);
      expect(timesTold(mounted.fieldConflicts)).toBe(0);
    },
  );
});

type WorldStep = NamedEvent | ((world: ScheduleWorld) => void);

function runSteps(world: ScheduleWorld, steps: readonly WorldStep[]): void {
  for (const step of steps) {
    if (typeof step === "function") step(world);
    else SCHEDULE_ACTIONS[step](world);
  }
}

function playWorld(
  kind: PressKind,
  answer: HostAnswer,
  steps: readonly WorldStep[],
): ScheduleWorld {
  const world = newWorld(kind, answer);
  runSteps(world, steps);
  return world;
}

const requestReload = ({ mounted }: ScheduleWorld): void => {
  mounted.controller.requestNav({ kind: "reload" });
};
const tabStep = SCHEDULE_ACTIONS.nontext;
const freshFrame = ({ mounted }: ScheduleWorld): void => {
  presentFrame(mounted, 3);
};

/** The presses that reached the wire, named by where they landed. */
function pointersOf(world: ScheduleWorld): string[] {
  return parseWire(wireOf(world)).units.flatMap((unit) =>
    isPress(unit.input) && unit.focuses ? [unit.input.slice(-1)] : [],
  );
}
const beginWordWith =
  (text: string) =>
  ({ mounted }: ScheduleWorld): void => {
    fireEvent.compositionStart(mounted.imeInput);
    if (text !== "") wordUpdate(mounted, text);
  };
const endWordWith =
  (text: string) =>
  ({ mounted }: ScheduleWorld): void => {
    fireEvent.compositionEnd(mounted.imeInput, { data: text });
  };

/** The arms the phone put on the wire since the schedule began. */
function armsOf(world: ScheduleWorld) {
  return wireOf(world).flatMap((frame) =>
    frame.kind === "arm" ? [frame] : [],
  );
}

describe("a press gets through while the picture is live", () => {
  describe.each(PRESS_KINDS)(
    "with $name, after another viewer took the tab",
    (kind) => {
      const single = singlePressMarks(kind);

      it("a tap made after the revocation puts the new arm on the wire, then the tap, once", () => {
        const world = playWorld(kind, "revoked", [
          "reconnect",
          "grant",
          "pressB",
          settle,
        ]);
        expect(armsOf(world)).toHaveLength(1);
        const [arm] = armsOf(world);
        expect(pageFrames(wireOf(world))).toEqual(["arm", ...single]);
        expect(arm.armEpoch).toBeGreaterThan(world.resumeEpoch ?? Infinity);
        expect(
          wireOf(world).flatMap((frame) =>
            frame.kind === "pointer" ? [frame.armEpoch] : [],
          ),
        ).toEqual([arm.armEpoch, arm.armEpoch]);
        expect(timesTold(world.mounted.fieldConflicts)).toBe(0);
      });

      it("a tap made while the resume waits is dropped at the revocation, and the next tap arms and lands once", () => {
        const world = playWorld(kind, "revoked", [
          "reconnect",
          "pressB",
          "grant",
          settle,
        ]);
        expect(pageFrames(wireOf(world))).toEqual([]);
        expect(timesTold(world.mounted.fieldConflicts)).toBe(0);
        runSteps(world, ["pressC", settle]);
        expect(armsOf(world)).toHaveLength(1);
        expect(pageFrames(wireOf(world))).toEqual(["arm", ...single]);
        expect(pointersOf(world)).toEqual(["C"]);
      });

      it("a key, then a tap at another field, reach the wire in that order after one new arm, telling nothing", () => {
        const world = playWorld(kind, "revoked", [
          "reconnect",
          "grant",
          "letter",
          "pressB",
          settle,
        ]);
        expect(pageFrames(wireOf(world))).toEqual(["arm", "text k", ...single]);
        expect(timesTold(world.mounted.fieldConflicts)).toBe(0);
      });

      it("a key and a tap both made before the revocation: the key is told once, the tap is dropped, and the next tap arms and lands", () => {
        const world = playWorld(kind, "revoked", [
          "reconnect",
          "letter",
          "pressB",
          "grant",
          settle,
        ]);
        expect(pageFrames(wireOf(world))).toEqual([]);
        expect(timesTold(world.mounted.fieldConflicts)).toBe(1);
        runSteps(world, ["pressC", settle]);
        expect(pageFrames(wireOf(world))).toEqual(["arm", ...single]);
        expect(aEditsOf(wireOf(world))).toEqual([]);
        expect(pointersOf(world)).toEqual(["C"]);
      });

      it("a tap held at the revocation is dropped, and a second tap made after it arms and goes alone", () => {
        const world = playWorld(kind, "revoked", [
          "reconnect",
          "pressB",
          "grant",
          "pressC",
          settle,
        ]);
        expect(pageFrames(wireOf(world))).toEqual(["arm", ...single]);
        expect(pointersOf(world)).toEqual(["C"]);
        expect(timesTold(world.mounted.fieldConflicts)).toBe(0);
      });

      it("a letter typed after a revocation that dropped a tap is dropped and told, a fresh tap goes, and a letter after it is text", () => {
        const world = playWorld(kind, "revoked", [
          "reconnect",
          "pressB",
          "grant",
          "letter",
          settle,
        ]);
        expect(pageFrames(wireOf(world))).toEqual(["arm"]);
        expect(timesTold(world.mounted.fieldConflicts)).toBe(1);
        runSteps(world, ["pressC", settle, "letter", settle]);
        expect(pageFrames(wireOf(world))).toEqual([
          "arm",
          ...single,
          "key rawKeyDown KeyK",
          "key char KeyK",
          "textRead field-3",
          "key keyUp KeyK",
        ]);
        expect(pointersOf(world)).toEqual(["C"]);
      });

      it("reconnecting with the tab held elsewhere, a tap, access falling and the stolen reply sends nothing, and a fresh tap arms and lands alone", () => {
        const world = playWorld(kind, "revoked", [
          "reconnect",
          "pressB",
          "accessNone",
          "grant",
          "accessAll",
          freshFrame,
          settle,
        ]);
        expect(pageFrames(wireOf(world))).toEqual([]);
        runSteps(world, ["pressC", settle]);
        expect(armsOf(world)).toHaveLength(1);
        expect(pageFrames(wireOf(world))).toEqual(["arm", ...single]);
        expect(pointersOf(world)).toEqual(["C"]);
      });

      it.each([
        { name: "Reload", before: requestReload },
        { name: "Tab", before: tabStep },
      ])(
        "text typed during the drop is told once and $name then a tap are dropped at the stolen reply, and a fresh tap arms and lands alone",
        ({ before }) => {
          const world = newWorld(kind, "revoked");
          runSteps(world, [dropStream, "letter", reopenStreamStep, before]);
          runSteps(world, ["pressB", "grant", settle]);
          expect(pageFrames(wireOf(world))).toEqual([]);
          expect(timesTold(world.mounted.fieldConflicts)).toBe(1);
          runSteps(world, ["pressC", settle]);
          expect(armsOf(world)).toHaveLength(1);
          expect(pageFrames(wireOf(world))).toEqual(["arm", ...single]);
          expect(pointersOf(world)).toEqual(["C"]);
        },
      );
    },
  );

  it("records what the client holds against a host that arms the resume and never samples (a state, not a liveness requirement)", () => {
    const world = playWorld(PRESS_KINDS[0], "silent", [
      "reconnect",
      "grant",
      "letter",
      "pressB",
      settle,
    ]);
    // The key waits for A's first sample and the tap waits behind it: neither
    // reaches the wire, and nothing is told.
    expect(pageFrames(wireOf(world))).toEqual([]);
    expect(timesTold(world.mounted.fieldConflicts)).toBe(0);
  });
});

describe("a word confirmed after a tap that waited is counted where it was abandoned", () => {
  const HOLDS = ["the grant", "a backlog of three letters"] as const;
  const BEGINS = ["か", ""] as const;
  const SAMPLES = ["while the word is open", "after the word ends"] as const;
  const rows = HOLDS.flatMap((hold) =>
    BEGINS.flatMap((text) => SAMPLES.map((sample) => ({ hold, text, sample }))),
  );

  it.each(rows)(
    "waiting for $hold, a word of '$text' and B's sample $sample",
    ({ hold, text, sample }) => {
      const lead: WorldStep[] =
        hold === "the grant"
          ? ["reconnect", "pressB", beginWordWith(text), "grant", "sampleA"]
          : [
              "letter",
              "letterM",
              "letter",
              "pressB",
              beginWordWith(text),
              "answer",
              "answer",
            ];
      const whileOpen: WorldStep[] =
        sample === "while the word is open" ? ["sampleB"] : [];
      const afterEnd: WorldStep[] =
        sample === "after the word ends" ? ["sampleB"] : [];
      const world = playWorld(PRESS_KINDS[0], "honoured", [
        ...lead,
        ...whileOpen,
        endWordWith(text),
        ...afterEnd,
        settle,
      ]);
      const wire = wireOf(world);
      expect(timesTold(world.mounted.fieldConflicts)).toBe(text === "" ? 0 : 1);
      expect(
        wire.filter(
          (frame) =>
            frame.kind === "composition" ||
            (frame.kind === "insertText" && frame.text.includes("か")) ||
            (frame.kind === "textEdit" && frame.text.includes("か")),
        ),
      ).toEqual([]);
      const units = parseWire(wire).units;
      expect(units.filter((unit) => isPress(unit.input))).toHaveLength(1);
      const tapAt = units.findIndex((unit) => unit.input === "pressB");
      expect(
        units.slice(0, tapAt).every((unit) => unit.input === "letter"),
      ).toBe(true);
      expect(tapAt).toBe(units.length - 1);
    },
  );
});

/** Text frames on the wire that carry any of `text`. */
function framesCarrying(
  world: ScheduleWorld,
  text: string,
): BrowserScreencastClientFrame[] {
  return wireOf(world).filter(
    (frame) =>
      (frame.kind === "insertText" || frame.kind === "textEdit") &&
      frame.text.includes(text),
  );
}

/** One update of the keyboard's own word, as a step. */
const wordStep =
  (text: string) =>
  ({ mounted }: ScheduleWorld): void => {
    wordUpdate(mounted, text);
  };

describe("a word the keyboard keeps typing into after its end was refused", () => {
  const [translatedTap] = PRESS_KINDS;
  /** A word begun empty, then the field changes under it, then か typed and confirmed. */
  const emptyThenTyped: WorldStep[] = [
    beginWordWith(""),
    "sampleB",
    wordStep("か"),
    endWordWith("か"),
  ];

  it("an empty word met by a field change, then typed into, is told once and sends no text", () => {
    const world = playWorld(translatedTap, "honoured", emptyThenTyped);
    expect(timesTold(world.mounted.fieldConflicts)).toBe(1);
    expect(framesCarrying(world, "か")).toEqual([]);
  });

  it("a word refused behind a waiting tap and told at the edge is not told again when more is typed into it", () => {
    const world = playWorld(translatedTap, "honoured", [
      "reconnect",
      "pressB",
      beginWordWith("か"),
      "grant",
      "sampleA",
      "sampleB",
      wordStep("かな"),
      endWordWith("かな"),
      settle,
    ]);
    // Counts a notice raised again after B's sample cleared the first.
    expect(timesTold(world.mounted.fieldConflicts)).toBe(1);
    expect(framesCarrying(world, "か")).toEqual([]);
  });

  it("a word taken normally, then met by B's sample, then confirmed with the same text, tells nothing", () => {
    const world = playWorld(translatedTap, "honoured", [
      beginWordWith("か"),
      "sampleB",
      wordStep("か"),
      endWordWith("か"),
    ]);
    expect(pageFrames(wireOf(world))).toEqual(["textEdit field-1"]);
    expect(timesTold(world.mounted.fieldConflicts)).toBe(0);
  });

  it("a word taken normally, then met by B's sample, then added to, is told once for what was added", () => {
    const world = playWorld(translatedTap, "honoured", [
      beginWordWith("か"),
      "sampleB",
      wordStep("かな"),
      endWordWith("かな"),
    ]);
    expect(pageFrames(wireOf(world))).toEqual(["textEdit field-1"]);
    expect(framesCarrying(world, "な")).toEqual([]);
    expect(timesTold(world.mounted.fieldConflicts)).toBe(1);
  });

  describe("a second word after a told one", () => {
    it.each([
      { name: "taken normally tells nothing more", press: false, tells: 0 },
      {
        name: "committed by a tap and added to tells once for itself",
        press: true,
        tells: 1,
      },
    ] as const)("$name", ({ press, tells }) => {
      const world = playWorld(translatedTap, "honoured", emptyThenTyped);
      const toldBefore = timesTold(world.mounted.fieldConflicts);
      runSteps(world, [
        beginWordWith("か"),
        ...(press ? (["pressC", wordStep("かな")] as const) : []),
        endWordWith(press ? "かな" : "か"),
        settle,
      ]);
      expect(timesTold(world.mounted.fieldConflicts) - toldBefore).toBe(tells);
    });
  });

  it.each([
    { name: "added to is told once for the suffix", end: "かな", told: 1 },
    { name: "ended unchanged tells nothing", end: "か", told: 0 },
  ])("a word committed by a tap and then $name", ({ end, told }) => {
    const world = playWorld(translatedTap, "honoured", [
      beginWordWith("か"),
      "pressB",
      wordStep(end),
      endWordWith(end),
      settle,
    ]);
    expect(
      parseWire(wireOf(world)).units.filter((unit) => isPress(unit.input)),
    ).toHaveLength(1);
    expect(timesTold(world.mounted.fieldConflicts)).toBe(told);
  });
});

const softInsertion =
  (letter: string): WorldStep =>
  ({ mounted }) => {
    typeIme(mounted, `${mounted.imeInput.value}${letter}`, letter);
  };
const hardLetter =
  (key: string, code: string): WorldStep =>
  ({ mounted }) => {
    typeLetter(mounted, key, code);
  };
/** The stream is lost; the focused mirror is kept for the redial. */
const lostStream: WorldStep = ({ mounted }) => {
  loseStream(mounted);
};
/** The host honours the resume and confirms A as `ax`. */
const honouredResume: WorldStep = (world) => {
  const epoch = world.resumeEpoch;
  if (epoch === null) throw new Error("the redial made no resume arm");
  world.resumeAnswered = true;
  world.mounted.controller.noteArmed(epoch);
  world.mounted.controller.noteTextFieldReady(true);
  deliverSample(
    world,
    samplesFor(world, {
      text: "ax",
      selectionStart: 2,
      selectionEnd: 2,
      appliedSeq: 1,
    }),
  );
};
/** The page acknowledges every edit sent so far. */
const acknowledgedEdits: WorldStep = (world) => {
  while (answerNextEdit(world));
};

/** Hardware x, then y while x's read is outstanding, then a tap at B that waits behind them. */
const TYPED_THEN_TAPPED: WorldStep[] = [
  hardLetter("x", "KeyX"),
  hardLetter("y", "KeyY"),
  "pressB",
];

function framesOfLetter(
  world: ScheduleWorld,
  letter: string,
  code: string,
): BrowserScreencastClientFrame[] {
  return wireOf(world).filter(
    (frame) =>
      (frame.kind === "keyboard" && frame.code === code) ||
      (frame.kind === "insertText" && frame.text === letter) ||
      (frame.kind === "textEdit" && frame.text === letter),
  );
}

describe("typing after a dropped press is refused until a fresh press reaches the page", () => {
  describe.each(PRESS_KINDS)("with $name", (kind) => {
    const KEYS = [
      { how: "a soft-keyboard insertion", k: softInsertion("k") },
      { how: "a hardware key", k: hardLetter("k", "KeyK") },
    ] as const;
    const SIDES = [
      {
        side: "during the drop, then the honoured resume",
        steps: (k: WorldStep): WorldStep[] => [
          lostStream,
          k,
          reopenStreamStep,
          honouredResume,
        ],
      },
      {
        side: "after the honoured resume, before the next tap",
        steps: (k: WorldStep): WorldStep[] => [
          lostStream,
          reopenStreamStep,
          honouredResume,
          acknowledgedEdits,
          k,
        ],
      },
    ] as const;

    describe.each(SIDES)("typed $side", ({ steps }) => {
      it.each(KEYS)(
        "$how: y goes once as A's edit, nothing of k reaches the wire, k is told once, and a fresh tap and a letter after it go",
        ({ k }) => {
          const world = playWorld(kind, "honoured", [
            ...TYPED_THEN_TAPPED,
            ...steps(k),
            settle,
          ]);
          const wire = wireOf(world);
          expect(
            wire.filter(
              (frame) =>
                frame.kind === "textEdit" &&
                frame.targetToken === "field-1" &&
                frame.text === "y",
            ),
          ).toHaveLength(1);
          expect(framesOfLetter(world, "k", "KeyK")).toEqual([]);
          expect(pointersOf(world)).toEqual([]);
          expect(timesTold(world.mounted.fieldConflicts)).toBe(1);

          runSteps(world, ["pressC", settle]);
          expect(pointersOf(world)).toEqual(["C"]);
          const mark = world.mounted.sent.length;
          runSteps(world, ["letterM", settle]);
          const after = world.mounted.sent.slice(mark);
          expect(
            after.filter(
              (frame) =>
                (frame.kind === "keyboard" && frame.code === "KeyM") ||
                (frame.kind === "insertText" && frame.text === "m"),
            ).length,
          ).toBeGreaterThan(0);
          expect(aEditsOf(after)).toEqual([]);
        },
      );
    });
  });

  describe("another entry point after a lost press, on a kept mirror", () => {
    const [translatedTap] = PRESS_KINDS;

    /** x and y typed, a tap waiting behind them, the stream lost, then resumed and confirmed. */
    function afterLostPress(): ScheduleWorld {
      return playWorld(translatedTap, "honoured", [
        ...TYPED_THEN_TAPPED,
        lostStream,
        reopenStreamStep,
        honouredResume,
        settle,
      ]);
    }

    const soft =
      (inputType: string, value: string): WorldStep =>
      ({ mounted }) => {
        mounted.imeInput.value = value;
        mounted.imeInput.setSelectionRange(value.length, value.length);
        fireEvent(
          mounted.imeInput,
          new InputEvent("input", { bubbles: true, inputType, data: null }),
        );
      };
    const word =
      (text: string): WorldStep =>
      ({ mounted }) => {
        fireEvent.compositionStart(mounted.imeInput);
        if (text !== "") wordUpdate(mounted, text);
        fireEvent.compositionEnd(mounted.imeInput, { data: text });
      };

    const ENTRIES: ReadonlyArray<{
      readonly name: string;
      readonly step: WorldStep;
      readonly told: number;
    }> = [
      {
        name: "a caret move sends no selection",
        step: ({ mounted }) => {
          vi.spyOn(window, "requestAnimationFrame").mockImplementation(
            (callback) => {
              callback(0);
              return 1;
            },
          );
          mounted.imeInput.setSelectionRange(0, 0);
          fireEvent.select(mounted.imeInput);
        },
        told: 0,
      },
      {
        name: "a toolbar paste sends nothing and tells once",
        step: ({ mounted }) => {
          mounted.controller.preparePaste()("pasted");
        },
        told: 1,
      },
      {
        name: "a soft keyboard's Enter sends nothing and tells once",
        step: soft("insertLineBreak", "ax\n"),
        told: 1,
      },
      {
        name: "a soft keyboard's Backspace sends nothing and tells once",
        step: soft("deleteContentBackward", "a"),
        told: 1,
      },
      {
        name: "a word that ends with text sends nothing and tells once",
        step: word("か"),
        told: 1,
      },
      {
        name: "a word that ends empty sends nothing and tells nothing",
        step: word(""),
        told: 0,
      },
      {
        name: "an arrow key sends nothing and tells nothing",
        step: "arrowLeft",
        told: 0,
      },
    ];

    it.each(ENTRIES)("$name", ({ step, told }) => {
      const world = afterLostPress();
      const mark = world.mounted.sent.length;
      const toldBefore = timesTold(world.mounted.fieldConflicts);
      runSteps(world, [step]);
      expect(
        world.mounted.sent
          .slice(mark)
          .filter((frame) => frame.kind !== "arm" && frame.kind !== "ack"),
      ).toEqual([]);
      expect(timesTold(world.mounted.fieldConflicts) - toldBefore).toBe(told);
    });

    it("in keys mode a letter typed after a lost press during the drop is dropped and told", () => {
      const keysKind: PressKind = {
        ...translatedTap,
        phone: () => {
          const mounted = keysPhone();
          mounted.controller.setVisible(true);
          return mounted;
        },
      };
      const world = newWorld(keysKind, "honoured");
      runSteps(world, [lostStream, reopenStreamStep, "pressB", lostStream]);
      const mark = world.mounted.sent.length;
      runSteps(world, ["letter"]);
      expect(
        world.mounted.sent
          .slice(mark)
          .filter((frame) => frame.kind !== "arm" && frame.kind !== "ack"),
      ).toEqual([]);
      expect(timesTold(world.mounted.fieldConflicts)).toBe(1);
    });
  });
});

const SEARCH_URL = "https://example.test/?q=a";
const SEARCH_URL_UPDATED = "https://example.test/?q=ax";

/** The page updates its URL in place: same document, same focus. */
const urlUpdate =
  (url: string): WorldStep =>
  ({ mounted }) => {
    mounted.controller.noteNavState(url, false);
  };

const NATIVE_FINGER = {
  pointerId: 9,
  pointerType: "touch",
  isPrimary: true,
  ...TAP,
  button: 0,
} as const;
const nativeFingerDown: WorldStep = ({ mounted }) => {
  fireEvent.pointerDown(mounted.overlay, { ...NATIVE_FINGER, buttons: 1 });
};
const nativeFingerUp: WorldStep = ({ mounted }) => {
  fireEvent.pointerUp(mounted.overlay, { ...NATIVE_FINGER, buttons: 0 });
};

/** Every frame of a touch or pointer press on the wire. */
function pressFramesOf(world: ScheduleWorld): BrowserScreencastClientFrame[] {
  return wireOf(world).filter((frame) => frame.kind === "pointer");
}

/** After a dropped press: a fresh press reaches the page once, and a letter after it goes. */
function expectFreshPressRestoresTyping(world: ScheduleWorld): void {
  runSteps(world, ["pressC", settle]);
  expect(pointersOf(world)).toEqual(["C"]);
  const mark = world.mounted.sent.length;
  runSteps(world, ["letterM", settle]);
  const after = world.mounted.sent.slice(mark);
  expect(
    after.filter((frame) => carriesCharacter(frame, "m")).length,
  ).toBeGreaterThan(0);
  expect(aEditsOf(after)).toEqual([]);
}

describe("a same-document URL update with a native tap held", () => {
  const [, nativeTouch] = PRESS_KINDS;
  const KEYS = [
    { how: "a soft-keyboard insertion", k: softInsertion("k") },
    { how: "a hardware key", k: hardLetter("k", "KeyK") },
  ] as const;
  const TYPED: WorldStep[] = [
    urlUpdate(SEARCH_URL),
    hardLetter("x", "KeyX"),
    hardLetter("y", "KeyY"),
  ];
  const SCENES = [
    {
      scene: "before the answer",
      steps: (k: WorldStep): WorldStep[] => [
        ...TYPED,
        "pressB",
        urlUpdate(SEARCH_URL_UPDATED),
        "answer",
        acknowledgedEdits,
        k,
      ],
    },
    {
      scene: "before the answer and across an honoured redial",
      steps: (k: WorldStep): WorldStep[] => [
        ...TYPED,
        "pressB",
        urlUpdate(SEARCH_URL_UPDATED),
        lostStream,
        reopenStreamStep,
        honouredResume,
        acknowledgedEdits,
        k,
      ],
    },
    {
      scene: "with the finger still down, lifted afterwards",
      steps: (k: WorldStep): WorldStep[] => [
        ...TYPED,
        nativeFingerDown,
        urlUpdate(SEARCH_URL_UPDATED),
        nativeFingerUp,
        "answer",
        acknowledgedEdits,
        k,
      ],
    },
  ] as const;

  describe.each(SCENES)("$scene", ({ steps }) => {
    it.each(KEYS)(
      "$how: y goes once as A's edit, no touch of B and nothing of k reaches the wire, k is told once, and a fresh press restores typing",
      ({ k }) => {
        const world = playWorld(nativeTouch, "honoured", [...steps(k), settle]);
        expect(
          wireOf(world).filter(
            (frame) =>
              frame.kind === "textEdit" &&
              frame.targetToken === "field-1" &&
              frame.text === "y",
          ),
        ).toHaveLength(1);
        expect(pressFramesOf(world)).toEqual([]);
        expect(
          wireOf(world).filter((frame) => carriesCharacter(frame, "k")),
        ).toEqual([]);
        expect(timesTold(world.mounted.fieldConflicts)).toBe(1);
        expectFreshPressRestoresTyping(world);
      },
    );
  });

  describe.each([PRESS_KINDS[0], PRESS_KINDS[2]])(
    "control: $name kept across the carry",
    (kind) => {
      it("goes after y and k typed behind it goes as text, never as an edit of A", () => {
        const world = playWorld(kind, "honoured", [
          ...TYPED,
          "pressB",
          urlUpdate(SEARCH_URL_UPDATED),
          hardLetter("k", "KeyK"),
          "answer",
          acknowledgedEdits,
          settle,
        ]);
        const marks = pageFrames(wireOf(world));
        expect(marks.indexOf("pointer down")).toBeGreaterThan(
          marks.indexOf("textEdit field-1"),
        );
        expect(pointersOf(world)).toEqual(["B"]);
        expect(marks.slice(-1)).toEqual(["text k"]);
        expect(
          wireOf(world).filter(
            (frame) => frame.kind === "textEdit" && frame.text.includes("k"),
          ),
        ).toEqual([]);
        expect(timesTold(world.mounted.fieldConflicts)).toBe(0);
      });
    },
  );
});

const SECOND_NATIVE_FINGER = {
  ...NATIVE_FINGER,
  pointerId: 10,
  isPrimary: false,
  clientX: TAP.clientX + 60,
} as const;
const FAR = { clientX: TAP.clientX + 40, clientY: TAP.clientY } as const;
const secondNativeFingerDown: WorldStep = ({ mounted }) => {
  fireEvent.pointerDown(mounted.overlay, {
    ...SECOND_NATIVE_FINGER,
    buttons: 1,
  });
};
const secondNativeFingerUp: WorldStep = ({ mounted }) => {
  fireEvent.pointerUp(mounted.overlay, { ...SECOND_NATIVE_FINGER, buttons: 0 });
};
const nativeFingerMovesFar: WorldStep = ({ mounted }) => {
  fireEvent.pointerMove(mounted.overlay, {
    ...NATIVE_FINGER,
    ...FAR,
    buttons: 1,
  });
};
const nativeFingerUpFar: WorldStep = ({ mounted }) => {
  fireEvent.pointerUp(mounted.overlay, {
    ...NATIVE_FINGER,
    ...FAR,
    buttons: 0,
  });
};
const nativeFingerCancelled: WorldStep = ({ mounted }) => {
  fireEvent.pointerCancel(mounted.overlay, NATIVE_FINGER);
};

/** A native contact that is no press: it cannot move the page's focus. */
const INERT_CONTACTS: ReadonlyArray<{
  readonly name: string;
  readonly steps: readonly WorldStep[];
  /** The contact's frames when nothing drops them, by type. */
  readonly pointers: readonly string[];
}> = [
  {
    name: "a touch the platform cancels",
    steps: [nativeFingerDown, nativeFingerCancelled],
    pointers: ["touchStart", "touchCancel"],
  },
  {
    name: "a swipe that lifts",
    steps: [nativeFingerDown, nativeFingerMovesFar, nativeFingerUpFar],
    pointers: ["touchStart", "touchMove", "touchEnd"],
  },
  {
    name: "a swipe whose travel past the slop comes only at the lift",
    steps: [nativeFingerDown, nativeFingerUpFar],
    pointers: ["touchStart", "touchMove", "touchEnd"],
  },
  {
    name: "a completed two-finger pinch",
    steps: [
      nativeFingerDown,
      secondNativeFingerDown,
      nativeFingerUp,
      secondNativeFingerUp,
    ],
    pointers: ["touchStart", "touchStart", "touchEnd", "touchEnd"],
  },
];

describe("a same-document URL update with a native contact that is no press held", () => {
  const [, nativeTouch] = PRESS_KINDS;
  const KEYS = [
    {
      how: "a soft-keyboard insertion",
      type: (letter: string): WorldStep => softInsertion(letter),
    },
    {
      how: "a hardware key",
      type: (letter: string): WorldStep =>
        hardLetter(letter, `Key${letter.toUpperCase()}`),
    },
  ] as const;
  /** The letters that reached the page in order, whether sent as keys or as edits. */
  const lettersOf = (world: ScheduleWorld): string[] =>
    parseWire(wireOf(world)).units.flatMap((unit) =>
      unit.input === "letter" ? [unit.identity] : [],
    );
  const LETTERS = ["letter:x", "letter:y", "letter:k", "letter:j"];
  /** Every read and edit on the wire is of field A. */
  const onlyFieldA = (world: ScheduleWorld): void => {
    expect(
      wireOf(world).flatMap((frame) =>
        frame.kind === "textRead" || frame.kind === "textEdit"
          ? [frame.targetToken]
          : [],
      ),
    ).not.toContain("field-2");
  };

  describe.each(INERT_CONTACTS)("$name", ({ steps, pointers }) => {
    it.each(KEYS)(
      "$how: y goes once, k and j go as A's edits in order, the contact reaches no page and nothing is told",
      ({ type }) => {
        const world = playWorld(nativeTouch, "honoured", [
          urlUpdate(SEARCH_URL),
          hardLetter("x", "KeyX"),
          hardLetter("y", "KeyY"),
          ...steps,
          urlUpdate(SEARCH_URL_UPDATED),
          "answer",
          acknowledgedEdits,
          type("k"),
          settle,
          type("j"),
          settle,
        ]);
        expect(lettersOf(world)).toEqual(LETTERS);
        onlyFieldA(world);
        expect(pressFramesOf(world)).toEqual([]);
        expect(timesTold(world.mounted.fieldConflicts)).toBe(0);
        runSteps(world, ["pressC", settle]);
        expect(pointersOf(world)).toEqual(["C"]);
      },
    );

    it.each(KEYS)(
      "$how: with no URL update the contact goes, then k and j go as A's edits in order",
      ({ type }) => {
        const world = playWorld(nativeTouch, "honoured", [
          urlUpdate(SEARCH_URL),
          hardLetter("x", "KeyX"),
          hardLetter("y", "KeyY"),
          ...steps,
          "answer",
          acknowledgedEdits,
          type("k"),
          settle,
          type("j"),
          settle,
        ]);
        expect(lettersOf(world)).toEqual(LETTERS);
        onlyFieldA(world);
        expect(
          pressFramesOf(world).flatMap((frame) =>
            frame.kind === "pointer" ? [frame.type] : [],
          ),
        ).toEqual(pointers);
        expect(timesTold(world.mounted.fieldConflicts)).toBe(0);
      },
    );
  });

  describe("a pinch still in progress at the update", () => {
    it.each(KEYS)(
      "$how: both fingers down, no loss, k and j go as A's edits in order, and lifting them sends nothing",
      ({ type }) => {
        const world = playWorld(nativeTouch, "honoured", [
          urlUpdate(SEARCH_URL),
          hardLetter("x", "KeyX"),
          hardLetter("y", "KeyY"),
          nativeFingerDown,
          secondNativeFingerDown,
          urlUpdate(SEARCH_URL_UPDATED),
          "answer",
          acknowledgedEdits,
          type("k"),
          settle,
          type("j"),
          settle,
          nativeFingerUp,
          secondNativeFingerUp,
          settle,
        ]);
        expect(lettersOf(world)).toEqual(LETTERS);
        onlyFieldA(world);
        expect(pressFramesOf(world)).toEqual([]);
        expect(timesTold(world.mounted.fieldConflicts)).toBe(0);
      },
    );
  });
});

const touchFinger = (pointerId: number) =>
  ({
    pointerId,
    pointerType: "touch",
    isPrimary: true,
    ...TAP,
    button: 0,
  }) as const;
const translatedFingerDown: WorldStep = ({ mounted }) => {
  fireEvent.pointerDown(mounted.overlay, { ...touchFinger(5), buttons: 1 });
};
const mouseDown: WorldStep = ({ mounted }) => {
  fireEvent.pointerDown(mounted.overlay, {
    pointerId: 1,
    clientX: TAP.clientX,
    clientY: TAP.clientY,
    button: 0,
    buttons: 1,
    detail: 1,
  });
};
const secondMouseDown: WorldStep = ({ mounted }) => {
  fireEvent.pointerDown(mounted.overlay, {
    pointerId: 1,
    clientX: SECOND_TAP.clientX,
    clientY: SECOND_TAP.clientY,
    button: 0,
    buttons: 1,
    detail: 1,
  });
};
const mouseUp: WorldStep = ({ mounted }) => {
  fireEvent.pointerUp(mounted.overlay, {
    pointerId: 1,
    clientX: SECOND_TAP.clientX,
    clientY: SECOND_TAP.clientY,
    button: 0,
    buttons: 0,
    detail: 1,
  });
};
const claimEnds: Record<string, readonly WorldStep[]> = {
  revoked: [
    ({ mounted }) => {
      mounted.controller.noteArmDisplaced();
    },
  ],
  "the stream lost and redialled": [dropStream, reopenStreamStep],
  "watch-only": [
    ({ mounted }) => {
      mounted.controller.setInputEnabled(false);
      mounted.controller.setInputEnabled(true);
    },
  ],
  "pointers abandoned": [
    ({ mounted }) => {
      mounted.controller.abandonPointers();
    },
  ],
};

const TRANSLATED_KIND = PRESS_KINDS[0];
const NATIVE_KIND = PRESS_KINDS[1];

interface DroppedPress {
  readonly name: string;
  readonly kind: PressKind;
  readonly steps: readonly WorldStep[];
  /** What the person does next, and the presses that then are on the wire. */
  readonly freshPress: readonly WorldStep[];
  readonly pointersAfter: readonly string[];
  readonly olderHost: boolean;
  /** Whether two letters are typed first, so the press waits in the grant queue. */
  readonly heldBehindTyping: boolean;
}

/** Typing held in the field queue, so a press made behind it waits in the grant queue. */
const HELD_BEHIND: WorldStep[] = [
  hardLetter("x", "KeyX"),
  hardLetter("y", "KeyY"),
];

const DROPPED_PRESSES: readonly DroppedPress[] = [
  {
    name: "a mouse press held on an older host when the URL changes",
    kind: TRANSLATED_KIND,
    steps: [mouseDown, urlUpdate("https://example.test/b")],
    freshPress: ["pressC", settle],
    pointersAfter: ["C"],
    olderHost: true,
    heldBehindTyping: true,
  },
  ...(
    [
      ["a translated finger", TRANSLATED_KIND, translatedFingerDown],
      ["a native finger", NATIVE_KIND, nativeFingerDown],
    ] as const
  ).flatMap(([finger, kind, down]) =>
    Object.entries(claimEnds).map(([end, steps]): DroppedPress => ({
      name: `${finger} still down when the claim ends: ${end}`,
      kind,
      steps: [down, ...steps],
      freshPress: ["pressC", settle],
      pointersAfter: ["C"],
      olderHost: false,
      heldBehindTyping: false,
    })),
  ),
  {
    name: "a tap refused at replay because a newer frame was presented, on an older host",
    kind: TRANSLATED_KIND,
    steps: ["pressB", freshFrame],
    freshPress: ["pressC", settle],
    pointersAfter: ["C"],
    olderHost: true,
    heldBehindTyping: true,
  },
  {
    name: "a native first finger that maps to no painted frame",
    kind: NATIVE_KIND,
    steps: [
      ({ mounted }) => {
        mounted.controller.retirePresentedFrame();
      },
      nativeFingerDown,
      nativeFingerUp,
      freshFrame,
    ],
    freshPress: ["pressC", settle],
    pointersAfter: ["C"],
    olderHost: false,
    heldBehindTyping: false,
  },
  {
    name: "a second press on the button while its first press is still held",
    kind: TRANSLATED_KIND,
    steps: [mouseDown, secondMouseDown],
    freshPress: [mouseUp, "pressC", settle],
    pointersAfter: ["B", "C"],
    olderHost: false,
    heldBehindTyping: true,
  },
  {
    name: "a press lost first, then a cancelled native contact dropped at the update",
    kind: NATIVE_KIND,
    steps: [
      ({ mounted }) => {
        mounted.controller.retirePresentedFrame();
      },
      nativeFingerDown,
      nativeFingerUp,
      freshFrame,
      nativeFingerDown,
      nativeFingerCancelled,
      urlUpdate(SEARCH_URL_UPDATED),
    ],
    freshPress: ["pressC", settle],
    pointersAfter: ["C"],
    olderHost: false,
    heldBehindTyping: true,
  },
  {
    name: "a second press on a held button lost first, then a swipe dropped at the update",
    kind: NATIVE_KIND,
    steps: [
      mouseDown,
      secondMouseDown,
      nativeFingerDown,
      nativeFingerMovesFar,
      nativeFingerUpFar,
      urlUpdate(SEARCH_URL_UPDATED),
    ],
    freshPress: [mouseUp, "pressC", settle],
    pointersAfter: ["B", "C"],
    olderHost: false,
    heldBehindTyping: true,
  },
];

describe("after a press is dropped, typing is refused until a fresh press reaches the page", () => {
  it.each(DROPPED_PRESSES)(
    "$name",
    ({
      kind,
      steps,
      freshPress,
      pointersAfter,
      olderHost,
      heldBehindTyping,
    }) => {
      const world = newWorld(kind, "honoured");
      if (olderHost) world.mounted.setHostJudgesStalePress(false);
      runSteps(world, [
        urlUpdate(SEARCH_URL),
        ...(heldBehindTyping ? HELD_BEHIND : [hardLetter("x", "KeyX")]),
        ...steps,
        hardLetter("k", "KeyK"),
        "answer",
        acknowledgedEdits,
        settle,
      ]);
      expect(
        wireOf(world).filter((frame) => carriesCharacter(frame, "k")),
      ).toEqual([]);
      expect(timesTold(world.mounted.fieldConflicts)).toBe(1);
      runSteps(world, freshPress);
      expect(pointersOf(world)).toEqual(pointersAfter);
      const mark = world.mounted.sent.length;
      runSteps(world, ["letterM", settle]);
      expect(
        world.mounted.sent
          .slice(mark)
          .filter((frame) => carriesCharacter(frame, "m")).length,
      ).toBeGreaterThan(0);
    },
  );
});

describe("input that is not a dropped press keeps typing admitted", () => {
  const pinch: WorldStep = ({ mounted }) => {
    expect(mounted.controller.cancelTouchForPinch(5)).toBe(true);
  };
  const CONTROLS: ReadonlyArray<{
    readonly name: string;
    readonly kind: PressKind;
    readonly steps: readonly WorldStep[];
    /** The pointer frames that reach the wire, by type. */
    readonly pointers: readonly string[];
  }> = [
    {
      name: "access falling to none and returning with a tap held: the tap goes",
      kind: TRANSLATED_KIND,
      steps: [...HELD_BEHIND, "pressB", "accessNone", "accessAll"],
      pointers: ["down", "up"],
    },
    {
      name: "a page dialog opening and closing with a tap held: the tap goes",
      kind: TRANSLATED_KIND,
      steps: [
        ...HELD_BEHIND,
        "pressB",
        ({ mounted }) => {
          mounted.controller.setActiveDialog(pageDialog(1));
        },
        ({ mounted }) => {
          mounted.controller.setActiveDialog(null);
        },
      ],
      pointers: ["down", "up"],
    },
    {
      name: "a pinch taking over a translated touch",
      kind: TRANSLATED_KIND,
      steps: [hardLetter("x", "KeyX"), translatedFingerDown, pinch],
      pointers: [],
    },
    {
      name: "a platform pointercancel on a translated touch",
      kind: TRANSLATED_KIND,
      steps: [
        hardLetter("x", "KeyX"),
        translatedFingerDown,
        ({ mounted }) => {
          fireEvent.pointerCancel(mounted.overlay, touchFinger(5));
        },
      ],
      pointers: [],
    },
    {
      name: "a native finger that travelled past the slop when the pointers are abandoned",
      kind: NATIVE_KIND,
      steps: [
        hardLetter("x", "KeyX"),
        nativeFingerDown,
        nativeFingerMovesFar,
        ...claimEnds["pointers abandoned"],
      ],
      pointers: ["touchStart", "touchMove", "touchCancel"],
    },
    {
      name: "a second finger down when the pointers are abandoned",
      kind: NATIVE_KIND,
      steps: [
        hardLetter("x", "KeyX"),
        nativeFingerDown,
        secondNativeFingerDown,
        ...claimEnds["pointers abandoned"],
      ],
      pointers: ["touchStart", "touchStart", "touchCancel"],
    },
    {
      name: "a native touchcancel",
      kind: NATIVE_KIND,
      steps: [
        hardLetter("x", "KeyX"),
        nativeFingerDown,
        ({ mounted }) => {
          fireEvent.pointerCancel(mounted.overlay, NATIVE_FINGER);
        },
      ],
      pointers: ["touchStart", "touchCancel"],
    },
  ];

  it.each(CONTROLS)(
    "$name: typing after it goes and nothing is told",
    (control) => {
      const world = newWorld(control.kind, "honoured");
      runSteps(world, [
        urlUpdate(SEARCH_URL),
        ...control.steps,
        hardLetter("k", "KeyK"),
        "answer",
        acknowledgedEdits,
        settle,
      ]);
      expect(
        wireOf(world).filter((frame) => carriesCharacter(frame, "k")).length,
      ).toBeGreaterThan(0);
      expect(timesTold(world.mounted.fieldConflicts)).toBe(0);
      expect(
        pressFramesOf(world).flatMap((frame) =>
          frame.kind === "pointer" ? [frame.type] : [],
        ),
      ).toEqual(control.pointers);
    },
  );
});
