import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { expect, test, type Locator, type Page } from "@playwright/test";

import { fixture, nextFrames } from "./support/fixtures.ts";

const SHOTS_DIR = process.env.CHIPS_ONE_LIST_SHOTS_DIR;

type BotsChipListId =
  | "working"
  | "failed"
  | "filesChanged"
  | "background"
  | "sandboxes"
  | "todo";

type DetailedChipListId =
  | "activeAgents"
  | "filesChanged"
  | "background"
  | "sandboxes"
  | "todo";

type ChipListId = BotsChipListId | DetailedChipListId;

const BOTS_CHIPS: ReadonlyArray<BotsChipListId> = [
  "working",
  "failed",
  "filesChanged",
  "background",
  "sandboxes",
  "todo",
];

const BOTS_CHIP_SEQUENCE: ReadonlyArray<BotsChipListId> = [
  "working",
  "background",
  "failed",
  "filesChanged",
  "sandboxes",
  "todo",
  "working",
];

const DETAILED_CHIPS: ReadonlyArray<DetailedChipListId> = [
  "filesChanged",
  "activeAgents",
  "background",
  "sandboxes",
  "todo",
];

const DETAILED_CHIP_SEQUENCE: ReadonlyArray<DetailedChipListId> = [
  "activeAgents",
  "background",
  "activeAgents",
  "sandboxes",
  "filesChanged",
  "todo",
  "activeAgents",
];

const CHIP_ROW_SELECTOR = '[data-testid="chat-dock-chip-row"]';
const PHONE_CHIP_SELECTOR = "[data-dock-phone-chip]";
const SWITCHER_SELECTOR = '[data-testid="chat-dock-switcher"]';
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

