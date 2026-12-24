import { expect, test, type Locator, type Page } from "@playwright/test";

import { fixture, nextFrames } from "./support/fixtures.ts";

// A bot's own Slack app in the Channels tab, in each shape its row takes, in the
// dialog and in the phone's sheet: the row fits, on one line in the dialog, and
// its last control stands at the row's right edge. A picture of each is saved with the
// test's output path.

const BOT_ID = "bot-row-idle";

type LastControl = "switch" | "cancel";

const STATES: ReadonlyArray<{
  readonly name: string;
  readonly shows: string | null;
  readonly last: LastControl;
}> = [
  { name: "none", shows: null, last: "switch" },
  {
    name: "app_limit",
    shows: "This workspace has reached Slack's app limit.",
    last: "switch",
  },
  { name: "creating", shows: null, last: "cancel" },
  { name: "waiting", shows: "Waiting for approval in Slack", last: "cancel" },
  { name: "install", shows: "Install in Slack", last: "cancel" },
  { name: "connected", shows: "@Relay Check", last: "switch" },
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
  const dialog = page.getByRole("dialog", { name: "Chat settings" });
  await dialog.getByRole("tab", { name: "Channels" }).click();
  return dialog;
}

function lastControl(dialog: Locator, last: LastControl): Locator {
  return last === "switch"
    ? dialog.getByRole("switch", { name: "Slack" })
    : dialog
        .getByRole("region", { name: "Channels" })
        .getByRole("button", { name: "Cancel" });
}

/** The row is no taller than `limit` and `last` stands at its right edge. */
async function expectRowFits(last: Locator, limit: number): Promise<void> {
  const sizes = await last.evaluate((control) => {
    const list = control.closest(".divide-y");
    const row = list?.firstElementChild;
    if (!row) return null;
    const box = row.getBoundingClientRect();
    const cell = control.parentElement;
    if (!cell) return null;
    const cellLeft = cell.getBoundingClientRect().left;
    return {
      height: box.height,
      overflow: row.scrollWidth - row.clientWidth,
      gap: box.right - control.getBoundingClientRect().right,
      // Content that does not fit spills left, over the row's name.
      spill: Math.max(
        ...Array.from(
          cell.querySelectorAll("*"),
          (part) => cellLeft - part.getBoundingClientRect().left,
        ),
      ),
    };
  });
  expect(sizes).not.toBeNull();
  expect(sizes?.overflow).toBeLessThanOrEqual(0);
  expect(sizes?.gap).toBeLessThanOrEqual(14);
  expect(sizes?.spill).toBeLessThanOrEqual(1);
  expect(sizes?.height).toBeLessThanOrEqual(limit);
}

for (const form of [
  { width: 1280, height: 800, label: "dialog", rowLimit: 56 },
  { width: 390, height: 844, label: "sheet", rowLimit: 88 },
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
        if (state.shows !== null)
          await expect(dialog.getByText(state.shows)).toBeVisible();
        await nextFrames(page, 6);

        const path = testInfo.outputPath(`${form.label}-${state.name}.png`);
        await page.screenshot({ path });

        await expectRowFits(last, form.rowLimit);
      });
    }

    for (const failure of [
      { from: "none", line: "Couldn't connect. Try again.", on: false },
      {
        from: "connected",
        line: "Couldn't disconnect. Try again.",
        on: true,
      },
    ]) {
      // The page's server answers neither write.
      test(`fits its row after a press fails from ${failure.from}`, async ({
        page,
      }, testInfo) => {
        const dialog = await openChannels(page, failure.from);
        const control = dialog.getByRole("switch", { name: "Slack" });
        await control.click();
        if (failure.on)
          await page
            .getByTestId("confirm-destructive-dialog")
            .getByRole("button", { name: "Disconnect" })
            .click();
        await expect(dialog.getByText(failure.line)).toBeVisible();
        await expect(control).toBeChecked({ checked: failure.on });
        await nextFrames(page, 6);
        await page.screenshot({
          path: testInfo.outputPath(
            `${form.label}-${failure.on ? "disconnect" : "connect"}_failed.png`,
          ),
        });
        // On a phone the line takes one more under the name and the button.
        await expectRowFits(control, form.rowLimit + (failure.on ? 24 : 0));
      });
    }

    // The page's server does not answer this write either.
    for (const from of ["creating", "waiting", "install"]) {
      test(`fits its row after a Cancel fails from ${from}`, async ({
        page,
      }, testInfo) => {
        const dialog = await openChannels(page, from);
        const cancel = lastControl(dialog, "cancel");
        await cancel.click();
        await expect(
          dialog.getByText("Couldn't disconnect. Try again."),
        ).toBeVisible();
        await expect(cancel).toBeEnabled();
        await nextFrames(page, 6);
        await page.screenshot({
          path: testInfo.outputPath(`${form.label}-${from}-cancel_failed.png`),
        });
        await expectRowFits(cancel, form.rowLimit);
      });
    }

    test("asks before it disconnects, and stays on", async ({
      page,
    }, testInfo) => {
      const dialog = await openChannels(page, "connected");
      await dialog.getByRole("switch", { name: "Slack" }).click();
      const question = page.getByTestId("confirm-destructive-dialog");
      await expect(question).toContainText("Disconnect Slack?");
      await nextFrames(page, 6);
      await page.screenshot({
        path: testInfo.outputPath(`${form.label}-disconnect.png`),
      });
      await question.getByRole("button", { name: "Cancel" }).click();
      await expect(question).toBeHidden();
      await expect(dialog.getByRole("switch", { name: "Slack" })).toBeChecked();
    });
  });
}

test("a failed Cancel beside Install fits a 360-wide phone", async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 360, height: 800 });
  const dialog = await openChannels(page, "install");
  const cancel = lastControl(dialog, "cancel");
  await cancel.click();
  const line = dialog.getByText("Couldn't disconnect. Try again.");
  await expect(line).toBeVisible();
  await nextFrames(page, 6);
  await page.screenshot({
    path: testInfo.outputPath("sheet-360-cancel_failed.png"),
  });
  const cut = await line.evaluate(
    (element) => element.scrollWidth - element.clientWidth,
  );
  expect(cut).toBeLessThanOrEqual(0);
  // Three lines of the error over the button.
  await expectRowFits(cancel, 102);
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
  await expectRowFits(dialog.getByRole("switch", { name: "Slack" }), 112);
});
