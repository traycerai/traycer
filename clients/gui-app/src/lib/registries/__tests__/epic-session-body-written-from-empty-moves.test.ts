/**
 * A body the window wrote from an empty document, then moved to another
 * server that already holds the same paragraph under another history: the
 * person sees that paragraph once. An empty basis is contained in every
 * document, so the window's edit must not be taken as native to the
 * destination, or its paragraph element lands beside the server's.
 */
import { act, cleanup } from "@testing-library/react";
import { artifactSubscribeServerFrameSchemaV15 } from "@traycer/protocol/host/epic/artifact-subscribe";
import * as Y from "yjs";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import { encodeDocStateVectorBase64 } from "@/stores/epics/open-epic/runtime/dirty-watermark";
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
    rig.serversRecordWhatArrived("answered");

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
    rig.serversRecordWhatArrived("answered");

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

/**
 * The window wrote the paragraph from empty on the computer, which then sends
 * a full seed on the same lane under the same docGuid, rebuilt from another
 * history holding `held`. Answers the lane's writes after the seed.
 */
async function rebuiltUnderTheSameGuid(
  rig: ReleaseRig,
  epicName: string,
  held: readonly string[],
): Promise<number> {
  const source = __getOpenEpicRegistryForTests().peek(`epic-${epicName}`);
  const target = source?.getDisplayedBodyTarget?.(rig.artifactId);
  const lane = rig.computerBodyLanes().at(-1);
  if (!target || !lane) throw new Error("expected the computer's lane");
  const writesBefore = lane.updates.length;
  const rebuilt = paragraphBodyDoc(rig.artifactId, held, 9191);
  const frame = artifactSubscribeServerFrameSchemaV15.parse({
    kind: "doc",
    hasBinaryPayload: true,
    artifactId: rig.artifactId,
    authorityEpoch: lane.authorityEpoch,
    docGuid: target.docGuid,
    publishedSeq: 71,
    stateVectorBase64: encodeDocStateVectorBase64(rebuilt),
  });
  if (frame.kind !== "doc") throw new Error("expected a seed");
  act(() => lane.callbacks.onDoc(frame, Y.encodeStateAsUpdate(rebuilt)));
  await rig.drive();
  await rig.flushComputerWorker();
  await rig.drive();
  return lane.updates.length - writesBefore;
}

async function writtenOnComputer(owed: boolean): Promise<{
  readonly rig: ReleaseRig;
  readonly name: string;
}> {
  serial += 1;
  const name = `empty-rebuild-${String(serial)}`;
  const rig = await openReleaseRig({
    name,
    paragraphs: [],
    minors: MINORS,
    staysOnComputer: false,
  });
  await rig.poolLeaves();
  await rig.computerSeeds({ paragraphs: [], position: 70 });
  if (owed) rig.computerStopsAnswering();
  await rig.type(edits.insertParagraph(0, DOC));
  if (!owed) await rig.answerCurrentServer();
  await rig.drive();
  return { rig, name };
}

describe("a full seed that rebuilds the body under the same GUID", () => {
  it("shows the paragraph once, with nothing written, when nothing is owed and the rebuild holds it", async () => {
    const { rig, name } = await writtenOnComputer(false);

    const writes = await rebuiltUnderTheSameGuid(rig, name, [DOC]);

    expect(rig.snapshot().shown).toEqual([DOC]);
    expect(writes).toBe(0);
  }, 20_000);

  it("writes the paragraph again when it is owed: the rebuild cannot say that it is the same one", async () => {
    const { rig, name } = await writtenOnComputer(true);

    const writes = await rebuiltUnderTheSameGuid(rig, name, [DOC]);

    expect(rig.snapshot().shown).toEqual([DOC, DOC]);
    expect(writes).toBe(1);
  }, 20_000);

  it("sends the paragraph back, with one write, when nothing is owed and the rebuild dropped it", async () => {
    const { rig, name } = await writtenOnComputer(false);

    const writes = await rebuiltUnderTheSameGuid(rig, name, []);

    expect(rig.snapshot().shown).toEqual([DOC]);
    expect(writes).toBe(1);
  }, 20_000);
});

describe("held words reused on a later server", () => {
  // The rig cannot move from the second pool back to a computer, so this is
  // the same reuse reached in the other direction.
  it("held words translated onto an empty copy, unanswered, then a copy holding them from another history: shown once, with nothing written", async () => {
    serial += 1;
    const rig = await openReleaseRig({
      name: `translated-reuse-${String(serial)}`,
      paragraphs: [],
      minors: MINORS,
      staysOnComputer: false,
    });
    await rig.type(edits.insertParagraph(0, DOC));
    await rig.poolLeaves();
    rig.computerStopsAnswering();
    await rig.computerSeeds({ paragraphs: [], position: undefined });
    rig.computerStopsAnswering();
    await rig.drive();
    // The carry translated the held words onto the empty copy: one write.
    expect(rig.snapshot().computerWrites).toBe(1);
    rig.computerAway();
    rig.serversRecordWhatArrived("answered");

    await rig.secondPoolSeeds(
      { paragraphs: [DOC], makeBody: otherHistory },
      undefined,
    );
    await rig.drive();

    expect(rig.snapshot().shown).toEqual([DOC]);
    expect(rig.computerSaved()).toEqual([DOC]);
    expect(rig.snapshot().computerWrites).toBe(0);
  }, 20_000);
});
