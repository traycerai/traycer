import {
  act,
  fireEvent,
  render,
  renderHook,
  waitFor,
} from "@testing-library/react";
import { EditorContent } from "@tiptap/react";
import { expect, it, vi } from "vitest";
import { Awareness } from "y-protocols/awareness";
import * as Y from "yjs";
import {
  useCollabTileEditor,
  type EditorHandoff,
} from "@/components/epic-canvas/renderers/use-collab-tile-editor";
import { observeEditorHandoff } from "@/editor-core/editor-handoff-events";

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
async function open(first: {
  doc: Y.Doc;
  fragment: Y.XmlFragment;
  awareness: Awareness;
}) {
  const registration: { current: EditorHandoff | null } = { current: null };
  const registerHandoff = (value: EditorHandoff) => {
    registration.current = value;
    return () => {
      registration.current = null;
    };
  };
  const user = { name: "Synthetic", color: "#112233" };
  const hook = renderHook(
    ({ binding }) =>
      useCollabTileEditor({
        ...binding,
        editable: true,
        user,
        onCommentShortcut: null,
        anchorScope: null,
        placeholderText: "Write",
        titlePlaceholderText: "Title",
        registerHandoff,
      }),
    { initialProps: { binding: first } },
  );
  await waitFor(() => expect(hook.result.current).not.toBeNull());
  const editor = hook.result.current;
  if (editor === null || registration.current === null)
    throw new Error("Missing editor");
  return { hook, editor, registration, handoff: registration.current };
}

it("adopts a newer authoritative prop binding even if the secured recovery was batched with its arrival", async () => {
  const first = body("First");
  const secured = body("Secured");
  const latest = body("Latest");
  const { hook, editor, registration, handoff } = await open(first);
  const stop = observeEditorHandoff(editor, (docs) => {
    if (docs?.failed !== true) throw new Error("Synthetic subscriber fault");
  });
  try {
    expect(handoff.drain()).toBe(true);
    const proposal = handoff.prepareInstall(secured);
    if (proposal === null) throw new Error("Missing proposal");
    act(() => {
      try {
        proposal.install();
      } catch (error) {
        proposal.fallback(error);
      }
      hook.rerender({ binding: latest });
    });
    await waitFor(() => {
      expect(hook.result.current).not.toBe(editor);
      expect(hook.result.current).not.toBeNull();
    });
    expect({
      content: hook.result.current?.getText(),
      ownsLatest: registration.current?.ownsBinding(latest),
    }).toEqual({
      content: "Latest",
      ownsLatest: true,
    });
  } finally {
    stop();
    hook.unmount();
    first.doc.destroy();
    secured.doc.destroy();
    latest.doc.destroy();
  }
});

it("retires a drop-cursor overlay owned by the discarded plugin view", async () => {
  const first = body("Alpha target");
  const next = body("Alpha target");
  const { hook, editor, handoff } = await open(first);
  const view = render(<EditorContent editor={editor} />);
  const parent = editor.view.dom.parentElement;
  if (parent === null) throw new Error("Missing editor parent");
  const hit = vi
    .spyOn(editor.view, "posAtCoords")
    .mockReturnValue({ pos: 2, inside: 0 });
  const coords = vi
    .spyOn(editor.view, "coordsAtPos")
    .mockReturnValue({ left: 10, right: 12, top: 10, bottom: 20 });
  const layout = vi
    .spyOn(editor.view.dom, "offsetParent", "get")
    .mockReturnValue(parent);
  try {
    fireEvent.dragOver(editor.view.dom);
    expect(
      parent.querySelector(".prosemirror-dropcursor-inline"),
    ).not.toBeNull();
    expect(handoff.drain()).toBe(true);
    const proposal = handoff.prepareInstall(next);
    if (proposal === null) throw new Error("Missing proposal");
    act(() => proposal.install());
    expect(parent.querySelector(".prosemirror-dropcursor-inline")).toBeNull();
  } finally {
    coords.mockRestore();
    hit.mockRestore();
    layout.mockRestore();
    view.unmount();
    hook.unmount();
    first.doc.destroy();
    next.doc.destroy();
  }
});
