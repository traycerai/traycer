import { z } from "zod";
import {
  defineRpcContract,
  defineUpgradePath,
} from "@traycer/protocol/framework/index";
// TYPE-ONLY, and it must stay that way. This module is reachable from the RPC
// registry the renderer imports; `import type` is erased, so the wire
// vocabulary below can be pinned to the durable record's vocabulary without
// the renderer ever resolving a `config/*` module. See
// `config/host-update-attempt.ts`'s header for the pure/Node split that makes
// this safe.
import type {
  HostUpdateAttemptContinuation,
  HostUpdateAttemptExecution,
  HostUpdateAttemptPhase,
  HostUpdateTrigger,
} from "@traycer/protocol/config/host-update-attempt";
// A VALUE import, and a safe one: `installation-records` is the browser-safe
// half of the installation contracts (its header says why it was split from
// the Node readers), and `host/maintenance/schemas.ts` already puts these
// records on the wire the same way.
import { hostInstallSourceKindSchema } from "@traycer/protocol/config/installation-records";
// A VALUE import of the pure half of the previous-exit record, for the same
// reason: `host-previous-exit-kinds` imports nothing from Node.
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
 * Mirror of `traycer-host`'s host-local `HostUpdateProgress` (itself a
 * mirror of `@traycerai/common/types/host` in the internal monorepo - this
 * open-source package cannot depend on it). Set only while a `traycer host
 * update` is actually in flight on this box (Architecture §13, T16);
 * `null` the rest of the time.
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
 * Typed breakdown of {@link hostStatusV12}'s `busySessionCount` total. Counts
 * are non-negative; a missing breakdown is `null` (unknown), never a
 * fabricated zero object.
 *
 * FROZEN. This is the exact shape every released line put on the wire:
 * `host.status` @1.2-@1.5 (top level and the nested `updateOperation` attempt
 * arm), `host.restart` @1.2, and the unnegotiated `hostRuntimeStatus`
 * awareness field. Awareness in particular can never take a wider shape: its
 * entries from old and new hosts share one room with no negotiation, so it
 * keeps this one for good. A count added here would widen all of those at
 * once; it goes on {@link hostBusyBreakdownV2Schema} (or a V3) behind a new
 * minor instead.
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
 * The name clients already import, kept bound to the frozen V1 shape so a
 * consumer that has not opted into `host.status` @1.6 / `host.restart` @1.3
 * keeps compiling against exactly what it reads. A V2 value is assignable to
 * it (the two extra keys are simply not seen); reading the counts means
 * naming {@link HostBusyBreakdownV2}.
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
 * They are NOT part of `busySessionCount` and do not change its units: that
 * total stays the sum of the three V1 fields (the work that blocks a
 * cooperative stop). A shell or wake whose owning chat is active already
 * makes the host busy through `workingAgents`, so adding them to the total
 * would count one piece of work twice.
 *
 * `null` means the host did not report that count - an older host (the
 * upgrade paths write it) or one that cannot read the source. It is never
 * `0`: a real zero is an affirmative "nothing of this kind is running", and a
 * quit prompt that lists what a stop would end depends on the difference.
 */
export const hostBusyBreakdownV2Schema = lazySchema(() =>
  hostBusyBreakdownV1Schema.extend({
    shells: z.number().int().nonnegative().nullable(),
    scheduledWakes: z.number().int().nonnegative().nullable(),
  }),
);
export type HostBusyBreakdownV2 = z.infer<typeof hostBusyBreakdownV2Schema>;

/**
 * Lifts a V1 breakdown to V2 for an upgrade path: the three counts are kept
 * and the two new ones are `null`, because an older host said nothing about
 * them. The shared helper keeps every upgrade that crosses this boundary
 * (`host.status` 1.5→1.6 at two depths, `host.restart` 1.2→1.3) from
 * fabricating a zero.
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
 * v1.1 folds in the T16 busy/drain signal (`host.drainStatus`, since removed
 * - see the RPC backward-compat decision log) as additive `host.status`
 * fields instead of a standalone method name, so the wire method-set stays
 * identical to `host-v1.0.0`. Backs the "My Hosts" busy badge and the
 * client-side update drain-gate copy.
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
       * Open sessions blocking an update drain. `null` means the host did not
       * report a count — NOT that it reported zero. The two are different claims
       * and the drain UI depends on the difference: it names the count in
       * "Apply now — ends N sessions" and then ends that many.
       */
      busySessionCount: z.number().int().nonnegative().nullable(),
      updateProgress: hostStatusUpdateProgressSchema.nullable(),
    }),
  ),
});

