import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { expect, it } from "vitest";
import {
  BodyChangeLog,
  blocksOf,
  copyHoldsChanges,
} from "../body-change-in-copy";
import { artifactProofSchema as schema } from "../worker/artifact-replay-schema";

/** A paragraph has one line and a list one for each item. A divider has none. */
interface Block {
  readonly id: number;
  readonly kind: "paragraph" | "list" | "divider";
  readonly lines: readonly string[];
  readonly bold: boolean;
}

type Body = readonly Block[];
type Change = (body: Body) => Body;

function documentOf(body: Body): ProseMirrorNode {
  const paragraph = (line: string, bold: boolean) =>
    schema.node(
      "paragraph",
      null,
      line === "" ? [] : [schema.text(line, bold ? [schema.mark("bold")] : [])],
    );
  const blocks = body.map(({ kind, lines, bold }) => {
    if (kind === "divider") return schema.node("horizontalRule");
    if (kind === "paragraph") return paragraph(lines[0], bold);
    return schema.node(
      "bulletList",
      null,
      lines.map((line) =>
        schema.node("listItem", null, [paragraph(line, bold)]),
      ),
    );
  });
  return schema.node(
    "doc",
    null,
    blocks.length === 0 ? [paragraph("", false)] : blocks,
  );
}

/**
 * What a reader sees in a body: each word, whether it is bold, and which items
 * stand together in a list. Every word is written once in a run, so a fact is
 * there or not, whatever blocks it stands in.
 */
function factsOf(body: Body): ReadonlySet<string> {
  return new Set(
    body.flatMap(({ kind, lines, bold }) => [
      ...(kind === "divider" ? ["a divider"] : []),
      ...lines
        .flatMap((line) => line.split(" "))
        .filter((word) => word !== "")
        .map((word) => `${word} in a ${kind}, bold: ${String(bold)}`),
      ...lines.slice(1).map((line, at) => `${lines[at]} | ${line} in one list`),
    ]),
  );
}

/** Numbers below `limit`, the same ones in every run. */
function randomFrom(seed: number): (limit: number) => number {
  let state = seed;
  return (limit) => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return Math.floor((((mixed ^ (mixed >>> 14)) >>> 0) / 2 ** 32) * limit);
  };
}

function randomBody(random: (limit: number) => number): Body {
  const divider = random(8);
  return Array.from({ length: 2 + random(5) }, (_, id): Block => {
    const bold = random(4) === 0;
    if (id === divider) return { id, kind: "divider", lines: [], bold: false };
    if (random(4) > 0)
      return { id, kind: "paragraph", lines: [`a${id} b${id}`], bold };
    const lines = Array.from(
      { length: 1 + random(3) },
      (_x, at) => `i${id}x${at}`,
    );
    return { id, kind: "list", lines, bold };
  });
}

/** One edit of a block that is in `body`, with `word` as what it writes. */
function randomChange(
  body: Body,
  word: string,
  id: number,
  random: (limit: number) => number,
): Change {
  const target = body[random(body.length)];
  const line = random(Math.max(target.lines.length, 1));
  const edit =
    (change: (block: Block) => readonly Block[]): Change =>
    (current) =>
      current.flatMap((block) =>
        block.id === target.id ? change(block) : [block],
      );
  const editLines = (change: (lines: readonly string[]) => readonly string[]) =>
    edit((block) => {
      const lines = change(block.lines);
      return lines.length === 0 ? [] : [{ ...block, lines }];
    });
  const added: Block = { id, kind: "paragraph", lines: [word], bold: false };
  const changes: readonly Change[] = [
    edit(() => []),
    edit((block) => [block, added]),
    edit((block) => [
      { ...block, bold: !block.bold && block.lines.length > 0 },
    ]),
    ...(target.kind === "divider"
      ? []
      : [
          editLines((lines) =>
            lines.map((text, at) => (at === line ? `${text} ${word}` : text)),
          ),
          editLines((lines) =>
            lines.map((text, at) =>
              at === line ? text.split(" ").slice(1).join(" ") : text,
            ),
          ),
        ]),
    ...(target.kind === "list"
      ? [
          editLines((lines) => lines.toSpliced(line, 0, word)),
          editLines((lines) => lines.toSpliced(line, 1)),
          edit((block) =>
            block.lines.length < 2
              ? [block]
              : [
                  { ...block, lines: block.lines.slice(0, 1) },
                  { ...block, id, lines: block.lines.slice(1) },
                ],
          ),
        ]
      : []),
  ];
  return changes[random(changes.length)];
}

