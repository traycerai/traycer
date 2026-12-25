/**
 * When another server takes over, the window places its unsaved edits there
 * again and says in the same message which of its edits those are. The server
 * refuses the message when it took in another server's version since.
 */
import { cleanup } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import * as Y from "yjs";
import {
  edits,
  openReleaseRig,
  prepareHeldBodyReleaseWorld,
  type BodyEdit,
  type ReleaseRig,
} from "@/lib/registries/test-support/epic-session-held-body-release-rig";
import type { CapturedPoolBodyLane } from "@/lib/registries/test-support/epic-session-pool-test-support";

const START = "Doc B start.";
const MINORS = { pool: 8, computer: 8 };

let restore: (() => void) | null = null;
let serial = 0;

beforeEach(() => {
  restore = prepareHeldBodyReleaseWorld();
});

afterEach(() => {
  cleanup();
  restore?.();
  restore = null;
});

/** The document the window shows, as it stands now. */
function readShown(rig: ReleaseRig): { client: number; holds: Y.Snapshot } {
  const read: { now: { client: number; holds: Y.Snapshot } | null } = {
    now: null,
  };
  rig.typeWithoutSending(({ doc }) => {
    if (doc !== null)
      read.now = { client: doc.clientID, holds: Y.snapshot(doc) };
  });
  if (read.now === null) throw new Error("expected a shown document");
  return read.now;
}

interface LeftPool {
  readonly rig: ReleaseRig;
  readonly poolGuid: string;
  readonly shown: { readonly client: number; readonly holds: Y.Snapshot };
}

/** Edited on the pool, which leaves before it answers `unanswered`. */
async function leavesPool({
  paragraph,
  answered,
  unanswered,
}: {
  readonly paragraph: string;
  readonly answered: string | null;
  readonly unanswered: readonly BodyEdit[];
}): Promise<LeftPool> {
  serial += 1;
  const name = `placed-${String(serial)}`;
  const rig = await openReleaseRig({
    name,
    paragraphs: [paragraph],
    minors: MINORS,
    staysOnComputer: false,
  });
  if (answered !== null) {
    await rig.type(edits.suffix(0, answered));
    await rig.poolAnswers(undefined, undefined);
  }
  rig.serversRecordWhatArrived("answered");
  for (const edit of unanswered) await rig.type(edit);
  const shown = readShown(rig);
  await rig.poolLeaves();
  return { rig, poolGuid: `${name}-pool-guid`, shown };
}

const typing = (text: string): BodyEdit[] =>
  [...text].map((letter) => edits.suffix(0, letter));

const leavesPoolWithCat = () =>
  leavesPool({
    paragraph: START,
    answered: null,
    unanswered: typing(" cat"),
  });

function placingsOf(lanes: readonly CapturedPoolBodyLane[]) {
  return lanes
    .flatMap(({ updates }) => updates)
    .flatMap(({ placed }) => (placed === null ? [] : [placed]));
}

function snapshotOf(base64: string): Y.Snapshot {
  return Y.decodeSnapshot(
    Uint8Array.from(atob(base64), (character) => character.charCodeAt(0)),
  );
}

