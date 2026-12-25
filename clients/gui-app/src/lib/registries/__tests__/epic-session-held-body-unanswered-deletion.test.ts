/**
 * Separate-history deletion rows when either another computer takes over or
 * the same computer returns after a restart with a new document, and the new
 * session has no `record` for the old document (`sessionRecords` answers `none`).
 *
 * Each row verifies that the two computers' initial copies share zero Yjs
 * client IDs (strictly separate edit histories), checks that no deleted text
 * comes back, and verifies both after the move and after closing and reopening
 * the document tile.
 */
import { act, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it } from "vitest";
import * as Y from "yjs";
import {
  edits,
  openReleaseRig,
  prepareHeldBodyReleaseWorld,
  type BodyEdit,
  type ReleaseRig,
} from "@/lib/registries/test-support/epic-session-held-body-release-rig";

let reset: (() => void) | null = null;
beforeEach(() => {
  reset = prepareHeldBodyReleaseWorld();
});
afterEach(() => {
  reset?.();
  reset = null;
});

/** A server that supports session records and answers `none` for the first computer's doc. */
const NO_RECORD_OF_HERS: ReadonlyMap<string, Y.Snapshot> = new Map([
  ["a-document-nobody-typed-in", Y.emptySnapshot],
]);

function textAt(fragment: Y.XmlFragment, paragraphIndex: number): Y.XmlText {
  const paragraph = fragment.get(paragraphIndex);
  if (!(paragraph instanceof Y.XmlElement))
    throw new Error(`no paragraph ${String(paragraphIndex)}`);
  const text = paragraph.get(0);
  if (!(text instanceof Y.XmlText))
    throw new Error(`no text in paragraph ${String(paragraphIndex)}`);
  return text;
}

const deleteLastCharOf =
  (paragraphIndex: number, word: string): BodyEdit =>
  (fragment) => {
    const text = textAt(fragment, paragraphIndex);
    const content = text.toJSON();
    if (typeof content !== "string") throw new Error("expected string text");
    const at = content.indexOf(word);
    if (at < 0) throw new Error(`expected "${word}" in "${content}"`);
    text.delete(at + word.length - 1, 1);
  };

const insertAfter =
  (paragraphIndex: number, anchor: string, typed: string): BodyEdit =>
  (fragment) => {
    const text = textAt(fragment, paragraphIndex);
    const content = text.toJSON();
    if (typeof content !== "string") throw new Error("expected string text");
    const at = content.indexOf(anchor);
    if (at < 0) throw new Error(`expected "${anchor}" in "${content}"`);
    text.insert(at + anchor.length, typed);
  };

function clientIdsOfUpdate(update: Uint8Array): number[] {
  return [...Y.decodeStateVector(Y.encodeStateVectorFromUpdate(update)).keys()];
}

function countPresent(
  paragraphs: readonly string[] | null,
  deletedTokens: readonly string[],
): number {
  const joined = (paragraphs ?? []).join("\n");
  return deletedTokens.filter((token) => joined.includes(token)).length;
}

function readState(rig: ReleaseRig, deletedTokens: readonly string[]) {
  const { shown, held, unsynced, retained, carrySources, computerWrites } =
    rig.snapshot();
  const otherComputer = rig.computerSaved();
  return {
    shown,
    otherComputer,
    cameBackOnPage: countPresent(shown, deletedTokens),
    cameBackOnServer: countPresent(otherComputer, deletedTokens),
    unsynced,
    held,
    handlesKept: retained,
    carrySources,
    writesToTheOtherComputer: computerWrites,
  };
}

function quiet(rig: ReleaseRig): boolean {
  const { unsynced, held, retained } = rig.snapshot();
  return !unsynced && held === null && retained === 0;
}

interface RowCase {
  readonly id: string;
  readonly title: string;
  readonly initial: readonly string[];
  readonly actions: readonly BodyEdit[];
  readonly served: readonly string[];
  readonly expected: readonly string[];
  readonly deletedTokens: readonly string[];
  readonly expectedMinWrites: number;
  readonly expectedMaxWrites?: number;
}

