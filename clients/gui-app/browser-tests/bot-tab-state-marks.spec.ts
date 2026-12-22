import { mkdir, writeFile } from "node:fs/promises";
import { inflateSync } from "node:zlib";
import path from "node:path";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { fixture } from "./support/fixtures.ts";

declare global {
  interface Window {
    __setBotTabMark(
      chatId: string,
      mark: "failed" | "reply" | "approval" | "working" | null,
    ): void;
    __setWorkerFailure(chatId: string, failed: boolean): void;
    __setThreadHostServed(served: boolean): void;
    __activateBotTab(tileInstanceId: string): void;
  }
}

const SHOTS_DIR = process.env.BOT_TAB_STATE_MARKS_SHOTS_DIR;
test.use({ viewport: { width: 900, height: 120 } });

async function saveStrip(page: Page, filename: string): Promise<void> {
  if (SHOTS_DIR === undefined) return;
  await mkdir(SHOTS_DIR, { recursive: true });
  const shot = await page.getByTestId("tab-strip").screenshot();
  await writeFile(path.join(SHOTS_DIR, filename), shot);
}

function tab(strip: Locator, title: string): Locator {
  return strip.getByRole("tab", { name: title });
}

async function visit(
  page: Page,
  theme: "light" | "dark",
  options:
    | { readonly taskPane?: boolean; readonly rename?: boolean }
    | undefined,
): Promise<Locator> {
  const query = new URLSearchParams({ theme });
  if (options?.taskPane) query.set("taskPane", "1");
  if (options?.rename) query.set("rename", "1");
  await page.goto(`${fixture("bot-tab-state-marks")}?${query}`);
  const strip = page.getByTestId("tab-strip");
  await expect(strip).toBeVisible();
  await expect
    .poll(() =>
      page.evaluate(() => document.documentElement.classList.contains("dark")),
    )
    .toBe(theme === "dark");
  return strip;
}

function pngParts(data: Buffer): {
  readonly width: number;
  readonly height: number;
  readonly colorType: number;
  readonly bitDepth: number;
  readonly compressed: ReadonlyArray<Buffer>;
} {
  let offset = 8;
  const compressed: Array<Buffer> = [];
  let width = 0;
  let height = 0;
  let colorType = 0;
  let bitDepth = 0;
  while (offset < data.length) {
    const length = data.readUInt32BE(offset);
    const type = data.toString("ascii", offset + 4, offset + 8);
    const body = data.subarray(offset + 8, offset + 8 + length);
    if (type === "IHDR") {
      width = body.readUInt32BE(0);
      height = body.readUInt32BE(4);
      bitDepth = body[8];
      colorType = body[9];
    } else if (type === "IDAT") {
      compressed.push(body);
    } else if (type === "IEND") {
      break;
    }
    offset += length + 12;
  }
  return { width, height, colorType, bitDepth, compressed };
}

function pngPixel(data: Buffer): readonly [number, number, number, number] {
  const parts = pngParts(data);
  if (
    parts.width !== 1 ||
    parts.height !== 1 ||
    parts.bitDepth !== 8 ||
    (parts.colorType !== 2 && parts.colorType !== 6)
  ) {
    throw new Error(
      `expected a one-pixel RGB or RGBA screenshot, got ${parts.width}×${parts.height}, ` +
        `depth ${parts.bitDepth}, colour type ${parts.colorType}`,
    );
  }
  const raw = inflateSync(Buffer.concat(parts.compressed));
  const filter = raw[0];
  if (filter > 4) throw new Error(`unsupported PNG filter ${String(filter)}`);
  return [raw[1], raw[2], raw[3], parts.colorType === 6 ? raw[4] : 255];
}

async function pixelAt(
  page: Page,
  x: number,
  y: number,
): Promise<readonly [number, number, number, number]> {
  return pngPixel(
    await page.screenshot({
      clip: { x: Math.floor(x), y: Math.floor(y), width: 1, height: 1 },
      scale: "css",
    }),
  );
}

