import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import type { DowngradeResult } from "@traycer/protocol/framework/index";
import { buildProtocolSurface } from "@traycer/protocol/framework/surface-build";
import { validateVersionedRpcRegistry } from "@traycer/protocol/framework/versioned-rpc";
import { validateVersionedStreamRpcRegistry } from "@traycer/protocol/framework/versioned-stream-rpc";
import {
  hostFactoryDashboardEditUpgradeV10ToV11,
  hostFactoryDashboardGetDowngradeV21ToV10,
  hostFactoryDashboardGetUpgradeV10ToV20,
  hostFactoryDashboardGetUpgradeV20ToV21,
  hostFactoryDashboardRequestUpgradeV10ToV11,
  hostFactoryDashboardResetDowngradeV21ToV10,
  hostFactoryDashboardResetUpgradeV10ToV20,
  hostFactoryDashboardResetUpgradeV20ToV21,
  hostFactoryDashboardUndoUpgradeV10ToV11,
  hostWorkItemsListDowngradeV20ToV10,
  hostWorkItemsListUpgradeV10ToV20,
  hostWorkItemsReadUpgradeV10ToV11,
} from "@traycer/protocol/host/factory-dashboard/contracts";
import {
  factoryDashboardConfigSchema,
  type FactoryDashboardConfig,
} from "@traycer/protocol/host/factory-dashboard/dashboard-config";
import {
  factoryDashboardSchemaV2,
  factoryDashboardSchemaV20,
  type FactoryDashboardRequest,
  type FactoryDashboardTab,
  type HostFactoryDashboardResetRequestV20,
} from "@traycer/protocol/host/factory-dashboard/dashboard-tabs";
import {
  DEFAULT_FACTORY_DASHBOARD_WIDGETS,
  FACTORY_DASHBOARD_WIDGETS_MAX,
  type FactoryWidget,
} from "@traycer/protocol/host/factory-dashboard/widgets";
import {
  factoryWidgetV2FromV1,
  type FactoryWidgetV2,
} from "@traycer/protocol/host/factory-dashboard/widgets-v2";
import {
  hostWorkItemsReadResponseSchemaV11,
  type HostWorkItemsListRequest,
  type HostWorkItemsListRequestV20,
} from "@traycer/protocol/host/factory-dashboard/work-items";
import {
  hostRpcRegistry,
  hostStreamRpcRegistry,
} from "@traycer/protocol/host/registry";
import {
  hostSandboxUsageSummaryDowngradeV21ToV10,
  hostSandboxUsageSummaryUpgradeV10ToV20,
  hostSandboxUsageSummaryUpgradeV20ToV21,
} from "@traycer/protocol/host/usage-analytics/contracts";
import type {
  HostSandboxUsageSummaryRequestV10,
  HostSandboxUsageSummaryResponse,
  HostSandboxUsageSummaryRequest,
  HostSandboxUsageSummaryResponseV10,
} from "@traycer/protocol/host/usage-analytics/schemas";
import {
  customTab,
  dashboardWith,
  defaultTab,
  defaultWidget,
  defaultWidgetV1,
  WORK_ITEM,
  workItemHistoryEntry,
} from "./factory-dashboard-fixtures";

function downgraded<Value>(result: DowngradeResult<Value>): Value {
  if (!result.ok) throw new Error(result.error.message);
  return result.value;
}

const UNSUPPORTED = { ok: false, error: { code: "DOWNGRADE_UNSUPPORTED" } };

/** What a `@1` host answers for a task with no saved changes. */
const UNCHANGED_V1: FactoryDashboardConfig = {
  epicId: "epic-1",
  kind: "task",
  version: 0,
  inherited: [...DEFAULT_FACTORY_DASHBOARD_WIDGETS],
  overrides: { widgets: {} },
  effective: [...DEFAULT_FACTORY_DASHBOARD_WIDGETS],
  overriddenWidgetIds: [],
};

