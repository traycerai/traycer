import { expect, it, onTestFinished } from "vitest";
import * as Y from "yjs";
import { artifactBodyFragmentName } from "@traycer/protocol/persistence/epic/artifacts";
import { stageArtifactBodyReplay } from "@/stores/epics/open-epic/runtime/worker/stage-artifact-body-replay";

const key = "authored-body";
const body = artifactBodyFragmentName(key);

function documentWithHeadings(...names: string[]) {
  const doc = new Y.Doc();
  onTestFinished(() => doc.destroy());
  const headings = names.map((name) => {
    const heading = new Y.XmlElement("heading");
    heading.setAttribute("level", "1");
    heading.push([new Y.XmlText(name)]);
    return heading;
  });
  doc.getXmlFragment(body).push(headings);
  return { doc, headings };
}

function stage(base: Uint8Array, local: Y.Doc, seed: Y.Doc) {
  return stageArtifactBodyReplay(
    key,
    seed,
    {
      baseUpdate: base,
      localUpdate: Y.encodeStateAsUpdate(local),
      sourceDocGuid: local.guid,
      includedLocalSequence: 1,
    },
    [],
  );
}

it("keeps both peer heading identities in peer order and pairs each authored heading with its peer by position", () => {
  const local = documentWithHeadings("a", "b");
  const base = Y.encodeStateAsUpdate(local.doc);
  local.headings[0].setAttribute("level", "2");
  local.headings[1].setAttribute("level", "3");
  const seed = documentWithHeadings("b", "a");
  expect(stage(base, local.doc, seed.doc).kind).toBe("placed");
  const fragment = seed.doc.getXmlFragment(body);
  expect(fragment.toJSON()).toBe(
    '<heading level="1">b</heading><heading level="2">a</heading><heading level="1">a</heading><heading level="3">b</heading>',
  );
  expect(fragment.get(0)).toBe(seed.headings[0]);
  expect(fragment.get(2)).toBe(seed.headings[1]);
});

it("holds a cut whose independently readable local history omits the base", () => {
  const base = documentWithHeadings("a");
  const local = documentWithHeadings("b");
  const seed = documentWithHeadings("a");
  const before = Y.encodeStateAsUpdate(seed.doc);
  expect(stage(Y.encodeStateAsUpdate(base.doc), local.doc, seed.doc)).toEqual({
    kind: "unplaced",
  });
  expect(Y.encodeStateAsUpdate(seed.doc)).toEqual(before);
});

it("replays deletion of the last heading as an empty editor paragraph", () => {
  const local = documentWithHeadings("a");
  const base = Y.encodeStateAsUpdate(local.doc);
  local.doc.getXmlFragment(body).delete(0, 1);
  const seed = documentWithHeadings("a");
  const result = stage(base, local.doc, seed.doc);
  if (result.kind !== "placed")
    throw new Error("Expected the deletion to place");
  expect(result.update).toBeInstanceOf(Uint8Array);
  expect(seed.doc.getXmlFragment(body).toJSON()).toBe(
    "<paragraph></paragraph>",
  );
});
