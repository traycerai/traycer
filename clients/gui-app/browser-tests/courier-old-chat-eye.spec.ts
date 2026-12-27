import { expect, test, type Page, type TestInfo } from "@playwright/test";

import { fixture } from "./support/fixtures.ts";

// An old migrated bot chat, drawn as the real chat tile
// (`src/__tests__/browser/courier-old-chat-eye.tsx`). `?history=` is what the
// chat's host states about its old conversation. While nothing has been sent
// since the update the bots view draws the same classic rows as the Detailed
// view, so the chat offers no switch; her first message folds it and the eye
// comes. Each step keeps a full screenshot in the test's output.

test.use({
  colorScheme: "light",
  deviceScaleFactor: 1,
  viewport: { width: 1280, height: 800 },
});

const REASON = "Send a message to switch to Focused view";
const OLD_ROW = "Thanks. Summarise what we did.";
const NEW_ROW = "Now add a tag to it";
const CHAT_ID = "chat-old-chat-eye";

async function openOldChat(
  page: Page,
  history: "new" | "unfolded" | "folded" | "none",
  waitFor: string | null,
  extra: string,
): Promise<void> {
  await page.goto(
    `${fixture("courier-old-chat-eye")}?history=${history}${extra}`,
  );
  await expect(page.getByTestId("chat-tile")).toBeVisible();
  await page.waitForFunction(() => window.__eyeProbe?.ready === true);
  if (waitFor !== null) {
    await expect(page.getByText(waitFor, { exact: true })).toBeVisible();
  }
}

async function shot(
  page: Page,
  testInfo: TestInfo,
  name: string,
): Promise<void> {
  await page.screenshot({
    path: testInfo.outputPath(`${name}.png`),
    fullPage: true,
  });
}

/**
 * The row is painted where the person can see it: inside the window and not
 * faded out. `toBeVisible` alone also passes for text that is transparent or
 * scrolled out of the window.
 */
async function expectDrawn(page: Page, text: string): Promise<void> {
  const row = page.getByText(text, { exact: true });
  await expect(row).toBeVisible();
  await expect
    .poll(
      () =>
        row.evaluate((element) => {
          const box = element.getBoundingClientRect();
          let opacity = 1;
          for (
            let node: Element | null = element;
            node !== null;
            node = node.parentElement
          ) {
            opacity *= Number.parseFloat(getComputedStyle(node).opacity);
          }
          return (
            box.height > 0 &&
            box.bottom > 0 &&
            box.top < window.innerHeight &&
            opacity > 0.99
          );
        }),
      { timeout: 5_000 },
    )
    .toBe(true);
}

function eye(page: Page) {
  return page.getByTestId("courier-detailed-view-toggle");
}

/** The pane's top padding in px: the eye keeps no room at the top, so 0. */
function paneTopPadding(page: Page): Promise<number> {
  return page
    .locator("[data-chat-pane]")
    .first()
    .evaluate((pane) => Number.parseFloat(getComputedStyle(pane).paddingTop));
}

test("unfolded opens as the conversation with every old row drawn: disabled eye, and the pane keeps no top inset for it", async ({
  page,
}, testInfo) => {
  await openOldChat(page, "unfolded", OLD_ROW, "");

  await expect(eye(page)).toBeDisabled();
  await expect(eye(page)).toHaveAccessibleName(REASON);
  await eye(page).focus();
  await expect(eye(page)).toBeFocused();
  await expect(page.getByRole("tooltip")).toHaveText(REASON);
  await page.keyboard.press("Enter");
  await page.keyboard.press("Space");
  await eye(page).click({ force: true });
  await expect(eye(page)).toBeDisabled();
  // The click leaves the pointer on the eye. Move beyond the tooltip’s hover
  // area so the next hover must open a new hint.
  await page.mouse.move(0, 0, { steps: 5 });
  await expect(page.getByRole("tooltip")).toHaveCount(0);
  await eye(page).hover();
  await expect(page.getByRole("tooltip")).toHaveText(REASON);
  await expectDrawn(page, OLD_ROW);
  await expect.poll(() => paneTopPadding(page)).toBe(0);
  await shot(page, testInfo, "unfolded-default");
});

