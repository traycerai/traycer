import { BROWSER_TEXT_EDIT_LIMIT } from "@traycer/protocol/host/browser/field-reader";

/**
 * A longer insertion goes as this many ordered pieces at most, which keeps a
 * paste well inside the host's per-second input budget.
 */
const MAX_EDIT_PIECES = 16;

interface SelectionRange {
  readonly start: number;
  readonly end: number;
}

interface ClippedSelection extends SelectionRange {
  readonly windowStart: number;
}

/** Offsets in snapshots and edits are UTF-16 code units, like DOM selections. */
interface TextFieldSnapshot {
  readonly documentToken: string;
  readonly targetToken: string | null;
  readonly text: string;
  readonly windowStart: number;
  readonly selectionStart: number;
  readonly selectionEnd: number;
  readonly composingStart: number | null;
  readonly composingEnd: number | null;
  readonly appliedSeq: number;
  readonly refusedSeq: number | null;
}

interface TextFieldEdit {
  readonly kind: "textEdit";
  readonly editSeq: number;
  readonly documentToken: string;
  readonly targetToken: string;
  readonly deleteBefore: number;
  readonly deleteAfter: number;
  readonly replaceComposing: boolean;
  readonly text: string;
  readonly composing: boolean;
  /**
   * The page selection the edit must find, in absolute offsets: one running
   * past the sampled window, or the caret an earlier piece of the same
   * insertion left. The deletion then counts from its end.
   */
  readonly expectedSelection: SelectionRange | null;
}

interface TextFieldSelection {
  readonly kind: "textSelect";
  readonly editSeq: number;
  readonly documentToken: string;
  readonly targetToken: string;
  readonly selectionStart: number;
  readonly selectionEnd: number;
}

export interface TextFieldRead {
  readonly kind: "textRead";
  readonly editSeq: number;
  readonly documentToken: string;
  readonly targetToken: string;
}

export type TextFieldOperation =
  | TextFieldEdit
  | TextFieldSelection
  | TextFieldRead;

export interface TextFieldValue {
  readonly text: string;
  readonly selectionStart: number;
  readonly selectionEnd: number;
  readonly composingStart: number | null;
  readonly composingEnd: number | null;
}

interface FieldState {
  readonly windowStart: number;
  readonly value: TextFieldValue;
}

export interface FieldReconciliation {
  readonly value: TextFieldValue;
  /** Maps retained operations when replay or conflict removal changes numbering. */
  readonly renumbered: ReadonlyMap<number, number> | null;
  readonly matchedTail: boolean;
  readonly editConflict: boolean;
  readonly displacedMark: boolean;
  /**
   * Where the chain was cut, numbered as before renumbering: the first
   * operation that no longer fits, or the first of the sent work whose
   * predicted effect the page does not show. Typing made from there on goes
   * too. `null` while the chain stands.
   */
  readonly cutSeq: number | null;
  /**
   * The page did not show what confirmed work was predicted to leave, and
   * plain insertions made after it go on from the page's own text: the
   * typing held from the first work they could not include goes too.
   */
  readonly rebased: boolean;
}

/** How far held typing may go on from the page's own text. */
export interface FieldCarry {
  /** The first operation it cannot take, `null` for none. */
  readonly before: number | null;
}

/** What an acknowledgement cut (see `FieldReconciliation`). */
interface FieldCut {
  readonly cutSeq: number | null;
  /** Whether a dropped operation not yet sent changed the text. */
  readonly lost: boolean;
  readonly rebased: boolean;
}

function clamp(value: number, length: number): number {
  return Math.max(0, Math.min(value, length));
}

// Wire deletion lengths count UTF-16 code units; boundaries must not split a pair.
function splitsSurrogatePair(text: string, offset: number): boolean {
  if (offset <= 0 || offset >= text.length) return false;
  const left = text.charCodeAt(offset - 1);
  const right = text.charCodeAt(offset);
  return left >= 0xd800 && left <= 0xdbff && right >= 0xdc00 && right <= 0xdfff;
}

/**
 * The reader samples 2,000 units around the caret, one or two fewer where an
 * edge would split a surrogate pair, so a shorter sample reaches the field's
 * end and a longer one may stop short of it.
 */
const SAMPLE_UNITS = 2000;

function reachesFieldEnd(sampleLength: number): boolean {
  return sampleLength < SAMPLE_UNITS - 2;
}

/**
 * Whether the page shows `state` within the window the reader returned. The
 * window follows the caret and is clipped at the field's edges, so only the
 * text both windows hold is compared, with the absolute caret and mark. An
 * end either side is known to reach must be the other's end too.
 * `stateReachesEnd` says whether the sample `state` was predicted from
 * reached the field's end.
 */
function showsState(
  state: FieldState,
  stateReachesEnd: boolean,
  snapshot: TextFieldSnapshot,
): boolean {
  const { value, windowStart } = state;
  if (
    windowStart + value.selectionStart !== snapshot.selectionStart ||
    windowStart + value.selectionEnd !== snapshot.selectionEnd ||
    absoluteOffset(state, value.composingStart) !== snapshot.composingStart ||
    absoluteOffset(state, value.composingEnd) !== snapshot.composingEnd
  )
    return false;
  const stateEnd = windowStart + value.text.length;
  const snapshotEnd = snapshot.windowStart + snapshot.text.length;
  if (reachesFieldEnd(snapshot.text.length) && stateEnd > snapshotEnd)
    return false;
  if (stateReachesEnd && snapshotEnd > stateEnd) return false;
  const from = Math.max(windowStart, snapshot.windowStart);
  const to = Math.min(stateEnd, snapshotEnd);
  return (
    from <= to &&
    value.text.slice(from - windowStart, to - windowStart) ===
      snapshot.text.slice(
        from - snapshot.windowStart,
        to - snapshot.windowStart,
      )
  );
}

