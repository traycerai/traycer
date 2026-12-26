import type { BrowserFieldReaderSample } from "@traycer/protocol/host/browser/field-reader";

/**
 * How long the page's report of what was typed may take: a frame, or a few
 * on a page that is busy with its own load.
 */
const REPORT_WAIT_MS = 100;

/** Where a field's caret or its selection is. */
export type FieldSelection = Pick<
  BrowserFieldReaderSample,
  "selectionStart" | "selectionEnd"
>;

interface Typing {
  readonly text: string | null;
  /** What the page had last reported by then. */
  readonly before: BrowserFieldReaderSample | null;
  /** Where all of it leaves the caret, if that is known. */
  readonly caret: number | null;
  /** Its wait ran out. A report of it may still come, but nobody waits. */
  readonly late: boolean;
}

/**
 * What the page's field reader last said the field holds. While a load runs, a
 * question to the page waits, but the reports it sends by itself go on, so the
 * last one stands for an answer.
 */
export class FieldReports {
  private last: BrowserFieldReaderSample | null = null;
  /** What was typed last, until the page shows it. */
  private unreported: Typing | null = null;
  private next = Promise.withResolvers<void>();

  /** The page's own report. */
  reported(sample: BrowserFieldReaderSample): void {
    const { last, unreported } = this;
    if (
      last?.documentToken === sample.documentToken &&
      sample.sampleSeq <= last.sampleSeq
    )
      return;
    this.last = sample;
    if (unreported !== null && showsTyping(sample, unreported))
      this.unreported = null;
    this.wake();
  }

  /** The page's answer to a question put after all that was typed. */
  answered(sample: BrowserFieldReaderSample): void {
    this.last = sample;
    this.unreported = null;
    this.wake();
  }

  /**
   * Input that can change the field's text goes to the page: `text` at its
   * caret, `""` for a deletion, or `null` where only the page knows what it
   * does. Several keys may do it, and the page can report after each, so
   * `caretAfter` says where all of them leave the caret of a field, or `null`
   * where that can't be known.
   */
  typing(
    text: string | null,
    caretAfter: (field: FieldSelection) => number | null,
  ): void {
    const field = this.selection();
    this.unreported = {
      text,
      before: this.last,
      caret: field === null ? null : caretAfter(field),
      late: false,
    };
  }

  /** Where the next typing goes, as far as that is known. */
  private selection(): FieldSelection | null {
    if (this.unreported === null) return this.last;
    const { caret, late } = this.unreported;
    return caret === null || late
      ? null
      : { selectionStart: caret, selectionEnd: caret };
  }

  /** The reader stopped, or its page is gone: no report of it counts any more. */
  clear(): void {
    this.last = null;
    this.unreported = null;
    this.wake();
  }

  now(): BrowserFieldReaderSample | null {
    return this.last;
  }

  /**
   * As `now`, once the page has reported what was typed last. A page may make
   * something else of the typing, so after `REPORT_WAIT_MS` any change counts.
   * `null` when none came; nobody waits for the same typing twice.
   */
  async onceTyped(): Promise<BrowserFieldReaderSample | null> {
    const late = Promise.withResolvers<"late">();
    const timer = setTimeout(() => {
      // An app that stood still may have the report waiting behind this turn.
      setImmediate(() => late.resolve("late"));
    }, REPORT_WAIT_MS);
    try {
      while (this.unreported?.late === false && this.last !== null) {
        const heard = await Promise.race([this.next.promise, late.promise]);
        if (heard === "late") return this.changedAtLeast();
      }
      return this.last;
    } finally {
      clearTimeout(timer);
    }
  }

  private changedAtLeast(): BrowserFieldReaderSample | null {
    const { last, unreported } = this;
    if (unreported !== null) this.unreported = { ...unreported, late: true };
    return last !== null &&
      (unreported === null ||
        (changedSince(last, unreported.before) &&
          !showsWhatGoes(last, unreported)))
      ? last
      : null;
  }

  private wake(): void {
    this.next.resolve();
    this.next = Promise.withResolvers<void>();
  }
}

/**
 * Whether `field` is what the typing left. Where the caret goes is known, it
 * tells: a text typed over its like changes nothing, and one that a page
 * completes by itself has the rest of the word selected behind it.
 */
function showsTyping(field: BrowserFieldReaderSample, typing: Typing): boolean {
  const { text, before, caret } = typing;
  return (
    (caret === null
      ? changedSince(field, before)
      : field.selectionStart === caret) &&
    !showsWhatGoes(field, typing) &&
    endsAtCaret(field, text ?? "")
  );
}

/**
 * Whether `field` only has selected what the typing takes the place of: an edit
 * has the page select that first, and the page reports it by itself.
 */
function showsWhatGoes(
  field: BrowserFieldReaderSample,
  { text, before, caret }: Typing,
): boolean {
  return (
    field.selectionStart !== field.selectionEnd &&
    (before === null || field.text === before.text) &&
    (text === "" || (caret !== null && field.selectionStart !== caret))
  );
}

/** Whether the text or the caret in `field` is another than in `before`. */
function changedSince(
  field: BrowserFieldReaderSample,
  before: BrowserFieldReaderSample | null,
): boolean {
  return (
    field.documentToken !== before?.documentToken ||
    field.targetToken !== before.targetToken ||
    field.windowStart !== before.windowStart ||
    field.text !== before.text ||
    field.selectionStart !== before.selectionStart ||
    field.selectionEnd !== before.selectionEnd
  );
}

/** Whether the caret in `field` stands right behind `text`. */
export function endsAtCaret(
  field: BrowserFieldReaderSample,
  text: string,
): boolean {
  const { selectionStart, windowStart } = field;
  return withPlainSpaces(
    field.text.slice(0, selectionStart - windowStart),
  ).endsWith(withPlainSpaces(text));
}

/** An editor may hold a typed space as one that does not break. */
function withPlainSpaces(text: string): string {
  return text.replaceAll("\u00a0", " ");
}
