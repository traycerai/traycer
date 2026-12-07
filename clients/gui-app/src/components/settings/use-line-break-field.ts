import { useCallback, useState, type ClipboardEvent } from "react";

/** A single-line field drops a value's line breaks, CR or LF. */
export function hasLineBreak(value: string): boolean {
  return /[\r\n]/.test(value);
}

interface LineBreakField {
  /** The row shows its multi-line field. */
  readonly multiline: boolean;
  readonly onPaste: (event: ClipboardEvent<HTMLInputElement>) => void;
  /** Focuses the multi-line field with the caret after a pasted text. */
  readonly placeCaret: (field: HTMLTextAreaElement | null) => void;
}

/**
 * Which field a value row shows. The multi-line one once `lineBreak` holds (the
 * saved value or the draft has a line break) or a paste brings one, and from
 * then on for the row's life, so removing the last line break never swaps the
 * field under the caret. A paste with a line break is taken before the
 * single-line field strips it: the value gets the pasted text in place of the
 * selection, with its line breaks as LF, as the multi-line field reads them.
 */
export function useLineBreakField(
  lineBreak: boolean,
  onValue: (value: string) => void,
): LineBreakField {
  const [kept, setKept] = useState(lineBreak);
  if (lineBreak && !kept) setKept(true);
  const [caret, setCaret] = useState<number | null>(null);
  // Called again only when the caret changes, so focus is placed once.
  const placeCaret = useCallback(
    (field: HTMLTextAreaElement | null) => {
      if (field === null || caret === null) return;
      field.focus();
      field.setSelectionRange(caret, caret);
    },
    [caret],
  );
  return {
    multiline: kept || caret !== null,
    onPaste: (event) => {
      const text = event.clipboardData.getData("text/plain");
      if (!hasLineBreak(text)) return;
      event.preventDefault();
      const lines = text.replace(/\r\n?/g, "\n");
      const field = event.currentTarget;
      const start = field.selectionStart ?? field.value.length;
      const end = field.selectionEnd ?? start;
      setCaret(start + lines.length);
      onValue(field.value.slice(0, start) + lines + field.value.slice(end));
    },
    placeCaret,
  };
}
