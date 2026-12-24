import { expect, test } from "@playwright/test";
import { fixture, nextFrames } from "./support/fixtures.ts";
import { THEME_PRESETS, type ThemePreset } from "../src/lib/theme-presets";
import { compositeColor, paintedContrast } from "./support/color-contrast.ts";

declare global {
  interface Window {
    __setGitTreeTheme: (preset: ThemePreset, mode: "light" | "dark") => void;
  }
}

test("the Git tree keeps status, name and coloured counts in their own columns", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  for (const dark of [false, true]) {
    await page.goto(`${fixture("git-tree-rows")}?dark=${dark ? "1" : "0"}`);
    const row = page.locator('[data-item-path="src/retry.ts"]');
    await expect(row).toBeVisible();
    await nextFrames(page, 2);
    const status = row.locator('[data-item-section="git"]');
    const name = row.locator('[data-item-section="content"]');
    const stats = row.locator('[data-item-section="decoration"]');
    const statusBox = await status.boundingBox();
    const nameBox = await name.boundingBox();
    const statsBox = await stats.boundingBox();
    if (statusBox === null || nameBox === null || statsBox === null)
      throw new Error("Missing Git row boxes");
    expect(statusBox.x + statusBox.width).toBeLessThanOrEqual(nameBox.x);
    expect(nameBox.x + nameBox.width).toBeLessThanOrEqual(statsBox.x + 1);
    await expect(stats).toContainText("+2 -1");
    const colors = await stats
      .locator("span span")
      .evaluateAll((parts) =>
        parts.map((part) => getComputedStyle(part).color),
      );
    expect(new Set(colors).size).toBeGreaterThan(1);
    await page.screenshot({
      path: test.info().outputPath(`git-tree-${dark ? "dark" : "light"}.png`),
    });
  }
});

test("Git status letters and both delta numbers read in built-in themes", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(fixture("git-tree-rows"));
  await page.addStyleTag({
    content:
      "*, *::before, *::after { transition: none !important; animation: none !important; }",
  });
  const themes = (["light", "dark"] as const).flatMap((mode) =>
    THEME_PRESETS.map(({ id }) => ({ id, mode })),
  );
  for (const { id, mode } of themes) {
    await page.evaluate(
      ([preset, scheme]) => window.__setGitTreeTheme(preset, scheme),
      [id, mode] as const,
    );
    await expect(page.locator("html")).toHaveAttribute("data-theme", id);
    await expect(page.locator("html")).toHaveClass(new RegExp(`\\b${mode}\\b`));
    await nextFrames(page, 2);
    for (const status of [
      "retry",
      "added",
      "deleted",
      "renamed",
      "conflicted",
    ]) {
      const row = page.locator(`[data-item-path="src/${status}.ts"]`);
      await expect(row).toBeVisible();
      const states = [
        "rest",
        ...(["dracula", "traycer-green", "tokyo-night"].includes(id)
          ? ["hover", "selected"]
          : []),
      ];
      for (const state of states) {
        if (state === "hover") await row.hover();
        if (state === "selected") await row.click();
        const colors = await row.evaluate((element) => {
          const badge = element.querySelector('[data-item-section="git"]');
          const decoration = element.querySelector(
            '[data-item-section="decoration"]',
          );
          if (
            !(badge instanceof HTMLElement) ||
            !(decoration instanceof HTMLElement)
          )
            throw new Error("Missing row parts");
          const parts = Array.from(
            decoration.querySelectorAll("span span"),
          ).filter(
            (part) => part.textContent === "+2" || part.textContent === "-1",
          );
          return {
            badgeInk: getComputedStyle(badge).color,
            badgeFill: getComputedStyle(badge).backgroundColor,
            rowFill: getComputedStyle(element).backgroundColor,
            base: getComputedStyle(document.documentElement)
              .getPropertyValue("--background")
              .trim(),
            delta: parts.map((part) => getComputedStyle(part).color),
          };
        });
        const rowBackground = compositeColor(colors.rowFill, colors.base);
        expect(
          paintedContrast(colors.badgeInk, colors.badgeFill, rowBackground),
          `${mode}/${id}/${status}/${state} badge`,
        ).toBeGreaterThanOrEqual(4.5);
        expect(colors.delta).toHaveLength(2);
        for (const ink of colors.delta)
          expect(
            paintedContrast(ink, rowBackground, rowBackground),
            `${mode}/${id}/${status}/${state} delta ${JSON.stringify(colors)} bg=${rowBackground}`,
          ).toBeGreaterThanOrEqual(4.5);
      }
      const listStatus = status === "retry" ? "modified" : status;
      const listColors = await page
        .getByTestId(`git-list-${listStatus}`)
        .evaluate((element) => {
          const badge = element.querySelector("[aria-label]");
          const stats = element.querySelector(
            '[data-testid="git-changed-file-stats"]',
          );
          if (
            !(badge instanceof HTMLElement) ||
            !(stats instanceof HTMLElement)
          )
            throw new Error("Missing list parts");
          return {
            ink: getComputedStyle(badge).color,
            fill: getComputedStyle(badge).backgroundColor,
            base: getComputedStyle(document.documentElement)
              .getPropertyValue("--background")
              .trim(),
            delta: Array.from(stats.querySelectorAll(":scope > span")).map(
              (part) => getComputedStyle(part).color,
            ),
          };
        });
      expect(
        paintedContrast(listColors.ink, listColors.fill, listColors.base),
        `${mode}/${id}/${status} list badge`,
      ).toBeGreaterThanOrEqual(4.5);
      expect(listColors.delta).toHaveLength(2);
      for (const ink of listColors.delta)
        expect(
          paintedContrast(ink, listColors.base, listColors.base),
          `${mode}/${id}/${status} list delta`,
        ).toBeGreaterThanOrEqual(4.5);
    }
  }
});

