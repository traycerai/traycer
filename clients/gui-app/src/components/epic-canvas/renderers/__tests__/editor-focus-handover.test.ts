import { Editor } from "@tiptap/core";
import StarterKit from "@tiptap/starter-kit";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createEditorFocusScope,
  type EditorFocusHandover,
} from "../editor-focus-handover";

const cleanups: Array<() => void> = [];

function mountEditor(content: string): Editor {
  const element = document.createElement("div");
  document.body.appendChild(element);
  const editor = new Editor({
    element,
    extensions: [StarterKit],
    content,
  });
  cleanups.push(() => {
    editor.destroy();
    element.remove();
  });
  return editor;
}

afterEach(() => {
  vi.restoreAllMocks();
  for (const cleanup of cleanups.splice(0)) cleanup();
});

function focusAndType(handover: EditorFocusHandover): Editor {
  const editor = mountEditor("<p>hello</p>");
  handover.observe(editor, () => true);
  editor.commands.setTextSelection(1);
  editor.view.dom.focus();
  expect(document.activeElement).toBe(editor.view.dom);
  editor.commands.setTextSelection(editor.state.doc.content.size - 1);
  editor.commands.insertContent(" world");
  expect(editor.state.selection.from).toBe(12);
  return editor;
}

function remount(handover: EditorFocusHandover): Editor {
  const editor = mountEditor("<p>hello world and more</p>");
  handover.observe(editor, () => true);
  handover.restore(editor);
  expect(document.activeElement).toBe(editor.view.dom);
  return editor;
}

describe("createEditorFocusScope", () => {
  it("restores the caret the editor had at unmount, not at focus time", () => {
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    const scope = createEditorFocusScope();
    cleanups.push(scope.clear);
    const handover = scope.forTile("t");

    const first = focusAndType(handover);
    first.unmount();

    expect(remount(handover).state.selection.from).toBe(12);
  });

  it("keeps a capture() that read a browser range ahead of the view state", () => {
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    const scope = createEditorFocusScope();
    cleanups.push(scope.clear);
    const handover = scope.forTile("t");

    const first = focusAndType(handover);
    const text = first.view.dom.querySelector("p")?.firstChild;
    if (text === null || text === undefined) throw new Error("no text node");
    document.getSelection()?.collapse(text, 3);
    expect(first.state.selection.from).toBe(12);

    handover.capture(first);
    first.unmount();

    expect(remount(handover).state.selection.from).toBe(4);
  });
});
