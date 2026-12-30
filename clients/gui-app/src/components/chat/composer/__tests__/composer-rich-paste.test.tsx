import { fireEvent } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Editor } from "@tiptap/core";
import { DOMSerializer } from "@tiptap/pm/model";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { clipboard } from "@/editor-core/links/__tests__/artifact-clipboard-support";
import { isAuthoredComposerUpdate } from "@/lib/composer/composer-authored-edit";
import type { SlashCommand } from "@/lib/composer/types";

import {
  buildComposerClipboardHtml,
  composerClipboardPlainText,
} from "@/lib/composer/composer-clipboard";
import { insertImageAttachmentsCommand } from "@/hooks/composer/use-composer-paste";

import { buildComposerExtensions } from "../editor/editor-config";
import { createComposerPickerStore } from "../picker/composer-picker-store";

const mocks = vi.hoisted(() => ({
  reportableErrorToast: vi.fn(),
}));

vi.mock("@/lib/reportable-error-toast", () => ({
  reportableErrorToast: mocks.reportableErrorToast,
}));

const editors: Editor[] = [];

const STRUCTURED_CONTENT: JsonContent = {
  type: "doc",
  content: [
    {
      type: "paragraph",
      content: [
        { type: "slashCommand", attrs: { commandName: "implement" } },
        { type: "text", text: " preserve " },
        {
          type: "mention",
          attrs: {
            contextType: "file",
            path: "src/app.tsx",
            relPath: "src/app.tsx",
            pathKind: "file",
          },
        },
      ],
    },
    {
      type: "bulletList",
      content: [
        {
          type: "listItem",
          content: [
            {
              type: "paragraph",
              content: [{ type: "text", text: "bullet one" }],
            },
          ],
        },
        {
          type: "listItem",
          content: [
            {
              type: "paragraph",
              content: [{ type: "text", text: "bullet two" }],
            },
          ],
        },
      ],
    },
  ],
};

afterEach(() => {
  editors.splice(0).forEach((editor) => editor.destroy());
  mocks.reportableErrorToast.mockClear();
  vi.useRealTimers();
});

