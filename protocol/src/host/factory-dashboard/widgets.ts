import { z } from "zod";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";
import { factoryCustomMetricQuerySchema } from "@traycer/protocol/host/factory-dashboard/custom-metrics";
import {
  factoryMetricBucketSchema,
  factoryMetricQueryBodySchema,
  factoryWorkItemKindSchema,
  factoryWorkLabelSchema,
  FACTORY_WORK_ITEM_KINDS,
  FACTORY_WORK_LABEL_FILTER_MAX,
} from "@traycer/protocol/host/factory-dashboard/schemas";

/**
 * One widget of a Task or Factory dashboard. Every Task and Factory inherits
 * {@link DEFAULT_FACTORY_DASHBOARD_WIDGETS}; a Bot's saved override replaces
 * a widget by id. The ledger validates saved widgets with this schema, and
 * the client renders the effective list it reads back.
 *
 * Queries are `.strict()` for the reason the metrics request is: a query
 * field an older peer stripped would draw an unfiltered chart under the
 * filtered widget.
 */

export const factoryWidgetIdSchema = lazySchema(() =>
  z.string().regex(/^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/),
);

export const factoryWidgetVisualizationSchema = lazySchema(() =>
  z.enum(["stat", "bars", "share", "timeseries", "table"]),
);
export type FactoryWidgetVisualization = z.infer<
  typeof factoryWidgetVisualizationSchema
>;

/** Position in a four-column grid, ascending `order`. */
export const factoryWidgetLayoutSchema = lazySchema(() =>
  z.object({
    order: z.number().int().min(0).max(1000),
    span: z.union([z.literal(1), z.literal(2), z.literal(4)]),
    hidden: z.boolean(),
  }),
);
export type FactoryWidgetLayout = z.infer<typeof factoryWidgetLayoutSchema>;

/**
 * A usage widget reads `host.usage.summary` for the whole epic. It carries
 * no work filter: a label narrows work, never the epic's cost.
 */
export const factoryUsageWidgetQuerySchema = lazySchema(() =>
  z
    .object({
      metric: z.enum(["usage.cost", "usage.tokens", "usage.turns"]),
      bucket: factoryMetricBucketSchema,
      groupBy: z.enum(["harness", "model"]).nullable(),
    })
    .strict(),
);
export type FactoryUsageWidgetQuery = z.infer<
  typeof factoryUsageWidgetQuerySchema
>;

export const FACTORY_ITEMS_WIDGET_LIMIT_MAX = 50;

/** The recent work table: `host.work.items.list`. */
export const factoryItemsWidgetQuerySchema = lazySchema(() =>
  z
    .object({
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
      limit: z.number().int().min(1).max(FACTORY_ITEMS_WIDGET_LIMIT_MAX),
    })
    .strict(),
);
export type FactoryItemsWidgetQuery = z.infer<
  typeof factoryItemsWidgetQuerySchema
>;

export function factoryWidgetFields() {
  return {
    widgetId: factoryWidgetIdSchema,
    /** Null shows the widget's default title. */
    title: z.string().min(1).max(80).nullable(),
    visualization: factoryWidgetVisualizationSchema,
    layout: factoryWidgetLayoutSchema,
  };
}

/** A `work` widget, the same in `@1` and `@2`. */
export function factoryWorkWidgetVariant() {
  return z
    .object({
      ...factoryWidgetFields(),
      source: z.literal("work"),
      query: factoryMetricQueryBodySchema,
    })
    .refine(
      (widget) =>
        widget.visualization !== "timeseries" || widget.query.bucket === "day",
      {
        message: "a work time series needs bucket day",
        path: ["query", "bucket"],
      },
    );
}

/**
 * One pinned custom metric version, `host.factory.metrics.custom`, the same
 * in `@1` and `@2`. A stat draws the window total, a timeseries one point a
 * day.
 */
export function factoryCustomWidgetVariant() {
  return z
    .object({
      ...factoryWidgetFields(),
      source: z.literal("custom"),
      query: factoryCustomMetricQuerySchema,
      visualization: z.enum(["stat", "timeseries"]),
    })
    .superRefine((widget, ctx) => {
      const bucket = widget.visualization === "stat" ? "total" : "day";
      if (widget.query.bucket !== bucket) {
        ctx.addIssue({
          code: "custom",
          message: `a custom ${widget.visualization} reads bucket ${bucket}`,
          path: ["query", "bucket"],
        });
      }
    });
}

