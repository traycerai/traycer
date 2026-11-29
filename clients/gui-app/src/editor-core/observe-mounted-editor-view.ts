import type { Editor } from "@tiptap/core";
import type { EditorView } from "@tiptap/pm/view";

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
    if (!editor.isDestroyed) detach = attach(editor.view) ?? undefined;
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
