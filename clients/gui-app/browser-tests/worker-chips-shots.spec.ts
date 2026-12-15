import { expect, test, type Locator, type Page } from "@playwright/test";

import { fixture, nextFrames } from "./support/fixtures.ts";
import type { DockState } from "./support/lower-dock-probe.d.ts";

// A bot's worker chips above its message box, in the dark theme, at the two
// widths that matter: 1280 wide and a phone's 390. Each case saves a picture
// (`testInfo.outputPath`) and claims what the picture shows: the chips' names,
// that nothing overflows sideways, that no chip overlaps another chip or the
// line, and what each list row says.

const PILL = '[data-testid="chat-dock-compact-strip"]';
const WORKING_STATUS = '[data-testid="courier-working-status"]';
const WORKERS_CHIP = '[data-testid="courier-workers-chip"]';
const FAILED_CHIP = '[data-testid="courier-failed-workers-chip"]';
// Every chip button of the row, the two worker chips among them; the row
// itself is not one.
const CHIP_BUTTONS = "button[data-chat-dock-chip]";
const ROWS = '[data-testid="courier-worker-row"]';
const OVERLAY = "[data-chat-lower-surfaces-overlay]";
const PHONE_CHIP = "[data-dock-phone-chip]";

const WIDTHS = [
  { name: "1280", width: 1280, height: 800 },
  { name: "390", width: 390, height: 844 },
] as const;

interface Start {
  /** The bot's turn runs (`agents`) or nothing does (`none`). */
  readonly working: DockState["working"] & ("agents" | "none");
  readonly agents: number;
  readonly background: number;
  readonly failed: number;
  readonly list: DockState["list"];
}

const SIX_WORKING_TWO_FAILED: Start = {
  working: "agents",
  agents: 6,
  background: 2,
  failed: 2,
  list: "none",
};

async function open(page: Page, start: Start): Promise<void> {
  const query = new URLSearchParams({
    working: start.working,
    chips: "many",
    view: "bots",
    theme: "dark",
    agents: String(start.agents),
    background: String(start.background),
    failed: String(start.failed),
    list: start.list,
    doing: "thinking",
  });
  await page.goto(`${fixture("chat-lower-dock-row")}?${query.toString()}`);
  await page.waitForFunction(() => window.__lowerDock?.ready === true);
  await expect(page.locator("[data-composer-shell]")).toBeVisible();
  await expect(page.locator(PILL)).toBeVisible();
  expect(
    await page.evaluate(() =>
      document.documentElement.classList.contains("dark"),
    ),
    "the page is in the dark theme",
  ).toBe(true);
  await nextFrames(page, 4);
}

async function selectPhoneList(
  page: Page,
  section: "working" | "failed",
): Promise<void> {
  const chip = page.locator(`${PHONE_CHIP} button`);
  if ((await page.locator('[data-testid="chat-dock-switcher"]').count()) === 0)
    await chip.click();
  const tab = page.locator(`[data-testid="chat-dock-switcher-${section}"]`);
  if ((await tab.getAttribute("aria-selected")) !== "true") await tab.click();
}

