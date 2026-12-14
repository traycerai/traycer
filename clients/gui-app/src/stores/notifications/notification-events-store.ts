import { recordNotificationClick } from "@/lib/perf/task-open";
import { create } from "zustand";
import { useAuthStore } from "@/stores/auth/auth-store";

export interface NotificationClickEvent {
  readonly payload: unknown;
  readonly receivedAt: number;
  readonly openPopover: boolean;
  /** The account signed in when the click was made, `null` before sign-in
   * has settled. A click held for its feed row is not carried over to another
   * account. */
  readonly userId: string | null;
}

interface NotificationEventsState {
  readonly notificationEvent: NotificationClickEvent | null;
  readonly recordClick: (payload: unknown) => void;
  readonly recordInAppClick: (payload: unknown, receivedAt: number) => void;
  /** Drops `event` once it has been handled, unless a newer click replaced
   * it: a remounted bridge must not handle the same click again. */
  readonly consume: (event: NotificationClickEvent) => void;
  readonly clear: () => void;
}

function signedInUserId(): string | null {
  return useAuthStore.getState().contextMetadata?.userId ?? null;
}

// Sink for native notification-click payloads surfaced by `IRunnerHost`.
// The mounted runtime bridge (`RunnerHostBridges`) subscribes through
// `useNotificationClick` and routes each payload here. The mounted
// `NotificationFocusBridge` then parses `notificationEvent` and drives a
// real TanStack Router navigation so shell-owned code stays out of the
// runner.
//
// `receivedAt` advances on every click so a repeat click of the same
// payload still triggers an observable navigation (the timestamp becomes a
// search param and the routed view re-renders).
export const useNotificationEventsStore = create<NotificationEventsState>(
  (set) => ({
    notificationEvent: null,
    recordClick: (payload) => {
      set({
        notificationEvent: recordNotificationClick({
          payload,
          receivedAt: Date.now(),
          openPopover: true,
          userId: signedInUserId(),
        }),
      });
    },
    recordInAppClick: (payload, receivedAt) => {
      set({
        notificationEvent: recordNotificationClick({
          payload,
          receivedAt,
          openPopover: false,
          userId: signedInUserId(),
        }),
      });
    },
    consume: (event) => {
      set((state) =>
        state.notificationEvent === event ? { notificationEvent: null } : state,
      );
    },
    clear: () => {
      set({ notificationEvent: null });
    },
  }),
);