async function settleAnimations(page: Page): Promise<void> {
  await page.evaluate(() =>
    Promise.all(
      document
        .getAnimations()
        .map((animation) => animation.finished.catch(() => undefined)),
    ),
  );
}

async function moveOutsideStrip(page: Page): Promise<void> {
  const height = await page.evaluate(() => window.innerHeight);
  await page.mouse.move(1, height - 10);
  await settleAnimations(page);
}

async function tokenValue(
  page: Page,
  className: string,
  property: "backgroundColor" | "boxShadow",
): Promise<string> {
  return page.evaluate(
    ({ className: tokenClass, property: styleProperty }) => {
      const probe = document.createElement("span");
      probe.className = tokenClass;
      document.body.append(probe);
      const value = getComputedStyle(probe)[styleProperty];
      probe.remove();
      return value;
    },
    { className, property },
  );
}

async function assertDotPaint(
  page: Page,
  tabLocator: Locator,
  status: string,
  tokenClass: string,
): Promise<void> {
  const dot = tabLocator.locator("[data-status-dot]");
  await expect(dot).toBeVisible();
  await expect(dot).toHaveAttribute("data-status-dot", status);
  const paint = await dot.evaluate((element) => {
    const bounds = element.getBoundingClientRect();
    const style = getComputedStyle(element);
    return {
      width: bounds.width,
      height: bounds.height,
      backgroundColor: style.backgroundColor,
      boxShadow: style.boxShadow,
      x: bounds.x,
      y: bounds.y,
    };
  });
  expect(paint.width).toBe(8);
  expect(paint.height).toBe(8);
  if (status === "background") {
    expect(paint.boxShadow).toBe(
      await tokenValue(page, tokenClass, "boxShadow"),
    );
    // The swatch's classes go in as a list, so no class string is composed.
    const swatchClasses = [
      "fixed",
      "left-1",
      "top-1",
      "size-2",
      "bg-canvas",
      "ring-1",
      "ring-inset",
      "ring-muted-foreground",
    ];
    const swatch = await page.evaluate((classes) => {
      const element = document.createElement("span");
      element.classList.add(...classes);
      element.dataset.paintSwatch = "background";
      document.body.append(element);
      const bounds = element.getBoundingClientRect();
      return { x: bounds.x, y: bounds.y };
    }, swatchClasses);
    const ring = await pixelAt(page, paint.x + 0.5, paint.y + 4);
    const clearCentre = await pixelAt(page, paint.x + 4, paint.y + 4);
    expect(ring).not.toEqual(clearCentre);
    expect(clearCentre).toEqual(
      await pixelAt(page, swatch.x + 4, swatch.y + 4),
    );
    await page
      .locator("[data-paint-swatch=background]")
      .evaluate((node) => node.remove());
  } else {
    expect(paint.backgroundColor).toBe(
      await tokenValue(page, tokenClass, "backgroundColor"),
    );
    const swatchClasses = ["fixed", "left-1", "top-1", "size-2", tokenClass];
    const swatch = await page.evaluate((classes) => {
      const element = document.createElement("span");
      element.classList.add(...classes);
      element.dataset.paintSwatch = "solid";
      document.body.append(element);
      const bounds = element.getBoundingClientRect();
      return { x: bounds.x, y: bounds.y };
    }, swatchClasses);
    expect(await pixelAt(page, paint.x + 4, paint.y + 4)).toEqual(
      await pixelAt(page, swatch.x + 4, swatch.y + 4),
    );
    await page
      .locator("[data-paint-swatch=solid]")
      .evaluate((node) => node.remove());
  }
}

