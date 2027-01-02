import {
  sandboxBookingSchema,
  sandboxMacCostSchema,
  type SandboxMacCost,
  sandboxBookingUsageSchema,
  sandboxTermOfferSchema,
  type SandboxBooking,
  type SandboxTermOffer,
} from "@traycer/protocol/host/sandbox-booking";
import { z } from "zod";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";
import {
  accountContextSchema,
  type AccountContext,
} from "@traycer/protocol/common/schemas";
import {
  HOST_SANDBOX_STATES,
  hostUpdatePolicySchema,
  type HostSandboxState,
  type HostUpdatePolicy,
} from "@traycer/protocol/host/host-status";
import {
  sandboxHandoffOfferSchema,
  type SandboxHandoffOffer,
} from "@traycer/protocol/host/sandbox-handoff";

/**
 * Client-side mirror of traycer-server's sandbox control plane
 * (`/api/sandboxes`), the routes a client calls with the user bearer to list,
 * price, create, destroy and wake on-demand sandbox hosts.
 *
 * ⚠️ CROSS-REPO MIRROR of `traycer-server/src/routes/api/sandboxes/index.ts`
 * and `services/sandboxes/{sandbox-view,catalogue}.ts`. The OSS clients cannot
 * import the server's types, so the wire shape is mirrored here, where the
 * host's agent tools can read it too.
 *
 * Unlike `host-status.ts`, these objects are NOT `.strict()`. That file guards
 * a response every RELEASED client parses, where a silently stripped field is
 * a mis-render; these routes are new, read only by builds that know them, and
 * a tolerant reader lets the server add a field (a cost figure, a secrets
 * summary) without a lockstep client release. The closed vocabularies (state,
 * OS) still fail a parse on a value this build does not know.
 *
 * Money is in millicredits (`Mc`), the credit service's unit.
 */

// Stored and live tool cards and setup failure notifications reach peers
// independently of the HTTP reader's capabilities. Keep their enum frozen.
export const sandboxLegacyOsSchema = lazySchema(() =>
  z.enum(["linux", "windows"]),
);

export const SANDBOX_MACOS_HEADER = "x-traycer-sandbox-macos";
export const SANDBOX_MACOS_HEADER_VALUE = "1";
export const sandboxOsSchema = lazySchema(() =>
  z.enum(["linux", "windows", "macos"]),
);
export type SandboxOs = z.infer<typeof sandboxOsSchema>;

/** `agent` is a sandbox host; `automation` is the per-user Automations pod. */
export type SandboxKind = "agent" | "automation";

export const sandboxKindSchema = lazySchema(() =>
  z.enum(["agent", "automation"]),
);

/**
 * Price per hour of one sandbox in each billed state, in millicredits: a
 * created sandbox's `priceMcPerHour`, and a catalogue region's "from" price.
 */
export interface SandboxHourlyPrice {
  readonly awakeMc: number;
  readonly suspendedMc: number;
  readonly stoppedMc: number;
  /**
   * For a shape that grows by itself: the awake price at its starting size
   * and the most it can cost fully grown. A range is rendered from this,
   * never from `awakeMc`, which is the current rate on a running sandbox.
   * Absent for a fixed shape and from older servers.
   */
  readonly offer?: SandboxPriceOffer;
}

/** Awake prices, in millicredits an hour, of a shape that grows by itself. */
export interface SandboxPriceOffer {
  readonly startAwakeMc: number;
  readonly ceilingAwakeMc: number;
}

/** The most a shape that grows by itself can grow to. */
export interface SandboxGrowth {
  readonly cpus: number;
  readonly memoryMb: number;
}

export const sandboxPriceOfferSchema: z.ZodType<SandboxPriceOffer> = lazySchema(
  () =>
    z.object({
      startAwakeMc: z.number().nonnegative(),
      ceilingAwakeMc: z.number().nonnegative(),
    }),
);

export const sandboxGrowthSchema: z.ZodType<SandboxGrowth> = lazySchema(() =>
  z.object({
    cpus: z.number().positive(),
    memoryMb: z.number().int().positive(),
  }),
);

export const sandboxHourlyPriceSchema: z.ZodType<SandboxHourlyPrice> =
  lazySchema(() =>
    z.object({
      awakeMc: z.number().nonnegative(),
      suspendedMc: z.number().nonnegative(),
      stoppedMc: z.number().nonnegative(),
      // An unreadable offer must not fail the price, and with it the row.
      offer: sandboxPriceOfferSchema.optional().catch(undefined),
    }),
  );

/**
 * The phases a sandbox host reports in its heartbeat while it wakes, in the
 * order it passes through them. `proxy-reachable` and `ready` both mean the
 * egress canary answered: brokered traffic flows. `proxy-reachable` is the
 * heartbeat the control plane activates the wake on, and the host moves to
 * `ready` on that heartbeat's answer.
 *
 * The wire value is a string, not this list: a degraded host reports
 * `degraded(<hop>)` with the failed hop named, and a phase newer than this
 * build must not fail the sandbox list. Read it with
 * {@link parseSandboxHeartbeatPhase}.
 */
export const SANDBOX_HEARTBEAT_PHASES = [
  "enrolling",
  "proving",
  "attaching",
  "proxy-reachable",
  "ready",
] as const;

export type SandboxHeartbeatPhaseName =
  (typeof SANDBOX_HEARTBEAT_PHASES)[number];

export type SandboxHeartbeatPhase =
  | { readonly kind: SandboxHeartbeatPhaseName }
  | { readonly kind: "degraded"; readonly hop: string }
  /** A phase this build does not know; shown as nothing, never as ready. */
  | { readonly kind: "unknown"; readonly raw: string };

const DEGRADED_PHASE_PATTERN = /^degraded\((.*)\)$/;

export function parseSandboxHeartbeatPhase(
  phase: string,
): SandboxHeartbeatPhase {
  const named = SANDBOX_HEARTBEAT_PHASES.find((name) => name === phase);
  if (named !== undefined) return { kind: named };
  const degraded = DEGRADED_PHASE_PATTERN.exec(phase);
  if (degraded !== null) return { kind: "degraded", hop: degraded[1] ?? "" };
  return { kind: "unknown", raw: phase };
}

/**
 * Where one brokered route of a sandbox stands, as its host last reported it:
 *
 *  - `pending`: the route's endpoint is bound and nothing has used it yet.
 *  - `ready`: a first connection went through to its worker.
 *  - `unavailable`: the route cannot serve; `code` says why
 *    (`endpoint_unavailable`, `leaf_unavailable`, `connector_offline`, ...).
 */
export type SandboxRouteState = "pending" | "ready" | "unavailable";

export const sandboxRouteStateSchema = lazySchema(() =>
  z.enum(["pending", "ready", "unavailable"]),
);

export interface SandboxRouteReadiness {
  /** The route id; joins the sandbox's grants summary and its egress events. */
  readonly route: string;
  readonly state: SandboxRouteState;
  /** The refusal code on an `unavailable` route, else `null`. */
  readonly code: string | null;
}

export const sandboxRouteReadinessSchema: z.ZodType<SandboxRouteReadiness> =
  lazySchema(() =>
    z.object({
      route: z.string().min(1),
      state: sandboxRouteStateSchema,
      code: z.string().nullable().default(null),
    }),
  );

/**
 * One sandbox as `GET /api/sandboxes`, `GET /api/sandboxes/:id` and the
 * create and destroy answers carry it (the server's `SandboxView`). The list
 * excludes destroyed rows.
 */
/** A create waiting for quota; an absent field preserves older servers' behavior. */
export interface SandboxRateLimit {
  readonly limited: true;
  readonly retryAfterAt: number | null;
}

