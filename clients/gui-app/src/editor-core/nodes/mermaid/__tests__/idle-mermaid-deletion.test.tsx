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

it("accepts removal of an idle diagram whose source is open with no outgoing edits", async () => {
  const first = body(["graph TD; A-->B"]);
  const next = body([]);
  const { hook, source, editor, handoff } = await open(first);
  try {
    const updates: Uint8Array[] = [];
    first.doc.on("update", (update) => updates.push(update));
    act(() => source.focus());
    expect(handoff.drain()).toBe(true);
    expect(updates).toHaveLength(0);
    expect(editor.state.doc.firstChild?.attrs.code).toBe("graph TD; A-->B");
    const proposal = handoff.prepareInstall(next);
    expect(proposal).not.toBeNull();
    if (proposal !== null) act(() => proposal.install());
  } finally {
    hook.unmount();
    first.doc.destroy();
    next.doc.destroy();
  }
});

it("matches the integration baseline's ordinary remote prepend behavior", async () => {
  const first = body(["graph OLD"]);
  const next = body(["graph NEW", "graph OLD"]);
  const { hook, source, editor, handoff } = await open(first);
  try {
    expect(handoff.drain()).toBe(true);
    const proposal = handoff.prepareInstall(next);
    if (proposal === null) throw new Error("Expected a prepared handoff");
    act(() => proposal.install());
    const retained = source.contentDOM.isConnected;
    if (retained) {
      vi.useFakeTimers();
      act(() =>
        source.dispatch({
          changes: { from: source.state.doc.length, insert: "!" },
        }),
      );
      act(() => {
        vi.advanceTimersByTime(400);
      });
      vi.useRealTimers();
    }
    const codes: string[] = [];
    editor.state.doc.descendants((node) => {
      if (node.type.name === "mermaidBlock")
        codes.push(String(node.attrs.code));
    });
    // Measured with the same synthetic input on the integration base as a
    // remote Yjs update; see found-outside-T1.md in this lane.
    expect({ retained, codes }).toEqual({
      retained: true,
      codes: ["graph OLD!", "graph OLD"],
    });
  } finally {
    vi.useRealTimers();
    hook.unmount();
    first.doc.destroy();
    next.doc.destroy();
  }
});
