import { fireEvent, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { FactoryCustomMetricPoint } from "@traycer/protocol/host/factory-dashboard";
import { BUILT_IN_TABS } from "@/components/factory-dashboard/__tests__/dashboard-host-fixture";
import {
  customDefinition,
  customResponse,
  customWidget,
} from "@/lib/factory-dashboard/__tests__/factory-work-fixtures";
import { renderWorkDashboard, widgetCard } from "./work-dashboard-harness";

const TITLE = "Checks passed on first run";
const METRIC = customWidget({
  title: TITLE,
  layout: { order: 3.5, span: 2, hidden: false },
});

/** The shared task with one metric of an agent's own on Work. */
function renderMetric(points: readonly FactoryCustomMetricPoint[]) {
  return renderWorkDashboard({
    age: "current",
    tabs: BUILT_IN_TABS.map((tab) =>
      tab.tabId === "work"
        ? { ...tab, effective: [...tab.effective, METRIC] }
        : tab,
    ),
    overrides: {
      "host.factory.metrics.custom": () =>
        customResponse({
          definition: customDefinition({
            description: "Checks green on the first run",
            unit: "",
            kind: "count",
            target: null,
          }),
          points: [...points],
        }),
    },
  });
}

describe("an agent's own metric", () => {
  it("says it is reported by agents, in a copied image too", async () => {
    renderMetric([]);
    const note = await within(await widgetCard(METRIC.widgetId)).findByText(
      /Reported by agents/,
    );

    expect(note.closest("[data-usage-export-exclude]")).toBeNull();
  });

  it("says when nothing was reported, and asks an agent to report it", async () => {
    renderMetric([]);
    const card = await widgetCard(METRIC.widgetId);
    await within(card).findByText("No data in this period");
    expect(within(card).getByTestId("factory-stat-value").textContent).toBe(
      "—",
    );

    fireEvent.click(
      within(card).getByRole("button", {
        name: "Ask an agent to report this",
      }),
    );

    const request = await screen.findByRole("textbox", {
      name: "What should change",
    });
    expect(request).toHaveProperty("value", `Report ${TITLE}.`);
  });

  it("shows no figure under a label filter", async () => {
    renderMetric([{ dayIndex: 0, value: 7, samples: 7, denominator: null }]);
    const card = await widgetCard(METRIC.widgetId);
    await within(card).findByText("7 observations");

    fireEvent.click(await screen.findByRole("button", { name: "PR #7538" }));

    expect(within(card).getByText("Not available by label")).toBeTruthy();
    expect(within(card).getByTestId("factory-stat-value").textContent).toBe(
      "—",
    );
  });
});