test("unfolded, then her first message folds it: the eye enables and switches the view both ways", async ({
  page,
}, testInfo) => {
  await openOldChat(page, "unfolded", OLD_ROW, "");
  await expect(eye(page)).toBeDisabled();

  await page.evaluate(() =>
    window.__eyeProbe?.hostRecordsSend("Now add a tag to it"),
  );
  await expect(page.getByText(NEW_ROW, { exact: true })).toBeVisible();
  await expect(eye(page)).toHaveAttribute("aria-label", "Detailed view");
  await expect.poll(() => paneTopPadding(page)).toBe(0);
  await shot(page, testInfo, "after-send-eye");

  await eye(page).click();
  await expect(eye(page)).toHaveAttribute("aria-label", "Leave detailed view");
  await expectDrawn(page, OLD_ROW);
  await shot(page, testInfo, "after-send-detailed");

  await eye(page).click();
  await expect(eye(page)).toHaveAttribute("aria-label", "Detailed view");
  await expect(page.getByText(NEW_ROW, { exact: true })).toBeVisible();
  await expect
    .poll(() =>
      page.evaluate(() => {
        const container = document.querySelector<HTMLElement>(
          '[data-testid="chat-transcript-container"]',
        );
        if (container === null) return -1;
        return container
          .getAnimations()
          .filter((animation) => animation.playState === "running").length;
      }),
    )
    .toBe(0);
  await shot(page, testInfo, "after-send-back-in-bots-view");
});

test("a card answer enables the eye and its sent reply is visible", async ({
  page,
}) => {
  await openOldChat(page, "unfolded", OLD_ROW, "&card");
  await expect(eye(page)).toBeDisabled();
  await page.evaluate(() => window.__eyeProbe?.hostRecordsSend("MySQL"));
  await expect(eye(page)).toBeEnabled();
  await expect(page.getByText("Noted: MySQL", { exact: true })).toBeVisible();
});

test("unfolded kept in Detailed view by the person: the pill is there, and leaving it disables the eye", async ({
  page,
}, testInfo) => {
  await openOldChat(page, "unfolded", OLD_ROW, "");
  await page.evaluate(() => window.__eyeProbe?.chooseView(true));

  await expect(eye(page)).toHaveAttribute("aria-label", "Leave detailed view");
  await expectDrawn(page, OLD_ROW);
  await shot(page, testInfo, "stored-detailed-pill");

  await eye(page).click();

  await expect(eye(page)).toBeDisabled();
  await expectDrawn(page, OLD_ROW);
  await expect.poll(() => paneTopPadding(page)).toBe(0);
  await shot(page, testInfo, "stored-detailed-left");
});

test("folded: opens as the folded conversation with the eye, and the eye shows the Detailed view", async ({
  page,
}, testInfo) => {
  await openOldChat(page, "folded", NEW_ROW, "");

  await expect(eye(page)).toHaveAttribute("aria-label", "Detailed view");
  await expect(page.getByText("Noted: Now add a tag to it")).toBeVisible();
  await shot(page, testInfo, "folded-default");
  await eye(page).click();
  await expect(eye(page)).toHaveAttribute("aria-label", "Leave detailed view");
  await expectDrawn(page, OLD_ROW);
});

test("folded, in the tile the phone's header is for: the eye floats over the conversation and there is no top inset", async ({
  page,
}, testInfo) => {
  await openOldChat(page, "folded", NEW_ROW, "&header=bot");

  await expect(eye(page)).toHaveCount(1);
  await expect.poll(() => paneTopPadding(page)).toBe(0);
  await shot(page, testInfo, "folded-under-header");
});

