import { expect, test, type Locator, type Page } from "@playwright/test";

import { fixture, nextFrames } from "./support/fixtures.ts";

// A bot's own Slack app in the Channels tab, in each shape its row takes, in the
// dialog and in the phone's sheet: the row fits and its last control stands at
// the row's right edge. A picture of each is saved with the test's output path.

const BOT_ID = "bot-row-idle";

/** The control at the row's right end: its "⋯", or its ✕ by what it does. */
type LastControl = "More for Slack" | "Cancel" | "Dismiss";

const STATES: ReadonlyArray<{
  readonly name: string;
  readonly shows: string;
  readonly last: LastControl;
}> = [
  {
    name: "app_limit",
    shows: "This workspace has reached Slack's app limit.",
    last: "Dismiss",
  },
  { name: "creating", shows: "Adding @", last: "Cancel" },
  { name: "waiting", shows: "Waiting for approval", last: "Cancel" },
  { name: "install", shows: "Install in Slack", last: "Dismiss" },
  { name: "connected", shows: "@Relay Check", last: "More for Slack" },
];

async function openChannels(page: Page, state: string): Promise<Locator> {
  await page.goto(
    `${fixture("task-panel-bot-row")}?settings-dialog&theme=dark&settings-channels=one&settings-mentions=linear&settings-slack-app=${state}`,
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

function lastControl(dialog: Locator, last: LastControl): Locator {
  return dialog
    .getByRole("region", { name: "Channels" })
    .getByRole("button", { name: last, exact: true });
}

/**
 * The row `last` is in is no taller than `limit`, nothing in it spills or
 * covers the words, and `last` stands at its right edge.
 */
async function expectRowFits(last: Locator, limit: number): Promise<void> {
  const sizes = await last.evaluate((control) => {
    const row = control.closest("div.grid");
    const words = row?.querySelector('[role="status"]');
    if (!row || !words) return null;
    const box = row.getBoundingClientRect();
    const controls = Array.from(row.querySelectorAll("button"));
    const line = words.getBoundingClientRect();
    return {
      height: box.height,
      overflow: row.scrollWidth - row.clientWidth,
      gap: box.right - control.getBoundingClientRect().right,
      // A control beside the words starts where they end.
      covered: Math.max(
        0,
        ...controls
          .map((button) => button.getBoundingClientRect())
          .filter((other) => other.top < line.bottom && other.bottom > line.top)
          .map((other) => line.right - other.left),
      ),
    };
  });
  expect(sizes).not.toBeNull();
  // The phone's "⋯" reaches 2px past its row, around an icon inside it.
  expect(sizes?.overflow).toBeLessThanOrEqual(2);
  expect(sizes?.gap).toBeLessThanOrEqual(14);
  expect(sizes?.covered).toBeLessThanOrEqual(1);
  expect(sizes?.height).toBeLessThanOrEqual(limit);
}

async function removeFromSlack(page: Page, dialog: Locator): Promise<Locator> {
  await lastControl(dialog, "More for Slack").click();
  // A menu in the dialog, a sheet on a phone.
  await page
    .getByRole("menuitem", { name: "Remove from Slack" })
    .or(page.getByRole("button", { name: "Remove from Slack" }))
    .click();
  return page.getByTestId("confirm-destructive-dialog");
}

for (const form of [
  // A long line beside its button takes two.
  { width: 1280, height: 800, label: "dialog", rowLimit: 92 },
  // A phone puts the words' buttons on a line of their own.
  { width: 390, height: 844, label: "sheet", rowLimit: 132 },
]) {
  test.describe(`a bot's own Slack app in the ${form.label}`, () => {
    test.use({
      viewport: { width: form.width, height: form.height },
      colorScheme: "dark",
    });

    for (const state of STATES) {
      test(`fits its row while ${state.name}`, async ({ page }, testInfo) => {
        const dialog = await openChannels(page, state.name);
        const last = lastControl(dialog, state.last);
        await expect(last).toBeVisible();
        await expect(dialog.getByText(state.shows)).toBeVisible();
        await nextFrames(page, 6);

        const path = testInfo.outputPath(`${form.label}-${state.name}.png`);
        await page.screenshot({ path });

        await expectRowFits(last, form.rowLimit);
      });
    }

    test("is a tile to add while the bot has no app", async ({
      page,
    }, testInfo) => {
      const dialog = await openChannels(page, "none");
      const channels = dialog.getByRole("region", { name: "Channels" });
      await expect(
        channels.getByRole("button", { name: "Add to Slack" }),
      ).toBeVisible();
      await expect(lastControl(dialog, "More for Slack")).toHaveCount(0);
      await page.screenshot({
        path: testInfo.outputPath(`${form.label}-none.png`),
      });
    });

    // The page's server answers none of these writes.
    test("fits its row after Add to Slack fails", async ({
      page,
    }, testInfo) => {
      const dialog = await openChannels(page, "none");
      const channels = dialog.getByRole("region", { name: "Channels" });
      await channels.getByRole("button", { name: "Add to Slack" }).click();
      await expect(dialog.getByText("Couldn't connect.")).toBeVisible();
      await nextFrames(page, 6);
      await page.screenshot({
        path: testInfo.outputPath(`${form.label}-connect_failed.png`),
      });
      await expectRowFits(lastControl(dialog, "Dismiss"), form.rowLimit);
    });

    test("fits its row after a removal fails", async ({ page }, testInfo) => {
      const dialog = await openChannels(page, "connected");
      const question = await removeFromSlack(page, dialog);
      await question.getByRole("button", { name: "Remove" }).click();
      await expect(
        dialog.getByText("Couldn't remove it. Try again."),
      ).toBeVisible();
      await expect(question).toBeHidden();
      await nextFrames(page, 6);
      await page.screenshot({
        path: testInfo.outputPath(`${form.label}-remove_failed.png`),
      });
      await expectRowFits(lastControl(dialog, "More for Slack"), form.rowLimit);
    });

    const ends: ReadonlyArray<[string, LastControl]> = [
      ["creating", "Cancel"],
      ["waiting", "Cancel"],
      ["install", "Dismiss"],
    ];
    for (const [from, end] of ends) {
      test(`fits its row after a Cancel fails from ${from}`, async ({
        page,
      }, testInfo) => {
        const dialog = await openChannels(page, from);
        await lastControl(dialog, end).click();
        const cancel = lastControl(dialog, "Cancel");
        await expect(
          dialog.getByText("Couldn't cancel. Try again."),
        ).toBeVisible();
        await expect(cancel).toBeEnabled();
        await nextFrames(page, 6);
        await page.screenshot({
          path: testInfo.outputPath(`${form.label}-${from}-cancel_failed.png`),
        });
        await expectRowFits(cancel, form.rowLimit);
      });
    }

    test("asks before it removes, and stays in Slack", async ({
      page,
    }, testInfo) => {
      const dialog = await openChannels(page, "connected");
      const question = await removeFromSlack(page, dialog);
      await expect(question).toContainText("Remove @Relay Check from Slack?");
      await nextFrames(page, 6);
      await page.screenshot({
        path: testInfo.outputPath(`${form.label}-remove.png`),
      });
      await question.getByRole("button", { name: "Cancel" }).click();
      await expect(question).toBeHidden();
      await expect(lastControl(dialog, "More for Slack")).toBeVisible();
    });
  });
}

test("a failed Cancel beside Install fits a 360-wide phone", async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 360, height: 800 });
  const dialog = await openChannels(page, "install");
  await lastControl(dialog, "Dismiss").click();
  const cancel = lastControl(dialog, "Cancel");
  const line = dialog.getByText("Couldn't cancel. Try again.");
  await expect(line).toBeVisible();
  await nextFrames(page, 6);
  await page.screenshot({
    path: testInfo.outputPath("sheet-360-cancel_failed.png"),
  });
  const cut = await line.evaluate(
    (element) => element.scrollWidth - element.clientWidth,
  );
  expect(cut).toBeLessThanOrEqual(0);
  await expectRowFits(cancel, 132);
});

test("a 35-letter name is whole on a 360-wide phone", async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 360, height: 800 });
  const name = "Release Readiness Reviewer Assistan";
  const dialog = await openChannels(
    page,
    `connected&settings-slack-app-name=${encodeURIComponent(name)}`,
  );
  const text = dialog.getByText(`@${name}`);
  await expect(text).toBeVisible();
  await nextFrames(page, 6);
  await page.screenshot({ path: testInfo.outputPath("sheet-long_name.png") });
  const cut = await text.evaluate(
    (element) => element.scrollWidth - element.clientWidth,
  );
  expect(cut).toBeLessThanOrEqual(0);
  const sideways = await page.evaluate(
    () => document.documentElement.scrollWidth - window.innerWidth,
  );
  expect(sideways).toBeLessThanOrEqual(0);
  await expectRowFits(lastControl(dialog, "More for Slack"), 132);
});
