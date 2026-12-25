import { z } from "zod";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";
import {
  factoryWorkItemKindSchema,
  factoryWorkLabelSchema,
  FACTORY_METRICS_WINDOW_DAYS_MAX,
  FACTORY_WORK_ITEM_KINDS,
  FACTORY_WORK_LABEL_FILTER_MAX,
} from "@traycer/protocol/host/factory-dashboard/schemas";
import { FACTORY_ITEMS_WIDGET_LIMIT_MAX } from "@traycer/protocol/host/factory-dashboard/widgets";
import { factoryWorkItemStateSchema } from "@traycer/protocol/host/factory-dashboard/widgets-v2";

/**
 * The work ledger's reads for the dashboard: `host.work.items.list`,
 * `.attention` and `.read`. They read the ledger itself, not analytics, so
 * they answer while analytics is behind. The ledger's wire is the source of
 * truth; these mirror what it returns, since the protocol cannot import the
 * internal package that declares it.
 */

const nonNegativeIntSchema = lazySchema(() => z.number().int().nonnegative());

export const workItemStatusSchema = lazySchema(() =>
  z.enum(["draft", "delivered", "revising", "recalled"]),
);
export type WorkItemStatus = z.infer<typeof workItemStatusSchema>;

export const workItemQualitySchema = lazySchema(() =>
  z.enum(["none", "reported", "confirmed_open", "resolved", "dismissed"]),
);
export type WorkItemQuality = z.infer<typeof workItemQualitySchema>;

/** What a delivery or transition points at. */
export const workItemRefSchema = lazySchema(() =>
  z.discriminatedUnion("type", [
    z.object({ type: z.literal("label"), label: factoryWorkLabelSchema }),
    z.object({
      type: z.literal("message"),
      messageId: z.string().min(1).max(191),
    }),
    z.object({
      type: z.literal("artifact"),
      path: z.string().min(1).max(1024),
    }),
    z.object({
      type: z.literal("commit"),
      /** `owner/repo` on github.com, `host/owner/repo` elsewhere. */
      repo: z.string().min(1).max(300),
      sha: z.string().min(1).max(64),
    }),
    z.object({ type: z.literal("url"), url: z.string().min(1).max(2048) }),
  ]),
);
export type WorkItemRef = z.infer<typeof workItemRefSchema>;

export const WORK_ITEM_LABELS_MAX = 32;

export const workItemSummarySchema = lazySchema(() =>
  z.object({
    itemId: z.string().min(1).max(191),
    version: nonNegativeIntSchema,
    kind: factoryWorkItemKindSchema,
    title: z.string().min(1).max(200),
    purpose: z.string().max(2000).nullable(),
    /**
     * Ids only. A name is drawn with `epic.getChatTitle`, which applies the
     * viewer's chat visibility; a private chat's title never rides this list.
     */
    producer: z.object({
      epicId: z.string().min(1).max(191),
      botId: z.string().min(1).max(191).nullable(),
      agentId: z.string().min(1).max(191).nullable(),
      agentKind: z.enum(["bot", "thread", "worker", "person"]),
    }),
    status: workItemStatusSchema,
    labels: z.array(factoryWorkLabelSchema).max(WORK_ITEM_LABELS_MAX),
    result: workItemRefSchema.nullable(),
    createdAt: nonNegativeIntSchema,
    updatedAt: nonNegativeIntSchema,
    firstDeliveredAt: nonNegativeIntSchema.nullable(),
    iterationCount: nonNegativeIntSchema,
    reports: z.object({
      pending: nonNegativeIntSchema,
      confirmedOpen: nonNegativeIntSchema,
      resolved: nonNegativeIntSchema,
      dismissed: nonNegativeIntSchema,
    }),
    quality: workItemQualitySchema,
  }),
);
export type WorkItemSummary = z.infer<typeof workItemSummarySchema>;

/**
 * Items of one epic updated within the trailing `windowDays` local days,
 * newest first. `cursor` continues a previous page.
 */
export const hostWorkItemsListRequestSchema = lazySchema(() =>
  z
    .object({
      epicId: z.string().min(1).max(191),
      timezone: z.string().min(1).max(100),
      windowDays: z.number().int().min(1).max(FACTORY_METRICS_WINDOW_DAYS_MAX),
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
      cursor: z.string().min(1).max(256).nullable(),
    })
    .strict(),
);
export type HostWorkItemsListRequest = z.infer<
  typeof hostWorkItemsListRequestSchema
>;

export const hostWorkItemsListResponseSchema = lazySchema(() =>
  z.object({
    items: z.array(workItemSummarySchema).max(FACTORY_ITEMS_WIDGET_LIMIT_MAX),
    nextCursor: z.string().min(1).max(256).nullable(),
  }),
);
export type HostWorkItemsListResponse = z.infer<
  typeof hostWorkItemsListResponseSchema
