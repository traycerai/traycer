import { describe, expect, it } from "vitest";
import { Schema, type Node as ProseMirrorNode } from "@tiptap/pm/model";
import { Transform, type Step } from "@tiptap/pm/transform";
import { artifactDocumentBundle } from "@/editor-core/artifact-document-bundle";
import {
  placeProvedBodyChangesWithCounterparts,
  placeUncoveredBodyChanges,
  placeUncoveredBodyChangesWithCounterparts,
} from "../place-uncovered-body-changes";

const schema = new Schema({
  nodes: {
    doc: { content: "block+" },
    paragraph: { group: "block", content: "inline*", toDOM: () => ["p", 0] },
    heading: {
      group: "block",
      content: "inline*",
      attrs: { level: { default: 1 } },
    },
    title: { group: "block", content: "inline*" },
    blockquote: { group: "block", content: "paragraph+" },
    text: { group: "inline" },
  },
  marks: {
    strong: { toDOM: () => ["strong", 0] },
  },
});

type TextPart = { readonly text: string; readonly strong?: boolean };

function paragraph(...parts: readonly TextPart[]): ProseMirrorNode {
  return schema.nodes.paragraph.create(
    null,
    parts.map(({ text, strong }) =>
      schema.text(text, strong ? [schema.marks.strong.create()] : undefined),
    ),
  );
}

function heading(level: number, text: string): ProseMirrorNode {
  return schema.nodes.heading.create({ level }, schema.text(text));
}

function blockquote(
  ...paragraphs: readonly ProseMirrorNode[]
): ProseMirrorNode {
  return schema.nodes.blockquote.create(null, paragraphs);
}

function doc(...paragraphs: readonly ProseMirrorNode[]): ProseMirrorNode {
  return schema.nodes.doc.create(null, paragraphs);
}

function textOf(node: ProseMirrorNode): string {
  return node.textBetween(0, node.content.size, "\n");
}

function replay(
  seed: ProseMirrorNode,
  steps: readonly Step[],
): ProseMirrorNode {
  const transform = new Transform(seed);
  for (const step of steps) transform.step(step);
  return transform.doc;
}

const artifactSchema = artifactDocumentBundle.schema;

describe("planner counterpart evidence", () => {
  it("maps an authored edit on an unchanged seed only with identity evidence", () => {
    const baseNode = paragraph({ text: "old" });
    const localNode = paragraph({ text: "new" });
    const seedNode = paragraph({ text: "old" });
    const base = doc(baseNode);
    const local = doc(localNode);
    const seed = doc(seedNode);
    const proved = placeUncoveredBodyChangesWithCounterparts(
      base,
      local,
      seed,
      (before, after) => before === baseNode && after === localNode,
    );
    const output = replay(seed, proved.steps);
    expect(proved.counterparts.get(output.child(0))).toBe(seedNode);
    const unproved = placeUncoveredBodyChangesWithCounterparts(
      base,
      local,
      seed,
      () => false,
    );
    expect(
      unproved.counterparts.has(replay(seed, unproved.steps).child(0)),
    ).toBe(false);
  });

  it("maps a successful word merge to its actual seeded paragraph", () => {
    const base = doc(paragraph({ text: "one two" }));
    const local = doc(paragraph({ text: "one two local" }));
    const seedNode = paragraph({ text: "one two peer" });
    const seed = doc(seedNode);
    const placed = placeProvedBodyChangesWithCounterparts(base, local, seed, {
      proof: "by-word",
      sameAuthoredNode: () => false,
    });
    const output = replay(seed, placed.steps);
    expect(textOf(output)).toContain("peer");
    expect(textOf(output)).toContain("local");
    expect(placed.counterparts.get(output.child(0))).toBe(seedNode);
  });

  it("does not infer a counterpart when authored identity is ambiguous", () => {
    const base = doc(paragraph({ text: "same" }), paragraph({ text: "same" }));
    const local = doc(
      paragraph({ text: "edited" }),
      paragraph({ text: "same" }),
    );
    const seed = doc(paragraph({ text: "same" }), paragraph({ text: "same" }));
    const placed = placeUncoveredBodyChangesWithCounterparts(
      base,
      local,
      seed,
      () => true,
    );
    expect(placed.counterparts.size).toBe(0);
  });

  it("maps each successful adjacent split-region word merge to its chosen seed", () => {
    const base = doc(
      paragraph({ text: "first" }),
      paragraph({ text: "second" }),
    );
    const local = doc(
      paragraph({ text: "first local" }),
      paragraph({ text: "second local" }),
    );
    const seed = doc(
      paragraph({ text: "first peer" }),
      paragraph({ text: "second peer" }),
    );
    const placed = placeProvedBodyChangesWithCounterparts(base, local, seed, {
      proof: "by-word",
      sameAuthoredNode: () => false,
    });
    const output = replay(seed, placed.steps);
    expect(output.childCount).toBe(2);
    expect(output.child(0).textContent).toContain("first peer local");
    expect(output.child(1).textContent).toContain("second peer local");
    expect(placed.counterparts.get(output.child(0))).toBe(seed.child(0));
    expect(placed.counterparts.get(output.child(1))).toBe(seed.child(1));
  });

  it("maps a recursively merged container and its proved changed child", () => {
    const baseParagraph = paragraph({ text: "old" });
    const localParagraph = paragraph({ text: "old local" });
    const seedParagraph = paragraph({ text: "old peer" });
    const base = doc(blockquote(paragraph({ text: "first" }), baseParagraph));
    const local = doc(blockquote(paragraph({ text: "first" }), localParagraph));
    const seeded = blockquote(paragraph({ text: "first" }), seedParagraph);
    const seed = doc(seeded);
    const placed = placeProvedBodyChangesWithCounterparts(base, local, seed, {
      proof: "by-word",
      sameAuthoredNode: (before, after) =>
        before === baseParagraph && after === localParagraph,
    });
    const output = replay(seed, placed.steps);
    expect(placed.counterparts.get(output.child(0))).toBe(seeded);
    expect(placed.counterparts.get(output.child(0).child(1))).toBe(
      seedParagraph,
    );
  });
});

