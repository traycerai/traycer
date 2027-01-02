/**
 * Cross-host capabilities cover repo paths, one-off shells, file copy and
 * transfer, remote agent creation and routed browser sessions. Use A2A
 * `list_hosts` or the local host's inventory stream to avoid duplicate reads.
 * Keep bulk file bytes between hosts. A byte-carrying agent RPC would
 * require the model to re-emit the file within its context limit.
 */
import {
  defineRpcContract,
  defineUpgradePath,
} from "@traycer/protocol/framework/index";
import { agentModeSchema } from "@traycer/protocol/common/schemas";
import {
  chatKindSchema,
  chatRecordHeadStampSchema,
} from "@traycer/protocol/host/epic/chat-records";
import { chatDescriptionSchema } from "@traycer/protocol/host/epic/chat-description";
import { cloudChatVisibilitySchema } from "@traycer/protocol/host/epic/cloud-chat";
import { browserSessionReferenceSchema } from "@traycer/protocol/persistence/epic/content-blocks";
import {
  chatRunSettingsStrictSchemaPreUltracode,
  tuiHarnessIdSchema,
} from "@traycer/protocol/persistence/epic/foundation";
import { z } from "zod";
import {
  createAgentRequestSchemaV30,
  createAgentResponseSchema,
} from "./agent/shared";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";

export const hostResolveRepoPathsRequestSchema = lazySchema(() =>
  z.object({
    epicId: z.string().min(1),
    identity: z.discriminatedUnion("kind", [
      z.object({
        kind: z.literal("remote-url"),
        remoteUrl: z.string().min(1),
      }),
      z.object({
        kind: z.literal("workspace"),
        workspacePath: z.string().min(1),
      }),
    ]),
  }),
);
export type HostResolveRepoPathsRequest = z.infer<
  typeof hostResolveRepoPathsRequestSchema
>;

export const hostResolveRepoPathsResponseSchema = lazySchema(() =>
  z.object({
    paths: z.array(z.string()),
    scratchDirectory: z.string(),
  }),
);
export type HostResolveRepoPathsResponse = z.infer<
  typeof hostResolveRepoPathsResponseSchema
>;

export const hostResolveRepoPathsV10 = defineRpcContract({
  method: "host.resolveRepoPaths",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: hostResolveRepoPathsRequestSchema,
  responseSchema: hostResolveRepoPathsResponseSchema,
});

export const hostOneOffShellRunRequestSchema = lazySchema(() =>
  z.object({
    epicId: z.string().min(1),
    command: z.string().min(1),
    cwd: z.string().min(1),
    timeoutMs: z.number().int().positive().max(300_000),
  }),
);
export type HostOneOffShellRunRequest = z.infer<
  typeof hostOneOffShellRunRequestSchema
>;

export const hostOneOffShellRunResponseSchema = lazySchema(() =>
  z.object({
    stdout: z.string(),
    stderr: z.string(),
    exitCode: z.number().int().nullable(),
    signal: z.string().nullable(),
    timedOut: z.boolean(),
    outputLimitExceeded: z.boolean(),
    outputBytes: z.number().int().nonnegative(),
  }),
);
export type HostOneOffShellRunResponse = z.infer<
  typeof hostOneOffShellRunResponseSchema
>;

export const hostOneOffShellRunV10 = defineRpcContract({
  method: "host.oneOffShell.run",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: hostOneOffShellRunRequestSchema,
  responseSchema: hostOneOffShellRunResponseSchema,
});

/**
 * Cross-host copies are destination-pull jobs: the destination accepts this
 * request, then moves bytes directly from the source without ever returning
 * file content to the invoking agent. `sourceHostId: null` is the degenerate
 * same-host case; it means "this destination host" rather than an invented
 * sentinel id. `epicId` scopes destination path authorization when the job is
 * created; status and cancel rely on that already-authorized job capability.
 */
export const hostFileCopyOverwriteSchema = lazySchema(() =>
  z.enum(["overwrite", "skip-existing"]),
);
export type HostFileCopyOverwrite = z.infer<typeof hostFileCopyOverwriteSchema>;

export const hostFileCopyStartRequestSchema = lazySchema(() =>
  z.object({
    epicId: z.string().min(1),
    sourceHostId: z.string().min(1).nullable(),
    sourcePath: z.string().min(1),
    destinationPath: z.string().min(1),
    exclude: z.array(z.string().min(1)),
    overwrite: hostFileCopyOverwriteSchema.default("overwrite"),
  }),
);
export type HostFileCopyStartRequest = z.infer<
  typeof hostFileCopyStartRequestSchema
>;

export const hostFileCopyStartResponseSchema = lazySchema(() =>
  z.object({
    jobId: z.string().min(1),
  }),
);
export type HostFileCopyStartResponse = z.infer<
  typeof hostFileCopyStartResponseSchema
>;

export const hostFileCopyStartV10 = defineRpcContract({
  method: "host.fileCopy.start",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: hostFileCopyStartRequestSchema,
  responseSchema: hostFileCopyStartResponseSchema,
});

export const hostFileCopyProgressSchema = lazySchema(() =>
  z.object({
    filesCompleted: z.number().int().nonnegative(),
    bytesTransferred: z.number().int().nonnegative(),
  }),
);
export type HostFileCopyProgress = z.infer<typeof hostFileCopyProgressSchema>;

export const HOST_FILE_TRANSFER_UNREADABLE_MESSAGE_MAX_LENGTH = 1024;

/**
 * Conventional PATH_MAX-style ceiling for source-authored path strings on the
 * agent-facing manifest. Relative paths and skipped-symlink targets are
 * attacker-influenced filesystem strings; bounding them is the same discipline
 * as bounding `message`.
 */
export const HOST_FILE_COPY_MANIFEST_PATH_MAX_LENGTH = 4096;

export const hostFileCopyFailureOperationSchema = lazySchema(() =>
  z.enum([
    "enumerate",
    "stat",
    "readlink",
    "readdir",
    "open",
    "read",
    "create-directory",
    "write",
    "create-symlink",
    "preserve-metadata",
  ]),
);
export type HostFileCopyFailureOperation = z.infer<
  typeof hostFileCopyFailureOperationSchema
>;

/**
 * Sampled failure items reach agent context through status. `message` shares
 * the unreadable/reason bound; `relativePath` uses the path ceiling.
 */
