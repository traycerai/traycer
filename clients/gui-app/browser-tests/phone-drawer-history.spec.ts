import { expect, test, type Locator, type Page } from "@playwright/test";

import { fixture, nextFrames } from "./support/fixtures.ts";
import { PHONES, tabsState } from "./support/mobile-drawer.ts";

// The phone's pre-bots drawer (`MobileNavDrawer`) for a long-used phone
// (175 open tabs in the window, 3 pinned + 9 recent + older in History, 20
// rows on History's first page). It lists History's first page rather than
// every open tab.

const PHONE = PHONES[0];

async function openNavDrawer(
  page: Page,
  theme: "dark" | "light",
): Promise<{ readonly drawer: Locator; readonly rows: Locator }> {
  await page.goto(`${fixture("phone-drawer")}?history=1&theme=${theme}`);
  await page.waitForFunction("window.__phoneDrawerProbe?.ready === true");
  const drawer = page.getByTestId("mobile-nav-drawer");
  await expect(drawer).toBeVisible();
  const rows = drawer.getByTestId("mobile-nav-task-row");
  await expect(rows).toHaveCount(20);
  await nextFrames(page, 2);
  return { drawer, rows };
}

test.use({
  viewport: { width: PHONE.width, height: PHONE.height },
  deviceScaleFactor: 1,
});

test("lists History's first page only (3 pinned, Recent 1..9, Older 1..8) with no open-tab rows", async ({
  page,
}, testInfo) => {
  const { drawer, rows } = await openNavDrawer(page, "dark");

  await testInfo.attach("phone-drawer-history-dark", {
    body: await page.screenshot({ fullPage: true }),
    contentType: "image/png",
  });

  // Seed opens all 175 History tasks plus one draft as window tabs.
  expect((await tabsState(page)).count).toBe(176);
  await expect(drawer.locator('[role="tab"]')).toHaveCount(0);
  await expect(drawer.getByTestId("mobile-nav-task-pin")).toHaveCount(3);
  for (let index = 0; index < 3; index += 1) {
    const row = rows.nth(index);
    await expect(row).toContainText("Pinned · ");
    await expect(row.getByTestId("mobile-nav-task-pin")).toBeVisible();
  }
  // Third pin is two weeks old, older than every Recent N, yet stays above them.
  await expect(rows.nth(2)).toContainText("Pinned · Onboarding copy");
  for (let recent = 1; recent <= 9; recent += 1) {
    await expect(rows.nth(2 + recent)).toContainText(
      `Recent ${String(recent)} · `,
    );
  }
  for (let older = 1; older <= 8; older += 1) {
    await expect(rows.nth(11 + older)).toContainText(
      `Older ${String(older)} · `,
    );
  }
});

