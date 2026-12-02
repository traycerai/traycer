import { afterEach, describe, expect, it, vi } from "vitest";
import { Editor } from "@tiptap/core";
import { TextSelection } from "@tiptap/pm/state";
import * as Y from "yjs";
import { Awareness } from "y-protocols/awareness";
import type { JsonContent } from "@traycer/protocol/common/registry";
import {
  ContextType,
  jsonContentToArtifactMarkdown,
} from "@traycer/protocol/common/json-content-serializer";

import { buildArtifactExtensions, deriveCollabUser } from "@/editor-core";
import { serializeArtifactMarkdown } from "@/lib/artifacts/artifact-export";

type MentionAttrs = Readonly<Record<string, string>>;

const EXECUTION: MentionAttrs = {
  contextType: ContextType.Execution,
  id: "X1",
  epicId: "E1",
  label: "E1/X1",
};
const WORKFLOW: MentionAttrs = {
  contextType: ContextType.WorkflowCommand,
  id: "wf/cmd",
  label: "wf/cmd",
};
const EPIC: MentionAttrs = {
  contextType: ContextType.Epic,
  id: "E1",
  epicId: "E1",
  label: "E1",
};

const HOST_CLIENT_ID = 7;
const EDITOR_CLIENT_ID = 8;

/** The reference as the host writes it back to the file. */
function referenceText(attrs: MentionAttrs): string {
  const content: JsonContent = {
    type: "doc",
    content: [
      {
        type: "paragraph",
        content: [
          { type: "text", text: "sees " },
          { type: "mention", attrs: { ...attrs } },
          { type: "text", text: " here" },
        ],
      },
    ],
  };
  return jsonContentToArtifactMarkdown(content, {
    mentionFormat: "llm",
    platform: "POSIX",
  }).trim();
}

function paragraphWithReference(attrs: MentionAttrs): Y.XmlElement {
  const paragraph = new Y.XmlElement("paragraph");
  const mention = new Y.XmlElement("mention");
  for (const [name, value] of Object.entries(attrs)) {
    mention.setAttribute(name, value);
  }
  paragraph.insert(0, [
    new Y.XmlText("sees "),
    mention,
    new Y.XmlText(" here"),
  ]);
  return paragraph;
}

/** A document whose body the host wrote, as a different client than the editor. */
function seededDoc(attrs: MentionAttrs): Y.Doc {
  const doc = new Y.Doc();
  doc.clientID = HOST_CLIENT_ID;
  doc.getXmlFragment("default").insert(0, [paragraphWithReference(attrs)]);
  doc.clientID = EDITOR_CLIENT_ID;
  return doc;
}

function findMention(parent: Y.XmlFragment): Y.XmlElement | null {
  for (const child of parent.toArray()) {
    if (!(child instanceof Y.XmlElement)) continue;
    if (child.nodeName === "mention") return child;
    const nested = findMention(child);
    if (nested !== null) return nested;
  }
  return null;
}

function mentionsIn(parent: Y.XmlFragment): Y.XmlElement[] {
  return parent.toArray().flatMap((child) => {
    if (!(child instanceof Y.XmlElement)) return [];
    return child.nodeName === "mention" ? [child] : mentionsIn(child);
  });
}

/** The paragraph's children with adjacent text merged; the element is `[ref]`. */
function paragraphShape(paragraph: Y.XmlElement): string[] {
  const shape: string[] = [];
  let previousWasText = false;
  for (const child of paragraph.toArray()) {
    if (child instanceof Y.XmlText) {
      const text = child.toJSON();
      if (previousWasText) shape[shape.length - 1] += text;
      else shape.push(text);
      previousWasText = true;
    } else {
      shape.push("[ref]");
      previousWasText = false;
    }
  }
  return shape;
}

function expectHolds(mention: Y.XmlElement | null, attrs: MentionAttrs): void {
  expect(mention).not.toBeNull();
  expect(mention?._item?.deleted).toBe(false);
  expect(mention?.getAttributes()).toEqual(attrs);
}

