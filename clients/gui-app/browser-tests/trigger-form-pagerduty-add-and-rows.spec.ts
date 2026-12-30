import { expect, test } from "@playwright/test";

import { boxOf } from "./support/fixtures.ts";
import {
  PHONE,
  WIDE,
  expectInside,
  expectTouchHeights,
  expectWhole,
  openTriggers,
  shoot,
} from "./support/trigger-form.ts";

for (const size of [WIDE, PHONE]) {
  const prefix = size.touch ? "phone-pagerduty" : "pagerduty";
  test.describe(`PagerDuty trigger form, ${size.name}`, () => {
    test.use({ viewport: { width: size.width, height: size.height } });

    test("Add makes the trigger at once", async ({ page }, info) => {
      const dialog = await openTriggers(page, size, "pagerduty");
      await dialog.getByRole("button", { name: "Add by hand" }).click();
      const pagerDuty = dialog.getByRole("button", { name: /^PagerDuty/u });
      await expect(pagerDuty).toBeVisible();
      await shoot(page, info, `${prefix}-add`);
      if (size.touch) await expectTouchHeights(pagerDuty);
      await pagerDuty.click();
      const picker = dialog.getByRole("listbox");
      await expect(dialog.getByText("Which service?")).toBeVisible();
      await expect(picker.getByRole("option").last()).toHaveText(
        "All services",
      );
      const checkout = picker.getByRole("option", { name: "checkout-api" });
      await shoot(page, info, `${prefix}-which-service`);
      if (size.touch) await expectTouchHeights(picker.getByRole("option"));
      await checkout.click();
      const row = dialog
        .getByRole("list", { name: "Event triggers" })
        .getByRole("listitem");
      await expect(row).toContainText("checkout-api");
      await expect(row.getByText("High and low urgency")).toBeVisible();
      if (!size.touch)
        await expect(
          dialog.getByRole("button", { name: "Add by hand" }),
        ).toBeFocused();
      await shoot(page, info, `${prefix}-added`);
      await expectInside(row);
    });

    test("the list stays while Add is saved", async ({ page }, info) => {
      const dialog = await openTriggers(page, size, "pagerduty-adding");
      await dialog.getByRole("button", { name: "Add by hand" }).click();
      await dialog.getByRole("button", { name: /^PagerDuty/u }).click();
      const checkout = dialog.getByRole("option", { name: "checkout-api" });
      await shoot(page, info, `${prefix}-which-service-pending`);
      await checkout.click();
      await expect(dialog.getByTestId("bot-trigger-adding")).toBeVisible();
      await expect(dialog.getByRole("option").first()).toHaveAttribute(
        "aria-disabled",
        "true",
      );
      await expect(dialog.getByRole("option").last()).toHaveAttribute(
        "aria-disabled",
        "true",
      );
      await shoot(page, info, `${prefix}-adding`);
      await expectInside(dialog.getByRole("listbox"));
    });

    for (const [scene, line] of [
      ["high", "High urgency"],
      ["priorities", "High and low urgency · P1 and P2"],
    ])
      test(`a row says its filters: ${scene}`, async ({ page }, info) => {
        const dialog = await openTriggers(page, size, `pagerduty-${scene}`);
        const text = dialog.getByText(line, { exact: true });
        await expect(text).toBeVisible();
        await shoot(page, info, `${prefix}-row-${scene}`);
        await expectWhole(text);
      });

    test("a row says where answers go and when an incident last came", async ({
      page,
    }, info) => {
      const dialog = await openTriggers(page, size, "pagerduty-incident");
      const row = dialog
        .getByRole("list", { name: "Event triggers" })
        .getByRole("listitem");
      const last = row.getByRole("button", { name: /^Last incident /u });
      await expect(last).toBeVisible();
      await expect(
        row.getByText("Answers: a note on the incident"),
      ).toBeVisible();
      await expect(row.getByText(/By hand/u)).toHaveCount(0);
      await expect(
        row.getByRole("button", { name: "Try an incident" }),
      ).toHaveCount(0);
      await shoot(page, info, `${prefix}-row-incident`);
      await expectInside(row);
      await last.click();
      await expect(
        page.getByRole("dialog", {
          name: size.touch
            ? "Incident triage"
            : "What Incident triage received",
          exact: true,
        }),
      ).toBeVisible();
    });

    test("a row offers an incident to try before the first", async ({
      page,
    }, info) => {
      if (size.touch) await page.setViewportSize({ width: 320, height: 640 });
      const dialog = await openTriggers(page, size, "pagerduty-high");
      const row = dialog
        .getByRole("list", { name: "Event triggers" })
        .getByRole("listitem");
      const offer = row.getByRole("button", { name: "Try an incident" });
      const line = row.getByText(
        /^No incidents yet · PagerDuty test arrived .*1?[13]:58/u,
      );
      await expect(offer).toBeVisible();
      await expect(line).toBeVisible();
      await shoot(page, info, `${prefix}-row-none-yet`);
      const [button, words, toggle, bin, card] = await Promise.all([
        boxOf(offer),
        boxOf(line),
        boxOf(row.getByRole("switch")),
        boxOf(row.getByRole("button", { name: /^Remove /u })),
        boxOf(row),
      ]);
      expect(button.x + button.width).toBeLessThanOrEqual(toggle.x);
      if (size.touch) {
        expect(button.y).toBeGreaterThanOrEqual(words.y + words.height);
        const free = card.x + card.width - (bin.x + bin.width);
        expect(button.x - card.x).toBeGreaterThanOrEqual(free);
      } else expect(button.x).toBeGreaterThanOrEqual(words.x + words.width);
      await expectInside(row);
      await expectWhole(offer);
      if (size.touch) await expectTouchHeights(offer);
      await offer.click();
      await expect(dialog).toHaveCount(0);
    });

    for (const { name, scene, board } of [
      { name: "Notes worker", scene: "", board: "worker" },
      {
        name: "Payments and billing alerts, first look",
        scene: "&settings-listening=long",
        board: "worker-long",
      },
    ])
      test(`a row says which worker gets its events: ${board}`, async ({
        page,
      }, info) => {
        if (size.touch) await page.setViewportSize({ width: 320, height: 640 });
        const dialog = await openTriggers(
          page,
          size,
          `pagerduty-worker${scene}`,
        );
        const row = dialog
          .getByRole("list", { name: "Event triggers" })
          .getByRole("listitem");
        const worker = row.getByRole("button", { name, exact: true });
        const last = row.getByRole("button", { name: /^Last incident /u });
        await expect(last).toBeVisible();
        await expect(row.getByText(name, { exact: true })).toHaveCount(1);
        await shoot(page, info, `${prefix}-row-${board}`);
        const [answers, goesTo, incident] = await Promise.all([
          boxOf(row.getByText("Answers: a note on the incident")),
          boxOf(worker),
          boxOf(last),
        ]);
        expect(goesTo.y).toBeGreaterThanOrEqual(answers.y + answers.height);
        expect(incident.y).toBeGreaterThanOrEqual(goesTo.y + goesTo.height);
        await expectInside(row);
        await expectWhole(worker);
        if (size.touch) await expectTouchHeights(worker);
        await worker.click();
        await expect(dialog).toHaveCount(0);
      });

    test("a paused row says Paused", async ({ page }, info) => {
      const dialog = await openTriggers(page, size, "pagerduty-paused");
      await expect(dialog.getByText("Paused", { exact: true })).toBeVisible();
      await expect(dialog.getByText(/Last incident/u)).toHaveCount(0);
      await shoot(page, info, `${prefix}-row-paused`);
    });
  });
}
