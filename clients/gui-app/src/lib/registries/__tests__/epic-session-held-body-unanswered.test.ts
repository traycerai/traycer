/**
 * Held edits moved to a server that does not say which of them arrived: it is
 * too old to be asked, or it keeps no record of the document they were made in.
 */
import { waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it } from "vitest";
import * as Y from "yjs";
import {
  edits,
  openReleaseRig,
  paragraphBodyDoc,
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

const known = "alpha zwei one";
const typedInMiddle = ["alpha zwei Zug one"];
const nobodyKnows = { pool: 7, computer: 7 };

it("puts a word typed in the middle into its line as the pool goes and a computer takes over", async () => {
  const rig = await openReleaseRig({
    name: "unanswered-middle-to-computer",
    paragraphs: [known],
    minors: nobodyKnows,
    staysOnComputer: false,
  });
  rig.typeWithoutSending(edits.after(0, "zwei", "Zug"));
  await rig.poolLeaves();
  await rig.computerSeeds({ paragraphs: [known], position: 72 });
  await rig.drive();
  expect(rig.computerSaved()).toEqual(typedInMiddle);
  expect(rig.snapshot().shown).toEqual(typedInMiddle);
});

it("puts a word typed in the middle into its line as the computer goes and another one takes over", async () => {
  const rig = await openReleaseRig({
    name: "unanswered-middle-to-other-computer",
    paragraphs: [known],
    minors: nobodyKnows,
    staysOnComputer: true,
  });
  rig.sameComputerAway();
  rig.typeWithoutSending(edits.after(0, "zwei", "Zug"));
  await rig.otherComputerSeeds({ paragraphs: [known], position: 72 });
  await rig.drive();
  expect(rig.computerSaved()).toEqual(typedInMiddle);
  expect(rig.snapshot().shown).toEqual(typedInMiddle);
});

it("puts a word typed in the middle into its line as the computer goes and the pool takes over", async () => {
  const rig = await openReleaseRig({
    name: "unanswered-middle-to-pool",
    paragraphs: [known],
    minors: nobodyKnows,
    staysOnComputer: true,
  });
  const { receipt } = rig.saveSourceSeed(72);
  const seed = paragraphBodyDoc(rig.artifactId, [known], 4101);
  rig.sameComputerAway();
  rig.typeWithoutSending(edits.after(0, "zwei", "Zug"));
  const pool = await rig.openPoolFromComputer({
    position: 72,
    update: Y.encodeStateAsUpdate(seed),
    receipt: { ...receipt, docGuid: "somebody-else" },
  });
  seed.destroy();
  await pool.deliverSeed();
  await waitFor(async () => {
    await pool.acknowledgeWrites();
    expect(pool.saved()).toEqual(typedInMiddle);
  });
  expect(rig.snapshot().shown).toEqual(typedInMiddle);
});

const splitsBeforeOne: BodyEdit = (body) => {
  const line = body.get(0);
  const text = line instanceof Y.XmlElement ? line.get(0) : null;
  if (!(text instanceof Y.XmlText)) throw new Error("expected text");
  body.doc?.transact(() => {
    text.delete(text.length - " one".length, " one".length);
    const rest = new Y.XmlElement("paragraph");
    rest.push([new Y.XmlText(" one")]);
    body.insert(1, [rest]);
  });
};

it.each([
  {
    then: "deletes another one in the line",
    next: edits.remove(0, "zwei"),
    own: ["alpha Zug one"],
  },
  {
    then: "presses Enter after it",
    next: splitsBeforeOne,
    own: ["alpha zwei Zug", " one"],
  },
])(
  "updates the unchanged pool line in place where the writer types a word and then $then",
  async ({ next, own }) => {
    const rig = await openReleaseRig({
      name: `unanswered-middle-then-${String(own.length)}`,
      paragraphs: [known],
      minors: nobodyKnows,
      staysOnComputer: true,
    });
    const { receipt } = rig.saveSourceSeed(72);
    const seed = paragraphBodyDoc(rig.artifactId, [known], 4101);
    rig.sameComputerAway();
    rig.typeWithoutSending(edits.after(0, "zwei", "Zug"));
    rig.typeWithoutSending(next);
    const pool = await rig.openPoolFromComputer({
      position: 72,
      update: Y.encodeStateAsUpdate(seed),
      receipt: { ...receipt, docGuid: "somebody-else" },
    });
    seed.destroy();
    await pool.deliverSeed();
    await waitFor(async () => {
      await pool.acknowledgeWrites();
      expect(pool.saved()).toEqual(own);
    });
    expect(rig.snapshot().shown).toEqual(own);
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

it("updates an unchanged line in place across an inline swap and a follow-up edit", async () => {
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
    name: "unanswered-next-edit-unchanged",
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
  ).toBe('<paragraph>see<mention id="B"></mention>ok next</paragraph>');
  saved.destroy();
});

it("puts the next edit into the person's own copy of a changed line, not into a third one", async () => {
  const makeBody =
    (suffix: string) =>
    (
      artifactId: string,
      _paragraphs: readonly string[],
      clientId: number,
    ): Y.Doc => {
      const doc = new Y.Doc();
      doc.clientID = clientId;
      const line = new Y.XmlElement("paragraph");
      line.push([
        new Y.XmlText("see"),
        lineBreak(),
        new Y.XmlText(`ok${suffix}`),
      ]);
      doc.getXmlFragment(artifactBodyFragmentName(artifactId)).push([line]);
      return doc;
    };
  const rig = await openReleaseRig({
    name: "unanswered-next-edit",
    paragraphs: [],
    minors: { pool: 7, computer: 7 },
    staysOnComputer: false,
    makeBody: makeBody(""),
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
  await rig.computerSeeds({
    paragraphs: [],
    makeBody: makeBody(" peer"),
    position: 72,
  });
  await rig.drive();

  const saved = new Y.Doc();
  Y.applyUpdate(saved, rig.computerSavedUpdate());
  expect(
    saved.getXmlFragment(artifactBodyFragmentName(rig.artifactId)).toJSON(),
  ).toBe(
    '<paragraph>see<hardbreak></hardbreak>ok peer</paragraph><paragraph>see<mention id="B"></mention>ok next</paragraph>',
  );
  saved.destroy();
});
