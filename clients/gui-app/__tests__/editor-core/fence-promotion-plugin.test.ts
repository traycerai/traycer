import { artifactDocumentBundle } from "@/editor-core/artifact-document-bundle";
import { Editor } from "@tiptap/core";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  Awareness,
  applyAwarenessUpdate,
  encodeAwarenessUpdate,
} from "y-protocols/awareness";
import * as Y from "yjs";
import { buildArtifactExtensions, deriveCollabUser } from "@/editor-core";

const user = deriveCollabUser({
  userName: "Reader",
  email: "reader@example.test",
});
const mounted: (() => void)[] = [];

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.unstubAllGlobals();
  for (const close of mounted.splice(0)) close();

  vi.useRealTimers();
});

function open(doc: Y.Doc) {
  const fragment = doc.getXmlFragment("body");
  const awareness = new Awareness(doc);
  const edits = vi.fn();
  doc.on("update", edits);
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
  mounted.push(() => {
    editor.destroy();
    awareness.destroy();
    doc.destroy();
  });
  return { doc, editor, edits, awareness };
}

function connect(a: Awareness, b: Awareness) {
  applyAwarenessUpdate(a, encodeAwarenessUpdate(b, [b.clientID]), "peer");
  applyAwarenessUpdate(b, encodeAwarenessUpdate(a, [a.clientID]), "peer");
}

function copy(doc: Y.Doc) {
  const other = new Y.Doc();
  Y.applyUpdate(other, Y.encodeStateAsUpdate(doc));
  return other;
}

function raw(language: string) {
  const doc = new Y.Doc();
  const block = new Y.XmlElement("codeBlock");
  block.setAttribute("language", language);
  const text = new Y.XmlText();
  text.insert(0, "BASE");
  block.insert(0, [text]);
  doc.getXmlFragment("body").insert(0, [block, new Y.XmlElement("paragraph")]);
  return doc;
}

function typeFence(editor: Editor, language: string) {
  editor.commands.insertContent("```" + language);
  const { view } = editor;
  const { from, to } = view.state.selection;
  const handled = view.someProp("handleTextInput", (handler) =>
    handler(view, from, to, " ", () => view.state.tr.insertText(" ")),
  );
  expect(handled).toBe(true);
  editor.commands.insertContent("BASE");
  expect(editor.state.doc.firstChild?.type.name).toBe("codeBlock");
}

function checkRaw(editor: Editor, text: string, language: string) {
  expect(editor.getJSON().content).toEqual([
    {
      type: "codeBlock",
      attrs: { language },
      content: [{ type: "text", text }],
    },
    { type: "paragraph" },
  ]);
}

