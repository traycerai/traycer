import type { Editor } from "@tiptap/core";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { type Selection, TextSelection } from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";
import { carrySelection } from "@/editor-core/carry-selection";
import { mountedEditorView } from "@/editor-core/observe-mounted-editor-view";

export interface EditorFocusHandover {
  readonly capture: (editor: Editor) => void;
  readonly restore: (editor: Editor) => void;
}

interface KeptFocus {
  readonly tile: string;
  readonly doc: ProseMirrorNode;
  readonly selection: Selection;
  readonly ownerDocument: Document;
}

export interface EditorFocusScope {
  readonly clear: () => void;
  readonly forTile: (tile: string) => EditorFocusHandover;
}

function readSelection(view: EditorView): Selection {
  const { doc, selection } = view.state;
  const dom = view.dom.ownerDocument.getSelection();
  if (
    dom === null ||
    dom.anchorNode === null ||
    dom.focusNode === null ||
    !view.dom.contains(dom.anchorNode) ||
    !view.dom.contains(dom.focusNode)
  )
    return selection;
  // The browser can already have the new range while ProseMirror is still
  // waiting on selectionchange.
  const anchor = view.posAtDOM(dom.anchorNode, dom.anchorOffset);
  const head = view.posAtDOM(dom.focusNode, dom.focusOffset);
  if (anchor === selection.anchor && head === selection.head) return selection;
  return TextSelection.between(doc.resolve(anchor), doc.resolve(head));
}

/** One pending handover per canvas, including while the canvas is unmounted. */
export function createEditorFocusScope(): EditorFocusScope {
  let kept: KeptFocus | null = null;
  const clear = (): void => {
    const owner = kept?.ownerDocument;
    kept = null;
    owner?.removeEventListener("focusin", clear, true);
    owner?.removeEventListener("pointerdown", clear, true);
    owner?.removeEventListener("click", clear, true);
    owner?.defaultView?.removeEventListener("blur", clear);
  };

  return {
    clear,
    forTile: (tile: string): EditorFocusHandover => ({
      capture: (editor) => {
        const view = mountedEditorView(editor);
        if (
          kept !== null ||
          view === null ||
          !view.editable ||
          view.root.activeElement !== view.dom
        )
          return;

        const ownerDocument = view.dom.ownerDocument;
        kept = {
          tile,
          doc: view.state.doc,
          selection: readSelection(view),
          ownerDocument,
        };
        ownerDocument.addEventListener("focusin", clear, true);
        ownerDocument.addEventListener("pointerdown", clear, true);
        ownerDocument.addEventListener("click", clear, true);
        ownerDocument.defaultView?.addEventListener("blur", clear);
      },
      restore: (editor) => {
        const view = mountedEditorView(editor);
        if (
          kept?.tile !== tile ||
          view === null ||
          !view.dom.isConnected ||
          !view.editable ||
          view.dom.closest("[inert]") !== null
        )
          return;

        const { doc, selection, ownerDocument } = kept;
        clear();
        const focused = view.root.activeElement;
        if (
          focused !== null &&
          focused !== ownerDocument.body &&
          focused !== view.dom
        )
          return;

        const { state } = view;
        const carried = carrySelection(selection, doc, state.doc);
        if (!carried.eq(state.selection))
          view.dispatch(state.tr.setSelection(carried));
        view.focus();
      },
    }),
  };
}