/**
 * v1.2 adds a typed `busyBreakdown` beside the existing total.
 *
 * `busySessionCount` is now the breakdown total (`workingAgents` +
 * `activeTerminalAgents` + `busyTerminals`) when the host reports both; old
 * clients keep rendering the single number. `busyBreakdown: null` means the
 * host did not say how the total splits — NOT that every component is zero.
 * The v1.1→v1.2 upgrade therefore writes `null`, following the v1.0→v1.1
 * `busySessionCount: null` precedent: manufacturing `{ workingAgents: 0, ... }`
 * would put an affirmative idle-by-kind claim in an old host's mouth.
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
// `updateProgress` above is a two-state coarse marker: it can say "updating"
// and "failed" and nothing else. The durable attempt record (tech plan §1.3)
// knows which phase, against which target, whether the work is parked and on
// what continuation, and whether a segment that should be executing has no
// live holder. v1.3 puts that on the wire additively, and `updateProgress`
// keeps its exact released meaning for every peer below this minor.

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

// The wire vocabulary IS the record vocabulary - asserted, not assumed. A
// phase added to the durable record without being added here would otherwise
// project as a silently dropped arm at the exact moment an update was in that
// phase. Mutual `extends` because one-directional assignability would accept a
// wire enum that had quietly grown an arm the record cannot produce.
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
 * The host's read-side conclusion about the attempt, joining the record with
 * evidence about the attempt lock's holder.
 *
 * A client CANNOT derive this: `update-attempt.lock` is a host-local file, and
 * the whole point of §1.5 is that `interrupted` requires POSITIVE proof that
 * no holder exists. `indeterminate` is a first-class answer here for exactly
 * that reason - a probe that could not run establishes nothing, and must not
 * be rendered as either a running update or an abandoned one.
 */
export const hostUpdateOperationLivenessSchema = lazySchema(() =>
  z.enum(["active", "parked", "terminal", "interrupted", "indeterminate"]),
);
export type HostUpdateOperationLiveness = z.infer<
  typeof hostUpdateOperationLivenessSchema
>;

