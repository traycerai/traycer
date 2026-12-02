import {
  landingDraftContentFingerprint,
  landingSendsRequestSchema,
  type LandingSendsResponse,
} from "@traycer-clients/shared/landing-send-operations";
import { log } from "../app/logger";
import type { LandingSendStore } from "../desktop-state/landing-send-store";
import type { PerWindowState } from "../windows/per-window-state";
import {
  RunnerHostEvent,
  RunnerHostSync,
} from "../../ipc-contracts/ipc-channels";

/** Main's copy of every window's landing drafts. */
export type LandingSendWindows = Pick<
  PerWindowState,
  "get" | "removeDeliveredLandingDraft"
>;

export interface LandingSendsIpcBridge {
  readonly disposeFns: Array<() => void>;
  readonly windowRegistry: {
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
 * every copy still as sent before the answer. Every window hears the stamps
 * after each change.
 */
export function registerLandingSendsIpc(
  bridge: LandingSendsIpcBridge,
  store: LandingSendStore,
  windows: LandingSendWindows,
): void {
  bridge.handleSync(
    RunnerHostSync.landingSends,
    (event, raw): LandingSendsResponse => {
      const request = landingSendsRequestSchema.safeParse(raw);
      if (!request.success)
        return { kind: "unavailable", reason: "not a request" };
      const windowId =
        bridge.windowRegistry.getRecordByWebContentsId(event.sender.id)
          ?.windowId ?? null;
      const answer = store.call(request.data, windowId, (owner, draftId) => {
        const copy = windows
          .get(owner)
          .landingDrafts.find((draft) => draft.id === draftId);
        return copy === undefined
          ? null
          : landingDraftContentFingerprint(copy.content);
      });
      if (answer.delivered !== null) {
        const { draftId, fingerprint } = answer.delivered;
        // The delivery is on disk: a copy this write misses is never served.
        windows
          .removeDeliveredLandingDraft(draftId, fingerprint)
          .catch((error: unknown) => {
            log.warn("[landing-sends] delivered draft not yet removed", {
              draftId,
              error,
            });
          });
      }
      if (answer.changed && "stamps" in answer.response)
        bridge.fanOut(
          RunnerHostEvent.landingSendsChange,
          answer.response.stamps,
        );
      return answer.response;
    },
  );
  bridge.disposeFns.push(
    store.onChange((stamps) => {
      bridge.fanOut(RunnerHostEvent.landingSendsChange, stamps);
    }),
  );
}
