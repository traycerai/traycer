import { describe, expect, it } from "vitest";
import {
  defaultFactoryDashboard,
  fitDashboardTabs,
  shownDashboardTab,
  withDashboardEdits,
} from "@/lib/factory-dashboard/dashboard-tabs";

const DASHBOARD = defaultFactoryDashboard("epic-1");
const titles = (tabs: typeof DASHBOARD.tabs) => tabs.map((tab) => tab.title);

describe("shownDashboardTab", () => {
  it("shows the first tab when none is asked for", () => {
    expect(shownDashboardTab(DASHBOARD.tabs, null).title).toBe("Overview");
  });

  it("shows the first tab once the one asked for is gone", () => {
    expect(shownDashboardTab(DASHBOARD.tabs, "work").title).toBe("Work");
    expect(shownDashboardTab(DASHBOARD.tabs, "releases").title).toBe(
      "Overview",
    );
  });
});

describe("fitDashboardTabs", () => {
  /** Five tabs of 100 with 20 between: all need 580, the menu 80. */
  const fit = (available: number, openIndex: number) =>
    fitDashboardTabs({
      widths: [100, 100, 100, 100, 100],
      gap: 20,
      available,
      foldWidth: 80,
      openIndex,
    });

  it("folds nothing while every tab fits", () => {
    expect(fit(580, 4)).toEqual({ shown: [0, 1, 2, 3, 4], folded: [] });
  });

  it("folds from the end, making room for the menu", () => {
    expect(fit(460, 0)).toEqual({ shown: [0, 1, 2], folded: [3, 4] });
  });

  it("keeps the open tab in the last place rather than fold it", () => {
    expect(fit(460, 4)).toEqual({ shown: [0, 1, 4], folded: [2, 3] });
  });

  it("keeps the open tab alone where no two fit", () => {
    expect(fit(150, 2)).toEqual({ shown: [2], folded: [0, 1, 3, 4] });
  });
});

describe("withDashboardEdits", () => {
  it("draws a new name and place ahead of the answer, and no other edit", () => {
    const shown = withDashboardEdits(DASHBOARD, [
      { op: "renameTab", tabId: "usage", title: "Spend" },
      { op: "moveTab", tabId: "usage", index: 0 },
      { op: "removeTab", tabId: "work" },
    ]);

    expect(titles(shown.tabs)).toEqual(["Spend", "Overview", "Work"]);
  });
});
