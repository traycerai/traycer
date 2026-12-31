import { useCallback, useState, type ClipboardEvent } from "react";

/** A single-line field drops a value's line breaks, CR or LF. */
export function hasLineBreak(value: string): boolean {
  return /[\r\n]/.test(value);
}

interface LineBreakField {
  readonly multiline: boolean;
  readonly onPaste: (event: ClipboardEvent<HTMLInputElement>) => void;
  /** Focuses the multi-line field with the caret after a pasted text. */
  readonly placeCaret: (field: HTMLTextAreaElement | null) => void;
}

/**
 * Keep multiline mode for the row's lifetime once a value or paste contains a
 * break, so deleting it preserves the caret. Intercept paste before the input
 * strips breaks and replace the selection with text normalized to LF.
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
