import { z } from "zod";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";
import { artifactObjectRefSchema } from "@traycer/protocol/persistence/epic/artifacts";
import { htmlArtifactVersionSelectionSchema } from "@traycer/protocol/host/epic/html-artifact-versions";

const hashSchema = lazySchema(() => z.string().regex(/^[a-f0-9]{64}$/u));

export const artifactVersionProvenanceKindSchema = lazySchema(() =>
  z.enum([
    "agent",
    "user_session",
    "multiple_agents",
    "external",
    "system",
    "remote_merge",
    "restore",
    "revive",
    "delete",
    "clobber",
  ]),
);

export const artifactVersionAgentReferenceSchema = lazySchema(() =>
  z
    .object({
      chatId: z.string().min(1),
      turnId: z.string().min(1),
      harnessId: z.string().min(1),
      chatTitle: z.string().nullable(),
    })
    .strict(),
);
export type ArtifactVersionAgentReference = z.infer<
  typeof artifactVersionAgentReferenceSchema
>;

export const artifactVersionProvenanceSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    artifactVersionAgentReferenceSchema.extend({ kind: z.literal("agent") }),
    z
      .object({
        kind: z.literal("user_session"),
        userId: z.string().min(1),
        hostId: z.string().min(1).optional(),
      })
      .strict(),
    z
      .object({
        kind: z.literal("multiple_agents"),
        agents: z.array(artifactVersionAgentReferenceSchema),
      })
      .strict(),
    z
      .object({
        kind: z.literal("external"),
        attemptedAgentWrites: z.array(artifactVersionAgentReferenceSchema),
      })
      .strict(),
    z
      .object({
        kind: z.literal("system"),
        trigger: z.string().nullable(),
        originalActorHint: z.string().nullable(),
      })
      .strict(),
    z.object({ kind: z.literal("remote_merge") }).strict(),
    z
      .object({
        kind: z.literal("restore"),
        restoredFromObservationId: z.string().min(1).nullable(),
        targetHash: hashSchema,
      })
      .strict(),
    z
      .object({
        kind: z.literal("revive"),
        deletionEventId: z.string().min(1).nullable(),
        targetHash: hashSchema,
      })
      .strict(),
    z
      .object({
        kind: z.literal("delete"),
        deleteOpId: z.string().min(1).nullable(),
        actorKind: artifactVersionProvenanceKindSchema.nullable(),
      })
      .strict(),
    z
      .object({
        kind: z.literal("clobber"),
        source: z.string().nullable(),
      })
      .strict(),
  ]),
);
export type ArtifactVersionProvenance = z.infer<
  typeof artifactVersionProvenanceSchema
>;

export const artifactVersionsListRequestSchema = lazySchema(() =>
  z.object({
    epicId: z.string().min(1),
    artifactId: z.string().min(1),
    cursor: z.string().min(1).nullable().optional(),
    limit: z.number().int().min(1).max(200).optional(),
  }),
);
export type ArtifactVersionsListRequest = z.infer<
  typeof artifactVersionsListRequestSchema
>;

export const artifactVersionObservationEntrySchema = lazySchema(() =>
  z.object({
    observationId: z.string().min(1),
    contentHash: hashSchema,
    serializerVersion: z.number().int().positive(),
    parentContentHash: hashSchema.nullable(),
    provenance: artifactVersionProvenanceSchema,
    captureStreamId: z.string().min(1),
    localSeq: z.number().int().positive(),
    capturedAt: z.number().int().nonnegative(),
    available: z.boolean(),
    degraded: z.boolean(),
  }),
);
export type ArtifactVersionObservationEntry = z.infer<
  typeof artifactVersionObservationEntrySchema
>;

export const artifactVersionsListResponseSchema = lazySchema(() =>
  z.object({
    entries: z.array(artifactVersionObservationEntrySchema),
    nextCursor: z.string().min(1).nullable(),
  }),
);
export type ArtifactVersionsListResponse = z.infer<
  typeof artifactVersionsListResponseSchema