for (const language of ["mermaid", "wireframe"]) {
  it(language + " copies part of the source as ordinary text", () => {
    const { editor } = open(raw(language));
    editor.commands.setTextSelection({ from: 2, to: 4 });
    const { dom, text } = editor.view.serializeForClipboard(
      editor.state.selection.content(),
    );
    expect(text).toBe("AS");
    const target = open(new Y.Doc()).editor;
    target.commands.insertContent("before ");
    vi.stubGlobal("ClipboardEvent", Event);
    target.view.pasteHTML(dom.innerHTML);
    expect(target.getJSON().content).toEqual([
      { type: "paragraph", content: [{ type: "text", text: "before AS" }] },
    ]);
  });
  it(language + " leaves an existing fence alone when opened", async () => {
    const a = open(raw(language));
    await vi.advanceTimersByTimeAsync(900);
    expect(a.edits).not.toHaveBeenCalled();
    checkRaw(a.editor, "BASE", language);
  });

  it.each([415, 900])(
    language +
      " preserves one person's typing on two computers with a %i ms delay",
    async (elapsed) => {
      const a = open(raw(language));
      const b = open(copy(a.doc));
      connect(a.awareness, b.awareness);
      await vi.advanceTimersByTimeAsync(250);
      b.editor.commands.insertContentAt(5, "BETA");
      await vi.advanceTimersByTimeAsync(elapsed - 250);
      Y.applyUpdate(b.doc, Y.encodeStateAsUpdate(a.doc));
      Y.applyUpdate(a.doc, Y.encodeStateAsUpdate(b.doc));
      await vi.advanceTimersByTimeAsync(900);
      checkRaw(a.editor, "BASEBETA", language);
      checkRaw(b.editor, "BASEBETA", language);
    },
  );
  it.each([250, 415])(
    language + " preserves an edit to a newly typed fence delivered at %i ms",
    async (elapsed) => {
      const a = open(new Y.Doc());
      typeFence(a.editor, language);
      await vi.advanceTimersByTimeAsync(220);
      const b = open(copy(a.doc));
      connect(a.awareness, b.awareness);
      b.editor.commands.insertContentAt(5, "BETA");
      await vi.advanceTimersByTimeAsync(elapsed - 220);
      Y.applyUpdate(a.doc, Y.encodeStateAsUpdate(b.doc));
      Y.applyUpdate(b.doc, Y.encodeStateAsUpdate(a.doc));
      await vi.advanceTimersByTimeAsync(900);
      checkRaw(a.editor, "BASEBETA", language);
      checkRaw(b.editor, "BASEBETA", language);
    },
  );

  it.each(["", "\n"])(
    language +
      " keeps inner fences in exported and copied Markdown with suffix %j",
    (suffix) => {
      const a = open(new Y.Doc());
      const code = "<pre>\n```\n</pre>" + suffix;
      a.editor.commands.insertContent({
        type: "codeBlock",
        attrs: { language },
        content: [{ type: "text", text: code }],
      });
      const expected = "````" + language + "\n" + code + "\n````";
      expect(
        artifactDocumentBundle.markdown
          .serialize(a.doc.getXmlFragment("body"))
          .trimEnd(),
      ).toBe(expected);
      const { view } = a.editor;
      expect(
        view.serializeForClipboard(
          view.state.doc.slice(0, view.state.doc.child(0).nodeSize),
        ).text,
      ).toBe(expected);
    },
  );
  const atom =
    language === "mermaid"
      ? { type: "mermaidBlock", attrs: { code: "BASEBETA" } }
      : {
          type: "uiPreviewBlock",
          attrs: { htmlContent: "BASEBETA", title: "UI Preview" },
        };
  it(
    language + " keeps typed text editable and undoable after an idle pause",
    async () => {
      const a = open(new Y.Doc());
      typeFence(a.editor, language);
      await vi.advanceTimersByTimeAsync(600);
      a.editor.commands.insertContent("BETA");
      await vi.advanceTimersByTimeAsync(900);
      checkRaw(a.editor, "BASEBETA", language);
      const b = open(raw(language));
      b.editor.commands.insertContentAt(5, "BETA");
      await vi.advanceTimersByTimeAsync(900);
      expect(b.editor.commands.undo()).toBe(true);
      checkRaw(b.editor, "BASE", language);
    },
  );
  it(
    language +
      " keeps both edits when disconnected editors type into the same block",
    async () => {
      const a = open(raw(language));
      const b = open(copy(a.doc));
      a.editor.commands.insertContentAt(1, "A");
      b.editor.commands.insertContentAt(5, "BETA");
      await vi.advanceTimersByTimeAsync(900);
      Y.applyUpdate(a.doc, Y.encodeStateAsUpdate(b.doc));
      Y.applyUpdate(b.doc, Y.encodeStateAsUpdate(a.doc));
      checkRaw(b.editor, "ABASEBETA", language);
      checkRaw(a.editor, "ABASEBETA", language);
    },
  );
  it(
    language +
      " promotes a whole pasted fence before sharing it and leaves the old one alone",
    () => {
      const a = open(raw(language));

      a.editor.commands.setTextSelection(a.editor.state.doc.content.size - 1);
      const { view } = a.editor;
      const pasted = view.state.schema.nodes.codeBlock.create(
        { language },
        view.state.schema.text("BASEBETA"),
      );
      view.dispatch(
        view.state.tr.replaceSelectionWith(pasted).setMeta("paste", true),
      );
      expect(a.editor.getJSON().content).toEqual([
        {
          type: "codeBlock",
          attrs: { language },
          content: [{ type: "text", text: "BASE" }],
        },
        atom,
        { type: "paragraph" },
      ]);
      expect(a.edits).toHaveBeenCalledTimes(1);
    },
  );
}

it("leaves other languages as code", async () => {
  const a = open(raw("ts"));
  a.editor.commands.insertContentAt(5, "BETA");
  await vi.advanceTimersByTimeAsync(900);
  checkRaw(a.editor, "BASEBETA", "ts");
});
