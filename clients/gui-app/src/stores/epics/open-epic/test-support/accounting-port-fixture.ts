/**
 * A recording {@link EpicRuntimeAccountingPort}, for the suites that drive the
 * accounting seam without the real books.
 *
 * Recording catches calls routed to the wrong member.
 *
 * `registerBooks` retains the source so tests can issue accountant callbacks.
 */
import type {
  EpicRuntimeAccountingPort,
  EpicRuntimeAccountingSource,
} from "../runtime/epic-runtime-accounting-port";

export interface RecordedAccountingCall {
  readonly member: string;
  readonly artifactRoomId: string | null;
  readonly bytes: number | null;
}

export interface RecordingAccountingPort {
  readonly port: EpicRuntimeAccountingPort;
  readonly calls: RecordedAccountingCall[];
  /** The source handed to `registerBooks`, or `null` before/after it. */
  source(): EpicRuntimeAccountingSource | null;
}

export function createRecordingAccountingPort(): RecordingAccountingPort {
  const calls: RecordedAccountingCall[] = [];
  let source: EpicRuntimeAccountingSource | null = null;
  const record = (
    member: string,
    artifactRoomId: string | null,
    bytes: number | null,
  ): void => {
    calls.push({ member, artifactRoomId, bytes });
  };
  return {
    calls,
    source: () => source,
    port: {
      registerBooks(next): void {
        source = next;
        record("registerBooks", null, null);
      },
      unregisterBooks(): void {
        source = null;
        record("unregisterBooks", null, null);
      },
      settleRootBytes(bytes): void {
        record("settleRootBytes", null, bytes);
      },
      chargeRootProvisional(bytes): void {
        record("chargeRootProvisional", null, bytes);
      },
      settleReplicaDataBytes(rawBytes, estimatedHeapBytes): void {
        record("settleReplicaDataBytes.raw", null, rawBytes);
        record(
          "settleReplicaDataBytes.estimatedHeap",
          null,
          estimatedHeapBytes,
        );
      },
      settleMainProjectionBytes(rawBytes, estimatedHeapBytes): void {
        record("settleMainProjectionBytes.raw", null, rawBytes);
        record(
          "settleMainProjectionBytes.estimatedHeap",
          null,
          estimatedHeapBytes,
        );
      },
      settleColdRoomBytes(artifactRoomId, bytes): void {
        record("settleColdRoomBytes", artifactRoomId, bytes);
      },
      settleCommandOverlayBytes(bytes): void {
        record("settleCommandOverlayBytes", null, bytes);
      },
      settleHotDocBytes(artifactRoomId, bytes): void {
        record("settleHotDocBytes", artifactRoomId, bytes);
      },
      chargeHotDocProvisional(artifactRoomId, bytes): void {
        record("chargeHotDocProvisional", artifactRoomId, bytes);
      },
      releaseHotDoc(artifactRoomId): void {
        record("releaseHotDoc", artifactRoomId, null);
      },
      noteHotDocEvictionDeferred(): void {
        record("noteHotDocEvictionDeferred", null, null);
      },
    },
  };
}
