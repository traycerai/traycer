/**
 * Column 1, piece "release": a window that still owes work when the task
 * returns from the pool to the person's computer takes the computer's copy once
 * every word the pool answered is on it, and its never-sent typing goes in on
 * that copy once, where it was typed.
 *
 * Servers' frames are scripted (see `column1-release-rig.ts`); the registry,
 * controller, stores and workers are real. Every test checks three things: what
 * the window shows, what each server was sent, and what the document is in the
 * end.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  edits,
  occurrences,
  openReleaseRig,
  prepareColumn1ReleaseWorld,
  type ReleaseRig,
} from "@/lib/registries/test-support/column1-release-rig";

const A = "vn2a";
const B = "vn2b";
const BASE = "published words";

let restoreWorld: (() => void) | null = null;
let serial = 0;

beforeEach(() => {
  restoreWorld = prepareColumn1ReleaseWorld();
});

afterEach(() => {
  restoreWorld?.();
  restoreWorld = null;
});

/** The text of the one paragraph, from the words after "published words". */
const line = (...words: readonly string[]): readonly string[] => [
  [BASE, ...words].join(" "),
];

function nextName(): string {
  serial += 1;
  return `release-${String(serial)}`;
}

/**
 * The pool answered w2's word b (at 72) before it left; the other window's
 * word a is on the pool's document, which w2 never received.
 */
async function poolAnsweredBThenLeft(
  rig: ReleaseRig,
  position: number | undefined,
): Promise<void> {
  rig.otherWindowTypesOnPool(A);
  await rig.type(edits.append(B));
  await rig.poolAnswers(position);
  await rig.poolLeaves();
}

/** Every word is on the computer once, and the pool was not written to again. */
function expectEachOnce(
  rig: ReleaseRig,
  present: readonly string[],
  absent: readonly string[],
): void {
  const end = rig.snapshot();
  for (const word of present)
    expect(occurrences(end.computer, word), `${word} once`).toBe(1);
  for (const word of absent)
    expect(occurrences(end.computer, word), `${word} gone`).toBe(0);
  expect(end.poolWrites, "the pool was sent b and nothing else").toBe(1);
}