async function openFixture(
  page: Page,
  query: string,
  expectedChips: ReadonlyArray<ChipListId>,
): Promise<void> {
  await page.goto(`${fixture("chat-lower-dock-row")}?${query}`);
  await page.waitForFunction(() => window.__lowerDock?.ready === true);
  await expect(page.locator("[data-composer-shell]")).toBeVisible();
  for (const id of expectedChips) {
    if ((await page.locator(PHONE_CHIP_SELECTOR).count()) === 0) {
      await expect(page.locator(chipSelector(id))).toBeVisible();
    }
  }
  if (await page.locator(PHONE_CHIP_SELECTOR).count()) {
    await expect(
      page.locator(`${CHIP_ROW_SELECTOR} button[data-chat-dock-chip]`),
    ).toHaveCount(1);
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
  const phone = (await page.locator(PHONE_CHIP_SELECTOR).count()) > 0;
  if (expected === null) {
    await expect(page.locator(WORKER_LIST_SELECTOR)).toHaveCount(0);
    await expect(page.locator(DOCK_SLOT_SELECTOR)).toHaveCount(0);
    if (phone) await expect(page.locator(SWITCHER_SELECTOR)).toHaveCount(0);
    else await expect(pressedChips(page)).toHaveCount(0);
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
  if (phone) {
    await expect(
      page.locator(
        `${SWITCHER_SELECTOR} [data-testid="chat-dock-switcher-${expected}"]`,
      ),
    ).toHaveAttribute("aria-selected", "true");
  } else {
    await expect(pressedChips(page)).toHaveCount(1);
    await expect(page.locator(chipSelector(expected))).toHaveAttribute(
      "aria-pressed",
      "true",
    );
  }
}

async function openPhoneList(page: Page, id: ChipListId): Promise<Locator> {
  const chip = page.locator(`${PHONE_CHIP_SELECTOR} button`);
  if ((await page.locator(SWITCHER_SELECTOR).count()) === 0) await chip.click();
  const tab = page.locator(`[data-testid="chat-dock-switcher-${id}"]`);
  if ((await tab.getAttribute("aria-selected")) !== "true") await tab.click();
  return chip;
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

    if (viewport.width < 600) {
      test("keeps the selected list open when a height-changing tab swap moves the switcher", async ({
        page,
      }) => {
        await openFixture(
          page,
          "working=waiting&agents=3&failed=2&chips=many&sandboxes=1&view=bots",
          BOTS_CHIPS,
        );
        await openPhoneList(page, "working");
        const working = page.locator('[data-worker-list="working"]');
        await expect(working).toBeVisible();
        const workingHeight = await working.evaluate(
          (list) => list.getBoundingClientRect().height,
        );

        await page
          .locator('[data-testid="chat-dock-switcher-background"]')
          .click();
        const background = page.locator(
          '[data-testid="chat-dock-attached-panel"]',
        );
        await expect(background).toBeVisible();
        await nextFrames(page, 6);
        const backgroundHeight = await background.evaluate(
          (panel) => panel.getBoundingClientRect().height,
        );
        expect(Math.abs(workingHeight - backgroundHeight)).toBeGreaterThan(1);

        const failedTab = page.locator(
          '[data-testid="chat-dock-switcher-failed"]',
        );
        await failedTab.click();
        await expect(failedTab).toHaveAttribute("aria-selected", "true");
        await expect(failedTab).toBeFocused();
        await expect(page.locator('[data-worker-list="failed"]')).toBeVisible();
      });
    }

    test("switches cleanly across all six lists in bots view and closes on re-click", async ({
      page,
    }) => {
      await openFixture(
        page,
        "working=waiting&agents=3&failed=2&chips=many&sandboxes=1&view=bots",
        BOTS_CHIPS,
      );
      await assertOnlyListVisible(page, null);

      const captured = new Set<ChipListId>();
      for (const list of BOTS_CHIP_SEQUENCE) {
        if (viewport.width < 600) await openPhoneList(page, list);
        else await page.locator(chipSelector(list)).click();
        await nextFrames(page, 6);
        await assertOnlyListVisible(page, list);
        if (!captured.has(list)) {
          captured.add(list);
          await saveShot(page, viewport.width, list);
        }
      }

      // Clicking the active chip closes it.
      const lastList = BOTS_CHIP_SEQUENCE[BOTS_CHIP_SEQUENCE.length - 1];
      await page
        .locator(
          viewport.width < 600
            ? `${PHONE_CHIP_SELECTOR} button`
            : chipSelector(lastList),
        )
        .click();
      await nextFrames(page, 6);
      await assertOnlyListVisible(page, null);
    });

    test("switches cleanly between Active agents and sibling dock lists in a non-bot Detailed chat", async ({
      page,
    }) => {
      await openFixture(
        page,
        "working=agents&agents=3&chips=many&sandboxes=1&view=detailed&chat=agent",
        DETAILED_CHIPS,
      );
      await assertOnlyListVisible(page, null);

      let capturedActiveAgents = false;
      for (const list of DETAILED_CHIP_SEQUENCE) {
        if (viewport.width < 600) await openPhoneList(page, list);
        else await page.locator(chipSelector(list)).click();
        await nextFrames(page, 6);
        await assertOnlyListVisible(page, list);
        if (list === "activeAgents" && !capturedActiveAgents) {
          capturedActiveAgents = true;
          await saveShot(page, viewport.width, "activeAgents");
        }
      }

      // Clicking Active agents again closes it.
      await page
        .locator(
          viewport.width < 600
            ? `${PHONE_CHIP_SELECTOR} button`
            : chipSelector("activeAgents"),
        )
        .click();
      await nextFrames(page, 6);
      await assertOnlyListVisible(page, null);
    });

    test("closes an open worker list and an open dock panel on Escape and returns focus to its chip", async ({
      page,
    }) => {
      await openFixture(
        page,
        "working=waiting&agents=3&failed=2&chips=many&sandboxes=1&view=bots",
        BOTS_CHIPS,
      );

      // Escape inside open worker list.
      const workingChip =
        viewport.width < 600
          ? await openPhoneList(page, "working")
          : page.locator(chipSelector("working"));
      if (viewport.width >= 600) await workingChip.click();
      await assertOnlyListVisible(page, "working");
      const workerRowButton = page
        .locator('[data-worker-list="working"] button')
        .first();
      await workerRowButton.focus();
      await page.keyboard.press("Escape");
      await assertOnlyListVisible(page, null);
      await expect(workingChip).toBeFocused();

      // Escape inside open dock panel.
      const filesChip =
        viewport.width < 600
          ? await openPhoneList(page, "filesChanged")
          : page.locator(chipSelector("filesChanged"));
      if (viewport.width >= 600) await filesChip.click();
      await assertOnlyListVisible(page, "filesChanged");
      const dockButton = page.locator(`${DOCK_PANEL_SELECTOR} button`).first();
      await dockButton.focus();
      await page.keyboard.press("Escape");
      await assertOnlyListVisible(page, null);
      await expect(filesChip).toBeFocused();
    });
  });
}
