import { expect, test } from "@playwright/test";
import {
  barFaults,
  expectTwoRows,
  readBar,
  splitWidths,
} from "./support/comm-graph-bar.ts";
import { boxOf, chromeLaunchOptions, fixture } from "./support/fixtures.ts";

/** What a person can set in Chrome, so that no page shows a smaller text. */
const LEAST_TEXT_PX = 13;

test.use({
  launchOptions: chromeLaunchOptions([
    `--blink-settings=minimumFontSize=${String(LEAST_TEXT_PX)}`,
  ]),
  locale: "fr-CA",
  viewport: { width: 1000, height: 600 },
});

// Rem and the text the app asks for are smaller here than the text that is drawn.
for (const { width, font } of [
  { width: 240, font: 10 },
  { width: 330, font: 10 },
  { width: 400, font: 16 },
]) {
  test(`a ${String(width)}px bar with ${String(font)}px text, drawn larger, keeps its controls in one row`, async ({
    page,
  }) => {
    await page.goto(
      `${fixture("comm-graph-bar-held")}?width=${String(width)}&font=${String(font)}&family=mono&adjust=105`,
    );
    const track = page.getByTestId("comm-graph-transport-track");
    await expect(track).toBeVisible();
    await page.evaluate(() => document.fonts.ready);
    // The premise: a digit is as wide as at the least size.
    const digits = await page.evaluate((size) => {
      const line = document.createElement("span");
      line.className = "absolute font-medium whitespace-pre";
      line.textContent = "00000";
      const widthAt = (style: string) => {
        line.style.fontSize = style;
        return line.getBoundingClientRect().width;
      };
      document.body.append(line);
      const widths = [widthAt("4px"), widthAt(`${String(size)}px`)];
      line.remove();
      return widths;
    }, LEAST_TEXT_PX);
    expect(digits[0]).toBe(digits[1]);

    const box = await boxOf(track);
    await page.mouse.click(box.x + box.width * 0.6, box.y + box.height / 2);
    await expect(page.getByLabel("Asked for")).toHaveText(/^message/);

    const drawn = await readBar(page);
    expectTwoRows(drawn);
    expect(barFaults(drawn)).toEqual([]);
    expect(await splitWidths(page, { from: 130, to: 600 })).toEqual([]);
  });
}
