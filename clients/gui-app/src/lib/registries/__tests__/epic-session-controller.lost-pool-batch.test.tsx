/**
 * A pool saved a batch and was lost before it answered. The next server's
 * copy has the change at its place: the batch is credited, only what was typed
 * after it is placed, and the window reads synced. When the copy does not have
 * the change, everything is as before: the window carries the batch to that
 * server at once and nothing waits longer.
 *
 * The registry, controller, stores and workers are the app's. Only the
 * servers' frames are scripted (`lost-computer-batch-rig`).
 */
import { waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import * as Y from "yjs";
import {
  appendParagraph,
  assertTestFixture,
  cleanupHoldSuite,
  COMPUTER_HOST_ID,
  copyOf,
  openHoldRig,
  paragraphTexts,
  paragraphTextAt,
  POOL_HOST_ID,
  resetHoldSuite,
  SEED_TEXT,
  writeTexts,
  type HoldHost,
  type HoldRig,
  type HoldSuiteState,
} from "@/lib/registries/test-support/lost-computer-batch-rig";
import { artifactBodyFragmentName } from "@traycer/protocol/persistence/epic/artifacts";

type Edit = (fragment: Y.XmlFragment) => void;

const inParagraph =
  (index: number, change: (text: Y.XmlText) => void): Edit =>
  (fragment) =>
    change(paragraphTextAt(fragment, index));

const typeAtEnd = (index: number, word: string): Edit =>
  inParagraph(index, (text) => text.insert(text.length, word));

const THREE_PARAGRAPHS = [
  SEED_TEXT,
  "second paragraph",
  "third paragraph",
] as const;

/** The kinds of batch: each is one edit of the window, with a place for somebody else's write away from it. */
const KINDS: readonly {
  readonly label: string;
  readonly batch: Edit;
  readonly typedOn: Edit;
  readonly elsewhere: Edit;
}[] = [
  {
    label: "an insertion",
    batch: typeAtEnd(0, " vda"),
    typedOn: typeAtEnd(0, " vdb"),
    elsewhere: typeAtEnd(2, " other"),
  },
  {
    label: "a correction",
    batch: inParagraph(0, (text) => {
      text.delete(text.length - 1, 1);
      text.insert(text.length, "z");
    }),
    typedOn: typeAtEnd(0, " vdb"),
    elsewhere: typeAtEnd(2, " other"),
  },
  {
    label: "a deletion",
    batch: inParagraph(0, (text) => text.delete(text.length - 6, 6)),
    typedOn: typeAtEnd(0, " vdb"),
    elsewhere: typeAtEnd(2, " other"),
  },
  {
    label: "a new paragraph",
    batch: (fragment) => appendParagraph(fragment, "vda"),
    typedOn: typeAtEnd(3, " vdb"),
    elsewhere: typeAtEnd(0, " other"),
  },
];

/** How many times `word` is a word of the document, across its paragraphs. */
function timesIn(texts: readonly string[], word: string): number {
  return texts
    .join(" ")
    .split(/\s+/u)
    .filter((candidate) => candidate === word).length;
}

const bodyOf = (rig: HoldRig, doc: Y.Doc) =>
  paragraphTexts(doc.getXmlFragment(artifactBodyFragmentName(rig.artifactId)));

/** What the person typed, as a document that never had a server. */
function typedTexts(rig: HoldRig, steps: readonly Edit[]): string[] {
  const doc = copyOf(rig.seed, rig.clientIds.computer + 90);
  try {
    const fragment = doc.getXmlFragment(
      artifactBodyFragmentName(rig.artifactId),
    );
    for (const step of steps) step(fragment);
    return paragraphTexts(fragment);
  } finally {
    doc.destroy();
  }
}


/** The window on a pool, batches sent to it and never answered, the pool lost. */
interface LostPool {
  readonly rig: HoldRig;
  readonly name: string;
  /** Every update the window sent the pool, in order. */
  readonly sent: readonly Uint8Array[];
  readonly lostPool: HoldHost;
}

async function losePool(options: {
  readonly name: string;
  readonly seedParagraphs?: readonly string[];
  /** A word the pool confirmed before the batches. */
  readonly confirmed?: Edit;
  /** Batches sent one after the other, each in its own update, none answered. */
  readonly batches: readonly Edit[];
}): Promise<LostPool> {
  const guid = `${options.name}-pool-guid`;
  const rig = await openHoldRig({
    name: options.name,
    firstGuid: guid,
    firstHostId: POOL_HOST_ID,
    ...(options.seedParagraphs === undefined
      ? {}
      : { seedParagraphs: options.seedParagraphs }),
  });
  const { lane } = rig.computer;
  const typeAndWait = async (change: Edit) => {
    const before = lane.updates.length;
    rig.edit(change);
    await rig.flush();
    await waitFor(() => expect(lane.updates).toHaveLength(before + 1));
  };
  if (options.confirmed !== undefined) {
    await typeAndWait(options.confirmed);
    const answered = rig.own(copyOf(rig.seed, rig.clientIds.pool + 91));
    for (const { update } of lane.updates) Y.applyUpdate(answered, update);
    await rig.acknowledge(rig.computer, guid, answered);
  }
  // Only one batch is in flight at a time: the first goes to the pool, the
  // others are owed behind it.
  const [first, ...owed] = options.batches;
  if (first !== undefined) {
    await typeAndWait(first);
    for (const batch of owed) rig.edit(batch);
    await rig.flush();
    expect(rig.unsynced()).toBe(true);
  }
  rig.dropLane(rig.computer);
  return {
    rig,
    name: options.name,
    sent: lane.updates.map(({ update }) => update),
    lostPool: rig.computer,
  };
}

/** The next server's copy: the seed plus the first `count` updates the lost pool saved, plus another person's write. */
function copyWith(
  lost: LostPool,
  count: number,
  other: Edit | null,
  ownIds: boolean,
): Y.Doc {
  const { rig } = lost;
  const doc = rig.own(copyOf(rig.seed, rig.clientIds.returned));
  if (ownIds) {
    const saved = rig.own(copyOf(rig.seed, rig.clientIds.pool + 92));
    for (const update of lost.sent.slice(0, count))
      Y.applyUpdate(saved, update);
    writeTexts(doc, rig.artifactId, bodyOf(rig, saved));
  } else {
    for (const update of lost.sent.slice(0, count)) Y.applyUpdate(doc, update);
  }
  other?.(doc.getXmlFragment(artifactBodyFragmentName(rig.artifactId)));
  return doc;
}

/** What the server says of its copy: a document in its room says `synced`, one on the chain says nothing and may state its position. */
type Environment =
  | { readonly set: "in its room"; readonly bodySync: "synced" }
  | { readonly set: "on the chain, no position" }
  | { readonly set: "on the chain, with a position"; readonly position: 71 };

const ROOM: Environment = { set: "in its room", bodySync: "synced" };
const CHAIN: Environment = { set: "on the chain, no position" };
const CHAIN_AT: Environment = {
  set: "on the chain, with a position",
  position: 71,
};

function frameFor(environment: Environment) {
  if ("bodySync" in environment)
    return { receipt: null, bodySync: environment.bodySync };
  if ("position" in environment)
    return { receipt: null, position: environment.position };
  return { receipt: null };
}

type NextServer = "a computer" | "a pool that replaces it";

async function openNext(
  lost: LostPool,
  next: NextServer,
): Promise<HoldHost> {
  const epoch = `${lost.name}-next-epoch`;
  return next === "a computer"
    ? lost.rig.openHost(COMPUTER_HOST_ID, epoch)
    : lost.rig.replaceHost(lost.lostPool, epoch);
}

const hostOf = (next: NextServer) =>
  next === "a computer" ? COMPUTER_HOST_ID : POOL_HOST_ID;

describe("a pool that never answered a batch, and the next server's copy", () => {
  const suite: HoldSuiteState = { previousWorkerFactory: null };
  beforeEach(() => resetHoldSuite(suite));
  afterEach(() => cleanupHoldSuite(suite));

  describe("has the change at its place: it is credited, and only what was typed after it is placed", () => {
    it.each(KINDS)(
      "$label, in a room: the word is once, nothing is sent, and the window moves and reads synced",
      async ({ label, batch }) => {
        const lost = await losePool({
          name: `lost-pool-found-${label.replaceAll(" ", "-")}`,
          seedParagraphs: THREE_PARAGRAPHS,
          batches: [batch],
        });
        const { rig } = lost;
        const typed = typedTexts(rig, [batch]);
        const next = await openNext(lost, "a computer");
        const copy = copyWith(lost, 1, null, false);
        const take = await rig.serve(next, {
          docGuid: `${lost.name}-next-guid`,
          doc: copy,
          ...frameFor(ROOM),
        });
        await take();
        await waitFor(() => expect(rig.unsynced()).toBe(false));
        expect({
          sent: next.addedTexts,
          shownBy: rig.shownBy(),
          held: rig.held(),
          shown: rig.shown(),
          atNext: bodyOf(rig, copy),
        }).toEqual({
          sent: [],
          shownBy: COMPUTER_HOST_ID,
          held: null,
          shown: typed,
          atNext: typed,
        });
      },
    );

    it.each([
      { when: "before the copy came", typedBefore: true },
      { when: "after the copy came", typedBefore: false },
    ])(
      "the person typed on in the same paragraph $when: each word is once and the window reads synced",
      async ({ typedBefore }) => {
        const [insertion] = KINDS;
        assertTestFixture(insertion, "expected the insertion kind");
        const lost = await losePool({
          name: `lost-pool-found-typed-on-${typedBefore ? "before" : "after"}`,
          seedParagraphs: THREE_PARAGRAPHS,
          batches: [insertion.batch],
        });
        const { rig } = lost;
        const typed = typedTexts(rig, [insertion.batch, insertion.typedOn]);
        const next = await openNext(lost, "a computer");
        if (typedBefore) rig.edit(insertion.typedOn);
        const copy = copyWith(lost, 1, null, false);
        const take = await rig.serve(next, {
          docGuid: `${lost.name}-next-guid`,
          doc: copy,
          ...frameFor(ROOM),
        });
        if (!typedBefore) rig.edit(insertion.typedOn);
        await take();
        await waitFor(() => expect(rig.unsynced()).toBe(false));
        expect(rig.held()).toBeNull();
        expect(rig.shown()).toEqual(typed);
        expect(bodyOf(rig, copy)).toEqual(typed);
      },
    );

    it("the copy shows the word written under another writer's ids, as a real computer writes it: the word is once and nothing is sent", async () => {
      const [insertion] = KINDS;
      assertTestFixture(insertion, "expected the insertion kind");
      const lost = await losePool({
        name: "lost-pool-found-own-ids",
        seedParagraphs: THREE_PARAGRAPHS,
        batches: [insertion.batch],
      });
      const { rig } = lost;
      const typed = typedTexts(rig, [insertion.batch]);
      const next = await openNext(lost, "a computer");
      const copy = copyWith(lost, 1, null, true);
      const take = await rig.serve(next, {
        docGuid: `${lost.name}-next-guid`,
        doc: copy,
        ...frameFor(ROOM),
      });
      await take();
      await waitFor(() => expect(rig.unsynced()).toBe(false));
      expect(next.addedTexts).toEqual([]);
      expect(rig.shown()).toEqual(typed);
      expect(bodyOf(rig, copy)).toEqual(typed);
    });

    it("somebody else's change in another paragraph is in the copy too: both are once", async () => {
      const [insertion] = KINDS;
      assertTestFixture(insertion, "expected the insertion kind");
      const lost = await losePool({
        name: "lost-pool-found-and-another-writer",
        seedParagraphs: THREE_PARAGRAPHS,
        batches: [insertion.batch],
      });
      const { rig } = lost;
      const typed = typedTexts(rig, [insertion.batch, insertion.elsewhere]);
      const next = await openNext(lost, "a computer");
      const copy = copyWith(lost, 1, insertion.elsewhere, false);
      const take = await rig.serve(next, {
        docGuid: `${lost.name}-next-guid`,
        doc: copy,
        ...frameFor(ROOM),
      });
      await take();
      await waitFor(() => expect(rig.unsynced()).toBe(false));
      expect(next.addedTexts).toEqual([]);
      expect(rig.shown()).toEqual(typed);
      expect(bodyOf(rig, copy)).toEqual(typed);
    });

    it.each([
      { environment: CHAIN, next: "a computer" },
      { environment: CHAIN_AT, next: "a computer" },
      { environment: ROOM, next: "a pool that replaces it" },
      { environment: CHAIN, next: "a pool that replaces it" },
      { environment: CHAIN_AT, next: "a pool that replaces it" },
    ] as const)(
      "$next, $environment.set: the pool saved the word and only the answer was lost; the word is once, nothing is sent and the window reads synced",
      async ({ environment, next }) => {
        const [insertion] = KINDS;
        assertTestFixture(insertion, "expected the insertion kind");
        const lost = await losePool({
          name: `lost-pool-found-${next.replaceAll(" ", "-")}-${environment.set.replaceAll(/[^a-z]+/gu, "-")}`,
          seedParagraphs: THREE_PARAGRAPHS,
          batches: [insertion.batch],
        });
        const { rig } = lost;
        const typed = typedTexts(rig, [insertion.batch, insertion.typedOn]);
        const server = await openNext(lost, next);
        const copy = copyWith(lost, 1, null, false);
        const take = await rig.serve(server, {
          docGuid: `${lost.name}-next-guid`,
          doc: copy,
          ...frameFor(environment),
        });
        rig.edit(insertion.typedOn);
        await take();
        await waitFor(() => expect(rig.unsynced()).toBe(false));
        expect(rig.shownBy()).toBe(hostOf(next));
        expect(rig.held()).toBeNull();
        expect(rig.shown()).toEqual(typed);
        expect(bodyOf(rig, copy)).toEqual(typed);
      },
    );
  });

  describe("does not have the change: everything is as before", () => {
    it.each([ROOM, CHAIN, CHAIN_AT])(
      "one batch, $set: the window carries the batch to that server at once and the word is once",
      async (environment) => {
        const [insertion] = KINDS;
        assertTestFixture(insertion, "expected the insertion kind");
        const lost = await losePool({
          name: `lost-pool-lacks-${environment.set.replaceAll(/[^a-z]+/gu, "-")}`,
          seedParagraphs: THREE_PARAGRAPHS,
          batches: [insertion.batch],
        });
        const { rig } = lost;
        const typed = typedTexts(rig, [insertion.batch]);
        const next = await openNext(lost, "a computer");
        const copy = copyWith(lost, 0, null, false);
        const take = await rig.serve(next, {
          docGuid: `${lost.name}-next-guid`,
          doc: copy,
          ...frameFor(environment),
        });
        await take();
        await waitFor(() => expect(rig.unsynced()).toBe(false));
        expect(next.addedTexts).toEqual([typed.join(" | ")]);
        expect(rig.held()).toBeNull();
        expect(rig.shown()).toEqual(typed);
        expect(bodyOf(rig, copy)).toEqual(typed);
      },
    );

    // The rows below pin what the window does today with a copy that does not
    // show every batch and every confirmed word: it waits, sends nothing and
    // places nothing. They change only if the person decides otherwise.
    const waits = async (
      lost: LostPool,
      copy: Y.Doc,
      next: HoldHost,
      expected: readonly string[],
    ) => {
      const { rig } = lost;
      const take = await rig.serve(next, {
        docGuid: `${lost.name}-next-guid`,
        doc: copy,
        ...frameFor(ROOM),
      });
      await take();
      expect({
        added: next.addedTexts,
        unsynced: rig.unsynced(),
        shown: rig.shown(),
      }).toEqual({ added: [], unsynced: true, shown: expected });
    };

    it("the second word was still owed behind the first and the copy has the first: the first is credited and the second is placed once", async () => {
      const first = typeAtEnd(0, " vda");
      const second = typeAtEnd(0, " vdb");
      const lost = await losePool({
        name: "lost-pool-second-owed",
        batches: [first, second],
      });
      const { rig } = lost;
      const typed = typedTexts(rig, [first, second]);
      const next = await openNext(lost, "a computer");
      const copy = copyWith(lost, 1, null, false);
      const take = await rig.serve(next, {
        docGuid: `${lost.name}-next-guid`,
        doc: copy,
        ...frameFor(ROOM),
      });
      await take();
      await waitFor(() => expect(rig.unsynced()).toBe(false));
      expect(rig.held()).toBeNull();
      expect(rig.shown()).toEqual(typed);
      expect(bodyOf(rig, copy)).toEqual(typed);
    });

    it("a word the pool confirmed before the batch, and a copy that has the batch and not that word: as today", async () => {
      const confirmed = typeAtEnd(0, " vda");
      const batch = typeAtEnd(0, " vdb");
      const lost = await losePool({
        name: "lost-pool-confirmed-batch-only",
        confirmed,
        batches: [batch],
      });
      const { rig } = lost;
      const next = await openNext(lost, "a computer");
      const copy = rig.own(copyOf(rig.seed, rig.clientIds.returned));
      const [, batchUpdate] = lost.sent;
      assertTestFixture(batchUpdate, "expected the batch update");
      Y.applyUpdate(copy, batchUpdate);
      await waits(lost, copy, next, typedTexts(rig, [confirmed, batch]));
    });

    it("a word the pool confirmed before the batch, and a copy that has that word and not the batch: the batch is placed once", async () => {
      const confirmed = typeAtEnd(0, " vda");
      const batch = typeAtEnd(0, " vdb");
      const lost = await losePool({
        name: "lost-pool-confirmed-only",
        confirmed,
        batches: [batch],
      });
      const { rig } = lost;
      const typed = typedTexts(rig, [confirmed, batch]);
      const next = await openNext(lost, "a computer");
      const copy = rig.own(copyOf(rig.seed, rig.clientIds.returned));
      const [confirmedUpdate] = lost.sent;
      assertTestFixture(confirmedUpdate, "expected the confirmed update");
      Y.applyUpdate(copy, confirmedUpdate);
      const take = await rig.serve(next, {
        docGuid: `${lost.name}-next-guid`,
        doc: copy,
        ...frameFor(ROOM),
      });
      await take();
      await waitFor(() => expect(rig.unsynced()).toBe(false));
      expect(rig.held()).toBeNull();
      expect(rig.shown()).toEqual(typed);
      expect(bodyOf(rig, copy)).toEqual(typed);
    });

    it("a word that repeats: mine is missing from the copy and somebody typed the same word elsewhere; theirs is not mine: as today", async () => {
      const mine = typeAtEnd(0, " the");
      const theirs = typeAtEnd(1, " the");
      const lost = await losePool({
        name: "lost-pool-repeated-word",
        seedParagraphs: ["the", "second paragraph"],
        batches: [mine],
      });
      const next = await openNext(lost, "a computer");
      await waits(
        lost,
        copyWith(lost, 0, theirs, false),
        next,
        typedTexts(lost.rig, [mine]),
      );
    });
  });

  // The first copy is read-only, so the window cannot take it and goes on
  // holding. The server then says the document is unavailable for the moment
  // and serves the same document again, writable and synced.
  describe("is served twice, as the same document, with the change in one copy and not in the other", () => {
    const key = typeAtEnd(0, " vdc");
    const word = typeAtEnd(0, " vda");
    const typedOn = typeAtEnd(0, " vdb");
    it.each([
      { order: "the first copy shows the word and the second does not", showsFirst: true, keyBetween: false },
      { order: "the first copy shows the word and the second does not, and a key was typed between the two", showsFirst: true, keyBetween: true },
      { order: "the first copy does not show the word and the second does", showsFirst: false, keyBetween: false },
    ])(
      "$order: the word is once at the end, with what was typed after it, and the window reads synced",
      async ({ showsFirst, keyBetween }) => {
        const lost = await losePool({
          name: `lost-pool-twice-${showsFirst ? "shows" : "lacks"}-${keyBetween ? "key" : "plain"}`,
          batches: [word],
        });
        const { rig } = lost;
        const steps = keyBetween ? [word, typedOn, key] : [word, typedOn];
        const typed = typedTexts(rig, steps);
        const next = await openNext(lost, "a computer");
        const guid = `${lost.name}-next-guid`;
        const first = copyWith(lost, showsFirst ? 1 : 0, null, false);
        await rig.serve(next, {
          docGuid: guid,
          doc: first,
          receipt: null,
          bodySync: "syncing",
          readOnly: true,
        });
        rig.edit(typedOn);
        if (keyBetween) rig.edit(key);
        await rig.unavailable(next);
        const second = copyWith(lost, showsFirst ? 0 : 1, null, false);
        const take = await rig.serve(next, {
          docGuid: guid,
          doc: second,
          receipt: null,
          bodySync: "synced",
        });
        await take();
        await waitFor(() => expect(rig.unsynced()).toBe(false));
        expect(rig.held()).toBeNull();
        expect(rig.shown()).toEqual(typed);
        expect(bodyOf(rig, second)).toEqual(typed);
      },
    );
  });

  describe("a write that is still on its way when the document is served again", () => {
    const word = typeAtEnd(0, " vda");
    const typedOn = typeAtEnd(0, " vdb");
    const theirs = inParagraph(0, (text) =>
      text.insert(text.length, " other"),
    );
    it.each([
      { second: "an older copy that never had the word", deleted: false, other: false },
      { second: "a later copy in which somebody deleted the word", deleted: true, other: false },
      { second: "an older copy, with somebody else's word in the paragraph", deleted: false, other: true },
      { second: "a later copy in which somebody deleted the word, with somebody else's word in the paragraph", deleted: true, other: true },
    ])(
      "the lost pool took the word and did not answer; the person typed on before the next server's copy, which shows the word and does not answer the write; the same document is served again as $second: what was typed after it is once, the word is once or stays deleted, and the window reads synced",
      async ({ deleted, other }) => {
        const name = `lost-pool-write-on-its-way-${deleted ? "deleted" : "older"}-${other ? "other" : "alone"}`;
        const lost = await losePool({ name, batches: [word] });
        const { rig } = lost;
        const next = await openNext(lost, "a computer");
        rig.edit(typedOn);
        const first = copyWith(lost, 1, null, false);
        const guid = `${name}-next-guid`;
        await rig.serve(next, {
          docGuid: guid,
          doc: first,
          receipt: null,
          bodySync: "synced",
          answers: false,
        });
        const second = rig.own(
          deleted
            ? copyOf(first, rig.clientIds.pool + 7)
            : copyOf(rig.seed, rig.clientIds.pool + 7),
        );
        const secondBody = second.getXmlFragment(
          artifactBodyFragmentName(rig.artifactId),
        );
        if (deleted)
          inParagraph(0, (text) =>
            text.delete(text.length - " vda".length, " vda".length),
          )(secondBody);
        if (other) theirs(secondBody);
        // A server that serves an older state has restarted.
        if (!deleted) {
          rig.dropLane(next);
          rig.reopenLane(next);
        }
        const take = await rig.serve(next, {
          docGuid: guid,
          doc: second,
          receipt: null,
          bodySync: "synced",
        });
        await take();
        await waitFor(() => expect(rig.unsynced()).toBe(false));
        const shown = rig.shown();
        assertTestFixture(shown, "expected the window to show the document");
        // Counted over the whole document, not per paragraph.
        expect({
          word: timesIn(shown, "vda"),
          typedOn: timesIn(shown, "vdb"),
          others: timesIn(shown, "other"),
        }).toEqual({
          word: deleted ? 0 : 1,
          typedOn: 1,
          others: other ? 1 : 0,
        });
        expect(bodyOf(rig, second)).toEqual(shown);
        expect(rig.held()).toBeNull();
      },
    );
  });

  describe("a word the lost pool had confirmed, in a document in its room", () => {
    const mine = typeAtEnd(0, " vda");
    const NEXT: readonly NextServer[] = ["a computer", "a pool that replaces it"];
    const NEW_POOL: NextServer = "a pool that replaces it";
    const unmine: Edit = inParagraph(0, (text) =>
      text.delete(text.length - " vda".length, " vda".length),
    );

    /** The pool confirmed the word and was lost; the next server serves a copy and says `synced` or `syncing`. */
    async function confirmedWordNextCopy(
      name: string,
      copy: {
        readonly has: boolean;
        /** Somebody deleted my word after the copy had it. */
        readonly deleted: boolean;
        readonly other: Edit | null;
        readonly says: "synced" | "syncing" | null;
        readonly position: number | null;
        /** Typing that was never sent, in the same paragraph, before the copy arrives. */
        readonly typedBefore: Edit | null;
      },
      next: NextServer,
    ) {
      const lost = await losePool({
        name,
        seedParagraphs: THREE_PARAGRAPHS,
        confirmed: mine,
        batches: [],
      });
      const { rig } = lost;
      const server = await openNext(lost, next);
      if (copy.typedBefore !== null) rig.edit(copy.typedBefore);
      const doc = copyWith(lost, copy.has ? 1 : 0, null, false);
      const body = doc.getXmlFragment(artifactBodyFragmentName(rig.artifactId));
      if (copy.deleted) unmine(body);
      copy.other?.(body);
      const take = await rig.serve(server, {
        docGuid: `${name}-next-guid`,
        doc,
        receipt: null,
        ...(copy.says === null ? {} : { bodySync: copy.says }),
        ...(copy.position === null ? {} : { position: copy.position }),
      });
      await take();
      return { lost, rig, server, doc, take };
    }
    const synced = {
      deleted: false,
      says: "synced",
      position: null,
      typedBefore: null,
    } as const;

    it.each(
      NEXT.flatMap((next) =>
        [
          {
            where: "in the next paragraph",
            other: typeAtEnd(1, " other"),
          },
          {
            where: "at another place in the same line",
            other: inParagraph(0, (text) => text.insert(0, "other ")),
          },
        ].map((row) => ({ next, ...row })),
      ),
    )(
      "$next says synced and somebody wrote $where: my word is found, nothing is sent, nothing is held and the window reads synced",
      async ({ next, other, where }) => {
        const { rig, server, doc } = await confirmedWordNextCopy(
          `lost-pool-confirmed-found-${next.replaceAll(" ", "-")}-${where.replaceAll(" ", "-")}`,
          { ...synced, has: true, other },
          next,
        );
        await waitFor(() => expect(rig.unsynced()).toBe(false));
        expect(server.addedTexts).toEqual([]);
        expect(rig.held()).toBeNull();
        const shown = rig.shown();
        assertTestFixture(shown, "expected the window to show the document");
        expect(timesIn(shown, "vda")).toBe(1);
        expect(timesIn(shown, "other")).toBe(1);
        expect(bodyOf(rig, doc)).toEqual(shown);
      },
    );

    // A new pool answers only after the cloud's room has the word, so a copy
    // that has caught up with the room has the word or somebody removed it:
    // the window lets go and writes nothing, and the copy stands as it is.
    describe("the next server is a new pool: its first copy always ends it", () => {
      it.each([
        {
          copy: "lacks my word",
          has: false,
          deleted: false,
          other: typeAtEnd(1, " other"),
          vda: 0,
        },
        {
          copy: "has it with somebody's word right beside it",
          has: true,
          deleted: false,
          other: typeAtEnd(0, " other"),
          vda: 1,
        },
        {
          copy: "has it deleted by somebody",
          has: true,
          deleted: true,
          other: typeAtEnd(1, " other"),
          vda: 0,
        },
      ])(
        "the copy $copy: it stands as it is, nothing is sent, nothing is held and the window reads synced",
        async ({ has, deleted, other, vda }) => {
          const { rig, server, doc } = await confirmedWordNextCopy(
            `lost-pool-confirmed-new-pool-${has ? (deleted ? "deleted" : "beside") : "lacks"}`,
            { ...synced, has, deleted, other },
            NEW_POOL,
          );
          await waitFor(() => expect(rig.unsynced()).toBe(false));
          expect(server.addedTexts).toEqual([]);
          expect(rig.held()).toBeNull();
          const shown = rig.shown();
          assertTestFixture(shown, "expected the window to show the document");
          expect(timesIn(shown, "vda")).toBe(vda);
          expect(timesIn(shown, "other")).toBe(1);
          expect(bodyOf(rig, doc)).toEqual(shown);
        },
      );

      it("typing that was never sent goes in once on top of the copy, and nothing else is sent", async () => {
        const typed = typeAtEnd(0, " vdb");
        const { rig, server, doc } = await confirmedWordNextCopy(
          "lost-pool-confirmed-new-pool-typed-on",
          {
            ...synced,
            has: false,
            other: typeAtEnd(1, " other"),
            typedBefore: typed,
          },
          NEW_POOL,
        );
        await waitFor(() => expect(rig.unsynced()).toBe(false));
        expect(rig.held()).toBeNull();
        const shown = rig.shown();
        assertTestFixture(shown, "expected the window to show the document");
        expect(timesIn(shown, "vdb")).toBe(1);
        expect(timesIn(shown, "vda")).toBe(0);
        expect(timesIn(shown, "other")).toBe(1);
        expect(bodyOf(rig, doc)).toEqual(shown);
        // Only the typing is sent: one frame, and the confirmed word is not in it.
        expect(server.addedTexts).toHaveLength(1);
        expect(timesIn(server.addedTexts, "vda")).toBe(0);
      });
    });

    // Recorded, not ruled on: the new pool's first copy lacks my confirmed
    // word, which arrives a moment later as an update, and the person has typing
    // that was never sent in the same paragraph.
    describe("records (not ruled on; a confirmed new paragraph is there twice): the confirmed word arrives after the new pool's first copy, with typing that was never sent in the same paragraph", () => {
      it.each([
        {
          what: "a confirmed word",
          confirmed: mine,
          typed: typeAtEnd(0, " vdb"),
          ends: [
            "published words vda vdb",
            "second paragraph",
            "third paragraph",
          ],
        },
        {
          what: "a confirmed new paragraph",
          confirmed: (fragment: Y.XmlFragment) =>
            appendParagraph(fragment, "vda"),
          typed: typeAtEnd(3, " vdb"),
          ends: [
            "published words",
            "second paragraph",
            "third paragraph",
            "vda vdb",
            "vda",
          ],
        },
      ])(
        "$what",
        async ({ what, confirmed, typed, ends }) => {
          const name = `lost-pool-confirmed-arrives-${what.replaceAll(" ", "-")}`;
          const lost = await losePool({
            name,
            seedParagraphs: THREE_PARAGRAPHS,
            confirmed,
            batches: [],
          });
          const { rig } = lost;
          const server = await openNext(lost, NEW_POOL);
          rig.edit(typed);
          const doc = copyWith(lost, 0, null, false);
          const guid = `${name}-next-guid`;
          const take = await rig.serve(server, {
            docGuid: guid,
            doc,
            receipt: null,
            bodySync: "synced",
          });
          await take();
          const [confirmedUpdate] = lost.sent;
          assertTestFixture(confirmedUpdate, "expected the confirmed update");
          await rig.learns(server, guid, doc, confirmedUpdate);
          await take();
          // Two writers' words at one place can end in either order, so what
          // is recorded is which words stand, and that the window and the
          // server read the same.
          const words = (texts: readonly string[] | null) =>
            (texts ?? []).flatMap((text) => text.split(" ")).sort();
          const shown = rig.shown();
          expect({
            shown: words(shown),
            atServer: bodyOf(rig, doc),
            unsynced: rig.unsynced(),
            held: rig.held(),
          }).toEqual({
            shown: words(ends),
            atServer: shown,
            unsynced: false,
            held: null,
          });
        },
      );
    });

    describe("the next server is a computer: my word is looked for in the text", () => {
      it("it says synced and the copy lacks my word: the window waits and nothing is placed", async () => {
        const { rig, server, take } = await confirmedWordNextCopy(
          "lost-pool-confirmed-computer-lacks",
          { ...synced, has: false, other: typeAtEnd(1, " other") },
          "a computer",
        );
        await take();
        expect({
          sent: server.addedTexts,
          unsynced: rig.unsynced(),
          held: rig.held() !== null,
        }).toEqual({ sent: [], unsynced: true, held: true });
      });

      it("it still says syncing and the copy lacks my word: the window waits, and still waits when the server says synced", async () => {
        const { rig, server, take } = await confirmedWordNextCopy(
          "lost-pool-confirmed-computer-syncing",
          {
            ...synced,
            says: "syncing",
            has: false,
            other: typeAtEnd(1, " other"),
          },
          "a computer",
        );
        const waiting = {
          sent: [] as string[],
          unsynced: true,
          held: true,
        };
        expect({
          sent: server.addedTexts,
          unsynced: rig.unsynced(),
          held: rig.held() !== null,
        }).toEqual(waiting);
        await rig.says(server, "synced");
        await take();
        expect({
          sent: server.addedTexts,
          unsynced: rig.unsynced(),
          held: rig.held() !== null,
        }).toEqual(waiting);
      });
    });

    it("on the chain nothing changes: a copy that lacks my word and says nothing is waited on, with nothing sent", async () => {
      const { rig, server } = await confirmedWordNextCopy(
        "lost-pool-confirmed-chain",
        {
          ...synced,
          says: null,
          position: 74,
          has: false,
          other: typeAtEnd(1, " other"),
        },
        "a computer",
      );
      expect({
        sent: server.addedTexts,
        unsynced: rig.unsynced(),
        held: rig.held() !== null,
      }).toEqual({ sent: [], unsynced: true, held: true });
    });
  });
});
