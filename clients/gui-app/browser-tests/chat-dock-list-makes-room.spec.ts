import { expect, test, type Page } from "@playwright/test";

import { centreOf, fixture, nextFrames } from "./support/fixtures.ts";

const SCROLLER = '[data-testid="chat-messages-scroll"]';
const COMPOSER = "[data-composer-shell]";
const CHIP = '[data-testid="chat-dock-chip-background"]';
const LIST = '[data-testid="chat-dock-attached-panel"]';
test.use({ deviceScaleFactor: 1, colorScheme: "light" });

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
  await nextFrames(page, 4);
}

async function clickChip(page: Page): Promise<void> {
  const point = await centreOf(page.locator(CHIP));
  await page.mouse.click(point.x, point.y);
}

async function assertLastMessageAboveList(
  page: Page,
  messageId: string | null,
): Promise<void> {
  await expect(page.locator(LIST)).toBeVisible();
  await expect
    .poll(async () =>
      page.evaluate(
        ([messageId, listSelector]) => {
          const scroller = document.querySelector<HTMLElement>(
            '[data-testid="chat-messages-scroll"]',
          );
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
          const readListTop = (list: HTMLElement | null): number => {
            if (list === null) return Number.POSITIVE_INFINITY;
            const switcher = document.querySelector<HTMLElement>(
              '[data-testid="chat-dock-switcher"]',
            );
            if (switcher === null || switcher.getClientRects().length === 0) {
              return list.getBoundingClientRect().top;
            }
            return Math.min(
              list.getBoundingClientRect().top,
              switcher.getBoundingClientRect().top,
            );
          };
          const row = findLastRow();
          const list = document.querySelector<HTMLElement>(listSelector);
          const reading = window.__followDriver?.probe();
          const listTop = readListTop(list);
          return (
            row !== null &&
            list !== null &&
            reading?.mode === "following-end" &&
            reading.distance <= 1 &&
            row.getBoundingClientRect().bottom <= listTop + 1
          );
        },
        [messageId, LIST] as const,
      ),
    )
    .toBe(true);
}

async function openDockAndSettle(page: Page): Promise<void> {
  await clickChip(page);
  await expect(page.locator(LIST)).toBeVisible();
  await expect
    .poll(async () =>
      page.evaluate(() => {
        const panel = document.querySelector<HTMLElement>(
          '[data-testid="chat-dock-attached-panel"]',
        );
        return panel?.getBoundingClientRect().height ?? 0;
      }),
    )
    .toBeGreaterThan(0);
  await nextFrames(page, 4);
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
    await assertLastMessageAboveList(page, null);

    const messageId = await page.evaluate(() => {
      const driver = window.__followDriver;
      if (driver === undefined) throw new Error("chat fixture is not ready");
      return driver.send("A new host message arrives", { image: false });
    });
    await page.evaluate(
      (id) => window.__followDriver?.host.acceptNow(id),
      messageId,
    );
    await expect(
      page.locator(`${SCROLLER} [data-message-id="${messageId}"]`),
    ).toBeVisible();
    await assertLastMessageAboveList(page, messageId);

    await clickChip(page);
    await expect(page.locator(LIST)).toHaveCount(0);
    await expect
      .poll(async () =>
        page.evaluate(
          ([rowSelector, composerSelector]) => {
            const row = document.querySelector<HTMLElement>(rowSelector);
            const composer =
              document.querySelector<HTMLElement>(composerSelector);
            const reading = window.__followDriver?.probe();
            return (
              row !== null &&
              composer !== null &&
              reading?.mode === "following-end" &&
              reading.distance <= 1 &&
              row.getBoundingClientRect().bottom <=
                composer.getBoundingClientRect().top + 1
            );
          },
          [`[data-message-id="${messageId}"]`, COMPOSER] as const,
        ),
      )
      .toBe(true);
  });
}

