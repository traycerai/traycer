import { waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { FactoryDashboardTab } from "@traycer/protocol/host/factory-dashboard";
import { BUILT_IN_TABS } from "@/components/factory-dashboard/__tests__/dashboard-host-fixture";
import {
  renderWorkDashboard,
  tabsWithWorkWidget,
  widgetCard,
} from "./work-dashboard-harness";

async function expectDetail(
  tabs: readonly FactoryDashboardTab[],
  detail: string,
): Promise<void> {
  renderWorkDashboard({ age: "current", tabs, overrides: {} });
  const card = await widgetCard("headlineDeliveries");
  await waitFor(() =>
    expect(within(card).getByTestId("factory-stat-detail").textContent).toBe(
      detail,
    ),
  );
}

describe("what the deliveries were", () => {
  it("names the largest kind under Work's own figure", async () => {
    await expectDetail(BUILT_IN_TABS, "7 pull requests, 7 other");
  });

  it("names each kind under a saved figure that is grouped by kind", async () => {
    await expectDetail(
      tabsWithWorkWidget("headlineDeliveries", (widget) =>
        widget.source === "work"
          ? { ...widget, query: { ...widget.query, groupBy: "kind" } }
          : widget,
      ),
      "7 Pull requests · 4 Reviews · 2 Artifacts",
    );
  });
});