>;

export const WORK_ITEM_SEARCH_MAX = 100;

/**
 * `host.work.items.list@2.0`. `basis: "delivered"` lists items first
 * delivered in the window, by that time, and `"updated"` items updated in
 * it, as `@1`. `state` narrows the rows: `revised` to items revised at least
 * once, `open_defect` to items with a confirmed open report of any age,
 * whatever the window, and `fixed_defect` to items whose every confirmed
 * report is resolved. `search` matches the title.
 */
export const hostWorkItemsListRequestSchemaV20 = lazySchema(() =>
  hostWorkItemsListRequestSchema
    .extend({
      basis: z.enum(["updated", "delivered"]),
      state: factoryWorkItemStateSchema.nullable(),
      producerAgentId: z.string().min(1).max(191).nullable(),
      search: z.string().min(1).max(WORK_ITEM_SEARCH_MAX).nullable(),
    })
    .strict(),
);
export type HostWorkItemsListRequestV20 = z.infer<
  typeof hostWorkItemsListRequestSchemaV20
>;

/**
 * `counts` cover the whole window under the kind, label, agent and search
 * filters, whatever `state`, `limit` or `cursor`, so the list's filters and
 * the tiles agree. Null from a host before `@2`.
 */
export const hostWorkItemsListResponseSchemaV20 = lazySchema(() =>
  hostWorkItemsListResponseSchema.extend({
    counts: z
      .object({
        all: nonNegativeIntSchema,
        revised: nonNegativeIntSchema,
        openDefects: nonNegativeIntSchema,
        fixedDefects: nonNegativeIntSchema,
      })
      .nullable(),
  }),
);
export type HostWorkItemsListResponseV20 = z.infer<
  typeof hostWorkItemsListResponseSchemaV20
>;

export const WORK_ITEM_ATTENTION_REASONS = [
  "confirmed_open",
  "pending_report",
  "stale",
] as const;
/**
 * Why an item needs someone, most urgent first: a confirmed, unresolved
 * report; a report not yet confirmed or dismissed; a draft or revision with
 * no change for `staleAfterMs`.
 */
export const workItemAttentionReasonSchema = lazySchema(() =>
  z.enum(WORK_ITEM_ATTENTION_REASONS),
);
export type WorkItemAttentionReason = z.infer<
  typeof workItemAttentionReasonSchema
>;

/**
 * `host.work.items.attention@1.0`: the current Task's items that need
 * someone, of any age; the dashboard's period does not apply. Labels are
 * ANDed; `reasons` narrows the rows, never the counts.
 */
export const hostWorkItemsAttentionRequestSchema = lazySchema(() =>
  z
    .object({
      epicId: z.string().min(1).max(191),
      labels: z
        .array(factoryWorkLabelSchema)
        .min(1)
        .max(FACTORY_WORK_LABEL_FILTER_MAX)
        .nullable(),
      reasons: z
        .array(workItemAttentionReasonSchema)
        .min(1)
        .max(WORK_ITEM_ATTENTION_REASONS.length)
        .nullable(),
      limit: z.number().int().min(1).max(FACTORY_ITEMS_WIDGET_LIMIT_MAX),
      cursor: z.string().min(1).max(256).nullable(),
    })
    .strict(),
);
export type HostWorkItemsAttentionRequest = z.infer<
  typeof hostWorkItemsAttentionRequestSchema
>;

export const hostWorkItemsAttentionResponseSchema = lazySchema(() =>
  z
    .object({
      /** The ledger's clock, fixed by the first page: every page measures staleness from it. */
      asOfAt: nonNegativeIntSchema,
      staleAfterMs: z.number().int().positive(),
      /**
       * Exact distinct items of the Task under the label filter, the same
       * on every page whatever `reasons`, `limit` or `cursor`: an item with
       * two reasons is in both buckets and once in `total`.
       */
      counts: z.object({
        confirmedOpen: nonNegativeIntSchema,
        pendingReport: nonNegativeIntSchema,
        stale: nonNegativeIntSchema,
        total: nonNegativeIntSchema,
      }),
      /**
       * One row per item with every reason it has. Ordered by the item's
       * most urgent requested reason, then the longest wait, then `itemId`.
       */
      items: z
        .array(
          z.object({
            item: workItemSummarySchema,
            reasons: z
              .array(workItemAttentionReasonSchema)
              .min(1)
              .max(WORK_ITEM_ATTENTION_REASONS.length),
            /**
             * Since when the most urgent reason has waited: the earliest
             * confirmation of an open confirmed report, else the earliest
             * pending report, else the last change.
             */
            waitingSince: nonNegativeIntSchema,
          }),
        )
        .max(FACTORY_ITEMS_WIDGET_LIMIT_MAX),
      /** Set whenever more rows match: a page is the whole list only when this is null. */
      nextCursor: z.string().min(1).max(256).nullable(),
    })
    .superRefine((response, ctx) => {
      const ids = new Set(response.items.map((row) => row.item.itemId));
      if (ids.size !== response.items.length) {
        ctx.addIssue({ code: "custom", message: "an item listed twice" });
      }
    }),
);
export type HostWorkItemsAttentionResponse = z.infer<
  typeof hostWorkItemsAttentionResponseSchema