function absoluteOffset(
  state: FieldState,
  offset: number | null,
): number | null {
  return offset === null ? null : state.windowStart + offset;
}

// The textarea clips offsets to its window. A selection or mark extending
// past that window must never look like a shorter, fully visible replacement.
function replayBaseline(
  snapshot: TextFieldSnapshot,
  value: TextFieldValue,
): FieldState {
  const { windowStart, selectionEnd, composingStart, composingEnd } = snapshot;
  return {
    windowStart,
    value: {
      ...value,
      selectionEnd: selectionEnd - windowStart,
      composingStart:
        composingStart === null ? null : composingStart - windowStart,
      composingEnd: composingEnd === null ? null : composingEnd - windowStart,
    },
  };
}

// A pure insertion has an empty range at the original absolute caret.
// A shifted window can still refer to the same place in the field.
interface ReplacementRange {
  readonly start: number;
  readonly text: string;
}

interface Replacement {
  readonly range: ReplacementRange | null;
  readonly committed: FieldState | null;
}

/** Where an edit's deletion counts from, in the window's offsets. */
function editAnchor(state: FieldState, edit: TextFieldEdit): number {
  return edit.expectedSelection === null
    ? state.value.selectionEnd
    : edit.expectedSelection.end - state.windowStart;
}

function replacementRange(
  state: FieldState,
  edit: TextFieldEdit,
): ReplacementRange | null {
  const { value, windowStart } = state;
  const anchor = editAnchor(state, edit);
  const start = edit.replaceComposing
    ? value.composingStart
    : anchor - edit.deleteBefore;
  // A selection past the window can be compared only up to the window's end.
  const limit =
    edit.expectedSelection === null
      ? Number.POSITIVE_INFINITY
      : value.text.length;
  const end = edit.replaceComposing
    ? value.composingEnd
    : Math.min(anchor + edit.deleteAfter, limit);
  if (
    start === null ||
    end === null ||
    start < 0 ||
    end < start ||
    end > value.text.length
  )
    return null;
  return { start: windowStart + start, text: value.text.slice(start, end) };
}

/** A later piece of a long insertion: it inserts at the caret the one before left. */
function continuesInsertion(operation: TextFieldOperation): boolean {
  if (operation.kind !== "textEdit") return false;
  const selection = operation.expectedSelection;
  return (
    selection !== null &&
    selection.start === selection.end &&
    operation.deleteBefore === 0 &&
    operation.deleteAfter === 0 &&
    !operation.replaceComposing
  );
}

/** Text inserted at the caret that replaces, deletes and marks nothing. */
function insertsOnly(edit: TextFieldEdit): boolean {
  return (
    edit.text !== "" &&
    edit.deleteBefore === 0 &&
    edit.deleteAfter === 0 &&
    !edit.replaceComposing &&
    !edit.composing &&
    edit.expectedSelection === null
  );
}

function compatibleEdit(
  replacement: Replacement | undefined,
  current: FieldState,
  edit: TextFieldEdit,
): boolean {
  if (replacement === undefined) return false;
  const expected = replacement.range;
  const actual = replacementRange(current, edit);
  const selection = edit.expectedSelection;
  return (
    expected !== null &&
    actual !== null &&
    expected.start === actual.start &&
    expected.text === actual.text &&
    (selection === null ||
      (current.windowStart + current.value.selectionStart === selection.start &&
        current.windowStart + current.value.selectionEnd === selection.end))
  );
}

function alreadyCommitted(
  replacement: Replacement | undefined,
  current: FieldState,
): boolean {
  const after = replacement?.committed;
  return (
    after !== null &&
    after !== undefined &&
    current.value.composingStart === null &&
    current.value.composingEnd === null &&
    current.windowStart === after.windowStart &&
    current.value.text === after.value.text
  );
}

/**
 * What a single-line field holds once `after` replaced part of `before`: the
 * text inserted at the caret loses its trailing line breaks and every other
 * line break becomes one space, as the page's own input does.
 */
export function singleLineValue(
  before: TextFieldValue,
  after: TextFieldValue,
): TextFieldValue {
  const { start, newEnd } = changedTextRange(before, after);
  const inserted = after.text.slice(start, newEnd);
  const fitted = inserted
    .replace(/(?:\r\n|\r|\n)+$/, "")
    .replace(/\r\n|\r|\n/g, " ");
  const place = (offset: number): number =>
    offset >= newEnd
      ? offset - inserted.length + fitted.length
      : Math.min(offset, start + fitted.length);
  return {
    ...after,
    text: after.text.slice(0, start) + fitted + after.text.slice(newEnd),
    selectionStart: place(after.selectionStart),
    selectionEnd: place(after.selectionEnd),
  };
}

/**
 * The text `after` adds at `before`'s collapsed caret, with the caret left
 * after it, or `null` for any other change: a replacement, a deletion, a
 * caret move.
 */
export function insertedAtCaret(
  before: TextFieldValue,
  after: TextFieldValue,
): string | null {
  const caret = before.selectionStart;
  const end = caret + after.text.length - before.text.length;
  if (
    before.selectionEnd !== caret ||
    end <= caret ||
    after.selectionStart !== end ||
    after.selectionEnd !== end ||
    !after.text.startsWith(before.text.slice(0, caret)) ||
    after.text.slice(end) !== before.text.slice(caret)
  )
    return null;
  return after.text.slice(caret, end);
}

