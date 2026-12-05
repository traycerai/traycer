import { expect, it, onTestFinished } from "vitest";
import * as Y from "yjs";
import { artifactBodyFragmentName } from "@traycer/protocol/persistence/epic/artifacts";
import { stageProvedBodyReplay } from "@/stores/epics/open-epic/runtime/worker/stage-artifact-body-replay";

const ARTIFACT_ID = "duplicate-peer-body";
const BODY = artifactBodyFragmentName(ARTIFACT_ID);

function makeDoc(client: number, values: readonly string[]): Y.Doc {
  const doc = new Y.Doc();
  doc.clientID = client;
  onTestFinished(() => doc.destroy());
  for (const value of values) {
    const text = new Y.XmlText();
    text.insert(0, value);
    const paragraph = new Y.XmlElement("paragraph");
    paragraph.insert(0, [text]);
    doc.getXmlFragment(BODY).push([paragraph]);
  }
  return doc;
}

function paragraph(
  doc: Y.Doc,
  index: number,
): { block: Y.XmlElement; text: Y.XmlText } {
  const block = doc.getXmlFragment(BODY).get(index);
  if (!(block instanceof Y.XmlElement)) throw new Error("expected paragraph");
  const text = block.get(0);
  if (!(text instanceof Y.XmlText)) throw new Error("expected paragraph text");
  return { block, text };
}

function blockId(block: Y.XmlElement): Y.ID {
  const id = Y.createRelativePositionFromTypeIndex(block, 0, -1).type;
  if (id === null) throw new Error("expected block identity");
  return id;
}

it("preserves both duplicate seed blocks and a peer key on the second", () => {
  const base = ["alpha middle bravo", "dup", "dup", "charlie middle delta"];
  const source = makeDoc(911, base);
  const baseUpdate = Y.encodeStateAsUpdate(source);
  source.transact(() => {
    paragraph(source, 0).text.insert(0, "local ");
    paragraph(source, 3).text.insert(0, "local ");
  });
  const localUpdate = Y.encodeStateAsUpdate(source);
  const seed = makeDoc(912, [
    "alpha middle bravo seed",
    "dup",
    "dup",
    "charlie middle delta seed",
  ]);
  const before = Y.encodeStateAsUpdate(seed);
  const ids = [
    blockId(paragraph(seed, 1).block),
    blockId(paragraph(seed, 2).block),
  ];
  const peer = makeDoc(913, []);
  Y.applyUpdate(peer, before);
  const vector = Y.encodeStateVector(peer);
  paragraph(peer, 2).text.insert(1, "PEER");
  const peerUpdate = Y.encodeStateAsUpdate(peer, vector);
  const staged = stageProvedBodyReplay(
    ARTIFACT_ID,
    seed,
    {
      sourceDocGuid: "duplicate-source",
      baseUpdate,
      localUpdate,
      includedLocalSequence: 1,
    },
    "by-word",
  );
  if (staged.kind !== "placed" || staged.update === null)
    throw new Error("expected staged placement");
  expect([
    blockId(paragraph(seed, 1).block),
    blockId(paragraph(seed, 2).block),
  ]).toEqual(ids);
  for (const order of ["carry-first", "peer-first"] as const) {
    const recipient = makeDoc(order === "carry-first" ? 914 : 915, []);
    Y.applyUpdate(recipient, before);
    const updates =
      order === "carry-first"
        ? [staged.update, peerUpdate]
        : [peerUpdate, staged.update];
    for (const update of updates) Y.applyUpdate(recipient, update);
    expect([
      blockId(paragraph(recipient, 1).block),
      blockId(paragraph(recipient, 2).block),
    ]).toEqual(ids);
    expect(paragraph(recipient, 0).text.toString()).toBe(
      "alpha middle bravo seed",
    );
    expect(paragraph(recipient, 4).text.toString()).toBe(
      "local alpha middle bravo",
    );
    expect(paragraph(recipient, 5).text.toString()).toBe(
      "local charlie middle delta",
    );
    expect(paragraph(recipient, 1).text.toString()).toBe("dup");
    expect(paragraph(recipient, 2).text.toString()).toBe("dPEERup");
    expect(paragraph(recipient, 3).text.toString()).toBe(
      "charlie middle delta seed",
    );
  }
});