/** Moves or rewrites a block, which only the other person does here. */
function randomMove(
  body: Body,
  word: string,
  random: (limit: number) => number,
): Change {
  const { id } = body[random(body.length)];
  const to = random(body.length);
  if (random(3) === 0)
    return (current) =>
      current.map((block) =>
        block.id === id && block.kind === "paragraph"
          ? { ...block, lines: [word] }
          : block,
      );
  return (current) => {
    const moved = current.filter((block) => block.id === id);
    return current
      .filter((block) => block.id !== id)
      .toSpliced(to, 0, ...moved);
  };
}

/**
 * Why a copy does not hold the window's edits: what they wrote and the copy
 * lacks, and what they removed and the copy shows.
 */
function missingIn(
  copy: Body,
  edits: readonly { readonly before: Body; readonly after: Body }[],
  whole: Body,
): readonly string[] {
  const shown = factsOf(copy);
  const confirmed = factsOf(whole);
  return edits.flatMap(({ before, after }) => {
    const was = factsOf(before);
    const is = factsOf(after);
    return [
      ...[...is]
        .filter((fact) => !was.has(fact) && confirmed.has(fact))
        .filter((fact) => !shown.has(fact))
        .map((fact) => `lacks ${fact}`),
      ...[...was]
        .filter((fact) => !is.has(fact) && !confirmed.has(fact))
        .filter((fact) => shown.has(fact))
        .map((fact) => `shows ${fact}`),
    ];
  });
}

it("never takes a copy without one of the window's changes for one that has them all", () => {
  const random = randomFrom(20261203);
  let held = 0;
  let lacking = 0;
  for (let run = 0; run < 6000; run += 1) {
    const base = randomBody(random);
    let whole = base;
    let others = base;
    const mine: Change[] = [];
    const edits: { readonly before: Body; readonly after: Body }[] = [];
    for (let count = 1 + random(2); count > 0 && whole.length > 0; count -= 1) {
      const change = randomChange(whole, `m${count}`, 100 + count, random);
      const after = change(whole);
      mine.push(change);
      edits.push({ before: whole, after });
      whole = after;
    }
    for (let count = random(4); count > 0 && others.length > 0; count -= 1)
      others = (
        random(2) === 0
          ? randomMove(others, `o${count}`, random)
          : randomChange(others, `o${count}`, 200 + count, random)
      )(others);
    const dropped = random(mine.length + 1);
    const copy = mine
      .filter((_, at) => at !== dropped)
      .reduce((body, change) => change(body), others);
    const log = new BodyChangeLog();
    for (const { before, after } of edits) {
      log.read(blocksOf(documentOf(before)), false);
      log.read(blocksOf(documentOf(after)), true);
    }
    const changes = log.changesIn(blocksOf(documentOf(whole)));
    const missing = missingIn(copy, edits, whole);
    if (missing.length > 0) lacking += 1;
    if (!copyHoldsChanges(changes, documentOf(copy))) continue;
    held += 1;
    expect({ run, base, edits, copy, missing }).toMatchObject({ missing: [] });
  }
  // Both kinds of copies were there in number, so the check above says something.
  expect(held).toBeGreaterThan(1000);
  expect(lacking).toBeGreaterThan(1000);
});