export interface SandboxSummary {
  /** Present only while a Mac is attached to its payer's booking. */
  readonly booking?: SandboxBooking;
  readonly macCost?: SandboxMacCost;
  /**
   * At rest, a compatible client may opt in on Start or Resume. While
   * starting or resuming, only the opted-in operation carries this flag.
   */
  readonly capacityWaitSupported?: true;
  /** The active Start or Resume, retained on the row it lands. */
  readonly wakeOperationId?: string;
  /** Present only while this operation is queued and can still be cancelled. */
  readonly capacityWait?: {
    readonly operationId: string;
    /** Database time when the wait began, in epoch milliseconds. */
    readonly since: number;
  };
  /** Start/resume budget outside a confirmed wait. Absent from older servers. */
  readonly wakeBudgetMs?: number;
  /** The sandbox id: the path segment of every `/api/sandboxes/:id` verb. */
  readonly id: string;
  /** The host id the sandbox enrolled under; joins the host list row. */
  readonly hostId: string;
  readonly kind: SandboxKind;
  /** Provider slug; read as text, never branched on. */
  readonly provider: string;
  readonly region: string;
  readonly os: SandboxOs;
  /** For a shape that grows by itself, its starting size. */
  readonly cpus: number;
  readonly memoryMb: number;
  readonly diskMb: number;
  /** What a shape that grows by itself grows to; absent for a fixed shape. */
  readonly grows?: SandboxGrowth;
  readonly displayName: string;
  readonly state: HostSandboxState;
  /**
   * Whether an Automations pod is moving to the newest image: the Sandboxes
   * views say `Updating` in place of `state`'s word
   * (`sandboxRowStateWord`). Words only; what a verb may do still follows
   * `state`. `false` from a server before the field.
   */
  readonly updating: boolean;
  readonly frozen: boolean;
  /** Vendor or lifecycle failure, including a cancelled wake at rest, else `null`. */
  readonly failureCode: string | null;
  readonly rateLimit?: SandboxRateLimit;
  /** `null` = the default idle period (10 minutes). */
  readonly idleMinutes: number | null;
  /** Created by an agent for one task; a picker lists it after other hosts. */
  readonly burst: boolean;
  readonly createdByHostId: string | null;
  readonly createdByAgentId: string | null;
  /** Epoch milliseconds. */
  readonly createdAt: number;
  readonly lastTransitionAt: number;
  readonly diskWritesUncertain?: boolean;
  /** Only a member who may dismiss the visible warning gets its Stop ID. */
  readonly diskWarningStopId?: string;
  readonly lastActivityAt: number | null;
  readonly destroyedAt: number | null;
  /**
   * When the row was frozen for lack of credits (epoch milliseconds); `null`
   * whenever `frozen` is false. A frozen row is destroyed
   * {@link SANDBOX_FROZEN_RETENTION_DAYS} days after it.
   */
  readonly frozenAt: number | null;
  /**
   * The guest's configuration step as its host last reported it in the
   * heartbeat; `null` before any report.
   */
  readonly guestConfigured: boolean | null;
  /** Why it failed, as the guest reported it, when `guestConfigured` is false. */
  readonly guestConfigFailureReason: string | null;
  /**
   * The free disk space in MiB while under 10% of the disk is free, as its
   * host last reported it; `null` while there is room, absent from a server
   * before the field.
   */
  readonly lowDiskFreeMb?: number | null;
  /**
   * The wake phase its host last reported in the heartbeat (see
   * {@link SANDBOX_HEARTBEAT_PHASES}); `null` before any report and from a
   * server that predates the secrets broker.
   *
   * It rides this tolerant row and NOT the host registry row: that row is
   * `.strict()` on `GET /api/v3/hosts` and on `host.hostInventory.subscribe`,
   * so a key added there fails the whole host list of every build that
   * already asks for sandbox rows.
   */
  readonly phase: string | null;
  /**
   * Each brokered route's readiness, as its host last reported it; `null`
   * before any report and from a server that predates the secrets broker.
   */
  readonly routes: readonly SandboxRouteReadiness[] | null;
  /** `null` when this server has no price configured for the provider. */
  readonly priceMcPerHour: SandboxHourlyPrice | null;
  /**
   * The environment the sandbox belongs to; `null` from a server that
   * predates environments. An absent id does not establish Personal
   * membership; the sandbox's environment is unknown.
   */
  readonly environmentId: string | null;
  /**
   * The member who created a team agent sandbox (an agent's create names the
   * member it ran for); `null` on personal sandboxes, pods, and from a server
   * that predates the field.
   */
  readonly createdBy: SandboxMember | null;
  /**
   * The member paying for the current wake and its resting storage on a team
   * sandbox; `null` before any wake and from a server before it. A person's
   * own sandbox has no such member: {@link SandboxSummary.payerTeamId} says
   * who pays for it.
   */
  readonly wakePayer: SandboxMember | null;
  /**
   * The team that pays for a person's own sandbox now, which its owner can
   * change after the create. `null` when the owner pays, and on a team's
   * sandbox, which its team pays for; absent from a server before the field.
   */
  readonly payerTeamId?: string | null;
  /**
   * The member who kept a sandbox an agent created, turning it into one that
   * waits for its owner (`burst` false); `null` on a row nobody kept and from
   * a server before keep (and, before the staging.145 fixes, on a personal
   * row).
   */
  readonly keptBy: SandboxMember | null;
  /**
   * When the row last came to rest (suspended or stopped), epoch
   * milliseconds: the start of the resting-destroy clock. Cleared on wake,
   * kept through a failed wake, restarted by a thaw and by a changed resting
   * period. `null` while not resting and from a server before the clock.
   */
  readonly restingSince: number | null;
  /**
   * Minutes the row may rest before the control plane destroys it; `null`
   * means never, and is also what a server before the clock sends.
   */
  readonly destroyAfterRestingMinutes: number | null;
  /**
   * When the resting clock destroys the row (epoch milliseconds), as the
   * server computes it from `restingSince` and the period; `null` while not
   * resting, on a row that rests forever, and from a server before the clock.
   */
  readonly destroyAt: number | null;
  /**
   * The task an agent created the sandbox for; `null` on a row created from
   * the GUI and from a server before the field.
   */
  readonly createdByTaskId: string | null;
  /**
   * The name of the agent that created the sandbox (its chat's title), only
   * for a viewer who may read that chat; `null` otherwise, on a row no agent
   * created, and from a server before the field.
   */
  readonly createdByAgentName: string | null;
  /**
   * The title of `createdByTaskId`, only for a viewer who may open that task;
   * `null` otherwise and from a server before the field.
   */
  readonly createdByTaskTitle: string | null;
  /** When `keptBy` kept the row (epoch milliseconds); `null` when nobody did. */
  readonly keptAt: number | null;
  /**
   * The operation the row's state comes from: the latest one, landed or
   * still moving. `null` on a row no operation has moved yet and from a
   * server before the field.
   */
  readonly operation: SandboxOperation | null;
  /**
   * The label of `region` (`United States (West)`), the same one the
   * catalogue gives it; `null` from a server before the field.
   */
  readonly regionLabel: string | null;
  /**
   * When this sandbox stops running, because the control plane no longer
   * runs sandboxes of its kind after that date; `null` on every ordinary row
   * and from a server before the field.
   *
   * On an UNFROZEN row this comes with no resting deadline (`destroyAt` is
   * `null`), because the control plane does not end a withdrawn row for
   * resting while this date stands. A FROZEN row is the exception: it keeps
   * its own day-30 `destroyAt`, which is decided ahead of the withdrawal, so
   * a frozen withdrawn row carries BOTH fields. A surface that names one
   * deadline must prefer `destroyAt` wherever it is set — that is the day the
   * control plane acts on — and read this date only when it is `null`.
   *
   * What it marks is an **announced calendar day in UTC**. The instant
   * inside that day carries no meaning — nothing compares this value to the
   * clock, and the drain it announces is operational — so render its UTC day
   * and no clock time. Reading it in the reader's own zone names the day
   * before for every reader west of UTC, and names two different days to two
   * readers of one announcement; a clock time would promise a cutoff that
   * nothing enforces.
   */
  readonly withdrawalEndsAt: number | null;
  /** When the suspended session is lost; absent on older servers. */
  readonly suspendedSessionEndsAt?: number | null;
  /**
   * The row's Give and Return offer (see {@link SandboxHandoffOffer}); absent
   * from a server before handoffs, and when the server sends none, the row
   * offers neither.
   */
  readonly handoff?: SandboxHandoffOffer;
  /**
   * `true` when a setup build owns this sandbox and the server removes it when
   * the build ends; `false` when the server reports it is not one; absent when
   * the server or host is too old to say.
   */
  readonly setupBuild?: boolean;
}

