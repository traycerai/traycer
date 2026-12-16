/**
 * A box that takes text only (`ComposerPickerStore.textOnly`) holds lines of
 * unmarked text and nothing else, whatever is typed, and Enter queues what was
 * typed: a real composer editor, with typed text through ProseMirror's own
 * path.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { Editor, Extension, type JSONContent } from "@tiptap/core";
import { Plugin } from "@tiptap/pm/state";

import { buildComposerExtensions } from "../editor/editor-config";
import { createComposerPickerStore } from "../picker/composer-picker-store";

const phone = vi.hoisted(() => ({ on: false }));
vi.mock("@/hooks/ui/use-mobile-viewport", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/hooks/ui/use-mobile-viewport")>()),
  isMobileViewport: () => phone.on,
}));
vi.mock("@/hooks/ui/use-coarse-pointer", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/hooks/ui/use-coarse-pointer")>()),
  isCoarsePointer: () => phone.on,
}));

const editors: Editor[] = [];

/** An extension that counts the typed characters that reach it, after the guard and every rule it is ahead of. */
function typedTextCounter(reached: { count: number }) {
  return Extension.create({
    name: "typedTextCounter",
    priority: 1,
    addProseMirrorPlugins() {
      return [
        new Plugin({
          props: {
            handleTextInput() {
              reached.count += 1;
              return false;
            },
          },
        }),
      ];
    },
  });
}

function makeFixture(
  textOnly: boolean,
  content: JSONContent,
  extra: ReadonlyArray<Extension>,
) {
  const pickerStore = createComposerPickerStore();
  pickerStore.getState().setTextOnly(textOnly);
  const submitted = { count: 0 };
  const element = document.createElement("div");
  document.body.appendChild(element);
  const editor = new Editor({
    element,
    extensions: [
      ...buildComposerExtensions({
        pickerStore,
        getPlaceholder: () => "",
        onSubmit: {
          current: () => {
            submitted.count += 1;
          },
        },
        slashProviderId: "claude",
        getHasPastedImageBytes: () => null,
        getIngestPastedComposerImages: () => null,
      }),
      ...extra,
    ],
    content,
  });
  editors.push(editor);
  return { editor, submitted };
}

const EMPTY: JSONContent = { type: "doc", content: [{ type: "paragraph" }] };

function paragraphOf(text: string): JSONContent {
  return {
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text }] }],
  };
}

afterEach(() => {
  editors.splice(0).forEach((editor) => editor.destroy());
  phone.on = false;
});

/** Types `text` a character at a time, through the view's own text-input path. */
function typeText(editor: Editor, text: string): void {
  const { view } = editor;
  for (const character of text) {
    const { from, to } = view.state.selection;
    const handled = view.someProp("handleTextInput", (handle) =>
      handle(view, from, to, character, () =>
        view.state.tr.insertText(character, from, to),
      ),
    );
    if (handled !== true) {
      view.dispatch(view.state.tr.insertText(character, from, to));
    }
  }
}

function pressKey(
  editor: Editor,
  key: string,
  modifiers: { readonly shift: boolean; readonly ctrl: boolean },
): void {
  editor.view.dom.dispatchEvent(
    new KeyboardEvent("keydown", {
      key,
      shiftKey: modifiers.shift,
      ctrlKey: modifiers.ctrl,
      bubbles: true,
      cancelable: true,
    }),
  );
}

const PLAIN_TYPES: ReadonlySet<string> = new Set([
  "doc",
  "paragraph",
  "text",
  "hardBreak",
]);

function walk(node: JSONContent, visit: (node: JSONContent) => void): void {
  visit(node);
  for (const child of node.content ?? []) walk(child, visit);
}

function nodeTypesOf(doc: JSONContent): string[] {
  const types: string[] = [];
  walk(doc, (node) => {
    if (node.type !== undefined) types.push(node.type);
  });
  return types;
}

function markTypesOf(doc: JSONContent): string[] {
  const types: string[] = [];
  walk(doc, (node) => {
    for (const mark of node.marks ?? []) types.push(mark.type);
  });
  return types;
}

function holdsOnlyPlainText(doc: JSONContent): boolean {
  return (
    nodeTypesOf(doc).every((type) => PLAIN_TYPES.has(type)) &&
    markTypesOf(doc).length === 0
  );
}

