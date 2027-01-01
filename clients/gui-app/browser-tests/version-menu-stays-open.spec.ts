import { expect, test, type Locator, type Page } from "@playwright/test";

import { boxOf, centreOf, fixture, nextFrames } from "./support/fixtures.ts";

// A provider's version menu is a popover portalled into the modal Settings
// dialog. A control in it that turns off while focused drops the focus to the
// body, the dialog takes it onto its own node, and the menu must not read that
// as the person leaving. jsdom does not blur a button that turns disabled, so
// only a browser can show it.

const CHECK = "providers.refreshPackDiscovery";

declare global {
  interface Window {
    __versionMenu?: {
      readonly answer: () => void;
      readonly requests: (method: string) => number;
    };
  }
}

function requests(page: Page, method: string): Promise<number> {
  return page.evaluate(
    (name) => window.__versionMenu?.requests(name) ?? 0,
    method,
  );
}

/** Answers the request a press sent, once the host holds it. */
async function answer(
  page: Page,
  method: string,
  expectedCount: number,
): Promise<void> {
  await expect.poll(() => requests(page, method)).toBe(expectedCount);
  // A real host takes longer than a frame, and a frame is when Chrome drops
  // the focus of a control that turned off.
  await nextFrames(page, 2);
  await page.evaluate(() => window.__versionMenu?.answer());
}

/** A real mouse press at the control's centre, once it is still and uncovered. */
async function press(page: Page, control: Locator): Promise<void> {
  await control.click({ trial: true });
  const { x, y } = await centreOf(control);
  await page.mouse.click(x, y);
}

async function pressEnterOn(page: Page, control: Locator): Promise<void> {
  await control.focus();
  await page.keyboard.press("Enter");
}

async function openMenu(page: Page): Promise<Locator> {
  await page.goto(fixture("version-menu-stays-open"));
  await press(page, page.getByRole("button", { name: /CLI version$/ }));
  const menu = page.locator('[data-slot="popover-content"]');
  await expect(menu).toBeVisible();
  return menu;
}

/** Sends a check through `pressCheck` and waits for its answer in the open menu. */
async function checkForUpdates(
  page: Page,
  menu: Locator,
  pressCheck: (page: Page, control: Locator) => Promise<void>,
): Promise<void> {
  await pressCheck(page, menu.getByTestId("provider-pack-discovery-check"));
  await answer(page, CHECK, 1);
  const notice = menu.getByTestId("provider-pack-discovery-check-notice");
  await expect(notice).toBeVisible();
  await expect(notice).toHaveText("No changes found.");
  await nextFrames(page, 2);
  await expect(menu).toHaveAttribute("data-state", "open");
  // Opening the menu focused a row control and raised its label, which takes
  // the next Escape for itself until it has left the page.
  await expect(page.locator('[data-slot="tooltip-content"]')).toHaveCount(0);
}

for (const { way, pressCheck } of [
  { way: "by mouse", pressCheck: press },
  { way: "with Enter", pressCheck: pressEnterOn },
]) {
  test(`a check pressed ${way} answers in the open menu, its button still focused`, async ({
    page,
  }) => {
    const menu = await openMenu(page);

    await checkForUpdates(page, menu, pressCheck);

    await expect(
      menu.getByTestId("provider-pack-discovery-check"),
    ).toBeFocused();
  });
}

test("a second press while the check runs sends no second request", async ({
  page,
}) => {
  const menu = await openMenu(page);
  const check = menu.getByTestId("provider-pack-discovery-check");
  await press(page, check);
  await expect.poll(() => requests(page, CHECK)).toBe(1);

  // No `press`: Playwright holds an `aria-disabled` control unclickable, and a
  // person's mouse does not.
  const { x, y } = await centreOf(check);
  await page.mouse.click(x, y);
  // The client holds a second check back until the first is answered, so
  // only then could it reach the host.
  await answer(page, CHECK, 1);
  await nextFrames(page, 2);

  expect(await requests(page, CHECK)).toBe(1);
});

for (const { action, method, role, name } of [
  {
    action: "Use",
    method: "providers.usePackVersion",
    role: "button",
    name: "Use 1.1.0",
  },
  {
    action: "Download",
    method: "providers.installPackVersion",
    role: "button",
    name: "Download 1.3.0",
  },
  {
    action: "the auto-download switch",
    method: "providers.setPackPolicy",
    role: "switch",
    name: "Auto-download updates",
  },
] as const) {
  test(`the menu stays open when ${action} is answered`, async ({ page }) => {
    const menu = await openMenu(page);
    const control = menu.getByRole(role, { name, exact: true });
    await press(page, control);

    await answer(page, method, 1);

    // On again: the answer is drawn.
    await expect(control).toBeEnabled();
    await nextFrames(page, 2);
    await expect(menu).toHaveAttribute("data-state", "open");
  });
}