/**
 * Why a transition happened, as the control plane records it. Read as text:
 * a server may add a cause, which a reader shows generically.
 *
 *  - `verb`: a member's create, suspend, stop or destroy;
 *  - `wake`: a member's resume or start (or the wake a send or Open terminal
 *    made);
 *  - `idle`: the idle period passed; `burst-idle`: an agent sandbox's idle
 *    period passed and it destroyed itself;
 *  - `resting`: the resting period passed and the row was destroyed;
 *  - `freeze` / `thaw`: out of credits, and credits added;
 *  - `failure`: a step failed and the row was rolled back (a failed wake
 *    lands `stopped`);
 *  - `day-30`: a frozen row's 30 days ran out;
 *  - `reconcile`, `release`, `erasure`: the control plane's own repairs, an
 *    Automations release, an account's erasure.
 */
export type SandboxTransitionCause = string;

/**
 * The gesture a member's verb came from, when it was not the verb's own menu
 * item: `open-terminal`, `send` (a message to a task on it) or `open-files`.
 * A value this build does not know reads as `null`.
 */
export const SANDBOX_VERB_GESTURES = [
  "open-terminal",
  "send",
  "open-files",
] as const;

export type SandboxVerbGesture = (typeof SANDBOX_VERB_GESTURES)[number];

export const sandboxVerbGestureSchema = lazySchema(() =>
  z.enum(SANDBOX_VERB_GESTURES),
);

/**
 * The failure code of a sandbox whose image failed verification. A refused
 * Start or Resume records it behind its verb: `start:` or `resume:`.
 */
export const SANDBOX_IMAGE_VERIFICATION_FAILURE_CODE =
  "firecracker-node-template-mismatch";

/** Whether a failure code is {@link SANDBOX_IMAGE_VERIFICATION_FAILURE_CODE}, bare or behind a verb. */
export function isSandboxImageVerificationFailure(
  failureCode: string | null | undefined,
): boolean {
  return (
    failureCode === SANDBOX_IMAGE_VERIFICATION_FAILURE_CODE ||
    failureCode === `start:${SANDBOX_IMAGE_VERIFICATION_FAILURE_CODE}` ||
    failureCode === `resume:${SANDBOX_IMAGE_VERIFICATION_FAILURE_CODE}`
  );
}

/**
 * Support references by failure class: what a person reads and quotes for a
 * failure, in place of the provider's raw code.
 */
const SANDBOX_SUPPORT_REFERENCES: ReadonlyMap<string, string> = new Map([
  [SANDBOX_IMAGE_VERIFICATION_FAILURE_CODE, "SBX-0512"],
  ["credit-gate", "SBX-0402"],
  ["provider-unavailable", "SBX-0410"],
  ["provider-pending", "SBX-0411"],
  ["create", "SBX-0412"],
  ["provider-error", "SBX-0413"],
  ["boot-timeout", "SBX-0414"],
  ["boot-token-mint", "SBX-0415"],
  ["boot-token-delivery", "SBX-0416"],
  ["grant_set_failed", "SBX-0417"],
  ["environment_placement_failed", "SBX-0418"],
  ["chat-store-newer", "SBX-0430"],
  ["resume", "SBX-0507"],
  ["start", "SBX-0508"],
  ["wake-prepare", "SBX-0509"],
  ["wake-complete", "SBX-0510"],
  ["wake-timeout", "SBX-0511"],
  ["envelope-delivery", "SBX-0520"],
  ["suspend", "SBX-0601"],
  ["stop", "SBX-0701"],
  ["destroy", "SBX-0801"],
]);

/**
 * A failure code's support reference (`create:kube-create-service-account`
 * is `SBX-0412`), keyed on its class: the part before the first `:` when
 * that part is a listed stage, otherwise the whole code. `null` for a code
 * of no listed class, and for no code. The raw code stays in diagnostics.
 */
export function sandboxSupportReference(
  failureCode: string | null,
): string | null {
  if (failureCode === null) return null;
  if (isSandboxImageVerificationFailure(failureCode)) {
    return (
      SANDBOX_SUPPORT_REFERENCES.get(SANDBOX_IMAGE_VERIFICATION_FAILURE_CODE) ??
      null
    );
  }
  const colon = failureCode.indexOf(":");
  const stage = colon === -1 ? null : failureCode.slice(0, colon);
  const failureClass =
    stage !== null && SANDBOX_SUPPORT_REFERENCES.has(stage)
      ? stage
      : failureCode;
  return SANDBOX_SUPPORT_REFERENCES.get(failureClass) ?? null;
}

/**
 * One operation in a sandbox's life: a create, a wake, a suspend, a stop, a
 * destroy, or the system's own move, from the transition that left the state
 * before it to the one that landed it.
 */
export interface SandboxOperation {
  /** When it started (epoch milliseconds). */
  readonly at: number;
  /** The state it started from (`creating` for the create). */
  readonly fromState: HostSandboxState;
  /** Where it landed, or where it stands while still moving. */
  readonly state: HostSandboxState;
  /** What started it. */
  readonly cause: SandboxTransitionCause;
  /**
   * What landed it: `cause` again, or `failure` when it was rolled back
   * (a failed wake lands `stopped` with `failure`).
   */
  readonly outcomeCause: SandboxTransitionCause;
  /**
   * The landing's closed-vocabulary detail (a failure code, `busy` when a
   * suspend found the guest in use); `null` when there is none.
   */
  readonly outcomeDetail: string | null;
  /** A wake refused for lack of room while the files of the last stop or suspend are still being saved. */
  readonly filesStillSaving?: true;
  /**
   * The member who started it, with their name for "you" or the name; `null`
   * for a system cause (idle, resting, credits, a failure, a repair) and for
   * a member whose account was erased.
   */
  readonly actor: SandboxMember | null;
  /** The gesture the member's verb came from; `null` for the plain verb. */
  readonly gesture: SandboxVerbGesture | null;
}

export const sandboxOperationSchema: z.ZodType<SandboxOperation> = lazySchema(
  () =>
    z.object({
      at: z.number(),
      fromState: z.enum(HOST_SANDBOX_STATES),
      state: z.enum(HOST_SANDBOX_STATES),
      cause: z.string().min(1),
      outcomeCause: z.string().min(1),
      outcomeDetail: z.string().nullable(),
      filesStillSaving: z.literal(true).optional().catch(undefined),
      actor: sandboxMemberSchema.nullable(),
      gesture: sandboxVerbGestureSchema.nullable().catch(null),
    }),
);

/**
 * A team member as a team sandbox's card names them. `userId` lets the card
 * say "you"; `displayName` is `null` when the member has none to show.
 */
export interface SandboxMember {
  readonly userId: string;
  readonly displayName: string | null;
}

export const sandboxMemberSchema: z.ZodType<SandboxMember> = lazySchema(() =>
  z.object({
    userId: z.string().min(1),
    displayName: z.string().nullable(),
  }),
);

/** Days a frozen sandbox is kept before the control plane destroys it. */
export const SANDBOX_FROZEN_RETENTION_DAYS = 30;

