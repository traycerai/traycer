import type { Editor } from "@tiptap/core";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import type * as Y from "yjs";

const EDITOR_HANDOFF = "artifact-editor-handoff";

export interface EditorHandoffDocuments {
  readonly previous: ProseMirrorNode;
  readonly outgoing: Y.Doc;
  readonly successor: Y.Doc;
}

export function notifyEditorHandoff(
  editor: Editor,
  documents: EditorHandoffDocuments | undefined,
): void {
  editor.view.dom.dispatchEvent(
    new CustomEvent(EDITOR_HANDOFF, { detail: documents }),
  );
}

export function observeEditorHandoff(
  editor: Editor,
  listener: (documents: EditorHandoffDocuments | undefined) => void,
): () => void {
  const root = editor.view.dom;
  const handler = (event: Event) =>
    listener((event as CustomEvent<EditorHandoffDocuments | undefined>).detail);
  root.addEventListener(EDITOR_HANDOFF, handler);
  return () => root.removeEventListener(EDITOR_HANDOFF, handler);
}
