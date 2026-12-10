/**
 * A body the window wrote from an empty document, then moved to another
 * server that already holds the same paragraph under another history: the
 * person sees that paragraph once. An empty basis is contained in every
 * document, so the window's edit must not be taken as native to the
 * destination, or its paragraph element lands beside the server's.
 */
import { cleanup } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  edits,
  makeBodyFromUpdate,
  openReleaseRig,
  paragraphBodyDoc,
  prepareHeldBodyReleaseWorld,
  type ReleaseRig,
} from "@/lib/registries/test-support/epic-session-held-body-release-rig";

const DOC = "Doc B start.";
const MINORS = { pool: 5, computer: 5 };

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

/** The same paragraph, written by another history than the window's. */
function otherHistory(
  artifactId: string,
  paragraphs: readonly string[],
  clientId: number,
) {
  return paragraphBodyDoc(artifactId, paragraphs, clientId + 7777);
}

/** A computer's document made from nothing, typed into and saved; nothing is owed. */
async function typedOnComputer(): Promise<ReleaseRig> {
  serial += 1;
  const rig = await openReleaseRig({
    name: `empty-move-${String(serial)}`,
    paragraphs: [],
    minors: MINORS,
    staysOnComputer: false,
  });
  await rig.poolLeaves();
  await rig.computerSeeds({ paragraphs: [], position: 70 });
  await rig.type(edits.insertParagraph(0, DOC));
  await rig.answerCurrentServer();
  return rig;
}

describe("a body written from empty, then moved to a server that holds it", () => {
  it("shows the paragraph once when the pool's copy is the same text from another history, with nothing written", async () => {
    const rig = await typedOnComputer();

    await rig.secondPoolSeeds(
      { paragraphs: [DOC], makeBody: otherHistory },
      undefined,
    );
    await rig.drive();

    expect(rig.snapshot().shown).toEqual([DOC]);
    expect(rig.computerSaved()).toEqual([DOC]);
    expect(rig.snapshot().computerWrites).toBe(0);
  }, 20_000);

  it("shows the paragraph once, with nothing written, when the tile was closed and reopened before the move", async () => {
    const rig = await typedOnComputer();
    rig.closeTile();
    await rig.openTile();

    await rig.secondPoolSeeds(
      { paragraphs: [DOC], makeBody: otherHistory },
      undefined,
    );
    await rig.drive();

    expect(rig.snapshot().shown).toEqual([DOC]);
    expect(rig.computerSaved()).toEqual([DOC]);
    expect(rig.snapshot().computerWrites).toBe(0);
  }, 20_000);

  it("shows the paragraph once, with nothing written, when the pool's copy is of the same history", async () => {
    const rig = await typedOnComputer();

    await rig.secondPoolSeeds(
      {
        paragraphs: [DOC],
        makeBody: makeBodyFromUpdate(rig.computerSavedUpdate()),
      },
      undefined,
    );
    await rig.drive();

    expect(rig.snapshot().shown).toEqual([DOC]);
    expect(rig.computerSaved()).toEqual([DOC]);
    expect(rig.snapshot().computerWrites).toBe(0);
  }, 20_000);

  it("carries the paragraph, with one write, when the pool's copy is empty", async () => {
    const rig = await typedOnComputer();

    await rig.secondPoolSeeds({ paragraphs: [] }, undefined);
    await rig.drive();

    expect(rig.snapshot().shown).toEqual([DOC]);
    expect(rig.computerSaved()).toEqual([DOC]);
    expect(rig.snapshot().computerWrites).toBe(1);
  }, 20_000);

  it("shows the paragraph once, with nothing written, when a body written on the pool moves to a computer that holds it under another history", async () => {
    serial += 1;
    const rig = await openReleaseRig({
      name: `empty-move-${String(serial)}`,
      paragraphs: [],
      minors: MINORS,
      staysOnComputer: false,
    });
    await rig.type(edits.insertParagraph(0, DOC));
    await rig.poolAnswers(72, undefined);
    await rig.drive();
    await rig.poolLeaves();

    await rig.computerSeeds({
      paragraphs: [DOC],
      position: undefined,
      makeBody: otherHistory,
    });
    await rig.drive();

    expect(rig.snapshot().shown).toEqual([DOC]);
    expect(rig.computerSaved()).toEqual([DOC]);
    expect(rig.snapshot().computerWrites).toBe(0);
  }, 20_000);
});