const sandboxSummaryFields = lazySchema(() =>
  z.object({
    id: z.string().min(1),
    hostId: z.string().min(1),
    capacityWaitSupported: z.literal(true).optional().catch(undefined),
    wakeOperationId: z.uuid().optional().catch(undefined),
    capacityWait: z
      .object({
        operationId: z.uuid(),
        since: z.number().int().nonnegative(),
      })
      .optional()
      .catch(undefined),
    wakeBudgetMs: z.number().positive().optional(),
    kind: sandboxKindSchema,
    provider: z.string(),
    region: z.string(),
    os: sandboxOsSchema,
    cpus: z.number().positive(),
    memoryMb: z.number().int().positive(),
    diskMb: z.number().int().nonnegative(),
    grows: sandboxGrowthSchema.optional().catch(undefined),
    displayName: z.string(),
    state: z.enum(HOST_SANDBOX_STATES),
    // Read as `false` when absent or unreadable: a server before the field
    // still parses, and the row reads its state's word.
    updating: z.boolean().default(false).catch(false),
    frozen: z.boolean(),
    failureCode: z.string().nullable(),
    rateLimit: z
      .object({
        limited: z.literal(true),
        retryAfterAt: z.number().finite().nullable(),
      })
      .optional(),
    idleMinutes: z.number().int().positive().nullable(),
    burst: z.boolean(),
    createdByHostId: z.string().nullable(),
    createdByAgentId: z.string().nullable(),
    createdAt: z.number(),
    lastTransitionAt: z.number(),
    diskWritesUncertain: z.boolean().optional(),
    diskWarningStopId: z.string().min(1).optional(),
    lastActivityAt: z.number().nullable(),
    destroyedAt: z.number().nullable(),
    // Read as `null` when absent: a server from before these three fields
    // still parses, and the card shows nothing it cannot know.
    frozenAt: z.number().nullable().default(null),
    guestConfigured: z.boolean().nullable().default(null),
    guestConfigFailureReason: z.string().nullable().default(null),
    lowDiskFreeMb: z.number().nonnegative().nullable().optional(),
    // The same tolerance for the two secrets-broker fields. `routes` also
    // reads as `null` when it does not parse (a route state newer than this
    // build): one unreadable route must not fail the row, and with it the
    // whole sandbox list.
    phase: z.string().nullable().default(null),
    routes: z
      .array(sandboxRouteReadinessSchema)
      .nullable()
      .default(null)
      .catch(null),
    priceMcPerHour: sandboxHourlyPriceSchema.nullable(),
    environmentId: z.string().min(1).nullable().default(null),
    // Read as `null` when absent, so a server that predates them parses.
    createdBy: sandboxMemberSchema.nullable().default(null),
    wakePayer: sandboxMemberSchema.nullable().default(null),
    payerTeamId: z.string().min(1).nullable().optional(),
    keptBy: sandboxMemberSchema.nullable().default(null),
    restingSince: z.number().nullable().default(null),
    destroyAfterRestingMinutes: z
      .number()
      .int()
      .nonnegative()
      .nullable()
      .default(null),
    destroyAt: z.number().nullable().default(null),
    createdByTaskId: z.string().min(1).nullable().default(null),
    createdByAgentName: z.string().nullable().default(null),
    createdByTaskTitle: z.string().nullable().default(null),
    keptAt: z.number().nullable().default(null),
    // One unreadable operation (a state newer than this build) must not
    // fail the row, and with it the whole sandbox list.
    operation: sandboxOperationSchema.nullable().default(null).catch(null),
    regionLabel: z.string().nullable().default(null),
    withdrawalEndsAt: z.number().nullable().default(null),
    suspendedSessionEndsAt: z.number().nullable().optional(),
    // An unreadable offer (a verb newer than this build) must not fail the
    // row; the row then offers neither verb.
    handoff: sandboxHandoffOfferSchema.optional().catch(undefined),
    // An unreadable value must not fail the row, and with it the whole
    // sandbox list; the row then reads as one the server does not say.
    setupBuild: z.boolean().optional().catch(undefined),
    booking: sandboxBookingSchema.optional(),
    macCost: sandboxMacCostSchema.optional(),
  }),
);

export const sandboxSummarySchema: z.ZodType<SandboxSummary> = lazySchema(() =>
  sandboxSummaryFields.refine(
    (row) =>
      row.booking === undefined ||
      (row.os === "macos" &&
        row.provider === "daytona-mac" &&
        row.priceMcPerHour === null &&
        row.booking.sandboxId === row.id &&
        row.booking.region === row.region),
  ),
);

export interface SandboxListResponse {
  /** Bookings without a sandbox. Absent on older servers, [] when none. */
  readonly bookings?: readonly SandboxBooking[];
  readonly sandboxes: readonly SandboxSummary[];
}

export const sandboxListResponseSchema: z.ZodType<SandboxListResponse> =
  lazySchema(() =>
    z.object({
      sandboxes: z.array(sandboxSummarySchema),
      bookings: z
        .array(
          sandboxBookingSchema.refine((booking) => booking.sandboxId === null),
        )
        .optional(),
    }),
  );

/**
 * One Automations pod as `GET /api/sandboxes/automation` lists it: its row,
 * its slot, the shells its host last reported (0 once that report is stale)
 * and the shells it can still take.
 */
export interface SandboxPod {
  readonly sandbox: SandboxSummary;
  readonly ordinal: number;
  readonly liveShells: number;
  readonly headroom: number;
}

export const sandboxPodSchema: z.ZodType<SandboxPod> = lazySchema(() =>
  z.object({
    sandbox: sandboxSummarySchema,
    ordinal: z.number().int().nonnegative(),
    liveShells: z.number().int().nonnegative(),
    headroom: z.number().int().nonnegative(),
  }),
);

/**
 * `GET /api/sandboxes/automation`: the environment's Automations host.
 * `available` is false on a deployment with no Automations cluster;
 * `sandbox` is `null` until the row first exists (the first open creates
 * it). `pods` lists every live pod (a team's may hold several); `[]` from a
 * server before the pod list.
 */
export interface SandboxAutomationResponse {
  readonly available: boolean;
  readonly sandbox: SandboxSummary | null;
  readonly pods: readonly SandboxPod[];
}

export const sandboxAutomationResponseSchema: z.ZodType<SandboxAutomationResponse> =
  lazySchema(() =>
    z.object({
      available: z.boolean(),
      sandbox: sandboxSummarySchema.nullable(),
      pods: z.array(sandboxPodSchema).default([]),
    }),
  );

/**
 * `POST /api/sandboxes/automation`'s body for a named environment: a
 * team's pods are opened by environment, and `ordinal` names the pod (the
 * shell picker's choice) or is `null` for the one with headroom. The personal
 * open sends no body.
 */
export interface SandboxAutomationOpenTarget {
  readonly environmentId: string;
  readonly ordinal: number | null;
}

/**
 * `POST /api/sandboxes/automation` (`200` awake, `202` still creating or
 * starting): the row as the open left it.
 */
export interface SandboxAutomationOpenResponse {
  readonly sandbox: SandboxSummary;
}

export const sandboxAutomationOpenResponseSchema: z.ZodType<SandboxAutomationOpenResponse> =
  lazySchema(() =>
    z.object({
      sandbox: sandboxSummarySchema,
    }),
  );

/**
 * `POST /api/sandboxes/:id/{suspend,resume,stop,start}` (`200` at rest,
 * `202` still moving): the row where the operation left it, which need not be
 * the verb's own state (a suspend that joined a stop lands `stopped`).
 */
export interface SandboxLifecycleVerbResponse {
  readonly sandbox: SandboxSummary;
}

export const sandboxLifecycleVerbResponseSchema: z.ZodType<SandboxLifecycleVerbResponse> =
  lazySchema(() =>
    z.object({
      sandbox: sandboxSummarySchema,
    }),
  );

/**
 * Free-form shape bounds of one provider. The server rounds a request UP to
 * `cpuStep` / `memoryStepMb` from the minimums, then checks the memory per
 * vCPU of the ROUNDED shape against the ratio range.
 */
export interface SandboxShapeBounds {
  readonly cpuMin: number;
  readonly cpuMax: number;
  readonly cpuStep: number;
  readonly memoryPerCpuMinMb: number;
  readonly memoryPerCpuMaxMb: number;
  readonly memoryMinMb: number;
  readonly memoryMaxMb: number;
  readonly memoryStepMb: number;
  readonly diskMinMb: number;
  readonly diskMaxMb: number;
  readonly diskDefaultMb: number;
  /** Allocation step; absent on older catalogues. */
  readonly diskStepMb?: number;
}

export const sandboxShapeBoundsSchema: z.ZodType<SandboxShapeBounds> =
  lazySchema(() =>
    z.object({
      cpuMin: z.number().positive(),
      cpuMax: z.number().positive(),
      cpuStep: z.number().positive(),
      memoryPerCpuMinMb: z.number().positive(),
      memoryPerCpuMaxMb: z.number().positive(),
      memoryMinMb: z.number().int().positive(),
      memoryMaxMb: z.number().int().positive(),
      memoryStepMb: z.number().int().positive(),
      diskMinMb: z.number().int().positive(),
      diskMaxMb: z.number().int().positive(),
      diskDefaultMb: z.number().int().positive(),
      diskStepMb: z.number().int().positive().optional().catch(undefined),
    }),
  );

