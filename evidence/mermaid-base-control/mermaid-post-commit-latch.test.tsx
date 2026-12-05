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

it.each(["local peer only"] as const)(
  "applies a remote same-source update after the 300ms draft commit: %s",
  async () => {
    const original = "graph TD";
    const incoming = "graph TD!\nA-->B";
    const doc = new Y.Doc();
    const fragment = doc.getXmlFragment("default");
    const awareness = new Awareness(doc);
    const block = new Y.XmlElement("mermaidBlock");
    block.setAttribute("code", original);
    fragment.insert(0, [block]);
    const hook = renderHook(() =>
      useCollabTileEditor({
        doc,
        fragment,
        awareness,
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
    const source = await waitFor(() => {
      const content =
        rendered.container.querySelector<HTMLElement>(".cm-content");
      const view = content === null ? null : EditorView.findFromDOM(content);
      if (view === null) throw new Error("Missing source editor");
      return view;
    });
    const peer = new Y.Doc();
    try {
      vi.useFakeTimers();
      act(() =>
        source.dispatch({
          changes: { from: source.state.doc.length, insert: "!" },
        }),
      );
      expect(source.state.doc.toString()).toBe(`${original}!`);
      await act(async () => vi.advanceTimersByTimeAsync(300));
      expect(String(block.getAttribute("code"))).toBe(`${original}!`);
      Y.applyUpdate(peer, Y.encodeStateAsUpdate(doc));
      const basis = Y.encodeStateVector(doc);
      const peerBlock = peer.getXmlFragment("default").get(0);
      if (!(peerBlock instanceof Y.XmlElement))
        throw new Error("Missing peer Mermaid block");
      peerBlock.setAttribute("code", incoming);
      console.warn(
        "POST-COMMIT REMOTE",
        JSON.stringify({
          editorCode: editor.state.doc.firstChild?.attrs.code,
          source: source.state.doc.toString(),
          incoming,
        }),
      );
      act(() => Y.applyUpdate(doc, Y.encodeStateAsUpdate(peer, basis)));
      expect(editor.state.doc.firstChild?.attrs.code).toBe(incoming);
      act(() =>
        source.dispatch({
          changes: { from: source.state.doc.length, insert: "?" },
        }),
      );
      console.warn(
        "POST-REMOTE KEY",
        JSON.stringify({
          editorCode: editor.state.doc.firstChild?.attrs.code,
          source: source.state.doc.toString(),
          saved: block.getAttribute("code"),
        }),
      );
      await act(async () => vi.advanceTimersByTimeAsync(201));
      console.warn(
        "POST-LATCH",
        JSON.stringify({
          editorCode: editor.state.doc.firstChild?.attrs.code,
          source: source.state.doc.toString(),
          saved: block.getAttribute("code"),
        }),
      );
      await act(async () => vi.advanceTimersByTimeAsync(350));
      console.warn(
        "POST-COMMIT OUTCOME",
        JSON.stringify({
          editorCode: editor.state.doc.firstChild?.attrs.code,
          source: source.state.doc.toString(),
          saved: block.getAttribute("code"),
        }),
      );
    } finally {
      vi.useRealTimers();
      rendered.unmount();
      hook.unmount();
      awareness.destroy();
      doc.destroy();
      peer.destroy();
    }
  },
);