const CASES: readonly RowCase[] = [
  {
    id: "1-two-backspaces",
    title: "1. two Backspaces in one word",
    initial: ["alpha zwei one"],
    actions: [deleteLastCharOf(0, "zwei"), deleteLastCharOf(0, "zwe")],
    served: ["alpha zwei one"],
    expected: ["alpha zw one"],
    deletedTokens: ["zwei", "zwe"],
    expectedMinWrites: 1,
  },
  {
    id: "2-whole-block-deleted",
    title: "2. a whole block deleted",
    initial: ["alpha one", "remove me", "omega three"],
    actions: [edits.removeParagraph(1)],
    served: ["alpha one", "remove me", "omega three"],
    expected: ["alpha one", "omega three"],
    deletedTokens: ["remove me"],
    expectedMinWrites: 1,
  },
  {
    id: "3a-typed-and-deleted-replace",
    title: "3a. typed and deleted in one block (replace in one edit)",
    initial: ["alpha zwei one"],
    actions: [edits.replace(0, "zwei", "drei")],
    served: ["alpha zwei one"],
    expected: ["alpha drei one"],
    deletedTokens: ["zwei"],
    expectedMinWrites: 1,
  },
  {
    id: "3b-typed-and-deleted-backspaces-then-letter",
    title: "3b. typed and deleted in one block (two Backspaces then a letter)",
    initial: ["alpha zwei one"],
    actions: [
      deleteLastCharOf(0, "zwei"),
      deleteLastCharOf(0, "zwe"),
      insertAfter(0, "zw", "x"),
    ],
    served: ["alpha zwei one"],
    expected: ["alpha zwx one"],
    deletedTokens: ["zwei", "zwe"],
    expectedMinWrites: 1,
  },
  {
    id: "4-deletion-already-arrived",
    title:
      "4. the deletion that had already arrived (applied once, nothing else goes)",
    initial: ["alpha zwei one"],
    actions: [deleteLastCharOf(0, "zwei"), deleteLastCharOf(0, "zwe")],
    served: ["alpha zw one"],
    expected: ["alpha zw one"],
    deletedTokens: ["zwei", "zwe"],
    expectedMinWrites: 0,
    expectedMaxWrites: 0,
  },
  {
    id: "4b-first-backspace-already-arrived",
    title:
      "4b. two Backspaces where only the first had already arrived (only the second applies)",
    initial: ["alpha zwei one"],
    actions: [deleteLastCharOf(0, "zwei"), deleteLastCharOf(0, "zwe")],
    served: ["alpha zwe one"],
    expected: ["alpha zw one"],
    deletedTokens: ["zwei", "zwe"],
    expectedMinWrites: 1,
  },
  {
    id: "4c-backspace-arrived-letter-did-not",
    title:
      "4c. Backspace then a typed letter where only the Backspace had already arrived",
    initial: ["alpha zwei one"],
    actions: [deleteLastCharOf(0, "zwei"), insertAfter(0, "zwe", "x")],
    served: ["alpha zwe one"],
    expected: ["alpha zwex one"],
    deletedTokens: ["zwei"],
    expectedMinWrites: 1,
  },
  {
    id: "5-colleague-other-block",
    title: "5. a colleague's change in another block",
    initial: ["alpha zwei one", "second line"],
    actions: [deleteLastCharOf(0, "zwei"), deleteLastCharOf(0, "zwe")],
    served: ["alpha zwei one", "second line colleague"],
    expected: ["alpha zw one", "second line colleague"],
    deletedTokens: ["zwei", "zwe"],
    expectedMinWrites: 1,
  },
  {
    // Accepted cost: the deletion arrived, then a colleague typed the exact
    // same letters back so the block matches the base again under a non-record
    // answer; the deletion applies again.
    id: "6-accepted-cost",
    title:
      "6. accepted cost: colleague typed the deleted letters back under non-record",
    initial: ["alpha zwei one"],
    actions: [deleteLastCharOf(0, "zwei"), deleteLastCharOf(0, "zwe")],
    served: ["alpha zwei one"],
    expected: ["alpha zw one"],
    deletedTokens: ["zwei", "zwe"],
    expectedMinWrites: 1,
  },
  {
    id: "7-colleague-same-block",
    title:
      "7. a colleague's change in the same block stays intact and writes nothing",
    initial: ["alpha zwei one"],
    actions: [deleteLastCharOf(0, "zwei"), deleteLastCharOf(0, "zwe")],
    served: ["alpha zwei one colleague"],
    expected: ["alpha zwei one colleague"],
    deletedTokens: [],
    expectedMinWrites: 0,
    expectedMaxWrites: 0,
  },
];

