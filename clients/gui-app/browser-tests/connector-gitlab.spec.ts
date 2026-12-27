import { expect, test, type Locator, type Page } from "@playwright/test";
import { boxOf, fixture, type Box } from "./support/fixtures.ts";

const PHONE = { width: 390, height: 844 };

test.use({ viewport: PHONE });

/** The real Connectors page with GitLab connected as `scene` has it. */
async function open(page: Page, scene: string): Promise<void> {
  await page.goto(`${fixture("connector-list")}?scene=${scene}`);
  await expect(row(page)).toBeVisible({ timeout: 30_000 });
}

const row = (page: Page): Locator =>
  page.locator('li[data-connector="gitlab"]');

const button = (scope: Locator, name: string): Locator =>
  scope.getByRole("button", { name, exact: true });

async function openProjects(page: Page): Promise<Locator> {
  await button(row(page), "Change: GitLab projects").click();
  const window = page.getByRole("dialog", { name: "GitLab projects" });
  await expect(window).toBeVisible();
  return window;
}

/** `inner` sits within `outer`'s left and right edges. */
function across(inner: Box, outer: Box): boolean {
  return inner.x >= outer.x && inner.x + inner.width <= outer.x + outer.width;
}

test("on a phone the projects window stands on the bottom edge, its buttons side by side", async ({
  page,
}) => {
  await open(page, "gitlab");

  const window = await openProjects(page);

  // Polled: the window slides into place.
  await expect
    .poll(async () => {
      const box = await boxOf(window);
      return {
        left: box.x,
        width: box.width,
        bottom: Math.round(box.y + box.height),
      };
    })
    .toEqual({ left: 0, width: PHONE.width, bottom: PHONE.height });
  const cancel = await boxOf(button(window, "Cancel"));
  const save = await boxOf(button(window, "Save"));
  expect(save.y).toBe(cancel.y);
  expect(save.x).toBeGreaterThanOrEqual(cancel.x + cancel.width);
});

test("a long list scrolls inside the window and leaves the buttons in view", async ({
  page,
}) => {
  await open(page, "gitlabMany");
  const window = await openProjects(page);
  const last = window.getByRole("checkbox", {
    name: "platform/service-88",
    exact: true,
  });
  const save = button(window, "Save 2 projects");
  await expect(last).not.toBeInViewport();
  await expect(save).toBeInViewport({ ratio: 1 });

  await window.getByRole("checkbox", { name: "acme/web", exact: true }).hover();
  await page.mouse.wheel(0, 20_000);

  await expect(last).toBeInViewport({ ratio: 1 });
  await expect(save).toBeInViewport({ ratio: 1 });
  await expect(button(window, "Cancel")).toBeInViewport({ ratio: 1 });
});

test("the search box keeps focus and the ticks while the person types", async ({
  page,
}) => {
  await open(page, "gitlabMany");
  const window = await openProjects(page);
  const checkbox = (name: string): Locator =>
    window.getByRole("checkbox", { name, exact: true });
  await checkbox("acme/mobile").click();
  const search = window.getByRole("searchbox", { name: "Search projects" });

  await search.click();
  await page.keyboard.type("legacy");

  // The server's find arrives under the typing and takes nothing from it.
  await expect(checkbox("acme/legacy-billing")).toBeVisible();
  await expect(search).toBeFocused();
  await expect(search).toHaveValue("legacy");
  for (let typed = 0; typed < "legacy".length; typed += 1) {
    await page.keyboard.press("Backspace");
  }
  await expect(search).toBeFocused();
  await expect(checkbox("acme/mobile")).toBeChecked();
});

test("on a phone a refused project's line and both its buttons stay in the row", async ({
  page,
}) => {
  await open(page, "gitlabRefused");
  const line = row(page).getByText(
    "Couldn’t connect acme/docs. sam-acme isn’t a Maintainer there",
  );
  const retry = button(row(page), "Try again: acme/docs");
  const remove = button(row(page), "Remove: acme/docs");
  await expect(remove).toBeVisible();

  const outer = await boxOf(row(page));
  for (const part of [line, retry, remove]) {
    expect(across(await boxOf(part), outer)).toBe(true);
  }
  expect(across(outer, { ...outer, x: 0, width: PHONE.width })).toBe(true);
  // Nothing is cut off inside the line either.
  expect(
    await line.evaluate((text) => text.scrollWidth <= text.clientWidth),
  ).toBe(true);
});

