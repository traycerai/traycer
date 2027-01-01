import { z } from "zod";
import {
  defineRpcContract,
  defineUpgradePath,
} from "@traycer/protocol/framework/index";
// Keep the attempt import type-only. The renderer imports this registry,
// so check the wire vocabulary without adding a runtime dependency here.
import type {
  HostUpdateAttemptContinuation,
  HostUpdateAttemptExecution,
  HostUpdateAttemptPhase,
  HostUpdateTrigger,
} from "@traycer/protocol/config/host-update-attempt";
// The install and exit constants below are browser-safe value imports.
import { hostInstallSourceKindSchema } from "@traycer/protocol/config/installation-records";
import { HOST_PREVIOUS_EXIT_KINDS } from "@traycer/protocol/config/host-previous-exit-kinds";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";

export const hostStatusV10 = defineRpcContract({
  method: "host.status",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: lazySchema(() => z.object({})),
  responseSchema: lazySchema(() =>
    z.object({
      ready: z.boolean(),
      hostVersion: z.string(),
      protocolVersion: z.object({
        major: z.number().int().nonnegative(),
        minor: z.number().int().nonnegative(),
      }),
    }),
  ),
});

/**
 * Mirror the internal HostUpdateProgress without importing the private
 * package. Use null when there is no update progress to report.
 */
export const hostUpdateProgressStateSchema = lazySchema(() =>
  z.enum(["updating", "failed"]),
);
export type HostUpdateProgressState = z.infer<
  typeof hostUpdateProgressStateSchema
>;

export const hostStatusUpdateProgressSchema = lazySchema(() =>
  z.object({
    state: hostUpdateProgressStateSchema,
    error: z.string().nullable(),
  }),
);
export type HostStatusUpdateProgress = z.infer<
  typeof hostStatusUpdateProgressSchema
>;

/**
 * Freeze V1 for host.status 1.2–1.5, including attempts from 1.3, and
 * host.restart 1.2. Old and new hosts share an awareness room without
 * negotiation, so hostRuntimeStatus must stay V1. Add counts behind a new
 * RPC minor. A null breakdown means unknown.
 */
export const hostBusyBreakdownV1Schema = lazySchema(() =>
  z.object({
    workingAgents: z.number().int().nonnegative(),
    activeTerminalAgents: z.number().int().nonnegative(),
    busyTerminals: z.number().int().nonnegative(),
  }),
);
export type HostBusyBreakdownV1 = z.infer<typeof hostBusyBreakdownV1Schema>;
/**
 * Keep existing clients on V1. Name HostBusyBreakdownV2 for extra counts.
 */
export type HostBusyBreakdown = HostBusyBreakdownV1;

/**
 * V1 plus two informational counts, first carried by `host.status` @1.6 and
 * `host.restart` @1.3.
 *
 * - `shells` - managed commands with a live process or a pending spawn
 *   (`interrupted` and `stopped` records excluded).
 * - `scheduledWakes` - armed wake timers across the host's loaded chat
 *   sessions.
 *
 * Only V1 counts contribute to busySessionCount. Adding shells or wakes
 * could count an active chat twice. Other work, including shells that
 * cannot relaunch, can still block restart. The quit prompt needs null
 * for unreported counts and zero for confirmed absence.
 */
export const hostBusyBreakdownV2Schema = lazySchema(() =>
  hostBusyBreakdownV1Schema.extend({
    shells: z.number().int().nonnegative().nullable(),
    scheduledWakes: z.number().int().nonnegative().nullable(),
  }),
);
export type HostBusyBreakdownV2 = z.infer<typeof hostBusyBreakdownV2Schema>;

/**
 * Use null for unreported shell and wake counts on status and restart.
 * Zero would imply confirmed absence. Neither count determines busy state.
 */
export function upgradeHostBusyBreakdownV1ToV2(
  breakdown: HostBusyBreakdownV1,
): HostBusyBreakdownV2 {
  return {
    workingAgents: breakdown.workingAgents,
    activeTerminalAgents: breakdown.activeTerminalAgents,
    busyTerminals: breakdown.busyTerminals,
    shells: null,
    scheduledWakes: null,
  };
}

/**
 * Keep drain data on host.status to preserve the v1.0 method set. It drives
 * the busy badge and update prompt.
 */
