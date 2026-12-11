import { expect, test, type Locator, type Page } from "@playwright/test";

import { fixture, nextFrames } from "./support/fixtures.ts";

// The Agents tab's filter row (a bot picker and a Working switch), its folding
// group headings, and its guide lines and depth cap, in real Chrome at a
// desktop width and at the phone widths 360 and 390. The fixture is the real
// `TaskPanelAgentsTab` over three bots with 6, 2 and 30 agents, the last
// nested to depth 6 with long names. Layout is the claim: one line, a name
// that keeps its room, a name that truncates, and fingers on touch.

declare global {
  interface Window {
    __agentsFilterReady?: true;
  }
}

const WIDTHS = [
  { name: "desktop", width: 1280, height: 800 },
  { name: "360", width: 360, height: 740 },
  { name: "390", width: 390, height: 844 },
] as const;

const TOTAL = 38;
const DEEP = "cleanup-agent-6";
const DEPTH_FOUR = "cleanup-agent-4";
const DEPTH_THREE = "cleanup-agent-3";
const LONG_TITLE =
  "Depth six agent whose descriptive title is far too long for a single line of the panel";

async function open(page: Page): Promise<void> {
  await page.goto(fixture("task-panel-agents-filter"));
  await page.waitForFunction(() => window.__agentsFilterReady === true);
  await expect(page.getByTestId("task-panel-agents-filter")).toBeVisible();
  await nextFrames(page, 2);
}

function holderOf(page: Page, chatId: string): Locator {
  return page.locator(`[data-chat-id="${chatId}"]`);
}

function titleOf(page: Page, chatId: string): Locator {
  return holderOf(page, chatId)
    .getByTestId("task-panel-agent-row")
    .locator("span.truncate")
    .first();
}

