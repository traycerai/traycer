/**
 * A window that still owes work when the task
 * returns from the pool to the person's computer takes the computer's copy once
 * every word the pool answered is on it, and its never-sent typing goes in on
 * that copy once, where it was typed.
 *
 * Servers' frames are scripted (see `epic-session-held-body-release-rig.ts`); the registry,
 * controller, stores and workers are real. Every test checks three things: what
 * the window shows, what each server was sent, and what the document is in the
 * end.
 */
import { waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  edits,
  occurrences,
  type BodyEdit,
  openReleaseRig,
  prepareHeldBodyReleaseWorld,
  type ReleaseRig,
} from "@/lib/registries/test-support/epic-session-held-body-release-rig";

/** Every server agrees on the current minor of `artifact.subscribe`. */
const CURRENT_MINORS = { pool: 5, computer: 5 };

const A = "vn2a";
const B = "vn2b";
const BASE = "published words";

let restoreWorld: (() => void) | null = null;
let serial = 0;

beforeEach(() => {
  restoreWorld = prepareHeldBodyReleaseWorld();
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
  await rig.type(edits.append(0, B));
  await rig.poolAnswers(position, undefined);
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
      typed: edits.append(0, "vn2c"),
      expected: line(A, B, "vn2c"),
    },
    {
      label: "a word in the middle of the line",
      typed: edits.after(0, "published", "vn2c"),
      expected: [`published vn2c words ${A} ${B}`],
    },
  ])(
    "positions: $label, typed before the refresh, lands once where it was typed",
    async ({ typed, expected }) => {
      const rig = await openReleaseRig({
        name: nextName(),
        paragraphs: line(),
        minors: CURRENT_MINORS,
        staysOnComputer: false,
      });
      await poolAnsweredBThenLeft(rig, 72);
      await rig.computerSeeds({ paragraphs: line(A), position: 71 });
      await rig.type(typed);
      await rig.computerEdits(edits.after(0, `${BASE} ${A}`, B), 72, "now");

      await rig.reaches({ text: expected, order: "exact" });
      expectEachOnce(rig, [A, B, "vn2c"], []);
    },
    20_000,
  );

  it("positions: a confirmed word the person corrected is corrected on the computer's copy", async () => {
    const rig = await openReleaseRig({
      name: nextName(),
      paragraphs: line(),
      minors: CURRENT_MINORS,
      staysOnComputer: false,
    });
    await poolAnsweredBThenLeft(rig, 72);
    await rig.computerSeeds({ paragraphs: line(A), position: 71 });
    await rig.type(edits.replace(0, B, "vn2B"));
    await rig.computerEdits(edits.after(0, `${BASE} ${A}`, B), 72, "now");

    await rig.reaches({ text: line(A, "vn2B"), order: "exact" });
    expectEachOnce(rig, [A, "vn2B"], [B]);
  }, 20_000);

  it("positions: an unsent word the person changed their mind about never reaches the computer", async () => {
    const rig = await openReleaseRig({
      name: nextName(),
      paragraphs: line(),
      minors: CURRENT_MINORS,
      staysOnComputer: false,
    });
    await poolAnsweredBThenLeft(rig, 72);
    await rig.computerSeeds({ paragraphs: line(A), position: 71 });
    await rig.type(edits.append(0, "vn2c"));
    await rig.type(edits.replace(0, "vn2c", "vn2d"));
    await rig.computerEdits(edits.after(0, `${BASE} ${A}`, B), 72, "now");

    await rig.reaches({ text: line(A, B, "vn2d"), order: "exact" });
    expectEachOnce(rig, [A, B, "vn2d"], ["vn2c"]);
  }, 20_000);

  it("positions: a confirmed word the person deleted does not come back", async () => {
    const rig = await openReleaseRig({
      name: nextName(),
      paragraphs: line(),
      minors: CURRENT_MINORS,
      staysOnComputer: false,
    });
    await poolAnsweredBThenLeft(rig, 72);
    await rig.computerSeeds({ paragraphs: line(A), position: 71 });
    await rig.type(edits.remove(0, B));
    await rig.computerEdits(edits.after(0, `${BASE} ${A}`, B), 72, "now");

    await rig.reaches({ text: line(A), order: "exact" });
    expectEachOnce(rig, [A], [B]);
  }, 20_000);

  it("positions: typing before, during and after the refresh is placed once each, in order", async () => {
    const rig = await openReleaseRig({
      name: nextName(),
      paragraphs: line(),
      minors: CURRENT_MINORS,
      staysOnComputer: false,
    });
    await poolAnsweredBThenLeft(rig, 72);
    await rig.computerSeeds({ paragraphs: line(A), position: 71 });
    await rig.type(edits.append(0, "vn2c"));
    // The refresh frame has arrived and the worker has not processed it when
    // the next key lands.
    await rig.computerEdits(
      edits.after(0, `${BASE} ${A}`, B),
      72,
      "frame-only",
    );
    await rig.type(edits.append(0, "vn2d"));
    await rig.reaches({ text: line(A, B, "vn2c", "vn2d"), order: "exact" });
    await rig.type(edits.append(0, "vn2e"));

    await rig.reaches({
      text: line(A, B, "vn2c", "vn2d", "vn2e"),
      order: "exact",
    });
    expectEachOnce(rig, [A, B, "vn2c", "vn2d", "vn2e"], []);
  }, 20_000);

  it("positions: a seed that already holds the answered word takes the typing made before it", async () => {
    const rig = await openReleaseRig({
      name: nextName(),
      paragraphs: line(),
      minors: CURRENT_MINORS,
      staysOnComputer: false,
    });
    await poolAnsweredBThenLeft(rig, 72);
    await rig.computerSeeds({
      paragraphs: line(A, B),
      position: 72,
      typedBeforeSeed: edits.append(0, "vn2c"),
    });

    await rig.reaches({ text: line(A, B, "vn2c"), order: "exact" });
    expectEachOnce(rig, [A, B, "vn2c"], []);
  }, 20_000);

  it("no position, the seed names the pool's document: the typing made before it is placed once", async () => {
    const rig = await openReleaseRig({
      name: nextName(),
      paragraphs: line(),
      minors: CURRENT_MINORS,
      staysOnComputer: false,
    });
    await poolAnsweredBThenLeft(rig, undefined);
    await rig.computerSeeds({
      paragraphs: line(A, B),
      receipt: "pool-document",
      typedBeforeSeed: edits.append(0, "vn2c"),
    });

    await rig.reaches({ text: line(A, B, "vn2c"), order: "exact" });
    expectEachOnce(rig, [A, B, "vn2c"], []);
  }, 20_000);

  it("no position, the texts are equal: the typing made before the seed is placed once", async () => {
    const rig = await openReleaseRig({
      name: nextName(),
      paragraphs: line(),
      minors: CURRENT_MINORS,
      staysOnComputer: false,
    });
    await rig.type(edits.append(0, B));
    await rig.poolAnswers(undefined, undefined);
    await rig.poolLeaves();
    await rig.computerSeeds({
      paragraphs: line(B),
      typedBeforeSeed: edits.append(0, "vn2c"),
    });

    await rig.reaches({ text: line(B, "vn2c"), order: "exact" });
    expectEachOnce(rig, [B, "vn2c"], []);
  }, 20_000);
});