function changedTextRange(
  before: TextFieldValue,
  after: TextFieldValue,
): {
  readonly start: number;
  readonly oldEnd: number;
  readonly newEnd: number;
} {
  let start = 0;
  const limit = Math.min(before.text.length, after.text.length);
  while (
    start < limit &&
    start < before.selectionStart &&
    before.text[start] === after.text[start]
  )
    start += 1;
  let oldEnd = before.text.length;
  let newEnd = after.text.length;
  while (
    oldEnd > start &&
    newEnd > start &&
    before.text[oldEnd - 1] === after.text[newEnd - 1]
  ) {
    oldEnd -= 1;
    newEnd -= 1;
  }
  if (oldEnd < before.selectionEnd) {
    newEnd += before.selectionEnd - oldEnd;
    oldEnd = before.selectionEnd;
  }
  if (
    splitsSurrogatePair(before.text, start) ||
    splitsSurrogatePair(after.text, start)
  )
    start -= 1;
  if (
    splitsSurrogatePair(before.text, oldEnd) ||
    splitsSurrogatePair(after.text, newEnd)
  ) {
    oldEnd += 1;
    newEnd += 1;
  }
  return { start, oldEnd, newEnd };
}

/** Replay an edit against the page's selection or marked region. */
export function applyTextFieldEdit(
  value: TextFieldValue,
  windowStart: number,
  edit: TextFieldEdit,
): TextFieldValue {
  const marked =
    edit.replaceComposing &&
    value.composingStart !== null &&
    value.composingEnd !== null;
  const anchor = editAnchor({ windowStart, value }, edit);
  const start = marked
    ? value.composingStart
    : clamp(anchor - edit.deleteBefore, value.text.length);
  const end = marked
    ? value.composingEnd
    : clamp(anchor + edit.deleteAfter, value.text.length);
  const text = value.text.slice(0, start) + edit.text + value.text.slice(end);
  const cursor = start + edit.text.length;
  return {
    text,
    selectionStart: cursor,
    selectionEnd: cursor,
    composingStart: edit.composing ? start : null,
    composingEnd: edit.composing ? cursor : null,
  };
}

function replayOperation(
  state: FieldState,
  operation: TextFieldOperation,
  prediction: TextFieldEdit | undefined,
): TextFieldValue {
  const { value, windowStart } = state;
  if (operation.kind === "textEdit")
    return applyTextFieldEdit(value, windowStart, operation);
  if (operation.kind === "textRead")
    return prediction === undefined
      ? value
      : applyTextFieldEdit(value, windowStart, prediction);
  const local = (offset: number): number =>
    clamp(offset - windowStart, value.text.length);
  return {
    ...value,
    selectionStart: local(operation.selectionStart),
    selectionEnd: local(operation.selectionEnd),
    composingStart: null,
    composingEnd: null,
  };
}

function baselineAfter(
  state: FieldState,
  operation: TextFieldOperation,
): FieldState {
  if (operation.kind !== "textSelect") return state;
  return {
    windowStart: state.windowStart,
    value: {
      ...state.value,
      selectionEnd: operation.selectionEnd - state.windowStart,
    },
  };
}

/** The snapshot's text and offsets within its own window. */
function windowValue(snapshot: TextFieldSnapshot): TextFieldValue {
  const local = (offset: number): number =>
    clamp(offset - snapshot.windowStart, snapshot.text.length);
  return {
    text: snapshot.text,
    selectionStart: local(snapshot.selectionStart),
    selectionEnd: local(snapshot.selectionEnd),
    composingStart:
      snapshot.composingStart === null ? null : local(snapshot.composingStart),
    composingEnd:
      snapshot.composingEnd === null ? null : local(snapshot.composingEnd),
  };
}

/** The marked text a change stays inside, or `null`. */
function replacedMark(
  before: TextFieldValue,
  range: { readonly start: number; readonly oldEnd: number },
): SelectionRange | null {
  const { composingStart: start, composingEnd: end } = before;
  return start !== null &&
    end !== null &&
    range.start >= start &&
    range.oldEnd <= end
    ? { start, end }
    : null;
}

/**
 * How far an edit deletes back from its anchor to the change's start. The
 * anchor is the caret, or the end of a selection longer than the window
 * (`whole`).
 */
function deletedBefore(
  before: TextFieldValue,
  start: number,
  windowStart: number,
  whole: SelectionRange | null,
): number {
  return whole === null
    ? Math.max(0, before.selectionEnd - start)
    : whole.end - (windowStart + start);
}

/** Ordered pieces within the wire limit, never splitting a surrogate pair. */
function editPieces(text: string): string[] {
  if (text.length <= BROWSER_TEXT_EDIT_LIMIT) return [text];
  const pieces: string[] = [];
  for (let from = 0; from < text.length;) {
    let to = Math.min(text.length, from + BROWSER_TEXT_EDIT_LIMIT);
    if (splitsSurrogatePair(text, to)) to -= 1;
    pieces.push(text.slice(from, to));
    from = to;
  }
  return pieces;
}

/** The snapshot's selection when it runs past the sampled window. */
function clippedSelection(
  snapshot: TextFieldSnapshot,
): ClippedSelection | null {
  return snapshot.selectionStart >= snapshot.windowStart &&
    snapshot.selectionEnd > snapshot.windowStart + snapshot.text.length
    ? {
        windowStart: snapshot.windowStart,
        start: snapshot.selectionStart,
        end: snapshot.selectionEnd,
      }
    : null;
}

/** The same target's outstanding edits survive snapshots and reconnects. */
export class TextFieldMirror {
  private documentToken: string | null = null;
  private targetToken: string | null = null;
  private nextSequence = 1;
  private pending: TextFieldOperation[] = [];
  private base: FieldState | null = null;
  private states: FieldState[] = [];
  private awaitingSnapshot = false;
  private sentBeforeReconnect = 0;
  private predictions = new Map<number, TextFieldEdit>();
  // Preview states are rebuilt from every page sample. The original
  // replacement must stay tied to the range the user actually edited.
  private readonly replacements = new WeakMap<TextFieldEdit, Replacement>();
  private needsValidation = false;
  /** The page's whole selection while the window shows only part of it. */
  private clipped: ClippedSelection | null = null;

