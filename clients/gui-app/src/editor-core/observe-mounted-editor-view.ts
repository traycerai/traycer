import type { Editor } from "@tiptap/core";
import type { EditorView } from "@tiptap/pm/view";

export function mountedEditorView(editor: Editor): EditorView | null {
  return editor.isDestroyed ? null : editor.view;
}

/** Keep view-specific effects attached through Tiptap mount and unmount. */
export function observeMountedEditorView(
  editor: Editor,
  attach: (view: EditorView) => (() => void) | void,
): () => void {
  let detach: (() => void) | undefined;
  const unmount = () => {
    detach?.();
    detach = undefined;
  };
  const mount = () => {
    unmount();
    const view = mountedEditorView(editor);
    if (view !== null) detach = attach(view) ?? undefined;
  };
  editor.on("mount", mount);
  editor.on("unmount", unmount);
  mount();
  return () => {
    editor.off("mount", mount);
    editor.off("unmount", unmount);
    unmount();
  };
}
