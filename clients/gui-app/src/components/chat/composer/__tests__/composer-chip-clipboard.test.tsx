import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { Editor } from "@tiptap/core";
import type { JsonContent } from "@traycer/protocol/common/registry";

import { ComposerContentRenderer } from "@/components/chat/composer/content-renderer/composer-content-renderer";
import { imageAttachmentLabelsForDoc } from "@/components/chat/composer/editor/extensions/image-attachment-extension";
import { composerDocumentJson } from "@/components/chat/composer/editor/extensions/dropped-path-extension";
import { buildComposerExtensions } from "@/components/chat/composer/editor/editor-config";
import { createComposerPickerStore } from "@/components/chat/composer/picker/composer-picker-store";
import type { ComposerPickerStore } from "@/components/chat/composer/picker/composer-picker-store";
import { TooltipProvider } from "@/components/ui/tooltip";
import { composerClipboardTextSerializer } from "@/lib/composer/composer-clipboard";
import { mentionAttrsFromAttachment } from "@/lib/composer/tiptap-json-content";
import { chatMention } from "./chat-mention-fixture";
import {
  droppedPathDocument,
  DROPPED_PATH_RECORD,
} from "./dropped-path-test-support";

const TINY_PNG =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
const FILE_HASH = "ab".repeat(32);
const OWN_CHAT_ID = "release-thread-one";
const OTHER_CHAT_ID = "build-runner";
const COMPOSER_CLIPBOARD_MIME = "application/x-traycer-composer+json";

const editors: Editor[] = [];

afterEach(() => {
  cleanup();
  editors.splice(0).forEach((editor) => editor.destroy());
});

