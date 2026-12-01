import { ipcRenderer } from "electron";
import {
  RunnerHostEvent,
  RunnerHostInvoke,
} from "../ipc-contracts/ipc-channels";
import type {
  DraftImageLegacyImport,
  DraftImageList,
  DraftImagePrepare,
  DraftImageRead,
  DraftImageSettled,
  DraftImagesBridge,
  DraftImageWriteOutcome,
} from "../ipc-contracts/draft-image-types";
import { subscribe } from "./subscribe";

export function buildDraftImagesBridge(): DraftImagesBridge {
  return {
    put: (hash, bytes, clearRevision) =>
      ipcRenderer.invoke(
        RunnerHostInvoke.draftImagesPut,
        hash,
        bytes,
        clearRevision,
      ) as Promise<DraftImageWriteOutcome>,
    get: (hash) =>
      ipcRenderer.invoke(
        RunnerHostInvoke.draftImagesGet,
        hash,
      ) as Promise<DraftImageRead>,
    list: () =>
      ipcRenderer.invoke(
        RunnerHostInvoke.draftImagesList,
      ) as Promise<DraftImageList>,
    legacyImport: () =>
      ipcRenderer.invoke(
        RunnerHostInvoke.draftImagesLegacyImport,
      ) as Promise<DraftImageLegacyImport>,
    markImported: (partition, clearRevision) =>
      ipcRenderer.invoke(
        RunnerHostInvoke.draftImagesMarkImported,
        partition,
        clearRevision,
      ) as Promise<DraftImageWriteOutcome>,
    clearCompleted: () =>
      ipcRenderer.invoke(
        RunnerHostInvoke.draftImagesClearCompleted,
      ) as Promise<void>,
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
  };
}
