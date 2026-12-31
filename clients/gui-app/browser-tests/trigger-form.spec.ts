import { expect, test, type Locator } from "@playwright/test";

import { boxOf, settledLayer } from "./support/fixtures.ts";
import {
  LEVEL_NUMBER,
  PHONE,
  PLACE_NUMBER,
  WIDE,
  chooseRuleFirst,
  event,
  eventRows,
  expectAsWideAsItsControl,
  expectInside,
  expectNumberColumn,
  expectShareTheRow,
  expectTouchHeights,
  expectWhole,
  filter,
  openNewForm,
  openPlaces,
  openTriggers,
  placeControl,
  shoot,
} from "./support/trigger-form.ts";

for (const size of [WIDE, PHONE]) {
  const prefix = size.touch ? "phone-trigger" : "trigger";
  test.describe(`trigger form, ${size.name}`, () => {
    test.use({ viewport: { width: size.width, height: size.height } });

    test("new form, its projects and its levels", async ({ page }, info) => {
      const form = await openNewForm(page, size, "normal");
      await expect(form.getByText("212 last week")).toBeVisible();
      await shoot(page, info, size.touch ? "phone-trigger" : "trigger-new");
      await expectInside(form);
      if (size.touch) {
        await expectTouchHeights(eventRows(form));
        await expectTouchHeights(placeControl(form));
        await expectTouchHeights(filter(form, "Level"));
        await expectTouchHeights(
          form.getByRole("button", { name: /^(Cancel|Save)$/ }),
        );
        await expectShareTheRow(form);
      }

      const list = await openPlaces(page, form);
      await expect(list.getByRole("option")).toHaveCount(5);
      await expect(list.getByText("23 last week")).toBeVisible();
      await shoot(page, info, `${prefix}-projects`);
      await expectAsWideAsItsControl(form, list);
      await expectNumberColumn(list.getByRole("option"), PLACE_NUMBER);
      if (size.touch) {
        await expectTouchHeights(list.getByRole("option"));
      }
      await page.keyboard.press("Escape");
      await expect(list).toHaveCount(0);

      await filter(form, "Level").click();
      const levels = await settledLayer(page, page.getByRole("menu"));
      await expect(levels.getByText("27")).toBeVisible();
      await shoot(page, info, `${prefix}-level`);
      await expectInside(levels);
      await expectNumberColumn(
        levels.getByRole("menuitemcheckbox"),
        LEVEL_NUMBER,
      );
      if (size.touch)
        await expectTouchHeights(levels.getByRole("menuitemcheckbox"));
      for (const level of ["Warning", "Info", "Debug"])
        await levels
          .getByRole("menuitemcheckbox", { name: new RegExp(`^${level}`) })
          .click();
      await page.keyboard.press("Escape");
      await expect(levels).toHaveCount(0);
      await expect(form.getByText("67 last week")).toBeVisible();
      await shoot(page, info, `${prefix}-ready`);
      await expectInside(form);
    });

    test("rules: the list, any rule and one rule", async ({ page }, info) => {
      const form = await openNewForm(page, size, "normal");
      await event(form, "Issue created").click();
      const menu = await chooseRuleFirst(page, form, "Rule");
      await shoot(page, info, `${prefix}-alert`);
      await expectInside(menu);
      // The link to fix a rule shares the name's line, or drops below it
      // where the menu is too narrow for both.
      const unsent = menu.getByRole("menuitem", { name: /^Payment failures/ });
      const [name, link] = await Promise.all([
        boxOf(unsent.getByText("Payment failures", { exact: true })),
        boxOf(unsent.getByText("Add Traycer in Sentry")),
      ]);
      if (size.touch)
        expect(link.y).toBeGreaterThanOrEqual(name.y + name.height);
      else expect(link.y).toBeLessThan(name.y + name.height);
      if (size.touch) {
        await expectTouchHeights(menu.getByRole("menuitemcheckbox"));
        await expectTouchHeights(menu.getByRole("menuitem"));
      }
      await page.keyboard.press("Escape");
      await expect(menu).toHaveCount(0);
      await expect(filter(form, "Rule")).toHaveText("Any rule · 1 of 3");
      await shoot(page, info, `${prefix}-alert-any`);

      await filter(form, "Rule").click();
      await menu
        .getByRole("menuitemcheckbox", { name: "Checkout error spike" })
        .click();
      await page.keyboard.press("Escape");
      await expect(filter(form, "Rule")).toHaveText("Checkout error spike");
      await shoot(page, info, `${prefix}-alert-set`);
      await expectInside(form);
      if (size.touch) await expectTouchHeights(filter(form, "Rule"));
    });

    test("alerts of one name show their project", async ({ page }, info) => {
      const form = await openNewForm(page, size, "rules-same-name");
      const menu = await chooseRuleFirst(page, form, "Rule");
      const name = "Send a notification for high priority issues";
      const rows = menu.locator('[role^="menuitem"]');
      const twins = rows.filter({ hasText: name });
      await expect(twins).toHaveCount(2);
      await expect(twins.filter({ hasText: "backend" })).toHaveCount(1);
      const unsent = twins.filter({ hasText: "web-checkout-frontend" });
      await expect(unsent).toContainText("Add Traycer in Sentry");
      // A name no other alert has stands alone.
      await expect(rows.filter({ hasText: "Checkout error spike" })).toHaveText(
        "Checkout error spike",
      );
      await shoot(page, info, `${prefix}-alert-same-name`);
      await expectInside(menu);
      const note = unsent.getByText(
        "web-checkout-frontend · Not sent to Traycer",
        { exact: true },
      );
      const [line, link] = await Promise.all([
        boxOf(note),
        boxOf(unsent.getByText("Add Traycer in Sentry")),
      ]);
      expect(
        line.x + line.width <= link.x || line.y + line.height <= link.y,
      ).toBe(true);
      await expectWhole(menu.getByText("backend", { exact: true }));
      await expectWhole(note);
      // A phone's menu is too narrow for a rule name this long.
      if (!size.touch) await expectWhole(menu.getByText(name, { exact: true }));
      if (size.touch) await expectTouchHeights(twins);
    });

    test("no rule sends to Traycer", async ({ page }, info) => {
      const form = await openNewForm(page, size, "rules-unsent");
      await event(form, "Issue created").click();
      await event(form, "Alert triggered").click();
      await expect(
        form.getByRole("button", { name: "Add Traycer in Sentry" }),
      ).toBeVisible();
      await shoot(page, info, `${prefix}-alert-none`);
      await expectInside(form);
      if (size.touch)
        await expectTouchHeights(
          form.getByRole("button", { name: "Add Traycer in Sentry" }),
        );
    });

    for (const [scene, board, line] of [
      ["rules-loading", "alert-loading", "Loading rules"],
      ["rules-failed", "alert-failed", "Couldn't load rules"],
    ] as const) {
      test(line, async ({ page }, info) => {
        const form = await openNewForm(page, size, scene);
        await event(form, "Issue created").click();
        const menu = await chooseRuleFirst(page, form, "Rule");
        await menu.getByRole("menuitem", { name: "Refresh" }).click();
        await expect(menu.getByText(line)).toBeVisible();
        await shoot(page, info, `${prefix}-${board}`);
        await expectInside(menu);
      });
    }

    for (const [scene, board, line] of [
      ["projects-loading", "loading", "Loading projects"],
      ["projects-failed", "load-failed", "Couldn't load projects"],
    ] as const) {
      test(line, async ({ page }, info) => {
        const form = await openNewForm(page, size, scene);
        const list = await openPlaces(page, form);
        await expect(list.getByText(line)).toBeVisible();
        await shoot(page, info, `${prefix}-${board}`);
        await expectAsWideAsItsControl(form, list);
        if (size.touch && scene === "projects-failed")
          await expectTouchHeights(
            list.getByRole("button", { name: "Try again" }),
          );
      });
    }

    test("projects still being counted", async ({ page }, info) => {
      const form = await openNewForm(page, size, "counting");
      const list = await openPlaces(page, form);
      const row = (name: RegExp): Locator => list.getByRole("option", { name });
      await expect(row(/^All projects/)).toContainText("212 last week");
      await expect(row(/^api/)).toContainText("96 last week");
      await expect(row(/^payments/)).toHaveText("payments");
      await shoot(page, info, `${prefix}-projects-counting`);
      await expectAsWideAsItsControl(form, list);
      await expectNumberColumn(list.getByRole("option"), PLACE_NUMBER);
    });

    test("a save that fails", async ({ page }, info) => {
      const form = await openNewForm(page, size, "save-failed");
      await form.getByRole("button", { name: "Save" }).click();
      await expect(form.getByText("Couldn't save")).toBeVisible();
      await shoot(page, info, `${prefix}-save-failed`);
      await expectInside(form);
      if (size.touch) {
        await expectShareTheRow(form);
        const line = await boxOf(form.getByRole("alert"));
        const save = await boxOf(form.getByRole("button", { name: "Save" }));
        expect(line.y + line.height).toBeLessThanOrEqual(save.y);
      }
    });

    test("a stored trigger to edit", async ({ page }, info) => {
      const dialog = await openTriggers(page, size, "stored");
      const edit = dialog.getByRole("button", {
        name: /^Edit Sentry, All projects/,
      });
      await expect(edit).toBeVisible();
      await shoot(page, info, `${prefix}-list`);
      await edit.click();
      const form = dialog.getByRole("group", { name: "Edit Sentry trigger" });
      await expect(form.getByText("212 last week")).toBeVisible();
      await shoot(page, info, `${prefix}-edit`);
      await expectInside(form);
      if (size.touch)
        await expectTouchHeights(
          form.getByRole("button", { name: /^(Remove|Cancel|Save)$/ }),
        );
      const list = await openPlaces(page, form);
      await shoot(page, info, `${prefix}-edit-projects`);
      await expect(list.getByRole("option", { name: /^api/ })).toBeVisible();
    });

    test("names of 120 characters stay in their boxes", async ({ page }) => {
      const form = await openNewForm(
        page,
        size,
        "normal&settings-triggers-long",
      );
      const list = await openPlaces(page, form);
      await expectAsWideAsItsControl(form, list);
      await expectNumberColumn(list.getByRole("option"), PLACE_NUMBER);
      await list.getByRole("option", { name: /^payments-recon/ }).click();
      await expect(placeControl(form)).toContainText("payments-recon");
      await expectInside(form);

      const menu = await chooseRuleFirst(page, form, "Rule");
      await expectInside(menu);
      await menu
        .getByRole("menuitemcheckbox", { name: /^payments-recon/ })
        .click();
      await page.keyboard.press("Escape");
      await expect(filter(form, "Rule")).toContainText("payments-recon");
      await expectInside(form);
    });
  });
}
