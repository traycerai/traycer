import { fireEvent } from "@testing-library/react";
import { CellSelection } from "@tiptap/pm/tables";
import { toast } from "sonner";
import { expect, it, vi } from "vitest";
import { clipboard, composer, page, table } from "./artifact-clipboard-support";

const hash = "a".repeat(64);
const image = {
  type: "image",
  attrs: {
    src: `images/${hash}.png`,
    attachmentHash: hash,
    mediaType: "image/png",
    alt: 'Chart & "key"',
    title: "Sales",
    href: "../report",
    linkTitle: "Read more",
  },
};
const caption = {
  type: "paragraph",
  content: [{ type: "text", text: "Sales" }],
};
const passage = { type: "doc", content: [caption, image, caption] };

it("cuts and pastes a passage with a linked picture in place", () => {
  const editor = page("task");
  const clip = clipboard();
  editor.commands.setContent(passage);
  editor.commands.selectAll();
  clip.send(editor, "cut");
  expect(editor.isEmpty).toBe(true);
  clip.send(editor, "paste");
  expect(editor.getJSON()).toEqual(passage);
});

it("cuts and pastes a picture selected on its own", () => {
  const editor = page("task");
  const clip = clipboard();
  editor.commands.setContent(passage);
  editor.commands.setNodeSelection(editor.state.doc.child(0).nodeSize);
  clip.send(editor, "cut");
  expect(editor.getJSON().content).toEqual([caption, caption]);
  clip.send(editor, "paste");
  expect(editor.getJSON()).toEqual(passage);
});

it("leaves the chat selection intact when pasting only a page picture", () => {
  const source = page("task");
  const clip = clipboard();
  source.commands.setContent(passage);
  source.commands.setNodeSelection(source.state.doc.child(0).nodeSize);
  clip.send(source, "copy");
  const chat = composer();
  chat.commands.setContent("keep this draft");
  chat.commands.setTextSelection({ from: 6, to: 10 });
  const { doc, selection } = chat.state;
  clip.send(chat, "paste");
  expect(chat.state.doc.eq(doc)).toBe(true);
  expect(chat.state.selection.eq(selection)).toBe(true);
});

it("retains a picture inside a table cell", () => {
  const editor = page("task");
  const clip = clipboard();
  editor.commands.setContent(table([caption, image]));
  const original = editor.getJSON();
  editor.commands.selectAll();
  clip.send(editor, "cut");
  clip.send(editor, "paste");
  expect(editor.getJSON()).toEqual(original);
});

it("copies a viewer's picture without touching the page or adding an attachment to chat", () => {
  const editor = page("task");
  const clip = clipboard();
  editor.commands.setContent(passage);
  editor.commands.selectAll();
  editor.setEditable(false);
  const observer = new MutationObserver(() => undefined);
  observer.observe(editor.view.dom, {
    attributes: true,
    childList: true,
    subtree: true,
  });
  clip.send(editor, "copy");
  const mutations = observer.takeRecords();
  observer.disconnect();
  expect(mutations).toEqual([]);
  const html = new DOMParser().parseFromString(
    clip.data.getData("text/html"),
    "text/html",
  );
  const img = html.querySelector("img");
  expect(img?.getAttribute("src")).toBe(image.attrs.src);
  expect(img?.getAttribute("alt")).toBe(image.attrs.alt);
  const target = page("task");
  clip.send(target, "paste");
  expect(target.getJSON()).toEqual(passage);
  const chat = composer();
  clip.send(chat, "paste");
  expect(chat.getText()).toContain("Sales");
  expect(JSON.stringify(chat.getJSON())).not.toContain(hash);
});

it("admits the copied picture alongside foreign and malformed images only through the clipboard", () => {
  const source = page("task");
  const target = page("task");
  const clip = clipboard();
  const plain = {
    type: "image",
    attrs: {
      ...image.attrs,
      src: "x.png",
      attachmentHash: null,
      mediaType: null,
    },
  };
  source.commands.setContent({ type: "doc", content: [caption, plain] });
  source.commands.selectAll();
  clip.send(source, "copy");
  const html = new DOMParser().parseFromString(
    clip.data.getData("text/html"),
    "text/html",
  );
  const img = html.querySelector("img");
  if (!img) throw new Error("Missing image");
  const fake = html.createElement("img");
  const encoded = img.getAttribute("data-traycer-image");
  if (!encoded) throw new Error("Missing picture attributes");
  fake.setAttribute(
    "data-traycer-image",
    encoded.replace('"href":"../report"', '"href":5'),
  );
  html.body.append(fake);
  clip.data.setData(
    "text/html",
    html.body.innerHTML + '<img src="https://example.org/other.png">',
  );
  target.commands.setContent(clip.data.getData("text/html"));
  expect(target.getJSON().content.some((node) => node.type === "image")).toBe(
    false,
  );
  target.commands.selectAll();
  clip.send(target, "paste");
  expect(
    target.getJSON().content.filter((node) => node.type === "image"),
  ).toEqual([plain]);
});

