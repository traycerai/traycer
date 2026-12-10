import { create } from "zustand";
import type { EnvironmentMoveProfileResult } from "@traycer/protocol/host/environment-schemas";

/**
 * A Stop whose answer was lost and whose computer's status shows it stopped:
 * the sign-ins it could not keep are said from that status's `stopResults`,
 * once they are no longer pending, by the app-wide watcher
 * (`EnvironmentSheetsHost`). One note per press; the watcher settles it.
 */
export interface StopNote {
  readonly id: number;
  readonly hostId: string;
  /** The press's own lines for these results, as its answer would have said them. */
  readonly lines: (
    results: readonly EnvironmentMoveProfileResult[],
  ) => readonly string[];
}

interface StopNotesState {
  readonly notes: readonly StopNote[];
  readonly add: (note: Omit<StopNote, "id">) => void;
  readonly settle: (note: StopNote) => void;
}

let nextNoteId = 0;

export const useStopNotesStore = create<StopNotesState>((set) => ({
  notes: [],
  add: (note) => {
    nextNoteId += 1;
    const id = nextNoteId;
    set((state) => ({ notes: [...state.notes, { ...note, id }] }));
  },
  settle: (note) =>
    set((state) => ({ notes: state.notes.filter((entry) => entry !== note) })),
}));
