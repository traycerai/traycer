import { expect, test, type Page } from "@playwright/test";
import { fixture } from "./support/fixtures.ts";
import { pasteHeldPicture } from "./support/held-picture.ts";

const message = "Check these pictures";
const sentImages = "[data-user-message-display] img";

async function existingChat(page: Page) {
  await page.goto(fixture("chat-send-follow"));
  await page.waitForFunction(() => window.__followDriver?.ready === true);
  await page.evaluate(() => window.__followDriver?.open("idle"));
  const editor = page
    .locator("[contenteditable=true]")
    .filter({ visible: true });
  await editor.click();
  await page.keyboard.type(message);
  return editor;
}

test("New task keeps Enter while reading the pasted picture", async ({
  page,
}) => {
  await page.goto(
    `${fixture("new-draft-shortcut")}?ack=held&pending=1&started=1`,
  );
  const editor = page.locator(
    '[data-visible=true] [data-testid="composer-editor"]',
  );
  await editor.click();
  await page.keyboard.type(message);
  const finish = await pasteHeldPicture(editor, 1);
  await page.keyboard.press("Enter");
  await expect(editor).toHaveText(message);
  expect(
    await page.evaluate(() => window.__newDraftShortcut?.createRequests()),
  ).toBe(0);
  await finish("ready");
  await expect(page.locator(sentImages)).toHaveCount(1);
  await page.evaluate(() => window.__instantTaskSend?.release());
  await expect
    .poll(() =>
      page.evaluate(() => window.__newDraftShortcut?.createdMessages()),
    )
    .toEqual([expect.stringContaining(message)]);
});