interface Mounted {
  readonly editor: Editor;
  readonly doc: Y.Doc;
  readonly fragment: Y.XmlFragment;
  readonly paragraph: Y.XmlElement;
  readonly mention: Y.XmlElement;
}

const editors: Editor[] = [];

afterEach(() => {
  vi.unstubAllGlobals();
  for (const editor of editors.splice(0)) editor.destroy();
});

async function mount(doc: Y.Doc): Promise<Mounted> {
  const fragment = doc.getXmlFragment("default");
  const paragraph = fragment.get(0);
  const mention = findMention(fragment);
  if (!(paragraph instanceof Y.XmlElement) || mention === null) {
    throw new Error("fixture holds no reference element");
  }
  const editor = new Editor({
    extensions: buildArtifactExtensions({
      doc,
      fragment,
      awareness: new Awareness(doc),
      user: deriveCollabUser({ userName: "T", email: "t@x.io" }),
      onCommentShortcut: null,
      placeholderText: "Start writing…",
      titlePlaceholderText: "Untitled",
    }),
  });
  editors.push(editor);
  await vi.waitFor(() => expect(editor.getText()).toContain("sees"));
  return { editor, doc, fragment, paragraph, mention };
}

function mentionPos(editor: Editor): number {
  const positions: number[] = [];
  editor.state.doc.descendants((node, pos) => {
    if (node.type.name === "mention") positions.push(pos);
  });
  if (positions.length === 0) {
    throw new Error("the editor document holds no mention");
  }
  return positions[0];
}

function paragraphText(editor: Editor): string | null {
  return editor.view.dom.querySelector("p")?.textContent ?? null;
}

const KINDS: ReadonlyArray<readonly [string, MentionAttrs]> = [
  ["execution", EXECUTION],
  ["workflow command", WORKFLOW],
  ["epic", EPIC],
];

