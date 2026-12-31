import { expect, test, type Locator, type Page } from "@playwright/test";

import { fixture } from "./support/fixtures.ts";

// Which of the layers on a page hears one Escape. A layer that has closed stays
// in the page while it fades out, and Chromium lets React draw between two
// listeners of one real key press; jsdom shows neither.

interface LayersProbeWindow extends Window {
  __dialogHeard?: number;
}

function layers(page: Page, slot: string): Locator {
  return page.locator(`[data-slot="${slot}"]`);
}

/** Keeps a closed layer of that kind in its fade, so it is there at the key. */
async function holdFade(page: Page, slot: string): Promise<void> {
  await page.addStyleTag({
    content: `[data-slot="${slot}"][data-state="closed"] { animation-duration: 600s !important; }`,
  });
}

function dialogHeard(page: Page): Promise<number> {
  return page.evaluate(() => (window as LayersProbeWindow).__dialogHeard ?? 0);
}

test.beforeEach(async ({ page }) => {
  await page.goto(fixture("escape-layers"));
});

test("an Escape closes the open menu under a label that is fading out", async ({
  page,
}) => {
  await holdFade(page, "tooltip-content");
  await page.getByRole("button", { name: "Open menu" }).click();
  const menu = layers(page, "dropdown-menu-content");
  await expect(menu).toHaveAttribute("data-state", "open");
  await page.getByRole("button", { name: "Labelled" }).hover();
  const label = layers(page, "tooltip-content");
  await expect(label).toHaveCount(1);
  // In steps: one move from the button is taken as still on the way to it.
  await page.mouse.move(600, 500, { steps: 10 });
  await expect(label).toHaveAttribute("data-state", "closed");

  await page.keyboard.press("Escape");

  await expect(menu).toHaveCount(0);
});

test("one Escape closes only the popover that opened with its dialog, which is not told of it, and the next the dialog", async ({
  page,
}) => {
  await page
    .getByRole("button", { name: "Open a dialog with its popover" })
    .click();
  const dialog = layers(page, "dialog-content");
  const popover = layers(page, "popover-content");
  await expect(popover).toHaveAttribute("data-state", "open");

  await page.keyboard.press("Escape");

  await expect(popover).toHaveCount(0);
  await expect(dialog).toHaveAttribute("data-state", "open");
  expect(await dialogHeard(page)).toBe(0);

  await page.keyboard.press("Escape");

  await expect(dialog).toHaveCount(0);
  expect(await dialogHeard(page)).toBe(1);
});

test("one Escape closes each of two dialogs, the lower one while the upper one still fades out", async ({
  page,
}) => {
  await holdFade(page, "dialog-content");
  await page
    .getByRole("button", { name: "Open a dialog", exact: true })
    .click();
  await page.getByRole("button", { name: "Open another" }).click();
  const lower = layers(page, "dialog-content").filter({ hasText: "Alpha" });
  const upper = layers(page, "dialog-content").filter({ hasText: "Beta" });
  await expect(upper).toHaveAttribute("data-state", "open");

  await page.keyboard.press("Escape");

  await expect(upper).toHaveAttribute("data-state", "closed");
  await expect(lower).toHaveAttribute("data-state", "open");

  await page.keyboard.press("Escape");

  await expect(lower).toHaveAttribute("data-state", "closed");
});

test("an Escape steps a chat back beside a migrating task, a label there still fading out", async ({
  page,
}) => {
  await holdFade(page, "tooltip-content");
  // By key throughout: after a mouse press, focus opens no label.
  await page.getByRole("button", { name: "Migrate a task" }).press("Enter");
  await expect(layers(page, "dialog-content")).toHaveAttribute(
    "data-state",
    "open",
  );
  await page.getByRole("button", { name: "Chat tool" }).focus();
  const label = layers(page, "tooltip-content");
  await expect(label).toHaveCount(1);
  await page.keyboard.press("Tab");
  await expect(label).toHaveAttribute("data-state", "closed");
  const conversation = page.getByTestId("subagent-chat-view");
  await expect(conversation.locator(":focus")).toHaveCount(1);

  await page.keyboard.press("Escape");

  await expect(conversation).toHaveCount(0);
});

test.describe("at a phone's width", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  // What the drawer makes inert keeps its layers mounted, out of the reader's
  // reach.
  for (const task of [
    { while: "with no task window", isMoving: false },
    { while: "while a task is being moved", isMoving: true },
  ])
    test(`an Escape closes the drawer and not the popover behind it, and the next the popover, ${task.while}`, async ({
      page,
    }) => {
      if (task.isMoving) {
        await page.getByRole("button", { name: "Move the task" }).click();
      }
      await page.getByRole("button", { name: "Resources" }).click();
      const popover = layers(page, "popover-content");
      await expect(popover).toHaveAttribute("data-state", "open");
      await page
        .getByRole("button", { name: "Open the drawer" })
        .press("Enter");
      const drawer = page.getByTestId("mobile-nav-drawer");
      await expect(drawer).toHaveAttribute("aria-modal", "true");

      await page.keyboard.press("Escape");

      await expect(drawer).toHaveAttribute("aria-modal", "false");
      await expect(popover).toHaveAttribute("data-state", "open");

      await page.keyboard.press("Escape");

      await expect(popover).toHaveCount(0);
    });

  test("one Escape closes a sheet that has gone inert while open", async ({
    page,
  }) => {
    await page.getByRole("button", { name: "Open a sheet" }).click();
    const sheet = layers(page, "sheet-content");
    await expect(sheet).toHaveAttribute("data-state", "open");
    await page.getByRole("button", { name: "Repoint the task" }).click();
    await expect(sheet).toHaveJSProperty("inert", true);

    await page.keyboard.press("Escape");

    await expect(sheet).toHaveCount(0);
  });
});