  reset(lastSentSequence: number): void {
    this.documentToken = null;
    this.targetToken = null;
    this.nextSequence = lastSentSequence + 1;
    this.pending = [];
    this.base = null;
    this.states = [];
    this.predictions.clear();
    this.needsValidation = false;
    this.awaitingSnapshot = false;
    this.sentBeforeReconnect = 0;
    this.clipped = null;
  }

  private sentThrough(lastSentSequence: number): number {
    return this.awaitingSnapshot ? this.sentBeforeReconnect : lastSentSequence;
  }

  private changesText(operation: TextFieldOperation): boolean {
    return (
      operation.kind === "textEdit" || this.predictions.has(operation.editSeq)
    );
  }

  /** Whether a pending operation numbered above `editSeq` changes the text. */
  private typedAfter(editSeq: number): boolean {
    return this.pending.some(
      (operation) => operation.editSeq > editSeq && this.changesText(operation),
    );
  }

  /** Whether typing not yet sent would be lost if the pending tail were dropped. */
  hasUnsentTyping(lastSentSequence: number): boolean {
    return this.typedAfter(this.sentThrough(lastSentSequence));
  }

  /**
   * Whether a refusal that applied through `appliedSeq` takes back typing: an
   * edit above it. A read takes back none on this stream, its key having gone
   * to the page as itself; across a reconnect that key may never have landed.
   */
  private refusalDropsTyping(appliedSeq: number): boolean {
    return this.pending.some(
      (operation) =>
        operation.editSeq > appliedSeq &&
        (operation.kind === "textEdit" ||
          (this.awaitingSnapshot && this.changesText(operation))),
    );
  }

  /**
   * Whether taking `snapshot` in place of the mirror drops typing: what its
   * refusal takes back (`refusalDropsTyping`), otherwise what was never sent
   * or goes with its document (`newDocumentDropsTyping`).
   */
  dropsTyping(snapshot: TextFieldSnapshot, lastSentSequence: number): boolean {
    return snapshot.refusedSeq === null
      ? this.typedAfter(this.sentThrough(lastSentSequence)) ||
          this.newDocumentDropsTyping(snapshot)
      : this.refusalDropsTyping(snapshot.appliedSeq);
  }

  /**
   * Whether `snapshot` is of another document while sent edits are still on
   * their way. They name the one before, so the host refuses them when they
   * get there, and by then nothing here knows of them.
   */
  private newDocumentDropsTyping(snapshot: TextFieldSnapshot): boolean {
    return (
      this.documentToken !== null &&
      this.documentToken !== snapshot.documentToken &&
      this.refusalDropsTyping(snapshot.appliedSeq)
    );
  }

  /**
   * Whether `snapshot` shows exactly what the pending work through `editSeq`
   * was predicted to leave.
   */
  showsThrough(editSeq: number, snapshot: TextFieldSnapshot): boolean {
    const count =
      this.pending.findLastIndex((operation) => operation.editSeq <= editSeq) +
      1;
    return (
      count !== 0 &&
      !this.awaitingSnapshot &&
      this.premiseHolds(count, snapshot)
    );
  }

  /** The text pending operation `seq` inserts, if it is a plain insertion. */
  insertedText(seq: number): string | null {
    return this.plainInsertion(seq)
      ? (this.predictions.get(seq)?.text ?? null)
      : null;
  }

  /** The first caret read still waiting for the page, or `null`. */
  firstReadSeq(): number | null {
    return (
      this.pending.find((operation) => operation.kind === "textRead")
        ?.editSeq ?? null
    );
  }

  /**
   * Leaving the page, nothing waits for a caret read. An operation after one
   * was made against the read's predicted outcome, which the page never
   * confirmed, so the read and everything after it go. Answers whether
   * typing not yet sent went.
   */
  abandonReads(lastSentSequence: number): boolean {
    return this.dropFrom(
      this.pending.findIndex((operation) => operation.kind === "textRead"),
      lastSentSequence,
    );
  }

  /**
   * Drops what was never sent, which can no longer reach this page. Answers
   * whether it changed the text.
   */
  dropUnsent(lastSentSequence: number): boolean {
    const sent = this.sentThrough(lastSentSequence);
    return this.dropFrom(
      this.pending.findIndex((operation) => operation.editSeq > sent),
      lastSentSequence,
    );
  }

  /** Answers whether typing not yet sent went. */
  private dropFrom(index: number, lastSentSequence: number): boolean {
    if (index < 0) return false;
    const sent = this.sentThrough(lastSentSequence);
    const dropped = this.pending.slice(index);
    const lost = dropped.some(
      (operation) => operation.editSeq > sent && this.changesText(operation),
    );
    for (const operation of dropped) this.predictions.delete(operation.editSeq);
    this.pending = this.pending.slice(0, index);
    this.states = this.states.slice(0, index);
    this.nextSequence = Math.max(sent, this.pending.at(-1)?.editSeq ?? 0) + 1;
    return lost;
  }

  /**
   * A key whose effect was only predicted cannot wait to be sent as a key.
   * Each unsent caret read becomes the edit its key was predicted to make,
   * checked on return like any edit, or a selection where the key changed no
   * text. The draft keeps what the field shows. Answers the reads that became
   * text edits.
   */
  draftReads(lastSentSequence: number): ReadonlySet<number> {
    const sent = this.sentThrough(lastSentSequence);
    const drafted = new Set<number>();
    this.pending = this.pending.map((operation, index): TextFieldOperation => {
      if (operation.kind !== "textRead" || operation.editSeq <= sent)
        return operation;
      const before = index === 0 ? this.base : this.states.at(index - 1);
      const after = this.states[index];
      const prediction = this.predictions.get(operation.editSeq);
      this.predictions.delete(operation.editSeq);
      if (prediction === undefined || before === null || before === undefined)
        return {
          kind: "textSelect",
          editSeq: operation.editSeq,
          documentToken: operation.documentToken,
          targetToken: operation.targetToken,
          selectionStart: after.windowStart + after.value.selectionStart,
          selectionEnd: after.windowStart + after.value.selectionEnd,
        };
      this.rememberReplacement(
        prediction,
        before.value,
        after.value,
        before.windowStart,
      );
      drafted.add(operation.editSeq);
      return prediction;
    });
    return drafted;
  }

