import { artifactDocumentBundle } from "@/editor-core/artifact-document-bundle";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { updateYFragment } from "@tiptap/y-tiptap";
import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { anchorName, paintAnchor } from "../document/anchor";
import {
  draftOf,
  insertPicture,
  removePart,
  saveDraft,
  type Draft,
} from "../document/edit";
import { documentReader, elementOf, nodeText } from "../document/node";

const { schema } = artifactDocumentBundle;

function words(text: string): JsonContent {
  return { type: "paragraph", content: [{ type: "text", text }] };
}

function item(text: string): JsonContent {
  return { type: "listItem", content: [words(text)] };
}

interface Live {
  readonly doc: Y.Doc;
  readonly fragment: Y.XmlFragment;
  readonly read: () => readonly JsonContent[];
}

function open(doc: Y.Doc): Live {
  const fragment = doc.getXmlFragment("default");
  return { doc, fragment, read: documentReader(fragment) };
}

function load(content: JsonContent[]): Live {
  const live = open(new Y.Doc());
  updateYFragment(
    live.doc,
    live.fragment,
    schema.nodeFromJSON({ type: "doc", content }),
    { mapping: new Map(), isOMark: new Map() },
  );
  return live;
}

function copyOf(live: Live): Live {
  const doc = new Y.Doc();
  Y.applyUpdate(doc, Y.encodeStateAsUpdate(live.doc));
  return open(doc);
}

function draft(node: JsonContent): Draft {
  const found = draftOf(node);
  if (found === null) throw new Error("Not a text part.");
  return found;
}

/** Saves the first part with its text changed by `change`. */
function edit(live: Live, change: (text: string) => string): void {
  const node = live.read()[0];
  const part = draft(node);
  saveDraft(live.fragment, { node, below: false }, part, change(part.text));
}

function texts(live: Live): string[] {
  return live.read().map(nodeText);
}

function every(node: JsonContent, type: string): JsonContent[] {
  if (node.type === type) return [node];
  return (node.content ?? []).flatMap((child) => every(child, type));
}

/** The words each comment is on. */
function commented(live: Live, threadId: string): string {
  return live
    .read()
    .flatMap((node) => every(node, "text"))
    .filter((run) =>
      run.marks?.some(
        (mark) =>
          mark.type === "threadAnchor" && mark.attrs?.threadId === threadId,
      ),
    )
    .map((run) => run.text)
    .join("");
}

async function comment(live: Live, from: number, to: number): Promise<void> {
  const element = elementOf(live.read()[0]);
  if (element === null) throw new Error("No element.");
  paintAnchor(element, from, to, await anchorName("thread-1"), "thread-1");
}

describe("saving a part", () => {
  it("merges with a peer's edit to the same paragraph made concurrently", () => {
    const mine = load([words("alpha beta gamma")]);
    const theirs = copyOf(mine);
    edit(theirs, (text) => text.replace("gamma", "delta"));
    edit(mine, (text) => text.replace("alpha", "omega"));
    Y.applyUpdate(mine.doc, Y.encodeStateAsUpdate(theirs.doc));
    Y.applyUpdate(theirs.doc, Y.encodeStateAsUpdate(mine.doc));
    expect(texts(mine)).toEqual(["omega beta delta"]);
    expect(texts(theirs)).toEqual(["omega beta delta"]);
  });

  it("keeps both texts when the same words changed meanwhile", () => {
    const live = load([words("ship on Monday")]);
    const node = live.read()[0];
    const part = draft(node);
    edit(live, (text) => text.replace("Monday", "Friday"));
    const result = saveDraft(
      live.fragment,
      { node, below: false },
      part,
      "ship on Sunday",
    );
    expect(result).toBe("both");
    expect(texts(live)).toEqual(["ship on Friday", "ship on Sunday"]);
  });

  it("does not lose text written for a part someone deleted", () => {
    const live = load([words("first"), words("second")]);
    const node = live.read()[0];
    const part = draft(node);
    removePart(live.fragment, node);
    const result = saveDraft(
      live.fragment,
      { node, below: false },
      part,
      "first, rewritten",
    );
    expect(result).toBe("both");
    expect(texts(live)).toEqual(["second", "first, rewritten"]);
  });

  it.each([
    ["before them", "the", "a very", "quick brown"],
    ["inside them", "quick", "quick dark", "quick dark brown"],
  ])(
    "keeps a comment on its words after an edit %s",
    async (_, from, to, marked) => {
      const live = load([words("the quick brown fox")]);
      await comment(live, 4, 15);
      expect(commented(live, "thread-1")).toBe("quick brown");
      edit(live, (text) => text.replace(from, to));
      expect(commented(live, "thread-1")).toBe(marked);
    },
  );

  it("drops a comment whose words were deleted instead of moving it", async () => {
    const live = load([words("the cat sat near the cat")]);
    await comment(live, 4, 7);
    edit(live, (text) => text.replace("cat ", ""));
    expect(texts(live)).toEqual(["the sat near the cat"]);
    expect(commented(live, "thread-1")).toBe("");
  });

  it("keeps a reference beside the edit with all its attributes", () => {
    const attrs = {
      contextType: "file",
      id: "file-1",
      label: "notes.md",
      path: "/work/notes.md",
      relPath: "notes.md",
    };
    const live = load([
      {
        type: "paragraph",
        content: [
          { type: "text", text: "read " },
          { type: "mention", attrs },
          { type: "text", text: " today" },
        ],
      },
    ]);
    edit(live, (text) => text.replace("today", "tomorrow"));
    expect(every(live.read()[0], "mention").map((node) => node.attrs)).toEqual([
      attrs,
    ]);
    expect(nodeText(live.read()[0])).toContain("tomorrow");
  });

  it("keeps a stored picture's hash when the words around it change", () => {
    const attrs = {
      src: "./images/diagram.png",
      alt: "diagram",
      attachmentHash: "a".repeat(64),
      mediaType: "image/png",
    };
    const live = load([
      {
        type: "blockquote",
        content: [words("see below"), { type: "image", attrs }],
      },
    ]);
    edit(live, (text) => text.replace("below", "here"));
    expect(every(live.read()[0], "image").map((node) => node.attrs)).toEqual([
      attrs,
    ]);
    expect(nodeText(live.read()[0])).toContain("see here");
  });

  it("turns a paragraph into a heading", () => {
    const live = load([words("Goals")]);
    edit(live, (text) => `## ${text}`);
    expect(live.read().map((node) => [node.type, node.attrs?.level])).toEqual([
      ["heading", 2],
    ]);
  });

  it("splits a paragraph into two in place", () => {
    const live = load([words("one two"), words("after")]);
    edit(live, () => "one\n\ntwo");
    expect(texts(live)).toEqual(["one", "two", "after"]);
  });

  it("leaves one empty paragraph when the only part is emptied", () => {
    const live = load([words("gone")]);
    edit(live, () => "");
    expect(live.read().map((node) => [node.type, nodeText(node)])).toEqual([
      ["paragraph", ""],
    ]);
  });

  it("drops an empty last list item without breaking the list", () => {
    const live = load([
      { type: "bulletList", content: [item("one"), item("two")] },
    ]);
    edit(live, (text) => `${text}\n- `);
    const [list, ...rest] = live.read();
    expect(rest).toEqual([]);
    expect(list.type).toBe("bulletList");
    expect(list.content?.map(nodeText)).toEqual(["one", "two"]);
  });

  it.each(["- x", "1. x", "# x", "> x"])(
    "keeps a paragraph reading %s a paragraph",
    (typed) => {
      const live = load([words(typed)]);
      edit(live, (text) => `${text}y`);
      expect(live.read().map((node) => [node.type, nodeText(node)])).toEqual([
        ["paragraph", `${typed}y`],
      ]);
    },
  );
});