const PATHS = [
  {
    pathId: "other-computer",
    pathLabel: "another computer takes over",
    serveNext: async (rig: ReleaseRig, served: readonly string[]) => {
      await rig.otherComputerSeeds({ paragraphs: served, position: 72 });
    },
  },
  {
    pathId: "same-computer-restart",
    pathLabel: "same computer returns after restart with a new document",
    serveNext: async (rig: ReleaseRig, served: readonly string[]) => {
      await rig.restartComputer({ paragraphs: served, position: 72 });
    },
  },
] as const;

it.each(PATHS.flatMap((path) => CASES.map((row) => ({ ...path, ...row }))))(
  "$pathLabel — $title",
  async ({
    pathId,
    id,
    initial,
    actions,
    served,
    expected,
    deletedTokens,
    expectedMinWrites,
    expectedMaxWrites,
    serveNext,
  }) => {
    const answers: (() => void)[] = [];
    const rig = await openReleaseRig({
      name: `unanswered-del-${pathId}-${id}`,
      paragraphs: initial,
      minors: { pool: 7, computer: 7 },
      staysOnComputer: true,
      sessionRecords: NO_RECORD_OF_HERS,
      deliverSessionRecords: (deliver) => answers.push(deliver),
    });

    const firstClientIds = new Set<number>();
    rig.typeWithoutSending((fragment) => {
      if (fragment.doc === null) throw new Error("expected mounted doc");
      for (const clientId of Y.decodeStateVector(
        Y.encodeStateVector(fragment.doc),
      ).keys())
        firstClientIds.add(clientId);
    });

    for (const action of actions) {
      rig.typeWithoutSending(action);
      await rig.send();
    }

    rig.sameComputerAway();
    await serveNext(rig, served);
    const secondClientIds = clientIdsOfUpdate(rig.computerSavedUpdate());
    const sharedClientIds = secondClientIds.filter((client) =>
      firstClientIds.has(client),
    );

    const answerAndDrive = async (): Promise<void> => {
      await act(async () => {
        for (const deliver of answers.splice(0)) deliver();
        await Promise.resolve();
      });
      await rig.drive();
    };
    const settle = async (): Promise<void> => {
      await waitFor(
        async () => {
          await answerAndDrive();
          expect(quiet(rig)).toBe(true);
        },
        { timeout: 8_000 },
      );
      for (let round = 0; round < 5; round += 1) await answerAndDrive();
    };

    await settle();
    const afterTheMove = readState(rig, deletedTokens);

    rig.closeTile();
    await rig.openTile();
    await settle();
    const afterClosingAndOpening = readState(rig, deletedTokens);

    expect(sharedClientIds, "separate Yjs histories").toEqual([]);
    expect(afterTheMove.shown, "page after the move").toEqual(expected);
    expect(afterTheMove.otherComputer, "other computer after the move").toEqual(
      expected,
    );
    expect(
      afterTheMove.cameBackOnPage,
      "deleted words that came back on page",
    ).toBe(0);
    expect(
      afterTheMove.cameBackOnServer,
      "deleted words that came back on server",
    ).toBe(0);
    expect(afterTheMove.unsynced, "unsynced after the move").toBe(false);
    expect(afterTheMove.held, "held after the move").toBeNull();
    expect(afterTheMove.handlesKept, "handles kept after the move").toBe(0);
    expect(
      afterTheMove.writesToTheOtherComputer,
      "writes to other computer",
    ).toBeGreaterThanOrEqual(expectedMinWrites);
    if (expectedMaxWrites !== undefined) {
      expect(
        afterTheMove.writesToTheOtherComputer,
        "max writes to other computer",
      ).toBeLessThanOrEqual(expectedMaxWrites);
    }
    expect(
      afterClosingAndOpening.shown,
      "page after closing and opening",
    ).toEqual(expected);
    expect(
      afterClosingAndOpening.otherComputer,
      "other computer after closing and opening",
    ).toEqual(expected);
    expect(
      afterClosingAndOpening.unsynced,
      "unsynced after closing and opening",
    ).toBe(false);
    expect(
      afterClosingAndOpening.handlesKept,
      "handles kept after closing and opening",
    ).toBe(0);
  },
  40_000,
);
