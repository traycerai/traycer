import { act, cleanup, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Editor } from "@tiptap/core";
import { EditorContent, EditorContext } from "@tiptap/react";
import { afterEach, describe, expect, it } from "vitest";
import { Awareness } from "y-protocols/awareness";
import * as Y from "yjs";
import { buildArtifactExtensions } from "@/editor-core";
import { prepareCollaborationState } from "@/editor-core/prepare-collaboration-state";

const user = { name: "Synthetic", color: "#112233" };

function body(moveCode: boolean) {
  const doc = new Y.Doc();
  const fragment = doc.getXmlFragment("default");
  const awareness = new Awareness(doc);
  const editor = new Editor({
    extensions: buildArtifactExtensions({
      doc,
      fragment,
      awareness,
      user,
      onCommentShortcut: null,
      placeholderText: "Start",
      titlePlaceholderText: "Title",
    }),
  });
  const paragraph = (text: string) => ({
    type: "paragraph",
    content: [{ type: "text", text }],
  });
  const code = {
    type: "codeBlock",
    content: [{ type: "text", text: "synthetic code" }],
  };
  editor.commands.setContent({
    type: "doc",
    content: moveCode
      ? [paragraph("A"), paragraph("B"), code]
      : [paragraph("A"), code, paragraph("B")],
  });
  return { doc, fragment, awareness, editor };
}

afterEach(cleanup);

describe("moved rich node handoff", () => {
  it("keeps the focused code control when the same code block moves in one swap", async () => {
    const first = body(false);
    const second = body(true);
    render(
      <QueryClientProvider client={new QueryClient()}>
        <EditorContext.Provider value={{ editor: first.editor }}>
          <EditorContent editor={first.editor} />
        </EditorContext.Provider>
      </QueryClientProvider>,
    );
    const copy = await screen.findByRole("button", { name: "Copy code" });
    copy.focus();
    const focusedNode = first.editor.view.nodeDOM(3);
    const prepared = prepareCollaborationState(first.editor, second, user);
    if (prepared === null) throw new Error("Expected successor");

    act(() => first.editor.view.updateState(prepared.state));

    expect(first.editor.view.state.doc.textContent).toBe("ABsynthetic code");
    expect(first.editor.view.nodeDOM(6)).toBe(focusedNode);
    expect(document.activeElement).toBe(copy);

    first.editor.destroy();
    second.editor.destroy();
    prepared.dispose();
    first.awareness.destroy();
    second.awareness.destroy();
    first.doc.destroy();
    second.doc.destroy();
  });
});
