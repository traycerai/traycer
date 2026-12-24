import { expect, test, type Locator, type Page } from "@playwright/test";
import { boxOf, fixture, nextFrames } from "./support/fixtures.ts";

/**
 * A paid sandbox starts on a press that began with its price on screen, so the
 * price has to be there for the eye: whole, inside its panel, and moving
 * nothing when the press comes. A picker's row names it under the name, a
 * sleeping sandbox's tab beside the button.
 */
const OWN = "$0.12 an hour while awake · uses your credits";
const TEAM =
  "$0.12 an hour while awake · uses Acme International Platform Engineering and Developer Experience's credits";

async function openPicker(
  page: Page,
  width: number,
  theme: "light" | "dark",
): Promise<Locator> {
  await page.setViewportSize({ width: 1024, height: 720 });
  await page.goto(
    `${fixture("sandbox-wake-price")}?width=${String(width)}&theme=${theme}`,
  );
  const panel = page.getByTestId("wake-price-panel");
  await panel.getByRole("button", { name: "Browse all hosts" }).click();
  await expect(panel.getByRole("option")).toHaveCount(5);
  return panel;
}

/** Every glyph of the text lies inside `outer`, and none of it is cut. */
async function expectWhole(text: Locator, outer: Locator): Promise<void> {
  const inner = await boxOf(text);
  const around = await boxOf(outer);
  expect(inner.x).toBeGreaterThanOrEqual(around.x);
  expect(inner.x + inner.width).toBeLessThanOrEqual(around.x + around.width);
  expect(inner.y).toBeGreaterThanOrEqual(around.y);
  expect(inner.y + inner.height).toBeLessThanOrEqual(around.y + around.height);
  expect(
    await text.evaluate(
      (node) =>
        node.scrollWidth <= node.clientWidth &&
        node.scrollHeight <= node.clientHeight,
    ),
  ).toBe(true);
}

for (const width of [260, 384, 448] as const) {
  for (const theme of ["light", "dark"] as const) {
    test(`a ${String(width)}px picker names each paid row's price whole, in ${theme}`, async ({
      page,
    }) => {
      const panel = await openPicker(page, width, theme);
      const row = (hostId: string): Locator =>
        panel.getByTestId(`settings-host-switcher-option-${hostId}`);
      const price = (hostId: string): Locator =>
        row(hostId).locator('[data-slot="host-choice-price"]');

      await expect(price("own")).toHaveText(OWN);
      await expect(price("team")).toHaveText(TEAM);
      for (const hostId of ["laptop", "unpriced", "free"])
        await expect(price(hostId)).toHaveCount(0);
      for (const hostId of ["own", "team"])
        await expectWhole(price(hostId), row(hostId));
      expect(
        await panel.evaluate((node) => node.scrollWidth <= node.clientWidth),
      ).toBe(true);
    });
  }
}

test("a priced row keeps its height under the pointer and wakes on one pick", async ({
  page,
}) => {
  const panel = await openPicker(page, 384, "light");
  const own = panel.getByTestId("settings-host-switcher-option-own");
  const before = await boxOf(own);
  await own.hover();
  await nextFrames(page, 2);
  expect(await boxOf(own)).toEqual(before);

  await own.click();
  await expect(page.locator("body")).toHaveAttribute("data-picked", "own");
  expect(await boxOf(own)).toEqual(before);
});

test("a row with no known price asks under the list and keeps its height", async ({
  page,
}) => {
  const panel = await openPicker(page, 384, "light");
  const docs = panel.getByTestId("settings-host-switcher-option-unpriced");
  const before = await boxOf(docs);
  await docs.click();
  await expect(
    panel.getByText("Nothing has started. Press again to start it anyway."),
  ).toBeVisible();
  await expect(page.locator("body")).not.toHaveAttribute("data-picked");
  expect((await boxOf(docs)).height).toBe(before.height);
});

for (const width of [820, 1280] as const) {
  for (const theme of ["light", "dark"] as const) {
    test(`at ${String(width)}px a sleeping tab names its price beside Resume, in ${theme}`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 900 });
      await page.goto(`${fixture("sandbox-kept-files")}?asleep&theme=${theme}`);
      // The team notice covers a tile this short until it is read.
      await page.getByRole("button", { name: "Got it" }).click();
      for (const [tile, words] of [
        ["tile-personal", "$0.14 an hour while awake · uses your credits"],
        ["tile-team", TEAM.replace("$0.12", "$0.14")],
      ] as const) {
        const overlay = page
          .getByTestId(`shot-${tile}`)
          .getByTestId("sandbox-tile-overlay");
        const price = overlay.getByTestId("sandbox-tile-overlay-price");
        await expect(price).toHaveText(words);
        await expectWhole(price, overlay);
      }

      const overlay = page
        .getByTestId("shot-tile-personal")
        .getByTestId("sandbox-tile-overlay");
      const resume = overlay.getByTestId("sandbox-tile-overlay-wake");
      await resume.click();
      await expect(page.locator("body")).toHaveAttribute(
        "data-verb-calls",
        "1",
      );
    });
  }
}
