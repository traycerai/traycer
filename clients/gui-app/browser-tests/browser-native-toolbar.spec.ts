import { expect, test } from "@playwright/test";
import { boxOf, centreOf, fixture, nextFrames } from "./support/fixtures.ts";

test("native browser controls stay reachable down to 150px with and without Release", async ({
  page,
}) => {
  page.on("pageerror", (error) => {
    throw error;
  });
  await page.goto(fixture("browser-native-toolbar"));
  const tile = page.getByTestId("tile");
  const address = tile.getByRole("textbox", { name: "Browser address" });
  const release = tile.getByRole("button", { name: "Release" });
  const more = tile.getByRole("button", { name: "More browser controls" });
  await expect(release).toBeVisible();
  await nextFrames(page, 2);
  const wideHeight = (await boxOf(tile)).height;
  await expect(tile.getByText("Controlling")).toBeVisible();

  // Check every width and exercise More for every distinct row layout.
  const { smallest, widths } = await tile.evaluate((root) => {
    const input = root.querySelector("input");
    if (!input) throw new Error("Missing address field");
    const layouts = new Map<string, number>();
    const buttons = Array.from(root.querySelectorAll("button"));
    let minimum = Infinity;
    for (let width = 150; width <= 640; width++) {
      root.style.width = String(width) + "px";
      minimum = Math.min(minimum, input.getBoundingClientRect().width);
      const layout = buttons
        .map((button) => Number(button.offsetWidth > 0))
        .join("");
      if (!layouts.has(layout)) layouts.set(layout, width);
    }
    return { smallest: minimum, widths: [...layouts.values()] };
  });
  expect.soft(smallest).toBeGreaterThanOrEqual(60);
  const controls = [
    "Back",
    "Forward",
    "Reload",
    "Open in default browser",
    "Responsive viewport",
    "Annotate page",
    "Convert to picture-in-picture",
    "More browser controls",
    "Release",
  ];
  const heldWidths = new Set([400, 340, 240, 640, ...widths, 156.6, 160]);
  const cases = Array.from(heldWidths, (width) => ({ width, held: true }));
  cases.push({ width: 160, held: false });
  for (const { width, held } of cases) {
    await tile.evaluate((el, w) => {
      el.style.width = String(w) + "px";
    }, width);
    await nextFrames(page, 2);
    if (!held) {
      const releasePoint = await centreOf(release);
      await page.mouse.click(releasePoint.x, releasePoint.y);
      await expect(release).toHaveCount(0);
    }
    const box = await boxOf(tile);
    const context = held ? String(width) : "160 after Release";
    expect(box.height).toBe(wideHeight);
    expect
      .soft((await boxOf(address)).width, context)
      .toBeGreaterThanOrEqual(60);
    if (held) {
      const end = await boxOf(release);
      if (width <= 160) {
        await expect(release.locator("svg")).toBeVisible();
        await expect(release).toHaveAccessibleName("Release");
      } else if (width >= 240) {
        await expect(release.locator("svg")).toBeHidden();
      }
      expect
        .soft(box.x + width - end.x - end.width, context)
        .toBeGreaterThanOrEqual(3);
    }
    const point = await centreOf(address);
    await page.mouse.click(point.x, point.y);
    await nextFrames(page, 2);
    expect
      .soft(await address.evaluate((el) => document.activeElement === el))
      .toBe(true);

    const clipped = await tile.evaluate((root) => {
      const { left, right } = root.getBoundingClientRect();
      return Array.from(root.querySelectorAll("button")).flatMap((button) => {
        const rect = button.getBoundingClientRect();
        if (!rect.width || !rect.height) return [];
        const hit = document.elementFromPoint(
          rect.x + rect.width / 2,
          rect.y + rect.height / 2,
        );
        return rect.left >= left && rect.right <= right && button.contains(hit)
          ? []
          : [button.getAttribute("aria-label") ?? button.textContent];
      });
    });
    expect.soft(clipped, context).toEqual([]);
    // Opening the modal menu hides the toolbar from accessibility queries.
    const row = await tile
      .getByRole("button")
      .evaluateAll((buttons) =>
        buttons.map(
          (button) =>
            button.getAttribute("aria-label") ?? button.textContent.trim(),
        ),
      );
    if (width === 340) {
      expect(row).toEqual(
        expect.arrayContaining(["Back", "Forward", "Reload"]),
      );
      expect(row).not.toContain("Responsive viewport");
    }
    if (width === 400) expect(row).toContain("Responsive viewport");
    const menu = await centreOf(more);
    await page.mouse.click(menu.x, menu.y);
    const popup = page.getByRole("menu");
    await expect(popup).toBeVisible();
    const items = await popup
      .getByRole("menuitem")
      .evaluateAll((entries) =>
        entries.map(
          (entry) =>
            entry.getAttribute("aria-label") ?? entry.textContent.trim(),
        ),
      );
    for (const name of controls) {
      const occurrences = [...row, ...items].filter((label) => label === name);
      expect(occurrences, `${name} at ${context}`).toHaveLength(
        !held && name === "Release" ? 0 : 1,
      );
    }
    if (width === 160) expect(items).toContain("Open in default browser");
    if (width === 240)
      expect(items).toEqual(
        expect.arrayContaining([
          "Back",
          "Forward",
          "Reload",
          "Responsive viewport",
        ]),
      );
    if ([240, 340, 400].includes(width))
      expect(items).toEqual(
        expect.arrayContaining([
          "Annotate page",
          "Convert to picture-in-picture",
        ]),
      );
    await page.keyboard.press("Escape");
    await expect(page.getByRole("menu")).toBeHidden();
  }
});