/**
 * One shape a provider offers, from its discrete list: a create must name one
 * of them exactly or is refused `shape_not_offered`. Exactly one is the
 * `default`, the shape a new sandbox takes unless the person picks another.
 */
export interface SandboxShapeRung {
  readonly cpus: number;
  readonly memoryMb: number;
  readonly diskMb: number;
  readonly default: boolean;
  /**
   * Set when this rung is a starting size that grows by itself, live, up to
   * these limits; its `diskMb` is then the default disk, which the shape's
   * bounds let the person change.
   */
  readonly grows?: SandboxGrowth;
}

export const sandboxShapeRungSchema: z.ZodType<SandboxShapeRung> = lazySchema(
  () =>
    z.object({
      cpus: z.number().positive(),
      memoryMb: z.number().int().positive(),
      diskMb: z.number().int().positive(),
      default: z.boolean(),
      grows: sandboxGrowthSchema.optional().catch(undefined),
    }),
);

/**
 * A region's rates per unit, in millicredits an hour, as the server bills
 * them (memory and disk in GiB, `MB / 1024`). Awake bills CPU, memory and
 * optional awake disk; suspended bills memory and disk; stopped bills disk.
 * Each total is multiplied by the margin and rounded up.
 */
export interface SandboxCataloguePricing {
  readonly vcpuHourMillicredits: number;
  readonly memoryGbHourMillicredits: number;
  readonly diskGbHourMillicredits: number;
  /** Absent or null uses the snapshot disk rate. */
  readonly suspendedMemoryGbHourMillicredits?: number | null;
  /** Absent or null bills no disk while awake. */
  readonly awakeDiskGbHourMillicredits?: number | null;
  readonly multiplier: number;
}

export const sandboxCataloguePricingSchema: z.ZodType<SandboxCataloguePricing> =
  lazySchema(() =>
    z.object({
      vcpuHourMillicredits: z.number().nonnegative(),
      memoryGbHourMillicredits: z.number().nonnegative(),
      diskGbHourMillicredits: z.number().nonnegative(),
      suspendedMemoryGbHourMillicredits: z
        .number()
        .nonnegative()
        .nullable()
        .optional()
        .catch(undefined),
      awakeDiskGbHourMillicredits: z
        .number()
        .nonnegative()
        .nullable()
        .optional()
        .catch(undefined),
      multiplier: z.number().positive(),
    }),
  );

export interface SandboxShapePrice {
  readonly cpus: number;
  readonly memoryMb: number;
  readonly diskMb: number;
  readonly priceMcPerHour: SandboxHourlyPrice;
}

const sandboxShapePriceSchema: z.ZodType<SandboxShapePrice> = lazySchema(() =>
  z.object({
    cpus: z.number().positive(),
    memoryMb: z.number().int().positive(),
    diskMb: z.number().int().positive(),
    priceMcPerHour: sandboxHourlyPriceSchema,
  }),
);

export interface SandboxCatalogueRegion {
  readonly id: string;
  readonly label: string;
  /** The price of the provider's SMALLEST shape here, for a "from" line. */
  readonly fromPriceMcPerHour: SandboxHourlyPrice;
  /**
   * The fallback per-unit rates; `null` when a server supplies none or prices
   * whole shapes instead. Exact {@link shapePrices} take precedence.
   */
  readonly pricing: SandboxCataloguePricing | null;
  /** Exact rung prices; absent from servers that publish only unit rates. */
  readonly shapePrices?: readonly SandboxShapePrice[];
}

/** Null environment selects Personal, as it does on a create. */
export interface SandboxCatalogueReadinessRequest {
  readonly environmentId: string | null;
  readonly os: SandboxOs;
  readonly cpus: number;
  readonly memoryMb: number;
  readonly diskMb: number | null;
  readonly region: string;
}

export const sandboxCatalogueReadinessRequestSchema: z.ZodType<SandboxCatalogueReadinessRequest> =
  lazySchema(() =>
    z.object({
      environmentId: z.string().min(1).nullable(),
      os: sandboxOsSchema,
      cpus: z.number().positive(),
      memoryMb: z.number().int().positive(),
      diskMb: z.number().int().positive().nullable(),
      region: z.string().min(1),
    }),
  );

export interface SandboxCatalogueReadiness {
  readonly request: {
    readonly os: SandboxOs;
    readonly shape: {
      readonly cpus: number;
      readonly memoryMb: number;
      readonly diskMb: number;
    };
    readonly generationId: string | null;
    readonly launchForm: {
      readonly kind: "template";
      readonly object: string;
      readonly digest: string;
    } | null;
    readonly region: string;
  };
  readonly result: { readonly warm: number | null };
}

const sandboxCatalogueReadinessSchema: z.ZodType<SandboxCatalogueReadiness> =
  lazySchema(() =>
    z
      .object({
        request: z.object({
          os: sandboxOsSchema,
          shape: z.object({
            cpus: z.number().positive(),
            memoryMb: z.number().positive(),
            diskMb: z.number().positive(),
          }),
          generationId: z.string().min(1).nullable(),
          launchForm: z
            .object({
              kind: z.literal("template"),
              object: z.string().min(1),
              digest: z.string().regex(/^[a-f0-9]{64}$/),
            })
            .nullable(),
          region: z.string().min(1),
        }),
        result: z.object({ warm: z.number().int().nonnegative().nullable() }),
      })
      .refine(
        ({ request }) =>
          request.generationId === null || request.launchForm === null,
        {
          message:
            "A readiness request cannot name both a generation and a launch form",
        },
      )
      .refine(
        ({ request, result }) =>
          result.warm === null ||
          request.generationId !== null ||
          request.launchForm !== null,
        { message: "A warmth count requires a generation or launch form" },
      ),
  );

export const sandboxCatalogueRegionSchema: z.ZodType<SandboxCatalogueRegion> =
  lazySchema(() =>
    z.object({
      id: z.string().min(1),
      label: z.string(),
      fromPriceMcPerHour: sandboxHourlyPriceSchema,
      pricing: sandboxCataloguePricingSchema
        .nullable()
        .default(null)
        .catch(null),
      shapePrices: z.array(sandboxShapePriceSchema).optional().catch(undefined),
    }),
  );

export interface SandboxCatalogueProvider {
  readonly provider: string;
  /** Whole attempts, derived from this provider's lifecycle budgets. */
  readonly createBudgetMs?: number;
  /** Recorded p95 create-to-registration in raw milliseconds; absent on older servers. */
  readonly coldCreateMeasuredMs?: number | null;
  readonly readiness?: SandboxCatalogueReadiness;
  readonly os: readonly SandboxOs[];
  /**
   * The bounds a create must fall inside. A server that lists
   * {@link shapes} collapses them to the default shape, so a client that
   * reads only the bounds offers exactly that one.
   */
  readonly shape: SandboxShapeBounds;
  /**
   * The shapes a create may name, exactly one of them the default; `null`
   * from a server that predates the list, which leaves the bounds.
   */
  readonly shapes: readonly SandboxShapeRung[] | null;
  /** What a suspend keeps: memory and disk, disk only, or nothing. */
  readonly suspendFidelity: string;
  readonly stoppedStorage: string;
  readonly wakeClass: string;
  readonly dockerInGuest: boolean;
  /**
   * False when this deployment's account cannot create the provider's
   * smallest shape: its plan's per-sandbox memory cap is below what a
   * sandbox needs. The form offers no shape for it and says sandboxes can't
   * be created; a create is refused `shape_not_offered` with
   * `provider-plan-too-small`. True from a server that predates the field.
   */
  readonly creatable: boolean;
  /**
   * Why {@link creatable} is false ({@link SANDBOX_NOT_CREATABLE_REASON_PLAN_MEMORY});
   * null when it is true, and from a server that predates the field.
   */
  readonly notCreatableReason: string | null;
  /** Regions with a configured price only; the FIRST is the server's default. */
  readonly regions: readonly SandboxCatalogueRegion[];
}

