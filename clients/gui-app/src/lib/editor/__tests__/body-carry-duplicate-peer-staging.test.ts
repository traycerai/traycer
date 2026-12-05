import { expect, it, onTestFinished } from "vitest";
import * as Y from "yjs";
import { artifactBodyFragmentName } from "@traycer/protocol/persistence/epic/artifacts";
import { stageArtifactBodyReplay } from "@/stores/epics/open-epic/runtime/worker/stage-artifact-body-replay";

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

function textId(text: Y.XmlText): Y.ID {
  const id = Y.createRelativePositionFromTypeIndex(text, 0, -1).type;
  if (id === null) throw new Error("expected text identity");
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
  const staged = stageArtifactBodyReplay(
    ARTIFACT_ID,
    seed,
    {
      sourceDocGuid: "duplicate-source",
      baseUpdate,
      localUpdate,
      includedLocalSequence: 1,
    },
    [],
  );
  if (staged.kind !== "placed" || staged.update === null)
    throw new Error("expected staged placement");
  expect([
    blockId(paragraph(seed, 2).block),
    blockId(paragraph(seed, 3).block),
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
      blockId(paragraph(recipient, 2).block),
      blockId(paragraph(recipient, 3).block),
    ]).toEqual(ids);
    expect(paragraph(recipient, 0).text.toString()).toBe(
      "alpha middle bravo seed",
    );
    expect(paragraph(recipient, 1).text.toString()).toBe(
      "local alpha middle bravo",
    );
    expect(paragraph(recipient, 5).text.toString()).toBe(
      "local charlie middle delta",
    );
    expect(paragraph(recipient, 2).text.toString()).toBe("dup");
    expect(paragraph(recipient, 3).text.toString()).toBe("dPEERup");
    expect(paragraph(recipient, 4).text.toString()).toBe(
      "charlie middle delta seed",
    );
  }
});

it.each([0, 1])(
  "keeps a peer edit on duplicate slot %i beside the person's changed twin",
  (peerIndex) => {
    const source = makeDoc(916, ["same", "same"]);
    const baseUpdate = Y.encodeStateAsUpdate(source);
    paragraph(source, 1).text.insert(4, " local");
    const localUpdate = Y.encodeStateAsUpdate(source);
    const seed = makeDoc(917, ["same", "same"]);
    const baseSeed = Y.encodeStateAsUpdate(seed);
    const peer = makeDoc(918, []);
    Y.applyUpdate(peer, baseSeed);
    const vector = Y.encodeStateVector(peer);
    paragraph(peer, peerIndex).text.insert(4, " peer");
    const peerUpdate = Y.encodeStateAsUpdate(peer, vector);
    Y.applyUpdate(seed, peerUpdate);
    const peerBlock = blockId(paragraph(seed, peerIndex).block);

    const staged = stageArtifactBodyReplay(
      ARTIFACT_ID,
      seed,
      {
        sourceDocGuid: "duplicate-edit-source",
        baseUpdate,
        localUpdate,
        includedLocalSequence: 1,
      },
      [],
    );
    if (staged.kind !== "placed" || staged.update === null)
      throw new Error("expected duplicate edit placement");
    const expected =
      peerIndex === 0
        ? ["same peer", "same local"]
        : ["same", "same peer", "same local"];
    for (const [index, updates] of [
      [staged.update, peerUpdate],
      [peerUpdate, staged.update],
    ].entries()) {
      const recipient = makeDoc(919 + index, []);
      Y.applyUpdate(recipient, baseSeed);
      for (const update of updates) Y.applyUpdate(recipient, update);
      expect(blockId(paragraph(recipient, peerIndex).block)).toEqual(peerBlock);
      expect(
        Array.from({ length: expected.length }, (_, blockIndex): unknown =>
          paragraph(recipient, blockIndex).text.toString(),
        ),
      ).toEqual(expected);
    }
  },
);

it("keeps a changed following paragraph beside the peer version after deleting its predecessor", () => {
  const source = makeDoc(920, ["A", "B"]);
  const baseUpdate = Y.encodeStateAsUpdate(source);
  source.getXmlFragment(BODY).delete(0, 1);
  paragraph(source, 0).text.insert(1, " local");
  const localUpdate = Y.encodeStateAsUpdate(source);
  const seed = makeDoc(921, ["A", "B"]);
  const baseSeed = Y.encodeStateAsUpdate(seed);
  const peer = makeDoc(922, []);
  Y.applyUpdate(peer, baseSeed);
  const vector = Y.encodeStateVector(peer);
  paragraph(peer, 1).text.insert(1, " peer");
  const peerUpdate = Y.encodeStateAsUpdate(peer, vector);
  Y.applyUpdate(seed, peerUpdate);
  const peerBlock = blockId(paragraph(seed, 1).block);
  const staged = stageArtifactBodyReplay(
    ARTIFACT_ID,
    seed,
    {
      sourceDocGuid: "delete-predecessor-source",
      baseUpdate,
      localUpdate,
      includedLocalSequence: 1,
    },
    [],
  );
  if (staged.kind !== "placed" || staged.update === null)
    throw new Error("expected predecessor deletion placement");

  for (const [index, updates] of [
    [staged.update, peerUpdate],
    [peerUpdate, staged.update],
  ].entries()) {
    const recipient = makeDoc(923 + index, []);
    Y.applyUpdate(recipient, baseSeed);
    for (const update of updates) Y.applyUpdate(recipient, update);
    expect(blockId(paragraph(recipient, 0).block)).toEqual(peerBlock);
    expect(
      [0, 1].map((blockIndex): unknown =>
        paragraph(recipient, blockIndex).text.toString(),
      ),
    ).toEqual(["B peer", "B local"]);
  }
});

