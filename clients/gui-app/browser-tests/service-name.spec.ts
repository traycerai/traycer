import {
  expect,
  test,
  type Locator,
  type Page,
  type TestInfo,
} from "@playwright/test";
import { boxOf, fixture } from "./support/fixtures.ts";

const SIZES = [
  { name: "1280", width: 1280, height: 800 },
  { name: "390", width: 390, height: 844 },
] as const;

async function openChannels(page: Page): Promise<Locator> {
  const phone = page.viewportSize()?.width === 390;
  await page.goto(
    `${fixture("bot-windows")}?mode=menu${phone ? "&drawer=1" : ""}`,
  );
  if (phone) {
    const row = page.locator(
      '[data-testid="task-panel-bot-row"][data-chat-id="bot-triage"]',
    );
    const box = await boxOf(row);
    const touch = {
      pointerType: "touch",
      pointerId: 7,
      isPrimary: true,
      clientX: box.x + box.width / 2,
      clientY: box.y + box.height / 2,
    };
    await row.dispatchEvent("pointerdown", touch);
    const edit = page.getByTestId("task-panel-bot-edit-bot-triage");
    await expect(edit).toBeVisible();
    await row.dispatchEvent("pointerup", touch);
    await edit.tap();
  } else {
    await page.getByTestId("epic-sidebar-more-bot-triage").click();
    await page.getByRole("menuitem", { name: "Edit bot" }).click();
  }
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("tab", { name: "Channels" })).toBeVisible();
  await dialog.getByRole("tab", { name: "Channels" }).click();
  const channels = dialog.getByRole("region", { name: "Channels" });
  await expect(
    channels.getByRole("button", { name: "More for Slack" }),
  ).toBeVisible();
  return channels;
}

async function openNameEditor(page: Page, channels: Locator): Promise<Locator> {
  const changeName = page.getByText("Change name", { exact: true });
  if (!(await changeName.isVisible()))
    await channels.getByRole("button", { name: "More for Slack" }).click();
  await expect(changeName).toBeVisible();
  await changeName.click();
  return page.getByRole("dialog", { name: "Name in Slack" });
}

async function expectInside(page: Page, element: Locator): Promise<void> {
  await expect
    .poll(async () => {
      const box = await element.boundingBox();
      const viewport = page.viewportSize();
      return (
        box !== null &&
        viewport !== null &&
        box.x >= 0 &&
        box.y >= 0 &&
        box.x + box.width <= viewport.width &&
        box.y + box.height <= viewport.height
      );
    })
    .toBe(true);
}

async function picture(
  page: Page,
  testInfo: TestInfo,
  name: string,
): Promise<void> {
  await page.screenshot({
    path: testInfo.outputPath(`${name}.png`),
    animations: "disabled",
  });
}

for (const size of SIZES) {
  test.describe(`service name at ${size.width}`, () => {
    test.use({
      viewport: { width: size.width, height: size.height },
      hasTouch: size.width === 390,
      isMobile: size.width === 390,
    });

    test("Slack name menu, save, reset, and inline refusal", async ({
      page,
    }, testInfo) => {
      const channels = await openChannels(page);
      await channels.getByRole("button", { name: "More for Slack" }).click();
      await expect(
        page.getByText("Copy @Incident triage", { exact: true }),
      ).toBeVisible();
      await expect(
        page.getByText("Change name", { exact: true }),
      ).toBeVisible();
      await expect(
        page.getByText("Remove from Slack", { exact: true }),
      ).toBeVisible();
      await expectInside(page, page.getByText("Change name", { exact: true }));
      await picture(page, testInfo, `slack-menu-${size.name}`);

      const editor = await openNameEditor(page, channels);
      const field = editor.getByRole("textbox", { name: "Name in Slack" });
      await expect(field).toHaveValue("Incident triage");
      await expectInside(page, editor);
      await picture(page, testInfo, `slack-name-dialog-${size.name}`);

      await field.fill("QA Reviewer");
      await editor.getByRole("button", { name: "Save" }).click();
      await expect(channels).toContainText("@QA Reviewer");
      await picture(page, testInfo, `slack-name-saved-${size.name}`);

      const resetEditor = await openNameEditor(page, channels);
      await resetEditor
        .getByRole("button", { name: "Use the bot’s name" })
        .click();
      await expect(channels).toContainText("@Incident triage");
      await picture(page, testInfo, `slack-name-reset-${size.name}`);

      const failedEditor = await openNameEditor(page, channels);
      const failedField = failedEditor.getByRole("textbox", {
        name: "Name in Slack",
      });
      await failedField.fill("Already used");
      await failedEditor.getByRole("button", { name: "Save" }).click();
      const errorId = await failedField.getAttribute("aria-describedby");
      if (errorId === null)
        throw new Error("the refusal is not tied to the field");
      const error = page.locator(`#${errorId}`);
      await expect(error).toHaveText("That name is already in use in Slack.");
      await expect(failedField).toHaveValue("Already used");
      await expect(
        failedEditor.getByRole("button", { name: "Save" }),
      ).toBeVisible();
      const fieldBox = await failedField.boundingBox();
      const errorBox = await error.boundingBox();
      if (fieldBox === null || errorBox === null)
        throw new Error("the name refusal is not laid out");
      expect(errorBox.y).toBeGreaterThanOrEqual(fieldBox.y + fieldBox.height);
      await expectInside(page, failedEditor);
      await picture(page, testInfo, `slack-name-refusal-${size.name}`);
    });
  });
}
