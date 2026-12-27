import { act, render } from "@testing-library/react";
import type { Editor } from "@tiptap/core";
import { DOMParser } from "@tiptap/pm/model";
import { EditorContent } from "@tiptap/react";
import { useLayoutEffect } from "react";
import { expect, it, onTestFinished, vi } from "vitest";
import { Awareness } from "y-protocols/awareness";
import * as Y from "yjs";
import { useCollabTileEditor } from "@/components/epic-canvas/renderers/use-collab-tile-editor";
import { hostReader } from "../../__tests__/artifact-ingest-readers";
import { artifactDocumentBundle } from "../../artifact-document-bundle";
import { flushEditorDOM } from "../../flush-editor-dom";
import { readArtifactDocument } from "../../read-artifact-document";
import { ArtifactLinkPopover } from "../artifact-link-popover";

function openPage(markdown: string, writable: boolean) {
  const fragment = hostReader.fragment(markdown);
  const doc = fragment.doc;
  if (doc === null) throw new Error("Expected an attached body");
  const awareness = new Awareness(doc);
  const binding = { doc, fragment, awareness };
  const read = (): unknown =>
    readArtifactDocument(fragment, artifactDocumentBundle.schema, {
      trackNode: undefined,
      omitElements: new Set(),
    }).toJSON();
  const before = read();
  const bytes = Y.encodeStateAsUpdate(doc);
  const update = vi.fn();
  doc.on("update", update);
  const current: { editor: Editor | null } = { editor: null };

  function Page({ editable }: { editable: boolean }) {
    const editor = useCollabTileEditor({
      ...binding,
      editable,
      user: { name: "Reader", color: "#123456" },
      onCommentShortcut: null,
      anchorScope: null,
      placeholderText: "Write",
      titlePlaceholderText: "Title",
    });
    useLayoutEffect(() => {
      current.editor = editor;
    }, [editor]);
    if (editor === null) return null;
    return (
      <>
        <EditorContent editor={editor} />
        <ArtifactLinkPopover
          editor={editor}
          editable={editable}
          scrollContainer={null}
          openLink={() => undefined}
          onOpenChange={() => undefined}
        />
      </>
    );
  }

  const page = render(<Page editable={writable} />);
  onTestFinished(() => {
    page.unmount();
    current.editor?.destroy();
    awareness.destroy();
    doc.destroy();
  });
  const editor = current.editor;
  if (editor === null) throw new Error("Expected a mounted editor");
  const root = editor.view.dom;
  const parser =
    editor.view.someProp("domParser") ?? DOMParser.fromSchema(editor.schema);
  const flush = () =>
    act(() => {
      expect(flushEditorDOM(editor.view)).toBe(true);
    });
  return {
    root,
    parser,
    editor,
    read,
    flush,
    grantWrite() {
      const parse = vi.spyOn(parser, "parse");
      onTestFinished(() => {
        parse.mockRestore();
      });
      page.rerender(<Page editable />);
      expect(current.editor).toBe(editor);
      expect(editor.isEditable).toBe(true);
      flush();
      expect(editor.getJSON()).toEqual(before);
      expect(Y.encodeStateAsUpdate(doc)).toEqual(bytes);
      expect(update).not.toHaveBeenCalled();
      expect(parse).not.toHaveBeenCalled();
    },
  };
}

const web = "[A](https://a.example/)";
const relative = "[B](../b)";
const hash = "[C](#c)";
const pair = `${web} · ${relative}`;
const triple = `${pair} · ${hash}`;