describe("guards: nothing changes for a window that owes nothing or only confirmed work", () => {
  it("a window that owes nothing shows the computer's copy at once, and sends nothing", async () => {
    const rig = await openReleaseRig({
      name: nextName(),
      paragraphs: line(),
      minors: CURRENT_MINORS,
      staysOnComputer: false,
    });
    await rig.poolLeaves();
    await rig.computerSeeds({ paragraphs: line(A), position: 71 });

    await rig.reaches({ text: line(A), order: "exact" });
    expect(rig.snapshot().computerWrites).toBe(0);
    expect(rig.snapshot().poolWrites).toBe(0);
  }, 20_000);

  it("a window with only confirmed work takes the copy without stopping the editor", async () => {
    const rig = await openReleaseRig({
      name: nextName(),
      paragraphs: line(),
      minors: CURRENT_MINORS,
      staysOnComputer: false,
    });
    await poolAnsweredBThenLeft(rig, 72);
    await rig.computerSeeds({ paragraphs: line(A), position: 71 });
    await rig.computerEdits(edits.after(0, `${BASE} ${A}`, B), 72, "now");

    await rig.reaches({ text: line(A, B), order: "exact" });
    const end = rig.snapshot();
    expect(end.suspensions.filter((call) => call.endsWith(":true"))).toEqual(
      [],
    );
    expect(end.computerWrites).toBe(0);
    expect(end.poolWrites).toBe(1);
  }, 20_000);
});

