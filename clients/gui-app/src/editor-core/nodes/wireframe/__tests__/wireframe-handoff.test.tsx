import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Editor } from "@tiptap/core";
import { EditorContent, EditorContext } from "@tiptap/react";
import { afterEach, describe, expect, it } from "vitest";
import { Awareness } from "y-protocols/awareness";
import * as Y from "yjs";
import { buildArtifactExtensions } from "@/editor-core";
import { prepareCollaborationState } from "@/editor-core/prepare-collaboration-state";

const user = { name: "Synthetic", color: "#112233" };

function body(title: string) {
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
  editor.commands.insertContent({
    type: "uiPreviewBlock",
    attrs: { htmlContent: "", title },
  });
  return { doc, fragment, awareness, editor };
}

afterEach(cleanup);

describe("wireframe handoff", () => {
  it("retains an open focused wireframe surface when its block moves", async () => {
    const first = body("Preview one");
    const next = body("Preview two");
    const paragraph = (text: string) => ({
      type: "paragraph",
      content: [{ type: "text", text }],
    });
    const wireframe = (title: string) => ({
      type: "uiPreviewBlock",
      attrs: { htmlContent: "", title },
    });
    first.editor.commands.setContent({
      type: "doc",
      content: [paragraph("A"), wireframe("Preview one"), paragraph("B")],
    });
    next.editor.commands.setContent({
      type: "doc",
      content: [paragraph("A"), paragraph("B"), wireframe("Preview two")],
    });
    next.editor.destroy();
    render(
      <QueryClientProvider client={new QueryClient()}>
        <EditorContext.Provider value={{ editor: first.editor }}>
          <EditorContent editor={first.editor} />
        </EditorContext.Provider>
      </QueryClientProvider>,
    );
    fireEvent.click(await screen.findByRole("button", { name: "Fullscreen" }));
    const dialog = await screen.findByRole("dialog");
    const close = within(dialog).getByRole("button", {
      name: "Close fullscreen preview",
    });
    close.focus();
    const node = first.editor.view.nodeDOM(3);
    const prepared = prepareCollaborationState(first.editor, next, user);
    if (prepared === null) throw new Error("Expected successor");
    act(() => first.editor.view.updateState(prepared.state));
    expect(first.editor.view.nodeDOM(6)).toBe(node);
    expect(screen.getByRole("dialog")).toBe(dialog);
    expect(document.activeElement).toBe(close);
    act(() =>
      first.editor.view.dispatch(
        first.editor.view.state.tr.setSelection(
          first.editor.view.state.selection,
        ),
      ),
    );
    expect(screen.getByRole("dialog")).toBe(dialog);
    expect(document.activeElement).toBe(close);
    expect(await within(dialog).findByText("Preview two")).not.toBeNull();
    first.editor.destroy();
    first.awareness.destroy();
    next.awareness.destroy();
    first.doc.destroy();
    next.doc.destroy();
  });
  it("keeps the wireframe node and its open focused surface through a successor update", async () => {
    const first = body("Preview one");
    const next = body("Preview two");
    next.editor.destroy();
    render(
      <QueryClientProvider client={new QueryClient()}>
        <EditorContext.Provider value={{ editor: first.editor }}>
          <EditorContent editor={first.editor} />
        </EditorContext.Provider>
      </QueryClientProvider>,
    );
    const fullscreen = await screen.findByRole("button", {
      name: "Fullscreen",
    });
    fireEvent.click(fullscreen);
    const dialog = await screen.findByRole("dialog");
    const close = within(dialog).getByRole("button", {
      name: "Close fullscreen preview",
    });
    close.focus();
    const node = first.editor.view.nodeDOM(0);
    const prepared = prepareCollaborationState(first.editor, next, user);
    if (prepared === null) throw new Error("Expected prepared successor");
    act(() => first.editor.view.updateState(prepared.state));
    expect(first.editor.view.nodeDOM(0)).toBe(node);
    expect(screen.getByRole("dialog")).toBe(dialog);
    expect(document.activeElement).toBe(close);
    expect(await within(dialog).findByText("Preview two")).not.toBeNull();
    first.editor.destroy();
    first.awareness.destroy();
    next.awareness.destroy();
    first.doc.destroy();
    next.doc.destroy();
  });
});
