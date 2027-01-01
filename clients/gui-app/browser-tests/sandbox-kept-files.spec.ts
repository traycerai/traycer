import { expect, test, type Locator, type Page } from "@playwright/test";
import { fixture, nextFrames } from "./support/fixtures.ts";

/**
 * A frozen sandbox's tile says what its kept files cost between why it is
 * frozen and when it is removed, at the narrow tile and a wide window: the
 * line keeps its place, stays on one line, and leaves the removal date on
 * the tile. In Costs, the rates, who pays and the ledger, Kept files
 * included, share one label column and one value column.
 */
async function openFixture(
  page: Page,
  width: number,
  query: string,
): Promise<void> {
  await page.setViewportSize({ width, height: 900 });
  await page.goto(`${fixture("sandbox-kept-files")}${query}`);
  await expect(page.locator("html")).toHaveCSS("font-size", "16px");
}

async function box(locator: Locator) {
  const result = await locator.boundingBox();
  if (result === null) throw new Error("Expected an element box");
  return result;
}

async function lefts(cells: Locator): Promise<ReadonlySet<number>> {
  const all = await cells.all();
  const xs = await Promise.all(
    all.map(async (cell) => Math.round((await box(cell)).x)),
  );
  return new Set(xs);
}

const TILES = [
  { name: "tile-personal", kept: "Kept files $1.23." },
  { name: "tile-team", kept: "Kept files $2.05." },
] as const;

for (const width of [390, 1280] as const) {
  test(`at ${String(width)}px a frozen tile's kept files sit between its cause and its removal date`, async ({
    page,
  }) => {
    await openFixture(page, width, "");
    for (const tile of TILES) {
      await expect(
        page
          .getByTestId(`shot-${tile.name}`)
          .getByTestId("sandbox-tile-overlay-kept-files"),
      ).toBeVisible();
    }
    await nextFrames(page, 2);
    for (const tile of TILES) {
      const frame = page
        .getByTestId(`shot-${tile.name}`)
        .getByTestId("fixture-tile");
      const overlay = frame.getByTestId("sandbox-tile-overlay");
      const lines = overlay.locator("p");
      await expect(lines).toHaveCount(3);
      await expect(lines.nth(1)).toHaveText(tile.kept);
      await expect(lines.nth(2)).toHaveText(/^Will be removed on /);
      const [cause, kept, removal] = await Promise.all(
        [0, 1, 2].map((index) => box(lines.nth(index))),
      );
      expect(cause.y + cause.height).toBeLessThanOrEqual(kept.y);
      expect(kept.y + kept.height).toBeLessThanOrEqual(removal.y);
      expect(
        await lines.nth(1).evaluate((element) => {
          const range = document.createRange();
          range.selectNodeContents(element);
          return range.getClientRects().length;
        }),
      ).toBe(1);
      const tileBox = await box(frame);
      expect(removal.y + removal.height).toBeLessThanOrEqual(
        tileBox.y + tileBox.height,
      );
      expect(
        await overlay.evaluate(
          (element) => element.scrollWidth <= element.clientWidth,
        ),
      ).toBe(true);
    }
  });

  test(`at ${String(width)}px the Costs rates, payer and ledger share one label column and one value column`, async ({
    page,
  }) => {
    await openFixture(page, width, "");
    const panel = page
      .getByTestId("shot-costs-personal")
      .getByTestId("sandbox-card-cost");
    await expect(panel.getByTestId("sandbox-card-kept-files")).toBeVisible();
    await expect(panel.getByTestId("sandbox-card-paid-by")).toBeVisible();
    await expect(panel.locator("dl")).toHaveCount(3);
    await nextFrames(page, 2);
    expect((await lefts(panel.locator("dt"))).size).toBe(1);
    expect((await lefts(panel.locator("dd"))).size).toBe(1);
    expect(
      await panel.evaluate(
        (element) => element.scrollWidth <= element.clientWidth,
      ),
    ).toBe(true);
  });

  test(`at ${String(width)}px the Costs runway warning spans both columns`, async ({
    page,
  }) => {
    await openFixture(page, width, "?burn");
    const panel = page
      .getByTestId("shot-costs-personal")
      .getByTestId("sandbox-card-cost");
    const warning = panel.getByTestId("sandbox-balance-warning");
    await expect(warning).toBeVisible();
    await nextFrames(page, 2);
    const [panelBox, warningBox, label] = await Promise.all([
      box(panel),
      box(warning),
      box(panel.locator("dt").first()),
    ]);
    expect(Math.round(warningBox.x)).toBe(Math.round(label.x));
    expect(Math.round(warningBox.x + warningBox.width)).toBe(
      Math.round(panelBox.x + panelBox.width),
    );
  });
}