describe("a box that takes text only, typed into", () => {
  it.each(["```js ", "- a", "1. a", "**b** "])(
    "keeps %j as the characters typed, where a box that takes more converts it",
    (typed) => {
      const textOnly = makeFixture(true, EMPTY, []).editor;
      typeText(textOnly, typed);
      expect(holdsOnlyPlainText(textOnly.getJSON())).toBe(true);
      expect(textOnly.getText()).toBe(typed);

      const open = makeFixture(false, EMPTY, []).editor;
      typeText(open, typed);
      expect(holdsOnlyPlainText(open.getJSON())).toBe(false);
    },
  );

  it("hands what is typed to no handler after the guard, where a box that takes more does", () => {
    const reached = { count: 0 };
    const textOnly = makeFixture(true, EMPTY, [
      typedTextCounter(reached),
    ]).editor;
    typeText(textOnly, "ab");
    expect(reached.count).toBe(0);

    const open = makeFixture(false, EMPTY, [typedTextCounter(reached)]).editor;
    typeText(open, "ab");
    expect(reached.count).toBe(2);
  });

  it("gives an autolinked address no link, where a box that takes more links it", () => {
    const typed = "see https://example.com ";
    const textOnly = makeFixture(true, EMPTY, []).editor;
    typeText(textOnly, typed);
    expect(markTypesOf(textOnly.getJSON())).toEqual([]);
    expect(textOnly.getText()).toBe(typed);

    const open = makeFixture(false, EMPTY, []).editor;
    typeText(open, typed);
    expect(markTypesOf(open.getJSON())).toContain("link");
  });

  it("takes no mark from a shortcut over a selection, where a box that takes more does", () => {
    const textOnly = makeFixture(true, paragraphOf("abcd"), []).editor;
    textOnly.commands.setTextSelection({ from: 1, to: 4 });
    pressKey(textOnly, "b", { shift: false, ctrl: true });
    expect(markTypesOf(textOnly.getJSON())).toEqual([]);

    const open = makeFixture(false, paragraphOf("abcd"), []).editor;
    open.commands.setTextSelection({ from: 1, to: 4 });
    pressKey(open, "b", { shift: false, ctrl: true });
    expect(markTypesOf(open.getJSON())).toContain("bold");
  });

  it("refuses a mention node, where a box that takes more takes it", () => {
    const mention: JSONContent = {
      type: "mention",
      attrs: {
        contextType: "file",
        id: "src/app.tsx",
        path: "src/app.tsx",
        relPath: "src/app.tsx",
        pathKind: "file",
      },
    };
    const textOnly = makeFixture(true, EMPTY, []).editor;
    textOnly.commands.insertContent(mention);
    expect(nodeTypesOf(textOnly.getJSON())).not.toContain("mention");

    const open = makeFixture(false, EMPTY, []).editor;
    open.commands.insertContent(mention);
    expect(nodeTypesOf(open.getJSON())).toContain("mention");
  });
});

describe("Enter and Shift-Enter in a box that takes text only", () => {
  it("queues a line that opens a code fence, leaving it a plain paragraph", () => {
    const { editor, submitted } = makeFixture(true, paragraphOf("```ts"), []);
    editor.commands.focus("end");

    pressKey(editor, "Enter", { shift: false, ctrl: false });

    expect(submitted.count).toBe(1);
    expect(editor.getJSON()).toEqual(paragraphOf("```ts"));
  });

  it("opens the code fence where the box takes more, and queues nothing", () => {
    const { editor, submitted } = makeFixture(false, paragraphOf("```ts"), []);
    editor.commands.focus("end");

    pressKey(editor, "Enter", { shift: false, ctrl: false });

    expect(submitted.count).toBe(0);
    expect(nodeTypesOf(editor.getJSON())).toContain("codeBlock");
  });

  it("splits at Shift-Enter into a plain paragraph", () => {
    const { editor } = makeFixture(true, paragraphOf("ab"), []);
    editor.commands.setTextSelection(2);

    pressKey(editor, "Enter", { shift: true, ctrl: false });

    expect(editor.getJSON()).toEqual({
      type: "doc",
      content: [
        { type: "paragraph", content: [{ type: "text", text: "a" }] },
        { type: "paragraph", content: [{ type: "text", text: "b" }] },
      ],
    });
  });

  it("splits at Enter where the keyboard's Enter is a newline, and queues nothing", () => {
    phone.on = true;
    const { editor, submitted } = makeFixture(true, paragraphOf("ab"), []);
    editor.commands.setTextSelection(2);

    pressKey(editor, "Enter", { shift: false, ctrl: false });

    expect(submitted.count).toBe(0);
    expect(editor.getJSON()).toEqual({
      type: "doc",
      content: [
        { type: "paragraph", content: [{ type: "text", text: "a" }] },
        { type: "paragraph", content: [{ type: "text", text: "b" }] },
      ],
    });
  });
});
