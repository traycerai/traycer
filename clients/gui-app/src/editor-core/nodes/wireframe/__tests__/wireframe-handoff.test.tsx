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
import { prepareCollaborationTransaction } from "@/editor-core/test-support/prepare-collaboration-transaction";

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
    const prepared = prepareCollaborationTransaction(first.editor, next, user);
    if (prepared === null) throw new Error("Expected prepared successor");
    act(() => first.editor.view.dispatch(prepared.transaction));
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