/** The plan's per-sandbox memory cap is below the provider's smallest shape. */
export const SANDBOX_NOT_CREATABLE_REASON_PLAN_MEMORY =
  "plan-memory-below-host-minimum";

export const sandboxCatalogueProviderSchema: z.ZodType<SandboxCatalogueProvider> =
  lazySchema(() =>
    z.object({
      provider: z.string().min(1),
      // Optional enrichments may be newer than this reader; malformed values
      // leave the core catalogue and its older-server fallbacks usable.
      createBudgetMs: z.number().positive().optional().catch(undefined),
      coldCreateMeasuredMs: z
        .number()
        .nonnegative()
        .nullable()
        .optional()
        .catch(undefined),
      readiness: sandboxCatalogueReadinessSchema.optional().catch(undefined),
      os: z.array(sandboxOsSchema),
      shape: sandboxShapeBoundsSchema,
      // Absent, unparseable, or without exactly one default reads as `null`,
      // so one bad entry never fails the catalogue.
      shapes: z
        .array(sandboxShapeRungSchema)
        .refine(
          (shapes) => shapes.filter((shape) => shape.default).length === 1,
        )
        .nullable()
        .default(null)
        .catch(null),
      suspendFidelity: z.string(),
      stoppedStorage: z.string(),
      wakeClass: z.string(),
      dockerInGuest: z.boolean(),
      creatable: z.boolean().default(true),
      notCreatableReason: z.string().nullable().default(null).catch(null),
      regions: z.array(sandboxCatalogueRegionSchema),
    }),
  );

/** `GET /api/sandboxes/catalogue`. */
export interface SandboxCatalogue {
  /** Prepaid quotes are independent of hourly providers and their regions. */
  readonly termOffers?: readonly SandboxTermOffer[];
  readonly providers: readonly SandboxCatalogueProvider[];
  /** Legacy agent list accepted from older servers. The destination host reports availability. */
  readonly offeredAgents?: readonly string[];
}

export const sandboxCatalogueSchema: z.ZodType<SandboxCatalogue> = lazySchema(
  () =>
    z.object({
      providers: z.array(sandboxCatalogueProviderSchema),
      termOffers: z.array(sandboxTermOfferSchema).optional(),
      offeredAgents: z.array(z.string()).optional().catch(undefined),
    }),
);

/**
 * `POST /api/sandboxes` body. Every `null` takes the server's default:
 * `diskMb` the provider's default disk, `region` the provider's first priced
 * region, `idleMinutes` 10 minutes. `createdByHostId` / `createdByAgentId`
 * name the host and agent that asked (both `null` from the GUI form); `burst`
 * is false from the form.
 */
export interface SandboxCreateRequest {
  readonly os: SandboxOs;
  readonly cpus: number;
  readonly memoryMb: number;
  readonly diskMb: number | null;
  readonly region: string | null;
  /** 1 to 191 characters. */
  readonly displayName: string;
  /**
   * Two minutes or more, or `null` for the default. There is no upper
   * bound; a period under the floor is refused, never clamped.
   */
  readonly idleMinutes: number | null;
  readonly burst: boolean;
  readonly createdByHostId: string | null;
  readonly createdByAgentId: string | null;
  /**
   * The environment to create into: a team's, from the form's Belongs to;
   * `null` for the caller's own principal's environment, which is
   * what a server before environments always did.
   */
  readonly environmentId: string | null;
  /**
   * Minutes the sandbox may rest before it is destroyed; `0` means never, as
   * on a patch, and `null` takes the configuration's default.
   */
  readonly destroyAfterRestingMinutes: number | null;
  /** The task the sandbox is created for; `null` when it is for none. */
  readonly createdByTaskId: string | null;
  /**
   * The client's idempotency key for one send: a repeat create with the same
   * id answers the row the first one made instead of creating a second
   * sandbox. `null` when the caller does not retry.
   */
  readonly clientRequestId: string | null;
  /**
   * The account that pays for a sandbox created into the caller's own
   * environment: their own, or a team they are a member of. Absent means
   * their own, which is what a caller before the field always meant. A team
   * environment's sandbox is paid by its team whatever this says.
   */
  readonly accountContext?: AccountContext;
}

/**
 * `PATCH /api/sandboxes/:id` body: rename the row, change its idle and
 * resting periods, and change who pays for it. Each `null` leaves that
 * setting unchanged. A changed resting period restarts the resting clock from
 * the save. The answer is `200 { sandbox }`, or `sandbox_not_found`.
 */
export interface SandboxPatchRequest {
  /** Sent alone with null settings. Only 204 confirms dismissal. */
  readonly hideDiskWarningForStopId?: string;
  /** 1 to 191 characters, or `null` to keep the name. */
  readonly displayName: string | null;
  /** Two minutes or more, or `null` to keep the idle period. */
  readonly idleMinutes: number | null;
  /**
   * Minutes the row may rest before it is destroyed; `0` means never (so
   * `null` can keep meaning unchanged), or `null` to keep the period.
   */
  readonly destroyAfterRestingMinutes: number | null;
  /**
   * The account that pays for a personal sandbox from now on, as on a create;
   * absent means no change. Only its owner may send it, and only while the
   * sandbox does not run. The row answers it as `payerTeamId`.
   */
  readonly accountContext?: AccountContext;
}

export const sandboxPatchRequestSchema: z.ZodType<SandboxPatchRequest> =
  lazySchema(() =>
    z.object({
      hideDiskWarningForStopId: z.string().min(1).max(191).optional(),
      displayName: z.string().min(1).max(191).nullable(),
      idleMinutes: z.number().int().min(2).nullable(),
      destroyAfterRestingMinutes: z.number().int().nonnegative().nullable(),
      accountContext: accountContextSchema.optional(),
    }),
  );

/**
 * `200` body of `PATCH /api/sandboxes/:id/update-policy`: the sandbox host's
 * version policy as its registry row now holds it. The request is the body of
 * authn's `PATCH /api/v3/hosts/:hostId`; the server admits whoever may stop or
 * destroy the sandbox.
 */
export interface SandboxUpdatePolicyResponse {
  readonly sandboxId: string;
  readonly hostId: string;
  readonly updatePolicy: HostUpdatePolicy;
  readonly desiredVersion: string | null;
}

export const sandboxUpdatePolicyResponseSchema: z.ZodType<SandboxUpdatePolicyResponse> =
  lazySchema(() =>
    z.object({
      sandboxId: z.string().min(1),
      hostId: z.string().min(1),
      updatePolicy: hostUpdatePolicySchema,
      desiredVersion: z.string().nullable(),
    }),
  );

/** `202` body of `POST /api/sandboxes`: the row exists, in `creating`. */
export interface SandboxCreateAccepted {
  readonly sandboxId: string;
  readonly hostId: string;
  readonly sandbox: SandboxSummary;
}

export const sandboxCreateAcceptedSchema: z.ZodType<SandboxCreateAccepted> =
  lazySchema(() =>
    z.object({
      sandboxId: z.string().min(1),
      hostId: z.string().min(1),
      sandbox: sandboxSummarySchema,
    }),
  );

/** The balance a spend gate checked; absent on older servers. */
export type SandboxCreditSource = "personal" | "team-allowance" | "team";

/**
 * The control plane's typed refusal body: `{ code, ... }`, the rest per code.
 * Known codes:
 *
 *  - `shape_not_offered` (`400`): `reason` names which bound the shape broke
 *    (`os-not-offered`, `region-not-offered`, `cpus-out-of-range`,
 *    `memory-out-of-range`, `memory-per-cpu-out-of-range`, `disk-out-of-range`,
 *    `provider-plan-too-small`: the account's plan cannot create any shape
 *    of the provider, see `SandboxCatalogueProvider.creatable`;
 *    `provider-withdrawn`: no new sandbox of that operating system is made
 *    any more, and the rows already on it carry `withdrawalEndsAt`).
 *  - `insufficient_credit` (`402`): the create gate refused; `reason`
 *    (`denied`, `unverified`, `unsupported-subscription`), the shortfall
 *    (`null` when the balance is unknown) and the burn it was computed from.
 *  - `provider_unavailable` (`503`), `provider_failed` (`502`, with the row,
 *    now `failed`).
 *  - `sandbox_transition_conflict` (`409`): the row is mid-transition.
 *  - `sandbox_busy` (`409`): a suspend or stop found the guest in use (an
 *    agent turn, a live shell, a browser tab on screen); the row is `awake`
 *    again. An open chat, task or terminal alone is not use.
 *  - `sandbox_frozen` (`402`): a wake verb on a row frozen for lack of
 *    credits.
 *  - `sandbox_not_found` (`404`).
 *  - `verb_not_available` (`501`): the lifecycle verb (suspend, resume, stop,
 *    start) is not served by this server yet.
 */
