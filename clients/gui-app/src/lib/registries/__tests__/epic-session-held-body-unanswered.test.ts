/**
 * Held edits moved to a server that does not say which of them arrived: it is
 * too old to be asked, or it keeps no record of the document they were made in.
 */
import { afterEach, beforeEach, expect, it } from "vitest";
import * as Y from "yjs";
import {
  edits,
  openReleaseRig,
  prepareHeldBodyReleaseWorld,
  type BodyEdit,
} from "@/lib/registries/test-support/epic-session-held-body-release-rig";
import { artifactBodyFragmentName } from "@traycer/protocol/persistence/epic/artifacts";

let reset: (() => void) | null = null;
beforeEach(() => {
  reset = prepareHeldBodyReleaseWorld();
});
afterEach(() => {
  reset?.();
  reset = null;
});

it.each([
  { minor: 7, saved: ["published words theirs"], places: "nothing" },
  {
    minor: 6,
    saved: ["published words theirs", "published words here"],
    places: "the word again",
  },
])(
  "places $places where a server at minor $minor had the word, and someone deleted it",
  async ({ minor, saved }) => {
    const rig = await openReleaseRig({
      name: `unanswered-minor-${String(minor)}`,
      paragraphs: ["published words"],
      minors: { pool: 7, computer: minor },
      staysOnComputer: false,
    });
    await rig.type(edits.append(0, "here"));
    rig.serversRecordWhatArrived("sent");
    await rig.poolLeaves();
    await rig.computerSeeds({
      paragraphs: ["published words theirs"],
      position: 72,
    });
    await rig.drive();
    expect(rig.computerSaved()).toEqual(saved);
  },
);

function lineBreak(): Y.XmlElement {
  return new Y.XmlElement("hardBreak");
}

function mention(id: string): Y.XmlElement {
  const element = new Y.XmlElement("mention");
  element.setAttribute("id", id);
  return element;
}

it("puts the next edit into the person's own copy of a line, not into a third one", async () => {
  const makeBody = (
    artifactId: string,
    _paragraphs: readonly string[],
    clientId: number,
  ): Y.Doc => {
    const doc = new Y.Doc();
    doc.clientID = clientId;
    const line = new Y.XmlElement("paragraph");
    line.push([new Y.XmlText("see"), lineBreak(), new Y.XmlText("ok")]);
    doc.getXmlFragment(artifactBodyFragmentName(artifactId)).push([line]);
    return doc;
  };
  const rig = await openReleaseRig({
    name: "unanswered-next-edit",
    paragraphs: [],
    minors: { pool: 7, computer: 7 },
    staysOnComputer: false,
    makeBody,
  });
  const swap: BodyEdit = (body) => {
    const line = body.get(0);
    if (!(line instanceof Y.XmlElement)) throw new Error("expected a line");
    body.doc?.transact(() => {
      line.delete(1, 1);
      line.insert(1, [mention("B")]);
    });
  };
  const typeOn: BodyEdit = (body) => {
    const line = body.get(0);
    const text = line instanceof Y.XmlElement ? line.get(2) : null;
    if (!(text instanceof Y.XmlText)) throw new Error("expected text");
    text.insert(text.length, " next");
  };
  rig.typeWithoutSending(swap);
  rig.typeWithoutSending(typeOn);
  await rig.poolLeaves();
  await rig.computerSeeds({ paragraphs: [], makeBody, position: 72 });
  await rig.drive();

  const saved = new Y.Doc();
  Y.applyUpdate(saved, rig.computerSavedUpdate());
  expect(
    saved.getXmlFragment(artifactBodyFragmentName(rig.artifactId)).toJSON(),
  ).toBe(
    '<paragraph>see<hardbreak></hardbreak>ok</paragraph><paragraph>see<mention id="B"></mention>ok next</paragraph>',
  );
  saved.destroy();
});
