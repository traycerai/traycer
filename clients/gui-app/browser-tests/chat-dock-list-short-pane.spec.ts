import { expect, test, type Page } from "@playwright/test";

import { fixture } from "./support/fixtures.ts";

test.use({ viewport: { width: 1000, height: 960 }, deviceScaleFactor: 1 });

const PANE = "[data-chat-pane]";
const CHIP_ROW = '[data-testid="chat-dock-chip-row"]';
const DOCK = '[data-testid="chat-lower-dock"]';
const ATTACHED_SLOT = '[data-testid="chat-dock-attached-panel-slot"]';

async function openShortPane(page: Page): Promise<void> {
  const query = new URLSearchParams({
    working: "agents",
    agents: "11",
    queue: "1",
    chips: "many",
    view: "bots",
    chat: "bot",
    paneHeight: "480",
  });
  await page.goto(`${fixture("chat-lower-dock-row")}?${query.toString()}`);
  await page.waitForFunction(() => window.__lowerDock?.ready === true);
  await expect(page.locator(PANE)).toBeVisible();
  await expect(page.locator(CHIP_ROW)).toBeVisible();
}

async function attachedPanelSettled(page: Page): Promise<void> {
  await expect(page.locator(ATTACHED_SLOT)).toBeVisible();
  await expect
    .poll(async () =>
      page.evaluate((slotSelector) => {
        const slot = document.querySelector<HTMLElement>(slotSelector);
        const measuredChild = slot?.firstElementChild ?? null;
        return (
          slot !== null &&
          measuredChild !== null &&
          Math.abs(
            slot.getBoundingClientRect().height -
              measuredChild.getBoundingClientRect().height,
          ) <= 1
        );
      }, ATTACHED_SLOT),
    )
    .toBe(true);
}

async function readShortPaneGeometry(
  page: Page,
  listSelector: string,
): Promise<{
  readonly paneTop: number;
  readonly chipRowTop: number;
  readonly dockTop: number;
  readonly transcriptLineVisible: boolean;
  readonly listTop: number;
  readonly listHeight: number;
  readonly scrollHeight: number;
  readonly clientHeight: number;
}> {
  return page.evaluate(
    ([paneSelector, chipSelector, dockSelector, list]) => {
      const pane = document.querySelector<HTMLElement>(paneSelector);
      const chipRow = document.querySelector<HTMLElement>(chipSelector);
      const dock = document.querySelector<HTMLElement>(dockSelector);
      const listNode = document.querySelector<HTMLElement>(list);
      if (
        pane === null ||
        chipRow === null ||
        dock === null ||
        listNode === null
      ) {
        throw new Error("short-pane chat surfaces are missing");
      }
      const paneBox = pane.getBoundingClientRect();
      const dockTop = dock.getBoundingClientRect().top;
      const transcriptLineVisible = [
        ...document.querySelectorAll<HTMLElement>("[data-transcript-line]"),
      ].some((line) => {
        const lineBox = line.getBoundingClientRect();
        return lineBox.top >= paneBox.top && lineBox.top < dockTop;
      });
      return {
        paneTop: paneBox.top,
        chipRowTop: chipRow.getBoundingClientRect().top,
        dockTop,
        transcriptLineVisible,
        listTop: listNode.getBoundingClientRect().top,
        listHeight: listNode.getBoundingClientRect().height,
        scrollHeight: listNode.scrollHeight,
        clientHeight: listNode.clientHeight,
      };
    },
    [PANE, CHIP_ROW, DOCK, listSelector] as const,
  );
}

async function openAttachedList(
  page: Page,
  chipSelector: string,
): Promise<void> {
  await page.locator(chipSelector).click();
  await attachedPanelSettled(page);
}

async function expectPaneHasRoom(
  page: Page,
  listSelector: string,
  requireScrollable: boolean,
): Promise<void> {
  let previousGeometry: string | null = null;
  let settled = false;
  await expect
    .poll(async () => {
      const geometry = await readShortPaneGeometry(page, listSelector);
      const currentGeometry = JSON.stringify([
        geometry.chipRowTop,
        geometry.dockTop,
        geometry.listTop,
        geometry.listHeight,
        geometry.scrollHeight,
        geometry.clientHeight,
      ]);
      settled = currentGeometry === previousGeometry;
      previousGeometry = currentGeometry;
      return settled;
    })
    .toBe(true);

  const geometry = await readShortPaneGeometry(page, listSelector);
  expect(
    geometry.chipRowTop,
    `chip row top ${geometry.chipRowTop}px; pane top ${geometry.paneTop}px`,
  ).toBeGreaterThanOrEqual(geometry.paneTop);
  expect(geometry.transcriptLineVisible).toBe(true);

  if (requireScrollable) {
    await expect
      .poll(async () => {
        const geometry = await readShortPaneGeometry(page, listSelector);
        return geometry.scrollHeight > geometry.clientHeight;
      })
      .toBe(true);
  }
}