  /** Whether an open stream was lost and the next one has sent no sample yet. */
  awaitsNewSubscription(): boolean {
    return this.awaitingSnapshot;
  }

  /**
   * Whether moving to another field drops typing: what was never sent and,
   * across a reconnect, sent work too, whose outcome the new stream never
   * reports.
   */
  private retargetDropsTyping(lastSentSequence: number): boolean {
    return this.typedAfter(this.awaitingSnapshot ? 0 : lastSentSequence);
  }

  expectNewSubscription(lastSentSequence: number): void {
    if (this.awaitingSnapshot) return;
    this.awaitingSnapshot = true;
    this.sentBeforeReconnect = lastSentSequence;
  }

  /**
   * Whether pending operation `seq` is a plain insertion: text typed at a
   * collapsed caret outside any mark, replacing nothing, which the page can
   * take at its own caret wherever its text now stands. A key's read counts
   * by its predicted effect; a probe, or a key that changed no text, does
   * not.
   */
  plainInsertion(seq: number): boolean {
    return this.plainAt(
      this.pending.findIndex((operation) => operation.editSeq === seq),
    );
  }

  private plainAt(index: number): boolean {
    const operation = this.pending.at(index);
    if (index < 0 || operation === undefined) return false;
    const edit =
      operation.kind === "textEdit"
        ? operation
        : this.predictions.get(operation.editSeq);
    const before = index === 0 ? this.base : this.states.at(index - 1);
    return (
      edit !== undefined &&
      insertsOnly(edit) &&
      before !== null &&
      before !== undefined &&
      before.value.selectionStart === before.value.selectionEnd &&
      before.value.composingStart === null
    );
  }

  /**
   * Where the work kept past the first `confirmed` operations ends when the
   * page does not show what they were predicted to leave: the first
   * operation not sent that is not a plain insertion, or that `carry.before`
   * names or follows. `null` when nothing carries, or when work already sent
   * depended on the field as predicted, so nothing made after it can go.
   */
  private rebaseEnd(
    confirmed: number,
    lastSentSequence: number,
    carry: FieldCarry | null,
  ): number | null {
    if (carry === null) return null;
    const rebaseBefore = carry.before;
    for (let index = confirmed; index < this.pending.length; index += 1) {
      const operation = this.pending[index];
      const plain = this.plainAt(index);
      if (operation.editSeq <= lastSentSequence) {
        if (!plain && this.dependsOnPrediction(operation)) return null;
      } else if (
        !plain ||
        (rebaseBefore !== null && operation.editSeq >= rebaseBefore)
      )
        return this.insertionStart(index, lastSentSequence);
    }
    return this.pending.length;
  }

  /**
   * Where the insertion operation `index` belongs to starts, among work not
   * sent: a long insertion's pieces go together or not at all, since each
   * later one names the caret the one before it left.
   */
  private insertionStart(index: number, lastSentSequence: number): number {
    let start = index;
    while (
      start > 0 &&
      continuesInsertion(this.pending[start]) &&
      this.pending[start - 1].editSeq > lastSentSequence
    )
      start -= 1;
    return start;
  }

  /** Whether the page applies `operation` where the mirror predicted it. */
  private dependsOnPrediction(operation: TextFieldOperation): boolean {
    return (
      operation.kind !== "textRead" || this.predictions.has(operation.editSeq)
    );
  }

  /**
   * The premise of everything typed after the first `count` pending
   * operations: when any of them changed the text (an edit, or a physical
   * key whose effect was only predicted), the page shows the state they were
   * predicted to leave.
   */
  private premiseHolds(count: number, snapshot: TextFieldSnapshot): boolean {
    if (
      !this.pending
        .slice(0, count)
        .some((operation) => this.changesText(operation))
    )
      return true;
    const after = this.states.at(count - 1);
    return (
      after !== undefined &&
      this.base !== null &&
      showsState(after, reachesFieldEnd(this.base.value.text.length), snapshot)
    );
  }

  /**
   * Work sent before a reconnect and still unconfirmed may or may not have
   * landed: equal text and caret cannot tell a delivery that the page undid
   * from one that never arrived. It is never sent again. Answers how much of
   * the pending queue it is, and whether the snapshot fails its premise.
   */
  private unconfirmedSent(snapshot: TextFieldSnapshot): {
    readonly count: number;
    readonly lost: boolean;
  } {
    const count = this.pending.filter(
      (operation) => operation.editSeq <= this.sentBeforeReconnect,
    ).length;
    return { count, lost: !this.premiseHolds(count, snapshot) };
  }

