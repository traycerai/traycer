import { expect, test, type Locator, type Page } from "@playwright/test";
import { fixture } from "./support/fixtures.ts";

const SIZES = [
  { name: "desktop", width: 1280, height: 800 },
  { name: "phone", width: 390, height: 844 },
] as const;

const slack = (page: Page): Locator =>
  page.locator('li[data-connector="slack"]');
const status = (page: Page): Locator =>
  slack(page).locator("[data-connector-status]").locator("..");
const add = (page: Page): Locator =>
  slack(page).getByRole("button", {
    name: "Add to a bot",
    exact: true,
  });
const bots = (page: Page, connector: string): Locator =>
  page
    .locator(`li[data-connector="${connector}"]`)
    .getByRole("button", { name: /^\d+ bots?$/u });
const more = (page: Page): Locator =>
  slack(page).getByRole("button", { name: "More for Slack" });
const item = (page: Page, name: string | RegExp): Locator =>
  page.getByRole("menuitem", { name });

/** `address` is the fixture's query: `scene`, and who looks. */
async function open(page: Page, address: string): Promise<void> {
  await page.goto(`${fixture("connector-slack-row")}?scene=${address}`);
  await expect(slack(page)).toBeVisible({ timeout: 30_000 });
}

/**
 * Nothing scrolls sideways, an open menu or dialog is inside the window, and a
 * menu keeps 8px from its sides. One that is closing fades out, and can be gone
 * before it is measured.
 */
async function expectFits(page: Page): Promise<void> {
  const overflowing = await page.evaluate(() =>
    [...document.querySelectorAll("*")]
      .filter((element) => {
        const { overflowX } = getComputedStyle(element);
        return (
          (overflowX === "auto" || overflowX === "scroll") &&
          element.scrollWidth > element.clientWidth
        );
      })
      .map((element) => element.outerHTML.slice(0, 120)),
  );
  expect(overflowing).toEqual([]);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth,
    ),
  ).toBeLessThanOrEqual(0);
  const width = page.viewportSize()?.width ?? 0;
  const height = page.viewportSize()?.height ?? 0;
  for (const overlay of await page
    .locator(
      ':is([role="menu"], [role="dialog"], [role="alertdialog"]):not([data-state="closed"])',
    )
    .all()) {
    const margin = (await overlay.getAttribute("role")) === "menu" ? 8 : 0;
    await expect
      .poll(async () => {
        const box = await overlay.boundingBox();
        return (
          box !== null &&
          box.x >= margin &&
          box.y >= 0 &&
          box.x + box.width <= width - margin &&
          box.y + box.height <= height
        );
      })
      .toBe(true);
  }
}

async function picture(page: Page, name: string): Promise<void> {
  await page.screenshot({
    path: test.info().outputPath(`${name}.png`),
    animations: "disabled",
  });
}

