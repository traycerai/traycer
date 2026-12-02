import {
  landingDraftContentFingerprint,
  landingSendsRequestSchema,
  type LandingSendsResponse,
} from "@traycer-clients/shared/landing-send-operations";
import { log } from "../app/logger";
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
  "get" | "removeDeliveredLandingDraft" | "holdsLandingDraft"
>;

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
      event: { readonly sender: { readonly id: number } },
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
): void {
  const copies: LandingDraftCopies = {
    fingerprint: (windowId, draftId) => {
      const copy = windows
        .get(windowId)
        .landingDrafts.find((draft) => draft.id === draftId);
      return copy === undefined
        ? null
        : landingDraftContentFingerprint(copy.content);
    },
    kept: (draftId) => windows.holdsLandingDraft(draftId),
  };
  const fanOutView = (): void => {
    const view = store.view(copies);
    if (view !== null) bridge.fanOut(RunnerHostEvent.landingSendsChange, view);
  };
  store.attachWindows(
    () => bridge.windowRegistry.records().map(({ windowId }) => windowId),
    copies,
  );
  bridge.handleSync(
    RunnerHostSync.landingSends,
    (event, raw): LandingSendsResponse => {
      const request = landingSendsRequestSchema.safeParse(raw);
      if (!request.success)
        return { kind: "unavailable", reason: "not a request" };
      const windowId =
        bridge.windowRegistry.getRecordByWebContentsId(event.sender.id)
          ?.windowId ?? null;
      const answer = store.call(request.data, windowId, copies);
      if (answer.delivered !== null) {
        const { draftId } = answer.delivered;
        // The delivery is on disk: a copy this write misses is never served.
        windows
          .removeDeliveredLandingDraft(answer.delivered, windowId)
          .catch((error: unknown) => {
            log.warn("[landing-sends] delivered draft not yet removed", {
              draftId,
              error,
            });
          });
      }
      if (answer.changed) fanOutView();
      return answer.response.kind === "unavailable"
        ? answer.response
        : {
            ...answer.response,
            view: store.view(copies) ?? answer.response.view,
          };
    },
  );
  bridge.disposeFns.push(store.onChange(fanOutView));
  // A window that closes no longer holds a delivery open: the others hear it
  // final, and retire it.
  const windowsChanged = (): void => {
    store.liveWindowsChanged();
    fanOutView();
  };
  bridge.windowRegistry.on("change", windowsChanged);
  bridge.disposeFns.push(() => {
    bridge.windowRegistry.off("change", windowsChanged);
  });
}
