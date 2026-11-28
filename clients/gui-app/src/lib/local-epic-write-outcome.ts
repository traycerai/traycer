import type { EpicWriteCommandIntent } from "@/stores/epics/open-epic/runtime/epic-write-command";
import { HOST_UNKNOWN_OUTCOME_NOTICE } from "@/lib/host/host-write-outcome";

export function epicSessionEndedWriteMessage(reason: string): string {
  return `The epic session ended before the write was answered (${reason})`;
}

export function poolReplacementWriteFailureDetail(): string | null {
  return epicSessionEndedWriteMessage("disposed");
}

/** The worker proved this intent never went through its send gate. */
export class PoolReplacementAbandonedWriteError extends Error {
  constructor() {
    super(poolReplacementWriteFailureDetail() ?? undefined);
    this.name = "PoolReplacementAbandonedWriteError";
  }
}

/** Observation ended without proof that the write applied or failed. */
export class ExpiredEpicWriteOutcomeError extends Error {
  constructor() {
    super(HOST_UNKNOWN_OUTCOME_NOTICE);
    this.name = "ExpiredEpicWriteOutcomeError";
  }
}

export interface PoolReplacementReparentFailure {
  readonly state: "abandoned";
  readonly commandId: string;
  readonly intent: Extract<
    EpicWriteCommandIntent,
    { kind: "reparent-artifact" }
  >;
}
