import { z } from "zod";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";
import {
  factoryMetricBucketSchema,
  factoryWorkItemKindSchema,
  factoryWorkLabelSchema,
  FACTORY_WORK_ITEM_KINDS,
  FACTORY_WORK_LABEL_FILTER_MAX,
} from "@traycer/protocol/host/factory-dashboard/schemas";
import {
  factoryCustomWidgetVariant,
  factoryWidgetFields,
  factoryWorkWidgetVariant,
  FACTORY_ITEMS_WIDGET_LIMIT_MAX,
  type FactoryWidget,
} from "@traycer/protocol/host/factory-dashboard/widgets";

/**
 * A widget on any tab of a `@2` dashboard. `work` and `custom` are `@1`'s.
 * `usage` and `items` read more than they did in `@1`, and `agents`,
 * `sandboxes` and `summary` are ready-made lists and cards: an agent places
 * them and sets their columns, order and rows, and never queries their data.
 *
 * Queries are `.strict()`, as in `@1`.
 */

export const FACTORY_USAGE_WIDGET_METRICS = [
  "usage.cost",
  "usage.tokens",
  "usage.turns",
  "usage.output",
  "usage.cacheSavings",
] as const;

/**
 * `host.usage.summary` for the whole task. A stat reads `bucket: "total"`,
 * a time series `bucket: "day"`.
 */
export const factoryUsageWidgetQuerySchemaV2 = lazySchema(() =>
  z
    .object({
      metric: z.enum(FACTORY_USAGE_WIDGET_METRICS),
      bucket: factoryMetricBucketSchema,
      groupBy: z.enum(["harness", "model"]).nullable(),
    })
    .strict(),
);
export type FactoryUsageWidgetQueryV2 = z.infer<
  typeof factoryUsageWidgetQuerySchemaV2
>;

export const FACTORY_ITEMS_WIDGET_COLUMNS = [
  "agent",
  "revisions",
  "openDefects",
  "delivered",
] as const;
export type FactoryItemsWidgetColumn =
  (typeof FACTORY_ITEMS_WIDGET_COLUMNS)[number];

/**
 * What `@1`'s recent work table draws beside the item: producer, iterations
 * and defect reports. A `@1` items widget reads as these columns, by last
 * update, unfiltered by state.
 */
const FACTORY_ITEMS_WIDGET_COLUMNS_V1: readonly FactoryItemsWidgetColumn[] = [
  "agent",
  "revisions",
  "openDefects",
];

export const FACTORY_WORK_ITEM_STATES = [
  "revised",
  "open_defect",
  "fixed_defect",
] as const;
export const factoryWorkItemStateSchema = lazySchema(() =>
  z.enum(FACTORY_WORK_ITEM_STATES),
);
export type FactoryWorkItemState = z.infer<typeof factoryWorkItemStateSchema>;

function uniqueColumns<const Column extends string>(
  columns: readonly [Column, ...Column[]],
) {
  return z
    .array(z.enum(columns))
    .min(1)
    .max(columns.length)
    .refine((list) => new Set(list).size === list.length, {
      message: "a column listed twice",
    });
}

/**
 * The work list, `host.work.items.list@2`. `sortBy` is the list's `basis`;
 * `state` its filter. A table lists the rows; a stat shows how many there
 * are, the list's `counts` for `state` (`all` when null), so a click opens
 * the list with that filter.
 */
export const factoryItemsWidgetQuerySchemaV2 = lazySchema(() =>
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
      columns: uniqueColumns(FACTORY_ITEMS_WIDGET_COLUMNS),
      sortBy: z.enum(["delivered", "updated"]),
      state: factoryWorkItemStateSchema.nullable(),
    })
    .strict(),
);
export type FactoryItemsWidgetQueryV2 = z.infer<
  typeof factoryItemsWidgetQuerySchemaV2
>;

export const FACTORY_AGENTS_WIDGET_COLUMNS = [
  "delivered",
  "revised",
  "openDefects",
  "turns",
  "tokens",
  "costByDay",
  "cost",
  "costPerDelivery",
] as const;
export type FactoryAgentsWidgetColumn =
  (typeof FACTORY_AGENTS_WIDGET_COLUMNS)[number];