test.describe("the installed phone drawer at 320px", () => {
  test.use({ viewport: { width: 320, height: 768 }, hasTouch: true });

  async function openLocalPings(page: Page, width: number): Promise<Locator> {
    await page.setViewportSize({ width, height: 768 });
    await page.goto(`${fixture("phone-drawer")}?app=1&history=1&pings=1`);
    await page.waitForFunction("window.__phoneDrawerProbe?.ready === true");
    const row = page
      .getByTestId("mobile-nav-drawer")
      .getByTestId("mobile-nav-task-row")
      .filter({ hasText: "Recent 4 · Launch notes" });
    await expect(row).toBeVisible();
    return row;
  }

  async function assertPingsAndTitle(row: Locator): Promise<void> {
    const title = row.locator(":scope > span").nth(1);
    const titleWidth = await title.evaluate(
      (node) => node.getBoundingClientRect().width,
    );
    expect(titleWidth).toBeGreaterThanOrEqual(60);

    const needs = row.getByTestId("mobile-nav-task-needs-you-ping");
    const failed = row.getByTestId("mobile-nav-task-failed-ping");
    await expect(needs.locator("[aria-hidden]").first()).toHaveText("2");
    await expect(needs.locator(".sr-only")).toHaveText("2 need you");
    await expect(failed.locator("[aria-hidden]")).toHaveText("1");
    await expect(failed.locator(".sr-only")).toHaveText("Failed");
  }

  test("distinguishes the request and failure counts in forced colors", async ({
    page,
  }) => {
    await page.emulateMedia({ forcedColors: "active" });
    const row = await openLocalPings(page, 320);
    await assertPingsAndTitle(row);
    const needs = row
      .getByTestId("mobile-nav-task-needs-you-ping")
      .locator("[aria-hidden]")
      .first();
    const failed = row
      .getByTestId("mobile-nav-task-failed-ping")
      .locator("[aria-hidden]");
    const drawn = (count: Locator) =>
      count.evaluate((element) => {
        const { borderRadius, backgroundColor } = getComputedStyle(element);
        return { borderRadius, backgroundColor };
      });
    const [request, failure] = [await drawn(needs), await drawn(failed)];
    expect(failure.borderRadius).not.toBe(request.borderRadius);
    expect(failure.backgroundColor).not.toBe(request.backgroundColor);
  });

  async function itemVisibility(
    item: Locator,
  ): Promise<"whole" | "outside" | "partial"> {
    return item.evaluate((node) => {
      const parent = node.parentElement;
      if (parent === null) throw new Error("drawer detail has no group");
      const box = node.getBoundingClientRect();
      const clip = parent.getBoundingClientRect();
      if (
        box.left >= clip.left - 0.5 &&
        box.right <= clip.right + 0.5 &&
        box.top >= clip.top - 0.5 &&
        box.bottom <= clip.bottom + 0.5
      ) {
        return "whole";
      }
      if (
        box.right <= clip.left + 0.5 ||
        box.left >= clip.right - 0.5 ||
        box.bottom <= clip.top + 0.5 ||
        box.top >= clip.bottom - 0.5
      ) {
        return "outside";
      }
      return "partial";
    });
  }

  test("keeps the local task title and both count pings inside one row", async ({
    page,
  }) => {
    const row = await openLocalPings(page, 320);
    await assertPingsAndTitle(row);
    const meta = row
      .getByTestId("mobile-nav-task-provenance-label-local-only")
      .locator("xpath=..");
    const provenance = meta.getByTestId(
      "mobile-nav-task-provenance-label-local-only",
    );
    const time = meta.locator(":scope > span").last();
    const timeVisibility = await itemVisibility(time);
    const provenanceVisibility = await itemVisibility(provenance);
    // No room beside the title's floor and the pills: both drop out whole.
    expect(timeVisibility).toBe("outside");
    expect(provenanceVisibility).toBe("outside");
    await expect(time).not.toContainText("…");
    await expect(provenance).not.toContainText("…");
    const boxes = await row.evaluate((node) => {
      const rowBox = node.getBoundingClientRect();
      const children = Array.from(node.children, (child) => {
        const box = child.getBoundingClientRect();
        return {
          left: box.left,
          right: box.right,
          top: box.top,
          bottom: box.bottom,
        };
      });
      return {
        row: {
          left: rowBox.left,
          right: rowBox.right,
          top: rowBox.top,
          bottom: rowBox.bottom,
        },
        children,
      };
    });
    for (const child of boxes.children) {
      expect(child.left).toBeGreaterThanOrEqual(boxes.row.left - 0.5);
      expect(child.right).toBeLessThanOrEqual(boxes.row.right + 0.5);
      expect(child.top).toBeGreaterThanOrEqual(boxes.row.top - 0.5);
      expect(child.bottom).toBeLessThanOrEqual(boxes.row.bottom + 0.5);
    }
    for (let index = 1; index < boxes.children.length; index += 1) {
      const before = boxes.children[index - 1];
      const after = boxes.children[index];
      expect(before.right).toBeLessThanOrEqual(after.left + 0.5);
    }
  });

  test("drops the local task's time before its Not synced at 390px", async ({
    page,
  }) => {
    const row = await openLocalPings(page, 390);
    await assertPingsAndTitle(row);

    const provenance = row.getByTestId(
      "mobile-nav-task-provenance-label-local-only",
    );
    const meta = provenance.locator("xpath=..");
    const time = meta.locator(":scope > span").last();
    expect(await itemVisibility(time)).toBe("outside");
    expect(await itemVisibility(provenance)).toBe("whole");
    await expect(provenance).toHaveText("Not synced");
    await expect(time).not.toContainText("…");
    await expect(provenance).not.toContainText("…");
  });
});

test.describe("by touch", () => {
  test.use({ hasTouch: true });

  test("tapping Recent 7 closes the drawer and makes that task the active tab", async ({
    page,
  }, testInfo) => {
    const { drawer, rows } = await openNavDrawer(page, "light");

    await testInfo.attach("phone-drawer-history-light", {
      body: await page.screenshot({ fullPage: true }),
      contentType: "image/png",
    });

    // Seed starts with Recent 3 (index 5) active; Recent 7 is index 9.
    expect((await tabsState(page)).active).toBe("tab:epic:fixture-history-5");

    const recent7 = rows.filter({ hasText: "Recent 7 · " });
    await expect(recent7).toHaveCount(1);
    await recent7.scrollIntoViewIfNeeded();
    await recent7.tap();

    await expect(drawer).toBeHidden();
    await expect
      .poll(async () => (await tabsState(page)).active)
      .toBe("tab:epic:fixture-history-9");
  });
});