>;

export const artifactVersionsGetBlobRequestSchema = lazySchema(() =>
  z.object({
    epicId: z.string().min(1),
    artifactId: z.string().min(1),
    observationId: z.string().min(1),
  }),
);
export type ArtifactVersionsGetBlobRequest = z.infer<
  typeof artifactVersionsGetBlobRequestSchema
>;

export const artifactVersionsGetBlobResponseSchema = lazySchema(() =>
  z.object({
    contentHash: hashSchema,
    markdown: z.string(),
  }),
);
export type ArtifactVersionsGetBlobResponse = z.infer<
  typeof artifactVersionsGetBlobResponseSchema
>;

export const artifactVersionsRestoreRequestSchema = lazySchema(() =>
  z.object({
    epicId: z.string().min(1),
    artifactId: z.string().min(1),
    targetObservationId: z.string().min(1),
    mode: z.enum(["preflight", "execute"]),
    expectedCurrentHash: hashSchema.optional(),
    force: z.boolean().optional(),
    bodyOnly: z.boolean().optional(),
  }),
);
export type ArtifactVersionsRestoreRequest = z.infer<
  typeof artifactVersionsRestoreRequestSchema
>;

export const artifactVersionsRestoreResponseSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    z.object({
      kind: z.literal("preflight"),
      imagesMissing: z.array(hashSchema),
      threadCount: z.number().int().nonnegative(),
      currentHash: hashSchema,
    }),
    z.object({
      kind: z.literal("outcome"),
      status: z.enum(["clean", "renormalized", "degraded"]),
      orphanedThreads: z.number().int().nonnegative().optional(),
      newObservationId: z.string().min(1),
    }),
    z.object({
      kind: z.literal("conflict"),
      currentHash: hashSchema,
    }),
    z.object({
      kind: z.literal("unavailable"),
      reason: z.enum([
        "storage_full",
        "journal_cap",
        "target_not_found",
        "missing_blob",
        "artifact_not_live",
        "kind_mismatch",
        "body_unavailable",
        "missing_images",
      ]),
    }),
  ]),
);
export type ArtifactVersionsRestoreResponse = z.infer<
  typeof artifactVersionsRestoreResponseSchema
>;

export const deletedArtifactsListRequestSchema = lazySchema(() =>
  z.object({
    epicId: z.string().min(1),
  }),
);
export type DeletedArtifactsListRequest = z.infer<
  typeof deletedArtifactsListRequestSchema
>;

export const deletedArtifactEntrySchemaV10 = lazySchema(() =>
  z.object({
    artifactId: z.string().min(1),
    title: z.string().nullable(),
    deletedAt: z.number().int().nonnegative(),
    versionCount: z.number().int().nonnegative(),
    lastContentHash: hashSchema.nullable(),
    lastObservationId: z.string().min(1).nullable(),
    unrestorable: z.enum(["missing_scalars", "missing_blob"]).nullable(),
  }),
);

/**
 * `@1.1` names the deleted artifact's kind. A host answering at 1.1 sends it
 * for every HTML, canvas and file entry, which it lists from their
 * tombstones: such an entry has no version count or observation, and a
 * canvas is never restorable. In a 1.1 answer an entry without a kind is a
 * markdown artifact's; a 1.0 host names no kind on any entry, its HTML,
 * canvas and file entries included.
 */
export const deletedArtifactEntrySchema = lazySchema(() =>
  deletedArtifactEntrySchemaV10.extend({
    kind: z
      .enum(["spec", "ticket", "story", "review", "html", "canvas", "file"])
      .optional(),
  }),
);
export type DeletedArtifactEntry = z.infer<typeof deletedArtifactEntrySchema>;

export const deletedArtifactsListResponseSchemaV10 = lazySchema(() =>
  z.object({
    entries: z.array(deletedArtifactEntrySchemaV10),
  }),
);

