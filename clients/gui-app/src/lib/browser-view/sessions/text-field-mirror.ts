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

interface FieldReconciliation {
  readonly value: TextFieldValue;
  /** Non-null on the first snapshot of a replacement subscription. */
  readonly renumbered: ReadonlyMap<number, number> | null;
  readonly matchedTail: boolean;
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
      state.windowStart + state.value.selectionEnd === snapshot.selectionEnd
    )
      matched = index;
  }
  return matched;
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
    this.awaitingSnapshot = true;
    this.sentBeforeReconnect = lastSentSequence;
  }

  private reconcileNewSubscription(
    snapshot: TextFieldSnapshot,
    changed: boolean,
  ): { renumbered: Map<number, number>; matchedTail: boolean } {
    this.awaitingSnapshot = false;
    const renumbered = new Map<number, number>();
    const sentRead = this.pending.some(
      (operation) =>
        operation.kind === "textRead" &&
        operation.editSeq <= this.sentBeforeReconnect,
    );
    let matched = changed
      ? -1
      : matchingPrefix(this.base, this.states, snapshot);
    // Unsent operations cannot be reflected by the page, even if its new
    // value happens to match their optimistic result.
    const firstUnsent = this.pending.findIndex(
      (operation) => operation.editSeq > this.sentBeforeReconnect,
    );
    if (matched >= 0 && firstUnsent >= 0)
      matched = Math.min(matched, firstUnsent);
    const matchedTail = !changed;
    let tail: TextFieldOperation[] = [];
    if (!changed && (sentRead || matched < 0))
      tail = this.pending.filter(
        (operation) => operation.editSeq > this.sentBeforeReconnect,
      );
    else if (!changed && matched >= 0) tail = this.pending.slice(matched);
    const oldPredictions = this.predictions;
    this.predictions = new Map();
    this.pending = tail.map((operation, index) => {
      const editSeq = index + 1;
      renumbered.set(operation.editSeq, editSeq);
      const prediction = oldPredictions.get(operation.editSeq);
      if (prediction !== undefined)
        this.predictions.set(editSeq, { ...prediction, editSeq });
      return { ...operation, editSeq };
    });
    this.nextSequence = this.pending.length + 1;
    return { renumbered, matchedTail };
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
    let renumbered: Map<number, number> | null = null;
    let matchedTail = true;
    if (this.awaitingSnapshot) {
      ({ renumbered, matchedTail } = this.reconcileNewSubscription(
        snapshot,
        changed,
      ));
    } else if (changed) {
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
    if (changed) {
      this.documentToken = snapshot.documentToken;
      this.targetToken = snapshot.targetToken;
    }
    this.base = { windowStart: snapshot.windowStart, value: initial };
    this.states = [];
    let value = initial;
    for (const operation of this.pending) {
      if (operation.kind === "textEdit")
        value = applyTextFieldEdit(value, operation);
      else if (operation.kind === "textSelect")
        value = {
          ...value,
          selectionStart: local(operation.selectionStart),
          selectionEnd: local(operation.selectionEnd),
          composingStart: null,
          composingEnd: null,
        };
      else {
        const prediction = this.predictions.get(operation.editSeq);
        if (prediction !== undefined)
          value = applyTextFieldEdit(value, prediction);
      }
      this.states.push({ windowStart: snapshot.windowStart, value });
    }
    return { value, renumbered, matchedTail };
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
