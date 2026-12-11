import { expect, test, type Locator, type Page } from "@playwright/test";

import { fixture, nextFrames } from "./support/fixtures.ts";

// A person's own bubble in a bot's chat, with its editor open: on a phone the
// editor takes the whole column and the line under it must stay inside the
// screen with Cancel and Send in reach; on a wide screen the editor is no
// wider than a bubble may be. Widths are the claim, so a real browser.

const EDITOR = "[data-courier-user-message-editor]";
const NOTE = "Sending replaces this and clears the 3 messages after it.";

async function openEditor(page: Page): Promise<void> {
  await page.goto(`${fixture("courier-edit-own-message")}?after=3`);
  await expect(page.locator(EDITOR)).toBeVisible();
  await expect(page.getByText(NOTE)).toBeVisible();
  await nextFrames(page, 3);
}

async function box(target: Locator) {
  const found = await target.boundingBox();
  if (found === null) throw new Error("the element has no box");
  return found;
}

for (const width of [360, 390] as const) {
  test.describe(`phone ${String(width)} wide`, () => {
    test.use({
      viewport: { width, height: 640 },
      isMobile: true,
      hasTouch: true,
      deviceScaleFactor: 1,
    });

    test("the editor and its line stay inside the screen, and Cancel and Send are in full view", async ({
      page,
    }) => {
      await openEditor(page);

      const editor = await box(page.locator(EDITOR));
      const note = await box(page.getByText(NOTE));
      expect(editor.x).toBeGreaterThanOrEqual(0);
      expect(editor.x + editor.width).toBeLessThanOrEqual(width);
      expect(note.x).toBeGreaterThanOrEqual(0);
      expect(note.x + note.width).toBeLessThanOrEqual(width);
      expect(
        await page.evaluate(
          () =>
            document.documentElement.scrollWidth <=
            document.documentElement.clientWidth,
        ),
      ).toBe(true);

      for (const name of ["Cancel", "Send edit"]) {
        const button = page.getByRole("button", { name });
        await expect(button).toBeVisible();
        const found = await box(button);
        expect(found.x).toBeGreaterThanOrEqual(0);
        expect(found.x + found.width).toBeLessThanOrEqual(width);
        // Not clipped by the editor around it.
        expect(found.x).toBeGreaterThanOrEqual(editor.x);
        expect(found.x + found.width).toBeLessThanOrEqual(
          editor.x + editor.width,
        );
      }
    });
  });
}

test.describe("desktop", () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  test("the editor is no wider than the bubble column", async ({ page }) => {
    await openEditor(page);

    const column = await box(page.getByTestId("conversation-column"));
    const editorFrame = await box(page.locator(`${EDITOR} > div`).first());
    expect(editorFrame.width).toBeLessThanOrEqual(column.width * 0.86 + 1);
    expect(editorFrame.width).toBeGreaterThan(0);
  });
});
