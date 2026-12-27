import { expect, test, type Locator, type Page } from "@playwright/test";
import {
  fixture,
  nextFrames,
  waitForFiniteAnimations,
  type Box,
} from "./support/fixtures";

const BOT_ID = "bot-row-idle";

/** The bot settings on Triggers, over the fixture bot's webhooks. */
async function openTriggers(page: Page, query: string): Promise<Locator> {
  await page.goto(`${fixture("task-panel-bot-row")}?settings-dialog&${query}`);
  await page.waitForFunction("window.__botRowProbe?.ready === true");
  await page
    .locator(`[data-testid="task-panel-bot-row"][data-chat-id="${BOT_ID}"]`)
    .getByTestId(`epic-sidebar-more-${BOT_ID}`)
    .click();
  await page.getByTestId(`task-panel-bot-edit-${BOT_ID}`).click();
  const editor = page.getByRole("dialog").filter({
    has: page.getByRole("tablist", { name: "Edit bot" }),
  });
  await editor.getByRole("tab", { name: "Triggers" }).click();
  await waitForFiniteAnimations(page);
  return editor;
}

/** Touch goes on only once the settings are open: it hides the row menu. */
async function touch(page: Page): Promise<void> {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Emulation.setTouchEmulationEnabled", {
    enabled: true,
    maxTouchPoints: 5,
  });
  await expect
    .poll(() =>
      page.evaluate(() => window.matchMedia("(pointer: coarse)").matches),
    )
    .toBe(true);
}

async function boxOf(locator: Locator): Promise<Box> {
  const box = await locator.boundingBox();
  if (box === null) throw new Error("not drawn");
  return box;
}

test.describe("the switch and ⋯", () => {
  test.use({ viewport: { width: 1280, height: 900 } });

  for (const { pointer, side } of [
    { pointer: "fine", side: 32 },
    { pointer: "coarse", side: 44 },
  ]) {
    test(`are ${String(side)} px targets, 12 px apart, with a ${pointer} pointer`, async ({
      page,
    }) => {
      const editor = await openTriggers(page, "settings-webhooks=alerts");
      const row = editor.getByRole("region", { name: "Alerts" });
      await expect(row).toBeVisible();
      if (pointer === "coarse") await touch(page);
      // The switch's label is its target.
      const receive = row
        .getByRole("switch", { name: "Receive requests for Alerts" })
        .locator("xpath=..");
      const more = row.getByRole("button", { name: "More for Alerts" });

      await expect
        .poll(async () => {
          const boxes = [await boxOf(receive), await boxOf(more)];
          return Math.min(...boxes.flatMap((box) => [box.width, box.height]));
        })
        .toBeGreaterThanOrEqual(side);
      const left = await boxOf(receive);
      const right = await boxOf(more);
      expect(right.x - (left.x + left.width)).toBeGreaterThanOrEqual(12);
    });
  }
});

test.describe("focus", () => {
  test.use({ viewport: { width: 1280, height: 900 } });

  for (const item of ["Key", "Replace address", "Remove"]) {
    test(`is back on ⋯ after Escape from what ${item} opens`, async ({
      page,
    }) => {
      const editor = await openTriggers(page, "settings-webhooks=alerts");
      const more = editor.getByRole("button", { name: "More for Alerts" });
      await more.click();
      await page.getByRole("menuitem", { name: item }).click();
      const opened = page.getByTestId(
        item === "Key" ? "webhook-key-dialog" : "confirm-destructive-dialog",
      );
      await expect(opened).toBeVisible();

      await page.keyboard.press("Escape");

      await expect(opened).toBeHidden();
      await expect(more).toBeFocused();
    });
  }

  test("goes with the Key window and Replace key? when they swap before the last has faded", async ({
    page,
  }) => {
    const editor = await openTriggers(page, "settings-webhooks=alerts");
    await editor.getByRole("button", { name: "More for Alerts" }).click();
    await page.getByRole("menuitem", { name: "Key" }).click();
    const keyWindow = page.getByTestId("webhook-key-dialog");
    const question = page.getByTestId("confirm-destructive-dialog");
    const replace = keyWindow.getByRole("button", { name: "Replace" });
    const cancel = question.getByRole("button", { name: "Cancel" });
    await replace.click();
    await expect(cancel).toBeFocused();

    // Each pair is pressed with no wait between, so the dialog that comes
    // back is the one still fading out.
    await page.keyboard.press("Escape");
    await expect(replace).toBeFocused();
    await page.keyboard.press("Enter");
    await page.keyboard.press("Enter");
    await expect(replace).toBeFocused();
    await page.keyboard.press("Enter");
    await page.keyboard.press("Escape");
    await expect(replace).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(cancel).toBeFocused();
  });
});

