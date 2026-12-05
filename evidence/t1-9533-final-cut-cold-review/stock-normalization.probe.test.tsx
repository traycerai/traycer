import { act, renderHook, waitFor } from "@testing-library/react";
import { expect, it } from "vitest";
import { Awareness } from "y-protocols/awareness";
import * as Y from "yjs";
import { useCollabTileEditor, type EditorHandoff } from "@/components/epic-canvas/renderers/use-collab-tile-editor";
import type { CollaborationBinding } from "@/editor-core/prepare-collaboration-transaction";
import { readArtifactDocument } from "@/editor-core/read-artifact-document";

function body(children: Y.XmlElement[]): CollaborationBinding {
  const doc = new Y.Doc();
  const fragment = doc.getXmlFragment("default");
  fragment.insert(0, children);
  return { doc, fragment, awareness: new Awareness(doc) };
}

function paragraph(value: string) {
  const node = new Y.XmlElement("paragraph");
  node.insert(0, [new Y.XmlText(value)]);
  return node;
}

function diagram(source: string) {
  const node = new Y.XmlElement("mermaidBlock");
  node.setAttribute("code", source);
  return node;
}

async function mount(binding: CollaborationBinding) {
  const registration: { current: EditorHandoff | null } = { current: null };
  const registerHandoff = (handoff: EditorHandoff) => {
    registration.current = handoff;
    return () => { registration.current = null; };
  };
  const hook = renderHook(() => useCollabTileEditor({
    ...binding,
    editable: true,
    user: { name: "Synthetic", color: "#112233" },
    onCommentShortcut: null,
    anchorScope: null,
    placeholderText: "Write",
    titlePlaceholderText: "Title",
    registerHandoff,
  }));
  await waitFor(() => expect(hook.result.current?.isEditable).toBe(true));
  const editor = hook.result.current;
  const handoff = registration.current;
  if (editor === null || handoff === null) throw new Error("Missing live editor");
  return { editor, handoff, hook };
}

it("prepares both views before stock TrailingNode normalizes a shared successor exactly once", async () => {
  const outgoing = body([paragraph("outgoing")]);
  const successor = body([diagram("graph TD; A-->B"), diagram("graph TD; C-->D")]);
  const first = await mount(outgoing);
  const second = await mount(outgoing);
  const views = [first.editor.view, second.editor.view];
  const outgoingBefore = Y.encodeStateAsUpdate(outgoing.doc);
  const writes: Uint8Array[] = [];
  const afterTransaction: Y.Transaction[] = [];
  successor.doc.on("update", update => writes.push(update));
  successor.doc.on("afterTransaction", tx => afterTransaction.push(tx));
  try {
    expect(first.handoff.drain()).toBe(true);
    expect(second.handoff.drain()).toBe(true);
    const firstInstall = first.handoff.prepareInstall(successor);
    const secondInstall = second.handoff.prepareInstall(successor);
    if (firstInstall === null || secondInstall === null) throw new Error("Missing prepared install");
    void act(() => {
      firstInstall.install();
      secondInstall.install();
    });
    expect([first.editor.view, second.editor.view]).toEqual(views);
    expect(first.handoff.ownsBinding(successor)).toBe(true);
    expect(second.handoff.ownsBinding(successor)).toBe(true);
    expect(writes).toHaveLength(1);
    expect(afterTransaction).toHaveLength(1);
    expect(successor.fragment.toArray().map(node => node instanceof Y.XmlElement && node.nodeName))
      .toEqual(["mermaidBlock", "mermaidBlock", "paragraph"]);
    const projection = readArtifactDocument(successor.fragment, first.editor.schema, {
      omitElements: new Set(),
      trackNode: undefined,
    });
    expect(first.editor.state.doc.eq(projection)).toBe(true);
    expect(second.editor.state.doc.toJSON()).toEqual(projection.toJSON());
    expect(Y.encodeStateAsUpdate(outgoing.doc)).toEqual(outgoingBefore);
    void act(() => {
      second.editor.commands.insertContentAt(second.editor.state.doc.content.size - 1, "z");
    });
    expect(writes).toHaveLength(2);
    expect(first.editor.state.doc.textContent).toBe("z");
    expect(second.editor.state.doc.textContent).toBe("z");
    expect(Y.encodeStateAsUpdate(outgoing.doc)).toEqual(outgoingBefore);
  } finally {
    first.hook.unmount();
    second.hook.unmount();
    for (const binding of [outgoing, successor]) {
      binding.awareness.destroy();
      binding.doc.destroy();
    }
  }
});