export const deletedArtifactsListResponseSchema = lazySchema(() =>
  z.object({
    entries: z.array(deletedArtifactEntrySchema),
  }),
);
export type DeletedArtifactsListResponse = z.infer<
  typeof deletedArtifactsListResponseSchema
>;

/** A bounded page of the records-backed Deleted list. */
export const deletedArtifactsListRequestSchemaV20 = lazySchema(() =>
  z.object({
    epicId: z.string().min(1),
    cursor: z.string().min(1).nullable(),
    limit: z.number().int().min(1).max(100),
  }),
);
export type DeletedArtifactsListRequestV20 = z.infer<
  typeof deletedArtifactsListRequestSchemaV20
>;

export const deletedArtifactsListResponseSchemaV20 = lazySchema(() =>
  z.discriminatedUnion("source", [
    z.object({
      source: z.literal("legacy"),
      entries: z.array(deletedArtifactEntrySchema),
      nextCursor: z.null(),
    }),
    z.object({
      source: z.literal("records"),
      entries: z.array(
        z.object({
          artifactId: z.string().min(1),
          deleteId: z.string().min(1),
          deletedAt: z.number().int().nonnegative(),
          title: z.string().nullable(),
          kind: z.enum([
            "spec",
            "ticket",
            "story",
            "review",
            "html",
            "canvas",
            "file",
          ]),
        }),
      ),
      nextCursor: z.string().min(1).nullable(),
    }),
  ]),
);
export type DeletedArtifactsListResponseV20 = z.infer<
  typeof deletedArtifactsListResponseSchemaV20
>;

export const deletedArtifactsReadRequestSchema = lazySchema(() =>
  z.object({
    epicId: z.string().min(1),
    artifactId: z.string().min(1),
  }),
);
export type DeletedArtifactsReadRequest = z.infer<
  typeof deletedArtifactsReadRequestSchema
>;

/**
 * What a deleted HTML or file artifact held when it was deleted, from its
 * tombstone: an HTML artifact's manifest as the HTML version viewer takes
 * it, or a file's one object. The bytes are read by sha as for any version.
 * `unavailable` for an artifact that is not deleted, a kind with no such
 * preview (markdown, which has its versions, and canvas), or a tombstone
 * that names no bytes.
 */
const deletedReadHtml = lazySchema(() =>
  z.object({
    kind: z.literal("html"),
    version: htmlArtifactVersionSelectionSchema,
  }),
);
const deletedReadFile = lazySchema(() =>
  z.object({
    kind: z.literal("file"),
    name: z.string(),
    object: artifactObjectRefSchema.omit({ status: true }),
  }),
);
const deletedReadUnavailable = lazySchema(() =>
  z.object({
    kind: z.literal("unavailable"),
    reason: z.enum(["not_deleted", "unsupported_kind", "missing_blob"]),
  }),
);

export const deletedArtifactsReadResponseSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    deletedReadHtml,
    deletedReadFile,
    deletedReadUnavailable,
  ]),
);
export type DeletedArtifactsReadResponse = z.infer<
  typeof deletedArtifactsReadResponseSchema
>;

export const deletedArtifactsReadRequestSchemaV20 = lazySchema(() =>
  z.object({
    epicId: z.string().min(1),
    artifactId: z.string().min(1),
    deleteId: z.string().min(1).nullable(),
  }),
);
export type DeletedArtifactsReadRequestV20 = z.infer<
  typeof deletedArtifactsReadRequestSchemaV20
>;

export const deletedArtifactsReadResponseSchemaV20 = lazySchema(() =>
  z.union([
    z.object({
      source: z.literal("records"),
      kind: z.literal("markdown"),
      markdown: z.string(),
    }),
    z.object({
      source: z.literal("records"),
      kind: z.literal("unavailable"),
      reason: z.enum([
        "stale",
        "not-deleted",
        "invalid",
        "notHeldOffline",
        "removedByExpiry",
        "noAccess",
        "notStored",
      ]),
    }),
    deletedReadHtml.extend({ source: z.literal("legacy") }),
    deletedReadFile.extend({ source: z.literal("legacy") }),
    deletedReadUnavailable.extend({ source: z.literal("legacy") }),
  ]),
);
export type DeletedArtifactsReadResponseV20 = z.infer<
  typeof deletedArtifactsReadResponseSchemaV20
