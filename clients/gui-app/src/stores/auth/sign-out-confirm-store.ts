import type { QueryClient } from "@tanstack/react-query";
import { create } from "zustand";
import { authMutationKeys } from "@/lib/query-keys/auth-mutation-keys";
import { admitsLocalPlane, useAuthStore } from "@/stores/auth/auth-store";
import { useMobileNavStore } from "@/stores/layout/mobile-nav-store";

interface SignOutService {
  readonly signOut: () => Promise<boolean>;
  readonly signOutAfterRevocation: () => Promise<boolean>;
}

/** The question and its operation outlive the header/shell seat that draws them. */
interface SignOutConfirmState {
  readonly open: boolean;
  readonly operation: keyof SignOutService;
  readonly status: "idle" | "pending" | "failed";
  readonly setOpen: (next: boolean) => void;
  readonly signOut: (
    queryClient: QueryClient,
    auth: SignOutService,
    operation: keyof SignOutService,
  ) => Promise<void>;
}

let sessionGeneration = 0;
let inFlight: Promise<void> | null = null;
let inFlightGeneration = 0;

export const useSignOutConfirmStore = create<SignOutConfirmState>(
  (set, get) => ({
    open: false,
    operation: "signOut",
    status: "idle",
    setOpen: (next) => {
      if (!next && get().status === "pending") return;
      if (next) set({ open: true });
      else set({ open: false, status: "idle" });
    },
    signOut: (queryClient, auth, operationName) => {
      const generation = sessionGeneration;
      if (inFlight !== null) {
        if (inFlightGeneration === generation) return inFlight;
        set({ status: "pending" });
        return inFlight.then(() => {
          if (generation !== sessionGeneration) return;
          return get().signOut(queryClient, auth, operationName);
        });
      }
      inFlightGeneration = generation;
      set({ status: "pending", operation: operationName });
      const mutation = queryClient.getMutationCache().build(queryClient, {
        mutationKey: authMutationKeys.signOut(),
        mutationFn: async () => {
          if (!(await auth[operationName]())) {
            throw new Error("Couldn't sign out. Please try again.");
          }
        },
      });
      const operation = mutation.execute(undefined).then(
        () => {
          if (generation === sessionGeneration) {
            set({ open: false, status: "idle" });
          }
          if (
            generation === sessionGeneration ||
            !admitsLocalPlane(useAuthStore.getState().status)
          ) {
            useMobileNavStore.getState().setOpen(false);
          }
        },
        () => {
          if (generation !== sessionGeneration) return;
          set({
            open: true,
            status: "failed",
          });
        },
      );
      inFlight = operation;
      void operation.finally(() => {
        if (inFlight === operation) inFlight = null;
      });
      return operation;
    },
  }),
);

useAuthStore.subscribe((state, previous) => {
  const sessionEnded =
    !admitsLocalPlane(state.status) ||
    state.profile?.userId !== previous.profile?.userId;
  if (sessionEnded) {
    sessionGeneration += 1;
    useSignOutConfirmStore.setState({
      open: false,
      operation: "signOut",
      status: "idle",
    });
  }
});
