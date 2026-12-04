import { Editor } from "@tiptap/core";
import { Plugin, TextSelection } from "@tiptap/pm/state";
import { describe, expect, it } from "vitest";
import { Awareness } from "y-protocols/awareness";
import * as Y from "yjs";
import {
  buildArtifactExtensions,
  transferArtifactEditorPresence,
} from "../extensions/build-artifact-extensions";
import { prepareCollaborationState } from "../prepare-collaboration-state";
import { notifyEditorHandoff } from "../editor-handoff-events";
import { setArtifactEditorEditable } from "../editor-editability";
import { createArtifactEditorFindAdapter } from "@/components/epic-canvas/tile-find/artifact-editor-find-adapter";
import {
  carryDraftQuote,
  findUniqueDraftQuote,
} from "@/lib/comments/draft-body-projection";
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
  it("projects an empty successor without writing it and accepts the first key", () => {
    const outgoing = body("outgoing");
    const doc = new Y.Doc();
    const successor = {
      doc,
      fragment: doc.getXmlFragment("default"),
      awareness: new Awareness(doc),
    };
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
    let updates = 0;
    doc.on("update", () => {
      updates += 1;
    });
    const prepared = prepareCollaborationState(editor, successor, user);
    if (prepared === null) throw new Error("Expected prepared state");
    editor.view.updateState(prepared.state);
    expect(updates).toBe(0);
    expect(editor.state.doc.childCount).toBe(1);
    editor.commands.insertContent("x");
    expect(successor.fragment.toJSON()).toContain("x");
    editor.destroy();
    outgoing.awareness.destroy();
    successor.awareness.destroy();
    outgoing.doc.destroy();
    doc.destroy();
  });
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

  it("does not normalize adjacent successor Yjs text while preparing", () => {
    const first = body("Alpha");
    const second = body("Alpha");
    const paragraph = second.fragment.get(0);
    if (!(paragraph instanceof Y.XmlElement))
      throw new Error("Expected paragraph");
    const tail = new Y.XmlText();
    tail.insert(0, " beta");
    paragraph.insert(1, [tail]);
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
    const before = Y.encodeStateAsUpdate(second.doc);
    let updates = 0;
    second.doc.on("update", () => {
      updates += 1;
    });
    const prepared = prepareCollaborationState(editor, second, user);
    if (prepared === null) throw new Error("Expected prepared state");
    expect(updates).toBe(0);
    expect(Y.encodeStateAsUpdate(second.doc)).toEqual(before);
    expect(paragraph.length).toBe(2);
    expect(prepared.state.doc.textContent).toBe("Alpha beta");
    editor.view.updateState(prepared.state);
    expect(updates).toBe(0);
    editor.view.dispatch(editor.state.tr.insertText("!", 6));
    expect(editor.state.doc.textContent).toBe("Alpha! beta");
    editor.destroy();
    first.awareness.destroy();
    second.awareness.destroy();
    first.doc.destroy();
    second.doc.destroy();
  });

  it("does not write the new tree through the retiring sync view during a reentrant selection transaction", () => {
    const first = body("Alpha one");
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
    const before = Y.encodeStateAsUpdate(first.doc);
    first.awareness.setLocalStateField("cursor", { anchor: null, head: null });
    let reentries = 0;
    const reenter = () => {
      reentries += 1;
      editor.view.dispatch(
        editor.state.tr.setMeta("syntheticSelectionRefresh", true),
      );
    };
    first.awareness.on("update", reenter);
    const prepared = prepareCollaborationState(editor, second, user);
    if (prepared === null) throw new Error("Expected prepared state");
    editor.view.updateState(prepared.state);
    first.awareness.off("update", reenter);
    expect(reentries).toBeGreaterThan(0);
    expect(Y.encodeStateAsUpdate(first.doc)).toEqual(before);
    expect(editor.state.doc.textContent).toBe("Alpha two");
    editor.destroy();
    first.awareness.destroy();
    second.awareness.destroy();
    first.doc.destroy();
    second.doc.destroy();
  });

  it("retains undo capture when another plugin reconfigures the view", () => {
    const first = body("Alpha");
    const second = body("Beta");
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
    const prepared = prepareCollaborationState(editor, second, user);
    if (prepared === null) throw new Error("Expected prepared state");
    editor.view.updateState(prepared.state);
    editor.registerPlugin(new Plugin({}));
    editor.view.dispatch(editor.state.tr.insertText("!", 3));
    expect(editor.state.doc.textContent).toBe("Be!ta");
    expect(editor.commands.undo()).toBe(true);
    expect(editor.state.doc.textContent).toBe("Beta");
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

  it("publishes the new find count without requiring another transaction", () => {
    const first = body("alpha");
    const second = body("alpha alpha");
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
    const adapter = createArtifactEditorFindAdapter({
      editor,
      tileInstanceId: "synthetic-tile",
      tileKind: "spec",
      activeUnitId: "synthetic-artifact",
    });
    const unsubscribe = adapter.subscribe(() => {});
    void adapter.search({ requestId: 1, query: "alpha", matchCase: true });
    expect(adapter.getSnapshot().total).toBe(1);
    const prepared = prepareCollaborationState(editor, second, user);
    if (prepared === null) throw new Error("Expected prepared state");
    editor.view.updateState(prepared.state);
    notifyEditorHandoff(editor, undefined);
    expect(adapter.getSnapshot().total).toBe(2);
    expect(adapter.getSnapshot().capabilities.has("replace")).toBe(true);
    setArtifactEditorEditable(editor, false);
    expect(adapter.getSnapshot().capabilities.has("replace")).toBe(false);
    setArtifactEditorEditable(editor, true);
    expect(adapter.getSnapshot().capabilities.has("replace")).toBe(true);
    unsubscribe();
    editor.destroy();
    first.awareness.destroy();
    second.awareness.destroy();
    first.doc.destroy();
    second.doc.destroy();
  });

  it("finds a unique comment quote across paragraphs and refuses an ambiguous one", () => {
    const first = body("Initial");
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
    editor.commands.setContent("<p>prefix Alpha</p><p>Beta suffix</p>");
    const range = findUniqueDraftQuote(editor.state.doc, "pha Be");
    if (range === null) throw new Error("Expected unique quote");
    expect(editor.state.doc.textBetween(range.from, range.to, " ")).toBe(
      "pha Be",
    );
    editor.commands.setContent(
      "<p>Alpha</p><p>Beta</p><p>Alpha</p><p>Beta</p>",
    );
    expect(findUniqueDraftQuote(editor.state.doc, "pha Be")).toBeNull();
    editor.destroy();
    first.awareness.destroy();
    first.doc.destroy();
  });

  it("maps a repeated draft quote by its original position across independent documents", () => {
    const first = body("same words, then same words");
    const next = body("prefix: same words, then same words");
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
    const previous = editor.state.doc;
    const from = previous.textContent.lastIndexOf("same words") + 1;
    const draft = {
      from,
      to: from + "same words".length,
      quotedText: "same words",
    };
    const prepared = prepareCollaborationState(editor, next, user);
    if (prepared === null) throw new Error("Expected prepared state");
    const range = carryDraftQuote(previous, prepared.state.doc, draft);
    expect(range).toEqual({ from: from + 8, to: draft.to + 8 });
    prepared.dispose();
    editor.destroy();
    first.awareness.destroy();
    next.awareness.destroy();
    first.doc.destroy();
    next.doc.destroy();
  });

  it("does not attach a missing draft quote and can find it when it returns", () => {
    const first = body("before quoted words after");
    const next = body("before changed words after");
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
    const previous = editor.state.doc;
    const from = previous.textContent.indexOf("quoted words") + 1;
    const draft = {
      from,
      to: from + "quoted words".length,
      quotedText: "quoted words",
    };
    const prepared = prepareCollaborationState(editor, next, user);
    if (prepared === null) throw new Error("Expected prepared state");
    expect(carryDraftQuote(previous, prepared.state.doc, draft)).toBeNull();
    editor.view.updateState(prepared.state);
    expect(findUniqueDraftQuote(editor.state.doc, draft.quotedText)).toBeNull();
    editor.commands.setContent("<p>before quoted words after</p>");
    expect(findUniqueDraftQuote(editor.state.doc, draft.quotedText)).toEqual({
      from,
      to: draft.to,
    });
    editor.destroy();
    first.awareness.destroy();
    next.awareness.destroy();
    first.doc.destroy();
    next.doc.destroy();
  });

  it("does not attach a removed repeated quote to a different occurrence", () => {
    const first = body("same words, then same words");
    const next = body("same words, then changed words");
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
    const previous = editor.state.doc;
    const from = previous.textContent.lastIndexOf("same words") + 1;
    const prepared = prepareCollaborationState(editor, next, user);
    if (prepared === null) throw new Error("Expected prepared state");
    expect(
      carryDraftQuote(previous, prepared.state.doc, {
        from,
        to: from + 10,
        quotedText: "same words",
      }),
    ).toBeNull();
    prepared.dispose();
    editor.commands.setContent("<p>same words, then </p>");
    expect(
      carryDraftQuote(previous, editor.state.doc, {
        from,
        to: from + 10,
        quotedText: "same words",
      }),
    ).toBeNull();
    editor.destroy();
    first.awareness.destroy();
    next.awareness.destroy();
    first.doc.destroy();
    next.doc.destroy();
  });
});
