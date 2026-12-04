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
import { prepareCollaborationState } from "@/editor-core/prepare-collaboration-state";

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
  it("keeps an open image lightbox when the image moves past a paragraph", async () => {
    const first = body("one");
    const next = body("two");
    const content = next.editor.getJSON().content;
    if (content.length !== 3) throw new Error("Expected blocks");
    const [code, image, paragraph] = content;
    next.editor.commands.setContent({
      type: "doc",
      content: [code, paragraph, image],
    });
    next.editor.destroy();
    render(
      <QueryClientProvider client={new QueryClient()}>
        <EditorContext.Provider value={{ editor: first.editor }}>
          <EditorContent editor={first.editor} />
        </EditorContext.Provider>
      </QueryClientProvider>,
    );
    fireEvent.click(
      await screen.findByRole("button", { name: "Open Synthetic image" }),
    );
    const dialog = await screen.findByRole("dialog");
    dialog.focus();
    let before = -1;
    first.editor.state.doc.descendants((node, pos) => {
      if (node.type.name === "image") before = pos;
    });
    const node = first.editor.view.nodeDOM(before);
    const prepared = prepareCollaborationState(first.editor, next, user);
    if (prepared === null) throw new Error("Expected successor");
    let after = -1;
    prepared.state.doc.descendants((item, pos) => {
      if (item.type.name === "image") after = pos;
    });
    act(() => first.editor.view.updateState(prepared.state));
    expect(first.editor.view.nodeDOM(after)).toBe(node);
    expect(screen.getByRole("dialog")).toBe(dialog);
    expect(document.activeElement).toBe(dialog);
    first.editor.destroy();
    first.awareness.destroy();
    next.awareness.destroy();
    first.doc.destroy();
    next.doc.destroy();
  });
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
    const secondState = prepareCollaborationState(first.editor, second, user);
    if (secondState === null) throw new Error("Expected successor");
    act(() => first.editor.view.updateState(secondState.state));
    expect(first.editor.view.nodeDOM(0)).toBe(codeNode);
    expect(document.activeElement).toBe(copy);
    fireEvent.click(
      await screen.findByRole("button", { name: "Open Synthetic image" }),
    );
    const dialog = await screen.findByRole("dialog");
    dialog.focus();
    expect(document.activeElement).toBe(dialog);
    const thirdState = prepareCollaborationState(first.editor, third, user);
    if (thirdState === null) throw new Error("Expected successor");
    act(() => first.editor.view.updateState(thirdState.state));
    expect(screen.getByRole("dialog")).toBe(dialog);
    expect(document.activeElement).toBe(dialog);
    first.editor.destroy();
    for (const item of [first, second, third]) {
      item.awareness.destroy();
      item.doc.destroy();
    }
  });
});
