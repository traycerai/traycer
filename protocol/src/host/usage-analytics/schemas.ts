import { z } from "zod";
import { sandboxBookingUsageSchema } from "@traycer/protocol/host/sandbox-booking";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";

/**
 * Mirror the aggregator's UsageSummary here because this OSS package
 * cannot import the internal `@traycerai/common`.
 */

export const usageSummaryOutcomeSchema = lazySchema(() =>
  z.enum(["completed", "stopped", "interrupted", "abnormal_exit"]),
);

export const usageSummaryCompletenessSchema = lazySchema(() =>
  z.enum(["measured", "partial", "absent"]),
);

/** Weakest-first ladder from the pricing artifact; `null` never rides the wire - the aggregator already folds a legacy-`null` fact into `unpriced`. */
export const usageSummaryCostProvenanceSchema = lazySchema(() =>
  z.enum(["unpriced", "modelPriced", "providerReported"]),
);

const nonNegativeIntSchema = lazySchema(() => z.number().int().nonnegative());

export const usageSummaryTokenTotalsSchema = lazySchema(() =>
  z.object({
    uncachedInputTokens: nonNegativeIntSchema,
    cacheReadInputTokens: nonNegativeIntSchema,
    cacheCreationTokens: nonNegativeIntSchema,
    outputTokens: nonNegativeIntSchema,
  }),
);

/**
 * Local calendar day in the request's timezone (YYYY-MM-DD).
 * The client sorts and decrements these dates, so require zero padding.
 */
const usageDayKeySchema = lazySchema(() =>
  z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
);

export const usageSummaryBucketSchema = lazySchema(() =>
  z.object({
    day: usageDayKeySchema,
    harnessId: z.string().min(1).max(64),
    model: z.string().min(1).max(255),
    factCount: nonNegativeIntSchema,
    tokens: usageSummaryTokenTotalsSchema,
    knownCostUsd: z.number().finite(),
    /** Sum of every non-null `cacheSavingsUsd` in this bucket. */
    knownCacheSavingsUsd: z.number().finite(),
    /** Sum of every non-null `reasoningTokens` in this bucket - informational only, never folded into `tokens`. */
    knownReasoningTokens: nonNegativeIntSchema,
    costProvenance: usageSummaryCostProvenanceSchema,
  }),
);

export const usageSummaryWindowBoundsSchema = lazySchema(() =>
  z.object({
    timezone: z.string().min(1).max(100),
    windowDays: z.number().int().positive(),
    startAtInclusive: nonNegativeIntSchema,
    endAtExclusive: nonNegativeIntSchema,
  }),
);

/** Cost + fact count + token count for one provenance rung - ticket 10's per-provenance cost split. */
export const usageProvenanceSplitEntrySchema = lazySchema(() =>
  z.object({
    costUsd: z.number().finite(),
    factCount: nonNegativeIntSchema,
    tokenCount: nonNegativeIntSchema,
  }),
);

export const usageProvenanceSplitSchema = lazySchema(() =>
  z.object({
    unpriced: usageProvenanceSplitEntrySchema,
    modelPriced: usageProvenanceSplitEntrySchema,
    providerReported: usageProvenanceSplitEntrySchema,
  }),
);

export const usageSummaryTotalsSchema = lazySchema(() =>
  z.object({
    factCount: nonNegativeIntSchema,
    tokens: usageSummaryTokenTotalsSchema,
    knownCostUsd: z.number().finite(),
    /** Sum of every non-null `cacheSavingsUsd` in the window. */
    knownCacheSavingsUsd: z.number().finite(),
    /** Sum of every non-null `reasoningTokens` in the window - informational only, never folded into `tokens`. */
    knownReasoningTokens: nonNegativeIntSchema,
    costProvenance: usageSummaryCostProvenanceSchema.nullable(),
    /** Cost/fact-count/token-count split by the fact's OWN provenance (not the weakest-wins bucket label). */
    provenanceSplit: usageProvenanceSplitSchema,
  }),
);

/** One chat's totals within the window - the per-chat grouping alongside the day×harness×model `buckets`. */
export const usageSummaryChatBucketSchema = lazySchema(() =>
  z.object({
    chatId: z.string().min(1).max(191),
    epicId: z.string().min(1).max(191),
    factCount: nonNegativeIntSchema,
    tokens: usageSummaryTokenTotalsSchema,
    knownCostUsd: z.number().finite(),
    knownCacheSavingsUsd: z.number().finite(),
    knownReasoningTokens: nonNegativeIntSchema,
    costProvenance: usageSummaryCostProvenanceSchema,
  }),
);

