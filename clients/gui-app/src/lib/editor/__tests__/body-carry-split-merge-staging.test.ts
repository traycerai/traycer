import { describe, expect, it, onTestFinished } from "vitest";
import * as Y from "yjs";
import { artifactBodyFragmentName } from "@traycer/protocol/persistence/epic/artifacts";
import { stageProvedBodyReplay } from "@/stores/epics/open-epic/runtime/worker/stage-artifact-body-replay";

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

    const result = stageProvedBodyReplay(
      ARTIFACT_ID,
      seed,
      {
        sourceDocGuid: "split-source",
        baseUpdate,
        localUpdate,
        includedLocalSequence: 1,
      },
      "by-word",
    );
    if (result.kind !== "placed" || result.update === null)
      throw new Error("expected staged paragraphs");
    expect([
      blockId(paragraph(seed, 0).block),
      blockId(paragraph(seed, 1).block),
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
        blockId(paragraph(doc, 1).block),
      ]).toEqual(ids);
      expect([
        paragraph(doc, 0).text.toString(),
        paragraph(doc, 1).text.toString(),
        paragraph(doc, 2).text.toString(),
        paragraph(doc, 3).text.toString(),
      ]).toEqual([
        "alpha peer",
        "key bravo peer",
        "alpha local",
        "bravo local",
      ]);
    }
  });
});
