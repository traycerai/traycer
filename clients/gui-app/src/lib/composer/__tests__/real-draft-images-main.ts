/**
 * The desktop main process's real draft image store, as a renderer test
 * reaches it through the preload: a `DraftImageStore` over a folder, fenced by
 * the real `DesktopStateService` ledger, and a bridge whose replies a test can
 * hold in transit.
 */
import { join } from "node:path";
import type { DraftImagesBridge } from "@traycer-clients/shared/platform/draft-images";
import type {
  LegacyImportAnswer,
  LegacyImportRequest,
} from "@traycer-clients/shared/legacy-import";
import { imagesLegacyApplier } from "../../../../../desktop/src/electron-main/desktop-state/legacy-appliers";
import {
  systemDesktopStateClock,
  type DesktopStateService,
} from "../../../../../desktop/src/electron-main/desktop-state/desktop-state-service";
import {
  DRAFT_IMAGES_DIRECTORY_NAME,
  DraftImageStore,
} from "../../../../../desktop/src/electron-main/draft-images/draft-image-store";

export interface RealDraftImagesMain {
  readonly store: DraftImageStore;
  readonly bridge: DraftImagesBridge;
  /** Main's legacy import, as the desktop-state preload reaches it. */
  readonly importLegacy: (
    request: LegacyImportRequest,
  ) => Promise<LegacyImportAnswer>;
  readonly directory: string;
  /** While set, a get's reply waits for it after main has answered. */
  heldGet: Promise<void> | null;
  /** While set, a put's reply waits for it after main has answered. */
  heldPut: Promise<void> | null;
  /** While set, the next legacy images status is decided at once and answered once it settles. */
  holdNextLegacyImport: Promise<void> | null;
  /** How many gets and puts main has answered, replies held or not. */
  readonly answered: { gets: number; puts: number };
}

/** Main's image store under `stateDirectory`, as desktop startup builds it. */
export async function realDraftImagesMain(
  stateDirectory: string,
  service: DesktopStateService,
): Promise<RealDraftImagesMain> {
  const directory = join(stateDirectory, DRAFT_IMAGES_DIRECTORY_NAME);
  const store = new DraftImageStore({
    directory,
    logger: { info: () => undefined, warn: () => undefined },
    ledger: service,
    clock: systemDesktopStateClock,
  });
  await store.load();
  // As desktop startup registers it.
  service.registerLegacyFamily("images", imagesLegacyApplier(store));
  const none = { dispose: () => undefined };
  const main: RealDraftImagesMain = {
    store,
    directory,
    heldGet: null,
    heldPut: null,
    holdNextLegacyImport: null,
    answered: { gets: 0, puts: 0 },
    importLegacy: async (request) => {
      const held =
        request.family === "images" ? main.holdNextLegacyImport : null;
      if (held !== null) main.holdNextLegacyImport = null;
      const answer = await service.importLegacy(request);
      await held;
      return answer;
    },
    bridge: {
      put: async (hash, bytes, clearRevision) => {
        const outcome = await store.put(hash, bytes, clearRevision);
        main.answered.puts += 1;
        await main.heldPut;
        return outcome;
      },
      get: async (hash) => {
        const read = await store.get(hash);
        main.answered.gets += 1;
        await main.heldGet;
        return {
          revision: read.revision,
          bytes: read.bytes === null ? null : new Uint8Array(read.bytes),
        };
      },
      list: () => store.list(),
      clearCompleted: () => store.clearCompleted(),
      collect: () => Promise.resolve(),
      onPrepare: () => none,
      answer: () => undefined,
      onSettled: () => none,
    },
  };
  return main;
}

/** Makes this runtime desktop window `windowId`, whose main image store is `main`. */
export function installRealDraftImages(
  main: RealDraftImagesMain,
  windowId: string,
): void {
  Reflect.set(globalThis, "runnerHost", {
    windows: { windowId },
    draftImages: main.bridge,
    desktopState: { importLegacy: main.importLegacy },
  });
}