test("Phone: opening Background keeps the latest message visible above the list", async ({
  page,
}) => {
  await openFixture(page, { courier: false, width: 390, height: 844 });
  await openDockAndSettle(page);
  await assertLastMessageAboveList(page, null);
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
    await clickChip(page);
    await expect(page.locator(LIST)).toHaveCount(0);
    await page.evaluate(
      ([selector, height]) => {
        const scroller = document.querySelector<HTMLElement>(selector);
        if (scroller !== null)
          scroller.scrollTop = Math.max(0, scroller.scrollTop - height * 1.5);
      },
      [SCROLLER, listHeight] as const,
    );
    await expect
      .poll(async () =>
        page.evaluate(
          () => window.__followDriver?.probe().mode !== "following-end",
        ),
      )
      .toBe(true);

    const before = await page.evaluate((selector) => {
      const scroller = document.querySelector<HTMLElement>(selector);
      if (scroller === null) throw new Error("transcript scroller is missing");
      const box = scroller.getBoundingClientRect();
      const row = [
        ...scroller.querySelectorAll<HTMLElement>(
          "[data-row-key][data-message-id]",
        ),
      ]
        .filter((candidate) => {
          const rect = candidate.getBoundingClientRect();
          return rect.bottom > box.top && rect.top < box.bottom;
        })
        .reduce<HTMLElement | undefined>(
          (last, candidate) =>
            last === undefined ||
            candidate.getBoundingClientRect().bottom >
              last.getBoundingClientRect().bottom
              ? candidate
              : last,
          undefined,
        );
      if (row === undefined) throw new Error("no visible message row");
      return {
        id: row.dataset.messageId,
        top: row.getBoundingClientRect().top,
        scrollTop: scroller.scrollTop,
      };
    }, SCROLLER);
    await openDockAndSettle(page);
    const whileOpen = await page.evaluate(
      ([selector, id]) => {
        const scroller = document.querySelector<HTMLElement>(selector);
        const row = scroller?.querySelector<HTMLElement>(
          `[data-message-id="${id}"]`,
        );
        if (scroller === null || row === null || row === undefined)
          throw new Error("reading row is missing");
        return {
          top: row.getBoundingClientRect().top,
          scrollTop: scroller.scrollTop,
        };
      },
      [SCROLLER, before.id] as const,
    );
    expect(Math.abs(whileOpen.top - before.top)).toBeLessThanOrEqual(1);
    expect(
      Math.abs(whileOpen.scrollTop - before.scrollTop),
    ).toBeLessThanOrEqual(1);

    await page.evaluate((selector) => {
      const scroller = document.querySelector<HTMLElement>(selector);
      if (scroller !== null) scroller.scrollTop = scroller.scrollHeight;
    }, SCROLLER);
    await nextFrames(page, 4);
    await assertLastMessageAboveList(page, null);
    await page.evaluate(
      ([selector, height]) => {
        const scroller = document.querySelector<HTMLElement>(selector);
        if (scroller !== null)
          scroller.scrollTop = Math.max(0, scroller.scrollTop - height * 1.5);
      },
      [SCROLLER, listHeight] as const,
    );
    await expect
      .poll(async () =>
        page.evaluate(
          () => window.__followDriver?.probe().mode !== "following-end",
        ),
      )
      .toBe(true);
    const beforeClose = await page.evaluate(
      ([selector, id]) => {
        const scroller = document.querySelector<HTMLElement>(selector);
        const row = scroller?.querySelector<HTMLElement>(
          `[data-message-id="${id}"]`,
        );
        if (scroller === null || row === null || row === undefined)
          throw new Error("reading row is missing");
        return {
          top: row.getBoundingClientRect().top,
          scrollTop: scroller.scrollTop,
        };
      },
      [SCROLLER, before.id] as const,
    );
    await clickChip(page);
    await expect(page.locator(LIST)).toHaveCount(0);
    const afterClose = await page.evaluate(
      ([selector, id]) => {
        const scroller = document.querySelector<HTMLElement>(selector);
        const row = scroller?.querySelector<HTMLElement>(
          `[data-message-id="${id}"]`,
        );
        if (scroller === null || row === null || row === undefined)
          throw new Error("reading row is missing");
        return {
          top: row.getBoundingClientRect().top,
          scrollTop: scroller.scrollTop,
        };
      },
      [SCROLLER, before.id] as const,
    );
    expect(Math.abs(afterClose.top - beforeClose.top)).toBeLessThanOrEqual(1);
    expect(
      Math.abs(afterClose.scrollTop - beforeClose.scrollTop),
    ).toBeLessThanOrEqual(1);
  });
}