export const hostFileCopyFailureSchema = lazySchema(() =>
  z.object({
    relativePath: z.string().max(HOST_FILE_COPY_MANIFEST_PATH_MAX_LENGTH),
    operation: hostFileCopyFailureOperationSchema,
    message: z.string().max(HOST_FILE_TRANSFER_UNREADABLE_MESSAGE_MAX_LENGTH),
  }),
);
export type HostFileCopyFailure = z.infer<typeof hostFileCopyFailureSchema>;

export const hostFileCopySkippedUnsafeSymlinkSchema = lazySchema(() =>
  z.object({
    relativePath: z.string().max(HOST_FILE_COPY_MANIFEST_PATH_MAX_LENGTH),
    target: z.string().max(HOST_FILE_COPY_MANIFEST_PATH_MAX_LENGTH),
  }),
);
export type HostFileCopySkippedUnsafeSymlink = z.infer<
  typeof hostFileCopySkippedUnsafeSymlinkSchema
>;

/**
 * A terminal manifest keeps successful work aggregate-only and samples at
 * most this many failures or unsafe symlinks. A wholesale tree failure must
 * still produce a usable status response instead of recreating the unbounded
 * agent-context payload this copy surface replaces.
 */
export const HOST_FILE_COPY_MANIFEST_ITEM_LIMIT = 200;

export const hostFileCopyManifestSummarySchema = lazySchema(() =>
  z.object({
    filesCopied: z.number().int().nonnegative(),
    directoriesCreated: z.number().int().nonnegative(),
    symlinksCreated: z.number().int().nonnegative(),
    bytesCopied: z.number().int().nonnegative(),
    replacements: z.number().int().nonnegative(),
    skippedExisting: z.number().int().nonnegative(),
  }),
);
export type HostFileCopyManifestSummary = z.infer<
  typeof hostFileCopyManifestSummarySchema
>;

/**
 * `failureCount` and `skippedUnsafeSymlinkCount` are exact. Their item arrays
 * are separately capped samples, with the omitted counts explicit, because
 * deriving totals from an unbounded item list would make large failures
 * impossible to report through one unary status response. The object refine
 * enforces that each count equals its sample length plus omitted remainder.
 */
export const hostFileCopyManifestV10Schema = lazySchema(() =>
  z
    .object({
      summary: hostFileCopyManifestSummarySchema,
      failureCount: z.number().int().nonnegative(),
      failures: z
        .array(hostFileCopyFailureSchema)
        .max(HOST_FILE_COPY_MANIFEST_ITEM_LIMIT),
      failuresOmitted: z.number().int().nonnegative(),
      skippedUnsafeSymlinkCount: z.number().int().nonnegative(),
      skippedUnsafeSymlinks: z
        .array(hostFileCopySkippedUnsafeSymlinkSchema)
        .max(HOST_FILE_COPY_MANIFEST_ITEM_LIMIT),
      skippedUnsafeSymlinksOmitted: z.number().int().nonnegative(),
    })
    .superRefine((manifest, ctx) => {
      if (
        manifest.failureCount !==
        manifest.failures.length + manifest.failuresOmitted
      ) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["failureCount"],
          message: "failureCount must equal failures.length + failuresOmitted",
        });
      }
      if (
        manifest.skippedUnsafeSymlinkCount !==
        manifest.skippedUnsafeSymlinks.length +
          manifest.skippedUnsafeSymlinksOmitted
      ) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["skippedUnsafeSymlinkCount"],
          message:
            "skippedUnsafeSymlinkCount must equal skippedUnsafeSymlinks.length + skippedUnsafeSymlinksOmitted",
        });
      }
    }),
);

export const hostFileCopyLinkWarningSchema = lazySchema(() =>
  z.object({
    relativePath: z.string().max(HOST_FILE_COPY_MANIFEST_PATH_MAX_LENGTH),
    reason: z.enum(["ambiguous-target", "unknown-link-type"]),
  }),
);
export type HostFileCopyLinkWarning = z.infer<
  typeof hostFileCopyLinkWarningSchema
>;

/** One created link can have both warnings. Coverage distinguishes a legacy
 * receipt from a copy that checked every link and reported no warnings. */
export const hostFileCopyManifestSchema = lazySchema(() =>
  hostFileCopyManifestV10Schema
    .safeExtend({
      linkWarningCoverage: z.enum(["reported", "unavailable"]),
      linkWarningCount: z.number().int().nonnegative(),
      linkWarnings: z
        .array(hostFileCopyLinkWarningSchema)
        .max(HOST_FILE_COPY_MANIFEST_ITEM_LIMIT),
      linkWarningsOmitted: z.number().int().nonnegative(),
    })
    .superRefine((manifest, ctx) => {
      if (
        manifest.linkWarningCount !==
        manifest.linkWarnings.length + manifest.linkWarningsOmitted
      ) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["linkWarningCount"],
          message:
            "linkWarningCount must equal linkWarnings.length + linkWarningsOmitted",
        });
      }
      if (
        manifest.linkWarningCoverage === "unavailable" &&
        manifest.linkWarningCount !== 0
      ) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["linkWarningCoverage"],
          message: "Unavailable coverage cannot report warnings",
        });
      }
    }),
);
export type HostFileCopyManifest = z.infer<typeof hostFileCopyManifestSchema>;

const hostFileCopyActiveStatusFields = {
  progress: hostFileCopyProgressSchema,
} as const;

/**
 * A failed job's reason is job-level and distinct from per-entry manifest
 * failures. `failureCount: 0` is coherent: no entry failed, but the job stopped
 * because of this reason. The message is bounded because it reaches agent
 * context through status.
 */
const hostFileCopyFailureReasonSchema = lazySchema(() =>
  z.object({
    operation: hostFileCopyFailureOperationSchema,
    message: z.string().max(HOST_FILE_TRANSFER_UNREADABLE_MESSAGE_MAX_LENGTH),
  }),
);

const hostFileCopyNoFailureReasonField = {
  reason: lazySchema(() => z.never().optional()),
} as const;

/**
 * `unknown-job` is the honest post-restart answer: jobs and their registry
 * are intentionally in-memory, so the host cannot distinguish a job that
 * died in flight from an expired or invalid id. Callers interpret it as
 * died-or-expired and may retry. No progress or manifest survives for
 * an unknown id.
 */
