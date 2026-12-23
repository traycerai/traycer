/**
 * A word the pool acknowledged on a room-bodied document is in the cloud room,
 * and a returning computer's room takes it from there. The window never hands
 * it back: written from here it would land twice, under the window's items and
 * the cloud's, whichever came first. Until the computer's copy holds it, the
 * window keeps its own copy and places nothing, so typing on top of the word
 * lands once too. A word a computer acknowledged keeps the window's hand-back:
 * that computer's last save may never have reached the cloud.
 */
import { captureTimeouts } from "@/lib/registries/test-support/captured-timeouts";
import { cleanup } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import * as Y from "yjs";
import {
  edits,
  openReleaseRig,
  paragraphBodyDoc,
  prepareHeldBodyReleaseWorld,
  type ReleaseRig,
} from "@/lib/registries/test-support/epic-session-held-body-release-rig";

const START = "Doc B start.";
const WORD = "keptbravo";
const MINORS = { pool: 7, computer: 7 };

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

/** The computer's own copy: the same text, from the computer's own history. */
function computerHistory(
  artifactId: string,
  paragraphs: readonly string[],
  clientId: number,
) {
  return paragraphBodyDoc(artifactId, paragraphs, clientId + 7777);
}

/**
 * The computer's room takes the cloud room's copy of the word, under the
 * cloud's own items. Its record then names the word as the pool took it.
 */
async function cloudWordArrives(rig: ReleaseRig): Promise<void> {
  rig.serversRecordWhatArrived("answered");
  await rig.computerEdits(
    (fragment) => {
      const paragraph = fragment.get(0);
      if (!(paragraph instanceof Y.XmlElement))
        throw new Error("expected the paragraph");
      const text = paragraph.get(0);
      if (!(text instanceof Y.XmlText)) throw new Error("expected text");
      const doc = fragment.doc;
      if (doc === null) throw new Error("expected the computer's copy");
      const own = doc.clientID;
      doc.clientID = 5151;
      text.insert(START.length, ` ${WORD}`);
      doc.clientID = own;
    },
    undefined,
    "now",
  );
  await rig.drive();
}

/** The word is typed on the pool and acknowledged; `more` is typed after it and not. */
async function acknowledgedOnPool(more: string | null): Promise<ReleaseRig> {
  serial += 1;
  const rig = await openReleaseRig({
    name: `pool-ack-${String(serial)}`,
    paragraphs: [START],
    minors: MINORS,
    staysOnComputer: false,
  });
  await rig.type(edits.suffix(0, ` ${WORD}`));
  await rig.poolAnswers(undefined, undefined);
  if (more !== null) await rig.type(edits.suffix(0, ` ${more}`));
  await rig.poolLeaves();
  return rig;
}

