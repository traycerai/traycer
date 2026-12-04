import type { Editor } from "@tiptap/core";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";

const drains = new WeakMap<Editor, Set<() => boolean>>();
const drainListeners = new WeakMap<Editor, Set<() => void>>();
const childHandoffs = new WeakMap<
  Editor,
  Set<(doc: ProseMirrorNode) => (() => void) | null>
>();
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

export function registerEditorChildHandoff(
  editor: Editor,
  prepare: (doc: ProseMirrorNode) => (() => void) | null,
): () => void {
  let entries = childHandoffs.get(editor);
  if (entries === undefined) {
    entries = new Set();
    childHandoffs.set(editor, entries);
  }
  entries.add(prepare);
  const registered = entries;
  return () => {
    registered.delete(prepare);
    if (registered.size === 0) childHandoffs.delete(editor);
  };
}

export function prepareEditorChildHandoffs(
  editor: Editor,
  doc: ProseMirrorNode,
): Array<() => void> | null {
  const installs: Array<() => void> = [];
  for (const prepare of childHandoffs.get(editor) ?? []) {
    const install = prepare(doc);
    if (install === null) return null;
    installs.push(install);
  }
  return installs;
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

/** Flush child input before taking the final authoring cut. */
export function drainEditorInput(editor: Editor): boolean {
  if (editor.isDestroyed || editor.view.composing) return false;
  for (const drain of drains.get(editor) ?? []) {
    if (!drain()) return false;
  }
  return true;
}
