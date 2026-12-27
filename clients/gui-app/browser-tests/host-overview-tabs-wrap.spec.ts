import { expect, test } from "@playwright/test";

import { fixture } from "./support/fixtures.ts";

/**
 * Existing field links can open the host provider editor directly. Neither
 * the machine tools nor the narrow back control can cover its first input.
 */

/** `oneRow`: the seven tabs fit beside the rails; a menu replaces them if not. */
const VIEWPORTS = [
  { width: 1100, height: 720, oneRow: false },
  { width: 1280, height: 720, oneRow: false },
  { width: 1440, height: 900, oneRow: true },
  { width: 1800, height: 1000, oneRow: true },
] as const;

interface Rect {
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
  readonly left: number;
}

interface WrapReport {
  readonly triggerCount: number;
  readonly firstRowCount: number;
  readonly menuInsetDelta: number;
  readonly clearance: number;
  readonly listWidth: number;
  readonly failures: readonly string[];
}

for (const viewport of VIEWPORTS) {
  test(`host tabs stay off the provider menu at ${viewport.width}×${viewport.height}`, async ({
    page,
  }) => {
    await page.setViewportSize({
      width: viewport.width,
      height: viewport.height,
    });
    await page.goto(fixture("host-overview-tabs-wrap"));
    const trigger = page.getByTestId("host-provider-menu-trigger");
    await expect(trigger).toBeVisible();
    await trigger.scrollIntoViewIfNeeded();

    const tools = page.locator("[data-slot=tabs-trigger]");
    if (!viewport.oneRow) {
      await expect(
        page.getByRole("button", { name: "Back to overview" }),
      ).toBeVisible();
      await expect(tools.filter({ visible: true })).toHaveCount(0);
      await expect(trigger).toBeInViewport();
      await trigger.click({ trial: true });
      return;
    }
    await expect(tools).toHaveCount(7);
    const report = await page.evaluate((): WrapReport => {
      const overlaps = (a: Rect, b: Rect): boolean => {
        const horizontal =
          Math.min(a.right, b.right) - Math.max(a.left, b.left);
        const vertical = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
        return horizontal > 0.5 && vertical > 0.5;
      };
      const measure = (
        list: Element,
        body: Element,
        menu: Element,
        triggers: readonly Element[],
      ): WrapReport => {
        const listBox = list.getBoundingClientRect();
        const bodyBox = body.getBoundingClientRect();
        const menuBox = menu.getBoundingClientRect();
        const failures: string[] = [];
        let firstTop = Number.POSITIVE_INFINITY;
        for (const node of triggers) {
          firstTop = Math.min(firstTop, node.getBoundingClientRect().top);
        }
        let firstRowCount = 0;
        for (const node of triggers) {
          const box = node.getBoundingClientRect();
          const name = node.getAttribute("data-testid") ?? "tab";
          if (box.top <= firstTop + 0.5) firstRowCount++;
          if (box.bottom > listBox.bottom + 0.5) {
            failures.push(`${name} extends below the tab list`);
          }
          if (overlaps(box, bodyBox)) {
            failures.push(`${name} overlaps the tab body`);
          }
          if (overlaps(box, menuBox)) {
            failures.push(`${name} overlaps the provider menu`);
          }
        }
        if (listBox.bottom > bodyBox.top + 0.5) {
          failures.push("tab list overlaps the tab body");
        }
        const hit = document.elementFromPoint(
          menuBox.left + menuBox.width / 2,
          menuBox.top + menuBox.height / 2,
        );
        if (!menu.contains(hit)) {
          const named = hit instanceof Element ? hit : null;
          const slot =
            named === null ? "" : (named.getAttribute("data-slot") ?? "");
          const testId =
            named === null ? "" : (named.getAttribute("data-testid") ?? "");
          failures.push(`provider menu centre hit ${slot} ${testId}`.trim());
        }
        return {
          triggerCount: triggers.length,
          firstRowCount,
          menuInsetDelta: Math.abs(menuBox.left - listBox.left),
          clearance: menuBox.top - listBox.bottom,
          listWidth: listBox.width,
          failures,
        };
      };
      const triggers = [
        ...document.querySelectorAll("[data-slot=tabs-trigger]"),
      ];
      const list = document.querySelector("[data-slot=tabs-list]");
      const body = document.querySelector(
        "[data-testid=host-overview-tab-body]",
      );
      const menu = document.querySelector(
        "[data-testid=host-provider-menu-trigger]",
      );
      if (list === null || body === null || menu === null) {
        return {
          triggerCount: triggers.length,
          firstRowCount: 0,
          menuInsetDelta: 0,
          clearance: 0,
          listWidth: 0,
          failures: ["missing tab list, tab body, or provider menu"],
        };
      }
      return measure(list, body, menu, triggers);
    });

    expect(report.triggerCount).toBe(7);
    expect(report.firstRowCount, JSON.stringify(report)).toBe(7);
    expect(report.menuInsetDelta).toBeLessThanOrEqual(0.5);
    expect(report.clearance).toBeGreaterThan(0);
    expect(report.failures, JSON.stringify(report)).toEqual([]);
  });
}
