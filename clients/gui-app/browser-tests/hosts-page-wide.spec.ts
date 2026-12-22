import { expect, test } from "@playwright/test";

import { fixture } from "./support/fixtures.ts";

test("Hosts uses a wide column and keeps all tabs on one row", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1800, height: 1100 });
  await page.goto(fixture("hosts-page-wide"));

  const twoPane = page.getByTestId("hosts-two-pane");
  await expect(twoPane).toBeVisible();
  const shell = page.locator("[data-settings-panel-shell]");
  await expect(shell).toBeVisible();
  expect((await shell.boundingBox())?.width).toBeGreaterThan(1024);

  const triggers = page.locator("[data-slot=tabs-trigger]");
  await expect(triggers).toHaveCount(7);
  const tops = await triggers.evaluateAll((nodes) =>
    nodes.map((node) => node.getBoundingClientRect().top),
  );
  expect(Math.max(...tops) - Math.min(...tops)).toBeLessThanOrEqual(0.5);
});

test("a narrow host detail keeps its selected section as it widens", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1024, height: 768 });
  await page.goto(fixture("hosts-page-wide"));
  const select = page.getByTestId("host-overview-tab-select");
  await expect(select).toHaveText("Worktrees");
  await select.click();
  await page.getByRole("option", { name: "Diagnostics" }).click();
  await expect(
    page.getByRole("tabpanel", { name: "Diagnostics" }),
  ).toContainText("Diagnostics");
  await page.setViewportSize({ width: 1600, height: 900 });
  await expect(
    page.getByRole("tab", { name: "Diagnostics", selected: true }),
  ).toBeVisible();
  await expect(select).toHaveCount(0);
  const tabs = page.getByRole("tab");
  await expect(tabs).toHaveCount(7);
  const tops = await tabs.evaluateAll((nodes) =>
    nodes.map((node) => node.getBoundingClientRect().top),
  );
  expect(Math.max(...tops) - Math.min(...tops)).toBeLessThanOrEqual(0.5);
  await page.getByRole("tab", { name: "Diagnostics" }).press("ArrowRight");
  await expect(
    page.getByRole("tab", { name: "Overview", selected: true }),
  ).toBeFocused();
});

test("Hosts column stops at 1536px and centres in the Settings pane", async ({
  page,
}) => {
  await page.setViewportSize({ width: 2560, height: 1300 });
  await page.goto(fixture("hosts-page-wide"));

  await expect(page.getByTestId("hosts-two-pane")).toBeVisible();
  const shell = page.locator("[data-settings-panel-shell]");
  await expect(shell).toBeVisible();
  const shellBox = await shell.boundingBox();
  const paneBox = await page
    .locator("[data-settings-panel-pane]")
    .boundingBox();
  expect(shellBox?.width).toBe(1536);
  expect(shellBox?.x).toBeCloseTo(
    (paneBox?.x ?? 0) + ((paneBox?.width ?? 0) - 1536) / 2,
    0,
  );
});

test("General Settings keeps the standard 1024px column", async ({ page }) => {
  await page.setViewportSize({ width: 1800, height: 1100 });
  await page.goto(fixture("hosts-page-wide") + "?page=general");

  const shell = page.locator("[data-settings-panel-shell]");
  await expect(shell).toBeVisible();
  await expect(shell.locator("h1")).toHaveText("General");
  expect((await shell.boundingBox())?.width).toBe(1024);
});

test("compact Hosts keeps the standard 1024px column", async ({ page }) => {
  await page.setViewportSize({ width: 1800, height: 1100 });
  await page.goto(fixture("hosts-page-wide") + "?density=compact");

  await expect(page.getByTestId("hosts-two-pane")).toBeVisible();
  const shell = page.locator("[data-settings-panel-shell]");
  await expect(shell).toBeVisible();
  expect((await shell.boundingBox())?.width).toBe(1024);
});

test("phone Hosts shows the list without widening past the viewport", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(fixture("hosts-page-wide"));

  await expect(page.getByTestId("hosts-list-pane")).toBeVisible();
  await expect(page.getByTestId("hosts-two-pane")).toHaveCount(0);
  const shell = page.locator("[data-settings-panel-shell]");
  await expect(shell).toBeVisible();
  expect((await shell.boundingBox())?.width).toBeLessThanOrEqual(390);
  expect(await shell.evaluate((node) => getComputedStyle(node).maxWidth)).toBe(
    "1024px",
  );
});

test("The staging verification command and controls fit a narrow Hosts panel", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 700 });
  await page.goto(`${fixture("hosts-page-wide")}?blocked=1`);
  await page.getByRole("button", { name: "Verify key" }).click();
  const review = page.getByRole("region", { name: "Linux VM" });
  await expect(
    review.getByText("~/.traycer/cli/staging/bin/traycer host status"),
  ).toBeVisible();
  await expect(review.getByRole("textbox")).toBeInViewport();
  await expect(
    review.getByRole("button", { name: "Review key" }),
  ).toBeInViewport();
  expect(
    await review.evaluate((node) => node.scrollWidth - node.clientWidth),
  ).toBe(0);
});