const constrainedSchema = new Schema({
  nodes: {
    doc: { content: "heading? paragraph+" },
    heading: {
      group: "block",
      content: "inline*",
      attrs: { level: { default: 1 } },
    },
    paragraph: { group: "block", content: "inline*" },
    text: { group: "inline" },
  },
  marks: {
    strong: {},
    link: { attrs: { href: {} } },
    anchor: { attrs: { id: {} } },
  },
});

function constrainedParagraph(text: string): ProseMirrorNode {
  return constrainedSchema.nodes.paragraph.createChecked(
    null,
    constrainedSchema.text(text),
  );
}

function constrainedHeading(): ProseMirrorNode {
  return constrainedSchema.nodes.heading.createChecked(
    { level: 2 },
    constrainedSchema.text("word", [
      constrainedSchema.marks.strong.create(),
      constrainedSchema.marks.link.create({ href: "https://example.test" }),
      constrainedSchema.marks.anchor.create({ id: "word-anchor" }),
    ]),
  );
}

function constrainedDoc(
  ...blocks: readonly ProseMirrorNode[]
): ProseMirrorNode {
  return constrainedSchema.nodes.doc.createChecked(null, blocks);
}

function artifactParagraph(text: string): ProseMirrorNode {
  return artifactSchema.nodes.paragraph.create(
    null,
    text.length > 0 ? artifactSchema.text(text) : null,
  );
}

function artifactDoc(...blocks: readonly ProseMirrorNode[]): ProseMirrorNode {
  return artifactSchema.nodes.doc.create(null, blocks);
}

function requiredNode(node: ProseMirrorNode | null): ProseMirrorNode {
  if (node === null)
    throw new Error("production schema could not fill the test node");
  return node;
}

function artifactListItem(...texts: readonly string[]): ProseMirrorNode {
  return requiredNode(
    artifactSchema.nodes.listItem.createAndFill(
      null,
      texts.map(artifactParagraph),
    ),
  );
}

function artifactBulletList(
  ...items: readonly ProseMirrorNode[]
): ProseMirrorNode {
  return requiredNode(
    artifactSchema.nodes.bulletList.createAndFill(null, items),
  );
}

function artifactTableCell(...texts: readonly string[]): ProseMirrorNode {
  return requiredNode(
    artifactSchema.nodes.tableCell.createAndFill(
      null,
      texts.map(artifactParagraph),
    ),
  );
}

function artifactTable(...cells: readonly ProseMirrorNode[]): ProseMirrorNode {
  const row = requiredNode(
    artifactSchema.nodes.tableRow.createAndFill(null, cells),
  );
  return requiredNode(artifactSchema.nodes.table.createAndFill(null, [row]));
}

function wordCount(node: ProseMirrorNode, word: string): number {
  return textOf(node)
    .split(/\s+/)
    .filter((candidate) => candidate === word).length;
}

function seededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 0x1_0000_0000;
  };
}

interface GeneratedPlacementCase {
  readonly base: ProseMirrorNode;
  readonly local: ProseMirrorNode;
  readonly seed: ProseMirrorNode;
  readonly expectedText?: string;
  readonly expectedDoc?: ProseMirrorNode;
  readonly localToken: string;
  readonly localTokenCount: number;
  readonly retainedSeedTokens: readonly {
    readonly token: string;
    readonly count: number;
  }[];
}

