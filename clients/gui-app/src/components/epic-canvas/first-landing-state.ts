import { createContext, use, useCallback } from "react";
import { useStore } from "zustand";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";
import { ScopeContext, useFirstChatHidden } from "./first-chat-pending";

// The first decision may finish without spending the auto-open key. A later
// record can still open a tile, but cannot cover the canvas again.
export const FirstLandingContext = createContext<
  ((id: string | undefined) => void) | null
>(null);
export const LandingInstance = createContext<string | null>(null);

// The automatically placed chat alone may hold its strip. Use the body's
// own cover so a notice, a different selection or a ready chat reveals both.
export function useLandingHeaderHidden(instanceId: string | undefined) {
  const placed = use(LandingInstance);
  return useFirstChatHidden(
    placed !== null && placed === instanceId ? placed : "",
  );
}

export function useLandingHeader(
  instanceId: string | undefined,
  readOnly: boolean,
) {
  const hidden = useLandingHeaderHidden(instanceId);
  return {
    inert: readOnly || hidden,
    className: hidden ? "invisible" : undefined,
  };
}

export function useFirstLanding() {
  const scope = use(ScopeContext);
  return use(FirstLandingContext) !== null && scope?.initial === true;
}

interface LandingReads {
  readonly taskShown: boolean;
  readonly listFailed: boolean;
  readonly listAnswered: boolean;
  readonly handle: OpenEpicStoreHandle;
  readonly awaitingIndex: boolean;
  readonly chatsAnswered: boolean;
  readonly pool: boolean;
  readonly hasPoolAnswer: boolean;
  readonly armInterrupted: boolean | undefined;
  readonly cloudFailures: number;
  readonly fetchingCloud: boolean;
  readonly askingFirstOpenable: boolean;
  readonly fetchingFirstOpenable: boolean;
}

type Decision =
  | { readonly placed: string | undefined }
  | "snapshot"
  | "finished"
  | "no-target"
  | { readonly askFirstOpenable: boolean };

export function useLandingDecision(reads: LandingReads) {
  const finish = use(FirstLandingContext);
  const { handle, taskShown } = reads;
  const reading = useStore(
    handle.store,
    (state) => finish !== null && state.chatRecordListReaders > 0,
  );
  const local = finish !== null && !reads.listAnswered && !reads.listFailed;
  const other =
    finish !== null &&
    !reads.listFailed &&
    (reads.awaitingIndex ||
      (!reads.chatsAnswered &&
        (reads.pool
          ? reads.hasPoolAnswer && !reads.armInterrupted
          : reads.fetchingCloud && reads.cloudFailures === 0)));
  const index =
    finish !== null &&
    (!reads.askingFirstOpenable || reads.fetchingFirstOpenable);
  return useCallback(
    (decision: Decision) => {
      if (!finish) return;
      if (typeof decision === "object" && "placed" in decision)
        return finish(decision.placed);
      if (decision === "snapshot") {
        if (taskShown) finish(undefined);
        return;
      }
      if (decision !== "finished") {
        // A reader registers in layout, between the initial render and this
        // effect. Keep the decision with the records the route actually saw.
        if (
          local &&
          (reading || handle.store.getState().chatRecordListReaders > 0)
        )
          return;
        if (other) return;
        if (typeof decision === "object" && decision.askFirstOpenable && index)
          return;
      }
      finish(undefined);
    },
    [finish, local, reading, handle, other, index, taskShown],
  );
}
