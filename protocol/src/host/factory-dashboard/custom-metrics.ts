import { z } from "zod";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";
import {
  factoryMetricBucketSchema,
  factoryWorkLabelSchema,
  FACTORY_METRICS_WINDOW_DAYS_MAX,
  FACTORY_WORK_LABEL_FILTER_MAX,
} from "@traycer/protocol/host/factory-dashboard/schemas";
import { usageSummaryWindowBoundsSchema } from "@traycer/protocol/host/usage-analytics/schemas";

/**
 * A Factory's own metrics: a Bot defines one, a Monitor script or a Bot
 * publishes observations of it, and a dashboard widget pinned to one version
 * charts it. Scope is always one Task or Factory; the dashboard's work
 * filters never apply.
 *
 * The server validates every observation against its definition (bounds,
 * kind, labels as declared dimensions); `factoryCustomObservationIssue` is
 * the same rule, for a caller that wants to refuse early.
 */

const nonNegativeIntSchema = lazySchema(() => z.number().int().nonnegative());

export const FACTORY_CUSTOM_METRIC_KINDS = [
  "count",
  "gauge",
  "duration",
  "ratio",
] as const;
/**
 * How observations combine over a day or the window:
 * - `count`: the sum of non-negative integers.
 * - `gauge`: the last value observed.
 * - `duration`: the mean of non-negative values.
 * - `ratio`: summed numerators over summed denominators, 0..1.
 */
export const factoryCustomMetricKindSchema = lazySchema(() =>
  z.enum(FACTORY_CUSTOM_METRIC_KINDS),
);
export type FactoryCustomMetricKind = z.infer<
  typeof factoryCustomMetricKindSchema
>;

export const FACTORY_CUSTOM_TARGET_DIRECTIONS = [
  "at_least",
  "at_most",
] as const;

/** A lowercase machine key that never changes once defined. */
export const FACTORY_CUSTOM_METRIC_NAME_PATTERN = /^[a-z][a-z0-9_.-]{0,63}$/;
export const factoryCustomMetricNameSchema = lazySchema(() =>
  z.string().regex(FACTORY_CUSTOM_METRIC_NAME_PATTERN),
);

export const factoryCustomMetricVersionSchema = lazySchema(() =>
  z.number().int().min(1).max(1_000_000),
);

export const FACTORY_CUSTOM_DIMENSIONS_MAX = FACTORY_WORK_LABEL_FILTER_MAX;
/** The largest magnitude any value, denominator or target may take. */
export const FACTORY_CUSTOM_VALUE_MAX = 1e12;

const boundedNumberSchema = lazySchema(() =>
  z
    .number()
    .finite()
    .min(-FACTORY_CUSTOM_VALUE_MAX)
    .max(FACTORY_CUSTOM_VALUE_MAX),
);

/**
 * One immutable version of a metric. Changing anything defines the next
 * version, by compare-and-swap on the current one; widgets stay pinned to
 * the version they chart.
 */
export const factoryCustomMetricDefinitionSchema = lazySchema(() =>
  z
    .object({
      name: factoryCustomMetricNameSchema,
      version: factoryCustomMetricVersionSchema,
      description: z.string().max(500),
      /** Shown beside values, e.g. `tickets`, `ms`; empty for none. */
      unit: z.string().max(32),
      kind: factoryCustomMetricKindSchema,
      /** The label keys an observation may carry, and a widget may filter by. */
      dimensions: z
        .array(factoryWorkLabelSchema.shape.key)
        .max(FACTORY_CUSTOM_DIMENSIONS_MAX),
      target: z
        .object({
          direction: z.enum(FACTORY_CUSTOM_TARGET_DIRECTIONS),
          value: boundedNumberSchema,
        })
        .strict()
        .nullable(),
    })
    .strict()
    .superRefine((definition, ctx) => {
      if (
        new Set(definition.dimensions).size !== definition.dimensions.length
      ) {
        ctx.addIssue({ code: "custom", message: "a dimension listed twice" });
      }
      const target = definition.target?.value;
      if (target === undefined) return;
      if (definition.kind === "ratio" && (target < 0 || target > 1)) {
        ctx.addIssue({ code: "custom", message: "a ratio target is 0..1" });
      }
      if (
        (definition.kind === "count" || definition.kind === "duration") &&
        target < 0
      ) {
        ctx.addIssue({
          code: "custom",
          message: `a ${definition.kind} target is not negative`,
        });
      }
    }),
);
export type FactoryCustomMetricDefinition = z.infer<
  typeof factoryCustomMetricDefinitionSchema
>;

/**
 * One measurement. `key` is the source's stable identity for it (for
 * example `PAY-123/triage`): publishing the same key again for the same
 * metric version counts once, and a repeat with a different value is
 * refused. For a ratio, `value` is the numerator.
 */
export const factoryCustomObservationSchema = lazySchema(() =>
  z
    .object({
      name: factoryCustomMetricNameSchema,
      version: factoryCustomMetricVersionSchema,
      key: z.string().min(1).max(191),
      occurredAt: nonNegativeIntSchema,
      labels: z
        .array(factoryWorkLabelSchema)
        .max(FACTORY_CUSTOM_DIMENSIONS_MAX),
      value: boundedNumberSchema,
      denominator: boundedNumberSchema.nullable(),
    })
    .strict(),
);
export type FactoryCustomObservation = z.infer<
  typeof factoryCustomObservationSchema
>;

/**
 * Why `observation` cannot be recorded against `definition`, or null: the
 * kind's bounds, and labels only under the definition's dimensions, each at
 * most once. Label values are canonicalized by the server.
 */
