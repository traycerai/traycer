import { fireEvent, render } from "@testing-library/react";
import { EditorContent } from "@tiptap/react";
import { expect, it } from "vitest";
import { Awareness } from "y-protocols/awareness";
import * as Y from "yjs";
import { useCollabTileEditor } from "@/components/epic-canvas/renderers/use-collab-tile-editor";
import { ArtifactToolbar } from "@/editor-core/toolbar/artifact-toolbar";

function paragraph(value: string) {
  const block = new Y.XmlElement("paragraph");
  if (value !== "") block.insert(0, [new Y.XmlText(value)]);
  return block;
}
function body(...values: string[]) {
  const doc = new Y.Doc();
  const fragment = doc.getXmlFragment("default");
  fragment.insert(0, values.map(paragraph));
  return { doc, fragment, awareness: new Awareness(doc) };
}
it("retires formatting buttons on a real editable-to-viewer flip and prevents local Yjs writes", async () => {
  const first = body("Alpha target");
  const sendToAction = { render: () => null };
  function Fixture({ editable }: { editable: boolean }) {
    const editor = useCollabTileEditor({
      ...first,
      editable,
      user: { name: "Synthetic", color: "#112233" },
      onCommentShortcut: null,
      anchorScope: null,
      placeholderText: "Write",
      titlePlaceholderText: "Title",
    });
    return editor === null ? null : (
      <>
        <EditorContent editor={editor} />
        <ArtifactToolbar
          editor={editor}
          className={undefined}
          scrollTarget={null}
          commentAction={null}
          sendToAction={sendToAction}
          suppressBubbleMenu={false}
          dock={null}
        />
        <button
          onClick={() => {
            editor.view.focus();
            editor.commands.setTextSelection({ from: 1, to: 6 });
          }}
        >
          Select synthetic text
        </button>
      </>
    );
  }
  const view = render(<Fixture editable />);
  try {
    const select = await view.findByRole("button", {
      name: "Select synthetic text",
    });
    fireEvent.click(select);
    const bold = await view.findByRole("button", { name: "Bold" });
    expect(bold.getAttribute("aria-pressed")).toBe("false");
    const before = first.fragment.toJSON();
    view.rerender(<Fixture editable={false} />);
    const pm = view.container.querySelector(".ProseMirror");
    expect(pm?.getAttribute("contenteditable")).toBe("false");
    if (bold.isConnected) fireEvent.click(bold);
    expect({
      buttonConnected: bold.isConnected,
      body: first.fragment.toJSON(),
    }).toEqual({ buttonConnected: false, body: before });
  } finally {
    view.unmount();
    first.doc.destroy();
  }
});
