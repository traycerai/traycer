import { expect, test, type Locator, type Page } from "@playwright/test";

import { fixture } from "./support/fixtures.ts";
import { readNameToneColor } from "./support/read-name-tone.ts";

const STRIP = fixture("side-tab-strip");
const MARKS = `${STRIP}?edge=left&tasks=marks&names=1&unread=1`;

interface SideTabStripProbe {
  readonly activate: (epicId: string) => void;
}

async function ready(page: Page, url: string): Promise<void> {
  await page.goto(url);
  await page.waitForFunction("window.__sideTabStripProbe?.ready === true");
}

async function tokenColor(
  page: Page,
  token: "foreground" | "muted-foreground",
): Promise<string> {
  return page.evaluate((name) => {
    const probe = document.createElement("span");
    probe.className = `text-${name}`;
    document.body.append(probe);
    const color = getComputedStyle(probe).color;
    probe.remove();
    return color;
  }, token);
}

function factoryRow(page: Page, id: string): Locator {
  return page
    .locator("[data-task-list-row]")
    .filter({ has: page.getByTestId(`tab-epic-${id}`) });
}

for (const theme of ["light", "dark"] as const) {
  const themeQuery = theme === "dark" ? "&theme=dark" : "";

  test(`phone system tabs and drafts keep their row tone at rest (${theme})`, async ({
    page,
  }) => {
    await ready(
      page,
      `${STRIP}?edge=left&form=expanded&drafts=1&home=1${themeQuery}`,
    );
    await page.evaluate(() => {
      const probe = (
        window as Window & { __sideTabStripProbe?: SideTabStripProbe }
      ).__sideTabStripProbe;
      if (probe === undefined)
        throw new Error("side-tab strip probe is missing");
      probe.activate("fixture-epsilon");
    });
    await page.mouse.move(1, 1);
    const full = await tokenColor(page, "foreground");
    const readTone = await readNameToneColor(page);
    const titles = [
      page
        .getByTestId("tab-settings-settings")
        .locator(".header-tab-title-text"),
      page.getByTestId("tab-history-history").locator(".header-tab-title-text"),
      page.locator(".header-tab-title-text").filter({
        hasText: "Draft the onboarding email",
      }),
    ];
    for (const title of titles) {
      await expect(title).toBeVisible();
      await expect
        .poll(() => title.evaluate((node) => getComputedStyle(node).color))
        .toBe(full);
      expect(
        await title.evaluate((node) => getComputedStyle(node).color),
      ).not.toBe(readTone);
    }
  });

  test(`desktop draft names keep their row tone at rest (${theme})`, async ({
    page,
  }) => {
    await ready(page, `${STRIP}?edge=left&drafts=1${themeQuery}`);
    await page.mouse.move(1, 1);
    const title = page.locator(".header-tab-title-text").filter({
      hasText: "Draft the onboarding email",
    });
    await expect(title).toBeVisible();
    const full = await tokenColor(page, "foreground");
    const readTone = await readNameToneColor(page);
    await expect
      .poll(() => title.evaluate((node) => getComputedStyle(node).color))
      .toBe(full);
    expect(
      await title.evaluate((node) => getComputedStyle(node).color),
    ).not.toBe(readTone);
  });

  test(`inactive factory names keep their tone at rest (${theme})`, async ({
    page,
  }) => {
    await ready(
      page,
      `${STRIP}?edge=left&tasks=marks&names=1&viewer=1&factory=fixture-untouched${themeQuery}`,
    );
    const row = factoryRow(page, "fixture-untouched");
    const title = row.locator("[data-task-row-name-text]");
    const full = await tokenColor(page, "foreground");
    const readTone = await readNameToneColor(page);
    await expect(row.locator('svg rect[rx="6"]')).toBeVisible();
    await page.mouse.move(1, 1);
    await expect
      .poll(() => title.evaluate((node) => getComputedStyle(node).fontWeight))
      .toBe("400");
    await expect
      .poll(() => title.evaluate((node) => getComputedStyle(node).color))
      .toBe(full);
    expect(
      await title.evaluate((node) => getComputedStyle(node).color),
    ).not.toBe(readTone);
  });
}

test("an unread factory name keeps weight 700", async ({ page }) => {
  await ready(
    page,
    `${STRIP}?edge=left&tasks=marks&names=1&unread=1&viewer=1&factory=fixture-renamed`,
  );
  const row = factoryRow(page, "fixture-renamed");
  await expect(row.locator('svg rect[rx="6"]')).toBeVisible();
  const title = row.locator("[data-task-row-name-text]");
  await expect
    .poll(() => title.evaluate((node) => getComputedStyle(node).fontWeight))
    .toBe("700");
});

test.describe("touch press restores read names before release", () => {
  test.use({
    viewport: { width: 390, height: 875 },
    isMobile: true,
    hasTouch: true,
  });

  for (const view of [
    { name: "drawer", query: "drawer=1", tab: false },
    { name: "expanded tabs", query: "form=expanded", tab: true },
  ] as const) {
    test(`applies and clears the pressed tone in ${view.name}`, async ({
      page,
    }) => {
      await ready(page, `${MARKS}&${view.query}`);
      const row = view.tab
        ? page.getByTestId("tab-epic-fixture-untouched")
        : page.locator('[data-task-list-row="fixture-untouched"]');
      const title = view.tab
        ? row.locator(".header-tab-title-text")
        : row.locator("[data-task-row-name-text]");
      const full = await tokenColor(page, "foreground");
      const readTone = await readNameToneColor(page);
      if (view.tab) await expect(row).toHaveAttribute("aria-selected", "false");
      else await expect(row).not.toHaveAttribute("data-selected", "true");
      await expect
        .poll(() => title.evaluate((node) => getComputedStyle(node).color))
        .toBe(readTone);

      const nameBox = await title.boundingBox();
      if (nameBox === null) throw new Error("read task name has no layout box");
      const point = {
        x: Math.round(nameBox.x + Math.min(24, nameBox.width / 2)),
        y: Math.round(nameBox.y + nameBox.height / 2),
      };
      const touch = await page.context().newCDPSession(page);
      await touch.send("Input.dispatchTouchEvent", {
        type: "touchStart",
        touchPoints: [
          {
            id: 1,
            ...point,
          },
        ],
      });
      await expect(row).toHaveAttribute("data-touch-pressed", "true");
      await expect
        .poll(() => title.evaluate((node) => getComputedStyle(node).color))
        .toBe(full);

      await touch.send("Input.dispatchTouchEvent", {
        type: "touchCancel",
        touchPoints: [],
      });
      await expect(row).not.toHaveAttribute("data-touch-pressed");
      await expect
        .poll(() => title.evaluate((node) => getComputedStyle(node).color))
        .toBe(readTone);
      await touch.detach();
    });
  }
});
