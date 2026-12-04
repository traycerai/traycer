import { act, cleanup, render, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Editor } from "@tiptap/core";
import { EditorContent, EditorContext } from "@tiptap/react";
import { EditorView } from "@uiw/react-codemirror";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Awareness } from "y-protocols/awareness";
import * as Y from "yjs";
import { buildArtifactExtensions } from "@/editor-core";
import { drainEditorInput } from "@/editor-core/editor-input-drain";

vi.mock("../mermaid-service", () => ({
  deriveMermaidAriaLabel: () => "Diagram",
  deriveMermaidErrorMessage: () => "Error",
  ensureMermaidReady: () => Promise.resolve(),
  parseMermaid: () => Promise.resolve(),
  renderMermaidSvg: () => Promise.resolve({ svg: "" }),
  subscribeMermaidTheme: () => () => {},
}));

afterEach(cleanup);

describe("Mermaid handoff drain", () => {
  it("commits a pending CodeMirror draft into the real collaborative document", async () => {
    const doc = new Y.Doc();
    const fragment = doc.getXmlFragment("default");
    const awareness = new Awareness(doc);
    const editor = new Editor({
      extensions: buildArtifactExtensions({
        doc,
        fragment,
        awareness,
        user: { name: "Synthetic", color: "#112233" },
        onCommentShortcut: null,
        placeholderText: "Start",
        titlePlaceholderText: "Title",
      }),
    });
    editor.commands.insertContent({
      type: "mermaidBlock",
      attrs: { code: "" },
    });
    const rendered = render(
      <QueryClientProvider client={new QueryClient()}>
        <EditorContext.Provider value={{ editor }}>
          <EditorContent editor={editor} />
        </EditorContext.Provider>
      </QueryClientProvider>,
    );
    const codeView: { current: EditorView | null } = { current: null };
    await waitFor(() => {
      const content =
        rendered.container.querySelector<HTMLElement>(".cm-content");
      expect(content).not.toBeNull();
      if (content !== null) codeView.current = EditorView.findFromDOM(content);
      expect(codeView.current).not.toBeNull();
    });
    if (codeView.current === null) throw new Error("Expected source editor");
    const source: EditorView = codeView.current;
    act(() =>
      source.dispatch({
        changes: {
          from: 0,
          to: source.state.doc.length,
          insert: "graph TD\n  A --> C",
        },
      }),
    );
    expect(JSON.stringify(fragment.toJSON())).not.toContain("A --> C");
    act(() => {
      expect(drainEditorInput(editor)).toBe(true);
    });
    expect(editor.state.doc.firstChild?.attrs.code).toBe("graph TD\n  A --> C");
    expect(JSON.stringify(fragment.toJSON())).toContain("A --> C");
    editor.destroy();
    awareness.destroy();
    doc.destroy();
  });
});
