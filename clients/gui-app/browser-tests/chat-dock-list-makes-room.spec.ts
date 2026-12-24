import { expect, test, type Page } from "@playwright/test";

import { centreOf, fixture } from "./support/fixtures.ts";

const SCROLLER = '[data-testid="chat-messages-scroll"]';
const COMPOSER = "[data-composer-shell]";
const CHIP = '[data-testid="chat-dock-chip-background"]';
/** The open list with its resize handle: all that the dock grows by. */
const LIST = '[data-testid="chat-dock-attached-panel-slot"]';
const SLOT = '[data-testid="chat-dock-attached-panel-slot"]';
const LOWER_SURFACES = "[data-chat-lower-surfaces-overlay]";
const DOCK = '[data-testid="chat-lower-dock"]';

test.use({ deviceScaleFactor: 1, colorScheme: "light" });

interface DockMeasurements {
  readonly slotPresent: boolean;
  readonly slotHeight: number;
  readonly measuredChildHeight: number;
  readonly lowerSurfacesHeight: number;
  readonly transcriptInset: number;
}

interface Anchor {
  readonly id: string;
  readonly top: number;
  readonly bottom: number;
  readonly scrollTop: number;
  readonly scrollerTop: number;
  readonly dockTop: number;
}

async function openFixture(
  page: Page,
  options: {
    readonly courier: boolean;
    readonly width: number;
    readonly height: number;
  },
): Promise<void> {
  await page.setViewportSize({ width: options.width, height: options.height });
  const query = new URLSearchParams({ "dock-list": "1" });
  if (options.courier) query.set("courier", "1");
  await page.goto(`${fixture("chat-send-follow")}?${query.toString()}`);
  await page.waitForFunction(() => window.__followDriver?.ready === true);
  await page.evaluate(() => window.__followDriver?.open("idle"));
  await expect(page.locator(SCROLLER)).toBeVisible();
  await expect(page.locator(COMPOSER)).toBeVisible();
  await expect(page.locator(CHIP)).toBeVisible();
  await page.evaluate(async () => {
    await document.fonts.ready;
  });
  await page.evaluate((selector) => {
    const scroller = document.querySelector<HTMLElement>(selector);
    if (scroller !== null) scroller.scrollTop = scroller.scrollHeight;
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
}

async function clickChip(page: Page): Promise<void> {
  const point = await centreOf(page.locator(CHIP));
  await page.mouse.click(point.x, point.y);
}

async function readDockMeasurements(page: Page): Promise<DockMeasurements> {
  return page.evaluate(
    ([scrollerSelector, slotSelector, lowerSelector]) => {
      const scroller = document.querySelector<HTMLElement>(scrollerSelector);
      const slot = document.querySelector<HTMLElement>(slotSelector);
      const measuredChild = slot?.firstElementChild;
      const lowerSurfaces = document.querySelector<HTMLElement>(lowerSelector);
      return {
        slotPresent: slot !== null,
        slotHeight: slot?.getBoundingClientRect().height ?? 0,
        measuredChildHeight: measuredChild?.getBoundingClientRect().height ?? 0,
        lowerSurfacesHeight: lowerSurfaces?.getBoundingClientRect().height ?? 0,
        transcriptInset:
          scroller === null
            ? Number.NaN
            : Number.parseFloat(
                getComputedStyle(scroller).getPropertyValue(
                  "--transcript-end-inset",
                ),
              ),
      };
    },
    [SCROLLER, SLOT, LOWER_SURFACES] as const,
  );
}

async function waitForDockPanelOpen(page: Page): Promise<void> {
  await expect(page.locator(SLOT)).toBeVisible();
  await expect
    .poll(async () => {
      const geometry = await readDockMeasurements(page);
      return (
        geometry.slotPresent &&
        geometry.measuredChildHeight > 0 &&
        Math.abs(geometry.slotHeight - geometry.measuredChildHeight) <= 1 &&
        Math.abs(geometry.transcriptInset - geometry.lowerSurfacesHeight) <= 1
      );
    })
    .toBe(true);
}

async function waitForDockPanelClosed(page: Page): Promise<void> {
  await expect
    .poll(async () => {
      const geometry = await readDockMeasurements(page);
      return (
        !geometry.slotPresent &&
        Math.abs(geometry.transcriptInset - geometry.lowerSurfacesHeight) <= 1
      );
    })
    .toBe(true);
}

async function openDockAndSettle(page: Page): Promise<void> {
  await clickChip(page);
  await waitForDockPanelOpen(page);
}

async function closeDockAndSettle(page: Page): Promise<void> {
  await clickChip(page);
  await waitForDockPanelClosed(page);
}

async function assertLastMessageVisibleAtDock(
  page: Page,
  messageId: string | null,
): Promise<void> {
  await expect
    .poll(async () =>
      page.evaluate(
        ([messageId, scrollerSelector, dockSelector]) => {
          const scroller =
            document.querySelector<HTMLElement>(scrollerSelector);
          const dock = document.querySelector<HTMLElement>(dockSelector);
          const findLastRow = (): HTMLElement | null => {
            if (messageId !== null) {
              return (
                scroller?.querySelector<HTMLElement>(
                  `[data-message-id="${messageId}"][data-row-key]`,
                ) ?? null
              );
            }
            let lastRow: HTMLElement | null = null;
            for (const candidate of scroller?.querySelectorAll<HTMLElement>(
              "[data-row-key][data-message-id]",
            ) ?? []) {
              if (
                lastRow === null ||
                candidate.getBoundingClientRect().bottom >
                  lastRow.getBoundingClientRect().bottom
              ) {
                lastRow = candidate;
              }
            }
            return lastRow;
          };
          const row = findLastRow();
          const reading = window.__followDriver?.probe();
          return (
            row !== null &&
            scroller !== null &&
            dock !== null &&
            reading?.mode === "following-end" &&
            reading.distance <= 1 &&
            row.getBoundingClientRect().top >=
              scroller.getBoundingClientRect().top - 1 &&
            row.getBoundingClientRect().bottom <=
              dock.getBoundingClientRect().top + 1
          );
        },
        [messageId, SCROLLER, DOCK] as const,
      ),
    )
    .toBe(true);
}

async function readAnchor(page: Page, messageId: string): Promise<Anchor> {
  return page.evaluate(
    ([scrollerSelector, dockSelector, id]) => {
      const scroller = document.querySelector<HTMLElement>(scrollerSelector);
      const dock = document.querySelector<HTMLElement>(dockSelector);
      const row = scroller?.querySelector<HTMLElement>(
        `[data-message-id="${id}"][data-row-key]`,
      );
      if (
        scroller === null ||
        dock === null ||
        row === null ||
        row === undefined
      ) {
        throw new Error("transcript anchor is missing");
      }
      const rowBox = row.getBoundingClientRect();
      return {
        id,
        top: rowBox.top,
        bottom: rowBox.bottom,
        scrollTop: scroller.scrollTop,
        scrollerTop: scroller.getBoundingClientRect().top,
        dockTop: dock.getBoundingClientRect().top,
      };
    },
    [SCROLLER, DOCK, messageId] as const,
  );
}

async function findFullyVisibleAnchor(
  page: Page,
  listHeightToSubtract: number,
): Promise<Anchor> {
  return page.evaluate(
    ([scrollerSelector, dockSelector, listHeight]) => {
      const scroller = document.querySelector<HTMLElement>(scrollerSelector);
      const dock = document.querySelector<HTMLElement>(dockSelector);
      if (scroller === null || dock === null) {
        throw new Error("transcript or dock is missing");
      }
      const scrollerTop = scroller.getBoundingClientRect().top;
      const dockTop = dock.getBoundingClientRect().top;
      const lastVisibleRow = [
        ...scroller.querySelectorAll<HTMLElement>(
          "[data-row-key][data-message-id]",
        ),
      ].reduce<HTMLElement | null>((last, candidate) => {
        const box = candidate.getBoundingClientRect();
        return box.top >= scrollerTop &&
          box.bottom <= dockTop - listHeight &&
          (last === null || box.bottom > last.getBoundingClientRect().bottom)
          ? candidate
          : last;
      }, null);
      if (lastVisibleRow === null) {
        throw new Error("no fully visible transcript anchor above the dock");
      }
      const rowBox = lastVisibleRow.getBoundingClientRect();
      return {
        id: lastVisibleRow.dataset.messageId ?? "",
        top: rowBox.top,
        bottom: rowBox.bottom,
        scrollTop: scroller.scrollTop,
        scrollerTop,
        dockTop,
      };
    },
    [SCROLLER, DOCK, listHeightToSubtract] as const,
  );
}

async function waitForFullyVisibleAnchor(
  page: Page,
  listHeightToSubtract: number,
): Promise<Anchor> {
  await expect
    .poll(async () =>
      page.evaluate(
        ([scrollerSelector, dockSelector, listHeight]) => {
          const scroller =
            document.querySelector<HTMLElement>(scrollerSelector);
          const dock = document.querySelector<HTMLElement>(dockSelector);
          if (scroller === null || dock === null) return false;
          const scrollerTop = scroller.getBoundingClientRect().top;
          const dockTop = dock.getBoundingClientRect().top;
          const available = [
            ...scroller.querySelectorAll<HTMLElement>(
              "[data-row-key][data-message-id]",
            ),
          ].some((row) => {
            const box = row.getBoundingClientRect();
            return box.top >= scrollerTop && box.bottom <= dockTop - listHeight;
          });
          return available;
        },
        [SCROLLER, DOCK, listHeightToSubtract] as const,
      ),
    )
    .toBe(true);
  return findFullyVisibleAnchor(page, listHeightToSubtract);
}

async function scrollReaderUp(page: Page, listHeight: number): Promise<void> {
  const point = await page.evaluate(
    ([scrollerSelector, dockSelector]) => {
      const scroller = document.querySelector<HTMLElement>(scrollerSelector);
      const dock = document.querySelector<HTMLElement>(dockSelector);
      if (scroller === null || dock === null) {
        throw new Error("transcript or dock is missing");
      }
      const scrollerBox = scroller.getBoundingClientRect();
      const visibleBottom = Math.min(
        scrollerBox.bottom,
        dock.getBoundingClientRect().top,
      );
      return {
        x: scrollerBox.left + scrollerBox.width / 2,
        y: scrollerBox.top + (visibleBottom - scrollerBox.top) / 2,
      };
    },
    [SCROLLER, DOCK] as const,
  );
  await page.mouse.move(point.x, point.y);
  for (let attempt = 0; attempt < 3; attempt += 1) {
    await page.mouse.wheel(0, -Math.ceil(listHeight * 1.5));
    const detached = await page
      .waitForFunction(
        () => window.__followDriver?.probe().mode !== "following-end",
        undefined,
        { timeout: 1000 },
      )
      .then(() => true)
      .catch(() => false);
    if (detached) return;
  }
  throw new Error("reader did not detach after wheel scrolling");
}

async function scrollTranscriptToEnd(page: Page): Promise<void> {
  await page.evaluate((selector) => {
    const scroller = document.querySelector<HTMLElement>(selector);
    if (scroller !== null) scroller.scrollTop = scroller.scrollHeight;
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
}

for (const mode of [
  { name: "Focused bot skin", courier: true },
  { name: "Detailed view", courier: false },
] as const) {
  test(`${mode.name}: opening Background makes room and follows a new host message`, async ({
    page,
  }) => {
    await openFixture(page, { ...mode, width: 1000, height: 700 });
    await openDockAndSettle(page);
    await assertLastMessageVisibleAtDock(page, null);

    const messageId = await page.evaluate(() => {
      const driver = window.__followDriver;
      if (driver === undefined) throw new Error("chat fixture is not ready");
      return driver.host.incomingAgentMessage("A concise incoming update.");
    });
    await expect(
      page.locator(
        `${SCROLLER} [data-message-id="${messageId}"][data-row-key]`,
      ),
    ).toBeVisible();
    await assertLastMessageVisibleAtDock(page, messageId);

    await closeDockAndSettle(page);
    await assertLastMessageVisibleAtDock(page, messageId);
  });
}

test("Phone: opening Background keeps the latest message visible above the dock", async ({
  page,
}) => {
  await openFixture(page, { courier: false, width: 390, height: 844 });
  await openDockAndSettle(page);
  await assertLastMessageVisibleAtDock(page, null);
});

for (const mode of [
  { name: "Focused bot skin", courier: true },
  { name: "Detailed view", courier: false },
] as const) {
  test(`${mode.name}: opening and closing Background leaves an older reading position still`, async ({
    page,
  }) => {
    await openFixture(page, { ...mode, width: 1000, height: 700 });
    await openDockAndSettle(page);
    const listHeight = await page
      .locator(LIST)
      .evaluate((element) => element.getBoundingClientRect().height);
    await closeDockAndSettle(page);
    await scrollReaderUp(page, listHeight);
    const beforeOpen = await waitForFullyVisibleAnchor(page, listHeight);

    await openDockAndSettle(page);
    const afterOpen = await readAnchor(page, beforeOpen.id);
    expect(Math.abs(afterOpen.top - beforeOpen.top)).toBeLessThanOrEqual(1);
    expect(
      Math.abs(afterOpen.scrollTop - beforeOpen.scrollTop),
    ).toBeLessThanOrEqual(1);
    expect(afterOpen.top).toBeGreaterThanOrEqual(afterOpen.scrollerTop - 1);
    expect(afterOpen.bottom).toBeLessThanOrEqual(afterOpen.dockTop + 1);

    await scrollTranscriptToEnd(page);
    await assertLastMessageVisibleAtDock(page, null);
    await scrollReaderUp(page, listHeight);
    const beforeClose = await waitForFullyVisibleAnchor(page, 0);
    await closeDockAndSettle(page);
    const afterClose = await readAnchor(page, beforeClose.id);
    expect(Math.abs(afterClose.top - beforeClose.top)).toBeLessThanOrEqual(1);
    expect(
      Math.abs(afterClose.scrollTop - beforeClose.scrollTop),
    ).toBeLessThanOrEqual(1);
  });
}
