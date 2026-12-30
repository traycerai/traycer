import { expect, test, type Page } from "@playwright/test";

import {
  CHAT_ID,
  NEW_ROW,
  OLD_CHAT_EYE_USE,
  OLD_ROW,
  REASON,
  expectDrawn,
  eye,
  openOldChat,
  paneTopPadding,
  shot,
  watchText,
} from "./support/courier-old-chat-eye.ts";
import { nextFrames } from "./support/fixtures.ts";

test.use(OLD_CHAT_EYE_USE);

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

for (const history of ["loaded", "paged"]) {
  test(`a message link reveals a worker reply omitted from Focused (${history})`, async ({
    page,
  }, testInfo) => {
    await openOldChat(
      page,
      "new",
      null,
      history === "paged" ? "&long=1&worker&ahead=4" : "&long=1&worker",
    );
    const pane = page.getByTestId("chat-messages-scroll");
    await expect(eye(page)).toHaveAccessibleName("Detailed view");
    await expect(pane.getByText("Checked step 8:")).toBeInViewport();
    const target = pane.getByText(
      "Follow-up step 1: verify the tag and branch list.",
    );
    await expect(target).toHaveCount(0);
    await page.evaluate(() => window.__eyeProbe?.jumpTo("message-new-extra-1"));
    await expect(eye(page)).toHaveAccessibleName("Leave detailed view");
    await expect(target).toBeInViewport();
    await nextFrames(page, 20);
    await expect(target).toBeInViewport();
    const row = pane.locator(
      '[data-message-id="message-new-extra-1"][data-navigation-highlighted]',
    );
    const insets = await row.evaluate((element) => {
      const style = getComputedStyle(element);
      const ring = getComputedStyle(element, "::after");
      return {
        highlight: [ring.left, ring.right],
        content: [style.paddingLeft, style.paddingRight],
      };
    });
    expect(insets.highlight).toEqual(insets.content);
    await shot(page, testInfo, "worker-reply-in-detailed");
  });
}

for (const kind of ["agent", "set-aside"] as const) {
  test(
    "late dock: updating becomes " + kind + " without mounting an editor",
    async ({ page }) => {
      await openOldChat(
        page,
        "unfolded",
        null,
        "&uneven=32&lateKind=updating&afterKind=" + kind,
      );
      const pane = page.getByTestId("chat-messages-scroll");
      await expect(
        page.getByText(/is read-only until its update finishes/),
      ).toBeVisible();
      await expect(
        pane.getByText("Question 31:", { exact: false }),
      ).toBeInViewport();
      const frames = await watchText(page);
      await page.evaluate(() =>
        window.__eyeProbe?.settleHistory("unfolded", false),
      );
      await expect(
        page.getByText(
          kind === "agent"
            ? /Workers take their work/
            : /couldn't be updated to the new version/,
        ),
      ).toBeVisible();
      await nextFrames(page, 15);
      await expect(
        page.getByTestId("chat-tile").locator('[contenteditable="true"]'),
      ).toHaveCount(0);
      expect(
        await pane.evaluate((el) =>
          Math.abs(el.scrollHeight - el.clientHeight - el.scrollTop),
        ),
      ).toBeLessThanOrEqual(2);
      await frames();
    },
  );
}