async function assertDotPlacement(
  tabLocator: Locator,
  title: string,
  iconTestId: string,
  active: boolean,
): Promise<void> {
  const titleBounds = await tabLocator
    .getByText(title, { exact: true })
    .first()
    .boundingBox();
  const iconBounds = await tabLocator.getByTestId(iconTestId).boundingBox();
  const dotBounds = await tabLocator.locator("[data-status-dot]").boundingBox();
  if (titleBounds === null || iconBounds === null || dotBounds === null) {
    throw new Error("tab title, icon or state dot did not lay out");
  }
  expect(dotBounds.x).toBeGreaterThanOrEqual(titleBounds.x + titleBounds.width);
  expect(dotBounds.x).toBeGreaterThanOrEqual(iconBounds.x + iconBounds.width);
  expect(dotBounds.y).toBeLessThan(titleBounds.y + titleBounds.height);
  expect(dotBounds.y + dotBounds.height).toBeGreaterThan(titleBounds.y);
  expect(dotBounds.y).toBeLessThan(iconBounds.y + iconBounds.height);
  expect(dotBounds.y + dotBounds.height).toBeGreaterThan(iconBounds.y);
  if (active) {
    const close = tabLocator.locator("button[data-testid^='tab-close-']");
    await expect(close).toBeVisible();
    const closeBounds = await close.boundingBox();
    if (closeBounds === null)
      throw new Error("active tab close did not lay out");
    expect(dotBounds.x + dotBounds.width).toBeLessThanOrEqual(closeBounds.x);
    expect(closeBounds.x).toBeGreaterThanOrEqual(
      titleBounds.x + titleBounds.width,
    );
    expect(closeBounds.x).toBeGreaterThanOrEqual(
      iconBounds.x + iconBounds.width,
    );
    expect(closeBounds.y).toBeLessThan(titleBounds.y + titleBounds.height);
    expect(closeBounds.y + closeBounds.height).toBeGreaterThan(titleBounds.y);
  }
}

test("bot, thread and worker tabs keep their marks and show painted status dots", async ({
  page,
}) => {
  const strip = await visit(page, "light", undefined);
  for (const [title, chatId, status, label, tokenClass] of [
    ["Working bot", "bot-working", "running", "Running", "bg-muted-foreground"],
    ["Reply bot", "bot-reply", "interview", "Needs you", "bg-warning"],
    ["Approval bot", "bot-approval", "approval", "Needs you", "bg-warning"],
    ["Failed bot", "bot-failed", "failure", "Failed", "bg-destructive"],
    ["Unread bot", "bot-unread", "done", "Unread", "bg-primary"],
  ] as const) {
    const botTab = tab(strip, title);
    await botTab.scrollIntoViewIfNeeded();
    await expect(botTab.getByTestId(`bot-mascot-${chatId}`)).toBeVisible();
    await expect(botTab.getByRole("status", { name: label })).toBeVisible();
    await assertDotPaint(page, botTab, status, tokenClass);
    await assertDotPlacement(botTab, title, `bot-mascot-${chatId}`, false);
  }
  await expect(
    tab(strip, "Idle bot").getByTestId("bot-mascot-bot-idle"),
  ).toBeVisible();
  await expect(
    tab(strip, "Idle bot").getByTestId("bot-tab-state-dot"),
  ).toHaveCount(0);
  const threadTab = tab(strip, "Thread tab");
  await threadTab.scrollIntoViewIfNeeded();
  await expect(threadTab.getByTestId("thread-mark")).toBeVisible();
  await expect(
    threadTab.getByRole("status", { name: "Background activity — agent idle" }),
  ).toBeVisible();
  await assertDotPaint(
    page,
    threadTab,
    "background",
    "size-2 ring-1 ring-inset ring-muted-foreground",
  );
  await assertDotPlacement(threadTab, "Thread tab", "thread-mark", false);
  const workerTab = tab(strip, "Worker tab");
  await workerTab.scrollIntoViewIfNeeded();
  await expect(workerTab.getByTestId("worker-mark")).toBeVisible();
  await expect(
    workerTab.getByRole("status", { name: "Needs you" }),
  ).toBeVisible();
  await assertDotPaint(page, workerTab, "approval", "bg-warning");
  await assertDotPlacement(workerTab, "Worker tab", "worker-mark", false);
});