export interface SandboxRefusalBody {
  readonly code: string;
  /** A busy manual Suspend may be explicitly confirmed. The server rechecks safety. */
  readonly forceSuspendSupported?: true;
  readonly reason?: string | null;
  /** The provider failure recorded on the sandbox after a failed operation. */
  readonly failureCode?: string | null;
  /** The row a failed operation left, where the server sends it. */
  readonly sandbox?: Pick<SandboxSummary, "operation">;
  readonly shortfallMc?: number | null;
  readonly creditSource?: SandboxCreditSource | null;
  readonly newRateMcPerHour?: number | null;
  readonly currentAwakeBurnMcPerHour?: number | null;
  /**
   * A server-composed sentence a refusal carries for the person, rendered
   * verbatim (`team_pods_full` names the team and its admins).
   */
  readonly message?: string | null;
}

export const sandboxRefusalBodySchema: z.ZodType<SandboxRefusalBody> =
  lazySchema(() =>
    z.object({
      code: z.string().min(1),
      forceSuspendSupported: z.literal(true).optional(),
      reason: z.string().nullable().optional(),
      failureCode: z.string().nullable().optional(),
      // An unreadable row must not cost the refusal its code.
      sandbox: z
        .object({ operation: sandboxOperationSchema.nullable() })
        .optional()
        .catch(undefined),
      shortfallMc: z.number().nullable().optional(),
      creditSource: z
        .enum(["personal", "team-allowance", "team"])
        .nullable()
        .optional(),
      newRateMcPerHour: z.number().nullable().optional(),
      currentAwakeBurnMcPerHour: z.number().nullable().optional(),
      message: z.string().nullable().optional(),
    }),
  );

export const SANDBOX_REFUSAL_CODE_SHAPE_NOT_OFFERED = "shape_not_offered";
export const SANDBOX_REFUSAL_CODE_INSUFFICIENT_CREDIT = "insufficient_credit";
export const SANDBOX_REFUSAL_CODE_PROVIDER_UNAVAILABLE = "provider_unavailable";
export const SANDBOX_REFUSAL_CODE_PROVIDER_FAILED = "provider_failed";
export const SANDBOX_START_SLOT_UNAVAILABLE =
  "start:firecracker-node-slot-unavailable";
export const SANDBOX_RESUME_SLOT_UNAVAILABLE =
  "resume:firecracker-node-slot-unavailable";
export const SANDBOX_START_UNANSWERED = "start:firecracker-node-unanswered";
export const SANDBOX_RESUME_UNANSWERED = "resume:firecracker-node-unanswered";

/**
 * The sentence for a wake refused for lack of room, or null for another
 * failure. It names the files only: a refused Resume can have given up the
 * memory.
 */
export function sandboxNoRoomMessage(
  failureCode: string | null | undefined,
): string | null {
  return failureCode === SANDBOX_START_SLOT_UNAVAILABLE ||
    failureCode === SANDBOX_RESUME_SLOT_UNAVAILABLE
    ? "No room to start this sandbox right now. Its files are safe."
    : null;
}

/**
 * The sentence for a wake refused for lack of room while the files of the last
 * stop or suspend are still being saved, or null otherwise.
 */
export function sandboxFilesStillSavingMessage(
  failureCode: string | null | undefined,
  filesStillSaving: boolean,
): string | null {
  return filesStillSaving &&
    (failureCode === SANDBOX_START_SLOT_UNAVAILABLE ||
      failureCode === SANDBOX_RESUME_SLOT_UNAVAILABLE)
    ? "This sandbox's files are still being saved, so it can't start yet. Try again in a few minutes."
    : null;
}

/**
 * The sentence for a wake that went unanswered, or null for another failure.
 * The sandbox reads as at rest, yet can still turn awake.
 */
export function sandboxWakeUnansweredMessage(
  failureCode: string | null | undefined,
): string | null {
  return failureCode === SANDBOX_START_UNANSWERED ||
    failureCode === SANDBOX_RESUME_UNANSWERED
    ? "This sandbox hasn't started yet. It may still start by itself, and its files are unchanged. If it doesn't, try again in a few minutes."
    : null;
}

/** The sentence for a Suspend the sandbox never answered, or null for another failure. */
export function sandboxSuspendUnansweredMessage(
  failureCode: string | null | undefined,
): string | null {
  return failureCode === "suspend-unanswered"
    ? "The sandbox didn't answer, so it stays awake. Try again, or stop it."
    : null;
}

export const SANDBOX_REFUSAL_CODE_TRANSITION_CONFLICT =
  "sandbox_transition_conflict";
export const SANDBOX_REFUSAL_CODE_BUSY = "sandbox_busy";
export const SANDBOX_REFUSAL_CODE_FROZEN = "sandbox_frozen";
export const SANDBOX_REFUSAL_CODE_NOT_FOUND = "sandbox_not_found";
export const SANDBOX_REFUSAL_CODE_VERB_NOT_AVAILABLE = "verb_not_available";
/** Every team pod awake at its cap; the refusal's `message` says so. */
export const SANDBOX_REFUSAL_CODE_TEAM_PODS_FULL = "team_pods_full";
/**
 * The create's environment is not the caller's to create into: a team they
 * are not an accepted member of, or no such environment. The server names no
 * team; the form names the one the person picked.
 */
export const SANDBOX_REFUSAL_CODE_ENVIRONMENT_NOT_FOUND =
  "environment_not_found";
/** The create could not check the environment (authn unreachable). */
export const SANDBOX_REFUSAL_CODE_ENVIRONMENT_UNAVAILABLE =
  "environment_unavailable";
/**
 * A rename the host list could not take (authn unreachable or refusing), sent
 * as a 503 by `PATCH /api/sandboxes/:id`. Nothing was saved: the row keeps its
 * old name, so trying again is safe.
 */
export const SANDBOX_REFUSAL_CODE_RENAME_UNAVAILABLE = "rename_unavailable";
/**
 * A kept team sandbox (a create or a Keep) whose environment already has its
 * bot host: a kept sandbox or a team machine.
 */
export const SANDBOX_REFUSAL_CODE_TEAM_HOST_EXISTS = "team_host_exists";

// -----------------------------------------------------------------------------
// Lifecycle verbs
// -----------------------------------------------------------------------------

/**
 * `POST /api/sandboxes/:id/<verb>`. `resume` and `start` both wake the row
 * from whichever resting state it is in. The server answers `200 { sandbox }`
 * at rest, `202 { sandbox }` when it is still moving at its 300 s deadline,
 * and the typed refusals above.
 */
export type SandboxLifecycleVerb = "suspend" | "resume" | "stop" | "start";

/** The body key that asks a lifecycle verb to answer once it is recorded. */
export const SANDBOX_ANSWER_ONCE_RECORDED_KEY = "answerOnceRecorded";

/**
 * The optional body of `POST /api/sandboxes/:id/<verb>`: the gesture the
 * verb came from, recorded on the operation it starts (History's "Resumed by
 * you (Open terminal)"). A server before the field ignores the body; one with
 * it reads an absent body, or a gesture it does not know, as none.
 */
export interface SandboxLifecycleVerbRequest {
  readonly gesture: SandboxVerbGesture | null;
  /**
   * Suspend: the person's explicit Suspend after a busy refusal. Stop: signing
   * out everywhere, which ends running work. Older servers ignore it.
   */
  readonly force?: true;
  /** Start and Resume only, when both ends support observation and cancellation. */
  readonly waitForCapacity?: true;
  /**
   * Asks the server to answer once it has recorded the transition, with the
   * row as it stands, instead of holding the request until the row is at
   * rest. A server before the field ignores it and answers at rest.
   */
  readonly [SANDBOX_ANSWER_ONCE_RECORDED_KEY]?: true;
}

