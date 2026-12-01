/**
 * The desktop main process's draft image store as a renderer test sees it: a
 * map that outlives each module graph, the way main outlives a renderer and
 * Chromium's storage, with the collection poll and the clear ledger driven by
 * the test.
 */
import type {
  DraftImagePrepare,
  DraftImagePrepareReply,
  DraftImageSettled,
  DraftImagesBridge,
} from "@traycer-clients/shared/platform/draft-images";

export interface FakeDraftImagesMain {
  readonly bridge: DraftImagesBridge;
  /** While set, every read answers only once it settles. */
  readGate: Promise<void> | null;
  /** While set, every put answers only once it settles; it is decided on arrival. */
  putGate: Promise<void> | null;
  readonly blobs: Map<string, Uint8Array>;
  readonly imported: Set<string>;
  readonly answers: DraftImagePrepareReply[];
  /** The ledger's live clear revision. */
  revision: number;
  /** The last global clear's cutoff; `0` when there never was one. */
  cutoff: number;
  /** Main accepts a clear: the revision moves and every image goes. */
  acceptClear(): void;
  prepare(prepare: DraftImagePrepare): void;
  settle(settled: DraftImageSettled): void;
}

export function fakeDraftImagesMain(): FakeDraftImagesMain {
  const blobs = new Map<string, Uint8Array>();
  const imported = new Set<string>();
  const answers: DraftImagePrepareReply[] = [];
  const prepareHandlers: Array<(prepare: DraftImagePrepare) => void> = [];
  const settledHandlers: Array<(settled: DraftImageSettled) => void> = [];
  const none = { dispose: () => undefined };
  const main: FakeDraftImagesMain = {
    readGate: null,
    putGate: null,
    blobs,
    imported,
    answers,
    revision: 0,
    cutoff: 0,
    acceptClear: () => {
      main.revision += 1;
      main.cutoff += 1;
      blobs.clear();
      imported.clear();
    },
    prepare: (prepare) => {
      for (const handler of prepareHandlers) handler(prepare);
    },
    settle: (settled) => {
      for (const handler of settledHandlers) handler(settled);
    },
    bridge: {
      put: async (hash, bytes, clearRevision) => {
        const outcome =
          clearRevision === main.revision
            ? ({ kind: "stored" } as const)
            : ({ kind: "fenced", revision: main.revision } as const);
        if (outcome.kind === "stored") blobs.set(hash, new Uint8Array(bytes));
        await main.putGate;
        return outcome;
      },
      get: async (hash) => {
        // Main answers from what it holds when the read arrives.
        const read = {
          revision: main.revision,
          bytes: blobs.get(hash) ?? null,
        };
        await main.readGate;
        return read;
      },
      list: () =>
        Promise.resolve({
          revision: main.revision,
          images: [...blobs].map(([hash, bytes]) => ({
            hash,
            size: bytes.byteLength,
          })),
        }),
      legacyImport: () =>
        Promise.resolve(
          main.cutoff === 0
            ? {
                kind: "importable",
                revision: main.revision,
                imported: [...imported],
              }
            : { kind: "retired" },
        ),
      markImported: (partition, clearRevision) => {
        if (clearRevision !== main.revision || main.cutoff !== 0) {
          return Promise.resolve({ kind: "fenced", revision: main.revision });
        }
        imported.add(partition);
        return Promise.resolve({ kind: "stored" });
      },
      clearCompleted: () => Promise.resolve(),
      collect: () => Promise.resolve(),
      onPrepare: (handler) => {
        prepareHandlers.push(handler);
        return none;
      },
      answer: (reply) => {
        answers.push(reply);
      },
      onSettled: (handler) => {
        settledHandlers.push(handler);
        return none;
      },
    },
  };
  return main;
}

/** Makes this runtime a desktop window whose main store is `main`. */
export function installDesktopDraftImages(main: FakeDraftImagesMain): void {
  Reflect.set(globalThis, "runnerHost", {
    windows: { windowId: "window-1" },
    draftImages: main.bridge,
  });
}
