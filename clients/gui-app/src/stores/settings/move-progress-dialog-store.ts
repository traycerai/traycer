import { create } from "zustand";
import type { MoveSheetTarget } from "@/stores/settings/move-sheet-store";

export interface MoveApplication {
  readonly applied: number;
  readonly total: number;
  readonly failures: readonly { readonly id: string; readonly text: string }[];
}

export interface MoveProgressDialogTarget extends MoveSheetTarget {
  readonly attemptId?: string;
  /** Keyed by `planId` for one-plan moves so progress survives restarts and dialog close. */
  readonly planId?: string;
  /** Destination name shown in the dialog (defaults to `"Personal"`). */
  readonly destinationLabel?: string;
  /** Retain the serving answer after its watcher retires. */
  readonly application?: MoveApplication;
  /** The review count when there is no item report. */
  readonly movedCount?: number;
  /**
   * The sharing generation the committed move produced
   * (`newSharingGeneration`, or the plan's generation plus one): the computer
   * has taken the move once its status reads at least this.
   */
  readonly commitGeneration?: number;
  /** Each press gets its own acceptance even when the plan is reused. */
  readonly acceptanceId?: string;
  /** False when execute's answer was lost before the commit was known. */
  readonly commitKnown?: boolean;
  /** This exact acceptance and its current placement have both been verified. */
  readonly verified?: boolean;
  /** Destination kind for detecting completion (defaults to `"personal"`). */
  readonly destinationKind?: "local" | "personal" | "team";
  /** Destination environment ID from the reviewed plan (`null` for Local). */
  readonly targetEnvironmentId?: string | null;
}

/**
 * A reopened move or the legacy sheet's progress. One-plan reviews keep
 * their own frame. Closing either presentation leaves the watcher running.
 */
interface MoveProgressDialogState {
  readonly target: MoveProgressDialogTarget | null;
  readonly openDialog: (target: MoveProgressDialogTarget) => void;
  readonly closeDialog: () => void;
}

export const useMoveProgressDialogStore = create<MoveProgressDialogState>(
  (set) => ({
    target: null,
    openDialog: (target) => set({ target }),
    closeDialog: () => set({ target: null }),
  }),
);