export const hostStatusV11 = defineRpcContract({
  method: "host.status",
  schemaVersion: { major: 1, minor: 1 } as const,
  requestSchema: lazySchema(() => z.object({})),
  responseSchema: lazySchema(() =>
    z.object({
      ready: z.boolean(),
      hostVersion: z.string(),
      protocolVersion: z.object({
        major: z.number().int().nonnegative(),
        minor: z.number().int().nonnegative(),
      }),
      busy: z.boolean(),
      /**
       * Sessions blocking drain. The prompt can name how many will end
       * only with a reported count. Null means unknown.
       */
      busySessionCount: z.number().int().nonnegative().nullable(),
      updateProgress: hostStatusUpdateProgressSchema.nullable(),
    }),
  ),
});

/**
 * The total still serves older clients. A null breakdown means the host
 * did not report how the total splits.
 */
export const hostStatusV12 = defineRpcContract({
  method: "host.status",
  schemaVersion: { major: 1, minor: 2 } as const,
  requestSchema: lazySchema(() => z.object({})),
  responseSchema: lazySchema(() =>
    z.object({
      ready: z.boolean(),
      hostVersion: z.string(),
      protocolVersion: z.object({
        major: z.number().int().nonnegative(),
        minor: z.number().int().nonnegative(),
      }),
      busy: z.boolean(),
      /**
       * Total busy items blocking an update drain (the sum of
       * `busyBreakdown` when that is present). `null` means the host did not
       * report a count — NOT that it reported zero.
       */
      busySessionCount: z.number().int().nonnegative().nullable(),
      updateProgress: hostStatusUpdateProgressSchema.nullable(),
      busyBreakdown: hostBusyBreakdownV1Schema.nullable(),
    }),
  ),
});

// ---- v1.3: the durable update attempt ---------------------------------------
//
// The attempt adds phase, target, continuation and liveness. Preserve the
// two-state updateProgress signal for older peers.

const hostUpdateOperationPhaseSchema = lazySchema(() =>
  z.enum([
    "downloading",
    "preparing",
    "applying",
    "waiting-for-work",
    "waiting-to-activate",
    "restarting",
    "verifying",
    "complete",
    "failed",
    "superseded",
  ]),
);
const hostUpdateOperationExecutionSchema = lazySchema(() =>
  z.enum(["active", "parked", "terminal"]),
);
const hostUpdateOperationContinuationSchema = lazySchema(() =>
  z.enum(["resume-apply", "activate"]).nullable(),
);
const hostUpdateOperationTriggerSchema = lazySchema(() =>
  z.enum(["manual", "automatic", "support-floor"]),
);

// Check assignability both ways so no record phase disappears on the wire
// and no wire variant lacks a matching record variant.
type WireEquals<A, B> = [A] extends [B]
  ? [B] extends [A]
    ? true
    : never
  : never;
const _updateOperationVocabularyAgrees: [
  WireEquals<
    z.infer<typeof hostUpdateOperationPhaseSchema>,
    HostUpdateAttemptPhase
  >,
  WireEquals<
    z.infer<typeof hostUpdateOperationExecutionSchema>,
    HostUpdateAttemptExecution
  >,
  WireEquals<
    z.infer<typeof hostUpdateOperationContinuationSchema>,
    HostUpdateAttemptContinuation
  >,
  WireEquals<
    z.infer<typeof hostUpdateOperationTriggerSchema>,
    HostUpdateTrigger
  >,
] = [true, true, true, true];
void _updateOperationVocabularyAgrees;

/**
 * The host can probe the local lock. Interrupted requires proof of no
 * live holder. An inconclusive probe establishes neither activity nor
 * abandonment.
 */
export const hostUpdateOperationLivenessSchema = lazySchema(() =>
  z.enum(["active", "parked", "terminal", "interrupted", "indeterminate"]),
);
export type HostUpdateOperationLiveness = z.infer<
  typeof hostUpdateOperationLivenessSchema
>;

/**
 * A clean read with no attempt yields none. Corrupt, unreadable or
 * unsupported records yield unavailable and must remain visible in
 * Diagnostics for deliberate repair. Null on the enclosing field means
 * no report. Keep the arms shared across versions except for the attempt
 * breakdown, frozen at V1 through host.status 1.5.
 */
