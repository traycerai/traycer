import {
  act,
  fireEvent,
  render,
  renderHook,
  waitFor,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { EditorContent, EditorContext } from "@tiptap/react";
import { EditorView } from "@uiw/react-codemirror";
import { expect, it, vi } from "vitest";
import { Awareness } from "y-protocols/awareness";
import * as Y from "yjs";
import { useCollabTileEditor } from "@/components/epic-canvas/renderers/use-collab-tile-editor";

vi.mock("@/editor-core/nodes/mermaid/mermaid-service", () => ({
  deriveMermaidAriaLabel: () => "Diagram",
  deriveMermaidErrorMessage: () => "Error",
  ensureMermaidReady: () => Promise.resolve(),
  parseMermaid: () => Promise.resolve(),
  renderMermaidSvg: () => Promise.resolve({ svg: "" }),
  subscribeMermaidTheme: () => () => {},
}));

function body(codes: string[]) {
  const doc = new Y.Doc();
  const fragment = doc.getXmlFragment("default");
  fragment.insert(
    0,
    codes.map((code) => {
      const element = new Y.XmlElement("mermaidBlock");
      element.setAttribute("code", code);
      return element;
    }),
  );
  if (codes.length === 0) {
    const paragraph = new Y.XmlElement("paragraph");
    paragraph.insert(0, [new Y.XmlText("Synthetic replacement paragraph")]);
    fragment.insert(0, [paragraph]);
  }
  return { doc, fragment, awareness: new Awareness(doc) };
}

async function open(first: {
  doc: Y.Doc;
  fragment: Y.XmlFragment;
  awareness: Awareness;
}) {
  const user = { name: "Synthetic", color: "#112233" };
  const hook = renderHook(() =>
    useCollabTileEditor({
      ...first,
      editable: true,
      user,
      onCommentShortcut: null,
      anchorScope: null,
      placeholderText: "Write",
      titlePlaceholderText: "Title",
    }),
  );
  await waitFor(() => expect(hook.result.current).not.toBeNull());
  const editor = hook.result.current;
  if (editor === null) throw new Error("Missing editor");
  const view = render(
    <QueryClientProvider client={new QueryClient()}>
      <EditorContext.Provider value={{ editor }}>
        <EditorContent editor={editor} />
      </EditorContext.Provider>
    </QueryClientProvider>,
  );
  const trigger = await view.findByRole("button", { name: "Edit source" });
  fireEvent.click(trigger);
  const content = await waitFor(() => {
    const content = view.container.querySelector(".cm-content");
    if (!(content instanceof HTMLElement)) throw new Error("Missing source");
    return content;
  });
  const source = EditorView.findFromDOM(content);
  if (source === null) throw new Error("Missing source view");
  return { hook, editor, source, view };
}

function code(body: { fragment: Y.XmlFragment }) {
  const block = body.fragment.get(0);
  if (!(block instanceof Y.XmlElement)) throw new Error("Missing diagram");
  return block.getAttribute("code");
}

it("retains a remote line of Mermaid source when the next character is typed", async () => {
  const oldCode = "graph TD\nA-->B";
  const first = body([oldCode]);
  const { hook, source, editor, view } = await open(first);
  try {
    vi.useFakeTimers();
    // Reproduce ordinary Yjs delivery on the same surviving Mermaid node.
    const peer = new Y.Doc();
    try {
      Y.applyUpdate(peer, Y.encodeStateAsUpdate(first.doc));
      const basis = Y.encodeStateVector(first.doc);
      const block = peer.getXmlFragment("default").get(0);
      if (!(block instanceof Y.XmlElement))
        throw new Error("Missing Mermaid block");
      block.setAttribute("code", oldCode + "\nB-->C");
      act(() => Y.applyUpdate(first.doc, Y.encodeStateAsUpdate(peer, basis)));
      expect(editor.state.doc.firstChild?.attrs.code).toBe(oldCode + "\nB-->C");
      act(() =>
        source.dispatch({
          changes: { from: source.state.doc.length, insert: "?" },
        }),
      );
      act(() => vi.advanceTimersByTime(350));
      expect(code(first)).toBe(oldCode + "\nB-->C?");
    } finally {
      peer.destroy();
    }
  } finally {
    vi.useRealTimers();
    view.unmount();
    hook.unmount();
    first.doc.destroy();
  }
});

it("keeps the pending source DOM character through an ordinary remote Mermaid change", async () => {
  const first = body(["graph TD"]);
  const { hook, source, editor, view } = await open(first);
  const peer = new Y.Doc();
  try {
    vi.useFakeTimers();
    Y.applyUpdate(peer, Y.encodeStateAsUpdate(first.doc));
    const basis = Y.encodeStateVector(first.doc);
    const block = peer.getXmlFragment("default").get(0);
    if (!(block instanceof Y.XmlElement))
      throw new Error("Missing Mermaid block");
    block.setAttribute("code", "graph TD\nA-->B");
    await act(async () => {
      const line = source.contentDOM.querySelector(".cm-line");
      if (line === null) throw new Error("Missing source line");
      const walker = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
      let lastText = walker.nextNode();
      for (
        let next = walker.nextNode();
        next !== null;
        next = walker.nextNode()
      )
        lastText = next;
      if (!(lastText instanceof Text)) throw new Error("Missing source text");
      source.focus();
      lastText.data += "!";
      window
        .getSelection()
        ?.setBaseAndExtent(
          lastText,
          lastText.length,
          lastText,
          lastText.length,
        );
      expect(source.state.doc.toString()).toBe("graph TD");
      Y.applyUpdate(first.doc, Y.encodeStateAsUpdate(peer, basis));
      expect(editor.state.doc.firstChild?.attrs.code).toBe("graph TD\nA-->B");
    });
    act(() => vi.advanceTimersByTime(350));
    expect(code(first)).toContain("graph TD!");
  } finally {
    vi.useRealTimers();
    peer.destroy();
    view.unmount();
    hook.unmount();
    first.doc.destroy();
  }
});
