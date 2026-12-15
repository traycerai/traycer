import { expect, test } from "@playwright/test";
import { fixture } from "./support/fixtures.ts";

for (const mode of ["courier", "detailed", "phone"] as const) {
  test(`${mode}: reply quote stays above the editable text`, async ({
    page,
  }) => {
    if (mode === "phone") {
      await page.setViewportSize({ width: 390, height: 800 });
    }
    await page.goto(
      `${fixture("courier-edit-reply")}${mode === "detailed" ? "?view=detailed" : ""}`,
    );
    await page.locator('[contenteditable="true"]').scrollIntoViewIfNeeded();
    const card = page.getByTestId("reply-quote-edit-card");
    const editor = page.locator('[contenteditable="true"]');
    await expect(card).toBeVisible();
    await expect(card).toContainText("First line with markdown");
    await expect(editor).toContainText("My own reply text");
    await expect(editor).not.toContainText("Second quoted line");
    const [cardBox, editorBox] = await Promise.all([
      card.boundingBox(),
      editor.boundingBox(),
    ]);
    expect(cardBox).not.toBeNull();
    expect(editorBox).not.toBeNull();
    if (cardBox === null || editorBox === null) {
      throw new Error("reply card or editor has no layout box");
    }
    expect(editorBox.y).toBeGreaterThanOrEqual(cardBox.y + cardBox.height);
    const cardText = await card.textContent();
    const editorText = await editor.textContent();
    await card.click();
    expect(
      await card.evaluate(
        (node) => node instanceof HTMLElement && node.isContentEditable,
      ),
    ).toBe(false);
    expect(
      await page.evaluate(
        () =>
          document
            .querySelector('[data-testid="reply-quote-edit-card"]')
            ?.contains(document.activeElement) ?? false,
      ),
    ).toBe(false);
    await page.keyboard.type("x");
    expect(await card.textContent()).toBe(cardText);
    expect(await editor.textContent()).toBe(editorText);
  });
}
