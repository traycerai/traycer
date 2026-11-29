import { describe, expect, it } from "vitest";
import { Schema, type Node as ProseMirrorNode } from "@tiptap/pm/model";
import { Transform, type Step } from "@tiptap/pm/transform";
import { placeUncoveredBodyChanges } from "../place-uncovered-body-changes";

const schema = new Schema({
  nodes: {
    doc: { content: "block+" },
    paragraph: { group: "block", content: "inline*", toDOM: () => ["p", 0] },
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

describe("placeUncoveredBodyChanges", () => {
  it("places disjoint local edits around interleaved remote edits in one paragraph", () => {
    const base = doc(paragraph({ text: "alpha beta gamma delta epsilon" }));
    const local = doc(paragraph({ text: "ALPHA beta gamma DELTA epsilon" }));
    const seed = doc(paragraph({ text: "alpha BETA gamma delta EPSILON" }));

    const placement = placeUncoveredBodyChanges(base, local, seed);

    expect(textOf(replay(seed, placement.steps))).toBe(
      "ALPHA BETA gamma DELTA EPSILON",
    );
    expect(placement.unplaced).toEqual([]);
  });

  it("lets the later local save win an overlapping word edit", () => {
    const base = doc(paragraph({ text: "the draft title remains" }));
    const local = doc(paragraph({ text: "the mine title remains" }));
    const seed = doc(paragraph({ text: "the theirs title remains" }));

    const placement = placeUncoveredBodyChanges(base, local, seed);

    expect(textOf(replay(seed, placement.steps))).toBe(
      "the mine title remains",
    );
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
    const seed = doc(paragraph({ text: "A revised draft. Remote words." }));

    const placement = placeUncoveredBodyChanges(base, local, seed);

    expect(textOf(replay(seed, placement.steps))).toBe(
      "A revised draft. Remote words.",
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

    expect(replay(seed, placement.steps).toJSON()).toEqual(local.toJSON());
    expect(placement.unplaced).toEqual([]);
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

  it("keeps a concurrent paste of more than 1,200 distinct words in the same paragraph", () => {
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
    const words = textOf(replay(seed, placement.steps)).split(" ");

    expect(words[0]).toBe("START");
    expect(words.slice(1, -2)).toEqual(pastedWords);
    expect(words.slice(-2)).toEqual(["middle", "end"]);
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
    const firstParagraph = merged.child(0);
    const markedText: string[] = [];
    firstParagraph.descendants((node) => {
      if (
        node.isText &&
        node.marks.some((mark) => mark.type.name === "strong")
      ) {
        markedText.push(node.text ?? "");
      }
    });

    expect(textOf(merged)).toBe("keep words and REMOTE tail");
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
    merged.child(0).descendants((node) => {
      if (node.isText) {
        textNodes.push({
          text: node.text ?? "",
          strong: node.marks.some((mark) => mark.type.name === "strong"),
        });
      }
    });

    expect(textOf(merged)).toBe("HELLO world!");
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