  /**
   * A sample of the same target confirms what it applied. When the page does
   * not show what that work was predicted to leave, its own text is the
   * field from then on: plain insertions made after the work go on from it,
   * in order, and from the first work that depended on the field as
   * predicted (or `carry.before`) nothing not sent goes. When nothing
   * carries, or work already sent depended on it, nothing typed after it is
   * released: what was never sent is dropped, and the cut starts at the
   * first confirmed operation.
   */
  private acknowledge(
    snapshot: TextFieldSnapshot,
    lastSentSequence: number,
    carry: FieldCarry | null,
  ): FieldCut {
    const confirmed = this.pending.filter(
      (edit) => edit.editSeq <= snapshot.appliedSeq,
    ).length;
    const holds = this.premiseHolds(confirmed, snapshot);
    // Plain insertions go on only from a caret outside any mark: on the
    // page's own range they would replace text the person never saw chosen.
    const end =
      holds ||
      snapshot.selectionStart !== snapshot.selectionEnd ||
      snapshot.composingStart !== null
        ? null
        : this.rebaseEnd(confirmed, lastSentSequence, carry);
    const checkedFrom = this.pending.at(0)?.editSeq ?? null;
    this.pending = this.pending.slice(confirmed);
    for (const seq of this.predictions.keys()) {
      if (seq <= snapshot.appliedSeq) this.predictions.delete(seq);
    }
    this.nextSequence = Math.max(this.nextSequence, snapshot.appliedSeq + 1);
    if (holds) return { cutSeq: null, lost: false, rebased: false };
    if (end === null)
      return {
        cutSeq: checkedFrom,
        lost: this.dropUnsent(lastSentSequence),
        rebased: false,
      };
    const kept = end - confirmed;
    return {
      cutSeq: this.pending.at(kept)?.editSeq ?? null,
      lost: this.dropFrom(kept, lastSentSequence),
      rebased: true,
    };
  }

  private rebuildTail(
    snapshot: TextFieldSnapshot,
    changed: boolean,
    initial: TextFieldValue,
    lastSentSequence: number,
  ): FieldReconciliation {
    const restarting = this.awaitingSnapshot;
    this.awaitingSnapshot = false;
    this.needsValidation = false;
    const renumbered = new Map<number, number>();
    const pending: TextFieldOperation[] = [];
    const predictions = new Map<number, TextFieldEdit>();
    const states: FieldState[] = [];
    const windowStart = snapshot.windowStart;
    let value = initial;
    let baseline = replayBaseline(snapshot, initial);
    const sent = restarting
      ? this.unconfirmedSent(snapshot)
      : { count: 0, lost: false };
    const firstSeq = restarting ? 1 : this.pending[0].editSeq;
    let awaitingRead = false;
    // Each edit was made against the field the one before it left, so the
    // first that no longer fits ends the replay, and none follows sent work
    // the page does not show.
    let end = sent.lost ? sent.count : this.pending.length;
    for (let index = sent.count; index < end; index += 1) {
      const operation = this.pending[index];
      const current = { windowStart, value };
      if (
        operation.kind === "textEdit" &&
        (restarting || operation.editSeq > lastSentSequence) &&
        !awaitingRead &&
        !compatibleEdit(this.replacements.get(operation), baseline, operation)
      ) {
        // A page can finish a marked word during loss. Reissuing its commit
        // without the mark would insert the word a second time.
        if (!alreadyCommitted(this.replacements.get(operation), current))
          end = index;
        continue;
      }
      if (operation.kind === "textRead") awaitingRead = true;
      const editSeq = firstSeq + pending.length;
      renumbered.set(operation.editSeq, editSeq);
      const prediction = this.predictions.get(operation.editSeq);
      if (prediction !== undefined)
        predictions.set(editSeq, { ...prediction, editSeq });
      pending.push(this.renumber(operation, editSeq));
      value = replayOperation(current, operation, prediction);
      baseline = baselineAfter({ windowStart, value }, operation);
      states.push({ windowStart, value });
    }
    const dropped = this.pending.slice(end);
    const editConflict =
      sent.lost || dropped.some((operation) => this.changesText(operation));
    const cutSeq = this.cutSeqAt(end, sent.lost);
    this.nextSequence = firstSeq + pending.length;
    this.pending = pending;
    this.predictions = predictions;
    this.states = states;
    this.base = { windowStart, value: initial };
    this.clipped = pending.length === 0 ? clippedSelection(snapshot) : null;
    return {
      value,
      renumbered,
      matchedTail: !changed,
      editConflict,
      displacedMark: dropped.some(
        (operation) => operation.kind === "textEdit" && operation.composing,
      ),
      cutSeq,
      rebased: false,
    };
  }

  /** See `FieldReconciliation.cutSeq`. */
  private cutSeqAt(end: number, sentLost: boolean): number | null {
    if (sentLost) return this.pending[0].editSeq;
    return end < this.pending.length ? this.pending[end].editSeq : null;
  }

  private renumber(
    operation: TextFieldOperation,
    editSeq: number,
  ): TextFieldOperation {
    if (operation.editSeq === editSeq) return operation;
    if (operation.kind !== "textEdit") return { ...operation, editSeq };
    const next = { ...operation, editSeq };
    const replacement = this.replacements.get(operation);
    if (replacement !== undefined) this.replacements.set(next, replacement);
    return next;
  }

  validatePending(
    snapshot: TextFieldSnapshot,
    lastSentSequence: number,
  ): FieldReconciliation | null {
    if (!this.needsValidation || this.base === null) return null;
    return this.rebuildTail(snapshot, false, this.base.value, lastSentSequence);
  }

