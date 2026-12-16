import { z } from "zod";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";
import { usageSummaryWindowBoundsSchema } from "@traycer/protocol/host/usage-analytics/schemas";

/**
 * The Task and Factory dashboard's work and message metrics.
 *
 * Every request object here is `.strict()`, nested filters included. A
 * filter an older peer stripped would answer an unfiltered count under the
 * filtered widget's label, so a new field is a new major, never a minor.
 */

const nonNegativeIntSchema = lazySchema(() => z.number().int().nonnegative());

/** `YYYY-MM-DD` in the request's time zone, the key `host.usage.summary` buckets by. */
const dayKeySchema = lazySchema(() => z.string().regex(/^\d{4}-\d{2}-\d{2}$/));

export const FACTORY_WORK_ITEM_KINDS = [
  "answer",
  "artifact",
  "pull_request",
  "review",
  "other",
] as const;
export const factoryWorkItemKindSchema = lazySchema(() =>
  z.enum(FACTORY_WORK_ITEM_KINDS),
);
export type FactoryWorkItemKind = z.infer<typeof factoryWorkItemKindSchema>;

/**
 * Where an accepted input came from, classified once at capture. A Monitor
 * trigger is `monitor` whatever carried it; a Worker–parent exchange is
 * `worker_parent` in either direction, ahead of its task scope; a row
 * without classified provenance stays `unknown`.
 */
export const FACTORY_MESSAGE_ORIGINS = [
  "human",
  "monitor",
  "a2a_external",
  "a2a_internal",
  "worker_parent",
  "unknown",
] as const;
export const factoryMessageOriginSchema = lazySchema(() =>
  z.enum(FACTORY_MESSAGE_ORIGINS),
);
export type FactoryMessageOrigin = z.infer<typeof factoryMessageOriginSchema>;

export const factoryTrafficSchema = lazySchema(() =>
  z.enum(["all", "external", "internal"]),
);
export type FactoryTraffic = z.infer<typeof factoryTrafficSchema>;

/** The origins each traffic choice admits. `unknown` is counted only under `all`. */
export const FACTORY_TRAFFIC_ORIGINS: Readonly<
  Record<FactoryTraffic, readonly FactoryMessageOrigin[]>
> = {
  all: FACTORY_MESSAGE_ORIGINS,
  external: ["human", "monitor", "a2a_external"],
  internal: ["a2a_internal", "worker_parent"],
};

/**
 * One work label: a typed reference under a reserved key (`github.pr`,
 * `linear.issue`, ...) or a custom key (`area`, `team/squad`). Bounded here
 * by shape only; the ledger canonicalizes and validates the content.
 */
export const factoryWorkLabelSchema = lazySchema(() =>
  z
    .object({
      key: z.string().min(1).max(128),
      value: z.string().min(1).max(300),
    })
    .strict(),
);
export type FactoryWorkLabel = z.infer<typeof factoryWorkLabelSchema>;

export const FACTORY_METRICS = [
  "messages.received",
  "work.firstDeliveries",
  "work.iterations",
  "work.iteratedItems",
  "work.defectRate",
  "work.openDefects",
] as const;
export const factoryMetricSchema = lazySchema(() => z.enum(FACTORY_METRICS));
export type FactoryMetric = z.infer<typeof factoryMetricSchema>;

export const factoryMetricBucketSchema = lazySchema(() =>
  z.enum(["total", "day"]),
);
export type FactoryMetricBucket = z.infer<typeof factoryMetricBucketSchema>;

export const FACTORY_WORK_LABEL_FILTER_MAX = 8;

export const factoryMetricFiltersSchema = lazySchema(() =>
  z
    .object({
      traffic: factoryTrafficSchema,
      origins: z
        .array(factoryMessageOriginSchema)
        .min(1)
        .max(FACTORY_MESSAGE_ORIGINS.length)
        .nullable(),
      kinds: z
        .array(factoryWorkItemKindSchema)
        .min(1)
        .max(FACTORY_WORK_ITEM_KINDS.length)
        .nullable(),
      labels: z
        .array(factoryWorkLabelSchema)
        .min(1)
        .max(FACTORY_WORK_LABEL_FILTER_MAX)
        .nullable(),
    })
    .strict(),
);
export type FactoryMetricFilters = z.infer<typeof factoryMetricFiltersSchema>;

function factoryMetricQueryFields() {
  return {
    metric: factoryMetricSchema,
    bucket: factoryMetricBucketSchema,
    groupBy: z.enum(["origin", "kind"]).nullable(),
    filters: factoryMetricFiltersSchema,
  };
}

interface FactoryMetricQueryShape {
  readonly metric: FactoryMetric;
  readonly groupBy: "origin" | "kind" | null;
  readonly filters: FactoryMetricFilters;
}

/**
 * Why a metric query cannot be answered as asked, or null. Messages group
 * and filter by origin and traffic, work by kind and label; a filter that
 * does not apply would otherwise be ignored and its widget would show an
 * unfiltered number. Shared with the ledger's validation of saved widgets.
 */
export function factoryMetricQueryIssue(
  query: FactoryMetricQueryShape,
): string | null {
  const { filters } = query;
  if (query.metric === "messages.received") {
    if (query.groupBy === "kind") return "messages group by origin only";
    if (filters.kinds !== null || filters.labels !== null) {
      return "messages take no kind or label filter";
    }
    const admitted = FACTORY_TRAFFIC_ORIGINS[filters.traffic];
    if (filters.origins?.some((origin) => !admitted.includes(origin))) {
      return `an origin outside ${filters.traffic} traffic`;
    }
    return null;
  }
  if (query.groupBy === "origin") return "work metrics group by kind only";
  if (filters.traffic !== "all" || filters.origins !== null) {
    return "work metrics take no traffic or origin filter";
  }
  return null;
}

