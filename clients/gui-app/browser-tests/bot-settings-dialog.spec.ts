import { expect, test, type Locator, type Page } from "@playwright/test";

import { fixture, nextFrames } from "./support/fixtures.ts";

// A bot has no memory and its model is changed below the composer, so its
// settings carry five fields: Name, Description, Mascot, Skills and its
// Channels, which hold who can message it. They sit one under the other with
// the form's own gap between them, in the dialog on a desktop and in the sheet
// on a phone.

const BOT_ID = "bot-row-idle";
const FIELD_GAP_PX = 16;
const HEADINGS = [
  "Name",
  "Description",
  "Mascot",
  "Skills",
  "Channels",
  "Who can message",
];

async function loadFixture(page: Page): Promise<Locator> {
  await page.goto(`${fixture("task-panel-bot-row")}?settings-dialog`);
  await page.waitForFunction("window.__botRowProbe?.ready === true");
  return page
    .locator(`[data-testid="task-panel-bot-row"][data-chat-id="${BOT_ID}"]`)
    .getByTestId(`epic-sidebar-more-${BOT_ID}`);
}

async function openSettings(page: Page): Promise<Locator> {
  await (await loadFixture(page)).click();
  await page.getByTestId(`task-panel-bot-edit-${BOT_ID}`).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  // The Channels section draws once the bot's connector settings are read.
  await expect(dialog.getByText("Not connected").first()).toBeVisible();
  await nextFrames(page, 3);
  return dialog;
}

/** The box of a field's heading (its label, or the caption over its controls). */
async function headingBox(dialog: Locator, name: string) {
  const heading = dialog
    .locator('label[data-slot="label"], span[id].font-medium')
    .filter({ hasText: new RegExp(`^${name}$`) });
  await expect(heading).toHaveCount(1);
  const box = await heading.boundingBox();
  if (box === null) throw new Error(`${name} has no layout box`);
  return box;
}

