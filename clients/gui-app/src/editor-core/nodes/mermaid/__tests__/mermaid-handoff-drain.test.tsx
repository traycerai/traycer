import { act, cleanup, render, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Editor } from "@tiptap/core";
import { EditorContent, EditorContext } from "@tiptap/react";
import { EditorView } from "@uiw/react-codemirror";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Awareness } from "y-protocols/awareness";
import * as Y from "yjs";
import { buildArtifactExtensions } from "@/editor-core";
import {
  drainEditorInput,
  observeEditorDrainsChanged,
  prepareEditorChildHandoffs,
} from "@/editor-core/editor-input-drain";
import { setArtifactEditorEditable } from "@/editor-core/editor-editability";
import { prepareCollaborationState } from "@/editor-core/prepare-collaboration-state";
import { transferArtifactEditorPresence } from "@/editor-core/extensions/build-artifact-extensions";

vi.mock("../mermaid-service", () => ({
  deriveMermaidAriaLabel: () => "Diagram",
  deriveMermaidErrorMessage: () => "Error",
  ensureMermaidReady: () => Promise.resolve(),
  parseMermaid: () => Promise.resolve(),
  renderMermaidSvg: () => Promise.resolve({ svg: "" }),
  subscribeMermaidTheme: () => () => {},
}));

afterEach(cleanup);

