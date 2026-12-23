// Counting tests (never times) for the history document a store keeps to read
// its owed keys. The store drops it once none of its documents owes work, and
// a later read rebuilds the same bytes.
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup } from "@testing-library/react";
import type * as Y from "yjs";
import {
  __setEpicRuntimeWorkerFactoryForTests,
  getEpicRuntimeWorkerFactoryOverride,
} from "@/lib/registries/epic-runtime-worker-factory-slot";
import {
  isMainToWorkerFrame,
  isWorkerToMainFrame,
} from "@traycer-clients/shared/replica-runtime/worker/bridge-protocol";
import type { BridgeMessageEventLike } from "@traycer-clients/shared/replica-runtime/worker/bridge-transports";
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

/** The window on the pool, with a second document open beside the first when
 * `companion` is set. */
async function openOnPool(name: string, companion: boolean) {
  const rig = await openReleaseRig({
    name,
    paragraphs: ["published words"],
    ...(companion ? { companionParagraphs: ["companion words"] } : {}),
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

it("drops the store's history document when no document owes work", async () => {
  const { rig, store } = await openOnPool("reader-release-drained", false);
  const { second, releasedByAnswer } = await twoAnsweredKeys(rig, store);
  expect(releasedByAnswer, "the answer drained the last owed work").toBe(true);
  expect(second.doc.isDestroyed, "released after the second answer").toBe(true);
  expect(rig.snapshot()).toMatchObject({
    shown: ["published words a1 a2"],
    unsynced: false,
  });
});

it("keeps the store's history document while another document still owes work", async () => {
  const { rig, store } = await openOnPool("reader-release-companion", true);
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

/** Holds the next prepare result of a carry; resolves with what lets it in. */
function holdNextPrepare(): Promise<() => void> {
  const spawn = getEpicRuntimeWorkerFactoryOverride();
  assertTestFixture(spawn, "expected an installed worker factory");
  return new Promise((resolve) => {
    let held = false;
    __setEpicRuntimeWorkerFactoryForTests(() => {
      const worker = spawn();
      const prepared = new Set<number>();
      return {
        ...worker,
        postMessage: (message, transfer) => {
          worker.postMessage(message, transfer);
          if (
            isMainToWorkerFrame(message) &&
            message.frame === "call" &&
            message.call.kind === "body/accept-carry" &&
            message.call.request.admission === "prepare"
          )
            prepared.add(message.callId);
        },
        addEventListener: (type, listener) => {
          worker.addEventListener(type, (event: BridgeMessageEventLike) => {
            const frame = event.data;
            if (
              !held &&
              isWorkerToMainFrame(frame) &&
              frame.frame === "result" &&
              prepared.has(frame.callId)
            ) {
              held = true;
              resolve(() => listener(event));
              return;
            }
            listener(event);
          });
        },
      };
    });
  });
}

it("rebuilds the history document after a release with keys owed, and reads the same bytes", async () => {
  const { rig, store } = await openOnPool("reader-release-owed", false);
  await rig.type(edits.append(0, "a1"));
  const first = await readOwed(store, rig.artifactId);
  rig.typeWithoutSending(edits.append(0, "a2"));
  const owed = store.readOwedBodyCuts?.(rig.artifactId) ?? [];
  expect(owed, "a1 and a2 are owed").toHaveLength(2);
  const before = reads.length;
  const prepared = holdNextPrepare();
  await rig.poolLeaves();
  await rig.computerSeeds({
    paragraphs: ["published words"],
    position: 71,
    makeBody: undefined,
  });
  // The successor has read the pool store's owed keys; none is acknowledged.
  const letIn = await prepared;
  expect(first.doc.isDestroyed, "released with the keys owed").toBe(true);
  expect(
    owed.every((cut) => cut.isOwed()),
    "a1 and a2 are still owed by the pool store",
  ).toBe(true);
  const after = reads.slice(before);
  expect(after, "one read after the release, on one new document").toHaveLength(
    1,
  );
  const [second] = after;
  assertTestFixture(second, "expected the read after the release");
  expect(second.reader, "the pool store's reader").toBe(first.reader);
  expect(second.doc, "a rebuilt document").not.toBe(first.doc);
  const kept = new AcknowledgedBodyCutReader();
  try {
    const [keptFirst, keptSecond] = [first, second].map(({ args }) =>
      kept.capture(...args),
    );
    expect(second.cut.baseUpdate).toEqual(keptSecond.baseUpdate);
    expect(second.cut.localUpdate).toEqual(keptSecond.localUpdate);
    expect(keptFirst.localUpdate).toEqual(first.cut.localUpdate);
    expect(
      reads.at(-1)?.doc,
      "the kept reader's second read continued its first document",
    ).toBe(reads.at(-2)?.doc);
  } finally {
    kept.destroy();
  }
  letIn();
  await rig.reaches({ text: ["published words a1 a2"], order: "exact" });
  expect(rig.snapshot().unsynced).toBe(false);
});