test("the bot state dot follows the title while the mascot stays in the icon slot", async ({
  page,
}) => {
  const strip = await visit(page, "light", undefined);
  const marked = tab(strip, "Reply bot");
  await expect(marked.getByTestId("bot-tab-state-dot")).toHaveAttribute(
    "data-status-dot",
    "interview",
  );
  await expect(marked.getByTestId("bot-mascot-bot-reply")).toBeVisible();
  const title = marked.getByText("Reply bot", { exact: true }).first();
  const dot = await marked.getByTestId("bot-tab-state-dot").boundingBox();
  const beforeTitle = await title.boundingBox();
  if (dot === null || beforeTitle === null)
    throw new Error("tab did not lay out");
  expect(dot.x).toBeGreaterThanOrEqual(beforeTitle.x + beforeTitle.width);
  await page.evaluate(() => window.__setBotTabMark("bot-reply", null));
  await expect(marked.getByTestId("bot-tab-state-dot")).toHaveCount(0);
  await expect(marked.getByTestId("bot-mascot-bot-reply")).toBeVisible();
});

test("an unserved idle thread has no status glyph and keeps served idle width", async ({
  page,
}) => {
  const strip = await visit(page, "light", undefined);
  const thread = tab(strip, "Idle coverage thread");
  await thread.scrollIntoViewIfNeeded();
  const slot = thread.getByTestId("tab-state-slot-thread-coverage-tile");
  const unservedWidth = await thread.evaluate(
    (element) => element.getBoundingClientRect().width,
  );
  await expect(thread.locator("[data-status-dot]")).toHaveCount(0);
  await expect(
    thread.getByTestId("chat-tab-state-unknown-activity-thread-coverage"),
  ).toHaveCount(0);
  await expect(slot.locator("svg")).toHaveCount(0);
  await expect(slot.getByRole("status")).toHaveCount(0);

  await page.evaluate(() => window.__setThreadHostServed(true));
  const servedIdleWidth = await thread.evaluate(
    (element) => element.getBoundingClientRect().width,
  );
  expect(Math.abs(unservedWidth - servedIdleWidth)).toBeLessThanOrEqual(0.5);
});

test("a long task pane title editor leaves room for the bot state dot", async ({
  page,
}) => {
  const titleText = "Failed bot title long enough to test editor spacing";
  const strip = await visit(page, "light", { taskPane: true, rename: true });
  const failedTab = tab(strip, titleText);
  await failedTab.scrollIntoViewIfNeeded();
  await failedTab.click({ button: "right" });
  await page.getByRole("menuitem", { name: "Edit Title" }).click();
  const input = page.locator('input[data-testid^="tab-title-input-"]');
  await expect(input).toBeVisible();
  const dot = failedTab.locator("[data-status-dot]");
  await expect(dot).toBeVisible();
  const inputBounds = await input.boundingBox();
  const dotBounds = await dot.boundingBox();
  if (inputBounds === null || dotBounds === null)
    throw new Error("title editor or state dot did not lay out");
  expect(dotBounds.x).toBeGreaterThanOrEqual(inputBounds.x + inputBounds.width);
});

test("the painted-dot assertion rejects a hidden dot", async ({ page }) => {
  const strip = await visit(page, "light", undefined);
  const failedTab = tab(strip, "Failed bot");
  await page.addStyleTag({
    content: "[data-status-dot]{opacity:0 !important}",
  });
  await expect(
    assertDotPaint(page, failedTab, "failure", "bg-destructive"),
  ).rejects.toThrow();
});

