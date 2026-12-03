import type { Editor } from "@tiptap/core";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import type { Selection } from "@tiptap/pm/state";
import { carrySelection } from "@/editor-core/carry-selection";
import { mountedEditorView } from "@/editor-core/observe-mounted-editor-view";

/**
 * Keeps the person's focus and selection in one document while its editor is
 * replaced, or cannot be used for a moment. A document that moves to another
 * server, and several smaller changes, come with a new editor.
 */
export interface EditorFocusHandover {
  /**
   * Before `editor` goes, is sealed, or loses its focus to an inert canvas.
   * Kept only if it has the focus.
   */
  readonly capture: (editor: Editor) => void;
  /**
   * Gives what was kept to `editor`, in the same turn. An editor that cannot be
   * used yet leaves it for the next call.
   */
  readonly restore: (editor: Editor) => void;
  readonly drop: () => void;
}

export function createEditorFocusHandover(): EditorFocusHandover {
  let kept: {
    readonly doc: ProseMirrorNode;
    readonly selection: Selection;
  } | null = null;
  // The person, or another surface, went elsewhere before the next editor came.
  const drop = (): void => {
    kept = null;
    document.removeEventListener("focusin", drop, true);
    document.removeEventListener("pointerdown", drop, true);
  };
  return {
    capture: (editor) => {
      const view = mountedEditorView(editor);
      if (view === null || !view.hasFocus()) return;
      const { doc, selection } = view.state;
      kept = { doc, selection };
      document.addEventListener("focusin", drop, true);
      document.addEventListener("pointerdown", drop, true);
    },
    restore: (editor) => {
      const view = mountedEditorView(editor);
      if (
        kept === null ||
        view === null ||
        !view.editable ||
        view.dom.closest("[inert]") !== null
      )
        return;
      const { doc, selection } = kept;
      drop();
      const focused = document.activeElement;
      if (
        focused !== null &&
        focused !== document.body &&
        focused !== view.dom
      )
        return;
      const { state } = view;
      const carried = carrySelection(selection, doc, state.doc);
      if (!carried.eq(state.selection))
        view.dispatch(state.tr.setSelection(carried));
      view.focus();
    },
    drop,
  };
}
