import type { Editor } from "@tiptap/core";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import type * as Y from "yjs";

const listeners = new WeakMap<
  Editor,
  Set<(documents: EditorHandoffDocuments | undefined) => void>
>();

export interface EditorHandoffDocuments {
  readonly previous: ProseMirrorNode;
  readonly outgoing: Y.Doc;
  readonly successor: Y.Doc;
}

export function notifyEditorHandoff(
  editor: Editor,
  documents: EditorHandoffDocuments | undefined,
): void {
  for (const listener of listeners.get(editor) ?? []) listener(documents);
}

export function observeEditorHandoff(
  editor: Editor,
  listener: (documents: EditorHandoffDocuments | undefined) => void,
): () => void {
  let entries = listeners.get(editor);
  if (entries === undefined) {
    entries = new Set();
    listeners.set(editor, entries);
  }
  entries.add(listener);
  const registered = entries;
  return () => {
    registered.delete(listener);
    if (registered.size === 0) listeners.delete(editor);
  };
}