export function factoryCustomObservationIssue(
  definition: FactoryCustomMetricDefinition,
  observation: FactoryCustomObservation,
): string | null {
  if (
    observation.name !== definition.name ||
    observation.version !== definition.version
  ) {
    return "the observation names another metric version";
  }
  const keys = observation.labels.map((label) => label.key);
  if (new Set(keys).size !== keys.length) return "a label key given twice";
  const undeclared = keys.find((key) => !definition.dimensions.includes(key));
  if (undeclared !== undefined) {
    return `label ${undeclared} is not a dimension of ${definition.name}`;
  }
  const { value, denominator } = observation;
  if (definition.kind === "ratio") {
    if (denominator === null || denominator <= 0) {
      return "a ratio needs a positive denominator";
    }
    if (value < 0 || value > denominator) {
      return "a ratio's numerator is 0..denominator";
    }
    return null;
  }
  if (denominator !== null) return `a ${definition.kind} takes no denominator`;
  if (definition.kind === "count" && (!Number.isInteger(value) || value < 0)) {
    return "a count is a non-negative integer";
  }
  if (definition.kind === "duration" && value < 0) {
    return "a duration is not negative";
  }
  return null;
}

/** A widget's query: one pinned metric version, optionally narrowed by its dimensions. */
export const factoryCustomMetricQuerySchema = lazySchema(() =>
  z
    .object({
      name: factoryCustomMetricNameSchema,
      version: factoryCustomMetricVersionSchema,
      bucket: factoryMetricBucketSchema,
      /** ANDed; keys must be dimensions of the version. */
      labels: z
        .array(factoryWorkLabelSchema)
        .min(1)
        .max(FACTORY_CUSTOM_DIMENSIONS_MAX)
        .nullable(),
    })
    .strict(),
);
export type FactoryCustomMetricQuery = z.infer<
  typeof factoryCustomMetricQuerySchema
>;

export const FACTORY_CUSTOM_OBSERVATIONS_MAX = 100;

/**
 * `host.factory.metrics.publish@1.0`: record observations for the epic. The
 * batch is applied whole or refused whole; a key already recorded with the
 * same observation replays.
 */
export const hostFactoryMetricsPublishRequestSchema = lazySchema(() =>
  z
    .object({
      epicId: z.string().min(1).max(191),
      observations: z
        .array(factoryCustomObservationSchema)
        .min(1)
        .max(FACTORY_CUSTOM_OBSERVATIONS_MAX),
    })
    .strict()
    .superRefine((request, ctx) => {
      const identities = new Set(
        request.observations.map((observation) =>
          JSON.stringify([
            observation.name,
            observation.version,
            observation.key,
          ]),
        ),
      );
      if (identities.size !== request.observations.length) {
        ctx.addIssue({ code: "custom", message: "a key published twice" });
      }
    }),
);
export type HostFactoryMetricsPublishRequest = z.infer<
  typeof hostFactoryMetricsPublishRequestSchema
>;

/** One outcome per observation, in request order. */
export const hostFactoryMetricsPublishResponseSchema = lazySchema(() =>
  z.object({
    outcomes: z
      .array(z.enum(["applied", "replayed"]))
      .max(FACTORY_CUSTOM_OBSERVATIONS_MAX),
  }),
);
export type HostFactoryMetricsPublishResponse = z.infer<
  typeof hostFactoryMetricsPublishResponseSchema
>;

/** `host.factory.metrics.custom@1.0`: one custom widget's series. */
export const hostFactoryMetricsCustomRequestSchema = lazySchema(() =>
  z
    .object({
      epicId: z.string().min(1).max(191),
      timezone: z.string().min(1).max(100),
      windowDays: z.number().int().min(1).max(FACTORY_METRICS_WINDOW_DAYS_MAX),
      query: factoryCustomMetricQuerySchema,
    })
    .strict(),
);
export type HostFactoryMetricsCustomRequest = z.infer<
  typeof hostFactoryMetricsCustomRequestSchema
>;

/**
 * One point per day of the window (`bucket: "day"`, dense, day 0 the oldest)
 * or exactly one at `dayIndex` 0 (`bucket: "total"`). `value` is the kind's
 * aggregate, null with no samples; for a ratio it is the ratio and
 * `denominator` the summed denominators, null for every other kind.
 */
export const factoryCustomMetricPointSchema = lazySchema(() =>
  z.object({
    dayIndex: z
      .number()
      .int()
      .min(0)
      .max(FACTORY_METRICS_WINDOW_DAYS_MAX - 1),
    value: z.number().finite().nullable(),
    samples: nonNegativeIntSchema,
    denominator: z.number().finite().nullable(),
  }),
);
export type FactoryCustomMetricPoint = z.infer<
  typeof factoryCustomMetricPointSchema
>;

/** What the analytics reader answers for one query. */
export const factoryCustomMetricSeriesSchema = lazySchema(() =>
  z.object({
    definition: factoryCustomMetricDefinitionSchema,
    points: z
      .array(factoryCustomMetricPointSchema)
      .max(FACTORY_METRICS_WINDOW_DAYS_MAX),
    /** The newest matching observation in the window, after the label filter. */
    lastObservedAt: nonNegativeIntSchema.nullable(),
    /** Published observations are still waiting to reach analytics. */
    lagging: z.boolean(),
  }),
);
export type FactoryCustomMetricSeries = z.infer<
  typeof factoryCustomMetricSeriesSchema
>;

/** The series with the window the server resolved, so day labels need no clock. */
export const hostFactoryMetricsCustomResponseSchema = lazySchema(() =>
  factoryCustomMetricSeriesSchema.extend({
    window: usageSummaryWindowBoundsSchema,
  }),
);
export type HostFactoryMetricsCustomResponse = z.infer<
  typeof hostFactoryMetricsCustomResponseSchema
>;
