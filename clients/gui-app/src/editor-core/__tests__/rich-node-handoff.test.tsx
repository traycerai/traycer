import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Editor } from "@tiptap/core";
import { EditorContent, EditorContext } from "@tiptap/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Awareness } from "y-protocols/awareness";
import * as Y from "yjs";
import { buildArtifactExtensions } from "@/editor-core";
import { prepareCollaborationTransaction } from "@/editor-core/test-support/prepare-collaboration-transaction";

vi.mock("@/lib/attachments/use-attachment-blob-src", () => ({
  useAttachmentBlobSrc: () => ({
    status: "ready",
    src: "data:image/png;base64,iVBORw0KGgo=",
    mediaType: "image/png",
  }),
}));

const user = { name: "Synthetic", color: "#112233" };

function body(label: string) {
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
  editor.commands.setContent({
    type: "doc",
    content: [
      {
        type: "codeBlock",
        content: [{ type: "text", text: "synthetic code" }],
      },
      {
        type: "image",
        attrs: {
          src: "image.png",
          alt: "Synthetic image",
          attachmentHash: "synthetic",
          mediaType: "image/png",
        },
      },
      { type: "paragraph", content: [{ type: "text", text: label }] },
    ],
  });
  return { doc, fragment, awareness, editor };
}

afterEach(cleanup);

describe("rich node handoff", () => {
  it("keeps a focused code control and an open image lightbox across independent swaps", async () => {
    const first = body("one");
    const second = body("two");
    const third = body("three");
    second.editor.destroy();
    third.editor.destroy();
    render(
      <QueryClientProvider client={new QueryClient()}>
        <EditorContext.Provider value={{ editor: first.editor }}>
          <EditorContent editor={first.editor} />
        </EditorContext.Provider>
      </QueryClientProvider>,
    );
    const copy = await screen.findByRole("button", { name: "Copy code" });
    copy.focus();
    const codeNode = first.editor.view.nodeDOM(0);
    const secondState = prepareCollaborationTransaction(
      first.editor,
      second,
      user,
    );
    if (secondState === null) throw new Error("Expected successor");
    act(() => first.editor.view.dispatch(secondState.transaction));
    expect(first.editor.view.nodeDOM(0)).toBe(codeNode);
    expect(document.activeElement).toBe(copy);
    fireEvent.click(
      await screen.findByRole("button", { name: "Open Synthetic image" }),
    );
    const dialog = await screen.findByRole("dialog");
    dialog.focus();
    expect(document.activeElement).toBe(dialog);
    const thirdState = prepareCollaborationTransaction(
      first.editor,
      third,
      user,
    );
    if (thirdState === null) throw new Error("Expected successor");
    act(() => first.editor.view.dispatch(thirdState.transaction));
    expect(screen.getByRole("dialog")).toBe(dialog);
    expect(document.activeElement).toBe(dialog);
    first.editor.destroy();
    for (const item of [first, second, third]) {
      item.awareness.destroy();
      item.doc.destroy();
    }
  });
});