/** A cancelled wake carries this marker in both `failureCode` and the operation's
 * `outcomeDetail`, so even readers without operation history see a rollback. */
export const SANDBOX_CAPACITY_WAIT_CANCELLED = "capacity-wait-cancelled";

/** `POST /api/sandboxes/:id/cancel-wake` always targets one particular wake. */
export interface SandboxCancelWakeRequest {
  readonly operationId: string;
}

export const sandboxCancelWakeRequestSchema: z.ZodType<SandboxCancelWakeRequest> =
  lazySchema(() => z.object({ operationId: z.uuid() }));

/** An exact replay succeeds too. A claim or a replacement returns a conflict. */
export interface SandboxCancelWakeResponse {
  readonly outcome: "cancelled";
}

export const sandboxCancelWakeResponseSchema: z.ZodType<SandboxCancelWakeResponse> =
  lazySchema(() => z.object({ outcome: z.literal("cancelled") }));

// -----------------------------------------------------------------------------
// Cost view
// -----------------------------------------------------------------------------

/** The states the meter bills: awake is compute, the other two storage. */
export type SandboxBilledState = "awake" | "suspended" | "stopped";

/** Consecutive same-state charges, merged into one span. */
export interface SandboxCostSegment {
  readonly state: SandboxBilledState;
  /** Epoch milliseconds. */
  readonly fromAt: number;
  readonly toAt: number;
  readonly millicredits: number;
}

export const sandboxCostSegmentSchema: z.ZodType<SandboxCostSegment> =
  lazySchema(() =>
    z.object({
      state: z.enum(["awake", "suspended", "stopped"]),
      fromAt: z.number(),
      toAt: z.number(),
      millicredits: z.number().nonnegative(),
    }),
  );

/**
 * One sandbox's cost, read from the control plane's own ledger
 * (`GET /api/sandboxes/:id/cost`, and each row of `GET /api/sandboxes/cost`).
 */
export interface SandboxCost {
  readonly macCost?: SandboxMacCost;
  readonly sandboxId: string;
  /** What the row accrues now; 0 while frozen or for a free (Automations) row. */
  readonly currentRateMillicreditsPerHour: number;
  readonly state: HostSandboxState;
  readonly frozen: boolean;
  /** Settled charges since the row was created. */
  readonly charged: {
    readonly computeMillicredits: number;
    readonly storageMillicredits: number;
    readonly sinceCreatedAt: number;
  };
  /** Closed segments the meter has not settled yet. */
  readonly pendingMillicredits: number;
  /** The ledger as a timeline, oldest first, over the latest charge rows. */
  readonly segments: readonly SandboxCostSegment[];
  /**
   * Today's (UTC day) charges plus the open segment's accrual up to now; `0`
   * from a server before the field.
   */
  readonly todayMillicredits: number;
  /** Today's (UTC day) awake-rate duration; null from a server before the field. */
  readonly todayAwakeMs: number | null;
  /**
   * Details' History: every operation, oldest first, each with what it cost
   * until the next one started. Empty on a team row of the list (its
   * `/:id/cost` carries it) and from a server before the field.
   */
  readonly history: readonly SandboxHistoryEntry[];
  /**
   * While the row is frozen: the storage of its frozen days, taken once at
   * the payer's next top-up if the top-up covers it. `null` when there is
   * nothing to take, and from a server before the field.
   */
  readonly keptFilesMillicredits: number | null;
}

/** One History line: an operation and the span it governed. */
export interface SandboxHistoryEntry extends SandboxOperation {
  /** When the next operation started; `null` while this one is the row's current one. */
  readonly untilAt: number | null;
  /**
   * The charges posted from `at` to `untilAt` (to now on the current entry,
   * with the open segment's accrual), each counted where its minute starts.
   */
  readonly millicredits: number;
}

export const sandboxHistoryEntrySchema: z.ZodType<SandboxHistoryEntry> =
  lazySchema(() =>
    z.object({
      at: z.number(),
      fromState: z.enum(HOST_SANDBOX_STATES),
      state: z.enum(HOST_SANDBOX_STATES),
      cause: z.string().min(1),
      outcomeCause: z.string().min(1),
      outcomeDetail: z.string().nullable(),
      filesStillSaving: z.literal(true).optional().catch(undefined),
      actor: sandboxMemberSchema.nullable(),
      gesture: sandboxVerbGestureSchema.nullable().catch(null),
      untilAt: z.number().nullable(),
      millicredits: z.number().nonnegative(),
    }),
  );

export const sandboxCostSchema: z.ZodType<SandboxCost> = lazySchema(() =>
  z.object({
    sandboxId: z.string().min(1),
    macCost: sandboxMacCostSchema.optional(),
    currentRateMillicreditsPerHour: z.number().nonnegative(),
    state: z.enum(HOST_SANDBOX_STATES),
    frozen: z.boolean(),
    charged: z.object({
      computeMillicredits: z.number().nonnegative(),
      storageMillicredits: z.number().nonnegative(),
      sinceCreatedAt: z.number(),
    }),
    pendingMillicredits: z.number().nonnegative(),
    segments: z.array(sandboxCostSegmentSchema),
    todayMillicredits: z.number().nonnegative().default(0),
    todayAwakeMs: z.number().nonnegative().nullable().default(null),
    // One unreadable entry (a state newer than this build) must not fail
    // the cost, and with it the page's figures.
    history: z.array(sandboxHistoryEntrySchema).default([]).catch([]),
    // An unreadable amount shows nothing rather than failing the cost.
    keptFilesMillicredits: z
      .number()
      .nonnegative()
      .nullable()
      .default(null)
      .catch(null),
  }),
);

/**
 * One configuration's cost today (UTC day): every sandbox of it the viewer
 * reaches, those destroyed today included.
 */
export interface SandboxEnvironmentToday {
  readonly environmentId: string;
  readonly todayMillicredits: number;
  /** The viewer's own share of it (their personal rows, the wakes they paid for). */
  readonly todayYoursMillicredits: number;
}

export const sandboxEnvironmentTodaySchema: z.ZodType<SandboxEnvironmentToday> =
  lazySchema(() =>
    z.object({
      environmentId: z.string().min(1),
      todayMillicredits: z.number().nonnegative(),
      todayYoursMillicredits: z.number().nonnegative(),
    }),
  );

/** `GET /api/sandboxes/cost`: every listed sandbox's cost and the user's burn. */
export interface UserSandboxCost {
  readonly sandboxes: readonly SandboxCost[];
  /** The compute rates of the user's awake, unfrozen rows: the gate's burn. */
  readonly awakeBurnMillicreditsPerHour: number;
  /**
   * The viewer's own share of today's (UTC day) cost across the rows
   * returned; `0` from a server before the field.
   */
  readonly todayYoursMillicredits: number;
  /**
   * Each configuration's cost today, sandboxes destroyed today included (the
   * per-row figures above leave them out with their rows). Empty from a
   * server before the field.
   */
  readonly todayByEnvironment: readonly SandboxEnvironmentToday[];
}

const costFields = lazySchema(() =>
  z.object({
    sandboxes: z.array(sandboxCostSchema),
    awakeBurnMillicreditsPerHour: z.number().nonnegative(),
    todayYoursMillicredits: z.number().nonnegative().default(0),
    todayByEnvironment: z.array(sandboxEnvironmentTodaySchema).default([]),
  }),
);

export const SANDBOX_COST_HEADER = "x-traycer-sandbox-cost";

export const userSandboxCostSchema: z.ZodType<UserSandboxCost> = costFields;

/** Gross daily charges remain non-negative on every version. The viewer's
 * net includes actual returns on the day credited and may be negative. */
export const userSandboxCostSchemaV2 = lazySchema(() =>
  costFields.extend({
    version: z.literal(2),
    todayYoursMillicredits: z.int().nonnegative(),
    todayYoursNetMillicredits: z.int(),
    bookings: z.array(sandboxBookingUsageSchema),
  }),
);
export type UserSandboxCostV2 = z.infer<typeof userSandboxCostSchemaV2>;
