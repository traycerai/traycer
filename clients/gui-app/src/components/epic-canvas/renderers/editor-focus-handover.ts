import type { Editor } from "@tiptap/core";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { type Selection, TextSelection } from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";
import { carrySelection } from "@/editor-core/carry-selection";
import { mountedEditorView } from "@/editor-core/observe-mounted-editor-view";
import type { NativeScrollHandover } from "@/hooks/scroll/use-native-div-scroll-restoration";

export interface EditorFocusHandover {
  readonly capture: (editor: Editor) => void;
  readonly restore: (editor: Editor) => void;
  readonly captureScroll: (capture: () => void) => void;
  readonly scroll: NativeScrollHandover;
}

interface KeptFocus {
  readonly tile: string;
  readonly doc: ProseMirrorNode;
  readonly selection: Selection;
  readonly ownerDocument: Document;
  scrollInterrupted: boolean;
}

const SCROLL_INPUT = ["wheel", "touchmove", "keydown", "pointerdown"] as const;
const SCROLL_KEY = /^(Arrow(Up|Down|Left|Right)|Page(Up|Down)|Home|End| )$/;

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
  let scroll: { readonly tile: string; cancelled: boolean } | null = null;
  let scrollOwner: Document | null = null;
  const discardScroll = (event: Event): void => {
    if (event instanceof KeyboardEvent && !SCROLL_KEY.test(event.key)) return;
    if (kept !== null) kept.scrollInterrupted = true;
    if (scroll !== null) scroll.cancelled = true;
  };
  const releaseScrollInput = (): void => {
    if (kept !== null || scroll !== null) return;
    for (const type of SCROLL_INPUT)
      scrollOwner?.removeEventListener(type, discardScroll, true);
    scrollOwner = null;
  };
  const clearFocus = (): void => {
    const owner = kept?.ownerDocument;
    kept = null;
    owner?.removeEventListener("focusin", clearFocus, true);
    owner?.removeEventListener("pointerdown", clearFocus, true);
    owner?.removeEventListener("click", clearFocus, true);
    owner?.defaultView?.removeEventListener("blur", clearFocus);
    releaseScrollInput();
  };

  return {
    clear: () => {
      scroll = null;
      clearFocus();
    },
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
          scrollInterrupted: false,
        };
        ownerDocument.addEventListener("focusin", clearFocus, true);
        ownerDocument.addEventListener("pointerdown", clearFocus, true);
        ownerDocument.addEventListener("click", clearFocus, true);
        ownerDocument.defaultView?.addEventListener("blur", clearFocus);
        if (scrollOwner === null) {
          scrollOwner = ownerDocument;
          for (const type of SCROLL_INPUT) {
            ownerDocument.addEventListener(type, discardScroll, {
              capture: true,
              passive: true,
            });
          }
        }
      },
      captureScroll: (capture) => {
        if (kept?.tile === tile && scroll?.tile !== tile) {
          capture();
          scroll = { tile, cancelled: kept.scrollInterrupted };
        }
      },
      scroll: {
        read: () => {
          if (scroll?.tile !== tile) return null;
          return scroll.cancelled ? "skip" : "restore";
        },
        finish: () => {
          if (scroll?.tile === tile) scroll = null;
          releaseScrollInput();
        },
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
        clearFocus();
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
