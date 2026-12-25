/**
 * Edits typed while a document was ended, and the document the pool rebuilt
 * for it. The pool in these rows takes one write at a time, answers it after
 * it is saved, and ends the document on a write of more than 1,048,576 bytes,
 * as a pool with no room for it does.
 */
import { waitFor } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { journalKeys } from "@/lib/persist/test-support/held-body-journal-reader";
import type { BodyEdit } from "@/lib/registries/test-support/epic-session-held-body-release-rig";
import {
  FIRST_ACCOUNT,
  line,
  startWorld,
  type World,
} from "@/lib/registries/test-support/held-body-worlds";
import {
  WORDS,
  installHeldBodyJournalSuiteHooks,
  nextName,
} from "@/lib/registries/test-support/held-body-journal-suite";

installHeldBodyJournalSuiteHooks();

/** The most bytes one write may have as it is sent. */
const LIMIT = 1024 * 1024;
const AFTER = "after";
const EVERY_WRITE = Number.POSITIVE_INFINITY;

async function see(world: World) {
  const snapshot = world.rig.snapshot();
  const state = world.peekHandle()?.store.getState();
  const rooms = state?.artifactRooms;
  const shown = (snapshot.shown ?? []).join("\n");
  const pool = snapshot.pool.join("\n");
  return {
    room: rooms?.stateByArtifactId[world.artifactId],
    ended: rooms?.terminalRefusalByArtifactId?.[world.artifactId] === true,
    reconnecting: rooms?.reconnectingByArtifactId?.[world.artifactId] === true,
    hasBody:
      state !== undefined &&
      state.getArtifactFragment(world.artifactId) !== null,
    unsynced: snapshot.unsynced,
    keptOnDevice: (await journalKeys()).length,
    poolHasAllShown: pool === shown,
    /** The pool holds the beginning of what the window shows, in its order. */
    poolHasTheBeginning: pool.length < shown.length && shown.startsWith(pool),
    afterOnPool: world.occurrences(snapshot.pool, AFTER),
    afterShown: world.occurrences(snapshot.shown ?? [], AFTER),
  };
}

/** Whether the window has more than `before` writes on the pool's subscription within `ms`. */
async function sendsWithin(
  world: World,
  before: number,
  ms: number,
): Promise<boolean> {
  return waitFor(
    () => expect(world.rig.poolWriteSizes().length).toBeGreaterThan(before),
    { timeout: ms },
  ).then(
    () => true,
    () => false,
  );
}

interface Train {
  /** The sizes of the writes the pool saved and answered, in order. */
  readonly saved: readonly number[];
  /** The size of the write the pool ended the document on, if it did. */
  readonly refused: number | null;
  /** The most writes the window had unanswered at once. */
  readonly unansweredAtOnce: number;
  /** After every answer the pool held the beginning of what the window shows. */
  readonly inOrder: boolean;
}

/**
 * The pool takes the window's writes one at a time until the window sends no
 * more. A write over the limit, or any write once `room` writes are saved,
 * gets the terminal answer. `settled`: the writes already dealt with on the
 * pool's subscription.
 */
async function poolTakes(
  world: World,
  room: number,
  settled: number,
  position: number,
): Promise<Train> {
  const saved: number[] = [];
  let unansweredAtOnce = 0;
  let inOrder = true;
  for (let turn = 0; turn < 400; turn += 1) {
    const dealtWith = settled + saved.length;
    if (!(await sendsWithin(world, dealtWith, 3_000))) break;
    const sizes = world.rig.poolWriteSizes();
    unansweredAtOnce = Math.max(unansweredAtOnce, sizes.length - dealtWith);
    const size = sizes[dealtWith];
    if (size > LIMIT || saved.length >= room) {
      await world.rig.poolEndsDocument();
      return { saved, refused: size, unansweredAtOnce, inOrder };
    }
    await world.rig.poolAnswers(position + turn, 1);
    saved.push(size);
    const { shown, pool } = world.rig.snapshot();
    inOrder &&= (shown ?? []).join("\n").startsWith(pool.join("\n"));
  }
  await world.journalSettles();
  return { saved, refused: null, unansweredAtOnce, inOrder };
}

/** Edits of about 100 KiB each as sent, by index. */
interface Typing {
  readonly edit: (world: World, index: number) => BodyEdit;
  /** The whole document once `count` of them stand in it, each once. */
  readonly whole: (count: number) => readonly string[];
}

/** What edit `index` of `TEXT` types. */
const textOf = (index: number): string =>
  String.fromCharCode("a".charCodeAt(0) + (index % 26)).repeat(100 * 1024);

