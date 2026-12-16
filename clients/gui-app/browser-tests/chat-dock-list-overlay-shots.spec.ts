import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { expect, test, type Locator, type Page } from "@playwright/test";

import { fixture, nextFrames } from "./support/fixtures.ts";

// Visual before/after pairs for chip-opened lists over the real follow-latest
// conversation (`chat-send-follow?dock=overlay`).
//
// Set LIST_OVERLAY_SHOTS_DIR=<dir> to write PNGs into <dir>.

const SHOTS_DIR = process.env.LIST_OVERLAY_SHOTS_DIR;

const SCROLLER = '[data-testid="chat-messages-scroll"]';
const COMPOSER = "[data-composer-shell]";
const WORKERS_CHIP = '[data-testid="courier-workers-chip"]';
const FILES_CHIP = '[data-testid="chat-dock-chip-filesChanged"]';
const TODO_CHIP = '[data-testid="chat-dock-chip-todo"]';
const PHONE_CHIP_BUTTON = "[data-dock-phone-chip] button";
const WORKER_LIST = '[data-worker-list="working"]';
const ATTACHED_PANEL = '[data-testid="chat-dock-attached-panel"]';
const SWITCHER = '[data-testid="chat-dock-switcher"]';
const DEFAULT_FILES_PANEL = '[data-testid="accumulated-changes-panel"]';
const DEFAULT_FILES_BODY =
  '[data-testid="accumulated-changes-panel"] [data-native-scrollbar="true"]';

test.use({
  viewport: { width: 1000, height: 700 },
  deviceScaleFactor: 1,
  colorScheme: "light",
});

async function openFollowOverlay(
  page: Page,
  params: Record<string, string>,
): Promise<void> {
  const query = new URLSearchParams({
    dock: "overlay",
    workers: "11",
    ...params,
  });
  await page.goto(`${fixture("chat-send-follow")}?${query.toString()}`);
  await page.waitForFunction(
    () =>
      window.__followDriver?.ready === true &&
      window.__dockOverlay !== undefined,
  );
  await page.evaluate(() => {
    window.__followDriver?.open("idle");
  });
  await page.waitForFunction(
    (selector) => document.querySelector(selector) !== null,
    SCROLLER,
  );
  await expect(page.locator(COMPOSER)).toBeVisible();
  await page.evaluate((selector) => {
    const node = document.querySelector<HTMLElement>(selector);
    node?.scrollTo({ top: node.scrollHeight });
  }, SCROLLER);
  await expect
    .poll(async () =>
      page.evaluate(() => {
        const reading = window.__followDriver?.probe();
        return (
          reading !== undefined &&
          reading.mode === "following-end" &&
          reading.distance <= 1
        );
      }),
    )
    .toBe(true);
  await nextFrames(page, 10);
}

async function scrollUpAsReader(page: Page): Promise<void> {
  await page.evaluate((selector) => {
    const node = document.querySelector<HTMLElement>(selector);
    if (node === null) return;
    node.scrollTo({ top: Math.max(0, node.scrollTop - 360) });
  }, SCROLLER);
  await expect
    .poll(async () =>
      page.evaluate(() => {
        const reading = window.__followDriver?.probe();
        return reading !== undefined && reading.mode !== "following-end";
      }),
    )
    .toBe(true);
  await nextFrames(page, 6);
}

async function waitForStableHeight(
  page: Page,
  locator: Locator,
): Promise<void> {
  await expect(locator).toBeVisible();
  await expect
    .poll(async () => {
      const first = (await locator.boundingBox())?.height ?? 0;
      await nextFrames(page, 2);
      const second = (await locator.boundingBox())?.height ?? 0;
      return first > 0 && Math.abs(second - first) < 0.5;
    })
    .toBe(true);
  await nextFrames(page, 2);
}

