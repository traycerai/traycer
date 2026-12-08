import { createContext, use, useEffect } from "react";
import type { Editor } from "@tiptap/core";
import { flushEditorDOM } from "@/editor-core/flush-editor-dom";

/**
 * Told when the composer's editor starts and stops composing a word (a phone
 * keyboard's underlined word, an input method's candidate). `false` comes
 * only once the composed text is in the editor's document, and so in its
 * draft: until then, removing the editor drops the word. `null` when nothing
 * above the editor needs to know.
 */
export const ComposerCompositionContext = createContext<
  ((composing: boolean) => void) | null
>(null);

/**
 * Reports `editor`'s compositions to the nearest
 * {@link ComposerCompositionContext}.
 *
 * Listened on the editor's own element after the view exists, so ProseMirror's
 * handler for each event has already run. The end is reported on the next
 * task, not at `compositionend`: some keyboards deliver the committed text
 * after it, in the same task. The DOM is read into the document first, so its
 * update has written the draft before anyone acts on the report.
 */
export function useComposerCompositionReport(editor: Editor | null): void {
  const report = use(ComposerCompositionContext);
  useEffect(() => {
    if (editor === null || report === null) return;
    const dom = editor.view.dom;
    let ending: number | null = null;
    const cancelEnding = () => {
      if (ending === null) return;
      window.clearTimeout(ending);
      ending = null;
    };
    const start = () => {
      cancelEnding();
      report(true);
    };
    const end = () => {
      cancelEnding();
      ending = window.setTimeout(() => {
        ending = null;
        if (editor.isDestroyed || editor.view.composing) return;
        flushEditorDOM(editor.view);
        report(false);
      }, 0);
    };
    dom.addEventListener("compositionstart", start);
    dom.addEventListener("compositionend", end);
    return () => {
      dom.removeEventListener("compositionstart", start);
      dom.removeEventListener("compositionend", end);
      cancelEnding();
      report(false);
    };
  }, [editor, report]);
}
