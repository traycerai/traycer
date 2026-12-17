import { expect, test, type Locator, type Page } from "@playwright/test";

import { boxOf, fixture } from "./support/fixtures.ts";

declare global {
  interface Window {
    __exchangeProbe?: {
      readonly tiles: () => ReadonlyArray<{
        readonly id: string;
        readonly type: string;
      }>;
      readonly targets: () => Readonly<
        Record<
          string,
          { readonly messageId: string; readonly requestId: number }
        >
      >;
      readonly conversationId: (peerId: string) => string;
    };
  }
}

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

  test("clicking a peer name opens that peer chat", async ({ page }) => {
    const line = await open(page, "one");
    const name = line.getByRole("button", { name: "Changelog bot" });
    const bounds = await boxOf(name);
    await page.mouse.click(
      bounds.x + bounds.width / 2,
      bounds.y + bounds.height / 2,
    );
    await expect
      .poll(() =>
        page.evaluate(
          () =>
            window.__exchangeProbe
              ?.tiles()
              .some(
                (tile) =>
                  tile.type === "chat" && tile.id === "exchange-hook-lab",
              ) ?? false,
        ),
      )
      .toBe(true);
  });

  test("clicking the empty line opens its conversation at the message", async ({
    page,
  }) => {
    const line = await open(page, "one");
    const trigger = line.getByRole("button", { name: "Read these messages" });
    const bounds = await boxOf(trigger);
    await page.mouse.click(bounds.x + 1, bounds.y + bounds.height / 2);
    await expect
      .poll(() =>
        page.evaluate(() => {
          const probe = window.__exchangeProbe;
          if (probe === undefined) return false;
          const id = probe.conversationId("exchange-hook-lab");
          return (
            probe
              .tiles()
              .some(
                (tile) => tile.type === "agent-conversation" && tile.id === id,
              ) && probe.targets()[id]?.messageId === "to-hook-receipt"
          );
        }),
      )
      .toBe(true);
  });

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

  test("joins received bots into one centred line before the next bubble", async ({
    page,
  }) => {
    await open(page, "received");
    const lines = page.locator('[data-courier-exchange-line="received"]');
    await expect(lines).toHaveCount(1);
    const line = lines.first();
    const text = line.locator("p");
    await expect(text).toContainText(/Heard from.*Changelog bot.*Feed watcher/);
    await expect(line).not.toContainText("Build checker");
    await expect(page.locator("body")).not.toContainText("Build checker");
    const column = line.locator("xpath=ancestor::*[@data-message-id][1]");
    const today = page.getByText("Today", { exact: true });
    const bubble = page.locator("[data-courier-bubble]").filter({
      has: page.getByText("Both answers are in. Drafting the notes now."),
    });
    const lineBox = await boxOf(text);
    const columnBox = await boxOf(column);
    const todayBox = await boxOf(today);
    const bubbleBox = await boxOf(bubble);

    expect(
      Math.abs(
        lineBox.x + lineBox.width / 2 - (columnBox.x + columnBox.width / 2),
      ),
    ).toBeLessThanOrEqual(2);
    expect(todayBox.y + todayBox.height).toBeLessThanOrEqual(lineBox.y);
    expect(lineBox.y + lineBox.height).toBeLessThanOrEqual(bubbleBox.y);
  });

  test("joins received lines across an answer the courier list hides", async ({
    page,
  }) => {
    await open(page, "hidden-answer");
    const lines = page.locator('[data-courier-exchange-line="received"]');
    await expect(lines).toHaveCount(1);
    await expect(lines.first().locator("p")).toContainText(
      /Heard from.*Changelog bot.*Feed watcher/,
    );
    await expect(page.getByText("Both answers arrived.")).toBeVisible();
    await expect(page.locator("body")).not.toContainText("zebra-17");
  });

  test("shows sent and received lines for the same thread", async ({
    page,
  }) => {
    await open(page, "received-thread");
    const sent = page.locator('[data-courier-exchange-line="sent"]');
    const received = page.locator('[data-courier-exchange-line="received"]');
    await expect(sent).toHaveCount(1);
    await expect(received).toHaveCount(1);
    await expect(sent.locator("p")).toContainText("Messaged");
    await expect(received.locator("p")).toContainText("Heard from");
    await expect(
      sent.getByRole("button", { name: "Changelog wording" }),
    ).toBeVisible();
    await expect(
      received.getByRole("button", { name: "Changelog wording" }),
    ).toBeVisible();
    await expect(sent.getByTestId("thread-mark")).toBeVisible();
    await expect(received.getByTestId("thread-mark")).toBeVisible();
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
    const names = line
      .getByRole("button")
      .filter({ hasText: /Changelog bot|Feed watcher|Release bot/ });
    const name = names.first();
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
    for (const button of await names.all()) {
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

  test("received long names stay on one line, within the viewport, and hittable", async ({
    page,
  }) => {
    await page.goto(
      `${fixture("courier-bot-exchange-line")}?case=received&long=1`,
    );
    const line = page.locator('[data-courier-exchange-line="received"]');
    await expect(line).toBeVisible();
    await page.evaluate(() => document.fonts.ready);
    await expect
      .poll(() => line.evaluate((node) => node.getBoundingClientRect().width))
      .toBeGreaterThan(0);

    const lineBox = await boxOf(line);
    expect(lineBox.x).toBeGreaterThanOrEqual(0);
    expect(lineBox.x + lineBox.width).toBeLessThanOrEqual(390);
    expect(
      await line.evaluate((node) => node.scrollWidth <= node.clientWidth),
    ).toBe(true);
    const paragraph = line.locator("p");
    const visualLines = await paragraph.evaluate((node) => {
      const range = document.createRange();
      range.selectNodeContents(node);
      const lineHeight = Number.parseFloat(getComputedStyle(node).lineHeight);
      const tops = Array.from(range.getClientRects(), (rect) => rect.top).sort(
        (left, right) => left - right,
      );
      const distinct: number[] = [];
      for (const top of tops) {
        if (distinct.every((known) => Math.abs(known - top) > lineHeight / 2)) {
          distinct.push(top);
        }
      }
      return distinct.length;
    });
    expect(visualLines).toBe(1);

    const nameButtons = line
      .getByRole("button")
      .filter({ hasText: /Changelog bot|Feed watcher/ });
    for (const button of await nameButtons.all()) {
      const bounds = await boxOf(button);
      const hit = await button.evaluate(
        (node, point) =>
          document.elementFromPoint(point.x, point.y)?.closest("button") ===
          node,
        { x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 },
      );
      expect(hit).toBe(true);
    }
  });

  test("a line naming two chats opens its two-entry menu without overflow", async ({
    page,
  }) => {
    const line = await open(page, "two");
    const trigger = page.getByRole("button", {
      name: "Read these messages",
    });
    const fineHeight = (await boxOf(line)).height;
    const session = await page.context().newCDPSession(page);
    await session.send("Emulation.setEmulatedMedia", {
      features: [
        { name: "pointer", value: "fine" },
        { name: "hover", value: "hover" },
      ],
    });
    await page.evaluate(() => document.fonts.ready);
    const finePointerHeight = (await boxOf(line)).height;
    await session.send("Emulation.setEmulatedMedia", {
      features: [
        { name: "pointer", value: "coarse" },
        { name: "hover", value: "none" },
      ],
    });
    expect(finePointerHeight).toBe(fineHeight);
    expect((await boxOf(line)).height).toBe(finePointerHeight);
    const nameButtons = line
      .getByRole("button")
      .filter({ hasText: /Changelog bot|Feed watcher/ });
    for (const button of await nameButtons.all()) {
      const bounds = await boxOf(button);
      const hit = await button.evaluate(
        (node, point) =>
          document.elementFromPoint(point.x, point.y)?.closest("button") ===
          node,
        { x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 },
      );
      expect(hit).toBe(true);
    }
    const label = line.getByText("Messaged", { exact: true });
    const labelBox = await boxOf(label);
    const triggerBox = await boxOf(trigger);
    const triggerCenterY = triggerBox.y + triggerBox.height / 2;
    const triggerHit = await trigger.evaluate(
      (node, point) =>
        document.elementFromPoint(point.x, point.y)?.closest("button") === node,
      {
        x: labelBox.x + labelBox.width / 2,
        y: triggerCenterY + 22 - 2,
      },
    );
    expect(triggerHit).toBe(true);
    await page.mouse.click(
      triggerBox.x + 1,
      triggerBox.y + triggerBox.height / 2,
    );
    const entries = page.getByRole("menuitem");
    await expect(entries).toHaveCount(2);
    await expect(entries.nth(0)).toContainText("Changelog bot");
    await expect(entries.nth(1)).toContainText("Feed watcher");
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      ),
    ).toBe(true);
    await session.detach();
  });
});
