import {
  landingDraftContentFingerprint,
  landingSendsRequestSchema,
  type LandingSendsResponse,
} from "@traycer-clients/shared/landing-send-operations";
import { log } from "../app/logger";
import { loggableError } from "../desktop-state/loggable-error";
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
  | "get"
  | "removeDeliveredLandingDraft"
  | "holdsLandingDraft"
  | "onLandingCopiesChanged"
  | "on"
  | "off"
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
  // Which deliveries each window last heard as kept.
  let keptHeard = "";
  const keptOf = (): string =>
    (store.view(copies)?.deliveries ?? [])
      .map(({ revision, kept }) => `${revision}:${kept}`)
      .join(",");
  const fanOutView = (): void => {
    const view = store.view(copies);
    if (view === null) return;
    keptHeard = keptOf();
    bridge.fanOut(RunnerHostEvent.landingSendsChange, view);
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
              error: loggableError(error),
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
    store.windowsChanged();
    fanOutView();
  };
  bridge.windowRegistry.on("change", windowsChanged);
  // A window that lets its edited copy of a delivered draft go leaves the
  // delivery unkept: the others hear it, and retire it once final.
  const copiesChanged = (): void => {
    if (keptOf() !== keptHeard) windowsChanged();
  };
  windows.on("change", copiesChanged);
  // A pending stash stage settling changes what a window may hold, with no
  // row of any window changing.
  const stopCopies = windows.onLandingCopiesChanged(copiesChanged);
  bridge.disposeFns.push(() => {
    stopCopies();
    bridge.windowRegistry.off("change", windowsChanged);
    windows.off("change", copiesChanged);
  });
}