const hostStatusUpdateOperationNoneSchema = lazySchema(() =>
  z.object({ kind: z.literal("none") }),
);
const hostStatusUpdateOperationUnavailableSchema = lazySchema(() =>
  z.object({
    kind: z.literal("unavailable"),
    reason: z.enum(["corrupt", "unsupported-version", "unreadable"]),
    /** Diagnostic detail where the host has one; never a user-facing string. */
    cause: z.string().nullable(),
  }),
);
const hostStatusUpdateOperationAttemptV1Schema = lazySchema(() =>
  z.object({
    kind: z.literal("attempt"),
    // Within an attemptId, compare generation then sequence. Omit timestamps
    // so clock skew cannot change the ordering.
    attemptId: z.string().min(1),
    generation: z.number().int().positive(),
    sequence: z.number().int().positive(),
    targetVersion: z.string().min(1),
    trigger: hostUpdateOperationTriggerSchema,
    phase: hostUpdateOperationPhaseSchema,
    execution: hostUpdateOperationExecutionSchema,
    continuation: hostUpdateOperationContinuationSchema,
    progress: z
      .object({
        percent: z.number().nullable(),
        bytes: z.number().nullable(),
        totalBytes: z.number().nullable(),
      })
      .nullable(),
    liveness: hostUpdateOperationLivenessSchema,
    /** Why liveness is `indeterminate`, when it is. `null` otherwise. */
    livenessCause: z.string().nullable(),
    // Pair the phase with this response's drain counts to avoid mixing
    // polls. Busy state is sampled after any lock probe. Null means unknown.
    busySessionCount: z.number().int().nonnegative().nullable(),
    busyBreakdown: hostBusyBreakdownV1Schema.nullable(),
    error: z
      .object({
        code: z.string(),
        message: z.string(),
        phase: z.string(),
      })
      .nullable(),
  }),
);
export const hostStatusUpdateOperationSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    hostStatusUpdateOperationNoneSchema,
    hostStatusUpdateOperationUnavailableSchema,
    hostStatusUpdateOperationAttemptV1Schema,
  ]),
);
export type HostStatusUpdateOperation = z.infer<
  typeof hostStatusUpdateOperationSchema
>;

/**
 * At 1.6 the nested and top-level breakdowns must both use V2 so the
 * phase and status describe the same kinds of work.
 */
export const hostStatusUpdateOperationV2Schema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    hostStatusUpdateOperationNoneSchema,
    hostStatusUpdateOperationUnavailableSchema,
    hostStatusUpdateOperationAttemptV1Schema.extend({
      busyBreakdown: hostBusyBreakdownV2Schema.nullable(),
    }),
  ]),
);
export type HostStatusUpdateOperationV2 = z.infer<
  typeof hostStatusUpdateOperationV2Schema
>;

/**
 * What this host can do with schema-v2 attempt evidence.
 *
 * ## The fail-closed obligation, and exactly what it is scoped to
 *
 * When update-executor-cohort.ts enables attempt authority on Desktop,
 * require attempt authority before applyStaged or activateInstalled for
 * that cohort. Refuse null or legacy authority. Legacy execution continues
 * while that cohort is disabled. In shadow mode the capability is evidence.
 *
 * The v1.2 upgrade sets updateTransaction and updateOperation to null.
 * This means neither was reported. Automation hosts also send both null.
 * A host reporting attempt status uses none when it has no attempt to show.
 */
export const hostUpdateTransactionCapabilitySchema = lazySchema(() =>
  z.object({
    // A plain integer, not `z.literal(2)`: a literal would make a future v3 an
    // enum-value growth, which the registry validator refuses on a response
    // without an emission-gated declaration.
    recordSchemaVersion: z.number().int().positive(),
    /** Which execution authority this host currently selects. */
    authority: z.enum(["legacy", "attempt"]),
  }),
);
export type HostUpdateTransactionCapability = z.infer<
  typeof hostUpdateTransactionCapabilitySchema
>;