const inOrder = <T>(count: number, make: (index: number) => T): T[] =>
  Array.from({ length: count }, (_item, index) => make(index));

/** Ordinary text at the end of the line. */
const TEXT: Typing = {
  edit: (world, index) => world.edits.append(0, textOf(index)),
  whole: (count) => line(WORDS, ...inOrder(count, textOf)),
};

const ROWS = 250;
const CELLS = 4;
const cellText = (index: number, row: number, cell: number): string =>
  `table ${String(index)} row ${String(row)} cell ${String(cell)} `.padEnd(
    90,
    "c",
  );

/** A table of 250 rows of four cells after the last block. */
const TABLES: Typing = {
  edit: (_world, index) => (fragment) => {
    const table = new Y.XmlElement("table");
    table.insert(
      0,
      inOrder(ROWS, (row) => {
        const tableRow = new Y.XmlElement("tableRow");
        tableRow.insert(
          0,
          inOrder(CELLS, (cell) => {
            const tableCell = new Y.XmlElement("tableCell");
            const paragraph = new Y.XmlElement("paragraph");
            paragraph.insert(0, [new Y.XmlText(cellText(index, row, cell))]);
            tableCell.insert(0, [paragraph]);
            return tableCell;
          }),
        );
        return tableRow;
      }),
    );
    fragment.insert(fragment.length, [table]);
  },
  whole: (count) => [
    ...line(WORDS),
    ...inOrder(count, (index) =>
      inOrder(ROWS, (row) =>
        inOrder(CELLS, (cell) => cellText(index, row, cell)).join("|"),
      ).join("|"),
    ),
  ],
};

/**
 * Where `paragraphs` first differ from `wanted`, or null when every letter is
 * the same. Said in a few words: the documents are megabytes long.
 */
function firstDifference(
  paragraphs: readonly string[],
  wanted: readonly string[],
): string | null {
  const text = paragraphs.join("\n");
  const right = wanted.join("\n");
  if (text === right) return null;
  let at = 0;
  while (at < text.length && text[at] === right[at]) at += 1;
  return `${String(text.length)} letters instead of ${String(right.length)}, the first difference at ${String(at)}: "${text.slice(at, at + 20)}" instead of "${right.slice(at, at + 20)}"`;
}

/** The window and the pool both hold exactly `wanted`. */
function expectWhole(world: World, wanted: readonly string[]): void {
  const { pool, shown } = world.rig.snapshot();
  expect({
    pool: firstDifference(pool, wanted),
    shown: firstDifference(shown ?? [], wanted),
  }).toEqual({ pool: null, shown: null });
}

/**
 * What the pool answers when it is asked what it took of earlier documents.
 * `record of the first`: its list has the document that ended first and
 * lacks the one it rebuilt for it.
 */
type Says = "no answer" | "none" | "record of the first" | "record";

/** The pool ends the document. Where it keeps records, it has one of all it saved. */
async function poolEnds(world: World, says: Says): Promise<void> {
  if (says === "record") world.rig.serversRecordWhatArrived("answered");
  await world.rig.poolEndsDocument();
}

/**
 * A word typed and unanswered, the pool ends the document, `count` large
 * edits are typed, the connection comes back and the pool serves a rebuilt
 * document.
 */
async function endedThenRebuiltWhere(
  says: Says,
  typing: Typing,
  count: number,
): Promise<World> {
  const world = await startWorld({
    name: nextName(),
    userId: FIRST_ACCOUNT,
    // A record of a document nobody asks about makes the pool answer "none".
    ...(says === "none"
      ? {
          sessionRecords: new Map([
            ["no-such-document", Y.snapshot(new Y.Doc())],
          ]),
        }
      : {}),
  });
  await world.rig.type(world.edits.append(0, WORDS));
  await waitFor(async () =>
    expect((await journalKeys()).length).toBeGreaterThan(0),
  );
  await poolEnds(world, says === "record of the first" ? "record" : says);
  for (let index = 0; index < count; index += 1)
    await world.rig.type(typing.edit(world, index));
  await world.rig.send();
  await world.journalSettles();
  await world.rig.poolConnectionDrops();
  await world.rig.poolConnectionComesBack();
  expect(await world.rig.poolServesAgainRebuilt(81)).toBe(true);
  return world;
}

/** The same, the pool giving no answer about earlier documents. */
const endedThenRebuilt = (typing: Typing, count: number): Promise<World> =>
  endedThenRebuiltWhere("no answer", typing, count);

