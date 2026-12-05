import type { Editor } from "@tiptap/core";
import {
  editorOverlayAttachment,
  observeEditorOverlay,
} from "./editor-overlay-scope";

const EDITABILITY_CHANGED = "artifact-editor-editability-changed";

/** Update the view and notify embedded editors that retain their own controls. */
export function setArtifactEditorEditable(
  editor: Editor,
  editable: boolean,
): void {
  const changed = editor.isEditable !== editable;
  editor.setEditable(editable, false);
  if (changed) {
    editorOverlayAttachment(editor)?.read((view) =>
      view.dom.dispatchEvent(new Event(EDITABILITY_CHANGED)),
    );
  }
}

export function observeArtifactEditorEditable(
  editor: Editor,
  notify: () => void,
): () => void {
  return observeEditorOverlay(editor, (attachment) => {
    const unsubscribe = attachment.listen(EDITABILITY_CHANGED, notify, false);
    // A change can happen while the view is detached, before this listener is
    // installed on the next mounted view.
    notify();
    return unsubscribe;
  });
}
