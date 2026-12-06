import { act, renderHook, waitFor } from "@testing-library/react";
import { expect, it } from "vitest";
import { Awareness } from "y-protocols/awareness";
import * as Y from "yjs";
import {
  useCollabTileEditor,
  type EditorHandoff,
} from "@/components/epic-canvas/renderers/use-collab-tile-editor";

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
  const onTransaction = () => {
    throw new Error("Synthetic transaction listener fault");
  };
  editor.on("transaction", onTransaction);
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
    editor.off("transaction", onTransaction);
    hook.unmount();
    first.doc.destroy();
    secured.doc.destroy();
    latest.doc.destroy();
  }
});