>;

export const deletedArtifactsReviveRequestSchema = lazySchema(() =>
  z.object({
    epicId: z.string().min(1),
    artifactId: z.string().min(1),
  }),
);
export type DeletedArtifactsReviveRequest = z.infer<
  typeof deletedArtifactsReviveRequestSchema
>;

/**
 * How a host words a restore it refused, as the message of an `RPC_ERROR`:
 * this prefix and one of these reasons. A precondition the artifact or its
 * tombstone does not meet; asking again gives the same answer until that
 * changes.
 */
export const ARTIFACT_RESTORE_PRECONDITION_PREFIX =
  "Artifact restore precondition failed: ";
export const ARTIFACT_RESTORE_PRECONDITION_REASONS = [
  "target-not-found",
  "missing-blob",
  "artifact-not-live",
  "kind-mismatch",
  "body-unavailable",
  "missing-images",
  "artifact-not-deleted",
  "artifact-already-live",
  "missing-scalars",
] as const;
export type ArtifactRestorePreconditionReason =
  (typeof ARTIFACT_RESTORE_PRECONDITION_REASONS)[number];

/**
 * How a host words a revive of a deleted HTML or file artifact that wrote
 * nothing and could not be decided now, as the message of an `RPC_ERROR`:
 * this prefix and one of these reasons. Asking again may succeed.
 */
export const ARTIFACT_REVIVE_RETRYABLE_PREFIX =
  "Artifact revive could not complete now: ";
export const ARTIFACT_REVIVE_RETRYABLE_REASONS = [
  "files-plane-unavailable",
  "no-credential",
  "cloud-unreachable",
  "room-unavailable",
  "tombstone-changed",
] as const;
export type ArtifactReviveRetryableReason =
  (typeof ARTIFACT_REVIVE_RETRYABLE_REASONS)[number];

export const deletedArtifactsReviveResponseSchema = lazySchema(() =>
  z.object({
    artifactId: z.string().min(1),
    status: z.enum(["clean", "renormalized", "degraded"]),
    newObservationId: z.string().min(1),
    contentHash: hashSchema,
    folderName: z.string().min(1),
    parentId: z.string().nullable(),
    parentMissing: z.boolean(),
    artifactRoomId: z.string().nullable(),
  }),
);
export type DeletedArtifactsReviveResponse = z.infer<
  typeof deletedArtifactsReviveResponseSchema
>;

export const deletedArtifactsReviveRequestSchemaV20 = lazySchema(() =>
  z.object({
    epicId: z.string().min(1),
    artifactId: z.string().min(1),
    deleteId: z.string().min(1).nullable(),
  }),
);
export type DeletedArtifactsReviveRequestV20 = z.infer<
  typeof deletedArtifactsReviveRequestSchemaV20
>;

export const deletedArtifactsReviveResponseSchemaV20 = lazySchema(() =>
  z.discriminatedUnion("source", [
    deletedArtifactsReviveResponseSchema.extend({
      source: z.literal("legacy"),
    }),
    z.object({
      source: z.literal("records"),
      status: z.enum(["queued", "already-live", "stale"]),
      artifactId: z.string().min(1),
      deleteId: z.string().min(1),
    }),
  ]),
);
export type DeletedArtifactsReviveResponseV20 = z.infer<
  typeof deletedArtifactsReviveResponseSchemaV20
>;

export const deletedArtifactsReviveRequestSchemaV21 = lazySchema(() =>
  deletedArtifactsReviveRequestSchemaV20.extend({
    // An automatic continuation must never become a saved, offline write.
    continueWaiting: z.literal(true).optional(),
  }),
);