function fileCopyStatusResponse<Manifest extends z.ZodType>(
  manifest: Manifest,
) {
  const hostFileCopyTerminalStatusFields = {
    ...hostFileCopyActiveStatusFields,
    manifest,
  };
  return z.discriminatedUnion("state", [
    z.object({
      state: z.literal("queued"),
      ...hostFileCopyActiveStatusFields,
      ...hostFileCopyNoFailureReasonField,
    }),
    z.object({
      state: z.literal("running"),
      ...hostFileCopyActiveStatusFields,
      ...hostFileCopyNoFailureReasonField,
    }),
    z.object({
      state: z.literal("completed"),
      ...hostFileCopyTerminalStatusFields,
      ...hostFileCopyNoFailureReasonField,
    }),
    z.object({
      state: z.literal("failed"),
      ...hostFileCopyTerminalStatusFields,
      reason: hostFileCopyFailureReasonSchema,
    }),
    z.object({
      state: z.literal("cancelled"),
      ...hostFileCopyTerminalStatusFields,
      ...hostFileCopyNoFailureReasonField,
    }),
    z.object({
      state: z.literal("unknown-job"),
      ...hostFileCopyNoFailureReasonField,
    }),
  ]);
}

export const hostFileCopyStatusResponseV10Schema = lazySchema(() =>
  fileCopyStatusResponse(hostFileCopyManifestV10Schema),
);
export const hostFileCopyStatusResponseSchema = lazySchema(() =>
  fileCopyStatusResponse(hostFileCopyManifestSchema),
);
export type HostFileCopyStatusResponse = z.infer<
  typeof hostFileCopyStatusResponseSchema
>;

export const hostFileCopyStatusRequestSchema = lazySchema(() =>
  z.object({
    jobId: z.string().min(1),
  }),
);
export type HostFileCopyStatusRequest = z.infer<
  typeof hostFileCopyStatusRequestSchema
>;

export const hostFileCopyStatusV10 = defineRpcContract({
  method: "host.fileCopy.status",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: hostFileCopyStatusRequestSchema,
  responseSchema: hostFileCopyStatusResponseV10Schema,
});

export const hostFileCopyStatusV11 = defineRpcContract({
  method: "host.fileCopy.status",
  schemaVersion: { major: 1, minor: 1 } as const,
  requestSchema: hostFileCopyStatusRequestSchema,
  responseSchema: hostFileCopyStatusResponseSchema,
});

export const hostFileCopyStatusUpgradeV10ToV11 = defineUpgradePath<
  typeof hostFileCopyStatusV10,
  typeof hostFileCopyStatusV11
>({
  from: hostFileCopyStatusV10.schemaVersion,
  to: hostFileCopyStatusV11.schemaVersion,
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => {
    if (!("manifest" in response)) return response;
    return {
      ...response,
      manifest: {
        ...response.manifest,
        linkWarningCoverage: "unavailable",
        linkWarningCount: 0,
        linkWarnings: [],
        linkWarningsOmitted: 0,
      },
    };
  },
});

export const hostFileCopyCancelRequestSchema = lazySchema(() =>
  z.object({
    jobId: z.string().min(1),
  }),
);
export type HostFileCopyCancelRequest = z.infer<
  typeof hostFileCopyCancelRequestSchema
>;

export const hostFileCopyCancelResponseSchema = lazySchema(() =>
  z.object({
    accepted: z.boolean(),
  }),
);
export type HostFileCopyCancelResponse = z.infer<
  typeof hostFileCopyCancelResponseSchema
>;

export const hostFileCopyCancelV10 = defineRpcContract({
  method: "host.fileCopy.cancel",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: hostFileCopyCancelRequestSchema,
  responseSchema: hostFileCopyCancelResponseSchema,
});

/** Fixed source-walk page size: entry lists are bulk data too. */
export const HOST_FILE_TRANSFER_ENUMERATE_PAGE_SIZE = 256;

const hostFileTransferEntryMetadataFields = {
  /** Empty string denotes the source root itself. */
  relativePath: lazySchema(() => z.string()),
  /** Permission and special mode bits; file-type bits are excluded. */
  mode: lazySchema(() => z.number().int().nonnegative().max(0o7777)),
  mtimeMs: lazySchema(() => z.number().finite()),
} as const;

const hostFileTransferUnreadableOperationSchema = lazySchema(() =>
  hostFileCopyFailureOperationSchema.extract(["stat", "readlink", "readdir"]),
);

const hostFileTransferSymlinkV10Schema = lazySchema(() =>
  z.object({
    kind: z.literal("symlink"),
    ...hostFileTransferEntryMetadataFields,
    target: z.string(),
    safety: z.enum(["safe", "unsafe"]),
  }),
);

/**
 * The source walk computes symlink safety against the transferred tree's
 * boundary. `safety` is therefore an authoritative fact carried to the
 * destination, not a hint for the destination to re-derive. Unsafe means an
 * absolute target or `..` resolution escaping the transferred tree (rsync
 * `--safe-links` semantics).
 */
function fileTransferEntry<Link extends z.ZodObject>(symlink: Link) {
  return z.discriminatedUnion("kind", [
    z.object({
      kind: z.literal("file"),
      ...hostFileTransferEntryMetadataFields,
      sizeBytes: z.number().int().nonnegative(),
    }),
    z.object({
      kind: z.literal("directory"),
      ...hostFileTransferEntryMetadataFields,
    }),
    symlink,
    /**
     * A source-authored per-entry failure keeps the page and later walk entries
     * usable. `message` is bounded because it reaches the agent through the
     * manifest and follows the same output discipline as manifest failure items.
     */
    z.object({
      kind: z.literal("unreadable"),
      relativePath: z.string(),
      operation: hostFileTransferUnreadableOperationSchema,
      message: z.string().max(HOST_FILE_TRANSFER_UNREADABLE_MESSAGE_MAX_LENGTH),
    }),
  ]);
}

const hostFileTransferEntryV10Schema = lazySchema(() =>
  fileTransferEntry(hostFileTransferSymlinkV10Schema),
);

export const hostFileTransferEntrySchema = lazySchema(() =>
  fileTransferEntry(
    hostFileTransferSymlinkV10Schema
      .extend({
        targetFormat: z.enum(["native-relative", "literal", "unknown"]),
        nativeLinkType: z.enum(["file", "directory"]).optional(),
      })
      .superRefine((link, ctx) => {
        if (link.targetFormat !== "native-relative") {
          if (link.nativeLinkType !== undefined) {
            ctx.addIssue({
              code: z.ZodIssueCode.custom,
              path: ["nativeLinkType"],
              message: "Only a native relative target can carry a link type",
            });
          }
          return;
        }
        if (
          link.safety !== "safe" ||
          link.target.length === 0 ||
          link.target.startsWith("/") ||
          /^[a-zA-Z]:/.test(link.target) ||
          link.target.includes("\\")
        ) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ["targetFormat"],
            message:
              "Native relative targets must be safe relative paths with forward slashes",
          });
        }
      }),
  ),
);
export type HostFileTransferEntry = z.infer<typeof hostFileTransferEntrySchema>;

