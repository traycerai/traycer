import type { Editor } from "@tiptap/core";

const drains = new WeakMap<Editor, Set<() => boolean>>();
const drainListeners = new WeakMap<Editor, Set<() => void>>();
const childChangeListeners = new WeakMap<Editor, Set<() => void>>();

export function notifyEditorInputSettled(editor: Editor): void {
  for (const listener of drainListeners.get(editor) ?? []) listener();
}

export function observeEditorDrainsChanged(
  editor: Editor,
  listener: () => void,
): () => void {
  let entries = drainListeners.get(editor);
  if (entries === undefined) {
    entries = new Set();
    drainListeners.set(editor, entries);
  }
  entries.add(listener);
  const registered = entries;
  return () => {
    registered.delete(listener);
    if (registered.size === 0) drainListeners.delete(editor);
  };
}

export function notifyEditorChildChange(editor: Editor): void {
  for (const listener of childChangeListeners.get(editor) ?? []) listener();
}

export function observeEditorChildChanges(
  editor: Editor,
  listener: () => void,
): () => void {
  let entries = childChangeListeners.get(editor);
  if (entries === undefined) {
    entries = new Set();
    childChangeListeners.set(editor, entries);
  }
  entries.add(listener);
  const registered = entries;
  return () => {
    registered.delete(listener);
    if (registered.size === 0) childChangeListeners.delete(editor);
  };
}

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
    // React may replace the drain in the same commit; observe the final set.
    queueMicrotask(() => notifyEditorInputSettled(editor));
  };
}

/**
 * Flush child input before taking the final authoring cut. A composition in
 * the editor itself does not refuse: the cut carries what it has composed.
 */
export function drainEditorInput(editor: Editor): boolean {
  if (editor.isDestroyed) return false;
  for (const drain of drains.get(editor) ?? []) {
    if (!drain()) return false;
  }
  return true;
}