describe("what the window states with the edits it places again", () => {
  it("names all it typed in the earlier document, in the message that places it", async () => {
    const { rig, poolGuid, shown } = await leavesPoolWithCat();
    await rig.computerSeeds({ paragraphs: [START], position: 71 });
    await rig.drive();
    expect(rig.computerSaved()).toEqual([`${START} cat`]);

    const [placed, ...more] = placingsOf(rig.computerBodyLanes());
    expect(more).toEqual([]);
    expect(placed.onPublishedSeq).toBe(71);
    expect(placed.sessions.map(({ docGuid }) => docGuid)).toEqual([poolGuid]);
    const stated = snapshotOf(placed.sessions[0].snapshotBase64);
    expect(stated.sv).toEqual(new Map([[shown.client, " cat".length]]));
    expect(stated.ds.clients.size).toBe(0);
  }, 30_000);

  it("counts from the first letter where the server's record names the start", async () => {
    const { rig, shown } = await leavesPool({
      paragraph: START,
      answered: " one",
      unanswered: typing(" two"),
    });
    await rig.computerSeeds({ paragraphs: [`${START} one`], position: 71 });
    await rig.drive();
    expect(rig.computerSaved()).toEqual([`${START} one two`]);
    const [placed] = placingsOf(rig.computerBodyLanes());
    expect(snapshotOf(placed.sessions[0].snapshotBase64).sv).toEqual(
      new Map([[shown.client, " one two".length]]),
    );
  }, 30_000);

  it("says nothing where the server named no position", async () => {
    const { rig } = await leavesPoolWithCat();
    await rig.computerSeeds({ paragraphs: [START], position: undefined });
    await rig.drive();
    expect(rig.computerSaved()).toEqual([`${START} cat`]);
    expect(placingsOf(rig.computerBodyLanes())).toEqual([]);
  }, 30_000);

  it("asks again when a newer version arrives before the answer, and names its position", async () => {
    const { rig } = await leavesPoolWithCat();
    const askedAt = rig.computerMergesBeforeItAnswers(
      edits.after(0, "Doc B", "really"),
    );
    await rig.computerSeeds({ paragraphs: [START], position: 71 });
    await rig.reaches({ text: ["Doc B really start. cat"], order: "exact" });
    const [placed, ...more] = placingsOf(rig.computerBodyLanes());
    expect(more).toEqual([]);
    expect(askedAt).toEqual([71, 72]);
    expect(placed.onPublishedSeq).toBe(72);
  }, 30_000);

  it("names a deletion the window made in both documents", async () => {
    const { rig } = await leavesPool({
      paragraph: `${START} one`,
      answered: null,
      unanswered: [edits.remove(0, "one")],
    });
    await rig.computerSeeds({ paragraphs: [`${START} one`], position: 71 });
    await rig.drive();
    expect(rig.computerSaved()).toEqual([START]);
    const [placed] = placingsOf(rig.computerBodyLanes());
    const stated = snapshotOf(placed.sessions[0].snapshotBase64);
    expect(stated.sv.size).toBe(0);
    expect(
      [...stated.ds.clients.values()].flat().map(({ len }) => len),
    ).toEqual([" one".length]);
  }, 30_000);

  it("on the way back names what it placed and typed on the server between", async () => {
    const { rig, poolGuid, shown } = await leavesPoolWithCat();
    await rig.computerSeeds({ paragraphs: [START], position: 71 });
    await rig.drive();
    await rig.type(edits.suffix(0, " dog"));
    await rig.drive();
    expect(rig.computerSaved()).toEqual([`${START} cat dog`]);
    const between = new Map<number, number>();
    for (const { update } of rig
      .computerBodyLanes()
      .flatMap(({ updates }) => updates))
      for (const { id, length } of Y.decodeUpdate(update).structs)
        between.set(
          id.client,
          Math.max(between.get(id.client) ?? 0, id.clock + length),
        );

    // The next server took in the first document, and nothing of the second.
    const { sessionRecords, sessions } = rig.transportSpy;
    const earlier = sessions.length;
    sessionRecords.clear();
    sessionRecords.set(poolGuid, shown.holds);
    rig.computerAway();
    await rig.secondPoolSeeds({ paragraphs: [`${START} cat`] }, 72);
    await rig.drive();
    expect(rig.computerSaved()).toEqual([`${START} cat dog`]);

    const placings = placingsOf(sessions[earlier].bodyLanes);
    expect(placings).toHaveLength(1);
    expect(placings[0].sessions).toHaveLength(1);
    expect(placings[0].sessions[0].docGuid).not.toBe(poolGuid);
    expect(snapshotOf(placings[0].sessions[0].snapshotBase64).sv).toEqual(
      between,
    );
  }, 30_000);
});

