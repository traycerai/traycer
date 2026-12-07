import { useCallback, useState, type ClipboardEvent } from "react";

/** A single-line field drops a value's line breaks, CR or LF. */
export function hasLineBreak(value: string): boolean {
  return /[\r\n]/.test(value);
}

interface LineBreakPaste {
  /** A paste brought a line break: the row shows its multi-line field. */
  readonly pasted: boolean;
  readonly onPaste: (event: ClipboardEvent<HTMLInputElement>) => void;
  /** Focuses the multi-line field with the caret after the pasted text. */
  readonly placeCaret: (field: HTMLTextAreaElement | null) => void;
}

/**
 * Takes a paste with a line break before the single-line field strips it: the
 * value gets the pasted text in place of the selection, with its line breaks
 * as LF, as the multi-line field the row switches to would read them.
 */
export function useLineBreakPaste(
  onValue: (value: string) => void,
): LineBreakPaste {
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
    pasted: caret !== null,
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
