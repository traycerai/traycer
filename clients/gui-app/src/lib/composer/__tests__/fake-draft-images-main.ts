/**
 * The desktop main process's draft image store as a renderer test sees it: a
 * map that outlives each module graph, the way main outlives a renderer and
 * Chromium's storage, with the collection poll driven by the test.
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
  readonly blobs: Map<string, Uint8Array>;
  readonly imported: Set<string>;
  readonly answers: DraftImagePrepareReply[];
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
    blobs,
    imported,
    answers,
    prepare: (prepare) => {
      for (const handler of prepareHandlers) handler(prepare);
    },
    settle: (settled) => {
      for (const handler of settledHandlers) handler(settled);
    },
    bridge: {
      put: (hash, bytes) => {
        blobs.set(hash, new Uint8Array(bytes));
        return Promise.resolve();
      },
      get: async (hash) => {
        // Main answers from what it holds when the read arrives.
        const found = blobs.get(hash) ?? null;
        await main.readGate;
        return found;
      },
      list: () =>
        Promise.resolve(
          [...blobs].map(([hash, bytes]) => ({ hash, size: bytes.byteLength })),
        ),
      importedPartitions: () => Promise.resolve([...imported]),
      markImported: (partition) => {
        imported.add(partition);
        return Promise.resolve();
      },
      clear: () => {
        blobs.clear();
        imported.clear();
        return Promise.resolve();
      },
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
      onCleared: () => none,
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
