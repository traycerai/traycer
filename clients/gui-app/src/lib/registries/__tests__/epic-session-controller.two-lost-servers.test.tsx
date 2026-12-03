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
      "published words vn2b vn2c other",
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

let nextClientBase = 11000;

interface Moved {
  readonly rig: HoldRig;
  readonly name: string;
  readonly computer: HoldHost;
  readonly second: HoldHost;
  /** The computer's own copy: the confirmed word, and the person's change if it took it. */
  readonly journal: Y.Doc;
  readonly secondDoc: Y.Doc;
  /** The document the lost computer served: the confirmed word, and nothing of the second change. */
  readonly base: Y.Doc;
  readonly computerGuid: string;
}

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
): Promise<Moved> {
  nextClientBase += 10;
  const guid = `${name}-first-pool-guid`;
  const rig = await openHoldRig({
    name,
    firstGuid: guid,
    firstHostId: POOL_HOST_ID,
    clientBase: nextClientBase,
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
  rig.dropLane(computer);

  // What the computer wrote to its disk: the change under its own ids.
  const journal = rig.own(copyOf(base, rig.clientIds.computer + 1));
  story.edit(fragmentOf(rig, journal));
  const second = await rig.openHost(POOL_HOST_ID, `${name}-second-pool-epoch`);
  const secondDoc = rig.own(
    copyOf(
      computerAnswers ? computerDoc : story.taken ? journal : base,
      rig.clientIds.pool + 7,
    ),
  );
  story.other?.(fragmentOf(rig, secondDoc));
  await rig.serve(second, {
    docGuid: `${name}-second-pool-guid`,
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
    base,
    computerGuid: `${name}-computer-guid`,
  };
}

describe("two servers lost, one after the other", () => {
  const suite: HoldSuiteState = { previousWorkerFactory: null };
  beforeEach(() => resetHoldSuite(suite));
  afterEach(() => cleanupHoldSuite(suite));

  it.each(STORIES)(
    "$label: the second pool gets nothing and the window holds; when a computer serves its copy each change is there once and the window reads synced",
    async (story) => {
      const name = `two-lost-${story.label.replaceAll(/[^a-z]+/gu, "-")}`;
      const moved = await twoServersLost(name, story, false);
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
        const moved = await twoServersLost(name, story, false);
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
    const [first] = STORIES;
    assertTestFixture(first, "expected the first story");
    it.each([
      {
        where: "a word after the change",
        typed: typeAtEnd(1, " vn2d"),
      },
      {
        where: "a word in another paragraph",
        typed: typeAtEnd(0, " vn2d"),
      },
    ])(
      "$where: the second pool gets nothing of it, and when the computer is back everything is there once and the window reads synced",
      async ({ where, typed }) => {
        const name = `two-lost-typed-on-${where.replaceAll(/[^a-z]+/gu, "-")}`;
        const moved = await twoServersLost(name, first, false);
        const { rig, second } = moved;
        rig.edit(typed);
        await rig.flush();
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
        for (const word of ["vn2b", "new", "other", "vn2d"])
          expect(timesIn(shown, word)).toBe(1);
        expect(bodyOf(rig, returned)).toEqual(shown);
        expect(second.addedTexts).toEqual([]);
        expect(rig.held()).toBeNull();
      },
    );
  });

  describe("the second computer is not the one that was lost, and says synced", () => {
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
        const moved = await twoServersLost(name, story, false);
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
          bodySync: "synced",
        });
        await take();
        await waitFor(() => expect(rig.unsynced()).toBe(false));
        const shown = rig.shown();
        assertTestFixture(shown, "expected the window to show the document");
        expect(timesIn(shown, "vn2b")).toBe(1);
        for (const word of story.once) expect(timesIn(shown, word)).toBe(1);
        expect(bodyOf(rig, copy)).toEqual(shown);
        expect(rig.held()).toBeNull();
      },
    );
  });

  it("the computer had answered: there is no wait, the window moves to the second pool and reads synced", async () => {
    const [first] = STORIES;
    assertTestFixture(first, "expected the first story");
    const name = "two-lost-answered";
    const moved = await twoServersLost(name, first, true);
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
