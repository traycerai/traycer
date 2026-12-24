import { expect, test, type Locator, type Page } from "@playwright/test";

import { fixture, nextFrames, wheelsDelivered } from "./support/fixtures.ts";

// Real-layout and real-wheel regression tests for popovers that pin chrome
// outside an inner scroll list:
// 1. ResourceMonitorPopover on a short desktop window.
// 2. ProviderCliCandidatesSection's VersionMenuTrigger inside Settings'
//    PromotableModalFrame.
//
// jsdom lays nothing out, so clipping against `--radix-popover-content-available-height`
// and native wheel delivery through Radix's modal scroll lock must be verified
// in Chrome.

interface Box {
  readonly top: number;
  readonly bottom: number;
  readonly left: number;
  readonly right: number;
}

interface ScrollMetrics {
  readonly scrollTop: number;
  readonly scrollHeight: number;
  readonly clientHeight: number;
}

async function requireBox(locator: Locator, label: string): Promise<Box> {
  const box = await locator.boundingBox();
  if (box === null) throw new Error(`no layout box for ${label}`);
  return {
    top: box.y,
    bottom: box.y + box.height,
    left: box.x,
    right: box.x + box.width,
  };
}

/**
 * The popover zooms and slides in as it opens, and settling its height can
 * start that again. A box read before it rests is not the box it rests at, and
 * reads taken one by one can straddle a frame of it.
 */
async function openAnimationFinished(popover: Locator): Promise<void> {
  await popover.evaluate(async (element) => {
    let running = element.getAnimations();
    while (running.length > 0) {
      // A replaced animation rejects `finished`; the loop reads what runs now.
      await Promise.allSettled(running.map((animation) => animation.finished));
      running = element.getAnimations();
    }
  });
}

async function readScroll(locator: Locator): Promise<ScrollMetrics> {
  return locator.evaluate((element) => ({
    scrollTop: element.scrollTop,
    scrollHeight: element.scrollHeight,
    clientHeight: element.clientHeight,
  }));
}

async function wheelToBottom(
  page: Page,
  scroller: Locator,
  visibleBounds: Box,
): Promise<ScrollMetrics> {
  const scrollerBox = await requireBox(scroller, "scroller");
  const top = Math.max(scrollerBox.top, visibleBounds.top);
  const bottom = Math.min(scrollerBox.bottom, visibleBounds.bottom);
  const left = Math.max(scrollerBox.left, visibleBounds.left);
  const right = Math.min(scrollerBox.right, visibleBounds.right);
  expect(bottom - top, "visible scroller height").toBeGreaterThan(8);
  await page.mouse.move(
    Math.round((left + right) / 2),
    Math.round((top + bottom) / 2),
  );
  await wheelsDelivered(
    page,
    Array.from({ length: 12 }, () => ({ deltaX: 0, deltaY: 200 })),
    1,
  );
  await nextFrames(page, 2);
  return readScroll(scroller);
}

test.describe("ResourceMonitorPopover on a short viewport", () => {
  test.use({ viewport: { width: 1024, height: 420 } });

  test("scrolls to the last process row by mouse wheel without clipping past the popover", async ({
    page,
  }) => {
    await page.goto(`${fixture("popover-scroll-cap")}?surface=resources`);
    const trigger = page.getByTestId("resource-monitor-header-button");
    await expect(trigger).toBeVisible();
    await trigger.click();

    const popover = page.getByRole("dialog", { name: "Resources" });
    await expect(popover).toBeVisible();
    const lastRow = popover.getByText("worker-16", { exact: true });
    await expect(lastRow).toBeAttached();
    await openAnimationFinished(popover);
    await nextFrames(page, 3);

    const popoverBox = await requireBox(popover, "resources popover");
    const scroller = popover.locator("div.overflow-y-auto");
    const scrollerBox = await requireBox(scroller, "resources list scroller");

    expect(popoverBox.bottom).toBeLessThanOrEqual(420 + 1);
    expect(scrollerBox.bottom).toBeLessThanOrEqual(popoverBox.bottom + 1);

    const before = await readScroll(scroller);
    expect(before.scrollHeight).toBeGreaterThan(before.clientHeight);
    expect(before.scrollTop).toBe(0);

    const after = await wheelToBottom(page, scroller, popoverBox);
    expect(after.scrollTop).toBeGreaterThan(0);
    expect(after.scrollTop + after.clientHeight).toBeGreaterThanOrEqual(
      after.scrollHeight - 2,
    );

    const lastRowBox = await requireBox(lastRow, "last worker row");
    expect(lastRowBox.top).toBeGreaterThanOrEqual(popoverBox.top - 1);
    expect(lastRowBox.bottom).toBeLessThanOrEqual(popoverBox.bottom + 1);

    const heading = popover.getByRole("heading", { name: "Resources" });
    const headingBox = await requireBox(heading, "Resources heading");
    expect(headingBox.top).toBeGreaterThanOrEqual(popoverBox.top - 1);
  });
});

