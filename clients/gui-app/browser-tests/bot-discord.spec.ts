import { expect, test, type Locator, type Page } from "@playwright/test";

import { fixture, nextFrames } from "./support/fixtures.ts";

// A bot in Discord in the Channels tab, in each shape its rows take, in the
// dialog and in the phone's sheet: nothing spills out of a row or covers its
// line. A picture of each is saved with the test's output path.

const BOT_ID = "bot-row-idle";

/** The control at a row's right end: its "⋯", its ✕, or the one button. */
type LastControl = "More for Discord" | "Cancel" | "Retry";

/** `last` is null for a row that is only waiting, with nothing to press. */
const SCENES: ReadonlyArray<{
  readonly scene: string;
  readonly shows: string;
  readonly rows: number;
  readonly last: LastControl | null;
}> = [
  { scene: "on", shows: "Acme HQ", rows: 1, last: "More for Discord" },
  {
    scene: "on-two",
    shows: "Acme Community",
    rows: 2,
    last: "More for Discord",
  },
  {
    scene: "admin",
    shows: "Waiting for a server admin",
    rows: 1,
    last: "Cancel",
  },
  { scene: "adding", shows: "Adding @", rows: 1, last: null },
  { scene: "removing", shows: "Removing @", rows: 1, last: null },
  { scene: "name-taken", shows: "already has @", rows: 1, last: "Cancel" },
  { scene: "full", shows: "250 roles", rows: 1, last: "Cancel" },
  { scene: "permission", shows: "Allow in Discord", rows: 1, last: "Cancel" },
  {
    scene: "removed",
    shows: "Removed from Acme HQ",
    rows: 1,
    last: "More for Discord",
  },
  {
    scene: "reconnecting",
    shows: "Reconnecting since",
    rows: 1,
    last: "More for Discord",
  },
  { scene: "unread", shows: "Couldn't load Discord.", rows: 1, last: "Retry" },
];

async function openChannels(page: Page, scene: string): Promise<Locator> {
  await page.goto(
    `${fixture("task-panel-bot-row")}?settings-dialog&theme=dark&settings-channels=one&settings-mentions=linear&settings-discord=${scene}`,
  );
  await page.waitForFunction("window.__botRowProbe?.ready === true");
  await page
    .locator(`[data-testid="task-panel-bot-row"][data-chat-id="${BOT_ID}"]`)
    .getByTestId(`epic-sidebar-more-${BOT_ID}`)
    .click();
  await page.getByTestId(`task-panel-bot-edit-${BOT_ID}`).click();
  const dialog = page.getByRole("dialog", { name: "Release helper settings" });
  await dialog.getByRole("tab", { name: "Channels" }).click();
  return dialog;
}

/** The rows, not the tile that adds the first one. */
function discordRows(dialog: Locator): Locator {
  return dialog.locator('div[data-service="discord"]');
}

/**
 * Nothing in the row spills out of it or covers its line, the line is whole,
 * and `last` stands at the row's right edge.
 */
async function expectRowFits(
  row: Locator,
  last: LastControl | null,
): Promise<void> {
  const sizes = await row.evaluate((element) => {
    const words = element.querySelector('[role="status"]');
    if (!words) return null;
    const box = element.getBoundingClientRect();
    const controls = Array.from(element.querySelectorAll("button, input")).map(
      (control) => control.getBoundingClientRect(),
    );
    const line = words.getBoundingClientRect();
    return {
      overflow: element.scrollWidth - element.clientWidth,
      cut: words.scrollWidth - words.clientWidth,
      outside: Math.max(
        0,
        ...controls.map((other) =>
          Math.max(other.right - box.right, box.left - other.left),
        ),
      ),
      // A control beside the words starts where they end. The name's button,
      // which covers the whole row, is meant to lie over them.
      covered: Math.max(
        0,
        ...controls
          .filter((other) => other.left > line.left)
          .filter((other) => other.top < line.bottom && other.bottom > line.top)
          .map((other) => line.right - other.left),
      ),
    };
  });
  expect(sizes).not.toBeNull();
  // The phone's "⋯" reaches 2px past its row, around an icon inside it.
  expect(sizes?.overflow).toBeLessThanOrEqual(2);
  expect(sizes?.outside).toBeLessThanOrEqual(2);
  expect(sizes?.cut).toBeLessThanOrEqual(0);
  expect(sizes?.covered).toBeLessThanOrEqual(1);
  if (last === null) return;
  const gap = await row
    .getByRole("button", { name: last, exact: true })
    .evaluate((control) => {
      const box = control.closest("div.grid")?.getBoundingClientRect();
      return box ? box.right - control.getBoundingClientRect().right : null;
    });
  expect(gap).not.toBeNull();
  expect(gap).toBeLessThanOrEqual(14);
}

for (const form of [
  { width: 1280, height: 800, label: "dialog" },
  { width: 390, height: 844, label: "sheet" },
]) {
  test.describe(`a bot in Discord in the ${form.label}`, () => {
    test.use({
      viewport: { width: form.width, height: form.height },
      colorScheme: "dark",
    });

    for (const { scene, shows, rows, last } of SCENES) {
      test(`fits its row while ${scene}`, async ({ page }, testInfo) => {
        const dialog = await openChannels(page, scene);
        await expect(discordRows(dialog)).toHaveCount(rows);
        await expect(dialog.getByText(shows).first()).toBeVisible();
        await nextFrames(page, 6);
        await page.screenshot({
          path: testInfo.outputPath(`${form.label}-${scene}.png`),
        });

        for (const row of await discordRows(dialog).all()) {
          await expectRowFits(row, last);
        }
      });
    }

    test("fits its row while the person is on Discord's page", async ({
      page,
    }, testInfo) => {
      const dialog = await openChannels(page, "off");
      await dialog.getByRole("button", { name: "Add", exact: true }).click();
      await dialog.getByRole("button", { name: "Add to Discord" }).click();
      await expect(
        dialog.getByText("Finish connecting in your browser"),
      ).toBeVisible();
      await expect(
        dialog.getByRole("button", { name: "Open the page again" }),
      ).toBeVisible();
      // The way out of a stuck trip is there once the page has opened.
      await expect(
        dialog.getByRole("button", { name: "Having trouble?" }),
      ).toBeVisible();
      await nextFrames(page, 6);
      await page.screenshot({
        path: testInfo.outputPath(`${form.label}-waiting.png`),
      });

      await expectRowFits(discordRows(dialog), "Cancel");
    });
  });
}
