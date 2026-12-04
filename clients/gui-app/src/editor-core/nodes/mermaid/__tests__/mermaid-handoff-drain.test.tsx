import {
  act,
  cleanup,
  render,
  renderHook,
  waitFor,
} from "@testing-library/react";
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
import {
  useCollabTileEditor,
  type EditorHandoff,
} from "@/components/epic-canvas/renderers/use-collab-tile-editor";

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
  it("keeps both drained diagram drafts when the blocks exchange order", async () => {
    const user = { name: "Synthetic", color: "#112233" };
    const makeEditor = (codes: string[]) => {
      const doc = new Y.Doc();
      const fragment = doc.getXmlFragment("default");
      const awareness = new Awareness(doc);
      const editor = new Editor({
        extensions: buildArtifactExtensions({
          doc,
          fragment,
          awareness,
          user,
          onCommentShortcut: null,
          placeholderText: "Start",
          titlePlaceholderText: "Title",
        }),
      });
      editor.commands.setContent({
        type: "doc",
        content: codes.map((code) => ({
          type: "mermaidBlock",
          attrs: { code },
        })),
      });
      return { doc, fragment, awareness, editor };
    };
    const first = makeEditor(["", ""]);
    const rendered = render(
      <QueryClientProvider client={new QueryClient()}>
        <EditorContext.Provider value={{ editor: first.editor }}>
          <EditorContent editor={first.editor} />
        </EditorContext.Provider>
      </QueryClientProvider>,
    );
    let sources: EditorView[] = [];
    await waitFor(() => {
      sources = Array.from(
        rendered.container.querySelectorAll<HTMLElement>(".cm-content"),
      ).flatMap((element) => {
        const view = EditorView.findFromDOM(element);
        return view === null ? [] : [view];
      });
      expect(sources).toHaveLength(2);
    });
    const firstSource = sources.at(0);
    const secondSource = sources.at(1);
    if (firstSource === undefined || secondSource === undefined)
      throw new Error("Expected sources");
    act(() => {
      firstSource.dispatch({ changes: { from: 0, insert: "graph A" } });
      secondSource.dispatch({ changes: { from: 0, insert: "graph B" } });
      expect(drainEditorInput(first.editor)).toBe(true);
    });
    const outgoing = JSON.stringify(first.fragment.toJSON());
    expect(outgoing).toContain("graph A");
    expect(outgoing).toContain("graph B");
    const next = makeEditor(["graph B", "graph A"]);
    next.editor.destroy();
    const prepared = prepareCollaborationState(first.editor, next, user);
    if (prepared === null) throw new Error("Expected successor");
    const children = prepareEditorChildHandoffs(
      first.editor,
      prepared.state.doc,
    );
    if (children === null) throw new Error("Expected child handoffs");
    act(() => {
      first.editor.view.updateState(prepared.state);
      for (const install of children) install();
      transferArtifactEditorPresence(first.editor, next.awareness, user);
    });
    const codes: string[] = [];
    first.editor.state.doc.descendants((node) => {
      if (node.type.name === "mermaidBlock")
        codes.push(String(node.attrs.code));
    });
    expect(codes).toEqual(["graph B", "graph A"]);
    expect(JSON.stringify(first.fragment.toJSON())).toBe(outgoing);
    expect(
      JSON.stringify(next.fragment.toJSON()).match(/graph A/g),
    ).toHaveLength(1);
    expect(
      JSON.stringify(next.fragment.toJSON()).match(/graph B/g),
    ).toHaveLength(1);
    first.editor.destroy();
    first.awareness.destroy();
    next.awareness.destroy();
    first.doc.destroy();
    next.doc.destroy();
  });

  it("keeps the focused source editor when its diagram block moves", async () => {
    const user = { name: "Synthetic", color: "#112233" };
    const makeEditor = (moved: boolean, code: string) => {
      const doc = new Y.Doc();
      const fragment = doc.getXmlFragment("default");
      const awareness = new Awareness(doc);
      const editor = new Editor({
        extensions: buildArtifactExtensions({
          doc,
          fragment,
          awareness,
          user,
          onCommentShortcut: null,
          placeholderText: "Start",
          titlePlaceholderText: "Title",
        }),
      });
      const paragraph = (text: string) => ({
        type: "paragraph",
        content: [{ type: "text", text }],
      });
      const diagram = { type: "mermaidBlock", attrs: { code } };
      editor.commands.setContent({
        type: "doc",
        content: moved
          ? [paragraph("A"), paragraph("B"), diagram]
          : [paragraph("A"), diagram, paragraph("B")],
      });
      return { doc, fragment, awareness, editor };
    };
    const first = makeEditor(false, "");
    const rendered = render(
      <QueryClientProvider client={new QueryClient()}>
        <EditorContext.Provider value={{ editor: first.editor }}>
          <EditorContent editor={first.editor} />
        </EditorContext.Provider>
      </QueryClientProvider>,
    );
    const source: { current: EditorView | null } = { current: null };
    await waitFor(() => {
      const content =
        rendered.container.querySelector<HTMLElement>(".cm-content");
      source.current =
        content === null ? null : EditorView.findFromDOM(content);
      expect(source.current).not.toBeNull();
    });
    if (source.current === null) throw new Error("Expected source");
    const sourceView = source.current;
    act(() => {
      sourceView.focus();
      sourceView.dispatch({ changes: { from: 0, insert: "graph TD" } });
      expect(drainEditorInput(first.editor)).toBe(true);
    });
    const next = makeEditor(true, "graph TD");
    next.editor.destroy();
    const node = first.editor.view.nodeDOM(3);
    const prepared = prepareCollaborationState(first.editor, next, user);
    if (prepared === null) throw new Error("Expected successor");
    const children = prepareEditorChildHandoffs(
      first.editor,
      prepared.state.doc,
    );
    if (children === null) throw new Error("Expected child handoff");
    act(() => {
      first.editor.view.updateState(prepared.state);
      for (const install of children) install();
      transferArtifactEditorPresence(first.editor, next.awareness, user);
    });
    expect(first.editor.view.nodeDOM(6)).toBe(node);
    expect(sourceView.hasFocus).toBe(true);
    act(() => {
      sourceView.dispatch({
        changes: { from: sourceView.state.doc.length, insert: "!" },
      });
      expect(drainEditorInput(first.editor)).toBe(true);
    });
    expect(first.editor.state.doc.nodeAt(6)?.attrs.code).toBe("graph TD!");
    expect(sourceView.hasFocus).toBe(true);
    first.editor.destroy();
    first.awareness.destroy();
    next.awareness.destroy();
    first.doc.destroy();
    next.doc.destroy();
  });

  it("routes immediate and later source changes through the real handoff into the successor", async () => {
    const user = { name: "Synthetic", color: "#112233" };
    const makeBody = (code: string) => {
      const doc = new Y.Doc();
      const fragment = doc.getXmlFragment("default");
      const awareness = new Awareness(doc);
      const seed = new Editor({
        extensions: buildArtifactExtensions({
          doc,
          fragment,
          awareness,
          user,
          onCommentShortcut: null,
          placeholderText: "Start",
          titlePlaceholderText: "Title",
        }),
      });
      seed.commands.insertContent({ type: "mermaidBlock", attrs: { code } });
      seed.destroy();
      return { doc, fragment, awareness };
    };
    const first = makeBody("");
    const handoff: { current: EditorHandoff | null } = { current: null };
    const hook = renderHook(() =>
      useCollabTileEditor({
        ...first,
        editable: true,
        user,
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
      throw new Error("Expected editor handoff");
    const rendered = render(
      <QueryClientProvider client={new QueryClient()}>
        <EditorContext.Provider value={{ editor }}>
          <EditorContent editor={editor} />
        </EditorContext.Provider>
      </QueryClientProvider>,
    );
    const source: { current: EditorView | null } = { current: null };
    await waitFor(() => {
      const content =
        rendered.container.querySelector<HTMLElement>(".cm-content");
      source.current =
        content === null ? null : EditorView.findFromDOM(content);
      expect(source.current).not.toBeNull();
    });
    if (source.current === null) throw new Error("Expected source editor");
    const sourceView: EditorView = source.current;
    act(() => {
      sourceView.focus();
      sourceView.contentDOM.dispatchEvent(
        new CompositionEvent("compositionstart", { bubbles: true }),
      );
    });
    expect(sourceView.compositionStarted).toBe(true);
    expect(handoff.current.drain()).toBe(false);
    act(() => {
      sourceView.contentDOM.dispatchEvent(
        new CompositionEvent("compositionend", { bubbles: true, data: "" }),
      );
    });
    expect(sourceView.compositionStarted).toBe(false);
    expect(handoff.current.drain()).toBe(true);
    act(() => {
      sourceView.dispatch({ changes: { from: 0, insert: "graph TD" } });
      expect(drainEditorInput(editor)).toBe(true);
    });
    const next = makeBody("graph TD");
    const outgoingBefore = Y.encodeStateAsUpdate(first.doc);
    const prepared = handoff.current.prepareInstall(next);
    if (prepared === null) throw new Error("Expected prepared handoff");
    act(() => {
      prepared.install();
      sourceView.dispatch({
        changes: { from: sourceView.state.doc.length, insert: "!" },
      });
      expect(drainEditorInput(editor)).toBe(true);
    });
    expect(editor.state.doc.firstChild?.attrs.code).toBe("graph TD!");
    expect(Y.encodeStateAsUpdate(first.doc)).toEqual(outgoingBefore);
    act(() => {
      sourceView.dispatch({
        changes: { from: sourceView.state.doc.length, insert: "?" },
      });
      expect(drainEditorInput(editor)).toBe(true);
    });
    expect(editor.state.doc.firstChild?.attrs.code).toBe("graph TD!?");
    expect(Y.encodeStateAsUpdate(first.doc)).toEqual(outgoingBefore);
    hook.unmount();
    first.awareness.destroy();
    next.awareness.destroy();
    first.doc.destroy();
    next.doc.destroy();
  });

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
    const outgoingBeforeLateChange = Y.encodeStateAsUpdate(doc);
    act(() => {
      source.dispatch({ changes: { from: 11, insert: "!" } });
      expect(drainEditorInput(editor)).toBe(true);
    });
    expect(Y.encodeStateAsUpdate(doc)).toEqual(outgoingBeforeLateChange);
    expect(editor.state.doc.firstChild?.attrs.code).toBe(
      "graph TD\n  !X --> Y",
    );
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
    const previousBeforeImmediateChange = Y.encodeStateAsUpdate(nextDoc);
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
      expect(source.state.doc.toString()).toBe("graph TD\n  !X --> Y");
      source.dispatch({
        changes: { from: source.state.doc.length, insert: "?" },
      });
      expect(drainEditorInput(editor)).toBe(true);
    });
    expect(source.state.doc.toString()).toBe("graph TD\n  !X --> Y?");
    expect(editor.state.doc.firstChild?.attrs.code).toBe(
      "graph TD\n  !X --> Y?",
    );
    expect(Y.encodeStateAsUpdate(nextDoc)).toEqual(
      previousBeforeImmediateChange,
    );
    expect(JSON.stringify(equalFragment.toJSON())).toContain("!X --> Y?");
    act(() => setArtifactEditorEditable(editor, false));
    expect(rendered.container.querySelector(".cm-content")).toBeNull();
    const saved = Y.encodeStateAsUpdate(equalDoc);
    act(() => source.dispatch({ changes: { from: 0, insert: "stale" } }));
    expect(Y.encodeStateAsUpdate(equalDoc)).toEqual(saved);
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