describe("sent chip clipboard twins", () => {
  it("pastes a whole dropped path with its facts and drops them for a partial path", () => {
    const source = makeEditor(createComposerPickerStore());
    source.commands.setContent(
      droppedPathDocument(DROPPED_PATH_RECORD, "data/orders.csv"),
    );
    source.commands.setTextSelection({ from: 1, to: 16 });
    const wholeHtml = source.view.serializeForClipboard(
      source.state.selection.content(),
    ).dom.innerHTML;
    const wholePaste = makeEditor(createComposerPickerStore());
    fireEvent.paste(wholePaste.view.dom, {
      clipboardData: clipboardData({ "text/html": wholeHtml }),
    });
    expect(wholePaste.getJSON().content[0].content?.[0]?.marks).toEqual([
      {
        type: "code",
        attrs: {
          droppedPath: {
            hostId: "H1",
            hostName: "Ava's Mac",
            path: "/Users/ava/work/app/data/orders.csv",
            text: "data/orders.csv",
          },
        },
      },
    ]);

    const partialPaste = makeEditor(createComposerPickerStore());
    source.commands.setTextSelection({ from: 1, to: 5 });
    const partialHtml = source.view.serializeForClipboard(
      source.state.selection.content(),
    ).dom.innerHTML;
    fireEvent.paste(partialPaste.view.dom, {
      clipboardData: clipboardData({
        "text/html": partialHtml,
      }),
    });
    expect(
      composerDocumentJson(partialPaste).content?.[0]?.content?.[0]?.marks,
    ).toEqual([{ type: "code" }]);
  });

  it("carries each chip's clipboard text and the attributes a prompt box parses", () => {
    const { container } = renderMessage(TWIN_MESSAGE);

    const mention = twin(container, "data-composer-mention");
    expect(mention.textContent).toBe("@src/app.tsx");
    expect(mention.getAttribute("data-path")).toBe("src/app.tsx");
    expect(mention.getAttribute("aria-hidden")).not.toBeNull();

    const slash = twin(container, "data-composer-slash-command");
    expect(slash.textContent).toBe("/traycer-implement");
    expect(slash.getAttribute("data-trigger")).toBe("$");
    expect(visibleChipText(container, "slash-command")).toBe(
      "$traycer-implement",
    );

    const image = twin(container, "data-composer-image-attachment");
    expect(image.textContent).toBe("Image#1");
    expect(image.getAttribute("data-id")).toBe("img-1");
    expect(image.getAttribute("data-b64content")).toBe(TINY_PNG);

    const file = twin(container, "data-composer-file-attachment");
    expect(file.textContent).toBe("notes.pdf");
    expect(file.getAttribute("data-filename")).toBe("notes.pdf");
    const fileChip = container.querySelector(
      '[data-composer-chip="file-attachment"]',
    );
    expect(fileChip?.textContent).toContain("47.1 KiB");
  });

  it("pastes twin HTML as real chips, keeping bold, a list, and code", () => {
    const { container } = renderMessage(TWIN_MESSAGE);
    // A command chip is only kept at the start of the prompt, which is where
    // a sent message's command sits.
    const html = [
      "<p>",
      twin(container, "data-composer-slash-command").outerHTML,
      " <strong>Bold</strong> ",
      twin(container, "data-composer-mention").outerHTML,
      " ",
      twin(container, "data-composer-image-attachment").outerHTML,
      " <code>snippet</code></p>",
      "<ul><li><p>item ",
      twin(container, "data-composer-file-attachment").outerHTML,
      "</p></li></ul>",
    ].join("");
    const editor = makeEditor(createComposerPickerStore());

    fireEvent.paste(editor.view.dom, {
      clipboardData: {
        files: [],
        items: [],
        types: ["text/html", "text/plain"],
        getData: (type: string) => {
          if (type === "text/html") return html;
          if (type === "text/plain") return "Bold";
          return "";
        },
      },
    });

    const doc = editor.getJSON();
    expect(attrsOf(doc, "mention").path).toBe("src/app.tsx");
    expect(attrsOf(doc, "imageAttachment")).toMatchObject({
      id: "img-1",
      b64content: TINY_PNG,
    });
    expect(attrsOf(doc, "fileAttachment").fileName).toBe("notes.pdf");
    expect(attrsOf(doc, "slashCommand").commandName).toBe("traycer-implement");
    expect(markedText(doc, "bold")).toContain("Bold");
    expect(markedText(doc, "code")).toContain("snippet");
    expect(textsOf(doc, "listItem")).toEqual(["item notes.pdf"]);
  });

  it("pastes a self chat chip as marked text from composer JSON and keeps other mentions", () => {
    const store = makePickerStoreWithOwnChat(OWN_CHAT_ID);
    const editor = makeEditor(store);
    fireEvent.paste(editor.view.dom, {
      clipboardData: clipboardData({
        [COMPOSER_CLIPBOARD_MIME]: composerClipboardPayload(CHAT_MENTIONS),
        "text/plain": "start @Release helper between @Build runner end",
      }),
    });

    expect(inlineSummary(editor.getJSON())).toEqual([
      { type: "text", text: "start ", marks: [] },
      { type: "text", text: "Release helper", marks: ["bold"] },
      { type: "text", text: " between ", marks: [] },
      {
        type: "mention",
        chatId: OTHER_CHAT_ID,
        label: "Build runner",
      },
      { type: "text", text: " end", marks: [] },
    ]);
  });

  it("pastes a self chat chip as marked text from the editor's HTML", () => {
    const source = makeEditor(createComposerPickerStore());
    source.commands.setContent(CHAT_MENTIONS);
    const html = source.getHTML();
    const editor = makeEditor(makePickerStoreWithOwnChat(OWN_CHAT_ID));
    fireEvent.paste(editor.view.dom, {
      clipboardData: clipboardData({
        "text/html": html,
        "text/plain": "start @Release helper between @Build runner end",
      }),
    });

    expect(inlineSummary(editor.getJSON())).toEqual([
      { type: "text", text: "start ", marks: [] },
      { type: "text", text: "Release helper", marks: ["bold"] },
      { type: "text", text: " between ", marks: [] },
      {
        type: "mention",
        chatId: OTHER_CHAT_ID,
        label: "Build runner",
      },
      { type: "text", text: " end", marks: [] },
    ]);
  });

  it("keeps both chat chips when there is no current chat", () => {
    const editor = makeEditor(createComposerPickerStore());
    fireEvent.paste(editor.view.dom, {
      clipboardData: clipboardData({
        [COMPOSER_CLIPBOARD_MIME]: composerClipboardPayload(CHAT_MENTIONS),
        "text/plain": "start @Release helper between @Build runner end",
      }),
    });

    expect(inlineSummary(editor.getJSON())).toEqual([
      { type: "text", text: "start ", marks: [] },
      {
        type: "mention",
        chatId: OWN_CHAT_ID,
        label: "Release helper",
      },
      { type: "text", text: " between ", marks: [] },
      {
        type: "mention",
        chatId: OTHER_CHAT_ID,
        label: "Build runner",
      },
      { type: "text", text: " end", marks: [] },
    ]);
  });

  it("converts a legacy chat chip identified only by id to its name", () => {
    const attrs = mentionAttrs(OWN_CHAT_ID, "Release helper");
    delete attrs.chatId;
    attrs.id = OWN_CHAT_ID;
    const content: JsonContent = {
      type: "doc",
      content: [{ type: "paragraph", content: [{ type: "mention", attrs }] }],
    };
    const editor = makeEditor(makePickerStoreWithOwnChat(OWN_CHAT_ID));

    fireEvent.paste(editor.view.dom, {
      clipboardData: clipboardData({
        [COMPOSER_CLIPBOARD_MIME]: composerClipboardPayload(content),
        "text/plain": "@Release helper",
      }),
    });

    expect(inlineSummary(editor.getJSON())).toEqual([
      { type: "text", text: "Release helper", marks: [] },
    ]);
  });

  it("converts a legacy terminal-agent chip for the current chat to its name", () => {
    const content: JsonContent = {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            {
              type: "mention",
              attrs: {
                contextType: "terminal-agent",
                epicId: "epic-1",
                id: OWN_CHAT_ID,
                terminalAgentId: OWN_CHAT_ID,
                label: "Release helper",
              },
            },
          ],
        },
      ],
    };
    const editor = makeEditor(makePickerStoreWithOwnChat(OWN_CHAT_ID));

    fireEvent.paste(editor.view.dom, {
      clipboardData: clipboardData({
        [COMPOSER_CLIPBOARD_MIME]: composerClipboardPayload(content),
        "text/plain": "@Release helper",
      }),
    });

    expect(inlineSummary(editor.getJSON())).toEqual([
      { type: "text", text: "Release helper", marks: [] },
    ]);
  });

  it("converts a self chat chip parsed from pasted Markdown to its name", () => {
    const editor = makeEditor(makePickerStoreWithOwnChat(OWN_CHAT_ID));
    fireEvent.paste(editor.view.dom, {
      clipboardData: clipboardData({
        "text/plain": `[@ contextType="chat" chatId="${OWN_CHAT_ID}" epicId="epic-1" id="${OWN_CHAT_ID}" label="Release helper"]`,
      }),
    });

    expect(inlineSummary(editor.getJSON())).toEqual([
      { type: "text", text: "Release helper", marks: [] },
    ]);
  });

  it("converts a self chat chip inserted by a drop transaction to its name", () => {
    const editor = makeEditor(makePickerStoreWithOwnChat(OWN_CHAT_ID));
    const chip = editor.schema.nodeFromJSON({
      type: "mention",
      attrs: mentionAttrs(OWN_CHAT_ID, "Release helper"),
    });

    editor.view.dispatch(
      editor.state.tr.replaceSelectionWith(chip).setMeta("uiEvent", "drop"),
    );

    expect(inlineSummary(editor.getJSON())).toEqual([
      { type: "text", text: "Release helper", marks: [] },
    ]);
  });

  it("keeps a plain at-name line as text when pasted", () => {
    const editor = makeEditor(makePickerStoreWithOwnChat(OWN_CHAT_ID));
    fireEvent.paste(editor.view.dom, {
      clipboardData: clipboardData({ "text/plain": "@Release helper" }),
    });

    expect(inlineSummary(editor.getJSON())).toEqual([
      { type: "text", text: "@Release helper", marks: [] },
    ]);
  });
});

