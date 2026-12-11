import {
  landingDraftContentFingerprint,
  landingSendsRequestSchema,
  landingSendClaimSchema,
  type LandingSendClaimResponse,
  type LandingSendsResponse,
} from "@traycer-clients/shared/landing-send-operations";
import { log } from "../app/logger";
import { loggableError } from "@traycer-clients/shared/platform/desktop-state-fault";
import type {
  LandingDraftCopies,
  LandingSendStore,
} from "../desktop-state/landing-send-store";
import type { UndeliveredSendsStore } from "../desktop-state/undelivered-sends-store";
import type { PerWindowState } from "../windows/per-window-state";
import {
  RunnerHostEvent,
  RunnerHostInvoke,
  RunnerHostSync,
} from "../../ipc-contracts/ipc-channels";

/** Main's copy of every window's landing drafts. */
export type LandingSendWindows = Pick<
  PerWindowState,
  "get" | "hasDurableRecoveryDraft" | "removeDeliveredLandingDraft"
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
  handleInvoke?(
    channel: string,
    compute: (
      event: { readonly sender: LandingSendContents },
      ...args: unknown[]
    ) => unknown,
  ): void;
  safeSendToWindow?(windowId: string, channel: string, payload: unknown): void;
  handleSync(
    channel: string,
    compute: (
      event: { readonly sender: LandingSendContents },
      ...args: unknown[]
    ) => unknown,
  ): void;
  fanOut(channel: string, payload: unknown): void;
}

/**
 * One synchronous channel for the landing sends: a stamp is judged against
 * the sending window's own copy in main, and a confirmed landing removes
 * every copy still as sent before the answer. Every window hears the view
 * after each change.
 */
export function registerLandingSendsIpc(
  bridge: LandingSendsIpcBridge,
  store: LandingSendStore,
  windows: LandingSendWindows,
  undelivered: UndeliveredSendsStore | null,
): void {
  const copies: LandingDraftCopies = {
    recovered: (draftId, fingerprint) =>
      windows.hasDurableRecoveryDraft(draftId, fingerprint),
    fingerprint: (windowId, draftId) => {
      const copy = windows
        .get(windowId)
        .landingDrafts.find((draft) => draft.id === draftId);
      return copy === undefined
        ? null
        : landingDraftContentFingerprint(copy.content);
    },
  };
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
    (event, raw): LandingSendsResponse => {
      const request = landingSendsRequestSchema.safeParse(raw);
      if (!request.success)
        return { kind: "unavailable", reason: "not a request" };
      const windowId =
        bridge.windowRegistry.getRecordByWebContentsId(event.sender.id)
          ?.windowId ?? null;
      if (windowId === null)
        return { kind: "unavailable", reason: "not a window" };
      observeDocument(event.sender, windowId);
      const priorClaims =
        request.data.kind === "settle" && request.data.outcome === "given-up"
          ? store.claimedHandoffs()
          : null;
      const answer = store.call(request.data, windowId, copies);
      if (answer.changed && priorClaims !== null) {
        const remaining = store.claimedHandoffs();
        const removed = [...priorClaims.keys()].filter(
          (key) => !remaining.has(key),
        );
        if (removed.length !== 0)
          bridge.fanOut(RunnerHostEvent.undeliveredSendsChange, removed);
      }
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
  if (undelivered !== null) {
    bridge.handleInvoke?.(
      RunnerHostInvoke.claimLandingSend,
      (event, raw): LandingSendClaimResponse => {
        const request = landingSendClaimSchema.safeParse(raw);
        const windowId = bridge.windowRegistry.getRecordByWebContentsId(
          event.sender.id,
        )?.windowId;
        if (!request.success || windowId === undefined)
          return { kind: "unavailable" };
        observeDocument(event.sender, windowId);
        const answer = store.claim(
          request.data,
          windowId,
          copies,
          (key, value, revision) =>
            undelivered.admitLandingClaim(key, value, revision),
        );
        if (answer.kind === "claimed") {
          fanOutView();
          for (const record of bridge.windowRegistry.records()) {
            if (record.windowId === windowId) continue;
            bridge.safeSendToWindow?.(
              record.windowId,
              RunnerHostEvent.undeliveredSendsChange,
              [request.data.handoff.key],
            );
          }
        }
        return answer;
      },
    );
  }
  let claimSourceReady = store.claimedHandoffsForRead() !== null;
  bridge.disposeFns.push(
    store.onChange(() => {
      fanOutView();
      const ready = store.claimedHandoffsForRead() !== null;
      if (ready !== claimSourceReady) {
        claimSourceReady = ready;
        undelivered?.landingClaimSourceChanged();
      }
    }),
  );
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
