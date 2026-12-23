/**
 * `sessionImport.scan@1.0` - versioned streaming-RPC contract for discovering
 * the native CLI sessions a user could bring into Traycer.
 *
 * Subscribing makes the host read the vendors' own session directories
 * (`~/.claude/projects`, `~/.codex/sessions`, …) - the ONLY moment it ever
 * does; there is no background scanning. Reads are metadata-only and strictly
 * read-only: a scan never writes, moves, or deletes anything the vendor owns.
 *
 * Groups are emitted one frame per folder, rather than as one list. The host
 * walks the providers side by side and sends a provider's folders when that
 * provider's walk ends. A folder's membership spans providers, so a `group`
 * frame is the folder as known so far: when a later provider adds sessions to
 * a folder already sent, the folder is sent again with the fuller list, and a
 * client replaces the earlier frame for the same location. A host that walks
 * the providers one after another sends each folder once, after the last.
 * `providerFailed` is sent the moment a provider gives up, which is what lets
 * the wizard grey that provider out while the rest of the scan is still
 * running.
 *
 * Server frames:
 *
 * - `started`        - emitted once, before any directory is opened.
 * - `group`          - one repo folder's candidates, as known from the
 *                      providers walked so far. May repeat for a location;
 *                      the latest frame for it replaces the earlier ones.
 * - `providerFailed` - one provider could not be scanned at all; the others
 *                      keep walking. Sent during the walk rather than as a
 *                      field on `complete`, so the wizard can grey that
 *                      provider's section out WHILE the scan is still
 *                      running, which is exactly when the user is looking at
 *                      it.
 * - `complete`       - terminal frame; carries the totals the header shows.
 * - `pong`           - heartbeat response.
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

/**
 * `providers: null` scans every provider the host has a reader for - the
 * wizard's default. A non-empty list narrows it, which is what the per-
 * provider filter inside the wizard submits.
 */
export const sessionImportScanOpenRequestSchema = lazySchema(() =>
  z.object({
    // `null` means every provider; a list narrows it and must name at least one,
    // because an empty list is a scan that can only ever return nothing - which
    // is a client bug, not a request worth serving.
    providers: z.array(guiHarnessIdSchema).min(1).nullable(),
    // Epoch ms; sessions last active before this are not scanned at all. The
    // wizard's scan-window control ("Last 2 weeks") lives here rather than as a
    // client-side filter so the host never pays to enumerate work the user is
    // not being shown. `null` scans everything.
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
 * Frozen server-frame shape as `cli-v1.3.0` / `host-v1.3.0` shipped @1.0 and
 * @1.1: identical to the live union above except every harness slot is pinned
 * to the twenty ids those peers strict-decode.
 *
 * Only the SERVER frame is frozen. `sessionImportScanOpenRequestSchema` stays
 * on the live enum because it is a client->host slot - widening what a caller
 * may ask for cannot break a released host, which simply has no reader for an
 * id it does not know.
 *
 * Streams carry no downgrade bridge (`RELEASE-INVARIANT.md`: v1 stream peers
 * reconnect on a mismatched major rather than bridging), so the freeze is the
 * whole mechanism here - there is nothing to project a newer row through. The
 * host must therefore GATE EMISSION on the negotiated minor and never hand an
 * Antigravity row to a <1.2 subscriber.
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

/**
 * Frozen server-frame shape as the 1.5.0 tags shipped @1.2: the live union
 * with every harness slot pinned to the twenty-one ids those peers
 * strict-decode (through Antigravity). Same mechanism as the pre-Antigravity
 * copy above, one release later: the host must keep a later id out of every
 * frame it sends a <1.3 subscriber.
 */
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

/**
 * @1.2 is the first minor whose frames may carry an Antigravity row. Nothing
 * else changes: the capability signal is the negotiated minor, exactly as
 * @1.0 -> @1.1 established, and a host must keep the id out of every frame it
 * sends a <1.2 subscriber.
 */
export const sessionImportScanV12 = defineStreamRpcContract({
  method: "sessionImport.scan",
  schemaVersion: { major: 1, minor: 2 } as const,
  openRequestSchema: sessionImportScanOpenRequestSchema,
  // Frozen at the harness ids the 1.5.0 tags shipped.
  serverFrameSchema: sessionImportScanServerFrameSchemaPreCommandCode,
  clientFrameSchema: sessionImportScanClientFrameSchema,
});

/**
 * @1.3 is the first minor whose frames may carry a harness added after 1.5.0
 * (Command Code is the first). Nothing else changes: the capability signal is
 * the negotiated minor, and a host must keep such an id out of every frame it
 * sends a <1.3 subscriber.
 */
export const sessionImportScanV13 = defineStreamRpcContract({
  method: "sessionImport.scan",
  schemaVersion: { major: 1, minor: 3 } as const,
  openRequestSchema: sessionImportScanOpenRequestSchema,
  serverFrameSchema: sessionImportScanServerFrameSchema,
  clientFrameSchema: sessionImportScanClientFrameSchema,
});
