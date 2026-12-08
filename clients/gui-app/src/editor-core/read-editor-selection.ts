import { TextSelection, type Selection } from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";

/** Read the browser range when it is ahead of ProseMirror's selection event. */
export function readEditorSelection(view: EditorView): Selection {
  const { doc, selection } = view.state;
  if (!(selection instanceof TextSelection)) return selection;
  const dom = view.dom.ownerDocument.getSelection();
  if (
    dom === null ||
    dom.anchorNode === null ||
    dom.focusNode === null ||
    !view.dom.contains(dom.anchorNode) ||
    !view.dom.contains(dom.focusNode)
  )
    return selection;
  const anchor = view.posAtDOM(dom.anchorNode, dom.anchorOffset);
  const head = view.posAtDOM(dom.focusNode, dom.focusOffset);
  if (anchor === selection.anchor && head === selection.head) return selection;
  return TextSelection.between(doc.resolve(anchor), doc.resolve(head));
}
