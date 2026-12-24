import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { BUILT_IN_TABS } from "@/components/factory-dashboard/__tests__/dashboard-host-fixture";
import { renderWorkDashboard, widgetCard } from "./work-dashboard-harness";

function renderShared() {
  return renderWorkDashboard({
    age: "current",
    tabs: BUILT_IN_TABS,
    overrides: {},
  });
}

async function expectFigure(widgetId: string, value: string): Promise<void> {
  const card = await widgetCard(widgetId);
  await waitFor(() =>
    expect(within(card).getByTestId("factory-stat-value").textContent).toBe(
      value,
    ),
  );
}

describe("the dashboard's label filter", () => {
  it("filters by a row's label, in the row's words", async () => {
    const { lists } = renderShared();
    await expectFigure("headlineDeliveries", "14");

    fireEvent.click(await screen.findByRole("button", { name: "PR #7538" }));

    expect(screen.getByTestId("factory-label-filter-chip").textContent).toBe(
      "PR #7538",
    );
    await expectFigure("headlineDeliveries", "1");
    await waitFor(() =>
      expect(lists.at(-1)?.labels).toEqual([
        { key: "github.pr", value: "acme/app#7538" },
      ]),
    );
    // Cost has no label to go by; deliveries do.
    const cost = await widgetCard("costPerDelivery");
    expect(within(cost).getByText("Not available by label")).toBeTruthy();
  });

  it("adds a label that was typed", async () => {
    const { lists } = renderShared();
    fireEvent.click(await screen.findByTestId("factory-recent-work-filter"));
    const field = screen.getByTestId("factory-label-filter-input");
    fireEvent.change(field, { target: { value: "area: web" } });
    const form = field.closest("form");
    if (form === null) throw new Error("the label field has no form");

    fireEvent.submit(form);

    expect(screen.getByTestId("factory-label-filter-chip").textContent).toBe(
      "area: web",
    );
    await expectFigure("headlineDeliveries", "0");
    expect(lists.at(-1)?.labels).toEqual([{ key: "area", value: "web" }]);
  });
});