interface Box {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

async function boxOf(locator: Locator): Promise<Box> {
  const box = await locator.boundingBox();
  if (box === null) throw new Error(`no layout box for ${locator.toString()}`);
  return box;
}

function overlap(a: Box, b: Box): boolean {
  return (
    a.x < b.x + b.width &&
    b.x < a.x + a.width &&
    a.y < b.y + b.height &&
    b.y < a.y + a.height
  );
}

/** Every chip of the row, left to right: the worker chips, then the dock's. */
async function chipBoxes(page: Page): Promise<Box[]> {
  const chips = page.locator(CHIP_BUTTONS);
  const boxes: Box[] = [];
  for (let index = 0; index < (await chips.count()); index += 1) {
    boxes.push(await boxOf(chips.nth(index)));
  }
  return boxes;
}

/** Nothing overflows sideways, and no chip lies on another or on the line. */
async function expectRowIsClean(page: Page, width: number): Promise<void> {
  const pill = page.locator(PILL);
  const pillBox = await boxOf(pill);
  expect(pillBox.x, "the pill starts inside the page").toBeGreaterThanOrEqual(
    0,
  );
  expect(
    pillBox.x + pillBox.width,
    "the pill ends inside the page",
  ).toBeLessThanOrEqual(width);

  const chips = await chipBoxes(page);
  if (width < 600) expect(chips.length).toBe(1);
  else expect(chips.length).toBeGreaterThan(1);
  for (const [index, chip] of chips.entries()) {
    expect(
      chip.x,
      `chip ${String(index)} starts inside the pill`,
    ).toBeGreaterThanOrEqual(pillBox.x);
    for (const other of chips.slice(index + 1)) {
      expect(overlap(chip, other), "two chips overlap").toBe(false);
    }
  }

  const scroll = await pill.evaluate((node) => ({
    scrollWidth: node.scrollWidth,
    clientWidth: node.clientWidth,
  }));
  const chipExtendsPastPill = chips.some(
    (chip) => chip.x + chip.width > pillBox.x + pillBox.width,
  );
  if (chipExtendsPastPill) {
    expect(scroll.scrollWidth).toBeGreaterThan(scroll.clientWidth);
  }
  if (width >= 600) {
    expect(scroll.scrollWidth).toBeLessThanOrEqual(scroll.clientWidth);
  }
  if (chipExtendsPastPill) {
    await pill.evaluate((node) => {
      node.scrollLeft = node.scrollWidth;
    });
    await nextFrames(page, 1);
    const last = await boxOf(page.locator(CHIP_BUTTONS).last());
    expect(
      last.x + last.width,
      "after scrolling, the last chip ends inside the page",
    ).toBeLessThanOrEqual(width);
  }
  await pill.evaluate((node) => {
    node.scrollLeft = 0;
  });

  const status = page.locator(WORKING_STATUS);
  if ((await status.count()) > 0) {
    const line = await boxOf(status);
    for (const chip of chips) {
      expect(overlap(chip, line), "a chip lies on the line").toBe(false);
    }
  }
  const overflow = await page.evaluate((layer) => {
    const root = document.documentElement;
    const overlay = document.querySelector(layer);
    return {
      page: root.scrollWidth - root.clientWidth,
      layer: overlay === null ? -1 : overlay.scrollWidth - overlay.clientWidth,
    };
  }, OVERLAY);
  expect(overflow.page).toBeLessThanOrEqual(0);
  expect(overflow.layer).toBeLessThanOrEqual(0);
}
async function shot(
  page: Page,
  name: string,
  outputPath: (name: string) => string,
): Promise<void> {
  await page.screenshot({
    path: outputPath(`${name}.png`),
    animations: "disabled",
  });
}

async function rowStates(page: Page): Promise<ReadonlyArray<string | null>> {
  return page
    .locator(ROWS)
    .evaluateAll((rows) =>
      rows.map((row) => row.getAttribute("data-worker-state")),
    );
}

function workerListSurface(
  page: Page,
  size: (typeof WIDTHS)[number],
  list: "working" | "failed",
): Locator {
  if (size.width < 600) return page.getByRole("tabpanel");
  return page.getByRole("group", {
    name: list === "working" ? "Workers working" : "Workers failed",
  });
}

async function expectPhonePanelLabelledByTab(
  page: Page,
  size: (typeof WIDTHS)[number],
  list: "working" | "failed",
): Promise<void> {
  if (size.width >= 600) return;
  const tab = page.locator(`[data-testid="chat-dock-switcher-${list}"]`);
  const tabId = await tab.getAttribute("id");
  await expect(page.getByRole("tabpanel")).toHaveAttribute(
    "aria-labelledby",
    tabId ?? "",
  );
}

for (const size of WIDTHS) {
  test.describe(`worker chips at ${size.name} wide, dark`, () => {
    test.use({
      viewport: { width: size.width, height: size.height },
      deviceScaleFactor: 1,
      colorScheme: "dark",
    });

    test(`chips-${size.name}: six working, two failed`, async ({
      page,
    }, testInfo) => {
      await open(page, SIX_WORKING_TWO_FAILED);

      if (size.width < 600) {
        await expect(
          page.locator(`${PHONE_CHIP} button[data-chat-dock-chip]`),
        ).toHaveCount(1);
        await expect(page.locator(PHONE_CHIP)).toHaveAttribute(
          "data-dock-phone-chip",
          "failed",
        );
        await expect(page.locator(`${PHONE_CHIP} [data-chip-more]`)).toHaveText(
          "+4",
        );
        await page.locator(`${PHONE_CHIP} button`).click();
      }

      if (size.width < 600) {
        await expect(
          page.locator('[data-testid="chat-dock-switcher-working"]'),
        ).toContainText("6");
        await expect(
          page.locator('[data-testid="chat-dock-switcher-failed"]'),
        ).toContainText("2");
      } else {
        await expect(
          page.getByRole("button", { name: "Workers, 6 working" }),
        ).toBeVisible();
        await expect(
          page.getByRole("button", { name: "2 failed" }),
        ).toBeVisible();
      }
      if (size.width >= 600)
        await expect(page.locator(FAILED_CHIP)).toHaveAttribute(
          "aria-label",
          "2 failed",
        );
      await expectRowIsClean(page, size.width);
      await shot(
        page,
        `chips-${size.name}`,
        testInfo.outputPath.bind(testInfo),
      );
    });

    test(`working-list-${size.name}: four in a turn, then two waiting`, async ({
      page,
    }, testInfo) => {
      await open(page, { ...SIX_WORKING_TWO_FAILED, list: "working" });
      if (size.width < 600) await selectPhoneList(page, "working");

      const listSurface = workerListSurface(page, size, "working");
      await expect(listSurface).toBeVisible();
      await expectPhonePanelLabelledByTab(page, size, "working");
      expect(await rowStates(page)).toEqual([
        "working",
        "working",
        "working",
        "working",
        "waiting",
        "waiting",
      ]);
      if (size.width < 600) {
        await expect(
          page.locator('[data-testid="chat-dock-switcher-working"]'),
        ).toHaveAttribute("aria-selected", "true");
      } else {
        await expect(
          page.getByRole("button", { name: "Workers, 6 working" }),
        ).toHaveAttribute("aria-pressed", "true");
      }
      await expectRowIsClean(page, size.width);
      await shot(
        page,
        `working-list-${size.name}`,
        testInfo.outputPath.bind(testInfo),
      );
    });

    test(`failed-list-${size.name}: two failed rows`, async ({
      page,
    }, testInfo) => {
      await open(page, { ...SIX_WORKING_TWO_FAILED, list: "failed" });
      if (size.width < 600) await selectPhoneList(page, "failed");

      const listSurface = workerListSurface(page, size, "failed");
      await expect(listSurface).toBeVisible();
      await expectPhonePanelLabelledByTab(page, size, "failed");
      expect(await rowStates(page)).toEqual(["failed", "failed"]);
      if (size.width < 600) {
        await expect(
          page.locator('[data-testid="chat-dock-switcher-failed"]'),
        ).toHaveAttribute("aria-selected", "true");
      } else {
        await expect(
          page.getByRole("button", { name: "2 failed" }),
        ).toHaveAttribute("aria-pressed", "true");
      }
      await expectRowIsClean(page, size.width);
      await shot(
        page,
        `failed-list-${size.name}`,
        testInfo.outputPath.bind(testInfo),
      );
    });

    for (const list of ["working", "failed"] as const) {
      test(`escape-${list}-${size.name}: one Escape from a focused title closes the list`, async ({
        page,
      }) => {
        await open(page, SIX_WORKING_TWO_FAILED);
        let chipSelector: string;
        if (size.width < 600) chipSelector = `${PHONE_CHIP} button`;
        else if (list === "working") chipSelector = WORKERS_CHIP;
        else chipSelector = FAILED_CHIP;
        const chip = page.locator(chipSelector);
        if (size.width < 600) await selectPhoneList(page, list);
        else await chip.click();
        const group = workerListSurface(page, size, list);
        await expect(group).toBeVisible();
        await expectPhonePanelLabelledByTab(page, size, list);

        // Tab on from the chip to the first worker title, as a keyboard does.
        for (let step = 0; step < 10; step += 1) {
          await page.keyboard.press("Tab");
          if (
            await group.evaluate((node) => {
              const active = document.activeElement;
              return (
                active !== null &&
                node.contains(active) &&
                active.closest('[data-testid="courier-worker-row"]') !== null
              );
            })
          ) {
            break;
          }
        }
        // Other chips passed on the way keep a closed tooltip of their own.
        await expect(
          page
            .getByRole("tooltip")
            .filter({ hasText: "Open this worker" })
            .first(),
        ).toBeVisible();

        await page.keyboard.press("Escape");

        await expect(group).toBeHidden();
        await expect(chip).toBeFocused();
      });
    }

    test(`failed-only-${size.name}: no turn, nothing working, one failed`, async ({
      page,
    }, testInfo) => {
      await open(page, {
        working: "none",
        agents: 0,
        background: 0,
        failed: 1,
        list: "none",
      });

      if (size.width < 600) await page.locator(`${PHONE_CHIP} button`).click();

      await expect(
        page.getByRole("button", { name: "1 failed" }),
      ).toBeVisible();
      if (size.width >= 600)
        await expect(page.locator(WORKERS_CHIP)).toHaveCount(0);
      await expect(page.locator(WORKING_STATUS)).toHaveCount(0);
      await expectRowIsClean(page, size.width);
      await shot(
        page,
        `failed-only-${size.name}`,
        testInfo.outputPath.bind(testInfo),
      );
    });
  });
}
