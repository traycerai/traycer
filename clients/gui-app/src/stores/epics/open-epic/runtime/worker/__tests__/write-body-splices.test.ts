import { expect, it } from "vitest";
import { Fragment, Schema, Slice } from "@tiptap/pm/model";
import { ReplaceStep } from "@tiptap/pm/transform";
import * as Y from "yjs";
import { writeBodySplices } from "../write-body-splices";

it("reorders blocks once and retains the earliest seed identity on a tie", () => {
  const schema = new Schema({
    nodes: {
      doc: { content: "paragraph+" },
      paragraph: { content: "text*" },
      text: {},
    },
  });
  const a = schema.node("paragraph", null, schema.text("A"));
  const b = schema.node("paragraph", null, schema.text("B"));
  const seed = schema.node("doc", null, [a, b]);
  const doc = new Y.Doc();
  try {
    const fragment = doc.getXmlFragment("body");
    const oldA = new Y.XmlElement("paragraph");
    const oldB = new Y.XmlElement("paragraph");
    oldA.insert(0, [new Y.XmlText("A")]);
    oldB.insert(0, [new Y.XmlText("B")]);
    fragment.insert(0, [oldA, oldB]);
    const step = new ReplaceStep(
      0,
      seed.content.size,
      new Slice(Fragment.fromArray([b, a]), 0, 0),
    );
    expect(
      writeBodySplices({
        doc,
        fragment,
        seed,
        steps: [step],
        counterparts: new Map(),
        meta: { mapping: new Map(), isOMark: new Map() },
      }),
    ).toBe(true);
    expect(
      fragment.toArray().map((node) => {
        if (!(node instanceof Y.XmlElement))
          throw new Error("expected paragraph");
        return node.toJSON();
      }),
    ).toEqual(["<paragraph>B</paragraph>", "<paragraph>A</paragraph>"]);
    expect(fragment.get(1)).toBe(oldA);
    expect(fragment.get(0)).not.toBe(oldB);
  } finally {
    doc.destroy();
  }
});