test.describe("Discard changes? from ⋯", () => {
  test.use({ viewport: { width: 1280, height: 900 } });

  for (const by of ["mouse", "keyboard"]) {
    test(`gives ⋯ the focus back on Keep editing, by ${by}`, async ({
      page,
    }) => {
      const editor = await openTriggers(page, "settings-webhooks=alerts");
      const row = editor.getByRole("region", { name: "Alerts" });
      await row.getByRole("button", { name: "Alerts", exact: true }).click();
      const field = row.getByRole("textbox", { name: "What to do" });
      await field.fill("Half typed");
      const more = row.getByRole("button", { name: "More for Alerts" });
      const choice = page.getByRole("menuitem", { name: "Recent requests" });
      if (by === "mouse") {
        await more.click();
        const at = await boxOf(choice);
        await choice.click();
        // The pointer leaves the choice while the menu is still closing.
        await page.mouse.move(at.x + at.width + 40, at.y + at.height + 40, {
          steps: 4,
        });
      } else {
        await more.focus();
        await page.keyboard.press("Enter");
        await expect(choice).toBeFocused();
        await page.keyboard.press("Enter");
      }
      const question = page.getByTestId("confirm-destructive-dialog");
      await expect(question).toBeVisible();

      const keep = question.getByRole("button", { name: "Keep editing" });
      if (by === "mouse") {
        await keep.click();
      } else {
        await expect(keep).toBeFocused();
        await page.keyboard.press("Enter");
      }

      await expect(question).toBeHidden();
      await expect(more).toBeFocused();
      await expect(field).toHaveValue("Half typed");
    });
  }
});

test.describe("an open row", () => {
  test.use({ viewport: { width: 1280, height: 900 } });

  /** How far the settings scroll. */
  function overflow(editor: Locator): Promise<number> {
    return editor
      .getByRole("tabpanel")
      .locator("xpath=..")
      .evaluate((fields) => fields.scrollHeight - fields.clientHeight);
  }

  test("is whole down to Test, with nothing to scroll", async ({ page }) => {
    const editor = await openTriggers(page, "settings-webhooks=alerts");
    const row = editor.getByRole("region", { name: "Alerts" });

    await row.getByRole("button", { name: "Alerts", exact: true }).click();

    await expect(row.getByRole("button", { name: "Test" })).toBeInViewport({
      ratio: 1,
    });
    await expect.poll(() => overflow(editor)).toBe(0);
  });

  for (const { height, fits } of [
    { height: 760, fits: true },
    { height: 500, fits: false },
  ]) {
    test(`keeps a new key's Copy clear of Save in a window ${String(height)} px high`, async ({
      page,
    }) => {
      await page.setViewportSize({ width: 1200, height });
      const editor = await openTriggers(page, "settings-webhooks=alerts");
      const row = editor.getByRole("region", { name: "Alerts" });
      await editor.getByRole("button", { name: "More for Alerts" }).click();
      await page.getByRole("menuitem", { name: "Key" }).click();
      await page
        .getByTestId("webhook-key-dialog")
        .getByRole("button", { name: "Replace" })
        .click();
      const question = page.getByTestId("confirm-destructive-dialog");
      await question.getByRole("button", { name: "Replace" }).click();
      await expect(question).toBeHidden();
      const copy = row.getByRole("button", { name: "Copy key" });
      await expect(copy).toHaveAttribute("data-variant", "default");

      const name = row.getByRole("textbox", { name: "Name" });
      await name.fill("Alerts two");

      const footer = row
        .getByRole("button", { name: "Save" })
        .locator("xpath=..");
      const covered = async (): Promise<number> => {
        const button = await boxOf(copy);
        return button.y + button.height - (await boxOf(footer)).y;
      };
      await expect.poll(covered).toBeLessThanOrEqual(0);
      for (const seen of [name, copy, row.getByLabel(/^Key/)])
        await expect(seen).toBeInViewport({ ratio: 1 });
      expect((await overflow(editor)) === 0).toBe(fits);

      // From the address, as if scrolled back up before.
      await row.getByRole("button", { name: "Copy address" }).focus();
      await editor
        .getByRole("tabpanel")
        .locator("xpath=..")
        .evaluate((fields) => {
          fields.scrollTop = 0;
        });
      await page.keyboard.press("Tab");
      await page.keyboard.press("Tab");
      await expect(copy).toBeFocused();
      await expect.poll(covered).toBeLessThanOrEqual(0);
    });
  }
});

test.describe("while a pause is under way", () => {
  test.use({ viewport: { width: 1280, height: 900 } });

  test("a press on ⋯ neither opens the menu nor the row", async ({ page }) => {
    const editor = await openTriggers(
      page,
      "settings-webhooks=alerts&settings-webhooks-hold=state",
    );
    const row = editor.getByRole("region", { name: "Alerts" });
    const toggle = row.getByRole("button", { name: "Alerts", exact: true });
    const receive = row.getByRole("switch", {
      name: "Receive requests for Alerts",
    });
    const more = row.getByRole("button", { name: "More for Alerts" });
    await receive.locator("xpath=..").click();
    await expect(more).toBeDisabled();
    const at = await boxOf(more);

    // A real press at its place: a disabled button lets it fall through.
    await page.mouse.click(at.x + at.width / 2, at.y + at.height / 2);
    await nextFrames(page, 2);

    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await expect(page.getByRole("menu")).toHaveCount(0);
  });
});