/** The pool serves a document rebuilt once more from what it saved. */
async function rebuiltOnceMore(world: World): Promise<void> {
  await world.rig.poolConnectionDrops();
  await world.rig.poolConnectionComesBack();
  expect(await world.rig.poolServesAgainRebuilt(150)).toBe(true);
}

/**
 * How often each of twelve edits of `TEXT` stands in `paragraphs`, whole. A
 * piece of one, or one with a letter too many, fails here.
 */
function timesEach(paragraphs: readonly string[]): readonly number[] {
  const words = paragraphs.flatMap((paragraph) => paragraph.split(" "));
  const edits = inOrder(12, textOf);
  const known = new Set([...edits, ...line(WORDS)[0].split(" ")]);
  expect(
    words
      .filter((word) => !known.has(word))
      .map((word) => `${word.slice(0, 20)} (${String(word.length)} letters)`),
  ).toEqual([]);
  return edits.map((edit) => words.filter((word) => word === edit).length);
}

const EACH_ONCE = Array.from({ length: 12 }, () => 1);

const ALL_SAVED = {
  room: "ready",
  ended: false,
  unsynced: false,
  keptOnDevice: 0,
  poolHasAllShown: true,
};

const REST_WAITS = {
  room: "unavailable",
  ended: true,
  reconnecting: true,
  hasBody: true,
  unsynced: true,
  poolHasTheBeginning: true,
};

const ONE_AT_A_TIME_IN_ORDER = { unansweredAtOnce: 1, inOrder: true };

async function arriveInSeveralWrites(
  typing: Typing,
  count: number,
): Promise<void> {
  const world = await endedThenRebuilt(typing, count);
  const train = await poolTakes(world, EVERY_WRITE, 0, 100);
  expect(train.refused).toBeNull();
  expect(train.saved.length).toBeGreaterThan(1);
  expect(train).toMatchObject(ONE_AT_A_TIME_IN_ORDER);
  expect(await see(world)).toMatchObject(ALL_SAVED);
  expectWhole(world, typing.whole(count));
  // Each write states how far the train has placed the ended document by its
  // end: a document rebuilt from any of them shows that much as placed.
  const stated = world.rig
    .writeStatements()
    .pool.map(({ placed }) => Math.max(0, ...Object.values(placed ?? {})));
  expect(stated[0]).toBeGreaterThan(0);
  expect(
    stated.slice(1).filter((clocks, before) => clocks <= stated[before]),
  ).toEqual([]);
}

