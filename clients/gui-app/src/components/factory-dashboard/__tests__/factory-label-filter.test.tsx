import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { FACTORY_WORK_LABEL_FILTER_MAX } from "@traycer/protocol/host/factory-dashboard";
import { workItemsAnswer } from "@/components/factory-dashboard/__tests__/dashboard-figures-fixture";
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
    const user = userEvent.setup();
    const { lists } = renderShared();
    await user.click(await screen.findByTestId("factory-recent-work-filter"));

    await user.type(
      screen.getByTestId("factory-label-filter-input"),
      "area: web{Enter}",
    );

    expect(screen.getByTestId("factory-label-filter-chip").textContent).toBe(
      "area: web",
    );
    await expectFigure("headlineDeliveries", "0");
    expect(lists.at(-1)?.labels).toEqual([{ key: "area", value: "web" }]);
    const recent = await widgetCard("recentWork");
    await within(recent).findByText("No work matches these filters.");
  });

  it("goes back to the open field once a label is removed", async () => {
    const user = userEvent.setup();
    renderShared();
    await user.click(await screen.findByTestId("factory-recent-work-filter"));
    await user.type(
      screen.getByTestId("factory-label-filter-input"),
      "area: web{Enter}",
    );
    await user.click(screen.getByTestId("factory-label-filter-add"));
    const field = screen.getByTestId("factory-label-filter-input");
    await user.type(field, "area: a");

    await user.click(screen.getByTestId("factory-label-filter-chip"));

    expect(screen.queryByTestId("factory-label-filter-chip")).toBeNull();
    expect(document.activeElement).toBe(field);
  });

  it("adds no label past the limit from the open field", async () => {
    const user = userEvent.setup();
    renderWorkDashboard({
      age: "current",
      tabs: BUILT_IN_TABS,
      // The rows stay, whatever the filter, so a row's label can be pressed.
      overrides: {
        "host.work.items.list": (request) =>
          workItemsAnswer({ ...request, labels: null }),
      },
    });
    await user.click(await screen.findByTestId("factory-recent-work-filter"));
    for (let index = 1; index < FACTORY_WORK_LABEL_FILTER_MAX; index += 1) {
      await user.type(
        screen.getByTestId("factory-label-filter-input"),
        `area: ${String(index)}{Enter}`,
      );
      await user.click(screen.getByTestId("factory-label-filter-add"));
    }
    // A typed label keeps the field open while a row's label fills the filter.
    const field = screen.getByTestId("factory-label-filter-input");
    await user.type(field, "area: last");
    const [rowLabel] = await screen.findAllByRole("button", {
      name: "PR #7538",
    });
    await user.click(rowLabel);

    await user.type(field, "{Enter}");

    expect(screen.getAllByTestId("factory-label-filter-chip")).toHaveLength(
      FACTORY_WORK_LABEL_FILTER_MAX,
    );
  });
});
