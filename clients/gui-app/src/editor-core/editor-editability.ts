import type { Editor } from "@tiptap/core";

const EDITABILITY_CHANGED = "artifact-editor-editability-changed";

/** Update the view and notify embedded editors that retain their own controls. */
export function setArtifactEditorEditable(
  editor: Editor,
  editable: boolean,
): void {
  const changed = editor.isEditable !== editable;
  editor.setEditable(editable, false);
  if (changed) editor.view.dom.dispatchEvent(new Event(EDITABILITY_CHANGED));
}

export function observeArtifactEditorEditable(
  editor: Editor,
  notify: () => void,
): () => void {
  const root = editor.view.dom;
  root.addEventListener(EDITABILITY_CHANGED, notify);
  return () => root.removeEventListener(EDITABILITY_CHANGED, notify);
}
