import CollaborationCaret from "@tiptap/extension-collaboration-caret";

const WORD_JOINER = "\u2060";

/**
 * Renders a remote collaborator's caret widget for `yCursorPlugin`.
 *
 * Prepends a single leading U+2060 word joiner before Tiptap's caret label.
 * Because `.collaboration-carets__label` is absolutely positioned, the
 * `contenteditable="false"` caret `<span>` otherwise has no in-flow content,
 * causing Chromium's `End`, `Shift+End`, and
 * `Selection.modify(..., "forward", "lineboundary")` to stall at column 0
 * (`side: 10`).
 *
 * Intentionally omits the trailing U+2060 that `y-prosemirror`'s
 * `defaultCursorBuilder` appends: when a peer's caret stands at the end of a
 * word, a trailing word joiner bridges the following space into the word so
 * `Ctrl+Delete` / `Ctrl+Right` (Option on macOS) consumes the next word too.
 */
export function renderCollaborationCaret(
  user: Record<string, unknown>,
): HTMLElement {
  const caret = CollaborationCaret.options.render(user);
  const doc = caret.ownerDocument;
  caret.insertBefore(doc.createTextNode(WORD_JOINER), caret.firstChild);
  return caret;
}
