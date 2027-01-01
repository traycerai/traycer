import type {
  TurnCheckpointManifest,
  TurnCheckpointManifestEntry,
} from "@traycer/protocol/persistence/epic/checkpoint-manifests";
import type { ChatEvent } from "@traycer/protocol/persistence/epic/schemas";

export function entry(
  partial: Partial<TurnCheckpointManifestEntry>,
): TurnCheckpointManifestEntry {
  return {
    filePath: "/repo/file.ts",
    operation: "edit",
    beforeHash: null,
    afterHash: null,
    undoable: true,
    reason: null,
    ...partial,
  };
}

export function manifest(
  checkpointId: string,
  entries: readonly TurnCheckpointManifestEntry[],
): TurnCheckpointManifest {
  return {
    schemaVersion: 1,
    checkpointId,
    capturingUserId: "owner-1",
    capturingHostId: "host-1",
    allowedRoots: ["/repo"],
    workingDirectory: "/repo",
    capturedAt: 1,
    entries: [...entries],
  };
}

// The host stamps the triggering user message id onto the checkpoint event;
// the scoping helpers key off it, so the fixture must mirror that.
export function checkpointEvent(
  messageId: string,
  data: TurnCheckpointManifest,
): ChatEvent {
  return {
    eventId: `event:${data.checkpointId}`,
    type: "checkpoint.captured",
    timestamp: data.capturedAt,
    clientActionId: null,
    actor: null,
    message: "Checkpoint captured.",
    turnId: data.checkpointId,
    messageId,
    queueItemId: null,
    approvalId: null,
    blockId: null,
    severity: "info",
    metadata: { ...data },
  };
}