describe("a reference element in the shared document body", () => {
  describe.each(KINDS)("%s", (_name, attrs) => {
    it("mounts without a write and shows the reference as text", async () => {
      const doc = seededDoc(attrs);
      const before = Y.encodeStateAsUpdateV2(doc);
      const updates: Uint8Array[] = [];
      doc.on("update", (update: Uint8Array) => updates.push(update));

      const { editor } = await mount(doc);

      expect(updates).toEqual([]);
      expect(Y.encodeStateAsUpdateV2(doc)).toEqual(before);
      expect(paragraphText(editor)).toBe(referenceText(attrs));
    });

    it("exports as Markdown and leaves the element in the body", () => {
      const doc = seededDoc(attrs);
      const fragment = doc.getXmlFragment("default");

      expect(serializeArtifactMarkdown(fragment).trim()).toBe(
        referenceText(attrs),
      );
      expectHolds(findMention(fragment), attrs);
    });

    it("copies as the same Markdown", async () => {
      const { editor } = await mount(seededDoc(attrs));
      editor.commands.selectAll();
      const slice = editor.state.selection.content();

      const copied = editor.view.someProp("clipboardTextSerializer", (f) =>
        f(slice, editor.view),
      );

      expect(copied?.trim()).toBe(referenceText(attrs));
    });
  });

  it("survives a remote paragraph arriving from the host", async () => {
    const hostDoc = new Y.Doc();
    const doc = seededDoc(EXECUTION);
    Y.applyUpdate(hostDoc, Y.encodeStateAsUpdate(doc), "editor");
    hostDoc.on("update", (update: Uint8Array, origin: unknown) => {
      if (origin !== "editor") Y.applyUpdate(doc, update, "host");
    });
    doc.on("update", (update: Uint8Array, origin: unknown) => {
      if (origin !== "host") Y.applyUpdate(hostDoc, update, "editor");
    });
    const { editor, mention } = await mount(doc);

    const appended = new Y.XmlElement("paragraph");
    appended.insert(0, [new Y.XmlText("from the host")]);
    hostDoc.transact(() => {
      hostDoc.getXmlFragment("default").insert(1, [appended]);
    }, "host-edit");
    await vi.waitFor(() => expect(editor.getText()).toContain("from the host"));

    expectHolds(mention, EXECUTION);
    expect(findMention(doc.getXmlFragment("default"))).toBe(mention);
    expectHolds(findMention(hostDoc.getXmlFragment("default")), EXECUTION);
    expect(paragraphText(editor)).toBe(referenceText(EXECUTION));
  });

  it("keeps text typed on either side of it on that side", async () => {
    const { editor, paragraph, mention } = await mount(seededDoc(EXECUTION));

    const before = mentionPos(editor);
    editor.chain().setTextSelection(before).insertContent("X").run();
    const after = mentionPos(editor) + 1;
    editor.chain().setTextSelection(after).insertContent("Y").run();

    expect(paragraphShape(paragraph)).toEqual(["sees X", "[ref]", "Y here"]);
    expectHolds(mention, EXECUTION);
  });

  // jsdom performs no native editing, so a caret-after Backspace (the browser
  // deletes the atom itself) cannot run here; the selected atom is what the
  // key handler sees once the caret has stepped onto it.
  it("is removed whole by one Backspace once selected", async () => {
    const { editor, paragraph, mention } = await mount(seededDoc(EXECUTION));
    editor.commands.setNodeSelection(mentionPos(editor));

    editor.commands.keyboardShortcut("Backspace");

    expect(paragraphShape(paragraph)).toEqual(["sees  here"]);
    expect(mention._item?.deleted).toBe(true);
  });

  it("is crossed by one ArrowLeft from after it", async () => {
    const { editor } = await mount(seededDoc(EXECUTION));
    const before = mentionPos(editor);
    editor.commands.setTextSelection(before + 1);

    const arrowLeft = new KeyboardEvent("keydown", {
      key: "ArrowLeft",
      bubbles: true,
      cancelable: true,
    });
    // ProseMirror's arrow handling reads the key code, which the event's init
    // dictionary no longer takes.
    Object.defineProperty(arrowLeft, "keyCode", { value: 37 });
    editor.view.dom.dispatchEvent(arrowLeft);

    expect(editor.state.selection.from).toBe(before);
  });

  describe("undo", () => {
    it("keeps it when the typing beside it is undone", async () => {
      const { editor, paragraph } = await mount(seededDoc(EXECUTION));
      editor
        .chain()
        .setTextSelection(mentionPos(editor))
        .insertContent("X")
        .run();

      expect(editor.commands.undo()).toBe(true);

      expect(paragraphShape(paragraph)).toEqual(["sees ", "[ref]", " here"]);
      expectHolds(findMention(paragraph), EXECUTION);
    });

    it("brings it back when its deletion is undone", async () => {
      const { editor, paragraph } = await mount(seededDoc(EXECUTION));
      editor.commands.setNodeSelection(mentionPos(editor));
      editor.commands.keyboardShortcut("Backspace");

      expect(editor.commands.undo()).toBe(true);

      expect(paragraphShape(paragraph)).toEqual(["sees ", "[ref]", " here"]);
      expectHolds(findMention(paragraph), EXECUTION);
    });
  });

  it("pastes a copy of it next to the original", async () => {
    const { editor, fragment, mention } = await mount(seededDoc(EXECUTION));
    editor.commands.selectAll();
    const { dom } = editor.view.serializeForClipboard(
      editor.state.selection.content(),
    );
    const html = dom.innerHTML;
    // jsdom has no ClipboardEvent, which `pasteHTML` constructs.
    vi.stubGlobal("ClipboardEvent", class extends Event {});
    editor.view.dispatch(
      editor.state.tr.setSelection(TextSelection.atEnd(editor.state.doc)),
    );

    editor.view.pasteHTML(html);

    await vi.waitFor(() => expect(mentionsIn(fragment)).toHaveLength(2));
    const [original, pasted] = mentionsIn(fragment);
    expect(original).toBe(mention);
    expectHolds(original, EXECUTION);
    expectHolds(pasted, EXECUTION);
  });
});