/** `messages` hidden and `recentWork` retitled, as a `@1` host answers it. */
const messages = defaultWidgetV1("messages");
const SAVED_V1_WIDGETS: Record<string, FactoryWidget> = {
  messages: { ...messages, layout: { ...messages.layout, hidden: true } },
  recentWork: { ...defaultWidgetV1("recentWork"), title: "Latest" },
};
const SAVED_V1: FactoryDashboardConfig = {
  ...UNCHANGED_V1,
  version: 3,
  overrides: { widgets: SAVED_V1_WIDGETS },
  effective: DEFAULT_FACTORY_DASHBOARD_WIDGETS.map((widget) =>
    Object.hasOwn(SAVED_V1_WIDGETS, widget.widgetId)
      ? SAVED_V1_WIDGETS[widget.widgetId]
      : widget,
  ),
  overriddenWidgetIds: ["messages", "recentWork"],
};

describe("host.factory.dashboard.get: a @1 client on a @2 host", () => {
  // Overview and the custom tab each hold a chart @1 could draw, so a leak
  // from either would show.
  const overview: FactoryDashboardTab = {
    ...defaultTab("overview"),
    overrides: {
      widgets: {
        recentWork: {
          ...defaultWidget("overview", "recentWork", "items"),
          title: "Overview's work",
        },
      },
    },
    overriddenWidgetIds: ["recentWork"],
  };
  const release = customTab("release", [
    {
      ...defaultWidget("work", "firstDeliveries", "work"),
      widgetId: "releaseDeliveries",
    },
  ]);

  it("reads the Work tab alone, with only the charts @1 can draw", () => {
    const retitled = {
      ...defaultWidget("work", "costPerDelivery", "work"),
      title: "Cost each",
    };
    const openDefects = defaultWidget("work", "openDefects", "items");
    const widgets: Record<string, FactoryWidgetV2> = {
      costPerDelivery: retitled,
      openDefects,
      allItems: {
        ...openDefects,
        widgetId: "allItems",
        query: { ...openDefects.query, state: null },
      },
      revisedTable: {
        ...defaultWidget("work", "revised", "items"),
        widgetId: "revisedTable",
        visualization: "table",
      },
      agentsTable: {
        ...defaultWidget("overview", "byAgent", "agents"),
        widgetId: "agentsTable",
      },
      output: defaultWidget("usage", "output", "usage"),
    };
    const work: FactoryDashboardTab = {
      ...defaultTab("work"),
      version: 4,
      overrides: { widgets },
      overriddenWidgetIds: Object.keys(widgets),
    };

    const answer = downgraded(
      hostFactoryDashboardGetDowngradeV21ToV10.downgradeResponse(
        dashboardWith([overview, work, release]),
      ),
    );

    const [deliveries, , defectRate, ...rest] =
      DEFAULT_FACTORY_DASHBOARD_WIDGETS;
    expect(factoryDashboardConfigSchema.parse(answer)).toEqual({
      ...UNCHANGED_V1,
      version: 4,
      overrides: { widgets: { costPerDelivery: retitled } },
      // The override's place in the row is Work's, after the defect rate.
      effective: [deliveries, defectRate, retitled, ...rest],
      overriddenWidgetIds: ["costPerDelivery"],
    });
  });

  it("reads the first added charts by layout order, up to @1's 28", () => {
    const retitled = {
      ...defaultWidget("work", "costPerDelivery", "work"),
      title: "Cost each",
      layout: { order: 500, span: 1 as const, hidden: false },
    };
    // Saved last to first, so layout order and saved order differ.
    const added = Array.from({ length: 20 }, (_, index) => ({
      ...defaultWidget("work", "firstDeliveries", "work"),
      widgetId: `added${index}`,
      layout: { order: 119 - index, span: 4 as const, hidden: false },
    }));
    const saved = [...added, retitled];
    const work: FactoryDashboardTab = {
      ...defaultTab("work"),
      overrides: {
        widgets: Object.fromEntries(
          saved.map((widget) => [widget.widgetId, widget]),
        ),
      },
      overriddenWidgetIds: saved.map((widget) => widget.widgetId),
    };

    const answer = downgraded(
      hostFactoryDashboardGetDowngradeV21ToV10.downgradeResponse(
        dashboardWith([work]),
      ),
    );

    const kept = added.slice(4);
    const shown = [...kept, retitled];
    expect(factoryDashboardConfigSchema.parse(answer)).toEqual({
      ...UNCHANGED_V1,
      overrides: {
        widgets: Object.fromEntries(
          shown.map((widget) => [widget.widgetId, widget]),
        ),
      },
      effective: [
        ...DEFAULT_FACTORY_DASHBOARD_WIDGETS.filter(
          (widget) => widget.widgetId !== "costPerDelivery",
        ),
        ...[...kept].reverse(),
        retitled,
      ],
      overriddenWidgetIds: shown.map((widget) => widget.widgetId),
    });
  });

  it("reads a layout saved before tabs as it read then, though Work resolves to more than 28", () => {
    // Today's row: every default the new Work tab lacks hidden, and 16 added.
    const workIds = new Set(
      defaultTab("work").inherited.map((widget) => widget.widgetId),
    );
    const retired = DEFAULT_FACTORY_DASHBOARD_WIDGETS.filter(
      (widget) => !workIds.has(widget.widgetId),
    ).map((widget) => ({
      ...widget,
      layout: { ...widget.layout, hidden: true },
    }));
    const added = Array.from({ length: 16 }, (_, index) => ({
      ...defaultWidgetV1("firstDeliveries"),
      widgetId: `added${String(index).padStart(2, "0")}`,
      layout: { order: 200 + index, span: 2 as const, hidden: false },
    }));
    const saved: Record<string, FactoryWidget> = Object.fromEntries(
      [...retired, ...added].map((widget) => [widget.widgetId, widget]),
    );
    const overriddenWidgetIds = Object.keys(saved).sort();
    const today: FactoryDashboardConfig = {
      ...UNCHANGED_V1,
      version: 5,
      overrides: { widgets: saved },
      effective: [
        ...DEFAULT_FACTORY_DASHBOARD_WIDGETS.map((widget) =>
          Object.hasOwn(saved, widget.widgetId)
            ? saved[widget.widgetId]
            : widget,
        ),
        ...added,
      ].sort((a, b) => a.layout.order - b.layout.order),
      overriddenWidgetIds,
    };
    const inherited = defaultTab("work").inherited;
    const work: FactoryDashboardTab = {
      ...defaultTab("work"),
      version: 5,
      overrides: {
        widgets: Object.fromEntries(
          Object.entries(saved).map(([widgetId, widget]) => [
            widgetId,
            factoryWidgetV2FromV1(widget),
          ]),
        ),
      },
      effective: [
        ...inherited,
        ...[...retired, ...added].map(factoryWidgetV2FromV1),
      ],
      overriddenWidgetIds,
    };
    expect(work.effective.length).toBeGreaterThan(
      FACTORY_DASHBOARD_WIDGETS_MAX,
    );

    const answer = factoryDashboardSchemaV2.parse(dashboardWith([work]));

    expect(
      hostFactoryDashboardGetDowngradeV21ToV10.downgradeResponse(answer),
    ).toEqual({ ok: true, value: factoryDashboardConfigSchema.parse(today) });
  });

  it("breaks a tie in layout order by widget id, for what fits and for its place", () => {
    // Seventeen added charts at one place, saved last to first: sixteen fit.
    const added = Array.from({ length: 17 }, (_, index) => ({
      ...defaultWidget("work", "firstDeliveries", "work"),
      widgetId: `added${String(16 - index).padStart(2, "0")}`,
      layout: { order: 500, span: 1 as const, hidden: false },
    }));
    const work: FactoryDashboardTab = {
      ...defaultTab("work"),
      overrides: {
        widgets: Object.fromEntries(
          added.map((widget) => [widget.widgetId, widget]),
        ),
      },
      overriddenWidgetIds: added.map((widget) => widget.widgetId),
    };

    const answer = downgraded(
      hostFactoryDashboardGetDowngradeV21ToV10.downgradeResponse(
        dashboardWith([work]),
      ),
    );

    const kept = [...added]
      .sort((a, b) => a.widgetId.localeCompare(b.widgetId))
      .slice(0, 16);
    expect(answer.effective).toEqual([
      ...DEFAULT_FACTORY_DASHBOARD_WIDGETS,
      ...kept,
    ]);
  });

  it("shows a list by delivery under @1's own title, and a list by update under its own", () => {
    const byDelivery = {
      ...defaultWidget("work", "recentWork", "items"),
      title: "Delivered this week",
    };
    const byUpdate = {
      ...byDelivery,
      widgetId: "touched",
      title: "Touched lately",
      query: { ...byDelivery.query, sortBy: "updated" as const },
    };
    const work: FactoryDashboardTab = {
      ...defaultTab("work"),
      overrides: { widgets: { recentWork: byDelivery, touched: byUpdate } },
      overriddenWidgetIds: ["recentWork", "touched"],
    };

    const answer = downgraded(
      hostFactoryDashboardGetDowngradeV21ToV10.downgradeResponse(
        dashboardWith([work]),
      ),
    );

    expect(answer.overrides.widgets).toMatchObject({
      recentWork: { title: null },
      touched: { title: "Touched lately" },
    });
  });

  it("reads the @1 defaults where Work was removed", () => {
    expect(
      hostFactoryDashboardGetDowngradeV21ToV10.downgradeResponse(
        dashboardWith([overview, release]),
      ),
    ).toEqual({ ok: true, value: UNCHANGED_V1 });
  });
});