describe("composer rich clipboard paste", () => {
  it("pastes Traycer composer clipboard HTML as structured editor content", () => {
    const editor = makeEditor(KNOWN_SLASH_NAMES);
    const html = buildComposerClipboardHtml(
      STRUCTURED_CONTENT,
      composerClipboardPlainText(STRUCTURED_CONTENT),
    );

    fireEvent.paste(editor.view.dom, {
      clipboardData: {
        files: [],
        items: [],
        types: ["text/html"],
        getData: (type: string) => (type === "text/html" ? html : ""),
      },
    });

    const bulletItems: string[] = [];
    const seen = {
      slashCommandName: "",
      mentionPath: "",
    };
    editor.state.doc.descendants((node) => {
      if (node.type.name === "slashCommand") {
        seen.slashCommandName =
          typeof node.attrs.commandName === "string"
            ? node.attrs.commandName
            : "";
      }
      if (node.type.name === "mention") {
        seen.mentionPath =
          typeof node.attrs.path === "string" ? node.attrs.path : "";
      }
      if (node.type.name === "listItem") {
        bulletItems.push(node.textContent);
      }
    });

    expect(seen).toEqual({
      slashCommandName: "implement",
      mentionPath: "src/app.tsx",
    });
    expect(bulletItems).toEqual(["bullet one", "bullet two"]);
  });

  it("normalizes legacy attachment groups from structured clipboard content", () => {
    const editor = makeEditor(KNOWN_SLASH_NAMES);
    const legacyContent: JsonContent = {
      type: "doc",
      content: [
        {
          type: "attachmentGroup",
          content: [
            {
              type: "imageAttachment",
              attrs: {
                id: "img-1",
                fileName: "shot.png",
                b64content: "abc",
                hash: null,
                mimeType: "image/png",
                size: 3,
              },
            },
          ],
        },
        {
          type: "paragraph",
          content: [{ type: "text", text: "describe it" }],
        },
      ],
    };
    const html = buildComposerClipboardHtml(
      legacyContent,
      composerClipboardPlainText(legacyContent),
    );

    fireEvent.paste(editor.view.dom, {
      clipboardData: {
        files: [],
        items: [],
        types: ["text/html"],
        getData: (type: string) => (type === "text/html" ? html : ""),
      },
    });

    expect(editor.getJSON()).toEqual({
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            {
              type: "imageAttachment",
              attrs: {
                id: "img-1",
                fileName: "shot.png",
                b64content: "abc",
                hash: null,
                mimeType: "image/png",
                size: 3,
                byHashEligible: null,
              },
            },
            { type: "text", text: "describe it" },
          ],
        },
      ],
    });
  });

  describe("the per-message file cap", () => {
    function fileNode(index: number): JsonContent {
      return {
        type: "fileAttachment",
        attrs: {
          id: `file-${String(index)}`,
          hash: index.toString(16).padStart(64, "0"),
          fileName: `f${String(index)}.txt`,
          mediaType: "text/plain",
          size: 1,
          uploadState: null,
        },
      };
    }

    function docOfFiles(indexes: ReadonlyArray<number>): JsonContent {
      return {
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: indexes.map((index) => fileNode(index)),
          },
        ],
      };
    }

    function fileNames(editor: Editor): string[] {
      const names: string[] = [];
      editor.state.doc.descendants((node) => {
        if (node.type.name === "fileAttachment") {
          names.push(String(node.attrs.fileName));
        }
      });
      return names;
    }

    it("keeps the pasted file that fits at 19 identities, drops the other, and names it", () => {
      const editor = makeEditor(KNOWN_SLASH_NAMES);
      editor.commands.setContent(
        docOfFiles(Array.from({ length: 19 }, (_, index) => index)),
      );

      pasteComposerContent(editor, docOfFiles([100, 101]));

      expect(fileNames(editor)).toHaveLength(20);
      expect(fileNames(editor)).toContain("f100.txt");
      expect(fileNames(editor)).not.toContain("f101.txt");
      expect(mocks.reportableErrorToast).toHaveBeenCalledTimes(1);
      expect(mocks.reportableErrorToast.mock.calls[0][0]).toBe(
        "Couldn't attach f101.txt.",
      );
    });

    it("counts the draft without the selection a paste replaces: at 20 files with one selected, a new file fits", () => {
      const editor = makeEditor(KNOWN_SLASH_NAMES);
      editor.commands.setContent(
        docOfFiles(Array.from({ length: 20 }, (_, index) => index)),
      );
      let from = -1;
      let to = -1;
      editor.state.doc.descendants((node, pos) => {
        if (from === -1 && node.type.name === "fileAttachment") {
          from = pos;
          to = pos + node.nodeSize;
        }
        return from === -1;
      });
      editor.commands.setTextSelection({ from, to });

      pasteComposerContent(editor, docOfFiles([100]));

      expect(fileNames(editor)).toHaveLength(20);
      expect(fileNames(editor)).toContain("f100.txt");
      expect(fileNames(editor)).not.toContain("f0.txt");
      expect(mocks.reportableErrorToast).not.toHaveBeenCalled();
    });

    it("keeps a pasted file the draft already holds at 20 identities", () => {
      const editor = makeEditor(KNOWN_SLASH_NAMES);
      editor.commands.setContent(
        docOfFiles(Array.from({ length: 20 }, (_, index) => index)),
      );

      pasteComposerContent(editor, docOfFiles([0, 100]));

      expect(fileNames(editor)).toHaveLength(21);
      expect(fileNames(editor)).not.toContain("f100.txt");
      expect(mocks.reportableErrorToast).toHaveBeenCalledTimes(1);
      expect(mocks.reportableErrorToast.mock.calls[0][0]).toBe(
        "Couldn't attach f100.txt.",
      );
    });
  });

  it("preserves a hash-only image when the destination has its bytes", () => {
    const hasBytes = vi.fn((hash: string) => hash === "same-epic-hash");
    const editor = makeEditorWithPastedImagePresence(
      KNOWN_SLASH_NAMES,
      hasBytes,
      () => undefined,
    );

    pasteComposerContent(editor, hashOnlyImageContent("same-epic-hash"));

    expect(hasBytes).toHaveBeenCalledWith("same-epic-hash");
    expect(collectImageIds(editor)).toEqual(["pasted-image"]);
    expect(editor.state.doc.textContent).toBe("describe it");
    expect(mocks.reportableErrorToast).not.toHaveBeenCalled();
  });

  it("strips an unresolved cross-context image synchronously", () => {
    const hasBytes = vi.fn(() => false);
    const editor = makeEditorWithPastedImagePresence(
      KNOWN_SLASH_NAMES,
      hasBytes,
      () => undefined,
    );

    pasteComposerContent(editor, hashOnlyImageContent("other-epic-hash"));

    expect(hasBytes).toHaveBeenCalledWith("other-epic-hash");
    expect(collectImageIds(editor)).toEqual([]);
    expect(editor.state.doc.textContent).toBe("describe it");
    expect(mocks.reportableErrorToast).toHaveBeenCalledWith(
      "Pasted image unavailable",
      {
        description:
          "1 image could not be found in this composer and was removed.",
      },
      {
        title: "Pasted image unavailable",
        message: null,
        code: null,
        source: "Composer",
      },
    );
  });

  it("keeps the selection when the only structured attachment is unavailable", () => {
    const editor = makeEditorWithPastedImagePresence(
      KNOWN_SLASH_NAMES,
      () => false,
      () => undefined,
    );
    editor.commands.setContent("keep this draft");
    editor.commands.setTextSelection({ from: 6, to: 10 });
    const { doc, selection } = editor.state;
    pasteComposerContent(editor, hashOnlyImageContentWithText("missing", ""));
    expect(mocks.reportableErrorToast).toHaveBeenCalledOnce();
    expect(editor.state.doc.eq(doc)).toBe(true);
    expect(editor.state.selection.eq(selection)).toBe(true);
  });

  it("preserves blank-line pastes at the caret and over a selection", () => {
    const source = makeEditor(KNOWN_SLASH_NAMES);
    const editor = makeEditor(KNOWN_SLASH_NAMES);
    for (const count of [1, 2]) {
      source.commands.setContent({
        type: "doc",
        content: Array.from({ length: count }, () => ({ type: "paragraph" })),
      });
      source.commands.selectAll();
      const clip = clipboard();
      clip.send(source, "copy");
      for (const to of [2, 3]) {
        const tail = to === 2 ? "bc" : "c";
        const selection = { from: 2, to };
        const blank = "\n".repeat(count);
        editor.commands.setContent("abc");
        editor.commands.setTextSelection(selection);
        pastePlainText(editor, blank);
        expect(editor.state.doc.toString()).toBe(`doc(paragraph("a${tail}"))`);

        editor.commands.setContent("abc");
        editor.commands.setTextSelection(selection);
        clip.send(editor, "paste");
        expect(editor.state.doc.toString()).toBe(
          count === 1
            ? `doc(paragraph("a${tail}"))`
            : `doc(paragraph("a"), paragraph("${tail}"))`,
        );

        const code = makeCodeBlockEditor("abc");
        code.commands.setTextSelection(selection);
        pastePlainText(code, blank);
        expect(code.state.doc.firstChild?.textContent).toBe(`a${blank}${tail}`);
      }
    }
  });

  it("keeps a line break next to a picture the composer refuses", () => {
    const editor = makeEditor(KNOWN_SLASH_NAMES);
    editor.commands.setContent("abc");
    editor.commands.setTextSelection({ from: 2, to: 3 });
    const clip = clipboard();
    clip.data.setData("text/html", '<p></p><p></p><img src="x.png">');
    clip.send(editor, "paste");
    expect(editor.state.doc.toString()).toBe(
      'doc(paragraph("a"), paragraph("c"))',
    );
  });

  it("keeps the selection when Markdown parses to no content", () => {
    const editor = makeEditor(KNOWN_SLASH_NAMES);
    editor.commands.setContent("keep this draft");
    editor.commands.setTextSelection({ from: 6, to: 10 });
    const { doc, selection } = editor.state;
    pastePlainText(editor, "[reference]: https://example.org");
    expect(editor.state.doc.eq(doc)).toBe(true);
    expect(editor.state.selection.eq(selection)).toBe(true);
  });

  it("filters hash-only images copied directly as editor HTML", () => {
    const source = makeEditor(KNOWN_SLASH_NAMES);
    source.commands.setContent(hashOnlyImageContent("other-epic-hash"));
    const wrapper = document.createElement("div");
    wrapper.appendChild(
      DOMSerializer.fromSchema(source.schema).serializeFragment(
        source.state.doc.content,
      ),
    );
    const hasBytes = vi.fn(() => false);
    const destination = makeEditorWithPastedImagePresence(
      KNOWN_SLASH_NAMES,
      hasBytes,
      () => undefined,
    );

    fireEvent.paste(destination.view.dom, {
      clipboardData: {
        files: [],
        items: [],
        types: ["text/html"],
        getData: (type: string) =>
          type === "text/html" ? wrapper.innerHTML : "",
      },
    });
    expect(hasBytes).toHaveBeenCalledWith("other-epic-hash");
    expect(collectImageIds(destination)).toEqual([]);
    expect(destination.state.doc.textContent).toBe("describe it");
    expect(mocks.reportableErrorToast).toHaveBeenCalledTimes(1);
  });

  it("merges an available hash-only image pasted as inline editor HTML into the surrounding paragraph instead of splitting it", () => {
    const source = makeEditor(KNOWN_SLASH_NAMES);
    source.commands.setContent(
      hashOnlyImageContentWithText("same-epic-hash", "suffix"),
    );
    // Serialize just the paragraph's own (inline) content - not the doc-level
    // fragment - so the wrapper carries no block wrapper, mirroring a real
    // mid-paragraph copy rather than a whole-paragraph one.
    const wrapper = document.createElement("div");
    wrapper.appendChild(
      DOMSerializer.fromSchema(source.schema).serializeFragment(
        source.state.doc.firstChild?.content ?? source.state.doc.content,
      ),
    );
    const hasBytes = vi.fn((hash: string) => hash === "same-epic-hash");
    const destination = makeEditorWithPastedImagePresence(
      KNOWN_SLASH_NAMES,
      hasBytes,
      () => undefined,
    );
    destination.commands.setContent({
      type: "doc",
      content: [
        { type: "paragraph", content: [{ type: "text", text: "prefix " }] },
      ],
    });
    destination.commands.setTextSelection(
      destination.state.doc.content.size - 1,
    );

    fireEvent.paste(destination.view.dom, {
      clipboardData: {
        files: [],
        items: [],
        types: ["text/html"],
        getData: (type: string) =>
          type === "text/html" ? wrapper.innerHTML : "",
      },
    });

    expect(hasBytes).toHaveBeenCalledWith("same-epic-hash");
    // Nothing needed stripping, so the original (open) slice is dispatched
    // unchanged - merging into the SAME paragraph as "prefix" rather than the
    // JSON round-trip's closed 0/0 slice splitting it into a new block.
    expect(destination.state.doc.childCount).toBe(1);
    expect(collectImageIds(destination)).toEqual(["pasted-image"]);
    expect(destination.state.doc.textContent).toBe("prefix suffix");
    expect(mocks.reportableErrorToast).not.toHaveBeenCalled();
  });

  it("keeps a stripped unavailable image's surviving text merged into the surrounding paragraph instead of splitting it", () => {
    const source = makeEditor(KNOWN_SLASH_NAMES);
    source.commands.setContent(
      hashOnlyImageContentWithText("other-epic-hash", "suffix"),
    );
    // Same inline-only serialization as the merge case above - no block
    // wrapper, mirroring a real mid-paragraph copy.
    const wrapper = document.createElement("div");
    wrapper.appendChild(
      DOMSerializer.fromSchema(source.schema).serializeFragment(
        source.state.doc.firstChild?.content ?? source.state.doc.content,
      ),
    );
    const hasBytes = vi.fn(() => false);
    const destination = makeEditorWithPastedImagePresence(
      KNOWN_SLASH_NAMES,
      hasBytes,
      () => undefined,
    );
    destination.commands.setContent({
      type: "doc",
      content: [
        { type: "paragraph", content: [{ type: "text", text: "prefix " }] },
      ],
    });
    destination.commands.setTextSelection(
      destination.state.doc.content.size - 1,
    );

    fireEvent.paste(destination.view.dom, {
      clipboardData: {
        files: [],
        items: [],
        types: ["text/html"],
        getData: (type: string) =>
          type === "text/html" ? wrapper.innerHTML : "",
      },
    });

    expect(hasBytes).toHaveBeenCalledWith("other-epic-hash");
    expect(collectImageIds(destination)).toEqual([]);
    // The image was stripped, but the surviving text must still merge into
    // the SAME paragraph as "prefix" - a JSON round-trip through
    // `pasteComposerContent`'s closed 0/0 slice would instead split it into
    // a second paragraph.
    expect(destination.state.doc.childCount).toBe(1);
    expect(destination.state.doc.textContent).toBe("prefix suffix");
    expect(mocks.reportableErrorToast).toHaveBeenCalledTimes(1);
  });

  it("leaves landing-composer rich pastes unvalidated", () => {
    const editor = makeEditor(KNOWN_SLASH_NAMES);

    pasteComposerContent(editor, hashOnlyImageContent("landing-hash"));

    expect(collectImageIds(editor)).toEqual(["pasted-image"]);
    expect(mocks.reportableErrorToast).not.toHaveBeenCalled();
  });

  it("keeps cold-open pastes unvalidated, then validates after snapshot readiness", () => {
    let hasPastedImageBytes: ((hash: string) => boolean) | null = null;
    const editor = makeEditorWithPastedImagePresenceGetter(
      KNOWN_SLASH_NAMES,
      () => hasPastedImageBytes,
      () => undefined,
      undefined,
    );

    pasteComposerContent(
      editor,
      hashOnlyImageContentWithIdAndText(
        "early-hash",
        "early-image",
        "early paste",
      ),
    );

    expect(collectImageIds(editor)).toEqual(["early-image"]);
    expect(mocks.reportableErrorToast).not.toHaveBeenCalled();

    hasPastedImageBytes = (hash) => hash === "valid-hash";
    pasteComposerContent(
      editor,
      hashOnlyImageContentWithIdAndText(
        "missing-hash",
        "missing-image",
        "missing paste",
      ),
    );
    pasteComposerContent(
      editor,
      hashOnlyImageContentWithIdAndText(
        "valid-hash",
        "valid-image",
        "valid paste",
      ),
    );

    expect(collectImageIds(editor)).toEqual(["early-image", "valid-image"]);
    expect(mocks.reportableErrorToast).toHaveBeenCalledTimes(1);
  });

  it("submits validated pasted content on immediate Enter", () => {
    let submitted: JsonContent | null = null;
    const editor = makeEditorWithPastedImagePresence(
      KNOWN_SLASH_NAMES,
      () => true,
      () => {
        submitted = editor.getJSON();
      },
    );

    pasteComposerContent(editor, hashOnlyImageContent("same-epic-hash"));
    fireEvent.keyDown(editor.view.dom, { key: "Enter" });

    expect(submitted).toEqual(editor.getJSON());
    expect(collectImageIds(editor)).toEqual(["pasted-image"]);
  });

  it("pastes plain text Markdown as structured editor content", () => {
    const editor = makeEditor(KNOWN_SLASH_NAMES);
    const markdown = [
      "# Title",
      "",
      "- first",
      "- second",
      "",
      "```ts",
      "const x = 1;",
      "```",
      "",
      "Some **bold** and _italic_ text.",
    ].join("\n");

    fireEvent.paste(editor.view.dom, {
      clipboardData: {
        files: [],
        items: [],
        types: ["text/plain"],
        getData: (type: string) => (type === "text/plain" ? markdown : ""),
      },
    });

    const topLevelTypes: string[] = [];
    editor.state.doc.forEach((node) => {
      topLevelTypes.push(node.type.name);
    });
    const firstParagraph = editor.state.doc.firstChild;
    const firstText = firstParagraph?.firstChild;
    const bulletItems: string[] = [];
    const codeBlocks: string[] = [];
    const paragraphTexts: string[] = [];

    editor.state.doc.descendants((node) => {
      if (node.type.name === "listItem") {
        bulletItems.push(node.textContent);
        return false;
      }
      if (node.type.name === "codeBlock") {
        codeBlocks.push(node.textContent);
        return false;
      }
      if (node.type.name === "paragraph") {
        paragraphTexts.push(node.textContent);
      }
      return true;
    });

    expect(topLevelTypes).toEqual([
      "paragraph",
      "bulletList",
      "codeBlock",
      "paragraph",
    ]);
    expect(firstParagraph?.type.name).toBe("paragraph");
    expect(firstText?.text).toBe("Title");
    expect(firstText?.marks.some((mark) => mark.type.name === "bold")).toBe(
      true,
    );
    expect(bulletItems).toEqual(["first", "second"]);
    expect(codeBlocks).toEqual(["const x = 1;"]);
    expect(paragraphTexts).not.toContain("# Title");
    expect(paragraphTexts).not.toContain("- first");
  });

  it.each([
    "| name | value |\n| --- | --- |\n| a | 1 |",
    "| name | value |\r\n| :--- | ---: |\r\n| a\\|b | **literal** |  \r\n",
    "| name | value |\n| --- | --- |",
  ])("keeps a plain-text Markdown table's source: %s", (text) => {
    const editor = makeEditor(KNOWN_SLASH_NAMES);

    pastePlainText(editor, text);

    expect(editor.getJSON().content).toEqual(
      text
        .replace(/\r\n/g, "\n")
        .replace(/\n+$/, "")
        .split("\n")
        .map((line) => ({
          type: "paragraph",
          content: [{ type: "text", text: line }],
        })),
    );
  });

  it.each([
    "run git checkout <branch-name>",
    "render a <Button disabled> here",
    "before <!-- keep me --> after",
    "use <span>literal tags</span> here",
    "<div>\nkeep this block\n</div>",
  ])("keeps angle-bracket text literal when pasting: %s", (text) => {
    const editor = makeEditor(KNOWN_SLASH_NAMES);
    editor.commands.setContent("<p>prefix suffix</p>");
    editor.commands.setTextSelection({ from: 8, to: 14 });

    pastePlainText(editor, text);

    expect(
      editor.state.doc.textBetween(0, editor.state.doc.content.size, "\n"),
    ).toBe(`prefix ${text}`);
  });

  it("keeps inline code and angle-bracket autolinks supported", () => {
    const editor = makeEditor(KNOWN_SLASH_NAMES);

    pastePlainText(editor, "use `<Button>` and <https://example.com>");

    expect(editor.state.doc.textContent).toBe(
      "use <Button> and https://example.com",
    );
    expect(editor.getJSON().content[0].content).toMatchObject([
      { type: "text", text: "use " },
      { type: "text", text: "<Button>", marks: [{ type: "code" }] },
      { type: "text", text: " and " },
      {
        type: "text",
        text: "https://example.com",
        marks: [{ type: "link", attrs: { href: "https://example.com" } }],
      },
    ]);
  });

  it.each([
    "![diagram](https://example.com/a.png)",
    "- [ ] write tests\n- [x] ship it",
    "- ordinary\n- [X] **keep the source**\n  - nested",
  ])("keeps unsupported Markdown as literal text: %s", (text) => {
    const editor = makeEditor(KNOWN_SLASH_NAMES);

    pastePlainText(editor, text);

    expect(editor.getJSON().content).toEqual(
      text.split("\n").map((line) => ({
        type: "paragraph",
        content: [{ type: "text", text: line }],
      })),
    );
  });

  it("keeps a table between formatted text and an angle-bracket instruction", () => {
    const editor = makeEditor(KNOWN_SLASH_NAMES);
    const table = "| name | value |\n| --- | --- |\n| a | 1 |";

    pastePlainText(editor, `**before**\n\n${table}\n\ncheckout <branch-name>`);

    expect(editor.getJSON().content).toEqual([
      {
        type: "paragraph",
        content: [{ type: "text", text: "before", marks: [{ type: "bold" }] }],
      },
      ...table.split("\n").map((line) => ({
        type: "paragraph",
        content: [{ type: "text", text: line }],
      })),
      {
        type: "paragraph",
        content: [{ type: "text", text: "checkout <branch-name>" }],
      },
    ]);
  });

  it("keeps ordinary plain text paste as plain paragraph content", () => {
    const editor = makeEditor(KNOWN_SLASH_NAMES);

    fireEvent.paste(editor.view.dom, {
      clipboardData: {
        files: [],
        items: [],
        types: ["text/plain"],
        getData: (type: string) =>
          type === "text/plain" ? "plain text only" : "",
      },
    });

    expect(editor.getJSON()).toEqual({
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [{ type: "text", text: "plain text only" }],
        },
      ],
    });
  });

  it("pastes ordinary plain text inline inside an existing paragraph", () => {
    const editor = makeEditor(KNOWN_SLASH_NAMES);
    editor.commands.setContent({
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [{ type: "text", text: "prefix " }],
        },
      ],
    });
    editor.commands.setTextSelection(editor.state.doc.content.size - 1);

    fireEvent.paste(editor.view.dom, {
      clipboardData: {
        files: [],
        items: [],
        types: ["text/plain"],
        getData: (type: string) =>
          type === "text/plain" ? "plain text only" : "",
      },
    });

    expect(editor.getJSON()).toEqual({
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [{ type: "text", text: "prefix plain text only" }],
        },
      ],
    });
  });

  it("keeps selected code when an HTML-only paste contains no usable content", () => {
    const editor = makeCodeBlockEditor("keep this code");
    editor.commands.setTextSelection({ from: 6, to: 10 });
    const { doc, selection } = editor.state;
    fireEvent.paste(editor.view.dom, {
      clipboardData: {
        files: [],
        items: [],
        types: ["text/html"],
        getData: (type: string) =>
          type === "text/html" ? '<img src="x.png">' : "",
      },
    });
    expect(editor.state.doc.eq(doc)).toBe(true);
    expect(editor.state.selection.eq(selection)).toBe(true);
  });

  it("keeps every line of a multi-line plain text paste inside a code block", () => {
    const editor = makeCodeBlockEditor("existing\n");

    pastePlainText(editor, "line one\nline two\nline three");

    expect(editor.getJSON()).toEqual({
      type: "doc",
      content: [
        {
          type: "codeBlock",
          attrs: { language: null },
          content: [
            { type: "text", text: "existing\nline one\nline two\nline three" },
          ],
        },
        { type: "paragraph" },
      ],
    });
  });

  it("keeps markdown-looking text literal inside a code block and counts it as an edit", () => {
    const editor = makeCodeBlockEditor("");
    const authored = vi.fn();
    editor.on("update", ({ transaction }) => {
      authored(isAuthoredComposerUpdate(editor, transaction));
    });

    pastePlainText(editor, "# Title\r\n- first\r\n**bold** and _italic_");

    expect(editor.getJSON().content[0]).toEqual({
      type: "codeBlock",
      attrs: { language: null },
      content: [
        { type: "text", text: "# Title\n- first\n**bold** and _italic_" },
      ],
    });
    expect(authored.mock.calls).toEqual([[true]]);
  });

  it("counts a literal message paste as an edit without applying markdown rules", () => {
    const editor = makeEditorWithPastedImagePresenceGetter(
      null,
      () => null,
      () => undefined,
      { preserveMessagePaste: true },
    );
    const authored = vi.fn();
    editor.on("update", ({ transaction }) => {
      authored(isAuthoredComposerUpdate(editor, transaction));
    });
    const literal = "look at **bold** and _italic_";

    pastePlainText(editor, literal);

    expect(editor.getJSON().content).toEqual([
      { type: "paragraph", content: [{ type: "text", text: literal }] },
    ]);
    expect(authored.mock.calls).toEqual([[true]]);
  });

  it("degrades an HTML-flavored paste inside a code block to its plain text sibling", () => {
    const editor = makeCodeBlockEditor("");

    fireEvent.paste(editor.view.dom, {
      clipboardData: {
        files: [],
        items: [],
        types: ["text/html", "text/plain"],
        getData: (type: string) => {
          if (type === "text/html") return "<p>one</p><p>two</p>";
          if (type === "text/plain") return "one\ntwo";
          return "";
        },
      },
    });

    expect(editor.state.doc.firstChild?.type.name).toBe("codeBlock");
    expect(editor.state.doc.firstChild?.textContent).toBe("one\ntwo");
  });

  it("converts a leading slash command paste into a chip with literal args", () => {
    const editor = makeEditor(KNOWN_SLASH_NAMES);

    pastePlainText(editor, "/plan review the diff");

    const slash = collectSlashCommands(editor);
    expect(slash).toEqual(["plan"]);
    expect(remainderText(editor)).toBe(" review the diff");
  });

  // `$` is the picker's other trigger, so raw text leading with it has to chip
  // exactly like `/` does - and the chip records which character the paste led
  // with, so it reads back as what was pasted.
  it("converts a leading $ skill paste into a chip that reads back as $name", () => {
    const editor = makeEditor(KNOWN_SLASH_NAMES);

    pastePlainText(editor, "$plan review the diff");

    expect(collectSlashCommands(editor)).toEqual(["plan"]);
    expect(collectSlashTriggers(editor)).toEqual(["$"]);
    expect(remainderText(editor)).toBe(" review the diff");
  });

  // A pasted chip has to carry the resolved option's `kind`, not just its name:
  // the host reads skills structurally off `kind`, and the editor's leading
  // guard deletes a kindless chip the moment it stops being leading.
  it("carries the catalog option's kind and path onto a pasted skill chip", () => {
    const editor = makeEditor([...KNOWN_SLASH_NAMES, "frontend-design"]);

    pastePlainText(editor, "$frontend-design polish the header");

    expect(collectSlashAttrs(editor)).toEqual([
      {
        commandName: "frontend-design",
        kind: "skill",
        path: "/repo/.agents/skills/frontend-design/SKILL.md",
        trigger: "$",
      },
    ]);
  });

  it("does not convert a $ name that is not in the catalog", () => {
    const editor = makeEditor(KNOWN_SLASH_NAMES);

    pastePlainText(editor, "$not-a-command do the thing");

    expect(collectSlashCommands(editor)).toEqual([]);
    expect(remainderText(editor)).toBe("$not-a-command do the thing");
  });

  it("keeps an existing leading slash chip when another slash command is pasted before it", () => {
    const editor = makeEditor(KNOWN_SLASH_NAMES);
    editor.commands.setContent({
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            { type: "slashCommand", attrs: { commandName: "plan" } },
            { type: "text", text: " existing" },
          ],
        },
      ],
    });
    const slash = firstNodePosition(editor, "slashCommand");
    if (slash === null) throw new Error("expected slash command");
    editor.commands.setTextSelection(slash.pos);

    pastePlainText(editor, "/implement **new** work");

    expect(collectSlashCommands(editor)).toEqual(["plan"]);
    expect(remainderText(editor)).toBe(" /implement **new** work existing");
  });

  it("converts a slash command paste when images appear before it", () => {
    const editor = makeEditor(KNOWN_SLASH_NAMES);
    insertImageAttachmentsCommand(editor, [imageAttrs("img-1")], false);

    pastePlainText(editor, "/plan review the diff");

    expect(collectImageIds(editor)).toEqual(["img-1"]);
    expect(collectSlashCommands(editor)).toEqual(["plan"]);
    expect(remainderText(editor)).toBe(" review the diff");
  });

  it("converts a bare leading slash command paste into a chip with a trailing space", () => {
    const editor = makeEditor(KNOWN_SLASH_NAMES);

    pastePlainText(editor, "/plan");

    expect(collectSlashCommands(editor)).toEqual(["plan"]);
    // A trailing space keeps the chip a separate token if the user types args
    // after it (otherwise the prompt would serialize as `/planargs`).
    expect(remainderText(editor)).toBe(" ");
  });

  it("matches case-insensitively but uses the catalog's canonical casing", () => {
    const editor = makeEditor(["Plan"]);

    pastePlainText(editor, "/plan review the diff");

    expect(collectSlashCommands(editor)).toEqual(["Plan"]);
    expect(remainderText(editor)).toBe(" review the diff");
  });

  it("normalizes CRLF in slash command arguments without leaking carriage returns", () => {
    const editor = makeEditor(KNOWN_SLASH_NAMES);

    pastePlainText(editor, "/plan line one\r\nline two");

    expect(collectSlashCommands(editor)).toEqual(["plan"]);
    const remainder = remainderText(editor);
    expect(remainder.includes("\r")).toBe(false);
    expect(remainder).toBe(" line oneline two");
  });

  it("keeps slash command arguments literal instead of parsing markdown", () => {
    const editor = makeEditor(KNOWN_SLASH_NAMES);

    pastePlainText(editor, "/plan look at **bold** and _italic_");

    expect(collectSlashCommands(editor)).toEqual(["plan"]);
    expect(remainderText(editor)).toBe(" look at **bold** and _italic_");
    const marks = new Set<string>();
    editor.state.doc.descendants((node) => {
      node.marks.forEach((mark) => marks.add(mark.type.name));
    });
    expect(marks.size).toBe(0);
  });

  it("does not convert a leading slash when pasted into a non-leading position", () => {
    const editor = makeEditor(KNOWN_SLASH_NAMES);
    editor.commands.setContent({
      type: "doc",
      content: [
        { type: "paragraph", content: [{ type: "text", text: "hi " }] },
      ],
    });
    editor.commands.setTextSelection(editor.state.doc.content.size - 1);

    pastePlainText(editor, "/plan");

    expect(collectSlashCommands(editor)).toEqual([]);
    expect(editor.state.doc.textContent).toBe("hi /plan");
  });

  it("does not convert text that does not lead with a slash command", () => {
    const editor = makeEditor(KNOWN_SLASH_NAMES);

    pastePlainText(editor, "run /plan now");

    expect(collectSlashCommands(editor)).toEqual([]);
    expect(editor.state.doc.textContent).toBe("run /plan now");
  });

  it("does not convert a slash command that is not in the catalog", () => {
    const editor = makeEditor(KNOWN_SLASH_NAMES);

    pastePlainText(editor, "/notacommand do the thing");

    expect(collectSlashCommands(editor)).toEqual([]);
    expect(editor.state.doc.textContent).toBe("/notacommand do the thing");
  });

  it("does not convert when the slash command catalog has not loaded", () => {
    const editor = makeEditor(null);

    pastePlainText(editor, "/plan review the diff");

    expect(collectSlashCommands(editor)).toEqual([]);
    expect(editor.state.doc.textContent).toBe("/plan review the diff");
  });
});

