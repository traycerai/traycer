import { Editor } from "@tiptap/core";
import { TextSelection } from "@tiptap/pm/state";
import { describe, expect, it } from "vitest";
import { Awareness } from "y-protocols/awareness";
import * as Y from "yjs";
import {
  buildArtifactExtensions,
  transferArtifactEditorPresence,
} from "../extensions/build-artifact-extensions";
import { prepareCollaborationState } from "../prepare-collaboration-state";
import {
  applyArtifactFindSearch,
  getArtifactFindState,
  setArtifactFindCurrent,
} from "../extensions/artifact-find-extension";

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

describe("prepared collaboration state", () => {
  it("installs without a transaction and sends the first edit and undo to the successor", () => {
    const outgoing = body("Alpha one");
    const successor = body("Alpha two");
    const user = { name: "Synthetic", color: "#112233" };
    const editor = new Editor({
      extensions: buildArtifactExtensions({
        ...outgoing,
        user,
        onCommentShortcut: null,
        placeholderText: "Start",
        titlePlaceholderText: "Title",
      }),
    });
    editor.commands.setTextSelection(4);
    applyArtifactFindSearch(
      editor,
      { requestId: 7, query: "Alpha", matchCase: true },
      1,
    );
    const view = editor.view;
    const root = view.dom;
    const outgoingBefore = JSON.stringify(outgoing.fragment.toJSON());
    const successorBefore = JSON.stringify(successor.fragment.toJSON());
    const prepared = prepareCollaborationState(editor, successor, user);
    expect(prepared).not.toBeNull();
    if (prepared === null) throw new Error("Expected prepared state");
    let dispatches = 0;
    const dispatch = view.dispatch.bind(view);
    view.dispatch = (transaction) => {
      dispatches += 1;
      dispatch(transaction);
    };
    view.updateState(prepared.state);
    transferArtifactEditorPresence(editor, successor.awareness, user);
    expect(dispatches).toBe(0);
    expect(editor.view).toBe(view);
    expect(view.dom).toBe(root);
    expect(view.state.doc.textContent).toBe("Alpha two");
    expect(view.state.selection.from).toBe(4);
    expect(getArtifactFindState(editor)).toMatchObject({
      requestId: 7,
      query: "Alpha",
      currentIndex: 0,
    });
    expect(JSON.stringify(outgoing.fragment.toJSON())).toBe(outgoingBefore);
    expect(JSON.stringify(successor.fragment.toJSON())).toBe(successorBefore);
    view.dispatch(view.state.tr.insertText("!"));
    expect(JSON.stringify(successor.fragment.toJSON())).toContain("Alp!ha two");
    editor.commands.undo();
    expect(JSON.stringify(successor.fragment.toJSON())).toBe(successorBefore);
    expect(JSON.stringify(outgoing.fragment.toJSON())).toBe(outgoingBefore);
    expect(outgoing.awareness.getLocalState()?.user).toBeNull();
    expect(successor.awareness.getLocalState()?.user).toEqual(user);
    editor.destroy();
    outgoing.awareness.destroy();
    successor.awareness.destroy();
    outgoing.doc.destroy();
    successor.doc.destroy();
  });

  it("releases a prepared undo manager if another editor refuses the handoff", () => {
    const first = body("Alpha");
    const second = body("Alpha two");
    const user = { name: "Synthetic", color: "#112233" };
    const editor = new Editor({
      extensions: buildArtifactExtensions({
        ...first,
        user,
        onCommentShortcut: null,
        placeholderText: "Start",
        titlePlaceholderText: "Title",
      }),
    });
    const before = second.doc._observers.get("afterTransaction")?.size ?? 0;
    const beforeDestroy = second.doc._observers.get("destroy")?.size ?? 0;
    const prepared = prepareCollaborationState(editor, second, user);
    if (prepared === null) throw new Error("Expected prepared state");
    expect(second.doc._observers.get("afterTransaction")?.size).toBeGreaterThan(
      before,
    );
    prepared.dispose();
    expect(second.doc._observers.get("afterTransaction")?.size ?? 0).toBe(
      before,
    );
    expect(second.doc._observers.get("destroy")?.size ?? 0).toBe(beforeDestroy);
    expect(editor.state.doc.textContent).toBe("Alpha");
    editor.destroy();
    first.awareness.destroy();
    second.awareness.destroy();
    first.doc.destroy();
    second.doc.destroy();
  });

  it("recomputes find highlights and preserves the current match across inserted text", () => {
    const first = body("red alpha blue alpha");
    const second = body("prefix red alpha blue alpha");
    const user = { name: "Synthetic", color: "#112233" };
    const editor = new Editor({
      extensions: buildArtifactExtensions({
        ...first,
        user,
        onCommentShortcut: null,
        placeholderText: "Start",
        titlePlaceholderText: "Title",
      }),
    });
    applyArtifactFindSearch(
      editor,
      { requestId: 8, query: "alpha", matchCase: true },
      null,
    );
    setArtifactFindCurrent(editor, 1);
    const prepared = prepareCollaborationState(editor, second, user);
    if (prepared === null) throw new Error("Expected prepared state");
    editor.view.updateState(prepared.state);
    transferArtifactEditorPresence(editor, second.awareness, user);
    const find = getArtifactFindState(editor);
    expect(find.matches).toHaveLength(2);
    expect(find.currentIndex).toBe(1);
    expect(find.decorations.find()).toHaveLength(2);
    expect(find.matches[1].from).toBe(23);
    editor.destroy();
    first.awareness.destroy();
    second.awareness.destroy();
    first.doc.destroy();
    second.doc.destroy();
  });

  it("carries selection direction and stored marks to the new document", () => {
    const first = body("red alpha blue");
    const second = body("prefix red alpha blue");
    const user = { name: "Synthetic", color: "#112233" };
    const editor = new Editor({
      extensions: buildArtifactExtensions({
        ...first,
        user,
        onCommentShortcut: null,
        placeholderText: "Start",
        titlePlaceholderText: "Title",
      }),
    });
    editor.view.dispatch(
      editor.state.tr.setSelection(
        TextSelection.create(editor.state.doc, 10, 5),
      ),
    );
    const range = prepareCollaborationState(editor, second, user);
    if (range === null) throw new Error("Expected prepared range");
    expect(range.state.selection.anchor).toBe(17);
    expect(range.state.selection.head).toBe(12);
    range.dispose();
    editor.view.dispatch(
      editor.state.tr
        .setSelection(TextSelection.create(editor.state.doc, 5))
        .setStoredMarks([editor.schema.marks.bold.create()]),
    );
    const caret = prepareCollaborationState(editor, second, user);
    if (caret === null) throw new Error("Expected prepared caret");
    expect(caret.state.selection.head).toBe(12);
    expect(caret.state.storedMarks?.map((mark) => mark.type.name)).toEqual([
      "bold",
    ]);
    caret.dispose();
    editor.destroy();
    first.awareness.destroy();
    second.awareness.destroy();
    first.doc.destroy();
    second.doc.destroy();
  });
});
