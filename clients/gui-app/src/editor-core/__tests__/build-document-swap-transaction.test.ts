import {
  Schema,
  type Mark,
  type Node as ProseMirrorNode,
} from "@tiptap/pm/model";
import {
  EditorState,
  Plugin,
  TextSelection,
  type Transaction,
} from "@tiptap/pm/state";
import { AddMarkStep, RemoveMarkStep, ReplaceStep } from "@tiptap/pm/transform";
import { describe, expect, it } from "vitest";
import { buildDocumentSwapTransaction } from "../build-document-swap-transaction";

const schema = new Schema({
  nodes: {
    doc: { content: "block+" },
    paragraph: { group: "block", content: "inline*" },
    section: {
      group: "block",
      content: "block+",
      attrs: { kind: { default: null } },
    },
    text: { group: "inline" },
    inlineBox: { inline: true, group: "inline", content: "text*" },
    chip: {
      inline: true,
      group: "inline",
      atom: true,
      attrs: { value: { default: null } },
    },
  },
  marks: { strong: {}, link: { attrs: { href: {} } } },
});

function paragraph(text: string): ProseMirrorNode {
  return schema.node("paragraph", null, text === "" ? [] : [schema.text(text)]);
}

function doc(
  ...blocks: readonly (string | ProseMirrorNode)[]
): ProseMirrorNode {
  return schema.node(
    "doc",
    null,
    blocks.map((block) =>
      typeof block === "string" ? paragraph(block) : block,
    ),
  );
}

function textStart(body: ProseMirrorNode, index: number): number {
  return body.resolve(0).posAtIndex(index) + 1;
}

function swap(before: ProseMirrorNode, after: ProseMirrorNode): Transaction {
  const state = EditorState.create({ doc: before });
  const transaction = buildDocumentSwapTransaction(state, after);
  expect(state.apply(transaction).doc.eq(after)).toBe(true);
  return transaction;
}

