import { DESKTOP_STATE_FAULT_LOG_EVERY } from "@traycer-clients/shared/platform/desktop-state-fault";
import { webContents as electronWebContents } from "electron";
import type { Event, WebContents } from "electron";
import { log } from "../app/logger";
import {
  RunnerHostEvent,
  RunnerHostInvoke,
} from "../../ipc-contracts/ipc-channels";
import type { DraftImageSettled } from "../../ipc-contracts/draft-image-types";
import type { DraftImageStore } from "../draft-images/draft-image-store";
import { DraftImageRootPolls } from "../draft-images/draft-image-root-polls";
import {
  parseDraftImageBytes,
  parseDraftImagePrepareReply,
} from "./ipc-parsers";

function parseClearRevision(value: unknown): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    throw new Error("draft image clear revision must be a whole number");
  }
  return value;
}

/** What a draft images invoke handler reads from its event. */
interface DraftImagesInvokeEvent {
  readonly sender: { readonly id?: unknown; readonly mainFrame: unknown };
  readonly senderFrame: unknown;
}

/** The parts of `RunnerIpcBridge` this surface uses. */
export interface DraftImagesIpcBridge {
  readonly windowRegistry: {
    records(): readonly {
      readonly windowId: string;
      readonly webContentsId: number;
    }[];
    on(event: "change", listener: () => void): void;
    off(event: "change", listener: () => void): void;
  };
  readonly disposeFns: Array<() => void>;
  handleInvoke(
    channel: string,
    handler: (event: DraftImagesInvokeEvent, ...args: unknown[]) => unknown,
  ): void;
  resolveSenderWindowId(event: DraftImagesInvokeEvent): string | null;
  safeSendToWindow(
    windowId: string,
    channel: string,
    payload: unknown,
  ): boolean;
  fanOut(channel: string, payload: unknown): void;
}

/** How long a window has to answer a collection poll before the pass holds. */
const POLL_TIMEOUT_MS = 10_000;

export function registerDraftImagesIpc(
  bridge: DraftImagesIpcBridge,
  store: DraftImageStore,
): void {
  const polls = new DraftImageRootPolls({
    windows: () =>
      bridge.windowRegistry.records().map((record) => ({
        windowId: record.windowId,
        send: (prepare) =>
          bridge.safeSendToWindow(
            record.windowId,
            RunnerHostEvent.draftImagesPrepare,
            prepare,
          ),
      })),
    timeoutMs: POLL_TIMEOUT_MS,
    schedule: (delayMs, callback) => {
      const timer = setTimeout(callback, delayMs);
      return { cancel: () => clearTimeout(timer) };
    },
  });

  // A pass is valid only for the documents it asked: a window opening or
  // closing, or a document navigating away or crashing, abandons it.
  const observed = new Map<string, () => void>();
  let liveWindowIds = "";
  const observeWindows = (): void => {
    const records = bridge.windowRegistry.records();
    const ids = records
      .map((record) => record.windowId)
      .sort()
      .join("\n");
    if (ids !== liveWindowIds) {
      liveWindowIds = ids;
      polls.windowsChanged();
    }
    const live = new Set(records.map((record) => record.windowId));
    for (const [windowId, stop] of observed) {
      if (live.has(windowId)) continue;
      stop();
      observed.delete(windowId);
    }
    for (const record of records) {
      if (observed.has(record.windowId)) continue;
      const contents = electronWebContents.fromId(record.webContentsId);
      if (contents === undefined) continue;
      observed.set(record.windowId, observeDocument(contents, polls));
    }
  };
  observeWindows();
  bridge.windowRegistry.on("change", observeWindows);
  bridge.disposeFns.push(() => {
    bridge.windowRegistry.off("change", observeWindows);
    for (const stop of observed.values()) stop();
    observed.clear();
    polls.windowsChanged();
  });

  bridge.handleInvoke(
    RunnerHostInvoke.draftImagesPut,
    (_event, hash, bytes, clearRevision) =>
      store.put(
        hash,
        parseDraftImageBytes(bytes),
        parseClearRevision(clearRevision),
      ),
  );
  bridge.handleInvoke(RunnerHostInvoke.draftImagesGet, (_event, hash) =>
    store.get(hash),
  );
  bridge.handleInvoke(RunnerHostInvoke.draftImagesList, () => store.list());
  bridge.handleInvoke(RunnerHostInvoke.draftImagesLegacyImport, () =>
    store.legacyImport(),
  );
  bridge.handleInvoke(
    RunnerHostInvoke.draftImagesMarkImported,
    (_event, partition, clearRevision) => {
      if (typeof partition !== "string" || partition.length === 0) {
        throw new Error("draft image partition must be a non-empty string");
      }
      return store.markImported(partition, parseClearRevision(clearRevision));
    },
  );
  bridge.handleInvoke(RunnerHostInvoke.draftImagesClearCompleted, () =>
    store.clearCompleted(),
  );
  let collectionHold: { readonly reason: string; retries: number } | null =
    null;
  bridge.handleInvoke(RunnerHostInvoke.draftImagesCollect, async () => {
    const pass: { id: number | null } = { id: null };
    let collected: readonly string[] = [];
    try {
      const outcome = await store.collect((candidates) => {
        const opened = polls.open(candidates);
        pass.id = opened.id;
        return opened.result;
      });
      if (outcome.kind === "held") {
        if (
          outcome.reason !== "busy" &&
          outcome.reason !== "roots unreadable"
        ) {
          if (collectionHold?.reason !== outcome.reason) {
            collectionHold = { reason: outcome.reason, retries: 0 };
            log.info("[draft-images] collection held", {
              reason: outcome.reason,
            });
          } else {
            collectionHold.retries += 1;
            if (collectionHold.retries % DESKTOP_STATE_FAULT_LOG_EVERY === 0)
              log.info("[draft-images] collection still held", {
                ...collectionHold,
              });
          }
        }
      } else {
        if (collectionHold !== null) {
          collectionHold = null;
          log.info("[draft-images] collection available again", null);
        }
        collected = outcome.hashes;
      }
    } finally {
      // Each window reports present again what this pass asked it to stop
      // reporting, less what the pass deleted; a pass that failed deleted
      // nothing it did not report.
      if (pass.id !== null) {
        const settled: DraftImageSettled = { id: pass.id, collected };
        bridge.fanOut(RunnerHostEvent.draftImagesSettled, settled);
      }
    }
  });
  bridge.handleInvoke(RunnerHostInvoke.draftImagesAnswer, (event, payload) => {
    const windowId = bridge.resolveSenderWindowId(event);
    if (windowId === null) return;
    // Only the window's current main frame speaks for it.
    if (event.senderFrame !== event.sender.mainFrame) return;
    polls.answer(windowId, parseDraftImagePrepareReply(payload));
  });
}

function observeDocument(
  contents: WebContents,
  polls: DraftImageRootPolls,
): () => void {
  const lost = (): void => polls.windowsChanged();
  const navigate = (
    _event: Event,
    _url: string,
    isInPlace: boolean,
    isMainFrame: boolean,
  ): void => {
    if (isMainFrame && !isInPlace) lost();
  };
  contents.on("render-process-gone", lost);
  contents.on("did-start-navigation", navigate);
  contents.on("destroyed", lost);
  return () => {
    if (contents.isDestroyed()) return;
    contents.removeListener("render-process-gone", lost);
    contents.removeListener("did-start-navigation", navigate);
    contents.removeListener("destroyed", lost);
  };
}
