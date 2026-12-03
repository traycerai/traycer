/**
 * Two servers lost, one after the other. A pool confirms a word and is lost.
 * The person types on and the window places that on a computer, which takes it
 * and is lost before it answers. A second pool serves. The second pool gets
 * nothing of it and the window holds; when a computer serves its copy, each
 * change is there once and the window reads synced. When the computer had
 * answered, there is no wait.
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
  joinDocs,
  openHoldRig,
  paragraphTexts,
  paragraphTextAt,
  POOL_HOST_ID,
  receiptOf,
  resetHoldSuite,
  type FirstSessionRead,
  type HoldHost,
  type HoldRig,
  type HoldSuiteState,
} from "@/lib/registries/test-support/lost-computer-batch-rig";
import { artifactBodyFragmentName } from "@traycer/protocol/persistence/epic/artifacts";

type Edit = (fragment: Y.XmlFragment) => void;

const SEED = "published words";
const NEW = "a new paragraph";

const inParagraph =
  (index: number, change: (text: Y.XmlText) => void): Edit =>
  (fragment) =>
    change(paragraphTextAt(fragment, index));
const typeAtEnd = (index: number, word: string): Edit =>
  inParagraph(index, (text) => text.insert(text.length, word));
const insertParagraph =
  (index: number, text: string): Edit =>
  (fragment) => {
    const paragraph = new Y.XmlElement("paragraph");
    paragraph.insert(0, [new Y.XmlText(text)]);
    fragment.insert(index, [paragraph]);
  };

/** The word the first pool confirmed. */
const CONFIRMED = typeAtEnd(0, " vn2b");

/** What the person types on the computer, before its copy arrives: the second move. */
const NEW_PARAGRAPH: Edit = insertParagraph(1, NEW);
const NEXT_WORD: Edit = typeAtEnd(0, " vn2c");
const DELETE_WORD: Edit = inParagraph(0, (text) => {
  const at = String(text.toJSON()).indexOf(" words");
  text.delete(at, " words".length);
});

interface Story {
  readonly label: string;
  /** The person's change after the confirmed word. */
  readonly edit: Edit;
  /** The computer saved it, so the cloud's revision has it. */
  readonly taken: boolean;
  /** What somebody else wrote in the cloud's revision. */
  readonly other: Edit | null;
  /** Words that must be there exactly once in the end. */
  readonly once: readonly string[];
  /** Words that must be gone. */
  readonly absent: readonly string[];
  /**
   * Somebody wrote right beside the change. Without a receipt that line can
   * stand twice (the accepted cost), so the end is recorded as full text.
   */
  readonly beside?: readonly string[];
}

const other = typeAtEnd(0, " other");
const STORIES: readonly Story[] = [
  {
    label: "paragraph, line changed",
    edit: NEW_PARAGRAPH,
    taken: true,
    other,
    once: ["new", "other"],
    absent: [],
  },
  {
    label: "paragraph, one after it",
    edit: NEW_PARAGRAPH,
    taken: true,
    other: insertParagraph(2, "tail"),
    once: ["new", "tail"],
    absent: [],
  },
  {
    label: "paragraph, one before it",
    edit: NEW_PARAGRAPH,
    taken: true,
    other: insertParagraph(1, "mid"),
    once: ["new", "mid"],
    absent: [],
  },
  {
    label: "paragraph, one at the top",
    edit: NEW_PARAGRAPH,
    taken: true,
    other: insertParagraph(0, "head"),
    once: ["new", "head"],
    absent: [],
  },
  {
    label: "paragraph, not taken",
    edit: NEW_PARAGRAPH,
    taken: false,
    other,
    once: ["new", "other"],
    absent: [],
  },
  {
    label: "word, nothing else",
    edit: NEXT_WORD,
    taken: true,
    other: null,
    once: ["vn2c"],
    absent: [],
  },
  {
    label: "word, next word after",
    edit: NEXT_WORD,
    taken: true,
    other,
    once: ["vn2c", "other"],
    absent: [],
    beside: [
      "published words vn2b vn2c other",
      "published words vn2b vn2c",
    ],
  },
  {
    label: "word, word before",
    edit: NEXT_WORD,
    taken: true,
    other: inParagraph(0, (text) => text.insert(SEED.length + 5, " other")),
    once: ["vn2c", "other"],
    absent: [],
    beside: [
      "published words vn2b other vn2c",
      "published words vn2b vn2c",
    ],
  },
  {
    label: "word, change in front",
    edit: NEXT_WORD,
    taken: true,
    other: inParagraph(0, (text) => text.insert(0, "new ")),
    once: ["vn2c", "new"],
    absent: [],
  },
  {
    label: "word, other line",
    edit: NEXT_WORD,
    taken: true,
    other: insertParagraph(1, "tail"),
    once: ["vn2c", "tail"],
    absent: [],
  },
  {
    label: "word, not taken",
    edit: NEXT_WORD,
    taken: false,
    other,
    once: ["vn2c", "other"],
    absent: [],
    beside: [
      "published words vn2b other",
      "published words vn2b vn2c",
    ],
  },
  {
    label: "deletion, line changed",
    edit: DELETE_WORD,
    taken: true,
    other,
    once: ["other"],
    absent: ["words"],
    beside: [
      "published vn2b other",
      "published vn2b",
    ],
  },
];