/**
 * Source paths are epic-scoped at enumeration and open. Once open succeeds,
 * the handle pins the authorized descriptor: read and close intentionally do
 * not re-authorize its epic scope or imply the descriptor is re-derivable.
 */
export const hostFileTransferEnumerateRequestSchema = lazySchema(() =>
  z.object({
    epicId: z.string().min(1),
    sourcePath: z.string().min(1),
    exclude: z.array(z.string().min(1)),
    cursor: z.string().min(1).nullable(),
  }),
);
export type HostFileTransferEnumerateRequest = z.infer<
  typeof hostFileTransferEnumerateRequestSchema
>;

const hostFileTransferEnumerateResponseV10Schema = lazySchema(() =>
  z.object({
    entries: z
      .array(hostFileTransferEntryV10Schema)
      .max(HOST_FILE_TRANSFER_ENUMERATE_PAGE_SIZE),
    nextCursor: z.string().min(1).nullable(),
  }),
);
export const hostFileTransferEnumerateResponseSchema = lazySchema(() =>
  hostFileTransferEnumerateResponseV10Schema.extend({
    entries: z
      .array(hostFileTransferEntrySchema)
      .max(HOST_FILE_TRANSFER_ENUMERATE_PAGE_SIZE),
  }),
);
export type HostFileTransferEnumerateResponse = z.infer<
  typeof hostFileTransferEnumerateResponseSchema
>;

export const hostFileTransferEnumerateV10 = defineRpcContract({
  method: "host.fileTransfer.enumerate",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: hostFileTransferEnumerateRequestSchema,
  responseSchema: hostFileTransferEnumerateResponseV10Schema,
});

export const hostFileTransferEnumerateV11 = defineRpcContract({
  method: "host.fileTransfer.enumerate",
  schemaVersion: { major: 1, minor: 1 } as const,
  requestSchema: hostFileTransferEnumerateRequestSchema,
  responseSchema: hostFileTransferEnumerateResponseSchema,
});

export const hostFileTransferEnumerateUpgradeV10ToV11 = defineUpgradePath<
  typeof hostFileTransferEnumerateV10,
  typeof hostFileTransferEnumerateV11
>({
  from: hostFileTransferEnumerateV10.schemaVersion,
  to: hostFileTransferEnumerateV11.schemaVersion,
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => ({
    ...response,
    entries: response.entries.map((entry) =>
      entry.kind === "symlink"
        ? { ...entry, targetFormat: "unknown" as const }
        : entry,
    ),
  }),
});

export const hostFileTransferOpenRequestSchema = lazySchema(() =>
  z.object({
    epicId: z.string().min(1),
    sourcePath: z.string().min(1),
    relativePath: z.string(),
  }),
);
export type HostFileTransferOpenRequest = z.infer<
  typeof hostFileTransferOpenRequestSchema
>;

export const hostFileTransferOpenResponseSchema = lazySchema(() =>
  z.object({
    handleId: z.string().min(1),
    sizeBytes: z.number().int().nonnegative(),
  }),
);
export type HostFileTransferOpenResponse = z.infer<
  typeof hostFileTransferOpenResponseSchema
>;

export const hostFileTransferOpenV10 = defineRpcContract({
  method: "host.fileTransfer.open",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: hostFileTransferOpenRequestSchema,
  responseSchema: hostFileTransferOpenResponseSchema,
});

/**
 * Maximum RAW bytes returned by one ranged read. The JSON unary envelope
 * carries canonical base64, so this expands to
 * `HOST_FILE_TRANSFER_MAX_CHUNK_BASE64_CHARS` characters before JSON
 * framing. Raise this only against the encoded size and transport budgets,
 * never by reasoning from raw bytes alone.
 */
export const HOST_FILE_TRANSFER_MAX_CHUNK_BYTES = 512 * 1024;

/** Canonical base64 length of `HOST_FILE_TRANSFER_MAX_CHUNK_BYTES`. */
export const HOST_FILE_TRANSFER_MAX_CHUNK_BASE64_CHARS =
  Math.ceil(HOST_FILE_TRANSFER_MAX_CHUNK_BYTES / 3) * 4;

export const hostFileTransferReadChunkRequestSchema = lazySchema(() =>
  z.object({
    handleId: z.string().min(1),
    offset: z.number().int().nonnegative(),
    length: z.number().int().positive().max(HOST_FILE_TRANSFER_MAX_CHUNK_BYTES),
  }),
);
export type HostFileTransferReadChunkRequest = z.infer<
  typeof hostFileTransferReadChunkRequestSchema
>;

/**
 * This is deliberately not a reintroduction of `host.file.read`: the base64
 * payload is available only on the host-to-host pull leg, after opening a
 * bounded transfer handle, and is consumed by the destination copy engine.
 * It is never projected into the agent-facing start/status/cancel surface or
 * accepted as a tool argument, so the agent never holds or re-emits bytes.
 */
export const hostFileTransferReadChunkResponseSchema = lazySchema(() =>
  z.object({
    bytesBase64: z.base64().max(HOST_FILE_TRANSFER_MAX_CHUNK_BASE64_CHARS),
    bytesRead: z
      .number()
      .int()
      .nonnegative()
      .max(HOST_FILE_TRANSFER_MAX_CHUNK_BYTES),
    eof: z.boolean(),
  }),
);
export type HostFileTransferReadChunkResponse = z.infer<
  typeof hostFileTransferReadChunkResponseSchema
>;

export const hostFileTransferReadChunkV10 = defineRpcContract({
  method: "host.fileTransfer.readChunk",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: hostFileTransferReadChunkRequestSchema,
  responseSchema: hostFileTransferReadChunkResponseSchema,
});

export const HOST_FILE_TRANSFER_MAX_BATCH_READS = 64;
export const HOST_FILE_TRANSFER_MAX_BATCH_BYTES = 256 * 1024;

// Digests return one short checksum per range instead of the file bytes.
// Bound the source work per call even when the file spans many lists.
export const HOST_FILE_TRANSFER_MAX_DIGEST_BYTES = 4 * 1024 * 1024;

