import { z } from "zod";
import {
  landingSendsRequestSchema,
  type LandingSendsResponse,
} from "@traycer-clients/shared/landing-send-operations";
import { log } from "../app/logger";
import { loggableError } from "@traycer-clients/shared/platform/desktop-state-fault";
import type {
  LandingDraftCopies,
  LandingSendStore,
} from "../desktop-state/landing-send-store";
import type { PerWindowState } from "../windows/per-window-state";
import {
  RunnerHostEvent,
  RunnerHostSync,
} from "../../ipc-contracts/ipc-channels";

/** Main's copy of every window's landing drafts. */
export type LandingSendWindows = Pick<
  PerWindowState,
  | "hasDurableRecoveryDraft"
  | "removeDeliveredLandingDraft"
  | "canRetireConfirmedLandingDraft"
>;

export interface LandingSendContents {
  readonly id: number;
  on(
    event: "did-navigate" | "render-process-gone" | "destroyed",
    listener: () => void,
  ): unknown;
  removeListener(
    event: "did-navigate" | "render-process-gone" | "destroyed",
    listener: () => void,
  ): unknown;
}

export interface LandingSendsIpcBridge {
  readonly disposeFns: Array<() => void>;
  readonly windowRegistry: {
    records(): readonly { readonly windowId: string }[];
    on(event: "change", listener: () => void): void;
    off(event: "change", listener: () => void): void;
    getRecordByWebContentsId(
      webContentsId: number,
    ): { readonly windowId: string } | null;
  };
  handleSync(
    channel: string,
    compute: (
      event: { readonly sender: LandingSendContents },
      ...args: unknown[]
    ) => unknown,
  ): void;
  fanOut(channel: string, payload: unknown): void;
}

/** Publish draft retirement and chat-send receipts to every window. */
export function registerLandingSendsIpc(
  bridge: LandingSendsIpcBridge,
  store: LandingSendStore,
  windows: LandingSendWindows,
): void {
  const fanOutView = (): void => {
    bridge.fanOut(RunnerHostEvent.landingSendsChange, store.view());
  };
  store.attachWindows(() =>
    bridge.windowRegistry.records().map(({ windowId }) => windowId),
  );
  const observedDocuments = new Map<number, () => void>();
  const observeDocument = (
    contents: LandingSendContents,
    windowId: string,
  ): void => {
    if (observedDocuments.has(contents.id)) return;
    const stop = (): void => {
      contents.removeListener("did-navigate", ended);
      contents.removeListener("render-process-gone", ended);
      contents.removeListener("destroyed", ended);
      observedDocuments.delete(contents.id);
    };
    const ended = (): void => {
      stop();
      store.documentEnded(windowId);
    };
    contents.on("did-navigate", ended);
    contents.on("render-process-gone", ended);
    contents.on("destroyed", ended);
    observedDocuments.set(contents.id, stop);
  };
  const removeDraft = (draftId: string, windowId: string | null): void => {
    windows
      .removeDeliveredLandingDraft(draftId, windowId)
      .catch((error: unknown) => {
        log.warn("[landing-sends] delivered draft not yet removed", {
          error: loggableError(error),
        });
      });
  };
  store.onRetirementRetryCommitted(removeDraft);
  bridge.handleSync(
    RunnerHostSync.landingSends,
    (event, raw, allocationId): LandingSendsResponse => {
      const request = landingSendsRequestSchema.safeParse(raw);
      if (!request.success)
        return { kind: "unavailable", reason: "not a request" };
      const windowId =
        bridge.windowRegistry.getRecordByWebContentsId(event.sender.id)
          ?.windowId ?? null;
      if (windowId === null)
        return { kind: "unavailable", reason: "not a window" };
      observeDocument(event.sender, windowId);
      const first =
        request.data.kind === "author-composer-draft" &&
        request.data.edit.draftId === null;
      const issued = first ? z.uuidv4().safeParse(allocationId) : null;
      if (issued !== null && !issued.success)
        return { kind: "unavailable", reason: "missing first draft ID" };
      const copies: LandingDraftCopies = {
        allocationId: issued?.data,
        canRetireConfirmed: (draftId, accountId, source) =>
          windows.canRetireConfirmedLandingDraft(
            windowId,
            draftId,
            accountId,
            source,
          ),
        recovered: (draftId, fingerprint) =>
          windows.hasDurableRecoveryDraft(windowId, draftId, fingerprint),
      };
      const answer = store.call(request.data, windowId, copies);
      if (answer.delivered !== null) removeDraft(answer.delivered, windowId);
      if (answer.changed) fanOutView();
      return !("view" in answer.response)
        ? answer.response
        : {
            ...answer.response,
            view: store.view() ?? answer.response.view,
          };
    },
  );
  bridge.disposeFns.push(store.onChange(fanOutView));
  let publishedRetirementRevision = store.retirementSnapshot().revision;
  bridge.disposeFns.push(
    store.onRetirementChange(() => {
      const snapshot = store.retirementSnapshot();
      if (snapshot.revision === publishedRetirementRevision) return;
      publishedRetirementRevision = snapshot.revision;
      bridge.fanOut(RunnerHostEvent.landingDraftRetirementsChange, snapshot);
    }),
  );
  const windowsChanged = (): void => {
    store.windowsChanged();
    fanOutView();
  };
  bridge.windowRegistry.on("change", windowsChanged);
  bridge.disposeFns.push(() => {
    bridge.windowRegistry.off("change", windowsChanged);
    for (const stop of observedDocuments.values()) stop();
  });
}