test("leaves no empty meter gap on phone when RAM share is unavailable", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 800 });
  await page.goto(
    `${fixture("popover-scroll-cap")}?surface=resources&noMemoryShare=1`,
  );
  await page.getByTestId("resource-monitor-header-button").click();
  const popover = page.getByRole("dialog", { name: "Resources" });
  await expect(popover).toBeVisible();
  const meterRow = popover.getByTestId("resource-cpu-bar").locator("xpath=..");
  await expect
    .poll(() =>
      meterRow.evaluate((element) => getComputedStyle(element).marginTop),
    )
    .toBe("0px");
  await expect(
    popover.getByRole("progressbar", { name: "Tracked RAM share" }),
  ).toHaveCount(0);
});

test("keeps each resource meter under its own label", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`${fixture("popover-scroll-cap")}?surface=resources`);
  await page.getByTestId("resource-monitor-header-button").click();
  const popover = page.getByRole("dialog", { name: "Resources" });
  await expect(popover).toBeVisible();
  await openAnimationFinished(popover);
  await nextFrames(page, 2);
  const cpu = await requireBox(
    popover.getByText("CPU", { exact: true }),
    "CPU label",
  );
  const memory = await requireBox(
    popover.getByText("Memory", { exact: true }),
    "Memory label",
  );
  const ram = await requireBox(
    popover.getByText("RAM share", { exact: true }),
    "RAM label",
  );
  const cpuBar = await requireBox(
    popover.getByTestId("resource-cpu-bar"),
    "CPU bar",
  );
  const ramMeter = popover.getByRole("progressbar", {
    name: "Tracked RAM share",
  });
  const ramBar = await requireBox(ramMeter, "RAM bar");
  await expect(ramMeter.locator("div")).toHaveClass(/bg-foreground/);
  expect(cpu.top).toBe(memory.top);
  expect(cpu.top).toBe(ram.top);
  expect(cpuBar.left).toBeLessThan(memory.left);
  expect(ramBar.left).toBeGreaterThan(memory.left);
  expect(cpuBar.top).toBe(ramBar.top);
  const memoryControl = popover
    .getByText("Memory", { exact: true })
    .locator('xpath=ancestor::*[@data-slot="tooltip-trigger"]');
  await memoryControl.focus();
  await expect(memoryControl).toBeFocused();
  await expect(page.getByRole("tooltip")).toContainText(
    "Resident memory (RSS)",
  );
  await page.screenshot({
    path: test.info().outputPath("resource-summary.png"),
  });
});

test.describe("VersionMenuTrigger inside Settings modal", () => {
  test.use({ viewport: { width: 1024, height: 640 } });

  test("stays inside the modal bounds and reaches the last version by mouse wheel", async ({
    page,
  }) => {
    await page.goto(`${fixture("popover-scroll-cap")}?surface=version-menu`);
    const modal = page.locator('[data-slot="dialog-content"]');
    await expect(modal).toBeVisible();

    const trigger = page.getByRole("button", { name: "opencode CLI version" });
    await expect(trigger).toBeVisible();
    await trigger.click();

    const popover = page.locator('[data-slot="popover-content"]');
    await expect(popover).toBeVisible();
    const panel = popover.getByTestId("provider-pack-version-manager");
    await expect(panel).toBeVisible();
    await openAnimationFinished(popover);
    await nextFrames(page, 3);

    const modalBox = await requireBox(modal, "settings modal");
    const popoverBox = await requireBox(popover, "version menu popover");
    expect(popoverBox.top).toBeGreaterThanOrEqual(modalBox.top - 1);
    expect(popoverBox.bottom).toBeLessThanOrEqual(modalBox.bottom + 1);

    const sharedLine = popover.getByTestId("provider-pack-shared-line");
    const sharedLineBox = await requireBox(
      sharedLine,
      "version manager shared banner",
    );
    expect(sharedLineBox.top).toBeGreaterThanOrEqual(popoverBox.top - 1);

    const footer = popover.getByText("Auto-download updates");
    const footerBox = await requireBox(footer, "version manager footer");
    expect(footerBox.bottom).toBeLessThanOrEqual(popoverBox.bottom + 1);

    const list = panel.locator("ul");
    const listBox = await requireBox(list, "version list");
    expect(listBox.bottom).toBeLessThanOrEqual(popoverBox.bottom + 1);

    const before = await readScroll(list);
    expect(before.scrollHeight).toBeGreaterThan(before.clientHeight);
    expect(before.scrollTop).toBe(0);

    const visibleBounds: Box = {
      top: Math.max(popoverBox.top, modalBox.top),
      bottom: Math.min(popoverBox.bottom, modalBox.bottom),
      left: Math.max(popoverBox.left, modalBox.left),
      right: Math.min(popoverBox.right, modalBox.right),
    };
    const after = await wheelToBottom(page, list, visibleBounds);
    expect(after.scrollTop).toBeGreaterThan(0);
    expect(after.scrollTop + after.clientHeight).toBeGreaterThanOrEqual(
      after.scrollHeight - 2,
    );

    const lastVersion = list.getByText("2.1.0", { exact: true });
    const lastVersionBox = await requireBox(lastVersion, "last version row");
    expect(lastVersionBox.top).toBeGreaterThanOrEqual(listBox.top - 1);
    expect(lastVersionBox.bottom).toBeLessThanOrEqual(listBox.bottom + 1);

    const footerAfter = await requireBox(
      footer,
      "version manager footer after wheel",
    );
    expect(footerAfter.bottom).toBeLessThanOrEqual(popoverBox.bottom + 1);
  });
});