export const hostStatusV13 = defineRpcContract({
  method: "host.status",
  schemaVersion: { major: 1, minor: 3 } as const,
  requestSchema: lazySchema(() => z.object({})),
  responseSchema: lazySchema(() =>
    z.object({
      ready: z.boolean(),
      hostVersion: z.string(),
      protocolVersion: z.object({
        major: z.number().int().nonnegative(),
        minor: z.number().int().nonnegative(),
      }),
      busy: z.boolean(),
      busySessionCount: z.number().int().nonnegative().nullable(),
      /**
       * The released coarse marker, unchanged. Still the ONLY update signal a
       * pre-1.3 peer receives, so it keeps its exact current meaning: set while
       * an update is in flight on this box, `null` otherwise.
       */
      updateProgress: hostStatusUpdateProgressSchema.nullable(),
      busyBreakdown: hostBusyBreakdownV1Schema.nullable(),
      /**
       * For a pre-1.3 peer null means unreported. Fall back to updateProgress
       * because an update may still be running.
       */
      updateOperation: hostStatusUpdateOperationSchema.nullable(),
      updateTransaction: hostUpdateTransactionCapabilitySchema.nullable(),
    }),
  ),
});

/**
 * The build's chat format and the last complete survey of its data directory.
 * `survey` distinguishes not yet checked, checked empty, and failed to read.
 * `onDiskMax: null` is only an empty-directory claim when survey is complete;
 * it must never be interpreted as format zero or a successful read otherwise.
 * `epicCount` counts stores found, including ones whose stamp was unreadable;
 * it is not a count of epics at the maximum format.
 */
export const hostStatusStoreFormatsSchema = lazySchema(() =>
  z.object({
    chatDb: z.object({
      current: z.number().int().positive(),
      onDiskMax: z.number().int().positive().nullable(),
      epicCount: z.number().int().nonnegative(),
      // Pending precedes the first full walk. Failed means a root or store
      // could not be read.
      survey: z.enum(["pending", "complete", "failed"]),
    }),
  }),
);
export type HostStatusStoreFormats = z.infer<
  typeof hostStatusStoreFormatsSchema
>;

export const hostStatusV14 = defineRpcContract({
  method: "host.status",
  schemaVersion: { major: 1, minor: 4 } as const,
  requestSchema: hostStatusV13.requestSchema,
  responseSchema: lazySchema(() =>
    hostStatusV13.responseSchema.extend({
      // A pre-1.4 peer did not report its formats. Manufacturing the current
      // build's format here would authorize offers using another host's data.
      storeFormats: hostStatusStoreFormatsSchema.nullable(),
    }),
  ),
});

// v1.0 supplies neither busy nor progress data. False is safe for the badge.
// Keep the count null so the drain UI withholds force when it cannot say
// how many sessions would end.
export const hostStatusUpgradeV10ToV11 = defineUpgradePath<
  typeof hostStatusV10,
  typeof hostStatusV11
>({
  from: hostStatusV10.schemaVersion,
  to: hostStatusV11.schemaVersion,
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => ({
    ...response,
    busy: false,
    busySessionCount: null,
    updateProgress: null,
  }),
});

// v1.1 can report a total. Leave the unknown split null for the drain UI.
export const hostStatusUpgradeV11ToV12 = defineUpgradePath<
  typeof hostStatusV11,
  typeof hostStatusV12
>({
  from: hostStatusV11.schemaVersion,
  to: hostStatusV12.schemaVersion,
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => ({
    ...response,
    busyBreakdown: null,
  }),
});

// Null preserves the updateProgress fallback and prevents a v1.2 peer
// from appearing to support attempt authority.
export const hostStatusUpgradeV12ToV13 = defineUpgradePath<
  typeof hostStatusV12,
  typeof hostStatusV13
>({
  from: hostStatusV12.schemaVersion,
  to: hostStatusV13.schemaVersion,
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => ({
    ...response,
    updateOperation: null,
    updateTransaction: null,
  }),
});

export const hostStatusUpgradeV13ToV14 = defineUpgradePath<
  typeof hostStatusV13,
  typeof hostStatusV14
>({
  from: hostStatusV13.schemaVersion,
  to: hostStatusV14.schemaVersion,
  upgradeRequest: (request) => request,
  // Unknown survey results imply neither empty storage nor compatibility.
  upgradeResponse: (response) => ({ ...response, storeFormats: null }),
});

/**
 * To match the CLI floor, use install.json source and version together
 * with the installed executable's version.json formats. The running
 * build's current format cannot establish upgrade safety. A bundled
 * local-file install may require a format check or disk walk even for
 * a registry upgrade.
 *
 * Missing, unreadable or malformed sidecars yield null. Without declared
 * formats, the CLI can use a local file's released runtime version, which
 * this report omits. Otherwise it falls back to the recorded version.
 */
