import {
  act,
  fireEvent,
  render,
  renderHook,
  waitFor,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { EditorContent, EditorContext } from "@tiptap/react";
import { ySyncPluginKey } from "@tiptap/y-tiptap";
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

function body(code: string) {
  const doc = new Y.Doc();
  const fragment = doc.getXmlFragment("default");
  const block = new Y.XmlElement("mermaidBlock");
  block.setAttribute("code", code);
  fragment.insert(0, [block]);
  return { doc, fragment, awareness: new Awareness(doc), block };
}

async function open(binding: ReturnType<typeof body>) {
  const hook = renderHook(() =>
    useCollabTileEditor({
      ...binding,
      editable: true,
      user: { name: "Synthetic", color: "#112233" },
      onCommentShortcut: null,
      anchorScope: null,
      placeholderText: "Write",
      titlePlaceholderText: "Title",
    }),
  );
  await waitFor(() => expect(hook.result.current).not.toBeNull());
  const editor = hook.result.current;
  if (editor === null) throw new Error("Missing editor");
  const onTransaction = ({ transaction }) => {
    console.warn(
      "BASE PM TX",
      JSON.stringify({
        docChanged: transaction.docChanged,
        ySync: transaction.getMeta(ySyncPluginKey),
        code: editor.state.doc.firstChild?.attrs.code,
      }),
    );
  };
  editor.on("transaction", onTransaction);
  const view = render(
    <QueryClientProvider client={new QueryClient()}>
      <EditorContext.Provider value={{ editor }}>
        <EditorContent editor={editor} />
      </EditorContext.Provider>
    </QueryClientProvider>,
  );
  fireEvent.click(await view.findByRole("button", { name: "Edit source" }));
  const source = await waitFor(() => {
    const content = view.container.querySelector<HTMLElement>(".cm-content");
    const found = content === null ? null : EditorView.findFromDOM(content);
    if (found === null) throw new Error("Missing source editor");
    return found;
  });
  return {
    hook,
    editor,
    source,
    view,
    stopTrace: () => editor.off("transaction", onTransaction),
  };
}

it.each(["same", "changed", "reversion"] as const)(
  "integration-base ordinary timer path: %s",
  async (variation) => {
    const original = variation === "reversion" ? "graph TD\nA-->B" : "graph TD";
    const incoming =
      variation === "same"
        ? "graph TD!"
        : variation === "changed"
          ? "graph TD!\nA-->B"
          : original;
    const first = body(original);
    const peer = new Y.Doc();
    const { hook, editor, source, view, stopTrace } = await open(first);
    try {
      vi.useFakeTimers();
      if (variation === "reversion") {
        act(() =>
          source.dispatch({
            changes: { from: source.state.doc.length, insert: "!" },
          }),
        );
        expect(source.state.doc.toString()).toBe(`${original}!`);
        act(() => vi.advanceTimersByTime(350));
        expect(first.block.getAttribute("code")).toBe(`${original}!`);
        Y.applyUpdate(peer, Y.encodeStateAsUpdate(first.doc));
        const basis = Y.encodeStateVector(first.doc);
        const peerBlock = peer.getXmlFragment("default").get(0);
        if (!(peerBlock instanceof Y.XmlElement))
          throw new Error("Missing peer block");
        peerBlock.setAttribute("code", original);
        console.warn("BASE REMOTE REVERSION", JSON.stringify(original));
        act(() => Y.applyUpdate(first.doc, Y.encodeStateAsUpdate(peer, basis)));
        expect(editor.state.doc.firstChild?.attrs.code).toBe(original);
        act(() => vi.advanceTimersByTime(350));
        console.warn(
          "BASE REVERSION OUTCOME",
          JSON.stringify({
            editorCode: editor.state.doc.firstChild?.attrs.code,
            source: source.state.doc.toString(),
            saved: first.block.getAttribute("code"),
          }),
        );
        return;
      }

      const type = (value: string, expected: string) => {
        console.warn("BASE USER TYPE", JSON.stringify(value));
        act(() =>
          source.dispatch({
            changes: { from: source.state.doc.length, insert: value },
          }),
        );
        expect(source.state.doc.toString()).toBe(expected);
      };
      type("!", `${original}!`);
      Y.applyUpdate(peer, Y.encodeStateAsUpdate(first.doc));
      const basis = Y.encodeStateVector(first.doc);
      const peerBlock = peer.getXmlFragment("default").get(0);
      if (!(peerBlock instanceof Y.XmlElement))
        throw new Error("Missing peer block");
      peerBlock.setAttribute("code", incoming);
      console.warn("BASE REMOTE UPDATE", JSON.stringify(incoming));
      act(() => Y.applyUpdate(first.doc, Y.encodeStateAsUpdate(peer, basis)));
      expect(editor.state.doc.firstChild?.attrs.code).toBe(incoming);
      type("?", `${original}!?`);
      await act(async () => vi.advanceTimersByTimeAsync(201));
      const afterLatch = source.state.doc.toString();
      console.warn("BASE AFTER LATCH", JSON.stringify(afterLatch));
      type("#", `${afterLatch}#`);
      await act(async () => vi.advanceTimersByTimeAsync(305));
      console.warn(
        "BASE LATCH OUTCOME",
        JSON.stringify({
          variation,
          afterLatch,
          source: source.state.doc.toString(),
          editorCode: editor.state.doc.firstChild?.attrs.code,
          saved: first.block.getAttribute("code"),
        }),
      );
    } finally {
      stopTrace();
      vi.useRealTimers();
      view.unmount();
      hook.unmount();
      first.doc.destroy();
      peer.destroy();
    }
  },
);