function generatedPlacementCase(
  kind: number,
  index: number,
  random: () => number,
): GeneratedPlacementCase {
  const tag = `${index}-${Math.floor(random() * 0x1_000_000).toString(36)}`;
  const token = (name: string) => `${name}-${tag}`;
  const left = artifactParagraph(token("anchor-left"));
  const right = artifactParagraph(token("anchor-right"));

  switch (kind) {
    case 0: {
      const baseCenter = `${token("left")} ${token("base")} ${token("right")}`;
      const localCenter = `${token("left")} ${token("local")} ${token("right")}`;
      const seedCenter = `${token("seed-only")} ${token("base")} ${token("right")}`;
      return {
        base: artifactDoc(left, artifactParagraph(baseCenter), right),
        local: artifactDoc(left, artifactParagraph(localCenter), right),
        seed: artifactDoc(left, artifactParagraph(seedCenter), right),
        expectedText: `${token("anchor-left")}\n${seedCenter}\n${localCenter}\n${token("anchor-right")}`,
        localToken: token("local"),
        localTokenCount: 1,
        retainedSeedTokens: [{ token: token("seed-only"), count: 1 }],
      };
    }
    case 1: {
      const baseText = `${token("prefix")} ${token("base-overlap")} ${token("suffix")}`;
      const localText = `${token("prefix")} ${token("local-overlap")} ${token("suffix")}`;
      const seedText = `${token("prefix")} ${token("seed-overlap")} ${token("seed-only")}`;
      return {
        base: artifactDoc(left, artifactParagraph(baseText), right),
        local: artifactDoc(left, artifactParagraph(localText), right),
        seed: artifactDoc(left, artifactParagraph(seedText), right),
        expectedText: `${token("anchor-left")}\n${seedText}\n${localText}\n${token("anchor-right")}`,
        localToken: token("local-overlap"),
        localTokenCount: 1,
        retainedSeedTokens: [
          { token: token("seed-overlap"), count: 1 },
          { token: token("seed-only"), count: 1 },
        ],
      };
    }
    case 2: {
      const splitLeft = token("split-left");
      const splitRight = token("split-right");
      return {
        base: artifactDoc(
          left,
          artifactParagraph(token("split-source")),
          right,
        ),
        local: artifactDoc(left, right),
        seed: artifactDoc(
          left,
          artifactParagraph(splitLeft),
          artifactParagraph(splitRight),
          right,
        ),
        expectedText: `${token("anchor-left")}\n${splitLeft}\n${splitRight}\n${token("anchor-right")}`,
        localToken: token("split-source"),
        localTokenCount: 0,
        retainedSeedTokens: [
          { token: splitLeft, count: 1 },
          { token: splitRight, count: 1 },
        ],
      };
    }
    case 3: {
      const joined = `${token("join-left")} ${token("join-right")}`;
      return {
        base: artifactDoc(
          left,
          artifactParagraph(token("join-left")),
          artifactParagraph(token("join-right")),
          right,
        ),
        local: artifactDoc(
          left,
          artifactParagraph(token("join-left")),
          artifactParagraph(token("local-join")),
          right,
        ),
        seed: artifactDoc(left, artifactParagraph(joined), right),
        expectedText: `${token("anchor-left")}\n${joined}\n${token("local-join")}\n${token("anchor-right")}`,
        localToken: token("local-join"),
        localTokenCount: 1,
        retainedSeedTokens: [
          { token: token("join-left"), count: 1 },
          { token: token("join-right"), count: 1 },
        ],
      };
    }
    case 4: {
      const near = token("duplicate-near");
      const localNear = token("local-near");
      const seedDuplicate = token("seed-duplicate");
      const duplicate = token("duplicate");
      return {
        base: artifactDoc(
          left,
          artifactParagraph(duplicate),
          artifactParagraph(near),
          artifactParagraph(duplicate),
          right,
        ),
        local: artifactDoc(
          left,
          artifactParagraph(duplicate),
          artifactParagraph(localNear),
          artifactParagraph(duplicate),
          right,
        ),
        seed: artifactDoc(
          left,
          artifactParagraph(seedDuplicate),
          artifactParagraph(near),
          artifactParagraph(duplicate),
          right,
        ),
        expectedText: `${token("anchor-left")}\n${seedDuplicate}\n${near}\n${duplicate}\n${localNear}\n${token("anchor-right")}`,
        localToken: localNear,
        localTokenCount: 1,
        retainedSeedTokens: [{ token: seedDuplicate, count: 1 }],
      };
    }
    case 5: {
      const duplicate = token("ambiguous-duplicate");
      const seedRewrite = token("ambiguous-seed");
      const localEdit = token("ambiguous-local");
      return {
        base: artifactDoc(
          left,
          artifactParagraph(duplicate),
          artifactParagraph(duplicate),
          right,
        ),
        local: artifactDoc(
          left,
          artifactParagraph(localEdit),
          artifactParagraph(duplicate),
          right,
        ),
        seed: artifactDoc(
          left,
          artifactParagraph(duplicate),
          artifactParagraph(seedRewrite),
          right,
        ),
        expectedText: `${token("anchor-left")}
${duplicate}
${seedRewrite}
${localEdit}
${token("anchor-right")}`,
        localToken: localEdit,
        localTokenCount: 1,
        retainedSeedTokens: [
          { token: duplicate, count: 1 },
          { token: seedRewrite, count: 1 },
        ],
      };
    }
    case 6: {
      const duplicate = token("multiplicity-base");
      const seedRewrite = token("multiplicity-seed");
      const localEdit = token("multiplicity-local");
      return {
        base: artifactDoc(
          left,
          artifactParagraph(duplicate),
          artifactParagraph(duplicate),
          right,
        ),
        local: artifactDoc(
          left,
          artifactParagraph(localEdit),
          artifactParagraph(localEdit),
          right,
        ),
        seed: artifactDoc(left, artifactParagraph(seedRewrite), right),
        expectedText: `${token("anchor-left")}
${seedRewrite}
${localEdit}
${localEdit}
${token("anchor-right")}`,
        localToken: localEdit,
        localTokenCount: 2,
        retainedSeedTokens: [{ token: seedRewrite, count: 1 }],
      };
    }
    case 7: {
      const unchangedOnSeed = token("changed-locally");
      const localFirst = token("local-first");
      const localSecond = token("local-second");
      const splitFirst = token("seed-first");
      const splitSecond = token("seed-second");
      return {
        base: artifactDoc(
          left,
          artifactParagraph(unchangedOnSeed),
          artifactParagraph(token("second-base")),
          right,
        ),
        local: artifactDoc(
          left,
          artifactParagraph(localFirst),
          artifactParagraph(localSecond),
          right,
        ),
        seed: artifactDoc(
          left,
          artifactParagraph(unchangedOnSeed),
          artifactParagraph(splitFirst),
          artifactParagraph(splitSecond),
          right,
        ),
        expectedText: `${token("anchor-left")}
${unchangedOnSeed}
${splitFirst}
${splitSecond}
${localFirst}
${localSecond}
${token("anchor-right")}`,
        localToken: localFirst,
        localTokenCount: 1,
        retainedSeedTokens: [
          { token: unchangedOnSeed, count: 1 },
          { token: splitFirst, count: 1 },
          { token: splitSecond, count: 1 },
        ],
      };
    }
    case 8: {
      const old = token("restore-old");
      const restored = token("restore-new");
      const bridge = token("bridge");
      return {
        base: artifactDoc(
          left,
          artifactParagraph(old),
          artifactParagraph(bridge),
          right,
        ),
        local: artifactDoc(
          left,
          artifactParagraph(restored),
          artifactParagraph(bridge),
          right,
        ),
        seed: artifactDoc(
          left,
          artifactParagraph(old),
          artifactParagraph(bridge),
          artifactParagraph(restored),
          right,
        ),
        expectedText: `${token("anchor-left")}\n${restored}\n${bridge}\n${restored}\n${token("anchor-right")}`,
        localToken: restored,
        localTokenCount: 2,
        retainedSeedTokens: [{ token: restored, count: 2 }],
      };
    }
    case 9: {
      const anchor = token("list-anchor");
      const baseItem = token("list-base");
      const localItem = token("list-local");
      const seedItem = token("list-seed");
      const expectedDoc = artifactDoc(
        left,
        artifactBulletList(
          artifactListItem(anchor),
          artifactListItem(seedItem),
          artifactListItem(localItem),
        ),
        right,
      );
      return {
        base: artifactDoc(
          left,
          artifactBulletList(
            artifactListItem(anchor),
            artifactListItem(baseItem),
          ),
          right,
        ),
        local: artifactDoc(
          left,
          artifactBulletList(
            artifactListItem(anchor),
            artifactListItem(localItem),
          ),
          right,
        ),
        seed: artifactDoc(
          left,
          artifactBulletList(
            artifactListItem(anchor),
            artifactListItem(seedItem),
          ),
          right,
        ),
        expectedDoc,
        expectedText: textOf(expectedDoc),
        localToken: localItem,
        localTokenCount: 1,
        retainedSeedTokens: [{ token: seedItem, count: 1 }],
      };
    }
    case 10: {
      const tableAnchor = token("table-anchor");
      const tableBase = token("table-base");
      const tableLocal = token("table-local");
      const tableSeed = token("table-seed");
      const expectedDoc = artifactDoc(
        left,
        artifactTable(
          artifactTableCell(tableAnchor),
          artifactTableCell(tableSeed, tableLocal),
        ),
        right,
      );
      return {
        base: artifactDoc(
          left,
          artifactTable(
            artifactTableCell(tableAnchor),
            artifactTableCell(tableBase),
          ),
          right,
        ),
        local: artifactDoc(
          left,
          artifactTable(
            artifactTableCell(tableAnchor),
            artifactTableCell(tableLocal),
          ),
          right,
        ),
        seed: artifactDoc(
          left,
          artifactTable(
            artifactTableCell(tableAnchor),
            artifactTableCell(tableSeed),
          ),
          right,
        ),
        expectedDoc,
        expectedText: textOf(expectedDoc),
        localToken: tableLocal,
        localTokenCount: 1,
        retainedSeedTokens: [{ token: tableSeed, count: 1 }],
      };
    }
    case 11: {
      const tableBase = token("unidentified-table-base");
      const tableLocal = token("unidentified-table-local");
      const tableSeed = token("unidentified-table-seed");
      const localTable = artifactTable(artifactTableCell(tableLocal));
      const extraSeedCell = token("added-seed-cell");
      const seedTable = artifactTable(
        artifactTableCell(tableSeed),
        artifactTableCell(extraSeedCell),
      );
      const expectedDoc = artifactDoc(left, seedTable, localTable, right);
      return {
        base: artifactDoc(
          left,
          artifactTable(artifactTableCell(tableBase)),
          right,
        ),
        local: artifactDoc(left, localTable, right),
        seed: artifactDoc(left, seedTable, right),
        expectedDoc,
        expectedText: textOf(expectedDoc),
        localToken: tableLocal,
        localTokenCount: 1,
        retainedSeedTokens: [
          { token: tableSeed, count: 1 },
          { token: extraSeedCell, count: 1 },
        ],
      };
    }
    default: {
      const deleted = token("locally-deleted");
      const expectedDoc = artifactDoc(left, right);
      return {
        base: artifactDoc(left, artifactParagraph(deleted), right),
        local: artifactDoc(left, right),
        seed: artifactDoc(left, artifactParagraph(deleted), right),
        expectedDoc,
        expectedText: textOf(expectedDoc),
        localToken: deleted,
        localTokenCount: 0,
        retainedSeedTokens: [],
      };
    }
  }
}

