import { expect, test, type Page } from "@playwright/test";
import { fixture } from "./support/fixtures.ts";

declare global {
  interface Window {
    readPlainEdit: () => { saved: string; model: string | undefined };
  }
}

async function openNotes(page: Page, mode: "split" | "unified") {
  await page.goto(fixture("diff-edit-focus") + "?blank&" + mode);
  const editor = page.locator('diffs-container [contenteditable="true"]');
  const rows =
    '[data-content] > [data-line]:not([data-line-type="change-deletion"])';
  const side = mode === "split" ? "[data-additions] " : "";
  await page.locator(side + rows + '[data-line="2"]').click();
  await expect(editor).toBeFocused();
  return editor;
}

async function expectSaved(page: Page, text: string) {
  await expect
    .poll(() => page.evaluate(() => window.readPlainEdit()))
    .toEqual({ saved: text, model: text });
}

for (const mode of ["split", "unified"] as const) {
  test(`emptying a ${mode} plain text diff keeps typing and undo after autosave`, async ({
    page,
  }) => {
    const editor = await openNotes(page, mode);
    const rows = editor.locator(
      ':scope > [data-line]:not([data-line-type="change-deletion"])',
    );
    await page.keyboard.press("ControlOrMeta+a");
    await page.keyboard.press("Backspace");
    await expectSaved(page, "");
    await expect(editor).toBeFocused();
    await expect(rows).toHaveCount(1);
    await page.keyboard.type("x");
    await expectSaved(page, "x");
    await expect(rows).toHaveText(["x"]);
    await page.keyboard.press("ControlOrMeta+z");
    await expectSaved(page, "");
    await page.keyboard.press("ControlOrMeta+z");
    await expectSaved(page, "alpha\n\nbeta");
    await expect(rows).toHaveText(["alpha", "", "beta"]);
  });
}

test("an interrupted diff repaint keeps the attached editor and its history", async ({
  page,
}) => {
  const editor = await openNotes(page, "split");
  const failed = page.waitForEvent(
    "console",
    (msg) =>
      msg.type() === "error" && msg.text().includes("interrupted diff repaint"),
  );
  await editor.evaluate((element) => {
    Object.defineProperty(element, "innerHTML", {
      configurable: true,
      set() {
        Reflect.deleteProperty(element, "innerHTML");
        throw new Error("interrupted diff repaint");
      },
    });
  });
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.type("x");
  await failed;
  await expect(editor).toBeFocused();
  await page.keyboard.press("Enter");
  await expectSaved(page, "x\n");
  await page.keyboard.press("ControlOrMeta+z");
  await expectSaved(page, "x");
  await page.keyboard.press("ControlOrMeta+z");
  await expectSaved(page, "alpha\n\nbeta");
});