/** The stories where the second pool's copy has the change and nobody wrote right beside it. */
const POOL_HAS_THE_CHANGE = STORIES.filter(
  (story) => story.taken && story.beside === undefined,
);
const HOLDING = STORIES.filter(
  (story) => !(story.taken && story.beside === undefined),
);

function timesIn(texts: readonly string[], word: string): number {
  return texts
    .join(" ")
    .split(/\s+/u)
    .filter((candidate) => candidate === word).length;
}

const bodyOf = (rig: HoldRig, doc: Y.Doc) =>
  paragraphTexts(doc.getXmlFragment(artifactBodyFragmentName(rig.artifactId)));
const fragmentOf = (rig: HoldRig, doc: Y.Doc) =>
  doc.getXmlFragment(artifactBodyFragmentName(rig.artifactId));


interface Moved {
  readonly rig: HoldRig;
  readonly name: string;
  readonly computer: HoldHost;
  readonly second: HoldHost;
  /** The computer's own copy: the confirmed word, and the person's change if it took it. */
  readonly journal: Y.Doc;
  readonly secondDoc: Y.Doc;
  /** Takes what the window has sent the second pool since, and answers it. */
  readonly takeSecond: () => Promise<void>;
  /** The document the lost computer served: the confirmed word, and nothing of the second change. */
  readonly base: Y.Doc;
  readonly computerGuid: string;
}

/** The window on the first pool, which confirms a word at position 72 and is lost. */
async function firstPoolConfirms(name: string) {
  const guid = `${name}-first-pool-guid`;
  const rig = await openHoldRig({
    name,
    firstGuid: guid,
    firstHostId: POOL_HOST_ID,
    seedParagraphs: [SEED],
  });
  const { lane } = rig.computer;
  rig.edit(CONFIRMED);
  await rig.flush();
  await waitFor(() => expect(lane.updates).toHaveLength(1));
  const base = rig.own(copyOf(rig.seed, rig.clientIds.pool + 91));
  for (const { update } of lane.updates) Y.applyUpdate(base, update);
  await rig.acknowledgeAt(rig.computer, guid, base, 72);
  rig.dropLane(rig.computer);
  return { rig, base };
}

/**
 * The person types the second change; a computer is served at position 72 and
 * the window places the change on it; the computer is lost.
 */
async function placedOnComputer(
  name: string,
  story: Story,
  computerAnswers: boolean,
) {
  const { rig, base } = await firstPoolConfirms(name);
  const computer = await rig.openHost(COMPUTER_HOST_ID, `${name}-computer-epoch`);
  rig.edit(story.edit);
  const computerDoc = rig.own(copyOf(base, rig.clientIds.computer));
  await rig.serve(computer, {
    docGuid: `${name}-computer-guid`,
    doc: computerDoc,
    receipt: null,
    position: 72,
    ...(computerAnswers ? {} : { answers: false }),
  });
  await waitFor(() => expect(computer.lane.updates).toHaveLength(1));
  return { rig, base, computer, computerDoc };
}