// Somebody else changed paragraph 0 while the window moved. The window's own
// work is in the other paragraphs, and the person's word `vda` was answered by
// the pool in the last one.
describe("another person changed the paragraph beside the typing", () => {
  const OLD = ["one", "word", "two"];

  async function otherChangedTheFirstParagraph(
    typed: BodyEdit,
    expected: readonly string[],
  ) {
    const rig = await openReleaseRig({
      name: nextName(),
      paragraphs: OLD,
      minors: CURRENT_MINORS,
      staysOnComputer: false,
    });
    await rig.type(edits.append(2, "vda"));
    await rig.poolAnswers(72, undefined);
    await rig.poolLeaves();
    await rig.computerSeeds({
      paragraphs: ["one x", "word", "two"],
      position: 71,
    });
    await rig.type(typed);
    await rig.computerEdits(edits.append(2, "vda"), 72, "now");

    await rig.reaches({ text: expected, order: "exact" });
    expect(rig.snapshot().poolWrites, "the pool was sent vda only").toBe(1);
  }

  it.each([
    {
      label: "typing",
      typed: edits.append(1, "vdb"),
      expected: ["one x", "word vdb", "two vda"],
    },
    {
      label: "a correction of a confirmed word",
      typed: edits.replace(2, "vda", "vdx"),
      expected: ["one x", "word", "two vdx"],
    },
    {
      label: "a deleted confirmed word",
      typed: edits.remove(2, "vda"),
      expected: ["one x", "word", "two"],
    },
    {
      label: "a deleted paragraph",
      typed: edits.removeParagraph(1),
      expected: ["one x", "two vda"],
    },
    {
      label: "a new paragraph between two old ones",
      typed: edits.insertParagraph(1, "new"),
      expected: ["one x", "new", "word", "two vda"],
    },
  ])(
    "positions: $label ends in its own paragraph, once",
    async ({ typed, expected }) => {
      await otherChangedTheFirstParagraph(typed, expected);
    },
    20_000,
  );
});

// Somebody else saved a change in the paragraph the window typed in, and the
// window has no confirmed word in that paragraph (its `vda` is in the last).
// RELEASE.md, "Where the typing goes", the rows for the same place.
describe("another person changed the paragraph the typing is in", () => {
  async function typedBesideOther(
    seeded: string,
    typed: BodyEdit,
    sending: "never-sent" | "sent-not-answered",
  ) {
    const rig = await openReleaseRig({
      name: nextName(),
      paragraphs: ["one", "word old", "two"],
      minors: CURRENT_MINORS,
      staysOnComputer: false,
    });
    await rig.type(edits.append(2, "vda"));
    await rig.poolAnswers(72, undefined);
    if (sending === "sent-not-answered") await rig.type(typed);
    await rig.poolLeaves();
    await rig.computerSeeds({
      paragraphs: ["one", seeded, "two"],
      position: 71,
    });
    if (sending === "never-sent") await rig.type(typed);
    await rig.computerEdits(edits.append(2, "vda"), 72, "now");
    return rig;
  }

  // The saved insertion first, then the window's, as the servers' merge
  // orders two insertions at one place.
  it("positions: never-sent typing at the same place as another person's is one line", async () => {
    const rig = await typedBesideOther(
      "word old x",
      edits.append(1, "vdb"),
      "never-sent",
    );
    await rig.reaches({
      text: ["one", "word old x vdb", "two vda"],
      order: "exact",
    });
    expect(rig.snapshot().poolWrites, "the pool was sent vda only").toBe(1);
  }, 20_000);

  // The pool may hold the typing or not, so the window takes the computer's
  // copy and keeps both lines.
  it("positions: the same typing, sent to the pool and not answered, is its own line", async () => {
    const rig = await typedBesideOther(
      "word old x",
      edits.append(1, "vdb"),
      "sent-not-answered",
    );
    await rig.reaches({
      text: ["one", "word old x", "word old vdb", "two vda"],
      order: "exact",
    });
    expect(rig.snapshot().poolWrites, "the pool was sent each word once").toBe(
      2,
    );
  }, 20_000);

  it("positions: both replaced the same words with different text, both lines are kept", async () => {
    const rig = await typedBesideOther(
      "word new",
      edits.replace(1, "old", "mine"),
      "never-sent",
    );
    await rig.reaches({
      text: ["one", "word new", "word mine", "two vda"],
      order: "any",
    });
  }, 20_000);
});