describe("host.factory.dashboard.get: a @1 host's answer", () => {
  it("comes back unchanged after an upgrade and a downgrade", () => {
    const upgraded = hostFactoryDashboardGetUpgradeV20ToV21.upgradeResponse(
      hostFactoryDashboardGetUpgradeV10ToV20.upgradeResponse(SAVED_V1),
    );
    expect(
      hostFactoryDashboardGetDowngradeV21ToV10.downgradeResponse(upgraded),
    ).toEqual({ ok: true, value: SAVED_V1 });
  });

  it("reads as three tabs, Work with the saved charts and no usage", () => {
    const upgraded = hostFactoryDashboardGetUpgradeV10ToV20.upgradeResponse({
      ...SAVED_V1,
      overrides: {
        widgets: { ...SAVED_V1_WIDGETS, usage: defaultWidgetV1("usage") },
      },
      overriddenWidgetIds: ["messages", "recentWork", "usage"],
    });

    const asWork = (widget: FactoryWidget) =>
      widget.source === "items"
        ? {
            ...widget,
            query: {
              ...widget.query,
              columns: ["agent", "revisions", "openDefects"],
              sortBy: "updated",
              state: null,
            },
          }
        : widget;
    const withoutUsage = (widgets: readonly FactoryWidget[]) =>
      widgets.filter((widget) => widget.widgetId !== "usage").map(asWork);
    expect(factoryDashboardSchemaV2.parse(upgraded).tabs).toEqual([
      defaultTab("overview"),
      {
        ...defaultTab("work"),
        version: 3,
        inherited: withoutUsage(SAVED_V1.inherited),
        overrides: {
          widgets: {
            messages: SAVED_V1_WIDGETS.messages,
            recentWork: asWork(SAVED_V1_WIDGETS.recentWork),
          },
        },
        effective: withoutUsage(SAVED_V1.effective),
        overriddenWidgetIds: ["messages", "recentWork"],
      },
      defaultTab("usage"),
    ]);
  });
});