export const hostStatusInstallSchema = lazySchema(() =>
  z.object({
    source: hostInstallSourceKindSchema,
    version: z.string().min(1),
    declaredFormats: z
      .object({ chatDb: z.number().int().positive() })
      .nullable(),
  }),
);
export type HostStatusInstall = z.infer<typeof hostStatusInstallSchema>;

export const hostStatusV15 = defineRpcContract({
  method: "host.status",
  schemaVersion: { major: 1, minor: 5 } as const,
  requestSchema: hostStatusV14.requestSchema,
  responseSchema: lazySchema(() =>
    hostStatusV14.responseSchema.extend({
      // `null` is "no install record" - an unmanaged host, a dev host run from
      // source, or a record this build could not read - and a client treats it
      // as a registry install (the only identity the version shortcut serves),
      // which is what it did before the field existed.
      install: hostStatusInstallSchema.nullable(),
    }),
  ),
});

export const hostStatusUpgradeV14ToV15 = defineUpgradePath<
  typeof hostStatusV14,
  typeof hostStatusV15
>({
  from: hostStatusV14.schemaVersion,
  to: hostStatusV15.schemaVersion,
  upgradeRequest: (request) => request,
  // A pre-1.5 peer omits install. Upgrade to null so the format check
  // can fall back to the running version and current format.
  upgradeResponse: (response) => ({ ...response, install: null }),
});

/**
 * v1.6 adds shells and scheduled wakes at both depths. Parsing through
 * older schemas strips both keys from both breakdowns.
 */
export const hostStatusV16 = defineRpcContract({
  method: "host.status",
  schemaVersion: { major: 1, minor: 6 } as const,
  requestSchema: hostStatusV15.requestSchema,
  responseSchema: lazySchema(() =>
    hostStatusV15.responseSchema.extend({
      busyBreakdown: hostBusyBreakdownV2Schema.nullable(),
      updateOperation: hostStatusUpdateOperationV2Schema.nullable(),
    }),
  ),
});

/**
 * Lifts a v1.5 `updateOperation` to v1.6: only the attempt arm carries a
 * breakdown, and a `null` breakdown (the host did not say) stays `null`.
 */
function upgradeUpdateOperationV1ToV2(
  operation: HostStatusUpdateOperation,
): HostStatusUpdateOperationV2 {
  if (operation.kind !== "attempt") return operation;
  return {
    ...operation,
    busyBreakdown:
      operation.busyBreakdown === null
        ? null
        : upgradeHostBusyBreakdownV1ToV2(operation.busyBreakdown),
  };
}

// Preserve null breakdowns. Older hosts leave shells and scheduled wakes
// unknown at both depths, so a quit prompt cannot claim they are idle.
export const hostStatusUpgradeV15ToV16 = defineUpgradePath<
  typeof hostStatusV15,
  typeof hostStatusV16
>({
  from: hostStatusV15.schemaVersion,
  to: hostStatusV16.schemaVersion,
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => ({
    ...response,
    busyBreakdown:
      response.busyBreakdown === null
        ? null
        : upgradeHostBusyBreakdownV1ToV2(response.busyBreakdown),
    updateOperation:
      response.updateOperation === null
        ? null
        : upgradeUpdateOperationV1ToV2(response.updateOperation),
  }),
});

/**
 * The host process's own memory, in bytes: the V8 heap limit it was started
 * with, the heap in use, and the resident set. Read when the reply is built,
 * so it is the host as it is now.
 */
export const hostStatusProcessMemorySchema = lazySchema(() =>
  z.object({
    heapLimitBytes: z.number().int().nonnegative(),
    heapUsedBytes: z.number().int().nonnegative(),
    rssBytes: z.number().int().nonnegative(),
  }),
);
export type HostStatusProcessMemory = z.infer<
  typeof hostStatusProcessMemorySchema
>;

/**
 * Null means an older peer or a failed memory reading. Earlier response
 * schemas strip processMemory.
 */
export const hostStatusV17 = defineRpcContract({
  method: "host.status",
  schemaVersion: { major: 1, minor: 7 } as const,
  requestSchema: hostStatusV16.requestSchema,
  responseSchema: lazySchema(() =>
    hostStatusV16.responseSchema.extend({
      processMemory: hostStatusProcessMemorySchema.nullable(),
    }),
  ),
});