/**
 * Total over what a host can establish about the durable attempt. Three
 * distinct "nothing to show" answers, because they are three different facts:
 *
 * - `none` - the record was read cleanly and there is no attempt.
 * - `unavailable` - the record is corrupt, unreadable, or a version this host
 *   cannot act on. Fail-closed EVIDENCE, deliberately not flattened into
 *   `none`: repair is a separate, deliberate action and the plan requires this
 *   stay visible in Diagnostics rather than reading as a quiet host.
 * - `attempt` - the projection.
 *
 * A fourth "nothing to show" lives one level up, as `updateOperation: null`,
 * and means the PEER did not say - see the field's own comment.
 *
 * FROZEN at the V1 busy breakdown: this is the union `host.status` @1.3-@1.5
 * put on the wire. `host.status` @1.6 carries
 * {@link hostStatusUpdateOperationV2Schema}, which differs only in the attempt
 * arm's `busyBreakdown`. The arms are declared once below so the two unions
 * cannot drift anywhere else.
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
    // `attemptId + generation + sequence` is the ordering key, in full. No
    // timestamp is carried: two peers with skewed clocks must not be able to
    // disagree about which observation is newer, and a client that could order
    // by `updatedAt` is a client that will.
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
    // The live busy facts as of the SAME read that produced the phase above.
    // Duplicated from the top level deliberately: a drain affordance that
    // names a session count beside a phase must not be able to pair a count
    // from one instant with a phase from another. Same `null` semantics as
    // the top-level fields - "did not report", never "reported zero".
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
 * {@link hostStatusUpdateOperationSchema} with the attempt arm's
 * `busyBreakdown` at V2, carried by `host.status` @1.6. The nested breakdown
 * moves with the top-level one because the attempt arm duplicates the busy
 * facts on purpose (see its comment): a phase paired with a breakdown must
 * name the same kinds of work the top level does.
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
 * §9.1: "Desktop must verify host transaction capability before local
 * apply/activation" — but read the sentence it lives in. That list is prefixed
 * "**Before new execution is enabled for a cohort**", and the same section
 * continues: "an incapable or unverifiable combination **continues the legacy
 * path only while the new authority is disabled**". §9.2 stages it the same
 * way: the compatibility release ships capability REPORTING "without changing
 * execution".
 *
 * So the obligation attaches to operations that run under the NEW attempt
 * authority. It is not a gate on today's legacy apply/activation, and wiring it
 * there would invert the plan: every pre-1.3 host — which today is the entire
 * deployed fleet — reports `null` here, so a `null`-refuses gate on the current
 * path would refuse to update precisely the hosts §9.1 says must continue on
 * the legacy path.
 *
 * The gate therefore arms with the cohort, at
 * `desktop/.../update-executor-cohort.ts`, which is statically
 * `{kind:"shadow", reason:"disabled"}` today. Until that flips, `null` here is
 * consumed as evidence (it is carried on `FleetUpdateWireObservation`) and
 * gates nothing — which is the correct behaviour for this stage, not a missing
 * consumer.
 *
 * An earlier revision of this comment said only "Consumers MUST fail closed on
 * `null`" with no scope, and a reviewer reasonably read it as a promise about
 * the current apply path. The scope is the whole content of the rule, so it is
 * stated here rather than left to the plan reference.
 *
 * Nullable rather than a fabricated `{ authority: "legacy" }` in the v1.2→v1.3
 * upgrade: an old peer said nothing, and "said nothing" is not the same claim
 * as "told us it runs the legacy authority", even when both lead a correct
 * consumer to the same refusal.
 *
 * It doubles as the one derivable test for "does this peer speak the attempt
 * protocol at all", which is what keeps `updateOperation: null` from
 * conflating an old peer with a new quiet one: a v1.3 host always populates
 * this, so `updateTransaction !== null` plus `updateOperation: null` cannot
 * happen, and `updateTransaction === null` means the peer is pre-1.3.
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
       * `null` means the PEER did not report - it is pre-1.3 and the v1.2→v1.3
       * upgrade wrote this. It does NOT mean "no update is running": a peer that
       * said nothing here may still be reporting one through `updateProgress`,
       * which is why that field remains the fallback rather than a legacy
       * duplicate.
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
      // Pending is boot before the first complete walk; failed means a root or
      // store could not be read. Complete + null maximum is an affirmative
      // empty-directory claim, unlike storeFormats:null from an older peer.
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

// A v1.0 peer never reports busy/update-progress state through this RPC.
//
// `busySessionCount` upgrades to `null`, NOT to `0`. This used to fabricate a
// zero, with a comment observing that no caller distinguished the default from
// a genuinely idle host. That stopped being true: the drain affordance now
// treats an absent count as "no live source" and withholds the destructive
// "Apply now — ends N sessions" force, while a real `0` is an affirmative
// statement that nothing is blocking. Manufacturing the zero here would put
// that affirmative claim in an old host's mouth — the client would believe the
// host had said "no sessions" when it said nothing at all, one negotiation
// layer below where anyone would think to look.
//
// `busy: false` stays a fabricated default: it drives a badge, not a
// destructive action, and there is no affordance whose safety turns on telling
// "not busy" apart from "did not say".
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

// A v1.1 peer reports a total and never a typed split. `busyBreakdown`
// upgrades to `null`, NOT to a zero object: a real `{ workingAgents: 0,
// activeTerminalAgents: 0, busyTerminals: 0 }` is an affirmative "idle by
// every kind", while `null` is "did not say". The drain UI that starts to
// name kinds depends on that difference the same way the count UI depends
// on `busySessionCount: null` vs `0`.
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

// A v1.2 peer knows nothing about the durable attempt record. BOTH new fields
// upgrade to `null`, and neither is fabricated:
//
// - `updateOperation: null` is "did not report", which is the truth. The
//   tempting alternative - `{ kind: "none" }` - is an affirmative "I read the
//   record and there is no attempt", said about a host that never read
//   anything. A client would then stop consulting `updateProgress`, which is
//   the ONLY update signal such a host actually emits, and an update in flight
//   would render as no update at all.
// - `updateTransaction: null` for the same reason, one level sharper: this
//   field is what a consumer fails closed on before a local apply/activation,
//   and manufacturing a capability statement for a peer that made none is how
//   a fail-closed gate quietly becomes a fail-open one. `null` is already
//   defined as "refuse", so nothing is lost by being honest here.
//
// This is the same rule `busySessionCount` and `busyBreakdown` follow above.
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
  // Like updateTransaction, null means the PEER did not say, never that its
  // directory is empty or that its installed build can read our format.
  upgradeResponse: (response) => ({ ...response, storeFormats: null }),
});

/**
 * The INSTALLED side of the store-format floor, as the CLI will judge it.
 *
 * `storeFormats.chatDb.current` above is what this build writes. It is not
 * what the CLI's floor sees when it lands a registry artifact over this
 * install: the CLI reads `install.json` and the runtime `version.json` beside
 * the installed executable, and decides from BOTH records' provenance
 * (`StoreFloorTargetIdentity` in the CLI) whether the move takes the
 * version shortcut at all. A desktop provisions from its bundled archive, so
 * its record is `local-file` under the CLI's own version, and its first
 * registry upgrade EVALUATES - cleared from formats when the installed side
 * can be placed (the sidecar, or the fixed table on the recorded version),
 * walked otherwise. A client that judged only from `current` would call such
 * an upgrade unrestricted and then meet the CLI's refusal. These three fields
 * are the operands the client needs to agree with the CLI up front.
 *
 * `source` and `version` are `install.json`'s, verbatim. `declaredFormats` is
 * what the sidecar beside the installed executable says, or `null` for every
 * way of not getting one (absent, malformed, unreadable) - the same collapse
 * the CLI's `readInstalledFloorOperands` performs, so both ends resolve the
 * installed side through `resolveHostStoreFormats(version, declaredFormats)`.
 * The one difference: for a local install with no declaration the CLI passes
 * the record's runtime version, which this report does not carry.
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
  // A pre-1.5 peer did not report its install record. Manufacturing
  // `registry` here would be the same fabrication `storeFormats: null`
  // exists to avoid; `null` lands the client on the path it took before.
  upgradeResponse: (response) => ({ ...response, install: null }),
});

/**
 * v1.6 moves the busy breakdown to {@link hostBusyBreakdownV2Schema} (V1 plus
 * `shells` and `scheduledWakes`), both at the top level and inside the
 * `updateOperation` attempt arm, which duplicates the busy facts of the same
 * read. Every other field is v1.5's, unchanged.
 *
 * A caller on 1.5 or older is served by the host re-parsing this response
 * through that minor's schema; zod strips the two extra keys at both depths,
 * so an older caller receives exactly the bytes it did before 1.6 existed.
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

// A pre-1.6 peer never counted shells or scheduled wakes. Both upgrade to
// `null` - "did not report" - at the top level and inside the attempt arm,
// never to `0`: a quit prompt that says "no shells are running" about a host
// that was never asked would put an affirmative idle claim in its mouth, the
// same fabrication `busySessionCount: null` and `busyBreakdown: null` refuse
// above. A breakdown that was already `null` stays `null`.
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
 * v1.7 adds `processMemory`. `null` means the host did not report: a peer
 * below this minor, or a reading that could not be taken. Every other field
 * is v1.6's, unchanged.
 *
 * A caller on 1.6 or older is served by the host re-parsing this response
 * through that minor's schema; zod strips the key, so an older caller receives
 * exactly the bytes it did before 1.7 existed.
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

// A pre-1.7 peer never reported its memory. `null` - "did not report" -
// never a zeroed reading: a heap of 0 bytes is a claim about a host that was
// never asked, the same fabrication `busyBreakdown: null` refuses above.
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
 * v1.8 adds `crossHostMessaging`. `null` means the host did not report: a
 * peer below this minor. Every other field is v1.7's, unchanged.
 *
 * A caller on 1.7 or older is served by the host re-parsing this response
 * through that minor's schema; zod strips the key, so an older caller receives
 * exactly the bytes it did before 1.8 existed.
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

// A pre-1.8 peer never reported its cross-host messages. `null` - "did not
// report" - never `ok`: saying messages flow on a host that was never asked is
// the fabrication `processMemory: null` refuses above.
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
 * v1.9 adds `sessions`. `null` means the host did not report: a peer below
 * this minor, which a reader shows as unknown, never as nothing running.
 * Every other field is v1.8's, unchanged.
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

// A pre-1.9 peer never listed its sessions: `null`, never two empty lists.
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
 * v1.10 adds `updatesExternallyManaged`: whether whatever deployed this host
 * owns its version, so `host.update.install`, the auto-update reconciler and
 * the service verbs all refuse (`TRAYCER_HOST_UPDATES=external`: a source-tree
 * host under its own supervisor, a sandbox or automation pod updated by its
 * image). A client reads it BEFORE offering a version list, instead of
 * learning it from the first refused install. `null` means the host did not
 * report: a peer below this minor, which keeps the discover-on-attempt path.
 * Every other field is v1.9's, unchanged.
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

// A pre-1.10 peer never said who owns its updates: `null`, never `false` -
// "updatable from here" about a host that was never asked is the fabrication
// every upgrade above refuses.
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
 * v1.11 adds `previousExit`. `null` means nothing is known: a peer below this
 * minor, a supervisor that wrote no record, or a record this host could not
 * read. Every other field is v1.10's, unchanged.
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

// A pre-1.11 peer never said how its predecessor ended: `null`, never a clean
// exit - "the last host exited cleanly" about a host that was never asked is
// the fabrication every upgrade above refuses.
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
 * `host.status@1.12` adds `recordsHub`: whether this host reads and writes
 * records (artifact index, files, canvas, comments) through the records
 * service. An app switches its own reads and writes on it, per host.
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

// A pre-1.12 host has no records service: it is `false`, not unknown.
export const hostStatusUpgradeV111ToV112 = defineUpgradePath<
  typeof hostStatusV111,
  typeof hostStatusV112
>({
  from: hostStatusV111.schemaVersion,
  to: hostStatusV112.schemaVersion,
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => ({ ...response, recordsHub: false }),
});