for (const viewport of [
  { width: 1200, height: 800, name: "the dialog" },
  { width: 390, height: 844, name: "the phone's sheet" },
]) {
  test.describe(`${viewport.name} at ${String(viewport.width)} px`, () => {
    test.use({ viewport: { width: viewport.width, height: viewport.height } });

    test("holds Name, Description, Mascot, Skills and Channels with who can message, in order, with no Memory", async ({
      page,
    }) => {
      const dialog = await openSettings(page);

      await expect(dialog.getByText(/memory/i)).toHaveCount(0);
      // Exactly these headings: a restored Runs on field adds another.
      await expect(
        dialog.locator('label[data-slot="label"], span[id].font-medium'),
      ).toHaveText(HEADINGS);
      const boxes = [];
      for (const name of HEADINGS) {
        boxes.push(await headingBox(dialog, name));
      }
      for (let at = 1; at < boxes.length; at += 1) {
        expect(boxes[at].y).toBeGreaterThan(boxes[at - 1].y);
      }
      await expect(dialog.getByRole("textbox")).toHaveCount(2);
      await expect(dialog.getByRole("button", { name: "Save" })).toBeEnabled();
    });

    test("draws Archive bot, Delete bot, Cancel and Save on one row inside the dialog", async ({
      page,
    }) => {
      const dialog = await openSettings(page);
      const names = ["Archive bot", "Delete bot", "Cancel", "Save"];
      for (const name of names) {
        await expect(
          dialog.getByRole("button", { name, exact: true }),
        ).toBeVisible();
      }
      const buttons = dialog
        .getByRole("button", { name: "Archive bot", exact: true })
        .or(dialog.getByRole("button", { name: "Delete bot", exact: true }))
        .or(dialog.getByRole("button", { name: "Cancel", exact: true }))
        .or(dialog.getByRole("button", { name: "Save", exact: true }));
      await expect(buttons).toHaveCount(4);
      const { dialogBox, boxes } = await buttons.evaluateAll((elements) => {
        if (elements.length !== 4) throw new Error("four buttons are required");
        const dialogElement = elements[0].closest('[role="dialog"]');
        if (dialogElement === null)
          throw new Error("the dialog has no layout box");
        const rect = (node: Element) => {
          const { x, y, width, height } = node.getBoundingClientRect();
          return { x, y, width, height };
        };
        return { dialogBox: rect(dialogElement), boxes: elements.map(rect) };
      });

      const centres = [];
      for (const box of boxes) {
        expect(box.x).toBeGreaterThanOrEqual(dialogBox.x);
        expect(box.x + box.width).toBeLessThanOrEqual(
          dialogBox.x + dialogBox.width,
        );
        expect(box.y).toBeGreaterThanOrEqual(dialogBox.y);
        expect(box.y + box.height).toBeLessThanOrEqual(
          dialogBox.y + dialogBox.height,
        );
        centres.push(box.y + box.height / 2);
      }
      expect(Math.max(...centres) - Math.min(...centres)).toBeLessThanOrEqual(
        2,
      );
      // Offered here: the bot and its chats are the viewer's, and the task has other bots.
      await expect(
        dialog.getByRole("button", { name: "Delete bot", exact: true }),
      ).toBeEnabled();
    });

    for (const closeWith of ["Cancel", "Escape"] as const) {
      test(`returns focus to the "…" pressed without focus when ${closeWith} closes it`, async ({
        page,
      }) => {
        const more = await loadFixture(page);
        const elsewhere = page
          .locator(
            `[data-testid="task-panel-bot-row"]:not([data-chat-id="${BOT_ID}"])`,
          )
          .first()
          .getByRole("button", { name: /^Bot actions for / });
        await elsewhere.focus();
        await expect(elsewhere).toBeFocused();

        // A tap in WebKit activates the button without focusing it; a
        // Playwright click would focus it in Chrome.
        await more.evaluate((element) => {
          if (element instanceof HTMLElement) {
            element.dispatchEvent(
              new PointerEvent("pointerdown", {
                bubbles: true,
                cancelable: true,
                button: 0,
                pointerType: "mouse",
              }),
            );
          }
        });
        await page.getByTestId(`task-panel-bot-edit-${BOT_ID}`).click();
        const dialog = page.getByRole("dialog");
        await expect(dialog).toBeVisible();
        // The open dialog hides the page from role queries, so the press is
        // shown to have left focus off the "…" by what holds it instead.
        await expect(dialog.locator(":focus")).toHaveCount(1);

        if (closeWith === "Cancel") {
          await dialog
            .getByRole("button", { name: "Cancel", exact: true })
            .click();
        } else {
          await page.keyboard.press("Escape");
        }
        await expect(dialog).toBeHidden();
        await expect(more).toBeFocused();
      });
    }

    test("leaves no gap between two fields bigger than the form's own", async ({
      page,
    }) => {
      const dialog = await openSettings(page);
      // The form's fields: a heading over its control, and the Channels
      // section as one field (the rows inside it keep their own gaps).
      const fields = dialog.locator(
        "div.flex.flex-col.gap-1\\.5:not(section[aria-labelledby] *):has(> label[data-slot='label']), div.flex.flex-col.gap-1\\.5:not(section[aria-labelledby] *):has(> span[id].font-medium), section[aria-labelledby]",
      );
      await expect(fields).toHaveCount(5);

      const boxes = [];
      for (let at = 0; at < 5; at += 1) {
        const box = await fields.nth(at).boundingBox();
        if (box === null) throw new Error("a field has no layout box");
        boxes.push(box);
      }
      for (let at = 1; at < boxes.length; at += 1) {
        const gap = boxes[at].y - (boxes[at - 1].y + boxes[at - 1].height);
        expect(gap).toBeGreaterThanOrEqual(0);
        expect(gap).toBeLessThanOrEqual(FIELD_GAP_PX + 1);
      }
    });
  });
}
