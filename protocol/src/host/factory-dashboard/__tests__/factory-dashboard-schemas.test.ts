import { describe, expect, it } from "vitest";
import {
  hostFactoryMetricsRequestSchema,
  type HostFactoryMetricsRequest,
} from "@traycer/protocol/host/factory-dashboard/schemas";
import {
  hostWorkItemsAttentionRequestSchema,
  hostWorkItemsAttentionResponseSchema,
  hostWorkItemsReadResponseSchema,
  WORK_ITEM_HISTORY_MAX,
  type WorkItemHistoryEntry,
  type WorkItemSummary,
} from "@traycer/protocol/host/factory-dashboard/work-items";
import {
  DEFAULT_FACTORY_DASHBOARD_WIDGETS,
  factoryWidgetSchema,
} from "@traycer/protocol/host/factory-dashboard/widgets";

type Query = HostFactoryMetricsRequest["queries"][number];

const NO_FILTERS: Query["filters"] = {
  traffic: "all",
  origins: null,
  kinds: null,
  labels: null,
};

const WORK_QUERY: Query = {
  queryId: "work",
  metric: "work.firstDeliveries",
  bucket: "total",
  groupBy: null,
  filters: NO_FILTERS,
};

const MESSAGES_QUERY: Query = {
  queryId: "messages",
  metric: "messages.received",
  bucket: "total",
  groupBy: "origin",
  filters: NO_FILTERS,
};

function request(queries: readonly unknown[]) {
  return { epicId: "epic-1", timezone: "UTC", windowDays: 7, queries };
}

describe("factory dashboard schemas", () => {
  it("has a valid request fixture before the rejections below", () => {
    expect(
      hostFactoryMetricsRequestSchema.safeParse(
        request([WORK_QUERY, MESSAGES_QUERY]),
      ).success,
    ).toBe(true);
  });

  it.each(
    DEFAULT_FACTORY_DASHBOARD_WIDGETS.map((widget) => [
      widget.widgetId,
      widget,
    ]),
  )("parses the default widget %s", (_widgetId, widget) => {
    expect(factoryWidgetSchema.safeParse(widget).success).toBe(true);
  });

  it.each([
    [
      "a messages query with labels",
      {
        ...MESSAGES_QUERY,
        filters: { ...NO_FILTERS, labels: [{ key: "area", value: "x" }] },
      },
    ],
    [
      "a messages query with kinds",
      { ...MESSAGES_QUERY, filters: { ...NO_FILTERS, kinds: ["answer"] } },
    ],
    [
      "a work query with origins",
      { ...WORK_QUERY, filters: { ...NO_FILTERS, origins: ["human"] } },
    ],
    [
      "a work query with external traffic",
      { ...WORK_QUERY, filters: { ...NO_FILTERS, traffic: "external" } },
    ],
    [
      "a messages query grouped by kind",
      { ...MESSAGES_QUERY, groupBy: "kind" },
    ],
    [
      "an origin outside its traffic class",
      {
        ...MESSAGES_QUERY,
        filters: { ...NO_FILTERS, traffic: "internal", origins: ["human"] },
      },
    ],
    [
      "an unknown key inside filters",
      { ...WORK_QUERY, filters: { ...NO_FILTERS, status: "open" } },
    ],
  ])("rejects %s", (_name, query) => {
    expect(
      hostFactoryMetricsRequestSchema.safeParse(request([query])).success,
    ).toBe(false);
  });

  it("rejects duplicate query ids", () => {
    expect(
      hostFactoryMetricsRequestSchema.safeParse(
        request([
          WORK_QUERY,
          { ...MESSAGES_QUERY, queryId: WORK_QUERY.queryId },
        ]),
      ).success,
    ).toBe(false);
  });

  it.each([0, 367])("rejects windowDays %i", (windowDays) => {
    expect(
      hostFactoryMetricsRequestSchema.safeParse({
        ...request([WORK_QUERY]),
        windowDays,
      }).success,
    ).toBe(false);
  });
});

const ITEM: WorkItemSummary = {
  itemId: "item-0",
  version: 1,
  kind: "answer",
  title: "Answer",
  purpose: null,
  producer: {
    epicId: "epic-1",
    botId: null,
    agentId: "agent-1",
    agentKind: "bot",
  },
  status: "delivered",
  labels: [],
  result: null,
  createdAt: 1,
  updatedAt: 2,
  firstDeliveredAt: 2,
  iterationCount: 0,
  reports: { pending: 1, confirmedOpen: 0, resolved: 0, dismissed: 0 },
  quality: "reported",
};

function attentionResponse(itemIds: readonly string[]) {
  return {
    asOfAt: 10,
    staleAfterMs: 604_800_000,
    counts: { confirmedOpen: 0, pendingReport: 1, stale: 0, total: 1 },
    items: itemIds.map((itemId) => ({
      item: { ...ITEM, itemId },
      reasons: ["pending_report"],
      waitingSince: 2,
    })),
    nextCursor: null,
  };
}

const ATTENTION_REQUEST = {
  epicId: "epic-1",
  labels: null,
  reasons: null,
  limit: 20,
  cursor: null,
};

describe("work item attention schemas", () => {
  it("has valid fixtures before the rejections below", () => {
    expect(
      hostWorkItemsAttentionRequestSchema.safeParse(ATTENTION_REQUEST).success,
    ).toBe(true);
    expect(
      hostWorkItemsAttentionResponseSchema.safeParse(
        attentionResponse(["item-0", "item-1"]),
      ).success,
    ).toBe(true);
  });

  it("rejects a response listing an item twice", () => {
    expect(
      hostWorkItemsAttentionResponseSchema.safeParse(
        attentionResponse(["item-0", "item-0"]),
      ).success,
    ).toBe(false);
  });

  it("rejects a response with more than 50 rows", () => {
    const ids = Array.from(
      { length: 51 },
      (_, index) => `item-${String(index)}`,
    );

    expect(
      hostWorkItemsAttentionResponseSchema.safeParse(attentionResponse(ids))
        .success,
    ).toBe(false);
  });

  it.each([
    ["an unknown key", { ...ATTENTION_REQUEST, scope: "all_epics" }],
    ["an empty reasons list", { ...ATTENTION_REQUEST, reasons: [] }],
    ["an empty labels list", { ...ATTENTION_REQUEST, labels: [] }],
  ])("rejects a request with %s", (_name, request) => {
    expect(hostWorkItemsAttentionRequestSchema.safeParse(request).success).toBe(
      false,
    );
  });
});

describe("work item read schema", () => {
  function entry(version: number): WorkItemHistoryEntry {
    return {
      version,
      transition: "iterate",
      actorKind: "bot",
      actorEpicId: "epic-1",
      statusAfter: "delivered",
      occurredAt: version,
      iterationCounted: true,
      ref: null,
    };
  }

  function readResponse(length: number) {
    return {
      item: ITEM,
      history: Array.from({ length }, (_, index) => entry(index + 1)),
      historyTotal: length,
    };
  }

  it("rejects a history longer than the cap and accepts one at the cap", () => {
    expect(
      hostWorkItemsReadResponseSchema.safeParse(
        readResponse(WORK_ITEM_HISTORY_MAX),
      ).success,
    ).toBe(true);
    expect(
      hostWorkItemsReadResponseSchema.safeParse(
        readResponse(WORK_ITEM_HISTORY_MAX + 1),
      ).success,
    ).toBe(false);
  });
});
