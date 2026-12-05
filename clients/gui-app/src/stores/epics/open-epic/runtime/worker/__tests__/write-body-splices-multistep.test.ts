import { expect, it } from "vitest";
import { Fragment, Schema, Slice } from "@tiptap/pm/model";
import { ReplaceStep } from "@tiptap/pm/transform";
import * as Y from "yjs";
import { writeBodySplices } from "../write-body-splices";

const schema = new Schema({
  nodes: {
    doc: { content: "paragraph+" },
    paragraph: { content: "text*" },
    text: {},
  },
});

function paragraph(text: string) {
  return schema.node("paragraph", null, schema.text(text));
}

function element(text: string): Y.XmlElement {
  const block = new Y.XmlElement("paragraph");
  block.insert(0, [new Y.XmlText(text)]);
  return block;
}

function idOf(node: Y.XmlElement | Y.XmlText): Y.ID {
  const id = Y.createRelativePositionFromTypeIndex(node, 0, -1).type;
  if (id === null) throw new Error("expected integrated type id");
  return id;
}

function blockAt(doc: Y.Doc, index: number): Y.XmlElement {
  const block = doc.getXmlFragment("body").get(index);
  if (!(block instanceof Y.XmlElement)) throw new Error("expected block");
  return block;
}

function textAt(block: Y.XmlElement): Y.XmlText {
  const text = block.get(0);
  if (!(text instanceof Y.XmlText)) throw new Error("expected text");
  return text;
}

it.each(["leading", "trailing", "split", "merge", "reorder"] as const)(
  "keeps surviving seed identities across an edit followed by %s",
  (shape) => {
    for (const duplicate of [false, true]) {
      const first = "alpha",
        second = duplicate ? first : "bravo",
        third = "anchor";
      const [a, b, c] = [paragraph(first), paragraph(second), paragraph(third)];
      const changed = paragraph(`${first} local`);
      const added = paragraph("new");
      const splitFirst = paragraph(first);
      const splitTail = paragraph(" local");
      const merged = paragraph(`${first} local ${second}`);
      const seed = schema.node("doc", null, [a, b, c]);
      const intermediate = schema.node("doc", null, [changed, b, c]);
      const output = {
        leading: [added, changed, b, c],
        trailing: [changed, b, c, added],
        split: [splitFirst, splitTail, b, c],
        merge: [merged, c],
        reorder: [b, changed, c],
      }[shape];
      const expected = {
        leading: ["new", `PEER ${first} local`, second, third],
        trailing: [`PEER ${first} local`, second, third, "new"],
        split: [`PEER ${first}`, " local", second, third],
        merge: [`PEER ${first} local ${second}`, third],
        reorder: [second, `PEER ${first} local`, third],
      }[shape];
      let secondStep = new ReplaceStep(
        0,
        intermediate.content.size,
        new Slice(Fragment.fromArray(output), 0, 0),
      );
      if (shape === "leading" || shape === "trailing") {
        const at = shape === "leading" ? 0 : intermediate.content.size;
        secondStep = new ReplaceStep(
          at,
          at,
          new Slice(Fragment.from(added), 0, 0),
        );
      }
      const steps = [
        new ReplaceStep(0, a.nodeSize, new Slice(Fragment.from(changed), 0, 0)),
        secondStep,
      ];
      const seedDoc = new Y.Doc(),
        carryDoc = new Y.Doc(),
        peerDoc = new Y.Doc();
      const replicas = [new Y.Doc(), new Y.Doc()];
      try {
        seedDoc
          .getXmlFragment("body")
          .insert(0, [element(first), element(second), element(third)]);
        const baseline = Y.encodeStateAsUpdate(seedDoc);
        const vector = Y.encodeStateVector(seedDoc);
        Y.applyUpdate(carryDoc, baseline);
        Y.applyUpdate(peerDoc, baseline);
        const survivors = {
          leading: [
            [0, 1],
            [1, 2],
            [2, 3],
          ],
          trailing: [
            [0, 0],
            [1, 1],
            [2, 2],
          ],
          split: [
            [0, 0],
            [1, 2],
            [2, 3],
          ],
          merge: [
            [0, 0],
            [2, 1],
          ],
          reorder: [
            [0, 1],
            [2, 2],
          ],
        }[shape];
        const originalIds = [0, 1, 2].map((index) => {
          const block = blockAt(seedDoc, index);
          return { block: idOf(block), text: idOf(textAt(block)) };
        });
        expect(
          writeBodySplices({
            doc: carryDoc,
            fragment: carryDoc.getXmlFragment("body"),
            seed,
            steps,
            counterparts: new Map([
              [changed, a],
              [splitFirst, changed],
              [merged, changed],
            ]),
            meta: { mapping: new Map(), isOMark: new Map() },
          }),
        ).toBe(true);
        const carry = Y.encodeStateAsUpdate(carryDoc, vector);
        const deleted = Y.decodeUpdate(carry).ds;
        for (const [sourceIndex] of survivors) {
          expect(Y.isDeleted(deleted, originalIds[sourceIndex].block)).toBe(
            false,
          );
          expect(Y.isDeleted(deleted, originalIds[sourceIndex].text)).toBe(
            false,
          );
        }
        if (shape === "merge" || shape === "reorder") {
          expect(Y.isDeleted(deleted, originalIds[1].block)).toBe(true);
          expect(Y.isDeleted(deleted, originalIds[1].text)).toBe(true);
        }
        textAt(blockAt(peerDoc, 0)).insert(0, "PEER ");
        const peer = Y.encodeStateAsUpdate(peerDoc, vector);
        for (const [index, replica] of replicas.entries()) {
          Y.applyUpdate(replica, baseline);
          for (const update of index === 0 ? [carry, peer] : [peer, carry])
            Y.applyUpdate(replica, update);
          const blocks = replica.getXmlFragment("body").toArray();
          const actual = blocks.map((node) => {
            if (!(node instanceof Y.XmlElement))
              throw new Error("expected block");
            const value: unknown = textAt(node).toString();
            if (typeof value !== "string")
              throw new Error("expected text value");
            return value;
          });
          expect(actual).toEqual(expected);
          for (const [sourceIndex, outputIndex] of survivors) {
            const block = blockAt(replica, outputIndex);
            expect(
              Y.compareIDs(idOf(block), originalIds[sourceIndex].block),
            ).toBe(true);
            expect(
              Y.compareIDs(idOf(textAt(block)), originalIds[sourceIndex].text),
            ).toBe(true);
          }
          const withPeer = actual.filter((text) => text.includes("PEER "));
          expect(withPeer).toHaveLength(1);
          expect(withPeer[0]).toContain(`PEER ${first}`);
        }
        expect(replicas[0].getXmlFragment("body").toJSON()).toBe(
          replicas[1].getXmlFragment("body").toJSON(),
        );
      } finally {
        seedDoc.destroy();
        carryDoc.destroy();
        peerDoc.destroy();
        replicas.forEach((doc) => doc.destroy());
      }
    }
  },
);