function fileTransferRangeRequest(maxBytes: number) {
  return z.object({
    epicId: z.string().min(1),
    sourcePath: z.string().min(1),
    reads: z
      .array(
        z.object({
          relativePath: z.string(),
          offset: z.number().int().nonnegative(),
          length: z
            .number()
            .int()
            .positive()
            .max(HOST_FILE_TRANSFER_MAX_BATCH_BYTES),
        }),
      )
      .min(1)
      .max(HOST_FILE_TRANSFER_MAX_BATCH_READS)
      .refine(
        (reads) =>
          reads.reduce((total, read) => total + read.length, 0) <= maxBytes,
        { message: "Requested ranges exceed the batch byte limit" },
      ),
  });
}

export const hostFileTransferReadRequestSchema = lazySchema(() =>
  fileTransferRangeRequest(HOST_FILE_TRANSFER_MAX_BATCH_BYTES),
);
export type HostFileTransferReadRequest = z.infer<
  typeof hostFileTransferReadRequestSchema
>;

export const hostFileTransferReadResponseSchema = lazySchema(() =>
  z.object({
    // An early answer covers a nonempty prefix of the requested ranges.
    results: z
      .array(
        z.discriminatedUnion("ok", [
          z.object({
            ok: z.literal(true),
            sizeBytes: z.number().int().nonnegative(),
            pin: z.string().min(1),
            bytesBase64: z
              .base64()
              .max(Math.ceil(HOST_FILE_TRANSFER_MAX_BATCH_BYTES / 3) * 4),
          }),
          z.object({
            ok: z.literal(false),
            operation: z.enum(["open", "read"]),
            message: z
              .string()
              .max(HOST_FILE_TRANSFER_UNREADABLE_MESSAGE_MAX_LENGTH),
          }),
        ]),
      )
      .min(1)
      .max(HOST_FILE_TRANSFER_MAX_BATCH_READS),
  }),
);
export type HostFileTransferReadResponse = z.infer<
  typeof hostFileTransferReadResponseSchema
>;

export const hostFileTransferReadV10 = defineRpcContract({
  method: "host.fileTransfer.read",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: hostFileTransferReadRequestSchema,
  responseSchema: hostFileTransferReadResponseSchema,
});

/**
 * Digest up to 64 ranges of at most 256 KiB each, up to 4 MiB per call.
 * Compare ordered range digests from independent passes before and after
 * transfer with the same ranges of the received bytes under one file pin.
 *
 * A peer advertising host.fileTransfer.digest must also serve
 * host.fileTransfer.read. Each data range must carry the same pin as
 * both digest passes. A legacy open reply cannot establish that binding.
 * Once digest is negotiated, never fall back to an unverified transfer.
 */
export const hostFileTransferDigestRequestSchema = lazySchema(() =>
  fileTransferRangeRequest(HOST_FILE_TRANSFER_MAX_DIGEST_BYTES),
);
export type HostFileTransferDigestRequest = z.infer<
  typeof hostFileTransferDigestRequestSchema
>;

export const hostFileTransferDigestResponseSchema = lazySchema(() =>
  z.object({
    // One result per requested range in request order. A final range can
    // be short. An offset at EOF hashes zero bytes, beyond EOF it fails.
    results: z
      .array(
        z.discriminatedUnion("ok", [
          z.object({
            ok: z.literal(true),
            sizeBytes: z.number().int().nonnegative(),
            pin: z.string().min(1),
            sha256: z.string().regex(/^[0-9a-f]{64}$/),
          }),
          z.object({ ok: z.literal(false) }),
        ]),
      )
      .min(1)
      .max(HOST_FILE_TRANSFER_MAX_BATCH_READS),
  }),
);
export type HostFileTransferDigestResponse = z.infer<
  typeof hostFileTransferDigestResponseSchema
>;

export const hostFileTransferDigestV10 = defineRpcContract({
  method: "host.fileTransfer.digest",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: hostFileTransferDigestRequestSchema,
  responseSchema: hostFileTransferDigestResponseSchema,
});

export const hostFileTransferCloseRequestSchema = lazySchema(() =>
  z.object({
    handleId: z.string().min(1),
  }),
);
export type HostFileTransferCloseRequest = z.infer<
  typeof hostFileTransferCloseRequestSchema
>;

export const hostFileTransferCloseResponseSchema = lazySchema(() =>
  z.object({
    closed: z.boolean(),
  }),
);
export type HostFileTransferCloseResponse = z.infer<
  typeof hostFileTransferCloseResponseSchema
>;

export const hostFileTransferCloseV10 = defineRpcContract({
  method: "host.fileTransfer.close",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: hostFileTransferCloseRequestSchema,
  responseSchema: hostFileTransferCloseResponseSchema,
});

/**
 * Everything the target host needs to know about a creating agent that lives
 * on ANOTHER machine — resolved on the sending host, where the sender's own
 * record is authoritative, and carried in the request.
 *
 * `agent.create`'s target-side path resolves these from its OWN storage. That
 * is correct for a local sender and unfixable for a remote one: replica
 * presence is feed-driven, so the target need not hold the sender's chat
 * record at all, and even when it does the create path refuses a sender whose
 * `hostId` is not the target's. Both failures are the sender being looked up
 * in the wrong place, so the facts travel instead.
 *
 * The arms mirror the create service's own `SenderAgent` field for field —
 * they ARE its type — so what inheritance reads locally and what crosses the
 * wire cannot drift. A GUI sender contributes its run-settings tuple
 * (harness, model, permission mode, reasoning effort, service tier, agent
 * mode, profile), `null` when the record carries none; a TUI sender
 * contributes the launch tuple `agent.create` inherits from.
 *
 * `hostId` is the ORIGIN host of the sender, and it is not taken on trust: the
 * target requires it to equal the dialing principal's `originHostId`, so a
 * dialed host may only ever speak for its own agents.
 */
export const hostAgentRemoteSenderFactsSchema = lazySchema(() =>
  z.discriminatedUnion("surface", [
    z.object({
      surface: z.literal("gui"),
      hostId: z.string().min(1),
      settings: chatRunSettingsStrictSchemaPreUltracode.nullable(),
    }),
    z.object({
      surface: z.literal("tui"),
      hostId: z.string().min(1),
      harnessId: tuiHarnessIdSchema,
      model: z.string().nullable(),
      reasoningEffort: z.string().nullable(),
      agentMode: agentModeSchema,
      profileId: z.string().nullable(),
    }),
  ]),
);
export type HostAgentRemoteSenderFacts = z.infer<
  typeof hostAgentRemoteSenderFactsSchema