for (const taskPane of [false, true] as const) {
  test(`worker tabs add the fixed state width over plain chats (task pane: ${String(taskPane)})`, async ({
    page,
  }) => {
    await visit(page, "light", { taskPane });
    const expectedDifference = taskPane ? 6 : 26;
    const titles = {
      short: "X",
      ordinary: "Ordinary worker",
      capped:
        "A capped worker title long enough to reach the maximum canvas tab width",
    } as const;
    for (const length of ["short", "ordinary", "capped"] as const) {
      const chatId = `worker-width-${length}`;
      const worker = page.getByTestId(`tab-item-${chatId}-tile`);
      const plain = page.getByTestId(`tab-item-plain-width-${length}-tile`);
      await worker.scrollIntoViewIfNeeded();
      const workerWidth = await worker.evaluate(
        (element) => element.getBoundingClientRect().width,
      );
      const plainWidth = await plain.evaluate(
        (element) => element.getBoundingClientRect().width,
      );
      const [workerIconWidth, plainIconWidth] = await Promise.all([
        worker
          .locator("svg")
          .first()
          .evaluate((element) => element.getBoundingClientRect().width),
        plain
          .locator("svg")
          .first()
          .evaluate((element) => element.getBoundingClientRect().width),
      ]);
      expect(workerIconWidth).toBe(14);
      expect(plainIconWidth).toBe(14);
      const difference = workerWidth - plainWidth;
      expect(Math.abs(difference - expectedDifference)).toBeLessThanOrEqual(
        0.5,
      );

      await expect(
        worker.getByTestId(`tab-state-slot-${chatId}-tile`),
      ).toHaveCount(1);
      await worker.click();
      await page.evaluate(
        (id) => window.__activateBotTab(id),
        `${chatId}-tile`,
      );
      const before = await worker.evaluate(
        (element) => element.getBoundingClientRect().width,
      );
      await page.evaluate((id) => window.__setWorkerFailure(id, true), chatId);
      await expect(worker.locator("[data-status-dot]")).toBeVisible();
      if (length === "capped") {
        await assertDotPlacement(worker, titles.capped, "worker-mark", true);
      }
      expect(
        await worker.evaluate(
          (element) => element.getBoundingClientRect().width,
        ),
      ).toBe(before);
      await page.evaluate((id) => window.__setWorkerFailure(id, false), chatId);
      await expect(worker.locator("[data-status-dot]")).toHaveCount(0);
      expect(
        await worker.evaluate(
          (element) => element.getBoundingClientRect().width,
        ),
      ).toBe(before);
    }
  });

  test(`an idle tab keeps its width and controls through state changes (task pane: ${String(taskPane)})`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 320, height: 120 });
    const strip = await visit(page, "light", { taskPane });
    const idle = tab(strip, "Idle bot");
    await idle.click();
    await page.evaluate(() => window.__activateBotTab("bot-idle-tile"));
    await idle.scrollIntoViewIfNeeded();
    const scroller = page.getByTestId("tab-strip-end");
    const insideScroller = async (target: Locator) => {
      const [viewport, bounds] = await Promise.all([
        scroller.boundingBox(),
        target.boundingBox(),
      ]);
      if (viewport === null || bounds === null)
        throw new Error("tab control or strip viewport did not lay out");
      expect(bounds.x).toBeGreaterThanOrEqual(viewport.x);
      expect(bounds.x + bounds.width).toBeLessThanOrEqual(
        viewport.x + viewport.width,
      );
    };
    const close = idle.locator("button[data-testid^='tab-close-']");
    const slot = idle.getByTestId("tab-state-slot-bot-idle-tile");
    await expect(close).toBeVisible();
    const width = await idle.evaluate(
      (element) => element.getBoundingClientRect().width,
    );
    await insideScroller(slot);
    await insideScroller(close);

    await page.evaluate(() => window.__setBotTabMark("bot-idle", "failed"));
    await expect(idle.locator("[data-status-dot]")).toBeVisible();
    expect(
      await idle.evaluate((element) => element.getBoundingClientRect().width),
    ).toBe(width);
    await insideScroller(idle.locator("[data-status-dot]"));
    await insideScroller(close);

    await page.evaluate(() => window.__setBotTabMark("bot-idle", null));
    await expect(idle.locator("[data-status-dot]")).toHaveCount(0);
    expect(
      await idle.evaluate((element) => element.getBoundingClientRect().width),
    ).toBe(width);
    await insideScroller(slot);
    await insideScroller(close);
  });
}

