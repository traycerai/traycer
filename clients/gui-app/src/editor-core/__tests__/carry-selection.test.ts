import { getSchema } from "@tiptap/core";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { NodeSelection, TextSelection } from "@tiptap/pm/state";
import StarterKit from "@tiptap/starter-kit";
import { describe, expect, it } from "vitest";
import { carrySelection } from "@/editor-core/carry-selection";

const schema = getSchema([StarterKit]);

/** One paragraph per line. `|` is a caret, or an end of a selection. */
function read(...lines: readonly string[]): {
  readonly doc: ProseMirrorNode;
  readonly marks: readonly number[];
} {
  const marks: number[] = [];
  let start = 0;
  const paragraphs = lines.map((line) => {
    const parts = line.split("|");
    let position = start + 1;
    for (const part of parts.slice(0, -1)) {
      position += part.length;
      marks.push(position);
    }
    const text = parts.join("");
    start += text.length + 2;
    return schema.node(
      "paragraph",
      null,
      text === "" ? [] : [schema.text(text)],
    );
  });
  return { doc: schema.node("doc", null, paragraphs), marks };
}

describe("carrySelection", () => {
  it.each([
    ["the same text", ["one", "two| three"], ["one", "two| three"]],
    [
      "words before it in its line",
      ["my own words|"],
      ["someone: my own words|"],
    ],
    [
      "words in an earlier paragraph, and after it",
      ["first", "second| line", "third"],
      ["first and more", "second| line", "third and more"],
    ],
    [
      "a new paragraph above, with its own words again",
      ["same", "same|"],
      ["other", "same", "same|"],
    ],
    [
      "a new paragraph immediately above it",
      ["|original", "end"],
      ["new", "|original", "end"],
    ],
    ["words right at it, which come after it", ["mine|"], ["mine| theirs"]],
    [
      "the text around it gone",
      ["keep", "this[is| gone] here", "end"],
      ["keep", "this| here", "end"],
    ],
    [
      "its whole paragraph gone",
      ["keep", "this is| gone", "end"],
      ["keep", "|end"],
    ],
    ["an emoji before it", ["a \u{1F600} b|"], ["a \u{1F680} b|"]],
  ])("keeps a caret at its place with %s", (_name, from, to) => {
    const before = read(...from);
    const after = read(...to);
    const carried = carrySelection(
      TextSelection.create(before.doc, before.marks[0]),
      before.doc,
      after.doc,
    );
    expect(carried.empty).toBe(true);
    expect(carried.head).toBe(after.marks[0]);
  });

  it("keeps a selection, its direction and only its own text", () => {
    const before = read("one |two three| four");
    const after = read("new", "one added at start |two three| plus four");
    const [from, to] = before.marks;
    const carried = carrySelection(
      TextSelection.create(before.doc, to, from),
      before.doc,
      after.doc,
    );
    expect([carried.anchor, carried.head]).toEqual([
      after.marks[1],
      after.marks[0],
    ]);
  });

  it("keeps a selected block", () => {
    const rule = schema.node("horizontalRule");
    const line = (text: string): ProseMirrorNode =>
      schema.node("paragraph", null, [schema.text(text)]);
    const before = schema.node("doc", null, [line("a"), rule, line("b")]);
    const after = schema.node("doc", null, [
      line("new"),
      line("a"),
      rule,
      line("b"),
    ]);
    const carried = carrySelection(
      NodeSelection.create(before, 3),
      before,
      after,
    );
    expect(carried).toBeInstanceOf(NodeSelection);
    expect(after.nodeAt(carried.from)?.type.name).toBe("horizontalRule");
  });

  it("keeps the caret in unchanged text after a large rewrite", () => {
    const long = (word: string): string => `${word} `.repeat(1500);
    const before = read(`${long("old")}fixed| suffix`);
    const after = read(`${long("replacement")}fixed| suffix`);
    const carried = carrySelection(
      TextSelection.create(before.doc, before.marks[0]),
      before.doc,
      after.doc,
    );
    expect(carried.head).toBe(after.marks[0]);
  });

  it("leaves a caret at the unique match between large rewritten passages", () => {
    const before = read(`${"aaa ".repeat(600)}|target| ${"bbb ".repeat(600)}`);
    const after = read(
      `${"ccc ".repeat(600)}more |target| ${"ddd ".repeat(600)}`,
    );
    const carried = carrySelection(
      TextSelection.create(before.doc, before.marks[0], before.marks[1]),
      before.doc,
      after.doc,
    );
    expect([carried.anchor, carried.head]).toEqual([
      after.marks[0],
      after.marks[0],
    ]);
    const caret = carrySelection(
      TextSelection.create(before.doc, before.marks[0] + 2),
      before.doc,
      after.doc,
    );
    expect(caret.head).toBe(after.marks[0] + 2);
  });

  it("collapses to a caret when the rewritten passage has two matches", () => {
    const before = read(`${"aaa ".repeat(600)}|target| ${"bbb ".repeat(600)}`);
    const after = read(
      `|${"ccc ".repeat(600)}target target ${"ddd ".repeat(600)}`,
    );
    const carried = carrySelection(
      TextSelection.create(before.doc, before.marks[0], before.marks[1]),
      before.doc,
      after.doc,
    );
    expect([carried.anchor, carried.head]).toEqual([
      after.marks[0],
      after.marks[0],
    ]);
  });

  it("collapses to a caret when the match is inside a different word", () => {
    const before = read(`${"aaa ".repeat(600)}|target| ${"bbb ".repeat(600)}`);
    const after = read(
      `|${"ccc ".repeat(600)}retargeted ${"ddd ".repeat(600)}`,
    );
    const [from, to] = before.marks;
    const range = carrySelection(
      TextSelection.create(before.doc, from, to),
      before.doc,
      after.doc,
    );
    const caret = carrySelection(
      TextSelection.create(before.doc, from + 2),
      before.doc,
      after.doc,
    );
    expect([range.anchor, range.head, caret.head]).toEqual([
      after.marks[0],
      after.marks[0],
      after.marks[0],
    ]);
  });
});