>;

/**
 * Dial-only create. `agent.create@3.0` is a RELEASED client contract and
 * cannot grow a field, so the sender-facts envelope uses a separate host-agent
 * RPC. Every host admitted at epoch 5 sends its agent's task in 1.3.
 *
 * The v3.0 request is EXTENDED rather than nested for two reasons, both
 * load-bearing:
 *
 *  - `defineEditorResolver` and the comm-graph's host-agent verb capture both
 *    read `params.epicId` at the TOP level. A nested request would have to
 *    repeat `epicId` beside it, and two copies of one id is a disagreement
 *    waiting to be authorized against the wrong one.
 *  - the extension is a new schema object; the released v3.0 shape it is
 *    derived from is untouched, exactly as v3.0 itself extends v2.0.
 *
 * `workspaceIntent` rides along for the same reason the facts do:
 * "folderless" has no encoding in the released create params (the local path
 * passes it to the service as an argument), so without a field here a
 * cross-host folderless create would silently reach the target as
 * inherit-from-parent — and the parent it would try to inherit from is the
 * record the target does not have.
 */
export const hostAgentCreateFromRemoteSenderRequestSchemaV13 = lazySchema(() =>
  createAgentRequestSchemaV30.extend({
    senderFacts: hostAgentRemoteSenderFactsSchema,
    workspaceIntent: z.literal("folderless").nullable(),
    serviceTier: z.string().nullable().optional(),
    // The sender's own task determines whether this is a child or a new bot.
    senderTaskId: z.string().min(1),
  }),
);

/**
 * The created agent's record as the cloud acknowledged it, relayed by the
 * owning host: the fields of the cloud row that a host keeps for a record
 * another host owns. `tenantKind` stays a plain string, as on the cloud row,
 * so a tenant a newer deploy adds still parses. Timestamps and the head are
 * bounded as the record rows a host serves bound them
 * (`chatRecordSummarySchema`, `chatRecordHeadStampSchema`): integer
 * milliseconds, never negative.
 */
export const hostAgentCreatedRecordSchemaV13 = lazySchema(() =>
  z.object({
    taskId: z.string().min(1),
    chatId: z.string().min(1),
    ownerUserId: z.string().min(1),
    ownerHostId: z.string().min(1),
    tenantKind: z.string().min(1),
    createdAt: z.number().int().nonnegative(),
    visibility: cloudChatVisibilitySchema,
    metadataRevision: z.number().int().nonnegative(),
    title: z.string().nullable(),
    isTitleEditedByUser: z.boolean(),
    parentChatId: z.string().nullable(),
    isArchived: z.boolean(),
    archiveChangedAt: z.number().int().nonnegative().nullable(),
    runSettingsSummary: z.string().nullable(),
    metadataUpdatedAt: z.number().int().nonnegative(),
    head: chatRecordHeadStampSchema.nullable(),
    chatKind: chatKindSchema.optional(),
  }),
);

/**
 * Whether the cloud held the created agent's record when the owning host
 * answered. `admitted` carries the record the cloud acknowledged; `pending`
 * means the owner's bounded wait ended first, or the task has not been
 * uploaded yet, and the record reaches the cloud through the owner's
 * ordinary retry.
 */
export const hostAgentCreateAdmissionSchemaV13 = lazySchema(() =>
  z.discriminatedUnion("status", [
    z.object({
      status: z.literal("admitted"),
      record: hostAgentCreatedRecordSchemaV13,
    }),
    z.object({ status: z.literal("pending") }),
  ]),
);

export const hostAgentCreateFromRemoteSenderResponseSchemaV13 = lazySchema(() =>
  createAgentResponseSchema.extend({
    admission: hostAgentCreateAdmissionSchemaV13,
  }),
);

export const hostAgentCreateFromRemoteSenderV13 = defineRpcContract({
  method: "host.agent.createFromRemoteSender",
  schemaVersion: { major: 1, minor: 3 } as const,
  requestSchema: hostAgentCreateFromRemoteSenderRequestSchemaV13,
  responseSchema: hostAgentCreateFromRemoteSenderResponseSchemaV13,
});

/** An explicit bot is a task root. Omission preserves the sender-task rule. */
export const hostAgentCreateFromRemoteSenderRequestSchemaV14 = lazySchema(() =>
  hostAgentCreateFromRemoteSenderRequestSchemaV13.extend({
    bot: z.object({ description: chatDescriptionSchema }).nullish(),
  }),
);
export type HostAgentCreateFromRemoteSenderRequest = z.infer<
  typeof hostAgentCreateFromRemoteSenderRequestSchemaV14
>;

export const hostAgentCreatedRecordSchemaV14 = lazySchema(() =>
  hostAgentCreatedRecordSchemaV13.extend({
    description: chatDescriptionSchema.optional(),
    creatorUserId: z.string().min(1).nullish(),
  }),
);
export type HostAgentCreatedRecord = z.infer<
  typeof hostAgentCreatedRecordSchemaV14
>;

export const hostAgentCreateAdmissionSchemaV14 = lazySchema(() =>
  z.discriminatedUnion("status", [
    z.object({
      status: z.literal("admitted"),
      record: hostAgentCreatedRecordSchemaV14,
    }),
    z.object({ status: z.literal("pending") }),
  ]),
);
export type HostAgentCreateAdmission = z.infer<
  typeof hostAgentCreateAdmissionSchemaV14
>;

export const hostAgentCreateFromRemoteSenderResponseSchemaV14 = lazySchema(() =>
  createAgentResponseSchema.extend({
    admission: hostAgentCreateAdmissionSchemaV14,
  }),
);
export type HostAgentCreateFromRemoteSenderResponse = z.infer<
  typeof hostAgentCreateFromRemoteSenderResponseSchemaV14
>;

export const hostAgentCreateFromRemoteSenderV14 = defineRpcContract({
  method: "host.agent.createFromRemoteSender",
  schemaVersion: { major: 1, minor: 4 } as const,
  requestSchema: hostAgentCreateFromRemoteSenderRequestSchemaV14,
  responseSchema: hostAgentCreateFromRemoteSenderResponseSchemaV14,
});

export const hostAgentCreateFromRemoteSenderUpgradeV13ToV14 = defineUpgradePath<
  typeof hostAgentCreateFromRemoteSenderV13,
  typeof hostAgentCreateFromRemoteSenderV14
>({
  from: hostAgentCreateFromRemoteSenderV13.schemaVersion,
  to: hostAgentCreateFromRemoteSenderV14.schemaVersion,
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => response,
});

