/** A live `epic.status.subscribe@1.3` snapshot, for the tests of each minor above it. */
export const STATUS_SNAPSHOT_V13 = {
  kind: "snapshot",
  authorityEpoch: "epoch-1",
  securityEpoch: 0,
  permissionRole: null,
  cloudSyncStatus: "connected",
  durability: "cloud",
  artifactSync: { rooms: "current", waitingNewArtifacts: 0 },
  dirty: null,
  migration: null,
  deletion: { state: "none" },
  chatMigrationGeneration: "generation-1",
  hasBinaryPayload: false,
} as const;
