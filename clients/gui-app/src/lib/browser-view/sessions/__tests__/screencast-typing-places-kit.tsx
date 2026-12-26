import { fireEvent } from "@testing-library/react";
import { expect, vi } from "vitest";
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
  presentedAt,
  type MountedController,
  textFocusFrame,
} from "@/lib/browser-view/sessions/__tests__/screencast-controller-harness";

export type TextField = Extract<
  BrowserScreencastServerFrame,
  { kind: "textField" }
>;

/** The access that takes the page away from text: the edge a hold starts at. */
export type Edge = "navigation" | "none";
export const EDGES = ["navigation", "none"] as const;

export function field(overrides: Partial<TextField>): TextField {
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

export function insert(data: string, inputType: string): InputEvent {
  return new InputEvent("input", {
    bubbles: true,
    cancelable: true,
    inputType,
    data,
  });
}

export function coarsePointer(): void {
  const original = window.matchMedia.bind(window);
  vi.spyOn(window, "matchMedia").mockImplementation((query) => ({
    ...original(query),
    matches: query === "(pointer: coarse)",
  }));
}

/** The frames that carry typing, in the order they were sent. */
export function typingFrames(
  sent: readonly BrowserScreencastClientFrame[],
): string[] {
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
export function timesTold(conflicts: readonly boolean[]): number {
  return conflicts.filter((shown, index) => shown && !conflicts[index - 1])
    .length;
}

export function press(
  mounted: MountedController,
  key: string,
  code: string,
  down: boolean,
): void {
  if (down) fireEvent.keyDown(mounted.imeInput, { key, code });
  else fireEvent.keyUp(mounted.imeInput, { key, code });
}

export function tap(
  mounted: MountedController,
  key: string,
  code: string,
): void {
  press(mounted, key, code, true);
  press(mounted, key, code, false);
}

export function typeIme(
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
export function wordUpdate(mounted: MountedController, text: string): void {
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
export function physical(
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
export function lift(mounted: MountedController, edge: Edge): void {
  if (edge === "none") mounted.controller.setInputAccess("navigation");
  mounted.controller.setInputAccess("all");
}

/** A phone with a mirrored field holding `a`, caret after it. */
export function mirroredPhoneOf(snapshot: TextField): MountedController {
  coarsePointer();
  const mounted = mountController(undefined);
  mounted.controller.noteTextFieldReady(true);
  mounted.imeInput.focus();
  armViaGesture(mounted, 1);
  mounted.controller.notePresentedFrame(presentedAt(1));
  mounted.controller.noteTextField(snapshot);
  return mounted;
}

export function mirroredPhone(): MountedController {
  return mirroredPhoneOf(
    field({ text: "a", selectionStart: 1, selectionEnd: 1, sampleSeq: 1 }),
  );
}

/** The keyboard closes and a settled tap on an editable field focuses it again. */
export function refocusViaTap(
  mounted: MountedController,
  documentRevision: number,
): void {
  const { controller, sent } = mounted;
  const report = (settledTapId: number | null): void =>
    controller.noteTextFocus(
      textFocusFrame({
        armEpoch: null,
        documentRevision,
        settledTapId,
        editable: true,
      }),
    );
  report(null);
  controller.setVisible(true);
  fireTap(mounted.overlay, { clientX: 200, clientY: 300 });
  const up = sent.findLast(
    (frame) => frame.kind === "pointer" && frame.type === "up",
  );
  if (up?.kind !== "pointer" || up.focusTapId === undefined)
    throw new Error("the release carried no focus tap id");
  report(up.focusTapId);
  answerFocusProbe(mounted);
}

/**
 * The page applies the one probe read that follows a press: its focus stayed
 * in A. With no mirrored field there is no probe to answer.
 */
export function answerFocusProbe(mounted: MountedController): void {
  const probe = mounted.sent.findLast((frame) => frame.kind === "textRead");
  if (probe?.kind !== "textRead") return;
  mounted.controller.noteTextField(
    field({
      text: "a",
      selectionStart: 1,
      selectionEnd: 1,
      sampleSeq: 2,
      appliedSeq: probe.editSeq,
    }),
  );
}

export const TAP = { clientX: 200, clientY: 300 } as const;
export const SECOND_TAP = { clientX: 600, clientY: 300 } as const;

export type PressAt = (
  mounted: MountedController,
  point: { readonly clientX: number; readonly clientY: number },
) => void;

export interface PressKind {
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

export function nativeTouchPhone(): MountedController {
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

export function nativeContact(point: Parameters<PressAt>[1]) {
  return {
    pointerId: 9,
    pointerType: "touch",
    isPrimary: true,
    ...point,
    button: 0,
  } as const;
}

export const nativeTap: PressAt = (mounted, point) => {
  const touch = nativeContact(point);
  fireEvent.pointerDown(mounted.overlay, { ...touch, buttons: 1 });
  fireEvent.pointerUp(mounted.overlay, { ...touch, buttons: 0 });
};

export const PRESS_KINDS: readonly PressKind[] = [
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
      refocusViaTap(mounted, 1);
      return mounted;
    },
    press: (mounted, point) => fireTap(mounted.overlay, point),
    tap: (mounted, point) => fireTap(mounted.overlay, point),
    movesFocus: true,
    native: false,
    dropsOnUrlUpdate: false,
  },
];

export type ScheduleEvent =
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
export type NamedEvent =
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
  | "urlUpdate"
  | "heldPicture"
  | "pictureBack";

export type PressInput = "pressB" | "pressC";
export type PersonInput = "letter" | "nontext" | "backspace" | PressInput;

export function isPress(input: PersonInput | null): input is PressInput {
  return input === "pressB" || input === "pressC";
}

/** Whether an event is something the person did, not something the page did. */
export function personInputOf(event: NamedEvent): PersonInput | null {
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
export const LETTER_CHARACTER: Partial<Record<NamedEvent, string>> = {
  letter: "k",
  imeLetter: "k",
  letterM: "m",
  letterX: "x",
  imeLetterX: "x",
};

/** Whether a frame carries `character`: a key with its code, or text with it. */
export function carriesCharacter(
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
export type TypedIdentity =
  | { readonly kind: "character"; readonly character: string }
  | { readonly kind: "backspace" };

export function codeOfTyped(typed: TypedIdentity): string {
  return typed.kind === "backspace"
    ? "Backspace"
    : `Key${typed.character.toUpperCase()}`;
}

/** Whether a frame is an edit of field A that carries what `typed` stands for. */
export function editsFieldAWith(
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
export function readBelongsToKey(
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
export function typeLetter(
  mounted: MountedController,
  key: string,
  code: string,
): void {
  const value = `${mounted.imeInput.value}${key}`;
  physical(mounted, { key, code, value, caret: value.length });
}

export function loseStream(mounted: MountedController): void {
  mounted.controller.noteStreamLost(true);
  mounted.controller.retirePresentedFrame();
}

export function presentFrame(
  mounted: MountedController,
  sequence: number,
): void {
  const run = mounted.controller.noteFrameArrived(sequence, FRAME_METADATA);
  mounted.controller.notePresentedFrame({ sequence, run });
}

/** The stream is redialled and paints; returns the arm that resumes the field. */
export function reopenStream(
  mounted: MountedController,
): ScreencastArmRequest | null {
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
export type HostAnswer = "honoured" | "declined" | "revoked" | "silent";
export type Holder = "this viewer" | "another viewer";

/**
 * The host as the schedule sees it: who holds the tab, the arms it has
 * answered, and the samples it owes the holder. Samples reach this viewer only
 * while it holds the tab; a press that carries a contender's epoch takes it.
 */
export interface ScheduleWorld {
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
  /** Each sample delivered: how much wire there was, and the operations it answers. */
  readonly answers: Array<{
    readonly at: number;
    readonly applied: number;
    readonly refused: number | null;
    /** The arm the answer arrived on: a redial starts the numbering again. */
    readonly armEpoch: number | null;
  }>;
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

export function newWorld(kind: PressKind, answer: HostAnswer): ScheduleWorld {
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
    answers: [],
    kind,
    pressesMade: [],
    pressesLost: new Set(),
    pressesDropped: new Set(),
    textBlockedAt: null,
  };
}

/** The frames the phone sent since the schedule began. */
export function wireOf(world: ScheduleWorld): BrowserScreencastClientFrame[] {
  return world.mounted.sent.slice(world.baseline);
}

export function samplesFor(
  world: ScheduleWorld,
  overrides: Partial<TextField>,
) {
  const sampleSeq = world.nextSample;
  world.nextSample += 1;
  return field({ ...overrides, sampleSeq });
}

/** The made presses not dropped, earliest first. */
export function livePresses(world: ScheduleWorld): number[] {
  return world.pressesMade
    .map((_, index) => index)
    .filter(
      (index) =>
        !world.pressesLost.has(index) && !world.pressesDropped.has(index),
    );
}

/** The made presses not yet sent and not dropped, earliest first. */
export function unsentPresses(world: ScheduleWorld): number[] {
  return livePresses(world).slice(pressesSentOf(world));
}

/**
 * A claim ended: what was held for it is dropped. A press is lost and closes
 * typing; a contact that could not tap leaves nothing behind.
 */
export function endClaim(world: ScheduleWorld): void {
  const unsent = unsentPresses(world);
  if (world.kind.movesFocus) {
    if (unsent.length > 0) world.textBlockedAt = world.pressesMade.length;
    for (const index of unsent) world.pressesLost.add(index);
  } else {
    for (const index of unsent) world.pressesDropped.add(index);
  }
}

/** Whether text typed now is dropped: a press that never reached the page was discarded. */
export function textBlocked(world: ScheduleWorld): boolean {
  return (
    world.textBlockedAt !== null &&
    world.pressesMade.length === world.textBlockedAt
  );
}

export function holdsTab(world: ScheduleWorld): boolean {
  return world.holder === "this viewer";
}

/** A sample reaches the viewer only while it holds the tab. */
export function deliverSample(world: ScheduleWorld, sample: TextField): void {
  if (!holdsTab(world)) return;
  world.fieldText.set(sample.targetToken ?? "", sample.text);
  world.answers.push({
    at: wireOf(world).length,
    applied: sample.appliedSeq,
    refused: sample.refusedSeq,
    armEpoch: world.mounted.controller.activeArmEpoch(),
  });
  world.mounted.controller.noteTextField(sample);
}

/** The page's answer to a sent edit: its field after the edit, named by the edit's number. */
export function answerNextEdit(world: ScheduleWorld): boolean {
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

export function textReadsOf(world: ScheduleWorld) {
  return wireOf(world).flatMap((frame) =>
    frame.kind === "textRead" ? [frame] : [],
  );
}

export const BASE_TEXT: Readonly<Record<string, string>> = {
  "field-1": "a",
  "field-2": "z",
  "field-3": "y",
};

/** The text a field holds once every key sent before `read` has landed in it. */
export function textAfterKeys(
  world: ScheduleWorld,
  read: Extract<BrowserScreencastClientFrame, { kind: "textRead" }>,
): string {
  const base = BASE_TEXT[read.targetToken] ?? "";
  // The read saw only what was on the wire ahead of it.
  const prefix = wireOf(world).slice(0, wireOf(world).indexOf(read));
  // A field B takes only the characters typed after the press that focused it.
  const from = read.targetToken === "field-1" ? -1 : lastPressEnd(prefix);
  const typed = prefix.flatMap((frame, index) =>
    index > from && frame.kind === "keyboard" && frame.type === "char"
      ? [frame.code.slice(3).toLowerCase()]
      : [],
  );
  return `${base}${typed.join("")}`;
}

/** The page's answer to the last read it was sent: its field after the edit. */
export function deliverAnswer(world: ScheduleWorld): void {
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
export function fieldAAsSent(world: ScheduleWorld): {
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
export function deliverFirstSample(world: ScheduleWorld): void {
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

/** A read or edit the phone sent, where it is on the wire and how it is numbered. */
export interface SentOperation {
  readonly index: number;
  readonly editSeq: number;
  readonly armEpoch: number;
  readonly targetToken: string;
  /** A read that follows no key of its own: a probe of focus. */
  readonly probe: boolean;
}

export function sentOperations(
  wire: readonly BrowserScreencastClientFrame[],
): SentOperation[] {
  const probes = new Set(focusProbesOf(wire));
  return wire.flatMap((frame, index) =>
    frame.kind === "textRead" || frame.kind === "textEdit"
      ? [
          {
            index,
            editSeq: frame.editSeq,
            armEpoch: frame.armEpoch,
            targetToken: frame.targetToken,
            probe: probes.has(frame),
          },
        ]
      : [],
  );
}

/**
 * Whether the page's answer credits an operation as the host does: the
 * operation was sent before the answer, on the same arm, with no refusal in
 * between that started the numbering again, and the answer names its number
 * (applied up to it, or refused at it).
 */
export function answerCovers(
  world: ScheduleWorld,
  answer: ScheduleWorld["answers"][number],
  operation: SentOperation,
): boolean {
  if (operation.index >= answer.at) return false;
  if (operation.armEpoch !== answer.armEpoch) return false;
  const restarted = world.answers.some(
    (other) =>
      other !== answer &&
      other.refused !== null &&
      other.at > operation.index &&
      other.at < answer.at,
  );
  if (restarted) return false;
  return (
    answer.applied >= operation.editSeq || answer.refused === operation.editSeq
  );
}

function isAnswered(world: ScheduleWorld, operation: SentOperation): boolean {
  return world.answers.some((answer) => answerCovers(world, answer, operation));
}

/** The wire index where the latest press that landed ended: -1 when none did. */
function lastPressEnd(wire: readonly BrowserScreencastClientFrame[]): number {
  return parseWire(wire).units.reduce(
    (end, unit) =>
      isPress(unit.input) && unit.focuses ? Math.max(end, unit.end) : end,
    -1,
  );
}

/**
 * What the page refuses when focus moved to `token`: the first operation
 * sent since the press that names another field, which nothing has answered.
 * The host refuses that one and drops every later one until the sample.
 */
function firstRefusedOperation(
  world: ScheduleWorld,
  token: string,
): number | null {
  const landed = lastPressEnd(wireOf(world));
  // With no press behind it, the page's own script moved focus at a moment the
  // wire does not show, so no operation is known to have followed it.
  if (landed < 0) return null;
  const first = sentOperations(wireOf(world)).find(
    (operation) =>
      operation.index > landed &&
      operation.targetToken !== token &&
      operation.armEpoch === world.mounted.controller.activeArmEpoch() &&
      !isAnswered(world, operation),
  );
  return first === undefined ? null : first.editSeq;
}

/**
 * What the page applied before the press moved its focus: the highest number
 * sent ahead of the press since the numbering last started, on this arm.
 */
function appliedBeforePress(world: ScheduleWorld): number {
  const landed = lastPressEnd(wireOf(world));
  const restart = world.answers.findLast((answer) => answer.refused !== null);
  const from = restart === undefined ? 0 : restart.at;
  const arm = world.mounted.controller.activeArmEpoch();
  return sentOperations(wireOf(world)).reduce(
    (highest, operation) =>
      operation.index >= from &&
      operation.index < landed &&
      operation.armEpoch === arm
        ? Math.max(highest, operation.editSeq)
        : highest,
    0,
  );
}

function boundarySample(
  world: ScheduleWorld,
  token: string,
  text: string,
): void {
  const refusedSeq = firstRefusedOperation(world, token);
  deliverSample(
    world,
    samplesFor(world, {
      targetToken: token,
      text,
      selectionStart: text.length,
      selectionEnd: text.length,
      appliedSeq: refusedSeq === null ? 0 : appliedBeforePress(world),
      refusedSeq,
    }),
  );
}

export function deliverBoundarySample(world: ScheduleWorld): void {
  if (holdsTab(world)) world.boundarySampled = true;
  boundarySample(world, "field-2", "z");
}

/**
 * The host's answer to the resume arm, the way the session hook applies it:
 * a revocation counts only for an epoch the controller still names.
 */
export function answerResume(world: ScheduleWorld): boolean {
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
export function answerArms(world: ScheduleWorld): boolean {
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
export function takeTab(world: ScheduleWorld): boolean {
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

export function pressReached(world: ScheduleWorld, press: PressInput): boolean {
  return parseWire(wireOf(world)).units.some(
    (unit) => unit.input === press && unit.focuses,
  );
}

export function deliverSecondBoundarySample(world: ScheduleWorld): void {
  if (holdsTab(world)) world.secondBoundarySampled = true;
  boundarySample(world, "field-3", "y");
}

/** The samples the holder is owed: A's first, a read's answer, B's after a press at B. */
export function deliverOwed(world: ScheduleWorld): boolean {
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
export function settle(world: ScheduleWorld): void {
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

export function dropStream(world: ScheduleWorld): void {
  endClaim(world);
  loseStream(world.mounted);
}

/** The stream redials; another viewer holds the tab when the host's answer is a revocation. */
export function reopenStreamStep(world: ScheduleWorld): void {
  const resume = reopenStream(world.mounted);
  world.resumeEpoch = resume === null ? null : resume.armEpoch;
  world.resumeAnswered = false;
  if (world.answer === "revoked") world.holder = "another viewer";
}

export const SCHEDULE_ACTIONS: Record<
  NamedEvent,
  (world: ScheduleWorld) => void
> = {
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
  // The held picture: input is held back while the page stays navigable.
  heldPicture: (world) => {
    world.accessNone = true;
    world.mounted.controller.setInputAccess("navigation");
  },
  pictureBack: (world) => {
    world.accessNone = false;
    world.mounted.controller.setInputAccess("all");
  },
  reconnect: (world) => {
    dropStream(world);
    reopenStreamStep(world);
  },
};

export interface WireUnit {
  readonly input: PersonInput;
  /** The kind plus what makes it that one: a letter's character, a key's code. */
  readonly identity: string;
  /** The wire index of the unit's first and last frame. */
  readonly start: number;
  readonly end: number;
  /** Whether the unit is a press that could tap: a tap, a click, or a one-finger touch that stayed. */
  readonly focuses: boolean;
}

export interface ParsedWire {
  readonly units: WireUnit[];
  /** A frame the wire carries twice, or a press, key or touch left open. */
  readonly faults: string[];
}

export function inputOfCode(code: string): PersonInput | null {
  if (/^Key[A-Z]$/.test(code)) return "letter";
  if (code === "Backspace") return "backspace";
  if (code === "Tab" || code === "ArrowLeft") return "nontext";
  return null;
}

/** What identifies the key with `code` among the inputs of its kind. */
export function identityOfCode(code: string, input: PersonInput): string {
  if (input === "letter") return `letter:${code.slice(3).toLowerCase()}`;
  if (input === "nontext") return `nontext:${code}`;
  return input;
}

/** The identity of the input an event stands for, if it stands for one. */
export function identityOfEvent(event: NamedEvent): string | null {
  const character = LETTER_CHARACTER[event];
  if (character !== undefined) return `letter:${character}`;
  if (event === "nontext") return "nontext:Tab";
  if (event === "arrowLeft") return "nontext:ArrowLeft";
  return personInputOf(event);
}

export interface WireReading {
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
export function readSequence(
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

export type OpenPress = NonNullable<WireReading["open"]>;

export function openPress(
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
export function closePress(reading: WireReading, index: number): void {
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

export function readTouch(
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
    if (!open.touchIds.delete(touchId))
      reading.faults.push(`touchEnd for a finger not down at ${index}`);
    open.fingers = open.touchIds.size;
    if (open.fingers === 0) closePress(reading, index);
  }
}

export function inputAt(frame: { readonly normalizedX: number }): PressInput {
  return frame.normalizedX < 0.5 ? "pressB" : "pressC";
}

export function readPointer(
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

export function readKey(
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
  } else if (chars === 0 && inputOfCode(frame.code) === "letter") {
    reading.faults.push(`${frame.code} released with no char at ${index}`);
  }
}

/** A numbered edit is one input: its text is a letter, its deletion a Backspace. */
export function readEdit(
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
export function parseWire(
  wire: readonly BrowserScreencastClientFrame[],
): ParsedWire {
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
export function matchMade(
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
export interface ScheduleRun {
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

export function pressesSentOf(world: ScheduleWorld): number {
  return parseWire(wireOf(world)).units.filter((unit) => isPress(unit.input))
    .length;
}

/**
 * A Tab that reaches the page ends a lost press, as a press does; one made
 * while a press is still unsent waits behind it.
 */
function endBlockAtTab(world: ScheduleWorld, event: NamedEvent): void {
  if (event === "nontext" && unsentPresses(world).length === 0)
    world.textBlockedAt = null;
}

export function runSchedule(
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
    endBlockAtTab(world, event);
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
export const FRESH_TAP = { clientX: 700, clientY: 300 } as const;

/**
 * With access returned, the stream open and a picture live, a fresh tap
 * reaches the wire after at most one new arm, as exactly its own frames:
 * anything still held for an ended claim would leave with or before it.
 */
export function expectFreshTapGoes(world: ScheduleWorld): void {
  const before = world.mounted.sent.length;
  world.kind.tap(world.mounted, FRESH_TAP);
  settle(world);
  const after = world.mounted.sent.slice(before);
  expect(
    after.filter((frame) => frame.kind === "arm").length,
  ).toBeLessThanOrEqual(1);
  // The fresh tap's frames, then at most one probe read of the field that is
  // mirrored: none where no field is mirrored any more.
  const marks = pageFrames(after.filter((frame) => frame.kind !== "arm"));
  const own = singlePressMarks(world.kind);
  expect(marks.slice(0, own.length)).toEqual(own);
  const probes = marks.slice(own.length);
  expect(probes.length).toBeLessThanOrEqual(1);
  for (const probe of probes) expect(probe).toMatch(/^textRead field-\d+$/);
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
export function expectOneOrder(
  order: readonly NamedEvent[],
  run: ScheduleRun,
): void {
  expectOrderOnWire(order, run);
  expectFreshTapGoes(run.world);
}

/** The order checks on the wire as it stands: they send nothing, so they can run again after the wire is changed. */
export function expectOrderOnWire(
  order: readonly NamedEvent[],
  run: ScheduleRun,
): void {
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
      event === "heldPicture" ||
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
}

/** Every frame the page received, a press and a read named by what it targets. */
export function pageFrames(
  sent: readonly BrowserScreencastClientFrame[],
): string[] {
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

/** What the page receives for a press after the first one. */
export function singlePressMarks(kind: PressKind): string[] {
  if (kind.native) return ["pointer touchStart", "pointer touchEnd"];
  return ["pointer down", "pointer up"];
}

export function aEditsOf(
  sent: readonly BrowserScreencastClientFrame[],
): BrowserScreencastClientFrame[] {
  return sent.filter(
    (frame) =>
      (frame.kind === "textRead" || frame.kind === "textEdit") &&
      frame.targetToken === "field-1",
  );
}

/**
 * The reads of the mirrored field that probe whether a press, a Tab or a
 * navigation moved focus: a read that is not the one a key sends behind its
 * own character.
 */
export function focusProbesOf(
  sent: readonly BrowserScreencastClientFrame[],
): BrowserScreencastClientFrame[] {
  return sent.filter((frame, index) => {
    if (frame.kind !== "textRead") return false;
    if (index === 0) return true;
    const before = sent[index - 1];
    return !(before.kind === "keyboard" && before.type === "char");
  });
}

/** Reads and edits of A other than focus probes. */
export function aEditsBesidesProbes(
  sent: readonly BrowserScreencastClientFrame[],
): BrowserScreencastClientFrame[] {
  const probes = new Set(focusProbesOf(sent));
  return aEditsOf(sent).filter((frame) => !probes.has(frame));
}

export type WorldStep = NamedEvent | ((world: ScheduleWorld) => void);

export function runSteps(
  world: ScheduleWorld,
  steps: readonly WorldStep[],
): void {
  for (const step of steps) {
    if (typeof step === "function") step(world);
    else SCHEDULE_ACTIONS[step](world);
  }
}

export const requestReload = ({ mounted }: ScheduleWorld): void => {
  mounted.controller.requestNav({ kind: "reload" });
};
export const tabStep = SCHEDULE_ACTIONS.nontext;
export const freshFrame = ({ mounted }: ScheduleWorld): void => {
  presentFrame(mounted, 3);
};

/** The presses that reached the wire, named by where they landed. */
export function pointersOf(world: ScheduleWorld): string[] {
  return parseWire(wireOf(world)).units.flatMap((unit) =>
    isPress(unit.input) && unit.focuses ? [unit.input.slice(-1)] : [],
  );
}
export const beginWordWith =
  (text: string) =>
  ({ mounted }: ScheduleWorld): void => {
    fireEvent.compositionStart(mounted.imeInput);
    if (text !== "") wordUpdate(mounted, text);
  };
export const endWordWith =
  (text: string) =>
  ({ mounted }: ScheduleWorld): void => {
    fireEvent.compositionEnd(mounted.imeInput, { data: text });
  };

export const SEARCH_URL = "https://example.test/?q=a";
export const SEARCH_URL_UPDATED = "https://example.test/?q=ax";

/** The page updates its URL in place: same document, same focus. */
export const urlUpdate =
  (url: string): WorldStep =>
  ({ mounted }) => {
    mounted.controller.noteNavState(url, false);
  };

export const NATIVE_FINGER = {
  pointerId: 9,
  pointerType: "touch",
  isPrimary: true,
  ...TAP,
  button: 0,
} as const;
export const nativeFingerDown: WorldStep = ({ mounted }) => {
  fireEvent.pointerDown(mounted.overlay, { ...NATIVE_FINGER, buttons: 1 });
};
export const nativeFingerUp: WorldStep = ({ mounted }) => {
  fireEvent.pointerUp(mounted.overlay, { ...NATIVE_FINGER, buttons: 0 });
};

/** After a dropped press: a fresh press reaches the page once, and a letter after it goes. */
export function expectFreshPressRestoresTyping(world: ScheduleWorld): void {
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

export const SECOND_NATIVE_FINGER = {
  ...NATIVE_FINGER,
  pointerId: 10,
  isPrimary: false,
  clientX: TAP.clientX + 60,
} as const;
export const FAR = { clientX: TAP.clientX + 40, clientY: TAP.clientY } as const;
export const secondNativeFingerDown: WorldStep = ({ mounted }) => {
  fireEvent.pointerDown(mounted.overlay, {
    ...SECOND_NATIVE_FINGER,
    buttons: 1,
  });
};
export const secondNativeFingerUp: WorldStep = ({ mounted }) => {
  fireEvent.pointerUp(mounted.overlay, { ...SECOND_NATIVE_FINGER, buttons: 0 });
};
export const nativeFingerMovesFar: WorldStep = ({ mounted }) => {
  fireEvent.pointerMove(mounted.overlay, {
    ...NATIVE_FINGER,
    ...FAR,
    buttons: 1,
  });
};
export const nativeFingerUpFar: WorldStep = ({ mounted }) => {
  fireEvent.pointerUp(mounted.overlay, {
    ...NATIVE_FINGER,
    ...FAR,
    buttons: 0,
  });
};
export const nativeFingerCancelled: WorldStep = ({ mounted }) => {
  fireEvent.pointerCancel(mounted.overlay, NATIVE_FINGER);
};

/** A native contact that is no press: it cannot move the page's focus. */
export const INERT_CONTACTS: ReadonlyArray<{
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

/**
 * Every order in which `events` can happen when each `[earlier, later]` pair
 * in `before` holds and `allowed` accepts the whole order. Plain recursion over
 * the events not yet placed whose predecessors all are.
 */
export function validOrders<E extends string>(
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
export function orderRows<E extends string>(
  orders: readonly E[][],
): Array<{ readonly name: string; readonly order: readonly E[] }> {
  return orders.map((order) => ({ name: order.join(" → "), order }));
}

/** Every subset of `events` of `size`, as the order they appear in `events`. */
export function subsetsOf<E>(events: readonly E[], size: number): E[][] {
  if (size === 0) return [[]];
  return events.flatMap((event, index) =>
    subsetsOf(events.slice(index + 1), size - 1).map((rest) => [
      event,
      ...rest,
    ]),
  );
}

/** A native contact that travels past the tap slop and lifts. */
export const nativeDrag: PressAt = (mounted, point) => {
  const touch = nativeContact(point);
  const far = { clientX: point.clientX + 40, clientY: point.clientY };
  fireEvent.pointerDown(mounted.overlay, { ...touch, buttons: 1 });
  fireEvent.pointerMove(mounted.overlay, { ...touch, ...far, buttons: 1 });
  fireEvent.pointerUp(mounted.overlay, { ...touch, ...far, buttons: 0 });
};

/** A native contact the platform cancels. */
export const nativeCancel: PressAt = (mounted, point) => {
  const touch = nativeContact(point);
  fireEvent.pointerDown(mounted.overlay, { ...touch, buttons: 1 });
  fireEvent.pointerCancel(mounted.overlay, touch);
};

/** Native contacts that cannot act as a tap, held and dropped like a press but losing nothing. */
export const [, NATIVE_TAP_KIND] = PRESS_KINDS;
export const INERT_NATIVE_KINDS: readonly PressKind[] = [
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

export const SCHEDULE_EVENTS: readonly ScheduleEvent[] = [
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

export const SCHEDULE_BEFORE: ReadonlyArray<
  readonly [ScheduleEvent, ScheduleEvent]
> = [
  ["letter", "answer"],
  ["reconnect", "grant"],
  ["pressB", "pressC"],
];

export function scheduleOrders(): ScheduleEvent[][] {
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
export function accessOrders(): NamedEvent[][] {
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
export function lossOrders(third: "letterX" | "imeLetterX"): NamedEvent[][] {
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
export function urlOrders(): NamedEvent[][] {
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
export function urlRedialOrders(): NamedEvent[][] {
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

export interface ScheduleRow {
  readonly name: string;
  readonly kind: PressKind;
  readonly answer: HostAnswer;
  readonly order: readonly NamedEvent[];
}

const HOST_ANSWERS: readonly HostAnswer[] = ["honoured", "declined", "revoked"];

function scheduleRowOf(
  kind: PressKind,
  answer: HostAnswer,
  name: string,
  order: readonly NamedEvent[],
): ScheduleRow {
  const [translated] = PRESS_KINDS;
  return {
    name: `${kind === translated ? "" : `${kind.name} · `}${answer} · ${name}`,
    kind,
    answer,
    order,
  };
}

/** Orders over the generic alphabet that never reconnect. */
export function plainScheduleRows(): ScheduleRow[] {
  const [translated] = PRESS_KINDS;
  return orderRows(scheduleOrders())
    .filter(({ order }) => !order.includes("reconnect"))
    .map(({ name, order }) =>
      scheduleRowOf(translated, "honoured", name, order),
    );
}

/**
 * Orders over the generic alphabet that reconnect: the translated tap on every
 * answer (which orders a declined resume changes is not decided here), and
 * each contact that cannot tap where the host honours the resume.
 */
export function redialScheduleRows(): ScheduleRow[] {
  const [translated] = PRESS_KINDS;
  return orderRows(scheduleOrders())
    .filter(({ order }) => order.includes("reconnect"))
    .flatMap(({ name, order }) => [
      ...HOST_ANSWERS.map((answer) =>
        scheduleRowOf(translated, answer, name, order),
      ),
      // A contact that cannot tap never moves the page's focus to B.
      ...(order.includes("sampleB")
        ? []
        : INERT_NATIVE_KINDS.map((kind) =>
            scheduleRowOf(kind, "honoured", name, order),
          )),
    ]);
}

/** Orders where access falls to none and may return. */
export function accessScheduleRows(): ScheduleRow[] {
  const [translated] = PRESS_KINDS;
  return orderRows(accessOrders()).flatMap(({ name, order }) =>
    (["honoured", "revoked"] as const).map((answer) =>
      scheduleRowOf(translated, answer, name, order),
    ),
  );
}

/** Orders where a press is held and lost: a stream loss or a URL update. */
export function lossScheduleRows(): ScheduleRow[] {
  const loss = [
    ...orderRows(lossOrders("letterX")),
    ...orderRows(lossOrders("imeLetterX")),
  ];
  const heldKinds = [...PRESS_KINDS, ...INERT_NATIVE_KINDS];
  const withLoss = heldKinds.flatMap((kind) =>
    loss.flatMap(({ name, order }) =>
      HOST_ANSWERS.map((answer) => scheduleRowOf(kind, answer, name, order)),
    ),
  );
  const withUrl = heldKinds.flatMap((kind) => [
    ...orderRows(urlOrders()).map(({ name, order }) =>
      scheduleRowOf(kind, "honoured", name, order),
    ),
    ...orderRows(urlRedialOrders()).flatMap(({ name, order }) =>
      HOST_ANSWERS.map((answer) => scheduleRowOf(kind, answer, name, order)),
    ),
  ]);
  return [...withLoss, ...withUrl];
}

/**
 * A contact that could not tap costs the person no typing: every letter made
 * once the claim it was held for has ended (a URL update) and, after a lost
 * stream, resumed reaches the page.
 */
export function expectNoTypingLostToInertContact(
  order: readonly NamedEvent[],
  world: ScheduleWorld,
): void {
  const afterGrant =
    order.includes("streamLoss") || order.includes("reconnect");
  const claimEnd = afterGrant
    ? order.indexOf("grant")
    : order.indexOf("urlUpdate");
  const owed = (
    afterGrant && claimEnd === -1 ? [] : order.slice(claimEnd + 1)
  ).flatMap((event) => {
    const character = LETTER_CHARACTER[event];
    return character === undefined ? [] : [`letter:${character}`];
  });
  const reached = parseWire(wireOf(world)).units.map((unit) => unit.identity);
  for (const identity of owed) expect(reached).toContain(identity);
}

export type InertMixEvent =
  | "letter"
  | "letterM"
  | "letterX"
  | "pressB"
  | "streamLoss"
  | "streamOpen"
  | "grant"
  | "swipe"
  | "swipeAgain";

/**
 * Two letters, a tap at B that waits behind them and is lost with the stream,
 * a letter typed after it, the redial and the host's answer, and two inert
 * contacts that can fall anywhere after the first letter: before the loss,
 * while the grant is pending or after it.
 */
export function inertMixOrders(): InertMixEvent[][] {
  const events: InertMixEvent[] = [
    "letter",
    "letterM",
    "pressB",
    "streamLoss",
    "streamOpen",
    "grant",
    "letterX",
    "swipe",
    "swipeAgain",
  ];
  const before: Array<readonly [InertMixEvent, InertMixEvent]> = [
    ["letter", "letterM"],
    ["letterM", "pressB"],
    ["pressB", "streamLoss"],
    ["streamLoss", "streamOpen"],
    ["streamOpen", "grant"],
    ["pressB", "letterX"],
    ["letter", "swipe"],
    ["swipe", "swipeAgain"],
  ];
  return validOrders(events, before, () => true);
}

export function runInertMix(
  gesture: readonly WorldStep[],
  order: readonly InertMixEvent[],
): ScheduleWorld {
  const world = newWorld(NATIVE_TAP_KIND, "honoured");
  const contact: WorldStep = (target) => runSteps(target, gesture);
  const actions: Record<InertMixEvent, WorldStep> = {
    letter: "letter",
    letterM: "letterM",
    letterX: "letterX",
    pressB: "pressB",
    streamLoss: "streamLoss",
    streamOpen: (target) => runSteps(target, ["streamOpen", freshFrame]),
    grant: "grant",
    swipe: contact,
    swipeAgain: contact,
  };
  runSteps(
    world,
    order.map((event) => actions[event]),
  );
  settle(world);
  return world;
}

/** Samples the host sends here are numbered above everything a setup sent. */
let sampleSeq = 100;
export function nextSample(): number {
  sampleSeq += 1;
  return sampleSeq;
}

/** Field B, which a tap or a Tab can move the page's focus to. */
export function fieldB(overrides: Partial<TextField>): TextField {
  return field({
    targetToken: "field-2",
    text: "z",
    selectionStart: 1,
    selectionEnd: 1,
    sampleSeq: nextSample(),
    ...overrides,
  });
}

/** The reads of a field on the wire after `from`. */
export function readsOf(
  mounted: MountedController,
  from: number,
  token: string,
): Extract<BrowserScreencastClientFrame, { kind: "textRead" }>[] {
  return mounted.sent
    .slice(from)
    .flatMap((frame) =>
      frame.kind === "textRead" && frame.targetToken === token ? [frame] : [],
    );
}

/** The last read on the wire: the probe of a press or a Tab not yet answered. */
export function lastRead(mounted: MountedController): number {
  const read = mounted.sent.findLast((frame) => frame.kind === "textRead");
  if (read?.kind !== "textRead") throw new Error("no read was sent");
  return read.editSeq;
}

/** The page applies the probe: its focus stayed in A. */
export function pageKeepsFocus(mounted: MountedController, text: string): void {
  mounted.controller.noteTextField(
    field({
      text,
      selectionStart: text.length,
      selectionEnd: text.length,
      appliedSeq: lastRead(mounted),
      sampleSeq: nextSample(),
    }),
  );
}

/** The page refuses the probe: its focus is in B. */
export function pageMovesFocus(mounted: MountedController): void {
  mounted.controller.noteTextField(fieldB({ refusedSeq: lastRead(mounted) }));
}

/** A soft letter at the end of what the proxy holds. */
export function softLetter(mounted: MountedController, letter: string): void {
  typeIme(mounted, `${mounted.imeInput.value}${letter}`, letter);
}

export function hardLetter(
  mounted: MountedController,
  letter: string,
  code: string,
): void {
  const value = `${mounted.imeInput.value}${letter}`;
  physical(mounted, { key: letter, code, value, caret: value.length });
}

/** What a hardware letter puts on the wire, with the read it sends for `token` (null: none). */
export function keyMarks(code: string, readToken: string | null): string[] {
  return [
    `key rawKeyDown ${code}`,
    `key char ${code}`,
    ...(readToken === null ? [] : [`textRead ${readToken}`]),
    `key keyUp ${code}`,
  ];
}
