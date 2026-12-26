import { describe, expect, it } from "vitest";
import type { z } from "zod";
import {
  factoryDashboardEditSchema,
  factoryDashboardPersonEditSchema,
  factoryDashboardPreviewSchema,
  factoryDashboardRequestSchema,
  factoryDashboardSchemaV2,
  factoryDashboardTabSchema,
  hostFactoryDashboardEditRequestSchema,
  hostFactoryDashboardRequestRequestSchema,
  hostFactoryDashboardRequestResponseSchema,
  hostFactoryDashboardResetRequestSchemaV20,
  hostFactoryDashboardUndoRequestSchema,
  hostFactoryDashboardWriteResponseSchema,
  FACTORY_DASHBOARD_REQUEST_STATES,
} from "@traycer/protocol/host/factory-dashboard/dashboard-tabs";
import {
  DEFAULT_FACTORY_DASHBOARD_TABS,
  FACTORY_BUILT_IN_TAB_IDS,
} from "@traycer/protocol/host/factory-dashboard/default-tabs";
import { factoryWidgetSchemaV2 } from "@traycer/protocol/host/factory-dashboard/widgets-v2";
import {
  customTab,
  dashboardWith,
  defaultTab,
  defaultWidget,
  defaultWidgetV1,
} from "./factory-dashboard-fixtures";

/** Where a value is refused; empty when it parses. */
function refusedAt(schema: z.ZodType, value: unknown): string[] {
  const result = schema.safeParse(value);
  return result.success
    ? []
    : result.error.issues.map((issue) => issue.path.join("."));
}

const MODEL_COST = defaultWidget("usage", "modelCost", "usage");
const COST_PER_DAY = defaultWidget("usage", "costPerDay", "usage");
const BY_AGENT = defaultWidget("overview", "byAgent", "agents");
const OPEN_DEFECTS = defaultWidget("work", "openDefects", "items");
const SIX_COLUMNS = [
  "delivered",
  "revised",
  "openDefects",
  "turns",
  "tokens",
  "cost",
];

/** A widget from a newer writer. */
const FUTURE = {
  ...OPEN_DEFECTS,
  widgetId: "x",
  source: "future",
  query: { anything: true },
};

function byAgentWith(query: object) {
  return { ...BY_AGENT, query: { ...BY_AGENT.query, ...query } };
}

describe("default tabs", () => {
  it.each(
    DEFAULT_FACTORY_DASHBOARD_TABS.flatMap((tab) =>
      tab.widgets.map((widget) => ({
        name: `${tab.tabId}/${widget.widgetId}`,
        widget,
      })),
    ),
  )("$name is a valid widget", ({ widget }) => {
    expect(factoryWidgetSchemaV2.parse(widget)).toEqual(widget);
  });

  it.each(DEFAULT_FACTORY_DASHBOARD_TABS)(
    "$tabId names each widget once",
    ({ widgets }) => {
      const ids = widgets.map((widget) => widget.widgetId);
      expect(ids).toEqual([...new Set(ids)]);
    },
  );

  it.each(FACTORY_BUILT_IN_TAB_IDS)("%s is a valid built-in tab", (tabId) => {
    expect(refusedAt(factoryDashboardTabSchema, defaultTab(tabId))).toEqual([]);
  });

  it.each(["headlineDeliveries", "costPerDelivery", "firstDeliveries"])(
    "Work's %s is the @1 chart an old override replaces",
    (widgetId) => {
      const { source, query } = defaultWidgetV1(widgetId);
      expect(defaultWidget("work", widgetId, "work")).toMatchObject({
        source,
        query,
      });
    },
  );
});