  /**
   * Takes `snapshot` as the field. `carry` lets plain insertions go on from
   * the page's own text (see `FieldReconciliation.rebased`) up to the
   * operation `carry.before` names (`null`: all of them); `null` carries
   * nothing.
   */
  reconcile(
    snapshot: TextFieldSnapshot,
    lastSentSequence: number,
    carry: FieldCarry | null,
  ): FieldReconciliation {
    const changed =
      this.documentToken !== snapshot.documentToken ||
      this.targetToken !== snapshot.targetToken;
    const initial = windowValue(snapshot);
    const leftBehind = this.newDocumentDropsTyping(snapshot);
    if (changed) {
      this.documentToken = snapshot.documentToken;
      this.targetToken = snapshot.targetToken;
    }
    this.needsValidation = false;
    if (snapshot.refusedSeq !== null)
      return this.restartAfterRefusal(snapshot, initial);
    // Typing for another field is never replayed here; dropping it is told.
    const lost =
      leftBehind || (changed && this.retargetDropsTyping(lastSentSequence));
    if (this.awaitingSnapshot) {
      if (changed) this.pending = [];
      const reconciliation = this.rebuildTail(
        snapshot,
        changed,
        initial,
        lastSentSequence,
      );
      return lost ? { ...reconciliation, editConflict: true } : reconciliation;
    }
    const shown = changed
      ? null
      : this.shownThrough(snapshot, lastSentSequence);
    let cut: FieldCut = { cutSeq: null, lost: false, rebased: false };
    if (changed) {
      this.pending = [];
      this.predictions.clear();
      this.nextSequence = Math.max(
        lastSentSequence + 1,
        snapshot.appliedSeq + 1,
      );
    } else {
      cut = this.acknowledge(snapshot, lastSentSequence, carry);
    }
    const value = this.replayPending(snapshot, initial, lastSentSequence, {
      shown,
      rebased: cut.rebased,
    });
    this.clipped =
      this.pending.length === 0 ? clippedSelection(snapshot) : null;
    return {
      value,
      renumbered: null,
      matchedTail: true,
      editConflict: lost || cut.lost,
      displacedMark: false,
      cutSeq: cut.cutSeq,
      rebased: cut.rebased,
    };
  }

  /**
   * The last operation sent and not yet confirmed whose predicted effect
   * `snapshot` already shows: a page can publish what a key did before it
   * answers the key's read. It stays unconfirmed until that answer.
   */
  private shownThrough(
    snapshot: TextFieldSnapshot,
    lastSentSequence: number,
  ): number | null {
    const base = this.base;
    if (base === null) return null;
    const reachesEnd = reachesFieldEnd(base.value.text.length);
    for (let index = this.pending.length - 1; index >= 0; index -= 1) {
      const { editSeq } = this.pending[index];
      const state = this.states.at(index);
      if (
        editSeq <= lastSentSequence &&
        editSeq > snapshot.appliedSeq &&
        state !== undefined &&
        showsState(state, reachesEnd, snapshot)
      )
        return editSeq;
    }
    return null;
  }

  /**
   * Previews the pending work on the page's `initial` text, in order. Work
   * the page already shows (`shown` and before) is not applied again. A
   * plain insertion carried onto the page's own text (`rebased`) inserts at
   * its caret from now on.
   */
  private replayPending(
    snapshot: TextFieldSnapshot,
    initial: TextFieldValue,
    lastSentSequence: number,
    carried: { readonly shown: number | null; readonly rebased: boolean },
  ): TextFieldValue {
    const { windowStart } = snapshot;
    this.base = { windowStart, value: initial };
    this.states = [];
    let value = initial;
    let baseline = replayBaseline(snapshot, initial);
    for (const operation of this.pending) {
      const unsentEdit =
        operation.kind === "textEdit" && operation.editSeq > lastSentSequence;
      if (unsentEdit && carried.rebased)
        this.rememberReplacement(
          operation,
          baseline.value,
          value,
          baseline.windowStart,
        );
      if (carried.shown !== null && operation.editSeq <= carried.shown) {
        // The page shows it already.
      } else if (
        unsentEdit &&
        !compatibleEdit(this.replacements.get(operation), baseline, operation)
      ) {
        // A transient caret move during a hold need not be the final one.
        // Omit the unsafe preview and decide at send time or on redial.
        this.needsValidation = true;
      } else {
        value = replayOperation(
          { windowStart, value },
          operation,
          this.predictions.get(operation.editSeq),
        );
        baseline = baselineAfter({ windowStart, value }, operation);
      }
      this.states.push({ windowStart, value });
    }
    return value;
  }

  /**
   * The host dropped the refused edit and everything after it, and takes the
   * next edit as `appliedSeq + 1`. The field is what the page now holds.
   */
  private restartAfterRefusal(
    snapshot: TextFieldSnapshot,
    initial: TextFieldValue,
  ): FieldReconciliation {
    const lost = this.refusalDropsTyping(snapshot.appliedSeq);
    this.pending = [];
    this.predictions.clear();
    this.states = [];
    this.awaitingSnapshot = false;
    this.sentBeforeReconnect = 0;
    this.nextSequence = snapshot.appliedSeq + 1;
    this.base = { windowStart: snapshot.windowStart, value: initial };
    this.clipped = clippedSelection(snapshot);
    return {
      value: initial,
      renumbered: new Map(),
      matchedTail: false,
      editConflict: lost,
      displacedMark: false,
      cutSeq: null,
      rebased: false,
    };
  }

  read(
    before: TextFieldValue,
    after: TextFieldValue,
    windowStart: number,
  ): TextFieldRead | null {
    if (this.documentToken === null || this.targetToken === null) return null;
    const { start, oldEnd, newEnd } = changedTextRange(before, after);
    const read: TextFieldRead = {
      kind: "textRead",
      editSeq: this.nextSequence++,
      documentToken: this.documentToken,
      targetToken: this.targetToken,
    };
    const expectedSelection = this.wholeSelection(before, windowStart);
    const prediction: TextFieldEdit = {
      kind: "textEdit",
      editSeq: read.editSeq,
      documentToken: read.documentToken,
      targetToken: read.targetToken,
      deleteBefore: deletedBefore(
        before,
        start,
        windowStart,
        expectedSelection,
      ),
      deleteAfter: Math.max(0, oldEnd - before.selectionEnd),
      replaceComposing: false,
      text: after.text.slice(start, newEnd),
      composing: false,
      expectedSelection,
    };
    if (this.pending.length === 0) this.base = { windowStart, value: before };
    this.pending.push(read);
    if (before.text !== after.text)
      this.predictions.set(read.editSeq, prediction);
    this.recordState(after, windowStart);
    return read;
  }