test("wide installed phone keeps its Git tree ordering", async ({ page }) => {
  await page.setViewportSize({ width: 1200, height: 900 });
  await page.goto(`${fixture("git-tree-rows")}?native=1`);
  const row = page.locator('[data-item-path="src/retry.ts"]');
  await expect(row).toBeVisible();
  const order = await row
    .locator('[data-item-section="git"]')
    .evaluate((element) => getComputedStyle(element).order);
  expect(order).toBe("0");
  const listColors = await page
    .getByTestId("git-list-added")
    .evaluate((element) => {
      const badge = element.querySelector("[aria-label]");
      const stats = element.querySelector(
        '[data-testid="git-changed-file-stats"]',
      );
      const delta = stats?.firstElementChild;
      if (
        !(badge instanceof HTMLElement) ||
        !(stats instanceof HTMLElement) ||
        !(delta instanceof HTMLElement)
      )
        throw new Error("Missing list parts");
      const probe = document.createElement("span");
      probe.style.color = "var(--success)";
      element.append(probe);
      const expected = getComputedStyle(probe).color;
      const result = {
        badge: getComputedStyle(badge).color,
        delta: getComputedStyle(delta).color,
        expected,
      };
      probe.remove();
      return result;
    });
  expect(listColors.badge).toBe(listColors.expected);
  expect(listColors.delta).toBe(listColors.expected);
});

test("long Git names leave their counts visible in tree and list", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(fixture("git-tree-rows"));
  const treeRow = page.locator(
    '[data-item-path="src/integrations/carriers/north-america/webhooks/normalize-delivery-update.ts"]',
  );
  await expect(treeRow).toBeVisible();
  const stats = treeRow.locator('[data-item-section="decoration"]');
  await expect(stats).toContainText("+2 -1");
  const [treeBox, statsBox] = await Promise.all([
    treeRow.boundingBox(),
    stats.boundingBox(),
  ]);
  if (treeBox === null || statsBox === null)
    throw new Error("Missing tree bounds");
  expect(statsBox.width).toBeGreaterThanOrEqual(55);
  expect(statsBox.x + statsBox.width).toBeLessThanOrEqual(
    treeBox.x + treeBox.width + 1,
  );
  const list = page.getByTestId("git-long-list-row");
  const name = list.locator("span.relative").first();
  const listStats = list.getByTestId("git-changed-file-stats");
  const [nameBox, listStatsBox] = await Promise.all([
    name.boundingBox(),
    listStats.boundingBox(),
  ]);
  if (nameBox === null || listStatsBox === null)
    throw new Error("Missing list bounds");
  expect(nameBox.width).toBeGreaterThan(100);
  expect(nameBox.x + nameBox.width).toBeLessThanOrEqual(listStatsBox.x + 1);
  await page.screenshot({
    path: test.info().outputPath("git-long-name.png"),
    animations: "disabled",
  });
});