describe("composerClipboardTextSerializer image numbers", () => {
  it("names a copied slice Image#2 when that image is the second in the document", () => {
    const editor = makeEditor(createComposerPickerStore());
    editor.commands.setContent({
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            imageNode("img-1", "first.png", null),
            { type: "text", text: " and " },
            imageNode("img-2", "second.png", null),
          ],
        },
      ],
    });
    let position = -1;
    let seen = 0;
    editor.state.doc.descendants((node, pos) => {
      if (node.type.name !== "imageAttachment") return;
      seen += 1;
      if (seen === 2) position = pos;
    });
    const image = editor.state.doc.nodeAt(position);
    if (image === null || position < 0) {
      throw new Error("second image missing");
    }
    const slice = editor.state.doc.slice(position, position + image.nodeSize);

    expect(
      composerClipboardTextSerializer(
        slice,
        imageAttachmentLabelsForDoc(editor.state.doc),
      ),
    ).toBe("Image#2");
  });
});

const TWIN_MESSAGE: JsonContent = {
  type: "doc",
  content: [
    {
      type: "paragraph",
      content: [
        {
          type: "slashCommand",
          attrs: { commandName: "traycer-implement", trigger: "$" },
        },
        { type: "text", text: " see " },
        {
          type: "mention",
          attrs: {
            contextType: "file",
            id: "src/app.tsx",
            path: "src/app.tsx",
            relPath: "src/app.tsx",
            pathKind: "file",
          },
        },
        { type: "text", text: " " },
        imageNode("img-1", "shot.png", TINY_PNG),
        { type: "text", text: " " },
        {
          type: "fileAttachment",
          attrs: {
            id: "file-1",
            hash: FILE_HASH,
            fileName: "notes.pdf",
            mediaType: "application/pdf",
            size: 48213,
          },
        },
      ],
    },
  ],
};

const CHAT_MENTIONS: JsonContent = {
  type: "doc",
  content: [
    {
      type: "paragraph",
      content: [
        { type: "text", text: "start " },
        {
          type: "mention",
          attrs: mentionAttrs("release-thread-one", "Release helper"),
          marks: [{ type: "bold" }],
        },
        { type: "text", text: " between " },
        {
          type: "mention",
          attrs: mentionAttrs("build-runner", "Build runner"),
        },
        { type: "text", text: " end" },
      ],
    },
  ],
};

