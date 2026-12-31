/**
 * Subscribing starts an on-demand scan for native CLI sessions.
 * The host checks its import index and leaves vendor files unchanged.
 *
 * Server frames:
 *
 * - Send `started` once before starting the provider scans.
 * - As each provider finishes, send a `group` for each folder it added
 *   sessions to. Clients replace the previous group for that location.
 * - Report `providerFailed` during the scan so the wizard can disable that
 *   provider while others continue. Keep sessions found before failure.
 * - End with `complete` and totals. Answer heartbeats with `pong`.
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
} from "@traycer/protocol/persistence/epic/foundation";
import {
  sessionImportCandidateSchema,
  sessionImportFailureReasonSchema,
  sessionImportGroupSchema,
} from "@traycer/protocol/host/session-import/candidate";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";

export const sessionImportScanOpenRequestSchema = lazySchema(() =>
  z.object({
    // null selects all supported providers. An empty list is a client error.
    providers: z.array(guiHarnessIdSchema).min(1).nullable(),
    // Epoch ms, or null for no cutoff. Filter on the host so readers can skip
    // older sessions. Keep undated entries to surface unreadable files.
    updatedAfter: z.number().nullable(),
  }),
);
export type SessionImportScanOpenRequest = z.infer<
  typeof sessionImportScanOpenRequestSchema
>;

const sessionImportScanTotalsSchema = lazySchema(() =>
  z.object({
    groups: z.number().int().nonnegative(),
    sessions: z.number().int().nonnegative(),
    importable: z.number().int().nonnegative(),
    alreadyInTraycer: z.number().int().nonnegative(),
    unreadable: z.number().int().nonnegative(),
  }),
);
export type SessionImportScanTotals = z.infer<
  typeof sessionImportScanTotalsSchema
>;

export const sessionImportScanServerFrameSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    z.object({
      kind: z.literal("started"),
      providers: z.array(guiHarnessIdSchema),
      hasBinaryPayload: z.literal(false),
    }),
    z.object({
      kind: z.literal("group"),
      group: sessionImportGroupSchema,
      hasBinaryPayload: z.literal(false),
    }),
    z.object({
      kind: z.literal("providerFailed"),
      harness: guiHarnessIdSchema,
      reason: sessionImportFailureReasonSchema,
      detail: z.string(),
      hasBinaryPayload: z.literal(false),
    }),
    z.object({
      kind: z.literal("complete"),
      totals: sessionImportScanTotalsSchema,
      hasBinaryPayload: z.literal(false),
    }),
    z.object({
      kind: z.literal("pong"),
      hasBinaryPayload: z.literal(false),
    }),
  ]),
);
export type SessionImportScanServerFrame = z.infer<
  typeof sessionImportScanServerFrameSchema
>;

export const sessionImportScanClientFrameSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    z.object({
      kind: z.literal("ping"),
      hasBinaryPayload: z.literal(false),
    }),
  ]),
);
export type SessionImportScanClientFrame = z.infer<
  typeof sessionImportScanClientFrameSchema
>;

/**
// Streams have no downgrade bridge. Versions 1.0 and 1.1 strictly decode
// the 20 pre-Antigravity IDs. Open requests use the live enum, so filter
// providers by negotiated minor before scanning to keep later IDs out of
// started, group and providerFailed frames.
 */
const sessionImportCandidateSchemaPreAntigravity = lazySchema(() =>
  sessionImportCandidateSchema.extend({
    harness: guiHarnessIdSchemaPreAntigravity,
  }),
);

const sessionImportGroupSchemaPreAntigravity = lazySchema(() =>
  sessionImportGroupSchema.extend({
    sessions: z.array(sessionImportCandidateSchemaPreAntigravity),
  }),
);

