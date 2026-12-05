import { describe, expect, it, onTestFinished } from "vitest";
import * as Y from "yjs";
import { artifactBodyFragmentName } from "@traycer/protocol/persistence/epic/artifacts";
import { stageArtifactBodyReplay } from "@/stores/epics/open-epic/runtime/worker/stage-artifact-body-replay";

const ARTIFACT_ID = "spec-split-peer";
const BODY = artifactBodyFragmentName(ARTIFACT_ID);

function createDoc(client: number): Y.Doc {
  const doc = new Y.Doc();
  doc.clientID = client;
  onTestFinished(() => doc.destroy());
  return doc;
}

function addParagraph(doc: Y.Doc, value: string): Y.XmlText {
  const text = new Y.XmlText();
  text.insert(0, value);
  const paragraph = new Y.XmlElement("paragraph");
  paragraph.insert(0, [text]);
  doc.getXmlFragment(BODY).push([paragraph]);
  return text;
}

function paragraph(
  doc: Y.Doc,
  index: number,
): { block: Y.XmlElement; text: Y.XmlText } {
  const block = doc.getXmlFragment(BODY).get(index);
  if (!(block instanceof Y.XmlElement)) throw new Error("expected paragraph");
  const text = block.get(0);
  if (!(text instanceof Y.XmlText)) throw new Error("expected text");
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

describe("staging edits to two changed seed paragraphs", () => {
  it("preserves both block identities and a concurrent key on the second paragraph", () => {
    const source = createDoc(881);
    const sourceFirst = addParagraph(source, "alpha");
    const sourceSecond = addParagraph(source, "bravo");
    const baseUpdate = Y.encodeStateAsUpdate(source);
    source.transact(() => {
      sourceFirst.insert(sourceFirst.length, " local");
      sourceSecond.insert(sourceSecond.length, " local");
    });
    const localUpdate = Y.encodeStateAsUpdate(source);

    const seed = createDoc(882);
    addParagraph(seed, "alpha peer");
    addParagraph(seed, "bravo peer");
    const before = Y.encodeStateAsUpdate(seed);
    const ids = [
      blockId(paragraph(seed, 0).block),
      blockId(paragraph(seed, 1).block),
    ];
    const peer = createDoc(883);
    Y.applyUpdate(peer, before);
    const peerVector = Y.encodeStateVector(peer);
    paragraph(peer, 1).text.insert(0, "key ");
    const peerUpdate = Y.encodeStateAsUpdate(peer, peerVector);

    const result = stageArtifactBodyReplay(
      ARTIFACT_ID,
      seed,
      {
        sourceDocGuid: "split-source",
        baseUpdate,
        localUpdate,
        includedLocalSequence: 1,
      },
      [],
    );
    if (result.kind !== "placed" || result.update === null)
      throw new Error("expected staged paragraphs");
    expect([
      blockId(paragraph(seed, 0).block),
      blockId(paragraph(seed, 2).block),
    ]).toEqual(ids);

    const left = createDoc(884);
    const right = createDoc(885);
    Y.applyUpdate(left, before);
    Y.applyUpdate(right, before);
    Y.applyUpdate(left, result.update);
    Y.applyUpdate(left, peerUpdate);
    Y.applyUpdate(right, peerUpdate);
    Y.applyUpdate(right, result.update);
    for (const doc of [left, right]) {
      expect([
        blockId(paragraph(doc, 0).block),
        blockId(paragraph(doc, 2).block),
      ]).toEqual(ids);
      expect([
        paragraph(doc, 0).text.toString(),
        paragraph(doc, 1).text.toString(),
        paragraph(doc, 2).text.toString(),
        paragraph(doc, 3).text.toString(),
      ]).toEqual([
        "alpha peer",
        "alpha local",
        "key bravo peer",
        "bravo local",
      ]);
    }
  });
});

it("keeps the split successor and peer key before the authored hard-break paragraph", () => {
  const source = createDoc(886);
  const sourceBlock = new Y.XmlElement("paragraph");
  sourceBlock.insert(0, [new Y.XmlText("a"), new Y.XmlText("bc")]);
  source.getXmlFragment(BODY).push([sourceBlock]);
  const baseUpdate = Y.encodeStateAsUpdate(source);
  sourceBlock.insert(1, [new Y.XmlElement("hardBreak")]);
  const localUpdate = Y.encodeStateAsUpdate(source);

  const seed = createDoc(887);
  const seedBlock = new Y.XmlElement("paragraph");
  seedBlock.insert(0, [new Y.XmlText("ab"), new Y.XmlText("c")]);
  seed.getXmlFragment(BODY).push([seedBlock]);
  const baseSeed = Y.encodeStateAsUpdate(seed);
  const successorBlockId = blockId(seedBlock);
  const successorLeaf = seedBlock.get(0);
  const trailingLeaf = seedBlock.get(1);
  if (
    !(successorLeaf instanceof Y.XmlText) ||
    !(trailingLeaf instanceof Y.XmlText)
  )
    throw new Error("expected the split successor leaves");
  const successorLeafId = textId(successorLeaf);
  const trailingLeafId = textId(trailingLeaf);

  const peer = createDoc(888);
  Y.applyUpdate(peer, baseSeed);
  const peerVector = Y.encodeStateVector(peer);
  const peerBlock = paragraph(peer, 0).block;
  const peerLeaf = peerBlock.get(0);
  if (!(peerLeaf instanceof Y.XmlText))
    throw new Error("expected peer text leaf");
  peerLeaf.insert(2, "!");
  const peerUpdate = Y.encodeStateAsUpdate(peer, peerVector);
  const staged = stageArtifactBodyReplay(
    ARTIFACT_ID,
    seed,
    {
      sourceDocGuid: "hard-break-split-source",
      baseUpdate,
      localUpdate,
      includedLocalSequence: 1,
    },
    [],
  );
  if (staged.kind !== "placed" || staged.update === null)
    throw new Error("expected split hard-break placement");

  for (const [index, updates] of [
    [staged.update, peerUpdate],
    [peerUpdate, staged.update],
  ].entries()) {
    const recipient = createDoc(889 + index);
    Y.applyUpdate(recipient, baseSeed);
    for (const update of updates) Y.applyUpdate(recipient, update);
    const fragment = recipient.getXmlFragment(BODY);
    expect(fragment.length).toBe(2);
    const carried = paragraph(recipient, 0);
    expect(blockId(carried.block)).toEqual(successorBlockId);
    const carriedLeaves = [carried.block.get(0), carried.block.get(1)];
    expect(
      carriedLeaves.map((leaf): unknown =>
        leaf instanceof Y.XmlText ? leaf.toString() : null,
      ),
    ).toEqual(["ab!", "c"]);
    if (
      !(carriedLeaves[0] instanceof Y.XmlText) ||
      !(carriedLeaves[1] instanceof Y.XmlText)
    )
      throw new Error("expected retained successor text leaves");
    expect(textId(carriedLeaves[0])).toEqual(successorLeafId);
    expect(textId(carriedLeaves[1])).toEqual(trailingLeafId);

    const authored = paragraph(recipient, 1).block;
    expect(authored.length).toBe(3);
    expect(authored.get(0).toJSON()).toBe("a");
    expect(authored.get(1)).toMatchObject({ nodeName: "hardBreak" });
    expect(authored.get(2).toJSON()).toBe("bc");
  }
});

it("keeps disjoint quote deletions in separate nonempty quote blocks", () => {
  const quoted = (doc: Y.Doc, values: readonly string[]) => {
    const quote = new Y.XmlElement("blockquote");
    quote.insert(
      0,
      values.map((value) => {
        const text = new Y.XmlText();
        text.insert(0, value);
        const paragraph = new Y.XmlElement("paragraph");
        paragraph.insert(0, [text]);
        return paragraph;
      }),
    );
    doc.getXmlFragment(BODY).push([quote]);
    return quote;
  };
  const source = createDoc(940);
  const sourceQuote = quoted(source, ["A", "B"]);
  addParagraph(source, "Tail");
  const baseUpdate = Y.encodeStateAsUpdate(source);
  sourceQuote.delete(0, 1);
  const localUpdate = Y.encodeStateAsUpdate(source);

  const seed = createDoc(941);
  quoted(seed, ["A", "B"]);
  addParagraph(seed, "Tail");
  const tailBlock = paragraph(seed, 1).block;
  const tailId = blockId(tailBlock);
  const baseSeed = Y.encodeStateAsUpdate(seed);
  const peer = createDoc(942);
  Y.applyUpdate(peer, baseSeed);
  const peerQuote = peer.getXmlFragment(BODY).get(0);
  if (!(peerQuote instanceof Y.XmlElement))
    throw new Error("expected peer quote");
  const peerQuoteId = blockId(peerQuote);
  const peerA = peerQuote.toArray()[0];
  if (!(peerA instanceof Y.XmlElement))
    throw new Error("expected peer A paragraph");
  const peerAId = blockId(peerA);
  peerQuote.delete(1, 1);
  const peerUpdate = Y.encodeStateAsUpdate(peer, Y.encodeStateVector(seed));
  Y.applyUpdate(seed, peerUpdate);
  const staged = stageArtifactBodyReplay(
    ARTIFACT_ID,
    seed,
    {
      sourceDocGuid: "quote-delete-source",
      baseUpdate,
      localUpdate,
      includedLocalSequence: 1,
    },
    [],
  );
  if (staged.kind !== "placed" || staged.update === null)
    throw new Error("expected disjoint quote deletion placement");

  for (const [index, updates] of [
    [staged.update, peerUpdate],
    [peerUpdate, staged.update],
  ].entries()) {
    const recipient = createDoc(943 + index);
    Y.applyUpdate(recipient, baseSeed);
    for (const update of updates) Y.applyUpdate(recipient, update);
    const body = recipient.getXmlFragment(BODY);
    expect(body.toJSON()).toBe(
      "<blockquote><paragraph>A</paragraph></blockquote><blockquote><paragraph>B</paragraph></blockquote><paragraph>Tail</paragraph>",
    );
    const peerBlock = body.get(0);
    const authoredBlock = body.get(1);
    if (
      !(peerBlock instanceof Y.XmlElement) ||
      !(authoredBlock instanceof Y.XmlElement)
    )
      throw new Error("expected quote blocks");
    expect(blockId(peerBlock)).toEqual(peerQuoteId);
    const peerChildren = peerBlock.toArray();
    const authoredChildren = authoredBlock.toArray();
    expect(peerChildren).toHaveLength(1);
    expect(authoredChildren).toHaveLength(1);
    if (
      !(peerChildren[0] instanceof Y.XmlElement) ||
      !(authoredChildren[0] instanceof Y.XmlElement)
    )
      throw new Error("expected quote child paragraphs");
    expect(blockId(peerChildren[0])).toEqual(peerAId);
    const tailBlock = body.get(2);
    if (!(tailBlock instanceof Y.XmlElement)) throw new Error("expected Tail");
    expect(blockId(tailBlock)).toEqual(tailId);
  }
});