  /**
   * The edits that turn `before` into `after`: none when the text is the same,
   * several ordered pieces for a long insertion, `null` when it cannot be sent.
   */
  edit(
    before: TextFieldValue,
    after: TextFieldValue,
    composing: boolean,
    windowStart: number,
  ): readonly TextFieldEdit[] | null {
    const { documentToken, targetToken } = this;
    if (documentToken === null || targetToken === null) return null;
    const range = changedTextRange(before, after);
    const { start, oldEnd, newEnd } = range;
    if (start === oldEnd && start === newEnd) return [];
    const mark = replacedMark(before, range);
    const replaceComposing = mark !== null;
    const pieces = editPieces(
      mark === null
        ? after.text.slice(start, newEnd)
        : after.text.slice(
            mark.start,
            mark.end + after.text.length - before.text.length,
          ),
    );
    if (pieces.length > MAX_EDIT_PIECES || (composing && pieces.length > 1))
      return null;
    const expectedSelection = replaceComposing
      ? null
      : this.wholeSelection(before, windowStart);
    const replacement = {
      deleteBefore: deletedBefore(
        before,
        start,
        windowStart,
        expectedSelection,
      ),
      deleteAfter: Math.max(0, oldEnd - before.selectionEnd),
      replaceComposing,
      expectedSelection,
    };
    if (this.pending.length === 0) this.base = { windowStart, value: before };
    const edits: TextFieldEdit[] = [];
    let value = before;
    for (const [index, text] of pieces.entries()) {
      // The first piece replaces. Each later one inserts only at the caret
      // the piece before it left, so a moved caret refuses the rest.
      const caret = windowStart + value.selectionEnd;
      const edit: TextFieldEdit = {
        kind: "textEdit",
        editSeq: this.nextSequence++,
        documentToken,
        targetToken,
        text,
        composing,
        ...(index === 0
          ? replacement
          : {
              deleteBefore: 0,
              deleteAfter: 0,
              replaceComposing: false,
              expectedSelection: { start: caret, end: caret },
            }),
      };
      const next = this.recordEdit(
        edit,
        value,
        index === pieces.length - 1 ? after : null,
        windowStart,
      );
      edits.push(edit);
      value = next;
    }
    return edits;
  }

  /**
   * The window shows only the start of a long selection. Replacing it
   * replaces all of it, so the edit names the whole selection.
   */
  private wholeSelection(
    before: TextFieldValue,
    windowStart: number,
  ): SelectionRange | null {
    const clipped = this.clipped;
    if (
      clipped === null ||
      clipped.windowStart !== windowStart ||
      before.selectionStart !== clipped.start - windowStart ||
      before.selectionEnd !== before.text.length
    )
      return null;
    return { start: clipped.start, end: clipped.end };
  }

  /** Queues one edit and answers the value after it; the last one ends at `after`. */
  private recordEdit(
    edit: TextFieldEdit,
    before: TextFieldValue,
    after: TextFieldValue | null,
    windowStart: number,
  ): TextFieldValue {
    const applied = applyTextFieldEdit(before, windowStart, edit);
    const next =
      after === null
        ? applied
        : {
            ...after,
            composingStart: applied.composingStart,
            composingEnd: applied.composingEnd,
          };
    this.pending.push(edit);
    this.rememberReplacement(edit, before, next, windowStart);
    this.recordState(next, windowStart);
    return next;
  }

  commitComposition(
    value: TextFieldValue,
    windowStart: number,
  ): TextFieldEdit | null {
    if (
      this.documentToken === null ||
      this.targetToken === null ||
      value.composingStart === null ||
      value.composingEnd === null
    )
      return null;
    const edit: TextFieldEdit = {
      kind: "textEdit",
      editSeq: this.nextSequence++,
      documentToken: this.documentToken,
      targetToken: this.targetToken,
      deleteBefore: 0,
      deleteAfter: 0,
      replaceComposing: true,
      text: value.text.slice(value.composingStart, value.composingEnd),
      composing: false,
      expectedSelection: null,
    };
    if (this.pending.length === 0) this.base = { windowStart, value };
    this.pending.push(edit);
    this.rememberReplacement(edit, value, value, windowStart);
    this.recordState(
      { ...value, composingStart: null, composingEnd: null },
      windowStart,
    );
    return edit;
  }

  select(
    selectionStart: number,
    selectionEnd: number,
    before: TextFieldValue,
    windowStart: number,
  ): TextFieldSelection | null {
    if (this.documentToken === null || this.targetToken === null) return null;
    const selection: TextFieldSelection = {
      kind: "textSelect",
      editSeq: this.nextSequence++,
      documentToken: this.documentToken,
      targetToken: this.targetToken,
      selectionStart,
      selectionEnd,
    };
    if (this.pending.length === 0) this.base = { windowStart, value: before };
    this.pending.push(selection);
    this.recordState(
      {
        ...before,
        selectionStart: selectionStart - windowStart,
        selectionEnd: selectionEnd - windowStart,
        composingStart: null,
        composingEnd: null,
      },
      windowStart,
    );
    return selection;
  }

  private rememberReplacement(
    edit: TextFieldEdit,
    before: TextFieldValue,
    after: TextFieldValue,
    windowStart: number,
  ): void {
    this.replacements.set(edit, {
      range: replacementRange({ windowStart, value: before }, edit),
      committed:
        edit.replaceComposing && !edit.composing
          ? { windowStart, value: after }
          : null,
    });
  }

  private recordState(value: TextFieldValue, windowStart: number): void {
    this.states.push({ windowStart, value });
    this.clipped = null;
  }

  unacknowledged(): readonly TextFieldOperation[] {
    return this.pending;
  }
}