describe("a word the pool acknowledged, at a computer's return", () => {
  it("the window attaches first and writes nothing; the word comes once from the cloud room", async () => {
    const rig = await acknowledgedOnPool(null);
    await rig.computerSeeds({
      paragraphs: [START],
      position: undefined,
      makeBody: computerHistory,
    });
    await rig.drive();
    expect(rig.computerSaved()).toEqual([START]);
    expect(rig.snapshot().computerWrites).toBe(0);

    await cloudWordArrives(rig);
    expect(rig.computerSaved()).toEqual([`${START} ${WORD}`]);
    expect(rig.snapshot().shown).toEqual([`${START} ${WORD}`]);
    expect(rig.snapshot().computerWrites).toBe(0);
  }, 30_000);

  it("falls back to carrying the word when the bound expires", async () => {
    const timers = captureTimeouts([5_000], "store.ts");
    try {
      const rig = await acknowledgedOnPool("more");
      await rig.computerSeeds({
        paragraphs: [START],
        position: undefined,
        makeBody: computerHistory,
      });
      await rig.drive();
      expect(rig.snapshot().computerWrites).toBe(0);
      expect(timers.fire(5_000)).toBe(1);
      await rig.drive();
      await rig.answerCurrentServer();
      await rig.drive();
      expect(rig.computerSaved()).toEqual([`${START} ${WORD} more`]);
    } finally {
      timers.restore();
    }
  }, 30_000);

  it("the computer's copy already holds it: once, nothing written", async () => {
    const rig = await acknowledgedOnPool(null);
    await rig.computerSeeds({
      paragraphs: [`${START} ${WORD}`],
      position: undefined,
      makeBody: computerHistory,
    });
    await rig.drive();
    expect(rig.computerSaved()).toEqual([`${START} ${WORD}`]);
    expect(rig.snapshot().shown).toEqual([`${START} ${WORD}`]);
    expect(rig.snapshot().computerWrites).toBe(0);
  }, 30_000);

  it("typing the pool never answered goes on top of the word once, after the computer's copy holds it", async () => {
    const rig = await acknowledgedOnPool("more");
    await rig.computerSeeds({
      paragraphs: [START],
      position: undefined,
      makeBody: computerHistory,
    });
    await rig.drive();
    expect(rig.computerSaved()).toEqual([START]);
    expect(rig.snapshot().computerWrites).toBe(0);

    await cloudWordArrives(rig);
    await rig.answerCurrentServer();
    await rig.drive();
    expect(rig.computerSaved()).toEqual([`${START} ${WORD} more`]);
    expect(rig.snapshot().shown).toEqual([`${START} ${WORD} more`]);
  }, 30_000);

  it("typing during the proof wait stays after the cloud word and writes only that new word", async () => {
    const timers = captureTimeouts([5_000], "store.ts");
    try {
      const rig = await acknowledgedOnPool(null);
      await rig.computerSeeds({
        paragraphs: [START],
        position: undefined,
        makeBody: computerHistory,
      });
      await rig.drive();
      expect(rig.snapshot().computerWrites).toBe(0);
      expect(timers.pending(5_000)).toBe(1);

      await rig.type(edits.suffix(0, " duringwait"));
      await rig.drive();
      // The local edit restarts the active wait; this does not acknowledge the pool carry.
      expect(timers.pending(5_000)).toBe(1);
      await cloudWordArrives(rig);
      await rig.answerCurrentServer();
      await rig.drive();
      expect(rig.computerSaved()).toEqual([`${START} ${WORD} duringwait`]);
      expect(rig.snapshot().shown).toEqual([`${START} ${WORD} duringwait`]);
      expect(rig.snapshot().computerWrites).toBe(1);
    } finally {
      timers.restore();
    }
  }, 30_000);

  it("a removed word stays removed when the delayed cloud leg arrives", async () => {
    const rig = await acknowledgedOnPool(null);
    await rig.computerSeeds({
      paragraphs: [START],
      position: undefined,
      makeBody: computerHistory,
    });
    await rig.drive();
    await rig.type(edits.remove(0, WORD));
    await cloudWordArrives(rig);
    await rig.drive();
    expect(rig.snapshot().shown).toEqual([START]);
    expect(rig.computerSaved()).toEqual([START]);
    expect(rig.snapshot().computerWrites).toBe(1);
  }, 30_000);
});

describe("a word a computer acknowledged, at a move", () => {
  it("the window still hands it to a server whose copy lacks it", async () => {
    serial += 1;
    const rig = await openReleaseRig({
      name: `computer-ack-${String(serial)}`,
      paragraphs: [START],
      minors: MINORS,
      staysOnComputer: false,
    });
    await rig.poolLeaves();
    await rig.computerSeeds({ paragraphs: [START], position: 70 });
    await rig.drive();
    await rig.type(edits.suffix(0, ` ${WORD}`));
    await rig.answerCurrentServer();
    await rig.drive();
    rig.computerAway();
    await rig.secondPoolSeeds(
      { paragraphs: [START], makeBody: computerHistory },
      undefined,
    );
    await rig.drive();
    expect(rig.computerSaved()).toEqual([`${START} ${WORD}`]);
    expect(rig.snapshot().shown).toEqual([`${START} ${WORD}`]);
    expect(rig.snapshot().computerWrites).toBe(1);
  }, 30_000);
});
