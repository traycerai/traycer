import { Editor } from "@tiptap/core";
import { NodeSelection, Plugin } from "@tiptap/pm/state";
import { yUndoPluginKey } from "@tiptap/y-tiptap";
import { describe, expect, it } from "vitest";
import { Awareness } from "y-protocols/awareness";
import * as Y from "yjs";
import { isRecord } from "@/lib/editor/prosemirror-json";
import { readCollaborationRebind } from "../artifact-collaboration-rebind";
import { buildArtifactExtensions } from "../extensions/build-artifact-extensions";
import { prepareGuardedCollaborationTransaction } from "../prepare-collaboration-transaction";
import { prepareCollaborationTransaction } from "../test-support/prepare-collaboration-transaction";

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

function extensions(value: {
  doc: Y.Doc;
  fragment: Y.XmlFragment;
  awareness: Awareness;
}) {
  return buildArtifactExtensions({
    ...value,
    user: { name: "Synthetic", color: "#112233" },
    onCommentShortcut: null,
    placeholderText: "Start",
    titlePlaceholderText: "Title",
  });
}

describe("switching independent editor documents", () => {
  it("keeps the view and routes the first edit and undo to the successor", () => {
    const outgoing = body("Alpha one");
    const successor = body("Alpha two");
    const editor = new Editor({ extensions: extensions(outgoing) });
    const view = editor.view;
    const root = view.dom;
    const original = JSON.stringify(outgoing.fragment.toJSON());
    const target = JSON.stringify(successor.fragment.toJSON());
    let outgoingWrites = 0;
    let successorWrites = 0;
    outgoing.doc.on("update", () => {
      outgoingWrites += 1;
    });
    successor.doc.on("update", () => {
      successorWrites += 1;
    });
    const prepared = prepareCollaborationTransaction(editor, successor, {
      name: "Synthetic",
      color: "#112233",
    });
    if (prepared === null) throw new Error("Expected prepared successor");
    const updates: string[] = [];
    let dispatchesDuringSwap = 0;
    const dispatch = view.dispatch.bind(view);
    view.dispatch = (transaction) => {
      dispatchesDuringSwap += 1;
      dispatch(transaction);
    };
    const updateState = view.updateState.bind(view);
    view.updateState = (state) => {
      updateState(state);
      updates.push(view.state.doc.textContent);
    };
    const observer = new MutationObserver(() => {});
    observer.observe(root, {
      childList: true,
      characterData: true,
      characterDataOldValue: true,
      subtree: true,
    });
    view.dispatch(prepared.transaction);
    const mutations = observer.takeRecords();
    expect(editor.view).toBe(view);
    expect(view.dom).toBe(root);
    expect(view.state.doc.textContent).toBe("Alpha two");
    expect(view.state.selection.from).toBeGreaterThan(0);
    expect(JSON.stringify(successor.fragment.toJSON())).toBe(target);
    expect(JSON.stringify(outgoing.fragment.toJSON())).toBe(original);
    expect(outgoingWrites).toBe(0);
    expect(successorWrites).toBe(0);
    expect(updates.length).toBeGreaterThan(0);
    expect(updates.every((value) => value === "Alpha two")).toBe(true);
    expect(root.textContent).toBe("Alpha two");
    expect(mutations.length).toBeGreaterThan(0);
    expect(
      mutations.some(
        (record) =>
          record.type === "characterData" &&
          record.oldValue === "Alpha one" &&
          record.target.textContent === "Alpha two",
      ),
    ).toBe(true);
    expect(
      mutations.filter(
        (record) =>
          record.type === "childList" && record.removedNodes.length > 0,
      ),
    ).toHaveLength(0);
    expect(dispatchesDuringSwap).toBe(1);
    expect(successor.awareness.getLocalState()).toMatchObject({
      user: { name: "Synthetic" },
    });
    prepared.dispose();
    view.dispatch(view.state.tr.insertText("!"));
    expect(JSON.stringify(successor.fragment.toJSON())).toContain("!Alpha two");
    expect(successorWrites).toBeGreaterThan(0);
    expect(outgoingWrites).toBe(0);
    expect(JSON.stringify(outgoing.fragment.toJSON())).toBe(original);
    editor.commands.undo();
    expect(JSON.stringify(successor.fragment.toJSON())).toBe(target);
    expect(JSON.stringify(outgoing.fragment.toJSON())).toBe(original);
    observer.disconnect();
    editor.destroy();
    outgoing.awareness.destroy();
    successor.awareness.destroy();
    outgoing.doc.destroy();
    successor.doc.destroy();
  });

  it("keeps the secured body and releases its unattached undo after a reentrant fault", () => {
    const outgoing = body("old");
    const successor = body("secured");
    const editor = new Editor({ extensions: extensions(outgoing) });
    let recovered: Editor | undefined;
    try {
      const prepared = prepareCollaborationTransaction(editor, successor, {
        name: "Synthetic",
        color: "#112233",
      });
      if (prepared === null) throw new Error("Expected prepared successor");
      const orphan: { manager: Y.UndoManager | undefined } = {
        manager: undefined,
      };
      editor.on("beforeTransaction", ({ transaction, nextState }) => {
        if (readCollaborationRebind(transaction) === undefined) return;
        const state: unknown = yUndoPluginKey.getState(nextState);
        if (!isRecord(state) || !(state.undoManager instanceof Y.UndoManager))
          throw new Error("Expected successor undo");
        orphan.manager = state.undoManager;
        editor.commands.setTextSelection(2);
        throw new Error("Synthetic fault before publishing editor state");
      });
      try {
        expect(() => editor.view.dispatch(prepared.transaction)).toThrow(
          "Synthetic fault before publishing editor state",
        );
      } finally {
        editor.destroy();
        prepared.dispose();
      }

      expect(successor.fragment.toJSON()).toBe(
        "<paragraph>secured</paragraph>",
      );
      recovered = new Editor({ extensions: extensions(successor) });
      recovered.view.dispatch(recovered.state.tr.insertText("!", 8));
      expect(successor.fragment.toJSON()).toBe(
        "<paragraph>secured!</paragraph>",
      );
      expect(orphan.manager?.undoStack).toHaveLength(0);
      recovered.commands.undo();
      expect(successor.fragment.toJSON()).toBe(
        "<paragraph>secured</paragraph>",
      );
    } finally {
      if (!editor.isDestroyed) editor.destroy();
      recovered?.destroy();
      outgoing.awareness.destroy();
      successor.awareness.destroy();
      outgoing.doc.destroy();
      successor.doc.destroy();
    }
  });

  it.each(["selection dispatch", "plugin reconfiguration"])(
    "writes appended normalization only after publication despite a reentrant %s",
    (reentry) => {
      const outgoing = body("old");
      const successor = body("secured");
      const editor = new Editor({ extensions: extensions(outgoing) });
      let writeback = false;
      const writes: {
        text: string;
        visibleText: string;
        writeback: boolean;
      }[] = [];
      successor.doc.on("update", () => {
        writes.push({
          text: successor.fragment.toJSON(),
          visibleText: editor.state.doc.textContent,
          writeback,
        });
      });
      try {
        editor.registerPlugin(
          new Plugin({
            appendTransaction(transactions, _oldState, state) {
              if (
                !transactions.some(
                  (transaction) =>
                    readCollaborationRebind(transaction) !== undefined,
                )
              )
                return null;
              return state.tr.insertText("!", state.doc.content.size - 1);
            },
          }),
        );
        editor.on("beforeTransaction", ({ transaction }) => {
          if (readCollaborationRebind(transaction) === undefined) return;
          if (reentry === "selection dispatch")
            editor.commands.setTextSelection(2);
          else editor.registerPlugin(new Plugin({}));
        });
        const prepared = prepareGuardedCollaborationTransaction(
          editor,
          successor,
          { name: "Synthetic", color: "#112233" },
          {
            assertFresh: () => {},
            withWriteback(write) {
              writeback = true;
              try {
                write();
              } finally {
                writeback = false;
              }
            },
          },
        );
        if (prepared === null) throw new Error("Expected prepared successor");
        try {
          editor.view.dispatch(prepared.transaction);
          expect(writes).toEqual([
            {
              text: "<paragraph>secured!</paragraph>",
              visibleText: "secured!",
              writeback: true,
            },
          ]);
          expect(outgoing.fragment.toJSON()).toBe("<paragraph>old</paragraph>");
        } finally {
          prepared.dispose();
        }
      } finally {
        editor.destroy();
        outgoing.awareness.destroy();
        successor.awareness.destroy();
        outgoing.doc.destroy();
        successor.doc.destroy();
      }
    },
  );

  it("carries a node selection when installing the successor under the retained view", () => {
    const outgoing = body("Diagram");
    const editor = new Editor({ extensions: extensions(outgoing) });
    editor.commands.insertContent({
      type: "mermaidBlock",
      attrs: { code: "graph TD\n  A --> B" },
    });
    const positions: number[] = [];
    editor.state.doc.descendants((node, position) => {
      if (node.type.name === "mermaidBlock") positions.push(position);
    });
    const diagramPosition = positions.at(0);
    if (diagramPosition === undefined) throw new Error("Expected diagram");
    editor.commands.setNodeSelection(diagramPosition);

    const successorDoc = new Y.Doc();
    const successor = {
      doc: successorDoc,
      fragment: successorDoc.getXmlFragment("default"),
      awareness: new Awareness(successorDoc),
    };
    Y.applyUpdate(successor.doc, Y.encodeStateAsUpdate(outgoing.doc));
    const prepared = prepareCollaborationTransaction(editor, successor, {
      name: "Synthetic",
      color: "#112233",
    });
    if (prepared === null) throw new Error("Expected prepared successor");
    const view = editor.view;
    view.dispatch(prepared.transaction);

    expect(editor.view).toBe(view);
    expect(view.state.selection).toBeInstanceOf(NodeSelection);
    expect(view.state.doc.nodeAt(view.state.selection.from)?.type.name).toBe(
      "mermaidBlock",
    );
    expect(JSON.stringify(successor.fragment.toJSON())).toBe(
      JSON.stringify(outgoing.fragment.toJSON()),
    );

    editor.destroy();
    prepared.dispose();
    outgoing.awareness.destroy();
    successor.awareness.destroy();
    outgoing.doc.destroy();
    successor.doc.destroy();
  });
});
