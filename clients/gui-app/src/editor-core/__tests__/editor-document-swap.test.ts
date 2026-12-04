import { Editor } from "@tiptap/core";
import { NodeSelection } from "@tiptap/pm/state";
import { describe, expect, it } from "vitest";
import { Awareness } from "y-protocols/awareness";
import * as Y from "yjs";
import {
  buildArtifactExtensions,
  transferArtifactEditorPresence,
} from "../extensions/build-artifact-extensions";
import { prepareCollaborationState } from "../prepare-collaboration-state";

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
    const prepared = prepareCollaborationState(editor, successor, {
      name: "Synthetic",
      color: "#112233",
    });
    if (prepared === null) throw new Error("Expected prepared successor");
    const updates: string[] = [];
    const mutationSnapshots: string[] = [];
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
    const observer = new MutationObserver((records) => {
      for (const record of records) {
        mutationSnapshots.push(`${record.type}:${root.textContent}`);
      }
    });
    observer.observe(root, {
      childList: true,
      characterData: true,
      characterDataOldValue: true,
      subtree: true,
    });
    view.updateState(prepared.state);
    transferArtifactEditorPresence(editor, successor.awareness, {
      name: "Synthetic",
      color: "#112233",
    });
    const mutations = observer.takeRecords();
    for (const record of mutations) {
      mutationSnapshots.push(`${record.type}:${root.textContent}`);
    }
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
    expect(mutationSnapshots.length).toBe(mutations.length);
    expect(mutations.length).toBeGreaterThan(0);
    expect(
      mutationSnapshots.every((snapshot) => snapshot.endsWith(":Alpha two")),
    ).toBe(true);
    expect(dispatchesDuringSwap).toBe(0);
    expect(outgoing.awareness.getLocalState()).toMatchObject({ user: null });
    expect(successor.awareness.getLocalState()).toMatchObject({
      user: { name: "Synthetic" },
    });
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
    prepared.dispose();
    outgoing.awareness.destroy();
    successor.awareness.destroy();
    outgoing.doc.destroy();
    successor.doc.destroy();
  });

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
    const prepared = prepareCollaborationState(editor, successor, {
      name: "Synthetic",
      color: "#112233",
    });
    if (prepared === null) throw new Error("Expected prepared successor");
    const view = editor.view;
    view.updateState(prepared.state);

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