async function picture(page: Page, name: string): Promise<void> {
  const shot = await page.screenshot({ animations: "disabled" });
  await test.info().attach(name, { body: shot, contentType: "image/png" });
  if (SHOTS_DIR !== undefined) {
    await mkdir(SHOTS_DIR, { recursive: true });
    await writeFile(path.join(SHOTS_DIR, `${name}.png`), shot);
  }
}

test.describe("chip list overlay screenshots", () => {
  test("workers-11 closed and open", async ({ page }) => {
    await openFollowOverlay(page, { workers: "11" });
    await picture(page, "workers-11-closed");

    await page.locator(WORKERS_CHIP).click();
    await waitForStableHeight(page, page.locator(WORKER_LIST));
    await picture(page, "workers-11-open");
  });

  test("files-changed closed and open", async ({ page }) => {
    await openFollowOverlay(page, { workers: "3" });
    await picture(page, "files-changed-closed");

    await page.locator(FILES_CHIP).click();
    await waitForStableHeight(page, page.locator(ATTACHED_PANEL));
    await picture(page, "files-changed-open");
  });

  test("todo closed and open", async ({ page }) => {
    await openFollowOverlay(page, { workers: "3" });
    await picture(page, "todo-closed");

    await page.locator(TODO_CHIP).click();
    await waitForStableHeight(page, page.locator(ATTACHED_PANEL));
    await picture(page, "todo-open");
  });

  test("reader-scrolled-up closed and open", async ({ page }) => {
    await openFollowOverlay(page, { workers: "11" });
    await scrollUpAsReader(page);
    await picture(page, "reader-scrolled-up-closed");

    await page.locator(WORKERS_CHIP).click();
    await waitForStableHeight(page, page.locator(WORKER_LIST));
    await picture(page, "reader-scrolled-up-open");
  });

  test("short-pane closed and open", async ({ page }) => {
    await page.setViewportSize({ width: 1000, height: 360 });
    await openFollowOverlay(page, { workers: "11" });
    await picture(page, "short-pane-closed");

    await page.locator(WORKERS_CHIP).click();
    await waitForStableHeight(page, page.locator(WORKER_LIST));
    await picture(page, "short-pane-open");
  });

  test("phone-390 closed and open", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await openFollowOverlay(page, { workers: "11" });
    await picture(page, "phone-390-closed");

    await page.locator(PHONE_CHIP_BUTTON).click();
    await expect(page.locator(SWITCHER)).toBeVisible();
    await waitForStableHeight(page, page.locator(WORKER_LIST));
    await picture(page, "phone-390-open");
  });

  test("default-row closed and expanded", async ({ page }) => {
    await openFollowOverlay(page, { preset: "default", workers: "0" });
    await picture(page, "default-row-closed");

    const trigger = page
      .locator(`${DEFAULT_FILES_PANEL} button[aria-expanded]`)
      .first();
    await trigger.click();
    await expect(trigger).toHaveAttribute("aria-expanded", "true");
    await waitForStableHeight(page, page.locator(DEFAULT_FILES_BODY));
    await picture(page, "default-row-expanded");
  });

  test("wide-bots closed and open at 1700x900", async ({ page }) => {
    await page.setViewportSize({ width: 1700, height: 900 });
    await openFollowOverlay(page, { workers: "11", courier: "1" });
    await picture(page, "wide-bots-closed");

    await page.locator(WORKERS_CHIP).click();
    await waitForStableHeight(page, page.locator(WORKER_LIST));
    await picture(page, "wide-bots-open");
  });

  test("wide-detailed closed and open at 1700x900", async ({ page }) => {
    await page.setViewportSize({ width: 1700, height: 900 });
    await openFollowOverlay(page, { workers: "11" });
    await picture(page, "wide-detailed-closed");

    await page.locator(WORKERS_CHIP).click();
    await waitForStableHeight(page, page.locator(WORKER_LIST));
    await picture(page, "wide-detailed-open");
  });
});
