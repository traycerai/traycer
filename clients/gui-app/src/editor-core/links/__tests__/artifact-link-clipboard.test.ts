import { fireEvent } from "@testing-library/react";
import { buildComposerExtensions } from "@/components/chat/composer/editor/editor-config";
import { createComposerPickerStore } from "@/components/chat/composer/picker/composer-picker-store";
import { Editor } from "@tiptap/core";
import { expect, it, onTestFinished } from "vitest";
import { Awareness } from "y-protocols/awareness";
import * as Y from "yjs";
import { buildArtifactExtensions } from "../../extensions/build-artifact-extensions";

function page() {
  const doc = new Y.Doc();
  const awareness = new Awareness(doc);
  const editor = new Editor({
    extensions: buildArtifactExtensions({
      doc,
      fragment: doc.getXmlFragment("default"),
      awareness,
      user: { name: "Reader", color: "#123456" },
      onCommentShortcut: null,
      placeholderText: "Write",
      titlePlaceholderText: "Title",
    }),
  });
  onTestFinished(() => {
    editor.destroy();
    awareness.destroy();
    doc.destroy();
  });
  return editor;
}

function clipboard() {
  const data = new Map<string, string>();
  const clipboardData = {
    files: [],
    items: [],
    get types() {
      return [...data.keys()];
    },
    clearData: () => data.clear(),
    getData: (type: string) => data.get(type) ?? "",
    setData: (type: string, value: string) => data.set(type, value),
  };
  return {
    data: clipboardData,
    send(editor: Editor, type: "copy" | "paste" | "cut") {
      expect(fireEvent[type](editor.view.dom, { clipboardData })).toBe(false);
    },
  };
}

const paragraph =
  '<p><a href="https://a.example/">A</a> · <a href="../b">B</a> · <a href="#c">C</a></p>';

const addresses = ["https://a.example/", "../b", "#c"];

function links(editor: Editor) {
  const urls: string[] = [];
  editor.state.doc.descendants((node) => {
    for (const mark of node.marks) {
      if (mark.type.name === "link" && typeof mark.attrs.href === "string")
        urls.push(mark.attrs.href);
    }
  });
  return urls;
}

it("copies a paragraph to another page without touching the live links", () => {
  const source = page();
  const target = page();
  const clip = clipboard();
  source.commands.setContent(paragraph);
  source.commands.selectAll();
  source.setEditable(false);
  const observer = new MutationObserver(() => undefined);
  observer.observe(source.view.dom, {
    attributes: true,
    childList: true,
    subtree: true,
  });
  clip.send(source, "copy");
  const mutations = observer.takeRecords();
  observer.disconnect();
  expect(mutations).toEqual([]);
  clip.send(target, "paste");
  expect(links(target)).toEqual(addresses);
  expect(target.getJSON()).toEqual(source.getJSON());
});

it("pastes a second copy in the same page", () => {
  const editor = page();
  const clip = clipboard();
  editor.commands.setContent(paragraph);
  editor.commands.selectAll();
  clip.send(editor, "copy");
  editor.commands.setTextSelection(editor.state.doc.content.size - 1);
  clip.send(editor, "paste");
  expect(links(editor)).toEqual([...addresses, ...addresses]);
});

it("cuts and pastes a linked selection", () => {
  const editor = page();
  const clip = clipboard();
  editor.commands.setContent(paragraph);
  const original = editor.getJSON();
  editor.commands.setTextSelection({ from: 1, to: 6 });
  clip.send(editor, "cut");
  expect(links(editor)).toEqual(["#c"]);
  clip.send(editor, "paste");
  expect(editor.getJSON()).toEqual(original);
});

it("copies ordinary HTML links into chat without bringing in comment anchors", () => {
  const editor = page();
  const chat = new Editor({
    extensions: buildComposerExtensions({
      pickerStore: createComposerPickerStore(),
      getPlaceholder: () => "",
      onSubmit: { current: () => undefined },
      slashProviderId: null,
      getHasPastedImageBytes: () => null,
      getIngestPastedComposerImages: () => null,
    }),
  });
  onTestFinished(() => chat.destroy());
  const clip = clipboard();
  editor.commands.setContent(
    '<p><span data-thread-id="thread"><a href="https://a.example/">A</a> · <a href="../b">B</a></span></p>',
  );
  editor.commands.selectAll();
  expect(editor.isActive("threadAnchor")).toBe(true);
  clip.send(editor, "copy");
  clip.send(chat, "paste");
  expect(links(chat)).toEqual(["https://a.example/", "../b"]);
  expect(chat.getText()).toBe("A · B");
  expect(JSON.stringify(chat.getJSON())).not.toContain("threadAnchor");
  expect(clip.data.getData("text/plain")).toBe(
    "[A](https://a.example/) · [B](../b)",
  );
});

it("keeps plain-text paste literal", () => {
  const editor = page();
  const clip = clipboard();
  clip.data.setData("text/plain", "[B](../b)");
  clip.send(editor, "paste");
  expect(editor.getText()).toBe("[B](../b)");
  expect(links(editor)).toEqual([]);
});

it("writes portable hrefs without exporting refused destinations", () => {
  const editor = page();
  const clip = clipboard();
  editor.commands.setContent({
    type: "doc",
    content: [
      {
        type: "paragraph",
        content: [
          ...addresses,
          "mailto:a@example.org",
          "ftp://example.org",
          "javascript:alert(1)",
          "java\tscript:alert(1)",
          "",
        ].map((href, i) => ({
          type: "text",
          text: String(i),
          marks: [{ type: "link", attrs: { href } }],
        })),
      },
    ],
  });
  editor.commands.selectAll();
  clip.send(editor, "copy");
  const html = new DOMParser().parseFromString(
    clip.data.getData("text/html"),
    "text/html",
  );
  expect(
    Array.from(html.querySelectorAll("a[href]"), (a) => a.getAttribute("href")),
  ).toEqual([...addresses, "mailto:a@example.org"]);
  expect(html.body.textContent).toBe("01234567");
});

it("still checks links in foreign HTML", () => {
  const editor = page();
  const clip = clipboard();
  clip.data.setData(
    "text/html",
    '<p><a data-link-href="../fake">A</a> <a href="javascript:alert(1)">B</a> <a href="../real" data-link-href="../fake">C</a></p>',
  );
  clip.send(editor, "paste");
  expect(editor.getText()).toBe("A B C");
  expect(links(editor)).toEqual(["../real"]);
});
