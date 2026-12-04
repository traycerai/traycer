import { act, renderHook, waitFor } from "@testing-library/react";
import { expect, it } from "vitest";
import { Awareness } from "y-protocols/awareness";
import * as Y from "yjs";
import {
  useCollabTileEditor,
  type EditorHandoff,
} from "@/components/epic-canvas/renderers/use-collab-tile-editor";

function body(value: string, wrap: boolean) {
  const doc = new Y.Doc();
  const fragment = doc.getXmlFragment("default");
  const paragraph = new Y.XmlElement("paragraph");
  const text = new Y.XmlText(value);
  paragraph.insert(0, [text]);
  if (wrap) {
    const quote = new Y.XmlElement("blockquote");
    quote.insert(0, [paragraph]);
    fragment.insert(0, [quote]);
  } else {
    fragment.insert(0, [paragraph]);
  }
  const awareness = new Awareness(doc);
  return { doc, fragment, text, awareness };
}

async function open(first: {
  doc: Y.Doc;
  fragment: Y.XmlFragment;
  awareness: Awareness;
}) {
  const user = { name: "Synthetic", color: "#112233" };
  const handoff: { current: EditorHandoff | null } = { current: null };
  const registerHandoff = (value: EditorHandoff) => {
    handoff.current = value;
    return () => {
      handoff.current = null;
    };
  };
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
  if (editor === null || handoff.current === null)
    throw new Error("Missing editor");
  document.body.append(editor.view.dom);
  act(() => editor.view.focus());
  return { hook, editor, handoff: handoff.current };
}

it("keeps a candidate edit emitted synchronously during outgoing cursor teardown", async () => {
  const first = body("Old", false);
  const next = body("Next", false);
  const { hook, editor, handoff } = await open(first);
  const proposal = handoff.prepareInstall(next);
  if (proposal === null) throw new Error("No proposal");
  let edited = false;
  const onAwareness = () => {
    if (edited) return;
    edited = true;
    next.text.insert(0, "Peer ");
  };
  first.awareness.on("update", onAwareness);
  try {
    let failed = false;
    act(() => {
      try {
        proposal.install();
      } catch (error) {
        failed = true;
        proposal.fallback(error);
      }
    });
    expect(failed).toBe(true);
    expect(edited).toBe(true);
    expect(next.text.toString()).toBe("Peer Next");
    await waitFor(() => expect(hook.result.current).not.toBe(editor));
    const rebuilt = hook.result.current;
    if (rebuilt === null) throw new Error("Expected rebuilt editor");
    act(() => {
      rebuilt.commands.insertContent("!");
    });
    expect(next.text.toString()).toContain("Peer");
    expect(next.text.toString()).toContain("!");
  } finally {
    first.awareness.off("update", onAwareness);
    hook.unmount();
    first.doc.destroy();
    next.doc.destroy();
  }
});

it("withdraws successor presence when a failed installation is rebuilt and closed", async () => {
  const first = body("Old", false);
  const next = body("Next", false);
  const { hook, editor, handoff } = await open(first);
  const proposal = handoff.prepareInstall(next);
  if (proposal === null) throw new Error("No proposal");
  const onAwareness = () => {
    if (first.awareness.getLocalState()?.user === null)
      throw new Error("Synthetic observer failure");
  };
  first.awareness.on("update", onAwareness);
  try {
    let failed = false;
    act(() => {
      try {
        proposal.install();
      } catch (error) {
        failed = true;
        proposal.fallback(error);
      }
    });
    expect(failed).toBe(true);
    await waitFor(() => {
      expect(hook.result.current).not.toBe(editor);
      expect(hook.result.current?.getText()).toBe("Next");
    });
    const rebuilt = hook.result.current;
    if (rebuilt === null) throw new Error("Expected rebuilt editor");
    act(() => rebuilt.destroy());
    hook.unmount();
    expect(next.awareness.getLocalState()?.user).toBeNull();
  } finally {
    first.awareness.off("update", onAwareness);
    hook.unmount();
    first.doc.destroy();
    next.doc.destroy();
  }
});

it("defers while pending DOM text would be detached by a successor blockquote", async () => {
  const first = body("Alpha", false);
  const next = body("Alpha", true);
  const { hook, editor, handoff } = await open(first);
  try {
    const paragraph = editor.view.dom.querySelector("p");
    const domText = paragraph?.firstChild;
    if (!(domText instanceof Text)) throw new Error("Missing text");
    let result: { admitted: boolean; stillVisible: boolean } | undefined;
    act(() => {
      window.getSelection()?.setBaseAndExtent(domText, 5, domText, 5);
      editor.view.dom.dispatchEvent(
        new InputEvent("beforeinput", {
          bubbles: true,
          data: "!",
          inputType: "insertText",
        }),
      );
      domText.data = "Alpha!";
      editor.view.dom.dispatchEvent(
        new InputEvent("input", {
          bubbles: true,
          data: "!",
          inputType: "insertText",
        }),
      );
      expect(first.text.toString()).toBe("Alpha");
      const proposal = handoff.prepareInstall(next);
      if (proposal !== null) proposal.install();
      result = {
        admitted: proposal !== null,
        stillVisible: editor.view.dom.textContent.includes("!"),
      };
    });
    expect(result).toEqual({ admitted: false, stillVisible: true });
  } finally {
    hook.unmount();
    first.doc.destroy();
    next.doc.destroy();
  }
});