describe("a dashboard from a newer writer", () => {
  const preview = {
    requestId: "request-1",
    agentId: "agent-1",
    at: 1,
    edits: [],
    tabs: [],
    removedTabIds: [],
    stale: false,
  };

  it("leaves out only the widgets whose source it does not know", () => {
    const tab = defaultTab("work");
    expect(
      factoryDashboardTabSchema.parse({
        ...tab,
        inherited: [FUTURE, ...tab.inherited],
        overrides: { widgets: { x: FUTURE, openDefects: OPEN_DEFECTS } },
        effective: [FUTURE, ...tab.effective],
      }),
    ).toEqual({
      ...tab,
      overrides: { widgets: { openDefects: OPEN_DEFECTS } },
    });
  });

  const malformed = byAgentWith({ columns: ["bogus"] });
  it.each([
    ["inherited", { inherited: [malformed] }],
    ["effective", { effective: [malformed] }],
    ["overrides", { overrides: { widgets: { byAgent: malformed } } }],
  ])("fails on a malformed widget of a known source in %s", (_list, change) => {
    expect(
      factoryDashboardTabSchema.safeParse({
        ...defaultTab("overview"),
        ...change,
      }).success,
    ).toBe(false);
  });

  it("leaves out of a preview only the widgets whose source it does not know", () => {
    const put = { op: "putWidget", tabId: "work", widget: OPEN_DEFECTS };
    const add = {
      op: "addTab",
      tabId: "release",
      title: "Release",
      widgets: [MODEL_COST],
      copyOf: null,
    };
    const dashboard = dashboardWith([defaultTab("work")]);
    expect(
      factoryDashboardSchemaV2.parse({
        ...dashboard,
        previews: [
          {
            ...preview,
            edits: [
              { ...put, widget: FUTURE },
              put,
              { ...add, widgets: [FUTURE, MODEL_COST] },
            ],
          },
        ],
      }),
    ).toEqual({ ...dashboard, previews: [{ ...preview, edits: [put, add] }] });
  });

  it("fails a preview that puts a malformed widget of a known source", () => {
    expect(
      factoryDashboardPreviewSchema.safeParse({
        ...preview,
        edits: [{ op: "putWidget", tabId: "overview", widget: malformed }],
      }).success,
    ).toBe(false);
  });
});

describe("widget rules", () => {
  it.each([
    [
      "a usage stat by day",
      { ...MODEL_COST, query: { ...MODEL_COST.query, bucket: "day" } },
      "query.bucket",
    ],
    [
      "a usage time series of the total",
      { ...COST_PER_DAY, query: { ...COST_PER_DAY.query, bucket: "total" } },
      "query.bucket",
    ],
    [
      "an agents column listed twice",
      byAgentWith({ columns: ["cost", "cost"] }),
      "query.columns",
    ],
    [
      "a seventh agents column",
      byAgentWith({ columns: [...SIX_COLUMNS, "costPerDelivery"] }),
      "query.columns",
    ],
    [
      "agents sorted by costByDay",
      byAgentWith({ sortBy: "costByDay" }),
      "query.sortBy",
    ],
  ])("refuses %s", (_name, widget, path) => {
    expect(refusedAt(factoryWidgetSchemaV2, widget)).toEqual([path]);
  });

  it("accepts six agents columns", () => {
    expect(
      refusedAt(factoryWidgetSchemaV2, byAgentWith({ columns: SIX_COLUMNS })),
    ).toEqual([]);
  });
});

describe("tab rules", () => {
  const release = customTab("release", [MODEL_COST]);

  it.each([
    ["accepts a tab that is not built in", release, []],
    [
      "refuses a built-in id on a tab that is not built in",
      { ...release, tabId: "work" },
      ["builtIn"],
    ],
    [
      "refuses another id on a built-in tab",
      { ...release, builtIn: true },
      ["builtIn"],
    ],
    [
      "refuses inherited widgets on a tab that is not built in",
      { ...release, inherited: [MODEL_COST] },
      ["inherited"],
    ],
  ])("%s", (_name, tab, paths) => {
    expect(refusedAt(factoryDashboardTabSchema, tab)).toEqual(paths);
  });
});