/** `@1`'s widget. Frozen: `@2` widgets are `factoryWidgetSchemaV2`. */
export const factoryWidgetSchema = lazySchema(() =>
  z.discriminatedUnion("source", [
    factoryWorkWidgetVariant(),
    z.object({
      ...factoryWidgetFields(),
      source: z.literal("usage"),
      query: factoryUsageWidgetQuerySchema,
    }),
    z.object({
      ...factoryWidgetFields(),
      source: z.literal("items"),
      query: factoryItemsWidgetQuerySchema,
    }),
    factoryCustomWidgetVariant(),
  ]),
);
export type FactoryWidget = z.infer<typeof factoryWidgetSchema>;
export type FactoryCustomMetricWidget = Extract<
  FactoryWidget,
  { source: "custom" }
>;

export const FACTORY_DASHBOARD_WIDGETS_MAX = 28;

/** What every Task and Factory inherits, in layout order. */
export const DEFAULT_FACTORY_DASHBOARD_WIDGETS: readonly FactoryWidget[] = [
  {
    widgetId: "headlineDeliveries",
    title: null,
    source: "work",
    query: {
      metric: "work.firstDeliveries",
      per: null,
      bucket: "total",
      groupBy: null,
      filters: { traffic: "all", origins: null, kinds: null, labels: null },
    },
    visualization: "stat",
    layout: { order: 0, span: 1, hidden: false },
  },
  {
    widgetId: "costPerDelivery",
    title: "Cost per delivery",
    source: "work",
    query: {
      metric: "usage.cost",
      per: "work.firstDeliveries",
      bucket: "total",
      groupBy: null,
      filters: { traffic: "all", origins: null, kinds: null, labels: null },
    },
    visualization: "stat",
    layout: { order: 1, span: 1, hidden: false },
  },
  {
    widgetId: "headlineDefectRate",
    title: "Defect rate",
    source: "work",
    query: {
      metric: "work.defectRate",
      per: null,
      bucket: "total",
      groupBy: null,
      filters: { traffic: "all", origins: null, kinds: null, labels: null },
    },
    visualization: "stat",
    layout: { order: 2, span: 1, hidden: false },
  },
  {
    widgetId: "revisedItems",
    title: null,
    source: "work",
    query: {
      metric: "work.iteratedItems",
      per: null,
      bucket: "total",
      groupBy: null,
      filters: { traffic: "all", origins: null, kinds: null, labels: null },
    },
    visualization: "stat",
    layout: { order: 3, span: 1, hidden: false },
  },
  {
    widgetId: "inputs",
    title: null,
    source: "work",
    query: {
      metric: "messages.received",
      per: null,
      bucket: "total",
      groupBy: "origin",
      filters: {
        traffic: "external",
        origins: null,
        kinds: null,
        labels: null,
      },
    },
    visualization: "stat",
    layout: { order: 4, span: 1, hidden: true },
  },
  {
    widgetId: "deliveriesByKind",
    title: null,
    source: "work",
    query: {
      metric: "work.firstDeliveries",
      per: null,
      bucket: "total",
      groupBy: "kind",
      filters: { traffic: "all", origins: null, kinds: null, labels: null },
    },
    visualization: "bars",
    layout: { order: 5, span: 2, hidden: false },
  },
  {
    widgetId: "defectRate",
    title: null,
    source: "work",
    query: {
      metric: "work.defectRate",
      per: null,
      bucket: "total",
      groupBy: "kind",
      filters: { traffic: "all", origins: null, kinds: null, labels: null },
    },
    visualization: "bars",
    layout: { order: 6, span: 2, hidden: false },
  },
  {
    widgetId: "firstDeliveries",
    title: "Daily deliveries",
    source: "work",
    query: {
      metric: "work.firstDeliveries",
      per: null,
      bucket: "day",
      groupBy: "kind",
      filters: { traffic: "all", origins: null, kinds: null, labels: null },
    },
    visualization: "timeseries",
    layout: { order: 7, span: 4, hidden: false },
  },
  {
    widgetId: "usage",
    title: null,
    source: "usage",
    query: { metric: "usage.cost", bucket: "day", groupBy: null },
    visualization: "timeseries",
    layout: { order: 8, span: 4, hidden: false },
  },
  {
    widgetId: "recentWork",
    title: null,
    source: "items",
    query: { kinds: null, labels: null, limit: 10 },
    visualization: "table",
    layout: { order: 9, span: 4, hidden: false },
  },
  {
    widgetId: "messages",
    title: null,
    source: "work",
    query: {
      metric: "messages.received",
      per: null,
      bucket: "total",
      groupBy: "origin",
      filters: {
        traffic: "external",
        origins: null,
        kinds: null,
        labels: null,
      },
    },
    visualization: "bars",
    layout: { order: 10, span: 4, hidden: false },
  },
  {
    widgetId: "iterations",
    title: null,
    source: "work",
    query: {
      metric: "work.iterations",
      per: null,
      bucket: "total",
      groupBy: null,
      filters: { traffic: "all", origins: null, kinds: null, labels: null },
    },
    visualization: "stat",
    layout: { order: 11, span: 1, hidden: true },
  },
];
