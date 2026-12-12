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
}

interface TextFieldSelection {
  readonly kind: "textSelect";
  readonly editSeq: number;
  readonly documentToken: string;
  readonly targetToken: string;
  readonly selectionStart: number;
  readonly selectionEnd: number;
}

interface TextFieldRead {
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
  /** Non-null on the first snapshot of a replacement subscription. */
  readonly renumbered: ReadonlyMap<number, number> | null;
  readonly matchedTail: boolean;
  readonly editConflict: boolean;
  readonly displacedMark: boolean;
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

function matchingPrefix(
  base: FieldState | null,
  states: readonly FieldState[],
  snapshot: TextFieldSnapshot,
): number {
  if (base === null) return -1;
  let matched = -1;
  for (const [index, state] of [base, ...states].entries()) {
    if (
      state.value.text === snapshot.text &&
      state.windowStart + state.value.selectionStart ===
        snapshot.selectionStart &&
      state.windowStart + state.value.selectionEnd === snapshot.selectionEnd &&
      absoluteOffset(state, state.value.composingStart) ===
        snapshot.composingStart &&
      absoluteOffset(state, state.value.composingEnd) === snapshot.composingEnd
    )
      matched = index;
  }
  return matched;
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

// A replacement is tied to the exact text it removed. The window can shift
// across a reconnect, so compare the affected range in field coordinates.
function replacementRange(
  state: FieldState,
  edit: TextFieldEdit,
): { readonly start: number; readonly text: string } | null {
  const { value, windowStart } = state;
  const start = edit.replaceComposing
    ? value.composingStart
    : value.selectionEnd - edit.deleteBefore;
  const end = edit.replaceComposing
    ? value.composingEnd
    : value.selectionEnd + edit.deleteAfter;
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

function compatibleEdit(
  before: FieldState | null,
  current: FieldState,
  edit: TextFieldEdit,
): boolean {
  if (
    !edit.replaceComposing &&
    edit.deleteBefore === 0 &&
    edit.deleteAfter === 0
  )
    return true;
  if (before === null) return false;
  const expected = replacementRange(before, edit);
  const actual = replacementRange(current, edit);
  return (
    expected !== null &&
    actual !== null &&
    expected.start === actual.start &&
    expected.text === actual.text
  );
}

function alreadyCommitted(
  after: FieldState,
  current: FieldState,
  edit: TextFieldEdit,
): boolean {
  return (
    edit.replaceComposing &&
    !edit.composing &&
    current.value.composingStart === null &&
    current.value.composingEnd === null &&
    current.windowStart === after.windowStart &&
    current.value.text === after.value.text
  );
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

/** Replay an edit against the page's current selection or marked region. */
export function applyTextFieldEdit(
  value: TextFieldValue,
  edit: TextFieldEdit,
): TextFieldValue {
  const marked =
    edit.replaceComposing &&
    value.composingStart !== null &&
    value.composingEnd !== null;
  const start = marked
    ? value.composingStart
    : clamp(value.selectionEnd - edit.deleteBefore, value.text.length);
  const end = marked
    ? value.composingEnd
    : clamp(value.selectionEnd + edit.deleteAfter, value.text.length);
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
    return applyTextFieldEdit(value, operation);
  if (operation.kind === "textRead")
    return prediction === undefined
      ? value
      : applyTextFieldEdit(value, prediction);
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

  reset(lastSentSequence: number): void {
    this.documentToken = null;
    this.targetToken = null;
    this.nextSequence = lastSentSequence + 1;
    this.pending = [];
    this.base = null;
    this.states = [];
    this.predictions.clear();
    this.awaitingSnapshot = false;
    this.sentBeforeReconnect = 0;
  }

  expectNewSubscription(lastSentSequence: number): void {
    if (this.awaitingSnapshot) return;
    this.awaitingSnapshot = true;
    this.sentBeforeReconnect = lastSentSequence;
  }

  private replayStart(snapshot: TextFieldSnapshot): number {
    // Only sent operations could have produced this snapshot. A sent key's
    // effect is whatever the page reports, even when it prevented the key.
    const sent = this.pending.filter(
      (operation) => operation.editSeq <= this.sentBeforeReconnect,
    );
    if (sent.some((operation) => operation.kind === "textRead"))
      return sent.length;
    const matched = matchingPrefix(
      this.base,
      this.states.slice(0, sent.length),
      snapshot,
    );
    return matched < 0 ? sent.length : matched;
  }

  private reconcileNewSubscription(
    snapshot: TextFieldSnapshot,
    changed: boolean,
    initial: TextFieldValue,
  ): FieldReconciliation {
    this.awaitingSnapshot = false;
    const renumbered = new Map<number, number>();
    const pending: TextFieldOperation[] = [];
    const predictions = new Map<number, TextFieldEdit>();
    const states: FieldState[] = [];
    const windowStart = snapshot.windowStart;
    let value = initial;
    let baseline = replayBaseline(snapshot, initial);
    let editConflict = false;
    let displacedMark = false;
    const start = changed ? this.pending.length : this.replayStart(snapshot);
    for (let index = start; index < this.pending.length; index += 1) {
      const operation = this.pending[index];
      const before = index === 0 ? this.base : this.states[index - 1];
      const current = { windowStart, value };
      if (
        operation.kind === "textEdit" &&
        !compatibleEdit(before, baseline, operation)
      ) {
        // A page can finish a marked word during loss. Reissuing its commit
        // without the mark would insert the word a second time.
        if (
          operation.editSeq > this.sentBeforeReconnect &&
          !alreadyCommitted(this.states[index], current, operation)
        ) {
          editConflict = true;
          displacedMark = operation.composing;
        }
        continue;
      }
      if (operation.kind === "textEdit") displacedMark = false;
      const editSeq = pending.length + 1;
      renumbered.set(operation.editSeq, editSeq);
      const prediction = this.predictions.get(operation.editSeq);
      if (prediction !== undefined)
        predictions.set(editSeq, { ...prediction, editSeq });
      pending.push({ ...operation, editSeq });
      value = replayOperation(current, operation, prediction);
      baseline = {
        windowStart,
        value:
          operation.kind === "textSelect"
            ? { ...value, selectionEnd: operation.selectionEnd - windowStart }
            : value,
      };
      states.push({ windowStart, value });
    }
    this.nextSequence = pending.length + 1;
    this.pending = pending;
    this.predictions = predictions;
    this.states = states;
    this.base = { windowStart, value: initial };
    return {
      value,
      renumbered,
      matchedTail: !changed,
      editConflict,
      displacedMark,
    };
  }

  reconcile(
    snapshot: TextFieldSnapshot,
    lastSentSequence: number,
  ): FieldReconciliation {
    const changed =
      this.documentToken !== snapshot.documentToken ||
      this.targetToken !== snapshot.targetToken;
    const local = (offset: number): number =>
      clamp(offset - snapshot.windowStart, snapshot.text.length);
    const initial: TextFieldValue = {
      text: snapshot.text,
      selectionStart: local(snapshot.selectionStart),
      selectionEnd: local(snapshot.selectionEnd),
      composingStart:
        snapshot.composingStart === null
          ? null
          : local(snapshot.composingStart),
      composingEnd:
        snapshot.composingEnd === null ? null : local(snapshot.composingEnd),
    };
    if (changed) {
      this.documentToken = snapshot.documentToken;
      this.targetToken = snapshot.targetToken;
    }
    if (this.awaitingSnapshot)
      return this.reconcileNewSubscription(snapshot, changed, initial);
    if (changed) {
      this.pending = [];
      this.predictions.clear();
      this.nextSequence = Math.max(
        lastSentSequence + 1,
        snapshot.appliedSeq + 1,
      );
    } else {
      this.pending = this.pending.filter(
        (edit) => edit.editSeq > snapshot.appliedSeq,
      );
      for (const seq of this.predictions.keys()) {
        if (seq <= snapshot.appliedSeq) this.predictions.delete(seq);
      }
      this.nextSequence = Math.max(this.nextSequence, snapshot.appliedSeq + 1);
    }
    this.base = { windowStart: snapshot.windowStart, value: initial };
    this.states = [];
    let value = initial;
    for (const operation of this.pending) {
      value = replayOperation(
        { windowStart: snapshot.windowStart, value },
        operation,
        this.predictions.get(operation.editSeq),
      );
      this.states.push({ windowStart: snapshot.windowStart, value });
    }
    return {
      value,
      renumbered: null,
      matchedTail: true,
      editConflict: false,
      displacedMark: false,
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
    const prediction: TextFieldEdit = {
      kind: "textEdit",
      editSeq: read.editSeq,
      documentToken: read.documentToken,
      targetToken: read.targetToken,
      deleteBefore: Math.max(0, before.selectionEnd - start),
      deleteAfter: Math.max(0, oldEnd - before.selectionEnd),
      replaceComposing: false,
      text: after.text.slice(start, newEnd),
      composing: false,
    };
    if (this.pending.length === 0) this.base = { windowStart, value: before };
    this.pending.push(read);
    if (before.text !== after.text)
      this.predictions.set(read.editSeq, prediction);
    this.recordState(after, windowStart);
    return read;
  }

  edit(
    before: TextFieldValue,
    after: TextFieldValue,
    composing: boolean,
    windowStart: number,
  ): TextFieldEdit | null {
    if (this.documentToken === null || this.targetToken === null) return null;
    const { start, oldEnd, newEnd } = changedTextRange(before, after);
    if (start === oldEnd && start === newEnd) return null;
    const replaceComposing =
      before.composingStart !== null &&
      before.composingEnd !== null &&
      start >= before.composingStart &&
      oldEnd <= before.composingEnd;
    const inserted = replaceComposing
      ? after.text.slice(
          before.composingStart,
          before.composingEnd + after.text.length - before.text.length,
        )
      : after.text.slice(start, newEnd);
    if (inserted.length > 4096) return null;
    const edit: TextFieldEdit = {
      kind: "textEdit",
      editSeq: this.nextSequence++,
      documentToken: this.documentToken,
      targetToken: this.targetToken,
      deleteBefore: Math.max(0, before.selectionEnd - start),
      deleteAfter: Math.max(0, oldEnd - before.selectionEnd),
      replaceComposing,
      text: inserted,
      composing,
    };
    if (this.pending.length === 0) this.base = { windowStart, value: before };
    this.pending.push(edit);
    const applied = applyTextFieldEdit(before, edit);
    this.recordState(
      {
        ...after,
        composingStart: applied.composingStart,
        composingEnd: applied.composingEnd,
      },
      windowStart,
    );
    return edit;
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
    };
    if (this.pending.length === 0) this.base = { windowStart, value };
    this.pending.push(edit);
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

  private recordState(value: TextFieldValue, windowStart: number): void {
    this.states.push({ windowStart, value });
  }

  unacknowledged(): readonly TextFieldOperation[] {
    return this.pending;
  }
}
