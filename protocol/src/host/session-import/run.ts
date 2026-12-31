/**
 * Subscribe once per submission. Parallel imports report one terminal progress
 * frame per selection in completion order. Match by (harness, nativeSessionId)
 * or index, never arrival order. New imports create a task per session.
 * Existing imports may share a task for a repository.
 *
 * ## The run outlives the socket, deliberately
 *
 * Import runs in the background through wizard closure or reload. Closing
 * the socket does not cancel it. Version 1 has no cancel operation.
 * Only one run can be active. While it runs, new subscriptions attach
 * and ignore their selections. Check runId. After started, replayed progress
 * can interleave with live updates so the subscriber cannot miss completion.
 * Older subscribers skip progress for unknown harnesses. Use complete.counts
 * for totals even when the replay has gaps.
 *
 * A host restart drops the run. Resubmit to resume. The durable index of
 * (harness, nativeSessionId) lets the host return skipped_already_imported.
 * A team import can reuse reserved IDs in place of the random proposals.
 *
 * Server frames:
 *
 * - `started`  - emitted once per subscription, including on re-attach.
 * - `progress` - one per selection, terminal for that selection.
 * - `complete` - terminal frame; carries the summary the wizard renders.
 * - `pong`     - heartbeat response.
 *
 * Client frames:
 *
 * - `ping` - heartbeat. No application client frames.
 */
import { z } from "zod";
import { defineStreamRpcContract } from "@traycer/protocol/framework/versioned-stream-rpc";
import {
  guiHarnessIdSchema,
  guiHarnessIdSchemaPreAntigravity,
  guiHarnessIdSchemaPreCommandCode,
  permissionModeSchema,
  permissionModeSchemaPreAuto,
} from "@traycer/protocol/persistence/epic/foundation";
import {
  sessionImportFailureReasonSchema,
  sessionImportSelectionSchema,
} from "@traycer/protocol/host/session-import/candidate";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";

// The failure vocabulary lives with the candidate shapes, so the scan's
// `unreadable` state and a run's `failed` outcome name the same causes.
export {
  sessionImportFailureReasonSchema,
  type SessionImportFailureReason,
} from "@traycer/protocol/host/session-import/candidate";

export const sessionImportRunOpenRequestSchema = lazySchema(() =>
  z.object({
    selections: z.array(sessionImportSelectionSchema),
    // Use the client's new-chat default. The host has no default and cannot
    // infer permissions from the source CLI. Attaching ignores this field.
    permissionMode: permissionModeSchema,
  }),
);
export type SessionImportRunOpenRequest = z.infer<
  typeof sessionImportRunOpenRequestSchema
>;

// Freeze 1.0 and 1.1 independently so new required fields cannot leak in.
// Even a current host must reject auto on these lines. Older wizards cannot
// represent chats created in that mode.
export const sessionImportRunOpenRequestSchemaPreAuto = lazySchema(() =>
  z.object({
    selections: z.array(sessionImportSelectionSchema),
    permissionMode: permissionModeSchemaPreAuto,
  }),
);

export const sessionImportOutcomeSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    z.object({
      kind: z.literal("imported"),
      epicId: z.string().min(1),
      chatId: z.string().min(1),
    }),
    z.object({
      kind: z.literal("skipped_already_imported"),
      epicId: z.string().min(1),
      chatId: z.string().min(1),
    }),
    z.object({
      kind: z.literal("failed"),
      reason: sessionImportFailureReasonSchema,
      detail: z.string(),
    }),
  ]),
);
export type SessionImportOutcome = z.infer<typeof sessionImportOutcomeSchema>;

export const sessionImportRunCountsSchema = lazySchema(() =>
  z.object({
    imported: z.number().int().nonnegative(),
    skippedAlreadyImported: z.number().int().nonnegative(),
    failed: z.number().int().nonnegative(),
  }),
);
export type SessionImportRunCounts = z.infer<
  typeof sessionImportRunCountsSchema
>;

// Share frames without harness IDs so only progress varies by harness roster.
const sessionImportRunStartedFrameSchema = lazySchema(() =>
  z.object({
    kind: z.literal("started"),
    runId: z.string().min(1),
    total: z.number().int().nonnegative(),
    // True means this subscription joined existing work and may see replays
    // unrelated to its own selections.
    attached: z.boolean(),
    hasBinaryPayload: z.literal(false),
  }),
);

const sessionImportRunCompleteFrameSchema = lazySchema(() =>
  z.object({
    kind: z.literal("complete"),
    runId: z.string().min(1),
    counts: sessionImportRunCountsSchema,
    hasBinaryPayload: z.literal(false),
  }),
);