/** Unchanged on the wire. From 1.5 the host also accepts a bot whose task is
 * not its sender's task. A 1.4 host refuses one. */
export const hostAgentCreateFromRemoteSenderV15 = defineRpcContract({
  method: "host.agent.createFromRemoteSender",
  schemaVersion: { major: 1, minor: 5 } as const,
  requestSchema: hostAgentCreateFromRemoteSenderRequestSchemaV14,
  responseSchema: hostAgentCreateFromRemoteSenderResponseSchemaV14,
});

export const hostAgentCreateFromRemoteSenderUpgradeV14ToV15 = defineUpgradePath<
  typeof hostAgentCreateFromRemoteSenderV14,
  typeof hostAgentCreateFromRemoteSenderV15
>({
  from: hostAgentCreateFromRemoteSenderV14.schemaVersion,
  to: hostAgentCreateFromRemoteSenderV15.schemaVersion,
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => response,
});

/**
 * Which A2A registration a routed browser cell belongs to, as claims.
 *
 * The target REBUILDS the caller's registration key from `sessionKeyTag` plus
 * `chatId` with the same tagged constructors the origin used, rather than
 * accepting a composed key on the wire: that key is the namespace deciding
 * which realm a cell enters, and a peer able to spell one directly could name
 * another registration's realm. `chatId` is the bare id both tagged
 * constructors take — a GUI chat's id, or a terminal agent's id — and the
 * origin proves that before it dials by rebuilding the key and comparing it
 * with the one it holds.
 *
 * `userId` and the origin host id are NOT here: both come from the dialed
 * session's principal, never from the request.
 */
export const browserReplCallerSchema = lazySchema(() =>
  z.object({
    sessionKeyTag: z.enum(["chat", "terminal-agent"]),
    chatId: z.string().min(1),
    agentRunId: z.string().nullable(),
  }),
);
export type BrowserReplCaller = z.infer<typeof browserReplCallerSchema>;

/**
 * One realm's identity, minted by the ORIGIN at realm birth and carried on
 * every call about that realm.
 *
 * It is the fence that lets the target tell a straggler from new work, which
 * the owner key alone cannot: a unary call issued before a release can arrive
 * after it, and re-admitting it would resurrect a realm whose credential is
 * already revoked.
 *
 * ORDERED rather than opaque, so the target can keep one "highest seen"
 * number per owner key instead of a set of tombstones with a lifetime. A
 * lifetime would be a guess about how long a straggler can live, and a call
 * parked in a role check on the origin can outlive any such guess.
 *
 * `incarnation` is a RANDOM id minted once per origin process, deliberately
 * not a boot timestamp: a wall clock that steps backwards between two
 * restarts would make every epoch of the newer process look older than the
 * dead one's, and the target would refuse the live agent forever. Ordering is
 * never compared across incarnations: the target adopts an incarnation it has
 * not seen as current for that owner, retiring whatever it held, and refuses
 * every incarnation it has moved on from - so a restarted origin is admitted
 * on its first call and the dead process's stragglers are fenced for good.
 * Whether an unseen incarnation is really the newer process is answered by
 * its carrying session, which the target checks last. `counter` orders
 * realms within one incarnation.
 */
const browserRealmEpochSchema = lazySchema(() =>
  z.object({
    incarnation: z.string().min(1),
    counter: z.number().int().positive(),
  }),
);
export type BrowserRealmEpochWire = z.infer<typeof browserRealmEpochSchema>;

/**
 * Which cell within the epoch. A stop must name the cell it means: a stop the
 * caller gave up on stays alive in the session (the transport races a call
 * against a signal, it does not cancel it) and can arrive after the cell it
 * named has finished, where it would otherwise interrupt that cell's
 * successor.
 */
const browserReplCellSequenceSchema = lazySchema(() =>
  z.number().int().positive(),
);

export const browserReplRunCellRequestSchema = lazySchema(() =>
  z.object({
    epicId: z.string().min(1),
    title: z.string().min(1),
    code: z.string().min(1),
    caller: browserReplCallerSchema,
    realmEpoch: browserRealmEpochSchema,
    cellSequence: browserReplCellSequenceSchema,
  }),
);
export type BrowserReplRunCellRequest = z.infer<
  typeof browserReplRunCellRequestSchema
>;

/**
 * One block of the cell's `CallToolResult`, carried verbatim so the agent's
 * host re-emits what the browser's host produced rather than re-rendering it.
 * The MCP result has exactly these two block kinds on this path: the text
 * block (cell output plus its `[hint]` / `[notice]` / `[state]` lines) and the
 * screenshot attachments.
 */
export const browserReplCellContentSchema = lazySchema(() =>
  z.discriminatedUnion("type", [
    z.object({ type: z.literal("text"), text: z.string() }),
    z.object({
      type: z.literal("image"),
      data: z.string(),
      mimeType: z.string().min(1),
    }),
  ]),
);
export type BrowserReplCellContent = z.infer<
  typeof browserReplCellContentSchema
>;

/**
 * `sessionsUsed` exists because `onSessionUsed` cannot run on the target: it
 * writes a reference into the AGENT'S chat, which lives on the origin host.
 * The references are collected here and written there, already stamped with
 * this host's `hostId` — a session id is host-local, so the stamp is what
 * makes the reference resolvable at all.
 */
export const browserReplRunCellResponseSchema = lazySchema(() =>
  z.object({
    content: z.array(browserReplCellContentSchema),
    isError: z.boolean(),
    sessionsUsed: z.array(browserSessionReferenceSchema),
    /** How this host names itself, for the `[state]` line the agent reads. */
    machineName: z.string().min(1),
  }),
);
export type BrowserReplRunCellResponse = z.infer<
  typeof browserReplRunCellResponseSchema
>;

export const browserReplRunCellV10 = defineRpcContract({
  method: "browser.repl.runCell",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: browserReplRunCellRequestSchema,
  responseSchema: browserReplRunCellResponseSchema,
});

/**
 * Retires a routed realm on the browser's host: context, adapters, tab leases
 * and the cell child process. Sent when the agent's A2A registration is
 * released, which is the same deterministic signal a local realm is retired
 * on.
 *
 * Idempotent, and that is load-bearing rather than merely tidy: the origin
 * keeps owed releases until one is ANSWERED, and retries them against targets
 * that may have restarted or already released. An unknown epoch is therefore
 * a success — the obligation is discharged either way — so `released` reports
 * whether this call found a live realm, never whether the caller may stop
 * asking.
 *
 * It is also a FLOOR rather than a tombstone for one value: it retires every
 * epoch at or below `realmEpoch` for that owner key, whether or not that epoch
 * ever reached this machine, so nothing below it can execute afterwards.
 */