for (const theme of ["light", "dark"] as const) {
  test.describe(`${theme} theme`, () => {
    test.use({ colorScheme: theme });

    test("the status dot stays 8px and keeps its tone at rest, hover, and active", async ({
      page,
    }) => {
      const strip = await visit(page, theme, undefined);
      const replyTab = tab(strip, "Reply bot");
      const failedTab = tab(strip, "Failed bot");

      async function readDot(tabLocator: Locator): Promise<{
        readonly background: string;
        readonly width: number;
        readonly height: number;
      }> {
        const dot = tabLocator.getByTestId("bot-tab-state-dot");
        await expect(dot).toBeVisible();
        return dot.evaluate((element) => {
          const bounds = element.getBoundingClientRect();
          return {
            background: getComputedStyle(element).backgroundColor,
            width: bounds.width,
            height: bounds.height,
          };
        });
      }

      await moveOutsideStrip(page);
      const rest = await readDot(replyTab);
      expect(rest.width).toBe(8);
      expect(rest.height).toBe(8);

      await replyTab.hover();
      await settleAnimations(page);
      expect(await readDot(replyTab)).toEqual(rest);

      await page.mouse.move(
        1,
        await page.evaluate(() => window.innerHeight - 10),
      );
      await failedTab.click();
      await page.evaluate(() => window.__activateBotTab("bot-failed-tile"));
      await settleAnimations(page);
      await expect(failedTab).toHaveAttribute("aria-selected", "true");
      await assertDotPaint(page, failedTab, "failure", "bg-destructive");
      await assertDotPlacement(
        failedTab,
        "Failed bot",
        "bot-mascot-bot-failed",
        true,
      );
      const active = await readDot(failedTab);
      expect(active.width).toBe(8);
      expect(active.height).toBe(8);
      expect(active.background).not.toBe(rest.background);
    });

    test("captures resting, hovered, and marked active strip views", async ({
      page,
    }) => {
      test.skip(
        SHOTS_DIR === undefined,
        "set BOT_TAB_STATE_MARKS_SHOTS_DIR to write screenshots",
      );
      const strip = await visit(page, theme, undefined);
      await moveOutsideStrip(page);
      await saveStrip(page, `${theme}-resting.png`);
      await tab(strip, "Reply bot").hover();
      await settleAnimations(page);
      await saveStrip(page, `${theme}-hover.png`);
      await page.mouse.move(
        1,
        await page.evaluate(() => window.innerHeight - 10),
      );
      const failedTab = tab(strip, "Failed bot");
      await failedTab.click();
      await page.evaluate(() => window.__activateBotTab("bot-failed-tile"));
      await settleAnimations(page);
      await expect(failedTab).toHaveAttribute("aria-selected", "true");
      await expect(failedTab.getByTestId("bot-tab-state-dot")).toHaveAttribute(
        "data-status-dot",
        "failure",
      );
      await saveStrip(page, `${theme}-active.png`);
    });

    test.describe("3x zoom", () => {
      test.use({ deviceScaleFactor: 3 });

      test("captures resting and marked active strip views", async ({
        page,
      }) => {
        test.skip(
          SHOTS_DIR === undefined,
          "set BOT_TAB_STATE_MARKS_SHOTS_DIR to write screenshots",
        );
        const strip = await visit(page, theme, undefined);
        await moveOutsideStrip(page);
        await saveStrip(page, `${theme}-resting-zoom-3x.png`);
        const failedTab = tab(strip, "Failed bot");
        await failedTab.click();
        await page.evaluate(() => window.__activateBotTab("bot-failed-tile"));
        await settleAnimations(page);
        await expect(failedTab).toHaveAttribute("aria-selected", "true");
        await expect(
          failedTab.getByTestId("bot-tab-state-dot"),
        ).toHaveAttribute("data-status-dot", "failure");
        await saveStrip(page, `${theme}-active-zoom-3x.png`);
      });
    });
  });
}
