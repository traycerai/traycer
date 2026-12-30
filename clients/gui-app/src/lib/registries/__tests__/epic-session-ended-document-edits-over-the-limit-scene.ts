/**
 * Shared rig helpers for `epic-session-ended-document-edits-over-the-limit*.test.ts`:
 * edits typed while a document was ended, and the document the pool rebuilt
 * for it. The pool takes one write at a time, answers it after it is saved,
 * and ends the document on a write of more than 1,048,576 bytes.
 */
import { waitFor } from "@testing-library/react";
import { expect } from "vitest";
import * as Y from "yjs";
import { journalKeys } from "@/lib/persist/test-support/held-body-journal-reader";
import type { BodyEdit } from "@/lib/registries/test-support/epic-session-held-body-release-rig";
import {
  WORDS,
  nextName,
} from "@/lib/registries/test-support/held-body-journal-suite";
import {
  FIRST_ACCOUNT,
  line,
  startWorld,
  type World,
} from "@/lib/registries/test-support/held-body-worlds";

/** The most bytes one write may have as it is sent. */
export const LIMIT = 1024 * 1024;
export const AFTER = "after";
export const EVERY_WRITE = Number.POSITIVE_INFINITY;

export async function see(world: World) {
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
export async function sendsWithin(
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
export async function poolTakes(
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
export interface Typing {
  readonly edit: (world: World, index: number) => BodyEdit;
  /** The whole document once `count` of them stand in it, each once. */
  readonly whole: (count: number) => readonly string[];
}

/** What edit `index` of `TEXT` types. */
const textOf = (index: number): string =>
  String.fromCharCode("a".charCodeAt(0) + (index % 26)).repeat(100 * 1024);

export const inOrder = <T>(count: number, make: (index: number) => T): T[] =>
  Array.from({ length: count }, (_item, index) => make(index));

/** Ordinary text at the end of the line. */
export const TEXT: Typing = {
  edit: (world, index) => world.edits.append(0, textOf(index)),
  whole: (count) => line(WORDS, ...inOrder(count, textOf)),
};

/**
 * Where `paragraphs` first differ from `wanted`, or null when every letter is
 * the same. Said in a few words: the documents are megabytes long.
 */
export function firstDifference(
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
export function expectWhole(world: World, wanted: readonly string[]): void {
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
export type Says = "no answer" | "none" | "record of the first" | "record";

export const WORLDS = [
  ["gives no answer about earlier documents", "no answer"],
  ["answers that it has no record of them", "none"],
  [
    "answers with a list that lacks the document it rebuilt",
    "record of the first",
  ],
  ["answers with a record of what it saved", "record"],
] as const;

/** The pool ends the document. Where it keeps records, it has one of all it saved. */
export async function poolEnds(world: World, says: Says): Promise<void> {
  if (says === "record") world.rig.serversRecordWhatArrived("answered");
  await world.rig.poolEndsDocument();
}

/**
 * A word typed and unanswered, the pool ends the document, `count` large
 * edits are typed, the connection comes back and the pool serves a rebuilt
 * document.
 */
export async function endedThenRebuiltWhere(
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
export const endedThenRebuilt = (
  typing: Typing,
  count: number,
): Promise<World> => endedThenRebuiltWhere("no answer", typing, count);

/** The pool serves a document rebuilt once more from what it saved. */
export async function rebuiltOnceMore(world: World): Promise<void> {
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

export const ALL_SAVED = {
  room: "ready",
  ended: false,
  unsynced: false,
  keptOnDevice: 0,
  poolHasAllShown: true,
};

export const REST_WAITS = {
  room: "unavailable",
  ended: true,
  reconnecting: true,
  hasBody: true,
  unsynced: true,
  poolHasTheBeginning: true,
};

export const ONE_AT_A_TIME_IN_ORDER = { unansweredAtOnce: 1, inOrder: true };

export async function arriveInSeveralWrites(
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

/** The first write is saved, its answer lost, and the document is rebuilt from it. */
export async function firstWriteSavedUnanswered(says: Says) {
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
