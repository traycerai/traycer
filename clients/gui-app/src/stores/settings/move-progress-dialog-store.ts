import { create } from "zustand";
import type { MoveSheetTarget } from "@/stores/settings/move-sheet-store";

export interface MoveProgressDialogTarget extends MoveSheetTarget {
  /** Keyed by `planId` for one-plan moves so progress survives restarts and dialog close. */
  readonly planId?: string;
  /** Destination name shown in the dialog (defaults to `"Personal"`). */
  readonly destinationLabel?: string;
  /** How many moves the review promised; the finished move says this many were applied. */
  readonly movedCount?: number;
  /**
   * The sharing generation the committed move produced
   * (`newSharingGeneration`, or the plan's generation plus one): the computer
   * has taken the move once its status reads at least this.
   */
  readonly commitGeneration?: number;
  /**
   * A lost move the host answered the cloud committed (a committed conflict
   * reason): it is never read as never committed, whatever the computer reads.
   */
  readonly commitKnown?: boolean;
  /**
   * A lost move's source environment: should the move turn out never to have
   * committed, Settings follows a team's computer back to it.
   */
  readonly sourceEnvironmentId?: string | null;
  /** This lost move to Local recorded Keep local; it is taken back should the move never have committed. */
  readonly keptLocal?: boolean;
  /** Destination kind for detecting completion (defaults to `"personal"`). */
  readonly destinationKind?: "local" | "personal" | "team";
}

/**
 * The move's progress dialog, opened by the move sheet once the computer
 * took the acceptance (or by the one-plan move dialog when execute's answer
 * is lost) and mounted once, app-wide (`EnvironmentSheetsHost`). `target`
 * names the computer that is moving; `null` is closed. Closing it does not
 * stop the move.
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