interface SecondPool {
  /** The second pool serves the document under the id the computer served it under. */
  readonly sameDocumentAsComputer: boolean;
  /** The second pool's copy never had the change, whatever the computer saved. */
  readonly withoutTheChange: boolean;
  /** How the read of the first session's confirmed state answers while the second pool serves. */
  readonly firstSessionRead: FirstSessionRead;
}
const SECOND_POOL: SecondPool = {
  sameDocumentAsComputer: false,
  withoutTheChange: false,
  firstSessionRead: "works",
};

/**
 * The window on the first pool, which confirms a word at position 72 and is
 * lost; the person types the second change; a computer is served and the
 * window places the change on it; the computer is lost; a second pool serves
 * its copy at position 74.
 */
async function twoServersLost(
  name: string,
  story: Story,
  computerAnswers: boolean,
  pool: SecondPool,
): Promise<Moved> {
  const { rig, base, computer, computerDoc } = await placedOnComputer(
    name,
    story,
    computerAnswers,
  );
  rig.dropLane(computer);

  // What the computer wrote to its disk: the change under its own ids.
  const journal = rig.own(copyOf(base, rig.clientIds.computer + 1));
  if (story.taken) story.edit(fragmentOf(rig, journal));
  rig.readFirstSession(pool.firstSessionRead);
  const second = await rig.openHost(POOL_HOST_ID, `${name}-second-pool-epoch`);
  const secondDoc = rig.own(
    copyOf(
      computerAnswers
        ? computerDoc
        : story.taken && !pool.withoutTheChange
          ? journal
          : base,
      rig.clientIds.pool + 7,
    ),
  );
  story.other?.(fragmentOf(rig, secondDoc));
  const takeSecond = await rig.serve(second, {
    docGuid: pool.sameDocumentAsComputer
      ? `${name}-computer-guid`
      : `${name}-second-pool-guid`,
    doc: secondDoc,
    receipt: null,
    position: 74,
  });
  return {
    rig,
    name,
    computer,
    second,
    journal,
    secondDoc,
    takeSecond,
    base,
    computerGuid: `${name}-computer-guid`,
  };
}