describe("edits", () => {
  const addTab = {
    op: "addTab",
    tabId: "release",
    title: "Release",
    widgets: [MODEL_COST],
    copyOf: null,
  };

  it("adds a tab under a free id", () => {
    expect(refusedAt(factoryDashboardEditSchema, addTab)).toEqual([]);
  });

  it.each(FACTORY_BUILT_IN_TAB_IDS)("refuses to add a tab as %s", (tabId) => {
    expect(refusedAt(factoryDashboardEditSchema, { ...addTab, tabId })).toEqual(
      ["tabId"],
    );
  });

  it.each([
    ["putWidget", { op: "putWidget", tabId: "work", widget: FUTURE }],
    ["addTab", { ...addTab, widgets: [FUTURE] }],
  ])("refuses to write an unknown source with %s", (_op, edit) => {
    expect(factoryDashboardEditSchema.safeParse(edit).success).toBe(false);
    expect(
      refusedAt(hostFactoryDashboardEditRequestSchema, {
        epicId: "epic-1",
        operationId: "op-1",
        versions: { layout: null, tabs: {} },
        edits: [edit],
      }),
    ).toEqual([expect.stringMatching(/^edits\.0\.widget/)]);
  });

  it("lets an agent bring a tab back, and not a person", () => {
    const edit = { op: "bringBackTab", tabId: "release" };
    expect(refusedAt(factoryDashboardEditSchema, edit)).toEqual([]);
    expect(refusedAt(factoryDashboardPersonEditSchema, edit)).toEqual(["op"]);
  });
});

describe("write requests", () => {
  const write = { epicId: "epic-1", operationId: "op-1" };
  const versions = { layout: null, tabs: { work: 1 } };
  const reset = { ...write, versions, tabId: "work", widgetIds: ["messages"] };

  it.each([
    [
      "edit",
      hostFactoryDashboardEditRequestSchema,
      { ...write, versions, edits: [{ op: "removeTab", tabId: "work" }] },
    ],
    [
      "undo",
      hostFactoryDashboardUndoRequestSchema,
      { ...write, changeSetId: "set-1" },
    ],
    ["reset", hostFactoryDashboardResetRequestSchemaV20, reset],
    [
      "request create",
      hostFactoryDashboardRequestRequestSchema,
      {
        ...write,
        action: "create",
        about: { kind: "tab", tabId: "work" },
        note: "Show cost",
        agentId: null,
      },
    ],
    [
      "request keep",
      hostFactoryDashboardRequestRequestSchema,
      { ...write, action: "keep", requestId: "request-1" },
    ],
  ])("%s refuses a key it does not know", (_name, schema, request) => {
    expect(schema.safeParse(request).success).toBe(true);
    expect(schema.safeParse({ ...request, extra: 1 }).success).toBe(false);
  });

  it("refuses widgets on a reset of all tabs", () => {
    const all = { ...reset, tabId: null };
    expect(refusedAt(hostFactoryDashboardResetRequestSchemaV20, all)).toEqual([
      "widgetIds",
    ]);
    expect(
      refusedAt(hostFactoryDashboardResetRequestSchemaV20, {
        ...all,
        widgetIds: null,
      }),
    ).toEqual([]);
  });
});

const REQUEST = {
  requestId: "request-1",
  about: { kind: "tab", tabId: "work" },
  note: "Show cost",
  agentId: "agent-1",
  state: "sent",
  reason: null,
  createdAt: 1,
  updatedAt: 2,
};

describe("a person's request", () => {
  it.each(FACTORY_DASHBOARD_REQUEST_STATES)(
    "has a reason when %s only if that is failed",
    (state) => {
      const failed = state === "failed";
      expect(
        refusedAt(factoryDashboardRequestSchema, { ...REQUEST, state }),
      ).toEqual(failed ? ["reason"] : []);
      expect(
        refusedAt(factoryDashboardRequestSchema, {
          ...REQUEST,
          state,
          reason: "No such metric",
        }),
      ).toEqual(failed ? [] : ["reason"]);
    },
  );
});

describe("write responses", () => {
  const dashboard = dashboardWith([defaultTab("work")]);
  const refusal = { rule: "last_tab", tabId: null };

  it.each([
    ["a write", hostFactoryDashboardWriteResponseSchema, { dashboard }],
    [
      "a request",
      hostFactoryDashboardRequestResponseSchema,
      { dashboard, request: REQUEST },
    ],
  ])("%s names a refusal exactly when refused", (_name, schema, answer) => {
    const at = (outcome: string, refused: object | null) =>
      refusedAt(schema, { ...answer, outcome, refusal: refused });
    expect(at("refused", refusal)).toEqual([]);
    expect(at("refused", null)).toEqual(["refusal"]);
    expect(at("applied", null)).toEqual([]);
    expect(at("applied", refusal)).toEqual(["refusal"]);
  });
});