const sessionImportRunPongFrameSchema = lazySchema(() =>
  z.object({
    kind: z.literal("pong"),
    hasBinaryPayload: z.literal(false),
  }),
);

const sessionImportRunProgressFrameSchema = lazySchema(() =>
  z.object({
    kind: z.literal("progress"),
    runId: z.string().min(1),
    index: z.number().int().nonnegative(),
    total: z.number().int().nonnegative(),
    harness: guiHarnessIdSchema,
    nativeSessionId: z.string().min(1),
    outcome: sessionImportOutcomeSchema,
    hasBinaryPayload: z.literal(false),
  }),
);

export const sessionImportRunServerFrameSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    sessionImportRunStartedFrameSchema,
    sessionImportRunProgressFrameSchema,
    sessionImportRunCompleteFrameSchema,
    sessionImportRunPongFrameSchema,
  ]),
);
export type SessionImportRunServerFrame = z.infer<
  typeof sessionImportRunServerFrameSchema
>;

// Version 1.0 strictly decodes 20 harness IDs. Streams have no downgrade
// bridge, so gate progress frames on the negotiated minor.
export const sessionImportRunServerFrameSchemaPreAntigravity = lazySchema(() =>
  z.discriminatedUnion("kind", [
    sessionImportRunStartedFrameSchema,
    sessionImportRunProgressFrameSchema.extend({
      harness: guiHarnessIdSchemaPreAntigravity,
    }),
    sessionImportRunCompleteFrameSchema,
    sessionImportRunPongFrameSchema,
  ]),
);

// Minors 1.1 and 1.2 accept 21 harness IDs through Antigravity. Withhold
// progress for later harnesses, including Command Code, below 1.3.
export const sessionImportRunServerFrameSchemaPreCommandCode = lazySchema(() =>
  z.discriminatedUnion("kind", [
    sessionImportRunStartedFrameSchema,
    sessionImportRunProgressFrameSchema.extend({
      harness: guiHarnessIdSchemaPreCommandCode,
    }),
    sessionImportRunCompleteFrameSchema,
    sessionImportRunPongFrameSchema,
  ]),
);

export const sessionImportRunClientFrameSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    z.object({
      kind: z.literal("ping"),
      hasBinaryPayload: z.literal(false),
    }),
  ]),
);
export type SessionImportRunClientFrame = z.infer<
  typeof sessionImportRunClientFrameSchema
>;

export const sessionImportRunV10 = defineStreamRpcContract({
  method: "sessionImport.run",
  schemaVersion: { major: 1, minor: 0 } as const,
  openRequestSchema: sessionImportRunOpenRequestSchemaPreAuto,
  serverFrameSchema: sessionImportRunServerFrameSchemaPreAntigravity,
  clientFrameSchema: sessionImportRunClientFrameSchema,
});

// Version 1.1 first allows Antigravity progress. Requests already accept
// the ID because clients select harnesses from their own roster.
export const sessionImportRunV11 = defineStreamRpcContract({
  method: "sessionImport.run",
  schemaVersion: { major: 1, minor: 1 } as const,
  openRequestSchema: sessionImportRunOpenRequestSchemaPreAuto,
  serverFrameSchema: sessionImportRunServerFrameSchemaPreCommandCode,
  clientFrameSchema: sessionImportRunClientFrameSchema,
});

// Minor 1.2 negotiates auto in the open request with unchanged server frames.
// Below 1.2 convert auto to auto_accept_edits before opening the run to avoid
// rejection. The generic fallback to supervised would silently tighten the
// user's default.
export const sessionImportRunV12 = defineStreamRpcContract({
  method: "sessionImport.run",
  schemaVersion: { major: 1, minor: 2 } as const,
  openRequestSchema: sessionImportRunOpenRequestSchema,
  serverFrameSchema: sessionImportRunServerFrameSchemaPreCommandCode,
  clientFrameSchema: sessionImportRunClientFrameSchema,
});

/**
 * @1.3 is the first minor whose `progress` frames may name a harness added
 * after 1.5.0 (Command Code is the first). No other shape delta over @1.2.
 */
export const sessionImportRunV13 = defineStreamRpcContract({
  method: "sessionImport.run",
  schemaVersion: { major: 1, minor: 3 } as const,
  openRequestSchema: sessionImportRunOpenRequestSchema,
  serverFrameSchema: sessionImportRunServerFrameSchema,
  clientFrameSchema: sessionImportRunClientFrameSchema,
});