function refineMetricQuery(
  query: FactoryMetricQueryShape,
  ctx: z.RefinementCtx,
): void {
  const issue = factoryMetricQueryIssue(query);
  if (issue !== null) ctx.addIssue({ code: "custom", message: issue });
}

/** A widget's metric query: what a saved `work` widget stores. */
export const factoryMetricQueryBodySchema = lazySchema(() =>
  z.object(factoryMetricQueryFields()).strict().superRefine(refineMetricQuery),
);
export type FactoryMetricQueryBody = z.infer<
  typeof factoryMetricQueryBodySchema
>;

export const FACTORY_METRICS_QUERIES_MAX = 12;

export const factoryMetricQuerySchema = lazySchema(() =>
  z
    .object({
      queryId: z.string().min(1).max(64),
      ...factoryMetricQueryFields(),
    })
    .strict()
    .superRefine(refineMetricQuery),
);
export type FactoryMetricQuery = z.infer<typeof factoryMetricQuerySchema>;

export const FACTORY_METRICS_WINDOW_DAYS_MAX = 366;

/**
 * `host.factory.metrics@1.0` request: one epic (a Task or a Factory), the
 * trailing `windowDays` local days in `timezone` resolved exactly as
 * `host.usage.summary` resolves them, and one query per widget.
 */
export const hostFactoryMetricsRequestSchema = lazySchema(() =>
  z
    .object({
      epicId: z.string().min(1).max(191),
      timezone: z.string().min(1).max(100),
      windowDays: z.number().int().min(1).max(FACTORY_METRICS_WINDOW_DAYS_MAX),
      queries: z
        .array(factoryMetricQuerySchema)
        .min(1)
        .max(FACTORY_METRICS_QUERIES_MAX),
    })
    .strict()
    .superRefine((request, ctx) => {
      const ids = new Set(request.queries.map((query) => query.queryId));
      if (ids.size !== request.queries.length) {
        ctx.addIssue({ code: "custom", message: "queryId must be unique" });
      }
    }),
);
export type HostFactoryMetricsRequest = z.infer<
  typeof hostFactoryMetricsRequestSchema
>;

export const factoryMetricRowSchema = lazySchema(() =>
  z.object({
    /** Set when the query buckets by day; null for `bucket: "total"`. */
    day: dayKeySchema.nullable(),
    /** The origin or kind when the query groups; null otherwise. */
    group: z.string().min(1).max(64).nullable(),
    count: nonNegativeIntSchema,
    /** `work.defectRate` only: the first deliveries of the same cohort. */
    denominator: nonNegativeIntSchema.nullable(),
  }),
);
export type FactoryMetricRow = z.infer<typeof factoryMetricRowSchema>;

/**
 * How current the analytics behind a result are. `lagging` says recorded
 * events are still waiting to reach analytics, so a low count may be late
 * rather than zero.
 */
export const factoryMetricFreshnessSchema = lazySchema(() =>
  z.object({
    ingestedThroughAt: nonNegativeIntSchema.nullable(),
    lagging: z.boolean(),
  }),
);
export type FactoryMetricFreshness = z.infer<
  typeof factoryMetricFreshnessSchema
>;

/**
 * - `not_offered`: this deployment keeps no analytics for the metric.
 * - `projection_failed`: analytics stopped accepting the metric's events;
 *   counts resume after the pending events replay.
 * - `restricted`: the viewer reads an environment's messages, and the
 *   chats they may not read could not be left out of the count.
 * - `temporarily_unavailable`: the read failed; retry.
 */
export const factoryMetricUnavailableReasonSchema = lazySchema(() =>
  z.enum([
    "not_offered",
    "projection_failed",
    "restricted",
    "temporarily_unavailable",
  ]),
);
export type FactoryMetricUnavailableReason = z.infer<
  typeof factoryMetricUnavailableReasonSchema
>;

const FACTORY_METRIC_ROWS_MAX =
  FACTORY_METRICS_WINDOW_DAYS_MAX * FACTORY_MESSAGE_ORIGINS.length;

export const factoryMetricResultSchema = lazySchema(() =>
  z.discriminatedUnion("status", [
    z.object({
      queryId: z.string().min(1).max(64),
      status: z.literal("ok"),
      /** Non-zero cells only, sorted by day then group. */
      rows: z.array(factoryMetricRowSchema).max(FACTORY_METRIC_ROWS_MAX),
      total: z.object({
        count: nonNegativeIntSchema,
        denominator: nonNegativeIntSchema.nullable(),
      }),
      freshness: factoryMetricFreshnessSchema,
      /** Messages only: the earliest classified capture; older days are not covered. */
      captureFromAt: nonNegativeIntSchema.nullable(),
    }),
    z.object({
      queryId: z.string().min(1).max(64),
      status: z.literal("unavailable"),
      reason: factoryMetricUnavailableReasonSchema,
    }),
  ]),
);
export type FactoryMetricResult = z.infer<typeof factoryMetricResultSchema>;

/** Results in request order, one per query. */
export const hostFactoryMetricsResponseSchema = lazySchema(() =>
  z.object({
    epicId: z.string().min(1).max(191),
    window: usageSummaryWindowBoundsSchema,
    /** Defect counts are as of this instant. */
    asOfAt: nonNegativeIntSchema,
    results: z
      .array(factoryMetricResultSchema)
      .max(FACTORY_METRICS_QUERIES_MAX),
  }),
);
export type HostFactoryMetricsResponse = z.infer<
  typeof hostFactoryMetricsResponseSchema
>;
