import { invokeDesktopState } from "./desktop-state-invoke";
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
      invokeDesktopState<DraftImageWriteOutcome>(
        RunnerHostInvoke.draftImagesPut,
        hash,
        bytes,
        clearRevision,
      ),
    get: (hash) =>
      invokeDesktopState<DraftImageRead>(RunnerHostInvoke.draftImagesGet, hash),
    list: () =>
      invokeDesktopState<DraftImageList>(RunnerHostInvoke.draftImagesList),
    legacyImport: () =>
      invokeDesktopState<DraftImageLegacyImport>(
        RunnerHostInvoke.draftImagesLegacyImport,
      ),
    markImported: (partition, clearRevision) =>
      invokeDesktopState<DraftImageWriteOutcome>(
        RunnerHostInvoke.draftImagesMarkImported,
        partition,
        clearRevision,
      ),
    clearCompleted: () =>
      invokeDesktopState<void>(RunnerHostInvoke.draftImagesClearCompleted),
    collect: () =>
      invokeDesktopState<void>(RunnerHostInvoke.draftImagesCollect),
    onPrepare: (handler) =>
      subscribe<DraftImagePrepare>(RunnerHostEvent.draftImagesPrepare, handler),
    // Sent in the caller's tick: main must see it before anything the window
    // does afterwards.
    answer: (reply) => {
      void invokeDesktopState<void>(
        RunnerHostInvoke.draftImagesAnswer,
        reply,
      ).catch(() => undefined);
    },
    onSettled: (handler) =>
      subscribe<DraftImageSettled>(RunnerHostEvent.draftImagesSettled, handler),
  };
}
