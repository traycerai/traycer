import { expect, test, type Locator, type Page } from "@playwright/test";

import { boxOf, fixture } from "./support/fixtures.ts";

async function open(page: Page, caseName: string): Promise<Locator> {
  await page.goto(`${fixture("courier-bot-exchange-line")}?case=${caseName}`);
  const line = page.locator("[data-courier-exchange-line]").first();
  await expect(line).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  await expect
    .poll(() =>
      line.evaluate((node) => {
        const bounds = node.getBoundingClientRect();
        return bounds.width > 0 && bounds.height > 0;
      }),
    )
    .toBe(true);
  return line;
}

test.describe("Focused bot exchange line layout", () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  test("centres the line in the list between Today and the next bubble", async ({
    page,
  }) => {
    const line = await open(page, "one");
    const lineText = line.locator("p");
    const today = page.getByText("Today", { exact: true });
    const lineBox = await boxOf(lineText);
    const columnBox = await boxOf(
      line.locator("xpath=ancestor::*[@data-message-id][1]"),
    );
    const todayBox = await boxOf(today);
    const bubbleBox = await boxOf(
      page
        .locator("[data-courier-bubble]")
        .filter({ has: page.getByText(/asked Changelog bot/) }),
    );
    const bubble = page
      .locator("[data-courier-bubble]")
      .filter({ has: page.getByText(/asked Changelog bot/) });
    const lineRowKey = await line
      .locator("xpath=ancestor::*[@data-row-key][1]")
      .getAttribute("data-row-key");
    const bubbleRowKey = await bubble
      .locator("xpath=ancestor::*[@data-row-key][1]")
      .getAttribute("data-row-key");

    expect(
      Math.abs(
        lineBox.x + lineBox.width / 2 - (columnBox.x + columnBox.width / 2),
      ),
    ).toBeLessThanOrEqual(2);
    expect(todayBox.y + todayBox.height).toBeLessThanOrEqual(lineBox.y);
    expect(lineBox.y + lineBox.height).toBeLessThanOrEqual(bubbleBox.y);
    expect(lineRowKey).toBe(bubbleRowKey);
    const newDivider = page.getByText("New", { exact: true });
    if (await newDivider.isVisible().catch(() => false)) {
      expect(lineBox.y + lineBox.height).toBeLessThanOrEqual(
        (await boxOf(newDivider)).y,
      );
    }
  });

  test("keeps both peer lines when a hidden queue notice separates them", async ({
    page,
  }) => {
    await open(page, "hidden-notice");
    const lines = page.locator("[data-courier-exchange-line]");
    await expect(lines).toHaveCount(2);
    await expect(lines.nth(0)).toContainText("Changelog bot");
    await expect(lines.nth(1)).toContainText("Feed watcher");
    const rowKey = await lines
      .nth(0)
      .locator("xpath=ancestor::*[@data-row-key][1]")
      .getAttribute("data-row-key");
    const secondRowKey = await lines
      .nth(1)
      .locator("xpath=ancestor::*[@data-row-key][1]")
      .getAttribute("data-row-key");
    const bubble = page.getByText("I asked both bots for their updates.");
    const firstBox = await boxOf(lines.nth(0));
    const secondBox = await boxOf(lines.nth(1));
    const bubbleBox = await boxOf(bubble);

    expect(secondRowKey).toBe(rowKey);
    expect(firstBox.y).toBeLessThan(secondBox.y);
    expect(secondBox.y + secondBox.height).toBeLessThanOrEqual(bubbleBox.y);
  });
});

test.describe("Focused bot exchange line on a narrow phone", () => {
  test.use({
    viewport: { width: 390, height: 800 },
    isMobile: true,
    hasTouch: true,
    deviceScaleFactor: 1,
  });

  test("four peers wrap to at most two lines without overflowing the viewport", async ({
    page,
  }) => {
    const line = await open(page, "many");
    const text = line.locator("p");
    const lineCount = await text.evaluate((node) => {
      const range = document.createRange();
      range.selectNodeContents(node);
      const lineHeight = Number.parseFloat(getComputedStyle(node).lineHeight);
      const textLines = Array.from(range.getClientRects(), (rect) => rect.top);
      const centers: number[] = [];
      for (const top of textLines.sort((left, right) => left - right)) {
        if (
          centers.every((center) => Math.abs(center - top) > lineHeight / 2)
        ) {
          centers.push(top);
        }
      }
      return centers.length;
    });
    const bounds = await boxOf(line);
    expect(lineCount).toBeLessThanOrEqual(2);
    expect(bounds.x).toBeGreaterThanOrEqual(0);
    expect(bounds.x + bounds.width).toBeLessThanOrEqual(390);
    expect(
      await line.evaluate((node) => node.scrollWidth <= node.clientWidth),
    ).toBe(true);
  });

  test("each coarse pointer name hits its own button and touch targets do not change line height", async ({
    page,
  }) => {
    const line = await open(page, "many");
    const name = line.getByRole("button").first();
    const session = await page.context().newCDPSession(page);
    await session.send("Emulation.setEmulatedMedia", {
      features: [
        { name: "pointer", value: "fine" },
        { name: "hover", value: "hover" },
      ],
    });
    await page.evaluate(() => document.fonts.ready);
    await expect
      .poll(() => line.evaluate((node) => node.getBoundingClientRect().height))
      .toBeGreaterThan(0);
    const fineHeight = (await boxOf(line)).height;
    await session.send("Emulation.setEmulatedMedia", {
      features: [
        { name: "pointer", value: "coarse" },
        { name: "hover", value: "none" },
      ],
    });
    await expect
      .poll(() =>
        name.evaluate((node) =>
          Number.parseFloat(getComputedStyle(node, "::after").height),
        ),
      )
      .toBeGreaterThanOrEqual(44);
    const singleVisualLine = await line.locator("p").evaluate((node) => {
      const bounds = node.getBoundingClientRect();
      const fontSize = Number.parseFloat(getComputedStyle(node).fontSize);
      return bounds.height <= fontSize * 1.5;
    });
    expect(singleVisualLine).toBe(true);
    expect((await boxOf(line)).height).toBe(fineHeight);
    for (const button of await line.getByRole("button").all()) {
      const bounds = await boxOf(button);
      const hitAreaCenterY = bounds.y + bounds.height / 2;
      const hitAreaBottom = hitAreaCenterY + 22;
      const hit = await button.evaluate(
        (node, point) =>
          document.elementFromPoint(point.x, point.y)?.closest("button") ===
          node,
        { x: bounds.x + bounds.width / 2, y: hitAreaBottom - 2 },
      );
      expect(hit).toBe(true);
    }
    await session.detach();
  });
});
