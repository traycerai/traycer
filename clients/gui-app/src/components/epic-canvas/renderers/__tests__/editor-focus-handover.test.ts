import { Editor } from "@tiptap/core";
import StarterKit from "@tiptap/starter-kit";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createEditorFocusScope } from "../editor-focus-handover";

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

describe("createEditorFocusScope", () => {
  it("restores the caret the editor had at unmount, not at focus time", () => {
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    const scope = createEditorFocusScope();
    cleanups.push(scope.clear);
    const handover = scope.forTile("t");

    const first = mountEditor("<p>hello</p>");
    handover.observe(first, () => true);
    first.commands.setTextSelection(1);
    first.view.dom.focus();
    expect(document.activeElement).toBe(first.view.dom);

    first.commands.setTextSelection(first.state.doc.content.size - 1);
    first.commands.insertContent(" world");
    const caretAtUnmount = first.state.selection.from;
    expect(caretAtUnmount).toBe(12);

    first.unmount();

    const second = mountEditor("<p>hello world and more</p>");
    handover.observe(second, () => true);
    handover.restore(second);

    expect(document.activeElement).toBe(second.view.dom);
    expect(second.state.selection.from).toBe(caretAtUnmount);
  });
});