// A composer opening with a code block, caret at the end of its text — the
// state right after typing ``` and some content. The caret is positioned
// explicitly inside the code block because the schema keeps a trailing
// paragraph after it.
function makeCodeBlockEditor(text: string): Editor {
  const editor = makeEditor(KNOWN_SLASH_NAMES);
  editor.commands.setContent({
    type: "doc",
    content: [
      {
        type: "codeBlock",
        content: text.length > 0 ? [{ type: "text", text }] : [],
      },
    ],
  });
  editor.commands.setTextSelection(1 + text.length);
  return editor;
}

function pastePlainText(editor: Editor, text: string): void {
  fireEvent.paste(editor.view.dom, {
    clipboardData: {
      files: [],
      items: [],
      types: ["text/plain"],
      getData: (type: string) => (type === "text/plain" ? text : ""),
    },
  });
}

function collectSlashCommands(editor: Editor): string[] {
  const names: string[] = [];
  editor.state.doc.descendants((node) => {
    if (node.type.name === "slashCommand") {
      names.push(
        typeof node.attrs.commandName === "string"
          ? node.attrs.commandName
          : "",
      );
    }
  });
  return names;
}

function collectSlashTriggers(editor: Editor): string[] {
  const triggers: string[] = [];
  editor.state.doc.descendants((node) => {
    if (node.type.name === "slashCommand") {
      triggers.push(
        typeof node.attrs.trigger === "string" ? node.attrs.trigger : "",
      );
    }
  });
  return triggers;
}