it.each([
  [web, 1],
  [triple, 3],
  ["[Pier](https://example.org/a) · [Boat](https://example.org/b)", 2],
  ["[A](https://a.example/) and [B](https://b.example/)", 2],
  ["[Left](#same) · [Right](#same)", 2],
  ["[A](../same) · [B](../same) · [C](../same)", 3],
  [`${web} **bold** and \`code\` ${relative}`, 2],
  [`Choices\n\n- ${pair}\n\nEnd`, 2],
  [`| Links |\n| --- |\n| ${pair} |\n\nEnd`, 2],
  [`## ${pair}\n\nEnd`, 2],
  [`> ${pair}\n\nEnd`, 2],
  ...[" ", ",", "/", ""].map((gap) => [`${web}${gap}${relative}`, 2] as const),
] as const)(
  "opens %s without changing the body or sending an edit",
  (markdown, count) => {
    // The first mounted view is a reader until the store grants its writer.
    const page = openPage(markdown, false);
    const anchors = page.root.querySelectorAll("a");
    expect(anchors).toHaveLength(count);
    for (const anchor of anchors) {
      expect(anchor.tabIndex).toBe(0);
      const href = anchor.dataset.linkHref;
      expect(anchor.getAttribute("href")).toBe(
        href?.startsWith("#") ? href : null,
      );
    }
    page.grantWrite();
    expect(page.root.querySelectorAll("a[href], a[tabindex]")).toHaveLength(0);
  },
);

it("preserves link boundaries through single and batched DOM edits", () => {
  const page = openPage("[Pier](https://a.example/) and [Boat](../b)", true);
  const [first, second] = page.root.querySelectorAll("a");
  const gap = first.nextSibling;
  const label = second.firstChild;
  if (!(gap instanceof Text) || !(label instanceof Text))
    throw new Error("Missing link text");
  gap.insertData(2, "x");
  page.flush();
  label.insertData(2, "y");
  page.flush();
  const expected = (markdown: string): unknown =>
    page.editor.schema.nodeFromJSON(hostReader.parse(markdown)).toJSON();
  expect(page.read()).toEqual(
    expected("[Pier](https://a.example/) axnd [Boyat](../b)"),
  );

  // Several changed text nodes can reach the observer together.
  first.textContent = "Pier1";
  second.textContent = "Boat2";
  page.flush();
  expect(page.read()).toEqual(
    expected("[Pier1](https://a.example/) axnd [Boat2](../b)"),
  );
});

it("uses the normal link parser for HTML outside the editor", () => {
  const page = openPage("Text", true);
  const html = document.createElement("div");
  html.className = "ProseMirror";
  html.innerHTML =
    '<a data-link-href="https://fake.example/">Plain</a> <a href="https://real.example/" data-link-href="../other">Link</a>';
  const parsed = page.parser.parse(html);
  expect(parsed.toJSON()).toEqual(
    page.editor.schema
      .nodeFromJSON(hostReader.parse("Plain [Link](https://real.example/)"))
      .toJSON(),
  );
});

it("rejects a foreign href-less anchor inserted into the editable DOM", () => {
  const page = openPage("Start", true);
  const paragraph = page.root.querySelector("p");
  if (!paragraph) throw new Error("Missing paragraph");
  const foreign = document.createElement("a");
  foreign.dataset.linkHref = "refused:example";
  foreign.textContent = "incoming";
  paragraph.append(" ", foreign, " end");
  page.flush();
  expect(page.read()).toEqual(
    page.editor.schema
      .nodeFromJSON(hostReader.parse("Start incoming end"))
      .toJSON(),
  );
});

it("reads the original mark attributes across a detached pane's pending DOM edits", () => {
  const page = openPage("[First](../a) and [Second](../b)", true);
  act(() => {
    page.editor.view.dispatch(
      page.editor.state.tr.addMark(
        1,
        6,
        page.editor.schema.mark("link", { href: "../a", title: "001" }),
      ),
    );
  });
  const [first, second] = page.root.querySelectorAll("a");
  const parent = page.root.parentElement;
  if (!parent) throw new Error("Missing editor container");
  const before = page.read();
  page.root.remove();
  try {
    first.className = "changed";
    second.dataset.linkHref = "refused:example";
    second.title = "changed";
    page.flush();
    expect(page.read()).toEqual(before);
  } finally {
    parent.append(page.root);
  }
});