export const FACTORY_AGENTS_WIDGET_COLUMNS_MAX = 6;
export const FACTORY_AGENTS_WIDGET_LIMIT_MAX = 50;

/**
 * Bots and threads of the task, `host.work.agents`, workers counted into
 * theirs. `attention` puts agents that need the person first, then sorts by
 * cost.
 */
export const factoryAgentsWidgetQuerySchema = lazySchema(() =>
  z
    .object({
      columns: uniqueColumns(FACTORY_AGENTS_WIDGET_COLUMNS).max(
        FACTORY_AGENTS_WIDGET_COLUMNS_MAX,
      ),
      sortBy: z.enum([
        "attention",
        "delivered",
        "revised",
        "openDefects",
        "turns",
        "tokens",
        "cost",
        "costPerDelivery",
      ]),
      limit: z.number().int().min(1).max(FACTORY_AGENTS_WIDGET_LIMIT_MAX),
    })
    .strict(),
);
export type FactoryAgentsWidgetQuery = z.infer<
  typeof factoryAgentsWidgetQuerySchema
>;

export const FACTORY_SANDBOXES_WIDGET_LIMIT_MAX = 50;

/**
 * The task's charged sandboxes, `host.usage.sandboxSummary@2`. A stat is one
 * line with the total that opens the list; a table is the list.
 */
export const factorySandboxesWidgetQuerySchema = lazySchema(() =>
  z
    .object({
      sortBy: z.enum(["charge", "awake"]),
      limit: z.number().int().min(1).max(FACTORY_SANDBOXES_WIDGET_LIMIT_MAX),
    })
    .strict(),
);
export type FactorySandboxesWidgetQuery = z.infer<
  typeof factorySandboxesWidgetQuerySchema
>;

/** One of Overview's two cards: the work or the usage of the period. */
export const factorySummaryWidgetQuerySchema = lazySchema(() =>
  z.object({ of: z.enum(["work", "usage"]) }).strict(),
);
export type FactorySummaryWidgetQuery = z.infer<
  typeof factorySummaryWidgetQuerySchema
>;

export const FACTORY_WIDGET_SOURCES_V2 = [
  "work",
  "usage",
  "items",
  "custom",
  "agents",
  "sandboxes",
  "summary",
] as const;
export type FactoryWidgetSourceV2 = (typeof FACTORY_WIDGET_SOURCES_V2)[number];

export const factoryWidgetSchemaV2 = lazySchema(() =>
  z.discriminatedUnion("source", [
    factoryWorkWidgetVariant(),
    z
      .object({
        ...factoryWidgetFields(),
        source: z.literal("usage"),
        query: factoryUsageWidgetQuerySchemaV2,
      })
      .superRefine((widget, ctx) => {
        const bucket =
          widget.visualization === "stat"
            ? "total"
            : widget.visualization === "timeseries"
              ? "day"
              : null;
        if (bucket !== null && widget.query.bucket !== bucket) {
          ctx.addIssue({
            code: "custom",
            message: `a usage ${widget.visualization} reads bucket ${bucket}`,
            path: ["query", "bucket"],
          });
        }
      }),
    z.object({
      ...factoryWidgetFields(),
      source: z.literal("items"),
      query: factoryItemsWidgetQuerySchemaV2,
      visualization: z.enum(["table", "stat"]),
    }),
    factoryCustomWidgetVariant(),
    z.object({
      ...factoryWidgetFields(),
      source: z.literal("agents"),
      query: factoryAgentsWidgetQuerySchema,
      visualization: z.literal("table"),
    }),
    z.object({
      ...factoryWidgetFields(),
      source: z.literal("sandboxes"),
      query: factorySandboxesWidgetQuerySchema,
      visualization: z.enum(["table", "stat"]),
    }),
    z.object({
      ...factoryWidgetFields(),
      source: z.literal("summary"),
      query: factorySummaryWidgetQuerySchema,
      visualization: z.literal("stat"),
    }),
  ]),
);
export type FactoryWidgetV2 = z.infer<typeof factoryWidgetSchemaV2>;

const KNOWN_SOURCES: ReadonlySet<string> = new Set(FACTORY_WIDGET_SOURCES_V2);

