import { createContext, use } from "react";
import { useMaybeEpicStore } from "@/hooks/use-epic-store";
import type { SnapshotFetchError } from "@/stores/epics/open-epic/store";
import { showsTask } from "@/stores/epics/open-epic/task-reload";

export interface SnapshotLoadingContextValue {
  readonly snapshotLoaded: boolean;
  readonly refused?: boolean;
  readonly keepShown?: boolean;
  readonly canvasOwnsFailure?: boolean;
  readonly snapshotFetchError: SnapshotFetchError | null;
}

export const SnapshotLoadingContext =
  createContext<SnapshotLoadingContextValue | null>(null);

export function useSnapshotLoading(): SnapshotLoadingContextValue {
  const ctx = use(SnapshotLoadingContext);
  if (ctx === null) {
    throw new Error(
      "useSnapshotLoading must be used inside <SnapshotLoadingProvider>",
    );
  }
  return ctx;
}

/**
 * Whether a skeleton must give way to the task's content: the task is loaded,
 * or it was shown before and is loading again.
 */
export function useSnapshotShown(): boolean {
  const { snapshotLoaded, keepShown } = useSnapshotLoading();
  return useMaybeEpicStore(showsTask, snapshotLoaded) || keepShown === true;
}
