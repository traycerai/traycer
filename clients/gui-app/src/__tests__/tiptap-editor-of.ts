import { Editor } from "@tiptap/core";

/**
 * The live Tiptap editor behind an editor's DOM element. Tiptap leaves it on
 * the element, which is how a test reaches the real one.
 */
export function editorOf(element: HTMLElement): Editor {
  if ("editor" in element && element.editor instanceof Editor)
    return element.editor;
  throw new Error("the element carries no Tiptap editor");
}
