import type { Editor } from "@tiptap/core";
import type { Transaction } from "@tiptap/pm/state";

// Our paste handler inserts prepared content, so Tiptap must not run its paste rules.
export const COMPOSER_PASTE_META = "traycerComposerPaste";

const gestures = new WeakMap<object, object>();
const commands = new WeakSet<object>();
const background = new WeakSet<object>();

/** ProseMirror keymaps and DOM handlers can dispatch before the event returns. */
export function beginComposerInput(view: object): void {
  const gesture = {};
  gestures.set(view, gesture);
  queueMicrotask(() => {
    if (gestures.get(view) === gesture) gestures.delete(view);
  });
}

/** Out-of-editor commands such as picker insertions still belong to a gesture. */
export function authorComposerCommand<T>(editor: Editor, command: () => T): T {
  const view = editor.view;
  const nested = commands.has(view);
  commands.add(view);
  try {
    return command();
  } finally {
    if (!nested) commands.delete(view);
  }
}

export function applyComposerAttachmentResult<T>(
  editor: Editor,
  command: () => T,
): T {
  const view = editor.view;
  const nested = background.has(view);
  background.add(view);
  try {
    return command();
  } finally {
    if (!nested) background.delete(view);
  }
}

export function isAuthoredComposerUpdate(
  editor: Editor,
  transaction: Transaction,
): boolean {
  if (!transaction.docChanged || background.has(editor.view)) return false;
  const uiEvent: unknown = transaction.getMeta("uiEvent");
  return (
    typeof transaction.getMeta("composition") === "number" ||
    transaction.getMeta(COMPOSER_PASTE_META) === true ||
    uiEvent === "paste" ||
    uiEvent === "cut" ||
    uiEvent === "drop" ||
    commands.has(editor.view) ||
    gestures.has(editor.view)
  );
}