function collectSlashAttrs(editor: Editor): Record<string, unknown>[] {
  const attrs: Record<string, unknown>[] = [];
  editor.state.doc.descendants((node) => {
    if (node.type.name !== "slashCommand") return true;
    attrs.push({
      commandName: node.attrs.commandName,
      kind: node.attrs.kind,
      path: node.attrs.path,
      trigger: node.attrs.trigger,
    });
    return false;
  });
  return attrs;
}

function collectImageIds(editor: Editor): string[] {
  const ids: string[] = [];
  editor.state.doc.descendants((node) => {
    if (node.type.name !== "imageAttachment") return true;
    if (typeof node.attrs.id === "string") ids.push(node.attrs.id);
    return false;
  });
  return ids;
}

function firstNodePosition(
  editor: Editor,
  typeName: string,
): { readonly pos: number } | null {
  let found: { readonly pos: number } | null = null;
  editor.state.doc.descendants((node, pos) => {
    if (found !== null) return false;
    if (node.type.name !== typeName) return true;
    found = { pos };
    return false;
  });
  return found;
}

function remainderText(editor: Editor): string {
  let text = "";
  editor.state.doc.descendants((node) => {
    if (node.type.name === "text") text += node.text ?? "";
  });
  return text;
}

const KNOWN_SLASH_NAMES = ["plan", "code-review", "implement"];