describe("host.factory.dashboard.reset", () => {
  const RESET_V1 = {
    epicId: "epic-1",
    operationId: "op-1",
    expectedVersion: 3,
    widgetIds: ["messages"],
  };
  const RESET_V2: HostFactoryDashboardResetRequestV20 = {
    epicId: "epic-1",
    operationId: "op-1",
    versions: { layout: null, tabs: { work: 3 } },
    tabId: "work",
    widgetIds: ["messages"],
  };
  const { downgradeRequest, downgradeResponse } =
    hostFactoryDashboardResetDowngradeV21ToV10;

  it("upgrades to a reset of Work at its version", () => {
    expect(
      hostFactoryDashboardResetUpgradeV10ToV20.upgradeRequest(RESET_V1),
    ).toEqual(RESET_V2);
  });

  it("downgrades a reset of Work with its version and widgets", () => {
    expect(downgradeRequest(RESET_V2)).toEqual({ ok: true, value: RESET_V1 });
  });

  it("downgrades a reset of all tabs to a reset of Work", () => {
    expect(
      downgradeRequest({ ...RESET_V2, tabId: null, widgetIds: null }),
    ).toEqual({ ok: true, value: { ...RESET_V1, widgetIds: null } });
  });

  it.each<[string, Partial<HostFactoryDashboardResetRequestV20>]>([
    ["of another tab", { tabId: "usage" }],
    [
      "without Work's version",
      { versions: { layout: null, tabs: { usage: 3 } } },
    ],
  ])("refuses to downgrade a reset %s", (_name, change) => {
    expect(downgradeRequest({ ...RESET_V2, ...change })).toMatchObject(
      UNSUPPORTED,
    );
  });

  it("keeps a stale answer's outcome and dashboard both ways", () => {
    const stale = { outcome: "stale", dashboard: SAVED_V1 } as const;
    const upgraded = hostFactoryDashboardResetUpgradeV20ToV21.upgradeResponse(
      hostFactoryDashboardResetUpgradeV10ToV20.upgradeResponse(stale),
    );
    expect(upgraded).toMatchObject({ outcome: "stale", refusal: null });
    expect(downgradeResponse(upgraded)).toEqual({ ok: true, value: stale });
  });

  it("refuses to downgrade a refused answer", () => {
    expect(
      downgradeResponse({
        outcome: "refused",
        refusal: { rule: "preview_waiting", tabId: "work" },
        dashboard: dashboardWith([defaultTab("work")]),
      }),
    ).toMatchObject(UNSUPPORTED);
  });
});

