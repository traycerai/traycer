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

// The landing surface can outlive its active route effects.
interface RememberedLandingFocus {
  readonly passed: ReadonlySet<string>;
  readonly pass: (id: string) => void;
}

export const RememberedLandingFocusContext =
  createContext<RememberedLandingFocus | null>(null);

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
  readonly passRememberedFocus?: () => void;
}

type Decision =
  | { readonly placed: string | undefined }
  | "snapshot"
  | "finished"
  | "no-target"
  | { readonly askFirstOpenable: boolean };

const NO_COVER_TO_FINISH = () => undefined;

export function useLandingDecision(reads: LandingReads) {
  const cover = use(FirstLandingContext);
  const finish = cover ?? NO_COVER_TO_FINISH;
  const { handle, taskShown, passRememberedFocus } = reads;
  const reading = useStore(
    handle.store,
    (state) => cover !== null && state.chatRecordListReaders > 0,
  );
  const local = !reads.listAnswered && !reads.listFailed;
  const other =
    !reads.listFailed &&
    (reads.awaitingIndex ||
      (!reads.chatsAnswered &&
        (reads.pool
          ? reads.hasPoolAnswer && !reads.armInterrupted
          : reads.fetchingCloud && reads.cloudFailures === 0)));
  const index =
    cover !== null &&
    (!reads.askingFirstOpenable || reads.fetchingFirstOpenable);
  const waits = useCallback(
    (asksFirstOpenable: boolean) =>
      other ||
      (asksFirstOpenable && index) ||
      // A reader registers in layout, between render and the decision.
      (local && (reading || handle.store.getState().chatRecordListReaders > 0)),
    [other, index, local, reading, handle],
  );
  return useCallback(
    (decision: Decision) => {
      if (decision === "snapshot") {
        if (taskShown) finish(undefined);
        return;
      }
      if (decision === "finished") return finish(undefined);
      if (typeof decision === "object" && "placed" in decision) {
        passRememberedFocus?.();
        return finish(decision.placed);
      }

      // Choosing to ask for the first openable artifact passes the remembered
      // candidate now, even though the question can keep the cover up.
      const asksFirstOpenable =
        typeof decision === "object" && decision.askFirstOpenable;
      if (asksFirstOpenable) passRememberedFocus?.();
      if (waits(asksFirstOpenable)) return;
      if (decision === "no-target") passRememberedFocus?.();
      finish(undefined);
    },
    [finish, waits, taskShown, passRememberedFocus],
  );
}
