// Counting tests (never times) for the history document a store keeps to read
// its owed keys. The store drops it once none of its documents owes work, and
// a later read rebuilds the same bytes.
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup } from "@testing-library/react";
import type * as Y from "yjs";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import {
  edits,
  openReleaseRig,
  prepareHeldBodyReleaseWorld,
  type ReleaseRig,
} from "@/lib/registries/test-support/epic-session-held-body-release-rig";
import { assertTestFixture } from "@/lib/registries/test-support/epic-session-pool-test-support";
import {
  AcknowledgedBodyCutReader,
  type SequentialRendererCut,
} from "@/stores/epics/open-epic/runtime/worker/renderer-body-cut";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";

type ReadArgs = Parameters<AcknowledgedBodyCutReader["capture"]>;
interface Read {
  readonly reader: AcknowledgedBodyCutReader;
  readonly args: ReadArgs;
  readonly cut: SequentialRendererCut;
  /** The history document the read was made on. */
  readonly doc: Y.Doc;
}

// Every read of an owed key, in order, with the document it was made on: the
// one document a read encodes.
const reads: Read[] = [];
let encodedDuringRead: Y.Doc[] | null = null;
vi.mock("yjs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("yjs")>();
  return {
    ...actual,
    encodeStateAsUpdate: (doc: Y.Doc, vector: Uint8Array | undefined) => {
      encodedDuringRead?.push(doc);
      return actual.encodeStateAsUpdate(doc, vector);
    },
  };
});
vi.mock(
  "@/stores/epics/open-epic/runtime/worker/renderer-body-cut",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@/stores/epics/open-epic/runtime/worker/renderer-body-cut")
      >();
    class WatchedReader extends actual.AcknowledgedBodyCutReader {
      override capture(...args: ReadArgs): SequentialRendererCut {
        const encoded: Y.Doc[] = [];
        encodedDuringRead = encoded;
        try {
          const cut = super.capture(...args);
          const doc = encoded.at(-1);
          assertTestFixture(doc, "expected the read's history document");
          reads.push({ reader: this, args, cut, doc });
          return cut;
        } finally {
          encodedDuringRead = null;
        }
      }
    }
    return { ...actual, AcknowledgedBodyCutReader: WatchedReader };
  },
);

let restoreWorld: (() => void) | null = null;
beforeEach(() => {
  restoreWorld = prepareHeldBodyReleaseWorld();
});
afterEach(() => {
  reads.length = 0;
  cleanup();
  restoreWorld?.();
  restoreWorld = null;
});

/** The window on the pool, with a second document open beside the first. */
async function openOnPool(name: string) {
  const rig = await openReleaseRig({
    name,
    paragraphs: ["published words"],
    companionParagraphs: ["companion words"],
    minors: { pool: 5, computer: 5 },
    staysOnComputer: false,
  });
  const store = __getOpenEpicRegistryForTests().peek(`epic-${name}`);
  assertTestFixture(store, "expected the window's store on the pool");
  return { rig, store };
}

/** The store reads the document's owed keys, as a carry from it does. */
async function readOwed(
  store: OpenEpicStoreHandle,
  artifactId: string,
): Promise<Read> {
  const cuts = store.readOwedBodyCuts?.(artifactId) ?? [];
  expect(cuts, "keys owed when the store reads them").not.toHaveLength(0);
  const pin = store.pinBodyCarry?.(new AbortController().signal, {
    artifactId,
    cuts,
  });
  assertTestFixture(pin, "expected the store to read its owed keys");
  await pin.manifest;
  const read = reads.at(-1);
  assertTestFixture(read, "expected a read of the owed key");
  return read;
}

/**
 * Two keys, each read while owed and then answered. Returns both reads and
 * whether the first read's document was released by the first answer.
 */
async function twoAnsweredKeys(rig: ReleaseRig, store: OpenEpicStoreHandle) {
  await rig.type(edits.append(0, "a1"));
  const first = await readOwed(store, rig.artifactId);
  await rig.poolAnswers(undefined, undefined);
  const releasedByAnswer = first.doc.isDestroyed;
  await rig.type(edits.append(0, "a2"));
  const second = await readOwed(store, rig.artifactId);
  expect(second.reader, "both reads are the store's").toBe(first.reader);
  await rig.poolAnswers(undefined, undefined);
  return { first, second, releasedByAnswer };
}

/** The same reads through a reader that is never released. */
function readThroughKeptReader(
  reads: readonly Read[],
): SequentialRendererCut[] {
  const kept = new AcknowledgedBodyCutReader();
  try {
    return reads.map(({ args }) => kept.capture(...args));
  } finally {
    kept.destroy();
  }
}

it("drops the store's history document when no document owes work and rebuilds the same bytes", async () => {
  const { rig, store } = await openOnPool("reader-release-drained");
  const { first, second, releasedByAnswer } = await twoAnsweredKeys(rig, store);
  expect(releasedByAnswer, "the answer drained the last owed work").toBe(true);
  expect(second.doc, "the next read rebuilt a document").not.toBe(first.doc);
  expect(second.doc.isDestroyed, "released after the second answer").toBe(true);
  const [, kept] = readThroughKeptReader([first, second]);
  expect(second.cut.baseUpdate).toEqual(kept.baseUpdate);
  expect(second.cut.localUpdate).toEqual(kept.localUpdate);
  expect(rig.snapshot()).toMatchObject({
    shown: ["published words a1 a2"],
    unsynced: false,
  });
});

it("keeps the store's history document while another document still owes work", async () => {
  const { rig, store } = await openOnPool("reader-release-companion");
  const companion = rig.companionArtifactId;
  assertTestFixture(companion, "expected the second document");
  const fragment = store.store.getState().getArtifactFragment(companion);
  assertTestFixture(fragment, "expected the second document's body");
  // The pool never answers the second document, so its key stays owed.
  edits.append(0, "c1")(fragment);
  const { second, releasedByAnswer } = await twoAnsweredKeys(rig, store);
  expect(store.readOwedBodyCuts?.(companion)).not.toHaveLength(0);
  expect(releasedByAnswer, "kept while the second document owes a key").toBe(
    false,
  );
  expect(second.doc.isDestroyed).toBe(false);
});