test("on a phone an ended connection's Reconnect stays in the row", async ({
  page,
}) => {
  await open(page, "gitlabEnded");
  const reconnect = button(row(page), "Reconnect");
  await expect(reconnect).toBeVisible();

  const outer = await boxOf(row(page));

  expect(across(await boxOf(reconnect), outer)).toBe(true);
  expect(across(outer, { ...outer, x: 0, width: PHONE.width })).toBe(true);
  await expect(reconnect).toBeInViewport({ ratio: 1 });
});

for (const { name, size } of [
  { name: "wide", size: { width: 1440, height: 900 } },
  { name: "phone", size: PHONE },
]) {
  test(`${name}: a bot with eight triggers has room for its mention and last event`, async ({
    page,
  }, testInfo) => {
    await page.setViewportSize(size);
    await open(page, "gitlabTriggers");
    await button(row(page), "1 bot").click();

    const bot = row(page)
      .getByRole("listitem")
      .filter({ hasText: "@release-notes-acme-2" });
    const triggers = bot.getByText(/^Project \d+ · Merge request opened$/u);
    await expect(triggers).toHaveCount(8);
    await bot.screenshot({ path: testInfo.outputPath("triggers.png") });
    const outer = await boxOf(bot);
    const card = await boxOf(row(page));
    const title = await boxOf(bot.getByText("Release notes", { exact: true }));
    const mention = await boxOf(
      bot.getByText("@release-notes-acme-2", { exact: true }),
    );
    const lastEvent = bot.getByText(/^Last event /u);
    const event = await boxOf(lastEvent);
    const editButton = button(bot, "Edit Release notes");
    const menu = button(bot, "More for Release notes");
    const edit = await boxOf(editButton);
    const more = await boxOf(menu);
    const middle = (box: Box) => box.y + box.height / 2;
    const actionsAt = middle(size === PHONE ? title : outer);
    for (const action of [edit, more]) {
      expect(Math.abs(middle(action) - actionsAt)).toBeLessThan(1);
      // A phone's touch target may reach past the bot's line, not the card.
      expect(across(action, size === PHONE ? card : outer)).toBe(true);
    }
    expect(mention.x).toBe(title.x);
    if (size === PHONE) {
      // The button's border can inset its text even when its box lines up.
      const eventTextX = await lastEvent.evaluate((node) => {
        const range = document.createRange();
        range.selectNodeContents(node);
        return range.getBoundingClientRect().x;
      });
      expect(eventTextX).toBe(title.x);
      expect(mention.y).toBeGreaterThanOrEqual(edit.y + edit.height);
      const last = await boxOf(triggers.last());
      expect(event.y).toBeGreaterThanOrEqual(last.y + last.height);
    } else {
      expect(event.x).toBeGreaterThanOrEqual(title.x + title.width);
      expect(edit.x).toBeGreaterThanOrEqual(event.x + event.width);
      expect(Math.abs(middle(event) - middle(outer))).toBeLessThan(1);
    }
    const [first, second, third] =
      size === PHONE
        ? [editButton, menu, lastEvent]
        : [lastEvent, editButton, menu];
    await first.focus();
    await page.keyboard.press("Tab");
    await expect(second).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(third).toBeFocused();

    for (const trigger of await triggers.all()) {
      const line = await boxOf(trigger);
      expect(line.x).toBe(title.x);
      expect(line.x + line.width).toBe(
        size === PHONE ? outer.x + outer.width : title.x + title.width,
      );
    }
  });

  test(`${name}: the bots button opens each bot's standing, Edit and more, inside the row`, async ({
    page,
  }, testInfo) => {
    await page.setViewportSize(size);
    await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
    await open(page, "gitlabBots");
    await button(row(page), "3 bots").click();

    await expect(row(page).getByText("@release-acme")).toBeVisible();
    await expect(
      row(page).getByText("@triage-acme · not in acme/docs"),
    ).toBeVisible();
    await expect(row(page).getByText("Adding to GitLab")).toBeVisible();
    const outer = await boxOf(row(page));
    for (const bot of ["Release bot", "Triage bot", "Support bot"]) {
      const edit = await boxOf(button(row(page), `Edit ${bot}`));
      const more = await boxOf(button(row(page), `More for ${bot}`));
      expect(across(more, outer)).toBe(true);
      expect(more.x).toBeGreaterThanOrEqual(edit.x + edit.width);
    }
    await row(page).screenshot({ path: testInfo.outputPath("bots.png") });

    await button(row(page), "More for Release bot").click();
    // A phone shows the actions as buttons in a sheet.
    await expect(
      page.getByRole(size === PHONE ? "button" : "menuitem", {
        name: "Remove from GitLab",
        exact: true,
      }),
    ).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath("menu.png") });
  });
}
