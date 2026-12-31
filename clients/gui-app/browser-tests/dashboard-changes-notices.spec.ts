import { expect, test, type Page } from "@playwright/test";
import { nextFrames } from "./support/fixtures.ts";
import {
  agentEdits,
  chartOf,
  held,
  heldChart,
  loadDashboard,
  openDialog,
  personEdits,
  REVIEWS_AGENT,
  writes,
} from "./support/task-dashboard.ts";

/** An agent hides the Work tab's chart of revisions, unasked. */
async function agentHidesRevised(page: Page): Promise<void> {
  const revised = await chartOf(page, "work", "revised");
  await agentEdits(
    page,
    REVIEWS_AGENT.id,
    [
      {
        op: "putWidget",
        tabId: "work",
        widget: { ...revised, layout: { ...revised.layout, hidden: true } },
      },
    ],
    [
      {
        action: "hidden",
        tabId: "work",
        tabTitle: "Work",
        widgetId: "revised",
        widgetTitle: "Revised",
      },
    ],
  );
  await page.evaluate(() => window.__taskDashboard?.refresh());
}

test("an unasked change says who made it and what, and Undo puts it back", async ({
  page,
}) => {
  await loadDashboard(page, "open=work");
  await openDialog(page);
  const revised = page.getByRole("heading", { name: "Revised" });
  await expect(revised).toBeVisible();
  await agentHidesRevised(page);
  const notice = page.getByTestId("dashboard-change-notice");
  await expect(notice).toContainText(
    `Agent ${REVIEWS_AGENT.title} hid the chart “Revised” on Dec 21.`,
  );
  await expect(revised).toHaveCount(0);

  await notice.getByRole("button", { name: "Undo" }).click();
  await expect(notice).toHaveCount(0);
  await expect(revised).toBeVisible();
  expect((await chartOf(page, "work", "revised")).layout.hidden).toBe(false);
});

test("one Undo brings back a removed tab and takes back the chart it moved", async ({
  page,
}) => {
  await loadDashboard(page, "open=overview");
  await openDialog(page);
  const costPerDay = await chartOf(page, "usage", "costPerDay");
  await agentEdits(
    page,
    REVIEWS_AGENT.id,
    [
      {
        op: "putWidget",
        tabId: "work",
        widget: { ...costPerDay, layout: { order: 9, span: 4, hidden: false } },
      },
      { op: "removeTab", tabId: "usage" },
    ],
    [
      {
        action: "removed",
        tabId: "usage",
        tabTitle: "Usage",
        widgetId: null,
        widgetTitle: null,
      },
      {
        action: "moved",
        tabId: "work",
        tabTitle: "Work",
        widgetId: "costPerDay",
        widgetTitle: "Cost per day",
      },
    ],
  );
  await page.evaluate(() => window.__taskDashboard?.refresh());
  const usage = page.getByRole("tab", { name: "Usage" });
  await expect(usage).toHaveCount(0);

  const notice = page.getByTestId("dashboard-change-notice");
  await notice.getByRole("button", { name: "Undo both" }).click();
  await expect(notice).toHaveCount(0);
  await expect(usage).toBeVisible();
  expect(await heldChart(page, "usage", "costPerDay")).not.toBeNull();
  expect(await heldChart(page, "work", "costPerDay")).toBeNull();
  expect(await writes(page)).toEqual(["undo"]);
});

test("a change that can no longer be undone is handed to the agent to put back", async ({
  page,
}) => {
  await loadDashboard(page, "open=work");
  await openDialog(page);
  await agentHidesRevised(page);
  const notice = page.getByTestId("dashboard-change-notice");
  await expect(notice.getByRole("button", { name: "Undo" })).toBeVisible();
  await personEdits(page, [
    { op: "renameTab", tabId: "work", title: "Deliveries" },
  ]);
  await page.evaluate(() => window.__taskDashboard?.refresh());
  await expect(notice.getByRole("button", { name: "Undo" })).toHaveCount(0);

  await notice.getByRole("button", { name: "Ask an agent" }).click();
  const form = page.getByRole("form", { name: "Changing" });
  await expect(
    form.getByRole("textbox", { name: "What should change" }),
  ).toHaveValue(
    `Put back what agent ${REVIEWS_AGENT.title} changed: it hid the chart “Revised” on Dec 21.`,
  );
  await expect(
    form.getByRole("button", { name: `Ask agent: ${REVIEWS_AGENT.title}` }),
  ).toBeVisible();
  expect((await held(page)).requests).toEqual([]);
});

test("Undo from the keyboard leaves the focus on the open tab", async ({
  page,
}) => {
  await loadDashboard(page, "open=work");
  await openDialog(page);
  await agentHidesRevised(page);
  const notice = page.getByTestId("dashboard-change-notice");
  // The computer takes its time, so the page is drawn while the undo is on its
  // way.
  const answer = await page.evaluateHandle(() => {
    const probe = window.__taskDashboard;
    if (probe === undefined) throw new Error("no probe");
    return probe.task.holdWrites();
  });
  const undo = notice.getByRole("button", { name: "Undo" });
  await undo.press("Enter");
  await expect(undo).toHaveAttribute("aria-disabled", "true");
  await nextFrames(page, 3);
  await answer.evaluate((release) => release());
  await expect(notice).toHaveCount(0);
  await expect(page.getByRole("tab", { name: "Work" })).toBeFocused();
});

test("Dismiss from the keyboard leaves the focus on the open tab", async ({
  page,
}) => {
  await loadDashboard(page, "open=work");
  await openDialog(page);
  await agentHidesRevised(page);
  const notice = page.getByTestId("dashboard-change-notice");
  await notice.getByRole("button", { name: "Dismiss" }).press("Enter");
  await expect(notice).toHaveCount(0);
  await expect(page.getByRole("tab", { name: "Work" })).toBeFocused();
});