>;

/**
 * `host.work.items.read@1.0`: one item of the current Task, with its
 * history. An item of another Task answers like a missing one.
 */
export const hostWorkItemsReadRequestSchema = lazySchema(() =>
  z
    .object({
      epicId: z.string().min(1).max(191),
      itemId: z.string().min(1).max(191),
    })
    .strict(),
);
export type HostWorkItemsReadRequest = z.infer<
  typeof hostWorkItemsReadRequestSchema
>;

export const WORK_ITEM_HISTORY_MAX = 200;

/**
 * One recorded change. Minimal on purpose: no agent ids, iteration
 * references, report ids or reasons.
 */
export const workItemHistoryEntrySchema = lazySchema(() =>
  z.object({
    version: nonNegativeIntSchema,
    transition: z.enum([
      "register",
      "deliver",
      "iterate",
      "labels",
      "report",
      "confirm",
      "dismiss",
      "resolve",
      "recall",
    ]),
    actorKind: z.enum(["bot", "thread", "worker", "person"]),
    /** Differs from the item's Task when another Task reported it. */
    actorEpicId: z.string().min(1).max(191),
    statusAfter: workItemStatusSchema,
    occurredAt: nonNegativeIntSchema,
    iterationCounted: z.boolean(),
    ref: workItemRefSchema.nullable(),
  }),
);
export type WorkItemHistoryEntry = z.infer<typeof workItemHistoryEntrySchema>;

export const hostWorkItemsReadResponseSchema = lazySchema(() =>
  z.object({
    item: workItemSummarySchema,
    /** Oldest first: the newest `WORK_ITEM_HISTORY_MAX` entries. */
    history: z.array(workItemHistoryEntrySchema).max(WORK_ITEM_HISTORY_MAX),
    /** Every entry the item has; above `history.length` when older ones were left out. */
    historyTotal: nonNegativeIntSchema,
  }),
);
export type HostWorkItemsReadResponse = z.infer<
  typeof hostWorkItemsReadResponseSchema
>;

/**
 * `@1.1`'s history entry: `@1.0`'s and the acting agent, null for a person
 * and on an entry from a `@1.0` host.
 */
export const workItemHistoryEntrySchemaV11 = lazySchema(() =>
  workItemHistoryEntrySchema.extend({
    actorAgentId: z.string().min(1).max(191).nullable(),
  }),
);
export type WorkItemHistoryEntryV11 = z.infer<
  typeof workItemHistoryEntrySchemaV11
>;

export const WORK_ITEM_REPORT_REASON_MAX = 4000;
export const WORK_ITEM_REPORTS_MAX = 100;

/**
 * One defect report on the item. `reason` is the reporter's words, to be
 * drawn as plain text. A reporter in a task the viewer cannot read has a
 * null `epicId` and `agentId`.
 */
export const workItemReportSchema = lazySchema(() =>
  z.object({
    reportId: z.string().min(1).max(191),
    state: z.enum(["pending", "confirmed_open", "resolved", "dismissed"]),
    reason: z.string().min(1).max(WORK_ITEM_REPORT_REASON_MAX),
    reporter: z.object({
      epicId: z.string().min(1).max(191).nullable(),
      agentId: z.string().min(1).max(191).nullable(),
      kind: z.enum(["bot", "thread", "worker", "person"]),
    }),
    reportedAt: nonNegativeIntSchema,
    confirmedAt: nonNegativeIntSchema.nullable(),
    resolvedAt: nonNegativeIntSchema.nullable(),
    /** What the report points at, such as the revision that fixed it. */
    ref: workItemRefSchema.nullable(),
  }),
);
export type WorkItemReport = z.infer<typeof workItemReportSchema>;

/**
 * `host.work.items.read@1.1`: `@1.0`'s and the item's reports, oldest first.
 * `reports` is null from a `@1.0` host, which sends none.
 */
export const hostWorkItemsReadResponseSchemaV11 = lazySchema(() =>
  hostWorkItemsReadResponseSchema.extend({
    history: z.array(workItemHistoryEntrySchemaV11).max(WORK_ITEM_HISTORY_MAX),
    reports: z
      .array(workItemReportSchema)
      .max(WORK_ITEM_REPORTS_MAX)
      .nullable(),
  }),
);
export type HostWorkItemsReadResponseV11 = z.infer<
  typeof hostWorkItemsReadResponseSchemaV11
>;
