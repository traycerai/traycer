import { expect, test } from "@playwright/test";
import { boxOf, centreOf, wheelsDelivered } from "./support/fixtures.ts";
import {
  chartOf,
  continueInChat,
  held,
  loadDashboard,
  openDialog,
  preview,
  reopenAfter,
  sendDraft,
} from "./support/task-dashboard.ts";

test("a new tab asked for from + is a preview until Keep makes it a tab", async ({
  page,
}) => {
  await loadDashboard(page, "open=overview");
  await openDialog(page);
  await page.getByRole("button", { name: "New tab" }).click();
  await expect(page.getByRole("form", { name: "New tab" })).toBeVisible();
  const request = await continueInChat(
    page,
    "What the new tab should show",
    "What goes out in the next release",
  );
  expect(request.about).toEqual({ kind: "newTab", copyOf: null });
  await sendDraft(page, request);
  const deliveries = await chartOf(page, "work", "firstDeliveries");
  await preview(page, request.requestId, [
    {
      op: "addTab",
      tabId: "releases",
      title: "Releases",
      copyOf: null,
      widgets: [deliveries],
    },
  ]);
  await reopenAfter(page);
  const tab = page.getByRole("tab", { name: /^Releases/ });
  await expect(tab).toHaveAccessibleName("Releases Preview");
  await tab.click();
  const bar = page.getByTestId("dashboard-preview-bar");
  await expect(bar).toContainText("a new tab, Releases");
  const tabIds = async () => (await held(page)).tabs.map((one) => one.tabId);
  expect(await tabIds()).not.toContain("releases");

  await bar.getByRole("button", { name: "Keep" }).click();
  await expect(bar).toHaveCount(0);
  await expect(tab).toHaveAccessibleName("Releases");
  expect(await tabIds()).toContain("releases");
});

test("resetting all tabs waits for the second press, then brings back the built-in ones", async ({
  page,
}) => {
  await loadDashboard(page, "tabs=own");
  await openDialog(page);
  await page.getByRole("button", { name: "Dashboard menu" }).click();
  await page
    .getByRole("menuitem", { name: "Reset all tabs to default" })
    .click();
  const confirm = page.getByRole("button", { name: "Reset all tabs" });
  await expect(confirm).toBeVisible();
  const tabIds = async () => (await held(page)).tabs.map((one) => one.tabId);
  expect(await tabIds()).toEqual(["releases", "testRuns", "cost"]);

  await confirm.click();
  await expect(page.getByRole("tab")).toHaveText(["Overview", "Work", "Usage"]);
  expect(await tabIds()).toEqual(["overview", "work", "usage"]);
});

test.describe("on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

  test("Change dashboard opens at the bottom, and a chart above can still be scrolled to and picked", async ({
    page,
  }) => {
    await loadDashboard(page, "open=work");
    await openDialog(page);
    await page.getByRole("button", { name: "Dashboard menu" }).click();
    await page.getByRole("menuitem", { name: "Change dashboard" }).click();
    const form = page.getByRole("form", { name: "Changing" });
    const panel = page.getByRole("tabpanel");
    await expect(form).toBeVisible();
    const inViewportAtBottom = async () => {
      await expect(form).toBeInViewport({ ratio: 1 });
      const sheet = await boxOf(form);
      const above = await boxOf(panel);
      expect(sheet.y).toBeGreaterThanOrEqual(above.y + above.height - 1);
      // The sheet ends where the screen does, but for the phone's own gutter.
      expect(844 - (sheet.y + sheet.height)).toBeLessThan(40);
    };
    await inViewportAtBottom();

    const chart = page.getByRole("button", {
      name: "Change Recent work",
    });
    await expect(chart).not.toBeInViewport({ ratio: 0.5 });
    const over = await centreOf(panel);
    await page.mouse.move(over.x, over.y);
    await wheelsDelivered(page, [{ deltaX: 0, deltaY: 1_200 }], 0);
    await expect(chart).toBeInViewport({ ratio: 0.5 });
    await chart.click();
    await expect(chart).toHaveAttribute("aria-pressed", "true");
    await expect(form).toContainText("Recent work");
    await inViewportAtBottom();
  });
});

test("a chart is hidden by the second press on Hide, never by the first", async ({
  page,
}) => {
  await loadDashboard(page, "open=work");
  await openDialog(page);
  const heading = page.getByRole("heading", { name: "Revised" });
  const open = () =>
    page.getByRole("button", { name: "Menu of Revised" }).click();
  await open();
  await page.getByRole("menuitem", { name: "Hide" }).click();
  const armed = page.getByRole("menuitem", { name: "Click again to hide" });
  await expect(armed).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(armed).toHaveCount(0);
  await expect(heading).toBeVisible();
  expect((await chartOf(page, "work", "revised")).layout.hidden).toBe(false);

  await open();
  await page.getByRole("menuitem", { name: "Hide" }).click();
  await armed.click();
  await expect(heading).toHaveCount(0);
  expect((await chartOf(page, "work", "revised")).layout.hidden).toBe(true);
});
