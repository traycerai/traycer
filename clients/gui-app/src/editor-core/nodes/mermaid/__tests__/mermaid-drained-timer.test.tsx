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
import { readArtifactDocument } from "@/editor-core/read-artifact-document";
import {
  useCollabTileEditor,
  type EditorHandoff,
} from "@/components/epic-canvas/renderers/use-collab-tile-editor";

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
  const handoff: { current: EditorHandoff | null } = { current: null };
  const registerHandoff = (value: EditorHandoff) => {
    handoff.current = value;
    return () => {
      handoff.current = null;
    };
  };
  const hook = renderHook(() =>
    useCollabTileEditor({
      ...first,
      editable: true,
      user,
      onCommentShortcut: null,
      anchorScope: null,
      placeholderText: "Write",
      titlePlaceholderText: "Title",
      registerHandoff,
    }),
  );
  await waitFor(() => expect(hook.result.current).not.toBeNull());
  const editor = hook.result.current;
  if (editor === null || handoff.current === null)
    throw new Error("Missing editor");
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
  return { hook, editor, source, view, handoff: handoff.current };
}

it("cancels an already drained source timer when ordinary reconciliation reuses the node view", async () => {
  const first = body(["graph OLD"]);
  const next = body(["graph NEW", "graph OLD!"]);
  const { hook, source, editor, handoff } = await open(first);
  try {
    vi.useFakeTimers();
    act(() => {
      source.dispatch({
        changes: { from: source.state.doc.length, insert: "!" },
      });
    });
    expect(first.fragment.toJSON()).not.toContain("OLD!");
    const changes: Uint8Array[] = [];
    let outgoingAfterDrain = "";
    let writesAfterInstall = -1;
    next.doc.on("update", (update) => changes.push(update));
    act(() => {
      expect(handoff.drain()).toBe(true);
      expect(first.fragment.toJSON()).toContain("OLD!");
      outgoingAfterDrain = first.fragment.toJSON();
      const proposal = handoff.prepareInstall(next);
      if (proposal === null) throw new Error("Missing preparation");
      proposal.install();
      writesAfterInstall = changes.length;
      expect(source.contentDOM.isConnected).toBe(true);
      expect(editor.state.doc.firstChild?.attrs.code).toBe("graph NEW");
      vi.advanceTimersByTime(400);
    });
    const codes = [];
    for (const child of next.fragment.toArray()) {
      if (child instanceof Y.XmlElement && child.nodeName === "mermaidBlock")
        codes.push(child.getAttribute("code"));
    }
    expect({ writes: changes.length, codes }).toEqual({
      writes: 1,
      codes: ["graph NEW", "graph OLD!"],
    });
    expect(writesAfterInstall).toBe(1);
    expect(first.fragment.toJSON()).toBe(outgoingAfterDrain);
    expect(
      editor.state.doc.eq(
        readArtifactDocument(next.fragment, editor.schema, {
          omitElements: new Set(),
          trackNode: undefined,
        }),
      ),
    ).toBe(true);
  } finally {
    vi.useRealTimers();
    hook.unmount();
    first.doc.destroy();
    next.doc.destroy();
  }
});