export const hostStatusUpgradeV16ToV17 = defineUpgradePath<
  typeof hostStatusV16,
  typeof hostStatusV17
>({
  from: hostStatusV16.schemaVersion,
  to: hostStatusV17.schemaVersion,
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => ({ ...response, processMemory: null }),
});

/**
 * Whether messages to and from agents on this account's other hosts are
 * flowing. `paused` is a host that is serving but whose cross-host messages
 * wait - the inbound lane parked or backing off, or the cloud refusing the
 * messaging calls - and it is reported as degraded, never as offline.
 *
 * - `pausedSince`: when messages stopped flowing (epoch ms); null when `ok`.
 * - `nextRetryAt`: when the host tries again (epoch ms); null when `ok` or
 *   not known.
 * - `cause`: a diagnostic code (`breaker-open`, `upstream-unavailable`,
 *   `transient`, `authentication`), never copy. A string rather than an enum
 *   so a later code needs no new minor.
 */
export const hostStatusCrossHostMessagingSchema = lazySchema(() =>
  z.object({
    state: z.enum(["ok", "paused"]),
    pausedSince: z.number().int().nonnegative().nullable(),
    nextRetryAt: z.number().int().nonnegative().nullable(),
    cause: z.string().nullable(),
  }),
);
export type HostStatusCrossHostMessaging = z.infer<
  typeof hostStatusCrossHostMessagingSchema
>;

/**
 * Earlier schemas strip crossHostMessaging. Null means unreported and
 * cannot establish healthy delivery.
 */
export const hostStatusV18 = defineRpcContract({
  method: "host.status",
  schemaVersion: { major: 1, minor: 8 } as const,
  requestSchema: hostStatusV17.requestSchema,
  responseSchema: lazySchema(() =>
    hostStatusV17.responseSchema.extend({
      crossHostMessaging: hostStatusCrossHostMessagingSchema.nullable(),
    }),
  ),
});

export const hostStatusUpgradeV17ToV18 = defineUpgradePath<
  typeof hostStatusV17,
  typeof hostStatusV18
>({
  from: hostStatusV17.schemaVersion,
  to: hostStatusV18.schemaVersion,
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => ({ ...response, crossHostMessaging: null }),
});

/**
 * One running agent on the host, as `host.status` @1.9 lists it: a GUI chat
 * with a live session, or a terminal agent whose process runs. `name` is the
 * chat's or terminal's title, sent only to the caller who owns the session;
 * any other caller reads `null` (a session in someone else's task).
 */
export const hostStatusAgentSessionSchema = lazySchema(() =>
  z.object({
    kind: z.enum(["chat", "terminal-agent"]),
    /** The task (epic) it runs in; `null` when private or unknown to the caller. */
    taskId: z.string().nullable(),
    /**
     * Canonical chat or terminal-agent session id only for its owner. Other
     * callers receive an opaque response-local id that cannot open a session.
     */
    sessionId: z.string().min(1),
    name: z.string().nullable(),
    /** Mid-turn now: the live dot. */
    working: z.boolean(),
  }),
);
export type HostStatusAgentSession = z.infer<
  typeof hostStatusAgentSessionSchema
>;

/**
 * One open plain terminal, idle ones included. `name` is its title, sent
 * only to the caller who owns it.
 */
export const hostStatusTerminalSessionSchema = lazySchema(() =>
  z.object({
    /** The task (epic) it runs in; `null` when private or unknown to the caller. */
    taskId: z.string().nullable(),
    /**
     * Canonical terminal id only for its owner. Other callers receive an
     * opaque response-local id that cannot open a session.
     */
    sessionId: z.string().min(1),
    name: z.string().nullable(),
  }),
);
export type HostStatusTerminalSession = z.infer<
  typeof hostStatusTerminalSessionSchema
>;

/**
 * Every running agent and open terminal on the host, for the Sandboxes row's
 * pills and the Suspend, Stop and Destroy confirmations' lists. A list of
 * what is open, NOT a measure of work: `busySessionCount` and
 * `busyBreakdown` keep their meaning (what an update drain waits for), and
 * nothing that decides idleness reads this.
 */