it("lets either page undo its own part of a cut and paste with two copies of the same picture", () => {
  const source = page("task");
  const target = page("task");
  const clip = clipboard();
  const original = { type: "doc", content: [caption, image, image, caption] };
  source.chain().setContent(original).setMeta("addToHistory", false).run();
  source.commands.selectAll();
  clip.send(source, "cut");
  const before = target.getJSON();
  clip.send(target, "paste");
  expect(target.getJSON()).toEqual(original);
  source.commands.undo();
  expect(source.getJSON()).toEqual(original);
  target.commands.undo();
  expect(target.getJSON()).toEqual(before);
});

it("pastes the picture and text of a selected cell over another selected cell", () => {
  const source = page("task");
  const target = page("task");
  const clip = clipboard();
  source.commands.setContent(table([caption, image]));
  target.commands.setContent(table([{ type: "paragraph" }]));
  for (const editor of [source, target]) {
    editor.view.dispatch(
      editor.state.tr.setSelection(CellSelection.create(editor.state.doc, 2)),
    );
  }
  clip.send(source, "copy");
  clip.send(target, "paste");
  expect(target.getJSON()).toEqual(source.getJSON());
});

it("tells the person once when another task receives only the text", () => {
  const source = page("task");
  const target = page("other");
  const clip = clipboard();
  source.commands.setContent({
    type: "doc",
    content: [caption, image, image, caption],
  });
  source.commands.selectAll();
  clip.send(source, "copy");
  using error = vi.spyOn(toast, "error").mockReturnValue("notice");
  clip.send(target, "paste");
  expect(target.getJSON().content).toEqual([caption, caption]);
  expect(error).toHaveBeenCalledExactlyOnceWith(
    "A picture from another task can't be pasted. Add the picture file instead.",
  );
});

it("drags a picture from one page to another in the task", () => {
  const source = page("task");
  const target = page("task");
  const dataTransfer = clipboard().data;
  source.commands.setContent(passage);
  const pos = source.state.doc.firstChild?.nodeSize;
  if (pos === undefined) throw new Error("Missing paragraph");
  source.commands.setNodeSelection(pos);
  using _start = vi
    .spyOn(source.view, "posAtCoords")
    .mockReturnValue({ pos, inside: pos });
  using _end = vi
    .spyOn(target.view, "posAtCoords")
    .mockReturnValue({ pos: 1, inside: 0 });
  fireEvent.dragStart(source.view.dom, { dataTransfer });
  try {
    fireEvent.drop(target.view.dom, { dataTransfer });
    expect(target.getJSON().content).toContainEqual(image);
  } finally {
    fireEvent.dragEnd(source.view.dom, { dataTransfer });
  }
});

it("keeps a cut picture with an unusual source and drops only the unsafe link", () => {
  const editor = page("task");
  const clip = clipboard();
  const attrs = {
    ...image.attrs,
    src: "C:\\reports\\sales chart.png",
    mediaType: "image/avif",
    href: "javascript:alert(1)",
  };
  editor.commands.setContent({
    type: "doc",
    content: [caption, { type: "image", attrs }, caption],
  });
  editor.commands.selectAll();
  clip.send(editor, "cut");
  clip.send(editor, "paste");
  expect(editor.getJSON().content[1]).toEqual({
    type: "image",
    attrs: { ...attrs, href: null },
  });
});

it("pastes an address and a picture together over a selection", () => {
  const source = page("task");
  const target = page("task");
  const clip = clipboard();
  const url = "https://example.org/";
  source.commands.setContent({
    type: "doc",
    content: [
      { type: "paragraph", content: [{ type: "text", text: url }] },
      image,
    ],
  });
  source.commands.selectAll();
  clip.send(source, "copy");
  target.commands.setContent({ type: "doc", content: [caption] });
  target.commands.selectAll();
  clip.send(target, "paste");
  expect(target.state.doc.textContent).toBe(url);
  expect(target.getJSON().content).toContainEqual(image);
});

it("keeps file links and empty links and normalizes an empty picture hash", () => {
  const editor = page("task");
  const clip = clipboard();
  const pictures = ["file:///tmp/foo", "C:\\reports\\a.pdf", ""].map(
    (href) => ({
      type: "image",
      attrs: { ...image.attrs, href, attachmentHash: "" },
    }),
  );
  editor.commands.setContent({
    type: "doc",
    content: [caption, ...pictures, caption],
  });
  editor.commands.selectAll();
  clip.send(editor, "cut");
  clip.send(editor, "paste");
  expect(editor.getJSON().content.slice(1, -1)).toEqual(
    pictures.map(({ attrs }) => ({
      type: "image",
      attrs: { ...attrs, attachmentHash: null },
    })),
  );
});