/**
 * What a chat bucket is and what was counted into it.
 *
 * - `bot` and `thread`: `workerCount` workers with usage in the window are
 *   counted into this bucket and have none of their own. A thread names its
 *   bot in `botChatId`, `null` when its record names none.
 * - `unknown`: what the chat is, or the bot or thread it works for, could not
 *   be told, so the bucket holds that chat's own usage alone.
 */
export const usageSummaryChatLineageSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    z.object({
      kind: z.literal("bot"),
      workerCount: nonNegativeIntSchema,
    }),
    z.object({
      kind: z.literal("thread"),
      botChatId: z.string().min(1).max(191).nullable(),
      workerCount: nonNegativeIntSchema,
    }),
    z.object({ kind: z.literal("unknown") }),
  ]),
);

/**
 * `lineage` is absent when the reader told none: a locally served summary, a
 * read not scoped to one task, or an older server.
 */
export const usageSummaryChatBucketSchemaV41 = lazySchema(() =>
  usageSummaryChatBucketSchema.extend({
    lineage: usageSummaryChatLineageSchema.optional(),
  }),
);

/**
 * Per-host known sums with weakest-wins provenance. Names can change
 * independently of facts, so the client looks them up by hostId.
 */
export const usageSummaryHostBucketSchema = lazySchema(() =>
  z.object({
    /** Matches `usageAnalyticsIngestFactV1Schema.hostId`'s bound, not the 191-char identifier bound. */
    hostId: z.string().min(1).max(36),
    factCount: nonNegativeIntSchema,
    tokens: usageSummaryTokenTotalsSchema,
    knownCostUsd: z.number().finite(),
    knownCacheSavingsUsd: z.number().finite(),
    knownReasoningTokens: nonNegativeIntSchema,
    costProvenance: usageSummaryCostProvenanceSchema,
  }),
);

/** One logical-execution fact, shaped for the chat-scoped per-turn drill-down. */
export const usageTurnRowSchema = lazySchema(() =>
  z.object({
    factId: z.string().min(1).max(191),
    occurredAt: nonNegativeIntSchema,
    harnessId: z.string().min(1).max(64),
    model: z.string().min(1).max(255),
    outcome: usageSummaryOutcomeSchema,
    usageCompleteness: usageSummaryCompletenessSchema,
    tokens: usageSummaryTokenTotalsSchema,
    reasoningTokens: nonNegativeIntSchema.nullable(),
    costUsd: z.number().finite().nullable(),
    costProvenance: usageSummaryCostProvenanceSchema.nullable(),
    cacheSavingsUsd: z.number().finite().nullable(),
    toolCallCount: nonNegativeIntSchema,
    toolCallErrorCount: nonNegativeIntSchema,
  }),
);

/** Newest-first-capped chat-scoped per-turn rows - see `USAGE_TURN_ROWS_MAX` on the host/server side. */
export const USAGE_TURN_ROWS_MAX = 500;

export const usageSummaryOutcomeBreakdownSchema = lazySchema(() =>
  z.object({
    completed: nonNegativeIntSchema,
    stopped: nonNegativeIntSchema,
    interrupted: nonNegativeIntSchema,
    abnormal_exit: nonNegativeIntSchema,
  }),
);

export const usageSummaryCompletenessBreakdownSchema = lazySchema(() =>
  z.object({
    measured: nonNegativeIntSchema,
    partial: nonNegativeIntSchema,
    absent: nonNegativeIntSchema,
  }),
);