// `frontend-design` is the catalog's only skill, so a test can tell a chip built
// from a resolved option (carries `kind`) from the bare lexical fallback.
function catalogCommand(name: string): SlashCommand {
  const isSkill = name.toLowerCase() === "frontend-design";
  return {
    harnessId: "claude",
    name,
    description: `Use ${name}`,
    argumentHint: null,
    kind: isSkill ? "skill" : "slash-command",
    metadata: isSkill ? { path: `/repo/.agents/skills/${name}/SKILL.md` } : {},
    source: "provider",
    preview: {
      kind: "text",
      primary: `Use ${name}`,
      secondary: null,
      mono: false,
    },
  };
}

function imageAttrs(id: string) {
  return {
    id,
    fileName: `${id}.png`,
    b64content: id,
    mimeType: "image/png",
    size: id.length,
    byHashEligible: true,
  };
}

function makeEditor(slashNames: ReadonlyArray<string> | null): Editor {
  return makeEditorWithPastedImagePresence(slashNames, null, () => undefined);
}

function makeEditorWithPastedImagePresence(
  slashNames: ReadonlyArray<string> | null,
  hasPastedImageBytes: ((hash: string) => boolean) | null,
  onSubmit: () => void,
): Editor {
  return makeEditorWithPastedImagePresenceGetter(
    slashNames,
    () => hasPastedImageBytes,
    onSubmit,
    undefined,
  );
}