/** Where no server says which edits arrived, these are never placed. */
describe("letters typed and deleted again before the server left", () => {
  // `edits.remove` takes the character before the word with it.
  const again = edits.remove(0, "xq");

  it.each([
    {
      what: "at the end",
      list: [...typing(" cat xq"), again],
      saved: `${START} cat`,
    },
    {
      what: "before others",
      list: [...typing(" cat xq"), again, ...typing(" dog")],
      saved: `${START} cat dog`,
    },
    {
      what: "and typed once more",
      list: [...typing(" cat xq"), again, ...typing(" xq")],
      saved: `${START} cat xq`,
    },
    {
      what: "as a part of what was pasted",
      list: [edits.suffix(0, " cat xq"), again],
      saved: `${START} cat`,
    },
  ])(
    "are named with their deletion: $what",
    async ({ list, saved }) => {
      serial += 1;
      const rig = await openReleaseRig({
        name: `again-${String(serial)}`,
        paragraphs: [START],
        minors: MINORS,
        staysOnComputer: false,
      });
      for (const edit of list) await rig.type(edit);
      const { client, holds } = readShown(rig);
      await rig.poolLeaves();
      await rig.computerSeeds({ paragraphs: [START], position: 71 });
      await rig.drive();
      expect(rig.computerSaved()).toEqual([saved]);

      const [placed, ...more] = placingsOf(rig.computerBodyLanes());
      expect(more).toEqual([]);
      expect(placed.sessions).toHaveLength(1);
      const { sv, ds } = snapshotOf(placed.sessions[0].snapshotBase64);
      expect(sv).toEqual(new Map([[client, holds.sv.get(client)]]));
      expect(Y.equalDeleteSets(ds, holds.ds)).toBe(true);
    },
    30_000,
  );

  it("are named with their deletion where only the letters had arrived", async () => {
    const { rig, shown } = await leavesPool({
      paragraph: START,
      answered: " cat xq",
      unanswered: [again],
    });
    await rig.computerSeeds({ paragraphs: [`${START} cat xq`], position: 71 });
    await rig.drive();
    expect(rig.computerSaved()).toEqual([`${START} cat`]);
    const [placed] = placingsOf(rig.computerBodyLanes());
    const { ds } = snapshotOf(placed.sessions[0].snapshotBase64);
    expect(Y.equalDeleteSets(ds, shown.holds.ds)).toBe(true);
  }, 30_000);
});

it("names nothing again that a merge has deleted in the document since", async () => {
  const { rig, poolGuid } = await leavesPoolWithCat();
  await rig.computerSeeds({ paragraphs: [START], position: 71 });
  await rig.drive();
  const [first] = placingsOf(rig.computerBodyLanes());
  expect(first.sessions.map(({ docGuid }) => docGuid)).toEqual([poolGuid]);
  const { serveAgain } = rig.keepComputerDocument();
  await rig.computerEdits(edits.remove(0, "cat"), 72, "now");

  // Typed on the next pool, which leaves before it answers.
  rig.holdSecondPoolAnswer();
  await rig.secondPoolSeeds([START], 72);
  await rig.type(edits.suffix(0, " dog"));
  await serveAgain(73);
  await rig.drive();
  expect(rig.computerSaved()).toEqual([`${START} dog`]);

  const placings = placingsOf(rig.computerBodyLanes());
  expect(placings).toHaveLength(1);
  expect(placings[0].sessions).toHaveLength(1);
  expect(placings[0].sessions[0].docGuid).not.toBe(poolGuid);
}, 30_000);

describe("a placing the server refuses", () => {
  const newerVersion = edits.after(0, "Doc B", "really");

  it("is made again on the new copy, under a new name", async () => {
    const { rig } = await leavesPoolWithCat();
    rig.computerRefusesNextPlacing(newerVersion, null);
    await rig.computerSeeds({ paragraphs: [START], position: 71 });
    await rig.reaches({ text: ["Doc B really start. cat"], order: "exact" });
    const [refused, placed, ...more] = placingsOf(rig.computerBodyLanes());
    expect(more).toEqual([]);
    expect(placed.placedId).not.toBe(refused.placedId);
    expect(placed.onPublishedSeq).toBe(72);
    expect(placed.sessions).toEqual(refused.sessions);
  }, 30_000);

  it("is made again after a second refusal", async () => {
    const { rig } = await leavesPoolWithCat();
    rig.computerRefusesNextPlacing(newerVersion, null);
    rig.computerRefusesNextPlacing(edits.after(0, "Doc B", "truly"), null);
    await rig.computerSeeds({ paragraphs: [START], position: 71 });
    await rig.reaches({
      text: ["Doc B truly really start. cat"],
      order: "exact",
    });
    expect(placingsOf(rig.computerBodyLanes())).toHaveLength(3);
  }, 30_000);

  it("keeps the letters typed before each of two refusals", async () => {
    const { rig } = await leavesPoolWithCat();
    rig.computerRefusesNextPlacing(newerVersion, {
      edit: edits.suffix(0, "s"),
      reachesWorker: "after",
    });
    rig.computerRefusesNextPlacing(edits.after(0, "Doc B", "truly"), {
      edit: edits.suffix(0, "!"),
      reachesWorker: "before",
    });
    await rig.computerSeeds({ paragraphs: [START], position: 71 });
    await rig.reaches({
      text: ["Doc B truly really start. cats!"],
      order: "exact",
    });
    expect(placingsOf(rig.computerBodyLanes())).toHaveLength(3);
  }, 30_000);

  it.each(["before", "after"] as const)(
    "keeps a letter typed since, which reaches the worker %s the refusal",
    async (reachesWorker) => {
      const { rig } = await leavesPoolWithCat();
      rig.computerRefusesNextPlacing(newerVersion, {
        edit: edits.suffix(0, "s"),
        reachesWorker,
      });
      await rig.computerSeeds({ paragraphs: [START], position: 71 });
      await rig.reaches({ text: ["Doc B really start. cats"], order: "exact" });
      const [refused, placed, ...more] = placingsOf(rig.computerBodyLanes());
      expect(more).toEqual([]);
      expect(placed.onPublishedSeq).toBe(72);
      expect(placed.sessions).toEqual(refused.sessions);
    },
    30_000,
  );
});