describe("buildDocumentSwapTransaction", () => {
  it("keeps explicit empty marks at a proven caret but not across deleted text", () => {
    const before = doc("red alpha blue");
    const state = EditorState.create({
      doc: before,
      selection: TextSelection.create(before, 5),
      storedMarks: [],
    });
    expect(
      buildDocumentSwapTransaction(state, doc("prefix red alpha blue"))
        .storedMarks,
    ).toEqual([]);
    const bold = state.apply(
      state.tr.setStoredMarks([schema.marks.strong.create()]),
    );
    expect(
      buildDocumentSwapTransaction(bold, doc("red replacement blue"))
        .storedMarks,
    ).toBeNull();
  });
  it("returns a metadata-only transaction for an equal projection", () => {
    const transaction = swap(doc("repeat", "repeat"), doc("repeat", "repeat"));
    expect(transaction.steps).toHaveLength(0);
    expect(transaction.getMeta("addToHistory")).toBe(false);
  });

  it("applies several gaps in one transaction and maps the existing selection", () => {
    const kept = "keep this long untouched text";
    const before = doc("lead", "old start", kept, "old end", "tail");
    const after = doc("lead", "longer opening", kept, "longer closing", "tail");
    const applied: Transaction[] = [];
    const plugin = new Plugin<number>({
      state: {
        init: () => 0,
        apply: (transaction, value) => {
          applied.push(transaction);
          return value + 1;
        },
      },
    });
    const start = textStart(before, 2);
    const state = EditorState.create({
      doc: before,
      plugins: [plugin],
      selection: TextSelection.create(before, start + 7, start),
    });

    const transaction = buildDocumentSwapTransaction(state, after);
    expect(applied).toEqual([]);
    expect(transaction.steps.length).toBeGreaterThan(1);

    const installed = state.applyTransaction(transaction).state;
    const mappedStart = textStart(after, 2);
    expect(applied).toEqual([transaction]);
    expect(installed.doc.eq(after)).toBe(true);
    expect(installed.selection.anchor).toBe(mappedStart + 7);
    expect(installed.selection.head).toBe(mappedStart);
    expect(transaction.mapping.map(textStart(before, 4))).toBe(
      textStart(after, 4),
    );
  });

  it("preserves a unique middle word, its endpoints and its caret between two edits", () => {
    const before = doc("left Alpha right");
    const after = doc("north Alpha south");
    const from = textStart(before, 0) + "left ".length;
    const mapped = textStart(after, 0) + "north ".length;
    const state = EditorState.create({
      doc: before,
      selection: TextSelection.create(before, from + 2),
    });
    const transaction = buildDocumentSwapTransaction(state, after);
    const installed = state.apply(transaction);

    expect(transaction.steps).toHaveLength(2);
    expect(installed.doc.eq(after)).toBe(true);
    expect(installed.selection.head).toBe(mapped + 2);
    expect(transaction.mapping.mapResult(from, 1)).toMatchObject({
      pos: mapped,
      deleted: false,
    });
    expect(transaction.mapping.mapResult(from + 5, -1)).toMatchObject({
      pos: mapped + 5,
      deleted: false,
    });
  });

  it("can preserve repeated interior words when both surrounding words change", () => {
    const before = doc("left  Alpha  Alpha  right");
    const after = doc("north  Alpha  Alpha  south");
    const transaction = swap(before, after);

    expect(transaction.mapping.mapResult(9)).toMatchObject({
      pos: 10,
      deleted: false,
    });
    expect(transaction.mapping.mapResult(16)).toMatchObject({
      pos: 17,
      deleted: false,
    });
  });

  it("uses matching repeated neighbours and keeps the prefix when text ends overlap", () => {
    const before = doc("", "aba", "");
    const after = doc("", "aaba", "");
    const transaction = swap(before, after);
    const insertion = textStart(before, 1) + 1;

    expect(transaction.steps).toHaveLength(1);
    expect(transaction.mapping.mapResult(insertion, -1)).toMatchObject({
      pos: insertion,
      deleted: false,
    });
    expect(transaction.mapping.mapResult(insertion, 1)).toMatchObject({
      pos: insertion + 1,
      deleted: false,
    });
  });

  it.each([
    ["leading", "\u{1F601}"],
    ["trailing", "\u{1FA00}"],
  ])(
    "maps the caret after a changed code point sharing a %s surrogate",
    (_side, replacement) => {
      const before = doc("lead", "left \u{1F600} right", "tail");
      const after = doc("lead", `left ${replacement} right`, "tail");
      const transaction = swap(before, after);
      const emoji = textStart(before, 1) + "left ".length;

      expect(transaction.mapping.mapResult(emoji + 2, 1)).toMatchObject({
        pos: emoji + 2,
        deleted: false,
      });
    },
  );

  it("compares attribute values for equal anchors and keeps unchanged inline marks", () => {
    const lead = (value: Record<string, number>) =>
      schema.node("paragraph", null, [schema.node("chip", { value })]);
    const line = (value: string) =>
      schema.node("paragraph", null, [
        schema.text("prefix "),
        schema.node("chip", { value }),
        schema.text(" tag", [schema.mark("strong")]),
      ]);
    const before = doc(lead({ a: 1, b: 2 }), line("old"), "tail");
    const after = doc(lead({ b: 2, a: 1 }), line("new"), "tail");
    const transaction = swap(before, after);
    const chip = textStart(before, 1) + "prefix ".length;

    expect(transaction.mapping.mapResult(chip, 1).deleted).toBe(false);
    expect(transaction.mapping.mapResult(chip, -1).deleted).toBe(false);
    expect(transaction.mapping.mapResult(chip + 2).deleted).toBe(false);
  });

  it("keeps an inline atom between text edits and updates its mark", () => {
    const line = (first: string, last: string, marks: readonly Mark[]) =>
      doc(
        schema.node("paragraph", null, [
          schema.text(first),
          schema.node("chip", { value: "kept" }, undefined, marks),
          schema.text(last),
        ]),
      );
    const before = line("left ", " right", []);
    const after = line("north ", " south", [schema.mark("strong")]);
    const transaction = swap(before, after);

    expect(transaction.mapping.mapResult(6, 1)).toMatchObject({
      pos: 7,
      deleted: false,
    });
    expect(transaction.mapping.mapResult(7, -1)).toMatchObject({
      pos: 8,
      deleted: false,
    });
  });

  it("keeps the selection when adding Bold over part of a text node", () => {
    const before = doc("prefix label suffix");
    const after = doc(
      schema.node("paragraph", null, [
        schema.text("prefix "),
        schema.text("label", [schema.mark("strong")]),
        schema.text(" suffix"),
      ]),
    );
    const from = textStart(before, 0) + "prefix ".length;
    const to = from + "label".length;
    const selection = TextSelection.create(before, from, to);
    const state = EditorState.create({ doc: before, selection });
    const transaction = buildDocumentSwapTransaction(state, after);
    const installed = state.apply(transaction);

    expect(transaction.steps).toEqual([
      new AddMarkStep(from, to, schema.mark("strong")),
    ]);
    expect(installed.doc.eq(after)).toBe(true);
    expect(installed.selection.from).toBe(from);
    expect(installed.selection.to).toBe(to);
  });

  it("updates an href and preserves both endpoints of the linked label", () => {
    const body = (href: string) =>
      doc(
        schema.node("paragraph", null, [
          schema.text("label", [schema.mark("link", { href })]),
          schema.text(" suffix"),
        ]),
      );
    const before = body("#old");
    const transaction = swap(before, body("#peer"));
    const from = textStart(before, 0);
    const to = from + "label".length;

    expect(transaction.steps).toEqual([
      new RemoveMarkStep(from, to, schema.mark("link", { href: "#old" })),
      new AddMarkStep(from, to, schema.mark("link", { href: "#peer" })),
    ]);
    expect(transaction.mapping.mapResult(from, 1)).toMatchObject({
      pos: from,
      deleted: false,
    });
    expect(transaction.mapping.mapResult(to, -1)).toMatchObject({
      pos: to,
      deleted: false,
    });
  });

  it("remaps marks on both kept ends around one text replacement", () => {
    const strong = schema.mark("strong");
    const before = doc(
      schema.node("paragraph", null, [
        schema.text("left ", [strong]),
        schema.text("old right"),
      ]),
    );
    const after = doc(
      schema.node("paragraph", null, [
        schema.text("left longer "),
        schema.text("right", [strong]),
      ]),
    );
    const transaction = swap(before, after);
    const start = textStart(before, 0);
    const oldSuffix = start + "left old ".length;
    const newSuffix = start + "left longer ".length;

    expect(transaction.steps.map((step) => step.constructor)).toEqual([
      ReplaceStep,
      RemoveMarkStep,
      AddMarkStep,
    ]);
    expect(
      transaction.mapping.mapResult(start + "left o".length).deletedAcross,
    ).toBe(true);
    expect(transaction.mapping.mapResult(oldSuffix, 1)).toMatchObject({
      pos: newSuffix,
      deleted: false,
    });
  });

  it("keeps unchanged prefixes in adjacent edited blocks", () => {
    const before = doc("lead", "left stays", "right stays", "tail");
    const after = doc("lead", "left changes", "right changes", "tail");
    const transaction = swap(before, after);

    for (const index of [1, 2]) {
      expect(
        transaction.mapping.mapResult(textStart(before, index) + 1),
      ).toMatchObject({
        pos: textStart(after, index) + 1,
        deleted: false,
      });
    }
  });

  it("does not map the old interior of reordered blocks onto the new order", () => {
    const before = doc("lead", "first", "second", "tail");
    const transaction = swap(before, doc("lead", "second", "first", "tail"));

    for (const index of [1, 2]) {
      expect(
        transaction.mapping.mapResult(textStart(before, index) + 1)
          .deletedAcross,
      ).toBe(true);
    }
  });

  it("keeps equal duplicate blocks at the ends before looking for unique anchors", () => {
    const before = doc("repeat", "old", "old", "repeat");
    const after = doc("repeat", "new", "repeat");
    const transaction = swap(before, after);

    expect(transaction.steps).toHaveLength(1);
    expect(transaction.doc.firstChild).toBe(before.firstChild);
    expect(transaction.doc.lastChild).toBe(before.lastChild);
    expect(
      transaction.mapping.mapResult(textStart(before, 2)).deletedAcross,
    ).toBe(true);
  });

  it.each([
    ["sole", [], []],
    ["leading", [], ["tail"]],
    ["trailing", ["lead"], []],
  ])(
    "keeps an insertion in a %s textblock bounded by a document edge",
    (_case, lead, tail) => {
      const before = doc(...lead, "Alpha", ...tail);
      const after = doc(...lead, "Alxpha", ...tail);
      const transaction = swap(before, after);
      const insertion = textStart(before, lead.length) + "Al".length;

      expect(transaction.steps).toHaveLength(1);
      expect(transaction.mapping.mapResult(insertion, -1)).toMatchObject({
        pos: insertion,
        deleted: false,
      });
      expect(transaction.mapping.mapResult(insertion, 1)).toMatchObject({
        pos: insertion + 1,
        deleted: false,
      });
    },
  );

  it("maps a space inserted inside a linked word without losing either endpoint", () => {
    const mark = schema.mark("link", { href: "#seed" });
    const linked = (text: string) =>
      doc(schema.node("paragraph", null, [schema.text(text, [mark])]));
    const before = linked("Alpha");
    const transaction = swap(before, linked("Al pha"));
    const from = textStart(before, 0);

    expect(transaction.mapping.mapResult(from, 1)).toMatchObject({
      pos: from,
      deleted: false,
    });
    expect(transaction.mapping.mapResult(from + 5, -1)).toMatchObject({
      pos: from + 6,
      deleted: false,
    });
    expect(transaction.mapping.mapResult(from + 2, 1)).toMatchObject({
      pos: from + 3,
      deleted: false,
    });
  });

  it.each(["Bravo", "Beta"])(
    "replaces the whole word when editing Alpha into %s",
    (replacement) => {
      const before = doc("Alpha");
      const transaction = swap(before, doc(replacement));
      const from = textStart(before, 0);
      const to = from + "Alpha".length;

      expect(transaction.mapping.mapResult(from, 1).deleted).toBe(true);
      expect(transaction.mapping.mapResult(to, -1).deleted).toBe(true);
    },
  );

  it("can preserve the first equal occurrence when a duplicate block disappears", () => {
    const before = doc("lead", "Alpha", "Alpha", "tail");
    const transaction = swap(before, doc("lead", "Alpha", "tail"));

    expect(
      transaction.mapping.mapResult(textStart(before, 1) + 2).deleted,
    ).toBe(false);
    expect(
      transaction.mapping.mapResult(textStart(before, 2) + 2).deletedAcross,
    ).toBe(true);
  });

  it("recurses through matching containers and maps edits in separate nested gaps", () => {
    const outline = (first: string, last: string) =>
      doc(
        schema.node("section", null, [
          schema.node("section", null, [paragraph(first)]),
          paragraph("keep"),
          paragraph(last),
        ]),
      );
    const before = outline("Alpha", "some old text");
    const after = outline("Alxpha", "some new text");
    const transaction = swap(before, after);
    const first = before.resolve(3).start();
    const insertion = first + "Al".length;
    const kept = first + "Alpha".length + 3;
    const last = kept + "keep".length + 2;

    expect(transaction.steps).toHaveLength(2);
    expect(transaction.mapping.mapResult(insertion)).toMatchObject({
      pos: insertion + 1,
      deleted: false,
    });
    expect(transaction.mapping.mapResult(kept)).toMatchObject({
      pos: kept + 1,
      deleted: false,
    });
    expect(
      transaction.mapping.mapResult(last + "some o".length).deletedAcross,
    ).toBe(true);
    expect(transaction.doc.firstChild?.child(1)).toBe(
      before.firstChild?.child(1),
    );
  });

  it("replaces changed words inside separate nested blocks without deleting the container", () => {
    const body = (first: string, second: string) =>
      doc(schema.node("section", null, [paragraph(first), paragraph(second)]));
    const before = body("same old", "another old");
    const transaction = swap(before, body("same new", "another new"));

    expect(transaction.mapping.mapResult(0).deleted).toBe(false);
    expect(
      transaction.mapping.mapResult(2 + "same o".length).deletedAcross,
    ).toBe(true);
    expect(
      transaction.mapping.mapResult(
        paragraph("same old").nodeSize + 2 + "another o".length,
      ).deletedAcross,
    ).toBe(true);
  });

  it("sets attributes on a kept same-type container and maps its child edit", () => {
    const body = (kind: string, text: string) =>
      doc(schema.node("section", { kind }, [paragraph(text)]));
    const before = body("old", "Alpha");
    const transaction = swap(before, body("new", "Alxpha"));

    expect(transaction.steps).toHaveLength(2);
    expect(transaction.mapping.mapResult(0, 1)).toMatchObject({
      pos: 0,
      deleted: false,
    });
    expect(transaction.mapping.mapResult(4, 1)).toMatchObject({
      pos: 5,
      deleted: false,
    });
  });

  it("replaces a differently typed child even when it contains equal text", () => {
    const before = doc(schema.node("section", null, [paragraph("same text")]));
    const transaction = swap(before, doc("same text"));

    expect(transaction.mapping.mapResult(2).deletedAcross).toBe(true);
  });

  it("keeps the text around a changed inline container", () => {
    const body = (text: string) =>
      doc(
        schema.node("paragraph", null, [
          schema.text("left "),
          schema.node("inlineBox", null, [schema.text(text)]),
          schema.text(" right"),
        ]),
      );
    const before = body("some old text");
    const transaction = swap(before, body("some new text"));
    const box = textStart(before, 0) + "left ".length;
    const afterBox = box + before.child(0).child(1).nodeSize;

    expect(transaction.steps).toHaveLength(1);
    expect(transaction.mapping.mapResult(box, -1).deleted).toBe(false);
    expect(
      transaction.mapping.mapResult(box + 1 + "some o".length).deletedAcross,
    ).toBe(true);
    expect(transaction.mapping.mapResult(afterBox, 1).deleted).toBe(false);
  });

  it("widens a partial wrapper change while keeping a separate text change mapped", () => {
    const before = doc(
      "prefix",
      "content to wrap",
      "retained heading before old",
      "suffix",
    );
    const after = doc(
      "prefix",
      schema.node("section", null, [paragraph("content to wrap")]),
      "retained heading before new",
      "suffix",
    );
    const transaction = swap(before, after);

    expect(transaction.steps).toHaveLength(2);
    expect(transaction.steps.at(-1)).toMatchObject({
      from: before.child(0).nodeSize,
      to: before.child(0).nodeSize + before.child(1).nodeSize,
    });
    expect(
      transaction.mapping.mapResult(textStart(before, 2) + 3),
    ).toMatchObject({
      pos: textStart(after, 2) + 3,
      deleted: false,
    });
  });

  it("rejects a schema-invalid successor without applying anything", () => {
    const before = doc("source");
    const state = EditorState.create({ doc: before });
    expect(() =>
      buildDocumentSwapTransaction(state, schema.topNodeType.create()),
    ).toThrow("Invalid content for node doc");
    expect(state.doc).toBe(before);
  });
});