test("Workers stays in the short pane and scrolls inside its list", async ({
  page,
}) => {
  await openShortPane(page);
  await page.locator('[data-testid="courier-workers-chip"]').click();
  await expect(page.locator('[data-worker-list="working"]')).toBeVisible();
  await expectPaneHasRoom(page, '[data-worker-list="working"]', true);
});

test("the last worker and its Stop are reachable below Stop all in a short pane", async ({
  page,
}) => {
  const query = new URLSearchParams({
    chat: "bot",
    view: "detailed",
    preset: "compact",
    working: "agents",
    agents: "3",
    chips: "none",
    pane: "340",
    paneHeight: "270",
    root: "20",
  });
  await page.goto(`${fixture("chat-lower-dock-row")}?${query.toString()}`);
  await page.waitForFunction(() => window.__lowerDock?.ready === true);
  await page.getByTestId("courier-workers-chip").click();
  const list = page.locator('[data-worker-list="working"]');
  const last = list.getByTestId("courier-worker-row").last();
  await list.evaluate((element) => {
    element.scrollTop = element.scrollHeight;
  });

  // A clipped row still has a box, and the sticky header can cover it.
  // Check the original scroll position before Playwright can scroll for us.
  for (const name of ["Filler agent 3", "Stop"]) {
    const button = last.getByRole("button", { name, exact: true });
    await expect(button).toBeInViewport({ ratio: 1 });
    const hit = await button.evaluate((element) => {
      const { x, y, width, height } = element.getBoundingClientRect();
      return element.contains(
        document.elementFromPoint(x + width / 2, y + height / 2),
      );
    });
    expect(hit, name).toBe(true);
    await button.hover();
    await expect
      .poll(() =>
        button.evaluate((element) =>
          element.checkVisibility({ opacityProperty: true }),
        ),
      )
      .toBe(true);
  }
});

test("a question arriving below Workers keeps the Compact chip in reach", async ({
  page,
}) => {
  const query = new URLSearchParams({
    chat: "agent",
    view: "detailed",
    preset: "compact",
    working: "agents",
    agents: "1",
    chips: "none",
    pane: "340",
    paneHeight: "573",
    root: "20",
  });
  await page.goto(`${fixture("chat-lower-dock-row")}?${query.toString()}`);
  await page.waitForFunction(() => window.__lowerDock?.ready === true);
  const chipSelector = '[data-testid="chat-dock-chip-activeAgents"]';
  await openAttachedList(page, chipSelector);

  await page.evaluate(() => window.__lowerDock?.set({ question: true }));
  await expect(
    page.getByText("Which of these should the bot work on first?"),
  ).toBeVisible();
  const chip = page.locator(chipSelector);
  await expect
    .poll(() =>
      chip.evaluate((button, paneSelector) => {
        const pane = button.closest(paneSelector)?.getBoundingClientRect();
        const rect = button.getBoundingClientRect();
        return (
          pane !== undefined &&
          rect.top >= pane.top &&
          rect.bottom <= pane.bottom
        );
      }, PANE),
    )
    .toBe(true);

  await chip.click();
  await expect(page.getByTestId("active-agents-list")).toHaveCount(0);
});

test("Files changed stays in the short pane with the attached list open", async ({
  page,
}) => {
  await openShortPane(page);
  await openAttachedList(page, '[data-testid="chat-dock-chip-filesChanged"]');
  await expect(
    page.locator('[data-testid="accumulated-changes-list"]'),
  ).toBeVisible();
  await expectPaneHasRoom(
    page,
    '[data-testid="accumulated-changes-list"]',
    false,
  );
});

test("Background stays in the short pane with the attached list open", async ({
  page,
}) => {
  await openShortPane(page);
  await openAttachedList(page, '[data-testid="chat-dock-chip-background"]');
  await expect(
    page.locator('[data-testid="background-items-list"]'),
  ).toBeVisible();
  await expectPaneHasRoom(page, '[data-testid="background-items-list"]', false);
});
