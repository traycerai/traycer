import { expect, test, type Locator, type Page } from "@playwright/test";

import { fixture } from "./support/fixtures.ts";

const CARD = fixture("app-update-failed-install");
const HEADER = `${fixture("app-update-failed-install")}?face=header`;

const card = (page: Page): Locator => page.getByTestId("window-host-modal");
const steps = (page: Page): Locator =>
  page.getByTestId("install-guidance-dialog");
const unsavedWork = (page: Page): Locator =>
  page.getByRole("dialog", {
    name: "Install update and discard unsaved work?",
    includeHidden: true,
  });
const migration = (page: Page): Locator =>
  page.getByTestId("migration-blocking-modal");

const openSteps = async (page: Page): Promise<void> => {
  await page.getByRole("button", { name: "Finish update" }).click();
};
const askAboutUnsavedWork = (page: Page): Promise<void> =>
  page.evaluate("window.__appUpdateFailedInstall.askAboutUnsavedWork()");
const runMigration = (page: Page, running: boolean): Promise<void> =>
  page.evaluate(
    `window.__appUpdateFailedInstall.runMigrationInAnotherWindow(${String(running)})`,
  );

/**
 * Whether the middle of `target` is painted over everything else. A modal
 * makes the others `pointer-events: none`, which a hit test would look past.
 */
const isPaintedOnTop = (target: Locator): Promise<boolean> =>
  target.evaluate((element) => {
    const style = document.createElement("style");
    style.textContent = "* { pointer-events: auto !important; }";
    document.head.append(style);
    const box = element.getBoundingClientRect();
    const hit = document.elementFromPoint(
      box.x + box.width / 2,
      box.y + box.height / 2,
    );
    style.remove();
    return element.contains(hit);
  });

test("the update card opens the manual steps above itself and returns to the card", async ({
  page,
}) => {
  await page.goto(CARD);

  await expect(card(page).getByRole("alert")).toContainText(
    "Traycer couldn't finish installing the update automatically.",
  );
  await openSteps(page);
  await expect(
    steps(page).getByTestId("install-guidance-command"),
  ).toBeVisible();
  // A press lands only when nothing covers the button.
  await steps(page).getByRole("button", { name: "Got it" }).click();
  await expect(steps(page)).toHaveCount(0);
  await expect(card(page)).toBeVisible();
});

test("the window's update button opens the manual steps after a failed install", async ({
  page,
}) => {
  await page.goto(HEADER);

  await openSteps(page);
  await expect(steps(page)).toBeVisible();
});

for (const dialog of [
  {
    name: "manual steps",
    open: openSteps,
    surface: steps,
    dismiss: "Got it",
  },
  {
    name: "unsaved-work confirmation",
    open: askAboutUnsavedWork,
    surface: unsavedWork,
    dismiss: "Cancel",
  },
]) {
  for (const place of [
    { name: "the update card", url: CARD },
    { name: "the window alone", url: HEADER },
  ]) {
    test(`a migration covers the ${dialog.name} opened over ${place.name}`, async ({
      page,
    }) => {
      await page.goto(place.url);
      await expect(
        page.getByRole("button", { name: "Finish update" }),
      ).toBeVisible();
      await dialog.open(page);
      await expect(dialog.surface(page)).toBeVisible();
      await expect.poll(() => isPaintedOnTop(dialog.surface(page))).toBe(true);

      await runMigration(page, true);
      await expect(migration(page)).toBeVisible();
      await expect.poll(() => isPaintedOnTop(migration(page))).toBe(true);

      await runMigration(page, false);
      await expect(migration(page)).toHaveCount(0);
      await dialog
        .surface(page)
        .getByRole("button", { name: dialog.dismiss })
        .click();
      await expect(dialog.surface(page)).toHaveCount(0);
    });
  }
}

test("manual steps stay usable when the update card is drawn after them", async ({
  page,
}) => {
  await page.goto(HEADER);
  await openSteps(page);
  await expect(steps(page)).toBeVisible();

  await page.evaluate("window.__appUpdateFailedInstall.drawCard()");
  await expect(card(page)).toBeVisible();
  await steps(page).getByRole("button", { name: "Got it" }).click();
  await expect(steps(page)).toHaveCount(0);
  await expect(card(page)).toBeVisible();
});