/**
 * A server can announce 1.8 before it does anything with `placed`: it reads the
 * edit without it and never refuses. The document then ends as with 1.7.
 */
describe.each([7, 8])("servers of minor %i that never refuse", (minor) => {
  const opens = () => {
    serial += 1;
    return openReleaseRig({
      name: `ignored-${String(serial)}`,
      paragraphs: [`${START} one two`],
      minors: { pool: minor, computer: minor },
      staysOnComputer: false,
    });
  };

  it("take each edit and each deletion once, over two moves", async () => {
    const rig = await opens();
    rig.serversRecordWhatArrived("answered");
    for (const edit of [...typing(" cat"), edits.remove(0, "one")])
      await rig.type(edit);
    await rig.poolLeaves();
    await rig.computerSeeds({ paragraphs: [`${START} one two`], position: 71 });
    await rig.drive();
    expect(rig.computerSaved()).toEqual([`${START} two cat`]);

    // Another person types the deleted word again.
    await rig.computerEdits(edits.after(0, "start.", "one"), 72, "now");
    rig.serversRecordWhatArrived("answered");
    rig.computerStopsAnswering();
    for (const edit of [...typing(" dog"), edits.remove(0, "two")])
      await rig.type(edit);
    rig.computerAway();
    await rig.secondPoolSeeds([`${START} one two cat`], 73);
    await rig.reaches({ text: [`${START} one cat dog`], order: "exact" });

    const placings = rig.transportSpy.sessions.flatMap(({ bodyLanes }) =>
      placingsOf(bodyLanes),
    );
    expect(placings.map(({ onPublishedSeq }) => onPublishedSeq)).toEqual([
      71, 73,
    ]);
  }, 30_000);

  it("take an edit twice that came in without their record naming it", async () => {
    const rig = await opens();
    rig.serversRecordWhatArrived("answered");
    for (const edit of typing(" cat")) await rig.type(edit);
    await rig.poolLeaves();
    await rig.computerSeeds({
      paragraphs: [`${START} one two cat`],
      position: 71,
    });
    await rig.reaches({ text: [`${START} one two cat cat`], order: "exact" });
    expect(placingsOf(rig.computerBodyLanes())).toHaveLength(1);
  }, 30_000);
});

describe("position-retired self-cancelled edits absent from the server record", () => {
  const removeX = edits.remove(0, "xq");

  it("bridges the clock and deletion across a move to another store", async () => {
    serial += 1;
    const name = `pos-gone-move-${String(serial)}`;
    const rig = await openReleaseRig({
      name,
      paragraphs: [START],
      minors: MINORS,
      staysOnComputer: false,
    });
    // Record the server's state before the self-cancelled edit (simulating a
    // host clean-fold no-op that acknowledges a position without updating the
    // saved revision record).
    rig.serversRecordWhatArrived("answered");
    for (const edit of [...typing(" xq"), removeX]) await rig.type(edit);
    while (rig.poolDelivery().owed) await rig.poolAnswers(70, undefined);

    for (const edit of typing(" cat")) await rig.type(edit);
    const { client, holds } = readShown(rig);
    await rig.poolLeaves();
    await rig.computerSeeds({ paragraphs: [START], position: 71 });
    await rig.drive();
    expect(rig.computerSaved()).toEqual([`${START} cat`]);

    const [placed, ...more] = placingsOf(rig.computerBodyLanes());
    expect(more).toEqual([]);
    expect(placed.onPublishedSeq).toBe(71);
    expect(placed.sessions).toHaveLength(1);
    const { sv, ds } = snapshotOf(placed.sessions[0].snapshotBase64);
    expect(sv).toEqual(new Map([[client, holds.sv.get(client)]]));
    expect(Y.equalDeleteSets(ds, holds.ds)).toBe(true);
  }, 30_000);
});