describe("host.work.items.list", () => {
  const LIST_V1: HostWorkItemsListRequest = {
    epicId: "epic-1",
    timezone: "UTC",
    windowDays: 7,
    kinds: ["answer"],
    labels: null,
    limit: 20,
    cursor: "next",
  };
  const LIST_V2: HostWorkItemsListRequestV20 = {
    ...LIST_V1,
    basis: "updated",
    state: null,
    producerAgentId: null,
    search: null,
  };

  it("upgrades a request to the list by last update, unfiltered", () => {
    expect(hostWorkItemsListUpgradeV10ToV20.upgradeRequest(LIST_V1)).toEqual(
      LIST_V2,
    );
  });

  it("downgrades a plain request to the @1 fields", () => {
    expect(
      hostWorkItemsListDowngradeV20ToV10.downgradeRequest(LIST_V2),
    ).toEqual({ ok: true, value: LIST_V1 });
  });

  it.each<[string, Partial<HostWorkItemsListRequestV20>]>([
    ["by delivery", { basis: "delivered" }],
    ["by state", { state: "revised" }],
    ["by agent", { producerAgentId: "agent-1" }],
    ["by title", { search: "cost" }],
  ])("refuses to downgrade a list %s", (_name, change) => {
    expect(
      hostWorkItemsListDowngradeV20ToV10.downgradeRequest({
        ...LIST_V2,
        ...change,
      }),
    ).toMatchObject(UNSUPPORTED);
  });

  it("adds null counts to a @1 answer and takes them off again", () => {
    const answer = { items: [WORK_ITEM], nextCursor: "next" };
    const upgraded = hostWorkItemsListUpgradeV10ToV20.upgradeResponse(answer);
    expect(upgraded).toEqual({ ...answer, counts: null });
    expect(
      hostWorkItemsListDowngradeV20ToV10.downgradeResponse(upgraded),
    ).toEqual({ ok: true, value: answer });
  });
});

describe("host.work.items.read@1.1", () => {
  it("reads a @1.0 answer with no acting agents and no reports", () => {
    const entries = [workItemHistoryEntry(1), workItemHistoryEntry(2)];
    const upgraded = hostWorkItemsReadUpgradeV10ToV11.upgradeResponse({
      item: WORK_ITEM,
      history: entries,
      historyTotal: 2,
    });
    expect(hostWorkItemsReadResponseSchemaV11.parse(upgraded)).toEqual({
      item: WORK_ITEM,
      history: entries.map((entry) => ({ ...entry, actorAgentId: null })),
      historyTotal: 2,
      reports: null,
    });
  });
});