export const browserReplReleaseRealmRequestSchema = lazySchema(() =>
  z.object({
    epicId: z.string().min(1),
    caller: browserReplCallerSchema,
    realmEpoch: browserRealmEpochSchema,
  }),
);
export type BrowserReplReleaseRealmRequest = z.infer<
  typeof browserReplReleaseRealmRequestSchema
>;

export const browserReplReleaseRealmResponseSchema = lazySchema(() =>
  z.object({
    released: z.boolean(),
  }),
);
export type BrowserReplReleaseRealmResponse = z.infer<
  typeof browserReplReleaseRealmResponseSchema
>;

export const browserReplReleaseRealmV10 = defineRpcContract({
  method: "browser.repl.releaseRealm",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: browserReplReleaseRealmRequestSchema,
  responseSchema: browserReplReleaseRealmResponseSchema,
});

/**
 * Interrupts the cell running in a routed realm, so the Stop the user presses
 * on the agent's machine reaches the machine the cell is actually on.
 * A local stop could report `idle` while the remote cell keeps running.
 *
 * The response is the target's OWN stop status, unchanged: `idle` (nothing was
 * running), `stopped` (the cell was interrupted and nothing is still in an
 * adapter call), `outcome_unknown` (interrupted, but a raw adapter call may
 * still be in flight there). There is deliberately no fourth value here for
 * "the machine could not be reached": that is not something the target can
 * ever say about itself, so it is minted by the ORIGIN when this dial fails
 * and never travels on the wire.
 */
export const browserReplStopCellRequestSchema = lazySchema(() =>
  z.object({
    epicId: z.string().min(1),
    caller: browserReplCallerSchema,
    realmEpoch: browserRealmEpochSchema,
    /** The cell this stop means; see {@link browserReplCellSequenceSchema}. */
    cellSequence: browserReplCellSequenceSchema,
  }),
);
export type BrowserReplStopCellRequest = z.infer<
  typeof browserReplStopCellRequestSchema
>;

export const browserReplStopCellResponseSchema = lazySchema(() =>
  z.object({
    status: z.enum(["idle", "stopped", "outcome_unknown"]),
  }),
);
export type BrowserReplStopCellResponse = z.infer<
  typeof browserReplStopCellResponseSchema
>;

export const browserReplStopCellV10 = defineRpcContract({
  method: "browser.repl.stopCell",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: browserReplStopCellRequestSchema,
  responseSchema: browserReplStopCellResponseSchema,
});

/**
 * The dial BACK: a cell suspended on the browser's host asks the agent's host
 * for a person's decision, because the approval card belongs in the agent's
 * chat and that chat lives on the agent's machine. The browser's host is the
 * caller here and the agent's host resolves it, the reverse of every other
 * verb in this family.
 *
 * The request names the cell asking - the same `(caller, realmEpoch,
 * cellSequence)` the cell verb carried in - and the agent's host answers only
 * for the cell it currently has in flight on the asking host. A realm it has
 * already re-homed or released cannot raise a card, however late its question
 * arrives.
 *
 * The cell stays suspended on the browser's host until this answers, bounded
 * by the cell's own deadline there rather than by anything of its own: the
 * approval wait has no deadline of its own on a local realm either.
 */
export const browserReplApprovalSchema = lazySchema(() =>
  z.object({
    approvalId: z.string().min(1),
    toolName: z.string().min(1),
    description: z.string(),
    /** The card's input, as the confirmation surface on the origin renders it. */
    input: z.record(z.string(), z.unknown()).nullable(),
  }),
);
export type BrowserReplApproval = z.infer<typeof browserReplApprovalSchema>;

export const browserReplRequestApprovalRequestSchema = lazySchema(() =>
  z.object({
    epicId: z.string().min(1),
    caller: browserReplCallerSchema,
    realmEpoch: browserRealmEpochSchema,
    /** The cell asking; see {@link browserReplCellSequenceSchema}. */
    cellSequence: browserReplCellSequenceSchema,
    approval: browserReplApprovalSchema,
  }),
);
export type BrowserReplRequestApprovalRequest = z.infer<
  typeof browserReplRequestApprovalRequestSchema
>;

/**
 * A DELIVERED decision. `approved: false` is a person's (or the origin's
 * policy's) "no"; a question the origin will not answer at all - no such cell
 * in flight, the registration gone - is a refusal thrown on the wire, never
 * a fabricated decision.
 */
export const browserReplRequestApprovalResponseSchema = lazySchema(() =>
  z.object({
    approved: z.boolean(),
    reason: z.string().nullable(),
  }),
);
export type BrowserReplRequestApprovalResponse = z.infer<
  typeof browserReplRequestApprovalResponseSchema
>;

export const browserReplRequestApprovalV10 = defineRpcContract({
  method: "browser.repl.requestApproval",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: browserReplRequestApprovalRequestSchema,
  responseSchema: browserReplRequestApprovalResponseSchema,
});

/** A host asks the chat's computer to promote it in place. Omitted details
 * stay untouched. A repeat on a bot leaves both details unchanged. */
export const hostAgentMakeBotV10 = defineRpcContract({
  method: "host.agent.makeBot",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: lazySchema(() =>
    z.strictObject({
      epicId: z.string().min(1),
      senderAgentId: z.string().min(1),
      senderFacts: z.strictObject({ hostId: z.string().min(1) }),
      chatId: z.string().min(1),
      name: z.string().trim().min(1).optional(),
      description: chatDescriptionSchema.regex(/\S/).optional(),
    }),
  ),
  responseSchema: lazySchema(() =>
    z.object({ status: z.enum(["changed", "already-there"]) }),
  ),
});

/** A host asks the chat's computer to set its title. That computer stamps the
 * time, so the last rename to arrive stays. */
export const hostAgentRenameChatV10 = defineRpcContract({
  method: "host.agent.renameChat",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: lazySchema(() =>
    z.strictObject({
      epicId: z.string().min(1),
      senderAgentId: z.string().min(1),
      senderFacts: z.strictObject({ hostId: z.string().min(1) }),
      chatId: z.string().min(1),
      title: z.string().trim().min(1),
    }),
  ),
  responseSchema: lazySchema(() => z.object({ updated: z.boolean() })),
});