// The pool's connection breaks with a word sent and not answered, and the
// window is on the computer before any answer. The pool had confirmed
// everything before that word at 70.
describe("the pool never answered the window's last typing", () => {
  const C = "vn2c";
  async function sentAndLeft(typed: BodyEdit): Promise<ReleaseRig> {
    const rig = await openReleaseRig({
      name: nextName(),
      paragraphs: line(),
      minors: CURRENT_MINORS,
      staysOnComputer: false,
    });
    await rig.type(typed);
    await rig.poolLeaves();
    return rig;
  }

  it("the computer's copy has the word and another person's: the window takes it, and what it typed since goes out", async () => {
    const rig = await sentAndLeft(edits.append(0, B));
    rig.typeWithoutSending(edits.append(0, C));
    await rig.computerSeeds({ paragraphs: line(B, A), position: 72 });

    await rig.reaches({ text: [...line(B, A), ...line(B, C)], order: "exact" });
  }, 20_000);

  it("the pool saves the word after the window took the copy without it: the word is there twice, not more", async () => {
    const rig = await sentAndLeft(edits.append(0, B));
    await rig.computerSeeds({ paragraphs: line(A), position: 71 });
    await rig.reaches({ text: [...line(A), ...line(B)], order: "exact" });
    await rig.computerEdits(edits.append(0, B), 72, "now");

    await rig.reaches({ text: [...line(A, B), ...line(B)], order: "exact" });
  }, 20_000);

  it("a deletion the computer's copy has too ends as one line", async () => {
    const rig = await sentAndLeft(edits.remove(0, "words"));
    await rig.computerSeeds({ paragraphs: ["published"], position: 72 });

    await rig.reaches({ text: ["published"], order: "exact" });
  }, 20_000);

  it("the computer's copy is before the confirmed position: the window waits for it", async () => {
    const rig = await sentAndLeft(edits.append(0, B));
    await rig.computerSeeds({ paragraphs: ["published"], position: 69 });
    await rig.drive();
    expect(rig.snapshot()).toMatchObject({
      shown: line(B),
      held: "pool",
      unsynced: true,
      computerWrites: 0,
    });
    await rig.computerEdits(edits.append(0, "words"), 70, "now");

    await rig.reaches({ text: line(B), order: "exact" });
  }, 20_000);

  it("a word confirmed without a position is not proved by one: the window waits", async () => {
    const rig = await openReleaseRig({
      name: nextName(),
      paragraphs: line(),
      minors: CURRENT_MINORS,
      staysOnComputer: false,
    });
    await rig.type(edits.append(0, B));
    await rig.poolAnswers(undefined, undefined);
    await rig.type(edits.append(0, C));
    await rig.poolLeaves();
    await rig.computerSeeds({ paragraphs: line(A), position: 72 });
    await rig.drive();

    expect(rig.snapshot()).toMatchObject({
      shown: line(B, C),
      held: "pool",
      unsynced: true,
      computerWrites: 0,
    });
  }, 20_000);
});

