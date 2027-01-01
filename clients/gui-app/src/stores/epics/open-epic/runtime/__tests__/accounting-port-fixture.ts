/**
 * The ONE `EpicRuntimeAccountingPort` construction site for tests.
 *
 * The explicit return type catches missing required members here so a
 * contract change does not produce errors at every call site.
 *
 * It records rather than no-ops, so a suite that wants to assert on accounting
 * can, and one that does not can ignore `calls` entirely.
 */
import type { EpicRuntimeAccountingPort } from "../epic-runtime-accounting-port";

export interface RecordingAccountingPort extends EpicRuntimeAccountingPort {
  /** Every reporting call, in order, as `member:arg…`. */
  readonly calls: string[];
}

export function createRecordingAccountingPort(): RecordingAccountingPort {
  const calls: string[] = [];
  return {
    calls,
    registerBooks(): void {
      calls.push("registerBooks");
    },
    unregisterBooks(): void {
      calls.push("unregisterBooks");
    },
    settleRootBytes(bytes): void {
      calls.push(`settleRootBytes:${String(bytes)}`);
    },
    chargeRootProvisional(bytes): void {
      calls.push(`chargeRootProvisional:${String(bytes)}`);
    },
    settleReplicaDataBytes(rawBytes, estimatedHeapBytes): void {
      calls.push(
        `settleReplicaDataBytes:${String(rawBytes)}:${String(estimatedHeapBytes)}`,
      );
    },
    settleMainProjectionBytes(): void {},
    settleColdRoomBytes(artifactRoomId, bytes): void {
      calls.push(`settleColdRoomBytes:${artifactRoomId}:${String(bytes)}`);
    },
    settleCommandOverlayBytes(bytes): void {
      calls.push(`settleCommandOverlayBytes:${String(bytes)}`);
    },
    settleHotDocBytes(artifactRoomId, bytes): void {
      calls.push(`settleHotDocBytes:${artifactRoomId}:${String(bytes)}`);
    },
    chargeHotDocProvisional(artifactRoomId, bytes): void {
      calls.push(`chargeHotDocProvisional:${artifactRoomId}:${String(bytes)}`);
    },
    releaseHotDoc(artifactRoomId): void {
      calls.push(`releaseHotDoc:${artifactRoomId}`);
    },
    noteHotDocEvictionDeferred(): void {
      calls.push("noteHotDocEvictionDeferred");
    },
  };
}
