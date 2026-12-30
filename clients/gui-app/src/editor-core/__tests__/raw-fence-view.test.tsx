import { applyCommentDecorationSnapshot } from "../extensions/comment-decorations-extension";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Editor } from "@tiptap/core";
import { EditorContent, EditorContext } from "@tiptap/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Awareness } from "y-protocols/awareness";
import * as Y from "yjs";
import { buildArtifactExtensions } from "@/editor-core";

vi.mock("mermaid", () => ({
  default: {
    initialize: vi.fn(),
    parse: vi.fn(),
    render: (_id: string, code: string) =>
      Promise.resolve({
        svg: "<svg><text>" + code + "</text></svg>",
      }),
  },
}));
vi.mock("@/components/sandbox/sandbox-frame", () => ({
  SandboxFrame: ({ source }: { source: { html: string } }) => (
    <div>{source.html}</div>
  ),
}));

const dispose: (() => void)[] = [];
beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  cleanup();
  for (const close of dispose.splice(0)) close();
  vi.useRealTimers();
});

function mount(language: string, editable: boolean) {
  const doc = new Y.Doc();
  const fragment = doc.getXmlFragment("body");
  const block = new Y.XmlElement("codeBlock");
  block.setAttribute("language", language);
  const text = new Y.XmlText();
  text.insert(0, "BASE");
  block.insert(0, [text]);
  fragment.insert(0, [block, new Y.XmlElement("paragraph")]);
  const awareness = new Awareness(doc);
  const edits = vi.fn();
  doc.on("update", edits);
  const editor = new Editor({
    editable,
    extensions: buildArtifactExtensions({
      doc,
      fragment,
      awareness,
      user: { name: "Reader", color: "#123456" },
      onCommentShortcut: null,
      placeholderText: "Start",
      titlePlaceholderText: "Title",
    }),
  });
  dispose.push(() => {
    editor.destroy();
    awareness.destroy();
    doc.destroy();
  });
  render(
    <QueryClientProvider client={new QueryClient()}>
      <EditorContext.Provider value={{ editor }}>
        <EditorContent editor={editor} />
      </EditorContext.Provider>
    </QueryClientProvider>,
  );
  return { editor, edits, doc };
}

async function draw() {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1100);
  });
}

for (const language of ["mermaid", "wireframe"]) {
  const label = "Edit source";
  const preview = () =>
    document.querySelector(
      language === "mermaid"
        ? ".tc-node-mermaid__preview"
        : ".tc-node-wireframe__preview",
    );
  it.each([true, false])(
    language + " draws the shared text without writing (editable=%s)",
    async (editable) => {
      const { editor, doc, edits } = mount(language, editable);
      await draw();
      expect(preview()?.textContent).toContain("BASE");
      expect(edits).not.toHaveBeenCalled();
      const peer = new Y.Doc();
      Y.applyUpdate(peer, Y.encodeStateAsUpdate(doc));
      const fence = peer.getXmlFragment("body").get(0);
      if (!(fence instanceof Y.XmlElement)) throw new Error("Missing fence");
      const text = fence.get(0);
      if (!(text instanceof Y.XmlText)) throw new Error("Missing text");
      text.insert(4, "BETA");
      act(() => Y.applyUpdate(doc, Y.encodeStateAsUpdate(peer)));
      peer.destroy();
      await draw();
      expect(preview()?.textContent).toContain("BASEBETA");
      expect(edits).toHaveBeenCalledTimes(1);
      expect(editor.state.doc.child(0).type.name).toBe("codeBlock");
      if (!editable)
        expect(screen.queryByRole("button", { name: label })).toBeNull();
    },
  );
  it(
    language + " keeps a single source through click, blur and cursor motion",
    async () => {
      const { editor, edits } = mount(language, true);
      await draw();
      fireEvent.click(screen.getByRole("button", { name: label }));
      await draw();
      expect(preview()).toBeNull();
      expect(editor.state.selection.$head.parent.type.name).toBe("codeBlock");
      expect(document.querySelector("pre")?.textContent).toContain("BASE");
      act(() => {
        editor.commands.setTextSelection(5);
        editor.commands.insertContent("M");
      });
      await draw();
      expect(preview()).toBeNull();
      act(() => {
        editor.commands.insertContent("ORE");
        expect(editor.state.doc.child(0).textContent).toBe("BASEMORE");
        editor.commands.blur();
      });
      await draw();
      expect(preview()?.textContent).toContain("MORE");
      act(() => {
        editor.commands.focus(2);
      });
      await draw();
      expect(preview()).toBeNull();
      act(() => {
        editor.commands.setTextSelection(editor.state.doc.content.size - 1);
      });
      await draw();
      expect(preview()?.textContent).toContain("MORE");
      expect(edits).toHaveBeenCalledTimes(2);
    },
  );
  it(
    language + " keeps a draft visible while its popover has focus",
    async () => {
      const { editor, edits } = mount(language, true);
      await draw();
      const snapshot = {
        activeThreadId: null,
        hoverThreadId: null,
        flashThreadId: null,
        resolvedThreadIds: new Set<string>(),
        liveThreadIds: null,
      };
      act(() => {
        editor.commands.focus(2);
      });
      await draw();
      act(() => {
        editor.commands.setTextSelection({ from: 2, to: 4 });
        applyCommentDecorationSnapshot(editor, {
          ...snapshot,
          draftRange: { from: 2, to: 4 },
        });
        editor.commands.blur();
      });
      await draw();
      expect(
        document.querySelector("pre:not([hidden]) .thread-anchor-draft")
          ?.textContent,
      ).toBe("AS");
      act(() => {
        applyCommentDecorationSnapshot(editor, {
          ...snapshot,
          draftRange: null,
        });
      });
      await draw();
      expect(preview()?.textContent).toContain("BASE");
      expect(edits).not.toHaveBeenCalled();
    },
  );
}