export const deletedArtifactsReviveResponseSchemaV21 = lazySchema(() =>
  z.union([
    deletedArtifactsReviveResponseSchemaV20,
    z.object({
      source: z.literal("records"),
      status: z.literal("waiting-for-text"),
      artifactId: z.string().min(1),
      deleteId: z.string().min(1),
    }),
  ]),
);
export type DeletedArtifactsReviveResponseV21 = z.infer<
  typeof deletedArtifactsReviveResponseSchemaV21
>;

export const MAX_ARTIFACT_VERSION_RETENTION_DAYS = 3650;
export const MAX_ARTIFACT_VERSIONS_PER_ARTIFACT = 10_000;
export const MAX_ARTIFACT_VERSION_BYTES_PER_ARTIFACT = 1024 * 1024 * 1024;

export const artifactVersionSettingsSchema = lazySchema(() =>
  z.object({
    enabled: z.boolean(),
    retentionDays: z
      .number()
      .int()
      .min(1)
      .max(MAX_ARTIFACT_VERSION_RETENTION_DAYS),
    maxVersionsPerArtifact: z
      .number()
      .int()
      .min(1)
      .max(MAX_ARTIFACT_VERSIONS_PER_ARTIFACT),
    maxBytesPerArtifact: z
      .number()
      .int()
      .min(1)
      .max(MAX_ARTIFACT_VERSION_BYTES_PER_ARTIFACT),
  }),
);
export type ArtifactVersionSettings = z.infer<
  typeof artifactVersionSettingsSchema
>;

export const artifactVersionSettingsEffectsSchema = lazySchema(() =>
  z.object({
    captureStopped: z.boolean(),
    captureResumed: z.boolean(),
    driftEpicIds: z.array(z.string()),
    observationsPruned: z.number().int().nonnegative(),
    contentRowsPruned: z.number().int().nonnegative(),
    blobsDeleted: z.number().int().nonnegative(),
    bytesDeleted: z.number().int().nonnegative(),
  }),
);
export type ArtifactVersionSettingsEffects = z.infer<
  typeof artifactVersionSettingsEffectsSchema
>;

export const artifactVersionSettingsGetRequestSchema = lazySchema(() =>
  z.object({}),
);
export type ArtifactVersionSettingsGetRequest = z.infer<
  typeof artifactVersionSettingsGetRequestSchema
>;

export const artifactVersionSettingsGetResponseSchema = lazySchema(() =>
  z.object({
    settings: artifactVersionSettingsSchema,
  }),
);
export type ArtifactVersionSettingsGetResponse = z.infer<
  typeof artifactVersionSettingsGetResponseSchema
>;

export const artifactVersionSettingsSetEnabledRequestSchema = lazySchema(() =>
  z.object({
    enabled: z.boolean(),
  }),
);
export type ArtifactVersionSettingsSetEnabledRequest = z.infer<
  typeof artifactVersionSettingsSetEnabledRequestSchema
>;

export const artifactVersionSettingsSetRetentionPolicyRequestSchema =
  lazySchema(() =>
    artifactVersionSettingsSchema.pick({
      retentionDays: true,
      maxVersionsPerArtifact: true,
      maxBytesPerArtifact: true,
    }),
  );
export type ArtifactVersionSettingsSetRetentionPolicyRequest = z.infer<
  typeof artifactVersionSettingsSetRetentionPolicyRequestSchema
>;

export const artifactVersionSettingsClearHistoryRequestSchema = lazySchema(() =>
  z.object({}),
);
export type ArtifactVersionSettingsClearHistoryRequest = z.infer<
  typeof artifactVersionSettingsClearHistoryRequestSchema
>;

export const artifactVersionSettingsCommandResponseSchema = lazySchema(() =>
  z.object({
    settings: artifactVersionSettingsSchema,
    effects: artifactVersionSettingsEffectsSchema,
  }),
);
export type ArtifactVersionSettingsCommandResponse = z.infer<
  typeof artifactVersionSettingsCommandResponseSchema
>;