describe("Mermaid handoff drain", () => {
  it("commits a pending CodeMirror draft into the real collaborative document", async () => {
    const doc = new Y.Doc();
    const fragment = doc.getXmlFragment("default");
    const awareness = new Awareness(doc);
    const editor = new Editor({
      extensions: buildArtifactExtensions({
        doc,
        fragment,
        awareness,
        user: { name: "Synthetic", color: "#112233" },
        onCommentShortcut: null,
        placeholderText: "Start",
        titlePlaceholderText: "Title",
      }),
    });
    editor.commands.insertContent({
      type: "mermaidBlock",
      attrs: { code: "" },
    });
    const rendered = render(
      <QueryClientProvider client={new QueryClient()}>
        <EditorContext.Provider value={{ editor }}>
          <EditorContent editor={editor} />
        </EditorContext.Provider>
      </QueryClientProvider>,
    );
    const codeView: { current: EditorView | null } = { current: null };
    await waitFor(() => {
      const content =
        rendered.container.querySelector<HTMLElement>(".cm-content");
      expect(content).not.toBeNull();
      if (content !== null) codeView.current = EditorView.findFromDOM(content);
      expect(codeView.current).not.toBeNull();
    });
    if (codeView.current === null) throw new Error("Expected source editor");
    const source: EditorView = codeView.current;
    act(() =>
      source.dispatch({
        changes: {
          from: 0,
          to: source.state.doc.length,
          insert: "graph TD\n  A --> C",
        },
      }),
    );
    expect(JSON.stringify(fragment.toJSON())).not.toContain("A --> C");
    const settledSnapshots: string[] = [];
    const stopSettled = observeEditorDrainsChanged(editor, () => {
      settledSnapshots.push(JSON.stringify(fragment.toJSON()));
    });
    act(() => {
      expect(drainEditorInput(editor)).toBe(true);
    });
    expect(settledSnapshots).toHaveLength(1);
    expect(settledSnapshots[0]).toContain("A --> C");
    stopSettled();
    expect(editor.state.doc.firstChild?.attrs.code).toBe("graph TD\n  A --> C");
    expect(JSON.stringify(fragment.toJSON())).toContain("A --> C");
    act(() => {
      source.focus();
      source.dispatch({ selection: { anchor: 11 } });
    });
    const nextDoc = new Y.Doc();
    const nextFragment = nextDoc.getXmlFragment("default");
    const nextAwareness = new Awareness(nextDoc);
    const user = { name: "Synthetic", color: "#112233" };
    const seed = new Editor({
      extensions: buildArtifactExtensions({
        doc: nextDoc,
        fragment: nextFragment,
        awareness: nextAwareness,
        user,
        onCommentShortcut: null,
        placeholderText: "Start",
        titlePlaceholderText: "Title",
      }),
    });
    seed.commands.insertContent({
      type: "mermaidBlock",
      attrs: { code: "graph TD\n  X --> Y" },
    });
    seed.destroy();
    const prepared = prepareCollaborationState(
      editor,
      { doc: nextDoc, fragment: nextFragment, awareness: nextAwareness },
      user,
    );
    if (prepared === null) throw new Error("Expected prepared successor");
    const childInstalls = prepareEditorChildHandoffs(
      editor,
      prepared.state.doc,
    );
    if (childInstalls === null) throw new Error("Expected child handoff");
    let successorUpdates = 0;
    nextDoc.on("update", () => {
      successorUpdates += 1;
    });
    const nodeBefore = editor.view.nodeDOM(0);
    const viewsBefore: unknown = Reflect.get(editor.view, "nodeViews");
    vi.useFakeTimers();
    act(() => {
      editor.view.updateState(prepared.state);
      for (const install of childInstalls) install();
      transferArtifactEditorPresence(editor, nextAwareness, user);
    });
    expect(successorUpdates).toBe(0);
    const viewsAfter: unknown = Reflect.get(editor.view, "nodeViews");
    if (
      typeof viewsBefore !== "object" ||
      viewsBefore === null ||
      typeof viewsAfter !== "object" ||
      viewsAfter === null
    )
      throw new Error("Expected node views");
    expect(
      Reflect.ownKeys(viewsBefore).filter(
        (key) => Reflect.get(viewsBefore, key) !== Reflect.get(viewsAfter, key),
      ),
    ).toEqual([]);
    expect(editor.view.nodeDOM(0)).toBe(nodeBefore);
    expect(editor.state.doc.firstChild?.attrs.code).toBe("graph TD\n  X --> Y");
    expect(JSON.stringify(nextFragment.toJSON())).toContain("X --> Y");
    const nextContent =
      rendered.container.querySelector<HTMLElement>(".cm-content");
    if (nextContent === null)
      throw new Error("Expected retained source editor");
    expect(EditorView.findFromDOM(nextContent)?.state.doc.toString()).toBe(
      "graph TD\n  X --> Y",
    );
    expect(EditorView.findFromDOM(nextContent)).toBe(source);
    expect(source.state.selection.main.anchor).toBe(11);
    expect(source.hasFocus).toBe(true);
    act(() => {
      source.contentDOM.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "z",
          ctrlKey: true,
          bubbles: true,
        }),
      );
    });
    expect(source.state.doc.toString()).toBe("graph TD\n  X --> Y");
    expect(successorUpdates).toBe(0);
    act(() => {
      source.dispatch({ changes: { from: 11, insert: "!" } });
      expect(drainEditorInput(editor)).toBe(true);
    });
    expect(JSON.stringify(nextFragment.toJSON())).toContain("!X --> Y");
    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(source.state.doc.toString()).toBe("graph TD\n  !X --> Y");
    expect(JSON.stringify(nextFragment.toJSON())).toContain("!X --> Y");
    const equalDoc = new Y.Doc();
    const equalFragment = equalDoc.getXmlFragment("default");
    const equalAwareness = new Awareness(equalDoc);
    const equalSeed = new Editor({
      extensions: buildArtifactExtensions({
        doc: equalDoc,
        fragment: equalFragment,
        awareness: equalAwareness,
        user,
        onCommentShortcut: null,
        placeholderText: "Start",
        titlePlaceholderText: "Title",
      }),
    });
    equalSeed.commands.insertContent({
      type: "mermaidBlock",
      attrs: { code: "graph TD\n  !X --> Y" },
    });
    equalSeed.destroy();
    const equalPrepared = prepareCollaborationState(
      editor,
      { doc: equalDoc, fragment: equalFragment, awareness: equalAwareness },
      user,
    );
    if (equalPrepared === null) throw new Error("Expected equal successor");
    const equalChildren = prepareEditorChildHandoffs(
      editor,
      equalPrepared.state.doc,
    );
    if (equalChildren === null) throw new Error("Expected equal child handoff");
    act(() => {
      editor.view.updateState(equalPrepared.state);
      for (const install of equalChildren) install();
      transferArtifactEditorPresence(editor, equalAwareness, user);
      source.contentDOM.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "z",
          ctrlKey: true,
          bubbles: true,
        }),
      );
    });
    expect(source.state.doc.toString()).toBe("graph TD\n  !X --> Y");
    expect(JSON.stringify(equalFragment.toJSON())).toContain("!X --> Y");
    act(() => setArtifactEditorEditable(editor, false));
    expect(rendered.container.querySelector(".cm-content")).toBeNull();
    const saved = Y.encodeStateAsUpdate(nextDoc);
    act(() => source.dispatch({ changes: { from: 0, insert: "stale" } }));
    expect(Y.encodeStateAsUpdate(nextDoc)).toEqual(saved);
    vi.useRealTimers();
    editor.destroy();
    awareness.destroy();
    nextAwareness.destroy();
    equalAwareness.destroy();
    doc.destroy();
    nextDoc.destroy();
    equalDoc.destroy();
  });
});