describe("readBodyDelivery on the session that served the pool", () => {
  async function typedAndSentB() {
    const rig = await openReleaseRig({
      name: nextName(),
      paragraphs: line(),
      minors: CURRENT_MINORS,
      staysOnComputer: false,
    });
    await rig.type(edits.append(0, B));
    return rig;
  }

  it("says nothing is owed before anything is typed", async () => {
    const rig = await openReleaseRig({
      name: nextName(),
      paragraphs: line(),
      minors: CURRENT_MINORS,
      staysOnComputer: false,
    });
    expect(rig.poolDelivery()).toEqual({
      inFlight: false,
      owed: false,
      confirmed: null,
    });
    expect(rig.poolUndeliveredBodyIds()).toEqual([]);
  });

  it("says a batch is in flight from its send until its answer, and then who confirmed it", async () => {
    const rig = await typedAndSentB();
    expect(rig.poolDelivery()).toEqual({
      inFlight: true,
      owed: true,
      confirmed: null,
    });
    expect(rig.poolUndeliveredBodyIds()).toEqual([rig.artifactId]);

    await rig.poolAnswers(72, undefined);
    const answered = rig.poolDelivery();
    expect(answered).toMatchObject({
      inFlight: false,
      owed: false,
      confirmed: { publishedSeq: 72 },
    });
    expect(rig.poolUndeliveredBodyIds()).toEqual([]);

    await rig.type(edits.append(0, "vn2c"));
    await rig.poolAnswers(73, undefined);
    const later = rig.poolDelivery();
    expect(later.confirmed?.publishedSeq).toBe(73);
    expect(later.confirmed?.revision).toBeGreaterThan(
      answered.confirmed?.revision ?? Infinity,
    );
  });

  it("states no position when the answer stated none", async () => {
    const rig = await typedAndSentB();
    await rig.poolAnswers(undefined, undefined);
    expect(rig.poolDelivery()).toMatchObject({
      inFlight: false,
      owed: false,
      confirmed: { publishedSeq: null },
    });
  });

  it("keeps a batch in flight when an answer does not reach it", async () => {
    const rig = await typedAndSentB();
    await rig.poolAnswers(72, undefined);
    await rig.type(edits.append(0, "vn2c"));
    // The pool answers again with the copy it had before the second batch.
    await rig.poolAnswers(72, 0);
    expect(rig.poolDelivery()).toMatchObject({ inFlight: true, owed: true });
    await rig.poolAnswers(73, undefined);
    expect(rig.poolDelivery()).toMatchObject({ inFlight: false, owed: false });
  });

  it("counts a typed edit the worker has not sent as owed and possibly in flight", async () => {
    const rig = await typedAndSentB();
    await rig.poolAnswers(72, undefined);
    rig.typeWithoutSending(edits.append(0, "vn2c"));
    expect(rig.poolDelivery()).toMatchObject({
      inFlight: true,
      owed: true,
      confirmed: { publishedSeq: 72 },
    });
    expect(rig.poolUndeliveredBodyIds()).toEqual([rig.artifactId]);
    await rig.send();
    expect(rig.poolDelivery()).toMatchObject({ inFlight: true, owed: true });
  });

  it("keeps a batch whose lane was lost in flight", async () => {
    const rig = await typedAndSentB();
    await rig.poolLeaves();
    expect(rig.poolDelivery()).toMatchObject({ inFlight: true, owed: true });
    expect(rig.poolUndeliveredBodyIds()).toEqual([rig.artifactId]);
  });

  it("tells a listener when an answer can have changed, until it is stopped", async () => {
    const rig = await typedAndSentB();
    let calls = 0;
    const stop = rig.observePoolDelivery(() => {
      calls += 1;
    });
    await rig.poolAnswers(72, undefined);
    expect(calls).toBeGreaterThan(0);

    stop();
    const stopped = calls;
    await rig.type(edits.append(0, "vn2c"));
    await rig.poolAnswers(73, undefined);
    expect(calls).toBe(stopped);
  });
});