export const usageSummarySchema = lazySchema(() =>
  z.object({
    window: usageSummaryWindowBoundsSchema,
    epicId: z.string().min(1).max(191).nullable(),
    /** The requested `chatId` filter echoed back; `null` = no chat scoping. */
    chatId: z.string().min(1).max(191).nullable(),
    totals: usageSummaryTotalsSchema,
    buckets: z.array(usageSummaryBucketSchema),
    /**
     * Sorted by chatId for epic or chat reads, even for one chat. On epic
     * reads, cloud can group workers under their bot or thread across
     * versions when lineage is known. @4.1 can report that lineage.
     * Ignore on account-wide reads. Older local hosts may populate this
     * array where current hosts and cloud return it empty. Use the distinct
     * chat and epic counts, which are populated on every read.
     */
    chatBuckets: z.array(usageSummaryChatBucketSchema),
    /**
     * Sorted by `hostId`. Groups BY host regardless of whether the request
     * filtered to one, on every read. `servedBy: "local"` always
     * answers with at most a single self-entry - that plane holds only its own
     * host's facts.
     */
    hostBuckets: z.array(usageSummaryHostBucketSchema),
    distinctEpicCount: nonNegativeIntSchema,
    distinctChatCount: nonNegativeIntSchema,
    outcomeBreakdown: usageSummaryOutcomeBreakdownSchema,
    usageCompletenessBreakdown: usageSummaryCompletenessBreakdownSchema,
    /**
     * Only for a chatId filter. Enforce the cap on the wire so a host bug
     * cannot send unbounded drill-down rows. Report omissions through
     * `turnRowsTruncated`.
     */
    turnRows: z.array(usageTurnRowSchema).max(USAGE_TURN_ROWS_MAX).nullable(),
    /** `true` when `turnRows` was capped and older turns were omitted. Always `false` when `turnRows` is `null`. */
    turnRowsTruncated: z.boolean(),
  }),
);

export const usageSummarySchemaV41 = lazySchema(() =>
  usageSummarySchema.extend({
    chatBuckets: z.array(usageSummaryChatBucketSchemaV41),
  }),
);

export const usageCostCoverageSchema = lazySchema(() =>
  z.object({
    pricedFactCount: nonNegativeIntSchema,
    unpricedFactCount: nonNegativeIntSchema,
    pricedTokenCount: nonNegativeIntSchema,
    unpricedTokenCount: nonNegativeIntSchema,
  }),
);

/**
 * Share fields across majors to prevent drift. Strict requests reject
 * unknown keys, so adding a field requires a major.
 */
const hostUsageSummaryRequestFields = lazySchema(() =>
  z.object({
    timezone: z.string().min(1).max(100),
    windowDays: z.number().int().positive(),
    epicId: z.string().min(1).max(191).nullable(),
    /**
     * Optional so original @1.0 requests with no key still parse. A chat
     * implies its epic and must belong to the authenticated caller.
     */
    chatId: z.string().min(1).max(191).nullable().optional(),
    /**
     * Omitting window uses windowDays. With "epic", supply epicId or
     * chatId. The window starts at the first matching fact or now if
     * there are none, and runs through now.
     */
    window: z.enum(["epic"]).optional(),
    /**
     * Absent or null means all hosts. This filter can only narrow the
     * authenticated read because the host resolves plane and owner. On the
     * local plane another host's id matches no facts.
     */
    hostId: z.string().min(1).max(36).nullable().optional(),
  }),
);

// `host.usage.summary@1.0` request - FROZEN.
export const hostUsageSummaryRequestSchemaV10 = lazySchema(() =>
  hostUsageSummaryRequestFields.strict(),
);
export type HostUsageSummaryRequestV10 = z.infer<
  typeof hostUsageSummaryRequestSchemaV10
>;

/**
 * `@2.0`: ask for the LOCAL reader explicitly.
 *
 * `servedBy` on the response says which reader answered, and on `@1.0` the
 * host always chose by making the cloud call: the cloud plane is the only
 * plane a cloud-authorized session gets, and no refusal licenses a fallback
 * to the local reader. That is the problem for a session holding no cloud
 * verdict: every refusal it meets - including the expired bearer an
 * unverified session has - is a retriable 503, so that cohort gets no usage
 * panel at all while sitting on facts its own host recorded locally.
 *
 * `local-only` says "do not make the cloud call"; the local reader answers and
 * the response is stamped `servedBy: "local"`, a value the released line
 * already carries. Narrowing only: it can reach nothing the released request
 * could not.
 *
 * THIS LINE'S COMPAT IS NOT THE USUAL STRIP. Every other selector in this
 * program rides a plain `z.object`, so an older peer drops the key and runs
 * its released behaviour. This request is `.strict()`, so a `@1.0` peer
 * REJECTS the whole request with a 400 instead. That is what forced a MAJOR
 * rather than a minor, and it is why the client's negotiated-VERSION gate
 * (`negotiatedUsageServesLocalOnly`, major >= 2) is load-bearing rather than
 * belt-and-braces: send this to an old host and the usage panel breaks
 * outright rather than degrading. For the same reason the `2 -> 1` downgrade
 * REFUSES a request carrying `plane` instead of dropping it - dropping it
 * would restore the cloud round trip the caller just asked not to spend.
 */