describe("two servers lost, one after the other", () => {
  const suite: HoldSuiteState = { previousWorkerFactory: null };
  beforeEach(() => resetHoldSuite(suite));
  afterEach(() => cleanupHoldSuite(suite));

  it.each(POOL_HAS_THE_CHANGE)(
    "$label: the second pool's copy has the change: the window moves to it, nothing is sent, the window reads synced, and each change is there once when a computer comes back",
    async (story) => {
      const name = `two-lost-pool-has-${story.label.replaceAll(/[^a-z]+/gu, "-")}`;
      const moved = await twoServersLost(name, story, false, SECOND_POOL);
      const { rig, second } = moved;
      await rig.flush();
      expect({
        sent: second.addedTexts,
        shownBy: rig.shownBy(),
        held: rig.held(),
        unsynced: rig.unsynced(),
      }).toEqual({
        sent: [],
        shownBy: POOL_HOST_ID,
        held: null,
        unsynced: false,
      });
      const shownAtPool = rig.shown();
      assertTestFixture(shownAtPool, "expected the window to show the document");
      expect(timesIn(shownAtPool, "vn2b")).toBe(1);
      for (const word of story.once)
        expect(timesIn(shownAtPool, word)).toBe(1);

      rig.dropLane(second);
      const back = await rig.openHost(COMPUTER_HOST_ID, `${name}-back-epoch`);
      const returned = rig.own(
        joinDocs(rig.clientIds.returned, moved.journal, moved.secondDoc),
      );
      const take = await rig.serve(back, {
        docGuid: `${name}-back-guid`,
        doc: returned,
        receipt: null,
        position: 74,
      });
      await take();
      await waitFor(() => expect(rig.unsynced()).toBe(false));
      const shown = rig.shown();
      assertTestFixture(shown, "expected the window to show the document");
      expect(timesIn(shown, "vn2b")).toBe(1);
      for (const word of story.once) expect(timesIn(shown, word)).toBe(1);
      expect(bodyOf(rig, returned)).toEqual(shown);
      expect(rig.held()).toBeNull();
    },
  );

  it("the second pool's copy has no change at first and shows it in a later update, because the computer saved it late: the hold ends by itself and the window reads synced", async () => {
    const [story] = STORIES.filter((one) => one.label === "word, nothing else");
    assertTestFixture(story, "expected the word story");
    const name = "two-lost-late-save";
    const moved = await twoServersLost(name, story, false, {
      ...SECOND_POOL,
      withoutTheChange: true,
    });
    const { rig, second } = moved;
    expect({
      sent: second.addedTexts,
      held: rig.held() !== null,
      unsynced: rig.unsynced(),
    }).toEqual({ sent: [], held: true, unsynced: true });

    await rig.learns(
      second,
      `${name}-second-pool-guid`,
      moved.secondDoc,
      Y.encodeStateAsUpdate(moved.journal, Y.encodeStateVector(moved.secondDoc)),
    );
    await rig.flush();
    await waitFor(() => expect(rig.unsynced()).toBe(false));
    expect({
      sent: second.addedTexts,
      shownBy: rig.shownBy(),
      held: rig.held(),
    }).toEqual({ sent: [], shownBy: POOL_HOST_ID, held: null });
    const shown = rig.shown();
    assertTestFixture(shown, "expected the window to show the document");
    expect(timesIn(shown, "vn2b")).toBe(1);
    expect(timesIn(shown, "vn2c")).toBe(1);
    expect(bodyOf(rig, moved.secondDoc)).toEqual(shown);
  });

  it.each(HOLDING)(
    "$label: the second pool gets nothing and the window holds; when a computer serves its copy each change is there once and the window reads synced",
    async (story) => {
      const name = `two-lost-${story.label.replaceAll(/[^a-z]+/gu, "-")}`;
      const moved = await twoServersLost(name, story, false, SECOND_POOL);
      const { rig, second } = moved;
      expect({
        sent: second.addedTexts,
        held: rig.held() !== null,
        unsynced: rig.unsynced(),
      }).toEqual({ sent: [], held: true, unsynced: true });

      rig.dropLane(second);
      const back = await rig.openHost(COMPUTER_HOST_ID, `${name}-back-epoch`);
      const returned = rig.own(
        joinDocs(rig.clientIds.returned, moved.journal, moved.secondDoc),
      );
      const take = await rig.serve(back, {
        docGuid: `${name}-back-guid`,
        doc: returned,
        receipt: null,
        position: 74,
      });
      await take();
      await waitFor(() => expect(rig.unsynced()).toBe(false));
      const shown = rig.shown();
      assertTestFixture(shown, "expected the window to show the document");
      if (story.beside === undefined) {
        expect(timesIn(shown, "vn2b")).toBe(1);
        for (const word of story.once) expect(timesIn(shown, word)).toBe(1);
        for (const word of story.absent) expect(timesIn(shown, word)).toBe(0);
      } else {
        // Without a receipt the line may stand twice: this is what stands.
        expect(shown).toEqual(story.beside);
      }
      expect(bodyOf(rig, returned)).toEqual(shown);
      expect(rig.held()).toBeNull();
    },
  );

  // The lost computer names the document it had served and covers what it was
  // sent. For the change it never took, the receipt does not cover it.
  describe("with a receipt from the lost computer", () => {
    it.each(STORIES.filter((story) => story.beside !== undefined))(
      "$label: each thing is there once and the window reads synced",
      async (story) => {
        const name = `two-lost-receipt-${story.label.replaceAll(/[^a-z]+/gu, "-")}`;
        const moved = await twoServersLost(name, story, false, SECOND_POOL);
        const { rig, second } = moved;
        expect(second.addedTexts).toEqual([]);
        const covered = rig.own(copyOf(moved.base, rig.clientIds.computer + 2));
        if (story.taken)
          for (const { update } of moved.computer.lane.updates)
            Y.applyUpdate(covered, update);

        rig.dropLane(second);
        const back = await rig.openHost(COMPUTER_HOST_ID, `${name}-back-epoch`);
        const returned = rig.own(
          joinDocs(rig.clientIds.returned, moved.journal, moved.secondDoc),
        );
        const take = await rig.serve(back, {
          docGuid: `${name}-back-guid`,
          doc: returned,
          receipt: receiptOf(moved.computerGuid, covered),
          position: 74,
        });
        await take();
        await waitFor(() => expect(rig.unsynced()).toBe(false));
        const shown = rig.shown();
        assertTestFixture(shown, "expected the window to show the document");
        const reads = `the document reads ${JSON.stringify(shown)}`;
        expect(timesIn(shown, "vn2b"), reads).toBe(1);
        for (const word of story.once)
          expect(timesIn(shown, word), reads).toBe(1);
        for (const word of story.absent)
          expect(timesIn(shown, word), reads).toBe(0);
        expect(bodyOf(rig, returned)).toEqual(shown);
        expect(rig.held()).toBeNull();
      },
    );
  });

  describe("the person types on while the second pool serves", () => {
    const typedOn = [
      { where: "a word after the change", typed: typeAtEnd(1, " vn2d") },
      {
        where: "a word in another paragraph",
        typed: (fragment: Y.XmlFragment) => appendParagraph(fragment, "vn2d"),
      },
    ];
    const withCopy = typedOn.flatMap((row) => [
      { ...row, poolHasChange: true, copy: "has", label: "paragraph, line changed" },
      { ...row, poolHasChange: false, copy: "does not have", label: "paragraph, not taken" },
    ]);
    it.each(withCopy)(
      "$where, the second pool's copy $copy the change: the window moves or holds, the second pool gets only what was typed after it, and when the computer is back everything is there once and the window reads synced",
      async ({ where, typed, poolHasChange, label }) => {
        const story = STORIES.find((one) => one.label === label);
        assertTestFixture(story, "expected the story");
        const name = `two-lost-typed-on-${poolHasChange ? "has" : "lacks"}-${where.replaceAll(/[^a-z]+/gu, "-")}`;
        const moved = await twoServersLost(name, story, false, SECOND_POOL);
        const { rig, second } = moved;
        rig.edit(typed);
        await rig.flush();
        await moved.takeSecond();
        if (poolHasChange) {
          // The change is there: only the typing goes to the second pool.
          expect({
            shownBy: rig.shownBy(),
            held: rig.held(),
            unsynced: rig.unsynced(),
          }).toEqual({ shownBy: POOL_HOST_ID, held: null, unsynced: false });
          expect(second.addedTexts).toHaveLength(1);
          expect(timesIn(second.addedTexts, "vn2d")).toBe(1);
        } else {
          expect({
            sent: second.addedTexts,
            held: rig.held() !== null,
            unsynced: rig.unsynced(),
          }).toEqual({ sent: [], held: true, unsynced: true });
        }

        rig.dropLane(second);
        const back = await rig.openHost(COMPUTER_HOST_ID, `${name}-back-epoch`);
        const returned = rig.own(
          joinDocs(rig.clientIds.returned, moved.journal, moved.secondDoc),
        );
        const take = await rig.serve(back, {
          docGuid: `${name}-back-guid`,
          doc: returned,
          receipt: null,
          position: 74,
        });
        await take();
        await waitFor(() => expect(rig.unsynced()).toBe(false));
        const shown = rig.shown();
        assertTestFixture(shown, "expected the window to show the document");
        const reads = `the document reads ${JSON.stringify(shown)}`;
        for (const word of ["vn2b", "new", "other", "vn2d"])
          expect(timesIn(shown, word), reads).toBe(1);
        expect(bodyOf(rig, returned)).toEqual(shown);
        if (!poolHasChange) expect(second.addedTexts).toEqual([]);
        expect(rig.held()).toBeNull();
      },
    );
  });

  describe("the second computer is not the one that was lost", () => {
    it.each(
      STORIES.filter(
        (story) =>
          story.label === "paragraph, line changed" ||
          story.label === "word, not taken",
      ),
    )(
      "$label: each change is there once and the window reads synced",
      async (story) => {
        const name = `two-lost-other-computer-${story.label.replaceAll(/[^a-z]+/gu, "-")}`;
        const moved = await twoServersLost(name, story, false, SECOND_POOL);
        const { rig, second } = moved;
        expect(second.addedTexts).toEqual([]);

        rig.dropLane(second);
        const other = await rig.openHost("host-b", `${name}-other-epoch`);
        // Its copy is the cloud's revision: what the lost computer saved, if it did.
        const copy = rig.own(copyOf(moved.secondDoc, rig.clientIds.returned));
        const take = await rig.serve(other, {
          docGuid: `${name}-other-guid`,
          doc: copy,
          receipt: null,
          position: 74,
        });
        await take();
        await waitFor(() => expect(rig.unsynced()).toBe(false));
        const shown = rig.shown();
        assertTestFixture(shown, "expected the window to show the document");
        const reads = `the document reads ${JSON.stringify(shown)}`;
        if (story.beside === undefined) {
          expect(timesIn(shown, "vn2b"), reads).toBe(1);
          for (const word of story.once)
            expect(timesIn(shown, word), reads).toBe(1);
        } else {
          // Somebody wrote right beside the change: the accepted cost.
          expect(shown).toEqual(story.beside);
        }
        expect(bodyOf(rig, copy)).toEqual(shown);
        expect(rig.held()).toBeNull();
      },
    );
  });

  describe("what the window wrote into a server's document stays with that server", () => {
    const wordChange = STORIES.find(
      (story) => story.label === "word, nothing else",
    );
    assertTestFixture(wordChange, "expected the word story");

    it("the first pool was sent the word and did not answer; a computer served a copy without it, the window placed it there and the computer is lost too; a second pool serves without it: it gets nothing, the window holds, and when a computer is back with the word it is there once", async () => {
      const name = "two-lost-first-pool-sent-the-word";
      const firstGuid = `${name}-first-pool-guid`;
      const rig = await openHoldRig({
        name,
        firstGuid,
        firstHostId: POOL_HOST_ID,
        seedParagraphs: [SEED],
      });
      const word = typeAtEnd(0, " vda");
      rig.edit(word);
      await rig.flush();
      await waitFor(() => expect(rig.computer.lane.updates).toHaveLength(1));
      rig.dropLane(rig.computer);

      // A copy the window may take as it does today: the receipt covers what
      // the first pool had confirmed, which is the seed, and has no word.
      const computer = await rig.openHost(COMPUTER_HOST_ID, `${name}-b-epoch`);
      const computerDoc = rig.own(copyOf(rig.seed, rig.clientIds.computer));
      await rig.serve(computer, {
        docGuid: `${name}-b-guid`,
        doc: computerDoc,
        receipt: receiptOf(firstGuid, rig.seed),
        answers: false,
      });
      await waitFor(() => expect(computer.lane.updates).toHaveLength(1));
      rig.dropLane(computer);

      const journal = rig.own(copyOf(rig.seed, rig.clientIds.computer + 1));
      word(fragmentOf(rig, journal));
      const second = await rig.openHost(POOL_HOST_ID, `${name}-second-epoch`);
      const secondDoc = rig.own(copyOf(rig.seed, rig.clientIds.pool + 7));
      await rig.serve(second, {
        docGuid: `${name}-second-guid`,
        doc: secondDoc,
        receipt: null,
        position: 74,
      });
      expect({
        sent: second.addedTexts,
        held: rig.held() !== null,
        unsynced: rig.unsynced(),
      }).toEqual({ sent: [], held: true, unsynced: true });

      rig.dropLane(second);
      const back = await rig.openHost(COMPUTER_HOST_ID, `${name}-back-epoch`);
      const returned = rig.own(
        joinDocs(rig.clientIds.returned, journal, secondDoc),
      );
      const take = await rig.serve(back, {
        docGuid: `${name}-back-guid`,
        doc: returned,
        receipt: null,
        position: 74,
      });
      await take();
      await waitFor(() => expect(rig.unsynced()).toBe(false));
      const shown = rig.shown();
      assertTestFixture(shown, "expected the window to show the document");
      expect(timesIn(shown, "vda")).toBe(1);
      expect(bodyOf(rig, returned)).toEqual(shown);
      expect(rig.held()).toBeNull();
    });

    it("the second pool serves the document under the id the computer served it under, from an older copy without the change and no receipt: it gets nothing and the window holds", async () => {
      const name = "two-lost-same-document-id";
      const moved = await twoServersLost(name, wordChange, false, {
        ...SECOND_POOL,
        sameDocumentAsComputer: true,
        withoutTheChange: true,
      });
      const { rig, second } = moved;
      expect({
        sent: second.addedTexts,
        held: rig.held() !== null,
        unsynced: rig.unsynced(),
      }).toEqual({ sent: [], held: true, unsynced: true });
    });

    it.each([
      { read: "rejects", what: "is rejected" },
      { read: "empty", what: "comes back empty" },
    ] as const)(
      "the read of what the first session had confirmed $what: the second pool gets nothing while the computer's answer is open, and when the read works again and a computer serves its copy each change is there once",
      async ({ read }) => {
        const name = `two-lost-read-${read}`;
        const moved = await twoServersLost(name, wordChange, false, {
          ...SECOND_POOL,
          firstSessionRead: read,
        });
        const { rig, second } = moved;
        expect({
          sent: second.addedTexts,
          held: rig.held() !== null,
          unsynced: rig.unsynced(),
        }).toEqual({ sent: [], held: true, unsynced: true });

        rig.readFirstSession("works");
        rig.dropLane(second);
        const back = await rig.openHost(COMPUTER_HOST_ID, `${name}-back-epoch`);
        const returned = rig.own(
          joinDocs(rig.clientIds.returned, moved.journal, moved.secondDoc),
        );
        const take = await rig.serve(back, {
          docGuid: `${name}-back-guid`,
          doc: returned,
          receipt: null,
          position: 74,
        });
        await take();
        await waitFor(() => expect(rig.unsynced()).toBe(false));
        const shown = rig.shown();
        assertTestFixture(shown, "expected the window to show the document");
        expect(timesIn(shown, "vn2b")).toBe(1);
        expect(timesIn(shown, "vn2c")).toBe(1);
        expect(bodyOf(rig, returned)).toEqual(shown);
        expect(second.addedTexts).toEqual([]);
        expect(rig.held()).toBeNull();
      },
    );

    it("a rebuild: the computer took the write and did not answer, its document is unavailable and is served again from a state without the change, and the person types one more word: each word is there once and the window reads synced", async () => {
      const name = "two-lost-rebuild";
      const { rig, base, computer } = await placedOnComputer(
        name,
        wordChange,
        false,
      );
      await rig.unavailable(computer);
      const rebuilt = rig.own(copyOf(base, rig.clientIds.computer + 3));
      const take = await rig.serve(computer, {
        docGuid: `${name}-computer-guid`,
        doc: rebuilt,
        receipt: null,
        position: 72,
      });
      rig.edit(typeAtEnd(0, " vn2d"));
      await take();
      await waitFor(() => expect(rig.unsynced()).toBe(false));
      const shown = rig.shown();
      assertTestFixture(shown, "expected the window to show the document");
      for (const word of ["vn2b", "vn2c", "vn2d"])
        expect(timesIn(shown, word)).toBe(1);
      expect(bodyOf(rig, rebuilt)).toEqual(shown);
      expect(rig.held()).toBeNull();
    });
  });

  it("the computer had answered: there is no wait, the window moves to the second pool and reads synced", async () => {
    const [first] = STORIES;
    assertTestFixture(first, "expected the first story");
    const name = "two-lost-answered";
    const moved = await twoServersLost(name, first, true, SECOND_POOL);
    const { rig, second } = moved;
    await rig.flush();
    expect({
      sent: second.addedTexts,
      shownBy: rig.shownBy(),
      held: rig.held(),
      unsynced: rig.unsynced(),
    }).toEqual({
      sent: [],
      shownBy: POOL_HOST_ID,
      held: null,
      unsynced: false,
    });
    const shown = rig.shown();
    assertTestFixture(shown, "expected the window to show the document");
    expect(timesIn(shown, "vn2b")).toBe(1);
    expect(timesIn(shown, "new")).toBe(1);
    expect(bodyOf(rig, moved.secondDoc)).toEqual(shown);
  });
});