describe("placeUncoveredBodyChanges", () => {
  it.each([
    {
      scenario: "when only a text fallback fits",
      seed: constrainedDoc(
        constrainedParagraph("word"),
        constrainedParagraph("base"),
      ),
    },
    {
      scenario: "when remote content makes a text fallback lossy",
      seed: constrainedDoc(
        constrainedParagraph("word"),
        constrainedParagraph("remote"),
        constrainedParagraph("base"),
      ),
    },
  ])("leaves rich heading edits unplaced $scenario", ({ seed }) => {
    const base = constrainedDoc(constrainedParagraph("base"));
    const local = constrainedDoc(
      constrainedHeading(),
      constrainedParagraph("base"),
    );

    const placement = placeUncoveredBodyChanges(base, local, seed);

    expect(placement.steps).toEqual([]);
    expect(placement.unplaced).toHaveLength(1);
    expect(placement.unplaced[0].slice.content.eq(local.content)).toBe(true);
    expect(placement.unplaced[0].slice.content.firstChild?.attrs.level).toBe(2);
    expect(
      placement.unplaced[0].slice.content.firstChild?.firstChild?.marks.map(
        (mark) => mark.type.name,
      ),
    ).toEqual(["strong", "link", "anchor"]);
  });

  it("keeps opaque split seed blocks before restoring the unmatched local block", () => {
    const base = artifactDoc(artifactParagraph("red cat"));
    const local = artifactDoc(artifactParagraph("red fox"));
    const seed = artifactDoc(
      artifactParagraph("rouge"),
      artifactParagraph("dog"),
    );

    const placement = placeUncoveredBodyChanges(base, local, seed);
    const merged = replay(seed, placement.steps);

    expect(textOf(merged)).toBe("rouge\ndog\nred fox");
    expect(placement.unplaced).toEqual([]);
  });

  it("keeps an opaque joined seed block before only the changed local block", () => {
    const base = artifactDoc(
      artifactParagraph("red"),
      artifactParagraph("cat"),
    );
    const local = artifactDoc(
      artifactParagraph("red"),
      artifactParagraph("fox"),
    );
    const seed = artifactDoc(artifactParagraph("red cat"));

    const placement = placeUncoveredBodyChanges(base, local, seed);
    const merged = replay(seed, placement.steps);

    expect(merged.childCount).toBe(2);
    expect(textOf(merged)).toBe("red cat\nfox");
    expect(placement.unplaced).toEqual([]);
  });

  it("does not consume the banana local edit as already covered by the seed", () => {
    const base = doc(paragraph({ text: "banana launch" }));
    const local = doc(paragraph({ text: "banana canceled" }));
    const seed = doc(paragraph({ text: "banana bread" }));

    const placement = placeUncoveredBodyChanges(base, local, seed);
    const merged = replay(seed, placement.steps);

    expect(merged.childCount).toBe(2);
    expect(textOf(merged)).toBe("banana bread\nbanana canceled");
    expect(placement.unplaced).toEqual([]);

    const repeated = placeUncoveredBodyChanges(base, local, merged);
    const appliedAgain = replay(merged, repeated.steps);
    expect(repeated.unplaced).toEqual([]);
    expect(appliedAgain.eq(merged)).toBe(true);
    expect(appliedAgain.toJSON()).toEqual(merged.toJSON());
  });

  it("keeps both revised paragraphs when each writer changes a different word", () => {
    const base = doc(paragraph({ text: "red cat" }));
    const local = doc(paragraph({ text: "blue cat" }));
    const seed = doc(paragraph({ text: "red dog" }));

    const placement = placeUncoveredBodyChanges(base, local, seed);
    const merged = replay(seed, placement.steps);

    expect(merged.childCount).toBe(2);
    expect(textOf(merged)).toBe("red dog\nblue cat");
    expect(placement.unplaced).toEqual([]);
  });

  it("includes schema-equal local duplicates when the seed still equals the base span", () => {
    const block = artifactParagraph("G");
    const base = artifactDoc(block);
    const local = artifactDoc(block, block);
    const seed = artifactDoc(block);

    const first = placeUncoveredBodyChanges(base, local, seed);
    expect(first.unplaced).toEqual([]);
    const merged = replay(seed, first.steps);
    expect(merged.eq(artifactDoc(block, block))).toBe(true);

    const repeated = placeUncoveredBodyChanges(base, local, merged);
    expect(repeated.steps).toEqual([]);
    expect(repeated.unplaced).toEqual([]);
    expect(replay(merged, repeated.steps).eq(merged)).toBe(true);
  });

  it("recognizes an empty seed-gap retry in two steps after original history deletion", () => {
    const anchor = artifactParagraph("anchor");
    const block = artifactParagraph("G");
    const base = artifactDoc(anchor, block);
    const local = artifactDoc(anchor, block, block);
    const seed = artifactDoc(anchor);
    const first = placeUncoveredBodyChanges(base, local, seed);
    expect(first.unplaced).toEqual([]);
    const merged = replay(seed, first.steps);
    expect(merged.eq(artifactDoc(anchor, block))).toBe(true);

    const repeated = placeUncoveredBodyChanges(base, local, merged);
    expect(repeated.unplaced).toEqual([]);
    const restoredTwin = replay(merged, repeated.steps);
    expect(restoredTwin.eq(artifactDoc(anchor, block, block))).toBe(true);

    const final = placeUncoveredBodyChanges(base, local, restoredTwin);
    expect(final.steps).toEqual([]);
    expect(final.unplaced).toEqual([]);
    expect(replay(restoredTwin, final.steps).eq(restoredTwin)).toBe(true);
  });

  // Exact base/local/seed spans use full schema equality and multiplicity;
  // ambiguous gaps preserve the seed span and append local blocks.
  // The generated cases exclude the rejected-completion history isolated
  // above: a strict seed sub-multiset where local adds a copy of a base block.
  it("preserves generated seed invariants and is idempotent across matched and opaque edits", () => {
    const random = seededRandom(0x688a9095);
    for (let index = 0; index < 36; index += 1) {
      const scenario = generatedPlacementCase(index % 13, index, random);
      const placement = placeUncoveredBodyChanges(
        scenario.base,
        scenario.local,
        scenario.seed,
      );
      expect(placement.unplaced).toEqual([]);

      const merged = replay(scenario.seed, placement.steps);
      const expectedDoc =
        scenario.expectedDoc ??
        artifactDoc(
          ...(scenario.expectedText ?? "").split("\n").map(artifactParagraph),
        );
      expect(
        merged.eq(expectedDoc),
        `generated case ${index}: ${JSON.stringify(merged.toJSON())}`,
      ).toBe(true);
      expect(merged.toJSON()).toEqual(expectedDoc.toJSON());
      if (scenario.expectedText !== undefined) {
        expect(textOf(merged)).toBe(scenario.expectedText);
      }
      expect(wordCount(merged, scenario.localToken)).toBe(
        scenario.localTokenCount,
      );
      for (const retained of scenario.retainedSeedTokens) {
        expect(wordCount(merged, retained.token)).toBe(retained.count);
      }

      const repeated = placeUncoveredBodyChanges(
        scenario.base,
        scenario.local,
        merged,
      );
      expect(repeated.unplaced).toEqual([]);
      const appliedAgain = replay(merged, repeated.steps);
      expect(
        appliedAgain.eq(merged),
        `generated case ${index}: ${textOf(appliedAgain)}`,
      ).toBe(true);
      expect(appliedAgain.toJSON()).toEqual(merged.toJSON());
      expect(wordCount(appliedAgain, scenario.localToken)).toBe(
        scenario.localTokenCount,
      );
      for (const retained of scenario.retainedSeedTokens) {
        expect(wordCount(appliedAgain, retained.token)).toBe(retained.count);
      }
    }
  });

  it("does not treat an equal block earlier in an ambiguous gap as the restored suffix", () => {
    const base = doc(paragraph({ text: "A" }), paragraph({ text: "D" }));
    const local = doc(
      paragraph({ text: "A" }),
      paragraph({ text: "B" }),
      paragraph({ text: "D" }),
    );
    const seed = doc(
      paragraph({ text: "A" }),
      paragraph({ text: "B" }),
      paragraph({ text: "C" }),
      paragraph({ text: "D" }),
    );

    const placement = placeUncoveredBodyChanges(base, local, seed);
    const merged = replay(seed, placement.steps);

    expect(merged.childCount).toBe(5);
    expect(textOf(merged)).toBe("A\nB\nC\nB\nD");
    expect(placement.unplaced).toEqual([]);
    const repeated = placeUncoveredBodyChanges(base, local, merged);
    expect(repeated.unplaced).toEqual([]);
    expect(replay(merged, repeated.steps).eq(merged)).toBe(true);
  });

  it("restores a distinct local blockquote beside a seed heading with different text", () => {
    const base = doc(blockquote(paragraph({ text: "draft title" })));
    const local = doc(blockquote(paragraph({ text: "final title" })));
    const seed = doc(heading(1, "remote heading"));

    const placement = placeUncoveredBodyChanges(base, local, seed);
    const merged = replay(seed, placement.steps);
    const topLevelTypes = Array.from(
      { length: merged.childCount },
      (_, index) => merged.child(index).type.name,
    );
    const topLevelText = Array.from(
      { length: merged.childCount },
      (_, index) => merged.child(index).textContent,
    );

    expect(merged.childCount).toBe(2);
    expect(topLevelTypes).toEqual(["heading", "blockquote"]);
    expect(topLevelText).toEqual(["remote heading", "final title"]);
    expect(placement.unplaced).toEqual([]);
  });

  it("restores only a locally edited paragraph after remote deletion of it and its neighbors", () => {
    const base = doc(
      paragraph({ text: "first" }),
      paragraph({ text: "target paragraph" }),
      paragraph({ text: "neighbor one" }),
      paragraph({ text: "neighbor two" }),
      paragraph({ text: "last" }),
    );
    const local = doc(
      paragraph({ text: "first" }),
      paragraph({ text: "target edited paragraph" }),
      paragraph({ text: "neighbor one" }),
      paragraph({ text: "neighbor two" }),
      paragraph({ text: "last" }),
    );
    const seed = doc(paragraph({ text: "first" }), paragraph({ text: "last" }));

    const placement = placeUncoveredBodyChanges(base, local, seed);

    expect(textOf(replay(seed, placement.steps))).toBe(
      "first\ntarget edited paragraph\nlast",
    );
    expect(placement.unplaced).toEqual([]);
  });

  it("consumes an edit that is already identical in the fresh seed", () => {
    const base = doc(paragraph({ text: "A draft. More words." }));
    const local = doc(paragraph({ text: "A revised draft. More words." }));
    const seed = doc(paragraph({ text: "A revised draft. More words." }));

    const placement = placeUncoveredBodyChanges(base, local, seed);

    expect(textOf(replay(seed, placement.steps))).toBe(
      "A revised draft. More words.",
    );
    expect(placement.steps).toHaveLength(0);
    expect(placement.unplaced).toEqual([]);
  });

  it("reports a locally changed block as unplaced when combining it with a remote block violates the document schema", () => {
    const constrainedSchema = new Schema({
      nodes: {
        doc: {
          content:
            "baseFirst baseSecond | localFirst baseSecond | baseFirst seedSecond",
        },
        baseFirst: { group: "block" },
        localFirst: { group: "block" },
        baseSecond: { group: "block" },
        seedSecond: { group: "block" },
        text: { group: "inline" },
      },
    });
    const constrainedDoc = (...names: readonly string[]) =>
      constrainedSchema.nodes.doc.create(
        null,
        names.map((name) => constrainedSchema.nodes[name].create()),
      );
    const base = constrainedDoc("baseFirst", "baseSecond");
    const local = constrainedDoc("localFirst", "baseSecond");
    const seed = constrainedDoc("baseFirst", "seedSecond");

    const placement = placeUncoveredBodyChanges(base, local, seed);

    expect(replay(seed, placement.steps).toJSON()).toEqual(seed.toJSON());
    expect(placement.unplaced).toHaveLength(1);
    expect(placement.unplaced[0]?.slice.content.firstChild?.type.name).toBe(
      "localFirst",
    );
  });

  it("carries a host-applied word after its ACK is lost and a remote removal precedes the new seed", () => {
    const base = doc(paragraph({ text: "Keep this sentence." }));
    const local = doc(paragraph({ text: "Keep this word sentence." }));
    // The host briefly applied "word", but the subsequent remote seed removed it.
    const seed = doc(paragraph({ text: "Keep this sentence." }));

    const placement = placeUncoveredBodyChanges(base, local, seed);

    const merged = textOf(replay(seed, placement.steps));
    expect(merged).toBe("Keep this word sentence.");
    expect(merged.match(/\bword\b/g)).toHaveLength(1);
    expect(placement.unplaced).toEqual([]);
  });

  it("keeps a concurrent paste of more than 1,200 distinct words as a full local block", () => {
    const pastedWords = Array.from(
      { length: 1_250 },
      (_, index) => `pasteword${index}`,
    );
    const base = doc(paragraph({ text: "start middle end" }));
    const local = doc(
      paragraph({ text: `start ${pastedWords.join(" ")} middle end` }),
    );
    const seed = doc(paragraph({ text: "START middle end" }));

    const placement = placeUncoveredBodyChanges(base, local, seed);
    const merged = replay(seed, placement.steps);
    const words = textOf(merged.child(1)).split(" ");

    expect(merged.childCount).toBe(2);
    expect(words[0]).toBe("start");
    expect(textOf(merged.child(1))).toBe(
      `start ${pastedWords.join(" ")} middle end`,
    );
    expect(words.slice(1, -2)).toEqual(pastedWords);
    expect(words.slice(-2)).toEqual(["middle", "end"]);
    expect(textOf(merged.child(0))).toBe("START middle end");
    expect(placement.unplaced).toEqual([]);
  });

  it("preserves marks on a local edit while retaining a disjoint remote edit", () => {
    const base = doc(paragraph({ text: "keep words and remote tail" }));
    const local = doc(
      paragraph(
        { text: "keep " },
        { text: "words", strong: true },
        { text: " and remote tail" },
      ),
    );
    const seed = doc(paragraph({ text: "keep words and REMOTE tail" }));

    const placement = placeUncoveredBodyChanges(base, local, seed);
    const merged = replay(seed, placement.steps);
    const localParagraph = merged.child(1);
    const markedText: string[] = [];
    localParagraph.descendants((node) => {
      if (
        node.isText &&
        node.marks.some((mark) => mark.type.name === "strong")
      ) {
        markedText.push(node.text ?? "");
      }
    });

    expect(textOf(merged)).toBe(
      "keep words and REMOTE tail\nkeep words and remote tail",
    );
    expect(markedText.join("")).toBe("words");
    expect(placement.unplaced).toEqual([]);
  });

  it("keeps a local mark and immediately following punctuation across a disjoint seed edit", () => {
    const base = doc(paragraph({ text: "hello world" }));
    const local = doc(
      paragraph(
        { text: "hello " },
        { text: "world", strong: true },
        { text: "!" },
      ),
    );
    const seed = doc(paragraph({ text: "HELLO world" }));

    const placement = placeUncoveredBodyChanges(base, local, seed);
    const merged = replay(seed, placement.steps);
    const textNodes: { text: string; strong: boolean }[] = [];
    merged.child(1).descendants((node) => {
      if (node.isText) {
        textNodes.push({
          text: node.text ?? "",
          strong: node.marks.some((mark) => mark.type.name === "strong"),
        });
      }
    });

    expect(textOf(merged)).toBe("HELLO world\nhello world!");
    expect(textNodes).toContainEqual({ text: "world", strong: true });
    expect(textNodes).toContainEqual({ text: "!", strong: false });
    expect(placement.unplaced).toEqual([]);
  });

  it("restores a nested edited paragraph with the smallest required list wrappers after their deletion", () => {
    const nestedSchema = new Schema({
      nodes: {
        doc: { content: "section+" },
        section: { content: "(list | paragraph)+" },
        list: { content: "listItem+" },
        listItem: { content: "paragraph+" },
        paragraph: { group: "block", content: "inline*" },
        text: { group: "inline" },
      },
    });
    const paragraphNode = (text: string) =>
      nestedSchema.nodes.paragraph.create(
        null,
        text ? nestedSchema.text(text) : null,
      );
    const listItem = (text: string) =>
      nestedSchema.nodes.listItem.create(null, paragraphNode(text));
    const list = (...items: readonly ProseMirrorNode[]) =>
      nestedSchema.nodes.list.create(null, items);
    const section = (...children: readonly ProseMirrorNode[]) =>
      nestedSchema.nodes.section.create(null, children);
    const nestedDoc = (...sections: readonly ProseMirrorNode[]) =>
      nestedSchema.nodes.doc.create(null, sections);
    const base = nestedDoc(
      section(list(listItem("first item"), listItem("target paragraph"))),
    );
    const local = nestedDoc(
      section(
        list(listItem("first item"), listItem("edited target paragraph")),
      ),
    );
    const seed = nestedDoc(section(paragraphNode("remote paragraph")));

    const placement = placeUncoveredBodyChanges(base, local, seed);
    const merged = replay(seed, placement.steps);
    const mergedSection = merged.child(0);
    const restoredList = mergedSection.content.content.find(
      (child) => child.type === nestedSchema.nodes.list,
    );

    expect(textOf(merged)).toBe("remote paragraph\nedited target paragraph");
    expect(merged.childCount).toBe(1);
    expect(mergedSection.childCount).toBe(2);
    expect(restoredList?.childCount).toBe(1);
    expect(restoredList?.child(0).type).toBe(nestedSchema.nodes.listItem);
    expect(textOf(restoredList?.child(0) ?? mergedSection)).toBe(
      "edited target paragraph",
    );
    expect(placement.unplaced).toEqual([]);
  });
});