describe("host.usage.sandboxSummary", () => {
  const PAGE_V1: HostSandboxUsageSummaryRequestV10 = {
    epicId: "epic-1",
    owner: null,
    timezone: "UTC",
    windowDays: 7,
    page: { limit: 10, cursor: "next" },
    sandboxId: null,
  };
  const PAGE_V2: HostSandboxUsageSummaryRequest = {
    ...PAGE_V1,
    page: { limit: 10, cursor: "next", sortBy: "charge" },
  };
  const { upgradeRequest, upgradeResponse } =
    hostSandboxUsageSummaryUpgradeV10ToV20;
  const { downgradeRequest, downgradeResponse } =
    hostSandboxUsageSummaryDowngradeV21ToV10;

  it("upgrades a page to a page by charge", () => {
    expect(upgradeRequest(PAGE_V1)).toEqual(PAGE_V2);
  });

  it("downgrades a page by charge to a @1 page", () => {
    expect(downgradeRequest(PAGE_V2)).toEqual({ ok: true, value: PAGE_V1 });
  });

  it("refuses to downgrade a page by time awake", () => {
    expect(
      downgradeRequest({
        ...PAGE_V2,
        page: { limit: 10, cursor: null, sortBy: "awake" },
      }),
    ).toMatchObject(UNSUPPORTED);
  });

  it("leaves a read of one sandbox without a page both ways", () => {
    const one = { ...PAGE_V1, page: null, sandboxId: "sandbox-1" };
    expect(upgradeRequest(one)).toEqual(one);
    expect(downgradeRequest(one)).toEqual({ ok: true, value: one });
  });

  it("refuses to downgrade an account's read of one sandbox", () => {
    expect(
      downgradeRequest({
        epicId: null,
        owner: { kind: "mine" },
        timezone: "UTC",
        windowDays: 7,
        page: null,
        sandboxId: "sandbox-1",
      }),
    ).toMatchObject(UNSUPPORTED);
  });

  const ANSWER_V1: HostSandboxUsageSummaryResponseV10 = {
    window: { fromAtMs: 1000, toAtMs: 2000 },
    coverage: "complete",
    totals: { settledAmountMc: 5, sandboxCount: 1 },
    nextCursor: null,
    sandboxes: [
      {
        sandboxId: "sandbox-1",
        settledAmountMc: 5,
        awakeMinutes: 1,
        suspendedMinutes: 0,
        lifetimeAwakeMinutes: 1,
        days: [],
      },
    ],
  };

  it.each<
    [
      string,
      HostSandboxUsageSummaryResponseV10["totals"],
      HostSandboxUsageSummaryResponse["totals"],
      "charge" | null,
    ]
  >([
    [
      "a page",
      { settledAmountMc: 5, sandboxCount: 1 },
      { settledAmountMc: 5, sandboxCount: 1, days: [] },
      "charge",
    ],
    ["an answer without a page", null, null, null],
  ])(
    "says the order, daily totals and row labels of %s, and drops them for @1",
    (_name, totals, upgradedTotals, sortedBy) => {
      const answer = { ...ANSWER_V1, totals };
      const upgraded = hostSandboxUsageSummaryUpgradeV20ToV21.upgradeResponse(
        upgradeResponse(answer),
      );
      expect(upgraded).toEqual({
        ...answer,
        totals: upgradedTotals,
        sortedBy,
        sandboxes: answer.sandboxes.map((row) => ({ ...row, label: null })),
      });
      expect(downgradeResponse(upgraded)).toEqual({ ok: true, value: answer });
    },
  );

  it("drops a page's daily totals and row labels for @1", () => {
    expect(
      downgradeResponse({
        ...ANSWER_V1,
        totals: {
          settledAmountMc: 5,
          sandboxCount: 1,
          days: [{ date: "2026-12-01", settledAmountMc: 5 }],
        },
        sortedBy: "charge",
        sandboxes: ANSWER_V1.sandboxes.map((row) => ({
          ...row,
          label: "Build box",
        })),
      }),
    ).toStrictEqual({ ok: true, value: ANSWER_V1 });
  });
});

describe("registry lines", () => {
  it.each([
    "host.factory.dashboard.get",
    "host.factory.dashboard.reset",
    "host.factory.dashboard.edit",
    "host.factory.dashboard.undo",
    "host.factory.dashboard.request",
    "host.factory.dashboard.copyLayout",
    "host.factory.dashboard.layoutDefault",
    "host.work.agents",
    "host.work.items.list",
    "host.work.items.read",
    "host.usage.sandboxSummary",
  ] as const)("%s is a valid line", (method) => {
    expect(() =>
      validateVersionedRpcRegistry({ [method]: hostRpcRegistry[method] }),
    ).not.toThrow();
  });

  it("agent.activity.subscribe is a valid line", () => {
    expect(() =>
      validateVersionedStreamRpcRegistry({
        "agent.activity.subscribe":
          hostStreamRpcRegistry["agent.activity.subscribe"],
      }),
    ).not.toThrow();
  });
});