describe("edits held over the limit, and the document rebuilt after it ended", () => {
  it("ordinary text: they arrive in several writes of at most 1,048,576 bytes, one at a time, and the document is not ended again", async () => {
    await arriveInSeveralWrites(TEXT, 12);
  }, 120_000);

  it("eighty-two edits, about 8 MB: the same, and the edits waiting behind the first write are not joined over the limit either", async () => {
    await arriveInSeveralWrites(TEXT, 82);
  }, 300_000);

  it("table cells: they arrive in several writes of at most 1,048,576 bytes, one at a time, and the document is not ended again", async () => {
    await arriveInSeveralWrites(TABLES, 12);
  }, 120_000);

  it("no room in the middle of the train: what was written stays once, the rest stays held and shown as unsent, and arrives once when there is room", async () => {
    const world = await endedThenRebuilt(TEXT, 12);
    const first = await poolTakes(world, 1, 0, 100);
    const ended = await see(world);
    expect(first.saved.length).toBe(1);
    expect(first.refused).not.toBeNull();
    expect(first).toMatchObject(ONE_AT_A_TIME_IN_ORDER);
    expect(ended).toMatchObject(REST_WAITS);
    expect(ended.keptOnDevice).toBeGreaterThan(0);
    // Nothing more goes out on the subscription that ended.
    expect(await sendsWithin(world, 2, 1_000)).toBe(false);

    await world.rig.poolConnectionDrops();
    await world.rig.poolConnectionComesBack();
    expect(await world.rig.poolServesAgain(150)).toBe(true);
    const rest = await poolTakes(world, EVERY_WRITE, 0, 160);
    expect(rest.refused).toBeNull();
    expect(rest.saved.length).toBeGreaterThan(0);
    expect(rest).toMatchObject(ONE_AT_A_TIME_IN_ORDER);
    expect(await see(world)).toMatchObject(ALL_SAVED);
    expectWhole(world, TEXT.whole(12));
  }, 120_000);

  it("the pool goes away after the first write has landed, its answer lost: nothing is lost or doubled", async () => {
    const world = await endedThenRebuilt(TEXT, 12);
    await world.rig.poolSavesWithoutAnswering();
    const onSubscription = world.rig.poolWriteSizes();
    expect(onSubscription.length).toBe(1);
    expect(onSubscription[0]).toBeLessThanOrEqual(LIMIT);
    expect(await see(world)).toMatchObject({
      unsynced: true,
      poolHasTheBeginning: true,
    });

    await world.rig.poolConnectionDrops();
    await world.rig.poolConnectionComesBack();
    const subscribedAgain = await world.rig.poolServesAgain(150);
    if (!subscribedAgain) await world.rig.poolSubscriptionReturns(150);
    const rest = await poolTakes(
      world,
      EVERY_WRITE,
      subscribedAgain ? 0 : 1,
      160,
    );
    expect(rest.refused).toBeNull();
    expect(rest.saved.length).toBeGreaterThan(0);
    expect(rest).toMatchObject(ONE_AT_A_TIME_IN_ORDER);
    // The pool's copy is what the window shows, letter for letter.
    expect(await see(world)).toMatchObject(ALL_SAVED);
    expectWhole(world, TEXT.whole(12));
    expect(world.rig.poolWriteStatements().at(-1)).toBe(true);
  }, 120_000);

  it("a word typed while the train is going out arrives after it, once", async () => {
    const world = await endedThenRebuilt(TEXT, 12);
    expect(await sendsWithin(world, 0, 10_000)).toBe(true);
    await world.rig.type(world.edits.append(0, AFTER));
    const train = await poolTakes(world, EVERY_WRITE, 0, 100);
    expect(train.refused).toBeNull();
    expect(train.saved.length).toBeGreaterThan(1);
    expect(train).toMatchObject(ONE_AT_A_TIME_IN_ORDER);
    expect(await see(world)).toMatchObject({
      ...ALL_SAVED,
      afterOnPool: 1,
      afterShown: 1,
    });
    expectWhole(world, [`${TEXT.whole(12)[0]} ${AFTER}`]);
  }, 120_000);
});

const WORLDS = [
  ["gives no answer about earlier documents", "no answer"],
  ["answers that it has no record of them", "none"],
  [
    "answers with a list that lacks the document it rebuilt",
    "record of the first",
  ],
  ["answers with a record of what it saved", "record"],
] as const;

describe("the document is rebuilt once more after the first write of the train", () => {
  it.each(WORLDS)(
    "the pool %s, the first write was answered: every edit stands once",
    async (_name, says) => {
      const world = await endedThenRebuiltWhere(says, TEXT, 12);
      // The pool answers the first write and ends the document on the second.
      expect(await sendsWithin(world, 0, 10_000)).toBe(true);
      await world.rig.poolAnswers(100, 1);
      expect(await sendsWithin(world, 1, 10_000)).toBe(true);
      await poolEnds(world, says);
      await rebuiltOnceMore(world);

      const rest = await poolTakes(world, EVERY_WRITE, 0, 160);
      expect(rest.refused).toBeNull();
      expect(rest).toMatchObject(ONE_AT_A_TIME_IN_ORDER);
      expect(await see(world)).toMatchObject(ALL_SAVED);
      expectWhole(world, TEXT.whole(12));
    },
    120_000,
  );

  /** The first write is saved, its answer lost, and the document is rebuilt from it. */
  async function firstWriteSavedUnanswered(says: Says) {
    const world = await endedThenRebuiltWhere(says, TEXT, 12);
    await world.rig.poolSavesWithoutAnswering();
    const inFirstWrite = timesEach(world.rig.snapshot().pool);
    expect(inFirstWrite).toContain(1);
    expect(inFirstWrite).toContain(0);
    await poolEnds(world, says);
    await rebuiltOnceMore(world);

    const rest = await poolTakes(world, EVERY_WRITE, 0, 160);
    expect(rest.refused).toBeNull();
    expect(await see(world)).toMatchObject(ALL_SAVED);
    const { pool, shown } = world.rig.snapshot();
    return {
      inFirstWrite,
      onPool: timesEach(pool),
      shown: timesEach(shown ?? []),
    };
  }

  it("the pool answers with a record of what it saved, the first write's answer was lost: every edit stands once", async () => {
    const { onPool, shown } = await firstWriteSavedUnanswered("record");
    expect(onPool).toEqual(EACH_ONCE);
    expect(shown).toEqual(EACH_ONCE);
  }, 120_000);

  // The pool took the write and cannot say so: the window places it again.
  // One write of that size, as sent before the limit, is placed again too.
  it.each(WORLDS.slice(0, 3))(
    "the pool %s, the first write's answer was lost: nothing is lost, and what that write carried stands twice",
    async (_name, says) => {
      const { inFirstWrite, onPool, shown } =
        await firstWriteSavedUnanswered(says);
      const twiceWhatItCarried = inFirstWrite.map((times) => times + 1);
      expect(onPool).toEqual(twiceWhatItCarried);
      expect(shown).toEqual(twiceWhatItCarried);
    },
    120_000,
  );
});

