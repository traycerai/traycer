import type { EpicMigrationPhase } from "@traycer/protocol/host/epic/subscribe";
import type { EpicMigrationSlice } from "@/stores/epics/open-epic/store";

export const MIGRATION_STEPS: readonly EpicMigrationPhase[] = [
  "prepare",
  "upload",
  "finalize",
];
export const STEP_LABELS: Record<EpicMigrationPhase, string> = {
  prepare: "Prepare",
  upload: "Upload data",
  finalize: "Finalize",
};

/** How far a migration is. */
export interface WaitProgress {
  readonly step: EpicMigrationPhase;
  /** How much of the upload is done. `null` in the other steps, and until known. */
  readonly percent: number | null;
}

export const FIRST_STEP: WaitProgress = { step: "prepare", percent: null };

export function progressOf(
  migration: Pick<EpicMigrationSlice, "phase" | "chunksDone" | "chunksTotal">,
): WaitProgress {
  const { phase, chunksDone, chunksTotal } = migration;
  return {
    step: phase ?? "prepare",
    percent:
      phase === "upload" && chunksTotal > 0
        ? Math.min(100, Math.round((chunksDone / chunksTotal) * 100))
        : null,
  };
}

export function furthest(a: WaitProgress, b: WaitProgress): WaitProgress {
  const ahead =
    MIGRATION_STEPS.indexOf(b.step) - MIGRATION_STEPS.indexOf(a.step);
  if (ahead !== 0) return ahead > 0 ? b : a;
  return (b.percent ?? 0) > (a.percent ?? 0) ? b : a;
}