test.describe("the phone drawer's Detailed view row, read from the tile's own session", () => {
  const MENU = "&empty&menu";
  const item = (page: Page, name: string) =>
    page.getByRole("menuitem", { name });

  /** What this device's storage holds: the chat's own choice and the new-bots default. */
  async function stored(page: Page): Promise<{
    readonly chat: "detailed" | "conversation" | null;
    readonly newBotsDetailed: boolean | null;
  }> {
    const raw = await page.evaluate(() => {
      const read = (leaf: string): string | null => {
        const key = Object.keys(localStorage).find((name) =>
          name.endsWith(leaf),
        );
        return key === undefined ? null : localStorage.getItem(key);
      };
      return {
        record: read("courier-detailed-view"),
        defaults: read("courier-new-bots-view"),
      };
    });
    const state = (json: string | null): unknown => {
      if (json === null) return null;
      const parsed: unknown = JSON.parse(json);
      return typeof parsed === "object" && parsed !== null
        ? Reflect.get(parsed, "state")
        : null;
    };
    const chatIn = (record: unknown, field: string): boolean => {
      if (typeof record !== "object" || record === null) return false;
      const ids: unknown = Reflect.get(record, field);
      return (
        typeof ids === "object" && ids !== null && Object.hasOwn(ids, CHAT_ID)
      );
    };
    const record = state(raw.record);
    const defaults = state(raw.defaults);
    let chat: "detailed" | "conversation" | null = null;
    if (chatIn(record, "detailedChatIds")) chat = "detailed";
    if (chatIn(record, "conversationChatIds")) chat = "conversation";
    const detailed: unknown =
      typeof defaults === "object" && defaults !== null
        ? Reflect.get(defaults, "detailed")
        : null;
    return {
      chat,
      newBotsDetailed: typeof detailed === "boolean" ? detailed : null,
    };
  }

  test("the disabled drawer row explains how to switch", async ({ page }) => {
    await openOldChat(page, "unfolded", OLD_ROW, "&menu");
    const row = item(page, REASON);
    await expect(row).toBeDisabled();
    await expect(row).toContainText(REASON);
    await expect(row).toBeInViewport();
    await row.focus();
    await expect(row).toBeFocused();
    await page.keyboard.press("Enter");
    await page.keyboard.press("Space");
    await row.click({ force: true });
    await expect(row).toBeDisabled();
    expect((await stored(page)).chat).toBeNull();
  });

  /** Chooses the row from the keyboard, as a person without a pointer does. */
  async function chooseByKeyboard(page: Page, name: string): Promise<void> {
    await item(page, name).focus();
    await page.keyboard.press("Enter");
  }

  test("a new bot with nothing in it offers the Detailed view row: choosing it sets the chat and the default, and once it has a message the row switches only the chat", async ({
    page,
  }, testInfo) => {
    await openOldChat(page, "new", null, MENU);
    await expect(page.getByTestId("chat-tile")).toBeVisible();
    await expect(item(page, "Detailed view")).toBeVisible();
    await expect
      .poll(() => stored(page))
      .toEqual({
        chat: null,
        newBotsDetailed: null,
      });
    await shot(page, testInfo, "menu-empty-bot");

    await chooseByKeyboard(page, "Detailed view");

    await expect(item(page, "Leave detailed view")).toBeVisible();
    await expect
      .poll(() => stored(page))
      .toEqual({
        chat: "detailed",
        newBotsDetailed: true,
      });

    await page.evaluate(() =>
      window.__eyeProbe?.hostRecordsSend("Now add a tag to it"),
    );
    await expect(page.getByText(NEW_ROW, { exact: true })).toBeVisible();
    await chooseByKeyboard(page, "Leave detailed view");

    await expect(item(page, "Detailed view")).toBeVisible();
    await expect
      .poll(() => stored(page))
      .toEqual({
        chat: "conversation",
        newBotsDetailed: true,
      });
  });

  test("a new bot kept in Detailed view still offers the way out", async ({
    page,
  }) => {
    await openOldChat(page, "new", null, MENU);
    await page.evaluate(() => window.__eyeProbe?.chooseView(true));

    await expect(item(page, "Leave detailed view")).toBeVisible();
    await expect(eye(page)).toHaveAttribute(
      "aria-label",
      "Leave detailed view",
    );
  });
});
