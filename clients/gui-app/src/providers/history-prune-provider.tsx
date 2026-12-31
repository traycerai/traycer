import { useEffect, useSyncExternalStore, type ReactNode } from "react";
import {
  getHistoryController,
  isHistoryEntryDead,
  installPruneScheduler,
} from "@/lib/history-navigation";
import type { AppRouter } from "@/router";
import { useWindowsBridgeHydrated } from "@/providers/windows-bridge-context";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useLandingDraftStore } from "@/stores/home/landing-draft-store";

export interface HistoryPruneProviderProps {
  /**
   * Pass the live window router. The registration singleton cannot supply
   * this window's history and pending navigation state. Browser and memory
   * histories have no persistent controller to prune.
   */
  readonly router: AppRouter;
}

/**
 * Wait for canvas and draft hydration and the per-window snapshot.
 * Empty stores would mark live back/forward entries as dead.
 *
 * Why an effect: this is genuine external-store synchronization (a Zustand +
 * controller subscription installed for the component's lifetime), which is the
 * sanctioned use of `useEffect` under the gui-app "You Might Not Need an Effect"
 * bar — not derived state.
 *
 * Lifecycle:
 * - **Install gate**: only after the canvas + landing-draft stores have hydrated
 *   AND the desktop per-window snapshot has been applied at least once. Pruning
 *   before the stores carry their real contents would read every persisted
 *   `/epics/$epicId/$tabId` and `/draft/$draftId` entry as dead and destroy live
 *   back/forward targets.
 * - **Reactive, not eager**: the scheduler prunes in response to canvas/draft
 *   mutations (the same stores `isHistoryEntryDead` consults). A boot stack that
 *   references now-missing epics is reconciled when `EpicTabExistenceReconciler`
 *   closes those tabs — that store write drives the prune.
 * - **Load-free + non-interleaving**: `isLoadInFlight` is derived from the live
 *   router state so a prune never runs while a navigation is loading or
 *   committing; the scheduler itself calls only `controller.prune`, never
 *   `router.load()` (Blocker 1).
 *
 * Renders nothing.
 */
export function HistoryPruneProvider(
  props: HistoryPruneProviderProps,
): ReactNode {
  const { router } = props;
  const storesHydrated = useStoresHydrated();
  const windowsHydrated = useWindowsBridgeHydrated();
  const hydrated = storesHydrated && windowsHydrated;

  useEffect(() => {
    if (!hydrated) return;
    // Sanitize the restored stack before it can service a Back/Forward action.
    // The scheduler below only reacts to future source mutations; without this
    // eager pass, a session-restored dead entry could reach navigation and be
    // treated as an ordinary external route, which would recreate its source tab.
    const controller = getHistoryController(router.history);
    const hasInitialDeadEntry =
      controller !== null &&
      controller
        .getEntries()
        .some(
          (href, index) =>
            index !== controller.getIndex() && isHistoryEntryDead(href),
        );
    // Pending covers the load through React's commit of the route.
    const loading = router.state.status === "pending";
    if (hasInitialDeadEntry && !loading) {
      controller.prune(isHistoryEntryDead);
    }
    return installPruneScheduler({
      getController: () => getHistoryController(router.history),
      subscribeStores: (onChange) => {
        const unsubscribeCanvas = useEpicCanvasStore.subscribe(onChange);
        const unsubscribeDrafts = useLandingDraftStore.subscribe(onChange);
        return () => {
          unsubscribeCanvas();
          unsubscribeDrafts();
        };
      },
      isLoadInFlight: () => router.state.status === "pending",
      // When router hydration is still loading, the eager pass above must not
      // prune mid-navigation. Seed the scheduler instead; it already retries
      // frame-by-frame until idle, then performs this same first sanitation.
      scheduleInitialPrune: hasInitialDeadEntry && loading,
    });
  }, [hydrated, router]);

  return null;
}

function useStoresHydrated(): boolean {
  return useSyncExternalStore(
    subscribeStoreHydration,
    getStoreHydrationSnapshot,
    getStoreHydrationSnapshot,
  );
}

function subscribeStoreHydration(callback: () => void): () => void {
  const unsubscribeCanvas =
    useEpicCanvasStore.persist.onFinishHydration(callback);
  const unsubscribeDrafts =
    useLandingDraftStore.persist.onFinishHydration(callback);
  return () => {
    unsubscribeCanvas();
    unsubscribeDrafts();
  };
}

function getStoreHydrationSnapshot(): boolean {
  return (
    useEpicCanvasStore.persist.hasHydrated() &&
    useLandingDraftStore.persist.hasHydrated()
  );
}