export const hostUsageSummaryRequestSchema = lazySchema(() =>
  hostUsageSummaryRequestFields
    .extend({ plane: z.literal("local-only").optional() })
    .strict(),
);

/**
 * Whose usage a read covers. A fact belongs to the environment the computer
 * was in when its turn started, readable by every member of that
 * environment; a turn on a computer in no environment belongs to the person
 * who ran it alone.
 *
 * Validate the environment ID's shape (env_ plus 26 Crockford Base32
 * characters) at the host boundary before making the cloud request.
 */
export const usageOwnerScopeSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    z.object({
      kind: z.literal("environment"),
      environmentId: z.string().regex(/^env_[0-9A-HJKMNP-TV-Z]{26}$/),
    }),
    z.object({ kind: z.literal("none") }),
  ]),
);
const usageDashboardOwnerScopeSchema = lazySchema(() =>
  usageOwnerScopeSchema.or(z.object({ kind: z.literal("mine") })),
);
export type UsageOwnerScope = z.infer<typeof usageDashboardOwnerScopeSchema>;

/**
 * Null selects every readable owner for an epic or chat. The host rejects
 * null on account-wide reads with a 400. The strict request needs a new
 * major for this field, so the upgrade from @2.0 can supply it for older
 * callers and the key can be required.
 */
export const hostUsageSummaryRequestSchemaV30 = lazySchema(() =>
  hostUsageSummaryRequestFields
    .extend({
      plane: z.literal("local-only").optional(),
      owner: usageOwnerScopeSchema.nullable(),
    })
    .strict(),
);
export type HostUsageSummaryRequestV30 = z.infer<
  typeof hostUsageSummaryRequestSchemaV30
>;

/** Account-wide personal usage across the caller's personal environment and account history. */
export const hostUsageSummaryRequestSchemaV40 = lazySchema(() =>
  hostUsageSummaryRequestSchemaV30.extend({
    owner: usageDashboardOwnerScopeSchema.nullable(),
  }),
);
export type HostUsageSummaryRequest = z.infer<
  typeof hostUsageSummaryRequestSchemaV40
>;

/**
 * The host reports which reader answered. @1.0 has no plane selector.
 */
export const hostUsageSummaryResponseSchemaV10 = lazySchema(() =>
  z.object({
    servedBy: z.enum(["local", "cloud"]),
    summary: usageSummarySchema,
    coverage: usageCostCoverageSchema,
  }),
);
export type HostUsageSummaryResponseV10 = z.infer<
  typeof hostUsageSummaryResponseSchemaV10
>;

export const hostUsageSummaryResponseSchemaV41 = lazySchema(() =>
  hostUsageSummaryResponseSchemaV10.extend({ summary: usageSummarySchemaV41 }),
);
export type HostUsageSummaryResponse = z.infer<
  typeof hostUsageSummaryResponseSchemaV41
>;

/** The most sandboxes one page of sandbox usage can carry. */
export const SANDBOX_USAGE_PAGE_LIMIT_MAX = 100;

const sandboxUsageCursorSchema = lazySchema(() => z.string().min(1).max(256));

/**
 * A task's read takes exactly one of `page` and `sandboxId`; an account's
 * takes a page.
 */
export const hostSandboxUsageSummaryRequestSchema = lazySchema(() =>
  z
    .object({
      epicId: z.string().min(1).max(191).nullable(),
      owner: usageDashboardOwnerScopeSchema.nullable(),
      timezone: z.string().min(1).max(100),
      windowDays: z.number().int().positive(),
      window: z.literal("epic").optional(),
      /** The sandboxes charged in the window, largest charge first. */
      page: z
        .object({
          limit: z.number().int().min(1).max(SANDBOX_USAGE_PAGE_LIMIT_MAX),
          /** Opaque: the previous page's `nextCursor`, null for the first page. */
          cursor: sandboxUsageCursorSchema.nullable(),
        })
        .strict()
        .nullable(),
      /** One sandbox of the task, whether or not it was charged. */
      sandboxId: z.string().min(1).max(36).nullable(),
    })
    .strict(),
);
export type HostSandboxUsageSummaryRequestV10 = z.infer<
  typeof hostSandboxUsageSummaryRequestSchema
>;

