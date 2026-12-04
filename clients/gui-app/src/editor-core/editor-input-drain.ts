import type { Editor } from "@tiptap/core";

const drains = new WeakMap<Editor, Set<() => boolean>>();

/** A child editor registers its pending input while it is mounted. */
export function registerEditorInputDrain(
  editor: Editor,
  drain: () => boolean,
): () => void {
  let entries = drains.get(editor);
  if (entries === undefined) {
    entries = new Set();
    drains.set(editor, entries);
  }
  entries.add(drain);
  const registered = entries;
  return () => {
    registered.delete(drain);
    if (registered.size === 0) drains.delete(editor);
  };
}

/** Flush child input before taking the final authoring cut. */
export function drainEditorInput(editor: Editor): boolean {
  if (editor.isDestroyed || editor.view.composing) return false;
  for (const drain of drains.get(editor) ?? []) {
    if (!drain()) return false;
  }
  return true;
}
