import { invokeRunnerHost } from "./runner-host-invoke";
import {
  RunnerHostEvent,
  RunnerHostInvoke,
} from "../ipc-contracts/ipc-channels";
import type {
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
      invokeRunnerHost<DraftImageWriteOutcome>(
        RunnerHostInvoke.draftImagesPut,
        hash,
        bytes,
        clearRevision,
      ),
    get: (hash) =>
      invokeRunnerHost<DraftImageRead>(RunnerHostInvoke.draftImagesGet, hash),
    list: () =>
      invokeRunnerHost<DraftImageList>(RunnerHostInvoke.draftImagesList),
    clearCompleted: () =>
      invokeRunnerHost<void>(RunnerHostInvoke.draftImagesClearCompleted),
    collect: () => invokeRunnerHost<void>(RunnerHostInvoke.draftImagesCollect),
    onPrepare: (handler) =>
      subscribe<DraftImagePrepare>(RunnerHostEvent.draftImagesPrepare, handler),
    // Sent in the caller's tick: main must see it before anything the window
    // does afterwards.
    answer: (reply) => {
      void invokeRunnerHost<void>(
        RunnerHostInvoke.draftImagesAnswer,
        reply,
      ).catch(() => undefined);
    },
    onSettled: (handler) =>
      subscribe<DraftImageSettled>(RunnerHostEvent.draftImagesSettled, handler),
  };
}