test.describe("a phone", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("keeps the field being typed in and Save above the keyboard", async ({
    page,
  }) => {
    const editor = await openTriggers(page, "settings-webhooks=alerts");
    const row = editor.getByRole("region", { name: "Alerts" });
    await row.getByRole("button", { name: "Alerts", exact: true }).click();
    const field = row.getByRole("textbox", { name: "What to do" });
    await field.focus();
    await page.evaluate(() =>
      document.documentElement.style.setProperty("--keyboard-inset", "336px"),
    );
    await nextFrames(page, 2);

    await field.fill("Page me when the queue grows.");

    const save = row.getByRole("button", { name: "Save" });
    const keyboardTop = 844 - 336;
    await expect
      .poll(async () => {
        const typed = await boxOf(field);
        const pressed = await boxOf(save);
        return {
          fieldAbove: typed.y + typed.height <= keyboardTop,
          saveAbove: pressed.y + pressed.height <= keyboardTop,
          clear: typed.y + typed.height <= pressed.y,
        };
      })
      .toEqual({ fieldAbove: true, saveAbove: true, clear: true });
  });

  test("gives the status line's link 44 px to press, on 16 px of text", async ({
    page,
  }) => {
    const editor = await openTriggers(page, "settings-webhooks=resumed");
    const link = editor
      .getByRole("region", { name: "Alerts" })
      .getByRole("button", { name: "3 requests not delivered" });
    await expect(link).toBeVisible();
    await touch(page);
    await link.scrollIntoViewIfNeeded();
    expect((await boxOf(link)).height).toBe(16);

    await expect
      .poll(() =>
        link.evaluate((button) => {
          const box = button.getBoundingClientRect();
          const reaches = (offset: number) =>
            document
              .elementFromPoint(
                box.x + box.width / 2,
                box.y + box.height / 2 + offset,
              )
              ?.closest("button") === button;
          return { above: reaches(-21), below: reaches(21) };
        }),
      )
      .toEqual({ above: true, below: true });
  });

  test("leaves the name in goes to <name> to press above that link", async ({
    page,
  }) => {
    const editor = await openTriggers(page, "settings-webhooks=handed-missed");
    const row = editor.getByRole("region", { name: "Alerts" });
    const missed = row.getByRole("button", {
      name: "3 requests not delivered",
    });
    const receiver = row.locator("p").getByRole("button");
    await expect(receiver).toBeVisible();
    await touch(page);
    await receiver.scrollIntoViewIfNeeded();

    await expect
      .poll(() =>
        receiver.evaluate((button) => {
          const box = button.getBoundingClientRect();
          const reaches = (y: number) =>
            document
              .elementFromPoint(box.x + box.width / 2, y)
              ?.closest("button") === button;
          return {
            above: reaches(box.top - 15),
            top: reaches(box.top + 1),
            bottom: reaches(box.bottom - 1),
          };
        }),
      )
      .toEqual({ above: true, top: true, bottom: true });
    // The two links share the width the check above needs.
    const name = await boxOf(receiver);
    const status = await boxOf(missed);
    expect(name.x + name.width / 2).toBeLessThan(status.x + status.width);
  });

  test("starts the clipboard write inside the press, before the key has come", async ({
    page,
  }) => {
    await page
      .context()
      .grantPermissions(["clipboard-read", "clipboard-write"]);
    const editor = await openTriggers(
      page,
      "settings-webhooks=alerts&settings-webhooks-slow=1000",
    );
    const row = editor.getByRole("region", { name: "Alerts" });
    await row.getByRole("button", { name: "Alerts", exact: true }).click();
    await touch(page);
    await page.evaluate(() => {
      const write = navigator.clipboard.write.bind(navigator.clipboard);
      // True only until the task of the click itself ends.
      let pressing = false;
      window.addEventListener(
        "click",
        () => {
          pressing = true;
          window.setTimeout(() => {
            pressing = false;
          });
        },
        { capture: true },
      );
      navigator.clipboard.write = (items) => {
        document.body.dataset.writtenIn = pressing ? "click" : "later";
        return write(items);
      };
    });

    await row.getByRole("button", { name: "Copy key" }).click();

    await expect(page.locator("body")).toHaveAttribute(
      "data-written-in",
      "click",
    );
    await expect(row.getByRole("button", { name: "Copied" })).toBeVisible();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
      `whk_${"a".repeat(39)}`,
    );
  });
});
