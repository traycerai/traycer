// Share candidate shapes so the wizard can submit what the scan offers.
import { z } from "zod";
import { guiHarnessIdSchema } from "@traycer/protocol/persistence/epic/foundation";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";

// The durable index uses (harness, nativeSessionId) to prevent duplicate
// imports. Chat IDs are generated separately.
export const sessionImportSelectionSchema = lazySchema(() =>
  z.object({
    harness: guiHarnessIdSchema,
    nativeSessionId: z.string().min(1),
  }),
);
export type SessionImportSelection = z.infer<
  typeof sessionImportSelectionSchema
>;

/**
 * The wizard groups failures by reason. The host logs run failures under
 * a fixed prefix for support reports. Wizard details can include paths
 * or task titles omitted from warnings.
 *
 * - source_unreadable means missing, inaccessible or corrupt vendor data.
 * - source_empty means no usable messages.
 * - workspace_bind_failed means the session's workspace binding failed.
 * - creation_failed covers epic or chat creation and seeding.
 * - internal_error covers other failures explained in detail.
 */
export const sessionImportFailureReasonSchema = lazySchema(() =>
  z.enum([
    "source_unreadable",
    "source_empty",
    "workspace_bind_failed",
    "creation_failed",
    "internal_error",
  ]),
);
export type SessionImportFailureReason = z.infer<
  typeof sessionImportFailureReasonSchema
>;

// Scanning only reads sessions, so reject binding or creation failures on
// candidate rows. A providerFailed frame classifies a provider-wide exception
// and can still use the full enum.
export const sessionImportUnreadableReasonSchema = lazySchema(() =>
  z.enum(["source_unreadable", "source_empty", "internal_error"]),
);
export type SessionImportUnreadableReason = z.infer<
  typeof sessionImportUnreadableReasonSchema
>;

// Scan 1.1 includes existing imported chats for browsing. Version 1.0
// filters them out. The native-session index enforces import-once either way.
// Unreadable rows share the run's reason and detail format for read failures.
export const sessionImportCandidateStateSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("importable") }),
    z.object({
      kind: z.literal("already_in_traycer"),
      epicId: z.string().min(1),
      chatId: z.string().min(1),
    }),
    z.object({
      kind: z.literal("unreadable"),
      reason: sessionImportUnreadableReasonSchema,
      detail: z.string(),
    }),
  ]),
);
export type SessionImportCandidateState = z.infer<
  typeof sessionImportCandidateStateSchema
>;

// Scans may read transcript rows for metadata. Leave messageCount null
// when counting would require the full message processing done at import.
export const sessionImportCandidateSchema = lazySchema(() =>
  z.object({
    harness: guiHarnessIdSchema,
    nativeSessionId: z.string().min(1),
    title: z.string().nullable(),
    firstPrompt: z.string().nullable(),
    createdAt: z.number(),
    updatedAt: z.number(),
    messageCount: z.number().int().nonnegative().nullable(),
    hasSubagents: z.boolean(),
    state: sessionImportCandidateStateSchema,
  }),
);
export type SessionImportCandidate = z.infer<
  typeof sessionImportCandidateSchema
>;

// Missing folders import without a workspace. Scan reports each folder so
// the wizard can show paths in its combined Deleted Folders group.
// Current hosts return null for workspaceId and register folders during
// import like Add Folder. Older hosts can supply a known workspace ID.
export const sessionImportGroupLocationSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    z.object({
      kind: z.literal("folder"),
      path: z.string(),
      workspaceId: z.string().nullable(),
    }),
    z.object({ kind: z.literal("missing_folder"), path: z.string() }),
  ]),
);
export type SessionImportGroupLocation = z.infer<
  typeof sessionImportGroupLocationSchema
>;

export const sessionImportGroupSchema = lazySchema(() =>
  z.object({
    location: sessionImportGroupLocationSchema,
    // Whether the folder is a git checkout. Carried so the wizard can rank
    // repos above loose folders - that ordering is the host's knowledge (it
    // resolved the repo root during grouping), not something a path reveals.
    gitBacked: z.boolean(),
    sessions: z.array(sessionImportCandidateSchema),
  }),
);
export type SessionImportGroup = z.infer<typeof sessionImportGroupSchema>;
