import CollaborationCaret from "@tiptap/extension-collaboration-caret";

const WORD_JOINER = "\u2060";

/**
 * Renders a remote collaborator's caret widget for `yCursorPlugin`.
 *
 * Wraps Tiptap's caret label in U+2060 word joiners (matching `y-prosemirror`'s
 * `defaultCursorBuilder`). Because `.collaboration-carets__label` is absolutely
 * positioned, the `contenteditable="false"` caret `<span>` otherwise has no
 * in-flow content; when a peer's caret sits at column 0 (`side: 10`), Chromium's
 * `End`, `Shift+End`, and `Selection.modify(..., "forward", "lineboundary")`
 * stall before it.
 */
export function renderCollaborationCaret(
  user: Record<string, unknown>,
): HTMLElement {
  const caret = CollaborationCaret.options.render(user);
  const doc = caret.ownerDocument;
  caret.insertBefore(doc.createTextNode(WORD_JOINER), caret.firstChild);
  caret.appendChild(doc.createTextNode(WORD_JOINER));
  return caret;
}