describe("the text of a part", () => {
  it("is not offered for a picture or a table with merged cells", () => {
    const merged: JsonContent = {
      type: "table",
      content: [
        {
          type: "tableRow",
          content: [
            {
              type: "tableCell",
              attrs: { colspan: 2 },
              content: [words("wide")],
            },
          ],
        },
      ],
    };
    expect(draftOf({ type: "image", attrs: { src: "./a.png" } })).toBeNull();
    expect(draftOf(load([merged]).read()[0])).toBeNull();
  });

  it.each(["snake_case", "Array<T>"])("shows %s without escapes", (typed) => {
    expect(draft(load([words(typed)]).read()[0]).text).toBe(typed);
  });

  it("keeps the escapes that stop typed signs becoming italic", () => {
    const live = load([words("*x*")]);
    expect(draft(live.read()[0]).text).not.toBe("*x*");
    edit(live, (text) => `${text} y`);
    expect(texts(live)).toEqual(["*x* y"]);
  });
});

describe("removing a part", () => {
  it("puts it back where it was on undo", () => {
    const live = load([words("one"), words("two"), words("three")]);
    const undo = removePart(live.fragment, live.read()[1]);
    expect(texts(live)).toEqual(["one", "three"]);
    undo?.(live.fragment);
    expect(texts(live)).toEqual(["one", "two", "three"]);
  });
});

describe("adding a picture", () => {
  const attrs = {
    src: "./images/photo.png",
    alt: "photo",
    attachmentHash: "b".repeat(64),
    mediaType: "image/png",
  };
  const parts = (live: Live): string[] =>
    live.read().map((node) => `${node.type}:${nodeText(node)}`);

  it("puts it below the named part", () => {
    const live = load([words("one"), words("two")]);
    insertPicture(live.fragment, live.read()[0], attrs);
    expect(parts(live)).toEqual([
      "paragraph:one",
      "image:photo",
      "paragraph:two",
    ]);
  });

  it.each([
    ["no part is named", false],
    ["the named part was removed", true],
  ])("puts it at the end when %s", (_, removed) => {
    const live = load([words("one"), words("two")]);
    const first = live.read()[0];
    if (removed) removePart(live.fragment, first);
    insertPicture(live.fragment, removed ? first : null, attrs);
    expect(parts(live).slice(-2)).toEqual(["paragraph:two", "image:photo"]);
  });

  it("keeps an empty line at the target after it", () => {
    const live = load([words("one"), { type: "paragraph" }, words("two")]);
    insertPicture(live.fragment, live.read()[1], attrs);
    expect(parts(live)).toEqual([
      "paragraph:one",
      "image:photo",
      "paragraph:",
      "paragraph:two",
    ]);
  });

  it("can be taken out again without undoing another person's edit", () => {
    const mine = load([words("one")]);
    const picture = insertPicture(mine.fragment, null, attrs);
    const theirs = copyOf(mine);
    edit(theirs, (text) => `${text} more`);
    Y.applyUpdate(mine.doc, Y.encodeStateAsUpdate(theirs.doc));
    removePart(mine.fragment, picture);
    expect(parts(mine)).toEqual(["paragraph:one more"]);
  });

  it("reaches another open document with what names its bytes", () => {
    const mine = load([words("one")]);
    const theirs = copyOf(mine);
    insertPicture(mine.fragment, null, attrs);
    Y.applyUpdate(theirs.doc, Y.encodeStateAsUpdate(mine.doc));
    expect(theirs.read()[1].attrs).toEqual(attrs);
  });
});
