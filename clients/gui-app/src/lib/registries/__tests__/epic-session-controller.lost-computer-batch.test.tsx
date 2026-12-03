/**
 * A batch in flight to a computer that is lost stays with that
 * computer. The window does not send it to the pool, and what is typed after
 * it stays in the window. When the computer is back, the receipt in its copy
 * ends the hold, and each word is in the document once.
 *
 * The registry, controller, stores and workers are the app's. Only the
 * servers' frames are scripted (`lost-computer-batch-rig`).
 */
import type { ReactNode } from "react";
import { renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import * as Y from "yjs";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";
import { EpicSessionContext } from "@/lib/registries/epic-session-registry";
import { useEpicSyncPillState } from "@/lib/epic-selectors";
import {
  appendParagraph,
  assertTestFixture,
  cleanupHoldSuite,
  COMPUTER_HOST_ID,
  copyOf,
  firstParagraphText,
  joinDocs,
  openHoldRig,
  paragraphTexts,
  paragraphTextAt,
  POOL_HOST_ID,
  receiptOf,
  resetHoldSuite,
  SEED_TEXT,
  type BodySyncState,
  type HoldHost,
  type HoldRig,
  type HoldSuiteState,
} from "@/lib/registries/test-support/lost-computer-batch-rig";
import type { ArtifactSeedCoverage } from "@traycer/protocol/host/epic/artifact-subscribe";
import { artifactBodyFragmentName } from "@traycer/protocol/persistence/epic/artifacts";

type Edit = (fragment: Y.XmlFragment) => void;

interface Shape {
  readonly label: string;
  /** What the person typed while the computer served: the batch in flight. */
  readonly first: Edit;
  /** What the person did after the move, if anything. */
  readonly then: Edit | null;
}

const atEnd =
  (word: string): Edit =>
  (fragment) => {
    const text = firstParagraphText(fragment);
    text.insert(text.length, word);
  };
const SHAPES: readonly Shape[] = [
  { label: "the word, nothing after", first: atEnd(" vda"), then: null },
  { label: "another word after it", first: atEnd(" vda"), then: atEnd(" vdb") },
  { label: "the word continued", first: atEnd(" vda"), then: atEnd("b") },
  {
    label: "the word corrected",
    first: atEnd(" vda"),
    then: (fragment) => {
      const text = firstParagraphText(fragment);
      text.delete(text.length - 1, 1);
      text.insert(text.length, "x");
    },
  },
  {
    label: "the word deleted",
    first: atEnd(" vda"),
    then: (fragment) => {
      const text = firstParagraphText(fragment);
      text.delete(text.length - " vda".length, " vda".length);
    },
  },
  {
    label: "a new paragraph, nothing after",
    first: (fragment) => appendParagraph(fragment, "vda"),
    then: null,
  },
];

const THREE_PARAGRAPHS = [
  "published words",
  "second paragraph",
  "third paragraph",
] as const;

const inParagraph =
  (index: number, change: (text: Y.XmlText) => void): Edit =>
  (fragment) =>
    change(paragraphTextAt(fragment, index));

const TYPED_ON: Edit = inParagraph(0, (text) =>
  text.insert(text.length, " vdb"),
);

/** The kinds of batch, each with a write by another person in a paragraph away from it. */
const BATCH_KINDS: readonly {
  readonly label: string;
  readonly first: Edit;
  /** What the person types on after the batch: in the new paragraph itself, for a new paragraph. */
  readonly typedOn: Edit;
  readonly elsewhere: Edit;
}[] = [
  {
    label: "an insertion",
    first: inParagraph(0, (text) => text.insert(text.length, " vda")),
    typedOn: TYPED_ON,
    elsewhere: inParagraph(2, (text) => text.insert(text.length, " other")),
  },
  {
    label: "a correction",
    first: inParagraph(0, (text) => {
      text.delete(text.length - 1, 1);
      text.insert(text.length, "z");
    }),
    typedOn: TYPED_ON,
    elsewhere: inParagraph(2, (text) => text.insert(text.length, " other")),
  },
  {
    label: "a deletion",
    first: inParagraph(0, (text) => text.delete(text.length - 6, 6)),
    typedOn: TYPED_ON,
    elsewhere: inParagraph(2, (text) => text.insert(text.length, " other")),
  },
  {
    label: "a new paragraph",
    first: (fragment) => appendParagraph(fragment, "vda"),
    typedOn: inParagraph(3, (text) => text.insert(text.length, " vdb")),
    elsewhere: inParagraph(0, (text) => text.insert(text.length, " other")),
  },
];

/** What the person typed, as a document that never had a server. */
function typedTexts(rig: HoldRig, shape: Shape, other: Edit | null): string[] {
  return typedTextsAfter(rig, null, shape, other);
}

/** The same, when a word the computer confirmed came before the batch. */
function typedTextsAfter(
  rig: HoldRig,
  confirmed: Edit | null,
  shape: Shape,
  other: Edit | null,
): string[] {
  const doc = copyOf(rig.seed, rig.clientIds.computer + 90);
  try {
    const fragment = doc.getXmlFragment(
      artifactBodyFragmentName(rig.artifactId),
    );
    confirmed?.(fragment);
    other?.(fragment);
    shape.first(fragment);
    shape.then?.(fragment);
    return paragraphTexts(fragment);
  } finally {
    doc.destroy();
  }
}

/** The copy the computer's journal holds: the seed plus its own insertion of the batch. */
function computerJournal(
  rig: HoldRig,
  confirmed: Edit | null,
  shape: Shape,
  tookBatch: boolean,
): Y.Doc {
  const journal = rig.own(copyOf(rig.seed, rig.clientIds.computer));
  confirmed?.(journal.getXmlFragment(artifactBodyFragmentName(rig.artifactId)));
  if (tookBatch) {
    shape.first(
      journal.getXmlFragment(artifactBodyFragmentName(rig.artifactId)),
    );
  }
  return journal;
}

interface Scenario {
  readonly name: string;
  readonly shape: Shape;
  /** The computer took the batch and wrote it to its disk before it was lost. */
  readonly tookBatch: boolean;
  /** The pool's seed holds the computer's save of the batch (path E). */
  readonly poolHasBatch: boolean;
  /** The paragraphs the document starts with, when a case needs more than one. */
  readonly seedParagraphs?: readonly string[];
  /** Another person's write, already in the pool's revision of the room. */
  readonly other?: Edit;
  /** The receipt on the copy the new server serves. */
  readonly serverReceipt?:
    | "covers the batch"
    | "older: does not cover it"
    | "an earlier editor's";
  /** What the server says of its copy against the cloud (a document in its room); nothing on the chain. */
  readonly serverSays?: BodySyncState;
  /** The same, for the lost computer's own copy when it returns. */
  readonly returnSays?: BodySyncState;
  /** The computer's own copy lacks the confirmed word. */
  readonly confirmedLost?: boolean;
  /** Nothing was in flight: only the confirmed word is owed to the computer. */
  readonly noBatch?: boolean;
  /** What follows the batch is typed before the new server's copy arrives. */
  readonly typeBeforeCopy?: boolean;
  /** The server the window moves to; the pool unless a case names another computer. */
  readonly movesTo?: string;
  /** A word the computer confirmed before the batch was sent. */
  readonly confirmed?: Edit;
  /** The position on the chain the computer stated when it confirmed that word. */
  readonly confirmedAt?: number;
  /** The position on the chain the new server's copy states. */
  readonly serverPosition?: number;
  /** The new server serves its first copy without taking edits to it. */
  readonly serverReadOnly?: boolean;
  /** The new server takes nothing of what the window sends it, and answers nothing, until another copy is served. */
  readonly serverAnswers?: boolean;
}


/** The window on the computer, the batch in flight and unanswered, the computer lost, the pool serving. */
interface LeftOwing {
  readonly rig: HoldRig;
  readonly pool: HoldHost;
  /** Takes what the window has sent the server since, and answers it. */
  readonly takeServer: () => Promise<void>;
  readonly poolDoc: Y.Doc;
  readonly poolAtSeed: string[];
  /** The computer's own copy: the seed plus its insertion of the batch, if it took it. */
  readonly journal: Y.Doc;
  /** The computer's old document as the window's batch left it. */
  readonly sentDoc: Y.Doc;
  readonly seedOnly: Y.Doc;
  readonly firstGuid: string;
}

function serverReceiptFor(
  scenario: Scenario,
  firstGuid: string,
  sentDoc: Y.Doc,
  seedOnly: Y.Doc,
): ArtifactSeedCoverage | null {
  switch (scenario.serverReceipt) {
    case undefined:
      return null;
    case "covers the batch":
      return receiptOf(firstGuid, sentDoc);
    case "older: does not cover it":
      return receiptOf(firstGuid, seedOnly);
    case "an earlier editor's":
      return receiptOf(`${scenario.name}-earlier-editor-guid`, seedOnly);
  }
}

/** The window types a word, the computer takes it and answers; `sentDoc` ends up holding it. */
async function confirmWord(
  rig: HoldRig,
  confirmed: Edit | undefined,
  answer: {
    readonly firstGuid: string;
    readonly sentDoc: Y.Doc;
    readonly position: number | undefined;
  },
): Promise<void> {
  const { firstGuid, sentDoc, position } = answer;
  if (confirmed === undefined) return;
  rig.edit(confirmed);
  await rig.flush();
  await waitFor(() => expect(rig.computer.lane.updates).toHaveLength(1));
  for (const { update } of rig.computer.lane.updates)
    Y.applyUpdate(sentDoc, update);
  if (position === undefined)
    await rig.acknowledge(rig.computer, firstGuid, sentDoc);
  else await rig.acknowledgeAt(rig.computer, firstGuid, sentDoc, position);
}

async function leaveComputerOwingBatch(scenario: Scenario): Promise<LeftOwing> {
  const { shape } = scenario;
  const firstGuid = `${scenario.name}-computer-guid`;
  const rig = await openHoldRig({
    name: scenario.name,
    firstGuid,
    ...(scenario.seedParagraphs === undefined
      ? {}
      : { seedParagraphs: scenario.seedParagraphs }),
  });
  const sentDoc = rig.own(copyOf(rig.seed, rig.clientIds.computer + 91));
  await confirmWord(rig, scenario.confirmed, {
    firstGuid,
    sentDoc,
    position: scenario.confirmedAt,
  });
  const confirmedCount = scenario.confirmed === undefined ? 0 : 1;
  if (scenario.noBatch !== true) {
    rig.edit(shape.first);
    await rig.flush();
    await waitFor(() =>
      expect(rig.computer.lane.updates).toHaveLength(confirmedCount + 1),
    );
    expect(rig.unsynced()).toBe(true);
  }

  // What the window sent the computer, as the computer's old document holds it.
  for (const { update } of rig.computer.lane.updates.slice(confirmedCount))
    Y.applyUpdate(sentDoc, update);
  const journal = computerJournal(
    rig,
    scenario.confirmedLost === true ? null : (scenario.confirmed ?? null),
    shape,
    scenario.tookBatch,
  );
  const seedOnly = rig.own(copyOf(rig.seed, rig.clientIds.computer + 92));

  rig.dropLane(rig.computer);
  const pool = await rig.openHost(
    scenario.movesTo ?? POOL_HOST_ID,
    `${scenario.name}-pool-epoch`,
  );
  const poolDoc = rig.own(
    scenario.poolHasBatch
      ? joinDocs(rig.clientIds.pool, journal)
      : copyOf(rig.seed, rig.clientIds.pool),
  );
  scenario.other?.(
    poolDoc.getXmlFragment(artifactBodyFragmentName(rig.artifactId)),
  );
  const poolAtSeed = paragraphTexts(
    poolDoc.getXmlFragment(artifactBodyFragmentName(rig.artifactId)),
  );
  if (shape.then !== null && scenario.typeBeforeCopy === true) {
    rig.edit(shape.then);
  }
  const serverReceipt = serverReceiptFor(
    scenario,
    firstGuid,
    sentDoc,
    seedOnly,
  );
  const takePool = await rig.serve(pool, {
    docGuid: `${scenario.name}-pool-guid`,
    doc: poolDoc,
    receipt: serverReceipt,
    ...(scenario.serverPosition === undefined
      ? {}
      : { position: scenario.serverPosition }),
    ...(scenario.serverReadOnly === true ? { readOnly: true } : {}),
    ...(scenario.serverAnswers === false ? { answers: false } : {}),
    ...(scenario.serverSays === undefined
      ? {}
      : { bodySync: scenario.serverSays }),
  });
  if (shape.then !== null && scenario.typeBeforeCopy !== true) {
    rig.edit(shape.then);
  }
  await takePool();
  return {
    rig,
    pool,
    takeServer: takePool,
    poolDoc,
    poolAtSeed,
    journal,
    sentDoc,
    seedOnly,
    firstGuid,
  };
}

type OwingBatch = LeftOwing;

const bodyOf = (rig: HoldRig, doc: Y.Doc) =>
  paragraphTexts(doc.getXmlFragment(artifactBodyFragmentName(rig.artifactId)));

/** What the window and the pool show while the computer is away. */
function whileAway(owing: OwingBatch) {
  const { rig, pool, poolDoc } = owing;
  return {
    sentToPool: pool.addedTexts,
    atPool: bodyOf(rig, poolDoc),
    shownBy: rig.shownBy(),
    held: rig.held(),
    shown: rig.shown(),
    unsynced: rig.unsynced(),
  };
}

type Return =
  /** The computer's copy names the old document and covers the batch. */
  | "receipt covers"
  /** It names the old document and does not cover the batch: the computer never took it. */
  | "receipt does not cover"
  /** The same document is served again, with the window's own ids in it. */
  | "same document"
  /** The same document, as a real computer writes it: the batch under the computer's own ids. */
  | "same document, its own ids"
  /** No receipt: a copy of a room, or a computer that sends none. */
  | "no receipt"
  /** On the chain: the copy carries the receipt of an earlier editor, not of the lost computer's document. */
  | "an earlier editor's receipt"
  /** On the chain: the copy states its position, and carries no receipt. */
  | "a position";

function receiptFor(
  how: Return,
  name: string,
  firstGuid: string,
  coveredBy: Y.Doc,
): ArtifactSeedCoverage | null {
  if (
    how === "same document" ||
    how === "same document, its own ids" ||
    how === "no receipt" ||
    how === "a position"
  ) {
    return null;
  }
  if (how === "an earlier editor's receipt") {
    return receiptOf(`${name}-earlier-editor-guid`, coveredBy);
  }
  return receiptOf(firstGuid, coveredBy);
}

async function computerReturns(
  scenario: Scenario,
  owing: OwingBatch,
  how: Return,
): Promise<{ readonly computer: HoldHost; readonly document: Y.Doc }> {
  const { rig, pool, poolDoc, journal, sentDoc, seedOnly, firstGuid } = owing;
  rig.dropLane(pool);
  const computer = await rig.openHost(
    COMPUTER_HOST_ID,
    `${scenario.name}-return-epoch`,
  );
  // What the computer would really have: its own journal joined with the
  // revision the pool saved. The window never sent the pool anything, so that
  // revision is the pool's seed.
  const hasBatch = scenario.tookBatch;
  const kept = journal;
  const keptWhenSameDocument = hasBatch ? sentDoc : seedOnly;
  const document = rig.own(
    joinDocs(
      rig.clientIds.returned,
      how === "same document" ? keptWhenSameDocument : kept,
      poolDoc,
    ),
  );
  const coveredBy = how === "receipt covers" ? sentDoc : seedOnly;
  const served = {
    docGuid:
      how === "same document" || how === "same document, its own ids"
        ? firstGuid
        : `${scenario.name}-return-guid`,
    doc: document,
    receipt: receiptFor(how, scenario.name, firstGuid, coveredBy),
    ...(how === "a position" ? { position: 71 } : {}),
    ...(scenario.returnSays === undefined
      ? {}
      : { bodySync: scenario.returnSays }),
  };
  const takeComputer = await rig.serve(computer, served);
  await waitFor(() => expect(rig.unsynced()).toBe(false));
  await takeComputer();
  return { computer, document };
}

/** How many times `word` is a word of the document, across its paragraphs. */
function timesIn(texts: readonly string[], word: string): number {
  return texts
    .join(" ")
    .split(/\s+/u)
    .filter((candidate) => candidate === word).length;
}

function wrapperFor(handle: OpenEpicStoreHandle) {
  return ({ children }: { readonly children: ReactNode }) => (
    <EpicSessionContext.Provider value={handle}>
      {children}
    </EpicSessionContext.Provider>
  );
}

describe("a batch in flight to a lost computer stays with it", () => {
  const suite: HoldSuiteState = { previousWorkerFactory: null };
  beforeEach(() => resetHoldSuite(suite));
  afterEach(() => cleanupHoldSuite(suite));

  describe("D: the computer wrote the batch to its disk and died, and the pool's copy does not have it", () => {
    it.each(SHAPES)(
      "$label: nothing reaches the pool, and each word is once when the computer returns with a receipt that covers it",
      async (shape) => {
        const scenario: Scenario = {
          name: `hold-d-${shape.label.replaceAll(" ", "-")}`,
          shape,
          tookBatch: true,
          poolHasBatch: false,
        };
        const owing = await leaveComputerOwingBatch(scenario);
        const typed = typedTexts(owing.rig, shape, null);

        expect(whileAway(owing)).toEqual({
          sentToPool: [],
          atPool: owing.poolAtSeed,
          shownBy: COMPUTER_HOST_ID,
          held: COMPUTER_HOST_ID,
          shown: typed,
          unsynced: true,
        });

        const { computer, document } = await computerReturns(
          scenario,
          owing,
          "receipt covers",
        );
        expect(owing.rig.shown()).toEqual(typed);
        expect(bodyOf(owing.rig, document)).toEqual(typed);
        expect(bodyOf(owing.rig, owing.poolDoc)).toEqual(owing.poolAtSeed);
        expect(owing.pool.addedTexts).toEqual([]);
        expect(owing.rig.held()).toBeNull();
        expect(owing.rig.unsynced()).toBe(false);
        if (shape.then === null) expect(computer.addedTexts).toEqual([]);
      },
    );

    it("the pool's copy has no change at first and shows it in a later update, because the computer saved it late: the hold ends by itself, only what was typed after it is placed, and each word is once", async () => {
      const shape = SHAPES[1];
      assertTestFixture(shape, "expected the second shape");
      const scenario: Scenario = {
        name: "hold-late-save",
        shape,
        tookBatch: true,
        poolHasBatch: false,
      };
      const owing = await leaveComputerOwingBatch(scenario);
      const { rig } = owing;
      const typed = typedTexts(rig, shape, null);
      expect(whileAway(owing)).toEqual({
        sentToPool: [],
        atPool: owing.poolAtSeed,
        shownBy: COMPUTER_HOST_ID,
        held: COMPUTER_HOST_ID,
        shown: typed,
        unsynced: true,
      });

      // The computer's save reaches the pool's copy.
      await rig.learns(
        owing.pool,
        `${scenario.name}-pool-guid`,
        owing.poolDoc,
        Y.encodeStateAsUpdate(owing.journal, Y.encodeStateVector(owing.poolDoc)),
      );
      await owing.takeServer();
      await waitFor(() => expect(rig.unsynced()).toBe(false));
      expect({
        shownBy: rig.shownBy(),
        held: rig.held(),
        shown: rig.shown(),
        atPool: bodyOf(rig, owing.poolDoc),
        addedToPool: owing.pool.addedTexts,
      }).toEqual({
        shownBy: POOL_HOST_ID,
        held: null,
        shown: typed,
        atPool: typed,
        addedToPool: [typed.join(" | ")],
      });
    });
  });

  describe("E: the computer's save of the batch reached the pool's copy: the window moves to the pool at once", () => {
    it.each(SHAPES)(
      "$label: nothing is sent for the word, what was typed after it is placed once on the pool, the window reads synced, and each word is once when the computer comes back with its copy",
      async (shape) => {
        const scenario: Scenario = {
          name: `hold-e-${shape.label.replaceAll(" ", "-")}`,
          shape,
          tookBatch: true,
          poolHasBatch: true,
        };
        const owing = await leaveComputerOwingBatch(scenario);
        const typed = typedTexts(owing.rig, shape, null);

        expect(whileAway(owing)).toEqual({
          sentToPool: shape.then === null ? [] : [typed.join(" | ")],
          atPool: typed,
          shownBy: POOL_HOST_ID,
          held: null,
          shown: typed,
          unsynced: false,
        });

        const { document } = await computerReturns(
          scenario,
          owing,
          "receipt covers",
        );
        expect(owing.rig.shown()).toEqual(typed);
        expect(bodyOf(owing.rig, document)).toEqual(typed);
        expect(owing.rig.held()).toBeNull();
        expect(owing.rig.unsynced()).toBe(false);
      },
    );

    it("the computer never comes back: the person types on and it is saved on the pool", async () => {
      const shape = SHAPES[1];
      assertTestFixture(shape, "expected the second shape");
      const owing = await leaveComputerOwingBatch({
        name: "hold-e-never-returns",
        shape,
        tookBatch: true,
        poolHasBatch: true,
      });
      const { rig } = owing;
      rig.edit(inParagraph(0, (text) => text.insert(text.length, " vdc")));
      await owing.takeServer();
      const typed = [`${SEED_TEXT} vda vdb vdc`];
      expect({
        shownBy: rig.shownBy(),
        held: rig.held(),
        shown: rig.shown(),
        atPool: bodyOf(rig, owing.poolDoc),
        unsynced: rig.unsynced(),
      }).toEqual({
        shownBy: POOL_HOST_ID,
        held: null,
        shown: typed,
        atPool: typed,
        unsynced: false,
      });
    });
  });

  describe("the receipt does not cover the batch: the computer never took it", () => {
    it.each(SHAPES)(
      "$label: the batch is placed on the computer once, with what follows",
      async (shape) => {
        const scenario: Scenario = {
          name: `hold-never-took-${shape.label.replaceAll(" ", "-")}`,
          shape,
          tookBatch: false,
          poolHasBatch: false,
        };
        const owing = await leaveComputerOwingBatch(scenario);
        const typed = typedTexts(owing.rig, shape, null);
        expect(whileAway(owing).sentToPool).toEqual([]);

        const { document } = await computerReturns(
          scenario,
          owing,
          "receipt does not cover",
        );
        expect(owing.rig.shown()).toEqual(typed);
        expect(bodyOf(owing.rig, document)).toEqual(typed);
        expect(bodyOf(owing.rig, owing.poolDoc)).toEqual(owing.poolAtSeed);
        expect(owing.rig.held()).toBeNull();
        expect(owing.rig.unsynced()).toBe(false);
      },
    );
  });

  describe("the same document is served again", () => {
    it.each([
      { took: true, label: "the computer took the batch" },
      { took: false, label: "the computer never took the batch" },
    ])(
      "$label: each word is once, with what follows",
      async ({ took, label }) => {
        const shape = SHAPES[1];
        assertTestFixture(shape, "expected the second shape");
        const scenario: Scenario = {
          name: `hold-same-document-${took ? "took" : "never"}`,
          shape,
          tookBatch: took,
          poolHasBatch: false,
        };
        const owing = await leaveComputerOwingBatch(scenario);
        const typed = typedTexts(owing.rig, shape, null);
        expect(whileAway(owing).sentToPool, label).toEqual([]);

        const { document } = await computerReturns(
          scenario,
          owing,
          "same document",
        );
        expect(owing.rig.shown()).toEqual(typed);
        expect(bodyOf(owing.rig, document)).toEqual(typed);
        expect(owing.pool.addedTexts).toEqual([]);
        expect(owing.rig.unsynced()).toBe(false);
      },
    );
  });

  describe("the same document is served again in its room, with the batch written as a real computer writes it", () => {
    // A real computer compares the texts and writes the difference under its
    // own ids: its copy has the person's words and none of the window's ids.
    it.each(SHAPES)(
      "$label: the computer took the batch under its own ids, and each word is once",
      async (shape) => {
        const scenario: Scenario = {
          name: `hold-own-ids-${shape.label.replaceAll(" ", "-")}`,
          shape,
          tookBatch: true,
          poolHasBatch: false,
          returnSays: "synced",
        };
        const owing = await leaveComputerOwingBatch(scenario);
        const typed = typedTexts(owing.rig, shape, null);
        expect(whileAway(owing).sentToPool).toEqual([]);

        const { document } = await computerReturns(
          scenario,
          owing,
          "same document, its own ids",
        );
        expect(owing.rig.shown()).toEqual(typed);
        expect(bodyOf(owing.rig, document)).toEqual(typed);
        expect(owing.pool.addedTexts).toEqual([]);
        expect(owing.rig.held()).toBeNull();
        expect(owing.rig.unsynced()).toBe(false);
      },
    );

    it("the computer never took the batch: it is placed once, with what follows", async () => {
      const shape = SHAPES[1];
      assertTestFixture(shape, "expected the second shape");
      const scenario: Scenario = {
        name: "hold-own-ids-never-took",
        shape,
        tookBatch: false,
        poolHasBatch: false,
        returnSays: "synced",
      };
      const owing = await leaveComputerOwingBatch(scenario);
      const typed = typedTexts(owing.rig, shape, null);
      const { document } = await computerReturns(
        scenario,
        owing,
        "same document, its own ids",
      );
      expect(owing.rig.shown()).toEqual(typed);
      expect(bodyOf(owing.rig, document)).toEqual(typed);
      expect(owing.pool.addedTexts).toEqual([]);
      expect(owing.rig.held()).toBeNull();
      expect(owing.rig.unsynced()).toBe(false);
    });
  });

  describe("a computer that does not return", () => {
    it("the window holds, stays typeable, and its unsaved text is reported", async () => {
      const shape = SHAPES[1];
      assertTestFixture(shape, "expected the second shape");
      const scenario: Scenario = {
        name: "hold-never-returns",
        shape,
        tookBatch: true,
        poolHasBatch: false,
      };
      const owing = await leaveComputerOwingBatch(scenario);
      const { rig, pool } = owing;
      rig.edit(atEnd(" vdc"));
      await rig.flush();

      expect(whileAway(owing)).toEqual({
        sentToPool: [],
        atPool: owing.poolAtSeed,
        shownBy: COMPUTER_HOST_ID,
        held: COMPUTER_HOST_ID,
        shown: [`${SEED_TEXT} vda vdb vdc`],
        unsynced: true,
      });
      expect(pool.lane.updates).toEqual([]);
      expect(
        rig.registry
          .getUnsyncedEdits()
          .filter((row) => row.epicId === rig.epicId),
      ).toHaveLength(1);
      const handle = rig.registry.peek(rig.epicId);
      assertTestFixture(handle, "expected the current handle");
      const pill = renderHook(() => useEpicSyncPillState(), {
        wrapper: wrapperFor(handle),
      });
      expect(["syncing", "hostPending"]).toContain(pill.result.current);
    });
  });

  describe("no receipt: the lost computer serves its own copy, as a copy of a room does", () => {
    const rows = BATCH_KINDS.flatMap((kind) =>
      [true, false].flatMap((tookBatch) => [
        { kind, tookBatch, typedOn: false, elsewhere: false },
        { kind, tookBatch, typedOn: true, elsewhere: false },
        { kind, tookBatch, typedOn: true, elsewhere: true },
      ]),
    ).filter((row) => row.typedOn || !row.elsewhere);

    it.each(rows)(
      "$kind.label, taken: $tookBatch, typed on: $typedOn, another paragraph written meanwhile: $elsewhere: each word is once and the window reads synced",
      async ({ kind, tookBatch, typedOn, elsewhere }) => {
        const shape: Shape = {
          label: kind.label,
          first: kind.first,
          then: typedOn ? kind.typedOn : null,
        };
        const scenario: Scenario = {
          name: `hold-no-receipt-${kind.label.replaceAll(" ", "-")}-${tookBatch ? "taken" : "never"}-${typedOn ? "on" : "off"}-${elsewhere ? "else" : "alone"}`,
          shape,
          tookBatch,
          poolHasBatch: false,
          seedParagraphs: THREE_PARAGRAPHS,
          ...(elsewhere ? { other: kind.elsewhere } : {}),
        };
        const owing = await leaveComputerOwingBatch(scenario);
        const whileHeld = typedTexts(owing.rig, shape, null);
        const eventually = typedTexts(
          owing.rig,
          shape,
          elsewhere ? kind.elsewhere : null,
        );

        expect(whileAway(owing)).toEqual({
          sentToPool: [],
          atPool: owing.poolAtSeed,
          shownBy: COMPUTER_HOST_ID,
          held: COMPUTER_HOST_ID,
          shown: whileHeld,
          unsynced: true,
        });

        const { document } = await computerReturns(
          scenario,
          owing,
          "no receipt",
        );
        expect(owing.rig.shown()).toEqual(eventually);
        expect(bodyOf(owing.rig, document)).toEqual(eventually);
        expect(bodyOf(owing.rig, owing.poolDoc)).toEqual(owing.poolAtSeed);
        expect(owing.pool.addedTexts).toEqual([]);
        expect(owing.rig.held()).toBeNull();
        expect(owing.rig.unsynced()).toBe(false);
      },
    );

    it.each([
      { tookBatch: true, label: "the computer took the batch" },
      { tookBatch: false, label: "the computer never took the batch" },
    ])(
      "$label and another person wrote in the batch's own paragraph: the word may be there twice, but the window stops holding and reads synced, in step with the computer",
      async ({ tookBatch }) => {
        const [kind] = BATCH_KINDS;
        assertTestFixture(kind, "expected the insertion kind");
        const shape: Shape = {
          label: kind.label,
          first: kind.first,
          then: kind.typedOn,
        };
        const scenario: Scenario = {
          name: `hold-same-paragraph-${tookBatch ? "taken" : "never"}`,
          shape,
          tookBatch,
          poolHasBatch: false,
          seedParagraphs: THREE_PARAGRAPHS,
          other: inParagraph(0, (text) => text.insert(text.length, " other")),
        };
        const owing = await leaveComputerOwingBatch(scenario);
        expect(whileAway(owing).sentToPool).toEqual([]);

        const { document } = await computerReturns(
          scenario,
          owing,
          "no receipt",
        );
        expect(owing.rig.held()).toBeNull();
        expect(owing.rig.unsynced()).toBe(false);
        expect(owing.rig.shown()).toEqual(bodyOf(owing.rig, document));
      },
    );

    const neighbourRows = BATCH_KINDS.flatMap((kind) =>
      [true, false].map((tookBatch) => ({ kind, tookBatch })),
    );
    it.each(neighbourRows)(
      "$kind.label, taken: $tookBatch, another person wrote in the neighbouring paragraph and the person typed on: each word is once",
      async ({ kind, tookBatch }) => {
        const shape: Shape = {
          label: kind.label,
          first: kind.first,
          then: kind.typedOn,
        };
        const next = inParagraph(
          kind.label === "a new paragraph" ? 2 : 1,
          (text) => text.insert(text.length, " other"),
        );
        const scenario: Scenario = {
          name: `hold-neighbour-${kind.label.replaceAll(" ", "-")}-${tookBatch ? "taken" : "never"}`,
          shape,
          tookBatch,
          poolHasBatch: false,
          seedParagraphs: THREE_PARAGRAPHS,
          other: next,
        };
        const owing = await leaveComputerOwingBatch(scenario);
        const eventually = typedTexts(owing.rig, shape, next);
        const { document } = await computerReturns(
          scenario,
          owing,
          "no receipt",
        );
        expect(owing.rig.shown()).toEqual(eventually);
        expect(bodyOf(owing.rig, document)).toEqual(eventually);
        expect(owing.rig.unsynced()).toBe(false);
      },
    );

    it.each([
      { tookBatch: true, label: "taken" },
      { tookBatch: false, label: "never taken" },
    ])(
      "the batch $label, another person wrote in the neighbouring paragraph, and the person then deleted the paragraph: it does not stay",
      async ({ tookBatch }) => {
        const [kind] = BATCH_KINDS;
        assertTestFixture(kind, "expected the insertion kind");
        const shape: Shape = {
          label: kind.label,
          first: kind.first,
          then: (fragment) => fragment.delete(0, 1),
        };
        const next = inParagraph(1, (text) =>
          text.insert(text.length, " other"),
        );
        const scenario: Scenario = {
          name: `hold-neighbour-deleted-${tookBatch ? "taken" : "never"}`,
          shape,
          tookBatch,
          poolHasBatch: false,
          seedParagraphs: THREE_PARAGRAPHS,
          other: next,
        };
        const owing = await leaveComputerOwingBatch(scenario);
        const eventually = typedTexts(owing.rig, shape, next);
        const { document } = await computerReturns(
          scenario,
          owing,
          "no receipt",
        );
        expect(owing.rig.shown()).toEqual(eventually);
        expect(bodyOf(owing.rig, document)).toEqual(eventually);
        expect(owing.rig.unsynced()).toBe(false);
      },
    );
  });

  describe("a pool keeps the hold unless its receipt covers the batch; another computer ends it", () => {
    const another = SHAPES[1];
    assertTestFixture(another, "expected the second shape");

    it.each([
      { typeBeforeCopy: false, when: "after the copy arrives" },
      { typeBeforeCopy: true, when: "while it is awaited" },
    ])(
      "a receipt that covers the batch ends the hold: what follows, typed $when, is placed on the pool once",
      async ({ typeBeforeCopy }) => {
        const scenario: Scenario = {
          name: `hold-pool-covering-${typeBeforeCopy ? "before" : "after"}`,
          shape: another,
          tookBatch: true,
          poolHasBatch: true,
          serverReceipt: "covers the batch",
          typeBeforeCopy,
        };
        const owing = await leaveComputerOwingBatch(scenario);
        const typed = typedTexts(owing.rig, another, null);
        await waitFor(() => expect(owing.rig.unsynced()).toBe(false));
        expect(owing.rig.held()).toBeNull();
        expect(owing.rig.shownBy()).toBe(POOL_HOST_ID);
        expect(owing.rig.shown()).toEqual(typed);
        expect(bodyOf(owing.rig, owing.poolDoc)).toEqual(typed);
      },
    );

    it.each([
      { poolHasBatch: false, copy: "does not have the batch" },
      { poolHasBatch: true, copy: "has the same change at the same place" },
    ])(
      "another computer's copy of a room, with no receipt, ends the hold once it says synced; it $copy, and each word is there once",
      async ({ poolHasBatch }) => {
        const scenario: Scenario = {
          name: `hold-other-computer-${poolHasBatch ? "has" : "lacks"}`,
          shape: another,
          tookBatch: true,
          poolHasBatch,
          movesTo: "host-b",
          serverSays: "synced",
        };
        const owing = await leaveComputerOwingBatch(scenario);
        const typed = typedTexts(owing.rig, another, null);
        await waitFor(() => expect(owing.rig.unsynced()).toBe(false));
        expect(owing.rig.held()).toBeNull();
        expect(owing.rig.shownBy()).toBe("host-b");
        expect(owing.rig.shown()).toEqual(typed);
        expect(bodyOf(owing.rig, owing.poolDoc)).toEqual(typed);
      },
    );

    const KEEPS_HOLDING = [
      {
        label:
          "the pool's copy carries an older receipt of the lost computer, which does not cover the batch",
        scenario: {
          serverReceipt: "older: does not cover it",
        },
      },
    ] as const;
    it.each(KEEPS_HOLDING)(
      "$label: the window keeps holding and nothing typed goes to that server",
      async ({ scenario: variation }) => {
        const scenario: Scenario = {
          name: "hold-keeps-older-receipt",
          shape: another,
          tookBatch: true,
          poolHasBatch: false,
          ...variation,
        };
        const owing = await leaveComputerOwingBatch(scenario);
        expect(whileAway(owing)).toEqual({
          sentToPool: [],
          atPool: owing.poolAtSeed,
          shownBy: COMPUTER_HOST_ID,
          held: COMPUTER_HOST_ID,
          shown: typedTexts(owing.rig, another, null),
          unsynced: true,
        });
      },
    );
  });

  describe("a word the computer confirmed, then a batch lost, with no receipt for the lost document", () => {
    const [insertion] = BATCH_KINDS;
    assertTestFixture(insertion, "expected the insertion kind");
    const confirmed = inParagraph(0, (text) =>
      text.insert(text.length, " vda"),
    );
    const batch: Shape = {
      label: "the second word",
      first: inParagraph(0, (text) => text.insert(text.length, " vdb")),
      then: null,
    };

    const sets = [
      {
        set: "on the chain, with an earlier editor's receipt",
        how: "an earlier editor's receipt",
      },
      { set: "on the chain, with a position", how: "a position" },
      {
        // The lead has not ruled what must happen here: in the builder's tree
        // this waits with no end. The expectation below is the brief's
        // "nothing waits with no end"; it changes when the lead answers.
        set: "in its room (never a receipt or a position)",
        how: "no receipt",
      },
    ] as const;
    const confirmedRows = sets.flatMap(({ set, how }) =>
      [true, false].map((tookBatch) => ({
        set,
        how,
        tookBatch,
        returns: tookBatch ? "with both words" : "with only the confirmed word",
      })),
    );

    it.each(confirmedRows)(
      "$set: the computer returns $returns, and another person wrote in a paragraph that is not next to it: each word is once, the hold ends and the window reads synced",
      async ({ how, tookBatch }) => {
        const scenario: Scenario = {
          name: `hold-confirmed-${how.replaceAll(/[^a-z]+/gu, "-")}-${tookBatch ? "both" : "confirmed-only"}`,
          shape: batch,
          tookBatch,
          poolHasBatch: false,
          seedParagraphs: THREE_PARAGRAPHS,
          confirmed,
          other: insertion.elsewhere,
        };
        const owing = await leaveComputerOwingBatch(scenario);
        expect(whileAway(owing)).toEqual({
          sentToPool: [],
          atPool: owing.poolAtSeed,
          shownBy: COMPUTER_HOST_ID,
          held: COMPUTER_HOST_ID,
          shown: typedTextsAfter(owing.rig, confirmed, batch, null),
          unsynced: true,
        });

        const { document } = await computerReturns(scenario, owing, how);
        const eventually = typedTextsAfter(
          owing.rig,
          confirmed,
          batch,
          insertion.elsewhere,
        );
        expect(owing.rig.shown()).toEqual(eventually);
        expect(bodyOf(owing.rig, document)).toEqual(eventually);
        expect(owing.rig.held()).toBeNull();
        expect(owing.rig.unsynced()).toBe(false);
      },
    );
  });

  describe("a document in its room: what the computer says of its copy against the cloud", () => {
    const another = SHAPES[1];
    assertTestFixture(another, "expected the second shape");
    const typedOf = (owing: OwingBatch) => typedTexts(owing.rig, another, null);

    it("another computer says syncing: the window keeps holding and sends it nothing; when it says synced the batch and what follows are placed once", async () => {
      const scenario: Scenario = {
        name: "hold-room-other-syncing-then-synced",
        shape: another,
        tookBatch: true,
        poolHasBatch: false,
        movesTo: "host-b",
        serverSays: "syncing",
      };
      const owing = await leaveComputerOwingBatch(scenario);
      expect(whileAway(owing)).toEqual({
        sentToPool: [],
        atPool: owing.poolAtSeed,
        shownBy: COMPUTER_HOST_ID,
        held: COMPUTER_HOST_ID,
        shown: typedOf(owing),
        unsynced: true,
      });

      await owing.rig.says(owing.pool, "synced");
      await owing.takeServer();
      await waitFor(() => expect(owing.rig.unsynced()).toBe(false));
      expect(owing.rig.held()).toBeNull();
      expect(owing.rig.shown()).toEqual(typedOf(owing));
      expect(bodyOf(owing.rig, owing.poolDoc)).toEqual(typedOf(owing));
    });

    it("another computer says syncing and the batch arrives with the sync, because the lost computer had saved it: each word is once", async () => {
      const scenario: Scenario = {
        name: "hold-room-other-syncing-batch-arrives",
        shape: another,
        tookBatch: true,
        poolHasBatch: false,
        movesTo: "host-b",
        serverSays: "syncing",
      };
      const owing = await leaveComputerOwingBatch(scenario);
      expect(whileAway(owing).sentToPool).toEqual([]);

      // The cloud's copy, with the computer's own save of the batch.
      const cloud = joinDocs(owing.rig.clientIds.returned, owing.journal);
      owing.rig.own(cloud);
      await owing.rig.learns(
        owing.pool,
        `${scenario.name}-pool-guid`,
        owing.poolDoc,
        Y.encodeStateAsUpdate(cloud, Y.encodeStateVector(owing.poolDoc)),
      );
      await owing.rig.says(owing.pool, "synced");
      await owing.takeServer();
      await waitFor(() => expect(owing.rig.unsynced()).toBe(false));
      expect(owing.rig.held()).toBeNull();
      expect(owing.rig.shown()).toEqual(typedOf(owing));
      expect(bodyOf(owing.rig, owing.poolDoc)).toEqual(typedOf(owing));
    });

    it.each([
      { tookBatch: true, copy: "has the batch" },
      { tookBatch: false, copy: "does not have the batch" },
    ])(
      "the lost computer's own copy ends the hold while it says syncing, and it $copy: each word is once",
      async ({ tookBatch }) => {
        const scenario: Scenario = {
          name: `hold-room-own-syncing-${tookBatch ? "has" : "lacks"}`,
          shape: another,
          tookBatch,
          poolHasBatch: false,
          returnSays: "syncing",
        };
        const owing = await leaveComputerOwingBatch(scenario);
        const { document } = await computerReturns(
          scenario,
          owing,
          "no receipt",
        );
        expect(owing.rig.held()).toBeNull();
        expect(owing.rig.shown()).toEqual(typedOf(owing));
        expect(bodyOf(owing.rig, document)).toEqual(typedOf(owing));
        expect(owing.rig.unsynced()).toBe(false);
      },
    );

    it("on the chain another computer says nothing about the cloud, and a receipt of an earlier editor ends the hold at once", async () => {
      const scenario: Scenario = {
        name: "hold-chain-other-computer",
        shape: another,
        tookBatch: true,
        poolHasBatch: false,
        movesTo: "host-b",
        serverReceipt: "an earlier editor's",
      };
      const owing = await leaveComputerOwingBatch(scenario);
      await waitFor(() => expect(owing.rig.unsynced()).toBe(false));
      expect(owing.rig.held()).toBeNull();
      expect(owing.rig.shown()).toEqual(typedOf(owing));
      expect(bodyOf(owing.rig, owing.poolDoc)).toEqual(typedOf(owing));
    });
  });

  describe("a word the computer confirmed that its copy no longer has", () => {
    const confirmed = inParagraph(0, (text) =>
      text.insert(text.length, " vda"),
    );
    const secondWord: Shape = {
      label: "the second word",
      first: inParagraph(0, (text) => text.insert(text.length, " vdb")),
      then: null,
    };
    const typedOnToo: Shape = {
      ...secondWord,
      then: inParagraph(0, (text) => text.insert(text.length, " vdc")),
    };

    it("in its room the computer itself returns without it: the confirmed word, the batch and what follows are placed once", async () => {
      const scenario: Scenario = {
        name: "hold-room-confirmed-lost-own",
        shape: typedOnToo,
        tookBatch: false,
        poolHasBatch: false,
        confirmed,
        confirmedLost: true,
        returnSays: "synced",
      };
      const owing = await leaveComputerOwingBatch(scenario);
      const { document } = await computerReturns(scenario, owing, "no receipt");
      const typed = typedTextsAfter(owing.rig, confirmed, typedOnToo, null);
      expect(typed).toEqual([`${SEED_TEXT} vda vdb vdc`]);
      expect(owing.rig.shown()).toEqual(typed);
      expect(bodyOf(owing.rig, document)).toEqual(typed);
      expect(owing.rig.held()).toBeNull();
      expect(owing.rig.unsynced()).toBe(false);
    });

    it.each([
      {
        says: "synced",
        ends: true,
        window: "ends the hold and places everything once",
      },
      {
        says: "syncing",
        ends: false,
        window: "keeps holding and sends it nothing",
      },
    ] as const)(
      "in its room another computer says $says and its copy lacks it: the window $window",
      async ({ says, ends }) => {
        const scenario: Scenario = {
          name: `hold-room-confirmed-lost-other-${says}`,
          shape: typedOnToo,
          tookBatch: false,
          poolHasBatch: false,
          confirmed,
          confirmedLost: true,
          movesTo: "host-b",
          serverSays: says,
        };
        const owing = await leaveComputerOwingBatch(scenario);
        const typed = typedTextsAfter(owing.rig, confirmed, typedOnToo, null);
        if (ends) {
          await waitFor(() => expect(owing.rig.unsynced()).toBe(false));
          expect(owing.rig.held()).toBeNull();
          expect(owing.rig.shown()).toEqual(typed);
          expect(bodyOf(owing.rig, owing.poolDoc)).toEqual(typed);
        } else {
          expect(whileAway(owing)).toMatchObject({
            sentToPool: [],
            held: COMPUTER_HOST_ID,
            unsynced: true,
          });
        }
      },
    );

    it("on the chain the computer itself returns without it: the confirmed word counts as held and is not placed; the batch in another paragraph is placed once", async () => {
      const inSecond: Shape = {
        label: "a word in the second paragraph",
        first: inParagraph(1, (text) => text.insert(text.length, " vdb")),
        then: null,
      };
      const scenario: Scenario = {
        name: "hold-chain-confirmed-lost-other-paragraph",
        shape: inSecond,
        tookBatch: false,
        poolHasBatch: false,
        seedParagraphs: THREE_PARAGRAPHS,
        confirmed,
        confirmedLost: true,
      };
      const owing = await leaveComputerOwingBatch(scenario);
      const { document } = await computerReturns(
        scenario,
        owing,
        "an earlier editor's receipt",
      );
      const placed = [
        THREE_PARAGRAPHS[0],
        `${THREE_PARAGRAPHS[1]} vdb`,
        THREE_PARAGRAPHS[2],
      ];
      expect(owing.rig.shown()).toEqual(placed);
      expect(bodyOf(owing.rig, document)).toEqual(placed);
      expect(owing.rig.held()).toBeNull();
      expect(owing.rig.unsynced()).toBe(false);
    });

    it("on the chain the computer itself returns without it and the person typed on in that paragraph: the whole line is kept, as a paragraph of its own", async () => {
      const scenario: Scenario = {
        name: "hold-chain-confirmed-lost-typed-on",
        shape: typedOnToo,
        tookBatch: false,
        poolHasBatch: false,
        confirmed,
        confirmedLost: true,
      };
      const owing = await leaveComputerOwingBatch(scenario);
      const { document } = await computerReturns(
        scenario,
        owing,
        "an earlier editor's receipt",
      );
      const kept = [SEED_TEXT, `${SEED_TEXT} vda vdb vdc`];
      expect(owing.rig.shown()).toEqual(kept);
      expect(bodyOf(owing.rig, document)).toEqual(kept);
      expect(owing.rig.held()).toBeNull();
      expect(owing.rig.unsynced()).toBe(false);
    });

    it("the accepted cost, in its room: somebody else wrote in the same paragraph as the lost batch; the hold ends, the window reads synced and nobody's words are lost", async () => {
      const scenario: Scenario = {
        name: "hold-room-accepted-cost",
        shape: secondWord,
        tookBatch: true,
        poolHasBatch: false,
        confirmed,
        other: inParagraph(0, (text) => text.insert(text.length, " other")),
        returnSays: "synced",
      };
      const owing = await leaveComputerOwingBatch(scenario);
      const { document } = await computerReturns(scenario, owing, "no receipt");
      expect(owing.rig.held()).toBeNull();
      expect(owing.rig.unsynced()).toBe(false);
      expect(owing.rig.shown()).toEqual(bodyOf(owing.rig, document));
      const text = bodyOf(owing.rig, document).join(" ");
      for (const word of ["vda", "vdb", "other"]) expect(text).toContain(word);
    });
  });

  describe("a direct move from one computer to another, with no batch in flight", () => {
    it("what the person typed after the first computer's connection was gone is placed once on the second, and the window reads synced", async () => {
      const name = "hold-direct-move";
      const rig = await openHoldRig({
        name,
        firstGuid: `${name}-guid`,
      });
      rig.dropLane(rig.computer);
      rig.edit(atEnd(" vda"));
      await rig.flush();
      expect(rig.computer.lane.updates).toEqual([]);

      const second = await rig.openHost("host-b", `${name}-b-epoch`);
      const copy = rig.own(copyOf(rig.seed, rig.clientIds.returned));
      const take = await rig.serve(second, {
        docGuid: `${name}-b-guid`,
        doc: copy,
        receipt: null,
      });
      await take();
      await waitFor(() => expect(rig.unsynced()).toBe(false));
      expect({
        shown: rig.shown(),
        held: rig.held(),
        unsynced: rig.unsynced(),
        atSecond: bodyOf(rig, copy),
      }).toEqual({
        shown: [`${SEED_TEXT} vda`],
        held: null,
        unsynced: false,
        atSecond: [`${SEED_TEXT} vda`],
      });
    });
  });

  describe("a confirmed word and no lost batch, document in its room", () => {
    const inFirst = (change: (text: Y.XmlText) => void): Edit =>
      inParagraph(0, change);
    const mine: Edit = inFirst((text) => text.insert(text.length, " vda"));
    const corrected: Edit = inFirst((text) => {
      text.delete(text.length - 1, 1);
      text.insert(text.length, "z");
    });
    const theirs: Edit = inFirst((text) => text.insert(0, "other "));
    const nothing: Edit = () => undefined;
    const typedOnMeanwhile: Edit = inFirst((text) =>
      text.insert(text.length, " vdb"),
    );
    const noBatch = (then: Edit | null): Shape => ({
      label: "no batch",
      first: nothing,
      then,
    });

    const present = [
      { label: "an insertion", confirmed: mine, then: null },
      { label: "a correction", confirmed: corrected, then: null },
      {
        label: "an insertion, typed on meanwhile",
        confirmed: mine,
        then: typedOnMeanwhile,
      },
    ] as const;
    it.each(present)(
      "$label: the computer returns with my word and somebody else's in the same paragraph, not beside it: my word is there once, nothing is sent and the window reads synced",
      async ({ confirmed, then }) => {
        const shape = noBatch(then);
        const scenario: Scenario = {
          name: `hold-confirmed-present-${present.findIndex((row) => row.then === then && row.confirmed === confirmed)}`,
          shape,
          tookBatch: false,
          noBatch: true,
          poolHasBatch: false,
          confirmed,
          other: theirs,
          returnSays: "synced",
        };
        const owing = await leaveComputerOwingBatch(scenario);
        const { computer, document } = await computerReturns(
          scenario,
          owing,
          "no receipt",
        );
        const typed = typedTextsAfter(owing.rig, confirmed, shape, theirs);
        expect(owing.rig.shown()).toEqual(typed);
        expect(bodyOf(owing.rig, document)).toEqual(typed);
        if (then === null) expect(computer.addedTexts).toEqual([]);
        expect(owing.rig.held()).toBeNull();
        expect(owing.rig.unsynced()).toBe(false);
      },
    );

    it.each([
      { label: "nothing typed after it", then: null },
      { label: "the person typed on", then: typedOnMeanwhile },
    ])(
      "the computer returns without my word, and somebody else wrote in the same paragraph, $label: my word is placed once",
      async ({ then }) => {
        const shape = noBatch(then);
        const scenario: Scenario = {
          name: `hold-confirmed-lost-${then === null ? "alone" : "typed-on"}`,
          shape,
          tookBatch: false,
          noBatch: true,
          poolHasBatch: false,
          confirmed: mine,
          confirmedLost: true,
          other: theirs,
          returnSays: "synced",
        };
        const owing = await leaveComputerOwingBatch(scenario);
        const { document } = await computerReturns(
          scenario,
          owing,
          "no receipt",
        );
        // Two people wrote in one paragraph: how their lines combine is open,
        // so this says only that every word is there, mine once.
        const text = bodyOf(owing.rig, document);
        expect(owing.rig.shown()).toEqual(text);
        expect(timesIn(text, "vda")).toBe(1);
        expect(timesIn(text, "other")).toBe(1);
        expect(timesIn(text, "vdb")).toBe(then === null ? 0 : 1);
        expect(owing.rig.held()).toBeNull();
        expect(owing.rig.unsynced()).toBe(false);
      },
    );

    it("a word that repeats: mine is missing from the copy and somebody typed the same word elsewhere in the paragraph; theirs does not count as mine, and mine is placed", async () => {
      const the: Edit = inFirst((text) => text.insert(text.length, " the"));
      const theirsThe: Edit = inFirst((text) => text.insert(0, "the "));
      const shape = noBatch(null);
      const scenario: Scenario = {
        name: "hold-confirmed-repeated-word",
        shape,
        tookBatch: false,
        noBatch: true,
        poolHasBatch: false,
        seedParagraphs: ["we see cat"],
        confirmed: the,
        confirmedLost: true,
        other: theirsThe,
        returnSays: "synced",
      };
      const owing = await leaveComputerOwingBatch(scenario);
      const { document } = await computerReturns(scenario, owing, "no receipt");
      // Theirs is one "the" and mine is another: two in all, mine placed once.
      const text = bodyOf(owing.rig, document);
      expect(owing.rig.shown()).toEqual(text);
      expect(timesIn(text, "the")).toBe(2);
      expect(owing.rig.held()).toBeNull();
      expect(owing.rig.unsynced()).toBe(false);
    });

    it("somebody typed right beside my word: the window ends, reads synced, and nobody's words are lost; mine may be there twice", async () => {
      const beside: Edit = inFirst((text) =>
        text.insert(text.length, " other"),
      );
      const shape = noBatch(null);
      const scenario: Scenario = {
        name: "hold-confirmed-beside",
        shape,
        tookBatch: false,
        noBatch: true,
        poolHasBatch: false,
        confirmed: mine,
        other: beside,
        returnSays: "synced",
      };
      const owing = await leaveComputerOwingBatch(scenario);
      const { document } = await computerReturns(scenario, owing, "no receipt");
      expect(owing.rig.held()).toBeNull();
      expect(owing.rig.unsynced()).toBe(false);
      expect(owing.rig.shown()).toEqual(bodyOf(owing.rig, document));
      const text = bodyOf(owing.rig, document).join(" ");
      expect(text).toContain("vda");
      expect(text).toContain("other");
    });

    it.each([
      { copy: "has both words", lacksMine: false },
      { copy: "lacks the word the pool confirmed", lacksMine: true },
    ])(
      "a word a pool confirmed, somebody else wrote in the same paragraph, and a computer's copy that $copy: it says synced; the window ends when it has both words and waits when it lacks the confirmed word",
      async ({ lacksMine }) => {
        const name = `hold-pool-confirmed-${lacksMine ? "lacks" : "has"}`;
        const rig = await openHoldRig({
          name,
          firstGuid: `${name}-guid`,
          firstHostId: POOL_HOST_ID,
        });
        rig.edit(mine);
        await rig.flush();
        await waitFor(() => expect(rig.computer.lane.updates).toHaveLength(1));
        const sent = rig.own(copyOf(rig.seed, rig.clientIds.pool));
        for (const { update } of rig.computer.lane.updates)
          Y.applyUpdate(sent, update);
        await rig.acknowledge(rig.computer, `${name}-guid`, sent);
        rig.dropLane(rig.computer);

        const computer = await rig.openHost(
          COMPUTER_HOST_ID,
          `${name}-a-epoch`,
        );
        const copy = rig.own(copyOf(rig.seed, rig.clientIds.returned));
        const cloud = rig.own(copyOf(rig.seed, rig.clientIds.pool + 5));
        const cloudBody = cloud.getXmlFragment(
          artifactBodyFragmentName(rig.artifactId),
        );
        if (!lacksMine) mine(cloudBody);
        theirs(cloudBody);
        Y.applyUpdate(copy, Y.encodeStateAsUpdate(cloud));
        const take = await rig.serve(computer, {
          docGuid: `${name}-a-guid`,
          doc: copy,
          receipt: null,
          bodySync: "synced",
        });
        await take();
        const sentToComputer = computer.addedTexts;
        if (lacksMine) {
          // A computer's copy is looked at for my word, which is not there:
          // the window waits, and nothing is placed.
          expect(sentToComputer).toEqual([]);
          expect(rig.unsynced()).toBe(true);
          expect(rig.held()).not.toBeNull();
        } else {
          await waitFor(() => expect(rig.unsynced()).toBe(false));
          expect(sentToComputer).toEqual([]);
          expect(rig.held()).toBeNull();
          expect(rig.shown()).toEqual(bodyOf(rig, copy));
        }
      },
    );
  });

  // The first copy is read-only, so the window cannot take it and goes on
  // holding. The server then says the document is unavailable for the moment
  // and serves the same document again, writable and synced.
  describe("what was seen in one copy is not used for another copy of the same document", () => {
    const typeKey: Edit = inParagraph(0, (text) =>
      text.insert(text.length, " vdc"),
    );
    const word: Edit = inParagraph(0, (text) =>
      text.insert(text.length, " vda"),
    );
    const typedOn: Edit = inParagraph(0, (text) =>
      text.insert(text.length, " vdb"),
    );
    const items = [
      {
        item: "the unanswered word",
        shape: { label: "a word, then another", first: word, then: typedOn },
        extra: {},
        confirmed: null,
      },
      {
        item: "a word the computer had confirmed",
        shape: {
          label: "typed after the confirmed word",
          first: () => undefined,
          then: typedOn,
        },
        extra: { noBatch: true, confirmed: word },
        confirmed: word,
      },
    ] as const;
    const orders = [
      { order: "the first copy shows it and the second does not", keyBetween: false, showsFirst: true },
      { order: "the first copy shows it and the second does not, and a key was typed between the two", keyBetween: true, showsFirst: true },
      { order: "the first copy does not show it and the second does", keyBetween: false, showsFirst: false },
    ] as const;
    const rows = items.flatMap((item) => orders.map((order) => ({ ...item, ...order })));

    it.each(rows)(
      "$item, $order: it is there once at the end, with what was typed after it, and the window reads synced",
      async ({ item, shape, extra, keyBetween, showsFirst }) => {
        const name = `hold-two-copies-${item.replaceAll(/[^a-z]+/gu, "-")}-${showsFirst ? "shows" : "lacks"}-${keyBetween ? "key" : "plain"}`;
        const scenario: Scenario = {
          name,
          shape,
          tookBatch: true,
          poolHasBatch: showsFirst,
          movesTo: "host-b",
          serverSays: "syncing",
          serverReadOnly: true,
          ...extra,
        };
        const owing = await leaveComputerOwingBatch(scenario);
        const { rig } = owing;
        if (keyBetween) rig.edit(typeKey);
        await rig.unavailable(owing.pool);

        // The same document again, writable and synced, from the other state.
        const second = rig.own(
          showsFirst
            ? copyOf(rig.seed, rig.clientIds.pool + 7)
            : joinDocs(rig.clientIds.returned, owing.journal),
        );
        const take = await rig.serve(owing.pool, {
          docGuid: `${name}-pool-guid`,
          doc: second,
          receipt: null,
          bodySync: "synced",
        });
        await take();
        // Two writers' words at one place can end in either order, so the
        // rows count each word and compare the window with the computer.
        await waitFor(() => expect(rig.unsynced()).toBe(false));
        const shown = rig.shown();
        assertTestFixture(shown, "expected the window to show the document");
        const words = keyBetween ? ["vda", "vdb", "vdc"] : ["vda", "vdb"];
        expect(words.map((one) => timesIn(shown, one))).toEqual(
          words.map(() => 1),
        );
        expect(bodyOf(rig, second)).toEqual(shown);
        expect(rig.held()).toBeNull();
      },
    );
  });

  describe("a write that is still on its way when the document is served again", () => {
    const word: Edit = inParagraph(0, (text) =>
      text.insert(text.length, " vda"),
    );
    const typedOn: Edit = inParagraph(0, (text) =>
      text.insert(text.length, " vdb"),
    );
    const theirs: Edit = inParagraph(0, (text) =>
      text.insert(text.length, " other"),
    );
    const rows = [
      { second: "an older copy that never had the word", deleted: false, other: false },
      { second: "a later copy in which somebody deleted the word", deleted: true, other: false },
      { second: "an older copy, with somebody else's word in the paragraph", deleted: false, other: true },
      { second: "a later copy in which somebody deleted the word, with somebody else's word in the paragraph", deleted: true, other: true },
    ];

    it.each(rows)(
      "the lost computer took the word and did not answer; the person typed on before the next server's copy, which shows the word and does not answer the write; the same document is served again as $second: what was typed after it is once, the word is once or stays deleted, and the window reads synced",
      async ({ deleted, other }) => {
        const shape: Shape = { label: "the word, then more", first: word, then: typedOn };
        const name = `hold-write-on-its-way-${deleted ? "deleted" : "older"}-${other ? "other" : "alone"}`;
        const scenario: Scenario = {
          name,
          shape,
          tookBatch: true,
          poolHasBatch: true,
          typeBeforeCopy: true,
          movesTo: "host-b",
          serverSays: "synced",
          serverAnswers: false,
        };
        const owing = await leaveComputerOwingBatch(scenario);
        const { rig } = owing;
        const second = rig.own(
          deleted
            ? copyOf(owing.poolDoc, rig.clientIds.pool + 7)
            : copyOf(rig.seed, rig.clientIds.pool + 7),
        );
        const secondBody = second.getXmlFragment(
          artifactBodyFragmentName(rig.artifactId),
        );
        if (deleted)
          inParagraph(0, (text) => text.delete(text.length - " vda".length, " vda".length))(secondBody);
        if (other) theirs(secondBody);
        // A server that serves an older state has restarted.
        if (!deleted) {
          rig.dropLane(owing.pool);
          rig.reopenLane(owing.pool);
        }
        const take = await rig.serve(owing.pool, {
          docGuid: `${name}-pool-guid`,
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

  describe("on the chain, a copy at an earlier position waits until it takes in the position of a confirmed word", () => {
    it("the computer confirmed a word at position 71 and lost a batch; another computer's copy states 70: the window waits and sends nothing; when the copy takes in 71 the hold ends, each word is once and the window reads synced", async () => {
      const confirmed = inParagraph(0, (text) =>
        text.insert(text.length, " vda"),
      );
      const batch: Shape = {
        label: "the second word",
        first: inParagraph(0, (text) => text.insert(text.length, " vdb")),
        then: null,
      };
      const scenario: Scenario = {
        name: "hold-chain-71-then-70",
        shape: batch,
        tookBatch: false,
        poolHasBatch: false,
        movesTo: "host-b",
        confirmed,
        confirmedAt: 71,
        serverPosition: 70,
      };
      const owing = await leaveComputerOwingBatch(scenario);
      const { rig } = owing;
      const eventually = typedTextsAfter(rig, confirmed, batch, null);
      expect(whileAway(owing)).toEqual({
        sentToPool: [],
        atPool: owing.poolAtSeed,
        shownBy: COMPUTER_HOST_ID,
        held: COMPUTER_HOST_ID,
        shown: eventually,
        unsynced: true,
      });

      // The copy takes in position 71: the confirmed word, as the computer first received it.
      const confirmedUpdate = rig.computer.lane.updates.at(0);
      assertTestFixture(confirmedUpdate, "expected the confirmed word's update");
      await rig.learnsAt(owing.pool, {
        docGuid: `${scenario.name}-pool-guid`,
        doc: owing.poolDoc,
        update: confirmedUpdate.update,
        position: 71,
      });
      await owing.takeServer();
      await waitFor(() => expect(rig.unsynced()).toBe(false));
      expect(rig.held()).toBeNull();
      expect(rig.shown()).toEqual(eventually);
      expect(bodyOf(rig, owing.poolDoc)).toEqual(eventually);
    });
  });

  describe("guards: nothing changes for these", () => {
    it("a window with nothing in flight and nothing confirmed moves to the pool at once, and what it types there is saved there", async () => {
      const rig = await openHoldRig({
        name: "hold-guard-clean",
        firstGuid: "hold-guard-clean-computer-guid",
      });
      rig.dropLane(rig.computer);
      const pool = await rig.openHost(
        POOL_HOST_ID,
        "hold-guard-clean-pool-epoch",
      );
      const poolDoc = rig.own(copyOf(rig.seed, rig.clientIds.pool));
      const takePool = await rig.serve(pool, {
        docGuid: "hold-guard-clean-pool-guid",
        doc: poolDoc,
        receipt: null,
      });
      expect({
        shownBy: rig.shownBy(),
        held: rig.held(),
        shown: rig.shown(),
        unsynced: rig.unsynced(),
      }).toEqual({
        shownBy: POOL_HOST_ID,
        held: null,
        shown: [SEED_TEXT],
        unsynced: false,
      });
      rig.edit(atEnd(" vda"));
      await takePool();
      expect(pool.addedTexts).toEqual([`${SEED_TEXT} vda`]);
      expect(bodyOf(rig, poolDoc)).toEqual([`${SEED_TEXT} vda`]);
      expect(rig.unsynced()).toBe(false);
    });

    it("a batch in flight to a pool is not held: the window carries it to the computer, which has not read it, as before", async () => {
      const rig = await openHoldRig({
        name: "hold-guard-pool",
        firstGuid: "hold-guard-pool-guid",
        firstHostId: POOL_HOST_ID,
      });
      rig.edit(atEnd(" vda"));
      await rig.flush();
      await waitFor(() => expect(rig.computer.lane.updates).toHaveLength(1));
      rig.dropLane(rig.computer);
      const computer = await rig.openHost(
        COMPUTER_HOST_ID,
        "hold-guard-pool-computer-epoch",
      );
      const computerDoc = rig.own(copyOf(rig.seed, rig.clientIds.returned));
      const takeComputer = await rig.serve(computer, {
        docGuid: "hold-guard-pool-computer-guid",
        doc: computerDoc,
        receipt: null,
      });
      await takeComputer();
      expect(computer.addedTexts).toEqual([`${SEED_TEXT} vda`]);
      expect(bodyOf(rig, computerDoc)).toEqual([`${SEED_TEXT} vda`]);
      expect(rig.shown()).toEqual([`${SEED_TEXT} vda`]);
      expect(rig.held()).toBeNull();
      expect(rig.unsynced()).toBe(false);
    });
    it.each([
      { tookBatch: true, label: "has the batch" },
      { tookBatch: false, label: "does not have the batch" },
    ])(
      "a short break to the same computer, which $label, never moves the window: each word is once and nothing is held",
      async ({ tookBatch }) => {
        const shape = SHAPES[1];
        assertTestFixture(shape, "expected the second shape");
        const name = `hold-guard-short-break-${tookBatch ? "has" : "lacks"}`;
        const firstGuid = `${name}-guid`;
        const rig = await openHoldRig({
          name,
          firstGuid,
        });
        rig.edit(shape.first);
        await rig.flush();
        await waitFor(() => expect(rig.computer.lane.updates).toHaveLength(1));
        const sentDoc = rig.own(copyOf(rig.seed, rig.clientIds.computer + 91));
        for (const { update } of rig.computer.lane.updates)
          Y.applyUpdate(sentDoc, update);
        const computerDoc = rig.own(
          tookBatch ? sentDoc : copyOf(rig.seed, rig.clientIds.returned),
        );

        rig.dropLane(rig.computer);
        rig.edit(shape.then ?? shape.first);
        rig.reopenLane(rig.computer);
        const takeComputer = await rig.serve(rig.computer, {
          docGuid: firstGuid,
          doc: computerDoc,
          receipt: null,
        });
        await takeComputer();
        const typed = typedTexts(rig, shape, null);
        await waitFor(() => expect(rig.unsynced()).toBe(false));
        expect(rig.sessionCount()).toBe(1);
        expect(rig.held()).toBeNull();
        expect(rig.shownBy()).toBe(COMPUTER_HOST_ID);
        expect(rig.shown()).toEqual(typed);
        expect(bodyOf(rig, computerDoc)).toEqual(typed);
      },
    );
  });
});
