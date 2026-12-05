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
import { drainEditorInput } from "@/editor-core/editor-input-drain";
import { prepareCollaborationTransaction } from "@/editor-core/prepare-collaboration-transaction";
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
    const prepared = prepareCollaborationTransaction(first.editor, next, user);
    if (prepared === null) throw new Error("Expected successor");
    act(() => first.editor.view.dispatch(prepared.transaction));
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
    const draft = sourceView.state.doc.toString();
    const next = makeBody(draft);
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
    expect(editor.state.doc.firstChild?.attrs.code).toBe(`${draft}!`);
    expect(Y.encodeStateAsUpdate(first.doc)).toEqual(outgoingBefore);
    act(() => {
      sourceView.dispatch({
        changes: { from: sourceView.state.doc.length, insert: "?" },
      });
      expect(drainEditorInput(editor)).toBe(true);
    });
    expect(editor.state.doc.firstChild?.attrs.code).toBe(`${draft}!?`);
    expect(Y.encodeStateAsUpdate(first.doc)).toEqual(outgoingBefore);
    hook.unmount();
    first.awareness.destroy();
    next.awareness.destroy();
    first.doc.destroy();
    next.doc.destroy();
  });

  it("does not carry outgoing CodeMirror undo history across an identical-source install", async () => {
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
      sourceView.dispatch({ changes: { from: 0, insert: "graph TD!" } });
      expect(drainEditorInput(editor)).toBe(true);
    });
    const installedCode = sourceView.state.doc.toString();
    const successor = makeBody("");
    const successorBlock = new Y.XmlElement("mermaidBlock");
    successorBlock.setAttribute("code", installedCode);
    successor.fragment.insert(0, [successorBlock]);
    expect(successor.fragment.toJSON()).toContain("graph TD!");
    const outgoingBefore = JSON.stringify(first.fragment.toJSON());
    const install = handoff.current.prepareInstall(successor);
    if (install === null) throw new Error("Expected prepared handoff");
    act(() => install.install());
    sourceView.contentDOM.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "z",
        metaKey: true,
        bubbles: true,
        cancelable: true,
      }),
    );
    act(() => expect(drainEditorInput(editor)).toBe(true));
    expect(editor.state.doc.firstChild?.attrs.code).toBe(installedCode);
    expect(JSON.stringify(successor.fragment.toJSON())).toContain("graph TD!");
    expect(JSON.stringify(first.fragment.toJSON())).toBe(outgoingBefore);
    hook.unmount();
    first.awareness.destroy();
    successor.awareness.destroy();
    first.doc.destroy();
    successor.doc.destroy();
  });
});
