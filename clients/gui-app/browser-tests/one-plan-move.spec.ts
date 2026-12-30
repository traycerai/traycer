import { expect, test } from "@playwright/test";
import { boxOf, fixture, waitForFiniteAnimations } from "./support/fixtures.ts";

test("long move reviews scroll between fixed controls within the safe viewport", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto(fixture("one-plan-move"));
  const dialog = page.getByRole("dialog", { name: "Move Studio to Personal" });
  const body = dialog.getByTestId("one-plan-move-review-body");
  const title = dialog.getByRole("heading", {
    name: "Move Studio to Personal",
  });
  const confirm = dialog.getByRole("button", { name: "Move to Personal" });
  const last = body.getByText("Tool 24", { exact: true });
  await expect(confirm).toBeVisible();
  const waitForLayout = async (): Promise<void> => {
    await dialog.evaluate(async (node) => {
      await document.fonts.ready;
      await Promise.all(
        node.getAnimations().map((animation) => animation.finished),
      );
    });
  };
  await waitForLayout();

  const bounds = await boxOf(dialog);
  expect(bounds.x).toBeGreaterThanOrEqual(0);
  expect(bounds.y).toBeGreaterThanOrEqual(0);
  expect(bounds.x + bounds.width).toBeLessThanOrEqual(1280);
  expect(bounds.y + bounds.height).toBeLessThanOrEqual(720);
  const top = await boxOf(title);
  const bottom = await boxOf(confirm);
  await expect(last).not.toBeInViewport();
  await body.hover();
  await page.mouse.wheel(0, 5000);
  await expect(last).toBeInViewport({ ratio: 1 });
  expect(await body.evaluate((node) => node.scrollTop)).toBeGreaterThan(0);
  expect(await boxOf(title)).toEqual(top);
  expect(await boxOf(confirm)).toEqual(bottom);
  await expect(title).toBeInViewport({ ratio: 1 });
  await expect(confirm).toBeInViewport({ ratio: 1 });

  await page.setViewportSize({ width: 640, height: 480 });
  for (const left of [60, 0]) {
    await page.evaluate((inset) => {
      const { style } = document.documentElement;
      style.setProperty("--safe-area-inset-left", String(inset) + "px");
      style.setProperty("--safe-area-inset-right", String(60 - inset) + "px");
    }, left);
    await waitForLayout();
    const landscape = await boxOf(dialog);
    expect(landscape.x).toBeGreaterThanOrEqual(left);
    expect(landscape.x + landscape.width).toBeLessThanOrEqual(580 + left);
    await expect(title).toBeInViewport({ ratio: 1 });
    await expect(confirm).toBeInViewport({ ratio: 1 });
  }
});

test("a Personal review keeps provider lines together, below the provider on a phone", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto(`${fixture("one-plan-move")}?screen=3`);
  const dialog = page.getByRole("dialog", {
    name: "Move Studio-MacBook-Pro to Personal",
  });
  const shared = dialog.getByTestId("one-plan-move-section-move");
  const stay = dialog.getByTestId("one-plan-move-section-stay");
  await expect(dialog.getByRole("heading", { level: 3 })).toHaveText([
    "Shared with your computers in Personal",
    "Stays the same on this Mac",
  ]);
  await expect(
    shared.getByTestId("move-group-opencode").getByRole("listitem"),
  ).toHaveText("Turned on");
  await expect(
    shared.getByTestId("move-group-cursor").getByRole("listitem"),
  ).toHaveText("Turned on");
  const claude = stay.getByTestId("move-group-claude");
  await expect(claude.getByRole("listitem")).toHaveText([
    "Uses the Claude Code installed on this Mac",
    "ANTHROPIC_API_KEY stays cleared",
  ]);
  await expect(
    stay.getByTestId("move-group-codex").getByRole("listitem"),
  ).toHaveText([
    "Uses the Codex installed on this Mac",
    "Connectors: node_repl, computer-use (off)",
  ]);
  await expect(
    stay.getByTestId("move-group-opencode").getByRole("listitem"),
  ).toHaveText("Connected to OpenAI");
  await waitForFiniteAnimations(page);
  const name = claude.getByText("Claude Code", { exact: true });
  const details = claude.getByRole("list");
  expect((await boxOf(details)).x).toBeGreaterThan((await boxOf(name)).x);
  await page.setViewportSize({ width: 390, height: 844 });
  await waitForFiniteAnimations(page);
  const phoneName = await boxOf(name);
  const phoneDetails = await boxOf(details);
  expect(phoneDetails.x).toBe(phoneName.x);
  expect(phoneDetails.y).toBeGreaterThanOrEqual(phoneName.y + phoneName.height);
  const bounds = await boxOf(dialog);
  expect(bounds.y + bounds.height).toBe(844);
  await expect(
    dialog.getByRole("button", { name: "Move to Personal" }),
  ).toBeInViewport({ ratio: 1 });
});

test("each provider expands and folds its own connectors", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto(`${fixture("one-plan-move")}?connectors=1`);
  const dialog = page.getByRole("dialog");
  const stay = dialog.getByTestId("one-plan-move-section-stay");
  for (const [provider, label] of [
    ["claude", "Claude Code"],
    ["codex", "Codex"],
    ["copilot", "Copilot"],
    ["cursor", "Cursor"],
    ["opencode", "OpenCode"],
  ] as const) {
    const group = stay.getByTestId(`move-group-${provider}`);
    await expect(group.getByText(label, { exact: true })).toBeVisible();
    await expect(group.getByText(/and 25 more$/u)).toBeVisible();
    await expect(
      group.getByText("write-changelog", { exact: true }),
    ).toHaveCount(0);

    const folded = await boxOf(stay);
    await group.getByRole("button", { name: "Show all" }).click();
    const last = group.getByText("write-changelog", { exact: true });
    await expect(last).toHaveCount(1);
    await last.scrollIntoViewIfNeeded();
    await expect(last).toBeInViewport({ ratio: 1 });
    await expect(
      group.getByRole("button", { name: "Show less" }),
    ).toBeVisible();
    expect((await boxOf(stay)).height - folded.height).toBeLessThan(270);
    await expect(
      dialog.getByRole("button", { name: "Move to Personal" }),
    ).toBeInViewport({ ratio: 1 });
    await group.getByRole("button", { name: "Show less" }).click();
    await expect(last).toHaveCount(0);
  }
});

test("choice variables are named radio groups and respond to keyboard input", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto(`${fixture("one-plan-move")}?screen=4`);
  const dialog = page.getByRole("dialog", {
    name: "Move Work-MacBook to Personal",
  });
  const nodeOptions = dialog.getByRole("radiogroup", { name: "NODE_OPTIONS" });
  const ghHost = dialog.getByRole("radiogroup", { name: "GH_HOST" });
  await expect(nodeOptions).toBeVisible();
  await expect(ghHost).toBeVisible();
  const personal = nodeOptions.getByRole("radio", { name: /Use Personal's/u });
  const keep = nodeOptions.getByRole("radio", { name: /Keep this Mac's/u });
  await personal.focus();
  await expect(personal).toBeFocused();
  await page.keyboard.press("ArrowRight");
  await expect(keep).toBeChecked();
  await page.keyboard.press("Tab");
  const next = ghHost.getByRole("radio", { name: /Use Personal's/u });
  await expect(next).toBeFocused();
  await expect(next).toBeChecked();
  await page.keyboard.press("ArrowDown");
  await expect(
    ghHost.getByRole("radio", { name: /Keep this Mac's/u }),
  ).toBeChecked();
  await expect(keep).toBeChecked();
});