describe("a dashboard's previewCalls", () => {
  const before = factoryDashboardSchemaV20.parse(
    dashboardWith([defaultTab("work")]),
  );
  const write = { outcome: "applied" as const, refusal: null };
  const request: FactoryDashboardRequest = {
    requestId: "request-1",
    about: { kind: "newTab", copyOf: null },
    note: "Asked in chat",
    agentId: "agent-1",
    state: "preview",
    reason: null,
    createdAt: 1,
    updatedAt: 1,
  };

  it("are unknown from a computer before them, in every answer with a dashboard", () => {
    const dashboard = { ...before, previewCalls: null };
    const answer = { ...write, dashboard: before };
    expect(
      hostFactoryDashboardGetUpgradeV20ToV21.upgradeResponse(before),
    ).toEqual(dashboard);
    for (const upgrade of [
      hostFactoryDashboardResetUpgradeV20ToV21,
      hostFactoryDashboardEditUpgradeV10ToV11,
      hostFactoryDashboardUndoUpgradeV10ToV11,
    ]) {
      expect(upgrade.upgradeResponse(answer)).toEqual({ ...write, dashboard });
    }
    expect(
      hostFactoryDashboardRequestUpgradeV10ToV11.upgradeResponse({
        ...answer,
        request,
      }),
    ).toEqual({ ...write, dashboard, request });
  });

  it("are unknown from a server that leaves them out", () => {
    expect(before).not.toHaveProperty("previewCalls");
    expect(factoryDashboardSchemaV2.parse(before).previewCalls).toBeNull();
  });
});

function shapeHash(schema: unknown): string {
  return createHash("sha256")
    .update(JSON.stringify(schema))
    .digest("hex")
    .slice(0, 16);
}

function shapeHashes(
  method: Extract<keyof typeof hostRpcRegistry, string>,
  version: string,
) {
  const surface = buildProtocolSurface({
    unary: { [method]: hostRpcRegistry[method] },
    unaryFloorMethodNames: [],
    stream: {},
  });
  const shapes = surface.optionalUnary[method].schemas[version];
  return {
    request: shapeHash(shapes.request),
    response: shapeHash(shapes.response),
  };
}

describe("the dashboard before previewCalls", () => {
  // Read from the registry at `origin/main` bee4087ddd, before the new minor.
  it.each([
    [
      "host.factory.dashboard.get",
      "2.0",
      "0cde439bb7fc084b",
      "b923d3e9331d59c0",
    ],
    [
      "host.factory.dashboard.reset",
      "2.0",
      "6c734e982b4e06af",
      "46a4b4af8fa4172e",
    ],
    [
      "host.factory.dashboard.edit",
      "1.0",
      "ddcc7bd3757fdb66",
      "46a4b4af8fa4172e",
    ],
    [
      "host.factory.dashboard.undo",
      "1.0",
      "6cd580a65bc16447",
      "46a4b4af8fa4172e",
    ],
    [
      "host.factory.dashboard.request",
      "1.0",
      "3ed6ecdc2278910e",
      "d4dc416e7d0892b6",
    ],
  ] as const)("%s@%s is unchanged", (method, version, request, response) => {
    expect(shapeHashes(method, version)).toEqual({ request, response });
  });
});

describe("@1.0 shapes released apps read", () => {
  // Read from the registry at `origin/main` 4170efb7b4, before `@2`. These
  // methods are not in `released-baseline-surface.json`, so a mismatch here
  // means a released `@1` line changed: fix the schema, not the hash.
  it.each([
    ["host.factory.dashboard.get", "0cde439bb7fc084b", "b5b77729105d934e"],
    ["host.factory.dashboard.reset", "0d23439d7d5f37e1", "641e18e23b88838e"],
    ["host.factory.metrics", "3687790e6acf4262", "44fb0d838bca4e03"],
    ["host.factory.metrics.custom", "5e9b2d6017ab554a", "1aa1221a64ef04c9"],
    ["host.factory.metrics.publish", "c9da26633d2f94c5", "0c42e8a3f500db5a"],
    ["host.usage.sandboxSummary", "de5354e69e5cb7b4", "89163afe869bdd10"],
    ["host.work.items.attention", "de3f8aa049069d34", "89e7154c2b53bb73"],
    ["host.work.items.list", "d249ef72ee794c1c", "1925f367d0619c15"],
    ["host.work.items.read", "383f5b8a55dc4d65", "314c77e5fd8131ee"],
  ] as const)("%s@1.0 is unchanged", (method, request, response) => {
    expect(shapeHashes(method, "1.0")).toEqual({ request, response });
  });
});
