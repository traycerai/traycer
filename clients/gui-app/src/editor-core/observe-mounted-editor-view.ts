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

/**
 * React EditorContent can move the editor DOM out of its host without
 * unmounting the Tiptap view. Retire surfaces anchored to the old attachment
 * and follow the new host so a later move retires its surfaces too.
 */
export function observeEditorContentRemoval(
  view: EditorView,
  onRemove: () => void,
): () => void {
  const dom = view.dom;
  const host = dom.parentNode;
  if (host === null) return () => {};

  const observer = new MutationObserver((records) => {
    if (
      !records.some((record) => Array.from(record.removedNodes).includes(dom))
    ) {
      return;
    }
    observer.disconnect();
    const nextHost = dom.parentNode;
    if (nextHost !== null) observer.observe(nextHost, { childList: true });
    onRemove();
  });
  observer.observe(host, { childList: true });
  return () => observer.disconnect();
}