export const hostStatusSessionsSchema = lazySchema(() =>
  z.object({
    agents: z.array(hostStatusAgentSessionSchema),
    terminals: z.array(hostStatusTerminalSessionSchema),
  }),
);
export type HostStatusSessions = z.infer<typeof hostStatusSessionsSchema>;

/**
 * Show a pre-1.9 peer's null sessions as unknown, never as an idle host.
 */
export const hostStatusV19 = defineRpcContract({
  method: "host.status",
  schemaVersion: { major: 1, minor: 9 } as const,
  requestSchema: hostStatusV18.requestSchema,
  responseSchema: lazySchema(() =>
    hostStatusV18.responseSchema.extend({
      sessions: hostStatusSessionsSchema.nullable(),
    }),
  ),
});

export const hostStatusUpgradeV18ToV19 = defineUpgradePath<
  typeof hostStatusV18,
  typeof hostStatusV19
>({
  from: hostStatusV18.schemaVersion,
  to: hostStatusV19.schemaVersion,
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => ({ ...response, sessions: null }),
});

/**
 * Check updatesExternallyManaged before offering versions. With
 * TRAYCER_HOST_UPDATES=external the deployer owns updates and install,
 * reconciliation and service operations refuse. The upgrade fills null for
 * older peers, so clients discover support on the first attempt.
 */
export const hostStatusV110 = defineRpcContract({
  method: "host.status",
  schemaVersion: { major: 1, minor: 10 } as const,
  requestSchema: hostStatusV19.requestSchema,
  responseSchema: lazySchema(() =>
    hostStatusV19.responseSchema.extend({
      updatesExternallyManaged: z.boolean().nullable(),
    }),
  ),
});

export const hostStatusUpgradeV19ToV110 = defineUpgradePath<
  typeof hostStatusV19,
  typeof hostStatusV110
>({
  from: hostStatusV19.schemaVersion,
  to: hostStatusV110.schemaVersion,
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => ({
    ...response,
    updatesExternallyManaged: null,
  }),
});

/**
 * How the host process that ran before this one ended, as the supervisor
 * recorded it (`@traycer/protocol/config/host-previous-exit`), read once at
 * boot. `kind` is that record's closed set; `endedAt` is epoch ms; the heap
 * numbers are the diagnostic report's, `null` when there was none.
 */
export const hostStatusPreviousExitSchema = lazySchema(() =>
  z.object({
    kind: z.enum(HOST_PREVIOUS_EXIT_KINDS),
    endedAt: z.number().int().nonnegative(),
    heapLimitBytes: z.number().int().nonnegative().nullable(),
    heapUsedBytes: z.number().int().nonnegative().nullable(),
  }),
);
export type HostStatusPreviousExit = z.infer<
  typeof hostStatusPreviousExitSchema
>;

/**
 * A null previousExit can mean an older peer or an absent or unreadable
 * supervisor record. It cannot confirm a clean exit.
 */
export const hostStatusV111 = defineRpcContract({
  method: "host.status",
  schemaVersion: { major: 1, minor: 11 } as const,
  requestSchema: hostStatusV110.requestSchema,
  responseSchema: lazySchema(() =>
    hostStatusV110.responseSchema.extend({
      previousExit: hostStatusPreviousExitSchema.nullable(),
    }),
  ),
});

export const hostStatusUpgradeV110ToV111 = defineUpgradePath<
  typeof hostStatusV110,
  typeof hostStatusV111
>({
  from: hostStatusV110.schemaVersion,
  to: hostStatusV111.schemaVersion,
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => ({ ...response, previousExit: null }),
});

/**
 * Older canvas clients require this bit to discover the Records stream.
 * It says nothing about access to a particular task or the format of its data.
 */
export const hostStatusV112 = defineRpcContract({
  method: "host.status",
  schemaVersion: { major: 1, minor: 12 } as const,
  requestSchema: hostStatusV111.requestSchema,
  responseSchema: lazySchema(() =>
    hostStatusV111.responseSchema.extend({
      recordsHub: z.boolean(),
    }),
  ),
});

// Earlier peers never advertised canvas support through host.status.
export const hostStatusUpgradeV111ToV112 = defineUpgradePath<
  typeof hostStatusV111,
  typeof hostStatusV112
>({
  from: hostStatusV111.schemaVersion,
  to: hostStatusV112.schemaVersion,
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => ({ ...response, recordsHub: false }),
});
