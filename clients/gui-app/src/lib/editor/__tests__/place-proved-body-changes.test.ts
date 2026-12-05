import { describe, expect, it } from "vitest";
import { Schema, type Node as ProseMirrorNode } from "@tiptap/pm/model";
import { Transform } from "@tiptap/pm/transform";
import { artifactDocumentBundle } from "@/editor-core/artifact-document-bundle";
import { placeProvedBodyChanges } from "../place-uncovered-body-changes";

const { schema } = artifactDocumentBundle;

interface Run {
  readonly text: string;
  readonly bold: boolean;
}

/** Paragraphs of text; a paragraph given as runs has each run's formatting. */
function body(
  ...paragraphs: readonly (string | readonly Run[])[]
): ProseMirrorNode {
  return schema.topNodeType.createChecked(
    null,
    paragraphs.map((paragraph) =>
      schema.nodes.paragraph.createChecked(
        null,
        (typeof paragraph === "string"
          ? [{ text: paragraph, bold: false }]
          : paragraph
        )
          .filter(({ text }) => text !== "")
          .map(({ text, bold }) =>
            schema.text(text, bold ? [schema.marks.bold.create()] : []),
          ),
      ),
    ),
  );
}

function place(
  base: ProseMirrorNode,
  local: ProseMirrorNode,
  seed: ProseMirrorNode,
): ProseMirrorNode {
  const placement = placeProvedBodyChanges(base, local, seed, "by-word");
  expect(placement.unplaced).toEqual([]);
  const transform = new Transform(seed);
  for (const step of placement.steps) transform.step(step);
  return transform.doc;
}

const numbered = (count: number, prefix: string): string =>
  Array.from({ length: count }, (_, at) => `${prefix}${String(at)}`).join(" ");

const bold = (text: string): Run => ({ text, bold: true });
const plain = (text: string): Run => ({ text, bold: false });

describe("a change made on text the copy holds", () => {
  it("places attribute edits on uniquely matched authored nodes after a peer reorder", () => {
    const custom = new Schema({
      nodes: {
        doc: { content: "widget+" },
        widget: {
          group: "block",
          atom: true,
          attrs: { name: { default: "" }, value: { default: "" } },
        },
        text: {},
      },
    });
    const widget = (name: string, value: string) =>
      custom.nodes.widget.create({ name, value });
    const make = (...nodes: ProseMirrorNode[]) =>
      custom.nodes.doc.create(null, nodes);
    const base = make(widget("a", "old"), widget("b", "old"));
    const local = make(widget("a", "new"), widget("b", "new"));
    const seed = make(widget("b", "old"), widget("a", "old"));
    const placement = placeProvedBodyChanges(base, local, seed, {
      combining: "by-word",
      sameAuthoredNodes: [true, true],
    });
    expect(placement.unplaced).toEqual([]);
    const transform = new Transform(seed);
    for (const step of placement.steps) transform.step(step);
    expect(transform.doc.toJSON()).toEqual(
      make(widget("b", "new"), widget("a", "new")).toJSON(),
    );
  });
  it.each([
    {
      label: "typing at the place of a saved insertion follows it",
      base: ["one two"],
      local: ["one two mine"],
      seed: ["one two saved"],
      placed: ["one two saved mine"],
    },
    {
      label: "new paragraphs at one place stand saved first",
      base: ["the end"],
      local: ["my first", "my second", "the end"],
      seed: ["saved", "the end of it"],
      placed: ["saved", "my first", "my second", "the end of it"],
    },
    {
      label: "a correction and a saved deletion in neighbouring words",
      base: ["b   vdab vd   b"],
      local: ["b   vdab the vd   b"],
      seed: ["b   vd   b"],
      placed: ["b   the vd   b"],
    },
    {
      label: "a deletion between repeated words",
      base: ["vd vda vda vdb x"],
      local: ["vd vda vdb x"],
      seed: ["vd vda vda vdb vdb x"],
      placed: ["vd vda vdb vdb x"],
    },
    {
      label: "a paragraph joined to a deleted one is still found",
      base: ["a the vda vdb", "xy x"],
      local: ["the vda vdb"],
      seed: ["a the vda saved vdb", "xy x"],
      placed: ["the vda saved vdb"],
    },
    {
      label: "the same words replaced by two texts keep both lines",
      base: ["one two three"],
      local: ["one mine three"],
      seed: ["one saved three"],
      placed: ["one saved three", "one mine three"],
    },
  ])("$label", ({ base, local, seed, placed }) => {
    expect(
      place(body(...base), body(...local), body(...seed)).toJSON(),
    ).toEqual(body(...placed).toJSON());
  });

  const prefix = numbered(501, "word");
  it.each([
    { label: "plain", start: plain(prefix) },
    { label: "bold", start: bold(prefix) },
  ])(
    "a word deleted after 501 $label words stays deleted, in its one paragraph",
    ({ start }) => {
      const placed = place(
        body([start, plain(" red blue")]),
        body([start, plain(" blue")]),
        body([plain("remote "), start, plain(" red blue")]),
      );
      expect(placed.toJSON()).toEqual(
        body([plain("remote "), start, plain(" blue")]).toJSON(),
      );
    },
  );

  it("changes at both ends of a long paragraph leave the saved one between them", () => {
    const first = numbered(900, "a");
    const second = numbered(900, "b");
    const placed = place(
      body(`red ${first} ${second} blue`),
      body(`${first} ${second} blue mine`),
      body(`red ${first} saved ${second} blue`),
    );
    expect(placed.toJSON()).toEqual(
      body(`${first} saved ${second} blue mine`).toJSON(),
    );
  });
});