for (const size of SIZES) {
  test.describe(size.name, () => {
    test.use({ viewport: { width: size.width, height: size.height } });

    test("conn-bots: the button opens Slack's bots by task, under the row", async ({
      page,
    }) => {
      await open(page, "bots");
      await expect(status(page)).toHaveText("Connected · Acme");
      await bots(page, "slack").click();
      for (const [bot, task] of [
        ["Reviewer", "Web app"],
        ["Support", "Web app"],
        ["Release notes", "Docs site"],
      ])
        await expect(
          slack(page).getByRole("button", {
            name: new RegExp(`^${bot}.*${task}$`, "u"),
          }),
        ).toBeVisible();
      await expectFits(page);
      await picture(page, `conn-bots-${size.name}`);
      await bots(page, "slack").click();
      await expect(slack(page).getByRole("list")).toHaveCount(0);
    });

    test("every connector's row has the same button of bots in the same place", async ({
      page,
    }) => {
      await open(page, "all");
      const places: number[] = [];
      // GitHub's stands beside "Add account", which no other row has.
      await expect(bots(page, "github")).toBeVisible();
      for (const id of ["slack", "sentry", "webhook"]) {
        await expect(bots(page, id)).toBeVisible();
        const box = await bots(page, id).boundingBox();
        if (box === null) throw new Error(`${id} has no button of bots`);
        places.push(Math.round(box.x + box.width));
      }
      expect(new Set(places).size).toBe(1);
      await expectFits(page);
      await picture(page, `rows-${size.name}`);
      for (const id of ["github", "slack", "sentry", "webhook"])
        await bots(page, id).click();
      await expectFits(page);
      await page.screenshot({
        path: test.info().outputPath(`rows-open-${size.name}.png`),
        animations: "disabled",
        fullPage: true,
      });
    });

    test("conn-menu: what Slack's ⋯ holds", async ({ page }) => {
      await open(page, "menu");
      await expect(status(page)).toHaveText("Connected · Acme");
      await more(page).click();
      await expect(page.getByRole("menuitem")).toHaveText([
        "Add a bot to Slack",
        "Disconnect for Acme Team",
      ]);
      await expectFits(page);
      await picture(page, `conn-menu-${size.name}`);
      await item(page, "Add a bot to Slack").press("ArrowRight");
      await expect(page.getByRole("menu")).toHaveCount(2);
      await expect(item(page, "Triage")).toBeVisible();
      await expectFits(page);
      await picture(page, `conn-menu-pick-${size.name}`);
    });

    test("conn-pick: the open task's bots that aren't in Slack", async ({
      page,
    }) => {
      await open(page, "adding");
      await add(page).click();
      await expect(page.getByRole("menu").getByText("Web app")).toBeVisible();
      await expect(page.getByRole("menuitem")).toHaveText([
        "Reviewer",
        "Support",
      ]);
      await expectFits(page);
      await picture(page, `conn-pick-${size.name}`);
    });

    test("conn-after: connected with no bot yet", async ({ page }) => {
      await open(page, "adding");
      await expect(status(page)).toHaveText("Connected · Acme · No bots yet");
      await expect(add(page)).toBeVisible();
      const box = async (target: Locator) => {
        const bounds = await target.boundingBox();
        if (bounds === null) throw new Error("not drawn");
        return { ...bounds, middle: bounds.y + bounds.height / 2 };
      };
      const button = await box(add(page));
      const menu = await box(more(page));
      const line = await box(status(page));
      if (size.name === "phone") {
        const name = await box(slack(page).locator("[data-connector-name]"));
        expect(Math.abs(menu.middle - name.middle)).toBeLessThan(2);
        expect(button.y).toBeGreaterThanOrEqual(line.y + line.height);
      } else {
        expect(Math.abs(button.middle - menu.middle)).toBeLessThan(2);
        expect(Math.abs(button.middle - line.middle)).toBeLessThan(24);
      }
      await expectFits(page);
      await picture(page, `conn-after-${size.name}`);
    });

    test("conn-disconnect: it asks first and names the bots", async ({
      page,
    }) => {
      await open(page, "bots");
      await expect(status(page)).toHaveText("Connected · Acme");
      await more(page).click();
      await item(page, "Disconnect for Acme Team").click();
      const dialog = page.getByRole("alertdialog").or(page.getByRole("dialog"));
      await expect(dialog).toContainText("Disconnect Slack?");
      await expect(dialog).toContainText(
        "Reviewer, Support and Release notes leave Slack. Added again, they start with no channels.",
      );
      for (const name of ["Cancel", "Disconnect"])
        await expect(
          dialog.getByRole("button", { name, exact: true }),
        ).toBeVisible();
      await expect(page.locator('[role="menu"]')).toHaveCount(0);
      await expectFits(page);
      await picture(page, `conn-disconnect-${size.name}`);
    });

    test("the row that waits for the workspace's admins", async ({ page }) => {
      await open(page, "waiting");
      await expect(slack(page)).toContainText("Waiting for a Slack admin");
      for (const name of ["Copy message", "Finish in Slack", "Cancel"])
        await expect(
          slack(page).getByRole("button", { name, exact: true }),
        ).toBeVisible();
      await expectFits(page);
      await picture(page, `conn-waiting-${size.name}`);
      await more(page).click();
      await expect(page.getByRole("menuitem")).toHaveText([
        "It was turned down",
        "Cancel",
      ]);
      await expectFits(page);
      await picture(page, `conn-waiting-menu-${size.name}`);
    });

    test("fail-rows: the person who connected Slack left", async ({ page }) => {
      await open(page, "left");
      await expect(status(page)).toContainText("Connected · Acme");
      await expect(slack(page)).toContainText("Slack approval ended");
      await expect(
        slack(page).getByRole("button", {
          name: "Reconnect",
          exact: true,
        }),
      ).toBeVisible();
      await expect(more(page)).toBeVisible();
      await expect(add(page)).toHaveCount(0);
      await expectFits(page);
      await picture(page, `fail-rows-left-${size.name}`);
    });

    test("conn-teammate: a person who can only view opens the bots and changes nothing", async ({
      page,
    }) => {
      await open(page, "bots&role=viewer");
      await expect(status(page)).toHaveText("Connected · Acme");
      await expect(slack(page).getByRole("button")).toHaveText(["3 bots"]);
      await expect(
        page.getByRole("button", { name: /^More for /u }),
      ).toHaveCount(0);
      await expect(
        page.getByRole("button", { name: "Add custom" }),
      ).toHaveCount(0);
      await expectFits(page);
      await picture(page, `conn-teammate-${size.name}`);
    });

    test("app-listening-limit: the paused bot's row says so", async ({
      page,
    }) => {
      await page.goto(`${fixture("task-panel-bot-row")}?paused`);
      const row = (chatId: string): Locator =>
        page.locator(
          `[data-testid="task-panel-bot-row"][data-chat-id="${chatId}"]`,
        );
      const paused = row("bot-row-idle");
      await expect(paused).toContainText("Slack paused", { timeout: 30_000 });
      await expect(paused).toContainText("Idle");
      await expect(row("bot-row-working")).toBeVisible();
      // The row also lays its marks out out of sight, to measure them.
      await expect(
        page.getByText("Slack paused").filter({ visible: true }),
      ).toHaveCount(1);
      await expectFits(page);
      await picture(page, `app-listening-limit-${size.name}`);
    });
  });
}
