import { expect, test } from "@playwright/test";
import { boxOf, centreOf, fixture, nextFrames } from "./support/fixtures.ts";

test("a held native tab keeps the address, browser controls and Release reachable down to the pane minimum", async ({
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

  // Cross both container breakpoints as well as checking mouse access below.
  const smallest = await tile.evaluate((root) => {
    const input = root.querySelector("input");
    if (!input) throw new Error("Missing address field");
    let minimum = Infinity;
    for (let width = 240; width <= 640; width++) {
      root.style.width = String(width) + "px";
      minimum = Math.min(minimum, input.getBoundingClientRect().width);
    }
    return minimum;
  });
  expect(smallest).toBeGreaterThanOrEqual(60);
  for (const width of [400, 240]) {
    await tile.evaluate((el, w) => {
      el.style.width = String(w) + "px";
    }, width);
    await nextFrames(page, 2);
    const box = await boxOf(tile);
    const end = await boxOf(release);
    expect(box.height).toBe(wideHeight);
    expect
      .soft((await boxOf(address)).width, String(width))
      .toBeGreaterThanOrEqual(60);
    expect
      .soft(box.x + width - end.x - end.width, String(width))
      .toBeGreaterThanOrEqual(3);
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
    expect.soft(clipped, String(width)).toEqual([]);
    if (width === 400) {
      await expect(
        tile.getByRole("button", { name: "Responsive viewport" }),
      ).toBeVisible();
    }
    const menu = await centreOf(more);
    await page.mouse.click(menu.x, menu.y);
    const popup = page.getByRole("menu");
    await expect(popup).toBeVisible();
    for (const name of ["Annotate page", "Convert to picture-in-picture"]) {
      await expect(popup.getByRole("menuitem", { name })).toBeVisible();
    }
    if (width === 240) {
      for (const name of ["Back", "Forward", "Reload", "Responsive viewport"]) {
        await expect(popup.getByRole("menuitem", { name })).toBeVisible();
      }
    }
    await page.keyboard.press("Escape");
    await expect(page.getByRole("menu")).toBeHidden();
  }
});