const sandboxUsageDaySchema = lazySchema(() =>
  z.object({
    date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    settledAmountMc: z.number().int(),
  }),
);

const sandboxUsageRowSchemaV10 = lazySchema(() =>
  z.object({
    sandboxId: z.string().min(1).max(36),
    settledAmountMc: z.number().int().nullable(),
    awakeMinutes: nonNegativeIntSchema.nullable(),
    suspendedMinutes: nonNegativeIntSchema.nullable(),
    lifetimeAwakeMinutes: nonNegativeIntSchema.nullable(),
    /** Its charge on each day of the request's timezone. Empty on a page. */
    days: z.array(sandboxUsageDaySchema),
  }),
);

export const hostSandboxUsageSummaryResponseSchema = lazySchema(() =>
  z.object({
    window: z.object({
      fromAtMs: nonNegativeIntSchema,
      toAtMs: nonNegativeIntSchema,
    }),
    coverage: z.enum(["complete", "partial", "unavailable"]),
    /**
     * Every sandbox charged in the window, not only this page's.
     * Both are null while charges are unavailable. Set only for a page.
     */
    totals: z
      .object({
        settledAmountMc: z.number().int().nullable(),
        sandboxCount: nonNegativeIntSchema.nullable(),
      })
      .nullable(),
    /** Null when no charged sandbox follows this page. */
    nextCursor: sandboxUsageCursorSchema.nullable(),
    sandboxes: z.array(sandboxUsageRowSchemaV10),
  }),
);
export type HostSandboxUsageSummaryResponseV10 = z.infer<
  typeof hostSandboxUsageSummaryResponseSchema
>;

/**
 * `host.usage.sandboxSummary@2.0`: a page also says its order, by charge
 * (largest first, as `@1`) or by time awake (longest first), and an account
 * read may name one `sandboxId` without a page to read that sandbox's daily
 * charges for the owner.
 */
export const hostSandboxUsageSummaryRequestSchemaV20 = lazySchema(() =>
  hostSandboxUsageSummaryRequestSchema
    .extend({
      page: z
        .object({
          limit: z.number().int().min(1).max(SANDBOX_USAGE_PAGE_LIMIT_MAX),
          cursor: sandboxUsageCursorSchema.nullable(),
          sortBy: z.enum(["charge", "awake"]),
        })
        .strict()
        .nullable(),
    })
    .strict(),
);
export const hostSandboxUsageSummaryRequestSchemaV30 = lazySchema(() =>
  hostSandboxUsageSummaryRequestSchemaV20
    .extend({
      bookingPage: z
        .strictObject({
          limit: z.int().min(1).max(SANDBOX_USAGE_PAGE_LIMIT_MAX),
          cursor: sandboxUsageCursorSchema.nullable(),
        })
        .optional(),
    })
    .refine((r) => !r.bookingPage || r.sandboxId === null),
);
export type HostSandboxUsageSummaryRequest = z.infer<
  typeof hostSandboxUsageSummaryRequestSchemaV30
>;

/**
 * `totals.days` is the daily sum over every sandbox charged in the window (in
 * the request's timezone), empty while charges are unavailable; each sandbox
 * row's own `days` stays empty on a page.
 *
 * `sortedBy` is the order a page was answered in, which is by charge when
 * there are too many sandboxes to order by time awake. Null without a page.
 */
export const hostSandboxUsageSummaryResponseSchemaV20 = lazySchema(() =>
  hostSandboxUsageSummaryResponseSchema.extend({
    totals: z
      .object({
        settledAmountMc: z.number().int().nullable(),
        sandboxCount: nonNegativeIntSchema.nullable(),
        days: z.array(sandboxUsageDaySchema),
      })
      .nullable(),
    sortedBy: z.enum(["charge", "awake"]).nullable(),
  }),
);

/**
 * `host.usage.sandboxSummary@2.1`: each sandbox row carries `label`, the
 * server's display name for the sandbox (also after it is destroyed), or null
 * when the row is gone, blank, or outside the caller's payer scope on an
 * account read.
 */
export const hostSandboxUsageSummaryResponseSchemaV21 = lazySchema(() =>
  hostSandboxUsageSummaryResponseSchemaV20.extend({
    sandboxes: z.array(
      sandboxUsageRowSchemaV10.extend({
        label: z.string().min(1).max(191).nullable(),
      }),
    ),
  }),
);
/** @2.2 adds booking detail. The signed totals already include these lines.
 * Missing detail means an earlier reader or source, not a zero balance. */