describe("a computer with an older copy takes over after the first write of the train", () => {
  it("the pool saved that write and never answered: every edit stands once on the computer, which is told what is placed of both earlier documents", async () => {
    const world = await endedThenRebuilt(TEXT, 12);
    // The computer's copy: what the pool had before the first write.
    const older = [...world.rig.snapshot().pool];
    await world.rig.poolSavesWithoutAnswering();
    expect(world.rig.poolWriteSizes()).toHaveLength(1);
    expect(world.rig.poolWriteSizes()[0]).toBeLessThanOrEqual(LIMIT);
    await world.rig.poolLeaves();
    await world.rig.computerSeeds({ paragraphs: older, position: 90 });
    // The computer answers each write until the window sends no more.
    for (let turn = 0; turn < 40; turn += 1) {
      await world.rig.drive();
      const before = world.rig.writeStatements().computer.length;
      const more = await waitFor(
        () =>
          expect(world.rig.writeStatements().computer.length).toBeGreaterThan(
            before,
          ),
        { timeout: 2_000 },
      ).then(
        () => true,
        () => false,
      );
      if (!more) break;
    }
    await world.rig.drive();
    await world.journalSettles();

    const toComputer = world.rig.writeStatements().computer;
    expect(toComputer.length).toBeGreaterThan(1);
    expect(toComputer.filter(({ bytes }) => bytes > LIMIT)).toEqual([]);
    const { shown, unsynced } = world.rig.snapshot();
    expect({
      computer: firstDifference(world.rig.computerSaved(), TEXT.whole(12)),
      shown: firstDifference(shown ?? [], TEXT.whole(12)),
    }).toEqual({ computer: null, shown: null });
    expect(unsynced).toBe(false);
    expect((await journalKeys()).length).toBe(0);
    // The ended document and the one the pool rebuilt for it.
    expect(Object.keys(toComputer.at(-1)?.placed ?? {})).toHaveLength(2);
    // Each write states how far the train has come by its end: the pool's one
    // write too, and the computer's first less than its last.
    const reach = (placed: Readonly<Record<string, number>> | null) =>
      Object.values(placed ?? {});
    expect(reach(world.rig.writeStatements().pool[0].placed)).toHaveLength(1);
    expect(toComputer.map(({ placed }) => reach(placed).length)).toEqual(
      toComputer.map(() => 2),
    );
    expect(Math.max(...reach(toComputer[0].placed))).toBeLessThan(
      Math.min(...reach(toComputer.at(-1)?.placed ?? null)),
    );
  }, 120_000);
});

describe("one edit larger than the limit", () => {
  it("goes alone: it is refused, kept and shown as unsent, and is offered again as the same one write when the document is served again", async () => {
    const world = await startWorld({ name: nextName(), userId: FIRST_ACCOUNT });
    await world.rig.type(world.edits.append(0, WORDS));
    await world.rig.poolAnswers(71, undefined);
    await waitFor(() => expect(world.rig.snapshot().unsynced).toBe(false));
    await world.journalSettles();

    await world.rig.type(world.edits.append(0, "p".repeat(LIMIT + 200_000)));
    const first = await poolTakes(world, EVERY_WRITE, 1, 100);
    const refused = await see(world);
    expect(first.saved).toEqual([]);
    expect(first.refused).toBeGreaterThan(LIMIT);
    expect(refused).toMatchObject(REST_WAITS);
    expect(refused.keptOnDevice).toBe(1);

    await world.rig.poolConnectionDrops();
    await world.rig.poolConnectionComesBack();
    expect(await world.rig.poolServesAgain(150)).toBe(true);
    const again = await poolTakes(world, EVERY_WRITE, 0, 160);
    const end = await see(world);
    expect(again.saved).toEqual([]);
    expect(again.refused).toBeGreaterThan(LIMIT);
    expect(end).toMatchObject(REST_WAITS);
    expect(end.keptOnDevice).toBe(1);
  }, 120_000);
});