it("preserves a peer insertion in a split leaf while deleting from another leaf", () => {
  const source = makeDoc(924, []);
  const sourceText = new Y.XmlElement("paragraph");
  sourceText.insert(0, [new Y.XmlText("a"), new Y.XmlText("bc")]);
  source.getXmlFragment(BODY).push([sourceText]);
  const baseUpdate = Y.encodeStateAsUpdate(source);
  const sourceLeaf = sourceText.get(1);
  if (!(sourceLeaf instanceof Y.XmlText))
    throw new Error("expected source leaf");
  sourceLeaf.delete(0, 1);
  const localUpdate = Y.encodeStateAsUpdate(source);

  const seed = makeDoc(925, []);
  const seedText = new Y.XmlElement("paragraph");
  seedText.insert(0, [new Y.XmlText("ab"), new Y.XmlText("c")]);
  seed.getXmlFragment(BODY).push([seedText]);
  const baseSeed = Y.encodeStateAsUpdate(seed);
  const peer = makeDoc(926, []);
  Y.applyUpdate(peer, baseSeed);
  const peerLeaf = paragraph(peer, 0).block.get(1);
  if (!(peerLeaf instanceof Y.XmlText)) throw new Error("expected peer leaf");
  const vector = Y.encodeStateVector(peer);
  peerLeaf.insert(1, " peer");
  const peerUpdate = Y.encodeStateAsUpdate(peer, vector);
  const peerLeafId = textId(peerLeaf);

  const staged = stageArtifactBodyReplay(
    ARTIFACT_ID,
    seed,
    {
      sourceDocGuid: "split-leaf-source",
      baseUpdate,
      localUpdate,
      includedLocalSequence: 1,
    },
    [],
  );
  if (staged.kind !== "placed" || staged.update === null)
    throw new Error("expected split-leaf deletion placement");
  for (const [index, updates] of [
    [staged.update, peerUpdate],
    [peerUpdate, staged.update],
  ].entries()) {
    const recipient = makeDoc(927 + index, []);
    Y.applyUpdate(recipient, baseSeed);
    for (const update of updates) Y.applyUpdate(recipient, update);
    const block = paragraph(recipient, 0).block;
    const leaves = [block.get(0), block.get(1)];
    expect(
      leaves.map((leaf): unknown =>
        leaf instanceof Y.XmlText ? leaf.toString() : null,
      ),
    ).toEqual(["a", "c peer"]);
    const secondLeaf = paragraph(recipient, 0).block.get(1);
    if (!(secondLeaf instanceof Y.XmlText))
      throw new Error("expected second leaf");
    expect(textId(secondLeaf)).toEqual(peerLeafId);
  }
});

it("does not silently credit an exact B match when the person edits A to B", () => {
  const source = makeDoc(933, ["A", "B"]);
  const baseUpdate = Y.encodeStateAsUpdate(source);
  const first = paragraph(source, 0).text;
  first.delete(0, first.length);
  first.insert(0, "B");
  const localUpdate = Y.encodeStateAsUpdate(source);

  const seed = makeDoc(934, ["B", "A", "X"]);
  const baseSeed = Y.encodeStateAsUpdate(seed);
  const seedIds = [0, 1, 2].map((index) =>
    blockId(paragraph(seed, index).block),
  );
  const peer = makeDoc(936, []);
  Y.applyUpdate(peer, baseSeed);
  const peerVector = Y.encodeStateVector(peer);
  paragraph(peer, 2).text.insert(1, " peer");
  const peerUpdate = Y.encodeStateAsUpdate(peer, peerVector);
  const staged = stageArtifactBodyReplay(
    ARTIFACT_ID,
    seed,
    {
      sourceDocGuid: "edited-a-to-b-at-reversed-boundary",
      baseUpdate,
      localUpdate,
      includedLocalSequence: 1,
    },
    [],
  );
  if (staged.kind !== "placed" || staged.update === null)
    throw new Error("expected edited block placement");

  for (const [index, updates] of [
    [staged.update, peerUpdate],
    [peerUpdate, staged.update],
  ].entries()) {
    const recipient = makeDoc(935 + index, []);
    Y.applyUpdate(recipient, baseSeed);
    for (const update of updates) Y.applyUpdate(recipient, update);
    expect(recipient.getXmlFragment(BODY).toJSON()).toBe(
      "<paragraph>B</paragraph><paragraph>B</paragraph><paragraph>A</paragraph><paragraph>X peer</paragraph>",
    );
    expect(
      [1, 2, 3].map((blockIndex) =>
        blockId(paragraph(recipient, blockIndex).block),
      ),
    ).toEqual(seedIds);
  }
});
