import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { expect, test, type Locator, type Page } from "@playwright/test";

import { fixture, nextFrames } from "./support/fixtures.ts";

const SHOTS_DIR = process.env.CHIPS_ONE_LIST_SHOTS_DIR;

type ChipListId = "working" | "failed" | "filesChanged" | "background" | "todo";

const CHIP_SEQUENCE: ReadonlyArray<ChipListId> = [
  "working",
  "background",
  "failed",
  "filesChanged",
  "todo",
  "working",
];

const CHIP_ROW_SELECTOR = '[data-testid="chat-dock-chip-row"]';
const WORKER_LIST_SELECTOR = "[data-worker-list]";
const DOCK_SLOT_SELECTOR = '[data-testid="chat-dock-attached-panel-slot"]';
const DOCK_PANEL_SELECTOR = '[data-testid="chat-dock-attached-panel"]';

function chipSelector(id: ChipListId): string {
  if (id === "working") return '[data-testid="courier-workers-chip"]';
  if (id === "failed") return '[data-testid="courier-failed-workers-chip"]';
  return `[data-testid="chat-dock-chip-${id}"]`;
}

function isWorkerList(id: ChipListId): boolean {
  return id === "working" || id === "failed";
}

async function openFixture(page: Page): Promise<void> {
  const url = `${fixture("chat-lower-dock-row")}?working=waiting&agents=3&failed=2&chips=many&view=bots`;
  await page.goto(url);
  await page.waitForFunction(() => window.__lowerDock?.ready === true);
  await expect(page.locator("[data-composer-shell]")).toBeVisible();
  for (const id of [
    "working",
    "failed",
    "filesChanged",
    "background",
    "todo",
  ] as const) {
    await expect(page.locator(chipSelector(id))).toBeVisible();
  }
  await nextFrames(page, 4);
}

function pressedChips(page: Page): Locator {
  return page.locator(`${CHIP_ROW_SELECTOR} button[aria-pressed="true"]`);
}

async function assertOnlyListVisible(
  page: Page,
  expected: ChipListId | null,
): Promise<void> {
  if (expected === null) {
    await expect(page.locator(WORKER_LIST_SELECTOR)).toHaveCount(0);
    await expect(page.locator(DOCK_SLOT_SELECTOR)).toHaveCount(0);
    await expect(pressedChips(page)).toHaveCount(0);
    return;
  }
  if (isWorkerList(expected)) {
    await expect(
      page.locator(`[data-worker-list="${expected}"]`),
    ).toBeVisible();
    await expect(page.locator(WORKER_LIST_SELECTOR)).toHaveCount(1);
    await expect(page.locator(DOCK_SLOT_SELECTOR)).toHaveCount(0);
  } else {
    await expect(page.locator(DOCK_SLOT_SELECTOR)).toHaveCount(1);
    await expect(page.locator(DOCK_SLOT_SELECTOR)).toBeVisible();
    await expect(
      page.locator(`${DOCK_PANEL_SELECTOR}[data-dock-section="${expected}"]`),
    ).toBeVisible();
    await expect(page.locator(WORKER_LIST_SELECTOR)).toHaveCount(0);
  }
  await expect(pressedChips(page)).toHaveCount(1);
  await expect(page.locator(chipSelector(expected))).toHaveAttribute(
    "aria-pressed",
    "true",
  );
}

async function saveShot(
  page: Page,
  width: number,
  list: ChipListId,
): Promise<void> {
  if (SHOTS_DIR === undefined || SHOTS_DIR.length === 0) return;
  await mkdir(SHOTS_DIR, { recursive: true });
  const shot = await page.screenshot({ animations: "disabled" });
  await writeFile(path.join(SHOTS_DIR, `${String(width)}-${list}.png`), shot);
}

const VIEWPORTS: ReadonlyArray<{
  readonly label: string;
  readonly width: number;
  readonly height: number;
}> = [
  { label: "desktop 1280x720", width: 1280, height: 720 },
  { label: "phone 390x844", width: 390, height: 844 },
];

for (const viewport of VIEWPORTS) {
  test.describe(`chips open one list at a time (${viewport.label})`, () => {
    test.use({
      viewport: { width: viewport.width, height: viewport.height },
      deviceScaleFactor: 1,
    });

    test("switches cleanly across all five lists and closes on re-click", async ({
      page,
    }) => {
      await openFixture(page);
      await assertOnlyListVisible(page, null);

      const captured = new Set<ChipListId>();
      for (const list of CHIP_SEQUENCE) {
        await page.locator(chipSelector(list)).click();
        await nextFrames(page, 6);
        await assertOnlyListVisible(page, list);
        if (!captured.has(list)) {
          captured.add(list);
          await saveShot(page, viewport.width, list);
        }
      }

      // Clicking the active chip closes it.
      const lastList = CHIP_SEQUENCE[CHIP_SEQUENCE.length - 1];
      await page.locator(chipSelector(lastList)).click();
      await nextFrames(page, 6);
      await assertOnlyListVisible(page, null);
    });

    test("closes an open worker list and an open dock panel on Escape and returns focus to its chip", async ({
      page,
    }) => {
      await openFixture(page);

      // Escape inside open worker list.
      const workingChip = page.locator(chipSelector("working"));
      await workingChip.click();
      await assertOnlyListVisible(page, "working");
      const workerRowButton = page
        .locator('[data-worker-list="working"] button')
        .first();
      await workerRowButton.focus();
      await page.keyboard.press("Escape");
      await assertOnlyListVisible(page, null);
      await expect(workingChip).toBeFocused();

      // Escape inside open dock panel.
      const filesChip = page.locator(chipSelector("filesChanged"));
      await filesChip.click();
      await assertOnlyListVisible(page, "filesChanged");
      const dockButton = page.locator(`${DOCK_PANEL_SELECTOR} button`).first();
      await dockButton.focus();
      await page.keyboard.press("Escape");
      await assertOnlyListVisible(page, null);
      await expect(filesChip).toBeFocused();
    });
  });
}
