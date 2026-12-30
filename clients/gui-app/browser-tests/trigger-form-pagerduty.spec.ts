import { expect, test } from "@playwright/test";

import { boxOf } from "./support/fixtures.ts";
import {
  PHONE,
  WIDE,
  event,
  eventRows,
  expectAboveFoot,
  expectInside,
  expectShareTheRow,
  expectTouchHeights,
  expectWhole,
  openPagerDuty,
  services,
  shoot,
} from "./support/trigger-form.ts";

for (const size of [WIDE, PHONE]) {
  const prefix = size.touch ? "phone-pagerduty" : "pagerduty";
  test.describe(`PagerDuty trigger form, ${size.name}`, () => {
    test.use({ viewport: { width: size.width, height: size.height } });

    test("the form, its services and its filters", async ({ page }, info) => {
      const form = await openPagerDuty(page, size, "pagerduty-stored");
      const week = form.getByText("Last 7 days: 31 incidents, 4 high");
      await expect(week).toBeVisible();
      await expect(form.getByRole("checkbox", { name: "P5" })).toBeChecked();
      await shoot(page, info, `${prefix}-form`);
      await expectInside(form);
      await expectWhole(week);
      await expectAboveFoot(form, "No priority");
      if (size.touch) {
        await expectTouchHeights(eventRows(form));
        await expectTouchHeights(services(form));
        await expectShareTheRow(form);
      }

      await services(form).click();
      const list = page.getByRole("dialog", { name: "Choose a service" });
      await expect(list.getByRole("option")).toHaveCount(5);
      for (const name of ["checkout-api", "payments"])
        await list.getByRole("option", { name }).click();
      await expect(
        form.getByText("Last 7 days: 9 incidents, 3 high"),
      ).toBeVisible();
      await shoot(page, info, `${prefix}-services`);
      await expectInside(list);
      const [control, box] = await Promise.all([
        boxOf(services(form)),
        boxOf(list),
      ]);
      expect(Math.abs(box.width - control.width)).toBeLessThanOrEqual(1);
      if (size.touch) await expectTouchHeights(list.getByRole("option"));

      await list.getByRole("combobox").fill("billing");
      await expect(list.getByText("No services match “billing”")).toBeVisible();
      await shoot(page, info, `${prefix}-search-none`);
      await page.keyboard.press("Escape");
      await expect(list).toHaveCount(0);
      await expect(services(form)).toBeFocused();
      await expect(services(form)).toHaveText("checkout-api, payments");
    });

    for (const [scene, line] of [
      ["unread", "A priority filter is on"],
      ["gone", "A chosen service is no longer in PagerDuty"],
      ["differ", "Urgency and priority now apply to every event"],
      ["loading", "Loading services"],
      ["load-failed", "Couldn't load services from PagerDuty"],
    ])
      test(`the form says it: ${scene}`, async ({ page }, info) => {
        const form = await openPagerDuty(page, size, `pagerduty-${scene}`);
        await expect(form.getByText(line)).toBeVisible();
        await expect(form.getByText(/^Last 7 days: /)).toBeVisible();
        await expect(
          form.getByRole("button", { name: "Try again" }),
        ).toHaveCount(scene === "load-failed" ? 1 : 0);
        await shoot(page, info, `${prefix}-${scene}`);
        await expectInside(form);
        if (size.touch) await expectShareTheRow(form);
      });

    test("asks for a service once the last one is unticked", async ({
      page,
    }, info) => {
      const form = await openPagerDuty(page, size, "pagerduty-stored");
      await event(form, "Incident reopened").click();
      const save = form.getByRole("button", { name: "Save" });
      await expect(save).toBeEnabled();
      await services(form).click();
      const list = page.getByRole("dialog", { name: "Choose a service" });
      const option = list.getByRole("option", { name: "checkout-api" });
      await option.click();
      await expect(services(form)).toHaveText("checkout-api");

      await option.click();

      await expect(services(form)).toHaveText("Choose services");
      await expect(
        list.getByRole("option", { name: "All services" }),
      ).toHaveAttribute("aria-checked", "false");
      await shoot(page, info, `${prefix}-services-none`);
      await page.keyboard.press("Escape");
      await expect(save).toBeDisabled();
      await expect(form.getByText(/^Last 7 days: /)).toHaveCount(0);
      await shoot(page, info, `${prefix}-none-chosen`);
      await expectInside(form);
    });

    test("64 services are the most", async ({ page }, info) => {
      const form = await openPagerDuty(page, size, "pagerduty-full");
      await services(form).click();
      const list = page.getByRole("dialog", { name: "Choose a service" });
      await expect(list.getByRole("option")).toHaveCount(71);
      await expect(list.getByText("64 services at most")).toBeInViewport({
        ratio: 1,
      });
      await expect(
        list.getByRole("option", { name: "service-65" }),
      ).toBeDisabled();
      await shoot(page, info, `${prefix}-full`);
      await expectInside(list);
    });

    for (const [scene, shown] of [
      ["saving", "[data-testid=bot-triggers-save-spinner]"],
      ["save-failed", "text=Couldn't save"],
    ])
      test(`a save: ${scene}`, async ({ page }, info) => {
        const form = await openPagerDuty(page, size, `pagerduty-${scene}`);
        await expect(form.getByText("Last 7 days: 3 incidents")).toBeVisible();
        await event(form, "Incident reopened").click();
        await form.getByRole("button", { name: "Save" }).click();
        await expect(form.locator(shown)).toBeVisible();
        await shoot(page, info, `${prefix}-${scene}`);
        await expectInside(form);
      });
  });
}
