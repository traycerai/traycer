import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  waitFor,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Editor } from "@tiptap/core";
import { EditorSelection } from "@codemirror/state";
import { EditorContent, EditorContext } from "@tiptap/react";
import { EditorView } from "@uiw/react-codemirror";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Awareness } from "y-protocols/awareness";
import * as Y from "yjs";
import { buildArtifactExtensions } from "@/editor-core";
import { drainEditorInput } from "@/editor-core/editor-input-drain";
import { prepareCollaborationTransaction } from "@/editor-core/test-support/prepare-collaboration-transaction";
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

async function openMermaidSources(codes: string[]) {
  const user = { name: "Synthetic", color: "#112233" };
  const doc = new Y.Doc();
  const fragment = doc.getXmlFragment("default");
  const awareness = new Awareness(doc);
  const blocks = codes.map((code) => {
    const block = new Y.XmlElement("mermaidBlock");
    block.setAttribute("code", code);
    return block;
  });
  const paragraph = new Y.XmlElement("paragraph");
  paragraph.insert(0, [new Y.XmlText("Synthetic replacement paragraph")]);
  fragment.insert(0, [...blocks, paragraph]);
  const handoff: { current: EditorHandoff | null } = { current: null };
  const hook = renderHook(() =>
    useCollabTileEditor({
      doc,
      fragment,
      awareness,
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
  for (const button of await rendered.findAllByRole("button", {
    name: "Edit source",
  })) {
    fireEvent.click(button);
  }
  let sources: EditorView[] = [];
  await waitFor(() => {
    sources = Array.from(
      rendered.container.querySelectorAll<HTMLElement>(".cm-content"),
    ).flatMap((content) => {
      const source = EditorView.findFromDOM(content);
      return source === null ? [] : [source];
    });
    expect(sources).toHaveLength(codes.length);
  });
  return {
    doc,
    fragment,
    awareness,
    editor,
    handoff: handoff.current,
    sources,
    destroy: () => {
      rendered.unmount();
      hook.unmount();
      awareness.destroy();
      doc.destroy();
    },
  };
}

describe("Mermaid handoff drain", () => {
  function hasAndroidKeyQueue(
    value: unknown,
  ): value is { delayAndroidKey(key: string, code: number): void } {
    return (
      typeof value === "object" &&
      value !== null &&
      "delayAndroidKey" in value &&
      typeof value.delayAndroidKey === "function"
    );
  }

  const editSourceDom = (source: EditorView) => {
    const line = source.contentDOM.querySelector(".cm-line");
    if (line === null) throw new Error("Missing source line");
    const walker = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
    let lastText = walker.nextNode();
    for (let next = walker.nextNode(); next !== null; next = walker.nextNode())
      lastText = next;
    if (!(lastText instanceof Text)) throw new Error("Missing source text");
    source.focus();
    lastText.data += "!";
    window
      .getSelection()
      ?.setBaseAndExtent(lastText, lastText.length, lastText, lastText.length);
  };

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
    });
    act(() => expect(drainEditorInput(first.editor)).toBe(true));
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
    });
    act(() => expect(drainEditorInput(editor)).toBe(true));
    const draft = sourceView.state.doc.toString();
    const next = makeBody(draft);
    const outgoingBefore = Y.encodeStateAsUpdate(first.doc);
    const prepared = handoff.current.prepareInstall(next);
    if (prepared === null) throw new Error("Expected prepared handoff");
    act(() => {
      prepared.install();
    });
    act(() => {
      sourceView.dispatch({
        changes: { from: sourceView.state.doc.length, insert: "!" },
      });
    });
    act(() => expect(drainEditorInput(editor)).toBe(true));
    expect(editor.state.doc.firstChild?.attrs.code).toBe(`${draft}!`);
    expect(Y.encodeStateAsUpdate(first.doc)).toEqual(outgoingBefore);
    act(() => {
      sourceView.dispatch({
        changes: { from: sourceView.state.doc.length, insert: "?" },
      });
    });
    act(() => expect(drainEditorInput(editor)).toBe(true));
    expect(editor.state.doc.firstChild?.attrs.code).toBe(`${draft}!?`);
    expect(Y.encodeStateAsUpdate(first.doc)).toEqual(outgoingBefore);
    hook.unmount();
    first.awareness.destroy();
    next.awareness.destroy();
    first.doc.destroy();
    next.doc.destroy();
  });

  it("retains the installed source through the post-commit input latch", async () => {
    const run = async () => {
      const user = { name: "Synthetic", color: "#112233" };
      const makeBody = (code: string) => {
        const doc = new Y.Doc();
        const fragment = doc.getXmlFragment("default");
        const awareness = new Awareness(doc);
        const block = new Y.XmlElement("mermaidBlock");
        block.setAttribute("code", code);
        fragment.insert(0, [block]);
        return { doc, fragment, awareness };
      };
      const first = makeBody("graph TD");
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
      fireEvent.click(
        await rendered.findByRole("button", { name: "Edit source" }),
      );
      const sourceRef: { current: EditorView | null } = { current: null };
      await waitFor(() => {
        const content =
          rendered.container.querySelector<HTMLElement>(".cm-content");
        sourceRef.current =
          content === null ? null : EditorView.findFromDOM(content);
        expect(sourceRef.current).not.toBeNull();
      });
      if (sourceRef.current === null) throw new Error("Expected source view");
      const source = sourceRef.current;
      const incoming = "graph TD!\nA-->B";
      const successor = makeBody(incoming);
      try {
        vi.useFakeTimers();
        act(() => {
          source.dispatch({
            changes: { from: source.state.doc.length, insert: "!" },
          });
        });
        act(() => {
          expect(handoff.current?.drain()).toBe(true);
          const drained = first.fragment.get(0);
          if (!(drained instanceof Y.XmlElement))
            throw new Error("Expected drained diagram");
          expect(String(drained.getAttribute("code"))).toBe("graph TD!");
          const install = handoff.current?.prepareInstall(successor);
          if (install === null || install === undefined)
            throw new Error("Missing successor install");
          install.install();
        });
        act(() => {
          source.dispatch({
            changes: { from: source.state.doc.length, insert: "?" },
          });
        });
        await act(async () => {
          await vi.advanceTimersByTimeAsync(201);
        });
        expect(source.state.doc.toString()).toBe(`${incoming}?`);
        await act(async () => {
          await vi.advanceTimersByTimeAsync(350);
        });
        const resultNode = successor.fragment.get(0);
        if (!(resultNode instanceof Y.XmlElement))
          throw new Error("Expected persisted diagram");
        expect(String(resultNode.getAttribute("code"))).toBe(`${incoming}?`);
        return source.state.doc.toString();
      } finally {
        vi.useRealTimers();
        rendered.unmount();
        hook.unmount();
        first.awareness.destroy();
        successor.awareness.destroy();
        first.doc.destroy();
        successor.doc.destroy();
      }
    };

    expect(await run()).toBe("graph TD!\nA-->B?");
  });

  it("waits for the scheduled commit after a pre-effect drain and settles a reverted draft", async () => {
    const user = { name: "Synthetic", color: "#112233" };
    const doc = new Y.Doc();
    const fragment = doc.getXmlFragment("default");
    const awareness = new Awareness(doc);
    const block = new Y.XmlElement("mermaidBlock");
    block.setAttribute("code", "graph TD");
    fragment.insert(0, [block]);
    const handoff: { current: EditorHandoff | null } = { current: null };
    const hook = renderHook(() =>
      useCollabTileEditor({
        doc,
        fragment,
        awareness,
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
    fireEvent.click(
      await rendered.findByRole("button", { name: "Edit source" }),
    );
    const sourceRef: { current: EditorView | null } = { current: null };
    await waitFor(() => {
      const content =
        rendered.container.querySelector<HTMLElement>(".cm-content");
      sourceRef.current =
        content === null ? null : EditorView.findFromDOM(content);
      expect(sourceRef.current).not.toBeNull();
    });
    if (sourceRef.current === null) throw new Error("Expected source view");
    const source = sourceRef.current;
    vi.useFakeTimers();
    let settled = 0;
    const stopListening = handoff.current.onInputSettled(() => {
      settled += 1;
    });
    let writes = 0;
    doc.on("update", () => {
      writes += 1;
    });
    try {
      let earlyDrain = true;
      act(() => {
        source.dispatch({
          changes: { from: source.state.doc.length, insert: "!" },
        });
        earlyDrain = handoff.current?.drain() ?? false;
      });
      expect(earlyDrain).toBe(false);
      expect(String(block.getAttribute("code"))).toBe("graph TD");
      await act(async () => {
        await vi.advanceTimersByTimeAsync(300);
      });
      expect(String(block.getAttribute("code"))).toBe("graph TD!");
      expect(settled).toBeGreaterThan(0);
      expect(writes).toBe(1);

      act(() => {
        source.dispatch({
          changes: { from: source.state.doc.length, insert: "?" },
        });
      });
      act(() => {
        source.dispatch({
          changes: {
            from: source.state.doc.length - 1,
            to: source.state.doc.length,
          },
        });
      });
      act(() => expect(handoff.current?.drain()).toBe(true));
      expect(String(block.getAttribute("code"))).toBe("graph TD!");
      expect(writes).toBe(1);
    } finally {
      stopListening();
      vi.useRealTimers();
      rendered.unmount();
      hook.unmount();
      awareness.destroy();
      doc.destroy();
    }
  });

  it("does not run a pending callback after its Mermaid node is replaced", async () => {
    const user = { name: "Synthetic", color: "#112233" };
    const doc = new Y.Doc();
    const fragment = doc.getXmlFragment("default");
    const awareness = new Awareness(doc);
    const block = new Y.XmlElement("mermaidBlock");
    block.setAttribute("code", "graph TD");
    fragment.insert(0, [block]);
    const hook = renderHook(() =>
      useCollabTileEditor({
        doc,
        fragment,
        awareness,
        editable: true,
        user,
        onCommentShortcut: null,
        anchorScope: null,
        placeholderText: "Start",
        titlePlaceholderText: "Title",
      }),
    );
    await waitFor(() => expect(hook.result.current).not.toBeNull());
    const editor = hook.result.current;
    if (editor === null) throw new Error("Expected editor");
    const rendered = render(
      <QueryClientProvider client={new QueryClient()}>
        <EditorContext.Provider value={{ editor }}>
          <EditorContent editor={editor} />
        </EditorContext.Provider>
      </QueryClientProvider>,
    );
    fireEvent.click(
      await rendered.findByRole("button", { name: "Edit source" }),
    );
    const sourceRef: { current: EditorView | null } = { current: null };
    await waitFor(() => {
      const content =
        rendered.container.querySelector<HTMLElement>(".cm-content");
      sourceRef.current =
        content === null ? null : EditorView.findFromDOM(content);
      expect(sourceRef.current).not.toBeNull();
    });
    if (sourceRef.current === null) throw new Error("Expected source view");
    const source = sourceRef.current;
    vi.useFakeTimers();
    let writes = 0;
    doc.on("update", () => {
      writes += 1;
    });
    try {
      act(() => {
        source.dispatch({
          changes: { from: source.state.doc.length, insert: "!" },
        });
      });
      act(() => {
        const replacement = editor.schema.nodes.paragraph.create(
          null,
          editor.schema.text("replacement"),
        );
        editor.view.dispatch(
          editor.state.tr.replaceWith(
            0,
            editor.state.doc.content.size,
            replacement,
          ),
        );
        expect(drainEditorInput(editor)).toBe(false);
      });
      const writesAfterReplacement = writes;
      await act(async () => {
        await vi.advanceTimersByTimeAsync(300);
      });
      expect(editor.state.doc.firstChild?.type.name).toBe("paragraph");
      expect(writes).toBe(writesAfterReplacement);
    } finally {
      vi.useRealTimers();
      rendered.unmount();
      hook.unmount();
      awareness.destroy();
      doc.destroy();
    }
  });

  it("settles without a write when a peer saves the local draft before its timer", async () => {
    const user = { name: "Synthetic", color: "#112233" };
    const doc = new Y.Doc();
    const fragment = doc.getXmlFragment("default");
    const awareness = new Awareness(doc);
    const block = new Y.XmlElement("mermaidBlock");
    block.setAttribute("code", "graph TD");
    fragment.insert(0, [block]);
    const handoff: { current: EditorHandoff | null } = { current: null };
    const hook = renderHook(() =>
      useCollabTileEditor({
        doc,
        fragment,
        awareness,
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
    fireEvent.click(
      await rendered.findByRole("button", { name: "Edit source" }),
    );
    const sourceRef: { current: EditorView | null } = { current: null };
    await waitFor(() => {
      const content =
        rendered.container.querySelector<HTMLElement>(".cm-content");
      sourceRef.current =
        content === null ? null : EditorView.findFromDOM(content);
      expect(sourceRef.current).not.toBeNull();
    });
    if (sourceRef.current === null) throw new Error("Expected source view");
    const source = sourceRef.current;
    vi.useFakeTimers();
    const peer = new Y.Doc();
    Y.applyUpdate(peer, Y.encodeStateAsUpdate(doc));
    const peerBlock = peer.getXmlFragment("default").get(0);
    if (!(peerBlock instanceof Y.XmlElement))
      throw new Error("Expected peer diagram");
    const basedOn = Y.encodeStateVector(doc);
    let settled = 0;
    const stopListening = handoff.current.onInputSettled(() => {
      settled += 1;
    });
    let writes = 0;
    doc.on("update", () => {
      writes += 1;
    });
    try {
      act(() => {
        source.dispatch({
          changes: { from: source.state.doc.length, insert: "!" },
        });
      });
      peerBlock.setAttribute("code", "graph TD!");
      await act(async () => {
        Y.applyUpdate(doc, Y.encodeStateAsUpdate(peer, basedOn));
        await Promise.resolve();
      });
      expect(String(block.getAttribute("code"))).toBe("graph TD!");
      expect(editor.state.doc.firstChild?.attrs.code).toBe("graph TD!");
      expect(source.state.doc.toString()).toBe("graph TD!");

      const writesAfterPeer = writes;
      expect(handoff.current.drain()).toBe(true);
      expect(settled).toBeGreaterThan(0);
      const wakesAfterSettlement = settled;
      expect(handoff.current.drain()).toBe(true);
      expect(settled).toBe(wakesAfterSettlement);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1000);
      });
      expect(String(block.getAttribute("code"))).toBe("graph TD!");
      expect(writes).toBe(writesAfterPeer);
    } finally {
      stopListening();
      vi.useRealTimers();
      rendered.unmount();
      hook.unmount();
      peer.destroy();
      awareness.destroy();
      doc.destroy();
    }
  });

  it("allows an idle source after a peer changes its live node without waking settlement", async () => {
    const { doc, fragment, editor, handoff, sources, destroy } =
      await openMermaidSources(["graph TD"]);
    const peer = new Y.Doc();
    Y.applyUpdate(peer, Y.encodeStateAsUpdate(doc));
    const peerBlock = peer.getXmlFragment("default").get(0);
    if (!(peerBlock instanceof Y.XmlElement))
      throw new Error("Expected peer Mermaid block");
    const basis = Y.encodeStateVector(doc);
    peerBlock.setAttribute("code", "graph TD\nA-->B");
    let wakes = 0;
    const stopListening = handoff.onInputSettled(() => {
      wakes += 1;
    });
    let writes = 0;
    doc.on("update", () => {
      writes += 1;
    });
    try {
      act(() => {
        Y.applyUpdate(doc, Y.encodeStateAsUpdate(peer, basis));
      });
      expect(editor.state.doc.firstChild?.attrs.code).toBe("graph TD\nA-->B");
      expect(sources[0]?.state.doc.toString()).toBe("graph TD");
      const writesAfterPeer = writes;
      expect(handoff.drain()).toBe(true);
      expect(handoff.drain()).toBe(true);
      expect(wakes).toBe(0);
      expect(writes).toBe(writesAfterPeer);
      const current = fragment.get(0);
      if (!(current instanceof Y.XmlElement))
        throw new Error("Expected current Mermaid block");
      expect(current.getAttribute("code")).toBe("graph TD\nA-->B");
    } finally {
      stopListening();
      destroy();
      peer.destroy();
    }
  });

  it("does not wake while another open Mermaid source is composing", async () => {
    const { handoff, sources, destroy } = await openMermaidSources([
      "graph TD",
      "graph LR",
    ]);
    const composing = sources.at(1);
    if (composing === undefined) throw new Error("Expected second source");
    const wake = vi.fn();
    act(() => {
      composing.contentDOM.dispatchEvent(
        new CompositionEvent("compositionstart", { bubbles: true }),
      );
    });
    expect(composing.compositionStarted).toBe(true);
    const stopListening = handoff.onInputSettled(wake);
    try {
      expect(handoff.drain()).toBe(false);
      expect(handoff.drain()).toBe(false);
      expect(wake).not.toHaveBeenCalled();
    } finally {
      stopListening();
      destroy();
    }
  });

  const unreadInputOutcomes: string[] = [];
  it.each(["ordinary", "handoff"] as const)(
    "matches ordinary remote refresh when source DOM has unread input: %s",
    async (mode) => {
      const user = { name: "Synthetic", color: "#112233" };
      const makeBody = (code: string) => {
        const doc = new Y.Doc();
        const fragment = doc.getXmlFragment("default");
        const awareness = new Awareness(doc);
        const block = new Y.XmlElement("mermaidBlock");
        block.setAttribute("code", code);
        fragment.insert(0, [block]);
        return { doc, fragment, awareness };
      };
      const first = makeBody("graph TD");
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
      fireEvent.click(
        await rendered.findByRole("button", { name: "Edit source" }),
      );
      const sourceRef: { current: EditorView | null } = { current: null };
      await waitFor(() => {
        const content =
          rendered.container.querySelector<HTMLElement>(".cm-content");
        sourceRef.current =
          content === null ? null : EditorView.findFromDOM(content);
        expect(sourceRef.current).not.toBeNull();
      });
      if (sourceRef.current === null) throw new Error("Expected source editor");
      const source: EditorView = sourceRef.current;
      const incoming = "graph TD\nA-->B";
      const successor = makeBody(incoming);
      const peer = new Y.Doc();
      Y.applyUpdate(peer, Y.encodeStateAsUpdate(first.doc));
      const peerBlock = peer.getXmlFragment("default").get(0);
      if (!(peerBlock instanceof Y.XmlElement))
        throw new Error("Expected peer Mermaid block");
      peerBlock.setAttribute("code", incoming);
      try {
        vi.useFakeTimers();
        act(() => {
          expect(handoff.current?.drain()).toBe(true);
          editSourceDom(source);
          if (mode === "ordinary") {
            Y.applyUpdate(
              first.doc,
              Y.encodeStateAsUpdate(peer, Y.encodeStateVector(first.doc)),
            );
          } else {
            const install = handoff.current?.prepareInstall(successor);
            if (install === null || install === undefined)
              throw new Error("Missing preparation");
            install.install();
          }
        });
        await act(async () => {
          await vi.advanceTimersByTimeAsync(350);
        });
        const target =
          mode === "ordinary" ? first.fragment : successor.fragment;
        const targetNode = target.get(0);
        if (!(targetNode instanceof Y.XmlElement))
          throw new Error("Expected resulting block");
        unreadInputOutcomes.push(String(targetNode.getAttribute("code")));
        if (mode === "handoff") {
          expect(unreadInputOutcomes).toEqual(["graph TD!", "graph TD!"]);
        }
      } finally {
        vi.useRealTimers();
        hook.unmount();
        first.awareness.destroy();
        successor.awareness.destroy();
        first.doc.destroy();
        successor.doc.destroy();
        peer.destroy();
      }
    },
  );

  it.each(["changed", "equal"] as const)(
    "accepts the immediate key and restarts undo only after rebasing the %s source",
    async (sourceMode) => {
      const run = async (mode: "ordinary" | "handoff") => {
        const user = { name: "Synthetic", color: "#112233" };
        const makeBody = (code: string) => {
          const doc = new Y.Doc();
          const fragment = doc.getXmlFragment("default");
          const awareness = new Awareness(doc);
          const block = new Y.XmlElement("mermaidBlock");
          block.setAttribute("code", code);
          fragment.insert(0, [block]);
          return { doc, fragment, awareness };
        };
        const first = makeBody("graph TD\nA-->B");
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
        fireEvent.click(
          await rendered.findByRole("button", { name: "Edit source" }),
        );
        const sourceRef: { current: EditorView | null } = { current: null };
        await waitFor(() => {
          const content =
            rendered.container.querySelector<HTMLElement>(".cm-content");
          sourceRef.current =
            content === null ? null : EditorView.findFromDOM(content);
          expect(sourceRef.current).not.toBeNull();
        });
        if (sourceRef.current === null) throw new Error("Expected source view");
        const source: EditorView = sourceRef.current;
        vi.useFakeTimers();
        act(() => {
          source.dispatch({
            changes: { from: source.state.doc.length, insert: "!" },
          });
        });
        act(() => expect(drainEditorInput(editor)).toBe(true));
        const localCode = source.state.doc.toString();
        const incoming =
          sourceMode === "equal" ? localCode : `${localCode}\nB-->C`;
        const successor = makeBody(incoming);
        const peer = new Y.Doc();
        Y.applyUpdate(peer, Y.encodeStateAsUpdate(first.doc));
        const peerBlock = peer.getXmlFragment("default").get(0);
        if (!(peerBlock instanceof Y.XmlElement))
          throw new Error("Expected peer block");
        peerBlock.setAttribute("code", incoming);
        let targetWrites = 0;
        let outgoingWrites = 0;
        try {
          act(() => {
            if (mode === "ordinary") {
              Y.applyUpdate(
                first.doc,
                Y.encodeStateAsUpdate(peer, Y.encodeStateVector(first.doc)),
              );
            } else {
              const install = handoff.current?.prepareInstall(successor);
              if (install === null || install === undefined)
                throw new Error("Missing install");
              install.install();
            }
          });
          const currentTarget =
            mode === "ordinary" ? first.fragment : successor.fragment;
          const targetDoc = mode === "ordinary" ? first.doc : successor.doc;
          targetDoc.on("update", () => {
            targetWrites += 1;
          });
          if (mode === "handoff")
            first.doc.on("update", () => {
              outgoingWrites += 1;
            });
          act(() => {
            source.dispatch({
              changes: { from: source.state.doc.length, insert: "?" },
            });
          });
          act(() => expect(drainEditorInput(editor)).toBe(true));
          const getCode = (fragment: Y.XmlFragment) => {
            const block = fragment.get(0);
            if (!(block instanceof Y.XmlElement))
              throw new Error("Missing Mermaid block");
            return String(block.getAttribute("code"));
          };
          expect(getCode(currentTarget)).toBe(
            `${mode === "handoff" ? incoming : localCode}?`,
          );
          if (mode === "handoff") {
            expect(targetWrites).toBe(1);
            expect(outgoingWrites).toBe(0);
          }
          const pressUndo = () =>
            fireEvent.keyDown(source.contentDOM, {
              key: "z",
              ctrlKey: !navigator.platform.includes("Mac"),
              metaKey: navigator.platform.includes("Mac"),
              bubbles: true,
              cancelable: true,
            });
          pressUndo();
          await act(async () => {
            await vi.advanceTimersByTimeAsync(501);
          });
          const afterImmediateUndo = getCode(currentTarget);
          pressUndo();
          await act(async () => {
            await vi.advanceTimersByTimeAsync(501);
          });
          return {
            afterImmediateUndo,
            afterSecondUndo: getCode(currentTarget),
          };
        } finally {
          vi.useRealTimers();
          hook.unmount();
          first.awareness.destroy();
          successor.awareness.destroy();
          first.doc.destroy();
          successor.doc.destroy();
          peer.destroy();
        }
      };
      const ordinary = await run("ordinary");
      const handoff = await run("handoff");
      expect(ordinary.afterSecondUndo).toBe("graph TD\nA-->B");
      if (sourceMode === "equal") {
        expect(handoff).toEqual(ordinary);
      } else {
        const incoming = "graph TD\nA-->B!\nB-->C";
        expect(handoff).toEqual({
          afterImmediateUndo: incoming,
          afterSecondUndo: incoming,
        });
      }
    },
  );

  it.each(["equal", "changed"] as const)(
    "keeps selection and types into the installed %s clean source",
    async (mode) => {
      const { fragment, editor, handoff, sources, destroy } =
        await openMermaidSources(["graph TD\nA-->B"]);
      const source = sources.at(0);
      if (source === undefined) throw new Error("Expected source editor");
      const successorDoc = new Y.Doc();
      const successorFragment = successorDoc.getXmlFragment("default");
      const block = new Y.XmlElement("mermaidBlock");
      const incoming =
        mode === "changed" ? "graph TD\nA-->B\nB-->C" : "graph TD\nA-->B";
      block.setAttribute("code", incoming);
      successorFragment.insert(0, [block]);
      const successorAwareness = new Awareness(successorDoc);
      try {
        const selection = EditorSelection.create(
          [EditorSelection.range(2, 4), EditorSelection.range(8, 10)],
          1,
        );
        act(() => {
          source.focus();
          source.dispatch({ selection });
        });
        const prepared = handoff.prepareInstall({
          doc: successorDoc,
          fragment: successorFragment,
          awareness: successorAwareness,
        });
        if (prepared === null) throw new Error("Expected prepared successor");
        act(() => prepared.install());
        expect(EditorView.findFromDOM(source.contentDOM)).toBe(source);
        expect(source.hasFocus).toBe(true);
        expect(source.state.selection.eq(selection)).toBe(true);
        expect(source.state.doc.toString()).toBe(incoming);
        act(() =>
          source.dispatch({
            changes: { from: source.state.doc.length, insert: "!" },
          }),
        );
        act(() => expect(drainEditorInput(editor)).toBe(true));
        const installedBlock = successorFragment.get(0);
        if (!(installedBlock instanceof Y.XmlElement))
          throw new Error("Expected successor Mermaid block");
        expect(installedBlock.getAttribute("code")).toBe(`${incoming}!`);
        const outgoingBlock = fragment.get(0);
        if (!(outgoingBlock instanceof Y.XmlElement))
          throw new Error("Expected outgoing Mermaid block");
        expect(outgoingBlock.getAttribute("code")).toBe("graph TD\nA-->B");
      } finally {
        successorAwareness.destroy();
        successorDoc.destroy();
        destroy();
      }
    },
  );

  it.each([true, false])(
    "waits for delayed Android input before drain (changed=%s)",
    async (changed) => {
      const { editor, handoff, sources, destroy } = await openMermaidSources([
        "graph TD",
      ]);
      const source = sources.at(0);
      if (source === undefined) throw new Error("Expected source editor");
      try {
        vi.useFakeTimers();
        const observer: unknown = "observer" in source ? source.observer : null;
        if (!hasAndroidKeyQueue(observer))
          throw new Error("Missing CodeMirror Android key delay");
        act(() => {
          source.focus();
          source.dispatch({
            selection: { anchor: changed ? source.state.doc.length : 0 },
          });
        });
        await act(async () => {
          await vi.advanceTimersByTimeAsync(32);
        });
        const wake = vi.fn();
        const stop = handoff.onInputSettled(wake);
        observer.delayAndroidKey("Backspace", 8);
        expect(handoff.drain()).toBe(false);
        if (changed) {
          const line = source.contentDOM.querySelector(".cm-line");
          if (!(line instanceof HTMLElement))
            throw new Error("Missing source line");
          const walker = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
          let last = walker.nextNode();
          for (let next = walker.nextNode(); next; next = walker.nextNode())
            last = next;
          if (!(last instanceof Text)) throw new Error("Missing source text");
          last.deleteData(last.length - 1, 1);
          window
            .getSelection()
            ?.setBaseAndExtent(last, last.length, last, last.length);
        }
        await act(async () => {
          await vi.advanceTimersByTimeAsync(40);
        });
        expect(wake).toHaveBeenCalled();
        stop();
        expect(source.state.doc.toString()).toBe(
          changed ? "graph T" : "graph TD",
        );
        act(() => expect(handoff.drain()).toBe(true));
        expect(editor.state.doc.firstChild?.attrs.code).toBe(
          changed ? "graph T" : "graph TD",
        );
      } finally {
        vi.useRealTimers();
        destroy();
      }
    },
  );
});