export const sessionImportScanServerFrameSchemaPreAntigravity = lazySchema(() =>
  z.discriminatedUnion("kind", [
    z.object({
      kind: z.literal("started"),
      providers: z.array(guiHarnessIdSchemaPreAntigravity),
      hasBinaryPayload: z.literal(false),
    }),
    z.object({
      kind: z.literal("group"),
      group: sessionImportGroupSchemaPreAntigravity,
      hasBinaryPayload: z.literal(false),
    }),
    z.object({
      kind: z.literal("providerFailed"),
      harness: guiHarnessIdSchemaPreAntigravity,
      reason: sessionImportFailureReasonSchema,
      detail: z.string(),
      hasBinaryPayload: z.literal(false),
    }),
    z.object({
      kind: z.literal("complete"),
      totals: sessionImportScanTotalsSchema,
      hasBinaryPayload: z.literal(false),
    }),
    z.object({
      kind: z.literal("pong"),
      hasBinaryPayload: z.literal(false),
    }),
  ]),
);

// Version 1.2 decodes the 21 IDs through Antigravity. Keep later IDs out
// of server frames sent to subscribers below 1.3.
const sessionImportCandidateSchemaPreCommandCode = lazySchema(() =>
  sessionImportCandidateSchema.extend({
    harness: guiHarnessIdSchemaPreCommandCode,
  }),
);

const sessionImportGroupSchemaPreCommandCode = lazySchema(() =>
  sessionImportGroupSchema.extend({
    sessions: z.array(sessionImportCandidateSchemaPreCommandCode),
  }),
);

export const sessionImportScanServerFrameSchemaPreCommandCode = lazySchema(() =>
  z.discriminatedUnion("kind", [
    z.object({
      kind: z.literal("started"),
      providers: z.array(guiHarnessIdSchemaPreCommandCode),
      hasBinaryPayload: z.literal(false),
    }),
    z.object({
      kind: z.literal("group"),
      group: sessionImportGroupSchemaPreCommandCode,
      hasBinaryPayload: z.literal(false),
    }),
    z.object({
      kind: z.literal("providerFailed"),
      harness: guiHarnessIdSchemaPreCommandCode,
      reason: sessionImportFailureReasonSchema,
      detail: z.string(),
      hasBinaryPayload: z.literal(false),
    }),
    z.object({
      kind: z.literal("complete"),
      totals: sessionImportScanTotalsSchema,
      hasBinaryPayload: z.literal(false),
    }),
    z.object({
      kind: z.literal("pong"),
      hasBinaryPayload: z.literal(false),
    }),
  ]),
);

export const sessionImportScanV10 = defineStreamRpcContract({
  method: "sessionImport.scan",
  schemaVersion: { major: 1, minor: 0 } as const,
  openRequestSchema: sessionImportScanOpenRequestSchema,
  serverFrameSchema: sessionImportScanServerFrameSchemaPreAntigravity,
  clientFrameSchema: sessionImportScanClientFrameSchema,
});

/**
 * @1.1 includes live imported sessions as `already_in_traycer` candidates.
 * The payload shapes are unchanged: the negotiated minor is the capability
 * signal. Hosts retain @1.0 filtering and totals for older subscribers.
 */
export const sessionImportScanV11 = defineStreamRpcContract({
  method: "sessionImport.scan",
  schemaVersion: { major: 1, minor: 1 } as const,
  openRequestSchema: sessionImportScanOpenRequestSchema,
  serverFrameSchema: sessionImportScanServerFrameSchemaPreAntigravity,
  clientFrameSchema: sessionImportScanClientFrameSchema,
});

/** Keep Antigravity out of all server frames below 1.2. */
export const sessionImportScanV12 = defineStreamRpcContract({
  method: "sessionImport.scan",
  schemaVersion: { major: 1, minor: 2 } as const,
  openRequestSchema: sessionImportScanOpenRequestSchema,
  // Frozen at the harness ids the 1.5.0 tags shipped.
  serverFrameSchema: sessionImportScanServerFrameSchemaPreCommandCode,
  clientFrameSchema: sessionImportScanClientFrameSchema,
});

/** IDs added after 1.5.0, starting with Command Code, require 1.3+. */
export const sessionImportScanV13 = defineStreamRpcContract({
  method: "sessionImport.scan",
  schemaVersion: { major: 1, minor: 3 } as const,
  openRequestSchema: sessionImportScanOpenRequestSchema,
  serverFrameSchema: sessionImportScanServerFrameSchema,
  clientFrameSchema: sessionImportScanClientFrameSchema,
});