function renderMessage(content: JsonContent) {
  return render(
    <TooltipProvider>
      <ComposerContentRenderer
        content={content}
        variant="message"
        className={undefined}
        testId={undefined}
      />
    </TooltipProvider>,
  );
}

function twin(container: HTMLElement, marker: string): HTMLElement {
  const element = container.querySelector(
    `[data-composer-chip-twin][${marker}]`,
  );
  if (!(element instanceof HTMLElement)) {
    throw new Error(`missing twin ${marker}`);
  }
  return element;
}

/** The chip's own label, without the twin's clipboard text concatenated on. */
function visibleChipText(container: HTMLElement, kind: string): string {
  const chip = container.querySelector(`[data-composer-chip="${kind}"]`);
  const label = chip?.querySelector(":scope > span");
  return label?.textContent ?? "";
}

function imageNode(
  id: string,
  fileName: string,
  b64content: string | null,
): JsonContent {
  return {
    type: "imageAttachment",
    attrs: {
      id,
      fileName,
      b64content,
      mimeType: "image/png",
      size: 68,
    },
  };
}

function makeEditor(pickerStore: ComposerPickerStore): Editor {
  const element = document.createElement("div");
  document.body.appendChild(element);
  const editor = new Editor({
    element,
    extensions: buildComposerExtensions({
      pickerStore,
      getPlaceholder: () => "test",
      onSubmit: { current: () => undefined },
      slashProviderId: "claude",
      getHasPastedImageBytes: () => null,
      getIngestPastedComposerImages: () => null,
    }),
    content: { type: "doc", content: [{ type: "paragraph" }] },
  });
  editors.push(editor);
  return editor;
}

function mentionAttrs(chatId: string, label: string): Record<string, unknown> {
  return mentionAttrsFromAttachment({ ...chatMention(chatId), label });
}

function makePickerStoreWithOwnChat(chatId: string): ComposerPickerStore {
  const store = createComposerPickerStore();
  store.setState((state) => ({ ...state, ["ownChatId"]: chatId }));
  return store;
}

function composerClipboardPayload(content: JsonContent): string {
  return JSON.stringify({
    schema: "traycer.composer-content",
    version: 1,
    content,
  });
}

function clipboardData(entries: Readonly<Record<string, string>>) {
  return {
    types: Object.keys(entries),
    files: [] as File[],
    items: [],
    getData: (type: string) => entries[type] ?? "",
  };
}

function inlineSummary(content: JsonContent): ReadonlyArray<
  | { readonly type: "text"; readonly text: string; readonly marks: string[] }
  | {
      readonly type: "mention";
      readonly chatId: string | undefined;
      readonly label: string | undefined;
    }
> {
  const paragraph = content.content?.[0];
  return (paragraph?.content ?? []).map((node) => {
    if (node.type === "text") {
      return {
        type: "text",
        text: node.text ?? "",
        marks: (node.marks ?? []).map((mark) => mark.type),
      };
    }
    return {
      type: "mention",
      chatId:
        typeof node.attrs?.chatId === "string" ? node.attrs.chatId : undefined,
      label:
        typeof node.attrs?.label === "string" ? node.attrs.label : undefined,
    };
  });
}

function attrsOf(node: JsonContent, type: string): Record<string, unknown> {
  const found = nodesOf(node, type);
  if (found.length === 0) throw new Error(`missing ${type}`);
  return found[0].attrs ?? {};
}

function textsOf(node: JsonContent, type: string): string[] {
  return nodesOf(node, type).map((found) => textOf(found));
}

function markedText(node: JsonContent, mark: string): string {
  const parts: string[] = [];
  walk(node, (current) => {
    if (current.type !== "text") return;
    const marks = current.marks ?? [];
    if (marks.some((item) => item.type === mark)) {
      parts.push(current.text ?? "");
    }
  });
  return parts.join("");
}

function textOf(node: JsonContent): string {
  if (node.type === "text") return node.text ?? "";
  if (node.type === "fileAttachment") {
    const name = node.attrs?.fileName;
    return typeof name === "string" ? name : "";
  }
  return (node.content ?? []).map((child) => textOf(child)).join("");
}

function nodesOf(node: JsonContent, type: string): JsonContent[] {
  const found: JsonContent[] = [];
  walk(node, (current) => {
    if (current.type === type) found.push(current);
  });
  return found;
}

function walk(node: JsonContent, visit: (node: JsonContent) => void): void {
  visit(node);
  for (const child of node.content ?? []) walk(child, visit);
}