describe("guard: the same computer returns without a word it confirmed", () => {
  // The window does not move. The computer set its log aside and serves a copy
  // without `vda`. Words typed while it was away are kept as a whole line, so
  // `vda` may be there twice and is never lost (RELEASE.md, "Where the only
  // proof is ..."). `confirmed only` is proof's test 13.
  it.each([
    { label: "in the same epoch", epoch: "same" as const },
    { label: "in a new epoch", epoch: "new" as const },
  ])(
    "the line typed while it was away is kept whole, $label",
    async ({ epoch }) => {
      const rig = await openReleaseRig({
        name: nextName(),
        paragraphs: line(),
        minors: CURRENT_MINORS,
        staysOnComputer: true,
      });
      await rig.type(edits.append(0, "vda"));
      await rig.sameComputerAnswers();
      rig.sameComputerAway();
      await rig.type(edits.append(0, "vdb"));
      await rig.sameComputerReturns(line(), epoch);

      await rig.reaches({
        text: [...line(), ...line("vda", "vdb")],
        order: "exact",
      });
      const end = rig.snapshot();
      expect(occurrences(end.computer, "vdb")).toBe(1);
      expect(occurrences(end.computer, "vda")).toBe(1);
    },
    20_000,
  );
});

// The window's own new paragraph, typed while the document was held, goes to the
// computer, which saves it and never answers. When the task moves on to a pool,
// that pool's copy already holds the paragraph, at or after the confirmed
// word's position. The paragraph must be in the document once, and on the
// window once.
describe("a paragraph sent to a computer that never answered is not placed twice", () => {
  const NEW = "a new paragraph";
  const WITH_NEW = [`${BASE} ${B}`, NEW];

  async function movedToAPoolAgain(
    tile: "closed" | "open",
    poolCopy: readonly string[],
  ) {
    const rig = await openReleaseRig({
      name: nextName(),
      paragraphs: line(),
      minors: CURRENT_MINORS,
      staysOnComputer: false,
    });
    await rig.type(edits.append(0, B));
    await rig.poolAnswers(72, undefined);
    await rig.poolLeaves();
    rig.computerStopsAnswering();
    await rig.computerSeeds({
      paragraphs: line(B),
      position: 72,
      typedBeforeSeed: edits.insertParagraph(1, NEW),
    });
    await waitFor(() => expect(rig.snapshot().computerWrites).toBe(1));
    expect(rig.computerSaved()).toEqual(WITH_NEW);

    rig.computerAway();
    if (tile === "closed") rig.closeTile();
    await rig.secondPoolSeeds(poolCopy, 73);
    if (tile === "closed") await rig.openTile();
    return rig;
  }

  it("positions: with the tile closed, the paragraph is in the document once and on the window once", async () => {
    const rig = await movedToAPoolAgain("closed", WITH_NEW);
    await rig.reaches({ text: WITH_NEW, order: "exact" });
    const end = rig.snapshot();
    expect(occurrences(end.computer, NEW)).toBe(1);
    expect(occurrences(end.shown ?? [], NEW)).toBe(1);
  }, 20_000);

  it.each(["closed", "open"] as const)(
    "positions: the paragraph is kept once beside another person's word, tile %s",
    async (tile) => {
      const copy = [`${BASE} ${B} other`, NEW];
      const rig = await movedToAPoolAgain(tile, copy);
      await rig.reaches({ text: copy, order: "exact" });
    },
    20_000,
  );

  // What the base does with the tile open, recorded and not wished for: the
  // window takes the second pool's copy at once, reads synced, sends the pool
  // nothing, and shows the paragraph once. If a rule keeps the window held
  // because something was sent and not answered, this test is the one that
  // changes.
  it("positions: with the tile open, the base shows the paragraph once and reads synced", async () => {
    const rig = await movedToAPoolAgain("open", WITH_NEW);
    await rig.drive();
    expect(rig.snapshot()).toMatchObject({
      shown: WITH_NEW,
      computer: WITH_NEW,
      held: null,
      unsynced: false,
      computerWrites: 0,
    });
  }, 20_000);
});
