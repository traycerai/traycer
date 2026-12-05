import { act, renderHook, waitFor } from "@testing-library/react";
import { Plugin, type Transaction } from "@tiptap/pm/state";
import { describe, expect, it } from "vitest";
import { Awareness } from "y-protocols/awareness";
import { ySyncPluginKey } from "@tiptap/y-tiptap";
import * as Y from "yjs";
import {
  useCollabTileEditor,
  type EditorHandoff,
} from "../use-collab-tile-editor";

function body(text: string) {
  const doc = new Y.Doc();
  const fragment = doc.getXmlFragment("default");
  const paragraph = new Y.XmlElement("paragraph");
  const content = new Y.XmlText();
  content.insert(0, text);
  paragraph.insert(0, [content]);
  fragment.insert(0, [paragraph]);
  return { doc, fragment, awareness: new Awareness(doc) };
}

describe("transactional editor handoff", () => {
  it("installs a nonidentical projection through the retained view and ordinary transaction path", async () => {
    const outgoing = body("old body");
    const successor = body("new body");
    const handoff: { current: EditorHandoff | null } = { current: null };
    const hook = renderHook(() =>
      useCollabTileEditor({
        ...outgoing,
        editable: true,
        user: { name: "Synthetic", color: "#112233" },
        onCommentShortcut: null,
        anchorScope: null,
        placeholderText: "Start",
        titlePlaceholderText: "Title",
        registerHandoff: (value) => {
          handoff.current = value;
          return () => {
            handoff.current = null;
          };
        },
      }),
    );
    await waitFor(() => expect(hook.result.current).not.toBeNull());
    const editor = hook.result.current;
    if (editor === null || handoff.current === null)
      throw new Error("Expected editor and handoff");
    const view = editor.view;
    let ordinaryUpdates = 0;
    editor.on("update", () => {
      ordinaryUpdates += 1;
    });
    const metadata: unknown[] = [];
    let pluginViews = 0;
    let pluginViewDestroys = 0;
    act(() => {
      editor.registerPlugin(
        new Plugin({
          state: {
            init: () => 0,
            apply: (transaction, value) => {
              if (transaction.docChanged)
                metadata.push(transaction.getMeta(ySyncPluginKey));
              return value + Number(transaction.docChanged);
            },
          },
          view: () => {
            pluginViews += 1;
            return {
              destroy: () => {
                pluginViewDestroys += 1;
              },
            };
          },
        }),
      );
    });
    expect(pluginViews).toBe(1);
    let transactions = 0;
    const onTransaction = () => {
      transactions += 1;
    };
    editor.on("transaction", onTransaction);
    const prepared = handoff.current.prepareInstall(successor);
    if (prepared === null) throw new Error("Expected prepared install");
    metadata.length = 0;
    const before = transactions;
    act(() => prepared.install());
    expect(editor.view).toBe(view);
    expect(editor.view.state.doc.textContent).toBe("new body");
    expect(transactions - before).toBe(1);
    expect(metadata).toEqual([{ isChangeOrigin: true }]);
    expect(pluginViews).toBe(1);
    expect(pluginViewDestroys).toBe(0);
    expect(ordinaryUpdates).toBeGreaterThan(0);
    expect(JSON.stringify(outgoing.fragment.toJSON())).toContain("old body");
    expect(JSON.stringify(successor.fragment.toJSON())).toContain("new body");
    act(() =>
      editor.view.dispatch(
        editor.state.tr.insertText("!", editor.state.doc.content.size - 1),
      ),
    );
    expect(JSON.stringify(successor.fragment.toJSON())).toContain("new body!");
    expect(JSON.stringify(outgoing.fragment.toJSON())).toContain("old body");
    hook.unmount();
    outgoing.awareness.destroy();
    successor.awareness.destroy();
    outgoing.doc.destroy();
    successor.doc.destroy();
  });

  it("keeps undo on successor edits and sends the first key to the successor once", async () => {
    const outgoing = body("old");
    const successor = body("next");
    const handoff: { current: EditorHandoff | null } = { current: null };
    const hook = renderHook(() =>
      useCollabTileEditor({
        ...outgoing,
        editable: true,
        user: { name: "Synthetic", color: "#112233" },
        onCommentShortcut: null,
        anchorScope: null,
        placeholderText: "Start",
        titlePlaceholderText: "Title",
        registerHandoff: (value) => {
          handoff.current = value;
          return () => {
            handoff.current = null;
          };
        },
      }),
    );
    await waitFor(() => expect(hook.result.current).not.toBeNull());
    const editor = hook.result.current;
    if (editor === null || handoff.current === null)
      throw new Error("Expected editor and handoff");
    const install = handoff.current.prepareInstall(successor);
    if (install === null) throw new Error("Expected prepared install");
    act(() => install.install());
    act(() => editor.view.dispatch(editor.view.state.tr.insertText("!", 5)));
    expect(JSON.stringify(successor.fragment.toJSON())).toContain("next!");
    expect(JSON.stringify(outgoing.fragment.toJSON())).toContain("old");
    act(() => {
      editor.commands.undo();
    });
    expect(editor.state.doc.textContent).toBe("next");
    expect(JSON.stringify(outgoing.fragment.toJSON())).toContain("old");
    hook.unmount();
    outgoing.awareness.destroy();
    successor.awareness.destroy();
    outgoing.doc.destroy();
    successor.doc.destroy();
  });

  it("uses a metadata-only transaction for an identical projection while notifying its recipient", async () => {
    const outgoing = body("same");
    const successor = body("same");
    const handoff: { current: EditorHandoff | null } = { current: null };
    const hook = renderHook(() =>
      useCollabTileEditor({
        ...outgoing,
        editable: true,
        user: { name: "Synthetic", color: "#112233" },
        onCommentShortcut: null,
        anchorScope: null,
        placeholderText: "Start",
        titlePlaceholderText: "Title",
        registerHandoff: (value) => {
          handoff.current = value;
          return () => {
            handoff.current = null;
          };
        },
      }),
    );
    await waitFor(() => expect(hook.result.current).not.toBeNull());
    const editor = hook.result.current;
    if (editor === null || handoff.current === null)
      throw new Error("Expected editor and handoff");
    const view = editor.view;
    const received: Transaction[] = [];
    const recipient = ({ transaction }: { transaction: Transaction }) => {
      received.push(transaction);
    };
    editor.on("transaction", recipient);
    const install = handoff.current.prepareInstall(successor);
    if (install === null) throw new Error("Expected prepared install");
    act(() => install.install());
    expect(editor.view).toBe(view);
    expect(editor.state.doc.textContent).toBe("same");
    expect(received).toHaveLength(1);
    expect(received[0]?.docChanged).toBe(false);
    act(() => editor.view.dispatch(editor.view.state.tr.insertText("!", 5)));
    expect(JSON.stringify(successor.fragment.toJSON())).toContain("same!");
    expect(JSON.stringify(outgoing.fragment.toJSON())).toContain("same");
    hook.unmount();
    outgoing.awareness.destroy();
    successor.awareness.destroy();
    outgoing.doc.destroy();
    successor.doc.destroy();
  });
});