test("An existing chat keeps Enter until both pictures arrive and sends just once", async ({
  page,
}) => {
  const editor = await existingChat(page);
  const first = await pasteHeldPicture(editor, 1);
  const second = await pasteHeldPicture(editor, 2);
  await page.keyboard.press("Enter");
  await page.keyboard.press("Enter");
  await second("ready");
  await expect(
    page.getByRole("button", { name: /Remove Image#1/ }),
  ).toBeVisible();
  expect(
    await page.evaluate(() => window.__followDriver?.lastMessageId()),
  ).toBeNull();
  await first("ready");
  await expect(editor).toHaveText("");
  await expect(
    page.locator("[data-user-message-display]").filter({ hasText: message }),
  ).toHaveCount(1);
  await expect(page.locator(sentImages)).toHaveCount(2);
});

// HTML pastes place the chip immediately, then rewrite its bytes in place.
// A wide picture forces decoding even when the PNG itself is small.
async function pastePreparingChip(page: Page, stage: "decode" | "encode") {
  const editor = await existingChat(page);
  await editor.evaluate(async (node, at) => {
    const canvas = document.createElement("canvas");
    canvas.width = 2200;
    canvas.height = 20;
    const bytes = canvas.toDataURL().split(",")[1];
    const data = new DataTransfer();
    data.setData(
      "text/html",
      `<span data-composer-image-attachment data-id="picture" data-filename="wide.png" data-mimetype="image/png" data-b64content="${bytes}"></span>`,
    );
    const decode = window.createImageBitmap;
    const barrier = new Promise<void>((resolve) => {
      window.addEventListener("release-picture", () => resolve(), {
        once: true,
      });
    });
    await new Promise<void>((started) => {
      if (at === "encode") {
        // Forward to the original on the same canvas with encode.call(this, ...).
        // oxlint-disable-next-line typescript/unbound-method
        const encode = HTMLCanvasElement.prototype.toBlob;
        HTMLCanvasElement.prototype.toBlob = function (
          callback,
          type,
          quality,
        ) {
          if (this.width < 2) {
            encode.call(this, callback, type, quality);
            return;
          }
          HTMLCanvasElement.prototype.toBlob = encode;
          started();
          void barrier.then(() => encode.call(this, callback, type, quality));
        };
      } else {
        window.createImageBitmap = async (image: ImageBitmapSource) => {
          window.createImageBitmap = decode;
          started();
          await barrier;
          return decode(image, { imageOrientation: "from-image" });
        };
      }
      node.dispatchEvent(
        new ClipboardEvent("paste", {
          clipboardData: data,
          bubbles: true,
          cancelable: true,
        }),
      );
    });
  }, stage);
  await expect(page.getByTestId("composer-attachment-pending")).toBeVisible();
  return editor;
}

for (const remove of [false, true]) {
  test(
    remove
      ? "Removing a preparing picture cancels Enter"
      : "Enter survives a pending picture's in-place rewrite",
    async ({ page }) => {
      const editor = await pastePreparingChip(page, "decode");
      const chip = page.getByRole("button", { name: /Remove Image#1/ });
      await expect(chip).toBeVisible();
      await page.keyboard.press("Enter");
      if (remove) await chip.click();
      await page.evaluate(() =>
        window.dispatchEvent(new Event("release-picture")),
      );
      await expect(page.getByTestId("composer-attachment-pending")).toHaveCount(
        0,
      );
      if (remove) {
        await expect(editor).toContainText(message);
        expect(
          await page.evaluate(() => window.__followDriver?.lastMessageId()),
        ).toBeNull();
      } else {
        await expect(editor).toHaveText("");
        await expect(page.locator(sentImages)).toHaveCount(1);
      }
    },
  );
}

test("A failed picture leaves the draft and reports the failure", async ({
  page,
}) => {
  const editor = await existingChat(page);
  const finish = await pasteHeldPicture(editor, 1);
  await page.keyboard.press("Enter");
  await finish("fail");
  await expect(page.getByText("Couldn't attach the image.")).toBeVisible();
  await expect(page.getByTestId("composer-attachment-pending")).toHaveCount(0);
  await expect(editor).toHaveText(message);
  expect(
    await page.evaluate(() => window.__followDriver?.lastMessageId()),
  ).toBeNull();
});

test("A fresh Enter sends after removing the still-decoding picture", async ({
  page,
}) => {
  const editor = await pastePreparingChip(page, "decode");
  await page.keyboard.press("Enter");
  await page.getByRole("button", { name: /Remove Image#1/ }).click();
  await editor.click();
  await page.keyboard.press("End");
  await page.keyboard.type(" without it");
  await page.keyboard.press("Enter");
  await expect(editor).toHaveText("");
  await expect(
    page
      .locator("[data-user-message-display]")
      .filter({ hasText: message + " without it" }),
  ).toHaveCount(1);
  await page.evaluate(() => window.dispatchEvent(new Event("release-picture")));
  await expect(page.locator(sentImages)).toHaveCount(0);
});

test("A fresh Enter still waits for the other picture after removal", async ({
  page,
}) => {
  const editor = await pastePreparingChip(page, "decode");
  const finish = await pasteHeldPicture(editor, 2);
  await page.keyboard.press("Enter");
  await page.getByRole("button", { name: /Remove Image#1/ }).click();
  await editor.click();
  await page.keyboard.press("Enter");
  expect(
    await page.evaluate(() => window.__followDriver?.lastMessageId()),
  ).toBeNull();
  await finish("ready");
  await expect(editor).toHaveText("");
  await expect(page.locator(sentImages)).toHaveCount(1);
  await page.evaluate(() => window.dispatchEvent(new Event("release-picture")));
  await expect(page.locator(sentImages)).toHaveCount(1);
});

for (const stage of ["decode", "encode"] as const) {
  test(`A stalled ${stage} reports the timeout and releases the box`, async ({
    page,
  }) => {
    await page.clock.install();
    const editor = await pastePreparingChip(page, stage);
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("composer-attachment-pending")).toBeVisible();
    await page.clock.fastForward(15_000);
    await expect(page.getByText("Couldn't attach the image.")).toBeVisible();
    await expect(page.getByTestId("composer-attachment-pending")).toHaveCount(
      0,
    );
    await expect(editor).toContainText(message);
    expect(
      await page.evaluate(() => window.__followDriver?.lastMessageId()),
    ).toBeNull();
    await page.keyboard.press("Enter");
    await expect(editor).toHaveText("");
    await page.evaluate(() =>
      window.dispatchEvent(new Event("release-picture")),
    );
    await expect(page.locator(sentImages)).toHaveCount(0);
  });
}
