import { ipcRenderer } from "electron";
import {
  RunnerHostEvent,
  RunnerHostInvoke,
} from "../ipc-contracts/ipc-channels";
import type {
  DraftImageListing,
  DraftImagePrepare,
  DraftImageSettled,
  DraftImagesBridge,
} from "../ipc-contracts/draft-image-types";
import { subscribe } from "./subscribe";

export function buildDraftImagesBridge(): DraftImagesBridge {
  return {
    put: (hash, bytes) =>
      ipcRenderer.invoke(
        RunnerHostInvoke.draftImagesPut,
        hash,
        bytes,
      ) as Promise<void>,
    get: (hash) =>
      ipcRenderer.invoke(
        RunnerHostInvoke.draftImagesGet,
        hash,
      ) as Promise<Uint8Array | null>,
    list: () =>
      ipcRenderer.invoke(RunnerHostInvoke.draftImagesList) as Promise<
        readonly DraftImageListing[]
      >,
    importedPartitions: () =>
      ipcRenderer.invoke(
        RunnerHostInvoke.draftImagesImportedPartitions,
      ) as Promise<readonly string[]>,
    markImported: (partition) =>
      ipcRenderer.invoke(
        RunnerHostInvoke.draftImagesMarkImported,
        partition,
      ) as Promise<void>,
    clear: () =>
      ipcRenderer.invoke(RunnerHostInvoke.draftImagesClear) as Promise<void>,
    collect: () =>
      ipcRenderer.invoke(RunnerHostInvoke.draftImagesCollect) as Promise<void>,
    onPrepare: (handler) =>
      subscribe<DraftImagePrepare>(RunnerHostEvent.draftImagesPrepare, handler),
    // Sent in the caller's tick: main must see it before anything the window
    // does afterwards.
    answer: (reply) => {
      void ipcRenderer
        .invoke(RunnerHostInvoke.draftImagesAnswer, reply)
        .catch(() => undefined);
    },
    onSettled: (handler) =>
      subscribe<DraftImageSettled>(RunnerHostEvent.draftImagesSettled, handler),
    onCleared: (handler) =>
      subscribe<null>(RunnerHostEvent.draftImagesCleared, () => handler()),
  };
}