export const hostSandboxUsageSummaryResponseSchemaV22 = lazySchema(() =>
  hostSandboxUsageSummaryResponseSchemaV21.extend({
    bookings: z.array(sandboxBookingUsageSchema).optional(),
  }),
);
// Older peers can supply 2.2 lines without the page metadata. A missing
// group means the source did not answer, even when the row page is empty.
export const hostSandboxUsageSummaryResponseSchemaV30 = lazySchema(() =>
  hostSandboxUsageSummaryResponseSchemaV22
    .extend({
      bookingCoverage: z
        .enum(["complete", "partial", "unavailable"])
        .optional(),
      nextBookingCursor: sandboxUsageCursorSchema.nullable().optional(),
    })
    .refine(
      (r) =>
        (r.bookingCoverage === undefined) ===
          (r.nextBookingCursor === undefined) &&
        (r.bookingCoverage !== "complete" || r.bookings !== undefined),
    ),
);
export type HostSandboxUsageSummaryResponse = z.infer<
  typeof hostSandboxUsageSummaryResponseSchemaV30
>;

const sandboxResourcesOwnerSchema = lazySchema(() =>
  usageDashboardOwnerScopeSchema.and(
    z.union([
      z.object({ kind: z.literal("mine") }),
      z.object({ kind: z.literal("environment") }),
    ]),
  ),
);
const sandboxResourcesCountSchema = lazySchema(() =>
  z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
);
const sandboxResourcesSeriesSchema = lazySchema(() =>
  z.object({
    avg: z.array(z.number().finite().nonnegative().nullable()),
    peak: z.array(z.number().finite().nonnegative().nullable()),
    sandboxes: z.array(sandboxResourcesCountSchema.nullable()),
  }),
);
export const hostSandboxResourcesRequestSchema = lazySchema(() =>
  z.object({
    scope: z.discriminatedUnion("kind", [
      z.object({
        kind: z.literal("sandbox"),
        sandboxId: z.string().min(1).max(36),
      }),
      z.object({
        kind: z.literal("owner"),
        owner: sandboxResourcesOwnerSchema,
      }),
    ]),
    fromAtMs: sandboxResourcesCountSchema,
    toAtMs: sandboxResourcesCountSchema,
    timezone: z.string().min(1).max(100),
  }),
);
export const hostSandboxResourcesResponseSchema = lazySchema(() =>
  z
    .object({
      coverage: z.enum(["complete", "unavailable", "not-offered"]),
      grain: z.enum(["minute", "hour", "day"]),
      at: z.array(sandboxResourcesCountSchema),
      settledThroughMs: sandboxResourcesCountSchema,
      asleep: z.array(z.boolean()),
      running: z.array(sandboxResourcesCountSchema.nullable()),
      cpuUsed: sandboxResourcesSeriesSchema,
      cpuGiven: sandboxResourcesSeriesSchema,
      memoryUsed: sandboxResourcesSeriesSchema,
      memoryGiven: sandboxResourcesSeriesSchema,
      diskUsed: sandboxResourcesSeriesSchema,
      diskGiven: sandboxResourcesSeriesSchema,
      keptAsleep: sandboxResourcesSeriesSchema,
      diskRead: sandboxResourcesSeriesSchema,
      diskWrite: sandboxResourcesSeriesSchema,
      diskActivityMeasured: z.boolean(),
      sandboxes: z
        .array(
          z.object({ sandboxId: z.string().min(1).max(36), label: z.string() }),
        )
        .max(200),
    })
    .refine(
      (response) => {
        const length = response.at.length;
        return (
          response.asleep.length === length &&
          response.running.length === length &&
          [
            response.cpuUsed,
            response.cpuGiven,
            response.memoryUsed,
            response.memoryGiven,
            response.diskUsed,
            response.diskGiven,
            response.keptAsleep,
            response.diskRead,
            response.diskWrite,
          ].every(
            (value) =>
              value.avg.length === length &&
              value.peak.length === length &&
              value.sandboxes.length === length,
          )
        );
      },
      { message: "series, asleep and running must match at length" },
    ),
);
export type HostSandboxResourcesRequest = z.infer<
  typeof hostSandboxResourcesRequestSchema
>;
export type HostSandboxResourcesResponse = z.infer<
  typeof hostSandboxResourcesResponseSchema
>;
