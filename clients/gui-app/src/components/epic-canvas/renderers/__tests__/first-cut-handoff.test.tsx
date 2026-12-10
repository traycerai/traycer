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
import type { CollaborationBinding } from "@/editor-core/prepare-collaboration-transaction";
import {
  useCollabTileEditor,
  type EditorHandoff,
} from "../use-collab-tile-editor";

function oneCharacter(): CollaborationBinding {
  const doc = new Y.Doc();
  const fragment = doc.getXmlFragment("default");
  const paragraph = new Y.XmlElement("paragraph");
  paragraph.insert(0, [new Y.XmlText("x")]);
  fragment.insert(0, [paragraph]);
  return { doc, fragment, awareness: new Awareness(doc) };
}

it.each([
  ["editable", true],
  ["read-only", false],
] as const)(
  "persists the first Cut after a %s no-write handoff",
  async (_mode, editable) => {
    const outgoing = oneCharacter();
    const successor = oneCharacter();
    const registration: { handoff: EditorHandoff | null } = { handoff: null };
    const registerHandoff = (handoff: EditorHandoff) => {
      registration.handoff = handoff;
      return () => {
        registration.handoff = null;
      };
    };
    const hook = renderHook(
      ({ binding, writable }) =>
        useCollabTileEditor({
          ...binding,
          editable: writable,
          user: { name: "Synthetic", color: "#112233" },
          onCommentShortcut: null,
          anchorScope: null,
          placeholderText: "Write",
          titlePlaceholderText: "Title",
          registerHandoff,
        }),
      { initialProps: { binding: outgoing, writable: editable } },
    );
    await waitFor(() =>
      expect(hook.result.current?.state.doc.textContent).toBe("x"),
    );
    const editor = hook.result.current;
    const handoff = registration.handoff;
    if (editor === null || handoff === null)
      throw new Error("Expected mounted editor and handoff");
    const rendered = render(<EditorContent editor={editor} />);
    try {
      void act(() => {
        editor.view.focus();
        editor.commands.setTextSelection({ from: 1, to: 2 });
      });
      const outgoingBefore = Y.encodeStateAsUpdate(outgoing.doc);
      const successorBefore = Y.encodeStateAsUpdate(successor.doc);
      let installTransactions = 0;
      const countInstall = () => {
        installTransactions += 1;
      };
      successor.doc.on("afterTransaction", countInstall);
      try {
        act(() => {
          expect(handoff.drain()).toBe(true);
          const proposal = handoff.prepareInstall(successor);
          if (proposal === null) throw new Error("Expected preparation");
          proposal.install();
        });
      } finally {
        successor.doc.off("afterTransaction", countInstall);
      }

      expect(hook.result.current).toBe(editor);
      expect(editor.isEditable).toBe(editable);
      expect(installTransactions).toBe(0);
      expect(Y.encodeStateAsUpdate(successor.doc)).toEqual(successorBefore);
      if (!editable) hook.rerender({ binding: successor, writable: true });
      expect(editor.isEditable).toBe(true);
      expect(editor.state.selection.from).toBe(1);
      expect(editor.state.selection.to).toBe(2);
      const writes: string[] = [];
      successor.doc.on("update", () =>
        writes.push(successor.fragment.toJSON()),
      );
      const clipboardData = { clearData: vi.fn(), setData: vi.fn() };
      fireEvent.cut(editor.view.dom, { clipboardData });

      expect(clipboardData.setData).toHaveBeenCalledWith("text/plain", "x");
      expect(editor.state.doc.textContent).toBe("");
      expect(writes).toEqual(["<paragraph></paragraph>"]);
      expect(successor.fragment.toJSON()).toBe("<paragraph></paragraph>");
      expect(Y.encodeStateAsUpdate(outgoing.doc)).toEqual(outgoingBefore);
    } finally {
      rendered.unmount();
      hook.unmount();
      outgoing.doc.destroy();
      successor.doc.destroy();
    }
  },
);