/**
 * A widget from a newer writer, whose source this reader does not know. It
 * parses so its list can be read, and the list then leaves it out. A widget
 * of a known source that does not parse still fails its list: dropping it
 * would hide a defect behind a missing chart.
 */
const unknownSourceWidgetSchema = lazySchema(() =>
  z.looseObject({
    source: z
      .string()
      .refine((source) => !KNOWN_SOURCES.has(source), "a known source"),
  }),
);

export function isKnownFactoryWidgetV2(
  widget: FactoryWidgetV2 | { source: string },
): widget is FactoryWidgetV2 {
  return KNOWN_SOURCES.has(widget.source);
}

/**
 * One widget as a reader receives it: a `@2` widget, or one of a source it
 * does not know, which the reader then leaves out with
 * `isKnownFactoryWidgetV2`.
 */
export const factoryWidgetReadSchemaV2 = lazySchema(() =>
  z.union([factoryWidgetSchemaV2, unknownSourceWidgetSchema]),
);

/**
 * How many widgets a reader takes in one list of a tab. Above the
 * `FACTORY_DASHBOARD_WIDGETS_MAX` a person or an agent may save
 * (`too_many_widgets`): a Work tab saved before tabs keeps its overrides of
 * defaults Work no longer has, and can resolve to more.
 */
export const FACTORY_DASHBOARD_WIDGETS_READ_MAX = 40;

/**
 * A tab's widgets as a reader receives them. A widget whose source this
 * reader does not know is left out on its own; the rest of the tab parses.
 * Writers validate with `factoryWidgetSchemaV2`.
 */
export const factoryWidgetListSchemaV2 = lazySchema(() =>
  z
    .array(factoryWidgetReadSchemaV2)
    .max(FACTORY_DASHBOARD_WIDGETS_READ_MAX)
    .transform((widgets) => widgets.filter(isKnownFactoryWidgetV2)),
);

/** `factoryWidgetListSchemaV2` keyed by widget id: a tab's saved overrides. */
export const factoryWidgetRecordSchemaV2 = lazySchema(() =>
  z.record(z.string(), factoryWidgetReadSchemaV2).transform((widgets) => {
    const known: Record<string, FactoryWidgetV2> = {};
    for (const [widgetId, widget] of Object.entries(widgets)) {
      if (isKnownFactoryWidgetV2(widget)) known[widgetId] = widget;
    }
    return known;
  }),
);

/**
 * A `@1` widget as `@2` reads it. An items table keeps today's columns and
 * order; every other widget is the same.
 */
export function factoryWidgetV2FromV1(widget: FactoryWidget): FactoryWidgetV2 {
  switch (widget.source) {
    case "items":
      return {
        ...widget,
        visualization: "table",
        query: {
          ...widget.query,
          columns: [...FACTORY_ITEMS_WIDGET_COLUMNS_V1],
          sortBy: "updated",
          state: null,
        },
      };
    case "work":
    case "usage":
    case "custom":
      return widget;
  }
}

/**
 * A `@2` widget as `@1` can draw it, or null when it cannot: a source `@1`
 * does not know, a usage metric it lacks, or an items widget filtered by
 * state or drawn as a stat, which `@1` would show unfiltered under its title.
 */
export function factoryWidgetV1FromV2(
  widget: FactoryWidgetV2,
): FactoryWidget | null {
  switch (widget.source) {
    case "work":
    case "custom":
      return widget;
    case "usage": {
      const { metric } = widget.query;
      if (metric === "usage.output" || metric === "usage.cacheSavings") {
        return null;
      }
      return { ...widget, query: { ...widget.query, metric } };
    }
    case "items": {
      if (widget.visualization !== "table" || widget.query.state !== null) {
        return null;
      }
      const { kinds, labels, limit, sortBy } = widget.query;
      // `@1` lists by last update, which a title given to a list by delivery
      // would misname; its default title says what it shows there.
      return {
        ...widget,
        title: sortBy === "delivered" ? null : widget.title,
        query: { kinds, labels, limit },
      };
    }
    case "agents":
    case "sandboxes":
    case "summary":
      return null;
  }
}
