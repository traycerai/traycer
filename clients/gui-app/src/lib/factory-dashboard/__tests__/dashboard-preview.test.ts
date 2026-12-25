import type {
  FactoryDashboardPersonEdit,
  FactoryDashboardPreview,
} from "@traycer/protocol/host/factory-dashboard";
import { describe, expect, it } from "vitest";
import {
  BUILT_IN_TABS,
  ownTab,
} from "@/components/factory-dashboard/__tests__/dashboard-host-fixture";
import {
  previewCounts,
  previewMarks,
  previewSentence,
} from "@/lib/factory-dashboard/dashboard-preview";
import {
  tokens,
  modelCost,
  costPerDay,
  spendByAgent,
  put,
  narrowed,
  hidden,
  drawnAsBars,
  previewOf,
  byAgent,
  deliveries,
  sandboxesAsFigure,
} from "@/lib/factory-dashboard/__tests__/dashboard-preview-cases";

async function sentence(
  edits: readonly FactoryDashboardPersonEdit[],
  openTabId: string,
): Promise<string | null> {
  const preview = await previewOf(BUILT_IN_TABS, edits);
  return previewSentence({ preview, tabs: BUILT_IN_TABS, openTabId });
}

describe("what a preview says it adds and takes away", () => {
  it.each<{
    readonly change: string;
    readonly edit: FactoryDashboardPersonEdit;
    readonly said: string;
  }>([
    {
      change: "an added chart",
      edit: put("usage", spendByAgent),
      said: "Adds “Spend by agent”.",
    },
    {
      change: "a chart made narrower",
      edit: put("usage", narrowed(costPerDay)),
      said: "Makes “Est. model cost per day by harness” narrower.",
    },
    {
      change: "a new title",
      edit: put("usage", { ...modelCost, title: "Spend" }),
      said: "Renames “Est. model cost” to “Spend”.",
    },
    {
      change: "another way of drawing",
      edit: put("usage", drawnAsBars(costPerDay)),
      said: "Shows “Est. model cost per day by harness” as bars.",
    },
    {
      change: "another metric",
      edit: put("usage", {
        ...modelCost,
        source: "usage",
        query: { metric: "usage.tokens", bucket: "total", groupBy: null },
      }),
      said: "Changes what “Est. model cost” counts.",
    },
    {
      change: "a filter on the kinds of work",
      edit: put("work", {
        ...deliveries,
        source: "work",
        query: {
          metric: "work.firstDeliveries",
          per: null,
          bucket: "day",
          groupBy: "kind",
          filters: {
            traffic: "all",
            origins: null,
            kinds: ["pull_request", "review"],
            labels: null,
          },
        },
      }),
      said: "Counts only pull requests and reviews in “Deliveries per day by kind” on Work.",
    },
    {
      change: "dropped columns of a table",
      edit: put("usage", {
        ...byAgent,
        source: "agents",
        visualization: "table",
        query: { columns: ["costByDay", "cost"], sortBy: "cost", limit: 10 },
      }),
      said: "Drops turns and tokens from “By agent”.",
    },
    {
      change: "a hidden chart",
      edit: put("usage", hidden(tokens)),
      said: "Hides “Tokens”.",
    },
    {
      change: "a renamed tab",
      edit: { op: "renameTab", tabId: "usage", title: "Spend" },
      said: "Renames the tab “Usage” to “Spend”.",
    },
    {
      change: "a moved tab",
      edit: { op: "moveTab", tabId: "usage", index: 0 },
      said: "Moves the tab “Usage” to place 1.",
    },
    {
      change: "a removed tab",
      edit: { op: "removeTab", tabId: "work" },
      said: "Removes the tab “Work”.",
    },
    {
      change: "a new tab with charts",
      edit: {
        op: "addTab",
        tabId: "spend",
        title: "Spend",
        widgets: [tokens, modelCost],
        copyOf: null,
      },
      said: "Adds the tab “Spend” with 2 charts.",
    },
    {
      change: "a new tab with no charts",
      edit: {
        op: "addTab",
        tabId: "spend",
        title: "Spend",
        widgets: [],
        copyOf: null,
      },
      said: "Adds the empty tab “Spend”.",
    },
  ])("says $change as people read it", async ({ edit, said }) => {
    expect(await sentence([edit], "usage")).toBe(said);
  });

  it("says what changes in the list a sandboxes figure opens", async () => {
    const figure = sandboxesAsFigure({ sortBy: "charge", limit: 5 });
    const after = sandboxesAsFigure({ sortBy: "awake", limit: 20 });
    const tabs = BUILT_IN_TABS.map((tab) =>
      tab.tabId === "usage" ? { ...tab, effective: [figure] } : tab,
    );
    const preview = await previewOf(tabs, [put("usage", after)]);

    expect(previewSentence({ preview, tabs, openTabId: "usage" })).toBe(
      "Sorts “Machines” by time awake, and lists up to 20 rows in “Machines”, not 5.",
    );
  });

  it("says a tab is brought back", () => {
    const preview: FactoryDashboardPreview = {
      requestId: "request-1",
      agentId: "agent-canvas",
      at: 0,
      edits: [{ op: "bringBackTab", tabId: "spend" }],
      tabs: [ownTab("spend", "Spend", [])],
      removedTabIds: [],
      stale: false,
    };

    expect(
      previewSentence({ preview, tabs: BUILT_IN_TABS, openTabId: "usage" }),
    ).toBe("Brings back the tab “Spend”.");
  });

  it("names the tab of a chart that is not on the open one", async () => {
    expect(
      await sentence(
        [put("usage", spendByAgent), put("usage", hidden(tokens))],
        "overview",
      ),
    ).toBe("Adds “Spend by agent” to Usage, and hides “Tokens” on Usage.");
  });

  it("joins several changes into one sentence", async () => {
    expect(
      await sentence(
        [
          put("usage", spendByAgent),
          put("usage", narrowed(costPerDay)),
          put("usage", hidden(tokens)),
        ],
        "usage",
      ),
    ).toBe(
      "Adds “Spend by agent”, makes “Est. model cost per day by harness” narrower, and hides “Tokens”.",
    );
  });

  it("does not name the new tab on its own bar", async () => {
    expect(
      await sentence(
        [
          {
            op: "addTab",
            tabId: "spend",
            title: "Spend",
            widgets: [tokens],
            copyOf: null,
          },
          { op: "renameTab", tabId: "usage", title: "Costs" },
        ],
        "spend",
      ),
    ).toBe("Renames the tab “Usage” to “Costs”.");
  });

  it.each([
    {
      name: "the last of two names",
      titles: ["Spend", "Costs"],
      said: "Renames the tab “Usage” to “Costs”.",
      counted: "1 tab renamed",
    },
    {
      name: "nothing for a name taken back",
      titles: ["Spend", "Usage"],
      said: null,
      counted: null,
    },
  ])("says and counts $name", async ({ titles, said, counted }) => {
    const preview = await previewOf(
      BUILT_IN_TABS,
      titles.map((title) => ({ op: "renameTab", tabId: "usage", title })),
    );

    expect(
      previewSentence({ preview, tabs: BUILT_IN_TABS, openTabId: "usage" }),
    ).toBe(said);
    expect(previewCounts(preview, BUILT_IN_TABS)).toBe(counted);
  });

  it("says and counts nothing for an edit that changes nothing", async () => {
    const preview = await previewOf(BUILT_IN_TABS, [put("usage", tokens)]);

    expect(
      previewSentence({ preview, tabs: BUILT_IN_TABS, openTabId: "usage" }),
    ).toBeNull();
    expect(previewCounts(preview, BUILT_IN_TABS)).toBeNull();
    expect(previewMarks(preview, BUILT_IN_TABS, "usage").size).toBe(0);
  });
});