function makeEditorWithPastedImagePresenceGetter(
  slashNames: ReadonlyArray<string> | null,
  getHasPastedImageBytes: () => ((hash: string) => boolean) | null,
  onSubmit: () => void,
  options: { readonly preserveMessagePaste: true } | undefined,
): Editor {
  const element = document.createElement("div");
  document.body.appendChild(element);
  const pickerStore = createComposerPickerStore();
  if (slashNames !== null) {
    pickerStore
      .getState()
      .setKnownSlashCommands(
        new Map(
          slashNames.map((name) => [name.toLowerCase(), catalogCommand(name)]),
        ),
      );
  }
  const editor = new Editor({
    element,
    extensions: buildComposerExtensions({
      pickerStore,
      getPlaceholder: () => "test",
      onSubmit: { current: onSubmit },
      slashProviderId: "claude",
      getHasPastedImageBytes,
      getIngestPastedComposerImages: () => null,
      ...options,
    }),
    content: { type: "doc", content: [{ type: "paragraph" }] },
  });
  editors.push(editor);
  return editor;
}

function pasteComposerContent(editor: Editor, content: JsonContent): void {
  const html = buildComposerClipboardHtml(
    content,
    composerClipboardPlainText(content),
  );
  fireEvent.paste(editor.view.dom, {
    clipboardData: {
      files: [],
      items: [],
      types: ["text/html"],
      getData: (type: string) => (type === "text/html" ? html : ""),
    },
  });
}

function hashOnlyImageContent(hash: string): JsonContent {
  return hashOnlyImageContentWithText(hash, "describe it");
}

function hashOnlyImageContentWithText(hash: string, text: string): JsonContent {
  return hashOnlyImageContentWithIdAndText(hash, "pasted-image", text);
}

function hashOnlyImageContentWithIdAndText(
  hash: string,
  id: string,
  text: string,
): JsonContent {
  return {
    type: "doc",
    content: [
      {
        type: "paragraph",
        content: [
          {
            type: "imageAttachment",
            attrs: {
              id,
              fileName: "pasted.png",
              b64content: null,
              hash,
              mimeType: "image/png",
              size: 3,
            },
          },
          ...(text.length > 0 ? [{ type: "text", text }] : []),
        ],
      },
    ],
  };
}
