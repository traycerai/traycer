/**
 * Cmd+Fn+Delete deletes from the caret to the end of the line in every text
 * box, the mirror of Cmd+Delete, which macOS already binds to delete to the
 * start of the line. macOS binds nothing to Cmd+Fn+Delete, so a text box
 * otherwise ignores it, while code editors and terminals (VS Code, Zed,
 * Ghostty) delete to the end of the line, as this app's CodeMirror editors and
 * terminal tiles do.
 *
 * One window listener covers every text area, input and rich-text editor
 * without per-box wiring. It sees the key first, in the capture phase, but
 * defers the deletion to the field itself, after the field's own listeners:
 * CodeMirror, ProseMirror (joining the next line at the end of a paragraph)
 * and the terminal tile handle the key there and claim it with
 * preventDefault. Acting at the field rather than in the window's bubble phase
 * also reaches fields whose handlers stop the key from bubbling to keep
 * canvas and list shortcuts out.
 *
 * Returns the disposer.
 */
export function installDeleteToLineEnd(target: Window): () => void {
  target.addEventListener("keydown", armDeleteToLineEnd, { capture: true });
  return () => {
    target.removeEventListener("keydown", armDeleteToLineEnd, {
      capture: true,
    });
  };
}

function armDeleteToLineEnd(event: KeyboardEvent): void {
  if (event.isComposing) return;
  if (
    event.key !== "Delete" ||
    !event.metaKey ||
    event.altKey ||
    event.ctrlKey ||
    event.shiftKey
  ) {
    return;
  }
  // A key typed inside a shadow root (the diff editor) reaches the window
  // retargeted to the shadow host; the composed path still names the field.
  const field = event.composedPath()[0];
  if (!(field instanceof HTMLElement) || !holdsEditableText(field)) return;
  field.addEventListener(
    "keydown",
    (keyAtField) => {
      // A capture listener that stopped this key leaves the listener for the
      // field's next key, which must not act on it.
      if (keyAtField !== event || event.defaultPrevented) return;
      deleteFromCaretToLineEnd(field);
      event.preventDefault();
    },
    { once: true },
  );
}

function holdsEditableText(field: HTMLElement): boolean {
  if (
    field instanceof HTMLTextAreaElement ||
    field instanceof HTMLInputElement
  ) {
    // `selectionStart` is null for inputs that hold no editable text run
    // (checkbox, number, email).
    return !field.readOnly && !field.disabled && field.selectionStart !== null;
  }
  return field.isContentEditable;
}

/**
 * Extends a collapsed caret to the end of the line as laid out on screen, the
 * same reach Cmd+Delete has going left, then runs the browser's own forward
 * delete; a selection is deleted as it stands, as Delete does. Going through
 * the browser's editing command keeps the deletion on the field's undo stack
 * and lets ProseMirror and React see it as an ordinary edit.
 */
function deleteFromCaretToLineEnd(field: HTMLElement): void {
  const selection = window.getSelection();
  if (selection === null) return;
  const caretIsCollapsed =
    field instanceof HTMLTextAreaElement || field instanceof HTMLInputElement
      ? field.selectionStart === field.selectionEnd
      : selection.isCollapsed;
  if (caretIsCollapsed) selection.modify("extend", "forward", "lineboundary");
  // eslint-disable-next-line @typescript-eslint/no-deprecated -- the browser's editing command is the only way to edit a field that keeps native undo and fires the input events editors and React listen to
  document.execCommand("forwardDelete");
}