describe("a held window takes the computer's copy and places its never-sent typing", () => {
  // n2-lost-word, "pool acknowledged b at 72, c before the refresh": the pool
  // answered b at 72, the seed is at 71 (a), the refresh at 72 brings b.
  it.each([
    {
      label: "a word at the end of the line",
      typed: edits.append("vn2c"),
      expected: line(A, B, "vn2c"),
    },
    {
      label: "a word in the middle of the line",
      typed: edits.after("published", "vn2c"),
      expected: [`published vn2c words ${A} ${B}`],
    },
  ])(
    "positions: $label, typed before the refresh, lands once where it was typed",
    async ({ typed, expected }) => {
      const rig = await openReleaseRig({ name: nextName() });
      await poolAnsweredBThenLeft(rig, 72);
      await rig.computerSeeds({ words: [A], position: 71 });
      await rig.type(typed);
      await rig.computerEdits(edits.after(`${BASE} ${A}`, B), 72, "now");

      await rig.reaches({ text: expected });
      expectEachOnce(rig, [A, B, "vn2c"], []);
    },
    20_000,
  );

  it("positions: a confirmed word the person corrected is corrected on the computer's copy", async () => {
    const rig = await openReleaseRig({ name: nextName() });
    await poolAnsweredBThenLeft(rig, 72);
    await rig.computerSeeds({ words: [A], position: 71 });
    await rig.type(edits.replace(B, "vn2B"));
    await rig.computerEdits(edits.after(`${BASE} ${A}`, B), 72, "now");

    await rig.reaches({ text: line(A, "vn2B") });
    expectEachOnce(rig, [A, "vn2B"], [B]);
  }, 20_000);

  it("positions: an unsent word the person changed their mind about never reaches the computer", async () => {
    const rig = await openReleaseRig({ name: nextName() });
    await poolAnsweredBThenLeft(rig, 72);
    await rig.computerSeeds({ words: [A], position: 71 });
    await rig.type(edits.append("vn2c"));
    await rig.type(edits.replace("vn2c", "vn2d"));
    await rig.computerEdits(edits.after(`${BASE} ${A}`, B), 72, "now");

    await rig.reaches({ text: line(A, B, "vn2d") });
    expectEachOnce(rig, [A, B, "vn2d"], ["vn2c"]);
  }, 20_000);

  it("positions: a confirmed word the person deleted does not come back", async () => {
    const rig = await openReleaseRig({ name: nextName() });
    await poolAnsweredBThenLeft(rig, 72);
    await rig.computerSeeds({ words: [A], position: 71 });
    await rig.type(edits.remove(B));
    await rig.computerEdits(edits.after(`${BASE} ${A}`, B), 72, "now");

    await rig.reaches({ text: line(A) });
    expectEachOnce(rig, [A], [B]);
  }, 20_000);

  it("positions: typing before, during and after the refresh is placed once each, in order", async () => {
    const rig = await openReleaseRig({ name: nextName() });
    await poolAnsweredBThenLeft(rig, 72);
    await rig.computerSeeds({ words: [A], position: 71 });
    await rig.type(edits.append("vn2c"));
    // The refresh frame has arrived and the worker has not processed it when
    // the next key lands.
    await rig.computerEdits(edits.after(`${BASE} ${A}`, B), 72, "frame-only");
    await rig.type(edits.append("vn2d"));
    await rig.reaches({ text: line(A, B, "vn2c", "vn2d") });
    await rig.type(edits.append("vn2e"));

    await rig.reaches({ text: line(A, B, "vn2c", "vn2d", "vn2e") });
    expectEachOnce(rig, [A, B, "vn2c", "vn2d", "vn2e"], []);
  }, 20_000);

  it("positions: a seed that already holds the answered word takes the typing made before it", async () => {
    const rig = await openReleaseRig({ name: nextName() });
    await poolAnsweredBThenLeft(rig, 72);
    await rig.computerSeeds({
      words: [A, B],
      position: 72,
      typedBeforeSeed: edits.append("vn2c"),
    });

    await rig.reaches({ text: line(A, B, "vn2c") });
    expectEachOnce(rig, [A, B, "vn2c"], []);
  }, 20_000);

  it("no position, the seed names the pool's document: the typing made before it is placed once", async () => {
    const rig = await openReleaseRig({ name: nextName() });
    await poolAnsweredBThenLeft(rig, undefined);
    await rig.computerSeeds({
      words: [A, B],
      receipt: "pool-document",
      typedBeforeSeed: edits.append("vn2c"),
    });

    await rig.reaches({ text: line(A, B, "vn2c") });
    expectEachOnce(rig, [A, B, "vn2c"], []);
  }, 20_000);

  it("no position, the texts are equal: the typing made before the seed is placed once", async () => {
    const rig = await openReleaseRig({ name: nextName() });
    await rig.type(edits.append(B));
    await rig.poolAnswers(undefined);
    await rig.poolLeaves();
    await rig.computerSeeds({
      words: [B],
      typedBeforeSeed: edits.append("vn2c"),
    });

    await rig.reaches({ text: line(B, "vn2c") });
    expectEachOnce(rig, [B, "vn2c"], []);
  }, 20_000);
});

describe("guards: nothing changes for a window that owes nothing or only confirmed work", () => {
  it("a window that owes nothing shows the computer's copy at once, and sends nothing", async () => {
    const rig = await openReleaseRig({ name: nextName() });
    await rig.poolLeaves();
    await rig.computerSeeds({ words: [A], position: 71 });

    await rig.reaches({ text: line(A) });
    expect(rig.snapshot().computerWrites).toBe(0);
    expect(rig.snapshot().poolWrites).toBe(0);
  }, 20_000);

  it("a window with only confirmed work takes the copy without stopping the editor", async () => {
    const rig = await openReleaseRig({ name: nextName() });
    await poolAnsweredBThenLeft(rig, 72);
    await rig.computerSeeds({ words: [A], position: 71 });
    await rig.computerEdits(edits.after(`${BASE} ${A}`, B), 72, "now");

    await rig.reaches({ text: line(A, B) });
    const end = rig.snapshot();
    expect(end.suspensions.filter((call) => call.endsWith(":true"))).toEqual(
      [],
    );
    expect(end.computerWrites).toBe(0);
    expect(end.poolWrites).toBe(1);
  }, 20_000);
});
