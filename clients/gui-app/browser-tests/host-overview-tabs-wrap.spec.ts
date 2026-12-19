import { expect, test } from "@playwright/test";

import { fixture } from "./support/fixtures.ts";

/**
 * A wrapping host tab row must stay inside the tab list. The default tab
 * list is one row tall, and a wrapped trigger is `position: relative`, so it
 * paints over the provider menu and takes the click.
 */

const VIEWPORTS = [
  { width: 1280, height: 720 },
  { width: 1440, height: 900 },
  { width: 1800, height: 1000 },
] as const;

interface Rect {
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
  readonly left: number;
}

interface WrapReport {
  readonly triggerCount: number;
  readonly wrapped: boolean;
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
        let wrapped = false;
        for (const node of triggers) {
          const box = node.getBoundingClientRect();
          const name = node.getAttribute("data-testid") ?? "tab";
          if (box.top > firstTop + 0.5) wrapped = true;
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
          wrapped,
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
          wrapped: false,
          listWidth: 0,
          failures: ["missing tab list, tab body, or provider menu"],
        };
      }
      return measure(list, body, menu, triggers);
    });

    expect(report.triggerCount).toBe(8);
    expect(report.wrapped, JSON.stringify(report)).toBe(true);
    expect(report.failures, JSON.stringify(report)).toEqual([]);
  });
}