interface Box {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

async function boxOf(locator: Locator): Promise<Box> {
  const box = await locator.boundingBox();
  if (box === null) throw new Error(`no box for ${locator.toString()}`);
  return box;
}

function headingOf(page: Page, label: string): Locator {
  return page
    .getByTestId("task-panel-agents-group-heading")
    .filter({ hasText: label });
}

for (const size of WIDTHS) {
  test.describe(`at ${size.name}`, () => {
    test.use({
      viewport: { width: size.width, height: size.height },
      deviceScaleFactor: 1,
    });

    test("the filter row fits on one line, inside the column", async ({
      page,
    }) => {
      await open(page);

      const row = await boxOf(page.getByTestId("task-panel-agents-filter"));
      const picker = await boxOf(
        page.getByTestId("task-panel-agents-bot-picker"),
      );
      const working = await boxOf(
        page.getByTestId("task-panel-agents-filter").locator("label"),
      );
      const column = await boxOf(page.getByTestId("agents-tab-column"));
      // Side by side: the label starts after the picker ends, on its line.
      expect(working.x).toBeGreaterThanOrEqual(picker.x + picker.width);
      expect(
        Math.abs(
          working.y + working.height / 2 - (picker.y + picker.height / 2),
        ),
      ).toBeLessThan(4);
      expect(row.height).toBeLessThan(picker.height + 16);
      expect(row.x).toBeGreaterThanOrEqual(column.x);
      expect(row.x + row.width).toBeLessThanOrEqual(
        column.x + column.width + 0.5,
      );
      expect(working.x + working.width).toBeLessThanOrEqual(
        column.x + column.width + 0.5,
      );
      const overflows = await page
        .getByTestId("task-panel-agents-filter")
        .evaluate((node) => node.scrollWidth > node.clientWidth);
      expect(overflows).toBe(false);
      await expect(
        page.getByTestId("task-panel-agents-filter").getByText("Working"),
      ).toBeVisible();
    });

    test("the picker opens with every bot and its count, and picking a bot narrows the list to it", async ({
      page,
    }) => {
      await open(page);
      await expect(
        page.getByTestId("task-panel-agents-group-heading"),
      ).toHaveCount(3);

      await page.getByTestId("task-panel-agents-bot-picker").click();
      const options = page.getByTestId("task-panel-agents-bot-option");
      await expect(options).toHaveCount(4);
      await expect(options.nth(0)).toHaveText(
        new RegExp(`All bots\\s*·\\s*${String(TOTAL)}`),
      );
      await expect(options.nth(1)).toHaveText(/Packaging helper\s*·\s*6/);
      await expect(options.nth(2)).toHaveText(/Reading list bot\s*·\s*2/);
      await expect(options.nth(3)).toHaveText(/Repository cleanup bot.*·\s*30/);

      await options.nth(2).click();

      await expect(options).toHaveCount(0);
      await expect(
        page.getByTestId("task-panel-agents-group-heading"),
      ).toHaveCount(1);
      await expect(headingOf(page, "Reading list bot")).toBeVisible();
      await expect(page.getByTestId("task-panel-agent-row")).toHaveCount(2);
      await expect(
        page.getByTestId("task-panel-agents-bot-picker"),
      ).toContainText("Reading list bot");
    });

    test("a press on a group's heading folds its rows, and the next unfolds them", async ({
      page,
    }) => {
      await open(page);
      const heading = headingOf(page, "Packaging helper");
      await expect(heading).toHaveAttribute("aria-expanded", "true");
      await expect(page.locator('[data-chat-id^="pkg-agent-"]')).toHaveCount(6);

      await heading.click();

      await expect(heading).toHaveAttribute("aria-expanded", "false");
      await expect(page.locator('[data-chat-id^="pkg-agent-"]')).toHaveCount(0);
      // The count stays on the folded heading; the other groups are untouched.
      await expect(heading).toContainText("6");
      await expect(page.locator('[data-chat-id^="docs-agent-"]')).toHaveCount(
        2,
      );

      await heading.click();

      await expect(heading).toHaveAttribute("aria-expanded", "true");
      await expect(page.locator('[data-chat-id^="pkg-agent-"]')).toHaveCount(6);
    });

    test("an agent at depth 6 draws at the cap and its name keeps a usable width", async ({
      page,
    }) => {
      await open(page);
      const deep = holderOf(page, DEEP);
      await deep.scrollIntoViewIfNeeded();

      await expect(deep).toHaveAttribute("data-depth", "4");
      await expect(deep.getByTestId("task-panel-agent-guide")).toHaveCount(4);
      await expect(holderOf(page, DEPTH_FOUR)).toHaveAttribute(
        "data-depth",
        "4",
      );
      const deepTitle = await boxOf(titleOf(page, DEEP));
      const fourTitle = await boxOf(titleOf(page, DEPTH_FOUR));
      const threeTitle = await boxOf(titleOf(page, DEPTH_THREE));
      const column = await boxOf(page.getByTestId("agents-tab-column"));
      // The cap holds: a sixth level sits where the fourth does, one guide
      // indent in from the third.
      expect(Math.abs(deepTitle.x - fourTitle.x)).toBeLessThan(1);
      expect(deepTitle.x).toBeGreaterThan(threeTitle.x + 8);
      // And the name keeps room: at least 40% of the column, not a sliver.
      expect(deepTitle.width).toBeGreaterThanOrEqual(column.width * 0.4);
      expect(deepTitle.x + deepTitle.width).toBeLessThanOrEqual(
        column.x + column.width + 0.5,
      );
    });

    test("each drawn level has a guide line, painted", async ({ page }) => {
      await open(page);
      const nested = holderOf(page, "cleanup-agent-2");
      await nested.scrollIntoViewIfNeeded();
      const guides = nested.getByTestId("task-panel-agent-guide");

      await expect(nested).toHaveAttribute("data-depth", "2");
      await expect(guides).toHaveCount(2);
      const holder = await boxOf(nested);
      for (const index of [0, 1]) {
        const guide = await boxOf(guides.nth(index));
        expect(guide.width).toBeGreaterThan(0);
        // A guide runs the row's whole height.
        expect(guide.height).toBeGreaterThanOrEqual(holder.height - 1);
      }
      const painted = await guides.first().evaluate((node) => {
        const line = getComputedStyle(node, "::before");
        return {
          width: Number.parseFloat(line.width),
          colour: line.backgroundColor,
          height: Number.parseFloat(line.height),
        };
      });
      expect(painted.width).toBeGreaterThanOrEqual(1);
      expect(painted.height).toBeGreaterThan(0);
      expect(painted.colour).not.toBe("rgba(0, 0, 0, 0)");
      // A top-level agent draws none.
      await expect(
        holderOf(page, "cleanup-agent-0").getByTestId("task-panel-agent-guide"),
      ).toHaveCount(0);
    });

    test("a long name truncates on one line rather than wrapping or overflowing the column", async ({
      page,
    }) => {
      await open(page);
      const title = titleOf(page, DEEP);
      await title.scrollIntoViewIfNeeded();
      await expect(title).toHaveText(LONG_TITLE);

      const facts = await title.evaluate((node) => {
        const style = getComputedStyle(node);
        return {
          clipped: node.scrollWidth > node.clientWidth,
          ellipsis: style.textOverflow,
          nowrap: style.whiteSpace,
          height: node.getBoundingClientRect().height,
          lineHeight: Number.parseFloat(style.lineHeight),
        };
      });
      expect(facts.clipped).toBe(true);
      expect(facts.ellipsis).toBe("ellipsis");
      expect(facts.nowrap).toBe("nowrap");
      expect(facts.height).toBeLessThan(facts.lineHeight * 1.5);
      const row = await boxOf(holderOf(page, DEEP));
      const column = await boxOf(page.getByTestId("agents-tab-column"));
      expect(row.x + row.width).toBeLessThanOrEqual(
        column.x + column.width + 0.5,
      );
      // The long bot label truncates in its heading too, the count kept.
      const heading = headingOf(page, "Repository cleanup bot");
      await heading.scrollIntoViewIfNeeded();
      const headingBox = await boxOf(heading);
      expect(headingBox.height).toBeLessThan(40);
      await expect(heading).toContainText("30");
    });

    test("with Working on, a working agent under idle parents draws at depth 0 and idle agents go", async ({
      page,
    }) => {
      await open(page);

      await page.getByTestId("task-panel-agents-working").click();

      await expect(page.getByTestId("task-panel-agent-row")).toHaveCount(3);
      await expect(holderOf(page, "cleanup-agent-2")).toHaveAttribute(
        "data-depth",
        "0",
      );
      await expect(
        holderOf(page, "cleanup-agent-2").getByTestId("task-panel-agent-guide"),
      ).toHaveCount(0);
      await expect(holderOf(page, "pkg-agent-0")).toHaveCount(0);
      // A group with nothing working is left out; counts in the picker stay.
      await expect(
        page.getByTestId("task-panel-agents-group-heading"),
      ).toHaveCount(2);
      await page.getByTestId("task-panel-agents-bot-picker").click();
      await expect(
        page.getByTestId("task-panel-agents-bot-option").nth(0),
      ).toHaveText(new RegExp(`All bots\\s*·\\s*${String(TOTAL)}`));
    });
  });
}

test.describe("on touch", () => {
  test.use({
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 1,
    hasTouch: true,
    isMobile: true,
  });

  test("the heading, the picker trigger and the Working label are each at least 44px tall", async ({
    page,
  }) => {
    await open(page);
    expect(
      await page.evaluate(() => window.matchMedia("(pointer: coarse)").matches),
    ).toBe(true);

    const heading = await boxOf(headingOf(page, "Packaging helper"));
    const picker = await boxOf(
      page.getByTestId("task-panel-agents-bot-picker"),
    );
    const working = await boxOf(
      page.getByTestId("task-panel-agents-filter").locator("label"),
    );

    expect(heading.height).toBeGreaterThanOrEqual(44);
    expect(picker.height).toBeGreaterThanOrEqual(44);
    expect(working.height).toBeGreaterThanOrEqual(44);
    // Still one line, side by side, in the column.
    expect(working.x).toBeGreaterThanOrEqual(picker.x + picker.width);
    const column = await boxOf(page.getByTestId("agents-tab-column"));
    expect(working.x + working.width).toBeLessThanOrEqual(
      column.x + column.width + 0.5,
    );
  });

  test("a tap on the picker and on a heading works as a click does", async ({
    page,
  }) => {
    await open(page);

    await page.getByTestId("task-panel-agents-bot-picker").tap();
    await page.getByTestId("task-panel-agents-bot-option").nth(2).tap();
    await expect(page.getByTestId("task-panel-agent-row")).toHaveCount(2);

    await headingOf(page, "Reading list bot").tap();
    await expect(headingOf(page, "Reading list bot")).toHaveAttribute(
      "aria-expanded",
      "false",
    );
    await expect(page.getByTestId("task-panel-agent-row")).toHaveCount(0);
  });
});