for (const { way, leave } of [
  {
    way: "a press on the dialog's blank area",
    leave: async (page: Page) => {
      const dialog = await boxOf(page.locator('[data-slot="dialog-content"]'));
      const blank = { x: dialog.x + 12, y: dialog.y + dialog.height - 12 };
      expect(
        await page.evaluate(
          ({ x, y }) =>
            document.elementFromPoint(x, y)?.getAttribute("data-slot"),
          blank,
        ),
      ).toBe("dialog-content");
      await page.mouse.click(blank.x, blank.y);
    },
  },
  {
    way: "Escape",
    leave: (page: Page) => page.keyboard.press("Escape"),
  },
  {
    // Tab loops inside the menu, so a script is what moves the focus out.
    way: "the focus moving to another control of the dialog",
    leave: (page: Page) =>
      page.getByRole("button", { name: "Another control" }).focus(),
  },
]) {
  test(`after a check has answered, the menu still closes on ${way}`, async ({
    page,
  }) => {
    const menu = await openMenu(page);
    await checkForUpdates(page, menu, press);

    await leave(page);

    await expect(menu).toHaveCount(0);
  });
}

test("bulk deletion stays usable by keyboard and announces each offscreen result", async ({
  page,
}) => {
  await page.goto(fixture("version-menu-stays-open") + "?bulk");
  await press(page, page.getByRole("button", { name: /CLI version$/ }));
  const menu = page.locator('[data-slot="popover-content"]');
  await expect(menu).toBeVisible();
  const selector = menu.getByRole("button", { name: "Select versions" });
  await press(page, selector);
  const first = menu.getByRole("checkbox", { name: "Select 1.2.4" });
  const second = menu.getByRole("checkbox", { name: "Select 1.2.3" });
  await first.focus();
  await page.keyboard.press("Space");
  await second.focus();
  await page.keyboard.press("Space");
  const confirm = menu.getByRole("button", { name: "Delete 2 versions?" });
  await expect(confirm).toBeVisible();
  await confirm.focus();
  await menu.locator("ul").evaluate((list) => {
    list.scrollTop = list.scrollHeight;
  });
  await expect(first).not.toBeInViewport();
  await expect(second).not.toBeInViewport();
  await page.keyboard.press("Enter");
  await expect(confirm).toHaveAttribute("aria-disabled", "true");
  await expect(confirm).toBeFocused();
  await page.keyboard.press("Enter");
  await expect
    .poll(() => requests(page, "providers.removePackVersion"))
    .toBe(1);
  await answer(page, "providers.removePackVersion", 1);
  await expect
    .poll(() => requests(page, "providers.removePackVersion"))
    .toBe(2);
  await answer(page, "providers.removePackVersion", 2);
  await expect(menu.getByRole("log")).toContainText(
    "1.2.4 Removes when no longer in use",
  );
  await expect(menu.getByRole("log")).toContainText(
    "1.2.3 In use by a running session",
  );
  await expect(
    menu.getByText("Removes when no longer in use", { exact: true }),
  ).toBeVisible();
  await expect(
    menu.getByText(
      "In use by a running session — it will be free when that session ends",
      { exact: true },
    ),
  ).toBeVisible();
  await expect(selector).toBeFocused();
});

test("short landscape keeps a visible row and reachable bulk count while unticking", async ({
  page,
}) => {
  await page.setViewportSize({ width: 780, height: 300 });
  await page.goto(fixture("version-menu-stays-open") + "?bulk");
  await press(page, page.getByRole("button", { name: /CLI version$/ }));
  const menu = page.locator('[data-slot="popover-content"]');
  await expect(menu).toBeVisible();
  await press(page, menu.getByRole("button", { name: "Select versions" }));
  const first = menu.getByRole("checkbox", { name: "Select 1.2.4" });
  const second = menu.getByRole("checkbox", { name: "Select 1.2.3" });
  await press(page, first);
  await press(page, second);
  const confirm = menu.getByRole("button", { name: "Delete 2 versions?" });
  await expect(confirm).toBeVisible();
  await confirm.click({ trial: true });
  await second.scrollIntoViewIfNeeded();
  await expect(second).toBeInViewport();
  const listHeight = await menu
    .locator("ul")
    .evaluate((list) => list.clientHeight);
  const rowHeight = await second.evaluate(
    (box) =>
      box
        .closest('[data-testid^="provider-pack-version-row-"]')
        ?.getBoundingClientRect().height ?? 0,
  );
  expect(listHeight).toBeGreaterThanOrEqual(rowHeight);
  await press(page, second);
  await expect(
    menu.getByRole("button", { name: "Delete 2 versions?" }),
  ).toHaveCount(0);
  await expect(
    menu.getByRole("button", { name: "Delete 1 version?" }),
  ).toHaveCount(0);
});
