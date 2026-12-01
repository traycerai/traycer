/**
 * The desktop main process's draft image store as a renderer test sees it: a
 * map that outlives each module graph, the way main outlives a renderer and
 * Chromium's storage, with the collection poll and the clear ledger driven by
 * the test.
 */
import type {
  LegacyImportAnswer,
  LegacyImportRequest,
} from "@traycer-clients/shared/legacy-import";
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
  /** The images the legacy import pinned; its mark is set once any were. */
  readonly pinned: Set<string>;
  /** Main's legacy import of the images, as the desktop-state preload reaches it. */
  readonly importLegacy: (
    request: LegacyImportRequest,
  ) => Promise<LegacyImportAnswer>;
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
  const pinned = new Set<string>();
  const answers: DraftImagePrepareReply[] = [];
  const prepareHandlers: Array<(prepare: DraftImagePrepare) => void> = [];
  const settledHandlers: Array<(settled: DraftImageSettled) => void> = [];
  const none = { dispose: () => undefined };
  const main: FakeDraftImagesMain = {
    readGate: null,
    putGate: null,
    blobs,
    pinned,
    answers,
    importLegacy: (request) => {
      const decided = main.cutoff !== 0 || pinned.size > 0;
      if (request.family !== "images" || request.scan.kind !== "complete")
        return Promise.resolve(
          decided
            ? { kind: "done" }
            : { kind: "kept", revision: main.revision },
        );
      if (!decided && request.scan.batch.hashes.length > 0)
        for (const hash of request.scan.batch.hashes) pinned.add(hash);
      return Promise.resolve(
        main.cutoff !== 0 || pinned.size > 0
          ? { kind: "done" }
          : { kind: "kept", revision: main.revision },
      );
    },
    revision: 0,
    cutoff: 0,
    acceptClear: () => {
      main.revision += 1;
      main.cutoff += 1;
      blobs.clear();
      pinned.clear();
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
    desktopState: { importLegacy: main.importLegacy },
  });
}
